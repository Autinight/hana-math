# Hana Math · Research Horizons（暂定）

- **状态**：V1.0 Draft（2026-12-12），远期规划草案（未排期，不改变[当前开发主线](../roadmap.md)；文中字段与工具名表逻辑语义，具体实现待 Phase 0 调研）。
- **定位**：Hana Math 全局数学发现与研究机会管理系统。
- **三项核心决策**：
  1. **Discovery 是主题，Fact 是证据，Nomination 是一次贡献**：研究成果按数学思想持续演化；已验证结论须可追溯到有效证据，未验证内容须明确标识。
  2. **Main 提名，Director 整合，用户决策**：Main 在研究现场捕捉火花，Director 跨项目整理、评价与孵化，用户掌握正式立项与重大投入决定权。
  3. **Director 是可绑定的能力角色**：绑定用户选定的 HanaAgent 原生助手；研究资产由 Hana Math 持久托管，换任不丢资产。

---

## 1. 问题背景、系统定位与案例

Projects 围绕单个 Goal 推进研究（Subgoal、Fact Graph、Global Memory）。但一条路线即便未解出原题，也常产出更一般的定理、可迁移方法、独立结构、反例、障碍或意外联系；路线放弃、上下文压缩或项目归档后，这些成果很难再按数学思想找回。Research Horizons 旨在回答三个问题：**发现了什么？独立价值在哪？下一步值得研究什么？**

### 1.1 系统分工

| 模块 | 核心问题 | 职责 |
| --- | --- | --- |
| **Projects · Problem Solving** | 为解决原题，已证明什么，还缺什么？ | 组织研究、证明定理、构造反例、验证事实 |
| **Research Horizons · Problem Finding** | 哪些成果脱离原题仍有价值，能引出什么新题？ | 捕捉贡献、维护主题、评价价值、孵化候选课题 |
| **Paper Studio** | 哪些成果适合成文，如何呈现与审查？ | 整理成果、组织写作、学术审查 |

三者在 Hana Math 中并列，通过正式接口协作，互不阻塞（本模块未启用或无 Director 时，正式研究与证明精炼正常运行）。

### 1.2 核心设计原则

- **关联 ≠ 证明前提**：跨项目 Fact（`projectId + sourceId` 联合定位）、Director 判断、Global Memory 候选证明及调查报告均只作研究参考，不直接写入项目 Fact Graph；正式证明地位统一走现有项目研究与 Verifier Gate。
- **原始判断与评价解耦**：Main 提名、Director 评价、调查报告、证明状态与用户私人批注分开保存、互不覆盖，允许意见相反。
- **内部验证 ≠ 原创性**：验证通过与“未检索到文献”都不等同于原创突破，证明状态、文献查重进度与价值判断分栏呈现。
- **资产独立演进**：全局档案独立于单项目归档、会话清理与 Director 绑换；实质变更记录修改者、时间与原因，并发更新须防无提示覆盖，删除来源项目时须妥善处理关联档案与必要证据。

### 1.3 需求切片：自由边界极小曲面的指标四刚性

以下以原项目内部验证记录为例，说明成果如何按数学思想拆分为独立主题：

| 成果 | 原项目 Fact ID | 建议归组 |
| --- | --- | --- |
| 一般属零 two-piece 自由边界极小曲面的定量指标下界 | `e7e6486c5a58fe28` | A：定量指标下界 |
| 嵌入三孔自由边界极小曲面的 Gauss 双覆盖六域定理 | `5f5ff9ffd6d86c9e` | B：Gauss 映射多层几何结构 |
| 支撑差界面公式与固定迹变分能量归约 | `0ba400be44db6dae` | B |
| Gauss 商图的 $\theta$ 图刚性与高度合并端对标号 | `f0b3bec0939575b5` | B |

其中多项成果已不再依赖原指标四假设：B 组（连同后续径向锥端高度合并方法）可围绕同一几何构造持续生长，A 组则可独立成题。

---

## 2. 业务闭环与领域模型

