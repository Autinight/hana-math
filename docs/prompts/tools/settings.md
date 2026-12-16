# T55–T57 · 环境诊断、角色设置与预览

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T55](#t55-math_context) | `math_context` | 外部助手、Director，启动探针另需用户授权 | Inspect diagnostic material, saved research roles, the packaged Core or tool metrics. Only an authorized probe calls a model. These checks start no mathematical research. |
| [T56](#t56-math_settings) | `math_settings` | 外部助手、Director，管理设置，非研究会话 | Inspect or change Math role settings, Director binding and TeX configuration. Export a Horizons backup or restore a trusted archive into an empty destination. |
| [T57](#t57-math_dashboard_view) | `math_dashboard_view` | 取得当前可见 Preview 与项目读取授权的调用者，按宿主能力注册 | Bind or release one visible Hana Math .hanamathboard Preview for a single project. A binding lasts at most 15 minutes and grants no access to other views. |

## T55 math_context

普通声明，按动作省略无关字段。只用合成问题、偏好和委托。`inspect`、`probe` 前按本次诊断的 `prepare` 来源和回执核实专用上下文，编号格式、同名项目或材料完整性都不能证明来源。`probe` 还要核实用户已授权这次模型调用和后台任务；来源或授权不明就不启动。不是新增授权字段，也不假定运行时已代查。探针计划与回执见[只读诊断](../auxiliary.md#只读诊断)。`status` 的兼容标记和既有工具数不应转述为当前研究能力清单，按实际注册、就绪和身份另核。指标不给自由正文、原参数、密钥或完整宿主异常。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_context` | `status` | 无 | Check the adapter and startup readiness without starting a run. |
| `math_context` | `role_status` | 可选 `role` | Check saved model settings for one research role or all five without invoking any model. |
| `math_context` | `core_check` | 无 | Check whether the packaged mathematical Core can start and answer its diagnostic. |
| `math_context` | `prepare` | `problem`、`operatorProfile`、`workerTask` | Prepare a dedicated diagnostic context from a synthetic problem, preferences and assignment. Keep the returned ID with its preparation receipt. |
| `math_context` | `inspect` | `projectId` | Inspect the integrity and role-specific files of a prepared context. |
| `math_context` | `probe` | `projectId`、`role`，明确授权 | Verify the synthetic context’s origin and the user’s authorization for this background model call. Test file reading with the selected role’s saved model only, without overrides or chat fallback. |
| `math_context` | `probe_status` | `probeId` | Read the saved results, reading evidence and cleanup state for this probe. |
| `math_context` | `probe_stop` | `probeId` | Request termination of this diagnostic and check any outstanding cleanup. |
| `math_context` | `tool_metrics` | 可选工具、动作、错误类别、时间窗、条数 | Inspect aggregate tool use and recent error categories without exposing input or result text. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_context` | `action` | 字符串 | 是 | Select a setup, integrity, model-read or usage diagnostic. |
| `math_context` | `projectId` | 字符串 | 否 | Omit on prepare for a new ID. For inspect or probe, use only an ID traced to a synthetic diagnostic preparation, never a research project or a path. The ID alone cannot establish its origin. |
| `math_context` | `problem` | 字符串 | 否 | Supply a complete synthetic problem for the diagnostic workspace. |
| `math_context` | `operatorProfile` | 字符串 | 否 | Supply synthetic operator preferences for this test only. |
| `math_context` | `workerTask` | 字符串 | 否 | Give a synthetic assignment written solely for this diagnostic. |
| `math_context` | `role` | 字符串 | 否 | For role_status, choose main, refiner, worker, verifier or explorer. For probe, choose only main, worker or verifier. |
| `math_context` | `probeId` | 字符串 | 否 | The exact diagnostic ID returned for this test. It is distinct from a project or research run ID. |
| `math_context` | `tool` | 字符串 | 否 | For tool_metrics, restrict the results to this tool name. |
| `math_context` | `actionFilter` | 字符串 | 否 | For tool_metrics, filter by the action of the measured tool. |
| `math_context` | `errorCategory` | 字符串 | 否 | For tool_metrics, select a class of errors to examine. |
| `math_context` | `sinceMs` | 整数 | 否 | For tool_metrics, the lookback window in milliseconds. Zero or omission applies no time cutoff. |
| `math_context` | `limit` | 整数 | 否 | Return 1–100 recent error records, default 20. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_context` | `status` 成功 | Adapter status follows. Core and role-read checks have separate results. |
| `math_context` | `status` · 部分未就绪 | Setup is incomplete. Check the reported readiness stages before using the affected capability. |
| `math_context` | `role_status` 成功 | Saved configuration status follows for the requested roles. |
| `math_context` | `role_status` · 部分未配置 | Configuration is incomplete for {{roles}}. Other role results remain available. |
| `math_context` | `core_check` 成功 | The packaged Core responded to its diagnostic. |
| `math_context` | `core_check` · 未能确认 | The packaged Core check did not pass. Inspect the reported runtime stage and error code. |
| `math_context` | `prepare` 成功 | Diagnostic context {{projectId}} is ready. {{reuseState}} |
| `math_context` | `prepare` · 同号不同材料 | That ID refers to different inputs. Prepare a separate synthetic context with a new ID. |
| `math_context` | `inspect` 成功 | Inspection for {{projectId}} returned {{state}}. {{issues}} |
| `math_context` | `inspect` · 未准备或材料损坏 | The prepared material could not be verified. Check the preparation receipt and affected files. |
| `math_context` | `probe` 成功 | Probe {{probeId}} was requested. Read probe_status for the observed outcome. |
| `math_context` | `probe` · 无授权 | This diagnostic invokes a model and creates a background task. Obtain permission for that test first. |
| `math_context` | `inspect` 或 `probe` 前 · 专用来源未核实 | The context cannot be traced to a synthetic diagnostic. Do not use it. Check the original preparation receipt and inputs. |
| `math_context` | `probe_status` 成功 | Probe {{probeId}} is {{state}}. {{cleanupState}} |
| `math_context` | `probe_status` · 无记录 | The probe could not be located. Use the ID from its original receipt. |
| `math_context` | `probe_stop` 成功 | Stop handling for {{probeId}} returned {{state}}. {{cleanupState}} |
| `math_context` | `probe_stop` · 仍有清理 | Cleanup remains pending. Recheck this probe’s recorded status. |
| `math_context` | `tool_metrics` 成功 | Matching metrics and recent error records follow. |
| `math_context` | `tool_metrics` · 服务不可用 | Metrics are unavailable. Empty fallback counts cannot establish that no calls occurred. |
| `math_context` | 材料复用 | The inputs matched the existing context and its integrity checks passed. The context was reused. |
| `math_context` | 不可覆盖 | The existing context is incomplete. No overwrite was performed. |
| `math_context` | 未配模型 | This role has no usable saved model. Configure the intended role before requesting a probe. |
| `math_context` | 探针通过 | The probe observed the expected file reads and response. It did not test complete filesystem isolation, mathematical reasoning or proof verification. |
| `math_context` | 工具调用故障，未取得探针状态 | The diagnostic tool could not return a probe status. The reading outcome is unknown. Check the original probe ID if available. |
| `math_context` | `READ_TOOL_UNAVAILABLE` 或 `READ_FAILED` | The read tool was unavailable or its call failed. This is a tool failure, not evidence that the model skipped a file. |
| `math_context` | `REQUIRED_READ_MISSING` | The evidence does not cover every required read. Compare the recorded coverage with the read plan. |
| `math_context` | `READ_CONTENT_UNVERIFIABLE` | The returned text could not be verified against the requested range. Do not count it as a completed read. |
| `math_context` | 其他探针失败，有状态记录 | Probe {{probeId}} failed. Check the recorded cause and cleanup status. |
| `math_context` | 只读状态与指标无结果 | No records matched the selected filters in the available metrics. |

## T56 math_settings

严格声明。设置页的角色编辑版本与绑定代次分开。`worker` 在此指现行模板或既有实例，不是任意私有研究员的编辑入口，`latinName` 也不是新池寻址协议。保存角色、把成员授权给项目、真实会话用到配置是三件事，按[私有池](../roster.md)另审。`backup` 只导出视野数学档案，不导出会话、绑定、任务和交接执行状态。[恢复](../../../packages/hana-math/horizons/archive.mjs)只对每条记录的最新版重查主张。`needsReview` 是状态非 `verified` 的主张数，不是记录数、历史累计数或已证伪数。写入结果不明时只核对可读记录，不能据此重试。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_settings` | `get` | 无 | Read role, TeX and Director settings, including eligible public assistants and the current Director revision. |
| `math_settings` | `bind_director` | `agentId`、`expectedRevision` | Bind or replace the Director with the chosen eligible public assistant at the observed revision. |
| `math_settings` | `unbind_director` | `expectedRevision` | Remove the current Director binding at the observed revision. Keep the archive and original authorship. |
| `math_settings` | `get_role` | `roleId` | Read the exact role’s saved fields, available model choices and editor revision. |
| `math_settings` | `save_role` | `roleId`、`revision`、`changes` | Save the authorized changes to the role revision you inspected. Include a catalog model when first saving a preset. |
| `math_settings` | `get_tex` | 无 | Inspect the saved compiler selection and available TeX diagnostics. |
| `math_settings` | `save_tex` | `compilerPath` | Save an absolute compiler path or restore automatic detection. |
| `math_settings` | `test_tex` | 可选 `compilerPath` | Test the specified or saved compiler without changing the saved selection. |
| `math_settings` | `backup` | 无，获准导出 | Stage the Horizons mathematical archive as a JSON attachment for this session. Projects, bindings and running tasks are excluded. |
| `math_settings` | `restore` | `fileId`，可信来源且目标为空 | Restore a trusted Horizons JSON backup into an empty archive and recheck the latest claims locally. No Director binding or handoff execution state is imported. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_settings` | `action` | 字符串 | 是 | Select the specific setting or archive operation. |
| `math_settings` | `agentId` | 字符串 | 是·可空 | For bind_director only, select an eligible public assistant from director.agents. |
| `math_settings` | `expectedRevision` | 整数 | 是·可空 | For a Director change, copy the numeric director.revision from get, including zero when applicable. |
| `math_settings` | `roleId` | 字符串 | 是·可空 | Choose the built-in research or paper role to inspect or edit. |
| `math_settings` | `revision` | 字符串 | 是·可空 | For save_role, copy editor.revision from the latest read or confirmed save of this same role. |
| `math_settings` | `changes` | 对象 | 是·可空 | Provide only the intended changes, with null for unchanged keys. At least one actual field is needed. |
| `math_settings` | `changes.name` | 字符串 | 是·可空 | The role’s display name, up to 128 characters. |
| `math_settings` | `changes.latinName` | 字符串 | 是·可空 | Optional Latin-script name for this role, up to 32 characters. An empty string clears the saved value. |
| `math_settings` | `changes.thinkingLevel` | 字符串 | 是·可空 | Choose a level supported by the selected model. An empty string restores the model default. |
| `math_settings` | `changes.avatarFileId` | 字符串 | 是·可空 | A PNG, JPEG or WebP attachment from this session, at most 512 KiB. |
| `math_settings` | `changes.model` | 对象 | 是·可空 | Select one exact provider and model pair from editor.models. Required when first saving a preset. |
| `math_settings` | `changes.model.provider` | 字符串 | 是 | The provider of the chosen model. |
| `math_settings` | `changes.model.id` | 字符串 | 是 | The exact model identifier in that provider’s catalog. |
| `math_settings` | `changes.identity` | 字符串 | 是·可空 | The complete replacement identity for this role. Preserve any custom text outside the authorized change. |
| `math_settings` | `changes.agentsMd` | 字符串 | 是·可空 | The complete replacement working instructions for this role. Preserve any custom text outside the authorized change. |
| `math_settings` | `compilerPath` | 字符串 | 是·可空 | For save_tex or test_tex, use an absolute path or an empty string for automatic detection. Null on test_tex tests the saved setting. |
| `math_settings` | `fileId` | 字符串 | 是·可空 | For restore, use a trusted JSON attachment from the current session, at most 16 MiB. A checksum alone cannot establish authorship. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_settings` | `get` 成功 | The current settings and Director binding revision follow. |
| `math_settings` | `get` · 部分未就绪 | Some settings could not be read. Use only the confirmed sections. |
| `math_settings` | `bind_director` 成功 | Director binding saved at revision {{revision}}. Earlier authorship records are unchanged. |
| `math_settings` | `bind_director` · 版本变化 | The Director binding changed. Read the current selection before considering a replacement. |
| `math_settings` | `unbind_director` 成功 | The Director binding was cleared at revision {{revision}}. |
| `math_settings` | `unbind_director` · 缺当前代次 | Use the current director.revision from get. No target assistant is needed to unbind. |
| `math_settings` | `get_role` 成功 | Role {{roleId}} is available at editor revision {{revision}}. |
| `math_settings` | `get_role` · 实例冲突 | This role could not be resolved uniquely. Check the role binding before editing. |
| `math_settings` | `save_role` 成功 | Saved the confirmed role fields at revision {{revision}}. Existing runs have their own configuration. |
| `math_settings` | `save_role` · 并发变更 | This role has changed. Read it again and compare the requested edits with the current values. |
| `math_settings` | `get_tex` 成功 | Current TeX settings follow. |
| `math_settings` | `get_tex` · 未能读取 | The compiler configuration could not be read. No test was performed. |
| `math_settings` | `save_tex` 成功 | TeX selection saved. Test the selected compiler separately. |
| `math_settings` | `save_tex` · 路径错误 | Use an absolute compiler path or an empty string for automatic selection. |
| `math_settings` | `test_tex` 成功 | The compiler test passed. An actual manuscript needs its own build. |
| `math_settings` | `test_tex` · 测试失败 | The selected compiler did not pass the test. Check its availability and the reported stage. |
| `math_settings` | `backup` 成功 | Backup attachment {{fileId}} was staged for this session. |
| `math_settings` | `backup` · 暂存不明 | Delivery of the backup attachment is unconfirmed. Check the session files before requesting another export. |
| `math_settings` | `restore` 成功 | Archive restored. The local check covered only the latest version of each record. Claims without verified status: {{needsReview}}. The current Director binding is unchanged. No handoff execution state was imported. |
| `math_settings` | `restore` · 写入结果不明 | The restore outcome is unknown. Check the destination archive where authorized. Do not retry the write. |
| `math_settings` | `restore` · 非空目标 | The destination archive already contains records. It was left unchanged. |
| `math_settings` | 配置部分写入 | Only these changes were confirmed. {{applied}} Read the latest role before addressing the remaining fields. |
| `math_settings` | 无可用目录选择 | Choose an available model and a supported reasoning level from this role’s editor. |
| `math_settings` | 头像不可用 | Select an accessible session image in PNG, JPEG or WebP format within 512 KiB. |
| `math_settings` | 配置保存后询问是否生效 | The saved settings are confirmed. This receipt does not establish which settings a running session uses. |
| `math_settings` | 备份校验失败 | This attachment could not be validated as a Horizons backup. No successful restore was confirmed. |
| `math_settings` | 可信度未定 | Confirm the origin of the archive before restoring it. File integrity alone does not identify the author. |
| `math_settings` | 文件超限 | The Horizons JSON backup exceeds the 16 MiB transfer limit. |

## T57 math_dashboard_view

只有宿主同时提供 `documents.requestView` 和 `documents.read` 才有此入口。除动作外，传完整项目 ID 和同一可见授权页面的四个描述字段。返回状态不含图数据，未通过握手不能声称页面已更新。更换项目先解绑原目标，不代替研究、项目授权或论文工具。

### B1 动作与取值

| 所属工具 | 动作或取值 | 实值输入与范围 | 动作说明（英文） |
|---|---|---|---|
| `math_dashboard_view` | `bind` | `projectId`、`documentId`、`clientId`、`viewId`、`expectedRevision` | Connect this visible Preview to an authorized project using one current ui_inspect descriptor. |
| `math_dashboard_view` | `unbind` | 原 `projectId`、`documentId`、`clientId`、`viewId`、`expectedRevision` | Release the current project binding on this specific visible page. |

### B2 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `math_dashboard_view` | `action` | 字符串 | 是 | Bind this Preview or release its current binding. |
| `math_dashboard_view` | `projectId` | 字符串 | 是 | The full authorized project ID for this page. Use the currently bound project when releasing it. |
| `math_dashboard_view` | `documentId` | 字符串 | 是 | The visible document ID from the current ui_inspect descriptor. |
| `math_dashboard_view` | `clientId` | 字符串 | 是 | The client ID from that same descriptor. |
| `math_dashboard_view` | `viewId` | 字符串 | 是 | The exact visible view from that descriptor. |
| `math_dashboard_view` | `expectedRevision` | 整数 | 是 | The numeric page revision from the same inspection. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_dashboard_view` | `bind` 成功 | This Preview is bound to {{projectId}} for up to {{expiresInMs}} ms. No research was started. |
| `math_dashboard_view` | `bind` · 已绑其他项目 | Release this page’s existing project binding before choosing a different project. |
| `math_dashboard_view` | `unbind` 成功 | This Preview is unbound. |
| `math_dashboard_view` | `unbind` · 描述符或页面已失效 | Inspect the visible Preview again. Use all four fields from the same current descriptor. |
| `math_dashboard_view` | 预览超时 | This Preview binding has expired. Obtain a current descriptor before requesting another binding. |
| `math_dashboard_view` | 授权缺失 | The visible document or project read could not be authorized. This request grants no access. |
| `math_dashboard_view` | 握手冲突 | The page changed during binding. Check the currently visible view and its revision before proceeding. |
