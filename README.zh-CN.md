<p align="center">
  <img src="assets/logo.svg" alt="riff logo" width="96" height="96" />
</p>

<h1 align="center">riff</h1>

<p align="center">
  <em>在爵士乐里，<strong>riff</strong> 是一段反复出现、在每一小节中不断变奏演进的核心乐句。<br/>抓着一句极简灵感、一张原型图或一个对标仓库，在确定性棘轮里一轮轮变奏、择优、自演化。</em>
</p>

<p align="center">
  <a href="README.md">English</a> | 简体中文
</p>

---

大多数“AI Agent 框架”里，98% 的内容都是在给框架的其他部分打补丁。你装 400 个 npm 包，接一个云控制台，用 YAML DAG 去编排 JSON prompt，最后在 agent 自己的上下文窗口里问它“你自己的测试过了吗”。剧透：它一定说过了。

**riff** 是一个可移植的递归自我改进（RSI, Recursive Self-Improvement）测试台。运行时零 npm 依赖。需要 Python 3.10+、Node.js 24+、Git、SQLite 和 macOS Seatbelt。没有 SaaS，没有云端控制面，没有框架锁定。

赌注很简单：软件交付是一个持续变奏与择优验证的问题，而不是 prompt 诗学问题。丢进来一段原始乐句——一句话、一张原型草图，或一个对标仓库；把 agent 放进隔离的 git worktree，把验证器锁死使它无法作弊，用确定性的 dev/held-out 卡点做棘轮，只保留真正通过的变奏，其余全部回滚，并从旁路观测整个过程——这样观测 agent 本身既不消耗它的上下文，也不会把它变成演员。

*（仓库名已更新为 `riff`；为保持下游项目锁兼容，当前 CLI 入口与锁定清单仍沿用 `./rsi` 与 `.rsi/lock.json`。）*

* * *

## 架构

`riff` 的所有部分都沿一条硬线切分：**测试台是可移植、内容寻址的；契约、权限和密钥留在你的项目里。**

```mermaid
flowchart TB
  subgraph Host["宿主表面（Claude / Codex / Kimi / Antigravity）"]
    SK["12 个 Agent Skills<br/>rsi · next · dispatch · tick · review · eval · weigh · retro · ..."]
    RV["编译后的 Reviewer<br/>scripts/RSI/host_compile.py"]
  end

  subgraph Lock["可移植边界（目标仓库）"]
    LJ[".rsi/lock.json<br/>bundle_sha256 + 文件摘要"]
    LP["scripts/RSI/RSI.py<br/>CLI 入口；integration/launch.py（34 行）先做 SHA-256 校验"]
    PJ[".rsi/project.json & .rsi/eval.json<br/>项目自有契约与授权"]
  end

  subgraph Core["RSI 发布根目录（~/.local/share/rsi/versions/&lt;sha&gt; 或 RSI_HOME）"]
    CLI["./rsi CLI<br/>Python 入口 + Node 24 原生 TS 直通"]

    subgraph Loop["外环（闭环执行）"]
      AP["autopilot.mts<br/>discover -> dispatch -> verify -> ratchet"]
      DR["driver.mts<br/>git worktree + Seatbelt 沙箱 + ImmutableLockGuard"]
      RT["ratchet.mts<br/>dev / held-out 保留或回滚 + trace 包"]
      MM["memory.mts<br/>SQLite WAL + FTS5 复合经验"]
      IB["inbox.mts<br/>异步人工决策卡片"]
      PR["delivery-profile.mts & github-replay.mts<br/>防泄漏 PR 回放与 Pareto 评测"]
    end

    subgraph Obs["旁路可观测（零上下文税）"]
      WT["watch.mts / watch-hosts.mts<br/>跟踪 Claude、Codex、Kimi、Antigravity 与 .git"]
      UI["watch-tui.mts（ANSI TUI）& watch-web.mts（127.0.0.1 SSE）<br/>三态证据：verified_working | waiting_user | idle | unverifiable"]
      AI["watch-ai.mts / watch-magpie.mts<br/>可选本地网关（127.0.0.1:3425）+ dsh-plugin.mts"]
    end

    subgraph Gov["策略、回放与治理"]
      SS["session.mts & scripts/RSI/rsi_session.py<br/>双跑 rsi-replay/v1 + 可在浏览器使用的 replay-contract.mts"]
      OR["orchestrator.mts & blackboard.mts<br/>TaskPacket 冲突、DispatchAuthority、WAL 协作板"]
      AU["audit.mts & delivery.py / preflight.py<br/>反模式扫描 + 隔离交付回执"]
    end
  end

  subgraph Store["本地状态（磁盘上，无云端）"]
    DB1[".git/rsi-observations.sqlite3"]
    DB2["SQLite WAL：blackboard · memory FTS5 · inbox"]
    CACHE["~/.cache/rsi-watch/daily-metrics.jsonl"]
  end

  Host --> LP
  PJ --> CLI
  LJ --> LP --> CLI
  CLI --> AP
  CLI --> WT
  CLI --> SS
  CLI --> AU
  AP --> DR --> RT --> MM
  RT --> IB
  PR --> RT
  WT --> UI
  WT --> AI
  DR --> DB1
  SS --> DB1
  OR --> DB2
  MM --> DB2
  IB --> DB2
  WT --> DB1
  WT --> CACHE
```

