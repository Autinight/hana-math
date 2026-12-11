---
name: elaboration
description: Synthesize current verified facts, active subgoals, and open mathematical obstructions into a concise global-memory elaboration when the research picture materially changes.
---

# Elaboration Synthesis

Publish an `elaboration` via `gm_add({kind: "elaboration", claim})` **only when the mathematical picture materially changes** (new verified breakthrough, dead end forcing a route change, or major decomposition update). Skip duplicate elaborations when nothing changed.

## Required Structure (Pure Mathematics — No Scheduling Directives)
1. **Current Target & Verified Frontier**: State the exact target theorem and list verified `fact_id`s that anchor the proof chain (never claim unverified findings as proved).
2. **Active Proof Architecture**: Summarize how active subgoals (`sg-*`) connect verified facts to the target, highlighting the decisive remaining bridge(s).
3. **Key Obstructions & Ruled-Out Routes**: State concrete structural counterexamples, tight boundary cases, and failed mechanisms so workers do not repeat dead ends.
4. **Open Mathematical Questions**: Pose 1–3 sharp mathematical questions or candidate lemma statements needed next.

Keep it concise, mathematically precise, and free of agent-management instructions (put dispatch/steering in `master_guidance` or `math_assign`).
