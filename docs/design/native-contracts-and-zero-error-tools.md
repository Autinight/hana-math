# Hana Math 原生化（彻底去 Danus）· 契约 10× 精简 · 零工具报错架构方案

> 基线：`main`（`770d209`，含零消耗全角色会话命名与 Explorer 全视野只读参谋）。
> 目标：彻底拿掉 `danus` 上游绑定与代码/文档镜像，让 Hana Math 成为 100% 原生独立的数学证明系统；在 **100% 保持数学严谨性、冷启动 Verifier 隔离、纯文本无代码、`fact_submit` 唯一入图门禁、`subgoal` DAG 与权限安全边界**的前提下，将全角色契约与运行时注入体积压缩约 **10×**，并从协议和工具层根治 Agent 调用工具报错。

---

## 1. 现状实测诊断

### 1.1 体积账本（实测字节数）

| 维度 | 实测现状 | 估算 Token | 主要浪费来源 |
| :--- | ---: | ---: | :--- |
| **9 张角色卡** | **76.4 KB** | ~21,800 | `worker` 20.3 KB、`main` 14.4 KB、`verifier` 13.4 KB、`paper-editor` 8.7 KB、`explorer` 4.3 KB；被上游 Codex/Danus 原文结构绑架 |
| **12 个 Skills** | **60.7 KB** | ~17,300 | `main/elaboration` 14.8 KB、`worker/search-math-results` 11.6 KB；与角色卡大面积复读，且残存 `Codex` 与物理路径 |
| **31 个工具定义** | **63.3 KB** | ~18,100 | `math_project` 独占 **15.0 KB（28 actions / 29 props）**；`math_subgoal` 3.8 KB（14 actions / 19 props）；描述内塞满长篇操作手册与负向警告 |
| **动态消息注入** | Kickoff **7.5 KB**；30min 心跳 **2.3 KB/次**；Worker 每轮 **3.5 KB/轮** | 单项目 6K~17K+ | 静态手册（`managedExplorationGuidance`、`NATIVE_LITERATURE_GUIDANCE`、`FACT_PAGE_GUIDANCE`、`math_goal_main` 说明书）反复塞进对话流 |

### 1.2 五大核心病灶

1. **彻底可拿掉的历史 Danus 镜像与锁链**：
   - App 侧 `references/danus` 目录（**540 KB / 78 文件**）+ 5 个上游校验文件（`contract-adaptation.mjs`、`prompt-sources.json`、`reference-sources.json`、`explorer-contract-sources.json`、`worker-skill-pins.mjs`）在运行时仅用到 1 份报告提示词（`REPORT_WRITER_PROMPT.md`）。每次创建项目还要校验 78 文件哈希并往工作区写入声明「本 CP2A 适配器不执行证明」的过时 `CONTEXT.md`。
   - Engine 侧原 `src/danus` 仅 **1,187 行**纯 Python（9 个 `.py` + `glossary_global.json`），可直接内化进 `hana_math_engine.core` 与 `roles.py`，顺手清除 `schema.py` 中已退役的 `plan` kind。
2. **上下打架**：
   - Main 卡要求读不存在的 `ARCHITECTURE.md`、调用不存在的 `create_goal` 和 `danus CLI`，随后 `setupKickoff` 再倒 7.5 KB 补丁去否定它。
   - Explorer 卡后半段硬贴 3 KB 对 Main 说话的 Danus 原文引文，将「无代码/非事实」复读 4~5 遍且第二人称视角错乱。
   - Verifier Prompt 一边提供绝对文件路径 `verification.json`，一边禁止 `math_verification_report` 传 `path`，直接诱发参数报错。
3. **心跳与轮次注入线性污染上下文**：
   - [main-control-service.mjs](../../packages/hana-math/main-control-service.mjs) 每次 30 分钟心跳都重复注入 1.36 KB 的 `managedExplorationGuidance` + 800 B 的 `math_goal_main` 说明（20 轮心跳浪费 ~12,000 tokens）。
   - [research-service.mjs](../../packages/hana-math/research-service.mjs) 每次 Worker 轮次重复注入 1.8 KB 的 `NATIVE_LITERATURE_GUIDANCE`。
4. **巨型混合工具跨角色打架**：
   - `math_project` 把 Creator 的 20 个管理/报告/看板动作与 Main 的调度动作混在一起，Main 极易误调触发 `PROJECT_OWNER_DENIED`。
   - `math_subgoal` 把子目标 CRUD、子项目钻取与只读查询混在一起，Explorer 也能看到全部 14 个动作。
