# 三期架构实施清单与进度追踪

> 配套文档：[路线图](roadmap.md) · [Phase 1–2 设计](design/context-and-memory-management.md) · [Phase 3 设计](design/subgoal-drilldown-subprojects.md)
>
> 维护约定：按依赖顺序逐项推进；每完成一个子步并跑通对应验证后立即勾选 `[x]`；阶段提交时补记 commit；进入 Phase 3 前再按同样粒度展开 Phase 3 清单。

---

## Phase 1：上下文与记忆底仓止血（已完成，提交 `634f4d5`）

- [x] **1A. Python Core 记忆检索与生命周期底层**
  - 新增 `engine/src/hana_math_engine/memory.py` 并接入 `engine/src/hana_math_engine/research.py`（不改 vendored `danus`）；
  - 仅值域分词的 BM25（支持中英文与 LaTeX/Unicode 数学符号）、`verification` 移出模型全局记忆、`master_guidance`/`elaboration` 覆盖式仅暴露最新 1 条、两阶段摘要 + `gm_recent`/`gm_get` 32 KiB 护栏、`local_memory` 分页与检索、`fact_submit` 通过自动标 `verified` / `wrong` 自动记入提交者私有笔记。
- [x] **1B. Node App 工具面、权限与兼容接入**
  - 更新 `packages/hana-math/research-bindings.mjs`、`packages/hana-math/runtime/research-runtime.mjs`、`packages/hana-math/project-core-access.mjs`、`packages/hana-math/project-main-session.mjs`、`packages/hana-math/project-service.mjs`、`packages/hana-math/research-service.mjs`、`packages/hana-math/research-tools.mjs`；
  - 注册只读 `gm_recent`/`gm_get`、`math_local_memory` 分页与搜索，保留老 7 工具会话恢复兼容并自动升级。
- [x] **1C. 契约、角色卡与 Skill 同步**
  - 更新 `packages/hana-math/contract-adaptation.mjs`、Main/Worker 角色卡、`query-memory` Skill 与对应哈希钉住，并同步 [路线图](roadmap.md)。
- [x] **1D. 回归与端到端验证**
  - 新增 `engine/tests/test_memory_phase1.py`（Python Core 191 项通过）与 `tests/memory-phase1.test.mjs`（含 Node → 真实 Python Core 端到端用例，核心套件 619 项 + 21 项管理读权限测试通过，`node scripts/check-docs.mjs` 通过）。

---

## Phase 2：`subgoal` 宿主 + 图式按图索骥（已完成）

- [x] **2A. Python Core `subgoal` 存储与状态机**（已提交 `905fba2`）
  - 新增 `engine/src/hana_math_engine/subgoal.py` 并接入 `engine/src/hana_math_engine/research.py`（不改 vendored `danus`），以 `shared/subgoals.json` 持久化，严格扁平（拒绝 `parentSubgoalId`），缺失文件时老项目视为空集合且不被 `fact_revoke` 建文件；
  - 实现仅 Main 允许的写操作（`subgoal_create` / `subgoal_update` / `subgoal_solve` / `subgoal_abandon` / `subgoal_reopen`）及 Main + Worker 只读操作（`subgoal_list` / `subgoal_get`，Verifier 严格 `forbidden`），校验前驱存在、无环、已验非撤回 `fact_id`、32 KiB 响应护栏与单文件原子落盘，同时为 Phase 3 预留 `delegated` 状态语义；
  - 接入 `fact_revoke`：直接撤回或级联撤回命中任一 `solved` `subgoal` 的 `solvedFactIds` 时，后端机械将其重开为 `active` 并返回 `reopenedSubgoals`；新增 `engine/tests/test_subgoal_phase2a.py`（Python Core 全套 199 项通过）。
