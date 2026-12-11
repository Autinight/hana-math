# 路线图

当前基线：`hana-math v0.44.19`（研究主流程、多 Worker 按次调配、跨 Hana 助手项目管理、只读参考项目挂载、Phase 1–3 上下文/记忆与 `subgoal` 下钻、`plan` 彻底移除与 `subgoal` 单一规划收口、Paper Studio 2.0 5 角色 × 6 阶段工作流、以及 Core IPC/磁盘热路径性能优化均已落地并完成打包与隔离 Host 冒烟验证）。

## 当前开发重心

推进 **`plan` 彻底移除与 `subgoal` 单一规划架构重构（Clean-Slate）**，详见 [重构方案](design/plan-retirement-and-subgoal-unification.md) 与 [施工清单](plan-subgoal-unification-checklist.md)：

| 阶段 | 状态 | 核心交付 | 详细文档 |
| --- | --- | --- | --- |
| **`plan` 移除与 `subgoal` 统一** | **已完成（代码与回归已全绿）** | 全栈移除 `plan` 频道与 `propose-subgoal-decomposition-plans` 冗余 Skill；工具/服务/Core 三层锁死 `links.subgoal` 仅接受 `sg-*`/`null`；清洗全部 8 个保留 Worker Skill 的幽灵 `links` 键；统一 Main + Worker 单一规划闭环 | [重构方案](design/plan-retirement-and-subgoal-unification.md) · [施工清单](plan-subgoal-unification-checklist.md) |
| **Phase 1–3：记忆、`subgoal` 与子项目下钻** | 已完成 | 全局记忆分层与两阶段读取、扁平 `subgoal` DAG 与结项自动折叠、`fact_graph_map`/`graph_neighbors` 导航、`subgoal` 隔离下钻与确定性封装合并 | [上下文管理设计](design/context-and-memory-management.md) · [`subgoal` 下钻设计](design/subgoal-drilldown-subprojects.md) |
| **Paper Studio 2.0** | 已落地（待自然实机对比） | 5 角色 × 6 阶段高质量证明写作、Matlas 文献路由与选材动机账本、原地纯陈述骨架先行、交付附带非阻塞 Reader 体检单与分级回检 | [2.0 工作流设计](design/paper-studio-2.0-methodology.md) |
| **IPC 与磁盘热路径性能优化** | 已完成（`v0.44.18`） | `ipcUsage` 并行化与增量 O(1) 缓存、临时 staging 去冗余 `fsync`、`os.scandir` 目录扫描与项目加载并行化 | [开发说明](development.md) |

*(已完成的历史施工清单统一归档在 `docs/archive/`：`implementation-checklist-phase1-3.md`、`paper-studio-1.0-checklist.md`、`paper-studio-2.0-checklist.md`。)*

## 剩余实机观察项（随自然使用验收，不阻断主线）

- **Paper Studio 2.0 真实长稿对比**：在自然完成的研究项目上跑通 2.0 端到端起草与受指导重构，实测对比引文、符号密度与 Reader 体检效果。
- **Windows x64 实机运行**：离线打包链路已就绪，待 Windows 真机安装与运行验证。
- **桌面 HTML Preview**：进展报告双附件与 PDF 打印已实机验证，桌面直接预览 HTML 待观察。
