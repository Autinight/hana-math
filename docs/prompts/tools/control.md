# T02–T05 · Main 派工与 Goal 调度

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T02](#t02-math_project_main) | `math_project_main` | 本项目持久 Main | Coordinate authorized researchers, inspect current work and consult shared research leads. |
| [T03](#t03-math_goal) | `math_goal` | 外部助手、Director，兼容旧 Main 的既有分发 | Start authorized Goal scheduling or inspect, pause, resume or stop an existing Goal. Pausing leaves current Worker runs in progress. |
| [T04](#t04-math_goal_main) | `math_goal_main` | 已绑定 Goal 的持久 Main | Check or control the current Goal, confirm completed reviews or record a solution. Ending a reply leaves scheduling unchanged. |
| [T05](#t05-math_assign) | `math_assign` | 旧持久 Main 或限时规划 Main | Save the complete task for a legacy Worker slot. Starting the assigned work is a separate action. |

## T02 math_project_main

**可选装配互斥。** 目标模式保留 `status`、`stop`、`doctor`、`result` 与四个 `horizons_*`，加入 `spawn`、`steer`。移除 `start`、`worker_models`、旧 `workerId`、`model`、`thinkingLevel` 和 T05。新模式通过 `math_team_main` 提供 T02、`math_team_goal` 提供 T04，避免旧模式的全局 Schema 混入新会话。`status` 返回每位研究员当前可用的决策版本。停止版本独立，普通建议不使其失效。启动策略和派工票据从可信记录取得。旧项目不选＋行，旧 `stop` 改用替换稿。新模式按 [M2](../main.md#m2-团队和额度) 裁剪名单与状态。共享点数不扩大派工、指导或停止范围；其他项目或分支占用时只给必要的可用状态和总余额，不显示对方的人员、任务或运行。

有绑定时项目从绑定取。现注册层可从唯一 Main 会话填入本项目，内部校验仍有动作要求解析后的 `projectId`。不能把校验后的字段当作每次都要模型回填。核对 [D11–D44](../../checklist.md#d-派工改题额度和停止)。新模式将 `timeoutSeconds` 保留到 `spawn` 的前提是该入口继续接受总时限。`limit` 与 `offset` 去掉旧模型目录分支。`idempotencyKey` 仍用于提名，不能要求 Main 手抄后台凭据。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 旧模式替换 Description | Check this project, launch a saved assignment, stop Worker runs or consult shared research leads. |
| 旧模式替换 status | Check the enabled slots, saved tasks, active runs and unsettled work. |
| 旧模式替换 stop | Request a stop for one slot. Leaving workerId unused targets all project Workers, including disabled slots. |
| 旧模式替换 force | Request immediate termination. With a round policy the default is to stop at a round boundary. Legacy bounded jobs stop immediately. |
| 新模式替换 timeoutSeconds，仅保留该参数时 | Optional total run limit for spawn, separate from the per-round limit. Omit for the project policy. |
| 新模式替换 limit | For result use 1–64 previews, default 64. For horizons_reviews use 1–64 rows, default 20. |
| 新模式替换 offset | For horizons_reviews, skip this many reviews, starting at zero. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_project_main` | `status` | 本项目 | Check this project’s authorized roster, assignments and unsettled work, and the available point balance. |
| `math_project_main` | `start` | 仅旧 `Main`，多槽需 `workerId` | Launch the confirmed task saved on the selected enabled slot. |
| `math_project_main` | `stop` | 新模式，`researcher` 或明确 `all` | Request a stop for one named researcher or explicitly for all project Workers. The Goal remains scheduled if it was active. |
| `math_project_main` | `worker_models` | 仅旧 `Main`，本项目 | List the model options for a legacy launch. |
| `math_project_main` | `doctor` | 本项目 | Inspect persistent blockers and missing evidence without attempting a repair. |
| `math_project_main` | `result` | 本项目，可选 `factId` | Browse a consistent page of Fact previews or stage one complete Fact. |
| `math_project_main` | `horizons_search` | `query` | Find up to ten currently shared mathematical leads by topic. |
| `math_project_main` | `horizons_nominate` | `body`、`idempotencyKey` | Nominate a reusable idea or correct an earlier nomination with its provenance. |
| `math_project_main` | `horizons_reviews` | 可选 `reviewId` 或分页 | Read a project refinement retrospective or browse the available reports. |
| `math_project_main` | `horizons_reply` | `requestId`、`body` | Answer one original request. Distinguish a discussion from an instruction you acted on. |
| `math_project_main` | ＋`spawn` | `researcher`、`task` | Give one complete assignment to an available researcher on this project’s roster. Acceptance reserves their Cost against Capacity. Check the outcome before assuming work has started. |
| `math_project_main` | ＋`steer` | `researcher`、`guidance` 或明确 `reassign` 加 `task` | Send advice to the current run. To change the objective, explicitly request reassignment with a complete replacement task. The change takes effect only when confirmed. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_project_main` | `action` | 字符串 | 是 | Select the operation for the current project. |
| `math_project_main` | `projectId` | 字符串 | 否·可空 | The current project is supplied by the binding. |
| `math_project_main` | `query` | 字符串 | 否·可空 | Mathematical terms identifying the topic to look up in shared summaries. |
| `math_project_main` | `kind` | 字符串 | 否·可空 | Restrict a Horizons search to inspiration or aspiration. Omit to search both. |
| `math_project_main` | `body` | 字符串 | 否·可空 | The mathematical nomination or the answer for the original requester. |
| `math_project_main` | `source` | 字符串 | 否·可空 | Provenance for a nomination, such as a theorem, construction or project result. |
| `math_project_main` | `requestId` | 字符串 | 否·可空 | Exact ID from the incoming Horizons request. |
| `math_project_main` | `correctsNominationId` | 字符串 | 否·可空 | The prior nomination ID when sending a correction. |
| `math_project_main` | `reviewId` | 字符串 | 否·可空 | Select one project retrospective to read or cite as the source of a nomination. |
| `math_project_main` | `factIds` | 字符串数组 | 否·可空 | Up to 32 full IDs of local Facts relevant to the nomination. |
| `math_project_main` | `workerId` | 字符串 | 否·可空 | Legacy slot to launch or stop. Specify it for a start when multiple slots exist. |
| `math_project_main` | `model` | 对象 | 否·可空 | Override the selection for a single legacy start. |
| `math_project_main` | `model.provider` | 字符串 | 是 | The provider of the chosen model. |
| `math_project_main` | `model.id` | 字符串 | 是 | The exact model identifier in that provider’s catalog. |
| `math_project_main` | `thinkingLevel` | 字符串 | 否·可空 | A supported reasoning level for this legacy start only. |
| `math_project_main` | `timeoutSeconds` | 整数 | 否·可空 | Optional total limit of 60–900 seconds on a legacy start. Without a round policy the default is 900. With a round policy omission leaves the total uncapped. |
| `math_project_main` | `force` | 布尔 | 否·可空 | Request immediate termination of the specified targets. The default stops work at a round boundary. |
| `math_project_main` | `factId` | 字符串 | 否·可空 | For result, request one complete Fact by its full 16-character lowercase hexadecimal ID. Leave paging fields unused. |
| `math_project_main` | `cursor` | 字符串 | 否·可空 | Continue the same status, doctor or result observation using the returned nextCursor. |
| `math_project_main` | `limit` | 整数 | 否·可空 | Maximum entries from 1 to 64. Defaults to 64 for previews, 32 for model choices and 20 for reviews. |
| `math_project_main` | `offset` | 整数 | 否·可空 | Number of model choices or reviews to skip. Defaults to zero. |
| `math_project_main` | `idempotencyKey` | 字符串 | 否·可空 | Required for a nomination. Reuse the key only for the same request with unchanged content. |
| `math_project_main` | ＋`decision` | 字符串 | 派工、指导、停止 | Return the revision from the current status. Use the researcher's decision for spawn or steer, stopDecision for one stop, or stopAllDecision for all. A new command needs a fresh revision. |
| `math_project_main` | ＋`researcher` | 字符串 | 单人操作 | The authorized Roman name exactly as shown on the current roster. |
| `math_project_main` | ＋`task` | 字符串 | 新派或改派 | Give the complete objective, assumptions, necessary context and expected result. For reassignment this replaces the previous task in full. |
| `math_project_main` | ＋`subgoalId` | 字符串或空 | 否 | An active subgoal to associate with the new assignment. Leave unused for an independent task. |
| `math_project_main` | ＋`guidance` | 字符串 | 普通指导 | An idea or correction for the current task. This leaves the objective unchanged. |
| `math_project_main` | ＋`reassign` | 布尔 | 改派时 | Set true for reassignment and give the complete new task. Leave guidance unused. |
| `math_project_main` | ＋`all` | 布尔 | 全停时 | For stop, set true only to target every Worker in this project. Leave researcher unused. |
| `math_project_main` | ＋`displayTitle` | 字符串 | 否 | A short public task label. Leave out private details, formulas, paths and links. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_project_main` | `status` 成功 | Current work for {{projectId}} follows. {{authorizedStatus}} |
| `math_project_main` | `status` · 暂不可确认 | Some work remains unconfirmed. Check the outstanding runs before assigning more. |
| `math_project_main` | `start` 成功 | The saved assignment started on {{workerId}} as {{runId}}. |
| `math_project_main` | `start` · 未就绪 | Check the slot’s assignment and the settlement of its prior run. |
| `math_project_main` | `stop` 成功 | Stop requested for {{targets}}. Settlement remains pending. |
| `math_project_main` | `stop` · 新模式缺目标或冲突 | Name one authorized researcher or explicitly select all Workers. No stop was requested. |
| `math_project_main` | `worker_models` 成功 | Model choices for this project follow. {{continuation}} |
| `math_project_main` | `worker_models` · 读取失败 | Available models could not be determined. The saved configuration was not changed. |
| `math_project_main` | `doctor` 成功 | Project diagnostics follow. {{diagnosticState}} |
| `math_project_main` | `doctor` · 不能确认 | Some diagnostics are unavailable. Do not assume the affected work is settled. |
| `math_project_main` | `result` 成功 | Fact previews at {{asOf}} follow. {{continuation}} |
| `math_project_main` | `result` · 观察变化 | The index changed. Restart this observation without a cursor. |
| `math_project_main` | `horizons_search` 成功 | Matching shared summaries follow. |
| `math_project_main` | `horizons_search` · 无结果 | No currently shared summaries matched this search. |
| `math_project_main` | `horizons_nominate` 成功 | Nomination {{nominationId}} recorded. Research may continue independently. |
| `math_project_main` | `horizons_nominate` · 记录不明 | The nomination is unconfirmed. Keep the original request key. This does not block the research. |
| `math_project_main` | `horizons_reviews` 成功 | Project retrospectives follow. {{continuation}} |
| `math_project_main` | `horizons_reviews` · 未知记录 | The requested retrospective is unavailable for this project. |
| `math_project_main` | `horizons_reply` 成功 | Reply recorded for {{requestId}}. Notification status {{delivery}}. |
| `math_project_main` | `horizons_reply` · 内容冲突 | A different reply is already associated with this request. Do not replace it. |
| `math_project_main` | 旧 start 仅受理 | The saved assignment for {{workerId}} was accepted. Startup remains unconfirmed. |
| `math_project_main` | spawn 受理且已预占 | Assignment {{assignmentLabel}} accepted for {{romanName}}. Startup is pending. Available capacity {{remaining}} / {{capacity}}. |
| `math_project_main` | spawn 同次已确认启动且未报过预占 | {{romanName}} started {{assignmentLabel}}. Available capacity {{remaining}} / {{capacity}}. |
| `math_project_main` | 先前已通知预占，现启动已确认 | {{romanName}} started {{assignmentLabel}}. |
| `math_project_main` | 额度不足 | The cost for {{romanName}} is {{cost}}. Available points are {{remaining}} / {{capacity}}. Nothing was started or queued. Issue a new assignment only if it is still useful later. |
| `math_project_main` | 已授权但不可用，不能透露原因 | {{romanName}} is unavailable for this assignment. Nothing was started or queued. |
| `math_project_main` | 本项目在途且可指导 | {{romanName}} is working on {{assignmentLabel}}. Use steer for that assignment. |
| `math_project_main` | 停止中或待结清 | {{romanName}} is unavailable for new work. Settlement remains pending. |
| `math_project_main` | 授权失效、姓名不可解析 | The researcher could not be matched to the current authorized roster. Check status before choosing a researcher. |
| `math_project_main` | 未启动且撤回预占 | {{romanName}} did not start. The reservation was released. Available capacity {{remaining}} / {{capacity}}. |
| `math_project_main` | 启动结果不明 | Startup for {{romanName}} is unconfirmed. The reservation remains in place. Check status for the original assignment before making another request. |
| `math_project_main` | steer 建议已受理 | Guidance accepted for {{romanName}}. The assignment is unchanged. Delivery is unconfirmed. |
| `math_project_main` | 已确认传到原运行 | Guidance delivered to {{romanName}} for {{assignmentLabel}}. The objective is unchanged. |
| `math_project_main` | 明确改派尚未确认 | Reassignment is pending. The original assignment remains current until the switch is confirmed. |
| `math_project_main` | 切换已确认 | {{romanName}} is now working on {{newAssignment}}. Earlier submissions remain with {{oldAssignment}}. |
| `math_project_main` | 原候选尚在核验 | The earlier candidate is still under review for {{oldAssignment}}. The assignment has not changed. |
| `math_project_main` | 改派不完整 | Provide the complete replacement task and explicitly request reassignment. No change was made. |
| `math_project_main` | 已有指导待发 | Earlier guidance is still pending. Wait for the next Worker turn and check status before sending more. |
| `math_project_main` | 委托或决定已过期 | The assignment or decision has changed. Check status and review the current task before giving new guidance. |
| `math_project_main` | 旧回执无投递原因 | The request was not delivered. Check status before deciding whether the current assignment still needs guidance. |
| `math_project_main` | 指导投递不明 | Delivery to the intended run is unconfirmed. Do not resend. Check status and the original request first. |
| `math_project_main` | 缺少人员 | Set researcher to the exact Roman name shown in status. |
| `math_project_main` | 未能接受新委托 | Check the researcher’s current availability before assigning new work. |
| `math_project_main` | 已请求停止 | A stop is pending. Check the current assignment and wait for settlement. |
| `math_project_main` | 派工或改派缺正文 | Provide the complete assignment in task, up to 128 KiB of UTF-8 text. |
| `math_project_main` | 建议缺正文 | Use guidance for advice on the current assignment, up to 128 KiB of UTF-8 text. To replace the assignment, set reassign to true and provide task instead. |
| `math_project_main` | 需先核对当前决定 | Check status. For decision, copy the researcher’s decision for spawn or steer, stopDecision for one stop, or stopAllDecision for all. |
| `math_project_main` | 同次决定内容冲突 | That revision already identifies another request. Check its outcome before deciding what to do next. |
| `math_project_main` | 迟到停止 | The intended assignment ended or changed. No replacement assignment was stopped. |
| `math_project_main` | 停止已送达未结清 | Stop delivered to {{romanName}}. Cleanup is pending. Capacity remains reserved. |
| `math_project_main` | 停止后首次确认结清 | {{romanName}} stopped and settled. Available capacity {{remaining}} / {{capacity}}. |
| `math_project_main` | 全停部分确认 | Settled {{settledNames}}. Still awaiting confirmation {{pendingNames}}. Available capacity {{remaining}} / {{capacity}}. |
| `math_project_main` | 回信已存但通知未确认 | Reply saved for {{requestId}}. Notification delivery is unconfirmed. The requester can check the original request. |

## T03 math_goal

对外只给 `start`、`resume`、`status`、`pause`、`stop`。其余四项仅核对旧绑定兼容入口，收件人必须是旧 Main，不能给外部操作者或新 Main。新模式移除旧等待分支及其错误引导。`newMain`、预算选择和首次启动只给有外部管理权的调用者。新模式首次启动前须确认已存名单与 Capacity。启动、恢复、换任都不授予增权资格，缺项用[项目授权回执](../roster.md#c-仅在发生时发送)。历史恢复与换任见[当前行为](../../architecture/projects.md#何时换-main)。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 父题有子项目，T03 或 T04 的 pause 追加 | This also requests a pause for child Goals. |
| 父题有子项目，T03 或 T04 的 stop 或获准的 complete 追加 | This also requests a stop for child Goals. |
| Main 的 stop 或 complete 确实联动咨询时追加 | This also requests a stop for open consultations on this project. |
| 新模式替换 start | Start the first Goal of a ready project only with explicit permission to start and a confirmed roster and Capacity. Starting a Goal grants no researcher access. |
| 仅兼容旧 Main 时替换 resume | Resume eligible scheduling for the current Goal with its remaining allowance. |
| 仅兼容旧 Main 时替换 Description | Act on the existing Goal for your assigned project. Review and completion records belong to the current Main. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_goal` | `start` | `projectId`、`authorized` | Start the first Goal of a ready project that has no Goal yet. This requires explicit authorization. |
| `math_goal` | `resume` | `projectId` | Resume the existing Goal with its current Main unless a replacement was explicitly requested. |
| `math_goal` | `status` | `projectId` | Read scheduling, outstanding reviews, delivery, stop and recovery evidence. |
| `math_goal` | `pause` | `projectId` | Suspend automatic scheduling without stopping Worker runs. |
| `math_goal` | `stop` | `projectId` | Stop scheduled work and request a stop for all project Workers. |
| `math_goal` | `acknowledge` | 旧 `Main`，`projectId`、`goalId`、`generation`、到期点 | Confirm only the exact due reviews you completed. |
| `math_goal` | `wait` | 仅旧 `Main`，`projectId`、`goalId`、`generation` | Enter the legacy waiting state after completing all outstanding reviews. |
| `math_goal` | `continue_work` | 仅旧 `Main`，`projectId`、`goalId`、`generation` | Leave legacy waiting while the Goal is active and its continuation budget allows it. |
| `math_goal` | `complete` | 旧 `Main`，`projectId`、`goalId`、`generation`、`factIds` | Record the solution and its supporting results, ending scheduling and requesting Worker stops. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_goal` | `action` | 字符串 | 是 | Choose the scheduling operation. |
| `math_goal` | `projectId` | 字符串 | 是 | Full project ID, including the project- prefix. |
| `math_goal` | `goalId` | 字符串 | 否 | Exact Goal ID for a bound Main’s review or completion operation. |
| `math_goal` | `generation` | 整数 | 否 | Positive generation that belongs to the action being confirmed. |
| `math_goal` | `authorized` | 布尔 | 否 | For start, use true only with explicit permission to start the project’s Goal. |
| `math_goal` | `maxAutomaticContinues` | 整数 | 否 | Limit on automatic continuation reservations. Zero means unlimited. Scheduled reviews are separate. |
| `math_goal` | `newMain` | 布尔 | 否 | For an explicitly requested change of Main on the original project, set true on resume. Omit to retain the current Main. |
| `math_goal` | `restartAuthorization` | 对象 | 否 | Optional restart permission for this Goal at first start. |
| `math_goal` | `restartAuthorization.resume` | 字符串 | 是 | Use none to grant no restart permission or preserve-budget to permit eligible recovery without replenishing the budget. |
| `math_goal` | `force` | 布尔 | 否 | For stop, request immediate Worker termination. Cleanup is checked separately. |
| `math_goal` | `controlAt` | 整数 | 否 | Exact due time of the completed control review. |
| `math_goal` | `auditAt` | 整数 | 否 | Exact due time of the completed strategic review. |
| `math_goal` | `factIds` | 字符串数组 | 否 | Give 1–64 distinct verified Fact IDs that together settle the goal. For later extraction as a goal proof, include a verified conclusion matching the full original target. |
| `math_goal` | `narrative` | 字符串 | 否 | Optional mathematical handoff for later writing. Explain how the results fit together and preserve the scope of each conclusion. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_goal` | `start` 成功 | Goal {{goalId}} is {{state}}. Initial delivery {{deliveryState}}. |
| `math_goal` | `start` · 已有 Goal | A Goal already exists. Check its status and resume that Goal if appropriate. |
| `math_goal` | `resume` 成功 | Goal {{goalId}} resumed at generation {{generation}}. Main delivery {{deliveryState}}. |
| `math_goal` | `resume` · 交接已提交 | The new Main is already committed. Once blockers clear, resume without requesting another replacement. |
| `math_goal` | `status` 成功 | Goal state {{state}}. Review and settlement details follow. |
| `math_goal` | `status` · 无调度 | This project has no managed Goal. |
| `math_goal` | `pause` 成功 | Scheduling paused. Work already in progress can continue. |
| `math_goal` | `pause` · 交接中 | A transition is in progress. Check status before issuing another control request. |
| `math_goal` | `stop` 成功 | Scheduling stop recorded. Worker settlement {{workerSettlement}}. |
| `math_goal` | `stop` · 清理不明 | Check workerStopReconciliation for the original runs. Do not infer settlement from the Goal state. |
| `math_goal` | `acknowledge` 成功 | Review points {{acknowledged}} were confirmed. |
| `math_goal` | `acknowledge` · 不匹配 | Read the current due points. No later review can be confirmed by an older receipt. |
| `math_goal` | `wait` 成功 | Waiting for new input on the active Goal. |
| `math_goal` | `wait` · 有欠审 | Complete the outstanding reviews and acknowledge their precise due points before waiting. |
| `math_goal` | `continue_work` 成功 | Waiting cleared for the active Goal. |
| `math_goal` | `continue_work` · 暂停或停机 | The Goal is inactive. A continuation cannot resume it. |
| `math_goal` | `complete` 成功 | Completion recorded for {{goalId}}. Worker settlement {{workerSettlement}}. |
| `math_goal` | `complete` · 证据不符 | The supporting results could not be confirmed. Check their current validity and scope. |
| `math_goal` | 普通外部恢复有计数变化 | Scheduling resumed. Current automatic continuation usage {{reserved}} of {{limit}}. |
| `math_goal` | 换任投递结果不明 | A replacement request is outstanding. Check mainHandoff and mainDelivery before resuming or requesting another change. |
| `math_goal` | 历史恢复未过 | The previous run history is not fully reconciled. Check recoveryReadiness and the original stop targets. |
| `math_goal` | 兼容动作越权 | Only the currently bound Main can record a review or complete this Goal. |
| `math_goal` | 已停止但可见中断 | The review was interrupted. Follow the recovery option in the current delivery record. |

## T04 math_goal_main

新模式移除 `wait`、`continue_work` 及无输入续跑。旧实现有唯一 Main 绑定时，注册层在校验前可补全本项目。没有可靠省参支持的兼容入口才显式传 `projectId`。目标模式由当前绑定取项目，不省略 `goalId`、`generation` 与实际完成的审查时点。新旧分支均不可借 `resume` 补足原预算或更换 Main。

涉及子项目或咨询的实际副作用，按 [T03 条件行](#t03-math_goal) 追加到对应动作一次。级联请求不等于逐个结清。T02 的 Worker 停止不附这些说明。下列 `factIds` 中的版本提示只对后续需要公开提取 `goal_proof` 的情形有用，不额外收紧结题。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 会话权限说明 sessionPermission.description | The bound Main can inspect and update the authorized Goal and request Worker stops. Starting a new Goal and replenishing the continuation budget are outside this permission. The host may request confirmation. |
| 旧模式替换 goalId | The exact Goal ID for acknowledge, wait, continue_work or complete. |
| 旧模式替换 generation | The corresponding positive generation for the specified Goal ID. |
| 旧模式替换 Description | Control your existing Goal, acknowledge completed reviews and manage waiting for the next input. |
| 无自动补全的兼容入口替换 projectId | The full bound project ID. Required except for status. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_goal_main` | `status` | 无 | Read the current generation, review points still due and any scheduling or settlement blockers. |
| `math_goal_main` | `resume` | 当前绑定 | Resume eligible scheduling for this Goal with its existing budget. |
| `math_goal_main` | `acknowledge` | `goalId`、`generation`、至少一个 `controlAt` 或 `auditAt` | Confirm a control review, a strategic review or both after doing the work. Ordinary updates need no acknowledgment. |
| `math_goal_main` | `wait` | 仅旧模式，`goalId`、`generation` | Wait for further input when no review remains due. |
| `math_goal_main` | `continue_work` | 仅旧模式，`goalId`、`generation` | Leave waiting on the active Goal without resetting its budget. |
| `math_goal_main` | `pause` | 当前绑定 | Suspend automatic reviews and event wakeups. Existing Worker runs continue. |
| `math_goal_main` | `stop` | 当前绑定 | Stop the Goal and request a stop for all its Workers. To stop only Worker runs, use math_project_main stop. |
| `math_goal_main` | `complete` | `goalId`、`generation`、`factIds` | Record that verified results cover the whole question. This ends scheduling and requests Worker stops. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_goal_main` | `action` | 字符串 | 是 | Choose the operation for your bound Goal. |
| `math_goal_main` | `projectId` | 字符串 | 否 | The current project is supplied by the binding. |
| `math_goal_main` | `goalId` | 字符串 | 否·可空 | The exact Goal ID for a review acknowledgment or completion. |
| `math_goal_main` | `generation` | 整数 | 否·可空 | The positive generation from the review or current completion context. |
| `math_goal_main` | `controlAt` | 整数 | 否·可空 | Exact due time of the completed control review. |
| `math_goal_main` | `auditAt` | 整数 | 否·可空 | Exact due time of the completed strategic review. |
| `math_goal_main` | `force` | 布尔 | 否·可空 | For stop, request immediate Worker termination. Cleanup is checked separately. |
| `math_goal_main` | `factIds` | 字符串数组 | 否·可空 | Give 1–64 distinct verified Fact IDs that together settle the goal. For later extraction as a goal proof, include a verified conclusion matching the full original target. |
| `math_goal_main` | `narrative` | 字符串 | 否·可空 | Optional mathematical handoff for later writing. Explain how the results fit together and preserve the scope of each conclusion. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_goal_main` | `status` 成功 | Goal {{goalId}} · generation {{generation}} · {{state}}. Outstanding reviews {{due}}. |
| `math_goal_main` | `status` · 无记录 | No managed Goal is available for this project. |
| `math_goal_main` | `resume` 成功 | Goal {{goalId}} resumed. Remaining budget {{budget}}. |
| `math_goal_main` | `resume` · 仍有阻塞 | Scheduling could not resume. Check the outstanding delivery and stop records. |
| `math_goal_main` | `acknowledge` 成功 | Recorded {{acknowledged}}. Still due {{remainingDue}}. |
| `math_goal_main` | `acknowledge` · 时点或代次过期 | The receipt does not match the current obligation. Check status and review any new point before acknowledging it. |
| `math_goal_main` | `wait` 成功 | Waiting on the current Goal. |
| `math_goal_main` | `wait` · 欠审 | Complete and acknowledge the listed reviews before waiting. |
| `math_goal_main` | `continue_work` 成功 | Waiting cleared. The current Goal remains active. |
| `math_goal_main` | `continue_work` · 预算用尽 | The continuation budget is exhausted. The scheduled reviews remain due at their recorded times. |
| `math_goal_main` | `pause` 成功 | Scheduling paused. Current Worker assignments were left in place. |
| `math_goal_main` | `pause` · 原记录过期 | Check the current scheduling state before requesting another transition. |
| `math_goal_main` | `stop` 成功 | The Goal stop was recorded. Check the original Worker targets for settlement. |
| `math_goal_main` | `stop` · 结清不明 | Worker settlement is unconfirmed. Inspect the stop record for this generation. |
| `math_goal_main` | `complete` 成功 | Goal completion recorded. Worker settlement {{workerSettlement}}. |
| `math_goal_main` | `complete` · 基座失效 | The proposed solution relies on unavailable or invalid evidence. Recheck the relevant dependencies. |
| `math_goal_main` | 确认漏填时点 | Supply controlAt or auditAt for the review you completed. Include both only if you completed both. |
| `math_goal_main` | 已换任 | This session is no longer the current Main. No action was taken on the new binding. |
| `math_goal_main` | 完成后叙述未保存 | The completion was recorded. Saving the narrative was not confirmed. |
| `math_goal_main` | 调度已终止 | This Goal has ended. A review receipt cannot restart it. |

## T05 math_assign

普通新模式整项退役，改用 T02 的 `spawn` 或 `steer`。限时规划只给 `task`，成功即结束规划轮，不能在限时总结中派工。旧项目已派未启任务不能因切换合同自动开始。旧多槽缺 `workerId` 应拒绝，不把任务发给默认人选。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 限时替换 Description | Issue the single Worker assignment for this bounded run. |

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_assign` | `task` | 字符串 | 是 | Give the mathematical objective, assumptions, relevant context and expected result. |
| `math_assign` | `workerId` | 字符串 | 否·可空 | An enabled legacy slot. Required when the project has multiple slots. |
| `math_assign` | `model` | 对象 | 否·可空 | The model selected for this pending assignment, if overriding the saved choice. |
| `math_assign` | `model.provider` | 字符串 | 是 | The provider of the chosen model. |
| `math_assign` | `model.id` | 字符串 | 是 | The exact model identifier in that provider’s catalog. |
| `math_assign` | `thinkingLevel` | 字符串 | 否·可空 | Optional reasoning level for this pending legacy assignment. |
| `math_assign` | `displayTitle` | 字符串 | 否·可空 | A public title of up to 24 characters. Use letters, numbers, combining marks, spaces or hyphens. Private text, formulas and links do not belong here. Unsuitable labels use the generic title. |
| `math_assign` | `subgoalId` | 字符串 | 否·可空 | An active subgoal for this assignment. Omission or null leaves it unbound. Several slots may share an objective. |
| `math_assign` | `idempotencyKey` | 字符串 | 否·可空 | The unique key for this assignment request. Reuse only to recover the same request with unchanged inputs. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_assign` | 旧版保存 | Assignment saved for {{workerId}}. It has not started. Use the available start action for this slot when ready. |
| `math_assign` | 限时规划保存 | The assignment was recorded for this run. End the planning turn now. |
| `math_assign` | 旧版漏填 | Specify the intended enabled slot for this assignment. |
| `math_assign` | 子目标失效 | The selected subgoal is no longer active. Check its state or leave the assignment unbound. |
| `math_assign` | 限时第二份不同任务 | This run already has a planning assignment. Do not issue a replacement. |
| `math_assign` | 旧版保存不明 | The assignment could not be confirmed. Check the saved work before attempting a start. |
| `math_assign` | 限时保存不明 | Assignment recording is unconfirmed. Report the interruption without issuing another task. |
