# 已确认的待修问题

[文档索引](README.md) · [路线图](roadmap.md) · [施工总清单](checklist.md) · [验证方法](development.md#按改动选择验证)

2026-12-17 复核 1.0.52（`3fa10b4`）及其上的 1.0.55 工作树。本页收录用合成数据复现或由当前调用路径直接确认、修复目标明确的问题。[30ca 实机记录](#30ca-实机验收补录2026-12-171055)单列。括号内的 H 编号沿用缺陷报告，与[宿主验收 H01–H06](checklist.md#h-宿主与隔离验收)分开。H14 在 Node 22 上可复现，仓库的[测试基线](development.md#首次准备开发环境)是 Node 26，尚无受支持宿主受影响的证据，故未列入待修项。

优先修复[项目授权保存错误](#worker-设置与项目授权)、[退役前的预占对账](#运行与结算)和[退役后的历史运行诊断](#私池身份与署名)。持续派工前完成运行与结算、私池身份与署名，论文定稿前完成[冻结与终审](#论文冻结与终审)。[分页与检索](#分页与检索)、[工具契约与回执](#工具契约与回执)、[历史记录与测试](#历史记录与测试)可独立推进。

每项用列出的反例和正常路径对照验收，附上修复提交、用例和结果后勾选。原清单保留当时的验收证据，实机会话、权限与真实编译仍按原清单核验。

## Worker 设置与项目授权

对应 C01–C03、X01、T58。用[设置页夹具](../tests/ui.test.mjs)控制响应顺序，涉及保存时从[项目服务](../packages/hana-math/project/roster.mjs)读回实际名单和额度，不能只看成功提示。

- [ ] **切换项目后只保存用户正在编辑的授权。** `d528121` 后，[授权弹窗](../packages/hana-math/ui/assets/researchers.mjs)在 A → B → A 时会接收两次 A 的响应。第二次 A 先返回，取消 Iris 授权并把额度从 2 改为 5；第一次 A 迟到，追加旧表单并接管保存。两次读取同为第 1 版，保存成功却仍授权 Iris、额度仍为 2。只接受最近一次选择的结果和错误。验收时只显示一份表单，保存后读回无 Iris、额度为 5，迟到响应也不能在提交中重新启用保存。

- [ ] **退役后不能从旧人员列表再次勾选。** 保持设置页打开，由 Director 退役成员，再打开根项目授权。[弹窗](../packages/hana-math/ui/assets/researchers.mjs)仍按旧列表展示该人，保存才报 `POOL_NAME_UNAVAILABLE`。打开授权时核对最新可选人员；无法确认时提示刷新人员列表。根项目不再列出退役者，子项目仍限父项目授权子集，[后端](../packages/hana-math/private-pool.mjs)继续拒绝失效身份和旧版本。

- [ ] **启动恢复期间打开设置页，Worker 池能补读。** [启动门控](../packages/hana-math/bootstrap.mjs)允许先读 `/panel`，但 `/settings/researchers` 仍可能返回 `503 MATH_BOOTSTRAP_PENDING`。当前只读一次，画廊为空且误报结果未确认。对启动期路由尚未注册或准备中的 GET 有限重试；就绪后无需手动刷新即可看到成员和新建入口。持续失败给出明确提示并保留刷新，关闭页面后停止重试，不重放写请求。

- [ ] **区分模型目录读取失败与原模型不可用。** [成员编辑器](../packages/hana-math/ui/assets/researchers.mjs)在 `models: null` 时把已有成员的模型报为不可用。目录读取失败时提示重新读取，只有目录已读且查无原模型时才提示模型不可用。两种情况下只改其他资料均不覆盖原模型和思考强度。

- [ ] **资料冲突或已退役后不能重复提交旧版本。** [请求处理](../packages/hana-math/ui/assets/researchers.mjs)丢失错误码，[共用编辑器](../packages/hana-math/ui/assets/math-view.mjs)也不识别 `POOL_CONFLICT` 和 `POOL_PROFILE_RETIRED`。收到任一错误后再点保存，实测仍发出第二次请求。保留错误码并阻止旧表单再次提交，提示重新读取；普通输入错误修正后仍可保存。

## 运行与结算

对应 D14、D21–D23、D31–D33、D41–D44、T01。沿用[派工](../tests/private-dispatch.test.mjs)、[建项](../tests/private-project.test.mjs)和[交卷联调](../tests/main-goal-worker-integration.test.mjs)场景。

- [ ] **明确未启动时退还预占（H3）。** [派工端](../packages/hana-math/project/private-dispatch.mjs)已标记发出，[运行端](../packages/hana-math/research/run-execution.mjs)在登记运行前因项目已被接续而拒收。没有运行记录，重启后仍占用点数和人员。由运行端在受理边界区分明确拒收和结果未知。前者只归还一次，父子项目与精炼可立即复用额度。后者保留预占，等实际回执对账。

- [ ] **退役前核清残留预占，手动结算后同步归还点数。** 启动前写入 `reserved` 后重启，或 `reconcile_runs(apply)` 已返回 `allSettled: true` 但仍有 `started` 预占时，[退役](../packages/hana-math/project/roster.mjs)反复报 `POOL_PROFILE_BUSY`。实测查询项目状态可触发[派工对账](../packages/hana-math/project/private-dispatch.mjs)，随后退役成功。验收时两种场景均无需先查状态，按原请求和运行证据只归还一次。与 H3、重启交卷恢复一起验收：正在启动、在途和结果未知的任务仍阻止退役，不按租约年龄释放，不丢失或重复投递交卷。

- [ ] **改派状态与实际作答版本一致（H4）。** A 改派到 B 后，若新轮次在确认前超时，Worker 已按 B 工作，名单仍显示 A，Main 全停也会被判过期。[改派请求](../packages/hana-math/project/private-dispatch.mjs)应以同一请求号和已生效版本收尾。覆盖受理抛错、认领后重启、切换后超时和确认先于调用返回。已生效的 B 不报未送达，未决请求能对账，旧决定不能误停新任务。

- [ ] **创建者的停止请求跟随在途运行。** [创建者停止](../packages/hana-math/project-service.mjs)与启动排队交错时，启动端会清空停止标记。撤权后按现名单也找不到仍在运行的人。按派工快照定位目标，复用租约上的停止意图。迟到的运行编号仍能接收停止，同名新成员不受影响，实际结清前继续占点。

- [ ] **交卷回执与持久记录一致。** [登记交卷](../packages/hana-math/research/handoff.mjs)在核对 Fact 期间可能收到停止，保存后又可能因超时向 Worker 报错。把停止与答卷版本的最后检查放到同一次提交边界。停止先到时不留答卷、不发事件，交卷先提交时重读得到同一回执，后续停止仍按原流程结算。

- [ ] **重启后谁先查状态都能找回交卷。** 延迟加载历史工作时，创建者先查状态会先结清租约，Goal 尚未加载，Main 随后查 `outstanding` 看不到交卷。[结果恢复](../packages/hana-math/project/private-results.mjs)应能从已结算回执和原运行记录补齐事件。两种查询顺序、重复查询和再次重启都只出现一份交卷，无需另行恢复运行。

- [ ] **未就绪项目也能查状态（H5）。** v2 项目排队中、准备中或建项失败时可能没有 Main，[状态查询](../packages/hana-math/project-service.mjs)仍会解构其会话。复用[名单只读视图](../packages/hana-math/project/roster.mjs)，仅在有效派工上下文中生成操作凭据。上述状态及服务关闭后的最终状态都可读，查询不会启动工作。

## 私池身份与署名

对应 A07、C02、C04、T01、T11、T46、X02。内部身份用于授权、归属和回收，罗马名用于点名和署名。验收从[核验读取](../tests/verification-read-audit.test.mjs)、[研究运行](../tests/research-service.test.mjs)和[子项目](../engine/tests/test_subproject_phase3a.py)进入。

- [ ] **退役不能切断创建者对历史运行的诊断和复查。** v2 项目已无预占，重启后原运行缺少结算凭证。退役后 [doctor](../packages/hana-math/project-service.mjs) 仍报 `PROJECT_DOCTOR_UNSETTLED`，却把该运行从 `runs` 滤掉；[recheck](../packages/hana-math/project/worker-slots.mjs) 报 `PROJECT_WORKER_MISMATCH`。`reconcile_runs(inspect)` 仍能按运行编号找到记录，姓名为 `null`，证据齐全时 `apply` 可结清。核实创建者权限和运行在本项目中的唯一归属后，允许查看阻塞运行编号、研究员姓名并复查。已结算的运行不误报警。拒绝身份错配或非创建者发起的 `recheck`，不恢复派工授权，不扩大 Main 的可见范围。

- [ ] **核验记录支持真实 v2 运行（H1）。** [读取审计](../packages/hana-math/verification-read-audit.mjs)只接受 v1，私池记录在检查委托前即报 `LINKAGE_UNAVAILABLE`。复用[私池运行判定](../packages/hana-math/project-workers.mjs)，夹具使用实际写入的版本。合法 v1、v2 都能核对读取证据，冒用人员、会话或答卷版本仍被拒绝。

- [ ] **回收已结清的 Core 交换目录（H2）。** 私池把作者换成罗马名后，[回收登记](../packages/hana-math/research/run-runtime.mjs)仍用作者匹配内部身份。一次成功提交和回读留下两个目录。按已绑定的运行、角色和人员确认归属，沿用[核验完成后的回收时机](../packages/hana-math/research/verification.mjs)。连续成功提交后目录数回到基线，未确认写入仍保留恢复证据。

- [ ] **实例创建中断后可恢复。** [宿主实例](../packages/hana-math/researcher-host.mjs)写入 `creating` 后若准入失败，宿主创建调用次数为零，重试仍报 `POOL_CREATION_UNCONFIRMED`。明确未发出时允许重试，已发出时先核对实例归属和初始化进度。验证已成功但回执迟到时不会重复创建，也不会接管身份不明的实例。

- [ ] **保存配置时校验完整模型。** [私池配置](../packages/hana-math/private-pool.mjs)在模型 ID 与提供方不变时允许额外字段落盘，后续读取会失败。保存和读取使用同一结构约束。非法更新不改变原记录，只改描述等合法更新仍可保存。

- [ ] **父项目暂停和恢复要反映到子项目。** [人员授权](../packages/hana-math/private-pool.mjs)改变了子项目可派工状态，子项目版本和 Main 通知却未更新。按实际受影响的子项目更新名单版本并通知。父项目恢复后，子项目自己的暂停仍有效，未受影响的项目不收到重复通知。

- [ ] **正式署名可完整进入子项目（H6）。** `Carl Gauss`、`René`、`O'Brien` 可写入 Fact，在[子项目解析与种子校验](../engine/src/hana_math_engine/subproject.py)却被当作非法标识符。复用 [Core 的署名规则](../engine/src/hana_math_engine/research.py)，保留内部 ID 的原有约束。三种署名均能委派、读回和合并，原本可用的结构化闭包挂载继续通过。

## 论文冻结与终审

对应 B31、B32、T34、T37–T42。按[论文交付规则](design/paper-studio-2.0-methodology.md)和[联调用例](../tests/paper-studio-integration.test.mjs)，同时验证主编的 `paper_deliver` 和管理端的 `math_paper(deliver)`。

- [ ] **冻结后不能改写定稿证据（H10）。** [编译入口](../packages/hana-math/paper-studio/paper-tools.mjs)仍能将冻结版的构建目录交给编译器，[派发入口](../packages/hana-math/paper-studio/paper-dispatch.mjs)也能追加审稿或引文审计轮次。在[版本存储](../packages/hana-math/paper-studio/paper-store.mjs)统一约束这些写入，覆盖冻结前启动、冻结后才完成的任务。重编失败或迟到审查均不能改变原 PDF、日志、摘要和审查记录，合法读者诊断仍可归档。

- [ ] **冻结和重交付共用一份决定（H12）。** 已冻结的 `prose_only` 修订默认[再次交付](../packages/hana-math/paper-studio/paper-service.mjs)时会按数学修订重审，返回 `READY` 却没有产物路径，原 ZIP 仍在。冻结时保存实际范围、微改依据、已应用的逐条豁免与产物摘要，产物齐备再发布。重交付复核权限、来源有效性和产物完整性，成功时返回原 PDF、源码包及清单，失败时说明原因并保留原件。覆盖仅改引文、仅改文字、微改和豁免四种情况。

- [ ] **所有受支持的 TeX 源文件都检查草稿标记（H11）。** [终审扫描](../packages/hana-math/paper-studio/paper-review-schema.mjs)漏过 `.inc`、`.sty`、`.def`、`.cls`、`.clo`，部分中间检查还漏过 `.TEX`。与[引文扫描](../packages/hana-math/paper-studio/paper-citation-context.mjs)共用文件识别规则，对原文保留注释检查。引入文件中的 `[GAP: …]`、`% PROOF_TODO` 等须报告位置并阻止定稿，普通注释和无缺口稿件通过。

- [ ] **数学实质改动必须有对应盲审（H13）。** 将定理假设从光滑改为连续，完整差异加上自报 `prose_only` 即能跳过审稿。[交付判断](../packages/hana-math/paper-studio/paper-service.mjs)须区分差异是否完整与改动是否涉及数学。仅改书目可用正文摘要证明，正文变更没有足够依据时按数学修订处理。改写定理或证明后，单靠范围标签或微改确认均不能沿用旧审稿。保留可核实的非数学修订路径。

- [ ] **审稿结论与问题清单一致。** [就绪检查](../packages/hana-math/paper-studio/paper-review-schema.mjs)只看未处理的必修项，`reject` 或 `major-revision` 配空问题列表也可通过。提交时拒收矛盾记录，终审遇到已有矛盾记录要明确阻断。有效的逐条豁免仍须记录理由。

- [ ] **同一轮审查只启动一次。** [派发](../packages/hana-math/paper-studio/paper-dispatch.mjs)读完上一轮后异步解析角色，另一请求可能在此期间完成同轮审查。把轮次选择与占用放在同一处，失败或结束时释放。批内重复与并发请求都只启动一个相同任务，串行的下一轮和不同角色仍可正常派发。

- [ ] **写作任务按实际文件互斥。** [写入检查](../packages/hana-math/paper-studio/paper-tools.mjs)按路径字符串区分文件，且并行任务没有排除独占 Writer。在大小写不敏感的卷上，`Lemma.tex` 与 `lemma.tex` 要视为同一目标。派工与写入共用文件归属判断，独占写作期间拒绝重叠派工，不同文件仍能并行。

- [ ] **合法书目与公开标题能进入盲审。** [盲审可见性检查](../packages/hana-math/paper-studio/paper-messages.mjs)会将 DOI、URL 或书目键中含字母的 16 位十六进制串一律当作 Fact ID。标题生成的论文编号也可能与来源项目编号相同。建稿时避免公开编号冲突，盲审按实际来源标识和字段语境检查。合法书目能派发，真实内部编号、来源路径和私有文件内容仍不可见。

## 分页与检索

对应 G14–G16、G33、G36。用[完整读回](../tests/complete-read-pages.test.mjs)和[笔记检索](../engine/tests/test_memory_phase1.py)核对最终序列化字节数、游标推进和原文重组。

- [ ] **可变内容都能分片（H7）。** [App 分页](../packages/hana-math/read-pages.mjs)遇到约 31,780 字节的 `problemMd` 加一条子目标会超限，继续增大正文反而成功。20 KiB 固定内容叠加 14 KiB 行内附加字段也会失败。每页只重复必要且有界的头部，按含游标的最终回包决定哪些字段分片。两组样例每页都应在 32,768 字节内，游标前进，重组后逐字一致。

- [ ] **Core 和 App 对同一页的大小判断一致（H8）。** 含 BM25 浮点分数的页在 [Python](../engine/src/hana_math_engine/read_pages.py) 恰为 32,768 字节，经 [Node](../packages/hana-math/research/read-result.mjs) 再序列化可变为 32,769 字节。生成页时计入下游数字表示所需的字节上界。用真实搜索结果跨两端读至末页，不降低分数精度、不改变排序，保持现有上限。

- [ ] **中文与变长大小写匹配能返回有效节选（H9）。** [本地检索](../engine/src/hana_math_engine/memory.py)面对 50 条各 180 字的中文命中，带游标的节选可能比整行更大，最终整页失败。`İ` 转小写后还会使原文切片错位。按原文命中区间分配节选预算，先保留匹配词，再补上下文。页内保留 50 条命中及排序，首尾命中不丢失，节选非空且可从游标读回整条原文。

## 工具契约与回执

对应 C04、G12、T11、T24、T46、T54、T58。优先用[公开工具调用](../tests/contract-budget-and-hygiene.test.mjs)、[精炼编排](../tests/refiner-orchestration.test.mjs)和[项目接续](../tests/project-succession-phase4.test.mjs)核对最终回包。

- [ ] **按调用者实际拿到的 Schema 校验（H15）。** [原始参数校验](../packages/hana-math/action-registry.mjs)跳过 `anyOf` 和数组型 `type`，部分受限工具还沿用上层声明。统一校验联合类型、枚举和角色允许的动作。在进入 Core 前拒绝 `branch_graph_neighbors` 的 `view=notes`，以及子项目和限时子目标的 `status=delegated`。合法可选空值继续通过。

- [ ] **声明和运行时接受同一组参数。** [团队工具](../packages/hana-math/team-tools.mjs)的可选 `researcher`、`capacity` 在严格调用中可能补为 `null`，声明与清洗行为不一致。[研究工具](../packages/hana-math/research-tools.mjs)的 `horizons_nominate` 声明允许空 `factIds`，执行时却拒收。[参考项目](../packages/hana-math/project-references.mjs)还接受 Core 不支持的 `finding`、`idea`。用相同输入对照声明、归一化和执行结果，保留清空字段与省略字段的语义差异。

- [ ] **参数别名只映射到有效字段。** [别名归一化](../packages/hana-math/tool-normalizer.mjs)把 `add_continues`、`add_max_rounds` 指向未声明的字段，团队工具还会跳过归一化。别名与规范参数走同一套作用域校验。只保留语义等价的映射，无法表达的增量明确拒绝，不能将增加额度解释为重设总额。

- [ ] **闭包挂载错误按外层业务码分类（H16）。** [接续服务](../packages/hana-math/project/succession.mjs)映射业务码后，[工作流](../packages/hana-math/workflow-tools.mjs)仍先按 `err.cause` 生成回执，再替换错误码。向 `fork_project_from_proof` 注入标准 Core 拒绝回执，18 个 `FORK_SEED_MOUNT_*` 均错过专属提示，12 个分类错误，重试标记均正确。逐项对照[错误目录](../packages/hana-math/error-catalog.mjs)，覆盖 `fact_tampered` 与 `size_limit`，保留允许公开的底层原因、脱敏和回滚验证。当前接续传结构化 Fact，不能把 Markdown 分支的 `digest_mismatch` 注入算作端到端复现。

- [ ] **研究员工具区分写入前拒绝与保存结果未知。** [附件读取](../packages/hana-math/session-attachments.mjs)的 `stat`、`read` 抛异常或内容无法解码，以及[完整档案](../packages/hana-math/private-pool.mjs)超过 2 MiB 报 `POOL_PROFILE_TOO_LARGE` 时，均未写入却提示保存结果未知。通过 `math_researcher` 验证建档失败后查无此人、更新失败后原版本不变。明确告知未保存及可行的补救；保留附件大小变化、损坏头像的专用提示，真正无法确认提交时仍要求先 `check`。

- [ ] **研究员工具按实际错误提示 Director。** [工具回执](../packages/hana-math/research-tools.mjs)把 `CALLER_UNBOUND` 引向 Main、Worker 或 Verifier，多行 `description` 只提示动作参数，单字段均未超 256 KiB 但合计超过 1 MiB 时又把 `RESEARCH_TOOL_INPUT_LIMIT` 归为 `internal_error`。对照[人员契约](prompts/roster.md#t58-math_researcher)检查最终回包：未绑定时提示仅限获授权的 Director，简介提示英文单行，输入超限归为 `invalid_input` 并提示缩短。保留缺失上下文和单字段超限的正确分类。

- [ ] **恢复指引对当前角色可执行。** [错误目录](../packages/hana-math/error-catalog.mjs)会让管理端调用 Refiner 专属的 `import_facts`、`prepare_review`，也遗漏子项目工具和[接续服务](../packages/hana-math/project/succession.mjs)实际抛出的两类忙碌状态。分类时传入工具名，按角色给出可用动作或说明由谁处理。覆盖 `math_child_subgoal`、`PROJECT_SUCCESSION_SOURCE_BUSY` 和 `PROJECT_SUCCESSION_REFINEMENT_ACTIVE`。

- [ ] **精炼回执只返回公开身份。** [精炼编排](../packages/hana-math/project/refinement-orchestration.mjs)同步完成 `prepare_review` 或返回完整审查决定时，可能带出 `person-…` 和 `refinerSessionId`。复用现有任务与分支视图。同步、等待中、摘要和完整回执都应保留可用的任务定位信息，隐藏内部人员和会话标识。

- [ ] **研究视野能区分建项拒绝和回执未知。** [移交](../packages/hana-math/horizons/handoffs.mjs)会将创建前已明确拒绝的部分 `FORK_*`、`POOL_*` 错误记为 `CREATE_UNCONFIRMED`。依据服务是否受理判断，避免仅凭错误前缀推断。[移交用例](../tests/horizons-handoffs.test.mjs)分别验证明确失败、迟到回执和已有项目编号的恢复，不能重复建项。

### 30ca 实机验收补录（2026-12-17，1.0.55）

截至 21:27（UTC+8），前两项有 Main 实收回执和代码对照；第三项由调用路径确认，统计仅作线索。两次 `PROJECT_DOCTOR_CHANGED` 均在单独重读后恢复。Goal 完成后应用窗口中两次 `POOL_STOP_REQUESTED` 符合停止后拒绝新调用的规则，未取得逐条归属证据。以上两类暂不列为缺陷。

- [ ] **后续指导未送达时，Main 能判断下一步。** 30ca 中 Main 对同一研究员发出 4 次 `steer`，首次 `accepted` 只表示受理，另 3 次只返回 `undelivered`。[指导入口](../packages/hana-math/research/directions.mjs)把已有待发指导、停止和委托过期等情况统一报为 `POOL_DECISION_STALE`，[派工端](../packages/hana-math/project/private-dispatch.mjs)又将其合并为未送达。无法据此断定三次均因排队。用[派工测试](../tests/private-dispatch.test.mjs)分别复现同一委托连续指导、换题后旧指导、停止及正常投递。给出可公开的原因和可执行的后续动作；首条不被覆盖，受理不算送达，结果未知不诱导重复发送。

- [ ] **指导失败的明细和汇总应保留业务原因。** [团队工具](../packages/hana-math/research-tools.mjs)把 `undelivered` 标为 `isError`，但回执没有 `details.error`。[工具统计](../packages/hana-math/tool-metrics.mjs)只从该字段取码，导致上述 3 次在 `recentErrors` 中两项为 `null`，在 `topErrors` 中却成了 `UNKNOWN/internal_error`。用[统计测试](../tests/tool-metrics.test.mjs)对照未送达、已受理和真实内部异常：明细、分类计数与汇总可相互核对，业务拒绝不冒充内部异常，不记录指导正文。

- [ ] **核验意见的可读条件、工具说明与错误分类一致。** [核验读取](../packages/hana-math/research/verification.mjs)仅允许当前委托下有完整报告且裁决为 `wrong` 的 `rejected` 或 `not-recorded` 提交。[反馈提示](../packages/hana-math/verification-report.mjs)和 `math_worker_context(section=review)` 说明未完整表达限制；正常不可读与报告完整性异常共用 `WORKER_REVIEW_UNAVAILABLE`，在[错误目录](../packages/hana-math/error-catalog.mjs)兜底为 `internal_error`。本次应用统计窗口出现 5 次，不能定位到具体项目或提交。用[上下文用例](../tests/worker-context.test.mjs)核对待审、已通过、驳回、跨委托和摘要不符：仅合法驳回可读完整意见，正常不可读时提示等待反馈或使用已登记 Fact，跨委托不泄露信息，完整性异常单独保留诊断。

- [ ] **私池 Goal 状态同时给出原始停止回执与当前对账结论。** 30ca 完成后 `workerStop.cleanupPending` 仍为 `true`，6 条运行经 `reconcile_runs(inspect)` 均已结算，剩余点数 6/6。[控制器](../packages/hana-math/main-control-service.mjs)保留原回执并单算 `workerStopReconciliation`，但[私池对外视图](../packages/hana-math/project-service.mjs)的 `goalReply` 过滤了后者，无法按[恢复指引](architecture/projects.md#恢复前查哪份记录)核对原停止范围。沿用[停止对账测试](../tests/worker-stop-reconciliation.test.mjs)，补测 v2 公开工具返回：原回执不改写，另给出脱敏的当前结论，区分仍在处理、已结算和证据不足。不得以当前空闲名单替代原目标，也不得泄露内部身份。

- [ ] **诊断区分正常结题与清理未决。** 30ca 的 `completed`、`goalCleanupPending:false` 与 `doctor` 的 `PROJECT_DOCTOR_GOAL_UNSETTLED` 同时出现。[项目诊断](../packages/hana-math/project-service.mjs)中 `goalClear` 除检查清理和发送外，还要求 Goal 活跃或获 `preserve-budget` 授权，导致无此授权的已完成项目即使清理结束也报未结清。用[对账用例](../tests/reconcile-runs.test.mjs)对照正常完成、发送未决、清理在途和暂停待恢复；将能否恢复调度与是否已清理分开说明，保留原恢复限制，不要求重新启动项目来消除告警。

## 历史记录与测试

- [ ] **证明导出的文件授权测试不依赖模块缓存。** [导出测试](../tests/research-tools.test.mjs)按 `registerHooks` 观察到的加载结果自动放行。只为引用 `sessionFileId`，[团队工具](../packages/hana-math/team-tools.mjs)引入附件、角色配置、Explorer 和论文角色模块，冷启动授权从 40 个增至 44 个；共享进程预加载入口后又会漏授。隔离轻量声明与资源读取，明确测试允许的依赖范围。默认隔离和 `--test-isolation=none` 下先加载 `contract-budget-and-hygiene` 再执行导出均须通过，新增无关依赖不能自动获准，保留数据目录权限和导出字节校验。

- [ ] **报告超时测试断言失败后也能退出。** 在[报告测试](../tests/human-summary.test.mjs)的 `schedule receipt timeout` 场景，首次超时后、第二次 `stop` 前注入失败，清理会在释放调度回执之前等待已冻结的超时。确保清理前释放等待并恢复时钟；按实际定时器就绪推进，不依赖一次 `setImmediate`。正常路径仍验证两次超时及重启恢复，故障路径无需外部解锁即可报告原断言失败。

- [ ] **同步工具索引和成品验收记录。** [工具目录](prompts/catalog.md)的基线 `7442ac4` 应为 `7432ac4`；[错误索引](prompts/recovery.md)补齐退役、占用、姓名冲突、查无人员和附件不可用等分支，引用已有回执。按 `dist/validation/release-1.0.53-001/` 至 `release-1.0.55-001/` 的实际回执补录[成品验收](checklist.md#验收记录)，核对各包摘要、测试范围和未验项。保留 1.0.52 历史结果，不把工作树回归或本地打包写成实机验收。

- [ ] **撤销理由按 JSONL 物理行读取。** [证明快照](../engine/src/hana_math_engine/proof_artifact.py)使用 `splitlines()`，理由中的 Unicode 行分隔符 `U+2028` 会截断解析并丢掉后续记录。[三条连续记录](../engine/tests/test_proof_artifact.py)中把该字符放在第二条理由内，三条理由都应能原样读回。

- [ ] **只读兼容视图保留项目版本。** [版本归一化](../packages/hana-math/data-compat.mjs)的 `loadProjectMeta` 将 v2 副本标成 v1。目前仅发现[兼容测试](../tests/data-compat.test.mjs)调用此函数。保留显式版本，缺版本的旧记录沿用兼容规则，输入对象和磁盘文件均不改写。

- [ ] **模型发现测试等待建项保存结束。** [只读快照测试](../tests/worker-model-discovery.test.mjs)在首次调用工具前就可能枚举到随即改名的 `project.json.*.tmp`，读文件时报 `ENOENT`。让夹具在建项最后一次持久化完成后再取基线。延迟改名仍能稳定通过，保留对文件内容、修改时间及任务调用次数的完整比较。
