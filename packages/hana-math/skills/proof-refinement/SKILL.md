---
name: proof-refinement
description: Plan refinement of current independent results even on active Hana Math projects; run isolated refinement only when idle using start_refinement, submit_refinement_review, decide_refinement_review, and math_proof_refinement. Use whenever the user asks to simplify a proof, bypass an intermediate lemma, consolidate lemmas, rebuild a proof chain, inspect refinement branches/tasks, submit a candidate refined proof for review, or finalize a operator-confirmed merge/alternative decision.
---

# Hana Math Proof Refinement 证明精炼操作指南

Proof Refinement 用于在**不修改原 Goal、不污染原 Global Memory、不破坏旧 Fact 与历史 Proof Artifact** 的前提下，围绕某份已验证基线 Proof Artifact 建立隔离精炼分支，探索更简洁、更自然的替代证明路径，并在重算新闭包 $\operatorname{Cl}_{V_1}(R_{V_1})$ 时自然剔除不再需要的旧事实。

## 角色分工与权限收口

- **外部助手（包括 Director）**：负责发起精炼（`start_refinement`）、授权 Paper Studio 精炼提案（`math_paper(authorize_proposal)`，授权后自动召唤 `refiner`）、只读观测（`branch_list` / `branch_get` / `task_list` / `task_get` / `context_layer`）、依用户或 Director 的独立决定执行后续操作（`decide_refinement_review`），以及必要时应急停止（`stop_worker`）或裁决原证明疑错（`resolve_error`）。外部助手严禁直接派工 Worker 或绕过 `refiner` 执行分支写操作（会被后端硬拒绝 `REFINEMENT_ORCHESTRATOR_ONLY`）。
- **精炼主编（`refiner` 会话）**：唯一创建并执行定向精炼任务的专用角色（由 `start_refinement` 或 Paper Studio `authorize_proposal` 召唤，首页可见，可在 Math 设置中独立配置模型与头像，未单独配置时自动继承 `main` 模型）。拥有只读项目视野（`fact_*` / `gm_search` / `gm_recent` / `gm_get`）与绑定分支内的精炼执行权限，但**无扩张权限**（不可建子目标、不可写 Global Memory、不可自行合并），收敛后通过 `submit_refinement_review` 提交审核；若用户在 `refiner` 对话中继续给反馈，`refiner` 可直接再派 Worker 并重新提交审核。
- **研究主控（`main` 会话）**：不创建精炼任务。用 `fact_frontier` 找末端，按需用 `fact_closure`、`fact_diff` 比较路线。从单个或多个非基座末端调用 `fact_prune_preview`。受阻时，`review_tips` 只供复评，不是可剪清单。核对 `prunable`、共享前件、受影响子目标和在途工作，再用 `fact_prune` 归档选定的封闭分支。一次最多 64 条，超限先剪末端再预览。`replaced_by` 迁移子目标引用。`fact_pruned_search` 和 `fact_unprune` 可查找并恢复 Fact，不回退子目标。研究剪枝无须人工审批。
- **精炼 Worker（复用 `worker` 角色与冷启动 `verifier`）**：执行精炼任务时自动隐藏 `gm_*` 与 `math_subgoal_read` 工具，仅面向当前分支闭包内事实与 `fact_submit` 工作。

## 仅准备独立成果的计划

外部助手（含 Director）可调用 `math_proof_refinement`。Main 与 Refiner 不能保存、读取或启动计划。

- `plan_save`：传完整 `projectId`、`baseArtifactId`、`name`、`objective`、`type`，可附 `contentHash`（已知时应传）、`workerTask`（默认同目标）、`constraints`、`taskBudget`。仅接受当前成果族中有效的 `independent_result`。系统固定项目代际、版本与内容哈希，返回 `planId`。相同内容重复保存返回同一 ID；修改内容另存。原 Goal 即使 `active` 也无需暂停，不创建分支、占槽或唤醒任何角色。只要求规划时到此为止。
- `plan_get`：用完整 `projectId` 与 `planId` 读回原计划。可重发相同的 `plan_save` 找回仍有效的计划。读回历史内容不代表仍可执行。
- `plan_start`：明确需要执行时，先确认原 Goal 非活跃、在途 Worker 已结清，再传 `projectId` 与 `planId`。同一计划重试只启动一次，无需另传幂等键。若已换代、版本变更或基线失效，核对新版本后另存计划，不自动改用规范版。成功后从下方第 5 步继续，审核与切版要求不变。

## 11 步标准证明精炼工作流

