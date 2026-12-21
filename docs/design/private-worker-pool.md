# 人员与委派

[目标工具及消息](objective-tools.md#课题与人员) · [身份与投递](context-delivery.md) · [基线项目实现](../architecture/projects.md) · [验收场景](worker-validation.md#派工和停止)

## 三个独立判断

| 问题 | 谁决定 | 读取依据 |
|---|---|---|
| 本项目可以使用谁、多少点？ | 用户的受信设置入口，或经核实的 Director | [私有池](../../packages/hana-math/private-pool.mjs)、[项目名单](../../packages/hana-math/project/roster.mjs) |
| 谁在研究哪个课题、谁兼任 Leader？ | 当前 Main | 当前成员关系、职务与生效中的委派 |
| 下一次自然回复结束后是否继续探索？ | 该 Worker | 本次委派的自主研究开关 |

新建档案、授权项目和开始工作是三次独立操作。显示名用于界面，罗马名用于调度，实际身份沿用私有池中稳定的档案标识。已登记的作者归属不因姓名复用而改变。

## 实施时从哪里改

- [私有实例](../../packages/hana-math/researcher-host.mjs)按人和配置复用。沿用同人不同项目分工作区、同配置复用实例、新配置仅影响后续启动。个人头像和风格随档案。职务、研究状态与授权属于当前工作，不能写到跨项目复用的人格里。
- [私池派工](../../packages/hana-math/project/private-dispatch.mjs)和[项目服务](../../packages/hana-math/project-service.mjs)负责权限、预占与实际启动。`assign` 先验证整批成员、余额和建议的收件人；实际启动失败时逐人报告已启动、未启动或结果待核实。不得重派已成功者。
- `transfer` 先确认目标课题与权限，再结清旧委派并以新会话加入。新题启动失败时如实返回两边的结果。迟到的指导、核验和停止请求按原委派归属处理。按旧题退出后再次加入同一题，也视作新委派。
- [成员工具绑定](../../packages/hana-math/research-bindings.mjs)按当前职务核对读写权。换任时连同笔记编辑权与报告权一起交接。失去职务的旧请求不能落笔；原成员在组内保留阅读和研究权。Leader 空缺时由 Main 决定何时补任。

## 并发点数

接受一份委派，预占对应 Cost 一次。核验、自然结束发言、待机、响应广播、切换职务、成功登记均维持占用。撤回、调动、整组停止或异常终止后，等会话、工具写入、候选、Core 与宿主任务结清，再释放一次。`team.status` 和看板按同一记录显示，其他项目只贡献占用与不可用状态。

例：Capacity 为 4，Iris 和 Rose 各占 1，Iris 待机后仍只剩 2。待机中将 Leader 交给 Rose，余额仍为 2。撤回 Iris 并确认结清才恢复为 3。详见[四点测试](worker-validation.md#派工和停止)。
