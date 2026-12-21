# 共享运行时：从工具调用到写入回执

**1.1.7 实现基线。** [文档索引](../README.md) · [开发与验证](../development.md) · [新版授权与投递](../design/context-delivery.md)

Hana Host 管会话和任务，App 核对调用者并协调研究流程，Python Core 管事实和记忆。排查一次失败，先找最后一个已经确认的动作：工具有没有送到模型，调用有没有到服务，写入有没有提交，回执有没有送回。四处需要的证据不同。

## 工具已注册，为什么还不能用？

[App 入口](../../packages/hana-math/index.js)先向 Host 注册工具、路由和任务处理器，再异步装配研究、项目与论文服务。[启动管理](../../packages/hana-math/bootstrap.mjs)保管注册回执，将任务转给对应服务。工具在后端就绪前不会进入业务逻辑；先看 `math_context(status)` 的 `readiness`，不要用设置页能打开或某项恢复完成来判断。启动不会自动续跑旧 Goal，项目历史按需核对。见[启动测试](../../tests/math-bootstrap.test.mjs)。

## 改一个工具动作，沿调用顺序检查

1. **模型收到什么？** [研究工具](../../packages/hana-math/research-tools.mjs)定义研究、项目、Goal 和精炼入口；[工作流工具](../../packages/hana-math/workflow-tools.mjs)用少量参数组合现有服务。论文、视野和设置各自注册。[动作注册表](../../packages/hana-math/action-registry.mjs)从动作定义派生参数表、示例和两种 Schema。`math_project` 沿用普通版，`math_proof_refinement` 发布严格版，可空字段不等于可省略。先用[宿主参数校验脚本](../../scripts/check-model-tool-arguments.mjs)核对原始调用；在 `execute` 之前被拒的参数，App 无法补救。
2. **参数如何到达服务？** 研究入口分离 Host 注入的 `context`，再[归一化](../../packages/hana-math/tool-normalizer.mjs)、按动作校验并分发。别名和 `W1` 这类槽位简写可以纠正；别名与正式字段冲突或参数冒充身份时，保留原字段供[校验器拒绝](../../tests/tool-normalizer.test.mjs)。同步检查[角色卡与工具描述预算](../../tests/contract-budget-and-hygiene.test.mjs)和 [Skill 原样示例](../../tests/skill-contract.test.mjs)，不要在测试中代填缺项。
3. **角色看得见吗？** [项目 Main 会话](../../packages/hana-math/project-main-session.mjs)设置工具后还要读回 Host 实际选择，排除 [UNSAFE_TOOLS](../../packages/hana-math/prepared-tool-selection.mjs)。同名工具也要检查动作范围，例如限时 Main 可管理子目标，但不能下钻子项目。见[角色矩阵](../../tests/phase3-ownership-and-tool-matrix.test.mjs)。
4. **调用者有权执行吗？** 可见性和 `sessionPermission.readOnly` 都不授予访问权。[研究绑定](../../packages/hana-math/research-bindings.mjs)核对活动运行、会话、角色归属和工作目录。限时研究由发起会话控制；[持久项目](../../packages/hana-math/project/access.mjs)的 `creator` 管理路径允许其他外部助手跨会话使用，内部角色不能借此绕过绑定。分别查[发起会话测试](../../tests/research-bindings.test.mjs)与[跨会话测试](../../tests/project-assistant-access.test.mjs)。

外部助手的项目权限由宿主注入的当前会话定位器和 `session:get` 回执确认。跨归属查询需要 `app/sessions.read`。只查当前调用者，不接收工具参数指定的会话，不从查询失败推断身份。建项时，任务回执必须指向同一会话。Σ 刷新时核对建项凭据和当前展示授权，不回查原助手会话。按 Agent 查询内部会话时，向 `session:list` 传 `agentId`。无筛选列表包含首条消息，可能超过宿主单条 RPC 的 32 MiB 上限。

[研究看板](../../packages/hana-math/project/workspace-dashboard.mjs)区分历史查阅与实时跟踪。归档会话和退役角色仍能证明既有身份，不能用来新开跟踪或发布新快照。历史读取仍受项目完整性和展示授权约束。宿主明确删除会话或磁盘缺少共享目录时，切换栏排除该项目。

[工具索引](../prompts/catalog.md)按 App 注册名列出各角色从同一操作中选择的不同声明。[工具文案](../../packages/hana-math/tool-text.mjs)按当前字段路径和枚举取稿。会话材料经 `math_material_read` 或对应的论文文件工具读取。App 注册、Host 选用、服务授权和 Core 校验要分别核实。

长回复先计算整个 JSON 文本的 UTF-8 长度。列表保留整项，单条超页时标出所属字段、片段位置和继续方式。通用读取见 [read-pages.mjs](../../packages/hana-math/read-pages.mjs)，图和记忆还需核对 [Core 分页](../../engine/src/hana_math_engine/read_pages.py)。每次继续都重新读取获准来源。查询错域、同长改写或撤权均不能拼接。写入已经受理时跟随回执查结果，不要重复写入。

## 状态不一致，以哪份记录为准？

