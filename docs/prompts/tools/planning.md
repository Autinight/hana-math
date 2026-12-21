# T13、T15 · 参考项目与文献

[文案目录](../README.md) · [读表与装配](../README.md#工具表怎么用) · [共用回执](../receipts.md) · [可见范围](../inventory.md#交付给谁)

## A 工具文档

| 编号 | 工具名 | 面向谁 | Description（英文） |
|---|---|---|---|
| [T15](#t15-search_arxiv_theorems) | `search_arxiv_theorems` | 有 Matlas 权限的研究角色及 Editor、Citation | Semantic search over arXiv theorems, lemmas and definitions. Returns matching mathematical statements with available arXiv and theorem IDs. |

## T13 math_reference_read

参考项目按 [Objective 的统一声明](../objective.md#tool-math_reference_read) 读取。

| 场景 | 回执 |
|---|---|
| 同名或多挂载未指明 | Select one reference by its full project ID from list. |
| 撤挂或无权限 | This reference is unavailable. Check the current mounts before requesting more material. |

## T15 search_arxiv_theorems

下表的检索任务常量由[文献服务](../../../packages/hana-math/literature-service.mjs)发给检索端，不供对话角色执行。改动时核对检索协议。索引与原生网页权限分开，覆盖核验、Writer、Referee、Reader 无此工具。

### 按条件替换

| 适用条件或替换位置 | 英文文案 |
|---|---|
| 检索请求 task 常量 | Find theorems, lemmas or definitions relevant to the mathematical statement in the query. |

### B 参数

| 所属工具 | 参数路径 | 类型 | 必填键 | 参数说明（英文） |
|---|---|---|---|---|
| `search_arxiv_theorems` | `query` | 字符串 | 是 | A mathematical statement or description of the result sought, in natural language or LaTeX. |
| `search_arxiv_theorems` | `num_results` | 整数 | 否·可空 | Number of results to request (1–100, default 10). |
| `search_arxiv_theorems` | ＋`cursor` | 字符串 | 否 | Continue reading the same search results. |

### C 情境回执

| 所属工具 | 触发条件 | 英文回执 |
|---|---|---|
| `search_arxiv_theorems` | 成功 | Indexed statements and available arXiv and theorem IDs follow. Check the source passage and its standing assumptions before citing a nonstandard result. |
| `search_arxiv_theorems` | 空且无错误 | The index returned no matches for this query. |
| `search_arxiv_theorems` | 网络或服务错误 | The index request failed. No conclusion about matching sources is available. |
| `search_arxiv_theorems` | 定位缺项 | The index did not supply a complete locator for this item. Verify its identity before citing it. |
| `search_arxiv_theorems` | 材料过长 | Further index text is available at cursor {{nextCursor}} for this query. |
