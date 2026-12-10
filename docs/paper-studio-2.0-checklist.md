# Paper Studio 2.0 施工清单与进度追踪

> 配套设计：[Paper Studio 2.0 工作流设计](design/paper-studio-2.0-methodology.md) · [路线图](roadmap.md) · [Paper Studio 1.0 收口清单](paper-studio-checklist.md)
>
> 维护约定：按 Phase 1 → Phase 4 顺序逐项推进；每完成一个子步并跑通对应验证后立即勾选 `[x]`；阶段提交时补记 commit。
>
> 已确认核心决策：
> 1. 精简为 **5 角色**（`paper-editor` / `paper-citation` / `paper-writer` / `paper-referee` / `paper-reader`），退役独立 `paper-auditor`；
> 2. 忠实度边界为**主定理/假设/硬数据严格忠实，证明结构与记号允许自由重构**，`paper-referee` 保持纯推理盲审作为数学终极裁判；
> 3. Stage 1 纯陈述骨架原地写在 `versions/vN/manuscript/sections/*.tex`（`% PROOF_TODO` 占位），Stage 2 原地填证明，Stage 3 后置写 `Introduction` / `Abstract` / `Remarks`；
> 4. `vN READY` 交付附带**非阻塞 `paper-reader` 冷读体检单**，由用户拍板是否触发 `v(N+1)` 受指导重构（零引文数配额、零精修改动配额）。

---

## Phase 1：文献底座与选材动机字段（Stage 0 & Stage 4 引文基础）

- [x] **1A. 打通 `paper-citation` 与 `paper-editor`（只读摸底）的 Matlas（`search_arxiv_theorems`）路由**
  - 在 [index.js](../packages/hana-math/index.js)、[research-tools.mjs](../packages/hana-math/research-tools.mjs) 与 [paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs) 中，为已绑定的 `paper-citation` 与 `paper-editor` 会话开放只读 `search_arxiv_theorems` 路由（复用 `LiteratureService`，遵循 `app/runtime.network` 宿主授权；正式入账 `REFERENCE_LEDGER.json` / `refs.bib` 仍统一归 `paper-citation`）；
  - 严格保持权限隔离：`paper-writer`、`paper-referee`、`paper-reader` 及外部聊天会话调用 `search_arxiv_theorems` 必须继续被拒绝；
  - 更新 `search_arxiv_theorems` 工具描述与单测（覆盖 `paper-citation` / `paper-editor` 正常检索、网络异常降级与越权角色拒绝）。

- [x] **1B. 扩展 `REFERENCE_LEDGER.json` 与 `paper_ledger_update` 选材动机字段**
  - 修改 [paper-store.mjs](../packages/hana-math/paper-studio/paper-store.mjs) 与 [paper-tools.mjs](../packages/hana-math/paper-studio/paper-tools.mjs)：为账本条目新增并校验轻量字段 `role`（`origin | prior_result | method | dependency`）、`motivation`（选材动机与放置位置）与 `verifiedNote`（核实到的客观结论；仅读到摘要时显式标注 `abstract-only`，禁止脑补定理号）；
  - 支持写前建池与写后核验复用同一账本，写入核实条目时同步维护 `refs.bib`，并向后兼容旧工作区无新增字段的 `REFERENCE_LEDGER.json`；
  - 补齐 `paper_ledger_update` 校验、同步 `refs.bib` 与旧账本兼容单元测试。

---

## Phase 2：5 角色精简与写作自由度解绑

- [x] **2A. 后端退役独立 `paper-auditor` 并收敛角色与门禁**
  - 更新 [paper-roles.mjs](../packages/hana-math/paper-studio/paper-roles.mjs)：从 `PAPER_ROLE_IDS`、`PAPER_DISPATCH_ROLE_MAP`、`PAPER_ROLE_BUILTIN_TOOLS`、`PAPER_ROLE_APP_TOOLS` 与文件权限判定中移除 `paper-auditor`，收敛为 5 角色单一真相源；
  - 核实 [profile-service.mjs](../packages/hana-math/profile-service.mjs)、[panel-service.mjs](../packages/hana-math/panel-service.mjs) 与 `math_paper(role_status)` 自动跟随 5 角色清单，不再要求配置 `paper-auditor` 模型；
  - 更新 [paper-dispatch.mjs](../packages/hana-math/paper-studio/paper-dispatch.mjs)、[paper-review-schema.mjs](../packages/hana-math/paper-studio/paper-review-schema.mjs) 与 [paper-tools.mjs](../packages/hana-math/paper-studio/paper-tools.mjs)：移除 `auditor` 派发与 `AUD-*` 提交通道，`paper_review_submit` 仅服务 `paper-referee`（`REF-*`），并将 `READY` 门禁收敛为 `referee` + `citation` + `compile`；
  - 移除已退役的 `paper-auditor` 角色卡目录并同步 [prompt-sources.json](../packages/hana-math/prompt-sources.json)。

