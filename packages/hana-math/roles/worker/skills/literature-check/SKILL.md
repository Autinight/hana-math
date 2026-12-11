---
name: literature-check
description: Search and verify external mathematical theorems via Matlas (search_arxiv_theorems), web tools, and mounted reference projects before citing them in proofs.
---

# Literature & Reference Verification

1. **Search precisely**: Call `search_arxiv_theorems` with a complete mathematical statement to retrieve verbatim arXiv theorems, lemmas, and definitions. Use `web_search` / `web_fetch` to confirm full context, definitions, and standing assumptions.
2. **Consult mounted references**: If reference projects are mounted, use `math_reference_read` (`list`, `docs`, `fact_search`, `fact_get`) for ideas and known constructions—never cite foreign `fact_id`s in `predecessors`; adapt and prove needed lemmas inside this project.
3. **Verify hypotheses, not titles**: Check every standing assumption (dimension, regularity, compactness, normalization) in the retrieved source before applying a theorem. Never cite from memory or guess theorem numbers.
4. **Embed in proof**: In `fact_submit`, write the exact theorem name/number, hypotheses, and source locator (arXiv ID / DOI / author-year) directly inside `proof` so the cold-start Verifier can verify it, and mirror structured metadata in `external_refs`.