```text
用户兴趣 / 外部文献 / 研究基础 → Candidate Goal → 用户确认立项 → 新 Project
                                       ↑                            ↓
                                   孵化问题              Fact、Memory、Subgoal 等
                                       ↑                            ↓ Main 提名
                                Discovery ← 采纳或整合 ← Nomination
                                    ↕
                         证据、关联、独立评价与有限调查
```

项目与主题、主题与候选问题为多对多关系；V1 中一次提名原则上围绕一个核心贡献，具有一个主要归档主题（可关联多个相关主题），多个提名可汇入同一主题；新项目产出可回流原主题或衍生新主题。Director 可在授权范围内主动审视跨项目研究积累，识别未提名成果、潜在数学联系与研究机会，并独立提出或更新 Discovery 与 Candidate Goal；相关判断须保留来源与依据。对象间通过引用追溯，正文、陈述与路线支持 Markdown 与 LaTeX。

### Nomination（提名）
记录发现现场的贡献切片，正文面向未参与原项目的读者（说明原题背景与数学对象，区分已验与未验，保留直觉、独立价值、局限与推广）。
- **标识与描述**：`nominationId`、`title`、`summary`、`type`（`new_theme | new_result | method | phenomenon | counterexample | obstruction | connection | correction`）、`tags`
- **来源与线索**：`originProjectId`、`originGoalId?`、`relatedDiscoveryIds`、`evidenceRefs`
- **审阅信息**：`status`（`Pending → Accepted | Merged | Deferred | Declined`，暂缓与婉拒均保留记录可再审）、`reviewDecision`（审阅决定、处理理由及最终归档主题，如有）、时间戳

### Discovery（发现主题）
按核心构造、问题或方法的内在一致性划分的可持续演化主题（单条 Fact 可起题，同领域标签不足以合并；预留后续合并/拆分谱系）。
- **标识与描述**：`discoveryId`（永久唯一）、`title`、`summary`、`tags`
- **来源与演化**：`originProjectId`、`relatedProjectIds`、`sourceNominationIds`、`relatedDiscoveryIds`、`candidateGoalIds`、`derivedProjectIds`
- **状态与版本**：`status`（`active | watching | dormant | archived`，与证明状态正交）、`evidenceStatus`、`version`、时间戳
- **档案组成**：自包含统一数学正文（背景动机、核心思想、已确立结果与证据、方法与意义、局限与未验观察、推广与开放问题）、证据、原始提名、独立评价、关联、用户私人批注与版本历史

### EvidenceRef（证据引用）
将主题正文中的重要结论与来源证据建立可核验关联；跨项目 Fact 须用 `projectId + sourceId` 联合定位。
- **引用字段**：`sourceType`（Fact / Memory / Subgoal / Literature 等）、`projectId?`（项目内来源必填）、`sourceId`、`description`、`sourceStatus`、`snapshotRef?`、`capturedAt`
- **状态追踪**：分别追踪来源有效性、主张状态（`verified | partially_verified | unverified | needs_review | refuted`）与主题概况

### Assessment（独立评价）
附于 Discovery 或 Candidate Goal 并保留历史版本；V1 采用有依据的文字评价（不设统一打分），先述数学判断与正反理由，再给投入建议。
- **评价维度**：证明状态、文献查重进度（尚未调查 / 初步检索 / 核查部分原始文献 / 特定范围系统调查，及是否发现相同或更强已知结果）、原创性、数学意义与一般性、可行性与阶段成果、方法迁移、个人适配度、不确定性

### Investigation（有限调查）
面向明确小问题的轻量探索与质疑，独立于正式 Goal 轮次，不占项目 Worker 配额。
- **核心字段**：`investigationId`、`type`、`targetId`、`task`、`budget`、`status`、`result`、`sources`、`modelInfo`、`resourceUsage`、起止时间

