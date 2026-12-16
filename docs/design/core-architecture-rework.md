# 核心架构重构返工清单

**待办 5 项，分两批实施。** 以 `v1.0.47`（`e1ec902`）为基线，编号沿用[工程计划](core-architecture-refactor.md)和[阶段评审表](core-architecture-phase3-4-review.md)。本轮只处理论文交付、工具说明和剪枝反馈。

**禁止为真实流程中难以发生的情形增加防御逻辑。** 模型负责研究判断，程序提供实际差异、可用操作和执行回执。沿用现有权限、独立核验、任务结算和历史数据保护。

## 第一批 · 论文交付与工具契约

- [x] **P1 · A6　区分精修计划与实际交付范围**

  合成集成测试从已冻结的 v1 开始。Writer 在文字精修中改动了定理前提。引文复核通过后，Editor 省略 `revisionScope`，没有新版盲审的 v2 仍晋升为 `READY`。同一场景在 `4301883` 保留 v1。测试使用模拟 Host、模型和 TeX 编译回执。

  - 保留 `start_polish` 和 `status` 对计划的回读。复用[现有差异计算](../../packages/hana-math/paper-studio/paper-dispatch.mjs#L53)，让 Editor 在交付前看到相对基准版的文件差异，按实际修改填写 `revisionScope`。
  - 在[交付服务](../../packages/hana-math/paper-studio/paper-service.mjs#L230)移除用初始计划自动免审的逻辑。`paper_deliver` 和 `math_paper(deliver)` 省略范围时恢复原有的 `math` 默认值。显式选择 `prose_only` 或 `citation_only` 时沿用现有轻量流程。编译、引文和盲审证据分别判定。
  - **验收**　在[论文集成测试](../../tests/paper-studio-integration.test.mjs#L490)中分别通过两个入口交付 v2。上述场景应得到 `DRAFT-v2`，当前版仍为 v1。补齐数学复核后可晋升。纯文字改动显式选择 `prose_only` 时，满足既有交付条件即可晋升，无需新盲审。
  - **修正测试**　[Wave 5C 用例](../../tests/phase5-wave5c-stability.test.mjs#L226)实际调用交付入口并读回 `currentVersion` 和 `frozen`。重建 PaperService 后执行 `resume`，检查该服务自己的会话绑定。漏掉恢复调用或错误恢复为 `draft` 时，测试应失败。

- [x] **P1 · A5　删除所有角色都无法执行的 `branch_create` 动作**

  - 同步清理[工具注册表](../../packages/hana-math/research-tools.mjs#L1152)、[调用示例](../../packages/hana-math/tool-normalizer.mjs#L571)、[分发逻辑](../../packages/hana-math/project/refinement-orchestration.mjs#L675)和[诊断 Skill](../../packages/hana-math/skills/research-diagnostics/SKILL.md#L67)。保留内部 `createBranch`。
  - **验收**　模型收到的动作、示例和错误提示均不再推荐 `branch_create`。`start_refinement` 和精炼计划启动仍能正常创建分支、启动精炼。

- [x] **P2 · A5　明确限时 Main 可以使用的 `math_subgoal` 动作**

  - 在[共享工具说明](../../packages/hana-math/research-tools.mjs#L1209)标明 `delegate` 和六个 `subproject_*` 动作仅持久项目可用。[限时 Main](../../packages/hana-math/research/run-execution.mjs#L1125) 的操作指引只推荐 `create`、`update`、`solve`、`abandon`、`reopen`、`list`、`get`。
  - **验收**　检查模型实际收到的说明。限时 Main 能正常管理子目标，持久项目 Main 仍能下钻、恢复和合并。沿用现有工具和 Host 注册机制。

## 第二批 · 剪枝反馈

- [x] **P2 · A1　区分已剪枝与真正缺失的事实**

  - [Core 提取](../../engine/src/hana_math_engine/proof_artifact.py#L310)识别剪枝文件后，经 [App 错误映射](../../packages/hana-math/proof-artifact-service.mjs#L348)向调用者返回 `prunedFactIds` 和 `fact_unprune` 提示。按已有证明派生时，利用[提交前复核](../../packages/hana-math/project/succession.mjs#L99)已读到的信息返回 `prunedDependencyFactIds`。
  - **验收**　同一事实剪枝后，新提取提示恢复方法，历史切版和按版本派生仍可用。真正缺失时不提示恢复。保留现有操作权限和有效性判断，不自动恢复事实。

- [x] **P2 · A1　统一原样重提后的剪枝计数**

  - [看板事实图](../../engine/src/hana_math_engine/research.py#L675)和[记忆概览](../../engine/src/hana_math_engine/dashboard_memory.py#L208)沿用[剪枝检索](../../engine/src/hana_math_engine/graph_nav.py#L1067)的口径。用已有文件清单排除同 ID 的活动副本，保留历史文件。
  - **验收**　在空项目中通过正常入口提交一条事实、剪枝、原样重提。三个视图的剪枝计数均依次为 0、1、0。重提后只有一条活动事实。概览可以省略值为零的字段。

## 本轮不做

- 不用正则、关键词或公式字符判断论文的数学含义，不增加用户确认，也不为 Editor 违反角色指令另加台账写入拦截。
- 不为作者、直觉等元数据增加逐字节审核，不为发布中断后更换决定再重放旧请求增加恢复协议。
- 不为人为拖慢磁盘、补停再重试或换任叠加多重异常新增幂等存储、回执状态或重启特判。迟到成功后原键再次建任务在两版均复现，迟到失败时的重复启动未在实际 ResearchService 路径复现。
- 不增加祖项目跨代锁、损坏档案扫描或丢失基座自动修复。保留三个服务的职责拆分和 A7、A8 优化。

## 验证

按[开发说明](../development.md)使用合成项目。每批通过公开入口核对结果，记录与同环境基线相比新增的失败。涉及宿主行为时，用匹配的官方 SDK 和隔离 Hana Host 验证。

| 批次 | 定向回归入口 |
| --- | --- |
| 第一批 | [论文集成](../../tests/paper-studio-integration.test.mjs)、[Wave 5C](../../tests/phase5-wave5c-stability.test.mjs)、[角色工具矩阵](../../tests/phase3-ownership-and-tool-matrix.test.mjs)、[研究工具](../../tests/research-tools.test.mjs)、[精炼启动](../../tests/refiner-orchestration.test.mjs) |
| 第二批 | [撤销与剪枝](../../tests/revocation-precedence-phase0.test.mjs)、[证明版本](../../tests/proof-artifact.test.mjs)、[换代与派生](../../tests/project-succession-phase2.test.mjs)、[Core 剪枝](../../engine/tests/test_fact_prune.py)、[图导航](../../engine/tests/test_main_graph_tools.py)、[看板与撤销优先级](../../engine/tests/test_revocation_precedence.py) |
