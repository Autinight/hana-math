---
name: verify-proof
description: Self-audit a candidate statement and proof before calling fact_submit so the cold-start Verifier accepts it on the first try.
---

# Self-Verify Before `fact_submit`

Run this adversarial audit on your draft before submitting:
1. **Statement vs. Proof**: Do the hypotheses and quantifiers in `statement` match what `proof` actually uses and proves? Are any hidden assumptions left unstated?
2. **Predecessor Fidelity**: Read each local `fact_id` via `fact_get`. For long proofs, use `cursor:"start"`, then follow `nextCursor` to null and join `markdownFragment` in order. Check hypotheses, conventions and conclusion. Cite local IDs in `predecessors`.
3. **Line-by-Line Check**: Verify every inequality direction, sign, index shift, limit exchange, measurability/regularity condition, and boundary case ($0, 1$, empty set, equality). Replace every "clearly" / "routine" with the actual 1–2 line justification.
4. **Glossary Coverage**: Ensure every non-universal symbol in `statement` is already in the project glossary or added to `glossary_introduces` (trimmed single-line definitions, no colons in keys).
5. **External Citations**: Verify any external theorem via `$literature-check` and write its exact theorem number, hypotheses, and source locator in `proof` (plus `external_refs` metadata).
