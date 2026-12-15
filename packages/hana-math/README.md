# Hana Math 使用说明

Hana Math 是原生构建在 Hana App v2 上的自主数学研究与论文写作系统（思想受 Danus 启发，代码与架构已完全独立演进）：`main` 统筹里程碑级 `subgoal` DAG、派工并通过 `fact_frontier` / `fact_closure` / `fact_diff` / `fact_prune_preview` / `fact_prune` / `fact_pruned_search` / `fact_unprune` 自主演进和修剪活跃事实树，`refiner` 专司定向证明精炼，异构 `worker` 写证明并在完成/受阻时主动交卷秒停唤醒协调者，独立冷启动 `verifier` 严守唯一入图门，全视野只读 `explorer` 辅助路线规划。只有通过核验并入图的事实可作证明前驱；探索建议和共享记忆只供参考。模型核验不等于形式化证明。

## 开始研究

1. 在 Math 设置保存 `main`、`refiner`（未单独配置时自动继承 `main` 模型）、`worker`、`verifier`、`explorer` 五个研究角色的模型与头像；如需编译论文 PDF，可在同一页的「LaTeX 编译」填本机 `pdflatex` / `pdftex` 路径（留空则自动探测常见 TeX Live / MacTeX 路径）并点「测试编译」确认。
2. 在普通聊天里请助手按流程建项目并启动：`math_project create` 提供原题 `problem`，按需指定 `workers`（1–7 个逻辑 worker，默认 1，后续可由外部助手经 `configure_workers` 在线只增不减扩容）、`workerLabels`（可选，为各槽位起易懂名称如 `{"worker-1":"主攻-GPT5.4","worker-2":"反例-Gemini"}` 或数组形式，自动透传到 Main 视野、会话标题与研究看板）、`workerPolicy`（省略或 `{}` 使用默认轮次 `0/14400/5/5`，`maxRounds: 0` 为不限），以及 `operatorProfile`（写明用户指定的各 worker 模型/思考强度偏好、名册与研究约束；省略则自动快照 `operator_save` 的共享偏好）。**外部助手不能直接调用 `math_assign`、`worker_models` 或 `start`**（均为绑定 main 专用，Main 通过最小权限隔离工具 `math_project_main` + `math_goal_main` 操作），而是由 main 读取 `OPERATOR.md` 后自行配置并派工。创建者后续可用 `math_project set_max_rounds` 修改后续启动 worker 的最大轮次，或用 `math_project configure_workers` 追加槽位与改名（均不影响正在运行的老 worker 与历史 run）。
3. `math_project create` 默认自动启动 Goal（除非显式传 `startGoal: false`），异步返回 `{ state: "queued", projectId, taskId }`；初始化完成达到 `state === "ready"` 后即可持续推进。main 用 `math_assign` 派工、经 `math_project_main start` 启动 worker；worker 证出目标、受阻或需拆分时调用 `math_worker_handoff` 主动交卷秒停并触发 main 三级事件驱动唤醒（无须干等 30 分钟 Beat；30 分钟控制节拍与 4 小时审计仍作为兜底）。多 worker 项目派工和启动须指定 `workerId`。停止默认等当前数学轮结束，`force: true` 才请求立即停止。`workerStop` 是当次回执，最新结清情况看 `workerStopReconciliation`。

