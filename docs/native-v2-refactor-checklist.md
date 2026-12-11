# Hana Math 原生化（去 Danus）· 契约 10× 精简 · 零工具报错施工清单

> 对应架构方案：[原生化、契约精简与零工具报错方案](design/native-contracts-and-zero-error-tools.md)
> 原则：Clean-Slate 原生化，先减法（彻底去 Danus）再加法（归一化层 → 工具拆分 → 契约重写 → 动态注入极简）；每完成一个子步即跑对应验收门禁，保持全绿推进。

---

## Phase 0：彻底去 Danus（先减法再加法）

- [x] **0A. 内化 Python Core（移除原 `danus` 子包）**
  - 新建核心子包 `hana_math_engine/core/`，迁入 `factgraph.py`、`global_memory.py`、`glossary.py`、`glossary_global.json`、`local_memory.py`、`bm25.py`、`schema.py`、`_util.py`、`__init__.py`。
  - 在迁入后的 `schema.py` 中彻底移除已退役的 `plan` kind。
  - 将 `roles.py`（原 `danus/gateway/roles.py`）迁入 `hana_math_engine/roles.py`。
  - 删除原 `src/danus` 目录并清理 `vendor/__init__.py`。
  - 更新 [engine/pyproject.toml](../engine/pyproject.toml)、`engine/src/hana_math_engine/` 全部 10 个模块、[scripts/fixtures/m01-capacity/seed.py](../scripts/fixtures/m01-capacity/seed.py)、[scripts/fixtures/m01-capacity/driver.mjs](../scripts/fixtures/m01-capacity/driver.mjs) 以及 `engine/tests/` 全部测试的导入路径（`from hana_math_engine.core ...`）。
  - 移除仅校验上游 vendored 镜像一致性的旧 `test_vendored_source.py`，将核心数据层测试迁至 [engine/tests/test_core.py](../engine/tests/test_core.py)。
  - **验收**：`(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)` 全绿；`grep -rn "from danus\|import danus" engine/ scripts/` 返回空。

- [x] **0B. 移除 `references/danus` 静态镜像与 5 个上游校验锁链文件**
  - 提炼人类进展报告提示词至 App 内 `prompts/report-writer.md` 并更新 [packages/hana-math/human-summary.mjs](../packages/hana-math/human-summary.mjs) 路径引用。
  - 删除整个 `references/danus/` 目录（540 KB / 78 文件）。
  - 删除 5 个上游锁链文件：`contract-adaptation.mjs`、`prompt-sources.json`、`reference-sources.json`、`explorer-contract-sources.json`、`worker-skill-pins.mjs`。
  - **验收**：上述目录和 5 个文件彻底消失，`human-summary` 相关测试通过。

- [x] **0C. 瘦身 `context-service.mjs`、`explorer-profile.mjs` 与打包/文案去 Danus**
  - 重构 [packages/hana-math/context-service.mjs](../packages/hana-math/context-service.mjs)：移除读取/校验 78 文件 `reference-sources.json` 与复制 Danus 静态文件到工作区的逻辑；项目与研究工作区仅生成干净动态文件（`PROBLEM.md`、`OPERATOR.md`、`TASK.md`、`PATHS.json` + 3 行原生 `CONTEXT.md`，彻底删掉过时的 CP2A 声明）。
  - 简化 [packages/hana-math/explorer-profile.mjs](../packages/hana-math/explorer-profile.mjs) 与 [packages/hana-math/profile-service.mjs](../packages/hana-math/profile-service.mjs)：`readExplorerContract()` 直接校验原生 [packages/hana-math/roles/explorer/card.json](../packages/hana-math/roles/explorer/card.json) 的 `identity` 与 `agents` 非空并输出 SHA256，不再依赖 `explorer-contract-sources.json` 和上游原文引文计数。
  - 清理 Dashboard 标题与面向用户/模型文案中的 `Danus` / `Codex` 残留（[packages/hana-math/ui/dashboard/index.html](../packages/hana-math/ui/dashboard/index.html)、[packages/hana-math/ui/dashboard/live.html](../packages/hana-math/ui/dashboard/live.html) 等）。
  - 更新耦合旧上游锁链的测试（[tests/context-service.test.mjs](../tests/context-service.test.mjs)、删除已退役的 `reference-pack.test.mjs`，更新 [tests/profile.test.mjs](../tests/profile.test.mjs)、[tests/build-package.test.mjs](../tests/build-package.test.mjs)、[tests/project-workspace.test.mjs](../tests/project-workspace.test.mjs)、[tests/paper-studio-roles.test.mjs](../tests/paper-studio-roles.test.mjs)、[tests/panel.test.mjs](../tests/panel.test.mjs)）。
  - **验收**：上述全部测试套件全绿；`grep -rn "references/danus\|contract-adaptation\|prompt-sources\|reference-sources" packages/ scripts/ tests/` 返回空。

