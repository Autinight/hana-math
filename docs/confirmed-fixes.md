# 交付前仍须复验的故障

[实施路线](roadmap.md) · [隔离验证](checklist.md#隔离验证)

下列是 1.1.7 开发期间观察到的真实症状。旧项目不迁移，复现用合成项目；现场曾恢复运行不表示故障已修复。详细流水存于[本机快照](roadmap.md#查阅历史资料)。

## 待排查：送审后运行失败，提交仍在核验中

`6649`，2026-12-18 11:15–11:19（UTC+8）。两次 `fact_submit` 返回 `pending` 后，运行报 `MODEL_TURN_FAILED`；两份提交仍处于 `verifying`，各占 1 点。对账唯一阻塞项 `SUBMISSION_UNSETTLED`，读取审计为 `VERIFIER_NOT_CLEAN_COMPLETED`。后经授权对账结清，均未登记。原始失败角色、模型配置与随后 Main 中断的因果关系未确认。

**复验**：分别让 Worker 收尾、Verifier 启动、核验中途失败，再模拟迟到裁决和进程重启。检查[会话](../packages/hana-math/research-sessions.mjs)、[运行](../packages/hana-math/research/run-execution.mjs)、[核验](../packages/hana-math/research/verification.mjs)。应能定位角色与阶段，保留原稿和对账证据。执行异常不作数学退稿；仅在终止或登记已确认后结清一次。

**2.0.0 候选的合成复验**：[集成用例](../tests/main-goal-worker-integration.test.mjs)分别注入 Worker 和 Verifier 的模型异常。已确认失败时保留出错角色，不留悬挂核验。核验中撤回仍等待登记，写入未明时重启也不重复登记或提前退点。未核实旧现场故障的唯一成因。

## Worker 批量读取 Fact 与错误追踪

同日 `6649` 记录 56 次读取。按发出和返回顺序观察，串行 15/16 成功，同批两次 20/20，三次 8/12，四次 4/8。共有 7 次 `app_resource_call_token_invalid`，另有各一次超时与编号不存在。分批观察不能证明宿主实际并发度或根因。

**复验**：隔离宿主对照串行和 2、3、4 条同批读取。合法请求应全部成功，混入未知编号只应影响该条。保留每次调用的独立授权。对照 Worker 回执、`doctor.workerToolFailures` 和 `tool_metrics` 的错误码与计数；基线后两处曾分别退化为 `RESEARCH_TOOL_FAILED` 与 `UNKNOWN`。诊断不记录令牌值或正文。

**2.0.0 候选的合成复验**：经同一 Worker 发起两条搜索、三段正文读取和一次四条混合读取。原实现将逻辑工具名和实际 Core 操作名比较，混合读取中的未知编号误报 `RESEARCH_RUNTIME_REJECTED`。改为核对实际操作后，该条返回 `FACT_NOT_FOUND`，其余三条原文无误。另在读回时注入宿主授权失效，工具和运行记录均保留 `app_resource_call_token_invalid`，不返回正文、不提前回收对应 IPC。夹具无法证明真实宿主的令牌时序，仍需实机对照。

## 最近的实机证据怎样使用

实机事件只决定要复现的场景，不声称新版仍有同样缺陷。关闭问题时留下合成输入、版本、观测结果、对应自动化测试及隔离 Host 证据。未覆盖的环境在交接中单独列明。
