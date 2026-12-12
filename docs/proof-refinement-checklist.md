# Proof Management & Refinement（证明管理与精炼系统）施工清单

> 对应定稿设计基线：[Proof Management & Refinement 设计方案（v2.2 Frozen）](design/proof-refinement.md)
> 原则：以第一等对象 `Proof Artifact`（版本化证明闭包 $\operatorname{Cl}_V(R_V)$）为核心，先落地确定性提取与版本底座，再叠闭包精炼分支、安全替代合并与 Paper Studio 联动；全局发现 / 数学生涯系统保持松耦合预留，不阻塞主线。每完成一个子步即跑对应单测与门禁，保持全绿推进。

---

## Phase 1：证明提取与版本管理底座（无 AI 即可闭环）

- [x] **1A. Python Core 确定性闭包提取与动态有效性计算**
  - 在 `engine/src/hana_math_engine/` 新建 `proof_artifact.py` 并接入 [engine/src/hana_math_engine/research.py](../engine/src/hana_math_engine/research.py) 分发入口（复用 [engine/src/hana_math_engine/core/factgraph.py](../engine/src/hana_math_engine/core/factgraph.py) 只读图遍历与 [engine/src/hana_math_engine/project_lock.py](../engine/src/hana_math_engine/project_lock.py) 项目锁）。
  - 实现严格版本化闭包 $\operatorname{Cl}_V(R_V) = \bigcap\{S \subseteq \mathcal{F} : R_V \subseteq S,\ \forall f \in S,\ \operatorname{Pred}_V(f) \subseteq S\}$：V1 中 $\operatorname{Pred}_V(f)$ 必须直接取各 Fact 已验证的真实 `predecessors`，禁止版本层任意改写；同时检测悬空依赖与环路。
  - 实现 `compute_validity(artifact)` 动态计算 `currentValidity`（区分不可变 `validationSnapshot` 与实时依赖有效性，如某前置 Fact 被 `fact_revoke` 撤销时立即标为 `invalid` 并列出具体失效 `fact_id`）。
  - 计算不可变 `contentHash`：严格覆盖数学陈述与证明正文、真实前置依赖、`rootFactIds`、必要定义与外部引用、`artifactKind`、`targetStatement`；**严格排除** `currentValidity`、最近访问时间、运行状态、动态风险提示等一切可变字段（确保后续 Fact 撤销不破坏历史哈希与论文绑定）。
  - **验收**：新建 Python Core 单测覆盖闭包闭合性、缺失/撤销依赖拦截、动态有效性传播与 `contentHash` 稳定性（撤销前后 `contentHash` 不变、`currentValidity` 实时失效）；`(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)` 全绿。

- [x] **1B. `Proof Artifact` 持久化存储、持久化保留保障与双权限矩阵**
  - 在 `packages/hana-math/` 新建 `proof-artifact-service.mjs`（原子写 + 串行锁），存储结构置于项目数据目录下独立 `proof-artifacts/` 分区，并内嵌/固定引用证据的不可变快照保障（确保原项目归档、迁移或清理后，被 Artifact 引用的 Fact 证据仍可访问）。
  - 落实核心字段：`artifactId`、`artifactFamilyId`（成果谱系标识，区分原 Goal 规范链与各独立成果演化链）、`projectId`、`goalId`、`artifactKind`（`goal_proof` | `independent_result`）、`targetStatement`、`parentArtifactIds`、`displayVersion`、`rootFactIds`、`proofManifest`、`replacementMap`、`validationSnapshot`（不可变）、`currentValidity`（动态计算）、`contentHash`、`createdAt/By`。
  - 落实三属性解耦（`verified` / `isCanonical` / `coversOriginalGoal`）与权限矩阵（v2.2）：
    - 任意状态项目均可提取 `independent_result`（`coversOriginalGoal: false`），并允许经用户显式确认将其设为项目主维护规范版（`Canonical Pointer`），**严禁改变原 Goal 状态**，且严禁在 `setCanonical: false` 时静默提升规范指针；
    - 仅 `completed` 项目且具备可追溯结题/Verifier 覆盖证据时才允许提取 `goal_proof`（`coversOriginalGoal: true`），严禁仅凭旧 `completed` 标记或无关 Fact 冒充原 Goal 覆盖；
    - 非运行中项目（`completed / paused / stopped / blocked`）允许在 Phase 2 对任意有效 Artifact 启动精炼，运行中（`active`）项目需先暂停/停止再精炼。
  - 实现原子指针切换与双作用域 `Restore`：`target: 'canonical'` 显式切换项目 `Canonical Pointer`（`goal_proof` 复核 `coverageEvidence`，`independent_result` 保持 `coversOriginalGoal: false` 且不动原 Goal）；`target: 'family'` 仅恢复所属 `artifactFamilyId` 谱系当前指针；含已撤销依赖的版本一律阻断恢复。新增只读 `diagnose()` 诊断孤立磁盘记录。
  - **验收**：新建 `proof-artifact-service` 单测覆盖三行权限矩阵、不可变快照与动态撤销、缺失目标覆盖拒绝、多 `artifactFamilyId` 独立演进、双类 `Restore`、异常中断原子性及重启恢复。

