# Agent 接口工程重构（v1.1）施工清单

> 对应定稿基线：[Agent 接口工程重构设计方案（v1.1 Frozen）](design/agent-interface-refactor.md)
> 原则：不新增数学研究算法功能；**新增高层业务工具并保留旧底层工具兼容**；优先完成 Wave 1（P0）可靠性闭环（含写幂等前置），严控抽象复杂度；Wave 1 与 Wave 2 各自独立验收，严禁测试依赖倒置。

---

## 前置热修（已完成）

- [x] **0. 历史 `goal_proof` 缺失 `coversOriginalGoal` 合并兼容修复**
  - 已在 `3b5dd3a`（`v1.0.25`）于 [packages/hana-math/proof-artifact-service.mjs](../packages/hana-math/proof-artifact-service.mjs) 抽取 `resolveCoversOriginalGoal`，统一读取、列表、恢复与精炼合并 5 处判定，并补齐正/负回归测试（[tests/proof-refinement-3c.test.mjs](../tests/proof-refinement-3c.test.mjs)）。

---

## Wave 1（P0）：可靠性闭环、幂等底座与同源契约

- [x] **1A. 统一历史数据兼容层（Single Load Boundary）**
  - 在 `packages/hana-math/` 新建轻量 `data-compat.mjs`，实现 `Proof Artifact`、`Refinement Branch/Task`、`Paper Meta/Proposals` 的 `migrate -> normalize -> validate` 单一加载入口。
  - 接入 [packages/hana-math/proof-artifact-service.mjs](../packages/hana-math/proof-artifact-service.mjs)、[packages/hana-math/proof-refinement-service.mjs](../packages/hana-math/proof-refinement-service.mjs)、[packages/hana-math/paper-studio/paper-store.mjs](../packages/hana-math/paper-studio/paper-store.mjs)，移除散落各处的原始字段兜底逻辑。
  - 保障：不改写磁盘历史文件、不改变 `contentHash` 语义、证据不足时显式标记 `unknown`。
  - **验收**：历史 Schema 夹具单测覆盖缺失字段兼容、损坏字段拒绝、证据不足拒绝与 `contentHash` 零变化。

- [x] **1B. 证明精炼审核与合并预检同源（`concludingFactId` + Merge Preflight）**
  - 从 [packages/hana-math/proof-artifact-service.mjs](../packages/hana-math/proof-artifact-service.mjs) 抽取纯函数 `evaluateGoalCoveragePreflight`（复用 `resolveCoversOriginalGoal`、规范陈述精确匹配与多根结题覆盖校验）。
  - 在 `math_proof_refinement(action: "prepare_review")`（[packages/hana-math/research-tools.mjs](../packages/hana-math/research-tools.mjs) 与 [packages/hana-math/project-service.mjs](../packages/hana-math/project-service.mjs)）显式透传可选 `concludingFactId`。
  - 在 `prepareCandidateReview`（[packages/hana-math/proof-refinement-service.mjs](../packages/hana-math/proof-refinement-service.mjs)）中实现：显式 `concludingFactId` 校验、多根唯一严格匹配自动选定 / 0 个或多匹配直接拒绝并列候选（严禁模糊相似度），并在进入 `review_ready` 前调用 `evaluateGoalCoveragePreflight` 完成全部静态合并预检。
  - **最终合并绝不削弱**：`applyUserDecision('merge_promote')` 与 `proofArtifacts.extract` 在锁内仍必须完整复跑 `evaluateGoalCoveragePreflight` 及实时 Core 闭包/防环/作用域/撤销/基线校验，严禁直接信任历史预检结论。
  - **验收**：单根自动识别、多根显式指定与歧义拦截、未授权改主定理陈述在 `prepare_review` 阶段 100% 拦截，且篡改已审核记录或状态漂移时最终合并仍 100% 拦截。

- [x] **1C. 崩溃安全的写操作幂等性（`idempotencyKey`，P0 前置底座）**
  - 为 `start`、`assign`、`run_worker`、`math_paper(create)`、`branch_create`、`task_create`、`propose_refinement` 增加可选 `idempotencyKey`；明确区分「事后去重」与「崩溃级至多一次副作用」：
    - **意图先于副作用落盘**：启动 Worker 或创建实体前，先原子持久化 `in_progress` 操作意图；
    - **重启/重试先核对实态**：遇到 `in_progress` 意图时（如 [packages/hana-math/project-service.mjs](../packages/hana-math/project-service.mjs) 中 Worker 已启动但尚未绑定到精炼任务的崩溃窗口），重启或重试先核对实际运行/落盘结果，已生效则接管绑定并返回原 `runId`/实体，确认未生效才重试；同键异参返回 `IDEMPOTENCY_KEY_CONFLICT`。
  - **验收**：并发重复提交、重试及**进程崩溃窗口故障注入测试**（覆盖 Worker 启动后、绑定落盘前崩溃与重启恢复），确认 0 重复 Worker、0 重复论文、0 重复分支/任务。

