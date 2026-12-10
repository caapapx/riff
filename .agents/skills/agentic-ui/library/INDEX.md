# Library · 素材、方法适配器与项目包

核心 skill（`references/`）保持**可迁移**。本目录只放：

1. **methods/** — 可插拔方法适配器（文档对照；默认可删，不进运行时依赖）
2. **packs/** — 某产品/仓库的落点、渠道硬约束、事件表、词表
3. **（未来）shared/** — 跨项目可复用但非规范的素材（动效脚本、上游摘录）

作者默认**不读**本目录；仅当 SKILL 点名、用户点名外部方法、或工作区命中 pack 激活条件时才打开。

## 已登记 methods

| id | 状态 | 何时打开 | 入口 |
|---|---|---|---|
| `vercel-agent-ui` | active（L2，无 npm） | 用户点名 Vercel / AI SDK / streamUI / generative UI，或要把官方示例翻译进 pack | [methods/vercel-agent-ui.md](methods/vercel-agent-ui.md) |
| `apple-liquid-glass` | active（L2，无 npm） | 用户要求 Apple / macOS 26 / iOS 26 Liquid Glass 玻璃质感、SF 排版与原生控制中心审美 | [methods/apple-liquid-glass.md](methods/apple-liquid-glass.md) |
| `orbital-halftone` | active（L2，无 npm） | 用户要求航天测控暗场、45° 半调点阵滤网、黑体热光谱与轨道抛物线视觉动线 | [methods/orbital-halftone.md](methods/orbital-halftone.md) |

Google modern-web-guidance 的作者入口在核心 [../references/platform-web.md](../references/platform-web.md)（CLI），不是本表。

## 已登记 packs

| id | 何时激活 | 入口 |
|---|---|---|

## 新增 method 约定

```text
library/methods/<id>.md
  状态 / 官方入口 / 吸收对照 / 不对齐项 / 升级与迁走
```

- 不把「必须安装某 SDK」写进核心 ACTION REQUIRED。
- 迁走 = 标 `superseded` 或删文件 + 改 INDEX；`references/` 不动。

## 新增 pack 约定

```text
library/packs/<id>/
  README.md           # 激活条件、读序、硬约束索引
  catalog.md          # 问题 id × 表面落点（可选）
  …
```

- 不把产品路径写回 `references/`。
- 换仓库迁移 skill：**拷贝 references + SKILL**；methods/packs 按需另带。