以下路径相对 `sdk.dataDir`。看板、列表和历史回执都不能替代当前记录。

| 要判断的事 | 记录与维护入口 |
| --- | --- |
| 项目能用谁、还能用多少点 | [私有池](../../packages/hana-math/private-pool.mjs)以 `research/private-pool/index.json` 为提交点，关联身份、版本、项目授权与预占。[派工记录](../../packages/hana-math/project/private-dispatch.mjs)按原决策查受理状况 |
| 谁在主持、谁在调度 | [项目存储](../../packages/hana-math/project/store.mjs)在 `research/projects/<id>/project.json` 保存现任 Main 和工作记录；[Goal 控制](../../packages/hana-math/main-control-service.mjs)在 `research/main-controls/<id>.json` 保存调度代次、预算与唤醒。 |
| 换代或发布是否提交 | 现役代际看[谱系指针](../../packages/hana-math/project-lineage-service.mjs) `research/lineages/<goalLineageId>.json`，不看新项目目录是否存在。证明发布看[版本索引](../../packages/hana-math/proof-artifact-service.mjs) `proof-artifacts/<id>/index.json`，不从精炼任务状态反推。 |
| Worker 是否结清 | [运行存储](../../packages/hana-math/research/run-store.mjs)维护 `research/runs/<runId>/run.json`。按停止时记录的运行编号[核对结清](../../packages/hana-math/worker-stop-reconciliation.mjs)，不能拿同槽后一次运行替代。进入终态仍要查未决写入、任务结算与资源清理；证据不全保留未知。 |

[旧数据兼容](../../packages/hana-math/data-compat.mjs)只在内存中规范化，区分[字段缺失与损坏](../../tests/data-compat.test.mjs)，不改历史哈希，不补造核验证据。派工前复查项目归属、运行日志和 Host 任务；日志字节一致能省去重复解析，不能仅凭时间戳跳过读盘。超时前核实的部分回执可供复查，不能单凭缓存放行。

## 写入超时，能否重试？

按[错误分类](../../packages/hana-math/error-catalog.mjs)处理：输入错误改参数，权限拒绝查绑定，需要用户决定时停止，内部错误查脱敏错误码。可恢复状态不一定允许原样重发，还要看 `retryable` 和可选的 `recovery`。`math_context(tool_metrics)` 可查[脱敏指标](../../packages/hana-math/tool-metrics.mjs)，不记录参数、正文或凭据，也看不到宿主在调用前的拒绝。

- **App 业务写入**：接入[幂等存储](../../packages/hana-math/idempotency-store.mjs)且传入 `idempotencyKey` 时，先在 `idempotency/` 原子写入 `in_progress` 意图。同一作用域内同键异参报冲突；已完成则返回原结果，未完成先由业务服务核实实际副作用。例如[启动 Worker](../../packages/hana-math/project/private-dispatch.mjs)按键和运行归属认领已启动的运行，超时后迟到的失败回执若带运行编号也要登记。见[崩溃注入](../../tests/agent-ergonomics-wave1.test.mjs)和[迟到回执测试](../../tests/phase5-wave5c-stability.test.mjs)。
- **Core 写入**：`requestId` 标识一次底层请求，不是业务幂等键。Python 在项目锁内向 `context/projects/<id>/research/control/` 写请求日志。同编号、同指纹且已 `ended` 才回放原响应；只有 `started` 时返回 `indeterminate`，不能换编号盲重试。见[部分写入与失败回放](../../engine/tests/test_prepublication_refusal.py)。

## 修改 App 与 Python 之间的协议

[项目 Core 访问层](../../packages/hana-math/project-core-access.mjs)核对临时 Host 任务归属；[运行桥](../../packages/hana-math/runtime/research-runtime.mjs)固定启动参数，常规调用在 `research/core-calls/` 交换请求和结果，各限 1 MiB。返回时核对协议版本、请求编号与成功标志。`.complete` 只影响交换目录的容量预留；[任务结算和清理](../../tests/project-core-access.test.mjs)也不能证明写入成功。

[Python 入口](../../packages/hana-math/runtime/research_entry.py)交给 [dispatch](../../engine/src/hana_math_engine/research.py)复核操作、角色和作用域。Core 管事实图与记忆，App 组织[独立核验](../../packages/hana-math/research/verification.mjs)。[输入预检](../../engine/src/hana_math_engine/vendor/verify_prechecks.py)拒绝空白和纯占位，不按篇幅判断证明。`fact_submit` 核对候选与前驱摘要及核验报告；即使核验通过，App 仍须读回事实才能确认写入。

长事实由 [App 分页](../../packages/hana-math/fact-page.mjs)适配 32 KiB 工具回复，每页重新授权并读取全文，游标绑定项目、事实、全文哈希与字节偏移。改协议时分别跑[运行桥测试](../../tests/research-runtime.test.mjs)与 [Python 入口测试](../../engine/tests/test_research_entry.py)；下游影响范围与撤销原因用[同一组合成数据](../../tests/phase3-ownership-and-tool-matrix.test.mjs)比对两端。
