# 路线图

当前优先：[核心架构重构工程计划](design/core-architecture-refactor.md)（Phase 0–5 已全部完成，见[Phase 3–5 归属、策略与验收](design/core-architecture-phase3-4-review.md)）。Phase 0–2 完成撤销优先级修复与三大服务职责拆分；Phase 3–4 完成状态归属清点、工具矩阵与策略定稿；Phase 5（Wave 5A–5D）已落地 A2b 幂等发布恢复、A1 剪枝/撤销策略与残余补漏、A2a 严格快照绑定、A3–A6 稳定性与工具/论文修复及 A7–A8 实测优化。相关草案：[双主体平权与 Main 交接](design/dual-principal-and-main-handoff.md)。

当前开发基线：`hana-math v1.0.47`。完成核心架构重构 Phase 0–5：`project-service.mjs`、`research-service.mjs` 与 `proof-refinement-service.mjs` 拆分为职责模块，正式撤销优先级全路径收口，精炼发布中断支持幂等补齐且严格绑定审核快照，支持纯剪枝历史切版与直接撤销剪枝事实，统一普通 Worker 迟到失败回执、已对齐换任恢复、一次性研究工具收敛与论文 `polish-plan.json` 读取，并完成 `FactGraph.descendants` 与研究视野提醒快照优化。v1.0.46 的换任审查中断恢复详见[恢复与换任](../packages/hana-math/README.md)。

v1.0.44–1.0.45：精炼按任务限制 Worker 并发，启动回执迟到时仍执行停止。普通精炼用原幂等键重试时复用已创建的分支，宿主确认接收启动消息后才报告 Refiner 已启动。定稿取消时保留原目标。引文扫描区分 TeX 字面量和注释。明确的文末致谢及纯文字折行可复用审计；含义未确定的正文变化由 Citation 局部复核。详见[复审记录](design/defensive-design-results.md)。

v1.0.43：短证明和公式可直接送审，长事实支持同版分段回读，核验报告区分错误、缺证与未决。论文按交付材料核查引文。主线运行时可准备精炼计划；Worker 可暂停接单，子项目累计上限改为提醒。历史恢复与大图读取的实测结果见[逐项验收记录](design/defensive-design-results.md)。

v1.0.42：内置研究角色使用英文开展内部工作，Worker 用英文撰写命题和证明。钻研攻坚模式下，Main 按当前目标主动剪掉相对低价值的事实，可单条或成组归档。

v1.0.41：Main 优先向研究视野提名可能比原目标更重要的发现，也可随手记录可复用的成果和有前景的问题。

v1.0.39–1.0.40：选定 Director 后可直接跨项目查证并联系 Main。项目分工留在 Hana，建项和启动在原生对话中分别执行。修复了宿主权限环境下的写入、精炼重试和看板授权问题。

