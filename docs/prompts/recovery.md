# 特定错误路由

[文案目录](README.md) · [共用回执](receipts.md) · [入口与权限](inventory.md#交付给谁) · [输入示例](examples.md)

本页接 [错误分类](../../packages/hana-math/error-catalog.mjs)、[研究工具的专用消息](../../packages/hana-math/research-tools.mjs)、[角色状态](../../packages/hana-math/math-context-tool.mjs)以及论文、设置、视野和宿主适配的已知分支。左栏用于查找，第二栏是接入条件。末栏的英文可直接用，**写有「转」的单元格只引用已有稿，不生成第二条**。逗号分开的错误码共用一句。只有在受权知道原因且有相应证据时才能用具体行。其他情况走共用五类错误，不能把读权限变成写权限。

## 入口、鉴权与参数

| 错误码或分支 | 场合 | 英文回执或引用 |
|---|---|---|
| `MATH_BOOTSTRAP_PENDING`、`MATH_BOOTSTRAP_UNAVAILABLE` | 未就绪、切换中或停机 | 转[启动与通用错误](receipts.md#五类错误)，不能声称已启动业务 |
| `CALLER_UNBOUND`、`ROLE_DENIED`、`PROJECT_OWNER_DENIED`、`PROJECT_MAIN_DENIED`、`PROJECT_WORKER_DENIED` | 无法确认身份或入口权 | 转[权限拒绝](receipts.md#五类错误)。旧槽位已获准时才给旧选择提示 |
| `PAPER_TOOL_FORBIDDEN`、`PAPER_BINDING_UNAUTHORIZED`、`REFINER_TOOL_DENIED`、`REFINER_SESSION_DENIED`、`REFINER_SESSION_INACTIVE` | 错角色、错分支、非活动会话 | 转[权限拒绝](receipts.md#五类错误) |
| `RESEARCH_TOOL_INVALID_INPUT`、`PROJECT_INVALID_INPUT`、`PAPER_INVALID_INPUT`、`PAPER_TOOL_INVALID_INPUT`、`REFINEMENT_INVALID_INPUT`、`PROOF_ARTIFACT_INVALID_INPUT`、`WORKFLOW_INVALID_INPUT`、`HORIZONS_INVALID_INPUT`、`MATH_CONTEXT_INVALID_INPUT`、`SETTINGS_INVALID_INPUT`、`DASHBOARD_VIEW_INVALID_INPUT` | 各工具和入口声明 | 转[输入修正](receipts.md#输入修正)，只给当前动作允许的字段 |
| `ID_AMBIGUOUS`、`ID_INVALID_FORMAT`、`ID_NOT_FOUND` | 无精确选择 | 转[完整编号](receipts.md#输入修正)。若用户只给标题片段，先从获准目录消歧 |
| `LIST_CURSOR_INVALID` | 目录 | 转[续读回执](receipts.md#续读回执) |
| `LIST_FIELDS_INVALID`、`LIST_LIMIT_INVALID`、`LIST_QUERY_INVALID` | 目录过滤 | Check the requested list fields, page size and search text. {{invalidSelection}} |
| `IDEMPOTENCY_INVALID_KEY` | 请求键 | 转[幂等键格式](receipts.md#输入修正) |
| `IDEMPOTENCY_IN_PROGRESS`、`IDEMPOTENCY_KEY_CONFLICT`、`HORIZONS_IDEMPOTENCY_CONFLICT` | 原请求办理中或同键异参 | 转[原请求状态](receipts.md#写入交接与附件)相应一行 |
| `APP_HOST_ERROR` | 已确认的宿主故障 | 转[宿主步骤失败](receipts.md#五类错误)，未确认写入按原操作核对 |
| `RESEARCH_RUNTIME_UNREGISTERED_OPERATION` | 公开入口和运行时不匹配 | This operation is unavailable in the active runtime. Report the operation name and error code. Changing the mathematical input will not restore it. |
| `RESEARCH_RUNTIME_REJECTED` | `restart-enumeration`、`fix-request` | 转[目录观察变化或游标错误](receipts.md#续读回执) |
| `RESEARCH_RUNTIME_REJECTED` | `reduce-response-scope` | The response did not fit. Use an available continuation or a smaller directory page. Preserve the full mathematical text. |
| `RESEARCH_RUNTIME_REJECTED` | `report-capacity` | The operation reached a resource limit for {{resourceKind}}. The requested result is unavailable. |
| `RESEARCH_RUNTIME_REJECTED` | `indeterminate` 为真 | 改用[写入不明](receipts.md#写入交接与附件)，不能按只读拒绝提示重发 |

## 角色、模型和设置

| 错误码或分支 | 场合 | 英文回执或引用 |
|---|---|---|
| `FORBIDDEN`、`PROJECT_OPERATOR_DENIED` | 配置读取或更新 | This session is not authorized to access that configuration. |
| `CONFLICT`、`HORIZONS_REVISION_CONFLICT` | 分别检查编辑版本、Director 绑定代次 | 转 [T56](tools/settings.md#t56-math_settings) 的对应冲突行 |
| `NOT_FOUND`、`INVALID_BINDING` | 角色无法定位 | The saved role binding could not be verified. No replacement identity was selected. |
| `HOST_ERROR` | 可能已局部写入 | 转 [T56](tools/settings.md#t56-math_settings) 的部分写入或共用未知结果 |
| `AMBIGUOUS_INSTANCE` | 不自动认领实例 | Several instances match this role. The intended binding must be resolved before use. |
| `ROLE_RETIRED`、`ROLE_MISSING` | 角色记录仍在，实例不可用 | The saved role instance is unavailable. Check the current role settings before requesting new work. |
| `ROLE_NOT_CONFIGURED`、`MODEL_NOT_CONFIGURED`、`REFINER_MODEL_REQUIRED` | 配置缺失 | No usable saved selection is available for {{role}}. Check its configuration before requesting a start. |
| `PAPER_EDITOR_MODEL_REQUIRED`、`PAPER_ROLES_NOT_READY` | 外部启动稿件 | 转 [T34](tools/manuscript.md#t34-math_paper) 的 `role_status` 或 [T45](tools/proof.md#t45-create_paper_from_artifact) |
| `SETTINGS_STAGE_UNCONFIRMED`、`SETTINGS_AVATAR_TOO_LARGE`、`HORIZONS_INVALID_BACKUP`、`HORIZONS_INPUT_TOO_LARGE` | 设置附件、备份、恢复 | 转 [T56](tools/settings.md#t56-math_settings)。文件不可信时不能进入恢复 |
| `math_researcher check` | 查无人员正常返回 `found:false`。已退役的姓名仍保留 | 见 [T58](roster.md#t58-math_researcher)。核对失败时不能据此判断姓名可用 |
| `POOL_UNKNOWN_PROFILE`、`POOL_PROFILE_RETIRED` | 更新或退役时查无人员，或该人已经退役 | 转 [T58](roster.md#t58-math_researcher)「未找到」或「已退役」 |
| `POOL_PROFILE_BUSY` | 退役时仍有未结算任务 | 转 [T58](roster.md#t58-math_researcher)「有未结算任务」，等结算完成 |
| `POOL_NAME_TAKEN`、`POOL_CONFLICT` | 新建时重名，或写入时档案版本已变 | 转 [T58](roster.md#t58-math_researcher)「名称冲突」或「版本冲突」。先用 `check` 核对再决定 |
| `SETTINGS_FILE_UNAVAILABLE`、`SETTINGS_FILE_CHANGED` | 研究员头像附件无法稳定读回，未保存 | 转 [T58](roster.md#t58-math_researcher)「附件不可用或大小变化」，核对当前会话的文件 ID |
| `INVALID_AVATAR`、`SETTINGS_AVATAR_TOO_LARGE`、`POOL_DESCRIPTION_REQUIRED` | 研究员头像或单行英文简介不合规 | 转 [T58](roster.md#t58-math_researcher)「头像格式或大小无效」或「简介无效」 |
| `RESEARCH_TOOL_INPUT_LIMIT`、`POOL_PROFILE_TOO_LARGE` | 研究员单次输入超限，或合并后的档案超限，均未保存 | 分别转 [T58](roster.md#t58-math_researcher)「单次输入超限」和「合并后档案超限」。只有保存结果不明才提示核实写入 |
| `DASHBOARD_VIEW_UNBIND_REQUIRED`、`DASHBOARD_VIEW_BAD_HANDSHAKE`、`DASHBOARD_VIEW_HOST_DENIED`、`DASHBOARD_VIEW_PROJECT_DENIED` | 已注册入口 | 转 [T57](tools/settings.md#t57-math_dashboard_view)。能力缺席时没有可调用的 T57 |

## 启动、恢复与调度

`resume_setup` 的各行仅给 [T01](tools/project.md#t01-math_project) 的外部操作者。保护原材料、原会话、原任务和开工次数。恢复时没有接收证据就不能再送一次。以下涉及旧项目的提示不得进入新模式。

| 错误码或分支 | 场合 | 英文回执或引用 |
|---|---|---|
| `PROJECT_NOT_READY` | 初始化或旧材料未确认 | Project readiness has not been established. Check setup progress and the recorded workspace state. |
| `POOL_GUIDANCE_PENDING`、`POOL_DECISION_STALE`、`POOL_STOP_REQUESTED` | Main 的后续指导明确未送达 | 转 [T02](tools/control.md#t02-math_project_main)「已有指导待发」「委托或决定已过期」或「已请求停止」 |
| `POOL_STEER_UNDELIVERED` | 只确认未送达，缺少原因 | 转 [T02](tools/control.md#t02-math_project_main)「旧回执无投递原因」。投递结果未知时仍须核实 |
| `PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED` | 已尝试 | Setup recovery or kickoff has already been attempted. No second opening message was sent. |
| `PROJECT_RESUME_SETUP_NOT_ELIGIBLE` | 条件不符 | This recovery applies only to an isolated Main tool-selection failure before kickoff. |
| `PROJECT_RESUME_SETUP_TASK_UNCONFIRMED` | 初始化任务未核实 | The original setup failure and its cleanup could not both be confirmed. |
| `PROJECT_RESUME_SETUP_MAIN_MISMATCH` | 原人或材料不合 | The original Main and workspace binding could not be verified. Recovery stopped. |
| `PROJECT_RESUME_SETUP_MAIN_HISTORY_UNCONFIRMED` | 原会话历史不明 | An earlier opening message cannot be ruled out. No new message was sent. |
| `PROJECT_RESUME_SETUP_MAIN_NOT_IDLE` | 未证实空闲 | The original Main was not confirmed idle. No kickoff was sent. |
| `PROJECT_RESUME_SETUP_WORK_UNCONFIRMED` | 历史工作不明 | Prior work or a Worker start attempt could not be ruled out. |
| `PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED` | 材料未确认 | The original material could not be validated in place. No rebuild was attempted. |
| `PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED` | 工具选择未确认 | The Host did not confirm the required tools for the original Main. No kickoff was sent. |
| `PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN` | 启动消息去向不明 | The opening message may already have arrived. Check the original delivery. Do not resend it. |
| `PROJECT_RESUME_SETUP_CHANGED` | 恢复期间状态变化 | The project changed during setup recovery. Check its current state before taking further action. |
| `PROJECT_WORKER_REQUIRED`、`PROJECT_WORKER_DISABLED` | 只给旧槽位 | Choose an enabled slot by its full workerId. {{eligibleSlots}} |
| 同上，明确无人可接新任务 | 旧模式 | New assignments are suspended for this project. Existing runs keep their recorded status. |
| `PROJECT_TASK_UNASSIGNED` | 旧绑定有派题权 | The selected slot has no confirmed assignment. Save its task before requesting a start. |
| 旧动作误入新项目 | 仅给有新派工权的 Main | This project uses its authorized roster. Use spawn for a new assignment or steer for ongoing work. |
| `PROJECT_CONTROL_BUSY`、`PROJECT_CORE_UNSETTLED` | 项目控制或 Core 尚未结束 | A prior operation is outstanding. Check its outcome before requesting another change. |
| `PROJECT_DOCTOR_CHANGED` | 诊断快照变化 | The project changed during inspection. Refresh the diagnostic when the current operation settles. |
| `PROJECT_HISTORY_UNCONFIRMED`、`PROJECT_RUN_HISTORY_UNCONFIRMED`、`PROJECT_RECOVERY_RUN_UNKNOWN` | 重启或历史不足 | Earlier work has not been reconciled. Inspect the affected runs and any missing evidence before starting new work. |
| `PROJECT_SUMMARY_BUSY`、`PROJECT_SUMMARY_FACT_REVOKED` | 报告占用或快照失效 | 按 [T01](tools/project.md#t01-math_project) 的报告状态选句。查询失败、原报告失败、交付未确认分别处理 |
| `PROJECT_WORKER_UNSETTLED`、`PROJECT_RECOVERY_UNSETTLED` | 运行或清理未结清 | Outstanding work or cleanup remains. Check the original run and its settlement evidence. |
| `RECHECK_NOT_NEEDED` | 无待修项目 | This run has no active recovery blocker. No repair is needed. |
| `PROJECT_RECOVERY_CHANGED`、`MAIN_CONTROL_BINDING_MISMATCH` | 控制权变化 | Check the current Main binding and Goal generation. The earlier control record cannot authorize this action. |
| `MAIN_CONTROL_WORK_DENIED`、`MAIN_CONTROL_INACTIVE` | 仅在本次动作确实被拒时 | The current Goal state prevents this action. Check its status and outstanding work. |
| `MAIN_CONTROL_DUE_UNACKNOWLEDGED` | 仅有旧等待动作的 Main | Review the outstanding items before waiting. Acknowledge only the points you completed, using the current Goal, generation and exact due times. |
| `MAIN_CONTROL_WORKER_STOP_UNCONFIRMED` | 核对原停止对象 | Check the original stop targets and their settlement in Goal status. Later assignments cannot settle those runs. |
| `MAIN_CONTROL_RECOVERY_NOT_READY` | 受阻 | Inspect the remaining recovery blockers in the Goal and project diagnostics. |
| `PROJECT_MAIN_HANDOFF_PENDING` | 已提交换任，外部操作者 | The new Main is already bound. Use ordinary resume to finish this handoff without replacing Main again. |
| `PROJECT_MAIN_REBIND_UNCONFIRMED` | 是否换任不明 | Check the current binding and the pending replacement before requesting another change. |
| `MAIN_CONTROL_SEND_UNSETTLED` | 无可信受理证据 | The prior delivery remains unresolved. Check mainDelivery. Do not resend or replace Main while acceptance is unknown. |
| `MAIN_CONTROL_SEND_UNSETTLED` | 停止、审查中断且 `recovery` 明示 `new-main`，仅外部操作者 | The interrupted review is eligible for a separately authorized replacement. Confirm the old Main is idle and the original work has settled. |
| `MAIN_CONTROL_SEND_COMPLETION_FAILED` | 宿主已接收但审查失败 | The message was accepted, but review completion failed. Check the outstanding review points without replaying the message. |
| `MAIN_CONTROL_MAIN_NOT_IDLE` | 旧 Main 忙 | The current Main still has work or queued messages. Check again after that activity settles. |
| `MAIN_CONTROL_MAIN_IDLE_UNCONFIRMED` | 缺空闲证据 | The session and queue state could not be confirmed. A replacement cannot be authorized from this evidence. |

## 读写、核验、下钻与探索

| 错误码或分支 | 场合 | 英文回执或引用 |
|---|---|---|
| `SUBMISSION_CORE_BUSY` | 已明确预检未进 Core 且无候选 | No candidate was registered or sent for review. If this assignment is still active, you may submit the proof once the service is available. |
| `WORKER_REVIEW_UNAVAILABLE` | 本委托无可读的驳回报告，见 [T07](tools/study.md#t07-math_worker_context) | Full reviews are available only for a wrong verdict on this assignment. Wait for feedback on pending work or use the registered Fact after acceptance. |
| `WORKER_REVIEW_INTEGRITY` | 已写入的报告缺失、损坏或与摘要不符 | The saved review could not be verified. Stop reading it and report the problem to Main. |
| `HANDOFF_SUBMISSION_PENDING` | 同一 Worker | 转 [T20](tools/knowledge.md#t20-fact_submit) 统一拒绝，不能在待审时改报遇阻来结束 |
| `HANDOFF_UNVERIFIED_FACTS` | 同一 Worker | 转 [T09](tools/study.md#t09-math_worker_handoff) 对应拒绝 |
| `REPORT_CONTRADICTION` | 审核报告与判定不符 | 转 [T10](tools/study.md#t10-math_verification_report) 的拒绝或唯一机会耗尽回执，不再追加通用重试建议。`reason` 缺省或 `null` 本身不是矛盾 |
| 已确认退稿，反馈过长或详情缺失 | 仅原作答 Worker | 转 [V3](research.md#v3-反馈) 的未完与完整读回、缺档或不可读分支；不重发判词，不以分类代替问题 |
| `FACT_NOT_FOUND` | 可告知当前域查询结果 | No active Fact with that full ID was found in this project. |
| `FACT_REVOKED`、`FACT_GET_CURSOR_INVALID` | 只给当前读取权内的结论 | 转 [T21](tools/knowledge.md#t21-fact_get)。旧位置失效且仍可读才提示重读。参考项目换用 T13 的挂载范围 |
| `FACT_GET_TEXT_LIMIT` | 仅旧版整篇请求未交付正文且可分页 | 转 [T21](tools/knowledge.md#t21-fact_get) 的显式起页。新版正常长文首调走未完回执，不报超限 |
| `FACT_GET_TEXT_LIMIT` | 实际无法取得一页 | 转 [T21](tools/knowledge.md#t21-fact_get) 的交付失败，不循环提示 `start`；挂载材料按 T13 的真实读回能力处理 |
| `GM_NOT_FOUND` | 仅查询自身可见材料 | No visible shared note matched that ID. |
| `GM_GET_TEXT_LIMIT`、`SUBGOAL_TEXT_LIMIT` | 旧路径不能继续 | 转[超限无合法续读入口](receipts.md#续读回执)。接好续读后给实际首段和位置 |
| `GRAPH_ANCHOR_NOT_FOUND` | 当前可见视图 | No visible starting point matches that ID. Check the project and the kind of record. |
| `SUBGOAL_NOT_FOUND`、`SUBGOAL_NOT_ACTIVE` | 明确编号不可用、已非活动 | Check the subgoal record. Only an active objective can receive a new assignment. |
| `SUBGOAL_CONFLICT` | 同号冲突 | This subgoal ID is already in use. Check the existing objective before creating another. |
| `SUBGOAL_CYCLE_DETECTED` | 成环 | The proposed dependencies introduce a cycle. Check which objectives actually require one another. |
| `SUBGOAL_INVALID_STATE` | 不能转换 | This change is unavailable in the current subgoal state. Check the recorded state and prerequisites. |
| `SUBGOAL_NOT_DELEGATED` | 无对应下钻 | This operation requires an existing delegation to a child project. |
| `SUBPROJECT_REQUIRES_PERSISTENT_PROJECT`、`SUBPROJECT_DEPTH_EXCEEDED` | 限时或子项目 | Further delegation is unavailable here. Work within the current project’s mathematical scope. |
| `SUBPROJECT_PARENT_GOAL_INACTIVE` | 派生或延长 | The parent Goal must be active for this request. Check its present state. |
| `SUBPROJECT_ACTIVE_LIMIT` | 可告知父项目占用 | All three delegation places are occupied, including children in setup or paused work. Check the existing delegations. |
| `SUBPROJECT_SEED_READONLY` | 子项目 | The parent result is mounted read-only. Report any mathematical concern to the parent project. |
| `SUBPROJECT_SEED_REVOKED`、`SUBPROJECT_SEED_NOT_FOUND`、`SUBPROJECT_SEED_DRIFT` | 合并前提失效 | A required parent premise is {{confirmedCondition}}. The child argument cannot be merged on the recorded basis. |
| `SUBPROJECT_SEED_TAMPERED`、`SUBPROJECT_DIGEST_MISMATCH`、`SUBPROJECT_FACT_INTEGRITY_FAILED`、`SUBPROJECT_BUNDLE_MISMATCH` | 内容不合 | The child records failed an integrity check. Inspect the original delegation and recorded content before reuse. |
| `SUBPROJECT_GLOSSARY_CONFLICT` | 定义冲突 | The projects use incompatible definitions for {{symbols}}. Resolve the convention before combining the arguments. |
| `SUBPROJECT_INCOMPLETE_CLOSURE` | 缺依赖 | The selected results lack a complete chain of verified premises. Check the submitted roots and missing dependencies. |
| `SUBPROJECT_CORE_INVALID_REQUEST`、`SUBPROJECT_INVALID_FACT`、`SUBPROJECT_INVALID_GLOSSARY`、`SUBPROJECT_INVALID_SEEDS` | 记录或输入不合 | Validation failed for {{recordKind}}. Check the original project, authorship and supplied material. |
| `SUBPROJECT_SIZE_LIMIT` | 数据容量 | This operation reached a storage or transfer limit for {{resourceKind}}. Changing the number of active delegations will not resolve it. |
| `PROJECT_REFERENCE_NONE` | 未挂载 | No reference projects are mounted here. |
| `PROJECT_REFERENCE_NOT_MOUNTED`、`PROJECT_REFERENCE_NOT_FOUND` | 请求的跨项目材料不可读 | The requested source is unavailable through these mounts. |
| `PROJECT_REFERENCE_AMBIGUOUS` | 多挂载或同名 | 转 [T13](tools/planning.md#t13-math_reference_read) 的完整编号消歧 |
| `PROJECT_REFERENCE_LIMIT_EXCEEDED` | 有管理权限的外部助手 | A project can have up to eight read-only mounts. Check the existing selection before adding another. |
| `EXPLORER_UNAVAILABLE` | 不得改用其他身份 | 转 [R3](research.md#r3-可用资料) 的不可用行 |
| `EXPLORE_BUSY`、`EXPLORE_SESSION_CLOSED`、`EXPLORE_NOT_FOUND` | 追问或查结果 | 转 [T14](tools/planning.md#t14-math_explore)，只用原探索号 |
| `EXPLORE_CONCURRENCY_LIMIT` | 达到探索上限 | All consultation places are in use. Check the active consultations if another question is needed. |
| `HORIZONS_DIALOGUE_DENIED` | Main 无权回信 | This request is unavailable to the current Main. Do not forward its reply to another project or session. |
| `HORIZONS_NOMINATION_UNCONFIRMED` | 未确认提名 | 转 [T02](tools/control.md#t02-math_project_main) 的提名回执 |

## 精炼、版本与换代

| 错误码或分支 | 场合 | 英文回执或引用 |
|---|---|---|
| `REFINEMENT_PLAN_NOT_FOUND` | 计划读取 | 转 [T33](tools/refinement.md#t33-math_proof_refinement) 的 `plan_get` |
| `REFINEMENT_PLAN_CORRUPT` | 计划损坏 | The saved plan failed its integrity check. Do not start it. |
| `REFINEMENT_PLAN_REQUIRES_INDEPENDENT_RESULT` | 只给外部管理者 | A saved plan requires a current independent result. A valid goal proof may be refined directly when the project is idle. |
| `REFINEMENT_PLAN_STALE`、`REFINEMENT_BASELINE_INVALID`、`PROOF_ARTIFACT_NOT_FOUND`、`PROOF_ARTIFACT_INTEGRITY` | 计划与基线需分开诊断 | The selected baseline could not be confirmed for this generation and version. Check its identity, validity and current family selection. No substitute was chosen. |
| `REFINEMENT_ORCHESTRATOR_ONLY` | 直接请求专属写入 | Only the Refiner bound to this branch can perform this operation. |
| `REFINEMENT_BRANCH_SCOPE_DENIED` | 跨分支 | This material is outside the current branch authorization. |
| `REFINEMENT_PROJECT_GOAL_ACTIVE` | 工作开始前 | The original Goal is active. Refinement must wait for an inactive Goal and settled work. |
| `REFINEMENT_KICKOFF_REJECTED` | 明确拒绝 | The Refiner opening message was rejected. Check the existing task and its session before considering another launch. |
| `REFINEMENT_KICKOFF_UNCONFIRMED` | 未明 | 转 [T43](tools/proof.md#t43-start_refinement) 或 [T34](tools/manuscript.md#t34-math_paper) 的提案开工不明 |
| `REFINEMENT_CONCURRENCY_LIMIT` | 项目已有活动精炼 | Another refinement task is active. Check its current state before proposing concurrent work. |
| `REFINEMENT_WORKER_BUDGET_BUSY`、`REFINEMENT_WORKER_RUN_ID_REQUIRED` | 任务已满或停止需消歧 | 转 [T33](tools/refinement.md#t33-math_proof_refinement) 的运行或停止拒绝 |
| `REFINEMENT_WORKER_MISMATCH` | 无匹配 | The selected Worker and run must match an active assignment on this task. |
| `REFINEMENT_INVALID_TRANSITION` | 状态冲突 | 转 T33 的 `task_transition` |
| `REFINEMENT_SCOPE_OUTSIDE_CLOSURE` | Refiner | 转 T33 的 L4 域外前件行。分支 Worker 转 [T20](tools/knowledge.md#t20-fact_submit) |
| `REFINEMENT_SCOPE_CONFLICT`、`REFINEMENT_DEPENDENCY_CYCLE` | 分支约束 | The proposed dependencies violate the task scope or would introduce a cycle. Check the affected results before proceeding. |
| `REFINEMENT_FROZEN_ORIGINAL_ERROR` | 基线疑错 | 转[Q4 冻结](refinement.md#q4-交回分支) |
| `WORKFLOW_USER_DECISION_REQUIRED`、`REFINEMENT_NO_CANONICAL_ARTIFACT` | 缺版本选择或批准 | 只缺版本时转 T43、T45、T46 对应选版。需要判断时转[用户决定](receipts.md#五类错误) |
| `PROOF_TARGET_COVERAGE_INCOMPLETE`、`PROOF_TARGET_COVERAGE_UNVERIFIED` | 结论根、覆盖未建立 | 转 [T44](tools/proof.md#t44-submit_refinement_review) 或 [T47](tools/proof.md#t47-manage_proof_artifact)。不得提示手动确认可取代覆盖 |
| `REFINEMENT_REVIEW_STALE`、`REFINEMENT_COVERAGE_EXPIRED`、`REFINEMENT_BASELINE_CONFLICT` | 内容、凭证或基线变化 | 分支准备审核时转 [T44](tools/proof.md#t44-submit_refinement_review) 的送审漂移；外部决定时转 [T48](tools/proof.md#t48-decide_refinement_review) 的相应冲突，不能自动改为另存 |
| `REFINEMENT_MERGE_REQUIRES_USER_APPROVAL` | 分支试图自行发布 | A task transition cannot publish this review. Leave publication to the separate external decision. |
| `REFINEMENT_CONFIRMATION_REQUIRED`、`REFINEMENT_DECISION_CONFIRMATION_REQUIRED` | 明确本次确认对象 | 撤销转 T33，合并、另存与放弃转 T48。放弃不额外要求 `reviewId` |
| `PROOF_RESTORE_CONFIRMATION_REQUIRED` | 切换指针 | 转 T47 的 `restore`，不得自动补确认 |
| `PROOF_FACT_PRUNED` | 新提取 | A required Fact is archived. A new extraction needs an active closure. The project Main can assess any proposed restoration. |
| `PROJECT_SUCCESSION_CONFIRMATION_REQUIRED` | 同题换代 | Check the explicit decision to freeze the previous research workspace before continuing this problem in a new generation. |
| `PROJECT_SUCCESSION_GOAL_ACTIVE`、`PROJECT_ROLLBACK_GOAL_ACTIVE` | 主线活跃 | This change of workspace requires an inactive source Goal. Check its state before requesting a change. |
| `PROJECT_SUCCESSION_BUSY`、`PROJECT_ROLLBACK_BUSY` | 有在途工作 | The source still has outstanding work. Inspect the Worker, refinement and settlement records. |
| `PROJECT_SUCCESSION_SUBPROJECT_FORBIDDEN` | 子题 | Select a main project for a change of workspace generation. |
| `PROJECT_ALREADY_SUPERSEDED`、`PROJECT_SUPERSEDED_READONLY`、`PROJECT_LINEAGE_CONFLICT` | 旧代、代际已变 | Check the current workspace in this lineage. Existing source references retain their original project IDs. |
| `PROJECT_ROLLBACK_INVALID`、`PROJECT_ROLLBACK_HAS_NEW_FACTS` | 只有后台确实回传才用，不增加公开动作 | This generation is ineligible for rollback. Preserve its recorded work and inspect the current lineage. |
| `FORK_ARTIFACT_INVALID`、`FORK_ARTIFACT_SOURCE_UNAVAILABLE`、`FORK_BRANCH_FACT_OUT_OF_SCOPE` | 派生前提 | The selected basis could not be established. Check the exact proof version or the permitted roots of the selected branch. |
| `FORK_SEED_MOUNT_BUSY` | 挂载中 | Mounting is still blocked. Check the original creation request before making another change. |
| `FORK_SEED_MOUNT_SIZE_LIMIT`、`FORK_SEED_MOUNT_CAPACITY_EXCEEDED` | 资源超限 | The full proof closure exceeded the available mounting resources. No partial closure can substitute for it. |
| `FORK_SEED_MOUNT_ALREADY_MOUNTED`、`FORK_SEED_MOUNT_CONFLICT` | 已有内容 | The target already has a conflicting basis. Reconcile the original request and workspace before proceeding. |
| `FORK_SEED_MOUNT_INVALID_REQUEST`、`FORK_SEED_MOUNT_MISSING_ROOT`、`FORK_SEED_MOUNT_DANGLING_PREDECESSOR`、`FORK_SEED_MOUNT_DEPENDENCY_CYCLE`、`FORK_SEED_MOUNT_UNREACHABLE_FACT` | 闭包不合 | The selected proof graph failed closure validation. Inspect the roots and recorded dependency chains. |
| `FORK_SEED_MOUNT_FACT_TAMPERED`、`FORK_SEED_MOUNT_DIGEST_MISMATCH`、`FORK_SEED_MOUNT_INVALID_FACT`、`FORK_SEED_MOUNT_INVALID_GLOSSARY` | 原文或摘要不合 | The proof content failed validation. Check the source version, statements and definitions before reuse. |
| `FORK_SEED_MOUNT_IO_ERROR`、`FORK_SEED_MOUNT_UNSAFE_PATH`、`FORK_SEED_MOUNT_INTERNAL_ERROR`、`FORK_SEED_MOUNT_REJECTED` | 运行失败 | The proof basis could not be mounted. Check the original workspace receipt and cleanup status. |
| 同上，已确认回滚 | 可补一句 | The staging changes were rolled back. The source project was unchanged. |
| `PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED` | 结题受阻 | The proposed conclusion depends on an invalidated or revoked premise. Identify the affected step and rebuild it on supported premises. |
| `SEED_NOT_FOUND`、`SEED_ALREADY_INVALIDATED`、`SEED_INVALIDATION_UNSUPPORTED` | 只按实际服务投影 | The requested change to the mounted basis is unavailable. Check its recorded status and the original source separately. |

## 论文与视野

| 错误码或分支 | 场合 | 英文回执或引用 |
|---|---|---|
| `PAPER_EDITOR_CREATE_FAILED`、`PAPER_EDITOR_TOOLS_FAILED`、`PAPER_EDITOR_UNAVAILABLE` | 稿件可能已存在 | Editor setup was not confirmed. Check whether a workspace and an Editor session already exist before requesting a resume. |
| `PAPER_DISPATCH_FAILED`、`PAPER_DISPATCH_UNAVAILABLE` | 主编 | Dispatch was not fully confirmed. Inspect this paper’s existing run records before reassigning any work. |
| `PAPER_DELIVER_FAILED`、`PAPER_DELIVER_UNAVAILABLE` | 两入口 | Delivery did not complete reliably. Check the selected version, recorded decision and attachment receipts separately. |
| `PAPER_FILE_FORBIDDEN`、`PAPER_FILE_NOT_FOUND`、`PAPER_PATCH_AMBIGUOUS`、`PAPER_PATCH_NOT_FOUND`、`PAPER_VERSION_FROZEN` | 稿件路径与冻结保护 | 转 [T37](tools/manuscript.md#t37-paper_file) 的对应角色行。不能提示更换身份绕开 |
| `PAPER_HEADLINE_OUT_OF_ARTIFACT`、`PAPER_ARTIFACT_HEADLINE_OUT_OF_CLOSURE`、`PAPER_ARTIFACT_HASH_MISMATCH`、`PAPER_ARTIFACT_INVALID` | 绑定证据 | 转 [T34](tools/manuscript.md#t34-math_paper) 或 T45 |
| `PAPER_PROPOSAL_INVALID`、`PAPER_PROPOSAL_INVALID_ID`、`PAPER_PROPOSAL_NOT_SUBSTANTIVE` | 提案 | 转 [T41](tools/review.md#t41-paper_dispatch) 的提案字段或编辑问题回执 |
| `PAPER_PROPOSAL_AUTHORIZATION_REQUIRED`、`PAPER_PROPOSAL_NOT_PENDING` | 外部决定 | 转 T34 的提案授权或拒绝 |
| `PAPER_STAGE0_OUTLINE_REQUIRED`、`PAPER_STAGE0_CITATION_REQUIRED`、`PAPER_DISPATCH_PIVOT_FACTS_REQUIRED`、`PAPER_REVIEW_BUDGET_EXHAUSTED` | 前置检查与剩余轮次 | 转 T41，不能用其他人的记录代交 |
| `PAPER_REVIEW_MISSING_RESOLUTIONS`、`PAPER_REVIEW_INVALID_INPUT`、`PAPER_LEDGER_INVALID_INPUT`、`PAPER_DIGEST_MISMATCH` | 收件人须是独立提交者 | 转 [T39](tools/review.md#t39-paper_review_submit) 或 [T40](tools/review.md#t40-paper_ledger_update) |
| `PAPER_DELIVER_NO_PDF`、`PAPER_POLISH_REQUIRES_READY` | 工作副本与冻结版本 | 转 [T42](tools/review.md#t42-paper_deliver) 或外部 T34 |
| `HORIZONS_ACCESS_DENIED`、`HORIZONS_DENIED` | 署名或授权不明 | Archive access could not be confirmed for this request. Do not retry it under a different identity. |
| `HORIZONS_VERSION_CONFLICT`、`HORIZONS_SOURCE_CHANGED` | 当前内容或来源变化 | The record or one of its sources changed. Read the current version and review the affected fields. {{safeChanges}} |
| `HORIZONS_EVIDENCE_MISMATCH`、`HORIZONS_CONTRIBUTION_CONFLICT` | 证据错配或处置冲突 | 转 [T52](tools/horizons.md#t52-math_horizons_sources) |
| `HORIZONS_RECEIPT_MISMATCH`、`HORIZONS_CREATE_UNCONFIRMED`、`HORIZONS_START_UNCONFIRMED`、`HORIZONS_PROJECT_NOT_IDLE` | 选题交接 | 转 [T54](tools/horizons.md#t54-math_horizons_handoff)，同样的交接键不代表启动已确认 |
| `HORIZONS_UNAVAILABLE` | 无法取得档案状态 | The archive operation is unavailable. Retain the original request details for an authorized status check. |
