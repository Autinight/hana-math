# 研究运行时：从派工到交卷

[文档索引](../README.md) · [开发与验证](../development.md)

Verifier 判断候选是否正确，Core 登记可引用的 Fact，Main 判断这些 Fact 是否完成里程碑。Worker 交卷不替代其中任何一步。下文的 `shared/`、`workers/` 均相对 App 数据目录中的 `context/projects/<projectId>/`。

## Main 派工后，谁启动下一轮？

[工具分发](../../packages/hana-math/research-tools.mjs)按[会话角色与运行模式](../../packages/hana-math/research-bindings.mjs)选择声明。实际轮次由 [pipeline 与 workerTurns](../../packages/hana-math/research/run-execution.mjs)安排。

**私有项目。** [派工服务](../../packages/hana-math/project/private-dispatch.mjs)在 `math_team_main status` 中按授权列出罗马名、职责、点数和可用状态。`spawn` 把一份完整委托交给指定成员。提交时重验当前 Main、Goal 代次、成员资格、所选配置、指定子目标和可用点数。相同凭据和参数返回原请求结果，冲突请求不会再占点。启动未决时保留预占，查询原尝试。待审、终止请求和清理中都不能提前归还点数。

[首发校验](../../packages/hana-math/research/assignment.mjs)比对任务、工作区回执、授权者和实际接收会话。`workers/<稳定身份>/TASK.md` 与首轮收到的委托对应。普通 `steer` 是建议，`reassign: true` 搭配完整正文才申请改派。[切换](../../packages/hana-math/research/directions.mjs)等待当前工具和待审候选到达可切换点。只有确认换题才推进委托版本并新开会话。旧反馈、交卷、停止和私人笔记均按原归属处理。

**旧槽位项目。** Main 用 `math_assign` 保存任务，另调 `math_project_main start` 启动。多槽位明确给出 `workerId`。旧项目保留原工作区、槽位和轮次策略。可通过 [Worker 上下文](../../packages/hana-math/worker-context.mjs)校对任务。项目记录保存在 `research/projects/<projectId>/project.json`，运行状态、候选、已验编号和交卷记录在 `research/runs/<runId>/run.json`。

**限时研究。** `math_research run` 最长 900 秒。规划 Main 用 `math_timed_assign` 确定一份委托。随后最多三轮 Worker。三类交卷一经登记，不再开新轮，待在途工具和核验结清后进入一次总结。总结收到原交卷及已验编号，不能重新派工。没有成功交卷时沿用轮次上限，停止、超时和异常清理各自保留原结果。

## 从候选到可引用的 Fact

1. [提交协调器](../../packages/hana-math/research/verification.mjs)只允许同一 Worker 会话有一份待审的 `fact_submit`。Core 的 `prepare_submission` 做预检并固定候选和前驱摘要。预检拒绝可当轮修订；通过后在运行目录保存 `submissions/<submissionId>/candidate.json`，返回 `pending`，Worker 应结束本次发言。
2. 私池收到待审回执后拒绝本轮新的 App 工具调用。已受理操作排空后即可核验，不必等待 Worker 最后一句。Hana Server 1.6.60-beta 没有公开的正常强制收轮接口，原生联网工具也不经过 App 准入。原会话仍须正常结束发言，不能用 `abort` 冒充完成。每份候选独立冷启动 Verifier，送入命题、证明和前驱定位。判定只认 `math_verification_report` 写下的报告，不从结束语猜测。缺报告、异常结束均不放行。`wrong` 必须有问题和修订建议；`unresolved` 是问题分类，不是第三种判定。
3. [Core](../../engine/src/hana_math_engine/research.py) 在正式 `fact_submit` 时重验报告、候选与上下文摘要、前驱快照。前驱变动或撤销要拒绝。只有 `correct` 才能写入项目的 `shared/fact_graph/facts/`。协调器回读正文确认编号后，才将候选记为 `accepted`、清除 `candidateSettlement` 并发出项目事件。写入结果不明时，不能按成功恢复 Worker 会话。

[退稿反馈](../../packages/hana-math/verification-report.mjs)保留实际问题和修订建议。`reason` 可以省略或为 `null`。报告过长时按 `submissionId` 在本人上下文分段读回。候选证明和独立目标覆盖使用不同的工具声明。覆盖核验仅使用指定的三份材料，不继承候选 Worker 会话。

[命题提取](../../engine/src/hana_math_engine/core/factgraph.py)和 [App 正文读取](../../packages/hana-math/fact-sections.mjs)保留命题和证明内部的小标题。`fact_search` 返回完整命题与可复访编号。`fact_get` 首调即有正文，长文按同一版本的字节区间续读。Main 可通过 `fact_pruned_search` 按完整编号直读归档证明，不会恢复或修改事实。

## 交卷和 Beat 分开确认

`math_worker_handoff` 拒绝待审中交卷。三种状态都要摘要；`completed` 必须附事实编号，`blocked`、`needs_split` 可省。所附编号都查撤销记录和事实文件；无事实目录时回查本次已验编号。不要求由本人证明，也不检查是否足以解题。

