# Paper Studio：独立论文出版板块架构设计

> 状态：Paper Studio 1.0 架构基线（已落地收口；2.0 升级后的 5 角色 × 6 阶段工作流、退役 `paper-auditor` 及用户拍板重构闭环见 [Paper Studio 2.0 工作流设计](paper-studio-2.0-methodology.md)）
>
> 相关代码：[project-report-service.mjs](../../packages/hana-math/project-report-service.mjs)、[paper-compile-service.mjs](../../packages/hana-math/paper-compile-service.mjs)、[profile-service.mjs](../../packages/hana-math/profile-service.mjs)、[research-sessions.mjs](../../packages/hana-math/research-sessions.mjs)

---

## 1. 背景与目标

现有论文管线集中在 [project-report-service.mjs](../../packages/hana-math/project-report-service.mjs)（3,112 行）及 15 个 `paper-*.mjs` 文件（合计 6,363 行），核心问题如下：

1. **硬编码碎片化状态机**：需要由外部 Creator 会话手工推进十余个 `math_project` 动作，每步传递复杂的哈希与报告绑定 ID，交互体验极差。
2. **写手无工具单轮盲写**：写稿/改稿/审稿会话都是无工具的一次性文本生成，既不能按需查阅源项目的 Fact Graph，也不能在写完章节后立即本地编译排错，更无法与用户持续对话打磨论文结构。
3. **与单项目强耦合**：寄生在单个项目的 `reports/` 目录下，无法自然支持「一项目拆多篇论文（Part I / Part II）」或「多项目合写一篇论文（例如三维 + 四维研究合并成稿）」。

### 核心设计原则

将 **数学研究（Research）** 与 **论文出版（Paper Studio）** 彻底解耦为两个平级板块，用一套清晰、可对话、多专职 Subagent 协作的轻量模块取代旧状态机，并守住三条由后端确定性保证的硬底线：

1. **事实源严格只读与真值分层**：Paper 可完整只读挂载源项目的 `fact_graph`、`global_memory`、`glossary`、`subgoals` 与 `PROBLEM.md` / 结项信息，绝不能反写源项目任何状态；同时严格区分两层语义——**只有 `fact_graph` 中的规范事实是数学真值权威**，`global_memory`（`obstacle / dead_end / counterexample / strategy`）仅用于补充写作动机、技术对比与 Remark/反例讨论，绝不能冒充已证定理。
2. **引文核验独立证据**：引文必须由独立的 `paper-citation` 角色联网核验并写入结构化账本，拒绝未核验引文冒充已核验。
3. **TeX 编译独立证据**：复用并扩展已加固的 [paper-compile-service.mjs](../../packages/hana-math/paper-compile-service.mjs)（`-no-shell-escape`、`openin_any=p`、`-recorder` 两遍编译），以真实编译出的 PDF 与日志作为唯一编译证据。

---

## 2. 总体架构

```mermaid
flowchart TD
    User["用户 (首页对话 / 看板)"] <--> Editor["Paper Editor 主会话<br/>(home / public, 可直接对话)"]

    subgraph Research["源研究项目 (严格只读，支持 1..N 个项目)"]
        FG1["Project A: Fact Graph + Global Memory<br/>+ Glossary / Subgoals / PROBLEM / 结项主定理"]
        FG2["Project B: Fact Graph + Global Memory<br/>+ Glossary / Subgoals / PROBLEM / 结项主定理"]
    end

    Editor -->|"paper_source_graph / paper_source_memory<br/>Worker 同款只读项目视图"| Research
    Editor -->|"paper_file<br/>读写大纲/符号表/稿件"| WS["papers/&lt;paperId&gt;/<br/>独立论文工作区"]
    Editor -->|"paper_dispatch<br/>后端托管派工 (可并行)"| Dispatch["Paper Dispatch 调度器<br/>(复用 research-sessions 底座)"]

    Dispatch --> Writer["paper-writer<br/>(按章写/改 .tex + 局部试编译)"]
    Dispatch --> Auditor["paper-auditor<br/>(V1 核查全图谱 / 精修核查主定理不漂移)"]
    Dispatch --> Referee["paper-referee<br/>(成稿盲审，无源项目权限，核心准出门槛)"]
    Dispatch --> Citation["paper-citation<br/>(独立联网引文核验)"]
    Dispatch --> Reader["paper-reader<br/>(冷读者：仅做可读性诊断与复读对比)"]

    Writer -->|"只读 Fact Graph / Glossary / Memory"| Research
    Writer -->|"限定读写 versions/vN/manuscript/"| WS
    Writer -->|"paper_compile"| TeX["Hardened TeX Compiler<br/>(支持多文件 \\input + Bib)"]
    Auditor -->|"只读核对 Fact Graph & dead_end"| Research
    Auditor -->|"只读核对"| WS
    Referee -->|"仅只读完整成稿 (纯盲审)"| WS
    Reader -->|"仅只读完整成稿与 BRIEF (无打回权)"| WS
    Citation -->|"只读 external_refs & 文献笔记"| Research
    Citation -->|"web_search / web_fetch / arXiv"| Web["外部文献源"]
    Citation -->|"更新账本"| WS

    Editor -->|"paper_compile"| TeX
    TeX -->|"PDF + 结构化报错/警告"| WS
    Editor -->|"paper_deliver (默认交付 current READY)"| Delivery["交付: main.pdf + arXiv 源码 zip"]
```

