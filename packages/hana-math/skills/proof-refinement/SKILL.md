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
  "cursor": null, "searchKind": null, "researcher": null, "workerTask": null,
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
