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
