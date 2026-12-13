# Hana Math — Agent 接口工程重构设计方案（v1.1 Frozen）

> 状态：设计定稿（v1.1 Frozen），准备启动 Wave 1 · 目标版本：`v1.1` · 对应基线：`v1.0.25`（`3b5dd3a`，Proof Management & Refinement v2.2 Phase 1–4 已全部签字放行）
> 定位：本阶段**不新增数学研究算法功能**，优先完成**可靠性闭环**（历史兼容、预检同源、写幂等、可恢复错误与同源契约），再做高层编排与上下文瘦身；**严禁为接口工程引入过度复杂的抽象层**。

---

## 1. 背景与核心问题

随着 Proof Management & Refinement v2.2 与 Paper Studio 2.0 落地，近期实机 dogfooding（如 `a01d` 精炼合并与建稿流程）暴露出 5 类工程接口瓶颈：

1. **工具抽象层级偏低**：`math_project`（20+ 动作）与 `math_proof_refinement`（15 动作）让 Agent 承担过多确定性前置准备与状态机拼装，易出错且拉高步数。
2. **三处契约漂移与无关 `null` 负担**：Skill 文档、JSON Schema、运行时校验与错误示例各自维护，易脱节；同时大一统多动作工具在 Strict Schema 下强迫模型填写大量无关 `null` 字段。
3. **报错不可恢复**：[research-tools.mjs](../../packages/hana-math/research-tools.mjs) 的 `toolError()` 对未收录错误码统一退回通用提示，Agent 无法判断如何安全恢复（如 `PROJECT_HISTORY_UNCONFIRMED`）。
4. **审核与合并预检分裂**：[proof-refinement-service.mjs](../../packages/hana-math/proof-refinement-service.mjs) 的 `prepareCandidateReview` 未暴露 `concludingFactId` 且未前置复用 [proof-artifact-service.mjs](../../packages/hana-math/proof-artifact-service.mjs) 的 Goal 覆盖门禁，导致本可拦截的候选进入 `review_ready` 后才在合并阶段报错。
5. **历史数据兼容散落与写重试风险**：兼容逻辑分散在各读/写路径（历史 `coversOriginalGoal` 缺失已在 `v1.0.25` 紧急止血，仍需收口为统一加载边界）；缺少写操作幂等键，自动恢复/重试易重复拉起 Worker 或重复建稿；列表接口缺过滤裁剪、不支持短 ID、写操作默认回传过多内部诊断字段。

---

## 2. 已拍板的架构边界与硬约束

1. **新增高层业务工具 + 保留旧底层工具**：不直接将既有 `math_project` / `math_proof_refinement` / `math_paper` 拆成 9 个工具，避免破坏历史 Main 会话与内部角色兼容性；新能力通过轻量高层业务工具承接。
2. **Strict Schema 与无关 `null` 的前置实测门禁**：仅靠 `ActionRegistry` 同源生成无法消除大工具的大量无关 `null` 字段。Wave 1 必须先核实**参数归一化/补齐能否发生在平台与模型供应商 Schema 校验之前**：
   - 若平台/供应商校验发生在 App 代码之前（无法前置补齐），则 Wave 2 新增的高层业务工具**必须按窄参数面拆分**（每个高层工具只暴露本任务真正需要的少量参数，避免无关 `null` 膨胀），旧底层工具保持兼容不动。
3. **幂等性先行（P0）**：写操作幂等性（`idempotencyKey`）提升至 Wave 1（P0），作为自动恢复与安全重试的前置底座。
4. **分阶段验收防依赖倒置**：Wave 1 回归测试只验收 Wave 1 交付范围；Wave 2 涉及的高层编排、短 ID/分页/摘要与新增 4 套 Skill 随 Wave 2 对应子步分阶段验收。
5. **保持轻量与安全红线**：不堆叠冗余中间抽象层；历史兼容层仅做只读内存规范化（绝不静默改写磁盘证明、绝不改变 `contentHash` 语义、绝不凭空造验证证据，无法推导则标 `unknown`）；错误回传严守脱敏边界（不泄露 Host 私有路径、栈或凭据）；最终规范证明切版仍严格由用户在看板确认；工具描述总字节受 [tests/contract-budget-and-hygiene.test.mjs](../../tests/contract-budget-and-hygiene.test.mjs) 门禁约束。

