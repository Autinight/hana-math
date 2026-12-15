# Hana Math — Project Succession & Derivation（项目换代、成果派生与项目分类）设计方案（v1.1 Frozen）

- **版本与状态**：v1.1 Frozen（**Phase 1–4 全部独立终验 PASS 并正式收官冻结**：Phase 1 `f79e50c` · Phase 2 `533c217` · Phase 3 `46d5cc5` · Phase 4 `93d7832`）
- **定位**：在坚持**「一个项目 = 一个 Goal」**产品心智的前提下，允许从已验证的 `Proof Artifact` 干净闭包开启后续开放研究，并建立清晰的项目分类、单提交点原子代际替换与成果血缘机制
- **关联系统**：`Math Project`、`Proof Artifact & Refinement (v2.2)`、`Subproject Seeds (Phase 3)`、`Paper Studio`、`Research Horizons（远期）`

---

## 1. 背景与核心矛盾

大型研究项目运行到中后期，原研究工作区往往积累了数百条 Fact、大量废弃 `Subgoal` 与噪声 `Global Memory`。通过 `Proof Refinement` 提取并精炼出干净闭包后，研究者经常面临两类真实需求：

1. **原 Goal 尚未完成（或仍需深化）**：精炼后的干净骨架比原大图清晰得多，希望直接以此为起点继续攻关，实质上**取代旧大图**。
2. **沿途产出重要独立成果**：希望以某份已验证的独立成果（如 `θ 图刚性定理`）为地基，去攻克一个**全新的数学 Goal**。

当前架构存在三处结构性限制：
- **精炼分支（`rb-*`）不是开放研究工作区**：刻意禁用了 `subgoal` 写入、原 `Global Memory` 写入与 Main Goal 调度，只用于优化既有证明，不能直接转做开放探索。
- **底层历史不可破坏**：原大项目必须保留完整 Fact Graph 与研究审计轨迹，不能物理删除旧 Fact 来“就地瘦身”。
- **简单克隆会破坏「一项目一 Goal」**：若直接复制出平级新项目，看板列表会迅速堆积同名 `xxx-v2`、`xxx-clean`，造成心智混乱。

---

## 2. 核心设计：两类分叉模式与三类项目分类

系统严格区分**「继续攻同一个 Goal」**与**「借成果开一个新 Goal」**两种数学意图，不再把所有派生都平铺成普通新项目。

### 2.1 两种派生模式

| 维度 | 模式 A：同 Goal 换代（`supersede_goal`） | 模式 B：异 Goal 派生（`derive_new_goal`） |
| --- | --- | --- |
| **数学意图** | Goal 不变，用干净闭包取代过重的旧大图继续研究 | 基于既有成果，开启一个全新的数学 Goal |
| **课题谱系（`goalLineageId`）** | **继承源项目 `goalLineageId`**，`workspaceGeneration` 递增（如 `Gen 1 -> Gen 2`） | **新建独立 `goalLineageId`**（`workspaceGeneration: 1`） |
| **源项目状态变化** | 换代成功后源项目自动转为 **`superseded`（已换代只读归档）** | 源项目状态**完全不变** |
| **看板默认展示** | 主列表仅展示现役 `Gen N`；旧代际自动折叠进现役项目的「历史代际」 | 作为独立主课题项目正常出现在主列表，附带轻量来源标签 |
| **单活跃代际不变量** | 同一 `goalLineageId` 任意时刻**至多 1 个现役主工作区** | 各独立 `goalLineageId` 互不干扰 |

> **命名约定**：项目工作区换代代次固定使用 **`workspaceGeneration`**（正整数，从 `1` 起步），明确区别于 `goal.json` 中既有的 Goal 运行代次 `generation`，避免语义混淆。

### 2.2 全局项目分类（严格控制在 3 类）

合并现有子项目机制后，Hana Math 全局只存在以下 3 类清晰身份：

