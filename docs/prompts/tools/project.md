# T01 · 项目、报告与运行管理

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T01](#t01-math_project) | `math_project` | 外部助手、Director，旧 Main 仅兼容子集 | Set up or manage a persistent research project, inspect its results or request a progress report. Use math_goal for scheduling. |

## T01 math_project

主入口按外部管理者写。`start`、`worker_models` 只属于经核实的旧 Main 兼容路由，**外部助手、Director、普通新 Main 均不显示这两项**。旧项目管理者在 `math_legacy_workers` 使用 `configure_workers`、指定槽位的 `stop` 与 `recheck`，全停使用 `math_project.stop`。旧 Main 在 `math_project_main` 保留实际已授权子集，绝不随兼容路由获得建项、偏好、修复或结题目标写入。新池不显示配置槽位、`workerLabels`、`enabledWorkerIds`、`model` 或 `thinkingLevel`。`answers.workerRoster` 只用于管理旧偏好。给新项目组队时去掉该键，禁止从旧偏好补授权。新模式的创建、恢复初始化与自动启动均按[人员交接](../roster.md)核对，普通助手的创建权不含扩员权。下表旧槽位动作、参数、默认值和示例仅用于旧模式。授权缺项或无权增员时，选用人员交接中对应的 C 行，不泄露池内其他成员。

旧 Main 在注册层取得唯一可信绑定时可从会话补本项目，需另作身份和动作授权。外部助手须传明确项目。`list` 发布范围比内部校验更窄，文案按可公开调用的 1–64。旧 `start` 的时限同理。`recheck` 和 `reconcile_runs` 的服务还会核对原运行和恢复资格，不能由服务内部恢复分支推导新 Main 获得该工具。`summary` 交付见[报告作者](../auxiliary.md)。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 旧项目槽位管理入口说明 | Manage numbered Worker slots for an existing legacy project. |
| 旧项目槽位管理 action | Choose a legacy slot operation. |
| 旧项目槽位管理 workerId | Specify the original slot for recheck or the single slot to stop. |
| 旧项目槽位管理 stop | Request a stop for the specified legacy slot. To stop every Worker in the project, use math_project stop without a researcher. |
| 旧 Main 兼容路由替换 action | Choose a project operation available to the current Main. |
| 旧 Main 兼容路由替换 workerId | The slot to start or stop. Specify it for a start with multiple slots. Omission on stop targets every project Worker. |
| 旧 Main 兼容路由替换 limit，实际开放模型选项和结果时 | Page size from 1 to 64. Defaults to 32 model choices or 64 result previews. |
| 旧 Main 确需 T01 兼容入口时替换 Description | Inspect the bound project or manage its existing Worker assignments through the available project actions. |
| 唯一旧 Main 绑定时替换 projectId | The project is fixed by this session. |
| 新模式替换 create | Create a workspace for the original problem. Creation grants no researcher access. By default the Goal starts after setup and confirmation of the saved roster and Capacity. |
| 新池外部管理 stop 与 recheck 的人员字段，替换 workerId | The authorized Roman name for this operation. For recheck, it must match the original run. For stop, leave it unused only to target all project Workers. |
| 授权名单续读 | On read, pass nextCursor for the same project. Leave it unused on authorize. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_project` | `operator_read` | 无 | Read saved preferences for future projects. |
| `math_project` | `operator_save` | `answers` | Save only preferences the operator agreed to share across authorized local conversations and with Main and Workers on future projects. Exclude credentials and transcripts. |
| `math_project` | `ipc_usage` | `projectId` | Inspect remaining capacity for the App’s research exchanges across projects. This does not clean up files. |
| `math_project` | `set_max_rounds` | `projectId`、`maxRounds` | Set the round limit for subsequent Worker starts. |
| `math_project` | `set_research_mode` | `projectId`、`researchMode` | Change the strategy Main should use when assessing routes. |
| `math_project` | `configure_workers` | 旧项目，`projectId`、至少一项改动 | Expand the slot list, change labels or select which existing slots may take new work. Running assignments continue. |
| `math_project` | `attach_reference` | `projectId`、`referenceProjects` | Mount other projects for read-only consultation. |
| `math_project` | `detach_reference` | `projectId`、`referenceProjectIds` | Remove selected reference mounts while leaving their source projects intact. |
| `math_project` | `create` | `problem`，新模式启动另需已存授权 | Create a workspace for the original problem. By default its Goal starts after setup and authorization. |
| `math_project` | `resume_setup` | `projectId` | Continue eligible setup that stopped before the first Main request, using the original task and workspace. |
| `math_project` | `list` | 无 | Find accessible projects by ID, title, state or problem text. |
| `math_project` | `status` | `projectId` | Read project readiness, current Main assignment and Worker progress. |
| `math_project` | `start` | 旧 `Main`，`projectId`、多槽需 `workerId` | Launch the confirmed assignment on an enabled idle slot. |
| `math_project` | `stop` | `projectId`，可选单人 | Request a stop for one Worker or, if no Worker is specified, all Workers in this project. Goal scheduling is unchanged. |
| `math_project` | `result` | `projectId`，可选 `factId` | Read Fact previews at one observation or stage the complete proof of a selected Fact. |
| `math_project` | `graph` | `projectId` | Stage an HTML preview of the Fact graph at one observation. |
| `math_project` | `dashboard_snapshot` | `projectId` | Stage a fixed .hanamathgraph snapshot for the dashboard previewer. |
| `math_project` | `dashboard_overview` | `projectId` | Inspect the project overview without exporting a file or changing tracking. |
| `math_project` | `dashboard_follow` | `projectId` | Keep this project in local dashboard tracking across restarts. |
| `math_project` | `dashboard_unfollow` | `projectId` | Remove persistent dashboard tracking for this project. Research continues independently. |
| `math_project` | `worker_models` | 旧 `Main`，`projectId` | Inspect available model choices for a legacy Worker launch. |
| `math_project` | `doctor` | `projectId` | Inspect project, scheduling, run and storage diagnostics without repairing them. |
| `math_project` | `recheck` | `projectId`、`workerId`、`runId` | Attempt an explicitly authorized repair of a known run. This can cancel schedules, abort sessions or mark tasks failed. |
| `math_project` | `reconcile_runs` | `projectId`、`mode` | Inspect unsettled runs or apply an authorized recovery to the selected records. |
| `math_project` | `verification_reads` | `projectId`、`runId`、`submissionId` | Inspect the recorded reading evidence for one review. A read trace cannot establish mathematical correctness. |
| `math_project` | `finalize` | `projectId`，可选 `factIds` | Suggest terminal results or save a named selection of verified Facts. Saving a selection does not close a Goal or create a manuscript. |
| `math_project` | `summary` | `projectId` | Commission a mathematical progress report from the original problem and available results. |
| `math_project` | `summary_status` | `projectId`、`reportId` | Read the report phase, saved state, task settlement and delivery evidence. |
| `math_project` | `summary_result` | `projectId`、`reportId` | Stage the saved Markdown report and, when available, its HTML rendering for this session. |
| `math_project` | `summary_stop` | `projectId`、`reportId`，须获准停止或清理该报告 | Request a stop or reconcile pending cleanup only with the user’s authorization for this report. This can interrupt unfinished work. |
| `math_project` | `mode` = `inspect` | `mode` | Read blockers and missing evidence without changing the selected runs. |
| `math_project` | `mode` = `apply` | `mode`，明确授权 | Repair eligible records only when authorized. This may end sessions, fail tasks or close unfinished submissions without registration. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_project` | `action` | 字符串 | 是 | Choose a project, report or diagnostic operation. |
| `math_project` | `answers` | 对象 | 否 | At least one saved preference to change. Omitted answers stay unchanged. Set an individual answer to null to remove it. |
| `math_project` | `answers.name` | 字符串 | 否·可空 | How the operator wishes to be addressed. |
| `math_project` | `answers.language` | 字符串 | 否·可空 | Preferred language for correspondence. |
| `math_project` | `answers.timezone` | 字符串 | 否·可空 | Time zone for interpreting the operator’s scheduling references. |
| `math_project` | `answers.notifications` | 字符串 | 否·可空 | How the operator would like to hear about progress. |
| `math_project` | `answers.spendWarningUsd` | 数值 | 否·可空 | Spending alert threshold in US dollars. This is advisory. |
| `math_project` | `answers.workerRoster` | 字符串 | 否·可空 | A staffing preference for legacy projects. It cannot grant access. |
| `math_project` | `problem` | 字符串 | 否 | The original question with all conditions, exceptions and requested conclusions. |
| `math_project` | `title` | 字符串 | 否 | A short project title. Defaults to a title derived from the problem. |
| `math_project` | `operatorProfile` | 字符串 | 否 | Project-specific working preferences. Omit to snapshot the saved operator preferences. This text cannot grant permissions. |
| `math_project` | `workerPolicy` | 对象 | 否 | Settings for future mathematical rounds. Omitted settings use their project defaults. |
| `math_project` | `workerPolicy.maxRounds` | 整数 | 否 | Rounds per Worker run. Zero, the default, means unlimited. |
| `math_project` | `workerPolicy.roundTimeoutSeconds` | 整数 | 否 | Time allowed per round in seconds. Defaults to 14400. |
| `math_project` | `workerPolicy.roundDelaySeconds` | 数值 | 否 | Delay in seconds between rounds. Defaults to 5. |
| `math_project` | `workerPolicy.maxConsecutiveFailures` | 整数 | 否 | Consecutive failures before the run stops. Defaults to 5. Zero disables this cutoff. |
| `math_project` | `maxRounds` | 整数 | 否 | For set_max_rounds, set the future per-run limit. Zero means unlimited. |
| `math_project` | `workers` | 整数 | 否 | Legacy slot count, 1–7. A new legacy project defaults to one slot or the length of the supplied label array. An existing count can only increase. |
| `math_project` | `workerLabels` | 对象 / 字符串或空值的数组 | 否·可空 | Legacy labels by slot key or in slot order. A null or empty label clears that slot’s label. |
| `math_project` | `workerLabels.worker-1` | 字符串 | 否·可空 | Label for the first slot. |
| `math_project` | `workerLabels.worker-2` | 字符串 | 否·可空 | Label for the second slot. |
| `math_project` | `workerLabels.worker-3` | 字符串 | 否·可空 | Label for the third slot. |
| `math_project` | `workerLabels.worker-4` | 字符串 | 否·可空 | Label for the fourth slot. |
| `math_project` | `workerLabels.worker-5` | 字符串 | 否·可空 | Label for the fifth slot. |
| `math_project` | `workerLabels.worker-6` | 字符串 | 否·可空 | Label for the sixth slot. |
| `math_project` | `workerLabels.worker-7` | 字符串 | 否·可空 | Label for the seventh slot. |
| `math_project` | `enabledWorkerIds` | 字符串数组 | 否·可空 | Replace the eligible legacy slots with these distinct IDs. An empty list suspends new starts. Omission preserves existing choices and enables added slots. |
| `math_project` | `researchMode` | 字符串 | 否 | Use default to pursue distinct routes or focused to concentrate on the leading one. Defaults to default on creation. |
| `math_project` | `startGoal` | 布尔 | 否 | On creation, start scheduling when ready unless false. A deferred Goal needs a separate authorized start. |
| `math_project` | `referenceProjects` | 对象数组 | 否 | One to eight read-only mounts for create or attach_reference. The project can have at most eight. |
| `math_project` | `referenceProjects[].projectId` | 字符串 | 是 | Full ID of the project to consult. |
| `math_project` | `referenceProjects[].label` | 字符串 | 否 | A recognizable name for selecting the mount. |
| `math_project` | `referenceProjects[].note` | 字符串 | 否 | Explain which material may be useful and any limitations. |
| `math_project` | `referenceProjectIds` | 字符串数组 | 否 | Full project IDs to remove from the mounted references. |
| `math_project` | `model` | 对象 | 否 | Override the selection for a single legacy start. |
| `math_project` | `model.provider` | 字符串 | 是 | The provider of the chosen model. |
| `math_project` | `model.id` | 字符串 | 是 | The exact model identifier in that provider’s catalog. |
| `math_project` | `thinkingLevel` | 字符串 | 否 | A supported reasoning level for this legacy start only. |
| `math_project` | `projectId` | 字符串 | 否 | Full ID of the project to inspect or change. An external caller supplies it for every project-specific action after creation. |
| `math_project` | `workerId` | 字符串 | 否 | Identify the original slot for recheck or a particular slot for stop. On stop, omitting it selects all project Workers. |
| `math_project` | `runId` | 字符串 | 否 | The original run under repair or the run containing the reviewed submission. |
| `math_project` | `runIds` | 字符串数组 | 否 | One to 64 distinct original run IDs for reconciliation. Omit to consider all recorded project runs. |
| `math_project` | `submissionId` | 字符串 | 否 | The submission within runId whose review reads you want to inspect. |
| `math_project` | `timeoutSeconds` | 整数 | 否 | Optional total limit of 60–900 seconds on a legacy start. Without a round policy the default is 900. With a round policy omission leaves the total uncapped. |
| `math_project` | `force` | 布尔 | 否 | For stop, request immediate termination. Otherwise a run with a round policy stops at a round boundary. |
| `math_project` | `factId` | 字符串 | 否 | For result, request one complete Fact by its full 16-character lowercase hexadecimal ID. Leave paging fields unused. |
| `math_project` | `cursor` | 字符串 | 否 | Continue the same list, status, doctor or result observation with the returned nextCursor. Leave unused for one Fact. |
| `math_project` | `limit` | 整数 | 否 | Maximum list or result entries per page, from 1 to 64. Result previews default to 64. Without pagination, list selects all matching rows. |
| `math_project` | `query` | 字符串 | 否 | Case-insensitive text to match in the project directory. |
| `math_project` | `fields` | 字符串数组 | 否 | Top-level fields to return per directory row. Leave unused for the full row. |
| `math_project` | `offset` | 整数 | 否 | Number of legacy model choices to skip. Defaults to zero. |
| `math_project` | `paperId` | 字符串 | 否 | Name of the saved result selection for finalize. Defaults to main. |
| `math_project` | `factIds` | 字符串数组 | 否 | For finalize, save or replace the named selection with 1–64 distinct verified Fact IDs. Omit for suggestions only. |
| `math_project` | `language` | 字符串 | 否 | Narrative language of the progress report, spelled with English letters, spaces or hyphens. Defaults to English. |
| `math_project` | `reportId` | 字符串 | 否 | Copy the full ID, including the report- prefix and UUID, from an authorized receipt for this project. A task ID cannot substitute for it. |
| `math_project` | `idempotencyKey` | 字符串 | 否 | A request key for one legacy start. Reuse only for the same intended operation with unchanged inputs. |
| `math_project` | `mode` | 字符串 | 否 | Choose whether to inspect the selected runs or apply a repair. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_project` | `operator_read` 成功 | Saved operator preferences follow. |
| `math_project` | `operator_read` · 无偏好 | There are no saved operator preferences. |
| `math_project` | `operator_save` 成功 | Saved the selected preferences. Existing project snapshots are unchanged. |
| `math_project` | `operator_save` · 空补丁 | Provide at least one preference to set or clear. |
| `math_project` | `ipc_usage` 成功 | Application-wide exchange usage was measured at {{observedAt}}. |
| `math_project` | `ipc_usage` · 未能量测 | Exchange capacity could not be measured. No cleanup was performed. |
| `math_project` | `set_max_rounds` 成功 | Future starts use {{roundLimit}}. Existing runs retain their own limits. |
| `math_project` | `set_max_rounds` · 旧策略固定 | This project uses a fixed legacy round policy. Its limit was not changed. |
| `math_project` | `set_research_mode` 成功 | Saved mode {{researchMode}}. Main’s response is still unconfirmed. |
| `math_project` | `set_research_mode` · 不可写旧代 | This workspace has been superseded. Select the active project to change research strategy. |
| `math_project` | `configure_workers` 成功 | Updated the slot configuration. Eligible slots {{enabledSlots}}. |
| `math_project` | `configure_workers` · 试图缩减 | Slots cannot be removed. Disable new work on the selected slots instead. |
| `math_project` | `attach_reference` 成功 | References saved for {{projectId}}. {{mountState}} |
| `math_project` | `attach_reference` · 挂载不合法 | Choose accessible projects other than the current project, within the mount limit. |
| `math_project` | `detach_reference` 成功 | Removed the indicated mounts. Existing reading positions no longer grant access. |
| `math_project` | `detach_reference` · 状态不明 | Check the current reference list before changing it again. |
| `math_project` | `create` 成功 | Setup queued for {{projectId}}. Check status for readiness and Goal startup. |
| `math_project` | `create` · 请求结果不明 | Creation is unconfirmed. Look for the original project and setup task before creating another. |
| `math_project` | `resume_setup` 成功 | Setup recovery for {{projectId}} reached {{state}}. The original task record remains intact. |
| `math_project` | `resume_setup` · 原现场不符 | The original setup cannot be safely continued. Inspect the existing Main and setup record. |
| `math_project` | `list` 成功 | Matching projects follow. {{continuation}} |
| `math_project` | `list` · 无命中 | No accessible projects matched this selection. |
| `math_project` | `status` 成功 | Project {{projectId}} is {{state}}. Current work follows. |
| `math_project` | `status` · 历史未核完 | Some run history is still unconfirmed. Check the affected runs before assuming they are idle. |
| `math_project` | `start` 成功 | Start recorded for {{workerId}}. Run {{runId}} is {{state}}. |
| `math_project` | `start` · 无委托 | No confirmed assignment is available for this slot. Save the intended task before starting it. |
| `math_project` | `stop` 成功 | Worker stop requested for {{targets}}. Check each run for settlement. |
| `math_project` | `stop` · 结果不明 | The stop outcome is unconfirmed. Check the original targets before issuing another request. |
| `math_project` | `result` 成功 | Result previews for {{asOf}} follow. {{continuation}} |
| `math_project` | `result` · 观察已变 | The result index changed. Restart the list without a cursor. |
| `math_project` | `graph` 成功 | HTML graph preview staged as {{fileId}} for {{asOf}}. |
| `math_project` | `graph` · 附件不明 | The graph attachment is unconfirmed. Check the session before requesting another export. |
| `math_project` | `dashboard_snapshot` 成功 | Snapshot {{fileId}} was staged for observation {{asOf}}. |
| `math_project` | `dashboard_snapshot` · 无有效回执 | The snapshot could not be confirmed in this session. |
| `math_project` | `dashboard_overview` 成功 | Project overview for {{projectId}} follows. |
| `math_project` | `dashboard_overview` · 不可用 | A current overview is unavailable. Check the project status. |
| `math_project` | `dashboard_follow` 成功 | Dashboard tracking enabled for {{projectId}}. Research state is unchanged. |
| `math_project` | `dashboard_follow` · 保存不明 | The saved tracking choice could not be confirmed. Check the local dashboard. |
| `math_project` | `dashboard_unfollow` 成功 | Dashboard tracking removed for {{projectId}}. |
| `math_project` | `dashboard_unfollow` · 未确认 | Removal is unconfirmed. Check the saved tracking choice. |
| `math_project` | `worker_models` 成功 | Available choices for this project follow. {{continuation}} |
| `math_project` | `worker_models` · 目录不可用 | The model choices could not be confirmed. Do not infer availability from an older list. |
| `math_project` | `doctor` 成功 | Diagnostics for {{projectId}} follow. No repair was attempted. |
| `math_project` | `doctor` · 历史缺失 | The diagnostic is incomplete. Missing evidence is listed where available. |
| `math_project` | `recheck` 成功 | Recovery attempt for {{runId}} returned {{state}}. Check remaining blockers. |
| `math_project` | `recheck` · 归属不符 | The run could not be matched to that Worker. Check the original target before any repair. |
| `math_project` | `reconcile_runs` 成功 | Mode {{mode}}. Per-run findings follow. All settled — {{allSettled}}. |
| `math_project` | `reconcile_runs` · 部分未结清 | Some runs remain unsettled. Review blockers and missing evidence for each original run. |
| `math_project` | `verification_reads` 成功 | Evidence for submission {{submissionId}} follows. {{evidenceState}} |
| `math_project` | `verification_reads` · 缺读证 | The recorded evidence is incomplete. It does not establish what the reviewer read. |
| `math_project` | `finalize` 成功 | Recorded {{factIds}} under target {{paperId}}. |
| `math_project` | `finalize` · 无依据 | The requested selection could not be verified. Check the current Facts. |
| `math_project` | `summary` 成功 | Report {{reportId}} requested. Use summary_status to follow it. |
| `math_project` | `summary` · `PROJECT_SUMMARY_BUSY`，有获准可见的阻塞报告编号 | No new report was accepted. Check the existing report {{reportId}} with summary_status before requesting another. |
| `math_project` | `summary` · `PROJECT_SUMMARY_BUSY`，无获准可见的阻塞报告编号 | No new report was accepted. No report ID is available for an authorized status check. Check the original receipt. Do not guess an ID, stop a task or resubmit. |
| `math_project` | 项目记录或旧身份无法确认 | The project record or its Worker identities could not be confirmed. Check the original project before resuming. No slot was remapped. |
| `math_project` | `summary_status` 成功，含原报告失败、中止或中断 | Report {{reportId}} has recorded state {{state}}. Task settlement: {{taskSettlement}}. Delivery: {{delivery}}. |
| `math_project` | `summary_status` · 无可读记录 | The report status could not be read. Check the report ID and project together. The report outcome is unknown. |
| `math_project` | 历史报告 `recoveryPending: true` | Recovery is pending for this historical report. Use summary_stop only if authorized to stop unfinished work and reconcile this report. Recheck its status before requesting a replacement. |
| `math_project` | 报告记录 `error` 为 `PROJECT_SUMMARY_GRAPH_CHANGED` | The graph changed before a consistent evidence bundle could be assembled. No report was published from this attempt. |
| `math_project` | 报告记录 `snapshotAdvancedDuringWriting: true` | The graph advanced during writing. The included Facts and dependencies still matched at the publication check. The report covers the original snapshot {{asOf}}, not later additions. |
| `math_project` | 报告记录 `error` 为 `PROJECT_SUMMARY_FACT_REVOKED` | An included Fact was missing or its text or dependencies changed. This report was not published. Saved text is not a published result. |
| `math_project` | `summary_result` 成功 | The Markdown report was staged as {{fileId}}. HTML status {{htmlStatus}}. |
| `math_project` | `summary_result` · 交付失败 | The saved report remains available. Check session attachment access and retrieve this report again. |
| `math_project` | `summary_stop` 成功，已记录停止请求 | Stop requested for report {{reportId}}. Check summary_status for cleanup and task settlement. |
| `math_project` | `summary_stop` · 历史报告仍待恢复 | Recovery for report {{reportId}} is still pending. The stop request alone does not confirm cleanup or task settlement. |
| `math_project` | `summary_stop` · 已结束且无需清理 | Report generation already ended. Check its recorded outcome. |
| `math_project` | 首次读取偏好且需说明可见性 | These preferences can be shared across authorized local conversations and with Main and Workers on future projects. Use a project-specific profile for an exception. |
| `math_project` | finalize 未传 factIds | Suggested terminal results follow. No selection was saved. |
| `math_project` | 已排队但初始化未完 | Setup is still in progress. Check status on {{projectId}} before starting its Goal. |
| `math_project` | 已建项但未启 Goal | Project {{projectId}} is ready. Goal scheduling has not started. |
| `math_project` | 新模式已建项、授权未核实且已确认未启动 | Project {{projectId}} exists. Startup is blocked until the authorized roster and Capacity are confirmed. Check the existing project rather than creating another. |
| `math_project` | 自动启动不明 | The workspace exists. Check math_goal status and delivery before requesting any start. |
| `math_project` | 原 Main 已续接，看板未授权 | The original Main was recovered. Dashboard tracking still needs separate authorization. |
| `math_project` | 无人可接单，明确空旧名单 | New assignments and starts are suspended. Existing runs can finish. |
| `math_project` | 跨项目引用仅部分投递 | The mounts were saved. The current Main’s access to the reading tool is unconfirmed. |
| `math_project` | 只观测到预算，不足以回收 | Storage is constrained across the App. Switching projects will not free space. |
| `math_project` | 有运行清理中 | Some runs still require settlement. Check the original run IDs in the stop record. |
| `math_project` | 报告尚不能导出 | Report {{reportId}} is not ready for export. Check summary_status. |
| `math_project` | 报告被隔离 | The report was saved but withheld because the disclosure check flagged its contents. |
| `math_project` | 报告完整性不符 | The report failed its archive integrity check. No attachment was staged. |
| `math_project` | 只有 Markdown | Markdown was staged. The HTML rendering was not staged. {{safeReason}} |
| `math_project` | 已确认有报告文件，任务结算不明 | The report file exists. Task settlement and delivery must still be checked separately. |

**报告接线。** [服务](../../../packages/hana-math/project-report-service.mjs)内部的阻塞编号不保证随公开错误返回。只用获准可见、与原项目和请求匹配的 `reportId`，不以 `PROJECT_SUMMARY_BUSY` 推定有活跃作者或获准停止。`summary_status` 读到匹配记录时，`state` 和 `error` 属于原报告；不要把 `failed`、`stopped` 或 `interrupted` 说成本次查询失败。按[读回条件](../../../packages/hana-math/research-tools.mjs)另判 `readError` 和本次调用故障。

读到状态后，按需追加历史恢复、证据变化的匹配句。`delivery` 只报已知交付状态，缺回执就说未确认。`recoveryPending` 不是停止授权；`summary_stop` 会影响原任务，办理后按返回的 `cleanupPending`、`taskSettlement` 和恢复记录核对，不能仅凭终态断言已清理。`snapshotAdvancedDuringWriting` 本身不证明报告已发布或已交付。