私池普通和精炼 Worker 在首条 Fact 登记、回读确认后不再续答。尚未执行的改派记为未送达，后续工作须重新派工。退稿则在原发言正常结束后按原委托处理反馈。普通项目立即向 Main 报告 `fact_accepted`，[结算](../../packages/hana-math/project/private-results.mjs)按同一运行和 Fact 编号查漏，不另报无交卷退出。精炼只通知分支协调者。点数仍等在途操作、会话、Core 和根任务全部结清才归还。登记不自动解决子目标或 Goal。

[私池交付器](../../packages/hana-math/main-delivery.mjs)按实际事件保存需要送达的内容。忙碌时保留独立交卷，受理结果不明时不盲发。[定期审查](../../packages/hana-math/main-control-service.mjs)按 30 分钟和 4 小时的原锚点到期。Main 可自然结束当前回复。`math_team_goal acknowledge` 必须明确指定 `goalId`、`generation` 和完成的实际到期点。新进展、模式变化、换任都不清除审查。旧项目保留 `math_goal_main wait` 和原有自动续行控制。

## 记忆可见性与折叠

[受限材料](../../packages/hana-math/material-read.mjs)按角色、工作区与任务提供。普通 Worker 用 `math_local_memory`，限时和精炼 Worker 分别用 `math_timed_memory` 和 `math_branch_memory`。同一研究员跨项目不共享私人笔记。`search` 只定位命中，`read` 的目录偏移与单篇继续位置分开。`gm_recent` 翻共享目录，`gm_search` 检索正文，`gm_get` 用完整编号读回。`verification` 为审计记录，模型不能代写。

[子目标](../../engine/src/hana_math_engine/subgoal.py)独立存于 `shared/subgoals.json`。依赖不得成环。普通 Worker 用 `math_subgoal_read` 只读。写 `gm_add` 时默认挂接当前委托的子目标，也可明确指定或用 `null` 解除。交卷以本次委托为准。

[图导航](../../engine/src/hana_math_engine/graph_nav.py)按可见范围生成事实和子目标。`fact_graph_map` 与 `fact_closure` 默认取 `structure`，`full` 直接取完整记录。`graph_neighbors` 按视角和正整数半径遍历。普通持久 Worker 可只读闭包和两组末端的差异，精炼与限时 Worker 不获得这两项能力。`fact_diff` 保留差异统计和截断提示。

Main 用 `solve` 关联活跃 Fact，或用 `abandon` 说明换路原因。`solved` 和 `abandoned` 默认折叠关联笔记，`delegated` 不折叠。分别设 `include_folded`、`include_verified` 为真可查折叠项、已验项，按编号仍可直读。`reopen` 恢复展示；撤销命中结项事实会自动重开。剪枝不同：可迁移引用，结项依据被剪空则转为放弃。

## 下钻：种子进子图，哪些事实回母图？

[下钻服务](../../packages/hana-math/project/subprojects.mjs)要求母 Goal 与目标均活跃，深度限一层，同时最多三个，准备中和暂停也占位。累计第 25 个只触发提醒。私池下钻显式指定父题授权内的子集，父子共用 Capacity。子题 Main 只有本地子目标动作。`delegate` 先把 `dependsOnFactIds` 和 `extraSeedFactIds` 指定的事实连同术语表交给子项目，再标记委派、启动独立子 Goal、解除母槽位绑定。`subproject_abort` 默认收回为活跃，也可放弃。

[种子与导入](../../engine/src/hana_math_engine/subproject.py)有两条不同边界：

- 下钻种子保留编号，在子图中作为无前驱的只读根，摘要记入 `shared/fact_graph/seeds.json`。不同于[换代](../../packages/hana-math/project/succession.mjs)的 `seed_mount_closure`：后者保留整张前驱图，局部失效会阻断引用受影响前驱，不回写来源。
- `subproject_merge` 不重审。子图导出所选结论的闭包，母图核对委派对象、包和事实哈希、拓扑及术语冲突。只复查闭包实际用到的母图种子，撤销、缺失或漂移均拒绝。默认 `encapsulated` 只导入所选结论，前驱可含种子和其他入选结论；`closure` 才展开辅助事实。母图重算编号，在 `shared/fact_graph/imports.json` 记映射和闭包摘要，用新编号结项。旧设计的“一两条”不是硬限，可选 1–64 条。

## 按改动选回归

- [派工与改派](../../tests/subgoal-phase2b.test.mjs)核对读取和自动挂接同步变化；[图导航](../../engine/tests/test_graph_nav_phase2c.py)查折叠、直读与重开。
- [研究服务](../../tests/research-service.test.mjs)查预检、同会话反馈和写后回读；[交卷事件](../../tests/worker-handoff-and-events.test.mjs)查假编号、忙时缓存和提前唤醒；[节拍](../../tests/main-control-service.test.mjs)查过期确认不能清掉新到期点。
- [下钻生命周期](../../tests/subproject-phase3.test.mjs)查并发占位；[导入校验](../../engine/tests/test_subproject_phase3a.py)查篡改拒绝、两种导入及级联撤销；[闭包种子](../../engine/tests/test_closure_seeds_phase1b.py)查依赖保留和本地失效。
- [私池派工](../../tests/private-dispatch.test.mjs)核对点数、重复请求、授权和停止。用 [Main 与 Worker 联调](../../tests/main-goal-worker-integration.test.mjs)对照委托换版、中途事实、交卷、延迟停止和重启。
- [长回复](../../tests/complete-read-pages.test.mjs)覆盖不同角色读回、范围与版本变化、原文转义和片段顺序。