---

## 3. 六类单一职责 Agent 模板

在 [profile-service.mjs](../../packages/hana-math/profile-service.mjs) 中，将角色拆分为「研究角色（`main / worker / verifier / explorer`）」与「论文角色（`paper-editor / paper-writer / paper-auditor / paper-referee / paper-citation / paper-reader`）」两组，在 Math 设置页（[panel.html](../../packages/hana-math/ui/panel.html)）独立分组展示，各自拥有唯一固定工具集、独立提示词以及独立模型与思考档位（零模式特判分支）：

| 角色 ID | 会话属性与职责 | 核心工具集（固定，零分支） | 权限边界与行为约束 |
| :--- | :--- | :--- | :--- |
| **`paper-editor`** | **主编**（`home` / `public`，首页可见；默认先全自主跑完 V1 `READY` 再交付，之后按用户指令或 `polish` 推进精修） | `read`、`web_search`、`web_fetch`、`current_status`、`task` + `paper_source_graph`、`paper_source_memory`、`paper_file`、`paper_dispatch`、`paper_compile`、`paper_deliver` | 拥有完整 Worker 同款只读项目视图，但禁止修改源项目与跑任意 shell；负责双流水线统筹（V1 起草闭环 + V2+ 精修规划）、精选核心支点事实、播种 `NOTATION.md`，以及与用户对话改稿 |
| **`paper-writer`** | **章节写手**（`plugin_private`，按章节派发或全篇行文润色，支持多章并行） | `read` + `paper_source_graph`、`paper_source_memory`（只读查事实原文、Glossary 与障碍/反例背景）、`paper_file`（仅限当前版本 `manuscript/` 与 `NOTATION.md`）、`paper_compile`（写完立刻试编译修错） | **禁止联网编造引文**；禁止越界读写论文目录外文件；`Global Memory` 仅可用于写动机、技术障碍对比与 Remark/反例讨论，**绝不可把未入 Fact Graph 的 `finding` 当作已证定理引用**；源事实图未写明的跳步必须标 `[GAP: ...]` |
| **`paper-auditor`** | **源图谱核查员**（`plugin_private`，对照源项目做真值与防漂移审计） | `read` + `paper_source_graph`（数学真值唯一基准）、`paper_source_memory`（只读查 `glossary` 与 `dead_end / counterexample` 反向排雷）、`paper_file`（只读稿件）、`paper_review_submit` | **严格只读**、不继承 Writer 思考链；**在起草流水线（V1）**逐条核查定理假设偏移、前驱依赖与混用未证 Memory；**在精修流水线（V2+）**仅核查主定理（`headlineFactIds`）陈述未被改弱或偷换概念，**不束缚证明重构** |
| **`paper-referee`** | **成稿盲审员**（`plugin_private`，天生无源项目权限，纯期刊盲审与准出门槛） | `read` + `paper_file`（只读完整 `manuscript/` 与最新编译摘要）、`paper_review_submit` | **天生剥离所有源项目只读工具**，彻底消除知情审稿人的“知识诅咒”；模拟顶刊审稿人通读完整成稿，专门抓**自包含性缺口、跨章逻辑断层、论证跳跃与符号矛盾**；**既是 V1 也是精修版 `READY` 的核心数学准出门槛**（V1 可读性意见只记 `should-fix/minor` 不阻断，精修轮对大改结构独立重新验真） |
| **`paper-citation`** | **引文核验员**（`plugin_private`，独立联网核验） | `read`、`web_search`、`web_fetch` + `search_arxiv_theorems`、`paper_source_graph`（只读 `external_refs`）、`paper_source_memory`（只读检索文献笔记）、`paper_file`（只读稿件与账本）、`paper_ledger_update` | 逐条核验 `REFERENCE_LEDGER` 与文中所有 `\cite{...}` 的作者、年份、标题、arXiv/DOI、被引定理编号及适用条件是否与正文用法匹配，标注 `verified / mismatch / unverified / hallucinated` |
| **`paper-reader`** | **冷读者**（`plugin_private`，纯目标读者视角，仅用于精修流水线诊断与复读对比） | `read` + `paper_file`（仅只读 `BRIEF.md` 与当前版本 `manuscript/`，允许写 `reviews/diagnosis-*.json`） | **天生无源项目工具、无 `paper_review_submit` 硬打回权**；职责与“找数学错”完全解耦，专注回答**哪里读不下去、哪组引理太碎、Intro 是否交代清楚核心困难与路线图**，并在改写后复读对比问题是否明显减少 |

### 为什么优先用 App 后端托管 `paper_dispatch`（而不是裸调原生 `agent`）

1. **权限天然按角色锁定**：6 个角色各有唯一固定工具集——`paper-referee` 与 `paper-reader` 天生零源项目权限、`paper-auditor` 严格只读、`paper-writer` 严格禁网且限定目录、`paper-citation` 专注联网写账本，后端无需维护条件模式分支。
2. **分角色模型与思考档位**：用户可在 Math 设置页给 Writer 配写作强模型、给 Auditor 配快准核查模型、给 Referee 单独配最强长上下文推理模型（如 `xhigh` 做跨模型对抗盲审）、给 Citation 配快速联网模型。
3. **跨宿主版本稳定**：复用已有成熟的 [research-sessions.mjs](../../packages/hana-math/research-sessions.mjs) 会话底座，在 Hana `1.6.31` 与 `1.6.40+` 上行为一致，且天然支持多章节并行写稿与结构化回执。

