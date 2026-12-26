# 共享运行时：从工具调用到写入回执

[开发与验证](../development.md) · [Objective 主线](objective.md) · [项目恢复](projects.md) · [Worker 与核验](research.md)

Host 管会话、任务和实际工具选择；App 管身份绑定、委派和投递；Python Core 校验证明依赖并写事实图。排错先定位最后一份已确认的回执。工具注册、会话可见、调用获准和数据写入是四件事。

## 工具已注册，为什么还不能用？

[App 入口](../../packages/hana-math/index.js)先注册工具、路由和任务处理器，再由 [bootstrap](../../packages/hana-math/bootstrap.mjs) 异步装配服务。装配期间，业务工具调用立即被拒绝，不排队。合法的 `math_context status` 在拒绝时返回 `details.readiness`，成功时返回 [`details.result.readiness`](../../packages/hana-math/math-context-tool.mjs)。

`readiness` 只含 `state` 和 `ready`。正常阶段依次为 `registering`、`preparing`、`activating-goals`、`ready`；失败或关闭时为 `failed` 或 `disposed`。只有 `state: 'ready'` 才能接收新的业务调用。它不表示某个项目已恢复，也不报告历史运行数量。

## 启动与首次访问

App 和测试夹具共用一条按需加载路径。启动不扫描或清理历史运行，不自动续研。**未加载不等于没有历史**，也不能据此确认空闲或释放占点。

| 范围 | 启动时 | 首次需要时 |
|---|---|---|
| [项目](../../packages/hana-math/project/store.mjs)与 [Goal](../../packages/hana-math/main-control-service.mjs) | 逐项读取 `project.json`，核对谱系；只索引已登记项目的 Goal 日志名。 | 授权后加载项目的 Core 记录和论文目标。需要调度状态时读取对应 Goal 正文；旧闹钟不能借此唤醒 Main。项目列表或看板目录可能涉及多项。 |
| [研究运行](../../packages/hana-math/research/run-store.mjs) | 注册处理器，不枚举旧运行。 | 按原身份读取目标记录。项目派工核对[项目索引和运行引用](../../packages/hana-math/research-prior-scope.mjs)，每次派工单独准入。普通历史读取不签发或替换准入。 |
| [探针](../../packages/hana-math/context-probe.mjs) | 目录准备成功才交付服务，不遍历旧记录。 | `probe_status` 只读指定记录。`probe_stop` 核对原会话和任务，未确认时保留待清理状态。 |
| [进展报告](../../packages/hana-math/project-report-service.mjs) | 不读旧项目报告目录。 | 首次授权操作读取该项目的报告元数据，取结果时再核对正文。损坏记录按报告隔离；目录或元数据 I/O 失败不表示记录缺失，下一次操作重试。历史任务未结清时用 `summary_stop` 核对，不自动重启 Writer。 |
| [研究看板](../../packages/hana-math/project/workspace-dashboard.mjs) | 读取[快照清单](../../packages/hana-math/workspace-snapshot-archive.mjs)，已发布时校验各面板。 | 跟踪选择不是授权。恢复已保存的视图前核对归属，再准备所选项目的详情、Goal 和运行。 |

[看板历史标记](../../packages/hana-math/research/run-monitor.mjs)要求项目已准备，且调用方给出的运行集合与项目记录完全一致。只读过单个 Worker、未提供集合或有未确认的共享写入时，不能签发标记。只有明确核实没有运行，才能使用空集合 `[]`。看板发现和选择项目时可准备历史；读取面板不能顺带补齐缺失的授权范围。

[多页面跟踪](../../tests/project-dashboard-catalog.test.mjs)：撤销跟踪时，该项目在各页面手选视图的旧 `generation` 立即失效。在途读取交付前确认仍是原视图。重新授权后，即使页面在此期间没有刷新，也要重新获取 `current`；其他项目的视图不受影响。

[退出清理](../../packages/hana-math/project-service.mjs)分别检查本进程创建的项目和本进程启动的 Worker。重启后在旧项目上派工，只处理新运行，不接管旧建项任务。未打开的历史报告可能仍有 Writer 要核对；退出可报告 `summaryWriterCleanupPending`，不会为了清除此标志而扫描旧项目。

`math_research run` 和 `set_tool_mode` 需要核对共享协调器的历史和相关任务终态。这一步不在 App 启动或项目派工时执行。[自然结束证据](../../packages/hana-math/research/primitives.mjs)按会话类型核实：限时研究每轮开新会话，正常完成不产生中止回执；项目 Worker 还须有受控轮次及结束记录。原会话可以读回已结清的结果，不能接管历史运行。

