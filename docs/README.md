# 文档索引

仓库只保留当前有效的核心活文档；全部活文档均受 `node scripts/check-docs.mjs` 校验，已收口历史文档统一归档于 `docs/archive/`。

| 主题 | 文档 | 说明 |
| --- | --- | --- |
| **当前施工清单** | [原生化（去 Danus）· 契约精简与零工具报错施工清单](native-v2-refactor-checklist.md) | **当前唯一主线**：Phase 0–4 逐子步待办、精确文件落点与验证门禁 |
| **当前架构方案** | [原生化（彻底去 Danus）· 契约 10× 精简 · 零工具报错方案](design/native-contracts-and-zero-error-tools.md) | 彻底去 Danus、四层正交注入 10× 压缩、按角色拆工具与统一归一化零报错层 |
| 路线图 | [路线图](roadmap.md) | 当前基线（`v1.0.10`）、近期主线与已落地阶段总览 |
| 开发与验证 | [开发说明](development.md) | 本地依赖、测试命令、离线 IPC 归档、打包核验与核心代码入口 |
| `plan` 退场（已落地） | [`plan` 退场与 `subgoal` 统一重构方案](design/plan-retirement-and-subgoal-unification.md) | Clean-Slate 移除 `plan` 频道与冗余 Skill、三层强校验 `links.subgoal` |
| `subgoal` 动态演进（已落地） | [Subgoal 动态演进与闭环治理设计方案](design/subgoal-dynamic-evolution.md) | 里程碑粒度规范、Beat 实时态势诊断、可逆 `abandon` 换路与 Worker 只读视野 |
| 事件唤醒与交卷（已落地） | [事件驱动唤醒与 Worker 主动交卷停机设计方案](design/event-driven-worker-handoff.md) | Worker 主动交卷秒停、反幻觉护栏、Main 三级事件唤醒与忙碌缓冲队列 |
| 记忆与 `subgoal`（已落地） | [上下文管理与图式记忆读取](design/context-and-memory-management.md) | 全局记忆分层、两阶段读取、`subgoal` 宿主与扁平 DAG 导航 |
| 子项目下钻（已落地） | [`subgoal` 下钻子项目与 Fact 合并](design/subgoal-drilldown-subprojects.md) | Main 自主下钻、机械校验封装合并与生命周期联动 |
| Paper Studio（已落地） | [Paper Studio 2.0 工作流设计](design/paper-studio-2.0-methodology.md) | 5 角色 × 6 阶段起草、盲审、非阻塞 Reader 体检与受指导重构 |
| 用户与功能说明 | [Hana Math 使用说明](../packages/hana-math/README.md) | 研究、看板、报告与论文工具使用方式 |
| Python Core | [引擎说明](../engine/README.md) / [引擎合同](../engine/CONTRACTS.md) | Python Core 架构、隔离运行与接口契约 |
