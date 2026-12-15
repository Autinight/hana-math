# `subgoal` 下钻子项目与规范 Fact 合并设计

> 状态：设计已对齐（2026-12-06，待排期实施；取代已作废的旧版 `subproject-and-fact-merge.md` 草案）
>
> 前置依赖：[context-and-memory-management.md](./context-and-memory-management.md)（Phase 1 底仓止血 + Phase 2 `subgoal` 与图式导航）

## 1. 核心定位：子项目只从 `subgoal` 孵化

在引入 `subgoal` 之后，普通局部引理已经可以在主项目内实现过程记忆隔离（`dead_end / obstacle / conclusion / plan` 挂在 `subgoal` 下，结项即折叠）。因此，**子项目不再是凭空创建的独立概念，而是 `subgoal` 的唯一“重型升级形态”**。

### 何时留在主项目做普通 `subgoal`，何时下钻成子项目？

只有满足以下分水岭时，才触发下钻：

1. **需要大量私有中间 Fact**：普通 `subgoal` 共享主项目 `FactGraph`。若证明某引理需要铺垫 10~30 条高度专门化的辅助引理，全写进母图谱会污染 `fact_search`、看板和论文骨架；下钻后子项目拥有隔离的 `FactGraph` 和 `Glossary`，最终只把 1~2 条接口级主引理封装合回母图谱。
2. **需要独立“小 Main”专注规划，且接口边界清晰**：母 Main 需顾全大局；当某 `subgoal` 的输入能收束为明确前置条件（母项目若干 `seedFactIds`）和目标命题、不需要每轮与主线反复耦合修改假设时，分配独立子 Main 与专属上下文窗口专注攻关。

> **准入原则**：任何局部攻关默认先以普通 `active` `subgoal` 启动；项目内所有 `subgoal` 严格扁平（无父子嵌套，只用前驱依赖边 `dependsOnSubgoalIds`），**需要包含式展开为独立子体系时，下钻为子项目是唯一机制**。只有母 Main 判断某颗 `subgoal` 满足上述条件（或主项目试攻数轮后确认已膨胀成独立子领域）时，才执行下钻；不允许脱离 `subgoal` 凭空建子项目。

---

## 2. 已拍板的核心工程决策

| 维度 | 决策 |
| :--- | :--- |
| 创建入口 | 只能由母项目的已绑定 Main 从一颗 `active` 状态的 `subgoal` 下钻创建 |
| 自主决策权 | 当母项目 Goal 为 `active` 时，**母 Main 可在预算与配额护栏内自主决定下钻**，无需每次弹窗打断用户 |
| 运行形态 | **独立自治子项目**（独立子 Main 会话 + `1..N` 个子 Worker + 隔离的 `FactGraph` / `GlobalMemory` / `Glossary` + 受限子 Goal），真正节省母 Main 注意力 |
| 会话可见性 | 子项目 Main 会话在 Hana 会话列表可见（`namespace: "home"`，标题带 `[Sub]` 前缀） |
| 硬护栏 | 最大嵌套深度 `MAX_SUBPROJECT_DEPTH = 1`（子项目的 `subgoal` 禁止再下钻孙子项目）；每个母项目同时最多 3 个活跃子项目，累计数仅作提醒；子项目默认有限预算（如 `workers = 2`、`maxRounds = 8`、`maxAutomaticContinues = 12`，可按需调整但不放大母项目总授权） |
| 生命周期联动 | 母 Goal 暂停/停止时，所有活跃子项目**级联暂停/停止**；App 重启后母子 Goal 统一安全停驻（parked），不静默自动续跑 |
| 合回核验方式 | **不重复调用 Verifier 复审**（子项目 Fact 已通过独立冷启动 Verifier 签发），合回母图谱只做 100% 确定性的机械校验（哈希、闭包完整、种子未撤回/未漂移、符号无冲突） |
| 合并粒度 | 默认**封装导入（`encapsulated`）**：仅把选定的 1~2 条接口级核心 Fact 写入母 `FactGraph`（不倒灌子项目内部几十条辅助 Fact），完整已验闭包记入独立溯源账本；保留可选 `closure` 模式按需展开 |

---

## 3. 完整生命周期（与 `subgoal` 状态机 1 对 1 对齐）

```mermaid
flowchart TB
  SG_ACT["母项目 subgoal: active"] -->|"母 Main 触发下钻<br/>(母 Goal active 且在配额内)"| DELEG["subgoal: delegated(childProjectId)<br/>解除母 Worker 挂载"]
  DELEG --> CHILD["独立子项目运行<br/>(子 Main + 子 Workers + 独立 FactGraph/Verifier)"]
  CHILD -->|"产出接口 Fact → 机械校验通过<br/>封装合并回母 FactGraph"| SOLVED["subgoal: solved(mergedFactIds)<br/>原挂件自动折叠"]
  CHILD -->|"确认证伪 / 路不通"| ABAND["subgoal: abandoned(reason)<br/>折叠为 1 行墓碑"]
  CHILD -->|"预算耗尽 / 中途叫停"| CHOICE{"母 Main 决策"}
  CHOICE -->|"续配有限预算"| CHILD
  CHOICE -->|"中止子项目并回收阶段摘要"| SG_ACT
  SOLVED -->|"若任一 mergedFact 或其种子前驱被 fact_revoke"| SG_ACT
```

### 3.1 下钻瞬间：自动交接（零手工复制粘贴）

母 Main 调用下钻动作（如 `math_subgoal({ action: "delegate", subgoalId, extraSeedFactIds?, workers?, maxRounds?, brief? })`）：