为什么是这个形状？

1. **内容寻址安装（`bundle_sha256`）。** 目标仓库不 vendor 三万行测试台代码，只拿一个 `.rsi/lock.json` 和一个 34 行启动器（`integration/launch.py`），它在 `execv` 前对每个文件做哈希，再交给 CLI（`scripts/RSI/RSI.py`）。任何漂移都会显式失败。
2. **旁路观测（`./rsi watch`）。** 一旦你要求编码 agent 在同一条 prompt 里自述进度，你就既交了上下文税，又得到一场表演。`watch` 从外部读取宿主会话日志、`.git` 和 SQLite。未知门禁保持 `unverifiable`——绝不伪造绿灯。
3. **构造上宿主中立。** Claude Code、Codex、Kimi Code、Antigravity——模型和 IDE 都是商品。12 个 Skill、reviewer 编译器和 CLI 保持一致，只有薄薄的宿主投影变化。
4. **抗篡改外环。** `driver.mts` 在新的 git worktree 中、在 macOS `sandbox-exec` Seatbelt 下运行候选，并用 `ImmutableLockGuard` 回滚。如果 agent 试图削弱自己的测试或改锁文件来骗过检查，它会被回滚。

* * *

## 快速开始

### 1. 安装到项目

先预览（不写任何东西），再应用：

```bash
./rsi install --target /abs/path/to/project
./rsi install --target /abs/path/to/project --apply
```

加 `--host <neutral|antigravity|claude|codex|kimi>` 以投影适配宿主的 reviewer。加 `--migrate-legacy --apply` 以归档已知的旧版 v1 路径（被修改过的旧文件会阻止迁移，直到完成对账）。

把 `RSI_HOME` 指向本仓库（或 `~/.local/share/rsi/versions/<bundle_sha256>`），然后在目标仓库中调用：

```bash
python3 scripts/RSI/RSI.py session version
```

### 2. 打包宿主插件

```bash
./rsi package --host claude --output /tmp/rsi-claude-plugin
./rsi package --host codex  --output /tmp/rsi-codex-plugin
```

两者携带完全相同的锁、CLI 和 Skills。

### 3. 旁路观测会话

```bash
# 覆盖 Claude / Codex / Kimi / Antigravity 的无边框 ANSI TUI
./rsi watch --root /abs/path/to/project

# 本地 HTTP + SSE 控制塔（仅 127.0.0.1）
./rsi watch --root /abs/path/to/project --web --port 9088

# 面向另一个 agent 的低 token 单次摘要
./rsi watch --root /abs/path/to/project --digest
```

传入 `--live` 探测本地 OpenAI 兼容网关（`127.0.0.1:3425/v1`），用于快速事件检查与复盘诊断；传 `--no-ai` 保持 100% 确定性、离线。

### 4. 运行外环

```bash
./rsi run discover --root /abs/path/to/project       # 寻找候选
./rsi ratchet status --root /abs/path/to/project     # dev/held-out 保留/回滚门禁
./rsi memory stats --root /abs/path/to/project       # SQLite FTS5 复合经验
./rsi inbox list --root /abs/path/to/project         # 异步人工审批卡片
./rsi autopilot once --root /abs/path/to/project     # 单次外环 tick
./rsi audit --root /abs/path/to/project              # prompt 与测试台反模式扫描
./rsi github-replay --help                           # 离线防泄漏 PR 回放
```

* * *

## CLI 表面

