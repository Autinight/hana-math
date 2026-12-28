# 从委托到独立核验

[文案目录](README.md) · [本人规范](roles.md) · [Main 收件](main.md) · [精炼专用委托](refinement.md)

普通持久研究按 [Objective](objective.md) 装配。Worker 每次送审后等待独立判定，登记不结束委派。限时研究按 B1–B3 装配，精炼按 [Q3](refinement.md#q3-分支-worker-首轮与接续) 取稿。

| 入口 | 当次交付 | 收件人的判断 |
|---|---|---|
| 新会话接续 | B2 或 Q3，再接 R4，反馈只计一次 | 断点在哪里，是否还能继续 |
| 冷启动 Verifier | V1 或 V2 的首行、V0、所选块余文 | 所给证明是否成立，或已验结论是否足够 |
| 限时研究 | B1 → 当次 B2 → 正常结束时一次 B3 | 一次有界委托取得了什么 |

## R3 可用资料

挂载列表只给获准读者。普通持久研究通过 `math_reference_read` 查证。首行逐项，标签和备注有则附。没有挂载不发，查询失败不当作空。

```text
Read-only reference {{projectId}} · {{label}} · {{note}}
```

| 条件 | 当次英文 |
|---|---|
| 未能核对挂载 | The reference list could not be checked. Availability is unknown. |
| 仅选择了索引、确有外部查证需要 | The theorem index provides leads. Full source access has not been confirmed. |
| 允许原生查源且出现节选 | This is an excerpt. Check the relevant passage and its standing assumptions in the source before citing it. |
| 来源未能读到 | The requested passage could not be retrieved. Its contents remain unverified. |

查源补救随失败或截断回执给出，不常驻。保留真实网络授权和材料读取范围，不给未授权的替代渠道。

## R4 接续

**先判断是否仍可工作。** 停止、待审或写入未明时只交代状态与约束，不重发开工指令；已终止的运行不再唤醒。可继续时，同会话只补实际变化；新会话接在所属模式的开工块后。题版与反馈分别核实，不从最终文件名或最近一条提示猜测归属。

```text
Last confirmed state for {{assignmentLabel}} — {{state}}.
Registered Fact IDs for this work — {{factIdsOrNone}}.
{{feedback}}
```

| 恢复证据 | 只取适用状态 |
|---|---|
| 压缩后题版不清，T07 可用 | If the assignment is unclear, recover the current assignment through {{contextTool}} before reporting a result. |
| 确认仍待审 | Independent review is still pending. Do not make a new submission. |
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
Does the submitted argument establish the statement as written? Read the submission, the project glossary and every listed predecessor. Check each inference and the applicability of every result used. Verify nonstandard external results against reliable sources. Accept standard notation and unambiguous local definitions. The author’s other notes are outside this review.

Project glossary
{{glossaryLocation}}
Canonical predecessors
{{factIdAndLocationList}}

Candidate statement · {{statementBytes}} UTF-8 bytes
{{statement}}

Candidate proof · {{proofBytes}} UTF-8 bytes
{{proof}}
```

不把 `intuition`、`source_id`、`glossary_introduces`、`external_refs`、原项目问题、派工、操作者偏好或作者私记交给 Verifier。必要定义与引文由作者写进正文。前件按[学术契约](README.md#已核验-fact-的学术契约)使用。非标准外部结果须核对可靠文献中实际使用的版本。确实无法取得外部依据与工具本身运行异常在 V3、T10 分开处理。

## V2 目标覆盖核验

Main 提交结题和 Refiner 送审原题证明时使用。登记新 Fact 不触发覆盖核验。工具只有 [T58 的受限材料读取](roster.md#受限材料读取)和 [T10](tools/study.md)。不拼 V1、项目挂载、查源建议或一般研究工作区指引。

```text
Independent Goal coverage check.
Read the original problem in STATEMENT.md and the verified conclusions in PROOF.md. Use the statements and definitions indexed in DEFINITIONS.json only to interpret notation. The verified premises for this check are the conclusions listed in PROOF.md.

Do these conclusions together settle every part of the problem under its stated hypotheses? Take the conclusions as proved. Check the implication, including any reasoning in the accompanying explanation. Treat the explanation as an argument to assess, never as an additional premise. Equivalent formulations, stronger results and complementary cases can all suffice. If coverage falls short, identify the precise missing inference, assumption or case.
```

## V3 反馈

[T10](tools/study.md#t10-math_verification_report) 的收件人是 Verifier。以下只发给仍获授权的原作答 Worker。**一条归属、一个结果；退稿须交付原报告摘要、每处问题及位置和修订建议。** 精炼首条 Fact 确认登记后不再唤醒 Worker；退稿且仍可继续时允许修订。同轮回原会话，换轮按 R4 补回一次。目标覆盖由会话任务回给 Main 或 [Refiner](refinement.md#q4-交回分支)。

每份反馈与原委托、候选和核验尝试对应，不以题名合并。同一条反馈在 R4 里只出现一次。

| 结果，按判定和登记证据选一行 | 英文 |
|---|---|
| 限时，正式登记并回读确认且可续答 | Independent review passed. Fact {{factId}} is registered. |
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

| 超限或异常时按实选用 | 英文 |
|---|---|
| 本委托的 rejected 或 not-recorded 提交有完整 wrong 报告且反馈超限 | This feedback is incomplete here. Read the full review and repair guidance for this submission via {{feedbackReadback}}. |
| 消息未完且无可用读回 | This feedback is incomplete. The full review and repair guidance are unavailable in this session. |
| 原报告残缺或字段不可核实 | The following parts of the review could not be confirmed: {{missingParts}}. |
| 仅有部分问题，保留原文并说明 | The issue list is incomplete. |
| 有问题但缺位置，替换对应条目 | Location unavailable — {{issue}} {{reasonIfPresent}} |
| 无问题原文，但有分类 | Only these classifications are available for the issues: {{classifications}}. |
| 仅有建议，替换普通建议行 | Only repair guidance is available in this message. {{repairHints}} |
| 只有未通过的判定 | No issue details or repair guidance are available in this message. |

分类缺省不影响问题和修订建议的交付。保留能核实的字段，不推测摘要、位置、问题、分类或修订建议。反馈送达与核验、登记各自取证；不改变 T10 判定条件和独立核验门禁。

## B1 限时规划

```text
Planning turn for a bounded run ending at {{deadline}}.
Read PROBLEM.md and any initial suggestion in TASK.md. Choose one attainable objective.
```

## B2 限时 Worker

每轮是新会话，直接附上 Main 的委派原文。首轮用 B2，后续接 R4。

```text
Bounded run · turn {{turn}} of 3 · deadline {{deadline}} · text-only mathematics
Read PROBLEM.md.

{{assignment}}
```

## B3 限时总结

Main 根据本次委派和登记的成果总结。

```text
Final summary only. Read PROBLEM.md, compare the registered statements against the original target, and state what was established and what remains open.
Worker assignment
{{assignment}}

Registered, non-revoked Fact IDs from this run — {{runFactIdsOrNone}}.
```
