# `plan` 彻底移除与 `subgoal` 单一规划架构重构方案（Clean-Slate 版）

> 状态：已落地（Clean-Slate 完成全栈移除与三层强校验，验证记录见[施工清单](../plan-subgoal-unification-checklist.md)）

## 一、核心目标

彻底消除 `plan`（Danus 1.0 自由文本草稿）与 `subgoal`（Phase 2–3 结构化 DAG 实体）的双轨分裂，建立唯一、干净、强约束的规划与记忆架构：

- **战略层（Main 专属）**：`master_guidance` / `elaboration`（覆写式最新全局战略）+ `math_explore`（按需探索性侦察）。
- **规划与执行层（唯一真相源）**：`math_subgoal`（`shared/subgoals.json` 扁平 DAG、`active`/`solved`/`abandoned`/`delegated` 4 态机、Worker 绑定、自动折叠过程记忆、`fact_revoke` 自动重开、子项目下钻封装合并）。
- **共享发现层（9 个正交活跃频道）**：
  - 可验证类（4 个）：`conclusion`、`example`、`counterexample`、`proof_attempt`
  - 判断/协作类（3 个）：`direction`（Worker/Main 提出的路线与拆解建议）、`obstacle`、`dead_end`
  - 战略覆写类（2 个）：`master_guidance`、`elaboration`
  - *(另保留系统审计频道 `verification`，仅 Dashboard 可见，不进模型上下文)*
- **彻底下线 `plan`**：从工具 Schema、App 服务、Python Core 读写/看板、前端 UI、角色契约与 Worker Skill 中全栈移除 `plan`，磁盘上若偶有历史 `plan.jsonl` 直接忽略，不留任何兼容后门或空标签噪音。

---

## 二、分模块重构清单

### 1. 全栈彻底移除 `plan` 频道（App + Core + Dashboard）

- **[research-tools.mjs](../../packages/hana-math/research-tools.mjs)**
  - `KINDS` 直接精简为上述 9 个活跃频道（移除 `'plan'`），`gm_add` / `gm_search` / `gm_recent` / `math_reference_read` 全部统一使用同一份 9 频道清单。
  - **新增 `links.subgoal` 强校验**：在 `gm_add` 入参校验中，若显式传入 `links.subgoal` 且不为 `null`，必须匹配 `^sg-[a-z0-9][a-z0-9-]{0,60}$`，否则拒绝并提示只允许 `sg-*` 编号或 `null`。

- **[research-service.mjs](../../packages/hana-math/research-service.mjs)**
  - `SEARCH_KINDS` 精简为 9 个活跃频道（移除 `'plan'`）。
  - **加固 `stampWorkerGmAddArgs(args, subgoalId)`**：仅当 `links.subgoal === null` 或匹配合法 `SUBGOAL_ID`（`sg-*`）时保留；否则强制盖上 Worker 当前绑定的 `subgoalId`。

- **[project-service.mjs](../../packages/hana-math/project-service.mjs)**
  - `subproject_abort(outcome="reclaim")` 回收子项目写入母 `subgoal` 的交接摘要，从 `kind: 'plan'` 改为 `kind: 'direction'`（保留 `links: { subgoal: subgoal.subgoalId, childProjectId }`，继续随 `subgoal` 结项自动折叠）。

- **[memory.py](../../engine/src/hana_math_engine/memory.py)** & **[research.py](../../engine/src/hana_math_engine/research.py)**
  - `MODEL_GLOBAL_KINDS` 改为排除 `('verification', 'plan')`（保持 vendored [schema.py](../../engine/src/danus/core/schema.py) 原样不侵扰，在 `hana_math_engine` 边界彻底截断 `plan`）。
  - 在 `research.py` 的 `gm_add` 核心校验中同步强制校验：`links.subgoal` 若存在且不为 `None`，必须匹配合法 `sg-*`（前后端 + Core 三层机械兜底）。