| 命令 | 实现 | 实际做什么 |
| --- | --- | --- |
| `install` / `package` / `lock` | `scripts/RSI/rsi_bundle.py` | 内容寻址的项目安装、宿主插件构建、SHA-256 清单 |
| `session` | `scripts/RSI/rsi_session.py` / `runtime/session.mts` | 双跑（Python 与 Node 24 TS）策略、实验、`rsi-replay/v1` 导出（`RSI_ENGINE=typescript`） |
| `watch` | `runtime/watch*.mts` | 旁路多宿主 TUI + `127.0.0.1` SSE Web 控制台 + 日度队列指标 |
| `run` | `runtime/driver.mts` | 隔离 git worktree 执行、macOS Seatbelt 沙箱、`ImmutableLockGuard`、launchd plist |
| `ratchet` | `runtime/ratchet.mts` | trace 包导出 + 确定性 dev/held-out 保留/回滚决策与消融 |
| `memory` | `runtime/memory.mts` | SQLite WAL + FTS5（支持 CJK）经验 `retain` / `recall` / `compile` / `prune` |
| `inbox` | `runtime/inbox.mts` | SQLite 人工决策卡片（`add` / `list` / `get` / `decide`），接入 Watch Web |
| `autopilot` | `runtime/autopilot.mts` | `once` / `daemon` / `status`，串联发现、沙箱运行、验证、棘轮、收件箱 |
| `blackboard` | `runtime/blackboard.mts` | 共享 SQLite 协调日志与无人值守的 `harness_issues` 摩擦上报 |
| `audit` | `runtime/audit.mts` | 模型无关的 prompt 与测试台自缚反模式扫描器 |
| `profile` | `runtime/delivery-profile.mts` | 自学习交付画像，晋升提案需人工把关 |
| `github-replay` | `runtime/github-replay.mts` | 离线防泄漏 GitHub PR/commit 回放提取与 Pareto 评测 |
| `delivery` | `runtime/delivery.py` / `runtime/preflight.py` | 读取持久化交付回执，校验隔离交付 preflight/watch |
| `legacy` / `review-metrics` | `scripts/RSI/rsi_legacy.py` / `review_metrics.py` | 只读检查已退役 v1 记录，以及冻结审查批次的评分 |

Skills 位于 [`.agents/skills/`](.agents/skills/)，从 [`rsi`](.agents/skills/rsi/SKILL.md) 开始。[`rsi-weigh`](.agents/skills/rsi-weigh/SKILL.md) 处理具体方案取舍；[`rsi-eval`](.agents/skills/rsi-eval/SKILL.md) 绑定验证与验收门禁；[`rsi-review`](.agents/skills/rsi-review/SKILL.md) 执行有界的独立 diff 审查。

其他独立部件：
- `runtime/replay-contract.mts`：可在浏览器安全使用的 `rsi-replay/v1` 校验器，应用仓库可以直接复制进自己的前端构建。
- `runtime/dsh-plugin.mts`：结构化 Cordis 插件（`name = 'rsi-observer'`），暴露 `WatchEngine`、`AiJudgeController`、`DispatchAuthority` 和 `SleepPollTracker`。
- `runtime/pi.mts`：离线 Pi RPC 探针，返回原始 `get_state`，不发 prompt 请求。

* * *

## 诚实的告示

行数是复杂度的代理，所以我们不谎报自己的：
- `runtime/` 目前约 26.7k 行（另有约 6.6k 行测试），`scripts/RSI/` + `rsi` 约 3.6k 行。
- 仅 `runtime/watch-web.mts` 就有 3,376 行。这太胖了。它零依赖可用，所以还留着，但它是我们简化时的第一刀。
- 运行时零 npm 依赖（`package.json` 只在 `devDependencies` 里有 `typescript` 和 `@types/node`）。保持这样。每个依赖都得回答：*没有它会不会死？*
- **这是一个很大的 if。** 棘轮只和它的验证器、留出集一样聪明。如果你的测试是假的，或搜索空间错了，`rsi` 会非常高效地搜索并保留垃圾。

* * *

## 开发与验证

需要 Node.js >= 24、Python >= 3.10 和 Git。

```bash
# 类型检查 TypeScript 运行时（零运行时依赖）
npm ci
npm run typecheck

# Python <-> TypeScript 会话一致性测试
python3 -B -m unittest discover -s scripts/RSI -p 'test_rsi_typescript.py' -v

# 分发与契约测试
python3 -B -m unittest discover -s scripts/RSI -p 'test_rsi*.py' -v
```

* * *

## 参考资料

