# Hana Math 开发说明

## 环境与第一轮测试

从 `Autinight/hana-math` 的 `main` 开始，先看 `git status --short --branch`。本机完整工作区已有 App SDK 和部分开发记录。GitHub 干净检出需要自行准备下列依赖，可用本文接续开发。

| 依赖 | 用途与来源 |
| --- | --- |
| Node 26 | Node 软件测试。`npm test` 会查找本机已安装的 Hana Server Node 26；独立环境直接用 Node 26。 |
| Python 3.12 | Python Core 测试及调用真实 Core 的测试。从 `PATH` 提供 `python3.12`。 |
| 官方 Hana v2 App SDK | 从获准使用的 Hana App Creator 取得 `hana-app-sdk.tgz`，将其中 `package/dist/` 的内容放到 `packages/hana-math/sdk/`。下方六组测试已用官方 `1.5.118-beta` SDK 验证。独立检出若报缺少 `sdk/app-contract/sdk-error.js`，先补 SDK。现有工作区保留原有 SDK，升级前先核对兼容性。 |
| UI 与构建资源 | 设置页、看板和安装包另需开发环境提供匹配的预构建 UI 资源、使用中的头像与目标平台 Python。`npm ci` 可按锁文件装本仓库的 Electron 测试依赖。 |

本机已装的 `hana-app-creator` Skill 提供平台说明和工具，官方 SDK 包位于该 Skill 的 `assets/sdk/hana-app-sdk.tgz`。[项目 Skill](../.agents/skills/hana-app-dev/SKILL.md) 写明开发所需的 v2 规则。完整接口查当前 Hana Server 版本目录内的 `APPS.md` 或 `APPS_EN.md`，再核对该 App 使用的 `sdk/app-contract/` 类型。Hana 托管终端可从 `HANA_APP_TOOLS_ROOT` 找到 Server 工具链目录。SDK 和本机资源留在开发环境中。[Hana v2 App 发布说明](https://github.com/liliMozi/openhanako/releases/tag/v1.0.0-beta)

若干净检出的 `packages/hana-math/sdk/` 尚不存在，在 macOS 或 Linux 上可从仓库根目录解包。将 `SDK_ARCHIVE` 指向取得的官方压缩包。

```sh
SDK_ARCHIVE=/path/to/hana-app-sdk.tgz
mkdir packages/hana-math/sdk &&
  tar -xf "$SDK_ARCHIVE" -C packages/hana-math/sdk --strip-components 2 package/dist
```

在仓库根目录使用 Node 26 跑当前论文链的基线。`2a3dcaa` 的干净检出补入官方 SDK 后，这六组共 228 例通过。

```sh
node --test tests/paper-stitch.test.mjs \
  tests/paper-report-service.test.mjs tests/paper-revision.test.mjs \
  tests/project-paper-math-flow.test.mjs tests/reference-verification.test.mjs \
  tests/research-tools-paper.test.mjs
```

修改后跑受影响的模块和入口测试。环境齐全时用 `npm test` 做全量回归。改 Python 时在仓库根目录运行 `(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)`。`node scripts/check-docs.mjs` 还要求本机开发记录齐全，GitHub 干净检出会报告这些文档缺失。

## 当前任务

**让同一份短稿走完「指定拼稿 → 查引文 → 定点修订 → 新版复审」。**

1. 让指定计划与末节拼出的稿件接入 `paper_audit`、`paper_verify` 和 `paper_revise`。让离线审计和在线核验绑定原稿及原账本，按核验结果修订时使用核验生成的账本。支持现有的作者意见修订方式。生成独立修订版，保留原稿、原账本和旧结果。
2. 让 `proposal.tex` 对应的已结算修订版可以重新查引文，并通过 `paper_verify_math` 得到与新版正文及账本绑定的 `MATH_REVIEW.json`。保留现有整篇源稿和拼稿的审稿入口。稿件或账本变更后重新核验，未查实的引文继续标记。
3. 用同一个合成稿跑通整链，确认原版仍可读回。覆盖错误版本、越权、归档损坏和任务未结算。实质缺口记为 `wrong`，可略意见单列。执行失败保留错误，无数学通过结论。

当前工作树已在软件层完成阶段七 1–5 项（合成 Host 与模型夹具验证）：
- 拼稿查引文、定点修订与新版复审（`tests/paper-stitched-revision-flow.test.mjs`）：`paper_audit` 与 `paper_revise`（`operator-notes`）接入指定拼稿链，`paper_verify` 与引用修订承接拼稿及核验后账本；已结算修订版（`proposal.tex`）可重新 `paper_audit`/`paper_verify` 并通过 `paper_verify_math` 复审，已结算 `reference-verification` 也可直接送 `paper_verify_math` 以在仅账本变更时绑定新账本复审。
- 按审稿意见补证明（`tests/paper-gap-fill-flow.test.mjs`）：`paper_revise` 新增 `mode: gap-fill`，仅用已核验 `factIds` 闭环 `wrong` 数学审稿并把新引文并入账本标 `unverified`，无依据时零模型调用返回 `needs_research`。
- 编译修复与交付门禁（`tests/paper-delivery-and-compile-fix.test.mjs`）：`paper_revise` 新增 `mode: compile-fix`；`paper_deliver` 校验同版正文/账本/`MATH_REVIEW.json` 绑定、`wrong` 拦截与显式 `override` 副本披露及可选编译回执检查。
- 深证明章节树组装（`tests/paper-chapter-tree.test.mjs`）：`paper_chapter_tree_stitch` 机械组装主稿与子章为不可变 `paper-chapter-tree` 报告（含 `confirmedStyleRules` 确认门），并接通下游修订、查引文、审稿与交付。

尚未验证项：打包安装、隔离 Host 冒烟、受管隔离 TeX Host 实际编译、真实模型审稿及真实长稿端到端验收。

## 代码入口与验收回报

- [工具 schema 与分发](../packages/hana-math/research-tools.mjs)、[项目授权和入口](../packages/hana-math/project-service.mjs)、[报告任务、稿件读取与归档](../packages/hana-math/project-report-service.mjs)、[报告种类和交付](../packages/hana-math/project-report-kinds.mjs)。重点看 `stitchInternal`、`revisionMaterial`、`notesRevisionMaterial` 和 `paperMathSource`。
- [Danus 的论文工作流](../packages/hana-math/references/danus/.agents/skills/write-paper/SKILL.md) 是行为参考。运行阶段以当前 App 的 SDK、权限和报告模型为准。
- 回报实际改动、执行过的测试命令、通过和失败数量，以及未验证的环节。合成 Host、真实 Python Core、真实 Hana Host 或模型的结果分别记载。打包、隔离启动和真实研究也各有验收条件。宿主验证步骤见 [hana-app-dev](../.agents/skills/hana-app-dev/SKILL.md)。
