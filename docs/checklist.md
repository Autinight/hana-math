# Hana Math 研究协作与全工具重写 · 施工总清单

**1.0.52 实机测试包 · 2026-12-17。** 已核对 **159 / 167**。待验 8 项为 T59、H01–H06、J05。见[验收记录](#验收记录)。

上方数字保留 1.0.52 当时的验收范围。后续四版成品见[验收记录](#验收记录)，补充的 51 项问题另见[修复与验证](confirmed-fixes.md)。

原有 57 个逐工具条目按编号保留，新增入口在同号下或 T58 查找。原讨论①至㉚可在文末反查。勾选代表已有可复核的结果。设计确认、旧版复现、离线原型通过都不能代勾。

**实施**　[开工](#a-开工基线) · [先修缺陷](#b-优先修复) · [人员与权限](#c-私有研究员和项目授权) · [派工与停止](#d-派工改题额度和停止) · [首条消息](#e-首条消息与数学核验) · [消息与审查](#f-事件投递与定期审查) · [读回与查图](#g-研究工具与完整读回)

**核对**　[逐工具勾选](#t-全工具逐项核对表) · [宿主能力](#h-宿主与隔离验收) · [决策边界](#x-已定规则与实施边界) · [交付](#j-联调与交付) · [验证命令](#验证命令) · [编号反查](#原讨论编号反查)

## 给执行者

**按模块施工，按任务号验收。** 先读[本轮重构边界](roadmap.md#本轮重构边界)与[测试取舍](development.md#重构与测试取舍)。任务号用来追踪验收结果，无须逐项打补丁或各写一套测试。例如，D3 的改派、D4 的停止和 E 的核验反馈都要识别原委托。三处共用一套版本规则，再从各入口验证归属。

在获得实施授权的工作树内，先核 A 和 X。X01–X04 已确认，随对应模块实施。B1、B2、B31、B32 分别验收，不必等待宿主升级。并行验证 H01–H02，按 App 的私有会话与真实任务接入。随后 C → D → E → F 处理协作，G 可并行；最后按 H、J 联调与交付。T 贯穿各阶段。涉及同一注册表、角色卡或运行状态的改动由一个负责人合并。

- 只在做出约定行为、正反用例通过、证据可定位后勾选。证据写成 `任务号｜改动路径或提交｜测试名和结果｜未验边界`，可连续覆盖一组任务号。
- 受阻的行保持空白，标明缺少的决定、接口或环境及受影响的最小范围。继续其余工作，最后一次汇总。**不要逐条向 Austin 询问已有答案的问题，也不要替 Austin 决定产品权限。**
- **本轮只交付 App 层逻辑私有池。** H01–H06 全按 App 路径验收。当前 HanaAgent 不支持私有原生子代理，不等上游、不做展示模拟、不以缺原生线程判本轮失败。[实施边界](#x-已定规则与实施边界)中的撤回、后置、可选和独立事项不自动开工。

**依据。** [协作方案与原编号](design/private-worker-pool.md#按原编号查找)定义可观察行为，[工程约束](design/context-delivery.md)约束权限和时序，[工具方案](design/research-tools.md)说明读写语义，[验收与复现](design/worker-validation.md)给出对照场景。现状看[模块索引](README.md#当前实现)，排期看[路线图](roadmap.md)。下文 App 路径相对 `packages/hana-math/`，Core 路径相对 `engine/src/hana_math_engine/`。字母和 ID 是示例，工具动作名表示语义，不强行规定未定的参数拼法。

**取稿。** [提示词仓库](prompts/README.md#接入一项能力)随各模块接入。按[收件人与入口](prompts/inventory.md)找发信点，按[工具编号](prompts/catalog.md)取对应英文。写作契约用于审阅或补缺，样稿不覆盖仓库正文；未决行为不因已有示例而获准。

## 验收记录

从表首查看交付、回退、全量回归和未验项。按[原讨论编号](#原讨论编号反查)、[逐角色交接](prompts/checks.md#逐角色交接检查)或[旧工具与新增入口](prompts/catalog.md)找到任务号，再查表中的提交、路径与测试名。[入口迁移](prompts/roster.md#接入位置与互斥选择)说明新旧模式各选哪些工具。

软件回归使用合成数据。各组用例有重叠，总数以对应版本 J04 为准。[基线对照](#a03-与-j04-的回归对照)列出失败、取消、替换与压力测试。测试名可在 `tests/` 或 `engine/tests/` 中查找。本机重构回执在 `dist/refactor-20261217/`。成品与回执分别在 `dist/` 和 `dist/validation/` 下的同名目录，最新为 `release-1.1.0-001/`。回执均未入库。

**J08 · 1.1.0 本地安装包，2026-12-18。** `e5d0dae`，macOS arm64，发布者 Autinight。官方 `pack_app.mjs` 生成 `app-hana-math-1.1.0.zip`，16,140,450 字节，SHA-256 为 `eed1cbe13be3637ce6283cbdb74918709ec446bd08e1080d3345cbdb0e94ef4d`。安装包与发布条目相符。1,001 个清单文件中，只有 `manifest.json` 的版本与下列 J04 候选不同。逐一对照 469 个源码文件，差异为 0。

打包前定向回归 124/124。对解压成品运行 `packed-regression.log` 121/121、`packed-integration.log` 15/15、`packed-settings.log` 35/35。53 项工具注册和 8 个拒绝样例通过，包内 Python 3.12.14 五项离线诊断通过。成品隔离 Host 完成后端加载和六页握手。快照仍受下表所列读取限制，另以 Electron 核实节点、连边、读取拒绝及格式错误，见 `archive-snapshot.json` 和 `preview-render.log`。未安装或发布。

**J04 · 1.0.56 之后的本地修复。** 以 `a446eb4` 为基线，代码与测试截至 `810c082`。下列两份副本分别使用工作树原有 SDK 和 Hana Server 1.6.60-beta 配套官方 SDK。两份结果不累加。命令见[验证命令](#验证命令)，本机日志在 `dist/.audit/fixes-56-1217/`。

| 检查 | 结果 | 范围 |
|---|---|---|
| Node 26.13.1、Python 3.12.14 | 两份各 170 个 Node 文件，3,708/3,708。Core 各 256 项，249 通过、7 跳过、0 失败 | 六项需真实 Windows API 与 NTFS，一项缺 `HANA_TEST_DANUS_REPO`。未读取外部研究数据 |
| 官方 SDK 隔离副本 | 53 项工具注册通过，8 个无效请求分发前拒绝。暂存 App 通过后端加载、六页握手及自带 Python 五项离线诊断。Electron 45.2.1 设置场景 35/35 | 静态校验提示无法证明动态依赖。隔离测试只覆盖实际加载的路径。真实模型、任务权限及运行恢复仍按 H01–H06 验收 |
| 预览文档 | 隔离 Host 对两个样本均完成绑定、状态上报和撤销后拒绝。实时看板初始无错误。快照上报 `MATH_SNAPSHOT_UNREADABLE`。另用 Electron 给同一快照提供读取回执，核对两个节点及一条边。拒绝读取复现原错误，坏文件报 `MATH_SNAPSHOT_INVALID`，见 `final-preview.log` | `app-validation-smoke.mjs` 第 135–145 行不提供 `hana.document.read`。宿主回执的 `initial-load-passed` 只确认绑定流程。真实宿主内的快照内容和实时项目仍待 J05 |
| TeX Live 2026 | pdfTeX 1.40.29 实编合成稿。引入文件有占位标记、修改定理假设沿用旧盲审均被拦截。重交付时三份原件的 SHA-256 保持一致 | 审查和引文回执来自夹具。未对真实论文作数学或文献判断 |

**1.0.53–1.0.56 成品补录。** 各版重新计算的 ZIP 大小和 SHA-256 与发布条目一致。按当版源码复跑 `check-package.py`，四份结果与原 `source-check.json` 逐字节一致，差异文件均为 0。下表列出通过清单核对的文件数和其中对照源码的文件数。四版暂存目录静态检查均通过。1.0.53–1.0.55 取自含本地改动的 `3fa10b4` 工作树，解包运行 Python 3.12.14 各通过五项诊断。下列回执均不能替代真实会话与任务验收。

| 任务号 | 改动路径或提交 | 测试名和结果 | 未验边界及待办 |
|---|---|---|---|
| J08 · 1.0.56 | 16,131,867 字节，999 / 467 文件。`ce9ca21f036b67af3de37df4b19d16e0004d0100ba1ec2f19e17c1c0d9960df6` | `focused.log` 3/3，覆盖 Worker 557 字首发、罗马名与宿主 ID 重名、改名后身份及模型。成品 `archive-smoke.json` 后端加载、六页渲染和 SDK 握手通过 | 无 `source.head`、成品 Core 诊断或文档加载回执 |
| J08 · 1.0.55 | 16,131,757 字节，999 / 467 文件。`7e1cd1186b20b42cf822a8f97776b4e85ad2f64e17ac7c4183c5a336d89ab53b` | `tests.log` 4/4，含并发和撤权。`contract.log` 核对 81 工具、288 动作、922 键，正反各 361 例。解包 `packed-director.log` 2/2，建档后重启核名和 `defineApp` 注册 | 无成品启动和文档加载回执。[30ca 观察](confirmed-fixes.md#30ca-实机验收补录2026-12-171055)单列 |
| J08 · 1.0.54 | 16,130,632 字节，999 / 467 文件。`13a1251d53b5a29916eb626e18d8ee97e0a077618614a4c0a902127cf655bb0c` | 解包 `packed-director.log` 2/2，建档后重启核名和 `defineApp` 注册 | 无成品启动和文档加载回执 |
| J08 · 1.0.53 | 16,129,787 字节，998 / 466 文件。`8805962259fee0b184c5ce9534ce92a1e1a1ce367b70cd52cbc198bf7c4ac794` | `targeted.log` 150/150，`director.log` 4/4。解包 `packed-director.log` 5/5，含建档、权限、停止范围、分页和注册。`packed-arguments.log` 53 项注册通过，8 个无效请求均在分发前拒绝。成品 `archive.json` 后端与六页握手通过。两份文档完成绑定、上报及撤销后拒绝 | `live.json` 初始无错误，`snapshot.json` 报 `MATH_SNAPSHOT_UNREADABLE`。`preview-render.log` 单独验证合成图两节点一条边和坏文件报错。未验真实资料 |
| C01、X01、T58 · Director 更新与退役 | [math_researcher](prompts/roster.md#t58-math_researcher)、`private-pool.mjs`、`project/roster.mjs` | `Director saves a private researcher` 覆盖局部更新、旧版本冲突、未结算拒绝、父子名单撤权、退役重启读回与重名保护。App 与官方参数校验器通过 361 组输入并拒绝 361 组多余字段 | 合成数据，未在真实会话中操作 |
| C01、X01、T58 · Director 建档 | [math_researcher](prompts/roster.md#t58-math_researcher)、`private-pool.mjs`、`project/roster.mjs` | `Director saves a private researcher` 验证建项前保存、重启后按名核对、重名不覆盖。`Director losing staffing authority` 验证提交前撤权。App 和官方校验器通过 359 组样例，另 359 组多余字段均拒绝。Hana Server 和官方 SDK 1.6.60-beta 临时副本通过后端加载、六页渲染和握手 | 身份与保存使用合成数据。未在真实 Director 会话中建档 |
| C01–C03 · 独立 Worker 池 | `d528121`，`ui/assets/math-view.mjs`、`researchers.mjs`、`panel.js`、`panel.css` | 设置页保留四个固定角色，原 Worker 仍能从「限时与旧项目」打开。私有池点头像编辑、点「＋」新建，项目授权单独打开。`ui`、`panel*`、`private-*`、`paper-studio-roles` 共 66/66。`npm run test:visual` 通过 35/35，包括复制同名成员后保留头像和点数、授权仍归原成员。空池、窄屏换行与深色预览见 `settings/` | 合成名单。沿用原角色和项目数据，无需迁移。真实会话及派工仍见 H01–H06 |
| J08 · 1.0.52 实机测试包 | `7a25cab`，macOS arm64，发布者 Autinight，`dist/release-1.0.52-001/app-hana-math-1.0.52.zip` | 官方 `pack_app.mjs` 生成 ZIP，共 16,127,987 字节，SHA-256 为 `7290d2cfcb976a7d789ec8de0a12e9457c4fbd0896044b633460ddb625326752`，与 entry 相符。998 个清单项和 466 个源文件核对通过。与 1.0.51 相比仅四个设置页文件、使用说明和版本清单有变化 | 保留 1.0.51。未安装、部署、发布或推送 |
| J04、J05 · 1.0.52 成品复验 | `7a25cab` 独立副本，Hana Server 和官方 SDK 均为 1.6.60-beta，Node 26.13.1 | `npm test -- --test-timeout=120000` 通过 3,655/3,655。官方 `validate_app.mjs --archive … --smoke` 加载后端，六页均完成握手。解压后比对设置页与界面测试使用的文件，内容一致。包内 Python 3.12.14 五项自检、两页笔记逐字回读和不同作者隔离通过 | `live.json` 初始正常。`snapshot.json` 仍报 `MATH_SNAPSHOT_UNREADABLE`，另用合成文件验证两个节点、一条边及坏文件报错，见 `preview-render.log`。真实宿主验收仍待 J05 |
| J08 · 1.0.51 实机测试包 | `78de949`，macOS arm64，发布者 Autinight，`dist/release-1.0.51-001/app-hana-math-1.0.51.zip` | 按后续授权提交全部工作树改动。`887f9d6` 收录 1.0.50 已随包的接续图与署名处理，`d01bc0c` 提交测试与离线原型，`951d8a8` 记录旧图删除。用官方 `pack_app.mjs` 打包。ZIP 共 16,126,340 字节，SHA-256 为 `e662825254494a4dd4313311a2d14e03777d0bfcdb32f7bedc55c860e39d3f61`，与配套 entry 相符 | 仅交付本地安装包。未安装、未部署、未发布、未推送。上一版 ZIP 保留。离线实验未接入 App |
| J04、J05 · 1.0.51 成品复验 | `78de949` 的独立源码副本，Hana Server 1.6.60-beta 同版 SDK，Node 26.13.1。用成品回执目录下的 `source/scripts/check-package.py` 对照该副本。见 `node.log`、`affected-core.log`、`source-check.json`、`archive.json`、`package-runtime.log` | Node 全量 3,655/3,655。接续图、子项目与研究 Core 定向 57/57。成品与 998 项清单和构建副本中 466 个文件逐字节一致，文件权限一致。工作树对照中有差异的 37 个文件均属 Git 忽略的本机 SDK 和界面资源，打包从同版官方 SDK 取用，未覆盖原目录。与上一轮工作树候选相比仅清单中的 App 版本变化。解压后的 Python 3.12.14 五项自检及私人笔记两页读回通过。官方隔离 Host 加载后端并完成六页握手 | `snapshot.json` 仍报 `MATH_SNAPSHOT_UNREADABLE`。`live.json` 初始无错误。另通过同版 SDK 传入合成文件，解压版正确显示两个节点和一条边，坏文件给出错误，见 `preview-render.log`。真实宿主限制和待验项保持不变 |
| J08 · 首次本地交付 | `main` 自 `7432ac4` 起。Git 清单 1.0.49，工作树 1.0.50，沿用原版本。截至 `2427f40`，两份候选的生产源码与 `06b1d5f` 时一致 | 已修改 App、Core、研究和论文权限、界面、测试、文案与文档。已验证范围见 J01–J07。首次交付仅生成核验用候选和临时 ZIP。接手时的 24 个已跟踪改动和 4 个未跟踪文件在该阶段保留在工作树，后续提交见上。清单在本机按 `docs/archive/2026-12-17/docs/checklist.md` 归档，保留本页续记待验项 | X01–X04 已执行。X05 记录分支指导可见性差异并后置。X06–X07 未启用 Hook。X08 的长稿、研究视野自然使用、桌面 HTML 预览和线上拦截成因未验。实际切换前须补 H、T59 和 J05 |
| J08 · 风险与回退 | [迁移边界](#j-联调与交付)中的 J06、[决策边界](#x-已定规则与实施边界)和本表 H01–H06 | 未部署，现用数据无需回退。旧参考资料的续页位置需重新起读。如需查回旧版，在单独目录取 `7432ac4`，接手前的本地改动另行保留。若将来发生越权、错版、漏审或重复送达，先停准入、对账并结清。保全 v2 的项目、配置、作者、Goal、运行、预占、线程和回执，配对还原旧版本与切换前数据副本 | 未结算不换执行器。旧版不得读写新记录，禁止自动重放或启动旧委托。真实私有会话的收件、权限、停止和重启尚无完整证据 |
| J04 · 全量 | `4cb2902` 和保留原有改动的工作树。两份独立副本均用 1.6.60-beta 官方 SDK、Node 26.13.1、Python 3.12.14。命令见[验证命令](#验证命令) | `npm test -- --test-timeout=120000` 各加载 170 个文件。仅 Git 源码 3,652/3,652，工作树 3,655/3,655。均无失败、取消、超时或跳过。Core 分别为 249 项中 242 通过、251 项中 244 通过，均无失败。本地日志为 `source-final.pass5`、`work-final.pass5` 和同名前缀的 `.core` 文件 | 两份 Core 各跳过同样 7 项。`test_windows_io` 六项需 Windows API 和 NTFS，`test_dashboard_memory` 一项缺 `HANA_TEST_DANUS_REPO`。未在 Windows 实机运行。H、T59、J05 分开验收 |
| J04 · 两份输入 | `dashboard-phase2e`、`dashboard-snapshot`、`project-succession-phase4`、`test_closure_seeds_phase1b` | 工作树多出三个 Node 用例和两个 Core 用例，来自接手前的继承图、来源、署名和嵌套层级改动。`worker-handoff-and-events` 和 `paper-studio-roles` 分别保留原有动作和角色写法，`panel` 另逐名核对五个研究角色。两份的 App、Core、测试、脚本和包元数据已按各自版本逐文件比对 | 本机原 SDK 保持不变。另在 `3458a40` 时点沿用本机原 SDK 运行，`checkout.pass4` 为 3,655/3,655，此后至首次交付仅改测试夹具和文档。仅隔离副本使用匹配 SDK。两次结果不累加 |
| H01–H06 | 官方 `validate-app.mjs`、`app-validation-smoke.mjs` 与匹配的 `hana-app-sdk.tgz`，Hana Server 1.6.60-beta | 最终两份本地副本均通过后端加载和六页握手。另在一次性副本运行最小 SDK 探针。`tasks.list` 可用。`role:list`、`agent:list`、`agent:create-from-role`、`session:list` 均无处理器。使用生产 `coreTaskReceipt` 的独立合成任务探针在 `tasks.create` 被 `app/tasks.manage` 权限拒绝，未产生实际任务 | 官方 `APPS.md` 第 200–202 行说明临时引擎的能力边界。本机探针回执见 `h01b/probe.json`、`task-probe/probe.json`。未提供完整隔离 Builder。H01 选择与首发、H02 姓名解析及收件人、H03–04 真实任务绑定、H05 在途与停止、H06 双路送达均未在完整宿主验收。未修改权限或安装实例 |
| G11–G12、T59 本地部分 | [工具、动作与用例](prompts/catalog.md)、[参数与回执](prompts/README.md#工具表怎么用)、[五类错误](prompts/receipts.md#五类错误) | `contract-budget-and-hygiene`、`flat-action-fields`、`tool-normalizer`、`phase3-ownership-and-tool-matrix`、`Wave 1D` 及 T 表各服务。按工具实调权限、普通和严格填空、兼容别名、缺项及矛盾字段、版本、可重读与副作用。357 组参数及其反例均再经官方校验。一线提示按调用角色给出可执行入口 | 注册、参数和回执是本地证据。T59 的最终名称、原生工具及模型可见范围仍待真实隔离会话 |
| J05 · 后端、页面与候选清单 | `06b1d5f` 与同一时点工作树，`validate-app.mjs`、`app-validation-smoke.mjs`、`scripts/check-package.py` | 官方 SDK 的后端及 UI 均来自同版 `hana-app-sdk.tgz`，使用隔离目录。两份候选均通过静态检查、后端装载、研究看板、论文工作室、研究视野、快照、实时预览、设置六页 HTTP 200、渲染及握手。临时 ZIP 逐文件核对。1.0.49 含 997 个清单文件，其中比对源码 465 个。1.0.50 分别为 998 与 466，均零差异。两份候选随包 Python 3.12.14 以 `-I -S -B` 调用诊断和研究入口，五项检查通过，跨运行两页读回 46,064 字节笔记，另一研究员无此记录 | 复用本机已核对清单的 macOS arm64 依赖。`host-git/verification.json`、`host-work/verification.json` 保留清单摘要和核对结果。静态检查提示动态依赖未穷尽。临时 ZIP 和构建副本已清除。文档读取见 J05 界面与文件，实际权限、消息、执行和停止见 H |
| J05 · 界面与文件 | `tests/preview-server.mjs`、`tests/visual-smoke.cjs`、`ui/dashboard/boot.js`，同版 SDK 和 Electron 45.2.1 | 修复旧预览脚本内嵌模板语法后，`npm run test:visual` 通过 31 项，见 `visual-git2.log`。官方临时 Host 对合成快照和示例实时文件均完成绑定、状态上报及撤销后拒绝。实时文件初始状态无错误。快照走到 `hana.document.read` 时返回 `MATH_SNAPSHOT_UNREADABLE`。另在隔离 Electron 中提供合成文件，同版 SDK 实际显示 2 个 Fact、1 条边，错误文档报 `MATH_SNAPSHOT_INVALID` | 同版官方 `app-validation-smoke.mjs` 第 127–144 行只处理文档绑定、上下文与状态，未提供读取。快照真实宿主渲染、实时绑定具体项目仍未验收 |
| J05 · 独立证据 | `paper-compile-service`、`paper-studio-integration`、`research-integration`、`test_memory_phase1` | 使用 TeX Live 2026 本机 pdfTeX 1.40.29 对合成稿件实际编译，正确稿得到 PDF，错误稿取得诊断。引文账本、来源变更、复核、退稿、固定版本、核验决议与 Fact 登记按各自软件用例检查。离线 Pi 请求和现有可选原型分开运行，后者 10/10，模拟 3 个请求，历史中无投影副本 | 未请求在线模型、未对真实数学稿件作结论、未查外部引文。未启用 Hook。没有用编译结果代替这些证据 |
| A01–A02 | `main` 接手于 `7432ac4`，比远端多 1 个提交 | 已读仓库及 Skill。检出清单 1.0.49，工作树 1.0.50。Host 及官方 SDK 1.6.60-beta，Node 26.13.1，Python 3.12.14。接手时 24 个已跟踪改动、4 个未跟踪文件，逐文件保留 | 不据此推断安装版。官方临时包验证见 H |
| A03 | `7432ac4` 与接手工作树，`prompts/checks.md` 的注册器盘点 | 57 工具、200 动作、645 参数键、257 个正反样本。同版 Host 参数检查 33 个研究工具通过。Node 3516 项，3468 通过、45 失败、3 超时取消。Python 241 项，234 通过、7 跳过 | 失败分组见下文。角色可见性和最终请求分开核对 T、H |
| A04–A05 | 接手时已有 A04，`c4bc7a0` | `project-concurrent-delivery` 复现工具缺项和未确认调度。修复工具列表与 enabled、intervalMs，含 `core-runtime` 34/34 通过 | 原有角色和旧项目夹具继续保留 |
| A06 | 反例 `fb2dabc`，`private-pool.mjs`、`project/private-dispatch.mjs`、`research/directions.mjs`、`worker-selection.mjs` | 原先无关模型离线让 Iris 未启动，改显示名让授权版 1 升到 2，更新 A 使 B 报 SUBGOAL_NOT_ACTIVE。改后原输入均通过。目标模型缺失或重复仍拒绝，B 改题或关闭则仅拒改派，A 可交卷。扩展验证撤权、启动中改显示名、无关目录异常。人员与会话 445/445，派工和真实 Core 联调 69/69 | 资料编辑冲突仍按资料版本拦截，授权冲突改用真实授权更新验证。同类问题见后续 A06 各行 |
| A06 纠偏 | `fb2dabc` → `b84ec31`，`fb9af2d` → `main-delivery.mjs` | 派工只核目标，改派只认目标内容，显示名与授权分开。派工、停止与改派定向回归 445 项和 Core 联调 69 项通过。拒收审查后仍可送达独立 Fact，调度 187 项通过 | 子项目、精炼、读取及恢复分别见 X02、T33、G13 与 `project-service` 的 `D04` 回归 |
| A03、J04 运行夹具 | `c4bc7a0`、`tests/helpers/research-runtime-package-fixture.mjs`、`runtime-python-rejection` | 复现缺失旧 Python 模块和隔离包缺失 read-pages 后，修正导入与包内依赖。`core-runtime`、`runtime-python-rejection`、`managed-read-owner`、`research-runtime-permission`、`research-runtime-default-root` 79/79，真实 CPython 及受限 Node 均通过 | 未扩大生产文件系统授权。Windows 的测试替身不能代替真机 |
| A06、T01 恢复 | `project/worker-slots.mjs`、`private-pool.mjs`、`project-recheck` | 复现三种等值对象替换误拒和私有人员定向恢复缺口。核对真实权限、稳定身份、目标运行与唯一归属。恢复、批量对账、核验读取、授权、停止及实际 Worker 联调 480/480，定向复验 27/27。Iris 和 Rowan 并发只停 Iris | 恢复不会根据旧罗马名反推身份。当前成员和不可确认的历史归属分别处理 |
| A07、T09、T20 | `research/verification.mjs`、`research/handoff.mjs`、`research-service`、`research-integration`、`worker-handoff-and-events` | `cold verifiers`、`sole verdict authority`、`B2 bounded handoff`、`F01 F02 F04 F09` 等通过。对照拒绝后重交、前件快照变化、判定和末句冲突、Core 拒写与写后读回。待审和无有效编号不能完成。阻塞与拆题保留摘要，限时交给总结、普通交给 Main、分支交给协调者 | 合成会话和真实 Core。未请求模型，未做形式化证明 |
| A06、G12 恢复和回执 | `project/access.mjs`、`project/main-handoff.mjs`、`project/private-dispatch.mjs`、`error-catalog.mjs`、`37df255` | `project-service` 的 `D04` 原用例要求失效的旧 Worker 模型阻止 Main 恢复。复现 blocked 后改验 Main 可恢复、委托原样保存、实际启动才拒绝、没有重复运行。其余八种恢复阻断均保留。按 Main 真实身份、工具和在途工作校验，不绑定整个项目。项目和权限等 1,550/1,550。私池错误归回五类，恢复建议指向可用操作，定向 198/198 | 首次启用团队仍按 C07 核实明确授权的配置。暂停与撤权保留真实代次约束 |
| B11–B12、B14 | `80024e1`，`core/factgraph.py`、`fact-sections.mjs` | `test_original_sections_and_archive_are_lossless_and_read_only` 旧查询为 31/31/31 字节，原文 82。修复后 82、369、中文 TeX、307 字节理由及 38 字节证明逐字相等。只读前后文件不变，拒绝撤销、重复保留标题、未授权读取和归档前件 | 事件交付见 F02 |
| B13、B15 | `80024e1`、`e56452f`、`7cdf0cd` | `fact-sections`、`horizons-sources`、`paper-source-reader`、`long fact_get` 等 12 项通过。叙述、按号精炼、原文发现、子题预览已对照 | 通知和超页对照见 B13、B15 读取和 B15 消费者两行 |
| B21–B24 | `49fc8e3`，`research/handoff.mjs`、`research/run-execution.mjs` | `research-service` 的 B2 与 `handoff-commit` 共 14/14。旧 blocked 已回成功却开 3 轮且总结无摘要。现首轮三种交卷均只开 1 轮，次轮交卷开 2 轮，无交卷开 3 轮，正常仅 1 次总结。重复、失效、未决、停机、超时、落盘与清理失败均覆盖 | 限时流程。持久项目新事件单验 F |
| B31–B32 | `525d3ba`，`paper-studio/` | `paper-studio-*.test.mjs` 88/88。`paper-studio-tools` 覆盖主编写入与补丁、独立记录归属、冻结、跨行与注释标记、内外交付路径 | 扫描与交付资格独立于 TeX 编译和模型判断 |
| B31–32、T34–T42 | `1151f37`、`paper-studio/`、`profile-service.mjs` | `paper-*`、`phase3-ownership*`、`project-entry`、`profile*`、`agent-ergonomics-wave1/2`、`complete-read-pages`、`skill-contract`、精炼和权限组合 632/632。五种文件声明与执行权限一致，盲读、单独指定文件、并行写入、诊断专写、版本冻结、独立审查、引文账本、编译及交付均核对。旧文件禁用配置仍生效，按实际派工检查必需工具 | 本机 pdflatex 使用合成稿件。盲读边界覆盖可识别结构、文件与标识，无法识别所有自然语言暗示。未调用真实模型或进行外部引文核验 |
| B13、B15 · 读取 | `test_research`、`test_graph_nav_phase2c`、`project-references`、`complete-read-pages` | 369 字节无内部标题命题、307 字节理由、中文 TeX、超页归档逐字比对。50,095 字节命题的通知保留原文，读取两页。参考项目 57,545 字节 Markdown 读三页，57,302 字节命题在搜索和邻域各五页，撤挂拒绝。撤销优先、恢复、派生基座和精炼过滤通过。合并后 Python 251 项，244 通过，7 项按环境跳过，Node 511/511 | 合成数据及真实 Core，未发真实会话 |
| B15 · 消费者 | `proof-refinement-2a`、`proof-refinement-e2e-integration`、`horizons-sources`、`project-service`、`fact-sections`、`test_subproject_phase3a` | 普通与固定来源骨架、叙述保留 82 字节命题。四份大证明与根证明在闭包逐字保留。活动与剪枝均检索到标题后关键词，证明独有词不命中。自动结题区分歧义、自写保留缩进，精炼按号登记命题 82、证明 38 字节。子题预览标识和按号引用通过。72 条记录只推荐一个真实终端，换版不返回误判候选。公开 inspect_source 的 35,850 字节原回复改为 32,509 和 14,562 字节，同版拼回 32 项及其编号 | 预览只用于目录。未评价模型推理 |
| C01–C02 | `047cd3e`，`private-pool.mjs`、`ui/assets/researchers.mjs` | `private-pool` 覆盖空池、模板和配置复制、同显示名、重复罗马名、两服务并发抢名、超过七人、配置损坏和账本丢失。`private-project` 与新旧项目回归共 887/887 | 仅 App 身份与设置。真实实例单验 H |
| C03–C11、X01–X02 | `e4c30b2`、`047cd3e`、`b84ec31`、`12c76e8`，`private-pool`、`private-project`、`main-goal-worker-integration` | 十份角色卡与十一份 Skill 同步。人员、恢复和派工等集成组 1,623/1,623。并发同名只有一人成功，显示名相同可共存。跨项目同名、名称复用、与宿主 ID 撞名均按稳定身份核对。延后建项与明确空名单分开。Director 首发前落实授权，Main、旧创建者和普通助手不能提权。只换模型、显示名不重发介绍，撤权、换任和分支重验 | 交接、升级与书写证据见 C10–C11。Host 中 ID 与姓名的解析顺序单列 H02 |
| C03、D44、J07 看板 | `workspace-dashboard.mjs`、`workspace-snapshot-archive.mjs`、`ui/dashboard`、`ui/assets/researchers.mjs` | 旧授权表单不能把权限交给复用名字的新人，离线编辑不依赖模型目录，父级停接与本地停接分开。看板读取预占成本、核验、请求、送达和结清。`dashboard-*`、`ui`、`workspace-*` 和 `private-*` 回归 258/258，Electron 隔离夹具核对宽窄布局与明暗主题 | 未安装。官方校验与文件预览见 J05，在途核验交错见 D32、H05 |
| C11、J04 工作区 | `operator-interview.mjs`、`project-service.mjs`、`research/run-execution.mjs` | 首次集成快照 3622 项，3606 通过、16 失败、无取消和跳过。修正偏好文本和通信字段、工作区占位、未受领的精炼任务号、旧工具说明及会话工具列表、过长夹具路径。相关 `operator-interview`、`project-operator`、`report-readout-contract`、`research-integration`、`session-naming` 等 274/274 | 运行中已存任务保留原有格式。最终全量结果另列。 |
| C05、J06 | `project-workers`、`main-control-service`、`research/run-store`、`private-results`、`main-events` | `7432ac4` → 新 → 旧 → 再升级合成演练。旧版曾能读新运行、改写新 Goal，分记录写 v2 后均拒绝且哈希不变。先停准入、核验结清，核对历史待启动未自启、同键一次、Main 线程、作者、笔记、配置、点数账与回执。错版只影响原答卷。八人授权一额度，第八位 Iris 开工，Dawn 被拒。未知旧身份给原因且其他项目可用。主线重跑三组演练和 1,623 项回归均通过 | 隔离副本、匹配 SDK、合成 Host、真实 Core。未修改安装实例。回退保留 v2 项目、Goal、运行及账目，只在匹配版本恢复，禁止改成 v1 |
| C10–C11、E07、T58 | `material-read.mjs`、`verification-report.mjs`、`research-integration`、`research-service`、`private-pool`、`main-goal-worker-integration` | 限时规划可读本人建议，总结轮拒绝。`unresolved reports retain` 核对主线与分支提示和存档。`E07 a long review` 核对主线逐页重组、更换来源拒绝和受阻交卷。`controlled-repair` 核对同会话重提。分支连续实测另列。新建、复制、模板同步分查，十份换稿前原文及单字段定制共 30 个旧实例、60 个字段分别升级或保留，十张工作规范 W 各一次。合成 TeX 的单符号、行内和独立公式经委托、私人笔记、命题、证明、核验往返、重开及交卷逐字保留 | 验证装配与传输。未请求真实模型，未验证模型的写作表现 |
| D11–D14、D21–D24 | `project/private-dispatch.mjs`、`private-pool.mjs`、`research/assignment.mjs` | `private-dispatch` 6/6，`main-goal-worker-integration` 的 D11、D14 场景通过。验证同键重放、异参、同文新派、点数争用、拒绝后释放不复活、迟到运行与已知未启动。宿主没有保证稳定调用 ID，按状态返回的决策版本记账，不存 callToken | 父子与精炼见 X02。中断与结算见 J01–J02。H 单列真实宿主 |
| D31–D33、D41–D44 | `research/directions.mjs`、`project/private-dispatch.mjs`、`team-tools.mjs` | `main-goal-worker-integration` 的 D31、D32、D33 通过。A→B→A 一次运行、三会话、三版本，旧会话交卷和旧停止拒绝。核验期间改派仍按 A 登记，B 的默认、跨题和显式空链接分别正确。普通指导保持原会话、文件身份、版本、额度及停止版本。34 项定向和 318 项服务回归通过 | 中断、撤权见 J01–J02。设置与看板见 J07，真实停止见 H05 |
| D21、X02 精炼 | `99158bf` → `3ba85b2`，`refiner-orchestration` | 独立并发和点数各自不足、共同不足、释放和拒绝重放均验证，私有与旧精炼回归 124/124。另测明确拒绝退还全部 3 点，任务不残留运行。父子项目在 `10f4183`、`730fb10` 验证，定向 Core 7 项及跨层 8 项通过 | 声明、回执和职责边界见 T33、T48，主线指导继承按 X05 后置 |
| D14、D22–23、D33、D44、J01 | `project/private-dispatch`、`research/directions`、`main-goal-worker-integration`、`private-dispatch` | 集成组 1,428/1,428。J01 空池四人连续余额 4→3→2→2→3→0→1→4，原拒绝不复活，全停后 Goal 活跃。独立进程断在派工调用前归还预占、断在调用后未确认保留占用，均未重发。父子同账、交卷一次、A→B→A、指导改题与停止、换任、核验、写入未决交错均通过。核对申请、送达、清理和重启后原请求结算，普通 Fact 无余额提示 | 真实处理器及 Python Core，合成宿主与模型回执。界面及正式宿主另验 H |
| E01–E03 | `a57ea2a`、`research/assignment.mjs`、`helpers/pi-requests.mjs` | `main-goal-worker-integration` 的 D14/E02 在同长换字、换文件、换回执、撤权、选具漂移、双实例时均拒发。128 KiB 多字节任务首发全文，工具按 32 KiB 分页拼回，超 1 字节拒绝。官方 Pi 送入离线 streamFn 的 557 字符同题副本，旧版第 2 次、新版第 1 次首次完整 | App 发给合成 SDK 和本地 Pi 请求。没有在线推理或已安装实例，真实权限见 H |
| E04–E06 | `research/{run-execution,verification}.mjs`、`verification-report.mjs` | `E04 E05 E06 same assignment` 直取、空搜再查、从定义自证均通过真实 Core，分别核对原文和实际前件。`research-service`、`research-integration` 覆盖冷审、报告权威、预检、同时送审、撤销、写入故障和正式回读。`test_predecessors_missing_duplicates_changed_and_revoked` 核对漂移 | 合成核验，未评价模型数学能力或查外部文献。事件见 F02 |
| E07、X04 | `verification-report.mjs`、`worker-context.mjs`、`memory.py` | 先复现无分类仅得建议。式 (3) 缺省、null、incomplete、混合分类原档与同会话、换轮反馈均按原文核对，0 入图。超过 512 KiB 的报告逐页回拼，错人、错候选和同长改写被拒。相关 Node 联调 854/854，`test_memory_phase1` 11/11 | 同一题版有效期间读回。私记超限显式提示，不能替代报告 |
| E07 · 分支连续实测 | `b02c54f` 的 `proof-refinement-e2e-integration`，在 `Phase 2 E2E (Blocker 1 + Blocker 2 + Major 1)` 上做一次性变体。本机 `dist/refactor-20261217` 的 `reviews/branch-feedback.patch` 和 `branch-feedback` 保留输入差异与回执 | 首次退稿放入 A、B 两段各 256 KiB 的缺口。原研究员在同一会话用注册的 `math_branch_context` 读回 17 页，含说明共 524,599 个字符、524,607 字节，最大单页序列化文本为 32,768 字节。逐项核对偏移、版本、两段缺口和修复提示。修正重提，分支核验先错后对，仅登记一个 Fact，交卷完成，Refiner 收到，Main 唤醒 0 次 | 真实 App 服务和 Python Core，合成宿主、退稿与核验结论。原 Goal、主线笔记与规范证明不变。一次性变体未计入常规回归 |
| F05 | `main-control-service.test.mjs`、`main-control-service.mjs` | 先加 `F05 F13`，旧调度在正常回复后发 2 次，修复后只 1 次。新 Fact 接续，重启后欠审与额度均保留。旧模式继续单验 | 自然结束不占事件预算 |
| F01–F04 | `main-delivery.mjs`、`main-events.mjs`、`project/private-results.mjs`、`research/verification.mjs` | `F01 F02 F04 F09` 真实 Core 先送 16 位完整编号和登记命题，结清后才送交卷和余额，原文逐页一致。`F02 F04` 测三态、同前缀编号、139/140/141、240/241、4095/4096/4097 和多字节串。只在 run 留摘要正文。首拍、模式切换及名单变化按需通知 | Host 受理和已处理分开。角色实际可见性单验 H |
| F06–F10 | `main-events.mjs`、`main-delivery.mjs`、`main-control-service.test.mjs` | `F02 F06 F07` 等，忙闲及收尾各 25 份独立受理，重复去重。已验 A/B 交错、拒绝、不明、在途崩溃、模型异常和暂停。仅完全匹配的 delivered 终态可抑制提醒，生产根任务没有完整正文，不抑制 | 换任联调见 J02，宿主双路回执见 H06 |
| F11–F13 | `main-control-service.test.mjs`、`main-goal-worker-integration.test.mjs` | 12:17 到事件，12:30 控制，16:00 双到期，单项确认独立。耗尽事件预算仍到期，停止后不再唤醒。新旧调度和项目联调 833/833 | 无 Hook。压缩、换任和历史恢复见 J02、J06 |
| F08、F10、F13 | `main-delivery.mjs`、`main-events.mjs`、`project/private-results.mjs`、`project/roster.mjs` | 换任时交接未结清委托，旧回执损坏保留证据且不重发，撤权扣留不阻断到期审查。结项只确认已引用的 Fact。`main-control-service`、`main-goal-worker-integration` 和精炼等组合回归 839/839 | 压缩、宿主受理及乱序使用合成事件，未安装验证 |
| F10、F13、G12、T02、T11 | `main-goal-worker-integration` 的 `D11 D41 C08`、`F10 F13 a failed Main turn`，`project/private-dispatch.mjs`、`research-tools.mjs` | 先复现两例失败。重启后 Main 直接查询也能取回已受理的交卷，读取不启动 Goal、未唤醒 Main。新旧入口按自己的声明检验，漏任务、指导、凭据或子目标事实给出当前角色可用的字段。严格填空与普通调用、启动和停止对照共 696/696 通过 | 只加载所查项目。正式结果损坏时报未确认，未验真实会话重启 |
| G16–G17、G37 | `80024e1`、`7cdf0cd`，`read-pages.mjs` | `complete-read-pages`、`worker-context`、`research-tools`、`project-references` 和论文等 213 项通过。`memory-phase1` 另核对真实 Core。长文首调有正文，换版、撤挂、撤销拒绝，空、部分与不可用分开 | 单条传输验证见 G14–G15 |
| G21–G28、X03 | `e56452f`，`graph_nav.py`、`read_pages.py`、`research/read-result.mjs` | `test_graph_nav_phase2c`、`test_memory_phase1` 18/18，App 图和权限相关 886/886。覆盖 A–E 双根、α 笔记、孤点、深链、稠密图、超页、换版、只读、限时与分支拒绝。默认 structure 与直接 full 逐边对照，diff 保留原组计数 | ㉘ 已撤回，没有新增三组分页 |
| G31–G36 | `e56452f`，`memory.py`、`test_memory_phase1`、`memory-phase1` | 公共记录跨 Main 和 Worker 逐页比对，私人 offset 按实际条数，节选与正文凭据分开。U+2028/U+2029、坏行和版本漂移已验。read/search 的缺省、空值及 0、50、51、100、101 通过。同版 Host 38 个研究声明通过，非空无关参数按层拒绝 | 撤权、材料与原生读取边界见 G33–G34 |
| G34、T58 材料 | `material-read.mjs`、`research-bindings.mjs`、`research/verification.mjs`、`verification-read-evidence.mjs` | 移除研究和论文原生 read。绑定允许的材料、随包方法、直接前件、覆盖三证据分开，核验读回比对原文摘要。`test_memory_phase1` 11/11。联合 Node 回归 1735 项，首轮仅两条旧清单失败，按新注册和 Reader 指定诊断路径校正后两文件 16/16 | 不接收任意用户 Skill 路径。H 仍缺真实会话验证，撤权与混用游标见 G33 |
| G11、T58 文案装配 | `scripts/sync-prompt-library.mjs`、`tool-text.mjs`、`scripts/check-model-tool-arguments.mjs` | 按实际路径和本入口枚举投递 A、B。研究、管理、精炼、项目与视野组合 545/545，`contract-budget-and-hygiene` 6/6。同版 Host 校验器 42 个研究入口、8 个越界样本拒绝。共享的旧/新 Fact ID 逐路径取稿。注册副本的修改不影响内部校验 | 这是本阶段的数量。完整动作和新增入口见最终目录。未安装到宿主 |
| G33、T07–08 | `research/run-execution`、`test_memory_phase1`、`memory-phase1`、`main-goal-worker-integration` | `test_private_positions_offset_search_and_isolation` 验证短命中全文、长文节选从头读、追加仍读原篇、错域和换版拒绝。G33 同一条 40,000 字符笔记从原委托逐页拼回，读期间撤权原先仍返回末页，修复后拒绝交付。TASK、超长指导、审查原文、词表单符号及改题通过。联合组 991 项通过，另 1 项旧子目标夹具移至绑定 Main 启动后该文件 4/4 | 未读 Hana 管理的真实笔记。分支指导的历史差异另记 X05 |
| G14、T43–T48 长回执 | `workflow-tools.mjs`、`read-pages.mjs`、`refiner-orchestration`、`agent-ergonomics-wave2`、`skill-contract` | 先复现提取已提交而全文回执超过 32 KiB。按 `nextRead` 取同版根证明，多字节、反斜线、引号和中尾条件逐字重组，跨身份、改详情、游标重放写入均拒绝，仅一份版本。列表保留整项，动态有效性每页重算。T47 十三个业务键加一个只读游标。两处 Skill 样本从源稿同步。集成 508/508 | 动态有效性时间只随整条记录返回。分页比较结论、证据与正文，忽略本次重新检查的时间 |
| G11、T58–T59 注册与样例 | [逐项目录](prompts/catalog.md)、[调用样本](prompts/calls.md)、[角色选择](prompts/roster.md#接入位置与互斥选择)、[复查命令](prompts/checks.md#从工作树复查) | 注册器按现行私有池取 T54。预览能力齐全时共 80 个 App 注册名，含 284 个动作。357 组原始参数逐条通过 App 和同版官方参数校验，实值不变。各加未知顶层键均被两层拒绝。T01–T48 和 T58 的 71 个注册说明共 9,134 字节，旧 48 个共 11,218，预算仍为 11,200。十个角色、十一份 Skill 及路径和英文参数通过 | 仅计各自的注册说明，模型单次可见集更小。T59 真实会话改名、可见性与投递仍取决于 H01–H03 |
| G14、T01、T58 等列表 | `research-tools.mjs`、`team-tools.mjs`、`main-goal-worker-integration`、`research-tools` | 实测长项目状态、诊断与人员授权按当前调用人续页，列表保留整项，人员变化后不混拼。集成 445/445、52/52。`math_staffing read` 新增可选 `cursor`。官方参数校验与 App 同步验证 357 组有效输入与 357 组多余字段拒绝，80 工具、284 动作、909 参数键 | 宿主处理后文本见 G15 |
| G14–G15 | `memory-phase1` 的 `Phase 1 end-to-end`、`test_private_limits_and_json_budget_boundary`，1.6.60-beta 默认 L1 单条文本处理 | 用 Node 经 App 读回真实 Python Core 合成笔记，再离线运行同版 Host 的 L1 函数，34 份序列化文本不变。正文 4,000 字节得 4,171，32,597 恰好 32,768，多一字节分 32,768 和 692。40,000 分 32,768 和 8,094。含密集引号的 18,000 分 32,768 和 4,056。中段、末尾条件、搜索续读和逐字重组通过。未分页对照仅剩 26,266 字节，漏掉中段 | 只验证该版处理函数。独立会话的最终请求需 H 验证。保留原写入限额与权限 |
| G13、T13、A06 复核 | `project-references.mjs`、`project-references` 的 `normalizes aliases, resumes by full ID`、`D11 D41 C08`、`E04 E05 E06` | 从实际 App 验 `L²/L¹` 和大小写唯一标签、缺省单挂载、多挂载、重名、完整 ID 优先。查资料只访问选中的原项目，改标签或备注后可按原 ID 继续。撤挂、重挂或权限失效不能续。九动作及服务联合回归 886/886。绑定 Main 无需重复本项目。短号仅供标明可缩写的记录使用，Fact、笔记键和 Goal 审查代次按实际凭据核对 | 旧版参考资料游标须从头重读。不迁移历史文件 |
| T33 | `research-tools.mjs`、`refiner-session.mjs`、`refinement-orchestration.mjs` | 公开管理者 10 动作 26 个顶层键。旧 Refiner 和私有池 Refiner 各 13 动作，只有旧入口有槽位和模型覆盖。新入口从可信会话取项目。正式注册器、固定证明、独立分支、Main 禁权、严格 Schema 与 Skill 相关回归 238/238 | 通用文案及超长回执验收见 G。精炼原有指导差异见 X05 |
| T49–T54 | `954e637`，`horizons/`、`project/access.mjs`、`project/succession.mjs` | `horizons-*`、`permission-writes`、`private-project` 180/180。T54 另入换代联调 378/378。视野长回复续读、来源授权、首写与同署名重放分开，回信和实际送达分开，固定版本派生与名单复核后独立启动 | 合成 Director 和 Host，正式安装、真实消息与模型未验 |
| T55–T57 | `math-context-tool`、`settings-tools`、`dashboard-view`、`paper-compile-service` | `context-probe`、`context-service`、`math-context-tool`、`tool-metrics`、`panel`、`settings-tools`、`dashboard-live-view`、`project-entry`、`paper-compile-service` 共 174/174。按来源区分诊断，未授权不建探针，角色局部故障不阻塞其他设置。预览能力四种组合、跨页解绑拒绝、设置读取失败与指定路径独立。本机 pdflatex 成功及错误稿均核验 | 授权询问和预览协议使用合成 SDK。未调用真实模型，未安装到宿主 |
| T43–T48、G13 | `workflow-tools.mjs`、`project/succession.mjs`、`project-service.mjs` | `agent-ergonomics-wave2`、`project-succession-phase2–4`、`proof-artifact*`、`proof-refinement-*`、`refiner-orchestration`、`revocation-precedence-phase0`、`horizons-project-bridge` 等 378/378。跨项目按完整项目号，未授权不能预读证明，绑定的 Refiner 可传空项目号。规范版、固定版、审核与批准独立。换代接续原题，派生另立题目与授权。已退代回执不指示启动 | T46 不接收名单，私有项目须先建项再独立授权启动。覆盖核验用合成回执，非真实数学复审 |
| T14–T15、C08 | `explorer-service`、`literature-service`、`project-references` | Explorer、文献与项目集成组 916/916。只读会话、六动作、追问失败后的旧轮次归属、超页继续读取、禁止覆盖思考强度、空结果与网络故障逐项通过。官方参数通道 42 项通过 | 合成会话与索引，未联网查证 |
| T03–T04 | `research-tools`、`tool-normalizer`、`check-model-tool-arguments` | 外部只注册五项管理操作，完整合法 wait 在官方参数层拒绝，直调四项 Main 动作也拒绝。旧 Main 八项、私池六项，对照真实绑定、双 Beat、精确时间、换任代次、预算、旧等待及回执。注册与 Goal 集成组 894/894，官方参数检查通过 | 兼容动作移到受绑定的 math_goal_main 覆盖，保留参数与副作用断言。合成 Host |
| T01–T02、A06 | `research-tools`、`worker-slots`、`project-service`、`project-entry` | 外部按名停止、复核，必填项目。旧槽位配置、单停、复核在 math_legacy_workers，旧 Main 六控制与四项视野、新 Main 用 spawn/steer/stop 保留四项视野。doctor 只查可见姓名。项目、偏好、引用、报告、修复、快照、交付、换任、旧槽位和注册组合 1,030/1,030。官方参数 43 项注册通过。建项 workers 的范围检查移至旧槽位配置，双人夹具改为实调配置后派工 | 仅 App 注册及合成 Host，不代表真实 Host 已授予能力 |
| T33、X05 | `project/refinement-orchestration`、`refinement/{scope,store}`、`read-pages` | `T33 branch selection` 同项目双分支实证查询、空命中、选列、任务归属、跨分支导入无写入、变更后身份和超页 L3 只计一次。保存长计划后按号读回，L4 超 40,000 字符的命题逐字拼回。`X02 refinement`、`proof-refinement-*`、`refiner-orchestration`、`agent-ergonomics-wave2`、`paper-*` 721/721，含七路径目录游标、传递前件、审核快照、恢复、固定来源和资源结算 | 合成数据。同条主线指导在分支 Core gm_get 返回 refinement_memory_isolated，worker_context(guidance) 仍可见。按 X05 后置指导继承决策，不改变分支审核或发布权 |
| T16–T19、T21–T24 | `test_memory_phase1`、`test_graph_nav_phase2c`、`test_fact_page`、`memory-phase1`、`test_subgoal_phase2a` | Core 九组 112/112。作者及目标关联、核验日志隔离、正文和索引分离、覆盖与折叠、检索排序、完整 ID、首调与继续、图边及方向半径见 B11–B15、G21–G26、G31–G37。按角色拒绝错域，换版不能拼接 | 参考挂载的读取另见 T13 |
| T25–T32 | `test_main_graph_tools`、`test_fact_prune`、`test_revocation_precedence`、`test_subproject_phase3a`、`phase3-ownership-and-tool-matrix` | 同一组 112 项及 App 的 `Main fact runtime registration`、`revocation beats pruned` 通过。核对末端和闭包统计、双路线对照、可剪后缀及共享边界、基座只读、目标重开、替代和恢复顺序。按号取归档原文不恢复，撤销优先于副本 | 差异只比较两组。已撤回的三组分页未加回 |
| T05–T06、T10–T12 | `research-bindings`、`project-main-session`、`research/run-execution`、`research/verification`、`subproject-phase3` | 旧 Main 保留派题与启动，普通新模式仅 spawn/steer，限时规划用 `math_timed_assign`，总结拒绝再派。B2 三种交卷、同源控制与结果附件通过。普通和覆盖核验用独立声明，报告的作者、候选和问题分类按 B3 验证。父题 14 动作，子题及限时 7 个本地动作，仅获权读者有 list/get。旧子题先复现委派可见，修复后本地创建与拒绝孙级均通过。跨组 1,618/1,618，官方参数层 52 个研究声明通过 | 原有项目按已保存的会话兼容，重新选择时收窄。宿主实际下发仍需 H |
| T13、G37 | `project-references`、`reference-read`、`research-tools`、`main-goal-worker-integration` | 参考读取九动作按挂载范围路由。单一挂载、重名和完整 ID、撤挂、空目录、部分和失败、长文中段条件与跨项目续读均与 G37、T14–T15 交叉验证 | 合成来源，未接触用户研究工作区 |
| T33、T48、G12 权限复验 | `proof-refinement-e2e-integration`、`refiner-orchestration`、`refinement/primitives.mjs`、`error-catalog.mjs` | 原用例允许 Refiner 直接放弃。现由同一终态集合约束两个 Refiner 入口。公开工具与服务均拒绝自行放弃或发布。改由外部确认放弃，主线与规范证明不变。另一任务仍在时分支保持开放。并发拒绝后按给出的本角色工具重新读取，不含另一分支任务号。实测精炼、接续、工具与角色 260/260。官方参数核对 52 个注册通过 | 保留内部已确认的状态转换。正式远程决定未执行。受限导出测试只补共享规则与其依赖两个源文件的读取范围 |
| X06–X08 | `manifest.json` 与本轮 Git 差异 | 未启用 Hook 或请求尾注。保留诊断入口。未安装、部署、推送、调用真实模型或对外沟通 | 仅核对范围。真实模型、Windows 和桌面预览均未验收 |
| X02、D12、D21–D23、T11 | `project/subprojects.mjs`、`project-main-session.mjs`、`private-pool.mjs` | `main-goal-worker-integration` X02 D21 先复现显式子集拒绝，父子并发争最后一点仅一方获准。零余额显式空名单可启动，重读仍为零。撤权再增员不自动恢复子权限，跨题任务不可见。旧槽位、领取、重复提交和调度等合计 653/653 通过 | 精炼与运行中断见 D21、X02 和 J01。合成 SDK，未在实际宿主发送 |
| X05、T33 文案 | `b7d3e40` | Q1–Q4 取受权计划及实际任务。`proof-refinement-e2e-integration` 以实际 Core 核对禁用前件只有编号、末尾条件及不唤醒主线。Q1 旧提案字样更新后 5 个受影响情境通过 | 角色参数拆分见 T33。未运行真实模型 |
| J07 | [使用说明](../packages/hana-math/README.md)、[架构索引](README.md#当前实现)、[路线图](roadmap.md)、[文案入口](prompts/inventory.md)、[工具目录](prompts/catalog.md) | 已对照新旧入口、权限、设置、看板、停止和换任。`sync-prompt-library --check`、`check-docs`、`dashboard-follow-tools` 通过。历史模板按字段升级，完整或局部定制保留。本阶段配套 SDK 的工作树回归 3,652/3,652。最终全量见 J04 | 未改已安装实例。实际升级与投递仍须有能力的隔离宿主 |
| J02、C03、F08、F10、F12–F13 | `main-delivery.mjs`、`project/private-results.mjs`、`main-control-service`、`main-goal-worker-integration` | `E04 E05 E06 same assignment` 对照既有依据、检索、从定义推导，结合 J01、D31–D33、D41–D44 的指导、改派、停止、成功和失败结果。`F08 a failed recipient check` 核对明确未发送可恢复。`F12 acknowledge during final recipient check` 在交卷与双 Beat 交叉时只带未确认项，不发空提醒。`F10 F13 replacement Main` 改罗马名保留归属，撤权后再授权不复活旧凭据。含压缩、换任、重启与离线 Pi 的联合回归 553/553，无跳过 | 进程故障注入见 D14、D22–23、D33、D44、J01。委托、成果和退稿均为合成样本，未调用真实模型。已送出而回执不明仍按原请求对账 |
| J03 | [逐角色交接表](prompts/checks.md#逐角色交接检查)末列与[验收矩阵](design/worker-validation.md#实施前的验收清单)，B、C、D、E、F、G、T 各行 | 16 组角色和阶段按对应测试名核对。B11–15 跨模块同源，J01–02 串联派工、核验与交接，G14–37 验证图与笔记，T13、T33–48 复查参考、定稿及分支。`syncRolePrompts`、`getRoleModel`、`D04 A06 Main recovery`、`J06` 覆盖定制、旧模型、迁移、回退与原始签名。设置及身份相关 187/187 | 无读取、迁移或改写现用研究数据。H 和 T59 的宿主问题单列 |
| J04 · 基线和布局 | [失败、取消与替代用例](#a03-与-j04-的回归对照)、`dashboard-layout.cjs`、`horizons-ui-layout.cjs` | 实际 Electron 布局首次点击移动中的节点未展开长证明。保留真实鼠标事件与正文、滚动、图表尺寸断言，连续帧同一像素时才选点。研究看板、论文工作室的 1200×800 与 390×780 明暗主题通过，视野布局通过 | 软件夹具中的点击与渲染。未绑定真实工作区 |
| J04 · 迟到回执 | `research-runtime-lifecycle` 的 `a late old get receipt`、`research-runtime` 的 `timeout and host cancellation` | 工作树首次复验中前者在 120 秒取消，用本机原 SDK 复验时后者出现 0≠1。35/40 毫秒的测试计时包含真实文件准备。给首个文件定位增加合成 65 毫秒延迟，复现尚未进入 get 即超时。沿用 Node 测试时钟，在目标 start、watch、get 进入后才推进，8 个相邻场景同一延迟均通过，两文件 106/106 | 未改生产代码、超时阈值或清理断言。整套复验见 J04 |
| J04 · 改派结算 | `b02c54f`，`main-goal-worker-integration` 的 `D32 D33 candidate review` | 仅 Git 文件第二轮回归中，改 A 后 B 的第 2 版、笔记和交卷均正确。根任务完成时余额仍为 1，清理结清后才恢复为 2。用现有等待断言检查最终余额，修改 A、修改 B、放弃 B 三例均通过 | 保留原版本、归属和余额断言。未改生产结算条件，仍按 D23 计入在途占用 |
| J04 · 并发额度 | `3458a40`，`research-runtime-lifecycle` 的 `App-wide concurrency semaphore` | 原 SDK 的工作树复验中，六次请求只观测到两路重叠。每两次错开 70 毫秒可复现。现按第三路到位后再观察 15 毫秒。相同错开输入通过，临时把上限改为六会捕获第四路，改为二则超时。恢复上限三后该文件 76/76 | 保留六次全部完成、峰值三、最终归零三项断言。只改测试中模拟运行的结束时机，未动生产并发上限 |
| J04 · 清理期限 | `4cb2902`，`research-runtime`、`research-runtime-lifecycle` 和 `rejection-fixture`。对照 `work-final.pass4`、`marker-all-red`、`refusal-marker-red` 与 `marker-green`、`refusal-marker-green` | 第 4 次工作树回归中，`fixed isolated command` 和 `Windows x64 fixes` 均在 `cleanup-marker` 超时。给打开 `.complete` 加 65 毫秒延迟，重现这两项、四个标记创建与关闭用例和一项拒绝回执用例失败。只在刻意挂起的场景注入短清理期限，同样七项均通过。运行时两文件 106/106。加上 `runtime-rejection`、`research-service` 一并复验 620/620，见 `cleanup-complete`。清理失败、迟到回执和持有预占的断言全保留 | 正常磁盘操作沿用生产默认值。刻意测试超时的短期限保留。生产清理逻辑未改。未启动真实模型或在 Windows 实机运行 |

## A 开工基线

- [x] **A01** 读 [AGENTS.md](../AGENTS.md)、[开发说明](development.md)和 [hana-app-dev](../.agents/skills/hana-app-dev/SKILL.md)。记录分支、提交、未提交和未跟踪文件、App / Host / SDK / Node / Python 版本。调查提交 `f94e20c`、工作树标记 `1.0.50`、本机安装版是不同口径；以接手时实际检出为准。保留并行改动和用户定制，不清工作树。
- [x] **A02** 对照同版官方 SDK、`APPS.md` 或 `APPS_EN.md` 与 manifest。用隔离目录、合成项目、受控时钟、模拟回执开发。禁止直接读取真实研究目录、凭据或原始会话；不伪造宿主身份，不持久化或重放 `callToken`，不放开 `UNSAFE_TOOLS`。
- [x] **A03** 修改前记录[回归基线](#验证命令)，包括失败名称、首因、取消和跳过项。按实际注册清点工具、动作、角色、读写权限和模型收到的 Schema，区分新旧入口、限时与精炼。对本次改动涉及的旧断言，先辨明它保护的行为及适用范围，见[取舍实例](design/worker-validation.md#旧测试的取舍实例)。修缺陷时先在旧实现上复现，再用同一输入验证修复。
- [x] **A04** 校准当前实现的两处旧夹具。[Main 动作测试](../tests/worker-handoff-and-events.test.mjs)显式核对原六项和四项 `horizons_*`，保留创建者专用动作拒绝断言；[面板测试](../tests/paper-studio-roles.test.mjs)补入 Refiner，分别核对五个研究角色和五个论文角色的 ID。本机工作树中用 Node 26.13.1 验证，两个文件 7/7 通过。此结果仅限当时的夹具；若检出仍是旧断言，在 A03 记录差异并重新校准。新模式的动作集合仍由 T02 单独验收。
- [x] **A05** 修复 `tests/project-concurrent-delivery.test.mjs` 的 Main 工具可见性、模拟调度回执和准备失败后挂起。重现 `TOOL_NOT_AVAILABLE`、`MAIN_CONTROL_SCHEDULE_UNCONFIRMED`，核对 `enabled: true`、`intervalMs: null` 等实际字段。原来只在内存补过的 2/2 不计入。
- [x] **A06** 对每项独立约束验证合法操作完整可用、真正越界时无错误副作用。为特殊输入保留专门分支前，先检查通用规则能否处理，或能否[明确失败并只暂停受影响的操作](development.md#限制的设计与验收)。按[限制审查](design/research-tools.md#如何审查一项限制)核对风险依据和同类入口。
- [x] **A07** 固定数学底线：文字研究，按原题的假设、量词、例外和结论执行。Worker 新候选只走 `fact_submit`，冷启动独立 Verifier 核验，校验候选与前件快照，Core 正式写入并读回确认。笔记、文献线索、Explorer 建议和交卷不作为已验 Fact；模型核验不等于形式化证明。

### A03 与 J04 的回归对照

接手时按 `npm test -- --test-timeout=120000` 跑 164 个文件。下表按当时的 `tests/*.test.mjs` 文件名和用例起始行定位 45 个失败及 3 个超时取消。修复后 46 个原名复验通过，另两个改名用例列出新入口。完整检出和工作树的最终总数见上表 J04。

| 文件和起始行 | 基线 | 首因、修复后仍需满足的条件 |
|---|---|---|
| `contract-budget-and-hygiene` 129 | 1 失败 | 48 个说明共 11,218 字节，超过 11,200。精简常驻说明，将动作要求放回对应字段，保留原总额检查。 |
| `core-runtime` 92、110、132、144、162、178、220、229、236、244、265、276、286、302、318、327、335、342、351、356、365、372、390、397、405、415，`runtime-python-rejection` 90、146 | 28 失败 | 运行包夹具引用旧 Python 入口。对齐当前模块，保留正式命令、NDJSON、结果文件、超时释放和看板任务归属断言。Windows 分支是软件夹具。 |
| `literature-service` 10 | 1 失败 | 旧客户端名与查询任务已变。`single fixed POST endpoint, Hana Math request` 核对 URL、请求体、完整原文，另分开无命中与网络错误。 |
| `math-context-tool` 21、85、103、128 | 4 失败 | 旧角色枚举少 Refiner，夹具缺操作人上下文。核对五角色读回、局部错误和探针的独立范围。 |
| `memory-phase1` 143 | 1 失败 | 恢复清单滞后。改由 `Legacy Main sessions recover` 核实旧会话从原生读取迁至按角色的材料和记忆工具。 |
| `operator-interview` 17，`worker-model-discovery` 32 | 2 失败 | 旧偏好标题和开工消息不再代表实际选项。按当前字段逐项比对偏好，核对旧 Main 实际选入的工具、分页与只读行为。 |
| `workspace-deferred-history` 113、145、159、165、179 | 5 失败 | 延迟恢复夹具误启动 Goal。显式创建未启动项目，分开当前身份、历史提名、固定票据和关闭途中读回。 |
| `workspace-init-recovery` 86、96、237 | 3 失败 | 夹具未覆盖项目沿革读取、可见性和可选主题。按实际轮询顺序核对每轮请求数和初始失败。 |
| `project-concurrent-delivery` 265、313，`ui` 418 | 3 取消 | 前两项建项缺当前工具及调度回执，夹具漏传失败导致挂起。补全回执、错误透传，保留并发交付和跨重启对账。面板用例按现行有限重试次数推进计时器，核实挂载结束后不再重试。 |

第一次集成 3,622 项中新增 16 处差异，涉及 `dashboard-follow-tools` 33、`flat-action-fields` 25、`operator-interview` 17、`report-readout-contract` 31/44/55/66/76/89、`research-integration` 932 的四组场景、`session-naming` 118/193/287。第二次集成 3,649 项仅 `mock report stop` 仍失败。更新开工材料和对应示例、角色可见集、报告夹具、命名样本路径后均通过。`flat tools describe the operations they publish` 改查实际动作，读写作用域仍在相邻用例校验。

**替换和退役。** 原生 `read` 的选择用例改验 `math_material_read` 与论文的受限文件读取。旧槽位配置转到 `math_legacy_workers`，旧等待入口只留给旧 Main。`project-recheck` 以 `revalidates ownership` 取代引用地址比较，同值替换可继续，实质换人、任务归属不明仍拒绝。超长正文的整条报错改查版本、分页、完整重组及权限。旧角色快照、工具固定个数、提示词逐句匹配分别由历史升级、注册并集和实际会话投递测试接替。证明、审稿、引文与编译的职责维持独立。

**压力测试。** Python Core 的 `test_long_deep_closure_structure_and_diff_truncation` 通过 1,800 节点链。另用内存图复验 `fact_diff` 的规模阈值。1,601 节点列出共同 1、左 800、右 800，30,881 字节。1,801 节点时 `truncated=true`，列出 0、800、900，32,762 字节，计数仍为 1、900、900。没有实现已撤回的三组分页。这是容量对照，不能用来估计真实任务耗时。

## B 优先修复

### B1 正式数学文本与归档原文

[㉙ 正文读取规则](design/research-tools.md#命题里的小标题不能切掉假设) · [跨模块验收](design/worker-validation.md#正式数学文本的跨模块验收)。入口：[正式记录](../engine/src/hana_math_engine/core/factgraph.py)、[搜索](../engine/src/hana_math_engine/memory.py)、[图查询](../engine/src/hana_math_engine/graph_nav.py)、[参考查询](../packages/hana-math/project-references.mjs)、[复现](design/worker-validation.md#旧服务与合成项目)。

- [x] **B11** 建立一条 82 字节样例：`The outward conormal is radial.`、空行、`## Hypotheses`、`Assume the free boundary condition.`，行间用 LF，末尾不加换行。用模拟核验回执和真实 Core 证明原 `fact_get` 有全文、三个查询仅余 31 字节。
- [x] **B12** Core 和 App 依同一份正式记录区分命题、证明与直觉。保留各段内部标题、换行、多行 TeX、量词及等号条件；不从单行预览反推原文。歧义明确报出，不改 Fact ID、历史哈希和固定快照。
- [x] **B13** 取消 `fact_frontier` 的 180 字节、`fact_pruned_search` 的 300 字节命题和 240 字节剪枝理由截断，同时清除 ㉑–㉓ 的逐条裁切。核对 `fact_search`、参考项目、活动/归档查询、通知、证明快照及下游解析。结构模式不带正文，明确标识的目录预览不得冒充完整 `statement`。
- [x] **B14** Main 可按完整编号只读核对已剪枝事实原文和理由，不必 `fact_unprune`；不改图、不恢复前件资格、不越过撤销或作用域。核验读取前后活跃图和归档内容均不变。
- [x] **B15** 用 369 字节无标题命题、307 字节剪枝理由、中文、多行 TeX 及超页正文逐字比对，不能只看列表 `truncated: false`。按[跨模块验收表](design/worker-validation.md#正式数学文本的跨模块验收)逐项附证：论文骨架与叙述种子、研究视野、自动结题叙述、精炼按编号登记的命题与证明、子项目种子预览。补撤销优先、剪枝恢复、派生基座、精炼过滤与固定证明回归。仅修 Core 不得勾选。

### B2 限时研究交卷 ㉚

入口：[轮次与总结](../packages/hana-math/research/run-execution.mjs) 的 `workerTurns`、`pipeline`、`math_worker_handoff`；[持久项目事件](../packages/hana-math/research/run-store.mjs)；[服务夹具](../tests/research-service.test.mjs)。

- [x] **B21** 在三轮限时 `math_research` 夹具中，第一轮交 `blocked`，记录原先成功回执、实际三轮、总结缺摘要。分别捕获交卷记录、Worker 启动次数和最后 Main 的真实输入，不只断言 `ok`。
- [x] **B22** 交卷成功登记后，待本轮工具和必要结算安全结束，跳过后续 Worker 轮次。正常流程仅执行一次 Main 总结，带交卷状态、完整摘要和有效 Fact ID；与已有的非撤销成果清单区分。修正回执，不承诺即时再派，不补发持久项目事件。
- [x] **B23** 第一轮分别测 `blocked`、`needs_split`、附有效 Fact 的 `completed`，预期均为 Worker 一轮、Main 总结一次；第二轮交卷只开两轮。无交卷仍按原计划。仅 `completed` 必须有已验编号；`blocked`、`needs_split` 可无编号，但须分别说明障碍或拆题理由。提交无效或已撤销的编号、完成时缺编号、候选尚在核验、保存失败都不能误报交卷成功或因此提前结束。
- [x] **B24** 测重复回执、停止、超时及清理失败；不以交卷覆盖异常，不重复结算。普通持久项目仍按既有归属唤醒 Main，精炼仍通知其协调者。单独给出 B2 结果。

### B3 论文权限与交付标记

- [x] **B31** [独立记录的写入权限](design/paper-studio-2.0-methodology.md#独立记录的写入权限)：限制主编直接编辑的文件范围，分别验证 `write` 和 `patch`。台账、盲审、引文审计及读者诊断不得由主编代写；保留规划文档和各角色的合法交付路径。核对拒绝无副作用、冻结保护及独立记录归属。联查 T37、T39、T40、T42。
- [x] **B32** [未完成标记的交付检查](design/paper-studio-2.0-methodology.md#未完成标记的交付检查)：对照单行、裸标记、跨行、注释中的显式占位和无标记稿。骨架可编译，交付时有明确缺口或 `% PROOF_TODO` 须给出位置且不得 `READY`。同时测扫描器和内外两条交付路径，不把普通用语当作数学缺口。联查 T34、T41、T42。

## C 私有研究员和项目授权

入口：[身份约束](design/context-delivery.md#身份与可见范围)、`profile-service.mjs`、`settings-tools.mjs`、`ui/assets/math-view.mjs`、`project-workers.mjs`、`project/access.mjs`、`horizons/access.mjs`、`project-service.mjs`、`research/run-runtime.mjs`。

- [x] **C01 · ⑨** 新私有池初始为空，与全局编程子代理池隔离。保留内置 Worker 模板；支持按模板创建、复制配置、编辑。每人有独立头像、显示名、罗马名、英文简介、工作规范、模型、Provider、思考强度和 `Cost`。复制只复制配置，不复制稳定身份、笔记、会话、授权或任务。
- [x] **C02 · ⑨** 显示名只供 Austin 在设置、看板、后台和署名处查看，可中英混写、可重名。罗马名由 Austin 指定，全私有池唯一，不另取项目别名，不自动编号。新增、复制、改名在保存前核查，查重与保存不可被并发抢占；编辑排除自己，重名拒绝不伤原记录。
- [x] **C03 · ⑨** 后端用稳定身份及配置版本维护署名、任务、回执、私人笔记。同一人在多项目保持同一罗马名，但逐项目授权和隔离笔记。新成员复用旧名称不能接管旧身份。只改显示名不改调用名、不刷新团队名单。
- [x] **C04 · ⑨** 系统生成的 Agent 名单、工具参数、启动、状态、派工、指导、停止、交卷、退出、错误与恢复消息只按授权罗马名寻址，不输出显示名、槽位、模型、Provider、强度或内部人员 ID。后台把罗马名映射到获准身份。测试同名显示、同一人跨项目、罗马名与他人 Host ID 冲突、两人并发抢同名。
- [x] **C05** 取消新池对旧七个编号槽位的依赖，验证超过七人的名单可完整保存和使用；不要把注册总数当作并发额度。旧项目保留旧模式、原始作者键和已派未启任务，映射只在后台。遇到无法确认的旧身份应说明原因，不自动合并或截断名单。
- [x] **C06** Director 接收 Austin 的名单与 `Capacity`，按罗马名解析，先持久化项目授权者、名单版本、成员及配置版本、额度，再允许首次启动。覆盖默认自动启动、显式延后启动和恢复。授权本身不启动 Worker；明确空名单不等于缺字段，缺授权不开放全池。
- [x] **C07** 罗马名缺失或冲突、配置失效、模型不可用、未授权时阻止启动并说明原因，显示名相同不阻断。首次提示、工具可见范围和实际派工校验读取同一份授权。更新核对预期版本；提交前复核会话、Main、Goal 代次、成员及当前权限。撤权后不能靠旧名单、旧游标或旧消息重新取得权限。
- [x] **C08** Main 仅见职责、Cost、可用状态及 Capacity。仅在换任、授权、罗马名或人员状态实际变化时按需更新；只换模型不重发介绍。新模式不要求 Main 先查模型，不能用旧 `assign/start` 参数覆盖模型或思考强度。核查 Explorer 覆盖入口；Explorer 仍只读，Verifier 由引擎安排，不是可派 Worker。
- [x] **C09** 新模式只有 Austin 的可信管理入口和经核实的 Director 能扩大授权名单。Main 只能调度已授权人员。核对换绑、复制、改配置、改角色、旧入口与恢复不能绕过授权；改配置、停接新任务与停止在途工作各自处理。子项目和精炼按 X02 共用准入检查。
- [x] **C10 · ⑪** 从[角色卡](prompts/roles.md)和[当次消息](prompts/README.md#取稿路线)取稿，按[角色契约](design/role-writing-contract.md)逐阶段核对本人实际收到的身份、工作规范、工具和消息。读题指引归开工消息，审查范围与时点归 Beat，不把派工、停止和工具教程重复写进角色或每份委托。另验同事看到的授权名单，不照抄宿主可能夹带模型信息的 `description.md`。保留用户定制。
- [x] **C11 · ⑪** 内部研究、角色指令和工具说明用英文。按[共用书写规范](design/role-writing-contract.md#三每句话只承担一种工作)，每个角色的 `AGENTS.md` 只写一次 TeX 要求。抽查委托、笔记、命题、证明、核验意见与交卷摘要，确认新写的单个符号、行内及独立公式均用 TeX。保留原题、直接引文和历史原文；面向 Austin 的文字按其语言。分开测试新建、复制、模板同步和旧实例升级。

## D 派工改题额度和停止

入口：[派工与开工](design/context-delivery.md#派工与开工)、`project/worker-slots.mjs`、`idempotency-store.mjs`、`project-main-session.mjs`、`research-sessions.mjs`、`research/run-execution.mjs`、`research/run-store.mjs`。

### D1 一次派工只启动一次

- [x] **D11 · ⑤** 普通持久项目新模式的 Main 用 `spawn` 启动空闲成员，用 `steer` 指导或明确改派。取消这一模式公开的 `math_assign` 加 `math_project_main(start)` 两步流程及绕行入口，不增加 Worker `reply` 或 `close`。保留状态、停止、Goal 启动与生命周期；不误删限时派工、Explorer 追问、旧项目或精炼专属操作。
- [x] **D12** 核对当前 Main、Goal 代次、名单版本、成员、子目标、空闲状态和额度。检查与预占不可被并发派工插入，保护范围须覆盖共用额度的父子项目。相同请求先认领已有结果。通过后才记录意图和预占。模拟两个并发请求，证明不能在写题与开工之间换题或抢占。
- [x] **D13** 固定请求身份、操作者、项目、配置版本、委托版本、完整任务摘要、预占和实际运行尝试的对应关系。核实宿主是否提供稳定操作标识；不足时验证持久票据方案。相同文字可以合法派两次，不能只按正文哈希去重；同键异参不得执行第二次。
- [x] **D14** 绑定运行、会话、工作区、工具权限和任务快照后才发首个模型请求。区分已受理 `accepted`、已启动 `started`、等待核验、终止、清理结算和消息送达。启动超时先对账，不盲发；迟到的运行编号归原请求。测双击、进程中断、重启、换任、清理未完和拒收后恢复。

### D2 并发按点数结算

- [x] **D21 · ⑬** `可用点数 = Capacity − 同一额度下所有未结清 Worker 的 Cost 之和`。父子共用一份额度，精炼同时受自身并发限制。`Cost`、`Capacity` 只取正整数，余额可为零。Cost 取启动快照；一次预占转运行只计一次。Main、冷启动 Verifier、只读 Explorer 不算池中 Worker。与模型费用、Goal 事件预算分开。容量是上限，不是填满目标。
- [x] **D22 · ⑬** 预占、明确未开工后撤销预占、正常交卷或异常退出且实际结清时，随对应回执报告“剩余 / 总额”。不另发余额提醒。授权、普通指导、同运行改题、送审、Fact 通过不改变余额；普通 Fact 不带余额。
- [x] **D23** 启动结果不明、核验中、仅已请求停止、清理未确认时继续占点。按已存预占、启动快照和结算回执重建占用；迟到、重复、双路回执均只扣还一次。父子并发争最后一点最多一方成功，重启后合并对账。旧消息上的余额不是新的授权。
- [x] **D24 · ⑭** 不足时在占点、改写 `TASK.md`、创建运行之前立即拒绝，说明所需点数与当前可用量。不排队、不重试、不换人、不替 Main 停别人。额度恢复后重放旧失败请求仍不得启动；Main 重新判断并新派工。

### D3 指导、改派与答卷归属

- [x] **D31 · ④⑤** 普通 `steer` 只送建议，不改题、不改版本、不覆盖 `TASK.md`、不重启或重扣点。明确改派须给完整新任务，确认当前运行可以切换才产生新版本。不能只凭文件已更新认定 Worker 已换题。
- [x] **D32 · ④** 当前工具批次先完成。候选已送核验则按原版本保存核验结果再判断能否切换。作答版本随笔记默认挂接、候选、核验和交卷流转；保留研究员明确指定的跨子目标链接和显式不挂接。不可事后把未知版本补为最新版本。
- [x] **D33 · ④** 版本比较和写交卷不可被改派插入。测 A→B 与 A→B→A：三次委托版本各异；新笔记与新答卷归实际作答对象，旧答卷不能结束新题。与停止、交卷、核验、重启、换人交错测试。投递不明报待确认，终止或换人报未送达，绝不把建议递给下一次运行。

### D4 停止的对象与时效

- [x] **D41 · ⑮** 只收紧普通项目 Main 的 Worker 停止入口。明指一人只停此人，明指全体才逐一停本项目全部 Worker。漏填、空值、无效名、相互冲突的范围均在任何副作用前拒绝；测试严格 Schema 填 `null` 及归一化后的真实参数。`force` 不代表全选。
- [x] **D42 · ⑯** 将 Main 作决定时所指项目、代次、成员稳定身份、派工与委托版本关联到停止请求，后端在同一保护范围内核对并登记意图，不让 Main 手抄内部编号。原题结束、换题或无法确认时不触碰新任务、不释放点数、不自动再试。
- [x] **D43 · ⑯** 测同一人新运行、同运行改派、A→B→A、换任、迟到回执。对照：只收到普通指导仍可停；原委托已受理但运行编号迟到，取得编号后仍要执行有效停止，不漏清理。
- [x] **D44** 界面区分请求停止、已送达、清理已结清。处理停止中的候选、Verifier 和 Core 写入。Worker 全停不改变 Goal；Goal 暂停不全停，Goal 停止、结项、内部级联保留原清理范围。

## E 首条消息与数学核验

入口：`roles/main/card.json`、`roles/worker/card.json`、`roles/worker/skills/direct-proving/SKILL.md`、`worker-context.mjs`、`research/verification.mjs`、`verification-report.mjs`、`research-mode.mjs`。

- [x] **E01 · ①②** 普通 Worker 启动行仅移除重复的本项目 UUID 前缀，用罗马名替换槽位；保留子目标、轮次、超时和纯文字要求。首条消息附完整委托，仍保存 `TASK.md` 与回执。不得删原题、操作者要求、参考项目完整编号、核验及交卷约束。
- [x] **E02 · ②** 发出前核对路径、所有者、文件稳定性、SHA-256 与运行固定摘要；不能从可变文件反推原摘要。启动消息和工具回复的通道限制分别实测，给后续核验反馈留出空间。测换文件、同长篡改、旧回执、中文、公式、量词、例外和末句。超出真实通道能力时只允许可校验的同版续读或明确失败，禁止静默节选；实验用 16 KiB 不是产品上限。
- [x] **E03** 在首个实际模型请求副本核对完整任务，不只看提示构造函数。用合成 557 字符任务对照旧流程，记录正文首次可见请求序号。保留 `math_worker_context(assignment)` 作改派、压缩和恢复查询；同会话不重发整题，新会话补正确题版、状态和反馈。
- [x] **E04 · ⑱** 同步移除启动提示、角色 Orient 规则与证明 Skill 中的固定检索次序。仍读 `PROBLEM.md`、`OPERATOR.md`，核对当前指导和已绑定子目标。题目已经收到就不强制再领，检索取决于数学需要。
- [x] **E05 · ⑱** 同题测试已知编号直取、关键词搜候选、从定义自证三条路径。遇陌生符号查术语；查询为空不推出不存在。实际依赖必须核对条件与证明，不满足时补证、换引理或自证。外部定理核实假设和原始定位，外项目 Fact 不作本项目前件。
- [x] **E06** `fact_submit` 写清证明、实际使用的本地前件和外部引文，不靠未送给 Verifier 的元数据。`pending` 后结束当前模型发言，待核验再继续，不重复提交、不提前交卷。测预检拒绝、前件漂移、未决、驳回、撤销、正式写入及回读失败；只有已验并登记结果可生成成功通知。
- [x] **E07** 退稿时向原作答 Worker 交付核验摘要、每一处问题的位置和原文、实际修订建议。`reason` 只作附加分类；不填、`null`、`incomplete` 三组用同一式 (3) 缺口逐字段核对存档、同会话反馈及换轮恢复。均不得丢问题、编造原因或入图。`unresolved` 不作证伪，运行故障不作退稿。

## F 事件投递与定期审查

入口：[消息交付](design/context-delivery.md#消息交付)、`main-control-service.mjs`、`project-service.mjs`、`project/primitives.mjs`、`research/run-runtime.mjs`、`research/run-store.mjs`、`project-main-session.mjs`。

- [x] **F01 · ⑪⑫** Main 启动与首拍合并一次：项目目标、获准名单、当前模式与策略、首次审查和必要查询入口。模式切换、恢复、真正到期的 Beat 仍有完整对应指引。普通报告与审查同送时，分别构造正文。
- [x] **F02 · ③⑥⑩⑫** 普通 Fact 消息只含 `Verified Fact`、完整 16 位小写十六进制编号及登记命题原文。去掉重复剪枝教程、项目抬头、人员、余额、证明、强制全局检查和派工命令。通知和交卷两处都不得截成 8 位；测同前缀编号可直接查回，不补零、不猜测。回读异常时说明原文未附并保留完整编号，不能用摘要或候选冒充。
- [x] **F03 · ⑥⑫** 调整 Main 操作规范中 “On beats or wakeups” 和 “Then dispatch idle workers.” 等旧指令。普通进展由 Main 按需查证明、图或笔记，不强制扫全图或填满空位。保留原有剪枝权限、两种研究模式和战略审查职责。
- [x] **F04 · ⑰** 三种交卷都原样传递已保存摘要，取消 240、140 个 UTF-16 码元的两次截断和合并空白。保留换行、缩进、公式、末句、状态和所有有效编号。无交卷的退出不编造摘要。测 139/140/141、240/241、原 4,096 UTF-8 字节边界及多字节串；非空要求保留，输入上限按 A06 重审。另测宿主无法完整接收：保留可核对原文并标明未完整送达，不能把登记成功说成完整送达；连登记都未完成时不得报交卷成功。
- [x] **F05 · ⑦** 先为审查保留建立反例测试，再移除普通 Main 的 `wait`、`continue_work`、强制 `waiting` 和无新输入的自动续跑。同步工具、模板、提示、错误、恢复及测试。结束回复不暂停 Goal、不停 Worker、不重置预算；用户、Director、模式切换、事实、交卷、异常退出及 Beat 可再次唤醒。
- [x] **F06 · ⑧** 去掉 Fact 45 秒、交卷/退出 3 秒和事件冷却 20 秒。登记或结清后核对权限、项目状态、收件人、去重、事件预算，立即向绑定会话提交。不要求 Main 空闲或先等候；保留暂停、停机和预算限制。优先沿用 `sessions.send` 自动路由，不中断当前工具、不重建 Main，不混同于 Main 向 Worker 发的 `steer`。
- [x] **F07 · ⑧** 去掉按 `workerId + kind` 合并、`slice(-8)` 和旧队列容量淘汰，不另建等待空闲或凑批的队列。分别测 Main 空闲、忙碌、收尾、同运行连续 9 个不同 Fact 再重复第一条、超过原队列总长。无须推进旧定时器；正常受理下 9 份各提交一次，不要求模型启动 9 轮。
- [x] **F08** 项目内分别关联每次运行终态和每个新 Fact；保留原文与投递证据。区分待发送、发送中、受理、投递、业务处理、审查确认。按实际收件人、代次、尝试核销。发送 A 时到 B，A 的回执不能清 B；串行调用返回即发 B，不拼回 A。拒收与不明分开处理，不明先对账，换任后不盲重放。
- [x] **F09** 对照根任务 `next-step` 与 Goal 事件两路。只有确认父会话、任务、原运行、同一尝试和终态正文完整送达，且 `getDelivery` 为 `delivered`，才能抑制尚未发出的同一提醒。`published`、受理或无可信尝试号不够。不压掉中途 Fact，不双还点、不重复派工；不承诺网络物理恰好一次。
- [x] **F10** 宿主已受理但模型出错，保留未处理结果；只用有证据的业务动作确认处理，否则留给后续审查。不为每个 Fact 新增确认工具。测在途崩溃、乱序、重复、换任与恢复；原文留在 run/Core，不能从状态猜测已读。精炼结果不唤醒原 Goal。
- [x] **F11 · ⑦⑫** 保留 30 分钟控制和 4 小时战略 Beat、首次审查、同类漏拍并到最近锚点和原有预算。控制检查研究员、子目标、公共记忆；战略复评总目标、证明依赖与替代路线。普通事件或全员空闲都不重置锚点；最后交卷后 Main 可不派工，下个控制点复查。
- [x] **F12** `Goal.due` 才是待办；`notified`、回复、压缩和换任不算完成。`acknowledge` 精确核对项目、`goalId`、`generation`、审查类型及实际 `controlAt` / `auditAt`。不能替旧确认补最新代次。12:00 启动、12:17 到 Fact、12:30 控制、16:00 双到期，单独确认其一不能清另一项。
- [x] **F13** 测正常结束 → 新 Fact → 重启，以及略过确认、压缩、换任、暂停与已停 Goal。再将普通事件预算耗尽，推进时钟到 Beat：到期义务仍在，自然结束不重置预算。按当前绑定重读欠审与在途结果，留待下次有效输入或定期审查，不能循环自唤醒、吞掉义务或自动复活已停项目。

## G 研究工具与完整读回

入口：[研究工具方案](design/research-tools.md)、`research-tools.mjs`、`tool-normalizer.mjs`、`research-bindings.mjs`、`research/primitives.mjs`、`fact-page.mjs`、`project-references.mjs`、`literature-service.mjs`；Core 的 `research.py`、`worker_context.py`、`memory.py`、`graph_nav.py`。

### G1 所有工具使用同一套验收方法 ⑲

- [x] **G11** 从真实注册清单和角色实际可见表出发，逐个完成 [T 表](#t-全工具逐项核对表)。每个动作记录常见任务、调用者、最少输入、默认值、成功样例、部分成功、失败恢复及副作用。先审行为与权限，再按[工具写作契约](design/tool-writing-contract.md)接入[文案表](prompts/README.md#工具表怎么用)中的英文工具说明、参数和情境回执。不得只改说明、照搬样例或每次派工附整张表。重跑文案预算测试时对照[既有超限基线](design/worker-validation.md#原型与回归结果)，按 A06 审查限制依据。
- [x] **G12** 对照声明、严格和普通 Schema、可空/缺省/别名冲突、归一化、路由、服务权限、Core、结果校验和宿主最终文本。处理五类错误：输入、可恢复状态、权限、用户决定、内部错误。只提示缺什么和下一步；不泄露无权对象，不把局部失败伪装成空结果，不用模糊匹配消解矛盾指令。
- [x] **G13** 可信绑定已有的当前项目与身份不要求重复填写。跨项目须能唯一确定目标；项目显示短号不能作真实 ID。参考标签允许唯一匹配，同名消歧，复访原始完整 ID。Fact、笔记给可直接读取的完整键；授权、完成和审查的代次依据不得省略。
- [x] **G14** 校验整个序列化回复，计入转义、元数据、标点、游标与外层包装。当前宿主普通工具文本按 32 KiB 单次传输预算分页，不把它当正文上限。列表优先给完整条目；单条过长明确片段、未完和续读位置。保持 UTF-8、原换行和 TeX，逐页核对权限、内容版本、查询范围；撤权拒绝，换版提示重读，不混拼。
- [x] **G15** 对照 Core、App 和宿主处理后的内容。测恰好放下、序列化转义后超限、4,000 / 40,000 字节、正文中段和末尾有条件的案例。不能靠缩小写入限额、让研究员手拆、改读私人文件或扩大权限达标。保留经过论证的真实资源上限。
- [x] **G16** 核对 `math_worker_context` 长指导及任务恢复、`math_reference_read` 的挂载证明/记忆/材料和论文侧同类读取；参考项目续页重新核实挂载与权限。用合成的 10 条各约 3,300 字节命题和定理分别测 `fact_search`、`search_arxiv_theorems`，编号及正文可取全。文献线索仍需独立查证。
- [x] **G17 · ⑳** `fact_get` 不传游标：短文一次读全，长文首调直接交付非空 `markdownFragment`、未完标志和 `nextCursor`，不得先空回一次要求重试。保留显式 `cursor: start` 起页。按页拼至 `nextCursor` 为空，逐字核对原文；换版、错项目、错误偏移或撤权都不能接续旧页。

### G2 图查询 ㉑至㉕

- [x] **G21 · ㉑** `graph_neighbors` 支持 Fact 或子目标起点，`dependencies` 仅沿前件、`dependents` 反查使用者、`notes` 查关联笔记、默认 `all` 双向。笔记不成前件。两个定向视角不得借笔记或共享前件绕入旁支；默认 `all` 允许沿双向邻域遍历。保留关系类型、方向和起点。
- [x] **G22 · ㉑** 默认一跳，任意正整数半径，按实际可达节点和边工作，不按给定深度预分配。起点 `hop=0`，邻居取当前视角最短跳数，区别于图深。每条 Fact 有完整 ID、命题、直接前件、图深及跳数。测稠密一跳、三跳、无邻居、受限可见范围和跨页换视角。
- [x] **G23 · ㉒** `fact_graph_map` 的 `structure` 只给完整编号、结构和统计，保留孤立节点、子目标和有向关系；`full` 同图另给完整命题，不附证明、研究笔记或核验记录。两种均能直接调用；不自动扩大已解决或折叠范围。省略 `mode` 等同显式 `structure`。
- [x] **G24 · ㉓** `fact_closure` 含指定根及递归前件，多根取并集，共享前件去重，稳定拓扑顺序，保留直接依赖边和规模、深度、证明字符数。排除无关后件、笔记和子目标。缺省 `structure`，可直接指定 `full`，两种模式含义与全图一致；列表也能续读，不重复整列，不以删末尾节点凑预算。与 `fact_prune_preview` 共用部分输入校验，需以旧合法和非法请求对照，不能连带改变剪枝预览参数或权限。
- [x] **G25** ㉑–㉓ 绑定项目、起点或根集、视角、深度、筛选、模式、图版本和授权。测试原 180/300 字节之后有假设、单节点超页、孤点和交叉依赖；拼回后结构与完整模式的节点和有向边一致。不能把预览或最后一页标成全量结果。
- [x] **G26 · ㉔㉕** 只向已绑定的普通持久项目 Worker 增开只读 `fact_closure`、`fact_diff`。同步角色表、工具发现、分发、Worker 只读响应校验和 Core 判断。不得开放整组 `MAIN_GRAPH_READS`，不授剪枝、恢复、撤销和其他 Main 权限。不改变限时、Verifier、精炼范围。不可见节点或统计不得泄露，残缺闭包不能冒充完整结果。
- [x] **G27 · ㉕** `fact_diff` 可直接给左右各一组末端编号，不用预查闭包；给共同、仅左、仅右集合与统计。不把集合差异当成逻辑等价或不可替代性，不按 Beat 或次数强制调用。`truncated` 时各组计数仍以完整集合为准，不得从未列出某 ID 推断未用到它；必要时查闭包。不做㉘三组分页。
- [x] **G28** 用 `A→C→D→E`、`B→C`，笔记 α 连 C。从 A 指定 `dependencies` 三跳查得 C、D、E，不含 B；从 C 用 `dependents` 一跳得 A、B，`notes` 得 α，默认 `all` 一跳得 A、B、D 和 α；A 闭包次序 E、D、C、A，双根只列一次 C/D/E；A 与 B 的共有项含间接前件 D。交换两侧独有项互换；相同输入独有项为空。与相同权限下的 Main 对照，确认无写入。

### G3 研究笔记与三处小修

- [x] **G31 · ㉖** `gm_search`、`gm_recent` 只作目录；有 ID 可直读 `gm_get`。短文原样，长记录首次就给正文第一页，按同版读完。Worker 写入后由 Main 和另一授权 Worker 分别读取，比对正文、证据、公式及相关字段。审计频道、私人记忆和精炼隔离不变。替换只断言超限拒绝的旧用例。
- [x] **G32 · ㉗** `math_local_memory` 保留 `append/read/search`。`offset` 跨笔记，按本批实际条数推进；`cursor` 定位某篇内部。请求最近 10 条、只能容纳 6 条时下批从 6 开始；若最新一条独自超限，立即给首段，分开标明“这条还有下文”和“还有更早的笔记”。
- [x] **G33 · ㉗** 搜索短命中给全文，长命中给明确标注的匹配节选和从头读的凭据。用 `read` 从头读取，正文返回的下一凭据才是接续位置。不得把节选当作第一页。追加新笔记后仍读原篇；换身份、跨项目、换版、撤权、混用公私凭据均不能取得不应见的内容。
- [x] **G34** 公私笔记共用分段计算，各自授权。测试同一研究员跨轮恢复、另一研究员不可读、旧槽位/不同项目隔离，宿主处理后中段条件未丢；核查原生 `read` 不绕过边界。补 App 与 Python 两端的正反回归。
- [x] **G35 · 小修一** JSONL 只按记录换行解析，避免 `splitlines()` 把正文 U+2028、U+2029 当新记录。普通 LF 作对照；旧记录无需改写，`gm_recent`、`gm_search`、`gm_get` 均可取回，损坏记录不能伪装成正常记录。
- [x] **G36 · 小修二** 私人笔记 `limit` 按操作对齐声明与实际能力，现行 `read` 1–100、`search` 1–50。测缺省、`null`、0、50、51、100、101 和夹带无关参数。不得一层承诺可用、下一层无解释拒绝或暗改查询。
- [x] **G37 · 小修三** 参考项目 `docs` 分别测确无子目标、子目标读取失败、仅部分可读。保留可用文档和真实计数，部分标未完，失败标不可用；不能统统返回空数组或泄露未挂载项目。

## T 全工具逐项核对表

**接手基线按注册器并集统计。** 当前声明、角色可见范围与迁移去向见[工具目录](prompts/catalog.md)。在改动前的工作树中，以模拟 SDK 收集 [App 入口](../packages/hana-math/index.js)所用注册器的定义，不执行工具：研究 33、论文 9、工作流 6、视野 6、上下文 1、设置 1、可选预览 1，共 56 个常规入口，加预览为 57。按各工具的 `action` 枚举和 `paper_dispatch` 的 `actionNames`，共核对 200 组「工具、动作」组合。无 `action` 的工具仍逐一列出；`section`、`status`、`decision` 等选择项另查。下列动作是改造前的盘点，既不要求保留废弃动作，也不授权未定的新动作。Host 内置工具、别名、页面路由和 Core 内部操作不另计数。

**逐动作核对。** 从[工具索引](prompts/catalog.md)进入对应的动作、参数、回执与合成样本，按 G11–G15 审阅行为与文案，核实各角色可见、可执行的范围及原样保留字段的理由。登记旧入口的去向或退役理由，新增工具或动作追加在表末。已明确后置的功能只核对契约和兼容性，不借重写改变权限。

**共用测试，分别取证。** 每个保留或新增的动作都核对合法调用、真实拒绝和相应回执。共用规则可用一组参数化测试逐动作验证，不能以一个入口通过代替其余入口。检索另测空、部分、超长，写入另测重放和失败后状态。

### 研究与项目 33 项

来源：[研究注册器](../packages/hana-math/research-tools.mjs)、[角色工具表](../packages/hana-math/research-bindings.mjs)、[Main 会话](../packages/hana-math/project-main-session.mjs)。

- [x] **T01** `math_project`：逐项核对 operator_read、operator_save、ipc_usage、set_max_rounds、set_research_mode、configure_workers、attach_reference、detach_reference、create、resume_setup、list、status、start、stop、result、graph、dashboard_snapshot、dashboard_overview、dashboard_follow、dashboard_unfollow、worker_models、doctor、recheck、reconcile_runs、verification_reads、finalize、summary、summary_status、summary_result、summary_stop。分清管理者、Main、旧项目、启动前授权和诊断副作用。
- [x] **T02** `math_project_main`：status、start、stop、worker_models、doctor、result、horizons_search、horizons_nominate、horizons_reviews、horizons_reply。新模式派工与停止对照 D；按批准范围另验动作集合，去掉选模依赖，不删视野动作，不混入创建者权力。
- [x] **T03** `math_goal`：start、resume、status、pause、stop、acknowledge、wait、continue_work、complete。逐动作核对入口角色、绑定和兼容分发，不留新 Main 绕行旧等待流程的路径。
- [x] **T04** `math_goal_main`：status、resume、acknowledge、wait、continue_work、pause、stop、complete。按 F05 移除新 Main 的两项等待控制，仍须验证精确 Beat、换任和原预算。
- [x] **T05** `math_assign`：普通新模式退役独立派题，核对 `spawn` 与 `steer` 的替代路径；不破坏旧项目和限时规划轮。不是新增一份同名注册。
- [x] **T06** `math_research`：run、status、result、stop、setup_status、set_tool_mode。保留限时和归属语义，重点重测 B2、结果与终态。
- [x] **T07** `math_worker_context`：assignment、guidance、glossary 三个 section；题版、超长指导、精确符号和项目/全局定义来源。
- [x] **T08** `math_local_memory`：read、append、search。落实 G32–G34、G36，不开放给其他研究员。
- [x] **T09** `math_worker_handoff`：completed 须附有效已验编号；blocked、needs_split 可省编号，分别写明障碍、拆题理由。核对待审拒绝、委托版本、时效、完整摘要、分模式收件人和回执。
- [x] **T10** `math_verification_report`：独立身份、当前候选、唯一报告、correct/wrong 与三种可选问题分类；不把缺分类当成无问题。
- [x] **T11** `math_subgoal`：create、update、solve、abandon、reopen、list、get、delegate、subproject_status、subproject_message、subproject_extend、subproject_resume、subproject_merge、subproject_abort。区分普通与限时；折叠、重开和子项目入口不能越权。
- [x] **T12** `math_subgoal_read`：list、get；状态筛选、目标编号、目录是否完整和按号读取，保持只读。
- [x] **T13** `math_reference_read`：list、docs、fact_graph_map、fact_search、fact_get、graph_neighbors、gm_recent、gm_search、gm_get。验证单挂载省略、重名消歧、撤挂、长文与 G37。
- [x] **T14** `math_explore`：spawn、reply、status、result、stop、list。Explorer 只读、建议不可直接入图；其 reply 不等于新增 Worker reply。
- [x] **T15** `search_arxiv_theorems`：查询、数量、长结果、文献标识、网络失败与无结果分开；逐角色核实路由。搜索线索不代替核查原文。
- [x] **T16** `gm_add`：频道、证据、作者、当前委托、默认/显式/解除子目标链接；禁止模型伪写核验日志。
- [x] **T17** `gm_search`：检索正文，返回可定位的摘要；区分已验、折叠与无匹配。覆盖 G35。
- [x] **T18** `gm_recent`：作者、子目标、频道筛选和向前翻目录；目录游标不能当作单篇续读。
- [x] **T19** `gm_get`：完整 ID 直读，短文原样、长文首页与续读，跨角色、跨版本测试。
- [x] **T20** `fact_submit`：证明、前件、核验、回读和事件顺序；不以预检或 `pending` 冒充成功。
- [x] **T21** `fact_get`：已知完整 ID 直取，测短文、超限首调有正文、显式起页、同版续读、前件与失效提示。归档只读另验。
- [x] **T22** `fact_search`：关键词命中、完整命题和编号、结果排序与长结果；搜索不充当全量枚举。
- [x] **T23** `fact_graph_map`：按 G23、G25 取全图；相同可见范围两种模式逐边一致。
- [x] **T24** `graph_neighbors`：按 G21、G22、G25 选择视角、方向和正整数半径。
- [x] **T25** `fact_frontier`：末端判定、深度、闭包规模、种子、子目标与完整命题，列表上限和正文完整性分别报告。
- [x] **T26** `fact_closure`：按 G24–G26 查根及所有前件，普通 Worker 只读。
- [x] **T27** `fact_diff`：按 G26–G28 比较两组末端，保留统计与截断提示，不做三组分页。
- [x] **T28** `fact_prune_preview`：只读预览，区分可剪集合、共享边界、受影响子目标和应重新评估的下游。
- [x] **T29** `fact_prune`：核对活跃下游、只读种子、替代关系、原因与结项依赖，不把剪枝当撤销。
- [x] **T30** `fact_pruned_search`：返回完整命题、理由、替代与恢复条件，Main 只读查原文无需先恢复。
- [x] **T31** `fact_unprune`：仅有权角色能显式恢复；缺依赖、被撤销和旧代只读状态不能绕过。
- [x] **T32** `fact_revoke`：正式纠错与级联，撤销优先于活动副本和已剪枝副本；复验子目标、基座和版本有效性。
- [x] **T33** `math_proof_refinement`：核对 plan_save、plan_get、plan_start、branch_list、branch_get、import_facts、task_create、task_list、task_get、task_transition、context_layer、branch_memory_add、run_worker、stop_worker、prepare_review、report_error、resolve_error。不得恢复已退役动作或改批次预算、分支权限、审批流程。

### 论文工作室 9 项

来源：[论文工具](../packages/hana-math/paper-studio/paper-tools.mjs)、[角色权限](../packages/hana-math/paper-studio/paper-roles.mjs)。除 B1 的正文读取和 [B31、B32](#b3-论文权限与交付标记) 外，仅重写工具契约并回归现有边界，不重做论文工作流。

- [x] **T34** `math_paper`：list_sources、inspect_source、role_status、create、resume、polish、list、status、deliver、archive、list_proposals、authorize_proposal、reject_proposal；区分提案、作者授权、启动精炼和发布结果。
- [x] **T35** `paper_source_graph`：skeleton、map、get、batch_get、search、neighbors；项目/固定证明边界，长命题、缺失项和封装来源。
- [x] **T36** `paper_source_memory`：gm_recent、gm_search、gm_get、glossary、subgoals、project_docs；记忆非正式依据、来源限定和长文读回。
- [x] **T37** `paper_file`：list、read、write、patch；角色、目录、当前版本、冻结稿和书目写权限。
- [x] **T38** `paper_compile`：受管 TeX 隔离，区分编译回执、产物、摘要与数学审稿证据。
- [x] **T39** `paper_review_submit`：限定独立 Referee 与受审稿件，不能借工具查看源图或复用错版回执。
- [x] **T40** `paper_ledger_update`：引文员专用，区分初始文献记录与正文语境审计，不让已弃用记录误拦交付。
- [x] **T41** `paper_dispatch`：dispatch、status、result、stop、start_polish、propose_refinement、list_proposals；角色分发、并行与异步结果归属、提案不等于授权。
- [x] **T42** `paper_deliver`：核对默认 `math`、显式 `citation_only` / `prose_only`、基稿、编译、来源、引文、盲审和交付状态；不误报 `READY`。

### 工作流 6 项

来源：[工作流注册器](../packages/hana-math/workflow-tools.mjs)。保留现有业务边界，特别是 X05。

- [x] **T43** `start_refinement`：基线选择、空闲与结算、任务实际启动回执。
- [x] **T44** `submit_refinement_review`：Refiner 身份、候选闭包、原目标覆盖和审核摘要。
- [x] **T45** `create_paper_from_artifact`：固定版本 ID、内容哈希、来源有效性，不跟随后来切版。
- [x] **T46** `fork_project_from_proof`：继续原题和派生新题区分，确认、只读基座、剪枝反馈、谱系与迟到回执。
- [x] **T47** `manage_proof_artifact`：list、get、extract、restore；独立成果、当前有效性、目标覆盖与指针分别判断。
- [x] **T48** `decide_refinement_review`：merge_promote、save_alternative、continue、pause、abandon；按决定核对授权、版本、确认、重复提交与恢复。

### 研究视野 6 项

来源：[视野工具](../packages/hana-math/horizons/tools.mjs)。外部助手与 Director 的真实署名不得混淆；Main 的四个视野动作见 T02。

- [x] **T49** `math_horizons`：search、get、alerts；结果可见范围及过期依据。
- [x] **T50** `math_horizons_write`：create、revise、annotate、link、unlink；并发版本和幂等写入。
- [x] **T51** `math_horizons_curate`：review、candidate、revise_candidate；提名处置与候选版本。
- [x] **T52** `math_horizons_sources`：list_reviews、read_review、search_sources、locate、decide_contribution、check_fact、check_artifact；来源可查和数学支持分开。
- [x] **T53** `math_horizons_dialogue`：ask、check；原请求会话、换任、回信、指令是否执行分开确认。
- [x] **T54** `math_horizons_handoff`：prepare、execute、check、start、links；建项不自动启动，按同一授权名单启动，回执不明不重复建项。

### 配置与界面 3 项

- [x] **T55** `math_context`：status、role_status、core_check、prepare、inspect、probe、probe_status、probe_stop、tool_metrics。诊断不代替研究；模型探针需授权，指标不记录正文或凭据。见[上下文入口](../packages/hana-math/math-context-tool.mjs)。
- [x] **T56** `math_settings`：get、bind_director、unbind_director、get_role、save_role、get_tex、save_tex、test_tex、backup、restore。核对身份、配置版本、私有池管理边界和保存/生效的区别。见[设置入口](../packages/hana-math/settings-tools.mjs)。
- [x] **T57** `math_dashboard_view`：bind、unbind。只有 Host 同时支持 `documents.requestView` 和 `documents.read` 才注册；验证页面、项目、修订、授权预览和失效。无能力时验证缺席，不能假装完成可用路径。见[预览入口](../packages/hana-math/dashboard-view.mjs)。

- [x] **T58** 补登所有新增或迁移的动作和工具，逐一说明新旧模式的替代、保留或退役结果。复查 `spawn`、`steer`、显式停止、池管理与授权、归档只读、分段读取等能力实际落在哪个入口，不能只按名称计数。核对普通/限时 Main、普通/精炼 Worker、Verifier 与覆盖核验、Explorer、Refiner、五个论文角色、外部助手及 Director。已禁用工具不在可见集，发现工具不等于获权。
- [ ] **T59** 对照 Host 实际选择和下发名称；工具别名、原生 `read` / 网络工具、任务处理器、内部 Core 操作不重复计为 App 工具。逐动作保留成功、拒绝、继续方式和权限对照证据。复查[现行样本](prompts/calls.md)和[目标增量](prompts/examples.md#目标接口示意)，按实际同版声明更新示例。重跑技能与角色契约，严格结构化参数与宽松调用分别验收。

## H 宿主与隔离验收

**执行层选 A：App 私有池。** 宿主继续提供现有会话与任务能力，App 掌握授权、派工、核验和结算。H01–H02 先确认可用路径，H03–H06 验证真实业务。B 的宿主展示关联、C 的原生线程都在[后续边界](design/context-delivery.md#原生子代理边界)，不列为本轮阻塞或完成条件。

- [ ] **H01** 以匹配的官方 SDK 和隔离 Host 证明 App 能选中正确的私有实例、建立会话、限制工具并交付任务。保留将来替换执行入口的边界，不调用未提供的私有 Subagent 接口，不为 [#3038](https://github.com/liliMozi/openhanako/issues/3038) 另起实现。
- [ ] **H02** 在隔离环境核实 `id`、`name`、`latinName` 三者和实际寻址顺序。先抓取合成任务的现有根任务与 Goal 交付回执，确认谁收到了什么，再选去重方案。App 做罗马名唯一性与授权映射；不能依赖宿主按 `latinName` 查重。多实例歧义须报告，不能选错人。验证新旧工作区、私有文件与会话隔离，权限不足时只阻断相关路径。
- [ ] **H03** 在首个模型请求前，将真实 App 任务、私有执行者、会话和尝试绑定到项目、委托版本、工作区与权限。缺失、歧义或超时不执行。按实际记录留证，不要求原生 `threadId`，不借全局编程池。
- [ ] **H04** 同一派工只建一份实际执行任务，能区分同一人前后两次运行。在 App 核对获准状态、署名与定向停止。保留正常的宿主任务显示，不模拟原生头像、预览、父子关系，不伪造事件、写宿主任务库或另开空代理。
- [ ] **H05** 待核验仍显示工作中；驳回后回正确研究员继续。换会话须新绑定，区分尝试。池中有甲乙两人，只授权甲，验证乙不可见且调用被拒、甲只对应本次真实任务。另测两人均获权并发、定向停一人、旧请求与迟到消息、崩溃和重启。停止后拒绝新的业务副作用，原有在途写入与清理完成对账。
- [ ] **H06** 比对 App 根任务与 Goal 双路投递、受理不明、撤权和模式变化。按真实接收方核实完整交卷与中途 Fact；单次派工后台不重复、点数不重复、业务处理不重复。明确按 App 任务验收，不宣称原生执行。

## X 已定规则与实施边界

X01–X04 已由 Austin 确认，须按对应实现与验收证据勾选。X05–X08 核对范围，不擅自启动。工程实现由开发者根据公开接口与验证结果选择，不把权限决定留给代码推断。

- [x] **X01 · 已定** 按 C06–C09 验证名单增权限定 Austin 本人和经核实的 Director。普通助手、Main、旧 `creator` 身份或知道罗马名均不能扩大新名单。旧项目管理权不变。
- [x] **X02 · 已定** 子项目只继承明确指定且仍获父项目授权的子集，缺省不继承全员。父子共享 `Capacity`，精炼须同时满足点数和原并发上限。测正整数配置、余额为零、跨项目争用、撤权和恢复。余额共享不开放跨项目资料。见 [D2](#d2-并发按点数结算)。
- [x] **X03 · ⑳ 已定、㉘ 撤回** 按 G17 验长证明首调有正文；按 G23–G25 验全图与闭包缺省 `structure`、可直接 `full`。按 G27 确认未引入 `fact_diff` 三组独立分页。
- [x] **X04 · 已定** 按 E07 和 [V3](prompts/research.md#v3-反馈)验退稿意见不依赖分类。传输受限须明示未完并提供获准的同版读回，不以建议代替问题，不强求分类，不改变核验和登记条件。
- [x] **X05 · 后置** 精炼接入 X02 的资源检查；分支、专属审核、发布及指导继承不重设计。分支按编号登记时的命题与证明截断归 B15，不在后置范围。记录 `gm_get` 拒绝但 `worker_context(guidance)` 可读主线指导的 Core 差异。改共享 Worker、工具表、事实解析与 Core 时仍须跑分支可见性、传递前件约束、审核快照、发布恢复和论文固定来源回归。
- [x] **X06 · 可选实验** 首版不依赖 Hook。`status` 只读视图、`agent/pre-step` 和压缩观察另需授权。若获准，按项目、Goal、代次、会话 ID 与路径核对；写入开始即失效，提交后原子发布。换任、撤权、迁移、失败或恢复不全不得沿用旧快照。保留原诊断视图和无 Hook 退路。状态或历史消息不能授予写权限。核实 `app/hooks.agent-pre-step`、`app/hooks.observe` 的授权范围；压缩通知可能遗漏，只作失效信号。
- [x] **X07 · 可选实验** 只在有变化时向请求副本尾部附有界状态，保留历史前缀、工具配对及原生压缩行为。只读内存，不读盘、不调 SDK、不启动任务；只含已授权罗马名、状态、额度、模式、版本、未读数与精确到期点。1,536 字节仅为原型值。缺失、超时或超限就回退；不拼自由文本，不把回调当已读，不强制再唤醒。测跨会话、撤权、压缩、漏通知、长历史和回退；计量完整请求、序列化、耗时及前缀缓存。影响其他会话、破坏工具配对、额外唤醒或无法回退均否决启用。
- [x] **X08 · 独立事项** 研究视野六项自然使用、真实长稿、Windows 实机和桌面 HTML 预览留在[路线图](roadmap.md)，不并入本次实施或伪报通过。`Request blocked` 尚无因果结论；离线回放不能证明线上拦截率、成本或数学质量改善。真实模型、对外沟通、安装、部署、发布、推送均另行授权。

## J 联调与交付

- [x] **J01** 跑一个连续合成项目。新池空；授权 Talent=3、Iris=1、Rowan=1、Sage=1，Capacity=4。Iris 开工余 3，Rowan 开工余 2。指导 Iris、改派 Rowan 后仍余 2。Talent 请求 3 点被拒，Iris 登记 Fact 不还点，结清后余 3，旧请求不复活。Main 给 Talent 新题后余 0，单停 Rowan 结清后余 1，再全部结清后余 4。逐步比对真实回执。
- [x] **J02** 用合成对照覆盖直接复用既有引理、额外假设不可用、无关检索可省、核验退回与修复、成功事实和失败交卷。串联指导、换题、停止、迟到回执、同刻双 Beat、压缩、Main 换任、断电式重启和撤权。每个故障点都核对任务、笔记、前件、作者、预算和义务，没有交叉归属。崩溃故障在隔离进程内注入，不对现用环境做中断试验。
- [x] **J03** 将[逐角色交接检查](prompts/checks.md#逐角色交接检查)与[验收矩阵](design/worker-validation.md#实施前的验收清单)对照，标明各项要求的测试名和实际结果；同一用例可覆盖多项。验证新旧模式并存、普通/限时/精炼/Verifier/Explorer/论文权限不串；校验公共、私人、归档、参考及证明版本读写。复核旧自定义角色、已保存模型和历史项目，不改既有事实文件、签名与快照。
- [x] **J04** 用配套 Node、SDK、Python 跑定向和全量回归。对照 A03，按文件、用例和首因区分新增失败、旧失败、取消、跳过和超时。测试范围有变化时，按[测试取舍](development.md#重构与测试取舍)指出替代用例或退役理由。新增失败和关键覆盖缺失须修复或明示阻塞。单列压力测试结果、未跑范围及缺少真实环境的未验项，不以局部通过冒充全量。
- [ ] **J05** 用官方校验器及隔离 Host 验后端、研究看板、论文工作室、研究视野、快照预览、实时预览、设置六个页面的加载与 SDK 握手。另测角色权限、消息投递、预览和停止，不能以页面握手替代。包清单与源码一致性、真实模型、数学核验、引文、TeX 编译各自取证。
- [x] **J06** 在隔离副本演练迁移和回退：先停新准入、结清在途、保配置快照与原作者、线程、账目和回执。同一运行不换执行器；历史已派未启任务不得自动开工。旧项目沿受支持的路径运行，兼容转换集中在版本或入口边界。新路径验收并确认回退可行后，清除已无调用者和兼容义务的旧分支。不兼容版本拒绝读取新记录，不降级到未授权入口。遇错版、越权、异常重复投递或漏审即停止切换，保全已成功的写入，按依赖逆序回退。
- [x] **J07** 更新实际代码入口、角色模板、工具目录、英文说明、Skill 示例、可见权限、设置与看板、错误目录、测试、文档与路线图。用[文案入口清单](prompts/inventory.md#常驻可选与当次文本)反查旧注入点，核对仓库正文与实际投递。检查已装实例的迁移策略，不能用直接修改 Hana 管理文件实现。确认文档与运行结果一致后才改写“已实现”状态。
- [x] **J08** 汇总一份交付表：改动及工作树版本、每个任务号的证据、①–㉚状态、每个旧工具去向及新增工具、剩余决定和 Host 阻塞、未验项、风险和回退方法。分别写明已修改、已验证、已打包、已安装、已生效；未经授权停在本地交付。完成并保留证据后按仓库惯例归档施工单，不把新版本流水写回首页。

## 验证命令

以下命令用于复验，执行结果见[验收记录](#验收记录)。在仓库根目录按 [开发说明](development.md) 准备匹配 SDK、Node 26 和 Python 3.12。先导出 `HANA_SERVER_ROOT` 指向本次实际使用的 Hana Server 发行目录。定向调用不会自动选择 Node 26。若配套发行包不含 Node 26，另用经过核对的 Node 26 运行回归，并分开记录宿主验证环境。旧原型如未随检出提供，记录缺项，不能代替生产回归。

```sh
git status --short --branch
git rev-parse HEAD
: "${HANA_SERVER_ROOT:?请先指定匹配的 Hana Server 目录}"
node --version
"$HANA_SERVER_ROOT/node" --version
python3.12 --version
node scripts/check-docs.mjs

# B 的原文、交卷与论文权限对照。
node --test tests/research-service.test.mjs tests/worker-handoff-and-events.test.mjs tests/project-references.test.mjs
node --test tests/paper-studio-*.test.mjs tests/horizons-sources.test.mjs tests/refiner-orchestration.test.mjs tests/subproject-phase3.test.mjs
(cd engine && PYTHONPATH=src:tests python3.12 -B -m unittest test_research test_main_graph_tools test_fact_prune test_fact_page test_revocation_precedence)

# C–F：权限、派工、事件、在途与恢复。
node --test tests/private-*.test.mjs tests/worker-*.test.mjs tests/project-multi-worker.test.mjs tests/project-main-session.test.mjs tests/main-control-service.test.mjs tests/project-create-goal.test.mjs tests/main-goal-worker-integration.test.mjs tests/project-concurrent-delivery.test.mjs tests/phase5-wave5c-stability.test.mjs

# G、T：工具、记忆、图、角色与精炼交界。
node --test tests/research-tools.test.mjs tests/research-bindings.test.mjs tests/tool-normalizer.test.mjs tests/skill-contract.test.mjs tests/contract-budget-and-hygiene.test.mjs tests/memory-phase1.test.mjs tests/fact-page.test.mjs tests/phase3-ownership-and-tool-matrix.test.mjs tests/refiner-orchestration.test.mjs tests/proof-refinement-e2e-integration.test.mjs
(cd engine && PYTHONPATH=src:tests python3.12 -B -m unittest test_worker_context test_memory_phase1 test_graph_nav_phase2c test_verification_reasons test_proof_refinement_scope test_proof_artifact test_closure_seeds_phase1b)

# 配套宿主的参数检验只覆盖研究注册器，不能代替 T 表逐项验收。
"$HANA_SERVER_ROOT/node" scripts/check-model-tool-arguments.mjs "$HANA_SERVER_ROOT" packages/hana-math

# 可选的本机离线原型，独立于生产回归。
if [ -f scripts/context-lab/projection.test.mjs ] && [ -f scripts/context-lab/pi-probe.mjs ]; then
  "$HANA_SERVER_ROOT/node" --test scripts/context-lab/projection.test.mjs
  "$HANA_SERVER_ROOT/node" scripts/context-lab/pi-probe.mjs
else
  echo '未提供本机离线原型，未复现。'
fi

# J：全量。挂起时单列取消项和首因，不能以强退冒充通过。
npm test -- --test-timeout=120000
(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)
node scripts/check-docs.mjs
git diff --check
```

另按 [App 开发 Skill](../.agents/skills/hana-app-dev/SKILL.md) 使用同版 `validate-app.mjs` 与隔离 Host 冒烟；若获准打包，再用 `python3 scripts/check-package.py "$RELEASE_ZIP"` 复核。只为真实需要的实验申请额外权限。

## 原讨论编号反查

原号仅用于追踪决定，**按右栏任务号反查证据**。本地通过指软件与离线验收。真实宿主的空缺在状态栏列出。可与[原方案](design/private-worker-pool.md#按原编号查找)逐行比对。

| 原号 | 约定或处置 | 施工及验收任务 | 验收状态 |
|---|---|---|---|
| ① | 只去当前项目冗余前缀 | E01、G13 | 本地通过 |
| ② | 完整委托首请求可见，保留任务文件 | D13、E01–E03 | 离线首份请求通过，待 H03 |
| ③ | Fact 及交卷完整编号 | F02、F04、G13 | 本地通过 |
| ④ | 真实委托版本、笔记和交卷归属 | D31–D33、J02 | 本地通过，待 H05 |
| ⑤ | 新模式一次派工与在途指导 | D11–D14、D31、T02、T05 | 本地通过，待 H03–H05 |
| ⑥ | 去掉普通提醒的剪枝教程 | F02–F03 | 本地通过 |
| ⑦ | 自然休息，不强制等待或续跑 | F05、F11–F13、T03–T04 | 本地通过 |
| ⑧ | 及时投递、不合并丢报、不重复处理 | F06–F10、H06 | 本地通过，待 H06 |
| ⑨ | 两种姓名、身份隔离及后端选模 | C01–C09、H02 | 本地通过，待 H01–H02 |
| ⑩ | 只通知已登记的完整命题 | B12–B15、F02 | 本地通过 |
| ⑪ | 身份、操作规范和动态名单各司其职 | C10–C11、F01 | 装配及升级通过，待 T59 |
| ⑫ | 普通事件按需处理，保留双 Beat | F01–F03、F11–F13 | 本地通过 |
| ⑬ | 预占和实际结清报告余额 | D21–D23、J01 | 本地通过，待 H04–H06 |
| ⑭ | 不足立即拒绝，额度恢复不重放 | D24、J01 | 本地通过 |
| ⑮ | 点名停止或明确全停 | D41、D44 | 本地通过，待 H04–H05 |
| ⑯ | 迟到停止不影响替代委托 | D42–D44 | 本地通过，待 H05 |
| ⑰ | 三态交卷摘要完整保留 | F04、T09 | 本地通过 |
| ⑱ | 研究员按需检索并核对依据 | E04–E06 | 本地通过 |
| ⑲ | 全工具逐项重写、英文说明和权限 | A06、C11、G11–G16、T01–T59 | 本地通过，待 T59 |
| ⑳ | 长证明首调直接返回第一页，保留显式起页 | G17、T21、X03 | 本地通过 |
| ㉑ | 邻域方向、笔记、任意正深度 | G21–G22、G25、G28 | 本地通过 |
| ㉒ | 全图结构与完整命题 | G23、G25 | 本地通过 |
| ㉓ | 多根闭包、全部前件、拓扑顺序 | G24–G25、G28 | 本地通过 |
| ㉔ | 普通项目 Worker 只读查闭包 | G26、G28、T26 | 本地通过 |
| ㉕ | 普通项目 Worker 只读比较路线 | G26–G28、T27 | 本地通过 |
| ㉖ | 公共笔记短文直返、长文完整读回 | G14–G15、G31、G34–G35 | 本地通过 |
| ㉗ | 私人笔记跨条浏览与单篇续读 | G32–G34、G36 | 本地通过 |
| ㉘ | 撤回三组差集独立分页 | G27、T27、X03 | 按撤回决定核对通过 |
| ㉙ | 标题后的假设、证明正文与固定字节截断 | B11–B15、T22–T25、T30、T33、T35、T52 | 本地通过 |
| ㉚ | 限时交卷即结束后续轮次并总结 | B21–B24、T06、T09 | 本地通过 |

**无独立编号也必须核对：** 论文独立记录与交付标记 B31–B32；私有池与项目授权 C01–C11；并发和恢复 D1–D4 各组；双路终态及 Beat F08–F13；三处小修 G35–G37；同类长内容 G14–G16；宿主能力 H01–H06；退稿、精炼和实验边界 X01–X08；连续用例、迁移和交付 J01–J08。

[文档索引](README.md) · [路线图](roadmap.md) · [完整验收场景](design/worker-validation.md)
