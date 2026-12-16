# 项目与 Goal：调度、换任和换代

[文档索引](../README.md) · [开发说明](../development.md)

先判断要保留什么。**继续原任务**，恢复原 Goal；**只换主持研究的会话**，在原项目换 Main；**要一张干净的事实图**，从固定证明建新项目，建项时选定是否让旧工作区退役。

## 谁可以启动和派工

改权限时，先看[工具分发](../../packages/hana-math/research-tools.mjs)，再核对[项目服务](../../packages/hana-math/project-service.mjs)如何验证调用者。普通外部助手和 Director 都能跨会话用 `math_project`、`math_goal` 管理项目，包括切换研究模式、配置 Worker 和换任 Main。[授权检查](../../packages/hana-math/project/access.mjs)返回的 `creator` 指外部操作者（operator），不证明调用者是原建项会话或用户本人。App 内部角色不能借此取得管理权。

[操作署名](../../packages/hana-math/operator-identity.mjs)另行核实：当前绑定经宿主确认才能署名 Director，普通助手按会话区分。解绑不收回普通权限，也不转移历史署名。双方都能向 Main 提要求，但只有当前绑定的 Main 能用 `math_assign` 派工、用 `math_project_main start` 启动 Worker。

`math_project create` 默认启动 Goal。若传 `startGoal: false`，等项目 `ready` 且 `math_goal status` 显示 `managed: false`，再由外部助手用 `math_goal start` 并传 `authorized: true`。一个项目至多一个 Goal；已有记录不能再 `start`。`math_project resume_setup` 只续办首次唤醒前特定的初始化失败，必须核对原任务、原 Main 和工作区。

## 等待、暂停还是停止

[Goal 控制器](../../packages/hana-math/main-control-service.mjs)安排 Main 每 30 分钟检查进展，每 4 小时复评路线。Main 实际审查后，才用 `math_goal_main acknowledge` 确认对应的 `goalId`、`generation` 和到期点。没有待审事项才能 `wait`。等待仍在调度中；`continue_work` 不能恢复已暂停的 Goal。

- `math_goal pause` 停自动调度，不停在途 Worker。切换调度代次会使旧派工凭据失效，但在 `paused` 或 `stopped` 下，Main 仍可交互派工。若要暂停新接单，用 `math_project configure_workers` 设置 `enabledWorkerIds: []`。
- `math_project stop` 只请求停指定 Worker，省略 `workerId` 则停全部，不停 Goal。`math_goal stop` 同时停调度并请求停全部 Worker。默认到轮次边界再停，`force: true` 请求立即终止，不能据此认定已经清理完毕。
- `complete` 由现任 Main 判断是否解决原题，也会请求停 Worker。服务核对结题事实和基座失效影响，不替代数学判断，也不等于外部操作者已 `finalize`。

## 恢复前查哪份记录

对同一 `projectId` 分别查 `math_project status` 和 `math_goal status`。[项目记录](../../packages/hana-math/project/store.mjs)的 `main` 决定现任；Goal 的 `main` 只是调度快照，Goal 自己保存状态、预算、待审事项和调度代次。两份会话 ID 不同，先查交接，不要互相覆盖。

1. **核对原停止范围。** `workerStop` 是当时的回执，`requested` 不等于结清。看 `workerStopReconciliation.targets`，按 `workerStopScope` 固定的停止代次、`workerId` 和 `runId` 逐项查。[槽位观察器](../../packages/hana-math/project/worker-slots.mjs)允许用已提交的新 Main 核对项目身份，但不能拿现在的 `lastRun` 替代旧目标。
2. **判断是否重启过。** 进程内普通暂停可带着在途任务恢复。重启后按需加载历史，若显示 `historicalDeferred`，恢复时 `recoveryReadiness` 还会核对现任会话、其他运行、核验、写入和清理。旧范围结清不代表全项目就绪。
3. **先诊断再修复。** Worker 正常结束且证据齐全会自动结清。持续阻塞先查 `doctor`，外部助手可用 `math_project reconcile_runs` 的 `inspect` 检查原运行。`apply` 和 `recheck` 可能取消调度、终止会话或判任务失败，只用于明确授权的异常修复。

## 何时换 Main

普通 `math_goal resume` 沿用现任。Main 可用 `math_goal_main resume` 自行恢复，但不能重设预算。只有外部操作者明确要换任主课题 Main 才传 `newMain: true`。[换任流程](../../packages/hana-math/project/main-handoff.mjs)先暂停活动 Goal，`mainRebind` 记录候选；Project 一起保存新 `main` 和 `mainHandoff` 才生效，随后才恢复原 Goal。`projectId`、`goalId` 和工作区都不变。旧 Main 不能再派工，已受理工作按原任务结算。

