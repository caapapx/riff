# damn - 智能技术调研与方案评估 Skill

`damn` 用可追溯的证据回答技术问题，包括选型、竞品对比、架构评审和既有约束的治理。成本影响决策时再算 ROI。

## 功能特性

- **5阶段结构化流程**: 问题理解 → 数据源规划 → 执行调研 → 多角色分析 → 输出报告
- **问题类型 × 模式**: measurable / strategic / landscape 与 快速/标准/深度 正交裁剪
- **3种工作模式**: 快速契约(≤8源) / 标准(≤15源) / 深度(≤25源)
- **Prompt 门禁**: `/damn prompt <原文>`（`damn.gate.prompt`）只纠错、补全 prompt，不进入调研；见 `references/prompt-gate.md`
- **证据分级**: L1 一手测量 → L4 弱二手；置信度据此校准
- **多角色协作**: 标准/深度按需启用；快速模式跳过
- **科学方法论**: 第一性原理、可测则先测、辩证法、触发式 ROI
- **可选互联网能力层**: 按需使用 Agent Reach 的健康检查与渠道路由；不可用时回退现有 Web/MCP，不阻塞调研
- **对话内展示契约**: 阶段卡/探测卡/决策卡 + Mermaid；独立综述按需解释证据关系，详见 [SKILL.md 综述策略](SKILL.md#标准深度对话内输出契约必须遵守)；Presentation gate 见 `references/quality-gates.md`

## 使用场景

- 技术选型决策（框架、数据库、云服务等）
- 竞品分析与对标
- 架构决策、固定方案评审、既有架构约束的保留或退役
- ROI与成本效益分析
- 技术可行性研究

### 同一问题的不同问法

| 输入 | 交付 |
| --- | --- |
| `/damn 恢复状态该由分析模块还是调度器写？` | 比较两个写入边界的代价，给出推荐及改变推荐的条件。 |
| `/damn 评审这份协议，超时重试是否会重复恢复？` | 固定协议，用失败路径检验承诺，给出裁定和证据。 |
| `/damn 旧入口仍绕过统一登记，这条规则还值得保留吗？` | 查原约束和真实入口，比较保留、修正或退役的后果。 |
| `/damn 对照这两组压测结果，哪个吞吐更高？` | 直接做可测对照。 |

“评估是否可行”交付判断。“评估，可行就改并验证”还包含条件成立后的实施。快速、标准、深度仍按问题本身选择。详见 [架构判断](references/architecture-review.md)。

## 测试结果

### 质量指标
- [回归用例](evals/evals.json) 包含技术选型、可测对照、架构决策、固定目标评审与治理。
- 入口边界用例覆盖仅改 prompt、继续已有评审、纯工程任务，以及实施条件成立和证据不足两种混合请求。

### 效率指标（历史记录，未复核）
> 以下数字未附复现命令、基线与样本量，按 L4 看待；不构成能力证明。引用前须重新测量。
- 平均响应时间: 42.8s (比baseline快19%)
- Token使用: 19105 (比baseline少2%)
- 复杂场景提升明显: 微服务迁移决策快52%

## 目录结构

```text
private/damn/
├── SKILL.md              # Skill定义文件
├── references/
│   ├── presentation-widgets.md     # L0 微件与综述可选关注点
│   ├── quality-gates.md            # Routing / Claim / Presentation gates
│   ├── architecture-review.md      # 架构决策、评审和治理的证据与完成条件
│   ├── research-workflow.md        # 标准、深度及外网调研的五阶段细则
│   ├── word-count-guide.md         # 模式建议字数与输出提纲
│   ├── prompt-gate.md              # /damn prompt 门禁
│   ├── format-analysis.md          # L0/L1/L2 分层说明
│   ├── chart-playbook.md           # L2 Mermaid/PNG 选用（按需 Read）
│   ├── capability-routing.md       # 能力路由与回退
│   ├── source-routing.md           # 意图矩阵与适配器清单
│   ├── code-retrieval.md           # 本地代码检索：工具组合与索引证据门禁
│   ├── host-adapters.md            # 宿主映射
│   ├── harness-contract.md         # 子代理/预算契约
│   ├── toolchain-matrix.md         # 本机工具必选/可选与回退
│   ├── html-report-guide.md        # HTML 报告结构与样式约定
│   ├── damn-charts.example.json
│   └── report-data.example.json    # HTML 报告数据示例
├── scripts/
│   ├── doctor.sh                   # 本机工具探测 / 建议 / 可选安装
│   ├── install-global.sh
│   ├── uninstall-global.sh
│   ├── render_damn_charts.py       # 可选 PNG（matplotlib）
│   ├── generate_markdown_report.py # Markdown + ASCII 报告
│   └── generate_html_report.py     # 交互式 HTML 报告
├── evals/
│   └── evals.json       # 测试用例定义
└── README.md
```

## 互联网能力层

`damn` 不复制 Agent Reach 的平台实现，也不把它作为硬依赖。涉及网页、GitHub、全网搜索或社区讨论时，按 `references/capability-routing.md` 先规划证据，再按需检查目标渠道的健康状态和实际后端。未安装、未登录、后端异常或限流时，回退到现有 Web/MCP/官方来源，并在证据账本和置信度中披露限制。

该集成不会自动安装依赖、登录平台、读取/提取/注入 Cookie，或回显 Token。社区内容默认只作为 L3/L4 的体验与风险信号。

### 本机工具链探测（新机推荐）

```bash
bash ./private/damn/scripts/doctor.sh            # 探测 required / optional / 代码检索
bash ./private/damn/scripts/doctor.sh --suggest  # 打印安装/登录/索引刷新建议
bash ./private/damn/scripts/doctor.sh --json --write-profile ~/.config/damn/capability-profile.json
bash ./private/damn/scripts/doctor.sh --code-root /path/to/repo --json  # 指定要探测索引的仓库
bash ./private/damn/scripts/doctor.sh --install charts   # 仅可选：matplotlib/numpy
```

分级与回退见 `references/toolchain-matrix.md`。默认不装 Agent Reach / 搜索 API、不建/刷索引；密钥只检查 `set|unset`，不回显。

### 本地代码检索依赖（可选增强）

damn 自带一组可独立工作的检索入口，换到没挂 MCP 的宿主也能定位源码；与已挂的代码检索 MCP 不冲突，同一份索引只维护一次。

| 工具 | 作用 | 缺失/回退 |
| --- | --- | --- |
| `rg` | 已知文件/函数/配置的精确查找 | `grep -R`，标注回退 |
| `zg`（zvec-grep） | 只知业务概念时的语义检索 | 宿主语义 MCP；否则 `rg`＋源码通读 |
| `codegraph` | 调用方、影响面、调用路径 | 宿主代码图 MCP；否则手工追 import/注册点 |

`doctor.sh --json` 的 `code_retrieval` 会给出 `status`（是否安装）和 `index`（当前仓库索引是否 `ready`）。索引命中只作定位线索，必须回当前工作树核验才能记 L1；工具组合、证据门禁和失败链见 `references/code-retrieval.md`。

### 路由门禁（防「单 MCP 垄断调研」）

外网调研阶段二必须：

1. 输出 CapabilityProfile（`doctor.sh --json` 或本会话 MCP 清单）
2. 发现层 ≥2 适配器，否则写 `single_adapter_reason` + `fallback_won`（依赖外网时置信度封顶 75%）
3. 已知 URL：WebFetch / 官方 `.md` 优先于 Firecrawl scrape

详见 `references/quality-gates.md` Routing gate（SSOT）、`references/source-routing.md`（意图矩阵与适配器愿望清单）、`references/host-adapters.md`。

## 安装使用

### 全局三平台（Cursor + Claude Code + Codex）

在本仓库根目录执行（会把当前仓库路径链到 `~/.agents/skills/damn`，再链到三端 skills；并安装 Claude 全局 `/damn`）：

```bash
./private/damn/scripts/install-global.sh
```

装完后**重启** Cursor、Claude Code、Codex CLI。源目录保持为当前 clone（改 `SKILL.md` 或 `references/` 即全局生效，因符号链接指向本仓库）。

**卸载全局链接**（只删符号链接，**不删**本仓库）：

```bash
./private/damn/scripts/uninstall-global.sh
```

卸载后同样建议重启各客户端。`~/.agents/skills/damn` 仅在符号链接解析到**当前仓库根目录**时才会删除；若你曾手动改指向其它路径，脚本会跳过并打印提示。

**可选图表**：见 `references/chart-playbook.md`；生成 PNG 需 `pip install matplotlib numpy` 后执行  
`python3 scripts/render_damn_charts.py -i references/damn-charts.example.json -o ./chart-out`。

**HTML 报告**：见 `SKILL.md` 阶段五与 `references/html-report-guide.md`；生成示例：  
`python3 scripts/generate_html_report.py -i references/report-data.example.json -o ./damn_report.html`（依赖以脚本内说明为准）。

### 项目内 / 手动

1. **Skill（自动触发）**：将含 `SKILL.md` 的本目录（`damn/`，skill 名称为 `damn`）放入各工具的全局 skills 目录，或放入项目的 `.cursor/skills/` / `.claude/skills/`。
2. **Slash 命令（`/damn 你的问题`）**：将 `.claude/commands/damn.md` 复制到项目的 `.claude/commands/`；若已跑 `install-global.sh`，可使用用户级 `~/.claude/commands/damn.md`，任意仓库均可 `/damn …`。

手动复制时保留 `references/`，以便宿主在命中 prompt、架构判断等分支时按需读取。需要导出报告时一并复制 `scripts/`。

## License

MIT
