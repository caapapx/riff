<p align="center">
  <img src="assets/logo.svg" alt="riff: four pixel bars bouncing on a swing beat" width="112" height="112" />
</p>

<h1 align="center">riff</h1>

<p align="center">
  <em>In jazz, a riff is a short phrase that returns, mutates, and grows with every bar.<br/>Drop in a single idea, let the code improvise in rhythm, and keep the take that swings.</em>
</p>

<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a>
</p>

<br/>

When a coding agent runs for hours, it rarely fails at writing code. It fails because the context fills with noise, the agent edits its own tests to turn them green, or it stops the moment one small task finishes and waits for someone to push it forward.

**riff** moves the loop outside the agent. Give it a short motif: one sentence, a sketch, a spec, or an existing repo. It compiles that into a backlog, runs each variation in a fresh Git worktree under a locked verifier, keeps the runs that pass, reverts the rest, and watches the session from the outside.

No cloud service. Zero runtime npm dependencies. Just Node.js 24+, Python 3.10+, Git, and SQLite.

## Quick Start

Install the locked entry points and bundled skills (`rsi*`, `damn`, `eval-ultra`, `agentic-ui`, `grilling`) into a target repository (add `--init-rules` for new repos to scaffold `AGENTS.md`, `PROJECT.md`, and `docs/experience/` without overwriting existing files):

```bash
./rsi install --target /path/to/project
./rsi install --target /path/to/project --apply --init-rules
./rsi setup                                       # preview optional local tools (rg, zg, codegraph, speckit)
./rsi setup --only rg,codegraph,speckit --apply   # install missing tools at latest stable (no auto-updates during runs)
```

Turn a raw idea into a backlog, set your control dials, and start the loop:

```bash
./rsi intake compile --root /path/to/project --prompt "Add offline export"
./rsi dials set --root /path/to/project --autonomy 2 --branching-k 2
./rsi autopilot once --root /path/to/project
```

Watch the run from outside the agent's context window:

```bash
./rsi watch --root /path/to/project                  # terminal TUI
./rsi watch --root /path/to/project --web --port 9088 # local Control Tower (127.0.0.1)
```

## How It Works

<p align="center">
  <img src="assets/architecture.svg" width="100%" alt="riff outer-loop pixel architecture: intake and dials feed autopilot, isolated Seatbelt worktree driver, code-enforced judge and ratchet, dual-layer memory, async inbox, optional hooks, and out-of-band watch" />
</p>

1. **Isolation before trust.** Every candidate runs in a disposable Git worktree under macOS `sandbox-exec` (Seatbelt). `ImmutableLockGuard` hashes protected files (`.rsi/lock.json`, tests) and rolls back drift.
2. **Code makes the verdict.** Hard metrics (build, tests, held-out gates, clean diff scope) combine with structured observations under deterministic veto rules. Models observe; code decides.
3. **Human taste where it counts.** Set `branching_k > 1` to explore multiple worktree variations in parallel. Survivors land in `inbox` as side-by-side picks, and your choice feeds back into project taste memory.
4. **Zero context tax.** `./rsi watch` tails host transcripts, `.git`, and SQLite out-of-band. Unknown gates stay `unverifiable`.
5. **Host-neutral.** Sixteen bundled Agent Skills (`12 rsi*`, `damn`, `eval-ultra`, `agentic-ui`, and `grilling`) live in [`.agents/skills/`](.agents/skills/) and project onto Claude Code, Codex, and Kimi Code. External research adapters in `damn` read optional keys from your shell environment (`EXA_API_KEY`, `TAVILY_API_KEY`, `BRAVE_API_KEY`, `FIRECRAWL_API_KEY`); optional local tools (`rg`, `zg`, `codegraph`, `spec-kit`) install on demand via `./rsi setup` and degrade gracefully when absent.

<details>
<summary><strong>All commands</strong></summary>
<br/>

