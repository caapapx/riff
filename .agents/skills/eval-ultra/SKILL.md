---
name: eval-ultra
description: Routes software and agent testing by the requested outcome, from regression design and failure triage to paired model evaluation, pass^k reliability, acceptance gates and bounded RSI. Applies to 验收测试、复现并补回归、上线前冒烟、续测、shadow 对照、测试自检 and evidence-based release decisions.
---

# eval-ultra · Universal Evaluation & RSI Verification Shell

> **Core Thesis / 核心命题**：  
> **Deterministic runners execute; Agents explore, triage, and draft; Humans own truth boundaries and irreversible gates.**  
> **确定性执行器跑回归，Agent 做探索、分诊与起草，人类掌握真相边界与不可逆门禁。**

`eval-ultra` is a **zero-coupling governance shell (纯壳子)**. Never put project names, host IPs, or business cases inside this skill directory. Project truth stays in `<repo>/evals/` via **Adapter-by-Reference**.

---

## 1. Three-Stage Context-Pruned Router（三级渐进式上下文裁剪路由）

**CRITICAL — Do NOT read all `references/*.md`!** Follow this 3-step funnel to keep token cost minimal:

1. **Stage 0 · Profile & Prune Check（先看项目剪枝表）**：
   - If `<repo>/evals/router.manifest.json` exists, read it first (25 lines). **Strictly skip** every file listed in its `pruned_skip` array (e.g., pure `A1` software repos NEVER load `taxonomy-agent.md`, `W4 pass^k`, or `archetypes-2027.md`; already-onboarded repos skip `archetypes-2027.md` & `schemas.md`).
   - If `<repo>/evals/eval.profile.yaml` does NOT exist yet → run **W0 Bootstrap** below.
2. **Stage 1 · Single-Intent Selection（单次只选一条工作流，一跳直达）**：

| Intent / Lifecycle Trigger | Mode | Load ONLY These Reference(s) | Zero-Dep Script |
| --- | --- | --- | --- |
| **First-time repo onboarding** | **W0 Bootstrap** | [references/archetypes-2027.md](references/archetypes-2027.md), [references/schemas.md](references/schemas.md) | `python3 <skill>/scripts/discover_project.py --root . --write` |
| **Missing runner / OS env check / isolated install** | **Env Sandbox** | [references/env-isolation.md](references/env-isolation.md) | `python3 <skill>/scripts/ensure_env.py --root . --check` |
| **New feature / module / diff co-evolution** | **W0+ Co-Evolve** | [references/claim-ladder.md](references/claim-ladder.md), [references/workflows.md](references/workflows.md) (`§W0+`) | `python3 <skill>/scripts/impact_to_cases.py --root .` |
| **Test failed / morning triage** | **W1 Triage** | [references/taxonomy-core.md](references/taxonomy-core.md) *(+[references/taxonomy-agent.md](references/taxonomy-agent.md) ONLY if `A2–A4` & `harness_or_model`)* | `python3 <skill>/scripts/summarize_run.py <artifact> --producer-exit <captured-code>` |
| **Untested UI/flow → replayable script** | **W2 Explore** | [references/adapters.md](references/adapters.md) *(matching slot only)*, [references/workflows.md](references/workflows.md) (`§W2`) | `validate_pack.py` after drafting |
| **Escaped bug → regression** | **W3 Incident** | [references/claim-ladder.md](references/claim-ladder.md), [references/workflows.md](references/workflows.md) (`§W3`) | Log in `evals/incidents/INDEX.md` |
| **Model/prompt change, paired shadow comparison, or repeated-run reliability (`A2–A4`)** | **W4** | [references/workflows.md](references/workflows.md) (`§W4`), [references/claim-ladder.md](references/claim-ladder.md) | Paired decisions: existing scorer or `scripts/compare_decisions.py`. Reliability: $k$ clean trials. |
| **Acceptance / resume / pre-release verdict** | **W5 Gate** | [references/workflows.md](references/workflows.md) (§W5). For structured receipts or a named run, load [references/evidence-gate.md](references/evidence-gate.md). | `python3 <skill>/scripts/eval-ultra gate --contract <file>` or `next --explain --run <id>` |
| **Audit fake green / 24×7 `/loop` / HITL** | **W6 & RSI** | [references/rsi-autonomy.md](references/rsi-autonomy.md) | `python3 <skill>/scripts/validate_pack.py --root . --strict-diff` |
| **Targeted campaign** (`S1`–`S8`: Security, Recovery, 390px, Context, Fuzz, Perf, Rollback, Mutation) | **Specialist** | [references/specialists.md](references/specialists.md) *(matching `S*` only)* | Overlay specialist rubric |

