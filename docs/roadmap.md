# 路线图

当前基线：`hana-math v1.0.10`（彻底去 Danus 原生化、全角色契约与动态注入精简、零报错工具归一化中间件、全角色零消耗命名、Explorer 全视野只读参谋、`plan` 移除与 `subgoal` 统一及动态演进闭环、`subgoal` 隔离下钻、Paper Studio 2.0、研究看板全栈加速以及 Core IPC/磁盘热路径性能优化均已落地）。

## 当前开发重心

推进 **Hana Math 原生化（彻底去 Danus）· 契约 10× 精简 · 零工具报错重构**，详见 [重构方案](design/native-contracts-and-zero-error-tools.md) 与 [施工清单](native-v2-refactor-checklist.md)：

| 阶段 | 状态 | 核心交付 | 详细文档 |
| --- | --- | --- | --- |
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
