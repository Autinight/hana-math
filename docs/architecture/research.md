# 研究运行时：从派工到证明登记

[Objective 主线](objective.md) · [授权、停止与恢复](projects.md) · [工具分发与存储](runtime.md)

排查一次委派，先从 `team assign` 的逐人回执取 `runId`，再按 `submissionId` 区分同一运行里的多份候选。`objectiveId` 标识课题，不标识某个人的某次尝试。

## 派工已受理，为什么还没开工？

1. Main 用 `main_objective` 选题，`team assign` 指定 `objectiveId` 和 `researchers`。[派工服务](../../packages/hana-math/project/private-dispatch.mjs)按授权、可接单状态和成本整批预占，再分别启动。`accepted` 不等于 `started`；`not-started` 与结果未明要分开查，不能因一人失败重派全组。
2. [首发校验](../../packages/hana-math/research/assignment.mjs)核实委派版本、工作区、会话、工具及根任务归属。新会话首次查询明确返回 `get.missing` 时仍可凭已核实的创建和绑定证据继续；查到冲突记录则拒绝。外部 `math_project doctor` 可按运行查 [workerToolFailures](../../packages/hana-math/research/worker-failures.mjs)，只保留绑定后最近 32 次工具失败。没有记录不能排除绑定前失败。
3. `team guide` 只给指定成员发指导。`team transfer` 先结清旧委派再入新组；转回原题也要核对新 `runId`。[课题记录](../../packages/hana-math/project/objective-records.mjs)的 `leaderLease` 指向当前委派，不跟随姓名。离组后职位空缺，Main 可用 `team set_leader` 另选。

## 消息去哪了？

[Worker 控制器](../../packages/hana-math/research/run-execution.mjs)的 `objectiveWorkerRound` 在同一委派内持续使用受控会话。`modelTurn` 用于匹配一次模型发言，有技术超时；普通研究不按轮数结束，登记首条 Fact 也不会退出。

| 现象 | 查哪里 |
|---|---|
| 指导已排队，Worker 没回应 | [收件箱](../../packages/hana-math/research/objective-inbox.mjs)按运行保存 `inbox`，发送前记 `sendingInput`。核验反馈优先；忙时用 `steer`，工具选择尚未对齐则留队，发言结束后用 `resume`。回执未明时不要重放。 |
| 待机仍占点、还能收信 | `research_mode standby` 把理由写入同题交流（`worker_objective_memory` 可查）并通知其他成员，暂停自主续研，不撤回委派。处理来信不等于恢复自主研究；`research_mode resume` 才清除待机原因。 |
| Main 没收到个人动态 | [团队投递](../../packages/hana-math/project/objective-team.mjs)把同题交流和新登记成果发给同题其他成员；Leader 用 `objective_report` 向 Main 汇报。课题有成员、全员待机且无在途消息或核验时，[Main 投递器](../../packages/hana-math/main-delivery.mjs)在本次待机期间通知一次。 |
| Main 已结束回复 | 活动 Goal 无人推进时，空闲 Main 可收到一次续研提示；另有 30 分钟进展审查和 4 小时路线审查。`goal status` 查当前人员、点数和调度，`team status` 另查 `outstanding` 与 `unconfirmedResults`。按[事件记录](../../packages/hana-math/main-events.mjs)的 `attempts` 查迟到回执，受理不证明已读。 |

## 从候选到可引用的 Fact

按[提交协调器](../../packages/hana-math/research/verification.mjs)的三个入口区分故障：