- [x] **1C. 双形态导出（内部逻辑导出 + 独立物理成果包）**
  - 内部逻辑导出作为默认形态（复用不可变证据并保障跨归档可访问）。
  - 实现独立物理成果包导出（输出目录/zip：`PROBLEM.md`、`THEOREM.md`、`PROOF_OVERVIEW.md`、`MANIFEST.json`、`GLOSSARY.md`、`REFERENCES.bib`、`facts/*.md`、`graph/dependencies.json`、`verification/provenance.json`），在 `MANIFEST.json` 与 `provenance.json` 中显式声明导出时点验证快照（脱离原项目后不自动同步后续撤销）。
  - 复用现有 SessionFile 附件路径交付物理导出包（不绕过 `sdk.resources`）。
  - **验收**：导出包结构完整性、UTF-8 编码、路径防逃逸与时点验证声明单测全绿。

- [x] **1D. 看板 Phase 1 视图（`Research Graph` vs `Canonical Proof Graph` + 未完成项目独立成果提取入口）**
  - 扩展 [packages/hana-math/workspace-dashboard-routes.mjs](../packages/hana-math/workspace-dashboard-routes.mjs) 与 [packages/hana-math/ui/dashboard/app.js](../packages/hana-math/ui/dashboard/app.js)：
    - 事实图支持切换 **`Research Graph`**（全量研究图）与 **`Canonical Proof Graph`**（当前规范 Artifact 闭包，已完成项目默认优先展示）；
    - **全状态项目均提供 `Proof Artifacts` 面板与提取/切版入口**：支持选中已验 Fact 直接提取、高亮与「仅看闭包」自适应布局、KaTeX 公式渲染、导出 `.zip` 以及卡片内联二次确认切换规范版/谱系当前版（明确展示 `coversOriginalGoal` 与 `currentValidity` 状态；`active` 研究中项目提示需先暂停再启动 Phase 2 精炼）。
  - **验收**：看板路由与 UI 单测全绿（含无 Artifact 旧项目兼容、未完成项目独立成果提取入口与精炼禁用态测试）。
  - **Phase 1 真实项目里程碑验收**：Phase 1 全部通过后，先在真实多成果未完成项目上完成一次独立成果提取、闭包完整性核验与权限矩阵实测，确认无误再进入 Phase 2。

---

## Phase 2：基于闭包的精炼分支与局部研究执行

- [ ] **2A. `Refinement Branch` 与 `Refinement Task` 独立生命周期**
  - 在 `packages/hana-math/` 新建 `proof-refinement-service.mjs`，与 [packages/hana-math/main-control-service.mjs](../packages/hana-math/main-control-service.mjs) 原 Goal 状态机完全解耦（不重置原 Goal、不改完成时间、不清空原研究记忆）。
  - 强制入口门禁：允许对非运行中项目（`completed / paused / stopped / blocked`）的任意有效 `Proof Artifact`（含 `independent_result` 与 `goal_proof`）创建精炼分支；仅原 Goal 正在 `active` 自动推进时明确拒绝并提示先暂停，避免与原研究并发冲突。
  - 实现完整任务状态机：`Draft -> Ready -> Running (<-> Paused) -> Validating -> Review Ready -> Merged | Saved Alternative | Abandoned`（异常转 `Blocked / Failed`）；V1 限制单项目并发运行任务数，支持 App 重启后精确恢复分支与任务状态。
  - 实现作用域约束模型（`Start / Target / Preserve / Allow / Forbid / Prefer / Avoid`）及启动前冲突检测（如同一 Fact 同时出现在 `Preserve` 与 `Forbid` 时直接阻断并提示）。
  - **验收**：状态机流转、未完成项目拒绝、约束冲突检测、并发上限与重启恢复单测全绿。

