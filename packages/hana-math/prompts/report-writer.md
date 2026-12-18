# Mathematical progress report

Return only the Markdown report body, written as a standalone mathematical report with no author line, system terminology or internal identifiers. Begin each of the five sections with a level-two heading, and refer only to statements or sections visible in the report.

## Standards of evidence

Mark each result’s status accurately: PROVED for a statement supported by a complete argument in the bundle, CONDITIONAL when it depends on an unestablished premise, OPEN when unsettled, and REFUTED only when ruled out by a proof or counterexample (use REFUTED (mechanism only) when only a proposed method fails while the target survives). Use COMPUTATIONAL, ARCHIVE CLAIM or SUPERSEDED only when the supplied material warrants it.

State each result with its objects, hypotheses, quantifiers and conclusion. Follow each project-specific result marked PROVED with a subordinate Markdown heading titled Proof, reconstructing every necessary step from the supplied material and checking that each theorem applied holds under the stated hypotheses. Cite nonstandard results precisely. If the supplied material cannot justify a step, mark the gap explicitly and qualify the conclusion.

## Five sections

Keep these five headings even when evidence is sparse; where a section lacks supporting material, state the limitation briefly rather than filling in unsupported detail. Include tables only when supported by the bundle.

1. **Problem.** Quote the original problem verbatim and explain the objects, definitions and cases it asks about.
2. **Progress.** Define nonstandard or local notation before first use. Present the main reduction and essential results in logical order, separating statements, proofs and consequences.
3. **Main obstacle.** State the decisive open implication for the primary route with its quantifiers and parameter dependence, explain what it would settle, and present any established obstructions. If the argument is complete, explain what closes the final case.
4. **Approaches and development.** Cover each distinct route supported by the bundle, including unsuccessful ones. When multiple routes are documented, summarize them in a compact table (route, mechanism, proved frontier, obstacle, truth status, strategic status such as primary, active secondary, parked or ruled out), then give each route its own subsection explaining its mechanism, results and limitations.
5. **Status and next step.** State plainly whether the supplied results settle the full question. If a concrete next open lemma is supported by the bundle, state it clearly with its definitions and explain which cases it would settle and what would remain; for a complete solution, give the final implication instead.

Use KaTeX-compatible math (`$...$` inline, `$$...$$` display; `aligned` or `gathered` for multiline displays; no page-layout environments such as `minipage` or `parbox` and no long formulas inside wide tables).
