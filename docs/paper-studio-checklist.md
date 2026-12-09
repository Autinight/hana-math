# Paper Studio 施工清单与进度追踪

> 配套设计：[Paper Studio 架构设计](design/paper-studio.md) · [路线图](roadmap.md)
>
> 维护约定：按依赖顺序逐项推进；每完成一个子步并跑通对应验证后立即勾选 `[x]`；阶段提交时补记 commit。
>
> 已确认技术决策：App 后端托管 `paper_dispatch`（6 角色固定工具集权限隔离）；多文件交付（`main.pdf` + `arxiv-source.zip`，不展平单文件）；`refs.bib` + `bibtex`（`pdflatex → bibtex → pdflatex × 2`，打包带 `.bbl`）；Phase 1 使用 `STYLE_GUIDE.md` + `BRIEF.md`；源项目 `complete` 时输出 `RESEARCH_NARRATIVE.md` 交接文档。
---

## Phase 1：Paper Studio 核心闭环（并行新建，零破坏现有研究功能；commit `3e38b0e`）

- [x] **1A. 源项目只读查询层与 `complete` 交接文档**
  - 新增 `paper-studio/project-read-query.mjs`（位于 `packages/hana-math/` 下）：公共跨项目只读查询层，统一封装 `Fact Graph`（含 `encapsulated` 子项目节点按需下钻）、`Global Memory`、`Glossary`、`Subgoals` 与项目元文档读取（基于 [project-core-access.mjs](../packages/hana-math/project-core-access.mjs) 与 Python Core 只读接口，支持单项目省略 `projectId`、多项目按 `projectId` 隔离）。
  - 扩展源项目结项流程（[project-service.mjs](../packages/hana-math/project-service.mjs) / [main-control-service.mjs](../packages/hana-math/main-control-service.mjs)）：项目 `complete` 时由原项目 Main 输出一份简短的 `RESEARCH_NARRATIVE.md` 交接文档（供后续 `paper-editor` 读取）。
  - 补齐 `project-read-query` 与 `RESEARCH_NARRATIVE.md` 单元测试。

- [x] **1B. 独立工作区存储、不可变版本快照与源图谱初始化**
  - 新增 `paper-studio/paper-store.mjs`：落盘于 `sdk.dataDir/papers/<paperId>/`，实现 `paper.json`（多源绑定 `sources[]`、`currentVersion` 单向指针）、`BRIEF.md`、`NARRATIVE.md`、`OUTLINE.md`、`NOTATION.md`、`STYLE_GUIDE.md`、`REFERENCE_LEDGER.json` 及 `versions/vN/`（`status.json`、`polish-plan.json`、`manuscript/`、`reviews/`、`builds/latest/`）持久化；强制路径沙箱与不可变版本只读保护（已有 `READY` 版本冻结不可写）。
  - 新增 `paper-studio/paper-source-reader.mjs`：基于 `project-read-query.mjs` 实现跨项目前驱闭包计算、紧凑拓扑骨架（`skeleton` / `map`）、`NARRATIVE.md`、`NOTATION.md` 与 `REFERENCE_LEDGER.json` 自动播种，以及 `headlineFactIds` 有效性核验。
  - 补齐工作区沙箱、多项目闭包与版本冻结单元测试。

- [x] **1C. 多文件 TeX + BibTeX 编译与 arXiv 打包增强**
  - 升级 [paper-compile-service.mjs](../packages/hana-math/paper-compile-service.mjs)（保留并扩展 [paper-compile-plan.mjs](../packages/hana-math/paper-compile-plan.mjs)）：复制整个 `versions/vN/manuscript/` 进隔离编译目录，支持 `\input{sections/*.tex}`、`macros.tex`、`refs.bib`（`pdflatex → bibtex → pdflatex × 2`），维持 `-no-shell-escape`、`openin_any=p`、`-recorder` 加固。
  - 返回结构化编译摘要 `{ ok, pdfPages, errors: [{ file, line, message }], warnings: { undefinedRefs, undefinedCites, overfullBoxes }, buildDigest }`，落盘 `builds/latest/{main.pdf, compile.log, summary.json}`；实现 `arxiv-source.zip` 打包（含 `main.tex`、`sections/*.tex`、`macros.tex`、`refs.bib` 及生成的 `.bbl`）。
  - 补齐多文件编译、BibTeX、错误解析与源码打包测试。

- [x] **1D. 6 类单一职责角色模板、提示词与设置面板**
  - 扩展 [profile-service.mjs](../packages/hana-math/profile-service.mjs) 与 [panel.html](../packages/hana-math/ui/panel.html) / [panel-service.mjs](../packages/hana-math/panel-service.mjs)：新增论文角色分组（`paper-editor` / `paper-writer` / `paper-auditor` / `paper-referee` / `paper-citation` / `paper-reader`），支持分角色配置模型与思考档位。
  - 在 `packages/hana-math/roles/` 新增 6 套角色卡与提示词（`paper-editor` / `paper-writer` / `paper-auditor` / `paper-referee` / `paper-citation` / `paper-reader`），同步更新 `packages/hana-math/prompt-sources.json`。
  - 严格固化工具集边界：`paper-referee` 与 `paper-reader` 零源项目权限；`paper-writer` 禁网且限定写当前版本 `manuscript/` 与 `NOTATION.md`；`paper-reader` 无 `paper_review_submit` 硬打回权。