---

## 4. 数据模型与独立工作区布局

论文不再寄生于 `research/projects/<projectId>/reports/`，统一落盘在 `sdk.dataDir/papers/<paperId>/`：

```text
sdk.dataDir/papers/<paperId>/
├── paper.json                  # 论文元数据、源项目与 headlineFactIds、currentVersion 指针（始终指向最新 READY 版本）
├── BRIEF.md                    # 标题、作者/单位、目标期刊/arXiv、写作风格与用户特殊要求
├── NARRATIVE.md                # 从源项目自动提取的只读研究主线摘要（PROBLEM + 结项主定理说明 + 关键路径）
├── OUTLINE.md                  # 主编与用户对齐的章节大纲，以及每章绑定的核心支点 fact_ids
├── NOTATION.md                 # 全局符号、术语与自定义宏约定表（多 Writer 并行防符号打架）
├── STYLE_GUIDE.md              # 默认 amsart 写作规范（含去 AI 腔规则，后续可扩展从用户个人样稿提炼）
├── REFERENCE_LEDGER.json       # 引文核验账本（由源闭包 external_refs 自动播种，Citation 角色维护）
└── versions/
    └── v1/                     # 不可变版本快照（v1 为起草版，v2/v3... 为精修版；current 指向最新 READY）
        ├── status.json         # READY 或 DRAFT（附未过项清单）+ manuscriptDigest
        ├── polish-plan.json    # （仅 v2+）精修轮次的主题、目标与改动规划
        ├── manuscript/
        │   ├── main.tex        # 主控文件（导言区 + \input{sections/...} + 参考文献）
        │   ├── macros.tex      # 统一宏定义
        │   ├── refs.bib        # BibTeX 文献库（或手动 thebibliography）
        │   └── sections/
        │       ├── 01-introduction.tex
        │       ├── 02-preliminaries.tex
        │       ├── 03-main-results.tex
        │       └── ...
        ├── reviews/
        │   ├── audit-round-1.json      # 源图谱审计 / 主定理保真检查（机读 JSON）
        │   ├── audit-round-1.md        # 自动渲染的人读版核查报告
        │   ├── referee-round-1.json    # 成稿盲审报告（机读 JSON）
        │   ├── referee-round-1.md      # 自动渲染的期刊式人读盲审单
        │   ├── citation-round-1.json   # 引文核验报告（paper-citation）
        │   └── diagnosis-v1.json       # （精修轮）paper-reader 冷读诊断与复读对比
        └── builds/
            └── latest/
                ├── main.pdf            # 最新真实编译产物
                ├── compile.log         # 完整编译日志
                └── summary.json        # 页数、错误数、未定义引用/交叉引用统计、源码 sha256
```

### 不可变版本快照与单向晋升规则

- 每次运行在 `versions/vN/` 独立落盘，**已有 `READY` 版本永远冻结只读**。
- 只有全部硬门槛通过的版本才会盖 `READY` 章并将 `paper.json.currentVersion` 推进到 `vN`；未通过则保留为 `DRAFT-vN`，`currentVersion` 保持不变——**后续精修永远不会把已经正确的稿子改坏**。

### 原生支持三种项目—论文映射

`paper.json` 的 `sources` 为数组结构：

```json
{
  "sources": [
    {
      "projectId": "project-xxx",
      "label": "3D Fraser-Schoen",
      "headlineFactIds": ["a1b2c3d4e5f60718"]
    }
  ]
}
```

- **1 项目 → 1 论文**：默认自动预填源项目的 `completion_fact_ids`（即事实图上高亮的 `★ 主定理`）及其前驱闭包；
- **1 项目 → 多篇论文**：为同一源项目创建多个 `paperId`，分别绑定不同 `headlineFactIds`（如主论文 + 配套技术论文）；
- **多项目 → 1 篇合著论文**：`sources` 挂载多个源项目（如三维 + 四维），事实统一按 `projectId:factId` 唯一寻址。

---

## 5. 工具接口设计

### 5.1 外部入口工具：`math_paper`（Creator 会话 / 看板调用）

替代旧版分散在 `math_project` 中的十余个 `paper_*` 动作，只暴露 6 个清晰动作：

- `create`：指定 `sources`（1 个或多个 `projectId` + 可选 `headlineFactIds`）、可选 `title / brief / autoDraft`（默认 `autoDraft: true`，零打断直出 `v1 READY`）→ 自动计算前驱闭包、播种 `REFERENCE_LEDGER.json` 与 `NARRATIVE.md`、创建首页可见的 `paper-editor` 主会话并启动起草流水线。
- `polish`：以当前冻结的 `currentVersion`（`READY` 稿）为输入，创建新版本目录 `versions/vN/` 并启动精修流水线（支持指定主题：`structure` 结构重构 / `prose` 行文润色 / 自定义指令）。
- `list`：列出所有论文及其 `currentVersion`、状态、源项目绑定、最新编译/审稿摘要。
- `status`：查看单篇论文详细进度（各版本快照状态、章节清单、编译页数与报错、Auditor / Referee 未解决 `must-fix` 数、Citation 核验统计）。
- `deliver`：将指定版本（默认 `currentVersion`）已编译通过的 `main.pdf` 与可直接提交 arXiv 的 `arxiv-source.zip` 通过 `stage_files` 交付给用户。
- `archive`：归档论文（保留工作区与产物，从活跃列表收起）。

