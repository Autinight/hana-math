# 过度防御 / 偏执设计清理清单（Over-Defensive Cleanup Tracker）

> **目的**：系统清理 `packages/hana-math/` 中过度防御、导致真实功能被卡死或误报的设计，同时严格保留真正的安全边界（权限隔离、沙箱执行、防路径穿越）与数学/学术严谨性底线（独立 Verifier、真实引文证据、真实 TeX 编译证据、防失控自治循环）。
>
> **状态说明**：`[ ]` 待修复 · `[~]` 进行中 · `[x]` 已修复并验证

---

## 第一批：Worker 调度、工具与 Project/Goal 死锁（最高优先级）

### 1A. Worker / Verifier / 工具与运行时

- [x] **OD-01：多 Worker 并发 `fact_submit` 遇 Core `busy` 零重试，直接丢弃已验通过的证明**
  - 位置：`packages/hana-math/research-service.mjs`（`readCanonical` / `fact_submit`）
  - 现状：多 Worker 并发时，Worker A 的 `fact_submit` 若撞上 Worker B 占用 Core 锁（`coreError.code === 'busy'`），0 次重试直接丢弃 Verifier 已通过的证明并计入失败；`readCanonical` 也仅 1 次重试。
  - 方案：对提交前清洁 `busy` 锁竞争与 `readCanonical` 增加有界退避重试（如 4–5 次、抖动间隔总计 ~5–10s）。

- [x] **OD-02：Verifier 最终回复格式过严 + `math_verification_report` 校验出错直接处决整轮 run**
  - 位置：`packages/hana-math/research-service.mjs`（`verifySubmission`、`math_verification_report` handler）、`packages/hana-math/research-sessions.mjs`（`FINAL_ASSISTANT_MISSING`）
  - 现状：Verifier 已成功通过 `math_verification_report` 落盘报告后，仍强求 `verdict.finalText` 是裸 `JSON.parse` 一字不差的副本；任何 `math_verification_report` 参数失误直接 `terminate(r, 'failed')` 杀掉整个 run；完成工具调用后空回复报 `FINAL_ASSISTANT_MISSING`。
  - 方案：以已校验落盘的 `sub.reportFile` 为准，不因 `finalText` 外层格式/客套话/空文本杀 run；`math_verification_report` 输入校验错误只返回可修正提示给模型重试，仅 IO/存储故障才终止 run。

- [x] **OD-03：`confirmGlobalResearchIdle()` 误查 `m.sessions.length === 0` 永久卡死独立研究与工具模式切换**
  - 位置：`packages/hana-math/research-service.mjs`（`confirmGlobalResearchIdle`）
  - 现状：只要跑过任何一次研究，历史 run 都有 `m.sessions.length >= 1`，导致 `math_research` 和 `set_tool_mode` 永久报 `RECOVERY_BLOCKED`，且历史任务被 Host 清理时也会全局失败。
  - 方案：改为核验历史 run/session 已结算（`priorJournalReadSettled(m)`），并容忍 Host 已清理的历史任务（`null` / `NOT_FOUND`）。

- [x] **OD-04：`runtimeCleanupPending` / `runtimeCleanupInherited` 与未证实 create/send 永久锁死 Worker**
  - 位置：`packages/hana-math/research-service.mjs`、`packages/hana-math/research-sessions.mjs`、`packages/hana-math/runtime/research-runtime.mjs`
  - 现状：3s 清理超时写入 `runtimeCleanupPending=true`，重启后变 `runtimeCleanupInherited=true` 永不可清；只读 `result()` 也能反向毒化历史 run；`confirmResearchSessionStop` 拒绝已归档/已删会话及 `sendState: 'unconfirmed'`；`reconcile_runs(apply)` 把 `runtimeCleanupPending`/`indeterminate`/`pendingMutations`/`candidatePending` 全列为不可解 `hardBlocker`。
  - 方案：清理超时放宽至 12–15s；只读 `result()` 绝不污染历史 run 标志；允许 `reconcile_runs(apply)` 在 Host 确认无活跃进程/会话后结算历史残留（保留审计记录且绝不提权未验候选）；`confirmResearchSessionStop` 兼容已归档/不存在的会话与已空闲的 `unconfirmed` 发送。