1. **前置校验**：目标 `subgoal` 必须为 `active`、母项目自身深度为 0、母 Goal 处于 `active` 且有并发名额。
   - 排队、准备（含种子挂载）、运行和暂停均占名额。恢复时不重复计算自身；新下钻另核对母项目尚未收口的 `delegated` 数量，满 3 个返回 `SUBPROJECT_ACTIVE_LIMIT`。
   - 同一母项目第 25 次成功下钻时，`delegate` 返回一次 `historyNotice`（`threshold: 24, total: 25, message`），不阻断下钻。依据已有子项目记录判断，重启不重置；已完成并合回的历史不占并发，不删除身份、依赖或溯源记录。
   - 提醒不是容量承诺。Core 的项目存储、传输、子目标数量与合并账本容量限制仍独立生效；`SUBPROJECT_SIZE_LIMIT` 表示容量问题，不是并发已满。
2. **自动构建子项目起点**：
   - `PROBLEM.md`：由该 `subgoal` 的标题与目标陈述 + 母 Main 给出的边界说明自动生成；
   - `seedFactIds`：默认继承 `subgoal.dependsOnFactIds`（叠加 `extraSeedFactIds`），将其规范全文与内容 SHA-256 冻结为子项目的只读前置事实，并继承母项目 `glossary.json`；
   - **历史踩坑交接**：若该 `subgoal` 先前已在母项目试攻过，后端自动把挂在其下的活跃 `dead_end / obstacle / conclusion` 摘要打包进子项目初始背景，避免子项目重踩旧坑。
3. **母项目侧状态变更**：
   - `subgoal` 切换为 `delegated`，绑定 `childProjectId`；
   - 原先挂载在这颗 `subgoal` 上的母项目 Worker 自动解除挂载（母 Main 可立刻改派其他任务）。

### 3.2 运行期：自治黑盒 + 轻量巡检

- 子项目按既有项目机制独立运转（内部同样受益于 Phase 1/2 的上下文管理与 `subgoal`）。
- 母 Main 在自己的 30 分钟 control beat / 4 小时 audit 巡检中，只看到 `delegated` `subgoal` 的**极简状态摘要**：
  `{ subgoalId, childProjectId, state, verifiedFactCount, candidateFactIds, lastSummary, budgetUsed }`。
- 母 Main 可在必要时对子项目发一条方向修正消息或提前叫停，无需逐轮微管理，真正把母 Main 的上下文留给主线全局。

### 3.3 收口与合并：机械校验，不重复审稿

当子项目完成（或产出阶段性可合并核心 Fact）后，母 Main 或创建者执行合并：

1. **确定性机械校验（不重跑 Verifier）**：
   - 选定的目标 `fact_id` 及其在子项目内的完整前驱闭包均存在、未被撤回、每条 Fact 内容 SHA-256 校验通过；
   - 闭包中实际引用到的每一个母项目 `seedFactId`，在当前母项目 `FactGraph` 中依然存在、未被 `fact_revoke`、且内容 SHA-256 与下钻时冻结值完全一致（若母项目前置前提已撤回，则机械拒绝合并）；
   - 新引入的 `glossary_introduces` 与母项目当前 `glossary.json` 无同名冲突（冲突则拒绝合并，需先消歧）。
2. **写入母项目 `FactGraph`（默认封装导入 `encapsulated`）**：
   - 仅将选定的 1~2 条核心接口 Fact 写入母 `FactGraph`；
   - `author` 记为 `sub-<childProjectId前8位>`，在看板 **Facts by author** 中与 `worker-1`… 清晰区分；
   - `predecessors` 绑定为“该闭包实际依赖的母项目 `seedFactIds`”——确保未来若母项目某条前置事实被 `fact_revoke`，导入 Fact 及其下游能够**级联撤回闭合**；
   - `## proof` 保持纯数学文本（不混入机器 ID，避免污染论文输出），完整的子项目内部闭包与摘要哈希写入独立溯源账本 `shared/fact_graph/imports.json`（供人工审计、研究看板展开与论文写作管道按需追溯）。
3. **`subgoal` 自动结项与折叠**：
   - 合并落盘成功后，后端原子将母项目对应的 `subgoal` 置为 `solved(mergedFactIds)`，其下原有局部记忆全部自动折叠；
   - 若后续任一 `mergedFact` 被 `fact_revoke` 撤回，该 `subgoal` 按规则 3 自动重开回 `active`。

### 3.4 另两种收口结局

- **证伪 / 路线不通**：子项目停工并输出结论，母 Main 将该 `subgoal` 置为 `abandoned(reason)`（折叠为 1 行墓碑）；若子项目发现了有价值的反例，母 Main 可将其提炼为母项目的全局 `counterexample`。
- **预算耗尽 / 中途叫停**：母 Main 可选择给子项目续配有限预算继续跑，或正式终止子项目并把 `subgoal` 退回 `active`（将子项目产出的关键摘要带回母 `subgoal`），保证不会卡死在 `delegated` 状态。

---

## 4. 总路线图（三期完全统一）

1. **Phase 1（零新对象止血）**：`verification` 移出全局记忆 + `wrong` 进提交者私有记忆；`master_guidance` / `elaboration` 历史版移出检索池；`gm_search` 两阶段摘要 + `gm_recent` / `gm_get` + 修 BM25；`math_local_memory` 分页 + 检索；`source_id` 自动标 `verified`。
2. **Phase 2（`subgoal` + 图式按图索骥）**：引入轻量 `subgoal`（`active / solved / abandoned`）、Worker 可选挂载与自动盖章、结项/撤回机械折叠与重开、`fact_graph_map` / `graph_neighbors` 双层合图导航。
3. **Phase 3（`subgoal` 下钻子项目 + 封装合并）**：在 Phase 2 的 `subgoal` 状态机上开启 `delegated` 出口，落地本文档定义的自主下钻、级联启停、机械校验封装合并与溯源账本。
