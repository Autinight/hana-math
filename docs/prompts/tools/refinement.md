# T33 · 证明精炼的分支操作

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T33](#t33-math_proof_refinement) | `math_proof_refinement` | 外部管理者或已绑定 Refiner，分开选取 | Plan a revision of a fixed independent result, inspect branch progress or resolve an independently assessed defect. |

## T33 math_proof_refinement

严格声明。表中每个动作另有 `action` 和 `projectId`。外部管理者有计划三项、五项查询、`stop_worker`、`resolve_error`。Refiner 只见本分支五项查询、七项专属写入和 `stop_worker`，不能调用计划和疑错裁决。当前普通 Main 不获此入口。保留既有分支运行范围，不能假定计划中的每个预算字段都变成宿主硬限。

**私池每次 `run_worker` 只委托一条分支 Fact。** 核对本项目授权和分支可派范围后，同时检查两项：本任务运行中与待启动的人数之和须小于 `taskBudget.maxWorkers`，所选人的 Cost 须不超过共享剩余点数。两项都通过才预占，不能直接比较人数与点数。预占转运行只记一次，启动不明、停止未结清继续占用。旧项目保留原并发规则、槽位和兼容示例。新模式通过 [`math_team_refinement`](../calls.md#t33-math_team_refinement) 的 `researcher` 指定研究员，不下发旧槽位、模型覆盖及其示例。`task_get` 的人员与额度行只给获准的 Refiner，不从其他项目或分支拼人员和任务。

A 表默认给外部管理者，B 表共享字段默认按 Refiner 的任务写。先删去对方的独占字段，保留字段再按下表替换。外部管理者须给 `projectId` 实值，绑定的 Refiner 可传 `null` 使用绑定项目。`prepare_review` 与 [T44](proof.md) 共用审核条件与收尾回执，不能二次送审。`context_layer` 是材料选择，不是规定阅读顺序。原项目搜索不自动授权使用前件。 L1–L3 及 Q3 中的正式命题、证明须满足 [跨模块验收](../../design/worker-validation.md#正式数学文本的跨模块验收)。版本不明、读取不全时只发明确标注的预览或缺证提示。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 外部管理者替换 taskId | Identify the task for task_get or stop_worker. Include it on context reads to get that task’s scope rather than branch defaults. |
| 外部管理者替换 name | A name for this refinement plan. |
| 外部管理者替换 objective | State the purpose of this plan and the conclusions the new argument must preserve. |
| 外部管理者替换 type | Select the intended change to the baseline proof. |
| 外部管理者替换 constraints | Define the scope of the saved plan. Use full, distinct Fact IDs in each list. |
| 外部管理者替换 reason | Explain the basis for the independent assessment of the reported defect. |
| 外部管理者替换 workerId | For a stop, this Worker must match the targeted run. |
| 外部管理者替换 workerTask | Directions for the work in the plan. Defaults to the objective. |
| Refiner 替换 action | Choose a branch operation for the approved refinement. |
| Refiner 替换 projectId，旧声明 | The full project ID given in the refinement brief. |
| Refiner 替换 Description | Inspect your proof branch, commission scoped arguments and prepare a candidate for review. Report a suspected baseline error here. |
| 新模式 Refiner 替换 run_worker | Assign work within the branch restrictions to an authorized researcher. Ask for one Fact. Its confirmed registration after independent review ends the run without a handoff. Count active and pending runs against the task limit and the researcher’s Cost against shared points. |
| 新模式 Refiner 的人员选择，替换旧槽位说明 | Choose a Roman name authorized for this branch. For a stop, it must match the original run. |
| 新模式替换 taskBudget.maxWorkers | Maximum concurrent Workers on this task, from 1 to 4. Defaults to 2. This is a headcount, not a grant of points. |
| Refiner 的 projectId 接入可信省参后 | The project of the bound proof branch is supplied automatically. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_proof_refinement` | `plan_save` | 外部，`baseArtifactId`、`name`、`objective`、`type` | Save a plan against the current valid independent result, even during active research. This creates no branch. |
| `math_proof_refinement` | `plan_get` | 外部，`planId` | Read the original plan and its pinned baseline. |
| `math_proof_refinement` | `plan_start` | 外部，`planId` | Start the saved plan when the Goal is inactive and outstanding work has settled. |
| `math_proof_refinement` | `branch_list` | 共同 | List branches visible in the project or the single branch bound to this session. |
| `math_proof_refinement` | `branch_get` | 共同，`branchId` | Read a branch, its baseline, scope and current restrictions. |
| `math_proof_refinement` | `import_facts` | `Refiner`，`branchId`、`factIds` | Import verified original-project results with their complete dependency chains into this branch. |
| `math_proof_refinement` | `task_create` | `Refiner`，`branchId`、`type`、`objective` | Create a scoped task within the approved branch and record its limits. |
| `math_proof_refinement` | `task_list` | 共同，可选 `branchId`、`status` | Find visible tasks by branch, status or topic. |
| `math_proof_refinement` | `task_get` | 共同，`taskId` | Read the task, current scope, handoffs and active or pending Worker runs. |
| `math_proof_refinement` | `task_transition` | `Refiner`，`taskId`、`toStatus` | Update the task state. This does not create a review or publish a proof. Leave abandonment to the external decision maker. |
| `math_proof_refinement` | `context_layer` | 共同，`branchId`、`layer`，`L4` 需 `query` | Inspect the relevant proof or source material. Without taskId, branch defaults can omit task-specific restrictions. |
| `math_proof_refinement` | `branch_memory_add` | `Refiner`，`branchId`、`kind`、`claim` | Leave a working note in this branch only. |
| `math_proof_refinement` | `run_worker` | `Refiner`，`branchId`、`taskId`、`workerTask`，多槽需 `workerId` | Launch a Worker on the current refinement task under the branch’s dependency restrictions. |
| `math_proof_refinement` | `stop_worker` | 共同，`taskId`，指定运行传 `runId`，多运行必填 | Request a stop for a particular refinement run. The original Goal is unchanged. |
| `math_proof_refinement` | `prepare_review` | `Refiner`，`branchId`、`taskId`、`factIds` | Prepare a review of the verified candidate roots with optional commentary. Use this entry when the review needs a title or a qualitative assessment. |
| `math_proof_refinement` | `report_error` | `Refiner`，`branchId`、`factIds`、`reason` | Flag a possible error in the original proof and freeze affected work for independent assessment. |
| `math_proof_refinement` | `resolve_error` | 外部，`branchId`、`outcome`，确认撤销另需 `confirmRevoke` | Record the independent assessment. A confirmed error requires separate authorization for cascading revocation. |
| `math_proof_refinement` | `layer` = `L0` | `layer` | Read the objective, target and scope for the selected branch or task. |
| `math_proof_refinement` | `layer` = `L1` | `layer` | Inspect target statements, their immediate premises and downstream uses. |
| `math_proof_refinement` | `layer` = `L2` | `layer` | Inspect the local proof records between the starting and target results. |
| `math_proof_refinement` | `layer` = `L3` | `layer` | Read extended branch records, branch notes, imports and prior handoffs. |
| `math_proof_refinement` | `layer` = `L4` | `layer`、`query` | Search the original project for relevant results or working notes without importing them. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_proof_refinement` | `action` | 字符串 | 是 | Choose the operation for this plan, branch, task or defect report. |
| `math_proof_refinement` | `projectId` | 字符串 | 是 | The project that owns the proof, plan and branch. |
| `math_proof_refinement` | `baseArtifactId` | 字符串 | 是·可空 | For plan_save, the exact current independent result to refine. |
| `math_proof_refinement` | `contentHash` | 字符串 | 是·可空 | If checking a specific copy, use its full 64-character lowercase hexadecimal content hash. |
| `math_proof_refinement` | `planId` | 字符串 | 是·可空 | For plan_get or plan_start, copy the saved plan ID. Starting the same plan refers to the original request. |
| `math_proof_refinement` | `branchId` | 字符串 | 是·可空 | The branch to inspect or change. A task supplied with it must belong to this branch. |
| `math_proof_refinement` | `taskId` | 字符串 | 是·可空 | Select the task for task_get, a transition, a run, a stop or a review. Supply it on a context read, import or note to identify the relevant task. |
| `math_proof_refinement` | `name` | 字符串 | 是·可空 | An optional title for the proposed review. |
| `math_proof_refinement` | `objective` | 字符串 | 是·可空 | State the purpose of the new branch task and the conclusions it must preserve. |
| `math_proof_refinement` | `type` | 字符串 | 是·可空 | Choose the intended change to the argument for this task. |
| `math_proof_refinement` | `constraints` | 对象 | 是·可空 | Define the scope of this task within the branch. Use full, distinct Fact IDs in each list. |
| `math_proof_refinement` | `constraints.startFactIds` | 字符串数组 | 是·可空 | Known results from which the revised argument may start. |
| `math_proof_refinement` | `constraints.targetFactIds` | 字符串数组 | 是·可空 | Results to address. An empty selection uses the baseline roots. |
| `math_proof_refinement` | `constraints.preserveFactIds` | 字符串数组 | 是·可空 | Results that must remain in the final dependency closure. |
| `math_proof_refinement` | `constraints.allowFactIds` | 字符串数组 | 是·可空 | Identify permissible results within scope. Listing a result does not import it or grant access. |
| `math_proof_refinement` | `constraints.forbidFactIds` | 字符串数组 | 是·可空 | Exclude these results even as indirect dependencies. Required premises must respect the same exclusion. |
| `math_proof_refinement` | `constraints.preferredMethods` | 字符串数组 | 是·可空 | Approaches worth trying, if applicable. |
| `math_proof_refinement` | `constraints.excludedMethods` | 字符串数组 | 是·可空 | Approaches to avoid. Keep these separate from preferred methods. |
| `math_proof_refinement` | `taskBudget` | 对象 | 是·可空 | Optional working limits for the planned task. |
| `math_proof_refinement` | `taskBudget.maxRounds` | 整数 | 是·可空 | Planned round limit, from 1 to 64. Defaults to 6. |
| `math_proof_refinement` | `taskBudget.maxWorkers` | 整数 | 是·可空 | Maximum concurrent Workers on this task, from 1 to 4. Defaults to 2. |
| `math_proof_refinement` | `taskBudget.maxFacts` | 整数 | 是·可空 | Optional Fact budget, from 1 to 512. |
| `math_proof_refinement` | `taskBudget.timeoutSeconds` | 整数 | 是·可空 | Task time budget, from 60 to 7200 seconds. Defaults to 900. A run has its own timeout. |
| `math_proof_refinement` | `factIds` | 字符串数组 | 是·可空 | Supply 1–64 distinct full Fact IDs. Select import roots, candidate roots for review or original results implicated in a defect, according to the action. |
| `math_proof_refinement` | `toStatus` | 字符串 | 是·可空 | The intended task state. Only valid transitions from the current state are accepted. |
| `math_proof_refinement` | `status` | 字符串 | 是·可空 | For task_list, restrict results to this task state. |
| `math_proof_refinement` | `reason` | 字符串 | 是·可空 | Explain the import, transition or review request. For report_error, give the defective step and its mathematical consequence. |
| `math_proof_refinement` | `handoff` | 字符串 | 是·可空 | Record the current argument and remaining work with a task transition. |
| `math_proof_refinement` | `layer` | 字符串 | 是·可空 | Select the part of the branch context relevant to your question. |
| `math_proof_refinement` | `query` | 字符串 | 是·可空 | Search visible lists by text. L4 requires a single line of mathematical terms. |
| `math_proof_refinement` | `fields` | 字符串数组 | 是·可空 | Select supported fields for the branch or task list. Leave null for the standard view. |
| `math_proof_refinement` | `cursor` | 字符串 | 是·可空 | Continue the same plan, branch, task, context or list read with its returned nextCursor. |
| `math_proof_refinement` | `limit` | 整数 | 是·可空 | Cap a list page at 1–100 entries. For L4 use 1–50, default 10. Memory search returns at most 10 per kind. |
| `math_proof_refinement` | `searchKind` | 字符串 | 是·可空 | In L4, choose verified Facts or working memory. Defaults to facts. |
| `math_proof_refinement` | `kind` | 字符串 | 是·可空 | Classify a branch note by its value to later work. |
| `math_proof_refinement` | `claim` | 字符串 | 是·可空 | State the observation or open issue for this branch. |
| `math_proof_refinement` | `detail` | 字符串 | 是·可空 | Supply supporting reasoning for a note or the evidence for a reported error. |
| `math_proof_refinement` | `workerId` | 字符串 | 是·可空 | Choose a project Worker for run_worker when several are configured. For a stop this value must match the targeted run. |
| `math_proof_refinement` | `workerTask` | 字符串 | 是·可空 | The complete mathematical assignment for the selected branch Worker. |
| `math_proof_refinement` | `runId` | 字符串 | 是·可空 | For a specific stop, copy the intended active runId from task_get even if only one run is active. Never substitute a later run. |
| `math_proof_refinement` | `timeoutSeconds` | 整数 | 是·可空 | Optional time limit for this run only, from 60 to 2147483 seconds. |
| `math_proof_refinement` | `model` | 对象 | 是·可空 | Override the saved Worker selection for this run where authorized. |
| `math_proof_refinement` | `model.provider` | 字符串 | 是 | The provider of the chosen model. |
| `math_proof_refinement` | `model.id` | 字符串 | 是 | The exact model identifier in that provider’s catalog. |
| `math_proof_refinement` | `thinkingLevel` | 字符串 | 是·可空 | A supported reasoning level for this run only. |
| `math_proof_refinement` | `force` | 布尔 | 是·可空 | Request a forced stop of the selected run when authorized. Defaults to false. |
| `math_proof_refinement` | `targetStatement` | 字符串 | 是·可空 | For review, keep the baseline target unchanged. Leave null to use it directly. |
| `math_proof_refinement` | `concludingFactId` | 字符串 | 是·可空 | For a multi-root goal proof, identify the verified root intended to imply the entire original target. A sole root is selected automatically. |
| `math_proof_refinement` | `replacementMap` | 对象数组 | 是·可空 | Pair replaced results with their proposed substitutes and record the effect on later deductions. |
| `math_proof_refinement` | `replacementMap[].oldFactId` | 字符串 | 是 | The full ID of the original Fact being replaced. |
| `math_proof_refinement` | `replacementMap[].newFactId` | 字符串 | 是 | The full ID of a different, verified replacement in the candidate. |
| `math_proof_refinement` | `replacementMap[].relation` | 字符串 | 是·可空 | Use exact for the same result, stronger for a strengthening or contextual for a replacement valid in a specified setting. Defaults to exact. An incompatible replacement blocks review. |
| `math_proof_refinement` | `replacementMap[].newAssumptions` | 字符串数组 | 是·可空 | State any additional premises the replacement needs. |
| `math_proof_refinement` | `replacementMap[].assumptionsConfirmed` | 布尔 | 是·可空 | Set true only after accounting for each additional premise. This acknowledgment cannot establish goal coverage. |
| `math_proof_refinement` | `replacementMap[].downstreamRebuiltFactIds` | 字符串数组 | 是·可空 | Identify verified results rebuilt to handle the changed implication. |
| `math_proof_refinement` | `replacementMap[].note` | 字符串 | 是·可空 | Explain why the revised argument can use this replacement. |
| `math_proof_refinement` | `commentary` | 字符串 | 是·可空 | Assess the mathematical advantages, tradeoffs and remaining limitations of the candidate. |
| `math_proof_refinement` | `outcome` | 字符串 | 是·可空 | Choose no_error to clear a report after assessment or confirmed_error to record a substantiated defect. |
| `math_proof_refinement` | `confirmRevoke` | 布尔 | 是·可空 | For confirmed_error, set true only with explicit authority to revoke the affected results and their dependents. |
| `math_proof_refinement` | `idempotencyKey` | 字符串 | 是·可空 | Identify a single task_create or run_worker request. Reuse only for recovery with identical inputs. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_proof_refinement` | `plan_save` 成功 | Plan {{planId}} saved for {{baseArtifactId}}. No work was started. |
| `math_proof_refinement` | `plan_save` · 基线不合 | Select the valid current independent result in the intended family. |
| `math_proof_refinement` | `plan_get` 成功 | Saved plan {{planId}} follows. Current eligibility is checked again at launch. |
| `math_proof_refinement` | `plan_get` · 未找到 | Check the full plan ID and original project. |
| `math_proof_refinement` | `plan_start` 成功 | Plan {{planId}} was accepted for branch {{branchId}}, task {{taskId}}. {{deliveryState}} |
| `math_proof_refinement` | `plan_start` · 基线变化 | The saved baseline no longer matches. Review the new version before saving another plan. |
| `math_proof_refinement` | `branch_list` 成功 | Visible proof branches follow. {{continuation}} |
| `math_proof_refinement` | `branch_list` · 无匹配 | No branches matched the current selection. |
| `math_proof_refinement` | `branch_get` 成功 | Branch {{branchId}} uses {{baseArtifactId}}. State {{state}}. |
| `math_proof_refinement` | `branch_get` · 越界 | This branch is unavailable to the current session. |
| `math_proof_refinement` | `import_facts` 成功 | Imported the verified closure for {{factIds}}. Check the effective task scope before use. |
| `math_proof_refinement` | `import_facts` · 前件失效 | A requested dependency could not be confirmed. Choose a supported result or revise the route. |
| `math_proof_refinement` | `task_create` 成功 | Task {{taskId}} created on {{branchId}}. No Worker was launched by this action. |
| `math_proof_refinement` | `task_create` · 约束冲突 | A required result depends on an excluded Fact. Reconcile the scope before starting work. |
| `math_proof_refinement` | `task_list` 成功 | Matching tasks follow. {{continuation}} |
| `math_proof_refinement` | `task_list` · 无匹配 | No tasks matched these filters. |
| `math_proof_refinement` | `task_get` 成功 | Task {{taskId}} is {{status}}. Active and pending work are listed separately. |
| `math_proof_refinement` | `task_get` · 新模式 Refiner 按需追加，仅本任务及共享汇总 | Worker places in use on this task: {{occupied}} / {{maxWorkers}}. Shared points available: {{remaining}} / {{capacity}}. |
| `math_proof_refinement` | `task_get` · 仅给新模式 Refiner 的获准人选逐人行 | {{romanName}} — Cost {{cost}} — {{availability}} |
| `math_proof_refinement` | `task_get` · 未定位 | Check the task ID in the visible branch. |
| `math_proof_refinement` | `task_transition` 成功 | Task {{taskId}} moved to {{status}}. |
| `math_proof_refinement` | `task_transition` · 不允许转换 | Check the current task and the evidence required for the requested transition. |
| `math_proof_refinement` | `context_layer` 成功 | Requested layer {{layer}} for {{branchId}} follows. |
| `math_proof_refinement` | `context_layer` · 搜索缺词 | Supply a single-line mathematical query for L4. |
| `math_proof_refinement` | `branch_memory_add` 成功 | Branch note recorded for {{branchId}}. |
| `math_proof_refinement` | `branch_memory_add` · 冻结 | The branch is frozen. Check the outstanding defect report. |
| `math_proof_refinement` | `run_worker` 成功 | Worker run {{runId}} started for task {{taskId}}. If waiting for its return, end this turn. |
| `math_proof_refinement` | `run_worker` · 任务人数已满 | This task has no free Worker place. Check task_get for active and pending runs. |
| `math_proof_refinement` | `run_worker` · 新模式共享点数不足 | This run needs {{cost}} points. {{remaining}} of {{capacity}} shared points are available. Nothing was started or queued. |
| `math_proof_refinement` | `run_worker` · 新模式两项都不足，替换上两行 | This task has no free Worker place and the run needs {{cost}} points. {{remaining}} of {{capacity}} shared points are available. Nothing was started or queued. |
| `math_proof_refinement` | `run_worker` · 新模式人选越权或不可用 | The selected researcher is unavailable for this branch. Check the current selection in task_get. |
| `math_proof_refinement` | 新模式预占、撤回预占或结清，随对应回执给 Refiner 一次 | Shared points available: {{remaining}} / {{capacity}}. |
| `math_proof_refinement` | `stop_worker` 成功 | Stop request for {{runId}} returned {{state}}. Settlement {{settlement}}. |
| `math_proof_refinement` | `stop_worker` · 目标不唯一 | Use task_get to identify the intended active run and supply its runId. |
| `math_proof_refinement` | `prepare_review` 成功，按 T44 选句 | {{reviewReceipt}} |
| `math_proof_refinement` | `prepare_review` · 闭包不符 | The proposed closure fails a branch requirement. Inspect the affected dependencies and replacements. |
| `math_proof_refinement` | `report_error` 成功 | Defect report recorded. Affected branches {{frozenBranches}} are suspended. No revocation was made by this report. |
| `math_proof_refinement` | `report_error` · 报告不明 | Check the branch freeze and original report before proceeding. |
| `math_proof_refinement` | `resolve_error` 成功 | Defect decision {{outcome}} recorded. Affected branches {{branches}}. |
| `math_proof_refinement` | `resolve_error` · 未授权撤销 | No revocation was authorized. Obtain an explicit decision on the affected results. |
| `math_proof_refinement` | 外部计划已建但送达不明 | Task {{taskId}} exists. Refiner delivery is unconfirmed. Check the existing task before requesting another launch. |
| `math_proof_refinement` | L4 无结果 | No original-project records matched this search. |
| `math_proof_refinement` | L4 发现分支外前件 · Refiner | This result is outside the branch. Check the task exclusions. To use this result, import it with its complete verified dependency chain. |
| `math_proof_refinement` | L4 发现分支外前件 · 外部 | This original result is outside the branch. A search cannot extend the task scope. |
| `math_proof_refinement` | L4 笔记 | These original-project notes are leads. They cannot serve as verified premises. |
| `math_proof_refinement` | 启动仅受理 | Launch accepted for task {{taskId}}. Worker startup is unconfirmed. |
| `math_proof_refinement` | 停止只有待启动条目 | No active run can be identified yet. Recheck task_get for an active run ID. |
| `math_proof_refinement` | 旧模式停止未结清 | Stop requested for {{runId}}. Settlement is pending. The task may still count this run toward its limit. |
| `math_proof_refinement` | 新模式停止未结清 | Stop requested for {{runId}}. The Worker place and shared points remain reserved until settlement. |
| `math_proof_refinement` | 报告经判无误 | The reported defect was cleared. Current branch state {{state}}. |
| `math_proof_refinement` | 已确认且撤销完成 | The recorded revocations follow. Check the validity of affected proof versions before further use. |
