# 按工具名查文案和样本

[文案目录](README.md) · [收件人](inventory.md) · [合成调用](calls.md) · [验收](checks.md)

点击注册名查文案，点击 T 编号查合成参数。会话列说明哪些角色可能使用该工具，具体动作取决于宿主能力、当前职务和授权。

## 课题、团队与证明

| 注册名与文案 | 会话 | 用途 | 调用样例 |
|---|---|---|---|
| [`main_objective`](objective.md#tool-objective) | Main | 创建、修订、列出和读取课题 | [T60](calls.md#t60-main_objective) |
| [`worker_objective`](objective.md#tool-objective) | Worker、Leader | 读取本题和团队 | [T60](calls.md#t60-worker_objective) |
| [`team`](objective.md#tool-team) | Main | Main 调度成员、指定 Leader 和单独指导 | [T60](calls.md#t60-team) |
| [`goal`](objective.md#tool-goal) | Main | Main 查看状态与结题，可合用多条已验结果 | [T60](calls.md#t60-goal) |
| [`research_mode`](objective.md#tool-research_mode) | Worker、Leader | 待机或恢复。待机保留占点，原因存入 Objective Memory 供查阅 | [T60](calls.md#t60-research_mode) |
| [`main_project_notes`](objective.md#tool-project_notes) | Main | 读取或整篇重写项目笔记 | [T60](calls.md#t60-main_project_notes) |
| [`worker_project_notes`](objective.md#tool-project_notes) | Worker、Leader | 读取项目笔记 | [T60](calls.md#t60-worker_project_notes) |
| [`main_objective_notes`](objective.md#tool-objective_notes) | Main | 按 `objectiveId` 读取课题笔记 | [T60](calls.md#t60-main_objective_notes) |
| [`worker_objective_notes`](objective.md#tool-objective_notes) | Worker | 读取本题笔记 | [T60](calls.md#t60-worker_objective_notes) |
| [`leader_objective_notes`](objective.md#tool-objective_notes) | Leader | 维护本题笔记，替代 `worker_objective_notes` | [T60](calls.md#t60-leader_objective_notes) |
| [`main_objective_memory`](objective.md#tool-objective_memory) | Main | 按 `objectiveId` 读取和搜索交流记录 | [T60](calls.md#t60-main_objective_memory) |
| [`worker_objective_memory`](objective.md#tool-objective_memory) | Worker、Leader | 读取和搜索本题交流记录。主动写入时同步发给同题其他成员 | [T60](calls.md#t60-worker_objective_memory) |
| [`objective_report`](objective.md#tool-objective_report) | Leader | Leader 向 Main 汇报 | [T60](calls.md#t60-objective_report) |
| [`fact_submit`](objective.md#tool-fact_submit) | Worker、Leader、限时成员、精炼成员 | 新命题或另证独立送审，每次一份证明 | [T20](calls.md#t20-fact_submit) |
| [`fact_search`](objective.md#tool-fact_search) | Main、Worker、Leader、限时主研、限时成员、精炼成员、Refiner | 按数学内容查找已验命题 | [T22](calls.md#t22-fact_search) |
| [`fact_get`](objective.md#tool-fact_get) | Main、Worker、Leader、限时主研、限时成员、精炼成员、Refiner | 按编号读取正式陈述，按权限取证明版本 | [T21](calls.md#t21-fact_get) |
| [`verifier_fact_get`](objective.md#tool-verifier_fact_get) | Verifier | 按编号读取已验命题正式陈述（仅 `factId` 与 `cursor`） | [T60](calls.md#t60-verifier_fact_get) |
| [`main_fact_graph`](objective.md#tool-fact_graph) | Main | 查询证明依赖、切换活跃证明 | [T60](calls.md#t60-main_fact_graph) |
| [`worker_fact_graph`](objective.md#tool-fact_graph) | Worker、Leader | 只读查询证明依赖 | [T60](calls.md#t60-worker_fact_graph) |
| [`refiner_fact_graph`](objective.md#tool-fact_graph) | Refiner | 只读查询精炼范围内的证明依赖 | [T60](calls.md#t60-refiner_fact_graph) |
| [`fact_prune`](objective.md#tool-fact_prune) | Main | 预览、归档、恢复和搜索归档 | [T60](calls.md#t60-fact_prune) |
| [`fact_revoke`](objective.md#tool-fact_revoke) | Main | 分开处理撤证和否定命题 | [T32](calls.md#t32-fact_revoke) |
| [`math_material_read`](objective.md#tool-math_material_read) | Main、Worker、Leader、限时主研、限时成员、限时核验、精炼成员、精炼核验、Refiner、覆盖核验 | 读取分配的材料和方法 | [T58](calls.md#t58-math_material_read) |
| [`math_reference_read`](objective.md#tool-math_reference_read) | Main、Worker、Leader | 按挂载项目查题目和已验命题 | [T13](calls.md#t13-math_reference_read) |

## 代际评估

| 入口 | 使用者 | 用途 | 合成样例 |
|---|---|---|---|
| [`math_evaluation`](objective.md#tool-math_evaluation) | Director | 委派、查询进度、读取或列出评估 | [T61](calls.md#t61-math_evaluation) |
| [`evaluator_read`](objective.md#tool-evaluator_read) | Evaluator | 查阅原题、基座、区间及证明 | [T61](calls.md#t61-evaluator_read) |
| [`evaluator_search`](objective.md#tool-evaluator_search) | Evaluator | 检索截止点内的成果 | [T61](calls.md#t61-evaluator_search) |
| [`evaluator_graph`](objective.md#tool-evaluator_graph) | Evaluator | 追踪当时的证明闭包和依赖 | [T61](calls.md#t61-evaluator_graph) |
| [`evaluator_submit`](objective.md#tool-evaluator_submit) | Evaluator | 提交数学增量、GHI、依据与局限 | [T61](calls.md#t61-evaluator_submit) |

## 项目管理、研究与核验

| 注册名与文案 | 会话 | 用途 | 调用样例 |
|---|---|---|---|
| [`math_staffing`](roster.md#b-动作与参数) | 外部（按权限） | 经核实的 Director 查阅或按版本变更授权，授权不启动任务 | [T58](calls.md#t58-math_staffing) |
| [`math_researcher`](roster.md#t58-math_researcher) | Director | 经核实的 Director 创建、核对、更新或退役私有研究员 | [T58](calls.md#t58-math_researcher) |
| [`math_research`](tools/study.md#t06-math_research) | 外部（按权限） | 限时研究和运行管理 | [T06](calls.md#t06-math_research) |
| [`search_arxiv_theorems`](tools/planning.md#t15-search_arxiv_theorems) | Main、Worker、Leader、Verifier、限时主研、限时成员、限时核验、精炼成员、精炼核验、Refiner、editor、citation | Matlas 按数学陈述语义检索 arXiv，引用前另核原文 | [T15](calls.md#t15-search_arxiv_theorems) |
| [`math_verification_report`](tools/study.md#t10-math_verification_report) | Verifier、限时核验、精炼核验 | 提交候选证明的独立判定 | [T10](calls.md#t10-math_verification_report) |
| [`math_project`](tools/project.md#t01-math_project) | 外部（按权限） | 外部项目管理、按名停止和复核，报告与定稿分开 | [T01](calls.md#t01-math_project) |
| [`math_library`](tools/project.md#t02-math_library) | 外部助手，Director 可编辑 | 查阅项目和证明成果、整理研究档案 | [T02](calls.md#t02-math_library) |
| [`math_goal`](tools/control.md#t03-math_goal) | 外部（按权限） | Director 和普通外部助手管理启动、暂停、停止、恢复及换任 | [T03](calls.md#t03-math_goal) |
| [`math_proof_refinement`](tools/refinement.md#t33-math_proof_refinement) | 外部（按权限） | 外部计划、查阅、停止及疑误处理 | [T33](calls.md#t33-math_proof_refinement) |
| [`math_team_refinement`](tools/refinement.md#t33-math_proof_refinement) | Refiner | 分支调度，指定获准研究员并核对共用额度 | [T33](calls.md#t33-math_team_refinement) |
| [`math_coverage_report`](tools/study.md#t10-math_verification_report) | 覆盖核验 | 独立审查原目标覆盖情况 | [T10](calls.md#t10-math_coverage_report) |

## 成果和精炼决定

| 注册名与文案 | 会话 | 用途 | 调用样例 |
|---|---|---|---|
| [`start_refinement`](tools/proof.md#t43-start_refinement) | 外部（按权限） | 直接启动与已保存计划分开 | [T43](calls.md#t43-start_refinement) |
| [`submit_refinement_review`](tools/proof.md#t44-submit_refinement_review) | Refiner | 分支审核与原题覆盖核验 | [T44](calls.md#t44-submit_refinement_review) |
| [`create_paper_from_artifact`](tools/proof.md#t45-create_paper_from_artifact) | 外部（按权限） | 以固定版本和哈希建稿 | [T45](calls.md#t45-create_paper_from_artifact) |
| [`fork_project_from_proof`](tools/proof.md#t46-fork_project_from_proof) | 外部（按权限） | 同题换代与另题派生 | [T46](calls.md#t46-fork_project_from_proof) |
| [`manage_proof_artifact`](tools/proof.md#t47-manage_proof_artifact) | 外部（按权限） | 有效性、原题覆盖与指针选择 | [T47](calls.md#t47-manage_proof_artifact) |
| [`decide_refinement_review`](tools/proof.md#t48-decide_refinement_review) | 外部（按权限） | 五种决定，批准须与相应对象对应 | [T48](calls.md#t48-decide_refinement_review) |

## 论文工作室

| 注册名与文案 | 会话 | 用途 | 调用样例 |
|---|---|---|---|
| [`math_paper`](tools/manuscript.md#t34-math_paper) | 外部（按权限） | 外部管理主稿、提案与交付，固定来源 | [T34](calls.md#t34-math_paper) |
| [`paper_source_graph`](tools/manuscript.md#t35-paper_source_graph) | editor、writer、citation | 查询来源闭包，按固定成果和证明版本取材 | [T35](calls.md#t35-paper_source_graph) |
| [`paper_source_memory`](tools/manuscript.md#t36-paper_source_memory) | editor、writer、citation | 术语表和项目材料 | [T36](calls.md#t36-paper_source_memory) |
| [`paper_file`](tools/manuscript.md#t37-paper_file) | editor | Editor 的工作区文件操作 | [T37](calls.md#t37-paper_file) |
| [`paper_writer_file`](tools/manuscript.md#t37-paper_file) | writer | Writer 仅在本次冻结范围内修改所派正文 | [T37](calls.md#t37-paper_writer_file) |
| [`paper_review_file`](tools/manuscript.md#t37-paper_file) | referee | Referee 只读本轮材料，由专用工具交评审 | [T37](calls.md#t37-paper_review_file) |
| [`paper_citation_file`](tools/manuscript.md#t37-paper_file) | citation | Citation 只读获准材料，引文另走登记工具 | [T37](calls.md#t37-paper_citation_file) |
| [`paper_reader_file`](tools/manuscript.md#t37-paper_file) | reader | Reader 只见本轮盲读包，只写指定诊断 | [T37](calls.md#t37-paper_reader_file) |
| [`paper_compile`](tools/manuscript.md#t38-paper_compile) | editor、writer | 构建摘要只证明受管编译 | [T38](calls.md#t38-paper_compile) |
| [`paper_review_submit`](tools/review.md#t39-paper_review_submit) | referee | 独立盲审、遗留问题和受审版本 | [T39](calls.md#t39-paper_review_submit) |
| [`paper_ledger_update`](tools/review.md#t40-paper_ledger_update) | citation | 建池、补录、正文引文审计分开 | [T40](calls.md#t40-paper_ledger_update) |
| [`paper_dispatch`](tools/review.md#t41-paper_dispatch) | editor | 异步派工、修订与提案分开 | [T41](calls.md#t41-paper_dispatch) |
| [`paper_deliver`](tools/review.md#t42-paper_deliver) | editor | 两条交付路径共用门禁，核原稿中的未完成标记 | [T42](calls.md#t42-paper_deliver) |

## 研究视野

| 注册名与文案 | 会话 | 用途 | 调用样例 |
|---|---|---|---|
| [`math_horizons`](tools/horizons.md#t49-math_horizons) | 外部（按权限） | 摘要、原文与证据状态 | [T49](calls.md#t49-math_horizons) |
| [`math_horizons_write`](tools/horizons.md#t50-math_horizons_write) | 外部（按权限） | 版本、证据和共享范围 | [T50](calls.md#t50-math_horizons_write) |
| [`math_horizons_curate`](tools/horizons.md#t51-math_horizons_curate) | 外部（按权限） | 提名决定与候选选题 | [T51](calls.md#t51-math_horizons_curate) |
| [`math_horizons_sources`](tools/horizons.md#t52-math_horizons_sources) | 外部（按权限） | 回顾出处、有效证明与逐项采纳 | [T52](calls.md#t52-math_horizons_sources) |
| [`math_horizons_handoff`](tools/horizons.md#t54-math_horizons_handoff) | 外部（按权限） | 显式人员与额度，准备、执行、首次启动分别授权 | [T54](calls.md#t54-math_horizons_handoff) |

## 诊断、设置和看板

| 注册名与文案 | 会话 | 用途 | 调用样例 |
|---|---|---|---|
| [`math_context`](tools/settings.md#t55-math_context) | 外部（按权限） | 材料、诊断与模型探针分开 | [T55](calls.md#t55-math_context) |
| [`math_dashboard_view`](tools/settings.md#t57-math_dashboard_view) | 外部（按能力） | 宿主条件注册的单页临时预览 | [T57](calls.md#t57-math_dashboard_view) |
| [`math_settings`](tools/settings.md#t56-math_settings) | 外部（按权限） | 角色编辑与 Director 修订分开 | [T56](calls.md#t56-math_settings) |