| 项目分类 | 元数据标识 | 与 Goal 的关系 | 看板默认位置 |
| --- | --- | --- | --- |
| **主课题项目**（含异 Goal 派生） | `projectKind: "primary"`，`lifecycle ∈ {active, paused, completed, archived}` | **1 现役项目 = 1 独立 Goal** | 主列表（按状态筛选）；派生项目展示轻量 `derivedFrom` 标签 |
| **已换代旧代际** | `projectKind: "primary"`，`lifecycle: "superseded"` | 同 `goalLineageId` 的历史重型工作区（只读封存） | 默认不占主列表，折叠收纳在现役主课题的「历史代际」下 |
| **下钻子项目** | `projectKind: "subproject"`，`parentProjectId != null` | 服务于父项目单个 `subgoal` 的攻坚子空间 | 沿用现有机制，始终从属挂载在父项目之下 |

> **历史项目向后兼容（严禁误归子项目）**：
> - 所有存量历史记录在 [data-compat.mjs](../../packages/hana-math/data-compat.mjs) 加载边界按既有结构精确推导（只读内存规范化，不改写磁盘历史文件）：
>   - 若 `typeof meta.parentProjectId === 'string' && meta.parentProjectId.length > 0`（或 `depth >= 1`）：**必须归类为 `projectKind: "subproject"`**，不分配主课题 `goalLineageId` / `workspaceGeneration`；
>   - 其余非子项目历史记录：默认规范化为 `projectKind: "primary"`、`goalLineageId: projectId`、`workspaceGeneration: 1`，`lifecycle` 由既有状态推导。

---

## 3. 统一派生入口与完整 DAG 基座模型

### 3.1 统一入口：唯一允许从已验 `Proof Artifact` 派生

为杜绝双路径维护与溯源缺口，系统**统一收口为单一路径 `Proof Artifact -> New Project`**：

1. **核心准入门禁**：源 `Proof Artifact`（`pa-*`）必须实时校验通过 **`currentValidity.status === 'valid'`**（不可使用 `invalid` 或 `source_unavailable` 的快照，亦不以历史 `validationSnapshot.status === 'verified'` 代替当前动态有效性），且闭包 $\operatorname{Cl}_V(R_V)$ 无环、完整自洽。
2. **从 `Refinement Branch`（`rb-*`）派生的统一收口**：
   - 不允许直接绕过 `Proof Artifact` 从分支裸建项目，严禁携带分支内未过 Verifier 的草稿或失败探索；
   - 若用户从精炼分支触发派生，必须先对分支内显式选定的已过验根事实集 $R_{\text{seed}}$ 生成一份不可变快照 `Proof Artifact`（`artifactKind: "independent_result"`，**不触碰 `Canonical Pointer`**），通过 `currentValidity.status === 'valid'` 校验后，再走唯一的 `Proof Artifact -> New Project` 通道；
   - 由此确保每一次项目换代或新课题派生都拥有不可变的 `sourceArtifactId` 与 `sourceContentHash`。

### 3.2 完整 DAG 只读基座与零噪音工作区

新项目获得完全干净的运行环境，只继承数学精华，不继承研究噪音：

- **保留完整内部 DAG 的只读基座图（不采用扁平黑盒种子）**：
  - 将源 `Proof Artifact` 闭包 $\operatorname{Cl}_V(R_V)$ 内的全部已验 Fact 正文、证明、**真实内部依赖边 `predecessors`（完整 DAG）**、对应 `glossary` 与 `external_refs` 完整挂载为新项目的初始基座；
  - 扩展 Python Core 现有种子机制（参考 `subproject_mount_seeds`），支持只读基座图模式：基座节点标记 `origin: "seeded"`、`readonly: true` 及不可变 `seedProvenance: { sourceProjectId, sourceArtifactId, sourceFactId, sourceContentSha256 }`；
  - 新项目中的 Main / Worker / Explorer 可直接查看并引用闭包内的顶层结论及任意关键中间引理作为合法 `predecessors`；新项目后续提取 `Proof Artifact` 时，因基座 DAG 完整，天然构成 100% 自包含的可导出证明图。
