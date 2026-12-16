# Paper Studio：从研究成果到冻结稿

[文档索引](../README.md) · [证明版本与精炼](../architecture/proofs.md) · [用户入口](../../packages/hana-math/README.md#论文paper-studio)

本文说明现行的写作分工和交付检查。改流程时先分清两个问题：**主编应怎样组织写作，以及程序凭什么把这一版标记为 `READY`。** 前者由主编和角色指令执行，后者取决于当前稿件、来源、编译和审阅证据。进展报告是另一条流程，不经过论文终审。

## 先固定要写的数学结果

外部助手用 `math_paper` 选一个或多个源项目，也可以从已固定的证明版本创建稿件。先确认主定理、核心推论和假设范围。通过证明版本建稿时，来源随稿件固定，规范指针后来改选另一版不会自动换稿。检查来源问题时，从[来源读取器](../../packages/hana-math/paper-studio/paper-source-reader.mjs)追溯绑定和事实有效性。

作者可以重新组织证明、合并引理或改用更清楚的记号。不得弱化结论、增加未经说明的假设，也不能把研究笔记当作已验引理。发现真实缺口时，在正文中用单行 `[GAP: 具体缺口]` 标明缺失的推导并报告，例如 `[GAP: The boundary term lacks a sign estimate.]`。不要只写 `[GAP]` 或藏进 TeX 注释。需要改证时走[独立精炼流程](../architecture/proofs.md#交给论文)，论文写作本身没有改写源事实的权限。

## 谁能读什么、写什么

| 角色 | 工作职责与约定边界（不等于程序已逐项强制执行） |
|---|---|
| Editor 主编 | 按需查源图、笔记和 Matlas，确定目标、派工和交付。直接编辑限于 `OUTLINE.md`、`BRIEF.md`、`NOTATION.md` 和 `STYLE_GUIDE.md`；正文、台账及独立审查记录由相应角色负责。 |
| Citation 引文员 | 查源资料、Matlas 和网页，维护 `REFERENCE_LEDGER.json` 与 `refs.bib`。分别核查文献是否存在、正文是否准确使用了它。 |
| Writer 作者 | 离线查源图与笔记，写当前版本的正文和 `NOTATION.md`，请求受管编译。不能自己改 `refs.bib`。 |
| Referee 审稿人 | 不看源项目，不联网，只按稿件独立审查数学推导，通过 `paper_review_submit` 交卷。 |
| Reader 读者 | 同样不看源项目，不联网。记录难读的位置、原因和建议保留的段落，不裁决证明，也不自行启动修订。 |

### 独立记录的写入权限

**现状与缺口。** 主编没有引文台账和盲审的专用提交工具，但[文件权限](../../packages/hana-math/paper-studio/paper-roles.mjs)对主编写入只排除了稿件目录。通用 `paper_file` 的 `write` 和 `patch` 仍允许写根目录台账及未冻结版本的审查记录。[冻结保护](../../packages/hana-math/paper-studio/paper-store.mjs)只覆盖相应版本目录。[交付服务](../../packages/hana-math/paper-studio/paper-service.mjs)会读取这些证据；这说明记录归属未被充分保护，不能据此认定其他交付条件均可跳过。

**待修与验收（B31）。** 从[工具处理器](../../packages/hana-math/paper-studio/paper-tools.mjs)分别用主编身份写入和补丁修改。允许上述规划文件；拒绝正文、书目、台账、引文审计、盲审及 Reader 诊断记录，核对拒绝前后内容不变。对照引文员经 `paper_ledger_update` 写台账、同步书目和提交审计，盲审经 `paper_review_submit` 交卷，Reader 仍可按[派工模式](../../packages/hana-math/paper-studio/paper-dispatch.mjs)写入对应诊断，包括已冻结版本允许的读后诊断。系统初始化和冻结保护不变。

## 首稿怎样推进

以下阶段编号与[主编启动指令](../../packages/hana-math/paper-studio/paper-service.mjs)一致。改动阶段提示时应同时检查各角色实际收到的输入和应交回的文件。

**0　确定论证次序和文献。** 主编在 `OUTLINE.md` 写出推导主线，分别指出问题源头、已有结果、同类方法和直接依赖。引文员核实来源，记录选用理由、适用条件和可定位的原文。只见摘要时注明范围；检索命中不等于已经核实。无需凑引文数量。

**1　先写陈述。** 作者直接在 `versions/v1/manuscript/sections/` 下写必要定义、主定理、引理及其衔接，证明位置用 `% PROOF_TODO` 标记。`NOTATION.md` 区分跨节记号和节内临时记号。主编对照原目标，读者跳过证明检验逻辑是否连贯。不要再维护另一套会与正文分叉的陈述副本。

**2　补齐证明。** 先写关键引理，再写依赖它的章节；独立分支可并行。若上游陈述必须改变，作者以 `SKELETON_ADJUSTMENT` 报告给主编，由主编统一调整所有引用处。正文中的临时标记必须清掉。

**3　回写总览。** 证明与标签稳定后，由同一作者统稿引言、摘要和有实质内容的评注。结论的适用范围须与正文相符。再编译全稿，排除未解析的文献引用和交叉引用。

**4　终审和交付。** 审稿人独立核对数学，引文员逐处核对引文，主编对照目标和关键数值。修订后检查证据是否仍对应当前文件。`paper_deliver` 形成交付判定。定稿后的 Reader 阅读报告单独保存，不阻塞 `READY`，也不授权下一轮改稿。

## 为什么编译成功仍是 DRAFT

[交付服务](../../packages/hana-math/paper-studio/paper-service.mjs)读取当前文件、来源和回执，交给 [evaluateReadinessGate](../../packages/hana-math/paper-studio/paper-review-schema.mjs) 判断。按以下次序查 `blockers`，不要只查目录中是否有 PDF。

1. **编译。** PDF 必须非空，编译摘要与当前稿件一致。悬空引用、未解析引文及扫描器识别的[未完成标记](#未完成标记的交付检查)会阻止 `READY`；排版溢出仅作警告。
2. **来源。** 挂载的主结论仍须有效。源码完整、排版成功不能使被撤销的依据重新有效。
3. **引文。** 检查正文实际使用和随包分发的材料。弃用的失败调查保留历史，不单独阻塞。稿件有引文时还要检查正文语境的审计；同一个引文键移到另一条定理下，旧审计可能失效。无法可靠确定差异时重新查全稿。
4. **数学。** 首稿和 `math` 修订需要对应正文的独立审稿。仅改书目时，正文摘要可能不变，但编译仍须重做。已核实的非数学微改确认、逐条注明理由的审稿问题豁免留有警告，不能代替编译、来源或引文核验。

判定通过才晋升当前版本。交付材料为 `main.pdf`、`arxiv-source.zip` 和 `DELIVERY_MANIFEST.md`。核对清单里的版本、状态、阻断项及例外；能导出材料不表示已达到 `READY`，更不表示已向外部投稿。

### 未完成标记的交付检查

**现状与缺口。** [扫描器](../../packages/hana-math/paper-studio/paper-review-schema.mjs)逐行检查[去除注释后的 TeX 正文](../../packages/hana-math/paper-studio/paper-citation-context.mjs)。合成测试固定其他条件为通过，结果如下；这是判定器的结果，不代表实际稿件已编译或交付。

| 残留内容 | 当前判定 | 交付要求 |
|---|---|---|
| 单行 `[GAP: missing argument]`、`TODO:`、`FIXME:` | `DRAFT` | 继续阻止 `READY` |
| 裸 `[GAP]`、跨行的 `[GAP: …]`、注释中的 `% [GAP: …]` | `READY` | 兼容识别遗留的显式缺口标记，指出文件与位置 |
| `% PROOF_TODO` | `READY` | 阶段 1 允许占位和编译；交付时仍有占位则为 `DRAFT` |

**待修与验收（B32）。** 对系统约定的缺口和占位标记，交付前检查原始稿件中对应的正文或注释，不依赖去注释后的引文文本。保留普通注释、转义百分号和无关数学用语的对照，不能按关键词推断证明是否完整。两条交付入口 `paper_deliver` 与 `math_paper(deliver)` 都要覆盖首稿与修订；移除标记、更新受影响的证据后，合格稿仍可通过。数学正确性由独立审稿判定。

## 修订怎样继承证据

**5　受指导修订。** 用户从冻结的 `vN` 发起 `polish`，主编在 `v(N+1)` 工作。新稿若未通过，原冻结稿不变。选择 `theme` 说明想怎么改；交付的 `revisionScope` 描述实际改动。交付时省略范围按 `math` 检查，不因起草计划写着“润色”就自动放宽。

| 实际改动 | 检查重点 |
|---|---|
| `math`：陈述、公式、论证或结构 | 回到受影响的陈述和证明，复核目标、引文、编译和盲审。 |
| `citation_only`：书目、引文或文献背景 | 核对受影响的文献与正文语境，不要求新的数学盲审。 |
| `prose_only`：不改数学的文字或版式 | 重新编译；无新审计时，只有冻结 `READY` 基稿且引文语境摘要一致才可沿用旧证据。 |

## 定向验证

```sh
node --test tests/paper-studio-roles.test.mjs tests/paper-studio-tools.test.mjs
node --test tests/paper-studio-v2-citation.test.mjs tests/paper-studio-citation-context.test.mjs
node --test tests/paper-studio-compile.test.mjs tests/paper-studio-integration.test.mjs
```

软件测试、真实 TeX 编译、真实模型对长稿的审阅分别留证。后两项不能从软件夹具的通过次数推断。
