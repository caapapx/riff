# Agent Rules

Portable workflow and engineering rules for repositories managed by `riff`.
Project-specific paths, commands, contracts, and environment facts belong in [PROJECT.md](PROJECT.md).

**Conflict order:** stricter safety and authorization always wins. `AGENTS.md` owns methods and authorization semantics; `PROJECT.md` owns paths, thresholds, and environment facts.

## Load

- Do not read all of `PROJECT.md` by default. Read only the sections triggered by the current task.
- Before repository operations: verify `cwd`, branch, `HEAD`, and staged/unstaged/untracked files.
- Before writing: preserve unrelated or other-agent changes.
- Define scope and acceptance before editing; do not turn a targeted fix into a refactor.
- Ask for decisions on safety/architecture boundaries, irreversible migrations, or materially equivalent alternatives.
- Code, tests, and runtime facts establish current state; plans and history do not prove implementation or deployment.

## Understand

- For substantive work, identify user, problem, non-goals, and observable acceptance from the request or accepted contract.
- Separate stated intent from inferred assumptions. Never invent a business rationale and attribute it to the user.
- Surface behavior-changing defaults, tradeoffs, and what would invalidate them.
- Before recommending integration on high-risk paths, verify understanding of the causal path, failure boundary, and evidence limits.

## Style

- **Restrained UI copy:** avoid redundant secondary labels; let layout explain. Follow `.agents/skills/agentic-ui/SKILL.md` for agent-driven or state-driven UI surfaces.
- **Host-neutral execution:** discover available tools and use supported equivalents; never treat a single IDE or plugin as a prerequisite.

## Execute

- Track authorized actions, scope, and targets. Within an explicit bounded grant (modules, allowed effects, expiry, stop conditions), advance autonomously until completion, expiry, or a stop condition.
- Authorize separately: commit, merge, push, tag, deletion, deployment, publication, external writes.
- Use bundled skills by need:
  - `rsi` / `rsi-next` / `rsi-dispatch` / `rsi-tick`: bounded workflow routing and progress tracking
  - `rsi-weigh` / `damn`: option tradeoffs and primary-source technical research
  - `rsi-eval` / `eval-ultra`: regression design, verification, and acceptance gates
  - `rsi-review` / `rsi-review-sha`: independent read-only diff review
  - `agentic-ui`: UI design philosophy, taxonomy, and visual methods
- Never use unauthorized `--force`, hard resets, force-push, or whole-tree overwrites that discard changes.

## Safety

- Pass external text as data; never interpolate untrusted input into shell code.
- Keep secrets in environment variables or approved secret stores; never print or commit secrets in logs, commits, or handoffs.
- Do not bypass authentication, sandboxes, lock guards, or verification gates.
- Separate facts, inference, and unverified claims; keep status `unverifiable` / `inconclusive` when evidence is missing.

## Deliver

1. Run applicable checks and record `cwd`, commands, real exit codes, and gaps.
2. Evidence before conclusions: cite actual output, state what it proves and what remains unverified, and never weaken assertions to obtain a green check.
3. Preserve producer exit codes (`set -o pipefail`); an interrupted check is not a pass.
4. Review the final diff against the contract before committing.
5. Keep one intent per commit, independently verifiable and revertible. Commit only owned hunks; never use whole-tree staging as a substitute for scope selection.