### 5.2 主编与 Subagent 内部工具（Worker 同款只读心智 + 严格角色授权）

所有对源项目的读取底层统一复用同一个**公共只读查询层（`project-read-query`）**，直接对接 `engine/` 现有的 Python Core 只读接口，零重复实现；当论文只挂载单个源项目时 `projectId` 自动默认省略，多源项目时按 `projectId` 显式区分（该只读查询层未来也可直接复用于「研究 Main 跨项目只读查询历史项目 facts 与 memory」）：

1. **`paper_source_graph`**（只读：Editor / Writer / Auditor / Citation，对齐 Worker 的 `fact_graph_map / graph_neighbors / fact_search / fact_get`；**不授予 `paper-referee` 与 `paper-reader`**）：
   - `skeleton` / `map`：返回已挂载源项目前驱闭包的紧凑拓扑骨架（`factId`、一行陈述、深度、入度、`isHeadline`、`predecessors`、子项目溯源标记），让主编无需将百条事实原文塞进上下文即可规划章节。
   - `get` / `batch_get`：按需读取指定 `factId` 的完整 `statement / proof / intuition / external_refs`（支持对 `encapsulated` 子项目合并节点按需下钻查看其内部已验闭包）。
   - `search` / `neighbors`：在绑定源项目事实图中按 BM25 关键词检索或展开前驱/后继邻居。
2. **`paper_source_memory`**（只读：Editor / Writer / Auditor / Citation，对齐 Worker 的 `gm_recent / gm_search / gm_get` 与项目只读视图；**不授予 `paper-referee` 与 `paper-reader`**）：
   - `gm_recent` / `gm_search` / `gm_get`：两阶段紧凑读取源项目 `Global Memory`（重点用于提取 `obstacle / dead_end / counterexample / strategy` 与文献笔记，支撑 Introduction 动机阐述、技术对比与 Remark 讨论；**返回体显式标记 `authority: "non-canonical-memory"`**，防止任何角色将其误当作已证定理）。
   - `glossary`：只读获取源项目术语与符号表，用于自动播种 `NOTATION.md`，避免成稿符号与研究期脱节。
   - `subgoals`：只读获取源项目 `subgoal` 清单及结项状态，帮助主编快速映射研究模块到论文章节大纲。
   - `project_docs`：只读获取源项目 `PROBLEM.md`、`OPERATOR.md`、`master_guidance` 与 `completion` 结项摘要。
3. **`paper_file`**（路径严格沙箱化在 `papers/<paperId>/`）：
   - `list` / `read` / `write` / `patch`（支持局部精确替换，避免小改重写整章）。
   - 写权限按角色隔离：Auditor / Referee / Citation 禁止写 `manuscript/`，Writer 仅可写当前草拟版本 `versions/vN/manuscript/` 与 `NOTATION.md`，Reader 仅可写 `reviews/diagnosis-*.json`。
4. **`paper_dispatch`**（仅 Editor）：
   - 参数：`{ role: 'writer' | 'auditor' | 'referee' | 'citation' | 'reader', task, version?, section?, factIds?, files?, parallelGroup? }`。
   - **单一职责，零模式分支**：每个角色直接映射到其唯一固定工具集与角色提示词。
   - **支点筛选守卫**：当闭包 ≥ 10 条事实且派发 `writer` 时，要求主编显式传入该章精挑的 `factIds` 支点清单，避免一次性倾倒百条事实导致平铺堆砌。
   - 支持同轮并行派发多个 `writer`（同时写不同章节），或并行派发 `auditor` + `citation`。
5. **`paper_compile`**（Editor / Writer）：
   - 升级 [paper-compile-service.mjs](../../packages/hana-math/paper-compile-service.mjs) 支持多文件目录编译（复制整个 `manuscript/` 进隔离编译目录，支持 `\input{sections/*.tex}`、`macros.tex`、`refs.bib` / `bibtex` 或手动 `thebibliography`，保持 `-no-shell-escape` 与 `openin_any=p` 沙箱加固）。
   - 返回结构化摘要：`{ ok, pdfPages, errors: [{ file, line, message }], warnings: { undefinedRefs, undefinedCites, overfullBoxes }, buildDigest }`。
6. **`paper_review_submit` / `paper_ledger_update` / `paper_deliver`**：
   - 分别用于 Auditor / Referee 提交结构化审计与盲审 JSON、Citation 更新引文账本、Editor 触发打包交付（自动根据门槛状态盖 `READY` 或 `DRAFT` 章）。

### 5.3 审稿打标与跨轮次追踪协议（`paper_review_submit`）

采用类似 GitHub PR Review 的**「正文零污染 + 外部精确源码锚点」**机制：Auditor 与 Referee 绝不往 `.tex` 稿件中插入任何注释或标记，而是统一通过 `paper_review_submit` 提交经后端 Schema 校验的结构化 JSON，并自动同步渲染一份人类可读的 Markdown 审稿单（`reviews/<role>-round-N.md`）：

