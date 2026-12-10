# RSI 24×7 Autonomous Loop & Human-AI Collaboration（RSI 自治闭环与人机协作契约）

Designed for **Recursive Self-Improvement (RSI)**, `/loop` daemons, nightly swarms, and multi-agent development where coding agents iterate continuously while humans sleep—without drifting, reward-hacking, or crossing safety boundaries.

---

## 1. Human-AI Autonomy Tiers（四级人机协作授权矩阵）

Every project sets its default tier and per-surface overrides in `evals/eval.profile.yaml` (`autonomy_policy`):

| Tier | Name | What Agent Can Do Unattended | Where Agent MUST Pause for Human |
| --- | --- | --- | --- |
| **`T0`** | **Observe & Triage**<br>只读观测 | Run `summarize_run.py` / `validate_pack.py`, read logs/snapshots, classify W1 failures, write reports | Any file edit or test execution with side effects |
| **`T1`** | **Propose Only**<br>提案待审 | Everything in `T0` + run `none`/`probe_only` tests, draft candidate tests in `evals/candidates/`, propose bug-fix diffs | Modifying canonical specs/tests, merging code, hot-reloading shared servers |
| **`T2`** | **Bounded Autonomous Loop (Default 24×7 Dev)**<br>有界自治开发 | Everything in `T1` + iteratively implement scoped slices, add `L1/L3` tests, run local/sandbox suites until green, log incidents | **1)** Touching `immutable_paths` (frozen evals, auth/ACL contracts, Sentinel scripts)<br>**2)** Commit/push/deploy/hotload unless pre-authorized for canary<br>**3)** Any `real_write` side effect |
| **`T3`** | **Guarded Live Verification**<br>受控真机协验 | Execute pre-approved canary hotload + `probe_only` / `isolated_write` E2E; prepare human action cards | Irreversible business actions (OA submit, prod deploy, external group broadcast, schema drop), waiving human review, or lowering `claim_ceiling` |

---

## 2. Architectural Separation for RSI（自进化时代的“三权分立”）

When an AI system improves its own code or prompts 24×7, **collapsing coder and judge into one unconstrained loop guarantees reward hacking**. Enforce three structural splits:

1. **Vaulted / Immutable Rubric（评测基准只读锁）**：
   - `evals/eval.profile.yaml`, frozen regression suites, and `validate_pack.py` are **read-only** to the coding loop (`immutable_paths`).
   - New agent-written tests land in `evals/candidates/` or additive test functions; deleting/modifying existing `expect`/`assert` lines triggers an immediate `SENTINEL_VIOLATION` halt.
2. **One Hypothesis Per Iteration（单假设有界迭代）**：
   - Each RSI tick follows: `Real Failure Baseline → Single Bounded Change → Target Case + ≥1 Neighbor Regression → Retain or Revert`.
   - Maximum **2 failed repair attempts** on the same hypothesis → mark `inconclusive` or `blocked`, revert speculative edits, and advance to the next independent queue item.
3. **Independent Fresh-Context Audit（冷上下文独立复审）**：
   - Before promoting a slice or recommending merge, spawn a **read-only reviewer subagent** (fresh context, no author bias) running W6 Sentinel Audit against the raw `git diff` + written contract. Self-praise ≠ review PASS.

---

## 3. 24×7 `/loop` Circuit Breakers（全天候无人值守熔断器）

Any recurring `/loop` or background daemon driving `eval-ultra` MUST halt or skip to read-only mode when ANY breaker trips:

| Breaker | Trigger Condition | Mandatory Action |
| --- | --- | --- |
| **No-Progress Stall** | 2 consecutive ticks produce zero new test/evidence state change (e.g. waiting on human gate) | Do **not** re-run heavy suites; emit 1-line heartbeat or disarm loop until gate clears |
| **Regression Cascade** | Candidate fix breaks ≥2 previously green neighbor tests and fails 1 immediate repair | Revert candidate diff (`git checkout -- <scoped_files>` only if owned by this session), log incident, stop touching module |
| **Unknown Delivery State** | Live call times out or disconnects after request dispatch (`unknown` / `unverified`) | **Zero automatic resend**; snapshot current counters/IDs and escalate to human |
| **Resource / Cost Ceiling** | Host load / GPU memory critical, or per-loop token/trial budget exceeded | Defer full suites / W4 `pass^k`; run targeted `L1` only |
| **Dirty Concurrent Writer** | Unexpected uncommitted changes appear in target files from another human/agent | Preserve others' changes; pause conflicting writes immediately |

---

## 4. Human Override & Calibration Hooks（人类纠偏与校准接口）

Humans stay effortlessly in control without micromanaging:
- **Pin Verdict Override**: Add an entry in `evals/incidents/INDEX.md` or profile `waivers:` with `{scope, reason, owner, expires_at, exact_user_quote}` — recorded as **`waived`**, never disguised as `PASS`.
- **Judge Calibration**: When a human disagrees with an automated triage or LLM rubric verdict, save `{input_ref, wrong_verdict, human_verdict, rule}` into `evals/calibration.jsonl` so future rubrics align to human taste.
- **Promote / Prune**: Only human review (or explicitly delegated gatekeeper) moves a case from `evals/candidates/` → `frozen` regression set. To compare a proposed grader against retained good and bad cases without giving it a release vote, use W5 `shadow_adapters`. [Frozen inputs and observer contract](evidence-gate.md)
