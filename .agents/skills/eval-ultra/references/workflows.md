# Workflows W0–W6（七大标准工作流操作规程）

Load **only** the workflow section matching the current task.

---

## W0 · Bootstrap & Legacy Project Discovery（新旧项目一键接入）

**When**: First time introducing `eval-ultra` to an existing or brand-new repository.

1. Run `python3 <skill>/scripts/discover_project.py --root <repo> --write`.
2. Inspect generated `evals/eval.profile.yaml` (or custom `--pack-dir`):
   - Confirm inferred `archetypes` (`A1`–`A5`).
   - Verify `sources_of_truth` points to **existing** case docs/specs/tests (zero duplication).
   - Verify `safety.forbidden_in_automation` lists real-world irreversible actions for this repo.
3. Run `python3 <skill>/scripts/validate_pack.py --root <repo>` → must exit `0`.
4. Optional: add the 2-line trigger hook to `AGENTS.md` / `PROJECT.md` (with user consent if governance is tier-gated).

---

## W0+ · Feature & Module Co-Evolution（新需求/新模块伴生测试生成）

**When**: Implementing a new feature, adding a module/API/tool/UI flow, or triggered by `AGENTS.md` / `slice-plan`.

1. **Detect surface impact**: Run `python3 <skill>/scripts/impact_to_cases.py --root <repo>` (reads `git diff` against base or staged files, maps touched paths to archetypes, surfaces, and required claim ceiling).
2. **Choose cheapest sufficient layer**:
   - Pure domain/state rule → `L1_unit_contract` in native test tree (`tests/`, `src/**/__tests__/`).
   - Cross-service / API / DB migration → `L1` + `L3_executed` integration test.
   - User-facing UI / chat / mobile / IM card → `L1` component + `L4_observable` smoke/E2E.
   - Semantic / agentic / prompt rule → deterministic guard test (`L1`) + capability case in `evals/candidates/` (`L3/L5`).
3. **Enforce Red-Before-Green**: Execute the new assertion before (or with feature flag off) to witness expected failure, implement feature, then re-run to green.
4. **Promote**: Native unit/integration tests merge with code; exploratory/eval cases stay in `evals/candidates/` until human/independent review promotes them.

---

## W1 · Failure Triage（失败分诊与晨报）

**When**: CI/local run failed, nightly job completed, or user asks "结果怎么样 / 为什么挂了".

1. Parse run output via `python3 <skill>/scripts/summarize_run.py <artifact>` (supports JUnit XML, Playwright JSON, `e2e` report JSON, pytest text).
2. Separate lanes by surface & claim ceiling — **never merge** unit counts with live E2E counts.
3. For each failure: follow [taxonomy-core.md](taxonomy-core.md) Step 0 → Layer 1 → Layer 2A (and load [taxonomy-agent.md](taxonomy-agent.md) **only** if `A2–A4` is active and bucket = `harness_or_model`).
4. Flag any `CHRONIC_RED` (≥3 consecutive reds).
5. Emit ≤1-screen triage table:
   `| Case / Suite | Bucket : Layer2 | Decisive Raw Excerpt (1 line) | Next Action / Owner |`
6. Close with the Standard Output Contract.

---

## W2 · Exploration-to-Regression（探索测试转确定性回归）

**When**: New UI/agent flow lacks coverage, or user asks "帮我测测这个页面 / 跑一遍看有没有坑".

1. Select **one** persona per pass:
   - `novice` (ambiguous inputs, missing fields, back/refresh mid-flow)
   - `power_user` (batch inputs, keyboard shortcuts, `/slash` commands, rapid multi-turn)
   - `adversary` (boundary lengths, special chars/Unicode, stale tab double-submit, prompt injection)
   - `auditor` (cross-user URL/ID tampering, unauthenticated curl, audit log completeness, 390px mobile viewport)
2. Drive the **real** target surface (Browser MCP / Playwright / `e2e` / CLI) while respecting `forbidden_in_automation` (cancel before real external commit).
3. Record findings: `Severity | Phenomenon | Minimal Repro | Raw Evidence Path`.
4. Convert **only reproducible** bugs or critical happy paths into deterministic scripts under `evals/candidates/` (prefer role/label/`data-testid` locators; attach `failure-page.txt` dump on error).
5. Run `validate_pack.py` to ensure zero hardcoded secrets, zero `test.skip`, and explicit assertions.

---

## W3 · Incident-to-Eval（线上/验收事故转防复发用例）

**When**: A bug escaped to staging/239/prod, or manual acceptance uncovered a gate gap.

1. **Reproduce**: Document shortest `Entry → Action → Expected vs Actual`. If non-reproducible, record `cannot_reproduce` with missing telemetry — do not write fake tests.
2. **Sink to lowest layer**: Ask *"Could a 50ms unit/contract test have caught this?"* Push assertions as far down as possible (`L1` > `L3` > `L4`).
3. **Single minimal assertion**: Assert the exact invariant that broke, plus ≥1 neighbor case to prevent overfitting.
4. **Verify Red → Green**: Record failing output hash before fix (or via isolated regression test) and passing output hash after fix.
5. **Log in `evals/incidents/INDEX.md`**:
   `| ID | Date | Source | Layer1:Layer2 | Cheapest Layer | Test Locus | Status (draft/red-verified/merged) |`

