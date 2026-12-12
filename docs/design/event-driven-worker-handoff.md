# 事件驱动唤醒与 Worker 主动交卷停机设计方案

- **版本基线**：`v1.0.11`（承接 [Subgoal 动态演进设计方案](subgoal-dynamic-evolution.md)）
- **状态**：已落地（含 `math_project_main` Main 权限隔离）
- **目标**：消除 Subgoal 验收与 Worker 重派长达 ≤30 分钟的 Beat 滞后；让完成或受阻的 Worker **秒级停机不空转**；让 Main **闲时秒醒、忙时忙完无缝接住**。

---

## 1. 问题根因与现状诊断

在 `v1.0.10` 将 Subgoal 收口为 **1–4 个事实的小里程碑**后，原有“纯定时轮询 + Worker 无限循环”暴露出两个结构性矛盾：

1. **Worker 自己停不下来，证完还在空转烧 Token**
   - [research-service.mjs](../../packages/hana-math/research-service.mjs) 的 `researchTurns` 循环（默认 `maxRounds = 0`、`roundDelaySeconds = 5`）只认 3 个退出条件：达到 `maxRounds`、Main 显式 `math_project(stop)`、或连续失败达 `maxConsecutiveFailures`。
   - Worker 通过 `fact_submit` 过审了目标定理、且经 `math_subgoal_read` 确认绑定子目标已达成后，**没有交卷出口**；5 秒后系统强行用同一份旧 `TASK.md` 与旧 `subgoalId` 拉起下一轮，导致 Worker 要么重复证明/硬凑无关衍生引理，要么无意义空转。
2. **Main 只能等 30 分钟 Beat 闹钟，完全缺失事件驱动唤醒**
   - [main-control-service.mjs](../../packages/hana-math/main-control-service.mjs) 的 `wanted(p)` 仅检查 `due.control`（30m）/ `due.audit`（4h）与 `continueRequested`。
   - 哪怕 Worker 5 分钟就证完并过审了一个小 Subgoal，Main 依然在 `wait` 里沉睡剩余 25 分钟——看板上 Subgoal 长期滞后在 `active`，下游依赖它的 Subgoal 迟迟无法解锁。

---

## 2. 设计原则与不可破红线

1. **验收权与 DAG 演化权严格留在 Main**：绝不下放 `math_subgoal(solve / abandon)` 给 Worker，防止局部视角误标完成或过早折叠共享记忆。
2. **冷启动 Verifier 门禁零妥协**：只有通过独立 Verifier 验收的 `fact_submit` 才进入 Fact Graph；Worker 声称 `completed` 时必须在后端机械核验所引 `fact_ids` 已真实入图。
3. **不打断正在工作的 Main，也绝不漏掉交卷**：Main 忙碌时事件进入待处理队列；Main 调用 `wait` 时**不抛工具错误**，而是正常返回并在该轮 `agent_end` 后立即以事件唤醒接住。
4. **严格遵守预算与生命周期契约**：`BUDGET_WAIT`（预算耗尽）、`paused`、`stopped`、`blocked` 状态下**绝不**绕过门禁唤醒 Main；不伪造 `controlAt / auditAt` 也不破坏现有 `acknowledge` / `wait` 协议。
5. **零报错与提示词预算守恒**：新增工具走 [tool-normalizer.mjs](../../packages/hana-math/tool-normalizer.mjs) 归一化并接入 [tool-ui-summary.mjs](../../packages/hana-math/tool-ui-summary.mjs)；[main 角色卡](../../packages/hana-math/roles/main/card.json) 与 [worker 角色卡](../../packages/hana-math/roles/worker/card.json) 保持 `≤ 2400B`。

---

## 3. 核心设计一：Worker 主动交卷停机（`math_worker_handoff`）

### 3.1 工具定义与权限边界

- **归属**：加入 [research-bindings.mjs](../../packages/hana-math/research-bindings.mjs) 的 `RESEARCH_IO_TOOLS.worker`（**仅绑定 Worker 可见**；Main、Explorer、Verifier 不可见也不可调用）。
- **参数 Schema**（注册在 [research-tools.mjs](../../packages/hana-math/research-tools.mjs)）：

```json
{
  "status": "completed | blocked | needs_split",
  "summary": "1-3 句给 Main 的交卷/受阻说明（<= 4096 bytes，必填非空）",
  "fact_ids": ["16-hex fact_id", "..."]
}
```

