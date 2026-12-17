# Hana Math 1.1.0 验证记录

[文档索引](README.md) · [实测指引](checklist.md) · [复审修复](confirmed-fixes.md) · [原稿查法](roadmap.md#查阅历史资料)

**截至 2026-12-18 的记录，不是当前待办。** 1.0.52 的施工清单核对了 159/167 项。余下的 T59、H01–H06、J05 在 1.1.0 均取得部分证据，均未满足原清单的全部条件。下表按当时标准保留差距，不要求为补齐记录重演现场。

## 安装版实测

2026-12-18 00:54（UTC+8），HanaAgent 1.6.60-beta，安装版 1.1.0，仓库 `9ab58f8`。旧项目 `30ca` 只读复查；`86cb` 按要求正常停止；`6649` 在运行。下列编号用前缀定位。按 `math_project status`、`reconcile_runs(mode=inspect)`、`doctor`、`math_goal status` 和真实收件会话交叉核对。未做修复、故障注入或重启。

| 任务号 | 已取得的实机证据 | 仍缺的验收条件 |
|---|---|---|
| T59 | 主研实际调用 `math_team_main`，Worker 调用 `math_worker_context`、`fact_submit`，核证会话调用 `math_verification_report`；原生网络工具另计。`86cb` 有指导受理和拒绝两种回执。 | 逐角色核对 Host 实际下发的完整工具名及权限，补齐逐动作成功、拒绝和续读对照；不能由用过哪些工具推断全部可见工具。 |
| H01 | `6649` 主研派给 Stella、Rowan、Iris 的三份委托均受理。三人第一条消息的姓名、子目标、委托版本 1 与派工记录一致，均调用过原题和偏好读取。 | 在具备真实任务权限的隔离 Host 上核对实例选择及受限工具拒绝。 |
| H02 | Stella、Rowan 跨项目使用不同运行和会话。`86cb` 的两条停止后拒绝发生在 `6649` 启动之后，按运行号确认属于旧项目。 | 隔离环境核对 id、name、latinName 寻址顺序、同名歧义、私有文件隔离和权限不足；补根任务与 Goal 原始收件对照。 |
| H03 | `6649` 三组运行 / Worker 会话 / Core 任务分别为 Stella `206ec745 / 0mxrskhoy / 73545651`、Rowan `750aed0b / 0mxrskt6e / fd3dd2c5`、Iris `11ecd328 / 0mxrsl2gm / c46e0eaa`。 | Core 任务号不能代替执行根任务号。仍需首个模型请求前的绑定时序，以及缺失、歧义、超时均不执行的证据。 |
| H04 | `6649` 三次派工对应三条运行，按 3、2、1 预占，余 0/6。Rowan 在 `86cb` 的 `7ad7222c` 与新运行 `750aed0b` 可区分。 | 从宿主根任务确认单次执行、同一人同项目再次派工及定向停止；整项停止不能代替。 |
| H05 | `6649` 的 `ad85a527` 待审时 Rowan 仍工作、点数未退。`86cb` 的 Rowan 同一运行由第一轮换会话进入第二轮。停止后新 `gm_add` 被拒，原提交 `4f4bdd0d` 继续核验；原三目标由两条待结降至一条再到零，余额恢复 6/6。 | 中断不算驳回。补真实退稿续答、只授权一人的不可见与拒绝、并发单停、迟到消息及崩溃重启。 |
| H06 | `86cb` 主研实收 Rose 的 `da32778e`、`07357592` 两条 Fact 和一次完成交卷，各出现一次。停止后登记的第三条 Fact 未计为已送达。 | 核对完整交卷正文与两路回执、受理不明、撤权、模式变化及业务去重。 |
| J05 | 安装目录与下列 ZIP 的 1,002 个非目录条目逐项比对无差异。`30ca` 快照与结果目录同一 `asOf`，三节点、零边、编号及文件摘要核对通过。宿主显示 Preview 已挂载。 | 挂载未证明画布渲染；实时页未取得当前会话的可见视图，未完成项目绑定和刷新。隔离握手、实际角色权限、数学核验、引文与编译证据分开判定。 |

### 30ca 前后对照

**1.0.55 · 2026-12-17 21:27（UTC+8）。** 主研连续指导同一人，首次受理，其余三次只报未送达，原因不明。错误明细缺码，汇总记为内部异常。全局另有 5 次核验意见不可读和 2 次停止后拒绝，无法归属到具体项目。Goal 完成后原停止回执仍显示清理未决，6 条运行已结算、余额 6/6，诊断仍报未结清。两次 `PROJECT_DOCTOR_CHANGED` 复读后恢复。后续合成对照和修复见[第 40–45 项](#首轮修复)。

**1.1.0 复查。** `86cb` 的 `steer` 拒绝在主研回执、错误明细与汇总中均为 `POOL_GUIDANCE_PENDING / recoverable_state`。`doctor` 可逐条定位 5 次 Worker 失败：Rowan 读取已中断的 `efcfe085` 得 `WORKER_REVIEW_UNAVAILABLE / recoverable_state`；另 4 次为 Rowan 和 Stella 各两次 `POOL_STOP_REQUESTED`。不据此追认旧版 7 次调用。`86cb` 原停止回执保留 `cleanupPending:true`，实时对账和 `inspect` 均为 3/3 结清；`30ca` 历史对账先报 `unknown`，复读为 6/6 结清，`completed` 未再误报 `PROJECT_DOCTOR_GOAL_UNSETTLED`。

## 成品与本地回归

本机成品与回执分别在 `dist/release-1.1.0-001/` 和 `dist/validation/release-1.1.0-001/`，不入库。1.0.52–1.0.56 各包摘要与验证范围见 `git show 9ab58f8:docs/checklist.md` 的「验收记录」。

**实机复验时的本地对照。** Node 26.13.1、Python 3.12.14；10 个定向测试文件首跑 158 通过，指定 `HANA_SERVER_ROOT` 后补跑唯一跳过的 `E02 E03 offline Pi request copies` 通过，共 159 个不同用例。配套参数校验器通过 53 项研究工具注册，8 个无效或冲突请求在分发前被拒。此处 159 是用例数，不是清单进度。

**J08 · 1.1.0 本地安装包，2026-12-18。** `e5d0dae`，macOS arm64，发布者 Autinight。官方 `pack_app.mjs` 生成 `app-hana-math-1.1.0.zip`，16,140,450 字节，SHA-256 为 `eed1cbe13be3637ce6283cbdb74918709ec446bd08e1080d3345cbdb0e94ef4d`。安装包与发布条目相符。1,001 个清单文件中，只有 `manifest.json` 的版本与下列 J04 候选不同。逐一对照 469 个源码文件，差异为 0。

打包前定向回归 124/124。对解压成品运行 `packed-regression.log` 121/121、`packed-integration.log` 15/15、`packed-settings.log` 35/35。53 项工具注册和 8 个拒绝样例通过，包内 Python 3.12.14 五项离线诊断通过。成品隔离 Host 完成后端加载和六页握手。快照仍受下表所列读取限制，另以 Electron 核实节点、连边、读取拒绝及格式错误，见 `archive-snapshot.json` 和 `preview-render.log`。打包时未安装或发布；后续安装版实测见上表。

**J04 · 1.0.56 之后的本地修复。** 以 `a446eb4` 为基线，代码与测试截至 `810c082`。下列两份副本分别使用工作树原有 SDK 和 Hana Server 1.6.60-beta 配套官方 SDK。两份结果不累加。本机日志在 `dist/.audit/fixes-56-1217/`。

| 检查 | 结果 | 范围 |
|---|---|---|
| Node 26.13.1、Python 3.12.14 | 两份各 170 个 Node 文件，3,708/3,708。Core 各 256 项，249 通过、7 跳过、0 失败 | 六项需真实 Windows API 与 NTFS，一项缺 `HANA_TEST_DANUS_REPO`。未读取外部研究数据 |
| 官方 SDK 隔离副本 | 53 项工具注册通过，8 个无效请求分发前拒绝。暂存 App 通过后端加载、六页握手及自带 Python 五项离线诊断。Electron 45.2.1 设置场景 35/35 | 静态校验提示无法证明动态依赖。隔离测试只覆盖实际加载的路径。该回归未验证真实模型、任务权限及运行恢复 |
| 预览文档 | 隔离 Host 对两个样本均完成绑定、状态上报和撤销后拒绝。实时看板初始无错误。快照上报 `MATH_SNAPSHOT_UNREADABLE`。另用 Electron 给同一快照提供读取回执，核对两个节点及一条边。拒绝读取复现原错误，坏文件报 `MATH_SNAPSHOT_INVALID`，见 `final-preview.log` | `app-validation-smoke.mjs` 第 135–145 行不提供 `hana.document.read`。宿主回执的 `initial-load-passed` 只确认绑定流程。真实宿主内的快照内容和实时项目见上表 J05 |
| TeX Live 2026 | pdfTeX 1.40.29 实编合成稿。引入文件有占位标记、修改定理假设沿用旧盲审均被拦截。重交付时三份原件的 SHA-256 保持一致 | 审查和引文回执来自夹具。未对真实论文作数学或文献判断 |

## 首轮修复

2026-12-17，从 `a446eb4` 开始，在 macOS arm64 上核对了原 51 项的修复。原始依据为合成样例 41 项、故障注入 7 项、记录核对 2 项、诊断需求 1 项。以下保留原序号、提交与验证范围；这些用例通过不代表后来复审发现的相邻问题已解决。缺陷编号 H 与宿主场景 H01–H06 分开。

| 序号 | 修复提交 | 用例和结果 |
|---|---|---|
| 01–03 | `db3f951` | [设置页](../tests/ui.test.mjs)及 Electron 原生表单中，首读 503 后自动补读。退役后重开不见旧成员。A → B → A → B → A 的旧成功和旧失败均迟到，始终只有一份表单，一次写入。项目服务读回 A 无 Iris，额度 5。 |
| 04–05 | `db3f951` | [成员编辑器](../tests/ui.test.mjs)分别模拟目录失败、原模型下架、版本冲突与退役。改名保留模型与强度，失效表单不能再提交，普通输入错误可改正。 |
| 06–07 | `c0dadf9` `de0439a` `31f88ce` | [D14、D23 启动断点](../tests/private-dispatch.test.mjs)和 [H3 磁盘接续拒收](../tests/main-goal-worker-integration.test.mjs)覆盖预占、派发、拒收落盘和手动对账。明确未启动只归还一次，未确认继续占点，退役无需先查状态。 |
| 08–09 | `30267be` `32da519` | [H4 跨轮改派](../tests/main-goal-worker-integration.test.mjs)中下一轮和名单均为 B。未完成切换可按原请求核对。[D43 管理停止](../tests/private-dispatch.test.mjs)跟随排队或迟到的原运行，不影响重名者。 |
| 10–11 | `b9cccad` `de0439a` `b8e4143` | [D22、D23、J06 交卷联调](../tests/main-goal-worker-integration.test.mjs)中，停止先到不交卷，保存先完成则重读同一回执。管理端、Main、已结算、延迟加载后手动结算四种顺序均只补一份，撤权后不重投。 |
| 12 | `b95a0d6` `b8e4143` | [H5 状态查询](../tests/private-project.test.mjs)在排队、准备、失败、关闭后均可授权只读。没有活跃 Goal 时不发派工凭据。 |
| 13–15 | `71729c5` `165c23b` | [历史诊断与 E04–E06](../tests/main-goal-worker-integration.test.mjs)可复查退役者。改派前的提交按原委托[核对读取证据](../tests/verification-read-audit.test.mjs)，身份错配拒绝。连续两次成功提交后 Core 交换目录回到基线，未确认的写入保留证据。 |
| 16–18 | `3adf65b` `ce01e1c` | [C04 实例创建](../tests/main-goal-worker-integration.test.mjs)只允许未发出时重新创建，回执迟到须核实归属。[私池](../tests/private-pool.test.mjs)拒绝多余模型字段，父级停接与恢复按实际变化更新子级版本和通知。 |
| 19 | `20956ef` | [子项目委托与合并](../engine/tests/test_subproject_phase3a.py)保留 Iris、Carl Gauss、René、O'Brien 四组原署名。 |
| 20–21 | `37fe255` `426ff4c` `3d2d0e1` | [冻结与重交付](../tests/paper-studio-integration.test.mjs)拒绝迟到审查及编译写回。沿用修订范围、微改与豁免，核对原稿和三份原件。打包失败不晋升，原件损坏不覆盖，验证通过才补齐中断的当前版本指针。 |
| 22–24 | `a363443` `edcc4b3` `a98e194` `d5a8102` `2650be4` | [终审](../tests/paper-studio-tools.test.mjs)与[两条交付入口](../tests/paper-studio-v2-citation.test.mjs)检查全部支持的 TeX 源文件。两种修订标签和微改确认均不能放行数学变化。首轮矛盾结论拒收，二审仍开放的旧问题须解决或逐条豁免。 |
| 25–27 | `c087aab` `0573095` `3d2d0e1` `9a47d0c` | [同轮派发、并行写作与盲审](../tests/paper-studio-integration.test.mjs)中，同轮只启动一次。四组同卷文件别名均互斥，不同文件仍可并行。合法标题、DOI、URL 与书目键可用，内部来源仍隔离。 |
| 28–30 | `f036a58` `aa38f82` | [G16 完整读回](../tests/complete-read-pages.test.mjs)的 31,780、32,000 字节及 20 + 14 KiB 样例逐字重组。[跨端 BM25](../tests/memory-phase1.test.mjs)保留分数和排序。每页不超过 32,768 字节。[50 条笔记](../engine/tests/test_memory_phase1.py)保留中文、变长大小写及长短词命中，游标可读原文。 |
| 31–33 | `3592739` | [角色声明与参数](../tests/research-tools.test.mjs)在分发前拒绝受限视图和状态。可选空值、显式清空、提名空列表与别名均按动作核对。保留 `add_continues` 的增量语义，拒绝 `add_max_rounds`。 |
| 34 | `2d2cb1a` `2c352bb` | [4E 闭包挂载](../tests/project-succession-phase4.test.mjs)注入 18 个业务码，核对分类、重试与脱敏提示。未核实的清理不声称成功。 |
| 35–36 | `bcaec68` | [Director 建档](../tests/main-goal-worker-integration.test.mjs)与[错误回执](../tests/research-tools.test.mjs)区分附件读取、头像格式、单次输入、合并后档案超限和写入未知。写入前拒绝不改变版本，未绑定只提示 Director。 |
| 37–38 | `a4cd128` `2c352bb` `40267d7` | [管理端](../tests/project-succession-phase4.test.mjs)、[Refiner](../tests/refiner-orchestration.test.mjs)和新旧 Main 收到各自可执行的恢复指引。送审、待审、决定和分支查询保留任务定位，隐藏内部人员标识、会话和路径。 |
| 39 | `6ec8bdc` `1bafdac` `810c082` | [移交](../tests/horizons-handoffs.test.mjs)和[跨会话查询](../tests/horizons-integration.test.mjs)区分明确拒收和结果待核实。迟到的任务号须与原项目、原题及配置一致，重查不重复建项。 |
| 40–41 | `30267be` `36f7213` | [D31–D33 连续指导](../tests/main-goal-worker-integration.test.mjs)、[派工回执](../tests/private-dispatch.test.mjs)和[八字段统计](../tests/tool-metrics.test.mjs)覆盖已受理、已有待发指导、换题、停止、投递不明和内部异常。只投首条，业务码可从明细核对到汇总。 |
| 42–43 | `37a3ca9` `28ab8e9` `79be7ae` | [核验意见](../tests/worker-context.test.mjs)区分普通不可读和报告异常。[同名并发与改派](../tests/main-goal-worker-integration.test.mjs)按原运行和提交核对失败。仅创建者可见最近 32 条，缺证据标未知。未追认 30ca 的 7 次历史调用。 |
| 44–45 | `5026b28` | [停止对账](../tests/worker-stop-reconciliation.test.mjs)和[私池 Goal](../tests/private-dispatch.test.mjs)保留原回执并按原目标给出当前结论。正常完成无清理告警，发送未决、清理在途与暂停恢复分别核对。 |
| 46–47 | `3592739` `f61ad93` | [证明导出](../tests/research-tools.test.mjs)与[契约检查](../tests/contract-budget-and-hygiene.test.mjs)在默认隔离和共享缓存下各通过 118 项。[调度回执超时](../tests/human-summary.test.mjs)验证连续超时和重启。插入故意失败的断言后，直接报原错误并退出。 |
| 48 | `7486fc3` `395cdbc` `0a7b5f0` | [工具基线](prompts/catalog.md)和[错误索引](prompts/recovery.md)与入口一致。[四版成品](#成品与本地回归)逐包核对大小、摘要及原版源码，均为 0 个差异。单列隔离宿主快照读取失败及 Electron 内容复验，保留 1.0.52 的记录。 |
| 49–51 | `7143f13` `73990aa` `1cd6226` `d97556e` | [三条撤销记录](../engine/tests/test_proof_artifact.py)完整保留 U+2028。[兼容读取](../tests/data-compat.test.mjs)保留显式版本，旧记录缺省 v1。[模型发现](../tests/worker-model-discovery.test.mjs)延迟重命名后仍能核对文件、时间和任务次数。 |
