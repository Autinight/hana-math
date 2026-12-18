# Hana Math 开发文档

[使用说明](../packages/hana-math/README.md) · [仓库规范](../AGENTS.md) · [开发与验证](development.md) · [路线图](roadmap.md)

## 当前工作

| 想了解什么 | 入口 |
|---|---|
| 日常研究时值得留意什么？ | [实测指引](checklist.md#日常实测)。遇到问题再记录，不用重跑旧清单。 |
| 当前有哪些待修缺陷和待排查现场？ | [待修与待排查](confirmed-fixes.md)。按优先级收口当前基线缺陷，另含 `6649` 实机待查记录。 |
| 哪些行为必须在隔离环境验证？ | [宿主验证](checklist.md#隔离验证) · [Worker 回归场景](design/worker-validation.md#回归场景) · [App 开发 Skill](../.agents/skills/hana-app-dev/SKILL.md) |
| 后续待办与历史记录在哪里查？ | [开发路线图](roadmap.md#待办事项) · [查阅历史资料](roadmap.md#查阅历史资料) |

## 当前实现

| 要查的路径 | 入口 |
|---|---|
| 工具注册、角色权限、写入超时或 Core 通信 | [共享运行时](architecture/runtime.md) · [Python 接口合同](../engine/CONTRACTS.md) |
| 私有研究员、授权与停接 | [设置界面](../packages/hana-math/ui/assets/researchers.mjs) · [项目授权](../packages/hana-math/project/roster.mjs) · [私有实例](../packages/hana-math/researcher-host.mjs) · [手动替换新实例的会话头像](architecture/projects.md#手动替换新实例的会话头像) |
| 项目启动、恢复、暂停、换 Main 或派生新项目 | [项目与 Goal](architecture/projects.md) |
| Worker 接题、核验、交卷和 Beat，记忆、子目标与下钻 | [研究运行时](architecture/research.md) · [已核验 Fact 的学术契约](design/role-writing-contract.md#已核验-fact-的学术契约) |
| 事实剪枝与撤销、证明版本、精炼审核与发布 | [证明版本与精炼](architecture/proofs.md) · [分支文案](prompts/refinement.md) |
| 进展报告、报告归档与恢复 | [报告服务](../packages/hana-math/project-report-service.mjs) · [归档与恢复测试](../tests/human-summary.test.mjs) · [读回契约](../tests/report-readout-contract.test.mjs) · [辅助文案](prompts/auxiliary.md) |
| 研究看板、实时跟踪与快照归档 | [看板入口](../packages/hana-math/project/workspace-dashboard.mjs) · [快照归档](../packages/hana-math/workspace-snapshot-archive.mjs) · [快照测试](../tests/dashboard-snapshot.test.mjs) |
| 论文角色、基稿、盲审、引文与交付 | [Paper Studio 工作流](design/paper-studio-2.0-methodology.md) · [论文文案](prompts/paper.md) |
| Director、灵感与野望、选题交接和档案恢复 | [研究视野](architecture/horizons.md) · [外部助手 Skill](prompts/skills-app.md) |

## 修改行为或文案

- **协作与读写**：查[人员和委托](design/private-worker-pool.md)、[授权与投递时序](design/context-delivery.md)、[研究工具](design/research-tools.md)。对照[现行边界](roadmap.md#现行边界)和实际入口，设计示例不授予权限。
- **角色与工具**：先区分[模型判断与工程约束](development.md#限制的设计与验收)。从[提示词仓库](prompts/README.md)按[收件人](prompts/inventory.md)或[工具名](prompts/catalog.md)找源稿，遵守[角色契约](design/role-writing-contract.md)和[工具契约](design/tool-writing-contract.md)。按[逐角色交接](prompts/checks.md#逐角色交接检查)核对实际收到的内容。
- **验证与维护**：按[测试取舍](development.md#重构与测试取舍)选择回归。只改说明时运行[文档检查](development.md#只改文档)；涉及生成源稿时另做[装配复查](prompts/checks.md#从工作树复查)。
