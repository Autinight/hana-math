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
  "projectId": null, "includeSubprojects": null, "paperId": null, "title": null,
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