---

## Phase 1：统一工具归一化中间件与一步自愈错误层

- [x] **1A. 新建 `tool-normalizer.mjs`（确定性、零副作用预处理）**
  - 实现全量 `snake_case ↔ camelCase` 双向别名表（`fact_id↔factId`、`subgoal_id↔subgoalId↔subgoal`、`project_id↔projectId`、`worker_id↔workerId`、`run_id↔runId`、`explore_id↔exploreId`、`thinking_level↔thinkingLevel`、`display_title↔displayTitle`、`num_results↔numResults`、`source_id↔sourceId`、`external_refs↔externalRefs`、`glossary_introduces↔glossaryIntroduces`、`fact_ids↔factIds`、`depends_on_fact_ids↔dependsOnFactIds`、`depends_on_subgoal_ids↔dependsOnSubgoalIds` 等）。
  - 实现 action-aware 无关空/占位字段静默剥离（对当前 action 不消费的 `null`、`undefined`、`""`、`[]` 及非冲突多余键自动剥离；保留危险写冲突检查如误传 `force: true`）。
  - 实现无害字面量与类型自动纠偏：
    - `thinkingLevel`: `"auto"` / `"default"` / `""` / `null` → 省略；
    - `workerId`: `"W1"` / `"w1"` / `"1"` / `"worker_1"` → `"worker-1"`；
    - `intuition`: `null` / `""` → 省略；
    - 列表字段（`predecessors` / `factIds` / `dependsOnFactIds` / `dependsOnSubgoalIds`）：`null` → `[]`，单字符串自动包数组并保序去重；
    - 整数字段（`limit` / `offset` / `num_results` / `depth`）：字符串整数转数字，只读查询 `limit` / `num_results` 超上限自动 clamp；
    - `math_verification_report`：静默剥离误传 `path` / `filePath`，`verdict === "correct"` 缺 `repair_hints` 自动补 `""`；
    - `math_reference_read`：单挂载项目省略 `projectId` 自动补齐，传入挂载 `label` 精确匹配时反查对应 `project-...` ID。
  - **验收**：新建 `tool-normalizer` 单元测试，覆盖 30+ 种大模型常见误传姿势，全部 0 报错通过，且冲突参数/越权/硬红线 100% 保持拒绝。

- [x] **1B. 接入 `research-tools.mjs` 与 `paper-tools.mjs` + 一步自愈错误载荷**
  - 在 [packages/hana-math/research-tools.mjs](../packages/hana-math/research-tools.mjs) 与 [packages/hana-math/paper-studio/paper-tools.mjs](../packages/hana-math/paper-studio/paper-tools.mjs) 入口接入 `normalizeToolInput`。
  - 统一所有校验失败与业务拒绝返回 `{ error: { code, field?, reason, example? } }`，消灭黑盒裸 `RESEARCH_TOOL_INVALID_INPUT`。
  - **验收**：[tests/research-tools.test.mjs](../tests/research-tools.test.mjs)、[tests/flat-action-fields.test.mjs](../tests/flat-action-fields.test.mjs)、[tests/paper-studio-integration.test.mjs](../tests/paper-studio-integration.test.mjs) 全绿。

---

## Phase 2：按角色拆分巨型混合工具与同源 Schema 瘦身

