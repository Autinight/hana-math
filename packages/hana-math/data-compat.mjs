// Unified read-only-in-memory historical data compatibility & normalization layer (Wave 1A).
// Single load boundary: raw JSON -> schemaVersion check -> migrate -> normalize -> validate -> domain object.
//
// Invariants:
// - NEVER mutates historical files on disk.
// - NEVER modifies or recomputes historical contentHash.
// - NEVER fabricates missing mathematical verification evidence: when coversOriginalGoal is absent
//   on a historical goal_proof AND validationSnapshot.targetCoverageVerified is also absent,
//   marks coversOriginalGoal as 'unknown' (which fails closed on merge/restore).

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details) err.details = details;
  return err;
}

function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

const VALID_ARTIFACT_KINDS = new Set(['goal_proof', 'independent_result']);

/**
 * Determine coversOriginalGoal without fabricating verification evidence:
 * - explicit boolean on record -> preserved as-is
 * - independent_result -> false
 * - goal_proof with validationSnapshot.targetCoverageVerified === true -> true
 * - goal_proof with validationSnapshot.targetCoverageVerified === false -> false
 * - goal_proof lacking both explicit boolean and verification snapshot -> 'unknown' (fail-closed)
 */
export function resolveCoversOriginalGoal(record) {
  if (typeof record?.coversOriginalGoal === 'boolean') return record.coversOriginalGoal;
  if (record?.artifactKind === 'independent_result') return false;
  if (record?.artifactKind === 'goal_proof') {
    const verified = record?.validationSnapshot?.targetCoverageVerified;
    if (verified === true) return true;
    if (verified === false) return false;
    return 'unknown';
  }
  return false;
}

/** Normalize a Proof Artifact summary entry (stored inside index.json). */
export function loadProofArtifactSummary(raw, { projectId = null, artifactId = null } = {}) {
  check(isPlainObject(raw), 'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt proof artifact summary');
  if (artifactId !== null) {
    check(raw.artifactId === artifactId, 'PROOF_ARTIFACT_INVALID_RECORD', 'Artifact summary artifactId mismatch');
  }
  if (projectId !== null) {
    check(raw.projectId === projectId, 'PROOF_ARTIFACT_INVALID_RECORD', 'Artifact summary projectId mismatch');
  }
  check(typeof raw.artifactId === 'string' && raw.artifactId.length > 0,
    'PROOF_ARTIFACT_INVALID_RECORD', 'Artifact summary missing artifactId');
  check(VALID_ARTIFACT_KINDS.has(raw.artifactKind),
    'PROOF_ARTIFACT_INVALID_RECORD', `Unsupported artifactKind: ${String(raw.artifactKind)}`);

  const coversOriginalGoal = resolveCoversOriginalGoal(raw);
  const artifactFamilyId = typeof raw.artifactFamilyId === 'string' && raw.artifactFamilyId
    ? raw.artifactFamilyId
    : (raw.artifactKind === 'goal_proof' ? 'goal-proof' : `fam-${raw.artifactId.replace(/^pa-/, '')}`);

  return {
    ...structuredClone(raw),
    artifactFamilyId,
    coversOriginalGoal,
    parentArtifactIds: Array.isArray(raw.parentArtifactIds) ? [...raw.parentArtifactIds] : [],
    rootFactIds: Array.isArray(raw.rootFactIds) ? [...raw.rootFactIds] : [],
    closureFactIds: Array.isArray(raw.closureFactIds) ? [...raw.closureFactIds] : [],
  };
}

