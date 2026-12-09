---
name: paper-studio
description: Launch and manage Hana Math Paper Studio mathematical paper drafting (V1 READY), polishing (v2+), status inspection, and PDF/arXiv delivery from any Hana assistant chat using math_paper. Use whenever the user asks to write, draft, polish, compile, or deliver a paper from one or more Hana Math research projects.
---

# Hana Math Paper Studio 助手操作指南

Paper Studio 是独立于源研究项目的论文出版工作区。**任何 Hana 助手在任何对话中都可以直接开启和管理 Paper Studio**，不要求回到源研究项目的原始创建会话。

## 核心规则（务必遵守）

1. **只使用 `math_paper`**：新建论文、查源项目成果、查进度、精修和交付全部通过 `math_paper` 完成。
2. **不要调用旧版 `math_project` 论文/状态入口**：不要为了查项目或写论文去调用 `math_project` 的 `status`、`result`、`finalize`、`paper`、`paper_plan`、`paper_section` 等动作——它们绑定了源研究项目的创建会话，在普通聊天里会返回 `PROJECT_OWNER_DENIED`。Paper Studio **不需要**旧版 `finalized target`，也不强制要求非空 `brief`。
3. **不要在普通聊天调用内部 `paper_*` 工具**：`paper_source_graph`、`paper_source_memory`、`paper_file`、`paper_dispatch`、`paper_compile`、`paper_review_submit`、`paper_ledger_update`、`paper_deliver` 仅限 Paper Studio 内部角色（`paper-editor` 及其子代理）使用。
4. **源项目严格只读**：Paper Studio 只读取源项目的 canonical Fact Graph 与记忆摘要，绝不修改原研究项目。

## 启动论文起草流程（Pipeline A → `v1 READY`）

当用户提出“把某个（或多个）研究项目写成论文”时，按以下 4 步执行：

1. **检查 6 个论文角色是否已配置模型**
   调用 `math_paper({ action: "role_status" })`。
   - 如果 `ready: false`，列出 `missingRoles`，请用户先在 **Math 设置 → 论文角色** 为缺失角色保存模型后再继续（必要时可在同一设置页确认「LaTeX 编译」路径）。
2. **只读发现源项目与主定理**
   - 若用户未给精确 `projectId`，先调用 `math_paper({ action: "list_sources" })` 列出所有可挂载的研究项目（含 `goalState`、`completed`、`completionFactIds` 与 `problemPreview`）。
   - 调用 `math_paper({ action: "inspect_source", projectId })` 查看目标源项目的 `completionFactIds`、`totalFacts` 与候选终端定理 `terminalFacts`（支持一次挂载 1..N 个源项目合并写一篇论文）。
   - 若源项目已完成且 `completionFactIds` 非空，建稿时可省略 `headlineFactIds` 自动继承；若源项目尚未 `complete`（`completionFactIds` 为空），从 `terminalFacts` 中与用户确认或选定 `headlineFactIds` 传入。
3. **创建工作区并启动 V1 起草**
   调用：
   ```json
   {
     "action": "create",
     "sources": [{ "projectId": "project-...", "label": "可选短标签", "headlineFactIds": ["可选，已完成项目可省略"] }],
     "title": "可选标题（省略自动生成）",
     "brief": "可选写作说明（省略也可直接起草）"
   }
   ```
   - `autoDraft` 默认为 `true`：后端会自动播种工作区、在首页打开用户可见的 **`paper-editor`（主编）会话**，并自主推进分章写作、多文件 `pdflatex + bibtex` 编译、事实审计/引文核验/独立数学盲审，直至交付 `v1 READY`（产出 `main.pdf` + `arxiv-source.zip` + `DELIVERY_MANIFEST.md`）。
   - 告知用户返回的 `paperId` 与已开启的首页 `paper-editor` 会话标题，并提示可在左侧 **Σ「研究看板」→「论文（Papers）」** 顶栏视图随时预览 PDF、查看审稿状态与下载源码包。
4. **后续跟进、恢复、精修与交付**
   - **查进度**：`math_paper({ action: "list" })` 或 `math_paper({ action: "status", paperId })`。
   - **恢复/补建主编会话**：若已有工作区但主编会话尚未启动（例如此前因角色配置失败留下空会话工作区），或需要向已有主编会话发送续写指令，调用 `math_paper({ action: "resume", paperId, instructions? })`（无需重新 `create`）。
   - **可读性/结构精修（Pipeline B → `v2, v3... READY`）**：已有冻结的 `READY` 版本后，调用 `math_paper({ action: "polish", paperId, theme: "structure" | "prose" | "custom", instructions: "用户的具体改稿方向" })`。精修在全新 `vN` 分支上进行，绝不破坏已冻结的 `currentVersion`。
   - **交付附件**：`math_paper({ action: "deliver", paperId, version? })` 校验门禁并交付 `main.pdf`、`arxiv-source.zip` 与 `DELIVERY_MANIFEST.md`。
   - **归档**：`math_paper({ action: "archive", paperId, archived: true | false })`。
   - **`[GAP]` 熔断恢复**：若主编在起草中发现源 Fact Graph 存在真实数学缺口而产出 `DRAFT-v1`，引导用户在原研究项目补证后，直接回到首页的 `paper-editor` 会话继续恢复起草。
