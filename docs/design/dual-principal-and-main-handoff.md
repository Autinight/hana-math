# Hana Math 更新方案：双主体平权与 Main 交接

设计草案 · 待评审 · 现状基线 `48e292b` · 首个验收场景为 4010 的恢复故障

## 1. 决策与范围

Austin 与选定的 Director 是独立、平权的数学合作者。两人都能决定研究什么、跟进哪个项目、向 Main 提出问题或下达指令。谁负责哪条路线，由双方在 Hana 对话或自主活动备注中商定。Hana Math 不设项目名单、避让名单、额外审批、活动日程或指令优先级。

**平权的目标是让双方能独立完成同一项管理工作。** 不要求双方使用相同的界面，不把 Director 记作 Austin，也不把现有的普通助手排除在外。Austin 可以换一个助手或会话继续管理项目。Director 在原生对话和自主活动中不需要 Austin 在线。任何一方都不必经另一方转授。

先修复 Main 换任后 Goal 无法恢复的问题。再按实际动作补齐管理能力的差异。前者不依赖新的身份系统或全域权限改造。本文不改变运行中的项目。

## 2. 现状与缺口

| 入口 | 当前行为 | 要解决的问题 |
| --- | --- | --- |
| 项目与 Goal | [项目服务](../../packages/hana-math/project-service.mjs)的 `authorize` 将通过检查的外部助手会话标记为 `creator`。这些会话可以跨项目、跨会话查阅和管理项目。见[跨助手测试](../../tests/project-assistant-access.test.mjs)。 | `creator` 在这里是操作角色，不证明调用者是原创建会话或 Austin 本人。[工具说明](../../packages/hana-math/research-tools.mjs)应按动作描述实际行为，不能为了符合旧文案而收回已有能力。 |
| 切换研究模式 | `configureWorkers` 使用外部操作角色。`setResearchMode` 还要求调用会话与项目创建记录一致。[现有测试](../../tests/project-service.test.mjs)明确拒绝其他会话切换模式。 | 这是实际的会话限制。让 `set_research_mode` 沿用现有项目管理入口，并同步修改测试和[使用说明](../../packages/hana-math/README.md)。 |
| 研究视野 | [设置](../../packages/hana-math/horizons/access.mjs)只绑定助手。Director 已可跨项目查证、联系 Main、建项及启动，无须设置页批准。 | [档案写入及选题工具](../../packages/hana-math/horizons/tools.mjs)仍使用 Director 身份。[本地页面](../../packages/hana-math/horizons/routes.mjs)提供浏览、导出、备份与恢复，不等于已有独立的用户编辑入口。 |
| 操作署名 | [论文精炼提案](../../packages/hana-math/paper-studio/paper-service.mjs)的 `authorizeProposal` 固定写入 `authorizedBy: 'user'`。部分证明操作固定记录 `creator`。 | `authorized: true` 是调用参数，不能证明 Austin 本人操作。新记录应保留宿主能确认的实际调用者。旧记录保持原样。 |
| Main 换任 | Project 先保存新 Main，Goal 再恢复调度。恢复失败不会撤销已提交的换任。 | 历史停止核验可能拿 Goal 的旧 Main 去匹配 Project 的新 Main，在读到目标 run 之前失败。详见第 4 节。 |

[研究视野设计书第 5、6 节](research-horizons.md)已明确对 Main 平权。[选题交接](../../packages/hana-math/horizons/handoffs.mjs)的 `prepare` 只保存交接稿，`execute` 建项但不启动，`start` 单独启动。分开执行不等于分级审批。这里的 `handoffId` 标识一次选题交接，与同一项目更换 Main 无关。普通 `math_project create` 仍默认启动，除非传入 `startGoal: false`。

## 3. 双方如何管理研究

### 3.1 保留现有入口和真实署名

- Austin 通过 Hana 的普通助手会话或现有页面操作。沿用各入口已有的调用上下文，不要求普通助手再取得一份「代表 Austin」的凭证。记录实际调用者，不从聊天内容推断本人身份。
- Director 同样可用普通助手的项目工具。需要 Director 署名或与 Main 通信时，使用当前绑定。换任或解绑后，旧助手不再以 Director 身份操作，已有的普通助手能力不变。历史署名、任务和回信不转给新任助手。
- Main、Worker、Verifier 和论文角色按各自职责工作。双方都能要求 Main 调整路线或派工，具体派工仍由当前 Main 执行。管理操作不能代替数学核验、引文核验或编译结果。

**项目不属于某个会话。** [向 Main 提问](../../packages/hana-math/horizons/dialogue.mjs)产生的回信任务要回到原请求会话。这不影响在另一会话中提出新问题或管理该项目。

`resume_setup` 核对原建项任务、原 Main 和工作区，不要求调用者回到原聊天。它只处理特定的初始化失败，不用于恢复已有 Goal。

### 3.2 按管理动作补齐差异

