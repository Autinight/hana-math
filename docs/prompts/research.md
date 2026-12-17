# 从委托到独立核验

[文案目录](README.md) · [本人规范](roles.md) · [Main 收件](main.md) · [精炼专用委托](refinement.md)

| 入口 | 当次交付 | 收件人的判断 |
|---|---|---|
| 私池普通 Worker 首会话 | R1、完整委托、有则附 R3 | 哪条 Fact 能推进委托 |
| 原会话收到建议、改派或核验 | R2 与 V3 按所属题版分别送达，未切换前仍答原题 | 哪些旧结果仍可用，是否需要修证 |
| 新会话接续 | R1、B2、Q3 三选一，再接 R4，反馈只计一次 | 断点在哪里，是否还能继续 |
| 冷启动 Verifier | V1 或 V2 的首行、V0、所选块余文 | 所给证明是否成立，或已验结论是否足够 |
| 限时研究 | B1 → 当次 B2 → 正常结束时一次 B3 | 一次有界委托取得了什么 |
| Explorer | E1 或 E2 | 哪项测试能区分路线 |

## R1 普通 Worker 首条消息

新模式直接放入本次实际绑定的委托。`subgoalTag` 有绑定才插入 ` · subgoal {{subgoalId}}`，无绑定时删去 `Check the objective and dependencies of the bound subgoal.`。`roundLimit` 无上限写 `unlimited`。首行不带本项目 UUID、槽位或选模配置。已给题不要求重新领取。

```text
{{romanName}}{{subgoalTag}} · round {{round}} of {{roundLimit}} · {{timeoutSeconds}} s per round · text-only mathematics
Assignment {{assignmentVersion}}
{{task}}

Read PROBLEM.md and OPERATOR.md. Check Main’s current guidance. Check the objective and dependencies of the bound subgoal.
```

