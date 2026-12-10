# rsi

English | [简体中文](README.zh-CN.md)

Most "AI agent frameworks" are 98% workarounds for other parts of the framework. You install 400 npm packages, wire up a cloud dashboard, write YAML DAGs to orchestrate JSON prompts, and then ask the agent inside its own context window whether its own tests passed. Spoiler: it says yes.

**rsi** is a portable Recursive Self-Improvement harness. Zero runtime npm dependencies. Python 3.10+, Node.js 24+, Git, SQLite, and macOS Seatbelt. No SaaS, no cloud control plane, no framework lock-in.

The bet is simple: software delivery is a search and verification problem, not a prompt-poetry problem. Put the agent in an isolated git worktree, lock the verifier so it cannot cheat, ratchet on deterministic dev/held-out gates, keep what actually passes, revert everything else, and watch the whole thing out-of-band so observing the agent doesn't burn its context or turn it into a performer.

* * *

## Architecture

Everything in `rsi` is split along one hard line: **the harness is portable and content-addressed; contracts, permissions, and secrets stay in your project.**

```mermaid
flowchart TB
  subgraph Host["Host Surface (Claude / Codex / Kimi / Antigravity)"]
    SK["12 Agent Skills<br/>rsi · next · dispatch · tick · review · eval · weigh · retro · ..."]
    RV["Compiled Reviewer<br/>scripts/RSI/host_compile.py"]
  end

  subgraph Lock["Portable Boundary (Target Repo)"]
    LJ[".rsi/lock.json<br/>bundle_sha256 + file digests"]
    LP["scripts/RSI/RSI.py<br/>34-line SHA-256 verified launcher"]
    PJ[".rsi/project.json & .rsi/eval.json<br/>project-owned contracts & grants"]
  end

  subgraph Core["RSI Release Root (~/.local/share/rsi/versions/&lt;sha&gt; or RSI_HOME)"]
    CLI["./rsi CLI<br/>Python entrypoint + Node 24 native TS passthrough"]

    subgraph Loop["Outer Loop (Closed-Loop Execution)"]
      AP["autopilot.mts<br/>discover -> dispatch -> verify -> ratchet"]
      DR["driver.mts<br/>git worktree + Seatbelt sandbox + ImmutableLockGuard"]
      RT["ratchet.mts<br/>dev / held-out keep-or-revert + trace packs"]
      MM["memory.mts<br/>SQLite WAL + FTS5 compound lessons"]
      IB["inbox.mts<br/>async human decision cards"]
      PR["delivery-profile.mts & github-replay.mts<br/>anti-leakage PR replay & Pareto eval"]
    end

    subgraph Obs["Out-of-Band Observability (Zero Context Tax)"]
      WT["watch.mts / watch-hosts.mts<br/>tail Claude, Codex, Kimi, Antigravity + .git"]
      UI["watch-tui.mts (ANSI TUI) & watch-web.mts (127.0.0.1 SSE)<br/>tri-state evidence: verified_working | waiting_user | idle | unverifiable"]
      AI["watch-ai.mts / watch-magpie.mts<br/>optional local gateway (127.0.0.1:3425) + dsh-plugin.mts"]
    end

    subgraph Gov["Policy, Replay & Governance"]
      SS["session.mts & scripts/RSI/rsi_session.py<br/>dual-run rsi-replay/v1 + browser-safe replay-contract.mts"]
      OR["orchestrator.mts & blackboard.mts<br/>TaskPacket conflicts, DispatchAuthority, WAL blackboard"]
      AU["audit.mts & delivery.py / preflight.py<br/>anti-pattern scanner + isolated delivery receipts"]
    end
  end

  subgraph Store["Local State (On Disk, No Cloud)"]
    DB1[".git/rsi-observations.sqlite3"]
    DB2["SQLite WAL: blackboard · memory FTS5 · inbox"]
    CACHE["~/.cache/rsi-watch/daily-metrics.jsonl"]
  end

  Host --> LP
  PJ --> CLI
  LJ --> LP --> CLI
  CLI --> AP
  CLI --> WT
  CLI --> SS
  CLI --> AU
  AP --> DR --> RT --> MM
  RT --> IB
  PR --> RT
  WT --> UI
  WT --> AI
  DR --> DB1
  SS --> DB1
  OR --> DB2
  MM --> DB2
  IB --> DB2
  WT --> DB1
  WT --> CACHE
```

