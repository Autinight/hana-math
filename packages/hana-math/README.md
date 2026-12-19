# Hana Math 使用说明

Hana Math 是运行在 Hana App v2 中的数学研究和论文写作系统。一个持久项目有一份原题、一个统筹研究的 Main 和一张事实图。你可以指定不同研究员来处理小目标，遇到困难时换题或下钻。候选证明经过独立核验、登记和回读后才能被后续工作引用。

## 开始研究

1. 在 Math 设置中配置 Main 和 Verifier。要用探索、精炼或论文功能，再核对相应角色的模型。限时研究和旧槽位项目沿用原来的 Worker，可在「研究员 Worker」右上角点「限时与旧项目」编辑。
2. 在「研究员 Worker」点「＋」从模板新建，或点已有头像编辑、复制。填写唯一的罗马名、职责、模型和每次运行的点数（Cost）。点编辑器中的头像可更换图片。显示名只用于界面，可以重复。复制得到一个独立身份，不会继承原来的任务、私人笔记和项目授权。也可以请设置中确认的 Director 用 `math_researcher create` 按罗马名和所选模型新建并保存。可用 `avatarFileId` 指定当前会话的 PNG、JPEG 或 WebP 头像附件，最大 512 KiB。默认沿用 Worker 模板，每次运行 1 点。保存结果不明时，用 `math_researcher check` 按原名核对。新建不授予项目权限。Director 可用 `check` 返回的 `revision` 作为 `expectedRevision`，用 `update` 仅提交要改的字段，或用 `retire` 退役。退役须等任务结算完毕，会从所有项目名单中移除该研究员，保留历史档案和罗马名。
3. 选定原题、名单和同时在用的点数上限（Capacity）。例如 Iris 每次用 1 点，Rowan 每次用 2 点。额度设为 2 时，可以同时派两位各用 1 点的研究员，也可以单独派 Rowan。余额不足时本次派工明确失败，没有排队。结清后由 Main 重新判断。
4. 你可以请已在设置中确认的 Director 按指定名单建项，例如「请把这道题交给 Iris 和 Rowan，总共 3 点，建好就开始」。Director 经 `math_project create` 提交 `problem`、`researchers` 和 `capacity`。默认创建后启动。返回 `queued` 说明已入队，可凭 `projectId` 跟进。
5. 还没选好成员时，请普通助手先用 `startGoal: false` 建项。在「研究员 Worker」点「项目授权」选择成员和额度，或让经核实的 Director 按当前版本用 `math_staffing` 保存授权。项目准备好且还没有 Goal 时，用 `math_goal start` 明确授权启动。保存名单本身不派工。明确的空名单允许 Main 单独研究，未提供名单不会开放人员池。

## 调整研究工作

- **派工与指导。** Main 在 `math_team_main status` 中看到获准的罗马名、职责、点数和状态。`spawn` 一次提交完整委托。只补充建议时用 `steer` 加 `guidance`。换题时用 `reassign: true` 并写完整新题。切换未确认时仍认原题。
- **暂停与停止。** `math_goal pause` 暂停调度，在途研究继续。停接新任务只影响以后的派工。Main 要停一人须指名并带本次停止凭据，要全停须明确 `all: true`。外部管理者用 `math_project stop` 时，附 `researcher` 只停该人，省略则停这个项目的全部 Worker。`math_goal stop` 另会停止调度。看板分别显示请求、送达和清理结果。
- **进展与休息。** 已验事实与交卷分开通知。Main 可以自然结束一次回复，未处理的定期审查继续保留。出现故障时先看状态和原请求，避免重复启动。

