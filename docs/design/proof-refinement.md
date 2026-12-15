# Hana Math — Proof Management & Refinement（证明管理与精炼系统）设计方案

- **状态**：设计定稿（v2.2 Frozen，三属性解耦修订基线）
- **核心抽象**：以第一等对象 **`Proof Artifact`（证明闭包交付物）** 为中心，构建 **Proof Extraction（提取）· Proof Versioning（版本/导出）· Proof Refinement（精炼）** 三大能力
- **关联系统**：`Fact Graph`、`Math Project`、`Paper Studio`、全局发现库（`Discovery / Research Horizons`）

---

## 1. 核心架构：研究、证明、发现三分离

Hana Math 明确区分三类生命周期与存储边界各不相同的资产：

```text
                Research Project（如何研究这个问题）
                ├── 完整 Fact Graph / Subgoals / Global Memory / 调度历史
                ├───────────────────────────────┐
                ▼                               ▼
       Proof Artifact（最终如何证明）     Discoveries（沿途独立发现）
       ├── 最小闭环证明图 Cl(R)                 └── 候选新 Goal / 独立定理 / 障碍
       ├──────────────┐                         │
       ▼              ▼                         ▼
 Proof Refinement   Paper Studio         Research Horizons
（原地版本化精炼）  （绑定 Artifact 写作）    （跨项目研究孵化）
```

**先将证明从研究历史中提炼出来，再对证明本身做精炼与写作**：
- 一个大型研究项目含三类资产：**核心证明**（必须进入精炼）、**未入最终证明的独立已验成果**（默认不进闭包，按需只读检索引入）、**研究历史**（失败尝试/Subgoal/Worker 调度，默认隔离不进入）。
- **三属性正交解耦（v2.2 核心修订）**：系统严格分离三个相互独立的属性，不再强制绑定：
  1. **`verified`（数学可靠性）**：闭包全部依赖经 Verifier 核验、实时传播 `fact_revoke`、不可变历史（永不妥协的底线）。
  2. **`isCanonical`（研究者选定的主维护版本）**：由用户显式确认作为本项目当前重点维护/精炼的权威版本，**不要求**先完成原 Goal，也绝不改变原 Goal 状态。
  3. **`coversOriginalGoal`（原 Goal 覆盖）**：如实标注该 Artifact 是否通过可追溯证据完整覆盖项目最初问题（`true` | `false`），允许 `{ verified: true, isCanonical: true, coversOriginalGoal: false }` 合法存在。
- **权限矩阵（提取 / 精炼 / 主维护规范版分离）**：

| 来源项目状态 | `artifactKind` | 允许提取 | 允许精炼 | 可显式设为项目规范版 | `coversOriginalGoal` |
| --- | --- | :---: | :---: | :---: | :---: |
| 运行中（`active`） | `independent_result` | ✓ | 需先暂停/停止 | ✓（不改原 Goal） | `false` |
| 暂停 / 停止 / 阻塞 | `independent_result` | ✓ | ✓（隔离原 Goal） | ✓（不改原 Goal） | `false` |
| 已完成（`completed`） | `independent_result` | ✓ | ✓ | ✓（不改原 Goal） | `false` |
| 已完成（`completed`） | `goal_proof` | ✓（需覆盖证据） | ✓ | ✓ | `true` |

  > **硬约束**：① 任何合法有效 Artifact 均须经用户显式确认（绝不因首次提取而静默覆盖 `setCanonical: false`）才可指向 `Canonical Pointer`；② `independent_result` 无论是否设为 `Canonical`，均**严禁**修改原 Goal 状态，且必须如实标记 `coversOriginalGoal: false`；③ `goal_proof` 仍须具备可追溯的目标覆盖证据才可标记 `coversOriginalGoal: true`；④ 原 Goal 处于 `active` 时可保存计划，创建执行分支与实际运行仍须等主线暂停或结束且 Worker 已结清。

### 精炼启动与 Worker 配额

`started` 表示宿主确认接收了对应 Refiner 会话的启动消息。创建分支、任务和会话是准备步骤。普通启动、计划启动和论文提案使用相同的投递判定：明确拒收可凭原操作标识向原会话重试；回执未知时保留已有任务，先核对投递结果，重放请求不会自动再发。受理不代表数学任务已完成。旧版的普通启动记录即使写着 `started`，在缺少投递回执时也只能确认任务已创建，按投递未知处理。