Why this shape?

1. **Content-addressed installs (`bundle_sha256`).** Target repos don't vendor 30k lines of harness code. They take a `.rsi/lock.json` and a 34-line launcher (`scripts/RSI/RSI.py`) that hashes every file before `execv`. Drift fails loud.
2. **Out-of-band watching (`./rsi watch`).** The moment you ask a coding agent to narrate its own progress inside the same prompt, you pay context tax and get theater. `watch` reads host session logs, `.git`, and SQLite from the outside. Unknown gates stay `unverifiable`—never fake green.
3. **Host-neutral by construction.** Claude Code, Codex, Kimi Code, Antigravity—models and IDEs are commodities. The 12 Skills, the reviewer compiler, and the CLI stay identical; only the thin host projection changes.
4. **Tamper-resistant outer loop.** `driver.mts` runs candidates in fresh git worktrees under macOS `sandbox-exec` Seatbelt with `ImmutableLockGuard` rollback. If an agent tries to weaken its own tests or edit the lock to get a green check, it gets rolled back.

* * *

## Quick Start

### 1. Install into a project

Preview first (writes nothing), then apply:

```bash
./rsi install --target /abs/path/to/project
./rsi install --target /abs/path/to/project --apply
```

Add `--host <neutral|antigravity|claude|codex|kimi>` to project a host-adapted reviewer. Add `--migrate-legacy --apply` to archive known legacy v1 paths (modified legacy files block migration until reconciled).

Unpack or point `RSI_HOME` at this repo (or `~/.local/share/rsi/versions/<bundle_sha256>`), then invoke from the target repo:

```bash
python3 scripts/RSI/RSI.py session version
```

### 2. Package host plugins

```bash
./rsi package --host claude --output /tmp/rsi-claude-plugin
./rsi package --host codex  --output /tmp/rsi-codex-plugin
```

Both carry the exact same lock, CLI, and Skills.

### 3. Watch sessions out-of-band

```bash
# Borderless ANSI TUI across Claude / Codex / Kimi / Antigravity
./rsi watch --root /abs/path/to/project

# Local HTTP + SSE Control Tower (127.0.0.1 only)
./rsi watch --root /abs/path/to/project --web --port 9088

# Low-token single-shot digest for another agent
./rsi watch --root /abs/path/to/project --digest
```

Pass `--live` to probe a local OpenAI-compatible gateway (`127.0.0.1:3425/v1`) for fast event checks and retro diagnostics, or `--no-ai` to stay 100% deterministic and offline.

### 4. Run the outer loop

```bash
./rsi run discover --root /abs/path/to/project       # find candidates
./rsi ratchet status --root /abs/path/to/project     # dev/held-out keep/revert gate
./rsi memory stats --root /abs/path/to/project       # SQLite FTS5 compound lessons
./rsi inbox list --root /abs/path/to/project         # async human approval cards
./rsi autopilot once --root /abs/path/to/project     # single outer-loop tick
./rsi audit --root /abs/path/to/project              # prompt & harness anti-pattern scan
./rsi github-replay --help                           # offline anti-leakage PR replay
```

* * *

## CLI Surface

