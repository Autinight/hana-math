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
  "title": null, "concludingFactId": null, "artifactFamilyId": null, "setCanonical": null,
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
  "concludingFactId": null, "artifactFamilyId": null, "setCanonical": null, "target": null,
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
