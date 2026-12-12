# Subgoal 动态演进与闭环治理设计方案

> 目标：把 `math_subgoal` 从“开局建 3 个巨型桶后一直挂着不动”的静态装饰，升级为**开局分层拆解、节拍实时驱动、换路可逆折叠、Main/Worker 双向可见**的证明导航骨架。

---

## 1. 问题诊断（真实运行暴露的痛点）

结合真实项目运行表现与当前实现审查，Subgoal 未能发挥应有作用的核心原因不是状态机缺失，而是**缺少粒度约束与节拍反馈闭环**：

1. **开局巨型桶（Mega-Subgoal）缺少中间过渡**
   - `packages/hana-math/roles/main/card.json` 与 `packages/hana-math/research-tools.mjs` 未约定 Subgoal 的推荐粒度。
   - 面对 3 个 Worker 时，Main 习惯把整道大题硬切成 3 个“几乎等于全题”的粗粒度大桶；这类大桶在全题收尾前无法 `solve`，导致中间记忆无法折叠、Fact Graph 缺乏阶梯层次。
2. **Beat 节拍对 Subgoal 状态“失明”，初始节点挂着不动**
   - `packages/hana-math/main-control-service.mjs` 的节拍提示仅有一句静态文案 `Inspect facts, subgoals, global memory, and workers`，不展示当前 active Subgoal 绑定的 Worker、自上次 Subgoal 更新以来新落地的已验证 Fact 数、或长期 `0 solved` 的停滞告警。
   - Main 切换研究思路后极易把早期 Subgoal 忘在原地一直挂着。
3. **对 `abandon` 的心智误区导致“方向不顺时不敢换路”**
   - 现有契约只写 `abandon dead routes`，让 Main 误以为必须“数学上彻底证伪”才能 `abandon`。
   - 实际上，真实研究里 90% 的变更是**“发现当前方向技术阻力太大、旁路更优”**。不果断 `abandon` 会让旧路线试错记忆持续污染新路线上下文；而 `abandon` 本身可通过 `reopen` 零损恢复。
4. **`setupKickoff` 与 `math_assign` 缺少结构性牵引**
   - `packages/hana-math/project-service.mjs` 的 `setupKickoff` 未提及 `math_subgoal`，Main 开局容易跳过建 DAG 直接派工。
   - `math_assign` 省略 `subgoalId` 时静默通过且零提示，漏绑会导致 `gm_add` 无法自动打 `links.subgoal`、结项无法折叠、会话标题缺 `sg-*` 锚点。
5. **Worker 侧对 Subgoal 半盲**
   - `packages/hana-math/research-service.mjs` 的 Worker 轮次开场白未显式亮明绑定的 `subgoalId`。
   - `packages/hana-math/research-bindings.mjs` 中 Worker 工具集不含只读 `math_subgoal_read`，Worker 无法直接查看当前子目标的精确接口与上下游依赖。

---

## 2. 设计原则

- **不扩张状态机**：继续沿用 `active` / `solved` / `abandoned` / `delegated` + `reopen`，不引入 `paused` / `parked` 等额外状态增加认知与 UI 复杂度。
- **零工具报错**：`math_assign` 的 `subgoalId` 保持可选、绝不新增硬拒绝；通过非阻断 `advisory` 与 Beat 态势条做正向牵引。
- **零额外模型成本**：Beat 态势条完全由后端从本地 `shared/subgoals.json` 与内存 Worker/Fact 状态直接拼接，耗时 `< 1ms`，不触发 Python 子进程与额外 LLM 调用。
- **严守契约预算**：角色卡文案增量控制在几十字节内，满足 `tests/contract-budget-and-hygiene.test.mjs` 的字节上限，同步更新 `packages/hana-math/profile-service.mjs` 内置哈希。
- **保持 Fact Graph 纯粹性**：canonical verified Fact 仍只由 Verifier 写入，不混入非规范状态。

---

## 3. Subgoal 演进与记忆语义规范

