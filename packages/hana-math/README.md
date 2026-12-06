# Hana Math 使用说明

Hana Math 接入 Danus 的数学研究流程：main 派工，worker 写证明，独立 verifier 核验。只有通过核验并入图的事实可作证明前驱；探索建议和共享记忆只供参考。模型核验不等于形式化证明。

## 开始研究

1. 在 Math 设置保存 main、worker、verifier、explorer 四个角色的模型；如需编译论文 PDF，可在同一页的「LaTeX 编译」填本机 `pdflatex` / `pdftex` 路径（留空则自动探测常见 TeX Live / MacTeX 路径）并点「测试编译」确认。
2. 在普通聊天里请助手按流程建项目并启动：`math_project create` 提供原题 `problem`，按需指定 `workers`（1–7 个逻辑 worker，默认 1，创建后固定为 `worker-1..worker-N`）、`workerPolicy`（省略或 `{}` 使用 Danus 默认轮次 `0/14400/5/5`，`maxRounds: 0` 为不限），以及 `operatorProfile`（写明用户指定的各 worker 模型/思考强度偏好、名册与研究约束；省略则自动快照 `operator_save` 的共享偏好）。**创建者对话不能直接调用 `math_assign`、`math_project worker_models` 或 `math_project start`**（均为绑定 main 专用），而是由 main 读取 `OPERATOR.md` 后自行配置并派工。创建者后续可用 `math_project set_max_rounds`（传入 `projectId` 与非负整数 `maxRounds`，`0` 表示不限）修改该已配置项目后续启动 worker 的最大轮次；不改其他策略字段，也不影响已运行或历史 run，且不会把缺少 `workerPolicy` 的旧项目升级为不限轮次。
3. `math_project create` 会异步返回 `{ state: "queued", projectId, taskId }`；等初始化任务结算且 `math_project status` 确认 `state === "ready"`、`startup.state === "accepted"` 后，再由创建者在用户明确授权后调用 `math_goal start`（传 `projectId` 和 `authorized: true`）开始持续研究。main 用 `math_assign` 派工、启动 worker，按 30 分钟控制节拍和四小时策略审计推进；多 worker 项目派工和启动须指定 `workerId`。停止默认等当前数学轮结束，`force: true` 才请求立即停止。`workerStop` 是当次回执，最新结清情况看 `workerStopReconciliation`。

- **Main 初始化停在工具配置时。** 在建项目的原聊天用 `math_project status` 加 `projectId` 查看 `main.failurePhase`、`main.toolSelectionFailure`（新版失败可提供）和 `startup.state`。`APP_HOST_ERROR` 本身不能说明哪个工具不可用。Hana 1.6.7 存在工具集合正确但顺序回执不一致的情形；App 只针对这个确切错误重新配置，并在独立读回工具前不发送启动消息。其他错误保留原状。
- **续接同一个项目。** 若原建项任务已确认失败，Main 停在工具配置，且 `startup.state` 为 `not-sent`，创建者可在原聊天明确要求 `math_project resume_setup`，只传 `projectId`。App 会核对原 Main、模型、空闲状态和无工作记录；核对通过后沿用原项目和原稿，向同一个 Main 发送一次原启动消息。启动消息待确认、送达不明、已经发送或已有工作记录时不可续接。原建项任务保留失败记录；若续接曾开始配置，不要重试，用 `status` 查看结果。
- **探索。** main 用 Hana 原生 `subagent`，指定已保存的 App explorer、模型与 `access: "read"`。explorer 不可用时，worker 和 verifier 仍可工作。探索意见须经证明和核验才能成为事实。
- **历史 Worker 结清。** 创建者可用 `math_project reconcile_runs`（`projectId`、`mode: "inspect" | "apply"`、可选 `runIds`）查看或结清已到终态但残留未结清标记的历史 worker run。`inspect` 逐条列出阻塞结清的具体会话、后台任务、Core 任务、定时调度、待核验提交或待写入标记；`apply` 核对归属与宿主状态后按真实终态（含 `failed` / `stopped` / `interrupted`）持久化结清，不重放任务、不把未核验提交写成事实，证据不足时返回缺失项，重复调用幂等。
- **调配 worker。** `math_project worker_models` 查可用模型和思考强度。`math_assign` 可为本次派工指定 `model`、`thinkingLevel` 和可公开的 `displayTitle`；后台根任务标题以 worker 编号开头。重派省略的字段不沿用上次。`start` 的显式模型与强度逐项覆盖本次派工，不改角色预设；未获思考强度授权则明确拒绝。
- **共享偏好。** 在普通聊天用 `math_project operator_read` 查看，`operator_save` 更新本人愿意跨聊天共享的称呼、语言、时区、通知、USD 告警线和默认 worker 名册；传 `null` 清除一项。不要填密码、联系方式或其他敏感信息。显式 `operatorProfile` 优先，否则新项目复制当时的答案；旧项目不回填。告警线与名册不改变实际预算和 worker 配置。

