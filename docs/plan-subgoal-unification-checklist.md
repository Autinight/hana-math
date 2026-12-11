# `plan` 彻底移除与 `subgoal` 单一规划架构施工清单

> 配套设计：[Clean-Slate 重构方案](design/plan-retirement-and-subgoal-unification.md) · [路线图](roadmap.md) · [上下文与记忆架构](design/context-and-memory-management.md)
>
> 维护约定：按 Phase 1 → Phase 5 顺序逐子步推进；每完成一个子步并跑通对应验证命令后立即勾选 `[x]`；阶段提交时补记 commit。
>
> 已锁定架构决策（不迁就旧项目，Clean-Slate）：
> 1. **全栈彻底移除 `plan` 频道**：工具 Schema、App 服务、Python Core 读/写/看板协议及前端 UI 统一精简为 **9 个正交活跃模型频道**（`conclusion` / `example` / `counterexample` / `proof_attempt` / `dead_end` / `direction` / `obstacle` / `master_guidance` / `elaboration`）+ 1 个只读审计频道（`verification`）；
> 2. **三层强校验 `links.subgoal`**：`research-tools.mjs`、`research-service.mjs` 与 Python Core `research.py` 统一强制 `links.subgoal` 仅允许合法 `sg-*` 编号或 `null`，彻底杜绝自由文本绕过自动盖章与记忆折叠；
> 3. **删除冗余 Worker Skill `propose-subgoal-decomposition-plans`**：Worker 精简为 **8 个正交 Skill**，清理全部保留 Skill 中会被裁剪的幽灵 `links` 假字段；
> 4. **Main + Worker 单一闭环**：战略归 `master_guidance` / `elaboration` + `math_explore`，正式任务拆解与过程记忆折叠唯一归 `math_subgoal`，Worker 提路线/拆解建议统一写 `direction`。

---

## Phase 1：Python Core 与看板协议层彻底移除 `plan` 并加固 `links.subgoal`

- [x] **1A. Python Core 全局记忆频道与入参硬校验**
  - 修改 [memory.py](../engine/src/hana_math_engine/memory.py)：将 `MODEL_GLOBAL_KINDS` 改为排除 `('verification', 'plan')`（保持 vendored [schema.py](../engine/src/danus/core/schema.py) 原样不侵扰），确保 `gm_add` / `gm_search` / `gm_recent` / `gm_get` 全部在 `hana_math_engine` 边界彻底截断 `plan`；
  - 修改 [research.py](../engine/src/hana_math_engine/research.py)：在 `gm_add` 参数校验中新增 `links.subgoal` 强校验——若 `links` 含 `'subgoal'` 且值非 `None`，必须为合法 `sg-*` ID（复用 `subgoal.is_valid_subgoal_id`），否则以 `invalid_request` 拒绝。
  - **验证门禁**：`(cd engine && PYTHONPATH=src python3.12 -B -m unittest tests/test_memory_phase1.py tests/test_graph_nav_phase2c.py tests/test_research.py)`。

- [x] **1B. Dashboard 后端与前端实时协议移除 `plan` 频道**
  - 修改 [dashboard_memory.py](../engine/src/hana_math_engine/dashboard_memory.py)：从 `CHANNELS` 中移除 `('plan', 'judgment')`，保留 10 个频道（9 活跃 + `verification`）；同步确认 `overview` 的 `channel_counts`、`channels` 列表与 `channel` 路由不再暴露或接受 `plan`；
  - 修改 [live-protocol.mjs](../packages/hana-math/ui/dashboard/live-protocol.mjs)：从 `liveChannels` 中移除 `'plan'`，确保快照与前端轮询不再请求 `/api/channel/plan`；
  - 核查 [app.js](../packages/hana-math/ui/dashboard/app.js) 与 [workspace-monitor.mjs](../packages/hana-math/ui/dashboard/workspace-monitor.mjs) 中无硬编码 `'plan'` 频道依赖。
  - **验证门禁**：`(cd engine && PYTHONPATH=src python3.12 -B -m unittest tests/test_dashboard_memory.py tests/test_dashboard_factgraph.py)` + `node --test tests/dashboard-request.test.mjs tests/dashboard-project-overview.test.mjs tests/workspace-monitor.test.mjs tests/workspace-snapshot-publication.test.mjs`。

---

## Phase 2：App 工具 Schema、自动盖章与内部写入全量收口

