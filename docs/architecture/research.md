# 课题协作、派工与核验

[角色与工具](../prompts/inventory.md#普通持久研究的工具) · [授权、停止与恢复](projects.md) · [工具分发与存储](runtime.md)

排查一次委派，先从 `team assign` 的逐人回执取 `runId`，再按 `submissionId` 区分同一运行里的多份候选。`objectiveId` 标识课题，不标识某个人的某次尝试。

## 课题、委派与记录

Main 将原题拆成课题。修订课题保留编号、团队和历史，在审候选按提交时的原文核验。解散团队后仍能读取课题记录。

| 材料 | 谁写 | 谁能读到 |
|---|---|---|
| [项目笔记](../prompts/objective.md#tool-project_notes) | Main 综合各条路线对原题的认识、已知结论和未证思路的数学依据 | Main 和项目成员 |
| [课题笔记](../prompts/objective.md#tool-objective_notes) | 现任 Leader 提炼本题的共识与难点 | 同题成员及按 `objectiveId` 查询的 Main |
| [组内交流](../prompts/objective.md#tool-objective_memory) | 成员主动分享发现、障碍和问题，系统另存待机理由 | 同题成员和 Main 可查询全部记录。主动分享的原文会发给同题其他成员，包括待机成员 |
| [汇报](../prompts/objective.md#tool-objective_report) | 现任 Leader 主动报告需要关注的进展 | Main |

Main 整篇重写项目笔记。Leader 可以整篇写入课题笔记，也可以替换唯一匹配的片段。更新笔记不会自动汇报。Main 用 [`main_objective_notes`](../prompts/calls.md#t60-main_objective_notes) 读取课题笔记，只需 `objectiveId`，续页加 `cursor`。组内交流由 [Core](../../engine/src/hana_math_engine/memory.py)在当前课题正文中检索，App 按命中编号读原文。

## 派工已受理，为什么还没开工？

1. Main 用 `main_objective` 选题，`team assign` 指定 `objectiveId` 和 `researchers`，可用 `leader` 指定组长。[派工服务](../../packages/hana-math/project/private-dispatch.mjs)按授权、可接单状态和成本整批预占，再分别启动。`accepted` 不等于 `started`；`not-started` 与结果未明要分开查，不能因一人失败重派全组。
2. [首发校验](../../packages/hana-math/research/assignment.mjs)核实委派版本、工作区、会话、工具及根任务归属。新会话首次查询明确返回 `get.missing` 时仍可凭已核实的创建和绑定证据继续；查到冲突记录则拒绝。外部 `math_project doctor` 可按运行查 [workerToolFailures](../../packages/hana-math/research/worker-failures.mjs)，只保留绑定后最近 32 次工具失败。没有记录不能排除绑定前失败。
3. `team transfer` 先撤回，再按目标课题的最新陈述重新派遣。撤回时结束旧模型发言，让已受理的工具调用和核验完成。即使转回原题，也会创建新 `runId` 和新会话。若返回 `pending-settlement`，Main 等成员空闲后用 `whenAvailable` 中的参数调用 `team assign`。工具超时后只处理已发出的任务回执，未发出的派遣退点。
4. `team guide` 只给指定成员发指导。[课题记录](../../packages/hana-math/project/objective-records.mjs)的 `leaderLease` 指向当前委派。组长离组后职位空缺。Main 可用 `team set_leader` 另选在组成员，传入 `objectiveId` 和 `leader`。

## 消息去哪了？

[Worker 控制器](../../packages/hana-math/research/run-execution.mjs)在同一委派内持续使用受控会话。一轮 `modelTurn` 可以包含多次模型请求。模型成功回复或发起工具调用就清零连续失败次数。同一轮里后续请求失败，从第一次重新计数。连续五次失败结束当前委派。普通研究不按轮数结束，登记首条 Fact 也不会退出。

| 现象 | 查哪里 |
|---|---|
| 指导已排队，Worker 没回应 | [收件箱](../../packages/hana-math/research/objective-inbox.mjs)按运行保存 `inbox`，发送前记 `sendingInput`。核验反馈优先。职务不变时可用 `steer` 在发言中送达。宿主压缩上下文时，`steer` 和 `resume` 等待宿主受理，期间仍可停止。回执未明时不要重放。 |
| 刚换任的 Leader 只能读笔记 | 对照当前 `leaderLease` 和该轮实际工具。`steer` 沿用本轮工具，职务变化时消息留队。上一轮结束后，`resume` 在原会话换好笔记与汇报工具再发送。首轮只合并读取职务前已排队的消息。写入时仍核实当前委派。 |
| 待机仍占点、还能收信 | `research_mode standby` 将理由存入 Objective Memory，不推送给队友。委派保留，成员可以处理来信。调用 `research_mode resume` 后恢复自主研究。 |
| 队友没收到新 Fact | 新 Fact 和另证的登记回执只发给提交者。队友可用 `fact_search`、`fact_get` 和证明图查询。撤证或前提失效仍会通知研究员。 |
| Main 没收到人员变动通知 | 派工、正常离组和改任组长看工具回执，启动状态查 `team status`。[团队投递](../../packages/hana-math/project/objective-team.mjs)把名单变化发给组员。未能启动、运行失败或组长离开后仍有组员时，Main 收到一条结算通知。 |
| 哪些研究进展会唤醒 Main | Leader 用 `objective_report` 汇报可能改变原题理解或研究方向的发现、障碍和见解。课题有成员、全员待机且无在途消息或核验时，[Main 投递器](../../packages/hana-math/main-delivery.mjs)在本次待机期间通知一次。 |
| Main 已结束回复 | 活动 Goal 无人推进时，空闲 Main 可收到一次续研提示。模型报错结束当轮，保留 30 分钟进展审查和 4 小时路线审查。新汇报和定时审查都能唤醒原 Main。若宿主重置了工具，[投递前](../../packages/hana-math/project/private-results.mjs)会在原会话空闲时尝试恢复。 |
| Main 提醒未送达 | 工具暂时无法恢复或会话查询超时，Goal 和团队继续运行。下次唤醒直接处理新消息，旧汇报可在 `team status` 的 `outstanding` 中查阅。发送后回执未明时，按[事件记录](../../packages/hana-math/main-events.mjs)的 `attempts` 查迟到回执，避免重复投递。`goal status` 查调度，`team status` 的 `unconfirmedResults` 标记结算未明。 |

## 从候选到可引用的 Fact

按[提交协调器](../../packages/hana-math/research/verification.mjs)的三个入口定位最后一次已确认的结果。

- **`handleFactSubmit`：有没有送审？** `fact_submit` 新命题给 `title`、`statement` 和 `proof`，重证给 `factId` 和 `proof`，原陈述由 Core 取回。`prepare_submission` 预检通过后保存 `submissions/<submissionId>/candidate.json` 并通知控制器。`pending: true` 不是核验通过，也不阻止继续提交。
- **`verifySubmission`：有没有有效判词？** 每份候选独立启动 Verifier，可并行，不等提交者结束发言。候选原文随首条请求交付，`verifier_fact_get` 只读已验命题的正式陈述。判词看 `math_verification_report`。核验中断或缺报告时，候选直接记为 `interrupted`，跳过登记队列。原 Worker 收到提交编号和重提原证明的提示。若 Worker 也已失败，确认会话和任务结束后，尚未进入登记的候选随本轮结清，释放占用。外部 `math_project verification_reads` 按项目、运行和提交编号查[阅读证据](../../packages/hana-math/verification-read-evidence.mjs)，不能据此推断正确性。
- **`registerReview`：有没有正式登记？** 同一运行内串行调用 [Core](../../engine/src/hana_math_engine/research.py) 登记并按 `factId`、`proofId` 回读，核对命题和版本后才记 `accepted`。`correct` 但 `not-recorded` 不是已登记；`candidateSettlement` 仍在时先查 `submitting` 或 `canonical-readback`，不重复登记或提前退点。退稿长反馈由原 Worker 用 `math_material_read` 读 `reviews/<submissionId>.md`。

## 代际评估

[Director 入口](../../packages/hana-math/project/evaluation.mjs)在受理时确定项目和闭区间。每个新任务使用独立的 Evaluator 会话，只能读取该项目的原题、基座和截至终点的 Fact 及证明。以第 71–100 条为例，评估者用 `asOf: 70` 重建区间前的依赖，再查第 71–100 条和相应证明。第 1 条之前用 `asOf: 0`。[Core 合约](../../engine/CONTRACTS.md#fact-registration-order)说明旧项目和换证的处理。

连续 30 条的评估任务随首条消息提供 [ghi-scoring](../../packages/hana-math/roles/evaluator/skills/ghi-scoring/SKILL.md)。Evaluator 按整个窗口的数学增量选档、给分，通过 `evaluator_submit` 提交报告。应用记录 `scoringVersion` 和 0–100 的整数 `ghi`，代表性 Fact 限于本区间。其他长度的区间沿用定性评估。

[报告服务](../../packages/hana-math/project-report-service.mjs)按项目、区间、模型、思考档位和评分版本复用进行中或已完成的评估。旧定性报告仍可查阅，不会替代同区间的新版评分。不同区间可并行。[generation-health](../../packages/hana-math/skills/generation-health/SKILL.md) 指导 Director 分窗、说明覆盖缺口和比较研究进展。

## Worker 读取与撤权

`fact_get`、`fact_search` 和 `worker_fact_graph` 经[工具分发](../../packages/hana-math/research/run-invocation.mjs)进入以下检查。宿主调用期间归属和授权可能变化。

1. [会话绑定](../../packages/hana-math/research-bindings.mjs)用 `sessions.get` 和 `agents.list` 确认调用者、私有角色和归属。固定本次运行、会话、委派版本、Core 实例和任务。列表查询只合并尚未发出的请求。
2. 调用 Core 前并行核对私有配置、能力、当前会话工具和 Core 任务。等待结束后重新确认绑定及原委派。`sessions.get` 可能省略 `lifecycle`，会话缺失、明确非活动或 `archivedAt` 有值时均拒绝。
3. 交付前重新核对第二步的条件。`sessions.tools` 表示本轮选择。撤权后再授权也不能使旧请求生效。复核失败时不交付正文，保留本次交换。IPC 回收队列只同步核对原调用与停止状态。

改动读取路径时，用[绑定测试](../../tests/research-bindings.test.mjs)和[集成夹具](../../tests/main-goal-worker-integration.test.mjs)验证并发、归档和中途撤权。比较同一 Fact 的单读、并发读取和长证明分页。分别观察宿主调用、私池事务和整批耗时。按实际 `nextCursor` 续读，拼接后与原文逐字节核对。

## 限时研究与精炼

[运行入口](../../packages/hana-math/research/run-execution.mjs)的 `pipeline` 和 `workerTurns` 按运行范围分流。以下策略只用于对应分支：

- `math_research run` 最长 900 秒。规划 Main 的最终文本写入 `TASK.md`。限时 Worker 每轮开工及分页读取任务时核对同一工作区回执和文件摘要，最多三次作答，有提交则核验，最后由 Main 总结。运行由发起会话控制。
- [精炼分支](../../packages/hana-math/project/refinement-orchestration.mjs)由 Refiner 用 `math_team_refinement run_worker` 派工。`refinementTurns` 按任务预算和超时策略执行，首条 Fact 确认后结束该 Worker 运行，不等于分支已发布。

## 运行状态归属

[研究服务](../../packages/hana-math/research-service.mjs)只在装配时连接所需的函数。按以下顺序定位问题。

| 状态 | 写入和读取 |
|---|---|
| 已加载运行、`run.json` 与写队列 | [运行存储](../../packages/hana-math/research/run-store.mjs)按原身份读回，统一登记运行并串行落盘。[状态投影](../../packages/hana-math/research/run-view.mjs)不触碰磁盘。 |
| 项目准入与重启对账 | [历史对账](../../packages/hana-math/research/run-history.mjs)持有项目准备状态与一次性准入。[宿主任务](../../packages/hana-math/research/run-tasks.mjs)核对原任务、会话和调度。对账没有启动权限。 |
| 调度与推进 | [运行控制](../../packages/hana-math/research/run-control.mjs)把一次性启动许可放在当次内存记录上。占用状态由准入、推进、终结和实际阶段推导。[运行推进](../../packages/hana-math/research/run-execution.mjs)调度 Worker、核验与反馈，[运行时](../../packages/hana-math/research/run-runtime.mjs)管理会话及清理。 |
| 工具与提交 | [工具调用](../../packages/hana-math/research/run-invocation.mjs)核实当前权限并分发。[提交协调器](../../packages/hana-math/research/verification.mjs)独占送审尝试、预检拒绝和重试判断。单个会话只等本轮工作，运行停止要等[全部操作](../../packages/hana-math/research/primitives.mjs)。 |
| 看板与通知 | [运行观察](../../packages/hana-math/research/run-monitor.mjs)管理写入计数、历史标记和订阅。结算通知与精炼退出各发一次，历史读取不补发。 |

排查未退点时，先查原运行的登记、会话与任务回执。明确的快照超限保留判词并标为 `not-recorded`。登记结果未明时仍保留占点。Worker 运行错误和审稿结论可能同时存在，应分别读取。

## 定向回归

[派工和部分失败](../../tests/private-dispatch.test.mjs) · [收件与未明发送](../../tests/objective-inbox.test.mjs) · [Verifier 读取范围](../../tests/verifier-fact-get.test.mjs) · [连续提交、换证与撤回](../../tests/main-goal-worker-integration.test.mjs) · [Main 调度](../../tests/main-control-service.test.mjs)。
