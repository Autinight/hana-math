# 数学方法 Skill

[文案目录](README.md) · [角色](roles.md)

每个 `markdown` 块是对应 `SKILL.md` 全文，含 front matter。Evaluator 的评分标准随标准窗口的评估任务交付。Main 的 `elaboration` 和 Worker 的证明方法按需选读。

## ghi-scoring

```markdown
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
```

## elaboration

```markdown
---
name: elaboration
description: Explain how several verified results fit together and isolate the missing link.
---

# Reconstruct the argument

Try writing the last paragraph of the proof first. Give each premise its exact scope and, for a project result, its full Fact ID. Mark the first sentence that cannot yet be justified. A useful synthesis lets a colleague see what would complete that sentence.

For example, suppose one estimate gives $A\geq c$ on a special class and another shows $A>0$ elsewhere, with $c>0$. The remaining question is whether the second estimate can be made uniform with the same constant. A positive lower bound depending on the example would still leave a gap.

A failed route is worth recording when you can name the step that failed and the condition under which it could work. Separate that observation from the verified chain.
```

## direct-proving

```markdown
---
name: direct-proving
description: Find a direct argument by matching the conclusion to a definition or invariant.
---

# Start with the conclusion

Expand the key term in the desired conclusion. Which pieces are already available under the given hypotheses? A change of variables or a different order of quantifiers can reveal the missing estimate.

For a Lipschitz map $f$ with constant $L\geq 0$, the bound $d(f(x),f(y))\leq Ld(x,y)$ suggests $\delta=\varepsilon/L$ for uniform continuity. That choice fails at $L=0$. Taking $\delta=\varepsilon/(1+L)$ works for all $L\geq0$ and depends only on $\varepsilon$ and the fixed $L$.

If a step is needed in several places, isolate the weakest premise that makes it work. A one-use observation can stay inside the proof.
```

## verify-proof

```markdown
---
name: verify-proof
description: Read a draft as a skeptical colleague and find gaps before independent review.
---

# Audit the draft

Try reading just the claim and the proof, without your scratch work. At each “hence”, write down the implication you would have to defend. Check the domain of a substitution, the sign of a divisor, the uniformity of a bound and any equality case the statement promises.

For example, from $a_n(x)\to0$ for every $x$ one cannot infer $\sup_x |a_n(x)|\to0$. Taking $a_n(x)=x^n$ on $[0,1)$ gives pointwise convergence while the supremum stays $1$. Identify the exact estimate that would allow a common index.

Compare the last line with the first. A correct proof of a restricted case can be valuable even when the original claim remains open.
```

## counterexamples-and-toys

```markdown
---
name: counterexamples-and-toys
description: Use hand-worked examples to test a conjecture, a constant or a proposed proof step.
---

# Change one condition

Look for a family in which only one feature varies. Keep a list of the hypotheses each example satisfies. Test an endpoint, an equality case or a limit that loses compactness.

Suppose an argument claims that every continuous positive function on $(0,1]$ has a positive minimum. The function $f(x)=x$ satisfies both hypotheses, but $f(1/n)=1/n$ approaches $0$. The same example cannot refute the claim on $[0,1]$ because its continuous extension vanishes at $0$.

If an example breaks an auxiliary estimate, check whether it also violates the intended conclusion. That distinction tells you which part of the argument needs replacing.
```

## diagnose-failures

```markdown
---
name: diagnose-failures
description: Locate the first unsupported inference in a stalled or returned argument.
---

# Find the first break

Write the disputed step as a premise and a conclusion. Which definition, bound or source passage would connect them? Use the feedback actually available. A request for more evidence leaves the truth of the step open.

For instance, a boundary integral may disappear under a zero trace condition. If the hypotheses only specify a normal derivative, the trace can still be nonzero. The constant function $u=1$ separates the two conditions. Look for a different cancellation or isolate a conditional result with the extra assumption stated.

A useful obstruction report names the failed step, gives a witness or explains the missing input, and identifies which conclusions survive.
```

## literature-check

```markdown
---
name: literature-check
description: Compare the precise theorem in a source with the step that needs support.
---

# Match the theorem to its use

Write the needed implication in the source’s notation. Locate the theorem, the definitions it uses and any standing assumptions outside the statement. Record the edition or version and a stable locator. A search excerpt can help find the passage.

For instance, in a first variation formula check whether the author uses the inward or outward conormal and whether mean curvature is a trace or an average. Translate both conventions before carrying over a coefficient.

If the passage is unavailable, identify the exact assertion left unchecked. A direct derivation or a different accessible source may settle it.
```

## Worker 入口

逐行写入 `agents/openai.yaml` 的 `interface`，保留现有调用策略。`default_prompt` 仅用于主动选择该 Skill 时的请求。不要附到每次开工消息。

| 所属 Skill | `display_name` | `short_description` | `default_prompt` |
|---|---|---|---|
| `direct-proving` | Direct proof | Turn a definition into an argument | Use $direct-proving to derive the assigned claim from its hypotheses. |
| `verify-proof` | Proof self-check | Find hidden assumptions in a draft | Use $verify-proof to test the draft against the exact claim before review. |
| `counterexamples-and-toys` | Test cases | Probe a claim with a hand-worked example | Use $counterexamples-and-toys to separate a possible counterexample from a failure of the proposed method. |
| `diagnose-failures` | Diagnose a gap | Locate the first unsupported step | Use $diagnose-failures to identify what would repair the disputed inference. |
| `literature-check` | Check a source | Match a theorem to its application | Use $literature-check to compare the relevant source passage with the claim we need. |

研究会话通过 T58 按需打开随包方法。[T58 `math_material_read`](roster.md#受限材料读取) 已提供 `"skills"` 目录入口，不另发重复提示句。模型只传目录返回的相对名称。