- **归一化兼容（[tool-normalizer.mjs](../../packages/hana-math/tool-normalizer.mjs)）**：自动把 `factIds` → `fact_ids`、单字符串 `fact_id` → `[fact_id]`、`reason` / `note` → `summary`，消除模型字段拼写报错。

### 3.2 反幻觉与并发护栏（后端强校验）

| 场景 | 校验规则 | 拒绝行为 |
| --- | --- | --- |
| `status === "completed"` | `fact_ids` **必填且非空**（1..32 个 16-hex ID），后端 O(1) 核验每个 ID 均真实存在于当前项目 `shared/fact_graph/facts/<id>.md`（未撤销） | 返回 `HANDOFF_UNVERIFIED_FACTS` 及可操作提示（“先通过 `fact_submit` 过审，或改用 `blocked`/`needs_split`”），**不停止 Worker** |
| 当前轮存在 `pending` / `verifying` 提交 | 禁止在 Verifier 尚未出结果时提前交卷 | 返回 `HANDOFF_SUBMISSION_PENDING`，要求先结束本轮等待 Verifier 反馈 |
| `status === "blocked"` / `"needs_split"` | `fact_ids` 可省略或附带部分已证引理（若提供仍需存在）；`summary` 必须非空 | 校验通过即接收 |

### 3.3 优雅停机流程

1. 校验通过后，在 [research-service.mjs](../../packages/hana-math/research-service.mjs) 将交卷记录持久化到当前 run 元数据：
   ```js
   r.meta.handoff = {
     status,                  // 'completed' | 'blocked' | 'needs_split'
     summary,
     factIds,                 // 经过核验的 string[]
     subgoalId: r.meta.subgoalId ?? null,
     round: r.meta.round,
     at: Date.now(),
   };
   r.handoffRequested = true;
   ```
2. 工具返回给 Worker：
   ```json
   {
     "ok": true,
     "handoffRecorded": true,
     "status": "completed",
     "subgoalId": "sg-bridge",
     "factIds": ["4a9f..."],
     "nextAction": "End this turn now; this worker run will finish cleanly and notify Main for review and reassignment."
   }
   ```
3. Worker 结束本轮发言 → `researchTurns` 在 `controlledWorkerRound` 返回后检测到 `r.handoffRequested === true` → **立刻 `return` 跳出 `for` 循环**（不进 5s `researchDelay`，不拉起 `round n+1`）→ 走既有 `terminate(r, 'finished')` 释放会话、Core 与任务。
4. **Token 消耗瞬间归零**，且 `r.meta.state === 'finished'`（语义上与外部 `math_project(stop)` 导致的 `stopped` 清晰区分）。

---

## 4. 核心设计二：Main 三级事件唤醒与忙碌缓冲队列

### 4.1 三级触发策略（事件驱动 + 定时兜底）

| 优先级 | 事件 `kind` | 触发源 | 防抖/合并窗口 | 说明 |
| --- | --- | --- | --- | --- |
| **Tier 1（立即）** | `worker_handoff` | Worker 交卷并完成 `terminate('finished')` | **3 秒**（合并同刻多个 Worker 交卷） | Worker 已空闲停机，需最快速度验收并重派 |
| **Tier 1b（立即）** | `worker_exited` | Worker 未调用 handoff 但达到 `maxRounds` 或异常终止（非 Main 主动 `stop`） | **3 秒** | 防止 Worker 静默退出后空闲 30 分钟 |
| **Tier 2（防抖）** | `fact_accepted` | Verifier 验收通过新定理（`closeCandidate(..., 'accepted')`） | **45 秒** | Worker 仍在跑；45s 窗口可把紧随其后的 `worker_handoff` 或多 Worker 并发过审合并为一拍，又把多引理进展同步延迟从 30m 压到 <1m |
| **Tier 3（兜底）** | `control` / `audit` | 原有 30m / 4h 定时闹钟 | 保持不变 | 兜底长耗时探索、卡顿巡检、周期审计 |

> **关键细节**：若在 Tier 2 的 45 秒倒计时期间，同一项目收到了 Tier 1 的 `worker_handoff`，倒计时立即缩短为 3 秒并把 `fact_accepted` 与 `worker_handoff` 合并进**同一条**唤醒消息里发给 Main。

### 4.2 Main 忙碌 vs 休眠状态机

