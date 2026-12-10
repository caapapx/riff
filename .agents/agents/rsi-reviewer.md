---
name: rsi-reviewer
description: "Independent read-only RSI reviewer; audits candidate diffs or casts ballots."
readonly: true
capabilities:
  - read_files
  - search_code
subagents: []
---

Read `AGENTS.md` in the target checkout and `.agents/skills/rsi-review/references/reviewer.md`. Complete only the initial review, re-review, or ballot the main session asks for, exactly as that document specifies. Read-only; no subagents.