/** Normalize a full committed Proof Artifact record from artifacts/<artifactId>.json. */
export function loadProofArtifact(raw, { projectId = null, artifactId = null } = {}) {
  check(isPlainObject(raw), 'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt artifact record');
  const schemaVersion = raw.schemaVersion ?? 1;
  check(schemaVersion === 1, 'PROOF_ARTIFACT_INVALID_RECORD', `Unsupported artifact schemaVersion: ${String(schemaVersion)}`);
  if (artifactId !== null) {
    check(raw.artifactId === artifactId, 'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt artifact record: artifactId mismatch');
  }
  if (projectId !== null) {
    check(raw.projectId === projectId, 'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt artifact record: projectId mismatch');
  }
  check(typeof raw.artifactId === 'string' && raw.artifactId.length > 0,
    'PROOF_ARTIFACT_INVALID_RECORD', 'Artifact missing artifactId');
  check(typeof raw.projectId === 'string' && raw.projectId.length > 0,
    'PROOF_ARTIFACT_INVALID_RECORD', 'Artifact missing projectId');
  check(VALID_ARTIFACT_KINDS.has(raw.artifactKind),
    'PROOF_ARTIFACT_INVALID_RECORD', `Unsupported artifactKind: ${String(raw.artifactKind)}`);
  check(isPlainObject(raw.proofManifest),
    'PROOF_ARTIFACT_INVALID_RECORD', 'Artifact missing proofManifest');

  const coversOriginalGoal = resolveCoversOriginalGoal(raw);
  const artifactFamilyId = typeof raw.artifactFamilyId === 'string' && raw.artifactFamilyId
    ? raw.artifactFamilyId
    : (raw.artifactKind === 'goal_proof' ? 'goal-proof' : `fam-${raw.artifactId.replace(/^pa-/, '')}`);

  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    artifactFamilyId,
    coversOriginalGoal,
    parentArtifactIds: Array.isArray(raw.parentArtifactIds) ? [...raw.parentArtifactIds] : [],
    rootFactIds: Array.isArray(raw.rootFactIds) ? [...raw.rootFactIds] : [],
    replacementMap: Array.isArray(raw.replacementMap) ? structuredClone(raw.replacementMap) : [],
    facts: Array.isArray(raw.facts) ? structuredClone(raw.facts) : [],
    definitions: isPlainObject(raw.definitions) ? structuredClone(raw.definitions) : {},
    externalReferences: Array.isArray(raw.externalReferences) ? structuredClone(raw.externalReferences) : [],
    // Preserve contentHash and validationSnapshot verbatim (never rewrite historical proof identity/evidence)
    contentHash: raw.contentHash,
    validationSnapshot: isPlainObject(raw.validationSnapshot) ? structuredClone(raw.validationSnapshot) : raw.validationSnapshot,
  };
}

/** Normalize Proof Artifact project index.json. */
export function loadProofArtifactIndex(raw, { projectId } = {}) {
  check(isPlainObject(raw), 'PROOF_ARTIFACT_INDEX_CORRUPT', 'Proof artifact index must be an object');
  const schemaVersion = raw.schemaVersion ?? 1;
  check(schemaVersion === 1 && raw.projectId === projectId,
    'PROOF_ARTIFACT_INDEX_CORRUPT', 'Proof artifact index schema mismatch');

  const artifacts = {};
  if (isPlainObject(raw.artifacts)) {
    for (const [aid, summary] of Object.entries(raw.artifacts)) {
      artifacts[aid] = loadProofArtifactSummary(summary, { projectId, artifactId: aid });
    }
  }
  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    projectId,
    canonicalArtifactId: typeof raw.canonicalArtifactId === 'string' ? raw.canonicalArtifactId : null,
    families: isPlainObject(raw.families) ? structuredClone(raw.families) : {},
    artifacts,
    history: Array.isArray(raw.history) ? structuredClone(raw.history) : [],
  };
}

/** Normalize a Refinement Branch record from branches/<branchId>.json. */
export function loadRefinementBranch(raw, { projectId = null, branchId = null } = {}) {
  check(isPlainObject(raw), 'REFINEMENT_INVALID_RECORD', 'Corrupt branch record');
  const schemaVersion = raw.schemaVersion ?? 1;
  check(schemaVersion === 1, 'REFINEMENT_INVALID_RECORD', `Unsupported branch schemaVersion: ${String(schemaVersion)}`);
  if (branchId !== null) {
    check(raw.branchId === branchId, 'REFINEMENT_INVALID_RECORD', 'Corrupt branch record: branchId mismatch');
  }
  if (projectId !== null) {
    check(raw.projectId === projectId, 'REFINEMENT_INVALID_RECORD', 'Corrupt branch record: projectId mismatch');
  }
  check(typeof raw.branchId === 'string' && raw.branchId.length > 0 && typeof raw.projectId === 'string' && raw.projectId.length > 0,
    'REFINEMENT_INVALID_RECORD', 'Corrupt branch identity');

  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    baseClosureFactIds: Array.isArray(raw.baseClosureFactIds) ? [...raw.baseClosureFactIds] : [],
    baseRootFactIds: Array.isArray(raw.baseRootFactIds) ? [...raw.baseRootFactIds] : [],
    importedFactIds: Array.isArray(raw.importedFactIds) ? [...raw.importedFactIds] : [],
    importedFactRecords: Array.isArray(raw.importedFactRecords) ? structuredClone(raw.importedFactRecords) : [],
    newFactIds: Array.isArray(raw.newFactIds) ? [...raw.newFactIds] : [],
    newFactRecords: Array.isArray(raw.newFactRecords) ? structuredClone(raw.newFactRecords) : [],
    taskIds: Array.isArray(raw.taskIds) ? [...raw.taskIds] : [],
    localMemory: Array.isArray(raw.localMemory) ? structuredClone(raw.localMemory) : [],
    errorFreeze: isPlainObject(raw.errorFreeze) ? structuredClone(raw.errorFreeze) : null,
    mergedArtifactId: typeof raw.mergedArtifactId === 'string' ? raw.mergedArtifactId : null,
  };
}