- **Main 初始化停在工具配置时。** 在任一普通助手或 Director 会话中用 `math_project status` 加 `projectId` 查看 `main.failurePhase`、`main.toolSelectionFailure`（新版失败可提供）和 `startup.state`。`APP_HOST_ERROR` 本身不能说明哪个工具不可用。Hana 1.6.7 存在工具集合正确但顺序回执不一致的情形；App 只针对这个确切错误重新配置，并在独立读回工具前不发送启动消息。其他错误保留原状。
- **续接同一个项目。** 若原建项任务已确认失败，Main 停在工具配置，且 `startup.state` 为 `not-sent`，外部助手可调用 `math_project resume_setup`，只传 `projectId`。App 会核对原 Main、模型、空闲状态和无工作记录；核对通过后沿用原项目和原稿，向同一个 Main 发送一次原启动消息。启动消息待确认、送达不明、已经发送或已有工作记录时不可续接。原建项任务保留失败记录；若续接曾开始配置，不要重试，用 `status` 查看结果。
- **恢复与换任。** 普通 `math_goal resume` 沿用现任 Main。只有明确要换任才传 `newMain: true`。若 `status` 显示 `mainHandoff.state` 为 `committed`，Project 已换任，Goal 尚未续上。核对 `workerStopReconciliation.targets` 的原始运行及其他阻塞项后，用普通 `resume` 续办，不再换任。`active` 是调度状态，宿主受理唤醒不代表 Main 已执行。
- **换任后的审查中断。** `math_goal status` 中的 `mainDelivery` 区分受理未决（`unsettled`）和已受理后发生的会话中断（`interrupted`）。`recovery: "new-main"` 表示已停止的旧代审查可以请求换任，还需现场核对原 Main 空闲、消息队列为空和原范围 Worker 已结清。外部操作者使用原项目 ID 执行 `math_goal(action: "resume", newMain: true)`，不重设预算。若交接已提交，只用普通 `resume` 续接同一候选。消息受理不代表审查完成，未确认的 Beat 由新 Main 审查后再确认。首次唤醒或受理不明时不要重发。
- **探索。** 新 Main 通过 `math_team_explore` 咨询只读 Explorer，旧 Main 沿用 `math_explore`。Explorer 可以查阅可见的事实、子目标、共享笔记、挂载资料和文献。探索建议需要独立的证明和核验。
- **私池按单条 Fact 结清。** 送审后，系统收妥已受理的操作便启动独立核验，不等 Worker 写完结束语。退稿可在原会话修正。首条 Fact 登记并回读确认后，本次运行不再续答或另行交卷，完成清理才退点。是否解决原题、是否继续派工由 Main 判断。重启后按原任务核对，未确认时查 `status` 和 `doctor`。
- **旧槽位项目。** 保留原有姓名、槽位和委托。Main 用 `math_assign` 保存，`math_project_main start` 启动，按需查 `worker_models`。外部助手在 `math_legacy_workers` 中操作 `configure_workers`、`stop` 和 `recheck`。旧项目最多七个槽位。这个限制不适用于私有池。
- **下钻子项目。** 显式选择父题授权内的一部分人员，父子项目共用点数。新增父题成员不会扩大子题名单。一个母项目最多同时下钻三个子项目，深度一层。历史累计达到 25 个只提示，已结束的项目不占并发名额。
- **共享偏好。** 在普通聊天用 `math_project operator_read` 查看，`operator_save` 更新本人愿意跨聊天共享的称呼、语言、时区、通知、USD 告警线和旧版名册偏好；传 `null` 清除一项。不要填密码、联系方式或其他敏感信息。显式 `operatorProfile` 优先，否则新项目复制当时的答案；旧项目不回填。偏好不会扩大项目名单或授权额度。

## 切换研究模式

在任一普通助手或 Director 会话中说“把这个项目切换到钻研攻坚模式”或“恢复默认模式”。助手用 `math_project` 修改指定项目。建项时也可在 `create` 中指定 `researchMode`。未指定的项目和旧项目使用 `default`。

```json
{"action":"set_research_mode","projectId":"project-example-001","researchMode":"focused"}
```

- **默认模式** `default`：允许多条有希望的路线并行，收起已经过时或被替代的分支。
- **钻研攻坚** `focused`：Main 选择最可能推进主目标的方向，让研究员从不同角度攻克同一障碍。按当前攻坚目标衡量每条事实的价值，主动剪掉相对低价值的事实，既可单条剪枝，也可成组剪枝。新证据不支持原路线时，Main 重新选路。

用 `math_project status` 或看板总览查看已保存的模式。切换保留原 Main 和在途证明。新模式下系统按变化通知 Main，已到期的审查仍需完成。暂停的项目不会因此启动。直接给出的研究建议不修改项目设置。

每 30 分钟检查派工和近期进展，每 4 小时重新比较路线。两种模式都从事实图末端预览剪枝，保护其他证明仍在引用的前件。归档不是撤销，切回默认模式不会自动恢复已归档的事实。

## Worker 如何取材料

