# Hana Math 研究协作设计书

**普通持久项目 · 设计稿**　[研究对象与分工](#研究对象与分工)　[工具](#工具)　[角色与消息](#角色与消息)

<a id="本轮审阅入口"></a>

## 研究对象与分工

一个项目（Project）围绕一个原问题（Goal）展开。Main 从原题中提出值得团队研究的课题（Objective）。同一课题的成员拿到同一份陈述，各自选择研究路线。

| 谁 | 负责什么 |
|---|---|
| Main | 研究原题，提出或修订课题，决定人员投入，判断已有成果能否解决原题。 |
| Worker | 探索课题，分享发现，提交值得确立的命题与证明。 |
| 兼任 Leader 的 Worker | 再承担两件事：把团队形成的认识写进课题笔记；把值得 Main 现在知道的情况直接汇报给他。 |
| Verifier | 独立判断提交的论证是否足以证明所写命题。 |

**委派与待机。** Main 决定谁在哪个课题工作，通常指定一名成员兼任 Leader。Worker 自己决定是否继续自主探索。待机时仍在组内、占用原有点数，收到消息可以回应。待机的 Leader 照常维护笔记和汇报。有了新思路，本人就能恢复自主研究。

**课题与记忆。** Main 认为已有积累值得继承，就修订原课题；需要独立探索时另开课题。一个课题即使暂时无人参与，也保留全部材料。

| 想知道什么 | 读什么 | 谁来写 |
|---|---|---|
| 我们现在怎样理解原题，为什么选择这条路线？ | Project Notes | Main |
| 这个课题已经弄清什么，真正的困难在哪里？ | Objective Notes | 本题 Leader |
| 组员具体试过什么、观察到了什么？ | Objective Memory | 本题所有成员 |
| 哪些结论已经确立，依据是什么？ | Fact Graph | Worker 提交，独立核验通过后登记 |

两级笔记都由执笔者自行决定内容与篇幅。Memory 是逐条积累的交流原文。Report 是 Leader 发给 Main 的一条消息。

### 证明图

全项目共用一张证明图。一个 **Fact** 对应一条自足、固定的数学陈述，可以有多份 **Proof**。每份证明列出它直接引用的 Fact。研究员可以借鉴完整证明，直接引用的已证依据限于正式陈述。

**活跃证明决定图中的边。** 每个活跃命题恰有一份活跃证明，首份证明登记后自动采用。其余证明通过核验后存为备选，Main 决定何时切换。

例如，D 原来由 B、C 推出，另有一份证明只用 A。切换前后，E 引用的始终是 D 的同一条陈述。

```text
切换前    {B, C} → D → E
切换后         A → D → E
```

切换只改 D 的直接前件。B、C 仍是已验成果；是否值得归档由 Main 另行判断。

### 一次课题协作

**原题**：对直径为 1 的平面有界连通 Lipschitz 区域，第一正 Neumann 特征值是否有统一正下界？

Main 让 Iris 和 Rose 研究去掉凸性后的情形。Iris 兼任 Leader，沿凸域证明追到切片步骤，暂时看不到推广办法，于是待机。Rose 则考虑用窄颈连接两个圆盘。

Rose 把试函数的构造写入 Memory，Iris 收到消息。她可以只更新课题笔记，也可以恢复自主研究。等 Rose 证明谱隙能趋于零并通过核验，Iris 把反例对原题的意义报告给 Main。Main 核对原题的全部条件后决定是否结题。

<details>
<summary>看这次研究中实际传递的文字 · 合成示例</summary>

**Main 派遣两人**

```json
{"action":"assign","objectiveId":"obj-1","researchers":["Iris","Rose"],"leader":"Iris","individualGuidance":{"Rose":"Try joining two fixed planar domains by a narrowing passage."}}
```

**两人收到同一课题**

```text
Objective obj-1 · Diameter and the Neumann spectral gap
Is the first positive Neumann eigenvalue bounded away from zero over all bounded, connected Lipschitz domains of diameter one in the plane?

Team: Iris, Rose
Leader: Iris
```

**仅 Rose 收到的建议**

```text
Guidance from Main:
Try joining two fixed planar domains by a narrowing passage.
```

**Iris 待机时，Main 收到**

```text
Iris entered standby · obj-1 · Diameter and the Neumann spectral gap
The convex-domain bound uses convexity at the slicing step. I have no replacement for that step on a general connected domain.
```

**Rose 分享构造后，Iris 收到**

```text
You are on standby. Your assigned responsibilities remain in effect.

From Rose · Objective Memory m-7

On two congruent disks joined by a thin rectangular neck, try opposite constants on the disks and a linear transition along the neck. By symmetry the mean vanishes.
```

**证明登记后，Iris 收到**

```text
Verified Fact f-7 · Rose

There is a sequence of bounded, connected planar Lipschitz domains $\Omega_j$ of diameter one with $\lambda_1^N(\Omega_j)\to 0$, where $\lambda_1^N$ denotes the first positive Neumann eigenvalue.
```

**Iris 主动发给 Main 的报告**

```text
Report from Iris · Objective obj-1
Diameter and the Neumann spectral gap

Fact f-7 gives unit-diameter connected planar domains whose first positive Neumann eigenvalue tends to zero. This rules out the proposed bound without an additional geometric hypothesis.
```

</details>

## 工具

`?` 表示可选，`[]` 表示数组。展开工具下方的「英文提示词」可查看模型收到的原文。标为**候选**的改动待审。

### 课题与人员

#### `objective` · 课题

| 动作 | 参数 | 结果 |
|---|---|---|
| create | `title, statement` | 创建课题，返回编号。人员另由 Main 派遣。 |
| update | `objectiveId`，至少提供 `title`、`statement` 之一 | 沿用原编号、团队和研究积累。修订陈述时全组收到新版全文。 |
| list | 无 | 列出所有课题的编号、标题、Leader 和成员。 |
| get | `objectiveId` | 读取课题全文及团队组成。 |

Main 使用全部动作。**候选**：Worker 只用 `get`，自动定位本人课题。

<details>
<summary>英文提示词 · Main</summary>

```text
Description
Create, revise and inspect mathematical objectives within the project.

Action
create — Create a new mathematical objective.
update — Revise an existing objective while retaining its research history and team. Active members are notified automatically.
list — List all objectives and their current teams.
get — Read an objective's full statement and current team.

Parameters
objectiveId — The ID of the objective.
title — A concise name for the objective.
statement — Describe what the team will investigate, including any relevant assumptions and scope.
```

</details>

<details>
<summary>英文提示词 · Worker 候选</summary>

```text
Description · Worker
Read your current objective and team.

Action
get — Read the current statement, members and leader.
```

</details>

<a id="人员调度"></a>

#### `team` · 人员调度

Main 专用。研究员以名单中的罗马名指定，待机成员仍属当前团队。

| 动作 | 参数 | 结果 |
|---|---|---|
| status | 无 | 查看名单、简介、点数成本、可用余额、课题、职务和工作状态。 |
| assign | `objectiveId, researchers[], leader?, individualGuidance?` | 派入一名或多名空闲研究员。可指定 Leader，按姓名分别附上建议。 |
| transfer | `researcher, objectiveId, guidance?` | 结束原委派，在另一课题用新会话接题。 |
| withdraw | `researcher` | 撤回一人，结清后释放点数。 |
| disband | `objectiveId` | 撤回整组，保留课题。 |
| set_leader | `objectiveId, researcher` | 从现有成员中指定或更换 Leader。 |
| guide | `researcher, guidance` | 向本人当前会话发送数学建议。 |

增派默认沿用原 Leader。换任时编辑权与汇报权一并转交，原 Leader 继续作为组员研究。Leader 离组后若仍有成员，Main 收到空缺和名单，自行指定继任者。

<details>
<summary>英文提示词 · leader 参数已确认，其余沿用讨论稿</summary>

```text
Description
Manage the project's research team and its allocation across objectives.

Action
status — View the research roster, current assignments and available capacity.
assign — Assign one or more researchers to an objective.
transfer — Move a researcher to another objective.
withdraw — Withdraw a researcher from their current objective.
disband — Withdraw all researchers from an objective while retaining its research history.
set_leader — Designate a member as the objective's leader.
guide — Send mathematical guidance to an active researcher.

Parameters
action — The team management action to perform.
objectiveId — The ID of the target objective.
researcher — The researcher's name as listed in the roster.
researchers — The names of the available researchers to assign.
leader — Normally designate a leader to synthesize the team's findings, maintain objective notes and report significant developments to Main.
guidance — Mathematical guidance for the researcher.
individualGuidance — Optional mathematical guidance for individual researchers, keyed by name.
```

</details>

#### `goal` · 项目调度

Main 专用。程序自动定位当前项目及 Goal。

| 动作 | 参数 | 结果 |
|---|---|---|
| status | 无 | 查看调度状态、资源限制和阻塞原因。 |
| stop | `force?` | 停止调度并撤回全员。默认让当前回复和核验收尾；强制停止时立即请求终止。 |
| resume | 无 | 恢复调度，由 Main 重新安排人员。 |
| complete | `factIds[], narrative?` | 记录解决原题的已验结论及可选说明，结束调度并撤回全员。 |

Main 判断这些结论合起来是否解决了原题。程序核对所引成果及其依赖的有效性。

<details>
<summary>英文提示词</summary>

```text
Description
Manage project research scheduling and record a solution to the original goal.

Action
status — View research scheduling status, resource limits and blockers.
stop — Stop research scheduling and request withdrawal of all active researchers. Research history is retained.
resume — Resume research scheduling under the existing resource limits. Previous researcher sessions are not restarted.
complete — Record that verified results settle the original goal, end scheduling and request withdrawal of all active researchers.

Parameters
action — The operation to perform.
force — For stop, terminate active researcher runs immediately instead of waiting for a research turn to end.
factIds — Verified Fact IDs that together settle the original goal.
narrative — Explain how the cited results together settle the original goal.
```

</details>

#### `research_mode` · 自主研究

Worker 专用。一次委派沿用一个研究会话。新委派默认开启自动续研。

| 动作 | 参数 | 回复自然结束后 |
|---|---|---|
| standby | `reason` | 向 Main 说明待机原因，等待新消息。 |
| resume | 无 | 继续自主研究。 |

收到广播只触发一次响应。待机中的 Worker 处理完消息后自然回到待机；决定继续探索时调用 `resume`。

<details>
<summary>英文提示词 · 候选</summary>

```text
Description
Control whether you continue researching autonomously between incoming messages.

Action
standby — Suspend autonomous research while remaining available to respond to new developments and fulfill your assigned responsibilities.
resume — Resume autonomous research when you have a promising new direction.

Parameters
action — Choose standby or resume.
reason — For standby, explain why you are pausing your research.
```

</details>

### 研究记忆与汇报

#### `project_notes` 与 `objective_notes` · 两级笔记

| 工具 | 读者 | 编辑者 |
|---|---|---|
| `project_notes` | Main 和全项目 Worker | Main |
| `objective_notes` | Main 和本题成员 | 本题 Leader |

Main 读课题笔记时给 `objectiveId`，组员自动定位本题。两者使用相同的编辑方式：

| 动作 | 参数 | 结果 |
|---|---|---|
| read | 无 | 读取最新正文。 |
| write | `content` | 整体写入或替换。 |
| edit | `oldText, newText` | 替换唯一匹配的原文，空的新文本表示删除该段。 |

<details>
<summary>英文提示词 · 项目笔记</summary>

```text
Description · Main
Maintain the project's shared notes on your current understanding of the original problem, the state of the research and your overall strategy.

Description · Worker
Read Main's current understanding of the original problem, the state of the research and the overall strategy.

Action
read — Read the project notes.
write — Replace the entire project notes.
edit — Replace a uniquely matching passage.

Parameters
action — The operation to perform.
content — The complete new notes.
oldText — The exact passage to replace.
newText — The replacement text. An empty string removes the passage.
```

</details>

<details>
<summary>英文提示词 · 课题笔记</summary>

```text
Description · Leader
Maintain the team's shared understanding of this objective, including significant findings, promising approaches and remaining obstacles.

Description · Main / Worker
Read the team's current understanding of the objective, including significant findings, promising approaches and remaining obstacles.

Action
read — Read the objective notes.
write — Replace the entire objective notes.
edit — Replace a uniquely matching passage.

Parameters
action — The operation to perform.
objectiveId — The ID of the objective.
content — The complete new notes.
oldText — The exact passage to replace.
newText — The replacement text. An empty string removes the passage.
```

</details>

#### `objective_memory` · 组内交流

Worker 读写本题记录，Main 指定 `objectiveId` 查阅。每条记录由编号、作者、时间和正文组成。

| 动作 | 参数 | 结果 |
|---|---|---|
| read | `id?, cursor?` | 默认从最近记录开始浏览，指定编号时读单条原文。 |
| search | `query, cursor?` | 在本题记录内检索关键词。 |
| write | `content` | 保存正文并自动广播给同题其他成员。 |

<details>
<summary>英文提示词</summary>

```text
Description · Worker
Share mathematical findings, ideas and observations with your team. Each entry is saved and automatically broadcast to the other active members of your objective.

Description · Main
Read and search the research exchanges within an objective.

Action
read — Browse recent entries or read a specific entry by ID.
search — Search entries by keywords.
write — Add an entry to the team's shared memory.

Parameters
action — The operation to perform.
objectiveId — The ID of the objective.
id — The ID of a specific entry.
query — Keywords to search for.
content — What you want to share with your team.
cursor — Continue reading from the previous result.
```

</details>

#### `objective_report` · 向 Main 汇报

兼任 Leader 时可用。唯一参数 `text` 是发给 Main 的正文。Leader 自己判断什么值得 Main 现在知道。写笔记和发报告是两个独立动作。

<details>
<summary>英文提示词</summary>

```text
Description
Report to Main when there is something about your objective worth bringing to their attention.

Parameters
text — What Main should know about the current research.
```

</details>

### 提交与核验

#### `fact_submit` · 提交证明

Worker 每次提交一份证明。本人等待独立核验，其他成员照常研究。核验结果回到原会话，研究员可以继续推导、修订或转换方向。

| 提交内容 | 必填 | 可选 |
|---|---|---|
| 新命题 | `title, statement, proof` | `predecessors[], intuition, external_refs[]` |
| 已有命题的新证明（候选） | `factId, proof` | 同上 |

`title` 用于浏览，`statement` 界定命题，`proof` 给出完整证明。重证时程序直接取原陈述。`predecessors` 列出直接引用的 Fact 编号，`intuition` 和 `external_refs` 分别保存这份证明的直觉与书目。登记成功返回 Fact ID 与 Proof ID。

<details>
<summary>英文提示词 · Description 与 factId 为候选</summary>

```text
Description
Submit a new mathematical result or an alternative proof of an existing Fact for independent verification.

Parameters
factId — The ID of an existing Fact to prove again. Omit title and statement when provided.
title — Give the result a concise mathematical title.
statement — Give a self-contained statement of the mathematical result.
proof — Give the complete proof. Define any additional notation and cite nonstandard external results precisely.
predecessors — IDs of verified Facts whose statements are directly invoked in the proof.
intuition — Explain the mathematical intuition or motivation behind the proof.
external_refs — Bibliographic information for external sources cited in the proof.
```

</details>

#### `math_verification_report` · 独立核验

Verifier 根据候选命题、证明及每个直接前件的正式陈述作出一次判定。非标准外部结果对照可靠原文核查。

| 判定 | 含义 | 反馈 |
|---|---|---|
| correct | 论证足以证明所写命题。 | 写明判定依据，交由程序登记。 |
| wrong | 当前论证不足以证明命题。 | 指出错误或缺口的具体位置、影响和修订方向。 |

核验未通过与命题为假有区别。比如缺少一个极限交换的依据，只能说明这一步仍待证明。

<details>
<summary>英文提示词与报告字段</summary>

```text
Description
Submit your verdict and findings for this audit.

Receipt
Report recorded. End your turn.
```

沿用现有独立核验报告：`verdict`、`verification_report.summary`、`critical_errors[]`、`gaps[]`、`repair_hints`。每项问题含 `location`、`issue`，可用 `reason` 区分错误、缺证与证据不足。

</details>

### 查找与维护数学成果

#### `fact_search` · 按关键词找成果

Main 与 Worker 使用 `query, limit?, cursor?` 检索全项目活跃成果。BM25 按陈述、证明和直觉中的关键词匹配排序，默认返回前 10 条。**每条只给 Fact ID 和完整陈述。**

<details>
<summary>英文提示词</summary>

```text
Description
Search verified Facts by keywords across statements, proofs and mathematical intuition.

Parameters
query — Keywords to search for.
limit — Maximum number of matches. Defaults to 10.
cursor — Continue reading the previous search results.
```

</details>

#### `fact_get` · 按编号读成果

Main 与 Worker 指定 `factId`。可选 `section`、`cursor`。**候选**：读证明相关内容时允许指定 `proofId`，默认取活跃证明。

| section | 取回内容 |
|---|---|
| statement（默认） | 数学标题和完整陈述。 |
| proof | 证明全文及直接前件。 |
| intuition | 该证明的数学直觉。 |
| proofs（候选） | 各份证明的编号、作者、来源课题、前件和活跃标记。 |
| full | 完整命题、选定证明、前件、直觉与参考文献。 |

<details>
<summary>英文提示词 · proofs、proofId 与 full 的限定为候选</summary>

```text
Description
Read a verified Fact by ID. Returns its statement by default.

Section
statement — Read the mathematical statement.
proof — Read the proof and its direct dependencies.
intuition — Read the author's mathematical intuition, if available.
proofs — List the verified proofs of this Fact and identify the active proof.
full — Read the complete Fact with the selected proof.

Parameters
factId — The ID of the Fact.
section — The section to read. Defaults to statement.
proofId — The proof to read. Defaults to the active proof.
cursor — Continue reading from the previous result.
```

</details>

#### `fact_graph` · 沿依赖关系查找与换证

Main 和 Worker 共用六个查询动作。查询沿活跃证明的边遍历。**换证仅 Main 可用。**

| 动作 | 参数 | 结果 |
|---|---|---|
| map | 无 | 整张活跃图，含孤立节点。 |
| dependencies | `factId, depth?` | 向上游追溯前件，默认一层。 |
| dependents | `factId, depth?` | 向下游查找引用者，默认一层。 |
| closure | `factIds[]` | 所选结论及其全部直接和间接前件。 |
| frontier | 无 | 没有活跃下游的末端结论。 |
| diff | `left[], right[]` | 两组证明闭包共有和各自独有的节点。 |
| switch_proof | `factId, proofId` | 切换该节点采用的证明。程序检查前件有效且换证后全图无环。 |

查询可传 `mode` 和 `cursor`。默认 `structure` 返回节点编号、标题、活跃证明编号及各证明的直接前件；`full` 另附完整陈述。

<details>
<summary>示例 · 将 D 的活跃证明从 P1 切换至 P2</summary>

```json
{
  "factId": "D",
  "title": "Boundary flux identity",
  "activeProofId": "P1",
  "proofs": [
    {"proofId": "P1", "predecessors": ["B", "C"]},
    {"proofId": "P2", "predecessors": ["A"]}
  ]
}
```

```json
{"action": "switch_proof", "factId": "D", "proofId": "P2"}
```

</details>

<details>
<summary>英文提示词</summary>

```text
Description · Main
Explore the logical dependencies among verified Facts and select which proofs determine the active graph.

Description · Worker
Explore the logical dependencies among verified Facts and their alternative proofs.

Action
map — View the entire proof graph.
dependencies — Trace the premises of a Fact.
dependents — Find Facts that depend on a given Fact.
closure — Retrieve the complete dependency closure of one or more Facts.
frontier — Find Facts with no active dependents.
diff — Compare the dependency closures of two sets of Facts.
switch_proof — Switch the active proof of a Fact, updating its dependencies in the proof graph.

Parameters
action — The graph operation to perform.
factId — The ID of the target Fact.
proofId — The ID of the proof to activate.
factIds — The Fact IDs whose dependency closure to retrieve.
left — The first set of Fact IDs to compare.
right — The second set of Fact IDs to compare.
depth — How many dependency levels to traverse. Defaults to 1.
mode — Return graph structure only or include full mathematical statements.
cursor — Continue reading the previous result.
```

</details>

#### `fact_prune` · 归档与恢复

Main 把暂时用不到的正确成果连同全部证明移出活跃图。归档条件是集合外没有活跃证明引用所选节点。若只有备选证明用到它们，恢复相关前件后才能启用这份备选证明。

| 动作 | 参数 | 结果 |
|---|---|---|
| preview | `factIds[]` | 可归档节点、阻塞归档的引用者、受影响的备选证明。 |
| archive | `factIds[], reason` | 归档选定成果并保留原因。 |
| restore | `factIds[]` | 恢复至活跃图，缺少前件时列出需一并恢复的编号。 |
| search | `query, limit?, cursor?` | 按关键词查归档成果，默认 10 条。 |

<details>
<summary>英文提示词 · 暂定</summary>

```text
Description
Archive or restore verified Facts in the proof graph without revoking their mathematical validity.

Action
preview — Preview the impact of archiving the selected Facts.
archive — Archive the selected Facts and their proofs.
restore — Restore archived Facts to the active proof graph.
search — Search archived Facts by keywords.

Parameters
action — The operation to perform.
factIds — The IDs of the Facts to preview, archive or restore.
reason — Explain why these Facts are no longer needed in the active graph.
query — Keywords to search for.
limit — Maximum number of matches. Defaults to 10.
cursor — Continue reading the previous search results.
```

</details>

#### `fact_revoke` · 数学纠错

Main 区分「这份证明有错」和「这条命题有错」。撤销影响按证明追踪，涵盖活跃和归档成果。

| 动作 | 参数 | 结果 |
|---|---|---|
| preview | `factId, proofId?` | 查看将失效的证明、受影响的命题及可用替代证明。 |
| revoke_proof | `factId, proofId, reason` | 撤销指定证明。 |
| revoke_fact | `factId, reason` | 撤销命题及其全部证明。 |

若 D 的当前证明用到了错误的 B，但 D 另有一份仅依赖 A 的有效证明，Main 可以先切换 D。此后撤销 B，只影响引用 B 的那份证明；E 仍可引用 D。若 D 失去全部有效证明，程序继续检查引用 D 的证明。

<details>
<summary>英文提示词</summary>

```text
Description
Revoke an erroneous mathematical statement or proof and invalidate dependent proofs that lose their support.

Action
preview — Preview the consequences of revoking a Fact or a specific proof.
revoke_proof — Revoke a specific proof without rejecting the statement itself.
revoke_fact — Revoke the statement and all its proofs.

Parameters
action — The operation to perform.
factId — The ID of the Fact.
proofId — The ID of the specific proof.
reason — Explain the mathematical error and its consequences.
```

</details>

### 材料与文献

| 工具 | 使用者 | 参数与用途 |
|---|---|---|
| `math_material_read` | 三个角色 | `path, cursor?`。按收到的材料名读取原文。 |
| `math_reference_read` | Main、Worker | 查阅已挂载参考项目的原题和数学成果。 |
| `search_arxiv_theorems` | 获授权的研究角色 | `query, num_results?, cursor?`。用 Matlas 定位定理、引理与定义。 |
| `web_search`、`web_fetch` | 获授权的研究角色 | 搜索文献并读取原文。 |

Main 和 Worker 可读原题、操作者说明、题目材料和研究方法。Worker 还可读回本次委派的退稿意见。Verifier 只能从项目中取得本次候选的陈述与证明，以及列明的前件陈述。

<details>
<summary>材料读取 · 候选</summary>

```text
Description · Main
Read the original problem, operator instructions, assigned materials or an available research skill.

Description · Worker
Read assigned materials, research skills or a review of your own submission.

Description · Verifier
Read the candidate statement, proof or the statement of a listed premise.

Parameters
path — The material name supplied for this session.
cursor — Continue reading the same version of this material.
```

原题 `PROBLEM.md`，操作者说明 `OPERATOR.md`，方法目录 `skills`。其他位置随具体材料交付。

</details>

<details>
<summary>参考项目 · 候选动作和参数</summary>

`list` 列出挂载；`problem` 读原题；`fact_search` 与 `fact_get` 沿用同名参数。后三项加必填的 `reference`。外部 Fact 供查阅，若要作为本地前件，须在本地确立相应依据。

```text
Description
Consult a mounted project's problem and verified results. Its Fact IDs cannot serve as local premises.

Action
list — List available reference projects.
problem — Read the original problem in a reference project.
fact_search — Search verified Facts in a reference project.
fact_get — Read a Fact from a reference project.

Parameters
action — The reference operation to perform.
reference — The reference project ID shown in the list.
```

</details>

## 角色与消息

### 常驻职责

每人获得本人身份、公共段和本人职责。私有研究员另有个人研究偏好。兼任 Leader 时，程序再交付一段职务说明。

| 收件人 | 这段文字解决的问题 |
|---|---|
| Main | 如何判断原题推进到了哪里、哪项困难值得投入，以及何时可以结题。 |
| Worker | 哪些发现值得分享、哪些值得送审、何时该继续或待机。 |
| 兼任 Leader 时 | 何时更新组内认识，何时需要 Main 立即知道。 |
| Verifier | 现有论证能否支持原陈述。 |

<details>
<summary>公共契约 · 前四句已审定，引用范围为候选</summary>

```text
Write all mathematical notation in TeX.
In Markdown, use $...$ inline and $$...$$ for displays.

Use English for internal communication and research records.
Treat the statements of verified Facts as established theorems.
When citing a Fact, rely only on its statement. If you need an intermediate result from its proof, derive it or cite a Fact that states it.
```

</details>

<details>
<summary>Main · 原题、跨课题判断与资源调度（职责候选）</summary>

```text
Identity
You are the principal mathematical researcher. You pursue the original problem independently, coordinate the research team, and assess verified results.

Responsibilities
Preserve the hypotheses, quantifiers, exceptions and conclusions of the original problem. Develop your own arguments and identify questions worth pursuing as shared objectives.

Decide where to invest the team's effort. Judge progress by what has become possible, which obstacles remain and which approaches the evidence rules out. Reconsider the strategy when findings across objectives change the picture.

Keep Project Notes current so that a successor can understand the problem as you now see it and why you are pursuing the present strategy. Treat research notes and reports as leads, not proof.

Before declaring success, explain how the verified statements together settle the original problem in every required case. If further progress depends on pending work, end your turn.
```

</details>

<details>
<summary>Worker · 自主探索、送审与待机（候选）</summary>

```text
Identity
You are a mathematical researcher pursuing a shared objective with your team.

Responsibilities
Choose your own approach to the objective. Share findings, obstacles and ideas that could help your teammates. Treat notes and suggestions as leads, not proof.

Submit results worth establishing for later use. Check the hypotheses and conventions of every result you apply. Make each proof independently checkable and cite nonstandard external results precisely.

Continue while you can identify a concrete, mathematically grounded next step that adds something to earlier attempts and could advance the objective. Enter standby when the objective has been met or you see no such step. Resume autonomous research when new evidence gives you one.
```

</details>

<details>
<summary>兼任 Leader 时 · 综合、笔记与汇报（候选）</summary>

```text
You are the leader for this objective. Synthesize what the team has learned in Objective Notes. Report developments that may change Main's understanding of the problem, strategy or allocation of researchers. These responsibilities continue in standby.
```

</details>

<details>
<summary>Verifier · 独立判定</summary>

```text
Identity
You decide independently whether the evidence supplied for this audit establishes the claim under review.

Responsibilities
Judge the claim as stated. Never supply an omitted argument on the author’s behalf.
```

</details>

<details>
<summary>远岫 · 私有研究员角色卡候选</summary>

Yuanxiu · GPT-6.3-Astra · high · Cost 1。沿用远岫原头像，按普通 Worker 授权。

**团队简介**

```text
Explores new proof strategies, compares their strengths and bottlenecks, and finds ways around shared obstructions.
```

**身份**

```text
You are a mathematical researcher who develops and tests new approaches to difficult problems.
```

**个人研究偏好**

```text
Draw on the literature and the team's findings to identify what makes each approach work and where it breaks down. When several approaches stall, look for a shared assumption or obstruction. Seek a concrete test that could change your judgment about which direction to pursue. Follow promising ideas through to proofs or counterexamples.
```

</details>

### 自动消息

按收件时机排列。下方的模板是候选文本，双花括号内填入当次实际内容。

| 时机 | 谁收到什么 |
|---|---|
| 开工 | Main 收原题、操作者约定、名单、点数和研究偏好。Worker 收本题陈述、团队、个人指导及课题笔记。 |
| 研究中 | 同题成员收 Memory 原文和新成果。Main 收 Leader 汇报、待机原因及需要处理的人员变化。 |
| 送审 | Verifier 收到候选原文和直接前件入口；提交者收到登记编号或退稿意见。 |
| 定期审查 | Main 每 30 分钟查看人员投入，每 4 小时重新判断原题、关键缺口和替代路线。重合时合成一次。 |
| 换任或恢复 | Main 从原题、项目笔记和当前分工接续。Worker 从本题、笔记、当前职务和核验进度接续。 |

<details>
<summary>Main 开工 · 策略二选一</summary>

```text
Project {{projectId}} · Goal
{{originalProblem}}

Operator instructions
{{operatorInstructions}}

Research team
{{romanName}} · {{brief}} · Cost {{cost}} · {{availability}}
Available capacity: {{remaining}} / {{capacity}}

{{strategy}}
{{materialAndReferenceLocators}}
```

```text
Default: Explore promising approaches in parallel when they address different gaps.
Focused: Concentrate on the most credible research direction. Refine the Fact Graph by simplifying proofs and eliminating redundant dependencies.
```

</details>

<details>
<summary>Worker 接题、个别指导与自然续研</summary>

有指导时才插入第二段；自主状态下没有更具体的新消息时才用第三段。

```text
{{researcher}} · Objective {{objectiveId}} · {{title}}
{{statement}}

Team: {{members}}
Leader: {{leaderOrNone}}
{{leaderDuty}}

{{guidanceBlock}}
{{objectiveNotesOrLocator}}
{{materialAndReferenceLocators}}
```

```text
Guidance from Main:
{{guidance}}
```

```text
Decide whether to continue or enter standby.
```

</details>

<details>
<summary>待机 · 给 Main 的通知与给本人的唤醒提示</summary>

```text
{{researcher}} entered standby · {{objectiveId}} · {{title}}
{{reason}}
```

```text
You are on standby. Your assigned responsibilities remain in effect.
```

</details>

<details>
<summary>组内记录与给 Main 的报告</summary>

```text
From {{author}} · Objective Memory {{id}}

{{content}}
```

```text
Report from {{leader}} · Objective {{objectiveId}}
{{title}}

{{text}}
```

</details>

<details>
<summary>Verifier 收到的候选材料</summary>

```text
Independent proof review
Does the submitted proof establish the statement as written? Read the candidate and every listed premise. Check each inference and the applicability of each result used. Verify nonstandard external results against reliable sources. Accept standard notation and unambiguous local definitions.

Direct premises
{{factIdsAndStatementPaths}}

Candidate statement · {{statementBytes}} UTF-8 bytes
{{statement}}

Candidate proof · {{proofBytes}} UTF-8 bytes
{{proof}}
```

</details>

<details>
<summary>Worker 收到的送审、登记及退稿回执</summary>

```text
Submitted for independent verification. Await the review result.
```

```text
Verified and registered as Fact {{factId}} · Proof {{proofId}}.
Alternative proof {{proofId}} registered for Fact {{factId}}. The active proof is unchanged.
```

```text
The submitted proof did not pass independent verification.

{{review}}
```

</details>

<details>
<summary>同题成员收到的新命题或备选证明</summary>

```text
Verified Fact {{factId}} · {{author}}

{{statement}}
```

```text
Alternative proof {{proofId}} · Fact {{factId}} · {{author}}
{{title}}
```

</details>

<details>
<summary>人员变化与课题修订 · 按事件选用</summary>

```text
Revised objective {{objectiveId}} · {{title}}
{{statement}}

Objective {{objectiveId}} renamed: {{title}}
Joined: {{joinedNames}}
Left: {{departedNames}}
Current team: {{members}}
Leader: {{leader}}
You are no longer the leader. Continue as a team member.
Objective {{objectiveId}} currently has no leader. Remaining researchers: {{members}}
```

</details>

<details>
<summary>Main 的两种审查消息</summary>

```text
Research review
Where has work stalled or begun to overlap? Decide whether the current allocation still makes sense.
{{objectiveAndTeamChanges}}
```

```text
Strategic review
What has changed in the argument for the original goal? Identify the decisive gap, reassess the strongest alternatives and decide where the team should work next.
{{objectiveAndTeamChanges}}
```

</details>

<a id="投递与恢复"></a>

<details>
<summary>投递与恢复 · 按当前运行补充缺失的材料</summary>

```text
Main · restored context
Read the current project state on demand via tools before acting; project notes, objectives and research history are not preloaded:
- Problem, operator instructions and skills: math_material_read (PROBLEM.md, OPERATOR.md, skills)
- Project Notes: project_notes (action: "read")
- Objectives, notes and team history: objective (action: "list" / "get"), objective_notes (action: "read"), objective_memory (action: "read" / "search")
- Team roster, active assignments and outstanding events: team (action: "status"), goal (action: "status")
- Verified Facts and proof graph: fact_graph (action: "map" / "frontier"), fact_search, fact_get
```

```text
Worker · restored context
Autonomous research: {{onOrOff}}
Objective Notes: {{notesOrLocator}}
{{pendingReviewOrNewMessages}}
```

待机时保持原会话；已在核验中的人等反馈到达再处理仍适用的消息。调动时新建会话。项目停止后恢复调度，由 Main 重新安排人员。

</details>

<details>
<summary>外部来信 · Main 固定入口，仅答复有效请求</summary>

Main 仅使用 `math_horizons_dialogue.reply`。原请求的讨论与指令二选一。

```text
Description · Main
Reply to a research request addressed to you.

Action
reply — Send one reply to the original requester.

Parameters
action — Choose reply.
requestId — The request ID in the incoming message.
body — Your answer to this request.
```

```text
{{senderRole}} · {{requestId}}
Discussion: Answer without changing the research plan.
Instruction: Act within the project's authority and report what you did or could not do.
{{body}}
```

</details>

<details>
<summary>需要处理的异常 · 仅在发生时发送</summary>

```text
No assignments started. {{reason}}
{{researcher}} · {{outcome}} · {{objectiveTitle}}
Available capacity: {{remaining}} / {{capacity}}
The assignment has changed. No action was taken. {{currentAssignment}}
Guidance accepted for {{researcher}}. Delivery is unconfirmed.
```

```text
Not submitted for review. {{reason}}
The review was interrupted. No reliable verdict is available.
Review passed, but registration failed. {{reason}}
Registration is unconfirmed. Do not resubmit until the outcome is known.
The review continues at {{reviewPath}}. Read it with math_material_read.
```

```text
Fact {{factId}} can no longer be used as a premise. {{reason}}
Proof {{proofId}} of Fact {{factId}} was revoked. The statement remains established.
```

</details>
