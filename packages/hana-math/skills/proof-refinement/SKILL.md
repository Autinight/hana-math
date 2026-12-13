---
name: proof-refinement
description: Run isolated, reversible Proof Refinement workflows on non-active Hana Math projects using start_refinement, submit_refinement_review, decide_refinement_review, and math_proof_refinement. Use whenever the user asks to simplify a proof, bypass an intermediate lemma, consolidate lemmas, rebuild a proof chain, inspect refinement branches/tasks, submit a candidate refined proof for review, or finalize a creator-confirmed merge/alternative decision.
---

# Hana Math Proof Refinement 证明精炼操作指南

Proof Refinement 用于在**不修改原 Goal、不污染原 Global Memory、不破坏旧 Fact 与历史 Proof Artifact** 的前提下，围绕某份已验证基线 Proof Artifact 建立隔离精炼分支，探索更简洁、更自然的替代证明路径，并在重算新闭包 $\operatorname{Cl}_{V_1}(R_{V_1})$ 时自然剔除不再需要的旧事实。

## 11 步标准证明精炼工作流

1. **确认项目处于非活跃态**：目标项目的原 Goal 必须处于 `paused` / `completed` / `stopped` 状态；若仍为 `active`，先按 `research-diagnostics` Skill 暂停原 Goal（`math_goal` 的 `pause` 动作）。
2. **确定基线 Proof Artifact**：默认使用项目 Canonical Proof Artifact，或显式指定有效基线 `baseArtifactId`（支持 $\ge 4$ 字符唯一短 ID）。若项目尚无 Canonical Artifact，向用户展示有效候选并确认。
3. **重启后安全历史核对**：若应用重启后触发 `PROJECT_HISTORY_UNCONFIRMED` 或 `PROJECT_WORKER_UNSETTLED`，高层工具 `start_refinement` 会先只读执行 `reconcile_runs(mode: "inspect")`，仅当所有历史运行均已安全终结（`allSettled: true`）时才自动 `apply`；若仍有未终结运行，立即返回 `WORKFLOW_USER_DECISION_REQUIRED` 交由用户拍板，绝不静默中止活跃任务。
4. **创建或复用隔离精炼分支**：通过 `start_refinement`（推荐）或底层 `math_proof_refinement`（`branch_create`）创建绑定到基线 Artifact 的分支；建议始终传入 `idempotencyKey` 以保证重试与崩溃恢复零重复。
5. **创建精炼任务与数学约束**：选定精炼类型 `replace` / `bypass` / `consolidate` / `rebuild`；若需指定 `forbidFactIds` / `preserveFactIds` / `preferredMethods` / `excludedMethods` 或轮次预算，可使用底层 `math_proof_refinement`（`task_create`）。
6. **分层上下文阅读（L0–L4）**：精炼分支默认只暴露基线闭包内的事实，可通过 `math_proof_refinement` 的 `context_layer` 按需读取 `L0`–`L4`，避免将原项目上百条无关事实灌入上下文。
7. **按需显式引入域外事实**：精炼 Worker 严禁直接引用闭包外的 Fact ID；确需借用原项目其他已验证事实时，必须先通过 `math_proof_refinement`（`import_facts`）显式引入并自动补全其传递前置闭包。
8. **运行隔离精炼 Worker**：由 `start_refinement` 或 `math_proof_refinement`（`run_worker`）启动隔离 Worker。新证明必须经独立 Verifier 严格验证后才可入图；验证审计独立落盘于分支目录，原项目 Global Memory 保持零写入。
9. **检查候选事实与无环性**：等待 Worker 交卷并确认全部新事实已通过 Verifier 验证，且未引入循环依赖或未确认的新假设。
10. **预检并提交候选审核（`review_ready`）**：调用 `submit_refinement_review`（或 `math_proof_refinement` 的 `prepare_review`），传入候选根事实 `candidateRootFactIds`（多根 `goal_proof` 须准确指定 `concludingFactId`，存在节点替换时传入 `replacementMap`）。后端在进入 `review_ready` 前会完整执行同源 `evaluateGoalCoveragePreflight`、全联合图防环、`forbid`/`preserve` 传递检查与 Diff 计算，并生成不可篡改的 `reviewId` 与 `reviewDigest`。
11. **创建者显式确认边界（看板纯只读、全部变更归 Agent）**：
    - **项目内部自主角色（Main / Worker）与 `math_proof_refinement` 工具严禁自动合并、自动切版或修改 Canonical Pointer**（调用 `task_transition` 传入 `merged` / `saved_alternative` 会被后端硬拒绝 `REFINEMENT_MERGE_REQUIRES_USER_APPROVAL`）。
    - 左侧 **Σ「研究看板」→「Proof Refinement」** 仅提供只读观测（Proof Diff、自然精简列表与 Refinement Graph 叠加），不放写表单或操作按钮。
    - 提交审核成功后，向用户简洁汇报 `reviewId`、精简指标（`metrics`、`prunedCount`）与核心数学变化；**获得用户明确授权后**，在创建者会话中调用 `decide_refinement_review`（携带 `confirm: true` 与精确 `reviewId`）执行 `merge_promote`（合并并提升规范版）、`save_alternative`（另存备选版本）、`continue`、`pause` 或 `abandon`。
    - 最终合并时后端会在锁内重新校验 `reviewDigest`、实时 Core 闭包、撤销状态与谱系基线，确保用户确认的版本与实际发布的版本逐比特一致。

