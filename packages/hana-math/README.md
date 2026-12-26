# Hana Math 使用说明

Hana Math 是运行在 Hana App v2 中的数学研究和论文写作系统。Main 围绕原题设立课题（Objective），同一课题的研究员可以分头探索，随时交流。候选证明经过独立核验、登记和回读后，全项目都能引用相应的命题。

## 开始研究

1. 在 Math 设置中配置 Main 和 Verifier。精炼和论文使用各自的角色。限时研究使用的 Worker 可在「研究员 Worker」右上角点「限时研究」编辑。
2. 在「研究员 Worker」点「＋」从模板新建，或点已有头像编辑、复制。填写唯一的罗马名、职责、模型和每次运行的点数（Cost）。点编辑器中的头像可更换图片。显示名只用于界面，可以重复。复制得到一个独立身份，不会继承原来的任务、私人笔记和项目授权。也可以请设置中确认的 Director 用 `math_researcher create` 按罗马名和所选模型新建并保存。可用 `avatarFileId` 指定当前会话的 PNG、JPEG 或 WebP 头像附件，最大 512 KiB。默认沿用 Worker 模板，每次运行 1 点。保存结果不明时，用 `math_researcher check` 按原名核对。新建不授予项目权限。Director 可用 `check` 返回的 `revision` 作为 `expectedRevision`，用 `update` 仅提交要改的字段，或用 `retire` 退役。退役须等任务结算完毕，会从所有项目名单中移除该研究员，保留历史档案和罗马名。
3. 选定原题、名单和同时在用的点数上限（Capacity）。例如 Iris 每次用 1 点，Rowan 每次用 2 点。额度设为 2 时，可以同时派两位各用 1 点的研究员，也可以单独派 Rowan。余额不足时本次派工明确失败，没有排队。结清后由 Main 重新判断。
4. 你可以请已在设置中确认的 Director 按指定名单建项，例如「请把这道题交给 Iris 和 Rowan，总共 3 点，建好就开始」。Director 经 `math_project create` 提交 `problem`、`researchers` 和 `capacity`。默认创建后启动。返回 `queued` 说明已入队，可凭 `projectId` 跟进。
5. 还没选好成员时，请普通助手先用 `startGoal: false` 建项。在「研究员 Worker」点「项目授权」选择成员和额度，或让经核实的 Director 按当前版本用 `math_staffing` 保存授权。项目准备好且还没有 Goal 时，用 `math_goal start` 明确授权启动。保存名单本身不派工。明确的空名单允许 Main 单独研究，未提供名单不会开放人员池。

## 调整研究工作

- **派工与指导。** Main 用 `main_objective` 新建或修订课题，`team assign` 一次派遣多人。所有成员得到同一陈述；个人建议只发给指定成员。Main 可以追加指导、换任 Leader 或调动成员。转组须先等原委派结清，再以新会话加入。
- **项目笔记。** Main 把各条路线放在一起，写下团队对原题的整体理解、已经确立的结论，以及哪些尚待证明的想法有数学依据。下次接手时，Main 和成员都能从这里读起。具体课题的共识和难点由 Leader 维护在课题笔记里。
- **持续研究。** 成员可以多次送审和修订，首条 Fact 不结束委派。待机只停止自主续研，仍占用点数；新消息能唤醒待机成员。Leader 在待机中仍能更新课题笔记和汇报。Leader 离开后须由 Main 明确另任。
- **撤回与停止。** Main 使用 `team withdraw` 撤回一人，或 `team disband` 撤回全组。课题材料保留。Director 或普通外部助手可用 `math_project stop` 指定研究员，或用 `math_goal stop` 停止整个项目的调度。默认等在途回复和核验收尾，结清后才退点。

## 初始化与恢复