基于 `engine/src/hana_math_engine/subgoal.py` 与 `engine/src/hana_math_engine/memory.py` 既有机制，统一定义四种典型演进场景的标准动作及对记忆/图谱的影响：

| 真实研究场景 | Main 标准动作 | 原挂在 `sg-*` 上的记忆 | 已入图 Verified Facts | 是否可逆 |
| --- | --- | --- | --- | --- |
| **A. 里程碑已完成** | `math_subgoal({action:"solve", subgoalId, factIds})` | 过程记忆自动折叠（`master_guidance` 除外），省上下文 | `solvedFactIds` 与节点建立正式 DAG 边 | `reopen` / `fact_revoke` 自动展开 |
| **B. 方向没问题，但初始目标过大** | 新建前置小里程碑 `sg-new1..k`，再对原节点 `update({dependsOnSubgoalIds:[...]})` 保留为下游汇聚节点 | 原节点 `subgoalId` 与 `active` 状态不变，旧记忆完整保留在汇聚层 | 不受影响，可按需补入 `dependsOnFactIds` | 随时 `update` |
| **C. 方向不顺 / 换更优路线**（最常见） | `math_subgoal({action:"abandon", subgoalId, reason:"阻力/切换原因与替代路线"})` + 新建替代里程碑 + 重派 Worker | 旧路线试错记忆**自动折叠**，不污染新路线；`fact_graph_map` 留 1 行墓碑防重踩 | 期间已证出的有效引理**全部保留**，新路线直接复用 | 随时 `reopen` 零损恢复节点与全部记忆 |
| **D. 路线或前提被证伪** | 如有错误引理先 `fact_revoke`；再 `abandon(reason)` 写清反例/障碍；全局级障碍补发 `gm_add({kind:"master_guidance"})` 或 `links:{subgoal:null}` | 同 C，过程记忆自动折叠；核心教训由 `abandonedReason` 墓碑与全局条目持久保留 | 错误引理及其下游被级联撤销；仍成立的基础引理保留 | `abandon` 可 `reopen`；`fact_revoke` 不可逆 |

### 粒度标准（防开局巨型桶）

- **单个 Subgoal = 一个可验证的中间里程碑**：约 **1–4 条已验证 Fact**、**1–2 轮 Worker** 可收口。
- **开局即建分层平铺 DAG**：先建近端前沿引理（当前派给 Worker），再建中段汇聚节点与最终组装节点，通过 `dependsOnSubgoalIds` 串成过渡阶梯；禁止把“解决整道大题的一半”塞进单个 Subgoal。
- **原地 `update` 纪律**：仅用于细化范围、收窄表述、补充 `dependsOnFactIds`/`dependsOnSubgoalIds`；不要把 `sg-01` 原地改写成风马牛不相及的新命题（避免旧记忆串台，换命题应 `abandon` 旧的 + `create` 新的）。

---

## 4. 模块改造详细设计

### 模块 A：开局引导里程碑拆解（`setupKickoff`）

- **落点**：`packages/hana-math/project-service.mjs`（`setupKickoff`）
- **改动**：将开局提示明确为有序四步，不增加冗长说明：
  1. 读 `./PROBLEM.md`、`./OPERATOR.md`、`./PATHS.json`；
  2. 先用 `math_subgoal` 拆出里程碑粒度的分层平铺 DAG（1–4 条 Fact / 节点，用 `dependsOnSubgoalIds` 连出中间过渡）；
  3. 用 `math_assign({workerId, task, subgoalId, displayTitle})` 绑定子目标并启动 Worker；
  4. 调用 `math_goal_main` 完成 `acknowledge`。

### 模块 B：Beat 实时 Subgoal 健康诊断条（核心驱动力）

- **落点**：
  - `packages/hana-math/project-service.mjs`：新增 `getSubgoalSummary(projectId)` 回调并注入 `createMainControlService`（与现有 `getSubprojectSummary` 并列）。
  - `packages/hana-math/main-control-service.mjs`：`prompt(p, sending)` 在 Review Beat（`points` 非空）时调用 `getSubgoalSummary(p.meta.projectId)` 并附在提示末尾。
