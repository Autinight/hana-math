# 交付验收

[开发索引](README.md) · [环境与命令](development.md) · [合成项目](#合成项目) · [隔离验证](#隔离验证) · [macOS 离线包](#macos-离线包)

按改动选择场景。先验证成功路径和最接近的失败路径。完整交付时串起授权、派工、独立核验、结题、论文读回和停止结算。

## 行为与验证依据

| 谁在做什么 | 需要防止的损失 | 在哪里核实 |
|---|---|---|
| Main 派工、换任组长和撤回 | 新组长无法履职，旧委派仍能写入，结清后点数无法再用 | [同题成员的笔记、Main 收到的汇报和可用额度](#派工和停止)。真实送达另查[收件会话](#隔离验证) |
| 外部助手管理项目，接任 Main 继续研究 | 越权恢复、重复开工、丢失在途成果或已保存的认识 | [重启后的原任务与授权](#重启和未决操作)、[交接和复盘](prompts/checks.md#逐角色交接检查) |
| 研究员送审，团队换证、精炼与结题 | 原文改变、未经核验就登记、撤证后仍沿用无效成果 | 用 [Core 回放](../engine/README.md#local-tests)核对登记，再比对[活跃依赖与固定版本](#证明版本) |
| 读者查图、交接线索和取得论文 | 读到旧项目或他人材料，稿件和审查依据错版 | [页面操作与导出物](#看板和交接)、[稿件审查、引文和编译记录](architecture/paper-studio.md#定向验证) |
| 使用者配置角色、调用工具和维护安装 | 身份或私记被复制、写入丢失或重复、诊断泄露正文、包无法运行 | [设置页与受限运行环境](development.md#按改动选择验证)、[实际授权与读回](architecture/runtime.md#定向回归)、[目标平台验收](#macos-离线包) |

同一操作跨层验证时，各自指出能发现的错误。例如，Core 能查出证明依赖写错，App 能查出撤权后仍交付正文，隔离 Host 能查出会话拿不到工具。保留最短的有效场景，取舍见[协作原则](../AGENTS.md#测试取舍)。

## 软件回归

先按[开发说明](development.md#首次准备开发环境)设置 `NODE26`。从仓库根目录运行与改动相关的一组或多组。

```sh
# Goal、Main 交接与恢复
"$NODE26" --test tests/main-control-service.test.mjs tests/project-main-session.test.mjs tests/main-handoff.test.mjs
# 人员、收件、权限与核验
"$NODE26" --test tests/objective-*.test.mjs tests/main-goal-worker-integration.test.mjs tests/research-bindings.test.mjs tests/research-sessions.test.mjs tests/verifier-fact-get.test.mjs tests/verification-read-audit.test.mjs
# 成果与下游
"$NODE26" --test tests/fact-sections.test.mjs tests/proof-artifact*.test.mjs tests/refinement-integration.test.mjs tests/dashboard-objective.test.mjs tests/dashboard-snapshot.test.mjs tests/horizons-archive.test.mjs
# 进展报告与离线附件
"$NODE26" --test tests/human-summary*.test.mjs tests/report-readout-contract.test.mjs tests/summary-offline.test.mjs
```

- 遇到失败时，按文件、测试名和失败原因与改动前对照。加载失败、超时和跳过单独列出，避免把未运行的场景当成通过。
- 复用[双人课题](#派工和停止)、[双证明](#证明版本)和[含内部标题的原文](#数学原文)。确认收件人、最终写入与点数，而不只看函数返回值。
- 改工具或文案时运行[声明与样本检查](prompts/checks.md#从工作树复查)。公开注册、会话选择、后端授权和实际收件分别取证。
- 改项目读取时，验证暂停且已结清的项目仍可查阅，批量查询中单个错误不影响其他结果，失权后不返回正文。读取失败不能伪装成空列表。

## 合成项目

### 派工和停止

用[双人集成夹具](../tests/main-goal-worker-integration.test.mjs)，容量 4，Iris、Rowan、Sage 每人 1 点，Talent 3 点。先测未授权与超额批次，再走正常流程。各步骤均核对会话、收件人与余额。

| 操作 | 预期结果 |
|---|---|
| 建题 A、B，派 Iris 和 Rowan 到 A，Iris 兼任 Leader | 陈述相同，个人指导只到本人，余额 2。此时不能再派 Talent。入组和成功启动不另行唤醒 Main |
| Iris 待机，Rowan 连续送审，中间一次退稿，主动写入 Memory 后也待机 | 登记和个人待机都不唤醒队友。Rowan 在原会话收到反馈并修订。Iris 收到主动分享的消息后可检索 Fact、维护笔记和汇报。两人的待机理由均可查阅 |
| Iris 恢复，改任 Rowan 为 Leader，再修题 | 旧 Leader 写入失败且笔记不变；新 Leader 可编辑和汇报。修题保留编号与历史，组员收到同版陈述 |
| Iris 从 A 调到 B 再回 A，撤回 Rowan，解散 A | 每次转组使用新会话。旧指导、核验和停止不作用于新委派。结清后余额依次回到 3、4，重复回执不重复退点 |

另用同一课题、指导和核验材料，对照 Rowan 在派工时任组长、在组内升任、转组后升任。分别在工作和待命时换任。让新组长处理指导、改写笔记、向 Main 汇报，由 Iris 读回笔记，并确认旧组长已失去写入和汇报权限。核对指导时区分 App 入队、Host 受理和会话实际收到的内容。单凭排队不能判定失联的原因。

另起一组，派 Sage 到 B。A 全员待机、B 仍在工作时，等 A 的在途消息和核验处理完，Main 只收一次 A 的名单与占点。此时请 Director 停止项目，核对三份原始 `runId` 的结算回执，余额恢复为 4。由普通外部助手恢复同一 Goal，Main 只收到一次唤醒。互换两者再测。Main 只能查看状态与结题。

### 重启和未决操作

- 项目 A 的旧日志损坏时，B 仍可独立启动和退点。首次读取 A 明确报错，修复后能按原权限读回，旧闹钟不唤醒 Main。
- 启动消息已受理、建项任务结算未明时重启。按[建项回执](architecture/projects.md#建项回执丢失)核对原任务，暂停状态不变。恢复时检查新余额，旧通知不能触发重复派工。
- 核验或登记中途转组，结果未明时保持占点，返回 `pending-settlement`。结清后按 `whenAvailable` 重新派遣。对照[原停止范围](architecture/projects.md#回执前重启)，新委派不受旧停止请求影响。换任 Main 后核对旧会话失权、课题笔记可读。
- 让一个成员的启动失败或旧会话清理失败。验明旧运行已结束且没有未决写入后，调度归还点数，其他成员能开工。若组长启动失败且组内还有人，Main 在同一条通知中收到失败结果、组长空缺和可用点数。工具超时后未发出的任务不会在后台启动。
- 让 Main 连续多轮请求失败并重置会话工具。分别用组长的新汇报和半小时节拍唤醒原 Main，核对工具恢复、Goal 代次不变、Worker 继续运行。让一次工具恢复失败，下一条新汇报仍应直接送达。第四小时只收到战略复盘。显式暂停后不再唤醒。
- 已保存的报告按项目授权读取。重启后核对 Markdown 和 HTML 原文、未结 Writer 的状态和看板选择，读取历史不启动新任务。报告分列已核验结果、研究判断和运行异常。断网后打开附件，核对公式、引文和匿名处理。

### 证明版本

构造 `{B, C} → D → E` 和 `C → F`，另给 D 一份只用 A 的证明。按[图与固定闭包](architecture/proofs.md#活跃图与固定闭包)验证：

1. 搜索 D，按编号读陈述和指定证明。Verifier 能读前件陈述，不能读其证明。重放同一次登记请求不重复写入。
2. 先固定稿件来源，再切换 D 的证明。E 的活跃闭包改经 A，F 仍依赖 C；旧稿与快照不变。尝试让 D 依赖 E，拒绝成环且保持原图。
3. B 只被备选证明引用时可归档，C 仍被 F 使用时不可单独归档。按号读归档不恢复节点，恢复归档不复活已撤销的证明。撤掉旧稿使用的证明后，历史仍可追溯，当前有效性反映失效。
4. 比较前件相同、正文不同的两份证明，精炼差异应识别改证。用两条互补结论送审结题。缺一个情形时 Main 收到缺口并继续研究，全部覆盖后才结题和固定原题证明。核验期间撤证或暂停，旧回执不能结题。核对精炼候选的独立核验与论文来源。

### 代际评估

在有基座的合成项目中登记 A。请 Director 委派从第 1 条到当前的评估，再为 A 换证并登记 B。并行评估第 2 条。前一个会话只能看到 A 的原证明，后一个能读 B 并回看换证前的 A。基座不占序号。重启后读回两份定性报告，核对模型、区间和代表性 Fact。用相同配置再评第 1 条时应取回原报告。

对连续 30 条的窗口，核对 Evaluator 收到的评分标准及 `status`、`list`、`read` 返回的版本和分数。重启后 0 分仍为 0。旧版定性报告应能按编号读回，不能代替新委派的 GHI 评分。

### 研究库

- 用超过 32 个授权项目查找末项。Director 改写问题、档案与成果描述后核对原文。普通助手能读，不能代为编辑。
- 将有独立成果的运行中项目归档。日常项目列表和搜索不再显示该项目，调度继续，成果仍可查。归档成果后精炼合并，新版应只在归档中出现。另存成果单列。恢复项目不恢复成果。
- 从含多个根结论的成果打开看板，对照换证前的固定证明与连边。返回时保留所选条目、检索词和阅读位置，其他窗口的看板不切换。
- 归档或删除旧 Main 会话后仍能查阅项目和证明。撤销项目跟踪后，本地页面不再列出或交付对应内容。

### 看板和交接

- 打开[看板](#页面验证)，分别在小图和数百节点的大图中拖动、缩放、点选，核对右侧陈述及前件。切换项目后再返回旧请求，确认旧内容没有覆盖新视图。撤权后不再显示正文。
- 导出快照后换证，重新打开快照仍显示导出时的证明版本，当前项目不受影响。另在离线 HTML 索引中检索、沿前件跳转，核对预览不会夹带证明正文，输入的标记按原文显示。
- 从[研究视野](architecture/horizons.md#本地验证)恢复备份，核对署名、来源和当前授权。让交接建项回执丢失，按原任务找回项目，确认没有重复建项或自动开工。

### 数学原文

直接使用[原文夹具](../tests/fact-sections.test.mjs)中带内部标题的陈述和证明。逐字节核对检索、图查询、核验、结题叙述、精炼和论文来源。保留标题后的假设及证明末句，不混入直觉段。另测长文、TeX、续读中换证和权限收回。

## 页面验证

在仓库根目录运行。设置页用 `npm run test:visual`。它用 Electron 加载实际面板，检查角色和人员编辑、项目授权与 TeX 路径。接口采用合成回执，截图和结果放在 `dist/visual/`。实际编译另按[论文工作室验收](architecture/paper-studio.md#定向验证)执行。

以下 macOS [布局测试](../tests/dashboard-layout.cjs)用合成数据检查研究看板和论文工作室的宽窄窗口与明暗主题，在大图上缩放和拖动节点，再打开导出的 HTML 检查搜索与导航。此处不启动完整宿主。先建父目录 `dist/`，最后一级由脚本创建。重复运行时换一个尚不存在的输出目录。研究视野另见[布局和权限测试](architecture/horizons.md#本地验证)。

```sh
mkdir -p dist
./node_modules/.bin/electron tests/dashboard-layout.cjs packages/hana-math/ui dist/dashboard-layout-01
# 实时刷新、核验详情、终态快照和派生图
(
  set -e
  ./node_modules/.bin/electron tests/workspace-monitor-dom.cjs packages/hana-math/ui dist/monitor-01
  for mode in verification-proof terminal-snapshot subproject-graph; do
    ./node_modules/.bin/electron tests/workspace-monitor-dom.cjs packages/hana-math/ui "dist/$mode-01" "$mode"
  done
)
```

## 隔离验证

- **Host 与 SDK。** 使用匹配版本的官方校验器和隔离 AppHost 验证最终交付物。后端成功装载，研究看板、研究库、论文工作室、研究视野、快照预览、实时预览和设置七页正常渲染并完成 SDK 握手。再操作本次变更涉及的页面。
- **文档预览。** 给 `--smoke` 追加 `--document`，分别打开合成 `.hanamathgraph` 和 [`.hanamathboard` 示例](../examples/live-dashboard.hanamathboard)。检查 `smoke.document.bindingStatus` 是否报错、撤权后是否拒绝读取。`initial-load-passed` 只确认完成握手与状态上报。若隔离宿主缺少 `hana.document.read`，单独用 Electron 和合成文档响应验证内容渲染，列明真实读取仍未验。
- **真实请求。** 获授权后，在隔离项目用真实模型走一条研究主线。按[角色交接场景](prompts/checks.md#逐角色交接检查)核对实际收件、停止及恢复。离线参数校验不能代替实际收件，Host 受理不能代替执行完成。
- **数学与论文。** 确认独立核验、Core 登记、证明闭包、固定稿件来源分别可查。改论文流程时按[工作室验收](architecture/paper-studio.md#定向验证)核对审稿、引文与 TeX 编译各自的证据。

## macOS 离线包

获准打包后，核对 `package.json`、锁文件和 [App 清单](../packages/hana-math/manifest.json)版本一致。在[匹配 SDK 的副本](development.md#首次准备开发环境)中补齐头像，准备已核验的 Apple Silicon Python 3.12.14 源目录 `PYTHON_SOURCE` 和对应的原始构建清单 `PYTHON_INVENTORY`。选用新的 `BUILD_ID`，避免覆盖旧包。

```sh
stage="dist/staging/$BUILD_ID/hana-math"
out="dist/$BUILD_ID"
mkdir -p dist && mkdir "$out" &&
  "$NODE26" scripts/build-cp2a.mjs --python-source "$PYTHON_SOURCE" --python-inventory "$PYTHON_INVENTORY" --out "$stage" &&
  "$NODE26" "$HANA_SERVER/scripts/extension-pack.mjs" --kind app --dir "$stage" --publisher Autinight --out "$out"
```

将 `RELEASE_ZIP` 指向新包，运行 `python3.12 -B scripts/check-package.py "$RELEASE_ZIP"`。核对 `.entry.json` 的发布者、权限、字节数和 SHA-256。在输出目录生成并复核 `SHA256SUMS.txt`，用[隔离宿主](development.md#按改动选择验证)验证最终 ZIP。解压后用包内 Python 和[固定诊断入口](../packages/hana-math/runtime/core_entry.py)核对导入、词表、记忆读写与核验要求。对照包内 `dependencies/runtime.json` 核实来源清单、原始下载校验值和第三方许可覆盖情况，缺失时单独说明。安装、发布和推送按当次授权执行。

## 交付说明

随交付说明版本、平台、验证命令和未验范围。遇到故障时附触发条件、错误码和最短复现步骤。区分软件夹具、真实 Core、隔离 Host 和实际模型会话的结果。