- **Main 停在工具配置时。** 用 `math_project status` 加 `projectId` 查看 `main.failurePhase`、`main.toolSelectionFailure` 和 `startup.state`。`APP_HOST_ERROR` 本身不能说明哪个工具不可用。先确认原会话是否收到启动消息，不要重复建项。
- **续接同一个项目。** 若原建项任务已确认失败，Main 停在工具配置，且 `startup.state` 为 `not-sent`，外部助手可调用 `math_project resume_setup`，只传 `projectId`。App 会核对原 Main、模型、空闲状态和无工作记录；核对通过后沿用原项目和原稿，向同一个 Main 发送一次原启动消息。启动消息待确认、送达不明、已经发送或已有工作记录时不可续接。原建项任务保留失败记录；若续接曾开始配置，不要重试，用 `status` 查看结果。
- **恢复与换任。** 请 Director 或普通外部助手用 `math_goal resume` 恢复调度，默认沿用现任 Main。Main 的 `goal` 仅支持查看状态和提交结题。只有明确要换任才传 `newMain: true`。若 `status` 显示 `mainHandoff.state` 为 `committed`，Project 已换任，Goal 尚未续上。核对 `workerStopReconciliation.targets` 的原始运行及其他阻塞项后，用普通 `resume` 续办，不再换任。`active` 是调度状态，宿主受理唤醒不代表 Main 已执行。
- **收件不明。** 宿主受理不等于模型已读。若显示 `unsettled`，先核对原会话、任务和未决写入，不要重发。恢复委派需要核实原任务确已结束，由当前 Main 的新调用授权创建替换任务。
- **核验与纠错。** 独立 Verifier 按完整陈述和证明核验，引用的前件只交付正式陈述。核验中断不算数学退稿。新 Fact 只广播给同题其他成员，Main 接收 Leader 报告和重要状态变化。笔记、研究判断和文献线索不是已验事实。
- **原有资料。** 旧版研究项目不参与本版运行或挂载。与其关联的研究视野条目不再列出。独立灵感、野望、人员档案、授权与已有论文文件保留，不删除旧文件。
- **共享偏好。** 在普通聊天用 `math_project operator_read` 查看，`operator_save` 更新本人愿意跨聊天共享的称呼、语言、时区、通知和 USD 告警线；传 `null` 清除一项。不要填密码、联系方式或其他敏感信息。显式 `operatorProfile` 优先，否则新项目复制当时的答案；旧项目不回填。偏好不会扩大项目名单或授权额度。

## 切换研究模式

在任一普通助手或 Director 会话中说“把这个项目切换到钻研攻坚模式”或“恢复默认模式”。助手用 `math_project` 修改指定项目。建项时也可在 `create` 中指定 `researchMode`。新项目未指定时使用 `default`。

```json
{"action":"set_research_mode","projectId":"project-example-001","researchMode":"focused"}
```

- **默认模式** `default`：允许多条有希望的路线并行，收起已经过时或被替代的分支。
- **钻研攻坚** `focused`：Main 选择最可能推进主目标的方向，让研究员从不同角度攻克同一障碍。按当前攻坚目标衡量每条事实的价值，主动剪掉相对低价值的事实，既可单条剪枝，也可成组剪枝。新证据不支持原路线时，Main 重新选路。

用 `math_project status` 或看板总览查看已保存的模式。切换保留原 Main 和在途证明。新模式下系统按变化通知 Main，已到期的审查仍需完成。暂停的项目不会因此启动。直接给出的研究建议不修改项目设置。

每 30 分钟检查派工与进展，每 4 小时复审策略。两者重合时只做策略审查。归档不表示数学结论有误；切回默认模式不会自动恢复归档成果。

## Worker 如何取材料

**按身份静态注册工具。** 五组工具分别注册 Main 与 Worker 的说明、动作和参数。

| 能力 | Main | Worker |
|---|---|---|
| 课题 | `main_objective` | `worker_objective` |
| 项目笔记 | `main_project_notes` | `worker_project_notes` |
| 课题笔记 | `main_objective_notes` | `worker_objective_notes` |
| 组内交流 | `main_objective_memory` | `worker_objective_memory` |
| 证明图 | `main_fact_graph` | `worker_fact_graph` |

Leader 仅用 `leader_objective_notes` 替换 `worker_objective_notes`，并增加 `objective_report`，其余沿用 Worker 的工具名。Refiner 使用 `refiner_fact_graph` 查询证明图。调用时仍核实绑定和当前职务。

