# 新版交付验收

[实施路线](roadmap.md) · [环境与命令](development.md) · [合成场景](design/worker-validation.md) · [已知故障](confirmed-fixes.md)

**完成标准**：让一个新项目从授权走到结题，能固定、读回并交给论文流程。下列实测记录只覆盖注明的环境；其余各项是验收要求。

## 2.0.3 回信与并发派工 · 2026-12-20

- **Main 回信。** 冻结忙时工具集，用宿主不透明别名模拟收信。旧版在当轮没有回信入口；新版从启动起固定选择。忙时缺少实际工具或旧项目仅取得延后生效回执，均不发信。2.0.2 的旧集合在恢复和重启唤醒前补齐，换任及重复请求不增加权限。使用匹配版本的离线 Pi、合成宿主和脚本答复，四封来信逆序回信，原会话逐封读回正文，工具集未切换。
- **Worker 首次发送。** 模拟按 ID 可查、列表暂缺的不同步状态。修复前出现 `SESSION_NOT_COMPLETED`，未发送。五人共 10 点并发，分别延迟 0、1、3、5 人的首次列表结果，修复后四组均每人发送一次、组长唯一、收队退回全部点数。持续缺行或 ID 重复不发送，拒绝或发送未明不重发。创建者可从 `doctor` 查验有证据的失败阶段和发送状态，兼容 2.0.2 的合成旧记录。
- **验证范围。** Node 26 全量 3,514 项、Hana Server 1.6.74-beta 配套 SDK 定向 684 项均通过；Python 261 项通过、7 项跳过。316 组正反参数、双人回放、官方安装包隔离装载、六页 SDK 握手通过。清单只变版本，包内 999 项清单校验及 467 份源码比对通过。未安装或调用真实模型；尚不能据此认定 2.0.2 实机四次派工失败均由列表延迟引起。

## 2.0.2 研究运行回归 · 2026-12-20

- 提前触发 Worker 调度，再返回同一调度回执。只取消一次，提交能进入核验并结清。首次清理无法确认时不启动模型。用 2.0.1 合成故障记录验证升级：仅在宿主确认空闲、无写入疑点且候选尚未送审时允许显式结算，原文逐字节不变，重复执行不重复退点，原 Goal 可恢复。
- 临时启用和撤下回信工具时，核对当前和下一轮的可信工具集合。合法交接不阻断通知，意外变化仍阻断。主调度阻断时，原已跟踪项目的活跃 Worker 仍可读，撤销跟踪立即收回读取权限。
- 核验按请求统计。用同一命题的两份通过证明、另一条未通过提交验证总览、频道和终态修订。仅追加替代证明也刷新实时总览。归档验证使用实际的非空核验频道。
- Node 全量回归 3,499 项通过，1 项跳过。匹配 Hana Server 1.6.74-beta 的隔离 SDK 定向场景 670 项通过。Python 261 项通过，7 项按环境跳过。官方安装包隔离装载、六页 SDK 握手、316 组正反参数及双人回放通过。双人回放按委派和会话编号辨认研究员，不依赖到达顺序。

## 2.0.1 退役验收 · 2026-12-20

对比 2.0.0 和 2.0.1 的解包目录，逐项调用注册器核实名单。App 从 102 个入口减至 86 个，研究入口从 73 个减至 57 个，角色从 10 个减至 9 个。旧派工、主线子目标与下钻、旧 Main 和 Refiner 入口、独立图操作均不再注册。专职 Explorer 的角色卡、服务和头像不进包。限时与精炼保留各自的合同，不能用编号派工。

**关键反例。** 核验中强停，无未明写入时允许结清，直接续研和重启后续研均已验证。登记结果未明确时保留写入凭证和占点。继任种子核实固定命题、证明、前件和原文摘要；已继任项目保留证据读取与正式纠错，不得派工、改笔记或切换证明。已归档 Main 不能接着读下一页。迟到回执写入后，终态看板得到通知；已删除 Main 不再从缓存目录重现。

