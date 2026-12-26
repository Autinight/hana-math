# 开发与验证

[开发索引](README.md) · [运行架构](architecture/runtime.md) · [验收场景](checklist.md) · [离线打包](checklist.md#macos-离线包)

在仓库根目录阅读 [AGENTS.md](../AGENTS.md)，用 `git status --short --branch` 核对分支和已有改动。验证使用合成数据。

## 只改文档

修改现有主题页。合并或移除文档时，更新[开发索引](README.md)、所有指向该页的链接和[检查清单](../scripts/check-docs.mjs)。普通文档只需要 Node 和 Git。

```sh
node scripts/check-docs.mjs
node scripts/sync-prompt-library.mjs --check
git diff --check
```

另核对页内锚点和新文件。`docs/prompts/` 中部分英文是[生成源稿](prompts/README.md)，只改说明时生成结果应保持不变。要修改模型看到的内容，按[工具复查步骤](prompts/checks.md#从工作树复查)操作。

## 首次准备开发环境

| 要做什么 | 需要什么 |
|---|---|
| 运行 App 测试 | `npm test` 的[测试脚本](../scripts/test.mjs)要求 Node 26。先用当前 Node 26，否则在本机 Hana Server 发行目录中查找。定向 `node --test` 使用当前 `PATH`，请先核对版本。 |
| 接入宿主 | 与目标 Hana Server 匹配的官方 Hana v2 App SDK。按[项目开发 Skill](../.agents/skills/hana-app-dev/SKILL.md)核对宿主的 `APPS.md` 和 SDK 声明。 |
| 运行 Core 单测或集成测试 | `python3.12` 在 `PATH` 上。引擎接口见[合同](../engine/CONTRACTS.md)。 |
| 验证页面与打包 | `npm ci` 安装 Electron 测试依赖。匹配版本的 UI 资源、头像和目标平台 Python 运行时另行准备。 |

将 `HANA_SERVER` 指向含 `APPS.md` 的目标 Server 目录。在干净的隔离副本准备配套的后端与页面 SDK，保留已有安装。

```sh
SDK_ARCHIVE="$HANA_SERVER/skills2set/hana-app-creator/assets/sdk/hana-app-sdk.tgz"
app=packages/hana-math
mkdir -p "$app/sdk" &&
  tar -xf "$SDK_ARCHIVE" -C "$app/sdk" --strip-components 2 package/dist &&
  cp "$app/sdk/ui.js" "$app/ui/assets/sdk.js" &&
  cp "$app/sdk/app-ui.js" "$app/sdk/app-ui.css" "$app/ui/assets/"
```

`npm test` 自动选择 Node 26。定向命令使用下面的 `NODE26`。设置 `HANA_SERVER_ROOT` 后可核对[离线模型请求](../tests/helpers/pi-requests.mjs)。如有本地 Danus 检出，可设置 `HANA_TEST_DANUS_REPO` 运行[看板对照](../tests/dashboard-project-overview.test.mjs)。

```sh
NODE26=$(node --input-type=module -e 'import {selectNode} from "./scripts/test.mjs"; console.log(selectNode())')
export HANA_SERVER_ROOT="$HANA_SERVER"
```

## 重构与测试取舍

- 从公开入口跟到写入者。删除操作前分别核对会话调用、[独立 Python 接口](../engine/CONTRACTS.md#compatibility-boundaries)、离线诊断和历史读取。旧记录仍需读取时保留读取与失效处理。
- 同步数据的保证可以复用。跨宿主调用后，代理归属、委派、停止代次或读取授权可能变化，在写入或交付前核对仍有效的凭据。
- 测试保护可观察的结果。改写旧用例时保留能暴露错误的最小场景。原契约失效或已有等效覆盖时，随变更说明取舍。只改说明或样式时按需核对效果。
- 区分明确失败与结果未明。后者先查原任务、写入回执及资源归属。对账规则见[写入超时](architecture/runtime.md#写入超时能否重试)。

## 按改动选择验证

按[软件回归](checklist.md#软件回归)选择定向用例。跨模块改动完成后，运行 App 和 Core 全量测试。

```sh
npm test
(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)
```

以下 macOS [布局测试](../tests/dashboard-layout.cjs)用合成数据检查研究看板和论文工作室的宽窄窗口与明暗主题，不启动完整宿主。先建父目录 `dist/`，最后一级由脚本创建；重复运行时换一个尚不存在的输出目录。研究视野另见[布局和权限测试](architecture/horizons.md#本地验证)。

```sh
mkdir -p dist
./node_modules/.bin/electron tests/dashboard-layout.cjs packages/hana-math/ui dist/dashboard-layout-01
```

用同一发行版的官方校验器和隔离 Host 做[启动验收](checklist.md#隔离验证)。指向本地 Electron 的绝对路径，让 Server 的子进程也能找到它。

```sh
export HANA_APP_ELECTRON="$(node -p 'require("electron")')"
test -x "$HANA_APP_ELECTRON" && "$NODE26" "$HANA_SERVER/scripts/validate-app.mjs" --dir packages/hana-math --smoke --json
```

获准打包后，在同一份隔离副本中完成[离线包构建与核验](checklist.md#macos-离线包)。验证成品时将上面的 `--dir packages/hana-math` 换成 `--archive "$RELEASE_ZIP"`。分别用合成快照和[实时看板示例](../examples/live-dashboard.hanamathboard)检查文档预览。

模型判断、引文核验与 TeX 编译各自取证。使用隔离 Host 时沿用官方 SDK、会话权限与任务结算，不伪造 `ctx` 或 `callToken`，不放开 `UNSAFE_TOOLS`。真实数据和原始会话由 Hana 管理。

## macOS 离线归档 Core IPC

仅在获准维护默认本机安装时，由数据所属用户运行[归档脚本](../scripts/archive-core-ipc.py)。它把符合条件的交换目录搬到同卷相邻目录，不释放磁盘空间。

1. 在 Hana 扩展管理界面用**宿主层**开关停用 Hana Math，直到脚本退出。单 Agent 停用、空闲回收或存在 `.complete` 都不能替代这一步。
2. 先用 `python3 scripts/archive-core-ipc.py` 预览，可加 `--limit N`（默认 1500）。只选至少 72 小时、结构合规且含 `.complete`、`request.json` 和 `result.json` 的交换。已知复用帧槽和未完成交换留在原位。
3. 核实后用 `--apply` 执行。脚本须能验证停用记录、进程和打开的句柄；检查失败就停止。记录批次 ID，保留 `MOVE-PLAN.json`，不要手动挪动文件。
4. 恢复前核对 IPC 容量，再用 `--restore <批次ID>` 恢复整批、回滚中断的归档或继续恢复。只支持本脚本创建的批次，旧清单和现场临时脚本不兼容。