- [x] **2B. Worker 可选挂载与后端自动盖章**（已提交 `905fba2`）
  - 扩展 `math_assign`（`packages/hana-math/research-tools.mjs`、`packages/hana-math/project-service.mjs`、`packages/hana-math/context-service.mjs`）支持可选 `subgoalId: string | null`（经 `subgoal_get` 校验目标为 `active` `subgoal` 或 `null`，支持多 Worker 绑定同一 `subgoalId`），写入逻辑 Worker 分配元数据与 `project-workspace.json`，并经 `packages/hana-math/worker-context.mjs` 的 `math_worker_context({ section: "assignment" })` 暴露给对应 Worker；
  - 在 `packages/hana-math/research-bindings.mjs` 与 `packages/hana-math/research-service.mjs` 中透传 `subgoalId` 并支持运行期动态改派同步：Worker 调用 `gm_add` 时，若当前绑定了 `subgoalId` 且调用方未显式覆写或以 `null` 显式声明全局发现，由后端自动盖章 `links.subgoal = currentSubgoalId`；无挂载 Worker 与老项目保持兼容；
  - 保持 Verifier 严格隔离（不注册 `subgoal`/上下文工具、绑定与恢复校验拒绝 Verifier 携带 `subgoalId`）；新增 `tests/subgoal-phase2b.test.mjs`（含 Node → 真实 Python Core 端到端验证）。
- [x] **2C. 折叠语义与图式只读导航（Python Core）**（已提交 `905fba2`）
  - 在 `engine/src/hana_math_engine/memory.py` 与 `engine/src/hana_math_engine/research.py` 接入 `closed_subgoals` 折叠语义：`gm_search` / `gm_recent` 默认折叠已 `solved` / `abandoned` `subgoal` 下挂载的局部过程记忆（传 `include_folded: true` 可显式展开，`subgoal` 被 `fact_revoke` 或 `subgoal_reopen` 重开后立即动态展开）；
  - 新增 `engine/src/hana_math_engine/graph_nav.py` 并接入 `engine/src/hana_math_engine/research.py`（Main + Worker 只读，Verifier 严格 `forbidden`，支持 POSIX 与 Windows `inventory` 对等读）：
    - `fact_graph_map`（紧凑扁平 DAG：实线已验 Fact 摘要 + 虚线 `active` Subgoal 含活跃记忆计数 + 1 行 `abandoned` 墓碑摘要 + Phase 3 `delegated` 预留，不含 proof/evidence 正文，32 KiB 护栏优先保留前驱锚定与前沿深度 Fact）；
    - `graph_neighbors({ anchorId, depth?: 1|2, include_folded?, include_verified? })`（锚点支持 `subgoalId` 或 `fact_id`，沿 Fact 前驱、Subgoal 依赖与 `gm` `links` 展开 1~2 跳活跃摘要，已 `solved` 前驱 Subgoal 桥接至其已验 `solvedFactIds` 而不泄露折叠过程噪音，绝不返回 `verification` 或 `evidence` 正文，32 KiB 护栏）；
  - 新增 `engine/tests/test_graph_nav_phase2c.py` 验证通过。
- [x] **2D. Node App 工具面、权限、会话兼容与契约适配**（已提交 `9790ad1`）
  - 注册 Main 专用扁平子目标管理工具 `math_subgoal`（7 个 `oneOf` 动作，拒绝 `parentSubgoalId`），以及 Main + Worker 共享只读的 `fact_graph_map` 与 `graph_neighbors`（标记 `sessionPermission: { readOnly: true }`，Verifier 严格隔离不注册）；`gm_search`/`gm_recent` 暴露 `include_folded` 参数；
  - 打通 `packages/hana-math/research-bindings.mjs`、`packages/hana-math/runtime/research-runtime.mjs`、`packages/hana-math/project-core-access.mjs`、`packages/hana-math/project-service.mjs`、`packages/hana-math/research-service.mjs`（含 macOS 托管读 `workerObservationMatches` DTO 校验）、`packages/hana-math/research-tools.mjs` 与 `packages/hana-math/project-main-session.mjs`（保留 Phase 1 前 7 工具与 Phase 1 9 工具两档老项目会话恢复兼容，并在 `ensureProjectMainGoalTools` 自动升级至 Phase 2 12 工具集）；
  - 更新 `packages/hana-math/contract-adaptation.mjs`、`packages/hana-math/upstream-kickoff.mjs`、Main/Worker 角色卡（`packages/hana-math/roles/main/card.json`、`packages/hana-math/roles/worker/card.json`）、`packages/hana-math/roles/worker/skills/query-memory/SKILL.md`（“先看 `fact_graph_map` → 再扩 `graph_neighbors` → 按需 `fact_get`/`gm_get`”）、`packages/hana-math/prompt-sources.json` 与 `packages/hana-math/worker-skill-pins.mjs` 哈希钉住；
  - 新增 `tests/subgoal-phase2d.test.mjs`（含完整 Project Main + Worker + Verifier → 真实 Python Core 端到端验证）并同步 11 个测试夹具，Node 17 文件核心套件 689/689、`tests/research-service.test.mjs` 399/399、Python Core 204/204（7 skipped）全部通过。
