# Objective 持久研究

[行为契约](../design/objective-tools.md) · [交付验收](../checklist.md) · [项目入口](../../packages/hana-math/project-service.mjs)

本页描述当前主线。带 1.1.7 标记的架构页是重构前的实现索引。限时研究、精炼和论文独立审稿沿用各自的运行边界。普通研究不迁移旧项目，不改写旧文件；不把旧项目当作新版参考资料。人员档案、独立灵感和野望、已有论文文件保留。

## 注册和角色

[工具目录](../prompts/catalog.md)列出具备文档能力时的 55 个注册入口，其中[研究注册器](../../packages/hana-math/research-tools.mjs)提供 26 个。这不是任一会话的工具数量。研究角色 4 个，论文角色 5 个；私池人员档案不占固定角色位。

外部助手通过 `math_project`、`math_goal` 操作；项目 Main 用 `objective`、`team`、`goal`。精炼用 `math_team_refinement` 派遣已授权的研究员，限时研究由 `math_research` 发起。不同工作区共用工具名，不共用委派和授权。

## 生命周期与权限

- [工具声明](../../packages/hana-math/objective-tools.mjs)按名称注册一次。Main 按 `objectiveId` 选择课题；课题 Worker 按当前委派定位，不从参数选题。授予 `app/hooks.provider-before-request` 后，[研究会话](../../packages/hana-math/research-sessions.mjs)按当轮工具选择裁剪模型请求里的 `objective`、`objective_notes`、`objective_memory`，包括 Leader 换任后的笔记动作。不修改全局目录、原始消息或其他会话。已发出的调用仍以真实委派为准，写课题笔记和向 Main 报告时核实当前 Leader。
- Main、Worker 与 Verifier 使用同一个 `fact_get`。Verifier 核查候选证明和列出的直接前件。前件表不限定可查阅的已验命题。候选命题与证明随首条核验请求交付。
- [记录](../../packages/hana-math/project/objective-records.mjs)保存课题、项目笔记、课题笔记和组内交流。每个课题只存 Leader 的委派编号。成员和余额从同一份预占记录读取。题目修订不换编号；离组后返回不会继承原职务。
- 组内交流的 `read` 按时间倒序浏览或按编号读原文。`search` 与 Fact 共用[数学分词和 BM25 排序](../../engine/src/hana_math_engine/memory.py)，同分时优先较新的记录。Core 只检索当前课题的正文，返回匹配编号，不加载 Fact 图。App 按编号取回原文并分页，不套用 Fact 默认的 10 条上限。
- [派工](../../packages/hana-math/project/private-dispatch.mjs)先按授权和成本整批预占，再逐人启动。拒绝、未启动和启动未明分开处理。转组等待旧委派实际结清。停止、迟到回执和余额变更都按原委派和运行编号核对。调度先触发时由启动处理器负责取消，迟到的同一回执不得重新登记该调度。新建 Worker 会话首发时，若宿主目录尚未返回记录，按已核实的创建回执、当前工具选择、任务归属和有效委派核对。已有记录与绑定冲突时拒绝发送。宿主受理不算开工。
- [Worker 控制器](../../packages/hana-math/research/run-execution.mjs)保留受控会话，模型回复有技术超时，项目不设研究轮数。[收件箱](../../packages/hana-math/research/objective-inbox.mjs)按运行编号收件。控制器在忙时用 `steer`，回合结束后用 `resume`，均投递到原会话。核验反馈先于普通消息，没有具体输入才询问是否续研。收到所属会话的有效结束事件即可收尾，不要求先收到开始事件。正常结束前已汇报、写入组内记录、提交候选或改变研究模式的回合，不要求再写一段话。换任时核对宿主回读的现用和待生效工具清单。读取 Fact 查当轮实际可用的工具。忙时两份清单都与目标一致就直接投递；若不一致，保留消息，回合结束后再核对。等待期间照常送审。待机不退点。发送未确认不得自动重放。
- [Main 调度](../../packages/hana-math/main-control-service.mjs)逐条投递开工、人员、待机与汇报消息。暂停只停调度。创建者或当前 Main 可直接停止已暂停的项目，无需先恢复。Goal 活跃且无人推进时，空闲的 Main 收到一次续研提示；有新进展后可再次提示，不设次数额度。30 分钟和 4 小时审查只发相应短句，不补发历史记录。[投递](../../packages/hana-math/main-delivery.mjs)区分受理与未确认，不将受理当作已读。普通汇报受理超时只标记该条投递未明，迟到回执更新原记录。空闲探测失败只跳过本次提示。外部讨论和指令由[受信来信](../../packages/hana-math/horizons/dialogue.mjs)保存原请求、发件身份和任务。Main 从启动起固定选择回信工具，收信、回信和撤权不再改动工具集。现役 2.0.3 Main 核实既有选择后整套换用新名称。宿主仅确认下一轮生效时不提前投信；Main 正忙时还须核对当轮实际工具名单。回信时核对原请求、任务、当前 Main 和发件人权限。原任务已中止时返回 `HORIZONS_REQUEST_ABORTED`，不计成功回信。普通聊天回复不算回信。
- [恢复](../../packages/hana-math/research/objective-recovery.mjs)须先确认旧会话空闲、任务终止、无未明写入或送审。重启不等于授权自动研究。恢复 Goal 后，受信 Main 的新工具调用提供创建会话任务的权限；替换尝试使用新运行编号，保留委派、成员资格、点数与待机状态。按人恢复，单个委派校验失败不妨碍核对其他人或 Main 查阅记录。`goal.status` 查当前人员和余额，历史通知由 `team.status` 提供。消息明确未发或被拒，其他事项已结清时退点，保留收件箱和投递记录。忙时发送前校验失败，旧回合的受理凭据不代表本次消息已发。正常停止等核验和登记收尾，不要求已停止的研究员再收回执。未决事项保留占点，可用 `doctor` 和 `reconcile_runs` 检查。

