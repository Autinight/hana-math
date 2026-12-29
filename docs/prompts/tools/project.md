# T01–T02 · 项目、研究库与报告

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T01](#t01-math_project) | `math_project` | 外部助手、Director | Set up or manage a persistent research project, inspect its results or request a progress report. Use math_goal for scheduling. |
| [T02](#t02-math_library) | `math_library` | 外部助手、Director | Find research projects and reusable Proof Artifacts in the research library. Read an original question or a saved proof alongside the Director’s account. The Director can edit the library entry. |

## T01 math_project

创建、恢复初始化与自动启动均按[项目授权](../roster.md)核对。普通助手的创建权不含扩员权。授权缺项或无权增员时，选用 T58 对应的 C 行，不泄露池内其他成员。

外部助手须传明确项目。`recheck` 和 `reconcile_runs` 还会核对原运行和恢复资格。`summary` 交付见[报告作者](../auxiliary.md)。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 授权名单续读 | On read, pass nextCursor for the same project. Leave it unused on authorize. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_project` | `operator_read` | 无 | Read saved preferences for future projects. |
| `math_project` | `operator_save` | `answers` | Save operator-approved preferences to share with future projects. |
| `math_project` | `ipc_usage` | `projectId` | Inspect remaining capacity for the App’s research exchanges across projects. This does not clean up files. |
| `math_project` | `set_research_mode` | `projectId`、`researchMode` | Change the strategy Main should use when assessing routes. |
| `math_project` | `attach_reference` | `projectId`、`referenceProjects` | Mount other projects for read-only consultation. |
| `math_project` | `detach_reference` | `projectId`、`referenceProjectIds` | Remove selected reference mounts while leaving their source projects intact. |
| `math_project` | `create` | `problem`，默认启动须同时给 `researchers` 和 `capacity` | Create a workspace for the original problem. Supply researchers and capacity together through the Director. To defer both staffing and startup, set startGoal to false. |
| `math_project` | `resume_setup` | `projectId` | Continue eligible setup that stopped before the first Main request, using the original task and workspace. |
| `math_project` | `list` | 无 | Find accessible projects by ID, title, state or problem text. |
| `math_project` | `status` | `projectId` | Read project readiness, current Main assignment and Worker progress. |
| `math_project` | `stop` | `projectId`，可选单人 | Request a stop for one Worker or, if no Worker is specified, all Workers in this project. Goal scheduling is unchanged. |
| `math_project` | `result` | `projectId`，可选 `factId` | Read Fact previews at one observation or stage the complete proof of a selected Fact. |
| `math_project` | `graph` | `projectId` | Stage an HTML preview of the Fact graph at one observation. |
| `math_project` | `dashboard_snapshot` | `projectId` | Stage a fixed .hanamathgraph snapshot for the dashboard previewer. |
| `math_project` | `dashboard_overview` | `projectId` | Inspect the project overview without exporting a file or changing tracking. |
| `math_project` | `dashboard_follow` | `projectId` | Keep this project in local dashboard tracking across restarts. |
| `math_project` | `dashboard_unfollow` | `projectId` | Remove persistent dashboard tracking for this project. Research continues independently. |
| `math_project` | `doctor` | `projectId` | Inspect project, scheduling, run and storage diagnostics without repairing them. |
| `math_project` | `recheck` | `projectId`、`researcher`、`runId` | Attempt an explicitly authorized repair of a known run. This can cancel schedules, abort sessions or mark tasks failed. |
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
| `math_project` | `problem` | 字符串 | 否 | The original question with all conditions, exceptions and requested conclusions. |
| `math_project` | `title` | 字符串 | 否 | A short project title. Defaults to a title derived from the problem. |
| `math_project` | `operatorProfile` | 字符串 | 否 | Project-specific working preferences. Omit to snapshot the saved operator preferences. This text cannot grant permissions. |
| `math_project` | `researchMode` | 字符串 | 否 | Use default to pursue distinct routes or focused to concentrate on the leading one. Defaults to default on creation. |
| `math_project` | `startGoal` | 布尔 | 否 | On creation, start scheduling when ready unless false. A deferred Goal needs a separate authorized start. |
| `math_project` | `referenceProjects` | 对象数组 | 否 | One to eight read-only mounts for create or attach_reference. The project can have at most eight. |
| `math_project` | `referenceProjects[].projectId` | 字符串 | 是 | Full ID of the project to consult. |
| `math_project` | `referenceProjects[].label` | 字符串 | 否 | A recognizable name for selecting the mount. |
| `math_project` | `referenceProjects[].note` | 字符串 | 否 | Explain which material may be useful and any limitations. |
| `math_project` | `referenceProjectIds` | 字符串数组 | 否 | Full project IDs to remove from the mounted references. |
| `math_project` | `projectId` | 字符串 | 否 | Full ID of the project to inspect or change. An external caller supplies it for every project-specific action after creation. |
| `math_project` | `researcher` | 字符串 | 否 | The authorized Roman name for this operation. For recheck, it must match the original run. For stop, leave it unused only to target all project Workers. |
| `math_project` | `runId` | 字符串 | 否 | The original run under repair or the run containing the reviewed submission. |
| `math_project` | `runIds` | 字符串数组 | 否 | One to 64 distinct original run IDs for reconciliation. Omit to consider all recorded project runs. |
| `math_project` | `submissionId` | 字符串 | 否 | The submission within runId whose review reads you want to inspect. |
| `math_project` | `force` | 布尔 | 否 | For stop, request immediate termination. |
| `math_project` | `factId` | 字符串 | 否 | For result, request one complete Fact by its full 16-character lowercase hexadecimal ID. Leave paging fields unused. |
| `math_project` | `cursor` | 字符串 | 否 | Continue the same list, status, doctor or result observation with the returned nextCursor. Leave unused for one Fact. |
| `math_project` | `limit` | 整数 | 否 | Maximum list or result entries per page, from 1 to 64. Result previews default to 64. Without pagination, list selects all matching rows. |
| `math_project` | `query` | 字符串 | 否 | Case-insensitive text to match in the project directory. |
| `math_project` | `fields` | 字符串数组 | 否 | Top-level fields to return per directory row. Leave unused for the full row. |
| `math_project` | `paperId` | 字符串 | 否 | Name of the saved result selection for finalize. Defaults to main. |
| `math_project` | `factIds` | 字符串数组 | 否 | For finalize, save or replace the named selection with 1–64 distinct verified Fact IDs. Omit for suggestions only. |
| `math_project` | `language` | 字符串 | 否 | Narrative language of the progress report, spelled with English letters, spaces or hyphens. Defaults to English. |
| `math_project` | `reportId` | 字符串 | 否 | Copy the full ID, including the report- prefix and UUID, from an authorized receipt for this project. A task ID cannot substitute for it. |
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
| `math_project` | `set_research_mode` 成功 | Saved mode {{researchMode}}. Main’s response is still unconfirmed. |
| `math_project` | `set_research_mode` · 不可写旧代 | This workspace has been superseded. Select the active project to change research strategy. |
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
| `math_project` | `summary` · `PROJECT_SUMMARY_BUSY`，无获准可见的阻塞报告编号 | No new report was accepted because another report is active. Check the original receipt for its reportId before acting. |
| `math_project` | 项目记录或人员身份无法确认 | The project record or its Worker identities could not be confirmed. Check the original project before resuming. |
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

## T02 math_library

项目与成果分别归档。按成果 ID 读取时，项目 ID 指向来源。编辑只影响研究库中的展示文字。研究档案由 [Director 的整理指引](../skills-app.md#research-library)说明。

### B1 动作与取值

| 所属工具 | 动作 | 输入 | 动作说明（英文） |
|---|---|---|---|
| `math_library` | `list` | 搜索 | Search projects and the selected proof from each artifact family. |
| `math_library` | `read` | 项目或成果 | Read a project and its dossier, or supply artifactId for the saved root statements, proofs and current validity. |
| `math_library` | `update` | Director | Replace the supplied display fields. Supply at least one. An empty string clears an override. Only the Director can edit. |

### B2 字段

| 所属工具 | 字段 | 类型 | 必填 | 字段说明（英文） |
|---|---|---|---|---|
| `math_library` | `action` | 字符串 | 是 | Choose a library operation. |
| `math_library` | `query` | 字符串 | 否 | Search by topic, title, text or ID. |
| `math_library` | `archived` | 布尔 | 否 | Set true only when explicitly consulting the archive. It selects archived entries only. |
| `math_library` | `projectId` | 字符串 | 依动作 | Full project ID. For a proof use its source project ID even if that project is archived. |
| `math_library` | `artifactId` | 字符串 | 否 | Full Proof Artifact ID from the library. Omit it to address the project itself. |
| `math_library` | `title` | 字符串 | 否 | Display title for this entry. |
| `math_library` | `description` | 字符串 | 否 | The problem or result as readers should see it. The original question and proof remain available. |
| `math_library` | `dossier` | 字符串 | 否 | The Director’s account of the research, for project entries only. |
| `math_library` | `cursor` | 字符串 | 否 | Pass nextCursor to continue reading the same selection. |
