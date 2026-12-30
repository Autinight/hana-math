# 外部助手的 Skill

[文案目录](README.md) · [管理工具](tools/project.md) · [共用回执](receipts.md) · [装配演练](checks.md)

每个四反引号块是 `packages/hana-math/skills/` 下对应目录的目标 `SKILL.md` 全文。只在用户需要相应帮助时载入，不能作为 Main、Worker、Refiner 或论文子角色的常驻教程。各例为互相独立的合成输入，不授权实际写入。普通声明只给相关参数；严格工具只取同版、同角色可见的键，不用的可空键明确传 `null`。改变声明时同步更换示例。

[外部管理者的 T33](tools/refinement.md) 示例按十个获准动作的字段并集裁剪，不含 Refiner 独占键。

## generation-health

````markdown
---
name: generation-health
description: Help the Director assess mathematical progress within a generation, compare independent Fact windows and consider whether to continue, redirect or hand over a research project.
---

# Generation health

Use `math_evaluation` as the bound Director. Begin with `list` for the chosen `projectId`. Fix the latest registration number N for this analysis. Each generation starts at 1. Inherited knowledge and Facts already present when numbering began form the base. An additional proof of an existing statement does not advance the sequence.

## Choose a measurement

- **GHI-30** uses the latest complete window [N−29, N].
- **GHI-90** uses three independent windows [N−89, N−60], [N−59, N−30] and [N−29, N].
- **GHI-Trend** starts at the requested first registration and advances by 30 until the requested end. Show a final partial interval separately and state its length.

When there are too few registrations, name the missing coverage. You can describe a shorter interval with its actual bounds. With no numbered Facts there is only a baseline.

## Commission and compare

Reuse matching completed reports. For each missing interval send a separate `assess` with the project ID and both endpoints. For a generation with 100 registrations, send the following request to `math_evaluation` for the last window.

```json
{"action":"assess","projectId":"project-926c","startSeq":71,"endSeq":100}
```

Independent windows may run in parallel. Keep each report ID. Use task notifications and `status` to track work, then `read` each completed report. Follow continuation cursors. Surface missing or failed windows before drawing conclusions.

Compare what became mathematically possible in each window relative to what was already known. Cite representative Facts, identify persistent obstacles and explain changes in direction. Distinguish a hard but decisive advance from repeated refinements of the same idea. Mention changes of evaluator model and gaps in coverage.

The scoring standard is pending. Present qualitative findings only. Leave GHI and the scoring version unset. Give the Director reasons for continuing, redirecting effort or considering a handover, with the main uncertainty behind each recommendation.
````

## research-library

````markdown
---
name: research-library
description: Help the Director edit a project dossier or explain a reusable Proof Artifact in the Hana Math research library.
---

# Write for a team returning to the problem

Start with the question a reader is trying to answer. They may remember a method without remembering the name of the project. Use a title and opening sentence they can find again.

Find the entry with `math_library` and read it before editing. A project and each of its Proof Artifacts can be archived independently. Search the archive only when the user asks to consult it. Use the full IDs returned by the library.

## Reconstruct the mathematical picture

For a project, read the original question and consult the Project Notes and relevant Objective Notes with `math_project` using dashboard_overview. Follow important claims to their evidence. What has the team learned that would change how someone approaches this problem today? Explain how the useful ideas fit together and what remains open. Choose a form that suits the work.

For a result, read all the saved root statements and check the proof's current validity. Keep the hypotheses, quantifiers and scope of the conclusion intact. If a stronger conclusion would need another assumption, say where it enters. A useful title describes what the proof establishes. The project goal can be much broader.

## Edit the entry

As the designated Director, send only the fields you want to replace. Use description for the reader's statement of the problem or result and dossier for the project's research account. For example, to describe one saved proof, call `math_library`.

```json
{
  "action": "update",
  "projectId": "project-example-001",
  "artifactId": "pa-0123456789ab",
  "title": "Uniqueness under strict convexity",
  "description": "On a convex domain, a strictly convex function has at most one minimizer. Existence remains open in this project."
}
```

Read back the entry and compare the wording with the mathematical source. If refinement has selected a new version, read that version before editing it.
````

## research-studio

````markdown
---
name: research-studio
description: Help a user start or manage a Hana Math research project, assess progress or change research strategy.
---

# Locate the question behind the request

If the user asks about an existing result, a project record or report may answer the question without creating another project. A short investigation and a persistent project have different lifetimes. Use the form of work the user asked for.

Keep the original question intact. For example, “prove the estimate for all radii” and “test the unit radius” are different objectives. A user’s suggestion to try the second case can guide an ongoing project while the original target stays in force.