- [x] **OD-05：工具参数过严（`glossary` 数学符号、可选字段 `null`、`summary` 中文语言、`thinking-level` `session` 授权、900s 上限、Windows `0o600`）**
  - 位置：`packages/hana-math/research-tools.mjs`、`packages/hana-math/worker-context.mjs`、`packages/hana-math/research-service.mjs`
  - 现状：`glossary` 禁逗号/撇号/斜杠/空格/Unicode/`": "`；部分可选参数拒收 `null`；`LANGUAGE_NAME` 拒中文；`math_verification_report` 要求 `correct` 时精确 `repair_hints: ""` 且显式带空数组键；`failed(value)` 把成功的 `stop` 判 `isError: true`；`exportFile` 在 Windows 强查 `0o600`；`thinking-level` 拒 `'session'` 授权；`math_project start` `timeoutSeconds` 死卡 900s。
  - 方案：放开 `glossary` 合理数学字符（做好序列化转义，仅禁 NUL/控制符/超长）；统一所有可选字段兼容 `null`；放开 Unicode 语言名；兼容缺省空字段与 `predecessors` 去重；修正 `failed(value)`、`exportFile` Windows 豁免、`session` 级 `thinking-level` 授权与合理的 `timeoutSeconds` 上限。

- [x] **OD-06：`research/core-calls/` 非 arm64-mac 永不回收 + `.DS_Store` 毒化全 App**
  - 位置：`packages/hana-math/runtime/research-runtime.mjs`
  - 现状：非 `darwin-arm64` 永不删除旧 IPC 目录（满 4096 次永久瘫痪）；`ipcUsage()` 遇目录内任意杂项文件（如 `.DS_Store`）全局报 `PATH_INVALID`。
  - 方案：仅扫描 UUID 命名的 IPC 目录、忽略杂项文件，并自动按 TTL/LRU 清理已完成目录（含 Windows/通用平台）。

### 1B. Project 与 Goal 生命周期

- [x] **OD-07：只读 Core 操作与 `core/` 杂项文件永久锁死项目（`coreGate` / `coreBlocked` / `active` 不释放）**
  - 位置：`packages/hana-math/project-service.mjs`、`packages/hana-math/project-core-access.mjs`
  - 现状：`coreGate` 把只读 Core 操作未结算也当阻塞；`core/` 混入 `.tmp`/`.DS_Store` 永久 `p.coreBlocked = true`；`project-core-access.mjs` 一次 task 结算失败永不释放 `active`。
  - 方案：`coreGate` 仅拦截未决写操作（`gm_add`/`fact_revoke`）；`core/` 忽略 `.tmp` 与非 `.json` 杂项；Core 退出后始终释放 `active` 锁；任务已清理/终态时按已结算处理。

- [x] **OD-08：Goal 遇到 `send`/`workerStop`/`alarm` 临时异常或一次性闹钟自动消失就永久死锁**
  - 位置：`packages/hana-math/main-control-service.mjs`、`packages/hana-math/project-service.mjs`
  - 现状：一次 10s `send`/`stopWorkers` 超时、Host 触发后自动移除一次性 schedule（`getSchedule` 返回 `null` / `unschedule` 返回 `NOT_FOUND`）、或 `persistenceFailed`/`p.failed` 一次失败，均永久锁死项目/Goal；`unschedule()` 还永久缓存失败 Promise；`setup-recovery.once` 在发送前就一次性锁死。
  - 方案：允许创建者 `resume`/`stop` 清理陈旧 `unknown` 状态并重试；Host 已移除的一次性 schedule 视为已清理；瞬时写盘失败在下次写入成功后自动清除；`setup-recovery.once` 仅在真正发 kickoff 前落锁并容忍已清理的旧 setup task。

- [x] **OD-09：人为超短超时导致正常业务高频超时（`CORE_QUEUE_WAIT_MS=10s`、`bounded=10s`、`verifyCompletion=10s`、`RECYCLE_MS=500ms`）**
  - 位置：`packages/hana-math/project-service.mjs`、`packages/hana-math/main-control-service.mjs`、`packages/hana-math/project-core-access.mjs`
  - 现状：排队超时（10s）短于单次 Core 调用（25s）；`createMainSession`/`startWorkerRun`/`verifyCompletion`（最多串行查 64 个 fact）全被 10s 卡死；`RECYCLE_MS=500ms` 一次慢回收永久关闭复用。
  - 方案：调整为合理超时（排队/启动/校验 60s，控制操作 15–30s，回收 3s 且可恢复），`verifyCompletion` 改为并发/批量校验。

