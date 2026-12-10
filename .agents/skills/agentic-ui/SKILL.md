---
name: agentic-ui
description: Portable UI design style for agent-driven and state-driven surfaces — philosophy, behavior→UI framework, composition/restraint rules, taxonomy, and modern-web-guidance. Project catalogs and channel hard rules live in optional library packs. Use when agentic-ui, generative UI, HITL, status/disclosure patterns, Admin control-tower cleanup, A2UI, AG-UI, Vercel agent UI, or modern-web-guidance.
---

# agentic-ui

可迁移的 **UI 设计 style + 决策方法**。核心在 `references/`；产品落点、渠道硬约束、上游素材在可选 [library packs](library/INDEX.md)。

吸收：「行为决定 UI」投影方法 + Google **modern-web-guidance**（Web CLI）。Vercel 等为可选 [方法适配器](library/INDEX.md)（L2 文档对照，**无 npm**）。**禁止**安装第三方 UI skill、调用托管 preview、或把工作流跳到外部 MCP。

**ACTION REQUIRED**

1. 读 [philosophy.md](references/philosophy.md)、[framework.md](references/framework.md)、[style.md](references/style.md)。
2. 用 [taxonomy.md](references/taxonomy.md) 四问给当前块归类（一名一问题）。
3. 改 **Web** HTML/CSS/客户端 JS → [platform-web.md](references/platform-web.md)（modern-web-guidance search/retrieve）。
4. **方法适配器（可选）**：用户点名 Vercel / AI SDK / generative UI 时读 [library/methods/vercel-agent-ui.md](library/methods/vercel-agent-ui.md)；用完对照即可，不装包。
5. **项目 pack（可选）**：若用户点名某产品，或工作区命中 [library/INDEX.md](library/INDEX.md) 的激活条件，再读该 pack 的 `README.md` → catalog / 硬约束。没有 pack 时不要发明产品路径进核心。没有项目 pack 时不要把业务路径硬编码进核心 `references/`。
6. 过不了四问就停；需要新问题 id 时写进**活跃 pack**（或宿主设计文档），不要写回 `references/`。

## 核心 vs 素材

| 层 | 路径 | 迁移时 |
|---|---|---|
| Style / 框架 | `references/*` | 整包带走 |
| 方法适配器 | `library/methods/*` | 可删可换；删了不影响 style |
| 项目契约与资产 | `library/packs/<id>/` | 按产品另带或新建 |
| 仓内代码落点表 | 如 `docs/tooling/…` | 留在宿主仓 |

## 读序

1. 本文件 → philosophy → framework → style
2. taxonomy
3. 按需 platform-web
4. 按需读取 method adapter（`library/methods/`）或目标项目自建 pack，不要把项目特例写回核心 `references/`。
5. [MIGRATION.md](MIGRATION.md)
