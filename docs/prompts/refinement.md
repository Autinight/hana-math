# 固定证明的精炼消息

[文案目录](README.md) · [版本语义](../architecture/proofs.md) · [T33](tools/refinement.md) · [T43–T48](tools/proof.md)

精炼沿用已绑定的分支、批次与审核流程。Refiner 通过 [math_team_refinement](calls.md#t33-math_team_refinement) 派工，同时核对任务并发人数和共享 Capacity。精炼消息只发给对应分支。

| 收件人 | 能用的当次材料 | 要判断什么 |
|---|---|---|
| Refiner | Q1 和 Q2、分支上下文、可见原图线索；按需取 T33 的分支可派人员和两项余量 | 更短的证明是否仍满足计划，是否要正式引入前件 |
| 分支 Worker | Q3、可用闭包和本人的实际核验反馈 | 哪些结论可重用，能否避开直接与间接禁用项 |
| Refiner | Q4、任务记录、候选差异、确需时的独立覆盖结果 | 送审、继续、停下报告疑错或交还决定 |
| 外部管理者 | 固定审核、原题与分支当前状态、授权人的具体决定 | 是否发布、保留为备选或另作处理 |

## Q1 交给 Refiner 的开场

```text
Refinement task {{taskId}} on branch {{branchId}} of {{projectId}}.
Read REFINEMENT_BRIEF.md and compare the proposed change with the baseline and the branch constraints. Identify the precise implication a replacement must preserve.
```

恢复同一任务时核对分支、任务、基线版本和最新状态。已有续办指令用 Q4，不把 Q1 当作重新立项或重跑派工。换会话且丢失范围时才补 Q1 的定位和 Q2 的可读入口。

只在来源确实为获准稿件提案时附一句。立项不切换稿件来源。

```text
This task arose from an authorized manuscript proposal. The paper still uses its original source.
```

## Q2 REFINEMENT_BRIEF.md

计划正文来自已批准版本。`workerTask` 若只是回填的同一 `objective`，Q2、Q3 各自只显示一次。任务范围单独取当前 `taskId`，不能拿分支默认根或空列表补成任务级约束。基线根、目标、保留项、禁用项与后续候选根分别呈现。只删确认不适用的字段；缺少决定可用范围的材料时先核对任务记录，不按空范围派工。

```markdown
# Proof refinement brief

Project {{projectId}} · branch {{branchName}} ({{branchId}}) · task {{taskId}}
Baseline {{baseArtifactId}} · {{artifactKind}} · {{baseVersion}}
Baseline roots {{baseRootFactIds}}

## Approved objective
{{objective}}

## Requested approach
{{workerTask}}

## Scope
Starting Facts {{startFactIds}}
Target Facts {{targetFactIds}}
Required in the final closure: {{preserveFactIds}}
Allowed by this task, subject to branch access {{allowFactIds}}
Excluded Facts {{forbiddenFactIds}}
Preferred methods {{preferredMethods}}
Excluded methods {{excludedMethods}}

For this task’s constraints and local statements, include taskId {{taskId}} when reading context_layer L0 or L1.
```

## Q3 分支 Worker 首轮与接续

按本次分支、任务和运行固定委托。分支 Worker 只收本人的任务，不附调度名单、共享余额或其他项目的工作。下文的目标是基线版本的 `targetStatement`，独立成果不改成主项目原题。用带任务号的 L0 取真实约束，L1 只给获准正文。只给确认存在的起点、许可清单与方法行。没有另列许可项不表示可以跨出分支。不得引向主线 `TASK.md`。

```text
Proof refinement · branch {{branchId}} · task {{taskId}} · round {{round}} of {{roundLimit}} · {{timeLimit}} · text-only mathematics

Baseline target
{{targetStatement}}

Requested change
{{taskType}} · {{taskObjective}}
{{workerTask}}

Use only permitted branch Facts. Exclusions apply through every chain of dependencies.
Starting Facts {{startFactIds}}
Required in the final closure: {{preserveFactIdsOrNone}}
Allowed by this task, subject to branch access {{allowFactIds}}
Excluded Fact IDs {{forbiddenFactIdsOrNone}}
Preferred methods: {{preferredMethods}}
Excluded methods: {{excludedMethods}}

Statements relevant to the change
{{targetRows}}
{{directPremiseRows}}
```

每条 `targetRows` / `directPremiseRows` 先给 `{{relation}} · {{factId}} · {{availability}}`，再给已核对的完整命题。禁用项的编号不授予正文权限。按号登记记录须满足[跨模块验收](../design/worker-validation.md#正式数学文本的跨模块验收)；未确认完整时只发 `Preview only. Check the complete Fact before relying on it.` 和获准预览，不可读用 `Statement unavailable.`。只有可用的前件才可引用。

Q3 首行后接下列提示。送审走 T20，独立 V1 只取允许的实际前件。私池首条 Fact 确认登记后无需 T09，不再唤醒；退稿且仍可续答时，原会话只补本次 [V3](research.md#v3-反馈)，新会话用 Q3＋[R4](research.md#r4-接续)。

| 情境 | 英文提示 |
|---|---|
| 分支 Worker 首轮 | Aim for one Fact, even if it settles only part of the assignment. You may revise a rejected submission. Once your first Fact passes review and is registered, this run ends automatically with no handoff needed. |

## Q4 交回分支

只按本次分支、任务、运行和实际状态送给协调者。私池单条 Fact 结算不代表精炼任务完成，不通知主线 Main。附卷编号是引用清单，不是闭包检查结果。不得由交卷推断已通过分支约束或已成审核快照。无交卷不生成摘要。只能送达节选时保留原文记录并明确标注。首次确认结清才随相应回执给 Refiner 补 [T33](tools/refinement.md) 的余额行；放在摘要前，不重复报账，不另行唤醒。

```text
Refinement handoff · branch {{branchId}} · task {{taskId}} · run {{runId}}
Status {{status}} · cited Fact IDs {{factIdsOrNone}}
{{summary}}
```

| 场合 | 英文 |
|---|---|
| 退出无交卷 | Refinement run {{runId}} for task {{taskId}} on branch {{branchId}} ended in state {{state}} without a handoff. Check the task record for any registered results. |
| 原交卷未完整送到 | The handoff for task {{taskId}} was recorded. The full summary could not be delivered. |
| 独立覆盖未确立 | The conclusion did not establish the whole target. Check the missing implication. |
| 有实际修订建议才追加 | Available repair guidance follows. {{repairHints}} |
| 覆盖运行中断 | The coverage check ended without a reliable result. Check the current task and proof before requesting a new review. |
| 已收到授权继续的决定 | Continue task {{taskId}} on branch {{branchId}} of {{projectId}}. Reassess the candidate in light of the following direction and submit an updated review when ready. {{reason}} |
| 继续但无附言 | Continue task {{taskId}} on branch {{branchId}} of {{projectId}} under the existing plan. Submit an updated review when ready. |
| 已冻结 | Work on branch {{branchId}} is suspended for review of the reported baseline defect. |

`prepare_review` 与 T44 二选一。覆盖等待和正式就绪各只用 [T44](tools/proof.md#t44-submit_refinement_review) 对应回执一次；覆盖核验只发 [V2](research.md#v2-目标覆盖核验)。异步未覆盖与中断按上表分流，不重复拼即时拒绝。建议可为节选，不冒充审查全文。只有审核快照和相符的 `reviewId` 可证就绪，任务状态同名也不能替代。
