# 研究运行时：从派工到交卷

[文档索引](../README.md) · [开发与验证](../development.md)

Verifier 判断候选是否正确，Core 登记可引用的 Fact，Main 判断这些 Fact 是否完成里程碑。Worker 交卷不替代其中任何一步。下文的 `shared/`、`workers/` 均相对 App 数据目录中的 `context/projects/<projectId>/`。

## Main 派工后，谁启动下一轮？

[工具分发](../../packages/hana-math/research-tools.mjs)按会话分流。同名 `math_assign` 在持久项目中走 Project，在限时研究中走单次 run。排查轮次看 [run-execution.mjs](../../packages/hana-math/research/run-execution.mjs) 的 `pipeline` 和 `workerTurns`，不要只看轮数。

**持久项目。** Main 用 `math_assign` 写任务，另调 `math_project_main start` 启动。多槽位须指定 `workerId`。如需绑定里程碑，先用 `math_subgoal` 规划；[派工服务](../../packages/hana-math/project/worker-slots.mjs)查验指定节点存在且为 `active`，允许多人研究同一节点。槽位须启用，启动还要求派工已确认、同槽上次运行已结清。

- `research/projects/<projectId>/project.json` 记槽位、派工摘要和运行编号。正文在 `workers/<workerId>/TASK.md`。首轮消息引导取题，不内嵌任务；[读派工](../../packages/hana-math/worker-context.mjs)会对照 `project-workspace.json` 核对身份和正文哈希。
- `research/runs/<runId>/run.json` 记轮次、候选、已验编号和交卷。新项目按[轮次策略](../../packages/hana-math/worker-policy.mjs)走 `researchTurns`，默认不限轮、每轮 4 小时、间隔 5 秒、连续失败 5 次停。无策略的旧项目仍限三轮。两者均在当前数学轮内恢复同一 Worker 会话收取核验反馈，交卷后不再开下一轮。

**限时研究。** `math_research run` 总计最多 900 秒。Main 在规划轮只派一份 `task`，随后最多三轮 Worker，各开新会话，反馈带到下一轮；最后 Main 总结一次。可管理本地子目标，不能下钻。**已知缺陷**：限时分支不检查 `handoffRequested`；首轮成功交卷仍会跑满三轮，总结提示只列已验编号，不带交卷摘要。[使用说明](../../packages/hana-math/README.md)所说的“秒停”不能套到这里。

## 从候选到可引用的 Fact

1. [提交协调器](../../packages/hana-math/research/verification.mjs)只允许同一 Worker 会话有一份待审的 `fact_submit`。Core 的 `prepare_submission` 做预检并固定候选和前驱摘要。预检拒绝可当轮修订；通过后在运行目录保存 `submissions/<submissionId>/candidate.json`，返回 `pending`，Worker 应结束本次发言。
2. 每份候选独立冷启动 Verifier，送入命题、证明和前驱定位。判定只认 `math_verification_report` 写下的报告，不从结束语猜测。缺报告、异常结束均不放行。`wrong` 必须有问题和修订建议；`unresolved` 是问题分类，不是第三种判定。
3. [Core](../../engine/src/hana_math_engine/research.py) 在正式 `fact_submit` 时重验报告、候选与上下文摘要、前驱快照。前驱变动或撤销要拒绝。只有 `correct` 才能写入项目的 `shared/fact_graph/facts/`。协调器回读正文确认编号后，才将候选记为 `accepted`、清除 `candidateSettlement` 并发出项目事件。写入结果不明时，不能按成功恢复 Worker 会话。

**退稿时可能只收到修订建议。** [反馈组装](../../packages/hana-math/verification-report.mjs)仅在至少一项有 `reason` 时附报告，超长还会压缩。全部省略或填 `null` 时，退稿回执仍有修订建议，却缺具体问题；原报告仍在。

**搜索结果丢条件。** [命题提取](../../engine/src/hana_math_engine/core/factgraph.py)的 `statement_of` 遇到内部 `## Hypotheses` 就截断，连短命题也受影响。`fact_search`、`fact_frontier` 和 `fact_pruned_search` 都用到它。活跃事实以 `fact_get` 的 Markdown 为准，长文按游标读完。

## 交卷和 Beat 分开确认

`math_worker_handoff` 拒绝待审中交卷。三种状态都要摘要；`completed` 必须附事实编号，`blocked`、`needs_split` 可省。所附编号都查撤销记录和事实文件；无事实目录时回查本次已验编号。不要求由本人证明，也不检查是否足以解题。

持久项目在入图确认后即可发 `fact_accepted`，无需等交卷。[运行存储](../../packages/hana-math/research/run-store.mjs)的 `releaseCoordinator` 则等运行结束并释放资源才发 `worker_handoff`，未交卷、未请求停止而正常结束或失败时发 `worker_exited`。[Project](../../packages/hana-math/project-service.mjs)把事件转给 [Main 控制器](../../packages/hana-math/main-control-service.mjs)：

