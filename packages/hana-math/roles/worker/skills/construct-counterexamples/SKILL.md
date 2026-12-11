---
name: construct-counterexamples
description: Construct candidate counterexamples to test a proposed conjecture, lemma, or intermediate claim by keeping the assumptions true while making the claimed conclusion fail. Use when a proposed conjecture/claim feels fragile or unproved, or when you are stuck in reasoning and want to see where the assumptions take effect and gain intuition.
---

# Construct Counterexamples

Actively falsify proposed conjectures or intermediate claims by finding examples that satisfy the assumptions but violate the claimed conclusion.

## Input Contract

Read:

- the specific conjecture/claim to test
- active branch assumptions
- candidate lemmas/proof steps
- current `immediate_conclusions` and `toy_examples`
- previously found counterexamples that can be reused against new claims

## Procedure

1. Identify the assumptions that must hold and the conclusion to fail.
2. Use reasoning, decomposition, and retrieval to search for standard obstructions, pathological constructions, or previously known counterexamples.
3. Decide status:
   - `refuted`: assumptions hold and the claim fails
   - `not_refuted`: no counterexample found yet
   - `inconclusive`: search space unclear or partially explored
4. If the search produces a concrete example that is informative but is not actually a counterexample, publish it as a toy example as described below.
5. If refuted, store the counterexample for reuse against future claims and mark impacted branches/lemmas as invalid.
6. If no counterexample is found, treat that only as evidence that the claim may be correct, not as a proof.

## Output Contract

Publish to global memory with `gm_add` (kind `counterexample`):

- `claim` = target claim tested and status (`refuted` / `not_refuted` / `inconclusive`);
- `evidence` = the candidate construction, which assumptions are satisfied, which conclusion fails (if refuted), and its impact on the current subgoal or route;
- `links` = only supported keys when relevant (`fact_ids`, `predecessors`, `source_id`; `links.subgoal` is auto-stamped with your bound `sg-*`).

If `status="refuted"` and it kills a route, also publish a `dead_end` finding (`gm_add`, kind `dead_end`) so siblings skip that route.

If the search produced a concrete non-refuting example that clarifies the mechanism, also publish an `example` finding (`gm_add`, kind `example`) with `claim` = what the example shows and `evidence` = the verified construction and observed pattern.

Do this whenever the constructed example is useful enough to test future claims or clarify the current branch, even if it did not refute the target claim.

## Tools

- `gm_add` (publish counterexample / dead_end / example findings)
- `gm_search` (recall stored counterexamples to reuse against new claims)
- `web_search` and `search_arxiv_theorems` to find standard counterexample patterns

## Failure Logging

If no meaningful counterexample space is identified, record
`event_type="counterexample_space_unclear"` in your private notes with `math_local_memory` (`append`).
