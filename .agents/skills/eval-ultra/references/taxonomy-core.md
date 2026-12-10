# Core Failure Taxonomy（通用软件故障归因，A1–A5 共用底座）

> **Context-Pruning Note**: Non-agent projects (`archetypes: [A1]` or `[A1, A5]`) read **ONLY** this file for W1 Triage. Skip `taxonomy-agent.md` completely.

---

## Step 0: Mandatory Raw Pre-Read（归因前置硬动作）

Read in order before labeling:
1. **`failure-page.txt` / UI snapshot / stderr tail** (actual surface state at failure).
2. **First failing assertion & top 20 stack lines** (ignore cascading errors).
3. **Boundary telemetry** (HTTP status & `Content-Type` — e.g. `200 text/html` SPA fallback vs `401/422 application/json`; DB/ledger counter diff; PID `StartedAt` & file SHA256).

Missing or stale raw evidence → **`inconclusive`** (add instrumentation; make zero code claims).

---

## Layer 1: Primary Triage Bucket（第一层：6 类快速定责）

| Bucket | Decisive Evidence | Immediate Action |
| --- | --- | --- |
| **`product_bug`** | Valid env + deterministic input → wrong status/state, 5xx, schema error, ACL leak, or broken contract | Drill into Layer 2A below; write minimal red→green regression |
| **`test_bug`** | Product followed contract, but test used stale selector, raced streaming UI (asserted "Send" while "Stop" active), hardcoded clock, or wrong `expect` | Fix test synchronization/locator without weakening business assertion |
| **`env_or_data`** | `ECONNREFUSED`, expired token, missing `.env` key, stale PID survived `SIGTERM`, missing seed data, disk/OOM | Fix/report environment or ops state; **do not** edit product or test logic |
| **`nondeterminism_flake`** | Same commit + env passed and failed within recent $N$ runs due to shared state or race | Isolate state; replace `sleep` with condition; ≥3 occurrences → escalate to `product_bug` or `test_bug` |
| **`harness_or_model`** | *(Only when project enables `A2`/`A3`/`A4`)* Infra clean, but pipeline/agent misrouted, lost turn state, hallucinated tool args, or hit model limit | **Now load [taxonomy-agent.md](taxonomy-agent.md)** |
| **`inconclusive`** | Missing raw logs/page dump, or multiple variables changed simultaneously | Re-run single-variable clean capture |

---

## Layer 2A: Core Software Root Causes（通用软件根因 → 最便宜修复层）

| Code | Pattern | Cheapest Regression Layer |
| --- | --- | --- |
| `contract_drift` | Request/response schema, composite ID `max_length`, MIME type, or OpenAPI client out of sync | Schema/API contract unit test (`L1_unit_contract`) |
| `state_transition` | State-machine dead-end (e.g. terminal parent blocking valid open child/wait), illegal status jump | State-machine unit test (`L1_unit_contract`) |
| `auth_acl` | Horizontal user/tenant leak, missing owner check, or false deny on legitimate derived session | Principal/ACL matrix test (`L1` + `L3`) |
| `idempotency_side_effect` | Duplicate click/webhook creates second record, or preview/dry-run mutates business state | Replay & counter-diff test (`L1` / `L2`) |
| `ux_render` | Blank screen, hydration error, buffered SSE, horizontal overflow at `390px`, missing a11y role | Component test (`L1`) + viewport E2E (`L4_observable`) |
| `concurrency_timing` | Lock contention, orphan background task, cancellation leaving partial write | Deterministic barrier/cancellation test (`L1`) |

---

## Chronic Red Rule（慢性红治理）

Red for **≥3 consecutive runs/days** = `CHRONIC_RED`. Mandatory fields: `owner` + `due_date` + one of `Fix | Quarantine (with incident ID, never silent skip) | Demote Claim`.