- [ ] **2B. 闭包默认隔离、底层提交强约束与 `L0–L4` 局部上下文**
  - 在 [packages/hana-math/worker-context.mjs](../packages/hana-math/worker-context.mjs)、[engine/src/hana_math_engine/worker_context.py](../engine/src/hana_math_engine/worker_context.py) 与 [engine/src/hana_math_engine/research.py](../engine/src/hana_math_engine/research.py) 中强制落实精炼作用域边界：
    - 不仅限制检索工具（`fact_search` / `fact_graph_map` / `graph_neighbors`），更必须在底层事实读取（`fact_get`）与提交验证边界（`fact_submit` 前置依赖 `predecessors` 解析）硬性执行作用域约束：**任何域外 Fact 未经显式引入及依赖闭合，严禁直接作为新证明的数学前提**（防止 Worker 凭已知旧 `fact_id` 绕过检索隔离）；
    - 按 `L0（目标与假设）→ L1（直接前置与下游接口）→ L2（局部正文）→ L3（扩展依赖）→ L4（按需只读回查原项目）` 分层提供读取接口。
  - 允许 Main 按需只读检索原项目完整 `Fact Graph` 与历史记忆，并通过显式动作引入原项目已验 Fact（自动连同其传递前置依赖纳入分支）；Explorer 保持全视野只读，但其建议同样不得绕过正式引入机制；硬禁令阻止未验记忆作数学前提。
  - **验收**：上下文隔离、`fact_get`/`fact_submit` 域外前置强拒绝、显式引入闭合单测全绿，大项目（300+ Facts）精炼启动上下文不膨胀。

- [ ] **2C. 复用既有研究角色与精炼工具面（GPT Strict-Schema 兼容）**
  - 在 [packages/hana-math/research-tools.mjs](../packages/hana-math/research-tools.mjs) 与 [packages/hana-math/tool-normalizer.mjs](../packages/hana-math/tool-normalizer.mjs) 接入紧凑的证明管理与精炼工具（所有可选字段均遵循 `nil(...)` 严格 Schema 与 snake/camel 自动归一化）：
    - Creator / 授权 Main 按角色权限隔离动作（Main 不可未经授权切换 `Canonical Pointer`，Worker 仅走既有 `fact_submit` → Verifier 门禁，Explorer 保持全视野只读）。
  - 复用现有 [packages/hana-math/research-service.mjs](../packages/hana-math/research-service.mjs) / [packages/hana-math/project-service.mjs](../packages/hana-math/project-service.mjs) 的 Worker 与 Verifier 调度管线执行 `Replace / Bypass / Consolidate / Rebuild`；记录增量资源统计（读取 Fact 数、新增 Fact/验证数、耗时）。
  - 同步更新角色契约与 [packages/hana-math/profile-service.mjs](../packages/hana-math/profile-service.mjs) 的 `KNOWN_BUILTIN_PROMPT_SHAS`，保持在 [tests/contract-budget-and-hygiene.test.mjs](../tests/contract-budget-and-hygiene.test.mjs) 字节预算内。
  - **验收**：权限矩阵测试、strict-schema 校验、预算卫生门禁、端到端合成精炼分支运行测试，以及**已完成项目 Worker 生命周期隔离测试**（验证精炼不会重新激活原 Goal 节拍、精炼记忆不混入原 Goal 历史上下文、精炼停止/失败/超时不改原 Goal `completed` 状态、新增 Fact 不隐式改变原规范闭包）全绿。

---

## Phase 3：安全替代、重算闭包与原子合并

- [ ] **3A. 下游重建（V1 默认）、传递禁用检查与全图防环**
  - V1 优先落地**重建受影响下游 Fact 并重过 Verifier** 的安全路径（暂缓高风险的通用接口替代证书，严禁仅靠 ID 映射绕过 Verifier）。
  - 实现合并前强制完整性检查器：
    - 目标覆盖检查（必须存在直接覆盖 `targetStatement` 的已验根事实）；
    - 全图防环检测（联合原依赖、新增依赖、分支引入事实与跨项目前提）；
    - 完整传递依赖检查（确保 `Forbid` 节点未通过任何间接路径进入新闭包）；
    - 依赖有效性检查（无悬空、无已撤销、无未确认新增假设）；
    - 谱系基线并发检查（按 `artifactKind` 区分冲突检测基准：`goal_proof` 对照项目 `Canonical Pointer`，`independent_result` 对照所属 `artifactFamilyId` 当前版本指针，各独立成果与原 Goal 互不误报冲突；落后基线时阻断静默覆盖，引导重检或另存 Alternative）。
  - 发现原规范证明存在实质数学错误时：自动冻结受影响合并，切换至复核与 `fact_revoke` 流程，并如实更新受影响 Artifact 的 `currentValidity` 与项目状态。
  - **验收**：覆盖未验 Fact、新增未证假设、循环依赖、间接引用 `Forbid` 节点、多谱系基线冲突与原证明错误冻结 6 类负向用例全绿。

