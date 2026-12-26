# Fact 的提交和读取

[工具目录](../catalog.md) · [统一声明](../objective.md) · [提交与核验](../../architecture/research.md#从候选到可引用的-fact)

## T20 fact_submit

[提交字段](../objective.md#tool-fact_submit)区分新命题和已有 Fact 的新证明。普通项目的回执取自 [Objective 事件](../objective.md#事件与回执)。

| 场景 | 收件人 | 英文回执 |
|---|---|---|
| 分支送审 | Worker | Submitted for independent review. No new Fact has been registered yet. End this turn and await the review result. |
| 限时送审 | Worker | Submitted for review, not yet registered. End this turn. If another Worker turn remains, it will receive the available feedback. |

## T21 fact_get

[按编号读取](../objective.md#tool-fact_get)。Main 与 Worker 使用 `fact_get`；Verifier 不再共用 `fact_get`，改用专用的 [`verifier_fact_get`](../objective.md#tool-verifier_fact_get) 仅按 `factId`（及可选 `cursor`）查本项目任意已验 Fact 的正式陈述，`predecessors` 列出本次需要核查的直接前件。

## T22 fact_search

[按关键词检索](../objective.md#tool-fact_search)。用 `factId` 读取命中结果。
