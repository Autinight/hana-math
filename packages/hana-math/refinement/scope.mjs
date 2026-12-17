import { readClosureFacts } from '../proof-artifact-service.mjs';
import { factSections } from '../fact-sections.mjs';
import { contextId } from '../context-service.mjs';
import {
  FACT_ID_RE,
  ORIGINAL_PROJECT_READONLY_AUTHORITY,
  isPlainObject,
  fail,
  check,
  cleanText,
  normalizeFactIdList,
  summarizeBranch,
} from './primitives.mjs';

/** Compute transitive predecessors for a set of seed factIds given a factId -> predecessors[] adjacency map. */
function collectAncestors(seedIds, predsByFactId) {
  const visited = new Set();
  const stack = [...seedIds];
  while (stack.length > 0) {
    const id = stack.pop();
    const preds = predsByFactId.get(id) || [];
    for (const p of preds) {
      if (!visited.has(p)) {
        visited.add(p);
        stack.push(p);
      }
    }
  }
  return visited;
}

/**
 * Pure pre-start validator for refinement scope constraints (Start/Target/Preserve/Allow/Forbid/Prefer/Avoid).
 * Detects:
 *   1) Direct conflicts: any fact in Forbid ∩ (Start ∪ Target ∪ Preserve ∪ Allow)
 *   2) Out-of-scope references: any fact in Start/Target/Preserve/Allow outside branch allowedFactIds
 *   3) Transitive conflicts: any fact in Forbid that is a transitive predecessor of Start or Preserve
 *   4) Method conflicts: any method in Prefer ∩ Avoid (case-insensitive)
 */
export function validateScopeConstraints(scope, { allowedFactIds, predsByFactId = new Map() } = {}) {
  const allowedSet = new Set(allowedFactIds || []);
  const start = scope.startFactIds || [];
  const target = scope.targetFactIds || [];
  const preserve = scope.preserveFactIds || [];
  const allow = scope.allowFactIds || [];
  const forbid = scope.forbidFactIds || [];
  const forbidSet = new Set(forbid);

  const positiveGroups = [
    ['startFactIds', start],
    ['targetFactIds', target],
    ['preserveFactIds', preserve],
    ['allowFactIds', allow],
  ];

  // 1) Direct conflicts with Forbid
  for (const [field, ids] of positiveGroups) {
    const overlap = ids.filter((id) => forbidSet.has(id));
    if (overlap.length > 0) {
      throw fail('REFINEMENT_SCOPE_CONFLICT',
        `Scope conflict: ${field} overlaps with forbidFactIds (${overlap.join(', ')})`,
        { field, conflictFactIds: overlap });
    }
  }

  // 2) Out-of-branch-closure facts in positive constraints
  for (const [field, ids] of positiveGroups) {
    const outside = ids.filter((id) => !allowedSet.has(id));
    if (outside.length > 0) {
      throw fail('REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE',
        `Scope ${field} references fact(s) outside branch closure (${outside.join(', ')}). Explicitly import them first via importProjectFacts.`,
        { field, outsideFactIds: outside });
    }
  }

  // 3) Transitive conflict: forbidding a transitive predecessor of Start or Preserve
  if (forbidSet.size > 0 && predsByFactId instanceof Map && predsByFactId.size > 0) {
    const anchored = [...new Set([...start, ...preserve])];
    if (anchored.length > 0) {
      const requiredAncestors = collectAncestors(anchored, predsByFactId);
      const transConflicts = forbid.filter((id) => requiredAncestors.has(id));
      if (transConflicts.length > 0) {
        throw fail('REFINEMENT_SCOPE_TRANSITIVE_CONFLICT',
          `Transitive scope conflict: forbidFactIds (${transConflicts.join(', ')}) are transitive predecessors of startFactIds/preserveFactIds.`,
          { conflictFactIds: transConflicts });
      }
    }
  }

  // 4) Method conflicts
  const avoidLower = new Set((scope.excludedMethods || []).map((m) => m.toLowerCase()));
  const methodOverlap = (scope.preferredMethods || []).filter((m) => avoidLower.has(m.toLowerCase()));
  if (methodOverlap.length > 0) {
    throw fail('REFINEMENT_SCOPE_METHOD_CONFLICT',
      `Method conflict: preferredMethods overlaps with excludedMethods (${methodOverlap.join(', ')})`,
      { conflictMethods: methodOverlap });
  }

  return { ok: true };
}

