---
name: rsi-merge-int
description: 核对集成条件和明确的合并授权。
---

核对目标仓库与分支、独审、人审、稳定候选的验证及明确合并授权。按目标项目的集成机制执行；缺条件时列出具体缺项。旧 lane 或积分支名称不得从入口名推定。

旧 Superagent 或 bot lane 请求转为 `rsi legacy preview` 的只读核对。派工或集成通过当前项目授权的入口执行。

在仅支持文件读取的宿主，按仓库根目录 `.agents/skills/rsi-review/SKILL.md` 和 `.agents/skills/rsi-retro/SKILL.md` 路由到对应正文。
