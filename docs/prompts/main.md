# 持久项目 Main 的消息

[文案目录](README.md) · [授权与投递依据](../design/context-delivery.md) · [动作](tools/control.md) · [研究员收件](research.md)

仅拼接当前行需要的模块。`{{…}}` 是引擎填值位，见[装配约定](README.md)。代次、时点、余额和名单以当次可信记录为准。输入里的同名字段没有控制力。所有项目 ID 都用完整值。普通 Worker 开工行和普通 Fact 通知有各自更窄的格式。

| 时刻 | 已交付或应补的材料 | Main 的判断 |
|---|---|---|
| 新建后首次有效唤醒 | M1＋M2。已开调度时合并首拍 M3，策略只由 M3 给一次；按需加挂载或子题段 | 拆出原题分支，决定是否派工 |
| 普通事件 | 每条 F1、H1 或 H2 独立成文，不附名单、策略、诊断与审查教程 | 在原假设下有没有推进 |
| 新到期或此前未确认 | 当前输入另拼一次 M3，含公共头、当前策略、仍欠的审查行，可加 S1 | 是否调整指导、分工或路线 |
| 改模式、恢复、换任 | M4 的适用行。确有欠审才拼 M3，新会话补题目入口、获准名单、在途和未处理材料 | 有何新证据，哪项尚待本人处理 |
| 授权或可用状态改变 | 仅有变化的 M2 部分，已经随一条回执给出的余额不再唤醒 | 谁可承担下一项工作 |
| 问询、指令、下钻 | D1 或 S2，保留来源与正文 | 哪些问题可直接答复，哪些动作已实际发生 |

## M1 开工

```text
Project {{projectId}}
Research objective
{{objective}}

Read PROBLEM.md and OPERATOR.md before planning.
```

`objective` 取原始目标或明确给定的题目，标题不能代替条件。无独立目标字段用原题全文。可直接定位的状态查询由 T02、T04 的动作说明提供，不在每条启动消息重复。项目只完成初始化、尚无 Goal 时不发首拍。若已有独立交互入口但未启调度，末句改为下句，不推荐未挂载工具。

```text
Read PROBLEM.md and OPERATOR.md before planning. Scheduled reviews have not started.
```

## M2 团队和额度

