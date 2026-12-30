# 从模型入口反查源稿

[文案目录](README.md) · [工具与样本索引](catalog.md) · [装配演练](checks.md)

[注册入口](../../packages/hana-math/index.js)按能力注册工具。T 编号用于分组，同组工具可以因角色或阶段不同有多份声明。角色选择见[交付给谁](#交付给谁)，验证方法见[从工作树复查](checks.md#从工作树复查)。

## 工具与回执

先按注册名查[工具目录](catalog.md)，再按下表找构造声明或回执的代码。`section`、`decision`、`status`、`stage`、`mode` 是输入分支。核对分支时同时查看对应的必填字段与[调用样例](calls.md)。

| 范围 | 注册入口 | 文案去向 |
|---|---|---|
| T60 | [按职务装配](../../packages/hana-math/objective-tools.mjs) | [Objective](objective.md) · [角色映射](#普通持久研究的工具) |
| T61 | [代际评估](../../packages/hana-math/project/evaluation.mjs) | [评估工具](objective.md#tool-math_evaluation) · [分窗与解读](skills-app.md#generation-health) |
| T01–T03 | [研究注册器](../../packages/hana-math/research-tools.mjs)、[Goal](../../packages/hana-math/main-control-service.mjs) | [项目](tools/project.md) · [外部调度](tools/control.md) |
| T06、T10、T13、T15 | 同一注册器，[权限](../../packages/hana-math/research-bindings.mjs)、[挂载](../../packages/hana-math/project-references.mjs) | [限时与核验](tools/study.md) · [挂载与文献](tools/planning.md) |
| T20–T22、T32 | [声明](../../packages/hana-math/objective-tools.mjs)、[证明图](../../engine/src/hana_math_engine/objective_graph.py) | [候选与查阅](tools/knowledge.md) · [证明图](objective.md#tool-fact_graph) · [归档与撤证](../architecture/proofs.md#活跃图与固定闭包) |
| T33 | 同一注册器，[分支编排](../../packages/hana-math/project/refinement-orchestration.mjs) | [精炼](tools/refinement.md) |
| T34–T42 | [论文](../../packages/hana-math/paper-studio/paper-tools.mjs)、[角色和文件范围](../../packages/hana-math/paper-studio/paper-roles.mjs) | [来源与稿件](tools/manuscript.md) · [审查与交付](tools/review.md) |
| T43–T48 | [工作流](../../packages/hana-math/workflow-tools.mjs) | [版本、派生与决定](tools/proof.md) |
| T49–T54 | [研究视野](../../packages/hana-math/horizons/tools.mjs) | [档案、证据与立项](tools/horizons.md) |
| T55–T57 | [诊断](../../packages/hana-math/math-context-tool.mjs)、[设置](../../packages/hana-math/settings-tools.mjs)、[按宿主能力注册的预览](../../packages/hana-math/dashboard-view.mjs) | [环境与设置](tools/settings.md) |
| T58 | [材料读取](../../packages/hana-math/material-read.mjs)、[人员与授权](../../packages/hana-math/team-tools.mjs) | [私有池与授权](roster.md) |
| T59 与共用路径 | [动作表](../../packages/hana-math/action-registry.mjs)、[结果与后续操作](../../packages/hana-math/id-resolver.mjs)、[归一化与示例](../../packages/hana-math/tool-normalizer.mjs)、[错误分类](../../packages/hana-math/error-catalog.mjs)、[入口未就绪](../../packages/hana-math/bootstrap.mjs) | [共用回执和输入修正](receipts.md) · [工具名和实际交付](checks.md#t59-工具名和实际交付)。核对注册时追加的说明、调用示例和错误里的操作建议 |

## 常驻、可选与当次文本

[角色和 Skill 源稿](README.md#取稿路线)经[同步脚本](../../scripts/sync-prompt-library.mjs)生成应用内模板。[取稿函数](../../packages/hana-math/messages.mjs)只替换一遍指定的占位符。[声明装配](../../packages/hana-math/tool-text.mjs)按字段路径和实际枚举加入文案。私池名单在[授权服务](../../packages/hana-math/project/roster.mjs)投影。普通持久研究按 [Objective 事件](objective.md#事件与回执)装配。

下列文件名相对 `packages/hana-math/`。一项可能有多个拼装点。沿最后一次送入模型的文本查重复，不能只查模板文件。

| 位置或生成器 | 处置 | 阅读稿 |
|---|---|---|
| `roles/*/card.json` 的 `prompts.identity`、`prompts.agents`，[`profile-service.mjs`](../../packages/hana-math/profile-service.mjs) | 每张卡分别写身份和规范。授权简介独立取值。保留用户定制及历史签名，换版时核对内置签名和探针标题 | [角色](roles.md) |
| `roles/main/skills/elaboration`，`roles/worker/skills/*`，五份 `agents/openai.yaml` | 六份可独立安装的正文与五组入口文字。去掉固定检索、调用教学及“自查即获验” | [数学方法](skills-methods.md) |
| `roles/evaluator/skills/ghi-scoring` | 随标准窗口的开工消息交付完整评分标准。Director 只负责分窗和解读 | [GHI 评分](skills-methods.md#ghi-scoring) |
| `skills/*/SKILL.md` | 外部助手根据项目管理、研究库整理、证明、论文或诊断任务选用。授权来自当前会话 | [外部助手](skills-app.md) |
| [项目团队](../../packages/hana-math/project/roster.mjs)、[人员调度](../../packages/hana-math/project/objective-team.mjs)、[研究事件](../../packages/hana-math/research/objective-inbox.mjs) | 原题、名单和策略，课题组变更、待机、核验结果和换任 | [Objective](objective.md) · [Main 消息](main.md) |
| [研究会话](../../packages/hana-math/research-sessions.mjs)、[运行](../../packages/hana-math/research/run-execution.mjs) | 限时规划、取题与总结，分支 Worker 续轮 | [研究消息](research.md) · [精炼](refinement.md) |
| [`research/verification.mjs`](../../packages/hana-math/research/verification.mjs)、[`verification-report.mjs`](../../packages/hana-math/verification-report.mjs)、[`verification-read-evidence.mjs`](../../packages/hana-math/verification-read-evidence.mjs)、[`submission-diagnostics.mjs`](../../packages/hana-math/submission-diagnostics.mjs) | 候选与覆盖二选一。判词、登记和回读分开。原始读证及诊断是证据，不能当作判词 | [核验](research.md) · [T10](tools/study.md) · [T20](tools/knowledge.md) |
| [参考项目](../../packages/hana-math/project-references.mjs)、[文献](../../packages/hana-math/literature-service.mjs) | 挂载摘要、原文查证 | [研究消息](research.md) |
| [`refiner-session.mjs`](../../packages/hana-math/refiner-session.mjs)、[`project/refinement-orchestration.mjs`](../../packages/hana-math/project/refinement-orchestration.mjs)、[`refinement/review.mjs`](../../packages/hana-math/refinement/review.mjs)、[`refinement/decisions.mjs`](../../packages/hana-math/refinement/decisions.mjs) | 精炼简报、分支委托、结清、覆盖、决定和续办，消息只去相应分支 | [精炼消息](refinement.md) |
| [`paper-studio/paper-service.mjs`](../../packages/hana-math/paper-studio/paper-service.mjs)、[`paper-studio/paper-editor-session.mjs`](../../packages/hana-math/paper-studio/paper-editor-session.mjs)、[`paper-studio/paper-dispatch.mjs`](../../packages/hana-math/paper-studio/paper-dispatch.mjs) | 首稿、续写、受指导修订、分角色与分阶段派工、返修、异步结果 | [论文消息](paper.md) |
| [`paper-studio/paper-store.mjs`](../../packages/hana-math/paper-studio/paper-store.mjs)、[`paper-studio/paper-source-reader.mjs`](../../packages/hana-math/paper-studio/paper-source-reader.mjs)、[`paper-studio/paper-review-schema.mjs`](../../packages/hana-math/paper-studio/paper-review-schema.mjs)、[`paper-studio/paper-citation-context.mjs`](../../packages/hana-math/paper-studio/paper-citation-context.mjs) | 样式指南、规划空稿、来源种子、差异与交付证据。空稿标记保持程序可识别 | [论文消息](paper.md) · [交付](tools/review.md) |
| [`report-writer.mjs`](../../packages/hana-math/report-writer.mjs) 的 `IDENTITY` 与 `CONTRACT`，[`prompts/report-writer.md`](../../packages/hana-math/prompts/report-writer.md)、[`human-summary.mjs`](../../packages/hana-math/human-summary.mjs)、[`project-report-service.mjs`](../../packages/hana-math/project-report-service.mjs) | 另有一个无工具作者。去掉重复身份。保留隔离、语种、数学排版及归档边界 | [报告](auxiliary.md) |
| [`context-service.mjs`](../../packages/hana-math/context-service.mjs)、[`operator-interview.mjs`](../../packages/hana-math/operator-interview.mjs)、[`context-probe.mjs`](../../packages/hana-math/context-probe.mjs) | 角色工作区索引、偏好快照、占位、只读探针与输出协议，隔离诊断和数学任务 | [工作区与探针](auxiliary.md) |
| 仓库开发协作 | 仅开发环境使用，不注入 App | [仓库规范](../../AGENTS.md) · [App 开发 Skill](../../.agents/skills/hana-app-dev/SKILL.md) |

## 交付给谁

下表是各阶段的工具并集，不是会话常驻清单。按[逐角色交接检查](checks.md#逐角色交接检查)分别确认工具可见、项目可读和动作获准。既往绑定、历史消息、公开工具名或宿主别名都不能授予权限。

| 收件人 | App 入口范围及裁剪 |
|---|---|
| 普通外部助手、经核实的 Director | T01、T03 的管理子集，T06、T33 的管理子集、T34、T43、T45–T57 按身份与授权提供。两者署名分别核实。普通助手保留原管理权，不增权。只有经核实的 Director 可用 `math_researcher` 创建、核对、更新或退役私有研究员。只有 Austin 本人通过可信管理入口或经核实的 Director 经 `math_staffing` 可扩大[项目名单](roster.md)。限时运行受原发起会话约束 |
| 普通持久 Main、Worker、Leader 与 Verifier | 按下方 [T60 角色映射](#普通持久研究的工具)取用。Main 调度已授权人员；Worker 不传课题号，待机仍在组内。核验独立冷启动 |
| 限时 Main / Worker | 规划答复作为实际委托。两者共用查证和材料读取，Worker 可送审。 |
| 候选 Verifier / 覆盖 Verifier | 普通候选见下表，限时和精炼核验读本次授权材料。覆盖核验独立提交 `math_coverage_report`。 |
| Director / Evaluator | T61 的 `math_evaluation` 由已绑定的 Director 使用。独立评估会话只用 `evaluator_read`、`evaluator_search`、`evaluator_graph` 和 `evaluator_submit`。 |
| Refiner / 分支 Worker | Refiner 使用 `math_team_refinement`、`submit_refinement_review` 和 `refiner_fact_graph` 等只读查阅入口。分支 Worker 的候选受分支任务约束。 |
| Editor / Writer | Editor 用 T15、T35–T38、T41、T42。Writer 离线用 T35–T38。两者在 T37 写入范围不同 |
| Referee / Citation / Reader | Referee 只用 T37 的盲审读视图与 T39。Citation 用 T15、T35–T37、T40 和获准联网，书目变更经 T40，不编译。Reader 只用 T37 的盲读视图，写本次指定诊断。两位盲读角色都不看源项目或网络，原生读取也须隔离 |
| 报告作者 / 探针 | 报告作者无工具。探针只有宿主 `read`，仅处理隔离的合成材料 |

### 普通持久研究的工具

[源稿](objective.md)按逻辑名组织。[声明层](../../packages/hana-math/objective-tools.mjs)根据[注册名](catalog.md)选取对应说明、动作和参数，不另加身份标签。

| 适用范围 | 工具或职责 |
|---|---|
| Main | `main_objective`、`team`、`goal`、`main_project_notes`、`main_objective_notes`、`main_objective_memory`、`main_fact_graph`、`fact_prune`、`fact_revoke`。Main 维护全项目共享的[原题笔记](objective.md#tool-project_notes)，按 `objectiveId` 读课题笔记和交流记录。只有 Main 可切换证明。 |
| Worker | `worker_objective`、`worker_project_notes`、`worker_objective_notes`、`worker_objective_memory`、`worker_fact_graph`、`research_mode`、`fact_submit`。课题取自当前委派。 |
| 兼任 Leader | 在 Worker 工具中用 `leader_objective_notes` 替代 `worker_objective_notes`，增加 `objective_report`。 |
| Main、组内成员 | `fact_search`、`fact_get`、`math_material_read`、`math_reference_read`。 |
| Main、组内成员、Verifier | `search_arxiv_theorems`。 |
| Verifier | `verifier_fact_get`、`math_verification_report`。首条请求提供候选原文，列出的直接前件须逐一核查。 |

**工作区读取。** T60 只给 Main、Worker 提供材料入口。Verifier 的候选命题与证明随请求全文提供。其他研究会话使用 [T58 受限材料读取](roster.md#受限材料读取)，论文会话使用 T37。宿主的文件读取不提供逐角色的路径保证。

**权限表的用法。** 当前声明取 [researchAppToolNames](../../packages/hana-math/research-bindings.mjs)、[Main 的额外工具](../../packages/hana-math/project-main-session.mjs)、[Refiner](../../packages/hana-math/refiner-session.mjs) 与[论文角色](../../packages/hana-math/paper-studio/paper-roles.mjs)。[Core 的角色常量](../../engine/src/hana_math_engine/roles.py)不是 App 当前注册表。`read` 等原生能力单独核对，只有模板需要且会话实有的入口才写入。T60 的职务变化须同时检查可发现、可调用和结果可读三个环节。

**范围外的文字。** 原题、用户偏好正文、史料、原始委托、笔记、证明、反馈和直接引文是保真输入。UI 普通按钮、用户可见通知、附件清单、格式化源码和本地化文案无模型指示作用时保留。Host 自有提示、第三方依赖、打包副本、历史归档、离线原型和测试夹具不作生产文案源。模型可见的自动消息、错误补救、文件内指引和可复制调用仍在范围内。
