# 核心架构重构：Phase 3 状态归属与 Phase 4 策略评审表

本文记录[核心架构重构工程计划](core-architecture-refactor.md)的阶段决策与当时的验证结果。**v1.0.47 复核后的实施范围和验收标准以[返工清单](core-architecture-rework.md)为准。** 实测基线为 `e53e8d4`（Phase 2）、`45f4a69`（Phase 3/4）、`76a7068`（Wave 5A）、`96f6103`（Wave 5B）、`d97938f`（Wave 5C）和 `13ecbf5`（Wave 5D）。

---

## 一、Phase 3.1：九行状态与判断归属清单

| # | 问题 | 权威记录与写入者 | 主要读取者与派生视图 | Phase 3.2 已收拢（等价） | 转交 Phase 4 / 缺陷清单（不等价） |
| --- | --- | --- | --- | --- | --- |
| 1 | Fact 位于何处，有无撤销、剪枝或内容变化？ | `context/projects/<pid>/shared/fact_graph/`（`facts/`、`_pruned/`、`_revoked/`、`revocation_log.jsonl`、`prune_log.jsonl`、`seeds.json`）。写入者：`engine/src/hana_math_engine/core/factgraph.py`、`engine/src/hana_math_engine/subproject.py` | Core：`research.py`、`graph_nav.py`、`proof_artifact.py`、`dashboard_factgraph.py`、`dashboard_memory.py`；App：`proof-artifact-service.mjs`、`project/succession.mjs`、`seed-provenance.mjs`、`refinement/decisions.mjs`、`research/run-execution.mjs`、`horizons/sources.mjs`。派生视图：`project/workspace-dashboard.mjs` 读缓存、`FactGraph.descendants` | 跨语言同夹具核对 `subproject.py:_compute_downstream_affected` 与 `seed-provenance.mjs:computeLocalDownstreamAffected`，以及 `proof_artifact.py:_load_revocation_reasons` 与 `seed-provenance.mjs` 撤销日志解析 | ① 4 处残余撤销优先级缺口（见下节 A1 补充）；② **A1 剩余剪枝策略**（`check_validity` / `succession` 接受 `_pruned/`，但 `restore` / `extract` / `assertClosureLiveOnDisk` / `readSeedReviewAlerts` 只认 `facts/`）；③ `FactGraph.revoke` 拒撤纯 `_pruned/` 事实；④ **A7** `descendants` $O(N^2)$ 重扫 |
| 2 | 现有证明的依赖是否仍有效？ | 不可变快照 `proof-artifacts/<pid>/artifacts/<aid>.json` + 原子提交索引 `proof-artifacts/<pid>/index.json`。写入者：`packages/hana-math/proof-artifact-service.mjs`（`extract`、`restore`） | `proof-artifact-service.mjs`（`evaluateCurrentValidity`、`factEvidence`、`assertClosureLiveOnDisk`）、Core `proof_artifact.py:check_validity`、`seed-provenance.mjs`、`horizons/integrity.mjs`。派生视图：`currentValidity` 读时动态计算、`horizons/alerts.mjs` 缓存闭包 | 复用 `project/primitives.mjs:isProjectSuperseded` | ① 宽松模式与严格模式（`requireProvenance: true`）检查顺序和字段覆盖不同；② `assertClosureLiveOnDisk` 放行 `source_unavailable`，`assertSourceArtifactClosureLiveOnDisk` 拒绝；③ **A8** `horizons/alerts.mjs` 分页前逐条重读全档 |
| 3 | 同一谱系的现役代际是哪一个？ | `research/lineages/<goalLineageId>.json`（`packages/hana-math/project-lineage-service.mjs` 原子写入） | `project/succession.mjs`、`project/store.mjs` 启动对账、`project/workspace-dashboard.mjs`、`horizons/sources.mjs`。派生视图：`project.json` 镜像字段与 `project/dashboard-catalog.mjs` 目录过滤 | `isProjectSuperseded` 收拢至 `packages/hana-math/project/primitives.mjs`，`proof-artifact-service.mjs` 与 `research/run-runtime.mjs` 共用 | 崩溃窗口（`commitSuccession` 后、重启对账前）内 `research/run-runtime.mjs:assertProjectNotSupersededOnDisk` 仅读 `project.json`；`horizons/sources.mjs` 直读 `lineages/*.json` |
| 4 | 哪些 Fact 可作为派生项目的基座？ | 源项目 `proof-artifacts/` + `fact_graph/`；子项目 `seeds.json`（V1/V2）与 `main/SEED_PROVENANCE.json`。写入者：Core `subproject.py`、App `project/succession.mjs`、`seed-provenance.mjs` | `project/succession.mjs:forkFromProof`、`assertSourceArtifactClosureLiveOnDisk`、`seed-provenance.mjs`、Core `subproject.py:seed_status`。派生视图：`project.json:seedSummary`、`seed-review-alerts.jsonl` | 跨语言下游影响计算已用同一合成图校验完全一致 | 分支派生（`sourceBranchId` 走 `extract` 仅认 `facts/`）与版本派生（`sourceArtifactId` 接受 `_pruned/`）存在不对称；`readSeedReviewAlerts` 将已剪枝源事实标为 `missing` |
| 5 | 当前 Main 是谁，Goal 是否正在调度？ | 现任绑定：`research/projects/<pid>/project.json`（`project/store.mjs`、`project/main-handoff.mjs`）；调度状态：`research/main-controls/<pid>.json`（`main-control-service.mjs`） | `main-control-service.mjs`、`project/main-handoff.mjs`、`project-main-session.mjs`、`project/access.mjs`。派生视图：`project/store.mjs:view`、看板目录 | 保留两层独立记录，避免回执覆盖现任 | **A4**：`main-control-service.mjs:resumeGoal` 在无历史 `mainHandoff` 时 `creatorOverride=true` 允许清除未知 `workerStop` / `send` 恢复，而存在已对齐的 `mainHandoff` 时 `creatorOverride=false` 拒绝恢复 |
| 6 | Worker 属于谁，具体运行是否结清？ | 槽位归属：`project.json`（`project/worker-slots.mjs`、`project/refinement-orchestration.mjs`）；运行事实：`research/runs/<runId>/run.json`（`research/run-store.mjs`、`research/run-execution.mjs`） | `worker-stop-reconciliation.mjs`、`main-control-service.mjs`（停止范围绑定）、`research/run-store.mjs`、`project/worker-slots.mjs`。派生视图：`worker.status`、`task.activeWorkerRuns` | 保持 `worker-stop-reconciliation.mjs` 作为跨模块结清入口 | ① **A3**：普通 `worker-slots.mjs:start` 超时后丢弃迟到带 `runId` 的失败回执且不写 `runOwnership`，精炼 `refinement-orchestration.mjs:run_worker` 在内层 `.catch` 中登记并补停；② `runSettlementState`、`jobUnsettled`、`isRunFullySettled` 三个结清谓词范围不一致 |
| 7 | 精炼决定是否已发布？ | 证明发布：`proof-artifacts/<pid>/index.json`（`proof-artifact-service.mjs:extract`）；精炼任务/分支/回顾：`proof-refinement/<pid>/`（`refinement/publish-coordinator.mjs`、`refinement/store.mjs`、`refinement/decisions.mjs`） | `refinement/review.mjs`、`refinement/decisions.mjs`、`project/refinement-orchestration.mjs`、`horizons/sources.mjs`。派生视图：`proof-refinement/<pid>/index.json`、内存 `coverageTickets` | Phase 2.3 已抽离 `refinement/publish-coordinator.mjs` 明确提交顺序与回退边界 | ① **A2a**：仅带 `verifierCoverageAttestation` 的 `merge_promote` 向 `extract` 传 `expectedContentHash`，无凭证合并与 `save_alternative` 允许审核后 `external_refs` 变化导致发布哈希漂移；② **A2b（P0）**：版本索引提交后 FP2–FP5 失败会导致备选重试重复建版/重复回顾，合并重试报 `REFINEMENT_BASELINE_CONFLICT` 或 `REFINEMENT_REVIEW_REQUIRED` |
| 8 | 某类会话能调用什么？ | 角色工具集：`research-bindings.mjs`、`project-main-session.mjs`、`refiner-session.mjs`、`explorer-service.mjs`、`paper-studio/paper-roles.mjs`；注册/校验/路由：`research-tools.mjs`、`tool-normalizer.mjs`、`workflow-tools.mjs`、`paper-studio/paper-tools.mjs`、`horizons/tools.mjs` | `project/access.mjs`、`project-service.mjs`、`research/run-execution.mjs`、Core `research.py:execute`。派生视图：`profile-service.mjs`、内存会话绑定表 | 收拢 `SPOOF_KEYS`（`tool-normalizer.mjs` -> `workflow-tools.mjs`）、`UNSAFE_TOOLS`（`prepared-tool-selection.mjs` -> `project-main-session.mjs` 与 `refiner-session.mjs`）、`MAIN_TOOLS`（`tool-normalizer.mjs` -> `project/primitives.mjs` 与 `research-tools.mjs`） | 见下节 Phase 3.3 实测工具矩阵（含 **A5** 与 4 处非等价权限/元数据分歧） |
| 9 | 论文计划是什么，当前稿件能否交付？ | `papers/<paperId>/paper.json`、`versions/<vN>/status.json`、`versions/<vN>/polish-plan.json`；三类独立证据：`builds/latest/summary.json`、`REFERENCE_LEDGER.json` + `citation-round-*.json`、`referee-round-*.json`。写入者：`paper-store.mjs`、`paper-tools.mjs`、`paper-compile-service.mjs` | `paper-review-schema.mjs:evaluateReadinessGate`、`paper-service.mjs`、`paper-dispatch.mjs`。派生视图：`DELIVERY_MANIFEST.md`、`paper-tools.mjs` 内存绑定 | 保持盲审（`texDigest`）、引文（`citationDigest`）、编译（`manuscriptDigest`）三类独立证据边界不变 | ① **A6**：`paper-store.mjs` 仅把计划写入 `polish-plan.json`，而 `paper-dispatch.mjs:start_polish`、`paper-service.mjs:deliver`、`paper-service.mjs:status` 全读 `status.polishPlan`（恒为 `undefined`/`null`）；② `paper-service.mjs:resume` 对打开中的 `polish` 版本绑定写死 `pipeline: 'draft'` |