## 数学成果与下游

[ObjectiveGraph](../../engine/src/hana_math_engine/objective_graph.py)区分命题和证明。`factId` 固定正式陈述，`proofId` 定位特定论证。活跃文件是当前采用证明的投影；各版证明保存在 `fact_graph/proofs/<factId>/<proofId>.md`。撤证标记独立保存，归档不会撤证。`closure` 和 `diff` 按集合处理重复根编号。读取下一页时可补写或省略默认参数，不能换查询、身份或结果版本。

[独立核验](../../packages/hana-math/research/verification.mjs)以候选原文和直接前件的正式陈述为依据。重证由 Core 取原陈述。预检完成并保存候选后，先通知控制器送审，再核对清理临时文件的权限。控制器按 `submissionId` 分别启动核验会话，不等 Worker 发言结束。待审不影响继续提交。核验可并行，同一运行内的正式登记和按版本回读依次执行。模型中断不是数学退稿；登记结果未明时保留写入证据，阻止重复登记和错误退点。若运行已失败、候选仅保存而尚未送审，创建者可用 `reconcile_runs` 检查并明确结算。必须核实提交归属、无核验和写入疑点、宿主任务与会话已结束。结算将候选标作 `not-recorded`，保留原文，不重放、不登记为 Fact。

换证先校验依赖与环。撤销预览同时检查活跃和归档成果，能通过换证避开损失时先返回选择。整条命题失去支持时再沿依赖传播。结题由 Main 判断，系统固定所选根命题和证明闭包。没有目标覆盖依据时为 `independent_result`，不标为 `goal_proof`。

[固定成果](../../packages/hana-math/proof-artifact-service.mjs)、[论文来源](../../packages/hana-math/paper-studio/paper-source-reader.mjs)和[看板快照](../../packages/hana-math/project/workspace-dashboard.mjs)按当时的证明版本读取。实时图反映随后换证。进展报告中团队判断、讨论与异常不构成证明。参考项目仅经显式挂载读取，不能跨项目引用编号作为本地前件。

[论文工作室](../../packages/hana-math/paper-studio/paper-service.mjs)列来源、按编号检查和新建稿件共用项目登记表；已存论文按自己的来源记录读取。研究视野只使用仍有新版来源的关联条目。项目运行时会原子替换 `project.json`，[来源读取](../../packages/hana-math/horizons/sources.mjs)发现旧文件刚被替换时从目录开始重新核对一次；再次变化则明确报告不可用。
