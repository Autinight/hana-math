# 上下文管理与图式记忆读取（工程方案与设计备忘）

> 状态：Phase 1–3 已全部实施并通过回归测试（逐项记录已归档至[三期归档清单](../archive/implementation-checklist-phase1-3.md)）

## 1. 现状与痛点速记

- **Verifier / Explorer**：已彻底隔离全局记忆，不受记忆膨胀影响（Verifier 仅看候选正文 + 声明前驱；Explorer 无业务工具且关闭宿主记忆，完全依赖 Main 传入上下文）。
- **真正受记忆膨胀拖垮注意力的是 Worker 与 Main**，现有 4 个核心痛点：
  1. **`gm_search` 无中间态、一次吐全文，且容易撞 32 KiB 静默截断**：默认扫全 11 个频道 × 10 条完整 JSON（含完整 `claim`/`evidence`/`verification_report`），排在后面的 `dead_end`/`obstacle`/`verification`/`elaboration` 极易被宿主 32 KiB 截断直接切丢。
  2. **按 `kinds` + 英文 BM25 盲捞，无法表达读取目的**：`kinds` 是文体分类，不是研究拓扑；[bm25.py](../../engine/src/hana_math_engine/core/bm25.py) 早期仅按 `[A-Za-z0-9_]+` 分词且把 JSON 键名混入打分，对中文和 LaTeX 数学符号信噪比差。
  3. **缺少增量浏览与生命周期折叠**：没有 `gm_recent`（Main 每 30 分钟巡检被迫拿 BM25 猜词或直读几百 KB 的 `.jsonl`）；`fact_submit` 通过后未自动调用 `_status.jsonl` 将来源条目打标 `verified`，历史草稿与旧版 `elaboration`/`master_guidance` 永久留在检索池抢占注意力。
  4. **`math_local_memory(read)` 全量倾倒**：Worker 私有笔记无分页/检索（Core 已有 `LocalMemory.search` 但未暴露），跨轮次累积后必然膨胀并撞 32 KiB 截断。

---

## 2. 工程设计原则：只做代码可机械判定的边界

不要求代码（或模型自觉）去主观区分某条 `dead_end` 是“局部”还是“全局”，所有隔离与折叠全部落在**明确的权限、绑定关系和状态机**上：

### 规则 1：频道机械分层（审计、覆盖式总控、共享记忆解耦）

- **`verification` 彻底移出模型全局记忆**：
  - 磁盘照旧保留审稿审计日志给研究看板统计 `correct / wrong` 和人类排障；
  - `gm_search` / 全局列表与图导航**永远不包含 `verification`**；
  - `fact_submit` 被判 `wrong` 时，除同轮直接回传 `feedback` 外，后端**自动把本次 `wrong` 反馈记入该提交 Worker 自己的私有 `local_memory`**（跨轮次仅本人可见；若确实暴露全项目级真坑，由该 Worker 消化后主动写一条精简 `dead_end`/`obstacle`/`counterexample`）。
- **`plan` 频道已全栈彻底移除（Clean-Slate 收口至 `subgoal` + `direction`）**：
  - 工具 Schema、App 服务、Python Core 与研究看板统一精简为 **9 个正交活跃模型频道**（`conclusion` / `example` / `counterexample` / `proof_attempt` / `dead_end` / `direction` / `obstacle` / `master_guidance` / `elaboration`）+ 1 个只读审计频道（`verification`）；
  - 路线/拆解建议由 `direction` 承载，正式子目标与过程折叠唯一由 `math_subgoal`（`shared/subgoals.json`）承载。
- **`master_guidance` 与 `elaboration` 移出历史检索池**：
  - 两类均属 Main 的覆盖式文档，常规只暴露**最新 1 条**（历史版本留盘审计，不混进全局搜索池）。

### 规则 2：强制两阶段读取（先轻量目录，后按 ID 取全文）+ 本地笔记收口