---

## 二、Phase 3.3：工具矩阵对照实测结论

已由 `tests/phase3-ownership-and-tool-matrix.test.mjs` 对限时研究、持久项目和 10 个内置角色 + 外部助手执行验证。

### 只读与状态变更工具分界

- **明确标为 `sessionPermission.readOnly: true`（13 项）**：`fact_get`、`fact_graph_map`、`graph_neighbors`、`fact_frontier`、`fact_closure`、`fact_diff`、`fact_prune_preview`、`fact_pruned_search`、`gm_recent`、`gm_get`、`math_subgoal_read`、`math_worker_context`、`math_reference_read`。
- **纯只读但尚未声明 `sessionPermission.readOnly`（3 项）**：`fact_search`、`gm_search`、`search_arxiv_theorems`（以及 `math_horizons`、`math_context`、`paper_source_graph`、`paper_source_memory`）。
- **状态变更或混合读写（17 项核心研究/项目/精炼工具 + 论文/视野写工具）**：均未声明 `readOnly: true`；混合工具（如 `math_project`、`math_goal`、`math_subgoal`、`math_explore`、`math_proof_refinement`、`paper_file`）在内部按 `action` 区分只读与变更。

### 注册 / 可见 / 归一化 / 分发分歧清单

1. **A5a（限时研究 `math_assign` 带 `subgoalId: null` 被拒）**：Schema 声明 `subgoalId` 可为 `null`，持久项目 Main 放行；限时研究 Main 落入无项目校验分支，直接拒绝（`RESEARCH_TOOL_INVALID_INPUT`）。
2. **A5b（限时研究 Main 可见但分发拒绝的 8 项工具）**：`researchToolNames('main', { assign: true })` 向限时研究 Main 暴露并授权 `fact_frontier`、`fact_closure`、`fact_diff`、`fact_prune_preview`、`fact_pruned_search`、`fact_prune`、`fact_unprune`（7 项事实图工具）以及 `math_explore`，但 `research/run-execution.mjs:invoke` 全部以 `TOOL_NOT_ALLOWED` 拒绝。
3. **A5c（限时研究 Main `math_subgoal` 子项目动作）**：Schema 暴露全部 14 个动作，限时研究仅支持 7 个核心动作，其余 7 个子项目动作报 `INVALID_INPUT`。
4. **不可达动作 `math_proof_refinement({ action: 'branch_create' })`**：在注册表声明，但非 Refiner 被 `REFINER_ONLY_ACTIONS` 拒（`REFINEMENT_ORCHESTRATOR_ONLY`），Refiner 又被 `action !== 'branch_create'` 拒（`REFINER_TOOL_DENIED`）。
5. **精炼 Worker 剥离工具纵深缺口**：`REFINEMENT_STRIPPED_WORKER_TOOLS`（`gm_*`、`math_subgoal_read`）从 `setActiveTools` 移除，但 `research-bindings.mjs:authorize` 未按精炼态二次拦截，目前依赖 Python Core `research.py` 拒绝。
6. **`paper_ledger_update` 角色不匹配**：`paper-review-schema.mjs` 允许 `paper-editor` 提交 `user_accepted`，但 `PAPER_ROLE_APP_TOOLS['paper-editor']` 未包含该工具，`paper-tools.mjs` 以 `PAPER_TOOL_FORBIDDEN` 拒绝。
7. **过期别名残留**：`tool-normalizer.mjs` 仍保留未注册工具 `math_worker` 与 `math_subproject` 的归一化表项。