```json
{
  "round": 1,
  "verdict": "major-revision",
  "summary": "整篇论文的总体评价...",
  "issues": [
    {
      "id": "REF-1",
      "severity": "must-fix",
      "category": "self-containment",
      "location": {
        "file": "manuscript/sections/03-main-results.tex",
        "startLine": 112,
        "endLine": 128,
        "label": "thm:main",
        "quote": "原文关键一两句摘录（防后续行号漂移）"
      },
      "problem": "Theorem 3.2 使用了常量 C_0，但前文从未给出定义。",
      "suggestion": "在 Section 2 补全 C_0 的显式定义或给出明确引用。"
    }
  ],
  "resolutions": [
    { "issueId": "REF-0", "status": "resolved", "note": "第 2 轮复审时对上一轮遗留项逐条核销" }
  ]
}
```

- **角色差异字段**：`paper-auditor` 使用 `AUD-1, AUD-2...` 编号，并在 `location` 中附加 `factIds: [...]`，把稿件行号直接锚定到源项目 `fact_graph` 节点；`paper-referee` 使用 `REF-1, REF-2...`，仅锚定稿件本身。
- **枚举规范**：`severity` 仅允许 `must-fix | should-fix | minor`；`category` 仅允许 `math-gap | hypothesis-mismatch | self-containment | notation | structure | clarity`。
- **跨轮次闭环**：第 2 轮及以上复审时，后端将上一轮所有未结项 `issues` 作为清单喂给审稿员，要求在 `resolutions` 中逐条表态 `resolved | still-open`，避免重复找茬或静默遗漏；Writer 修订时直接依据 `location + problem + suggestion` 对指定章节精准 `patch`。

### 5.4 多轮审稿的上下文契约（每轮冷启动 + 精确差异包）

为避免“上下文滚雪球”和“二审反复翻旧账永不收敛”，`paper-referee` 与 `paper-auditor` **每一轮都必须开启全新冷启动会话**，不继承上一轮对话历史，而由后端按轮次注入精确、紧凑的材料包：

| 轮次 | 会话状态 | 注入材料包 | 隔离边界与收敛规则 |
| :--- | :--- | :--- | :--- |
| **Round 1（一审）** | 全新冷启动 | 角色提示词 + `BRIEF.md`（仅外部定位）+ 最新完整 `manuscript/` + 最新编译摘要 | **Referee 严禁注入**源项目 `fact_graph / global_memory / NARRATIVE / OUTLINE`、Writer 记录或 Auditor 报告；Auditor 额外获得 `OUTLINE.md` 与源项目只读工具 |
| **Round 2（修订复审）** | 全新冷启动 | 同 Round 1 + **上一轮未结 `issues` JSON** + **Editor 汇总的 Author Response（逐条修改说明）** + **相对 Round 1 快照的精确 `unified diff`** | 必须逐条核销上一轮 `REF-*` / `AUD-*`（`resolved / still-open`），重点查 `diff` 是否引入新漏洞或符号冲突；遵循期刊二审礼仪，除非在未改区发现此前遗漏的**实质数学错误（`math-gap`）**，不得突然翻旧账提新文风大改 |
| **精修轮复审 / 重审** | 全新冷启动 | 结构大改后默认**直接冷启动盲审新稿**（不带旧稿包袱）；若为局部修订则带新旧 `diff` + `polish-plan.json` 摘要 | 证明结构大改后旧稿等价性并非良定义，由 `paper-referee` 独立按期刊标准验真（`must-fix = 0`）作为核心准出门槛 |

---

## 6. 双流水线出版工作流（起草保正确，精修保好读）

Paper Studio 将出版拆分为两条解耦的流水线，通过 **`READY` 版本契约**衔接：

| | 流水线 A：起草流水线（`create` → `v1 READY`） | 流水线 B：精修流水线（`polish` → `v2, v3... READY`） |
| :--- | :--- | :--- |
| **输入** | 源项目 Fact Graph + Global Memory | 当前冻结、只读的 `currentVersion`（`READY` 稿） |
| **唯一目标** | **正确**：支撑层选对、论证无缺口、引文真实、可编译 | **好读**：结构清晰、有直觉路线图、无碎引理、去 AI 腔 |
| **验收门槛** | 编译 + 引文 + Auditor（全图谱）+ Referee（Math `must-fix=0`） | 编译 + 引文 + **Referee 独立验真（核心门禁）** + Auditor（仅查主定理未漂移）+ Reader 确认改善 |
| **可读性处理** | 仅作软引导（`STYLE_GUIDE.md` 提示、`referee` 可读性问题记 `should-fix/minor`），**不阻断 `v1 READY`** | 作为本流水线的一等公民，允许大幅重构证明结构、合并引理、重写 Introduction 与行文 |
| **失败后果** | 产出 `DRAFT-v1` 并附未清项清单 | 保留为 `DRAFT-vN`，**`currentVersion` 仍指向原 `READY` 稿，没有任何损失** |

### 6.1 流水线 A：起草流水线（默认零打断直出 `v1 READY`）

用户在拿到**第一版完整成稿（`v1`）**前不需要频繁参与：只需发起一次创建（参数可全留默认），`paper-editor` 即全自主跑完最小关键路径闭环，直接把**已编好、已过源图谱审计、已核引文、已过成稿盲审**的 `v1` 交到用户手上。

