# Project Succession & Derivation（v1.1 Frozen）施工清单

> **完成状态**：**Phase 1–4 全部独立终验 PASS，正式收官冻结**（独立验收签字：青依）
> **正式冻结基线**：Phase 1 `f79e50c` · Phase 2 `533c217` · Phase 3 `46d5cc5` · Phase 4 `93d7832`
> 对应定稿基线：[Project Succession & Derivation 设计方案（v1.1 Frozen）](design/project-succession-and-derivation.md)
> 原则：守住「一个项目 = 一个 Goal」心智；统一收口 `Proof Artifact -> New Project` 单一派生通道；保留完整内部 DAG 只读基座；以单文件权威谱系指针杜绝崩溃双现役；不建设全局数学生涯数据库；分阶段独立验收。

---

## Phase 1：数据模型、历史兼容与 Python Core 完整 DAG 只读基座

- [x] **1A. 项目分类与谱系兼容层（Single Load Boundary）**
  - 在 [packages/hana-math/data-compat.mjs](../packages/hana-math/data-compat.mjs) 新增项目元数据规范化入口，只读内存推导字段（绝不静默改写磁盘历史文件）：
    - 存量项目凡带非空 `parentProjectId` 或 `depth >= 1`，**必须归类为 `projectKind: "subproject"`**，严禁误归 `primary`；
    - 其余非子项目历史记录规范化为 `projectKind: "primary"`、`goalLineageId: projectId`、`workspaceGeneration: 1`、`lifecycle` 按既有态映射；
    - 规范化 `supersedesProjectId`、`supersededByProjectId`、`derivedFrom`（含 `sourceProjectId` / `sourceArtifactId` / `sourceArtifactFamilyId` / `sourceContentHash` / `mode` / `createdAt`），对损坏字段明确拒绝。
  - **验收**：单测覆盖存量主课题、存量下钻子项目、换代项目、派生项目与损坏夹具，确认零误归类且历史磁盘文件零写入。

- [x] **1B. Python Core 完整 DAG 只读基座挂载与本地失效标记**
  - 扩展 [engine/src/hana_math_engine/subproject.py](../engine/src/hana_math_engine/subproject.py)、[engine/src/hana_math_engine/research.py](../engine/src/hana_math_engine/research.py)、[engine/src/hana_math_engine/proof_artifact.py](../engine/src/hana_math_engine/proof_artifact.py)：
    - 新增完整闭包基座挂载操作（保留全部内部依赖边 `predecessors`，不采用扁平黑盒种子），一次性写入闭包节点、内部 DAG、`glossary`、`external_refs` 及逐节点 `seedProvenance`（`sourceProjectId` / `sourceArtifactId` / `sourceFactId` / `sourceContentSha256`）；挂载前强制校验无环、无悬空依赖、禁止重复挂载；
    - 基座节点标 `origin: "seeded"`、`readonly: true`：支持读取、搜索、图导航、被新 Fact 引用（含中间引理）及作为完整证明闭包重新提取 `Proof Artifact`，但 `fact_revoke` 对基座节点返回 `seed_readonly` 拒绝；
    - 新增本地基座失效标记操作（`seed_invalidate`）：仅在本项目内将目标基座标为 `seed_invalidated`（附理由与证据摘要），自动级联计算受影响下游 Fact 并阻断基于失效基座提交新 Fact 或结题，绝不触碰源项目文件。
  - **验收**：Python Core 回归覆盖完整 DAG 挂载、中间引理引用、自包含 Artifact 重提、环路/悬空边拒绝、`fact_revoke` 拒绝、`seed_invalidate` 级联阻断与源项目零修改。

---

## Phase 2：单提交点原子谱系切换与统一 `Artifact -> Project` 派生编排

- [x] **2A. 单文件权威谱系指针与崩溃自愈对账**
  - 在 `packages/hana-math/` 新建轻量 `project-lineage-service.mjs`，维护 `research/lineages/<goalLineageId>.json`（关闭临时文件后原子 `rename`，仅在宿主支持时执行 `fsync`），作为同一 `goalLineageId` 现役 `activeProjectId` 与 `activeWorkspaceGeneration` 的唯一事实来源。
  - 实现启动/加载自动对账（reconcile）：以权威谱系指针为准，自动收敛 `activeProjectId` 为 `active`、其余历史代际为 `superseded`，并标记/清理未提交的 `staging` 半成品；支持新代际 0 新 Fact 时的原子回退恢复旧代际。
  - **验收**：真实崩溃窗口故障注入测试（`staging` 阶段崩溃、单文件 `rename` 提交点后立即崩溃、双边 `project.json` 写入间隙崩溃），100% 验证任意时刻同一 `goalLineageId` 现役数严格为 1。

