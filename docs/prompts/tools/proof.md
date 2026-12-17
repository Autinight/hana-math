# T43–T48 · 证明版本、派生与发布

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T43](#t43-start_refinement) | `start_refinement` | 外部管理者 | Start a Refiner on a valid proof version after the Goal is inactive and outstanding work has settled. Publication requires a separate decision. |
| [T44](#t44-submit_refinement_review) | `submit_refinement_review` | 绑定的 Refiner | Submit verified candidate roots for review against the original target and branch constraints. An independent coverage check may follow. |
| [T45](#t45-create_paper_from_artifact) | `create_paper_from_artifact` | 外部管理者 | Create a paper workspace pinned to one valid Proof Artifact and its content hash. Later pointer changes leave the manuscript’s source fixed. |
| [T46](#t46-fork_project_from_proof) | `fork_project_from_proof` | 外部管理者 | Start a new workspace for the same question or derive an independent problem from a verified proof. The mounted dependency graph is read-only. |
| [T47](#t47-manage_proof_artifact) | `manage_proof_artifact` | 外部管理者 | Inspect proof versions and their present validity, extract a version from verified roots or restore a previous selection. Canonical status and coverage of the original problem are separate. |
| [T48](#t48-decide_refinement_review) | `decide_refinement_review` | 授权的外部管理者 | Carry out a separate decision by the user or Director on a refinement task. Publishing a candidate requires explicit approval of its exact review. |

## T43 start_refinement

本页六项均为递归严格声明。传递空值与省略键不同。启动已保存的计划用 [T33](refinement.md#t33-math_proof_refinement) 的 `plan_start`，不能按 T43 重造一次。基线、授权、结算与指针按[证明版本](../../architecture/proofs.md)复核。

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `start_refinement` | `projectId` | 字符串 | 是 | The full project ID that owns the baseline. |
| `start_refinement` | `baseArtifactId` | 字符串 | 是·可空 | Select an exact valid version. Null uses the canonical version. With no canonical version, an eligible completed project with just one completion Fact can supply its first baseline. |
| `start_refinement` | `objective` | 字符串 | 是 | State the improvement sought and the conclusion to preserve. |
| `start_refinement` | `workerTask` | 字符串 | 是·可空 | Optional mathematical directions for the planned work. Defaults to the objective. |
| `start_refinement` | `type` | 字符串 | 是·可空 | Choose replace, bypass, consolidate or rebuild to describe the intended change. Defaults to bypass. |
| `start_refinement` | `idempotencyKey` | 字符串 | 是·可空 | Optional identifier for this operation. Reuse only with the original inputs to recover the same request. |
| `start_refinement` | `detail` | 字符串 | 是·可空 | Return a summary by default. Choose full for the available records. When a write returns nextRead, follow that read without repeating the write. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `start_refinement` | 首次自动建基线 | Created baseline {{baseArtifactId}} from the sole completion Fact. The canonical pointer is unchanged. |
| `start_refinement` | 受理 | The Host accepted the opening message for task {{taskId}} on {{branchId}} using {{baseArtifactId}}. A candidate review is still outstanding. |
| `start_refinement` | 幂等重放 | This request already identifies task {{taskId}}. Check the current task state for progress. |
| `start_refinement` | 无规范版且不可自动建版 | No canonical version was available. Select an existing valid version or extract an eligible baseline. |
| `start_refinement` | 原项目繁忙 | The source has active or unsettled work. Check the Goal and outstanding runs before starting refinement. |
| `start_refinement` | 投递不明 | Opening delivery is unconfirmed. Inspect the existing task and Refiner session before considering another request. |

## T44 submit_refinement_review

对应 [T33 的 prepare_review](refinement.md#t33-math_proof_refinement)，`candidateRootFactIds` 在那里叫 `factIds`。两者的回执和后台异步消息共用下表。多根送审按角色稿提供结论根，底层精炼预检能在唯一精确匹配时解析，不能把这个特例移给 T47。`prunedCount` 只计退出闭包的节点。 只有真实快照和对应 `reviewId` 均已确认才选就绪句；仅改变任务状态不触发。异步失败交 [Q4](../refinement.md#q4-交回分支)，不与即时回执重复。

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `submit_refinement_review` | `projectId` | 字符串 | 是·可空 | Use null for the project of the bound refinement or supply its full ID. |
| `submit_refinement_review` | `branchId` | 字符串 | 是 | The branch that produced the proposed proof. |
| `submit_refinement_review` | `taskId` | 字符串 | 是 | The task whose candidate is ready for review. |
| `submit_refinement_review` | `candidateRootFactIds` | 字符串数组 | 是 | Supply 1–64 distinct full IDs of verified conclusions in the permitted branch scope. The complete dependency closure is checked. |
| `submit_refinement_review` | `concludingFactId` | 字符串 | 是·可空 | For a multi-root goal proof, identify the verified root intended to imply the entire original target. A sole root is selected automatically. |
| `submit_refinement_review` | `replacementMap` | 对象数组 | 是·可空 | Pair replaced results with their proposed substitutes and record the effect on later deductions. |
| `submit_refinement_review` | `replacementMap[].oldFactId` | 字符串 | 是 | The full ID of the original Fact being replaced. |
| `submit_refinement_review` | `replacementMap[].newFactId` | 字符串 | 是 | The full ID of a different, verified replacement in the candidate. |
| `submit_refinement_review` | `replacementMap[].relation` | 字符串 | 是·可空 | Use exact for the same result, stronger for a strengthening or contextual for a replacement valid in a specified setting. Defaults to exact. An incompatible replacement blocks review. |
| `submit_refinement_review` | `replacementMap[].newAssumptions` | 字符串数组 | 是·可空 | State any additional premises the replacement needs. |
| `submit_refinement_review` | `replacementMap[].assumptionsConfirmed` | 布尔 | 是·可空 | Set true only after accounting for each additional premise. This acknowledgment cannot establish goal coverage. |
| `submit_refinement_review` | `replacementMap[].downstreamRebuiltFactIds` | 字符串数组 | 是·可空 | Identify verified results rebuilt to handle the changed implication. |
| `submit_refinement_review` | `replacementMap[].note` | 字符串 | 是·可空 | Explain why the revised argument can use this replacement. |
| `submit_refinement_review` | `detail` | 字符串 | 是·可空 | Return a summary by default. Choose full for the available records. When a write returns nextRead, follow that read without repeating the write. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `submit_refinement_review` | `verifying_coverage` | The conclusion is undergoing an independent check against the original target. End this turn and await the result. |
| `submit_refinement_review` | `review_ready` | Review {{reviewId}} is ready. Report its ID, the available proof comparison and the number of Facts leaving the closure, if known. Then stop. Do not ask for confirmation, merge or switch versions. |
| `submit_refinement_review` | 有差异数且未说明含义 | {{prunedCount}} Facts leave the candidate’s dependency closure. The project graph is unchanged. |
| `submit_refinement_review` | 范围、循环或保留项失败 | The candidate does not meet the branch constraints. Check {{affectedFacts}} and their dependency chains. |
| `submit_refinement_review` | 额外假设未交代 | Explain how the new premises are justified and which downstream implications were rebuilt. |
| `submit_refinement_review` | 结论根不唯一 | Identify the candidate root whose statement is intended to imply the full original target. |
| `submit_refinement_review` | 审查中版本变化 | The proof or task changed during review. Check the current candidate and any outstanding review before deciding whether to resubmit. |
| `submit_refinement_review` | 未建立覆盖 | The verified conclusion has not established the entire target. Check the missing implication before resubmitting. |

## T45 create_paper_from_artifact

`artifactContentHash` 在 T45 由引擎解析，不是可填参数。多来源改用 [T34](manuscript.md#t34-math_paper)。

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `create_paper_from_artifact` | `projectId` | 字符串 | 是 | The full project ID that owns the intended proof. |
| `create_paper_from_artifact` | `artifactId` | 字符串 | 是·可空 | Select a particular valid version or use null for the current canonical version. Its roots become the headline results. |
| `create_paper_from_artifact` | `title` | 字符串 | 是·可空 | Optional manuscript title. Uses the version title when available. |
| `create_paper_from_artifact` | `brief` | 字符串 | 是·可空 | Give the Editor the intended audience, emphasis and scope of the paper. |
| `create_paper_from_artifact` | `autoDraft` | 布尔 | 是·可空 | Request an Editor session after creation. Defaults to true and requires the writing roles to be ready. Use false for a workspace alone. |
| `create_paper_from_artifact` | `idempotencyKey` | 字符串 | 是·可空 | Optional identifier for this operation. Reuse only with the original inputs to recover the same request. |
| `create_paper_from_artifact` | `detail` | 字符串 | 是·可空 | Return a summary by default. Choose full for the available records. When a write returns nextRead, follow that read without repeating the write. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `create_paper_from_artifact` | 已建稿且会话存在 | Paper {{paperId}} is pinned to {{artifactId}}. Editor session {{editorSessionId}} is available. Check the paper status for drafting progress. |
| `create_paper_from_artifact` | 仅建稿 | Paper {{paperId}} was created from {{artifactId}}. No Editor was started. Use math_paper resume when drafting is wanted. |
| `create_paper_from_artifact` | 缺配置 | Automatic drafting requires the missing roles {{roles}}. A workspace alone can be requested with autoDraft set to false. |
| `create_paper_from_artifact` | 无规范版 | Choose an existing valid artifactId. No canonical version is available. |
| `create_paper_from_artifact` | 失效或内容哈希不符 | The specified version could not be validated against its source. Inspect that exact version before proceeding. |
| `create_paper_from_artifact` | 已建稿但启动结果不明 | Paper {{paperId}} exists. Check its status for a live Editor before requesting a resume. |

## T46 fork_project_from_proof

严格传全键。`mode` 选一项，来源三选一。换代只适用于主课题，源 Goal 须非活动、Worker 与 Core 结清且无运行或校验中的精炼。派生新题不承接旧题的结题判断。详情见[项目换代](../../architecture/projects.md#换工作区还是开新题)。新模式启动资格另按[授权名单](../roster.md)判定。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `fork_project_from_proof` | `mode` = `supersede_goal` | `sourceProjectId`、`confirmSupersede` 为真 | Continue the same problem in a new generation and freeze the old workspace for research. The source must be inactive and settled. |
| `fork_project_from_proof` | `mode` = `derive_new_goal` | `sourceProjectId`、`newProblem` | Use the proof as a starting point for a different problem in a new lineage. |
| `fork_project_from_proof` | 来源组合 · 规范版 | 组合，三个来源键均为空 | Use the source project’s current valid canonical version. |
| `fork_project_from_proof` | 来源组合 · 指定版本 | 组合，只填 `sourceArtifactId` | Mount the selected valid version and its complete closure. |
| `fork_project_from_proof` | 来源组合 · 分支 | 组合，只填 `sourceBranchId` 和 `seedRootFactIds` | Create a fixed snapshot from the active, verified branch closure without changing the source’s canonical pointer. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `fork_project_from_proof` | `sourceProjectId` | 字符串 | 是 | The full ID of the main project that owns the source proof. |
| `fork_project_from_proof` | `mode` | 字符串 | 是 | Choose whether the new workspace continues the same problem or addresses a different one. |
| `fork_project_from_proof` | `sourceArtifactId` | 字符串 | 是·可空 | For an existing version, give its ID and leave both branch fields null. Leave all three null to select the canonical version. |
| `fork_project_from_proof` | `sourceBranchId` | 字符串 | 是·可空 | For a new snapshot, select the source branch and provide seedRootFactIds. Leave sourceArtifactId null. |
| `fork_project_from_proof` | `seedRootFactIds` | 字符串数组 | 是·可空 | For a branch snapshot only, list 1–64 distinct verified roots by full ID. |
| `fork_project_from_proof` | `title` | 字符串 | 是·可空 | Optional title for the new workspace. |
| `fork_project_from_proof` | `newProblem` | 字符串 | 是·可空 | For derive_new_goal, give the complete new question. Leave null when continuing the original problem. |
| `fork_project_from_proof` | `confirmSupersede` | 布尔 | 是·可空 | Set true only with explicit authorization to make the previous generation read-only for research. |
| `fork_project_from_proof` | `startGoal` | 布尔 | 是·可空 | Request a separate Goal in the new project. Defaults to false. |
| `fork_project_from_proof` | `idempotencyKey` | 字符串 | 是·可空 | Optional identifier for this operation. Reuse only with the original inputs to recover the same request. |
| `fork_project_from_proof` | `detail` | 字符串 | 是·可空 | Return a summary by default. Choose full for the available records. When a write returns nextRead, follow that read without repeating the write. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `fork_project_from_proof` | `supersede_goal` | Workspace {{projectId}} continues lineage {{goalLineageId}} at generation {{generation}}. Research on the previous generation is frozen. |
| `fork_project_from_proof` | `supersede_goal` · 未满足换代条件 | Check the source Goal, outstanding runs, refinement and explicit authorization to supersede. |
| `fork_project_from_proof` | `derive_new_goal` | Project {{projectId}} has its own question and lineage. The source remains unchanged. |
| `fork_project_from_proof` | `derive_new_goal` · 缺新题 | Supply the full independent problem with its hypotheses and intended conclusion. |
| `fork_project_from_proof` | 来源组合不合法 | Select one source. Give an artifact ID, give a branch with its roots, or leave all three source fields null for the canonical version. |
| `fork_project_from_proof` | 已有版本使用剪枝存档 | The mounted version relies on the listed archived Facts. Their digests were checked. They remain outside the source’s active graph. |
| `fork_project_from_proof` | 分支新取闭包含剪枝 | A new snapshot needs an active closure. The source Main can assess whether the archived dependencies should return to the active graph. |
| `fork_project_from_proof` | 已挂载 | Mounted {{mountedSeedCount}} verified Facts and {{mountedEdgeCount}} recorded dependencies from {{sourceArtifactId}}. Goal status {{goalStatus}}. |
| `fork_project_from_proof` | 新 Goal 状态未回传 | The workspace was created. Check its own Goal status before requesting a start. |
| `fork_project_from_proof` | 前代迟到 | This receipt belongs to an earlier generation. Check the current workspace and Goal before taking further action. |
| `fork_project_from_proof` | 上游不可查 | The source lineage could not be verified. Validity is undetermined until the source is available. |

## T47 manage_proof_artifact

长记录按最终序列化长度分页。提取或恢复已提交而全文超页时，按 `nextRead` 指定版本调用 `get`，其余必填空键补 `null`。分页的版本记录将 `facts` 列在 `artifact` 旁，按返回顺序读取。`fragment` 标明字段、索引、编码及位置。逐页重新检查当前有效性，分页中省略检查时刻，保留版本证据和有效性结论。

动作均带 `projectId`。公开入口 `restore.target` 空值的实际缺省是 `canonical`。不套用底层服务自身的 `auto` 缺省。`list` 的公开处理器没有按族过滤。指针改变不动已绑定的论文，也不替换证明中的 Fact。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `manage_proof_artifact` | `list` | `projectId` | List versions, their validity, coverage and the current canonical selection. |
| `manage_proof_artifact` | `get` | `projectId`、`artifactId` | Read one version with a current validity check. Use full detail for the stored proof record. |
| `manage_proof_artifact` | `extract` | `projectId`、`rootFactIds`、`artifactKind`，按类型给 `targetStatement`、`concludingFactId` | Freeze an active verified closure as an independent result or an eligible proof of a completed Goal. |
| `manage_proof_artifact` | `restore` | `projectId`、`artifactId`、`confirm` 为真 | After explicit confirmation, revalidate the version and change the selected pointer or pointers. Later versions remain available. |
| `manage_proof_artifact` | `artifactKind` = `independent_result` | `artifactKind`、`targetStatement` | Record a result under its own hypotheses. It never establishes original-goal coverage by virtue of extraction. |
| `manage_proof_artifact` | `artifactKind` = `goal_proof` | `artifactKind`，须已结题并有覆盖证据 | The closure must include all completion Facts. A concluding root from those Facts must state the target under the same hypotheses. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `manage_proof_artifact` | `action` | 字符串 | 是 | Choose a read, extraction or change of selection. |
| `manage_proof_artifact` | `projectId` | 字符串 | 是 | The full ID of the project whose versions are being managed. |
| `manage_proof_artifact` | `artifactId` | 字符串 | 是·可空 | For get or restore, select the exact version to inspect or restore. |
| `manage_proof_artifact` | `rootFactIds` | 字符串数组 | 是·可空 | For extraction, supply 1–64 distinct full IDs of active verified results. Their prerequisites are included. |
| `manage_proof_artifact` | `artifactKind` | 字符串 | 是·可空 | For extraction, choose an independent result or a proof of the original Goal. |
| `manage_proof_artifact` | `targetStatement` | 字符串 | 是·可空 | State the complete mathematical target for extraction. Only a single-root goal_proof may use null to copy its verified statement. |
| `manage_proof_artifact` | `title` | 字符串 | 是·可空 | Optional title for the extracted version. |
| `manage_proof_artifact` | `concludingFactId` | 字符串 | 是·可空 | For a multi-root goal_proof, select the completion Fact among the roots whose statement matches the target. A sole root is selected automatically. |
| `manage_proof_artifact` | `artifactFamilyId` | 字符串 | 是·可空 | On extraction, select the intended independent result family or leave null for a new one. Goal proofs use the goal-proof family. |
| `manage_proof_artifact` | `setCanonical` | 布尔 | 是·可空 | Set true only to make this extraction canonical. Defaults to false even for the first version. |
| `manage_proof_artifact` | `target` | 字符串 | 是·可空 | For restore, family changes only that family’s current version. The default, canonical, changes both the family and the project selection. |
| `manage_proof_artifact` | `confirm` | 布尔 | 是·可空 | For restore, set true only after explicit approval of the change. |
| `manage_proof_artifact` | `detail` | 字符串 | 是·可空 | Return a summary by default. Choose full for the available records. When a write returns nextRead, follow that read without repeating the write. |
| `manage_proof_artifact` | `cursor` | 字符串 | 是·可空 | For list or get, pass nextCursor with the same project, action, version and detail. Start with null. Never repeat a write to read more. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `manage_proof_artifact` | `list` 成功 | Found {{count}} proof versions. Canonical selection {{canonicalArtifactIdOrNone}}. |
| `manage_proof_artifact` | `list` · 无记录 | This project has no recorded proof versions yet. |
| `manage_proof_artifact` | `get` 成功 | Version {{artifactId}} has current validity {{validity}}. Original-goal coverage {{coversOriginalGoal}}. |
| `manage_proof_artifact` | `get` · 不可见或无匹配 | Check the project and full version ID against the visible list. |
| `manage_proof_artifact` | `extract` 成功 | Recorded {{artifactId}}. Canonical selection {{canonicalArtifactIdOrNone}}. Original-goal coverage {{coversOriginalGoal}}. |
| `manage_proof_artifact` | `extract` · 闭包失效 | The active dependency closure could not be established. Inspect the affected roots and their current prerequisites. |
| `manage_proof_artifact` | `restore` 成功 | Selection restored for {{target}}. Current family version {{familyCurrentArtifactId}}. Canonical version {{canonicalArtifactIdOrNone}}. |
| `manage_proof_artifact` | `restore` · 未确认 | Confirm the exact version and which selection may change before restoring it. |
| `manage_proof_artifact` | 独立成果成为规范版 | The independent result is canonical. This selection leaves the original Goal and its coverage unchanged. |
| `manage_proof_artifact` | 目标覆盖不够 | Goal-proof extraction needs a completed project and a verified conclusion matching the target. Record a narrower result separately if that is the intended scope. |
| `manage_proof_artifact` | 历史可读但来源不可查 | The historical version is readable. Its present validity could not be confirmed from the source. |
| `manage_proof_artifact` | 仅剪枝且已验摘要 | This version relies on archived Facts whose digests still match. They remain archived. |
| `manage_proof_artifact` | 已撤销 | A revoked dependency invalidates this version. Select a supported proof before reuse. |

## T48 decide_refinement_review

`decision` 五选一，均传 `projectId`、`taskId`。`confirm` 对放弃也是必需，来自外部编排检查。`reviewDigest` 作为附加比对项可空，服务重算。`continue` 不生成新审核，只有唤醒证据确立时使用成功句。`pause` 不给在途任务结清背书。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `decide_refinement_review` | `decision` = `merge_promote` | `reviewId`、`confirm` 为真 | Publish the approved review as the next version of its family. Canonical promotion follows the chosen setting. |
| `decide_refinement_review` | `decision` = `save_alternative` | `reviewId`、`confirm` 为真 | Publish the approved candidate in a separate independent family while preserving existing selections. |
| `decide_refinement_review` | `decision` = `continue` | 可选 `reason` | Resume work on this task and send any new direction to its coordinator. |
| `decide_refinement_review` | `decision` = `pause` | 可选 `reason` | Pause the task without publishing a candidate. |
| `decide_refinement_review` | `decision` = `abandon` | `confirm` 为真 | End the task without publishing its candidate. Explicit confirmation is required. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `decide_refinement_review` | `projectId` | 字符串 | 是 | The full ID of the project that owns the review. |
| `decide_refinement_review` | `taskId` | 字符串 | 是 | Identify the task named in the decision. |
| `decide_refinement_review` | `decision` | 字符串 | 是 | The specific action authorized by the user or Director. |
| `decide_refinement_review` | `reviewId` | 字符串 | 是·可空 | For either publication decision, copy the exact review ID that was approved. |
| `decide_refinement_review` | `reviewDigest` | 字符串 | 是·可空 | Optional additional check against the digest of that same approved review. |
| `decide_refinement_review` | `promoteCanonical` | 布尔 | 是·可空 | For merge_promote only, set true to select the new canonical version or false to leave the current selection. Null follows whether the baseline was canonical. |
| `decide_refinement_review` | `confirm` | 布尔 | 是·可空 | Set true only after explicit approval to merge, save separately or abandon. |
| `decide_refinement_review` | `reason` | 字符串 | 是·可空 | Record the decision’s rationale or the mathematical direction for further work. |
| `decide_refinement_review` | `detail` | 字符串 | 是·可空 | Return a summary by default. Choose full for the available records. When a write returns nextRead, follow that read without repeating the write. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `decide_refinement_review` | `merge_promote` | Published {{publishedArtifactId}} in the original family. Canonical status {{isCanonical}}. |
| `decide_refinement_review` | `merge_promote` · 本族已换版 | The family or canonical proof changed. Inspect the live versions and obtain a decision on the current candidate. |
| `decide_refinement_review` | `save_alternative` | Saved {{publishedArtifactId}} as a separate independent result. Prior selections are unchanged. |
| `decide_refinement_review` | `save_alternative` · 未具批准的审核 | Select the exact current review and obtain explicit approval for a separate result. |
| `decide_refinement_review` | `continue` | Continuation accepted for task {{taskId}}. The coordinator wake was confirmed. |
| `decide_refinement_review` | `continue` · 唤醒不明 | Check task_get and the coordinator session. Request continuation again only if the task is paused and delivery did not occur. |
| `decide_refinement_review` | `pause` | Task {{taskId}} is paused. Check outstanding runs separately. |
| `decide_refinement_review` | `pause` · 转换失败 | Check the current task state and outstanding work before pausing. |
| `decide_refinement_review` | `abandon` | Task {{taskId}} was abandoned. No version was published by this decision. |
| `decide_refinement_review` | `abandon` · 未确认 | Obtain explicit authorization to abandon this task. |
| `decide_refinement_review` | 审核漂移 | The approved review no longer matches the live candidate. Obtain a new review and a separate decision on it. |
| `decide_refinement_review` | 额外覆盖凭证不在 | The independent coverage evidence must be renewed before merging. Have the candidate reviewed again. |
| `decide_refinement_review` | 有疑错冻结 | Publication is suspended while the original proof is under independent assessment. |
| `decide_refinement_review` | 提交后曾中断且匹配成功 | The exact decision already published {{publishedArtifactId}}. The existing publication was recovered without issuing another version. |
| `decide_refinement_review` | 相同任务已终结但决定不符 | This task already has a different recorded outcome. Inspect that outcome before requesting another change. |