- [x] **OD-10：Goal 遇临时模型 API 报错直接 `blocked`、暂停/停止态禁止手动 `assign`/`start`、创建者不能调 `doctor`**
  - 位置：`packages/hana-math/main-control-service.mjs`、`packages/hana-math/project-service.mjs`
  - 现状：模型 5xx/限流（`stopReason === 'error'`）等同于用户中止直接 `blocked`；项目一旦建过 Goal，暂停/停止期间 `goals.admit()` 禁止人工驱动 Main 派 Worker；历史 Goal `resume` 禁止更新 `maxAutomaticContinues`；`doctor` 禁止创建者调用且遇任何并发变动即中止；`recoveryReadiness` 在 `resumeGoal` 里连跑两遍且因只读队列/旧 run/旧模型直接失败。
  - 方案：区分用户 `aborted` 与临时 API `error`（后者退避重试，连续多次再停）；`paused`/`stopped` 允许交互式 `assign`/`start`；允许创建者 `resume` 刷新预算、允许创建者调用 `doctor`；精简 `recoveryReadiness` 只跑一遍且不因无关只读/旧历史失败。

---

## 第二批：论文、编译、修订与引用核验管线

- [x] **OD-11：【明确 Bug】3 遍 TeX 编译通过但 `paper_deliver` 写死 `receipt.pass === 2` 必炸**
  - 位置：`packages/hana-math/project-report-service.mjs`、`packages/hana-math/paper-compile-plan.mjs`
  - 方案：允许 `pass >= 2 && pass <= 4`。

- [x] **OD-12：`checkPaperRevisionCitationKeys` 白名单极小导致 100% 数学论文修订稿被标假 blocker**
  - 位置：`packages/hana-math/paper-revision.mjs`、`packages/hana-math/project-report-service.mjs`
  - 方案：仅校验真正的引用命令与 `\cite` 重定义，不再因为常见数学宏把合法稿件标成 `incomplete`/`flagged`。

- [x] **OD-13：`LEAKS` 正则误杀 16 位数学数字 + `splitPaperOutput` 拒绝首行 `%` 注释或空行**
  - 位置：`packages/hana-math/paper-source.mjs`、`packages/hana-math/paper-revision.mjs`
  - 方案：按项目实际 `fact_id` 集合或排除纯十进制数字；`\documentclass` 前允许空白与 `%` 注释；放宽 10 条闭包全选硬禁为按字节预算约束。

- [x] **OD-14：`.log` 严格 UTF-8 解码崩溃 + `deriveTexReadRoots` 漏掉 Linux TeX Live 与 `TEXMFHOME`/`TEXMFVAR`**
  - 位置：`packages/hana-math/paper-compile-plan.mjs`、`packages/hana-math/paper-compile-service.mjs`
  - 方案：`.log` 改用 `TextDecoder('utf-8', { fatal: false })`；补全标准 TeX 发行版与用户 `TEXMFHOME`/`TEXMFVAR` 根目录；支持 `xelatex`/`lualatex`（保持 `-no-shell-escape`）。

- [x] **OD-15：单个旧报告损坏/任务被清理/`writerStarting` 中断把整个 `projectId` 永久拉黑成 `PROJECT_SUMMARY_BUSY`**
  - 位置：`packages/hana-math/project-report-service.mjs`
  - 方案：损坏隔离到单个 `reportId`；Host 已清理的 task/session 视为已回收；支持清除残留 `writerStarting`；减少无意义的重复 `recheck()` 与 `{ retryGraphChanged: false }`；允许在 `paper-revision` 上执行 `operator-notes` 修订；放宽复杂报告 30 分钟硬超时。

- [x] **OD-16：联网引用核验 & 论文 Patch 解析器极脆，LLM 轻微格式偏差扔掉整批成果**
  - 位置：`packages/hana-math/reference-verification.mjs`、`packages/hana-math/paper-revision.mjs`、`packages/hana-math/paper-plan.mjs`、`packages/hana-math/paper-chapter-tree.mjs`、`packages/hana-math/paper-delivery.mjs`
  - 方案：自动提取正文中的 JSON/Patch 代码块；容忍多余辅助字段、多行 `note`/`replacement_suggestion`、`"N/A"` URL（转为 `null` 走无源降级）、缺漏单条自动降级为 `unverifiable`；放宽 `COMPILE_LOG` 32 KiB 限制；修复 `paper-chapter-tree` 注释敏感宏比对与 `\cref`/`\autoref` 重写；修复 `paper-delivery` 非标准 `\note{}` 宏注入与可选 `null`/`undefined` 字段。

---

## 第三批：升级兼容性、会话路径迁移、启动与设置面板