v1.0.38：Main 支持默认模式和钻研攻坚。创建者可在[项目中途切换研究模式](../packages/hana-math/README.md#切换研究模式)。30 分钟调度与 4 小时审计分别按当前策略执行。剪枝预览从单个或成组末端回溯，识别只读基座和共享前件，受阻时提供下游末端供复评。

v1.0.37：研究视野成为第三个一级页面，可独立保存灵感和野望，查证项目依据，整理候选问题。`fact_submit` 失败时，活动摘要不再回显原陈述。

v1.0.36：精炼后的结论与原目标表述不同时，系统自动派独立 Verifier 核验新结论能否完整推出原目标。核验通过后，Refiner 自动提交审核并报告结果，无需用户确认，不自动合并或切换规范版。

v1.0.35：项目已完成、只有一个结项 Fact 且尚无证明版本时，`start_refinement` 可直接提取第一份精炼基线，不设置规范版。提取单根 `goal_proof` 可传 `targetStatement: null`，由系统读取已验证的结论原文。覆盖校验与合并审批不变。

v1.0.34：Main 主动停止 Worker 后，若候选尚未进入事实写入且清理已确认，系统将该候选标为中断并自动结清。重启后按需只读核对旧记录。写入结果不明或清理未确认时仍阻止结清。`doctor` 不再对整个诊断快照套用单条记录大小限制。外部助手可按停止代次和运行 ID 定向排查。

v1.0.33：事实图的详情栏独立滚动，长证明不再撑高图谱。Main 按关键数学目标组织 Subgoal，不再建议每个子目标产出固定数量的 Fact。Beat 提醒 Main 集中攻坚最有希望的路线，放弃走不通的子目标以折叠关联记忆，并在剪枝前预览受影响的事实。

v1.0.32 起，暂停 Goal 后，已在运行的 Worker 继续工作，结束且核验、写入和资源清理均已确认时自动结清。重启恢复时按需只读核对旧记录，证据不足时仍阻止恢复。Main 不再提供 `recheck` 和 `reconcile_runs`，异常修复保留在 `math_project`。

沿用 v1.0.31 的研究看板布局、Hana 主题与独立论文工作室，以及 v1.0.30 对 Main 七项事实图工具运行时注册的修复。换代提交后，旧代际仍可查询事实图、预览剪枝和正式纠错，但不能执行剪枝或恢复已剪枝的事实。

已落地能力（**第 10 角色精炼主编 `refiner` + `Main` 自主图运算与剪枝闭环（`fact_frontier`/`fact_closure`/`fact_diff`/`fact_prune_preview`/`fact_prune`/`fact_pruned_search`/`fact_unprune`）+ Paper Studio `authorize_proposal` 自动召唤 `refiner` + 研究看板 100% 纯只读与 `correct/wrong/pruned` 概览统计 + 全量 Agent 编排**，修复事实图 `[hidden]` 抽屉样式泄漏，补齐 `manage_proof_artifact` 与 `decide_refinement_review` 创建者专属工具；**Project Succession & Derivation v1.1 Frozen 全部收官**：Phase 1 `f79e50c`、Phase 2 `533c217`、Phase 3 `46d5cc5`、Phase 4 `93d7832` 全部独立终验冻结；Agent 接口工程重构 v1.1 Wave 1 `0ef64e7`、Wave 2 `f720878`、Wave 3A `9ff31a8` 全部收口冻结；Proof Management & Refinement v2.2 Frozen Phase 1–4、原生化零上游绑定、全角色契约精简、零报错工具归一化与 GPT 严格 Schema 兼容、`math_project_main` 最小权限隔离、`math_worker_handoff` 主动交卷秒停 + Main 三级事件唤醒、`configure_workers` 在线扩槽与自定义 `workerLabels`、Explorer 30 分钟默认超时与全视野只读参谋、10 角色 HanaAgent 专属头像、`subgoal` 动态演进与隔离下钻、Paper Studio 2.0 均已落地）。

## 已落地里程碑

| 阶段 | 状态 | 核心交付 | 详细文档 |
| --- | --- | --- | --- |
| **研究视野（Research Horizons）** | **P0 / P1 已实现** | 独立档案、提名和更正、逐条查证、选题交接、调查、导出和备份。原生助手协作和跨页阅读等六项留待实际使用验收，不阻塞开发交付 | [设计书 V1.0](design/research-horizons.md) · [验收表](research-horizons-checklist.md) |
| **Project Succession & Derivation（v1.1 Frozen）** | **已完成（Phase 1–4 全部签字冻结：`f79e50c` / `533c217` / `46d5cc5` / `93d7832`）** | 坚持「一项目一 Goal」与「复杂编排归 Agent、看板清爽观测」：Phase 1（`f79e50c`）完成项目分类/谱系只读兼容层与 Python Core 完整 DAG 只读基座挂载；Phase 2（`533c217`）完成单文件权威谱系指针、崩溃自愈对账、统一 `Proof Artifact -> New Project` 派生通道与 0 新 Fact 原子回退；Phase 3（`46d5cc5`）完成 `superseded` 旧代际精确只读权限矩阵、App 运行时基座三操作准入与双向基座纠错告警；Phase 4（`93d7832`）完成 `fork_project_from_proof` 窄面递归 Strict 工具、官方 Skill 契约、未启动 Goal 现役项目即时导航、同项目告警动态同步、完整 16 位只读 Fact ID 与清爽零表单看板代际收纳 | [设计方案](design/project-succession-and-derivation.md) · [施工清单](project-succession-and-derivation-checklist.md) |
| **Agent 接口工程重构（v1.1 Frozen）** | **已完成（Wave 1–3 全部收口）** | Wave 1（P0 `0ef64e7` 冻结）完成统一历史兼容、合并预检同源、崩溃级写幂等、五分类可恢复错误与 `ActionRegistry`；Wave 2（P1 `f720878` 冻结，`v1.0.26` 已打包验证）完成 3 个窄面高层工具、短 ID/HMAC 范围绑定分页/紧凑摘要与 4 套官方专属 Skill；Wave 3A（P2 `9ff31a8` 收口）完成 8 字段白名单脱敏工具调用质量指标、单批超限即时轮转、有效事件重启回放与双只读诊断接口 | [设计方案](design/agent-interface-refactor.md) |
| **Proof Management & Refinement（v2.2 Frozen）** | **已完成（`v1.0.19–v1.0.25`）** | Phase 1–4 全部独立验收放行：`Proof Artifact` 不可变闭包与三属性解耦、双形态导出、基于闭包的精炼分支与 Core 硬作用域隔离、联合图防环/Proof Diff/原子切版/审核快照强绑定、Paper Studio 固定 Artifact 绑定与精炼提案闭环、跨版本撤销广播、离线 `Discovery Review`、Paper 9 工具递归 Strict Schema 及历史 `goal_proof` 兼容修复 | [设计方案](design/proof-refinement.md) |
| **看板重塑 · 9 角色头像 · Explorer 长程** | **已完成（`v1.0.15–v1.0.18`）** | 市场卡片元数据与实机预览图；事实图 Subgoal 升级为无字迷你方钻 + 中等透明度弧形虚线与聚光灯；9 位研究/论文角色统一接入 HanaAgent 风格头像（面板 + `roles/*/avatar.png` 角色卡）；Explorer 默认单轮超时延至 30 分钟 | [开发说明](development.md) |
| **事件驱动协同 · 权限隔离 · 动态 Worker 槽位** | **已完成（`v1.0.11–v1.0.14`）** | 宿主边界零消耗工具 UI 摘要；`math_worker_handoff` 主动交卷防幻觉秒停 + Main 三级事件唤醒与忙碌缓冲；`math_project_main` 8 动作最小权限隔离与 GPT 严格 Schema 全面兼容；9 角色全历史 SHA 自动同步；创建者专属 `configure_workers` 在线扩槽（1–7）与自定义 `workerLabels` 全链路透传 | [事件唤醒与交卷设计](design/event-driven-worker-handoff.md) |
| **Subgoal 动态演进闭环** | **已完成（`v1.0.10`）** | 里程碑级粒度规范、Beat 实时 Subgoal 态势诊断、可逆 `abandon` 换路自动折叠记忆与 Worker 只读 `math_subgoal_read` | [Subgoal 动态演进设计](design/subgoal-dynamic-evolution.md) |
| **原生化（去 Danus）· 契约精简 · 零工具报错** | **已完成（`v1.0.0`）** | 内化 Python Core 移除原 Danus 源码命名空间；删除 `references/danus` 与 5 个上游锁链；新增 `tool-normalizer.mjs` 与自愈错误层；隔离 Explorer `math_subgoal_read` 与 `math_reference_read` label 反查；全角色原生契约/Skills/动态注入大幅精简与 CI 预算卫生门禁 | [架构方案](design/native-contracts-and-zero-error-tools.md) |
| **全角色零消耗命名 & Explorer 只读参谋** | 已完成（`main`） | 全角色 0 Token 自动命名；Explorer 开放 10 个只读项目/文献工具、支持可选 `subgoalId` 与写操作硬拒绝 | [开发说明](development.md) |
| **`plan` 移除与 `subgoal` 统一** | 已完成（`v0.44.19`） | 全栈移除 `plan` 频道与冗余 Skill；三层锁死 `links.subgoal` 仅接受 `sg-*`/`null`；统一 Main + Worker 单一规划闭环 | [重构方案](design/plan-retirement-and-subgoal-unification.md) |
| **Phase 1–3：记忆、`subgoal` 与子项目下钻** | 已完成 | 全局记忆分层与两阶段读取、扁平 `subgoal` DAG 与结项自动折叠、`fact_graph_map`/`graph_neighbors` 导航、`subgoal` 隔离下钻与确定性封装合并 | [上下文管理设计](design/context-and-memory-management.md) · [`subgoal` 下钻设计](design/subgoal-drilldown-subprojects.md) |
| **Paper Studio 2.0** | 已落地（待自然实机对比） | 5 角色 × 6 阶段高质量证明写作、Matlas 文献路由与选材动机账本、原地纯陈述骨架先行、交付附带非阻塞 Reader 体检单与分级回检 | [2.0 工作流设计](design/paper-studio-2.0-methodology.md) |
| **IPC 与磁盘热路径性能优化** | 已完成（`v0.44.18`） | `ipcUsage` 并行化与增量 O(1) 缓存、临时 staging 去冗余 `fsync`、`os.scandir` 目录扫描与项目加载并行化 | [开发说明](development.md) |

*(已完成的历史施工清单统一归档在 `docs/archive/`：`implementation-checklist-phase1-3.md`、`paper-studio-1.0-checklist.md`、`paper-studio-2.0-checklist.md`、`plan-subgoal-unification-checklist.md`、`native-v2-refactor-checklist.md`、`proof-refinement-checklist.md`、`agent-interface-refactor-checklist.md`。)*

## 剩余实机观察项（随自然使用验收，不阻断主线）

- **Paper Studio 2.0 真实长稿对比**：在自然完成的研究项目上跑通 2.0 端到端起草与受指导重构，实测对比引文、符号密度与 Reader 体检效果。
- **Windows x64 实机运行**：离线打包链路已就绪，待 Windows 真机安装与运行验证。
- **桌面 HTML Preview**：进展报告双附件与 PDF 打印已实机验证，桌面直接预览 HTML 待观察。