```mermaid
sequenceDiagram
    actor User as 用户
    participant Editor as Paper Editor (主页会话)
    participant Writers as paper-writer (并行)
    participant TeX as TeX Compiler
    participant Aud as paper-auditor
    participant Cit as paper-citation
    participant Ref as paper-referee (盲审)

    User->>Editor: 发起写论文 (指定源项目，参数可全留默认)
    rect rgb(245, 248, 255)
        Note over Editor,Ref: 流水线 A：全自主直出 v1 READY（最小关键路径，可读性不阻断 READY）
        Editor->>Editor: 自动读 Fact Graph / Memory / Glossary，生成 BRIEF / OUTLINE / NOTATION
        par 按章节并行撰稿
            Editor->>Writers: 派发 Sec 1-2 (附精挑 factIds + NOTATION + STYLE_GUIDE 软引导)
            Editor->>Writers: 派发 Sec 3-4 (附精挑 factIds + NOTATION + STYLE_GUIDE 软引导)
        end
        Writers->>TeX: 写完局部试编译，自修语法/宏错误
        Writers-->>Editor: 返回章节成稿与 [GAP] 清单
        Editor->>TeX: 全文合编，产出初稿 PDF
        par 初稿双轨质检
            Editor->>Aud: 对照源 Fact Graph / Memory 核查忠实度
            Editor->>Cit: 联网逐条核验 REFERENCE_LEDGER 与 \cite{}
        end
        Aud-->>Editor: 源一致性审计报告
        Cit-->>Editor: 结构化引文账本
        Editor->>Writers: 自动修掉所有明确 must-fix 与错位/虚假引文
        Editor->>TeX: 复编至 0 error / 0 undefined ref
        Editor->>Ref: 仅交完整成稿，独立顶刊视角盲审
        Ref-->>Editor: 成稿盲审报告 (数学 must-fix 阻断；可读性只出 should-fix/minor)
        Editor->>Writers: 自动按盲审 must-fix 完成 v1 修订与复编
    end
    Editor->>User: 盖 READY / DRAFT-v1 章，交付 v1 PDF + 源码包 + DELIVERY_MANIFEST
```

#### 流水线 A 的自治边界（何时才提前打断用户？）

为避免既不打扰用户、又绝不盲目空转烧预算，流水线 A 设定明确的自治与中断边界：

1. **自动缺省填充**：未提供标题/作者/期刊时，自动拟定学术标题、作者位用标准占位符、默认 `amsart` arXiv 风格；`headlineFactIds` 默认直接继承源项目 `completion_fact_ids`（即事实图上的 `★ 主定理`）。
2. **自动审修预算上限**：默认最多自动执行 **2 轮**「质检 → 修稿 → 复编」循环（`source-audit + citation` 最多 2 轮、`blind-referee` 最多 2 轮），防止个别顽固问题导致死循环。
3. **仅在三类真硬卡点才提前暂停并汇报用户**：
   - 源项目既没有 `completion_fact_ids`，用户创建时也未指定 `headlineFactIds`（系统不乱猜主定理）；
   - 审稿中发现源 Fact Graph 本身存在无法靠写作修复的实质数学 `[GAP]`（需要回到研究项目补证，而非硬编论文）；
   - 达到自动审修轮次上限后，仍残留未清零的硬门槛问题（此时依然导出当前可编译的 `DRAFT-v1` PDF + 清晰问题清单供用户拍板）。

### 6.2 流水线 B：精修流水线（`polish` → `v2, v3... READY`）

以一篇冻结只读的 `READY` 稿为输入，由用户主动触发（或由用户一句话指定精修方向）。支持多轮迭代，建议每轮聚焦单一主题（如 **V2 结构重构**：合并碎引理、补长证明路线图、重写 Introduction；**V3 行文润色**：去 AI 腔、统一术语节奏、对齐个人样稿风格）：

```mermaid
sequenceDiagram
    actor User as 用户
    participant Editor as Paper Editor
    participant Reader as paper-reader (冷读者)
    participant Writers as paper-writer
    participant Aud as paper-auditor
    participant Ref as paper-referee (核心门禁)

    User->>Editor: 触发 polish (指定结构/行文主题或修改意见)
    Editor->>Reader: 冷读 current READY 稿 (无源项目工具)
    Reader-->>Editor: 输出结构地图 + 可读性诊断清单 (无 must-fix)
    Editor->>Editor: 制定 polish-plan.json (参考诊断与 V1 should-fix，允许自由重构证明)
    Editor->>Writers: 按节并行重构 (结构轮) 或全篇连贯润色 (行文轮)
    par 门禁验收 (最多 1 轮自动修复)
        Editor->>Ref: 独立冷启动盲审新稿 (核心准出门槛：论证自包含、无数学缺口)
        Editor->>Aud: 轻量保真检查 (仅核对 headlineFactIds 主定理未被改弱/漂移)
    end
    Editor->>Writers: 定向修复 Referee/Auditor 指出的 must-fix 并复编
    Editor->>Reader: 复读新稿，对比原诊断清单是否明显改善
    alt 硬门槛全清且可读性改善
        Editor->>User: 盖 READY 章，推进 currentVersion = vN，交付新版本
    else 未过门禁或未见改善
        Editor->>User: 保留为 DRAFT-vN，currentVersion 保持原 READY 稿不变
    end
```

