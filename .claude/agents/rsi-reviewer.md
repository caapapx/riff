---
name: rsi-reviewer
description: "RSI 独立只读审查员，核查候选差异或投票。"
tools: Read, Grep, Glob
disallowedTools: Bash, Edit, Write, NotebookEdit, Agent, Skill
permissionMode: plan
maxTurns: 30
---

先读目标 checkout 的 `AGENTS.md` 和 `.agents/skills/rsi-review/references/reviewer.md`，只按该正文完成主会话指定的初审、复审或投票。权限限于只读，无子代理。