`taskBudget.maxWorkers` 是单个精炼任务的同时运行上限，范围 1 至 4，默认 2。它和项目的可派工名单、项目内同时活跃的精炼任务数分别计量。`task_get` 的 `task.activeWorkerRuns` 列出运行身份；启动结果尚未确认且没有 `runId` 的槽位列入 `task.pendingWorkerIds`，也占用名额。多名 Worker 并行时，`stop_worker` 用 `runId` 选定要停止的运行。原运行结清后，其他可用 Worker 可以接替。

### 提前准备独立成果的精炼计划

外部助手通过 `math_proof_refinement` 操作。`plan_save` 指定 `projectId`、`baseArtifactId`、`name`、`objective`、`type`，可同时指定 `contentHash`、任务说明、约束和预算。服务将有效的 `independent_result` 与项目代际、成果族当前版本和原文哈希绑定，返回稳定的 `planId`。同一输入重复保存得到同一计划。`plan_get` 查看计划，不改变原 Goal。

`plan_start` 按 `planId` 重新核对权限、代际、基线、任务和资源，沿用现有精炼启动流程。换版或撤销后由操作者选择新的基线。精炼 Worker 的指令随本次运行交付，原项目的 TASK.md 和子目标回执保留。合并、规范版选择及用户确认仍走下文的独立流程。

**V1 明确非目标**：不自动寻找全局最短证明；不以长度/节点数自动切版；不由 LLM 非正式判定等价或绕过 Verifier；不修改原 Goal 数学含义；不支持永久删除数学证据、复杂多分支自动合并或未经用户确认自动切换规范证明。

---

## 2. 核心不变量（Architecture Decisions）

| 规则 | 约束内容 |
| --- | --- |
| **闭包优先（默认机制）** | 精炼默认在提取出的 `Proof Artifact` 上展开，而非直接背负完整研究历史。 |
| **确定性提取 vs 智能精炼** | 设已验事实图为 $G=(\mathcal{F},E)$，证明版本为 $V$，其版本化证明闭包为 $\operatorname{Cl}_V(R_V)=\bigcap\{S\subseteq\mathcal{F}: R_V\subseteq S,\; \forall f\in S,\; \operatorname{Pred}_V(f)\subseteq S\}$。V1 未引入接口替代证书前，$\operatorname{Pred}_V(f)$ 必须直接使用该 Fact 已验证的真实前置依赖，禁止版本层任意改写；保持不变的是 Goal 的数学含义而非终端 `fact_id`。 |
| **底层证据不可变** | 已过 Verifier 的 `Fact` 不得静默覆写；新证明产生新 `fact_id`，通过版本化闭包体现演化。 |
| **自然精简（`Prune ≠ Revoke`）** | 新证明路径过验后**重算版本闭包 $\operatorname{Cl}_{V_1}(R_{V_1})$**，退出集 $\mathcal{P}=\operatorname{Cl}_{V_0}(R_{V_0})\setminus\operatorname{Cl}_{V_1}(R_{V_1})$ 中的旧节点自然退出新版 Artifact（原 Fact 仍有效可查、历史版本可恢复）；`Revoke` 仅用于数学错误失效。 |
| **默认隔离，按需回查** | 精炼工作区默认只检索当前闭包 + 分支新增 Fact；专用精炼主编 `refiner` 可按需只读搜索原项目完整 `Fact Graph` / 记忆，正式引入已验 Fact 时连同其前置依赖一并入包（未验记忆严禁作前提）。研究过程中 `Main` 则通过原子 `fact_prune` / `fact_unprune` 自主修剪无依赖末端死枝。 |
| **生命周期隔离 + 原子切版** | 精炼独立于原 Goal，不改原完成时间与记忆；规范版本指针切换须通过全量门禁并由用户确认，落盘原子（故障保留原完整版本）。 |
| **发现原证明错误** | 精炼中若发现原规范证明存在实质错误，立即冻结合入，转入独立复核与事实撤销流程；若原 Goal 失去有效证明，须如实撤下当前有效完成态。 |

---

## 3. 核心对象与数据模型

### 3.1 项目内部结构

```text
Hana Math Project
├── Research Workspace        # Goal / 全量 Fact Graph / Subgoals / Global Memory / 调度历史
├── Proof Artifacts           # 不可变版本化证明闭包：v1.0（基线）、v1.1、Alternative v2.0...
├── Canonical Pointer         # 唯一当前规范 Artifact 指针（如 -> v1.2）
└── Refinement Workspaces     # 基于某 Artifact 的增量分支与精炼任务
```

### 3.2 `Proof Artifact` 组成与双形态导出

