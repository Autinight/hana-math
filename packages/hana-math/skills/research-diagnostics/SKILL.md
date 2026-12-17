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
