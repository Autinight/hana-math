# T49–T54 · 研究视野、证据与选题

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T49](#t49-math_horizons) | `math_horizons` | 外部助手、已核实的 Director | Find an idea, research direction, nomination or candidate question across projects. Open one record for its history and a current check of the evidence attached to its claims. |
| [T50](#t50-math_horizons_write) | `math_horizons_write` | 外部助手、已核实的 Director | Save or revise an idea or research direction, add an annotation, or connect the two. Sharing exposes only the current summary to project Mains. |
| [T51](#t51-math_horizons_curate) | `math_horizons_curate` | 外部助手、已核实的 Director | Review project nominations and develop candidate questions from selected material. These archive decisions do not create projects. |
| [T52](#t52-math_horizons_sources) | `math_horizons_sources` | 外部助手、已核实的 Director | Trace a lead to its original project, inspect a discovery review or check a specific Fact or proof version. Record what became of an individual contribution. |
| [T53](#t53-math_horizons_dialogue) | `math_horizons_dialogue` | 外部助手、已核实的 Director，查答复限原会话 | Ask the current Main a question or send a research instruction. Read the reply from the original session. Use math_goal for Goal control. |
| [T54](#t54-math_horizons_handoff) | `math_horizons_handoff` | 外部助手、已核实的 Director | Turn an open candidate into a project. Creating the workspace and starting its Goal are separate decisions. Use links to recover an earlier handoff across sessions. |

## T49 math_horizons

本页六项均为严格声明。按[档案与署名](../../architecture/horizons.md)识别实际外部调用者。T50–T54 的写入键按原署名去重，不接受自报身份。同键不保证跨署名去重。身份变化先在现有权限内查原记录，查不到就保留未知，不换身份重发。T53 限原会话，T54 可跨会话用 `links` 找回交接。Main 只能走 [T02](control.md#t02-math_project_main) 的局部入口。检索只给节选，`get` 逐项重核当前主张，历史版本不因此重获有效性。明示取不到提醒、来源或交接时仍可给已读档案。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_horizons` | `search` | 可选 `kind`、`query` 和过滤项 | Find current excerpts by subject, provenance, nomination state or related record. |
| `math_horizons` | `get` | 四种完整记录编号选一 | Read the selected record, its versions and links. Check current claims separately from historical notes. |
| `math_horizons` | `alerts` | 可选 `offset`、`limit` | List recorded reminders about evidence and pending corrections. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_horizons` | `action` | 字符串 | 是 | Choose a directory search, a single record or pending alerts. |
| `math_horizons` | `inspirationId` | 字符串 | 是·可空 | For get, the full ID of a specific idea or construction. |
| `math_horizons` | `aspirationId` | 字符串 | 是·可空 | For get, the full ID of a long-term research direction. |
| `math_horizons` | `nominationId` | 字符串 | 是·可空 | For get, the full ID of a suggestion or correction submitted by a project. |
| `math_horizons` | `candidateGoalId` | 字符串 | 是·可空 | For get, the full ID of a candidate question. |
| `math_horizons` | `kind` | 字符串 | 是·可空 | Narrow a search to one kind of record. Null searches all visible kinds. |
| `math_horizons` | `query` | 字符串 | 是·可空 | Find text in the current record, annotations or source references. Null applies only the other filters. |
| `math_horizons` | `offset` | 整数 | 是·可空 | Skip this many entries in the filtered list, starting at zero. Advance by the number actually returned. |
| `math_horizons` | `limit` | 整数 | 是·可空 | Maximum records in one list, from 1 to 100. Defaults to 30. |
| `math_horizons` | `relatedTo` | 字符串 | 是·可空 | Return records directly related to this full archive ID. |
| `math_horizons` | `originProjectId` | 字符串 | 是·可空 | Restrict results to records associated with this source project, including retained provenance. |
| `math_horizons` | `nominationStatus` | 字符串 | 是·可空 | Restrict results to nominations with this decision state. |
| `math_horizons` | ＋`cursor` | 字符串 | 是·可空 | Continue an incomplete record using the position supplied for this version. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_horizons` | `search` 成功 | Found {{total}} archive matches. {{continuation}} |
| `math_horizons` | `search` · 无命中 | No visible records matched these filters. |
| `math_horizons` | `get` 成功 | Record {{id}}, version {{version}}, follows with the available evidence. {{continuation}} |
| `math_horizons` | `get` · 选择不唯一 | Provide exactly one full record ID in the field for its kind. |
| `math_horizons` | `alerts` 成功 | Reminders follow. {{continuation}} |
| `math_horizons` | `alerts` · 无提醒 | No reminders were returned. Check a claim directly for its current support. |
| `math_horizons` | `verified` | Current evidence supports the quoted claim. Any broader assertion needs its own justification. |
| `math_horizons` | `partially_verified` | Only the listed components of the conjunction are supported. The entire claim remains open. |
| `math_horizons` | `refuted` | Valid evidence states the exact negation of this claim. Inspect the cited statement and hypotheses. |
| `math_horizons` | `needs_review` 有冲突 | Current sources support both the claim and its negation. Resolve the conflict before use. |
| `math_horizons` | `needs_review` 依据失效或无法确认 | The cited evidence could not establish the current claim. Inspect each reference and its reported status. |
| `math_horizons` | `unverified` | No attached evidence establishes this precise claim. |
| `math_horizons` | 补充材料读取失败 | The record is available. The following additional checks could not be completed. {{unavailableChecks}} |
| `math_horizons` | 某一依据失效仍有独立完整支持 | One reference failed its check. Other valid evidence still covers this claim. |

## T50 math_horizons_write

五项都须传 `idempotencyKey`。`shared` 每一版重新选择。正文中要原样包含每条主张。证据识别的是完整字符串、已有原文中成对括号的显式合取 `(P) ∧ (Q)` 和精确否定 `¬(P)`。这是匹配规则，不改写历史公式，也不让作者改用非 TeX 数学。不能把自由改写或近似检索当成蕴含。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_horizons_write` | `create` | `kind`、`body`、`idempotencyKey` | Save a new idea or direction, with project or discovery-review provenance when relevant. |
| `math_horizons_write` | `revise` | `inspirationId` 或 `aspirationId`，`body`、`expectedVersion`、`reason`、`idempotencyKey` | Create a new version of one record. Resubmit the evidence and sharing choice that should apply to it. |
| `math_horizons_write` | `annotate` | 单一灵感、野望或候选编号，`type`、`body`、`expectedVersion`、`idempotencyKey` | Add reasoning, an assessment or an investigation to a specific version without changing its text. |
| `math_horizons_write` | `link` | `inspirationId`、`aspirationId`、`idempotencyKey` | Connect an idea to a long-term direction or replace the note on that connection. |
| `math_horizons_write` | `unlink` | `inspirationId`、`aspirationId`、`idempotencyKey` | Remove only the specified connection, preserving both records and their other links. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_horizons_write` | `action` | 字符串 | 是 | Select the change to make to the archive. |
| `math_horizons_write` | `inspirationId` | 字符串 | 是·可空 | The full idea ID for a revision, annotation or link change. |
| `math_horizons_write` | `aspirationId` | 字符串 | 是·可空 | The full direction ID for a revision, annotation or link change. |
| `math_horizons_write` | `kind` | 字符串 | 是·可空 | Choose inspiration for a specific idea or aspiration for a long-term direction. |
| `math_horizons_write` | `body` | 字符串 | 是·可空 | Give the complete new or revised text, or the text of the annotation alone. |
| `math_horizons_write` | `source` | 字符串 | 是·可空 | Describe the origin or source consulted. An investigation requires a source. On revision, null retains the prior source text. |
| `math_horizons_write` | `shared` | 布尔 | 是·可空 | Set true to expose this version’s summary to Mains across projects. Defaults to false on each new version. |
| `math_horizons_write` | `claims` | 对象数组 | 是·可空 | Include up to eight distinct claims quoted exactly from this body. On revision, supply the claims and references for this version again. |
| `math_horizons_write` | `claims[].statement` | 字符串 | 是 | Copy the full assertion including its qualifications exactly as it appears in the record. |
| `math_horizons_write` | `claims[].proofs` | 对象数组 | 是 | Supply up to four project references. A valid Fact must match the full claim, a component of the literal form "(P) ∧ (Q)", or the negation "¬(P)" of a claim "P". A component supports only its own part. An empty list gives no evidence. |
| `math_horizons_write` | `claims[].proofs[].projectId` | 字符串 | 是 | The original project that owns the cited Fact, even after a change of workspace. |
| `math_horizons_write` | `claims[].proofs[].artifactId` | 字符串 | 是·可空 | To cite a fixed version, give both its ID and contentHash. Leave both null for a direct Fact reference. |
| `math_horizons_write` | `claims[].proofs[].contentHash` | 字符串 | 是·可空 | The full 64-character lowercase hexadecimal content hash of that version. |
| `math_horizons_write` | `claims[].proofs[].factId` | 字符串 | 是 | The full 16-character lowercase hexadecimal Fact ID, within the cited closure if a version is pinned. |
| `math_horizons_write` | `originProjectId` | 字符串 | 是·可空 | For create, identify the project that supplied the idea. Required with a discovery review. |
| `math_horizons_write` | `reviewId` | 字符串 | 是·可空 | Identify a discovery review from that project by its full dr- ID. |
| `math_horizons_write` | `expectedVersion` | 整数 | 是·可空 | For revise or annotate, use the version you actually read. |
| `math_horizons_write` | `reason` | 字符串 | 是·可空 | Explain what the revision changes and why. |
| `math_horizons_write` | `note` | 字符串 | 是·可空 | Explain the mathematical connection between this idea and direction. |
| `math_horizons_write` | `idempotencyKey` | 字符串 | 是·可空 | Use a unique key per change. Reuse it only with the original request’s author identity and inputs. After an identity change, inspect the archive record instead of resubmitting. |
| `math_horizons_write` | `candidateGoalId` | 字符串 | 是·可空 | For an annotation on a candidate question, supply its ID alone. |
| `math_horizons_write` | `type` | 字符串 | 是·可空 | Choose reasoning for a deduction, assessment for an evaluation or investigation for a documented inquiry. |
| `math_horizons_write` | `scope` | 字符串 | 是·可空 | State what was checked and the limits of the inquiry. Required for an investigation. |
| `math_horizons_write` | `claimIndexes` | 整数数组 | 是·可空 | Select claims in this exact version, counting from zero. Null applies the annotation to the record as a whole. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_horizons_write` | `create` 成功 | Saved {{kind}} {{id}}, version {{version}}. {{sharingState}} |
| `math_horizons_write` | `create` · 有回顾无来源项目 | Give the original projectId as originProjectId for this discovery review. |
| `math_horizons_write` | `revise` 成功 | Recorded version {{version}} of {{id}}. Earlier versions remain in the history. |
| `math_horizons_write` | `revise` · 旧版本 | The record changed. Compare the current version with the intended revision before submitting a new change. |
| `math_horizons_write` | `annotate` 成功 | Annotation {{annotationId}} is attached to version {{version}}. The body is unchanged. |
| `math_horizons_write` | `annotate` · 调查范围或出处缺失 | An investigation needs both the scope examined and a traceable source. |
| `math_horizons_write` | `link` 成功 | The selected idea and direction are now linked. Other links are unchanged. |
| `math_horizons_write` | `link` · 一端不可用 | Check both full archive IDs before requesting this connection. |
| `math_horizons_write` | `unlink` 成功 | The selected connection is absent. Both records are retained. |
| `math_horizons_write` | `unlink` · 对象无效 | Select one existing idea and one existing direction. |
| `math_horizons_write` | 主张不在本版 | Each distinct claim must occur verbatim in the new body. Check the hypotheses and exact wording. |
| `math_horizons_write` | 固定引用缺一项 | Supply the artifact ID and its complete hash together, or leave both null for direct Fact evidence. |
| `math_horizons_write` | 索引越界 | Select only existing claims in the specified version, counting from zero. |
| `math_horizons_write` | 已共享 | Only this version’s summary is searchable by project Mains. Underlying records and proofs retain their access rules. |
| `math_horizons_write` | 未共享 | This version is outside the project Mains’ shared search. |

## T51 math_horizons_curate

三项均带 `idempotencyKey`。采纳和合并产生新灵感版本，保留来源与理由。新版本不推定沿用共享状态或主张引用。候选只记录明确选用的材料，不拉取关联闭包。候选已有交接留在原版本。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_horizons_curate` | `review` | `nominationId`、`expectedVersion`、`decision`、`reason`、`idempotencyKey`，合并加两个目标值 | Review one version of a nomination, recording why it should be adopted, combined, deferred or declined. |
| `math_horizons_curate` | `candidate` | `body`、`reason`、`idempotencyKey` | Record an open research question, its motivation and the ideas or directions actually used. |
| `math_horizons_curate` | `revise_candidate` | `candidateGoalId`、`expectedVersion`、`body`、`reason`、`status`、`idempotencyKey` | Revise the question or change its availability for handoff, preserving its existing source links. |
| `math_horizons_curate` | `decision` = `Accepted` | `decision` | Create an idea from the nomination. A supplied body replaces the proposed wording. |
| `math_horizons_curate` | `decision` = `Merged` | `decision`、`inspirationId`、`expectedInspirationVersion` | Add the nomination to the selected version of an existing idea. Without a supplied body, the nominated text is appended. |
| `math_horizons_curate` | `decision` = `Deferred` | `decision` | Retain the nomination for later assessment with a reason. |
| `math_horizons_curate` | `decision` = `Declined` | `decision` | Record why the nomination is not being taken up. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_horizons_curate` | `action` | 字符串 | 是 | Choose a nomination decision, a new question or a candidate revision. |
| `math_horizons_curate` | `nominationId` | 字符串 | 是·可空 | Identify the exact nomination being reviewed. |
| `math_horizons_curate` | `inspirationId` | 字符串 | 是·可空 | For Merged only, select the existing idea that will receive the nomination. |
| `math_horizons_curate` | `candidateGoalId` | 字符串 | 是·可空 | Identify the question being revised. |
| `math_horizons_curate` | `status` | 字符串 | 是·可空 | For a revision, use open for an eligible question, deferred to set it aside or withdrawn to retire it. |
| `math_horizons_curate` | `decision` | 字符串 | 是·可空 | Select the intended outcome for the nomination. |
| `math_horizons_curate` | `expectedVersion` | 整数 | 是·可空 | The nomination or candidate version you assessed. |
| `math_horizons_curate` | `expectedInspirationVersion` | 整数 | 是·可空 | For Merged only, the version of the destination idea you assessed. |
| `math_horizons_curate` | `reason` | 字符串 | 是·可空 | Give the nomination decision’s rationale, the motivation for a question or the reason for its revision. |
| `math_horizons_curate` | `body` | 字符串 | 是·可空 | State the full question for a candidate. On review, optional final wording is allowed only for Accepted or Merged. |
| `math_horizons_curate` | `sourceInspirationIds` | 字符串数组 | 是·可空 | Identify up to 64 ideas actually used in forming this question. |
| `math_horizons_curate` | `sourceAspirationIds` | 字符串数组 | 是·可空 | Identify up to 64 long-term directions actually used. |
| `math_horizons_curate` | `idempotencyKey` | 字符串 | 是·可空 | Use a unique key per change. Reuse it only with the original request’s author identity and inputs. After an identity change, check the original nomination or candidate instead of resubmitting. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_horizons_curate` | `review` 成功 | Decision {{decision}} recorded on nomination {{nominationId}}. {{inspirationReceipt}} |
| `math_horizons_curate` | `review` · 已采纳或合并 | This nomination has already been incorporated. Inspect the linked idea and history. |
| `math_horizons_curate` | `candidate` 成功 | Candidate {{candidateGoalId}} is open at version {{version}}. No project was created. |
| `math_horizons_curate` | `candidate` · 问题或动机缺失 | Give the mathematical question in body and the reason it is worth pursuing in reason. |
| `math_horizons_curate` | `revise_candidate` 成功 | Candidate {{candidateGoalId}} now has version {{version}}. Earlier handoffs retain their original version. |
| `math_horizons_curate` | `revise_candidate` · 版本冲突 | Check the latest question and its status before revising it. |
| `math_horizons_curate` | 生成或并入灵感 | Idea {{inspirationId}} now has version {{inspirationVersion}}. Check that version’s sharing and evidence separately. |
| `math_horizons_curate` | 合并版本不符 | Check both the current nomination and destination idea before deciding whether the proposed merge still applies. |
| `math_horizons_curate` | 推迟或撤回 | The question remains in the archive. A project handoff requires an open candidate. |

## T52 math_horizons_sources

`read_review` 处理的是 `dr-` 发现回顾，不能拿发布审核 `reviewId` 互换。列举可能更新回顾进度，不改变数学成果。`check_fact` 检查出处与依赖，不提供整篇证明。`search_sources` 为节选，部分读取不报全量总数。只有 `decide_contribution` 要写入键。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_horizons_sources` | `list_reviews` | `projectId` | List readable discovery reviews and the recorded decisions on their contributions. |
| `math_horizons_sources` | `read_review` | `projectId`、`reviewId` | Inspect a particular discovery review, including newly proved and imported results. |
| `math_horizons_sources` | `search_sources` | `query` | Find excerpts and source IDs across discoverable projects or a selected subset. |
| `math_horizons_sources` | `locate` | `projectId` | Locate the cited workspace and check its relationship to the current generation. |
| `math_horizons_sources` | `decide_contribution` | `projectId`、`reviewId`、`contributionId`、`decision`、`reason`、`idempotencyKey`，收录需 `inspirationId` | Record the disposition of one contribution, linking the resulting idea when it was incorporated. |
| `math_horizons_sources` | `check_fact` | `projectId`、`factId` | Check current evidence for one Fact and its dependencies. Read the statement, direct premises, digest and archival status. |
| `math_horizons_sources` | `check_artifact` | `projectId`、`artifactId`、`contentHash` | Check one pinned proof, its target, current validity, canonical selection and original-goal coverage. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_horizons_sources` | `action` | 字符串 | 是 | Choose a source search, provenance check or discovery review operation. |
| `math_horizons_sources` | `projectId` | 字符串 | 是·可空 | The original project named by the source or review. Do not substitute a newer workspace. |
| `math_horizons_sources` | `reviewId` | 字符串 | 是·可空 | Full discovery review ID beginning with dr-. |
| `math_horizons_sources` | `offset` | 整数 | 是·可空 | Skip this many entries in the filtered list, starting at zero. Advance by the number actually returned. |
| `math_horizons_sources` | `limit` | 整数 | 是·可空 | Return 1–100 entries per search or review page. Defaults to 20. |
| `math_horizons_sources` | `artifactId` | 字符串 | 是·可空 | The full version ID from the pinned proof. |
| `math_horizons_sources` | `contentHash` | 字符串 | 是·可空 | The full 64-character lowercase hexadecimal content hash of that version. |
| `math_horizons_sources` | `factId` | 字符串 | 是·可空 | The full 16-character lowercase hexadecimal ID of the source Fact. |
| `math_horizons_sources` | `inspirationId` | 字符串 | 是·可空 | For recorded, identify the idea incorporating this contribution. Leave null for skipped. |
| `math_horizons_sources` | `idempotencyKey` | 字符串 | 是·可空 | For decide_contribution, use a unique key per decision. Reuse it only with the original request’s author identity and inputs. If the identity changes, read the original review instead of repeating the decision. |
| `math_horizons_sources` | `contributionId` | 字符串 | 是·可空 | Use the full hc- identifier from the review. A position in the list cannot identify a contribution. |
| `math_horizons_sources` | `decision` | 字符串 | 是·可空 | Choose recorded when incorporation is documented or skipped when this contribution is being set aside. |
| `math_horizons_sources` | `reason` | 字符串 | 是·可空 | Explain the disposition of this contribution. |
| `math_horizons_sources` | `projectIds` | 字符串数组 | 是·可空 | Restrict this search to the listed projects. Null discovers eligible projects at query time. |
| `math_horizons_sources` | `query` | 字符串 | 是·可空 | A mathematical phrase or exact source identifier to locate. |
| `math_horizons_sources` | ＋`cursor` | 字符串 | 是·可空 | Continue an incomplete source record from its returned position with the same source and version. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_horizons_sources` | `list_reviews` 成功 | Readable discovery reviews for {{projectId}} follow. {{continuation}} |
| `math_horizons_sources` | `list_reviews` · 无回顾 | No readable discovery reviews were found in this project. |
| `math_horizons_sources` | `read_review` 成功 | Discovery review {{reviewId}} follows. Its contributions are historical leads. |
| `math_horizons_sources` | `read_review` · 档案不可查 | The review could not be read at its original project. Check the full discovery review ID and source. |
| `math_horizons_sources` | `search_sources` 成功 | Source excerpts follow. {{continuation}} |
| `math_horizons_sources` | `search_sources` · 完整范围无命中 | This completed search found no matching sources for “{{query}}”. |
| `math_horizons_sources` | `locate` 成功 | The location and lifecycle of {{projectId}} follow. {{currentGeneration}} |
| `math_horizons_sources` | `locate` · 无可靠定位 | The original workspace could not be located. Keep its historical ID with the citation. |
| `math_horizons_sources` | `decide_contribution` 成功 | Contribution {{contributionId}} was marked {{decision}}. {{inspirationLink}} |
| `math_horizons_sources` | `decide_contribution` · 无来源关联 | The recorded idea must trace to this review directly or through a nomination merged from it. |
| `math_horizons_sources` | `check_fact` 成功 | Fact {{factId}} in {{projectId}} has current validity {{validity}}. {{archivalState}} |
| `math_horizons_sources` | `check_fact` · 证据不可查 | The Fact’s dependency evidence is unavailable. Its current validity is unresolved. |
| `math_horizons_sources` | `check_artifact` 成功 | Matched {{artifactId}} and its hash. Current validity {{validity}}. Coverage {{coversOriginalGoal}}. Canonical selection {{isCanonical}}. |
| `math_horizons_sources` | `check_artifact` · 哈希不符 | This version does not match the supplied pin. Recheck the original project, version ID and hash together. |
| `math_horizons_sources` | 部分扫描 | Only part of the source collection could be searched. {{count}} matches were returned from readable material. No complete total is available. |
| `math_horizons_sources` | 搜索未完 | Continue the same search at offset {{nextOffset}}. |
| `math_horizons_sources` | 回顾目录不全 | Only readable snapshots are shown. Some review records were unavailable. |
| `math_horizons_sources` | 同项已有不同决定 | This contribution already has a different recorded decision. Inspect the original receipt. |
| `math_horizons_sources` | 上游失效 | The cited closure failed a current dependency check. Inspect the reported cause and other independent evidence. |
| `math_horizons_sources` | 仅剪枝且核对成功 | The Fact is archived. Its recorded dependencies passed this check. The active graph was unchanged. |
| `math_horizons_sources` | 主张与目标等价性未确定 | The version matches its pin. Whether its statement implies a different claim still requires mathematical justification. |

## T53 math_horizons_dialogue

发信不接受自报身份或目标会话。Main 收件用 [D1](../main.md#d1-研究视野来信)，答复写入 T02。回信通知只含 `requestId`、`status` 与下一步，正文仅在原会话获准核对时给。受理、存入、通知、任务结算和实际执行分列。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_horizons_dialogue` | `ask` | `projectId`、`mode`、`body`、`idempotencyKey` | Send one request to this project’s current Main. Use a new request for a distinct follow-up. |
| `math_horizons_dialogue` | `check` | `requestId`，限原发起会话 | Check the original request and read any recorded reply from its addressee. |
| `math_horizons_dialogue` | `mode` = `discussion` | `mode` | Ask for an assessment without changing the research plan. |
| `math_horizons_dialogue` | `mode` = `instruction` | `mode` | Give a direction within existing project authority and ask what was actually carried out. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_horizons_dialogue` | `action` | 字符串 | 是 | Send one request or check it by its original ID. |
| `math_horizons_dialogue` | `projectId` | 字符串 | 是·可空 | For ask, identify the project whose current Main should receive this request. |
| `math_horizons_dialogue` | `mode` | 字符串 | 是·可空 | Choose discussion for advice or instruction for a requested research action. |
| `math_horizons_dialogue` | `body` | 字符串 | 是·可空 | Give the mathematical question or concrete direction, including the necessary context for a follow-up. |
| `math_horizons_dialogue` | `requestId` | 字符串 | 是·可空 | For check, copy the full request ID from the receipt or reply notice. |
| `math_horizons_dialogue` | `idempotencyKey` | 字符串 | 是·可空 | For ask, use a unique key per request. Reuse it only in the original session with the same author identity and inputs. After an identity change, use check in that session if authorized. Do not resend. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_horizons_dialogue` | `ask` 成功 | Request {{requestId}} was accepted for delivery. The Main’s reply and any action remain unconfirmed. |
| `math_horizons_dialogue` | `ask` · 投递不明 | Delivery of {{requestId}} is unconfirmed. Check this request from the original session without sending it again. |
| `math_horizons_dialogue` | `check` 成功 | Request {{requestId}} has state {{status}}. {{replyIfAvailable}} |
| `math_horizons_dialogue` | `check` · 非原会话或署名失效 | The reply is available only to the authorized requester in the original session. |
| `math_horizons_dialogue` | 回信通知正文 `next`，没有回信内容 | A reply was recorded. Use math_horizons_dialogue with action check and the supplied requestId in this session. |
| `math_horizons_dialogue` | `replied` 且有正文 | Reply to {{requestId}} from the original addressee follows. {{reply}} |
| `math_horizons_dialogue` | `replied` 但通知不明 | The reply was saved. Delivery of the notice remains unconfirmed. |
| `math_horizons_dialogue` | `retired` | The addressed Main is no longer current. This request was retired without forwarding it to a successor. |
| `math_horizons_dialogue` | `failed` 且确认未发送 | The request was not sent. Verify that a current Main can receive it before making a new request. |
| `math_horizons_dialogue` | 旧任务清理未结 | Cleanup of the original reply task is still pending. Check that same request if necessary. |

## T54 math_horizons_handoff

`workers` 为现行兼容项目的 Worker 数。新模式的 [`prepare`](../calls.md#t54-math_horizons_handoff) 用 `researchers` 和 `capacity`，不传 `workers`。准备、建项和启动均核对[同一授权名单与 Capacity](../roster.md)，不把人数、来源项目或交接记录换算为授权。普通助手保留原交接权限，但不能借准备、重放或换绑扩大名单。新增人员只走 T58 的可信入口。`execute` 和 `start` 只凭原 `handoffId` 定位，仍须调用者获权及当前证据。独立启动按用户已有明确授权办理，不以准备或建项代替启动授权，也不要求再次确认。`check` 可能更新核对状态，不建新项目也不请求启动。继续原题用 [T46](proof.md#t46-fork_project_from_proof)。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 新模式替换 prepare | Pin the open question, source evidence and the exact roster and Capacity already authorized for this project. Preparing a handoff cannot add researchers or authorize a Goal start. |
| 新模式替换 start | Start a ready, idle project only if the user authorized this start. Recheck the candidate, sources and the exact saved roster and Capacity against the handoff. Honor clear prior authorization without asking again. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_horizons_handoff` | `prepare` | `candidateGoalId`、`expectedVersion`、`mode`、`workers`、`idempotencyKey`，按模式给来源 | Fix the open question, source versions, claim status, project type and Worker count for this handoff without requesting project creation. |
| `math_horizons_handoff` | `execute` | `handoffId` | Create the prepared project or reconcile its existing receipt, without requesting a Goal start. |
| `math_horizons_handoff` | `check` | `handoffId` | Reconcile the original project request, its proof binding when applicable and the observed project state. |
| `math_horizons_handoff` | `start` | `handoffId`，已就绪，须独立启动指示 | With the user’s authorization to start, recheck the candidate and sources and start the ready, idle project. |
| `math_horizons_handoff` | `links` | `candidateGoalId`、`projectId` 二选一 | Recover handoff IDs across sessions. Use the candidate ID to include unfinished requests with no confirmed project link. |
| `math_horizons_handoff` | `mode` = `create` | `mode`，可选 `referenceProjectIds` | Create an independent workspace. Reference projects provide reading material only. |
| `math_horizons_handoff` | `mode` = `derive_new_goal` | `mode`、`sourceProjectId`、`sourceArtifactId`、`contentHash` | Derive a different problem with the verified closure of one pinned proof as its read-only basis. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_horizons_handoff` | `action` | 字符串 | 是 | Select the handoff step that matches the recorded state. |
| `math_horizons_handoff` | `candidateGoalId` | 字符串 | 是·可空 | For prepare, identify the open question. For links, supply this ID alone to include unfinished handoffs. |
| `math_horizons_handoff` | `expectedVersion` | 整数 | 是·可空 | The exact candidate version selected for preparation. |
| `math_horizons_handoff` | `handoffId` | 字符串 | 是·可空 | For execute, check or start, use the original full handoff ID. |
| `math_horizons_handoff` | `projectId` | 字符串 | 是·可空 | For links, select an already linked project. |
| `math_horizons_handoff` | `sourceProjectId` | 字符串 | 是·可空 | For derive_new_goal, the project owning the selected proof. |
| `math_horizons_handoff` | `mode` | 字符串 | 是·可空 | Choose an independent project or a new problem derived from an existing proof. |
| `math_horizons_handoff` | `sourceArtifactId` | 字符串 | 是·可空 | For derivation, the exact proof version to mount. |
| `math_horizons_handoff` | `contentHash` | 字符串 | 是·可空 | For derivation, the complete 64-character lowercase hexadecimal hash of that same version. |
| `math_horizons_handoff` | `idempotencyKey` | 字符串 | 是·可空 | For prepare only, use a unique key tied to the original author. Reuse it only with the same identity and inputs. After an identity change, use links and check the original handoff instead of preparing again. |
| `math_horizons_handoff` | `workers` | 整数 | 是·可空 | For prepare, select 1–7 Workers under the existing project configuration. |
| `math_horizons_handoff` | `referenceProjectIds` | 字符串数组 | 是·可空 | For create only, select up to eight distinct projects for read-only reference. Leave null for none. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_horizons_handoff` | `prepare` 成功，含重放 | Handoff {{handoffId}} for candidate version {{version}} has state {{state}}. {{projectReceipt}} |
| `math_horizons_handoff` | `prepare` · 版本变化或非开放 | Inspect the current question and its sources. Prepare a new handoff only for an open version. |
| `math_horizons_handoff` | `execute` 成功，含重放 | The recorded state of handoff {{handoffId}} is {{state}}. {{projectReceipt}} |
| `math_horizons_handoff` | `execute` · 回执不明 | Check the original handoff. Do not create another project to replace an uncertain receipt. |
| `math_horizons_handoff` | `check` 成功 | Handoff {{handoffId}} has state {{state}}. {{projectReceipt}} |
| `math_horizons_handoff` | `check` · 回执错配或记录为 `receipt_mismatch` | The receipt does not match the original handoff. Retain any project ID and stop. Do not recreate or start the project. |
| `math_horizons_handoff` | `start` 成功 | Goal startup was confirmed for {{projectId}}. Check Goal status for current activity. |
| `math_horizons_handoff` | `start` · 启动不明或记录为 `start_unconfirmed` | Check the handoff and the project’s Goal. Do not issue another start to resolve an unconfirmed launch. |
| `math_horizons_handoff` | `links` 成功 | Matching handoffs follow. {{continuation}} |
| `math_horizons_handoff` | `links` · 无匹配 | No visible handoff matched that selection. A project ID alone may miss unfinished requests. |
| `math_horizons_handoff` | `prepared` | No project creation is recorded for this handoff yet. |
| `math_horizons_handoff` | `create_failed` | Project creation failed. Check the original rejection before considering a new request. |
| `math_horizons_handoff` | `queued` | Project setup is queued. Check this handoff for readiness before requesting a start. |
| `math_horizons_handoff` | `setup_unconfirmed` | A project receipt exists. Its setup is unconfirmed. Check this handoff again before taking any further step. |
| `math_horizons_handoff` | `ready` | Project setup is complete. Check the current Goal state and the user’s start authorization before proceeding. |
| `math_horizons_handoff` | `started` | This handoff already recorded a successful start. Check the Goal for its current state. Do not repeat the start. |
| `math_horizons_handoff` | `create_unconfirmed` · 派生不明，尚未核对 | Check the original handoff before considering any retry. Do not prepare another handoff. |
| `math_horizons_handoff` | `create_unconfirmed` · 派生不明且无项目编号，经 check 后 | The derivation remains unconfirmed and no project ID is recorded. Only this original derivation may be retried with execute and the same handoffId. |
| `math_horizons_handoff` | `create_unconfirmed` · 普通创建不明 | The project creation receipt is unresolved. Retain the handoff ID for reconciliation. Do not repeat creation. |
| `math_horizons_handoff` | 收到迟到回执 | The receipt belongs to candidate version {{version}}. It records an earlier link and cannot authorize a start for the changed candidate. |
| `math_horizons_handoff` | 来源或主张状态漂移 | The source selection or evidence changed. Reassess it before preparing another handoff. |
| `math_horizons_handoff` | 项目不空闲 | The linked project already has activity or a Goal. Check its current state before taking further action. |
| `math_horizons_handoff` | 新模式试图增员 | This handoff cannot add researchers. Only Austin using the trusted management interface or the verified Director can expand the roster. |
| `math_horizons_handoff` | 新模式授权变化 | The authorized roster or Capacity no longer matches this handoff. Recheck the authorization before proceeding. |

[交接回执](../../../packages/hana-math/horizons/handoffs.mjs)按实际返回的 `state` 选句。`prepare` 同署名同键命中原单可返回后续状态；`execute` 已有项目编号时核对原项目，不是再建一项。两者与 `check` 先报原单状态，`projectReceipt` 只列实际返回的 `projectId`、`taskId`，再按需追加一条匹配的状态说明。只有 `prepared` 可报未建项；`started` 是当时启动成功的记录，不证明现在仍在运行。未知或旧状态照报，不推定未启动。
