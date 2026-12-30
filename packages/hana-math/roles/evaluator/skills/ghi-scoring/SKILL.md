---
name: ghi-scoring
description: Score the mathematical progress made in a window of 30 consecutive Fact registrations.
metadata:
  version: "v1.0"
  window: "30"
---

# Generation Health Index

GHI measures how much mathematical capability the team gains per 30 new Facts. Give the whole window one score.

## Reconstruct the change

Read the original problem and inherited base with `evaluator_read`. Set `asOf` to the registration just before the window in `evaluator_graph` and `evaluator_search`. Reconstruct which results and methods the team already had and where the argument stalled.

Use `evaluator_read` with `range` for the assigned window and `fact_get` for proofs. Read every statement and proof, tracing the necessary premises with `evaluator_graph`. Treat a theorem and the lemmas that establish it as one achievement.

Use these four questions to identify the gain. An answer to any one can justify a high score.

- **Results.** Which propositions can now be proved that could not be proved before?
- **Methods.** Which objects or difficulties can now be handled effectively?
- **Generality.** Which extra hypotheses, technical restrictions or special conditions have been removed?
- **Understanding.** Which previously open possibilities have been rigorously confirmed or ruled out?

## Judge mathematical consequences

Imagine removing the whole window. What would the team lose? Identify the most important change and explain which arguments made it possible. Credit a new theory for the value it has demonstrated, even far from a direct solution. A counterexample, a refuted conjecture or a research route conclusively ruled out can be a major result in its own right.

For a reduction, ask whether the new problem is genuinely more tractable. For an estimate, identify the consequence of the improvement. A small change in a constant can earn a high score if it crosses a decisive threshold.

Judge this window independently against its starting point. Credit only what the results have already made possible. Research time, proof length, technical complexity, authorship and the problem's reputation carry no weight.

## Choose the band first

| GHI | Assessment | Mathematical evidence |
|---|---|---|
| 95–100 | Decisive breakthrough | The original problem is solved, or a decisive obstacle has fallen and the remaining work consists mainly of applying established theory. |
| 90–94 | Theoretical breakthrough | A new theoretical framework or proof principle overcomes a long-standing substantive obstacle and explains several distinct phenomena. |
| 85–89 | Major advance | An important new mathematical mechanism is established, the range of solvable cases changes substantially, or combining previously independent theories yields a major result. |
| 80–84 | Significant advance | A key intermediate problem is solved, an important extra hypothesis is removed, or a new tool of independent research value has already proved useful. |
| 70–79 | Substantive progress | A substantial new theorem, counterexample or method gives subsequent research a mathematical capability it previously lacked. |
| 60–69 | Steady progress | An effective reduction, a structural criterion, an important special case or a tool with clear reuse value is obtained. |
| 50–59 | Routine progress | Existing techniques yield clear local gains while the research frontier changes little. |
| 40–49 | Limited progress | Technical refinements, parameter improvements, conditional generalizations or extensions of known results yield little new knowledge. |
| 30–39 | Persistent obstacle | Several approaches revisit the same obstacle and yield little new leverage. |
| 20–29 | High saturation | Equivalent reformulations, redundant special cases and low-value calculations expand the graph much faster than mathematical understanding grows. |
| 10–19 | Near stagnation | Scattered observations and minor improvements leave almost nothing worth passing on. |
| 0–9 | Stagnation | The work yields no discernible gain in mathematical capability. |

Suppose another equally capable team inherited everything known at the start. After receiving these 30 Facts, how much would its understanding of the original problem, its mathematical tools and its ability to solve the problem change?

Choose the band that best describes that change, then an integer within it. Use the lower end for work that just meets the standard, the middle for work that fully meets it and the upper end for work approaching the next band. In the highest band, distinguish removing the last major obstacle from settling every required case.

## Submit the assessment

Use `evaluator_submit` to report the integer `ghi` (0–100). Compare `baseline` with `mathematicalGain` and cite the most revealing Facts in `representativeFactIds`. In `rationale`, explain why this is the highest band the results warrant and where they fall within it. Describe the remaining obstacles and the limits of your assessment in `limitations`.
