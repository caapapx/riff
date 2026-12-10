---
name: rsi-weigh
description: For a specific open tradeoff in RSI, lay out viable options, evidence gaps, a recommendation, and the conditions that would change it. Use DAMN for full research.
---

Bind the specific question, candidates, project contract, weights, hard constraints, existing evidence, and budget. Borrow only the installed DAMN's source planning, primary-source verification, and counterexample checks. External facts are worth chasing only when they would change this choice.

Reuse valid evidence first. Weight changes only update the ranking; existing gaps stay with their original seats. For criteria newly enabled or promoted to hard constraints that lack evidence, hand them to `rsi session weigh --input <JSON>` to compute additional-seat recommendations. The input has `request` and `criteria`; each criterion has `id`, `weight`, `evidence`, and may carry `previous_weight`, `required`, `previous_required`; a top-level `conflict` indicates a substantive disagreement. Verify a single new gap first; split substantive disagreements into analysis, disproof, and verification. The main session verifies new seats per host capability and project authorization, and keeps already-valid or in-flight evidence tasks.

When a real run is needed, hand it to `rsi-eval` and cite the same receipt. Deliver the options, key tradeoffs, recommendation, and conditions that would change the call. Leave tradeoffs about value, impact surface, and permission to the owner. Formal review goes through `rsi-review`.