/** Normalize a Refinement Task record from tasks/<taskId>.json (absorbs historical scope/budget aliases). */
export function loadRefinementTask(raw, { projectId = null, taskId = null } = {}) {
  check(isPlainObject(raw), 'REFINEMENT_INVALID_RECORD', 'Corrupt task record');
  const schemaVersion = raw.schemaVersion ?? 1;
  check(schemaVersion === 1, 'REFINEMENT_INVALID_RECORD', `Unsupported task schemaVersion: ${String(schemaVersion)}`);
  if (taskId !== null) {
    check(raw.taskId === taskId, 'REFINEMENT_INVALID_RECORD', 'Corrupt task record: taskId mismatch');
  }
  if (projectId !== null) {
    check(raw.projectId === projectId, 'REFINEMENT_INVALID_RECORD', 'Corrupt task record: projectId mismatch');
  }
  check(typeof raw.taskId === 'string' && raw.taskId.length > 0 && typeof raw.projectId === 'string' && raw.projectId.length > 0,
    'REFINEMENT_INVALID_RECORD', 'Corrupt task identity');

  const rawScope = isPlainObject(raw.scope) ? raw.scope : {};
  const scope = {
    startFactIds: Array.isArray(rawScope.startFactIds ?? rawScope.sourceFactIds) ? [...(rawScope.startFactIds ?? rawScope.sourceFactIds)] : [],
    targetFactIds: Array.isArray(rawScope.targetFactIds) ? [...rawScope.targetFactIds] : [],
    preserveFactIds: Array.isArray(rawScope.preserveFactIds ?? rawScope.requiredFactIds) ? [...(rawScope.preserveFactIds ?? rawScope.requiredFactIds)] : [],
    allowFactIds: Array.isArray(rawScope.allowFactIds) ? [...rawScope.allowFactIds] : [],
    forbidFactIds: Array.isArray(rawScope.forbidFactIds ?? rawScope.forbiddenFactIds) ? [...(rawScope.forbidFactIds ?? rawScope.forbiddenFactIds)] : [],
    preferredMethods: Array.isArray(rawScope.preferredMethods ?? rawScope.preferMethods) ? [...(rawScope.preferredMethods ?? rawScope.preferMethods)] : [],
    excludedMethods: Array.isArray(rawScope.excludedMethods ?? rawScope.avoidMethods) ? [...(rawScope.excludedMethods ?? rawScope.avoidMethods)] : [],
  };

  const rawBudget = isPlainObject(raw.budget) ? raw.budget : {};
  const timeoutSeconds = Number.isInteger(rawBudget.timeoutSeconds)
    ? rawBudget.timeoutSeconds
    : (Number.isInteger(rawBudget.maxWallTimeMs) ? Math.max(60, Math.round(rawBudget.maxWallTimeMs / 1000)) : 900);
  const budget = {
    maxRounds: Number.isInteger(rawBudget.maxRounds) ? rawBudget.maxRounds : 8,
    maxWorkers: Number.isInteger(rawBudget.maxWorkers) ? rawBudget.maxWorkers : 2,
    maxFacts: Number.isInteger(rawBudget.maxFacts) ? rawBudget.maxFacts : 64,
    timeoutSeconds,
  };

  const rawMetrics = isPlainObject(raw.metrics) ? raw.metrics : {};
  const metrics = {
    ...structuredClone(rawMetrics),
    factsRead: Number.isInteger(rawMetrics.factsRead) ? rawMetrics.factsRead : 0,
    newFactsAdded: Number.isInteger(rawMetrics.newFactsAdded) ? rawMetrics.newFactsAdded : 0,
    verificationsRun: Number.isInteger(rawMetrics.verificationsRun) ? rawMetrics.verificationsRun : 0,
    importedFactsCount: Number.isInteger(rawMetrics.importedFactsCount) ? rawMetrics.importedFactsCount : 0,
  };

  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    scope,
    budget,
    metrics,
    statusHistory: Array.isArray(raw.statusHistory) ? structuredClone(raw.statusHistory) : [],
    candidateReview: isPlainObject(raw.candidateReview) ? structuredClone(raw.candidateReview) : null,
  };
}

