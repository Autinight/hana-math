# T58 · 新模式的人员、授权和入口迁移

[文案目录](README.md) · [私有研究员池](../design/private-worker-pool.md) · [身份与权限](../design/context-delivery.md#项目授权) · [人员与派工回归](../design/worker-validation.md#派工和停止)

源码采用 **App 层逻辑私有池**，运行依赖宿主授予的 App 私有会话和任务能力，验证方法见[隔离验证](../checklist.md#隔离验证)，旧版实测见 [1.1.0 验证记录](../validation-1.1.0.md#安装版实测)。保留[原生接口边界](../design/context-delivery.md#原生子代理边界)，不接原生线程，也不用展示模拟运行。历史项目保留旧模式，不强迁。

Austin 可在设置页 `/settings/researchers` 管理人员与项目授权。经核实的 Director 可用 [math_researcher](#t58-math_researcher) 创建、核对、更新或退役私有研究员，通过 `math_staffing` 读取或保存项目授权，在建项时也可随 `math_project` 提交。标有「仅界面」的内容只供开发者核对，即使接了工具也不下发给 Agent。

## A 能力说明

| 位置 | 收件人 | 英文 |
|---|---|---|
| 成员设置 | 仅界面。与普通助手设置及全局编程子代理分开 | Set up a private mathematical researcher from a template or a copy of an existing configuration. Project access is granted separately. |
| 项目授权 | Austin 本人可信管理入口或经核实的 Director | Record the exact roster and Capacity Austin authorized before the project first starts. Saving them starts no assignments. |
| 授权读取 | 只在有相应项目管理读取权时 | Check this project’s authorized researchers, their availability and its current point limit. |
| 停接新任务 | 仅当有权且开放该管理能力 | Suspend new assignments for the selected researchers in this project. Existing work continues until it ends or is explicitly stopped. |

## B 动作与参数

「核对」「保存」可在一次提交内完成。经核实的 Director 接收 Austin 口头指定的名单与 `Capacity`。新模式从首次加入成员起，只有 Austin 本人通过可信管理入口或经核实的 Director 能扩大授权名单。普通助手保留原有项目管理权，`creator` 身份、换绑、复制、改角色、改配置或恢复都不授予增权资格。Main 只调度已授权人员。下句只在普通助手办理首次组队或独立启动时给一次，已由[外部 Skill](skills-app.md#research-studio)说明则省略。

```text
Use your existing project permissions. You cannot add researchers to a private roster. Only Austin using the trusted management interface or the verified Director can do so. The exact roster and Capacity must be saved before startup. A separate Goal start needs the user’s authorization. Do not ask again for authorization already given.
```

| 位置 | 动作或输入 | 英文 |
|---|---|---|
| 成员设置 · 仅界面 | 从模板新建 | Create a new researcher from the built-in Worker template. |
| 成员设置 · 仅界面 | 复制 | Copy the selected settings into a separate profile. Its permissions, private notes, sessions and assignments stay with the original researcher. |
| 成员设置 · 仅界面 | 编辑 | Update the selected profile without changing ownership of earlier work. |
| 成员设置 · 仅界面 | 显示名 | The name shown to you in the interface. Different researchers may share a display name. |
| 成员设置 · 仅界面 | 头像 | The image used to distinguish this researcher in your workspace. |
| 成员设置 · 仅界面 | 罗马名 | Choose a unique Roman name for this researcher throughout the private pool. The same name is used in every authorized project. |
| 成员设置 · 仅界面 | 英文简介 | Describe the mathematical work for which Main should consider this researcher. Keep private settings and working instructions out. |
| 成员设置 · 仅界面 | 身份 | Describe this researcher’s responsibility in one sentence. |
| 成员设置 · 仅界面 | 个人规范 | Set the researcher’s standing standards for mathematical work. Preserve the common writing and review requirements. |
| 成员设置 · 仅界面 | 模型供应商 | Choose the provider of the model for this researcher. |
| 成员设置 · 仅界面 | 模型 | Choose an available model from that provider. |
| 成员设置 · 仅界面 | 思考强度 | Choose an intensity the selected model supports. |
| 成员设置 · 仅界面 | Cost | Points reserved for one run until settlement. Enter a positive integer. Changes apply to later starts. |
| 项目授权 | 核对 | Match each authorized Roman name to a current, usable researcher for this project. |
| 项目授权 | 保存 | Save the entire authorized selection and Capacity together. Keep an explicitly empty selection empty. |
| 项目授权 | 更新，增员须核实授权人 | Apply only the change Austin authorized for this project. Check current permissions and active assignments separately. |
| 项目授权 | 项目 | Identify the intended project. Use the current binding when the target is already fixed. |
| 项目授权 | 人员列表 | Give only the exact Roman names authorized for this project. An empty list means no researcher may receive an assignment. |
| 项目授权 | Capacity | Set a positive integer limit on points in use at once across the project and its children. This is not a Worker count. |
| 授权读取 | 项目 | Select the project whose saved authorization you need to inspect. |
| 停接新任务 | 人员列表 | Specify the affected researchers by their current authorized Roman names. |

给团队的个人简介取[团队简介](roles.md#团队简介)。可组合的内置 Worker 身份和工作规范见[角色卡](roles.md)。成员配置修改和授权更新均核对可信版本，不能要求模型提供后台稳定身份、模型参数、凭证或自己拼接版本令牌。管理入口用下句说明预期版本。Main 从当前状态取操作凭据，不能从历史消息推断版本。

| 位置 | 参数 | 英文 |
|---|---|---|
| 有版本保护的管理更新 | 预期版本 | Return the revision from the current record you inspected. Use it only for this change to that record. |

## C 仅在发生时发送

| 位置 | 条件 | 英文 |
|---|---|---|
| 成员设置 · 仅界面 | 复制 | A separate profile was created for {{romanName}}. The original work and access remain with the original researcher. |
| 成员设置 · 仅界面 | 成功改罗马名 | The calling name is now {{romanName}}. Earlier authorship and private notes remain with the same researcher. |
| 成员设置 · 仅界面 | 只改显示名 | The display name was updated. The calling name is unchanged. |
| 成员设置 · 仅界面 | 只改模型配置 | Settings saved for future starts. Existing runs retain their original selection. |
| 成员设置 · 仅界面 | 并发修改 | This profile changed before the edit was saved. Compare your changes with the current profile. |
| 成员设置 · 仅界面 | Cost 非法 | Cost must be a positive integer. The profile was not saved. |
| 项目授权 | 授权完成 | Authorized for {{project}} — {{romanNames}}. Capacity {{capacity}} points. No assignment was started. |
| 项目授权 | 明确保存空名单 | The saved roster for {{project}} is empty. No researcher can be assigned work. |
| 项目授权 | 未给名单 | The project has no confirmed roster. Obtain the authorized names or an explicit empty selection before starting. |
| 项目授权 | 缺额度 | The project has no confirmed Capacity. Obtain its concurrent point limit before starting. |
| 项目授权 | 已占点数 | Capacity cannot fall below the points already in use. Check the balance and choose a sufficient limit or wait for settlement. |
| 项目授权 | 子项目额度 | A subproject shares its parent’s capacity. Omit capacity or use the parent’s current limit. |
| 项目授权 | 名单值不匹配 | Give distinct Roman names and suspend only members of this roster. |
| 项目授权 | Capacity 非法 | Capacity must be a positive integer. The available balance may be zero. |
| 项目授权 | 无增权资格 | No researchers were added. Only Austin using the trusted management interface or the verified Director can expand this roster. |
| 项目授权 | 罗马名缺失、冲突或不可解析 | The supplied name does not identify one authorized researcher. Check the intended Roman name. Startup is blocked. |
| 项目授权 | 获准人可见但配置已失效 | {{romanName}} has no usable configuration for this project. Resolve the configuration before starting. |
| 项目授权 | 获准人的模型不可用 | The saved model for {{romanName}} is unavailable. Startup is blocked until the configuration is usable. |
| 项目授权 | 不准披露目标或配置 | The requested staffing could not be authorized. No additional access was granted. |
| 项目授权 | 名单或成员版本变化 | The roster or a selected profile changed. Check the current authorization before making another change. |
| 项目授权 | 更新已确认 | The project’s authorization was updated. Existing assignments have separate outcomes. |
| 授权读取 | 查询成功 | Current authorization for {{project}} follows. {{authorizedRows}} |
| 授权读取 | 读失败 | The current roster could not be confirmed. An earlier list cannot authorize a new assignment. |
| 停接新任务 | 成功 | New assignments are suspended for {{romanNames}} in this project. No running assignment was stopped. |
| 停接新任务 | 成员已变化 | The selection no longer matches the current roster. No change was confirmed. |
| 旧档恢复 | 身份不可可靠对应 | The previous assignment could not be matched to its original owner. It was left separate. |

标有「仅界面」的行只供界面设计对照。面向 Austin 实际展示和答复按用户语言。`authorizedRows` 依读取权限选取 [M2](main.md#m2-团队和额度) 的逐人数据，若当轮只需核对保存结果就只报获准罗马名与总额。`Cost`、`Capacity` 均为正整数，余额可为 0。共享额度只给总额和余额，不附其他项目或分支的人员与任务。余额变化随原派工或结清回执给出，不另发唤醒消息。

## T58 math_researcher

只向经可信设置确认的 Director 开放。无需项目号。写入与设置页共用私有池、罗马名查重和模型校验。创建和更新时可用当前会话附件设置头像。改罗马名与复制仍在设置页操作。核对返回是否命中、罗马名、版本与点数，已退役时另标 retired。仅凭同名不能证明某次写入成功。

### A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T58](#t58-math_researcher) | `math_researcher` | 经核实的 Director | The verified Director can create, check, update or retire a private researcher by Roman name. Use math_staffing to grant project access. |

### B 动作与参数

| 所属工具 | 动作 | 输入 | 动作说明（英文） |
|---|---|---|---|
| `math_researcher` | `create` | 必填罗马名和模型 | Save a new profile from the Worker template. Returns the saved Roman name, revision and cost. |
| `math_researcher` | `check` | 只收罗马名 | Supply only romanName. A match gives the current name, revision and cost, with retired set to true for a retired profile. |
| `math_researcher` | `update` | 当前版本，至少一项改动 | Send expectedRevision and the fields to change. Omitted fields keep their values. Changes apply to future runs. |
| `math_researcher` | `retire` | 只收罗马名和当前版本 | Send only romanName and expectedRevision. Once all work has settled, retirement removes the researcher from every project and reserves the name for the archived profile. |

| 所属工具 | 参数路径 | 类型 | 必填 | 参数说明（英文） |
|---|---|---|---|---|
| `math_researcher` | `action` | 字符串 | 是 | Choose the profile operation. |
| `math_researcher` | `expectedRevision` | 整数 | 更新和退役必填 | For update and retire, use the profile revision returned by check. Omit for create and check. |
| `math_researcher` | `romanName` | 字符串 | 是 | Unique name used across projects. Use up to 32 characters with Latin letters, spaces, hyphens or apostrophes. Matching ignores case. |
| `math_researcher` | `displayName` | 字符串 | 否 | Single-line name for the settings page. Defaults to the Roman name. |
| `math_researcher` | `avatarFileId` | 字符串 | 否 | For create or update, give the file ID of a PNG, JPEG or WebP attachment in this session, up to 512 KiB. New profiles default to the Worker avatar. |
| `math_researcher` | `description` | 字符串 | 否 | One line in English describing the mathematical work Main can assign. Defaults to the Worker brief. |
| `math_researcher` | `identity` | 字符串 | 否 | The researcher's responsibility. Defaults to the Worker identity. |
| `math_researcher` | `instructions` | 字符串 | 否 | Personal working instructions in place of the Worker duties. The shared writing and review standards are added automatically. |
| `math_researcher` | `cost` | 整数 | 否 | Points reserved per run until settlement. Defaults to 1. |
| `math_researcher` | `model` | 对象 | 新建必填 | Required for create. Copy provider and id from one entry in editor.models returned by math_settings get_role for worker. |
| `math_researcher` | `model.provider` | 字符串 | 新建必填 | Provider key for the selected model. |
| `math_researcher` | `model.id` | 字符串 | 新建必填 | Model ID under that provider. |
| `math_researcher` | `thinkingLevel` | 字符串 | 否 | Choose one of the selected model's thinkingLevels. Changing models clears the previous level unless you supply a new one. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `math_researcher` | 新建 | Researcher {{romanName}} was created. No project access was granted. |
| `math_researcher` | 更新 | Researcher {{romanName}} was updated. Existing runs keep their original settings. |
| `math_researcher` | 退役 | Researcher {{romanName}} was retired. All project access was revoked. The profile and name are preserved. |
| `math_researcher` | 版本冲突 | The profile revision changed. Use check and review the current revision before deciding whether to proceed. |
| `math_researcher` | 未找到 | No profile matches that Roman name. Verify the name with check. |
| `math_researcher` | 已退役 | This profile is already retired. Its name remains reserved. |
| `math_researcher` | 有未结算任务 | This researcher has unsettled work. Wait for settlement before retiring the profile. |
| `math_researcher` | 名称冲突 | That Roman name is already in use. No profile was replaced. |
| `math_researcher` | 无权访问 | Only the Director confirmed in Math settings can manage private researchers. |
| `math_researcher` | 不合法的输入 | For check, give only action and romanName. For create, include model. For update, include expectedRevision and at least one field to change. For retire, give only action, romanName and expectedRevision. |
| `math_researcher` | 罗马名无效 | Use at least one Latin letter and at most 32 characters. Only Latin letters, spaces, hyphens and apostrophes are allowed. |
| `math_researcher` | 头像格式或大小无效 | The avatar must be a PNG, JPEG or WebP image up to 512 KiB. No profile was saved. |
| `math_researcher` | 附件不可用或大小变化 | The avatar attachment could not be read consistently. Check its file ID in this session. No profile was saved. |
| `math_researcher` | 简介无效 | Write the team description in English on one line. |
| `math_researcher` | 重复规范 | Remove the shared writing and review standards from instructions. They are included automatically. |
| `math_researcher` | 规范过长 | The identity or combined working instructions exceed the profile limit. Shorten the personal text before saving. |
| `math_researcher` | 单次输入超限 | Shorten the input or send fewer fields in one request. No profile was saved. |
| `math_researcher` | 合并后档案超限 | The complete profile exceeds 2 MiB. Shorten the saved text or use a smaller avatar. No profile was saved. |
| `math_researcher` | 模型或强度不可用 | Check editor.models in math_settings get_role for worker. Choose an available provider and id together and omit thinkingLevel unless the model supports it. |
| `math_researcher` | 写入结果不明 | The save could not be confirmed. Use check to inspect the name, revision and retirement status before deciding whether to retry. A match alone cannot identify this request. |
| `math_researcher` | 核对失败 | The private pool could not be checked. Whether the name is in use remains unknown. |

## 接入位置与互斥选择

同一会话只选其职责内的声明。每个注册名和参数形状均可在[目录](catalog.md)和[合成输入](calls.md)按编号查找。下表中的名称是 App 注册名。宿主返回的别名按对应选择回执核实。

- **新 Main** 选择 `math_team_main`、`math_team_goal` 和 `math_team_explore`。父题用 `math_team_subgoal`，子题用 `math_child_subgoal`。先取 `status`，派工和指导使用对应人员行的 `decision`，定向停用 `stopDecision`，明确全停用 `stopAllDecision`。
- **旧 Main** 使用 `math_project_main`、`math_goal_main`、`math_assign` 与 `math_explore`。重新选择工具时，父题用 `math_subgoal`，子题只选本地动作。外部管理旧槽位另经 `math_legacy_workers`。
- **限时规划** 用 `math_timed_assign`，总结阶段不选派工。限时本地目标和私人笔记分别用 `math_timed_subgoal`、`math_timed_memory`。
- **精炼** 的外部管理入口为 `math_proof_refinement`。旧项目和新项目的 Refiner 分别用 `math_refiner` 和 `math_team_refinement`。分支 Worker 只在本支使用 `math_branch_context`、`math_branch_memory`、`branch_fact_submit`、`branch_fact_graph_map`、`branch_graph_neighbors`。它不能读普通子目标和全局笔记。
- **核验与论文** 的候选判定为 `math_verification_report`，覆盖判定为 `math_coverage_report`。Editor、Writer、Referee、Reader、Citation 分别用 `paper_file`、`paper_writer_file`、`paper_review_file`、`paper_reader_file`、`paper_citation_file`。具体可读路径和写权仍由会话与冻结版本决定。

| 项目或旧入口 | 新模式的处理 | 继续保留的范围 |
|---|---|---|
| `math_settings` 的 `worker` 模板、`configure_workers`、`workers`、`workerLabels`、`enabledWorkerIds` | 人员设置与项目授权分开。新项目初始没有成员，不能按旧槽位数量新建授权，不能移植七人上限 | [T01](tools/project.md) 的旧槽位和模板设置照旧，旧署名不重写 |
| `math_project(create)`、`math_goal(start/resume)` | 首次消息、状态和派工取同一份已存授权。无授权不能先启动再补，明确空名单时不给派工对象 | 延后启动仍按本项目资格检查，Goal 的任务与事件预算另计 |
| `math_assign` 和旧 Worker `start` | 新 Main 只选 [T02](calls.md#t02-math_team_main) 的 `spawn`。指导或完整换题用 `steer`。无单独 Worker `reply` 或 `close` | 兼容项目、限时规划、Explorer 追问和精炼专属派工各自保留 |
| Worker 模型列表及覆盖字段 | 从新 Main 的可见动作、参数、示例、错误和恢复提示移除，不能通过 Explorer 旁路覆盖 | 管理者旧模板设置及实际仍获准的兼容模式 |
| 未指人的 Worker `stop` | 新 Main 用同一操作明确指定一个罗马名或全体，按旧委托核对时效。管理停接单不能替代停止 | Goal 停机、旧项目、精炼、探索、报告、探针、论文各守原对象 |
| `wait`、`continue_work`、无输入自动续跑 | 新模式不发指令或恢复提示，允许自然结束本轮。欠审仍保留 | [L1](main.md#l1-旧项目专用) 与适用旧动作 |
| `fact_get`、`fact_pruned_search` | 现役全文读与归档原文只读分开。按号读取归档原文用 [T30](tools/graph.md#t30-fact_pruned_search) 的 `fact_id`，不能以恢复换取读取 | T21 保留显式首段请求。撤销、只读种子和可见范围不变 |
| 目录、长文、图和相关查询 | 续读附原动作与原权限，T23、T26 两种视图，T24 定向读，T26、T27 普通 Worker 只读。见[续读回执](receipts.md) | 不增加 T27 三组列表独立翻页，不向分支和限时 Worker 增权 |
| `fork_project_from_proof`、`math_horizons_handoff` | T46 本身不带名单，派生后先经可信入口授权。T54 准备时核对明确名单与 Capacity，首次启动前再核对当前授权。不得从来源图或旧 `workers` 推得名单。T54 独立启动须有用户启动授权，原指示已明确则不再询问 | T46 和 T54 的来源、回执、换代与启动条件不变 |
| `math_team_subgoal(delegate)` | 子项目只继承父题当前授权中显式指定的子集，不按人数或缺省扩员；父子共用同一份 Capacity | [T11](tools/planning.md#t11-math_subgoal) 的旧槽位人数和缺省值仅用于旧项目，子题轮次和续行预算另计 |
| `math_team_refinement(run_worker)` | [T33](tools/refinement.md) 派工同时检查任务并发人数和共享点数，两项都通过才预占，不比较人数与点数的大小 | 保留精炼专属派工、分支隔离和审核，旧项目仍按原限额 |

不向普通助手开放全池视图。未确认实际启动、投递或停止时，不以界面显示代替回执。

## 受限材料读取

`math_material_read` 是 T58 的新增研究工具。会话绑定决定根目录和可读文件。研究、盲读和覆盖核验均不选原生 `read`，论文沿用 T37。独立合成探针的原生读取不授予研究会话。长文沿同一会话、文件和内容版本续读，在返回前重验权限。

| 位置 | 英文 |
|---|---|
| Description | Read an assigned file by relative path. Main and Worker can use "skills" to list methods. While hasMore, repeat the path with nextCursor as cursor. |
| `path` | Use a file name from your assignment or a path returned by the method directory. |
| `cursor` | To continue a long file, copy nextCursor and keep the path unchanged. |
| 拒绝 | This file is outside the assigned materials. |

Main 和普通 Worker 可读本项目题面、偏好、上下文和定位信息，普通 Worker 另可读自己的任务文件。两者只能打开本人角色卡声明的随包方法。限时 Main 在规划轮另可读自己工作区的 `TASK.md` 初始建议，实际委托以 `math_timed_assign` 为准。总结轮不开放该文件。分支 Worker 和 Explorer 在工作区只读题面与偏好。分支委托走 T07，分支 Worker 可选读 Worker 随包方法。Explorer 没有随包方法。Refiner 限 `REFINEMENT_BRIEF.md`。候选核验限命题、证明、词表和本次前件，覆盖核验限命题、证明与定义。材料工具不接受任意文件系统路径，也不能替别人打开私人笔记。
