---
name: rsi-dispatch
description: Delegate bounded tasks within project permission.
---

Determine the delegable scope and tools from the project rules and user authorization. Prefer having a single agent finish the work directly in the current context. Delegate only when you need context isolation, conflict-free parallel progress, high-risk adversarial argument, or an independent final acceptance (avoid forcing subagents just to divide roles).

Before starting multi-agent write dispatch, probe read-only and draw boundaries. Lock `OWNS` (paths you own), `MUST_NOT_TOUCH` (paths you must not change), and `DONE_MEANS` (real-command acceptance criteria) explicitly in the `TaskPacket`. Rework is driven by an independent final verification; if it has not converged after at most 2 rounds, escalate to a human. Multi-host context handoff and headless-environment friction can go on the shared collaboration board. When waiting for subagents to finish, rely on event wakeups instead of high-frequency `swarm status` polling.

Resolve authorization windows and architectural invariants with a host-neutral three-tier lookup, so that `rsi blackboard` never becomes the sole prerequisite or a hard bottleneck:
1. **Tier 1 — Current Session Grant.** Prefer reusing the bounded authorization window the user already granted in this session (module, actions, environment role, time limit, and stop conditions) and any live constraints.
2. **Tier 2 — Host Board / `rsi blackboard`.** When the current session has no ready window, read the host's native message board/collaboration thread, or `rsi blackboard` when enabled (`rsi blackboard grant`, `rsi blackboard post --kind invariant`). If this host has not enabled `rsi blackboard` or lacks CLI permission, do not block dispatch; fall through to tier 3.
3. **Tier 3 — Project Handoff.** Read the single rolling handoff, contract, or local ledger record the project designates to recover the granted scope, round count, and open items. If none of the three tiers has a valid window, ask the human for the missing authorization.

Route legacy Superagent or bot-lane requests to the read-only check in `rsi legacy preview`. Dispatch and integration go through the entry the current project authorizes.

On hosts that only support file reads, route to the corresponding source document at `.agents/skills/rsi-review/SKILL.md` and `.agents/skills/rsi-retro/SKILL.md` under the repository root.