Worker 在首条消息中收到课题、成员、Leader、个人指导和课题笔记或读取位置。用 `worker_objective get` 重读当前委派的课题，`worker_objective_memory` 查看本题交流，无需传课题编号。Main 按编号查阅课题。本人本次委派中的长退稿可通过 `math_material_read` 按回执路径分段读取。挂载资料只读，不能把外部编号当作本项目的证明前件。

限时研究由 `math_research run` 发起，最长 900 秒。Main 在规划轮给出委托，Worker 在接题时收到原文。正常流程以一次总结结束，区分未解决的问题和已验事实。

内部研究用英文和 TeX，原题和直接引文保持原样。独立 Verifier 的问题分类为 `incorrect`、`incomplete` 或 `unresolved`，也可以不填。没有分类时仍应查看实际问题和修订建议。核验不通过的候选不会成为已验事实。

`fact_search` 查找已验命题。Main 和 Worker 使用 `fact_get`，传 `factId` 默认读取陈述，还可读取证明（`section: "proofs"` 列出各版，指定 `proofId` 读取某一版）。普通项目的 Verifier 直接阅读候选命题与证明，须核对列出的直接前件。`verifier_fact_get` 可按编号查阅本项目已验命题的正式陈述，不提供证明正文。收到 `nextCursor` 时保持原查询，按下一页位置读完。换版后从头读，不混拼两版。

**模板更新。** 旧实例有自定义指令或 Skill 时，先在角色详情对照差异，再选择要合并的内容。正在执行的委托沿用本次配置。不要手工修改 Hana 管理的工作区。

## 看进展和结果

- **研究视野。** 普通助手和 Director 都能整理灵感、野望和候选问题，查阅获准成果并准备项目交接。只有当前确认的 Director 能以这个身份署名。新项目的人员授权另行核对。
  - 用「仅待审」筛选提名。可以勾选多条记录比较，在详情中分别查看推演、评价、调查、来源和主张。项目内核验不代表首创；调查和精炼回顾不是证明。「重要变更」供主动查阅，未出现提醒不代表旧证据仍然有效。
  - 在 Hana 对话中确定问题、来源、拟用的罗马名、额度和可选的固定证明。`math_horizons_handoff prepare` 保留交接草稿。`execute` 建项目但不启动。待名单实际获准且项目准备好后，`start` 才可启动。换会话后用 `links` 按候选或项目编号找回 `handoffId`，再用 `check` 查看原交接。
  - 可以从灵感或野望详情导出 Markdown。设置中的 JSON 备份只保存数学档案，不备份项目、助手绑定或待执行动作。可信备份（最多 16 MiB）可恢复到空档案，不改变当前 Director。缺少原始项目时，旧引用不能当作仍然有效的依据。