- [x] **2A. 拆分角色专属工具面（物理隔离越权视野）**
  - 从 `math_project` 拆出 **Main 专用 `math_worker`**（`assign / start / stop / status / models / doctor`）；`math_project` 收敛为 **外部助手（Creator）专用项目管理面**（Main 会话工具选集不再包含 `math_project` 中 20 个 Creator 动作）。
  - 从 `math_subgoal` 拆出 **Main 专用 `math_subproject`**（`delegate / status / message / extend / resume / merge / abort`）与 **Explorer 专用 `math_subgoal_read`**（仅 `list / get`）；`math_subgoal` 专注 7 个核心 DAG 动作。
  - 同步更新 [packages/hana-math/project-main-session.mjs](../packages/hana-math/project-main-session.mjs)、[packages/hana-math/research-bindings.mjs](../packages/hana-math/research-bindings.mjs)、[packages/hana-math/explorer-service.mjs](../packages/hana-math/explorer-service.mjs) 与 [packages/hana-math/project-service.mjs](../packages/hana-math/project-service.mjs) 工具路由与选集。
  - **验收**：权限隔离测试通过（Main 看不见 Creator 动作；Explorer 看不见任何写动作；Worker 仅见证明与只读工具）。

- [x] **2B. 声明式 `TOOL_SPECS` 同源生成 + 工具描述 5× 瘦身**
  - 在 [packages/hana-math/research-tools.mjs](../packages/hana-math/research-tools.mjs) 与 [packages/hana-math/paper-studio/paper-tools.mjs](../packages/hana-math/paper-studio/paper-tools.mjs) 中将所有工具 description 精炼为一句话用途 + 极简参数说明（删掉已被归一化层兜底的负向唠叨和重复手册）。
  - 全量工具定义（desc + schema）从 **63.3 KB** 压降至 **≤ 15 KB**；其中 Main 可见工具集总定义压降至 **≤ 4.5 KB**。
  - **验收**：新增工具定义体积预算断言测试，所有工具测试套件全绿。

---

## Phase 3：全角色原生契约 10× 精简与 Skills 重构

- [x] **3A. 原生重写核心 4 角色卡（0 残留、0 重复、0 上下打架）**
  - [packages/hana-math/roles/main/card.json](../packages/hana-math/roles/main/card.json)：`14.4 KB` → **≤ 1.8 KB**（身份、纯文本无代码与 Fact 唯一门禁、Explorer vs Worker 分工、`subgoal` DAG 纪律、Goal 节拍）。
  - [packages/hana-math/roles/worker/card.json](../packages/hana-math/roles/worker/card.json)：`20.3 KB` → **≤ 2.0 KB**（三层记忆一行定义、4 步证明循环、`pending`/修订规则、4 条硬红线）。
  - [packages/hana-math/roles/verifier/card.json](../packages/hana-math/roles/verifier/card.json)：`13.4 KB` → **≤ 2.2 KB**（内联 3 个审稿 Skill 为 1 页确定性审稿清单，完整保留 P1–P6 硬禁令与裁决一致性，删除原 `roles/verifier/skills/` 目录，省去每次审稿 3 轮 `read` 调用）。
  - [packages/hana-math/roles/explorer/card.json](../packages/hana-math/roles/explorer/card.json)：`4.3 KB` → **≤ 0.7 KB**（全视野只读参谋定义 + 三条红线，彻底删除 3 KB 原文引文粘贴）。
  - **验收**：4 张卡合计 **≤ 6.3 KB**（较原 52.4 KB 压缩 **> 8×**）；0 `danus`/`codex`/`ARCHITECTURE.md`/`create_goal`/`data/<NAME>` 残留。

