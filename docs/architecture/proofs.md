# 证明版本与精炼

**1.1.7 单证明实现基线。** 新版 Fact 与多份 Proof 分离，固定版本、精炼和论文的接入见[数学成果接口](../design/research-tools.md)。

## 版本记录什么，指针选择什么

[Python Core](../../engine/src/hana_math_engine/proof_artifact.py) 从结论根集沿已验 Fact 的真实前驱求传递闭包。Proof Artifact 固定这一次证明，不收整段研究历史。`contentHash` 涵盖成果类型、目标、根集、依赖、陈述与证明、定义和外部引用，不含运行状态。`factDigests` 另记逐份事实文件的摘要。改证要产生新 Fact，不能在版本层改接旧证明的前驱。

[版本服务](../../packages/hana-math/proof-artifact-service.mjs) 分别回答三个问题：

- **现在还有效吗？** `validationSnapshot` 只记创建时的核验。读时重算 `currentValidity`：撤销、缺件、摘要变化或基座失效可使版本失效；源图不可查时，历史仍可读，`source_unavailable` 不算有效。
- **维护哪一版？** 项目规范指针与各成果族的当前指针分开。首次提取也不默认设为规范版。切回历史版须显式确认并持锁重验依赖。`family` 只动本族，`canonical` 同时更新项目与本族指针，不删除后续版本。
- **覆盖原题吗？** `independent_result` 可以是规范版，但 `coversOriginalGoal` 恒为假，不改 Goal。`goal_proof` 要求项目已完成且有覆盖证据。公开提取时，闭包须包含全部结题事实，结论根须来自其中，陈述与目标规范化后相同。精炼可换结论根，不能换原目标；陈述不匹配须另经 Verifier 核验覆盖。仅凭所有根已验或人工确认都不够。

`manage_proof_artifact` 将读取与写入分开。短记录保持原样。若提取或恢复已提交但全文超出单次预算，先返回版本与 `nextRead`，再用 `get` 读取同一版本。列表和全文均可续读。每页重验当前授权及有效性，不能拿游标再次写入。复现见 [T47 长证明](../../tests/refiner-orchestration.test.mjs)。

## 退出闭包、剪枝和撤销

新版不再依赖某引理，差异预览只列出退出节点，不动事实图。Main 的 `fact_prune` 才把事实移出活跃图。仅被剪枝且摘要一致的依赖仍可支撑历史切版和按版本派生，不自动恢复。新提取（含从分支指定根派生）要求活跃闭包，遇到剪枝先由 Main 执行 `fact_unprune`。数学错误走 `fact_revoke`，可从已剪枝节点发起并级联；即使其他目录残留副本，撤销也优先。

从证明派生项目时挂载整张闭包 DAG 为只读基座，中间引理也可引用。有效性须追查上游撤销、失效与摘要变化；[严格溯源](../../packages/hana-math/seed-provenance.mjs)还逐代核对来源身份，不要把普通读取当成严格证据。派生项目的 `seed_invalidate` 只在本地停用指定种子及其下游，给源项目留复核提示，不替源项目撤销。

## 精炼独立调度，共用 Worker

主线活跃时可用 `plan_save` 固定当前有效的独立成果、项目代际、成果族、内容哈希、目标、约束和预算，不建分支。`plan_start` 重查基线，换版或失效不能自动跟随。按计划或直接启动精炼，都要等原 Goal 非活跃、Worker 结清。`started` 只表示宿主受理了指定 Refiner 的消息；投递未知先查原任务和会话，不重发。

[精炼调度](../../packages/hana-math/project/refinement-orchestration.mjs)将 Refiner 绑定到分支，由 Refiner 派工、引入原项目事实并送审。分支范围是基线闭包、显式引入的完整前驱闭包和新增已验事实。查到域外材料不等于可引用。精炼不唤醒原 Goal；本轮指令随运行传入，不覆盖 Main 派工。

主线和精炼共用 `startWorkerRun` 与独立核验、登记、回读机制。新项目按罗马名从本项目名单选择研究员，必须同时满足任务人数上限和共享点数。旧项目继续用原槽位。外部管理者使用 `math_proof_refinement`，旧项目和新项目的 Refiner 分别选择 `math_refiner` 和 `math_team_refinement`。

[分支 Worker](../../packages/hana-math/research-bindings.mjs)通过 `math_branch_context` 取得实际任务和核验意见，使用自己的 `math_branch_memory`。本次任务不接收原项目 Main 的普通指导。分支图只含允许引用的 Fact 和依赖。`branch_fact_submit` 不接受全局笔记编号。Refiner 在任务上下文中检查前驱与替代范围。

## 送审、决定与发布

[送审](../../packages/hana-math/refinement/review.mjs)时重算候选闭包，检查禁用与保留节点、替代关系、新增假设、联合图环路及目标覆盖。`review_ready` 固定基线、候选根与内容哈希、目标、替代和差异等审核信息，不代表获准发布。若报告原证疑错，先冻结受影响分支，复核确认并显式授权后才撤销。

工具侧的 `creator` 指获准的外部助手，不限最初建项会话。用户或 Director 另行决定后，由外部助手执行 `decide_refinement_review`；Main、Refiner 不能自行发布。合并和另存均需 `confirm: true` 与精确 `reviewId`。服务在锁内重算 `reviewDigest` 和候选闭包；即使 Fact ID 不变，只改外部引用也须重审。若额外核验过覆盖，合并凭证只存于内存，重启后要重新送审。

`merge_promote` 复查本族当前版，原题证明还检查规范证明冲突；默认仅在基线是规范版时接替它。`save_alternative` 另建独立成果族，不动原指针；转换成果类型会改变哈希，提交时改用逐件摘要比对。两条路径都在事实锁内复核磁盘内容，防止核验后、提交前发生撤销。

[发布协调器](../../packages/hana-math/refinement/publish-coordinator.mjs)以证明版本索引原子落盘为提交点。之后中断，按分支、任务、审核 ID、审核摘要和决定精确匹配已发布版本，只补齐发现回顾、任务、必要的分支记录和精炼索引，不重复建版或回退指针。

## 交给论文

Editor 维护规划与整稿，Writer 按委托写正文。Referee、Citation 与 Reader 分别只得到当次材料。审稿、引文台账、阅读诊断和编译记录由各自入口写入并绑定版本。主编不能用文件编辑替代独立记录。阶段草稿可以带占位编译，交付时仍有证明占位或未解决的缺口则保持草稿。见[写入权限](../design/paper-studio-2.0-methodology.md#独立记录的写入权限)和[交付检查](../design/paper-studio-2.0-methodology.md#未完成标记的交付检查)。

[论文来源](../../packages/hana-math/paper-studio/paper-source-reader.mjs)仍支持直接挂载项目。按成果建稿时，规范指针只供初选，随后固定项目、版本 ID 和内容哈希，主结论必须在该闭包内。换版只提示，撤销要报告风险。编辑可调整文字；实质改证走提案，另行授权启动源项目精炼，不等于授权合并或替换稿件来源。

回归入口：[剪枝与撤销](../../tests/revocation-precedence-phase0.test.mjs) · [运行隔离](../../tests/proof-refinement-e2e-integration.test.mjs) · [审核漂移与中断恢复](../../tests/proof-refinement-a2-baselines.test.mjs) · [论文绑定与提案](../../tests/proof-refinement-phase4.test.mjs)