/** Compute the effective Branch scope (allowedFactIds = baseClosure ∪ importedFactIds ∪ newFactIds). */
export function computeBranchAllowedFactIds(branch) {
  const out = [];
  const seen = new Set();
  for (const list of [branch.baseClosureFactIds, branch.importedFactIds, branch.newFactIds]) {
    for (const id of Array.isArray(list) ? list : []) {
      if (FACT_ID_RE.test(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

/** Build factId -> predecessors[] map from baseline artifact + branch imported/new facts. */
export function buildBranchPredsMap(artifact, branch) {
  const map = new Map();
  for (const f of artifact.facts || []) {
    map.set(f.factId, Array.isArray(f.predecessors) ? [...f.predecessors] : []);
  }
  for (const entry of branch.importedFactRecords || []) {
    if (!map.has(entry.factId)) {
      map.set(entry.factId, Array.isArray(entry.predecessors) ? [...entry.predecessors] : []);
    }
  }
  for (const entry of branch.newFactRecords || []) {
    map.set(entry.factId, Array.isArray(entry.predecessors) ? [...entry.predecessors] : []);
  }
  return map;
}

/** Build factId -> fact record map for L0-L3 layered context generation. */
function buildBranchFactsMap(artifact, branch) {
  const map = new Map();
  for (const f of artifact.facts || []) map.set(f.factId, f);
  for (const f of branch.importedFactRecords || []) if (!map.has(f.factId)) map.set(f.factId, f);
  for (const f of branch.newFactRecords || []) map.set(f.factId, f);
  return map;
}

export function validateTaskScope(scope, artifact, branch) {
  if (scope.targetFactIds.length === 0) scope.targetFactIds = [...branch.baseRootFactIds];
  validateScopeConstraints(scope, {
    allowedFactIds: computeBranchAllowedFactIds(branch),
    predsByFactId: buildBranchPredsMap(artifact, branch),
  });
}

export function buildEffectiveCoreScope(branch, task) {
  const allowedFactIds = computeBranchAllowedFactIds(branch);
  const forbiddenFactIds = task?.scope?.forbidFactIds ? [...task.scope.forbidFactIds] : [];
  const forbiddenSet = new Set(forbiddenFactIds);
  // Allowed for reading/citation excludes forbidden facts at submission boundary
  return {
    branchId: branch.branchId,
    taskId: task?.taskId ?? null,
    allowedFactIds,
    permittedPremiseFactIds: allowedFactIds.filter((id) => !forbiddenSet.has(id)),
    forbiddenFactIds,
    startFactIds: task?.scope?.startFactIds ? [...task.scope.startFactIds] : [],
    targetFactIds: task?.scope?.targetFactIds ? [...task.scope.targetFactIds] : [...branch.baseRootFactIds],
    preserveFactIds: task?.scope?.preserveFactIds ? [...task.scope.preserveFactIds] : [],
  };
}

export function buildImportedEdges(branch) {
  const edges = [];
  for (const f of branch.importedFactRecords || []) {
    for (const p of f.predecessors || []) {
      edges.push({ from: f.factId, to: p });
    }
  }
  for (const f of branch.newFactRecords || []) {
    for (const p of f.predecessors || []) {
      edges.push({ from: f.factId, to: p });
    }
  }
  return edges;
}

export function createRefinementScope({
  assertOpen,
  withProjectLock,
  assertProjectNotSuperseded,
  readIndex,
  readBranch,
  saveBranch,
  readTask,
  saveTask,
  saveIndex,
  proofArtifacts,
  invokeCore,
  hasCoreAdapter,
  resolveProjectState,
  emitScopeUpdate,
}) {
  /**
   * Explicitly import verified fact(s) from the original Research Project into a Refinement Branch.
   * Automatically pulls their full transitive predecessor closure via Python Core proof_artifact_extract
   * so imported facts are mathematically closed and verified (unverified memory can NEVER be imported).
   */
  async function importProjectFacts(input = {}) {
    assertOpen();
    check(isPlainObject(input), 'REFINEMENT_INVALID_INPUT', 'Input must be a plain object');
    const projectId = contextId(input.projectId);
    await assertProjectNotSuperseded(projectId);
    const branchId = input.branchId;
    const factIds = normalizeFactIdList(input.factIds, 'factIds', { required: true });
    const reason = cleanText(input.reason, 2048, 'REFINEMENT_INVALID_INPUT') || 'Explicit import from original project Fact Graph';
    const actor = cleanText(input.actor ?? input.importedBy, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'main';
    check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is required to import verified facts');

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const branch = await readBranch(projectId, branchId);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);

      if (input.taskId) check(branch.taskIds.includes(input.taskId), 'REFINEMENT_BRANCH_SCOPE_DENIED');
      const targetTaskId = input.taskId ?? (branch.taskIds.includes(idx.activeTaskId) ? idx.activeTaskId : null);
      // Extract full verified transitive closure for requested facts via Python Core.
      // Any missing, revoked, tampered, or cyclic fact is rejected deterministically by Core.
      const extracted = await invokeCore(projectId, 'proof_artifact_extract', {
        rootFactIds: factIds,
        artifactKind: 'independent_result',
        targetStatement: `Explicit branch import into ${branchId}`,
      });
      check(isPlainObject(extracted) && isPlainObject(extracted.proofManifest) && Array.isArray(extracted.facts),
        'REFINEMENT_CORE_INVALID', 'Invalid response from proof_artifact_extract during import');

      const existingAllowed = new Set(computeBranchAllowedFactIds(branch));
      const importedSet = new Set(branch.importedFactIds);
      const recordById = new Map((branch.importedFactRecords || []).map((f) => [f.factId, f]));
      const newlyAddedFactIds = [];

      const facts = await readClosureFacts(projectId, extracted, invokeCore);
      for (const f of facts) {
        if (!existingAllowed.has(f.factId)) {
          newlyAddedFactIds.push(f.factId);
          existingAllowed.add(f.factId);
        }
        if (!branch.baseClosureFactIds.includes(f.factId) && !importedSet.has(f.factId)) {
          importedSet.add(f.factId);
          branch.importedFactIds.push(f.factId);
        }
        if (!recordById.has(f.factId)) {
          recordById.set(f.factId, f);
          branch.importedFactRecords.push(f);
        }
      }

      const now = new Date().toISOString();
      branch.importedClosures.push({
        requestedFactIds: factIds,
        closureFactIds: [...extracted.proofManifest.closureFactIds],
        newlyAddedFactIds,
        reason,
        actor,
        importedAt: now,
      });

      await saveBranch(projectId, branch);
      idx.branches[branchId] = summarizeBranch(branch);
      if (targetTaskId && newlyAddedFactIds.length) {
        const task = await readTask(projectId, targetTaskId);
        task.metrics.importedFactsCount = (task.metrics.importedFactsCount || 0) + newlyAddedFactIds.length;
        await saveTask(projectId, task);
      }
      await saveIndex(projectId, idx);
      const nextAllowed = computeBranchAllowedFactIds(branch);
      emitScopeUpdate(projectId, branchId, nextAllowed);

      return {
        branchId,
        requestedFactIds: factIds,
        importedClosureFactIds: [...extracted.proofManifest.closureFactIds],
        newlyAddedFactIds,
        allowedFactIds: nextAllowed,
      };
    });
  }

  /** Record a newly Verifier-accepted Fact into the Refinement Branch (never mutates baseline Artifact or Canonical Pointer). */
  async function recordBranchFact({ projectId: rawProjectId, branchId, taskId = null, fact = null, factId = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    let resolvedFact = fact;
    if (!resolvedFact && typeof factId === 'string' && FACT_ID_RE.test(factId)) {
      const fetched = await invokeCore(projectId, 'fact_get', { fact_id: factId });
      const md = typeof fetched?.markdown === 'string' ? fetched.markdown : '';
      check(fetched?.fact_id === factId, 'REFINEMENT_INVALID_INPUT', 'Mismatched verified Fact.');
      resolvedFact = {
        factId,
        ...factSections(md, factId),
        predecessors: Array.isArray(fetched?.predecessors) ? [...fetched.predecessors] : [],
        author: /^author:[ \t]*(.+)$/m.exec(md.slice(0, md.indexOf('\n---\n')))?.[1]?.trim() || 'worker',
      };
    }
    check(isPlainObject(resolvedFact) && typeof resolvedFact.factId === 'string' && FACT_ID_RE.test(resolvedFact.factId),
      'REFINEMENT_INVALID_INPUT', 'Valid verified fact object with factId is required');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const branch = await readBranch(projectId, branchId);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
      if (taskId) check(branch.taskIds.includes(taskId), 'REFINEMENT_BRANCH_SCOPE_DENIED');
      if (!branch.newFactIds.includes(resolvedFact.factId)) {
        branch.newFactIds.push(resolvedFact.factId);
        branch.newFactRecords.push({
          factId: resolvedFact.factId,
          statement: String(resolvedFact.statement || ''),
          proof: String(resolvedFact.proof || ''),
          intuition: String(resolvedFact.intuition || ''),
          predecessors: Array.isArray(resolvedFact.predecessors) ? [...resolvedFact.predecessors] : [],
          author: String(resolvedFact.author || 'worker'),
          sha256: typeof resolvedFact.sha256 === 'string' ? resolvedFact.sha256 : null,
          recordedAt: new Date().toISOString(),
        });
        await saveBranch(projectId, branch);
        idx.branches[branchId] = summarizeBranch(branch);
        if (taskId) {
          const task = await readTask(projectId, taskId);
          task.metrics.newFactsAdded = (task.metrics.newFactsAdded || 0) + 1;
          task.metrics.verificationsRun = (task.metrics.verificationsRun || 0) + 1;
          await saveTask(projectId, task);
        }
        await saveIndex(projectId, idx);
      }
      const nextAllowed = computeBranchAllowedFactIds(branch);
      emitScopeUpdate(projectId, branchId, nextAllowed);
      return {
        branchId,
        factId: resolvedFact.factId,
        newFactIds: [...branch.newFactIds],
        allowedFactIds: nextAllowed,
      };
    });
  }

  /**
   * Read layered local context (L0-L4) for a Refinement Branch/Task without loading full project noise.
   * - L0: Objective, original problem assumptions, target statement, scope constraints
   * - L1: Direct predecessors of targetFactIds & downstream interface (statements + IDs only, no proof bodies)
   * - L2: Full proof bodies of local subgraph (Start..Target + newly added branch facts)
   * - L3: Extended closure facts + branch-local isolated memory + prior handoffs
   * - L4: On-demand read-only search in original Research Project (facts or non-canonical memory)
   */
  async function readContextLayer({ projectId: rawProjectId, branchId, taskId = null, level = 'L0', query = null, limit = 10, searchKind = 'facts', cursor, continuation = false } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const normLevel = String(level || 'L0').toUpperCase();
    check(['L0', 'L1', 'L2', 'L3', 'L4'].includes(normLevel),
      'REFINEMENT_INVALID_INPUT', 'level must be L0, L1, L2, L3, or L4');

    const branch = await readBranch(projectId, branchId);
    const task = taskId ? await readTask(projectId, taskId) : null;
    if (task) check(task.branchId === branchId, 'REFINEMENT_INVALID_INPUT', 'taskId does not belong to branchId');

    if (normLevel === 'L4') {
      const terms = cleanText(query, 512, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
      check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 50 && ['facts', 'memory'].includes(searchKind),
        'REFINEMENT_INVALID_INPUT', 'Search facts or memory with a limit of 1 to 50.');
      check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is unavailable for L4 lookup');
      const facts = searchKind === 'facts';
      const request = { query: terms, ...(facts ? { limit } : { limit_per_kind: Math.min(limit, 10) }),
        ...(cursor && { cursor }) };
      const raw = await invokeCore(projectId, facts ? 'fact_search' : 'gm_search', request);
      const { complete, version, hasMore, nextCursor, fragment, ...body } = raw;
      const page = { level: 'L4', projectId, branchId, searchKind, query: terms,
        ...(complete === false && { complete, version, hasMore, nextCursor, ...(fragment && { fragment }) }) };
      if (!facts) return { ...page, authority: 'original-project-non-canonical-memory', results: body,
        warning: 'Working notes from the original project are not verified premises.' };
      const allowed = new Set(computeBranchAllowedFactIds(branch));
      const results = Array.isArray(raw) ? raw : raw.results;
      check(Array.isArray(results), 'REFINEMENT_CORE_INVALID', 'Missing Fact search results.');
      if (fragment) page.fragment = { ...fragment, inBranchScope: allowed.has(fragment.id) };
      return { ...page, authority: ORIGINAL_PROJECT_READONLY_AUTHORITY,
        warning: 'Use import_facts before citing results outside this branch as predecessors.',
        results: results.map(item => ({ ...item, inBranchScope: allowed.has(item.fact_id || item.factId) })) };
    }

    const { artifact } = await proofArtifacts.get({
      projectId,
      artifactId: branch.baseArtifactId,
      refreshValidity: false,
    });
    const factsById = buildBranchFactsMap(artifact, branch);
    const predsByFactId = buildBranchPredsMap(artifact, branch);
    const targetIds = task?.scope?.targetFactIds?.length ? task.scope.targetFactIds : branch.baseRootFactIds;
    const startIds = task?.scope?.startFactIds || [];
    const forbidSet = new Set(task?.scope?.forbidFactIds || []);

    const recordReadCount = async (count) => {
      if (!task || continuation || count <= 0) return;
      if (typeof resolveProjectState === 'function') {
        const info = await resolveProjectState(projectId).catch(() => null);
        if (info?.isSuperseded === true) return;
      }
      await withProjectLock(projectId, async () => {
        const fresh = await readTask(projectId, task.taskId);
        fresh.metrics.factsRead = (fresh.metrics.factsRead || 0) + count;
        await saveTask(projectId, fresh);
      }).catch(() => {});
    };

    if (normLevel === 'L0') {
      return {
        level: 'L0',
        projectId,
        branchId,
        taskId: task?.taskId ?? null,
        baseArtifactId: branch.baseArtifactId,
        targetStatement: artifact.targetStatement,
        objective: task?.objective || branch.objective,
        taskType: task?.type || null,
        problemText: artifact.problemText || null,
        definitions: artifact.definitions || {},
        scope: task?.scope || {
          startFactIds: [],
          targetFactIds: [...branch.baseRootFactIds],
          preserveFactIds: [],
          allowFactIds: [],
          forbidFactIds: [],
          preferredMethods: [],
          excludedMethods: [],
        },
        closureStats: {
          baseFactCount: branch.baseClosureFactIds.length,
          importedFactCount: branch.importedFactIds.length,
          newFactCount: branch.newFactIds.length,
          maxDepth: artifact.proofManifest?.maxDepth ?? 0,
        },
      };
    }

    if (normLevel === 'L1') {
      const targetFacts = [];
      const directPredIds = new Set();
      const downstreamInterface = [];
      const targetSet = new Set(targetIds);

      for (const tid of targetIds) {
        const f = factsById.get(tid);
        if (f) {
          targetFacts.push({ factId: f.factId, statement: f.statement, predecessors: f.predecessors || [], depth: f.depth ?? 0 });
          for (const p of f.predecessors || []) directPredIds.add(p);
        }
      }
      // Find any closure facts that directly cite any targetFactId (downstream interface!)
      for (const f of factsById.values()) {
        if (targetSet.has(f.factId)) continue;
        const usedTargets = (f.predecessors || []).filter((p) => targetSet.has(p));
        if (usedTargets.length > 0) {
          downstreamInterface.push({
            factId: f.factId,
            statement: f.statement,
            usesTargetFactIds: usedTargets,
          });
        }
      }
      const directPredecessors = [...directPredIds].map((pid) => {
        const f = factsById.get(pid);
        return f ? { factId: f.factId, statement: f.statement, predecessors: f.predecessors || [], forbidden: forbidSet.has(pid) } : { factId: pid, missing: true };
      });
      await recordReadCount(targetFacts.length + directPredecessors.length + downstreamInterface.length);
      return {
        level: 'L1',
        projectId,
        branchId,
        taskId: task?.taskId ?? null,
        targetFacts,
        directPredecessors,
        downstreamInterface,
      };
    }

    if (normLevel === 'L2') {
      // Local subgraph between Start (if specified) and Target, plus branch new facts.
      const targetAncestors = collectAncestors(targetIds, predsByFactId);
      const startAncestors = startIds.length ? collectAncestors(startIds, predsByFactId) : new Set();
      const localIds = new Set([...targetIds, ...startIds, ...branch.newFactIds]);
      for (const id of targetAncestors) {
        if (startIds.length === 0 || !startAncestors.has(id)) localIds.add(id);
      }
      const localFacts = [...localIds]
        .filter((id) => factsById.has(id))
        .map((id) => {
          const f = factsById.get(id);
          return {
            factId: f.factId,
            statement: f.statement,
            proof: f.proof || '',
            predecessors: f.predecessors || [],
            forbidden: forbidSet.has(id),
            isNewInBranch: branch.newFactIds.includes(id),
          };
        });
      await recordReadCount(localFacts.length);
      return {
        level: 'L2',
        projectId,
        branchId,
        taskId: task?.taskId ?? null,
        facts: localFacts,
      };
    }

    if (normLevel === 'L3') {
      const allClosureFacts = [...factsById.values()].map((f) => ({
        factId: f.factId,
        statement: f.statement,
        proof: f.proof || '',
        predecessors: f.predecessors || [],
        depth: f.depth ?? 0,
        forbidden: forbidSet.has(f.factId),
        origin: branch.newFactIds.includes(f.factId)
          ? 'branch-new'
          : branch.importedFactIds.includes(f.factId)
            ? 'imported'
            : 'baseline-closure',
      }));
      await recordReadCount(allClosureFacts.length);
      const priorHandoffs = [], unavailableTaskIds = [];
      for (const tid of branch.taskIds) {
        try {
          const t = await readTask(projectId, tid);
          if (t.handoff) priorHandoffs.push({ taskId: t.taskId, status: t.status, handoff: t.handoff, updatedAt: t.updatedAt });
        } catch { unavailableTaskIds.push(tid); }
      }
      return {
        level: 'L3',
        projectId,
        branchId,
        taskId: task?.taskId ?? null,
        facts: allClosureFacts,
        localMemory: structuredClone(branch.localMemory || []),
        importedClosures: structuredClone(branch.importedClosures || []),
        priorHandoffs,
        ...(unavailableTaskIds.length && { unavailableTaskIds, partial: true }),
      };
    }
  }

  return Object.freeze({
    importProjectFacts,
    recordBranchFact,
    readContextLayer,
  });
}
