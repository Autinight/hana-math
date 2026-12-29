# 项目与 Goal：授权、恢复和换任

[状态记录位置](runtime.md) · [派工与送审](research.md) · [固定证明与精炼](proofs.md)

继续原研究用 `math_goal resume`。只换主持会话才加 `newMain: true`。需要新工作区和独立事实图时，从固定证明派生项目。

## 谁可以启动和派工

- **外部助手**经[项目授权](../../packages/hana-math/project/access.mjs)可跨会话查项目和管理 Goal。服务中的 `creator` 是这条管理路径，不代表可替项目授权人员。App 内部角色不能借它越权。
- **先建项再授权**：`math_project create` 传 `startGoal: false`，可不带名单。用户在设置页授权，或由已核实的 Director 用 `math_staffing` 授权。项目就绪且尚无 Goal 时，外部助手用 `math_goal start` 并传 `authorized: true`。
- **默认建项即启动**：[建项服务](../../packages/hana-math/project/setup.mjs)要求同时给 `researchers` 和正整数 `capacity`，初始名单也走 [Director 鉴权](../../packages/hana-math/project/roster.mjs)。空名单 `[]` 明确允许 Main 独立工作，不等于未配置。
- **现任 Main** 用 `main_objective` 管课题、`team` 派工。只有活动 Goal 能新派工。`math_researcher` 管人员档案，不授予项目资格。[私有实例](../../packages/hana-math/researcher-host.mjs)可跨项目复用；同一 `agentId` 不代表同一委派、会话或停止对象。

## 等待、暂停还是停止

| 意图 | 入口和实际影响 |
|---|---|
| 暂停 Main 调度 | 外部 `math_goal pause` 不撤回已发出的 Worker 任务。个人待机另走 `research_mode standby`，保留占点。 |
| 撤回成员 | Main 用 `team withdraw` 撤一人，`team disband` 撤一个课题的成员。外部 `math_project stop` 指定 `researcher` 停一人，省略则请求停止本项目所有 Worker，不关闭 Goal。 |
| 停止研究 | 外部 `math_goal stop` 同时停调度并请求停止 Worker，已暂停也可直接停。`force: true` 请求强制终止，不证明清理完成。 |
| 恢复研究 | 外部 `math_goal resume` 核对原停止范围和结算凭据，默认唤醒现任 Main。明确要求换任时才传 `newMain: true`。 |
| 结题 | Main 用 `goal complete` 指定 `factIds`。[控制器](../../packages/hana-math/main-control-service.mjs)通过会话任务独立核验整组结论。待审或未通过时保持 `active`，通过后记录 `completed` 再固定成果。查 `completion.artifact` 或 `completion.publicationError`。外部 `math_project finalize` 另选主结果。 |

Director 和普通外部助手都能通过 `math_goal` 管理项目调度。Main 的 `goal` 只有 `status` 和 `complete`。App 内部角色不能借外部入口停止或恢复项目。

## 恢复前查哪份记录

`math_goal start` 只授权首次启动。正常退出时，[控制器](../../packages/hana-math/main-control-service.mjs)将本进程的活动 Goal 标为 `blocked` 并递增代次，不写自动重启意图。读取旧日志时仍核对首次启动授权，忽略自动重启许可、重启意图和旧续跑计数，不改写原件。恢复必须显式请求；向 Main 发出恢复消息前，[投递器](../../packages/hana-math/main-delivery.mjs)再次核对当前代次和恢复条件。

