# 持久项目 Main 的消息

[文案目录](README.md) · [授权与投递依据](../design/context-delivery.md) · [动作](objective.md#tool-team) · [研究员收件](research.md)

普通持久项目的开工、团队成员行、策略、研究事件与恢复按 [Objective](objective.md#event-mainstart) 装配。本页只补充授权名单变化、派生项目和外部来信。

## M2 团队和额度

按[团队简介](roles.md#团队简介)和[项目授权](roster.md)生成 [rosterEntry](objective.md#event-rosterentry)。可用余额已扣除当前项目和精炼尚未结清的占用。授权缺失或身份无法确认时走[项目回执](tools/project.md)，不发送空名单。

| 条件 | 替换或增量正文 |
|---|---|
| 明确空名单，替换表头与逐人行 | No researchers are authorized for this project. |
| 名单变化，按差量添加或更新 | Roster update. {{romanName}} — {{brief}} — Cost {{cost}} — {{availability}} |
| 名单已变，发当前完整授权表 | The authorized roster has changed. Use the current list below. |
| 单独更改总额度，附当时余额 | The point limit changed. Available capacity {{remaining}} / {{capacity}}. |

## M4 策略与恢复

| 条件 | 英文正文 |
|---|---|
| 改变策略 | The research mode changed. Reassess the routes before making new assignments. Existing assignments remain in force. |
| 从暂停恢复 | Scheduling has resumed. Check what changed during the pause. |
| 历史恢复，需要核对旧运行 | Research has resumed after an interruption. Check outstanding work and settlement before starting new work. |

## S2 派生项目

| 来源 | 开工时追加 |
|---|---|
| 换代项目启动，基座已确认 | This workspace continues the original question with the read-only proof closure from {{sourceProjectId}}, artifact {{artifactId}}. Check which results still apply. |
| 新题派生，基座已确认 | This is a new question. The mounted proof closure from {{sourceProjectId}}, artifact {{artifactId}}, is available as read-only evidence. Compare its hypotheses with the new problem. |

## D1 研究视野来信

按真实署名选择 `Director` 或 `Operator`。`modeLine` 二选一。正文原样附上，不将发信人写成用户本人，也不把讨论变成指令。只回复原请求。外部发信和查信走 `math_horizons_contact`，Main 从启动起就有 [math_horizons_dialogue](tools/horizons.md#t53-math_horizons_dialogue) 的 `reply`。正文由[对话服务](../../packages/hana-math/horizons/dialogue.mjs)组装。

```text
{{senderRole}} · {{requestId}}
{{modeLine}}
Choose the tool for replying to a research request addressed to you. Set action=reply, requestId to the ID above, and body to your answer. A normal chat reply will not reach the sender.
{{body}}
```

| 分支 | `modeLine` |
|---|---|
| 讨论 | Discussion: Answer without changing the research plan. |
| 指令 | Instruction: Act within the project's authority and report what you did or could not do. |