- [x] **2B. 看板 Papers 视图适配 5 角色与旧工作区兼容**
  - 更新 [paper-dashboard-routes.mjs](../packages/hana-math/paper-studio/paper-dashboard-routes.mjs)、[paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs) 与 [papers-view.mjs](../packages/hana-math/ui/dashboard/papers-view.mjs)：新版论文卡片展示 `Referee`、`Citation`、`Reader 体检单` 与编译状态，不再显示“待派发 paper-auditor”；
  - 对存量旧论文工作区若磁盘保留历史 `reviews/audit-*.json`，保持只读兼容展示、不报错崩溃。

- [x] **2C. 解绑 `paper-writer` 重写权限与更新写作/符号默认模板**
  - 更新 [paper-writer/card.json](../packages/hana-math/roles/paper-writer/card.json)：按任务分流写入方式——局部修错/单点修改用 `paper_file(patch)`，搭骨架、拆解密排推导、重写引言或整节重构直接用 `paper_file(write)`；
  - 更新 [paper-store.mjs](../packages/hana-math/paper-studio/paper-store.mjs) 中的 `DEFAULT_STYLE_GUIDE` 与 `NOTATION.md` 种子模板：
    - 修正引理粒度规则：2–3 行平凡算术不拆引理，>15–20 行且有清晰输出的独立技术块抽为带标题 Lemma；
    - 规定非平凡构造先交代硬约束、跨页引用给微提醒、不写空洞 `Conclusion` 节；
    - `NOTATION.md` 采用两段式预算（`Global Core Notation` / `Section-Local Scope`）。

---

## Phase 3：Stage 0–4 起草流转与交付附带 Reader 体检

- [x] **3A. Stage 0 & Stage 1：定向建盘与原地纯陈述骨架关卡**
  - 更新 [paper-editor/card.json](../packages/hana-math/roles/paper-editor/card.json)、[paper-citation/card.json](../packages/hana-math/roles/paper-citation/card.json)、[paper-writer/card.json](../packages/hana-math/roles/paper-writer/card.json)、[paper-reader/card.json](../packages/hana-math/roles/paper-reader/card.json) 与 [paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs)、[paper-dispatch.mjs](../packages/hana-math/paper-studio/paper-dispatch.mjs)：
    - **Stage 0**：Editor 定主定理、核心逻辑顺序与防雷点，向 `paper-citation` 开出定向检索清单；`paper-citation` 写前检索并填好带 `role / motivation / verifiedNote` 的文献池；
    - **Stage 1**：派 `paper-writer` 在 `versions/v1/manuscript/sections/*.tex` 原地写出 2–4 页纯陈述骨架（定义 + Theorem/Proposition/Lemma + 衔接语 + `% PROOF_TODO`，不写证明）与两段式 `NOTATION.md` 并编译；并行做 Editor 目标核对（防缩水 / 提前暴露 `[GAP]`）与 `paper-reader` 骨架冷读（可跳读性 / 符号负载 / 概念与计算分层），真 `[GAP]` 停机，其余最多打回 1 轮后锁死接口。

- [x] **3B. Stage 2 & Stage 3：按依赖填充证明与后置写总览**
  - 在 `paper-editor` 与 `paper-dispatch.mjs` 中落实 **Stage 2**：强耦合主线按依赖顺序派发，无耦合附录/分支可并行；Writer 原地替换 `% PROOF_TODO` 为 `\begin{proof}` 并通过编译；支持回报 `SKELETON_ADJUSTMENT` 由 Editor 统一微调上游接口；
  - 落实 **Stage 3**：主体章节定型编译通过后，单人派发 `paper-writer` 结合正文 `\label`、带理由文献池与真实边界点，贯通撰写 `sections/introduction.tex`、`Abstract` 与确有实料的 `Remark`，跑全稿编译确保零 `??` 缺失引用。

