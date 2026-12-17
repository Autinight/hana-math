# T34–T38 · 论文来源、稿件和编译

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T34](#t34-math_paper) | `math_paper` | 外部管理者 | Choose research sources, manage paper versions and check delivery. A separate proposal decision can start proof refinement in the source project. |
| [T35](#t35-paper_source_graph) | `paper_source_graph` | Editor、Writer、Citation | Trace a paper’s main claims through the mounted proof skeleton or inspect verified results in a source project. The live project graph may extend beyond a pinned proof. |
| [T36](#t36-paper_source_memory) | `paper_source_memory` | Editor、Writer、Citation | Read research notes, notation and background in a mounted project. These records can explain a choice of method or terminology but cannot establish a theorem. |
| [T37](#t37-paper_file) | `paper_file` | 五个论文角色，按人裁剪 | Read paper workspace files and make authorized edits in the active version. |
| [T38](#t38-paper_compile) | `paper_compile` | Editor、Writer | Compile a manuscript in the managed TeX environment. Inspect build diagnostics and page count independently of mathematical and citation reviews. |

## T34 math_paper

外部入口。多来源和单一固定来源分别可用本表、[T45](proof.md#t45-create_paper_from_artifact)。不要用 `create` 续写。`deliver` 与主编的 [T42](review.md#t42-paper_deliver) 共用判定和回执，角色可用的修复动作不同。`currentVersion` 指当前定稿，`latestVersion` 可指未通过的新版。 只在出现交付动作时取相应范围说明。外部调用者没有 T37、T38、T41。T42 的阻断项只给状态、原因和定位，去掉内部编辑、直接编译和派工指令；需修订时另选下表的外部建议。

公开 `resume` 新建会话时曾复用首稿开场，接线时用 [P2](../paper.md#p2-续写和受指导修订)。`authorize_proposal` 把提案交给源项目时，完整保留候选论证为提案材料，不能把拼接后截断的 objective 当完整输入。已有授权的恢复分支只取原决定。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_paper` | `list_sources` | 可选 `includeSubprojects` | Find research projects that can supply results for a manuscript. |
| `math_paper` | `inspect_source` | `projectId` | Inspect one source’s completion record and possible headline results before choosing what to write. |
| `math_paper` | `role_status` | 无 | Check which writing and review roles are ready. |
| `math_paper` | `create` | `sources` | Create a workspace with the selected main results and their dependencies. Automatic drafting is on by default. |
| `math_paper` | `resume` | `paperId` | Continue work on the latest version or attach a missing Editor to the same workspace. |
| `math_paper` | `polish` | `paperId`，已冻结 `READY` 基稿 | Open an authorized guided revision from the current frozen paper. The base stays fixed. |
| `math_paper` | `list` | 可选 `includeArchived`、`query` | Find papers and compare their latest work with their current frozen versions. |
| `math_paper` | `status` | `paperId` | Read version, build, review and source status, including changes since a proof was pinned. |
| `math_paper` | `deliver` | `paperId`，建议明确 `version` | Evaluate the selected files and prepare delivery materials. For guided revisions, state the actual scope of changes. |
| `math_paper` | `archive` | `paperId` | Change whether the paper appears in the default list. The workspace is retained. |
| `math_paper` | `list_proposals` | 可选 `paperId` | Read proof-change proposals, authorization decisions and recorded launch progress. |
| `math_paper` | `authorize_proposal` | `paperId`、`proposalId`，初次 `authorized` 为真 | Start refinement only on a separate user or Director decision. This leaves the paper’s source and publication decision unchanged. |
| `math_paper` | `reject_proposal` | `paperId`、`proposalId` | Record a decision against a pending proposal without changing its source project. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_paper` | `action` | 字符串 | 是 | Select the source, workspace, delivery or proposal operation. |
| `math_paper` | `projectId` | 字符串 | 是·可空 | For inspect_source, give the intended source project ID. |
| `math_paper` | `includeSubprojects` | 布尔 | 是·可空 | Include child projects in list_sources. Defaults to false. |
| `math_paper` | `paperId` | 字符串 | 是·可空 | Select the existing paper for a workspace action or proposal decision. On list_proposals, null searches across papers. On create, null assigns a new ID. |
| `math_paper` | `title` | 字符串 | 是·可空 | Optional title for a new paper. Defaults to a title derived from its sources. |
| `math_paper` | `brief` | 字符串 | 是·可空 | Give the audience, scope, attribution and presentation requirements known for this paper. |
| `math_paper` | `autoDraft` | 布尔 | 是·可空 | On create, defaults to true. Use false for a workspace alone. On resume, false suppresses the opening message only when attaching a new Editor. |
| `math_paper` | `idempotencyKey` | 字符串 | 是·可空 | For create, identify one workspace request. Keep the same key and inputs when recovering that request. |
| `math_paper` | `sources` | 对象数组 | 是·可空 | For create, supply 1–16 source selections defining the paper’s main mathematical results. |
| `math_paper` | `sources[].projectId` | 字符串 | 是 | The source project for this selection. |
| `math_paper` | `sources[].artifactId` | 字符串 | 是·可空 | Pin one valid Proof Artifact or leave null to use the project directly. |
| `math_paper` | `sources[].artifactContentHash` | 字符串 | 是·可空 | For a pinned version, optionally check its complete content hash. The resolved version and hash stay fixed. |
| `math_paper` | `sources[].label` | 字符串 | 是·可空 | A short label distinguishing this source in the paper workspace. |
| `math_paper` | `sources[].headlineFactIds` | 字符串数组 | 是·可空 | Select up to 64 verified results by full ID. Pinned selections must lie in the proof closure. An empty selection uses the version roots or the direct project’s completion Facts. |
| `math_paper` | `proposalId` | 字符串 | 是·可空 | Identify the exact proposal on this paper for an authorization or rejection. |
| `math_paper` | `authorized` | 布尔 | 是·可空 | Set true only for the initial decision to start refinement. To recover a resumable launch, keep the same IDs and leave this null. |
| `math_paper` | `baseArtifactId` | 字符串 | 是·可空 | Select an authorized proof baseline for the proposal. Without an override the proposed version takes precedence, then the canonical selection, then an available valid version. Recovery keeps the original baseline. |
| `math_paper` | `branchName` | 字符串 | 是·可空 | Optional name for the proposed refinement branch. Keep the recorded name on recovery. |
| `math_paper` | `reason` | 字符串 | 是·可空 | Record the reason for rejecting this proposal. |
| `math_paper` | `theme` | 字符串 | 是·可空 | The requested focus for polish. Defaults to structure. Choose prose or custom for other directions. |
| `math_paper` | `revisionScope` | 字符串 | 是·可空 | For polish, give the plan (prose defaults to prose_only, otherwise math). To reuse a review at delivery, prose_only requires a matching normalized body and citation_only requires every file except .bib to match. Use math for other or uncertain changes. Null defaults to math. |
| `math_paper` | `instructions` | 字符串 | 是·可空 | Supply the specific direction for resuming work or revising the frozen paper. |
| `math_paper` | `version` | 字符串 | 是·可空 | For delivery, give the exact version, such as v2. Specify the working revision to check it. Null prefers the current frozen version, then the latest. |
| `math_paper` | `includeArchived` | 布尔 | 是·可空 | Include archived papers in list or in a cross-paper proposal search. Defaults to false. |
| `math_paper` | `archived` | 布尔 | 是·可空 | For archive, true hides the workspace from the default list. False restores visibility. Defaults to true. |
| `math_paper` | `query` | 字符串 | 是·可空 | Filter the paper or proposal list by text. |
| `math_paper` | `fields` | 字符串数组 | 是·可空 | Return selected list fields or leave null for the standard view. |
| `math_paper` | `limit` | 整数 | 是·可空 | Limit a paper or proposal list page to 1–100 entries. |
| `math_paper` | `cursor` | 字符串 | 是·可空 | Continue the same source, list, role or manuscript status read with its returned nextCursor. |
| `math_paper` | `waiveIssues` | 对象数组 | 是·可空 | List only individually authorized exceptions to eligible Referee findings. Source, build and citation requirements cannot be waived. |
| `math_paper` | `waiveIssues[].issueId` | 字符串 | 是 | Copy the exact open Referee issue ID covered by the decision. |
| `math_paper` | `waiveIssues[].reason` | 字符串 | 是 | State the specific reason for accepting this exception. |
| `math_paper` | `confirmMicroEdit` | 布尔 | 是·可空 | Set true only for a confirmed nonmathematical micro-edit since the last mathematical review. This cannot replace a missing review. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_paper` | `list_sources` 成功 | Available source projects follow. |
| `math_paper` | `list_sources` · 无匹配 | No source projects were returned for this selection. |
| `math_paper` | `inspect_source` 成功 | Source summary for {{projectId}} follows. {{completionState}} |
| `math_paper` | `inspect_source` · 源不可查 | The requested source could not be inspected. Check the accessible project list. |
| `math_paper` | `role_status` 成功 | Role readiness follows. {{readiness}} |
| `math_paper` | `role_status` · 未就绪 | The following roles still need configuration before automated drafting. {{roles}} |
| `math_paper` | `create` 成功 | Paper {{paperId}} was created. Its source selection and Editor status follow. |
| `math_paper` | `create` · 无主结论 | Select verified headline results for each source without a usable default. |
| `math_paper` | `resume` 成功 | Resume request recorded for {{paperId}}, version {{version}}. {{editorState}} |
| `math_paper` | `resume` · 编辑会话不明 | Check paper status for an existing session and the last accepted direction before sending another message. |
| `math_paper` | `polish` 成功 | Revision {{version}} was created from {{baseVersion}}. {{editorState}} |
| `math_paper` | `polish` · 缺基稿 | Guided revision requires a frozen READY base. Check the current draft and unresolved issues. |
| `math_paper` | `list` 成功 | Matching workspaces follow. {{continuation}} |
| `math_paper` | `list` · 无匹配 | No papers matched the selected filters. |
| `math_paper` | `status` 成功 | Status for {{paperId}} follows. Current version {{currentVersionOrNone}}. Latest version {{latestVersion}}. |
| `math_paper` | `status` · 部分来源未核实 | Some source checks are unavailable. No conclusion about those sources’ current validity can be drawn. |
| `math_paper` | `deliver` 返回判定，使用对应版本的 T42 状态句 | Delivery check for {{paperId}}. {{deliveryReceipt}} |
| `math_paper` | 外部可协调且需要返修 | Ask the Editor to coordinate the required repairs and checks for {{version}}. |
| `math_paper` | `deliver` · 无有效 PDF | The selected version has no usable PDF. Have the Editor arrange a successful build of that version. |
| `math_paper` | `archive` 成功 | Archive setting for {{paperId}} is now {{archived}}. |
| `math_paper` | `archive` · 未确认 | Check the list with archived papers included before changing visibility again. |
| `math_paper` | `list_proposals` 成功 | Proposal records follow. {{continuation}} |
| `math_paper` | `list_proposals` · 未找到 | No proposals matched these filters. |
| `math_paper` | `authorize_proposal` 成功 | Authorization recorded for {{proposalId}}. Launch state {{launchStatus}}. {{taskLink}} |
| `math_paper` | `authorize_proposal` · 未授权 | No initial authorization is recorded. Obtain a decision on this proposal and baseline. |
| `math_paper` | `reject_proposal` 成功 | Proposal {{proposalId}} was rejected. The source project was unchanged. |
| `math_paper` | `reject_proposal` · 非待决定 | Check the recorded decision and any existing refinement link. |
| `math_paper` | 同题已有稿件，重放成功 | Recovered paper {{paperId}} for this creation request. No duplicate workspace was created. |
| `math_paper` | 工作区已在，首稿启动失败 | Paper {{paperId}} exists. Check the Editor configuration and resume this workspace when ready. |
| `math_paper` | 固定来源换版 | A different source version is now available. The manuscript remains pinned to {{artifactId}}. |
| `math_paper` | 固定来源不可用 | The original binding could not be validated. Inspect the pinned version and the affected claims before delivery. |
| `math_paper` | 主结论在固定闭包外 | Select headline results from the chosen version’s verified dependency closure. |
| `math_paper` | 已授权，开工中断且可恢复 | Check refinementLink.launchStatus in list_proposals. For this resumable operation, use authorize_proposal with the original IDs and a null authorization value. |
| `math_paper` | `kickoff_unconfirmed` | The refinement task is already authorized. Check the bound Refiner session. Do not resend the opening message. |
| `math_paper` | 授权参数漂移 | The saved authorization fixes the baseline and branch name. Check the original proposal record. |
| `math_paper` | 收到 `READY` 但尚无诊断，仅外部 | No reading diagnosis has been confirmed for {{version}}. This does not change delivery status. |

## T35 paper_source_graph

`skeleton` 读全部来源，不把传入 `projectId` 当过滤条件。其余动作按挂载项目查现图，不能承诺返回历史固定版原文。首次建稿和交付仍要独立核对版本与有效性。沿用论文邻域的一至两跳，不能套入 [T24](graph.md#t24-graph_neighbors) 的新方向与半径。按[跨模块验收](../../design/worker-validation.md#正式数学文本的跨模块验收)核对完整命题，长记录按同版声明和[续读回执](../receipts.md#续读回执)处理。

固定稿件的结果按项目、固定版本、内容哈希与 Fact 对照。Editor、Writer、Citation 若只能查现图，不把同号、指针或骨架摘要当成固定证明正文；只在同版对应确有证据时使用该证明。无法核对则给下列缺证回执，向 Editor 报告或保留阻断，不虚构历史读取入口。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `paper_source_graph` | `skeleton` | 全部挂载 | Locate headline statements and premises across the mounted sources in dependency order. The skeleton does not supply full proofs. |
| `paper_source_graph` | `map` | 多源需 `projectId` | Inspect one source project’s live dependency map and subgoals. |
| `paper_source_graph` | `get` | `factId`，多源需 `projectId` | Read one verified source Fact with its statement, proof and direct premises. |
| `paper_source_graph` | `batch_get` | `factIds`，多源需 `projectId` | Read selected source Facts together and identify any records that could not be read. |
| `paper_source_graph` | `search` | `query`，多源需 `projectId` | Find candidate results in one project by mathematical terms. |
| `paper_source_graph` | `neighbors` | `anchorId`，多源需 `projectId` | Inspect the local relationships of a source Fact or subgoal. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `paper_source_graph` | `action` | 字符串 | 是 | Select the combined skeleton or a project-specific read. |
| `paper_source_graph` | `projectId` | 字符串 | 是·可空 | Leave null for the combined skeleton. For other reads select one mounted project when there are several. A sole project is selected automatically. |
| `paper_source_graph` | `factId` | 字符串 | 是·可空 | For get, the complete 16-character lowercase hexadecimal Fact ID. |
| `paper_source_graph` | `factIds` | 字符串数组 | 是·可空 | For batch_get, supply 1–64 complete Fact IDs from a single project. Repeated IDs are read once. |
| `paper_source_graph` | `query` | 字符串 | 是·可空 | Distinctive terms in the result or proof to search for. |
| `paper_source_graph` | `anchorId` | 字符串 | 是·可空 | For neighbors, give a full Fact or subgoal ID from this project. |
| `paper_source_graph` | `depth` | 整数 | 是·可空 | For neighbors, choose one or two hops. Defaults to one. |
| `paper_source_graph` | `limit` | 整数 | 是·可空 | Return at most this many search matches, from 1 to 50. Defaults to 10. |
| `paper_source_graph` | `includeSolvedSubgoals` | 布尔 | 是·可空 | Include solved subgoals in the project map. Defaults to false. |
| `paper_source_graph` | `includeFolded` | 布尔 | 是·可空 | Include folded notes in the neighborhood. Defaults to false. |
| `paper_source_graph` | `includeVerified` | 布尔 | 是·可空 | Include notes already marked verified in the neighborhood. Defaults to false. |
| `paper_source_graph` | `expandEncapsulated` | 布尔 | 是·可空 | For get or batch_get, request available provenance and child records for an encapsulated import. Defaults to false. |
| `paper_source_graph` | ＋`cursor` | 字符串 | 是·可空 | Continue the same source read from the returned position with the same selection. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `paper_source_graph` | `skeleton` 成功 | The source skeleton contains {{totalFacts}} Facts. Headline results are marked. |
| `paper_source_graph` | `skeleton` · 闭包不完整 | The source skeleton could not be assembled. Check the listed missing or inconsistent records. |
| `paper_source_graph` | `map` 成功 | The current project map follows. {{continuation}} |
| `paper_source_graph` | `map` · 空图 | This view contains no visible project Facts. |
| `paper_source_graph` | `get` 成功 | Source Fact {{factId}} from {{projectId}} follows. {{continuation}} |
| `paper_source_graph` | `get` · 查不到 | The live source could not supply this record. Check its ID, project and pinned status separately. |
| `paper_source_graph` | 固定来源，现图未核同版 | This record is from the live project. Its correspondence to the pinned proof is unconfirmed. Do not use it as that proof. |
| `paper_source_graph` | 固定正文不可核 | The proof for {{factId}} in the pinned source could not be checked. Report the source gap rather than filling it from another version. |
| `paper_source_graph` | `batch_get` 成功 | Returned {{count}} distinct source Facts. |
| `paper_source_graph` | `batch_get` · 部分失败 | Only the readable records follow. The missing list identifies each unresolved Fact and its read status. |
| `paper_source_graph` | `search` 成功 | Ranked matches from {{projectId}} follow. {{continuation}} |
| `paper_source_graph` | `search` · 无命中 | No Facts matched “{{query}}” in the selected manuscript source. |
| `paper_source_graph` | `neighbors` 成功 | The neighborhood of {{anchorId}} follows. Linked notes are labeled separately. |
| `paper_source_graph` | `neighbors` · 无邻接 | No visible neighbors were found within the requested distance. |
| `paper_source_graph` | 多源不唯一 | Select one mounted projectId for this query. |
| `paper_source_graph` | 固定材料可读但失效 | The stored skeleton can be read, but the pinned proof has failed validation. Review the affected claims. |
| `paper_source_graph` | 未展开所有子记录 | Only {{returned}} of {{closureCount}} child records were returned. The encapsulated argument has not been fully retrieved. |
| `paper_source_graph` | 原文只到部分 | This is a fragment of {{factId}}. {{continuation}} |

## T36 paper_source_memory

仅查挂载项目。`authority` 与记录本身分开，命中 `verified` 标记也要以图中原证为准。`beforeId` 翻目录，新 `cursor` 只读未完的同版结果。不给盲读角色挂载或续读。旧版缺失或失败混回空值时只能说未获材料。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `paper_source_memory` | `gm_recent` | 多源需 `projectId` | Browse recent source notes by kind, author or subgoal. |
| `paper_source_memory` | `gm_search` | `query`，多源需 `projectId` | Find source notes by terms in their text and return matching entries by kind. |
| `paper_source_memory` | `gm_get` | `id`，多源需 `projectId` | Read the text and supporting material of one source note by ID. |
| `paper_source_memory` | `glossary` | 多源需 `projectId` | Inspect the project’s recorded definitions and notation. |
| `paper_source_memory` | `subgoals` | 多源需 `projectId`，可选 `subgoalId` 或 `status` | Inspect one subgoal or list the project’s subgoals in a selected state. |
| `paper_source_memory` | `project_docs` | 多源需 `projectId` | Read available problem, operator, narrative, guidance and completion records for context. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `paper_source_memory` | `action` | 字符串 | 是 | Choose a note directory, a particular note or background documents. |
| `paper_source_memory` | `projectId` | 字符串 | 是·可空 | Select a mounted source project. Null selects the only project when there is just one. |
| `paper_source_memory` | `query` | 字符串 | 是·可空 | For gm_search, give distinctive words or mathematical terms. |
| `paper_source_memory` | `id` | 字符串 | 是·可空 | For gm_get, the full 16-character lowercase hexadecimal note ID. |
| `paper_source_memory` | `kinds` | 字符串数组 | 是·可空 | Filter recent notes or search results by kind. Null or an empty list includes all visible kinds. |
| `paper_source_memory` | `author` | 字符串 | 是·可空 | For gm_recent, filter by the author in the source records. |
| `paper_source_memory` | `subgoal` | 字符串 | 是·可空 | For gm_recent, restrict notes to this linked subgoal. |
| `paper_source_memory` | `subgoalId` | 字符串 | 是·可空 | For subgoals, select one record. Leave null for the list. |
| `paper_source_memory` | `status` | 字符串 | 是·可空 | Filter a subgoal list by the recorded state. |
| `paper_source_memory` | `beforeId` | 字符串 | 是·可空 | For older notes in gm_recent, copy the previous page’s next_before_id. |
| `paper_source_memory` | `limit` | 整数 | 是·可空 | Maximum recent notes to return, from 1 to 50. Defaults to 20. |
| `paper_source_memory` | `limitPerKind` | 整数 | 是·可空 | Maximum search matches per kind, from 1 to 25. Defaults to 10. |
| `paper_source_memory` | `includeVerified` | 布尔 | 是·可空 | Include notes already marked verified after promotion. Defaults to false. |
| `paper_source_memory` | `includeFolded` | 布尔 | 是·可空 | Include notes folded under solved or abandoned subgoals. Defaults to false. |
| `paper_source_memory` | ＋`cursor` | 字符串 | 是·可空 | Continue the current note or document from the position returned for that same mounted source. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `paper_source_memory` | `gm_recent` 成功 | Recent note previews follow. {{olderNotes}} |
| `paper_source_memory` | `gm_recent` · 无记录 | No visible notes matched the selected filters. |
| `paper_source_memory` | `gm_search` 成功 | Matching note previews follow with their IDs. {{continuation}} |
| `paper_source_memory` | `gm_search` · 无命中 | No visible notes matched “{{query}}” in this search. |
| `paper_source_memory` | `gm_get` 成功 | Note {{id}} follows. {{continuation}} |
| `paper_source_memory` | `gm_get` · 读取失败 | The note could not be read from this mounted project. Check the selected source and full note ID. |
| `paper_source_memory` | `glossary` 成功 | The available glossary follows. {{continuation}} |
| `paper_source_memory` | `glossary` · 未取得 | No glossary entries were supplied for this project. |
| `paper_source_memory` | `subgoals` 成功 | The requested source subgoals follow. {{continuation}} |
| `paper_source_memory` | `subgoals` · 无匹配 | No visible subgoals matched the selection. |
| `paper_source_memory` | `project_docs` 成功 | Available project documents follow. {{continuation}} |
| `paper_source_memory` | `project_docs` · 部分缺失 | The following source materials could not be read. {{unavailableSections}} |
| `paper_source_memory` | 笔记超长 | Note {{id}} continues. Keep the source and note ID fixed and use the returned position for the next part. |
| `paper_source_memory` | 已有目录预览但整篇没有读到 | Only a preview was available. The full note remains unread. |

## T37 paper_file

通用 Description 供作者，其他角色按下表换用。`list`、`read` 共用，Referee 与 Citation 去掉两种写动作及相应参数。Reader 只保留指定诊断的 `write`。不把程序路径通配符当作本人任务。按[独立记录的写入权限](../../design/paper-studio-2.0-methodology.md#独立记录的写入权限)限制 Editor 的 `write` 和 `patch`，两者都不能代作独立记录。 盲读的目录、文件读取与原生入口都按 [P3、P9](../paper.md#p3-单次派工头) 核对；任务书有内部信息时只给获准片段，不把原文件列作可读替代。文件写权还须与本次派工分工取交集。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| Editor 替换 Description | Read paper workspace files. Edit only BRIEF.md, OUTLINE.md, NOTATION.md and STYLE_GUIDE.md. |
| Writer 追加一句 | Edit only assigned files in the working manuscript or NOTATION.md. Leave bibliography changes to Citation. |
| Referee 替换 Description | Read the manuscript and permitted review materials for this blind review. Use line numbers to locate findings. |
| Citation 替换 Description | Read the files needed to check references and their use. Submit bibliography changes through paper_ledger_update. |
| Reader 替换 Description | Read the assigned manuscript, approved brief and style guide, and any designated prior diagnosis. Only the requested diagnosis may be written. |
| Reader 替换 write | Write the complete diagnosis for the assigned version and reading mode. |
| 只读角色替换 action | List available files or read one of them. |
| Reader 替换 action | List or read the permitted files, or write the requested diagnosis. |
| 只读角色与 Reader 替换 path | A permitted path relative to this paper’s workspace. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `paper_file` | `list` | 可选 `dir` | List files visible under the chosen directory, including subdirectories. |
| `paper_file` | `read` | `path` | Read a file or an inclusive range of lines. |
| `paper_file` | `write` | `path`、`content` | Create or replace one permitted file with its complete new contents. |
| `paper_file` | `patch` | `path`、`oldText`、`newText` | Replace one uniquely matching passage in a permitted file. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `paper_file` | `action` | 字符串 | 是 | List, read, replace a file or change one passage. |
| `paper_file` | `dir` | 字符串 | 是·可空 | For list, a workspace-relative directory. Null lists the workspace from its root. |
| `paper_file` | `path` | 字符串 | 是·可空 | For read, write or patch, use a relative file path from this paper, including the version where applicable. |
| `paper_file` | `content` | 字符串 | 是·可空 | For write, give the whole file exactly as it should be saved. |
| `paper_file` | `oldText` | 字符串 | 是·可空 | For patch, copy a nonempty passage exactly once, without line-number prefixes. |
| `paper_file` | `newText` | 字符串 | 是·可空 | The complete replacement for oldText. An empty string removes the selected passage. |
| `paper_file` | `startLine` | 整数 | 是·可空 | First line to read, counting from 1. Defaults to the first line. |
| `paper_file` | `endLine` | 整数 | 是·可空 | Last line to read, inclusive. Defaults to the end of the file. |
| `paper_file` | `lineNumbers` | 布尔 | 是·可空 | Prefix each returned line with its number for locating passages. Defaults to false. |
| `paper_file` | ＋`cursor` | 字符串 | 是·可空 | Continue the same file range or directory from the returned position. Retain the version and line-number setting. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `paper_file` | `list` 成功 | Visible workspace paths follow. {{continuation}} |
| `paper_file` | `list` · 空目录 | There are no visible files under this directory. |
| `paper_file` | `read` 成功 | Lines {{startLine}}–{{endLine}} of {{totalLines}} follow. |
| `paper_file` | `read` · 文件未找到 | Check the visible file list for the exact path and version. |
| `paper_file` | `write` 成功 | Wrote {{path}}. {{versionEffect}} |
| `paper_file` | `write` · 拒写 | This file cannot be written by the current role in this version. |
| `paper_file` | `patch` 成功 | Updated the selected passage in {{path}}. |
| `paper_file` | `patch` · 不唯一 | The passage occurs more than once. Include enough surrounding text to identify a single occurrence. |
| `paper_file` | 未匹配 | The file no longer contains that exact text. Read the current passage before preparing another edit. |
| `paper_file` | Editor 或 Writer 触及独立证据 | Only the responsible reviewer or citation specialist can submit this independent record. |
| `paper_file` | 冻结稿正文 | The manuscript is frozen. Edits require an authorized working version. |
| `paper_file` | Reader 路径错误 | Use the diagnosis path assigned to this reading mode and version. |
| `paper_file` | 行内超长且传输未完 | This line continues in the next fragment. {{continuation}} |
| `paper_file` | 写入结果丢失 | Read the current contents of {{path}} before considering another edit. |

## T38 paper_compile

工作区与权限来自绑定。回执按实际摘要、日志及产物证据组装，不能倒推出审稿或交付状态。依据[未完成标记的交付检查](../../design/paper-studio-2.0-methodology.md#未完成标记的交付检查)，阶段 1 的骨架能编译，仍须阻止带占位的交付。

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `paper_compile` | `version` | 字符串 | 是·可空 | The manuscript version to build, such as v2. Null selects the version bound to this session. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `paper_compile` | 编译成功，页数和摘要按可核实项选用 | Build completed for {{version}}. {{pdfPages}} pages. Manuscript digest {{digest}}. |
| `paper_compile` | 排版警告 | The build produced layout warnings at {{locations}}. Check the affected displays and line breaks. |
| `paper_compile` | 交叉引用未解析 | Unresolved references remain in {{version}}. Check the indicated labels and cross-references. |
| `paper_compile` | 文献引用未解析 | Some citation keys did not resolve. Check the cited keys and the synchronized bibliography before rebuilding. |
| `paper_compile` | 编译失败 | Build failed for {{version}}. The available diagnostic excerpt follows. {{logExcerpt}} |
| `paper_compile` | 未能运行 | The managed compiler was unavailable. No new build result was obtained. |
| `paper_compile` | 编译后稿件改动 | The current manuscript differs from the last build. Compile this version again before delivery. |
