#!/usr/bin/env python3
"""W0+ Co-Evolution: map git diff / changed paths to required test layers & candidate stubs.

Used when developing a new feature/module so AGENTS.md rules automatically derive
what claim level and specialist checks must accompany the code change.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
from pathlib import Path


SURFACE_RULES = [
    (r"(auth|security|acl|permission|token|secret)", "A1/A5", "auth_acl", "L1_unit_contract + S1_security_redteam", "none"),
    (r"(api/|routes|openapi|schema|contracts/)", "A1", "api_contract", "L1_unit_contract + L3_executed", "none"),
    (r"(db|migration|repos/|sql|store)", "A1", "persistence_state", "L1_unit_contract + S7_migration_check", "isolated_write"),
    (r"(channels/|webhook|lark|feishu|slack|discord|outbound|card)", "A3/A5", "channel_io", "L1_unit_contract + L4_observable(channel)", "probe_only"),
    (r"(dispatch|router|routing|understanding|prompt|mcp|agent|llm)", "A3", "agent_loop_and_grounding", "L1_unit_contract + L3_executed (consider L5_pass_k if semantic)", "probe_only"),
    (r"(plan/|workflow|harness|runtime|collab|wait|resume)", "A4/A5", "state_continuity_and_recovery", "L1_unit_contract + S2_unknown_recovery", "isolated_write"),
    (r"(\.tsx?$|\.vue$|\.svelte$|\.css$|admin-ui/|components/|pages/)", "A1/A3", "user_surface_ux", "L1_unit_contract(component) + L4_observable(desktop+390px)", "probe_only"),
]


def changed_files(root: Path, base: str | None) -> list[str]:
    cmd = ["git", "-c", f"safe.directory={root}", "-C", str(root)]
    if base:
        proc = subprocess.run([*cmd, "diff", "--name-only", base], capture_output=True, text=True)
    else:
        proc = subprocess.run([*cmd, "status", "--porcelain"], capture_output=True, text=True)
        if proc.returncode == 0:
            files = []
            for line in proc.stdout.splitlines():
                if len(line) > 3:
                    path = line[3:].strip().split(" -> ")[-1]
                    files.append(path)
            return sorted(set(files))
    if proc.returncode != 0:
        return []
    return sorted({line.strip() for line in proc.stdout.splitlines() if line.strip()})


def classify_paths(paths: list[str]) -> dict:
    code_paths = [p for p in paths if not re.search(r"(^docs/|\.md$|^specs/.*/evidence/)", p)]
    existing_tests = [p for p in paths if re.search(r"(test_|_test\.|\.spec\.|\.test\.|\.e2e\.)", p)]
    prod_paths = [p for p in code_paths if p not in existing_tests]

    impacts: dict[str, dict] = {}
    for p in prod_paths:
        matched = False
        for pattern, arch, surface, req_claim, side_eff in SURFACE_RULES:
            if re.search(pattern, p, re.I):
                matched = True
                slot = impacts.setdefault(surface, {
                    "archetype": arch,
                    "surface": surface,
                    "required_verification": req_claim,
                    "max_auto_side_effect": side_eff,
                    "touched_files": [],
                })
                slot["touched_files"].append(p)
        if not matched:
            slot = impacts.setdefault("general_logic", {
                "archetype": "A1",
                "surface": "general_logic",
                "required_verification": "L1_unit_contract",
                "max_auto_side_effect": "none",
                "touched_files": [],
            })
            slot["touched_files"].append(p)

    return {
        "total_changed": len(paths),
        "production_files": prod_paths,
        "accompanying_test_files": existing_tests,
        "co_evolution_gap": bool(prod_paths and not existing_tests),
        "impacts": list(impacts.values()),
    }


def write_candidate_stub(root: Path, pack_dir: str, slug: str, report: dict) -> str:
    out_dir = root / pack_dir / "candidates"
    out_dir.mkdir(parents=True, exist_ok=True)
    today = dt.date.today().isoformat()
    target = out_dir / f"{today}-{slug}.yaml"
    surfaces = ", ".join(i["surface"] for i in report["impacts"]) or "general_logic"
    files_yaml = "\n".join(f'  - "{p}"' for p in report["production_files"][:15]) or '  - "<none>"'
    body = (
        f"id: {slug}\n"
        f"created_at: {today}\n"
        f"surfaces: [{surfaces}]\n"
        f"claim_ceiling: L3_executed\n"
        f"side_effect: isolated_write\n"
        f"maturity: candidate\n"
        f"touched_files:\n{files_yaml}\n"
        f"red_before_green:\n"
        f'  unpatched_symptom: "<describe what fails before this change>"\n'
        f"expect:\n"
        f"  deterministic:\n"
        f'    - "<primary contract/state assertion>"\n'
        f'    - "<neighbor/boundary regression assertion>"\n'
        f"  forbidden:\n"
        f'    - "<side effect or privilege boundary that must NEVER occur>"\n'
    )
    target.write_text(body, encoding="utf-8")
    return str(target.relative_to(root))


def main() -> int:
    ap = argparse.ArgumentParser(description="Derive required co-evolution tests from git changes.")
    ap.add_argument("--root", default=".", help="Repository root")
    ap.add_argument("--base", default=None, help="Optional git ref to diff against (default: working tree)")
    ap.add_argument("--pack-dir", default="evals", help="Relative eval pack directory")
    ap.add_argument("--emit-stub", default=None, help="Slug name to write a candidate YAML stub under evals/candidates/")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    paths = changed_files(root, args.base)
    report = classify_paths(paths)
    if args.emit_stub:
        report["emitted_stub"] = write_candidate_stub(root, args.pack_dir, args.emit_stub, report)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
