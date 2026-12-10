# Paper Studio 2.0 工作流设计（5 角色 × 6 阶段）

本文定义 Paper Studio 2.0 的可执行多角色工作流：**角色权限边界、阶段流转、输入/输出、门禁打回机制与代码实施清单**。只面向工程落地，解决当前流水线的 4 个实证问题：

1. **引文稀薄且脱节**：`paper-citation` 未打通 Matlas（`search_arxiv_theorems`）路由、仅在成稿后被动查错，且不记录选材动机，导致离线撰稿人无法写出有据可查的文献定位。
2. **结构拼装与符号膨胀**：缺少写前骨架关卡，多节并行起草容易各自引入大量临时字母，且把概念推进与密集计算混排。
3. **忠实度边界过死**：独立的 `paper-auditor` 逐行核对源项目 Fact 映射，既束缚证明重构，又与独立盲审 `paper-referee` 职责重叠。
4. **精修流转生硬**：未区分“读者挑毛病”与“用户拍板改不改”，容易把所有修订塞进同一条固定流程。

---

## 一、核心原则

1. **忠实度边界**
   - **必须 100% 忠实**：主定理与核心推论的假设与结论不缩水、不夸大、不丢核心结果；严禁把源项目 `non-canonical-memory` 混充已证定理或证明步骤；存在真实数学缺口必须暴露 `[GAP]`。
   - **允许自由重构**：证明顺序、引理拆合、记号体系与表述方式**不必**与源项目 Fact Graph 一一对应。源项目定位为**目标锚点 + 高可信积木库 + 防雷地图**。
   - **终极数学裁判**：证明本身是否严谨成立，由严格盲审的 `paper-referee` 独立裁决。
2. **源项目按需只读**
   - 允许读源项目的角色通过 `paper_source_graph` 与 `paper_source_memory` 按需查询，不做静态全量倾倒；`paper-referee` 与 `paper-reader` 严格隔离源项目。
3. **零硬性配额，用户握决策权**
   - 不设强制引文数配额，不设强制精修改动配额。`paper-reader` 只记录带确切坐标的客观问题；是否发起 `v(N+1)` 重构以及采纳哪些意见，由用户拍板。

---

## 二、角色分工与权限边界（5 角色）

退役独立的 `paper-auditor`：主定理不缩水与源项目硬数据抽检归并到 `paper-editor`，数学证明真伪完全归口 `paper-referee`（纯推理盲审）。

| 角色 | 源项目访问 | 外部检索（Matlas / Web） | 文件写权限 | 唯一职责 |
| --- | --- | --- | --- | --- |
| `paper-editor` | 只读（Graph + Memory） | **只读 Matlas（`search_arxiv_theorems`，用于摸底与审骨架核对经典定理/记号；正式入账仍归 `paper-citation`）** | 调度文档与修改单 | 定选题逻辑与定向检索清单、拆派任务、核对**目标不缩水 & 硬数据未抄错**、判门禁与交付 |
| `paper-citation` | 只读 | **是（`search_arxiv_theorems` + `web_search` / `web_fetch`）** | `REFERENCE_LEDGER.json`、`refs.bib` | 写前定向建带动机的文献池；写后逐处核验正文 `\cite` 与原文一致 |
| `paper-writer` | 只读（Graph 查真 + Memory 查动机/防雷） | **否（严格离线）** | `versions/vN/manuscript/*`、`NOTATION.md` + `paper_compile` | 写纯陈述骨架、填主体证明、后置写 Intro/Abstract/Remarks、按修改单改稿或整节重写 |
| `paper-referee` | **严禁（盲审隔离）** | 否 | 审稿意见（`paper_review_submit`） | 独立逐行盲审数学推导自洽、无跳步、无矛盾与符号冲突 |
| `paper-reader` | **严禁（盲读隔离）** | 否 | 诊断清单 | 盲读查结构、可跳读性、符号负载与表述硬伤；不碰数学真伪，不直接下令改稿 |

---

## 三、6 阶段端到端工作流