- 事件按槽位和类型合并，内存队列最多 16 项。Main 忙时先缓存，调用 `wait` 后可在 `agent_end` 触发补送。已在等待时，交卷或退出合并窗口为 3 秒，事实获验为 45 秒，交卷可提前唤醒。事件唤醒有 20 秒冷却，受自动续跑预算约束。提示只给短编号和摘要节选。
- 纯事件不产生 Beat。30 分钟调度、4 小时审计的到期点另存于 `research/main-controls/<projectId>.json`。有到期项时，Main 须用 `math_goal_main acknowledge` 对准 Goal、代次和到期时刻，才可 `wait`。宿主受理、发言结束都不算确认。[子目标诊断](../../packages/hana-math/subgoal-telemetry.mjs)提示闲置、过期绑定等，不自动结项。

## 记忆可见性与折叠

按[角色工具表](../../packages/hana-math/research-bindings.mjs)，`math_local_memory` 只给 Worker。任务目录的 `local_memory/` 在持久项目按槽位跨运行保留，限时任务按 run 隔离。退稿时 Core 尽力写一份私有短反馈。`math_worker_context` 除派工外可查最新指导及术语。Verifier 没有共享记忆或子目标工具。

[共享记忆](../../engine/src/hana_math_engine/memory.py)在 `shared/global_memory/`。`gm_search`、`gm_recent` 返回摘要，`gm_get` 按编号读全文。当前超出单次返回上限时会整条拒绝；[分段读回](../design/research-tools.md#读回一份长研究笔记)仍是设计目标。`verification` 只作审计；`plan` 已退场，路线建议写 `direction`。指导 `master_guidance` 和综述 `elaboration` 各只检索最新一条，不随子目标折叠。已验候选关联的有效 `source_id` 标为 `verified`，默认隐藏。

[子目标](../../engine/src/hana_math_engine/subgoal.py)独立存于 `shared/subgoals.json`，只建无环依赖，不嵌套。Worker 用 `math_subgoal_read` 只读。[图导航](../../engine/src/hana_math_engine/graph_nav.py)的 `fact_graph_map` 叠加事实和子目标，`graph_neighbors` 从任一种节点查一至两跳。普通 Worker 还不能用 `fact_closure`、`fact_diff`。

Worker 写 `gm_add` 时，[自动挂接逻辑](../../packages/hana-math/research/primitives.mjs)按当前工作区绑定补 `links.subgoal`，交卷则沿用运行启动时的子目标。显式 `sg-*` 只校验格式，`null` 取消挂接。绑定不限制读取，其他支线仍可检索。

Main 用 `solve` 关联活跃 Fact，或用 `abandon` 说明换路原因。`solved` 和 `abandoned` 默认折叠关联笔记，`delegated` 不折叠。分别设 `include_folded`、`include_verified` 为真可查折叠项、已验项，按编号仍可直读。`reopen` 恢复展示；撤销命中结项事实会自动重开。剪枝不同：可迁移引用，结项依据被剪空则转为放弃。

## 下钻：种子进子图，哪些事实回母图？

[下钻服务](../../packages/hana-math/project/subprojects.mjs)要求母 Goal 与目标均活跃，深度限一层，同时最多三个，准备中和暂停也占位。累计第 25 个只触发提醒。`delegate` 先把 `dependsOnFactIds` 和 `extraSeedFactIds` 指定的事实连同术语表交给子项目，再标记委派、启动独立子 Goal、解除母槽位绑定。`subproject_abort` 默认收回为活跃，也可放弃。

[种子与导入](../../engine/src/hana_math_engine/subproject.py)有两条不同边界：

- 下钻种子保留编号，在子图中作为无前驱的只读根，摘要记入 `shared/fact_graph/seeds.json`。不同于[换代](../../packages/hana-math/project/succession.mjs)的 `seed_mount_closure`：后者保留整张前驱图，局部失效会阻断引用受影响前驱，不回写来源。
- `subproject_merge` 不重审。子图导出所选结论的闭包，母图核对委派对象、包和事实哈希、拓扑及术语冲突。只复查闭包实际用到的母图种子，撤销、缺失或漂移均拒绝。默认 `encapsulated` 只导入所选结论，前驱可含种子和其他入选结论；`closure` 才展开辅助事实。母图重算编号，在 `shared/fact_graph/imports.json` 记映射和闭包摘要，用新编号结项。旧设计的“一两条”不是硬限，可选 1–64 条。

## 按改动选回归

- [派工与改派](../../tests/subgoal-phase2b.test.mjs)核对读取和自动挂接同步变化；[图导航](../../engine/tests/test_graph_nav_phase2c.py)查折叠、直读与重开。
- [研究服务](../../tests/research-service.test.mjs)查预检、同会话反馈和写后回读；[交卷事件](../../tests/worker-handoff-and-events.test.mjs)查假编号、忙时缓存和提前唤醒；[节拍](../../tests/main-control-service.test.mjs)查过期确认不能清掉新到期点。
- [下钻生命周期](../../tests/subproject-phase3.test.mjs)查并发占位；[导入校验](../../engine/tests/test_subproject_phase3a.py)查篡改拒绝、两种导入及级联撤销；[闭包种子](../../engine/tests/test_closure_seeds_phase1b.py)查依赖保留和本地失效。

[私有 Worker 池](../design/private-worker-pool.md)与[上下文交付改造](../design/context-delivery.md)是设计稿，尚未实施。复测上述缺陷时，分别统计限时首轮交卷后的实际轮数、对比有无分类的退稿消息、用含内部标题的短命题对照全文。