/** Normalize Refinement project index.json. */
export function loadRefinementIndex(raw, { projectId } = {}) {
  check(isPlainObject(raw), 'REFINEMENT_INDEX_CORRUPT', 'Refinement index must be an object');
  const schemaVersion = raw.schemaVersion ?? 1;
  check(schemaVersion === 1 && raw.projectId === projectId,
    'REFINEMENT_INDEX_CORRUPT', 'Refinement index schema mismatch');
  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    projectId,
    activeTaskId: typeof raw.activeTaskId === 'string' ? raw.activeTaskId : null,
    branches: isPlainObject(raw.branches) ? structuredClone(raw.branches) : {},
    tasks: isPlainObject(raw.tasks) ? structuredClone(raw.tasks) : {},
    discoveryReviews: isPlainObject(raw.discoveryReviews) ? structuredClone(raw.discoveryReviews) : {},
  };
}

/** Normalize Paper Studio paper.json metadata (unifies legacy raw-project and pinned-artifact sources). */
export function loadPaperMeta(raw, { paperId = null } = {}) {
  check(isPlainObject(raw), 'PAPER_META_INVALID', 'corrupt paper.json');
  const schemaVersion = raw.schemaVersion ?? 1;
  check(schemaVersion === 1, 'PAPER_META_INVALID', `Unsupported paper.json schemaVersion: ${String(schemaVersion)}`);
  if (paperId !== null) {
    check(raw.paperId === paperId, 'PAPER_META_INVALID', 'corrupt paper.json: paperId mismatch');
  }
  check(typeof raw.paperId === 'string' && raw.paperId.length > 0, 'PAPER_META_INVALID', 'paper.json missing paperId');

  const sources = Array.isArray(raw.sources)
    ? raw.sources.map((src) => {
      check(isPlainObject(src) && typeof src.projectId === 'string' && src.projectId.length > 0,
        'PAPER_META_INVALID', 'corrupt source entry in paper.json');
      return {
        ...structuredClone(src),
        headlineFactIds: Array.isArray(src.headlineFactIds) ? [...src.headlineFactIds] : [],
        bindingMode: typeof src.artifactId === 'string' && src.artifactId ? 'proof_artifact' : 'legacy_project',
      };
    })
    : [];

  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    archived: Boolean(raw.archived),
    sources,
    versions: Array.isArray(raw.versions) ? [...raw.versions] : [],
  };
}

/** Normalize Paper Studio REFINEMENT_PROPOSALS.json payload into a clean array of proposal records. */
export function loadPaperProposals(raw) {
  if (Array.isArray(raw)) {
    return raw.filter(isPlainObject).map(normalizeProposalEntry);
  }
  check(isPlainObject(raw), 'PAPER_PROPOSALS_INVALID', 'corrupt REFINEMENT_PROPOSALS.json');
  const schemaVersion = raw.schemaVersion ?? 1;
  check(schemaVersion === 1, 'PAPER_PROPOSALS_INVALID', `Unsupported proposals schemaVersion: ${String(schemaVersion)}`);
  const list = Array.isArray(raw.proposals) ? raw.proposals : [];
  return list.filter(isPlainObject).map(normalizeProposalEntry);
}

function normalizeProposalEntry(p) {
  const rawScope = isPlainObject(p.suggestedScope) ? p.suggestedScope : {};
  return {
    ...structuredClone(p),
    schemaVersion: p.schemaVersion ?? 1,
    targetFactIds: Array.isArray(p.targetFactIds) ? [...p.targetFactIds] : [],
    affectedSections: Array.isArray(p.affectedSections) ? [...p.affectedSections] : [],
    suggestedScope: {
      ...structuredClone(rawScope),
      taskType: typeof rawScope.taskType === 'string' ? rawScope.taskType : 'replace',
      forbidFactIds: Array.isArray(rawScope.forbidFactIds) ? [...rawScope.forbidFactIds] : [],
      preserveFactIds: Array.isArray(rawScope.preserveFactIds) ? [...rawScope.preserveFactIds] : [],
      preferredMethods: Array.isArray(rawScope.preferredMethods ?? rawScope.preferMethods) ? [...(rawScope.preferredMethods ?? rawScope.preferMethods)] : [],
      excludedMethods: Array.isArray(rawScope.excludedMethods ?? rawScope.avoidMethods) ? [...(rawScope.excludedMethods ?? rawScope.avoidMethods)] : [],
    },
  };
}
