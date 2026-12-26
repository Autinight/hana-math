# 持久项目 Main 的消息

[文案目录](README.md) · [消息投递](../architecture/research.md#消息去哪了) · [动作](objective.md#tool-team) · [研究员收件](research.md)

普通持久项目的开工、团队成员行、策略、研究事件与恢复按 [Objective](objective.md#event-mainstart) 装配。本页补充名单、策略、恢复和派生项目的消息。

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