- **目录/检索层永远只回摘要，绝不吐 `evidence` 正文**：
  - `gm_search`（跨区模糊检索，修掉 JSON 键名污染并支持中文/数学标识）与新增 `gm_recent({ limit, kinds?, author?, subgoal?, before_id? })`（给 Main 巡检看增量）均只返回短字段：
    `{ id, kind, author, timestamp_utc, status, fact_id, links, claim_preview }`（`claim_preview` 硬截断，不含 `evidence`）。
  - 新增 `gm_get({ id })`：按 16 位 `id` 单独拉单条全文，严格走 32 KiB 护栏。
- **`math_local_memory` 机械收口**：
  - `read` 默认只返最近 N 条（支持 `limit` / `offset`），并暴露 Core 已实现的 `search(query)`。

### 规则 3：`subgoal` 作为局部攻关宿主 + 自动挂图与自动折叠（7 条已定边界）

解决的核心问题是：绝大多数 `dead_end`、`obstacle`、`conclusion`、`direction`、`proof_attempt` 既不属于整个大 Goal，也不属于单个已验 Fact，而是**挂在一个尚未解决的局部目标（`subgoal`）上**。

7 条已拍板的工程边界：

1. **生命周期（3+1 状态机，仅 Main 有权变更）**：
   - `active`（攻关中）→ `solved(factIds)`（结项并自动折叠局部过程记忆）| `abandoned(reason)`（自动折叠为 1 行墓碑摘要）| `delegated(childProjectId)`（Phase 3 下钻为子项目，父项目 Worker 不再重复接）。
   - 若 `solved` 绑定的任一 `fact_id` 后续被 `fact_revoke` 撤回，后端机械自动把该 `subgoal` 重开回 `active`，绝不假装仍已解决。
2. **不把 `subgoal` 原地变成 `fact`，而是“绑定已验 Fact 结项（Link & Close）”**：
   - 不破坏“只有 Verifier 通过 `fact_submit` 才能签发 `fact_id`”的底线；支持多对一（多个 `fact_id` 共同闭环一个 `subgoal`）。
3. **底层分存储，读取与看板投影成同一张扁平 DAG 图**：
   - `fact_graph/` 保持不可变、内容寻址、纯 Verifier 签发（Verifier 永远只看纯 Fact 层，看不到 `subgoal`）；
   - `subgoals` 独立存储（如 `shared/subgoals.json`），在 `fact_graph_map` / `graph_neighbors` 与研究看板中叠成一张纯扁平 DAG（实线 = Fact，虚线 = `active` Subgoal，依赖边 = `predecessors` / `dependsOnFactIds` / `dependsOnSubgoalIds`，结项边 = `solvedFactIds`）。
4. **Worker 不强制必须挂载 `subgoal`（可选 `subgoalId: string | null`）**：
   - 初期调研、造玩具例子、全局巡查反例以及所有老项目可不挂；
   - 一旦 Main 通过 `math_assign` 为 Worker 绑定 `subgoalId`，该 Worker 调用 `gm_add` 时后端默认自动盖章 `links.subgoal = currentSubgoalId`（零模型自觉成本）；
   - **三层强校验 `links.subgoal`**：`research-tools.mjs`、`stampWorkerGmAddArgs()` 与 Python Core `research.py` 均强制 `links.subgoal` 只能为合法 `sg-*` 编号或 `null`（严禁自由文本污染折叠匹配）。
5. **禁止 `subgoal` 父子嵌套（项目内严格扁平，仅支持前驱依赖边）**：
   - 项目内所有 `subgoal` 严格平级，不设 `parentSubgoalId`，彻底消除与“下钻子项目”的概念重叠、状态同步冲突和套娃问题；
   - 表达“先证 A1、A2 再推 A”时，直接用与 Fact Graph 完全同构的前驱依赖边 `dependsOnSubgoalIds`（校验无环），不做包含式嵌套；
   - 若某颗 `subgoal` 确实需要包含式展开成独立多层体系，**唯一机制**是第 7 条——直接下钻为独立子项目（子项目内再平铺其自身的扁平 `subgoal`）。