---

## 三、Phase 4：业务策略逐项定稿结论（已拍板）

按主计划开头三问逐项评估：**Q1 放行造成什么具体损害（实际场景）**、**Q2 给出哪些信息和操作后模型可自判/纠正/重试**、**Q3 误判是否越权、不可逆毁成果或产生无法确认/重复的副作用**。

### 1. A2b · 精炼发布中断恢复（P0，建议 Phase 5 首位实施）

- **实测基线**（`tests/proof-refinement-a2-baselines.test.mjs`）：FP1（版本索引前失败）可回滚并干净重试；FP2（版本索引后、回顾写入前）与 FP3（回顾后、任务保存前）重试时，`save_alternative` 重复建版且遗留孤儿回顾文件，`merge_promote` 因规范/家族头已切换报 `REFINEMENT_BASELINE_CONFLICT`；FP4/FP5（任务已写、分支或索引未写）重试报 `REFINEMENT_REVIEW_REQUIRED`。
- **三问评估**：
  - Q1：不做恢复或直接放行重跑会产生重复证明版本、孤儿回顾文件或将已发布任务永久卡死在 `review_ready`。
  - Q2：发布已提交后，只需把“该审核决定已写入哪个版本”作为权威回执，重试时补齐未落盘的回顾/任务/分支/索引记录即可。
  - Q3：涉及不可逆版本发布与指针切换，属于“可能产生重复副作用”的高风险区，必须由程序保证幂等收敛。