每个 `Proof Artifact` 是一份具备完整数学语境、可独立阅读与核验的正式交付物：
- **必须包含**：`artifactKind`（`goal_proof` 或 `independent_result`）、`coversOriginalGoal`（布尔值，如实记录是否通过可追溯证据覆盖原 Goal）、`artifactFamilyId`（所属成果谱系标识，使原 Goal 与多项独立成果各自独立演进版本链）、`targetStatement`（当前 Artifact 实际证明的精确数学结论）、原始问题上下文、最终结论根集 `rootFactIds`（$R_V$）、完整版本化依赖闭包 `proofManifest`、全部必需 Fact 证明正文、数学符号与定义、外部定理与文献引用、溯源信息（原 `projectId` / `fact_id` / `replacementMap` / `contentHash`——仅覆盖不可变数学内容、排除动态有效性等可变字段）以及**分离的两类验证状态**：
  - `validationSnapshot`（不可变）：创建 Artifact 时的验证记录；
  - `currentValidity`（动态计算）：根据当前证据有效性实时推导（例如 *Created as verified; currently invalid due to revoked dependency*），既不篡改历史，也不把已失效快照视为当前有效。
- **建议包含**：证明结构概述、核心数学思想。
- **默认排除**：原始 `Global Memory`、历史 `Subgoal` 调度记录、无关探索日志。

支持**两种导出形态**：
1. **内部逻辑导出（默认）**：默认复用不可变数学证据，避免重复复制完整项目；被 Artifact 引用的证据必须具备持久化保留保障（即使原项目归档、迁移或清理仍可访问），并支持版本比较与事实失效影响传播。
2. **独立物理导出（可迁移成果包）**：导出脱离运行环境的自包含目录（`PROBLEM.md`、`THEOREM.md`、`PROOF_OVERVIEW.md`、`MANIFEST.json`、`GLOSSARY.md`、`REFERENCES.bib`、`facts/`、`graph/dependencies.json`、`verification/provenance.json`），明确标注导出时点验证快照（脱离原项目后不承诺自动同步后续撤销）。

### 3.3 分支、任务与状态机
- **`Refinement Branch`**：绑定 `baseArtifactId`，复用基线闭包，仅存增量（`newFactIds`、`importedFactIds`、`proposedReplacements`、`scope`）。
- **`Refinement Task`**：支持 `Replace / Bypass / Consolidate / Rebuild`，携带作用域约束（`Start / Target / Preserve / Allow / Forbid / Prefer / Avoid`）与独立预算。
- **状态机**：`Draft -> Ready -> Running (<-> Paused) -> Validating -> Review Ready -> Merged | Saved Alternative | Abandoned`（异常转 `Blocked / Failed`）。未达 `Merged` 不触碰 `Canonical Pointer`；基线若已被其他分支推进，禁止静默覆盖。

---

## 4. 精炼工作流与数学安全门禁

### 4.1 基于闭包的默认工作流

```text
Completed Project ─▶ Extract Cl_V0(R_V0) ─▶ Proof Artifact v1.0
                                                │ Create Branch（默认隔离 + 按需回查原项目）
                                                ▼
                                       Refinement Workspace
                                      (New Facts + Old/Imported Facts)
                                                │ Verifier 正式验证
                                                ▼
                                   Recompute Closure Cl_V1(R_V1)
                                                │ 自动输出 Proof Diff & 自然退出节点清单
                                                ▼
                                  User Review ─▶ Proof Artifact v1.1（或保存为 Alternative）
```

### 4.2 核心操作
- **Replace**：用新证明替代既有结论；原 Fact 不可变，须验证下游接口覆盖。
- **Bypass**：绕过禁用节点；校验**完整传递依赖闭包**，杜绝间接绕回禁用节点。
- **Consolidate**：合并碎片引理；逐项验证下游真实用途，不凭“更一般”直觉认定替代。
- **Rebuild**：指定 `Start / Target / Preserve / Allow / Forbid / Prefer / Avoid` 局部重建；启动前校验约束冲突，`Start` 节点原始前提仍受完整追踪。
- **Prune（自然生成）**：重算新版闭包后，自动列出 $\mathcal{P} = \operatorname{Cl}_{V_0}(R_{V_0}) \setminus \operatorname{Cl}_{V_1}(R_{V_1})$ 供用户预览与发现审查，无破坏性删库动作。
- **Restore / 显式切版（支持两类作用域）**：切换任一历史有效 Artifact（不删后续版本，切版前持锁重验全部依赖有效且无撤销）：
  - `target: 'canonical'`（设为项目主维护规范版）：任意已验证且有效的 Artifact 均可经用户显式确认设为 `Canonical Pointer`（若为 `goal_proof` 仍须复核 `coverageEvidence` 与 `completed` 状态；若为 `independent_result` 则如实保持 `coversOriginalGoal: false` 且绝不改原 Goal 状态）；
  - `target: 'family'`（仅切谱系当前版）：仅恢复该独立成果所属 `artifactFamilyId` 的当前指针，不触碰项目 `Canonical Pointer`。

