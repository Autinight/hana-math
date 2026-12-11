---
name: identify-key-failures
description: Synthesize the common stuck points across failed attempts on a subgoal or proof route so siblings avoid repeating them and the main agent can redirect, abandon, or re-decompose the subgoal DAG.
---

# Identify Key Failures

Use this skill to distill multiple failed proof attempts or blocked lines into reusable strategic feedback for siblings and the main agent.

## Input Contract

Read:

- your current assignment (`subgoalId`) and `master_guidance`
- active neighborhood via `graph_neighbors({anchorId})`
- failed `proof_attempt`, `obstacle`, `dead_end`, `counterexample`, and `example` findings from `gm_recent` / `gm_search`

## Procedure

1. Gather the concrete failure reports across the current subgoal or proof route.
2. List the decisive stuck points and failed proof migrations for each attempted line.
3. Identify structural patterns across those failures:
   - recurring obstructions or counterexamples
   - missing hypotheses or non-transferable constructions
   - search gaps or missing prerequisite lemmas
4. State clearly whether the evidence suggests a *method failure* (subgoal may still hold via another mechanism) or a *proposition failure* (subgoal may be false or mis-stated).
5. Publish a synthesized `dead_end` finding (`gm_add`) so siblings skip the dead lines and the main agent can update the subgoal DAG (`abandon`, `reopen`, `delegate`, or revise `master_guidance`).
6. If the failure synthesis points to a concrete alternative decomposition or mechanism, also publish a concise `direction` finding (`gm_add`, kind `direction`) proposing the new route for the main agent to evaluate.

## Output Contract

Publish the failure synthesis to global memory with `gm_add` (kind `dead_end`):

- `claim` = the core common obstruction (method vs. proposition failure);
- `evidence` = the per-attempt stuck points, counterexamples, failed proof migrations, and concrete implications for the next subgoal or mechanism;
- `links` = only supported keys when relevant (`fact_ids`, `predecessors`, `source_id`; `links.subgoal` is auto-stamped with your bound `sg-*` when applicable).

Also record a concise summary in `math_local_memory` (`append`).

## Tools

- `graph_neighbors({anchorId})` / `fact_graph_map` (inspect active subgoal neighborhood)
- `gm_recent` / `gm_search` / `gm_get` (gather failed attempts and stuck points)
- `gm_add` (publish `dead_end` synthesis and optional `direction` proposal)
- `math_local_memory` (`append`)

## Failure Logging

If the existing reports are too sparse to identify meaningful common failures, note `event_type="key_failures_inconclusive"` in `math_local_memory` (`append`) and state what concrete evidence is still missing.
