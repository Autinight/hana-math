# T39–T42 · 独立审查、派工与交付

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T39](#t39-paper_review_submit) | `paper_review_submit` | 独立 Referee | Submit your blind mathematical assessment of the assigned manuscript. In a later round, account for every previously open must-fix issue. |
| [T40](#t40-paper_ledger_update) | `paper_ledger_update` | Citation | Record source checks, update the bibliography or submit a citation audit of the current text. A bibliographic match alone cannot establish support for a claim. |
| [T41](#t41-paper_dispatch) | `paper_dispatch` | Editor | Assign writing, citation, reading or review work and inspect its return. Open an authorized revision or propose a substantive proof change for a separate decision. |
| [T42](#t42-paper_deliver) | `paper_deliver` | Editor，交付语义与外部 T34 共用 | Check this version’s build, sources, citations and required independent review. Prepare delivery materials and report whether the manuscript is READY or remains a draft. |

## T39 paper_review_submit

只向绑定 Referee 提供。论文、版本、稿件摘要、时间和角色由服务关联。若受审期间稿件变化，不以提交瞬间的摘要冒充实际读过的版本。`isSourceGraphGap` 是请主编复核的信号，不能让审稿人查询来源。每轮只交一份对应记录，不能靠覆盖旧轮次补预算。

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `paper_review_submit` | `round` | 整数 | 是 | Use the assigned review round for this version. |
| `paper_review_submit` | `verdict` | 字符串 | 是 | Choose reject or major-revision if any new or earlier must-fix issue remains open. Otherwise choose accept or minor-revision. |
| `paper_review_submit` | `summary` | 字符串 | 是 | Assess each principal result and explain how the findings support the recommendation. |
| `paper_review_submit` | `issues` | 对象数组 | 是 | List up to 200 concrete findings. Use an empty list if there are none. |
| `paper_review_submit` | `issues[].id` | 字符串 | 是 | For a new finding use REF- followed by a positive integer without leading zeros, unused in this or any earlier round of this version. |
| `paper_review_submit` | `issues[].severity` | 字符串 | 是 | Use must-fix for a defect that prevents acceptance, should-fix for an important improvement or minor for a local correction. |
| `paper_review_submit` | `issues[].category` | 字符串 | 是 | Choose the main defect in the argument, hypotheses, self-containment, notation, structure or clarity. |
| `paper_review_submit` | `issues[].location` | 对象 | 是 | Locate the passage in the manuscript using the file and a direct quotation. Leave source project identifiers out. |
| `paper_review_submit` | `issues[].location.file` | 字符串 | 是 | Give the manuscript file containing the passage. |
| `paper_review_submit` | `issues[].location.startLine` | 整数 | 是·可空 | The first affected line, counted from 1. |
| `paper_review_submit` | `issues[].location.endLine` | 整数 | 是·可空 | The last affected line, at or after the start line. |
| `paper_review_submit` | `issues[].location.label` | 字符串 | 是·可空 | The manuscript label for the result or display, if present. |
| `paper_review_submit` | `issues[].location.quote` | 字符串 | 是 | Quote the exact passage necessary to locate the issue. |
| `paper_review_submit` | `issues[].problem` | 字符串 | 是 | Identify the precise failure and its effect on the claim or reader. |
| `paper_review_submit` | `issues[].suggestion` | 字符串 | 是 | State what would address the problem and which dependent steps may need attention. |
| `paper_review_submit` | `issues[].isSourceGraphGap` | 布尔 | 是·可空 | Set true only to flag a possible underlying proof gap for the Editor to investigate. Base this suspicion on the manuscript alone. |
| `paper_review_submit` | `resolutions` | 对象数组 | 是·可空 | From round two, resolve or carry forward each open must-fix issue under its original ID. Leave null when none are pending. |
| `paper_review_submit` | `resolutions[].issueId` | 字符串 | 是 | Copy the earlier REF identifier exactly, once. |
| `paper_review_submit` | `resolutions[].status` | 字符串 | 是 | Mark resolved only if the current text fixes the issue. Otherwise use still-open. |
| `paper_review_submit` | `resolutions[].note` | 字符串 | 是 | Cite the relevant change and explain why it does or does not resolve the issue. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `paper_review_submit` | 已记录 | Blind review recorded for {{version}}, round {{round}}. Verdict {{verdict}}. Open must-fix issues {{openMustFixIdsOrNone}}. |
| `paper_review_submit` | 存疑基础论证 | The possible underlying gap was flagged for the Editor. No source-project finding was made. |
| `paper_review_submit` | 标识不合法或重复 | Use a distinct REF identifier with a positive number for each issue. |
| `paper_review_submit` | 定位缺失 | Identify the manuscript file and quote the passage at issue. Omit source-project IDs. |
| `paper_review_submit` | 遗留项遗漏 | Account for these earlier open issues in resolutions. {{issueIds}} |
| `paper_review_submit` | 稿件已变 | The reviewed manuscript and current files differ. Report the change to the Editor before submitting a verdict. |
| `paper_review_submit` | 仅有口头评语 | A structured review for this version and round has not been confirmed. |

## T40 paper_ledger_update

按 [P5](../paper.md#p5-citation) 分流。`user_accepted` 在旧 Schema 枚举中，独立 Citation 执行端拒绝它，不能由模型自授。`verifiedNote` 是定位和范围，`verificationNote` 保留已有核查过程字段，不要求填两份相同文字。`pre_draft` 和 `revision` 不借 `round` 启动正文审计。后者目前还受派工层轮次检查，接线前核对分支。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `paper_ledger_update` | `stage` = `pre_draft` | `stage`、`entries`，自足时 `noExternalRefsNeeded` 为真 | Record the references checked for the outline. If the paper genuinely needs no external sources, submit an empty list with noExternalRefsNeeded set to true. |
| `paper_ledger_update` | `stage` = `revision` | `stage`、`entries`，`round` 留空 | Update one or more sources for a revision. Leave the round and audit fields null. |
| `paper_ledger_update` | `stage` = `audit` | `stage`、`auditVerdict`、`auditSummary`，按需 `entries` 和 `auditIssues` | Assess the manuscript’s actual use of the sources. Submit the verdict even when no metadata changes. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `paper_ledger_update` | `round` | 整数 | 是·可空 | Use the assigned audit round or let the binding supply it. Leave null for pre-draft work and bibliography updates. |
| `paper_ledger_update` | `stage` | 字符串 | 是·可空 | Choose pre_draft for initial selection, revision for additional references or audit for claims in the text. |
| `paper_ledger_update` | `noExternalRefsNeeded` | 布尔 | 是·可空 | Only for a genuinely self-contained pre-draft selection with no entries. |
| `paper_ledger_update` | `auditVerdict` | 字符串 | 是·可空 | For audit, choose pass only if citation use is supported and delivery references are accounted for. Otherwise choose issues-found. |
| `paper_ledger_update` | `auditSummary` | 字符串 | 是·可空 | State the scope of this audit, which sources and passages you checked and what remains uncertain. |
| `paper_ledger_update` | `auditIssues` | 对象数组 | 是·可空 | List discrepancies in how the manuscript uses its references. Use an empty list when none were found. |
| `paper_ledger_update` | `auditIssues[].key` | 字符串 | 是 | Identify the affected citation key. |
| `paper_ledger_update` | `auditIssues[].severity` | 字符串 | 是·可空 | A blocking discrepancy is must-fix by default. Use minor for a nonblocking correction. |
| `paper_ledger_update` | `auditIssues[].file` | 字符串 | 是·可空 | Identify the manuscript file containing the affected use. |
| `paper_ledger_update` | `auditIssues[].quote` | 字符串 | 是·可空 | Quote the exact claim or attribution at issue. |
| `paper_ledger_update` | `auditIssues[].problem` | 字符串 | 是 | Explain what the source supports and where the manuscript exceeds or misstates it. |
| `paper_ledger_update` | `auditIssues[].suggestion` | 字符串 | 是·可空 | Suggest a correction to the attribution, wording or supporting reference. |
| `paper_ledger_update` | `entries` | 对象数组 | 是·可空 | Supply up to 200 changed sources. An audit with no metadata changes can use an empty list. |
| `paper_ledger_update` | `entries[].key` | 字符串 | 是 | Use the exact bibliography key to add or update. |
| `paper_ledger_update` | `entries[].status` | 字符串 | 是 | Use verified, mismatch, unverified or hallucinated according to the evidence. Only a separate user decision can establish user_accepted. |
| `paper_ledger_update` | `entries[].role` | 字符串 | 是·可空 | Identify the source as the problem’s origin, a prior result, a method or a direct dependency. |
| `paper_ledger_update` | `entries[].motivation` | 字符串 | 是·可空 | Explain the specific mathematical purpose of including the source. |
| `paper_ledger_update` | `entries[].verifiedNote` | 字符串 | 是·可空 | Locate what you read and state what it establishes. Begin with "abstract-only:" if only the abstract was available. |
| `paper_ledger_update` | `entries[].title` | 字符串 | 是·可空 | The title as published or posted. |
| `paper_ledger_update` | `entries[].authors` | 字符串数组 | 是·可空 | The credited authors in source order. |
| `paper_ledger_update` | `entries[].year` | 字符串 | 是·可空 | The publication or preprint year of the cited version. |
| `paper_ledger_update` | `entries[].venue` | 字符串 | 是·可空 | The journal, proceedings or repository of the cited version. |
| `paper_ledger_update` | `entries[].arxiv` | 字符串 | 是·可空 | The confirmed arXiv identifier, with version when relevant. |
| `paper_ledger_update` | `entries[].doi` | 字符串 | 是·可空 | The confirmed DOI of the cited work. |
| `paper_ledger_update` | `entries[].verificationNote` | 字符串 | 是·可空 | Record how an identification problem was investigated or corrected when that history matters. |
| `paper_ledger_update` | `entries[].sourceUrl` | 字符串 | 是·可空 | A direct link to the source actually consulted. |
| `paper_ledger_update` | `entries[].correctedBibtex` | 字符串 | 是·可空 | A checked replacement BibTeX entry using the same key when metadata needs correction. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `paper_ledger_update` | `pre_draft` | Pre-draft source check recorded for {{version}}. {{countsByStatus}} |
| `paper_ledger_update` | `pre_draft` · 空记录理由不明 | Supply the checked entries or explicitly record that this paper needs no external references. |
| `paper_ledger_update` | `revision` | Ledger updates recorded. No in-text audit is certified by this update. |
| `paper_ledger_update` | `revision` · 没有更新条目 | Supply at least one source to update for this revision. |
| `paper_ledger_update` | `audit` | Audit recorded for {{version}}, round {{round}}. Recorded verdict {{auditVerdict}}. {{openIssues}} |
| `paper_ledger_update` | `audit` · 缺可靠比较 | A local comparison cannot establish coverage of the changes. Check citation use throughout this version. |
| `paper_ledger_update` | 台账保存，有实际同步的书目时追加 | Synchronized bibliography keys for {{version}} — {{syncedBibKeys}}. Report changed keys to the Editor for a rebuild. |
| `paper_ledger_update` | 冻结稿 | The ledger was updated. The frozen bibliography was left unchanged. |
| `paper_ledger_update` | 存在阻断且未通过 | The audit records issues-found. Check the listed citation discrepancies and unresolved delivery keys. |
| `paper_ledger_update` | 发现过去调查但已弃用 | These earlier findings are outside the current delivery set. They remain in the ledger history. |
| `paper_ledger_update` | 接入时 `user_accepted` 被拒 | This role cannot record an author’s acceptance. Use the status established by your own checks. |
| `paper_ledger_update` | 局部复审无显式结论 | A local recheck requires stage audit and an explicit verdict on the assigned text. |
| `paper_ledger_update` | 书目或审计对象漂移 | The citation context changed. Some ledger updates may be saved. Check the entries and report the affected text to the Editor for a fresh audit. |
| `paper_ledger_update` | 台账已写但独立回执不明 | The ledger update is recorded. The audit for this version and round remains unconfirmed. |

## T41 paper_dispatch

严格声明中 `action` 可空，分派缺省为 `dispatch`，其余动作须明选。每次只替单人或一批填写一组。`items[]` 使用外层版本。异步收件用 [P8](../paper.md#p8-异步交付)，仅有运行编号时不承诺自动唤醒。`stop` 可能只确认发起停止。`start_polish` 和 T34 的 `polish` 是两条入口，已有新版本就续办。提案在本稿内记录，不改变来源图。 批次只投递各人的一项；共享文件指定唯一写入者，并行交回用 [P4](../paper.md#p4-writer) 的并行句。

派工层首稿检查大纲及台账，旧档的已验证或用户接受条目也可能满足程序前置条件。Referee 与非建池 Citation 的轮号上限在两条管线各为 2，不能用声明上界 20 或重用旧轮次突破。`revision` 附加文献和 `audit` 终审的旧实现混用风险见 [P5](../paper.md#p5-citation)。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `paper_dispatch` | `dispatch` | `role`、`task` 或 `items`，按角色补充 | Assign one task or a batch of independent tasks for this version. Keep concurrent writes disjoint. Give blind readers only approved manuscript-based context. |
| `paper_dispatch` | `status` | 可选 `runId` | Inspect a particular run or the known runs for this paper when recovery or coordination requires it. |
| `paper_dispatch` | `result` | `runId` | Recover the result of one run or its current state if unfinished. |
| `paper_dispatch` | `stop` | `runId` | Request a stop of one assignment on this paper. |
| `paper_dispatch` | `start_polish` | 须用户要求和冻结基稿 | Open or rejoin a user-requested revision of the current frozen paper. |
| `paper_dispatch` | `propose_refinement` | `targetFactIds`、`motivation`、`candidateArgument`，多源需定位 | Describe a substantive change to a mounted proof for separate authorization. This action starts no refinement. |
| `paper_dispatch` | `list_proposals` | 本稿 | Read proof-change proposals and recorded decisions for this paper. |
| `paper_dispatch` | `role` = `writer` | 初稿须有有效大纲和写前文献，闭包至少 10 项需 `factIds` | Assign a writable part of the active manuscript. Draft work requires a completed outline and an initial citation record. For a draft closure of ten or more Facts, select pivot Fact IDs. |
| `paper_dispatch` | `role` = `referee` | 按轮，后续可附 `authorResponse` | Request an independent mathematical review of the selected text. Supply earlier responses for a recheck without exposing project materials. |
| `paper_dispatch` | `role` = `citation` | `stage`，审计按轮 | Select initial reference checking, an update to the bibliography or an audit of claims in the manuscript. |
| `paper_dispatch` | `role` = `reader` | `mode` | Request a reading of the skeleton, delivered manuscript or revised manuscript in the corresponding mode. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `paper_dispatch` | `action` | 字符串 | 是·可空 | Choose dispatch by default, inspect or stop a run, open a guided revision or manage proof-change proposals. |
| `paper_dispatch` | `runId` | 字符串 | 是·可空 | For result or stop, identify one run from this paper. For status, null lists the available runs. |
| `paper_dispatch` | `theme` | 字符串 | 是·可空 | The user’s focus for a guided revision. Defaults to structure. |
| `paper_dispatch` | `revisionScope` | 字符串 | 是·可空 | The planned extent of revision. Defaults to prose_only for a prose theme and math otherwise. |
| `paper_dispatch` | `instructions` | 字符串 | 是·可空 | State the user’s requested change to the frozen base. |
| `paper_dispatch` | `role` | 字符串 | 是·可空 | Choose the specialist for a single assignment. Leave null for a batch. |
| `paper_dispatch` | `task` | 字符串 | 是·可空 | State the precise question, deliverable and relevant context for that specialist. |
| `paper_dispatch` | `stage` | 字符串 | 是·可空 | For Citation, use pre_draft for initial checks, revision to add sources or audit to check the text. |
| `paper_dispatch` | `mode` | 字符串 | 是·可空 | For Reader, select skeleton-check, delivery-checkup or post-revision-checkup to match the assigned version and purpose. |
| `paper_dispatch` | `version` | 字符串 | 是·可空 | The manuscript version for the assignment or whole batch. Defaults to the Editor’s active version. |
| `paper_dispatch` | `section` | 字符串 | 是·可空 | Identify the part of the argument assigned to the writer. |
| `paper_dispatch` | `factIds` | 字符串数组 | 是·可空 | Give the full IDs of the pivotal source results for this writing task. Keep source identifiers out of blind assignments. |
| `paper_dispatch` | `files` | 字符串数组 | 是·可空 | List the manuscript paths assigned to the writer. |
| `paper_dispatch` | `round` | 整数 | 是·可空 | For Referee or a citation audit, use the next round for this role and version, at most two. Null lets the service assign it. Leave null for pre_draft or revision source updates. |
| `paper_dispatch` | `authorResponse` | 字符串 | 是·可空 | For a later blind review, give the response to each prior finding with manuscript locations. |
| `paper_dispatch` | `parallelGroup` | 字符串 | 是·可空 | Optional label for a batch of independent assignments. |
| `paper_dispatch` | `sourceProjectId` | 字符串 | 是·可空 | Identify the mounted source for a proposal. A sole source can be inferred. |
| `paper_dispatch` | `sourceArtifactId` | 字符串 | 是·可空 | Select the mounted proof version for the proposal, especially when a project supplies several versions. |
| `paper_dispatch` | `changeCategory` | 字符串 | 是·可空 | Use substantive_math by default, or specify eliminate_lemma, change_assumption, replace_external_theorem or structural_rebuild. |
| `paper_dispatch` | `targetFactIds` | 字符串数组 | 是·可空 | For a proposal, identify 1–64 source results affected by the mathematical change using full IDs. |
| `paper_dispatch` | `motivation` | 字符串 | 是·可空 | Explain why the change to the proof is needed and why editing the exposition alone would be insufficient. |
| `paper_dispatch` | `candidateArgument` | 字符串 | 是·可空 | Give the proposed alternative argument with its assumptions, dependencies and unresolved steps. |
| `paper_dispatch` | `affectedSections` | 字符串数组 | 是·可空 | Identify up to 32 manuscript sections whose content would change. |
| `paper_dispatch` | `idempotencyKey` | 字符串 | 是·可空 | For a proposal, identify this one request. Reuse it only with unchanged content. |
| `paper_dispatch` | `suggestedScope` | 对象 | 是·可空 | Suggest limits for a possible refinement task. The proposal grants no authority. |
| `paper_dispatch` | `suggestedScope.taskType` | 字符串 | 是·可空 | Suggest replace, bypass, consolidate or rebuild. Defaults to replace. |
| `paper_dispatch` | `suggestedScope.forbidFactIds` | 字符串数组 | 是·可空 | Indicate results the proposed proof should avoid directly and indirectly. |
| `paper_dispatch` | `suggestedScope.preserveFactIds` | 字符串数组 | 是·可空 | Identify results that the revised proof should retain. |
| `paper_dispatch` | `suggestedScope.preferredMethods` | 字符串数组 | 是·可空 | Approaches worth trying, if applicable. |
| `paper_dispatch` | `suggestedScope.excludedMethods` | 字符串数组 | 是·可空 | Approaches to avoid. Keep these separate from preferred methods. |
| `paper_dispatch` | `suggestedScope.objective` | 字符串 | 是·可空 | State the proposed mathematical objective. Defaults to an excerpt from the motivation. |
| `paper_dispatch` | `items` | 对象数组 | 是·可空 | Supply up to eight independent assignments. Leave the corresponding single-assignment fields null. Stage, mode and round follow the same rules for each item. |
| `paper_dispatch` | `items[].role` | 字符串 | 是 | Choose the specialist for this assignment. |
| `paper_dispatch` | `items[].task` | 字符串 | 是 | Give this specialist a self-contained brief. Other batch items are separate assignments. |
| `paper_dispatch` | `items[].stage` | 字符串 | 是·可空 | The Citation stage for this item only. |
| `paper_dispatch` | `items[].mode` | 字符串 | 是·可空 | The reading mode for this Reader assignment. |
| `paper_dispatch` | `items[].section` | 字符串 | 是·可空 | The section for this writer within the shared manuscript version. |
| `paper_dispatch` | `items[].factIds` | 字符串数组 | 是·可空 | Select the pivot Facts for this writer’s part of the argument. Leave null for blind review. |
| `paper_dispatch` | `items[].files` | 字符串数组 | 是·可空 | Select paths for this writer that no other concurrent assignment will edit. |
| `paper_dispatch` | `items[].round` | 整数 | 是·可空 | For Referee or a citation audit only, use the next round for this role and version, subject to the same limit as a single request. |
| `paper_dispatch` | `items[].authorResponse` | 字符串 | 是·可空 | Responses relevant to this later Referee assignment, with the affected manuscript locations. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `paper_dispatch` | `dispatch` 成功 | Accepted runs {{runIds}}. {{returnRoute}} |
| `paper_dispatch` | `dispatch` · 部分启动 | Only the listed runs were accepted. Review each failed assignment separately and retain the successful run IDs. |
| `paper_dispatch` | `status` 成功 | Run states for this paper follow. |
| `paper_dispatch` | `status` · 无可见运行 | No runs are visible for this paper in the current record. |
| `paper_dispatch` | `result` 成功 | Recorded result for {{runId}}, role {{role}}, version {{version}} follows. |
| `paper_dispatch` | `result` · 尚未返回 | Run {{runId}} has no final result yet. {{returnRoute}} |
| `paper_dispatch` | `stop` 成功 | Stop requested for {{runId}}. Check the final state and any files already written. |
| `paper_dispatch` | `stop` · 无法定位 | Check the run ID in this paper’s dispatch records. |
| `paper_dispatch` | `start_polish` 成功 | Working version {{version}} uses frozen base {{baseVersion}}. Planned scope {{revisionScope}}. |
| `paper_dispatch` | `start_polish` · 缺基稿 | A guided revision needs a current frozen READY version. |
| `paper_dispatch` | `propose_refinement` 成功 | Proposal {{proposalId}} was recorded for {{sourceProjectId}}. It awaits a separate decision. |
| `paper_dispatch` | `propose_refinement` · 仅编辑问题 | Handle changes of prose, notation, order or expansion of existing steps through the manuscript assignments. |
| `paper_dispatch` | `list_proposals` 成功 | This paper’s proposals and recorded launch states follow. |
| `paper_dispatch` | `list_proposals` · 无提案 | This paper has no recorded proof-change proposals. |
| `paper_dispatch` | `returnRoute` 已有异步回送 | Results will be delivered as the runs finish. End this turn when waiting for them. Do not poll. |
| `paper_dispatch` | `returnRoute` 只有运行号 | Automatic delivery is unconfirmed. Keep the run IDs for a later status or result check. |
| `paper_dispatch` | 未开始首稿写作 | The draft needs a substantive outline and an initial citation check before writing can begin. Missing {{prerequisites}}. |
| `paper_dispatch` | 支点不足 | This draft has {{totalFacts}} source Facts. Select the pivotal Fact IDs for each writing assignment. |
| `paper_dispatch` | 已到轮次上限 | The review limit for {{role}} on {{version}} has been reached. Report remaining blockers and retain a draft if delivery requirements are unmet. |
| `paper_dispatch` | 修订已开 | The existing revision {{version}} was reopened. Its saved plan still applies. |
| `paper_dispatch` | 提案未开始精炼 | The proposal remains pending. No source change, publication or manuscript rebinding has been authorized. |
| `paper_dispatch` | 原记录已存在 | Recovered proposal {{proposalId}} for the original request. No second proposal was created. |

## T42 paper_deliver

首稿固定 `math`。修订必须按实际变化选择，`theme` 或先前计划不替代判定。外部版本缺省见 [T34](manuscript.md#t34-math_paper)，本表的 `version` 只给 Editor。T34 无 `staleDiffSummary`。两入口均采用 [B32 原始标记检查](../../design/paper-studio-2.0-methodology.md#未完成标记的交付检查)。下方待修回执仅在定位器和检查覆盖两入口后启用。旧版若明确看到未完成标记，需报告判定与稿件不符。

有文件、门禁结论、晋升、冻结、附件暂存与外部发布是不同事件。正文和随包分发的引用均核，正文有引文时还须有适配语境的审计。首稿与数学修订核对独立审稿的当前正文摘要及遗留问题，不把 `verdict` 简化为唯一判定。只选择实际出现的阻断和例外。读后诊断另行处理，不能代为发起修订。 同版首次晋升和诊断缺项按 [P8](../paper.md#p8-异步交付) 处理。T34 与 T42 的冻结稿复查失败都不能发“仍是草稿”；只在晋升有据时宣称当前版改变。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `paper_deliver` | `revisionScope` = `math` | 首稿，或修订涉及数学、结构，或范围留空 | Use for first drafts, changes to statements, formulas, proofs or structure, and uncertain scope. Current mathematical review is required. |
| `paper_deliver` | `revisionScope` = `citation_only` | 修订只改文献、引文或背景 | Recheck sources and the use of citations. A prior mathematical review carries over only if every file except .bib matches the frozen READY base. |
| `paper_deliver` | `revisionScope` = `prose_only` | 修订只改行文或版式 | A prior review carries over only if the normalized body matches the frozen READY base. Citation evidence also requires matching citation context. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `paper_deliver` | `version` | 字符串 | 是·可空 | Choose the manuscript version to evaluate. Null uses the version bound to this Editor. |
| `paper_deliver` | `revisionScope` | 字符串 | 是·可空 | For guided revisions, report the scope of the actual changes. Null defaults to math. First drafts always receive the mathematical checks. |
| `paper_deliver` | `waiveIssues` | 对象数组 | 是·可空 | List only individually authorized exceptions to eligible Referee findings. Source, build and citation requirements cannot be waived. |
| `paper_deliver` | `waiveIssues[].issueId` | 字符串 | 是 | Copy the exact open Referee issue ID covered by the decision. |
| `paper_deliver` | `waiveIssues[].reason` | 字符串 | 是 | State the specific reason for accepting this exception. |
| `paper_deliver` | `confirmMicroEdit` | 布尔 | 是·可空 | Set true only for a confirmed nonmathematical micro-edit since the last mathematical review. This cannot replace a missing review. |
| `paper_deliver` | `staleDiffSummary` | 字符串 | 是·可空 | Describe the checked wording differences and why they leave the mathematics unchanged when confirming a micro-edit. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `paper_deliver` | 判定通过且已晋升 | {{version}} is READY, frozen and current. Check the delivery manifest for warnings and any recorded exceptions. |
| `paper_deliver` | 已冻结且复查通过 | The selected frozen version {{version}} passed this check. Current version {{currentVersion}}. |
| `paper_deliver` | 已冻结复查未过且原冻结记录不变 | Recheck failed for {{version}}. Its recorded frozen status is unchanged. Current version {{currentVersion}}. {{blockers}} |
| `paper_deliver` | 首稿被拦 | {{version}} remains a draft. The following requirements are unmet. {{blockers}} |
| `paper_deliver` | 修订被拦 | Revision {{version}} remains a draft. The frozen base {{baseVersion}} is unchanged. {{blockers}} |
| `paper_deliver` | 空 PDF 或构建失败 | A successful build with a nonempty PDF is required for this version. |
| `paper_deliver` | 摘要已过期 | The build predates the current files. Recompile this version, including any bibliography changes. |
| `paper_deliver` | 未解析引用 | Unresolved references or citation keys remain. {{locations}} |
| `paper_deliver` | 显式缺口或占位 · B32 | Unfinished manuscript material at {{file}} line {{line}}. {{marker}} remains in the source. Refer the passage to the Writer before delivery. |
| `paper_deliver` | 来源不再支持主结论 | The source check failed for {{affectedHeadlines}}. Review the exact pinned version and the affected claims. |
| `paper_deliver` | 交付键缺证 | These cited or distributed keys lack acceptable evidence. {{keys}} Have Citation check the entries and the Writer address unsupported uses. Keep unresolved keys listed as blockers. |
| `paper_deliver` | 历史调查不在交付集 | The listed findings concern earlier research outside this delivery. They remain in the ledger history. |
| `paper_deliver` | 已有用户决定 | The manifest records author-accepted references separately from independently verified entries. {{keys}} |
| `paper_deliver` | 无审计或语境已变化 | The current citation use lacks a matching audit. Request a citation audit of the affected claims, or a full audit if the comparison is incomplete. |
| `paper_deliver` | 仍有引文疑点 | The citation audit records unresolved discrepancies. {{findings}} |
| `paper_deliver` | 沿用基稿引文证据 | The unchanged citation context matches the frozen READY base. Citation evidence was inherited for this prose-only revision. |
| `paper_deliver` | 缺独立盲审 | This version still requires an independent mathematical review. |
| `paper_deliver` | 正文与盲审不符 | The manuscript has changed since review. Mathematical changes require a fresh review. Only a verified wording-only micro-edit is eligible for confirmation. |
| `paper_deliver` | 盲审遗留 | Open must-fix findings remain. {{issueIds}} |
| `paper_deliver` | 已应用例外 | The manifest records the following exceptions and their reasons. {{exceptions}} |
| `paper_deliver` | 交付物齐备 | The PDF, source archive and delivery manifest were prepared for {{version}}. No external submission was made. |
| `paper_deliver` | 暂存部分失败 | The delivery decision is recorded. Only the following attachments were staged successfully. {{stagedFiles}} |
| `paper_deliver` | 主编首次通过且待诊断 | Request one {{checkupMode}} reading for {{version}}. This diagnosis does not delay delivery. |