| 范围 | 平权目标 |
| --- | --- |
| 项目与 Goal | 双方均可建项、启停、恢复、换 Main、调预算、切换研究模式、配置 Worker、诊断和修复。项目状态相同时，结果不取决于谁创建了项目。 |
| 成果与证明 | 双方均可查阅、发起精炼、审阅、切版、纠错、派生和换代。沿用相同的证明版本、依赖关系和有效性检查。 |
| Paper Studio | 沿用[论文工作室](../../packages/hana-math/paper-studio/paper-tools.mjs)的跨项目入口。双方均可发起起草、修订、审阅、编译及交付。区分稿件交付与向外部投稿。 |
| 研究视野 | 双方均可整理灵感和野望、补充评价、审阅提名、形成候选问题并立项。Director 未绑定或离线时，Austin 仍应能独立完成这些工作。 |
| 应用设置与资源 | 双方均可管理 Hana Math 的业务设置、助手绑定、备份和恢复。Hana 仍管理宿主身份、凭据和资源授权。 |

表中是目标，不是已实现的功能清单。设计书提到的私人批注与现有的推演、独立评价、调查记录含义不同。不能据此假定已有私人批注库、永久删除接口或待开放的旧资料。平权不改变 Hana 私人会话和记忆的归属。

两人同时修改同一对象时，沿用该对象现有的版本检查和操作记录。发生冲突时返回已保存的版本和差异，不按发起人排序。只在确有能力差异时改对应入口，不另设全局审批服务。

## 4. Main 换任与 Goal 恢复

### 4.1 哪份记录回答哪个问题

| 问题 | 依据 |
| --- | --- |
| 谁是当前 Main？ | 以 Project 的 `main` 为准。换任更换项目的 Main 会话，保留原项目、工作区及 Main 角色。`mainRebind` 记录候选和尝试状态，候选不因会话已创建而生效。 |
| 这次换任对应哪个 Goal？ | Project 的 `mainHandoff` 记录 `goalId`、`previousSessionId` 和 `sessionId`。旧会话取自 Goal 快照，新会话取自 Project 刚提交的 Main。`mainRebind.previousSessionId` 则取自换任前的 Project。两处旧会话不一定相同。 |
| 谁负责调度？ | Goal 保存目标、状态、预算、Beat 和调度代次 `generation`。当前格式还保存 `main`，作为上次调度的绑定快照，不能据此覆盖 Project。 |
| 上次停止指向哪些工作？ | `workerStop` 是停止回执。`workerStopScope` 按停止代次固定 `workerId`、`runId`、`complete`。它不保存 Main 绑定版本，也不随 Worker 后来接到的新任务变化。 |

Project 的 `revision` 随项目保存变化。Goal 的 `generation` 随调度变化。两者都不是专用的 Main 绑定版本。原始任务保留自己的会话和执行记录，不给新 Main 重新署名。

### 4.2 为什么旧 run 已结清，恢复仍可能失败

1. `math_goal` 的 `resume` 带 `newMain: true` 时，[`resumeWithNewMain`](../../packages/hana-math/project-service.mjs)先暂停活动 Goal，保存候选，再把 `main` 和 `mainHandoff` 一起写入 Project。之后才调用 `goals.resume`。普通 `resume` 不创建 Main。
2. [App 启动](../../packages/hana-math/index.js)启用 `deferHistoricalWork`。按需加载的旧 Goal 进入历史恢复路径。[`resumeGoal`](../../packages/hana-math/main-control-service.mjs)可通过 `acceptMainRebind` 接受合法交接，但在更新 Goal 的 `main` 快照前还要核验历史停止结果。
3. 当 `workerStop.state` 为 `requested` 且 `cleanupPending` 为 `true` 时，回执本身不足以证明结清。恢复需要按原停止范围复查。`workerStopReconciliation` 传入的仍是 Goal 的旧 Main。Project 的 `observeWorkerStopScope` 却要求传入的 Main 与现任一致。
4. 若绑定不符，观察器在逐项查询 run 之前抛出 `WORKER_STOP_PROJECT_CHANGED`。上层把观察失败记为 `unknown`，原因为 `WORKER_STOP_OBSERVATION_FAILED`。历史恢复最终可报 `MAIN_CONTROL_WORKER_STOP_UNCONFIRMED`。独立的 `reconcile_runs` 检查仍可能显示所有目标都已结清。

**合成对照结果。** 在 `48e292b` 上使用[项目服务夹具](../../tests/helpers/project-service-fixture.mjs)运行实际 Project 和 Goal 服务。夹具模拟 Host、Worker 和 Core，并提供 Main 空闲状态（`recoveryIdle: true`）。三名 Worker 各运行一次。第 2 代停止后，三个 run 均已结清。恢复再暂停，Goal 进入第 4 代。历史组在此时关闭服务，再以 `deferHistoricalWork: true` 重开。

| 按历史 Goal 加载 | 原回执 `cleanupPending` | 本次换 Main | 恢复结果 |
| --- | --- | --- | --- |
| 是 | `true` | 是 | 失败。Project 已换任，Goal 留在第 4 代。再次普通 `resume` 仍报 `MAIN_CONTROL_WORKER_STOP_UNCONFIRMED`。 |
| 是 | `false` | 是 | 成功。原回执已确认清理，不需要通过旧范围再次证明结清。 |
| 是 | `true` | 否 | 成功。观察器能用同一 Main 核对旧目标。 |
| 否 | `true` | 是 | 成功。同进程换任不经过同一历史恢复分支。 |

