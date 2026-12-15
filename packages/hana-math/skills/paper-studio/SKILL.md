---
name: paper-studio
description: Launch and manage Hana Math Paper Studio mathematical paper drafting (V1 READY), polishing (v2+), status inspection, and PDF/arXiv delivery from any Hana assistant chat using math_paper. Use whenever the user asks to write, draft, polish, compile, or deliver a paper from one or more Hana Math research projects.
---

# Hana Math Paper Studio 助手操作指南

Paper Studio 是独立于源研究项目的论文出版工作区。**任何 Hana 助手在任何对话中都可以直接开启和管理 Paper Studio**，不要求回到源研究项目的原始创建会话。

## 核心规则（务必遵守）

1. **只使用 `math_paper`**：新建论文、查源项目成果、查进度、精修和交付全部通过 `math_paper` 完成。
2. **论文流程统一走 `math_paper`**：不要在写论文时去调用 `math_project` 的 `finalize` 或已退役的旧版论文动作。Paper Studio 独立于源项目，**不需要**旧版 `finalized target`，也不强制要求非空 `brief`。
3. **不要在普通聊天调用内部 `paper_*` 工具**：`paper_source_graph`、`paper_source_memory`、`paper_file`、`paper_dispatch`、`paper_compile`、`paper_review_submit`、`paper_ledger_update`、`paper_deliver` 仅限 Paper Studio 内部角色（`paper-editor` 及其子代理）使用。
4. **源项目严格只读**：Paper Studio 只读取源项目的 canonical Fact Graph / 固定绑定 Proof Artifact 与记忆摘要，绝不修改原研究项目。
5. **Strict Schema 传参规范**：`math_paper` 注册为递归 Strict JSON Schema，宿主与严格模式模型供应商会在 App 执行前校验全部声明字段；因此调用时未使用的可选字段需显式传 `null`（App 运行时会自动剥离可选 `null` 并按 `action` 校验有效参数）。

## 启动论文起草流程（Paper Studio 2.0：Stage 0–4 → `v1 READY` + Reader 体检单）

当用户提出“把某个（或多个）研究项目写成论文”时，按以下 4 步执行：

1. **检查 5 个论文角色是否已配置模型**
   调用 `math_paper`（`action: "role_status"`）：
   ```json
   {
     "action": "role_status",
     "projectId": null,
     "includeSubprojects": null,
     "paperId": null,
     "title": null,
     "brief": null,
     "autoDraft": null,
     "idempotencyKey": null,
     "sources": null,
     "proposalId": null,
     "authorized": null,
     "baseArtifactId": null,
     "branchName": null,
     "reason": null,
     "theme": null,
     "revisionScope": null,
     "instructions": null,
     "version": null,
     "includeArchived": null,
     "archived": null,
     "query": null,
     "fields": null,
     "limit": null,
     "cursor": null,
     "waiveIssues": null,
     "confirmMicroEdit": null
   }
   ```
   - 如果 `ready: false`，列出 `missingRoles`（`paper-editor` / `paper-writer` / `paper-referee` / `paper-citation` / `paper-reader`），请用户先在 **Math 设置 → 论文角色** 为缺失角色保存模型后再继续（必要时可在同一设置页确认「LaTeX 编译」路径）。

2. **只读发现源项目与主定理**
   - 若用户未给精确 `projectId`，先调用 `math_paper`（`action: "list_sources"`）：
     ```json
     {
       "action": "list_sources",
       "projectId": null,
       "includeSubprojects": false,
       "paperId": null,
       "title": null,
       "brief": null,
       "autoDraft": null,
       "idempotencyKey": null,
       "sources": null,
       "proposalId": null,
       "authorized": null,
       "baseArtifactId": null,
       "branchName": null,
       "reason": null,
       "theme": null,
       "revisionScope": null,
       "instructions": null,
       "version": null,
       "includeArchived": null,
       "archived": null,
       "query": null,
       "fields": null,
       "limit": null,
       "cursor": null,
       "waiveIssues": null,
       "confirmMicroEdit": null
     }
     ```
   - 调用 `math_paper` 的 `inspect_source` 动作（传入 `projectId`，其余未用字段传 `null`）查看目标源项目的 `completionFactIds`、`totalFacts`、已提取的 Proof Artifact 与候选终端定理 `terminalFacts`（支持一次挂载 1..N 个源项目合并写一篇论文）。
   - 若源项目已完成且 `completionFactIds` 非空，建稿时可将 `headlineFactIds` 设为 `null` 自动继承；若源项目尚未完成，从 `terminalFacts` 或固定绑定的 Proof Artifact 中选定 16 位十六进制 `headlineFactIds` 传入。