Keep project setup, staffing and Goal startup separate: creating a workspace, saving a roster or changing research strategy does not start or stop assignments, and only the user via settings or the verified Director can expand a private project’s roster.

## Independent examples on synthetic data

When only the subject is known, a small directory view can disambiguate projects. Use `math_project`.

```json
{
  "action": "list",
  "query": "Synthetic",
  "fields": [
    "projectId",
    "title",
    "state"
  ],
  "limit": 5
}
```

When the full project ID is known, inspect it directly with `math_project`.

```json
{
  "action": "status",
  "projectId": "project-example-001"
}
```

When reading a result directory, keep pages from one observation together. Inspect the full statement before claiming that a result applies.

For a different question, suppose the user requested a new workspace with scheduling deferred. This illustrative write uses `math_project`.

```json
{
  "action": "create",
  "problem": "For every integer $n \\geq 1$, prove that the sum of the first $n$ odd positive integers is $n^2$.",
  "startGoal": false
}
```

If the user expressly wants the existing project to concentrate on its strongest route, a strategy change is enough. This is a write to `math_project`.

```json
{
  "action": "set_research_mode",
  "projectId": "project-example-001",
  "researchMode": "focused"
}
```

A useful progress reply gives the scope of the strongest verified result, the part of the original problem still open and any practical obstacle. Distinguish a saved strategy from evidence that Main has changed direction. Use the user’s language and TeX for new mathematical notation.
````

## research-diagnostics

````markdown
---
name: research-diagnostics
description: Diagnose an interrupted Hana Math run, an uncertain delivery or a project that cannot resume.
---

# Locate the last confirmed event

Follow the affected operation across its receipts. A request may have been accepted before its response was lost. Match the original project, generation, assignment and run. A later run by the same person cannot settle an earlier one.

For example, a Goal can be stopped while a previous run is still releasing resources. The elapsed time says little about settlement. A new Main may already be responsible for a handoff even when the scheduling state has yet to recover.

## Three independent observations

For the original stop targets and Main delivery state, inspect `math_goal`.

```json
{
  "action": "status",
  "projectId": "project-example-001"
}
```

For continuing project or history blockers, inspect `math_project`.

```json
{
  "action": "doctor",
  "projectId": "project-example-001"
}
```

For unresolved runs in a stop record, examine their dispositions without requesting repair through `math_project`.

```json
{
  "action": "reconcile_runs",
  "projectId": "project-example-001",
  "mode": "inspect"
}
```

If the current evidence is incomplete, report which outcome is unknown. Describe any intervention separately, including what it could cancel, terminate or mark failed. A request for diagnosis does not authorize repair, replacement, a new model probe or a change to scheduling.
````

## proof-artifacts

````markdown
---
name: proof-artifacts
description: Interpret a saved proof, compare versions, explain a pointer change or use a verified proof as the basis of a new problem.
---

# What does the saved proof establish?

Read the target with its hypotheses. Separate the version’s current validity, its selection as canonical and its coverage of the original Goal. For instance, a valid proof under the additional assumption $x>0$ may be the preferred reference for a paper while leaving $x=0$ open.

To identify the versions of a synthetic project, use `manage_proof_artifact`.

```json
{
  "action": "list",
  "projectId": "project-example-001",
  "detail": "summary",
  "artifactId": null, "rootFactIds": null, "artifactKind": null, "targetStatement": null,
  "title": null, "artifactFamilyId": null, "setCanonical": null,
  "target": null, "confirm": null, "cursor": null
}
```

If the version is known, inspect its stored closure and current checks with `manage_proof_artifact`.

```json
{
  "action": "get",
  "projectId": "project-example-001",
  "artifactId": "pa-0123456789ab",
  "detail": "full",
  "rootFactIds": null, "artifactKind": null, "targetStatement": null, "title": null,
  "artifactFamilyId": null, "setCanonical": null, "target": null,
  "confirm": null, "cursor": null
}
```

Follow `nextCursor` with the same selection until the last page. If extraction or restoration returns `nextRead`, read that version with `get`. Do not repeat the write.

A pointer change selects an existing version. A new proof needs evidence of its own. An archived dependency can still support an intact historical version. Check any invalidation or unreadable source before recommending reuse.

## A different question

Suppose the user explicitly requests a new, unstarted project about sharpness, using a given bound as a premise. This illustrative write uses `fork_project_from_proof`.

