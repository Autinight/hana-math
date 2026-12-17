# 输入提示和调用示例

[文案目录](README.md) · [共用回执](receipts.md) · [当前声明的全部样本](calls.md) · [新模式](roster.md)

## 哪一段能发给模型

替换 `exampleForTool`、按动作注册的 `example` 和错误处理器内联调用。优先用具体字段的[输入修正](receipts.md#输入修正)。还需要看形状时，才挑一个**同角色、同工具、同动作、同版本**的例子。工具已给出的成功回执不附例子。不要回退到注册表的首个动作，例如问错了查询动作不能收到创建示例。

| 已确认的错误 | 可选英文，至多一句 | 例子从哪里取 |
|---|---|---|
| 只知道主题，却给了伪编号 | Search by mathematical terms when the identifier is unknown. | 当前图可见时取 [T22](calls.md#t22-fact_search)，只读源项目换 T13 或 T35 |
| 已知完整编号，误传项目路径 | Use the full record ID in the current scope. | [T21](calls.md#t21-fact_get) 首例，或对应笔记、子题、挂载的按号读 |
| 旧版 T21 整篇超限、无正文且可分页 | Start a paged read of this same Fact. | 取 [T21](calls.md#t21-fact_get) 第二例。新版首调已有正文时只按专用 C 表续读，不提示重取第一页 |
| 试图把目录位置当正文位置 | A list position selects entries. A reading position continues one record. | [T08](tools/study.md#t08-math_local_memory) 或 [T18](tools/knowledge.md#t18-gm_recent) 的实返位置 |
| 混用项目和挂载编号 | Select the mounted project and keep its source ID with the result. | 只取 [T13](calls.md#t13-math_reference_read) 中匹配的只读动作 |
| 不会同时给两组末端 | Give each set of conclusions as a separate list of full Fact IDs. | [T27](calls.md#t27-fact_diff)，不向无图差权限的角色提示 |
| 混用全项目、论文和精炼字段 | Use the fields for the current workspace and operation. | 仅选各自入口已获准的读取形状，不能替用户选择要修改的对象 |
| 严格声明遗漏未用键 | Include every declared key, including those in supplied nested objects. Leave unused nullable fields null. | [完整声明样本](calls.md) 中对应的读例。未提供的可空对象本身可空 |
| 明确拒绝的写入，输入需纠正 | Provide {{requiredFields}} for {{operation}}. Keep the intended scope unchanged. | 只给必要字段名和条件，由调用者决定实值 |
| 授权、目标、结论或副作用欠证 | 只用本次的专用 C 句 | 不附示例，不从历史请求推断实值 |

有示例对象才可用以下一句作引导，结构化结果已标为样本时省略。

```text
Example input shape only. Replace sample values with the intended records from your authorized context.
```

**不自动填同意或结论。** 不给审批、停工、删除、撤销、恢复、发布、外发、重启、付费调用或独立判词生成可照抄执行的写请求。正在等待核验时只发待审回执。`confirm`、`authorized`、`confirmRevoke`、确认切代等值即使在合成用例里为真，也没有任何真实授权效力。技能内说明一个明确授权的情景，与在错误提示中自动补一个批准值是两件事。

## 目标接口示意

以下示例采用当前注册声明。每项独立使用。示例中的编号和派工凭据为合成数据，实际调用必须使用本次获准的项目、成员、版本和回执。

### Main 的一次派工和两种在途消息

新 Main 调用 `math_team_main`。按 `status` 给出的当前 `decision` 分别展示新委托、只送建议、明确改派。没有固定调用顺序。未确认换题时只继续认原委托。第一例故意给出全部条件，第三例换成一个完整的不同问题。停止语法见 [T02](calls.md#t02-math_team_main)，此处不提供自动补全停止范围的模板。

```json
{
  "action": "spawn",
  "researcher": "Iris",
  "decision": "d11111111111111111111",
  "task": "For every integer $n\\geq 1$, prove that $\\sum_{k=1}^n(2k-1)=n^2$. Give an argument that also covers $n=1$."
}
```

```json
{
  "action": "steer",
  "researcher": "Iris",
  "decision": "d22222222222222222222",
  "guidance": "Try comparing $k^2$ with $(k-1)^2$ before summing."
}
```

```json
{
  "action": "steer",
  "researcher": "Iris",
  "decision": "d33333333333333333333",
  "reassign": true,
  "task": "For an integer $n\\geq 1$, prove that $\\sum_{k=1}^n k^3=(n(n+1)/2)^2$. State and justify any identity you use."
}
```

### 图与笔记的取值

以下四个独立工具的输入分别给 T23、T24、T26 和 T30。新版 T23、T26 省略 `mode` 均与第一行的显式 `structure` 同义；两者都可以像第三行一样直接请求 `full`，不要求先查结构。归档只读绝不代替恢复。

```jsonl
{"mode":"structure","include_solved_subgoals":false}
{"anchorId":"7c5a91de8420b613","view":"dependencies","depth":3}
{"fact_ids":["7c5a91de8420b613","d0fb9ec26403982b"],"mode":"full"}
{"fact_id":"7c5a91de8420b613"}
```

同一份私人笔记，先收到长命中节选，改用第一行从头读，只在回执有下文时取第二行继续。第三行换了用途，表示上一批从 0 开始请求 10 条而实际得到 6 条，转向更早的笔记。第四行只给 T19，公私凭据不互换。

```jsonl
{"action":"read","cursor":"{{privateStartCursor}}"}
{"action":"read","cursor":"{{privateNextCursor}}"}
{"action":"read","offset":6,"limit":10}
{"id":"2a761bc8de072930","cursor":"{{sharedNextCursor}}"}
```

## 怎样选择现有样本

[合成输入样本](calls.md)按 T 编号包含现行全部 `action` 和单用途入口。多个样本中只取对应那一个。它们也是后续改动 Schema 的对照材料。样本中的数学文本按 JSON 规则转义，模型实际拿到的 Markdown 正文仅用一层 TeX 反斜线。不能以去掉空键或偷偷补键后成功为证据。

- [旧项目派题](calls.md#t05-math_assign)、[限时规划](calls.md#t05-math_timed_assign)、[三种交卷](calls.md#t09-math_worker_handoff)、[候选审稿](calls.md#t10-math_verification_report)各有独立上下文。
- [自足证明](calls.md#t20-fact_submit)不要求冗余搜索和人为前件。若实际用了本项目 Fact，应将其列入直接前件并核实适用范围。
- [按号读 Fact](calls.md#t21-fact_get) 的两例是独立请求。新版第一例短文整篇、长文首段直返；第二例仍可显式起页。未完时保持 `fact_id`，用实返 `nextCursor` 作下次 `cursor`，不能拼入重复的首段。
- [精炼](calls.md#t33-math_proof_refinement)、[论文](calls.md#t34-math_paper)、[成果决定](calls.md#t48-decide_refinement_review)按实际签发者取样。`reviewId`、`proposalId` 与 `dr-` 开头的发现回顾各有用途。
- [视野](calls.md#t49-math_horizons)、[诊断](calls.md#t55-math_context)、[设置](calls.md#t56-math_settings)、[预览](calls.md#t57-math_dashboard_view)按各自会话、角色、版本和实际能力取样。
