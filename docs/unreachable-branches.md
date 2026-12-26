# Hana Math 不可达分支清理清单

[路线图](roadmap.md) · [开发与验证](development.md) · [验收场景](checklist.md)

审查基线：2026-12-25，2.0.24 工作树（含未提交改动）。本页记录判断依据、清理边界与验证结果，进度只在[路线图](roadmap.md)勾选。JS 路径相对 [App](../packages/hana-math/)，Python 路径相对 [Core](../engine/src/hana_math_engine/)。

## A · 逻辑不可达

| 编号 | 位置 | 原条件与清理结果 |
|---|---|---|
| A1 | [tool-replies.mjs](../packages/hana-math/research/tool-replies.mjs) | 报告读取只有 `summary_status` 和 `summary_result`。去掉类型映射及非 summary 诊断。只有状态查询可将历史失败当作数据；保留缺省 `kind` 兼容、身份和交付错误检查。 |
| A2 | [project/main-handoff.mjs](../packages/hana-math/project/main-handoff.mjs#L252) | 前一行已要求 `goal.managed`，直接准备换任。已结清时方法仍可返回 `null`。 |
| A3 | [research/run-tasks.mjs](../packages/hana-math/research/run-tasks.mjs#L282) | 仅允许指定、未列出且符合对账条件的 Core 任务缺失。合并 `null` 与明确匹配任务 ID 的缺失异常，移除重复判断、不可达抛错和预取转发。其余异常仍抛出，异常回执仍校验。 |
| A4 | [paper-studio/paper-source-reader.mjs](../packages/hana-math/paper-studio/paper-source-reader.mjs#L104) | 深度表已有全部就绪前驱，依赖计数已初始化。以深度表代替 `placed`，去掉两个零值回退，根节点深度仍为零。 |
| A5 | [subgoal.py](../engine/src/hana_math_engine/subgoal.py#L146) | 从已有键遍历，递归前已验证依赖存在。直接索引节点，保留未知依赖和环路拒绝。 |
| A6 | [graph_nav.py](../engine/src/hana_math_engine/graph_nav.py#L424) | 存储加载已验证依赖；包含折叠节点时所有子目标均可遍历。只对不可遍历的已解决节点桥接可见成果。 |

## B · 正式 App 入口不可达

B6–B9 的判断依据是[生产装配](../packages/hana-math/index.js#L106)和[研究服务](../packages/hana-math/research-service.mjs)提供的固定方法。测试替身缺少方法不代表生产入口需要兼容分支。

| 编号 | 位置 | 调用链与边界 |
|---|---|---|
| B1 | [research-session-info.mjs](../packages/hana-math/research-session-info.mjs#L22) | 无人调用的 `readOpeningWorkerSession` 及其专属路径已移除。完整读取仍核对 get/list；[首发身份校验](../packages/hana-math/research/assignment.mjs#L49)走快速读取，保留 `sessionListEvidence`。 |
| B2 | [research/run-tasks.mjs](../packages/hana-math/research/run-tasks.mjs#L67) | [运行结算](../packages/hana-math/research/run-runtime.mjs#L151)直接给出完成、取消或失败；[对账](../packages/hana-math/research/run-tasks.mjs#L297)明确传 `failed`。两条路径共用已核验回执的结算逻辑，不再转换布尔值。 |
| B3 | [research/run-control.mjs](../packages/hana-math/research/run-control.mjs#L94) | [正常派工](../packages/hana-math/project/private-dispatch.mjs#L524)和[恢复派工](../packages/hana-math/research/run-control.mjs#L174)都不提供自定义 `taskPreview`。去掉参数传递，保留限时研究摘要、项目委派摘要及历史读取。 |
| B4 | [research/run-monitor.mjs](../packages/hana-math/research/run-monitor.mjs#L93) | 新运行没有 `meta.handoff` 写入者，已恢复运行提前返回。旧交卷链归路线图 1.2，不在 1.1 变更范围。 |
| B5 | [main-control-service.mjs](../packages/hana-math/main-control-service.mjs#L291) | 仅[显式换任](../packages/hana-math/project/main-handoff.mjs#L252)调用，原来固定传 `forceUnsettled: true`。移除开关；中断审查仍严格核对原停止范围，其他未明发送走独立的代次检查。普通恢复不因此获得换任权。 |
| B6 | [main-control-service.mjs](../packages/hana-math/main-control-service.mjs#L778) | [正式装配](../packages/hana-math/project/goal-recovery.mjs)提供 `recoveryReadiness`。历史与已对齐换任共用一次就绪核对，保留各自拒绝码和历史停止复核，不以同步观察代替。 |
| B7 | [project/private-dispatch.mjs](../packages/hana-math/project/private-dispatch.mjs#L368) | 移除因缺少 `recoverObjective` 而跳过恢复的空返回。没有待恢复委派时仍正常返回。 |
| B8 | [project/private-results.mjs](../packages/hana-math/project/private-results.mjs#L33)、[project/worker-control.mjs](../packages/hana-math/project/worker-control.mjs#L194) | 诊断直接使用有时限的异步读取，覆盖历史运行。仅查看已加载任务的[同步观察](../packages/hana-math/project/private-dispatch.mjs#L90)保留。 |
| B9 | [project/worker-control.mjs](../packages/hana-math/project/worker-control.mjs#L221) | 清理对账不再将缺少方法当成空结果。仍核对项目、授权、任务归属及每个目标的结清证据。 |
| B10 | [ui/paper-studio/papers-view.mjs](../packages/hana-math/ui/paper-studio/papers-view.mjs#L350) | [看板路由](../packages/hana-math/paper-studio/paper-dashboard-routes.mjs#L111)已将旧审计映射为 `legacyAuditor`。去掉 `auditor` 回退，保留历史展示。 |

## 1.1 验证与测试取舍

2026-12-26，2.0.24 工作树，macOS arm64，Node 26.13.1、Python 3.12.14。对照 [6.1 基线](test-baseline.md#2024-软件测试失败基线)与[原始未通过明细](test-baseline-node.tsv)，按文件、用例名、类型、错误码和出现次数比较。仅软件夹具和测试调用的 Core，未做隔离 Host、实际会话或页面实测。

| 范围 | 通过 | 失败（不含超时） | 超时 | 跳过 |
|---|---:|---:|---:|---:|
| Node 172 文件，默认单例 120 秒 | 2,538 | 340 | 1 | 1 |
| Node 基线曾中断的 4 文件，默认单例 5 秒 | 416 | 224 | 32 | 0 |
| Python 全量 268 项 | 257 | 4 | 0 | 7 |

- Node 按基线列出的 4 个文件与其余文件分组，用项目选择器和 `--test --test-reporter=tap --test-timeout=5000` 或 `120000` 分别运行。3,552 条中没有新增未通过用例，原有 3 个文件加载失败仍阻止 10 个顶层测试执行。短时限组的[目录容量用例](../tests/research-runtime.test.mjs#L340)从断言失败变为超时；单独按原 120 秒时限复核，仍是 `gm_add` 未注册导致 `ERR_ASSERTION`。分组表保留实测数，不用复核结果覆盖。
- 14 个相关文件定向回归 312 项通过，覆盖历史报告、分页、会话身份、换任、异步诊断、对账、稿件来源排序和旧审稿读取。另核对 [Main 换任](../tests/main-control-service.test.mjs#L1174) 3 项和[首发身份](../tests/main-goal-worker-integration.test.mjs#L857)通过。Python 子目标和图查询 17 项通过；全量仍为基线的 2 项断言失败、2 项异常和 7 项跳过。
- **6 条原失败现已通过，未删用例。** [交接测试](../tests/main-control-service.test.mjs#L1196) 3 条不再传已退役的续研预算，改验原停止范围、候选绑定、未明发送与新代次，不再假设存在非强制换任入口。[会话测试](../tests/research-session-info.test.mjs#L40) 1 条按 SDK 可空列表字段改验 `get` 的命名空间，冲突仍拒绝。[D23 并发恢复](../tests/private-dispatch.test.mjs#L201)与[错配回执](../tests/private-dispatch.test.mjs#L658) 2 条改用异步诊断，区分正常课题消息与未确认结果，并验证坏回执不退点、不阻塞他人结清，修复后可重试。

## B4 旧交卷事件链

1.2 退役 `worker_handoff` 发送、专用查询 `refinementRunStatus`、`recordTaskHandoff` 转发与写入、`handoffRecorded` 回执和旧错误分类。移除 Q4 交卷模板和截断提示，保留[退出、覆盖和继续通知](prompts/refinement.md#q4-交回分支)。限时研究的 [B3 总结](../packages/hana-math/research/handoff.mjs)与[任务级交接](architecture/proofs.md)是独立能力。

| 原测试 | 取舍与替代 |
|---|---|
| `handoff-commit`、`worker-handoff-and-events` | 不再有可提交的交卷，退役交卷参数、显示、校验、并发去重及冲突测试。改为[历史运行](../tests/refinement-run-history.test.mjs)只读不重发、[退出事件](../tests/refinement-worker-events.test.mjs)等结清且只发一次。保留旧名不授权的反例。 |
| `research-service` 的 B2、B24 | 9 个场景改为 [4 个独立行为](../tests/research-service.test.mjs#L5910)：限时总结保留原委托及已验 Fact，重复提交被拒，停止、超时和清理失败均不重复结算。原截止时间用例虽通过，却没有实际推进时钟。 |
| 精炼派工、退稿和退出 | [派工](../tests/refiner-orchestration.test.mjs#L1023)仍验证清理未完占点；[退稿重试](../tests/research-service.test.mjs#L3026)使用 `fact_submit`。共享夹具从正式 Refiner 工具清单取名，不再手写已过期的选项。 |
| 分支与主线隔离 | [真实编排入口](../tests/proof-refinement-2c.test.mjs#L313)替代手写分发，验证已登记后失败退出不覆盖任务交接。[端到端](../tests/proof-refinement-e2e-integration.test.mjs#L665)验证 `fact_accepted`、`worker_exited` 各一次且顺序正确，点数从 0/1 恢复到 1/1，只有 Refiner 收到退出通知。 |

**1.2 验证（2026-12-26，2.0.24 工作树）。** 合成 SDK 与真实 Python 3.12 Core 的精炼端到端 3 项通过；任务交接、历史读回与脱敏、失败退出、停止占点及限时结算的定向检查通过。34 项研究工具注册通过 Hana Server 1.6.74-beta 离线参数校验，8 个非法或越权请求在分发前被拒。提示词生成一致、文档和差异检查通过。未运行实际宿主或模型会话，未部署。

Node 26.13.1 按 1.1 同组同时限运行 176 文件：172 文件为 2,607 通过、270 失败、1 超时、1 跳过；另 4 文件为 420 通过、216 失败、31 超时。合计 **3,027 通过、486 失败、32 超时、1 跳过**。原有两个加载失败文件 `horizons-integrity`、`project-references` 仍有 8 条顶层测试未执行。

对照 1.1 的 TAP：65 条同名失败转为通过，3 条改名的精炼用例通过。另将 12 条旧报告条目（含 1 条文件加载失败）替换为 6 条测试，不能把退役条目算作修复。没有原先通过的用例转为失败。[项目继任反例](../tests/project-succession-phase3.test.mjs#L996)在 1.2 时仍失败，修正 Refiner 工具清单后已能启动，随后旧服务名 `objective_fact_revoke` 被拒。现已从 `fact_revoke` 进入并通过。1.2 未修改 Python 源码，未重跑 Python 全量单测。

## C · 整条路径与独立入口

### C1 全量历史加载（路线图第 2 节）

2.1 让[生产入口](../packages/hana-math/index.js)和夹具共用[按需加载默认值](architecture/runtime.md#启动与首次访问)。2.2 删除 [Research](../packages/hana-math/research-service.mjs) 的启动 `recover()`、坏记录自动清理和全局错误表，不写入或移除旧 `recovery-errors.json`。历史运行只用 `deferredHistory` 标识；按项目准备、显式核对和原代次停止仍由[历史对账](../packages/hana-math/research/run-history.mjs)处理。

- [启动门禁](../packages/hana-math/bootstrap.mjs)不再代理扫描进度。仓内没有调用方使用六项统计；研究视野只读 `ready`。不再注入假进度或全局警告，改查[真实调用、按运行超时与重试](architecture/runtime.md#启动回归)。
- [看板](../packages/hana-math/project/workspace-dashboard.mjs)的 `historicalCleanupOnly` 和 `historicalFollowChoice` 依赖全量扫描独有的清理记录，随 `projectDashboardHistoricalCleanup` 一并退役。保留按跟踪选择和发布记录核对归属、准备项目及[验证历史范围](../tests/dashboard-terminal-events.test.mjs)。

2.2 验证：2.0.24 工作树，macOS arm64，Node 26.13.1。沿用 2.1 的 172 文件主组和 4 文件限时组，合计 3,160 通过、380 失败、25 超时、1 跳过。四条改名用例前后均通过。未通过项、超时和跳过逐项一致，原有两个文件加载失败仍在。合成 Host 接真实 Python Core，限时研究有、无 Fact 两种情况均可重启读回并重新准入，原日志不变。匹配 SDK 的隔离 Host 1.6.74-beta 六页握手通过。

#### 2.3 测试取舍与验证

删除贯穿工厂的 `deferHistoricalWork`。保留项目详情、Goal 日志、报告和运行各自的准备状态。它们回答的是不同的读取与结算问题，不能合并成一个“已恢复”开关。

| 退役内容 | 保留的行为与替代验证 |
|---|---|
| [Goal](../packages/hana-math/main-control-service.mjs)启动读正文、自动激活候选、退出时两次观察及写入重启意图 | [旧记录回归](../tests/main-control-service.test.mjs)直接种入历史字段，检查只读不写盘、缺少首次启动授权时拒绝、显式恢复只唤醒一次。旧资格排列不再有消费者；[退出与停止](../tests/worker-stop-restart-gate.test.mjs)改验注销期间拒绝访问、失败报告、原回执和占点。 |
| [首次启动参数](prompts/tools/control.md) `restartAuthorization` 及 doctor 的自动重启资格表 | [工具分发](../tests/research-tools.test.mjs)和[参数边界](../tests/flat-action-fields.test.mjs)验证旧字段及别名不能启动工作。保留 `authorized: true` 和[显式恢复](architecture/projects.md#恢复前查哪份记录)。[诊断](../tests/project-service.test.mjs)核对实际未结项、未知引用、空历史与撤权脱敏。 |
| 旧项目立即加载、探针和报告自动清理、看板绕过准备 | [双项目](../tests/main-goal-worker-integration.test.mjs)核对真实目录读取；[探针](../tests/context-probe.test.mjs)和[报告](../tests/human-summary.test.mjs)按目标停止。看板共用项目选择规则，保留[历史归属](../tests/workspace-deferred-history.test.mjs)和[目录切换](../tests/project-dashboard-catalog.test.mjs)。 |

看板复核：在 2.2 和合并选择分支后均复现旧视图借用新授权。撤销再授权期间，未轮询的手选页面能用原 `generation` 读取；另在 2.2 挂起一次事实图读取，重授后仍会交付。修复后两种旧读取都返回 `unavailable`，重新获取视图和另一项目的读取正常。[多页面用例](../tests/project-dashboard-catalog.test.mjs)保留静默重授反例。

2.3 验证：2.0.24 工作树，macOS arm64，Node 26.13.1。沿用 2.2 的两组命令，合计 3,152 通过、375 失败、25 超时、1 跳过。未新增失败、超时或文件中断。3 条同名用例转为通过；另 2 条旧失败由旧字段兼容、实际清理阻塞用例替代，不计为同名修复。共改写并更名 10 项，合并退役 16 项旧资格测试，新增 3 项覆盖工具参数、并发首次启动和退出超时。合成 Host 接真实 Python Core，限时研究重启后可读回并再启动。官方隔离 Host 1.6.74-beta 加载后端并完成六页握手。

### C2 Python 独立操作（路线图第 5 节）

2026-12-26 对照 [App 操作白名单](../packages/hana-math/runtime/core-protocol.mjs)、[Python 分发](../engine/src/hana_math_engine/research.py)、独立包导出、角色表、脚本与离线诊断，确定[13 个内部操作的退役范围](../engine/CONTRACTS.md#dispatch-retirement-scope)。生产调用方没有引用这些入口。测试准备历史数据时可直接写入合成旧记录，仍用真实读取、撤销和裁剪验证历史合同。

`CoreService` 角色和分发 26 项、[独立诊断](../engine/tests/test_runtime_entry.py) 11 项、[Host 诊断桥](../tests/core-runtime.test.mjs) 32 项通过。收缩前 Python 共 268 项，2 失败、2 异常、7 跳过，全部未通过项与初始清单一致。仓库外直接依赖私有 Python 模块的调用者无法盘点。

#### 旧上下文和历史子目标

2026-12-26，移除 `worker_context` 模块、参数校验及跳过共享库存的例外，撤下七个子目标写入操作、专用预算和直接写路径。精炼访问在分发入口校验一次，执行函数接收已校验的范围。[旧记录](../engine/src/hana_math_engine/subgoal.py)仍校验字段、依赖环和状态。旧 Fact 撤销、裁剪在同一工作快照内复用读入的子目标记录，按结果重开、迁移或折叠，缺失文件不补建。

- [任务材料](../tests/worker-context.test.mjs)验证派工原文、授权和长文本续读。旧指导、符号选择与手动子目标状态机已无入口。项目锁、链接路径和预发布失败仍由研究分发覆盖。重复请求改由[实际撤销](../engine/tests/test_subgoal_phase2a.py)核对重放和编号冲突。
- [合成历史记录](../engine/tests/legacy_subgoals.py)供[图查询](../engine/tests/test_graph_nav_phase2c.py)、[裁剪](../engine/tests/test_fact_prune.py)、[看板](../engine/tests/test_dashboard_phase2e.py)和[精炼隔离](../engine/tests/test_proof_refinement_scope.py)直接读取。保留预览上限、畸形存储拒绝、级联重开和无关条目隔离。
- Python 3.12.14 定向 135 项通过，含本机同级 Danus 仓库固定提交 `6d92e8d4` 的[看板对照](../engine/tests/test_dashboard_memory.py)。先比对现役频道的全部字段及顺序，另核对状态更新和已退役的 `plan` 频道。独立行为回放另 1 项通过。Node 26.13.1 的任务材料、Core 桥、精炼和看板共 122 项通过。13 个旧操作均在建立目录前被拒绝。

#### 旧子项目与固定闭包

2026-12-26，先移除委派合并的调用方，再清理子目标写入。删除旧种子准备、平铺挂载、导出、导入、来源摘要五个分发入口及专用校验和实现。[固定闭包](../engine/src/hana_math_engine/subproject.py)保留 `seed_mount_closure`、`seed_status`、`seed_invalidate` 所需的读写。撤销和批量裁剪按请求读取一次种子集合。历史种子和导入账本仍由 `load_seeds` 和 `load_imports` 读取，看板继续显示出处。

- [闭包回归](../engine/tests/test_closure_seeds_phase1b.py)以既有格式构造 v1 种子和导入记录，核对读取无改写、历史作者、只读边界和 Worker 引用。大术语表与特殊符号改在当前闭包挂载上验证。[身份测试](../engine/tests/test_research.py)覆盖显示名和内部标识的绑定。旧委派状态转换、合并方式、包校验与导出拒绝只服务已删除的写入路径，对应排列一并撤下。
- Python 3.12.14 的闭包、看板、图查询、裁剪、精炼隔离和研究分发共 89 项通过。Node 26.13.1 的继任、成果、视野、精炼和论文查询共 62 项通过。向临时目录直接提交五个旧操作均被拒，目录保持为空。

### C3 孤立导出

1.1 移除 [fact-page.mjs](../packages/hana-math/fact-page.mjs) 中未引用的 `FACT_PAGE_GUIDANCE`，并清理 `project/access.mjs` 与 `paper-studio/paper-service.mjs` 的无用导入。

1.3 对照[清单](../packages/hana-math/manifest.json)、[装配入口](../packages/hana-math/index.js#L67)、工具操作、路由、脚本和现行文档，追查静态与动态导入。以下四项均只有测试直接使用，或只被同批退役的入口调用；未找到独立接口或兼容承诺。没有删除或迁移用户数据。

| 退役入口 | 保留的生产路径与测试取舍 |
|---|---|
| `createWorkspaceMonitorTransport` | 预留的进程内通道没有宿主接线。退役模拟绑定、销毁和重复请求；保留[看板读取器](../packages/hana-math/dashboard-monitor-transport.mjs#L43)与[正式路由](../packages/hana-math/workspace-dashboard-routes.mjs#L60)。[控制器测试](../tests/dashboard-monitor-transport.test.mjs#L227)经路由读取总览、图、课题及频道，核对默认课题和新增课题。继续检查撤权、换代、请求中止、容量拒绝、任务结算与回收。 |
| `exportAndStageProofArtifact` | [看板下载](architecture/proofs.md#活跃图与固定闭包)直接返回 `buildProofArtifactZip` 的文件名和字节，不需要中间 ZIP、整包摘要或附件暂存回执。保留其他工具的附件权限。[下载测试](../tests/proof-artifact-dashboard.test.mjs#L192)核对远程拒绝、读取中止、响应头、闭包及页面保存。 |
| `writeProofArtifactBundleDirectory` | 无目录写入后，目录逃逸、链接覆盖、临时文件和并发落盘用例随之退役。包内文件生成器改为私有，统一取一次导出时间。[解包](../tests/proof-artifact.test.mjs#L408)核对 8 个标准文件、7 份证明、逐文件校验和、时点和脱敏；保留路径型 ID 拒绝、[撤销后原文](../tests/proof-artifact-pins.test.mjs#L132)和[继任后旧版可读](../tests/project-succession-phase3.test.mjs#L433)。 |
| `loadProjectMeta` | 只复制整份记录并补版本。退役深拷贝和返回字段的专属断言。[项目存储](../packages/hana-math/project/store.mjs#L300)直接使用 `isObjectiveProject` 和 [normalizeProjectLineage](../packages/hana-math/data-compat.mjs#L481)。[兼容测试](../tests/data-compat.test.mjs#L243)覆盖无版本、v1/v2、历史子项目、派生与继任、17 个损坏反例；按需重开后，项目和论文列表仍隔离退役与损坏记录。 |

**Windows x64 单独核对。** [普通 JSON 交换](../packages/hana-math/runtime/python-launch.mjs#L9)有正式入口，保留。受控项目读取在 [Windows 桥接处](../packages/hana-math/runtime/core-files.mjs)明确拒绝，不回退到普通读。[一次性帧](../packages/hana-math/runtime/managed-read-owner.mjs#L34)未获正式准入，[复用槽](../packages/hana-math/runtime/windows-managed-read-owner.mjs#L1)需要宿主提供独占租约；[打包规则](../scripts/build-win-x64.py#L198)收录源码不代表实际启用。两套协议及测试均保留，未启用。Mac 上核对协议与模拟启动、拒绝、回收；未验证原生 Windows、NTFS 或宿主租约。

**1.3 验证（2026-12-26，2.0.24 工作树）。** Node 26.13.1、Python 3.12.14，合成数据。75 项定向测试通过。两个补充实验通过：按需重开后授权读回报告，Markdown 和 HTML 字节不变，不重启写作；两个页面分别选择不同项目，用同一成果 ID 请求正式下载，非所属项目返回 404，所属项目返回 200，解包核对中文证明，未创建导出目录。后者使用合成宿主请求、实际 Project 服务和 Python Core。

本地 SDK 文件与官方包不完全相同，未覆盖。工作树和另配官方 `@hana/app-sdk` 1.6.74-beta 的隔离副本均通过同版本 Server 的 `validate-app.mjs --smoke`：后端装载，六页渲染和握手通过。未用真实文件、保存对话框或模型会话验证；未部署。独立静态审查、语法、提示同步、文档及差异检查通过。

Node 仍按 1.2 分组：172 文件 2,610 通过、267 失败、1 超时、1 跳过；另 4 文件 422 通过、214 失败、31 超时。合计 **3,032 通过、481 失败、32 超时、1 跳过**。同名 4 项恢复通过（下载路由、继任只读、两平台普通读取），1 项改走正式路由的看板用例通过。看板 6 项重组为 5 项，导出 2 项重组为 3 项。对照用例名、文件、失败类型、错误码和出现次数，无新增未通过项。两处既有文件加载失败仍在；未修改 Python 源码，未重跑 Python 全量单测。

## 不列入直接删除范围

- [研究视野导出](../packages/hana-math/horizons/transfer.mjs#L333)的非共享注释过滤：正常写入不产生这些字段，但这是导出隐私边界。
- [精炼隔离](../engine/src/hana_math_engine/research.py#L1856)由正式分发统一拒绝原项目记忆和子目标操作。[图查询参数校验](../engine/src/hana_math_engine/graph_nav.py#L310)仍保护直接调用，精炼中的笔记视图也必须拒绝。
- 跨 `await` 的授权、代次和停止状态复核：等待期间状态可变，条件相同不能证明分支不可达。
