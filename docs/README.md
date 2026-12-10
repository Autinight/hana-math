# 文档索引

仓库只保留当前有效的核心文档；所有活文档均受 Git 跟踪并由 `node scripts/check-docs.mjs` 校验。

| 主题 | 文档 | 说明 |
| --- | --- | --- |
| 开发与验证 | [开发说明](development.md) | 本地依赖、测试命令、打包核验与代码入口 |
| 当前路线图 | [路线图](roadmap.md) | 当前开发重心（Paper Studio 2.0 5 角色 × 6 阶段工作流）与 `v0.43.1` 基线 |
| 施工清单（2.0 当前） | [Paper Studio 2.0 施工清单](paper-studio-2.0-checklist.md) | Paper Studio 2.0 Phase 1–4 逐子步待办、门禁与验收勾选追踪 |
| 工作流设计（2.0 当前） | [Paper Studio 2.0 工作流设计](design/paper-studio-2.0-methodology.md) | 5 角色边界、6 阶段起草与终审流转、Reader 体检与用户拍板重构及实施清单 |
| 施工清单（1.0 已收口） | [Paper Studio 1.0 施工清单](paper-studio-checklist.md) | Paper Studio 1.0 Phase 1–3 已完成历史建设与实测收口记录 |
| 架构基线（1.0） | [Paper Studio 架构设计](design/paper-studio.md) | Paper Studio 1.0 工作区存储、多文件编译、看板视图与初始架构基线 |
| 架构设计（已落地） | [上下文管理与图式记忆读取](design/context-and-memory-management.md) | 全局记忆分层、两阶段读取、`subgoal` 宿主与扁平 DAG 导航 |
| 架构设计（已落地） | [`subgoal` 下钻子项目与 Fact 合并](design/subgoal-drilldown-subprojects.md) | Main 自主下钻、机械校验封装合并与生命周期联动 |
| 用户与功能说明 | [Hana Math 使用说明](../packages/hana-math/README.md) | 研究、看板、报告与论文工具使用方式 |
| Python Core | [引擎说明](../engine/README.md) / [引擎合同](../engine/CONTRACTS.md) | Python Core 架构、隔离运行与接口契约 |