- **Main 初始化停在工具配置时。** 在任一普通助手或 Director 会话中用 `math_project status` 加 `projectId` 查看 `main.failurePhase`、`main.toolSelectionFailure`（新版失败可提供）和 `startup.state`。`APP_HOST_ERROR` 本身不能说明哪个工具不可用。Hana 1.6.7 存在工具集合正确但顺序回执不一致的情形；App 只针对这个确切错误重新配置，并在独立读回工具前不发送启动消息。其他错误保留原状。
- **续接同一个项目。** 若原建项任务已确认失败，Main 停在工具配置，且 `startup.state` 为 `not-sent`，外部助手可调用 `math_project resume_setup`，只传 `projectId`。App 会核对原 Main、模型、空闲状态和无工作记录；核对通过后沿用原项目和原稿，向同一个 Main 发送一次原启动消息。启动消息待确认、送达不明、已经发送或已有工作记录时不可续接。原建项任务保留失败记录；若续接曾开始配置，不要重试，用 `status` 查看结果。
- **恢复与换任。** 普通 `math_goal resume` 沿用现任 Main。只有明确要换任才传 `newMain: true`。若 `status` 显示 `mainHandoff.state` 为 `committed`，Project 已换任，Goal 尚未续上。核对 `workerStopReconciliation.targets` 的原始运行及其他阻塞项后，用普通 `resume` 续办，不再换任。`active` 是调度状态，宿主受理唤醒不代表 Main 已执行。
- **换任后的审查中断。** `math_goal status` 中的 `mainDelivery` 区分受理未决（`unsettled`）和已受理后发生的会话中断（`interrupted`）。`recovery: "new-main"` 表示已停止的旧代审查可以请求换任，还需现场核对原 Main 空闲、消息队列为空和原范围 Worker 已结清。外部操作者使用原项目 ID 执行 `math_goal(action: "resume", newMain: true)`，不重设预算。若交接已提交，只用普通 `resume` 续接同一候选。消息受理不代表审查完成，未确认的 Beat 由新 Main 审查后再确认。首次唤醒或受理不明时不要重发。
- **探索。** main 通过 `math_explore` 调度已保存的只读 App explorer（拥有图谱、`math_subgoal_read`、共享记忆、挂载参考项目与文献的只读视野，零写权限）。explorer 不可用时，worker 和 verifier 仍可工作。探索意见须经证明和核验才能成为事实。
- **Worker 自动结清。** 暂停 Goal 不会停止正在运行的 Worker。Worker 结束且证据充分后，系统自动结清。重启恢复时，系统按需只读核对历史记录。若仍有异常阻塞，Main 用 `math_project_main status` 查看状态，或单独运行 `math_project_main doctor` 排查原因。证据不足时保留未决结果。
- **调配 worker。** Main 通过 `math_project_main worker_models` 查可用模型和思考强度，在 `math_assign` 或 `math_project_main start` 中临时覆盖单个 worker 的 `model`、`thinkingLevel` 和 `displayTitle`（不改全局预设）；外部助手可通过 `math_project configure_workers` 在线追加槽位（上限 7）、改名（`workerLabels`）或设置新派工名单（`enabledWorkerIds`）。例如 `["worker-1","worker-3"]` 让 1、3 号接新任务，`[]` 暂停新派工。省略名单则沿用原设置，新增槽位默认启用。停用期间保留已派未启动的任务、私人记忆和历史记录，正在运行的任务照常交卷。重新启用后可继续原任务。
- **下钻子项目。** 同一母项目最多同时下钻 3 个，深度 1。历史累计达到 25 个时给一次提示，已结束的旧项目不占当前并发名额。
- **共享偏好。** 在普通聊天用 `math_project operator_read` 查看，`operator_save` 更新本人愿意跨聊天共享的称呼、语言、时区、通知、USD 告警线和默认 worker 名册；传 `null` 清除一项。不要填密码、联系方式或其他敏感信息。显式 `operatorProfile` 优先，否则新项目复制当时的答案；旧项目不回填。告警线与名册不改变实际预算和 worker 配置。

## 切换研究模式

在任一普通助手或 Director 会话中说“把这个项目切换到钻研攻坚模式”或“恢复默认模式”。助手用 `math_project` 修改指定项目。建项时也可在 `create` 中指定 `researchMode`。未指定的项目和旧项目使用 `default`。

```json
{"action":"set_research_mode","projectId":"project-example-001","researchMode":"focused"}
```

- **默认模式** `default`：允许多条有希望的路线并行，收起已经过时或被替代的分支。
- **钻研攻坚** `focused`：Main 选择最可能推进主目标的方向，让研究员从不同角度攻克同一障碍。按当前攻坚目标衡量每条事实的价值，主动剪掉相对低价值的事实，既可单条剪枝，也可成组剪枝。新证据不支持原路线时，Main 重新选路。

用 `math_project status` 或看板总览查看已保存的模式。切换不重建 Main，不打断正在进行的证明。等待中的 Main 在唤醒预算允许时复评路线，忙碌时在后续调度中处理。暂停的项目不会因此启动。直接在 Main 会话中给出的研究建议不修改项目设置。

每 30 分钟检查派工和近期进展，每 4 小时重新比较路线。两种模式都从事实图末端预览剪枝，保护其他证明仍在引用的前件。归档不是撤销，切回默认模式不会自动恢复已归档的事实。

## Worker 如何取材料

