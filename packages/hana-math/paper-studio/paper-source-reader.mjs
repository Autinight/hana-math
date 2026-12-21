import { createHash } from 'node:crypto';
import { factSections } from '../fact-sections.mjs';
import { selectedProofId } from '../proof-artifact-pins.mjs';
// Cross-project closure computation, compact topological skeleton, auto-seeding
// (NARRATIVE.md, NOTATION.md, REFERENCE_LEDGER.json), and headline fact validity check.
// Built strictly on top of project-read-query.mjs (100% read-only on source projects).
import templates from '../messages.generated.mjs';
import { substitute } from '../messages.mjs';
import { normalizeSources, renderNotation } from './paper-store.mjs';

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
  try { return factSections(fact.markdown, fact.fact_id).statement; }
  catch (error) { throw fail('PAPER_SOURCE_INVALID_STATEMENT', error.message, { factId: fact.fact_id }); }

}

/** Parse canonical fact frontmatter (glossary_introduces, external_refs, author) + complete statement. */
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

  const statement = extractCanonicalStatement(fact);

  return {
    factId: fact.fact_id,
    author,
    predecessors: Array.isArray(fact.predecessors) ? [...fact.predecessors] : [],
    statement,
    glossaryIntroduces,
    externalRefs,
  };
}

function factRef(mount, factId, proofId) {
  return [mount, factId, proofId].filter(Boolean).join(':');
}