### 规范与标准

- [AGENTS.md](https://agents.md/) — `install` 会向目标仓库的 `AGENTS.md` 写入受管区块，并让 `CLAUDE.md` 指向它；skill 首先从那里读取项目规则。
- [Agent Skills 规范](https://agentskills.io/specification) — 12 个 skill 都是带 `name` / `description` frontmatter 的 `SKILL.md`，中立形态里不含宿主专属工具清单。
- [Agent 插件清单 schema](https://agent-plugins.org/schemas/1.0.0/plugin.schema.json) — 打包出的宿主插件声明这个 `$schema`；Claude 改用自己那套清单格式。
- [Model Context Protocol](https://modelcontextprotocol.io/) — rsi 完全没有实现它。Claude 适配器传 `--strict-mcp-config`，候选运行只能看到显式传入的 MCP 服务器，永远看不到项目自身的配置。
- [git worktree](https://git-scm.com/docs/git-worktree) — 每个候选都在一次性 worktree 里运行；`ImmutableLockGuard` 对锁文件做快照，发现漂移就回滚。
- [SQLite FTS5](https://sqlite.org/fts5.html) 与 [WAL 模式](https://www.sqlite.org/wal.html) — 经验召回在可用时走 FTS5 `bm25()`，不可用时回退到纯 JS 的 BM25；memory、blackboard、inbox 均开启 WAL。
- [macOS `sandbox-exec` Seatbelt](https://www.manpagez.com/man/1/sandbox-exec/) — worktree 配置是一段 Scheme 策略（`(version 1)`、`(deny file-write*)`），只允许写 worktree、git 管理目录和临时路径。
- `rsi-replay/v1` — rsi 自己的会话记录 JSON 契约，在两处写入并校验：`scripts/RSI/rsi_session.py` 与可在浏览器使用的 `runtime/replay-contract.mts`。

### 论文与前人工作

Antigravity 宿主相关会话没有把任何论文当作 rsi 的依据，因此这里不把任何内容声称为已实现的先前工作。更早的多智能体编排设计研究确实读过下面几篇；重合只在名称和形状层面：

- [Magentic-One: A Generalist Multi-Agent System for Solving Complex Tasks](https://arxiv.org/abs/2411.04468) — 任务台账/进度台账，卡住后重规划。rsi 只取了卡住那一半（`TaskPacket`、`DispatchAuthority`、`SleepPollTracker` 在 N 轮无可见进展后升级），没有重规划器。
- [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657) — 把任务验证单列为一类失败模式的失败分类法。与 `audit.mts` 和锁定验证器的取向一致；rsi 并未采用该分类法。
- [τ-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains](https://arxiv.org/abs/2406.12045) — `pass^k` 可靠性指标的出处。rsi 只是借用名称作为最高证据档（L5，见 `runtime/eval.mts`），没有实现基准或采样。

### SDK 与运行时依赖

- npm：运行时零依赖。`devDependencies` 只有 `typescript` 与 `@types/node`。
- Node.js >= 24，仅用内置模块：`node:sqlite`（不额外需要 SQLite 驱动或 `sqlite3` 二进制）、`node:test`、`node:http`、`node:fs`、`node:child_process`。`.mts` 直接在 `node` 上运行。
- Python >= 3.10，仅用标准库：`argparse`、`sqlite3`、`hashlib`、`subprocess`、`fcntl`、`tomllib`。
- 外部二进制：`git`；macOS 上还需要 `/usr/bin/sandbox-exec` 来施加 Seatbelt 配置。
- 可选：`watch --live` 使用本地 OpenAI 兼容网关 `127.0.0.1:3425/v1`（可用 `OPENAI_BASE_URL` / `RSI_OBSERVER_API_BASE` 换成任意地址）；只有真的要派发时才需要宿主 CLI（`claude`、`codex`、`kimi`、`pi`）；正式评测门禁需要 `.agents/skills/eval-ultra/scripts/eval-ultra` 脚本（本仓库未内置）。

## 许可

[PolyForm Noncommercial License 1.0.0](LICENSE)——非商业用途免费。商业使用需另行获得授权。这是「源码可见」而不是 OSI 认可的开源许可：你可以阅读、运行、修改并在非商业场景下分发；但不得售卖，也不得用它经营商业服务。

Copyright (c) 2026 rsi contributors。

* * *

最好的部分是没有部分。如果一个流程步骤只是为了满足另一个流程步骤而存在，删掉它。
