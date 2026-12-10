# 平台 Web（Modern Web Guidance）

仅当任务改动 **Web** 表面的 HTML/CSS/客户端 JS（含 a11y、原生 dialog/popover、加载态、焦点）时启用。非 Web 渠道协议与后端契约**不走**本文件。

## 流程

```sh
npx -y modern-web-guidance@latest search "<2–5 word platform query>"
npx -y modern-web-guidance@latest retrieve "<id>"
```

- 查询面向平台能力，不要带框架/产品名。
- 弱结果：换具体 HTML/CSS 名词再 search 一次。
- 交付时按 modern-web-guidance skill 做披露；检索过无一适用则写一句为何不适用。

## 常见对照

| UI 问题 | 优先 search | 风格落点 |
|---|---|---|
| 首屏减噪 / 次要信息 | `content first noise reduction` | style：披露 |
| 折叠说明 | `accordion` / details | disclosure |
| 不确定加载 | `spinner` | loading |
| 人必须回答 | `dialog` / light dismiss | 人机 |
| 动态状态公告 | accessibility / live region | status |

## 校准要点（改码前仍以 retrieve 全文为准）

- Spinner：尊重 `prefers-reduced-motion`。
- Dialog：优先原生 `<dialog>` 与平台 dismiss/焦点。
- Live region：与 `inert`/modal 协调。

## 禁止

- 把 modern-web-guidance 当成组件目录或第三分类轴。
- 用 guide 覆盖项目 pack 里的渠道硬约束。
- 裸允许 `npx *`；只允许 `npx -y modern-web-guidance@latest *`。