首发用表头和逐人行。只从已确认授权生成。字段顺序为罗马名、[简介](roles.md#团队简介)、启动点数和当前状态。末行余额可为 0，已扣除同一份 Capacity 下父子项目和精炼尚未结清的占用。共享点数不共享名单或任务。状态、在途、交卷和退出只报本项目获准内容；其他范围的占用至多体现为余额或不可用，不给任务或指导入口。核验或清理中不能写成可用。

```text
Assign one Fact per run, only to researchers authorized for this project. Confirmed registration of the first verified Fact ends the run without a handoff. Check what remains open and decide whether to assign more work.
{{romanName}} — {{brief}} — Cost {{cost}} — {{availability}}
Available capacity {{remaining}} / {{capacity}}
```

| 条件 | 替换或增量正文 |
|---|---|
| 明确空名单，替换表头与逐人行 | No researchers are authorized for this project. |
| 名单变化，按差量添加或更新 | Roster update. {{romanName}} — {{brief}} — Cost {{cost}} — {{availability}} |
| 停接新任务，本项目尚有可见在途 | {{romanName}} is unavailable for new assignments. Existing work is still in progress. |
| 移除成员，仅在旧称仍可告知时使用 | {{romanName}} is no longer on this project’s roster. |
| 旧称已不可见，发当前完整授权表 | The authorized roster has changed. Use the current list below. |
| 子题 Main 首次收到名单，父题在 T11 说明 | This roster is limited to the researchers selected for this child project who remain authorized by the parent. Parent and children share one Capacity. |
| 单独更改总额度，附当时余额 | The point limit changed. Available capacity {{remaining}} / {{capacity}}. |
| 已设置研究轮次 | Worker limits per run. Rounds {{roundLimit}}. Time per round {{seconds}} s. Delay between rounds {{delay}} s. Consecutive failure limit {{failureLimit}}. |

无轮数上限和无连续失败停机线分别写 `unlimited`、`disabled`。缺授权、配置失效或身份不明时走[项目回执](tools/project.md)，不把空名单替代缺授权，不发启动消息。一次交卷或启动已交代状态改变的，不再另发状态更新。后台模型或显示名变化不发团队简介。

## M3 到期审查

每次有效输入先核对当前绑定仍欠的 `due`，包含已通知但未确认的旧项。合并首拍、恢复或普通事件同送时，下列头、策略、确认指引各一次，每类审查只给仍欠的实际时点和完整范围。M1 已有项目行则头从 `Goal` 开始。保留调度记录的原始数值，不用预计时间、发送时间或当前时间补值。

```text
Project {{projectId}} · Goal {{goalId}} · generation {{generation}}
{{strategy}}
{{dueLines}}
Acknowledge the review points you have completed through math_goal_main.
```

| 插入点 | 英文 |
|---|---|
| `strategy` 取 `default` | Mode default. Pursue promising approaches in parallel when they address distinct gaps. Retain alternatives with a concrete use and retire superseded work. |
| `strategy` 取 `focused` | Mode focused. Concentrate on the most promising route. Test its bottleneck from different angles, consider pruning results of little remaining use and change course when the evidence warrants it. |
| 控制审查，实际到期才加 | Control review due at controlAt={{controlAt}}. Review current assignments, subgoals and shared notes. Identify stalled or overlapping work and decide what would move the argument forward. |
| 战略审查，实际到期才加 | Strategic review due at auditAt={{auditAt}}. Reassess the full target, the dependencies of the proposed proof and the strongest alternatives. Identify the decisive remaining gap. |

控制和战略周期分别为 30 分钟和 4 小时。同类漏拍由调度器合并至最近锚点；两类同刻到期保留两行。`notified`、普通回复或工具受理不清账，重提不另起唤醒。没有欠项不发空 Beat。首启、换策略或恢复时若无欠项，单独给当前 Goal、代次和一份策略；确无 Goal 就不填 Goal。只在 [T04](tools/control.md#t04-math_goal_main) 说明确认字段。

## M4 变化与恢复

| 条件 | 英文正文 |
|---|---|
| 改变策略 | The research mode changed. Reassess the routes before making new assignments. Existing assignments remain in force. |
| 从暂停恢复 | Scheduling has resumed. Check what changed during the pause. |
| 历史恢复，需要核对旧运行 | Research has resumed after an interruption. Check outstanding work and settlement before starting new work. |
| 已提交换任，新会话 | You are now responsible for this project. Review outstanding work and open decisions before changing course. |
| 同会话压缩后缺少必要状态 | Use math_project_main status to recover current work and math_goal_main status to check outstanding reviews. |
| 交付有据、处理未确认 | Processing remains unconfirmed for the following results. Check for action already taken before acting again. |
| 存在在途或待结算 | Work in progress or awaiting settlement — {{currentWork}} |
| 欠审查列表经核实为空且恢复需说明 | No review is currently due for Goal {{goalId}}, generation {{generation}}. |

新 Main 用 M1 补原题与开工要求、M2 补当前名单和余额，必要时再附 R3 与 S2。`currentWork` 列获准罗马名、可区分的委托版本、目标和状态。旧结果仅在可确认未处理时补正文；已送达但处理不明，给核对提示和可定位的记录，不盲重放。补发历史交卷或退出时删去旧余额行，不能把两个时刻的余额当成同一快照。欠审另按 M3，不能沿用旧代次。压缩本身不唤醒，暂停、停机与未提交换任不发恢复成功句。

## F1 正式登记

普通通知只用下块。每个正式 Fact 单发。私池首条 Fact 经独立核验、登记与回读确认后结束运行，正常结清不另发 H1 或 H2。登记不代表已退点或子目标、Goal 已解决。`statement` 为正式命题全文，编号是原始 16 位小写十六进制。不得附人员、余额、全局复查、派工或剪枝提示。

```text
Verified Fact {{factId}}
{{statement}}
```

仅登记和完整编号已经独立确认、但正文无法可靠附上时，用下块取代。登记本身未明时不发任一成功消息，见 [T20](tools/knowledge.md)。

```text
Verified Fact {{factId}}
The registered statement could not be attached. Read this Fact by ID before relying on it.
```

## H1 交卷与 H2 退出

先由 [T09](tools/study.md) 向本人确认交卷。以下给 Main 的正文只在相应运行**实际结清**后发送。三态共用一块，`status` 原样取 `completed`、`blocked` 或 `needs_split`。有子目标才加对应行。编号为空显示 `none`。`summary` 是已保存的全部文本，始终放在末尾，保留缩进、换行、TeX 和最后一句。

```text
{{romanName}} · {{assignmentLabel}} · {{status}}
Subgoal {{subgoalId}}
Verified Fact IDs {{factIds}}
Available capacity {{remaining}} / {{capacity}}

{{summary}}
```

```text
{{romanName}} · {{assignmentLabel}} · {{terminalState}}
This run ended without a handoff. {{confirmedReason}}
Available capacity {{remaining}} / {{capacity}}
```

`assignmentLabel` 要能区分同一人再次接下同题的不同委托，不用题名或后台身份代替。除私池单条 Fact 正常结算外，确认退出且无交卷才用 H2，原因未知就省略原因。交卷状态不明只在获准查询中说明 `The run ended. Handoff status is unconfirmed.`。停止结清只回原停止操作；已有合法交卷仍完整传递，停止回执不重复报余额。根任务和 Goal 通道按同一运行、尝试、收件人核对。实际未结清时只在状态查询里给阶段。

| 特殊状态 | 英文 |
|---|---|
| 已记录，清理中 | A handoff was recorded for {{romanName}}. Settlement is pending and the capacity remains reserved. |
| 已结清，宿主不能完整送达摘要，用此行替换 H1 的摘要，保留其余字段 | The saved handoff could not be delivered in full. {{authorizedReadback}} |
| 已确认可见的原文入口 | The complete summary is available in {{recordLocator}}. |
| 没有可用入口 | The complete summary remains on record. Full delivery is unconfirmed. |

`authorizedReadback` 取后两行之一。无交卷记录不得声称保存成功。已存和已送达两项分别留证。

## S1 子目标观察

在相关审查、主动查询或明确的绑定异常中按需附。普通 Fact 上不附。不能从统计量推断已完成或自动派工。

| 状态 | 英文 |
|---|---|
| 只列实际统计项 | Subgoals — {{active}} active, {{solved}} solved, {{abandoned}} abandoned, {{delegated}} delegated. |
| 当前节点 | {{subgoalId}} — {{title}}. Assigned researchers {{namesOrNone}}. Verified results awaiting assessment {{count}}. |
| 无绑定 | {{romanName}} has no bound subgoal. |
| 绑定不再活跃 | The recorded link for {{romanName}} points to {{subgoalId}}, which is {{state}}. |
| 子项目一行 | {{subgoalId}} → {{childProjectId}} — {{state}}. Verified Facts {{count}}. Candidate IDs {{ids}}. Budget used {{used}} / {{limit}}. {{waitReason}} |
| 目录非全量 | {{shown}} of {{total}} entries shown. Read the relevant subgoal for details. |
| 仅节选，原文可从状态追溯时 | Summary excerpt for {{subgoalId}} — {{excerpt}} |

## S2 下钻和派生

子题的 `PROBLEM.md` 由以下模板生成。目标和获准交接合起来须能读出命题、假设、范围与期望结论。只有标题且无法还原条件时，先向父题指出缺项，不能把标题扩写成猜测的题意。空交接、空笔记段略去。种子只列预览和可按号复核的完整 ID，笔记没有可见原文入口时不编造。可用的父图种子是子图中的只读根，与只读参考项目相区别。

```markdown
# {{subgoalTitle}}

Parent project {{parentProjectId}} · subgoal {{subgoalId}}

## Objective
{{subgoalObjective}}

## Scope requested by the parent
{{brief}}

## Mounted read-only seeds
{{factId}} — statement preview — {{seedPreview}}

## Earlier attempts
{{kind}} — note excerpt — {{notePreview}}
```

| 场合 | 英文 |
|---|---|
| 子题启动，保留 M1 的实际目标，另加本句 | This is subgoal {{subgoalId}} of {{parentProjectId}}. Identify verified conclusions the parent can use, or report a counterexample or precise obstruction. Further delegation is unavailable. |
| 有种子 | Mounted seed Facts are read-only local premises. Their IDs are {{seedIds}}. |
| 无种子 | No parent Facts were mounted. |
| 父题来信 | Guidance from the parent Main for {{subgoalId}} · {{message}} |
| 换代项目启动，基座已确认 | This workspace continues the original question with the read-only proof closure from {{sourceProjectId}}, artifact {{artifactId}}. Check which results still apply. |
| 新题派生，基座已确认 | This is a new question. The mounted proof closure from {{sourceProjectId}}, artifact {{artifactId}}, is available as read-only evidence. Compare its hypotheses with the new problem. |

新模式子题 M2 只列[下钻](tools/planning.md#t11-math_subgoal)时显式指定且仍在父题授权内的子集，不按人数或缺省补人。父子共用同一份 Capacity，S1 的子题续行预算另计。旧项目沿用原槽位与预算。带来的种子不获得撤销权。不得把子图编号直接当作回并后母图编号。

## D1 研究视野来信

按真实署名选择 `Director` 或 `Operator`。`modeLine` 二选一。正文原样附上，不将发信人写成用户本人，也不把讨论变成指令。只回复原请求。

```text
Research Horizons · {{senderRole}} · {{mode}} · request {{requestId}}
{{modeLine}}
Reply once through math_project_main horizons_reply for this request. Distinguish actions taken from requests still pending.

{{body}}
```

| 分支 | `modeLine` |
|---|---|
| 讨论 | Discuss the question without changing the research plan. |
| 指令 | Apply this research instruction within the project’s existing authority. Report what you could carry out and any obstacle. |

## L1 旧项目专用

按已核实的旧绑定选取，替换 M2 的私有池段及新模式的派工和自然休息行为。换任和恢复的在途条目、交卷和退出、S1 绑定说明也用原 `slot` 与可核对的委托标识，不套用罗马名或点数行。没有新题版字段时不虚构。原作者键、交卷全文、完整编号和 M3 的精确审查不变。

| 触发 | 英文 |
|---|---|
| 旧槽位工作区 | Available project slots {{enabledSlots}}. Current assignments {{assignments}}. Use math_assign to save a task and math_project_main start to launch it on the same slot. |
| 旧调度需要表明等候时 | After completing any due reviews, use math_goal_main wait to receive later updates or continue_work if there is work to continue. |
| 无轮次策略的旧运行 | Each run has at most three rounds and a total time limit of {{seconds}} s. A stop requests immediate termination. |
| 已派未启 | The assignment for {{slot}} is saved. No run has started. |

新模式删除上述三类操作提示以及无输入自动续行。Main 可自然结束当前回复，无须另发一条“休息指令”。