- **[dashboard_memory.py](../../engine/src/hana_math_engine/dashboard_memory.py)** & **[live-protocol.mjs](../../packages/hana-math/ui/dashboard/live-protocol.mjs)**
  - `CHANNELS` 与 `liveChannels` 彻底移除 `'plan'`（从 11 频道精简为 10 频道：9 个模型活跃频道 + `verification`）。
  - Dashboard 概览计数、频道列表 `/api/channels`、快照发布均不再产生 `/api/channel/plan` 和 `plan 0` 标签。

---

### 2. 直接移除冗余 Skill，Worker 精简为 8 个正交 Skill

不再保留空壳 `propose-subgoal-decomposition-plans`，彻底做减法：

1. **删除目录与挂载引用**：
   - 删除已退役的 `propose-subgoal-decomposition-plans` Skill 目录（位于 Worker `skills/` 下）。
   - 从 [roles/worker/card.json](../../packages/hana-math/roles/worker/card.json) 的 `skills.bundles[0].skills` 中移除 `skills/propose-subgoal-decomposition-plans`（9 → 8 个 Skill）。
   - 从 [worker-skill-pins.mjs](../../packages/hana-math/worker-skill-pins.mjs) 中移除其 SHA-256 pin。
   - 更新 [reference-sources.json](../../packages/hana-math/reference-sources.json)（从 `roles.worker.skills`、mounted `files` 与 `workspaces.worker` 中移出该已退役 Skill，并更新 `WORKSPACE_REFERENCE_SHA256`；在 `unavailableCapabilities` 中记录 `propose-subgoal-decomposition-plans` 已由 `math_subgoal` + `direction` 取代）。
   - 同步更新 [tests/reference-pack.test.mjs](../../tests/reference-pack.test.mjs) 中的 Worker Skill 数量断言（`worker: 8`）与快照哈希断言。

2. **清理其余保留 Worker Skill 的旧概念与幽灵 `links` 字段**（并同步更新 [worker-skill-pins.mjs](../../packages/hana-math/worker-skill-pins.mjs)）：
   - **[direct-proving/SKILL.md](../../packages/hana-math/roles/worker/skills/direct-proving/SKILL.md)** & `agents/openai.yaml`：
     - 彻底改为围绕当前分配的 `subgoalId`（`sg-*`）或目标命题直接攻关；
     - 删除冲突的 `links.subgoal: "<自由文本>"`、`plan_id`、`branch_id` 及“追加 `plan` 更新状态”的旧指令；明确 `links.subgoal` 由系统自动盖章 `sg-*`。
   - **[identify-key-failures/SKILL.md](../../packages/hana-math/roles/worker/skills/identify-key-failures/SKILL.md)** & `agents/openai.yaml`：
     - 改为总结当前 `subgoal` / 路线的共性阻塞点，发 `gm_add(kind="dead_end")` 供 Main 决策（`abandon`/`delegate`/更新 `master_guidance`），删除 `failed_plan_ids`/`plan_failures` 与回跳 `$propose-subgoal-decomposition-plans` 的死循环。
   - **[query-memory/SKILL.md](../../packages/hana-math/roles/worker/skills/query-memory/SKILL.md)**：
     - 推荐频道移除 `plan`，突出 `fact_graph_map` → `graph_neighbors(anchorId)` → `gm_recent`/`gm_search`（`direction`/`dead_end`/`obstacle`/`conclusion`...）。
   - **[obtain-immediate-conclusions/SKILL.md](../../packages/hana-math/roles/worker/skills/obtain-immediate-conclusions/SKILL.md)**、**[construct-toy-examples/SKILL.md](../../packages/hana-math/roles/worker/skills/construct-toy-examples/SKILL.md)**、**[construct-counterexamples/SKILL.md](../../packages/hana-math/roles/worker/skills/construct-counterexamples/SKILL.md)**、**[search-math-results/SKILL.md](../../packages/hana-math/roles/worker/skills/search-math-results/SKILL.md)**：
     - 统一清理会被白名单裁剪的假 `links` 键（`subgoal_id`、`branch_id`、`supports_branch_ids` 等），明确所有数学内容写进 `claim`/`evidence` 正文，`links` 只放系统真正识别的关联键（`fact_ids`、`predecessors`、`source_id`，以及自动盖章的 `subgoal: sg-*`）。