1. **放弃非良定义的“证明等价性审计”**：精修涉及将多条碎引理重构为新框架或更换更清晰的证明路线时，新旧证明之间的逐行映射并不存在良定义；因此**不要求 `paper-auditor` 核对旧稿引理对应关系**，将证明重构的自由度彻底还给 `editor` 与 `writer`。
2. **`paper-referee` 担任精修核心准出门槛**：大改结构后的新稿合不合格，交由 `paper-referee` 独立冷启动盲审（只要新稿自身严谨自包含、`must-fix = 0` 即通过）；`paper-auditor` 仅做轻量防漂移检查，确保核心主定理（`headlineFactIds`）的陈述忠于源项目未被偷换。
3. **默认不自动消耗预算**：V1 交付后默认等待用户主动发起 `polish`（后续可提供可选开关“V1 READY 后自动跑一轮结构精修”，默认关闭）。

### 6.3 无法弥补的数学 `[GAP]` 处理策略（分阶段演进）

遇到无法靠写作修辞弥补的实质数学缺口时，核心底线是**绝不让 `paper-writer` 脑补硬编、也绝不反写源项目 `fact_graph`**：

- **Phase 1（极简熔断 + 对话恢复，零额外状态机）**：
  1. **硬熔断冻结**：一旦 `auditor` / `referee` 确认存在源图谱实质 `math-gap`（非漏读或常规跳过），流水线立即停止，导出当前可编译的 `DRAFT-vN` PDF 与审稿报告（`audit-round-N.md` / `referee-round-N.md`）。
  2. **对话式增量恢复**：用户回到 Research 源项目补完缺失引理后，直接在 `paper-editor` 对话框唤醒主编；主编利用实时只读的 `paper_source_graph` 查验新事实，仅派 `paper-writer` 对相关章节局部 `patch` 并重跑编译与门禁，或由用户决定缩小范围/改写为条件性陈述。
- **后续演进（自动化回流与图谱 `sync`）**：
  - 后续可升级为结构化联动：自动生成「研究补证任务单」（含关联 `factId`、缺口描述与建议补证提示词），并提供 `math_paper(sync)` 自动对比前驱闭包变更（新增/修改/被 `fact_revoke` 撤回的节点），自动定位受影响章节触发增量修补与重审。

---

## 7. 准出门槛与交付策略（单动作交付 + 自动盖章 `READY` / `DRAFT`）

结合“守住学术诚信、杜绝过度防御”的原则，不拆分繁琐的交付模式——**统一只有一个 `deliver` 动作**：只要最新 `manuscript/` 真实编译出非空 `main.pdf`，随时都能导出文件（PDF + arXiv 源码包 + 诚实的 `DELIVERY_MANIFEST.md`），由后端按最新源码哈希 `manuscriptDigest` 自动判定并盖章：

- **`READY`（正式可投稿）**：以下硬门槛全部清零。阶段 A 自动首稿流程的唯一目标永远是冲到 `READY` 才结束。
- **`DRAFT`（草稿，附未过项清单）**：当自动流程命中硬卡点/达轮次上限提前退出，或用户主动提前导出预览/拿去本地编辑时，依然允许拿到 PDF 与源码，但醒目标注 `DRAFT` 并列出所有未过项，绝不冒充定稿。

### 7.1 `READY` 正式准出门槛矩阵

所有检查均锚定当前最新源码树哈希 `manuscriptDigest`：

| 维度 | 硬门槛（全部满足才盖 `READY` 章） | 软警告（如实写入清单，不阻断 `READY`） |
| :--- | :--- | :--- |
| **TeX 编译**（机械） | 最新源码两遍编译 `exit=0` 产出非空 `main.pdf`；`undefinedRefs = 0`、`undefinedCites = 0`；全文扫描零残留 `[GAP:` / `TODO:` / `FIXME:` | `overfull hbox` 等轻微排版警告 |
| **源事实有效性**（机械） | 挂载的所有 `headlineFactIds` 在源项目 `fact_graph` 中均仍有效（未被 `fact_revoke` 撤回） | 源项目后续新增的无关事实 |
| **引文核验**（Citation） | 正文每个 `\cite{key}` 均在 `REFERENCE_LEDGER.json` 中；`hallucinated = 0` 且 `mismatch = 0`；无 `unverified`（纸质专著等无法联网核验条目可由作者显式标为 `user_accepted`） | 格式润色建议（如补全页码） |
| **源图谱审计**（Auditor） | **起草（V1）**：针对当前源码完成全图谱审计且未解决 `must-fix = 0`；**精修（V2+）**：仅核查 `headlineFactIds` 主定理陈述未漂移（`must-fix = 0`） | `should-fix` / `minor` 建议 |
| **成稿盲审**（Referee） | **V1 与精修版的核心数学准出门槛**：针对当前版本源码已完成盲审且未解决的 `must-fix = 0`（从 JSON 机械读取） | `should-fix` / `minor` 与文风建议（V1 可读性意见自动流转为精修清单） |

### 7.2 两个防“过度防御反人类”的实用机制