私有研究员从第一条消息看到完整委托。需要复查时，普通 Worker 用 `math_worker_context` 查看派工、指导、术语或指定提交的核验意见。`math_material_read` 只提供当前会话获准的材料。`math_local_memory` 保存个人笔记，`gm_search` 搜索共享笔记，`gm_get` 按编号读回。精炼分支和限时研究有各自的工具与笔记范围。

限时研究由 `math_research run` 发起，最长 900 秒。Main 在规划轮选定一份任务。Worker 最多研究三轮，成功交卷后不再开新轮。正常流程以一次总结结束，保留完整交卷、未解决的问题和已验事实。

内部研究用英文和 TeX，原题和直接引文保持原样。独立 Verifier 的问题分类为 `incorrect`、`incomplete` 或 `unresolved`，也可以不填。没有分类时仍应查看实际问题和修订建议。核验不通过的候选不会成为已验事实。

`fact_search` 按主题返回命题和完整编号。用 `fact_get` 直读 `fact_id`，短文整篇返回，长文首调就有正文。后续保持同一编号并传回 `nextCursor`，直至为空。按字节区间依次拼接 `markdownFragment`。其他列表和长文也要按各自的下一页位置读完。换版后从头读，不能混拼两次的内容。

**模板更新。** 旧实例有自定义指令或 Skill 时，先在角色详情对照差异，再选择要合并的内容。正在执行的委托沿用本次配置。不要手工修改 Hana 管理的工作区。

## 看进展和结果

- **研究视野。** 普通助手和 Director 都能整理灵感、野望和候选问题，联系 Main 并查阅获准成果。对话答复回到原请求会话。只有当前确认的 Director 能以这个身份署名。新项目的人员授权另行核对。
  - Main 专注推进当前 Goal。若取得可能比解决原问题本身更有价值的重大研究发现，应主动提名。研究途中，那些可能在其他问题中发挥作用的结果、方法与构造，以及值得独立探究的新问题，也可随手提名，以免随着主线推进而被遗忘。
  - 新 Main 通过 `math_team_main`、旧 Main 通过 `math_project_main` 的 `horizons_nominate` 把提名记入研究视野的全局档案，不必等待审阅。提交只需正文和重试键，无需先有 Fact、Goal 或 Director。重复提交同一内容请沿用原键。只有当前版本标明 `shared: true` 的灵感和野望摘要可供各项目 Main 检索；这不会共享历史、来源字段或证明。
  - 用「仅待审」筛选提名。可以勾选多条记录比较，在详情中分别查看推演、评价、调查、来源和主张。项目内核验不代表首创；调查和精炼回顾不是证明。「重要变更」供主动查阅，未出现提醒不代表旧证据仍然有效。
  - 在 Hana 对话中确定问题、来源、拟用的罗马名、额度和可选的固定证明。`math_horizons_handoff prepare` 保留交接草稿。`execute` 建项目但不启动。待名单实际获准且项目准备好后，`start` 才可启动。换会话后用 `links` 按候选或项目编号找回 `handoffId`，再用 `check` 查看原交接。
  - 可以从灵感或野望详情导出 Markdown。设置中的 JSON 备份只保存数学档案，不备份项目、助手绑定或待执行动作。可信备份（最多 16 MiB）可恢复到空档案，不改变当前 Director。缺少原始项目时，旧引用不能当作仍然有效的依据。
