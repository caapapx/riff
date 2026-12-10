---
name: rsi
description: 接管、续接、选择 RSI 工作流。
---

先读目标项目 AGENTS.md 及其指向的项目规则。继续已有任务时恢复范围、证据、未解决项、轮数与授权。需要独立审查时进入 rsi-review，修改审查机制或复盘事故时进入 rsi-retro。

具体方案或约束取舍走 `rsi-weigh`，固定候选的实测、同样本对照与证据门禁走 `rsi-eval`。常规实现按项目契约直接执行。对模型、席位、阶段或按类预授权的选择，用 [策略与回放](references/policy.md) 生成候选建议，真实派发、审批、提交和发布沿用项目授权及原生宿主。新的模型/策略先在冻结样本上 compare，再按项目许可试点；若严重漏判、越权、错误预算耗尽或监测失明，冻结相关模块并核实恢复条件。

在仅支持文件读取的宿主，按仓库根目录 `.agents/skills/rsi-review/SKILL.md` 和 `.agents/skills/rsi-retro/SKILL.md` 路由到对应正文。

需要本地闭环运行与治理时，可按需使用 `rsi run`（隔离 worktree 派发与探针）、`rsi ratchet`（开发/留出集卡点与 trace 导出）、`rsi memory`（跨任务经验检索与编译）、`rsi inbox`（异步审批卡片队列）和 `rsi autopilot`（`once` / `daemon` / `status` 闭环调度与唤醒）。
