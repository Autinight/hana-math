# 证明版本与精炼

[双证明回归](../checklist.md#证明版本) · [证明工具](../prompts/tools/proof.md) · [开发指南](../development.md) · [验收](../checklist.md)

| 要查的对象 | 除来源 `projectId` 外还需核对 |
|---|---|
| [送审候选](research.md#从候选到可引用的-fact) | `submissionId` 和判定、登记回执 |
| 具体证明 | `factId` 和 `proofId` |
| 固定成果 | `artifactId` 和 `contentHash` |

**下游引用命题，交付固定证明。** 一条 Fact 的正式陈述不随换证改变。若推理依赖某份证明中的中间结果，而该结果不在正式陈述内，就须另行确立或在本次论证中推导。否则切换证明会破坏下游依据。

## 从送审到登记

1. [工具定义](../../packages/hana-math/objective-tools.mjs)区分角色和动作。[提交协调](../../packages/hana-math/research/verification.mjs)把候选交给 [Core](../../engine/src/hana_math_engine/research.py) 的 `prepare_submission`。候选摘要绑定上下文与解析后的提交内容，`predecessorDigests` 只取直接前件陈述的摘要，不取整份证明文件。
2. Objective 核验会话经[运行分发](../../packages/hana-math/research/run-invocation.mjs)的 `verifier_fact_get` 进入 `readStatement`。先检查提交、委派和会话仍有效，再从项目当前记录提取陈述，排除失效基座的影响。这里按项目和字段限制读取，不以直接前件清单作编号白名单。[读取审计](../../packages/hana-math/verification-read-evidence.mjs)另按清单核对宿主记录中实际返回的文本和连续页；工具可见或有游标都不是读全的证据。
3. `math_verification_report` 给出判断。核验可并行，同一运行内的登记与回读串行。`registerReview` 校验报告摘要，Core 的 `fact_submit` 重算候选、前件资格及摘要，仅 `correct` 登记。App 按返回的 `proof_id` 回读，核对命题和证明后才记 `accepted`。排查另证时看 `alternative`，不要用当前选中的证明代替回读。`not-recorded` 是登记失败，`interrupted` 是核验中断，均不同于 `rejected`。

## 活跃图与固定闭包

[身份计算](../../engine/src/hana_math_engine/core/schema.py)用 `compute_statement_id` 和 `compute_proof_id` 分别处理陈述和证明。[ObjectiveGraph](../../engine/src/hana_math_engine/objective_graph.py) 在同一份锁内清单上计算变更，由 `research.py` 校验容量后发布。下面的路径均相对项目的 `shared/fact_graph/`。

| 现象 | 核对位置 |
|---|---|
| 有另证，图的边却没变 | `proofs/<factId>/<proofId>.md` 保存各份原文，`facts/<factId>.md` 是当前选择的副本。`graph` 只按已选边遍历；`switch_proof` 才更换副本。缺失原件不能用副本补证。 |
| 归档后不能启用备选 | `prune` 区分 `blockingFactIds` 与 `affectedProofs`。`_pruned` 保留原选择，按 `missingFactIds` 用 `fact_prune` 的 `restore` 恢复。新提取要求活跃闭包；读已有版本不自动恢复归档。 |
| 撤证影响和预期不同 | `revoke` 与预览共用 `_impact`，从全部证明求独立支撑。看 `_revoked_proofs` 的逐证标记、`_unproved` 的失证命题和 `_revoked` 的被否定命题，不能只查活跃目录。 |

归档只改变活跃范围，不否定结论。仅备选证明引用某个前件时，不阻止归档；启用前须先恢复该前件。撤掉最后一份有效证明使命题变为未证，不表示命题为假。撤销命题则否定它及其全部证明。两种撤销都要检查归档成果；备选证明互相成环不能构成独立支撑。返回 `switch_required` 时，先按预览恢复必要前件、切换证明，再重算影响。

[提取与验效](../../engine/src/hana_math_engine/proof_artifact.py)沿根集求传递闭包。`proofManifest.proofIds` 记每个节点采用的证明，`factDigests` 记原件摘要。`contentHash` 覆盖成果类型、目标、根集、依赖、陈述、证明、定义和外部引用，不含运行状态。若 Core 省略大正文，[版本服务](../../packages/hana-math/proof-artifact-service.mjs)的 `readClosureFacts` 按指定证明补读并逐件核对摘要。

`validationSnapshot` 记录创建时的核验。检查 `currentValidity` 时，`_pinned_proof` 可按摘要找到换证前的原件；仅换证或归档不会使旧版失效。原件丢失、被改、撤销或基座失效要单独报告。排查撤证尤其要看 `revokedProofs`，即使 `revokedFactIds` 为空也可能有旧版失效。

[撤证协调](../../packages/hana-math/project/proof-coordination.mjs)在 Core 提交后分别刷新成果并通知精炼、论文和研究视野。某一步失败仍继续其余步骤，`impactUnconfirmed` 只列出未确认的部分（`artifacts`、`refinement`、`papers`、`horizons`）。根据这些名称回读对应记录，不要把空的影响列表当成核验结论，也不要重发撤证。

[看板导出](../../packages/hana-math/workspace-dashboard-routes.mjs)的 `/api/proof-artifacts/:artifactId/export` 按本地页面选中的项目读取指定版本，交付前复核请求身份。[ZIP](../../packages/hana-math/proof-artifact-export.mjs)在内存中生成，由[页面的 `handleExportZip`](../../packages/hana-math/ui/dashboard/proof-artifacts-view.mjs) 保存。包内的 `MANIFEST.json` 和 `verification/provenance.json` 同时给出创建时的 `validationSnapshot` 与导出时的 `validityAtExport`，不会追踪之后的撤证。能下载旧版不代表能把它恢复为当前版本。

## 结题、覆盖与指针

Main 用 `goal complete` 提交一组已验 Fact 和推导说明。[结题服务](../../packages/hana-math/project/completion.mjs)提取当前证明闭包，和精炼共用[独立核验任务](../../packages/hana-math/project/coverage-tasks.mjs)。Verifier 以原题为准，判断全部所选结论能否共同推出原题。结论本身已经核验，说明中的额外前提仍需有依据。

- **核验中**　Goal 保持 `active`。原会话收到 `verifying_coverage` 后结束本轮，核验缺口或中断由同一个会话任务回传。暂停、换代或证明失效都会阻止旧回执结题。
- **通过后**　[Main 控制器](../../packages/hana-math/main-control-service.mjs)记录 `completed` 和覆盖凭据，再固定 `goal_proof`。查 `completion.artifact` 或 `completion.publicationError`。发布失败不重启研究。
- **再次提取**　按结题时的整组 Fact 和证明版本复用已存凭据。精炼原题证明时每份候选都要重新核验。只覆盖局部问题的结果可单独提取为 `independent_result`。
- **历史记录**　旧版成果可查阅和导出。缺少绑定当前 Goal 和证明内容的独立核验凭据时，仅凭历史结题状态无法重新提取原题证明，也无法将旧版原题证明恢复为规范版。
- **选择**：`manage_proof_artifact` 首次提取也不默认设为规范版。`restore` 经显式确认并重验后，`family` 只改本族 `currentArtifactId`，公开入口默认的 `canonical` 同时改项目 `canonicalArtifactId` 和本族指针。不会删除后续版本或切换图上的证明。独立成果可为规范版，但 `coversOriginalGoal` 仍为假。
- **长回执**：提取或恢复已提交而全文超页时，按 `nextRead` 用 `get` 续读同一版本，不重发写请求。逐页复核授权和有效性。

### 成果版本与当前有效性

[版本服务](../../packages/hana-math/proof/versions.mjs)固定根集、闭包、证明与核验快照。[目标覆盖](../../packages/hana-math/proof/coverage.mjs)将独立核验凭据绑定到 Goal 和 Core 生成的内容摘要，涵盖原题、根集合、证明闭包和定义。[有效性](../../packages/hana-math/proof/validity.mjs)读当前证据，提交前在事实写入锁内复核。[存储层](../../packages/hana-math/proof/store.mjs)独占记录、索引和版本指针写入。先写原件，再原子提交索引。未被索引收录的原件只供诊断。

历史记录即使可读，也未必具备 `fact_revoke` 要求的 Objective 证明身份。不能为旧图推测证明编号。查[换证与撤证](../../tests/proof-artifact-pins.test.mjs)、[索引外的原件](../../tests/proof-artifact.test.mjs)或[来源传播](../../tests/project-seed-validity.test.mjs)时分别核对。

## 精炼与发布

[精炼调度](../../packages/hana-math/project/refinement-orchestration.mjs)把 Refiner 绑定到分支。外部助手可在主线活跃时用 `math_proof_refinement` 的 `plan_save` 保存本族当前有效的独立成果、项目代次、哈希、目标、约束与预算，不建分支。`plan_start` 重查基线，不跟随换版。直接 `start_refinement` 或按计划启动都要等 Goal 非活跃、在途工作结清。投递不明先查原任务和会话，`started` 只说明开场消息已受理。

Refiner 用 `math_team_refinement` 派工，受项目名单、任务人数和共享点数约束。分支可引用范围由基线闭包、`import_facts` 显式引入的前件闭包和新增已验事实组成，仍须排除禁用项。`refiner_fact_graph` 只读；成员用 `fact_submit` 独立送审。精炼不唤醒原 Goal，也不继承 Main 的普通派工指令。

`task_get`、任务转移、决定回执和看板均按[私池占点记录](../../packages/hana-math/project/private-dispatch.mjs)列出活跃与待确认的 Worker。任务文件里的运行记录用于保留启动时间、计数和识别重放，不证明仍在运行。`stop_worker` 返回 `pending` 时仍须等结算；结清后只移除匹配的任务、研究员和运行，不另唤醒 Refiner。辅助退出记录写失败不改变已提交的结算结果。

[精炼集成测试](../../tests/refinement-integration.test.mjs)在调用 `task_get` 前检查普通停止、强停和再派工后的看板与任务回执。首次派工的启动结果未明时，区分[确认没有运行日志](../../tests/private-dispatch.test.mjs)和[已有日志但诊断未明](../../tests/refiner-orchestration.test.mjs)：前者释放占点，后者保留占点。

首条 Fact 确认登记后，`fact_accepted` 将成果记入分支。运行结清后，非主动停止的完成或失败运行只发一次 `worker_exited`；[精炼调度的 `handleRefinementWorkerEvent`](../../packages/hana-math/project/refinement-orchestration.mjs) 记录退出，通知本分支 Refiner，取得结清回执时附上余额。退出不替代任务转移、送审或覆盖核验。`task_transition.handoff` 仍由任务单独写入；历史运行的 `handoff` 和任务的 `lastWorkerHandoff` 可读，不重发通知。

1. **送审**：[审核服务](../../packages/hana-math/refinement/review.mjs)重算闭包，检查替代、保留与禁用节点、新增假设、联合图环路和目标覆盖。[差异](../../packages/hana-math/proof-refinement-diff.mjs)把前件不变的改证记为 `rewritten`，改边为 `rewired`，退出闭包不等于归档。`review_ready` 固定审核快照，不是发布许可。疑错先冻结相关分支，复核和撤销另行处理。
2. **决定**：用户或 Director 单独决定后，获授权的外部助手用 `decide_refinement_review` 执行。发布须 `confirm: true` 和精确 `reviewId`。[决定服务](../../packages/hana-math/refinement/decisions.mjs)持锁重验候选和 `reviewDigest`，外部引用变化也须重审。原题覆盖核验的合并凭证只在内存中，重启后须重新送审。
3. **发布**：`merge_promote` 检查本族当前版，原题证明还检查规范证明冲突；默认仅在基线是规范版时接替它。`save_alternative` 新建独立成果族，不动原指针。转换成果类型会改变哈希，此时用逐件摘要核对。[发布协调器](../../packages/hana-math/refinement/publish-coordinator.mjs)以版本索引原子落盘为提交点。中断后按分支、任务、审核 ID、审核摘要和决定匹配已发布版本，只补回顾、任务、必要的分支记录与精炼索引。

## 派生与溯源

`fork_project_from_proof` 从有效版本挂载只读闭包；若从分支指定根，则先从活跃闭包建快照。派生项目可以引用中间引理，但不能直接改写基座。[严格溯源](../../packages/hana-math/seed-provenance.mjs)逐代核对来源身份、内容与撤销情况。下游在本地停用种子只影响本地依赖，并向源项目提示复核，不代替源项目撤销。

逐跳先验挂载副本，再用其中的 `proof_id` 与来源摘要查原件。上游换用新证或归档时，旧证仍可用。撤掉旧证或撤掉其前提后，依靠旧证的挂载失效。`upstreamRevokedFactIds` 只收明确撤回的陈述，失去证明的结论列入 `upstreamInvalidatedFactIds`。来源缺失另记可用性，不会抹去已知的本地失效。Horizons 还要求每代项目元数据和挂载记录能相互印证。

**来源暂时不可读。** `source_unavailable` 时可查阅历史，不能据此恢复成果或派生项目。[结题检查](../../packages/hana-math/project/completion.mjs)不因这一状态单独拒绝。已经确认的撤销、失效或篡改仍会阻断受影响的结论。

## 交给论文

[稿件来源](paper-studio.md#来源与版本)固定到具体证明。重开旧稿时按固定选择检查整份闭包，即使当前版本已经换证。改证经提案和独立精炼处理。

定向回归：[图与纠错](../../engine/tests/test_objective_graph.py) · [Verifier 入口](../../tests/verifier-fact-get.test.mjs) · [固定版本与论文](../../tests/proof-artifact-pins.test.mjs) · [精炼调度](../../tests/refiner-orchestration.test.mjs) · [审核漂移与中断恢复](../../tests/refinement-publication.test.mjs)