App 在 worker 的研究会话中注册并选用只读工具。`math_worker_context` 用 `section: "assignment"` 取本 worker 的当前派工，用 `section: "guidance"` 取项目最近写入的 Main 指导，用 `section: "glossary"` 加 `symbol` 查询一个符号的项目定义和通用定义。`fact_search` 按主题找事实编号；`fact_get` 接受 `fact_id`，短事实直接返回完整正文和前驱。读写私有笔记用 `math_local_memory`，查共享发现用 `gm_search`。

短证、中文证明和公式都可以送审。Verifier 通过的候选才能入图。未通过的报告可逐项标出 `incorrect`（明确错误）、`incomplete`（缺少步骤或前提）、`unresolved`（证据尚不足）。未决项可补来源或换角度复核；旧报告保留原文。

`fact_get` 的单次 JSON 文本上限是 32 KiB，包含转义和字段名。长事实用同一 `fact_id` 加 `cursor: "start"` 开始，逐页传回 `nextCursor`，直到它为 `null`。按 UTF-8 字节区间 `[offsetBytes, endBytes)` 顺序拼接 `markdownFragment`，用 `totalBytes` 与 `version`（原文 SHA-256）核对。`complete` 表示单页即全文。版本变化后从头读取。

**更新边界：**新工具用于新开的 worker 会话，代码更新不替换进行中的回合。宿主不会自动覆盖已创建实例的人格或用户自行选择的 Skill 版本。旧实例若仍显示旧规则，可在 Hana Math 的角色详情对比并恢复 worker 模板；有自定义时先比较差异，只合并需要的规则。若改过相应 Skill，要单独核对它当前选用的版本。

## 看进展和结果

- **研究视野。** 从导航打开「研究视野」，可分别阅读灵感和野望，也可查看提名与候选问题。不需要活动项目。在普通助手或 Director 会话中都可以说「把这句问题记作灵感，暂不立项」。即使未绑定 Director，也可以整理档案、查阅各项目的成果、联系 Main 和立项。回复任务仍发回原请求会话。绑定后，只有当前选定助手能以 Director 署名；普通助手按会话区分署名。哪些项目由谁跟进，在 Hana 对话或自主活动备注里商量。换任不需要重新选择项目；解绑不删除档案，也不改变助手的自主活动设置。
  - Main 专注推进当前 Goal。若取得可能比解决原问题本身更有价值的重大研究发现，应主动提名。研究途中，那些可能在其他问题中发挥作用的结果、方法与构造，以及值得独立探究的新问题，也可随手提名，以免随着主线推进而被遗忘。
  - Main 通过 `math_project_main` 的 `horizons_nominate` 把提名记入研究视野的全局档案，不必等待审阅。提交只需正文和重试键，无需先有 Fact、Goal 或 Director。重复提交同一内容请沿用原键。只有当前版本标明 `shared: true` 的灵感和野望摘要可供各项目 Main 检索；这不会共享历史、来源字段或证明。
  - 用「仅待审」筛选提名。可以勾选多条记录比较，在详情中分别查看推演、评价、调查、来源和主张。项目内核验不代表首创；调查和精炼回顾不是证明。「重要变更」供主动查阅，未出现提醒不代表旧证据仍然有效。
  - 在 Hana 对话中与助手确定问题、来源、Worker 数和可选的固定证明。保留候选或准备交接不会建项。可以说「把这个候选建成项目，先不启动」，也可以在项目就绪后继续说「现在启动」。不需要回设置页审批。建项后可扩容或调整参考项目，再启动同一个项目。换会话后可用 `math_horizons_handoff` 的 `links` 按候选 ID 或项目 ID 找回 `handoffId`，再用 `check` 查原交接，不要重复建项。
  - 可以从灵感或野望详情导出 Markdown。设置中的 JSON 备份只保存数学档案，不备份项目、助手绑定或待执行动作。可信备份（最多 16 MiB）可恢复到空档案，不改变当前 Director。缺少原始项目时，旧引用不能当作仍然有效的依据。