- [x] **3B. 精简合并 Skills + 瘦身 Paper Studio 5 角色卡**
  - Main Skill：`roles/main/skills/elaboration/SKILL.md` 从 `14.8 KB` 压至 **≤ 1.2 KB**（纯展开方法论，0 旧路径）。
  - Worker Skills：8 个（`36.9 KB`）合并精炼为 5 个纯方法论 Skill（总计 **≤ 4.0 KB**）：
    1. `direct-proving`（合并 `obtain-immediate-conclusions`）
    2. `verify-proof`（提交前 P1–P6 自检清单）
    3. `counterexamples-and-toys`（合并 `construct-counterexamples` + `construct-toy-examples`）
    4. `diagnose-failures`（原 `identify-key-failures`）
    5. `literature-check`（原 11.6 KB `search-math-results` 压至 ≤ 0.9 KB）
    - 删除 `query-memory`、`obtain-immediate-conclusions`、`construct-toy-examples`、`construct-counterexamples`、`identify-key-failures`、`search-math-results` 旧冗余目录。
  - Paper Studio 5 张角色卡（`paper-editor`、`paper-writer`、`paper-referee`、`paper-citation`、`paper-reader`）：合计从 `21.6 KB` 压至 **≤ 4.0 KB**。
  - 在 [packages/hana-math/profile-service.mjs](../packages/hana-math/profile-service.mjs) 的 `KNOWN_BUILTIN_PROMPT_SHAS` 追加本轮替换前的 trimmed SHA256，确保已有用户升级时 `syncRolePrompts` 自动平滑热更新全部角色卡。
  - **验收**：全角色 Skills 合计 **≤ 5.5 KB**（较原 60.7 KB 压缩 **> 11×**）；`profile.test.mjs` 与 `paper-studio-roles.test.mjs` 全绿。

---

## Phase 4：动态注入极简化、预算门禁与全栈验收

- [x] **4A. 极简化所有运行时动态注入（消除长程对话复读）**
  - [packages/hana-math/project-service.mjs](../packages/hana-math/project-service.mjs) `setupKickoff`：`7.5 KB` → **≤ 0.4 KB**（仅 6 行动态 KV：`projectId`、workers、policy、references、explorer、active goal）。
  - [packages/hana-math/main-control-service.mjs](../packages/hana-math/main-control-service.mjs) 30min 心跳：`2.3 KB` → **≤ 0.18 KB**（彻底删掉重复灌入的 `managedExplorationGuidance` 与 `math_goal_main` 说明书）。
  - [packages/hana-math/research-service.mjs](../packages/hana-math/research-service.mjs) `workerTurns` prompt：`3.5 KB` → **≤ 0.35 KB**（删除每轮整段复读 `NATIVE_LITERATURE_GUIDANCE`）；`verifierPrompt` 删除误导性绝对路径 `its fixed backend path is ...`。
  - [packages/hana-math/explorer-service.mjs](../packages/hana-math/explorer-service.mjs) `buildExplorerPrompt`：`1.6 KB` → **≤ 0.25 KB**（仅传 `projectId`、focus `subgoalId`、`label`、`question`）。
  - **验收**：各动态 prompt 实测字节均满足上限，相关集成测试全绿。

- [x] **4B. 新增防回弹门禁测试（Prompt Budget + Zero-Legacy + Zero-Error）**
  - 新建门禁测试 `contract-budget-and-hygiene.test.mjs`：
    1. 断言 9 张角色卡、Skills、工具定义、Kickoff、心跳均严格低于预算上限；
    2. 扫描所有角色卡、Skills、运行时注入文本，断言 0 `danus`/`codex`/`ARCHITECTURE.md`/`create_goal`/`clock.sleep`/`data/<NAME>` 残留；
    3. 断言 30+ 种常见 LLM 工具误传全部 0 报错通过归一化层，且所有安全/数学硬红线保持拒绝。
  - **验收**：运行 `contract-budget-and-hygiene.test.mjs` 全绿。

- [x] **4C. 文档收口、全量测试与隔离 Host 冒烟验收**
  - 更新 [docs/README.md](README.md)、[docs/roadmap.md](roadmap.md)、[docs/development.md](development.md)、[packages/hana-math/README.md](../packages/hana-math/README.md)、[engine/README.md](../engine/README.md)、[engine/CONTRACTS.md](../engine/CONTRACTS.md) 与 [scripts/check-docs.mjs](../scripts/check-docs.mjs)。
  - 跑全量 Python Core 单测 + 全量受影响 Node 测试 + `node scripts/check-docs.mjs`。
  - 按需执行 `scripts/build-cp2a.mjs` → `pack_app.mjs` → `check-package.py` → 隔离 Hana Host `validate_app.mjs --smoke` 验证。
  - **验收**：全部测试、文档门禁、打包完整性与隔离宿主 `--smoke` 全绿。