- [x] **2E. 研究看板同步更新**（已提交 `0174422`）
  - **实时刷新版本指纹**：扩展 `engine/src/hana_math_engine/dashboard_memory.py` 的 `inventory_revision`，将 `global_memory/_status.jsonl` 与 `subgoals.json` 纳入内容摘要，确保状态变更和 `subgoal` 变更实时触发看板轮询与终端快照版本刷新；
  - **Fact Graph 扁平 DAG 叠加**：扩展 `engine/src/hana_math_engine/dashboard_factgraph.py`、`engine/src/hana_math_engine/research.py`、`packages/hana-math/project-core-access.mjs`、`packages/hana-math/workspace-snapshot-archive.mjs`、`packages/hana-math/project-service.mjs` 与前端 `packages/hana-math/ui/dashboard/app.js` / `style.css` / HTML 入口，叠加虚线 `active` Subgoal 节点、前驱依赖边、可切换显示的 `solved` 结项边 / `abandoned` 墓碑及右侧详情与双向跳转，支持大图分页模式首帧透传，保持无 `subgoals.json` 老项目与 `.hanamathgraph` 离线快照（`packages/hana-math/ui/dashboard/snapshot.mjs`、`packages/hana-math/project-graph-renderer.mjs`、`packages/hana-math/graph/snapshot.js`）向下兼容；
  - **Overview 与工作区监控**：保留全量 11 频道与 `Verifier verdicts` 审计统计，有 `subgoals.json` 时新增 `Subgoals` 状态计数卡片并在工作区监控/实时看板中实时展示各 Worker 当前挂载的 `subgoalId`（可一键跳转对应 Subgoal 节点）；
  - **Global Memory 列表**：合并 `_status.jsonl` 显示最新 `status`（含绿色 `verified` 徽标）与 `fact_id`，展示 `links.subgoal` 标签并提供按 `subgoal` 筛选胶囊，同时保留全量历史审计记录；
  - 新增 `engine/tests/test_dashboard_phase2e.py` 与 `tests/dashboard-phase2e.test.mjs`（含真实 Python Core 端到端、终端归档校验与 `app.js` UI 验证），Python Core 205/205（7 skipped）、Node 30 文件看板/Phase 1–2 套件 275/275 及 `research-dashboard-*` 25/25 全部通过。
- [x] **2F. 测试、文档与宿主验收**
  - 在 `engine/tests/test_dashboard_phase2e.py` 补齐空 Fact 图叠加、600 节点大图分页首帧截断与 Windows `inventory` 只读对等读用例，核验打包脚本（`scripts/build-cp2a.mjs`、`scripts/build-win-x64.py`、`scripts/check-package.py`）自动纳入新增 Python 模块；
  - 全套软件回归通过：Python Core 207/207（7 skipped）、`tests/test_build_win_x64.py` 6/6（1 skipped）、Node 28 文件核心/Phase 1–2/运行时/打包套件 1010/1010、Node 30 文件看板/归档/监控/图谱套件 275/275、`tests/research-service.test.mjs` 399/399、`tests/research-dashboard-*` 25/25；
  - 更新 [路线图](roadmap.md) Phase 2 完成状态，`node scripts/check-docs.mjs` 通过（11 files ok）；执行官方隔离 Hana Host `--smoke`（Hana Server `1.6.25-beta-darwin-arm64` + Electron `45.2.1`）：`validate-app.mjs --dir packages/hana-math --smoke --json` 0 errors，后端 `loaded`，全部 4 个 UI 页面（`/dashboard/workspace.html`、`/dashboard/index.html`、`/dashboard/live.html`、`/panel.html`）`200` 渲染且 `sdkHandshake: passed`。

---

## Phase 3：`subgoal` 下钻子项目与封装合并（待 Phase 2 完成后展开）

- [ ] 参照 [`subgoal` 下钻子项目设计](design/subgoal-drilldown-subprojects.md) 细化子步清单（`delegated(childProjectId)`、只读前驱挂载、子项目机械校验封装合并回父项目、深度/并发/预算护栏，以及研究看板中 `delegated` 节点的子项目关联视图）。
