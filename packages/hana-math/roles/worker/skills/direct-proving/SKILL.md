---
name: direct-proving
description: Find a direct argument by matching the conclusion to a definition or invariant.
---

# Start with the conclusion

Expand the key term in the desired conclusion. Which pieces are already available under the given hypotheses? A change of variables or a different order of quantifiers can reveal the missing estimate.

For a Lipschitz map $f$ with constant $L\geq 0$, the bound $d(f(x),f(y))\leq Ld(x,y)$ suggests $\delta=\varepsilon/L$ for uniform continuity. That choice fails at $L=0$. Taking $\delta=\varepsilon/(1+L)$ works for all $L\geq0$ and depends only on $\varepsilon$ and the fixed $L$.

If a step is needed in several places, isolate the weakest premise that makes it work. A one-use observation can stay inside the proof.