- **明确清空（零历史噪音）**：
  - 全新空的 `Subgoals`、空的 `Global Memory`、全新的 `Main` 会话与 Worker 槽位；仅将精简来源摘要（`SEED_PROVENANCE.json` / `PROBLEM.md` 背景段）写入新工作区。

---

## 4. 核心安全不变量与边界约束

### 4.1 同 Goal 换代：单提交点原子切换（防崩溃双现役）

幂等键（`idempotencyKey`）只保证重试去重，**不足以保证同时修改新旧两份 `project.json` 的原子性**。为确保任意进程崩溃（含 `SIGKILL`）后均**绝不出现双现役项目**，同 Goal 换代引入**单文件权威谱系指针（Lineage Commit Point）**：

- **权威指针文件**：`research/lineages/<goalLineageId>.json`，记录 `{ schemaVersion, goalLineageId, activeProjectId, activeWorkspaceGeneration, generations: [...], updatedAt }`，作为同一 `goalLineageId` 现役代际的唯一依据。写入临时文件并关闭后，用原子 `rename` 提交。允许 `fsync` 的环境在关闭前同步；Node 权限模型禁用该接口，不能据此承诺断电持久性。
- **源项目静止门禁**：换代前源项目必须处于非运行态（原 Goal 非 `active`，且无运行中或未结算的 Worker / Verifier / Explorer / Refinement 任务）；否则返回可恢复错误提示先暂停。
- **四步崩溃安全换代协议**：
  1. **准备新代际（`staging`）**：在 `lifecycle: "staging"`（非现役，不暴露到主列表）下创建新项目，挂载完整基座 DAG，校验节点/边哈希、Core 读写与新 Main 就绪；
     - *此阶段任意时刻崩溃*：谱系指针仍指向旧项目，旧项目保持唯一现役，`staging` 半成品可由重试清理或续建。**现役数 = 1（旧项目）**。
  2. **单一原子提交点（Commit Point）**：先落盘幂等意图，随后通过单次原子 `rename` 更新 `research/lineages/<goalLineageId>.json`，将 `activeProjectId` 从旧项目切换为新项目；
     - *提交点之后、两份 `project.json` 同步之前崩溃*：服务启动/读取时以 `lineages/<goalLineageId>.json` 为权威基准自动对账（reconcile），立即将新项目收敛为 `active`、旧项目收敛为 `superseded`。**现役数 = 1（新项目）**。
  3. **物化双边元数据**：更新新项目 `project.json`（`lifecycle: "active"`、`supersedesProjectId`）与旧项目 `project.json`（`lifecycle: "superseded"`、`supersededByProjectId`），结算幂等记录。
  4. **可逆回退（单活跃守恒）**：若新代际尚未产出新事实时用户决定放弃，通过同一原子谱系指针将 `activeProjectId` 切回旧项目并将新代际归档，同样严格满足单活跃不变量。

### 4.2 `superseded` 旧项目的只读边界
源项目进入 `superseded` 后，严格区分**禁止继续研究**与**允许复用既有成果**：
- **禁止**：启动/恢复原 Goal、派发新 Worker、新建或继续 Refinement 分支/任务、写入新 Fact 或 `Global Memory`。
- **允许（保留完整资产价值）**：
  - 只读浏览历史 Fact Graph / Subgoal / GM；
  - 查看与物理导出已有 `Proof Artifact`；
  - 维持已绑定到源项目的 Paper Studio 稿件正常读取与完成；
  - **允许使用源项目既有且 `currentValidity.status === 'valid'` 的 `Proof Artifact` 新建 Paper Studio 论文，或派生新的异 Goal 研究课题（`derive_new_goal`）**。