| Command | Implementation | What it actually does |
| --- | --- | --- |
| `install` / `package` / `lock` | `scripts/RSI/rsi_bundle.py` | Content-addressed project install, host plugin build, SHA-256 manifest |
| `session` | `scripts/RSI/rsi_session.py` / `runtime/session.mts` | Dual-run (Python & Node 24 TS) policy, experiments, `rsi-replay/v1` export (`RSI_ENGINE=typescript`) |
| `watch` | `runtime/watch*.mts` | Out-of-band multi-host TUI + `127.0.0.1` SSE web console + daily cohort metrics |
| `run` | `runtime/driver.mts` | Isolated git worktree execution, macOS Seatbelt sandbox, `ImmutableLockGuard`, launchd plists |
| `ratchet` | `runtime/ratchet.mts` | Trace-pack export + deterministic dev/held-out keep/revert decisions & ablation |
| `memory` | `runtime/memory.mts` | SQLite WAL + FTS5 (with CJK support) lesson `retain` / `recall` / `compile` / `prune` |
| `inbox` | `runtime/inbox.mts` | SQLite human decision cards (`add` / `list` / `get` / `decide`), wired into Watch Web |
| `autopilot` | `runtime/autopilot.mts` | `once` / `daemon` / `status` chaining discovery, sandboxed run, verify, ratchet, inbox |
| `blackboard` | `runtime/blackboard.mts` | Shared SQLite coordination log & unattended `harness_issues` friction reporting |
| `audit` | `runtime/audit.mts` | Model-agnostic scanner for prompt and harness hobbling anti-patterns |
| `profile` | `runtime/delivery-profile.mts` | Self-learning delivery profiles with human-gated promotion proposals |
| `github-replay` | `runtime/github-replay.mts` | Offline anti-leakage GitHub PR/commit replay extraction and Pareto evaluation |
| `delivery` | `runtime/delivery.py` / `runtime/preflight.py` | Read persisted delivery receipts and validate isolated delivery preflight/watch |
| `legacy` / `review-metrics` | `scripts/RSI/rsi_legacy.py` / `review_metrics.py` | Read-only inspection of retired v1 records and frozen review batch scoring |

Skills live in [`.agents/skills/`](.agents/skills/) — start at [`rsi`](.agents/skills/rsi/SKILL.md). [`rsi-weigh`](.agents/skills/rsi-weigh/SKILL.md) handles concrete option tradeoffs; [`rsi-eval`](.agents/skills/rsi-eval/SKILL.md) binds verification and acceptance gates; [`rsi-review`](.agents/skills/rsi-review/SKILL.md) runs bounded independent diff review.

Other standalone pieces:
- `runtime/replay-contract.mts`: browser-safe `rsi-replay/v1` validator that app repos can copy directly into their frontend build.
- `runtime/dsh-plugin.mts`: structural Cordis plugin (`name = 'rsi-observer'`) exposing `WatchEngine`, `AiJudgeController`, `DispatchAuthority`, and `SleepPollTracker`.
- `runtime/pi.mts`: offline Pi RPC probe returning raw `get_state` without making prompt requests.

* * *

## Honest Caveats

Line count is a proxy for complexity, so let's not lie about ours:
- `runtime/` is currently ~26.7k LOC (plus ~6.6k LOC of tests), and `scripts/RSI/` + `rsi` is ~3.6k LOC.
- `runtime/watch-web.mts` alone is 3,376 lines. That is too fat. It works with zero dependencies, which is why it's still here, and it's first on the chopping block when we simplify.
- Zero runtime npm dependencies (`package.json` only has `typescript` and `@types/node` in `devDependencies`). Keep it that way. Every dependency has to answer: *will this die without it?*
- **It's a big if.** A ratchet is only as smart as its verifier and held-out set. If your tests are fake or your search space is wrong, `rsi` will very efficiently search for and preserve slop.

* * *

## Development & Verification

Requires Node.js >= 24, Python >= 3.10, and Git.

```bash
# Typecheck the TypeScript runtime (zero runtime deps)
npm ci
npm run typecheck

# Python <-> TypeScript session parity tests
python3 -B -m unittest discover -s scripts/RSI -p 'test_rsi_typescript.py' -v

# Distribution & contract tests
python3 -B -m unittest discover -s scripts/RSI -p 'test_rsi*.py' -v
```

* * *

The best part is no part. If a process step only exists to satisfy another process step, delete it.