---

## 3. 核心设计

### 3.1 统一历史数据兼容层（P0）
在 `packages/hana-math/` 建立轻量单入口 `data-compat.mjs`，统一收口加载管线：`raw JSON → schemaVersion 识别 → migrate → normalize → validate → 规范领域对象`，覆盖 `Proof Artifact`、`Refinement Branch/Task`、`Paper Meta/Proposals`。所有读写、合并、导出与看板逻辑统一消费规范对象，彻底消除「读时兼容、合并漏兼容」的分裂。

### 3.2 证明精炼审核与合并预检同源（P0）
- **四元概念分离**：`targetStatement`（目标命题）、`rootFactIds`（成果终端事实集）、`concludingFactId`（直接证明原 Goal 的主定理事实）、`closureFactIds`（完整传递依赖闭包）。
- **`prepare_review` 显式支持 `concludingFactId`**：显式传入时校验属于 `candidateRootFactIds` 且陈述严格匹配 `targetStatement`（或具备 Verifier 覆盖证明）；多根未传时仅在**恰好唯一**候选根与 `targetStatement` 规范化严格匹配时自动选定，0 个或多个匹配一律拒绝入 `review_ready` 并列出候选，**严禁模糊相似度推断**。
- **Merge Preflight 同源复用（严禁削弱最终合并校验）**：从 [proof-artifact-service.mjs](../../packages/hana-math/proof-artifact-service.mjs) 抽取 `evaluateGoalCoveragePreflight`，`prepareCandidateReview` 在置 `review_ready` 前跑完全部静态合并预检（早拦截）；**最终合并在锁内仍必须完整复跑同一套验证逻辑**（`evaluateGoalCoveragePreflight` + 实时 Core 闭包提取/防环/作用域/撤销/基线谱系/审核摘要核对），绝不因为历史通过过预检就削弱或跳过最终校验。

### 3.3 崩溃安全的写操作幂等性（P0）
为高成本写操作（`start` / `assign` / `run_worker` / `math_paper(create)` / `branch_create` / `task_create` / `propose_refinement`）增加可选 `idempotencyKey`，**明确区分「事后去重记录」与「副作用至多发生一次」**：
- **意图先于副作用落盘**：在真正启动 Worker 或创建实体之前，先原子持久化 `in_progress` 操作意图（含 `idempotencyKey`、请求摘要与目标锚点）；
- **重启/重试先核对实态**：命中 `in_progress` 或未结算意图时，必须先核对实际运行状态与磁盘实体（如已拉起的 Worker run、已创建的论文/分支/任务），已生效则直接接管绑定并返回原结果，确认未生效才允许重新执行；同键异参返回 `IDEMPOTENCY_KEY_CONFLICT`。
- **崩溃窗口故障注入验收**：针对 `project-service.mjs` 中「Worker 启动与任务绑定之间」等崩溃窗口提供确定性故障注入测试。

### 3.4 五分类结构化可恢复错误（P0）
在 `packages/hana-math/` 建立 `error-catalog.mjs`，统一 [research-tools.mjs](../../packages/hana-math/research-tools.mjs) 与 [paper-tools.mjs](../../packages/hana-math/paper-studio/paper-tools.mjs) 的错误载荷，将错误分为五类：`invalid_input`、`recoverable_state`、`permission_denied`、`user_decision_required`、`internal_error`。凡属 `recoverable_state`（如 `PROJECT_HISTORY_UNCONFIRMED`、`REFINEMENT_PROJECT_GOAL_ACTIVE`、`REFINEMENT_REVIEW_STALE`）均附带机器可读的 `recovery: { tool, action, arguments, requiresUserApproval }`。