- **建议策略（保留确定性提交，改为幂等补全）**：
  - 在 `proofArtifacts.extract` 的 `refinementMetadata` 中持久化 `decisionIdentity: { reviewId, reviewDigest, decision }`（仅限精确匹配的 `branchId + taskId + reviewId + reviewDigest + decision`，不同决定或不同快照绝不复用）。
  - 在 `refinement/decisions.mjs:applyUserDecision` 锁内、先于 `task.status === 'review_ready'` / `checkLineageBaseline` / `coverageTickets` 检查，经 `publish-coordinator.mjs` 查找已提交的匹配版本；命中则不重新调用 `extract`，不回退后续已前进的指针，只幂等补齐缺失的 Discovery Review（按 `taskId + decision + publishedArtifactId` 去重）、Task、Branch（仅 `merge_promote`）和 Index。

### 2. A1 · 剩余剪枝策略 + 4 处残余撤销优先级缺口（P0/P1）

- **残余撤销缺口（属于 Phase 0 同一不变量，建议直接补齐）**：
  - `refinement/decisions.mjs:isFactPhysicallyRevokedOnDisk`、`research/run-execution.mjs` `math_worker_handoff`、`engine/src/hana_math_engine/dashboard_memory.py`、`horizons/sources.mjs:facts` 四处尚未按 `_revoked/` 优先于 `facts/`/`_pruned/` 处理。误放行会让已撤销事实混入交卷或逃过失效传播，应统一改为 `_revoked/` 优先。
