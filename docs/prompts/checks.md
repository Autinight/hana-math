# 装配演练与核对记录

[文案目录](README.md) · [工具与样本索引](catalog.md) · [收件人](inventory.md#交付给谁) · [原验收矩阵](../design/worker-validation.md) · [施工清单](../checklist.md)

**本页给接入者和审稿人。** 以下按目标行为审阅；[逐角色交接检查](#逐角色交接检查)记录拼起来才看得出的差异，[原稿检查](#本次实际检查)和[复查命令](#从工作树复查)另列。这些表不进入模型。静态拼装不能替代数学核验、授权、宿主投递或工作区隔离的实测。

## 先选上下文

按可信项目、会话、人员、授权版本和实际任务取以下各列。表中的「＋」是组合，「或」是互斥。本人卡已按[角色表](roles.md)包含 W 和组内规则，任务里不重复粘贴。模板开头、正文和收件人须同时匹配。工具使用[裁剪后的集合](inventory.md#交付给谁)，C 只在发生对应结果时出场。

| 入口 | 拼装顺序 | 有条件添加 | 混进去就有问题的内容 |
|---|---|---|---|
| 新持久 Main | 本人卡，M1＋M2，启动合首拍 M3 | 已挂载 R3、子题或派生 S2、审查涉及的 S1；无调度不发 M3 | 旧槽位、模型配置、等候命令、未授权人员 |
| 在任 Main | F1、H1、H2、D1 或授权变化各自成文 | 有未确认的到期点则另给 M3；换任或恢复按 M4 补缺 | 逐 Fact 重播策略、补发历史余额、伪造已读 |
| 普通 Worker | 本人卡，R1 | 获准的 R3、实际切换或建议 R2；同轮只补 V3，新轮 R1＋R4 | 同一会话重复领题、把建议当改派、固定检索清单 |
| 候选核验 | 本人卡，V1 首行＋V0＋V1 余文 | 经确认的原文入口 | 覆盖问题、原题、作者的补充元数据、其他候选的判词 |
| 覆盖核验 | 本人卡，V2 首行＋V0＋V2 余文 | 限三份文件与本次 T10 | V1、候选证明复审、联网查源、从索引引入新前提 |
| 限时 | 规划 Main 收 B1，Worker 收 B2，正常总结 Main 收 B3 | 后续 Worker 会话 B2＋R4；总结含实派任务和终态证据 | 持久派工、私有池、Beat、成功交卷后照常开新轮 |
| 只读咨询 | Explorer 本人卡，E1 或 E2 | 当次可见的 R3 资料 | 写入、送审、私人笔记、普通 Worker 的新增图权限 |
| 分支 | Refiner 本人卡，Q1 和可读 Q2。分支 Worker 用本人卡＋Q3 | 分支 Worker 续轮按 R4；协调者收 Q4 或对应审核回执 | 主线委托、主线收件人、发布决定、未经引入的前提 |
| 论文 | Editor 本人卡＋P1 或 P2。子角色各用本人卡＋P3＋P4 至 P7 中的一项 | 有关文件取 P9，完成送 P8 | 首稿与修订叠加、并发改同一文件、盲读材料带来源提示、他人代记判词 |
| 进展报告 | [独立作者](auxiliary.md)身份＋契约＋一次 W，含写作要求、原题和去标识资料包的当次消息 | 仅指定语言和有依据的叙述 | 项目工具、内部编号、作者履历、后台状态、编造的证明 |
| 外部助手 | 宿主身份＋实际可见管理动作 | 用户意图对应的外部 Skill | 研究角色卡、操作示例里的真实授权、私有池全量配置 |
| 只读探针 | 获准的隔离诊断与本次读取计划 | 仅宿主 `read` 和合成输入 | 把读到的角色文件当工作指令、数学判词、真实项目材料 |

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
| T20 返回 `pending` | Worker 结束当次发言，核验会话只收候选材料 | 发正式编号、宣布完成、重复提交或交卷 |
| V1 退回式 (3) | `incorrect` 说明错误，`incomplete` 指缺步骤，`unresolved` 指证据不足。分类缺省或为 `null` 时仍须送达摘要、位置、问题和修订建议 | 将核验器故障写成错误判词，或把缺证据说成已得反例 |
| V1 通过 | 还须独立核对写入与回读。未确认登记时不引用 | 用工具调用成功、报告存在或 V1 判词冒充登记 |
| 登记可证 | Main 收 F1。Worker 可用已验限定命题交 `completed`，保留条件 | 只给八位前缀，或在 F1 附加剪枝、全局审查、继续派工 |
| 结清 | H1 传原摘要、编号和一次余额。Main 仍要处理 $0\notin\Sigma$ | 把一个局部交卷当作原题已解。没有 H1 就编一句成功总结 |
| 另有覆盖任务 | V2 判断该已验结论单独未覆盖另一分支。候选正确性不因此撤回 | 把定义索引当作额外引理，或为每次交卷强制增加覆盖审核 |

下面是一次合成登记通知。测试时**逐字比对**，包括换行和附加假设。故意让另一个编号 `7c5a91de00000000` 共用前八位。除了给定的正式正文，通知没有其余字段。

```text
Verified Fact 7c5a91de8420b613
Let $\Sigma$ be a smooth compact free boundary minimal surface in the closed unit ball in $\mathbb R^3$. If $0\in\Sigma$, then $\operatorname{Area}(\Sigma)\geq\pi$.
```

另取 [B11](../checklist.md#b1-正式数学文本与归档原文) 的 82 字节命题。正文里的 `## Hypotheses` 与末句必须保留。登记可确认而正文取不到时只给 F1 的异常版本。命题、证明和直觉的边界由正式记录给出。

## 容易冲突的边界

沿用 [J01](../checklist.md#j-联调与交付) 的合成人员，Capacity 为 4。依次核对在途状态，不从消息条数算账。

| 事件 | 可用点数 | 审阅重点 |
|---|---:|---|
| 授权 Talent 3、Iris 1、Rowan 1、Sage 1 | 4 | 空池、未保存、显式空名单分别处理，授权本身不启动 |
| Iris 受理，再确认启动 | 3 | 同一任务只预占一次 |
| Rowan 启动 | 2 | Iris 的委托不变 |
| 建议 Iris，改派 Rowan | 2 | 原建议不换题，改派在确认后才换题 |
| 申请 Talent 被拒 | 2 | 无排队，余额恢复时不自动重发 |
| Iris 的 Fact 登记、交卷已存但清理中 | 2 | 登记和交卷都不能单独释放余额 |
| Iris 实际结清 | 3 | 首次结清只报一次 |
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

### 已定规则与后置事项

按[决策与验收边界](../checklist.md#x-已定规则与实施边界)装配。首版按 App 私有会话、任务与实际交付取证，不把原生私有子线程或展示写成现有能力。

| 条目 | 现稿处理 |
|---|---|
| X01、X02 | 新模式只有 Austin 本人或经核实的 Director 能扩大名单。父子共用额度，子项目只继承显式授权子集。点数配置取正整数，余额可为零。精炼须同时有名额和点数。 |
| X03 | T21 长文首调非空且明确未完。T23、T26 缺省 `structure`，可直接 `full`。T27 不做三组独立续页。 |
| X04 | 三组退稿只变更分类，摘要、位置、问题和建议均可读。缺分类不得触发“只有建议”分支；旧记录或异常缺证如实标注。 |
| X05 | 保留精炼专属约束和决定路径。分支 `gm_get` 被拒而主线 `guidance` 可能仍能经 T07 读取的差异单列，不据此授权或替项目决定继承 |
| X06、X07 | 不依赖 Hook 或逐请求快照。交接依靠已知状态、当次消息和可用的状态查询 |
| X08 | 未以离线结果推断真实模型能力、成本、拦截原因、Windows 实机、真实长稿或线上使用效果 |

## 逐角色交接检查

**复核口径。** 采用[目标契约](../design/role-writing-contract.md)和未改变的权限。先把身份、W、组内规则和本人段拼成一张卡，再放入本阶段可见的 A、B 和第一条消息。只在动作实际发生后加入 C、可信结果和后续消息。另开会话只用本次绑定能重建的材料，不假设能读前一位或上一轮的历史；同会话只看增量。以下每行用两条相近路径对读，检查仅凭模型可见的英文是否足以作出不同决定。它们是装配对照，不是要逐条新增的测试。

| 谁在什么时刻作判断 | 顺序与分叉 | 修订后应能区分 | 合成回归通过的用例关键词 |
|---|---|---|---|
| 外部助手、Director | 初次授权与保存 → 已备项目由 T03 启动，或走 T54 自身的准备、建项与启动；换会话先查原单 | 明确空名单、尚未授权、已建未启、曾启动不同。重放按原署名和实际状态；普通助手不因持有旧管理权就能扩名单。 | C06、X01、T54。`C06 X01 ordinary creator`、`C06 C07 C08 verified Director`、`director can create and start` |
| 新、旧 Main | M1＋M2＋M3 → T02 → M4；旧项目以 L1 替换人员和操作段 | 新池不见槽位和选模；旧项目恢复和退出不用罗马名、点数。换任只取一次当前余额，不能再用历史 H1 的余额。 | C08、F01、J06。`C03 C08 F01`、`Legacy Main sessions recover`、`F10 F13 replacement Main` |
| 审查中的 Main | 12:30 收 M3 未确认 → 12:34 收 F1；另一组已确认 | 前者另附同一待办，后者只给 F1。两组命题逐字一致。16:00 两项同刻到期，只确认控制仍欠战略。 | F06、F08、F11–F13。`F11 F12 F13 event exhaustion`、`F12 acknowledge during final recipient check` |
| 带子项目的 Main | T11 派出 → S2 → T02 停研究员或 T04 暂停、停止、完成 | 子题得到真实假设和范围；明确说明不同动作的影响。子项目编号不直接当作主项目结论。 | X02、T11、D41–D44。`X02 D21 explicit child grants`、`D11 D41 C08` |
| 普通 Worker | R1 → 建议 → 送审 → V3 → 改派 R2 → 迟到的旧回执 | 建议未换题。改派才替换任务和绑定。旧反馈保留原题版，不能把旧稿提交到新题。 | D31–D33、E02–E06。`D31–33 D42–43`、`E02 E03 offline Pi`、`E04 E05 E06 same assignment` |
| 冷启动 Verifier | V1 或 V2 首行＋V0＋本次材料 → T10 | 只看候选及其前件，或只检查一个已验结论对原题的蕴含。缺证明与审查工具中断不同；仅写入确认后说已提交。 | E07、T10、X04。`same-round reject-repair`、`coverage: registered verifier report` |
| 恢复工作的 Worker | T20 待审 → 同会话 V3 或新会话开工块＋R4 | 只选一次判定，位置、问题原文和建议不依赖可选分类；前件漂移、明确未登记和登记不明各有去向。 | D14、E07、F10。`E07 X04 gap at equation`、`E07 a long review`、`D14 D22 J06` |
| 限时 Main、Worker | B1＋T05 → B2＋T07 → T20 或 T09 → B3 | 初始建议、实际派工和原题各有来源。无交卷才可能有后续轮；最终总结无 T05，附卷编号与运行成果分列。 | B21–B24、T05–T09。`B2 bounded handoff`、`registered tools -> real service/session/context/Python` |
| Explorer、咨询方 | E1 → E2 → T14 | 第二轮失败仍可能读到首轮建议。按答复轮次和完整性标明；节选不能替代最后的限定条件。 | C08、T14。`Explorer keeps the actual answer turn`、`Explorer marks incomplete advice` |
| Refiner、分支 Worker | Q1 → 带任务号的 Q2 → Q3 → V1 → Q4 → T33 或 T44 | 分支默认范围不等于任务约束。交卷引用不等于已通过闭包检查；同名状态不替代审核快照。独立覆盖有需要才走 V2，授权决定另走 T48。 | X02、T33、T48。`T33 branch selection`、`completed project refinement stop_worker` |
| Editor | P1 或 P2 → T41 → P8 → T42 或外部 T34 | 续办不重置轮次。运行号、独立记录与晋升分开。复查失败不把冻结稿说成草稿，诊断缺档不重复派工。 | B31、B32、T34、T42。`full dual-pipeline lifecycle`、`B32 scan explicit unfinished` |
| Writer | P3＋P4 → T35 → T37 → 单人编译或批次交回 | 明确谁维护入口和共享文件；现图同号不能替代固定版证明。并行作者不争用同一编译结果。 | T35–T38。`checkPaperFileAccess`、`Phase 4A & 4B: Pinned Proof Artifact`、`real local pdflatex` |
| Citation | P3＋P5 → T40 → P8 | 写前建池、增补文献与正文审计互斥。书目改动报 Editor 重编；无 T38。 | T40。`citation audit and delivery`、`citation recheck uses its own verified source` |
| Referee | P3＋P6 → T39 → 再审 | 原问题沿用原编号，新发现不能复用旧号。怀疑源证明有缺口只通知主编核对，不向盲审开放来源。 | T39。`paper internal tools enforce strict role isolation`、`cold-start Round 2 diff` |
| Reader | P3＋P7 → T37 | 只给获准简报。当前稿输出路径与基稿既往诊断各自定位；缺少比较材料不捏造已解决项。 | T37、T42。`paper internal tools enforce strict role isolation`、`full dual-pipeline lifecycle` |
| 报告作者、探针 | 各自独立的辅助请求 | 作者只用去标识资料包，不能把直觉当依据；探针只读隔离合成材料，读到身份文件不承担其中职责。 | T01、T55。`report assembly preserves mathematics`、`all added contextual documents` |

**核对范围。** 末列以 `node --test` 输出的用例名片段定位。各行与[设计验收矩阵](../design/worker-validation.md#实施前的验收清单)共用[原任务的验证结果](../checklist.md#验收记录)。其中调用者、回执和会话均用合成数据，数学引擎与正文读回调用 Python Core，另用离线 Pi 观察首份请求。真实会话最终下发仍见 T59 与 H。

## 本次实际检查

按 [App 入口](../../packages/hana-math/index.js) 给研究视野传入私有池，并分别核对预览具备和缺少文档能力的宿主。完整注册有 81 个工具，含 288 个动作。顶层键 745 个，嵌套路径 177 条。各声明内的同一路径只计一次。宿主缺少预览能力时少一个入口。各角色的选择和授权上限见[收件人](inventory.md#交付给谁)。

[调用样本](calls.md) 的 361 组输入逐组通过声明校验。加上未声明的顶层键后均被拒绝。匹配的官方参数校验器对这两组输入给出相同结果，合法输入的实值未被改写。这一步不发起真实任务。角色卡的 `prompts.agents` 合计 10,648 字节，11 份 Skill 的名称与目录相符。六份方法正文合计 4,805 字节。参见[施工验收](../checklist.md#验收记录)中的实际请求副本、分支流程和宿主边界。

### 首次落盘的历史记录

以下保留修订前的检查，基于[入口清点时的工作树](inventory.md)，使用 Node 26.13.1、Python 3.12.14 和合成输入。字节数、样本和旧程序回归按当时版本解读。

| 检查 | 本次结果 | 证据界限 |
|---|---|---|
| 收集注册声明，对照 T 表和 Markdown | 57 个工具，200 个动作，506 个顶层、139 个嵌套命名键。按路径比对类型、必填与可空。每个已注册动作有成功与另一种情况的回执 | 注册时提供占位服务。预览的 `read` 和 `requestView` 四种组合只有两者同时具备才注册 T57 |
| 角色与工具范围 | 核对 13 组实际声明集合。另从文稿选装 T01–T05、T07、T10、T11、T33、T37 的关键角色分支。T33 外部管理者 10 项、Refiner 13 项，T37 Referee 和 Citation 各两项、Reader 三项 | 以研究绑定、独立咨询、精炼及论文角色工具表为准。持久 Main 的管理入口单独增补。以静态拼装检查跨角色措辞，实际权限仍须由引擎和宿主验证 |
| 文案重复检查 | 逐句比对 A、B、C 表的英文整格。相同文案只保留在不同工具各自需要的参数路径。同一工具内的批量派工、核验意见等已分清共用规则与单项含义 | 逐字检查用于定位复写。另用上面的正反情景核对语义、权限与时序，未据此推断真实模型理解效果 |
| 模板代入 | 逐字比对 557 字符委托、同前缀的两个 Fact 编号、82 字节含二级标题的正文、40,000 字节以上的长文和三态交卷。两种策略各配控制、战略、同刻两项。核对 V1/V2 开头和盲读模板没有夹带另一套指令 | 一次代入合成正文，含多字节字符、换行、缩进、TeX、模板串、U+2028 和 U+2029。没有模拟宿主传输成功或自动生成数学判词 |
| [现行输入样本](calls.md) | 从 Markdown 重读 257 组，通过公开声明校验。各加一个未知顶层键，257 组均被拒。另查[目标接口示意](examples.md#目标接口示意)的 11 组 JSON 语法 | 现有输入另按入口抽取归一化与动作校验例程，论文调用用空处理器，T02、T04 模拟可信项目绑定。没有在用户项目执行动作。目标示意不是现行 Schema 回归 |
| [错误索引](recovery.md) | 三处显式分支抽取去重后 209 个代码都能查到去向 | 取 `error-catalog.mjs` 的显式分支与 Goal 恢复字典、研究入口两组消息字典、环境诊断消息字典。其他动态错误用[共用回执](receipts.md)，不假定已列全所有异常 |
| [十张卡](roles.md) | 按规定段序拼合，检查单句身份、英文、一次 W、角色对应和 UTF-8 正文预算。`prompts.agents` 共 10,850 字节，最长 1,314 字节 | 沿用[原预算](../../tests/contract-budget-and-hygiene.test.mjs)，没有用旧身份口号、散列或固定 P1–P6 标题替新稿背书 |
| [研究 Skill](skills-methods.md)及[外部 Skill](skills-app.md) | 抽出 11 份正文，YAML 名称和路径一致。6 份研究方法共 4,805 字节，最长 865 字节。五组 Worker 选择入口指向相应方法 | 隔离副本使用原 [Skill 测试](../../tests/skill-contract.test.mjs)检查 14 个外部 Skill 示例及负例，2/2 通过。原夹具的项目结果页缺完整观测字段，结果分页用专测核对 |
| 现行程序定向回归 | 下节两组共 20 个文件，269/269 和 137/137 通过，合计 406 个用例 | 覆盖输入、回执、核验读证、交卷、论文、精炼与研究视野。使用合成夹具，旧事件和交付测试只反映现状 |
| 现行文案预算对照 | [原测试](../../tests/contract-budget-and-hygiene.test.mjs) 5/6 通过。T01–T48 原 Description 共 11,218 字节，超 11,200 字节上限 18 字节。重写 A 表同口径为 6,566 字节 | 只比较直接 Description，未计参数、变体、运行时追加内容或完整请求。现行程序的超限仍在 |

本次只改交接文档、文档入口与文档检查范围。没有改变员工身份、签名、授权、运行数据、模型调用或 App 行为。未做全量测试、真机与隔离 Host 验收、打包、安装或发布。新文本接入时再对[宿主验收](../checklist.md#h-宿主与隔离验收)逐项留证。

## 从工作树复查

在仓库根使用项目配套 Node。第一组核对链接、源稿与生成结果，并运行实现和预算回归。下文的角色与工具样本检查独立执行。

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

第二组调用注册器，核对同版目录、逐字段英文、动作、条件回执和正反样例。`HANA_SERVER_ROOT` 指向匹配的本地官方 Server 时，加跑其参数校验器。输出的 `host` 只表示这一步是否执行。这里仅在内存中注册，真实服务行为另验。变更声明时同步更新[工具索引](catalog.md)、文案、样例与[验收记录](../checklist.md#验收记录)。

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
const [calls, catalog, checklist, ...texts] = await Promise.all([
  load('calls.md'), load('catalog.md'), load('../checklist.md'), ...chapters.map(p => load('tools/' + p))
])
const spec = new Map([...checklist.matchAll(/\*\*T(\d\d)\*\* `(\w+)`/g)].map(m => [m[1], m[2]]))
const sorted = xs => [...xs].sort()
const lines = texts.join('\n').split('\n')
const desc = lines.filter(s => s.startsWith('| [T')).map(s => s.split(' | '))
assert.deepEqual(sorted(desc.map(r => r[1].replaceAll('`',''))), sorted(spec.values()))
const index = new Map([...catalog.matchAll(/^\| T(\d\d) \| \[`(\w+)`\].*? \| ([\d—]+) \| (\d+) \| ([\d—]+) \| \[(\d+) 组\]/gm)]
  .map(([,tag,name,...numbers]) => [name, {tag, counts:numbers.map(n => n === '—' ? 0 : Number(n))}]))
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
for (const name of spec.values()) {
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
