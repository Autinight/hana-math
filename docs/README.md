# Hana Math 开发文档

Hana Math 让研究员自行选择数学路线，由引擎核对人员授权、委托版本、独立核验和实际交付。应用操作见[使用说明](../packages/hana-math/README.md)。查本地实现与宿主实测的区别，先看[路线图](roadmap.md)和[验收记录](checklist.md#验收记录)。

## 设计和验证计划

先读[仓库规范](../AGENTS.md)和[开发说明](development.md)。[已确认问题与修复记录](confirmed-fixes.md)列出复现条件、修复提交和验证结果。[施工清单](checklist.md#给执行者)按任务号保留验收证据。[提示词仓库](prompts/README.md)维护角色、消息、技能、声明与回执。按[测试取舍](development.md#重构与测试取舍)选择回归。

| 次序 | 要交付的行为 | 实施依据与取稿入口 |
|---|---|---|
| 1　[基线 A](checklist.md#a-开工基线) 与 [边界 X](checklist.md#x-已定规则与实施边界) | 记录检出、环境、已有失败和角色权限。先区分已定、待定、后置、撤回及另需授权的事项 | [环境与验证](development.md#首次准备开发环境) · [App 开发 Skill](../.agents/skills/hana-app-dev/SKILL.md) · [收件人与代码入口](prompts/inventory.md) |
| 2　[优先修复 B](checklist.md#b-优先修复) | 分别验收数学原文完整、限时交卷后跳过余轮并只总结一次、独立论文记录归属、未完成标记阻止交付 | [四项完成条件](roadmap.md#研究与论文交付的优先修复) · [跨模块对照](design/worker-validation.md#正式数学文本的跨模块验收) |
| 并行　[宿主 H](checklist.md#h-宿主与隔离验收) | 首版只做 App 逻辑私有池。先验 H01–H02，再按真实 App 任务验 H03–H06，不等原生接口或模拟展示 | [原生子代理边界](design/context-delivery.md#原生子代理边界) |
| 3　[人员 C](checklist.md#c-私有研究员和项目授权) → [派工 D](checklist.md#d-派工改题额度和停止) | 只允许 Austin 和经核实的 Director 扩名单。子项目只继承显式授权子集；父子共用点数，精炼同时受原并发限制 | [协作方案](design/private-worker-pool.md) · [工程约束](design/context-delivery.md) · [人员与迁移](prompts/roster.md) |
| 4　[开工 E](checklist.md#e-首条消息与数学核验) → [事件 F](checklist.md#f-事件投递与定期审查) | 首次即得委托，按需检索，独立核验。退稿即使未分类也须交付具体问题。进展与定期审查分开 | [角色卡](prompts/roles.md) · [Main](prompts/main.md) · [研究消息](prompts/research.md) · [逐角色交接](prompts/checks.md#逐角色交接检查) |
| 可并行　[工具 G](checklist.md#g-研究工具与完整读回) | 长证明首调给第一页。全图、闭包默认 `structure`，可直接 `full`。核对同版读回与纠错 | [研究工具](design/research-tools.md) · [三处小修](design/research-tools.md#三处小修) |
| 全程　[逐工具 T](checklist.md#t-全工具逐项核对表) | 逐动作核对权限、参数、回执和失败后的状态。T58 登记新增与迁移，T59 核实角色实际收到的接口 | [逐工具文案](prompts/catalog.md) · [取稿规则](prompts/README.md#工具表怎么用) · [错误补救](prompts/recovery.md) |
| 5　[联调与交付 J](checklist.md#j-联调与交付) | 跑完整合成项目、验隔离与迁移回退、按任务号交证据。区分本地实现、实际送达与生效 | [验收场景](design/worker-validation.md#实施前的验收清单) · [装配复查](prompts/checks.md#从工作树复查) · [验证命令](checklist.md#验证命令) |

[已定规则](checklist.md#x-已定规则与实施边界)区分已接入能力、可选实验和撤回事项。需要真实宿主授予会话与任务权限的结果单列 H。模型调用、安装、部署和发布按当次授权执行。

## 当前实现

| 要查的路径 | 入口 |
|---|---|
| 工具注册、角色权限、写入超时或 Core 通信 | [共享运行时](architecture/runtime.md) · [Python 接口合同](../engine/CONTRACTS.md) |
| 私有研究员、授权与停接 | [设置界面](../packages/hana-math/ui/assets/researchers.mjs) · [项目授权](../packages/hana-math/project/roster.mjs) · [私有实例](../packages/hana-math/researcher-host.mjs) |
| 项目启动、恢复、暂停、换 Main 或派生新项目 | [项目与 Goal](architecture/projects.md) |
| Worker 接题、核验、交卷和 Beat，记忆、子目标与下钻 | [研究运行时](architecture/research.md) |
| 事实剪枝与撤销、证明版本、精炼审核与发布 | [证明版本与精炼](architecture/proofs.md) · [分支文案](prompts/refinement.md) |
| 进展报告、报告归档与恢复 | [报告服务](../packages/hana-math/project-report-service.mjs) · [归档与恢复测试](../tests/human-summary.test.mjs) · [读回契约](../tests/report-readout-contract.test.mjs) · [辅助文案](prompts/auxiliary.md) |
| 研究看板、实时跟踪与快照归档 | [看板入口](../packages/hana-math/project/workspace-dashboard.mjs) · [快照归档](../packages/hana-math/workspace-snapshot-archive.mjs) · [快照测试](../tests/dashboard-snapshot.test.mjs) |
| 论文角色、基稿、盲审、引文与交付 | [Paper Studio 工作流](design/paper-studio-2.0-methodology.md) · [论文文案](prompts/paper.md) |
| Director、灵感与野望、选题交接和档案恢复 | [研究视野](architecture/horizons.md) · [外部助手 Skill](prompts/skills-app.md) |

## 维护方式

[路线图](roadmap.md)定范围，`design/` 定目标行为，`prompts/` 管文案，`architecture/` 记当前源码的运行路径。新增文案遵守[角色契约](design/role-writing-contract.md)和[工具契约](design/tool-writing-contract.md)。样例不授权、不冻结接口；有冲突先核对[原决定](checklist.md#原讨论编号反查)与 X。确认运行结果后再更新现状，保留验收依据。
[历史材料](roadmap.md#查阅历史资料) · [文档检查](development.md#只改文档) · [仓库首页](../README.md)