1. **作者显式豁免权（Human Override）**：除「真实编译通过」与「零假引文（`hallucinated = 0`）」外，若用户审阅后认定某条 `AUD-*` / `REF-*` 的 `must-fix` 属于误判或准备自行人工修改，可在与 Editor 对话中明确签批豁免（标记 `waived`）；系统将豁免原因诚实记入 `DELIVERY_MANIFEST.md` 后直接计入 `READY`。
2. **微调防全盘重审**：修改 `.tex` 后，**TeX 重编译必跑**（数秒完成，确保 PDF 与源码 100% 一致）；而 Auditor / Referee 若检测到上次通过后仅有小幅修改，系统仅标记 `stale（列出改动文件与行数）`——Editor 可只派局部复核，若属于纯拼写/排版微调，用户一句确认即可跳过全篇重审直接盖 `READY`（清单如实留痕）。

---

## 8. 分阶段实施与旧代码退场路线

### Phase 1：Paper Studio 核心闭环（并行新建，零破坏现有研究功能）

1. **角色与设置面板**：
   - [profile-service.mjs](../../packages/hana-math/profile-service.mjs) 与 [panel.html](../../packages/hana-math/ui/panel.html) 增加 6 个 Paper 角色模板及独立设置分组；
   - 新增 6 套内置角色提示词与角色卡（`paper-editor` / `paper-writer` / `paper-auditor` / `paper-referee` / `paper-citation` / `paper-reader`）。
2. **多文件 TeX 编译增强**：
   - 升级 [paper-compile-service.mjs](../../packages/hana-math/paper-compile-service.mjs) 支持多文件目录树与结构化编译日志提取。
3. **新建 `paper-studio/` 独立模块目录与公共只读查询层**：
   - `project-read-query.mjs`（公共跨项目只读查询层：统一封装 `Fact Graph`、`Global Memory`、`Glossary`、`Subgoals` 与项目元文档读取，Paper Studio 与未来研究 Main 跨项目查询共用）
   - `paper-store.mjs`（工作区持久化与路径沙箱）
   - `paper-source-reader.mjs`（基于 `project-read-query.mjs` 实现跨项目闭包计算、骨架生成、`NOTATION.md` / `NARRATIVE.md` / `REFERENCE_LEDGER` 播种与子项目溯源展开）
   - `paper-editor-session.mjs`（主页可见 Editor 会话创建与工具选择，原生兼容 Hana `1.6.31` 与 `1.6.40+`）
   - `paper-dispatch.mjs`（托管派发 `writer / auditor / referee / citation / reader`，复用 [research-sessions.mjs](../../packages/hana-math/research-sessions.mjs)）
   - `paper-service.mjs` 与 `paper-tools.mjs`（注册 `math_paper` 及内部角色工具）
4. **测试与冒烟**：补齐单元/集成测试与 Hana `1.6.40-beta` 宿主冒烟测试。

### Phase 2：真实项目实测与调优

- 挂载已完成的三维项目，真实跑通「对齐大纲 → 并行写章 → 源图谱审计 → 引文核验 → 成稿盲审 → 编译 PDF → 打包 arXiv 源码」完整闭环；
- 根据成稿质量调优 6 套角色提示词、分章颗粒度与审稿/精修严格度。

### Phase 3：看板 Paper 视图 + 彻底删除旧版 6,363 行遗留代码

1. 在研究看板（`ui/dashboard/`）增加 **论文（Papers）** 顶栏视图：展示论文列表、源项目映射、章节与审稿/引文状态、PDF 预览与下载；
2. **彻底移除旧版论文管线**：
   - 删除旧版 13 个 `paper-*.mjs`（仅保留升级后的 [paper-compile-service.mjs](../../packages/hana-math/paper-compile-service.mjs) 与 [paper-compile-plan.mjs](../../packages/hana-math/paper-compile-plan.mjs)）；
   - 移除 `math_project` 中所有旧 `paper_*` 动作及 [project-report-service.mjs](../../packages/hana-math/project-report-service.mjs) 中全部旧论文状态机分支（只保留轻量 `human-summary` 进度报告）；
   - 同步清理旧测试与文档，预计**净削减 5,000+ 行**复杂度。

---

## 9. 已确认技术决策

以下核心工程偏好已全部确认，作为 Phase 1 实施基准：

- [x] **派工机制**：已确认采用 App 后端托管 `paper_dispatch`（6 角色固定工具集权限隔离 + 各自独立模型/思考档位 + 多章节并行写稿）。
- [x] **稿件目录与交付形态**：已确认采用多文件 `main.tex` + `sections/*.tex` + `macros.tex` + `refs.bib`，交付时提供 `main.pdf` + `arxiv-source.zip`（不生成单文件 `main-flat.tex`）。
- [x] **个人风格锚点**：Phase 1 先用可编辑的 `STYLE_GUIDE.md` + `BRIEF.md` 跑通，个人历史 `.tex` 风格提炼暂不纳入首期范围（后续按需在精修轮扩展）。
- [x] **BibTeX vs 手写 `thebibliography`**：已确认维护 `refs.bib`（编译链跑 `pdflatex → bibtex → pdflatex × 2`，交付 `arxiv-source.zip` 时打包带上生成的 `.bbl`）。
- [x] **源项目结项叙事交接**：已确认在源项目 `complete` 时由原项目 Main 写一份简短的 `RESEARCH_NARRATIVE.md` 交接文档（供后续 Paper Editor 读取）。