1. **先分建项与调度。** 对同一 `projectId` 查 `math_project status` 和 `math_goal status`。`math_project resume_setup` 只处理首次唤醒前符合条件的初始化失败。重启后历史 `active` 或 `stopping` 对外可显示为 `blocked`，不代表已自动续跑或已经停止。
2. **核实停止范围。** `workerStop.state: requested` 只是请求回执。对照 `workerStopReconciliation.targets` 的 `runId`、`state` 和 `reasons`；[停止观察器](../../packages/hana-math/project/worker-control.mjs)按原代次和运行核对，不拿同一人后来一次运行替代。
3. **定位未结项。** 外部 `math_project doctor` 的 `ready` 表示当前核对结果，不是续研许可。查看 `issues` 和 `goal`，再按 `runs` 查资源标志、`pendingMutationCount`、`unsettledMutation` 和 `recoveryWarnings`。`reconcile_runs` 先用 `mode: inspect` 和原 `runIds` 查阻塞，不退点。`apply` 可能取消调度、终止会话或把任务判为失败，仅在明确授权后用；检查每项 `settled` 和警告，不能把清理当成补登记证明。

### 建项回执丢失

项目 `ready` 只说明 Main 已就绪。[建项服务](../../packages/hana-math/project/setup.mjs)负责保存启动回执。若用户在启动消息发出后暂停 Goal，迟到的受理回执仍能完成建项，Goal 保持暂停。保存回执失败不能把已受理的启动改判为失败。已受理或明确跳过启动的项目，退出清理只查原任务，不发 `complete` 或 `fail`。

重启不扫描建项任务。外部助手恢复 Goal、换 Main 或设置看板跟踪时，若建项未结清，先核对管理权限、原任务、项目和创建者会话。按原始输入还原建项结果，`startGoal: false` 即使后来手动启动也记作 `skipped`。项目记录的 `taskSettlement` 区分下列情况。

- **`not-sent`。** 启动结果已知，尚未调用 `tasks.complete`。若首次查任务失败，重试管理操作时只对仍为 `pending` 或 `running` 的原任务补交一次。落盘前复核调用会话，在串行写入中先将本地状态改为 `pending`，并发操作不能重复提交。
- **`pending` 或 `unknown`。** 不能证明尚未提交，只回读。若 `tasks.complete` 抛错或超时，立即回读一次。查不到、仍在执行或身份不符时保留未结状态，待宿主恢复后重试管理操作。暂停不能跳过核对。
- **`confirmed`。** 恢复时核实原任务已完成且完整结果相符，才记录确认并清除 `taskError`。整个过程不重发启动消息。

### 回执前重启

`workerStop.state: pending` 只表示本进程还在等回执。重启后，原停止请求显示为 `unknown`，状态查询不重发。外部助手可用 `math_goal resume` 核实是否已结清。仍须终止旧运行时用 `stop` 加 `force: true`。两者都按停止时的代次、研究员和 `runId` 核对，暂停不会改变目标。明确的空范围不补入后来派工。范围字段缺失、为 `null`、代次不符或目标不完整时，普通恢复和强停都不能改用当前名单。

换任也不能绕过超时或重启中断的停止请求。仅当旧记录既无 `workerStopScope` 字段也无停止错误字段时，才保留[换任时的独立核验](../../packages/hana-math/project/main-handoff.mjs)。交接服务须逐一验证项目运行已结清，并确认旧 Main 已停。该路径不重试停止请求。

- **停止与退点。** 课题委派失败或撤回后，旧会话失去工具权限。运行终结且核验、登记和在途操作均已结清时，调度器写入结算回执并释放对应点数。宿主的会话、任务和调度清理回执仍可在诊断中显示为未确认。用 `team status` 查可用点数，用 `workerStopReconciliation` 查原停止请求。只读诊断不退点。
- **调度。** [Goal 控制器](../../packages/hana-math/main-control-service.mjs)有 ID 时查原调度，无 ID 时按令牌找回唯一记录，核对项目、Goal、原代次、处理器和期限。读取失败或身份冲突时保留记录，待宿主恢复再试。迟到的旧回调不能唤醒当前 Main。Worker 的排队调度也只清理宿主确认属于该运行的记录。

### 为什么 Goal 已经 active，Worker 还没回来？

[恢复检查](../../packages/hana-math/research/objective-recovery.mjs)先核对原委派，确认旧会话空闲、任务终止且没有未明发送、核验或写入。外部授权恢复时可对符合条件的[清理残留](../../packages/hana-math/research/run-history.mjs)自动对账。明确停止或撤回的委派不重启。

