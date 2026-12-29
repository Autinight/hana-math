import path from 'node:path';
import { createContextStore, contextId } from './context-service.mjs';
import { createProjectCorePool } from './project-core-access.mjs';
import { queryListItems } from './id-resolver.mjs';
import { intactArtifact } from './horizons/integrity.mjs';
import { isProjectSuperseded } from './project/primitives.mjs';
import {
  PROOF_ARTIFACT_KINDS, FAMILY_ID_RE, FACT_ID_RE, isPlainObject, fail, check, normalizeCompletionFactIds,
  permissionsForProjectState,
} from './proof/records.mjs';
import { createProofStore } from './proof/store.mjs';
import { createProofValidity } from './proof/validity.mjs';
import { createProofVersions } from './proof/versions.mjs';

export {
  PROOF_ARTIFACT_SCHEMA_VERSION, PROOF_ARTIFACT_KINDS, GOAL_PROOF_FAMILY_ID,
  ARTIFACT_ID_RE, FAMILY_ID_RE, readClosureFacts,
} from './proof/records.mjs';

function mapCoreError(err, fallbackCode = 'PROOF_ARTIFACT_CORE_FAILED') {
  const coreCode = err?.coreError?.code
    || err?.coreCode
    || err?.runtime?.coreCode
    || err?.details?.coreCode
    || err?.cause?.coreError?.code
    || err?.cause?.coreCode
    || err?.cause?.runtime?.coreCode
    || err?.code;
  const coreDetails = err?.coreError?.details
    || err?.cause?.coreError?.details
    || err?.details
    || null;
  const msg = err?.coreError?.message || err?.cause?.coreError?.message || err?.message || fallbackCode;
  switch (coreCode) {
    case 'fact_pruned': {
      const prunedFactIds = Array.isArray(coreDetails?.prunedFactIds)
        ? coreDetails.prunedFactIds.filter(id => typeof id === 'string' && FACT_ID_RE.test(id))
        : [];
      return Object.assign(
        fail('PROOF_FACT_PRUNED', msg, { prunedFactIds, recoveryAction: 'fact_prune.restore' }),
        { prunedFactIds, recoveryAction: 'fact_prune.restore' },
      );
    }
    case 'fact_missing':
    case 'not_found':
      return fail('PROOF_FACT_MISSING', msg);
    case 'fact_revoked':
    case 'revoked':
      return fail('PROOF_FACT_REVOKED', msg);
    case 'fact_tampered': return fail('PROOF_FACT_TAMPERED', msg);
    case 'seed_invalidated': return fail('PROOF_SEED_INVALIDATED', msg);
    case 'invalid_fact': return fail('PROOF_FACT_INVALID', msg);
    case 'dependency_cycle': return fail('PROOF_DEPENDENCY_CYCLE', msg);
    case 'closure_too_large': return fail('PROOF_CLOSURE_TOO_LARGE', msg);
    case 'invalid_request': return fail('PROOF_ARTIFACT_INVALID_INPUT', msg);
    default: return fail(typeof coreCode === 'string' && coreCode.startsWith('PROOF_') ? coreCode : fallbackCode, msg);
  }
}

