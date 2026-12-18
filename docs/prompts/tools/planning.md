# T11–T15 · 子目标、参考项目与探索

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T11](#t11-math_subgoal) | `math_subgoal` | Main，限时仅本地动作 | Organize mathematical objectives and their dependencies. A persistent parent can delegate an objective to a child project and import selected conclusions. |
| [T12](#t12-math_subgoal_read) | `math_subgoal_read` | Worker、Explorer，排除分支 Worker | Inspect a subgoal and its dependencies or browse the project’s subgoal directory without changing it. |
| [T13](#t13-math_reference_read) | `math_reference_read` | 已获挂载读取权的 Main、Worker、Explorer | Consult a mounted project’s documents, proofs or shared notes as read-only background. A reference Fact ID cannot be a local proof dependency. |
| [T14](#t14-math_explore) | `math_explore` | 持久 Main | Consult Explorer to synthesize project records and literature, compare competing proof routes, and advise on macro direction. Advice is provisional, not proof. |
| [T15](#t15-search_arxiv_theorems) | `search_arxiv_theorems` | 有 Matlas 权限的研究角色及 Editor、Citation | Semantic search over arXiv theorems, lemmas and definitions. Returns matching mathematical statements with available arXiv and theorem IDs. |

## T11 math_subgoal

`create` 至 `get` 是本地动作。后七项只在能管理子项目的父题出现。子项目单层，现有上限三个在途，含准备中和暂停。累计第 25 个只是提示。旧槽位 `workers`、缺省人数和相应示例只给旧模式。新模式子题只继承显式指定且仍在父题授权内的子集；父题后来增员不自动带入。委派和恢复均核对授权，父子共用同一份 Capacity，续行与轮次设置不增加点数。状态和回执不因共享额度附带其他项目的人员或任务。对照 [S2](../main.md#s2-下钻和派生)。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 限时或子题无下钻能力时替换 Description | Record mathematical objectives, track their dependencies and distinguish solved milestones from abandoned routes. |
| 仅本地时替换 action | Choose the operation for a local objective. |
| 仅本地时替换 subgoalId | The sg-… ID of the objective. Optional for create. Required for get and changes to an existing objective. |
| 仅本地时替换 factIds | For solve, identify the active verified Facts supporting this objective. |
| 仅本地时替换 reason | Explain why you are abandoning or reopening this objective. |
| 新模式父题替换 delegate | Delegate an active objective with selected parent seeds. Give the full claim, assumptions and scope in the objective or brief. Parent and child share one Capacity. |
| `math_team_subgoal` 的 `delegate` 使用 `researchers` | Explicitly select the child’s researchers by Roman name from the current parent roster. An explicit empty list assigns no researchers. A count or omission cannot grant access. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_subgoal` | `create` | `title` | Create an objective with optional dependencies on other objectives or verified Facts. |
| `math_subgoal` | `update` | `subgoalId`、至少一项改动 | Revise an active objective or replace its dependency lists. |
| `math_subgoal` | `solve` | `subgoalId`、`factIds` | Record verified support for an active objective and fold its linked working notes. |
| `math_subgoal` | `abandon` | `subgoalId`、`reason` | Retire an active route and fold its linked notes without revoking its Facts. |
| `math_subgoal` | `reopen` | `subgoalId`、`reason` | Return a solved or abandoned objective to active work and unfold its notes. |
| `math_subgoal` | `list` | 无，可选 `status` | List subgoals and counts for the selected states. |
| `math_subgoal` | `get` | `subgoalId` | Read one objective with its links and recorded outcome. |
| `math_subgoal` | `delegate` | 父题活跃，`subgoalId` | Delegate an active objective to a child project with selected parent seeds. Give the full claim, assumptions and scope in the recorded objective or brief. |
| `math_subgoal` | `subproject_status` | 父题，可选 `subgoalId` | Read one delegated project or all current delegations, including budget use and candidate results. |
| `math_subgoal` | `subproject_message` | 父题，`subgoalId`、`message` | Send mathematical guidance to the child Main. |
| `math_subgoal` | `subproject_extend` | 父题，`subgoalId`、`addAutomaticContinues` 或 `maxRounds` | Increase the child’s continuation allowance or set a new round limit for future runs. |
| `math_subgoal` | `subproject_resume` | 父题，`subgoalId` | Resume scheduling for the existing child, optionally with a specified continuation limit. |
| `math_subgoal` | `subproject_merge` | 父题，`subgoalId`、`factIds` | Import selected verified child conclusions, solve the parent objective and request child shutdown. This does not repeat independent review. |
| `math_subgoal` | `subproject_abort` | 父题，`subgoalId`、`reason` | Request child shutdown without merging and reclaim or abandon the objective. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_subgoal` | `action` | 字符串 | 是 | Choose a subgoal or delegation operation. |
| `math_subgoal` | `subgoalId` | 字符串 | 否·可空 | The sg-… ID of the objective in this project. Optional for create and subproject_status. Required for changes to an existing objective and for get. |
| `math_subgoal` | `title` | 字符串 | 否·可空 | A descriptive name for the objective. Required for create. |
| `math_subgoal` | `description` | 字符串 | 否·可空 | State the intended result, hypotheses and role in the proof. |
| `math_subgoal` | `dependsOnFactIds` | 字符串数组 | 否·可空 | Active Fact IDs needed by this objective. An empty list clears these links on update. |
| `math_subgoal` | `dependsOnSubgoalIds` | 字符串数组 | 否·可空 | Other objectives this one depends on. Use distinct IDs without cycles. An empty list clears these links on update. |
| `math_subgoal` | `factIds` | 字符串数组 | 否·可空 | One to 64 distinct verified IDs. For solve use local Facts. For subproject_merge use the child’s conclusion IDs. |
| `math_subgoal` | `reason` | 字符串 | 否·可空 | Explain the decision to abandon, reopen or end a delegation. |
| `math_subgoal` | `status` | 字符串 | 否·可空 | Filter list by one state. Leave unused to include all states. |
| `math_subgoal` | `extraSeedFactIds` | 字符串数组 | 否·可空 | Additional active parent Facts to mount as read-only seeds alongside the objective’s Fact dependencies. |
| `math_subgoal` | `workers` | 整数 | 否·可空 | Child Worker slots for delegate, from 1 to 4. Defaults to 2. |
| `math_subgoal` | `maxRounds` | 整数 | 否·可空 | Child round limit per Worker run, from 1 to 32. Defaults to 8 on delegation. On extension this replaces the limit. |
| `math_subgoal` | `maxAutomaticContinues` | 整数 | 否·可空 | Child Goal continuation limit, from 1 to 64. Defaults to 12 at delegation. Optional on resume. |
| `math_subgoal` | `brief` | 字符串 | 否·可空 | Explain the delegated question and the form of conclusion useful to the parent. |
| `math_subgoal` | `message` | 字符串 | 否·可空 | Guidance or a clarification for the child Main. |
| `math_subgoal` | `addAutomaticContinues` | 整数 | 否·可空 | Add 1 to 24 continuations within the child’s total limit of 64. |
| `math_subgoal` | `mode` | 字符串 | 否·可空 | For merge, encapsulated imports selected conclusions with provenance. Use closure to import supporting results too. Defaults to encapsulated. |
| `math_subgoal` | `outcome` | 字符串 | 否·可空 | For abort, reclaim returns the objective to active work by default. Use abandon to retire it. |
| `math_subgoal` | `force` | 布尔 | 否·可空 | For abort, request immediate termination. The default stops work at a round boundary. |
| `math_subgoal` | ＋`cursor` | 字符串 | 否 | Continue a long record or list with the returned position and unchanged selection. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_subgoal` | `create` 成功 | Created active subgoal {{subgoalId}}. |
| `math_subgoal` | `create` · 重号 | That subgoal ID is already in use. Inspect the existing objective or omit the ID for a new one. |
| `math_subgoal` | `update` 成功 | Updated {{subgoalId}}. Current dependencies follow. |
| `math_subgoal` | `update` · 成环 | The proposed links form a cycle. Remove the circular dependency. |
| `math_subgoal` | `solve` 成功 | Marked {{subgoalId}} solved with {{factIds}}. |
| `math_subgoal` | `solve` · 依据失效 | An active supporting Fact could not be confirmed. Recheck the evidence for this objective. |
| `math_subgoal` | `abandon` 成功 | Marked {{subgoalId}} abandoned. Linked working notes are folded. |
| `math_subgoal` | `abandon` · 已委派 | The objective is delegated. Resolve the delegation before changing its local state. |
| `math_subgoal` | `reopen` 成功 | Reopened {{subgoalId}}. Check whether its earlier support still applies. |
| `math_subgoal` | `reopen` · 状态不符 | Only a solved or abandoned objective can be reopened. |
| `math_subgoal` | `list` 成功 | Subgoal directory. {{shown}} entries shown. {{continuation}} |
| `math_subgoal` | `list` · 无记录 | No subgoals match the selected state. |
| `math_subgoal` | `get` 成功 | Current record for {{subgoalId}} follows. |
| `math_subgoal` | `get` · 找不到 | Check the full subgoal ID in this project’s directory. |
| `math_subgoal` | `delegate` 成功 | Delegated {{subgoalId}} to {{childProjectId}}. Startup state {{state}}. |
| `math_subgoal` | `delegate` · 新模式未明确子集 | Specify the child’s authorized subset, or explicitly select no researchers. No roster was inferred. |
| `math_subgoal` | `delegate` · 新模式超出父题授权 | The selection exceeds the current parent roster. Choose only authorized researchers. No access was granted. |
| `math_subgoal` | `delegate` · 名额已满 | Three child projects already occupy the available places. Check subproject_status before considering another. |
| `math_subgoal` | `subproject_status` 成功 | Delegation status and available results follow. |
| `math_subgoal` | `subproject_status` · 未委派 | This subgoal has no current delegation. Read its local record. |
| `math_subgoal` | `subproject_message` 成功 | The request to send guidance was accepted. Its effect is unconfirmed. |
| `math_subgoal` | `subproject_message` · 受理不明 | Delivery is unconfirmed. Check the child’s progress before sending further guidance. |
| `math_subgoal` | `subproject_extend` 成功 | Updated the child’s limits. Current budget {{budget}}. |
| `math_subgoal` | `subproject_extend` · 部分保存 | The round setting was saved. The continuation change is unconfirmed. Check both limits. |
| `math_subgoal` | `subproject_resume` 成功 | The child Goal now reports {{state}}. |
| `math_subgoal` | `subproject_resume` · 新模式原名单授权失效 | The child’s saved selection is no longer fully authorized. Check the delegation before resuming. |
| `math_subgoal` | `subproject_resume` · 未结清 | Child scheduling could not resume. Inspect the existing delegation and unsettled work. |
| `math_subgoal` | `subproject_merge` 成功 | Imported the selected conclusions. Parent Fact mapping {{mapping}}. Child settlement {{settlement}}. |
| `math_subgoal` | `subproject_merge` · 种子不一致 | A parent seed used by this argument is missing, revoked or changed. Reassess the child result before importing it. |
| `math_subgoal` | `subproject_abort` 成功 | Parent subgoal {{subgoalId}} is {{state}}. Child cleanup {{cleanupState}}. |
| `math_subgoal` | `subproject_abort` · 状态不明 | Check both the parent objective and the child’s stop record before acting again. |
| `math_subgoal` | 无权下钻 | Child projects are unavailable in this session. |
| `math_subgoal` | 历史数量提醒 | This project has created {{count}} child projects in total. Current occupancy is reported separately. |
| `math_subgoal` | 下钻失败或未知 | Check the delegation and child startup records before attempting another launch. |
| `math_subgoal` | 普通更新无字段 | Supply a new title, description or dependency list for this objective. |

## T12 math_subgoal_read

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_subgoal_read` | `list` | 无，可选 `status` | Read the subgoal directory for all states or just one. |
| `math_subgoal_read` | `get` | `subgoalId` | Read one objective, its current state and its recorded dependencies. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_subgoal_read` | `action` | 字符串 | 是 | Choose list for the directory or get for one objective. |
| `math_subgoal_read` | `subgoalId` | 字符串 | 否·可空 | For get, the full sg-… ID of the objective. |
| `math_subgoal_read` | `status` | 字符串 | 否·可空 | Filter list by one state. Leave unused to include all states. |
| `math_subgoal_read` | ＋`cursor` | 字符串 | 否 | Continue reading this record or directory under the same filters. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_subgoal_read` | `list` 成功 | Showing {{shown}} objectives. {{continuation}} |
| `math_subgoal_read` | `list` · 无节点 | There are no subgoals in this selection. |
| `math_subgoal_read` | `get` 成功 | Subgoal {{subgoalId}} is {{state}}. Its record follows. |
| `math_subgoal_read` | `get` · 读取失败 | The objective could not be read. Check the full subgoal ID and your project scope. |
| `math_subgoal_read` | 非完整目录 | More subgoals are available. Pass cursor {{nextCursor}} with the same state filter. |

## T13 math_reference_read

每个目标操作都要能由唯一挂载、唯一标签或原始完整项目 ID 确定项目。沿用参考入口现有半径，不把 T24 的新权限或参数自动移植到另一项目。长文[续读](../receipts.md#续读回执)时重验原挂载，目录与单篇续读分开。`docs` 的[子目标清单](../../design/research-tools.md#三处小修)只有在 `subgoalStatus` 为 `complete` 时才能用空数组表示无子目标。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_reference_read` | `list` | 无 | Identify mounted projects, their labels and available source information. |
| `math_reference_read` | `docs` | 指定或唯一挂载 | Read the original problem, handoff, glossary, Goal state and subgoals where available. |
| `math_reference_read` | `fact_graph_map` | 指定或唯一挂载 | Inspect the source graph and visible subgoals. |
| `math_reference_read` | `fact_search` | `query` | Find source Facts by terms in the statement or proof. |
| `math_reference_read` | `fact_get` | `factId` | Read a source Fact with its proof and recorded dependencies. |
| `math_reference_read` | `graph_neighbors` | `anchorId` | Explore the local neighborhood of a source Fact or subgoal. |
| `math_reference_read` | `gm_recent` | 指定或唯一挂载 | Browse recent source note previews. |
| `math_reference_read` | `gm_search` | `query` | Find relevant source notes grouped by kind. |
| `math_reference_read` | `gm_get` | `id` | Read the original shared note and its supporting text. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_reference_read` | `action` | 字符串 | 是 | Choose the source material to read. |
| `math_reference_read` | `projectId` | 字符串 | 否·可空 | Select a mount by full project ID or unique label. Optional with a single mount. Leave unused for list. |
| `math_reference_read` | `query` | 字符串 | 否·可空 | Mathematical terms for fact_search or gm_search. |
| `math_reference_read` | `factId` | 字符串 | 否·可空 | Full source Fact ID for fact_get. |
| `math_reference_read` | `anchorId` | 字符串 | 否·可空 | For graph_neighbors, give the source Fact’s full 16-character lowercase hexadecimal ID or the source subgoal’s sg-… ID. |
| `math_reference_read` | `id` | 字符串 | 否·可空 | Full source note ID for gm_get. |
| `math_reference_read` | `depth` | 整数 | 否·可空 | Use one or two hops for graph_neighbors. Defaults to one. |
| `math_reference_read` | `limit` | 整数 | 否·可空 | Maximum entries from 1 to 50. Defaults to 10 for fact_search and 20 for gm_recent. |
| `math_reference_read` | `limitPerKind` | 整数 | 否·可空 | Maximum matches per note type for gm_search, from 1 to 25. Defaults to 10. |
| `math_reference_read` | `kinds` | 字符串数组 | 否·可空 | Note types to consider in gm_recent or gm_search. Defaults to all visible types. |
| `math_reference_read` | `author` | 字符串 | 否·可空 | Filter recent notes by the source author shown in the directory. |
| `math_reference_read` | `subgoal` | 字符串 | 否·可空 | Filter recent notes by the source subgoal ID. |
| `math_reference_read` | `beforeId` | 字符串 | 否·可空 | For gm_recent, use the directory’s next_before_id to browse older entries. |
| `math_reference_read` | `includeSolvedSubgoals` | 布尔 | 否·可空 | Include solved subgoals on the source map. Defaults to false. |
| `math_reference_read` | `includeVerified` | 布尔 | 否·可空 | Include source notes marked verified. Defaults to false. |
| `math_reference_read` | `includeFolded` | 布尔 | 否·可空 | Include folded material in note or neighborhood results. Defaults to false. |
| `math_reference_read` | ＋`cursor` | 字符串 | 否 | Continue a long result from the same mount, operation and version. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_reference_read` | `list` 成功 | Mounted projects and their full IDs follow. |
| `math_reference_read` | `list` · 确无挂载 | This project has no mounted references. |
| `math_reference_read` | `docs` 成功 | Reference documents for {{projectId}} follow. {{subgoalCount}} subgoals were confirmed. |
| `math_reference_read` | `docs` · 子目标查询失败 | The available documents are included. The subgoal list could not be read and its count is unknown. |
| `math_reference_read` | `fact_graph_map` 成功 | Read-only graph for {{projectId}}. |
| `math_reference_read` | `fact_graph_map` · 图不可读 | The reference graph could not be read. Its contents remain unknown. |
| `math_reference_read` | `fact_search` 成功 | Ranked results from {{projectId}} follow. |
| `math_reference_read` | `fact_search` · 无命中 | No source Facts matched “{{query}}” in this project. |
| `math_reference_read` | `fact_get` 成功 | Source Fact {{factId}} belongs to {{projectId}}. |
| `math_reference_read` | `fact_get` · 源记录不可用 | The source record could not be read. Check its ID and the selected mount. |
| `math_reference_read` | `graph_neighbors` 成功 | Relationships around {{anchorId}} in {{projectId}} follow. |
| `math_reference_read` | `graph_neighbors` · 孤点 | No visible neighbors were found within this radius. |
| `math_reference_read` | `gm_recent` 成功 | Source note previews from {{projectId}} follow. |
| `math_reference_read` | `gm_recent` · 末页 | There are no older visible notes for this selection. |
| `math_reference_read` | `gm_search` 成功 | Matching note previews from {{projectId}} follow. |
| `math_reference_read` | `gm_search` · 无命中 | No reference notes matched this search. |
| `math_reference_read` | `gm_get` 成功 | Source note {{id}} from {{projectId}} follows. |
| `math_reference_read` | `gm_get` · 不可读 | This note is unavailable in the selected reference. |
| `math_reference_read` | 同名或多挂载未指明 | Select one reference by its full project ID from list. |
| `math_reference_read` | 撤挂或无权限 | This reference is unavailable. Check the current mounts before requesting more material. |
| `math_reference_read` | 子目标确定为空 | The subgoal list was read successfully. No subgoals were recorded. |
| `math_reference_read` | 部分可读 | Only {{readCount}} subgoals could be read. The list is incomplete. |

## T14 math_explore

`reply` 只续原 Explorer。停止范围沿用该工具，勿把新 Worker 的显式全停规则套入。`model` 及 `thinkingLevel` 仅保留已有的可覆盖入口备稿。普通新模式删除这两个参数及其子键。`authorizedReadback` 只在确认有完整原文的可读入口时给出，否则省去；重读同一份截短的结果不能补全原文。启动、追问、状态、列表、结果和原生任务回送同样裁剪，只显示咨询号、实际轮次、可见标签、状态、`canReply` 和获准建议等业务内容。不把 `agentId`、`model`、`actualModel`、`thinkingLevel` 留在嵌套字段、失败或自动消息里。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_explore` | `spawn` | `task` | Open a consultation on a strategic or route-level question. |
| `math_explore` | `reply` | `exploreId`、`task` | Ask a follow-up in the same consultation when canReply is true. |
| `math_explore` | `status` | 可选 `exploreId` | Check progress and whether a consultation can take a follow-up. |
| `math_explore` | `result` | `exploreId` | Read the latest available response and its turn number. |
| `math_explore` | `stop` | 可选 `exploreId` | Stop a consultation or close an idle one. Omitting the ID targets all open consultations in this project. |
| `math_explore` | `list` | 无 | List this project’s consultations and their states. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_explore` | `action` | 字符串 | 是 | Select a consultation operation. |
| `math_explore` | `exploreId` | 字符串 | 否·可空 | The consultation returned by spawn. Required for reply and result. For status or stop, omission selects all. |
| `math_explore` | `task` | 字符串 | 否·可空 | The strategic question, competing routes or context to assess, or the follow-up for reply. |
| `math_explore` | `label` | 字符串 | 否·可空 | A short label identifying the topic of a new consultation. |
| `math_explore` | `subgoalId` | 字符串 | 否·可空 | An optional subgoal to focus the new consultation on. |
| `math_explore` | `model` | 对象 | 否·可空 | For an authorized launch override, choose the Explorer model. Otherwise use the saved selection. |
| `math_explore` | `model.provider` | 字符串 | 是 | The provider of the chosen model. |
| `math_explore` | `model.id` | 字符串 | 是 | The exact model identifier in that provider’s catalog. |
| `math_explore` | `thinkingLevel` | 字符串 | 否·可空 | A supported reasoning level for this new consultation, where selection is authorized. |
| `math_explore` | `timeoutSeconds` | 整数 | 否·可空 | Time allowed for this question or follow-up, from 60 to 1800 seconds. Defaults to 1800. |
| `math_explore` | ＋`cursor` | 字符串 | 否 | Continue the same consultation result, status or list with the returned nextCursor. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_explore` | `spawn` 成功 | Consultation {{exploreId}} started. You can continue other work or end this turn. |
| `math_explore` | `spawn` · 不可用 | The designated Explorer is unavailable. No substitute was started. |
| `math_explore` | `reply` 成功 | Follow-up accepted for {{exploreId}}, turn {{turn}}. |
| `math_explore` | `reply` · 仍在工作 | The previous turn is still running. Wait for its result before sending a follow-up. |
| `math_explore` | `status` 成功 | Consultation state {{state}}. Follow-up availability {{canReply}}. |
| `math_explore` | `status` · 不可定位 | Check list for consultations visible to this project. |
| `math_explore` | `result` 成功且无 E1/E2 结果头 | Provisional advice for {{exploreId}}, turn {{completedTurn}} follows. |
| `math_explore` | `result` · 尚无回复 | The consultation is running. No answer is available yet. |
| `math_explore` | `stop` 成功 | Stop or closure status for each selected consultation follows. {{outcomes}} |
| `math_explore` | `stop` · 部分未确认 | Check the remaining consultations in status before requesting another stop. |
| `math_explore` | `list` 成功 | The project’s consultations are listed below. |
| `math_explore` | `list` · 无记录 | There are no consultations in the available history. |
| `math_explore` | 会话已关闭 | This consultation is closed. A new question needs a new consultation. |
| `math_explore` | 仅有旧答，新轮在途 | The latest response is from turn {{completedTurn}}. Turn {{activeTurn}} is still running. |
| `math_explore` | 仅有旧答，新轮已终止 | Turn {{requestedTurn}} ended with status {{state}}. The available advice is from turn {{completedTurn}}, not an answer to the follow-up. |
| `math_explore` | 终止且无答复 | No assessment was returned for turn {{requestedTurn}}. |
| `math_explore` | 节选或完整性未证，替换普通结果头 | The assessment for turn {{completedTurn}} may be incomplete. Its final qualifications may be missing. {{authorizedReadback}} |
| `math_explore` | 无自动任务投递 | Automatic delivery is unavailable. Check result for {{exploreId}}. |

## T15 search_arxiv_theorems

下表的检索任务常量由[文献服务](../../../packages/hana-math/literature-service.mjs)发给检索端，不供对话角色执行。改动时核对检索协议。索引与原生网页权限分开，覆盖核验、Writer、Referee、Reader 无此工具。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 检索请求 task 常量 | Find theorems, lemmas or definitions relevant to the mathematical statement in the query. |

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `search_arxiv_theorems` | `query` | 字符串 | 是 | A mathematical statement or description of the result sought, in natural language or LaTeX. |
| `search_arxiv_theorems` | `num_results` | 整数 | 否·可空 | Number of results to request (1–100, default 10). |
| `search_arxiv_theorems` | ＋`cursor` | 字符串 | 否 | Continue reading the same search results. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `search_arxiv_theorems` | 成功 | Indexed statements and available arXiv and theorem IDs follow. Check the source passage and its standing assumptions before citing a nonstandard result. |
| `search_arxiv_theorems` | 空且无错误 | The index returned no matches for this query. |
| `search_arxiv_theorems` | 网络或服务错误 | The index request failed. No conclusion about matching sources is available. |
| `search_arxiv_theorems` | 定位缺项 | The index did not supply a complete locator for this item. Verify its identity before citing it. |
| `search_arxiv_theorems` | 材料过长 | Further index text is available at cursor {{nextCursor}} for this query. |