激活 Goal 不会立刻重建 Worker。`invokeObjective` 要等现任 Main 的新调用提供会话任务授权。例如 `team status` 会触发[逐人恢复](../../packages/hana-math/project/private-dispatch.mjs)，`goal`、`team withdraw` 和 `team disband` 不触发。个别恢复失败不妨碍 Main 查阅记录，要求完整恢复的写操作仍会报错。

成功后新 `runId` 以 `replacesRunId` 指向原尝试，沿用委派、职务、占点、待机状态和未发队列；待机且无消息时不启动模型发言。

## 何时换 Main

外部明确请求换任时，[交接服务](../../packages/hana-math/project/main-handoff.mjs)先暂停活动调度。旧投递未明时须核实 Worker 已结清并终止旧 Main，不能靠重发旧消息解决。`mainRebind` 只是尝试；项目一起保存新 `main` 与 `mainHandoff` 才换任，`projectId` 和 `goalId` 不变。若 `math_goal status` 显示 `mainHandoff.state: committed`，项目已换任、调度尚未对齐，排除阻塞后用普通 `resume`，不要再建一位 Main。

| [换任中断的位置](../../tests/project-service.test.mjs) | 如何判断能否继续 |
|---|---|
| 创建结果未知，没有会话 ID | 保留未决状态，避免重复创建。 |
| 候选有 ID，项目记录提交失败 | 按归属、代理、目录、项目类型和空闲回执确认候选已退出或可安全收回，再重新换任。 |
| 已提交，唤醒结果未知 | 不重放唤醒。后续明确要求换任时仍须核实旧投递和停止范围。 |

## 换工作区还是开新题

外部用 [fork_project_from_proof](../../packages/hana-math/workflow-tools.mjs) 选规范证明、指定版本或分支加根 Fact 快照。严格 Schema 的未用可空字段传 `null`。新项目挂载只读证明闭包，不继承人员授权，先建项再授权启动。

- `supersede_goal` 延续同题，须 `confirmSupersede: true`，源 Goal 非活动、Worker 和 Core 结清且无运行或校验中的精炼。以[谱系提交](../../packages/hana-math/project-lineage-service.mjs)的 `activeProjectId` 判断现役工作区，不比较目录时间。
- `derive_new_goal` 需 `newProblem`，建立独立谱系，不替换来源。

## 基座有错时

[派生服务](../../packages/hana-math/project/succession.mjs)的 `invalidateProjectSeed` 只使本地基座失效。提交后若无法确认成果或精炼的影响，`impactUnconfirmed` 列出 `artifacts` 或 `refinement`。`affectedArtifacts: null` 表示未查明，`[]` 表示已查且无命中。来源复核告警不改源图，写入结果不明时返回 `sourceAlert.delivered: false` 和 `ALERT_DELIVERY_UNCONFIRMED`。查阅现状再处理，避免重复提交。

[来源检查](../../packages/hana-math/seed-provenance.mjs)返回 `source_unavailable` 不代表已撤销。告警文件不存在时按空列表处理，读取失败或整份损坏时报告错误。看板按 `pendingCount` 显示待处理总数，只预览最后 20 条待复核记录，完整清单由服务提供。

## 研究库与归档

[研究库](../../packages/hana-math/project/library.mjs)按获准的项目和[证明索引](../../packages/hana-math/proof-artifact-service.mjs)生成目录。项目摘要取自问题描述。原题从 `input.json` 读取，去掉系统附加的派生来源说明。页面在已有目录内筛选，按回车才搜索全文。

本地页面按项目的建项结算与跟踪授权查阅记录。Main 换任、会话归档或删除后，项目与成果仍可查阅。[看板选择](../../packages/hana-math/project/dashboard-selection.mjs)按页面凭据定位项目，撤销跟踪后失去读取权限。研究库可浏览完整目录，普通看板切换器仍有 32 项上限。返回研究库时释放本页选择。