6. **支持多 Worker 协同负责同一个 `subgoal`（多对一）**：
   - 绑定关系存在每个 Worker 的分配信息里，天然支持换人接力或多 Worker 并行夹击同一 `subgoal`：各自保留独立 `TASK.md` 与私有 `local_memory`，共享该 `subgoal` 局部记忆池且不打扰其他支线 Worker。
7. **Main 可将重量级 `subgoal` 下钻为独立 Hana Math 子项目**：
   - 与[`subgoal` 下钻子项目设计](./subgoal-drilldown-subprojects.md)合二为一：轻量引理留主项目作普通 `active` `subgoal`；重量级独立引理下钻后置 `delegated(childProjectId)`，子项目封装合并主 Fact 回父项目后（机械校验、不重复审稿），机械流转为 `solved(factIds)` 并自动折叠（沿用深度/并发/预算护栏）。
   - 单条 `fact_submit` 带 `source_id` 通过时，同步自动调用 `_status.jsonl` 将该 `source_id` 标记为 `verified` 并默认折叠。

### 规则 4：图式导航（按图索骥的两个只读工具）

照研究看板的图心智，给模型提供“先看地图、再扩邻域、再取全文”的阅读流：

1. **全图骨架：`fact_graph_map`（小地图）**
   - 输出紧凑拓扑（不带 proof/evidence 正文）：
     - **实线节点**：已验 Fact（`fact_id`, `predecessors`, 短 `statement_preview`）；
     - **虚线节点**：`active` 状态的 `subgoal`（`subgoalId`, `title`, `dependsOnFactIds`, 挂载活跃记忆数）；
     - **墓碑摘要**：`abandoned` 状态的 `subgoal`（`subgoalId`, `title`, 1 句话 `abandonedReason`）。
2. **局部邻域展开：`graph_neighbors({ anchorId, depth: 1..2 })`**
   - 锚点可以是 `subgoalId` 或 `fact_id`；
   - 沿 Fact 依赖边和 `links`（`subgoal` / `fact_ids` / `source_id`）展开 1~2 跳，只返回**活跃节点摘要**；
   - Worker 进场默认从自己的 `subgoalId` 出发按图索骥，看不到其他无关 `subgoal` 的过程噪音；看中具体哪 1~3 条后再调 `fact_get` / `gm_get` 拉全文。

---

## 3. 分阶段实施建议

- **Phase 1（底仓止血，改动最小、收益立竿见影）**：
  - `verification` 移出全局记忆 + `wrong` 自动记入提交者 `local_memory`；
  - `master_guidance` / `elaboration` 移出历史搜索池（仅读最新 1 条）；
  - `gm_search` 改为轻量摘要 + 新增 `gm_recent` / `gm_get` + 修复 BM25（去 JSON 键名、支持中文/符号）；
  - `math_local_memory` 改最近 N 条分页 + 接入 `search`；
  - `fact_submit` 接受时自动给 `source_id` 打标 `verified`。
- **Phase 2（`subgoal` 宿主 + 图式按图索骥）**：
  - 引入轻量 `subgoal` 表（Main 管理 `active / solved / abandoned`、`math_assign` 绑定 `subgoalId`、Worker `gm_add` 自动继承 `links.subgoal`）；
  - 实现 `fact_graph_map` 与 `graph_neighbors`，完成“虚线目标点亮/放弃即自动折叠”的完整闭环。
- **Phase 3（衔接子项目机制）**：
  - 详见[`subgoal` 下钻子项目设计](./subgoal-drilldown-subprojects.md)：重量级 `subgoal` 可由母 Main 自主下钻启动独立子项目，子项目通过机械校验封装合并主 Fact 回来后，父项目对应的 `subgoal` 机械流转为 `solved(factIds)` 并自动折叠。

