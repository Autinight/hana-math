# Hana Math 过度防御性设计审查与重构任务书

**交接对象：Coder　｜　审查：Shiraha　｜　2026-12-15　｜　共 14 项**

## 先读：这次重构要解决什么

Hana Math 已经有独立 Verifier、事实依赖图、不可变证明快照、项目调度与论文审阅机制。当前值得改进的是一些早期实现把检查放错了位置，或让局部风险阻断了无关工作。**现存代码和旧回归测试描述的是现行行为，不能据此推定每一条限制都是 Austin 的产品要求。**

建议先处理三个可以独立交付的改动：正常证明能够送审、长事实能够完整回读、已弃用的文献不阻断交付。不要同时重写研究引擎、调度器和论文工作室。

判断一条限制是否应保留，先回答三个问题：

1. 它保护的具体对象是什么？是数学结论、所读版本、任务归属、正在写入的资源，还是最终交付物？
2. 当前证据能否判定这个对象真的有问题？例如字符串命中只能说明出现了某种措辞，无法判断后文有没有给出证明。
3. 能否只拦截发生风险的动作？例如允许准备精炼计划，同时禁止在共享资源尚不安全时启动执行。

### 基线与证据

- 公开基线：[Autinight/hana-math · 97ec76c](https://github.com/Autinight/hana-math/tree/97ec76c66dfb2a46895e45860d864e06157a98ec)，`v1.0.34`。下文行号默认对应这个提交，换版本请按符号重新定位。
- 本地比对：`HEAD 48e292b`，另有未提交修改。尤其是 **#14 在本地工作树已有修正与测试**。实施前读仓库 `AGENTS.md`、`docs/README.md`、`docs/development.md`，检查 `git status --short --branch` 和相应差异，保留现有改动。涉及 App 工具、报告或验证流程时遵循仓库 `hana-app-dev` Skill。
- 下文 `App/` 指 `packages/hana-math/`，`Core/` 指 `engine/src/hana_math_engine/`；`tests/` 从仓库根目录开始，Python 测试写作 `engine/tests/`。
- **复现**：公开快照上用合成数据运行了对应函数或 Core 入口。**测试依据**：已有测试明确规定该行为。**静态判断**：沿代码路径推断，未实测发生率或耗时。**产品选择**：给出取舍，不视为已经批准的改动。
- 全文只涉及软件行为。未访问真实研究数据，未对实际论文、在途任务或模型解题能力做实验。性能项的数量是调用量推算，不是计时结果。

## 任务索引

编号沿用审查讨论，便于单独派发。P0 优先消除确定的误拦或读写能力不对称；P1 缩小检查范围并验证收益；P2 在真实需求明确后再做。

| 编号 | 优先级 | 对象 | 首个可验收结果 | 证据 |
|---|---|---|---|---|
| 01 | P0 | 证明长度、分词 | 完整的短证明及中文证明可送审 | Core 复现 |
| 02 | P0 | 数学措辞正则 | 套话不再直接否决证明 | Core 复现 |
| 03 | P0 | 引文台账 | 已弃用、未进入交付物的坏条目不阻断 READY | 判定函数复现 |
| 04 | P1 | 引文审计摘要 | 无关段落引起的序号变化不触发整轮重审 | 摘要及判定函数复现 |
| 05 | P1 | Verifier 反馈 | 区分明确错误、论证不完整和审查未决 | 协议与源码 |
| 06 | P2 | 证明精炼 | 原项目运行时允许为固定成果准备计划 | 测试依据；执行并行另议 |
| 07 | 待决策 | 数学实验 | 明确是否坚持全流程纯文本 | 产品选择；默认不动 |
| 08 | P2 | 子项目总数 | 分离历史容量与并发配额 | 静态判断 |
| 09 | P2 | Worker 缩编 | 保留历史身份，可退出当前派工名单 | 测试依据 |
| 10 | P0 | 长事实读取 | 正常写入的长事实能够在同一版本下读全 | 接口与测试依据 |
| 11 | P1 | 重启后派工准入 | 测量并减少重复读取已结清历史 | 静态成本推算 |
| 12 | P1 | 历史结算 | 整批超时不浪费可安全复用的确认进度 | 源码与超时测试 |
| 13 | P1 | 大图分页、详情 | 减少同一图版本上的全图扫描 | 静态成本推算 |
| 14 | 先核现状 | Main 换任 | 保留本地修正，检查交接与原任务结算 | 公开版路径；本地已有改动 |

## A. 正常数学论证应当有机会送审

### 01　去掉按字符数、单词数判定证明空洞的硬门槛

**定位**：[预检实现](https://github.com/Autinight/hana-math/blob/97ec76c/engine/src/hana_math_engine/vendor/verify_prechecks.py#L27-L36) `Core/vendor/verify_prechecks.py:27–36,88–120`，`is_vacuous_statement`、`is_vacuous_proof`；`Core/research.py:1275–1280`；`App/research-service.mjs:3448`。

**现状与代价**：默认要求命题至少 10 个字符，证明至少 30 个字符、5 个词。按正则 `\b\w+\b` 数词，连续汉字经常只算一词。`prepare_submission` 返回预检失败后，App 会释放提交槽并退回 Worker；Verifier 尚未看到候选。原有失败可重试，但模型只能先迎合形式要求。

**公开基线复现**：

| 命题 | 证明正文 | 预检结果 |
|---|---|---|
| 对任意实数 x，都有 x² + 1 ≥ 1。 | 因为 x² ≥ 0，两边加 1 即得。 | 拒绝，19 个字符 |
| 证明不存在最大的自然数。 | 若存在最大的自然数，则它的后继仍然是自然数并且比它大，这与最大性的假设矛盾。 | 拒绝，只计 3 词 |
| There is no largest natural number. | If n were the largest natural number, then n+1 would be a larger natural number, a contradiction. | 通过预检 |

**建议与验收**：

- [ ] 去掉最小字符数和单词数对数学内容的否决权。保留空白、无有效输入、明确的纯占位符及资源大小上限。不要要求用同一段正则判断各种语言的数学充分性。
- [ ] 上表三例均可进入正常送审流程；另测短命题、单行公式、引用已声明前驱的一行推论。空白、纯 `TODO` 等仍按输入错误退回。
- [ ] 现有 `engine/tests/test_research.py::ResearchTests.test_missing_verification_and_precheck` 使用短字符串 `opaque` 模拟空洞证明。更新夹具以检验真正的空输入或占位符，保留无核验回执绝不能入图的断言。

### 02　移除特定数学措辞的正则硬否决

**定位**：[P1/P3/P5 规则](https://github.com/Autinight/hana-math/blob/97ec76c/engine/src/hana_math_engine/vendor/verify_prechecks.py#L45-L74) `Core/vendor/verify_prechecks.py:45–74,123–208`，`run_prechecks`；`App/roles/verifier/card.json`。

**现状与代价**：预检在命题和证明中匹配特定短语，包括旧问题特有的 `post-W_q`、`master reduction package`。P5 命中时不判断后文是否已经完整展开论证。P3 的同段 16 位 ID 也不能说明那条事实在数学上支持当前步骤。这里的 P1/P3/P5 是预检规则名，与本文件的优先级无关。

**公开基线复现**：以下两段均在送审前触发 P5。第一段仅将首句换成 `The sum telescopes.`，后面的推导保持原样，即通过预检。

> It is well known that the sum telescopes. Indeed, 2k-1 = k²-(k-1)²; summing from k = 1 to n gives n²-0² = n².

> By a standard counting argument, each of the n elements is either included or excluded, independently. This gives exactly 2^n distinct subsets.

**建议与验收**：

- [ ] 移除按短语直接拒收的路径。若仍需提示，可让 Verifier 检查是否误用题面、偷加条件或漏引定理；没有必要保留特定历史题目的黑名单。
- [ ] 同一完整证明有无引导性套话，送审资格一致。实质上缺论证的候选也必须经 Verifier，模拟拒绝回执后确认未写入事实图。
- [ ] `prepare_submission` 与正式提交规则一致。保留前驱存在性、可用性、作用域、候选摘要、前驱快照和核验回执检查。不能只改预检返回值，让正式提交再次因同一措辞失败。

**01、02 共用复测方法**：从 `engine/tests/test_research.py` 复用 `ResearchTests.call('prepare_submission', {'statement': ..., 'proof': ...})`。检查 `result.precheck.passed`，不要用外层 `ok` 代替。另测 App 层的候选登记、拒绝、重试和最终写入。只测预检通过不能证明 Verifier 认可数学内容。

### 05　让核验反馈表达“审查未决”

**定位**：`App/research-service.mjs:220–230` 的 `report`，`App/research-tools.mjs:781–798,888`，`App/roles/verifier/card.json`，`Core/research.py` 的 `report` 与 `_record_wrong_verification_locally`，`Core/memory.py` 的 `build_wrong_verification_note`。

**现状与代价**：`correct/wrong` 是顶层二值协议。报告已区分 `critical_errors` 与 `gaps`，但“存在反例”“少一步推导”“暂时无法查到所引专著原文”仍可能共用同一种失败处理。后三种情况需要的下一步不同。

**建议**：先保留二值入图协议，在未通过的报告上增加可选原因分类。不要一开始就同时迁移工具、引擎、历史记录和看板的全部枚举。

| 原因 | 含义 | 给 Main / Worker 的建议 |
|---|---|---|
| `incorrect` | 找到明确的数学错误 | 修改命题、推导或路线 |
| `incomplete` | 缺步骤、假设或依据 | 定点补证 |
| `unresolved` | 当前审查证据不足 | 补来源、换审查视角或等待复核 |

- [ ] 仅 `correct` 可入图。三类未通过都不能作前驱；`unresolved` 不得写成已证伪或已找到反例。
- [ ] 旧报告无分类仍可读，不凭文本猜测历史原因；同时存在多类问题时保留逐项信息。工具超时、会话丢失等运行故障仍走原有错误通道。
- [ ] 如果增加字段，同步核对角色卡、严格 Schema、工具归一化、Node 与 Python 校验、反馈笔记和历史兼容。不得自动无限重审。

### 07　探索阶段是否允许数学实验：保留给 Austin 决定

**定位**：`App/roles/{main,worker,explorer,verifier,refiner}/card.json`，`App/native-exploration.mjs`，`App/research-service.mjs` 中的轮次提示。

当前纯文本策略同时覆盖猜想探索与正式证明。它可能限制数值试探、特殊参数取值和反例发现，也可能正是项目希望坚持的研究方法。**本次默认保持现状，不扩大任何角色执行权限，不放开 `UNSAFE_TOOLS`。**

若以后另行批准，先比较两种探索方法的收益、成本及隔离要求。即便允许实验，实验记录也只能作为线索，不能直接成为 Fact、证明前驱或通过核验的理由。此项不阻塞其余任务。

## B. 论文审查只约束实际交付与有意义的变化

### 03　区分历史文献台账与最终交付集合

**定位**：[READY 检查](https://github.com/Autinight/hana-math/blob/97ec76c/packages/hana-math/paper-studio/paper-review-schema.mjs#L596-L634) `App/paper-studio/paper-review-schema.mjs` 的 `applyLedgerUpdates`、`syncLedgerToRefsBib`、`scanManuscriptTex`、`evaluateReadinessGate`；同目录 `paper-tools.mjs:878–889`、`paper-service.mjs:228–247`。

**现状与代价**：台账按键合并保留旧条目。引文审计按实际引用检查，最终 READY 却在整本台账筛选 `hallucinated` 和 `mismatch`。诚实保留一条被弃用的调查记录可能阻断交付。

**函数级复现**：正文仅引用已核验的 `X`，加入仅存在于台账的 `Discarded`，不把它写入正文或 `.bib`。编译、主结果、引文审计和盲审回执使用满足条件的合成值。

| `Discarded` 状态 | 公开版 | 期望 |
|---|---|---|
| 不存在 / `unverified` | READY | READY |
| `mismatch` / `hallucinated` | DRAFT | 确认无交付依赖后 READY，保留历史与提示 |
| 仍被正文引用且为 `mismatch` / `hallucinated` | 仍须拦截 | DRAFT |

**建议与验收**：

- [ ] 定义并复用“本版本交付所依赖的文献集合”。区分候选池、实际引用、参与排版的文献表和对外分发的源码。弃用应可追踪，不要伪造 `verified`，也不要删除检索失败史。
- [ ] 不能仅用 `citeKeys` 简单取交集。核对项目支持的 `\nocite`、手写参考文献、宏、BibTeX 产物与源码包；不支持或无法确认的情形应明确提示核查，不得误放行。错误条目仍留在对外交付物时，应清理交付副本或继续阻断。
- [ ] 对照测试：弃用、重新启用、正文删掉但仍在分发文件中、正文引用缺台账、引用内容与原文不符。保留真正虚构或错引文献的不可豁免约束。

### 04　引文审计不应因无关段落的绝对序号变化而失效

**定位**：[引文摘要](https://github.com/Autinight/hana-math/blob/97ec76c/packages/hana-math/paper-studio/paper-store.mjs#L598-L652) `App/paper-studio/paper-store.mjs` 的 `computeManuscriptDigest`；`paper-review-schema.mjs:638–676,705–731`；`paper-dispatch.mjs:22–30,392–409`。

**现状与代价**：引文摘要纳入 `.bib` 内容，以及包含引文的段落路径、绝对段号 `#p${idx}` 和段落正文。无关前插也会移动段号。初稿与修订的引文审核、盲审各有默认两轮预算；引文复审可能消耗有限额度。现有 `prose_only` 修订有例外，初稿的微调确认不能豁免过期引文审计。

**函数级复现**：初稿正文 `We fix notation.` 和 `The bound is due to X \cite{X}.` 分成两段。保存首次 `citationDigest` 和通过回执。每次修改后用真实函数重算摘要，并为当前正文构造新鲜的编译、主结果、盲审回执，只复用先前的引文审计。

| 变体 | 原版结果 | 期望 |
|---|---|---|
| 原稿 | READY | READY |
| 在开头另起一段 `This section is organized as follows.` | DRAFT，引文过期 | 无实质语境变化时可复用 |
| 把同一段放在末尾 | READY | READY |
| 改动被引断言、适用假设、引用键或文献内容 | 不适用：验收负例 | 相关审计失效 |

**建议与验收**：

- [ ] 将“引用定位信息”和“审计有效性依据”分开。保留引文内容、次数、顺序及必要上下文。段号用于定位，不单独决定是否过期。优先修复无关前插，不要求一次做完语义差异引擎。
- [ ] 检测引文跨定理移动、重复引用、前文更改适用条件、同一引用键指向不同来源等反例。无法断定语境仍一致时，要求针对性确认或重新审查。
- [ ] 不放松编译对完整稿件摘要的绑定，不把微调确认改成全局豁免。若摘要算法升级，区分新旧版本，旧回执按原规则验证或明确要求复审。

## C. 把规划、运行与发布分开管理

### 06　活跃项目允许提前准备独立成果的精炼工作

**定位**：`App/proof-refinement-service.mjs:727–740,770,830` 的 `assertRefinementEntryGate`、`createBranch`；`App/project-service.mjs:5554–5566,5714–5724`；[旧测试](https://github.com/Autinight/hana-math/blob/97ec76c/tests/proof-refinement-2a.test.mjs#L134-L164)。

**现状**：已有固定、有效的 `independent_result` 时，原 Goal 为 `active` 仍禁止仅建立空分支。已有测试明确要求这一点。与此同时，暂停 Goal 并不保证所有 Worker 已结束。

**建议分期**：先支持为指定 `artifactId + contentHash` 保存精炼计划或非执行分支。若现有 `createBranch` 会占运行槽、阻断换代、唤醒角色或改变主线可见状态，优先复用轻量草案，不要直接移除共用函数里的检查。

- [ ] 仅准备计划不会暂停 Goal、派工、写研究记忆、占用活动精炼名额、切换规范版或改变研究调度。
- [ ] 在真正启动时重新检查基线、项目代际、在途任务、共享资源与预算。基线已撤销或已被替换时给出可理解的提示，不静默换版本。
- [ ] 首轮不开放并行执行或合并。只有证明 Worker、写入、事件和资源隔离后才讨论并行精炼；合并仍须复核闭包、环、依赖有效性、版本和用户决定。

### 08　区分累计子项目额度与并发资源限制

**定位**：`App/subproject-helpers.mjs:3–12`；`App/project-service.mjs:407,2912–2918,2951–2954` 的 `subprojectsOf` 与 `activeSubprojectsFor`。

**现状**：最大下钻深度 1，同时活动上限 3，累计上限 24。累计检查统计父项目下全部子项目记录；并发检查另计准备中、运行中及暂停等状态。旧路线全部结束也可能耗尽累计名额。

**建议与验收**：

- [ ] 先核对 24 是否还承担元数据、恢复扫描或宿主容量保护。若承担，保留真实容量边界及诊断；若只是预算策略，改成明确可调的项目额度或阈值提醒。
- [ ] 保留深度和并发上限。暂停可能仍有运行中的 Worker，不能一律视为空闲。
- [ ] 用 24 个已完成子项目测试第 25 次下钻：在额度已允许且容量充足时成功；并发已满或容量不足时给出对应原因。历史成果、依赖和来源链不能靠删除旧记录来换取名额。

### 09　Worker 可以退出派工名单，不需要删除槽位

**定位**：`App/project-service.mjs:1458–1474` 的 `configureWorkers`；`tests/worker-slots-and-labels.test.mjs`。

**现状**：槽位只能增加。Main 可以不给某些 Worker 派工，闲置槽位本身不等于持续消耗推理资源。缺少的是可持久表达“当前只使用其中几位”的意图。

**建议与验收**：

- [ ] 如确有缩编需求，将历史身份与新任务可派工状态分离。优先支持停用及重新启用，不重新编号，不删除私人记忆和历史 run。
- [ ] 运行中停用只影响后续派工，已有任务仍按原身份交卷、核验、结算；不暗中终止。明确空闲、已派未启动、正在执行三种状态的规则。
- [ ] 测试 7 个槽位只启用 3 个，重启后仍保持；重新启用旧 Worker 能找回原记录。明确最后一个可用 Worker 的处理与 Main 收到的提示。

### 14　Main 换任后，原停止回执仍以原任务为准

**状态：优先核对已有修正，不重复施工。**

公开版 `App/project-service.mjs:1900–1907` 的 `observeWorkerStopScope` 比较传入 Main 与现任绑定；`App/main-control-service.mjs:803–815,833–834` 的历史恢复在更新快照前复查停止状态。合法换任时，旧身份可能让观察器还没读到原 run 就返回未知。

本地工作树 `App/project-service.mjs:2053–2065` 已通过 `inspectMainHandoff` 识别已提交的交接，仍使用原停止范围。`tests/project-service.test.mjs:878–896,940,995,1052` 已有相应测试；另见本地 `docs/design/dual-principal-and-main-handoff.md` §4。不能仅据该路径推断某个真实项目故障的唯一成因，也不能将工作树变更视为已部署。

- [ ] 检查当前分支是否已包含修正。已覆盖则只跑回归并标记完成，不新建第二套交接机制。
- [ ] 覆盖历史加载 / 同进程、原回执待清理 / 已确认、换 Main / 不换 Main，尤其是三者同时满足的历史恢复场景。
- [ ] 已合法交接且目标已结清时允许恢复；归属不明、尚未结束、未提交交接、迟到回执不得放行。不能用 `lastRun` 替换原 `runId`。
- [ ] 保留原 Goal、预算已用量、研究模式、Worker 记录和原停止回执。恢复重试不重复创建 Main、不重复派工，旧 Main 不重新取得调度权。

## D. 长证明、长期项目与大图的读取成本

### 10　为长事实提供可靠的分段读取

**定位**：`App/research-tools.mjs:35,865–869,1188,1679–1680`；`App/research-service.mjs:197–219,3292–3305,3438–3440` 的 `checkedWorkerLookup`；`App/fact-page.mjs:4–7`；[长事实集成测试](https://github.com/Autinight/hana-math/blob/97ec76c/tests/research-integration.test.mjs#L210-L216)。

**现状**：提交接口对证明单字段允许至 256 KiB，另受总请求等限制。`fact_get` 的模型可见返回按序列化后完整 JSON 计量，上限 32 KiB。正文自身未超限也可能因转义而失败。已有事实列表分页和部分角色的其他导出入口，不能代替 Worker 读取单篇长证明。

**建议**：保留短事实现有返回与宿主上限。为超长事实提供兼容的显式分页路径，旧调用方不得把第一页当成整篇。可复用当前游标与版本机制，字段名称由实现者决定。

- [ ] 返回足以核对的事实身份、内容版本、范围、总量、是否完整和下一页信息。游标绑定项目、事实及版本；每页均检查角色权限、精炼范围、撤销和有效性。
- [ ] 最终序列化大小包含 JSON 转义、元数据和游标，不超 32 KiB。分页不破坏 UTF-8、数学公式源文本或换行；拼接后与对应版本原文逐字一致。中间页明确标为片段。
- [ ] 测试短文、临界大小、长中文、大量 LaTeX 反斜杠、跨页时撤销或更版、跨项目误用游标、精炼域外事实。授权变化时拒绝继续读取，不能拼成混合版本。
- [ ] 检查 Main、Worker、Explorer、Refiner 的实际可见工具和失败提示。区分模型读路径与核验、入图后完整回读路径；不让片段替代完整回读证据。

### 11　减少重启后每次派工重复核对全部旧日志

**定位**：`App/project-service.mjs:1313–1319,1362,1641` 的 `prepareWorkerAdmission`；[历史准入](https://github.com/Autinight/hana-math/blob/97ec76c/packages/hana-math/research-service.mjs#L2291-L2334) `App/research-service.mjs` 的 `readPriorRun`、`prepareProjectHistory`、`confirmProjectAdmission`。

**静态判断**：已缓存的宿主确认有价值，但某些重启后延迟加载的记录仍在准入时重新读盘并比较整个日志。若 N 条记录均走该分支，`assign` 与 `start` 各一次可能产生约 2N 次旧日志复读。此推算不适用于全部项目或每次调用。

- [ ] 先用 0、65 和更大规模的合成历史，分别计数首次恢复、第二次准入、连续派工的旧日志读取、宿主查询和耗时。区分缓存主机确认与缓存文件内容。
- [ ] 仅当实测有成本时，评估可验证的结算摘要、受控写入修订号或变化索引。必须说明哪些写入会使缓存失效，以及重启、外部改动、旧格式时怎样重核。不能只凭内存标志、文件存在或时间戳放行。
- [ ] 同一稳定历史上的重复开销应有可报告的下降。篡改旧日志、归属变化、出现未结算写入、作用域成员变化仍须被发现。若现有存储模型无法安全判断未变化，保留校验，先交测量报告。

### 12　历史结算的批次超时与进度复用

**定位**：`App/research-service.mjs:37,279,2221–2270,2309–2334`。`verifyTerminalWorkers` 串行核对候选，外层 `bounded` 默认整批 10 秒。已有共享列表、成功确认缓存和单独 `recheck`，不应重复建设。

**静态判断**：无有效结算凭据的一批旧任务中，若较后的调用耗尽时间，当前路径可能无法发布整批已经取得的确认。反复恢复会重复前面的劳动。此项和 #11 分开测：#11 关注已核实历史的读盘，#12 关注仍需宿主确认的历史。

- [ ] 使用可控时钟和模拟 Host，让前 N−1 条正常、最后一条延迟。记录首次超时、迟到响应、第二次恢复分别查询的对象和次数。
- [ ] 可尝试分批确认或保存带有效条件的阶段结果。阶段结果不产生运行许可；只有当前项目、原任务集合、日志、资源与授权均仍一致并全部满足条件，才能恢复。不能证明仍有效的观察必须重查。
- [ ] 超时后仍报告未决对象与原因，迟到结果、过期请求、已被替代的授权不能触发派工。只读确认不得自动清理资源或重写原回执。不以单纯调大超时替代问题分析。

### 13　大图分页和详情读取避免反复重建整图

**定位**：`Core/research.py:609–684` 的 `_dashboard_factgraph`；`Core/dashboard_factgraph.py:369–390` 的 `build_factgraph_index_page`；`App/project-service.mjs:2792–2808`；`tests/dashboard-large-factgraph.test.mjs:156–180`。

**静态判断**：`mode: 'fact'` 为核对图版本而遍历全部事实摘要；`mode: 'index'` 在分页前准备全图记录及拓扑。已有 App 缓存和按需加载，但缓存未命中时，每页仍可能付出全图计算成本。现有合成夹具为 3157 个节点、8616 条边，每页最多 512 个节点，完整索引至少 7 页。若每页独立扫描全部节点，约为 22,099 次节点访问，不代表同等次数的物理磁盘读取。

- [ ] 分别测完整首屏、同版翻页、连续点击不同节点、图更新后再读，以及中途版本变化重试。记录扫描节点数、正文读取、摘要计算、耗时、峰值内存和缓存命中。
- [ ] 优先验证一次性生成有版本的紧凑索引、同版复用或增量维护。核实 Core 进程生命周期与写入权威来源，不假定进程内缓存一定跨调用存在。控制额外索引的恢复成本与容量。
- [ ] 保留 1 MiB IPC 限制、同版分页、拓扑完整性、撤销及剪枝状态。图变化时重新定位或明确重读；详情不得与展示图错版，不能以返回残图换取速度。

## 实施顺序与验收

### 推荐拆分

| 批次 | 工作 | 完成标准 |
|---|---|---|
| 0 | 核对分支与 #14 | 给出现状、已修部分和缺失测试，不覆盖本地改动 |
| 1 | #01–02 / #10 / #03 分成三个独立改动 | 正常送审、长文回读、弃用文献各有正反回归，可单独回滚 |
| 2 | #04、#05 分开交付 | 引文有效性和核验反馈分别验证旧数据兼容 |
| 3 | #11–13 先测后改 | 给出优化前后同一夹具对照；无收益或无法保真则不改 |
| 4 | #06、#08、#09 按需求实施 | 先开放低风险的准备或配置，不混入资源并行与权限扩张 |
| 单列 | #07 | 缺少明确产品决定时维持当前约束 |

### 不得削弱的约束

1. 冷启动独立 Verifier、正式候选的 `fact_submit` 入图路径、通过核验才可作为正式前驱。探索结论、实验和未决审查都不能代替证明。
2. 候选与前驱快照绑定、事实图无环、作用域隔离、错误级联撤销、受影响成果与论文的失效提示。
3. Proof Artifact 原文及内容哈希不可变，历史快照与当前有效性分离；精炼合并和版本切换的复核及确认要求不变。
4. 身份、项目、任务、代际和资源归属；未能确认结束的任务不可当成已结束。不可借优化之名重复派工或自动清理真实会话。
5. 编译绑定交付版本、数学审查绑定对应稿件、引文审计绑定实际来源和断言。保留数据隔离、宿主权限、运行与传输限额。

**不在范围内**：不因人工构造的异常结项样例就新增全局强制 Goal 覆盖审核；不删除已有覆盖核验。不修改真实数学项目、历史证明、论文、用户设置或角色权限，不部署、不推送。本文交付的是重构任务和验收口径。

### 定向回归入口

在仓库根目录执行。Node 集成测试需要与当前宿主匹配的官方 Hana v2 SDK；Python 使用 3.12。先补对应的新用例，下列命令只列现有回归入口，不能代替新增验收。使用隔离临时目录和合成数据。

```sh
# 01、02、05、10、13：Python Core；从完整仓库运行，部分测试使用 App runtime
(cd engine && PYTHONPATH=src python3.12 -B -m unittest discover -s tests)

# 01、02、05、10：提交、反馈与模型工具
node --test tests/research-tools.test.mjs tests/research-service.test.mjs tests/research-integration.test.mjs

# 03、04：台账、摘要、审查与交付
node --test tests/paper-studio-tools.test.mjs tests/paper-studio-v2-citation.test.mjs tests/paper-studio-store-and-reader.test.mjs tests/paper-studio-integration.test.mjs

# 06、08、09：分支、子项目与 Worker
node --test tests/proof-refinement-2a.test.mjs tests/proof-refinement-e2e-integration.test.mjs tests/proof-refinement-phase4.test.mjs tests/subproject-phase3.test.mjs tests/worker-slots-and-labels.test.mjs

# 11、12、14：历史恢复、任务结算与换任
node --test tests/project-service.test.mjs tests/main-control-service.test.mjs tests/main-goal-worker-integration.test.mjs tests/research-service.test.mjs tests/reconcile-runs.test.mjs

# 13：大图一致性；性能需另做计数对照
node --test tests/dashboard-large-factgraph.test.mjs
```

涉及工具或角色契约时追加 `node --test tests/skill-contract.test.mjs`；按仓库要求执行全量回归、文档检查及隔离 Host 验证。区分软件夹具、实际 Python Core、隔离 Host、真实模型四类证据，不用一类代替另一类。

### Coder 回报格式

每批只需说明：**编号与处理结论｜基线及复现｜修改位置｜保留的保护条件｜正反测试与结果｜未验证范围、兼容性及回滚方式**。性能任务另附前后相同规模、相同环境的数据。若条目已修、实际成本很低或暂时无法保证正确性，附证据后标记“已覆盖 / 暂缓”，无需为了完成清单而改动代码。
