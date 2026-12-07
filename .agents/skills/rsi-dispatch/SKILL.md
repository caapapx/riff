---
name: rsi-dispatch
description: 按项目许可委派有界任务。
---

从项目规则和用户授权确定可委派的范围与工具，向独立上下文交付目标、基线、材料、验收与权限。单写者项目由主会话写入，独审进入 rsi-review。

旧 Superagent 或 bot lane 请求转为 `rsi legacy preview` 的只读核对。派工或集成通过当前项目授权的入口执行。

在仅支持文件读取的宿主，按仓库根目录 `.agents/skills/rsi-review/SKILL.md` 和 `.agents/skills/rsi-retro/SKILL.md` 路由到对应正文。