- [x] **3C. Stage 4：终审优化与交付附带非阻塞 Reader 体检**
  - 优化 [paper-review-schema.mjs](../packages/hana-math/paper-studio/paper-review-schema.mjs) 与 [paper-referee/card.json](../packages/hana-math/roles/paper-referee/card.json)：保持严格盲审隔离，清理易触发重复工具报错的冗长校验提示，明确要求 Referee 逐节/逐主要结果给出审稿结论、禁止空表敷衍；
  - 在 `paper-editor` 终审指令中固化 2 项源头抽检（主定理不缩水 + 涉及源项目的复杂系数/表格/数值界未抄错），仅针对 `must-fix` 做最多 2 轮修复与按改动范围增量复审；
  - 升级 `paper_deliver`（[paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs)、[paper-tools.mjs](../packages/hana-math/paper-studio/paper-tools.mjs)）：`v1 READY` 冻结交付后（不阻塞交付）支持执行并挂载 `paper-reader` 全稿冷读体检单（带精确文件/位置/证据的不满意清单 + 建议不动的章节），随交付摘要与看板 Papers 视图一并呈现给用户。

---

## Phase 4：Stage 5 用户受指导重构、分级回检与全链路验收

- [x] **4A. 重构 `polish` / `v2+` 入口以承接用户指导与 Reader 清单**
  - 更新 [paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs)、[paper-tools.mjs](../packages/hana-math/paper-studio/paper-tools.mjs)、[paper-dispatch.mjs](../packages/hana-math/paper-studio/paper-dispatch.mjs) 与 [SKILL.md](../packages/hana-math/skills/paper-studio/SKILL.md)：
    - 支持在新建的 `versions/v(N+1)/` 分支上接收用户指导（采纳指定 Reader 不满意项、自定义定向修改或实质性大改），绝不改动已冻结 `vN READY`；
    - 支持 3 类执行路径：需补文献先派 `paper-citation` 增量入账；局部修订/单节重写由 Editor 出单派 `paper-writer`（`patch` / `write`）；大幅结构重构或接入源项目新成果局部重走 Stage 1→2→3。

- [x] **4B. 落地改动分级回检门禁与新版 Reader 反馈**
  - 在 [paper-review-schema.mjs](../packages/hana-math/paper-studio/paper-review-schema.mjs) 与 [paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs) 中按 `vN → v(N+1)` 实际改动范围执行分级回检（最多 1 轮修复）：
    - 仅文字润色/排版 → `paper_compile` + `paper-reader`（或 `paper-editor`）语义复核；
    - 动了 `\cite` / `refs.bib` / 文献背景 → 必过 `paper-citation`；
    - 动了任何数学陈述、公式、引理拆合或证明步骤 → 必过 `paper-referee` + `paper-editor`（主定理不缩水 & 硬数据未抄错）；
  - 晋升 `v(N+1) READY` 时同样附带新版 `paper-reader` 冷读反馈（核对上轮问题是否消除 + 剩余不满意点），交回用户决定。

- [ ] **4C. 文档同步、全量测试、打包与实机对比验收**
  - 同步更新 [prompt-sources.json](../packages/hana-math/prompt-sources.json)、[packages/hana-math/README.md](../packages/hana-math/README.md)、[SKILL.md](../packages/hana-math/skills/paper-studio/SKILL.md) 及 [paper-studio.md](design/paper-studio.md) 中已过时的 6 角色与旧流程描述；
  - 补齐/更新 Paper Studio 2.0 单元与集成测试（覆盖 5 角色边界、Matlas 路由、账本动机字段、原地骨架与 Stage 0–5 状态流转、分级回检门禁、旧工作区兼容）；
  - 跑通全量验收：`npm test`、Python Core 单测、`node scripts/check-docs.mjs`、发布包校验（`scripts/check-package.py`）与隔离 Hana Host `--smoke`（后端加载 + 4 UI 页面）；
  - 使用真实已完成研究项目跑通一次 2.0 端到端起草与受指导重构，实测对比引文质量、符号密度、骨架可跳读性与 Reader 体检效果。
