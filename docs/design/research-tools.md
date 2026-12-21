# 数学成果接口与下游接入

[研究协作设计书](objective-tools.md#证明图) · [现行 Core 合同](../../engine/CONTRACTS.md) · [合成验收](worker-validation.md#研究工具)

本页记录跨模块必须一致的关系。具体存储方式由实施者选择。正文中的工具语义以设计书为准，以下新增技术处理为实现建议。

## 命题、证明与已选版本

- `factId` 固定一条正式陈述。`proofId` 标识该陈述的一份证明，带自己的直接前件、作者、来源课题、直觉与书目。前件指向 Fact。标题用于浏览，不参与命题身份。重复送达同一次提交须返回原结果；不同陈述的数学等价性由研究者判断。
- 每个活跃 Fact 取一份活跃证明。图算法、看板、依赖闭包和剪枝预览按同一选择计算。备选证明列在所属节点下，不能把全部证明的前件并成一套依赖。切换时验证归属、前件有效性和换证后的无环性。整次切换成功或保留原图。
- 关键词检索覆盖本项目全部活跃 Fact，以命题为单位返回编号与完整陈述。建议同时索引有效备选证明和直觉，按命题去重；命中只作定位。证明、作者及来源按指定证明读取。图查询和关键词检索都不按课题分区。

## 需要联动的代码

| 位置 | 当前假设 | 新版要验证 |
|---|---|---|
| [schema.py](../../engine/src/hana_math_engine/core/schema.py)、[factgraph.py](../../engine/src/hana_math_engine/core/factgraph.py) | `compute_fact_id` 含前件、词表和证明；一份文件代表一个 Fact。 | 同一陈述重证时命题身份稳定，新的证明有独立身份；新增备选不改活跃边。 |
| [research.py](../../engine/src/hana_math_engine/research.py)、[提交协调](../../packages/hana-math/research/verification.mjs) | 预检、候选摘要、前件摘要、正式写入、回读相互绑定。 | 绑定已送核验的原文和可引用前件；登记前复核有效性。若前件仅合法换证、陈述与资格不变，下游继续成立。 |
| [分段](../../packages/hana-math/fact-sections.mjs)、[受限读取](../../packages/hana-math/material-read.mjs)、[读取审计](../../packages/hana-math/verification-read-evidence.mjs) | 前件按旧整份文件取证。 | 普通 Verifier 只见候选及直接前件正式陈述，先提取后分页；证据比对实际交付的陈述。证明正文不得借其他入口泄露。 |
| [图](../../engine/src/hana_math_engine/graph_nav.py)、[检索](../../engine/src/hana_math_engine/memory.py)、[参考项目](../../packages/hana-math/project-references.mjs) | 边、检索及挂载读取带单证、旧子目标与频道假设。 | 全图、局部、末端、闭包、差异、关键词、归档按相同可见集；参考 ID 不是本地前件。 |
| [证明提取与验效](../../engine/src/hana_math_engine/proof_artifact.py)、[版本服务](../../packages/hana-math/proof-artifact-service.mjs) | 对当前 Fact 原文件取摘要，变化可能判成篡改。 | 复用 Proof Artifact，固定根与闭包中选定的每份证明及原文摘要。后来切换不改变历史原文；已固定依据被撤销则单独标失效。 |
| [精炼差异](../../packages/hana-math/proof-refinement-diff.mjs)、[审核](../../packages/hana-math/refinement/review.mjs) | 同 ID 且前件相同可能被算作保留。 | 同一命题即使前件相同也能识别证明重写。分支授权、覆盖判定、人工发布仍各自独立。 |
| [论文来源](../../packages/hana-math/paper-studio/paper-source-reader.mjs)、[项目只读视图](../../packages/hana-math/paper-studio/project-read-query.mjs) | 直接项目来源按 Fact 读取现行闭包，固定 Artifact 有另一条路径。 | 建稿时两条路径都固定实际采用的证明。骨架、正文、引文与恢复按同一版读取。动态检查整份依据的有效性。 |
| [看板](../../packages/hana-math/project/workspace-dashboard.mjs)、[快照](../../packages/hana-math/workspace-snapshot-archive.mjs)、[解码](../../packages/hana-math/ui/dashboard/snapshot.mjs) | 旧快照严格校验单证明节点；缓存键涉及子目标和 GM 文件。 | Live 和快照分开。更新数据生产、刷新条件、版本、校验器与渲染；用真实导出再导入，不只测示例 JSON。 |

## 结题与纠错

Main 可用多条已验 Fact 结题。`goal.complete` 记录的是 Main 的研究判断。当前 `evaluateGoalCoveragePreflightSync` 另查正式目标证明的结论、覆盖依据和闭包；不能用结题回执替代。交付前跑通两个样本：单条结论覆盖原题，以及两条结论合用但没有单条同文结论。处理口径见[实施路线](../roadmap.md#已定产品取舍)。

预览撤销时，沿受影响的证明检查全部在用与归档依赖。若另有独立有效的证明，列出可切换的选择，由 Main 先换证。不能把互相依赖的备选环当独立支撑。失去全部支撑表示结论失去已证资格；证明有错与命题有反例分开记录。归档不能抵消撤销。写入和预览必须按同一套依赖规则判断。

## 原文与权限回归

以下标题也是现行文案库的测试入口。涉及已退役工具的例子只用于核对共用代码。

### 长证明的第一页

`fact_get` 默认给完整 Statement。长文第一次返回首段及续读位置，后续页固定来源、版本和权限；首段到末段无损拼回。`## Hypotheses` 等内部标题属于正文。见[跨模块样本](worker-validation.md#正式数学文本的跨模块验收)。

### 退稿意见的交付

保留位置、问题、可选分类和建议。分类缺省也要交付正文；无法判定不等于证明错误。长报告通过本人委派内的 `math_material_read` 续读，替换旧 `math_worker_context` 路径。工具可用、材料已读、核验通过与正式登记为四种证据。

### 续读自己的私人笔记

限时或精炼仍有专属笔记时，分别核对目录与原文游标、当前运行权限和版本。新版普通主线以课题为记录边界。

### 三处小修

挂载清单为空、来源读取失败、只取得局部结果须可区分。现行参考项目的 `subgoalStatus` 仅为基线字段。新版只声明实际可取的材料。

### 精炼暂缓的范围

普通研究工具权限不会自动扩到精炼分支。沿用分支的可读前件与导入边界；分支继承主线指导并非本次目标。

### 如何审查一项限制

先写一个应当成功的数学任务，再只改变授权、证据或状态中的一项，核对失败及副作用。能够用程序解决的分段、权限与重复执行问题留给程序。三组差异列表独立分页不是既有承诺。
