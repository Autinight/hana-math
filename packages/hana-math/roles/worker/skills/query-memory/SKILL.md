---
name: query-memory
description: Recall what is already known — the flat DAG skeleton (`fact_graph_map`), your local active neighborhood (`graph_neighbors`), your own prior reasoning (including rejected `fact_submit` feedback), shared findings (including dead ends), and verified facts — before doing new work. Use when prior conclusions, examples, dead branches, subgoals, or verified results may inform the current question, claim, subgoal, or branch decision.
---

# Query Memory

Before spending effort, orient on the graph first and fetch full bodies only for
the 1–3 entries you actually need:

1. **Flat DAG navigation (start here — cheapest structured view)**:
   - **`fact_graph_map`**: compact flat DAG minimap of solid verified facts
     (`fact_id`, `predecessors`, `depth`, short `statement_preview`), dashed
     `active` subgoals (`subgoalId`, `title`, dependencies, `activeMemoryCount`),
     and 1-line `abandoned` tombstones (no proof/evidence bodies).
   - **`graph_neighbors({anchorId, depth: 1..2})`**: expand 1–2 hops of active
     neighborhood anchored on your bound `subgoalId` (from
     `math_worker_context({section: "assignment"})`) or a relevant `fact_id`.
     Solved/abandoned subgoal process noise is folded automatically, while solved
     prerequisite subgoals bridge directly to their verified `solvedFactIds`.
2. **Your own local memory** (private): `math_local_memory({action: "read", limit, offset})`
   recalls recent notes (including your own rejected `fact_submit` feedback), and
   `math_local_memory({action: "search", query, limit})` runs BM25 search over your
   own notes.
3. **Global memory** (shared findings, two-stage read):
   - Stage 1 (summaries only, no `evidence`): use `gm_recent({limit, kinds, author, subgoal, before_id})`
     to browse recent activity or `gm_search({query, kinds, limit_per_kind})` for
     BM25 search (English, Chinese, LaTeX/math symbols). Entries attached to
     `solved`/`abandoned` subgoals are folded by default (pass `include_folded: true`
     only when intentionally inspecting closed history). Useful kinds:
     - `dead_end` / `obstacle` — paths that already died (skip them);
     - `conclusion` / `example` / `counterexample` / `proof_attempt` / `direction` — leads for further reasoning.
   - Stage 2 (full entry): call `gm_get({id})` only for the specific 16-hex entry IDs
     whose full `evidence` you actually need.
4. **Fact graph** (verified truth): for a known ID (from `fact_graph_map`,
   `graph_neighbors`, or `fact_search`), call `fact_get({fact_id})` directly for
   the full Markdown and `predecessors`. Otherwise use `fact_search({query})` to
   find relevant IDs, then read the needed facts with `fact_get({fact_id})`. A
   proof may build **only** on facts (cite a `fact_id`).

## Procedure

1. Obey the current prompt's restrictions first. If it forbids a direction, file,
   or search, that overrides default recall. If it recommends specific results or
   directions, raise their priority.
2. Follow the three-step reading flow:
   **`fact_graph_map` → `graph_neighbors({anchorId})` → `fact_get` / `gm_get`**
   for only the 1–3 specific IDs you need in full. Use `gm_search` / `gm_recent`
   when searching across branches and `math_local_memory` for your own notes.
3. Prefer a narrow, targeted query (your bound `subgoalId`, specific `kinds`, a
   sharp query string) over reading everything.
4. **Workspace boundary:** stay inside your own working directory and the shared
   project stores. Do not scan parent directories, other workers' private
   memory, or other projects.

## Retrieval priority

- A relevant **verified fact** (fact graph) is the strongest hit — you can build
  on it directly by citing its `fact_id`.
- Active **`graph_neighbors`** on your bound `subgoalId` surfaces siblings'
  `dead_end`/`obstacle` entries and verified prerequisites without unrelated
  branch noise.
- Your own **`math_local_memory`** retains your past `wrong` `fact_submit`
  rejections and branch notes.
- A `conclusion`/`example`/`counterexample` is awareness — useful, but **never a
  brick** (only facts are). Re-verify anything you intend to build on.

## Output

Note what you recalled and how you used it with `math_local_memory({action: "append", text})`.
Do not re-publish others' findings; just use them.

## Tools

- `fact_graph_map` (compact flat DAG minimap of facts and subgoals)
- `graph_neighbors({anchorId, depth})` (1–2 hop active neighborhood around a `subgoalId` or `fact_id`)
- `math_local_memory` (`read` with `limit`/`offset`, `search` with `query`, `append`)
- `gm_recent` / `gm_search` (compact summary recall over shared findings)
- `gm_get({id})` (read one full shared finding by ID)
- `fact_search({query})` (find verified fact IDs; novelty + citation lookup)
- `fact_get({fact_id})` (read a verified fact by ID)
