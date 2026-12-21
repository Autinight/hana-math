// Pure deterministic Proof Refinement Phase 3A/3B engine:
//   - ReplacementMap validation (Exact / Stronger / Contextual / Incompatible + unconfirmed assumptions guard)
//   - Full union-graph cycle detection (base + candidate + imported + replacement edges)
//   - Pre-merge mathematical integrity validation (closure scope, transitive Forbid, Preserve, V1 rebuild check)
//   - Deterministic Proof Diff & Natural Prune Preview (Cl_{V0}(R_{V0}) \ Cl_{V1}(R_{V1}))
//   - Refinement Graph overlay data for Dashboard visualization (strictly distinguishing Prune from Revoke)

export const REPLACEMENT_RELATIONS = Object.freeze(['exact', 'stronger', 'contextual', 'incompatible']);

const FACT_ID_RE = /^[a-f0-9]{16}$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [null, Object.prototype].includes(Object.getPrototypeOf(v));

function fail(code, message, details = undefined) {
  const err = new Error(message || code);
  err.code = code;
  if (details !== undefined) err.details = details;
  return err;
}

function check(cond, code, message, details = undefined) {
  if (!cond) throw fail(code, message, details);
}

/**
 * Validate and normalize replacementMap entries for V1 Proof Refinement.
 * Rejects 'incompatible' replacements and any unconfirmed new assumptions.
 */
export function normalizeReplacementMap(raw) {
  if (raw === undefined || raw === null) return [];
  check(Array.isArray(raw) && raw.length <= 128,
    'REFINEMENT_INVALID_INPUT', 'replacementMap must be an array of <= 128 entries');
  const out = [];
  const seenPairs = new Set();
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    check(isPlainObject(item), 'REFINEMENT_INVALID_INPUT', `replacementMap[${i}] must be an object`);
    const oldFactId = item.oldFactId;
    const newFactId = item.newFactId;
    const relation = item.relation || 'exact';
    check(typeof oldFactId === 'string' && FACT_ID_RE.test(oldFactId),
      'REFINEMENT_INVALID_INPUT', `replacementMap[${i}].oldFactId must be a 16-hex factId`);
    check(typeof newFactId === 'string' && FACT_ID_RE.test(newFactId),
      'REFINEMENT_INVALID_INPUT', `replacementMap[${i}].newFactId must be a 16-hex factId`);
    check(oldFactId !== newFactId,
      'REFINEMENT_INVALID_INPUT', `replacementMap[${i}] cannot replace a fact with itself`);
    check(REPLACEMENT_RELATIONS.includes(relation),
      'REFINEMENT_INVALID_INPUT', `replacementMap[${i}].relation must be one of ${REPLACEMENT_RELATIONS.join(', ')}`);
    check(relation !== 'incompatible',
      'REFINEMENT_REPLACEMENT_INCOMPATIBLE',
      `Replacement ${oldFactId} -> ${newFactId} is marked incompatible and cannot be merged`,
      { oldFactId, newFactId, relation });

    const newAssumptions = Array.isArray(item.newAssumptions)
      ? item.newAssumptions.map((a) => {
        check(typeof a === 'string' && a.trim().length > 0 && a.length <= 1024,
          'REFINEMENT_INVALID_INPUT', `replacementMap[${i}].newAssumptions entries must be non-empty strings`);
        return a.trim();
      })
      : [];
    const assumptionsConfirmed = item.assumptionsConfirmed === true;
    if (newAssumptions.length > 0 && !assumptionsConfirmed) {
      throw fail(
        'REFINEMENT_UNCONFIRMED_ASSUMPTIONS',
        `Replacement ${oldFactId} -> ${newFactId} introduces ${newAssumptions.length} unconfirmed new assumption(s). Confirm or prove them before merging.`,
        { oldFactId, newFactId, newAssumptions },
      );
    }

    const downstreamRebuiltFactIds = Array.isArray(item.downstreamRebuiltFactIds)
      ? [...new Set(item.downstreamRebuiltFactIds.map((fid) => {
        check(typeof fid === 'string' && FACT_ID_RE.test(fid),
          'REFINEMENT_INVALID_INPUT', `replacementMap[${i}].downstreamRebuiltFactIds must contain 16-hex factIds`);
        return fid;
      }))]
      : [];
    const note = typeof item.note === 'string' ? item.note.trim().slice(0, 2048) : '';
    const pairKey = `${oldFactId}->${newFactId}`;
    if (!seenPairs.has(pairKey)) {
      seenPairs.add(pairKey);
      out.push({
        oldFactId,
        newFactId,
        relation,
        newAssumptions,
        assumptionsConfirmed,
        downstreamRebuiltFactIds,
        note,
      });
    }
  }
  return out;
}