---

### 3. 角色契约重构（Main & Worker）

通过 [contract-adaptation.mjs](../../packages/hana-math/contract-adaptation.mjs) 统一生成并更新 [roles/worker/card.json](../../packages/hana-math/roles/worker/card.json)、[roles/main/card.json](../../packages/hana-math/roles/main/card.json) 与 [prompt-sources.json](../../packages/hana-math/prompt-sources.json)：

- **Worker 契约**：
  - 彻底移除 `plan` 频道和 `$propose-subgoal-decomposition-plans` 提及；
  - 确立单一清晰的 Worker 推理闭环：读 `assignment`（含 `subgoalId`）+ `guidance` → `fact_graph_map` / `graph_neighbors` 定向 → 深度推演 1–2 小时 → 过程发现写入 `gm_add`（自动盖章 `sg-*`，结项自动折叠）→ 关键结论 `fact_submit` 过 Verifier → 发现更优路线或拆解建议时写 `gm_add(kind="direction")` 提给 Main，遇到共性阻塞写 `dead_end`/`obstacle`。
- **Main 契约**：
  - 强化 30 分钟控制节拍与 `math_subgoal` 的闭环联动：
    - 综合 `math_explore` 与 Worker 的 `direction`/`dead_end`/`obstacle`，将拍板的攻关拆解正式落盘为 `math_subgoal`（`create`/`update`），并通过 `math_assign(subgoalId)` 绑定 Worker；
    - 子目标攻克后第一时间 `solve(factIds)`、路线证伪后第一时间 `abandon(reason)` 以自动折叠试错记忆、保持全局上下文极致精炼；
    - 遇独立重型子理论时使用 `delegate` 下钻隔离攻关，以默认 `encapsulated` 模式封装合并回母图。

---

### 4. 文档与测试全量收口

1. **文档同步**：
   - 更新 [context-and-memory-management.md](context-and-memory-management.md)（9 个活跃频道 + `verification` 审计频道、`links.subgoal` 仅接受 `sg-*`/`null`、`plan` 已彻底移除）。
   - 将本文档纳入 [docs/README.md](../README.md) 与 [scripts/check-docs.mjs](../../scripts/check-docs.mjs) 校验（或落地后归并精简进 `context-and-memory-management.md`）。
2. **测试全量迁移与新增**：
   - 将 Python Core（`engine/tests/`）和 Node 测试（`tests/`）中把 `kind: 'plan'` 当通用 fixture 的用例统一替换为 `kind: 'direction'`，同步更新 Dashboard 10 频道断言。
   - **新增专项测试**：
     - `gm_add` / `gm_search` / `gm_recent` / Dashboard `/api/channel/plan` 对 `plan` 一律明确拒绝；
     - `gm_add` 在工具层与 Python Core 层均拒绝非 `sg-*` 的自由文本 `links.subgoal`，且 `stampWorkerGmAddArgs` 对异常值强制兜底；
     - `subproject_abort(outcome='reclaim')` 写入 `direction` 并挂在原 `sg-*` 下；
     - 完整回归：`python3 -m unittest`（Python Core）、`node --test`（含 `reference-pack.test.mjs`、`panel.test.mjs`、`memory-phase1.test.mjs`、`subgoal-*`、`dashboard-*`、`workspace-monitor*`、`build-package.test.mjs`）、`node scripts/check-docs.mjs`、`node scripts/check-model-tool-arguments.mjs`。
