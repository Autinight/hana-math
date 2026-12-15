---
name: research-studio
description: Create, list, filter, inspect, pause, and monitor Hana Math mathematical research projects and Goals using math_project and math_goal. Use whenever the user asks to start a new math research project, check project progress, list or search projects, pause/resume a Goal, switch research modes, or manage project workers and references.
---

# Hana Math Research Studio 助手操作指南

Research Studio 用于管理自主数学研究项目（Fact Graph、Subgoal DAG、异构多 Worker 与受控 Goal 调度）。

## 核心规则（务必遵守）

1. **创建前检查角色与偏好**：首次创建研究项目前，调用 `math_context` 检查角色模型配置，并可调用 `math_project` 的 `operator_read` 读取默认研究偏好。
2. **外部助手不直接启动 Worker**：`math_project` 的 `create` 默认自动启动 Goal（`startGoal: true`）并由项目绑定的 Main 自主调度 Worker；研究过程中 `Main` 拥有只读图运算与剪枝闭环（`fact_frontier` / `fact_closure` / `fact_diff` / `fact_prune_preview` / `fact_prune` / `fact_pruned_search` / `fact_unprune`），从末端按单条或成组预览，保留共享前件，按研究模式归档支线，普通助手和 Director **不要**手动调用 `math_assign`、`worker_models` 或 `start`。
3. **定向证明精炼交给 `refiner`**：对暂停/已完成项目的已验证 Proof Artifact 开展定向精炼时，通过 `start_refinement` 或 Paper Studio `authorize_proposal` 召唤专用精炼主编 `refiner` 执行（见 `proof-refinement` Skill），外部助手不直接派工精炼 Worker。
4. **写论文请走 Paper Studio**：完成研究或提取 Proof Artifact 后，使用 `create_paper_from_artifact` 或 `math_paper`（见 `proof-artifacts` 与 `paper-studio` Skill），不要使用已退役的旧版论文流程。
5. **善用列表过滤与字段裁剪**：查看大量项目时，优先使用 `query`、`fields`、`limit`、`cursor` 控制返回体积，避免刷爆上下文窗口。

## 常用操作与标准调用示例

### 1. 过滤、裁剪并分页列出研究项目

使用 `math_project`：
```json
{
  "action": "list",
  "query": "Synthetic",
  "fields": ["projectId", "title", "state"],
  "limit": 10
}
```
- 若返回 `hasMore: true`，可将 `nextCursor` 传入下一次调用的 `cursor` 继续翻页。
- 省略 `query` / `fields` / `limit` / `cursor` 时返回完整项目列表（向后兼容）。

### 2. 查询单个研究项目状态

使用 `math_project`：
```json
{
  "action": "status",
  "projectId": "project-example-001"
}
```
- 重点关注 `state`（`preparing` / `ready` / `unconfirmed`）、Goal 状态（`active` / `paused` / `completed`）、已验证事实数与各 Worker 最近交接状态。

### 3. 在项目中途切换研究模式

在任一普通助手会话或 Director 会话中使用 `math_project`，不必返回原聊天。建项用 `create` 的 `researchMode`。默认 `default` 允许多路探索，`focused` 集中攻坚并主动归档相对低价值的支线。

```json
{"action":"set_research_mode","projectId":"project-example-001","researchMode":"focused"}
```

恢复默认模式传 `default`。用 `status` 核对 `researchMode`。设置已保存不代表 Main 已经调整派工。不要停 Worker、重启 Goal 或自动恢复已剪枝的事实。Main 只能提供策略建议，不能自行切换。

### 4. 查询或控制项目 Goal 生命周期

查询 Goal 状态，使用 `math_goal`：
```json
{
  "action": "status",
  "projectId": "project-example-001"
}
```
- `math_goal` 的 `resume` 沿用现任 Main。仅明确换任时传 `newMain: true`。若已换任但 Goal 未恢复，先查 `status` 中的交接与停止记录，再用普通 `resume` 续接。不要重复换任或重建项目。`active` 不等于已送达。
- 需要对已完成或暂停的项目开展证明精炼时，必须确保 Goal 不处于 `active` 状态；若仍在运行，先调用 `math_goal` 暂停（`action: "pause"`）。
- `math_goal` 的 `complete` 仅验证事实存在性，不等于 Proof Artifact 提取或 Paper Studio 建稿。

### 5. 调整 Worker 派工名单

先用 `math_project` 的 `status` 查看全部槽位 `workers` 和可派工名单 `enabledWorkerIds`。普通助手或 Director 可用 `configure_workers` 替换整份名单，例如保留七个槽位、只让三位接新任务：

```json
{"action":"configure_workers","projectId":"project-example-001","workers":7,"enabledWorkerIds":["worker-1","worker-4","worker-7"]}
```

`workers` 是槽位总数（1–7），只能扩容。省略名单时保留原选择，新增槽位默认可用；显式名单也适用于新增槽位。`[]` 暂停全部新派工，恢复时传完整的非空名单。停用不暂停 Goal、不删除历史和私人记忆；已派未启动的任务保留到重新启用，已受理的任务照常交卷、核验和结算。

## 下游衔接

- 提取并管理独立或规范证明成果：参见 `proof-artifacts` Skill。
- 对已验证证明开展增量精炼与简化：参见 `proof-refinement` Skill。
- 诊断运行异常、重启后历史核对与结构化错误恢复：参见 `research-diagnostics` Skill。
- 从已验证证明成果起草 LaTeX 论文：参见 `paper-studio` Skill。