- [ ] **3B. 重算闭包 $\operatorname{Cl}_{V_1}(R_{V_1})$ 自然精简与 `Proof Diff` 报告**
  - 新证明路径过验后，基于新根集 $R_{V_1}$ 确定性重算 $\operatorname{Cl}_{V_1}(R_{V_1})$，自动生成自然退出集合 $\mathcal{P} = \operatorname{Cl}_{V_0}(R_{V_0}) \setminus \operatorname{Cl}_{V_1}(R_{V_1})$ 与 `Prune Preview`（不修改/删除任何底层 Fact）。
  - 生成结构化 `Proof Diff`：结构分类（`Added / Removed / Replaced / Retained / Rewired / Strengthened / Weakened / New Assumptions / External Dependencies`）、量化指标表（闭包 Fact 数、最大深度、外部定理数、新增/退出数）以及 Main 独立文字质量评述（不合并为单一自动决策分数）。
  - **验收**：`Proof Diff` 与 `Prune Preview` 确定性测试通过，验证旧 Fact 与历史 Artifact 完整可查。

- [ ] **3C. 用户确认决策、原子切版与看板 `Refinement Graph`**
  - 实现 `Review Ready` 阶段全量用户决策：`Merge & Promote`（在持锁原子切换指针前**再次实时复核依赖有效性与谱系基线指针未变**，绝不盲信先前生成的验证报告）、`Save Alternative`（保留为非规范有效版本，不动当前指针）、`Continue Refinement`、`Pause`、`Abandon`。
  - 在 [packages/hana-math/ui/dashboard/app.js](../packages/hana-math/ui/dashboard/app.js) 新增 **`Refinement Graph`** 视图（高亮新增/替换/退出节点差异）、`Proof Diff` 审阅面板与任务创建交互；界面上严格隔离 `Prune` 与 `Revoke` 的视觉、文案与确认弹窗。
  - **验收**：原子切版故障注入测试、**撤销与合并并发测试**（候选版过检后关键 Fact 被撤销，此时确认合并必须被实时阻断）、Alternative 保留测试与看板 UI 交互测试全绿。

---

## Phase 4：Paper Studio 联动、撤销广播与发现审查预留

- [ ] **4A. Paper Studio 绑定固定 `Proof Artifact`**
  - 扩展 [packages/hana-math/paper-studio/paper-store.mjs](../packages/hana-math/paper-studio/paper-store.mjs)、[packages/hana-math/paper-studio/paper-source-reader.mjs](../packages/hana-math/paper-studio/paper-source-reader.mjs) 与 [packages/hana-math/paper-studio/paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs)：支持论文来源绑定一个或多个不可变 `Proof Artifact`（兼容现有直接绑定 `projectId` 的历史论文）。
  - 锁定 `artifactId` + `contentHash`：源项目后续发布新版规范 Artifact 时，**绝不静默改动**既有论文版本，仅在看板与 `paper_status` 推送可选升级提示及 Diff 摘要。
  - **验收**：[tests/paper-studio-integration.test.mjs](../tests/paper-studio-integration.test.mjs) 与新增 Artifact 绑定测试全绿。

- [ ] **4B. Editor 发起 `Refinement Proposal` 闭环**
  - 在 [packages/hana-math/paper-studio/paper-tools.mjs](../packages/hana-math/paper-studio/paper-tools.mjs) 增加 `Refinement Proposal` 创建与查询接口（记录 `sourcePaperId`、`sourcePaperVersion`、`sourceArtifactId`、`targetFactIds`、`motivation`、`candidateArgument`、`affectedSections`、`suggestedScope`）。
  - 明确边界：纯英语润色/符号/章节重排/展开省略步由 Editor 直接处理；引入实质新论证、删引理、改假设、换外部定理或大段重建则发起提案，由用户授权原项目 Main 转为正式 `Refinement Task`。
  - **验收**：Editor 提案 → 项目建分支 → 新 Artifact 生成 → 论文端收到可选升级提示端到端集成测试通过。

- [ ] **4C. 跨版本撤销广播与 `Discovery Review` 松耦合预留**
  - 在 `fact_revoke` 链路接入跨 Artifact 与关联 Paper 的影响扫描：任一 Fact 撤销后，所有依赖该 Fact 的 Artifact（含当前规范版、历史版、进行中分支）与绑定论文均实时标记 `currentValidity: invalid` 与明确风险原因，且不删除历史记录。
  - 在每次精炼收尾生成结构化 `Discovery Review` 报告（持久化至项目精炼记录，**同时审视退出闭包的旧成果、精炼新增独立成果及具推广价值的替代方法含未合并 Alternative**），为后续“数学生涯系统”预留标准读取/迁移接口；无外部发现系统时精炼 100% 独立运行。
  - **验收**：跨版本撤销广播测试、离线无发现系统运行测试、`python3.12 scripts/check-package.py` 与隔离 Hana Host `validate_app.mjs --smoke` 全绿。