- **A1 剩余剪枝策略（三问评估）**：
  - Q1：仅剪枝（未撤销）时，历史证明的数学依赖并未失效，`currentValidity` 为 `valid`，但 `proofArtifacts.restore()` 在提交锁内调用 `assertClosureLiveOnDisk` 仍因文件位于 `_pruned/` 而硬拒绝；直接撤销纯 `_pruned/` 事实也因 `FactGraph.revoke` 只查 `facts/` 而被拒。
  - Q2：向 Main / 创建者返回受影响的已剪枝 `factId` 列表及可选动作（保留剪枝切回历史版本 / 先 `fact_unprune` 再新提取 / 允许直接正式撤销已剪枝事实）。
  - Q3：剪枝属于研究路线策略，不证明数学结论错误。切回已有不可变历史证明不改写任何事实内容；新建证明（`extract`）或分支派生则可继续要求活动事实或显式恢复。
- **建议策略（区分四类操作，拆除不合理拒绝）**：
  1. **历史切版（`proofArtifacts.restore`）**：校验闭包文件在 `facts/` 或 `_pruned/` 且未在 `_revoked/` 且 SHA-256 与 `factDigests` 一致即可切回（与 `check_validity` 对齐），并在返回体中列出 `prunedDependencyFactIds` 提示。
  2. **新提取证明（`extract`）与分支派生（`sourceBranchId`）**：保留“仅接受活动事实”规则，但报错返回 `prunedFactIds` 与明确恢复操作（`fact_unprune`），由 Main/创建者决定是否恢复。
  3. **版本派生（`sourceArtifactId`）**：保持现状（接受 `_pruned/`），返回 `prunedDependencyFactIds` 说明。
  4. **直接撤销纯 `_pruned/` 事实（`FactGraph.revoke`）**：允许对仅在 `_pruned/` 中的事实执行正式撤销（移入 `_revoked/` 并级联标记下游），避免必须先 `unprune` 再 `revoke` 的反直觉绕行。
  5. **`readSeedReviewAlerts`**：将仅在 `_pruned/` 的源事实标为 `pruned` 而非 `missing`。

### 3. A2a · 精炼审核快照覆盖范围（P1）

- **实测基线**（`tests/proof-refinement-a2-baselines.test.mjs`）：审核后仅新增 `external_refs` 时，`Fact ID` 不变而 `contentHash` 变化；无覆盖核验凭证的 `merge_promote` 与 `save_alternative` 成功发布并出现“审核哈希与发布哈希不一致”，带 `verifierCoverageAttestation` 的 `merge_promote` 则以 `REFINEMENT_REVIEW_STALE` 拒绝。
- **三问评估**：
  - Q1：放行“审核后悄然变化的 `contentHash`”且不留差异记录，会导致“已确认审核快照”与“实际发布版本”失真；若变化的是正文或新增不当引用，用户未见变化即签发。相反，仅因书目排版变化而强制重跑数学 Verifier 会浪费算力。
  - Q2：明确区分**数学核心哈希（闭包内各 Fact ID + 挂载基座 `mountedSha256`）**与**完整发布快照哈希（含 `external_refs`、定义、标题与版本类型）**；当数学核心未变仅元数据漂移时，向决策者展示字段级差异（新增/变更的 `external_refs` 等），允许按原快照发布或确认差异后发布，不自动重跑数学 Verifier。
  - Q3：若数学命题/证明/前驱发生变化而复用旧结论会损坏数学成果（必须拒绝并重验）；若仅元数据变更，风险在于“用户确认对象失实”，通过绑定确认快照与展示差异即可可控处理。
- **定稿策略（统一严格绑定快照 + 展示具体差异，不造免复审豁免通道）**：
  - 统一 `merge_promote`（有/无覆盖凭证）与 `save_alternative` 的确认绑定语义：默认向 `proofArtifacts.extract` 传入 `expectedContentHash: review.candidateContentHash`，彻底消除“审核快照与实际发布不一致”。
  - 发生 `contentHash` 漂移时，统一拒绝并在错误详情中列出实际变化（哪些 Fact 的内容或 `external_refs` 发生了变化），由调用方重新执行 `prepare_review` 刷新确认摘要后再发布（只要数学 Fact ID 未变，刷新审核不会重跑数学 Verifier）。
  - `save_alternative` 将 `goal_proof` 存为 `independent_result` 时的预期版本类型差异，在提取前按目标类型校验内容，避免把类型转换误判为审核后漂移。

### 4. A3 · Worker 启动迟到回执与停止结算（P1）

