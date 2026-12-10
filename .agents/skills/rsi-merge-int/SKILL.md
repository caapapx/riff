---
name: rsi-merge-int
description: Verify integration conditions and explicit merge authorization.
---

Verify the target repository and branch, the independent review, the human review, verification of the stable candidate, and explicit merge authorization. Follow the target project's integration mechanism; list the specific missing items when conditions are not met. Never infer legacy lanes or integration branch names from an entry name.

Route legacy Superagent or bot-lane requests to the read-only check in `rsi legacy preview`. Dispatch and integration go through the entry the current project authorizes.

On hosts that only support file reads, route to the corresponding source document at `.agents/skills/rsi-review/SKILL.md` and `.agents/skills/rsi-retro/SKILL.md` under the repository root.