## Worker 如何取材料（0.38.14）

App 在 worker 的研究会话中注册并选用只读工具。`math_worker_context` 用 `section: "assignment"` 取本 worker 的当前派工，用 `section: "guidance"` 取项目最近写入的 Main 指导，用 `section: "glossary"` 加 `symbol` 查询一个符号的项目定义和通用定义。`fact_search` 按主题找事实编号；`fact_get` 接受 `fact_id`，返回该项目的完整事实正文与直接前驱。读写私有笔记用 `math_local_memory`，查共享发现用 `gm_search`。以上读取不用模型构造项目路径。两个新工具的模型可见 JSON 文本上限为 32 KiB，包含转义和字段名；超过时返回明确错误，不把截断片段当成完整证明或派工。

**更新边界：**新工具用于新开的 worker 会话，代码更新不替换进行中的回合。宿主不会自动覆盖已创建实例的人格或用户自行选择的 Skill 版本。旧实例若仍显示旧规则，可在 Hana Math 的角色详情对比并恢复 worker 模板；有自定义时先比较差异，只合并需要的规则。若改过相应 Skill，要单独核对它当前选用的版本。

## 看进展和结果

- **实时看板。** 在主窗口打开与 Code 同级的 Σ「研究看板」。有获准展示的活动项目时，自动跟踪其总览、事实图和共享记忆；不必打开文件或手动绑定。页面隐藏时暂停刷新，重开时重新选项目。事实图可点开证明和前驱；核验记录有对应事实时也可点到证明。
- **结束后。** 无活动项目时，Σ 显示最近一次可信的终态快照，标明项目和结束时间；正常重启后可读回。没有活动项目或可用快照时显示空态；无法确认状态或授权时显示不可用，不扫描旧项目补位。
- **旧项目。** 在原创建会话明确授权或撤回后，用 `math_project dashboard_follow` 或 `dashboard_unfollow` 管理 Σ 的跨重启跟踪，均只传 `projectId`。若通过 `resume_setup` 确认续接了原 Main，仍须在原创建会话显式授权 Σ；原建项任务保留失败记录，不必再次续接。「当前已保存结果」只在无活动项目、也无优先的可信终态快照时显示，以读取基准时间为准。授权不启动、停止或恢复研究。
- **文档预览。** `.hanamathboard` 仍须在原创建聊天授权绑定当前 Preview，最多 15 分钟。`dashboard_snapshot` 导出的 `.hanamathgraph` 是不刷新的事实图；`graph` 导出的交互 HTML 只含索引和依赖，超出图上限（4096 条事实、32768 条边）时拒绝，不返回残图；Σ 实时看板面对大型事实图（如 3157 条事实、8616 条边）会自动分页拉取索引并在点击节点时按需读取证明，不提高 IPC 额度。`dashboard_overview` 可在聊天中读一次总览。
- **查证明。** 绑定的 Main 和研究 worker 均可用 `fact_search` 找事实，再用 `fact_get` 加 `fact_id` 直接读完整证明（上限 32 KiB）。项目创建者（或需分页/附件导出的 Main）用 `math_project result` 加 `factId` 读完整证明；无 ID 时返回一页摘要，沿 `nextCursor` 续读，图变化后从头读。

