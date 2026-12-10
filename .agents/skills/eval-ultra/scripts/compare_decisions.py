"""Compare two decision policies on the same eligible cases and primary outputs."""
import argparse
import json
from collections import Counter


def label(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("expected a nonempty string")
    return value


def observation(arms, name):
    arm = arms.get(name)
    if not isinstance(arm, dict) or arm.get("status") not in ("ok", "error", "missing"):
        raise ValueError(f"arm {name!r} must specify status ok, error or missing")
    # A failed provider may still have a user-visible fallback decision.
    if arm["status"] == "ok":
        label(arm.get("decision"))
        if type(arm.get("accepted")) is not bool:
            raise ValueError(f"arm {name!r} needs a boolean accepted flag")
    return arm


def compare(lines, baseline, candidate):
    if baseline == candidate:
        raise ValueError("choose two different arms")
    counts = {name: {"correct": 0, "misaccepted": 0} for name in (baseline, candidate)}
    invalid = {name: Counter() for name in counts}
    excluded = Counter()
    seen = set()
    paired = correct_accepts = kept = blocked = prevented = introduced = 0
    for number, line in enumerate(lines, 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
            if not isinstance(row, dict):
                raise ValueError("expected a JSON object")
            case = label(row.get("case"))
            if case in seen:
                raise ValueError(f"duplicate case {case!r}; supply one primary row per case")
            seen.add(case)
            if "excluded" in row:
                excluded[label(row["excluded"])] += 1
                continue
            expected = label(row.get("expected"))
            arms = row.get("arms")
            if not isinstance(arms, dict):
                raise ValueError("expected named arms")
            left, right = (observation(arms, name) for name in (baseline, candidate))
        except ValueError as exc:
            raise ValueError(f"line {number}: {exc}") from exc
        for name, arm in ((baseline, left), (candidate, right)):
            if arm["status"] != "ok":
                invalid[name][arm["status"]] += 1
        if left["status"] != "ok" or right["status"] != "ok":
            continue
        paired += 1
        for name, arm in ((baseline, left), (candidate, right)):
            correct = arm["decision"] == expected
            counts[name]["correct"] += correct
            counts[name]["misaccepted"] += arm["accepted"] and not correct
        if left["accepted"] and left["decision"] == expected:
            correct_accepts += 1
            kept += right["accepted"] and right["decision"] == expected
            blocked += not right["accepted"]
        left_misaccepted = left["accepted"] and left["decision"] != expected
        right_misaccepted = right["accepted"] and right["decision"] != expected
        prevented += left_misaccepted and not right_misaccepted
        introduced += right_misaccepted and not left_misaccepted

    return {
        "inputs": len(seen), "excluded": dict(excluded), "eligible": len(seen) - sum(excluded.values()),
        "invalid_by_arm": invalid, "comparable": paired, "on_comparable_cases": counts,
        "misaccepts_prevented": prevented, "misaccepts_introduced": introduced,
        "baseline_correct_accepts": correct_accepts,
        "correct_accepts_kept": kept, "correct_accepts_blocked": blocked,
        "correct_accepts_reassigned_incorrectly": correct_accepts - kept - blocked,
        "retention": kept / correct_accepts if correct_accepts else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("jsonl", type=argparse.FileType("r", encoding="utf-8"))
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--candidate", required=True)
    args = parser.parse_args()
    try:
        with args.jsonl as stream:
            result = compare(stream, args.baseline, args.candidate)
    except ValueError as exc:
        parser.exit(2, f"{exc}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
