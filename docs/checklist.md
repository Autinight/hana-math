# 交付验收

[开发索引](README.md) · [环境与命令](development.md) · [合成项目](#合成项目) · [隔离验证](#隔离验证) · [macOS 离线包](#macos-离线包)

按改动选择场景。先验证成功路径和最接近的失败路径。完整交付时串起授权、派工、独立核验、结题、论文读回和停止结算。

## 软件回归

先按[开发说明](development.md#首次准备开发环境)设置 `NODE26`。从仓库根目录运行与改动相关的一组或多组。

```sh
# Goal、Main 交接与恢复
"$NODE26" --test tests/main-control-service.test.mjs tests/project-main-session.test.mjs tests/stuck-main-handoff-and-dialogue-removal.test.mjs
# 人员、收件、权限与核验
"$NODE26" --test tests/objective-*.test.mjs tests/main-goal-worker-integration.test.mjs tests/research-bindings.test.mjs tests/research-sessions.test.mjs tests/verifier-fact-get.test.mjs tests/verification-read-audit.test.mjs
# 成果与下游
"$NODE26" --test tests/fact-sections.test.mjs tests/proof-artifact*.test.mjs tests/proof-refinement-e2e-integration.test.mjs tests/dashboard-objective.test.mjs tests/dashboard-snapshot.test.mjs tests/horizons-archive.test.mjs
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
| 建题 A、B，派 Iris 和 Rowan 到 A，Iris 兼任 Leader | 陈述相同，个人指导只到本人，余额 2。此时不能再派 Talent |
| Iris 待机，Rowan 写组内记录、连续送审，中间一次退稿 | Iris 收到消息并可响应、维护笔记和汇报，仍占点。Rowan 在原会话收到反馈并修订；Main 不收个人待机原因和逐条 Fact |
| Iris 恢复，改任 Rowan 为 Leader，再修题 | 旧 Leader 写入失败且笔记不变；新 Leader 可编辑和汇报。修题保留编号与历史，组员收到同版陈述 |
| Iris 从 A 调到 B 再回 A；撤回 Rowan，解散 A | 调动使用新委派。旧指导、核验和停止不作用于新委派。结清后余额依次回到 3、4；重复回执不重复退点 |

另起一组，派 Sage 到 B。A 全员待机、B 仍在工作时，等 A 的在途消息和核验处理完，Main 只收一次 A 的名单与占点。此时请 Director 停止项目，核对三份原始 `runId` 的结算回执，余额恢复为 4。由普通外部助手恢复同一 Goal，Main 只收到一次唤醒。互换两者再测。Main 只能查看状态与结题。

### 重启和未决操作

- 项目 A 的旧日志损坏时，B 仍可独立启动和退点。首次读取 A 明确报错，修复后能按原权限读回，旧闹钟不唤醒 Main。
- 启动消息已受理、建项任务结算未明时重启。按[建项回执](architecture/projects.md#建项回执丢失)核对原任务，暂停状态不变。恢复时检查新余额，旧通知不能触发重复派工。
- 核验或登记中途撤回，结果未明时保持占点。对照[原停止范围](architecture/projects.md#回执前重启)，新委派不受旧停止请求影响。换任 Main 后核对旧会话失权、课题笔记可读。
- 已保存的报告按项目授权读取。重启后核对 Markdown 和 HTML 原文、未结 Writer 的状态和看板选择，读取历史不启动新任务。

### 证明版本

构造 `{B, C} → D → E` 和 `C → F`，另给 D 一份只用 A 的证明。按[图与固定闭包](architecture/proofs.md#活跃图与固定闭包)验证：

1. 搜索 D，按编号读陈述和指定证明。Verifier 能读前件陈述，不能读其证明。重放同一次登记请求不重复写入。
2. 先固定稿件来源，再切换 D 的证明。E 的活跃闭包改经 A，F 仍依赖 C；旧稿与快照不变。尝试让 D 依赖 E，拒绝成环且保持原图。
3. B 只被备选证明引用时可归档，C 仍被 F 使用时不可单独归档。按号读归档不恢复节点，恢复归档不复活已撤销的证明。撤掉旧稿使用的证明后，历史仍可追溯，当前有效性反映失效。
4. 比较前件相同、正文不同的两份证明，精炼差异应识别改证。分别用完整目标结论和两个分支结论结题，分开核对结题、目标覆盖、固定版本和论文来源。

### 数学原文

直接使用[原文夹具](../tests/fact-sections.test.mjs)中带内部标题的陈述和证明。逐字节核对检索、图查询、核验、广播、结题叙述、精炼和论文来源。保留标题后的假设及证明末句，不混入直觉段。另测长文、TeX、续读中换证和权限收回。

## 隔离验证

- **Host 与 SDK。** 使用匹配版本的官方校验器和隔离 AppHost 验证最终交付物。后端成功装载，研究看板、论文工作室、研究视野、快照预览、实时预览和设置六页正常渲染并完成 SDK 握手。再操作本次变更涉及的页面。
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
