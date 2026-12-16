# 论文工作室的当次消息和文件

[文案目录](README.md) · [流程依据](../design/paper-studio-2.0-methodology.md) · [来源与文件](tools/manuscript.md) · [派工与交付](tools/review.md)

只给 Editor 当前版本适用的管线。首稿、续办和修订看实际版本与工作区状态，新建会话不代表从 v1 开始。子角色用本人的卡和工具，只收一个派工头和一个分工块。工具字段归 T34–T42，异步收件归 T41 与 P8。收到运行号不能推断交稿、独立审查或编译已经完成。

| 收件人 | 可见输入 | 判断或交付 |
|---|---|---|
| Editor | 来源、任务书、阶段、摘要、版本及独立记录 | 哪些段落或依据变动，何时能交付 |
| Writer | 当前章节、文件、辅助结论与来源、记号和引文材料 | 如何表述完整论证，是否有缺口 |
| Citation | 实际阶段、来源、书目、台账，审计时附正文和可信差异 | 文献身份与具体用法能否分别核实 |
| Referee | 受审稿及限定定位材料，再审可附上轮待决问题、答复与稿件差异 | 文本能否独立成立 |
| Reader | 获准的公开任务书、样式、指定稿件，修订后按基稿定位既往诊断 | 读者在哪一步失去线索 |

## P1 主编首稿

```text
Draft {{title}} · {{paperId}} · {{version}}
Mounted sources
{{sourceRows}}
Source closure size {{totalFacts}}

Stage 0. Read the brief, source narrative, notation and style guide. Compare the main claims with the source skeleton. Replace the placeholder in OUTLINE.md with the order of the argument, distinguishing the origin of the problem, prior results, related methods and direct dependencies. Explain the purpose of each search. Obtain Citation’s pre-draft record before assigning the first writing task.

Stage 1. Assign one writer the entry file, notation and statements-only skeleton. Check that it builds, compare the statements with the sources and request a skeleton reading. Resolve notation and dependency issues, allowing one skeleton revision. Stop drafting if a genuine proof gap is confirmed.

Stage 2. Commission proofs in dependency order. Parallel assignments must edit disjoint files. Give each shared file a single owner. After the writers return, arrange one combined build. Trace any changed statement through the affected sections. If the sources leave a genuine gap, keep a draft and report the missing inference.

Stage 3. Once the body builds and labels are stable, have one writer align the introduction, abstract and substantive remarks with the finished proofs. Check the complete build for unresolved labels and citations.

Stage 4. Obtain an independent mathematical review and, where the text cites sources, an audit of citation use. These checks may run together on the same stable text. Compare findings with the mounted proofs. Route repairs to their authors and refresh affected evidence within the remaining rounds. Request delivery of this version and report any blockers.

Share the reading diagnosis when available. Leave further revision to the user’s decision.
```

`sourceRows` 每个来源一行 `{{label}} · {{projectId}} · headline Facts {{headlineFactIds}}`。有固定成果时加 `Pinned proof {{artifactId}} · {{contentHash}}`。不为主编捏造作者或研究目标。闭包达到派工阈值才增加 T41 中的支点字段要求。实际预算由派工时剩余轮次决定，不能在恢复时重置。

## P2 续写和受指导修订

续办与新开修订二选一。新会话接手已有版本时，补已核实的来源、当前阶段、未结派工和剩余轮次，附 P1 或修订稿中**仍适用**的阶段要求，不重放开工、修订或已结束阶段。旧会话只补变化。冻结且无工作稿时仅汇报或按 P8 处理已获准的读后诊断；不改稿。

```text
Resume {{title}} · {{paperId}} · {{version}} · {{pipeline}}.
Current stage — {{stage}}
Outstanding work — {{outstandingWork}}
Remaining review rounds by role — {{remainingRounds}}
Check the current files and independent records. Resume the first unfinished step without duplicating an outstanding assignment.
{{instructions}}
```

```text
Guided revision of {{title}} · {{paperId}}
Frozen base {{baseVersion}} · working version {{version}}
Theme {{theme}} · initial scope {{plannedScope}}
Prior reading diagnosis {{diagnosisPath}}
User request
{{instructions}}

Work in the existing revision. If new sources are needed, ask Citation to check them before the writer relies on them. For changes to the structure, revisit the affected statements, proofs and overview. For a local change, specify the passage and the intended effect.

Compare this revision with the frozen base. If the diff is incomplete, inspect the changed files in full or keep the mathematical review requirement. Rebuild, check the sources and obtain the independent checks required by the actual changes. Allow one repair pass within the remaining rounds. Request delivery for {{version}}. If it remains a draft, report what blocks it and retain the frozen base.

Report any subsequent reading diagnosis separately from the delivery decision.
```

