# 路线图

当前基线：`hana-math v0.40.0`（研究主流程、多 Worker 按次调配、Phase 1 上下文/记忆治理、Phase 2 `subgoal` 局部容器与图式导航、Phase 3 `subgoal` 下钻子项目与机械校验封装合并、Σ 实时看板同步与 Goal 全生命周期快照挂载、进展报告与论文拼稿/引文/审稿/受管 TeX 编译/交付均已落地并完成软件回归与隔离 Hana Host 烟测）。

## 当前开发重心

按顺序推进 Paper Studio 独立论文出版板块（已归档的前三期研究架构实施记录见 [三期归档清单](archive/implementation-checklist-phase1-3.md)）：

| 阶段 | 核心目标 | 关键交付 | 详细设计 |
| --- | --- | --- | --- |
| **Phase 1：上下文与记忆底仓止血**（已完成） | 零新对象、全兼容老项目，直接消除 32 KiB 截断与记忆噪音 | `verification` 移出全局记忆（`wrong` 仅进提交者 `local_memory`）；`master_guidance` / `elaboration` 历史版移出搜索池；`gm_search` 改两阶段摘要 + 新增 `gm_recent` / `gm_get` + 修复 BM25（去键名、支持中文/符号）；`math_local_memory` 分页 + 检索；`fact_submit` 带 `source_id` 通过时自动标 `verified` | [上下文管理设计](design/context-and-memory-management.md) |
| **Phase 2：`subgoal` 与图式按图索骥**（已完成） | 局部过程记忆按未证目标隔离，结项自动折叠并同步看板 | 引入项目内严格扁平的 `subgoal`（`active` / `solved` / `abandoned`，仅 Main 管理、无父子嵌套、仅前驱依赖边 `dependsOnSubgoalIds`，`fact_revoke` 机械重开）；Worker 可选挂载与后端自动盖章；与 Fact Graph 叠成扁平 DAG，提供 `fact_graph_map` / `graph_neighbors` 只读导航与研究看板实时同步 | [上下文管理设计](design/context-and-memory-management.md) |
| **Phase 3：`subgoal` 下钻子项目与封装合并**（已完成） | 为深层独立引理提供隔离 `FactGraph` 与专属子 Main | 母 Goal `active` 时母 Main 可在深度/配额/预算护栏内自主下钻 `active` `subgoal` 为子项目（`delegated`），冻结挂载只读父前驱与历史踩坑，级联暂停/停止；合回母图谱不重跑 Verifier，通过确定性机械校验执行封装/展开导入、溯源记账（`imports.json`）与自动 `solved` 折叠，并同步看板溯源视图 | [`subgoal` 下钻设计](design/subgoal-drilldown-subprojects.md) |

| **Paper Studio（实测调优中；Phase 1 + 3A + 3B 已完成）** | 独立论文出版板块（起草保正确 + 精修保好读） | 6 角色隔离、不可变版本快照、双流水线（`create` / `polish`）、`paper_dispatch`、`refs.bib` + 多文件编译交付、看板 Papers 视图、旧版项目内论文管线已移除 | [Paper Studio 设计](design/paper-studio.md) · [施工清单](paper-studio-checklist.md) |

## 剩余实机观察项（随自然使用验收，不专门造错）

- **真实长稿端到端**：在自然研究项目中走通拼稿/章节树 → 引文核验 → 全文数学审稿 → 受管 TeX 编译 → 交付。
- **Windows x64 实机运行**：离线打包链路已就绪，待 Windows 真机安装与运行验证。
- **桌面 HTML Preview**：进展报告双附件与 PDF 打印已实机验证，桌面直接预览 HTML 待观察。
