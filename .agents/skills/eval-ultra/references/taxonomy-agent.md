# Agent, Pipeline & Harness Taxonomy（智能体与管线扩展归因，仅 A2–A4 按需加载）

> **Hard Skip Rule**: Load this file **ONLY** when `eval.profile.yaml` includes `A2`, `A3`, or `A4` **AND** Layer-1 triage in `taxonomy-core.md` landed on `harness_or_model` (or during W4/S4/S6). Pure `A1` projects NEVER read this file.

---

## Layer 2B: Semantic, Tool & Harness Root Causes

| Code | Decisive Evidence | Patch Priority（优先补丁层，严禁倒置） |
| --- | --- | --- |
| `routing` | Dispatched to wrong agent, skill, or execution mode | 1) Deterministic router rule / metadata → 2) Skill trigger description |
| `grounding_context` | Source doc/state omitted, historical value mistaken for current confirmed fact, silent truncation | 1) Context builder provenance tags → 2) Explicit truncation/candidate marker |
| `tool_discovery` | Right tool invisible, overlapping descriptions, >30 ungrouped tools | 1) Namespace/role scoping → 2) Disambiguate tool schema docs |
| `tool_schema` | Valid intent failed on strict type/enum/length or opaque error string | 1) Validator + self-explanatory error code → 2) Schema examples |
| `decision_policy_hitl` | Premature/repeated clarification, skipped required approval, or plain chat text treated as authenticated decision | 1) Deterministic policy/auth gate → 2) Prompt boundary note |
| `state_continuity` | Re-asked confirmed slot, dropped attachment/wait binding across turns or context compaction | 1) Durable state/wait store → 2) Compaction summary schema |
| `recovery` | Auto-resent on `unknown`, swallowed timeout, or reopened terminal task | 1) Explicit `unverified` state + one-shot continuation → 2) Harness timeout guard |
| `model_capability_ceiling` | Context, tools, and guards verified clean across $k$ trials, yet reasoning still fails | 1) Decompose into code + smaller semantic step → 2) Swap/upgrade model via W4 `pass^k` |

---

## Patch Discipline（Agent 缺陷修复顺序铁律）

1. **Mechanical guard / schema / state invariant** first (if code can enforce it, never ask the LLM to remember it).
2. **Tool interface & structured error feedback**.
3. **State / provenance / checkpoint persistence**.
4. **Bounded prompt edit** (1 hypothesis per round; verify target case + ≥1 neighbor; revert if `inconclusive`).
5. **Model swap** last (must pass W4 $\text{pass}^k$ non-inferiority + latency/cost budget).
