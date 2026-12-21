# 项目与 Goal：调度、换任和换代

**1.1.7 实现基线。** 现行的暂停、轮次与派工控制不作为新版需求。参见[人员与委派](../design/private-worker-pool.md)和[新版调度](../design/objective-tools.md#课题与人员)。

先判断要保留什么。**继续原任务**，恢复原 Goal；**只换主持研究的会话**，在原项目换 Main；**要一张干净的事实图**，从固定证明建新项目，建项时选定是否让旧工作区退役。

## 谁可以启动和派工

[外部操作权限](../../packages/hana-math/project/access.mjs)和[操作署名](../../packages/hana-math/operator-identity.mjs)分开核对。普通助手和经核实的 Director 都可跨会话查阅项目、调整模式或管理 Goal。旧记录中的 `creator` 表示外部操作权限。项目可读、知道姓名、复制配置或成为新 Main 都不能扩大人员名单。

新项目采用 [App 私有池](../../packages/hana-math/private-pool.mjs)。经设置页确认的 Director 可在建项前用 [math_researcher](../prompts/roster.md#t58-math_researcher) 创建研究员。按罗马名核对后，可带档案版本更新资料或退役。退役要求任务已结算，在一次提交中移除所有项目授权并保留原名与档案。项目名单另由用户在 Math 设置中授权，或由 Director 经 `math_staffing` 更新。稳定身份、唯一罗马名、界面显示名和模型各司其职。只改显示名不变更授权或发给团队。新配置不改变在途工作。父子共用点数，子项目只使用明确授予且父题仍允许的子集。精炼还须满足自己的任务人数上限。

`math_project create` 缺省首次启动，需有明确授权名单和正整数 Capacity。`startGoal: false` 允许先建工作区再授权。名单明确为 `[]` 允许 Main 独立工作。项目就绪且没有 Goal 后由外部操作者通过 `math_goal start` 给出 `authorized: true`。首次启用前重验该项目名单。`resume_setup` 仅处理首次唤醒前可确认的初始化失败。

[会话选择](../../packages/hana-math/project-main-session.mjs)区分私池与旧项目、父题与子题。新 Main 用 `math_team_main spawn` 派工。旧 Main 用 `math_assign` 保存，再以 `math_project_main start` 启动。旧槽位外部管理通过 `math_legacy_workers`。

## 手动替换新实例的会话头像

[派工准备](../../packages/hana-math/researcher-host.mjs)时才按需创建私有实例。`schemaVersion: 2` 实例按 `(profileId, romanName, model, thinkingLevel, prompts)` 跨项目、子项目和派生项目复用；修改这些配置仍会新建实例。新实例继承包内 Worker 头像，当前 App SDK 没有头像写入接口。以下是获用户授权后由助手执行的**一次性操作**，不会自动覆盖后续新建的实例。

1. **找新实例。** 以 Hana Math 数据目录下的 `research/private-pool/` 为根（本机默认 `~/.hanako/app-data/hana-math/research/private-pool/`），只读核对 `instances/<agentId>.json`。按目标研究员的 `profileId` 筛出 `schemaVersion: 2`、状态为 `ready`、文件名与记录 `agentId` 相符的 `hmr-*` 实例（不再按 `projectId` 过滤；历史上按项目生成的 `schemaVersion: 1` 记录保留兼容，仅在用户明确要求补换旧实例时处理）。核实宿主实例仍在用，归属 `hana-math`、私有、角色为 `worker`。同一人改过配置时可有多个实例，不能只按名字选人。尚未派工就等实例建好，不另开任务。
2. **取当前头像。** 用记录的 `profileId` 查 `index.json` 中的 `people[profileId]`，按 `sha256` 读取 `profiles/<profileId>/<sha256>.json`。核对文件摘要、档案 ID、版本及罗马名。无自定义头像、已退役或身份不符时跳过。将 `avatarDataUrl` 解码为对应格式的临时图片，放在会话可访问的本地工作目录，不提交或打包。
3. **仅替换默认图。** 将实例现有头像与已安装包的 `roles/worker/avatar.png` 比对。已有其他头像时不覆盖，除非用户明确要求。逐个调用 Hana 的 `agent_manager`，参数为 `{"action":"set_avatar","id":"<完整 agentId>","avatar":{"path":"<临时图片绝对路径>"}}`。不直接写宿主文件，不改 Worker 模板，不重建实例。
4. **按实例验收。** 只读核对宿主实例的 `avatars/agent.jpg`，或查看对应会话头像。不能直接比较原 PNG 和成品的哈希。此版 `set_avatar` 用宿主自带的 `sharp` 转码，可对源图执行 `sharp(bytes).rotate().resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer()`，再逐字节比对。报告已核实、跳过和失败的实例；未看到会话界面时，不声称侧栏已刷新。

## 等待、暂停还是停止

[Goal 控制器](../../packages/hana-math/main-control-service.mjs)每 30 分钟检查进展，每 4 小时复评路线。新 Main 无事可自然结束本轮。完成审查时，用 `math_team_goal acknowledge` 提交本代的精确到期点。旧 Main 沿用 `math_goal_main` 的等待和续行规则。

- `math_goal pause` 暂停调度，在途 Worker 仍可完成本次委托。新派工与改派要求活跃的 Goal。要保留在途工作、暂停部分成员接单，可在名单上停接。
- `math_team_main stop` 必须指名或明确 `all: true`。前者核对成员的 `stopDecision`，后者核对 `stopAllDecision`。已换题或重开的任务不会被先前的请求停止。普通指导不换委托版本。
- 外部 `math_project stop` 指定 `researcher` 只停一人，省略则请求停止本项目所有 Worker。`math_goal stop` 还停止调度。`force: true` 要求立即终止，仍需核实清理结果。
- `complete` 由现任 Main 判断。服务核实完成事实和基座有效性。记录研究结题与外部 `finalize` 选择主结果是两个操作。

## 恢复前查哪份记录

对同一 `projectId` 分别查 `math_project status` 和 `math_goal status`。[项目记录](../../packages/hana-math/project/store.mjs)的 `main` 决定现任；Goal 的 `main` 只是调度快照，Goal 自己保存状态、预算、待审事项和调度代次。两份会话 ID 不同，先查交接，不要互相覆盖。

1. **核对原停止范围。** `workerStop` 是当时的回执，`requested` 不等于结清。看 `workerStopReconciliation.targets`，按 `workerStopScope` 固定的停止代次、`workerId` 和 `runId` 逐项查。[运行观察器](../../packages/hana-math/project/worker-control.mjs)允许用已提交的新 Main 核对项目身份，但不能拿现在的 `lastRun` 替代旧目标。
2. **判断是否重启过。** 进程内普通暂停可带着在途任务恢复。重启后按需加载历史，若显示 `historicalDeferred`，恢复时 `recoveryReadiness` 还会核对现任会话、其他运行、核验、写入和清理。旧范围结清不代表全项目就绪。恢复 Main 不重启旧 Worker。已保存的派工模型在实际启动时检查，不因闲置成员的模型离线阻止恢复。
3. **先诊断再修复。** Worker 正常结束且证据齐全会自动结清。持续阻塞先查 `doctor`，外部助手可用 `math_project reconcile_runs` 的 `inspect` 检查原运行。`apply` 和 `recheck` 可能取消调度、终止会话或判任务失败，只用于明确授权的异常修复。

外部助手通过 `creator` 鉴权后，可在 `math_project doctor` 的 `runs` 中按 `runId` 查退役成员的原罗马名及 [Worker 工具失败](../../packages/hana-math/research/worker-failures.mjs)。`workerToolFailures` 随运行记录保存，保留最近 32 次已绑定的调用失败。按 `assignmentVersion`、调用时间 `at`、工具、操作和错误码核对。读取意见或因待审而无法交卷、再提交时，只关联本委托的 `submissionId`。`verificationState` 是调用当时的状态。换题前的提交显示 `assignment-mismatch`，证据不足显示 `unknown`。旧记录缺失、宿主在绑定前拒绝、异常退出前尚未保存的调用都不能据此推断。Main 和应用全局统计不提供这些明细。

## 何时换 Main

普通 `math_goal resume` 沿用现任。新 Main 可用 `math_team_goal resume`，旧 Main 可用 `math_goal_main resume` 自行恢复，但不能重设预算。只有外部操作者明确要换任主课题 Main 才传 `newMain: true`。[换任流程](../../packages/hana-math/project/main-handoff.mjs)先暂停活动 Goal，`mainRebind` 记录候选；Project 一起保存新 `main` 和 `mainHandoff` 才生效，随后才恢复原 Goal。`projectId`、`goalId` 和工作区都不变。旧 Main 不能再派工，已受理工作按原任务结算。

如果换任中断，从 `math_goal status` 判断下一步。创建候选的结果不明，先查原请求，不能靠再换一次来重试。

- `mainHandoff.state` 为 `committed` 表示已换任、调度尚未跟上。排除阻塞后只用普通 `resume` 续接。换任和历史恢复未另传预算时保留已用额度；同一进程内，外部操作者普通恢复会重置已有的自动续行计数。
- `aligned` 表示绑定已一致。此时若 `workerStop.state` 为 `unknown`，仅在非历史恢复、交付已结清且无需补发唤醒时，才可通过实时就绪检查解除这项阻塞。
- `active` 只表示调度已开，宿主 `accepted` 不证明 Main 已执行。交接中 `mainDelivery.state` 为 `unsettled` 时不要重发。若已受理的审查中断，只有 Goal 已停止、交付为 `interrupted` 且 `recovery: "new-main"` 才可请求换任，还要核对旧 Main 空闲、队列为空和 Worker 结清。未完成的审查留给新 Main，不代为确认。

## 换工作区还是开新题

外部助手用 [fork_project_from_proof](../../packages/hana-math/workflow-tools.mjs) 从主课题派生。新项目不继承来源授权，只能先建项，再单独授权和启动。工具的严格 Schema 要求所有键都出现；未使用的可空字段显式传 `null`，省略键会在选择来源前被拒。下表仅列三个来源字段，其他字段仍按模式填写，见[严格参数测试](../../tests/project-succession-phase4.test.mjs)。

| 来源 | `sourceArtifactId` | `sourceBranchId` | `seedRootFactIds` |
|---|---|---|---|
| 当前规范证明 | `null` | `null` | `null` |
| 指定证明版本 | 版本 ID | `null` | `null` |
| 从分支提取不可变快照 | `null` | 分支 ID | 非空的根 Fact ID 数组 |

分支提取不改规范指针。[派生服务](../../packages/hana-math/project/succession.mjs)在提交前复查 `currentValidity.status === 'valid'`。已有版本可引用仅被剪枝的依赖并返回 `prunedDependencyFactIds`；分支新提取仍须活动事实。

- `supersede_goal` 继续同一数学问题，须 `confirmSupersede: true`。源 Goal 不能处于活动态，Worker 与 Core 须结清，也不能有运行或校验中的精炼任务。新项目继承 `goalLineageId`，递增工作区代次 `workspaceGeneration`。启动时另建 Goal，不沿用旧 `goalId` 或调度代次。下钻子项目不参与换代。
- `derive_new_goal` 必填 `newProblem`，从第一代建立独立谱系，不替换源项目。

新项目先在 `staging` 准备新 Main 和工作区。[Core](../../engine/src/hana_math_engine/subproject.py) 挂载完整只读证明闭包，保留依赖边、术语和引文，中间引理可直接引用。挂载失败查 `FORK_SEED_MOUNT_*` 和 `coreCode`，不要当成宿主错误。

同一谱系只能有一个现役工作区。换代的唯一提交点是[原子替换谱系文件](../../packages/hana-math/project-lineage-service.mjs)：提交前旧项目仍是现役，提交后以新的 `activeProjectId` 为准。崩溃后据此对账，不按两份项目记录的更新时间选现役。重试沿用原参数和幂等键。服务层回退须显式确认，新代已静止且无新增非基座事实。

## 基座有错时

旧代 `superseded` 禁止恢复研究、派工、精炼和剪枝写入；仍可查图、导出证明、用有效版本写论文或派生新题，也允许正式纠错。

派生项目通过服务方法 `invalidateProjectSeed` 调用 Core 的 `seed_invalidate`，记录理由，标记本地基座及下游影响。检查返回的 `sourceAlert` 确认复核告警是否送达。告警不改源图，由源项目 Main 复核后决定是否 `fact_revoke`。下游刷新时[逐跳核对来源](../../packages/hana-math/seed-provenance.mjs)，撤销会阻断依赖该事实的结题和派生；来源不可查则报告 `source_unavailable`，不能当作已撤销。

## 定向回归

在仓库根目录按改动选跑，使用合成项目：

```sh
node --test tests/project-assistant-access.test.mjs tests/horizons-dialogue.test.mjs
node --test tests/researcher-host.test.mjs tests/project-service.test.mjs tests/main-goal-worker-integration.test.mjs tests/phase5-wave5c-stability.test.mjs
node --test tests/project-succession-phase*.test.mjs tests/revocation-precedence-phase0.test.mjs
```
