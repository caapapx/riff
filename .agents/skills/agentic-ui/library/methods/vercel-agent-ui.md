# Method adapter：Vercel agent → UI（L2）

**状态**：`active`（可插拔参考；**非**运行时依赖）
**记录日**：2026-11-13
**官方入口（查新时以官网为准）**：

- Generative UI（推荐生产路径）：https://ai-sdk.dev/docs/ai-sdk-ui/generative-user-interfaces
- Chatbot tool usage / HITL 工具：https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-tool-usage
- RSC `streamUI`（实验，官方建议迁到 AI SDK UI）：https://ai-sdk.dev/docs/ai-sdk-rsc/streaming-react-components
- RSC → UI 迁移：https://ai-sdk.dev/docs/ai-sdk-rsc/migrating-to-ui

本文件是 **方法适配器**：把 Vercel 公开模式翻译成本 skill 的 style/framework 语言。
**禁止**因此 `npm i ai` / `@ai-sdk/*`，禁止把 Vercel 组件名写进 catalog id。

## 我们吸收的（与包无关）

| Vercel 说法 | 本 skill |
|---|---|
| 模型经 **tools** 决定出现哪块 UI | [framework](../../references/framework.md)：行为决定 UI |
| tool 结果 → 宿主 React 组件 | 封闭词表 / pack 的结果卡 kind；未知则拒绝或降级 |
| tool 需用户确认再 `addToolOutput` | 人机意图（HITL），不是普通 message |
| `streamText` + 客户端按 `parts` 渲染 | 投影层出意图，表面层按 problem-id 渲染 |
| AI SDK RSC `streamUI` / `createStreamableUI` | **不推荐跟进生产**；官方标实验并导向 AI SDK UI |

## 对照（刻意不对齐的）

| Vercel | 本 skill |
|---|---|
| `useChat` / message `parts` 形状 | 宿主自有消息模型；只对齐「有工具部件」这一意图 |
| `tool-${name}` 类型名 | pack 内 matcher / kind，不用 Vercel 类型字符串当 id |
| Next.js App Router 示例 | 可选；不绑框架 |
| AI Elements / 托管模板壳 | **不收录**（与「宿主壳自有」冲突） |

## 何时打开本笔记

- 用户点名 Vercel / AI SDK / streamUI / generative UI / tool UI
- 要把外部示例**翻译**进当前 pack 的意图表或结果卡
- 评估「要不要上 L3 实验依赖」之前（默认答案仍是不上）

## 升级与迁走

| 信号 | 动作 |
|---|---|
| 官网大改路径或废弃 RSC 叙事 | 改本文件链接与对照表；**不动** `references/` |
| 连续多轮 UI 任务用不上本笔记 | 文首标 `superseded`，INDEX 降级；核心 style 保留 |
| 决定做对照实验 | 仅在独立分支 / 实验 pack 装依赖（L3）；仍不写进核心 ACTION REQUIRED |
| 产品运行时全面改用 AI SDK UI | **另开决策**（L4）；本适配器改为迁移说明书，不是默认作者步骤 |

卸载本适配器：删本文件 + INDEX 行；alias 里的 Vercel 行改指 framework 即可。不影响 packs 与核心 style。

## 与 Google 适配器的关系

| 适配器 | 层 | 形态 |
|---|---|---|
| [platform-web](../../references/platform-web.md)（MWG） | Web 平台写法 | **CLI 真接**（npx guidance） |
| 本文件（Vercel） | Agent→UI 行为模式 | **文档对照 only** |

两者并列、可单独卸；不要对称升级成「都要装 SDK」。