- [x] **1D. 五分类结构化可恢复错误体系**
  - 在 `packages/hana-math/` 新建 `error-catalog.mjs`，统一定义 `invalid_input` / `recoverable_state` / `permission_denied` / `user_decision_required` / `internal_error` 五类错误元数据与 `recovery` 构造器。
  - 升级 [packages/hana-math/research-tools.mjs](../packages/hana-math/research-tools.mjs) 的 `toolError()` 与 [packages/hana-math/paper-studio/paper-tools.mjs](../packages/hana-math/paper-studio/paper-tools.mjs) 的 `errorReply()`，为 `PROJECT_HISTORY_UNCONFIRMED`、`REFINEMENT_*`、`PROOF_*`、`PAPER_*` 输出机器可读 `category`、`retryable`、`recovery`；严守脱敏边界（不泄露 Host 路径/栈/凭据）。
  - **验收**：错误目录覆盖率单测 + 安全脱敏回归（沿用 [tests/research-tools.test.mjs](../tests/research-tools.test.mjs) Host 错误隔离用例）。

- [x] **1E. 单源 `ActionRegistry` + Strict Schema 范围与校验顺序核查**
  - **平台校验时机核查**：结合随包 App SDK（`context.d.ts`/`server-client.js`）与 `scripts/check-model-tool-arguments.mjs`（Hana Server `pi-ai` `validateToolArguments` 先于 `tool.execute()` 执行），确认 App 侧无法在宿主 Schema 校验前代填 `null`（完整宿主实机时序须在隔离 Hana Host 中实测补证）；据此在 Wave 1 内将 `packages/hana-math/skills/paper-studio/SKILL.md` 全部具体示例修订为**原文直通 Draft 2020-12 Strict Schema 与真实 `PaperService`**（零补空掩盖），并锁定 Wave 2 高层工具采用窄参数面拆分。
  - 在 `packages/hana-math/` 新建轻量 `action-registry.mjs`，收编 5 个 Paper 多动作工具、`math_proof_refinement`、`math_project` 的单一 `ActionDefinition` 声明，自动派生 Schema、逐 action 校验器（替代手工白名单）与精准 `example`。
  - **验收**：9 个 Paper 工具 + `math_proof_refinement`（10/10）及 4 个无可选参数工具（共 14/35）满足全递归 OpenAI Strict Schema，其余 21 个既有研究工具按 `scripts/check-model-tool-arguments.mjs` 保持 `additionalProperties: false` 与历史会话兼容；[tests/contract-budget-and-hygiene.test.mjs](../tests/contract-budget-and-hygiene.test.mjs) 描述预算与卫生门禁全绿。

- [x] **1F. Wave 1 专属端到端回归 + 零补空 Skill 契约测试（不前置依赖 Wave 2）**
  - 在 `tests/` 新建 `agent-ergonomics-wave1.test.mjs`，覆盖 Wave 1 全部场景与抗篡改/崩溃反例：多根/单根 Goal 精炼与 `concludingFactId`、历史缺字段兼容与损坏记录拒绝、主定理篡改预检拦截、审核后篡改 `concludingFactId` / `candidateRootFactIds` 仍被锁内重算 `reviewDigest` 拦截、精炼循环依赖拒绝、审核后撤销拒合并、合并后新旧论文绑定隔离、结构化可恢复错误与 Paper Host 错误脱敏、Worker 崩溃窗口（含同 Worker 穿插普通任务 `run-2` 不错绑）与分支/任务/论文早期 SIGKILL 窗口幂等及提案全字段异参冲突。
  - 在 `tests/` 新建 `skill-contract.test.mjs`，**严禁补空掩盖**：对仓库现有全部 `SKILL.md` 的具体 JSON/内联示例原样直通 Draft 2020-12 JSON Schema 校验 + 真实注册工具 `execute()` + 真实 `PaperService`（含合法 `pa-*` Artifact 与 Python Core Fact）验收 100% 通过。
  - **验收**：Python Core + 全部存在且真实运行的 Node 测试套件零失败。

---

## Wave 2（P1）：窄面高层业务工具、上下文瘦身与专属 Skill

