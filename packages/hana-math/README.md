# Hana Math 使用说明

[建项](#开始研究) · [暂停或停止](#调整研究工作) · [恢复或换任](#初始化与恢复) · [研究库](#研究库) · [看板与证明](#看进展和结果) · [报告](#进展报告) · [代际评估](#代际健康评估) · [精炼](#精炼证明) · [研究视野](#研究视野) · [论文](#论文工作室) · [排查](#排查)

## 开始研究

在 Math 设置中为 Main 和 Verifier 选择模型。在「研究员 Worker」点「＋」从模板新建研究员，填写唯一的罗马名、职责、模型和每次占用的点数（Cost）。在设置里确认 Director 后，就可以把原题和要求一起发给它。

> 请把这道题交给 Iris 和 Rowan，同时最多用 3 点，建好项目后开始研究。

- **已经选好成员**。Director 用 `math_project create` 提交原题、罗马名列表和并发上限（Capacity）。默认建好就启动。`queued` 表示已入队，保存 `projectId` 方便跟进。
- **稍后再选**。请普通助手先建项，指定 `startGoal: false`。在「研究员 Worker → 项目授权」设置名单和额度，也可请 Director 用 `math_staffing` 保存。项目就绪且尚无 Goal 时，明确要求启动，助手用 `math_goal start` 并传 `authorized: true`。空名单 `[]` 允许 Main 单独研究，未选名单时不会自动开放人员池。
- **只想限时试一试**。请助手用 `math_research run` 发起，最长 900 秒。可在「研究员 Worker」右上角配置「限时研究」。此类任务由发起会话管理。

**点数按同时在用的任务计算。** Iris 占 1 点、Rowan 占 2 点时，两人并行要 3 点。额度只有 2 点就得分批派工。余额不足时派工失败，结清后由 Main 重新安排。待机仍占点，收到消息后可以继续。

## 调整研究工作

Main 围绕原题设立课题，给同组成员同一份陈述，分别发送个人指导。研究员可以多次送审，首条命题通过核验后仍可继续研究。

| 你想做什么 | 请谁做 | 会发生什么 |
|---|---|---|
| 换组长 | Main | 用 `team set_leader` 指定 `objectiveId` 和 `leader`。新组长正在回复时，写笔记和汇报的工具在下一轮生效。原组长离开后需另行指定。 |
| 转组 | Main | `team transfer` 撤回原委派，再用新会话派往目标课题。若原工作仍在收尾，等成员空闲后按返回的 `whenAvailable` 调用 `team assign`。 |
| 撤回成员或解散小组 | Main | 用 `team withdraw` 或 `team disband`。课题材料保留。 |
| 暂停派工 | Director 或普通外部助手 | `math_goal pause` 暂停调度，已开始的工作可以继续。 |
| 只停研究员 | Director 或普通外部助手 | `math_project stop` 指定 `researcher` 停一人，省略会请求停止本项目全部研究员。Goal 仍可调度。 |
| 停止整个项目 | Director 或普通外部助手 | `math_goal stop` 停调度并要求研究员收尾，结清后退点。 |
| 恢复调度 | Director 或普通外部助手 | `math_goal resume` 默认沿用现任 Main。 |

Main 对 Goal 只能查状态和提交结题。跨聊天管理需要宿主授予 `app/sessions.read`，App 用它确认调用会话身份，不读取聊天历史。项目人员授权另行核对。

## 初始化与恢复

请助手带上同一个 `projectId` 查 `math_project status` 和 `math_goal status`，先确认项目停在哪一步。

| 看到的情况 | 下一步 |
|---|---|
| 建项时报 `APP_HOST_ERROR` | 查看 `main.failurePhase`、`main.toolSelectionFailure` 和 `startup.state`。确认原会话有没有收到启动消息。 |
| 原建项任务已失败，Main 停在工具配置，启动消息为 `not-sent` | 用 `math_project resume_setup`，只传 `projectId`。系统核对原 Main、模型、空闲状态和工作记录后沿用原稿续接。已开始续接就查原任务。 |
| 已有 Goal，重启后未继续 | 核对原运行与未结项，请助手明确恢复。`active` 表示调度状态，实际进展看 Main 回复和派工。 |
| 想更换 Main | 明确要求换任，助手在 `resume` 中加 `newMain: true`。若 `mainHandoff.state` 已为 `committed`，换任已生效，处理阻塞后用普通 `resume`。 |
| 仍占点或状态为 `unsettled` | 按 `workerStopReconciliation.targets` 核对原运行、会话和未决写入，见[排查](#排查)。在投递结果明确前不要重发。 |

## 切换研究模式

告诉 Director 或普通助手「把这个项目切换到钻研攻坚模式」或「恢复默认模式」。建项时可指定 `researchMode`，之后用 `math_project set_research_mode` 修改，从看板总览核实。

- **默认模式**（`default`）允许多条路线并行，收起过时或被替代的分支。
- **钻研攻坚**（`focused`）让成员从不同角度攻克同一障碍。Main 按当前目标筛选成果，证据改变时重新选路。

切换保留现任 Main 和在途证明，暂停中的项目仍暂停。归档保留结论，切回默认模式不会自动恢复归档项。

Main 每 30 分钟检查派工与进展，每 4 小时复审策略，重合时只做策略审查。模型请求失败只结束当轮，团队继续工作。组长的新汇报和定时审查都能唤醒原 Main。若宿主重置了工具，系统会在唤醒前尝试恢复。

## 研究库

想找以前研究过的问题，打开「研究库 → 项目」。输入标题、摘要关键词或 ID 即可筛选目录，按回车搜索全文，包括研究档案与证明。选中一项就能读问题描述、研究档案和相关成果。点完整 ID 可复制。点「打开看板」查看项目，返回时保留检索和阅读位置。

「成果」收录已提取的证明成果（Proof Artifact）。每项标明成果 ID 和来源项目 ID。展开「查看证明」阅读根结论的证明，点「在看板定位」沿提取时的前件检查推导。多个根结论可以分别定位。精炼合并更新原条目，另存产生独立条目。历史版本在看板的「证明成果」中查看。

问题描述默认显示立项原题，成果描述默认显示提取时各根命题的陈述。点「请 Director 改写」或「请 Director 整理」复制请求，粘贴到 Director 会话即可让它改写标题、描述或整理研究档案。整理后点刷新读取。展开原文可对照或恢复原始描述。研究档案和 Main 的项目笔记各自保存。

项目和成果可以分别归档。在「已归档」查阅和恢复。归档只影响日常查找，不改变研究进度或已引用的证明。归档项目的成果仍可独立使用。已归档的成果即使精炼合并也留在归档里。

## 看进展和结果

在 Σ「研究看板」查看课题、成员、待机、核验和占点。想接续研究，先读项目笔记，了解团队对原题的整体认识、已确立的结论和仍待证明的想法。新的发现或见解改变了对原题的理解时，Main 可整篇重写项目笔记。每四小时的战略复盘也会提醒 Main 判断是否需要重写。具体课题的进展见组长维护的课题笔记和组内交流。

### 核对证明

1. 在事实图中点开命题（Fact），查看陈述、各版证明和前件。实时图按当前采用的版本连边。请助手用 `math_project result` 取摘要，指定 `factId` 可取完整证明附件。
2. 区分研究判断与已验命题。Verifier 阅读候选陈述、证明和直接前件的正式陈述。核验中断时，原研究员会收到重提该证明的提示。只有核验通过并成功登记的命题才能引用。模型核验不提供形式化证明。
3. Main 提交结题后，独立核验员判断所选命题能否共同解决原题。仍有缺口时 Main 收到反馈并继续研究。通过后项目结题，系统固定当时的证明版本及依赖。局部结论可单独保存为独立成果。`math_project finalize` 可另选主结果。

### 找回看板

- 在「切换项目」中只读查看已结束的项目。归档 Main 会话或研究员退役后仍可查阅。已取消展示、已删除 Main 会话或缺少共享目录的项目不列出。无活动项目时先看终态快照，再看「当前已保存结果」，请核对项目和时间。
- 需要跨重启跟踪时，使用 `math_project dashboard_follow` 或 `dashboard_unfollow`，只传 `projectId`。换任 Main 保留选择，`resume_setup` 续接后需另行授权 Σ。授权不启动、停止或恢复研究。
- 当前获准的 `.hanamathboard` 预览可绑定项目，单次最多 15 分钟。`dashboard_snapshot` 生成的 `.hanamathgraph` 固定当时的事实图，在 Σ「导入快照」打开，点「返回实时看板」继续跟踪。`graph` 导出的交互 HTML 只有索引和依赖，超限时改用实时看板。

## 进展报告

请外部助手用 `math_project summary` 生成报告。用 `summary_status` 查进展，`summary_result` 取回，明确授权后用 `summary_stop` 停止。报告分开呈现已验命题、研究判断和运行异常。发布前发现所用事实被撤销或修改时，先核对最新成果。

完成后可取 Markdown。HTML 能离线打开时会一并提供，否则会说明原因。需要 PDF 时，可在原创建会话将离线 HTML 交给宿主的 `office_html-to-pdf`，关闭 JavaScript。正式论文走[论文工作室](#论文工作室)。

## 代际健康评估

在 Math 设置里给 Evaluator 选择并保存模型。请已绑定的 Director 使用 `generation-health`，例如「比较这个项目最近三个各 30 条 Fact 的阶段，哪些发现改变了解题方向？还值得沿用现在的思路吗？」

登记序号只用于代际评估。Director 用 `math_evaluation` 查看本代最新序号和评估区间，Evaluator 按序号查阅历史。研究团队始终通过 Fact ID 查阅和引用命题。

每个世代从 1 开始为新登记的 Fact 编号。升级前已有的 Fact 和继承的成果都计入起点。补充证明、换证、剪枝和换任 Main 不增加编号。

| 交给 Director 的任务 | 评估范围 |
|---|---|
| GHI-30 | 最近 30 条 |
| GHI-90 | 最近 90 条，分成三个独立窗口 |
| GHI-Trend | 从指定起点每 30 条评估一次，末尾不足 30 条的部分单列 |
| 自选区间 | `assess` 指定 `projectId` 和 `startSeq`，可选 `endSeq`。包含两端，省略终点时取委派时的最新序号 |

按 [GHI v1.0](roles/evaluator/skills/ghi-scoring/SKILL.md)，Evaluator 独立阅读连续 30 条 Fact 的陈述和证明，对照此前的知识，判断团队新获得了哪些数学能力。整个窗口给出一个 0–100 的整数分，附代表性 Fact、理由与局限。其他长度的区间只做定性评估。

Director 凭 `reportId` 用 `status` 看进度、`read` 读报告，比较连续窗口后判断趋势。后续登记不会改变已选区间。相同区间、模型配置和评分版本可复用已有评估。评估不会自动换代。

## 精炼证明

在 Math 设置中配置精炼角色。请助手用 `math_proof_refinement plan_save` 保存独立成果的基线、精炼目标和预算，凭 `planId` 用 `plan_get` 查看。保存计划不占分支名额。

主线暂停或结束且研究员空闲后，用 `plan_start` 开始。精炼同时受分支人数和项目点数限制。基线失效或换版后重新选择。用 `manage_proof_artifact get` 查指定版本，收到 `nextRead` 后按回执续读同一版。

由论文提案发起时，先查 `math_paper list_proposals` 的 `refinementLink`。创建中断或 Refiner 明确拒收时，可用原 `paperId` 与 `proposalId` 重试 `authorize_proposal`。若显示 `kickoff_unconfirmed`，先查已绑定的 Refiner 和原任务。确认未投递且仍能继续时，对原任务执行 `decide_refinement_review` 的 `continue`。

## 研究视野

普通助手和 Director 都可整理灵感、野望与候选问题。只有设置中确认的 Director 能以该身份署名。

1. 用「仅待审」筛选提名，勾选多条记录比较。打开详情核对推演、评价、调查、来源和主张。项目核验不能证明首创，复用证据前主动查「重要变更」和原始来源。
2. 在聊天里确认问题、来源、研究员罗马名、额度和可选的固定证明。`math_horizons_handoff prepare` 保存草稿，`execute` 建项。项目就绪并获人员授权后再用 `start` 启动。
3. 换聊天后用 `links` 按候选或项目编号找回 `handoffId`，用 `check` 续查原交接。

单条灵感或野望可从详情导出 Markdown。设置中的 JSON 备份只含数学档案，项目、助手绑定和待执行动作需另行管理。可信备份上限 16 MiB，只能恢复到空档案。恢复保留当前 Director，缺少源项目的引用须重新核实。

## 论文工作室

从 Hana 导航或 Σ 看板进入「论文工作室」。可以请任意 Hana 助手用 `math_paper` 建稿，挂载一个或多个只读项目。

1. **准备角色。** 在 Math 设置的「论文角色」配置主编、作者、审稿人、引文核验员和读者。用 `role_status` 检查，在「LaTeX 编译」测试本机 `pdflatex`。
2. **选择来源。** 用 `list_sources` 和 `inspect_source` 核对主结论。`create` 建稿时可附标题和写作要求。已完成的项目自动带入结题所选命题。工作室固定主结论和前件的证明版本。后来换证不会改写旧稿，所用版本被撤销时需复核。
3. **跟进首稿。** 主编会话组织文献调查、定理陈述、证明、引言与摘要，再进行盲审和引文终审。用 `list` 找稿，`status` 看各版证据，`resume` 续推。页面可切换版本并预览 PDF。
4. **核对交付状态。** 数学审稿、引文核验与 TeX 编译分别取证。能编译的稿件仍可能是 `DRAFT`。核对正文错引、参考文献表和随源码分发的条目，修改整稿后重新编译。
5. **交付或精修。** `READY` 版本冻结后，`deliver` 可取 `main.pdf`、`arxiv-source.zip` 和 `DELIVERY_MANIFEST.md`。读者的冷读反馈供后续修订参考。需要时用 `polish` 从冻结版本另开新版，指定结构、行文或自定义目标。`archive` 归档工作区，外部投稿由你决定。

## 设置与人员

- **编辑或复制研究员。** 点头像进入编辑器。显示名可重复，复制产生新身份，任务、私记和授权各自独立。模板有更新时，在角色详情对照自定义指令和 Skill 后合并。进行中的委派沿用本次配置。
- **交给 Director 管理。** `math_researcher create` 按罗马名和模型建档，默认每次 1 点。`avatarFileId` 可选当前会话的 PNG、JPEG 或 WebP 附件，最大 512 KiB。结果不明时先用 `check` 按原名核实。编辑或退役时把当前 `revision` 作为 `expectedRevision` 传给 `update` 或 `retire`。任务全部结清才能退役，退役会从所有项目名单移除该成员，保留档案和罗马名。
- **切换 Director 或调整角色。** 外部助手用 `math_settings get` 查设置，`bind_director` 或 `unbind_director` 修改绑定，`get_role` 和 `save_role` 编辑角色。版本冲突时重新读取。用 `save_tex` 保存路径后再用 `test_tex` 测试。
- **共享个人偏好。** 普通聊天中用 `math_project operator_read` 查称呼、语言、时区、通知和费用告警线，用 `operator_save` 更新，传 `null` 清除一项。仅填写愿意跨聊天共享的信息。新项目优先采用显式 `operatorProfile`，其余项目保留原值。

## 排查

| 现象 | 先查什么 |
|---|---|
| 研究员已受理却没开工 | Main 用 `team status` 查人员与占点，外部助手用 `math_project doctor` 只读检查。查 `runs[].sessionFailure` 中的阶段、错误码与投递状态。 |
| 停止后仍有任务记录 | 按原 `runId` 查结算。`unknown` 或可见的历史记录都不足以判断是否在运行。用 `reconcile_runs` 的 `inspect` 只读核对。只有明确授权后才能 `apply` 或 `recheck`，可能取消调度、终止会话或结清失败任务。 |
| 运行目录已满 | 用 `math_project ipc_usage` 传 `projectId` 查整个 App 的交换目录余量。换项目或重试无法腾出空间。由维护者处理，不手动清理 Hana 管理的文件。 |
| 找不到旧版项目 | 旧版项目不参与运行和挂载，关联的研究视野条目不再列出。独立灵感、野望、人员档案、授权与已有论文文件保留。 |
