---
name: rsi
description: Take over, resume, or select an RSI workflow.
---

Read the target project's AGENTS.md and the project rules it points to. When resuming existing work, recover the scope, evidence, open items, review round count, and authorization. Enter rsi-review when independent review is needed; enter rsi-retro when changing the review mechanism or reviewing an incident.

Send concrete option or constraint tradeoffs to `rsi-weigh`; send measured tests of fixed candidates, same-sample comparisons, and evidence gates to `rsi-eval`. Execute routine implementation directly under the project contract. For choices about models, seats, phases, or class-level pre-authorization, use [policy and replay](references/policy.md) to generate candidate recommendations; real dispatch, approval, commit, and release stay with project authorization and the native host. Compare new models/strategies on frozen samples first, then pilot under project permission. If there is a severe missed verdict, scope overrun, exhausted error budget, or blind monitoring, freeze the affected module and verify the recovery condition.

On hosts that only support file reads, route to the corresponding source document at `.agents/skills/rsi-review/SKILL.md` and `.agents/skills/rsi-retro/SKILL.md` under the repository root.

When you need local closed-loop execution and governance, use as needed: `rsi run` (isolated worktree dispatch and probes), `rsi ratchet` (dev/held-out gates and trace export), `rsi memory` (cross-task lesson retrieval and compilation), `rsi inbox` (async approval card queue), and `rsi autopilot` (`once` / `daemon` / `status` closed-loop scheduling and wakeups).
