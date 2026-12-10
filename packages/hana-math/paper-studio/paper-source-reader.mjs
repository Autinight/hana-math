// Cross-project closure computation, compact topological skeleton, auto-seeding
// (NARRATIVE.md, NOTATION.md, REFERENCE_LEDGER.json), and headline fact validity check.
// Built strictly on top of project-read-query.mjs (100% read-only on source projects).
import { normalizeSources } from './paper-store.mjs';

const FACT_ID_RE = /^[a-f0-9]{16}$/;
const MAX_CLOSURE_FACTS = 2048;

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function fail(code, message, extra = {}) {
  const err = new Error(message || code);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function check(ok, code, message, extra) {
  if (!ok) throw fail(code, message, extra);
}

/**
 * Extract the canonical statement from a verified fact's markdown body
 * (requires frontmatter followed by leading `## Statement` and `## Proof`).
 */
export function extractCanonicalStatement(fact) {
  check(isPlainObject(fact) && typeof fact.fact_id === 'string' && FACT_ID_RE.test(fact.fact_id)
    && typeof fact.markdown === 'string' && fact.markdown.length > 0,
    'PAPER_SOURCE_INVALID_FACT', 'fact must have valid fact_id and markdown');
  const opening = /^---(?:\r\n|\n|\r)/.exec(fact.markdown);
  const ending = /^---(?:\r\n|\n|\r|$)/gm;
  ending.lastIndex = opening?.[0].length ?? 0;
  const fence = ending.exec(fact.markdown);
  check(opening && fence, 'PAPER_SOURCE_INVALID_FACT', 'missing canonical frontmatter delimiters');
  const body = fact.markdown.slice(fence.index + fence[0].length);
  const lines = body.split(/\r\n|\n|\r/);
  const headings = lines.flatMap((line, index) => line.trim().startsWith('## ')
    ? [{ index, name: line.trim().toLowerCase() }] : []);
  check(headings[0]?.name === '## statement' && headings[0].index === lines.findIndex(line => line.trim())
    && headings.filter(h => h.name === '## statement').length === 1
    && headings[1]?.name === '## proof',
    'PAPER_SOURCE_INVALID_STATEMENT', 'missing, duplicate or ambiguous canonical statement');
  const selected = lines.slice(headings[0].index + 1, headings[1].index);
  check(!selected.some(line => /^\s*(?:`{3,}|~{3,})/.test(line)),
    'PAPER_SOURCE_INVALID_STATEMENT', 'ambiguous fenced statement');
  const value = selected.map(line => line.trim()).filter(Boolean).join(' ');
  check(value.length > 0, 'PAPER_SOURCE_INVALID_STATEMENT', 'empty canonical statement');
  return value;
}

/** Parse canonical fact frontmatter (glossary_introduces, external_refs, author) + compact statement. */
export function parseFactMetadata(fact) {
  check(isPlainObject(fact) && typeof fact.fact_id === 'string' && FACT_ID_RE.test(fact.fact_id)
    && typeof fact.markdown === 'string' && fact.markdown.length > 0,
    'PAPER_SOURCE_INVALID_FACT', 'fact must have valid fact_id and markdown');
  const lines = fact.markdown.split(/\r\n|\n|\r/);
  const glossaryIntroduces = {};
  let externalRefs = [];
  let author = null;

  if (lines[0] === '---') {
    const close = lines.indexOf('---', 1);
    if (close > 0) {
      let section = null;
      for (const line of lines.slice(1, close)) {
        const child = /^  ([^:\s][^:]*):\s*(.*)$/.exec(line);
        if (child && section === 'glossary_introduces') {
          glossaryIntroduces[child[1].trim()] = child[2].trim();
          continue;
        }
        const field = /^([A-Za-z_][A-Za-z0-9_]*):(?:\s*(.*))?$/.exec(line);
        if (!field) continue;
        section = field[1];
        const rawVal = (field[2] ?? '').trim();
        if (section === 'author' && rawVal) author = rawVal;
        if (section === 'external_refs' && rawVal) {
          try {
            const parsed = JSON.parse(rawVal);
            if (Array.isArray(parsed)) externalRefs = parsed.filter(isPlainObject);
          } catch {
            // Keep empty if malformed in legacy fact
          }
        }
      }
    }
  }

  let statement = '';
  try {
    statement = extractCanonicalStatement(fact);
  } catch {
    // Fallback extraction if fact uses slightly non-standard heading layout
    const match = /##\s*Statement\s*\r?\n([\s\S]*?)(?:\r?\n##\s|$)/i.exec(fact.markdown);
    statement = match ? match[1].trim().replace(/\s+/g, ' ') : `(Fact ${fact.fact_id})`;
  }

  return {
    factId: fact.fact_id,
    author,
    predecessors: Array.isArray(fact.predecessors) ? [...fact.predecessors] : [],
    statement,
    glossaryIntroduces,
    externalRefs,
  };
}

/** Deterministic sorted-pass topological ordering + depth + dependents for one project's fact map. */
function topoOrderProject(factMap, headlineSet) {
  const remainingInitial = [...factMap.keys()].sort(byStr);
  const placed = new Set();
  const ordered = [];
  const depthMap = new Map();
  const dependentsMap = new Map(remainingInitial.map(id => [id, 0]));

  for (const id of remainingInitial) {
    const fact = factMap.get(id);
    for (const pred of fact.predecessors || []) {
      if (dependentsMap.has(pred)) dependentsMap.set(pred, dependentsMap.get(pred) + 1);
    }
  }

  let remaining = remainingInitial;
  while (remaining.length > 0) {
    const still = [];
    for (const id of remaining) {
      const fact = factMap.get(id);
      const preds = fact.predecessors || [];
      if (preds.every(p => placed.has(p))) {
        const depth = preds.length === 0 ? 0 : Math.max(...preds.map(p => depthMap.get(p) ?? 0)) + 1;
        depthMap.set(id, depth);
        ordered.push({
          fact,
          depth,
          dependents: dependentsMap.get(id) ?? 0,
          isHeadline: headlineSet.has(id),
        });
        placed.add(id);
      } else {
        still.push(id);
      }
    }
    check(still.length < remaining.length, 'PAPER_SOURCE_CYCLE_DETECTED',
      'Cycle detected in source project Fact Graph closure');
    remaining = still;
  }

  return ordered;
}

/** Normalize a stable citation key for REFERENCE_LEDGER.json deduplication. */
function normalizeRefKey(ref, fallbackIndex) {
  if (typeof ref.key === 'string' && ref.key.trim()) return ref.key.trim();
  if (typeof ref.arxiv === 'string' && ref.arxiv.trim()) {
    return `arxiv-${ref.arxiv.trim().replace(/[^A-Za-z0-9._-]+/g, '-')}`;
  }
  if (typeof ref.doi === 'string' && ref.doi.trim()) {
    return `doi-${ref.doi.trim().replace(/[^A-Za-z0-9._-]+/g, '-')}`;
  }
  const firstAuthor = Array.isArray(ref.authors) && ref.authors[0]
    ? String(ref.authors[0]).split(/\s+/).pop()
    : (typeof ref.authors === 'string' && ref.authors.trim() ? ref.authors.trim().split(/[,\s]+/)[0] : 'ref');
  const year = ref.year !== undefined && ref.year !== null ? String(ref.year).trim() : String(fallbackIndex);
  return `${firstAuthor.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'ref'}${year}`;
}

export function createPaperSourceReader({ readQuery } = {}) {
  check(readQuery && typeof readQuery.factGet === 'function', 'PAPER_SOURCE_READER_INVALID',
    'readQuery (createProjectReadQuery instance) is required');

  /**
   * Resolve sources: inherit completionFactIds for any source missing explicit headlineFactIds.
   * Throws PAPER_HEADLINE_FACTS_REQUIRED if any source has neither explicit nor completion headline facts.
   */
  async function resolveSources(rawSources) {
    const sources = normalizeSources(rawSources);
    const resolved = [];
    const docsByProject = new Map();

    for (const src of sources) {
      const docs = await readQuery.projectDocs({ projectId: src.projectId });
      docsByProject.set(src.projectId, docs);
      let headlineFactIds = src.headlineFactIds;
      if (!headlineFactIds.length) {
        headlineFactIds = Array.isArray(docs.completionFactIds) ? [...docs.completionFactIds] : [];
      }
      check(headlineFactIds.length > 0, 'PAPER_HEADLINE_FACTS_REQUIRED',
        `Source project ${src.projectId} has no completionFactIds and no explicit headlineFactIds were supplied; call math_paper({ action: "inspect_source", projectId: "${src.projectId}" }) to pick headlineFactIds`,
        { projectId: src.projectId });
      resolved.push({
        projectId: src.projectId,
        label: src.label,
        headlineFactIds: [...new Set(headlineFactIds)],
      });
    }
    return { sources: resolved, docsByProject };
  }

  /**
   * Compute full transitive predecessor closure across 1..N mounted source projects.
   * Facts are uniquely addressed globally via `${projectId}:${factId}`.
   */
  async function computeClosure(rawSources) {
    const { sources, docsByProject } = await resolveSources(rawSources);
    const nodes = [];
    const glossariesByProject = new Map();
    const provenanceByProject = new Map();
    let totalCount = 0;

    for (const src of sources) {
      const pid = src.projectId;
      const headlineSet = new Set(src.headlineFactIds);

      // Load optional glossary & subproject provenance for this source project
      const gl = await readQuery.glossary({ projectId: pid }).catch(() => ({ glossary: {} }));
      glossariesByProject.set(pid, gl?.glossary || {});

      let prov = null;
      try {
        prov = await readQuery.subprojectProvenance({ projectId: pid });
      } catch {
        prov = null;
      }
      provenanceByProject.set(pid, prov);
      const encapsulatedByFact = new Map();
      for (const imp of Array.isArray(prov?.imports) ? prov.imports : []) {
        if (imp?.mode === 'encapsulated' && Array.isArray(imp.importedParentFactIds)) {
          for (const fid of imp.importedParentFactIds) {
            encapsulatedByFact.set(fid, {
              importId: imp.importId ?? null,
              subgoalId: imp.subgoalId ?? null,
              childProjectId: imp.childProjectId ?? null,
              closureCount: imp.closureCount ?? 0,
            });
          }
        }
      }

      // BFS/DFS transitive closure of predecessors within this source project
      const factMap = new Map();
      const frontier = [...src.headlineFactIds];
      while (frontier.length > 0) {
        const fid = frontier.pop();
        if (factMap.has(fid)) continue;
        check(totalCount < MAX_CLOSURE_FACTS, 'PAPER_CLOSURE_TOO_LARGE',
          `Cross-project closure exceeds ${MAX_CLOSURE_FACTS} facts`);
        const res = await readQuery.factGet({ projectId: pid, factId: fid });
        const canonical = res.fact;
        factMap.set(fid, canonical);
        totalCount += 1;
        for (const pred of canonical.predecessors || []) {
          if (!factMap.has(pred)) frontier.push(pred);
        }
      }

      const ordered = topoOrderProject(factMap, headlineSet);
      for (const item of ordered) {
        const parsed = parseFactMetadata(item.fact);
        const enc = encapsulatedByFact.get(parsed.factId) || null;
        nodes.push({
          ref: `${pid}:${parsed.factId}`,
          projectId: pid,
          sourceLabel: src.label,
          factId: parsed.factId,
          statement: parsed.statement,
          depth: item.depth,
          dependents: item.dependents,
          isHeadline: item.isHeadline,
          predecessors: parsed.predecessors.map(p => `${pid}:${p}`),
          localPredecessors: parsed.predecessors,
          glossaryIntroduces: parsed.glossaryIntroduces,
          externalRefs: parsed.externalRefs,
          encapsulatedFrom: enc,
          author: parsed.author,
          markdown: item.fact.markdown,
        });
      }
    }

    return {
      sources,
      totalFacts: nodes.length,
      nodes,
      docsByProject,
      glossariesByProject,
      provenanceByProject,
    };
  }

  /** Build compact topological skeleton (no proof bodies) for Editor chapter planning. */
  function buildSkeleton(closure) {
    return {
      sources: closure.sources,
      totalFacts: closure.totalFacts,
      requiresExplicitPivotSelection: closure.totalFacts >= 10,
      nodes: closure.nodes.map(n => ({
        ref: n.ref,
        projectId: n.projectId,
        sourceLabel: n.sourceLabel,
        factId: n.factId,
        statement: n.statement,
        depth: n.depth,
        dependents: n.dependents,
        isHeadline: n.isHeadline,
        predecessors: n.predecessors,
        glossaryKeys: Object.keys(n.glossaryIntroduces).sort(byStr),
        externalRefCount: n.externalRefs.length,
        ...(n.encapsulatedFrom ? { encapsulatedFrom: n.encapsulatedFrom } : {}),
      })),
    };
  }

  /** Seed NARRATIVE.md from source project RESEARCH_NARRATIVE.md, PROBLEM.md, and headline skeleton. */
  function seedNarrative(closure) {
    const lines = [
      '# Research Narrative (Read-Only Source Synthesis)',
      '',
      '> Automatically seeded from mounted source projects. Canonical math authority remains the Fact Graph (`paper_source_graph`); this narrative is non-canonical orientation.',
      '',
    ];
    for (const src of closure.sources) {
      const docs = closure.docsByProject.get(src.projectId) || {};
      const srcNodes = closure.nodes.filter(n => n.projectId === src.projectId);
      const headlines = srcNodes.filter(n => n.isHeadline);
      lines.push(`## Source: ${src.label} (\`${src.projectId}\`)`, '');
      lines.push(`- **Closure Size**: ${srcNodes.length} verified facts`);
      lines.push(`- **Headline Facts**: ${headlines.map(h => `\`${h.factId}\``).join(', ')}`);
      if (docs.goalState) lines.push(`- **Goal State**: \`${docs.goalState}\``);
      lines.push('');

      if (headlines.length) {
        lines.push('### Headline Statements', '');
        for (const h of headlines) {
          lines.push(`- \`${h.ref}\`: ${h.statement}`);
        }
        lines.push('');
      }

      if (docs.researchNarrative) {
        lines.push('### Handoff Narrative (`RESEARCH_NARRATIVE.md`)', '', docs.researchNarrative.trim(), '');
      } else if (docs.problem) {
        lines.push('### Source Problem (`PROBLEM.md`)', '', docs.problem.trim().slice(0, 2400), '');
      }
      if (docs.latestMasterGuidance?.claim) {
        lines.push('### Latest Master Guidance', '', docs.latestMasterGuidance.claim.trim(), '');
      }
    }
    return `${lines.join('\n').trimEnd()}\n`;
  }

  /** Seed NOTATION.md from source project glossaries + closure glossary_introduces, surfacing any collisions. */
  function seedNotation(closure) {
    const symbolMap = new Map(); // symbol -> [{ source, definition }]
    const addSymbol = (symbol, definition, source) => {
      const sym = String(symbol || '').trim();
      const def = String(definition || '').trim();
      if (!sym || !def) return;
      if (!symbolMap.has(sym)) symbolMap.set(sym, []);
      const list = symbolMap.get(sym);
      if (!list.some(item => item.definition === def && item.source === source)) {
        list.push({ source, definition: def });
      }
    };

    for (const src of closure.sources) {
      const gl = closure.glossariesByProject.get(src.projectId) || {};
      for (const [sym, def] of Object.entries(gl)) {
        addSymbol(sym, def, `${src.label} (glossary)`);
      }
    }
    for (const node of closure.nodes) {
      for (const [sym, def] of Object.entries(node.glossaryIntroduces || {})) {
        addSymbol(sym, def, node.ref);
      }
    }

    const lines = [
      '# Notation Budget & Macros',
      '',
      '> Two-tier notation budget synchronized with `macros.tex`: keep `Global Core Notation` compact (~10–12 symbols max where possible); keep calculation-only shorthands strictly inside `Section-Local Scope` so they never leak into later sections or the Introduction.',
      '',
      '## Global Core Notation',
      '',
    ];
    const sortedSymbols = [...symbolMap.keys()].sort(byStr);
    if (sortedSymbols.length === 0) {
      lines.push(
        '_No glossary symbols seeded from source projects yet. Populate core paper-wide symbols during Stage 1 skeleton drafting._',
        '',
        '## Section-Local Scope',
        '',
        '_Record temporary calculation shorthands by section/lemma here so they stay local and never pollute the global namespace._',
        '',
      );
      return `${lines.join('\n')}`;
    }

    const collisions = [];
    lines.push('| Symbol | Meaning / Convention | Source |', '| :--- | :--- | :--- |');
    for (const sym of sortedSymbols) {
      const defs = symbolMap.get(sym);
      const uniqueDefs = [...new Set(defs.map(d => d.definition))];
      if (uniqueDefs.length > 1) collisions.push({ sym, defs });
      const primary = defs[0];
      const safeSym = sym.replace(/\|/g, '\\|');
      const safeDef = primary.definition.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      const safeSrc = defs.map(d => d.source).slice(0, 3).join(', ');
      lines.push(`| \`${safeSym}\` | ${safeDef} | ${safeSrc} |`);
    }
    lines.push(
      '',
      '## Section-Local Scope',
      '',
      '_List temporary variables scoped strictly to a single section or proof (must not leak into subsequent sections or Introduction)._',
      '',
    );

    if (collisions.length > 0) {
      lines.push('## Notation Collisions to Reconcile', '');
      lines.push('> The following symbols carry different definitions across sources/facts; Editor must resolve them before parallel drafting:', '');
      for (const { sym, defs } of collisions) {
        lines.push(`- \`${sym}\`:`);
        for (const d of defs) lines.push(`  - **${d.source}**: ${d.definition}`);
      }
      lines.push('');
    }
    return `${lines.join('\n').trimEnd()}\n`;
  }

  /** Seed REFERENCE_LEDGER.json from canonical external_refs across the closure (all initialized unverified). */
  function seedReferenceLedger(closure) {
    const entriesByKey = new Map();
    let seq = 0;
    for (const node of closure.nodes) {
      for (const ref of node.externalRefs || []) {
        seq += 1;
        const key = normalizeRefKey(ref, seq);
        if (!entriesByKey.has(key)) {
          entriesByKey.set(key, {
            key,
            status: 'unverified',
            title: typeof ref.title === 'string' ? ref.title.trim() : '',
            authors: Array.isArray(ref.authors)
              ? ref.authors.map(a => String(a).trim()).filter(Boolean)
              : (typeof ref.authors === 'string' && ref.authors.trim() ? [ref.authors.trim()] : []),
            year: ref.year !== undefined && ref.year !== null ? String(ref.year).trim() : '',
            venue: typeof ref.venue === 'string' ? ref.venue.trim() : '',
            arxiv: typeof ref.arxiv === 'string' ? ref.arxiv.trim() : '',
            doi: typeof ref.doi === 'string' ? ref.doi.trim() : '',
            citedFor: [],
            usedInFacts: [],
            verificationNote: '',
            verifiedAt: null,
          });
        }
        const entry = entriesByKey.get(key);
        // Merge first nonempty metadata fields
        if (!entry.title && typeof ref.title === 'string' && ref.title.trim()) entry.title = ref.title.trim();
        if (!entry.authors.length && ref.authors) {
          entry.authors = Array.isArray(ref.authors) ? ref.authors.map(String) : [String(ref.authors)];
        }
        if (!entry.year && ref.year !== undefined && ref.year !== null) entry.year = String(ref.year).trim();
        if (!entry.venue && typeof ref.venue === 'string' && ref.venue.trim()) entry.venue = ref.venue.trim();
        if (!entry.arxiv && typeof ref.arxiv === 'string' && ref.arxiv.trim()) entry.arxiv = ref.arxiv.trim();
        if (!entry.doi && typeof ref.doi === 'string' && ref.doi.trim()) entry.doi = ref.doi.trim();
        if (typeof ref.cited_for === 'string' && ref.cited_for.trim() && !entry.citedFor.includes(ref.cited_for.trim())) {
          entry.citedFor.push(ref.cited_for.trim());
        }
        if (!entry.usedInFacts.includes(node.ref)) {
          entry.usedInFacts.push(node.ref);
        }
      }
    }

    const entries = [...entriesByKey.values()].sort((a, b) => byStr(a.key, b.key));
    return {
      schemaVersion: 1,
      updatedAt: Date.now(),
      entries,
    };
  }

  /** Mechanical validity check: confirm every mounted headlineFactId is still active (not revoked) in its source project. */
  async function verifyHeadlineFacts(sources) {
    const normalized = normalizeSources(sources);
    const invalid = [];
    const checked = [];
    for (const src of normalized) {
      for (const factId of src.headlineFactIds) {
        try {
          await readQuery.factGet({ projectId: src.projectId, factId });
          checked.push(`${src.projectId}:${factId}`);
        } catch (error) {
          invalid.push({
            projectId: src.projectId,
            factId,
            ref: `${src.projectId}:${factId}`,
            code: error?.code || 'FACT_UNAVAILABLE',
            message: error?.message || 'Headline fact is missing or revoked',
          });
        }
      }
    }
    return {
      valid: invalid.length === 0,
      checkedCount: checked.length,
      checked,
      invalid,
    };
  }

  /** One-shot initialization bundle for creating a new Paper workspace from source projects. */
  async function initializeFromSources(rawSources) {
    const closure = await computeClosure(rawSources);
    const skeleton = buildSkeleton(closure);
    const narrative = seedNarrative(closure);
    const notation = seedNotation(closure);
    const referenceLedger = seedReferenceLedger(closure);
    return {
      sources: closure.sources,
      closure,
      skeleton,
      narrative,
      notation,
      referenceLedger,
    };
  }

  return Object.freeze({
    resolveSources,
    computeClosure,
    buildSkeleton,
    seedNarrative,
    seedNotation,
    seedReferenceLedger,
    verifyHeadlineFacts,
    initializeFromSources,
  });
}
