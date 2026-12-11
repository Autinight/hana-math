---
name: direct-proving
description: Attempt to prove the current assigned subgoal or target statement directly using verified facts, literature adaptations, examples, and counterexamples, then pinpoint concrete stuck points if blocked.
---

# Direct Proving

Use this skill to drive the current assigned subgoal (`sg-*`) or active proof target forward directly, verify substantial self-contained results, and surface concrete obstructions if the route is blocked.

## Input Contract

Read:

- your current assignment (`math_worker_context({section: "assignment"})`, including any bound `subgoalId`) and `master_guidance`
- the active DAG neighborhood (`fact_graph_map` and `graph_neighbors({anchorId})`)
- relevant `conclusion`, `example`, `counterexample`, `obstacle`, and `dead_end` findings
- relevant verified facts (`fact_get({fact_id})`) and external statements whose proofs may be adaptable

## Procedure

1. Focus on your assigned subgoal (`sg-*`) or highest-leverage open target.
2. Actively use verified predecessor facts, searched literature, toy examples, and counterexamples relevant to this target.
3. When a similar theorem has been found, try to adapt its proof idea, construction, or reduction to the current subgoal instead of treating it as a black-box citation.
4. If the adapted theorem is only a partial result with extra hypotheses, first analyze why its method needs those hypotheses and where it fails for the current subgoal — do not skip this by merely trying to show the current object satisfies the extra hypotheses and applying the partial result directly.
5. Attempt to prove the target directly, breaking internal bookkeeping into private reasoning (`math_local_memory`) rather than flooding shared memory.
6. If you get stuck on an intermediate claim, FIRST invoke `$construct-counterexamples` to test whether it is false, too strong, or missing hypotheses (not merely hard). If no counterexample emerges and the route still resists after at least two genuine direct attempts, do not grind indefinitely: record the concrete stuck point as an `obstacle` or `dead_end` finding (`gm_add`) so siblings skip it and the main agent can redirect, `abandon`, or `delegate` the subgoal.
7. If a proof adaptation attempt fails, identify why the migration fails concretely (missing hypothesis, non-transferable construction, counterexample, or structural gap).
8. When you establish a self-contained lemma, theorem, construction, or formula that will be USED downstream, verify it with `$verify-proof` (`fact_submit`) before treating it as established. The verifier is the sole authority on correctness.
9. When a direction remains viable and supports sustained progress, work on it deeply for 1–2 hours and aim for one mathematically deep result that resolves a genuine obstacle or materially advances the main problem. Do not split routine calculations into standalone facts, and do not bundle shallow observations to imitate depth.
10. If your work reveals a better decomposition into distinct subgoals, publish a concise `direction` finding (`gm_add`, kind `direction`) proposing the candidate subgoals and their prerequisite facts/subgoals for the main agent to evaluate and instantiate via `math_subgoal`.

## Output Contract

- For a substantial partial proof or blocked direct attempt worth sharing with siblings, publish to global memory with `gm_add` (kind `proof_attempt`):
  - `claim` = target statement + outcome (`solved` / `partial` / `stuck`);
  - `evidence` = the derivation, partial proof, adapted references, migration failures, or concrete stuck points (complete enough to inspect).
  - `links` = only real supported keys when applicable (`fact_ids`, `predecessors`, `source_id`). **Never put free-text in `links.subgoal`** — the runtime automatically stamps your bound `sg-*` `subgoalId` so this finding folds cleanly when the subgoal closes.
- For a verified reusable result, submit via `fact_submit` (`$verify-proof`).

## Tools

- `fact_graph_map` and `graph_neighbors({anchorId})` (orient on active subgoals and verified facts)
- `fact_search({query})` and `fact_get({fact_id})` (find and inspect verified facts)
- `gm_add` (publish `proof_attempt`, `obstacle`, `dead_end`, or `direction`)
- `gm_search` / `gm_recent` / `gm_get` (recall shared findings)
- `fact_submit` (verify self-contained results; see `$verify-proof`)
- `search_arxiv_theorems`

## Failure Logging

If the assigned subgoal or route fails after genuine direct attempts, publish a concise `dead_end` or `obstacle` finding (`gm_add`) summarizing the exact stuck points and proof-migration failures so siblings skip them and the main agent can update the subgoal DAG.
