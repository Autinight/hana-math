# 论文工作室的来源、审阅与交付

[开发索引](../README.md) · [固定证明](proofs.md#交给论文) · [角色与派工原文](../prompts/paper.md) · [使用说明](../../packages/hana-math/README.md#论文工作室)

排查时先确定 `paperId` 和稿件版本。主编如何组织首稿见[任务消息](../prompts/paper.md#p1-主编首稿)；版本能否标为 `READY`，要看该版来源、稿件、编译、引文与审稿证据。进展报告不经过这条交付流程。

## 来源与版本

[来源读取器](../../packages/hana-math/paper-studio/paper-source-reader.mjs)在恢复、起草和引文核查时读取建稿时固定的版本。换证不改变旧稿。若原件被撤销，先定位失效节点和具体证明，不能从当前图自动换入另一份证明。

| 建稿来源 | 核对依据 |
|---|---|
| 固定成果 | 规范指针只供初选，随后绑定来源项目、`artifactId` 和 `artifactContentHash`。主结论须在闭包中。 |
| 直接挂载项目 | `proofPins` 为主结论和所有前件逐一记录 `proofId` 和 `sha256`。 |

作者可重排论证和记号，不能暗增假设或把笔记当作已验依据。实质缺口在正文单独写明，例如 `[GAP: The boundary term lacks a sign estimate.]`。需要改证时走[独立精炼](proofs.md#精炼与发布)，不通过论文文件改写项目成果。

## 独立记录的写入权限

[主编会话](../../packages/hana-math/paper-studio/paper-editor-session.mjs)与其他受管角色共用[危险工具名单](../../packages/hana-math/prepared-tool-selection.mjs)。`paper_source_memory` 只读术语表和项目文档，包含项目笔记，结果标记为 `non-canonical-memory`。审稿人和读者不能通过此入口读取来源。

先查[角色权限](../../packages/hana-math/paper-studio/paper-roles.mjs)，再与[本次派工](../../packages/hana-math/paper-studio/paper-dispatch.mjs)的文件范围取交集。主编不能代写独立审查记录。

| 角色 | 写入入口和范围 |
|---|---|
| Editor | 直接编辑 `OUTLINE.md`、`BRIEF.md`、`NOTATION.md`、`STYLE_GUIDE.md`；通过派工组织正文与审阅 |
| Writer | 离线写获派正文和记号，能请求编译，不改 `refs.bib`。并行派工不得通过不同路径指向同一文件 |
| Citation | `paper_ledger_update` 维护台账、同步书目并提交引文审计。文献存在与文中引用正确分别核实 |
| Referee | 只按受审稿判断，`paper_review_submit` 提交数学审稿，不读源项目、不联网 |
| Reader | 同样隔离来源和网络，只写指定的阅读诊断。不作数学裁决，也不阻塞 `READY` |

## 为什么编译成功仍是 DRAFT

从[交付服务](../../packages/hana-math/paper-studio/paper-service.mjs)追到 [evaluateReadinessGate](../../packages/hana-math/paper-studio/paper-review-schema.mjs)，按 `blockers` 核实各份证据是否对应**同一版本**。

1. **编译**：PDF 非空，编译摘要匹配当前文件，没有悬空引用、未解析引文或未完成标记。排版溢出只作警告。
2. **来源**：固定主结论与闭包仍有效。当前图上同名的另一份证明不能补足失效来源。
3. **引文**：核对正文语境和随包分发的材料。相同引文键移到另一条定理下，旧审计可能失效。弃用的失败调查可留在台账中，不单独阻塞交付。
4. **审稿**：首稿和数学修订须有独立审稿。仍有必修项时只能 `reject` 或 `major-revision`；没有必修项时用 `accept` 或 `minor-revision`。核实例外理由，不能用豁免替代编译、来源或引文证据。

### 未完成标记的交付检查

骨架能带占位编译，但 `paper_deliver` 和 `math_paper` 的 `deliver` 都检查[同一范围的源文件](../../packages/hana-math/paper-studio/paper-citation-context.mjs)。`[GAP]`、跨行的 `[GAP: …]`、`TODO:`、`FIXME:`、`PROOF_TODO` 在注释中也会被定位。按回执查文件与位置，补齐内容后更新受影响的证据。

## 修订与冻结

`polish` 从已冻结的 `READY` 版本派生新稿。审稿轮次用尽、仍有必修项时，可从未通过的最新草稿继续修订。重复打开沿用已建新稿，审稿次数用尽不代表草稿可交付。`theme` 表示意图，`revisionScope` 要符合实际差异。证据继承以完整文件摘要为准，不以截断预览判断。

| 修订范围 | 沿用旧证据的条件 |
|---|---|
| `math` 或范围不明 | 复核数学、引文和编译，不凭改稿计划减免检查 |
| `citation_only` | 重新核对引文和编译。只有非 `.bib` 文件的 `texDigest` 未变时才可沿用基稿盲审 |
| `prose_only` | 重新编译；盲审需 `bodyDigest` 一致，引文审计还需 `citationDigest` 一致 |

先核实基稿仍与冻结摘要相符。本版审后微调也要核对 `confirmMicroEdit` 与受审正文摘要。[冻结存储](../../packages/hana-math/paper-studio/paper-store.mjs)记录 `main.pdf`、`arxiv-source.zip`、`DELIVERY_MANIFEST.md` 的摘要及例外依据。重交付复核来源和三份原件，不覆盖冻结稿。冻结后若版本指针未更新，先核实最新冻结版本再修复指针；不能从文件存在推断 `READY`。

## 定向验证

按[开发说明](../development.md#首次准备开发环境)取得 `NODE26`，从仓库根目录运行：

```sh
"$NODE26" --test tests/paper-studio-roles.test.mjs tests/paper-studio-tools.test.mjs
"$NODE26" --test tests/paper-studio-citations.test.mjs tests/paper-studio-citation-context.test.mjs
"$NODE26" --test tests/paper-studio-compile.test.mjs tests/paper-studio-integration.test.mjs
```

软件测试、真实 TeX 编译、模型审稿分别留证。另测一次只换活跃证明、一次撤销稿件实际引用的证明，比较来源与交付结果。
