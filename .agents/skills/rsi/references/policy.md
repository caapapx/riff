# 策略与回放

从项目根目录运行。使用已安装的 `rsi`，或在 Agent OS 通过 `python3 scripts/RSI/RSI.py` 调用锁定的版本。入参 JSON 用 UTF-8，控制面在线配置遵守项目管理入口。CLI 读取显式的离线实验输入，默认仅计算建议，`--record` 才持久化。`--root` 指定运行所在 Git 仓库。以 `session version` 的内容摘要绑定安装包；模型、插件、索引是否存在由宿主实际报告。

```sh
rsi session version
rsi session decide --input request.json --record
rsi session compare --input request.json --candidate-policy candidate.json
rsi session decide --input request.json --policy candidate.json --record
rsi session observe --run RUN_ID --input receipt.json
rsi session export > replay.json
```

最小 `request.json`：

```json
{"project":"demo","module":"receipts","candidate":"case-17","phase":"validate","environment":"test","activity":"diagnose","risk":"medium","boundary":"none","project_review":"independent","independent_sources":2,"host_seats":2,"experiment":"pilot","pilot_eligible":true,"sync_review":"waivable"}
```

`candidate` 用冻结代码/输入摘要或项目已冻结的案例 ID。每个角色的宿主清单只列当前授权可用组合。`models` 行含 `model,tier,role,effort,qualified,cost,latency_ms`。`cost` 用相同币种、同类正确完成任务的总成本；`latency_ms` 取同类 P95；`qualified` 来自独立冻结样本。每个角色选满足延迟和模型锁定条件的最低成本组合。tier 为 fast/general/frontier，原生 effort 值独立，未知用 null。无清单时继承宿主默认，已锁模型缺失时挂起；实际选用值以后续 seat 回执为准。席位遵从宿主能力、授权和单写者约束，正式盲审席位按项目审查规则核实；route 的团队只作当前活动建议。手动 `manual_roles` 超额需处理，不静默扩权。

`candidate.json` 例：`{"version":"pilot-1","pilot_percent":30,"max_seats":3,"max_latency_ms":60000}`。phase 为 explore/validate/operate/retire；冻结独立。真实副作用以 `live_effect:true` 采用生产边界。活动 implement/assess/diagnose/review/retro/commit/deploy，边界 none/value/identity/visibility/irreversible/authority/unknown。保存人审、宿主授权、机器检查三者各自结果。值冲突、对他人可见性改变和扩权交人；无有效授权或证据不足时先完成可逆工作。相同候选稳定分桶；30% 分母是已获资格的中风险测试候选，比例是目标而非小样本保证。对照一次只改一个变量。生产放量前单独验证同一制品、预算、恢复能力与授权窗口。试点建议没有生产授权效力。

提交按单意图、归属和验证收口；只暂存任务拥有的差异，复用明确有界授权。中断优先留在原处并交接；显式授权且可隔离时才暂存未完成工作，恢复后核对基线。档位、轮次、预算均不构成提交或部署许可。

`receipt.json` 例：`{"id":"check-1","kind":"validation","actor":"observer","status":"completed","refs":["case-17/local-check"]}`。同一运行、同一事件 ID 的同内容重报幂等；更正用新事件。可记录实际 model/effort、actual_seats、human_minutes、latency_ms、cost_micros 和 missed_severe。只使用可安全分享的短证据标识；导出含原始结构化输入，不放正文、秘密或个人信息。状态未知时先对账，禁止盲目重发。不同输入的结果不能声称是同条件实验；观察、抽审、真实收益分别展示。

同输入重复实验使用 `decide --attempt <宿主尝试ID> --record`，重试沿用尝试 ID。`compare` 的标准输出也可直接导入面板。assessment 回执的可选 `phase` 为 frame/plan-sources/collect/challenge/judge，`outcome` 为 adopt/reject/insufficient/needs-owner。代码检索可附 `retrieval`、`index_state`、`source_verified`，由宿主提供当前源码位置引用。试点 `attention=post-audit` 只替代项目允许试验的额外同步检查，项目强制审查仍按 `review` 执行；生产、冻结或权限边界不进入样本分母。

`sync_review` 指原有同步人工检查，none/required/waivable 之中仅项目明确允许替换的 waivable 才可试点。`window` 只描述宿主提供的授权记录快照，必填 `project,module,candidate,environment,actions,ref,start,end,as_of,revoked`，时间戳带时区。冻结、撤回、到期、对象/环境/动作不匹配时不复用；`outcome_state=unknown` 必须先对账。`reported_window_matches` 只说明字段在观察时刻匹配，不认证来源，不能替宿主批准。`requested_roles` 记录完整建议，`seats` 为容量裁剪后的可请求席位。

将两份同输入策略分别 `decide --record` 后，用 `session experiment --input event.json` 留存实验。事件必填 `experiment,event,expected_revision,stage,baseline,candidate,refs`；baseline/candidate 是两条已存运行的 id。初始 revision 为 0，阶段 proposed → compared → pilot → concluded；可提前结束并给出 reject/insufficient。单实验只允许一项有效参数变化，试点须命中合格测试候选。adopt 需要 pilot 以及两边均有验证回执，已知异常保留以供重新裁定。结论是项目本地观察记录，不能触发生产晋级或授权。export 包含各 revision 的时间与原始引用。
