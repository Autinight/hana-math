# Hana Math 开发交接

**当前工作树：2.0.17。** 普通持久研究以 Objective 为单位。`4e6f546`（1.1.7）是重构前的文档基线，带有基线标记的架构页用于定位旧入口；当前行为以实现、[验收记录](checklist.md)和实际宿主收件为准。

**[本轮 16 项工作与验证边界](next.md)**：实现状态、原文和后续决定。当前入口及收件人见[工具目录](prompts/catalog.md)。

## 第一次接手

1. 读[研究协作设计书](design/objective-tools.md)。该稿是普通主线的行为契约，含候选标记的英文均已认可。
2. 读[实施路线](roadmap.md)和[协作实现](architecture/objective.md)。核对新旧边界、状态归属和验收依赖。
3. 按[开发与验证](development.md)准备环境，用[交付验收](checklist.md)收尾。实际工作树优先于基线说明。不要从历史设计反推新需求。

## 按任务查资料

| 我要处理 | 先看 | 需要对照当前实现时 |
|---|---|---|
| 人员、点数、Leader 职务 | [人员与委派](design/private-worker-pool.md) | [项目、授权与恢复](architecture/projects.md) |
| 连续研究、待机、投递、核验等待 | [运行与交接](design/context-delivery.md) | [研究运行时](architecture/research.md) · [共享运行时](architecture/runtime.md) |
| Fact、Proof、换证、结题 | [数学成果接口](design/research-tools.md) | [证明版本与精炼](architecture/proofs.md) · [Core 合同](../engine/CONTRACTS.md) |
| 论文写作、审稿与编译 | [论文工作流](design/paper-studio-2.0-methodology.md) | [论文来源读取](../packages/hana-math/paper-studio/paper-source-reader.mjs) |
| 研究视野、Director 与外部来信 | [档案和身份](architecture/horizons.md) | [对话服务](../packages/hana-math/horizons/dialogue.mjs) |
| 看板与快照 | [实施路线](roadmap.md#界面和外部入口) | [看板服务](../packages/hana-math/project/workspace-dashboard.mjs) · [预览解码](../packages/hana-math/ui/dashboard/snapshot.mjs) |
| 模型看到的文字与工具 | [角色](design/role-writing-contract.md) · [工具](design/tool-writing-contract.md) | [正式提示词库](prompts/README.md) · [装配复查](prompts/checks.md) |
| 测试与已有故障 | [合成场景](design/worker-validation.md) · [待查问题](confirmed-fixes.md) | [隔离宿主](checklist.md#隔离验证) |

## 资料边界

- `design/objective-tools.md` 描述使用体验；工程页解释交付依赖。工程建议不改写已定数学语义。
- `architecture/`、[使用说明](../packages/hana-math/README.md)、[引擎说明](../engine/README.md) 与 `prompts/` 描述已接入版本。以代码和真实收件验证为准；新流程落地时同步更新。
- [仓库规范](../AGENTS.md) · [App 开发 Skill](../.agents/skills/hana-app-dev/SKILL.md) · [历史资料](roadmap.md#查阅历史资料)。归档只用于溯源，接手不依赖本机档案或旧会话。