### Candidate Goal（候选问题）
具有明确数学陈述、研究动机与可追溯来源的研究提案，可由一个或多个 Discovery 孵化，也可由用户或 Director 独立提出（`sourceDiscoveryIds` 允许为空）。
- **标识与描述**：`candidateGoalId`、`title`、`summary`
- **数学内容**：`statement`、`motivation`、`knownResults`
- **研究基础**：`sourceDiscoveryIds?`、`sourceProjectIds?`、`evidenceRefs`
- **研究路线**：`approaches`、`obstructions`、`firstMilestones`
- **管理信息**：`assessmentRefs`、`status`、`derivedProjectId?`、时间戳

---

## 3. 核心工作流

### 3.1 现场捕捉与审阅（Main → Director）

Main 遇到更弱假设、更广适用范围、独立结构、可迁移方法、反例、障碍、意外联系或跨项目可用成果时，用两问自检：**若明天有人用别的方法解决原 Goal，它还值得研究吗？介绍给不关心原 Goal 的数学家，能否说清独立意义？** 原则是**强制审视，不强制产出**，不设数量指标。

| 触发点 | 动作 |
| --- | --- |
| 重要 Fact 过验 | 按需即时提名 |
| Subgoal 完成或放弃 | 轻量回顾，重点保留放弃路线中的方法与障碍 |
| Audit Beat / Goal 结项 / 归档 | 系统回顾阶段积累与遗漏材料（Control Beat 不强制） |
| 证明精炼收尾 | 衔接[证明精炼设计](proof-refinement.md)的 `Discovery Review`：审视退出闭包但仍有效的成果、新增独立成果与可推广替代方法（含未合并 Alternative），关联原 Fact 与 Proof Artifact |

提名以全局持久化成功为留档完成，不依赖 Director 在线；Director 创建或更新 Discovery 成功后，再将对应提名置为 `Accepted` 或 `Merged`。

### 3.2 证据失效与更正传播

- **读取时即时正确（P0）**：读取时核对证据当前有效性，不将已失效或无法确认有效性的证据展示为当前已验证依据。**历史快照仅用于追溯，不得作为维持当前验证状态的依据**；状态正确性不依赖 Director 是否在线或完成复核。
- **主动传播与复核（P1）**：被引用的 Fact 撤销或更正时，主动按来源定位全部受影响对象，保留原版本与快照并将受影响主张置为 `needs_review`（与已反驳 `refuted` 区分），标记关联评价与衍生 Candidate Goal 并生成复核待办通知 Director；复核后按仍有效的证据更新判断，未受影响主张保持原态。

### 3.3 有限自主调查

按职责分为两类（是否拆成独立 Agent 实例留待实施定夺）：
- **Research Explorer**：试探特例、一般化、初步反例、潜在证法、跨项目迁移与可行性。
- **Research Evaluator**：独立质疑——核查是否已知推论、有无平凡反例、文献先例、被低估的技术难点与立项价值。

自主调查单独配置总开关、日/月预算上限、最大并行数、单次最大轮数、允许模型、审批阈值与静默时段（使用平台可可靠计量的单位），与项目研究预算隔离。调查中断后保留已有结果，恢复时复核权限与预算，避免重复执行和重复消耗；预算不足或无法可靠执行资源限制时，保留待调查事项并暂停自主调查，不得借用项目预算或切换未授权模型。

### 3.4 候选问题孵化与立项

```text
Draft → Under Review ┬→ Needs Revision
                     └→ Recommended ┬→ Approved（用户确认）→ 立项交接
                                    └→ Investigate Further | Watching | Deferred | Dismissed
```

Director 可整理正式陈述、背景、已有成果、参考项目、路线、障碍、文献与首阶段任务，生成新项目问题说明（如 `PROBLEM.md` 草案）。经用户确认并按现有项目流程立项后，建立 `Candidate Goal ↔ New Project` 双向关联；存在来源 Discovery 时，同步建立相关回链；新项目独立运行。

---

## 4. Director 角色架构与权限

HanaAgent 负责原生助手的身份、人格、用户日常记忆/偏好、会话与模型配置；Hana Math 负责角色绑定、研究工具权限、全局资产、候选问题、调查与预算。Director 可借助原生助手已有记忆理解用户偏好，V1 不另建个人记忆库。