3. **Stage 2 · Toolchain Isolation（工具依赖与宿主完全隔离）**：
   - Governance scripts (`scripts/*.py`) require **only Python 3.9+ stdlib**.
   - External engines (`pytest`, `schemathesis`, `inspect-ai`, `e2e`, `playwright`, `promptfoo`) reuse repo-local `.venv`/`node_modules` first; if absent, install **only** into `~/.cache/eval-ultra/` (or `.eval-ultra-env/`) via `ensure_env.py --slot <slot> --install`—never into system Python/global npm or app lockfiles.

---

## 2. Seven Non-Negotiable Iron Laws（七条铁律）

1. **Claim Honesty（诚实阶梯）**：Never report bare `PASS`. State **Claim Level (`L0`–`L5`)** + **`side_effect`** (`none` / `probe_only` / `isolated_write` / `real_write`). Low-level passes NEVER combine into a higher claim (`skip ≠ pass`, `deploy ≠ business closed`).
2. **Single Source of Truth（禁止第二份真相）**：Bind existing `PROMPTS.md` / `specs/` / E2E suites in `eval.profile.yaml`; never duplicate case lists.
3. **Evidence First（无现场不归因）**：Read `failure-page.txt` / raw stderr / DB counter diff BEFORE classifying. Missing raw evidence = `inconclusive`.
4. **Immutable Evaluator in RSI（评测器分权）**：Implementation loops MUST NOT weaken, skip, or delete frozen assertions or `immutable_paths` to turn red into green.
5. **Red-Before-Green（先红后绿）**：Incident & bug-fix regressions must fail on the unpatched state (or document why live repro is unsafe) before passing.
6. **Side-Effect Quarantine（副作用隔离）**：`unknown` / `unverified` outcomes NEVER auto-resend. `real_write` requires explicit human `T3` authorization.
7. **Deterministic First, LLM Last（能代码判不用模型判）**：Use code/schema/state-hash assertions first; use two-stage hybrid grading or calibrated $\text{pass}^k$ only for irreducible semantics.

---

## 3. Host `AGENTS.md` / `PROJECT.md` 2-Line Hook & Output Contract

- **`AGENTS.md`**: *"Report verification with explicit claim ceiling (`L0`–`L5`) and side-effect class; co-evolve regressions for new features/incidents, and never synthesize low-level passes into a higher claim or weaken assertions (`eval-ultra`)."*
- **`PROJECT.md` Routes**: `| Co-evolve feature tests, triage failures, convert incidents, or run acceptance/RSI gates | [eval-ultra](.agents/skills/eval-ultra/SKILL.md) + evals/router.manifest.json | Pure copy edits |`

For a routing audit, sample tasks before searching for mentions. Label eligibility from the request and project route. Record observed skill reads or runner invocations separately from tests changed, user-requested invocations separately from automatic ones, and incomplete traces as unknown. Report sample counts and denominators for precision and recall.

Put the following block in the project's existing acceptance report. The project route selects the report path. The last `Claim Verdict:` block is the current verdict. Validate its structure with `python3 <skill>/scripts/validate_pack.py --root . --report <repo-relative-report>`. Evidence and promotion decisions still require review.
```text
Claim Verdict: <L0_static | L1_unit_contract | L2_plan_or_preview | L3_executed | L4_observable | L5_pass_k>
Side Effect:   <none | probe_only | isolated_write | real_write>
Subject & Env: <commit/hash + runtime fingerprint + environment>
Proven:        <1-line decisive fact with artifact path>
Unverified:    <explicit gaps; never omit>
Notice:        Not a closed-loop business proof unless Claim >= L4_observable on the target user surface.
```
