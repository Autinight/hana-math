# 研究视野 V1.0 验收表

编号按[设计书 §7.3](design/research-horizons.md#73-验收场景)的表格顺序排列。v1.0.37 开发交付包含研究视野 P0、P1。**23 项有本地合成验收证据，6 项留待用户在实际使用中验收。** 后者不阻塞开发交付，也不计作通过。工程验证仅使用合成数据，不启动现役研究或真实模型推理。

- **本地**：用生产模块和合成输入验证。个别路径调用本机 Python Core；模拟的核验报告不证明数学结论。
- **使用待验**：在日常使用中观察原生助手、指令执行和跨页阅读。无需安装独立验收工具。

| 编号 | 场景 | 状态 | 已核对的行为或缺口 |
| --- | --- | --- | --- |
| 01 | 无项目直接记录 | 本地 | [注册工具和路由](../tests/horizons-integration.test.mjs)、[档案](../tests/horizons-archive.test.mjs)：两类正文可独立创建、检索、改版，不要求提名。 |
| 02 | 自主活动与对话同权 | 使用待验 | [身份边界](../tests/horizons-access.test.mjs)：拒绝自报身份、失效凭证和错误作用域。尚未取得两种原生调用的身份与工具可见性证据。 |
| 03 | 主动询问、追问和指令 | 使用待验 | [对话](../tests/horizons-dialogue.test.mjs)：连续三轮分离讨论和指令，暂停期间不串会话。未验真实 Main 接令、调整派工和回报结果。 |
| 04 | 暂停、恢复和换任对等 | 使用待验 | 普通操作者与 Director 合成会话调用相同 Goal 工具；旧答复保留原 Main，在途旧请求不转交。须实测原生会话与用户操作对照。 |
| 05 | 一句提名 | 本地 | [数学示例](../tests/horizons-scenarios.test.mjs)：坏尺度问句原样采纳、显示和检索，不加证明等级、候选或交接。 |
| 06 | 原问和推演 | 本地 | 独立附注对应原版，可单独展开。条件性计数论证不证明关键估计。 |
| 07 | 经典构造 | 本地 | 只收录构造和文献出处，不复制个人学习经历，不要求新定理。 |
| 08 | 未成定理的方法 | 本地 | 独立保存、查找和修订，未证部分不升格；没有应用或查新结论也可保存。 |
| 09 | 补正出处和归属 | 本地 | 修订保留旧正文和原 Fact 引用；调查另记范围、出处、时间，不改源 Fact。 |
| 10 | 独立野望 | 本地 | 无关联、无候选也可修订和阅读；[页面测试](../tests/horizons-ui.test.mjs)覆盖空态及无项目阅读。 |
| 11 | 多对多与解除 | 本地 | A、B 两侧可查，分别保留适用边界。解除单条关系不删除正文或其他关系。 |
| 12 | 修订与合并 | 本地 | 稳定标识、来源、历史与重试回执可追溯。版本冲突或合并后正文超限时拒绝整次操作，保留待审提名。 |
| 13 | 三页独立导航 | 使用待验 | 三个整页均通过隔离加载和 SDK 握手。未在桌面主窗口对照无项目、未绑定时的选页与网络请求。 |
| 14 | 旧稿、证明绑定与阅读位置 | 使用待验 | [Electron 独立页](../tests/horizons-ui-layout.cjs)验证宽窄屏、可见性恢复、列表与正文位置、拒绝后清空。未验真实稿件旧版及跨页切换。 |
| 15 | 未绑定时提名 | 本地 | Main 独立提名、重启和同键重试只留一条；写入失败明确返回未确认，不挡项目运行。 |
| 16 | 暂停后交卷 | 本地 | [Worker 联测](../tests/main-goal-worker-integration.test.mjs)：待审或写入失败均不阻塞交卷和结清。当场恢复 Main 节拍不等于 Worker 已结清；[重启恢复](../tests/reconcile-runs.test.mjs)遇仍在核验的记录拒绝恢复，提名不能替代结清证据。 |
| 17 | 逐贡献补读 | 本地 | [回顾](../tests/horizons-reviews.test.mjs)、[项目联测](../tests/horizons-project-bridge.test.mjs)及[精炼](../tests/proof-refinement-phase4.test.mjs)：新增、导入、未合并方法分列；逐项跳过或收录，重启补读不回写。没有候选评审和新增 Fact 的放弃任务不生成回顾。 |
| 18 | 先采纳再关联 | 本地 | θ 图提名先采纳，后关联 B。原文、版本、项目、采纳理由和合并记录可回查；同一操作不重复追加。 |
| 19 | 剪枝和旧代际 | 本地 | [真实 Core](../tests/horizons-fact-service.test.mjs)只读核对原代际剪枝事实及固定证明；[来源定位](../tests/horizons-sources.test.mjs)另查现役指针，不恢复 Fact 或 Subgoal，不把开页当作精确定位。 |
| 20 | 跨项目核对 | 本地 | 两个合成项目经真实 Core 核对；新闭包不改旧引用。撤销一处依据只影响依赖它且无替代证明的主张，不写论文绑定。 |
| 21 | 漏通知和基座失效 | 本地 | [逐项核对](../tests/horizons-evidence.test.mjs)、[上游溯源](../tests/horizons-provenance.test.mjs)、[完整性](../tests/horizons-integrity.test.mjs)：依赖缺失、改写、撤权或失效不能作证；完整备用证明可独立支持原结论。 |
| 22 | 换任和撤权 | 使用待验 | 合成绑定代次、历史授权、旧会话、撤权中请求、回信任务与导出已测。仍需真实身份及在途任务结算回执。 |
| 23 | 留候选而不立项 | 本地 | B 的两个候选及无关联野望的灵感产生的另一候选可比较、暂放、放弃。不会发起交接、批准或启动。 |
| 24 | 来源不传递 | 本地 | 只取指定灵感与 B，不自动加入 A；问题的来源不是证明前驱。 |
| 25 | 普通建项与固定证明派生 | 本地 | [项目联测](../tests/horizons-project-bridge.test.mjs)：两路均显式 `startGoal: false`。参考项目不能作前驱；派生仅挂选中闭包；拒绝同题换代，启动另批。 |
| 26 | 基座固定及错配 | 本地 | 分支继续演化不移走固定证明；比对完整回执及实际来源哈希，不匹配时留项目标识、拒绝重派生与启动。 |
| 27 | 丢回执与补链 | 本地 | [交接](../tests/horizons-handoffs.test.mjs)、[手动恢复](../tests/project-resume-setup.test.mjs)：普通建项不盲重试，派生复用同一键。等待中改稿不妨碍补原版回链，不能沿用旧授权启动。取消不伪装排队，合法手动恢复可核对原失败任务。 |
| 28 | 评价、调查和变更 | 本地 | [变更提醒](../tests/horizons-alerts.test.mjs)按主张合并并反查相关评价与候选。普通提名静默，更正、待授权和证据变更分列；只读页可翻页，不执行审批。 |
| 29 | 导出和恢复 | 本地 | [传输](../tests/horizons-transfer.test.mjs)、[设置](../tests/horizons-settings.test.mjs)及路由联测：导出 Markdown 和来源索引；恢复到未绑定的空档案后重新核对目标环境。来源缺失时待复核，换助手需重新授权。 |

## 本地复核

在项目根目录使用匹配 Hana 工具链、Python 3.12 和本地 Electron。布局测试的输出目录须为新目录。

```sh
"$HANA_APP_TOOLS_ROOT/node" --test --test-concurrency=4 tests/horizons-*.test.mjs
"$HANA_APP_TOOLS_ROOT/node" --test --test-concurrency=3 tests/{main-goal-worker-integration,project-resume-setup,reconcile-runs,proof-refinement-phase4}.test.mjs
"$HANA_APP_TOOLS_ROOT/node" --test --test-concurrency=4 tests/{math-bootstrap,project-entry,panel,panel-dashboard-button,dashboard-launcher,research-tools,project-main-session,contract-budget-and-hygiene,skill-contract,tool-metrics,tool-normalizer,project-service,tool-ui-summary,refiner-orchestration,proof-artifact,proof-refinement-e2e-integration,agent-ergonomics-wave1,agent-ergonomics-wave2,research-service}.test.mjs
"$HANA_APP_TOOLS_ROOT/node" --test --test-concurrency=3 tests/{project-assistant-access,workspace-follow-consent,project-recheck,dashboard-project-snapshot,dashboard-project-overview,project-references}.test.mjs
(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)
./node_modules/.bin/electron tests/horizons-ui-layout.cjs packages/hana-math/ui dist/horizons-layout-01
node scripts/check-docs.mjs
git diff --check
```

### v1.0.37 打包前检查

- Node 26.13.1：研究视野 136/136，四组关联流程 100/100，原 19 组回归 1,052/1,052，六组跨会话权限及看板联测 54/54。这些是定向回归，不代表全仓 Node 测试。看板联测的合成数据改用当前 Python 包名。
- Python 3.12.14：全量发现 222 项，215 通过、7 跳过（6 项仅适用于 Windows，1 项缺少可选的上游对照仓库）。其中 16 项证明测试全部通过。
- Electron 45.2.1：1200×800 和 390×780 布局通过，覆盖明暗主题、公式、比较、提醒翻页、回退、撤权及下载请求，不代表操作系统已保存下载。
- macOS arm64：构建目录 945 个文件，核对 944 条清单记录和 412 个源文件，无差异。包内 Python 的五项离线自检通过。尚未生成或验证发布 ZIP。
- Hana Server / 官方 SDK 1.6.60-beta：静态校验零错误，1 条动态依赖警告。隔离宿主后端加载成功，三页、两种预览及设置共 6 个界面均返回 200 并完成渲染与 SDK 握手。文档绑定未测，不据此判定 13、14 通过。

### 首次 19 组回归的 30 项失败

首次共 1,051 项，1,021 通过。对照 v1.0.36 的日志和实际接口后，按原失败记录计数，含一项父测试。复测增加了一项拒绝摘要测试，未跳过原用例。

| 原位置 | 失败数 | 原因和处理 |
| --- | ---: | --- |
| 启动 | 3 | 角色清单缺少 Refiner，面板提前退出。补齐角色，重新核对正常启动与迟到的异步回复。 |
| 入口 | 5 | 一项实际缺陷：被拒绝的 Fact 陈述出现在摘要和位置栏，现仅显示失败及错误码。另外三项子测试和一项父测试涉及 Main 身份筛选及跨会话权限，已对照实际接口修正夹具。 |
| 项目服务 | 15 | 8 项跨会话操作者权限、3 项会话清单过滤、1 项只读工具集合、1 项换任后项目识别、2 项启动提示与策略。保留内部角色越权、重复有效身份及异常清单拒绝检查。 |
| 工具契约 | 6 | 2 项工具集合、1 项受限文件读取夹具、3 项 Goal 描述已过时。只补齐实际依赖文件，不扩大目录授权。 |
| 并发提交 | 1 | 测试在第二次提交完成磁盘检查之前就可能放开第一次写入。现等到第二次提交明确记录占用拒绝再放行。四种变体各连续 12 轮通过，生产提交逻辑不变。 |

## 实际使用验收（六项，不阻塞开发交付）

这些场景可在使用相应功能时逐项观察，不要求单独搭建环境。涉及撤权、换任或暂停的对照可用专门的测试项目，不为验收打断现役研究。记录异常时只需保留宿主版本、操作前后状态和必要标识，不记录令牌或私人对话。

1. **02、22：绑定和撤权。** 选定测试助手 A 为 Director，仅授权项目甲。分别从用户对话及 Hana 原生自主活动写入不同的测试句，查作者、版本与权限；尝试读取乙、调用 Main 专属动作，应拒绝。保持一条待回复请求，撤回甲，再换任 B。复核旧会话、未结任务、过期审批、搜索摘要与历史。B 不得继承甲的授权；解绑后本地档案仍可读。
2. **03、04：投递与执行。** 在 Main 空闲、工作中和 Goal 暂停时，由 A 发问、追问，再明确要求先查四孔情形。分别记录发送受理、原 Main 答复和实际派工变化。用同等初始条件对照用户入口和 A 的状态查询、暂停、恢复、换任。旧答复仍署原发言人，换任期间不投错对象，新请求只到新 Main。没有实际结果就不记为已执行。
3. **13、14：主窗口。** 从导航分别打开三页，先无活动项目且未绑定，再使用两个合成项目。记录旧稿版本和证明绑定、野望 B 的展开和滚动位置；切换看板项目后分别回访，核对原选择、引文账本和各页请求。检查拒绝访问后旧正文消失；无精确定位能力时仅显示获准标识和页面入口。

官方静态校验与隔离加载烟测只能验证 App 及页面资源。`storage.agent()` 的调用者判定依赖真实工具调用，不能用伪造上下文替代。建项和启动由本机 App 设置界面分别确认，获批的原会话再执行。服务验证同一 App 的本地界面身份和批准范围，不提供设置槽位或人类签名证明。备份校验和也不验证作者；只恢复可信文件，单份上限 16 MiB。备份不含授权、交接执行状态、原项目或会话。