## 高层标准调用示例

### 1. 一键启动精炼（分支 + 任务 + 隔离 Worker）

优先使用窄参数高层工具 `start_refinement`（仅 7 个参数，原生满足递归 Strict Schema，支持短 ID 与幂等键）：
```json
{
  "projectId": "project-example-001",
  "baseArtifactId": "pa-0123456789ab",
  "objective": "Eliminate redundant intermediate lemma via direct geometric estimate.",
  "workerTask": "Prove the main statement directly from the baseline boundary assumption without using spectral bounds.",
  "type": "bypass",
  "idempotencyKey": "workflow-refine-example-001",
  "detail": "summary"
}
```
- `baseArtifactId` 可传 `null` 以默认采用当前 Canonical Proof Artifact。
- `detail` 默认 `"summary"` 返回紧凑回执；需要完整分支/任务/运行对象时传 `"full"`。

### 2. 预检并提交候选证明进入看板审核

Worker 产出已验证候选事实后（示例中的 `d0fb9ec26403982b` 为 Python Core 对合成规范事实 `problem_id="project-example-001"`、`statement="Main Theorem on Synthetic Domain."`、`proof="Complete synthetic proof."`、`predecessors=[]` 计算得到的真实内容寻址 ID），使用窄参数高层工具 `submit_refinement_review`：
```json
{
  "projectId": "project-example-001",
  "branchId": "rb-0123456789ab",
  "taskId": "rt-0123456789ab",
  "candidateRootFactIds": ["d0fb9ec26403982b"],
  "concludingFactId": "d0fb9ec26403982b",
  "replacementMap": null,
  "detail": "summary"
}
```
- 成功返回 `status: "review_ready"`、`reviewId`、`reviewDigest` 与 `requiresUserApproval: true`。
- 向用户汇报 `reviewId` 与 Proof Diff 指标并获得显式授权后，在创建者对话中调用 `decide_refinement_review` 执行最终决议（`merge_promote` / `save_alternative` / `abandon` 必须传 `confirm: true`，其中前两者须绑定精确 `reviewId`）：
```json
{
  "projectId": "project-example-001",
  "taskId": "rt-0123456789ab",
  "decision": "pause",
  "reviewId": null,
  "reviewDigest": null,
  "promoteCanonical": null,
  "confirm": null,
  "reason": "Pause pending user review of the proof diff.",
  "detail": "summary"
}
```

### 3. 底层精细查询示例（分页与字段裁剪）

需要按关键字过滤、投影字段或分页查询精炼分支时，使用底层 `math_proof_refinement`（Strict Schema 下未用可选字段显式传 `null`）：
```json
{
  "action": "branch_list",
  "projectId": "project-example-001",
  "baseArtifactId": null,
  "branchId": null,
  "taskId": null,
  "name": null,
  "objective": null,
  "type": null,
  "constraints": null,
  "taskBudget": null,
  "factIds": null,
  "toStatus": null,
  "status": null,
  "reason": null,
  "handoff": null,
  "layer": null,
  "query": null,
  "fields": ["branchId", "name", "status"],
  "cursor": null,
  "limit": 10,
  "searchKind": null,
  "kind": null,
  "claim": null,
  "detail": null,
  "workerId": null,
  "workerTask": null,
  "runId": null,
  "timeoutSeconds": null,
  "model": null,
  "thinkingLevel": null,
  "force": null,
  "targetStatement": null,
  "concludingFactId": null,
  "replacementMap": null,
  "commentary": null,
  "outcome": null,
  "confirmRevoke": null,
  "idempotencyKey": null
}
```

## 发现原证明疑错的处置流程

若精炼过程中发现原基线证明存在数学漏洞，必须立即调用 `math_proof_refinement` 的 `report_error` 冻结分支并提交证据；严禁擅自撤销旧事实。仅由项目创建者（用户）核查后通过 `resolve_error`（`no_error` 或显式 `confirmed_error` + `confirmRevoke: true`）裁决。