- **`handleFactSubmit`：有没有送审？** `fact_submit` 新命题给 `title`、`statement` 和 `proof`，重证给 `factId` 和 `proof`，原陈述由 Core 取回。`prepare_submission` 预检通过后保存 `submissions/<submissionId>/candidate.json` 并通知控制器。`pending: true` 不是核验通过，也不阻止继续提交。
- **`verifySubmission`：有没有有效判词？** 每份候选独立启动 Verifier，可并行，不等提交者结束发言。候选原文随首条请求交付，`verifier_fact_get` 只读已验命题的正式陈述。判词看 `math_verification_report`，中断或缺报告不是 `wrong`。外部 `math_project verification_reads` 按项目、运行和提交编号查[阅读证据](../../packages/hana-math/verification-read-evidence.mjs)，不能据此推断正确性。
- **`registerReview`：有没有正式登记？** 同一运行内串行调用 [Core](../../engine/src/hana_math_engine/research.py) 登记并按 `factId`、`proofId` 回读，核对命题和版本后才记 `accepted`。`correct` 但 `not-recorded` 不是已登记；`candidateSettlement` 仍在时先查 `submitting` 或 `canonical-readback`，不重复登记或提前退点。退稿长反馈由原 Worker 用 `math_material_read` 读 `reviews/<submissionId>.md`。

## 私池 Worker 读取成本

### 读取授权边界

[工具调用](../../packages/hana-math/research/run-invocation.mjs)对已绑定的私池 Worker 分三步处理 `fact_get`，Objective 的 `fact_search`、`worker_fact_graph` 也走这条路径。

1. **准入。** [绑定服务](../../packages/hana-math/research-bindings.mjs)用 `sessions.get` 和 `agents.list` 确认调用者、私有角色和归属。[运行时](../../packages/hana-math/research/run-runtime.mjs)固定原运行、会话、委派版本、Core 实例和任务。列表请求只在发往宿主前合并，后来的检查不能借用已发出的请求。
2. **调用 Core 前。** 并行核对[私有配置](../../packages/hana-math/researcher-host.mjs)（`agents.profile`、`agents.config`）、能力、当前会话工具及 Core 任务。再查一次绑定，防止期间换人或失权，最后核对[原委派](../../packages/hana-math/research/assignment.mjs)。不在准入时提前重复读台账。
3. **交付前。** 重新执行第 2 步，不能沿用调用前的授权。检查当前工具用 `sessions.tools`，不把下一轮工具选择当作本轮授权。复核失败不交付正文、不回收本次交换。进入 IPC 回收队列后只同步核对原调用与停止状态，不在队列内等待宿主。

两次配置查询都由紧随其后的绑定检查确认同一个 Agent，不再各自前后另查一次列表。独立配置检查、准备实例及发送消息仍完整核对归属。读取不授予写权限；[课题笔记和汇报](../../packages/hana-math/project/objective-records.mjs)仍在团队事务中按现任 `leaderLease` 判断。

**会话归档。** Hana Server 1.6.74-beta 的 `session:get` 从活动会话列表中匹配，可能省略 `lifecycle`。在隔离 Server 上分别新建普通会话和分离会话，归档后均从活动列表移入归档列表，恢复后移回。[单会话检查](../../packages/hana-math/research-session-info.mjs)拒绝查不到的会话、非活动的 `lifecycle` 或非空的 `archivedAt`。App 不拉取完整列表，宿主内部仍可能遍历会话。

私池工具的交付拦截由合成 Host 接真实 Core 验证。增加归档检查前后各复测 3 轮，单读和四读同发分别保持 18 和 66 次 SDK 调用，均未调用 `sessions.list`。

### 读取成本对照

**3.1 基线 → 3.2 复测（2026-12-26，2.0.24 工作树）。** macOS arm64、Node 26.13.1、Python 3.12.14。[集成夹具](../../tests/main-goal-worker-integration.test.mjs)由合成 Host 和脚本化模型派工、送审并登记一条 Fact。原 Worker 在同一会话通过[正式工具](../../packages/hana-math/research-tools.mjs)读取，每次启动真实 Python Core。每组预热一次，轮换顺序测 20 轮，前后各 240 次成功读取。

| 同一 Fact 的读取方式 | SDK 调用 | 其中 `agents.list` | 委派事务 | 整批 ms | 单请求 ms |
|---|---:|---:|---:|---:|---:|
| 82 B 陈述，单读 | 22 → 18 | 7 → 3 | 3 → 2 | 71.97 → 68.06 | 71.97 → 68.06 |
| 同一陈述，串行 4 次 | 88 → 72 | 28 → 12 | 12 → 8 | 288.96 → 272.52 | 71.80 → 67.98 |
| 同一陈述，同时发起 4 次 | 85 → 66 | 25 → 6 | 12 → 8 | 186.33 → 182.94 | 133.90 → 129.40 |
| 72 KiB 证明，依次读完 3 页 | 66 → 54 | 21 → 9 | 9 → 6 | 219.15 → 209.51 | 72.85 → 69.42 |

