# 输入提示和调用示例

[文案目录](README.md) · [共用回执](receipts.md) · [当前声明的全部样本](calls.md) · [人员与授权](roster.md)

## 哪一段能发给模型

替换 `exampleForTool`、按动作注册的 `example` 和错误处理器内联调用。优先用具体字段的[输入修正](receipts.md#输入修正)。还需要看形状时，才挑一个**同角色、同工具、同动作、同版本**的例子。工具已给出的成功回执不附例子。不要回退到注册表的首个动作，例如问错了查询动作不能收到创建示例。

| 已确认的错误 | 可选英文，至多一句 | 例子从哪里取 |
|---|---|---|
| 只知道主题，却给了伪编号 | Search by mathematical terms when the identifier is unknown. | 当前图可见时取 [T22](calls.md#t22-fact_search)，只读源项目换 T13 或 T35 |
| 已知完整编号，误传项目路径 | Use the full record ID in the current scope. | [T21](calls.md#t21-fact_get) 首例，或对应笔记、子题、挂载的按号读 |
| 混用项目和挂载编号 | Select the mounted project and keep its source ID with the result. | 只取 [T13](calls.md#t13-math_reference_read) 中匹配的只读动作 |
| 混用全项目、论文和精炼字段 | Use the fields for the current workspace and operation. | 仅选各自入口已获准的读取形状，不能替用户选择要修改的对象 |
| 严格声明遗漏未用键 | Include every declared key, including those in supplied nested objects. Leave unused nullable fields null. | [完整声明样本](calls.md) 中对应的读例。未提供的可空对象本身可空 |
| 明确拒绝的写入，输入需纠正 | Provide {{requiredFields}} for {{operation}}. Keep the intended scope unchanged. | 只给必要字段名和条件，由调用者决定实值 |
| 授权、目标、结论或副作用欠证 | 只用本次的专用 C 句 | 不附示例，不从历史请求推断实值 |

有示例对象才可用以下一句作引导，结构化结果已标为样本时省略。

```text
Example input shape only. Replace sample values with the intended records from your authorized context.
```

**不自动填同意或结论。** 不给审批、停工、删除、撤销、恢复、发布、外发、重启、付费调用或独立判词生成可照抄执行的写请求。正在等待核验时只发待审回执。`confirm`、`authorized`、`confirmRevoke`、确认切代等值即使在合成用例里为真，也没有任何真实授权效力。技能内说明一个明确授权的情景，与在错误提示中自动补一个批准值是两件事。

## 调用示例

以下示例采用当前注册声明。每项独立使用。示例中的编号和成员为合成数据，实际调用必须使用本次获准的项目、成员、版本和回执。

### Main 让两人协作

Main 在已有课题上用 [team](calls.md#t60-team) 派遣两人，指定 Iris 为 Leader。两人都收到课题，只有 Rose 收到补充建议。

```json
{"action":"assign","objectiveId":"obj-1","researchers":["Iris","Rose"],"leader":"Iris","individualGuidance":{"Rose":"Try joining two fixed planar domains by a narrowing passage."}}
```

Rose 通过 [worker_objective_memory](calls.md#t60-worker_objective_memory) 分享构造。Iris 即使待机也能读到、维护课题笔记和向 Main 汇报。

```json
{"action":"write","content":"On two congruent disks joined by a thin rectangular neck, try opposite constants on the disks and a linear transition along the neck. By symmetry the mean vanishes."}
```

[提交新命题或另证](calls.md#t20-fact_submit)后按提交编号接收核验结果。待审期间可以继续提交、读取资料和交流。登记后仍在课题组内。Main 可用 [main_fact_graph](calls.md#t60-main_fact_graph) 换证，Worker 用 [worker_fact_graph](calls.md#t60-worker_fact_graph) 查询依赖。

## 怎样选择现有样本

[合成输入样本](calls.md)按 T 编号包含现行全部 `action` 和单用途入口。多个样本中只取对应那一个。它们也是后续改动 Schema 的对照材料。样本中的数学文本按 JSON 规则转义，模型实际拿到的 Markdown 正文仅用一层 TeX 反斜线。不能以去掉空键或偷偷补键后成功为证据。

- [限时研究](calls.md#t06-math_research)和[候选审稿](calls.md#t10-math_verification_report)各有独立上下文。
- [自足证明](calls.md#t20-fact_submit)不要求冗余搜索和人为前件。若实际用了本项目 Fact，应将其列入直接前件并核实适用范围。
- [按号读 Fact](calls.md#t21-fact_get) 默认返回正式陈述。未完时保持原查询，用实返 `nextCursor` 作下次 `cursor`。
- [精炼](calls.md#t33-math_proof_refinement)、[论文](calls.md#t34-math_paper)、[成果决定](calls.md#t48-decide_refinement_review)按实际签发者取样。`reviewId`、`proposalId` 与 `dr-` 开头的发现回顾各有用途。
- [视野](calls.md#t49-math_horizons)、[诊断](calls.md#t55-math_context)、[设置](calls.md#t56-math_settings)、[预览](calls.md#t57-math_dashboard_view)按各自会话、角色、版本和实际能力取样。
