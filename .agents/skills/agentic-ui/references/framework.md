# 框架：行为决定 UI（可迁移）

吸收业界方法的*工作方式*，不安装第三方 skill、不接托管 preview、不把作者入口跳到外部 MCP。

## 一句话

**系统行为（状态、工具、中断、流式增量、用户动作）决定出现哪块 UI；皮肤只负责诚实渲染。**

适用于对话、控制台短控制塔、表单向导、生成式结果卡——只要 UI 由运行态驱动。

## 四层

| 层 | 职责 | 产出 |
|---|---|---|
| Runtime Integration | 接入运行时 / API / 事件流 | 原始事件 |
| Observation Normalization | 归一成平台事实 | 稳定事实模型 |
| **Interaction Projection** | 事实 → **UI 意图** | 意图名（短、可枚举） |
| Surface Rendering | 意图 → 具体表面 | DOM / 卡片 / 终端… |

```text
runtime events / tool results / interrupts / form state
        │
        ▼
 Interaction Projection  →  intent names
        │
        ▼
 problem-id (+ kind)     →  Surface Rendering
```

投影输出的是意图名，不是某框架组件树，也不是某渠道的私有 JSON。

## 吸收：agent 行为决定 UI

- Agent / 工具 / 流式部分**选择**要出现的块，而不是先画空壳再塞字。
- 块来自**宿主预批准**集合；非法点名则拒绝。
- 人机等待（批准 / 澄清 / 编辑）是一等行为：中断 → 等人 → 继续，投影为独立意图，不是普通正文。

具体 npm 包名不写进作者默认步骤。与 Vercel AI SDK 的文档对照见可选适配器 [../library/methods/vercel-agent-ui.md](../library/methods/vercel-agent-ui.md)（L2，无依赖，可删）。

## 吸收：Modern Web Guidance

改 **Web** 表面的 HTML/CSS/客户端 JS 时，先查平台指南再写 ad-hoc。见 [platform-web.md](platform-web.md)。不覆盖后端契约与非 Web 渠道协议。

## 方法适配器（可插拔）

| 适配器 | 层 | 形态 | 迁走 |
|---|---|---|---|
| platform-web（Google MWG） | Web 平台写法 | CLI | 换检索源时改该文件 |
| vercel-agent-ui | Agent→UI 行为模式 | 文档对照 only | 删 `library/methods/…` + INDEX 行 |

适配器失效时只动 library；**不要**为跟风某 SDK 改四层模型。

## 作者决策顺序

1. 用户问题是什么？→ [philosophy.md](philosophy.md) / [taxonomy.md](taxonomy.md)
2. 对应哪条**行为意图**？（项目 pack 的事件表，或现场新建短表）
3. 落哪个 **problem-id / kind**？→ 活跃 pack 的 catalog，或通用风格块
4. 首屏 vs 折叠？→ [style.md](style.md)
5. Web 平台写法？→ platform-web
6. 外部方法对照（可选）→ [../library/INDEX.md](../library/INDEX.md) methods
7. 项目素材？→ 同 INDEX packs