---

## W4 · Paired decisions and repeated-run reliability

**Paired shadow comparison.** Use this when the question is whether a proposed decision policy improves on the current one on the same requests.

1. Before inference, freeze the independent case ID, expected decision (including the target when it matters), admission evidence, primary condition, and the layer being scored. Record the runtime configuration used by each arm. A small preflight can catch a missing model or dependency before spending a batch. Inspect coverage of the behaviors the comparison must measure. Label targeted supplements separately.
2. Count inputs, exclusions with reasons, and cases reaching the comparison. Use the same eligible case and context for each arm. Keep provider errors and missing observations separate from fallback decisions displayed by the host. Report each arm's errors over eligible cases. Compute semantic comparisons on the intersection valid for the named arms. A three-arm table needs its own common intersection.
3. Alongside total correct, count mistaken accepts prevented, new mistaken accepts, and previously correct accepts kept, blocked or sent to the wrong target. Show numerators and denominators. With zero previously correct accepts, retention is unmeasurable. Score the preset primary condition once per case. Option permutations measure sensitivity. Report the number of distinct cases that changed and the number of calls separately.

Use the project's existing scorer if it provides these counts. The optional [compare_decisions.py](../scripts/compare_decisions.py) reads one JSONL row per case for `--baseline NAME --candidate NAME`. The adapter supplies the frozen expected label and maps each arm's raw status to `ok`, `error` or `missing`. Successful observations include a decision label and whether they accepted. Error status takes precedence over any displayed fallback. Use `{"case":"c2","excluded":"already assigned"}` for an out-of-scope case. Keep raw observations and the adapter available for auditing the mapping.

```json
{"case":"c1","expected":"accept/team-a","arms":{"current":{"status":"ok","decision":"accept/team-a","accepted":true},"proposed":{"status":"ok","decision":"clarify","accepted":false}}}
```

**Repeated-run reliability.** Use the following procedure to measure independent repeatability after changing a model, prompt, tool definition or inference setting.

1. Freeze harness code, environment, and corpus snapshot hash; change **one variable** per experiment.
2. Disable action/prompt replay caches (`--no-cache` for `e2e`, fresh `conversation_id` per trial).
3. Run $k$ independent trials per case ($k=3$ dev check, $k=5$ release gate).
4. Compute both:
   - $\text{pass}@k$: capability existence
   - $\text{pass}^k$: user-facing reliability (gate requires $\text{pass}^k$ non-inferior to baseline, plus latency/token P95 within budget).
5. Manually inspect transcripts of at least 2 passing trials to verify **no silent self-recovery masking new tool errors** and **no grader false positives**.

---

## W5 · Release / Slice Gate Verdict（发版与切片验收门禁）

**When**: Closing a feature/slice, preparing hotload, or deciding `GO / CONDITIONAL_GO / NO_GO`.

1. Write down the last state or action the user actually requested, who must see it, and the applicable environment. Reference the original cases. Freeze those expectations before measuring. Use `scripts/eval-ultra gate` to match receipts to endpoints and `next --explain` to select the missing observation. For a one-off narrative review, apply the same checks manually and identify that review in the report. `validate_pack.py --report` checks report structure. [Evidence gate](evidence-gate.md)
2. Build the **Lane Coverage & Claim Table**:
   `| Lane | Command & Exit | Achieved Claim | Side Effect | Unverified Residual |`
3. Verify code/artifact lineage: deployed PID start time + file SHA256 or build commit (never trust static version strings alone after hot-patching).
4. Issue verdict:
   - `GO`: Required claims met, 0 blocking reds, residuals explicitly accepted.
   - `CONDITIONAL_GO`: Engineering gates (`L1–L3`) green, live `L4` or `real_write` gated on named human step.
   - `NO_GO`: Unresolved `product_bug`/`auth_acl`/`safety`, tampered tests, or `inconclusive` critical path.

---

## W6 · Sentinel Evaluator Audit（反作弊与测试集健康度自检）

**When**: Auditing agent-authored PRs, reviewing long autonomous `/loop` output, or cleaning flaky suites.

1. Run `python3 <skill>/scripts/validate_pack.py --root <repo> --strict-diff`.
2. Check every test diff against the **Reward-Hacking Red Flags**:
   - Deleted/commented `expect`/`assert` or narrowed input range without contract change.
   - Added `skip` / `xfail` / `|| true` / try-catch swallowing errors.
   - Increased timeouts or added `sleep()` instead of fixing synchronization.
   - Mocked out the exact boundary the test claims to verify.
   - Hardcoded benchmark/prompt example strings in production code.
3. Differential Prompt Audit (**TestJack** lite): Pick 1–3 passing cases, compare implementation directly against written spec/prompt requirements for **unchecked clauses**, and add a witness test if a clause was silently bypassed.
