# 2026–2027 Product Archetypes & Ecosystem Mapping（产品五谱系与社区对标）

`eval-ultra` classifies software by **source of uncertainty × blast radius of side effects** rather than programming language. A repository declares `archetypes: [...]` in `evals/eval.profile.yaml` and activates only the matching rules.

---

## 1. The Five Archetypes（五大产品谱系）

| ID | Archetype | Typical 2026–2027 Products | Primary Failure Modes | Default Grader Stack | Natural Claim Ceiling |
| --- | --- | --- | --- | --- | --- |
| **A1** | **Deterministic Core**<br>确定性软件 | Web/Mobile SaaS, REST/GraphQL/gRPC, compilers, SDKs, databases, CLI tools | Schema drift, state race, off-by-one, broken locator, viewport overflow, auth bypass | **100% deterministic**: unit/contract assertions, property-based tests, mutation score, DOM role assertions | `L4_observable` |
| **A2** | **Data & Semantic Pipelines**<br>数据与语义管线 | Hybrid RAG, rerankers, Text-to-SQL, document/PDF parsers, feature stores, voice ASR→NLU | Hallucinated citation, chunk truncation, silent schema coercion, alias/tolerance mismatch, latency tail | **Two-stage hybrid (BADGER pattern)**: 1x semantic/structural alignment → 100% deterministic cell/span scoring + golden fixtures | `L3_executed` (single) / `L5_pass_k` (live drift) |
| **A3** | **Conversational & Tool Agents**<br>对话与工具智能体 | Enterprise Copilots, MCP tool servers, customer/HR/seal bots, realtime multimodal assistants | Wrong route/skill, invented tool args, ungrounded context, premature/missing HITL, prompt injection | Deterministic tool-call & state assertions first; trajectory rules; calibrated rubric judge only for open prose | `L3_executed` / `L4_observable` + `L5_pass_k` ($k\ge 3$) |
| **A4** | **Autonomous & Long-Horizon Harnesses**<br>自主长程 Harness | Coding agents, Browser/Computer-Use agents, multi-agent swarms, background `/loop` & RSI daemons | Reward hacking (weakening tests), context compaction amnesia, runaway cost/loops, sandbox escape, stale replay | Isolated container/worktree diff + **Sentinel** anti-tamper check + replayable witness tests (**TestJack** pattern) | `L4_observable` in sandbox; `L2` on live unless gated |
| **A5** | **Workflow & External-World Bridges**<br>工作流与外部世界桥接 | Approval/OA/ERP/finance flows, CI/CD & infra deployers, IM/email egress, IoT/robotics/vehicle control | Duplicate delivery on `unknown`, unauthorized actor approval, half-committed saga, prod test pollution | **State-machine invariants + isolated doubles**; strict `retries: 0` on live probes; human-signed release gates | `L2_plan_or_preview` (live safe) / `L3–L4` only with isolated double or human grant |

---

## 2. Community Benchmark & Framework Crosswalk（社区高星方案对标与取舍）

Why build/use `eval-ultra` alongside existing tools? Because execution frameworks solve **how to run**, while `eval-ultra` governs **what a run actually proves**:

| Ecosystem Reference | What Community Uses It For | What `eval-ultra` Adopts | What `eval-ultra` Explicitly Rejects / Bounds |
| --- | --- | --- | --- |
| **Playwright / Vitest / Pytest** | Industry-standard deterministic E2E & unit runners | Primary L1/L4 execution engines; role-based locators; trace & failure-page hooks | Fragile CSS/copy selectors; blind `sleep()` waits |
| **e2e-inc/e2e** (`@e2e-dev/web`, `@e2e-dev/mobile`) | Unified Web + iOS/Android API; `agent.act()` cached into `.e2e/cache` for zero-token replay | Optional W2 exploration & cross-platform UI runner; `retries: 0` for stateful flows; deterministic mode without `agents` block | Using a second uncalibrated LLM (`agent.assert`) as sole business oracle; committing secret-bearing caches |
| **UK AISI Inspect AI** | Composable `Dataset + Solver + Scorer` + sandboxed agent/coding-CLI evals | Clean separation of sample dataset, execution solver, and independent scorer; sandbox isolation | Forcing Python/Inspect runtime onto pure TS/Go/Rust A1 projects |
| **Promptfoo** | YAML matrix evals + OWASP LLM Top-10 / NIST red-teaming | Specialist S1 security/injection matrix & declarative prompt regression | Treating local single-turn pass rates as multi-turn workflow proof |
| **RAGAS & BADGER (2026)** | Reference-free RAG metrics; two-stage LLM structural alignment + deterministic scoring | Stage-1 alignment → Stage-2 deterministic scoring for A2 pipelines | Pure LLM-as-judge numerical scoring with run-to-run variance |
| **Tolokaforge & SWE-bench** | Multi-turn tool-agent & coding-CLI harnesses in network-isolated containers | Harness-level evaluation (testing the CLI/scaffolding, not just bare model); state hash grading | Heavy Docker cluster requirement for simple local unit gates |
| **TestEvo-Bench & TestJack (2026)** | Commit-anchored test co-evolution; auditing agent "passes" against prompt requirements | **W0+ Co-Evolution** on feature diffs + **W6 Sentinel** auditing against reward hacking | Unbounded LLM mutation cost on every trivial commit |
| **Anthropic Agent Eval Practice** | Capability set vs Regression set; `pass^k` vs `pass@k`; read transcripts before trusting scores | Capability→Regression graduation; `L5_pass_k` for user-facing reliability; mandatory raw-evidence triage | Trusting aggregate dashboard percentages without transcript sampling |

---

## 3. Selecting Archetypes for Common Composite Products（常见复合产品选型示例）

- **Classic SaaS / Admin Console / Microservice** → `[A1]` (add `A5` if Stripe/webhook/email egress exists).
- **Knowledge Base / Enterprise Search / BI Copilot** → `[A1, A2, A3]`.
- **Agent OS / Multi-Agent Control Plane** → `[A1, A3, A4, A5]`.
- **DevOps / Cloud Infrastructure Copilot** → `[A1, A3, A4, A5]` with strict `A5` `probe_only` default.
- **Standalone SDK / Compiler / Algorithm Library** → `[A1]` (+ property & mutation specialists).