- **实测基线**：普通 `worker-slots.mjs:start` 在 `bounded(30s)` 超时后丢弃迟到的带 `runId` 失败回执，且不写 `runOwnership`；精炼 `refinement-orchestration.mjs:run_worker` 则在内部 `.catch` 登记 `runId` 并触发补停。
- **三问评估**：
  - Q1：普通路径超时后若忽略迟到带 `runId` 的失败回执，`project.json` 仍记 `start.state = 'unknown', runId = null`，导致槽位永久挂死或误判可重派，产生重复运行或漏停旧运行。
  - Q2：将普通与精炼启动收敛到同一回执状态机，明确区分四态：`definite_rejection`（准入前拒，释放槽位）、`late_success`（超时后成功，登记并按 `stopRequested` 补停）、`late_failure_with_run_id`（超时后失败但已分配 `runId`，登记 `runs`/`runOwnership` 并补停清理）、`truly_unknown`（无 `runId`，保留原位不重派，提供只读诊断）。
  - Q3：误判会造成重复派工或误停其他运行，属于副作用控制域，应由程序统一保真。
- **建议策略（统一普通与精炼启动结算逻辑）**：
  - 抽取共用启动回执处理器供 `worker-slots.mjs:start` 与 `refinement-orchestration.mjs:run_worker` 共用：内层 `.catch` 捕获迟到 `err.runId` 时同样登记 `runs` / `lastRun` / `runOwnership` 并在存在 `stopRequested` 时定向补停；准入前明确拒绝（`START_REJECTIONS`）统一恢复 `priorStopRequested`/`priorStopForce`。
  - 同步收拢 `jobUnsettled` 与 `runSettlementState` 的资源标志差异（Phase 5 核对调用方后对齐，不放宽任何未决写入护栏）。

### 5. A4 · Main 恢复与换任后的停止异常不对称（P1）

- **实测基线**：`main-control-service.mjs:920` 以 `creatorOverride: !transfer` 决定能否忽略历史 `workerStop.state === 'unknown'`。同一次停止异常，无历史换任记录时可恢复，有过一次已对齐换任后即永久拒绝恢复。
- **三问评估**：
  - Q1：若原运行确实尚未结清，直接放行恢复会并发冲突；但原运行已经通过实测核实结清时，仅因历史上曾经有过一次已完成的换任就永久拒绝恢复，会锁死项目。
  - Q2：沿当前换任链路实时核实三项事实——① 现任 Main 身份一致、② `workerStopScope` 内原运行全部已结清、③ 无 `send.state === 'unknown'` 的受理不明消息——即可判断是否安全恢复；若受理不明，继续拒绝重放，但保留只读查询和显式诊断路径。
  - Q3：只要严格保留“受理不明发送不重放”和“未结清 Worker 不重派”两道底线，移除仅由“曾发生过已对齐换任”触发的历史异常拒绝不会越权或重复执行。
- **建议策略（改按实时结清证据判定）**：
  - 在 `resumeGoal` 中，当 `transfer.state === 'aligned'` 且实时核实原 `workerStopScope` 全部已结清且 `send.state !== 'unknown'` 时，允许恢复并刷新 `workerStop` 状态（不再把已对齐的历史换任当成永久禁止清除旧停止异常的理由）。
  - 仍保留对 `send.state === 'unknown'`（受理不明）和未结清 Worker 的拒绝，同时确保只读 `status` / `doctor` 可查。与[双主体平权与 Main 交接](dual-principal-and-main-handoff.md)在 Phase 5 统一收口。

### 6. A5 · 限时研究与持久项目工具契约收敛（P1）

- **实测基线**（`tests/phase3-ownership-and-tool-matrix.test.mjs`）：限时研究暴露 8 项不可用工具（7 项事实图工具 + `math_explore`）、暴露 7 个不可用 `math_subgoal` 子项目动作、`math_assign({ task, subgoalId: null })` 报错；此外还有不可达 `branch_create`、精炼 Worker `authorize` 纵深缺口、3 项只读工具漏标 `readOnly`、`paper_ledger_update` 角色不匹配。
- **三问评估**：
  - Q1：给限时研究暴露不可用工具导致模型反复试错失败；若靠盲目扩大限时研究权限（例如开放 `fact_prune` 或 `math_explore`）则违背“限时单次运行最小边界”原则。
  - Q2：按模式精准收敛可见工具子集，让模型只看到真正可执行的工具与参数。
  - Q3：收窄可见集合与补齐 `null` 归一化不会扩大任何写权限，反而消除误调与纵深缺口。
