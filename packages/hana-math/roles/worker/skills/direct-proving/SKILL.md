---
name: direct-proving
description: Prove an assigned mathematical subgoal directly from verified facts, clean lemma decomposition, and text-only symbolic reasoning.
---

# Direct Proving

1. **Ground the target**: Read `PROBLEM.md`, your assignment (`math_worker_context`), and the local neighborhood (`fact_graph_map`, `graph_neighbors`, `fact_search`, `fact_get`) to gather verified `fact_id`s you can cite as `predecessors`.
2. **Factor the proof**: Split long arguments into clean, self-contained helper lemmas with exact hypotheses and conclusions rather than one monolithic wall of algebra. Submit each self-contained lemma as soon as it is airtight.
3. **Prove rigorously in text**: Check quantifiers, domains, edge/boundary cases ($n=0,1$, equality cases, degeneracies), signs, and normalization constants explicitly. Never use code or numerical scripts.
4. **Cite cleanly**: Put every used `fact_id` in `predecessors`, define every new symbol in `glossary_introduces`, and state full hypotheses + locators for any external theorem directly inside `proof`.
5. **If stuck**: Isolate the exact step that fails, test a small/boundary case (`$counterexamples-and-toys`), or diagnose the obstruction (`$diagnose-failures`) before switching strategy.
