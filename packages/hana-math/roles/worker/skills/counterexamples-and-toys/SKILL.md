---
name: counterexamples-and-toys
description: Probe candidate conjectures with small, extreme, or degenerate hand-worked examples and counterexamples (text-only) to test truth and discover proof structure.
---

# Counterexamples & Toy Examples (Text-Only)

Use small hand-worked cases to falsify wrong conjectures early or uncover the exact invariant needed for a proof:
1. **Stress-test boundaries**: Check minimal dimensions/degrees ($n=1,2,3$), sparse/extremal objects, symmetry-breaking perturbations, equality cases of inequalities, and limit/degenerate regimes.
2. **Attempt falsification first**: Try to construct an explicit counterexample to any unproved intermediate claim before investing turns in proving it.
3. **Extract structure from toys**: When a conjecture survives small cases, inspect *why* the obstruction fails—often the witness for equality or tightness reveals the exact induction hypothesis, Lyapunov function, or duality formulation.
4. **Publish cleanly**: Record decisive counterexamples (`gm_add(kind="counterexample", claim, evidence)`) or illuminating toy families (`kind="example"`) with explicit hand-verified arithmetic (zero code execution).