## 进展报告

创建者用 `summary` 从原题与事实快照生成报告；用 `summary_status` 查看，`summary_result` 取回，`summary_stop` 停止。结果不含写作期间新增的事实；发布前发现采用的事实被撤销或修改时拒绝发布。

干净完成的报告可取 Markdown 和离线 HTML。若 HTML 需要外部资源，则保留 Markdown 并说明未附 HTML 的原因。PDF 可在原创建会话把该 HTML 交给 Host 的 `office_html-to-pdf`，关闭 JavaScript。它与论文的 TeX 编译分开。

## 论文

以下为项目创建者在 `math_project` 中使用的入口，均传 `projectId`。先用 `finalize` 加 `factIds` 选定主结果；省略时只返回建议。`paper_subgraph` 提供事实陈述与依赖骨架，供选材。

| 要做什么 | 入口与结果 |
| --- | --- |
| 直接写初稿 | `paper`，提供 `brief`；输出 `main.tex` 和引用账本。显式 `factIds` 最多 64 条，须含全部主结果。目标及其前驱合计达 10 条时必须精选，不能全选 |
| 规划、逐节写、拼稿 | `paper_plan` 生成线性计划；`paper_section` 每次传 `planReportId`，续写时另传 `previousSectionReportId`。到末节返回 `no_next_section`。用 `paper_stitch` 指定 `planReportId` 与 `finalSectionReportId`，导出同一条链的 `main.tex` |
| 查引文 | `paper_audit` 支持已结算的整篇源稿、修订提案（`proposal.tex`）、章节树（`paper-chapter-tree`）或指定拼稿链（`planReportId` + `finalSectionReportId`）；`paper_verify` 以审计报告为输入在线核验未查实条目，未查实仍标为未确认，原稿与旧账本不变 |
| 改稿 | `paper_revise` 支持四种模式：默认引用修订（承接核验后的账本）、`mode: operator-notes`（按作者意见定点修改源稿/拼稿链/章节树）、`mode: gap-fill`（针对 `wrong` 数学审稿报告仅用已核验 `factIds` 补证明并把新增 `external_refs` 记为未核验；空 `factIds` 配 `missingBacking` 时零模型调用返回 `needs_research`）、`mode: compile-fix`（仅按 `compileLog` 做最小编译修复）。结果均为独立提案，旧稿不覆盖；无改动时返回 `no_edits_applied` |
| 全文数学审稿 | `paper_verify_math` 传 `projectId`，再选 `reportId`（已结算的整篇源稿、产出 `proposal.tex` 的修订提案、章节树，或已结算的引用核验报告以使用其更新后账本）或 `planReportId` 加 `finalSectionReportId`（指定拼稿链）。不接受外部文件路径或自带账本。用 `paper_verify_math_result` 和返回的审稿报告 ID 取 `MATH_REVIEW.json` |
| 编译论文 PDF | `paper_compile` 使用 Math 设置中配置（或自动探测）的本机 `pdflatex` / `pdftex`，在私有隔离目录内执行双遍加固编译（`-no-shell-escape`、`openin_any=p`、`openout_any=p`、`-recorder`）并校验 `main.log`、`main.fls` 与 `main.pdf`，归档不可变 `paper-compile` 报告（含 `main.pdf` 与 `COMPILE_LOG.txt`）；失败时返回可喂给 `paper_revise`（`mode: compile-fix`）的日志摘要 |
| 交付门禁 | `paper_deliver` 校验稿件与已结算 `MATH_REVIEW.json` 的同版哈希绑定。`wrong` 结论默认拦截交付；创建者可显式传 `override: { reason }` 例外放行，并在交付副本的 `\end{document}` 前插入可见 `\note{[math-override] ...}` 披露（不改动归档原稿），`DELIVERY_MANIFEST.json` 如实记录全部 `must-fix` 与 `ignorable` 意见。传入同版已通过的 `compileReportId` 时输出 `compileStatus: passed`、`deliverOk: true` 并附 `main.pdf`；未提供编译证据时如实标 `compileStatus: not-run`、`deliverOk: false`（传 `allowUncompiledTex: true` 可导出 TeX、账本、审稿与清单）；永不授权外发投稿 |
| 章节树组装 | `paper_chapter_tree_stitch` 将主稿 `host` 与按依赖排序的章节 `chapters` 机械组装为不可变 `paper-chapter-tree` 报告：自动剥离章节壳、降级标题、`chapterId:` 命名空间防标签冲突、在 `\usepackage{hyperref}` 前插入新增宏包、拒绝宏冲突与重名标签、替换主稿指针证明、仅保留正文引用的 `\bibitem` 并汇总接缝清单；自定义作者文风规则须传 `confirmedStyleRules: { confirmedByOperator: true, rules }`。返回的 `reportId` 可直接接 `paper_revise`、`paper_audit`、`paper_verify`、`paper_verify_math` 与 `paper_deliver` |

