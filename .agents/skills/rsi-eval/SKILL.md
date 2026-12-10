---
name: rsi-eval
description: Fix candidates, design tests, or run same-sample evaluation under the project contract in RSI, consuming Eval-Ultra's measured evidence and gate verdicts.
---

Determine the samples, acceptance endpoints, evidence levels, side effects, and allowed environments from the project's existing contract. Run tests, triage, comparisons, or reliability evaluation with the host's installed `eval-ultra` method. Eval-Ultra keeps maintaining the full test methodology.

When the project has an `.rsi/eval.json` gate, use `rsi session eval --run <decision receipt ID> --input <file>` to have the project's Eval-Ultra check `{ "receipts": ["project-relative receipt path"] }`. Watch the candidate, contract, environment, real exit codes, and evidence level. Stop at "pending verification" when the verifier is missing, evidence is insufficient, or side effects are unresolved. Share the same evidence: `rsi-weigh` consumes the verdict, and `rsi-review` independently checks the changes.

Record engineering pass, user-facing pass, experimental-recommendation adoption, and execution permission separately. Turn repeated failures into reusable regressions; modifying and promoting frozen cases still follows project rules.