- **设置。** 普通助手和 Director 都可用 `math_settings get` 查看设置。角色编辑用 `get_role` 和 `save_role`，绑定变更用 `bind_director` 或 `unbind_director`。重复保存有效的同一绑定不会换任或取消回信。如版本冲突，先读取新版本。用 `save_tex` 保存编译器路径，另用 `test_tex` 测试。`backup` 导出研究视野档案；`restore` 从已授权附件恢复到空档案，不恢复助手或任务。
- **实时看板。** 在主窗口打开与 Code 同级的 Σ「研究看板」。有获准展示的活动项目时，自动跟踪其总览、事实图和共享记忆；不必打开文件或手动绑定。页面隐藏时暂停刷新，重开时重新选项目。在总览中点击研究员的子目标可定位到事实图；在图中选择节点可查看证明和前驱，窄窗口用「返回事实图」回到原图。核验记录有对应事实时也可点到证明。
- **结束后。** 无活动项目时，Σ 显示最近一次可信的终态快照，标明项目和结束时间；正常重启后可读回。没有活动项目或可用快照时显示空态；无法确认状态或授权时显示不可用，不扫描旧项目补位。
- **旧项目与跨会话管理。** 任意普通 Hana 助手会话（非 App 内部的 main/worker/verifier/paper 会话）均可直接通过 `math_project` 与 `math_goal` 查阅和管理已有项目（如 `list`、`status`、`result`、`stop`、`set_max_rounds`、`summary`、`dashboard_follow` / `dashboard_unfollow`、`math_goal resume/pause/stop` 等），不必回到最初建项的会话；`math_assign`、`math_project start`、`worker_models`、`math_goal_main` 仍限定给项目绑定的 Main 会话。更换 Main 时保留项目的跟踪选择。用 `math_project dashboard_follow` 或 `dashboard_unfollow` 管理 Σ 的跨重启跟踪，均只传 `projectId`。若通过 `resume_setup` 确认续接了原 Main，仍须在助手会话显式授权 Σ；原建项任务保留失败记录，不必再次续接。「当前已保存结果」只在无活动项目、也无优先的可信终态快照时显示，以读取基准时间为准。授权不启动、停止或恢复研究。
- **文档预览。** 普通助手或 Director 可在宿主已授权的当前 `.hanamathboard` 预览中绑定项目，不限建项聊天。每次绑定最多 15 分钟。`dashboard_snapshot` 导出的 `.hanamathgraph` 是不刷新的事实图；在 Σ 选择「导入快照」即可查看，选择「返回实时看板」恢复跟踪。`graph` 导出的交互 HTML 只含索引和依赖，超出图上限（4096 条事实、32768 条边）时拒绝，不返回残图；Σ 实时看板面对大型事实图（如 3157 条事实、8616 条边）会自动分页拉取索引并在点击节点时按需读取证明，不提高 IPC 额度。`dashboard_overview` 可在聊天中读一次总览。
- **提前准备精炼。** 主线研究期间，可对固定的独立成果调用 `math_proof_refinement plan_save`，保存基线、精炼目标和预算。`plan_get` 按 `planId` 查看。主线暂停或结束且 Worker 空闲后，用 `plan_start` 启动同一份计划；若基线已失效或换版，重新选择成果。保存计划本身不占分支名额。
- **精炼接续。** 论文提案授权后，可用 `math_paper list_proposals` 查看 `refinementLink`。创建中断或 Refiner 明确拒收时，用相同的 `paperId` 和 `proposalId` 重试 `authorize_proposal`，无需再次授权。若显示 `kickoff_unconfirmed`，先查已绑定的 Refiner 和原任务，不要重建。确认没有投递且任务可继续时，可对原任务明确执行 `decide_refinement_review` 的 `continue`。唤醒被受理不表示证明已经完成。
- **查证明。** 绑定的 Main、Worker、Explorer 和 Refiner 可用 `fact_get` 读取各自范围内的事实，长证明按上文分段读取。外部助手（或需分页/附件导出的 Main）用 `math_project result` 加 `factId` 读完整证明；无 ID 时返回一页摘要，沿 `nextCursor` 续读，图变化后从头读。

## 进展报告

外部助手用 `summary` 从原题与事实快照生成报告；用 `summary_status` 查看，`summary_result` 取回，`summary_stop` 停止。结果不含写作期间新增的事实；发布前发现采用的事实被撤销或修改时拒绝发布。

干净完成的报告可取 Markdown 和离线 HTML。若 HTML 需要外部资源，则保留 Markdown 并说明未附 HTML 的原因。PDF 可在原创建会话把该 HTML 交给 Host 的 `office_html-to-pdf`，关闭 JavaScript。它与论文的 TeX 编译分开。

## 论文（Paper Studio）

Paper Studio 是独立于源研究项目的论文出版板块，**开放给任意 Hana 助手使用**（不限源研究项目的原始创建会话，源项目严格只读，支持单项目或多项目合并挂载）。