- **建议策略（收窄可见面 + 统一归一化，不扩大权限）**：
  1. **限时研究 Main 工具子集**：在 `researchToolNames('main', { assign, mode })` 中区分 `mode: 'timed'` 与 `'project'`——限时研究只暴露 `research/run-execution.mjs` 实际受理的核心工具（剔除 `fact_prune`/`fact_unprune`/`fact_frontier`/`fact_closure`/`fact_diff`/`fact_prune_preview`/`fact_pruned_search`/`math_explore`），不靠扩大限时研究写权限消错。
  2. **`math_assign` 参数归一化**：区分“省略 / `subgoalId: null`（无子目标占位）”与“非空 `subgoalId`（项目专属）”——在限时研究路径接受 `subgoalId: null` 并视同省略，但传入非空 `subgoalId` 或其他项目字段时仍明确拒绝。
  3. **附带清理（Phase 3.3 实测发现）**：在 `research-bindings.mjs:authorize` 补上精炼 Worker 的 `REFINEMENT_STRIPPED_WORKER_TOOLS` 拒绝；为 `fact_search`/`gm_search`/`search_arxiv_theorems` 补标 `sessionPermission: { readOnly: true }`；移除注册表中不可达的 `branch_create` 动作与 `tool-normalizer.mjs` 中已废弃的 `math_worker`/`math_subproject` 别名；删除 `paper-review-schema.mjs` 中不可达的 `paper-editor` `user_accepted` 死分支，保持引文账本仅由 `paper-citation` 写入的分权边界。

### 7. A6 · 论文精修计划读取与修订范围证据复用（P1）

- **实测基线**：`paper-store.mjs:401` 仅把计划写入 `versions/<vN>/polish-plan.json`，不写入 `status.json`；`start_polish`、`deliver`、`status` 三处却全部读 `status.polishPlan`，导致重开 `prose_only` 分支退回 `math`、状态查询恒为 `null`。
- **三问评估**：
  - Q1：已保存的精修范围丢失会让纯文字精修被误判为需要全量重审，或相反在重开分支时丢失范围约束。
  - Q2：从 `polish-plan.json` 统一读取已保存计划，并在 `start_polish` / `deliver` 向 Editor 返回相对基准版的实际文件差异摘要（区分纯文字折行/致谢、引文 `.bib` 变化、数学正文变化）。
  - Q3：若模型把实质数学改动误标为 `prose_only` 并跳过盲审，会损害交付可信度——因此仍以 `manuscriptDigest`、`texDigest`、`citationDigest` 实际差异作为复核依据，不凭计划字段单方面免检数学改动。
- **建议策略（修通统一读取 + 证据驱动复用）**：
  - 在 `paper-store.mjs` 提供统一 `readPolishPlan(paperId, version)`，让 `start_polish`、`deliver`、`status` 一律读取权威 `polish-plan.json`；修正 `paper-service.mjs:resume` 对打开中 `polish` 版本错误绑定 `pipeline: 'draft'` 的问题。
  - 交付门禁继续按三类独立证据（编译、引文审计、盲审）核对实际稿件差异：纯文字微调沿用现有 `confirmMicroEdit` 与可复用引文规则；涉及数学公式/证明改动或范围误标时，返回具体差异定位，由 Editor/Reviewer/Citation 做局部或完整复核。

### 8. A7 · `FactGraph.descendants` 图遍历性能（P2，先测后改）

- **基线数据**：合成单链 50 / 100 / 200 节点，追查根节点后代分别读取前驱 1,275 / 5,050 / 20,100 次（$O(N^2)$）。
- **三问评估**：
  - Q1/Q3：不改变任何业务拒绝或安全语义，纯内部只读索引构建；唯一风险是快照一致性或遍历顺序改变影响撤销日志/子目标联动。
  - Q2：无须模型介入。
- **建议策略（同快照一次建反向邻接表）**：
  - 在同一项目锁/快照内，一次性扫描 `self.list()` 构建 `pred -> [children]` 反向依赖表（$O(N+E)$），再做确定性 BFS/排序，保持撤销集合、返回顺序、`revocation_log.jsonl` 与子目标重开完全一致。
  - Phase 5 实施前后在 50 / 100 / 200 节点单链及分叉 DAG 上实测读取次数与耗时对照（遵循基准核查，确认确实执行了真实遍历）。

### 9. A8 · 研究视野 `alerts.list` 重复整档加载（P2，先测后改）

