# T06、T10 · 限时研究与核验报告

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

研究团队使用 [Objective](../inventory.md#普通持久研究的工具) 的课题、笔记和材料工具。

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T06](#t06-math_research) | `math_research` | 原发起会话的外部助手 | Start an authorized, time-limited investigation or inspect an existing run. A finished run can leave the problem open. |
| [T10](#t10-math_verification_report) | `math_verification_report` | 独立 Verifier | Submit your verdict and findings for this audit. |

## T06 math_research

限时分支实际任务见[限时消息](../research.md#b1-限时规划)。原会话之外不提供运行细节。`result` 取完整证明走 SessionFile，不能把目录游标用作 T21 的证明游标。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_research` | `run` | `problem` | Start a bounded run with one planning turn, up to three Worker turns and one final summary on normal completion. |
| `math_research` | `status` | `runId` | Read the current phase, terminal state and any outstanding settlement. |
| `math_research` | `result` | `runId`，可选 `factId` | Read a page of Fact previews or obtain one complete Fact as an attachment. |
| `math_research` | `stop` | `runId` | Request termination of this run and check the returned cleanup state. |
| `math_research` | `setup_status` | `runId` | Inspect role tool modes and capability grants for this run. |
| `math_research` | `set_tool_mode` | `runId`、`role`、`toolMode` | Save a role’s tool mode while research is settled. It applies to new sessions. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_research` | `action` | 字符串 | 是 | Choose the bounded run operation. |
| `math_research` | `problem` | 字符串 | 否 | For run, supply the complete problem with all hypotheses and requested cases. |
| `math_research` | `operatorProfile` | 字符串 | 否 | Project preferences explicitly supplied for this run. |
| `math_research` | `workerTask` | 字符串 | 否 | An initial suggestion for the planning turn. Main issues the actual assignment. |
| `math_research` | `timeoutSeconds` | 整数 | 否 | Total run time in seconds, from 60 to 900. Defaults to 900. |
| `math_research` | `runId` | 字符串 | 否 | The run returned at launch. Required for all operations except run. |
| `math_research` | `factId` | 字符串 | 否 | For result, request one complete Fact by its full 16-character lowercase hexadecimal ID. Leave paging fields unused. |
| `math_research` | `cursor` | 字符串 | 否 | Continue the same result index with its nextCursor. Start without a cursor. |
| `math_research` | `limit` | 整数 | 否 | Maximum previews per page, from 1 to 64. Defaults to 64. Keep the page size on continuation. |
| `math_research` | `role` | 字符串 | 否 | The saved research role whose tool mode should change. |
| `math_research` | `toolMode` | 字符串 | 否 | The mode to save. Bounded research requires full access to the role’s approved tools. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_research` | `run` 成功 | Run {{runId}} was accepted. Check status for the phase reached. |
| `math_research` | `run` · 角色未就绪 | Required role configuration is incomplete. Check the reported roles before starting a new run. |
| `math_research` | `status` 成功 | Run {{runId}} is {{state}}. Phase {{phase}}. Settlement {{settlement}}. |
| `math_research` | `status` · 身份不符 | Check this run from the session that requested it. |
| `math_research` | `result` 成功 | Result previews for observation {{asOf}} follow. {{continuation}} |
| `math_research` | `result` · 初始化未完成 | The run has no prepared result index yet. Check its status. |
| `math_research` | `stop` 成功 | Stop requested for {{runId}}. Cleanup is {{cleanupState}}. |
| `math_research` | `stop` · 已终止 | The run has already ended. Check settlement separately. |
| `math_research` | `setup_status` 成功 | Setup observations for {{runId}} are available. |
| `math_research` | `setup_status` · 授权信息不全 | Some capability states could not be read. Treat them as unknown. |
| `math_research` | `set_tool_mode` 成功 | Saved {{toolMode}} for {{role}}. An existing session keeps its current selection. |
| `math_research` | `set_tool_mode` · 写后未确认 | The saved mode is unconfirmed. Read setup_status before trying another change. |
| `math_research` | 读取时仍在结算 | The run is still settling. Check status before reading results again. |

## T10 math_verification_report

普通持久研究的首条请求见 [Objective](../objective.md)。其他候选和覆盖核验见 [V1 或 V2](../research.md#v1-候选核验)。`wrong` 是未通过的判定，分类可以缺省或为 `null`，不引入第三种判定。若报告被拒，不能在同一唯一提交机会中承诺能再写一次。无报告、断连或运行错误走业务异常。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 候选核验替换 verification_report.summary | Explain whether the proof establishes the submitted statement under its stated assumptions. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_verification_report` | `verdict` = `correct` | 两数组为空，`repair_hints` 为空字符串 | The evidence establishes the claim. Leave both issue lists empty. |
| `math_verification_report` | `verdict` = `wrong` | 至少一项问题、有修订建议 | The evidence falls short. Identify at least one specific issue. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_verification_report` | `verification_report` | 对象 | 是 | Assess the assigned question. In either issue list, incorrect identifies a false step, incomplete a missing justification and unresolved insufficient evidence. |
| `math_verification_report` | `verification_report.summary` | 字符串 | 是 | Explain how the verified conclusions together imply the full target, or identify the exact shortfall. |
| `math_verification_report` | `verification_report.critical_errors` | 对象数组 | 是 | Defects that invalidate a step or contradict the stated assumptions. |
| `math_verification_report` | `verification_report.critical_errors[].location` | 字符串 | 是 | Identify the line, equation or assertion at fault. |
| `math_verification_report` | `verification_report.critical_errors[].issue` | 字符串 | 是 | Explain what fails and how it affects the conclusion. |
| `math_verification_report` | `verification_report.critical_errors[].reason` | 字符串 | 否·可空 | Optional classification of the defect. Reserve incorrect for a demonstrated error. |
| `math_verification_report` | `verification_report.gaps` | 对象数组 | 是 | Steps, premises or source evidence needed to complete the argument. |
| `math_verification_report` | `verification_report.gaps[].location` | 字符串 | 是 | Identify the exact statement or inference that needs support. |
| `math_verification_report` | `verification_report.gaps[].issue` | 字符串 | 是 | Specify the missing argument or evidence and its consequence. |
| `math_verification_report` | `verification_report.gaps[].reason` | 字符串 | 否·可空 | Optional classification of the gap. Use unresolved when the evidence cannot settle the point. |
| `math_verification_report` | `verdict` | 字符串 | 是 | Final judgment on the claim under review. |
| `math_verification_report` | `repair_hints` | 字符串 | 是 | For wrong, explain what to correct, prove or substantiate. For correct, use an empty string. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_verification_report` | written 为真 | Report recorded. End your turn. |
| `math_verification_report` | 报告矛盾 | The verdict conflicts with the findings or repair guidance. The report was rejected. |
| `math_verification_report` | 已拒绝且唯一机会耗尽，替换一般拒绝 | The only submission attempt was rejected. Report the failure without sending another verdict. |
| `math_verification_report` | 重复 | This audit already has a submission attempt. Do not send a second report. |
| `math_verification_report` | 任务或身份不匹配 | This session cannot submit a verdict for that audit. |
| `math_verification_report` | 报告保存不明 | Report recording is unconfirmed. Do not claim submission or issue another verdict. |
