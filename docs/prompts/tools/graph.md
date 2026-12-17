# T23–T32 · 事实图、剪枝与纠错

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T23](#t23-fact_graph_map) | `fact_graph_map` | 当前图获准读者 | Map visible Facts and subgoals, including isolated nodes. The default map shows structure only. Request full for the same graph with complete Fact statements. |
| [T24](#t24-graph_neighbors) | `graph_neighbors` | 当前图获准读者 | Explore the neighborhood of a Fact or subgoal. Select a direction or follow linked notes. Fact entries include their statements, direct premises, depth and distance from the starting point. |
| [T25](#t25-fact_frontier) | `fact_frontier` | 持久 Main | Find active Facts that no other active Fact uses directly. Returns statements, dependency depth, closure size, seed status and related subgoals. |
| [T26](#t26-fact_closure) | `fact_closure` | 持久 Main、获准普通 Worker | Trace one or more conclusions through all recorded premises. Each Fact appears once, premises first. The default is structure; full adds complete statements. |
| [T27](#t27-fact_diff) | `fact_diff` | 持久 Main、获准普通 Worker | Compare the recorded dependencies of two proof routes. Returns shared and route-specific Fact IDs, including indirect premises, and counts for each set. |
| [T28](#t28-fact_prune_preview) | `fact_prune_preview` | 持久 Main | Preview which Facts could leave the active graph, which premises are shared and which subgoals may change. The preview makes no changes. |
| [T29](#t29-fact_prune) | `fact_prune` | 持久 Main | Archive a dispensable part of the active graph without revoking its mathematics. This can change subgoal references and leave a solved subgoal without support. |
| [T30](#t30-fact_pruned_search) | `fact_pruned_search` | 持久 Main | Find archived Facts by ID or topic. Inspect the original statements, pruning reasons, replacements and prerequisites for restoration without changing the active graph. |
| [T31](#t31-fact_unprune) | `fact_unprune` | 持久 Main | Restore selected archived Facts to the active graph. Earlier changes to subgoals remain in effect. |
| [T32](#t32-fact_revoke) | `fact_revoke` | 获准纠错的 Main | Revoke an erroneous Fact and invalidate results that depend on it. This affects active and archived work and cannot be undone by restoring a pruned Fact. |

## T23 fact_graph_map

T23、T26 缺省 `mode` 等同显式 `structure`，均可首调 `full`。续页绑定实际模式、筛选或根集、项目、图版本和授权。单条命题未完也要标明并给续读位置；`full` 不扩大 `include_solved_subgoals` 的范围。完整性核对见[研究工具回归](../../design/worker-validation.md#研究工具)。旧版 T23、T26 无 `mode` 和 `cursor`，只按原能力标明预览，不套用新版回执。

分支限定在本次允许视图。只有事实节点时，T23 删 `include_solved_subgoals` 并替换简介和 `cursor`；T24 删 `notes`、`include_verified`、`include_folded`，替换简介、起点与 `all`。同样裁剪返回的节点、关系、计数和补救提示，不借续读恢复被禁材料。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 旧版替换 Description | Map the visible graph. Fact entries include statement previews, not complete statements. |
| 新版只允许事实节点，替换 Description | Map visible Facts and their directed dependencies. The default is structure; full adds the registered statements. |
| 只允许事实节点，替换 cursor | Continue this graph version in the same mode. |

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_graph_map` | `include_solved_subgoals` | 布尔 | 否·可空 | Include summaries of solved subgoals. Defaults to false. |
| `fact_graph_map` | ＋`mode` | 字符串 | 否 | Defaults to structure for IDs, directed links and statistics. Choose full on any new query to add complete Fact statements. Neither mode includes proofs. |
| `fact_graph_map` | ＋`cursor` | 字符串 | 否 | Continue the same graph version with the same mode and subgoal selection. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_graph_map` | 缺省或 structure | Dependency map for {{version}}. Statements are omitted in structure mode. |
| `fact_graph_map` | full | Map for {{version}} with registered statements, not proofs. |
| `fact_graph_map` | 节点、边或命题未完 | The map is incomplete. Keep the same mode and filters and pass {{nextCursor}} as cursor. |
| `fact_graph_map` | 空图 | No nodes are visible in this graph with the current selection. |
| `fact_graph_map` | 图已变化 | The graph changed. Start a new map before comparing nodes or edges. |
| `fact_graph_map` | 改模式或筛选后沿用旧位置 | Start a new map without a cursor when changing the mode or filters. |

## T24 graph_neighbors

只有相应可见的节点才能成为起点或中继。可见范围缺少子目标或笔记时，按范围删相应选项。`hop` 是本视角最短距离，图深另列。`notes` 不能引入证明依赖。`depth` 取正整数，不限于旧版的一至两跳。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 仅事实节点的视图，替换 Description | Trace visible dependencies or uses of a branch Fact within a chosen number of steps. |
| 仅事实节点的视图，替换 anchorId | The full ID of an accessible branch Fact. |
| 仅事实节点的视图，替换 all | Follow visible proof links in both directions. This is the default. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `graph_neighbors` | ＋`view` = `dependencies` | `view` | Follow recorded links toward prerequisites only. |
| `graph_neighbors` | ＋`view` = `dependents` | `view` | Follow links back to results that use the starting node, directly or indirectly. |
| `graph_neighbors` | ＋`view` = `notes` | `view` | Find related research notes. A note link supplies context only. |
| `graph_neighbors` | ＋`view` = `all` | `view` 可省略 | Explore both directions and visible note links. This is the default. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `graph_neighbors` | `anchorId` | 字符串 | 是 | The full 16-character lowercase hexadecimal Fact ID or the subgoal ID beginning with sg-. |
| `graph_neighbors` | `depth` | 整数 | 否·可空 | Maximum number of hops, any positive integer. Defaults to one. The starting point has distance zero. |
| `graph_neighbors` | `include_folded` | 布尔 | 否·可空 | Include solved and abandoned subgoals and their folded notes. Defaults to false. |
| `graph_neighbors` | `include_verified` | 布尔 | 否·可空 | Include linked notes already marked verified. Defaults to false. |
| `graph_neighbors` | ＋`view` | 字符串 | 否 | Select which relationships to follow from the starting point. |
| `graph_neighbors` | ＋`cursor` | 字符串 | 否 | Continue with the same starting point, view, radius and filters. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `graph_neighbors` | 正常 | Neighborhood of {{anchorId}}. Hop counts are shortest distances in this view. Edges retain their recorded direction. |
| `graph_neighbors` | 孤点 | The starting node has no visible neighbors in this view. |
| `graph_neighbors` | 起点不可读 | The starting node is unavailable in this scope. Check the full ID and the selected graph. |
| `graph_neighbors` | 视角或半径变化 | Start a new neighborhood query after changing the view or radius. |
| `graph_neighbors` | 深度非法 | Use a positive whole number of hops. |

## T25 fact_frontier

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_frontier` | `limit` | 整数 | 否·可空 | Number of tips to select, from 1 to 128. Defaults to 64. Larger closures come first, then deeper tips. |
| `fact_frontier` | ＋`cursor` | 字符串 | 否 | Read the rest of the selected results from the same graph version. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_frontier` | 完整 | Found {{frontierCount}} active tips. |
| `fact_frontier` | 上限 | Showing {{returned}} of {{frontierCount}} tips. The selection is limited. |
| `fact_frontier` | 空结果 | There are no active tips in this graph. |
| `fact_frontier` | 有只读种子 | A mounted seed can appear as a tip. It remains read-only. |
| `fact_frontier` | 统计失败 | The frontier could not be computed. No tip count is available. |

## T26 fact_closure

T26、T27 也向[普通持久 Worker](../inventory.md#交付给谁)开放只读，不扩至限时、精炼、Explorer 或 Verifier。缺省和续页规则同 T23，不替 T28 增加任何参数。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 旧版仅 Main，替换 Description | Trace the roots and their recorded premises in dependency order. The statement fields are previews. |

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_closure` | `fact_ids` | 字符串数组 | 是 | One to 64 distinct verified Fact IDs. Shared premises of these roots are included once. |
| `fact_closure` | ＋`mode` | 字符串 | 否 | Defaults to structure for IDs, direct links, size, depth and proof length. Request full directly to include complete statements for the roots and all premises, without proofs. |
| `fact_closure` | ＋`cursor` | 字符串 | 否 | Continue this union of dependencies with the same roots, mode and graph version. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_closure` | 缺省或 structure | Dependency structure for {{version}}. No statements or proofs are included. |
| `fact_closure` | full | Closure for {{version}} with registered statements for the roots and premises, not proofs. |
| `fact_closure` | 全集统计已核实 | The closure contains {{size}} Facts including the roots. Maximum depth {{depth}}. Total proof length {{proofChars}} characters. |
| `fact_closure` | 列表或命题未完 | This page covers part of the closure. Pass {{nextCursor}} as cursor with the same roots and mode. |
| `fact_closure` | 根集、模式或版本已变 | This position no longer matches the closure. Discard earlier pages and start a new query. |
| `fact_closure` | 不可得完整闭包 | The complete closure cannot be established in this scope. Do not infer that an inaccessible dependency is absent. |
| `fact_closure` | 重复根 | Supply each root only once. |

## T27 fact_diff

直接传左右根集。不要求预查 T26。保留 `truncated` 与完整计数，不加三组分页。集合相同不能推出逻辑等价，交集不能证明引理不可绕过。

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_diff` | `left` | 字符串数组 | 是 | One to 64 distinct final Fact IDs for the first route. |
| `fact_diff` | `right` | 字符串数组 | 是 | One to 64 distinct final Fact IDs for the second route. The two routes may overlap. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_diff` | 结果 | Shared {{sharedCount}}. Left only {{leftCount}}. Right only {{rightCount}}. Changes in the statistics are measured from left to right. |
| `fact_diff` | 相同闭包 | Both routes use the same recorded set of Facts. Their arguments may differ. |
| `fact_diff` | truncated 为真 | Counts cover the complete sets. The displayed ID lists are incomplete. Check the relevant fact_closure before inferring that a Fact was unused. |
| `fact_diff` | 闭包不全 | The routes could not be compared completely within this scope. No reliable comparison is available. |

## T28 fact_prune_preview

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_prune_preview` | `fact_ids` | 字符串数组 | 是 | One to 64 distinct active Fact IDs to assess. A branch tip can serve as a starting point. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_prune_preview` | 可剪 | Candidates are listed in prunable. The preview includes any prerequisites used only within the removable region. Nothing was archived. |
| `fact_prune_preview` | 共享边界 | Facts in shared_boundary remain in use or are protected. Keep them outside the removal set. |
| `fact_prune_preview` | 活跃下游 | Other active results still depend on these Facts. Reassess the downstream results in review_tips before choosing a set. |
| `fact_prune_preview` | 受影响子目标 | The listed subgoals may lose premises or supporting results. Check their current objectives and work in progress. |
| `fact_prune_preview` | 目标含种子 | Mounted seeds are protected. See blocked_seeds for the excluded targets. |
| `fact_prune_preview` | 报告缩略 | Some impact details are missing. Inspect the relevant branches before deciding what to archive. |
| `fact_prune_preview` | 原目标不可读 | An active target could not be confirmed. Check the current graph and the full IDs. |

## T29 fact_prune

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_prune` | `fact_ids` | 字符串数组 | 是 | One to 64 active non-seed Facts. Include every active dependent of the selected set. If several batches are needed, start at the tips. |
| `fact_prune` | `reason` | 字符串 | 是 | Explain why this part of the proof is no longer needed and what survives. |
| `fact_prune` | `replaced_by` | 字符串数组 | 否·可空 | Up to 32 active Facts outside this batch to take over affected subgoal references. Check that they support the intended claims. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_prune` | 已剪枝 | Archived {{prunedIds}}. Subgoal changes are listed in {{subgoalChanges}}. |
| `fact_prune` | 末条结项依据被剪空 | Subgoal {{subgoalId}} was abandoned after losing its last supporting result. |
| `fact_prune` | 仍有外部依赖 | An active result outside the selection depends on it. Check the current pruning preview and narrow or reconsider the selection. |
| `fact_prune` | 种子 | Mounted evidence cannot be pruned here. Leave it in place. |
| `fact_prune` | 替代项冲突 | Each replacement must remain active outside the archived set. |
| `fact_prune` | 历史只读 | This workspace has been superseded. Its active graph cannot be reorganized here. |
| `fact_prune` | 原记录写入后关联失败 | Archiving was recorded. Subgoal reconciliation is incomplete. Check both records before making another change. |

## T30 fact_pruned_search

用 `fact_id` 按号只读[归档原文](../../design/worker-validation.md#优先修复)，不恢复事实。不能将旧版全文检索命中等同于按号读原始证明。撤销优先，不回传受限材料。

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_pruned_search` | `query` | 字符串 | 否·可空 | Terms from a statement, ID, replacement or pruning reason. With no query, browse the most recently archived Facts first. |
| `fact_pruned_search` | `limit` | 整数 | 否·可空 | Maximum archive matches, from 1 to 50. Defaults to 10. |
| `fact_pruned_search` | ＋`fact_id` | 字符串 | 按号时 | Read the original archived statement, proof and reason by full ID. Leave query and limit unused. |
| `fact_pruned_search` | ＋`cursor` | 字符串 | 否 | Continue the selected archive entry or result set at the returned position. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_pruned_search` | 检索 | Archive matches include the recorded reasons, replacements and restoration requirements. |
| `fact_pruned_search` | 按号读取 | Archived Fact {{factId}} remains outside the active graph. Its original record follows. |
| `fact_pruned_search` | 未命中 | No accessible archived Facts matched this selection. |
| `fact_pruned_search` | 缺前件 | Restoration requires the archived premises in restore_requires. Blocked premises are listed separately. |
| `fact_pruned_search` | 撤销已确认 | This record was revoked. It is unavailable for restoration. |
| `fact_pruned_search` | 理由不可核对 | The original pruning reason could not be confirmed. The accessible mathematical text is shown separately. |

## T31 fact_unprune

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_unprune` | `fact_ids` | 字符串数组 | 是 | One to 64 archived Fact IDs. Include required archived premises in the same set or restore those premises first. |
| `fact_unprune` | `reason` | 字符串 | 是 | Explain why the results are needed in the active argument again. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_unprune` | 已恢复 | Restored {{restoredIds}}. Review any subgoal links that should change. |
| `fact_unprune` | 缺依赖 | Required premises are missing from the active graph and this request. Inspect restore_requires in the archive. |
| `fact_unprune` | 已撤销 | Restoration is blocked by a revocation in the dependency chain. |
| `fact_unprune` | 不在归档 | The selection includes a Fact that cannot be confirmed as archived. Check the current graph and archive. |
| `fact_unprune` | 旧代 | Restoration is unavailable in a superseded workspace. |

## T32 fact_revoke

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fact_revoke` | `fact_id` | 字符串 | 是 | Full ID of the erroneous local Fact, whether active or pruned. |
| `fact_revoke` | `reason` | 字符串 | 是 | Identify the error, the failing step and its mathematical consequence. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fact_revoke` | 正式撤销已确认 | Revocation recorded for {{revokedIds}}. Reassess any conclusions that relied on them. |
| `fact_revoke` | 实际重开的子目标 | The following subgoals reopened after losing their evidence. {{reopenedIds}} |
| `fact_revoke` | 下游通知未证实 | The local revocation is recorded. Delivery to affected projects or proof versions is unconfirmed. |
| `fact_revoke` | 只读种子 | This mounted Fact belongs to its source. Report the defect for source review. |
| `fact_revoke` | 记录不明 | Revocation is unconfirmed. Check the original record and its dependents before any further correction. |
| `fact_revoke` | 无该权力 | This session cannot revoke project Facts. |
