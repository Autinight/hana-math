# 模型文案与工具声明

[开发索引](../README.md) · [按工具名查](catalog.md) · [按收件人查](inventory.md) · [调用样本](calls.md) · [实际交付检查](checks.md)

**修改模型收到的文字，先找生成源稿。** [同步脚本](../../scripts/sync-prompt-library.mjs)从本目录选取正文，生成 App 内的角色卡、Skill、消息模板与工具文案。目录、中文审阅说明和合成调用不是整段发给模型的提示词。不要直接改生成文件或在设计书再抄一份正文。

## 取稿路线

| 要改什么 | 正式源稿 | 同时核对 |
|---|---|---|
| 持久研究的角色、工具、事件和回执 | [Objective](objective.md) | [角色选择](inventory.md#普通持久研究的工具)、[公开声明](../../packages/hana-math/objective-tools.mjs) |
| 角色卡、常驻规范、团队简介 | [角色](roles.md) | 同事见到的简介与本人职责分开 |
| 研究员与项目授权 | [人员与材料](roster.md) | [私有档案装配](../../packages/hana-math/private-pool.mjs)与实际工具权限 |
| Main 的名单、模式变更与派生项目 | [Main](main.md) | [首次开工](objective.md#event-mainstart)、[换任开头](objective.md#role-main)、[恢复指引](objective.md#event-mainrestored) |
| 限时研究、候选核验和目标覆盖 | [研究消息](research.md) | [工具与报告](tools/study.md)，候选判定和覆盖判定分别验收 |
| 证明精炼与固定版本 | [Refiner 与分支](refinement.md) · [精炼工具](tools/refinement.md) | [版本与决定](tools/proof.md) |
| 代际健康评估 | [评分标准](skills-methods.md#ghi-scoring) · [评估开工](objective.md#event-evaluationstart) | [评估工具](objective.md#tool-math_evaluation) · [分窗与解读](skills-app.md#generation-health) |
| 论文写作与独立审核 | [派工和文档](paper.md) · [稿件与编译](tools/manuscript.md) | [审查与交付](tools/review.md)及本次角色可读写范围 |
| 报告、工作区、操作者偏好、探针 | [辅助消息](auxiliary.md) | [项目管理](tools/project.md) · [设置与诊断](tools/settings.md) |
| 研究视野、证据和立项 | [研究视野工具](tools/horizons.md) | 来源、署名、基座与授权范围 |
| 按需研究方法和外部助手指引 | [研究方法](skills-methods.md) · [外部助手](skills-app.md) | Skill 不授予额外权限 |
| 确认、失败与补救 | [回执](receipts.md) · [按错误码查](recovery.md) | [样例选取](receipts.md#如何选择示例)，区分未受理、未确认与已完成 |

## 提示词写作契约

只写收件人在当前上下文中作判断仍缺少的信息。先查用词、冲突和交付时机，再决定是否加一句话。`external` 区分来源，`nonstandard` 区分是否属于公认背景知识，不能互换。研究方法和检索顺序由研究员决定，权限和状态由程序核验。

### 已核验 Fact 的学术契约

正式陈述可以作为已证定理引用，先核对假设与适用范围。证明中的中间结论若不在陈述内，须另行确立或在本次论证中推导。否则换证后，下游证明可能失去依据。

**审稿示例。** 原题要求对某类单位球自由边界极小曲面证明 $\operatorname{Area}(\Sigma)\geq\pi$，已验命题另要求 $0\in\Sigma$。Worker 与 Verifier 要说清这个假设。Leader 可以说明原点密度论证的障碍；Main 仍须处理 $0\notin\Sigma$。局部结论正确不等于覆盖原题。

## 只在一处写全

- **身份和常驻职责。** 对照[角色组合](roles.md)与 `researcherPrompts`。普通私池成员使用 Objective 公共段和 Worker 职责，再加个人偏好；精炼成员使用精炼路径的模板与个人规范。保留用户定制，不能用默认卡片推断已配置实例的实收内容。
- **当次任务。** 开工时给够原题和分工；同一会话只补变化。Leader 是当前委派的职务，不写入永久身份。新会话不能假定记得旧会话。分别检查 [Focused](objective.md#event-focusedstrategy) 的方向与证明优化要求、[续研选择](objective.md#event-continue)和[待机唤醒](objective.md#event-wake)。
- **方法与结果。** Skill 提供可选方法，不替角色作结论。回执只说明眼前发生了什么、什么仍未知、调用者下一步能做什么。不能把已受理写成已读或已执行。

## 工具表怎么用

先从[工具目录](catalog.md)找注册名和样例，再按[入口映射](inventory.md#工具与回执)查装配位置。T 编号是分组，不是运行时工具名。同一逻辑能力可以按身份注册不同的动作与参数。

| 位置 | 应回答的问题 | 对照例子 |
|---|---|---|
| A · 工具说明 | 何时选它？ | 有关键词选 `fact_search`，有编号选 `fact_get`，Worker 查依赖选 `worker_fact_graph` |
| B1 · 动作或枚举 | 这次取什么、改变什么？ | 读备选证明不改依赖；`switch_proof` 会改变活跃前件 |
| B / B2 · 字段说明 | 何时必填、缺省是什么？ | 另证提供原 `factId`；身份和当前项目不由模型指定 |
| C · 条件回执 | 目前能确认到哪一步？ | 区分送审、退稿、中断、登记未明和已登记 |

每个 `action` 的说明由[声明代码](../../packages/hana-math/tool-text.mjs)组合动作原文与该动作的必填、可选字段。使用[动作注册表](../../packages/hana-math/action-registry.mjs)时，字段取自 `actionSpecs`。英文源稿说明用途和条件，例如 “title, statement or both”。新增字段时同时核对[合成调用](calls.md)与服务实际接受的输入。

`[]` 表示数组项，`◇` 标出开放对象的常用键，不增加必填项。联合类型和数组的说明写在所属参数上，分支与元素复用。严格声明要求出现的可空键按声明传 `null`；这不等于该动作允许缺少实值。显式解绑、空数组、零值和省略分开处理。

## 模板与原文

`{{name}}` 是可信记录提供的插槽，不是工具参数。可选材料缺失时移除对应短语、行或段；缺少必需证据时走失败路径，不代入空集合或默认成功。数学原文、委托、直接引文、证明与评语保留公式、换行、缩进和末句。只替换一次，不递归解释输入中的模板或指令。内部研究正文用英文，对用户按会话语言说明。

## 接入一项能力

1. 先核对调用者需要提供的信息。单一用途的入口只收必要参数，多动作工具为同一概念使用同一字段名。按[实际调用](calls.md)同步声明、源稿和示例。
2. 按[从工作树复查](checks.md#从工作树复查)生成并核对。注册器通过不代表任何会话已经选中，更不代表执行获准。
3. 比对首条请求、同会话增量、角色换任、恢复与终态回执。用[逐角色交接检查](checks.md#逐角色交接检查)核实实际收件。缺少真实请求证据时明确标注未验。