只附有证据的 `diagnosisPath`，缺项不保留空标题。冻结稿的只读查询不用两段工作指令，使用 `Frozen version {{version}}. Report the recorded decision, evidence and any outstanding reading diagnosis without editing the manuscript.`。比较由 `baseVersionDiff` 与实际文件支持。局部、截断、缺失的差异不能证明数学未变。交付分支及证据继承只在 [T42](tools/review.md) 说明。

## P3 单次派工头

```text
{{title}} · {{paperId}} · {{version}} · {{pipeline}}
{{assignmentScope}}
{{task}}
```

`assignmentScope` 只交付下文尚未给出的范围。章节、角色、轮次或阶段已经在分工块中出现时不再复制。`task` 保留主编的具体问题，不要求子角色从另一人的会话推断任务。盲读场合核对题名、任务、文件名、附言、差异和诊断，不夹带源图、内部 Fact ID、`NARRATIVE.md`、`OUTLINE.md`、旧源审计或预设结论。

**只给 Writer、Citation 的来源定位。** 每个实际使用的支点给 `Source {{label}} · {{projectId}} · Facts {{factIds}}`，固定来源加 `Pinned proof {{artifactId}} · {{contentHash}}`。承接 P1 的同一挂载，不从当前规范指针重选。多来源的同号结果不可只给裸编号。骨架只用于定位，正文证据和不可取得时的处理见 [T35](tools/manuscript.md#t35-paper_source_graph)。

## P4 Writer

从 `section` 和 `files` 取实际范围，支点按 P3 附一次。`files` 给 T37 可用的工作区相对路径。阶段指令中简称的稿件文件在 `versions/{{version}}/manuscript/` 下，`NOTATION.md` 在工作区根目录。只给实际指定的项，未指定的字段连标题一并略去。阶段 1–3 不作 T41 的 `stage` 枚举。正文任务选一行，交回按是否并行再选一行。同批 `main.tex`、`macros.tex` 和 `NOTATION.md` 都只能各有一位写入者。

| 当次任务 | 英文 |
|---|---|
| 范围 | Section {{section}}. Assigned files relative to the paper workspace: {{files}}. |
| 陈述骨架 | Create or update main.tex to load the shared macros and include every skeleton section. Write definitions, exact statements and logical transitions in sections/. Update NOTATION.md. Aim for two to four pages. Put % PROOF_TODO on its own line at each proof location. Leave proofs, abstract and introduction for later stages. |
| 补证明 | Replace each assigned placeholder with the full proof. If an earlier statement must change, report SKELETON_ADJUSTMENT with the proposed change and the passages that depend on it. |
| 总览 | Use the settled statements and labels to write sections/introduction.tex and the abstract in main.tex. Include remarks only where they clarify a consequence, a limitation or an example. |
| 局部修订 | Apply the requested change in {{version}}. Trace references and notation beyond the edited passage and report any change in meaning. |
| 单人交回 | Compile the edited manuscript. Correct build and reference errors within your remit. Report changed files and any remaining problems. |
| 并行交回，替换单人句 | Report changed files and unresolved dependencies. The Editor will arrange a combined build after all writers return. |

## P5 Citation

按真实阶段只选一行，只有 `audit` 再选全量或局部。`pre_draft` 与 `revision` 用 T40 记录条目，不送实值审计轮号或正文判词。审计回执绑定正在审的版本和原文。补录不代替正文审计；两种行为在同一次修订中都需要时分别交付。

| 场合 | 英文 |
|---|---|
| `pre_draft` | Check the requested literature against the outline and source references. Record each source’s purpose, the passage inspected and what it supports through paper_ledger_update. Record a genuinely self-contained paper explicitly. |
| `revision` | Check the requested additional sources. Record them through paper_ledger_update as revision, without an audit round. Tell the editor which claims they support. |
| `audit` | Audit citation use in round {{round}}. Submit the audit through paper_ledger_update even if no bibliography entry changes. |
| 全量 | Check every cited claim in context, including qualifications and follow-up attributions without a repeated citation. Compare the bibliography and distributed references with the ledger and the sources. |
| 有可信局部差异 | Compare the changes below with the last supported text. Follow additions, deletions and changes of attribution across files. Recheck every affected use against the source. Expand to the whole manuscript if the effect is uncertain. Describe the scope and sources in the audit summary. |
| 局部差异数据 | Changes relative to the checked text of {{baseline}} — {{completeDiff}} |

**接入差异。** 现有 `buildSubagentPrompt` 将非 `pre_draft` 的文献任务都写成审计，收尾也会寻找轮次记录。`handleLedgerUpdate` 还可能因给了 `round` 进入审计分支。补录仅送 `revision` 与实际条目，不送实值轮号。若当前绑定不能分清两种交付，应先核对匹配的登记与证据，绝不能虚报审计通过。

## P6 Referee

首审只发第一块。简报只给获准的读者定位；编译摘要只给已核对的稿件诊断。可选项缺失连同标题省去。再审追加第二块，先给本版本历轮已用问题编号和全部未决必改项，不能把未取得的记录写作无问题。`diffStatus` 取 `Complete manuscript diff`、`Diff excerpt` 或 `Previous snapshot unavailable`；后两者不能推出未改动。

```text
Blind mathematical review · round {{round}}
Read versions/{{version}}/manuscript/ with line numbers. Trace each major result through its supporting claims and submit your assessment through paper_review_submit.

Intended audience
{{publicBrief}}
Build diagnostics
{{buildSummary}}
```

```text
Issue IDs already used for this version — {{usedIssueIds}}
Open must-fix findings from earlier rounds
{{openIssues}}
Author response
{{authorResponse}}
{{diffStatus}}
{{diff}}

Address each open finding under its original ID. Check the changes and their consequences against the current manuscript. If the comparison is incomplete, read the affected argument in full. Report a missed mathematical defect even in unchanged text.
```

## P7 Reader

模式与输出路径成对选择，`version` 已含 `v`。`briefSource` 只填公开的 `BRIEF.md` 或随任务提供的获准原文片段；没有可安全读取的文件时不引向原件。修订后另给 `Comparison base {{baseVersion}} · prior diagnosis {{priorDiagnosisPath}}`，限对应冻结基稿的交付或修订后诊断，不能拿骨架检查、输出路径或别版文件代替。缺少基线则标注无法比较，仍独立阅读本稿。

```text
Read STYLE_GUIDE.md and the LaTeX files in versions/{{version}}/manuscript/.
Approved brief — {{briefSource}}
{{comparisonBase}}
{{readingQuestion}}

Write one JSON object to {{diagnosisPath}}. Include mode "{{mode}}", a summary, issues and untouchedSections. For each issue include id, severity ("structural" or "exposition"), location, problem and suggestion. Use an empty issues array if there are no concrete difficulties.
```

| `mode` | `diagnosisPath` | `readingQuestion` |
|---|---|---|
| `skeleton-check` | `versions/{{version}}/reviews/diagnosis-skeleton-{{version}}.json` | Follow the chain of statements without proofs. Where does a reduction go unexplained, a symbol change meaning or a calculation obscure the main idea? |
| `delivery-checkup` | `versions/{{version}}/reviews/diagnosis-delivery-{{version}}.json` | Identify passages that lose a reader through unexplained notation, unmotivated constructions, dense calculations or an unclear introduction. |
| `post-revision-checkup` | `versions/{{version}}/reviews/diagnosis-revision-{{version}}.json` | Compare with the designated base diagnosis if available. Include resolvedIds and remainingIds for traceable issues and report new difficulties. State when comparison is unavailable. |

## P8 异步交付

只给 Editor。按运行、尝试、稿版、角色和对应阶段核对，已有结构化结果不复述。仅受理用 T41，缺档不得将最后发言当作独立记录。盲审提示的源证明疑点只作为待查线索，旧自动消息中的 `CONFIRMED_SOURCE_GRAPH_GAP` 不能替代实际比对。

**读后诊断随首次晋升，不随检查次数。** T42 首次晋升时，若没有同版同模式在途任务或已存诊断，给 Editor 一次诊断提示。通过 T34 晋升时，外部仅得真实状态；有可信交接才向 Editor 转交，否则在其获准续办时核对缺项，不宣称已派工。首稿用 `delivery-checkup`，修订用 `post-revision-checkup`。诊断可写指定冻结稿的审阅目录，不改正文，不影响 `READY`，不自动开新版。

| 情况 | 英文 |
|---|---|
| Writer | Writer returned work for {{version}}. Changed files {{files}}. Build status {{buildState}}. {{writerReport}} |
| 未完成标记 | Unfinished text remains at {{file}} line {{line}}. {{marker}} |
| Referee | Review recorded for {{version}}, round {{round}}. Verdict {{verdict}}. Open must-fix issues {{issueIdsOrNone}}. |
| Referee 提出源证明疑点时追加 | Possible underlying proof gap at {{issueIds}}. Check the mounted proof before classifying it. |
| Citation 写前与补录，按证据择一 | {{stage}} ledger update confirmed for {{version}}. {{countsByStatus}}. This record covers source entries only. |
| Citation 正文审计 | Citation audit recorded for {{version}}, round {{round}}. Verdict {{auditVerdict}}. Outstanding findings {{findings}}. |
| 独立回执缺失 | The {{role}} run ended, but the expected {{recordType}} for {{version}} is unconfirmed. Check that version’s records before requesting another review. |
| Reader | Reading diagnosis for {{version}} is available at {{diagnosisPath}}. {{summary}} |
| 基稿差异未取全 | The comparison with {{baseVersion}} is incomplete. Inspect the affected files before classifying the revision. |

## P9 样式指南与种子文件

`STYLE_GUIDE.md` 全文。仅初始化无既有文件的稿件。结构、记号层级和行文规范在此维护。

```markdown
# Manuscript style

Use \documentclass[11pt,reqno]{amsart} and standard AMS packages. Define all custom macros in macros.tex. Keep notation consistent with NOTATION.md. Match citation keys to the checked references in refs.bib.

## Reading the argument

State the relevant hypotheses with each result. Explain why an auxiliary construction has the form it does. For example, say which boundary condition fixes a coefficient before using it. Open a long proof with its main idea and identify the point at which each earlier lemma enters.

Give a substantial calculation a named conclusion when the reader can use it independently. Keep short algebra with the step it justifies. Remind the reader of a symbol’s meaning when it reappears after a long interval. Keep temporary notation in its own section.

## Presentation

Use precise cross-references and break long displays at meaningful steps. Make the introduction intelligible without the local shorthand of later proofs. Give a remark a mathematical purpose, such as sharpness or failure of a plausible alternative. End where the argument ends.
```

`BRIEF.md` 的公开部分只放获准的题名、署名、对象和写作要求。来源编号仅供有读取权的角色定位，不能进入盲读视图。原件按权保存，盲读仅给获准原文段落。目录、T37、原生 `read`、样式指南、诊断和自动通知必须遵守同一可见范围。连标题、版本路径、稿内批注或差异也会泄露时，须先处理可见范围或停止派工。不能把删改后的内容声称为完整原文。空稿只填已知资料。`OUTLINE.md` 的占位必须与 `OUTLINE_PENDING_MARKER` 一致。`NARRATIVE.md` 按来源逐个重复二级标题和正文。存在主编所需的交接内容时才附。若只能给问题节选，标题改为 `Problem excerpt` 并给获准的完整定位。`NOTATION.md` 初始冲突逐项照录来源，不替作者任选一个定义。

```markdown
# Paper brief

Title — {{title}}
Authors and affiliations — {{suppliedAttributionOrUnspecified}}
Intended format — amsart for arXiv
Intended audience — {{publicAudience}}
Purpose — {{publicAim}}
```

```markdown
# Paper outline

_Pending Editor planning._
```

```markdown
# Source notes

Use these notes for orientation. The mounted mathematical records contain the evidence.

## {{label}} · {{projectId}}
Headline results
{{headlineFactId}}
{{completeStatement}}

### Source handoff
{{handoffOrProblem}}

### Earlier research guidance
{{guidance}}
```

```markdown
# Notation

## Global Core Notation
{{symbolDefinitionAndSourceRows}}

## Section-Local Scope
{{sectionAndLocalNotation}}

## Conventions requiring a choice
Reconcile mismatched definitions before assigning dependent sections in parallel.
{{competingDefinitionsBySource}}
```

没有冲突删除末节。无符号时用 `No source definitions were supplied.`。`macros.tex` 首行注释改为 `% Shared macros for the manuscript.`，保留原宏。初建和修订兜底用的 `refs.bib` 首行改为 `% Bibliography for this manuscript.`，避免把内部记录路径带进稿件。初始引文元数据只记 `unverified`。来源交接 `RESEARCH_NARRATIVE.md` 不替代证明，按下列公共头接 Main 原文或自动记录二选一。缺字段省略对应行，不虚构题史。

```markdown
# Research handoff

Project {{projectId}} · Goal {{goalId}} · completed {{completedAt}}
Headline Facts {{factIds}}
```

```markdown
## Main’s account
{{narrative}}
```

```markdown
## Summary from the completion record

### Original question
{{problem}}

### Registered conclusions
{{factId}}
{{completeStatement}}
```

未取到正式命题时在相应编号下写 `The registered statement was unavailable when this summary was prepared.`。不把节选标为正式命题，不把建议当作原始题意。
