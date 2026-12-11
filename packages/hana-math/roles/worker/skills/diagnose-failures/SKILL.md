---
name: diagnose-failures
description: Turn a stuck proof attempt or Verifier rejection into an actionable repair or a sharp project-wide obstruction report.
---

# Diagnose Failures & Verifier Rejections

1. **Read the exact failure**: Inspect Verifier `repair_hints` (and `math_local_memory` history) or pinpoint the exact implication in your proof that does not go through.
2. **Classify the root cause**:
   - **Local gap / notation / missing hypothesis**: Repair the step or strengthen the lemma hypothesis, self-verify (`$verify-proof`), and resubmit in this session.
   - **False intermediate claim**: Test with `$counterexamples-and-toys`; if disproved, drop the route and record a concise `counterexample` or `dead_end` via `gm_add`.
   - **Genuine structural obstruction**: Identify the exact barrier (e.g., sharp scaling mismatch, missing compactness, barrier family) and publish one concise `obstacle` or `dead_end` via `gm_add` with concrete evidence so sibling workers and Main pivot immediately.
3. **Never loop blindly**: Do not resubmit cosmetically reworded versions of the same broken argument.
