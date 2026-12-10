"""Summarize one blinded RSI review run against a frozen, human-labelled cohort."""

import argparse
from collections import Counter
import json
from pathlib import Path
from statistics import median


FEEDBACK = ("fixed", "rejected", "intentional", "immaterial", "pending")
# Legacy Chinese dispositions are still accepted and normalized to the English keys.
LEGACY_FEEDBACK = {"修复": "fixed", "驳回": "rejected", "有意为之": "intentional",
                   "无关紧要": "immaterial", "待裁定": "pending"}


def ratio(count, total):
    return {"count": count, "total": total, "rate": count / total if total else None}


def labels(values):
    if not isinstance(values, list) or any(not isinstance(v, str) or not v.strip() for v in values):
        raise ValueError("defect labels must be a list of nonempty strings")
    if len(set(values)) != len(values):
        raise ValueError("duplicate defect label in a candidate")
    return set(values)


def summarize(gold, results):
    if not isinstance(gold, dict) or not isinstance(results, dict) or results.keys() - gold.keys():
        raise ValueError("expected candidate maps from the same cohort")
    known = seen = defects = hits = clean = harmful = unresolved_clean = unresolved = reached_cap = 0
    cycles = []
    outcomes = Counter({key: 0 for key in FEEDBACK})
    for key, reference in gold.items():
        if reference is None:
            continue
        expected = labels(reference)
        known += 1
        if key not in results:
            continue
        row = results[key]
        matched = labels(row["matched"])
        if not matched <= expected:
            raise ValueError(f"{key}: unmatched gold label")
        count, status = row["cycles"], row["status"]
        if type(count) is not int or not 1 <= count <= 3 or status not in ("passed", "open"):
            raise ValueError(f"{key}: invalid cycle count or status")
        feedback = row["feedback"]
        if not isinstance(feedback, list) or any(value not in FEEDBACK and value not in LEGACY_FEEDBACK for value in feedback):
            raise ValueError(f"{key}: unknown feedback disposition")
        outcomes.update(LEGACY_FEEDBACK.get(value, value) for value in feedback)
        seen += 1
        hits += len(matched)
        defects += len(expected)
        if status == "passed":
            cycles.append(count)
        else:
            unresolved += 1
            reached_cap += count == 3
        if not expected:
            decision = row["harmful"]
            if decision is None:
                unresolved_clean += 1
            elif type(decision) is bool:
                clean += 1
                harmful += decision
            else:
                raise ValueError(f"{key}: harmful must be true, false or null")
    return {"reviewed_labelled_candidates": ratio(seen, known), "unlabelled_candidates": len(gold) - known,
            "recall_on_reviewed": ratio(hits, defects), "harmful_on_adjudicated_clean": ratio(harmful, clean),
            "clean_pending_adjudication": unresolved_clean, "feedback": dict(outcomes),
            "passed": len(cycles), "median_cycles_to_pass": median(cycles) if cycles else None,
            "open": unresolved, "open_at_three_cycles": reached_cap}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gold", type=Path)
    parser.add_argument("results", type=Path)
    args = parser.parse_args()
    try:
        summary = summarize(json.loads(args.gold.read_text(encoding="utf-8")),
                            json.loads(args.results.read_text(encoding="utf-8")))
    except (OSError, KeyError, TypeError, ValueError) as exc:
        parser.exit(2, f"RSI: {exc}\n")
    print(json.dumps(summary, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