全局复核在匹配 SDK 的隔离副本中再测 20 轮。首轮预热时运行记录的 `sessions` 尚在更新，该轮不计入对照。随后 240 次读取的 SDK 调用、`agents.list` 与私池索引读取次数均与右列一致。72 KiB 证明分三页读回，拼接后与原文逐字节相同。预热后运行记录和私池索引内容未变，撤回后占点全退。

计数为每批实测值，20 轮一致。单读现有 16 次授权相关调用，另有 `runtime.start`、`runtime.get` 各一次。[私池事务](../../packages/hana-math/private-pool.mjs)各读一次索引，无提交，不计入 SDK。整批用时从首个 `execute` 进入算到最后一个返回，表中为中位数，不累加并发耗时。单读的 `lookup`（含调度、进程启动和结果读取）中位数也从 70.45 降到 66.91 ms；逐次扣除 `lookup` 后的中位数从 1.49 降到 1.18 ms。不能把总用时差都归因于授权改动。

- **并发。** 同发四读原先只有准入合并 3 次，改后准入和 Core 前各合并 3 次。另用短证明、不改 App 模块对照 3 轮：上一次进入 `runtime.start` 才发下一次，列表查询为 28 → 12 次，索引打开 12 → 8 次，运行时在途峰值均为 3。
- **翻页。** 逐页传回实返 `nextCursor`，每页都走完整检查。正文三段为 32,298、32,380、9,050 字节，版本一致、偏移连续，末页 `hasMore: false`、`nextCursor: null`。拼接后与原文逐字节一致。读取前后私池与运行记录不变，撤回后退点。
- **延迟对照。** 另各测 20 轮，只给每次 `agents.list` 加 5 ms 定时等待。单读 114.80 → 86.17 ms，四读同发查列表 21–22 → 6 次。SDK 次数不是实机 IPC 消息数，模拟延迟也不代表实际 Host 耗时。

**权限验收。** [并发绑定测试](../../tests/research-bindings.test.mjs)覆盖发出前合并、旧查询未返回时失属、归档标记冲突及恢复重试。双人集成测试按现行登记回执和 `verifier_fact_get` 核对原文与阅读审计。模拟 Core 成功后会话消失、`sessions.tools` 报错或移除工具，确认拒绝、脱敏、保留交换及恢复后重试。独立合成验收还覆盖配置读取中 Agent 退役、Core 返回后撤权立即重授、旧 Leader 写入途中换任。原请求不能借用新权限。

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

**4.1 复核，2026-12-26。** Node 26 的 21 个相关文件共 1,070 项通过。原先未通过的 12 个[联合场景](../../tests/main-goal-worker-integration.test.mjs)均已走通。首发改在 `sessions.get` 注入缺失和冲突，审稿读取走 `verifier_fact_get`。明确的快照超限保留判词并标成 `not-recorded`，结果未明时继续阻止退点。Objective 可以连续送审，撤回后禁止追加，限时和精炼保留单次准入。Worker 错误与审稿同时到达时保留两份证据。私池实例创建超时先按原 ID 查证，明确拒绝且确认不存在时允许重试。

合成 Host 和脚本角色使用真实 Python Core。匹配发行包的离线 Pi 核对 557 字符题面的首发和读回。隔离 Host 1.6.74-beta 配同版 SDK 加载后端并完成六页握手。未调用真实模型。

## 按改动选回归

[派工和部分失败](../../tests/private-dispatch.test.mjs) · [收件与未明发送](../../tests/objective-inbox.test.mjs) · [Verifier 读取范围](../../tests/verifier-fact-get.test.mjs) · [连续提交、换证与撤回](../../tests/main-goal-worker-integration.test.mjs) · [Main 调度](../../tests/main-control-service.test.mjs)。
