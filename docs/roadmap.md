# 路线图

当前基线：`hana-math v1.0.18`（思想受 Danus 启发，代码与架构已完全独立演进：原生化零上游绑定、全角色契约精简、零报错工具归一化与 GPT 严格 Schema 兼容、`math_project_main` 最小权限隔离、`math_worker_handoff` 主动交卷秒停 + Main 三级事件唤醒、`configure_workers` 在线扩槽与自定义 `workerLabels`、Explorer 30 分钟默认超时与全视野只读参谋、无字迷你方钻 Subgoal 事实图、9 角色 HanaAgent 专属头像（面板 + 角色卡）、`subgoal` 动态演进与隔离下钻、Paper Studio 2.0 与 Core 热路径全栈提速均已落地）。

## 下一主线（规划与待施工）

| 方向 | 状态 | 核心范围 | 详细文档 |
| --- | --- | --- | --- |
| **Proof Management & Refinement（证明管理与精炼）** | **设计定稿（v2.2 Frozen），Phase 1 已验收，待启动 Phase 2** | 以第一等对象 `Proof Artifact`（版本化证明闭包 $\operatorname{Cl}_V(R_V)$）与 `verified / isCanonical / coversOriginalGoal` 三属性解耦为核心，分 4 阶段落地确定性提取、不可变快照 + 动态有效性双轨、基于闭包的精炼分支与自然精简、双形态导出及 Paper Studio 固定版本绑定 | [设计方案](design/proof-refinement.md) · [施工清单](proof-refinement-checklist.md) |
| **数学生涯系统（含全局发现沉淀）** | **滞后规划** | 跨项目长期研究脉络、独立发现沉淀与候选新课题孵化；与证明精炼系统保持松耦合 `Discovery Review` 预留接口 | 待通盘设计 |

## 已落地里程碑

| 阶段 | 状态 | 核心交付 | 详细文档 |
| --- | --- | --- | --- |
| **看板重塑 · 9 角色头像 · Explorer 长程** | **已完成（`v1.0.15–v1.0.18`）** | 市场卡片元数据与实机预览图；事实图 Subgoal 升级为无字迷你方钻 + 中等透明度弧形虚线与聚光灯；9 位研究/论文角色统一接入 HanaAgent 风格头像（面板 + `roles/*/avatar.png` 角色卡）；Explorer 默认单轮超时延至 30 分钟 | [开发说明](development.md) |
| **事件驱动协同 · 权限隔离 · 动态 Worker 槽位** | **已完成（`v1.0.11–v1.0.14`）** | 宿主边界零消耗工具 UI 摘要；`math_worker_handoff` 主动交卷防幻觉秒停 + Main 三级事件唤醒与忙碌缓冲；`math_project_main` 8 动作最小权限隔离与 GPT 严格 Schema 全面兼容；9 角色全历史 SHA 自动同步；创建者专属 `configure_workers` 在线扩槽（1–7）与自定义 `workerLabels` 全链路透传 | [事件唤醒与交卷设计](design/event-driven-worker-handoff.md) |
| **Subgoal 动态演进闭环** | **已完成（`v1.0.10`）** | 里程碑级粒度规范、Beat 实时 Subgoal 态势诊断、可逆 `abandon` 换路自动折叠记忆与 Worker 只读 `math_subgoal_read` | [Subgoal 动态演进设计](design/subgoal-dynamic-evolution.md) |
| **原生化（去 Danus）· 契约精简 · 零工具报错** | **已完成（`v1.0.0`）** | 内化 Python Core 移除原 Danus 源码命名空间；删除 `references/danus` 与 5 个上游锁链；新增 `tool-normalizer.mjs` 与自愈错误层；隔离 Explorer `math_subgoal_read` 与 `math_reference_read` label 反查；全角色原生契约/Skills/动态注入大幅精简与 CI 预算卫生门禁 | [架构方案](design/native-contracts-and-zero-error-tools.md) · [施工清单](native-v2-refactor-checklist.md) |
| **全角色零消耗命名 & Explorer 只读参谋** | 已完成（`main`） | 全角色 0 Token 自动命名；Explorer 开放 10 个只读项目/文献工具、支持可选 `subgoalId` 与写操作硬拒绝 | [开发说明](development.md) |
| **`plan` 移除与 `subgoal` 统一** | 已完成（`v0.44.19`） | 全栈移除 `plan` 频道与冗余 Skill；三层锁死 `links.subgoal` 仅接受 `sg-*`/`null`；统一 Main + Worker 单一规划闭环 | [重构方案](design/plan-retirement-and-subgoal-unification.md) |
| **Phase 1–3：记忆、`subgoal` 与子项目下钻** | 已完成 | 全局记忆分层与两阶段读取、扁平 `subgoal` DAG 与结项自动折叠、`fact_graph_map`/`graph_neighbors` 导航、`subgoal` 隔离下钻与确定性封装合并 | [上下文管理设计](design/context-and-memory-management.md) · [`subgoal` 下钻设计](design/subgoal-drilldown-subprojects.md) |
| **Paper Studio 2.0** | 已落地（待自然实机对比） | 5 角色 × 6 阶段高质量证明写作、Matlas 文献路由与选材动机账本、原地纯陈述骨架先行、交付附带非阻塞 Reader 体检单与分级回检 | [2.0 工作流设计](design/paper-studio-2.0-methodology.md) |
| **IPC 与磁盘热路径性能优化** | 已完成（`v0.44.18`） | `ipcUsage` 并行化与增量 O(1) 缓存、临时 staging 去冗余 `fsync`、`os.scandir` 目录扫描与项目加载并行化 | [开发说明](development.md) |

*(已完成的历史施工清单统一归档在 `docs/archive/`：`implementation-checklist-phase1-3.md`、`paper-studio-1.0-checklist.md`、`paper-studio-2.0-checklist.md`、`plan-subgoal-unification-checklist.md`。)*

## 剩余实机观察项（随自然使用验收，不阻断主线）

- **Paper Studio 2.0 真实长稿对比**：在自然完成的研究项目上跑通 2.0 端到端起草与受指导重构，实测对比引文、符号密度与 Reader 体检效果。
- **Windows x64 实机运行**：离线打包链路已就绪，待 Windows 真机安装与运行验证。
- **桌面 HTML Preview**：进展报告双附件与 PDF 打印已实机验证，桌面直接预览 HTML 待观察。