### 3.5 单源 `ActionRegistry` 与 Strict Schema 门禁（P0）
在 `packages/hana-math/` 建立轻量单文件 `action-registry.mjs`，从单一 `ActionDefinition`（`name`、`description`、`properties`、`actions` 含 `required`/`optional`/`sideEffects`/`permissions`/`example`）派生递归 Strict JSON Schema、逐动作运行时校验器（替代手工 `PAPER_ACTION_ALLOWED_KEYS` 及 `math_proof_refinement` / `math_project` 重复白名单）与精准 `example`。
- **Wave 1 平台校验时机核查结论**：结合随包官方 App SDK 契约（`packages/hana-math/sdk/app-contract/context.d.ts`、`server-client.js` 中 `sdk.tools.register` 静态传递 `parameters`）与仓库既有宿主参数校验脚本（`scripts/check-model-tool-arguments.mjs` 调用 Hana Server `@earendil-works/pi-ai` 的 `validateToolArguments(tool, { name, arguments })` 先于 `tool.execute()` 执行），可确认宿主/模型供应商的 Schema 校验早于 App `execute()` 与 `tool-normalizer.mjs`，App 侧无法在宿主校验前代填无关 `null`（完整实机宿主/供应商交互时序仍以隔离 Hana Host 实测为准，不以离线静态分析替代）。
- **Schema 范围边界（如实区分新旧工具）**：
  - **10 个 ActionRegistry / Paper / Proof Refinement 工具**（`math_paper`、8 个内部 `paper_*`、`math_proof_refinement`）+ 4 个无可选参数工具（`fact_get`、`fact_revoke`、`gm_get`、`math_verification_report`）共 **14/35** 满足全递归 OpenAI Strict Schema；
  - 其余 **21 个既有底层研究工具**（`math_project`、`math_goal`、`math_subgoal`、`gm_add`、`fact_submit` 等）按 `scripts/check-model-tool-arguments.mjs` 与既有 Main/Worker 会话兼容基线保留 `additionalProperties: false` + 最小 `required`（不破坏历史会话与开放字典字段 `glossary`/`links`）。
- **落盘策略**：(1) Wave 1 内已将 `packages/hana-math/skills/paper-studio/SKILL.md` 全部具体 JSON 示例修订为**未经补空即原样通过 Draft 2020-12 JSON Schema 与真实 `PaperService` 业务校验**的合法载荷（如合法 `pa-0123456789ab`、`0123456789abcdef` 及完整可空 `null` 键），`tests/skill-contract.test.mjs` **严禁补空掩盖**；(2) Wave 2 新增高层业务工具（`start_refinement`、`submit_refinement_review`、`create_paper_from_artifact`）**正式锁定为窄参数面独立工具**（每工具仅 3–6 个核心参数，原生满足递归 Strict Schema），从根源避免大工具的无关 `null` 负担。

### 3.6 高层业务工具、上下文瘦身与专属 Skill（P1）
- **轻量高层业务工具**（位于既有 Service 之上，保留旧底层工具兼容）：承接 `start_refinement`、`submit_refinement_review`、`create_paper_from_artifact` 等高频确定性流程（基于 P0 幂等性安全收敛前置检查，仅在需拍板时返回 `user_decision_required`）。
- **上下文瘦身**：统一短 ID 解析器（`id-resolver.mjs`，支持 `a01d`/`5ec7` 唯一前缀展开、歧义报错、写前强制转完整 ID）；列表支持 `query`/`fields`/`limit`/`cursor`；写/启动操作默认返回业务摘要，`detail: "full"` 按需取全量诊断。
- **专属 Skill 套件**：补齐 `research-studio`、`proof-artifacts`、`proof-refinement`（含 11 步标准流与看板确认边界）、`research-diagnostics`，与 `paper-studio` 一并纳入 Skill 示例契约测试。

---

## 4. 量化工程验收标准

- 通用 Agent 不读源码仅凭工具描述与 Skill 完成「建项 → 精炼 → 提交审核 → 建稿」：**源码读取次数 = 0**。
- 官方 Skill 文档内全部 JSON 示例经真实工具校验链：**通过率 = 100%**。
- 正常业务流参数校验错误：**0**；可预知合并错误在 `prepare_review` 前拦截率：**100%**。
- 全部可恢复错误提供机器可读 `recovery`；全部高成本写操作具备幂等保护与明确回执。