- [x] **OD-17：去掉运行时硬编码 Prompt / Skill / `reference-sources.json` SHA-256 锁死老项目**
  - 位置：`packages/hana-math/context-service.mjs`、`packages/hana-math/explorer-profile.mjs`、`packages/hana-math/paper-source.mjs`、`packages/hana-math/paper-plan.mjs`、`packages/hana-math/paper-revision.mjs`、`packages/hana-math/reference-verification.mjs`
  - 方案：运行时只做结构完整性与安全路径校验，不因 App 升级改了 prompt/skill/换行符就炸掉已有项目和论文流程。

- [x] **OD-18：全链路统一用稳定 `sessionId` 替代易变 `sessionPath` 绝对路径**
  - 位置：`packages/hana-math/project-service.mjs`、`packages/hana-math/main-control-service.mjs`、`packages/hana-math/project-main-session.mjs`、`packages/hana-math/research-sessions.mjs`、`packages/hana-math/research-bindings.mjs`、`packages/hana-math/project-report-service.mjs`
  - 方案：Creator / Main / Worker 归属与事件匹配均以 `sessionId` 为主，路径变化时自动同步缓存路径。

- [x] **OD-19：Explorer 创建中断/误删永久报废与 `memoryPolicy`/空 persona 冲突**
  - 位置：`packages/hana-math/explorer-profile.mjs`、`packages/hana-math/profile-service.mjs`
  - 方案：自动对账陈旧 `state: 'creating'` 标记；允许保存时重建已删除/退役 Explorer；兼容 `memoryPolicy` 字段演进与空 persona 一致性；减少 `save()` 与 `getExplorerSelection()` 数十次冗余 RPC。

- [x] **OD-20：切换全局默认 Main 模型或升级工具清单不再卡死老项目 `math_goal resume`**
  - 位置：`packages/hana-math/project-main-session.mjs`、`packages/hana-math/project-setup-recovery.mjs`
  - 方案：老项目只校对自身绑定会话有效且不含 `UNSAFE_TOOLS`，不再要求与当前全局默认 Main 模型或精确工具个数/顺序一致。

- [x] **OD-21：Bootstrap 与设置面板隔离故障 + 重试机制 + 保留错误堆栈**
  - 位置：`packages/hana-math/bootstrap.mjs`、`packages/hana-math/index.js`、`packages/hana-math/panel-service.mjs`、`packages/hana-math/profile-service.mjs`、`packages/hana-math/ui/assets/math-view.mjs`
  - 方案：设置页与 TeX 设置独立于研究/项目历史加载；按单个角色隔离绑定/头像错误；保留完整错误日志与明确报错信息；`dispose()` 清理 `startedRoots`；前端增加指数退避重试与“重试/重新加载最新值”按钮；`latinName` 允许数字和常用标点。

- [x] **OD-22：全局列表过滤脏条目（不再一粒老鼠屎坏一锅粥）**
  - 位置：`packages/hana-math/project-service.mjs`（`ownSessions`、`list`）、`packages/hana-math/research-sessions.mjs`（`models.listAvailable`）、`packages/hana-math/main-control-service.mjs`（`dispose`）
  - 方案：忽略无关脏会话/无关脏模型条目，只校验当前操作目标；单项目销毁报错不影响其他健康项目保存 `restartIntent`。

- [x] **OD-23：`context-service.mjs` 放开祖先系统软链与 `ctimeNs`/`nlink` 误报**
  - 位置：`packages/hana-math/context-service.mjs`、`packages/hana-math/operator-interview.mjs`
  - 方案：先对 `dataDir` 自身 `realpath` 归一化，只拦截内部软链；文件一致性比对改用 `(ino, size, mtimeNs)`；`operator-interview` 允许换行与制表符。

- [x] **OD-24：统一改善黑盒报错与减少冗余 `authorize()` / `fact_get` RPC**
  - 位置：`packages/hana-math/research-tools.mjs`、`packages/hana-math/project-report-service.mjs`、`packages/hana-math/research-service.mjs`、`packages/hana-math/project-service.mjs`
  - 方案：为所有工具校验失败与常见运行错误提供可操作提示（不泄露私密路径/凭据）；单次只读工具鉴权去重，去掉重复 `authorizeRead` 的 3×7 次 RPC。