- [x] **2A. 新增高层业务工具（保留旧底层工具兼容）**
  - 结合 `1E` 的 Strict Schema 实测结论，在 [packages/hana-math/workflow-tools.mjs](../packages/hana-math/workflow-tools.mjs) 按窄参数面（每工具 7 参数、原生全递归 Strict Schema）实现 `start_refinement`、`submit_refinement_review`、`create_paper_from_artifact` 并在 [packages/hana-math/index.js](../packages/hana-math/index.js) 注册（透传 `delegate(() => projects.proofArtifacts)`），基于 `1C` 幂等底座自动处理安全确定的前置状态检查（重启后先只读 `reconcile_runs(mode: "inspect")`，仅当 `allSettled: true` 才 `apply`；有未终结运行或缺规范证明时返回 `user_decision_required`）。
  - 保留既有底层工具与历史 Main 会话 `setActiveTools` 恢复兼容，不破坏现有角色卡。
  - **验收**：[tests/agent-ergonomics-wave2.test.mjs](../tests/agent-ergonomics-wave2.test.mjs) 高层业务工具端到端回归（含已完成项目重启后安全自动核对 vs 未终结拦截、代理委托与 R4 脱敏）+ [tests/project-main-session.test.mjs](../tests/project-main-session.test.mjs) 历史 Main 恢复就绪测试 + [tests/contract-budget-and-hygiene.test.mjs](../tests/contract-budget-and-hygiene.test.mjs) 38 工具描述预算门禁全绿。

- [x] **2B. 短 ID 解析、列表分页裁剪与默认业务摘要**
  - 在 [packages/hana-math/id-resolver.mjs](../packages/hana-math/id-resolver.mjs) 实现 `resolveShortId`（精确匹配优先 + $\ge 4$ 有效字符唯一前缀展开、歧义报 `ID_AMBIGUOUS` 并返回候选、写前强制展开为规范完整 ID）、`queryListItems`（不透明游标防篡改）与 `summarizeWorkflowResult`。
  - 为 `projects.list`、`proofArtifacts.list`、`proofRefinement.listBranches/listTasks`、`paperService.list/listProposals` 以及 `math_project(list)`、`math_proof_refinement(branch_list/task_list)`、`math_paper(list/list_proposals)` 补齐 `query`、`fields`、`limit`、`cursor`；高层写/启动接口默认返回 `detail: "summary"` 精简业务摘要，`detail: "full"` 按需展开完整诊断。
  - **验收**：短 ID 唯一/歧义/过短/空匹配单测 + 全列表接口分页裁剪与摘要体积对比回归全绿。

- [x] **2C. 补齐 4 套官方专属 Skill 并纳入全量契约测试**
  - 在 `packages/hana-math/skills/` 补齐 `research-studio`、`proof-artifacts`、`proof-refinement`（含 11 步标准流与看板确认边界）、`research-diagnostics` 4 套 Skill，与 `paper-studio` 一并接入 [tests/skill-contract.test.mjs](../tests/skill-contract.test.mjs) 零补空全量契约测试。
  - **验收**：5 套官方 Skill + 6 套角色 Skill 全部具体 JSON 示例未经补空 100% 通过 Draft 2020-12 Schema 与真实业务服务校验。

---

## Wave 3（P2）：工具调用质量可观测

- [x] **3A. 脱敏工具调用质量指标（已收口：`9ff31a8`）**
  - 在 [packages/hana-math/tool-metrics.mjs](../packages/hana-math/tool-metrics.mjs) 实现严格 8 字段白名单（`ts`/`tool`/`action`/`ok`/`errorCategory`/`errorCode`/`latencyMs`/`idempotentHit`）的脱敏轻量采集器，采用 O(1) 有界内存环形缓冲与异步非阻塞 JSONL 落盘（`<dataDir>/telemetry/tool-metrics.jsonl`，`0o600` 权限、单批超限即时分块轮转、有效事件重启满窗口加载、符号链接拒写，绝不落盘数学原文、路径、凭据或原始错误消息）。
  - 在 [packages/hana-math/index.js](../packages/hana-math/index.js) 通过 `toolMetrics.wrapSdk(...)` 零侵入覆盖全部 38 个研究/论文/高层工作流工具边界（工具描述预算仍为 `10,464 / 10,500 B` 零增长），并在 [packages/hana-math/math-context-tool.mjs](../packages/hana-math/math-context-tool.mjs)（只读 `action: "tool_metrics"`）与 [packages/hana-math/panel-service.mjs](../packages/hana-math/panel-service.mjs)（仅限本地 App 界面的 `GET /api/tool-metrics`）提供按错误率排序的只读诊断查询接口。
  - **验收**：[tests/tool-metrics.test.mjs](../tests/tool-metrics.test.mjs) 脱敏白名单校验、真实工具边界包装、单批超限分块轮转（R1）、满容量含损坏行重启有效窗口加载（R2）、符号链接拒写、本地权限边界与 2,000 次非阻塞低开销单测全绿。