- **设置。** 普通助手和 Director 都可用 `math_settings get` 查看设置。角色编辑用 `get_role` 和 `save_role`，绑定变更用 `bind_director` 或 `unbind_director`。重复保存同一有效绑定不会换任。如版本冲突，先读取新版本。用 `save_tex` 保存编译器路径，另用 `test_tex` 测试。`backup` 导出研究视野档案；`restore` 从已授权附件恢复到空档案，不恢复助手或任务。
- **实时看板。** 在 Σ「研究看板」看课题、成员、Leader、待机／核验状态和点数。笔记页可查项目笔记、课题笔记与组内交流。图中点开命题可切换查看各证明和前件。实时图按当前采用的证明连边，保存的快照固定当时版本。
- **查阅已结束的项目。** 在 Σ 的「切换项目」栏选择本版项目，可只读查看总览、事实图、笔记和组内交流。归档 Main 会话或让研究员退役不等于删除项目。查阅不会唤醒会话或恢复研究。已取消展示、已删除 Main 会话或缺少共享目录的项目不会列入切换栏。
- **结束后。** 无活动项目时，Σ 可显示最近一次可信的终态快照或获准展示的已保存结果。快照标明项目和结束时间，正常重启后可读回。无法确认状态或授权时显示不可用。
- **跨会话管理。** 普通外部助手和 Director 可以查阅项目、管理 Goal、生成报告或跟踪看板。宿主的 `app/sessions.read` 权限允许跨归属读取会话。Hana Math 在这里仅查询当前调用会话的身份，不请求聊天历史。未授权时，外部助手不能管理项目。查看 Σ 看板不需要打开原建项会话。能查项目不代表能扩大名单。限时研究仍由原发起会话管理。
- **跨重启跟踪。** 更换 Main 保留原项目的跟踪选择。使用 `math_project dashboard_follow` 或 `dashboard_unfollow` 时只传 `projectId`。通过 `resume_setup` 续接原 Main 后仍须显式授权 Σ，原任务保留失败记录。授权不启动、停止或恢复研究。无活动项目且无优先的可信终态快照时，才会显示「当前已保存结果」，请核对读取时间。
- **文档预览。** 普通助手或 Director 可在宿主已授权的当前 `.hanamathboard` 预览中绑定项目，不限建项聊天。每次绑定最多 15 分钟。`dashboard_snapshot` 导出的 `.hanamathgraph` 是不刷新的事实图；在 Σ 选择「导入快照」即可查看，选择「返回实时看板」恢复跟踪。`graph` 导出的交互 HTML 只含索引和依赖，超出图上限（4096 条事实、32768 条边）时拒绝，不返回残图；Σ 实时看板面对大型事实图（如 3157 条事实、8616 条边）会自动分页拉取索引并在点击节点时按需读取证明，不提高 IPC 额度。`dashboard_overview` 可在聊天中读一次总览。
- **提前准备精炼。** 主线研究期间，可对固定的独立成果调用 `math_proof_refinement plan_save`，保存基线、精炼目标和预算。`plan_get` 按 `planId` 查看。主线暂停或结束且 Worker 空闲后，用 `plan_start` 启动同一份计划；若基线已失效或换版，重新选择成果。保存计划本身不占分支名额。 精炼 Worker 既受任务人数上限约束，也占用所属项目的点数。用 `manage_proof_artifact get` 读取固定证明版本，超页时保持版本和详情选项继续读。已收到 `nextRead` 后不要重复写入。
- **精炼接续。** 论文提案授权后，可用 `math_paper list_proposals` 查看 `refinementLink`。创建中断或 Refiner 明确拒收时，用相同的 `paperId` 和 `proposalId` 重试 `authorize_proposal`，无需再次授权。若显示 `kickoff_unconfirmed`，先查已绑定的 Refiner 和原任务，不要重建。确认没有投递且任务可继续时，可对原任务明确执行 `decide_refinement_review` 的 `continue`。唤醒被受理不表示证明已经完成。
- **查证明。** 外部助手用 `math_project result` 获取事实摘要或按 `factId` 取完整证明附件。结题可以选多条已验命题。系统固定当时采用的证明及其依赖。只有具备覆盖依据才是正式原题证明；其余以独立成果保存，可交给论文工作室。

## 进展报告

外部助手用 `summary` 生成报告；用 `summary_status` 查看，`summary_result` 取回，`summary_stop` 停止。已验结论、未核验的研究判断和运行异常分开呈现。发布前发现采用的事实被撤销或修改时拒绝发布。

干净完成的报告可取 Markdown 和离线 HTML。若 HTML 需要外部资源，则保留 Markdown 并说明未附 HTML 的原因。PDF 可在原创建会话把该 HTML 交给 Host 的 `office_html-to-pdf`，关闭 JavaScript。它与论文的 TeX 编译分开。

## 论文（Paper Studio）

Paper Studio 是独立于源研究项目的论文出版板块，**开放给任意 Hana 助手使用**（不限源研究项目的原始创建会话，源项目严格只读，支持单项目或多项目合并挂载）。

