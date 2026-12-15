# Hana Math 开发说明

## 环境准备

从 `Autinight/hana-math` 的 `main` 分支开始，先用 `git status --short --branch` 检查工作树。干净检出需要准备以下本地依赖：

| 依赖 | 用途与来源 |
| --- | --- |
| Node 22+ / 26 | 运行 Node 软件测试。`npm test` 优先使用本机已安装的 Hana Server Node；也可直接用 `node --test`。 |
| Python 3.12 | 运行 Python Core 单测与真实 Core 集成测试（`python3.12` 在 `PATH` 中可用）。 |
| 官方 Hana v2 App SDK | 从获准使用的 `hana-app-creator` Skill 取得 `hana-app-sdk.tgz`，将 `package/dist/` 解压到 `packages/hana-math/sdk/`。 |
| UI 与打包资源 | 设置页、看板和安装包需匹配版本的预构建 UI 资源、头像及目标平台 Python 运行时；`npm ci` 安装本仓库 Electron 测试依赖。 |

```sh
# 干净检出首次补齐官方 SDK（将 SDK_ARCHIVE 指向 hana-app-sdk.tgz）
mkdir -p packages/hana-math/sdk &&
  tar -xf "$SDK_ARCHIVE" -C packages/hana-math/sdk --strip-components 2 package/dist
```

开发 Hana v2 App 工具、会话、报告或验证流程时，遵循项目 Skill [hana-app-dev](../.agents/skills/hana-app-dev/SKILL.md)。宿主接口以对应 Hana Server 版本目录内的 `APPS.md` / `APPS_EN.md` 与 `packages/hana-math/sdk/app-contract/` 为准。

## 测试与验证命令

```sh
# 定向运行受影响模块测试（推荐改动时先跑）
node --test tests/research-service.test.mjs tests/research-tools.test.mjs

# 全量 Node 回归
npm test

# Python Core 测试
(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)

# 活文档链接与篇幅校验
node scripts/check-docs.mjs

# 校验构建出的发布压缩包（对照源码与 build-inventory.json）
python3 scripts/check-package.py dist/release-<version>/app-hana-math-<version>.zip
```

打包发版前需使用隔离 Hana Host（`app-validation-smoke.mjs` 搭配 `HANA_APP_ELECTRON=./node_modules/.bin/electron`）验证后端加载以及研究看板、论文工作室、研究视野、快照预览、实时预览和设置 6 个页面的渲染与 SDK 握手。

在 macOS 上运行 `./node_modules/.bin/electron tests/dashboard-layout.cjs packages/hana-math/ui dist/dashboard-layout-01`，用合成数据检查宽窄窗口与明暗主题。输出目录须为新路径。该测试不连接宿主，不能替代上述验收。

## 研究视野

参见[设计书 V1.0](design/research-horizons.md)与[分场景验收表](research-horizons-checklist.md)，两者都不是发布记录。执行 `node --test tests/horizons-*.test.mjs` 验证合成档案、助手绑定、协作和页面状态。执行 `./node_modules/.bin/electron tests/horizons-ui-layout.cjs packages/hana-math/ui dist/horizons-layout-01` 在新输出目录检查阅读界面。

- `horizons/archive.json` 位于 App 数据目录，独立于项目。每次更改在同一快照中保存正文版本和幂等回执，沿用单进程写入约束。损坏时拒绝覆盖。`horizons/access.json` 只保存助手标识、绑定代次和凭证摘要；助手专属存储负责核对调用身份。读取旧绑定时忽略项目名单，无须迁移。
- 普通外部助手和 Director 均可使用 `math_horizons`、`math_horizons_write`、`math_horizons_curate`、`math_horizons_sources`、`math_horizons_dialogue` 和 `math_horizons_handoff`。`search_sources` 不传 `projectIds` 时在查询时发现项目，传入时只筛选本次查询。Main 只使用 `math_project_main` 的定向检索、提名或更正、阅读本项目回顾及回信动作。发送获受理不是回复，任务完成也不证明目标操作已执行。
- 主张引用由 `projectId + factId` 构成，固定证明另附成对的 `artifactId + contentHash`。内部 Core 的 `proof_fact_evidence` 校验闭包，不建立证明或恢复剪枝。严格读取逐跳核对基座的身份和内容哈希。只有原文一致、明确合取 `(P) ∧ (Q)` 的逐项覆盖或精确否定 `¬(P)` 才能作出对应判断，其他数学改写不从字符串猜测。历史引用不声称当前有效。
- 启动只补读已有进度的项目回顾，新项目按需读取。普通助手或 Director 在原生对话中用 `prepare` 固定候选版本和来源，用 `execute` 建项。两条建项路径都传 `startGoal: false`。就绪后用 `start` 单独启动，不经设置页审批。回执不明时先 `check`，不自动重建或补启动。
- JSON 备份只含数学档案、历史版本、相关来源和幂等回执，不含助手绑定、运行状态或派工。只恢复到空档案，保持当前绑定并实时重查证据。校验和不能验证备份的作者，勿恢复不可信的文件。
- 写入验收必须覆盖与 Host 匹配的 Node `--permission` 环境。此环境允许写入 App 数据目录，但禁止 `fsync`。快照关闭临时文件后再原子替换，不能保证断电后持久。只检查页面握手不能证明绑定、提名或交接能保存。
- 开发交付保留软件回归和隔离 Host 加载检查。真实助手身份、自主活动、双向投递、换任与解绑、跨页阅读等六项由用户在日常使用中验收，不要求另装测试 App，不阻塞开发交付。未实测的项目不计为通过。详见验收表。