- **基线数据**：`packages/hana-math/horizons/alerts.mjs:188-190` 在分页切片前，每条记录调用 `visibleItems`，而每次 `visibleItems` 在 line 142 重新调用 `archive.read()` 加载并校验整份 `horizons/archive.json`。
- **三问评估**：
  - Q1/Q3：属于纯读路径重复 I/O；风险仅在于若跨请求缓存可能读到旧版本或绕过损坏拒绝。
  - Q2：无须模型介入。
- **建议策略（单次请求内共享已校验快照）**：
  - 在单次 `alerts.list` 调用开始时读取并校验一次 `archive.read()`，将只读快照传入本次调用的 `visibleItems`，不引入跨请求内存缓存。
  - 严格保留权限过滤、版本检查、损坏拒绝（`archive.json` 损坏仍整次拒绝）及分页 `total` 语义；Phase 5 实测验证单次 `alerts.list`（含 N 条待显示变更记录）的 `archive.read` 次数由 $O(N)$ 降至 1 次。

---

## 四、Phase 5 实施与实测验收（已收口）

1. **Wave 5A（`76a7068` · P0 成果与一致性保护）**：A2b 在 `proofArtifacts.extract` 持久化 5 字段 `decisionIdentity` 并于 `applyUserDecision` 锁内先查已提交版本幂等补全 Review/Task/Branch/Index（不重调 `extract`、不覆盖后续指针、不同决定或快照不复用）；补齐 4 处残余 `_revoked/` 优先判定（`refinement/decisions.mjs`、`research/run-execution.mjs`、`engine/src/hana_math_engine/dashboard_memory.py` + `research.py`、`horizons/sources.mjs`）并更新 2 处 Phase 0 过期测试断言。
2. **Wave 5B（`96f6103` · P1 核心策略落地）**：A1 放开 `proofArtifacts.restore` 切回纯剪枝历史证明并返回 `prunedDependencyFactIds`，`FactGraph.revoke` 支持直接撤销纯 `_pruned/` 事实，`readSeedReviewAlerts` 将纯剪枝源事实标为 `pruned`；A2a 统一 `merge_promote` 与 `save_alternative` 的快照绑定并在漂移时返回 `changedFactIds`，同时对 `goal_proof -> independent_result` 类型转换按 `expectedFactDigests` 校验。
3. **Wave 5C（`d97938f` · P1 运行与接口稳定性）**：A3 统一普通 Worker 启动超时后的迟到带 `runId` 失败回执登记、归属记录与补停；A4 `resumeGoal` 在 `transfer.state === 'aligned'` 且交付已结清、实时核验 Worker 结清时允许从 `workerStop: unknown` 恢复；A5 限时研究隐藏 8 项不可用工具、`math_assign` 接受 `subgoalId: null` 占位、补齐 3 项 `readOnly` 标记与精炼 Worker `authorize` 纵深拦截、清理 `math_worker`/`math_subproject` 过期别名及 `applyLedgerUpdates` 不可达 `paper-editor` 死分支；A6 新增 `readPolishPlan` 统一读取 `polish-plan.json` 并修正 `paper-service.mjs` 恢复绑定 `pipeline`。
4. **Wave 5D（P2 实测驱动优化）**：
   - **A7（`FactGraph.descendants` 单次建反向邻接表）**：10 核机（负载 1.49）、每组 7 轮实测输出与顺序完全一致——50 节点链 `predecessors()` 读取 1,275 -> 50 次、中位数 38.68 ms -> 1.30 ms（范围 1.28–1.50 ms）；100 节点链 5,050 -> 100 次、153.40 ms -> 2.55 ms（2.53–2.62 ms）；200 节点链 20,100 -> 200 次、622.58 ms -> 5.11 ms（5.05–5.24 ms）。瓶颈已降至单核线性读取每条活动 Fact 前驱一次。
   - **A8（`horizons/alerts.mjs` 单次请求共享 `archive.openSnapshot`）**：40 条待显示变更记录、7 轮交替实测输出完全一致，单次 `alerts.list` 中位数由 8.49 ms（7.19–14.67 ms）降至 0.50 ms（0.40–0.73 ms）；`tests/horizons-alerts.test.mjs` 验证 `openSnapshot` 仅调用 1 次且损坏 `archive.json` 仍整次拒绝。