**匹配版本校验。** Node 26.13.1 全量回归 169 个文件，3,488 项通过，无失败、取消或跳过。在 macOS arm64 上使用 Hana Server 和隔离 SDK 1.6.74-beta，定向测试 660 项通过。按[复查脚本](prompts/checks.md#从工作树复查)校验 86 个入口、244 个动作、316 组正反样本、9 张角色卡和 11 个 Skill。Python 267 项中 260 项通过，另跳过 Windows/NTFS 6 项和外部 Danus 仓库 1 项。

**成品。** 安装包内 1,000 个文件的清单与摘要通过校验。隔离 AppHost 加载成功，六页均返回 200 并通过 SDK 握手。静态检查有一条 `DYNAMIC_DEPENDENCIES_NOT_PROVEN`，未穷尽动态资源。随包 Python 3.12.14 的离线诊断和明暗主题宽窄屏布局测试通过。

**证据边界。** 使用下文双人实测的模型答复，重绑合成课题与命题编号后在 2.0.1 回放。Iris 与 Rose 分别获 3 次和 2 次请求，待机占点、唤醒、固定证明、退回 2 点和论文原文读回均符合预期。本次没有重新调用在线模型，也没有在用户安装中启动研究或更改人员授权。正式宿主的自主调度和原生模型唤醒仍未验。

## 2.0.0 候选实测 · 2026-12-20

基于 `4e6f546` 的本地工作树，未部署。macOS arm64，Node 26.13.1、Python 3.12.14、Hana Server 和隔离 SDK 1.6.74-beta、Electron 45.2.1。只用合成资料。普通项目只认 Objective；旧项目及相关研究视野记录不参与读取、派工、选题和新建论文，不作迁移或删除。

**双人研究：直径为 1 的有界连通平面 Lipschitz 区域是否有一致正的 Neumann 谱隙？**

1. 按[设计示例](design/objective-tools.md#一次课题协作)派 Iris、Rose，各 1 点。只有 Rose 收到窄颈建议。Iris 兼任 Leader 并进入待机，余额仍为 0/2。
2. Rose 分享构造。Iris 在原会话醒来写笔记。Rose 送审后，独立 Verifier 接受证明，Core 登记 `7ea8bcc758d89b27`。Iris 再次收到已验陈述，修改笔记并向 Main 汇报。Main 未收到逐条 Fact 广播。两人分别收到 3 次和 2 次请求，结清后余额恢复为 2/2。
3. Main 根据已验结论给出否定答案。原题为问句，反例为陈述，故结题固定为 `independent_result`，不冒充正式目标证明。论文工作室以此创建稿件，读回的证明编号 `f10732588d4d8612` 和原文均一致。未启动写稿或 TeX 编译。

**对照**：另一个单人项目从建题、派工到独立核验、汇报、结题均使用模型给出的工具参数。区间能量不等式及其等号条件与原题一致，固定为 `goal_proof`，原文读回一致，退回 1 点。另以故意写错端点极限的证明和正确证明对照，独立模型分别给出 `wrong`、`correct`，再由软件夹具回放两次裁决。

**证据边界**：以上数学推理与判断来自真实模型，工具由候选 App 执行，登记使用真实 Python Core。角色输入、模型输出在隔离的测试程序中转接，双人案例按脚本安排派工和待机，未由正式 Hana 的私有会话自动调度。模型判定不是形式化证明。

官方 `validate-app.mjs --json --smoke` 后端装载成功，六页 SDK 握手通过。无错误，唯一静态警告 `DYNAMIC_DEPENDENCIES_NOT_PROVEN`。独立 Electron 宽窄屏、明暗主题布局通过。工具样本经 Host 参数校验器检查：102 个工具，388 组有效输入通过，388 组额外字段被拒。Python 259 项通过；跳过 6 项 Windows/NTFS 和 1 项需另备 Danus 仓库的测试。

**仍需实机验证**：正式 Host 的真实首请求、在途消息、空闲唤醒、换任后的实际工具清单、跨重启及批量读取时的授权与结算。现有隔离 AppHost 不提供带模型与原生运行授权的端到端会话；没有使用正式配置或凭据替代。六页握手不等同于全功能操作验收。

## 日常实测

遇到问题只记录版本、时间、合成项目标识、预期、实况和原始错误码。模型读到什么以实际请求为准，研究成果看核验与回读，退点看运行结清。把新发现的故障与旧版观察分开。

## 软件回归

从仓库根目录运行。用 [Node 26 选择器](../scripts/test.mjs) 执行定向测试。

```sh
NODE26=$(node --input-type=module -e 'import {selectNode} from "./scripts/test.mjs"; console.log(selectNode())')
"$NODE26" --test tests/research-sessions.test.mjs tests/research-bindings.test.mjs tests/main-goal-worker-integration.test.mjs tests/verification-read-evidence.test.mjs
"$NODE26" --test tests/objective-*.test.mjs tests/dashboard-objective.test.mjs tests/horizons-dialogue.test.mjs tests/horizons-archive.test.mjs
"$NODE26" --test tests/proof-artifact*.test.mjs tests/proof-refinement-e2e-integration.test.mjs tests/dashboard-snapshot.test.mjs tests/fact-sections.test.mjs
(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)
npm test
node scripts/sync-prompt-library.mjs --check
node scripts/check-docs.mjs
git diff --check
```

[主线集成](../tests/main-goal-worker-integration.test.mjs)以同一会话四次送审、退稿后继续、换证、多条结题及论文读回接替“首条 Fact 自动结清”。待机、调动、撤回和迟到回执另验。新旧项目隔离由[生产入口](../tests/project-entry.test.mjs)和[研究视野档案](../tests/horizons-archive.test.mjs)复核，不要求重放旧项目提名收据。见[测试取舍](development.md#重构与测试取舍)。

## 隔离验证

使用匹配版本 SDK 与隔离 Hana Host，只用合成材料。每项至少有一个可复核的正常结果和一个相邻失败或竞态结果。

| 验收对象 | 必须拿到的证据 |
|---|---|
| 角色和实际收件 | Main、Worker、兼任与卸任 Leader、Verifier 的首条与增量请求；工具、参数、职责、可见材料和实际权限一致。核对 Focused 与续研选择句的审定原文。 |
| 待机与唤醒 | 执行[四点派工](design/worker-validation.md#派工和停止)，再在生成、同批工具末尾、核验、待机、撤回时投递。每个事件最多产生一次有效响应，核验结果不丢，旧委派不会复活。 |
| 故障与重启 | [送审中断](confirmed-fixes.md#待排查送审后运行失败提交仍在核验中)、[批量读取](confirmed-fixes.md#worker-批量读取-fact-与错误追踪)、换任、延迟收件和断线恢复。确认事件来源、实际结果、退点次数。 |
| 证明与固定版本 | 跑[双证明样本](design/worker-validation.md#研究工具)，核验前件交付内容、换证、撤销、归档、精炼差异、论文来源、快照回读。 |
| App 与界面 | 官方校验与隔离装载；研究看板、论文工作室、研究视野、快照预览、实时预览、设置六页的 SDK 握手和实际操作。至少一条主线运行由真实模型完成。 |

## 交给下一位与发布

交付记录区分源代码与安装版本，列出提交、Node/Python 与 Host/SDK 版本、命令、实测证据、未验平台和阻塞问题。布局测试与离线文件不能代替实机。若已获准打包，按[开发说明](development.md#按改动选择验证)核对源码和包。发布、推送、替换用户安装另行授权。