- **设置。** 普通助手和 Director 都可用 `math_settings get` 查看设置。角色编辑用 `get_role` 和 `save_role`，绑定变更用 `bind_director` 或 `unbind_director`。重复保存有效的同一绑定不会换任或取消回信。如版本冲突，先读取新版本。用 `save_tex` 保存编译器路径，另用 `test_tex` 测试。`backup` 导出研究视野档案；`restore` 从已授权附件恢复到空档案，不恢复助手或任务。
- **实时看板。** 在主窗口打开与 Code 同级的 Σ「研究看板」。有获准展示的活动项目时，自动跟踪其总览、事实图和共享记忆；不必打开文件或手动绑定。页面隐藏时暂停刷新，重开时重新选项目。在总览中点击研究员的子目标可定位到事实图；在图中选择节点可查看证明和前驱，窄窗口用「返回事实图」回到原图。核验记录有对应事实时也可点到证明。
- **查阅历史项目。** 有多个可查看的项目时，在 Σ 的「切换项目」栏选择历史项目，可只读查看总览、事实图和共享记忆。归档 Main 会话或让研究员退役不等于删除项目。查阅不会唤醒会话或恢复研究。已取消展示、已删除 Main 会话或缺少共享目录的项目不会列入切换栏。
- **结束后。** 无活动项目时，Σ 可显示最近一次可信的终态快照或获准展示的已保存结果。快照标明项目和结束时间，正常重启后可读回。无法确认状态或授权时显示不可用。
- **跨会话管理。** 普通外部助手和 Director 可以查阅项目、管理 Goal、生成报告或跟踪看板。宿主的 `app/sessions.read` 权限允许跨归属读取会话。Hana Math 在这里仅查询当前调用会话的身份，不请求聊天历史。未授权时，外部助手不能管理项目。查看 Σ 看板不需要打开原建项会话。能查项目不代表能扩大名单。限时研究仍由原发起会话管理。
- **跨重启跟踪。** 更换 Main 保留原项目的跟踪选择。使用 `math_project dashboard_follow` 或 `dashboard_unfollow` 时只传 `projectId`。通过 `resume_setup` 续接原 Main 后仍须显式授权 Σ，原任务保留失败记录。授权不启动、停止或恢复研究。无活动项目且无优先的可信终态快照时，才会显示「当前已保存结果」，请核对读取时间。
- **文档预览。** 普通助手或 Director 可在宿主已授权的当前 `.hanamathboard` 预览中绑定项目，不限建项聊天。每次绑定最多 15 分钟。`dashboard_snapshot` 导出的 `.hanamathgraph` 是不刷新的事实图；在 Σ 选择「导入快照」即可查看，选择「返回实时看板」恢复跟踪。`graph` 导出的交互 HTML 只含索引和依赖，超出图上限（4096 条事实、32768 条边）时拒绝，不返回残图；Σ 实时看板面对大型事实图（如 3157 条事实、8616 条边）会自动分页拉取索引并在点击节点时按需读取证明，不提高 IPC 额度。`dashboard_overview` 可在聊天中读一次总览。
- **提前准备精炼。** 主线研究期间，可对固定的独立成果调用 `math_proof_refinement plan_save`，保存基线、精炼目标和预算。`plan_get` 按 `planId` 查看。主线暂停或结束且 Worker 空闲后，用 `plan_start` 启动同一份计划；若基线已失效或换版，重新选择成果。保存计划本身不占分支名额。 精炼 Worker 既受任务人数上限约束，也占用所属项目的点数。用 `manage_proof_artifact get` 读取固定证明版本，超页时保持版本和详情选项继续读。已收到 `nextRead` 后不要重复写入。
- **精炼接续。** 论文提案授权后，可用 `math_paper list_proposals` 查看 `refinementLink`。创建中断或 Refiner 明确拒收时，用相同的 `paperId` 和 `proposalId` 重试 `authorize_proposal`，无需再次授权。若显示 `kickoff_unconfirmed`，先查已绑定的 Refiner 和原任务，不要重建。确认没有投递且任务可继续时，可对原任务明确执行 `decide_refinement_review` 的 `continue`。唤醒被受理不表示证明已经完成。
- **查证明。** 绑定的 Main、Worker、Explorer 和 Refiner 可用 `fact_get` 读取各自范围内的事实，长证明按上文分段读取。外部助手用 `math_project result`，Main 在各自的项目工具中用 `result`。指定 `factId` 取完整证明附件。无编号时返回一页摘要，沿 `nextCursor` 续读，图变化后从头读。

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
- 用 `doctor` 只读诊断。新 Main 用 `math_team_main`，旧 Main 用 `math_project_main`，外部管理者用 `math_project`。`unknown` 不能证明任务已经结束。
- **异常修复。** 正常结清以外的修复须有明确操作意图。新项目由外部管理者通过 `math_project recheck` 指定 `projectId`、`researcher` 和 `runId`。旧项目通过 `math_legacy_workers recheck` 指定原槽位。`reconcile_runs` 的 `inspect` 只读，`apply` 和 `recheck` 可能取消调度、终止原会话或结清失败任务。
- 真实研究数据只走授权接口。模型凭据由 Hana 管理；App 不自动发布论文或推送 Git。
