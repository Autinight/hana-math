# Hana Math 开发索引

[使用说明](../packages/hana-math/README.md) · [开发与验证](development.md) · [架构路线图](roadmap.md) · [交付验收](checklist.md)

第一次接手先看[研究实现地图](architecture/objective.md)，按要改的行为找到负责写入的模块。版本与权限以 [App 清单](../packages/hana-math/manifest.json)为准。

[2.0.25 交付验证](test-baseline.md#本次交付验证)列出离线包、校验结果和未验证范围。21 项架构整改的取舍见[路线图](roadmap.md)和[全局架构复核](test-baseline.md#全局架构复核)。

## 按任务查资料

| 我要做什么 | 先查 | 验证与对照 |
|---|---|---|
| 清理不可达分支、旧模式与孤立导出 | [不可达分支清理清单](unreachable-branches.md) | [整改进度](roadmap.md) |
| 区分既有失败与新增回归、核对旧工具名 | [2.0.24 测试基线](test-baseline.md#2024-软件测试失败基线) | [软件回归](checklist.md#软件回归) |
| 建项、授权、派工、调动或换 Main | [项目控制](architecture/projects.md) | [四点派工](checklist.md#派工和停止) |
| 修改项目笔记和课题笔记 | [记录和读写权限](architecture/objective.md#课题委派与记录) · [项目笔记源稿](prompts/objective.md#tool-project_notes) | [调用样例](prompts/calls.md#t60-main_project_notes) |
| 查待机、收件、连续送审或停止结算 | [研究运行时](architecture/research.md) | [逐角色检查](prompts/checks.md#逐角色交接检查) |
| 查宿主、工具分发、Core 请求或资源释放 | [共享运行时](architecture/runtime.md) | [Python 合同](../engine/CONTRACTS.md) · [App 开发 Skill](../.agents/skills/hana-app-dev/SKILL.md) |
| 改证明依赖、换证、纠错或结题 | [活跃图与固定闭包](architecture/proofs.md#活跃图与固定闭包) | [双证明场景](checklist.md#证明版本) |
| 查固定成果、精炼与发布 | [证明版本与精炼](architecture/proofs.md) | [数学原文回归](checklist.md#数学原文) |
| 改论文写作、审稿与编译 | [论文工作室](architecture/paper-studio.md) | [论文来源读取](../packages/hana-math/paper-studio/paper-source-reader.mjs) |
| 查研究视野、证据与 Director 授权 | [研究视野](architecture/horizons.md) | [工具与参数](prompts/tools/horizons.md) |
| 查看板、暂停后读取或快照 | [看板服务](../packages/hana-math/project/workspace-dashboard.mjs) · [快照解码](../packages/hana-math/ui/dashboard/snapshot.mjs) | [读取与权限回归](checklist.md#软件回归) |
| 改模型看到的工具、参数、提示或回执 | [提示词库](prompts/README.md) · [按工具名查](prompts/catalog.md) | [按角色查](prompts/inventory.md) · [装配检查](prompts/checks.md) |

## 文档维护

- 已实现的行为、关键约束和排查依据只在对应的 `architecture/` 模块维护。合成场景放在验收页，模型原文只在 `prompts/` 的生成源稿维护。
- 待办与整改进度只在路线图勾选。交付页只列可复用的验收标准，不跟踪问题状态或累积版本流水。证据应注明对应版本和验证环境。
- 修改前读[仓库规范](../AGENTS.md)，提交前按[文档检查](development.md#只改文档)核对链接、源稿和生成结果。