- [x] **1E. 审稿协议、引文账本与内部工具集（`paper_*`）**
  - 新增 `paper-studio/paper-tools.mjs`：注册主编与 Subagent 内部工具：
    - `paper_source_graph`、`paper_source_memory`（仅授予 `editor / writer / auditor / citation`，返回体显式标记 `authority: "non-canonical-memory"`）；
    - `paper_file`（`list / read / write / patch`，按角色与 `versions/vN/` 状态执行写沙箱隔离）；
    - `paper_compile`（授予 `editor / writer`）；
    - `paper_review_submit`（Schema 校验 `AUD-*` / `REF-*`、三档 `severity`、六类 `category`、跨轮次 `resolutions` 核销，落盘 JSON 并自动渲染人读 `.md`）；
    - `paper_ledger_update`（授予 `citation`，维护 `verified / mismatch / unverified / hallucinated`）；
    - `paper_deliver`（单动作交付：按 `manuscriptDigest` 机械判定并盖 `READY` 或 `DRAFT-vN` 章，产出 `DELIVERY_MANIFEST.md` 与 `stage_files` 附件）。

- [x] **1F. 主编会话、托管派工调度器与双流水线门禁**
  - 新增 `paper-studio/paper-editor-session.mjs`：创建首页可见（`home / public`）`paper-editor` 会话，原生兼容 Hana `1.6.31` 与 `1.6.40+`。
  - 新增 `paper-studio/paper-dispatch.mjs`：基于 [research-sessions.mjs](../packages/hana-math/research-sessions.mjs) 托管派发 `writer / auditor / referee / citation / reader`，落实“闭包 ≥ 10 条时派发 `writer` 必传支点 `factIds`”守卫、多章节并行派发、每轮审稿冷启动契约（Round 2 注入未结 `issues` + Author Response + `unified diff`；精修大改轮默认冷启动盲审新稿）。
  - 新增 `paper-studio/paper-service.mjs` 并暴露 `math_paper` 工具（`create / polish / list / status / deliver / archive`）：
    - **流水线 A（起草 `create` → `v1 READY`）**：自动缺省填充、`STYLE_GUIDE.md` 软引导、审修预算上限（`auditor+citation` 最多 2 轮、`referee` 最多 2 轮）、三类硬卡点熔断（缺 `headlineFactIds` / 源图谱真 `[GAP]` / 超预算仍未清 `must-fix`）并导出 `DRAFT-v1`。
    - **流水线 B（精修 `polish` → `v2, v3... READY`）**：冻结 `currentVersion` → `paper-reader` 冷读诊断 → `editor` 制定 `polish-plan.json` → `writer` 自由重构/润色 → **`paper-referee` 独立盲审（核心门禁）** + `paper-auditor` 轻量主定理防漂移检查（最多 1 轮修复）→ `paper-reader` 复读确认改善 → 晋升 `currentVersion`。
    - **准出门槛与防过度防御**：机械校验 `READY` 矩阵、`human override`（`waived` 留痕）与局部微调 `stale` 快速复核；实现 Phase 1 极简 `[GAP]` 熔断与对话恢复。

- [x] **1G. 集成测试与宿主冒烟验证**
  - 补齐 `paper-studio` 单元与集成测试（覆盖双流水线状态流转、工具隔离、审稿核销、`READY/DRAFT` 判定、不可变版本晋升、`[GAP]` 熔断）。
  - 跑通全套现有回归与官方隔离 Hana Host `--smoke` 验证。

---

## Phase 2：真实项目实测与调优

- [ ] **2A. 端到端真实项目跑通与质量调优**
  - 挂载已完成的三维项目，完整走通起草流水线（`v1 READY`）与精修流水线（`v2` 结构重构、`v3` 行文润色），交付 `main.pdf` + `arxiv-source.zip`；
  - 依据实测成稿质量调优 6 套角色提示词、分章支点筛选策略与审稿严格度。

---

## Phase 3：看板 Paper 视图与旧版管线退场

- [x] **3A. 研究看板新增 Papers 视图**
  - 在 `packages/hana-math/ui/dashboard/` 增加 **论文（Papers）** 顶栏视图：展示论文列表、`currentVersion`、源项目映射、章节与审稿/引文状态、PDF 预览与源码下载。

- [x] **3B. 彻底移除旧版 6,363 行遗留论文管线**
  - 删除旧版 14 个遗留模块（13 个 `paper-*.mjs` 与 `reference-verification.mjs`；仅保留升级后的 [paper-compile-service.mjs](../packages/hana-math/paper-compile-service.mjs) 与 [paper-compile-plan.mjs](../packages/hana-math/paper-compile-plan.mjs)）；
  - 移除 `math_project` 中旧 `paper_*` 动作及 [project-report-service.mjs](../packages/hana-math/project-report-service.mjs) 中全部旧论文状态机分支（仅保留轻量 `human-summary` 进度报告）；
  - 同步清理旧测试与文档，跑通全量回归与打包校验（`scripts/check-package.py`、`node scripts/check-docs.mjs`）。