- **绑定与换任**：Settings 提供原生助手选择、`Bound / Unbound` 状态、自主调查开关、预算与审阅策略。绑定时通过平台正式机制授予专属工具；解绑时撤权并结算在途任务；换任时新助手经正式工具接手全部研究档案，不迁移前任私人记忆；未绑定或离线时 Main 照常提名、待审排队、暂停自主调查。
- **权限矩阵**（全部在工具执行层按角色、绑定与授权校验；Main 的补充更正同样走提名流程）：

| 操作 | Project Main | Director | 用户 |
| --- | :---: | :---: | :---: |
| 读取项目数学材料 | 本项目 | 获准项目只读 | 可 |
| 跨项目检索 | 按授权 | 可 | 可 |
| 搜索、阅读全局 Discovery | 可 | 可 | 可 |
| 提交 Nomination | 本项目 | — | 可选 |
| 审阅提名、维护主题正文与评价、管理 Candidate Goal | — | 可 | 可 |
| 启动有限调查 | — | 授权预算内 | 可 |
| 修改用户私人批注 | — | — | 可 |
| 直接修改项目规范 Fact | — | — | — |
| 调度正式项目 Worker | 本项目 | — | 按现有权限 |
| 批准正式立项、重大方向调整与永久删除 | — | — | 仅用户 |

- **逻辑工具分组**（实施时可复用或合并为带 `action` 的统一入口）：
  - **Main（查阅与提名）**：`discovery_search`、`discovery_get`、`discovery_nominate`
  - **Director · 项目只读**：`project_list`、`project_overview`、`project_subgoal_list`、`project_fact_search`、`project_fact_get`、`project_fact_graph`、`project_memory_search`、`project_memory_get`
  - **Director · 提名与主题**：`nomination_list`、`nomination_get`、`nomination_review`、`discovery_search`、`discovery_get`、`discovery_create`、`discovery_update`、`discovery_relate`、`discovery_assess`、`discovery_history`
  - **Director · 候选立项**：`candidate_goal_list`、`candidate_goal_get`、`candidate_goal_create`、`candidate_goal_update`、`candidate_goal_recommend`、`candidate_goal_prepare`
  - **Director · 调查与文献**：`research_explore`、`research_evaluate`、`research_investigation_status`、`research_investigation_result`、`research_investigation_stop`、`research_budget`、`search_arxiv_theorems`

---

## 5. 运行调度、界面与通知

- **运行模式**：交互模式下用户可直接向绑定助手询问近期发现、跨项目联系、候选课题与论文素材。自主模式采用**持久化待办 + 低频周期审查**（不跑持续开放循环）：新提名与主题更新入审阅队列；证据变更排复核；项目完成查漏、长期受阻时可选跨项目机会回顾；周期到期或用户请求时做有限回顾与获准调查；无待办则休眠，重启后从持久化待办恢复未处理事项。
- **界面视图**：与 Projects、Paper Studio 并列提供 Research Horizons 入口，Settings 管理角色与预算。
  - **Overview**：回答“最近值得关注什么”，汇总新发现、实质更新、推荐问题、待审提名、待复核证据与调查预算。
  - **Discoveries（列表与详情）**：展示主题、核心成果、证明与文献状态、来源、数学正文、证据、评价、开放问题、关联、历史与私人批注。
  - **Candidate Goals**：呈现陈述、动机、研究基础、障碍、调查、正反理由与立项/暂缓流转。
  - **Nominations / Investigations** 与 **Project 内关联入口**：查看提名队列、调查进度及本项目衍生资产。
- **三级通知**：`Quiet Record`（静默留档）、`Research Digest`（近期进展汇总）、`Research Alert`（重大发现、证据更正或需及时决策事项，附已验与不确定范围及建议行动）。
- **导出与迁移**：预留 Markdown 主题导出、证据与来源索引、独立备份、候选问题导出及不依赖特定助手身份的恢复能力。