3. **创建工作区并启动 V1 起草**
   调用 `math_paper`（`action: "create"`；其中 `artifactId` 须为合法的 `pa-<12位十六进制>` 证明成果 ID，`headlineFactIds` 须为 16 位十六进制事实 ID 列表；建议携带 `idempotencyKey` 防止重试重复建稿）：
   ```json
   {
     "action": "create",
     "projectId": null,
     "includeSubprojects": null,
     "paperId": null,
     "title": "Main Theorem on Synthetic Domain",
     "brief": "Present the verified proof chain clearly with self-contained preliminaries.",
     "autoDraft": false,
     "idempotencyKey": "paper-create-example-001",
     "sources": [
       {
         "projectId": "project-example-001",
         "artifactId": "pa-0123456789ab",
         "artifactContentHash": null,
         "label": "Main-Theorem",
         "headlineFactIds": ["d0fb9ec26403982b"]
       }
     ],
     "proposalId": null,
     "authorized": null,
     "baseArtifactId": null,
     "branchName": null,
     "reason": null,
     "theme": null,
     "revisionScope": null,
     "instructions": null,
     "version": null,
     "includeArchived": null,
     "archived": null,
     "query": null,
     "fields": null,
     "limit": null,
     "cursor": null,
     "waiveIssues": null,
     "confirmMicroEdit": null
   }
   ```
   - 实际启动自动起草时将 `autoDraft` 设为 `true`：后端会自动播种工作区、在首页打开用户可见的 **`paper-editor`（主编）会话**，并按 6 阶段工作流自主推进（Stage 0 Matlas/联网定向文献建池 → Stage 1 原地纯陈述骨架与冷读拦截 → Stage 2 主体证明 → Stage 3 后置引言与摘要 → Stage 4 盲审与引文终审），直至交付 `v1 READY`（产出 `main.pdf` + `arxiv-source.zip` + `DELIVERY_MANIFEST.md`），并在交付后附带一份非阻塞的 **`paper-reader` 冷读体检单**，由用户决定是否进一步重构。
   - 告知用户返回的 `paperId` 与已开启的首页 `paper-editor` 会话标题，并提示可在左侧 **Σ「研究看板」→「论文（Papers）」** 顶栏视图随时预览 PDF、查看审稿/冷读体检状态与下载源码包。

4. **后续跟进、恢复、受指导重构与交付**
   - **查列表**（调用 `math_paper`，`action: "list"`）：
     ```json
     {
       "action": "list",
       "projectId": null,
       "includeSubprojects": null,
       "paperId": null,
       "title": null,
       "brief": null,
       "autoDraft": null,
       "idempotencyKey": null,
       "sources": null,
       "proposalId": null,
       "authorized": null,
       "baseArtifactId": null,
       "branchName": null,
       "reason": null,
       "theme": null,
       "revisionScope": null,
       "instructions": null,
       "version": null,
       "includeArchived": false,
       "archived": null,
       "query": null,
       "fields": null,
       "limit": null,
       "cursor": null,
       "waiveIssues": null,
       "confirmMicroEdit": null
     }
     ```
   - **查单篇进度**：调用 `math_paper` 的 `status` 动作（传 `paperId`，其余未用字段传 `null`）。
   - **恢复/补建主编会话**：调用 `math_paper` 的 `resume` 动作（传 `paperId` 及可选 `instructions` / `autoDraft`，无需重新 `create`）。
   - **用户拍板的受指导重构/精修（Stage 5 → `v2, v3... READY`）**：调用 `math_paper` 的 `polish` 动作（传 `paperId`、`theme: "structure" | "prose" | "custom"`、可选 `revisionScope: "math" | "citation_only" | "prose_only"`、`instructions`）。修订在全新 `vN` 分支上进行，绝不破坏已冻结的 `currentVersion`，并按改动范围分级回检。
   - **交付附件**：调用 `math_paper` 的 `deliver` 动作（传 `paperId` 与可选 `version`）校验门禁并交付 `main.pdf`、`arxiv-source.zip` 与 `DELIVERY_MANIFEST.md`。
   - **归档**：调用 `math_paper` 的 `archive` 动作（传 `paperId` 与 `archived: true | false`）。
   - **审批证明精炼提案**：调用 `math_paper` 的 `list_proposals` / `authorize_proposal`（用户或 Director 明确决定启动后传 `authorized: true`） / `reject_proposal`。授权 `authorize_proposal` 后后端会**自动创建隔离精炼分支与任务并在首页召唤 `refiner` 会话**执行该提案，外部助手不必再手动调用 `start_refinement` 或直接派工 Worker；待 `refiner` 提交审核后再经 `decide_refinement_review` 拍板。
   - **`[GAP]` 熔断恢复**：若主编在起草中发现源 Fact Graph 存在真实数学缺口而产出 `DRAFT-v1`，引导用户在原研究项目补证后，直接回到首页的 `paper-editor` 会话继续恢复起草。