- **纯本地 0 成本数据采集**：
  - 直接同步/轻异步读取内存中已加载的 `workersOf(p.meta)`（含 `worker.assignment.subgoalId`、`worker.status.verifiedFactIds`、`worker.status.state`）以及本地 `context/projects/<projectId>/shared/subgoals.json`（使用极轻量 `fs.readFileSync` + `mtimeMs` 缓存，不走 Python Core）。
  - 读取 `context/projects/<projectId>/shared/fact_graph/facts/` 的文件数（或基于已有 `worker.status.verifiedFactIds` 汇总），统计每个 `active` Subgoal 下自 `sg.updatedAt` 以来由其绑定 Worker 新落地的已验证 Fact 数。
- **输出格式（1–2 行紧凑态势，按实际异常动态触发）**：
  - **情况 1：尚未建任何 Subgoal**
    `Subgoals: 0 active — create milestone-sized flat subgoals (1-4 facts each, layered via dependsOnSubgoalIds) and bind workers via math_assign(subgoalId).`
  - **情况 2：存在 active Subgoal，且触发任一演进信号**
    - 信号集合：
      1. 某 active Subgoal 绑定 Worker 新产出了已验证 Fact（`+N verified`）尚未 `solve`/`update`；
      2. 项目总已验证 Fact ≥ 3 但 `solved === 0`（大桶迟迟未收口）；
      3. 存在 Worker 仍绑定在已关闭（`solved` / `abandoned`）的 Subgoal 上（残留绑定告警）；
      4. 存在已派工但未绑定 `subgoalId` 的 Worker（`Unbound workers: ...`）；
      5. 存在无人负责的 active Subgoal（`idle`）。
    - 输出示例：
      `Subgoals: 3 active (sg-01[worker-1, +2 verified], sg-02[worker-2], sg-03[idle]), 0 solved | Unbound: worker-3 | Stale bindings: worker-4->abandoned:sg-00.`
      `Subgoal action: solve completed milestones (auto-folds memory), split oversized subgoals into intermediate milestones (keep original as downstream via dependsOnSubgoalIds), wire dependsOnFactIds, or abandon unpromising/superseded routes (reversible via reopen).`
  - **情况 3：健康运行中（无积压、无残留绑定）**
    - 仅输出 1 行简洁概览，不制造噪声：
      `Subgoals: 2 active (sg-04[worker-1], sg-05[worker-2]), 3 solved, 1 abandoned.`

### 模块 C：`math_assign` 非阻断引导回执

- **落点**：`packages/hana-math/project-service.mjs`（`assign`）
- **改动**：
  - 当传入 `subgoalId`：校验 `subgoal_get` 后，将 `subgoalTitle: subgoalReply.subgoal.title` 一并放入 `assign` 返回对象，便于 Main 立即核对绑定正确性。
  - 当省略 `subgoalId`（或显式 `null` 以外的省略）：不拒绝、不报错；若项目存在 active Subgoal，则在返回体附带极短 `advisory` 字段（列出最多 6 个 active `subgoalId`），若项目尚无 Subgoal 则提醒先建里程碑再绑定。
  - 若调用方显式传 `subgoalId: null`（明确声明解绑/无子目标任务），不输出多余 `advisory`。

### 模块 D：Worker 侧 Subgoal 双向闭环

- **落点**：
  - `packages/hana-math/research-service.mjs`：Worker 轮次开场白第一行在存在 `r.meta.subgoalId` 时注入 `subgoal: ${r.meta.subgoalId}`（例如 `Project <id> | worker-1 | subgoal: sg-02 | round 1/...`）。
  - `packages/hana-math/research-bindings.mjs`：将只读工具 `math_subgoal_read` 加入 `RESEARCH_ROLE_TOOLS.worker`；并在 `research-service.mjs` 的工具分发中路由 Worker 的 `math_subgoal_read` 到 `subgoal_list` / `subgoal_get`（复用 Explorer 同等只读权限与 32 KiB 响应限制，零写权限）。
  - `packages/hana-math/roles/worker/card.json`：在 `Loop` 中用半句提示 Worker：绑定 `subgoalId` 时可用 `math_subgoal_read({action:"get", subgoalId})` / `graph_neighbors({anchorId:"sg-..."})` 对齐精确接口；若发现目标过大或路线受阻，在 `gm_add` 建议 Main 拆分或换路。

