#!/usr/bin/env python3
"""W1 Triage helper: normalize JUnit XML, Playwright/e2e JSON, or pytest/vitest stdout into one summary."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

from gate_inputs import EFFECTS, LEVELS, read_adapters


def parse_junit(data: bytes) -> dict:
    root = ET.fromstring(data)
    if root.tag not in ('testsuite', 'testsuites'):
        raise ValueError('expected a JUnit testsuite or testsuites')
    for suite in [root, *root.findall('.//testsuite')]:
        cases = suite.findall('.//testcase')
        for field, count in [('tests', len(cases)), ('failures', sum(c.find('failure') is not None for c in cases)),
                             ('errors', sum(c.find('error') is not None for c in cases))]:
            if field in suite.attrib and int(suite.attrib[field]) != count:
                raise ValueError(f'JUnit {field} conflicts with its testcase records')
    passed = failed = skipped = errors = 0
    failures: list[dict] = []
    for tc in root.findall(".//testcase"):
        name = f"{tc.attrib.get('classname', '')}::{tc.attrib.get('name', '')}".strip(":")
        fail = tc.find("failure")
        err = tc.find("error")
        sk = tc.find("skipped")
        if fail is not None:
            failed += 1
            failures.append({"case": name, "excerpt": (fail.attrib.get("message") or (fail.text or ""))[:240].strip()})
        elif err is not None:
            errors += 1
            failures.append({"case": name, "excerpt": (err.attrib.get("message") or (err.text or ""))[:240].strip()})
        elif sk is not None:
            skipped += 1
        else:
            passed += 1
    return {"counts": {"passed": passed, "failed": failed, "skipped": skipped, "errors": errors}, "failures": failures[:20]}


def parse_json_report(raw: bytes) -> dict:
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError('expected a JSON report object')
    # Playwright standard JSON
    if "suites" in data and "stats" in data:
        st = data["stats"]
        failures: list[dict] = []

        def walk(suites):
            for s in suites or []:
                for sp in s.get("specs") or []:
                    for t in sp.get("tests") or []:
                        for r in t.get("results") or []:
                            if r.get("status") in ("failed", "timedOut"):
                                msg = ((r.get("error") or {}).get("message") or "")[:240]
                                failures.append({"case": sp.get("title", "unknown"), "excerpt": msg.strip()})
                walk(s.get("suites"))

        walk(data.get("suites"))
        return {
            "counts": {
                "passed": int(st.get("expected", 0)),
                "failed": int(st.get("unexpected", 0)),
                "skipped": int(st.get("skipped", 0)),
                "flaky": int(st.get("flaky", 0)),
                "errors": len(data.get('errors', [])),
            },
            "failures": failures[:20],
        }
    # Generic / e2e report fallback
    text = json.dumps(data, ensure_ascii=False)
    return {"counts": {"raw_keys": sorted(list(data.keys()))[:12]}, "failures": [], "preview": text[:300]}


def parse_text_log(data: bytes) -> dict:
    text = data.decode('utf-8', errors='replace')
    counts: dict[str, int] = {"passed": 0, "failed": 0, "skipped": 0, "errors": 0}
    text = re.sub(r'\x1b\[[0-9;]*m', '', text)
    summary = None
    for line in text.splitlines():
        line = line.strip('= \t')
        if line.startswith('Tests '):
            line = re.sub(r'\s*\(\d+\)$', '', line[6:].strip())
        if not re.fullmatch(r'\d+ (?:passed|failed|errors?|skipped|deselected|xfailed|xpassed|warnings?)'
                            r'(?:\s*(?:,|\|)\s*\d+ (?:passed|failed|errors?|skipped|deselected|xfailed|xpassed|warnings?))*'
                            r'(?: in [\d.]+s(?: \([^)]*\))?)?', line):
            continue
        if summary is not None:
            raise ValueError('multiple runner summaries; retain each invocation as its own attempt')
        summary = line
    for number, key in re.findall(r'(\d+) (passed|failed|skipped|errors?)\b', summary or ''):
        counts['errors' if key == 'error' else key] += int(number)
    failures = [
        {"case": line.split()[1] if len(line.split()) > 1 else line[:80], "excerpt": line[:240]}
        for line in text.splitlines()
        if line.startswith(("FAILED ", "ERROR "))
    ]
    return {"counts": counts, "failures": failures[:20]}


def parse_artifact(data: bytes, suffix: str) -> dict:
    parser = {'.xml': parse_junit, '.json': parse_json_report}.get(suffix.lower(), parse_text_log)
    parsed = parser(data)
    for value in parsed['counts'].values():
        if isinstance(value, int) and value < 0:
            raise ValueError('negative runner count')
    return parsed


def count_verdict(counts, exit_code):
    if exit_code not in (None, 0) or counts.get('failed') or counts.get('errors'):
        return 'FAIL'
    if counts.get('flaky'):
        return 'INCONCLUSIVE_FLAKY'
    if not counts.get('passed'):
        return 'INCONCLUSIVE_ZERO_TESTS'
    return 'PASS_AT_CLAIM' if exit_code == 0 else 'INCONCLUSIVE_PRODUCER_EXIT'


def main() -> int:
    ap = argparse.ArgumentParser(description="Normalize test runner artifact into eval-ultra summary JSON.")
    ap.add_argument("artifact", help="Path to JUnit XML, Playwright/e2e JSON, or pytest/vitest log")
    ap.add_argument("--lane", default="unspecified", help="Adapter lane name")
    ap.add_argument('--claim', choices=LEVELS, default=LEVELS[1], help='Requested claim for this count summary')
    ap.add_argument('--side-effect', choices=EFFECTS, help='Side-effect class of this lane')
    ap.add_argument('--profile', type=Path, help='Project adapter profile (default: evals/eval.profile.yaml if present)')
    ap.add_argument('--producer-exit', type=int, help='Exit code captured from the runner')
    args = ap.parse_args()

    path = Path(args.artifact)
    if not path.exists():
        print(json.dumps({"ok": False, "error": f"missing artifact: {path}"}))
        return 2

    try:
        parsed = parse_artifact(path.read_bytes(), path.suffix)
        profile = args.profile or Path('evals/eval.profile.yaml')
        lanes = read_adapters(profile) if args.profile or profile.is_file() else {}
        lane = lanes.get(args.lane, {})
        if args.profile and args.lane not in lanes:
            raise ValueError('lane missing from the selected profile')
        if lane and args.side_effect and lane['side_effect'] != args.side_effect:
            raise ValueError('side-effect conflicts with the adapter profile')
    except (OSError, ValueError, TypeError, AttributeError, ET.ParseError) as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}))
        return 2
    ceiling = min(1, LEVELS.index(lane.get('claim_ceiling', LEVELS[1])), LEVELS.index(args.claim))
    verdict = count_verdict(parsed['counts'], args.producer_exit)
    if verdict == 'PASS_AT_CLAIM' and LEVELS.index(args.claim) > ceiling:
        verdict = 'INSUFFICIENT_EVIDENCE'

    out = {
        "schema": "eval-ultra-run/v1",
        "captured_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "artifact": str(path),
        "lane": args.lane,
        "claim_ceiling": LEVELS[ceiling],
        "requested_claim": args.claim,
        "producer_exit": args.producer_exit,
        "side_effect": lane.get('side_effect', args.side_effect or 'none'),
        "verdict": verdict,
        **parsed,
    }
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0 if verdict == "PASS_AT_CLAIM" else 1


if __name__ == "__main__":
    raise SystemExit(main())