/**
 * Normalize a dependency edge from either convention into a canonical dual-view record:
 *   - Python Core (`proof_artifact.py`): `{ source: predecessor, target: dependent }`
 *   - Internal dependent-first: `{ from: dependent, to: predecessor }`
 * Returns `{ source: predecessor, target: dependent, from: dependent, to: predecessor }` or null.
 */
export function normalizeDependencyEdge(e) {
  if (!e || typeof e !== 'object') return null;
  if (typeof e.source === 'string' && typeof e.target === 'string' && e.source && e.target) {
    return { source: e.source, target: e.target, from: e.target, to: e.source };
  }
  const dependent = e.from ?? e.dependent ?? e.factId;
  const predecessor = e.to ?? e.predecessor;
  if (typeof dependent === 'string' && typeof predecessor === 'string' && dependent && predecessor) {
    return { source: predecessor, target: dependent, from: dependent, to: predecessor };
  }
  return null;
}

/** Collect all deduplicated dependency edges from an artifact/extraction (both `.edges` and `.facts[].predecessors`). */
function collectFactEdges(record) {
  const byKey = new Map();
  const add = (raw) => {
    const norm = normalizeDependencyEdge(raw);
    if (!norm) return;
    const key = `${norm.source}->${norm.target}`;
    if (!byKey.has(key)) byKey.set(key, norm);
  };
  for (const e of record?.edges || []) add(e);
  for (const f of record?.facts || []) {
    const fid = f?.factId ?? f?.id;
    if (typeof fid !== 'string' || !fid) continue;
    for (const pred of f?.predecessors || []) {
      if (typeof pred === 'string' && pred) {
        add({ source: pred, target: fid });
      }
    }
  }
  return [...byKey.values()].sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : (a.target < b.target ? -1 : a.target > b.target ? 1 : 0)));
}

/**
 * Full union-graph cycle detection across base closure edges, candidate closure edges,
 * imported closure edges, and explicit replacement/rebuild edges.
 * Directed edge convention inside DFS: dependent -> predecessor (`from -> to`),
 * plus replacement edges `oldFactId -> newFactId` to catch circular/transitive replacements.
 */
export function detectFullGraphCycles({
  baseEdges = [],
  candidateEdges = [],
  importedEdges = [],
  extraEdges = [],
  replacementMap = [],
} = {}) {
  const adj = new Map();
  const addEdge = (from, to) => {
    if (!from || !to) return;
    if (!adj.has(from)) adj.set(from, new Set());
    adj.get(from).add(to);
  };

  for (const list of [baseEdges, candidateEdges, importedEdges, extraEdges]) {
    for (const raw of list || []) {
      const norm = normalizeDependencyEdge(raw);
      if (norm) addEdge(norm.from, norm.to);
    }
  }
  // If any replacement declares oldFactId -> newFactId AND newFactId transitively depends on oldFactId
  // (e.g. B replaced by N, N depends on C, C depends on B -> B -> N -> C -> B),
  // adding oldFactId -> newFactId catches both direct and multi-hop circular replacements!
  for (const r of replacementMap || []) {
    if (r?.oldFactId && r?.newFactId) {
      addEdge(r.oldFactId, r.newFactId);
    }
  }

  // 0 = unvisited, 1 = visiting, 2 = visited
  const color = new Map();
  const stack = [];
  const stackIdx = new Map();

  function dfs(node) {
    color.set(node, 1);
    stackIdx.set(node, stack.length);
    stack.push(node);

    const neighbors = adj.get(node);
    if (neighbors) {
      for (const next of neighbors) {
        const c = color.get(next) || 0;
        if (c === 1) {
          const cycleStart = stackIdx.get(next);
          const cycle = [...stack.slice(cycleStart), next];
          throw fail(
            'REFINEMENT_DEPENDENCY_CYCLE',
            `Dependency cycle detected across combined proof graph: ${cycle.join(' -> ')}`,
            { cycle },
          );
        }
        if (c === 0) dfs(next);
      }
    }

    stack.pop();
    stackIdx.delete(node);
    color.set(node, 2);
  }

  for (const node of adj.keys()) {
    if ((color.get(node) || 0) === 0) dfs(node);
  }
  return { acyclic: true };
}