5. **Agent 工具报错的 6 大结构性诱因**：
   - `snake_case` 与 `camelCase` 混用（`fact_id` vs `factId`、`subgoal` vs `subgoalId`、`source_id`/`external_refs`/`glossary_introduces` vs 全驼峰）；
   - 扁平 union 工具带无关空字段即炸；
   - `null` 与省略不自洽（`intuition: null` 炸，`predecessors: null` 却合法；`thinkingLevel: "auto"` 炸；`workerId: "W1"` 炸）；
   - 只读分页 `limit` 传字符串数字或超限值直接炸；
   - `math_reference_read` 传挂载 `label` 报错；
   - 大量校验失败仅返回黑盒 `RESEARCH_TOOL_INVALID_INPUT`，缺乏一步自愈指引。

---

## 2. 目标架构（5 大支柱）

### 支柱 0：彻底去 Danus（De-Danusification）
- **Python Engine 内化**：将原 `src/danus/core/*` 迁移为 `hana_math_engine/core/*`（同步删除 `schema.py` 中 `plan`），将 `danus/gateway/roles.py` 迁移为 `hana_math_engine/roles.py`，更新 [engine/pyproject.toml](../../engine/pyproject.toml) 与全部 Python 导入后**删除整个原 `src/danus` 目录**。
- **App 原生化**：提炼 `REPORT_WRITER_PROMPT.md` 至 `prompts/report-writer.md`（由 [human-summary.mjs](../../packages/hana-math/human-summary.mjs) 直接读取）；**删除** `references/danus` 与 5 个上游校验锁链文件；瘦身 [context-service.mjs](../../packages/hana-math/context-service.mjs)（只生成干净动态工作区文件 + 3 行原生 `CONTEXT.md`）与 [explorer-profile.mjs](../../packages/hana-math/explorer-profile.mjs)（直接校验原生角色卡）；清理看板标题与文案中残留的 `Danus` / `Codex` 字样。

### 支柱 1：四层严格正交注入（Single Source of Truth）
任何一条规则在全系统**只允许出现一次**：

| 层级 | 唯一职责 | 严禁出现 | 目标预算 |
| :--- | :--- | :--- | :--- |
| **L1 · 原生角色卡** (`roles/*/card.json`) | 身份 + 数学/安全铁律 + 核心决策循环 | 工具参数明细、历史 CLI 映射、原文引文复读 | **0.7 ~ 2.0 KB / 角色** |
| **L2 · 工具 Schema** (`*-tools.mjs`) | 一句话用途 + 极简参数类型（仅本角色有权工具） | 长篇操作手册、负向防呆唠叨 | 总体压降 **~5×** |
| **L3 · 按需 Skills** (`roles/*/skills/*/SKILL.md`) | 纯数学方法论 / 证明技巧 checklist | 工具教程、记忆教程、重复无代码声明 | 总计 **< 5.5 KB** |
| **L4 · 运行时消息** (Kickoff / Round / Beat) | **100% 纯动态状态变量**（ID、roster、policy、due、feedback） | 任何静态规则段落 | Kickoff **< 0.4 KB**；心跳 **< 0.15 KB** |

### 支柱 2：全角色 10× 精简预算表

| 角色 / 场景 | 重构前 | 重构后目标 | 压缩比 | 核心手段 |
| :--- | ---: | ---: | :---: | :--- |
| **Main 首轮启动**（卡 + Kickoff + Skill + 工具） | ~75.0 KB | **≤ 7.5 KB** | **~10×** | 原生 Main 卡 ≤ 1.8 KB；Kickoff 6 行 KV ≤ 0.35 KB；`elaboration` Skill ≤ 1.2 KB；Main 仅见 `math_worker` 不见 Creator 动作 |
| **Main 30min 心跳** | ~2.3 KB/次 | **≤ 0.18 KB/次** | **~13×** | 移除 `managedExplorationGuidance` 与 `math_goal_main` 复读，仅发 2 行状态 delta |
| **Worker 每轮**（卡 + Prompt + Skills + 工具） | ~79.0 KB | **≤ 8.0 KB** | **~10×** | 原生 Worker 卡 ≤ 2.0 KB；`roundPrompt` ≤ 0.35 KB（删 `NATIVE_LITERATURE_GUIDANCE` 复读）；8 Skill 合并精炼为 5 个纯方法论 Skill（≤ 4.0 KB，删 `query-memory`） |
| **Verifier 每次审稿**（卡 + Skills + Prompt + 工具） | ~25.6 KB | **≤ 2.6 KB** | **~10×** | 3 个重叠 Skill 直接内联进 Verifier 原生卡（≤ 1.8 KB，删 `roles/verifier/skills/`，省 3 轮 `read` 延迟）；完整保留 P1–P6 硬禁令；Prompt 去掉误导性绝对路径 |
| **Explorer 每次探路**（卡 + Prompt + 工具） | ~20.9 KB | **≤ 2.2 KB** | **~9.5×** | 删 3 KB 原文复读 → 原生卡 ≤ 0.7 KB；`spawnPrompt` ≤ 0.25 KB；工具换专用 `math_subgoal_read` |
| **Paper Studio（5 角色 + 工具）** | ~33.0 KB | **≤ 4.5 KB** | **~7.3×** | 5 张卡去重瘦身，工具描述紧凑化 |