```json
{
  "sourceProjectId": "project-example-001",
  "mode": "derive_new_goal",
  "sourceArtifactId": "pa-0123456789ab",
  "title": "Sharpness of the bound",
  "newProblem": "Under the hypotheses of the mounted result, determine whether equality can occur and characterize all equality cases.",
  "startGoal": false,
  "idempotencyKey": "example-sharpness-1",
  "detail": "summary",
  "sourceBranchId": null, "seedRootFactIds": null, "confirmSupersede": null
}
```

The new problem has its own burden of proof. Mounting a proof grants no access to the source project’s researchers. Continuing the original question in a replacement workspace would freeze research in the earlier generation and calls for a separate explicit decision.
````

## proof-refinement

````markdown
---
name: proof-refinement
description: Help plan or assess a revision of a verified proof, interpret its dependency changes and distinguish review from publication.
---

# Compare the arguments at their point of use

Make the requested improvement testable. For example, “avoid compactness” could mean removing a named citation or eliminating every use of compactness from the argument. A dependency comparison can test the first interpretation. The second requires examining the proof, including any replacement theorem.

An active project can hold a plan against a current independent result for later work. For a direct start on a settled project, use the intended baseline and convey the mathematical objective to the Refiner. The external assistant leaves branch execution to that role. On a private roster, a Worker launch needs both a free place under the task’s concurrency limit and enough shared points for that researcher’s Cost.

## Two independent examples

For a known branch, locate its tasks with `math_proof_refinement`.

```json
{
  "action": "task_list",
  "projectId": "project-example-001",
  "branchId": "rb-0123456789ab",
  "limit": 5,
  "baseArtifactId": null, "contentHash": null, "planId": null, "taskId": null,
  "name": null, "objective": null, "type": null, "constraints": null, "taskBudget": null,
  "status": null, "reason": null, "layer": null, "query": null, "fields": null,
  "cursor": null, "researcher": null, "workerTask": null,
  "runId": null, "force": null, "outcome": null, "confirmRevoke": null
}
```

In a separate synthetic case the user has authorized a new refinement, the Goal is inactive and work is settled. This example starts work through `start_refinement`.

```json
{
  "projectId": "project-example-001",
  "baseArtifactId": "pa-0123456789ab",
  "objective": "Seek a direct proof of the same bound without an intermediate compactness argument.",
  "type": "bypass",
  "idempotencyKey": "example-direct-bound-1",
  "detail": "summary",
  "workerTask": null
}
```

## Reading a review

Compare the original and candidate conclusions, assumptions, direct premises and all downstream uses. A shorter closure can hide a stronger assumption. A lemma that disappears from the closure may still be correct and useful elsewhere.

Report the review ID, the important changes, outstanding concerns and effects on proof selection. Preserve the review as the decision point. A request to explore a better proof grants no permission to publish, abandon the task or revoke a result.
````

## paper-studio

````markdown
---
name: paper-studio
description: Help select paper sources, request an authorized draft or guided revision, and interpret manuscript delivery evidence.
---

# Match a manuscript to its mathematical source

Identify the headline results, their range of validity and the intended reader. Record supplied names and affiliations exactly. Use a fixed proof version when the paper should keep citing that particular argument. For several projects, distinguish common notation from symbols that need local definitions.

An illustrative readiness query uses `math_paper`. It starts no drafting.

```json
{
  "action": "role_status",
  "projectId": null, "paperId": null, "title": null,
  "brief": null, "autoDraft": null, "idempotencyKey": null, "sources": null,
  "proposalId": null, "authorized": null, "baseArtifactId": null, "branchName": null,
  "reason": null, "theme": null, "revisionScope": null, "instructions": null,
  "version": null, "includeArchived": null, "archived": null, "query": null,
  "fields": null, "limit": null, "cursor": null, "waiveIssues": null,
  "confirmMicroEdit": null
}
```

Suppose the user has asked for a workspace only, pinned to one synthetic version. This example creates it without starting the Editor through `create_paper_from_artifact`.

```json
{
  "projectId": "project-example-001",
  "artifactId": "pa-0123456789ab",
  "title": "A bound on the synthetic domain",
  "brief": "Write for a reader familiar with the definitions. State precisely which cases the proof covers.",
  "autoDraft": false,
  "idempotencyKey": "example-paper-workspace-1",
  "detail": "summary"
}
```

## What changed?

Moving a citation to another theorem changes what it appears to support. A typographical change from $<$ to $\leq$ can change a claim. Classify a revision by its mathematical and bibliographic effects, even if the user initially described it as polishing.

When reporting delivery, name the version and separate the build, source checks, citation evidence, mathematical review, exceptions and actual attachments. If a revision is still a draft, identify its blockers and which frozen version remains current. A reading diagnosis can guide the user’s next decision.
````
