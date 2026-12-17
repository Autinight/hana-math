# 从模型入口反查源稿

[文案目录](README.md) · [工具与样本索引](catalog.md) · [装配演练](checks.md)

[注册入口](../../packages/hana-math/index.js)按能力注册工具。T 编号用于分组，同组工具可以因角色或阶段不同有多份声明。角色选择见[交付给谁](#交付给谁)，验证方法见[从工作树复查](checks.md#从工作树复查)。

## 工具与回执

按工具名去重。只计 `action` 枚举，包括 `paper_dispatch` 的 `actionNames`。无 `action` 的工具也有独立稿。`section`、`decision`、`status`、`stage`、`mode` 是输入分支。每层对象的命名属性计一个参数路径，数组中对象用 `[]` 标明，开放字典的任意键不逐一计数。

| 范围 | 注册入口 | 文案去向 |
|---|---|---|
| T01–T05 | [研究注册器](../../packages/hana-math/research-tools.mjs)、[项目 Main](../../packages/hana-math/project-main-session.mjs)、[Goal](../../packages/hana-math/main-control-service.mjs) | [项目](tools/project.md) · [派工和调度](tools/control.md) |
| T06–T15 | 同一注册器，[权限](../../packages/hana-math/research-bindings.mjs)、[挂载](../../packages/hana-math/project-references.mjs)、[探索](../../packages/hana-math/explorer-service.mjs) | [限时、上下文、交卷、判定](tools/study.md) · [子目标和查证](tools/planning.md) |
| T16–T32 | 同一注册器，[记忆](../../engine/src/hana_math_engine/memory.py)、[图](../../engine/src/hana_math_engine/graph_nav.py)、[事实分页](../../packages/hana-math/fact-page.mjs) | [记忆和候选](tools/knowledge.md) · [依赖与纠错](tools/graph.md) |
| T33 | 同一注册器，[分支编排](../../packages/hana-math/project/refinement-orchestration.mjs) | [精炼](tools/refinement.md) |
| T34–T42 | [论文](../../packages/hana-math/paper-studio/paper-tools.mjs)、[角色和文件范围](../../packages/hana-math/paper-studio/paper-roles.mjs) | [来源与稿件](tools/manuscript.md) · [审查与交付](tools/review.md) |
| T43–T48 | [工作流](../../packages/hana-math/workflow-tools.mjs) | [版本、派生与决定](tools/proof.md) |
| T49–T54 | [研究视野](../../packages/hana-math/horizons/tools.mjs) | [档案、证据、对话和立项](tools/horizons.md) |
| T55–T57 | [诊断](../../packages/hana-math/math-context-tool.mjs)、[设置](../../packages/hana-math/settings-tools.mjs)、[按宿主能力注册的预览](../../packages/hana-math/dashboard-view.mjs) | [环境与设置](tools/settings.md) |
| T58 | [材料读取](../../packages/hana-math/material-read.mjs)、[人员与授权](../../packages/hana-math/team-tools.mjs) | [私有池与入口迁移](roster.md) |
| T59 与共用路径 | [动作表](../../packages/hana-math/action-registry.mjs)、[结果与后续操作](../../packages/hana-math/id-resolver.mjs)、[归一化与示例](../../packages/hana-math/tool-normalizer.mjs)、[错误分类](../../packages/hana-math/error-catalog.mjs)、[入口未就绪](../../packages/hana-math/bootstrap.mjs) | [共用回执和输入修正](receipts.md) · [工具名和实际交付](checks.md#t59-工具名和实际交付)。核对注册时追加的说明、调用示例和错误里的操作建议 |

### 容易留下旧句子的八处

在公开声明里另有七处说明挂在联合类型分支或数组元素上，还有一处权限说明。命名键已按 B 表计入。先清掉这些位置的旧句子，以下同一含义只在指定位置填一次。未改变的类型、枚举和校验继续生效。

| 原位置 | 接入位置 |
|---|---|
| T01 `answers.spendWarningUsd.anyOf[0]` | [T01](tools/project.md) `answers.spendWarningUsd` |
| T02 `cursor.anyOf[0]` | [T02](tools/control.md#t02-math_project_main) `cursor`，与项目内同一观察绑定 |
| T04 `sessionPermission.description` | [T04](tools/control.md#t04-math_goal_main) 独立的会话权限说明，保留真实副作用标志 |
| T13 `projectId.anyOf[0]` | [T13](tools/planning.md#t13-math_reference_read) `projectId`，仅限挂载选择 |
| T13 `anchorId.anyOf[0]` | 同表 `anchorId` |
| T16 `links.anyOf[0]` | [T16](tools/knowledge.md#t16-gm_add) `links` 和 `links.subgoal` |
| T20 `external_refs.anyOf[0].items` | [T20](tools/knowledge.md#t20-fact_submit) `external_refs` 及开放字段，词典按原值保留 |
| T50 `claims.anyOf[0].items.properties.proofs.items` | [T50](tools/horizons.md#t50-math_horizons_write) `claims[].proofs` 说明逐字匹配，`artifactId` 说明固定版本所需的成对实值 |

## 常驻、可选与当次文本

[角色和 Skill 源稿](README.md#取稿路线)经[同步脚本](../../scripts/sync-prompt-library.mjs)生成应用内模板。[取稿函数](../../packages/hana-math/messages.mjs)只替换一遍指定的占位符。[声明装配](../../packages/hana-math/tool-text.mjs)按字段路径和实际枚举加入文案。私池名单在[授权服务](../../packages/hana-math/project/roster.mjs)投影，派工和收尾分别见[派工服务](../../packages/hana-math/project/private-dispatch.mjs)与[结果服务](../../packages/hana-math/project/private-results.mjs)。新 Main 经[交付器](../../packages/hana-math/main-delivery.mjs)接收事件和 Beat，旧项目保留原调度。

下列文件名相对 `packages/hana-math/`。一项可能有多个拼装点。沿最后一次送入模型的文本查重复，不能只查模板文件。

| 位置或生成器 | 处置 | 阅读稿 |
|---|---|---|
| `roles/*/card.json` 的 `prompts.identity`、`prompts.agents`，[`profile-service.mjs`](../../packages/hana-math/profile-service.mjs)、[`explorer-profile.mjs`](../../packages/hana-math/explorer-profile.mjs) | 十张卡分别写身份和规范。授权简介独立取值。保留用户定制及历史签名，换版时核对内置签名和探针标题 | [角色](roles.md) |
| `roles/main/skills/elaboration`，`roles/worker/skills/*`，五份 `agents/openai.yaml` | 六份可独立安装的正文与五组入口文字。去掉固定检索、调用教学及“自查即获验” | [数学方法](skills-methods.md) |
| `skills/*/SKILL.md` | 五份外部助手 Skill。把管理、研究与诊断分开，按场景选择，不在示例中偷填授权 | [外部助手](skills-app.md) |
| [`project/primitives.mjs`](../../packages/hana-math/project/primitives.mjs)、[`project-workers.mjs`](../../packages/hana-math/project-workers.mjs)、[`project-service.mjs`](../../packages/hana-math/project-service.mjs)、[`project/main-handoff.mjs`](../../packages/hana-math/project/main-handoff.mjs)、[`project/succession.mjs`](../../packages/hana-math/project/succession.mjs)、[`main-control-service.mjs`](../../packages/hana-math/main-control-service.mjs)、[`research-mode.mjs`](../../packages/hana-math/research-mode.mjs) | 启动合首拍、模式、恢复和双审查。普通事件去掉剪枝教程、等候命令和模型列表。保留旧模式独立分支 | [Main 消息](main.md) |
| [`research-sessions.mjs`](../../packages/hana-math/research-sessions.mjs)、[`research/run-store.mjs`](../../packages/hana-math/research/run-store.mjs)、[`research/run-runtime.mjs`](../../packages/hana-math/research/run-runtime.mjs)、[`research/run-execution.mjs`](../../packages/hana-math/research/run-execution.mjs)、[`research/primitives.mjs`](../../packages/hana-math/research/primitives.mjs)、[`worker-context.mjs`](../../packages/hana-math/worker-context.mjs)、[`worker-selection.mjs`](../../packages/hana-math/worker-selection.mjs) | 首题、指导、换题、续轮、终态、限时规划和总结。标题归参数，技能入口只在可见时提供一次 | [研究消息](research.md) · [Main 收件](main.md) |
| [`research/verification.mjs`](../../packages/hana-math/research/verification.mjs)、[`verification-report.mjs`](../../packages/hana-math/verification-report.mjs)、[`verification-read-evidence.mjs`](../../packages/hana-math/verification-read-evidence.mjs)、[`submission-diagnostics.mjs`](../../packages/hana-math/submission-diagnostics.mjs) | 候选与覆盖二选一。判词、登记和回读分开。原始读证及诊断是证据，不能当作判词 | [核验](research.md) · [T10](tools/study.md) · [T20](tools/knowledge.md) |
| [`project-references.mjs`](../../packages/hana-math/project-references.mjs)、[`literature-service.mjs`](../../packages/hana-math/literature-service.mjs)、[`explorer-service.mjs`](../../packages/hana-math/explorer-service.mjs)、[`native-literature.mjs`](../../packages/hana-math/native-literature.mjs)、[`native-exploration.mjs`](../../packages/hana-math/native-exploration.mjs) | 挂载摘要、探索首问和追问。保留获准资料入口，移除旧原生代理启动配方、后台模型串及固定网络教程 | [研究消息](research.md) |
| [`subgoal-telemetry.mjs`](../../packages/hana-math/subgoal-telemetry.mjs)、[`subproject-helpers.mjs`](../../packages/hana-math/subproject-helpers.mjs)、[`project/subprojects.mjs`](../../packages/hana-math/project/subprojects.mjs)、[`horizons/dialogue.mjs`](../../packages/hana-math/horizons/dialogue.mjs) | 只在适用时附子题、种子预览、审查提示、父题消息和外部来信 | [Main 消息](main.md) |
| [`refiner-session.mjs`](../../packages/hana-math/refiner-session.mjs)、[`project/refinement-orchestration.mjs`](../../packages/hana-math/project/refinement-orchestration.mjs)、[`refinement/review.mjs`](../../packages/hana-math/refinement/review.mjs)、[`refinement/decisions.mjs`](../../packages/hana-math/refinement/decisions.mjs) | 精炼简报、分支委托、结清、覆盖、决定和续办，消息只去相应分支 | [精炼消息](refinement.md) |
| [`paper-studio/paper-service.mjs`](../../packages/hana-math/paper-studio/paper-service.mjs)、[`paper-studio/paper-editor-session.mjs`](../../packages/hana-math/paper-studio/paper-editor-session.mjs)、[`paper-studio/paper-dispatch.mjs`](../../packages/hana-math/paper-studio/paper-dispatch.mjs) | 首稿、续写、受指导修订、分角色与分阶段派工、返修、异步结果 | [论文消息](paper.md) |
| [`paper-studio/paper-store.mjs`](../../packages/hana-math/paper-studio/paper-store.mjs)、[`paper-studio/paper-source-reader.mjs`](../../packages/hana-math/paper-studio/paper-source-reader.mjs)、[`paper-studio/paper-review-schema.mjs`](../../packages/hana-math/paper-studio/paper-review-schema.mjs)、[`paper-studio/paper-citation-context.mjs`](../../packages/hana-math/paper-studio/paper-citation-context.mjs) | 样式指南、规划空稿、来源种子、差异与交付证据。空稿标记保持程序可识别 | [论文消息](paper.md) · [交付](tools/review.md) |
| [`report-writer.mjs`](../../packages/hana-math/report-writer.mjs) 的 `IDENTITY` 与 `CONTRACT`，[`prompts/report-writer.md`](../../packages/hana-math/prompts/report-writer.md)、[`human-summary.mjs`](../../packages/hana-math/human-summary.mjs)、[`project-report-service.mjs`](../../packages/hana-math/project-report-service.mjs) | 另有一个无工具作者。去掉重复身份。保留隔离、语种、数学排版及归档边界 | [报告](auxiliary.md) |
| [`context-service.mjs`](../../packages/hana-math/context-service.mjs)、[`operator-interview.mjs`](../../packages/hana-math/operator-interview.mjs)、[`context-probe.mjs`](../../packages/hana-math/context-probe.mjs) | 角色工作区索引、偏好快照、占位、只读探针与输出协议，隔离诊断和数学任务 | [工作区与探针](auxiliary.md) |
| 仓库开发协作 | 仅开发环境使用，不注入 App | [仓库规范](../../AGENTS.md) · [App 开发 Skill](../../.agents/skills/hana-app-dev/SKILL.md) |

## 交付给谁

首版私有池由 App 管理，按真实的 App 私有会话裁剪；保留原生接口边界，不接原生线程，不用展示模拟派工。表中列出各阶段可选择的最大范围。每个角色只得本人的规范、获准工具及这一次的输入。工具被发现、项目可读、动作获准须分别成立。旧绑定、历史消息、公开名称和宿主工具名均不授予权限。 下列工具范围是不同阶段的并集，不等于整套常驻。按[逐角色交接检查](checks.md#逐角色交接检查)再裁剪到当前任务。

| 收件人 | App 入口范围及裁剪 |
|---|---|
| 普通外部助手、经核实的 Director | T01、T03 的管理子集，T06、T33 的管理子集、T34、T43、T45–T57 按身份与授权提供。两者署名分别核实。普通助手保留原管理权，不增权。只有经核实的 Director 可用 `math_researcher` 创建、核对、更新或退役私有研究员。只有 Austin 本人通过可信管理入口或经核实的 Director 经 `math_staffing` 可扩大[新模式项目名单](roster.md)。限时运行受原发起会话约束 |
| 普通持久 Main | T02、已绑定 Goal 时 T04，T11、T13–T19、T21–T32。新模式只调度本项目已授权人员，子题限显式指定的已授权子集。父子共享点数，不共享人员或任务视图。旧项目按原绑定另选 T05 和旧启停、等候。T01/T03 的兼容路由不再给新 Main |
| 普通持久 Worker | T07–T09、T12、T13、T15–T24。另可在本项目只读 T26、T27。无 T14、T25、剪枝或纠错权 |
| 限时 Main / Worker | 规划 Main 用 T05 的规划分支、T11 的本地部分、T15–T19、T21–T24、T32。总结是独立会话，不再装 T05、规划或开工指令，以读证与总结为限。Worker 用 T07–T09、T12、T15–T24。两者的 T13 受实际挂载和路由限制。无持久调度、下钻、T26 或 T27 |
| Explorer | T12、T13、T15、T17–T19、T21–T24 只读。没有派工、核验、私人笔记或入图权 |
| 候选 Verifier / 覆盖 Verifier | 候选用 T10、T15 与获准原文读取。覆盖只读三份指定文件并用 T10。没有通用项目工具或创作者权限 |
| Refiner / 分支 Worker | Refiner 用 T33 的分支子集、T44 和 T15、T17–T19、T21–T24 的授权读取。新模式派工同时受任务并发人数和共享点数限制，额度不扩大分支可见范围。分支 Worker 用 T07–T09、T15、T20–T24，T13 只在原有挂载许可内。仅分支 Worker 禁用 `gm_*`、T12，不装主线指导提示；两者均不新增 T26、T27。图查询按各自可见的节点和关系裁剪 |
| Editor / Writer | Editor 用 T15、T35–T38、T41、T42。Writer 离线用 T35–T38。两者在 T37 写入范围不同 |
| Referee / Citation / Reader | Referee 只用 T37 的盲审读视图与 T39。Citation 用 T15、T35–T37、T40 和获准联网，书目变更经 T40，不编译。Reader 只用 T37 的盲读视图，写本次指定诊断。两位盲读角色都不看源项目或网络，原生读取也须隔离 |
| 报告作者 / 探针 | 报告作者无工具。探针只有宿主 `read`，仅处理隔离的合成材料 |

**工作区读取。** 研究会话使用 [T58 受限材料读取](roster.md#受限材料读取)，论文会话使用 T37。宿主的文件读取不提供逐角色的路径保证。

**权限表的用法。** 当前声明取 [researchAppToolNames](../../packages/hana-math/research-bindings.mjs)、[Main 的额外工具](../../packages/hana-math/project-main-session.mjs)、[Explorer](../../packages/hana-math/explorer-service.mjs)、[Refiner](../../packages/hana-math/refiner-session.mjs) 与[论文角色](../../packages/hana-math/paper-studio/paper-roles.mjs)。[Core 的角色常量](../../engine/src/hana_math_engine/roles.py)不是 App 当前注册表。`read` 等原生能力单独核对，只有模板需要且会话实有的入口才写入。`T02`、`T04`、`T26`、`T27` 等增减项须同时检查可发现、可调用和结果可读三个环节。

**只有会话校验分支的旧标签。** `reference-auditor`、`reference-verifier`、`paper-reviser` 在 [research-sessions.mjs](../../packages/hana-math/research-sessions.mjs) 里仍有约束。当前 App 无对应独立角色卡或业务发信模板。保留兼容校验，不据此增设新角色，也不把其工具范围套给当前的 Citation、Verifier 或 Writer。

**范围外的文字。** 原题、用户偏好正文、史料、原始委托、笔记、证明、反馈和直接引文是保真输入。UI 普通按钮、用户可见通知、附件清单、格式化源码和本地化文案无模型指示作用时保留。Host 自有提示、第三方依赖、打包副本、历史归档、离线原型和测试夹具不作生产文案源。模型可见的自动消息、错误补救、文件内指引和可复制调用仍在范围内。