如果换任中断，从 `math_goal status` 判断下一步。创建候选的结果不明，先查原请求，不能靠再换一次来重试。

- `mainHandoff.state` 为 `committed` 表示已换任、调度尚未跟上。排除阻塞后只用普通 `resume` 续接。换任和历史恢复未另传预算时保留已用额度；同一进程内，外部操作者普通恢复会重置已有的自动续行计数。
- `aligned` 表示绑定已一致。此时若 `workerStop.state` 为 `unknown`，仅在非历史恢复、交付已结清且无需补发唤醒时，才可通过实时就绪检查解除这项阻塞。
- `active` 只表示调度已开，宿主 `accepted` 不证明 Main 已执行。交接中 `mainDelivery.state` 为 `unsettled` 时不要重发。若已受理的审查中断，只有 Goal 已停止、交付为 `interrupted` 且 `recovery: "new-main"` 才可请求换任，还要核对旧 Main 空闲、队列为空和 Worker 结清。未完成的审查留给新 Main，不代为确认。

## 换工作区还是开新题

外部助手用 [fork_project_from_proof](../../packages/hana-math/workflow-tools.mjs) 从主课题派生，默认不启动 Goal。工具的严格 Schema 要求所有键都出现；未使用的可空字段显式传 `null`，省略键会在选择来源前被拒。下表仅列三个来源字段，其他字段仍按模式填写，见[严格参数测试](../../tests/project-succession-phase4.test.mjs)。

| 来源 | `sourceArtifactId` | `sourceBranchId` | `seedRootFactIds` |
|---|---|---|---|
| 当前规范证明 | `null` | `null` | `null` |
| 指定证明版本 | 版本 ID | `null` | `null` |
| 从分支提取不可变快照 | `null` | 分支 ID | 非空的根 Fact ID 数组 |

分支提取不改规范指针。[派生服务](../../packages/hana-math/project/succession.mjs)在提交前复查 `currentValidity.status === 'valid'`。已有版本可引用仅被剪枝的依赖并返回 `prunedDependencyFactIds`；分支新提取仍须活动事实。

- `supersede_goal` 继续同一数学问题，须 `confirmSupersede: true`。源 Goal 不能处于活动态，Worker 与 Core 须结清，也不能有运行或校验中的精炼任务。新项目继承 `goalLineageId`，递增工作区代次 `workspaceGeneration`。启动时另建 Goal，不沿用旧 `goalId` 或调度代次。下钻子项目不参与换代。
- `derive_new_goal` 必填 `newProblem`，从第一代建立独立谱系，不替换源项目。

新项目先在 `staging` 准备新 Main 和空槽位。[Core](../../engine/src/hana_math_engine/subproject.py) 挂载完整只读证明闭包，保留依赖边、术语和引文，中间引理可直接引用。挂载失败查 `FORK_SEED_MOUNT_*` 和 `coreCode`，不要当成宿主错误。

同一谱系只能有一个现役工作区。换代的唯一提交点是[原子替换谱系文件](../../packages/hana-math/project-lineage-service.mjs)：提交前旧项目仍是现役，提交后以新的 `activeProjectId` 为准。崩溃后据此对账，不按两份项目记录的更新时间选现役。重试沿用原参数和幂等键。服务层回退须显式确认，新代已静止且无新增非基座事实。

## 基座有错时

旧代 `superseded` 禁止恢复研究、派工、精炼和剪枝写入；仍可查图、导出证明、用有效版本写论文或派生新题，也允许正式纠错。

派生项目通过服务方法 `invalidateProjectSeed` 调用 Core 的 `seed_invalidate`，记录理由，标记本地基座及下游影响。检查返回的 `sourceAlert` 确认复核告警是否送达。告警不改源图，由源项目 Main 复核后决定是否 `fact_revoke`。下游刷新时[逐跳核对来源](../../packages/hana-math/seed-provenance.mjs)，撤销会阻断依赖该事实的结题和派生；来源不可查则报告 `source_unavailable`，不能当作已撤销。

## 定向回归

在仓库根目录按改动选跑，使用合成项目：

```sh
node --test tests/project-assistant-access.test.mjs tests/horizons-dialogue.test.mjs
node --test tests/project-service.test.mjs tests/main-goal-worker-integration.test.mjs tests/phase5-wave5c-stability.test.mjs
node --test tests/project-succession-phase*.test.mjs tests/revocation-precedence-phase0.test.mjs
```