### 支柱 3：「永不调用工具报错」5 层结构防御

1. **按角色物理拆净混合工具（0 越权误调）**：
   - `math_worker`（**Main 专属**）：`assign / start / stop / status / models / doctor`
   - `math_project`（**Creator / 外部助手专属**）：`create / list / status / stop / result / graph / finalize / summary* / attach_reference / detach_reference / set_max_rounds / operator_* / dashboard_* / reconcile_runs / verification_reads / resume_setup`
   - `math_subgoal`（**Main 专属**）：7 个核心 DAG 动作（`create / update / solve / abandon / reopen / list / get`）
   - `math_subproject`（**Main 专属**）：7 个下钻子项目动作（`delegate / status / message / extend / resume / merge / abort`）
   - `math_subgoal_read`（**Explorer 专属**）：仅 `list / get`
   - `math_goal`（Creator 专属）与 `math_goal_main`（Main 专属）各自压缩至 ~0.4 KB。
2. **统一入口宽容归一化层（`tool-normalizer.mjs`）**：
   - 全量 `snake_case ↔ camelCase` 双向别名映射（`fact_id↔factId`、`subgoal_id↔subgoalId↔subgoal`、`project_id↔projectId`、`worker_id↔workerId`、`run_id↔runId`、`explore_id↔exploreId`、`thinking_level↔thinkingLevel`、`display_title↔displayTitle`、`num_results↔numResults`、`source_id↔sourceId`、`external_refs↔externalRefs`、`glossary_introduces↔glossaryIntroduces`、`fact_ids↔factIds` 等）；
   - 自动剥离当前 action 无关的空/占位字段（`null`、`undefined`、`""`、`[]`、同工具其他 action 的非冲突多余键）；
   - 无害纠偏：`thinkingLevel: "auto"|""|null` → 省略；`workerId: "W1"|"w1"|"1"|"worker_1"` → `"worker-1"`；`intuition: null|""` → 省略；单字符串 ID 自动包数组并去重；数字字符串转整数；只读 `limit` 超限自动 clamp 至上限；单挂载参考项目省略 `projectId` 且支持按 `label` 精确反查；`math_verification_report` 自动剥离多余 `path` 并为 `correct` 自动补空 `repair_hints`。
3. **单一声明式 `TOOL_SPECS` 同源生成 Schema 与校验器**：彻底杜绝 Schema 与后端 `validate()` 漂移。
4. **硬红线 0 妥协**：权限越界、缺 `statement/proof`、引用不存在或已撤销 `fact_id`、DAG 成环、`correct` 报告却含 `critical_errors`、`gm_add(kind="plan")` 等业务与安全红线依然 100% 硬拒绝。
5. **一步自愈式结构化错误载荷**：不可自动纠偏的错误统一返回 `{ error: { code, field, reason, example } }`，杜绝黑盒连环报错。

---

## 3. 验收与防回弹门禁

- **去 Danus 门禁**：源码与打包产物中 0 `references/danus`、0 `from danus`、0 `Codex`/`ARCHITECTURE.md`/`create_goal` 残留。
- **体积预算门禁测试**：CI 自动断言 9 张角色卡、Skills、工具定义、Kickoff、30min 心跳均严格低于预算上限，防止后续迭代膨胀回弹。
- **零报错模糊调用测试**：构造 30+ 种大模型高频误传姿势，全部通过归一化层 0 报错执行；同时验证所有安全与数学硬红线 100% 保持拒绝。
- **全栈回归**：Python Core 全套 + Node 受影响全套 + `scripts/check-docs.mjs` + 打包 `check-package.py` + 隔离 Hana Host `validate_app.mjs --smoke`。