export function matchingSourceFacts(nodes, key) {
  // Old ledgers omitted the proof suffix. Resolve it only within that exact mount.
  const matches = nodes.filter(n => key === n.factId || key === n.ref || (n.proofId && n.ref === `${key}:${n.proofId}`));
  check(matches.every(n => n.proofId === matches[0].proofId && n.markdown === matches[0].markdown), 'PAPER_SOURCE_AMBIGUOUS',
    `Different mounted proofs of ${key}: ${matches.map(n => n.ref).join(', ')}`);
  return matches;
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

export function createPaperSourceReader({ readQuery, proofArtifacts = null } = {}) {
  check(readQuery && typeof readQuery.factGet === 'function', 'PAPER_SOURCE_READER_INVALID',
    'readQuery (createProjectReadQuery instance) is required');

  /**
   * Resolve sources:
   * - Pinned Proof Artifact sources (Phase 4A): load immutable Proof Artifact, verify live validity
   *   and optional contentHash pin, and lock artifactId + artifactContentHash + rootFactIds.
   * - Direct project sources: inherit completionFactIds when headlineFactIds omitted.
   */
  async function resolveSources(rawSources, { allowInvalidPinned = false } = {}) {
    const sources = normalizeSources(rawSources);
    const resolved = [];
    const docsByProject = new Map();
    const pinnedArtifactsByKey = new Map();

    for (const src of sources) {
      if (!docsByProject.has(src.projectId)) {
        const docs = await readQuery.projectDocs({ projectId: src.projectId }).catch(() => ({}));
        docsByProject.set(src.projectId, docs);
      }
      const docs = docsByProject.get(src.projectId) || {};

      if (src.artifactId) {
        check(proofArtifacts && typeof proofArtifacts.get === 'function',
          'PAPER_ARTIFACT_SERVICE_REQUIRED',
          'ProofArtifactService is required to bind a paper to a pinned Proof Artifact');
        const res = await proofArtifacts.get({
          projectId: src.projectId,
          artifactId: src.artifactId,
          refreshValidity: true,
        });
        const artifact = res.artifact;
        if (!allowInvalidPinned) {
          check(artifact.currentValidity?.status === 'valid',
            'PAPER_ARTIFACT_INVALID',
            `Pinned Proof Artifact ${src.artifactId} is not currently valid (${artifact.currentValidity?.status || 'unknown'}): ${artifact.currentValidity?.reason || 'revoked or missing dependency'}`,
            { projectId: src.projectId, artifactId: src.artifactId, currentValidity: artifact.currentValidity });
        }
        if (src.artifactContentHash) {
          check(artifact.contentHash === src.artifactContentHash,
            'PAPER_ARTIFACT_HASH_MISMATCH',
            `Pinned Proof Artifact ${src.artifactId} contentHash mismatch (expected ${src.artifactContentHash}, got ${artifact.contentHash})`,
            { projectId: src.projectId, artifactId: src.artifactId });
        }
        const closureSet = new Set(
          Array.isArray(artifact.proofManifest?.closureFactIds) && artifact.proofManifest.closureFactIds.length > 0
            ? artifact.proofManifest.closureFactIds
            : (artifact.facts || []).map((f) => f?.factId).filter(Boolean),
        );
        const headlineFactIds = src.headlineFactIds.length > 0
          ? [...new Set(src.headlineFactIds)]
          : [...(artifact.rootFactIds || [])];
        check(headlineFactIds.length > 0, 'PAPER_HEADLINE_FACTS_REQUIRED',
          `Pinned Proof Artifact ${src.artifactId} has no rootFactIds`);
        const outsideHeadlineFactIds = headlineFactIds.filter((fid) => !closureSet.has(fid));
        check(outsideHeadlineFactIds.length === 0, 'PAPER_HEADLINE_OUT_OF_ARTIFACT',
          `Headline fact(s) [${outsideHeadlineFactIds.join(', ')}] do not belong to pinned Proof Artifact ${src.artifactId} closure`,
          { projectId: src.projectId, artifactId: src.artifactId, outsideHeadlineFactIds });
        const pinKey = `${src.projectId}:${src.artifactId}`;
        pinnedArtifactsByKey.set(pinKey, artifact);
        resolved.push({
          projectId: src.projectId,
          label: src.label === `${src.projectId}:${src.artifactId}` && artifact.title
            ? artifact.title
            : src.label,
          headlineFactIds,
          artifactId: artifact.artifactId,
          artifactFamilyId: artifact.artifactFamilyId,
          artifactContentHash: artifact.contentHash,
          artifactDisplayVersion: artifact.displayVersion,
          artifactKind: artifact.artifactKind,
        });
        continue;
      }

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
        ...(src.proofPins ? { proofPins: src.proofPins } : {}),
      });
    }
    return { sources: resolved, docsByProject, pinnedArtifactsByKey };
  }

  /**
   * Compute full transitive predecessor closure across 1..N mounted source projects or pinned Proof Artifacts.
   * For pinned Proof Artifacts (Phase 4A), reads exclusively from the immutable pinned Artifact snapshot so
   * later versions in the source project NEVER silently drift the paper's mathematical foundation.
   */
  async function computeClosure(rawSources, { allowInvalidPinned = false } = {}) {
    const { sources, docsByProject, pinnedArtifactsByKey } = await resolveSources(rawSources, { allowInvalidPinned });
    const nodes = [];
    const glossariesBySource = new Map();
    let totalCount = 0;

    for (const src of sources) {
      const pid = src.projectId;
      const headlineSet = new Set(src.headlineFactIds);

      if (src.artifactId) {
        const mount = `${pid}:${src.artifactId}`;
        const artifact = pinnedArtifactsByKey.get(mount);
        check(artifact, 'PAPER_ARTIFACT_NOT_FOUND', `Pinned artifact ${src.artifactId} not loaded`);
        glossariesBySource.set(src, artifact.definitions || {});

        const factMap = new Map();
        for (const af of artifact.facts || []) {
          const fid = af.factId;
          if (!fid) continue;
          check(totalCount < MAX_CLOSURE_FACTS, 'PAPER_CLOSURE_TOO_LARGE',
            `Cross-project closure exceeds ${MAX_CLOSURE_FACTS} facts`);
          const syntheticMd = typeof af.rawMarkdown === 'string' && af.rawMarkdown.trim()
            ? af.rawMarkdown
            : `---\nfact_id: ${fid}\nauthor: ${af.author || 'unknown'}\n---\n## Statement\n${af.statement || ''}\n\n## Proof\n${af.proof || ''}\n`;
          const proofId = artifact.proofManifest?.proofIds?.[fid] ?? af.proofId;
          check((!af.proofId || proofId === af.proofId) && (!af.rawMarkdown || !proofId || selectedProofId(af.rawMarkdown) === proofId),
            'PAPER_SOURCE_PIN_MISMATCH', `Inconsistent proof of ${fid} in ${src.artifactId}`);
          factMap.set(fid, {
            fact_id: fid,
            proofId,
            predecessors: Array.isArray(af.predecessors) ? [...af.predecessors] : [],
            statement: af.statement || '',
            author: af.author || null,
            glossaryIntroduces: af.glossaryIntroduces || {},
            externalRefs: Array.isArray(af.externalRefs) ? af.externalRefs : [],
            markdown: syntheticMd,
          });
          totalCount += 1;
        }
        const ordered = topoOrderProject(factMap, headlineSet);
        for (const item of ordered) {
          const f = item.fact;
          const ref = factRef(mount, f.fact_id, f.proofId);
          nodes.push({
            ref,
            projectId: pid,
            sourceLabel: src.label,
            artifactId: src.artifactId,
            artifactContentHash: src.artifactContentHash,
            factId: f.fact_id,
            proofId: f.proofId,
            statement: f.statement || 'The registered statement was unavailable when this summary was prepared.',
            depth: item.depth,
            dependents: item.dependents,
            isHeadline: item.isHeadline,
            predecessors: f.predecessors.map(p => factRef(mount, p, factMap.get(p).proofId)),
            localPredecessors: f.predecessors,
            glossaryIntroduces: f.glossaryIntroduces || {},
            externalRefs: f.externalRefs || [],
            author: f.author || null,
            markdown: f.markdown,
          });
        }
        continue;
      }

      const gl = await readQuery.glossary({ projectId: pid }).catch(() => ({ glossary: {} }));
      glossariesBySource.set(src, gl?.glossary || {});

      // The first traversal chooses each proof. Subsequent traversals follow only those
      // immutable copies, including their original edges, never the live projection.
      const pins = {};
      const factMap = new Map();
      const frontier = [...src.headlineFactIds];
      while (frontier.length > 0) {
        const fid = frontier.pop();
        if (factMap.has(fid)) continue;
        check(totalCount < MAX_CLOSURE_FACTS, 'PAPER_CLOSURE_TOO_LARGE',
          `Cross-project closure exceeds ${MAX_CLOSURE_FACTS} facts`);
        const pin = src.proofPins?.[fid];
        check(!src.proofPins || pin, 'PAPER_SOURCE_PIN_MISMATCH', `Missing source pin for ${fid}`);
        const canonical = pin?.proofId
          ? await readQuery.archivedProof({ projectId: pid, factId: fid, proofId: pin.proofId })
          : (await readQuery.factGet({ projectId: pid, factId: fid })).fact;
        check(canonical?.fact_id === fid && typeof canonical.markdown === 'string',
          'PAPER_SOURCE_INVALID_FACT', `Invalid source fact ${fid}`);
        const proofId = selectedProofId(canonical.markdown) ?? undefined;
        const sha256 = createHash('sha256').update(canonical.markdown).digest('hex');
        check(!pin || (pin.proofId === proofId && pin.sha256 === sha256),
          'PAPER_SOURCE_PIN_MISMATCH', `Pinned proof of fact ${fid} changed`);
        pins[fid] = { sha256, ...(proofId ? { proofId } : {}) };
        factMap.set(fid, canonical);
        totalCount += 1;
        for (const pred of canonical.predecessors || []) {
          if (!factMap.has(pred)) frontier.push(pred);
        }
      }

      check(!src.proofPins || Object.keys(src.proofPins).length === factMap.size,
        'PAPER_SOURCE_PIN_MISMATCH', `Pinned closure for ${pid} changed`);
      src.proofPins = pins;
      if (!allowInvalidPinned && Object.values(pins).some(pin => pin.proofId)) {
        await readQuery.checkProofPins({ projectId: pid, proofPins: pins });
      }
      const ordered = topoOrderProject(factMap, headlineSet);
      for (const item of ordered) {
        const parsed = parseFactMetadata(item.fact);
        const ref = factRef(pid, parsed.factId, pins[parsed.factId].proofId);
        nodes.push({
          ref,
          projectId: pid,
          sourceLabel: src.label,
          factId: parsed.factId,
          proofId: pins[parsed.factId].proofId,
          statement: parsed.statement,
          depth: item.depth,
          dependents: item.dependents,
          isHeadline: item.isHeadline,
          predecessors: parsed.predecessors.map(p => factRef(pid, p, pins[p].proofId)),
          localPredecessors: parsed.predecessors,
          glossaryIntroduces: parsed.glossaryIntroduces,
          externalRefs: parsed.externalRefs,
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
      glossariesBySource,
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
        ...(n.artifactId ? { artifactId: n.artifactId, artifactContentHash: n.artifactContentHash } : {}),
        factId: n.factId,
        proofId: n.proofId,
        statement: n.statement,
        depth: n.depth,
        dependents: n.dependents,
        isHeadline: n.isHeadline,
        predecessors: n.predecessors,
        glossaryKeys: Object.keys(n.glossaryIntroduces).sort(byStr),
        externalRefCount: n.externalRefs.length,
      })),
    };
  }

  /** Seed NARRATIVE.md from source project RESEARCH_NARRATIVE.md, PROBLEM.md, and headline skeleton. */
  function seedNarrative(closure) {
    const [title, note, source, handoffBlock, guidanceBlock] = templates.P9[3].split('\n\n');
    const blocks = [title, note];
    const heading = source.split('\n{{headlineFactId}}')[0];
    for (const src of closure.sources) {
      const docs = closure.docsByProject.get(src.projectId) || {};
      const headlines = closure.nodes.filter(n => n.projectId === src.projectId
        && n.artifactId === src.artifactId && n.isHeadline);
      blocks.push(substitute(heading, src, 'P9') + '\n'
        + headlines.map(n => `${n.ref}\n${n.statement}`).join('\n\n'));
      const handoffOrProblem = docs.researchNarrative || docs.problem;
      if (handoffOrProblem) blocks.push(substitute(handoffBlock, { handoffOrProblem }, 'P9'));
      if (docs.projectNotes) blocks.push(substitute(guidanceBlock, { guidance: docs.projectNotes }, 'P9'));
    }
    return blocks.join('\n\n') + '\n';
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
      const gl = closure.glossariesBySource.get(src) || {};
      for (const [sym, def] of Object.entries(gl)) {
        addSymbol(sym, def, `${src.label} · ${src.artifactId || src.projectId}`);
      }
    }
    for (const node of closure.nodes) {
      for (const [sym, def] of Object.entries(node.glossaryIntroduces || {})) {
        addSymbol(sym, def, node.ref);
      }
    }

    const definitions = [];
    const conflicts = [];
    for (const symbol of [...symbolMap.keys()].sort(byStr)) {
      const entries = symbolMap.get(symbol);
      const destination = new Set(entries.map(e => e.definition)).size > 1 ? conflicts : definitions;
      for (const { definition, source } of entries) {
        destination.push(`- \`${symbol}\` — ${definition} · ${source}`);
      }
    }
    return renderNotation(definitions, conflicts);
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

  // A lookup lives for one authorized tool call, so batch reads share a single closure.
  function pinnedFactLookup(sources) {
    const mounted = new Map();
    return async (projectId, factId, { artifactId, proofId, ref } = {}) => {
      const matches = [];
      for (const src of sources) {
        if (src.projectId !== projectId || (artifactId && src.artifactId !== artifactId)) continue;
        if (!src.artifactId && !src.proofPins?.[factId]) continue;
        if (!mounted.has(src)) mounted.set(src, computeClosure([src], { allowInvalidPinned: true }));
        const node = (await mounted.get(src)).nodes.find(n => n.factId === factId);
        if (node && (!proofId || node.proofId === proofId)) matches.push(node);
      }
      const [node] = matchingSourceFacts(matches, ref ?? factId);
      if (!node) return null;
      return { fact_id: factId, ref: node.ref, markdown: node.markdown, predecessors: node.localPredecessors,
        ...(node.artifactId && { artifactId: node.artifactId }),
        ...(node.proofId && { proof_id: node.proofId, proofId: node.proofId }) };
    };
  }

  /** Check every pinned dependency, not just the headline facts. */
  async function verifyHeadlineFacts(sources) {
    const normalized = normalizeSources(sources);
    const invalid = [];
    const checked = [];
    for (const src of normalized) {
      if (src.artifactId) {
        try {
          check(proofArtifacts?.get, 'PAPER_ARTIFACT_SERVICE_REQUIRED', 'Pinned artifact service unavailable');
          const { artifact } = await proofArtifacts.get({
            projectId: src.projectId,
            artifactId: src.artifactId,
            refreshValidity: true,
          });
          const closureSet = new Set(
            Array.isArray(artifact.proofManifest?.closureFactIds) && artifact.proofManifest.closureFactIds.length > 0
              ? artifact.proofManifest.closureFactIds
              : (artifact.facts || []).map((f) => f?.factId).filter(Boolean),
          );
          const expectedHeadlines = src.headlineFactIds.length > 0
            ? [...new Set(src.headlineFactIds)]
            : [...(artifact.rootFactIds || [])];
          const outsideHeadlineFactIds = expectedHeadlines.filter((fid) => !closureSet.has(fid));
          let sourceValid = true;
          if (src.artifactContentHash && artifact.contentHash !== src.artifactContentHash) {
            sourceValid = false;
            invalid.push({
              projectId: src.projectId,
              artifactId: src.artifactId,
              ref: `${src.projectId}:${src.artifactId}`,
              code: 'PAPER_ARTIFACT_HASH_MISMATCH',
              message: `Pinned artifact ${src.artifactId} contentHash changed unexpectedly`,
            });
          } else if (artifact.currentValidity?.status !== 'valid') {
            sourceValid = false;
            invalid.push({
              projectId: src.projectId,
              artifactId: src.artifactId,
              ref: `${src.projectId}:${src.artifactId}`,
              code: 'PAPER_PINNED_ARTIFACT_INVALID',
              revokedFactIds: artifact.currentValidity?.revokedFactIds || [],
              revokedProofs: artifact.currentValidity?.revokedProofs || {},
              missingFactIds: artifact.currentValidity?.missingFactIds || [],
              message: artifact.currentValidity?.reason || `Pinned artifact ${src.artifactId} is invalid`,
            });
          }
          if (expectedHeadlines.length === 0) {
            sourceValid = false;
            invalid.push({
              projectId: src.projectId,
              artifactId: src.artifactId,
              ref: `${src.projectId}:${src.artifactId}`,
              code: 'PAPER_HEADLINE_FACTS_REQUIRED',
              message: `Pinned artifact ${src.artifactId} has no headlineFactIds`,
            });
          } else if (outsideHeadlineFactIds.length > 0) {
            sourceValid = false;
            for (const fid of outsideHeadlineFactIds) {
              invalid.push({
                projectId: src.projectId,
                artifactId: src.artifactId,
                factId: fid,
                ref: `${src.projectId}:${fid}`,
                code: 'PAPER_HEADLINE_OUT_OF_ARTIFACT',
                message: `Headline fact ${fid} does not belong to pinned Proof Artifact ${src.artifactId} closure`,
              });
            }
          }
          if (sourceValid) {
            checked.push(`${src.projectId}:${src.artifactId}`);
          }
        } catch (error) {
          invalid.push({
            projectId: src.projectId,
            artifactId: src.artifactId,
            ref: `${src.projectId}:${src.artifactId}`,
            code: error?.code || 'PAPER_ARTIFACT_UNAVAILABLE',
            message: error?.message || `Pinned artifact ${src.artifactId} unavailable`,
          });
        }
        continue;
      }

      try {
        const { sources: [resolved] } = await computeClosure([src]);
        checked.push(...resolved.headlineFactIds.map(fid => `${src.projectId}:${fid}`));
      } catch (error) {
        const validity = error.currentValidity;
        const revokedProofs = validity?.revokedProofs || {};
        const factId = Object.keys(revokedProofs)[0] ?? validity?.revokedFactIds?.[0]
          ?? validity?.missingFactIds?.[0] ?? validity?.tamperedFactIds?.[0]
          ?? error.factId ?? (src.headlineFactIds.length === 1 ? src.headlineFactIds[0] : null);
        invalid.push({
          projectId: src.projectId, factId, ref: factId ? `${src.projectId}:${factId}` : src.projectId,
          revokedProofs,
          code: error?.code || 'FACT_UNAVAILABLE',
          message: error?.message || 'Project proof unavailable',
        });
      }
    }
    return {
      valid: invalid.length === 0,
      checkedCount: checked.length,
      checked,
      invalid,
    };
  }

  /**
   * Phase 4A: Inspect all pinned Proof Artifact bindings for:
   * - live dynamic currentValidity (surfaces revoked dependencies immediately without altering frozen paper)
   * - optional upgrade availability when the source lineage has published a newer valid Artifact,
   *   including a deterministic Diff summary (never silently mutates any paper version!).
   */
  async function inspectPinnedArtifactUpdates(sources) {
    const normalized = normalizeSources(sources);
    const bindings = [];
    for (const src of normalized) {
      if (!src.artifactId) {
        const validity = src.proofPins ? await verifyHeadlineFacts([src]) : null;
        bindings.push({
          projectId: src.projectId,
          label: src.label,
          pinned: Boolean(src.proofPins),
          bindingMode: src.proofPins ? 'project_proofs' : 'legacy_project',
          ...(validity ? { currentValidity: { status: validity.valid ? 'valid' : 'invalid',
            reason: validity.invalid[0]?.message ?? null, revokedProofs: validity.invalid[0]?.revokedProofs || {} } } : {}),
          headlineFactIds: [...src.headlineFactIds],
          upgradeAvailable: false,
        });
        continue;
      }
      if (!proofArtifacts || typeof proofArtifacts.get !== 'function') {
        bindings.push({
          projectId: src.projectId,
          label: src.label,
          pinned: true,
          bindingMode: 'proof_artifact',
          artifactId: src.artifactId,
          artifactFamilyId: src.artifactFamilyId || null,
          artifactContentHash: src.artifactContentHash || null,
          artifactDisplayVersion: src.artifactDisplayVersion || null,
          currentValidity: { status: 'unknown', reason: 'ProofArtifactService unavailable' },
          upgradeAvailable: false,
        });
        continue;
      }
      try {
        const { artifact } = await proofArtifacts.get({
          projectId: src.projectId,
          artifactId: src.artifactId,
          refreshValidity: true,
        });
        const familyId = src.artifactFamilyId || artifact.artifactFamilyId;
        const listed = await proofArtifacts.list({
          projectId: src.projectId,
          artifactFamilyId: familyId,
          refreshValidity: true,
        });
        const familyMeta = listed.families?.[familyId] || null;
        const familyCurrentId = familyMeta?.currentArtifactId || null;
        const candidates = (listed.artifacts || []).filter(a => a.currentValidity?.status === 'valid');
        const latestValid = (familyCurrentId && candidates.find(a => a.artifactId === familyCurrentId))
          || candidates[0]
          || null;

        let upgradeAvailable = false;
        let latestArtifact = null;
        let diffSummary = null;
        if (latestValid && latestValid.artifactId !== artifact.artifactId
          && String(latestValid.createdAt || '') >= String(artifact.createdAt || '')) {
          upgradeAvailable = true;
          latestArtifact = {
            artifactId: latestValid.artifactId,
            displayVersion: latestValid.displayVersion,
            contentHash: latestValid.contentHash,
            factCount: latestValid.factCount,
            maxDepth: latestValid.maxDepth,
            isCanonical: Boolean(latestValid.isCanonical),
            createdAt: latestValid.createdAt,
          };
          const pinnedSet = new Set(artifact.proofManifest?.closureFactIds || []);
          const latestSet = new Set(latestValid.closureFactIds || []);
          const addedFactIds = [...latestSet].filter(id => !pinnedSet.has(id));
          const removedFactIds = [...pinnedSet].filter(id => !latestSet.has(id));
          diffSummary = {
            pinnedFactCount: pinnedSet.size,
            latestFactCount: latestSet.size,
            factCountDelta: latestSet.size - pinnedSet.size,
            addedCount: addedFactIds.length,
            removedCount: removedFactIds.length,
            addedFactIds: addedFactIds.slice(0, 32),
            removedFactIds: removedFactIds.slice(0, 32),
            notice: 'Optional upgrade available. Existing paper versions remain pinned and unmodified until you explicitly start a new paper version.',
          };
        }

        bindings.push({
          projectId: src.projectId,
          label: src.label,
          pinned: true,
          bindingMode: 'proof_artifact',
          artifactId: artifact.artifactId,
          artifactFamilyId: familyId,
          artifactKind: artifact.artifactKind,
          artifactDisplayVersion: artifact.displayVersion,
          artifactContentHash: src.artifactContentHash || artifact.contentHash,
          hashIntact: !src.artifactContentHash || artifact.contentHash === src.artifactContentHash,
          validationSnapshot: artifact.validationSnapshot || null,
          currentValidity: artifact.currentValidity || null,
          upgradeAvailable,
          latestArtifact,
          diffSummary,
        });
      } catch (error) {
        bindings.push({
          projectId: src.projectId,
          label: src.label,
          pinned: true,
          bindingMode: 'proof_artifact',
          artifactId: src.artifactId,
          artifactFamilyId: src.artifactFamilyId || null,
          artifactContentHash: src.artifactContentHash || null,
          currentValidity: {
            status: 'invalid',
            reason: error?.message || error?.code || 'Pinned Proof Artifact unavailable',
          },
          upgradeAvailable: false,
        });
      }
    }
    return bindings;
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
    pinnedFactLookup,
    computeClosure,
    buildSkeleton,
    seedNarrative,
    seedNotation,
    seedReferenceLedger,
    verifyHeadlineFacts,
    inspectPinnedArtifactUpdates,
    initializeFromSources,
  });
}
