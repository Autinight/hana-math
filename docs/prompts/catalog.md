# 按工具名查文案和样本

[文案目录](README.md) · [来源、收件人](inventory.md) · [新增与兼容](roster.md) · [情境回执](receipts.md)

工具名跳到动作、参数与回执。对应章节顶部的 A 表给出 Description。数字只计当前注册声明。模式限定及建议新增项另见各表说明。可按工具名或施工编号查找。

| 编号 | 工具 | 动作 | 顶层键 | 嵌套键 | 合成输入 | 接入重点 |
|---|---|---:|---:|---:|---:|---|
| T01 | [`math_project`](tools/project.md#t01-math_project) | 30 | 35 | 22 | [31 组](calls.md#t01-math_project) | 按发起人选择项目管理或旧兼容子集，报告与定稿分开 |
| T02 | [`math_project_main`](tools/control.md#t02-math_project_main) | 10 | 20 | 2 | [10 组](calls.md#t02-math_project_main) | 新 Main 改用 spawn、steer 和显式停止，旧项目保留原路 |
| T03 | [`math_goal`](tools/control.md#t03-math_goal) | 9 | 13 | 1 | [9 组](calls.md#t03-math_goal) | 管理子集和旧 Main 兼容子集分开，先核授权 |
| T04 | [`math_goal_main`](tools/control.md#t04-math_goal_main) | 8 | 9 | — | [8 组](calls.md#t04-math_goal_main) | 当前 Goal、代次和到期点，旧等待不进新模式 |
| T05 | [`math_assign`](tools/control.md#t05-math_assign) | — | 7 | 2 | [2 组](calls.md#t05-math_assign) | 旧项目写题或限时规划二选一，新 Main 退役 |
| T06 | [`math_research`](tools/study.md#t06-math_research) | 6 | 11 | — | [6 组](calls.md#t06-math_research) | 限时交卷后转一次总结 |
| T07 | [`math_worker_context`](tools/study.md#t07-math_worker_context) | — | 2 | — | [3 组](calls.md#t07-math_worker_context) | 委托、指导和符号按需取，分支不补主线指导 |
| T08 | [`math_local_memory`](tools/study.md#t08-math_local_memory) | 3 | 5 | — | [3 组](calls.md#t08-math_local_memory) | 按人按项目隔离，目录浏览与单篇续读分开 |
| T09 | [`math_worker_handoff`](tools/study.md#t09-math_worker_handoff) | — | 3 | — | [3 组](calls.md#t09-math_worker_handoff) | 三种交卷按接收方给出不同终态 |
| T10 | [`math_verification_report`](tools/study.md#t10-math_verification_report) | — | 3 | 9 | [2 组](calls.md#t10-math_verification_report) | 判词只属当次审查，分类可省或为空；[V3](research.md#v3-反馈) 退稿照送摘要、位置、问题和建议 |
| T11 | [`math_subgoal`](tools/planning.md#t11-math_subgoal) | 14 | 19 | — | [14 组](calls.md#t11-math_subgoal) | 本地子目标与持久项目下钻分开 |
| T12 | [`math_subgoal_read`](tools/planning.md#t12-math_subgoal_read) | 2 | 3 | — | [2 组](calls.md#t12-math_subgoal_read) | 只读，支持按号直取 |
| T13 | [`math_reference_read`](tools/planning.md#t13-math_reference_read) | 9 | 16 | — | [9 组](calls.md#t13-math_reference_read) | 挂载只读，目录不全须有明确状态 |
| T14 | [`math_explore`](tools/planning.md#t14-math_explore) | 6 | 8 | 2 | [6 组](calls.md#t14-math_explore) | 仅持久 Main 的只读探索与追问 |
| T15 | [`search_arxiv_theorems`](tools/planning.md#t15-search_arxiv_theorems) | — | 2 | — | [1 组](calls.md#t15-search_arxiv_theorems) | Matlas 线索和实际核实文献分开 |
| T16 | [`gm_add`](tools/knowledge.md#t16-gm_add) | — | 6 | — | [2 组](calls.md#t16-gm_add) | 记录题版与明确链接，不开放审核频道 |
| T17 | [`gm_search`](tools/knowledge.md#t17-gm_search) | — | 5 | — | [1 组](calls.md#t17-gm_search) | 目录预览按类别，长结果应能读回 |
| T18 | [`gm_recent`](tools/knowledge.md#t18-gm_recent) | — | 7 | — | [1 组](calls.md#t18-gm_recent) | 从最近一批继续向前浏览 |
| T19 | [`gm_get`](tools/knowledge.md#t19-gm_get) | — | 1 | — | [1 组](calls.md#t19-gm_get) | 已知编号直读，长文首段直返 |
| T20 | [`fact_submit`](tools/knowledge.md#t20-fact_submit) | — | 7 | — | [1 组](calls.md#t20-fact_submit) | 待审停步，登记另证 |
| T21 | [`fact_get`](tools/knowledge.md#t21-fact_get) | — | 2 | — | [2 组](calls.md#t21-fact_get) | 短文整篇，长文首调给未完首段和续读位置，保留显式起页 |
| T22 | [`fact_search`](tools/knowledge.md#t22-fact_search) | — | 2 | — | [1 组](calls.md#t22-fact_search) | 整条命题需先修原文边界 |
| T23 | [`fact_graph_map`](tools/graph.md#t23-fact_graph_map) | — | 1 | — | [1 组](calls.md#t23-fact_graph_map) | 全图缺省 `structure`，可直接查 `full` 附完整命题 |
| T24 | [`graph_neighbors`](tools/graph.md#t24-graph_neighbors) | — | 4 | — | [1 组](calls.md#t24-graph_neighbors) | 正整数半径，按方向区分依赖、使用、笔记 |
| T25 | [`fact_frontier`](tools/graph.md#t25-fact_frontier) | — | 1 | — | [1 组](calls.md#t25-fact_frontier) | 完整末端命题与活跃状态 |
| T26 | [`fact_closure`](tools/graph.md#t26-fact_closure) | — | 1 | — | [1 组](calls.md#t26-fact_closure) | 含根前件并集，缺省 `structure`，可直查 `full`；新增普通 Worker 只读 |
| T27 | [`fact_diff`](tools/graph.md#t27-fact_diff) | — | 2 | — | [1 组](calls.md#t27-fact_diff) | 两组闭包差异，截断提示，不做三组分页 |
| T28 | [`fact_prune_preview`](tools/graph.md#t28-fact_prune_preview) | — | 1 | — | [1 组](calls.md#t28-fact_prune_preview) | 预览不改图，不增加闭包视图字段 |
| T29 | [`fact_prune`](tools/graph.md#t29-fact_prune) | — | 3 | — | [1 组](calls.md#t29-fact_prune) | 归档与替代关系，核对活动下游 |
| T30 | [`fact_pruned_search`](tools/graph.md#t30-fact_pruned_search) | — | 2 | — | [1 组](calls.md#t30-fact_pruned_search) | 按号读归档原文，正文与理由都保留 |
| T31 | [`fact_unprune`](tools/graph.md#t31-fact_unprune) | — | 2 | — | [1 组](calls.md#t31-fact_unprune) | 显式恢复，撤销优先 |
| T32 | [`fact_revoke`](tools/graph.md#t32-fact_revoke) | — | 2 | — | [1 组](calls.md#t32-fact_revoke) | 正式纠错及级联影响 |
| T33 | [`math_proof_refinement`](tools/refinement.md#t33-math_proof_refinement) | 17 | 40 | 20 | [18 组](calls.md#t33-math_proof_refinement) | 计划、分支协调、疑错决定按权拆开 |
| T34 | [`math_paper`](tools/manuscript.md#t34-math_paper) | 13 | 26 | 7 | [13 组](calls.md#t34-math_paper) | 外部管理主稿、提案与交付，固定来源 |
| T35 | [`paper_source_graph`](tools/manuscript.md#t35-paper_source_graph) | 6 | 12 | — | [6 组](calls.md#t35-paper_source_graph) | 区分稿件骨架、项目现图与封装材料 |
| T36 | [`paper_source_memory`](tools/manuscript.md#t36-paper_source_memory) | 6 | 14 | — | [6 组](calls.md#t36-paper_source_memory) | 材料作背景，长文可取全 |
| T37 | [`paper_file`](tools/manuscript.md#t37-paper_file) | 4 | 9 | — | [5 组](calls.md#t37-paper_file) | 角色级写入边界和冻结保护 |
| T38 | [`paper_compile`](tools/manuscript.md#t38-paper_compile) | — | 1 | — | [1 组](calls.md#t38-paper_compile) | 构建摘要只证明受管编译 |
| T39 | [`paper_review_submit`](tools/review.md#t39-paper_review_submit) | — | 5 | 15 | [2 组](calls.md#t39-paper_review_submit) | 独立盲审、遗留问题和受审版本 |
| T40 | [`paper_ledger_update`](tools/review.md#t40-paper_ledger_update) | — | 7 | 20 | [3 组](calls.md#t40-paper_ledger_update) | 建池、补录、正文引文审计分开 |
| T41 | [`paper_dispatch`](tools/review.md#t41-paper_dispatch) | 7 | 26 | 15 | [10 组](calls.md#t41-paper_dispatch) | 异步派工、修订与提案分开 |
| T42 | [`paper_deliver`](tools/review.md#t42-paper_deliver) | — | 5 | 2 | [3 组](calls.md#t42-paper_deliver) | 两条交付路径共用门禁，核原稿中的未完成标记 |
| T43 | [`start_refinement`](tools/proof.md#t43-start_refinement) | — | 7 | — | [1 组](calls.md#t43-start_refinement) | 直接启动与已保存计划分开 |
| T44 | [`submit_refinement_review`](tools/proof.md#t44-submit_refinement_review) | — | 7 | 7 | [1 组](calls.md#t44-submit_refinement_review) | 分支审核与额外覆盖检查 |
| T45 | [`create_paper_from_artifact`](tools/proof.md#t45-create_paper_from_artifact) | — | 7 | — | [1 组](calls.md#t45-create_paper_from_artifact) | 以固定版本和哈希建稿 |
| T46 | [`fork_project_from_proof`](tools/proof.md#t46-fork_project_from_proof) | — | 11 | — | [2 组](calls.md#t46-fork_project_from_proof) | 同题换代与另题派生 |
| T47 | [`manage_proof_artifact`](tools/proof.md#t47-manage_proof_artifact) | 4 | 13 | — | [5 组](calls.md#t47-manage_proof_artifact) | 有效性、原题覆盖与指针选择 |
| T48 | [`decide_refinement_review`](tools/proof.md#t48-decide_refinement_review) | — | 9 | — | [5 组](calls.md#t48-decide_refinement_review) | 五种决定，批准须与相应对象对应 |
| T49 | [`math_horizons`](tools/horizons.md#t49-math_horizons) | 3 | 12 | — | [3 组](calls.md#t49-math_horizons) | 摘要、原文与证据状态 |
| T50 | [`math_horizons_write`](tools/horizons.md#t50-math_horizons_write) | 5 | 18 | 6 | [5 组](calls.md#t50-math_horizons_write) | 版本、证据和共享范围 |
| T51 | [`math_horizons_curate`](tools/horizons.md#t51-math_horizons_curate) | 3 | 13 | — | [3 组](calls.md#t51-math_horizons_curate) | 提名决定与候选选题 |
| T52 | [`math_horizons_sources`](tools/horizons.md#t52-math_horizons_sources) | 7 | 15 | — | [7 组](calls.md#t52-math_horizons_sources) | 回顾出处、有效证明与逐项采纳 |
| T53 | [`math_horizons_dialogue`](tools/horizons.md#t53-math_horizons_dialogue) | 2 | 6 | — | [2 组](calls.md#t53-math_horizons_dialogue) | 仅原会话查回信 |
| T54 | [`math_horizons_handoff`](tools/horizons.md#t54-math_horizons_handoff) | 5 | 12 | — | [6 组](calls.md#t54-math_horizons_handoff) | 准备、建项、核对与启动分离 |
| T55 | [`math_context`](tools/settings.md#t55-math_context) | 9 | 12 | — | [9 组](calls.md#t55-math_context) | 材料、诊断与模型探针分开 |
| T56 | [`math_settings`](tools/settings.md#t56-math_settings) | 10 | 8 | 9 | [10 组](calls.md#t56-math_settings) | 角色编辑与 Director 修订分开 |
| T57 | [`math_dashboard_view`](tools/settings.md#t57-math_dashboard_view) | 2 | 6 | — | [2 组](calls.md#t57-math_dashboard_view) | 宿主条件注册的单页临时预览 |
| 合计 | 57 项 | 200 | 506 | 139 | 257 组 | 26 项有 `action`，31 项没有 |

[T58 的迁移选择](roster.md#接入位置与互斥选择)与 [T59 的实际交付核对](checks.md#t59-工具名和实际交付)不是另两项注册工具。T57 缺宿主能力时不注册。