### 4.3 替代认证、防循环与合并前门禁
- **四类替代关系**：`Exact`（同命题同条件）、`Stronger`（验蕴含；若增新假设须确认下游具备或重建下游）、`Contextual`（逐处验下游用法）、`Incompatible`（禁止）。
- **不可变下游接线（二选一，严禁仅改 ID 映射绕过验证）**：
  1. **重建受影响下游 Fact（V1 优先落地）**：新建引用替代 Fact 的下游节点并重新过 Verifier；技术风险最低、与现有 Verifier/Fact Graph 完全兼容，应作为 V1 默认实现路径。
  2. **经 Verifier 认证的接口替代证书（演进增强）**：保留原下游 Fact，在 Artifact 版本层记录认证过的接口满足证书；仅当 Verifier 能安全严格认证命题接口等价/蕴含时启用，避免过早引入复杂替代语义。
- **目标覆盖的验证责任（V1 实施重点）**：全部根 Fact 均已验证 ≠ 这些根 Fact 合起来已证明原 Goal；确定性闭包提取只保证依赖结构完整，不自动保证原 Goal 覆盖。仅当存在可追溯的结题主定理覆盖证据或 Verifier 覆盖证明时，才允许标记为 `goal_proof`（`coversOriginalGoal: true`）；缺少该证据时拒绝标记为 `goal_proof`，但**仍允许**用户作为 `independent_result`（`coversOriginalGoal: false`）提取、设为项目主维护规范版并独立精炼。
- **默认隔离，按需回查**：精炼作用域不仅限制检索工具，更必须在 `fact_get` 与 `fact_submit` 前置依赖解析等底层边界强制执行；任何域外 Fact 未经显式引入及依赖闭合不得作数学前提（Explorer 保持全视野只读，同样不得绕过正式引入机制）。
- **合并前强制检查与切版复核**：目标覆盖完整（满足上条）、必需事实均过验、全图无环（联合原依赖/新增依赖/替代关系/桥接/跨项目前提）、无悬空/撤销/传递禁用依赖、无未确认新增假设、谱系基线无未处理冲突（`goal_proof` 对照 `Canonical Pointer`，`independent_result` 对照所属 `artifactFamilyId` 当前指针）；原子切版时须持锁再次复核依赖有效性与基线未变，防撤销与合并并发竞态。

---

## 5. 上下文分层、Proof Diff 与交互

- **先闭包隔离，再局部裁剪**：精炼先以当前 `Proof Artifact` 过滤掉原项目全部噪音，再按 `L0（目标与假设）→ L1（直接前置与下游接口）→ L2（局部正文）→ L3（扩展依赖）→ L4（按需只读回查原项目 Fact Graph/记忆）` 逐层读取。
- **Proof Diff**：同时给出结构变化（`Added / Removed / Replaced / Retained / Rewired / Strengthened / Weakened / New Assumptions / External Dependencies`）、量化统计（闭包 Fact 数、最大深度、外部定理数、新增/退出节点数）与 Main 独立数学质量评述。
- **看板三视图**：支持在 **`Research Graph`**（全量研究图）、**`Canonical Proof Graph`**（当前规范 Artifact 闭包，已完成项目默认）、**`Refinement Graph`**（分支增量差异）间切换；`Prune` 与 `Revoke` 交互与视觉严格隔离。

---

## 6. 角色权限与跨系统集成

| 操作 | 用户 | Main | Worker | Verifier | Paper Editor |
| --- | :---: | :---: | :---: | :---: | :---: |
| 查看/提取 Proof Artifact | ✓ | ✓（本项目） | 只读闭包 | 只读 | 只读绑定版 |
| 发起精炼提案 | ✓ | 建议 | 建议 | 建议 | ✓ |
| 创建分支 / 控制精炼任务 | ✓ | 授权后 | — | — | — |
| 构造新证 / 按需引入原已验 Fact | — | 协调/引入 | ✓（送验） | — | 提案 |
| 正式验证与接口替代核查 | — | — | — | ✓ | — |
| 生成候选 Artifact 与 Proof Diff | — | ✓ | — | — | — |
| 确认切版 / 物理导出 / 恢复历史 | ✓ | 提议 | — | — | — |