- [x] **OD-25：修复 `recoverFreshToolSelection` 恢复后残留 `APP_HOST_ERROR` 导致第 1 轮收尾全灭 + `researchRound()` 保留 `sdkError` 与 `sessionOperation` 诊断**
  - 位置：`packages/hana-math/research-sessions.mjs`、`packages/hana-math/research-service.mjs`
  - 根因：Hana Host 首次 `setActiveTools` 触发已知可恢复错误（`Pi did not apply the complete prepared session tool selection`）时，`tracked()` 已先把 `APP_HOST_ERROR` 记入 `run.record.errors`；虽然 `recoverFreshToolSelection` 立刻清空并重配成功、Worker 和 Verifier 也正常完成第 1 轮并写入事实，但第 1 轮收尾时 `researchRound()` 扫描 `snapshot.errors` 看到那条早已恢复的 `APP_HOST_ERROR`，直接抛通用码并终止整个 Worker，导致 `cleanupErrors: [APP_HOST_ERROR]`、`lastRoundOutcome: null` 且全部无法进入第 2 轮。
  - 方案：初始 `setActiveTools` 遇到 `isPreparedToolSelectionError` 且非空工具列表时，交由 `recoverFreshToolSelection` 恢复，不再往 `run.record.errors` 写入假阳性错误（恢复步骤或任意其他错误仍完整记录）；同时 `researchRound()` 抛出未恢复会话错误时保留白名单 `sdkError` 与 `sessionOperation`，不再吞成黑盒 `APP_HOST_ERROR`。

- [x] **OD-26：手动切换项目 Main 会话模型后不再触发 `SESSION_MODEL_MISMATCH` 卡死 `math_goal resume`**
  - 位置：`packages/hana-math/project-main-session.mjs`、`packages/hana-math/project-service.mjs`
  - 根因：`ensureProjectMainGoalTools` 与 `readProjectMainRecoveryReadiness` 把实时 Main 会话模型与项目创建期的旧快照 `main.model` 硬比对，并校验旧模型而非实时模型是否存在于目录，导致用户在 Hana 界面手动为 Main 换模后无法恢复 Goal。
  - 方案：已有 Main 会话恢复与 Goal 启用改为核对「仍是原绑定 Main 会话 + 当前实时模型（`sessions.context.model`）在可用目录中」，并在 `getMainBinding` 中将确认后的实时模型同步回写到 `main.model` / `main.sessionModel`（原创建期 `main.creation` 保持不变留作历史记录）。

- [x] **OD-27：以 `math_verification_report` 工具写入报告为唯一判决源，移除最终回复比对（`VERIFICATION_REPORT_MISMATCH`）**
  - 位置：`packages/hana-math/research-service.mjs`、`packages/hana-math/contract-adaptation.mjs`、`packages/hana-math/roles/verifier/card.json`、`packages/hana-math/roles/verifier/skills/synthesize-verification-report/`、`packages/hana-math/worker-skill-pins.mjs`、`packages/hana-math/context-service.mjs`
  - 根因：流程要求 Verifier 先调用 `math_verification_report` 写入报告，再在最终聊天回复里原样输出同一份 JSON，且 `verifySubmission()` 对两者全部字段做规范化全等比对；哪怕判决同为 `correct`，只要聊天回复轻微改写 `summary` 就会抛出 `VERIFICATION_REPORT_MISMATCH` 并中止整个 Worker 运行。
  - 方案：删除 `verifySubmission()` 中解析 `verdict.finalText` 并抛出 `VERIFICATION_REPORT_MISMATCH` 的整段代码，仅以该提交绑定路径上 `math_verification_report` 写入并经 `report()` 校验的 `actualReport` 为唯一判决源（保留 `VERIFICATION_REPORT_MISSING`、报告字段校验与二次不同写入的 `REPORT_CONFLICT`）；同步更新 `verifierPrompt()`、Verifier 契约与 `synthesize-verification-report` Skill，统一要求调用 `math_verification_report` 收到 `written: true` 后只回复 `"Report submitted."`。

---

## 必须保留的真正底线（修改过程中严格自检）

1. Host 注入 `ctx`/`callToken` 与 `creator`/`main`/`worker`/`verifier` 角色隔离；
2. 严禁 `UNSAFE_TOOLS`（`bash`/`exec`/`write`/`python` 等），保持 TeX `-no-shell-escape`、`openin_any=p`/`openout_any=p`、Core `-I -S -B` / `network: 'none'` 与 `dataDir` 内部防穿越/防软链逃逸；
3. 独立冷启动 Verifier、`fact_submit` 必须经 Verifier `correct` 才能落账、无 `source_url`/关键元数据的引用必须降级 `unverifiable`、`wrong` 结论交付必须显式 override 并披露；
4. `math_goal start` 创建者显式 `authorized: true` 与续跑预算护栏。
