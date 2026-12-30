---
name: generation-health
description: Help the Director commission independent Generation Health Index (GHI) assessments, compare mathematical gains across windows and consider whether to continue, redirect or hand over a project.
---

# Generation health

Use `math_evaluation` as the bound Director. Begin with `list` for the chosen `projectId`. Fix the latest registration number N for this analysis. Each generation starts at 1. Inherited knowledge and Facts already present when numbering began form the base. An additional proof of an existing statement does not advance the sequence.

## Choose a measurement

- **GHI-30** uses the latest complete window [N−29, N].
- **GHI-90** uses three independent windows [N−89, N−60], [N−59, N−30] and [N−29, N].
- **GHI-Trend** starts at the requested first registration and advances by 30 until the requested end.

Use complete windows of 30 for GHI. Describe any partial window separately with its length and mathematical gain.

## Commission and compare

Send a separate `assess` for each window, with the project ID and both endpoints. The App reuses matching work for the same model settings and scoring version. For a generation with 100 registrations, send the following request to `math_evaluation` for the last window.

```json
{"action":"assess","projectId":"project-926c","startSeq":71,"endSeq":100}
```

Independent windows can run in parallel. Use each report ID with `status` to track the assessment and `read` to retrieve the completed report.

Present the windows in order with their bounds, GHI and main mathematical gain. Note any changes in model or scoring version that affect comparison.

Compare what became possible across successive windows. Cite representative Facts and identify persistent obstacles. Explain whether the pattern of gains supports continuing, redirecting effort or handing over the project.