每族成果只显示 `currentArtifactId` 指向的版本。还没有当前版时，显示最近提交的版本，不改规范版指针。陈述、证明和定位时的连边都取自该版的固定闭包。精炼合并沿用原族，另存生成新族。撤证和引用仍按[固定版本的有效性](proofs.md)处理。

每个项目的 `library.json` 只保存展示文字和归档标记。项目标题、问题描述与研究档案按项目保存。成果标题和描述按成果 ID 保存，切换版本时只显示对应版本的整理结果。成果归档标记按族保存，和项目归档标记彼此独立。写入沿用[Director 身份](../../packages/hana-math/horizons/access.mjs)和本地页面权限。Director 用 [math_library](../prompts/tools/project.md#t02-math_library) 整理文字，用户在页面归档或恢复。

日常项目目录、看板、论文来源选择与研究视野搜索跳过已归档的内容。用户进入「已归档」、助手明确传入 `archived: true` 才查询归档目录。来源项目归档后，未归档的成果仍显示来源 ID，可主动查档。归档不撤销既有授权，不影响 Goal 调度、指定 ID 的证据读取和稿件已固定的来源。

## 项目与看板的状态归属

[项目服务](../../packages/hana-math/project-service.mjs)负责装配、订阅和有序退出。[建项](../../packages/hana-math/project/setup.mjs)只在本进程持有撤销权和创建者回执。建项任务结清前允许撤销的时段与授予看板读取权的时段不同，启动已发出时关闭撤销，结算成功后再核对授权。重启不还原这两份临时凭据。

| 状态 | 写入者与复核点 |
|---|---|
| 项目记录 | [存储](../../packages/hana-math/project/store.mjs)串行持久化。[配置](../../packages/hana-math/project/configuration.mjs)在写队列中合并参考项目，避免并发挂载丢失或撤销后重新出现。 |
| Goal 与研究 | [恢复](../../packages/hana-math/project/goal-recovery.mjs)在激活前对账，投递前复查。[Main 分发](../../packages/hana-math/project/main-tools.mjs)校验会话和操作。[结题](../../packages/hana-math/project/completion.mjs)、[撤证通知](../../packages/hana-math/project/proof-coordination.mjs)和[报告](../../packages/hana-math/project/summary.mjs)分别处理闭包、失效与归档。 |
| 看板授权 | [授权](../../packages/hana-math/project/dashboard-authority.mjs)核实创建者和跟踪策略。[读取](../../packages/hana-math/project/dashboard-reader.mjs)隔离各次读取与发布许可。撤销跟踪后旧读取失效。 |
| 页面选择 | [选择](../../packages/hana-math/project/dashboard-selection.mjs)按页面凭据保存选择和读取代次。谱系与[证明操作](../../packages/hana-math/project/dashboard-proofs.mjs)在异步返回前复核选择。损坏的谱系报告错误。前后端使用[同一目录规则](../../packages/hana-math/ui/dashboard/catalog.mjs)，服务端省略无效的可选目录，前端拒收无效列表。 |
| 实时发布 | [发布](../../packages/hana-math/project/dashboard-publication.mjs)管理当前授权、历史准备、归档读取、发布及退出清理。跟踪偏好只用于提名，恢复快照前仍核对凭据。 |

撤销跟踪时，该项目在[各页面](../../tests/project-dashboard-catalog.test.mjs)的旧 `generation` 立即失效。在途读取交付前确认仍是原视图。重新授权后须重新获取 `current`，其他项目的视图不受影响。

## 定向回归

[建项结算](../../tests/project-service.test.mjs) · [原停止范围](../../tests/worker-stop-reconciliation.test.mjs) · [跨会话权限](../../tests/project-assistant-access.test.mjs) · [恢复与待机](../../tests/objective-recovery.test.mjs) · [清理边界](../../tests/reconcile-runs.test.mjs) · [换任](../../tests/main-handoff.test.mjs) · [派生项目](../../tests/project-fork-workflow.test.mjs)。
