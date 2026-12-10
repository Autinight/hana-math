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

打包发版前需使用隔离 Hana Host（`app-validation-smoke.mjs` 搭配 `HANA_APP_ELECTRON=./node_modules/.bin/electron`）验证后端加载与 4 个 UI 页面渲染。

## 核心代码入口

| 模块 | 入口文件 | 职责 |
| --- | --- | --- |
| App 入口与装配 | [index.js](../packages/hana-math/index.js)、[bootstrap.mjs](../packages/hana-math/bootstrap.mjs) | App 生命周期、服务初始化与错误隔离 |
| 工具定义与分发 | [research-tools.mjs](../packages/hana-math/research-tools.mjs) | 全部模型工具 Schema、输入校验与路由 |
| 研究与验证管线 | [research-service.mjs](../packages/hana-math/research-service.mjs)、[research-bindings.mjs](../packages/hana-math/research-bindings.mjs) | Worker 轮次调度、Verifier 核验门与角色权限绑定 |
| 项目与 Goal 控制 | [project-service.mjs](../packages/hana-math/project-service.mjs)、[main-control-service.mjs](../packages/hana-math/main-control-service.mjs)、[project-main-session.mjs](../packages/hana-math/project-main-session.mjs) | 项目生命周期、Main 会话绑定、30m/4h 节拍与多 Worker 管理 |
| 上下文与角色包 | [context-service.mjs](../packages/hana-math/context-service.mjs)、[worker-context.mjs](../packages/hana-math/worker-context.mjs)、[contract-adaptation.mjs](../packages/hana-math/contract-adaptation.mjs) | 工作区准备、角色契约/Skill 适配与哈希钉住 |
| 进展报告与 Paper Studio | [project-report-service.mjs](../packages/hana-math/project-report-service.mjs)、[paper-service.mjs](../packages/hana-math/paper-studio/paper-service.mjs)、[paper-dispatch.mjs](../packages/hana-math/paper-studio/paper-dispatch.mjs)、[paper-compile-service.mjs](../packages/hana-math/paper-compile-service.mjs) | 项目进展报告、独立论文工作区、角色派发、引文/审稿门禁、受管 TeX/BibTeX 编译与交付 |
| Python Core 引擎 | [research.py](../engine/src/hana_math_engine/research.py)、[service.py](../engine/src/hana_math_engine/service.py)、[factgraph.py](../engine/src/danus/core/factgraph.py)、[global_memory.py](../engine/src/danus/core/global_memory.py) | 事实图、全局/本地记忆、项目锁与离线核心门面 |

## 开发与汇报底线

- 用合成数据开发，不读取工作树外的研究数据、凭据或原始会话；不伪造 `ctx` 或 `callToken`。
- 严禁放开 `UNSAFE_TOOLS`；保持独立冷启动 Verifier、`fact_submit` 唯一入图门与 TeX 编译隔离护栏。
- 汇报时区分合成测试、真实 Python Core 与隔离/真实 Hana Host 证据；部署、发布与推送按当次任务授权执行。
- 当前开发重心与排期见 [路线图](roadmap.md)。
