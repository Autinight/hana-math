# T06–T10 · 限时研究、私人上下文与交卷

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T06](#t06-math_research) | `math_research` | 原发起会话的外部助手 | Start an authorized, time-limited investigation or inspect an existing run. A finished run can leave the problem open. |
| [T07](#t07-math_worker_context) | `math_worker_context` | Worker，分支按范围裁剪 | Recover the assignment, read a review, check current guidance or look up a symbol in the available glossaries. |
| [T08](#t08-math_local_memory) | `math_local_memory` | 当前 Worker | Keep private working notes or find an earlier argument. In a persistent project your notes stay with you across runs. |
| [T09](#t09-math_worker_handoff) | `math_worker_handoff` | 当前 Worker | Record completion, an obstacle or the need to split a task. A reply alone does not record a handoff. Do not use during review. |
| [T10](#t10-math_verification_report) | `math_verification_report` | 独立 Verifier | Record a single independent verdict for the assigned audit. The report is bound to the current review. |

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
| `math_research` | 交卷登记后正常进入总结 | Handoff recorded. No further Worker turn is scheduled. Main will summarize this run. |
| `math_research` | 无交卷且已经结束 | The run ended without a handoff. Check the final state and the results actually recorded. |
| `math_research` | 读取时仍在结算 | The run is still settling. Check status before reading results again. |

## T07 math_worker_context

`assignment` 是改派、压缩或恢复时的直读入口。限时和旧版可在委托未直送时使用。分支只用本次精炼委托。替换 A、B1 的 `assignment` 和 B2 的 `section`，不装普通 `guidance` 的 B1、C 与示例。旧入口若实际返回主线指导，仅标来源，不作为本次改派或授权；[主线指导的继承策略](../../design/research-tools.md#精炼暂缓的范围)仍待定，不靠文案变更 Core 权限。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 精炼分支替换 section | Select this assignment, a review or a glossary entry. |
| 精炼分支替换 assignment | Read this run’s branch assignment and its task constraints. |
| 仅旧分支实际取得主线指导，替换普通回执 | Original-project guidance. This does not change your refinement assignment. {{entry}} |
| 精炼分支显示的 Description | Recover this run’s refinement assignment, read a review or look up a symbol in the available glossaries. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_worker_context` | `section` = `assignment` | `section` | Read the complete assignment and any bound subgoal for the work you are answering. |
| `math_worker_context` | `section` = `guidance` | `section` | Read Main’s latest guidance, including supporting text. |
| `math_worker_context` | `section` = `review` | `section`、`submissionId` | Read a complete report only for a rejected or not-recorded submission on this assignment with verdict wrong. Wait for feedback on pending submissions. Use the registered Fact after acceptance. |
| `math_worker_context` | `section` = `glossary` | `section`、`symbol` | Compare the project and global definitions of the same symbol. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_worker_context` | `section` | 字符串 | 是 | Select the assignment, review, guidance or glossary entry needed now. |
| `math_worker_context` | `symbol` | 字符串 | 否·可空 | For glossary only, give the exact symbol as indexed, including its case. |
| `math_worker_context` | ＋`submissionId` | 字符串 | 否 | For review, use the ID from feedback on the current assignment. A complete report with verdict wrong is required. |
| `math_worker_context` | ＋`cursor` | 字符串 | 否 | Continue the same section with the position returned for this version. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_worker_context` | `assignment` · 完整 | Assignment {{assignmentLabel}} follows. {{task}} |
| `math_worker_context` | `assignment` · 同版未完 | Assignment {{assignmentLabel}} continues. {{continuation}} |
| `math_worker_context` | `assignment` · 未能确认题版 | The assignment could not be verified. Do not infer it from an older task. |
| `math_worker_context` | `guidance` | Current guidance from Main follows. {{entry}} |
| `math_worker_context` | `guidance` · 确无指导 | No guidance is recorded for this project. |
| `math_worker_context` | `review` · 未完 | The review continues. {{continuation}} |
| `math_worker_context` | `review` · 不可核实 | The full review and repair guidance are unavailable in this session. |
| `math_worker_context` | `glossary` | Definitions for {{symbol}} are listed by source. |
| `math_worker_context` | `glossary` · 两处均空 | Neither glossary contains an entry for {{symbol}}. |
| `math_worker_context` | 定义不同 | The two definitions differ. Check which convention applies in this argument. |
| `math_worker_context` | 题版已变 | The assignment changed. Read the current assignment from the beginning. |

## T08 math_local_memory

[私人笔记续读](../../design/research-tools.md#续读自己的私人笔记)区分跨篇位置和单篇凭据。`limit` 从 1 起，`offset` 从 0 起。原来保存的退稿反馈只在本人的私记范围内读取，不把它当作正式核验报告。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 限时研究的 Description | Keep or consult your private notes for this bounded run. |
| 分支 Worker 的 Description | Save or consult private working notes within this refinement assignment. |

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_local_memory` | `read` | 无，可选 `limit`、`offset` 或 `cursor` | Browse recent notes, newest first, or follow a reading position inside one note. |
| `math_local_memory` | `append` | `text` | Add a private note for later work. |
| `math_local_memory` | `search` | `query` | Find private notes containing the requested text. Long matches include an excerpt and a way to read from the beginning. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_local_memory` | `action` | 字符串 | 是 | Choose whether to browse, add a note or search. |
| `math_local_memory` | `text` | 字符串 | 否·可空 | The complete note to save with append. |
| `math_local_memory` | `query` | 字符串 | 否·可空 | Words or notation to find with search. |
| `math_local_memory` | `limit` | 整数 | 否·可空 | Number of notes requested. For read use 1–100, default 20. For search use 1–50, default 10. |
| `math_local_memory` | `offset` | 整数 | 否·可空 | For read, skip this many notes, starting at zero. Advance by the number actually returned. |
| `math_local_memory` | ＋`cursor` | 字符串 | 否 | For read, use a search hit’s start position or a page’s continuation within that note. Leave offset unused. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_local_memory` | `read` 成功 | Returned {{count}} private notes. {{continuation}} |
| `math_local_memory` | `read` · 定位失效 | That reading position is no longer valid. Locate the note again. |
| `math_local_memory` | `append` 成功 | Private note saved. |
| `math_local_memory` | `append` · 无正文 | Supply the text of the note to append. |
| `math_local_memory` | `search` 成功 | Found {{count}} matching notes. |
| `math_local_memory` | `search` · 无命中 | No private notes matched this search. |
| `math_local_memory` | 同篇未完 | This note continues. Use read with cursor {{nextCursor}} to resume inside it. |
| `math_local_memory` | 尚有更早笔记 | Older notes are available from offset {{nextOffset}}. |
| `math_local_memory` | 长命中 | Match excerpt only. To read the note from its beginning, use read with cursor {{startCursor}}. |
| `math_local_memory` | 已读至文末 | End of this note. |
| `math_local_memory` | 凭据不符或撤权 | This note is unavailable in the current scope. |
| `math_local_memory` | 读取成功无记录 | There are no private notes at this position. |

## T09 math_worker_handoff

私池（含精炼）首条 Fact 经独立核验并确认登记后自动收工，无需交卷。遇阻或需拆分仍可交还；保留有据的 `completed` 交卷。限时和旧项目照旧。交卷登记不等于通知、终止、结清或全题完成。缺依据、撤销与域外拒绝各依实查；分支只见附卷编号不能据此断言依赖闭包合规。三行 `status` 分支说明可并入字段，不把成功回执提前拼进去。普通交卷收件见 [H1](../main.md#h1-交卷与-h2-退出)。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_worker_handoff` | `status` = `completed` | `status`、`summary`、`fact_ids` | Identify how the cited results establish the entire assignment. |
| `math_worker_handoff` | `status` = `blocked` | `status`、`summary` | Explain the obstruction and what remains possible. |
| `math_worker_handoff` | `status` = `needs_split` | `status`、`summary` | Explain why the task needs dividing and identify the separate questions. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_worker_handoff` | `status` | 字符串 | 是 | Choose the outcome for the assignment you actually worked on. |
| `math_worker_handoff` | `summary` | 字符串 | 是 | Give the mathematical result and its scope, or describe what prevented completion. Preserve the conditions that matter to the next researcher. |
| `math_worker_handoff` | `fact_ids` | 字符串数组 | 否·可空 | Distinct full IDs of verified, usable Facts supporting this handoff. Supply at least one for completed. Optional for the other outcomes. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_worker_handoff` | 普通或兼容持久项目已登记 | Handoff recorded for Main. End this turn now. |
| `math_worker_handoff` | 限时研究交卷已登记，跳过余轮并转入总结 | Handoff recorded for the final summary. End this turn now. No further Worker turn is planned. |
| `math_worker_handoff` | 精炼已登记 | Handoff recorded for the branch coordinator. End this turn now. |
| `math_worker_handoff` | 缺依据 | Completion requires a verified Fact ID. Cite the result that covers the assignment. |
| `math_worker_handoff` | 编号无效、域外或撤销 | The supplied evidence could not be confirmed for this assignment. Check the full IDs and their current validity. |
| `math_worker_handoff` | 待审 | A candidate is still under review. End this turn now without further tool calls. |
| `math_worker_handoff` | 作答版过期 | This handoff belongs to an earlier assignment. Check the current assignment before reporting on it. |
| `math_worker_handoff` | 保存明确失败 | The handoff was not saved. Your assignment has not been closed by this request. |
| `math_worker_handoff` | 登记不明 | Handoff recording is unconfirmed. Do not hand in the work again until the original outcome is known. |

## T10 math_verification_report

只发送 [V1 或 V2](../research.md#v1-候选核验)。`wrong` 是未通过的判定，分类可以缺省或为 `null`，不引入第三种判定。若报告被拒，不能在同一唯一提交机会中承诺能再写一次。无报告、断连或运行错误走业务异常。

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
| `math_verification_report` | `verification_report.summary` | 字符串 | 是 | Explain the implication from the verified conclusion to the target or identify the exact shortfall. |
| `math_verification_report` | `verification_report.critical_errors` | 对象数组 | 是 | Defects that invalidate a step or contradict the stated assumptions. |
| `math_verification_report` | `verification_report.critical_errors[].location` | 字符串 | 是 | Identify the line, equation or assertion at fault. |
| `math_verification_report` | `verification_report.critical_errors[].issue` | 字符串 | 是 | Explain what fails and how it affects the conclusion. |
| `math_verification_report` | `verification_report.critical_errors[].reason` | 字符串 | 否·可空 | Optional classification of the defect. Reserve incorrect for a demonstrated error. |
| `math_verification_report` | `verification_report.gaps` | 对象数组 | 是 | Steps, premises or source evidence needed to complete the argument. |
| `math_verification_report` | `verification_report.gaps[].location` | 字符串 | 是 | Identify the exact statement or inference that needs support. |
| `math_verification_report` | `verification_report.gaps[].issue` | 字符串 | 是 | Specify the missing argument or evidence and its consequence. |
| `math_verification_report` | `verification_report.gaps[].reason` | 字符串 | 否·可空 | Optional classification of the gap. Use unresolved when the evidence cannot settle the point. |
| `math_verification_report` | `verdict` | 字符串 | 是 | Decide the assigned question from the supplied evidence. A failure of the review system is outside this verdict. |
| `math_verification_report` | `repair_hints` | 字符串 | 是 | For wrong, explain what to correct, prove or substantiate. For correct, use an empty string. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_verification_report` | written 为真 | Report recorded. Reply only “Report submitted.” |
| `math_verification_report` | 报告矛盾 | The verdict conflicts with the findings or repair guidance. The report was rejected. |
| `math_verification_report` | 已拒绝且唯一机会耗尽，替换一般拒绝 | The only submission attempt was rejected. Report the failure without sending another verdict. |
| `math_verification_report` | 重复 | This audit already has a submission attempt. Do not send a second report. |
| `math_verification_report` | 任务或身份不匹配 | This session cannot submit a verdict for that audit. |
| `math_verification_report` | 报告保存不明 | Report recording is unconfirmed. Do not claim submission or issue another verdict. |
