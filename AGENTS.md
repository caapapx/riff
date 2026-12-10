# Agent Rules

Portable workflow and engineering rules for repositories managed by `riff`.
Project-specific paths, commands, contracts, and environment facts belong in [PROJECT.md](PROJECT.md).

**Conflict order:** stricter safety and authorization always wins. `AGENTS.md` owns methods and authorization semantics; `PROJECT.md` owns paths, thresholds, and environment facts.

## Load

- Do not read all of `PROJECT.md` or recursively follow links by default. Use the triggers below.
- Reuse content already read in this task while unchanged. Reread affected sections after scope or file changes.
- Before repository operations: verify `cwd`, branch, `HEAD`, and staged/unstaged/untracked files.
- Before writing: preserve unrelated or other-agent changes.
- Define scope and acceptance before editing; do not turn a targeted fix into a refactor.
- Ask for decisions on safety/architecture boundaries, irreversible migrations, or materially equivalent alternatives.
- Code, tests, and runtime facts establish current state; plans and history do not prove implementation or deployment.

| Trigger | `PROJECT.md` sections | Min evidence | Skip / boundary |
| --- | --- | --- | --- |
| Discuss supplied text, locate files/symbols, or explain local code | None; matching `Routes` row only if paths are missing | None | Excludes judging contracts or runtime state |
| Judge API contracts, permissions/protocols, UI rules, or runtime issues | Matching `Routes`, `Boundaries`; add `Environment` for real envs | Cite the contract/rule used | Read-only does not exempt specialized rules |
| First repository edit, or change branch/concurrency arrangements | `Workflow`, `Checks`, `Contracts`, matching `Routes`; add `Boundaries` for product changes | Scope + acceptance stated | Do not auto-load credentials or release procedures |
| Run tests, builds, or interactive acceptance | `Checks`, `Commands`, matching `Routes`; add `Environment` for authenticated/remote runs | `cwd` + command + real exit code | Reading code or discussing tests alone does not trigger this |
| A login page blocks authorized acceptance | `Environment` (test credentials & browser guidance) | Record login result or exact blocker without secrets | Skip for public pages and local tests |
| Read real config/credentials; operate remotely; commit, integrate, release, or write externally | `Workflow`, `Environment`, `Checks`, relevant route, `Boundaries` | Authorization scope named | Local search does not trigger this |
| Resume work, write a handoff, or consult experience | `Records` (`docs/experience/HANDOFF.md`, `INDEX.md`) | Handoff/experience path used | Do not read old handoffs for unrelated Q&A |

## Search

Choose the cheapest retrieval tool that answers the question; do not duplicate scans for the same concept in one round.

| Need | First choice | Fallback |
| --- | --- | --- |
| Exact path, symbol, or error string | `rg` + source reads | `grep -R` / host file search |
| Concept or natural-language discovery | `zg` (`zvec-grep`) or host semantic MCP | `rg` keywords + targeted source reads |
| Callers or impact of a named symbol | `codegraph` (symbol names / English terms) or host code-graph MCP | Trace imports and registrations manually |

- Results from indexes are leads; current working-tree source is the final authority.
- Never install, reconfigure, or rebuild indexes during a routine task. Use `./rsi setup` explicitly during initial environment setup if you want local `rg`, `zg`, `codegraph`, or `spec-kit`.

## Learn

- **Consult experience before editing:** check `docs/experience/INDEX.md` if present and read matching entries first.
- **One rolling handoff (`docs/experience/HANDOFF.md`):** goal, workspace/`HEAD`/dirty state, active work, evidence links, remaining work, authorization. Cap: `60 lines / 8 KiB`. No dated append-only history; history lives in Git commits.
- **One improvement hypothesis at a time:** real failure baseline -> bounded change -> original case + >=1 neighbor -> keep or revert. Keep commands, `cwd`, and exit codes; unknown effects stay `unknown`.
- **Store reusable lessons only:** require cross-task relevance, a source commit, and a reproduction method; otherwise `Experience: none`.

## Understand

- For substantive work, identify user, problem, non-goals, and observable acceptance from the request or accepted contract.
- Separate stated intent from inferred assumptions. Never invent a business rationale and attribute it to the user.
- Surface behavior-changing defaults, tradeoffs, and what would invalidate them.
- Before recommending integration on high-risk paths, verify understanding of the causal path, failure boundary, and evidence limits.
- When a plan or design needs stress-testing before implementation, use `grilling` (`/grill-me`) to resolve decision branches one question at a time.

## Style

- **Restrained UI copy:** avoid redundant secondary labels; let layout explain. Follow `.agents/skills/agentic-ui/SKILL.md` for agent-driven or state-driven UI surfaces.
- **Host-neutral execution:** discover available tools and use supported equivalents; never treat a single IDE or plugin as a prerequisite.

## Execute

- Track authorized actions, scope, and targets. Within an explicit bounded grant (modules, allowed effects, expiry, stop conditions), advance autonomously until completion, expiry, or a stop condition.
- Authorize separately: commit, merge, push, tag, deletion, deployment, publication, external writes.
- Use bundled skills by need:
  - `rsi` / `rsi-next` / `rsi-dispatch` / `rsi-tick`: bounded workflow routing and progress tracking
  - `grilling` (`/grill-me`): relentless decision-tree interview to stress-test plans before building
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
