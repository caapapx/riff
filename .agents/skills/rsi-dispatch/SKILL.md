---
name: rsi-dispatch
description: 按项目许可委派有界任务。
---

从项目规则和用户授权确定可委派的范围与工具。默认优先由单智能体在当前上下文直接完成，仅在需要上下文隔离、无冲突并行推进、高风险对抗论证或独立最终验收时才触发委派（避免为了角色分工而强制拆子代理）。

发起多智能体写入派工前先只读探测并划分边界，随 `TaskPacket` 显式锁定 `OWNS`（负责路径）、`MUST_NOT_TOUCH`（禁改路径）与 `DONE_MEANS`（真实命令验收标准）；返工由独立终局验证驱动，最多 2 轮未收敛即升级给人。多宿主上下文交接与无头环境摩擦可写入共享协作面板，等待子代理完成时依赖事件唤醒，避免高频 `swarm status` 轮询。

授权窗口与架构不变量采用宿主无关的三层查找顺序，避免把 `rsi blackboard` 当成唯一前置依赖或硬瓶颈：
1. **Tier 1 — 当前会话显式授权（Current Session Grant）**：优先复用当前会话中用户已授予的有界授权窗口（模块、动作、环境角色、时效与停机条件）及实时约束。
2. **Tier 2 — 宿主协作板或 `rsi blackboard`（Host Board / `rsi blackboard`）**：当前会话无现成窗口时，读取宿主原生消息板/协作线程，或已启用时的 `rsi blackboard`（`rsi blackboard grant`、`rsi blackboard post --kind invariant`）；若当前宿主未启用 `rsi blackboard` 或无 CLI 权限，不阻断派工，顺延到第 3 层。
3. **Tier 3 — 项目滚动交接（Project Handoff）**：读取项目指定的单一滚动 handoff、契约或本地账本记录以恢复已授予范围、轮数与未决项；三层均无有效窗口时，再向人申请缺失授权。

旧 Superagent 或 bot lane 请求转为 `rsi legacy preview` 的只读核对。派工或集成通过当前项目授权的入口执行。

在仅支持文件读取的宿主，按仓库根目录 `.agents/skills/rsi-review/SKILL.md` 和 `.agents/skills/rsi-retro/SKILL.md` 路由到对应正文。