export function createProofArtifactService({
  sdk = null,
  dataDir = sdk?.dataDir,
  createCore = null,
  callCore = null,
  resolveProjectState = null,
  store = null,
  withFactMutationLock = null,
  isArchived = () => false,
  author = 'proof-artifact-service',
} = {}) {
  check(typeof dataDir === 'string' && path.isAbsolute(dataDir), 'PROOF_ARTIFACT_INVALID_CONFIG', 'Absolute dataDir is required');
  const rootDir = path.resolve(dataDir);
  const ctxStore = store || createContextStore(rootDir);

  const corePool = createProjectCorePool(sdk, { author, createCore, assertOpen });
  const injectedCore = typeof callCore === 'function';
  let disposed = false;

  const runWithFactLock = withFactMutationLock ?? ((_projectId, fn) => fn());

  function assertOpen() {
    check(!disposed, 'PROOF_ARTIFACT_DISPOSED', 'ProofArtifactService has been disposed');
  }

  const { withProjectLock, readIndex, readArtifactRecord, publish, restorePointers, diagnose } =
    createProofStore({ rootDir, assertOpen });
  const { assertClosureLiveOnDisk, evaluateCurrentValidity, factEvidence } = createProofValidity({
    rootDir, ctxStore, injectedCore, invokeCore, assertOpen, evidenceProjectInfo,
  });
  const { extract, restore, refinementGoal } = createProofVersions({
    assertOpen, getProjectInfo, invokeCore, readIndex, readArtifactRecord, withProjectLock, get,
    runWithFactLock, assertClosureLiveOnDisk, evaluateCurrentValidity, publish, restorePointers,
  });

  async function invokeCore(projectId, operation, args) {
    check(injectedCore || sdk && typeof createCore === 'function', 'PROOF_ARTIFACT_CORE_UNAVAILABLE', 'Python Core adapter is unavailable');
    try { return await (injectedCore ? callCore : corePool.call)(projectId, operation, args); }
    catch (err) { throw mapCoreError(err); }
  }

  async function defaultResolveProjectState(projectId) {
    let meta = null;
    try { meta = await ctxStore.readJson(`research/projects/${projectId}/project.json`); }
    catch (err) { if (err?.code !== 'ENOENT') throw err; }
    let goalState = 'unmanaged';
    let goalId = null;
    let completionFactIds = [];
    let completionAt = null, completionCoverage = null;
    // Authoritative MainControl goal record (research/main-controls/<pid>.json); never swallow IO/corruption errors.
    let g = null;
    try { g = await ctxStore.readJson(`research/main-controls/${projectId}.json`); }
    catch (err) { if (err?.code !== 'ENOENT') throw err; }
    if (isPlainObject(g)) {
      if (typeof g.state === 'string') goalState = g.state;
      if (typeof g.goalId === 'string') goalId = g.goalId;
      if (isPlainObject(g.completion)) {
        completionFactIds = normalizeCompletionFactIds(g.completion.factIds);
        completionCoverage = g.completion.coverageEvidence;
        if (Number.isSafeInteger(g.completion.at)) completionAt = g.completion.at;
      } else if (Array.isArray(g.completionFactIds)) {
        completionFactIds = normalizeCompletionFactIds(g.completionFactIds);
      }
    }
    let problemText = null;
    try {
      problemText = (await ctxStore.read(`context/projects/${projectId}/shared/PROBLEM.md`)).toString('utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      try {
        problemText = (await ctxStore.read(`context/projects/${projectId}/main/PROBLEM.md`)).toString('utf8');
      } catch (mainErr) { if (mainErr?.code !== 'ENOENT') throw mainErr; problemText = null; }
    }
    return {
      exists: Boolean(meta),
      state: goalState,
      goalId,
      completionFactIds,
      completionAt, completionCoverage,
      title: typeof meta?.title === 'string' ? meta.title : null,
      lifecycle: typeof meta?.lifecycle === 'string' ? meta.lifecycle : null,
      isSuperseded: isProjectSuperseded(meta),
      problemText,
    };
  }

  async function getProjectInfo(projectId) {
    if (typeof resolveProjectState === 'function') {
      const info = await resolveProjectState(projectId);
      if (isPlainObject(info)) return info;
    }
    return defaultResolveProjectState(projectId);
  }

  async function evidenceProjectInfo(projectId) {
    const info = await getProjectInfo(projectId);
    check(info.exists === true && info.lifecycle !== 'staging', 'PROJECT_NOT_FOUND', 'Evidence project unavailable');
    return info;
  }

  // A family can have a published proof before anyone promotes a canonical version.
  // Browsing it must not change the canonical or refinement pointers.
  async function libraryEntries(rawProjectId) {
    assertOpen();
    const idx = await readIndex(contextId(rawProjectId));
    return Object.values(idx.families).map(family => {
      const id = family.currentArtifactId ?? family.artifactIds.at(-1);
      const entry = idx.artifacts[id];
      check(entry?.artifactFamilyId === family.artifactFamilyId, 'PROOF_ARTIFACT_INVALID_RECORD');
      return { ...entry, read: () => readArtifactRecord(idx.projectId, id, entry) };
    });
  }

  /** List all Proof Artifacts for a project with live dynamic currentValidity and permission flags. */
  async function list({
    projectId: rawProjectId,
    artifactKind = null,
    artifactFamilyId = null,
    refreshValidity = true,
    query = null,
    fields = null,
    limit = null,
    cursor = null,
  } = {}, { discovery = false, openedFamily } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    if (artifactKind !== null && artifactKind !== undefined) {
      check(PROOF_ARTIFACT_KINDS.includes(artifactKind), 'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid artifactKind filter');
    }
    if (artifactFamilyId !== null && artifactFamilyId !== undefined) {
      check(typeof artifactFamilyId === 'string' && FAMILY_ID_RE.test(artifactFamilyId),
        'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid artifactFamilyId filter');
    }

    const [idx, projectInfo] = await Promise.all([
      readIndex(projectId),
      getProjectInfo(projectId),
    ]);

    if (discovery) {
      for (const id of Object.keys(idx.families)) {
        if (id !== openedFamily && isArchived(projectId, id)) delete idx.families[id];
      }
      idx.history = idx.history.filter(event => Object.hasOwn(idx.families, event.artifactFamilyId));
      if (!Object.hasOwn(idx.families, idx.artifacts[idx.canonicalArtifactId]?.artifactFamilyId)) idx.canonicalArtifactId = null;
    }
    const items = [];
    for (const summary of Object.values(idx.artifacts)) {
      if (!Object.hasOwn(idx.families, summary.artifactFamilyId)) continue;
      if (artifactKind && summary.artifactKind !== artifactKind) continue;
      if (artifactFamilyId && summary.artifactFamilyId !== artifactFamilyId) continue;
      let currentValidity = null;
      if (refreshValidity) {
        try {
          const full = await readArtifactRecord(projectId, summary.artifactId, summary);
          currentValidity = await evaluateCurrentValidity(projectId, full);
        } catch (err) {
          currentValidity = {
            status: 'invalid',
            checkedAt: new Date().toISOString(),
            sourceAvailable: false,
            revokedFactIds: [],
            missingFactIds: [],
            tamperedFactIds: [],
            revocationReasons: {},
            reason: `Artifact record unreadable (${err?.code || 'READ_ERROR'})`,
          };
        }
      }
      const family = idx.families[summary.artifactFamilyId];
      items.push({
        ...structuredClone(summary),
        isCanonical: idx.canonicalArtifactId === summary.artifactId,
        isFamilyCurrent: family?.currentArtifactId === summary.artifactId,
        ...(currentValidity ? { currentValidity } : {}),
      });
    }
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const paged = queryListItems(items, {
      query,
      fields,
      limit,
      cursor,
      scope: JSON.stringify(['artifacts:list', projectId, artifactKind || '', artifactFamilyId || '']),
      searchKeys: ['artifactId', 'artifactFamilyId', 'artifactKind', 'title', 'targetStatement', 'displayVersion'],
    });

    return {
      projectId,
      canonicalArtifactId: idx.canonicalArtifactId,
      families: structuredClone(idx.families),
      artifacts: paged.items,
      total: paged.total,
      hasMore: paged.hasMore,
      nextCursor: paged.nextCursor,
      history: structuredClone(idx.history),
      permissions: permissionsForProjectState(projectInfo),
    };
  }

  /** Read a single committed Proof Artifact with embedded immutable evidence + live dynamic currentValidity. */
  async function get({ projectId: rawProjectId, artifactId, refreshValidity = true } = {}, policy) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const [projectInfo, idx] = policy == null
      ? await Promise.all([getProjectInfo(projectId), readIndex(projectId)])
      : [await evidenceProjectInfo(projectId), await readIndex(projectId)];
    check(Object.hasOwn(idx.artifacts, artifactId), 'PROOF_ARTIFACT_NOT_FOUND', `Proof artifact ${artifactId} not found`);
    const record = await readArtifactRecord(projectId, artifactId, idx.artifacts[artifactId]);
    if (policy?.requireProvenance) {
      check(intactArtifact(record) && record.contentHash === idx.artifacts[artifactId].contentHash,
        'PROOF_ARTIFACT_INTEGRITY', 'Proof artifact integrity check failed');
    }
    const currentValidity = refreshValidity
      ? await evaluateCurrentValidity(projectId, record, policy)
      : null;
    const family = idx.families[record.artifactFamilyId];
    return {
      artifact: {
        ...structuredClone(record),
        isCanonical: idx.canonicalArtifactId === artifactId,
        isFamilyCurrent: family?.currentArtifactId === artifactId,
        ...(currentValidity ? { currentValidity } : {}),
      },
      canonicalArtifactId: idx.canonicalArtifactId,
      permissions: permissionsForProjectState(projectInfo),
    };
  }

  /** Deterministic structural diff between two Proof Artifacts in the same project. */
  async function compare({ projectId: rawProjectId, baseArtifactId, candidateArtifactId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const { artifacts } = await readIndex(projectId);
    const [base, cand] = await Promise.all([
      readArtifactRecord(projectId, baseArtifactId, artifacts[baseArtifactId]),
      readArtifactRecord(projectId, candidateArtifactId, artifacts[candidateArtifactId]),
    ]);
    const baseSet = new Set(base.proofManifest.closureFactIds);
    const candSet = new Set(cand.proofManifest.closureFactIds);
    const addedFactIds = cand.proofManifest.closureFactIds.filter((id) => !baseSet.has(id));
    const removedFactIds = base.proofManifest.closureFactIds.filter((id) => !candSet.has(id));
    const retainedFactIds = cand.proofManifest.closureFactIds.filter((id) => baseSet.has(id));

    const baseRoots = new Set(base.rootFactIds);
    const candRoots = new Set(cand.rootFactIds);
    const addedRootIds = cand.rootFactIds.filter((id) => !baseRoots.has(id));
    const removedRootIds = base.rootFactIds.filter((id) => !candRoots.has(id));

    const baseRefs = Array.isArray(base.externalRefs) ? base.externalRefs.length : 0;
    const candRefs = Array.isArray(cand.externalRefs) ? cand.externalRefs.length : 0;

    return {
      projectId,
      baseArtifactId,
      candidateArtifactId,
      sameContentHash: base.contentHash === cand.contentHash,
      structural: {
        addedFactIds,
        removedFactIds,
        retainedFactIds,
        changedProofFactIds: retainedFactIds.filter(id => base.proofManifest.proofIds?.[id] !== cand.proofManifest.proofIds?.[id]),
        addedRootIds,
        removedRootIds,
      },
      metrics: {
        baseFactCount: base.proofManifest.factCount,
        candidateFactCount: cand.proofManifest.factCount,
        factCountDelta: cand.proofManifest.factCount - base.proofManifest.factCount,
        baseEdgeCount: base.proofManifest.edgeCount,
        candidateEdgeCount: cand.proofManifest.edgeCount,
        baseMaxDepth: base.proofManifest.maxDepth,
        candidateMaxDepth: cand.proofManifest.maxDepth,
        maxDepthDelta: cand.proofManifest.maxDepth - base.proofManifest.maxDepth,
        baseExternalRefCount: baseRefs,
        candidateExternalRefCount: candRefs,
        externalRefDelta: candRefs - baseRefs,
      },
    };
  }

  /** Fast helper to check whether a project has a canonical Proof Artifact and return its closure IDs for Dashboard dual-graph view. */
  async function canonicalSummary(rawProjectId, { discovery = false } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    if (!idx.canonicalArtifactId || !idx.artifacts[idx.canonicalArtifactId]) return null;
    const summary = idx.artifacts[idx.canonicalArtifactId];
    if (discovery && isArchived(projectId, summary.artifactFamilyId)) return null;
    return structuredClone(summary);
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    await corePool.dispose();
  }

  return Object.freeze({
    extract,
    refinementGoal,
    assertClosureLiveOnDisk,
    libraryEntries,
    list,
    get,
    factEvidence,
    restore,
    compare,
    diagnose,
    canonicalSummary,
    evaluateCurrentValidity,
    permissionsForProjectState,
    dispose,
  });
}
