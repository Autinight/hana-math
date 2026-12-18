# 待修缺陷与待排查事项

[文档索引](README.md) · [路线图](roadmap.md) · [实测指引](checklist.md) · [验证方法](development.md#按改动选择验证)

本文只保留后续开发与维护仍须处理的缺陷、现场排查与发布阻塞。1.1.0–1.1.2 已闭环的验证与修复记录已归档，见[查阅历史资料](roadmap.md#查阅历史资料)。

**当前基线状态（`codex/confirmed-fixes-56`）。** 当前分支在 `4690ce4` 之上合并包含 1.1.3 送审回执文案、三批跨模块行为返工以及工具文案修订。下列阻塞项修复、升版并重做验收前，**不得以「1.1.3 纯文案变更」口径发布或打包**。

## 待修缺陷

以下各项均已在真实代码路径上通过 Node 26.13.1 或 Node 22.23.3 复现。

### 高优阻塞（提交与打包前必修）

- [ ] **`RESEARCH_RESULT_INVALID` 仍被归类为 `invalid_input`。** [研究工具](../packages/hana-math/research-tools.mjs)已将服务畸形返回值改为抛 `RESEARCH_RESULT_INVALID`，但[错误目录](../packages/hana-math/error-catalog.mjs)缺少显式分支，落入 `default` 的 `endsWith('_INVALID')` 兜底，导致工具回执与 `tool-metrics` 仍把后端异常记作调用方输入错误。补显式 `internal_error` 分支，并复核同类内部 `*_INVALID` 码。
- [ ] **对齐发布版本与打包口径。** [manifest.json](../packages/hana-math/manifest.json) 与 [package.json](../package.json) 仍标 `1.1.3`，但当前分支已包含多模块行为变更。缺陷清零后须统一升版，按实际变更范围重跑回归与打包验证。

### 中优：运行、派工与结算

- [ ] **`allowEmptyTurn` 未限制 `stopReason === 'stop'`。** [会话适配器](../packages/hana-math/research-sessions.mjs)在 `r.roundSubmission` 存在时，将 `stopReason: 'toolUse'`、`stopReason: 'length'` 以及无 assistant 消息的空 `messages: []` 一律放行进 `awaiting-feedback`，退稿后会在截断或残缺会话上续答。收紧为仅允许 `result?.stopReason === 'stop'`，与[轮次控制器](../packages/hana-math/research/run-execution.mjs)一致。
- [ ] **`reconcileWorkerTask` 等待并发锁时未捕获拒绝。** [上下文服务](../packages/hana-math/context-service.mjs)的 `await locks.get(base)` 不带 `.catch`，并发 `prepareProjectWorkspace` 因 `preparing` 抛 `WORKSPACE_MISMATCH` 时会直接中止工作区修复并中断 `restoreInterruptedSwitch`。改为 `await locks.get(base).catch(() => {})` 并统一同文件其余锁等待点。
- [ ] **改派与派工的落盘失败回滚不闭环。** ① [指导切换](../packages/hana-math/research/directions.mjs)在 `persist(r)` 前改写 `r.meta` 且失败无回滚，写 `run.json` 失败后内存为 `v2`、磁盘为 `v1`，使 `restoreInterruptedSwitch` 拒回退并删除 `lease.switching`，结算时永久报 `POOL_LEDGER_INVALID` 卡死 `unconfirmedResults`。② [项目存储](../packages/hana-math/project/store.mjs)的 `save(p)` 在入队时即同步序列化快照，并发第二次 `save(p)` 会把[派工端](../packages/hana-math/project/private-dispatch.mjs)首次写失败后已回滚的内存改动落盘成功并清掉 `persistenceFailed`。须补 `directions.replace` 回滚，并将 `save(p)` 快照序列化移入写队列内部或改为写成功后提交变更。

### 中优：论文管线、脱敏与设置页

- [ ] **Paper Studio 冻结态判定分裂，且冻结版误拒手动 `refs.bib` 账本更新。** [论文派发](../packages/hana-math/paper-studio/paper-dispatch.mjs)的 `revisionPlan` 与[论文工具](../packages/hana-math/paper-studio/paper-tools.mjs)的 `updateLedger(stage: 'revision')` 仅查 `frozen`、忽略 `status === 'READY'`。面对 `{ status: 'READY', frozen: false }` 损坏态，`openRevision` 会重开不可写的 `v2` 并锁死修订，`updateLedger` 会先写 `REFERENCE_LEDGER.json` 再在写 `refs.bib` 时抛 `PAPER_VERSION_FROZEN`。正常冻结版上 `updateLedger` 跳过读取 `existingBibKeys`，更新已有手动条目（如标题含 `\log`）的 `verifiedNote` 会误抛 `PAPER_LEDGER_INVALID_INPUT`。须与[论文存储](../packages/hana-math/paper-studio/paper-store.mjs)统一冻结判定，并在冻结版 `stage: 'revision'` 同样读取 `existingBibKeys` 或跳过非同步条目重校验。
- [ ] **盲审 URL/DOI 分隔符黑名单遗漏中文标点与 Markdown 符号。** [盲审消息](../packages/hana-math/paper-studio/paper-messages.mjs)的 URL 正则未截断 `（` `）` `、` `【` `】` `` ` `` `'` `|`，其后的 16 位非头条 Fact ID 可穿透 `blindVisible`。同时 `[.:]` 边界正则缺少 `(?!\d{16}\b)`，会误拒 16 位纯数字段后接 16 位十六进制段的合法 URL。改用 RFC 3986 合法字符白名单加 `\\[&#%_$~]`，并补齐数字段豁免。
- [ ] **`authorizeProposal` 崩溃恢复漏脱敏 v2 `task` 中的 `person-*` `workerId`。** [论文服务](../packages/hana-math/paper-studio/paper-service.mjs)在 `session_bound` 后中断重试时，仅对结果包 `publicProofResult`，未映射 v2 的 `activeWorkerRuns`、`activeWorkerRun`、`lastWorkerHandoff` 与 `lastWorkerExit`。在[精炼编排](../packages/hana-math/project/refinement-orchestration.mjs)返回前对 v2 `task` 统一走 `taskView` / `mapTaskResearchers`。
- [ ] **`proof-artifact-export` 上层入口缺空输入校验，`publicArtifact` 会展开字符串 `coverageEvidence`。** [证明导出](../packages/hana-math/proof-artifact-export.mjs)的 `buildProofArtifactZip` 与 `exportAndStageProofArtifact` 在调用 `buildProofArtifactBundleFiles` 前直接解引用空对象抛无 `code` 的 `TypeError`；[公开视图](../packages/hana-math/refinement/public-view.mjs)需限制仅对普通对象解构 `coverageEvidence`。
- [ ] **授权弹窗刷新掉已消失项目后，`刷新人员和授权` 按钮被错误重新启用。** [设置页](../packages/hana-math/ui/assets/researchers.mjs)在 `syncProjects` 清空选中项并提前返回后，`finally` 无条件置 `refresh.disabled = false`。改为 `if (current()) refresh.disabled = !select.value;`，并在项目消失时给出提示。

### 低优边缘项与顺手清理

- [ ] **Round 2 盲审与损坏快照边界。** [论文派发](../packages/hana-math/paper-studio/paper-dispatch.mjs)在 `blindParts` 中补检非 open / 非 must-fix 历史议题的 `usedIssueIds`，并在 `previous.files === null` 时避免 `diffDetails` 抛无 `code` 的 `TypeError`。另确认[审稿校验](../packages/hana-math/paper-studio/paper-review-schema.mjs)的 `escapeBibValue` 在数学模式内保留 `^^`（`$^^$` 触发拒收）是否维持现状。
- [ ] **既有代码清理。** 删除[工作流工具](../packages/hana-math/workflow-tools.mjs)残留死码 `PAPER_ARTIFACT_HEADLINE_OUT_OF_CLOSURE`；按需为[错误目录](../packages/hana-math/error-catalog.mjs)的 `PROJECT_SUCCESSION_CONFIRMATION_REQUIRED` 恢复参数补 `sourceBranchId` 与 `seedRootFactIds`，并在[资料编辑弹窗](../packages/hana-math/ui/assets/math-view.mjs)对齐白名单锁定策略。

## 待排查：送审后运行失败，提交仍在核验中

**2026-12-18 11:15–11:19（UTC+8），项目 `6649`，实机。** 两份 `fact_submit` 均返回 `pending:true` 和提交编号，随后运行均以 `MODEL_TURN_FAILED` 结束，研究员停在 `cleanup`，各占 1 点。对账时两份提交已进入 `verifying`。

| 研究员与委托版本 | 运行短号 | 提交短号 | `reconcile_runs(inspect)` 唯一阻塞项 |
|---|---|---|---|
| Rose v2 | `4490c784` | `a7036f2b` | `SUBMISSION_UNSETTLED` |
| Iris v4 | `f0292e83` | `20551625` | `SUBMISSION_UNSETTLED` |

**归因待查。** 两次 `verification_reads` 均返回 `VERIFIER_NOT_CLEAN_COMPLETED`，未给出核验会话编号，无法确认核验器是否读稿。[会话适配器](../packages/hana-math/research-sessions.mjs)将 `stopReason: error` 映射为 `MODEL_TURN_FAILED`，仅凭此码不能判定出错角色。现场反馈 Verifier 模型配置未及时切换，尚无出错请求的直接证据。随后 Goal 报 `MAIN_CONTROL_MAIN_INTERRUPTED`，关联性未确认。

**现场恢复。** 仅对上述两条已失败运行执行授权对账，均已结清，未将旧提交登记为 Fact。第 11 代新 Main 已接管，两人均可接单。恢复调度不代表核验故障已修复。

**复验要求。** 在[隔离环境](checklist.md#隔离验证)分别模拟 Worker 送审后收尾失败、Verifier 启动失败和核验中途失败。核对[轮次控制器](../packages/hana-math/research/run-execution.mjs)与[提交记录](../packages/hana-math/research/verification.mjs)：能定位失败角色和阶段，保留原稿与对账依据，不把执行失败记作数学退稿；核验仍在途时不提前退点，确认终止后提交与席位能一并结清。覆盖迟到裁决和重启，确认不重复登记、不重复退点。
