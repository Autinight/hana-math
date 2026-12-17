# 已确认问题与修复验证

[文档索引](README.md) · [路线图](roadmap.md) · [实测指引](checklist.md) · [验证方法](development.md#按改动选择验证)

本轮复审新增 13 项：高优先 4 项、中优先 5 项、低优先 4 项。下文「续第 … 项」对应[首轮 51 项的修复提交与用例](validation-1.1.0.md#首轮修复)，不表示原用例未通过。缺陷编号 H 与[宿主场景](validation-1.1.0.md#安装版实测)分开。

## 本轮验证

1.1.1 基线 `6f2ed5c`。原 13 项修复见 `4f64002`。下文保留修复前的现象、约束和原始行号。勾选表示软件回归通过，不表示已安装或已用真实项目验收。

| 项目 | 已验证的路径 | 用例 |
|---|---|---|
| 高 1、2、4 | 改派跨轮只确认一次，拒绝提交不替换在用任务。中断切换凭原租约和同一运行恢复。轮间可停止新版本，拒绝旧凭据。区分明确拒绝与回执未知。 | [H4、D14、D33](../tests/main-goal-worker-integration.test.mjs) · [租约提交与指导](../tests/private-dispatch.test.mjs) |
| 高 3、低 1 | 在池事务外等交卷登记。暂停时登记失败能补读，旧补读不会清除新故障。普通停止与强停分别确认，只重试未送达的原目标。 | [D23 事件与重启](../tests/main-goal-worker-integration.test.mjs) · [D23 并发、D43 停止](../tests/private-dispatch.test.mjs) |
| 中 1 | 公开提案、精炼分支和证明证据去除内部会话，磁盘保留授权检查点。v1 兼容原有顶层启动回执。 | [精炼与提案](../tests/refiner-orchestration.test.mjs) · [完整证明工件](../tests/proof-refinement-phase4.test.mjs) |
| 中 2、低 2 | 指引匹配调用角色。派工、模式保存、附件失败提供分类。服务返回超限与输入超限分开。 | [角色](../tests/agent-ergonomics-wave1.test.mjs) · [工具回执](../tests/research-tools.test.mjs) · [指标](../tests/tool-metrics.test.mjs) |
| 中 3、4 | 同步前检查单条书目、引文键与 TeX 命令。保留数学分组、重音、转义链接。在建稿前校验显式稿号。 | [书目与引文](../tests/paper-studio-v2-citation.test.mjs) · [盲审](../tests/paper-studio-integration.test.mjs) |
| 中 5、低 4 | 交付和修订共用互斥与冻结版复核，按完整摘要继承审查。并行写作按实际版本和卷上的文件名规则判重。 | [晋升与并行写作](../tests/paper-studio-integration.test.mjs) · [文件名](../tests/paper-studio-store-and-reader.test.mjs) |
| 低 3 | 仅映射已声明的参数。授权冲突后锁定过期表单，保留关闭、切换与刷新。 | [别名](../tests/tool-normalizer.test.mjs) · [授权弹窗](../tests/ui.test.mjs) |

原 13 项修复后，两套 SDK 的合成回归各 3,749 项通过，Python 3.12 Core 249 项通过、7 项跳过。隔离 Host 完成后端加载和六页握手。未验证真实模型、线上任务权限、实际 TeX 编译或预览文档内容。大小写敏感卷用模拟探测。书目同步只接受支持的命令，不改写已有手工条目。

## 1.1.1 实机补录（2026-12-18，单列于下方 13 项之外）

1.1.2 功能提交 `4e26640`。工作树合成回归 3,750 项全部通过。[私池联测](../tests/main-goal-worker-integration.test.mjs)覆盖 Worker 发言尚未结束时启动核验、在途读取、退稿后超时保留修改建议、首条 Fact 结算、事件补登与重启去重。真实模型是否按提示及时收尾仍待实测。

- [ ] **私池 Worker 送审后强制正常结束发言。** 1.1.2 已提前移交核验，宿主强制收轮未实现。候选持久化后关闭本轮新 App 工具准入，排空已受理操作就启动一次独立核验，不必等 Worker 的最后一句。原发言正常结束前，不续答、不退点。

  **1.1.1 现场与原因。** 项目 `6649` 中，Stella、Rose 收到 `fact_submit` 的 `pending:true` 回执后，截至 01:53（UTC+8）又分别调用了 11、15 次工具。两份提交仍为 `pending`，运行仍为 `working`；各自发言结束后才进入 `verifying`。[提交入口](../packages/hana-math/research/verification.mjs)只返回 `pending`、`submissionId`、`accepted`，缺少 [T20](prompts/tools/knowledge.md#t20-fact_submit) 规定的结束发言提示。[轮次控制器](../packages/hana-math/research/run-execution.mjs)等待 `handle.nextTurn()` 正常结束才调用 `verifySubmission`，继续调用工具会推迟核验。

  **宿主边界。** Hana Server 1.6.60-beta 的公开工具回执和会话接口不能在工具成功后强制正常结束发言。执行前 Hook 不能替代执行成功后的确认；[会话适配器](../packages/hana-math/research-sessions.mjs)把 `abort` 判作 `HOST_TURN_ABORTED`。当前 [T20](prompts/tools/knowledge.md#t20-fact_submit) 回执要求立即用一句话收尾。宿主原生 `web_search`、`web_fetch` 不经过 App 的工具限制。

  **验收。** 预检明确拒绝时可在原轮修改；提交结果不明时先对账，不重复送审。成功后无需轮询，不再发起本轮新检索、重复提交或交卷；同批并发、停机和改派不丢失已受理候选，不重复核验、误投反馈或提前退点。分别验证通过、退稿、正常停止，实机核对 `pending → verifying` 及退稿后的原会话续答。

- [x] **私池以单条 Fact 为占点单位：首条 Fact 核验通过并确认登记后，自动结束本次 Worker 运行并结算退点。** 1.1.2 按正式登记和回读证据结束运行。无需额外声明这是最终成果，也不要求 Worker 再发一轮交卷消息。后续研究由 Main 决定是否重新派工。

  **1.1.1 现场与原流程。** [核验入口](../packages/hana-math/research/verification.mjs)在写入和回读成功后通知 Main；[轮次控制器](../packages/hana-math/research/run-execution.mjs)通常把通过回执送回原 Worker，允许继续提交；[派工端](../packages/hana-math/project/private-dispatch.mjs)等运行结清才释放点数。实机 `86cb` 中，Rose 在同一运行 `fea7c7b1` 收到 `da32778e06d3a627` 的通过回执后又提交一次，第二条 `073575929439a394` 登记后才交卷。

  **验收。** 以原运行的首条 Fact 已正式登记且回读一致为触发条件。停止该运行的新工作，不再唤醒 Worker；保留成果与署名，通知 Main，待在途操作和资源清理确认后恰好退点一次。仅有 `correct` 裁决、登记未确认时先对账。退稿可由原 Worker 修正；遇阻或需拆分仍可用 `blocked`、`needs_split` 交还。覆盖并发改派、停止、迟到回执与重启，验证不会重复投递或退点，不把后续任务挂在旧运行上，也不将一条 Fact 自动判为整个子目标或 Goal 已解决。

## 1.1.0 复审原始问题（2026-12-18）

基于 `a446eb4..9ab58f8` 的源码复核、Python 3.12 Core 回归（256 项中 249 通过、7 跳过、0 失败）和定向探针整理。已剔除初版审查中的不实触发条件和不可达断言，并补齐各条的修复约束与同类遗漏。验证结果见上表。

### 高优先：运行与结算

- [x] **（续第 08 项 H4）已提交改派在首轮发消息前因单轮超时中止，不应提前标成 `undelivered`。** 改派提交 `lease.version = 2` 并落盘 `run.json` 后，若单轮超时中止 `sessions.send` 之前的准备步骤（`entry.sendState === 'not-sent'`），[轮次执行](../packages/hana-math/research/run-execution.mjs)的 `finally` 提前回调 `sending.confirm('undelivered')`，[派工端](../packages/hana-math/project/private-dispatch.mjs)写死 `undelivered` 并清掉 `lease.change` 与 `lease.switching`。随后 `researchRound` 按 `code = 124` 进入第 2 轮实际运行任务 B，`recordDirection` 拒绝从 `undelivered` 升级为 `delivered`。注意 `setActiveTools` 失败或 `sessions.send` 拒收会直接终止运行，不会进入第 2 轮。修复时不可在 `recordDirection` 把所有 `changed === true` 的 `undelivered` 改为 `unconfirmed`，否则会破坏[改派拒收测试](../tests/main-goal-worker-integration.test.mjs)（`D33 reassignment stays with the original attempt when rejected`）。应在可恢复的单轮超时准备重跑下一轮时延后确认，并一并处理三处同类窗口：末轮在 `directions.replace` 内超时或停机时第 410 行漏确认；`sendState === 'accepted'` 后、`agent_start` 前单轮超时提前删除 `lease.change` 与 `lease.switching`；第 1 轮已确认 `delivered` 后轮中超时未清 `change` 导致第 2 轮重复确认。

- [x] **（续第 08、11 项）`switchTask` 提交、磁盘改写与 `run.json` 持久化边界不一致会破坏结果恢复并导致版本漂移。** ① `switchTask` 写入 `lease.version = 2` 后、[指导切换](../packages/hana-math/research/directions.mjs)持久化 `run.json` 前崩溃，重启结算时 `reconcileLease` 先删 `lease.switching`，`finish()` 又将回执 `version` 写成 `lease.version`（2），导致[结果恢复](../packages/hana-math/project/private-results.mjs)比对 `run.json`（1）抛 `POOL_LEDGER_INVALID`，永久卡死 `unconfirmedResults` 并漏补 v1 事实与退出事件。② [派工端](../packages/hana-math/project/private-dispatch.mjs)在 `validate()` 与 `commit()` 之前调用 `save(p)`，且更早之前已由 `assignWorkerTask` 覆写 `TASK.md` 与 `project-workspace.json`。并发停止或超时导致 `commit()` 失败时，`worker.assignment.version` 领先于租约使后续 `steer` 持续报 `POOL_DECISION_STALE`，下一轮沿 v1 续跑还会因 `TASK.md` 摘要不符报 `POOL_ASSIGNMENT_INVALID`。另 `directions.mjs` 在 `await switchTask` 后缺 `ensure(r)`，`launch()` 在 `commit()` 前亦有未回滚的内存改动。修复时不可在 `finish()` 无条件采用 `evidence.assignmentVersion`（该值来自 `run.json` 自身，会削弱跨文件校验）；应在 `reconcileLease` 清除 `lease.switching` 前核对 `lease.switching.previous.version === current.assignmentVersion`，仅确认中断切换时回退回执版本并将未落盘改派标为 `undelivered`，同时调整 `switchTask` 写盘与提交顺序并在启动恢复时按租约校准版本。

- [x] **（续第 11 项）新建项目瞬时 `onSettled` 失败永久锁死 `unconfirmedResults`，且 `status()` 竞态读取未结算事件。** ① [结果恢复](../packages/hana-math/project/private-results.mjs)无条件判断 `freshProjects.has(p)`，本进程新建项目即使已置 `p.unconfirmedResults = true` 仍跳过补读，重启前无法恢复交卷。② [派工端](../packages/hana-math/project/private-dispatch.mjs)的 `finish()` 不等待 `onSettled(receipt)`，使 `status()` 在 `reconcile()` 后立即读 `outstanding()` 时出现研究员已可用并退点、但交卷数为 0 的撕裂视图。③ [主研投递](../packages/hana-math/main-delivery.mjs)在 `!active(p, generation)`（如暂停态或历史恢复）时吞掉 `register(event)` 写入失败，导致 `recover()` 误清 `unconfirmedResults`。修复时不得在 `pool.transaction` 内等待 `onSettled`；应在 `p.unconfirmedResults === true` 时绕过 `freshProjects` 短路，在事务外排空该项目全部在途结算任务（含[项目服务](../packages/hana-math/project-service.mjs)后台订阅触发的结算），并确保事件注册失败不清除未确认标记。

- [x] **（续第 40 项）`directions.mjs` 先 `ensure(r)` 再检状态，且前置拒绝误落为 `unconfirmed`。** [指导入口](../packages/hana-math/research/directions.mjs)的 `eligible()` 先调用[运行存储](../packages/hana-math/research/run-store.mjs)的 `ensure(r)`，使 `!m.finalizing` 成为死代码。`ensure(r)` 抛出的 6 种生命周期、超时与资源阻断码（`RUN_INACTIVE`、`DEADLINE_EXCEEDED`、单轮超时中止至清理 `r.roundScope` 窗口内的 `ROUND_DEADLINE_EXCEEDED`、`RESEARCH_RESOURCE_BLOCKED`、`RESEARCH_PERSISTENCE_FAILED`、`RUNTIME_CLEANUP_PENDING`），以及进入 `steerProjectWorker` 前由 `authority.recheck()` 与 `projectWorker()` 抛出的明确拒绝，均不在 `steeringRejections` 中，被[派工端](../packages/hana-math/project/private-dispatch.mjs)误标成 `state: 'unconfirmed'`。修复时不可改动 `ensure(r)` 本身（`directions.replace` 依赖它抛 `ROUND_DEADLINE_EXCEEDED` 完成 `code = 124` 恢复），也不可把 `steer()` 兜底全改为 `undelivered`（[派工测试](../tests/private-dispatch.test.mjs)要求意外异常仍报 `unconfirmed`）；仅将写入 `r.direction` 前的明确生命周期与前置拒绝映射为 `POOL_DECISION_STALE`。

### 中优先：脱敏、恢复指引与论文终审

- [x] **（续第 38 项）提案授权、提案列表、论文状态与完整证明工件仍透出内部会话与路径。** `math_paper(authorize_proposal)`、`math_paper(list_proposals)`、发给内部 `paper-editor` 的 `paper_dispatch(list_proposals)` 及 `math_paper(status)`（含看板路由）通过[精炼编排](../packages/hana-math/project/refinement-orchestration.mjs)与[论文服务](../packages/hana-math/paper-studio/paper-service.mjs)透出 `refinerSessionId`、`refinerSessionPath`、`branch.leadSession`（含本机 `cwd`）或 `proposal.refinementLink` 内部会话；v1 `start_refinement(detail: 'full')` 透出 `branch.leadSession`；[工作流工具](../packages/hana-math/workflow-tools.mjs)的 `manage_proof_artifact(get, full)` 与[研究看板](../packages/hana-math/project/workspace-dashboard.mjs)透出 `validationSnapshot.coverageEvidence.verifierSessionId`。修复时不可直接在 `startRefinementFromProposal` 内剥离会话字段，否则会破坏 `authorizeProposal` 与 `ensureTask` 崩溃恢复对磁盘 `refinementLink` 的校验；须保留磁盘检查点并在对外及角色响应层统一脱敏，同步核对 v1 既有测试契约。

- [x] **（续第 37 项）Refiner 与 Paper Studio 存在角色错配恢复指引、裸码透传与无效动作名。** ① `math_refiner` 在 `PROJECT_WORKER_UNSETTLED` 与 `PROJECT_HISTORY_UNCONFIRMED` 时从[错误目录](../packages/hana-math/error-catalog.mjs)收到无权调用的 `recovery.tool = "math_project"`，在 `PROJECT_WORKER_REQUIRED` 与 `PROJECT_WORKER_DISABLED` 时收到 `"Check enabledWorkerIds in project status."`。② [论文工具](../packages/hana-math/paper-studio/paper-tools.mjs)对 `REFINEMENT_`、`PROOF_` 前缀直接透传原始 `error.message` 且未校验 `error.message !== code`，导致 `REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE` 暴露内部函数名 `importProjectFacts`，`REFINEMENT_PROJECT_GOAL_ACTIVE` 等裸码直接返回码名、丢弃 `classified.message`；`errorReply` 调用 `classifyToolError` 时也未传 `toolName`。③ `REFINEMENT_ORCHESTRATOR_ONLY` 与 `PROJECT_TASK_UNASSIGNED` 的 `recovery.action`（`start`、`assign`）在目标工具 Schema 中并不存在。

- [x] **（续第 23 项 H13）`refs.bib` 同步与格式化允许注入 TeX 宏绕过盲审。** `paper-citation` 拥有联网检索工具，[审稿校验](../packages/hana-math/paper-studio/paper-review-schema.mjs)将 `correctedBibtex` 原样写入 `refs.bib` 且[论文存储](../packages/hana-math/paper-studio/paper-store.mjs)的 `texDigest` 与 `bodyDigest` 不含 `.bib`，同时 `parseBibBlocks` 跳过 `@preamble` 与 `@string`、`scanManuscriptTex` 不拦截 `main.bbl` 中的宏定义，使 `@preamble`、`@string` 或普通字段（如 `title`、`note`）内的 TeX 宏可经 `main.bbl` 在编译期执行（受 `-no-shell-escape` 与 `openout_any=p` 限制，属盲审绕过与产物篡改）。另 `formatBibEntryFromLedger` 未转义 `{` 与 `}`，不传 `correctedBibtex` 也可闭合花括号注入顶层 `@preamble`；含 `@preamble` 的多块 `correctedBibtex` 每次同步还会重复追加副本。须在同步与格式化入口做单条目结构解析与转义，并拒绝 `@preamble`、`@string` 与危险宏。

- [x] **（续第 27 项）盲审过滤误拦转义链接、显式 `paperId` 绕过建稿校验，且存在三处反向漏放。** ① [盲审消息](../packages/hana-math/paper-studio/paper-messages.mjs)的 URL 与 DOI 正则在 `\` 截断，误拦含 `\&`、`\#` 且后段含 16 位十六进制串的合法链接。② 同一正则贪婪吞掉 `,` `)` `]` `;` `.` `:` 等尾部标点，且 `@[a-z]+{...,` 规则在非 `.bib` 文本生效、`[a-z]+cites?` 放过任意自定义命令（如 `\mycite{...}`），使非头条 16 位 Fact ID 可穿透盲审。③ [论文存储](../packages/hana-math/paper-studio/paper-store.mjs)在 `math_paper(create)` 显式传入 `paperId` 时跳过 `blindVisible`，可建出永久无法派发盲审的稿件。说明：正常 `math_project` 一律生成 `project-*`，仅直调或诊断 `projectId === "paper"` 触发前缀冲突，修补时不可破坏 `projectId: "geo-alpha"` 拦截 `paper-geo-alpha-...` 的约束；`\cites` 与 `\parencites` 当前已被 `scanManuscriptTex` 拒收，若要支持须同步扩展引文扫描。

- [x] **（续第 21 项 H12）中断晋升后误开修订会搁浅冻结版，且 48 KiB 差异截断误降级继承审查。** ① `v2+` 已冻结但在更新 `paper.json` 的 `currentVersion` 前崩溃，若先调 `polish` 或 `start_polish`，[论文派发](../packages/hana-math/paper-studio/paper-dispatch.mjs)的 `openRevision` 会从 `v1` 派生 `v3` 并推进 `latestVersion`，使[论文服务](../packages/hana-math/paper-studio/paper-service.mjs)永久无法修复 `v2` 指针；外部 `math_paper(deliver)` 省略 `version` 时亦优先选 `currentVersion`（`v1`）而不修复中断的 `v2`。另 `openRevision` 缺并发互斥，`plan === null` 时调用方读 `plan.theme` 会抛 `TypeError`。② `prepareDelivery` 第 289 行仍以 48 KiB 前后缀文本差异完整标志门控 `base` 加载且缺 `.catch(() => null)`，导致已验过 `texDigest` 与 `bodyDigest` 的纯书目或文字修订因大文件首尾改动被保守降级成 `math`。

### 低优先：停止重试、错误分类、别名与边缘条件

- [x] **（续第 09 项）管理端与 Main 的停止投递失败后无法重试（含 `force: true`）。** [派工端](../packages/hana-math/project/private-dispatch.mjs)的 `markStops` 在 `requestStops` 之前写死 `lease.stopping` 与 `lease.force`。一旦投递在 `stopProjectWorker` 置 `r.meta.stopRequested` 前失败（如[槽位管理](../packages/hana-math/project/worker-slots.mjs)的 `deliverWorkerStop` 报错）或在非活动轮中持久化超时跳过 `terminate`，再次调用非强制或 `force: true` 停止均因 `send = []` 跳过重发，Main 端还会报 `POOL_DECISION_STALE`。修复须按未确认送达状态重试，同时保留[派工测试](../tests/private-dispatch.test.mjs)对已送达停止的去重保证。

- [x] **（续第 35、36、41 项）错误分类与指标的四处相邻缺口。** ① [研究工具](../packages/hana-math/research-tools.mjs)中 `math_team_main(spawn)` 与 `math_team_refinement(run_worker)` 在 `refused`、`not-started` 时未附带 `details.error`（须同步在[错误目录](../packages/hana-math/error-catalog.mjs)为 `POOL_INSUFFICIENT_CAPACITY` 与 `not-started` 补分类），连同 `MAIN_CONTROL_DUE_UNACKNOWLEDGED`、`FACT_EXPORT_FAILED`、`set_tool_mode` 失败等缺 `category` 的 `isError` 回执，在 `tool-metrics` 中仍记为 `UNKNOWN/internal_error`。② 写入前抛出的 `MODEL_CATALOG_INVALID` 与 `INVALID_MODEL_CATALOG` 均未纳入 `math_researcher` 明确拒收分支，误报保存结果未知。③ `RESEARCH_TOOL_INPUT_LIMIT` 在非 `math_researcher` 工具上归为 `internal_error`；修复时须先把 `research-tools.mjs:1839` 校验服务返回值抛出的超限拆为独立错误码，再将输入超限归入通用 `invalid_input`，避免把后端返回超限误归为调用方输入错误。

- [x] **（续第 33、05 项）4 条死别名与共享别名越界；项目授权弹窗旧表单未锁定。** ① [别名归一化](../packages/hana-math/tool-normalizer.mjs)删去 4 条全局死别名（`math_paper.fact_ids`，及 `paper_source_graph`、`paper_source_memory`、`paper_dispatch` 的 `paper_id`），并收敛共享别名表向角色受限工具映射未声明字段的问题（当前严格校验已 fail-closed 拒收，仅影响报错字段名）。② [设置页](../packages/hana-math/ui/assets/researchers.mjs)的 `showProjects` 收到 `POOL_CONFLICT` 或 `POOL_NAME_UNAVAILABLE` 后仍恢复 `save.disabled = false`（注：`authorize` 不会返回 `POOL_PROFILE_RETIRED`），须锁定失效表单并保持关闭与切换项目可用，补齐 `disposed` 守卫和弹窗内刷新人员列表路径。

- [x] **（续第 26 项）大小写敏感 macOS 卷未归一化 NFD；批量派发缺少 `activeVersion` 回退。** ① macOS 大小写敏感 APFS 与 HFS+ 默认仍对 NFC/NFD 归一化不敏感，[论文存储](../packages/hana-math/paper-studio/paper-store.mjs)的 `fileKey` 仅凭 `VERSIONS` 探测会跳过 NFD 归一化（修复须限定 `darwin`，不影响 Linux）。② [论文派发](../packages/hana-math/paper-studio/paper-dispatch.mjs)第 751 行在 `editorBinding.activeVersion` 为空时未回退 `meta.latestVersion || 'v1'`（正常建稿路径均会赋值；仅直调 `bindings.register` 省略版本时触发，稿件路径会报 `PAPER_DISPATCH_INVALID_INPUT`，但 `NOTATION.md` 或空 `files` 并行写作会让 `activeRuns` 存下 `activeVersion: null` 并使重叠检测失效）。