- [x] **2A. 工具 Schema 与输入校验层收口（`research-tools.mjs`）**
  - 修改 [research-tools.mjs](../packages/hana-math/research-tools.mjs)：
    - 从 `KINDS` 移除 `'plan'`（收敛为 9 个活跃频道），同步覆盖 `gm_add`、`gm_search`、`gm_recent` 及 `math_reference_read` 的 Schema 与校验错误提示；
    - 在 `gm_add` 输入校验中显式拦截 `kind === 'plan'` 并返回清晰提示（引导使用 `kind="direction"` 或 Main 专属 `math_subgoal`）；
    - 在 `gm_add` 输入校验中强制校验 `links.subgoal`：若显式提供且不为 `null`，必须匹配 `SUBGOAL_ID`（`^sg-[a-z0-9][a-z0-9-]{0,60}$`）。
  - **验证门禁**：`node --test tests/research-tools.test.mjs tests/flat-action-fields.test.mjs` + `node scripts/check-model-tool-arguments.mjs`。

- [x] **2B. 自动盖章兜底与后端内部写入替换（`research-service.mjs` / `project-service.mjs`）**
  - 修改 [research-service.mjs](../packages/hana-math/research-service.mjs)：
    - 从 `SEARCH_KINDS` 移除 `'plan'`；
    - 加固 `stampWorkerGmAddArgs(args, subgoalId)`：仅当 `links.subgoal === null` 或 `SUBGOAL_ID.test(links.subgoal.trim())` 时才放行，否则一律强制盖上 Worker 当前绑定的 `subgoalId`。
  - 修改 [project-service.mjs](../packages/hana-math/project-service.mjs)：
    - 将 `subproject_abort(outcome="reclaim")` 回收子项目时写入母 `subgoal` 记忆的交接摘要从 `kind: 'plan'` 改为 `kind: 'direction'`（保留 `links: { subgoal: subgoal.subgoalId, childProjectId }`）。
  - **验证门禁**：`node --test tests/research-service.test.mjs tests/subgoal-phase2b.test.mjs tests/subgoal-phase2d.test.mjs tests/subproject-phase3c.test.mjs`。

---

## Phase 3：移除冗余 Skill 并全面清洗保留的 8 个 Worker Skill

- [x] **3A. 删除 `propose-subgoal-decomposition-plans` 并同步快照清单**
  - 删除已退役的 `propose-subgoal-decomposition-plans` 整个 Worker Skill 目录；
  - 修改 [roles/worker/card.json](../packages/hana-math/roles/worker/card.json)：从 `skills.bundles[0].skills` 中移除 `skills/propose-subgoal-decomposition-plans`（9 → 8 个 Skill）；
  - 修改 [reference-sources.json](../packages/hana-math/reference-sources.json)：从 `roles.worker.skills`、mounted `files` 与 `workspaces.worker` 中移出该已退役 Skill，并在 `unavailableCapabilities` 中补记退役说明（已由 `math_subgoal` + `direction` 取代）；
  - 修改 [worker-skill-pins.mjs](../packages/hana-math/worker-skill-pins.mjs)：移除该 Skill 的 SHA-256 项，并更新 `WORKSPACE_REFERENCE_SHA256`。

- [x] **3B. 重写核心 Skill 使其围绕 `subgoal` (`sg-*`) 运转并清除幽灵 `links` 字段**
  - 重写 [direct-proving/SKILL.md](../packages/hana-math/roles/worker/skills/direct-proving/SKILL.md) 与 [direct-proving/agents/openai.yaml](../packages/hana-math/roles/worker/skills/direct-proving/agents/openai.yaml)：围绕当前 `assignment` / `subgoalId` 直接攻关；删除冲突的 `links.subgoal: "<自由文本>"`、`plan_id`、`branch_id` 及追加 `plan` 更新状态的指令；明确依赖后端自动盖章 `sg-*`；
  - 重写 [identify-key-failures/SKILL.md](../packages/hana-math/roles/worker/skills/identify-key-failures/SKILL.md) 与 [identify-key-failures/agents/openai.yaml](../packages/hana-math/roles/worker/skills/identify-key-failures/agents/openai.yaml)：归纳当前 `subgoal` / 路线的共性阻塞点并发布 `dead_end` 供 Main 重规划，删除 `failed_plan_ids` / `plan_failures` 与回跳 `$propose-subgoal-decomposition-plans` 的死循环；
  - 更新 [query-memory/SKILL.md](../packages/hana-math/roles/worker/skills/query-memory/SKILL.md)：从推荐频道列表移除 `plan`；
  - 清洗 [obtain-immediate-conclusions/SKILL.md](../packages/hana-math/roles/worker/skills/obtain-immediate-conclusions/SKILL.md)、[construct-toy-examples/SKILL.md](../packages/hana-math/roles/worker/skills/construct-toy-examples/SKILL.md)、[construct-counterexamples/SKILL.md](../packages/hana-math/roles/worker/skills/construct-counterexamples/SKILL.md) 与 [search-math-results/SKILL.md](../packages/hana-math/roles/worker/skills/search-math-results/SKILL.md)：移除会被白名单裁剪的幽灵 `links` 假键（`subgoal_id`、`branch_id`、`supports_branch_ids` 等），约定所有数学内容写入 `claim`/`evidence` 正文，`links` 仅放真实支持的 `fact_ids` / `predecessors` / `source_id` / 自动盖章的 `subgoal` (`sg-*`)；
  - 同步刷新 [worker-skill-pins.mjs](../packages/hana-math/worker-skill-pins.mjs) 中全部更新文件的 SHA-256（含修改的 `agents/openai.yaml`）。

