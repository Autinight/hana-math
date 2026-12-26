# 开发与验证

[开发索引](README.md) · [运行架构](architecture/runtime.md) · [实施路线](roadmap.md) · [交付验收](checklist.md)

在仓库根目录工作。先读 [AGENTS.md](../AGENTS.md)，执行 `git status --short --branch`，核对当前分支和已有改动。下面的命令都从仓库根目录执行。只改文档时不需要 SDK、Python 或 Electron。

## 只改文档

运行 `node scripts/check-docs.mjs` 和 `git diff --check`。涉及提示词库时另跑 `node scripts/sync-prompt-library.mjs --check`；只改说明文字不应改变运行时模板。

优先更新已有主题页。新增或合并文档时，同步[索引](README.md)、[检查清单](../scripts/check-docs.mjs)和所有入站链接。检查脚本只校验文件、相对路径和篇幅；另查 `#` 锚点、新文件的行尾与终止换行。用 `git status` 核对交付范围。

## 首次准备开发环境

| 要做什么 | 需要什么 |
|---|---|
| 运行 App 测试 | `npm test` 的[测试脚本](../scripts/test.mjs)要求 Node 26。先用当前 Node 26，否则在本机 Hana Server 发行目录中查找。定向 `node --test` 使用当前 `PATH`，请先核对版本。 |
| 接入宿主 | 与目标 Hana Server 匹配的官方 Hana v2 App SDK。按[项目开发 Skill](../.agents/skills/hana-app-dev/SKILL.md)核对宿主的 `APPS.md` 和 SDK 声明。 |
| 运行 Core 单测或集成测试 | `python3.12` 在 `PATH` 上。引擎接口见[合同](../engine/CONTRACTS.md)。 |
| 验证页面与打包 | `npm ci` 安装 Electron 测试依赖。匹配版本的 UI 资源、头像和目标平台 Python 运行时另行准备。 |

干净检出不含 SDK。将 `SDK_ARCHIVE` 指向 `hana-app-creator` 的 `hana-app-sdk.tgz`，同时准备后端与页面 SDK。已有 SDK 时另建隔离目录，不覆盖现有安装：

```sh
app=packages/hana-math
mkdir -p "$app/sdk" &&
  tar -xf "$SDK_ARCHIVE" -C "$app/sdk" --strip-components 2 package/dist &&
  cp "$app/sdk/ui.js" "$app/ui/assets/sdk.js" &&
  cp "$app/sdk/app-ui.js" "$app/sdk/app-ui.css" "$app/ui/assets/"
```

## 重构与测试取舍

