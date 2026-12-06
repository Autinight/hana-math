---
name: query-memory
description: Recall what is already known — your own prior reasoning (including your own rejected fact_submit feedback), the swarm's shared findings (including dead ends), and the verified facts — before doing new work. Use when prior conclusions, examples, dead branches, or verified results may inform the current question, claim, subgoal, or branch decision.
---

# Query Memory

Before spending effort, check what already exists. There are three places to
look, in the three-memory model:

1. **Your own local memory** (private): `math_local_memory({action: "read", limit, offset})`
   recalls recent notes (including your own rejected `fact_submit` feedback), and
   `math_local_memory({action: "search", query, limit})` runs BM25 search over your
   own notes.
2. **Global memory** (shared findings, two-stage read):
   - Stage 1 (summaries only, no `evidence`): use `gm_recent({limit, kinds, author, before_id})`
     to browse recent activity or `gm_search({query, kinds, limit_per_kind})` for
     BM25 search (English, Chinese, LaTeX/math symbols). Useful kinds:
     - `dead_end` / `obstacle` — paths that already died (skip them);
     - `conclusion` / `example` / `counterexample` / `proof_attempt` / `plan` — leads for further reasoning.
   - Stage 2 (full entry): call `gm_get({id})` only for the specific 16-hex entry IDs
     whose full `evidence` you actually need.
3. **Fact graph** (verified truth): for a known ID, call `fact_get({fact_id})`
   directly for the full Markdown and `predecessors`. Otherwise use
   `fact_search({query})` to find relevant IDs, then read the needed facts with
   `fact_get({fact_id})`. A proof may build **only** on facts (cite a `fact_id`).

## Procedure

1. Obey the current prompt's restrictions first. If it forbids a direction, file,
   or search, that overrides default recall. If it recommends specific results or
   directions, raise their priority.
2. Start with the cheapest relevant source: your own local memory for your
   context; `gm_recent` / `gm_search` summaries for the swarm's findings (and
   `gm_get({id})` only for the 1–3 entries you need in full); the fact graph for
   verified building blocks.
3. Prefer a narrow, targeted query (specific `kinds`, a sharp query string) over
   reading everything.
4. **Workspace boundary:** stay inside your own working directory and the shared
   project stores. Do not scan parent directories, other workers' private
   memory, or other projects.

## Retrieval priority

- A relevant **verified fact** (fact graph) is the strongest hit — you can build
  on it directly by citing its `fact_id`.
- A sibling's **`dead_end`/`obstacle`** saves you from re-walking a dead path.
- Your own **`math_local_memory`** retains your past `wrong` `fact_submit`
  rejections and branch notes.
- A `conclusion`/`example`/`counterexample` is awareness — useful, but **never a
  brick** (only facts are). Re-verify anything you intend to build on.

## Output

Note what you recalled and how you used it with `math_local_memory({action: "append", text})`.
Do not re-publish others' findings; just use them.

## Tools

- `math_local_memory` (`read` with `limit`/`offset`, `search` with `query`, `append`)
- `gm_recent` / `gm_search` (compact summary recall over shared findings)
- `gm_get({id})` (read one full shared finding by ID)
- `fact_search({query})` (find verified fact IDs; novelty + citation lookup)
- `fact_get({fact_id})` (read a verified fact by ID)