/**
 * Validate candidate refinement closure against all Phase 3A mathematical safety invariants:
 * - Candidate closure is non-empty and live-verified (valid)
 * - Every fact in candidate closure belongs to branch allowedFactIds (base ∪ imported ∪ newFacts)
 * - Transitive Forbid check: Cl_{V1}(R_{V1}) ∩ Forbid == ∅
 * - Preserve check: Preserve ⊆ Cl_{V1}(R_{V1})
 * - ReplacementMap validity: every newFactId ∈ Cl_{V1}(R_{V1}), no incompatible / unconfirmed assumptions
 * - Full union-graph acyclicity (base + candidate + imported + replacement edges)
 */
export function validateCandidateClosure({
  baseArtifact,
  candidateExtracted,
  allowedFactIds,
  importedEdges = [],
  scope = {},
  replacementMap = [],
} = {}) {
  const normalizedReplacements = normalizeReplacementMap(replacementMap);
  const candidateClosure = Array.isArray(candidateExtracted?.proofManifest?.closureFactIds)
    ? [...candidateExtracted.proofManifest.closureFactIds]
    : [];
  check(candidateClosure.length > 0, 'REFINEMENT_CANDIDATE_EMPTY', 'Candidate proof closure cannot be empty');
  check(candidateExtracted?.currentValidity?.status === 'valid',
    'REFINEMENT_CANDIDATE_INVALID',
    `Candidate proof closure is not currently valid (${candidateExtracted?.currentValidity?.status || 'unknown'})`,
    { currentValidity: candidateExtracted?.currentValidity ?? null });

  const closureSet = new Set(candidateClosure);
  const allowedSet = new Set(allowedFactIds || []);
  const outOfScope = candidateClosure.filter((fid) => !allowedSet.has(fid));
  check(outOfScope.length === 0,
    'REFINEMENT_CANDIDATE_OUT_OF_SCOPE',
    `Candidate closure contains unimported out-of-branch fact(s): ${outOfScope.join(', ')}. Explicitly import them before merging.`,
    { outOfScopeFactIds: outOfScope });

  // Transitive Forbid check (since candidateClosure is the complete transitive closure Cl_{V1}(R_{V1}),
  // checking intersection with Forbid catches BOTH direct and multi-hop indirect references!)
  const forbidIds = Array.isArray(scope.forbidFactIds) ? scope.forbidFactIds : [];
  const forbiddenInClosure = forbidIds.filter((fid) => closureSet.has(fid));
  check(forbiddenInClosure.length === 0,
    'REFINEMENT_FORBIDDEN_IN_CLOSURE',
    `Candidate closure transitively depends on forbidden fact(s): ${forbiddenInClosure.join(', ')}`,
    { forbiddenFactIds: forbiddenInClosure });

  // Preserve check: all preserved facts must remain inside Cl_{V1}(R_{V1})
  const preserveIds = Array.isArray(scope.preserveFactIds) ? scope.preserveFactIds : [];
  const missingPreserved = preserveIds.filter((fid) => !closureSet.has(fid));
  check(missingPreserved.length === 0,
    'REFINEMENT_PRESERVED_FACT_MISSING',
    `Candidate closure drops preserved fact(s): ${missingPreserved.join(', ')}`,
    { missingPreservedFactIds: missingPreserved });

  // Replacement checks: every declared newFactId must exist in the verified candidate closure
  const unreplacedLeaks = [];
  for (const r of normalizedReplacements) {
    check(closureSet.has(r.newFactId),
      'REFINEMENT_REPLACEMENT_NOT_IN_CLOSURE',
      `Declared replacement newFactId ${r.newFactId} (for ${r.oldFactId}) is not in candidate closure`,
      { oldFactId: r.oldFactId, newFactId: r.newFactId });
    if (closureSet.has(r.oldFactId)) {
      unreplacedLeaks.push({ oldFactId: r.oldFactId, newFactId: r.newFactId });
    }
  }

  // Full union-graph cycle detection (combining both .edges and .facts[].predecessors)
  detectFullGraphCycles({
    baseEdges: collectFactEdges(baseArtifact),
    candidateEdges: collectFactEdges(candidateExtracted),
    importedEdges,
    replacementMap: normalizedReplacements,
  });

  return {
    ok: true,
    replacementMap: normalizedReplacements,
    closureFactIds: candidateClosure,
    warnings: unreplacedLeaks.length > 0
      ? unreplacedLeaks.map((u) => `Replaced fact ${u.oldFactId} is still referenced by another node in the candidate closure; rebuild remaining downstream dependents if full elimination is desired.`)
      : [],
  };
}