### 4.3 基座 Fact 发现错误时的本地处置与回源通知
跨项目保持严格写隔离，同时不掩盖数学错误：
- **无权跨项目静默撤销源 Fact**：新项目对源项目 Fact Graph 无写权限，严禁由新项目直接对源项目执行 `fact_revoke`。
- **新项目本地标记失效 + 级联影响**：若在新项目中发现某条基座 Fact 存在数学错误，允许新项目在本地对该基座节点标记 **`seed_invalidated`**（记录理由与证据摘要），自动级联标记新项目中依赖该基座的下游 Fact 及相关 `Proof Artifact` 为失效/待复核，并阻断基于该基座结题。
- **反向通知源项目复核**：新项目本地标记 `seed_invalidated` 后，向源项目写入一条结构化的待复核告警记录（供源项目在看板与诊断接口中显式提示研究者人工复核，由源项目自行决定是否执行正式 `fact_revoke`）。
- **正向失效同步**：若源项目后续对某条已入基座的 Fact 执行了正式 `fact_revoke`，新项目通过 `seedProvenance` 检查当前有效性时，亦同步将该基座及下游标为失效/待复核。

### 4.4 谱系元数据与数学生涯系统的边界
本阶段**不建设独立的全局数学生涯数据库**，仅在 Project 元数据与轻量 `research/lineages/<goalLineageId>.json` 中沉淀最小完备谱系字段：
- `projectKind`（`"primary"` | `"subproject"`）
- `goalLineageId`、`workspaceGeneration`、`supersedesProjectId`、`supersededByProjectId`、`lifecycle`
- `derivedFrom: { sourceProjectId, sourceArtifactId, sourceArtifactFamilyId, sourceContentHash, mode, createdAt }`

上述字段天然构成未来「数学生涯系统（Research Horizons）」的课题演化有向图边，后续可直接只读索引而无需迁移历史数据。

---

## 5. 工具与看板入口概览（遵循 v1.1 窄工具与清爽看板原则）

### 5.1 交互分工原则：复杂编排归 Agent，看板保持清爽观测
- **研究看板绝不做成重型操作台**：用户不应在研究看板中填写大段数学陈述、挑选复杂参数或操作多步表单。所有涉及文字撰写与多步编排的工作（如撰写新课题 `newProblem`、从精炼分支选定根事实并生成快照、确认换代或派生参数、复核基座告警并决定是否执行正式 `fact_revoke`）**统一交由 Agent 在对话中调用工具完成**。
- **看板定位**：保持结构清晰、信息清爽、低视觉噪音，专注于**项目分类导航、谱系关系呈现、历史代际只读查阅与关键告警提示**。

### 5.2 工具入口（Agent 主操作面）
- 新增单一窄面高层工具 `fork_project_from_proof`（原样满足递归 Strict Schema 与工具描述预算门禁），核心参数：`sourceProjectId`、`sourceArtifactId`（或分支派生时的 `sourceBranchId` + `seedRootFactIds`，由统一编排自动先落不可变快照 Artifact 再派生）、`mode`（`"supersede_goal"` | `"derive_new_goal"`）、`title`、`newProblem`（`derive_new_goal` 必填；`supersede_goal` 可省略并沿用原 Goal）、`confirmSupersede`、`idempotencyKey`。**`supersede_goal` 会冻结旧代际，须经用户显式确认。**

### 5.3 看板展示（清爽只读视图，不堆叠复杂表单）
- **清爽主列表**：主列表默认按状态仅展示 `projectKind === 'primary'` 且 `lifecycle !== 'superseded'`，杜绝同名旧代际污染主列表；历史下钻子项目仍归属挂载在父项目之下。
- **紧凑代际与血缘标识**：现役项目展示轻量代际徽章（如 `Gen 2 · 历史 1 代` 折叠抽屉，展开即可只读切换查看旧代际）与精简来源徽章（如 `衍生自：<源项目> · <Artifact>`，点击只读跳转源项目）。
- **只读告警提示**：若源项目存在来自子代/派生项目的未处理基座纠错通知，在源项目看板顶部展示一条克制的只读待复核提示（呈现来源项目、Fact ID 与摘要，引导在对话中交由 Agent 复核处理）。
- **明确不做**：不在看板的 `Proof Artifact` 卡片或精炼分支页中堆叠多行文本表单、根事实选择器或复杂换代/派生配置台；仅保留清晰的只读 ID/状态展示，便于用户直接向 Agent 下达自然语言指令。