---

## 6. V1 范围、验收闭环与实施路线

### 6.1 V1 优先级

| 优先级 | 范围 |
| --- | --- |
| **P0 · 核心闭环** | 全局持久化；Nomination 模型、Main 提名流与按状态找回待审材料；Discovery 主题档案（Markdown 正文、证据引用、读取时核对当前有效性且不误展失效证据、版本历史、基础浏览）；Director 原生助手绑定、动态授权及按证据引用读取获准来源；Candidate Goal 维护、基础双向回链与用户确认立项交接 |
| **P1 · 深度能力** | Director 主动跨项目全局搜索、独立科研价值评价、有限自主调查与预算控制、独立持久化任务队列与后台事件调度、证据变更后主动定位受影响对象并生成复核待办通知 Director、全局关联浏览与综合检索、导出与备份 |
| **暂不纳入 V1** | 独立 Research Direction / Opportunity 层、动态个人研究版图、高级关系可视化、大规模开放式自主探索、自动长期文献监控、自动创建/启动正式 Goal、新个人记忆库、复杂价值打分与长期成长分析 |

### 6.2 核心端到端验收闭环

以指标四项目为参考蓝本，串联 7 条核心闭环（开发与故障演练用合成数据）：

1. **无 Director 提名**：Main 识别六域定理独立性并持久化提名，重试与重启不重复，异常不中断研究。
2. **建立独立主题**：绑定 Director，审阅提名并回查原 Fact/证明，建立 Gauss 多层结构主题并保持可追溯。
3. **主题演化**：Main 补充 $\theta$ 图刚性，Director 整合入原主题，版本历史与来源完整保留。
4. **更换 Director**：解绑旧助手并绑定新助手，旧助手失权，新助手接手全部研究档案，私人记忆不迁移。
5. **独立评价与调查**：调查文献、推广潜力与障碍并保存评价；原判、调查与评价分离，独立预算且不写入 Fact Graph。
6. **孵化新项目**：推荐“一般边界数下的高度合并树问题”，经用户确认立项，建立主题/问题/新项目双向回链。
7. **证据撤销传播**：撤销被引用的 Fact，受影响主张转 `needs_review`，关联评价与候选问题生成复核待办，历史版本保留。

### 6.3 Phase 0 技术调研与分阶段路线

开工前先核实 6 个平台与架构边界：
1. **原生助手授权**：能否向已有原生助手动态授/撤 App 工具，绑定变更后会话如何刷新权限。
2. **正式读取与快照**：哪些跨项目只读接口可复用，以及来源项目删除/归档时如何保留证据快照。
3. **调度与持久化**：审阅任务投递与现有调度/持久化机制的复用方式。
4. **失效传播**：Fact 撤销/更正有无可订阅事件，以及当前有效性核对方式。
5. **可计量预算**：平台可可靠计量和限制的资源单位。
6. **立项与兼容**：现有项目创建与用户授权流程的复用方式，及旧项目数据兼容性。

| 阶段 | 核心工作 | 阶段出口 |
| --- | --- | --- |
| Phase 0 | 架构与平台接口调研 | 明确角色绑定、授权、持久化与跨项目访问的技术边界 |
| Phase 1 | 数据与证据层 | 提名、主题可靠持久化，来源可追溯，证据有效性可核对 |
| Phase 2 | Main 提名工作流 | 项目可审视并提名独立成果，与现有研究解耦 |
| Phase 3 | Director 绑定与工具 | 获授权原生助手可维护全局资产，解绑后权限失效 |
| Phase 4 | Research Horizons 界面 | 用户可浏览、审阅与管理发现 |
| Phase 5 | Candidate Goal 与立项交接 | 维护候选问题（主题孵化或独立提出），用户确认后立项并双向回链 |
| Phase 6 | 有限自主调查 | 支持 Explorer/Evaluator 调查、独立评价与预算控制 |
| Phase 7 | 端到端回归与验收 | 完成故障路径验证与真实研究场景闭环验收 |