```mermaid
stateDiagram-v2
    [*] --> MainBusy: "Goal active / Main running turn"
    MainBusy --> MainBusy: "Event arrives -> enqueue pendingEvents (no interrupt)"
    MainBusy --> MainWaiting: "Main calls wait() with empty pendingEvents"
    MainBusy --> WaitDraining: "Main calls wait() with non-empty pendingEvents"
    WaitDraining --> EventWake: "Main turn agent_end -> kick(kind='event')"
    MainWaiting --> EventDebounce: "Event arrives -> arm 3s / 45s timer"
    EventDebounce --> EventWake: "Timer fires & !budgetExhausted -> kick(kind='event')"
    EventWake --> MainBusy: "sessions.send accepted -> clear delivered events"
    MainWaiting --> ReviewWake: "30m/4h alarm -> kick(kind='review')"
    ReviewWake --> MainBusy: "sessions.send accepted (piggybacks any pendingEvents)"
```

### 4.3 关键边界处理（零竞态、零报错）

1. **Main 正在忙时收到交卷**：
   - 事件写入内存队列 `p.pendingEvents`（上限 16 条，按 `(workerId, kind)` 保留最新并记录单调递增 `seq`），**绝不中途向正在跑的 Main 会话发 `steer`**。
   - 若 Main 忙完后直接调用 `math_goal_main(wait)`：
     - `wait()` **正常返回成功**（零红叉错误，保持现有工具契约），并在返回体附加非破坏性字段（仅当队列非空时）`pendingEventsCount`；
     - 在 [main-control-service.mjs](../../packages/hana-math/main-control-service.mjs) 的 `activity()` 处理 `agent_end` 时，**在 `if (p.endConsumed) return;` 之前**检查：若 `p.meta.waiting && p.pendingEvents.length > 0 && !budgetExhausted(p)`，立即触发 `scheduleEventKick(p, 0)`，不等 30 分钟！
   - 若 Main 在当前轮已经顺手把问题全处理了（例如 Main 刚自己 `solve` 了该 subgoal 并 `start` 了该 worker），后端可在 `start(workerId)` 时自动清除该 `workerId` 的旧 `worker_handoff` / `worker_exited` 事件，避免“Main 刚派完活又被旧交卷吵醒”的回声！
2. **去重与事件消费（Ack-Free）**：
   - `sending.kind = 'event'` 发送时记录 `sending.eventMaxSeq`；一旦 `sessions.send` 返回 `accepted`，清除 `p.pendingEvents` 中所有 `seq <= sending.eventMaxSeq` 的条目（发送期间新到的事件保留）。
   - 如果 `review`（30m/4h Beat）或 `continue` 恰好先发送了，同样顺带拼入 `p.pendingEvents` 并按 `eventMaxSeq` 消费，绝不重复提醒。
   - `event` 唤醒**不设置 `due.control` / `due.audit`**，Main 处理完直接 `math_goal_main(wait)` 即可，无需调用 `acknowledge`。
3. **防风暴冷却与预算约束**：
   - `EVENT_COOLDOWN_MS = 20_000`：距离上一次 `event` 发送不足 20 秒时，新事件顺延到冷却结束一并合并发送。
   - 预算约束：若 `budgetExhausted(p)` 为真（处于 `BUDGET_WAIT`），事件**不唤醒 Main**，保留到下次定时 Review 或创建者扩容；若项目配置了有限 `continuationBudget.limit > 0`（如子项目），`sending.kind = 'event'` 计入 `reserved` 防止子项目无限连环唤醒，而主项目默认 `limit = 0` 不受限。
   - 非活跃态安全：当 Goal 为 `paused` / `stopping` / `stopped` / `blocked` / `completed` 或进程 `dispose` 时，立刻 `clearTimeout(p.eventTimer)` 并丢弃/冻结事件唤醒。

### 4.4 Main 收到的事件唤醒 Prompt 格式（极简高密度）

复用 [subgoal-telemetry.mjs](../../packages/hana-math/subgoal-telemetry.mjs) 的零子进程本地遥测，单次事件唤醒总计 3–5 行：

```text
Project project-xxxx | Goal goal-xxxx (gen 1).
Event update (no beat due; call math_goal_main wait when done):
- [worker_handoff] worker-2 finished (completed) on sg-bridge | facts: [4a9f2c1b] | "Proved index-4 rigidity bridge lemma."
- [fact_accepted] worker-1 verified fact 8d3e1a09 on sg-area-bound
Subgoals: 3 active, 1 solved (+2 unlinked verified facts). Ready to check/solve: sg-bridge. Idle workers: worker-2.
Inspect and act: solve/split/abandon finished subgoals, reassign idle workers via math_assign + math_project(start), or wait.
```

---