三组成功用例都进入第 5 代。仅凭 Project 和 Goal 保存的会话 ID 不同，无法判定故障。诊断还要看历史加载状态、停止回执、停止范围和恢复实际返回的错误。

### 4.3 修复方案

1. **先核对交接。** 读取 Project 当前绑定和 Goal 快照。两者会话不同时，按 `acceptMainRebind` 核对同一项目、同一 `goalId`、前后会话和工作区。区分未提交候选与已提交的新 Main。只读预检不调用会同步工具并保存 Project 的 `getMainBinding`。
2. **分开核对现任和旧任务。** 用已确认的现任绑定检查 Project 在观察期间是否变化。用原停止回执及其范围核对目标归属和[实际结清状态](../../packages/hana-math/worker-stop-reconciliation.mjs)。停止代次与停止回执对应，不要求等于当前调度代次。不能用 `lastRun` 替换旧目标，也不靠重写旧回执消除 `unknown`。
3. **按场景恢复。** 进程内暂停不停止正在工作的 Worker，也不等旧 Main 的模型回合结束。重启后的历史恢复仍由 `recoveryReadiness` 核对项目、会话与相关运行记录。原停止范围已结清不代表其他工作都已就绪。若仍有阻塞，报告具体目标和原因。
4. **沿用已提交的 Main。** Project 保存新绑定和交接记录是换任的唯一生效点。恢复时更新 Goal 的调度快照、订阅和定时器。旧 Main 不能再派工，旧 Beat 不触发新一轮调度。已受理的 Worker 结果仍按原任务结算。换任不改变研究模式或 Worker 配置。未另传 `maxAutomaticContinues` 时，换任或历史恢复保留预算及已用额度。
5. **分开报告结果。** 分别记录换任是否提交、Goal 是否恢复、宿主是否受理唤醒。`active` 不证明消息已送达，`accepted` 不证明 Main 已执行。结果不明时先核对原请求，不重复派工。

当前 `newMain: true` 是一次换任请求，不是幂等重试。若 Project 已提交新绑定但 Goal 尚未恢复，修复后应由普通 `resume` 接续，不再次请求换任。候选创建结果不明时先核对 `mainRebind` 和宿主会话。不要用重复暂停、重建 Main 或强行修改 Goal 文件绕过历史核验。

### 4.4 4010 的验收场景

按 4010 的历史诊断，项目已保存钻研攻坚模式，Project 指向新 Main `sess_0mxo45ho7_…`，Goal 快照仍指向旧 Main `sess_0mxnjele3_…`。第 15 代 Goal 暂停，第 12 代停止范围内的三个 run 在独立检查中均已结清。本次没有复查真实项目。

第 4.2 节验证了同类故障，未证明 4010 的唯一成因。真实恢复前再读取交接记录、历史加载状态、停止回执和三个目标。若证据吻合，验收要求如下：

- 复用已提交的新 Main，不创建第三个 Main。保留同一 `goalId`、预算及已用额度、钻研攻坚模式和三名 Worker 的配置。
- 只恢复一套调度。检查新 Main 的唤醒回执及后续行为，确认旧 Main 不能继续派工。原停止回执、Fact、证明版本、稿件和引用关系不变。
- 若交接记录不符或目标尚未结清，说明具体差异。不能仅凭三个 run 的检查结果宣告恢复成功。

## 5. 实施次序与验收

| 阶段 | 工作和通过条件 |
| --- | --- |
| P0 固定复现 | 将第 4.2 节的四组临时对照纳入[换任测试](../../tests/project-service.test.mjs)和[重启恢复测试](../../tests/main-goal-worker-integration.test.mjs)。使用真实 Project 停止观察器。修复前只有第一组复现故障，修复后四组都应恢复。 |
| P1 修复交接 | 验证第 4 节的恢复路径。覆盖在途 Worker、旧范围内新旧 run 的区分、证据缺失、提交前后中断、重启续办、重复请求、旧事件和唤醒结果不明。此阶段可独立交付。 |
| P2 补齐管理入口 | 先处理研究模式的原会话限制。用相同项目状态对照原会话、另一普通助手会话和 Director。既有跨会话操作保持可用，内部角色仍按职责执行。 |
| P3 核对全域平权 | 逐项核对第 3 节，覆盖解绑、换任、离线、自主活动及并发修改。分别记录可直接完成、缺少入口和受宿主能力影响的动作。同步更新相关工具、页面、测试及说明。 |
| P4 验收 | 用匹配的官方 SDK 和隔离 Host 验证加载与运行。合成回归、真实助手协作、安装切换、4010 现场恢复分别记录。页面加载通过不能替代真实消息投递和项目恢复。 |

交接只处理目标项目的运行状态。不批量改写旧项目，不迁移或清理研究成果。
