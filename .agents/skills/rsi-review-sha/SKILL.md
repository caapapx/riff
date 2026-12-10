---
name: rsi-review-sha
description: Review a specific Git commit or range.
---

Resolve the commit or range to a full SHA, keep the baseline and the actual diff, and run it through rsi-review. Legacy integration gate files use the archive protocol; a normal independent-review receipt cannot produce that approval.

Route legacy Superagent or bot-lane requests to the read-only check in `rsi legacy preview`. Dispatch and integration go through the entry the current project authorizes.

On hosts that only support file reads, route to the corresponding source document at `.agents/skills/rsi-review/SKILL.md` and `.agents/skills/rsi-retro/SKILL.md` under the repository root.