```mermaid
flowchart TD
    S0["Stage 0: 定向建盘 (Editor + Citation)"] --> S1["Stage 1: 纯陈述骨架 (Writer)"]
    S1 --> G1["骨架把关 (Editor 目标核对 + Reader 盲读)"]
    G1 -- "结构/符号/目标问题 (最多 1 轮)" --> S1
    G1 -- "确认真 GAP" --> STOP["停机回报用户回源项目补证"]
    G1 -- "锁死接口" --> S2["Stage 2: 填充主体证明 (Writer + 编译)"]
    S2 --> S3["Stage 3: 后置写 Intro / Abstract / Remarks (Writer)"]
    S3 --> S4["Stage 4: 并行终审 (Referee + Citation + Editor 抽检)"]
    S4 -- "must-fix 增量修复 (最多 2 轮)" --> S4
    S4 -- "零 must-fix + 编译通过" --> V1["冻结交付 v1 READY + 附带 Reader 冷读体检单"]
    V1 --> DEC{"用户查看 v1 与 Reader 不满意清单"}
    DEC -- "满意" --> DONE["结束"]
    DEC -- "下达重构/精修指导" --> S5["Stage 5: v(N+1) 受指导修订 + 分级回检"]
    S5 --> VN["冻结交付 v(N+1) READY + 新版 Reader 反馈"]
    VN --> DEC
```

### Stage 0 — 定向建盘
- **执行者**：`paper-editor` → `paper-citation`
- **输入**：源项目 `paper_source_graph(skeleton)`、按需查询的 `paper_source_memory` 与 `external_refs`。
- **动作**：
  1. `paper-editor` 确定主定理与刚性结论、按逻辑依赖梳理证明主线、标注真实障碍/边界点，并开出**定向检索清单**（覆盖 4 类角色：`origin` 问题源头、`prior_result` 前人边界/低维结果、`method` 同类方法谱系、`dependency` 外部依赖引理）。
  2. `paper-citation` 拿到清单后调用 `search_arxiv_theorems`（Matlas）与 `web_search` / `web_fetch` 核实真实文献，写入 `REFERENCE_LEDGER.json` 与 `refs.bib`。
- **产出**：Editor 逻辑提纲 + 带选材动机的初始 `REFERENCE_LEDGER.json` 与 `refs.bib`。
- **过关条件**：逻辑主线明确，初始文献池已核实落盘。

### Stage 1 — 纯陈述骨架（原地落在 `manuscript/sections/*.tex`）
- **执行者**：`paper-writer` →（`paper-editor` + `paper-reader` 并行把关）
- **输入**：Editor 逻辑提纲、`REFERENCE_LEDGER.json`、源项目只读访问。
- **动作**：
  1. `paper-writer` 在 `versions/v1/manuscript/sections/*.tex` 原地写出主体章节（Sections 2–N 及附录框架）的 **2–4 页纯陈述骨架**：仅包含节标题、最少必需定义、全部 `Theorem / Proposition / Lemma / Corollary` 精确陈述、陈述间 1–2 句衔接语与 `% PROOF_TODO` 占位（**暂不写 `\begin{proof}`**）；同步写好 `NOTATION.md`（区分全局核心符号与节内局部符号边界），跑 `paper_compile` 通过。
  2. `paper-editor` 核对目标不缩水、假设无遗漏、核心链条无源项目缺口。
  3. `paper-reader` 盲读这 2–4 页纯陈述，只检查 3 项可观测指标：① 跳过证明能否走通主定理逻辑；② 全局符号是否过载或未定义；③ 概念推进与纯计算验证是否已分层。
- **门禁与打回**：
  - 确认源项目存在真实数学缺口 → 立刻标 `[GAP]` 停机，提示用户回源项目补证；
  - 发现目标偏差或可观测的结构/符号问题 → Editor 合并意见打回 Writer 修改骨架（**最多 1 轮**）；
  - 通过 → **锁死骨架接口**，进入 Stage 2。

### Stage 2 — 填充主体证明
- **执行者**：`paper-editor` 拆派 → `paper-writer`
- **输入**：锁死骨架的 `manuscript/sections/*.tex`、`NOTATION.md`、分配的目标 `\label` 与相关 `factIds`、源项目只读访问。
- **动作**：
  - 强耦合主线章节按依赖顺序派发；无耦合的独立附录或并列分支可并行派发。
  - `paper-writer` 在原 `.tex` 文件中原地填入 `\begin{proof}`，遵守符号预算与引理粒度（>15–20 行且有清晰输出的独立技术块抽为带标题 Lemma，2–3 行平凡算术不拆），跑 `paper_compile` 过编译。
  - **受控回溯**：若填证明时发现上游陈述需微调或某段长计算宜移入附录，Writer 不私自破坏其他节接口，而在回报里标明 `SKELETON_ADJUSTMENT`，由 Editor 统一协调并同步更新对应接口。