报告类入口有对应的 `_status`、`_result` 和 `_stop`（修订提案用 `paper_revision_*`）。查询与取回报告时用 `projectId` 和该报告自己的 `reportId`。重取附件不重跑模型。`isError:false` 仅代表本次读取完成，还要检查报告状态、错误和附件。`readError` 是本次读取错误，`archiveError` 是归档问题。容量不足时看 `RESEARCH_RUNTIME_CAPACITY`；如有 `managedIpcRefusal`，`current` 表示本次，`recorded` 表示历史原因。

全文审稿使用独立、无工具和无记忆的会话，只读该版 TeX 与账本，不看事实图。`must-fix` 会阻止该版通过，`ignorable` 单列；运行失败不判通过，也不会替稿件补证明。引文核验、数学审稿和 TeX 编译分别判断。当前 App 支持在隔离工作目录内执行受管 TeX 编译，但不负责投稿和发布。

## 排查

- **宿主任务记录。** 0.38.10 保留每次项目读取的独立运行授权。事实详情、事实分页和看板读取成功后，若宿主已确认结算、资源已释放且本地操作审计已保存，Math 才用宿主接口回收本次无交付的临时任务。旧记录、写操作、失败或归属不明的任务不动。宿主不支持回收时保留记录；若回执超时，Math 不把它记作已回收，也不重试。创建者定稿时显式选定 2 至 64 条不同事实，只创建一个有审计记录的任务，在同一把项目锁内核对这些事实的正文摘要；其中一条失效，就不更新定稿目标。此机制不能修复旧宿主在重载时重复扫描现有历史的卡顿。
- **运行目录配额。** macOS arm64 上，App 对满足结算条件的新一次性 Core 交换自动释放临时目录。旧目录、复用槽、失败或状态未明的调用不按名称或时间清理。`math_project ipc_usage` 只在项目创建会话传 `projectId`，查看整个 App 的交换目录余量；不回收目录，也不读取或清理原稿、事实图和报告。达到上限时，换项目或重试不能腾出空间。
- `math_project doctor` 仅绑定的 main 可调用，只读；`unknown` 不作为可恢复的证明。
- `math_project recheck` 仅创建者可对带恢复标记的指定终态 run 调用，需 `projectId`、`workerId`、`runId`。它可能清理任务或会话，但不重跑研究；尝试次数不等于成功次数。没有恢复标记时返回 `RECHECK_NOT_NEEDED`。
- 真实研究数据只走授权接口。模型凭据由 Hana 管理；App 不自动发布论文或推送 Git。
