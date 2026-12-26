# Objective 实现地图

[开发索引](../README.md) · [按工具名查参数](../prompts/catalog.md) · [按角色查权限](../prompts/inventory.md#普通持久研究的工具) · [合成场景](../checklist.md#合成项目)

普通研究从外部助手建项开始，Main 在项目内组织课题，Worker 按委派运行。查故障时，先确定哪一份记录能回答问题，再沿持有该记录的服务追踪。会话对话不能替代任务或登记回执。

## 课题、委派与记录

一个项目围绕原题（Goal）展开。Main 把研究方向组织成课题（Objective）。修订课题保留编号、团队和历史，已送审候选仍按提交原文核验。成员全部退出也不删除课题。调动人员则必须结清旧委派，即使回到同一题也不复用旧授权。

| 信息 | 谁写 | 谁读或接收 |
|---|---|---|
| [项目笔记](../prompts/objective.md#tool-project_notes)，综合各条路线对原题的理解、已知结论和未证思路的数学依据 | Main | Main 和项目成员 |
| 课题笔记：团队共识与困难 | 现任 Leader | Main 和同题成员 |
| 组内交流：尝试、发现和待机原因 | 同题成员 | 同题其他成员收原文；Main 可按题查阅 |
| 汇报：现在需要 Main 知道的情况 | 现任 Leader | Main。更新笔记不自动发报告 |

两级笔记支持整体写入和唯一片段替换。讨论和汇报不能替代已验命题。个人指导只投给本人，待机不改变职务。具体时序见[消息投递](research.md#消息去哪了)。

## 注册和角色

[App 入口](../../packages/hana-math/index.js) 注册的是全部可用工具。会话只选择其中一部分；公开名称、宿主解析名和内部操作名不一定相同。

1. **模型看到了错误的动作或参数。** 查[身份声明](../../packages/hana-math/objective-tools.mjs)和宿主本轮实际选择。五组工具分身份静态注册，不在模型请求发出前改写。Leader 替换笔记工具并增加报告入口；切换职务时区分当前和下一轮的选择。
2. **合法调用被拒绝。** 查[分发器](../../packages/hana-math/research-tools.mjs)。先用公开名称校验输入，Worker 保留公开名称到[绑定授权](../../packages/hana-math/research-bindings.mjs)，再按逻辑操作执行业务。Main 从[项目入口](../../packages/hana-math/project-service.mjs)核对绑定；Refiner 有[独立分支授权](../../packages/hana-math/project/refinement-orchestration.mjs)。
3. **工具可见却不能落笔。** 工具名不是权限。查本次委派是否有效、写入时是否仍任 Leader。离组后再次加入同一课题不能继承旧职务。

## 生命周期与权限

| 要核实的事实 | 权威记录与入口 | 不要据此推断 |
|---|---|---|
| 谁获授权，还能派几人 | [私有池](../../packages/hana-math/private-pool.mjs)的项目授权、成员资格、成本与预占；[派工服务](../../packages/hana-math/project/private-dispatch.mjs)逐人启动 | 有档案不等于获准；宿主受理不等于已开工；待机不等于已退点 |
| 谁是 Leader，笔记是否有效 | [课题记录](../../packages/hana-math/project/objective-records.mjs)持有 Leader 的委派编号、笔记和交流记录；成员与余额来自预占 | 人名相同不代表是同一次委派；记录已保存不等于已广播 |
| Main 是否还在调度 | [Goal 控制](../../packages/hana-math/main-control-service.mjs)核对 Goal、代次与调度；[Main 投递](../../packages/hana-math/main-delivery.mjs)核对具体消息 | 暂停不代表 Worker 已停止；宿主受理不代表模型已读 |
| Worker 下一次为何被唤醒 | [运行控制](../../packages/hana-math/research/run-execution.mjs)与[收件箱](../../packages/hana-math/research/objective-inbox.mjs)按运行编号追踪输入、反馈和待机 | 新消息触发响应不等于恢复自主探索 |
| 重启后能否重建委派 | [恢复判断](../../packages/hana-math/research/objective-recovery.mjs)核对旧会话、原任务、候选与未明写入；新尝试使用新运行编号 | 重启本身不授权再派工；未读历史不等于没有历史 |
| 候选是否成为 Fact | [核验服务](../../packages/hana-math/research/verification.mjs)按 `submissionId` 核对候选、独立判定和登记结果 | 判词不是登记回执，技术异常也不是数学退稿 |

人员和恢复详见[项目控制](projects.md)，消息与核验时序详见[研究运行时](research.md)。

## 数学成果与下游

- **查原文。** 组内交流由 [Core 检索](../../engine/src/hana_math_engine/memory.py)在当前课题正文中排序，App 按返回编号取原文并分页。查证明时按 `factId` 与 `proofId` 定位；续页要保持身份、查询和结果版本。
- **查版本。** [证明图](../../engine/src/hana_math_engine/objective_graph.py)表示当前采用的证明。[固定成果](../../packages/hana-math/proof-artifact-service.mjs)、[论文来源](../../packages/hana-math/paper-studio/paper-source-reader.mjs)和已保存快照按固定版本读取。内容能读回与证明目前仍有效是两个判断，见[版本与精炼](proofs.md)。
- **查跨项目证据。** 从[研究视野来源](../../packages/hana-math/horizons/sources.mjs)核实来源项目、原文与有效性。不能把参考项目的 Fact 编号直接当作本地前件，也不能把进展报告中的判断当成证明。
