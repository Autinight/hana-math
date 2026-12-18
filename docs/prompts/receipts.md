# 共用回执与输入修正

[文案目录](README.md) · [特定错误路由](recovery.md) · [工具文案](inventory.md#工具与回执) · [示例](examples.md)

本页是各工具 C 表的共用条目。**只选当前有用的句子。** 先按当前收件人裁剪结构化字段、嵌套结果、正文、示例和自动通知，再保留获准的原文和稳定错误码。若工具专用回执已能回答同一个问题，不拼通用文案。只有部分成功且确有两种独立结果时并列两句。已确认的写入不能因为送达失败被改成未写入。

## 选择顺序

1. 先核对当前调用者、项目、角色、目标和可见字段。未获权时只返回当前范围内的拒绝理由。连对象是否存在都不能透露时不带 ID、计数、候选或修复建议。
2. 有明确工具事件，优先取该工具 C 表。相同错误码在不同操作里可能需要不同句子，见[特定错误路由](recovery.md)。若存在不确定写入，先说哪个结果需要核对，替换任何直接重试提示。
3. 没有专用文案时，使用本页一种通用句。`message`、`hint`、`nextStep`、`nextAction`、`recovery` 或宿主的自动消息中只出现一次下一步。`recovery` 只有当前身份真能做且参数确定时才给，无权的补救动作不能作为可调用建议。
4. 可读数据与回执一起计算实际序列化长度。`{{continuation}}`、`{{returnRoute}}`、`{{deliveryReceipt}}` 等替换成同一事件的对应一句，或删除。没有记录时不生成字段值。上游原始异常、堆栈、本机路径、凭证、私有身份、未获权日志或其他会话的正文不作为插值。

## 五类错误

保留真实 `code`、`category`、`retryable` 及经筛选的 `details`。分类不能代替副作用证据。尚未分类的入口如只返回 `code`，不能把推测的类别或可重试性当作实际字段。

| 条件 | 英文回执 |
|---|---|
| `invalid_input` 已定位 | Check {{field}}. {{requirement}} |
| `invalid_input` 未能安全定位 | Check the fields for the selected operation. The request did not pass input validation. |
| `recoverable_state` | The operation is blocked by {{state}}. {{availableCheck}} |
| `permission_denied` | This operation is unavailable in the current session. |
| `user_decision_required` | A decision is still needed on {{specificChange}}. {{effectOfApproval}} |
| `internal_error` | The operation could not be completed reliably. Retain error code {{code}} for diagnosis. |
| 宿主步骤失败且可公开步骤名 | The Host did not confirm {{hostOperation}}. {{knownOutcome}} |
| 启动尚未完成 | Math setup is still in progress. {{readiness}} |
| 入口关闭、启动失败或清理中 | Math is unavailable for this request. {{knownOutcome}} |

`{{requirement}}` 取相应的 B 行或下表中唯一修正语句，避免输出旧参数名或大段完整 Schema。`{{specificChange}}` 是具体选择，不能由错误处理器自动补上批准。`{{availableCheck}}` 无安全查询时省略。`{{knownOutcome}}` 只取下一节有记录的状态。因服务切换导致未获回执时，不能声称请求一定未执行。

## 写入、交接与附件

| 条件 | 英文回执 |
|---|---|
| 仅预检明确拒绝，且确认无副作用 | The request failed before the operation began. No change was made. |
| 只有受理证据 | The request was accepted. Completion is unconfirmed. |
| 服务只确认启动 | The operation started. Its outcome is still pending. |
| 相同请求仍在办理 | The original request is still in progress. Check its status before considering another action. |
| 已匹配原操作 | This is the recorded result of the original request. No second operation was performed. |
| 同键异参 | This key belongs to a different request. Check the original inputs and outcome before making any new request. |
| 结果未知，可能已写入 | The change may already have taken effect. Check the original operation and its recorded outcome before taking further action. |
| 部分写入 | Confirmed changes — {{applied}}. Still unconfirmed — {{unconfirmed}}. |
| 核对后确认未执行且仍可做 | The original request had no effect. A new request is possible if the action is still needed and authorized. |
| 请求已经终结，条件后来改善 | The earlier request remains closed. Make a fresh decision under the current conditions. |
| 写入已确认，送达不明 | The record was saved. Delivery to {{recipient}} remains unconfirmed. |
| 通知已受理但无执行凭据 | The notification was accepted. Processing by the recipient is unconfirmed. |
| 完成但清理未证实 | The result is recorded. Cleanup and settlement are still unconfirmed. |
| 收到迟到记录 | This receipt belongs to {{originalOperation}}. It does not change the outcome of a later assignment. |
| 停止被受理 | A stop was requested for {{scope}}. Final settlement remains unconfirmed. |
| 停止目标变化 | The original target is no longer current. Check the intended work before requesting a new stop. |
| T01、T02、T06 的 `result` 指定 `factId` 且已暂存附件，替换目录成功句 | The full record for Fact {{factId}} was staged as {{fileId}} for this session. |
| 同一请求只有正文读取证据 | Fact {{factId}} was read. The session attachment is unconfirmed. |
| 附件暂存有据 | {{fileName}} was staged for this session as {{fileId}}. |
| 已归档，无附件回执 | The record is archived. No session attachment was confirmed. |
| 交付只完成一部分 | Staged files — {{confirmedFiles}}. Unconfirmed files — {{unconfirmedFiles}}. |
| 校验失败 | This copy failed its integrity check. Its contents were withheld. |

没有另一个执行者或可识别的旧目标时，去掉对应插值或换用更窄的句子。不得同时说某项动作未开始且已完成。若按原键恢复只返回原失败，不能把它描述为新尝试。报告生成、审核发布、交接立项等有专属恢复约束，优先按专属表。

## 续读回执

页内的原文不加省略号，不转写公式、空白或换行。`{{continuation}}` 按**实际返回方式**选一句。只给目录预览时不说完整取得。条数上限、选定范围已结束和传输仍欠正文分别说明。以下位置名来自工具的真实回执，未提供则不用。

| 条件 | 英文回执 |
|---|---|
| 完成指定范围，且无命中 | No visible records matched this selection. |
| 未能读取 | The requested material could not be read. No search result was established. |
| 部分对象可读 | The readable records follow. The following parts remain unavailable. {{missingParts}} |
| 只有目录或预览，已给 ID 且有按号原文入口 | These are previews. Use the supplied record IDs to read the original text. |
| 无已确认的原文入口 | Only a preview is available here. The full record has not been checked. |
| 只是检索命中位置 | This excerpt begins near a match. It is not the beginning of the record. |
| 同范围另有完整条目，有 `nextCursor` | More entries are available. Keep the selection fixed and pass nextCursor as cursor. |
| 同范围另有完整条目，有 `nextOffset` | Continue the same selection at offset {{nextOffset}}. |
| 支持 offset，同一观察仍有记录且本页非空 | {{returned}} entries returned out of {{total}}. Advance the offset by {{returned}} for this selection. |
| T18 公共笔记目录 | Use next_before_id as before_id for the next older notes. |
| T13 或 T36 的笔记目录，返回 next_before_id 时 | Use next_before_id as beforeId for older notes from the same source. |
| 本条未完，支持同版续读 | This record continues. Append the next fragment in order using {{nextCursor}} as cursor with the same selection. |
| 多页最后一段 | This is the last fragment of this version. Include the preceding fragments in order. |
| 目录观察变化 | The result observation changed. Discard the earlier pages and begin a new list. |
| 单条版本变化 | The record has changed. Read it again from the beginning without joining the old and new fragments. |
| 位置与选择不匹配 | Use the position returned for this same record, selection and version. Otherwise restart the read. |
| 撤权、跨域或凭据不能安全区分 | This reading position is unavailable in the current scope. |
| 超限且无合法续读入口 | The complete text could not be delivered through this entry. {{availableAlternative}} |
| 记录本身不完整 | The source record is incomplete. The missing text has not been recovered. |
| 列表达到用户选择上限 | The requested limit was reached. Other matches may exist outside this selection. |

**不要串用以下位置。**

| 接口 | 位置与续读方式 |
|---|---|
| T01、T02、T06 的 `result` | `asOf` 是同一观察的标识。列表的 `cursor` 和取单条的 `factId` 二选一，最终附件另验。`allFactsIncluded` 只说明目录覆盖 |
| T08 | `offset` 按本批实际返回的笔记条数移动。单篇 `cursor` 只用于 `read`。检索节选给从头读的定位，不接续节选 |
| T13、T18、T19、T36 | T18 目录 `before_id`，T13、T36 目录 `beforeId`。`next_before_id` 均不作正文游标。长文凭据重验授权 |
| [T21](tools/knowledge.md#t21-fact_get) | 短文整篇不变。长文首调即有 `markdownFragment`、`hasMore: true`、`nextCursor`，同号同版顺次拼到 `nextCursor: null`。`complete` 只表示单页即整篇。`cursor: "start"` 用于显式起页或旧版整篇超限后起页，不用于接续首段 |
| [T23](tools/graph.md#t23-fact_graph_map)、[T26](tools/graph.md#t26-fact_closure) | 缺省即 `structure`，可直接查 `full`。续页保持实际模式、原筛选或根集、图版本及授权。未完的命题也要续读；换模式另查，不拼旧页 |
| [V3 退稿](research.md#v3-反馈) | 摘要、全部问题与位置、建议不依赖分类。超限明确未完，只给该 Worker 获准的同次完整反馈读回；不可用时明说，不借用笔记目录或 Fact 位置 |
| T07、T11–T13、T15、T22、T24、T25、T30、T35–T37、T49、T52 等 | 只有接入分页后才用同版续读模板。T37 已有按行范围读，若单行仍超限须有相应续读支持。图查询复核锚点、视图和授权。T27 保留统计加截断提示 |
| T33、T34 | 目录游标与原筛选范围配套。不能拿任务列表的位置续读证明 |
| T49、T52 的目录 | `offset` 与本次过滤对应。扫描不全不推算总数，不把 `nextOffset` 误作内容凭据 |
| 原生查源 | 仅按本次工具提供的字符位置和上限继续，不能用字节偏移充当字符位置 |

## 输入修正

只在拒绝原因确立时出现。先给最少的修正信息。错误指引不带仍有争议的目标、不推荐角色没有的接口、不拼接整条用户输入。兼容别名只由适配层处理，矛盾字段不静默择一。对严格声明，未使用的可空键按声明传 `null`，对普通声明使用省略。不能把显式空名单、清空绑定、零预算、空修复意见当成普通缺省。

| 条件 | 英文回执 |
|---|---|
| 非对象 | Supply one JSON object for this operation. |
| 缺少动作 | Choose one of the available actions. {{actions}} |
| 动作不可用 | This action is unavailable here. {{visibleChoices}} |
| 缺有效输入 | Supply {{requiredFields}} for {{operation}}. |
| 非法值 | Use {{allowedValues}} for {{field}}. |
| 数值越界 | Use {{range}} for {{field}}. The requested value was outside that range. |
| 普通声明夹带其他动作字段 | Omit {{fields}}. They belong to a different operation. |
| 严格声明缺键，含嵌套对象 | Include {{fields}} at {{location}}. Use null only for unused fields that allow it. |
| 严格声明夹带其他动作实值 | Keep {{fields}} null for this operation. |
| 未声明字段 | Remove the unsupported fields. {{safeFieldNames}} |
| 同义字段冲突 | The values for {{fields}} conflict. Give the intended value once under {{canonicalField}}. |
| 组合有矛盾 | Choose exactly one of {{alternatives}}. No target was inferred. |
| 身份、路径或凭据伪造 | The current session supplies identity and authority. Remove caller-supplied overrides. |
| 编号格式错误 | Supply the full {{recordKind}} ID from the corresponding record. |
| 显示短号或匹配不唯一 | Use the full ID of the intended record from the visible results. |
| 重复编号 | List each selected ID only once. |
| 选择跨版本 | The supplied values belong to different versions. Check the current record and its revision together. |
| 幂等键格式与下述规则一致时 | Use 1–128 characters beginning with a letter or digit. Only letters, digits and . _ : @ / - are allowed. |
| 无法选择唯一来源 | Identify the intended source explicitly. No other scope was searched. |

重复大段 Schema 不会补齐缺失的数学条件。必要时仅发送[调用示例](examples.md)中的一个合适片段或实例。确认位、私有数据、真实凭证、未核实的 ID、操作结果、判词和审批永远不由输入修正器替填。

## 授权的原生查源

这些是有需要时的 App 交接句，不能修改宿主工具的真实接口。[T15](tools/planning.md#t15-search_arxiv_theorems) 按数学内容检索 arXiv，返回匹配的陈述和可用编号；核对引文仍需查原文。`math_material_read`、原生 `web_search`、`web_fetch` 及 Matlas 分开核对。只给确有相应能力的角色使用，特别排除覆盖 Verifier、论文盲读和离线作者。R3 已给同一个结论时不再拼同义句。

| 条件 | 英文 |
|---|---|
| 首次需要定位外部来源，确有搜索与原文读取 | Use web_search to locate a source and web_fetch to read the relevant passage. Read authorized local material with read. |
| 仅有搜索片段 | These matches locate possible sources. The cited theorem and its hypotheses have yet to be checked. |
| 实际是报错页或抽取失败 | The returned text does not contain the requested source passage. Its contents remain unverified. |
| 提取不全且确有字符分页 | Continue this document at the returned character position. Check the theorem statement and standing assumptions together. |
| PDF 超时且有允许的同源网页 | The PDF did not finish loading. The source’s HTML version may provide the needed passage. An abstract establishes only what it states. |
| 无权或无可用渠道 | The source could not be checked through the available channels. Report this limit and leave the citation unverified. |
| 已定位但版本不一致 | The passage belongs to a different edition or version. Check the wording and assumptions in the version actually cited. |