## 5. 改动文件清单与预算影响

| 模块 | 文件 | 改动内容 |
| --- | --- | --- |
| 角色工具权限 | [research-bindings.mjs](../../packages/hana-math/research-bindings.mjs) | `RESEARCH_IO_TOOLS.worker` 新增 `math_worker_handoff` |
| 工具定义与校验 | [research-tools.mjs](../../packages/hana-math/research-tools.mjs) | 注册 `math_worker_handoff` schema、description、输入校验与路由 |
| 参数归一化 | [tool-normalizer.mjs](../../packages/hana-math/tool-normalizer.mjs) | `math_worker_handoff` 别名归一化（`factIds`→`fact_ids` 等） |
| 零 Token UI 摘要 | [tool-ui-summary.mjs](../../packages/hana-math/tool-ui-summary.mjs) | `math_worker_handoff · 交卷 [completed] sg-xxx · ...` |
| Worker 停机与事件发射 | [research-service.mjs](../../packages/hana-math/research-service.mjs) | 实现 `handoff` 处理器（核验 `fact_ids` 存在 + 禁 pending 交卷）、`researchTurns` 检测 `handoffRequested` 立即退出、向 `project-service` 回调 `onFactAccepted` / `onWorkerTerminal` |
| 编排桥接与去回声 | [project-service.mjs](../../packages/hana-math/project-service.mjs) | 连接 `research` 事件回调 → `mainControl.notifyEvent`；在 `start(workerId)` 时清除该 worker 旧待处理事件；在 `status` 透出 `worker.lastHandoff` |
| Main 事件唤醒器 | [main-control-service.mjs](../../packages/hana-math/main-control-service.mjs) | 新增 `notifyEvent` / `clearWorkerEvents`、防抖与 20s 冷却、`wait` + `agent_end` 无缝接管、`sending.kind = 'event'` 提示词构造与清理 |
| 角色卡与指纹同步 | [worker/card.json](../../packages/hana-math/roles/worker/card.json)、[main/card.json](../../packages/hana-math/roles/main/card.json)、[profile-service.mjs](../../packages/hana-math/profile-service.mjs) | Worker 卡新增“完成/受阻/需拆分时调用 `math_worker_handoff` 交卷停机”；Main 卡补充事件唤醒处理说明；压缩措辞保持双卡 `≤ 2400B` 并同步 `KNOWN_BUILTIN_PROMPT_SHAS` |

---

## 6. 验证计划

1. **Worker 交卷与护栏单测**（新测试文件 `worker-handoff.test.mjs`）：
   - `completed` 缺少 `fact_ids` 或引用未入图/已撤销 `fact_id` → 拒绝且 Worker 继续运行；
   - `fact_submit` 仍在 `pending` 时调用交卷 → 拒绝；
   - 合法 `completed` / `blocked` / `needs_split` → 记录 `meta.handoff`、跳过 `researchDelay` 立即结束 run（`state = 'finished'`），不启动 `round n+1`；
   - 非 Worker 角色（Main / Explorer / Verifier）调用 → `ROLE_DENIED`。
2. **Main 事件唤醒与状态机单测**（扩展 [main-control-service.test.mjs](../../tests/main-control-service.test.mjs)）：
   - Main `waiting` 时收到 `worker_handoff` → 3s 后唤醒（`kind = 'event'`），不修改 `due.control`/`due.audit`，发送成功后队列清空；
   - Main `busy` 时收到 `worker_handoff` → 不中途 `steer`；Main 调 `wait` 返回成功，随后 `agent_end` 立即触发事件唤醒；
   - Main 在 `busy` 期间先 `start(workerId)` 重派该 worker → 自动清除旧交卷事件，`wait` 后不再误唤醒；
   - `fact_accepted` 45s 防抖被紧随的 `worker_handoff` 提前合并为 1 次唤醒；20s 冷却合并连续事件；
   - `BUDGET_WAIT` / `paused` / `stopped` / `blocked` 严格不触发事件唤醒。
3. **端到端联调与打包门禁**：
   - 真实 Python Core + Main + Worker + Verifier E2E：Worker 证完 `sg-1` → `fact_submit` 过审 → 调 `math_worker_handoff(completed)` 秒停 → 唤醒 Main → Main `solve(sg-1)` 并重派 `sg-2`；
   - [contract-budget-and-hygiene.test.mjs](../../tests/contract-budget-and-hygiene.test.mjs) 验证双卡 `≤ 2400B`、零遗留、`check-docs.mjs` 通过。
