# 研究工具重写：约定与调用示例

本文按查资料、读笔记、查依赖三种任务说明工具的设计约定。例子沿用[协作方案中的委托](private-worker-pool.md#worker-第一次看到了什么)：Iris 要证明自由边界极小曲面的长度恒等式，Talent 负责另一条路线。当前实现见[研究运行时](../architecture/research.md)，逐工具说明见[工具目录（T 表）](../prompts/catalog.md)。

[优先修复](#优先修复与工具重写) · [重写原则](#工具重写的共同约定) · [读笔记](#怎样读笔记) · [查图](#怎样查事实图) · [长证明首调](#长证明的第一页) · [退稿反馈](#退稿意见的交付) · [回归场景](worker-validation.md#回归场景)

旧版行为和源码行号对应调查基线 Hana Math `f94e20c` 和 HanaAgent 1.6.60-beta。App 路径相对 `packages/hana-math/`；H 指该版 Server 的 `bundle/index.js`。

## 优先修复与工具重写

以下两项已修复，分别保留[回归用例](worker-validation.md#优先修复)。实测范围见 [1.1.0 验证记录](../validation-1.1.0.md)。

### 命题里的小标题不能切掉假设

Iris 检索外余法向量，搜到的命题只有 “The outward conormal is radial.” 原文在下一段用 `## Hypotheses` 标出条件，说明曲面满足自由边界条件。旧版把小标题误认作命题的结束，连同后面的假设一起省去了。这份合成命题总共只有 82 字节。

**㉙ 已确认：统一正式数学文本的读取规则。** 命题、证明、直觉按正式记录的字段边界分别取得。`## Hypotheses` 与证明里的 `## Second step` 都是正文，不能以任意二级标题切段。标为原文的字段须保留段落、假设、量词、公式和末句，不能压成一行、混入相邻段落或从预览反推。旧记录边界确实有歧义时，明确说明哪一段无法确认，保留可核对的原记录和编号，不改历史内容、哈希或证明版本。

取消 `fact_frontier` 的 180 字节命题截断、`fact_pruned_search` 的 300 字节命题和 240 字节剪枝理由截断。同步核对 `fact_search`、㉑至㉓中提供命题的查询、参考项目和⑩的通知。结构模式不附命题或预览。Main 可按编号只读查阅已剪枝原文，不能因此恢复事实、改变依赖或把它当作活跃前件。撤销状态仍优先。

**同一规则适用于下游。** 论文骨架和精炼分支保存的正式字段要逐字核对；自动结题叙述不能因合法小标题丢掉主结论。研究视野先用完整命题匹配，再生成命中摘要。目录和种子预览可保持简短，但须明确是预览并能定位原文。精炼这里只修数学文本读取，不改变分支的权限、审核和发布流程。各入口和对照用例见[跨模块验收](worker-validation.md#正式数学文本的跨模块验收)。

旧路径：`engine/src/hana_math_engine/core/factgraph.py:31–69`、`engine/src/hana_math_engine/memory.py:550–571`、`engine/src/hana_math_engine/graph_nav.py:140,1024,1094,1227–1228`。只调大字节常量解决不了内部标题导致的丢文。

### 限时研究交卷失效

**㉚ 交卷后只总结一次。** `math_research` 在 `math_worker_handoff` 已成功登记后，须在当前 Worker 轮次安全结束时退出后续轮次。仍执行一次 Main 总结，把本次交卷的状态、完整摘要及有效 Fact 编号送入总结消息。回执要说清接下来是总结，不能承诺并不存在的即时再派工。保存成功、停止后续轮次、Main 收到内容须分别验证。见[第一轮遇阻的例子](private-worker-pool.md#限时研究收到交卷后该做什么)。

旧路径：`research/run-execution.mjs:365–394,441–445,1046–1097`。持久项目会检查 `handoffRequested`，限时循环没有做相同检查；`research/run-store.mjs:171–199` 的持久项目通知也不会替限时任务投递交卷。不要另发一份持久项目事件来补偿。

## 重写全部工具

工具围绕研究员要完成的工作来写。例如，已知引理编号时应允许直接取原文。只有在研究员不知道编号时，才需要说明怎样通过关键词搜索。

### 工具重写的共同约定

**⑲ 覆盖全部 Hana Math 工具。** 从实际注册清单及各角色可见范围出发，逐项重写工具的调用、结果、失败处理和英文说明。先写一个最常见的任务，给出调用者、必要输入、可用结果和下一步；再用同一例子对照工具声明、App、Core 与宿主最终交付。以下是共用办法，不给每个角色重复注入这张表。

| 常见问题 | 统一处理 |
|---|---|
| 工具要求重复提供项目、身份或内部版本 | 能从可信绑定确定的由引擎取得；只有目标确实不唯一时才请调用者指明。每次操作仍核对授权、归属和版本。 |
| 说明允许，实际调用却被拒 | 各操作的必填项、默认值、空值及有效范围与实际执行一致。报错点明哪个参数有问题、怎样继续。 |
| 数学正文被截短，或一条太长就整条拒读 | 取消没有独立依据的内容字节限制。列表优先按完整条目分页；单条过长按同一版本续读。只给预览时明确标注并提供原文入口。 |
| 空结果、读取失败和只取到一部分看起来一样 | 分别说明确实没有、哪一部分读不到、哪一部分尚未读完。保留已取得的有效内容，不让局部错误阻断无关工作。 |
| 工具回执与实际行为不符 | 只报告已经确认的动作。用接收方看到的内容和实际发生的下一步验收，不能只看 `ok` 或落盘记录。 |
| 为了防错而规定研究方法 | 保留独立核验、授权、任务归属和真实资源边界。检索顺序、证明篇幅与路线由研究员决定。参见[限制的审查方法](#如何审查一项限制)。 |

**传输边界。** 当前宿主可能省略超过 32 KiB 的单次工具文本。这个数只用于引擎安排每次传送的内容，不能拿来裁掉命题、剪枝理由或其他正文。重写时一并核对 `math_worker_context` 的指导、`math_reference_read` 的挂载材料、`fact_search` 和 `search_arxiv_theorems` 的整批结果。⑳ 已确认长 `fact_get` 首调直接给第一页；㉘（`fact_diff` 分三组分页）已撤回。

### 三处小修

- **公共笔记。** `memory.py` 中的 `_read_jsonl_dicts` 应按 JSONL 的记录换行读取，不能把正文里的 U+2028、U+2029 拆成两条损坏记录。已有笔记应能直接读回，无须重写。
- **私人笔记。** 旧版 `math_local_memory` 公开的 `limit` 范围与执行不符。现行 `read` 接受 1–100，`search` 接受 1–50，按操作对齐声明、归一化与校验。
- **参考项目。** `math_reference_read` 的 `docs` 在子目标读取失败时不能返回貌似可信的空清单。保留其他文档，标明该部分不可用；若只读出一部分，保留未完标记和计数。

## 如何审查一项限制

依据[开发规范](../development.md#限制的设计与验收)和[研究协作的三条原则](private-worker-pool.md#研究协作的三条原则)，提出限制的人要说明它的必要性。旧实现和回归断言只能说明现行行为。新增或收紧拒绝条件、截断、硬上限、强制步骤，或在改动中决定沿用它们时，在现有设计或评审记录中回答以下问题。研究员不需要为此多走一步。

| 审查问题 | 以公共笔记为例 |
|---|---|
| 保护什么？ | 单次回复能被宿主完整接收；笔记只交给仍有权读它的人。 |
| 风险在哪里，依据是什么？ | 已用宿主的文本压缩函数复现单次回复超过 32 KiB 时的截断。翻页期间若授权或版本改变，沿用旧结果可能泄露内容或混拼版本。 |
| 最少需要限制哪一步？ | 按实际回复大小分页，每页核对权限和版本。不要缩小写入额度，也不要拒绝整条长笔记。 |
| 合规任务怎样继续？ | 首次读取就给正文和续读位置，直到读完。换版后提示从新版重读；撤权后停止交付，旧续读位置不能绕过授权。 |

不能指出具体风险或明确要求，就不新增硬限制。确实无法确认授权、归属或核验结果时，只暂停依赖该证据的动作，说明缺什么、具备什么条件才能继续；不连带阻断无关工作，也不擅自重试或降低要求。

**按研究任务验收。** 正例从实际调用者的入口走到取得可用结果，覆盖恰好触及限制和超过单次处理能力的合法输入；反例只改变关键条件，确认危险动作被拒且没有越权交付或错误写入。例如，长笔记逐页拼回后应与原文逐字一致，撤权后同一续读请求应拿不到下一页。只验证“每页不超限”或“拒绝码正确”都不够。

**核对同类入口。** 修一处时，检查同一约束还作用在哪些读写、通知或角色入口，注明哪些已验证、哪些尚未覆盖。允许目录只给摘要，但要区分预览与全文；不能用一个工具通过分页测试推定另一个也能完整读回。追查来源时对照改动前、验收时和当前版本；证据不足就标为未确定。

## 研究员如何选工具

下面用一组英文示例说明如何让调用者选对工具。示例不代替代码里的权限检查。

### 按需检索的工具说明

**⑱ 已确认。** 普通持久项目的 Worker 读原题和操作者要求，核对 Main 的当前指导和已绑定的子目标。已经收到完整任务时不重复领取。此后按数学问题检索，不预设必须浏览图、搜索事实或查看近期笔记。旧版三处指令会引导固定顺序；这是提示层行为，服务端没有要求在 `fact_get` 前先调 `fact_graph_map`。见[同一委托的不同检索路径](private-worker-pool.md#worker-如何选择检索工具)。

**⑲ 的英文文案按[工具写作契约](tool-writing-contract.md)分表审阅。** 工具文档说明用途，参数文档说明输入，情境回执只在相应情况发生时返回。下表及各节例句只记录使用场景，不直接用作注册文案，也不随每份委托整表发送。行为范围见[共同约定](#工具重写的共同约定)。

| When you need to… | How to use the tool and interpret the result |
|---|---|
| Check your instructions | Read `PROBLEM.md` and `OPERATOR.md`. Use `math_worker_context` with `guidance` for Main’s guidance. If a subgoal is bound, use `math_subgoal_read` with `get` and its `sg-…` ID to check the objective and dependencies. Guidance is not proof. |
| Recover a missing or changed assignment | Use `math_worker_context` with `assignment` to recover the task and its bound subgoal, if any. If the complete current assignment is already present, do not fetch it again just to start. |
| Resolve unfamiliar notation | Use `math_worker_context` with `glossary` and the exact symbol. Compare the project and global definitions with the local convention before using it. |
| Check a known project fact | Pass its full 16-character lowercase hexadecimal ID to `fact_get`. A long record starts on the first response. Follow `nextCursor` to read the rest. Check the hypotheses, conclusion and proof against the step you need. |
| Find a lemma by topic | Give `fact_search` distinctive mathematical terms, e.g. “outward conormal”. It returns ranked IDs and statements, not proofs. Inspect a relevant candidate with `fact_get` before relying on it. An empty search does not prove nonexistence. |
| Find related facts, subgoals, and research notes | Give `graph_neighbors` a fact or subgoal ID. Choose dependencies, dependents, notes, or all links and specify how many hops to explore. Returned facts include their full statements. Use `fact_get` for proofs. |
| Review dependencies across the project | `fact_graph_map` defaults to `structure` for IDs, links and statistics. Request `full` directly to include complete Fact statements. Use `fact_get` for an individual proof. |
| Trace all prerequisites of a particular result | Give `fact_closure` one or more Fact IDs. The default `structure` shows the roots and premises in dependency order. Request `full` directly to add their complete statements. |
| Compare two routes or check whether an alternative avoids a particular lemma | Give `fact_diff` the IDs of the final verified facts on each route. It traces direct and indirect dependencies and lists the facts shared by both routes and those unique to each. |
| See what others have tried | Use `gm_recent` for recent work, optionally filtered by subgoal or author. Use `gm_search` for a specific idea or obstruction. Read a selected entry with `gm_get` using its memory ID. Check the evidence independently; do not cite a memory ID as a fact. |
| Recover your own prior work | Use `math_local_memory` with `search` and a keyword, or `read` for recent notes and prior rejection feedback. Use `append` for private notes; use `gm_add` for findings worth sharing, including evidence when required. Neither publishes a verified fact. |
| Consult a mounted project or the literature | Use `math_reference_read` to inspect an authorized project. Use `search_arxiv_theorems` with a mathematical query for literature leads. Reconstruct any borrowed argument locally or verify the source theorem, hypotheses and locator. Never cite a fact ID from a reference project as a local predecessor. |

**证明与交卷的硬约束仍然保留。** 长 Fact 从[首调取得的正文](#长证明的第一页)顺次读完，不能从搜索结果、预览或残缺证明推定某一步成立。

```text
Before using a project fact, check that its hypotheses hold here. If they
do not, establish the missing condition, replace the lemma, or prove the
step directly. In fact_submit, list the verified local facts you actually
use as predecessors. Include the full argument and precise external
citations in the proof itself. If the result is pending, end the turn
and await independent review.
```

`math_worker_handoff` 的 `completed` 仍需引用已核验结果，`blocked` 和 `needs_split` 仍需说明障碍或拆题理由。候选待审时不能交卷。⑱ 不改变工具权限、独立核验、精炼分支隔离或限时任务的操作规范。

**回归核对。** 普通项目启动文案 `research/run-execution.mjs:350–355`、`roles/worker/card.json` 的 Orient 段和 `roles/worker/skills/direct-proving/SKILL.md:8` 都不应限定检索顺序。核对实际暴露的工具说明，不能仅改其中一处。工具契约见 `research-tools.mjs:860–867,901–909,1200–1213,1222–1225`、`worker-context.mjs:83–108`、`research/primitives.mjs:223–241`、`fact-page.mjs:34–72`、`engine/src/hana_math_engine/memory.py:529–571` 和 `engine/src/hana_math_engine/graph_nav.py:561–576`。

## 怎样读笔记

### 读回一份长研究笔记

**㉖ 已成功保存的研究内容，有权读取的人就应当能完整读回。** 例如，Iris 写了一份关于外余法向量符号的研究笔记，关键推导在末尾。Talent 搜到了这条笔记，想检查最后一步。

```text
原流程
Iris → gm_add：写入笔记，附 40,000 字节的推导
引擎 → 保存成功，返回笔记编号
Talent → gm_search：找到这份笔记的摘要和编号
Talent → gm_get：按编号读取全文
引擎 → 回复超过 32 KiB，整条拒绝，没有续读入口

新流程
Talent → gm_get：按编号读取同一份笔记
引擎 → 短笔记直接返回；长笔记先给第一页，并给出续读位置
Talent → gm_get：从返回的位置接着读，直到看到完整推导
```

`gm_search` 和 `gm_recent` 仍只提供摘要，方便筛选。已有编号就可以直接读。32 KiB 只限制每次传送的大小，研究员不用在写入时手工拆笔记。能读到原文不改变它的数学地位：公共笔记仍须独立核实。

**实现要点。** 旧版 `gm_add` 允许 `evidence` 最大 256 KiB，`gm_get` 却要求整条记录序列化后一次装进 32 KiB。新设计按实际回复大小分段，计入元数据、转义与续读位置。每页重查权限、项目、条目和版本。不要缩小写入额度、改走工作区文件，或把节选标成全文。核验日志、私人笔记和精炼范围不变。

**验收依据。** 旧测试断言超长读取被拒。新测试要同时断言每页在传输限额内、读完后的正文与已保存内容逐字一致。旧路径见 `engine/src/hana_math_engine/research.py:58,842–849,889–891,1439–1446`，`research-tools.mjs:860–864,1253,1743–1751`，`engine/tests/test_memory_phase1.py:165–234` 和 `tests/memory-phase1.test.mjs:96–105`。

### 续读自己的私人笔记

**㉗** Iris 想在下一轮研究中找回自己对外余法向量的估计。她当时把适用条件写在一份长笔记的中间。旧版 `math_local_memory` 能翻到更早的笔记，却不能翻到同一条笔记的下一段。即使只取最近一条，宿主也可能省去中间的条件。

保留 `append`、`read` 和 `search`。Iris 仍可用 `append` 一次写入。阅读时，`offset` 用来换一批笔记，`cursor` 用来读某一条笔记。位置和凭据都由引擎给出。

```text
浏览最近的笔记
Iris → read：最近 10 条
引擎 → 本批能完整容纳 6 条；继续浏览更早的笔记用 offset 6

如果最新一条就超过单次回复上限
Iris → read：最近 10 条
引擎 → 最新笔记的第一段，尚未读完；续读凭据 C1
Iris → read：续读 C1
引擎 → 紧接上一段的正文，直到这条笔记结束
```

Iris 也可以直接搜关键词。命中段落只用来辨认笔记。她若想检查推导从哪些假设出发，可以回到这条笔记的开头。

```text
Iris → search：conormal estimate
引擎 → ① 短笔记全文
       ② 长笔记的命中段落，从头读取的凭据 C2
       ③ 短笔记全文
Iris → read：读取 C2
引擎 → 第二条笔记的开头，尚未读完；续读凭据 C3
Iris → read：续读 C3
引擎 → 紧接上一段的正文
```

`C1`、`C2`、`C3` 只是示意。Iris 自己决定读到哪里。即使期间又写了新笔记，续读也不能跳到另一条。私人笔记仍只对本人开放。

**位置与版本。** 沿用整条笔记的页内顺序，`offset` 只按实际返回的笔记数推进。区分“同一条还有下文”和“还有更早的笔记”。搜索节选可能在正文中间，不能拿来拼接；从 `C2` 开始读，才能和 `C3` 的内容连续拼回。

**分段与身份。** 与㉖共用文本分段和序列化大小计算，每次工具文本含转义、元数据和凭据在内不超过 32 KiB。两种笔记分别授权。私人凭据绑定项目、研究员稳定身份、具体笔记、内容版本和位置，每次读取均核对当前权限。不能只记相对于最新笔记的 `offset`；追加无关笔记后仍应读到原文。不得通过公共笔记入口使用私人凭据。版本不符时提示重新定位，不能交付混合版本。

**回归核对。** 旧版 Core 的 `paginate_local_notes` 和 `search_local_notes` 在只剩一条时就停止缩页；App 的 `math_local_memory` 没有像 `gm_get` 一样整条拒绝。回归时同步核对参数、结果校验和模型实际收到的文本。见 `engine/src/hana_math_engine/memory.py:574–642`、`engine/src/hana_math_engine/research.py:919–932,1227–1232,1382–1397`、`research-tools.mjs:771–793,920–922,1742–1753`、`research/run-execution.mjs:1016–1044`、`research/primitives.mjs:129–146`。宿主普通非嵌套调用的处理见 H `:71324–71347,71395–71409,71457–71506`。

## 怎样查事实图

以下按所问的问题选择工具。只查附近用 `graph_neighbors`，看全局用 `fact_graph_map`，追溯前件用 `fact_closure`，比较两组已登记结果用 `fact_diff`。结构查询不能代替核对证明。

**共同约定。** ㉑至㉓返回的编号须完整，`statement` 必须保留正式命题。默认不附证明。长结果按完整节点分页，单条超页才分段；计入转义和续读信息，每页不超过宿主的传输上限。续读绑定项目、起点、模式、筛选条件、图版本和可见范围，不能混用不同版本。不能为了少发一页删掉节点或关系。

### 查看一条 Fact 附近的研究成果

**㉑** `graph_neighbors` 以一条 Fact 或一个子目标为起点。研究员决定看哪种关系、最多走多远。默认查看一跳内的所有关联；可以指定任意正整数作为查询半径。

假设 A、B 都依赖 C，C 依赖 D，D 又依赖 E。笔记 α 直接关联 C。下面的字母代表完整编号，箭头从结论指向它所使用的前件。

```text
A → C → D → E
B → C

Iris → graph_neighbors A, dependencies, depth 3
引擎 → C、D、E；B 也用了 C，但不是 A 的前件

Iris → graph_neighbors C, dependents, depth 1
引擎 → A、B

Iris → graph_neighbors C, notes, depth 1
引擎 → 笔记 α

Iris → graph_neighbors C（默认 all，depth 1）
引擎 → A、B、D 和笔记 α
```

上面只简写了查到的邻居。实际结果单列起点，给出节点间的关系。**每条 Fact 都带完整编号、命题原文、直接前件、在事实图中的深度和距起点的跳数。** 原先只显示命题开头的 300 字节，写在末尾的附加假设或等号条件可能被切掉。新设计完整保留命题；结果太长就分页续读，不删节点或关系。想检查推导时再用 `fact_get` 读取证明。

**选择关系。** `view` 默认 `all`。`dependencies` 沿已记录的依赖边向前件追溯，`dependents` 沿反向边查使用者。两者不能经由公共笔记或共享前件绕到无关分支。`notes` 查关联研究笔记，笔记不成为已核验前件。`all` 保留原有双向邻域。遍历时按视角决定允许经过的关联，返回的边仍标明原始关系及方向。

**选择距离。** 查询 `depth` 取正整数，默认 1，表示最多走几跳。起点距离为 0，邻居的 `hop` 是本次视角下的最短距离；Fact 本身已有的依赖深度单独保留。到达指定距离或没有新节点时停止，不按输入的深度预分配空间。权限、分支隔离和可见范围在遍历前生效。

实现时按实际访问的节点和关系控制开销，续读复核视角和半径。`statement_of` 和 `_one_line` 会改变原文，只调高 `NEIGHBOR_STATEMENT_PREVIEW_BYTES` 无法修复。

旧版定位：`research-tools.mjs:866`、`engine/src/hana_math_engine/research.py:1086–1095,1506–1522`、`engine/src/hana_math_engine/graph_nav.py:28–29,43–45,125–142,385–413,490–643`、`engine/src/hana_math_engine/core/factgraph.py:31–44,64–69`。回归时同步核对工具参数、运行层、Core 校验和响应结构，避免只有说明支持新选项。

### 查看整个项目的事实图

**㉒** `fact_graph_map` 省略 `mode` 等同显式 `structure`，只给完整编号、结构和统计。想逐条比较假设和结论时，首调就可指定 `full`，在同一张图上附上每条 Fact 的完整命题。两种模式都不附证明。

另取一张只有两个节点的图。用 L 表示长度恒等式，N 表示推导时所用的外余法向量引理。

```text
Main → fact_graph_map，结构模式
引擎 → L → N
       N 无前件

Main → fact_graph_map，完整模式
引擎 → 同样的节点与依赖关系，另附：
  L  Let Σ be a smooth, compact, connected, properly embedded free boundary
     minimal surface in the closed unit ball of ℝ³, with nonempty boundary.
     Then Length(∂Σ) = 2 Area(Σ).
  N  Let Σ be a smooth surface in the closed unit ball of ℝ³ with ∂Σ ⊂ S².
     If Σ meets S² orthogonally along ∂Σ, then the outward unit conormal
     of Σ at each p ∈ ∂Σ equals p.
```

两种模式均保留孤立节点、子目标和关系方向。是否包含已解决的子目标沿用原选项；`full` 不扩大权限，也不附笔记和核验记录。相同筛选下取完同一版本所有页面后，缺省、显式 `structure` 与直接 `full` 的节点、有向边和统计必须相同。

**实现边界。** 旧版没有 `mode`，全图给 `statement_preview`，并非新版结构模式。依赖命题的调用方切换时显式选 `full`。完整模式复用正式命题读取路径，保留末尾条件、换行和数学符号。旧 `MAP_STATEMENT_PREVIEW_BYTES` 也供其他工具使用，不能靠调大共享常量实现㉒。同步核对 `research-tools.mjs:865,1205`、`engine/src/hana_math_engine/research.py:1082–1085,1494–1505`、`engine/src/hana_math_engine/graph_nav.py:28,125–142,205–356`。本项不改变 `fact_get` 的读取协议。

### 追溯指定结论的全部前件

**㉓** Main 和普通项目的 Worker 都可以用 `fact_closure` 追溯一条或多条结论的全部前件。结果包含指定结论本身，按先前件、后结论的顺序排列，无须预先猜测要查多少跳。

沿用邻域查询的例子：A 和 B 都用到了 C，C 依赖 D，D 又依赖 E。

```text
Main → fact_closure A，结构模式
引擎 → 顺序：E、D、C、A
       依赖：A → C，C → D，D → E

Main → fact_closure A，完整模式
引擎 → 同一组编号和关系，逐条附上 E、D、C、A 的完整命题
```

B 也用了 C，但 A 的推导不依赖 B，因此两种模式都不返回 B。如果 Main 同时指定 A 和 B，共同前件 C、D、E 各出现一次。

从一个或多个起点沿正式记录的 `predecessors` 向前追溯，保留直接依赖边和规模、深度、证明字符数等统计。省略 `mode` 与显式 `structure` 一致，不附命题或预览。可直接请求 `full`，给根及全部前件的完整命题，不带证明。两种模式的拓扑顺序和统计一致。长编号列表可跨页读取，不在每页重发整列。

**全图和闭包一起核对。** 声明、参数归一化、App 分发、Core、结果校验及 [T23、T26 回执](../prompts/tools/graph.md) 对缺省模式的处理须一致。续页复核项目、实际模式、筛选或根集、图版本和当前权限。单条命题过长也须明确未完并能拼回；换模式或换版不能拼旧页，撤权停止交付。旧接口没有 `mode` 和 `cursor`，不能把旧预览包装成任一种新视图。

**旧版定位。** `engine/src/hana_math_engine/graph_nav.py:652–757` 先在每个 `statement` 上应用 180 字节预览，随后才判断是否需要移除节点。因此 `truncated: false` 不能证明命题完整。旧版相关入口还有 `research-tools.mjs:729,913,1217,1745`、`engine/src/hana_math_engine/research.py:833–834,1096–1098,1523–1532`。注意 `fact_prune_preview` 与本工具共用部分输入校验，不能连带改变其参数或权限。

### 研究员自行追溯前件

**㉔** 旧版只有 Main 可以调用 `fact_closure`。如果 Iris 想查清 A 的全部依据，她得从 A 的直接前件继续往前查，或请 Main 代查。新方案允许 Iris 自己选择结构模式或完整模式。

```text
Main → Iris
  Check whether the argument for A uses rotational symmetry at any point.

Iris → fact_closure A，完整模式
引擎 → 按顺序返回 E、D、C、A 的命题原文和依赖关系
Iris → 发现 D 涉及对称性，调用 fact_get D 核对具体推导
```

闭包帮助 Iris 确定要检查哪些引理。仅凭各条命题没有提到对称性，不能断定每一步证明都没用到它。若要作出这样的判断，仍须核对相关推导。

这项查询只读、按需使用。Worker 只能查当前项目中自己有权读取的事实，不因此获得剪枝、撤销或修改事实图的权限。

**权限边界。** 查询沿用调用者自己的会话、项目和运行绑定，不借用 Main 的身份。起点、递归访问的前件和续页都受现有事实读取权限约束。无法在当前权限内取得完整闭包时，明确报告不能完成，不泄露不可见节点或统计，不把可见片段称为完整闭包。跨项目参考仍按原有只读参考渠道处理。

**回归核对。** 旧版 App 角色工具表和 Python Core 都将闭包查询限于 Main。分别核对 `fact_closure` 和㉕ `fact_diff` 的授权，同步核对工具发现、调用分发、Worker 只读结果校验以及 Core 角色判断。不可将全部 `MAIN_GRAPH_READS` 一并开放，也不能只修改 Description。尤其要区分普通研究、限时任务和精炼分支；后两者及 Verifier 的权限不随本项改变。原有 `fact_submit` 与独立核验要求不变，Worker 不获得剪枝、撤销或恢复权限。

源码：`research-bindings.mjs:7–23,45–49`、`research-tools.mjs:1217,1745,1806`、`research/primitives.mjs:40–43,164–172`、`research/run-execution.mjs:1148–1172`、`engine/src/hana_math_engine/research.py:84–85,831–836,1523–1532`。

### 比较两条路线用到了哪些引理

**㉕** Main 想知道：换用 B 这条路线，能否绕开 A 所依赖的引理 D？只看 A、B 的直接前件可能看不出来。沿用上面的例子，A、B 都引用 C，而 C 又引用 D。

以前只有 Main 能调用 `fact_diff`。改动㉕让普通项目的 Worker 也可以直接做这项只读比较。给出左右两条路线各自的末端 Fact 编号即可，引擎会向前追溯，不用先取两份闭包再手动求差集。

```text
Main → Iris
  Does route B avoid lemma D, or do both routes still rely on it?

Iris → fact_diff：左侧 A，右侧 B
引擎 → 两侧共有：E、D、C
       仅左侧有：A
       仅右侧有：B
Iris → Main
  Both routes still depend on D.
```

这里能直接读出 D 是共同依赖。如果还要确认具体路径经过 C，可以查 `fact_closure` 的结构模式。想判断证明中哪一步用了 D，再读相应证明。这个结果不说明 D 在数学上不可绕开。

只追溯一条结论时用 `fact_closure`；要对比两组已登记的结果时用 `fact_diff`。两条路线如果还只是设想，没有对应的 Fact，就先比较数学思路，无须调用这个工具。

两侧起点和它们依赖的所有前件都必须在本次授权范围内。除三组编号外，保留规模、深度、证明字符数等统计。该查询只比较登记过的依赖，不裁定哪条证明更好。工具说明须点明可以直接提供两组末端 Fact ID，不要求按 Beat 或提交次数调用。

**读数边界。** 当前 Core 在回复过长时会缩短返回的编号列表，并设置 `truncated`。各组计数基于完整集合。若清单被截断，不能据某个编号未列出就认定该路线避开了它；必要时用㉓的闭包查询复核。`fact_diff` 本身不提供逐条依赖路径或证明正文。本次确认的是只读开放，不自动更改结果格式。

源码：`research-tools.mjs:734,914,1218,1745,1806`，`roles/main/card.json:14`，`research-mode.mjs:28`，`research-bindings.mjs:7–23`，`engine/src/hana_math_engine/research.py:84–85,833–836,1102–1104,1533–1541`，`engine/src/hana_math_engine/graph_nav.py:760–837`。

## 长证明、退稿反馈与精炼边界

### 长证明的第一页

**⑳ 已确认。** [T21 `fact_get`](../prompts/tools/knowledge.md#t21-fact_get) 只给 `fact_id` 或另传 `cursor: null`，整篇能装下时沿用原结果。否则首调就给非空的第一页正文 `markdownFragment`、直接前件、版本、字节范围、`complete: false`、`hasMore: true` 和可用的 `nextCursor`。保留 `cursor: "start"` 显式起页，同版首段与自动起页一致，不要求重复请求。

同号逐次把 `nextCursor` 作为 `cursor`，直到 `hasMore: false`、`nextCursor: null`。`complete` 只表示本页独含整篇，多页的末页仍为 `false`。拼接同版、连续、不重叠的 UTF-8 片段须逐字还原整份正式 Markdown。每页重新核对项目、Fact、读取权、版本与偏移；错号、跨项目、错位或换版拒绝旧凭据，仍可读才提示丢弃旧片段重读。撤权或撤销后不得继续交付。

**旧版与接线。** 旧版整篇超限只报 `FACT_GET_TEXT_LIMIT`，同号加 `cursor: "start"` 才有正文。仅此兼容情形在超限后提示起页；若确实无法交付一页，明确失败，不循环重试。核对 `fact-page.mjs:34–72` 的整篇与分页分支、`research/primitives.mjs:239–241` 的提前拒绝及 `research-tools.mjs:1743–1752` 的最终大小检查。各获准入口均按含转义、回执和元数据的实际序列化大小分页，保持单次 32 KiB 边界及原有角色、分支权限。

### 退稿意见的交付

**已确认。** 候选退稿只向仍获授权的原作答 Worker 交付[同一次 V3](../prompts/research.md#v3-反馈)。无论 `reason` 省略、为 `null` 或有值，均给原报告摘要、`critical_errors` 与 `gaps` 中每项的位置和问题原文、原修订建议。分类只逐项附上实值，不推断缺项，不把 `unresolved` 当作证伪。不改变独立核验、判词与报告一致性、登记和入图条件；没有可靠判定的运行异常不作退稿。

**接线与验收。** 去掉按分类决定是否附报告的条件。同会话恢复和新会话 R4 按原项目、Worker、题版、候选及尝试核对归属，分别查原始存档、私人反馈和实际请求中送达的内容。超出消息通道容量时明确未完，给获准的同版完整读回，逐项比对到末句。版本或授权失效、记录残缺或无法读回时明示缺失，不虚构字段或入口，不算完整送达。下例三种输入应收到相同原始意见，只有分类标注不同，入图数均为零。另测多条问题有无分类混用，核对每项与原报告一致。

**旧版实测，非目标行为。** 在普通持久项目的模拟核验中，Verifier 只报一处问题：“式 (3) 尚未说明边界正交性。” 修复建议是“请补证最后一个等式。” 两句话来自不同字段。三次测试只改变这一处问题的可选分类，均未通过核验，具体问题均已存档。

| 错误分类 `reason` | 提交者在同一会话恢复时看到什么 |
|---|---|
| 填 `incomplete` | 未通过；摘要、式 (3) 的位置、缺少正交性的说明及修复建议都在。 |
| 省略或填 `null` | 未通过；只附修复建议，未附报告摘要、具体位置和问题。 |

旧版任一问题带分类才附报告；全部未分类时仍可从私人笔记补查短反馈。证据：`tests/research-service.test.mjs` 的软件夹具对比三次同会话恢复消息；`tool-normalizer.mjs:395–405`、`verification-report.mjs:7–18`、`research/verification.mjs:257–260`、`research/run-execution.mjs:184–202`。没有运行真实模型。

### 精炼暂缓的范围

**专属功能已拆出，Worker 运行和部分工具仍共用。** `proof-refinement-service.mjs` 组合 `refinement/` 下的存储、范围、审核、裁决和发布模块，`project/refinement-orchestration.mjs` 负责精炼调度。这些专属流程及精炼指导应如何继承，留待后续讨论。

普通派工 `project/worker-slots.mjs:492` 和精炼派工 `project/refinement-orchestration.mjs:956–970` 都进入 `research/run-execution.mjs` 的 `startWorkerRun`。`research-bindings.mjs:45–53` 从普通工具表中排除部分工具得到精炼列表。Python 的 `research.py` 也在共同入口检查分支范围。因此改公共工具时同步验证原有权限，不能自动向精炼 Worker 开放主线新增工具或扩大可引用的前件。

**已知差异，暂不改策略。** 合成 Core 请求携带精炼范围时，`gm_get` 被拒，`worker_context` 的 `guidance` 却能取到原项目最后一条指导。此处只核实 Core 返回，未断言真实会话已经采纳。见 `engine/src/hana_math_engine/research.py:217–270,1817–1828,1992–1994` 和 `engine/src/hana_math_engine/worker_context.py:66–81,113–115`。后续共享路径回归可从 `tests/refiner-orchestration.test.mjs`、`tests/proof-refinement-e2e-integration.test.mjs` 和 `engine/tests/test_proof_refinement_scope.py` 开始。

[研究协作方案](private-worker-pool.md) · [回归场景](worker-validation.md#回归场景) · [文档索引](../README.md)