- **Paper Studio（绑定 `Proof Artifact`）**：
  - 论文默认接收并锁定一个或多个不可变 `Proof Artifact`（取代直接耦合完整 Research Project）；
  - 措辞/符号/重排/补全省略步由 Editor 直接处理；实质新论证、删核心引理、改假设、换外部定理或大段重建则由 Editor 发起 `Refinement Proposal`；
  - 新版规范 Artifact 发布后仅发可选升级提示，不静默修改已定稿论文；若绑定 Fact 被撤销则显式标红数学风险。
- **Discovery / Research Horizons（松耦合）**：
  - 每次精炼收尾时，Main 执行 `Discovery Review`，同时审视三类资产：① 退出当前规范闭包的旧有效成果、② 精炼过程中新增的独立成果、③ 具有推广价值的替代证明方法（含最终未合并但保存的 Alternative），按需沉淀入全局发现库并关联原 Fact 与 Artifact；
  - 全局发现系统未启用时，证明提取与精炼完全独立运行。

---

## 7. 分阶段开发顺序与 V1 验收基线

| 阶段 | 核心交付 | 阶段出口 |
| --- | --- | --- |
| **Phase 1：提取与版本基础** | 确定性闭包提取 $\operatorname{Cl}_V(R_V)$、`Proof Artifact` 内部逻辑模型（含 `artifactKind`/`targetStatement`/`validationSnapshot`/`currentValidity`）、规范指针、有效性检查与恢复、Research/Canonical 双图视图、物理成果包导出 | 无 AI 介入下即可提取、查看、导出与恢复独立证明成果 |
| **Phase 2：闭包上的精炼分支** | `Refinement Branch/Task`、闭包默认隔离 + 原项目按需只读回查/引入、约束校验、复用 Main/Worker/Verifier 协同执行 | 可在纯净闭包空间安全探索替代证明，失败/放弃零污染 |
| **Phase 3：安全替代与重算闭环** | 重建受影响下游（V1 默认）及替代关系检查、下游影响分析、环检与传递禁用检查、重算 $\operatorname{Cl}_{V_1}(R_{V_1})$ 自然精简、`Proof Diff`、保存替代版、原子切版与重启恢复 | 跑通“提取 → 精炼 → 验真 → 重算闭包 → 用户确认切版”闭环 |
| **Phase 4：生态联动** | Paper Studio 切换为绑定 `Proof Artifact` + Editor 精炼提案与新版提示、`Discovery Review` 联动、跨版本撤销影响广播 | 彻底贯通 Research、Proof、Paper、Discovery 四层 |

### 核心 V1 验收门槛
1. **三属性解耦与权限矩阵**：`verified` / `isCanonical` / `coversOriginalGoal` 严格分离；任意已验证有效 Artifact 均可经用户显式确认设为项目主维护规范版（不改变原 Goal 状态、不静默覆盖 `setCanonical: false`）；非运行中项目（`completed / paused / stopped / blocked`）均可对其有效 Artifact 启动隔离精炼；仅具可追溯原 Goal 覆盖证据的 `goal_proof` 标记 `coversOriginalGoal: true`。
2. **版本化闭包与自然精简**：$\operatorname{Cl}_V(R_V)$ 按版本根集与依赖选择严格闭合；新路径过验并重算 $\operatorname{Cl}_{V_1}(R_{V_1})$ 后，退出集 $\operatorname{Cl}_{V_0}(R_{V_0}) \setminus \operatorname{Cl}_{V_1}(R_{V_1})$ 自然退出新版，原 Fact 与历史 Artifact 完整可查。
3. **验证状态双轨**：历史 Artifact 保留不可变 `validationSnapshot`，底层 Fact 撤销后 `currentValidity` 实时标为失效并阻断恢复，跨 Artifact 与关联论文同步标明风险。
4. **默认隔离与按需回查**：精炼默认仅加载当前闭包上下文，按需只读引入原项目已验 Fact 时自动补齐其依赖，禁止引入未验记忆作前提。
5. **验证与安全门禁**：未验事实、未证新假设、循环依赖、间接依赖 `Forbid` 节点、基线过期冲突一律阻断合并；切版异常时保证原子性。
6. **回退与双导出**：历史有效 Artifact 可原子恢复；内部逻辑导出具备跨归档持久化保障；物理导出包包含完整清单、事实正文与导出时点验证声明。
7. **跨系统联动**：Paper Studio 绑定固定 Artifact 不被静默漂移，Editor 提案正确回链；Discovery 关闭时精炼正常运行。