- [x] **2B. 统一派生编排与分支快照前置收口**
  - 在 [packages/hana-math/project-service.mjs](../packages/hana-math/project-service.mjs) 实现唯一派生编排入口 `Proof Artifact -> New Project`：
    - 强制实时校验源 Artifact 满足 **`currentValidity.status === 'valid'`**（拒绝 `invalid`、`source_unavailable`，禁止以历史 `validationSnapshot` 代替动态有效性）；
    - 从精炼分支触发时，强制先对显式选定的已过验根集 $R_{\text{seed}}$ 调用 [packages/hana-math/proof-artifact-service.mjs](../packages/hana-math/proof-artifact-service.mjs) 落盘不可变快照 Artifact（`independent_result`，不触碰 `Canonical Pointer`），再进入统一派生流程；
    - `supersede_goal`：校验源项目静止门禁（Goal 非 `active`、无运行中/未结算任务）→ `staging` 建项 + 挂载完整基座 DAG + 初始化新 Main 就绪 → 落盘幂等意图 → 原子更新单文件谱系指针 → 物化双边 `project.json`；
    - `derive_new_goal`：源项目状态零修改，生成独立 `goalLineageId`（`workspaceGeneration: 1`）并写入只读 `derivedFrom`。
  - **验收**：全链路集成测试覆盖同 Goal 换代（含静止门禁拒绝、幂等重放、同键异参冲突、0 新 Fact 原子回退）与异 Goal 派生（含分支先落快照再派生、源项目完全不受干扰）。

---

## Phase 3：`superseded` 只读边界与跨项目基座纠错闭环

- [x] **3A. `superseded` 旧项目精确权限矩阵**
  - 在 [packages/hana-math/project-service.mjs](../packages/hana-math/project-service.mjs)、[packages/hana-math/proof-refinement-service.mjs](../packages/hana-math/proof-refinement-service.mjs)、[packages/hana-math/paper-studio/paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs) 落实只读边界：
    - **禁止**：启动/恢复原 Goal、派发 Worker/Explorer、新建或继续 Refinement 分支/任务、写入新 Fact / `Subgoal` / `GM`（统一返回结构化错误 `PROJECT_SUPERSEDED_READONLY`）；
    - **允许**：只读浏览历史、导出已有 Artifact、维持已有 Paper 稿件、**使用已有 `currentValidity.status === 'valid'` 的 Artifact 新建 Paper 论文**、**使用已有有效 Artifact 派生新课题（`derive_new_goal`）**。
  - **验收**：权限矩阵正负用例 100% 覆盖，全部禁止入口零磁盘漂移，全部允许入口真实可执行。

- [x] **3B. 双向基座失效传播与源项目待复核告警**
  - **本地标记失效 + 回源通知**：新项目本地执行 `seed_invalidate` 后，刷新本项目相关 `Proof Artifact` 的动态 `currentValidity` 并阻断结题；同时向源项目追加只读待复核告警（绝不撤销或改写源 Fact Graph），供源项目人工复核决定是否执行正式 `fact_revoke`。
  - **源项目撤销正向同步**：新项目刷新有效性时按 `seedProvenance` 校验源 Fact 状态，源 Fact 已被撤销时自动标记对应基座与下游受影响（源项目不可达时如实标记 `source_unavailable`）。
  - **验收**：正向撤销同步、反向本地失效 + 源项目 Fact Graph 零改动 + 源项目待复核告警落盘与读取、结题阻断全部通过。

---

## Phase 4：窄面高层工具、Skill 契约与看板项目分类视图

- [x] **4A. 窄面高层工具、错误目录与官方 Skill 契约**
  - 在 [packages/hana-math/workflow-tools.mjs](../packages/hana-math/workflow-tools.mjs)、[packages/hana-math/error-catalog.mjs](../packages/hana-math/error-catalog.mjs)、[packages/hana-math/index.js](../packages/hana-math/index.js) 注册窄面工具 `fork_project_from_proof`（原生递归 Strict Schema、`supersede_goal` 要求显式用户确认），新增结构化错误码与恢复引导，并更新对应官方 Skill 示例。
  - **验收**：[tests/contract-budget-and-hygiene.test.mjs](../tests/contract-budget-and-hygiene.test.mjs) 工具描述总字节预算门禁通过，[tests/skill-contract.test.mjs](../tests/skill-contract.test.mjs) 零补空 Draft 2020-12 Schema + 真实后端校验 100% 通过。

- [x] **4B. 看板清爽项目分类视图、历史代际抽屉与告警提示（只读观测，不做重型操作台）**
  - 更新 [packages/hana-math/panel-service.mjs](../packages/hana-math/panel-service.mjs)、看板路由/控制器与前端视图（遵循「复杂编排与长文本输入归 Agent，看板只做清爽观测与导航」原则，**不在看板内堆叠换代/派生文本表单或复杂操作台**）：
    - 主列表默认仅展示 `projectKind === 'primary'` 且 `lifecycle !== 'superseded'`；历史下钻子项目仍正确挂在父项目下；
    - 现役项目展示紧凑的 `Gen N · 历史 M 代` 折叠抽屉（点击只读展开/查看历史代际）及 `衍生自：<源项目> · <Artifact>` 来源徽章（点击只读查看源项目）；
    - 源项目存在来自子代/派生项目的未处理基座纠错通知时，在顶部显示一条克制的只读待复核提示（展示 Fact ID、来源项目与原因摘要，引导交由 Agent 对话复核）；
    - `Proof Artifact` 卡片与精炼分支页保持清爽，仅呈现清晰只读标识与状态，不内嵌多行输入表单或重型派生配置台（派生与换代操作统一由 Agent 通过 `fork_project_from_proof` 完成）。
  - **验收**：看板路由权限与视图渲染单测、主列表无 `superseded` 重复条目、历史子项目仍正确挂在父项目下、待复核告警只读展示准确、无重型操作表单堆叠、全量 Python Core + Node 回归及 `node scripts/check-docs.mjs` 全绿。
