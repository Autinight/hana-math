---
name: research-diagnostics
description: Diagnose Hana Math project health and persistent worker blockers, pause active Goals before refinement, and recover from structured five-category tool errors using math_project and math_goal. Use whenever a tool returns recoverable_state, user_decision_required, PROJECT_HISTORY_UNCONFIRMED, PROJECT_WORKER_UNSETTLED, or REFINEMENT_PROJECT_GOAL_ACTIVE.
---

# Hana Math 诊断与结构化错误恢复指南

当研究项目、证明精炼或论文工具返回结构化错误时，切勿盲目重试或猜测内部实现——严格读取 `error.category`、`error.retryable` 与 `error.recovery` 字段并按规程处理。

## 五分类结构化错误处置矩阵

| `error.category` | 含义 | 标准动作 |
| --- | --- | --- |
| `invalid_input` | 参数缺失、格式不符、短 ID 歧义（`ID_AMBIGUOUS`）或非法游标 | 根据 `error.message` / `error.details.candidates` 修正参数后重试，不要重复原错参 |
| `recoverable_state` | 当前状态阻止操作（如历史证据不足、Goal 仍活跃、审核过期） | 参考 `error.recovery` 排查原因。只读查询不会解除阻塞，待阻塞消失后再用同一 `idempotencyKey` 重试原业务 |
| `permission_denied` | 角色或任务归属不匹配（如普通助手直接调用 Main 的派工工具） | 按工具职责选择会话。普通项目管理不要求原建项会话 |
| `user_decision_required` | 涉及数学决策或破坏性影响，必须由人拍板（如缺少规范证明、看板合并确认） | 停止自动写入，向用户展示 `error.details` 中的候选项或影响范围，等待明确指令 |
| `internal_error` | Host、存储或 Core 异常（已脱敏，不含宿主私有路径） | 仅在 `retryable: true` 时有界重试；持续失败时运行只读 `doctor` 并汇报错误码 |

## 安全诊断与恢复步骤

### 1. 定位停止后未结清的 Worker

外部助手在 Hana 工具目录用 `tools(query: "math_project")` 搜索，按返回的完整工具名调用。不要把下文的逻辑名当作 `tools(tool: ...)` 的精确名称。读取随 App 提供的其他 Skill 时，使用当前会话列出的文件路径。

1. 只有项目短 ID 时，先用 `math_project` 查询 `{"action":"list","query":"短 ID","fields":["projectId","title","state"],"limit":5}`。核对标题和完整 ID，结果有歧义时不要写入。
2. 用 `math_goal`（Main 用 `math_goal_main`）查询 `status`，查看 `workerStopReconciliation.targets`。核对代次和 `runId`，不要用后续新任务替代被叫停的任务。若已 `settled`，不再修复该次停止。
3. 对持续阻塞的运行，外部助手用 `math_project` 单独调用 `{"action":"reconcile_runs","mode":"inspect","projectId":"完整项目 ID","runIds":["被叫停的运行 ID"]}`。检查 `blockers` 和 `missingEvidence`。这是只读检查，不会中止任务。

大项目不要在 `codemode` 中读取完整列表或全量项目状态再裁剪。返回值可能在裁剪前就触发 `CODEMODE_RESOURCE_LIMIT`。若 `doctor` 返回 `PROJECT_RECORD_TOO_LARGE`，也可按上述步骤定位。

### 2. 查看一般运行状态

Worker 结束且证据充分后，系统自动结清。重启恢复时，系统按需只读核对历史记录。若遇到 `PROJECT_HISTORY_UNCONFIRMED`、`PROJECT_RUN_HISTORY_UNCONFIRMED` 或 `PROJECT_WORKER_UNSETTLED`，Main 用 `math_project_main` 的 `status`，外部操作员用 `math_project`：
```json
{
  "action": "status",
  "projectId": "project-example-001"
}
```

### 3. 排查持续阻塞

若阻塞持续，单独运行只读的 `doctor`。Main 用 `math_project_main`，外部操作员用 `math_project`：
```json
{
  "action": "doctor",
  "projectId": "project-example-001"
}
```

报告具体阻塞项和缺失的证据。仅当异常持续且外部操作员明确要修复时，才使用 `math_project` 的 `recheck` 或 `reconcile_runs apply`。`recheck` 与 `reconcile_runs apply` 都可能终止会话或使任务失败；后者还可能把未完成核验的提交标为未收录。不要把它们当作恢复前的例行步骤。

### 4. 精炼前安全暂停活跃 Goal

当发起证明精炼返回 `REFINEMENT_PROJECT_GOAL_ACTIVE` 时，在获得用户同意的前提下暂停原 Goal，调用 `math_goal`：
```json
{
  "action": "pause",
  "projectId": "project-example-001"
}
```
- 暂停只停止 Main 的节拍，不会主动停止 Worker。若仍有运行中的任务，等待其结束并自动结清后再启动精炼。

## 幂等安全重试原则

- 对高成本写操作（`start_refinement`、`create_paper_from_artifact`、`math_paper(create)`、`branch_create`、`task_create`、`run_worker`、`start`、`assign`、`propose_refinement`），重试时务必复用**完全相同的 `idempotencyKey` 与请求参数**。
- 若修改了请求参数却沿用旧键，后端会返回 `IDEMPOTENCY_KEY_CONFLICT` 以防止静默覆盖；此时若确认是全新意图，请生成新的 `idempotencyKey`。