1. **执行前确认项目处于非活跃态**：定向精炼（`start_refinement` / Paper Studio `authorize_proposal`）要求目标项目的原 Goal 处于 `paused` / `completed` / `stopped` 状态；若仍为 `active`，先按 `research-diagnostics` Skill 暂停原 Goal（`math_goal` 的 `pause` 动作）。
2. **确定精炼基线**：用户指定版本时传 `baseArtifactId`（支持至少 4 个字符的唯一短 ID）。否则传 `null`，优先使用规范版。项目已结项、只有一个结项 Fact 且没有任何证明版本时，直接调用 `start_refinement`。系统从该 Fact 提取完整证明作为基线，不设置规范版。若返回 `REFINEMENT_NO_CANONICAL_ARTIFACT`，向用户展示有效候选并确认。
3. **等待正在运行的 Worker 结束**：暂停 Goal 不会主动停止 Worker。运行结束且证据充分后，系统自动结清。重启恢复时，系统按需只读核对历史记录。若仍有阻塞，按 `research-diagnostics` 查看状态并报告缺失的证据，不要盲目中止任务或改写未决结果。
4. **启动精炼**：用 `start_refinement` 并指定 `idempotencyKey`，或通过 `math_paper(authorize_proposal, authorized: true)` 授权论文提案。`started` 表示宿主已接收指定会话的消息。明确拒收时，沿用原键、计划 ID 或提案 ID 重试。投递未知时，查已有任务及 Refiner 会话；确认没有投递后可对原任务执行 `continue`。
5. **精炼任务与数学约束**：选定精炼类型 `replace` / `bypass` / `consolidate` / `rebuild`；`refiner` 可按需通过 `math_proof_refinement`（`task_create`）补充 `forbidFactIds` / `preserveFactIds` / `preferredMethods` / `excludedMethods` 或轮次预算。
6. **分层上下文阅读（L0–L4）**：精炼分支默认只暴露基线闭包内的事实，`refiner` 可通过 `math_proof_refinement` 的 `context_layer` 按需读取 `L0`–`L4`，避免将原项目上百条无关事实灌入上下文。
7. **按需显式引入域外事实**：精炼 Worker 严禁直接引用闭包外的 Fact ID；确需借用原项目其他已验证事实时，由 `refiner` 先通过 `math_proof_refinement`（`import_facts`）显式引入并自动补全其传递前置闭包。
8. **调度精炼 Worker**：`refiner` 用 `run_worker` 派工，按 `taskBudget.maxWorkers` 控制当前任务的并发数（1–4，默认 2）。用 `task_get` 查看 `task.activeWorkerRuns`，用 `stop_worker` 加 `runId` 停止指定运行。名额满时等待 Worker 退出唤醒。新证明由独立 Verifier 核验后入图，审计保存在分支目录。
9. **检查候选事实与无环性**：`refiner` 收到 Worker 交卷或退出唤醒后，核对全部新事实已通过 Verifier 验证且未引入循环依赖或未确认的新假设。
10. **预检并提交候选审核（`review_ready`）**：由 `refiner` 调用 `submit_refinement_review`（或 `math_proof_refinement` 的 `prepare_review`），传入候选根事实 `candidateRootFactIds`（多根 `goal_proof` 须准确指定 `concludingFactId`，存在节点替换时传入 `replacementMap`）。后端在进入 `review_ready` 前会完整执行同源 `evaluateGoalCoveragePreflight`、全联合图防环、`forbid`/`preserve` 传递检查与 Diff 计算，并生成不可篡改的 `reviewId` 与 `reviewDigest`。
11. **审核与最终决议分开执行**：
    - **项目内部自主角色（`refiner` / `Worker`）与 `math_proof_refinement` 工具严禁自动合并、自动切版或修改 Canonical Pointer**（调用 `task_transition` 传入 `merged` / `saved_alternative` 会被后端硬拒绝 `REFINEMENT_MERGE_REQUIRES_USER_APPROVAL`）。
    - 左侧 **Σ「研究看板」→「Proof Refinement」** 仅提供只读观测（Proof Diff、自然精简列表与 Refinement Graph 叠加），不放写表单或操作按钮。
    - 核验与提交不需要用户确认。审核成功后，向用户简洁汇报 `reviewId`、精简指标（`metrics`、`prunedCount`）与核心数学变化，然后结束。不要询问是否同意，不合并、不切版。
    - 用户或 Director 另行作出决定后，由外部助手调用 `decide_refinement_review`（携带 `confirm: true` 与精确 `reviewId`）执行 `merge_promote`（合并并提升规范版）、`save_alternative`（另存备选版本）、`continue`（自动唤醒 `refiner` 继续精炼）、`pause` 或 `abandon`。
    - 最终合并时后端会在锁内重新校验 `reviewDigest`、实时 Core 闭包、撤销状态与谱系基线，确保选定的版本与实际发布的版本逐比特一致。

## 高层标准调用示例

### 1. 一键启动精炼（创建分支/任务 + 召唤 `refiner` 会话）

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
- 首次自动提取后重试时，保持原参数和幂等键不变。若该自动基线仍是唯一版本且与结项记录一致，系统会复用它。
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
- 原文一致或基线为独立成果时，预检通过直接返回 `status: "review_ready"`、`reviewId`、`reviewDigest`、`requiresUserApproval: false` 与 `mergeRequiresExplicitDecision: true`。
- 若目标证明的候选结论与目标异文，先返回 `pending: true`、`status: "verifying_coverage"`、`requiresUserApproval: false`。`coverageTaskId` 是本轮核验的宿主任务 ID，不是精炼 `taskId`。等待结果送回当前会话，不要重复派工或请用户批准。独立 Verifier 只检查新结论能否单独推出原目标，允许更强结论，不得改写目标。核验成功并重检通过后，才返回 `review_ready`、审核 ID、摘要和精简指标。
- 核验未通过时，核对量词、假设与定义，修正结论并重新提交。人工同意不能替代核验。若重启等导致凭证失效，只需由 Refiner 重新提交同一候选，不必重跑精炼；报告结果后结束。
- 以下是独立的后续操作，不是交付审核结果的一部分。用户或 Director 另行作出决定后，由外部助手调用 `decide_refinement_review` 执行最终决议（`merge_promote` / `save_alternative` / `abandon` 必须传 `confirm: true`，其中前两者须绑定精确 `reviewId`）：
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
  "contentHash": null,
  "planId": null,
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

若精炼过程中发现原基线证明存在数学漏洞，必须立即调用 `math_proof_refinement` 的 `report_error` 冻结分支并提交证据；严禁擅自撤销旧事实。由用户或 Director 核查后通过 `resolve_error`（`no_error` 或显式 `confirmed_error` + `confirmRevoke: true`）裁决。