function externalRefKey(ref) {
  if (!ref || typeof ref !== 'object') return String(ref ?? '');
  if (typeof ref.key === 'string' && ref.key.trim()) return `key:${ref.key.trim()}`;
  if (typeof ref.arxiv_id === 'string' && ref.arxiv_id.trim()) return `arxiv:${ref.arxiv_id.trim()}`;
  if (typeof ref.doi === 'string' && ref.doi.trim()) return `doi:${ref.doi.trim()}`;
  if (typeof ref.title === 'string' && ref.title.trim()) return `title:${ref.title.trim().toLowerCase()}`;
  return JSON.stringify(ref);
}

/**
 * Compute deterministic Proof Diff & Natural Prune Preview between base Artifact V0
 * and verified candidate closure V1 = Cl_{V1}(R_{V1}).
 *
 * Strictly preserves Main's qualitative commentary separately (never collapses into a single auto score).
 * Strictly distinguishes natural pruning (Prune: fact exited new closure, still verified & preserved)
 * from revocation (Revoke: mathematical error invalidating a fact).
 */
export function computeProofDiff({
  baseArtifact,
  candidateExtracted,
  replacementMap = [],
  scope = {},
  commentary = null,
} = {}) {
  const normalizedReplacements = normalizeReplacementMap(replacementMap);
  const baseClosure = Array.isArray(baseArtifact?.proofManifest?.closureFactIds)
    ? [...baseArtifact.proofManifest.closureFactIds]
    : [];
  const candidateClosure = Array.isArray(candidateExtracted?.proofManifest?.closureFactIds)
    ? [...candidateExtracted.proofManifest.closureFactIds]
    : [];

  const baseSet = new Set(baseClosure);
  const candSet = new Set(candidateClosure);
  const baseFactMap = new Map((baseArtifact?.facts || []).map((f) => [f.factId, f]));
  const candFactMap = new Map((candidateExtracted?.facts || []).map((f) => [f.factId, f]));

  const replacedOldSet = new Set(normalizedReplacements.map((r) => r.oldFactId));
  const replacedNewSet = new Set(normalizedReplacements.map((r) => r.newFactId));
  const forbidSet = new Set(Array.isArray(scope?.forbidFactIds) ? scope.forbidFactIds : []);

  // Natural Prune set P = Cl_{V0}(R_{V0}) \ Cl_{V1}(R_{V1})
  const prunedIds = baseClosure.filter((fid) => !candSet.has(fid));
  const addedIds = candidateClosure.filter((fid) => !baseSet.has(fid));

  const retained = [];
  const rewritten = [];
  const rewired = [];
  for (const fid of candidateClosure) {
    if (!baseSet.has(fid)) continue;
    const oldF = baseFactMap.get(fid);
    const newF = candFactMap.get(fid);
    const oldPreds = [...(oldF?.predecessors || [])].sort();
    const newPreds = [...(newF?.predecessors || [])].sort();
    const samePreds = oldPreds.length === newPreds.length && oldPreds.every((p, idx) => p === newPreds[idx]);
    const oldProofId = oldF?.proofId ?? baseArtifact.proofManifest.proofIds?.[fid];
    const newProofId = newF?.proofId ?? candidateExtracted.proofManifest.proofIds?.[fid];
    const changedProof = oldProofId !== newProofId || (typeof oldF?.proof === 'string'
      && typeof newF?.proof === 'string' && oldF.proof !== newF.proof);
    if (samePreds) {
      const group = changedProof ? rewritten : retained;
      group.push({
        ...(changedProof ? { oldProofId, newProofId } : {}),
        factId: fid,
        statement: newF?.statement || oldF?.statement || '',
        predecessors: newF?.predecessors || [],
      });
    } else {
      rewired.push({
        factId: fid,
        statement: newF?.statement || oldF?.statement || '',
        oldPredecessors: oldF?.predecessors || [],
        newPredecessors: newF?.predecessors || [],
      });
    }
  }

  // Also flag newly built downstream facts explicitly marked as downstreamRebuiltFactIds
  const rebuiltDownstreamSet = new Set();
  for (const r of normalizedReplacements) {
    for (const df of r.downstreamRebuiltFactIds || []) {
      if (candSet.has(df)) rebuiltDownstreamSet.add(df);
    }
  }
  for (const df of rebuiltDownstreamSet) {
    if (!rewired.some((x) => x.factId === df)) {
      const f = candFactMap.get(df);
      rewired.push({
        factId: df,
        statement: f?.statement || '',
        oldPredecessors: [],
        newPredecessors: f?.predecessors || [],
        rebuiltDownstream: true,
      });
    }
  }

  const added = addedIds.map((fid) => {
    const f = candFactMap.get(fid);
    return {
      factId: fid,
      statement: f?.statement || '',
      predecessors: f?.predecessors || [],
      isReplacement: replacedNewSet.has(fid),
      rebuiltDownstream: rebuiltDownstreamSet.has(fid),
    };
  });

  const removed = prunedIds.map((fid) => {
    const f = baseFactMap.get(fid);
    return {
      factId: fid,
      statement: f?.statement || '',
      predecessors: f?.predecessors || [],
      wasReplaced: replacedOldSet.has(fid),
      preservedInHistory: true,
      isRevoked: false,
    };
  });

  const replaced = normalizedReplacements.map((r) => ({
    oldFactId: r.oldFactId,
    oldStatement: baseFactMap.get(r.oldFactId)?.statement || '',
    newFactId: r.newFactId,
    newStatement: candFactMap.get(r.newFactId)?.statement || '',
    relation: r.relation,
    downstreamRebuiltFactIds: [...r.downstreamRebuiltFactIds],
    note: r.note,
  }));

  const strengthened = replaced.filter((r) => r.relation === 'stronger');
  const weakened = replaced.filter((r) => r.relation === 'contextual');
  const newAssumptions = normalizedReplacements.flatMap((r) =>
    r.newAssumptions.map((assumption) => ({
      oldFactId: r.oldFactId,
      newFactId: r.newFactId,
      assumption,
      confirmed: r.assumptionsConfirmed,
    })),
  );

  // External dependency diff
  const baseRefs = Array.isArray(baseArtifact?.externalRefs) ? baseArtifact.externalRefs : [];
  const candRefs = Array.isArray(candidateExtracted?.externalRefs) ? candidateExtracted.externalRefs : [];
  const baseRefMap = new Map(baseRefs.map((r) => [externalRefKey(r), r]));
  const candRefMap = new Map(candRefs.map((r) => [externalRefKey(r), r]));
  const extAdded = [];
  const extRemoved = [];
  const extRetained = [];
  for (const [k, ref] of candRefMap) {
    if (baseRefMap.has(k)) extRetained.push(ref);
    else extAdded.push(ref);
  }
  for (const [k, ref] of baseRefMap) {
    if (!candRefMap.has(k)) extRemoved.push(ref);
  }

  const baseMaxDepth = Number.isSafeInteger(baseArtifact?.proofManifest?.maxDepth)
    ? baseArtifact.proofManifest.maxDepth : 0;
  const candidateMaxDepth = Number.isSafeInteger(candidateExtracted?.proofManifest?.maxDepth)
    ? candidateExtracted.proofManifest.maxDepth : 0;

  const metrics = {
    baseFactCount: baseClosure.length,
    candidateFactCount: candidateClosure.length,
    factDelta: candidateClosure.length - baseClosure.length,
    baseMaxDepth,
    candidateMaxDepth,
    depthDelta: candidateMaxDepth - baseMaxDepth,
    baseExternalRefCount: baseRefs.length,
    candidateExternalRefCount: candRefs.length,
    externalRefDelta: candRefs.length - baseRefs.length,
    addedCount: added.length,
    prunedCount: removed.length,
    replacedCount: replaced.length,
    retainedCount: retained.length,
    rewrittenCount: rewritten.length,
    rewiredCount: rewired.length,
  };

  // Refinement Graph overlay (nodes + edges across Cl_{V0} ∪ Cl_{V1})
  const unionFactIds = [...new Set([...baseClosure, ...candidateClosure])];
  const rewrittenSet = new Set(rewritten.map(x => x.factId));
  const rewiredSet = new Set(rewired.map((x) => x.factId));
  const graphNodes = unionFactIds.map((fid) => {
    const inBase = baseSet.has(fid);
    const inCand = candSet.has(fid);
    const f = candFactMap.get(fid) || baseFactMap.get(fid);
    let diffRole = 'retained';
    if (!inBase && inCand) diffRole = replacedNewSet.has(fid) ? 'replaced' : 'added';
    else if (inBase && !inCand) diffRole = 'pruned';
    else if (rewiredSet.has(fid)) diffRole = 'rewired';
    else if (rewrittenSet.has(fid)) diffRole = 'rewritten';
    return {
      factId: fid,
      statement: f?.statement || '',
      depth: f?.depth ?? 0,
      inBase,
      inCandidate: inCand,
      diffRole,
      forbidden: forbidSet.has(fid),
      isBaseRoot: (baseArtifact?.rootFactIds || []).includes(fid),
      isCandidateRoot: (candidateExtracted?.rootFactIds || []).includes(fid),
    };
  });

  const edgeKey = (e) => `${e.source}->${e.target}`;
  const baseEdgesNorm = collectFactEdges(baseArtifact);
  const candEdgesNorm = collectFactEdges(candidateExtracted);
  const baseEdgeMap = new Map(baseEdgesNorm.map((e) => [edgeKey(e), e]));
  const candEdgeMap = new Map(candEdgesNorm.map((e) => [edgeKey(e), e]));
  const graphEdges = [];
  for (const [k, e] of candEdgeMap) {
    graphEdges.push({
      source: e.source,
      target: e.target,
      from: e.from,
      to: e.to,
      diffRole: baseEdgeMap.has(k) ? 'retained' : 'added',
    });
  }
  for (const [k, e] of baseEdgeMap) {
    if (!candEdgeMap.has(k)) {
      graphEdges.push({
        source: e.source,
        target: e.target,
        from: e.from,
        to: e.to,
        diffRole: 'pruned',
      });
    }
  }
  for (const r of normalizedReplacements) {
    graphEdges.push({
      source: r.oldFactId,
      target: r.newFactId,
      from: r.oldFactId,
      to: r.newFactId,
      diffRole: 'replacement',
      relation: r.relation,
    });
  }

  return {
    schemaVersion: 1,
    baseArtifactId: baseArtifact?.artifactId ?? null,
    baseDisplayVersion: baseArtifact?.displayVersion ?? null,
    baseContentHash: baseArtifact?.contentHash ?? null,
    candidateRootFactIds: [...(candidateExtracted?.rootFactIds || [])],
    candidateClosureFactIds: candidateClosure,
    candidateContentHash: candidateExtracted?.contentHash ?? null,
    prunePreview: {
      prunedFactIds: prunedIds,
      prunedCount: prunedIds.length,
      preservedInHistory: true,
      isRevocation: false,
      notice: 'Naturally exited from the new proof closure Cl_{V1}(R_{V1}). All exited facts remain valid in the Fact Graph and accessible in historical Proof Artifacts (Prune is NOT Revoke).',
    },
    structural: {
      added,
      removed,
      replaced,
      retained,
      rewritten,
      rewired,
      strengthened,
      weakened,
      newAssumptions,
      externalDependencies: {
        added: extAdded,
        removed: extRemoved,
        retained: extRetained,
      },
    },
    metrics,
    commentary: typeof commentary === 'string' && commentary.trim() ? commentary.trim() : null,
    graphOverlay: {
      nodes: graphNodes,
      edges: graphEdges,
    },
  };
}