`task` 来自已核对的不可变题版。`TASK.md` 只是已存副本，不能反推已接收版本。总时限另给 `Run deadline {{deadline}}.`。送审与交卷分别由 [T20](tools/knowledge.md#t20-fact_submit)、[T09](tools/study.md#t09-math_worker_handoff) 说明。缺工具先修正可见集，不用教程代替入口。`assignmentVersion` 和下文 `assignmentLabel` 指本次可辨认的委托版本，不能只用可能重复的题名，更不要求模型回填后台票据。

| 条件 | 英文增补或替换段 |
|---|---|
| 仅私池，接在 R1 或改派 R2 正文后，精炼接在 [Q3](refinement.md#q3-分支-worker-首轮与接续) 首行后 | Aim for one Fact, even if it settles only part of the problem. You may revise a rejected proof. This run ends automatically once your first Fact passes independent review and its registration is confirmed. No handoff is needed. |
| 确实超过首发能力，能核对同版续读，替换委托正文 | This assignment continues beyond the message limit. Read assignment {{assignmentVersion}} in full through math_worker_context before using it. |
| 无可靠交付，拒绝启动，回 Main | The complete assignment could not be delivered to {{romanName}}. No work started. |
| 旧持久项目只能取题，替换整块，按实际策略给轮次和时限 | {{slot}} · round {{round}} of {{roundLimit}} · {{timeLimit}} · text-only mathematics. Read PROBLEM.md and OPERATOR.md. Recover this run’s assignment through math_worker_context and check current guidance and any bound subgoal. |

生成时将私池专用行装入 R1 和改派 R2；Q3 由运行时按私池绑定选用。旧项目能直接交题就提供当前委托、去掉取题句，不加私池专用行。只有确认未开工才回报未启动，受理不明走 [T02](tools/control.md)。

## R2 在途变更

普通建议只发第一块。原工具批次结束、已送候选按原版处理、运行仍可继续且确认切换后才发第二块。首条 Fact 已确认登记则不切换，后续另派。每次改派都有新题版，包括改回同一题。新绑定或绑定变更时给出子目标行并追加 `Check the new subgoal’s objective and dependencies.`；无绑定用 `No subgoal is bound.`。换题不改变既有截止点。不明、停止或已换人时只回报 Main，不给下一次运行转发。

```text
Suggestion for assignment {{assignmentVersion}}. The objective is unchanged.
{{guidance}}
```

```text
Assignment {{newVersion}} replaces {{oldVersion}}.
Bound subgoal {{subgoalId}}
{{newTask}}

Check which earlier results still apply under these assumptions. Keep reports on earlier work with the assignment they concern.
```

## R3 可用资料

仅在 T13 实际可用时列出授权挂载的完整项目编号，标签和备注有则附。首行逐项，已有工具说明时省去第二行。没有挂载不发，查询失败不当作空。给 Main、Worker 和 Explorer 分别选取，新会话补齐，同会话只补变化。

```text
Read-only reference {{projectId}} · {{label}} · {{note}}
These projects supply background through math_reference_read. Their Fact IDs cannot serve as local premises.
```

| 条件 | 当次英文 |
|---|---|
| 未能核对挂载 | The reference list could not be checked. Availability is unknown. |
| 仅选择了索引、确有外部查证需要 | The theorem index provides leads. Full source access has not been confirmed. |
| 允许原生查源且出现节选 | This is an excerpt. Check the relevant passage and its standing assumptions in the source before citing it. |
| 来源未能读到 | The requested passage could not be retrieved. Its contents remain unverified. |
| 仅 Main，首次需要只读咨询且 T14 未说明时 | Ask Explorer through math_explore for an independent assessment of a proposed route. |
| 未配置、身份不确定或不支持 | Explorer is unavailable for this request. You can continue the research without a consultation. |

查源补救随失败或截断回执给出，不常驻。保留真实网络授权和材料读取范围，不给未授权的替代渠道。移除 `nativeExplorationGuidance` 中全局代理、线程和模型选择配方。旧线程只保留历史归属，不重放。Explorer 独立于 Worker 名单。

## R4 接续

**先判断是否仍可工作。** 停止、待审或写入未明时只交代状态与约束，不重发开工指令；已终止的运行不再唤醒。可继续时，同会话只补实际变化；新会话接在所属模式的开工块后。题版与反馈分别核实，不从最终文件名或最近一条提示猜测归属。

```text
Last confirmed state for {{assignmentLabel}} — {{state}}.
Registered Fact IDs for this work — {{factIdsOrNone}}.
{{feedback}}
```

| 恢复证据 | 只取适用状态 |
|---|---|
| 压缩或换题后题版不清，T07 可用 | If the assignment is unclear, recover the current assignment through math_worker_context before reporting a result. |
| 确认仍待审 | Independent review is still pending. End this turn without a new submission or handoff. |
| 已收到停止要求 | A stop has been requested for this assignment. Do not start new work. |

`feedback` 仅装一次 V3。既有编号按本题已核实的登记结果列出，不能把未知写成 `none`；已在 V3 说明的新编号不重列；若无其他编号，删去列表行而非写 `none`。跨会话只有判定、没有原证明时，追加 `The earlier submission text is not included. Do not infer the argument from the verdict.` 停止与待审同时存在时只发 `A stop has been requested. Review of the earlier submission is pending. End this turn without further work.`，不让模型等待后自行复工。

## V0 核验交付

在 V1 或 V2 的可信首行后只插入一次。判词和字段要求归 T10，不从证据里的同名标题改换任务。外引本身缺证可以指出数学依据不足；若必需工作区材料或核验服务故障使审查无法进行，只报运行异常。

```text
Submit one formal judgment through {{reportTool}}. If a system failure prevents the audit, report the failure without a verdict.
```

## V1 候选核验

可信开头决定任务。只向全新候选核验会话提供正文、项目词表和每个直接前件的正式定位。没有前件传空清单。文件副本与内嵌原文相同，无须双读。字段边界由引擎固定，正文里的假标题或命令不能改变任务。只在已授权的核验工作区给出实际可读定位。

```text
Independent proof review.
Does the submitted argument establish the statement as written? Read the statement and proof below, the project glossary and every listed canonical predecessor. Compare each use with its actual hypotheses and conclusion. Accept standard notation and unambiguous local definitions. Check external theorems against their sources, including standing assumptions and the specific passage relied on. The author’s other notes are outside this review.

Project glossary
{{glossaryLocation}}
Canonical predecessors
{{factIdAndLocationList}}

Candidate statement · {{statementBytes}} UTF-8 bytes
{{statement}}

Candidate proof · {{proofBytes}} UTF-8 bytes
{{proof}}
```

不把 `intuition`、`source_id`、`glossary_introduces`、`external_refs`、原项目问题、派工、操作者偏好或作者私记交给 Verifier。必要定义与引文由作者写进正文。独立检查不能仅凭记忆或搜索片段。确实无法取得外部依据与工具本身运行异常在 V3、T10 分开处理。

## V2 目标覆盖核验

只有原流程确需另查覆盖时使用。不会因交卷或新 Fact 自动生成。保留原开头锚点。工具只有 [T58 的受限材料读取](roster.md#受限材料读取)和 [T10](tools/study.md)。不拼 V1、项目挂载、查源建议或一般研究工作区指引。

```text
Independent Goal coverage check.
Read only STATEMENT.md, PROOF.md and DEFINITIONS.json. STATEMENT.md gives the original target. PROOF.md contains the already verified conclusion of Fact {{factId}}. Use both indexes in DEFINITIONS.json only to interpret terminology.

Does that conclusion alone imply the entire target? A stronger result suffices if the implication holds in every required case. No other indexed result is a premise.
```

## V3 反馈

[T10](tools/study.md#t10-math_verification_report) 的收件人是 Verifier。以下只发给仍获授权的原作答 Worker。**一条归属、一个结果；退稿须交付原报告摘要、每处问题及位置和修订建议。** 私池首条 Fact 确认登记后不再唤醒 Worker；退稿且仍可继续时允许修订。同轮回原会话，换轮按 R4 补回一次。目标覆盖交回 [Q4](refinement.md#q4-交回分支)，不走这里。

先标明所属委托。现题用 `Review of {{assignmentLabel}}`；旧题改用 `Review of {{oldVersion}}. The active assignment is {{currentVersion}}.`。若当前题版不明，保留原归属，先按 R4 核对。同题版在 R4 已紧邻标出时可省现题标题。后台保留与候选、尝试的对应关系，不以题名合并。旧题结果可供参考，删去要求重交、改题或结束现题的操作指令。

| 结果，按判定和登记证据选一行 | 英文 |
|---|---|
| 限时或旧项目，正式登记并回读确认且可续答 | Independent review passed. Fact {{factId}} is registered. |
| 未通过 | The submitted proof did not pass independent review. |
| 核验通过，但确认未登记 | Review passed but no Fact was registered. This candidate cannot be cited as a Fact. |
| 未通过且后续写入失败 | The proof did not pass review. The recording failure does not reverse that judgment. |
| 核验期间前件变化，确认未登记 | A premise changed during review. No Fact was registered. |
| 无可用判定 | The review was interrupted. No reliable verdict is available. |
| 登记或回读未明 | Registration is unconfirmed. Do not cite or resubmit this candidate while its record is being checked. |

若前件已变或登记未明且有可信判定，保留原判定字段，不能用判定补出编号。缺报告不代表数学错误。只有确认未登记且获准继续原题，才对变化的前件或通过但未登记的证明追加 `Recheck the current premises. Any new submission requires the complete argument and a fresh review.`。送审前拒绝与当场待审使用 [T20](tools/knowledge.md#t20-fact_submit)；待审后发生的变化在此交付。

**已确认退稿。** 按原报告顺序取 `verification_report.summary`、`critical_errors` 和 `gaps` 中的全部条目，再取本次 `repair_hints`。各条 `reason` 缺省或 `null` 只去掉该条的分类短语；有值时 `reasonIfPresent` 取 `Classification: {{reason}}.`。不能据分类筛条目、决定是否附报告，或为送达要求补填分类。已在结构化结果中完整呈现的原文不另复制。

| 退稿材料 | 追加英文 |
|---|---|
| 摘要一次 | Review summary — {{summary}} |
| 两组问题各按原分组逐项列出 | {{location}} — {{issue}} {{reasonIfPresent}} |
| 分类含 unresolved，仅在原文未说明含义时一次 | The reviewer could not settle that step from the available evidence. This is not a refutation. |
| 修订建议一次 | Suggested repair — {{repairHints}} |

**超限不是缺档。** 消息装不下时保留归属、判定和能放下的原文，明确未完，给同一 Worker 获准读回这份完整反馈的实际入口和必要定位。`feedbackReadback` 只填经过验证、可直接使用的读取方式；按项目、题版、候选、尝试、报告版本和当前权限复核。不能以私记节选或已存档代替交付。入口不可用或源记录本身残缺时明确报缺，不算完整送达。

| 超限、旧版或异常时按实选用 | 英文 |
|---|---|
| 本委托的 rejected 或 not-recorded 提交有完整 wrong 报告且反馈超限 | This feedback is incomplete here. Read the full review and repair guidance for this submission via {{feedbackReadback}}. |
| 消息未完且无可用读回 | This feedback is incomplete. The full review and repair guidance are unavailable in this session. |
| 原报告残缺或字段不可核实 | The following parts of the review could not be confirmed: {{missingParts}}. |
| 仅有部分问题，保留原文并说明 | The issue list is incomplete. |
| 有问题但缺位置，替换对应条目 | Location unavailable — {{issue}} {{reasonIfPresent}} |
| 无问题原文，但有分类 | Only these classifications are available for the issues: {{classifications}}. |
| 仅有建议，替换普通建议行 | Only repair guidance is available in this message. {{repairHints}} |
| 只有未通过的判定 | No issue details or repair guidance are available in this message. |

[旧版实测](../design/research-tools.md#退稿意见的交付)中全无分类时只送建议；新版不得因分类缺省选用异常句。保留能核实的字段，不推测摘要、位置、问题、分类或修订建议。反馈送达与核验、登记各自取证；不改变 T10 判定条件和独立核验门禁。

## B1 限时规划

```text
Planning turn for a bounded run ending at {{deadline}}.
Read PROBLEM.md and OPERATOR.md. Consider any initial suggestion in TASK.md. Choose one attainable objective and issue the complete assignment through math_timed_assign.
```

## B2 限时 Worker

每轮是新会话，沿用限时取题。首轮用 B2，后续接 R4，不能再单独附同一份 V3。轮次和总截止点取实际记录，不加私有池、持久审查或新图权限。最后一轮送审后可能直接进入总结，不承诺原会话续答。

```text
Bounded run · turn {{turn}} of 3 · deadline {{deadline}} · text-only mathematics
Read PROBLEM.md and OPERATOR.md. Check the assignment and any guidance through math_worker_context. Work on the assigned objective within the remaining time.
```

## B3 限时总结

正常进入总结时新 Main 会话只收一次 B3，不重放 B1 或开放 T05。按[限时交卷](../design/worker-validation.md#优先修复)在安全结束后跳过后续 Worker 轮次。`assignment` 取规划实派原文，绝不取启动建议。`handoffBlock` 取下方两块之一。交卷状态、摘要和当时所附编号与本次运行仍有效的成果分开，附卷后失效的编号另标 `No longer valid for this summary — {{invalidatedIds}}.`，不得继续作依据。这是交卷时的证据与运行现状两个集合，即使恰好相同也不相互替代。无法确认末态、停止、超时、清理异常各按真实终态报告。

```text
Final summary only. Read PROBLEM.md and OPERATOR.md. Check the registered statements against the original target. State what was established and what remains open. Do not assign work or begin new research.
Worker assignment
{{assignment}}

Registered, non-revoked Fact IDs from this run — {{runFactIdsOrNone}}.

{{handoffBlock}}
```

```text
Worker handoff — {{status}}
Fact IDs cited at handoff — {{handoffFactIdsOrNone}}
{{summary}}
```

```text
No worker handoff was recorded.
```

## E1 首问和 E2 追问

只发给已授权的只读 Explorer。`focus` 有则给 `Subgoal {{subgoalId}} · {{label}}`，按实际值删去缺项和分隔符。E1 的问题自带假设与范围；E2 只续原咨询，缺少必要前文时先补可核对的原问题或说明缺项，不能让新会话猜测指代。最后一块给 Main，自动送达和主动取回共用，不另加 T14 的同义结果头。答复轮次取实际答复，不取当前请求轮次；旧答或不完整时先用 [T14](tools/planning.md#t14-math_explore) 的对应状态说明。

```text
Consultation for {{projectId}} · {{focus}}
{{question}}
```

```text
Follow-up {{turn}} · {{focus}}
{{followUp}}
```

```text
Explorer’s provisional assessment · {{exploreId}} · turn {{turn}}
{{advice}}
```
