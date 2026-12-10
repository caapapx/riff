# Claim Ladder & Side-Effect Matrix（L0–L5 证据诚实阶梯与副作用矩阵）

The single highest-leverage contribution of `eval-ultra`: **separating "the command exited 0" from "what reality was actually proven."**

---

## 1. The Six Claim Levels（六级证据阶梯）

| Level | Identifier | Definition（证明了什么） | Typical Evidence | What Remains UNVERIFIED（仍未证明什么） |
| --- | --- | --- | --- | --- |
| **L0** | `L0_static` | Syntax, types, lint, schema validation, build bundle, or dry-run config parsed cleanly | `tsc --noEmit`, `ruff`, `vite build`, OpenAPI diff exit 0 | Any runtime execution or logic correctness |
| **L1** | `L1_unit_contract` | Isolated logic, state machine, or API contract passed with mocks/fakes/in-memory DB | `pytest`, `vitest`, `go test`, Pact/mock transport output | Real service wiring, network/auth config, live model behavior, real UI rendering |
| **L2** | `L2_plan_or_preview` | Real deployed/local stack processed read-only query, routing, dry-run preview, or human confirmation card **without** irreversible business writes | Live `/v1/dispatch` read-only SSE, plan card snapshot, DB write-counter diff = 0 | Post-approval execution, external system acceptance, real write side effects |
| **L3** | `L3_executed` | End-to-end execution completed against real (or explicitly declared isolated-twin) backend; state transition persisted and verified | API response + read-back DB/ledger state + audit row | Real user terminal rendering (CSS/viewport/JS hydration/IM card layout) |
| **L4** | `L4_observable` | Verified on the **actual user surface** (real browser DOM, mobile simulator/device, real IM client card) with console/network clean and state persistent across reload | Browser snapshot/screenshot + `console.error == 0` + reload check + L3 backend proof | Multi-run stability under model/network variance (for A2–A4) |
| **L5** | `L5_pass_k` | Non-deterministic path achieved `L3` or `L4` across **$k$ consecutive clean-state trials** ($\text{pass}^k = 1.0$, default $k=3$ smoke / $k=5$ gate) | $k$ trial logs with distinct session IDs, latency/cost bounds, 0 silent retries | Out-of-distribution inputs not in corpus; unapproved production environments |

---

## 2. Anti-Inflation Composition Rules（严禁注水合成规则）

1. **No Horizontal Promotion（禁止平级拼凑升档）**：  
   `5000 × L1_unit_contract` + `healthz 200` + `login page renders` = **`L1_unit_contract` + smoke**, never `L4_observable` for a business workflow.
2. **Surface Fidelity（表面保真）**：  
   Calling HTTP `/api/...` directly via `curl` or `fetch` inside an E2E runner proves at most **`L3_executed` (`surface: api`)**, even if launched by Playwright/e2e. To claim **`L4_observable` (`surface: web|mobile|im`)**, the user surface itself must render and drive the interaction.
3. **Mock/Twin Ceiling（替身封顶）**：  
   When an external dependency (LLM, OA, payment gateway, IM webhook) is replaced by a mock or local twin, the run's claim for that boundary is capped at **`L1_unit_contract` (in-proc mock)** or **`L3_executed [isolated-twin]`** — always explicitly tagged `[twin: <name>]`.
4. **Healed / Retried Runs（自愈与重试降格）**：  
   - If a test passes only on retry (`attempt > 1`), cap at `flaky` — never `L5_pass_k`.  
   - If an agentic runner (`e2e` / Healer) dynamically re-discovers a broken selector, record `status: healed_candidate` — it proves product reachability (`L3/L4`) only after a human reviews whether the broken selector hid a real UX regression.
5. **`pass@k` vs `pass^k`（碰运气 vs 可靠性）**：  
   - $\text{pass}@k$ ("at least 1 of $k$ succeeded") measures **capability ceiling** (useful in R&D / search).  
   - $\text{pass}^k$ ("all $k$ of $k$ succeeded from clean state") measures **production reliability**. User-facing gates (W4/W5) must use $\text{pass}^k$.

---

## 3. Side-Effect Classification & Retry Matrix（副作用分级与重试禁令）

Every case and live probe must declare its `side_effect` level:

| Class | Meaning | Auto-Retry Allowed? | Unattended Loop (`T2`) Allowed? | Required Proof |
| --- | --- | --- | --- | --- |
| `none` | Pure offline/in-memory/static check | Yes (for infra flake diagnosis only) | **Yes** | Exit code + source hash |
| `probe_only` | Hits live staging/canary read-only or preview endpoints; zero business state mutation | Max 1 connection retry before request sent; **0 after send** | **Yes** (on non-prod) | Before/after write-counter snapshot diff == 0 (document known cache/upload temp copies separately) |
| `isolated_write` | Mutates disposable sandbox, test tenant, or twin ledger | **No (`retries: 0`)**; use fresh correlation ID per trial | **Yes** (within sandbox quota) | Scoped cleanup or isolated namespace verification |
| `real_write` | Mutates shared ledger, sends external IM/email/SMS, triggers OA/ERP/payment/prod deploy | **Forbidden (`retries: 0`; `unknown` = stop)** | **No (`T3` human authorization per scope)** | Explicit user authorization ref + idempotency key + post-write reconciliation |