### 启动回归

- [真实入口](../../tests/math-bootstrap.test.mjs)核对各阶段的状态回执和实际文件、Host 调用。轮询不放行业务，旧闹钟不恢复研究。[双项目集成](../../tests/main-goal-worker-integration.test.mjs)在 A 的损坏日志读取受阻时完成 B 的建项、派工、停止和退点，再验证 A 报错及修复后读回。
- [运行历史](../../tests/research-service.test.mjs)在 60 和 600 条旧运行下检查冷启动和新项目派工不读取旧日志、不查询旧资源。损坏日志按项目报错，原件不变。终态核对超时只在对应运行的状态和诊断里显示 `CONTROL_TIMEOUT`，重试确认后清除。普通读取不能代替准入核验或[定向对账](../../tests/over-defensive-unit1.test.mjs)。[Goal](../../tests/main-control-service.test.mjs)另验显式恢复、停止范围与审查期限。
- [探针](../../tests/context-probe.test.mjs)、[报告](../../tests/human-summary.test.mjs)和[看板](../../tests/workspace-deferred-history.test.mjs)分别验证定向停止、归档读回和跟踪授权。[快照标记](../../tests/dashboard-terminal-events.test.mjs)用现行送审入口验证重启读回；私有写入不改变共享标记由[写入台账](../../tests/research-dashboard-writes.test.mjs)直接验证，不依赖旧的分支记忆工具。

## 改一个工具动作，沿调用顺序检查

1. **声明。** [研究注册器](../../packages/hana-math/research-tools.mjs)的 `registerMathResearch` 依据[工具声明与示例](../../packages/hana-math/research/tool-declarations.mjs)分开注册 [Objective 声明](../../packages/hana-math/objective-tools.mjs)、外部项目控制和精炼等入口。`objectiveToolNames` 按角色选名；`objectiveOperation` 转成内部操作名。不要把内部名或[注册目录](../prompts/catalog.md)当作会话工具集。
2. **选用。** 对照 [Main](../../packages/hana-math/project-main-session.mjs) 或[研究会话](../../packages/hana-math/research-sessions.mjs)的请求与 Host 回读的 `toolNames`、`pendingToolNames`。`next-turn` 不是当前已生效。核对 [UNSAFE_TOOLS](../../packages/hana-math/prepared-tool-selection.mjs) 排除项，不靠放开工具绕过选择失败。
3. **分发。** 先查 Host 收到的原始参数和发布的 Schema。进入 `execute` 后分离宿主上下文；Objective 走 `objectiveInput`，不经通用别名归一化。按运行绑定和角色分到 `researchService.invoke`、`projects.invokeRefiner` 或 `projects.invokeObjective`。`math_project` 使用普通 Schema，精炼动作发布严格 Schema，可空键仍须出现。
4. **授权。** [外部调用](../../packages/hana-math/project/access.mjs)按当前 `sessionPath` 向 Host 核实会话与归属；[研究绑定](../../packages/hana-math/research-bindings.mjs)另查活动运行、角色和工作区。工具名不能授予 Leader 职务。`callToken` 只用于本次授权，后续查 Host 任务用 `taskId`。

没有调用记录时先看 Host 是否在 `execute` 前拒绝。`math_context tool_metrics` 只提供[脱敏统计](../../packages/hana-math/tool-metrics.mjs)。续读失败时对照 [App 分页](../../packages/hana-math/read-pages.mjs)和 [Core 查询](../../engine/src/hana_math_engine/research.py)：核对身份、查询和结果版本，不把不同版本拼成一份正文。

[参数层](../../packages/hana-math/research/tool-input.mjs)按动作校验普通工具的输入。[结果层](../../packages/hana-math/research/tool-replies.mjs)构造对外摘要。[交付层](../../packages/hana-math/research/tool-delivery.mjs)独占同名文件写入、暂存中的请求与会话回执。复用时核对磁盘原件和身份，成功写文件不能代替 Host 暂存回执。

## 状态不一致，以哪份记录为准？

以下路径相对 `sdk.dataDir`，用于定位合成场景中的记录。看板和历史回执不是新的写入依据。

