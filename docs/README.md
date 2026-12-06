# 文档索引

仓库只保留当前有效的核心文档；所有活文档均受 Git 跟踪并由 `node scripts/check-docs.mjs` 校验。

| 主题 | 文档 | 说明 |
| --- | --- | --- |
| 开发与验证 | [开发说明](development.md) | 本地依赖、测试命令、打包核验与代码入口 |
| 当前路线图 | [路线图](roadmap.md) | 当前开发重心（上下文管理 → `subgoal` → 下钻子项目）与阶段状态 |
| 实施清单 | [三期架构实施清单](implementation-checklist.md) | Phase 1–3 逐子步开发、研究看板同步与验收勾选追踪 |
| 架构设计（Phase 1–2） | [上下文管理与图式记忆读取](design/context-and-memory-management.md) | 全局记忆分层、两阶段读取、`subgoal` 宿主与扁平 DAG 导航 |
| 架构设计（Phase 3） | [`subgoal` 下钻子项目与 Fact 合并](design/subgoal-drilldown-subprojects.md) | Main 自主下钻、机械校验封装合并与生命周期联动 |
| 用户与功能说明 | [Hana Math 使用说明](../packages/hana-math/README.md) | 研究、看板、报告与论文工具使用方式 |
| Python Core | [引擎说明](../engine/README.md) / [引擎合同](../engine/CONTRACTS.md) | Python Core 架构、隔离运行与接口契约 |