---

## Phase 4：重构 Main 与 Worker 角色契约闭环

- [x] **4A. 更新 `contract-adaptation.mjs` 并重新生成角色卡与校验哈希**
  - 修改 [contract-adaptation.mjs](../packages/hana-math/contract-adaptation.mjs)：
    - **Worker 契约**：移除 `plan` 频道与 `$propose-subgoal-decomposition-plans` 提及；将 Step 1–4 改写为以 `assignment(subgoalId)`、`fact_graph_map`、`graph_neighbors`、自动盖章 `gm_add`、`fact_submit` 与 `direction`/`dead_end` 反馈给 Main 的单一闭环；
    - **Main 契约**：在 30 分钟控制节拍中明确将拍板路线落为 `math_subgoal`（`create`/`update`）、派发 `math_assign(subgoalId)`，攻克后及时 `solve(factIds)`、证伪后及时 `abandon(reason)` 以自动折叠过程记忆。
  - 重新生成 [roles/worker/card.json](../packages/hana-math/roles/worker/card.json) 与 [roles/main/card.json](../packages/hana-math/roles/main/card.json)，并同步更新 [prompt-sources.json](../packages/hana-math/prompt-sources.json)（`adaptedSha256` 与 `replacements` 计数）；
  - 同步更新 [tests/reference-pack.test.mjs](../tests/reference-pack.test.mjs) 中的 `WORKSPACE_REFERENCE_SHA256`、`map.files.length`（80 → 76，按实际移除 4 条 mounted/workspace 条目为准）与 `worker: 8` 技能数断言，并新增断言确保 Worker 角色卡与 8 个 Skill 中**零残留** `propose-subgoal-decomposition-plans` 或写入 `kind="plan"` 引导。
  - **验证门禁**：`node --test tests/reference-pack.test.mjs tests/panel.test.mjs tests/context-service.test.mjs tests/build-package.test.mjs`。

---

## Phase 5：测试全量迁移、专项回归与活文档收口

- [x] **5A. 迁移旧测试 fixture 并新增 Clean-Slate 专项回归测试**
  - 将 `engine/tests/` 与 `tests/` 中仅把 `kind: 'plan'` 用作普通无害写入 fixture 的测试统一替换为 `kind: 'direction'`，并同步更新 10 频道看板断言；
  - 新增并跑通专项回归用例：
    1. `gm_add` / `gm_search` / `gm_recent` 与 Dashboard `/api/channel/plan` 对 `plan` 一律明确拒绝；
    2. `gm_add` 在工具层与 Python Core 层均拒绝非 `sg-*` 自由文本 `links.subgoal`，且 `stampWorkerGmAddArgs` 对非法字符串兜底覆写为绑定 `sg-*`；
    3. `subproject_abort(outcome='reclaim')` 写入 `kind: 'direction'` 且带 `links.subgoal = sg-*`；
    4. 磁盘残留遗留 `plan.jsonl` 时，Core 读取、搜索与 Dashboard 概览完全忽略不报错。

- [x] **5B. 全量验收与活文档收口**
  - 更新 [context-and-memory-management.md](design/context-and-memory-management.md)：将频道表收敛为 9 活跃 + `verification` 审计，写明 `plan` 已彻底移除与 `links.subgoal` 三层强校验；
  - 将 [plan-retirement-and-subgoal-unification.md](design/plan-retirement-and-subgoal-unification.md) 状态更新为“已落地”，并同步勾选 [roadmap.md](roadmap.md)；
  - 跑通全套验收门禁：
    - `(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)`
    - 受影响全量 Node 测试套件 + `node scripts/check-model-tool-arguments.mjs`
    - `node scripts/check-docs.mjs`
    - 若需发版打包：走 `scripts/build-cp2a.mjs` → `pack_app.mjs` → `scripts/check-package.py` → 隔离 Hana Host `--smoke`。
