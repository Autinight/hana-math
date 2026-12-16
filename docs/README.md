# 文档索引

仓库只保留当前有效的核心活文档；全部活文档均受 `node scripts/check-docs.mjs` 校验，已收口历史文档统一归档于 `docs/archive/`。

| 主题 | 文档 | 说明 |
| --- | --- | --- |
| **核心架构重构** | [返工清单](design/core-architecture-rework.md) · [工程计划](design/core-architecture-refactor.md) · [Phase 3–5 归属、策略与验收](design/core-architecture-phase3-4-review.md) | Phase 0–5 与返工清单 5 项待办均已完成，收口论文交付、工具契约与剪枝反馈 |
| CLI 全角色接入（评审修订稿，P0 待验） | [Codex CLI 与 AGY ACP 全角色接入计划](design/cli-role-backends.md) | 分别验证 CLI 隔离、模型注册、工具往返、故障恢复和独立核验，对照独立供应商包与内置方案 |
| 过度防御性设计重构 | [审查任务书](design/defensive-design-refactor.md) · [逐项验收记录](design/defensive-design-results.md) | 14 项处理结论、基线对照、性能代价及回退边界 |
| 双主体平权与 Main 交接（待评审） | [更新方案](design/dual-principal-and-main-handoff.md) | Austin 与 Director 管理权限对等，Project 统一管理当前 Main；以 4010 恢复故障为首个验收场景。 |
| **项目换代与成果派生（已落地）** | [Project Succession & Derivation 设计方案](design/project-succession-and-derivation.md) · [施工清单](project-succession-and-derivation-checklist.md) | **v1.1 Frozen Phase 1–4 全部签字冻结**（`f79e50c` / `533c217` / `46d5cc5` / `93d7832`）：坚持「一项目一 Goal」，完整 DAG 只读基座、单提交点原子换代、`superseded` 只读边界、双向基座纠错告警、`fork_project_from_proof` 窄面工具与清爽看板代际收纳 |
| **Agent 接口工程重构（已落地）** | [Agent 接口工程重构设计方案](design/agent-interface-refactor.md) | **v1.1 Frozen Wave 1–3 全部收口**：统一数据兼容、合并预检同源、崩溃级写幂等、五分类可恢复错误、ActionRegistry、3 个窄面高层工具、4 套官方 Skill 与脱敏工具质量可观测 |
| **证明管理与精炼（已落地）** | [Proof Management & Refinement 设计方案](design/proof-refinement.md) | **v2.2 Frozen Phase 1–4 全部签字放行**：`Proof Artifact`、闭包精炼、安全替代合并与 Paper 固定绑定 |
| 研究视野 | [Research Horizons 设计书 V1.0](design/research-horizons.md) · [验收表](research-horizons-checklist.md) | 灵感、野望、项目提名与选题交接；[当前实现与验证范围](development.md#研究视野) |
| 路线图 | [路线图](roadmap.md) | 当前开发基线（`v1.0.49` · 核心架构重构与返工收口）与已落地阶段总览 |
| 开发与验证 | [开发说明](development.md) | 本地依赖、测试命令、离线 IPC 归档、打包核验与核心代码入口 |
| 原生化与零报错（已落地） | [原生化、契约精简与零工具报错方案](design/native-contracts-and-zero-error-tools.md) | 彻底去 Danus、契约 10× 精简、按角色拆工具与统一归一化零报错层 |
| `plan` 退场（已落地） | [`plan` 退场与 `subgoal` 统一重构方案](design/plan-retirement-and-subgoal-unification.md) | Clean-Slate 移除 `plan` 频道与冗余 Skill、三层强校验 `links.subgoal` |
| `subgoal` 动态演进（已落地） | [Subgoal 动态演进与闭环治理设计方案](design/subgoal-dynamic-evolution.md) | 里程碑粒度规范、Beat 实时态势诊断、可逆 `abandon` 换路与 Worker 只读视野 |
| 事件唤醒与交卷（已落地） | [事件驱动唤醒与 Worker 主动交卷停机设计方案](design/event-driven-worker-handoff.md) | Worker 主动交卷秒停、反幻觉护栏、Main 三级事件唤醒与忙碌缓冲队列 |
| 记忆与 `subgoal`（已落地） | [上下文管理与图式记忆读取](design/context-and-memory-management.md) | 全局记忆分层、两阶段读取、`subgoal` 宿主与扁平 DAG 导航 |
| 子项目下钻（已落地） | [`subgoal` 下钻子项目与 Fact 合并](design/subgoal-drilldown-subprojects.md) | Main 自主下钻、机械校验封装合并与生命周期联动 |
| Paper Studio（已落地） | [Paper Studio 2.0 工作流设计](design/paper-studio-2.0-methodology.md) | 5 角色 × 6 阶段起草、盲审、非阻塞 Reader 体检与受指导重构 |
| 用户与功能说明 | [Hana Math 使用说明](../packages/hana-math/README.md) | 研究、看板、报告与论文工具使用方式 |
| Python Core | [引擎说明](../engine/README.md) / [引擎合同](../engine/CONTRACTS.md) | Python Core 架构、隔离运行与接口契约 |