### 模块 E：角色契约与工具描述精准对齐

- **落点**：
  - `packages/hana-math/roles/main/card.json`：
    - `Subgoals & Workers` 明确里程碑粒度（1–4 条 Fact、分层平铺 DAG）、拆分手法（建前置小目标 + `update` 原节点为下游汇聚点）、以及 `abandon` 语义（包含方向不顺/被更优路线替代，自动折叠噪声且 `reopen` 可逆，须在 `reason` 写明阻力或反例）。
    - `Goal Cadence` 明确每次 Beat 根据 Subgoal 态势及时 `solve` / 拆分 / `abandon` / 补依赖边。
  - `packages/hana-math/research-tools.mjs`：`math_subgoal` 工具描述同步补齐 `abandon` 可逆与里程碑粒度短语（保持英文精简，严守 `contract-budget-and-hygiene.test.mjs` 描述预算）。
  - `packages/hana-math/profile-service.mjs`：同步 `main` 与 `worker` 角色卡更新后的 `KNOWN_BUILTIN_PROMPT_SHAS`，确保老工作区自动平滑升级内置提示词。

### 可选 Phase 2（看板联动增强，按需实施）

- 在 `engine/src/hana_math_engine/dashboard_factgraph.py` 与看板前端为每个 Subgoal 节点补充展示 `assignedWorkers` 与关联 `gm` 记忆条数，让运行中尚未 `solve` 的 Subgoal 在界面上也能清晰呈现“谁在攻、积累了多少过程进展”。

---

## 5. 不变量与兼容性核查

1. **零新增工具拒绝**：所有现有不传 `subgoalId` 的 `math_assign` 测试与真实调用继续 100% 通过。
2. **只读隔离**：Worker 仅新增 `math_subgoal_read`（`list` / `get`），任何写动作（`create`/`update`/`solve`/`abandon`/`delegate`）仍严格限定为 Bound Main。
3. **预算门禁**：更新后 `main` ≤ 2400B、`worker` ≤ 2400B、全部 9 角色合计 ≤ 17.5KB、工具描述满足现有长度与纯英文门禁。
4. **性能零退化**：`getSubgoalSummary` 仅在 Review Beat 触发，纯本地读取与内存聚合，不阻塞事件循环，不启动 Python Core。

---

## 6. 实施与验收计划

1. **实现代码改动**：按模块 A → B → C → D → E 顺序修改，并同步 `profile-service.mjs` 提示词哈希。
2. **补充针对性自动化测试**：
   - `tests/main-control-service.test.mjs` / 新增用例：验证 Beat 提示在「0 subgoals」「新验证 Fact 待 `solve`」「Worker 绑定在已 `abandoned` subgoal」「存在 `unbound` worker」「健康态」五种场景下均输出准确诊断条；
   - `tests/project-service.test.mjs`（或专项测试）：验证 `math_assign` 传 `subgoalId` 返回 `subgoalTitle`、省略时返回非阻断 `advisory`、显式 `null` 无多余 `advisory`；
   - `tests/research-service.test.mjs` / 工具测试：验证 Worker 开场白包含 `subgoal: sg-*` 且可调用只读 `math_subgoal_read`、不能调用写操作 `math_subgoal`；
   - 运行 `tests/contract-budget-and-hygiene.test.mjs`、`tests/build-package.test.mjs`、`node scripts/check-docs.mjs`。
3. **打包与隔离宿主验收**：升版 `v1.0.10`，走 `build-cp2a.mjs` → `pack_app.mjs` → `check-package.py` → `validate_app.mjs --smoke --json`，确认全绿后交付。
