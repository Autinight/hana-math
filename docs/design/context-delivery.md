# 委派、消息与恢复的工程交接

[行为设计书](objective-tools.md) · [人员与委派](private-worker-pool.md) · [宿主实测](../checklist.md#隔离验证)

以下给出新版应满足的运行结果和实施入口。1.1.7 的实际调用链另见[研究运行时](../architecture/research.md)。

## 项目授权

在首个模型请求之前，从同一份已保存授权生成名单、工具范围和余额。未配置、读取失败和明确空名单须能区分。建立项目或复制人员档案不授予派工权。权限以受信调用身份、当前项目与会话绑定为准；`callToken` 只供当次授权。只读参考项目不是本地前件。限时、精炼和论文角色保留各自边界。

## 原生子代理边界

沿用 App 管理的逻辑私有池与宿主私有会话、任务。先在匹配 SDK 的隔离 Host 验证下列配合，再选具体实现。`sdk.sessions.send` 的 `steer` 与 1.1.7 的 `math_team_main.steer` 含义不同；后者是 App 内单条待处理指导，不能直接承担广播。

| 当前状态 | 本次实际要做的事 |
|---|---|
| 正在推理或执行工具 | 新增信息优先尝试宿主原生投递；当前批次完成后进入下一次可用请求。确认已交宿主的消息不再走第二条发送路径。 |
| 自然回复结束 | 确认本次 `agent_end` 和在途工具状态后，由委派控制器统一选取下一次输入。一次只启动一份 Worker 请求。 |
| 待机 | 保留会话及开关。新消息可唤醒一次；处理结束若本人未恢复自主研究，继续等待。空闲宿主可能自行开轮，须验证与受控 `resume` 的互斥。 |
| 核验期间 | 同一 Worker 只保留一个待审提交。保留期间应送信息，待报告、登记结果与本人回合结束后交付。结果优先，不与自动续研争抢开轮。 |
| 正在退出或调动 | 先停止派生新工作。旧候选、事件、清理都按原归属完成。明确未投递且已失效的信息不转给新委派。 |

## 谁发起下一次请求

**Worker**：停机与失效绑定优先；其次处理待审结算；再投递仍适用的反馈和消息。仅在自主开关开启且没有具体输入时，使用[已定的续研选择句](objective-tools.md#自动消息)。回复为空、模型异常和正常结束要分别验证。取消 Research Round 层及主线总时限；保留技术超时和连续故障保护，等待本身不是故障。

**Main**：用项目事件唤醒，不无条件自循环。Leader 报告、人员变化、外部请求与定期审查按实际接收者投递。30 分钟检查投入，4 小时审查战略，重合时发战略审查。程序记录投递与异常；漏拍恢复时合并，去掉模型确认欠账。普通 Fact 和组内 Memory 送同题其他成员，含待机成员。

## 从基线切换

| 改动点 | 代码入口与要核对的旧假设 |
|---|---|
| 创立、恢复及停止 | [Main Control](../../packages/hana-math/main-control-service.mjs)、[首条消息](../../packages/hana-math/project/roster.mjs)、[Main 会话](../../packages/hana-math/project-main-session.mjs)：当前有首拍、暂停与确认接口。外部控制和模型侧动作分别处理。 |
| Worker 生命周期 | [运行控制器](../../packages/hana-math/research/run-execution.mjs) 的 `controlledWorkerRound`、`researchRound`、`researchTurns`、`workerTurns`，以及[策略](../../packages/hana-math/worker-policy.mjs)：既有轮次时限和两处首条 Fact 退出判断，收尾与正常待机必须分开。 |
| 受控句柄 | [会话适配器](../../packages/hana-math/research-sessions.mjs) 的 `resume`、`nextTurn` 与 `complete`；[运行入口](../../packages/hana-math/research/run-runtime.mjs) 的受控空回复判定。验证原生唤醒的开始、结束事件能否被正确归入这一轮。 |
| 指导、组内事件及 Main 通知 | [收件箱](../../packages/hana-math/research/objective-inbox.mjs)、[私池结果](../../packages/hana-math/project/private-results.mjs)、[事件类型](../../packages/hana-math/main-events.mjs)、[投递](../../packages/hana-math/main-delivery.mjs)。首条 Fact 后仍须可指导。Memory 保存与广播分开确认；未能唤醒时仍能按原编号读回。 |
| 工具和权限 | [声明](../../packages/hana-math/team-tools.mjs)、[分发](../../packages/hana-math/research-tools.mjs)、[绑定](../../packages/hana-math/research-bindings.mjs)和真实模型请求同时核对。若 Host 不支持在途刷新，先验证安全的回合边界再绑定。 |

## 研究材料与通知

- 取消普通主线的 `gm_*`、`math_local_memory`、`math_worker_context` 与 `math_worker_handoff`。按题读回用 `objective.get`；退稿原文按本人本次委派授权读取。`math_material_read` 的材料名来自绑定，授权附件与参考项目走各自的受限读取路径。
- 两级笔记允许整体写入和唯一片段替换。按当前作者权限与材料版本提交；长文按同一版本交付。Main 重建时优先给项目笔记，Worker 在已有课题接题时优先给本题笔记。其他材料按需检索，文档本身不设固定 token 配额。
- 组内 Memory 持久化后广播给同题其他成员；新 Fact 广播正式陈述，备选证明只广播定位信息。退稿回作者，报告给 Main。备注、指导、报告均不自动转为 Fact。材料保存成功与通知送达分别取证。
- 一份题目修订保留课题 ID 和历史。提交在途时仍按原候选文本核验；登记的结果是否适用于新陈述，由研究员重新判断。

## 恢复与结清

- 主线无须旧项目迁移，但**新版项目自身**必须能重启。先核实原任务、会话、待处理事件及提交。确认旧会话不可续用后才重建，保留本次委派、实际职务和续研开关。未明时阻止重复开工并给出可对账入口。
- 换 Main 后加载原题、项目笔记、课题及人员状态、未交付事件；仍有效的 Worker 继续。按[对话记录](../../packages/hana-math/horizons/dialogue.mjs)结束仅属原 Main 的外部请求。Worker 重新接入时获得当前课题、团队、职务、课题笔记和适用反馈。上下文压缩本身不触发额外模型请求。
- `goal.stop` 或 `complete` 结束调度；默认等当前回复和在途核验收尾，强停独立确认清理。恢复已停止的 Goal 只恢复 Main 调度。结算按原任务去重；见[仍需复验的现场](../confirmed-fixes.md)。
