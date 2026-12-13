---
name: research-diagnostics
description: Diagnose Hana Math project health, reconcile post-restart historical runs safely, pause active Goals before refinement, and recover from structured five-category tool errors using math_project and math_goal. Use whenever a tool returns recoverable_state, user_decision_required, PROJECT_HISTORY_UNCONFIRMED, PROJECT_WORKER_UNSETTLED, or REFINEMENT_PROJECT_GOAL_ACTIVE.
---

# Hana Math 诊断与结构化错误恢复指南

当研究项目、证明精炼或论文工具返回结构化错误时，切勿盲目重试或猜测内部实现——严格读取 `error.category`、`error.retryable` 与 `error.recovery` 字段并按规程处理。

## 五分类结构化错误处置矩阵

| `error.category` | 含义 | 标准动作 |
| --- | --- | --- |
| `invalid_input` | 参数缺失、格式不符、短 ID 歧义（`ID_AMBIGUOUS`）或非法游标 | 根据 `error.message` / `error.details.candidates` 修正参数后重试，不要重复原错参 |
| `recoverable_state` | 可通过确定性前置动作解除的状态阻断（如重启后历史未确认、Goal 仍活跃、审核过期） | 优先遵循 `error.recovery` 给出的推荐工具与动作，完成后再重试原业务（携带同一 `idempotencyKey`） |
| `permission_denied` | 角色权限或会话绑定不匹配（如非创建者调用受限动作） | 向用户说明权限边界，切换到对应授权会话或引导用户在界面操作 |
| `user_decision_required` | 涉及数学决策或破坏性影响，必须由人拍板（如未终结的历史运行、缺少规范证明、看板合并确认） | 停止自动写入，向用户展示 `error.details` 中的候选项或影响范围，等待明确指令 |
| `internal_error` | Host、存储或 Core 异常（已脱敏，不含宿主私有路径） | 仅在 `retryable: true` 时有界重试；持续失败时运行只读 `doctor` 并汇报错误码 |

## 安全诊断与恢复步骤

### 1. 只读健康检查（优先单步执行）

排查项目、Goal、运行记录与 Core 状态时，调用 `math_project`：
```json
{
  "action": "doctor",
  "projectId": "project-example-001"
}
```
- `doctor` 严格只读，不会修改磁盘状态、不会重启 Goal，也不会终止运行中的 Worker。

### 2. 重启后历史运行核对（先 `inspect`，绝不盲目 `apply`）

遇到 `PROJECT_HISTORY_UNCONFIRMED` 或 `PROJECT_WORKER_UNSETTLED` 时，先只读检查，调用 `math_project`：
```json
{
  "action": "reconcile_runs",
  "projectId": "project-example-001",
  "mode": "inspect"
}
```
- 若返回 `allSettled: true`，说明所有历史运行均已终结，可安全调用 `reconcile_runs`（`mode: "apply"`）结算历史状态，再重试原操作。
- 若返回 `allSettled: false`，说明仍有运行中或状态不明的 Worker；**必须向用户汇报具体 `runs` 列表，等待用户确认后再决定是否停止或核对**。

### 3. 精炼前安全暂停活跃 Goal

当发起证明精炼返回 `REFINEMENT_PROJECT_GOAL_ACTIVE` 时，在获得用户同意的前提下暂停原 Goal，调用 `math_goal`：
```json
{
  "action": "pause",
  "projectId": "project-example-001"
}
```
- 暂停后原 Goal 进入 `paused` 状态（已有进度完全保留），即可安全启动证明精炼。

## 幂等安全重试原则

- 对高成本写操作（`start_refinement`、`create_paper_from_artifact`、`math_paper(create)`、`branch_create`、`task_create`、`run_worker`、`start`、`assign`、`propose_refinement`），重试时务必复用**完全相同的 `idempotencyKey` 与请求参数**。
- 若修改了请求参数却沿用旧键，后端会返回 `IDEMPOTENCY_KEY_CONFLICT` 以防止静默覆盖；此时若确认是全新意图，请生成新的 `idempotencyKey`。
