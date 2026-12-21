# Paper Studio：从研究成果到冻结稿

[文档索引](../README.md) · [证明版本与精炼](../architecture/proofs.md) · [用户入口](../../packages/hana-math/README.md#论文paper-studio)

本文说明现行的写作分工和交付检查。改流程时先分清两个问题：**主编应怎样组织写作，以及程序凭什么把这一版标记为 `READY`。** 前者由主编和角色指令执行，后者取决于当前稿件、来源、编译和审阅证据。进展报告是另一条流程，不经过论文终审。

## 先固定要写的数学结果

外部助手用 `math_paper` 选一个或多个已就绪的 Objective 项目，也可以从其中已固定的证明版本创建稿件。新建时先确认主定理、核心推论和假设范围。直接建稿固定每个依赖节点的证明编号及原文摘要；通过证明版本建稿则绑定该版本。换证或改选维护版本都不改变已存稿件的来源。已撤销的证明不能支持交付，其他稿件采用的同命题有效证明不因此失效。检查来源问题时，从[来源读取器](../../packages/hana-math/paper-studio/paper-source-reader.mjs)追溯绑定和事实有效性。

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

**B31 记录归属。** 主编使用 `paper_file` 写入或打补丁时，[文件权限](../../packages/hana-math/paper-studio/paper-roles.mjs)只允许上表四份规划文件。引文员通过 `paper_ledger_update` 更新台账、同步书目和提交审计。盲审通过 `paper_review_submit` 交卷。Reader 只能写[本次委托](../../packages/hana-math/paper-studio/paper-dispatch.mjs)指定的诊断。

派工前按版本、角色和轮次查在途任务与已交卷记录。Writer 的许可范围不能重叠，同卷上指向同一文件的不同写法也算重叠。[冻结后](../../packages/hana-math/paper-studio/paper-store.mjs)不再接受该版的审稿、引文审计或编译写回。读后诊断和独立的台账更新仍可进行。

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

**B32 缺口与占位。** 阶段 1 可以带占位编译。`paper_deliver` 和 `math_paper(deliver)` 终审时都按[同一份源文件规则](../../packages/hana-math/paper-studio/paper-citation-context.mjs)检查 `.tex`、`.inc`、`.bbl`、`.sty`、`.cls`、`.def`、`.clo`，扩展名不分大小写。[扫描器](../../packages/hana-math/paper-studio/paper-review-schema.mjs)直接读原文，保留注释和位置。首稿或修订中若有 `[GAP]`、跨行的 `[GAP: …]`、`TODO:`、`FIXME:` 或 `PROOF_TODO`，交付会列出文件与位置。清除标记后仍要更新受影响的证据，数学正确性由独立审稿判定。

## 修订怎样继承证据

**5　受指导修订。** 用户从冻结的 `vN` 发起 `polish`，主编在 `v(N+1)` 工作。新稿若未通过，原冻结稿不变。选择 `theme` 说明想怎么改；交付的 `revisionScope` 描述实际改动。交付时省略范围按 `math` 检查，不因起草计划写着“润色”就自动放宽。

| 实际改动 | 检查重点 |
|---|---|
| `math`：陈述、公式、论证或结构 | 回到受影响的陈述和证明，复核目标、引文、编译和盲审。 |
| `citation_only`：书目、引文或文献背景 | 重新核对文献和语境。只有全部非 `.bib` 文件的 `texDigest` 与基稿一致时，才可沿用基稿盲审。 |
| `prose_only`：不改数学的文字或版式 | 重新编译。沿用盲审须有一致的 `bodyDigest`，沿用引文审计还须有一致的 `citationDigest`。 |

沿用前核实基稿已冻结为 `READY`、文件仍与冻结摘要一致。用完整文件计算上表中的摘要，供人阅读的差异预览即使截断也不影响判定。正文比对只忽略可识别的独立导读句、普通注释和纯文本段内的空白差异，保留公式、命令和注释续行的影响。缺少证据或改动超出范围时按 `math` 复核。本版盲审后又改稿，`confirmMicroEdit` 也要求与审稿时的正文摘要一致。

**审稿结论。** 合并本轮问题和前轮处理结果。若仍有未解决的必修项，结论须为 `reject` 或 `major-revision`。没有必修项时用 `accept` 或 `minor-revision`。提交与终审均检查这一条件。交付时逐条核对获准的豁免和理由。

**冻结与重交付。** PDF、源码包和清单齐备后，连同修订范围、豁免和微改依据一起记录摘要。再次交付沿用原决定，复核来源、原稿和三份原件。旧版缺摘要、文件损坏或来源失效时说明原因并保留原件。若上次冻结后未能更新当前版本，省略版本的交付和两个修订入口会先复核最新冻结稿。只有复核通过才补齐指针并允许从该版修订。

## 定向验证

```sh
node --test tests/paper-studio-roles.test.mjs tests/paper-studio-tools.test.mjs
node --test tests/paper-studio-v2-citation.test.mjs tests/paper-studio-citation-context.test.mjs
node --test tests/paper-studio-compile.test.mjs tests/paper-studio-integration.test.mjs
```

软件测试、真实 TeX 编译、真实模型对长稿的审阅分别留证。后两项不能从软件夹具的通过次数推断。