- **过关条件**：主体及附录所有证明填完、无未解决 `[GAP]`、`paper_compile` 零报错。

### Stage 3 — 后置写总览（Introduction、Abstract 与 Remarks）
- **执行者**：`paper-writer`（单人贯通，不拆人）
- **输入**：已完整定型的 Sections 2–N 正文与 `\label`、`REFERENCE_LEDGER.json`（含动机与核实笔记）、源项目记忆里的真实边界点。
- **动作**：起草 `sections/introduction.tex`、`main.tex` 中的 `Abstract` 以及确有真实材料的简短 `Remark`（不写空洞的 `Conclusion` 节，无真实边界/推广材料则不硬写 `Remark`）；执行全稿 `paper_compile`。
- **过关条件**：全稿（摘要 + 引言 + 正文 + 附录 + 参考文献）编译零报错，无 `??` 缺失引用。

### Stage 4 — 终审交付与 Reader 体检（`v1 READY`）
- **终审执行者（并行）**：
  - `paper-referee`：纯推理逐行盲审全稿数学严谨性（独立投稿视角）。
  - `paper-citation`：核对正文每一处 `\cite` 是否忠实于原文与 `verifiedNote`，检查有无幻觉引文、错引或明显漏引。
  - `paper-editor`：抽检 2 项源头对齐——① 主定理与核心推论相对源项目未缩水/未跑偏；② 涉及源项目复杂系数/表格/数值界的数据未抄错。
- **修复环（最多 2 轮）**：
  - 仅针对三方明确的 `must-fix` 由 Editor 汇总去重成修改单（逐条指定 `patch` 或整节 `write`），派 `paper-writer` 修复并重新编译；
  - **按改动范围增量复审**：仅动引文只复审 `paper-citation`；动数学内容必须复审 `paper-referee` + `paper-editor` 抽检。
- **冻结与体检交付**：
  - 三线零 `must-fix` 且完整编译链（`pdflatex -> bibtex -> pdflatex x2`）零报错 → 冻结 **`v1 READY`**，交付 `main.pdf`、`arxiv-source.zip` 与 `DELIVERY_MANIFEST.md`。
  - **附带 Reader 冷读体检（不阻塞 `v1 READY`）**：对定稿 `v1` 执行一次 `paper-reader` 盲读，产出带确切文件/位置/证据的**不满意清单**（同时标明哪些章节已干净、建议不动），随 `v1 READY` 一并呈现给用户，由用户决定是否进入 Stage 5。

### Stage 5 — 用户拍板的受指导重构/精修（`v2+ READY`，按需触发）
- **触发条件**：用户看完 `vN` 与 Reader 不满意清单后明确发起（采纳全部/部分 Reader 意见，或给出新的定向修改/大改要求）。全程在新建的 `versions/v(N+1)/` 分支上操作，**绝不修改已冻结的 `vN READY`**。
- **执行路径（由 Editor 按用户指导范围选择）**：
  1. **需增补文献**：先派 `paper-citation` 做增量检索并入账 `REFERENCE_LEDGER.json` 与 `refs.bib`。
  2. **局部修订或单节重写**：Editor 出精确修改单，派 `paper-writer` 用 `patch` 或整节 `write` 执行并编译。
  3. **大幅结构重构或接入源项目新成果**：对受影响章节局部重走 **Stage 1（改纯陈述骨架）→ Stage 2（填新证明）→ Stage 3（同步更新 Intro / Abstract / Remarks）**。
- **按实际改动范围分级回检（最多 1 轮修复）**：

| 本次 `vN → v(N+1)` 实际改动范围 | 必须通过的回检门禁 |
| --- | --- |
| 仅文字润色 / 排版 / 删废话（未动公式、逻辑、引文） | `paper_compile` + `paper-reader`（或 `paper-editor`）复核语义未偏 |
| 动了 `\cite` / `refs.bib` / 文献背景段落 | 必过 `paper-citation` |
| 动了任何数学陈述、公式、引理拆合、证明步骤 | 必过 `paper-referee`（盲审数学无损）+ `paper-editor`（核主定理不缩水 & 硬数据未抄错） |