| 要确认的事实 | 记录与维护入口 |
|---|---|
| 现任 Main、调度状态 | `research/projects/<projectId>/project.json` 的 `main` 决定现任；[Goal 控制器](../../packages/hana-math/main-control-service.mjs)在 `research/main-controls/<projectId>.json` 保存代次和停止范围，逐条投递记录在 `research/main-events/<projectId>/`。 |
| 授权、占点和 Leader | [私有池](../../packages/hana-math/private-pool.mjs)的 `research/private-pool/index.json` 保存授权和预占；[课题记录](../../packages/hana-math/project/objective-records.mjs)在项目的 `objectives/` 保存 `leaderLease`、两级笔记和同题交流。 |
| 某次运行、投递或候选 | [运行记录](../../packages/hana-math/research/run-store.mjs) `research/runs/<runId>/run.json`，按 `runId` 查会话、收件箱、提交和未决写入。 |
| 正式证明、固定成果和现役工作区 | [实时图](../../engine/src/hana_math_engine/objective_graph.py)在 `context/projects/<projectId>/shared/fact_graph/`；[固定版本](../../packages/hana-math/proof-artifact-service.mjs)看 `proof-artifacts/<projectId>/index.json`；[谱系](../../packages/hana-math/project-lineage-service.mjs)看 `research/lineages/<goalLineageId>.json` 的 `activeProjectId`。 |

## 写入超时，能否重试？

先区分明确拒绝和结果未明。只有接入[幂等存储](../../packages/hana-math/idempotency-store.mjs)的动作才按 `idempotencyKey` 核对原意图。同作用域同键异参冲突；`in_progress` 先查业务副作用。`team assign` 不接收该键，按原派工结果逐人查，不能整批重发。

## 修改 App 与 Python 之间的协议

[项目访问层](../../packages/hana-math/project-core-access.mjs)核对任务归属，[运行桥](../../packages/hana-math/runtime/research-runtime.mjs)在 `research/core-calls/` 交换请求和结果。[Python 入口](../../packages/hana-math/runtime/research_entry.py)交给 `dispatch` 校验操作和作用域。`.complete` 用于交换目录的容量和清理判断，不证明业务写入成功。

[请求协议](../../packages/hana-math/runtime/core-protocol.mjs)持有白名单与内部授权对象，首次等待前固定请求。[文件访问](../../packages/hana-math/runtime/core-files.mjs)检查安装和路径。[进程控制](../../packages/hana-math/runtime/core-process.mjs)持有进程、等待器与清理回执。[交换目录](../../packages/hana-math/runtime/core-ipc.mjs)按数据根串行预留、计量和回收。[结果解析](../../packages/hana-math/runtime/core-response.mjs)一次核对请求身份、拒绝码与诊断字段。运行桥把释放权绑定到原调用的 Promise、操作和返回对象，复制结果不能取得释放权。

[`createProjectCorePool`](../../packages/hana-math/project-core-access.mjs)供成果、精炼、项目引用和论文读取各自管理临时访问。每个服务按来源串行，出队时复查服务是否仍开放，退出时释放各来源的访问句柄。Main 的[项目写队列](../../packages/hana-math/project/core-queue.mjs)另外持久化任务归属和结算状态。

`tasks.create` 无回执或回执不可用时，只有 `tasks.list` 中唯一一条 `metadata.externalId` 匹配且任务身份完整的记录可用于恢复结算。`tasks.get` 必须再次核对外部编号和身份。恢复时不重发创建或启动。没找到可信回执时仍保留未决记录。明确拒绝启动后可关闭旧句柄并重新分配读取目录。启动结果不明、路径被替换或未确认清理时不能据此复用旧目录。

Core 写请求在项目锁内核对 `context/projects/<projectId>/research/control/<requestId>.json`。已有日志须指纹一致且为 `ended` 才能回放原响应；只有 `started` 时返回 `indeterminate`，不要换编号盲试。`requestId` 不是业务幂等键。

定向回归：[启动门禁](../../tests/math-bootstrap.test.mjs) · [注册与分发](../../tests/research-tools.test.mjs) · [会话绑定](../../tests/research-bindings.test.mjs) · [运行桥](../../tests/research-runtime.test.mjs) · [Python 入口](../../engine/tests/test_research_entry.py)。

### 工具与运行桥复核

2026-12-26 在 2.0.24 工作树比对拆分前后的独立和项目工具，9 和 34 项注册的名称、描述、参数与权限一致。运行桥 32 个导出保留。406 项定向回归通过，覆盖真实 Core 的[精炼隔离](../../tests/proof-refinement-2b.test.mjs)、[失败诊断](../../tests/runtime-rejection.test.mjs)、[窄权限](../../tests/research-runtime-permission.test.mjs)、[任务结算](../../tests/project-core-access.test.mjs)和[读取资源释放](../../tests/managed-read-owner.test.mjs)。匹配官方 SDK 的隔离 Host 1.6.74-beta 后端加载、六个页面握手通过，保留动态依赖静态检查警告。证明版本另见[成果复核](proofs.md#成果版本与当前有效性)。
