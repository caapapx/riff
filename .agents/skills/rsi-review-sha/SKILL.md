---
name: rsi-review-sha
description: 审查指定 Git 提交或范围。
---

将提交或范围解析到完整 SHA，保留基线和实际 diff，按 rsi-review 执行。旧集成门禁文件使用归档协议，普通独审回执不能生成该批准。

旧 Superagent 或 bot lane 请求转为 `rsi legacy preview` 的只读核对。派工或集成通过当前项目授权的入口执行。

在仅支持文件读取的宿主，按仓库根目录 `.agents/skills/rsi-review/SKILL.md` 和 `.agents/skills/rsi-retro/SKILL.md` 路由到对应正文。