**测试服从设计，设计服从实际需求。** 先核对[现行边界](roadmap.md#现行边界)。按公开入口、实际调用与兼容承诺确定保留范围。区分历史只读、当前项目恢复和新任务运行，不因一种行为仍有用途而保留另一整套实现。

旧测试失败时，先问：**没有这条断言，哪种错误会漏过？谁会受影响？** 对照新设计和仍须履行的兼容承诺，判断这项保证是否必要，能否用更简单的结构实现。如果允许操作明确失败，评估调用者会实际失去什么。

| 旧测试保护的内容 | 处理原则 |
|---|---|
| 数学原文与独立核验、授权与归属、数据安全、真实资源边界 | 即使故障罕见也保留有效覆盖。改写时验证错误确实会被发现，不能只验成功返回。 |
| 正常工作流程、真实故障揭示的风险 | 按新契约验证调用者最终得到的结果。保留能复现风险的最小用例，不必照搬旧调用顺序。 |
| 同一性质的重复排列 | 合并夹具或参数化，保留能区分不同错误的反例。不同权限、写入和结算路径仍分别验证。 |
| 旧实现细节、低概率且损失轻微的特例 | 仍需支持的旧行为放入兼容测试。既无现行承诺、又不覆盖独立风险的断言可以退役。不为不合理输入强求自动纠正。 |
| 只在大规模下才需测量的性能和容量 | 独立做压力测试，改动相关路径或验证容量承诺时运行。能用小样本复现的正确性问题留在常规回归。 |

合并或替换断言时，指出哪条测试接替了它；退役时，说明为何不再需要这项保证。理由随变更记录，同类用例可合并说明。原因不明的失败保留待查，不能靠删断言、放宽阈值或跳过测试换取通过。代码行数、测试数量和删减比例都不作为目标。

## 按改动选择验证

按[软件回归](checklist.md#软件回归)取得 `NODE26` 并选择定向用例。改 Worker 工具时，先核对[注册与样本](prompts/checks.md#从工作树复查)、实际分发和接收方。联调后再跑全量回归：

```sh
npm test
(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)
```

以下 macOS [布局测试](../tests/dashboard-layout.cjs)用合成数据检查研究看板和论文工作室的宽窄窗口与明暗主题，不启动完整宿主。先建父目录 `dist/`，最后一级由脚本创建；重复运行时换一个尚不存在的输出目录。研究视野另见[布局和权限测试](architecture/horizons.md#本地验证)。

```sh
mkdir -p dist
./node_modules/.bin/electron tests/dashboard-layout.cjs packages/hana-math/ui dist/dashboard-layout-01
```

用与目标版本匹配的官方校验器和隔离 Host 做[启动验收](checklist.md#隔离验证)。将 `HANA_SERVER` 指向含 `APPS.md` 的 Server 目录。指定 Electron 绝对路径，让子进程从 Server 目录也能找到它：

```sh
export HANA_APP_ELECTRON="$(node -p 'require("electron")')"
test -x "$HANA_APP_ELECTRON" && "$NODE26" "$HANA_SERVER/scripts/validate-app.mjs" --dir packages/hana-math --smoke --json
```

获准打包后，在同一份隔离副本中完成[离线包构建与核验](checklist.md#macos-离线包)。验证成品时将上面的 `--dir packages/hana-math` 换成 `--archive "$RELEASE_ZIP"`。分别用合成快照和[实时看板示例](../examples/live-dashboard.hanamathboard)检查文档预览。

## 限制的设计与验收

**信任模型能理解工作契约，程序只强制必要的工程约束。** 说清目标、权限、已确认的结果和必要的下一步。数学判断、研究方法和表达交给研究员。除非下游接口要求固定格式，不规定措辞、句数或思考步骤。例如 [Worker 送审](architecture/research.md#从候选到可引用的-fact)后，回执说明已送审并等待核验；程序负责防止重复登记和提前释放点数。不要为假想的误解叠加提醒、计数器或恢复分支。

**允许明确失败，不强求自动恢复。** 过期的停止请求不得作用于下一份委托。启动回执丢失时先查原请求；仍无法确认就报告待核实，保留占用和对账依据，不重复启动或提前还点。只暂停依赖该结果的动作。新增、收紧或保留限制时，说明保护什么、风险依据、最少需要拦哪一步、正常任务如何继续。验收应确认合法操作取得完整结果，越界操作未产生副作用。例如核验期间前件合法换证，陈述和资格未变，登记应能继续；若前件被撤销，旧核验不能支持登记。

只用合成数据。工作树之外的研究数据、凭据和原始会话由 Hana 管理；不伪造 `ctx` 或 `callToken`，不放开 `UNSAFE_TOOLS`。候选证明统一经 `fact_submit` 送审，每次由新开的 Verifier 独立核验；TeX 编译保持隔离。汇报时区分软件夹具、真实 Core、隔离 Host 与实际会话。部署、发布和推送均需当次授权。

## macOS：离线归档 Core IPC

这是运行数据维护，和归档设计文档无关。仅在获准维护默认本机安装时，由数据所属用户运行[归档脚本](../scripts/archive-core-ipc.py)。它把符合条件的交换目录搬到同卷相邻目录，不释放磁盘空间。

1. 在 Hana 扩展管理界面用**宿主层**开关停用 Hana Math，直到脚本退出。单 Agent 停用、空闲回收或存在 `.complete` 都不能替代这一步。
2. 先用 `python3 scripts/archive-core-ipc.py` 预览，可加 `--limit N`（默认 1500）。只选至少 72 小时、结构合规且含 `.complete`、`request.json` 和 `result.json` 的交换。已知复用帧槽和未完成交换留在原位。
3. 核实后用 `--apply` 执行。脚本须能验证停用记录、进程和打开的句柄；检查失败就停止。记录批次 ID，保留 `MOVE-PLAN.json`，不要手动挪动文件。
4. 恢复前核对 IPC 容量，再用 `--restore <批次ID>` 恢复整批、回滚中断的归档或继续恢复。只支持本脚本创建的批次，旧清单和现场临时脚本不兼容。