1. **前置配置**：在 Math 设置的「论文角色」分组中保存 5 个角色模型（`paper-editor`、`paper-writer`、`paper-referee`、`paper-citation`、`paper-reader`），并在「LaTeX 编译」确认本机 `pdflatex`。
2. **任意助手一键开启**：使用 `math_paper` 工具（内置 Skill `paper-studio`）：
   - `role_status`：检查 5 个论文角色配置是否就绪；
   - `list_sources` / `inspect_source`：跨会话只读浏览本版项目、结题所选的 `completionFactIds` 与终端候选事实。旧项目不能挂到新稿；
   - `create`：挂载 1..N 个源项目（`title` 与 `brief` 均可选，已完成项目自动继承 `completionFactIds`），自动在首页打开可见的 `paper-editor` 主编会话并按 6 阶段工作流自主推进（Stage 0 Matlas/联网文献建池 → Stage 1 原地纯陈述骨架 → Stage 2 主体证明 → Stage 3 后置引言与摘要 → Stage 4 盲审与引文终审 → `v1 READY` 交付 + 非阻塞 `Reader` 冷读体检单）；
   - `status` / `list` / `resume`：查看各版本编译、盲审、冷读体检与引文状态、恢复或续推主编会话，或在独立的**「论文工作室」**页面切换版本、预览 PDF 与保存 `main.pdf` / `arxiv-source.zip`。从 Hana 导航或 Σ「研究看板」的同名按钮均可进入；
   - `polish`（或在主编会话内由 `paper-editor` 调用 `paper_dispatch start_polish`）：用户看完 `vN` 与 Reader 体检单后自主决定是否基于已冻结的 `READY` 版本分叉 `v2, v3...` 做受指导重构或精修（`theme: "structure" | "prose" | "custom"`，可选 `revisionScope: "math" | "citation_only" | "prose_only"` 按改动范围分级回检），通过门禁后晋升 `currentVersion` 并附新版 Reader 反馈；
   - `deliver` / `archive`：单动作交付 `main.pdf` + `arxiv-source.zip` + `DELIVERY_MANIFEST.md`，或归档论文工作区。

直接从项目建稿时，系统也会固定主定理及其全部前件的证明版本。后续换证不会改变稿件来源。如果撤销了稿件所用的证明，工作室会提醒复核；只采用同一命题其他有效证明的稿件不受影响。历史稿件保留原文。

交付时按正文、参考文献表和随源码分发的文献核对台账。已经弃用的失败调查留在台账里作提示。正文中仍有错引或分发材料仍含虚构条目时，版本标为 DRAFT。引文审计依据源文献和引用语境，独立的结构介绍段可以复用上次审计。完整稿件改动后仍须重新编译。

外部助手可通过 `math_project finalize` 记录主结果目标事实，或用 `math_project summary` 生成进展报告；所有论文起草、修订、引文核验、盲审、TeX 编译与交付均统一走 `math_paper`（Paper Studio）。引文核验、数学审稿和 TeX 编译各有独立证据；App 不负责外部投稿或推送 Git。

## 排查

- **宿主任务记录。** 事实和看板读取完成后，系统只回收已结算、资源已释放且审计已保存的无交付临时任务。宿主不支持回收或结果未确认时，记录可能保留。不能仅凭任务记录仍在就判断研究没有停止。
- **运行目录配额。** macOS arm64 上，App 对满足结算条件的新一次性 Core 交换自动释放临时目录。旧目录、复用槽、失败或状态未明的调用不按名称或时间清理。普通助手或 Director 调用 `math_project ipc_usage` 时传 `projectId`，查看整个 App 的交换目录余量；不回收目录，也不读取或清理原稿、事实图和报告。达到上限时，换项目或重试不能腾出空间。
- **诊断与修复。** Main 用 `team status` 查看人员与占点，外部管理者用 `math_project doctor` 只读诊断。研究员受理后立即失败时，创建者可查看 `runs[].sessionFailure` 中可确认的错误码、阶段和发送状态。没有这项记录时，不据此推断模型已开始工作。`unknown` 不能证明任务已结束。`reconcile_runs` 的 `inspect` 只读。明确需要修复时才执行 `apply` 或指定 `projectId`、`researcher` 和 `runId` 的 `recheck`；这些操作可能取消调度、终止原会话或结清失败任务。
- 真实研究数据只走授权接口。模型凭据由 Hana 管理；App 不自动发布论文或推送 Git。
