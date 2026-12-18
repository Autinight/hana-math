# Hana Math · 工具写作契约

**适用范围：全部 Hana Math 工具。** 新增和修订工具说明时，按本文区分工具文档、参数文档和情境回执。第四节的 4 个工具、13 个参数和 4 条回执是写作样例，不代表运行时声明。

[文档索引](../README.md) · [提示词写作契约](../prompts/README.md#提示词写作契约) · [工具行为与验收约定](research-tools.md#工具重写的共同约定) · [工具目录（T 表）](../prompts/catalog.md)

## 一、工具替研究员做什么

研究员想知道：换一条证明，能否去掉旋转对称性假设？

引擎能沿两份证明登记的依赖关系，查出它们是否共同引用了某条对称性引理。它也能交出那条引理的原命题和证明。至于另一份证明是否在某一步暗用了对称性，仍要逐步检查论证。即使两份证明都用了同一条引理，也不能据此断定这条引理不可绕开。

**工具给出可核对的材料，研究员对由此作出的数学判断负责。** 写说明时，把工具真正回答得了的问题写准确。凡是结果容易被理解得过强的地方，指出差别；没有这种风险的地方，直接说清用途就够了。

独立核验、授权与成果归属必须严格。核对身份、维护版本、传送长文和记录回执由引擎负责。研究员选择证明路线、检索次序和追溯深度，并对实际引用的依据负责。可以从定义直接证明，也可以借助已有引理；两条路都要交出完整论证。

## 二、每句话放在哪里

| 载体 | 它要回答的问题 | 写法 |
|---|---|---|
| 工具 Description | 此刻为什么选它？ | 从研究员手头的对象和要完成的动作写起，说明交回什么。若与相邻工具容易混淆，点出决定性的差别。 |
| 参数或动作说明 | 这次具体给什么？ | 说明字段代表的数学对象、何时必填、缺省含义及必要的组合关系。类型能说清的，不再展开；能从绑定得到的，不要求重复提供。 |
| 结果与错误回执 | 刚才到底发生了什么？ | 把已取得的结果、尚未确定的部分和可行的下一步说清。只在需要时给续读、纠正或恢复方法。 |
| 角色工作规范 | 拿到材料之后，谁负责什么判断？ | 写长期有效的职责，例如引用时核对假设、结题时核对目标覆盖。不要把一串工具调用写成研究步骤。 |

同一条规则只在最合适的地方完整说明。若调用者必须立刻采取一个不明显的动作，例如候选待审时结束本轮，就在最接近该动作的位置给出简短提示。工程原理、旧版差异和验收依据留在开发文档中，不拼入模型提示。

## 三、逐条审稿

### 能力、差异与必要性

每次新增或精简工具文案，先对照实际接口，再把拟稿与同一角色能用的相邻工具放在一起读，最后逐句试删。

| 审查问题 | 通过标准 |
|---|---|
| 能力准确吗？ | 对照输入、成功结果和缺项样本。既不承诺工具做不到的事，也不漏掉会改变选用判断的能力。 |
| 差异明确吗？ | 给出两个相近任务，只改变已知材料或所需结果。读者能从说明判断各工具能帮到哪一步，无须事先知道产品名。 |
| 文字必要吗？ | 删去一句或一个修饰语，若不影响选用、传参、解读回执或遵守权限与安全边界，就删去。保留会改变判断的短语，不用场景清单替代它。 |

### 示例：Matlas 定理检索

[T15 正式文案](../prompts/tools/planning.md#t15-search_arxiv_theorems)由工具表维护。下表只比较决定选用的措辞。

| 原措辞 | 修订 | 审稿理由 |
|---|---|---|
| `Find indexed` | `Semantic search` | “已建索引”没有说明怎样匹配。只有想证明的命题、不知道论文名时，按数学内容检索正是选用理由。 |
| `source locators for further checking` | `matching mathematical statements with available arXiv and theorem IDs` | 说明返回的是数学陈述，并指出可用的定位信息。[检索服务](../../packages/hana-math/literature-service.mjs)允许编号缺失，不能删掉 `available`。 |
| `including its objects and distinguishing assumptions` | `in natural language or LaTeX` | 参数说明交代可输入的形式。怎样组织假设由研究员决定；接受 LaTeX 文本不保证能做符号等价判断。 |

“发现结果、寻找引理、定位来源”重复了已有用途，可以删去。核实原文的提醒留在成功回执中。用[选用对照](../prompts/checks.md#工具选用对照)复查精简后的效果。

### 交付边界

1. **先写一个真实用途。** 已知编号就能直取原文。只知道关键词才需要找候选。若一个工具包含多个动作，总说明写它管理的对象，各动作分别写清读什么或改变什么。
2. **用词与证据相称。** 命中不代表适用，未命中不代表不存在。说明里说“命题”，交付的就要包含全部假设和量词；只有截取的文字就称“节选”。写操作区分受理、完成、登记与送达。
3. **只在确有必要时下命令。** 能说清少做这一步会违反哪条授权、归属、核验要求或真实运行条件，才写成义务。便利做法留给研究员选择。不得用说明弥补引擎应当执行的校验。
4. **让正常工作可以继续。** 区分没有结果、尚未读完、读取失败和无权读取。不要让作者预先拆短正文来迁就传输上限。写入结果不明时，先查原操作的结果，不能让调用者盲目重发。
5. **按调用者实际可用的能力写。** 分清普通项目、限时、精炼和其他角色。一个动作在某个模式下不可用，就不在该模式的说明中推荐它。未决提案和未实现的行为不能当作现有承诺。

面向模型的文案用英文，保留原题、引文和历史记录原文。工具文档通常一至三句，能用一句说清就停。送审时每个工具一行，每个参数另列一行并标明所属工具；情境回执单列。只有英文文案进入对应位置，中文审稿说明不注入模型。

## 四、工具文档送审样表

以 `fact_search` 为例：`fact_search` 是工具名，`query` 是它的参数名。表 A 的英文写入工具的 `description`；表 B 的英文写入各自的 `parameters.properties.<参数名>.description`。表 C 只在发生对应情况时返回。

### A　工具文档

| 工具名 | 工具文档（英文拟稿） |
|---|---|
| `fact_search` | Search verified project Facts by mathematical terms. Returns ranked matches with Fact IDs and statements. Use `fact_get` to inspect a proof. |
| `fact_get` | Read a verified local Fact by ID, including its statement, proof and direct premises. Long records start on the first response. |
| `fact_diff` | Compare two proof routes by their final Fact IDs. Returns shared and route-specific IDs, including direct and indirect dependencies recorded in the graph. |
| `fact_submit` | Submit a statement and its complete proof for independent review. If `pending` is true, end this turn. Cite the new Fact only after registration is confirmed. |

### B　参数文档

“必填”按当前工具声明列出。`predecessors` 在接口上可省略；证明实际引用了项目 Fact 时，须列明相应编号。类型栏列出提供有效值时的类型。

| 所属工具 | 参数名 | 类型 | 必填 | 参数文档（英文拟稿） |
|---|---|---|---|---|
| `fact_search` | `query` | 字符串 | 是 | Distinctive mathematical terms from the statement or proof, e.g. “outward conormal”. |
| `fact_search` | `limit` | 整数 | 否 | Maximum number of matches to return. Defaults to 10. |
| `fact_get` | `fact_id` | 字符串 | 是 | The full 16-character lowercase hexadecimal Fact ID, e.g. `7c5a91de8420b613`. |
| `fact_get` | `cursor` | 字符串 | 否·可空 | Omit or pass null for the whole record if it fits, or the first page otherwise. Use `"start"` to request page one explicitly or pass the returned `nextCursor` to continue. |
| `fact_diff` | `left` | 字符串数组 | 是 | One or more final Fact IDs for the first route. Prerequisites are included automatically. |
| `fact_diff` | `right` | 字符串数组 | 是 | One or more final Fact IDs for the second route. Prerequisites are included automatically. |
| `fact_submit` | `statement` | 字符串 | 是 | State the precise claim, including its hypotheses, quantifiers and conclusion. |
| `fact_submit` | `proof` | 字符串 | 是 | Give the full argument. Define new notation in the statement or proof. Cite each external theorem precisely and show that its hypotheses hold here. |
| `fact_submit` | `predecessors` | 字符串数组 | 否 | List the IDs of verified local Facts used directly in the proof. Include each ID once. |
| `fact_submit` | `glossary_introduces` | 对象 | 否 | Map new symbols to single-line definitions. Symbol names cannot contain colons. The reviewer does not see this map. |
| `fact_submit` | `intuition` | 字符串 | 否 | Explain the idea behind the argument. Keep every step needed for verification in the proof. |
| `fact_submit` | `source_id` | 字符串 | 否 | The ID of the shared research note this submission develops, if any. Do not use a paper or arXiv ID. |
| `fact_submit` | `external_refs` | 对象数组 | 否 | Bibliographic records for external sources. The reviewer sees citations in the proof, not these records. |

### C　情境回执

| 所属工具 | 触发条件 | 回执文案（英文拟稿） |
|---|---|---|
| `fact_search` | 查询成功但没有命中，示例关键词为 outward conormal | No project Facts matched “outward conormal” in this search. |
| `fact_get` | 长文首段或中段未完 | This Fact continues. Keep the same `fact_id` and pass {{nextCursor}} as `cursor`. Join `markdownFragment` values from this version in order until `nextCursor` is null. |
| `fact_diff` | `truncated: true` | Counts cover the full sets. The ID lists are incomplete. To check whether a particular Fact is absent, inspect the relevant closure with `fact_closure`. |
| `fact_submit` | `pending: true` | Submitted for independent review. No new Fact has been registered yet. End this turn and await the review result. |

**审稿备注，不进入上述文案。** `fact_search` 的 `statements` 以修复命题截断为前提，修复前仅能承诺提供预览。`fact_diff` 比较的是登记的依赖；两条路线都用了同一条引理，不说明它在数学上不可绕开。

**接线时分清版本与收件人。** [T21](../prompts/tools/knowledge.md#t21-fact_get) 短文照旧，长文首调即给正文、未完标志和续读位置。保留显式起页；只有旧版整篇超限且能分页时才用 `FACT_GET_TEXT_LIMIT` 提示起页。每页复核授权与版本，换版不混拼。[T23、T26](../prompts/tools/graph.md) 缺省 `structure`，可直接选 `full`，不把旧版预览当作完整命题。T20 待审回执和 [V3 退稿](../prompts/research.md#v3-反馈) 分开交付；分类可选，不决定是否交付摘要、问题、位置和建议。超限标明未完并给原 Worker 获准的完整读回。

## 五、审阅标准

拿同一个数学问题，分别让知道编号的人、只知道主题的人、能直接证明的人读这些文字。三个人都应当知道怎样继续，也都能省去与自己无关的步骤。再把引理里的一个假设改掉，或让提交停在待审状态，说明仍应使人看清哪些结论还不能下。
