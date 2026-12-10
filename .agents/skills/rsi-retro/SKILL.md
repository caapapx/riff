---
name: rsi-retro
description: Use when reviewing rule changes, missed-defect incidents, recurring false positives, growing review rounds, or a request for a nightly audit, to calibrate the code reviewer and replay evaluations.
---

# Reviewer calibration

Each incident enters the project's existing incident index, linked to the introducing diff, the pre-fix baseline, the fix-forward or rollback, the original failure, and normal neighbors. An engineer familiar with the code verifies the defect location, trigger condition, and correct behavior; unverified records stay flagged for annotation. Being already fixed or having a regression test does not by itself qualify as a human label for review evaluation.

When reviewer rules, models, filters, or the voting mechanism change, run one blind review each for the old version and the candidate, using the same version's complete human-verified samples and known-clean candidates. Deliver only the original requirement, contract, and diff visible at the time; hide the fix, rollback, and ground truth. Save the sample version, reviewer/model, receipts, and misses in the existing incident/retro records; list coverage explicitly for incomplete replays. With no human gold labels, record the gap first; synthetic cases only validate the process.

A maintainer marks each reviewed opinion "fixed / rejected / intentional / immaterial / pending", linked to a stable finding ID, category, evidence, and re-review round. Separately flag whether adopting a suggestion would introduce an error. Look first at recall on human-confirmed defects (distinct defects matched / gold defects), then at the harmful-suggestion rate on clean samples (clean candidates with at least one harmful suggestion / reviewed clean candidates) and the rounds needed to pass (median across passed items, also listing the failed count and how many hit the three-round cap). Write N/A when the denominator is zero. Comment volume, vote count, or the author clicking done cannot substitute for ground truth.

For repeated misses of the same class, add a reproducible regression first; deterministic constraints can be encoded as lint; fix the entry for lost context and the reviewer document for wrong judgment criteria. One improvement hypothesis per change, compared on the same batch; re-evaluate with evidence when a new severe miss or harmful suggestion appears. The core re-review rules are in `.agents/skills/rsi-review/SKILL.md`.

With an authorized daily schedule, replay the frozen samples above. The nightly read-only run pins the code version, and existing findings de-duplicate by root cause into a separate pending-verification queue; it does not trigger auto-edits, commits, or reopening unrelated PRs. Whether to enable the schedule is the target project's decision; record the time, scope, budget, receipts, and stop conditions.

### Summarizing a replay batch

Run `rsi review-metrics gold.json results.json`. Both inputs use the same batch's candidate IDs. Gold example: `{"incident-A":["F1"],"clean-B":[],"pending-C":null}` — verified defect IDs, known clean, and not yet labelled, respectively. Results example: `{"incident-A":{"matched":["F1"],"cycles":2,"status":"passed","feedback":["fixed"]},"clean-B":{"matched":[],"cycles":1,"status":"passed","feedback":[],"harmful":false}}`. `matched` takes the gold IDs the maintainer verified as matched. `status` is `passed` or `open`. A clean sample's `harmful` is adjudicated by the maintainer, with `null` for pending. Pin the input hash, rule hash, and model each time, and attach the summary to the existing retro; missing replays are reflected separately in coverage. Legacy Chinese dispositions (`修复`/`驳回`/`有意为之`/`无关紧要`/`待裁定`) are still accepted and normalized.
