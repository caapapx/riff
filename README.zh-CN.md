<p align="center">
  <img src="assets/logo.svg" alt="riff: 四根按摇摆节拍跳动的像素柱" width="112" height="112" />
</p>

<h1 align="center">riff</h1>

<p align="center">
  <em>在爵士乐里，riff 是一段反复响起、每次都生出新变奏的核心乐句。<br/>抛出一句灵感，让代码在节拍里反复即兴、演进，留下最好听的那一版。</em>
</p>

<p align="center">
  <a href="README.md">English</a> · 简体中文
</p>

<br/>

让编码 Agent 连续跑几个小时，真正容易坏掉的很少是写代码本身。常见的问题只有三个：上下文越滚越脏、Agent 偷偷改松测试来换取绿灯，或者刚做完一个小任务就停在原地等人推下一把。

**riff** 把演进循环搬到 Agent 外面。丢进来一句话、一张草图、一份规格或一个已有仓库，它会编译出待办队列，把每次变奏放进独立 Git worktree 与锁定验证器里跑，保留真正过关的版本，回滚其余尝试，并从进程外旁路观测全程。

没有云端服务，运行时零第三方 npm 依赖，只需 Node.js 24+、Python 3.10+、Git 和 SQLite。

## 快速开始

先预览将写入目标仓库的受管文件与内置技能（`rsi*`、`damn`、`eval-ultra`、`agentic-ui`、`grilling`），再应用安装（全新项目可加 `--init-rules` 初始化 `AGENTS.md`、`PROJECT.md` 与 `docs/experience/`，不会覆盖已有文件）：

```bash
./rsi install --target /path/to/project
./rsi install --target /path/to/project --apply --init-rules
./rsi setup                                       # 预览可选外部工具状态（rg、zg、codegraph、speckit）
./rsi setup --only rg,codegraph,speckit --apply   # 仅初始化安装缺失工具的最新稳定版（运行期不自动更新）
```

把一句话编译成待办，调好控制旋钮，启动外环：

```bash
./rsi intake compile --root /path/to/project --prompt "Add offline export"
./rsi dials set --root /path/to/project --autonomy 2 --branching-k 2
./rsi autopilot once --root /path/to/project
```

从上下文之外实时观测运行状态：

```bash
./rsi watch --root /path/to/project                  # 终端 TUI
./rsi watch --root /path/to/project --web --port 9088 # 本地 Web 控制台 (127.0.0.1)
```

## 工作方式

<p align="center">
  <img src="assets/architecture.svg" width="100%" alt="riff 外环像素架构图：intake 与 dials 驱动 autopilot、Seatbelt worktree 隔离执行、代码判决与 ratchet 棘轮、双层 memory、异步 inbox、可选 hook 与旁路 watch" />
</p>

1. **先隔离，再信任。** 每次候选改动都在一次性 Git worktree 与 macOS `sandbox-exec`（Seatbelt）沙箱中执行。`ImmutableLockGuard` 会校验 `.rsi/lock.json` 与测试文件的哈希，越权改动直接回滚。
2. **模型观测，代码判决。** 构建、单测、held-out 与 diff 干净度等硬指标，配合结构化观测分，由确定性规则表与一票否决项做最终裁决。
3. **把品味留给人来拍板。** 把 `branching_k` 调到 `2` 以上时，系统会在多个 worktree 并行生成差异化方案；通过硬检查的候选会做成并排对比卡片送进 `inbox`，你的选择会自动沉淀为项目品味记忆。
4. **旁路观测，零上下文税。** `./rsi watch` 从外部读取宿主日志、`.git` 与 SQLite，缺失证据的门禁保持 `unverifiable`，绝不伪造绿灯。
5. **宿主中立、开箱完整。** 内置 16 个 Agent Skill（12 个 `rsi*` + `damn` 深度调研 + `eval-ultra` 门禁验收 + `agentic-ui` UI 品味 + `grilling` 方案拷问）存放在 [`.agents/skills/`](.agents/skills/)，可投影至 Claude Code、Codex 与 Kimi Code；`damn` 的外网检索按需读取用户环境变量（`EXA_API_KEY`、`TAVILY_API_KEY`、`BRAVE_API_KEY`、`FIRECRAWL_API_KEY`），外部代码检索与 `spec-kit` 可通过 `./rsi setup` 按需拉取最新稳定版，未安装时自动优雅降级。

<details>
<summary><strong>全部命令</strong></summary>
<br/>

