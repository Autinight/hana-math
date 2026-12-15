---
name: proof-artifacts
description: Understand, extract, switch, fork, and build papers from first-class immutable Hana Math Proof Artifacts (Cl_V(R_V)) using manage_proof_artifact, create_paper_from_artifact, and fork_project_from_proof. Use whenever the user asks about Proof Artifacts, Canonical Proof pointers, independent results, proof closure extraction, ZIP export, or starting a paper or new project from a pinned Proof Artifact.
---

# Hana Math Proof Artifacts 证明成果操作指南

Proof Artifact（证明成果）是 Hana Math 中独立于研究历史的第一等不可变数学对象，封装某次证明版本 $V$ 的精确传递依赖闭包 $\operatorname{Cl}_V(R_V)$、完整事实文本、定义、外部引文、不可变内容哈希（`contentHash`）与创建时验证快照。

## 核心概念与四元分离

1. **`targetStatement`**：成果实际证明的精确结论。提取只有一个根 Fact 的 `goal_proof` 时传 `null`，系统直接读取该 Fact 的 `statement`，不要手抄或改写。多根证明和 `independent_result` 仍须填写陈述。
2. **`rootFactIds`**：证明成果的终端根事实集合 $R_V$。
3. **`concludingFactId`**：多根 `goal_proof` 场景下，直接给出原 Goal 主定理陈述的结题事实 ID。
4. **`closureFactIds`**：由确定性闭包提取引擎计算的完整传递前置依赖闭包 $\operatorname{Cl}_V(R_V)$。

## 三项独立属性（v2.2 规范）

每份 Proof Artifact 的三项属性相互解耦：

- **数学可靠性（Verified）**：由不可变 `validationSnapshot` 与实时动态计算的 `currentValidity` 共同表达。所有依赖事实必须已通过 Verifier 验证；若源项目某前置事实后续被撤销，`currentValidity.status` 会实时变为 `invalid`（原快照与 `contentHash` 永久保留不篡改）。
- **规范维护指针（`isCanonical`）**：研究者当前选定的主要维护版本（可指向 `goal_proof` 或暂停/运行中项目提取的 `independent_result`）。用户或 Director 确认要切换的证明版本后，由外部助手调用 `manage_proof_artifact`（`action: "restore"`, `confirm: true`）执行。
- **原目标覆盖（`coversOriginalGoal`）**：是否完整覆盖项目最初提出的 Goal（`independent_result` 恒为 `false`，且绝不修改原 Goal 状态）。

## 看板只读观测与 Agent 专属工具（`manage_proof_artifact`）

- 左侧 **Σ「研究看板」→「Proof Artifacts」** 面板严格保持**纯只读观测**：仅提供成果列表浏览、闭包高亮 /「仅看闭包」隔离布局与离线 `.zip` 证明包导出，不放置写表单或修改按钮。
- 导出包内含 `MANIFEST.json`、`PROVENANCE.json`、完整 Markdown/TeX 证明文件与全部 SHA-256 摘要，脱离源研究项目仍可独立核验。
- 提取新证明闭包（`extract`）、查看列表/详情（`list` / `get`）以及切换 Canonical / 谱系版本（`restore`，由用户或 Director 确认后传 `confirm: true`）统一在对话中通过 `manage_proof_artifact` 完成：

```json
{
  "action": "extract",
  "projectId": "project-example-001",
  "artifactId": null,
  "rootFactIds": ["d0fb9ec26403982b"],
  "artifactKind": "independent_result",
  "targetStatement": "Main Theorem on Synthetic Domain.",
  "title": "Extracted Independent Theorem",
  "concludingFactId": null,
  "artifactFamilyId": null,
  "setCanonical": false,
  "target": null,
  "confirm": null,
  "detail": "summary"
}
```

## 从 Proof Artifact 一键创建 Paper Studio 论文工作区

当用户希望把某份已验证的 Proof Artifact（默认取项目 Canonical Artifact，或指定唯一短 ID / 完整 `pa-*` ID）写成论文时，优先使用窄参数高层工具 `create_paper_from_artifact`：

```json
{
  "projectId": "project-example-001",
  "artifactId": "pa-0123456789ab",
  "title": "Main Theorem on Synthetic Domain",
  "brief": "Present the pinned proof closure cleanly with self-contained preliminaries.",
  "autoDraft": false,
  "idempotencyKey": "workflow-paper-example-001",
  "detail": "summary"
}
```

### 参数与行为说明

- **短 ID 支持**：`projectId` 与 `artifactId` 均支持完整 ID 或长度 $\ge 4$ 的唯一前缀（如 `pa-0123` 或 `0123`）；存在歧义时返回 `ID_AMBIGUOUS` 与候选列表，绝不模糊猜测；写入磁盘前强制展开为规范完整 ID。
- **默认规范成果**：若 `artifactId` 传 `null`，自动选用项目当前有效的 Canonical Proof Artifact；若项目尚未设置 Canonical Artifact，返回 `REFINEMENT_NO_CANONICAL_ARTIFACT`（`user_decision_required`）并列出全部有效候选 `candidates` 交由用户指定。
- **前置校验与幂等保护**：建稿前自动校验 `currentValidity.status === "valid"` 与论文角色配置（`autoDraft: true` 时若角色未配置直接返回 `PAPER_ROLES_NOT_READY`，不残留空工作区）；携带 `idempotencyKey` 时支持崩溃级重试零重复建稿。
- **紧凑摘要与完整展开**：`detail: "summary"`（默认）返回精简业务回执（`paperId`、`artifactId`、`closureSize`、`nextStep`）；需要完整诊断字段时传 `detail: "full"`。
- **多源合并论文与精修**：若需同时挂载多个源项目或多个 Artifact 合并撰写一篇论文，请使用 `math_paper`（见 `paper-studio` Skill）。

## 从已验 Proof Artifact 换代或派生新研究项目（`fork_project_from_proof`）

研究看板只做清爽观测，**换代继续攻关（`supersede_goal`）**与**基于成果开新课题（`derive_new_goal`）**统一在对话中通过窄面工具 `fork_project_from_proof` 编排完成，挂载完整内部 DAG 只读基座并清空历史噪声：

```json
{
  "sourceProjectId": "project-example-001",
  "mode": "derive_new_goal",
  "sourceArtifactId": "pa-0123456789ab",
  "sourceBranchId": null,
  "seedRootFactIds": null,
  "title": "Follow-up Study on Synthetic Domain",
  "newProblem": "Extend Main Theorem on Synthetic Domain to non-compact boundaries.",
  "confirmSupersede": null,
  "startGoal": false,
  "idempotencyKey": "workflow-fork-example-001",
  "detail": "summary"
}
```

### 关键约束

- **`supersede_goal`（同 Goal 换代）**：会冻结旧代际为 `superseded`（只读归档）并原子切换现役工作区；**由用户或 Director 明确决定换代后传 `confirmSupersede: true`**，且源项目须处于非运行态（原 Goal 非 `active`、无未结算任务）。
- **`derive_new_goal`（异 Goal 派生）**：`newProblem` 必填；源项目状态零修改（也允许直接从 `superseded` 项目的有效 Artifact 派生新课题）。
- **分支快照统一收口**：若从精炼分支派生，传 `sourceBranchId` 与显式已验 `seedRootFactIds`（此时 `sourceArtifactId` 传 `null`），系统会先落盘不可变快照 Artifact（不触碰 `Canonical Pointer`）再挂载完整 DAG 基座。
- **动态有效性门禁**：始终实时校验 `currentValidity.status === "valid"`；若源 Artifact 已失效或源图不可达，拒绝派生并返回结构化恢复引导。