1. **前置配置**：在 Math 设置的「论文角色」分组中保存 5 个角色模型（`paper-editor`、`paper-writer`、`paper-referee`、`paper-citation`、`paper-reader`），并在「LaTeX 编译」确认本机 `pdflatex`。
2. **任意助手一键开启**：使用 `math_paper` 工具（内置 Skill `paper-studio`）：
   - `role_status`：检查 5 个论文角色配置是否就绪；
   - `list_sources` / `inspect_source`：跨会话只读浏览源研究项目、主定理 `completionFactIds` 与终端候选事实（不触发 `PROJECT_OWNER_DENIED`）；
   - `create`：挂载 1..N 个源项目（`title` 与 `brief` 均可选，已完成项目自动继承 `completionFactIds`），自动在首页打开可见的 `paper-editor` 主编会话并按 6 阶段工作流自主推进（Stage 0 Matlas/联网文献建池 → Stage 1 原地纯陈述骨架 → Stage 2 主体证明 → Stage 3 后置引言与摘要 → Stage 4 盲审与引文终审 → `v1 READY` 交付 + 非阻塞 `Reader` 冷读体检单）；
   - `status` / `list` / `resume`：查看各版本编译、盲审、冷读体检与引文状态、恢复或续推主编会话，或在独立的**「论文工作室」**页面切换版本、预览 PDF 与保存 `main.pdf` / `arxiv-source.zip`。从 Hana 导航或 Σ「研究看板」的同名按钮均可进入；
   - `polish`（或在主编会话内由 `paper-editor` 调用 `paper_dispatch start_polish`）：用户看完 `vN` 与 Reader 体检单后自主决定是否基于已冻结的 `READY` 版本分叉 `v2, v3...` 做受指导重构或精修（`theme: "structure" | "prose" | "custom"`，可选 `revisionScope: "math" | "citation_only" | "prose_only"` 按改动范围分级回检），通过门禁后晋升 `currentVersion` 并附新版 Reader 反馈；
   - `deliver` / `archive`：单动作交付 `main.pdf` + `arxiv-source.zip` + `DELIVERY_MANIFEST.md`，或归档论文工作区。

交付时按正文、参考文献表和随源码分发的文献核对台账。已经弃用的失败调查留在台账里作提示。正文中仍有错引或分发材料仍含虚构条目时，版本标为 DRAFT。引文审计依据源文献和引用语境，独立的结构介绍段可以复用上次审计。完整稿件改动后仍须重新编译。

外部助手可通过 `math_project finalize` 记录主结果目标事实，或用 `math_project summary` 生成进展报告；所有论文起草、修订、引文核验、盲审、TeX 编译与交付均统一走 `math_paper`（Paper Studio）。引文核验、数学审稿和 TeX 编译各有独立证据；App 不负责外部投稿或推送 Git。

## 排查

- **宿主任务记录。** 0.38.10 保留每次项目读取的独立运行授权。事实详情、事实分页和看板读取成功后，若宿主已确认结算、资源已释放且本地操作审计已保存，Math 才用宿主接口回收本次无交付的临时任务。旧记录、写操作、失败或归属不明的任务不动。宿主不支持回收时保留记录；若回执超时，Math 不把它记作已回收，也不重试。外部助手定稿时显式选定 2 至 64 条不同事实，只创建一个有审计记录的任务，在同一把项目锁内核对这些事实的正文摘要；其中一条失效，就不更新定稿目标。此机制不能修复旧宿主在重载时重复扫描现有历史的卡顿。
- **运行目录配额。** macOS arm64 上，App 对满足结算条件的新一次性 Core 交换自动释放临时目录。旧目录、复用槽、失败或状态未明的调用不按名称或时间清理。普通助手或 Director 调用 `math_project ipc_usage` 时传 `projectId`，查看整个 App 的交换目录余量；不回收目录，也不读取或清理原稿、事实图和报告。达到上限时，换项目或重试不能腾出空间。
- 只读诊断 `doctor` 由 Main 通过 `math_project_main` 调用，外部操作员通过 `math_project` 调用。`unknown` 不能证明任务已经结束。
- **异常修复。** 仅当异常持续且外部操作员明确要修复时，才使用 `math_project` 的恢复动作。`recheck` 针对有恢复标记的终态运行，需 `projectId`、`workerId`、`runId`，可能撤销调度、终止会话或将任务标为失败。`reconcile_runs` 以 `projectId` 和可选的 `runIds` 指定范围。`inspect` 只读；`apply` 也可能执行上述清理，并把未完成核验的提交标为未收录。不要用它代替正常结清。
- 真实研究数据只走授权接口。模型凭据由 Hana 管理；App 不自动发布论文或推送 Git。
