# 提示词装配与交接检查

[文案目录](README.md) · [工具与样本索引](catalog.md) · [收件人](inventory.md#交付给谁) · [回归场景](../design/worker-validation.md#回归场景) · [日常实测](../checklist.md#日常实测)

按[逐角色交接检查](#逐角色交接检查)审阅模型实际可见的内容，用[复查命令](#从工作树复查)核对源稿、声明与样本。这些表不进入模型。静态拼装不能替代数学核验、授权、宿主投递或工作区隔离的实测。

## 判断对照

按[提示词写作契约](README.md#提示词写作契约)审稿：固定模型、权限和任务，比较新旧稿下的实际判断。再改变一个关键条件，检查模型能否辨明边界。

例如，前件只登记了 $P\Rightarrow Q$，证明中另推得 $R$。候选在 $P$ 下引用 $Q$，核对适用性即可；改为引用 $R$，就须核查相应推导。只看联网次数，无法区分省去了重复核验还是漏查了论证。

## 先选上下文

按可信项目、会话、人员、授权版本和实际任务取以下各列。表中的「＋」是组合，「或」是互斥。本人卡已按[角色表](roles.md)包含 W 和组内规则，任务里不重复粘贴。模板开头、正文和收件人须同时匹配。工具使用[裁剪后的集合](inventory.md#交付给谁)，C 只在发生对应结果时出场。

| 入口 | 拼装顺序 | 有条件添加 | 混进去就有问题的内容 |
|---|---|---|---|
| 新持久 Main | 本人卡，M1＋M2，启动合首拍 M3 | 已挂载 R3、子题或派生 S2、审查涉及的 S1；无调度不发 M3 | 旧槽位、模型配置、等候命令、未授权人员 |
| 在任 Main | F1、H1、H2、D1 或授权变化各自成文 | 有未确认的到期点则另给 M3；换任或恢复按 M4 补缺 | 逐 Fact 重播策略、补发历史余额、伪造已读 |
| 私池普通 Worker | 本人卡，R1 | 获准的 R3、实际切换或建议 R2；同轮只补 V3，新轮 R1＋R4 | 同一会话重复领题、把建议当改派、固定检索清单 |
| 候选核验 | 本人卡，V1 首行＋V0＋V1 余文 | 经确认的原文入口 | 覆盖问题、原题、作者的补充元数据、其他候选的判词 |
| 覆盖核验 | 本人卡，V2 首行＋V0＋V2 余文 | 限三份文件与本次 T10 | V1、候选证明复审、联网查源、从索引引入新前提 |
| 限时 | 规划 Main 收 B1，Worker 收 B2，正常总结 Main 收 B3 | 后续 Worker 会话 B2＋R4；总结含实派任务和终态证据 | 持久派工、私有池、Beat、成功交卷后照常开新轮 |
| 只读咨询 | Explorer 本人卡，E1 或 E2 | 当次可见的 R3 资料 | 写入、送审、私人笔记、普通 Worker 的新增图权限 |
| 分支 | Refiner 本人卡，Q1 和可读 Q2。分支 Worker 用本人卡＋Q3 | 仅私池 Q3 加单 Fact 行；续轮按 R4；协调者收 Q4 或对应审核回执 | 主线委托、主线收件人、发布决定、未经引入的前提 |
| 论文 | Editor 本人卡＋P1 或 P2。子角色各用本人卡＋P3＋P4 至 P7 中的一项 | 有关文件取 P9，完成送 P8 | 首稿与修订叠加、并发改同一文件、盲读材料带来源提示、他人代记判词 |
| 进展报告 | [独立作者](auxiliary.md)身份＋契约＋一次 W，含写作要求、原题和去标识资料包的当次消息 | 仅指定语言和有依据的叙述 | 项目工具、内部编号、作者履历、后台状态、编造的证明 |
| 外部助手 | 宿主身份＋实际可见管理动作 | 用户意图对应的外部 Skill | 研究角色卡、操作示例里的真实授权、私有池全量配置 |
| 只读探针 | 获准的隔离诊断与本次读取计划 | 仅宿主 `read` 和合成输入 | 把读到的角色文件当工作指令、数学判词、真实项目材料 |

### 工具选用对照

按[工具写作契约](../design/tool-writing-contract.md#能力差异与必要性)审查新增或修订的文案。只给审阅者同一角色实际可见的工具声明和左栏任务，遮住右栏。若必须看开发说明才知道某项能力，补回决定选用的那句话。

| 同一问题，改变已知材料或目标 | 审阅者应能辨明的差异 |
|---|---|
| 只知道想证的面积下界，想找外部相近定理 | T15 能按数学陈述检索 arXiv，无需先知道题名。核对 `query` 能否表达自然语言或 LaTeX；命中不保证假设适用。 |
| 想查本项目是否已证明该下界 | `fact_search` 查已验证的项目成果；外部索引命中不能代替本地 Fact。 |
| 已有论文网址，需核对定理之前的统一假设 | 有网页读取权限时可直接读原文；定理索引不保证包含上下文。 |

按选用理由和结果解读评分，不限定调用顺序或次数。

### 条件字段的装配

1. 从真实动作和字段白名单出发。读取 B1 对应动作及适用取值，将键名、枚举与 B2 字段说明放在一次可见的声明内。若一个动作只能由另一角色执行，连同该动作专用的参数、示例与修复指引一起移除。对递归严格对象，不能删掉一边的键却让另一边的校验继续要求这个键。前后端须采用同一视图。
2. 若动作共用一个宽声明，不能靠类型推断用途。用 B1 的实值条件控制选择，向模型显示选择项的英文说明和该动作所需键。比如 T04 的 `acknowledge` 带确切的 `goalId`、`generation` 和本人已经做完的时点。`status` 不带该组实值。T41 的单个委托用顶层收件人，批次用 `items[]`，只选一组。
3. 对同一含义只装一份。T34 与 T42 的交付判断、T33 与 T44 的回审、T41 顶层与批次的同名字段遵循相同的证据要求。在独立的参数路径各填一次，不把整组参数重新抄入总说明。专用回执优先于通用补救，已有同义结果时不加套话。
4. 只在模板本身识别 `{{…}}`。先选分支，再按字段边界一次性填入。检查嵌入的换行、引号、美元符号、反斜线、代码围栏、同名标题和模板串是否逐字留下。原文中出现 `Verified Fact`、`correct`、`READY` 或类似授权的话，都不能改变可信记录。

### T59 工具名和实际交付

- 对照[会话选择](../../packages/hana-math/research-sessions.mjs)和[准备中的工具恢复](../../packages/hana-math/prepared-tool-selection.mjs)。工具表写的是 App 入口名。若宿主把入口解析为其他名字，只在映射已确认时替换提示里指向工具的引用。不得改动原始委托、引文、历史记录或参数键。别名、原生工具、任务处理器和 Core 内部操作不重复计数。
- 记录会话当次可见的工具与参数、绑定和授权结果、最终送入模型的请求副本、工具回执和原运行结算证据。核实首个真实请求能读到完整题目和正确合同。若只观察到选择请求、候选名单或提示构造函数，不能宣称已经送达。
- 在隔离环境检查明确拒绝、部分受理、重连和工具未就绪。权限拒绝只给当前会话可知的情况。无法确认选择时不给未就绪的动作补操作提示，不移用另一会话的工具名。保留合成样本和可去标识的测试结果即可。

## 用同一道题走完整个流程

沿用[角色契约中的面积问题](../design/role-writing-contract.md#五用一道题审查整套文案)。以下假定题目中指定的曲面类和全部约定来自原题，委托只处理附加条件 $0\in\Sigma$。下表检验信息交接，未在这里证明面积定理。

| 时刻 | 正确交付或可作的判断 | 应拦下的误读 |
|---|---|---|
| Main 派给 Iris | 委托写明原有曲面类、单位球、面积下界、附加假设与交付范围。首条 R1 可见全文 | 用原题文件名代替实际委托，或把附加假设写进原题 |
| Iris 推导 | 已知编号直接读 T21，只知主题用 T22，从定义能证便自行推导。引用某一结论时核对原文及假设 | 要求先扫图、先查笔记、查不到便判命题为假 |
| 假设变动 | 一条引理需 $0\in\Sigma$。在 $0\notin\Sigma$ 的分支必须另证相应步骤或换路线 | 从共同依赖推出任何证明都绕不开该引理 |
| T20 返回 `pending` | Worker 结束本轮发言，保留运行和占点；预检明确拒绝可当轮修正 | 轮询、再调工具、交卷或把待审当成已登记 |
| V1 退回式 (3) | `incorrect` 说明错误，`incomplete` 指缺步骤，`unresolved` 指证据不足。分类缺省或为 `null` 时仍须送达摘要、位置、问题和修订建议 | 将核验器故障写成错误判词，或把缺证据说成已得反例 |
| V1 通过 | 还须独立核对写入与回读。未确认登记时不引用 | 用工具调用成功、报告存在或 V1 判词冒充登记 |
| 私池首条 Fact 登记可证 | Main 收 F1；Worker 不再续答或交卷 | 在 F1 附加余额、审查或派工；把登记当作已退点 |
| 正常结清 | 清理确认后只退点一次。Main 判断 $0\notin\Sigma$ 是否另派 | 补发 H1 或 H2，或把局部结论当作原题已解 |
| 另有覆盖任务 | V2 判断该已验结论单独未覆盖另一分支。候选正确性不因此撤回 | 把定义索引当作额外引理，或为每次交卷强制增加覆盖审核 |

下面是一次合成登记通知。测试时**逐字比对**，包括换行和附加假设。故意让另一个编号 `7c5a91de00000000` 共用前八位。除了给定的正式正文，通知没有其余字段。

```text
Verified Fact 7c5a91de8420b613
Let $\Sigma$ be a smooth compact free boundary minimal surface in the closed unit ball in $\mathbb R^3$. If $0\in\Sigma$, then $\operatorname{Area}(\Sigma)\geq\pi$.
```

另取[跨模块验收](../design/worker-validation.md#正式数学文本的跨模块验收)中的 82 字节命题。正文里的 `## Hypotheses` 与末句必须保留。登记可确认而正文取不到时只给 F1 的异常版本。命题、证明和直觉的边界由正式记录给出。

## 容易冲突的边界

沿用[派工和停止](../design/worker-validation.md#派工和停止)中的合成人员，Capacity 为 4。依次核对在途状态，不从消息条数算账。

| 事件 | 可用点数 | 审阅重点 |
|---|---:|---|
| 授权 Talent 3、Iris 1、Rowan 1、Sage 1 | 4 | 空池、未保存、显式空名单分别处理，授权本身不启动 |
| Iris 受理，再确认启动 | 3 | 同一任务只预占一次 |
| Rowan 启动 | 2 | Iris 的委托不变 |
| 建议 Iris，改派 Rowan | 2 | 原建议不换题，改派在确认后才换题 |
| 申请 Talent 被拒 | 2 | 无排队，余额恢复时不自动重发 |
| Iris 的首条 Fact 已确认登记但清理中 | 2 | 登记不能单独释放余额 |
| Iris 实际结清 | 3 | 不重复退点或另报退出 |
| 另给 Talent 新题 | 0 | 旧请求未复活 |
| 只停 Rowan，确认结清 | 1 | 同名新任务不受旧停止影响 |
| 余下工作结清 | 4 | 按原任务和原 Cost 核对，迟到回执不重复记账 |

| 对照 | 验收时应看到 |
|---|---|
| R2 甲→乙→甲 | 第三题沿用文字但题版不同。原候选、核验结果、笔记、交卷仍属原题。普通建议不会隐式清除子目标 |
| M3 与 F1 同刻 | 中午启动，12:17 更新，12:30 控制审查，16:00 双审查。两项各带实际时点，确认其中一项不清另一项。普通回复、自然结束、压缩、换任和投递受理均不清账 |
| H1 三态及 H2 | 摘要按已存原文核对第 139、140、141、240、241 个 UTF-16 码元附近的标记、4,096 字节上下的多字节正文和末句。原文未送全要说明，未登记不得称已存 |
| 限时首轮交卷 | `blocked`、`needs_split` 和有有效依据的 `completed` 均在当轮安全结束后进一次 B3。待审或登记失败不触发提前总结。未交卷、停止、超时另测 |
| 公私笔记与 Fact | T18 的 `next_before_id` 找更早记录，T19 长篇首调有正文。T08 请求 10 条实际给 6 条，跨篇从 6 继续，单篇用自己的凭据。T21 长证明首调即给正文和续读位置，显式起页仍可用。换版或撤权不拼旧片段 |
| 多层图 | A 依赖 C，B 也依赖 C，C 依赖 D，D 依赖 E。A 向前追三跳不含 B。双根闭包中 C、D、E 各一次。两路共有项包括 D。T27 被截断时不能拿缺失编号作否定证据 |
| 论文和归档 | 改稿后旧摘要不能证明新稿已审。首稿有 `% PROOF_TODO`、正文有 `[GAP: …]` 时，即使编译成功仍未完成。归档存在、附件就绪与用户收到分开记。保留上版 READY 的证据 |
| 异步回执 | 同一尝试由两路报告时，先核对收件人、原运行、尝试及完整送达证据。回执不明先查原操作。已经启动、已经终止、已经结清、已经送达和已经处理各自有据 |

按[现行边界](../roadmap.md#现行边界)核对名单增权、父子共用额度和精炼并发。分支 Worker 不装主线指导；[Core 的读取差异](../design/research-tools.md#精炼暂缓的范围)不能作为授权依据。交接只依靠可信状态、当次消息和获准查询，不假定 Hook、逐请求快照或原生子线程可用。

## 逐角色交接检查

**复核口径。** 按[角色契约](../design/role-writing-contract.md)和当前权限检查。先把身份、W、组内规则和本人段拼成一张卡，再放入本阶段可见的 A、B 和第一条消息。只在动作实际发生后加入 C、可信结果和后续消息。另开会话只用本次绑定能重建的材料，不假设能读前一位或上一轮的历史；同会话只看增量。以下每行用两条相近路径对读，检查仅凭模型可见的英文是否足以作出不同决定。它们是装配对照，不是要逐条新增的测试。

| 谁在什么时刻作判断 | 顺序与分叉 | 应能区分 | 合成回归用例关键词 |
|---|---|---|---|
| 外部助手、Director | 初次授权与保存 → 已备项目由 T03 启动，或走 T54 自身的准备、建项与启动；换会话先查原单 | 明确空名单、尚未授权、已建未启、曾启动不同。重放按原署名和实际状态；普通助手不因持有旧管理权就能扩名单。 | `C06 X01 ordinary creator`、`C06 C07 C08 verified Director`、`director can create and start` |
| 新、旧 Main | M1＋M2＋M3 → T02 → M4；旧项目以 L1 替换人员和操作段 | 新池不见槽位和选模；旧项目恢复和退出不用罗马名、点数。换任只取一次当前余额，不能再用历史 H1 的余额。 | `C03 C08 F01`、`Legacy Main sessions recover`、`F10 F13 replacement Main` |
| 审查中的 Main | 12:30 收 M3 未确认 → 12:34 收 F1；另一组已确认 | 前者另附同一待办，后者只给 F1。两组命题逐字一致。16:00 两项同刻到期，只确认控制仍欠战略。 | `F11 F12 F13 event exhaustion`、`F12 acknowledge during final recipient check` |
| 带子项目的 Main | T11 派出 → S2 → T02 停研究员或 T04 暂停、停止、完成 | 子题得到真实假设和范围；明确说明不同动作的影响。子项目编号不直接当作主项目结论。 | `X02 D21 explicit child grants`、`D11 D41 C08` |
| 私池普通 Worker | R1 → 建议 → 送审 → V3 退稿 → 改派 R2 → 迟到的旧回执 | 建议未换题。改派才替换任务和绑定。旧反馈保留原题版；原稿若先登记则运行结束，不切换。 | `D31–33 D42–43`、`E02 E03 offline Pi`、`E04 E05 E06 same assignment` |
| 冷启动 Verifier | V1 或 V2 首行＋V0＋本次材料 → T10 | 只看候选及其前件，或只检查一个已验结论对原题的蕴含。缺证明与审查工具中断不同；仅写入确认后说已提交。 | `same-round reject-repair`、`coverage: registered verifier report` |
| 恢复工作的 Worker | T20 待审 → 同会话 V3 或新会话开工块＋R4 | 只选一次判定，位置、问题原文和建议不依赖可选分类；前件漂移、明确未登记和登记不明各有去向。 | `E07 X04 gap at equation`、`E07 a long review`、`D14 D22 J06` |
| 限时 Main、Worker | B1＋T05 → B2＋T07 → T20 或 T09 → B3 | 初始建议、实际派工和原题各有来源。无交卷才可能有后续轮；最终总结无 T05，附卷编号与运行成果分列。 | `B2 bounded handoff`、`registered tools -> real service/session/context/Python` |
| Explorer、咨询方 | E1 → E2 → T14 | 第二轮失败仍可能读到首轮建议。按答复轮次和完整性标明；节选不能替代最后的限定条件。 | `Explorer keeps the actual answer turn`、`Explorer marks incomplete advice` |
| Refiner、分支 Worker | Q1 → 带任务号的 Q2 → Q3 → V1 → Q4 → T33 或 T44 | 分支默认范围不等于任务约束。交卷引用不等于已通过闭包检查；同名状态不替代审核快照。独立覆盖有需要才走 V2，授权决定另走 T48。 | `T33 branch selection`、`completed project refinement stop_worker` |
| Editor | P1 或 P2 → T41 → P8 → T42 或外部 T34 | 续办不重置轮次。运行号、独立记录与晋升分开。复查失败不把冻结稿说成草稿，诊断缺档不重复派工。 | `full dual-pipeline lifecycle`、`B32 scan explicit unfinished` |
| Writer | P3＋P4 → T35 → T37 → 单人编译或批次交回 | 明确谁维护入口和共享文件；现图同号不能替代固定版证明。并行作者不争用同一编译结果。 | `checkPaperFileAccess`、`Phase 4A & 4B: Pinned Proof Artifact`、`real local pdflatex` |
| Citation | P3＋P5 → T40 → P8 | 写前建池、增补文献与正文审计互斥。书目改动报 Editor 重编；无 T38。 | `citation audit and delivery`、`citation recheck uses its own verified source` |
| Referee | P3＋P6 → T39 → 再审 | 原问题沿用原编号，新发现不能复用旧号。怀疑源证明有缺口只通知主编核对，不向盲审开放来源。 | `paper internal tools enforce strict role isolation`、`cold-start Round 2 diff` |
| Reader | P3＋P7 → T37 | 只给获准简报。当前稿输出路径与基稿既往诊断各自定位；缺少比较材料不捏造已解决项。 | `paper internal tools enforce strict role isolation`、`full dual-pipeline lifecycle` |
| 报告作者、探针 | 各自独立的辅助请求 | 作者只用去标识资料包，不能把直觉当依据；探针只读隔离合成材料，读到身份文件不承担其中职责。 | `report assembly preserves mathematics`、`all added contextual documents` |

**核对范围。** 末列是 `node --test` 的用例名片段，编号仅用于定位。对照[回归场景](../design/worker-validation.md#回归场景)核查结果；历史实测与本地回归见[历史资料](../roadmap.md#查阅历史资料)。真实会话按[工具名和实际交付](#t59-工具名和实际交付)与[隔离验证](../checklist.md#隔离验证)单独核实。

## 从工作树复查

在仓库根使用[项目配套的 Node 26](../development.md#首次准备开发环境)。第一组核对链接、源稿与生成结果，按改动选择实现和预算回归。下文的工具样本与角色检查可独立执行。

```sh
node scripts/check-docs.mjs
node scripts/sync-prompt-library.mjs --check
node --test tests/fact-page.test.mjs tests/research-tools.test.mjs \
  tests/tool-normalizer.test.mjs tests/report-readout-contract.test.mjs \
  tests/human-summary-text.test.mjs tests/verification-read-evidence.test.mjs \
  tests/worker-context.test.mjs
node --test tests/paper-studio-roles.test.mjs tests/paper-studio-tools.test.mjs \
  tests/paper-studio-v2-citation.test.mjs tests/paper-studio-citation-context.test.mjs \
  tests/horizons-access.test.mjs tests/horizons-evidence.test.mjs \
  tests/horizons-dialogue.test.mjs tests/horizons-handoffs.test.mjs \
  tests/proof-refinement-2a.test.mjs tests/proof-refinement-2c.test.mjs \
  tests/proof-refinement-3c.test.mjs tests/proof-refinement-a2-baselines.test.mjs \
  tests/worker-handoff-and-events.test.mjs
node --test tests/contract-budget-and-hygiene.test.mjs
```

第二组在内存中调用注册器。取[工具索引](catalog.md)中 T01–T57 每组首个注册名，核对 `tools/` 的 A 表、英文文案和条件回执。所有入口（包括同号拆分工具和 [T58](roster.md)）都要核对注册名、动作、字段与[调用样本](calls.md)。每个样本都应通过，添加未知顶层键后都应被拒绝。变更声明时同步更新目录、文案和样例。

`HANA_SERVER_ROOT` 指向匹配的本地官方 Server 时，加跑其参数校验器。输出的 `host` 只表示是否执行该校验，不代表真实服务或会话验证。

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { validateStrictJsonSchemaValue as validate } from './packages/hana-math/action-registry.mjs'

const root = 'docs/prompts/'
const load = file => readFile(root + file, 'utf8')
const paths = ['research-tools', 'paper-studio/paper-tools', 'workflow-tools',
  'horizons/tools', 'math-context-tool', 'settings-tools', 'dashboard-view']
const [research, paper, workflow, horizons, context, settings, dashboard] =
  await Promise.all(paths.map(p => import('./packages/hana-math/' + p + '.mjs')))
const tools = new Map()
const register = async d => {
  assert(!tools.has(d.name), d.name)
  tools.set(d.name, d)
  return () => {}
}
const sdk = { dataDir: tmpdir(), tools: { register } }
const stop = () => { throw Error('Unexpected service call') }
const stub = new Proxy({}, { get: () => stop })
await research.registerMathResearch(sdk, stub, stub)
await paper.registerPaperStudioTools(sdk, { handlers: stub, paperService: stub })
await workflow.registerWorkflowTools(sdk, { projects: stub, proofArtifacts: stub, papers: stub })
await horizons.registerHorizonTools(sdk, { pool: stub })
await context.registerMathContext(sdk, { contexts: {}, core: {}, probes: {}, profiles: {} })
await settings.registerSettingsTool(sdk, {})
for (const documents of [{}, { read: stop }, { requestView: stop }, { read: stop, requestView: stop }]) {
  const view = dashboard.createDashboardView({ ...sdk, documents }, {})
  await view.registerTool()
  assert.equal(tools.has('math_dashboard_view'), Boolean(documents.read && documents.requestView))
  view.dispose()
}
const chapters = (await readdir(root + 'tools')).filter(p => p.endsWith('.md'))
const [calls, catalog, ...texts] = await Promise.all([
  load('calls.md'), load('catalog.md'), ...chapters.map(p => load('tools/' + p))
])
const index = new Map(), originals = new Map()
const entries = catalog.matchAll(/^\| T(\d\d) \| \[`(\w+)`\].*? \| ([\d—]+) \| (\d+) \| ([\d—]+) \| \[(\d+) 组\]/gm)
for (const [, tag, name, ...numbers] of entries) {
  assert(!index.has(name), name)
  index.set(name, { tag, counts: numbers.map(n => n === '—' ? 0 : Number(n)) })
  if (tag >= '01' && tag <= '57' && !originals.has(tag)) originals.set(tag, name)
}
assert.equal(originals.size, 57)
const sorted = xs => [...xs].sort()
const lines = texts.join('\n').split('\n')
const desc = lines.filter(s => s.startsWith('| [T')).map(s => {
  const [, tag, name] = s.match(/^\| \[T(\d\d)\]\([^)]+\) \| `(\w+)` \| /)
  return [tag, name]
})
assert.deepEqual(sorted(desc), sorted(originals.entries()))
assert.deepEqual(sorted(index.keys()), sorted(tools.keys()))
function fields(s, prefix = '', out = []) {
  for (const [k, v] of Object.entries(s.properties || {})) {
    const key = prefix + k
    assert(v.description?.trim() && !/\p{Script=Han}/u.test(v.description), key)
    out.push(key)
    fields(v, key + '.', out)
  }
  if (s.items) fields(s.items, prefix.slice(0, -1) + '[].', out)
  for (const sub of [...(s.anyOf || []), ...(s.oneOf || [])]) fields(sub, prefix, out)
  return out
}
for (const name of originals.values()) {
  const rows = lines.filter(l => l.startsWith('| `' + name + '` | ')).map(l => l.slice(2,-2).split(' | '))
  const copy = rows.map(r => r.at(-1))
  assert(copy.every(s => s.trim() && !/\p{Script=Han}/u.test(s)), name)
  assert.equal(new Set(copy).size, copy.length, name + ' repeats a prompt in its own tables')
  const receipts = rows.filter(r => r.length === 3)
  assert(receipts.length >= 2, name)
  for (const row of rows.filter(r => r.length === 4 && /^`\w+`$/.test(r[1]))) {
    assert(receipts.filter(r => r[1].startsWith(row[1])).length >= 2, name + '.' + row[1])
  }
}
const host = process.env.HANA_SERVER_ROOT
const validateHost = host && (await import(
  host + '/node_modules/@earendil-works/pi-ai/dist/utils/validation.js')).validateToolArguments
const seen = new Set()
let count = 0, actions = 0, keys = 0
for (const [, tag, name, source] of calls.matchAll(/^## T(\d\d) (\w+)\n.*?^```json\n(.*?)^```$/gms)) {
  assert(!seen.has(name) && index.get(name)?.tag === tag, name)
  seen.add(name)
  const {parameters:schema, description} = tools.get(name)
  assert(description?.trim() && !/\p{Script=Han}/u.test(description), name)
  const choices = schema.properties.action?.enum || paper.PAPER_ACTION_REGISTRIES[name]?.actionNames || []
  for (const action of choices) assert(schema.properties.action.description.includes(action+' — '), name+'.'+action)
  const samples = JSON.parse(source)
  assert(Array.isArray(samples) && samples.length, name)
  assert.deepEqual(sorted(new Set(samples.map(s => s.action).filter(Boolean))), sorted(choices), name)
  const paths = fields(schema), top = Object.keys(schema.properties).length
  assert.deepEqual([choices.length, top, paths.length-top, samples.length], index.get(name).counts, name)
  for (const sample of samples) {
    const result = validate(sample, schema, name)
    assert(result.ok, JSON.stringify(result.errors))
    assert(!validate({ ...sample, unexpectedKey:true }, schema, name).ok, name)
    if (validateHost) {
      const validateCall = args => validateHost(tools.get(name), { name, arguments: structuredClone(args) })
      assert.deepEqual(validateCall(sample), sample, name)
      assert.throws(() => validateCall({ ...sample, unexpectedKey: true }), name)
    }
    count++
  }
  keys += paths.length
  actions += choices.length
}
assert.equal(seen.size, tools.size)
console.log({ tools: tools.size, actions, keys, positive: count, negative: count, host: Boolean(validateHost) })
JS
```

第三组只在内存中生成十张角色卡的两个正文段，检查角色目录、标题、Skill 目录和字节数。另将正式登记通知与样例作逐字对照，检查原文里的占位符不会被再次替换，并核对两种独立核验的开场。这里不保存或覆盖任何角色。

```sh
node --input-type=module <<'JS'
import { readFile, readdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
const load = name => readFile('docs/prompts/' + name + '.md', 'utf8')
const [roles, methods, app, main, research, checks] =
  await Promise.all(['roles', 'skills-methods', 'skills-app', 'main', 'research', 'checks'].map(load))
const prose = text => [...text.matchAll(/^```text\n(.*?)\n```$/gms)].map(m => m[1])
const [common, researchRules, paperRules] = prose(roles)
const rule = { R: researchRules, P: paperRules }
const people = [...roles.matchAll(/^\| `([\w-]+)` \| `(# [^`]+)` \| (.+) \|$/gm)]
const local = new Map([...roles.matchAll(/^\| `([\w-]+)` \| ([RP]) \| (.+) \|$/gm)]
  .map(([, name, family, row]) => [name, [rule[family], row.replaceAll('<br>', '\n')]]))
const names = people.map(m => m[1]).sort()
const folders = await readdir('packages/hana-math/roles', { withFileTypes: true })
assert.deepEqual(names, folders.filter(d => d.isDirectory()).map(d => d.name).sort())
assert.deepEqual(names, [...local.keys()].sort())
assert.equal(new Set(people.map(m => m[2])).size, names.length)
const cards = people.map(([, name, heading, identity]) => {
  const agents = [heading, common, ...local.get(name)].join('\n\n') + '\n'
  assert.match(identity, name === 'main' ? /^[^.]+\. [^.]+\.$/ : /^[^.]+\.$/)
  assert(!agents.includes(identity) && agents.split(common).length === 2)
  assert.doesNotMatch(identity + agents, /\p{Script=Han}/u)
  return { name, identity, agents }
})
const bundles = [...methods.matchAll(/^```markdown\n(---\nname: ([\w-]+)\n.*?)^```$/gms),
  ...app.matchAll(/^````markdown\n(---\nname: ([\w-]+)\n.*?)^````$/gms)]
assert.equal(new Set(bundles.map(m => m[2])).size, bundles.length)
const dirs = ['roles/main/skills', 'roles/worker/skills', 'skills']
const lists = await Promise.all(dirs.map(dir => readdir('packages/hana-math/' + dir, { withFileTypes: true })))
const installed = lists.flat().filter(d => d.isDirectory()).map(d => d.name)
assert.deepEqual(bundles.map(m => m[2]).sort(), installed.sort())
const skillBytes = bundles.filter(m => methods.includes(m[1])).map(m => Buffer.byteLength(m[1]))
const total = values => values.reduce((a, b) => a + b, 0)
const rendered = (template, data) => template.replace(/{{(\w+)}}/g, (_, key) => {
  assert(Object.hasOwn(data, key), key)
  return data[key]
})
const part = (s, tag) => s.split('## ' + tag + ' ')[1].split('\n## ')[0]
const fact = prose(part(main, 'F1'))[0], sample = prose(checks)[0]
const [header, ...body] = sample.split('\n')
assert.equal(rendered(fact, { factId: header.split(' ')[2], statement: body.join('\n') }), sample)
const test = 'The outward conormal is radial.\n\n## Hypotheses\nAssume the free boundary condition.'
assert.equal(Buffer.byteLength(test), 82)
for (const factId of ['7c5a91de8420b613', '7c5a91de00000000']) {
  const statement = test + '\n  $\\delta$  {{factId}}\u2028\n\nEnd.'
  assert.equal(rendered(fact, { factId, statement }), 'Verified Fact ' + factId + '\n' + statement)
}
const audit = tag => prose(part(research, tag))[0]
assert.doesNotMatch(audit('V1'), /OPERATOR\.md|PROBLEM\.md|external_refs|glossary_introduces|coverage/i)
assert.match(audit('V2'), /^Independent Goal coverage check\./)
assert.deepEqual(audit('V2').match(/\b[A-Z]+\.(md|json)\b/g).filter((v, i, a) => i === a.indexOf(v)),
  ['STATEMENT.md', 'PROOF.md', 'DEFINITIONS.json'])
console.log({ roles: cards.length, agentsBytes: total(cards.map(c => Buffer.byteLength(c.agents))),
  skills: bundles.length, methodBytes: total(skillBytes) })
JS
```
