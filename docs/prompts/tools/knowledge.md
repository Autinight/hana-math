# T16–T22 · 共享笔记、证明和登记

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T16](#t16-gm_add) | `gm_add` | Main、主线及限时 Worker | Share a finding, attempted argument or research direction with the project. A note remains provisional even when it includes a proof. |
| [T17](#t17-gm_search) | `gm_search` | 有公共记忆读取权的角色 | Find shared notes by subject. Matches are grouped by kind and include previews and note IDs. Read the evidence with gm_get. |
| [T18](#t18-gm_recent) | `gm_recent` | 有公共记忆读取权的角色 | Browse shared note previews from newest to oldest. Filter by author, kind or subgoal and open a note by ID with gm_get. |
| [T19](#t19-gm_get) | `gm_get` | 有公共记忆读取权的角色 | Read a shared note by ID, including its claim, evidence, links and status. A long entry starts on the first response. |
| [T20](#t20-fact_submit) | `fact_submit` | Worker，含限时和精炼 | Submit a claim and proof for independent review. A failed precheck allows revision this turn. If pending, end this turn. Await the result without polling. Only confirmed registration establishes a Fact. |
| [T21](#t21-fact_get) | `fact_get` | 有当前图读取权的角色 | Read a verified local Fact by ID, including its statement, proof and direct premises. Long records start on the first response. |
| [T22](#t22-fact_search) | `fact_search` | 有当前图读取权的角色 | Search verified Facts by mathematical terms. Results rank matching IDs and statements. Use fact_get to inspect a proof. |

## T16 gm_add

按真实作者和作答题版归属。`links` 为开放对象，◇ 行说明已有键的语义。`master_guidance`、`elaboration` 的检索只取各自最新一条。按实际身份提供写入选项，不能冒充 Main 或伪写 `verification`。旧 `plan` 不再提供。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `gm_add` | `kind` = `conclusion` | `claim`、`evidence` | A precise conclusion with its supporting argument. |
| `gm_add` | `kind` = `example` | `claim`、`evidence` | An instance illustrating a construction or phenomenon. |
| `gm_add` | `kind` = `counterexample` | `claim`、`evidence` | An explicit witness and the exact assertion it contradicts. |
| `gm_add` | `kind` = `proof_attempt` | `claim`、`evidence` | A proposed derivation with any unproved steps identified. |
| `gm_add` | `kind` = `dead_end` | `claim` | A failed approach and why it fails. |
| `gm_add` | `kind` = `direction` | `claim` | A possible route or decomposition. |
| `gm_add` | `kind` = `obstacle` | `claim` | The specific inference or condition blocking progress. |
| `gm_add` | `kind` = `master_guidance` | `claim` | Main’s current mathematical guidance for the team. |
| `gm_add` | `kind` = `elaboration` | `claim` | A synthesis linking established results to the open questions. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `gm_add` | `kind` | 字符串 | 是 | Choose the type of finding. |
| `gm_add` | `claim` | 字符串 | 是 | State the point of the note and its scope. |
| `gm_add` | `evidence` | 字符串 | 否·可空 | Give the argument, construction or observations. Required for checkable findings, including any entry marked verifiable. |
| `gm_add` | `verifiable` | 布尔 | 否·可空 | Defaults to true for conclusion, example, counterexample and proof_attempt. Reserve false for judgments. |
| `gm_add` | `glossary` | 对象 | 否·可空 | Map symbols to single-line definitions. Keep colons and line breaks out of symbol names. |
| `gm_add` | `links` | 对象 | 否·可空 | Optional links to related research records. Preserve the supplied keys and values. |
| `gm_add` | ◇`links.subgoal` | 字符串或空 | 否 | A Worker note inherits the subgoal of the assignment being answered. Supply an explicit sg-… ID for another link or null for no link. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `gm_add` | 保存 | Shared note {{id}} saved under {{kind}}. |
| `gm_add` | 缺少依据 | This entry needs evidence. Include the argument or construction supporting the claim. |
| `gm_add` | 误填计划 | Use direction for a proposed route. |
| `gm_add` | 审计频道 | Verification records are written by the review process. Choose a research note type. |
| `gm_add` | 关联格式有误 | Use a subgoal ID in links.subgoal, or null to leave this note unlinked. |
| `gm_add` | 保存后关联不明 | The note was saved, but its subgoal link is unconfirmed. Read the saved note before adding another. |

## T17 gm_search

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `gm_search` | `query` | 字符串 | 是 | Distinctive terms from the claim or supporting text. |
| `gm_search` | `kinds` | 字符串数组 | 否·可空 | Note types to search. Omit or use an empty list for all visible types. |
| `gm_search` | `limit_per_kind` | 整数 | 否·可空 | Maximum matches in each group, from 1 to 128. Defaults to 10. |
| `gm_search` | `include_verified` | 布尔 | 否·可空 | Include notes already marked verified after promotion. Defaults to false. |
| `gm_search` | `include_folded` | 布尔 | 否·可空 | Include notes folded under solved or abandoned subgoals. Defaults to false. |
| `gm_search` | ＋`cursor` | 字符串 | 否 | Continue the same search with the returned position, keeping the filters unchanged. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `gm_search` | 正常命中 | Matching note previews are grouped by kind. Use a note ID to read the original. |
| `gm_search` | 无命中 | No visible notes matched “{{query}}” with these filters. |
| `gm_search` | 只返回部分 | Only part of the matching directory is shown. {{continuation}} |
| `gm_search` | 被过滤 | This search excludes {{excludedCategories}}. Adjust the corresponding filters to include them. |
| `gm_search` | 包含最新指导或综述 | Only the latest entry in each guidance or synthesis channel is searchable. |

## T18 gm_recent

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `gm_recent` | `limit` | 整数 | 否·可空 | Maximum previews per batch, from 1 to 50. Defaults to 20. |
| `gm_recent` | `kinds` | 字符串数组 | 否·可空 | Note types to search. Omit or use an empty list for all visible types. |
| `gm_recent` | `author` | 字符串 | 否·可空 | Filter by the author name shown in this project’s records. |
| `gm_recent` | `subgoal` | 字符串 | 否·可空 | Restrict the directory to notes linked to this subgoal ID. |
| `gm_recent` | `before_id` | 字符串 | 否·可空 | Return older notes using the preceding page’s next_before_id. Omit for the newest page. |
| `gm_recent` | `include_verified` | 布尔 | 否·可空 | Include notes already marked verified after promotion. Defaults to false. |
| `gm_recent` | `include_folded` | 布尔 | 否·可空 | Include notes folded under solved or abandoned subgoals. Defaults to false. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `gm_recent` | 有更早条目 | Showing {{returned}} previews. Continue with before_id {{next_before_id}} for older entries. |
| `gm_recent` | 最后一批 | End of the visible directory for these filters. |
| `gm_recent` | 无记录 | No shared notes are visible at this position with these filters. |
| `gm_recent` | 给了单篇凭据 | Use next_before_id from the directory. A reading position inside a note cannot select older entries. |

## T19 gm_get

目录排除项仍可在权限内按号直读。单条按同版续读，原来的 `GM_GET_TEXT_LIMIT` 不能代替正文。解析失败走数据异常，不能冒充无命中。

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `gm_get` | `id` | 字符串 | 是 | The full 16-character lowercase hexadecimal note ID. |
| `gm_get` | ＋`cursor` | 字符串 | 否 | Leave unused to start at the beginning. Pass the returned position to continue this note. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `gm_get` | 记录一次读完 | Complete shared note {{id}}. |
| `gm_get` | 长记录未完 | Note {{id}} continues. Use the same ID and cursor {{nextCursor}} to read the next part. |
| `gm_get` | 只有部分写入的证据 | The note is incomplete. {{unavailablePart}} could not be recovered. |
| `gm_get` | 私人或审计材料 | This record is unavailable through shared notes. |
| `gm_get` | 已引用 Fact | The note points to Fact {{factId}}. Inspect the registered result for its actual scope. |

## T20 fact_submit

前提见 [V1](../research.md#v1-候选核验)。`pending` 只结束本次发言，不结束运行。后续仍可作答才给 [V3](../research.md#v3-反馈)，不与当场回执拼接。正文要让只读命题、证明、词表和前件的核验者能够检查。◇ 为 `external_refs` 常见开放元数据键，并非新增强制字段。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 精炼模式替换 predecessors | List the full IDs of directly used branch Facts once each. Every dependency in each chain must be allowed in this branch. |
| 精炼模式的 source_id | Leave this field unused for a branch submission. |

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_submit` | `statement` | 字符串 | 是 | State the full claim, including the objects, hypotheses, quantifiers, exceptions and conclusion. |
| `fact_submit` | `proof` | 字符串 | 是 | Give the complete argument. Define new notation in the statement or proof. Identify each external theorem and its source precisely and show that its assumptions hold. |
| `fact_submit` | `predecessors` | 字符串数组 | 否·可空 | List each verified local Fact used directly in the argument once, by its full ID. Leave empty for a self-contained proof with no project premises. |
| `fact_submit` | `glossary_introduces` | 对象 | 否·可空 | Map new symbols to single-line definitions. Symbol names cannot contain colons or line breaks. The reviewer does not receive this map. |
| `fact_submit` | `intuition` | 字符串 | 否·可空 | Optional explanation of the idea. Keep every indispensable step in the proof. |
| `fact_submit` | `source_id` | 字符串 | 否·可空 | The shared note ID developed by this submission, if any. Paper and arXiv identifiers belong in citations. |
| `fact_submit` | `external_refs` | 对象数组 | 否·可空 | Supply each bibliographic record with its original keys and values. The reviewer sees only citations written into the argument. |
| `fact_submit` | ◇`external_refs[].key` | 字符串 | 否 | A stable bibliography key for this work. |
| `fact_submit` | ◇`external_refs[].authors` | 字符串数组 | 否 | Names in publication order. |
| `fact_submit` | ◇`external_refs[].title` | 字符串 | 否 | The title as published. |
| `fact_submit` | ◇`external_refs[].arxiv` | 字符串 | 否 | The source’s arXiv identifier, including the version if relevant. |
| `fact_submit` | ◇`external_refs[].year` | 数值或字符串 | 否 | Year of the edition cited. |
| `fact_submit` | ◇`external_refs[].venue` | 字符串 | 否 | Publication venue of that edition. |
| `fact_submit` | ◇`external_refs[].doi` | 字符串 | 否 | The DOI assigned to this publication. |
| `fact_submit` | ◇`external_refs[].cited_for` | 字符串 | 否 | The result or passage used and its location. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_submit` | 预检拒绝 | The candidate did not reach independent review. {{precheckDetail}} |
| `fact_submit` | 前件已变 | A cited premise changed. Recheck the registered statement and proof before offering a revised argument. |
| `fact_submit` | 越过分支 | This proof uses a dependency outside the permitted branch. Rework the argument or identify the needed premise for the Refiner. |
| `fact_submit` | pending 为真，持久或分支 | Submitted for independent review. No new Fact has been registered yet. End this turn now with one short sentence of plain text. Do not poll or call any more tools. |
| `fact_submit` | pending 为真，限时替换 | Submitted for review, not yet registered. End this turn. If another Worker turn remains, it will receive the available feedback. |
| `fact_submit` | 同会话已有候选 | The earlier candidate is still under review. End this turn now without further tool calls. |
| `fact_submit` | 送审结果不明 | Submission is unconfirmed. End this turn without resubmitting or handing in the assignment. |

## T21 fact_get

省略 `cursor` 或传 `null` 时短文沿用整篇结果，长文首调直接给[第一页](../../design/research-tools.md#长证明的第一页)，与同版显式 `"start"` 起页一致。分页结果里 `complete` 只表示本页独含整篇；`hasMore: true` 时必须给非空 `markdownFragment` 和 `nextCursor`，末页 `nextCursor: null`。每页复核当前授权、项目、编号、版本和位置。收到正文不再提示起页。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 旧版替换 Description | Read a verified local Fact by ID. The record includes its statement, proof and direct dependencies. |
| 旧版替换 cursor | Omit or pass null to request the whole record. Use "start" for page one or the previous nextCursor to continue. |

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_get` | `fact_id` | 字符串 | 是 | The full 16-character lowercase hexadecimal Fact ID, for example 7c5a91de8420b613. |
| `fact_get` | `cursor` | 字符串 | 否·可空 | Omit or pass null for the whole record if it fits, or the first page otherwise. Use "start" to request page one explicitly or pass the returned nextCursor to continue. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_get` | 整篇可读 | Complete Fact {{factId}} with direct premises. |
| `fact_get` | 仅旧版整篇超限，`FACT_GET_TEXT_LIMIT` 且可起页 | No text was delivered. Request the same Fact with cursor "start" to get the first page. |
| `fact_get` | 首段或中段未完 | This Fact continues. Keep the same fact_id and pass {{nextCursor}} as cursor. Join markdownFragment values from this version in order until nextCursor is null. |
| `fact_get` | 多页的末页 | Last fragment of this version. Include all preceding fragments to recover the full record. |
| `fact_get` | 错误凭据或版本变化，仍可读 | The reading position no longer matches this Fact. Discard the fragments and start again with cursor "start". |
| `fact_get` | 确实无法交付一页 | This page could not be delivered. The record has not been read in full. |
| `fact_get` | 已核实撤销且可告知 | Fact {{factId}} was revoked. It cannot support the argument. |
| `fact_get` | 已核实剪枝，仅 Main 可见 | Fact {{factId}} is archived. Its original text can be inspected without restoring it. |
| `fact_get` | 无当前读取权 | The requested Fact is unavailable in this scope. |

## T22 fact_search

按[跨模块验收](../../design/worker-validation.md#正式数学文本的跨模块验收)核对完整命题，超页按[续读回执](../receipts.md#续读回执)取回同一批结果。搜索不是遍历。实际获准的视图以各自读权限为准。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 修复前替换 Description | Find verified Facts by topic. Matches include IDs and previews. Read the original with fact_get to check the full assumptions and proof. |

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_search` | `query` | 字符串 | 是 | Terms distinctive of the statement or proof, such as “outward conormal”. |
| `fact_search` | `limit` | 整数 | 否·可空 | Maximum matches requested, from 1 to 128. Defaults to 10. |
| `fact_search` | ＋`cursor` | 字符串 | 否 | Continue the ranked results for the same query and limit with the returned position. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_search` | 命中 | Ranked matches for “{{query}}” follow. |
| `fact_search` | 无命中 | No visible project Facts matched “{{query}}” in this search. |
| `fact_search` | 达到选择上限 | Showing the top {{limit}} matches. This search is not a complete inventory. |
| `fact_search` | 正式字段边界无法确认 | The statement for {{factId}} could not be separated reliably. Inspect the original record before using it. |