| Command | Purpose |
| --- | --- |
| `install` / `package` / `lock` / `setup` | Content-addressed project install, host plugin packaging, SHA-256 manifest, and on-demand tool bootstrap |
| `intake` | Compile prompts, specs, sketches, or reference repos into `.rsi/intent.json` and `.rsi/backlog.json` |
| `dials` | Read or tune `.rsi/dials.json` (`autonomy`, `exploration`, `branching_k`, `rigor`, `taste_anchor`, `budget`) |
| `autopilot` | Single cycles (`once`), bounded auto-advance daemon (`daemon`), and Best-of-K exploration |
| `run` | Isolated Git worktree dispatch with Seatbelt, `ImmutableLockGuard`, and launchd plists |
| `judge` | Deterministic verdict engine combining hard metrics, soft observations, and hard vetoes |
| `ratchet` | Trace-pack export and dev/held-out keep-or-revert gates |
| `memory` | SQLite WAL + FTS5 procedural patches (A/B verified, one-command rollback) and semantic taste memory |
| `inbox` | Async SQLite queue for approvals, rework notes, and Best-of-K selection |
| `hook` | Optional host adapter (`Stop`, `PreCompact`, `PostToolUseFailure`, `PreToolUse` guard) |
| `watch` | Out-of-band TUI and local SSE Control Tower (`--web`, `--digest`, `--live`, `--no-ai`) |
| `blackboard` / `audit` | Shared SQLite coordination log, `harness_issues` tracking, and anti-pattern checks |
| `profile` / `github-replay` | Delivery profiles with pipeline-fault attribution and offline anti-leakage PR replay |
| `session` / `delivery` | Dual-run (Python and TypeScript) policy engine (`rsi-replay/v1`) and delivery preflight |

Package standalone host plugins:

```bash
./rsi package --host claude --output /tmp/rsi-claude-plugin
./rsi package --host codex  --output /tmp/rsi-codex-plugin
```

Point `RSI_HOME` at this checkout (or `~/.local/share/rsi/versions/<bundle_sha256>`) to invoke from a target repo via `python3 scripts/RSI/RSI.py`.

</details>

<details>
<summary><strong>Development & verification</strong></summary>
<br/>

Requires **Node.js >= 24** (`node:sqlite`, `node:test`, native `.mts`), **Python >= 3.10** (standard library only), and **Git**.

```bash
npm ci
npm run typecheck
node --test runtime/test_*.mts
python3 -B -m unittest discover -s runtime -p 'test_*.py'
python3 -B -m unittest discover -s scripts/RSI -p 'test_*.py'
```

The animated pixel logo and architecture diagram are generated from [`runtime/riff-mark.mts`](runtime/riff-mark.mts) and [`runtime/riff-arch.mts`](runtime/riff-arch.mts). Regenerate after edits:

```bash
node runtime/riff-mark.mts svg > assets/logo.svg
node runtime/riff-arch.mts > assets/architecture.svg
```

</details>

<details>
<summary><strong>References &amp; prior art</strong></summary>
<br/>

### Papers

Ideas that inform the design of `riff` (not claimed as literal reproductions):

- [Darwin Gödel Machine: Open-Ended Evolution of Self-Improving Agents](https://arxiv.org/abs/2505.22954) · Sandboxed code self-modification evaluated empirically against benchmarks; informs `driver`, `ratchet`, and `Best-of-K` selection.
- [A Self-Improving Coding Agent](https://arxiv.org/abs/2504.15228) · Improving coding performance by iterating on scaffolding and tools rather than weights; informs procedural skill patches.
- [Reflexion: Language Agents with Verbal Reinforcement Learning](https://arxiv.org/abs/2303.11366) · Persisting structured verbal feedback across episodes without fine-tuning; informs `memory.mts` (`procedural` and `semantic_taste` layers).
- [SWE-bench: Can Language Models Resolve Real-World GitHub Issues?](https://arxiv.org/abs/2310.06770) · Evaluating patches in isolated Git repositories with deterministic test suites; informs `driver.mts` worktrees and `github-replay.mts`.
- [Magentic-One: A Generalist Multi-Agent System for Solving Complex Tasks](https://arxiv.org/abs/2411.04468) · Task/progress ledger and stall detection; informs `TaskPacket`, `DispatchAuthority`, and `SleepPollTracker`.
- [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657) · Treats task verification failure as a distinct failure class; aligns with `audit.mts`, `ImmutableLockGuard`, and code-enforced verdicts in `judge.mts`.
- [τ-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains](https://arxiv.org/abs/2406.12045) · Source of the `pass^k` reliability concept used as the top evidence tier (`L5`) in `eval.mts`.

### Standards & primitives

- [AGENTS.md](https://agents.md/) · Managed project rules read first by skills.
- [Agent Skills specification](https://agentskills.io/specification) · Neutral `SKILL.md` format for all 12 bundled skills.
- [git worktree](https://git-scm.com/docs/git-worktree), [SQLite FTS5 / WAL](https://sqlite.org/fts5.html), and [macOS `sandbox-exec` Seatbelt](https://www.manpagez.com/man/1/sandbox-exec/) · Local isolation and storage primitives.

</details>

<br/>

<p align="center">
  <a href="LICENSE">PolyForm Noncommercial 1.0.0</a> · Copyright (c) 2026 riff contributors
</p>