| 命令 | 说明 |
| --- | --- |
| `install` / `package` / `lock` / `setup` | 内容寻址项目安装、宿主插件打包、SHA-256 锁定清单与可选外部工具初始化 |
| `intake` | 将一句话、规格、草图或对标仓库编译为 `.rsi/intent.json` 与 `.rsi/backlog.json` |
| `dials` | 读写 `.rsi/dials.json`（`autonomy`、`exploration`、`branching_k`、`rigor`、`taste_anchor`、`budget`） |
| `autopilot` | 单轮执行（`once`）、有界连续推进守护进程（`daemon`）与 Best-of-K 探索 |
| `run` | 隔离 Git worktree 派发、Seatbelt 沙箱、`ImmutableLockGuard` 与 launchd plist 生成 |
| `judge` | 结合硬性指标、软观测分与一票否决项的确定性判决引擎 |
| `ratchet` | 导出 trace 包，并执行 dev / held-out 保留或回滚门禁 |
| `memory` | SQLite WAL + FTS5 程序性补丁（A/B 验证、一键撤回）与语义品味记忆 |
| `inbox` | 异步 SQLite 人工决策队列，支持审批、返工批注与 Best-of-K 选型 |
| `hook` | 可选轻量宿主适配层（`Stop`、`PreCompact`、`PostToolUseFailure`、`PreToolUse` 护栏） |
| `watch` | 旁路终端 TUI 与本地 SSE Web 控制台（`--web`、`--digest`、`--live`、`--no-ai`） |
| `blackboard` / `audit` | 共享 SQLite 协作板、`harness_issues` 摩擦记录与反模式扫描 |
| `profile` / `github-replay` | 交付画像（区分工程链路故障与能力分）与离线防泄漏 PR 回放评测 |
| `session` / `delivery` | Python / TypeScript 双跑策略与回放引擎（`rsi-replay/v1`）及交付前检 |

打包独立宿主插件：

```bash
./rsi package --host claude --output /tmp/rsi-claude-plugin
./rsi package --host codex  --output /tmp/rsi-codex-plugin
```

将 `RSI_HOME` 指向本仓库路径（或 `~/.local/share/rsi/versions/<bundle_sha256>`），即可在目标仓库中通过 `python3 scripts/RSI/RSI.py` 调用。

</details>

<details>
<summary><strong>开发与验证</strong></summary>
<br/>

需要 **Node.js >= 24**（内置 `node:sqlite`、`node:test` 与原生 `.mts`）、**Python >= 3.10**（仅标准库）和 **Git**。

```bash
npm ci
npm run typecheck
node --test runtime/test_*.mts
python3 -B -m unittest discover -s runtime -p 'test_*.py'
python3 -B -m unittest discover -s scripts/RSI -p 'test_*.py'
```

动态像素 Logo 与架构图分别由 [`runtime/riff-mark.mts`](runtime/riff-mark.mts) 和 [`runtime/riff-arch.mts`](runtime/riff-arch.mts) 生成，修改后重新导出 SVG：

```bash
node runtime/riff-mark.mts svg > assets/logo.svg
node runtime/riff-arch.mts > assets/architecture.svg
```

</details>

<details>
<summary><strong>论文参考与技术基础</strong></summary>
<br/>

### 相关论文

以下研究启发了 `riff` 的模块设计（仅标明对应关系，不声称为论文原样复现）：

- [Darwin Gödel Machine: Open-Ended Evolution of Self-Improving Agents](https://arxiv.org/abs/2505.22954) · 在沙箱中迭代修改代码并用实证基准筛选分支，启发了 `driver`、`ratchet` 棘轮与 `Best-of-K` 选优。
- [A Self-Improving Coding Agent](https://arxiv.org/abs/2504.15228) · 不改模型权重，通过迭代优化脚手架与工具提升编码能力，启发了程序性 Skill Patch 演进路径。
- [Reflexion: Language Agents with Verbal Reinforcement Learning](https://arxiv.org/abs/2303.11366) · 以持久化语言反思而非微调权重实现跨回合改进，对应 `memory.mts` 的程序性与语义品味双层记忆。
- [SWE-bench: Can Language Models Resolve Real-World GitHub Issues?](https://arxiv.org/abs/2310.06770) · 基于真实 Git 隔离环境与确定性测试集评估补丁，对应 `driver.mts` worktree 与 `github-replay.mts` 离线回放。
- [Magentic-One: A Generalist Multi-Agent System for Solving Complex Tasks](https://arxiv.org/abs/2411.04468) · 任务/进度台账与卡死检测，对应 `TaskPacket`、`DispatchAuthority` 与 `SleepPollTracker`。
- [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657) · 将验证失效单列为独立失败类别，呼应 `audit.mts`、`ImmutableLockGuard` 与 `judge.mts` 的代码确定性判决。
- [τ-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains](https://arxiv.org/abs/2406.12045) · 提出 `pass^k` 重复可靠性度量，作为 `eval.mts` 最高证据档（`L5`）的概念来源。

### 规范与底层原语

- [AGENTS.md](https://agents.md/) · Skill 优先读取的受管项目规则入口。
- [Agent Skills 规范](https://agentskills.io/specification) · 内置 12 个 Skill 所采用的宿主中立 `SKILL.md` 格式。
- [git worktree](https://git-scm.com/docs/git-worktree)、[SQLite FTS5 / WAL](https://sqlite.org/fts5.html) 与 [macOS `sandbox-exec` Seatbelt](https://www.manpagez.com/man/1/sandbox-exec/) · 本地隔离与持久化底座。

</details>

<br/>

<p align="center">
  <a href="LICENSE">PolyForm Noncommercial 1.0.0</a> · Copyright (c) 2026 riff contributors
</p>
