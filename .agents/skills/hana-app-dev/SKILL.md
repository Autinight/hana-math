---
name: hana-app-dev
description: Develop and verify the Hana Math v2 App. Use when changing math_project tools, manuscript and report workflows, Host SDK integration, App packaging, or Hana runtime validation. 适用于 Hana Math 论文管线、工具、报告和宿主兼容性开发。
---

# Hana Math App 开发

从[项目开发说明](../../../docs/development.md)核对环境和当前任务，用 `git status --short --branch` 确认工作范围。查阅已授权的项目对话补充决策背景。

## Hana v2 接口规则

- **清单与装载。** App 位于 `packages/hana-math/`，`manifestVersion` 固定为 `2`，`id` 与包目录名一致，`entry` 和 `icon` 指向包内文件。沿用 `index.js` 的 `defineApp(async sdk => …)` 和随包 SDK。根据 `minAppVersion` 核对新增接口，避免依赖 Host 私有模块或 v1 插件接口。
- **能力与权限。** `manifest.json` 的 `capabilities` 和 `network` 声明所需范围，实际授权由 Host 管理。复用现有能力和授权路径。权限不足时保留错误，新增能力或扩展网络范围走 Host 审阅。
- **工具与会话。** 等待 `sdk.tools.register` 的注册结果，沿用本项目的注册和清理逻辑。创建者身份以 Host 提供的调用上下文与项目记录核对。`callToken` 只用于对应的调用授权，禁止伪造、落盘或把它当作任务 ID。会话范围任务由 `sdk.tasks` 管理，后续按宿主返回的任务 ID 查状态和结算。
- **存储与附件。** App 自有数据使用 `sdk.dataDir` 下的现有存储服务。访问用户资源用 `sdk.resources`，交付走已有 SessionFile 附件路径。ResourceIO 的授权范围与 App 进程直接访问本地文件的权限分别由 Host 和沙箱检查。保持稿件、引用账本与审稿结论的绑定，以及旧报告的可读性。

## 修改与验证

1. 沿 `research-tools.mjs` 的参数和分发、`project-service.mjs` 的授权、`project-report-service.mjs` 的生命周期与归档、`project-report-kinds.mjs` 的报告类型查代码。改变论文流程时查阅[仓库内的 Danus 写作规程](../../../packages/hana-math/references/danus/.agents/skills/write-paper/SKILL.md)。
2. 先跑软件测试，用现有夹具覆盖归属、错版、归档损坏和未结算。核对 Host 行为时，读同版本 Hana Server 的 `APPS.md` 或 `APPS_EN.md`、App Creator 的 `references/builder.md` 和 `packages/hana-math/sdk/app-contract/` 类型声明。
3. 需要验证包或启动时，使用官方 `validate-app.mjs`。静态检查读取清单和资源，`--smoke` 在临时 AppHost 中运行候选包。真实会话、资源授权、模型调用和托管运行时需对应的隔离场景；通用启动检查不会为原生运行或联网自动授权。外部终端使用 App Creator 包装器时，可通过 `HANA_APP_TOOLS_ROOT` 定位官方工具链。
4. 回报变更文件、实际测试命令和结果、Host 与 SDK 版本、未验环节。真实稿件审稿使用获准的稿件及其原创建会话。按当次授权处理安装和发布。
