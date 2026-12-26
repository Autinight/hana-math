# 软件测试基线与交付验证

[本次交付验证](#本次交付验证) · [全局架构复核](#全局架构复核) · [路线图第六节](roadmap.md#6-清理和重建测试体系) · [Node 未通过明细（TSV）](test-baseline-node.tsv) · [测试退役与替代](#63-测试退役与替代) · [验收场景](checklist.md#软件回归)

## 本次交付验证

**2026-12-26，Hana Math 2.0.25，macOS Apple Silicon。** [路线图](roadmap.md)的 21 项整改已完成。版本包含[项目控制权限](architecture/projects.md#等待暂停还是停止)调整和 [Main 项目笔记说明](prompts/objective.md#tool-project_notes)更新。所有项目和文档样本均为合成数据。

| 验证范围 | 结果 |
|---|---|
| [软件回归](development.md#按改动选择验证) | Node 26.13.1、官方 SDK 1.6.74-beta，`npm test` 的 174 个文件共 3,555 项通过。开发环境与解压后的 Python 3.12.14 和 Core 分别跑完 267 项，均为 261 通过、6 项限 Windows。独立[行为回放](../engine/tests/research_behavior_gate.py)通过。 |
| [工具与样例](prompts/checks.md#从工作树复查) | 61 个入口、217 个动作与注册结果一致，262 条样例通过。包内 34 个研究工具、77 条合法输入通过参数校验。Main 的 `stop` 和 `resume` 被宿主参数校验拒绝，8 条非法或越权输入在业务分发前被拒绝。 |
| [三人项目](../tests/main-goal-worker-integration.test.mjs) | 脚本化角色接真实 Core。Main 无法停止、强制停止或恢复项目。模拟 Director 和普通助手交替停止、恢复，同一 Goal 每次只唤醒一次，结清后余额 4 点。 |
| [项目笔记](prompts/calls.md#t60-main_project_notes)与结题 | 包内 Main 描述与源稿一致。按样例写入并局部修订后，Leader、Worker 和换任后的 Main 读到同一份内容。两条路径均完成换证、撤证和论文来源回读，独立成果闭包固定 5 个节点，原题证明固定 3 个。 |
| Electron 45.2.1 | 解压后检查宽窄窗口、明暗主题、看板和论文工作室及研究视野布局，看板交互通过 35 个检查点。匹配 SDK 的开发副本另跑 `npm run test:visual`，设置页通过 35 项。 |

**离线包。** 官方打包器生成 `app-hana-math-2.0.25.zip`，发布者 Autinight，15,934,627 字节。SHA-256 为 `db588d504c6becf402eb2b0f677b5ea5eb3f2cbd2a9218be8d2d5f27fe845519`。[成品检查](checklist.md#macos-离线包)核对 1,034 个清单条目的内容、大小及权限和 502 份源码与资源，另查引擎许可与两份来源记录。与 2.0.24 相比，529 个运行时依赖文件逐字节相同，应用权限及网络范围不变。包内 Python 通过固定诊断的 5 项检查。

**隔离 Host。** 1.6.74-beta 直接验证 ZIP，后端装载成功，六页均为 HTTP 200，SDK 握手通过。静态检查 0 错误，保留 `DYNAMIC_DEPENDENCIES_NOT_PROVEN` 告警，动态资源仅验证实际加载的路径。

- 两种预览均能绑定文档、上报状态并在撤权后拒绝访问。实时看板示例正常。快照页上报 `MATH_SNAPSHOT_UNREADABLE`。单独诊断确认该隔离宿主对 `hana.document.read` 返回 `SMOKE_CAPABILITY_UNAVAILABLE`。
- 另在 Electron 中运行解压后的预览页和随包 SDK，用合成读取响应显示 2 条事实与 1 条边，核对状态、取样时间和错误提示隐藏。真实宿主的快照读取仍未验证。
- 本次未安装或发布应用，未接入真实模型、研究数据、在线引文核验或用户宿主的原生执行授权。运行时按本地清单核验，原始下载地址和压缩包校验值缺失，第三方许可清单完整性未确认。

## 2.0.24 软件测试失败基线

**2026-12-25，清理前。两套回归均未通过。** 以下记录当时的既有失败。复测时按文件、用例名、失败类型和错误码比对；同名子测试保留出现次数。总数减少不代表修复，先核实是否还有用例因加载失败、超时或前置拒绝而未触达目标。

下列基线的行号均指 2026-12-25 的检出。链接指向现行文件，整改结束时的结果见[收尾回归](#64-收尾回归)，最新包见[本次交付验证](#本次交付验证)。

## 实测结果

| 范围 | 报告条目 | 通过 | 失败（不含超时） | 超时 | 跳过 |
|---|---:|---:|---:|---:|---:|
| Node 主跑，176 个文件 | 3,052 | 2,648 | 398 | 5 | 1 |
| Node 补测，仅主跑未返回部分 | 500 | 300 | 173 | 27 | 0 |
| Node 合并观察，非单次跑分 | 3,552 | 2,948 | 571 | 32 | 1 |
| Python 全量 | 268 | 257 | 4 | 0 | 7 |

- Node 主跑退出码 1，用时 271.343 秒。TAP 的 `cancelled` 全部为 `testTimeoutFailure`，没有其他取消或 TODO。主跑和补测时限不同，**新增的 27 次超时不能当作 120 秒超时**。
- Node 合并后，69 个文件有失败或超时。571 条失败包括 557 条 `testCodeFailure`、7 条未处理的 Promise 拒绝、4 条子测试失败的父级汇总和 3 条文件加载失败，不代表 571 个独立缺陷。明细含上述失败、32 条超时和 1 条跳过，共 604 行数据；`primary` 为主跑，`supplement` 只记补测新增项。
- Python 退出码 1，`unittest` 用时 33.057 秒。2 项断言失败、2 项运行异常，除 7 项跳过外无未执行项。

## Node：中断、补测和未执行项

主跑按文件并发执行。下列 4 个文件各运行 240 秒后仍未完成，单独终止其测试子进程，保留已输出的结果。随后分别补跑整文件，均正常输出 TAP 汇总并以 1 退出。按原顺序核对名称、层级、结果类型和失败位置，重叠的 172 条只取主跑结果。

| 文件（相对 `tests/`，省略 `.test.mjs`） | 主跑已报告 | 补跑全文件 | 新增通过 | 新增失败 | 新增超时 | 主跑 120 秒超时位置 |
|---|---:|---:|---:|---:|---:|---|
| project-core-access | 51 | 58 | 0 | 1 | 6 | [546](../tests/project-core-access.test.mjs)，等待 Core 进入执行 |
| project-service | 31 | 115 | 56 | 27 | 1 | [457](../tests/project-service.test.mjs)，主队列写入失败场景 |
| research-runtime | 28 | 30 | 1 | 0 | 1 | [245](../tests/research-runtime.test.mjs)，等待迟到的启动回执 |
| research-service | 62 | 469 | 243 | 145 | 19 | [1250](../tests/research-service.test.mjs)，工作中优雅停止 |

主跑另有 [dashboard-terminal-events:215](../tests/dashboard-terminal-events.test.mjs) 触发用例自设的 5 秒时限。补测新增超时中 25 条为 5 秒、2 条为 15 秒。短时限用于定位等待点，不改测试源文件，不替代后续正常时限回归。

| 加载失败的文件 | 未进入的顶层测试 | 直接原因 |
|---|---:|---|
| `handoff-commit.test.mjs` | 2 | 导入 `recordHandoff`，模块不再导出该名称。此处为基线原名，后续取舍见[旧交卷事件链](unreachable-branches.md#b4-旧交卷事件链)。 |
| [horizons-integrity](../tests/horizons-integrity.test.mjs) | 4 | 模块初始化时运行 Python 合成夹具，`extract_closure` 拒绝空目标陈述。 |
| [project-references](../tests/project-references.test.mjs) | 4 | 导入 `REFERENCE_GRAPH_AUTHORITY`，模块不再导出该名称。 |

这 10 条测试定义未执行，**不再加进 TAP 条目总数**。另有 [main-goal-worker-integration:2094](../tests/main-goal-worker-integration.test.mjs) 因缺少匹配的本地 Pi 发行版而跳过。

### 复查优先级

以下为可复查的聚集点，不把相同错误码推定为同一根因。

1. **先恢复能进入被测行为的入口。** `MAIN_CONTROL_INVALID_INPUT` 共 87 条。例如 [Main 夹具](../tests/main-control-service.test.mjs)仍传 `maxAutomaticContinues`，[start](../packages/hana-math/main-control-service.mjs) 未接收该字段。另有 6 条 `APP_HOST_ERROR` 明示 [夹具工具清单](../tests/helpers/project-service-fixture.mjs)缺少 `refiner_fact_graph`。
2. **再处理等待点。** `RESEARCH_RUNTIME_UNREGISTERED_OPERATION` 共 21 条，`PROJECT_CORE_FORBIDDEN_OPERATION` 共 6 条。[项目 Core](../tests/project-core-access.test.mjs) 和[运行时](../tests/research-runtime.test.mjs)用 `gm_add` 触发异步门闩，但它不在 [App 操作清单](../packages/hana-math/runtime/core-protocol.mjs)中。先核实请求是否已提前失败，再判断超时是否反映产品阻塞。
3. **单独核对证明目标合同。** 16 条 `PROOF_TARGET_COVERAGE_UNVERIFIED` 报告目标不匹配原题。不要为了让夹具通过而放宽覆盖判定。Python 空目标失败见下表。

合并后失败最多的文件（不含超时）：`research-service` 163、`refiner-orchestration` 54、`main-control-service` 50、`project-service` 32、`research-tools` 28。

## Python：失败与跳过

| 位置 | 类型 | 实际结果 |
|---|---|---|
| [test_objective_graph.py:217](../engine/tests/test_objective_graph.py) | 断言失败 | `invalidProofs` 两项多出 `cause`，值分别为 `fact_revoked`、`premise_lost`。 |
| [test_proof_artifact.py:260](../engine/tests/test_proof_artifact.py) | 断言失败 | 用例期望从单根推导目标；返回 `invalid_request`，要求非空 `targetStatement`。 |
| [test_proof_artifact.py:174](../engine/tests/test_proof_artifact.py) | 异常 | 首次提取在 [proof_artifact.py:499](../engine/src/hana_math_engine/proof_artifact.py) 抛出 `ProofArtifactError`，目标必须为非空且不超过 256 KiB 的 UTF-8 文本。 |
| [test_proof_fact_evidence.py:68](../engine/tests/test_proof_fact_evidence.py) | 异常 | `self.extract()['result']` 抛出 `KeyError`。第 46 行传入空目标，但日志未打印底层响应，原因待核实。 |

[看板记忆](../engine/tests/test_dashboard_memory.py) 1 项未提供 `HANA_TEST_DANUS_REPO`，未引入真实项目数据。[Windows I/O](../engine/tests/test_windows_io.py) 6 项要求真实 Windows API 与 NTFS，覆盖原子写入、链接与路径、文件锁、重定位和日志校验；本次 macOS 未验证。

## 旧名称：按用途分类

扫描 `tests/*.test.mjs`，只计顶层文件，每行最多计一次。下面两组共命中 **45 个不同文件**，与运行失败名单是两种统计。一个文件可同时承担多项职责。下表省略 `.test.mjs`；“公开”含工具注册、角色选择、参数、提示和回执，“内部”含 Core 请求和协议夹具。拒绝反例包括角色不可见、越权和非法选择器，不等于要重新开放旧名。

```sh
rg -n '\b(gm_(add|search|recent|get)|math_((timed|branch|local)_memory|(worker|branch)_context|timed_subgoal|subgoal(_read)?))\b' tests/*.test.mjs
rg -n '\b(objective_fact_(get|search|submit|prune|revoke)|objective_reference_read|main_material_read)\b' tests/*.test.mjs
```

### 记忆、上下文与子目标：35 文件，393 行

| 用途 | 文件 |
|---|---|
| 公开调用或展示 | `research-tools`、`research-integration`、`flat-action-fields`、`tool-normalizer`、`tool-ui-summary`、`profile`、`proof-refinement-phase4` |
| 公开调用及拒绝反例 | `research-sessions`、`refiner-orchestration` |
| 公开与内部操作 | `complete-read-pages`、`project-references`、`dashboard-terminal-events` |
| 公开、内部及拒绝反例 | `research-bindings`、`worker-context`、`memory-phase1`、`subgoal-phase2d`、`phase3-ownership-and-tool-matrix`、`paper-studio-tools`、`proof-refinement-e2e-integration` |
| 以上三类兼有历史输入 | `research-service`：[持久化在途写入](../tests/research-service.test.mjs)与[角色隔离](../tests/research-service.test.mjs)不能按正向调用处理。 |
| 内部操作或模拟数据 | `paper-studio-dashboard`、`paper-studio-integration`、`paper-studio-read-query`、`paper-studio-store-and-reader`、`proof-refinement-2c`、`research-runtime`、`research-owned-exchange`、`research-dashboard-busy-frame`、`runtime-rejection` |
| 内部操作及拒绝反例 | `phase5-wave5c-stability`、`proof-refinement-2b`、`project-core-access`、`research-read-frame` |
| 拒绝反例 | `project-create-goal`、`managed-read-owner` |

例如论文与引用读取的 `gm_get` 可以是另一工具的 `action`，不等于注册了同名工具。历史快照的子目标字段也不在上述正则中。对照[现行限时工具](../packages/hana-math/research-bindings.mjs)和[历史读取场景](../tests/dashboard-phase2e.test.mjs)分别判断。

### 早期 Objective 名称：18 文件，71 行

路线图原数 14 可用较窄的 `\bobjective_fact_(get|search|submit|prune)\b` 复现，但没有原检索命令可证明口径相同。本次纳入撤销、引用和材料读取，以[历史选择](../packages/hana-math/project-main-session.mjs)和[现行工具](../packages/hana-math/objective-tools.mjs)为准。`objective_fact_graph` 是现用 Core 操作，不单独算早期公开别名。

| 用途 | 文件 |
|---|---|
| 公开名称、工具选择或提示 | `research-tools`、`proof-refinement-e2e-integration`、`project-create-goal` |
| 公开名称及拒绝反例 | `refiner-orchestration`、`phase3-ownership-and-tool-matrix` |
| 公开提示、服务调用及拒绝反例 | `revocation-precedence-phase0` |
| 直接调用服务，需核对调用名 | `project-entry`、`project-succession-phase3`、`project-references` |
| 服务调用和内部操作 | `managed-read-owner`；`project-service` 另含历史未决记录及拒绝反例。 |
| 历史选择输入 | `project-main-session` 的 `legacy203` 用于升级验证，保留旧名。 |
| 拒绝反例 | `contract-budget-and-hygiene`、`research-service` |
| 内部 Core 操作 | `global-audit-scheme-a`、`proof-artifact-pins`、`over-defensive-unit3` |
| 非调用 | `over-defensive-unit2` 的 `workerTools` 局部声明未被引用。 |

[同一用例](../tests/managed-read-owner.test.mjs)中，服务调用应核对 `fact_prune`，底层请求仍是 `objective_fact_prune`。[服务入口](../packages/hana-math/project/main-tools.mjs)先校验操作名再查身份；若用旧名验证越权，可能在到达权限检查前就失败。保留[拒绝旧裸名的反例](../tests/objective-tools.test.mjs)。

## 复核环境与命令

macOS arm64，Node 26.13.1（项目选择器，Hana Server 1.6.74-beta），Python 3.12.14。工作树基于 `960cc8a6275e8fda99a0f29d57e2b67d894d50bd`，含未提交修改，不能只检出该提交复现。下列受版本控制的输入在主跑前、补测后摘要一致：`55c1ad01d2696587b6708754d8a7c961c12c146815d672757e35051fe4133742`。摘要不含本机 SDK 和其他未跟踪文件。

```sh
git ls-files -z -- engine/src engine/tests packages/hana-math tests scripts/test.mjs package.json package-lock.json | xargs -0 shasum -a 256 | shasum -a 256
npm test -- --test-reporter=tap --test-timeout=120000
(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests -v)
NODE26=$(node --input-type=module -e 'import {selectNode} from "./scripts/test.mjs"; console.log(selectNode())')
# 仅对中断文件分别补测；FILE 取上表文件名，不含扩展名。
"$NODE26" --test --test-timeout=5000 --test-reporter=tap "tests/$FILE.test.mjs"
```

`--test-timeout` 是单用例默认值，不会自动施加文件时限。本次只对上表 4 个长时间未结束的主跑子进程另设 240 秒上限，补测每个文件外限 210 秒，均在限内结束。仅使用软件夹具与测试调用的 Core，未做隔离 Host、模型实测、安装或发布。

## 6.2 现行入口与替代覆盖

2026-12-26 在第三章复核后的工作树上复测。下表只改变后续验收路径，前面的 6.1 统计保留原样。

| 旧假设 | 接替它的检查 |
|---|---|
| 限时 Main 用专用工具派工，Worker 通过旧记忆、子目标或上下文工具取材料 | [注册与参数](../tests/research-tools.test.mjs)、[真实轮次](../tests/research-service.test.mjs)和[材料](../tests/worker-context.test.mjs)从 Main 最终文本写入任务，逐轮核对工作区回执和原文，改写、跨目录和旧工具调用均拒绝。将重复的限时 Host 模拟合并进首次绑定与派工场景。 |
| 旧公开名等同于服务操作或 Python 操作 | [角色矩阵](../tests/phase3-ownership-and-tool-matrix.test.mjs)、[选择](../tests/research-sessions.test.mjs)、[配置](../tests/profile.test.mjs)、[绑定](../tests/research-bindings.test.mjs)与[项目入口](../tests/project-entry.test.mjs)分别检查公开选择、实际开关、调用者和授权后的分发。首发不能借用下一轮选择。旧名保留作拒绝反例。 |
| 对已退役写操作挨个注入同一故障 | [合成 Host 接真实 Core](../tests/research-integration.test.mjs)和研究服务改用 `fact_submit`、`fact_get`、`fact_search`。保留撤权后禁止交付、未明写入不能放行、明确拒绝后可重试和完整原文分页。预检失败也须核对摘要和回执格式。 |
| 预先终结的任务等同于本次结算 | 研究服务分别验证历史可读与实时观察。只有本轮取得根任务和 Core 任务的结算回执才报告实时结束。无回执、回执矛盾和重启只读分别核对。 |

Node 26.13.1 定向运行 `research-{tools,bindings,service,integration,sessions}`、`worker-{selection,context}`、`project-entry`、`objective-tools`、`profile`、`flat-action-fields` 和 `phase3-ownership-and-tool-matrix`，943 项通过。按 6.1 两组时限复测，全量从 3,155 通过、375 失败、25 超时、1 跳过变为 3,368 通过、173 失败、11 超时、1 跳过。未新增失败场景。`research-runtime` 的目录容量用例从超时变成旧操作被拒绝，待运行时阶段处理。此处 Host、模型均为合成夹具。

4.2 移除已经下线的参考项目图谱权限符号和旧记忆入口用例。[挂载测试](../tests/project-references.test.mjs)从现任 Main 走 `math_reference_read`，覆盖并发增删和撤销立即生效。[真实 Core](../tests/objective-references.test.mjs)覆盖固定来源、角色、证明分页及跨挂载拒绝。Goal 的旧续跑预算已无写入者，[调度测试](../tests/main-control-service.test.mjs)改查定时节拍、事件只投一次、暂停、迟到和未明回执；历史计数不产生权限。

## 4.3 等待点及回执

2026-12-26，`npm test` 使用 Node 26.13.1 的测试报告器运行，首次无需按文件拆跑。3,534 项通过，20 项失败，无超时、跳过或取消。两项新增失败修正后连同项目访问层单跑 79 项全过。其余 18 项分布在 Horizons、论文来源和旧记忆、子目标合同，留给 4.4、5 和 6.3。统计包含文件加载失败，前后用例数会变化。

- [项目控制](../tests/project-core-access.test.mjs)、[运行桥](../tests/research-runtime.test.mjs)和[拒绝诊断](../tests/runtime-rejection.test.mjs)改用现役写入、搜索及分页对照操作。危险参数、资源不确定性与任务结算仍单独验证。
- [明确拒绝](../tests/over-defensive-unit3.test.mjs)用 SDK 的 `APP_CAPABILITY_DENIED` 模拟。`APP_HOST_ERROR` 是兜底码，不能证明任务未创建。[丢回执测试](../tests/project-core-access.test.mjs)覆盖无法核对和可核对两条路径。
- [精炼撤证](../tests/global-audit-scheme-a.test.mjs)替身补齐 `invalidProofs`。[真实 Core 回归](../tests/proof-refinement-3a-3b.test.mjs)区分撤回陈述和失去证明的结论。[派生换证](../tests/project-succession-phase3.test.mjs)还核对原件被改、被撤和仍可用的情形。

## 4.4 共享规则与来源读取

2026-12-26，Node 26.13.1 执行 `node --test tests/{horizons-*,paper-*,permission-writes,phase3-ownership-and-tool-matrix}.test.mjs`，294 项通过。逐项比较改动前后五个研究视野工具的名称、说明及参数，结果相同。官方 SDK 与隔离 Host 1.6.74-beta 后端加载、六页握手通过。静态检查仍提示动态依赖无法穷举。

- [在线归档](../tests/horizons-archive.test.mjs)和[导入](../tests/horizons-transfer.test.mjs)覆盖成对引用、上限、畸形数据、历史来源和备份校验和。[派生交接](../tests/horizons-project-bridge.test.mjs)按完整回执核对建项后未授权、未启动的状态。
- [论文读回](../tests/paper-studio-read-query.test.mjs)通过真实 Python Core 读取 Objective 图、单条和批量 Fact，核对前件、缺失项、跨项目拒绝与项目笔记。[角色隔离](../tests/paper-studio-tools.test.mjs)改用 `project_docs` 和 `glossary` 验证非证明资料的权限和标记。论文端已退役的全局记忆和子目标动作不再用假分发器模拟。

## 6.3 测试退役与替代

按文件、测试名和同名次数对照本轮 6.2 开始前的工作树。旧交卷和全量启动在这之前已经退役，分别查 [B4 用例表](unreachable-branches.md#b4-旧交卷事件链)、[按需加载](unreachable-branches.md#c1-全量历史加载路线图第-2-节)和[启动回归](architecture/runtime.md#启动回归)。旧名只在拒绝反例、历史记录和仍支持的内部接口中保留。以下按同一风险合并记录。

| 旧合同或重复排列 | 现在如何发现同类错误 |
|---|---|
| 旧公开名、限时派工、Worker 私人笔记和手写上下文 | [6.2 入口表](#62-现行入口与替代覆盖)覆盖角色矩阵、参数和会话绑定。[同一任务](../tests/worker-context.test.mjs)核对文件和读者，审稿反馈只读本次送审的报告。限时 Main 读回新登记 Fact，不能代 Worker 提交或在限时项目撤证。 |
| Goal 续跑预算、旧换任资格和任务枚举 | [调度](../tests/main-control-service.test.mjs)检查旧字段不能复活计数器、事件投递一次、暂停和审计节拍。[换任](../tests/project-service.test.mjs)按原发送编号判断未知回执，重启不能自动重发。[看板](../tests/dashboard-monitor-project.test.mjs)核对停止时撤销读取。 |
| `memory-phase1` 的三组注册、角色和贯通场景 | App 已无全局记忆工具。[项目访问](../tests/project-core-access.test.mjs)验证调用在建任务前被拒。[Core 记忆测试](../engine/tests/test_memory_phase1.py)保留搜索、分页、跨域拒绝及核验折叠。[公开检索](../tests/research-tools.test.mjs)用真实 Core 检查长陈述、128 条结果及低分命中，[实际轮次](../tests/research-integration.test.mjs)检查读回、撤权和版本变化。 |
| `subgoal-phase2d` 的工具表、限时导航和两组全局记忆写入拒绝 | 手动创建、委派和撤销子目标已退出 App。[历史图](../engine/tests/test_graph_nav_phase2c.py)和[撤销联动](../engine/tests/test_subgoal_phase2a.py)保留读取和重开。两条 `gm_add` 并写已无法从此入口发起。[Core 拒绝](../engine/tests/test_prepublication_refusal.py)核对原锁、已结束日志与重放。[研究运行](../tests/research-service.test.mjs)验证重复送审拒绝和未明写入保留，[真实登记](../tests/main-goal-worker-integration.test.mjs)检查超限不发布、不重放、核验报告仍可读。 |
| 分页选择旧子目标或全局记忆，论文替身返回空数组 | [续读](../tests/complete-read-pages.test.mjs)改查挂载变更、读者变化、撤挂、原题、结题编号和最后一层 32 KiB 上限。论文来源、旧参考权限、登记回执与显式拒绝的去留见上面的 4.2–4.4。 |
| Python 内部上下文、子目标和旧合并分发 | 按 [13 个操作](../engine/CONTRACTS.md#dispatch-retirement-scope)核对。六条旧上下文、六条手动子目标和九条旧合并用例的替代范围见[历史子目标](unreachable-branches.md#旧上下文和历史子目标)与[固定闭包](unreachable-branches.md#旧子项目与固定闭包)。[失效范围对照](../tests/phase3-ownership-and-tool-matrix.test.mjs)从正式 dispatch 读取。 |
| 默认把单一根当作目标、撤掉证明就等同于撤掉陈述 | [目标](../engine/tests/test_proof_artifact.py)检查缺失目标在开目录前被拒，显式原题进入哈希。[证据](../engine/tests/test_proof_fact_evidence.py)单独核对长结论。[证明图](../engine/tests/test_objective_graph.py)分别检查撤销原因、需要先切换的证明、下游失证与补证。 |
| 看板逐字段对照包含已退役的 `plan` 频道 | [Python](../engine/tests/test_dashboard_memory.py)和[Node](../tests/dashboard-project-overview.test.mjs)共用固定版本 Danus 的对照结果。先确认旧频道计数为零，再比现役字段与顺序。另用历史文件确认 `plan` 不再被读取。 |

2026-12-26，Node 26.13.1 执行 `npm test`，用报告器核对 174 个文件，3,551 项全通过。与 6.2 开始前的 3,556 条记录对照，同名保留 3,487 条，其中原通过 3,146 条、未通过 340 条、跳过的离线 Pi 1 条。其余旧记录 69 条（含两个文件加载失败），新记录 64 条，含改名、合并和恢复执行的场景。没有把移除的记录计作修复。

首次复跑的四个问题均已定位。两处对照统一使用上述 Core 分发和 Danus 频道规则。换任在“发送未明”写入原回执后查询状态，避免跨状态读取。待机理由可能唤醒同伴，等该轮结束再核对解散后的余额。后两例在隔离副本重复 36 和 24 次，全过。保留原时限、过期读取拒绝和未结清不退点。

Python 3.12.14 执行 `unittest discover -s tests`，252 项中 246 通过，6 项仅适用于 Windows。原来 2 个失败与 2 个异常已消除。与 268 项起点按函数名对照，23 个旧名、7 个新名，差异集中在上表的 21 个旧入口用例、看板与目标。改用共享对照后单独复测看板 5 项通过。

## 6.4 收尾回归

2026-12-26，macOS arm64，Hana Math 2.0.24。全程使用合成项目。开发树保留本机 SDK。另建临时副本，使用同一发行版的 Server 和 `@hana/app-sdk` 1.6.74-beta，含页面 SDK、根目录图标和看板示例。首次副本缺两份仓库资源，3 项读取失败。补齐后整组重跑。

| 验证 | 结果 |
|---|---|
| Node 26.13.1，`npm test` | 匹配 SDK 的 174 个文件、3,551 项通过，零失败、超时、跳过和取消。设置 `HANA_SERVER_ROOT` 验证离线 Pi 请求，`HANA_TEST_DANUS_REPO` 用于固定版本对照。 |
| Python 3.12.14，[全量命令](development.md#按改动选择验证)和[行为回放](../engine/tests/research_behavior_gate.py) | 267 项中 261 通过，6 项限真实 Windows。额外回放 1 项通过。原先独立的 [15 项 Core 冒烟](../engine/tests/test_core.py)改用 `unittest` 的 `load_tests`，保留直接运行，陈述检查保留换行和内部标题。 |
| [参数与提示词](prompts/checks.md#从工作树复查) | 官方离线校验 34 个研究工具与 79 条样例通过。8 条非法或越界输入未进入服务。提示词同步和 48 个文档检查通过。 |
| [隔离 Host](checklist.md#隔离验证) | `validate-app.mjs --dir … --smoke --json` 后端已装载。研究看板、论文工作室、研究视野、快照、实时预览、设置均返回 200 且完成 SDK 握手。静态检查仍提示动态依赖无法穷举。 |
| Electron 45.2.1 隔离窗口 | [看板与论文](../tests/dashboard-layout.cjs)、[视野](../tests/horizons-ui-layout.cjs)的 1200 和 390 像素窗口、明暗主题通过。[看板 DOM](../tests/workspace-monitor-dom.cjs)五种模式共 35 个检查点通过。[设置页](../tests/visual-smoke.cjs)35 项通过。已对齐来源代际与现役编号，固定角色 3 名，限时 Worker 预设独立显示。 |

### 连续场景

用[双人集成夹具](../tests/main-goal-worker-integration.test.mjs)在隔离副本临时串联[验收清单](checklist.md#合成项目)。App 服务和 Python Core 实际执行，Host 事件、身份、模型回合与核验结论由夹具提供。临时串联不计入上表。

- 两次完整流程均先拒绝未授权、超额派工。Iris、Rowan 按同一原题和各自指导工作，待机仍占点。8 次独立送审含 1 次退稿、6 条 Fact、1 份备选证明。前件按原文读回，Verifier 读证明被拒。Leader 交接后旧成员写入被拒，两人均收到修订。换任后旧 Main 被拒。Iris 经 A → B → A 使用新运行，旧停止与指导无效。撤回、解散、重复停止后余额为 3、4、4。
- 先固定论文，再将 D 的前件由 B、C 改为 A。E 的活跃闭包由 4 项变成 3 项，F 仍依赖 C。重开旧稿逐项相同。C 单独归档被拒。归档 B 后，从固定版本按号读取不会激活节点。撤掉 D 的旧证后，恢复 B 不会复活该证明。旧稿仍可追溯且有效性为失效。
- 双分支与完整原题分别结题。前者是独立成果，后者取得目标覆盖。新论文分别读回 5、3 个节点，各节点原文和证明编号均与固定成果一致。
- 另起一组，Sage 在 B 工作，A 等核验和在途消息处理完后只发送一次名单与占点。停止先记录待结算，处理完原来的 3 个运行后确认同一代次已结清。重放停止仍有 4 点。

## 全局架构复核

2026-12-26，2.0.24。路线图 21 项完成。以下增量以开始 6.2 时的工作树为准，包含第 4、5 节及收尾修正。第 1 至 3 节的本地改动已在起点内。前文各阶段数字保留作对照。

### 状态与依赖

- [运行存储](architecture/research.md#运行状态归属)串行写 `run.json`。启动许可只属于本次运行。重启只能对账，历史加载不能再启动。项目自己的[记录、授权与看板](architecture/projects.md)分别负责写入、准入和展示，页面选择不产生授权。
- [Core 访问](architecture/runtime.md)把四处临时访问队列合为一份实现，调用方各自限定操作和身份。Main 的持久队列仍负责跨重启对账。Python 单独检查请求、作用域和写入日志。[固定成果](architecture/proofs.md#成果版本与当前有效性)与当前指针分开，论文和研究视野沿用创建时固定的版本。
- 对 App 自有 JS 的静态相对导入建图，模块 185 → 221，未发现循环依赖。下列数字只计直接导入的本地绑定，排除转导出、SDK 和第三方代码。项目服务 78 → 44，工作区看板 59 → 5，研究工具 40 → 35，运行桥 18 → 14。研究服务 18 → 24、成果服务 16 → 17，装配时显式连接更多模块。看板和运行推进仍需较多参数，后续改动应检查新增依赖的归属。静态图不覆盖动态加载。
- Python 原有研究调度、看板和 Worker 上下文互相导入。[共享合同](../engine/src/hana_math_engine/research_contract.py)集中校验、限额与编码。按语法树核对 24 个本地模块，未再检出环。新旧实现的 1,200 组合成 JSON 编码逐字节一致，4 种非法值均拒绝。[13 个退役操作](../engine/CONTRACTS.md#dispatch-retirement-scope)在创建文件前即被拒绝。

### 复核发现与修正

| 触发条件与原影响 | 修正与复测 |
|---|---|
| 创建任务返回空值或坏回执。列表与详情可能指向不同的外部编号，误认会结算别的任务。 | [任务恢复](../tests/project-core-access.test.mjs)要求列表唯一匹配，详情复核同一外部编号和完整身份。无法确认时保留未决，禁止重发。 |
| 服务关闭时论文读取仍在排队，或运行落盘失败打断后续清理。 | [排队读取](../tests/paper-studio-read-query.test.mjs)出队重验，关闭后新建任务数为零。临时注入 `run.json` 改名失败，仍关闭会话并解除处理器，保留原 `EIO`。会话清理未确认时，即使没有运行也返回 `cleanupPending`。 |
| 来源告警读取失败显示为空，已处理条目占去预览名额，超过 20 条时总数失真。 | [来源服务](../tests/project-succession-phase3.test.mjs)区分缺失、读错和损坏。部分旧行损坏时保留可读记录。[看板](../tests/project-succession-phase4.test.mjs)先筛待复核再取最后 20 条，显示待复核总数。 |
| 撤证或基座失效已提交，后续索引读取或通知失败，可能误报整次失败或影响为空。 | [基座失效](architecture/projects.md)和[撤证](architecture/proofs.md#活跃图与固定闭包)分开报告提交与影响。注入索引、告警和论文通知故障，核实 `impactUnconfirmed`、`sourceAlert` 和研究视野通知，回读确认原失效仍生效。 |

### 最终验证与边界

- 同一环境下开发树和官方 SDK 隔离副本各跑 `npm test`，均为 174 个文件、3,555 项全部通过，较 6.4 增加 4 项。Python 全量 261 通过、6 项限 Windows，另有独立行为回放通过。重走上述三组连续场景及[240 次读取](architecture/research.md#读取成本对照)，结果一致。
- 隔离 Host 重验六页均为 200，SDK 握手通过。34 个工具注册、79 条参数样例和 8 条拒绝路径符合预期。唯一静态告警 `DYNAMIC_DEPENDENCIES_NOT_PROVEN` 仍在，握手只覆盖实际加载路径。Electron 重验桌面与窄屏布局、明暗主题、35 个看板检查点及 35 项设置页检查，全部通过。
- [本机编译](../tests/paper-compile-service.test.mjs)覆盖正常合成稿和错误命令。另以真实 pdfTeX 1.40.29 三遍和 BibTeX 0.99e 一遍生成一页 A4，未见未定义引用或溢出。核对 PDF 摘要、源包 5 个条目（含 `main.bbl`）的字节与 ZIP 校验、临时任务目录清理。该结果只证明本机编译链。

### 产品决定和未验证范围

- **项目停止和恢复交由外部控制。** [调度权限](architecture/projects.md#等待暂停还是停止)保留 Director 及普通外部助手的 `math_goal`。Main 的 `goal` 限于查状态和结题。原来由 Main 发起的停止、恢复和跨重启结算场景改由外部 `math_goal` 发起。[跨会话权限](../tests/project-assistant-access.test.mjs)覆盖 Main 从两种入口尝试控制及换任时的拒绝，[调度测试](../tests/main-control-service.test.mjs)核对拒绝前后代次、写入与停止请求，并在实际发送的消息中检查恢复指引。
- **权限调整复测。** 2026-12-26，匹配官方 SDK 的 3,555 项测试及隔离 Host 六页握手通过。[工具目录](prompts/catalog.md)的 61 个入口、217 个动作与注册结果一致，262 条合成输入通过宿主参数校验。研究工具另测 77 条合法调用，移除的两个 Main 动作均在宿主校验时被拒绝，另 8 条非法或越界输入仍在业务分发前拒绝。
- **跨会话验证。** 用[集成夹具](../tests/main-goal-worker-integration.test.mjs)临时串联三人合成项目。两人待机、一人工作时，Main 的普通停止和强制停止请求均被拒绝，结清后 Main 仍不能恢复。模拟 Director 与另一外部助手轮流停止、恢复，三个原运行结清后余额 4 点，每次恢复只唤醒一次。
- **上游暂不可读时沿用现行规则。** 允许历史查阅，禁止恢复该成果或据此派生。[结题检查](../packages/hana-math/project/completion.mjs)不因 `source_unavailable` 单独拒绝，已确认的撤销、失效和篡改仍按影响范围阻断。
- **环境与授权限制**　未在 Windows 验证文件系统行为，未接入真实模型、用户研究材料、在线引文核验或用户 Host 的原生执行授权。2.0.24 架构复核阶段未执行交付操作。