- **冻结与反馈**：回检通过 → 冻结 **`v(N+1) READY`**，同样附带新版 `paper-reader` 冷读反馈（核对上轮不满意项是否消除 + 剩余问题），再次将决定权交还用户。

---

## 四、关键数据约定（复用现有文件，零新增重型 Schema）

1. **`REFERENCE_LEDGER.json`（扩展 3 个轻量字段）**：
   - `role`: `"origin" | "prior_result" | "method" | "dependency"`
   - `motivation`: 1–2 句话说明为何挑选该文献及建议放置位置。
   - `verifiedNote`: `paper-citation` 亲眼核实到的客观结论（可带精确 Theorem/Section 号；仅读到摘要时显式标注 `abstract-only`，禁止脑补定理号）。
2. **`NOTATION.md`（两段式符号预算）**：
   - `## Global Core Notation`：全篇共享核心符号（克制数量，跨节不变）。
   - `## Section-Local Scope`：明确各节内部临时符号仅限本节/本证明使用，不向后泄漏，不提前进入引言。
3. **`manuscript/sections/*.tex` 原地骨架**：
   - Stage 1 直接写入正式目录，证明体暂用 `% PROOF_TODO` 占位；Stage 2 原地替换，不再并行维护易漂移的独立大纲副本。
4. **Reader 体检单（`versions/vN/reviews/diagnosis-*.json` 或精简可读报告）**：
   - 每条不满意项必须带精确位置（文件 + 节/引理/段落）与可观测依据；允许空列表并显式列出“建议不动的章节”。

---

## 五、分步代码实施清单

按依赖顺序拆为 4 个独立可测阶段，逐阶段落地与验证：

1. **Phase 1 — 打通文献底座与动机字段**
   - 在 `packages/hana-math/index.js`、`packages/hana-math/research-tools.mjs`、`packages/hana-math/paper-studio/paper-service.mjs` 中为已绑定的 `paper-citation` 会话打通 `search_arxiv_theorems`（Matlas）路由，同时保持 `paper-writer` / `paper-referee` / `paper-reader` 与外部聊天会话拒绝访问。
   - 扩展 `paper_ledger_update`（`packages/hana-math/paper-studio/paper-tools.mjs`、`packages/hana-math/paper-studio/paper-store.mjs`）支持写入与读取 `role`、`motivation`、`verifiedNote`。
2. **Phase 2 — 5 角色精简与写作自由度解绑**
   - 从 `packages/hana-math/paper-studio/paper-roles.mjs`、`packages/hana-math/paper-studio/paper-dispatch.mjs`、`packages/hana-math/paper-studio/paper-review-schema.mjs`、设置页角色列表与默认配置中退役 `paper-auditor`（兼容读取旧工作区历史 `audit-*` 文件）。
   - 更新 `packages/hana-math/roles/paper-writer/card.json`（按任务分流 `patch` 与整节 `write`）及 `packages/hana-math/paper-studio/paper-store.mjs` 中的 `DEFAULT_STYLE_GUIDE`（修正单次技术块引理拆合规则，去掉空洞总结段）。
3. **Phase 3 — Stage 0–4 起草流转与交付附带 Reader 体检**
   - 更新 5 个角色卡（`paper-editor` / `paper-citation` / `paper-writer` / `paper-referee` / `paper-reader`）与 `packages/hana-math/paper-studio/paper-service.mjs`、`packages/hana-math/paper-studio/paper-dispatch.mjs` 的阶段提示词与交付门禁（`v1 READY` 门禁收敛为 `referee` + `citation` + `compile`，交付后支持附带非阻塞 `paper-reader` 冷读体检单）。
   - 精简 `paper_review_submit` 对 `paper-referee` 的校验提示，消除无关字段引发的重复工具报错。
4. **Phase 4 — Stage 5 受指导重构、分级回检与回归验收**
   - 重构 `polish` 入口以承接用户指导与选定的 Reader 意见，支持 `paper-citation` 增量检索、局部重走 Stage 1→2→3，以及按改动范围分级回检。
   - 同步 `prompt-sources.json`、补充单元测试、跑全量回归、打包与隔离 Host 冒烟验证。