## macOS：离线归档 Core IPC

用数据所属用户运行 `python3 scripts/archive-core-ipc.py`；默认只预览，可用 `--limit N` 调整批量（默认 1500）。先在 Hana 的扩展管理界面用**宿主层**开关停用 Hana Math，并保持停用至命令退出；单 Agent 停用、空闲回收或仅有 `.complete` 均不够。用 `--apply` 执行，记下输出的批次 ID；用 `--restore <批次ID>` 恢复整批，也可回滚中断的归档或继续中断的恢复。保留 `MOVE-PLAN.json`，不要手动搬动批次内文件。`--restore` 只接受本脚本创建的批次，不兼容现场临时脚本的时间戳批次及旧清单。

脚本只处理默认本机安装的 `research/core-calls` 及其同卷相邻归档 `core-calls-archive`。它只搬迁至少 72 小时、形态合规且 `.complete`、`request.json`、`result.json` 齐全的交换目录；已知复用帧槽及未完成交换保持原位。它不删除数据、不释放卷空间；恢复前需自行确认 IPC 容量余量。实际移动要求宿主停用记录可验证，且 macOS 可观测的 Math App/Core 进程和打开句柄检查均通过；检查失败即停止，不提供强制绕过。仅支持当前可识别的宿主记录格式和进程形态；预览不证明停用，进程/句柄检查也不替代维护期间保持停用、避免并发写入的操作约束。

## 核心代码入口

| 模块 | 入口文件 | 职责 |
| --- | --- | --- |
| App 入口与装配 | [index.js](../packages/hana-math/index.js)、[bootstrap.mjs](../packages/hana-math/bootstrap.mjs) | App 生命周期、服务初始化与错误隔离 |
| 工具定义与分发 | [research-tools.mjs](../packages/hana-math/research-tools.mjs)、[tool-normalizer.mjs](../packages/hana-math/tool-normalizer.mjs) | 全部模型工具 Schema、零报错参数归一化、输入校验与路由 |
| 研究与验证管线 | [research-service.mjs](../packages/hana-math/research-service.mjs)、[research/](../packages/hana-math/research/run-store.mjs)（`primitives`、`run-store`、`run-runtime`、`verification`、`run-execution`）、[research-bindings.mjs](../packages/hana-math/research-bindings.mjs) | 研究运行门面与拆分模块（状态与历史恢复、执行原语、独立 Verifier 核验、轮次与工具调度）及角色权限绑定 |
| 证明版本与精炼 | [proof-artifact-service.mjs](../packages/hana-math/proof-artifact-service.mjs)、[proof-refinement-service.mjs](../packages/hana-math/proof-refinement-service.mjs)、[refinement/](../packages/hana-math/refinement/publish-coordinator.mjs)（`primitives`、`scope`、`store`、`review`、`publish-coordinator`、`decisions`） | 证明版本不可变闭包、精炼分支/任务存储、L0–L4 作用域、候选审核、独立发布协调与决策执行 |
| 项目与 Goal 控制 | [project-service.mjs](../packages/hana-math/project-service.mjs)、[project/](../packages/hana-math/project/store.mjs)（`primitives`、`store`、`access`、`main-handoff`、`worker-slots`、`subprojects`、`refinement-orchestration`、`succession`、`workspace-dashboard`、`dashboard-catalog`、`core-queue`）、[main-control-service.mjs](../packages/hana-math/main-control-service.mjs)、[project-main-session.mjs](../packages/hana-math/project-main-session.mjs) | 项目门面与拆分模块（基础原语、存储、访问、换任、Worker 槽位、子项目、精炼、换代、看板跟随与发布、Core 队列）、Main 会话绑定与 30m/4h 节拍 |
| 上下文与角色包 | [context-service.mjs](../packages/hana-math/context-service.mjs)、[worker-context.mjs](../packages/hana-math/worker-context.mjs)、[explorer-profile.mjs](../packages/hana-math/explorer-profile.mjs) | 原生动态工作区准备、角色卡同步与只读 Explorer 校验 |
| 进展报告与 Paper Studio | [project-report-service.mjs](../packages/hana-math/project-report-service.mjs)、[paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs)、[paper-dispatch.mjs](../packages/hana-math/paper-studio/paper-dispatch.mjs)、[paper-compile-service.mjs](../packages/hana-math/paper-compile-service.mjs) | 项目进展报告、独立论文工作区、角色派发、引文/审稿门禁、受管 TeX/BibTeX 编译与交付 |
| Python Core 引擎 | [research.py](../engine/src/hana_math_engine/research.py)、[service.py](../engine/src/hana_math_engine/service.py)、[factgraph.py](../engine/src/hana_math_engine/core/factgraph.py)、[global_memory.py](../engine/src/hana_math_engine/core/global_memory.py) | 事实图、全局/本地记忆、项目锁与离线核心门面 |

## 开发与汇报底线

- 用合成数据开发，不读取工作树外的研究数据、凭据或原始会话；不伪造 `ctx` 或 `callToken`。
- 严禁放开 `UNSAFE_TOOLS`；保持独立冷启动 Verifier、`fact_submit` 唯一入图门与 TeX 编译隔离护栏。
- 汇报时区分合成测试、真实 Python Core 与隔离/真实 Hana Host 证据；部署、发布与推送按当次任务授权执行。
- 当前开发重心与排期见 [路线图](roadmap.md)。
