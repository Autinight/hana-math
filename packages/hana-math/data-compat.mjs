// Unified read-only-in-memory historical data compatibility & normalization layer (Wave 1A).
// Single load boundary: raw JSON -> schemaVersion check -> migrate -> normalize -> validate -> domain object.
//
// Invariants:
// - NEVER mutates historical files on disk.
// - NEVER modifies or recomputes historical contentHash.
// - NEVER fabricates missing mathematical verification evidence: when coversOriginalGoal is absent
//   on a historical goal_proof AND validationSnapshot.targetCoverageVerified is also absent,
//   marks coversOriginalGoal as 'unknown' (which fails closed on merge/restore).
// - STRICT CORRUPTION REJECTION (B3): distinguishes genuinely omitted legacy fields (undefined/null)
//   from present-but-corrupt fields (wrong type, non-array where array required, corrupt containers).
//   Corrupt fields ALWAYS throw rather than silently coercing to empty arrays/objects.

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
const PROJECT_ID_RE = /^project-[a-z0-9][a-z0-9-]{0,59}$/;
const LINEAGE_ID_RE = /^(?:lin|project)-[a-z0-9][a-z0-9-]{0,63}$/;
const ARTIFACT_ID_RE = /^pa-[a-z0-9][a-z0-9-]{0,63}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
export const isObjectiveProject = meta => meta?.schemaVersion === 2 && meta.collaboration === 'objective'
  && meta.projectKind !== 'subproject' && !meta.parentProjectId && !meta.depth;

const VALID_PROJECT_KINDS = new Set(['primary', 'subproject']);
const VALID_PRIMARY_LIFECYCLES = new Set(['staging', 'active', 'paused', 'completed', 'archived', 'superseded']);
const VALID_SUBPROJECT_LIFECYCLES = new Set(['active', 'paused', 'completed', 'archived']);
const VALID_DERIVED_MODES = new Set(['supersede_goal', 'derive_new_goal']);

function pickDefined(obj, keys) {
  for (const k of keys) {
    if (Object.hasOwn(obj, k) && obj[k] !== undefined) {
      return { found: true, key: k, value: obj[k] };
    }
  }
  return { found: false, key: keys[0], value: undefined };
}

function optionalStringArray(obj, keys, code, label) {
  const { found, value } = pickDefined(obj, Array.isArray(keys) ? keys : [keys]);
  if (!found || value === null) return [];
  check(Array.isArray(value), code, `Corrupt ${label}: expected array of strings`);
  for (const item of value) {
    check(typeof item === 'string' && item.length > 0, code, `Corrupt ${label}: every element must be a non-empty string`);
  }
  return [...value];
}

function optionalObjectArray(value, code, label) {
  if (value === undefined || value === null) return [];
  check(Array.isArray(value), code, `Corrupt ${label}: expected array of objects`);
  for (const item of value) {
    check(isPlainObject(item), code, `Corrupt ${label}: every element must be a plain object`);
  }
  return structuredClone(value);
}

function optionalPlainObject(value, code, label) {
  if (value === undefined || value === null) return {};
  check(isPlainObject(value), code, `Corrupt ${label}: expected plain object`);
  return structuredClone(value);
}

function optionalNullablePlainObject(value, code, label) {
  if (value === undefined || value === null) return null;
  check(isPlainObject(value), code, `Corrupt ${label}: expected plain object or null`);
  return structuredClone(value);
}

function optionalNullableString(value, code, label) {
  if (value === undefined || value === null) return null;
  check(typeof value === 'string', code, `Corrupt ${label}: expected string or null`);
  return value;
}

function optionalInt(value, fallback, code, label) {
  if (value === undefined || value === null) return fallback;
  check(typeof value === 'number' && Number.isInteger(value), code, `Corrupt ${label}: expected integer`);
  return value;
}

/**
 * Determine coversOriginalGoal without fabricating verification evidence:
 * - explicit boolean on record -> preserved as-is
 * - non-boolean present coversOriginalGoal -> fail closed (corrupt)
 * - independent_result -> false
 * - goal_proof with validationSnapshot.targetCoverageVerified === true -> true
 * - goal_proof with validationSnapshot.targetCoverageVerified === false -> false
 * - goal_proof lacking both explicit boolean and verification snapshot -> 'unknown' (fail-closed)
 */
export function resolveCoversOriginalGoal(record) {
  if (record && Object.hasOwn(record, 'coversOriginalGoal') && record.coversOriginalGoal !== undefined && record.coversOriginalGoal !== null) {
    if (typeof record.coversOriginalGoal === 'boolean') return record.coversOriginalGoal;
    return 'unknown';
  }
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
  if (Object.hasOwn(raw, 'coversOriginalGoal') && raw.coversOriginalGoal !== undefined && raw.coversOriginalGoal !== null) {
    check(typeof raw.coversOriginalGoal === 'boolean' || raw.coversOriginalGoal === 'unknown',
      'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt coversOriginalGoal field');
  }
  if (Object.hasOwn(raw, 'artifactFamilyId') && raw.artifactFamilyId !== undefined && raw.artifactFamilyId !== null) {
    check(typeof raw.artifactFamilyId === 'string' && raw.artifactFamilyId.length > 0,
      'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt artifactFamilyId');
  }

  const coversOriginalGoal = resolveCoversOriginalGoal(raw);
  const artifactFamilyId = typeof raw.artifactFamilyId === 'string' && raw.artifactFamilyId
    ? raw.artifactFamilyId
    : (raw.artifactKind === 'goal_proof' ? 'goal-proof' : `fam-${raw.artifactId.replace(/^pa-/, '')}`);

  return {
    ...structuredClone(raw),
    artifactFamilyId,
    coversOriginalGoal,
    parentArtifactIds: optionalStringArray(raw, 'parentArtifactIds', 'PROOF_ARTIFACT_INVALID_RECORD', 'parentArtifactIds'),
    rootFactIds: optionalStringArray(raw, 'rootFactIds', 'PROOF_ARTIFACT_INVALID_RECORD', 'rootFactIds'),
    closureFactIds: optionalStringArray(raw, 'closureFactIds', 'PROOF_ARTIFACT_INVALID_RECORD', 'closureFactIds'),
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
  if (Object.hasOwn(raw, 'coversOriginalGoal') && raw.coversOriginalGoal !== undefined && raw.coversOriginalGoal !== null) {
    check(typeof raw.coversOriginalGoal === 'boolean' || raw.coversOriginalGoal === 'unknown',
      'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt coversOriginalGoal field');
  }
  if (Object.hasOwn(raw, 'artifactFamilyId') && raw.artifactFamilyId !== undefined && raw.artifactFamilyId !== null) {
    check(typeof raw.artifactFamilyId === 'string' && raw.artifactFamilyId.length > 0,
      'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt artifactFamilyId');
  }
  if (Object.hasOwn(raw, 'validationSnapshot') && raw.validationSnapshot !== undefined && raw.validationSnapshot !== null) {
    check(isPlainObject(raw.validationSnapshot), 'PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt validationSnapshot');
  }

  const coversOriginalGoal = resolveCoversOriginalGoal(raw);
  const artifactFamilyId = typeof raw.artifactFamilyId === 'string' && raw.artifactFamilyId
    ? raw.artifactFamilyId
    : (raw.artifactKind === 'goal_proof' ? 'goal-proof' : `fam-${raw.artifactId.replace(/^pa-/, '')}`);

  let replacementMap = [];
  if (raw.replacementMap !== undefined && raw.replacementMap !== null) {
    if (Array.isArray(raw.replacementMap)) {
      replacementMap = optionalObjectArray(raw.replacementMap, 'PROOF_ARTIFACT_INVALID_RECORD', 'replacementMap');
    } else if (isPlainObject(raw.replacementMap)) {
      replacementMap = structuredClone(raw.replacementMap);
    } else {
      throw fail('PROOF_ARTIFACT_INVALID_RECORD', 'Corrupt replacementMap: expected array of objects or plain object');
    }
  }

  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    artifactFamilyId,
    coversOriginalGoal,
    parentArtifactIds: optionalStringArray(raw, 'parentArtifactIds', 'PROOF_ARTIFACT_INVALID_RECORD', 'parentArtifactIds'),
    rootFactIds: optionalStringArray(raw, 'rootFactIds', 'PROOF_ARTIFACT_INVALID_RECORD', 'rootFactIds'),
    replacementMap,
    facts: optionalObjectArray(raw.facts, 'PROOF_ARTIFACT_INVALID_RECORD', 'facts'),
    definitions: optionalPlainObject(raw.definitions, 'PROOF_ARTIFACT_INVALID_RECORD', 'definitions'),
    externalReferences: optionalObjectArray(raw.externalReferences, 'PROOF_ARTIFACT_INVALID_RECORD', 'externalReferences'),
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

  const rawArtifacts = optionalPlainObject(raw.artifacts, 'PROOF_ARTIFACT_INDEX_CORRUPT', 'artifacts');
  const artifacts = {};
  for (const [aid, summary] of Object.entries(rawArtifacts)) {
    artifacts[aid] = loadProofArtifactSummary(summary, { projectId, artifactId: aid });
  }
  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    projectId,
    canonicalArtifactId: optionalNullableString(raw.canonicalArtifactId, 'PROOF_ARTIFACT_INDEX_CORRUPT', 'canonicalArtifactId'),
    families: optionalPlainObject(raw.families, 'PROOF_ARTIFACT_INDEX_CORRUPT', 'families'),
    artifacts,
    history: optionalObjectArray(raw.history, 'PROOF_ARTIFACT_INDEX_CORRUPT', 'history'),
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
    orchestratorRole: raw.orchestratorRole === 'main' ? 'main' : 'refiner',
    leadSession: optionalNullablePlainObject(raw.leadSession, 'REFINEMENT_INVALID_RECORD', 'leadSession'),
    baseClosureFactIds: optionalStringArray(raw, 'baseClosureFactIds', 'REFINEMENT_INVALID_RECORD', 'baseClosureFactIds'),
    baseRootFactIds: optionalStringArray(raw, 'baseRootFactIds', 'REFINEMENT_INVALID_RECORD', 'baseRootFactIds'),
    importedFactIds: optionalStringArray(raw, 'importedFactIds', 'REFINEMENT_INVALID_RECORD', 'importedFactIds'),
    importedFactRecords: optionalObjectArray(raw.importedFactRecords, 'REFINEMENT_INVALID_RECORD', 'importedFactRecords'),
    newFactIds: optionalStringArray(raw, 'newFactIds', 'REFINEMENT_INVALID_RECORD', 'newFactIds'),
    newFactRecords: optionalObjectArray(raw.newFactRecords, 'REFINEMENT_INVALID_RECORD', 'newFactRecords'),
    taskIds: optionalStringArray(raw, 'taskIds', 'REFINEMENT_INVALID_RECORD', 'taskIds'),
    localMemory: optionalObjectArray(raw.localMemory, 'REFINEMENT_INVALID_RECORD', 'localMemory'),
    errorFreeze: optionalNullablePlainObject(raw.errorFreeze, 'REFINEMENT_INVALID_RECORD', 'errorFreeze'),
    mergedArtifactId: optionalNullableString(raw.mergedArtifactId, 'REFINEMENT_INVALID_RECORD', 'mergedArtifactId'),
  };
}

/** Normalize a Refinement Task record from tasks/<taskId>.json (absorbs historical scope/budget aliases, rejects corrupt fields). */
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

  const rawScope = optionalPlainObject(raw.scope, 'REFINEMENT_INVALID_RECORD', 'task.scope');
  const scope = {
    startFactIds: optionalStringArray(rawScope, ['startFactIds', 'sourceFactIds'], 'REFINEMENT_INVALID_RECORD', 'scope.startFactIds'),
    targetFactIds: optionalStringArray(rawScope, 'targetFactIds', 'REFINEMENT_INVALID_RECORD', 'scope.targetFactIds'),
    preserveFactIds: optionalStringArray(rawScope, ['preserveFactIds', 'requiredFactIds'], 'REFINEMENT_INVALID_RECORD', 'scope.preserveFactIds'),
    allowFactIds: optionalStringArray(rawScope, 'allowFactIds', 'REFINEMENT_INVALID_RECORD', 'scope.allowFactIds'),
    forbidFactIds: optionalStringArray(rawScope, ['forbidFactIds', 'forbiddenFactIds'], 'REFINEMENT_INVALID_RECORD', 'scope.forbidFactIds'),
    preferredMethods: optionalStringArray(rawScope, ['preferredMethods', 'preferMethods'], 'REFINEMENT_INVALID_RECORD', 'scope.preferredMethods'),
    excludedMethods: optionalStringArray(rawScope, ['excludedMethods', 'avoidMethods'], 'REFINEMENT_INVALID_RECORD', 'scope.excludedMethods'),
  };

  const rawBudget = optionalPlainObject(raw.budget, 'REFINEMENT_INVALID_RECORD', 'task.budget');
  let timeoutSeconds;
  if (Object.hasOwn(rawBudget, 'timeoutSeconds') && rawBudget.timeoutSeconds !== undefined && rawBudget.timeoutSeconds !== null) {
    timeoutSeconds = optionalInt(rawBudget.timeoutSeconds, 900, 'REFINEMENT_INVALID_RECORD', 'budget.timeoutSeconds');
  } else if (Object.hasOwn(rawBudget, 'maxWallTimeMs') && rawBudget.maxWallTimeMs !== undefined && rawBudget.maxWallTimeMs !== null) {
    const ms = optionalInt(rawBudget.maxWallTimeMs, 900000, 'REFINEMENT_INVALID_RECORD', 'budget.maxWallTimeMs');
    timeoutSeconds = Math.max(60, Math.round(ms / 1000));
  } else {
    timeoutSeconds = 900;
  }
  const budget = {
    maxRounds: optionalInt(rawBudget.maxRounds, 8, 'REFINEMENT_INVALID_RECORD', 'budget.maxRounds'),
    maxWorkers: optionalInt(rawBudget.maxWorkers, 2, 'REFINEMENT_INVALID_RECORD', 'budget.maxWorkers'),
    maxFacts: optionalInt(rawBudget.maxFacts, 64, 'REFINEMENT_INVALID_RECORD', 'budget.maxFacts'),
    timeoutSeconds,
  };

  const rawMetrics = optionalPlainObject(raw.metrics, 'REFINEMENT_INVALID_RECORD', 'task.metrics');
  const metrics = {
    ...rawMetrics,
    factsRead: optionalInt(rawMetrics.factsRead, 0, 'REFINEMENT_INVALID_RECORD', 'metrics.factsRead'),
    newFactsAdded: optionalInt(rawMetrics.newFactsAdded, 0, 'REFINEMENT_INVALID_RECORD', 'metrics.newFactsAdded'),
    verificationsRun: optionalInt(rawMetrics.verificationsRun, 0, 'REFINEMENT_INVALID_RECORD', 'metrics.verificationsRun'),
    importedFactsCount: optionalInt(rawMetrics.importedFactsCount, 0, 'REFINEMENT_INVALID_RECORD', 'metrics.importedFactsCount'),
  };

  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    scope,
    budget,
    metrics,
    statusHistory: optionalObjectArray(raw.statusHistory, 'REFINEMENT_INVALID_RECORD', 'task.statusHistory'),
    candidateReview: optionalNullablePlainObject(raw.candidateReview, 'REFINEMENT_INVALID_RECORD', 'task.candidateReview'),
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
    activeTaskId: optionalNullableString(raw.activeTaskId, 'REFINEMENT_INDEX_CORRUPT', 'activeTaskId'),
    branches: optionalPlainObject(raw.branches, 'REFINEMENT_INDEX_CORRUPT', 'branches'),
    tasks: optionalPlainObject(raw.tasks, 'REFINEMENT_INDEX_CORRUPT', 'tasks'),
    discoveryReviews: optionalPlainObject(raw.discoveryReviews, 'REFINEMENT_INDEX_CORRUPT', 'discoveryReviews'),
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
  if (Object.hasOwn(raw, 'archived') && raw.archived !== undefined && raw.archived !== null) {
    check(typeof raw.archived === 'boolean', 'PAPER_META_INVALID', 'corrupt paper.json: archived must be boolean');
  }
  if (Object.hasOwn(raw, 'sources') && raw.sources !== undefined && raw.sources !== null) {
    check(Array.isArray(raw.sources), 'PAPER_META_INVALID', 'corrupt paper.json: sources must be an array');
  }

  const sources = Array.isArray(raw.sources)
    ? raw.sources.map((src) => {
      check(isPlainObject(src) && typeof src.projectId === 'string' && src.projectId.length > 0,
        'PAPER_META_INVALID', 'corrupt source entry in paper.json');
      if (Object.hasOwn(src, 'artifactId') && src.artifactId !== undefined && src.artifactId !== null) {
        check(typeof src.artifactId === 'string', 'PAPER_META_INVALID', 'corrupt source.artifactId in paper.json');
      }
      return {
        ...structuredClone(src),
        headlineFactIds: optionalStringArray(src, 'headlineFactIds', 'PAPER_META_INVALID', 'source.headlineFactIds'),
        bindingMode: src.artifactId ? 'proof_artifact' : src.proofPins ? 'project_proofs' : 'legacy_project',
      };
    })
    : [];

  return {
    ...structuredClone(raw),
    schemaVersion: 1,
    archived: Boolean(raw.archived),
    sources,
    versions: optionalStringArray(raw, 'versions', 'PAPER_META_INVALID', 'versions'),
  };
}

/** Normalize Paper Studio REFINEMENT_PROPOSALS.json payload into a clean array of proposal records.
 *  Strictly rejects corrupt containers or corrupt entries so subsequent writes can NEVER overwrite existing proposals. */
export function loadPaperProposals(raw) {
  let list;
  if (Array.isArray(raw)) {
    list = raw;
  } else {
    check(isPlainObject(raw), 'PAPER_PROPOSALS_INVALID', 'corrupt REFINEMENT_PROPOSALS.json');
    const schemaVersion = raw.schemaVersion ?? 1;
    check(schemaVersion === 1, 'PAPER_PROPOSALS_INVALID', `Unsupported proposals schemaVersion: ${String(schemaVersion)}`);
    check(Array.isArray(raw.proposals), 'PAPER_PROPOSALS_INVALID', 'corrupt REFINEMENT_PROPOSALS.json: proposals must be an array');
    list = raw.proposals;
  }
  return list.map(normalizeProposalEntry);
}

function normalizeProposalEntry(p) {
  check(isPlainObject(p), 'PAPER_PROPOSALS_INVALID', 'corrupt proposal entry in REFINEMENT_PROPOSALS.json');
  check(typeof p.proposalId === 'string' && p.proposalId.length > 0,
    'PAPER_PROPOSALS_INVALID', 'corrupt proposal entry: missing proposalId');
  const rawScope = optionalPlainObject(p.suggestedScope, 'PAPER_PROPOSALS_INVALID', 'proposal.suggestedScope');
  if (Object.hasOwn(rawScope, 'taskType') && rawScope.taskType !== undefined && rawScope.taskType !== null) {
    check(typeof rawScope.taskType === 'string' && rawScope.taskType.length > 0,
      'PAPER_PROPOSALS_INVALID', 'corrupt proposal.suggestedScope.taskType');
  }
  return {
    ...structuredClone(p),
    schemaVersion: p.schemaVersion ?? 1,
    targetFactIds: optionalStringArray(p, 'targetFactIds', 'PAPER_PROPOSALS_INVALID', 'proposal.targetFactIds'),
    affectedSections: optionalStringArray(p, 'affectedSections', 'PAPER_PROPOSALS_INVALID', 'proposal.affectedSections'),
    suggestedScope: {
      ...rawScope,
      taskType: typeof rawScope.taskType === 'string' ? rawScope.taskType : 'replace',
      forbidFactIds: optionalStringArray(rawScope, ['forbidFactIds', 'forbiddenFactIds'], 'PAPER_PROPOSALS_INVALID', 'suggestedScope.forbidFactIds'),
      preserveFactIds: optionalStringArray(rawScope, ['preserveFactIds', 'requiredFactIds'], 'PAPER_PROPOSALS_INVALID', 'suggestedScope.preserveFactIds'),
      preferredMethods: optionalStringArray(rawScope, ['preferredMethods', 'preferMethods'], 'PAPER_PROPOSALS_INVALID', 'suggestedScope.preferredMethods'),
      excludedMethods: optionalStringArray(rawScope, ['excludedMethods', 'avoidMethods'], 'PAPER_PROPOSALS_INVALID', 'suggestedScope.excludedMethods'),
    },
  };
}

function mapGoalStateToLifecycle(goalState) {
  if (goalState === 'completed') return 'completed';
  if (goalState === 'paused' || goalState === 'stopped' || goalState === 'blocked') return 'paused';
  return 'active';
}

function normalizeDerivedFrom(rawDerived, selfProjectId) {
  if (rawDerived === undefined || rawDerived === null) return null;
  check(isPlainObject(rawDerived), 'PROJECT_RECORD_INVALID', 'Corrupt derivedFrom: expected plain object');
  check(typeof rawDerived.sourceProjectId === 'string' && PROJECT_ID_RE.test(rawDerived.sourceProjectId)
    && rawDerived.sourceProjectId !== selfProjectId,
  'PROJECT_RECORD_INVALID', 'Corrupt derivedFrom.sourceProjectId');
  check(typeof rawDerived.sourceArtifactId === 'string' && ARTIFACT_ID_RE.test(rawDerived.sourceArtifactId),
    'PROJECT_RECORD_INVALID', 'Corrupt derivedFrom.sourceArtifactId');
  let sourceArtifactFamilyId = null;
  if (Object.hasOwn(rawDerived, 'sourceArtifactFamilyId')
      && rawDerived.sourceArtifactFamilyId !== undefined && rawDerived.sourceArtifactFamilyId !== null) {
    check(typeof rawDerived.sourceArtifactFamilyId === 'string' && rawDerived.sourceArtifactFamilyId.trim().length > 0,
      'PROJECT_RECORD_INVALID', 'Corrupt derivedFrom.sourceArtifactFamilyId');
    sourceArtifactFamilyId = rawDerived.sourceArtifactFamilyId;
  }
  check(typeof rawDerived.sourceContentHash === 'string' && SHA256_RE.test(rawDerived.sourceContentHash),
    'PROJECT_RECORD_INVALID', 'Corrupt derivedFrom.sourceContentHash');
  check(typeof rawDerived.mode === 'string' && VALID_DERIVED_MODES.has(rawDerived.mode),
    'PROJECT_RECORD_INVALID', 'Corrupt derivedFrom.mode');
  const createdAt = rawDerived.createdAt;
  const validCreatedAt = (typeof createdAt === 'number' && Number.isSafeInteger(createdAt) && createdAt >= 0)
    || (typeof createdAt === 'string' && createdAt.trim().length > 0);
  check(validCreatedAt, 'PROJECT_RECORD_INVALID', 'Corrupt derivedFrom.createdAt');
  return {
    sourceProjectId: rawDerived.sourceProjectId,
    sourceArtifactId: rawDerived.sourceArtifactId,
    sourceArtifactFamilyId,
    sourceContentHash: rawDerived.sourceContentHash,
    mode: rawDerived.mode,
    createdAt,
  };
}

/**
 * Derive and strictly validate project classification & lineage metadata in memory
 * without mutating the input record or rewriting legacy project.json files on disk.
 *
 * Legacy compatibility invariants:
 * - Existing subprojects (parentProjectId non-empty or depth >= 1) ALWAYS classify as 'subproject'.
 * - Existing non-subprojects default to projectKind='primary', goalLineageId=projectId, workspaceGeneration=1.
 * - Corrupt or contradictory fields fail closed with PROJECT_RECORD_INVALID.
 */
export function normalizeProjectLineage(raw, { projectId = null, goalState = null } = {}) {
  check(isPlainObject(raw), 'PROJECT_RECORD_INVALID', 'Corrupt project.json');
  const schemaVersion = raw.schemaVersion ?? 1;
  check(schemaVersion === 1 || (schemaVersion === 2 && Array.isArray(raw.researchers)
    && !Object.hasOwn(raw, 'worker') && !Object.hasOwn(raw, 'extraWorkers')), 'PROJECT_RECORD_INVALID', `Unsupported project.json schemaVersion: ${String(schemaVersion)}`);
  check(typeof raw.projectId === 'string' && PROJECT_ID_RE.test(raw.projectId),
    'PROJECT_RECORD_INVALID', 'Corrupt project.json: invalid projectId');
  if (projectId !== null) {
    check(raw.projectId === projectId, 'PROJECT_RECORD_INVALID', 'Corrupt project.json: projectId mismatch');
  }

  let parentProjectId = null;
  if (Object.hasOwn(raw, 'parentProjectId') && raw.parentProjectId !== undefined && raw.parentProjectId !== null) {
    check(typeof raw.parentProjectId === 'string' && PROJECT_ID_RE.test(raw.parentProjectId)
      && raw.parentProjectId !== raw.projectId,
    'PROJECT_RECORD_INVALID', 'Corrupt project.json: invalid parentProjectId');
    parentProjectId = raw.parentProjectId;
  }
  let depth = null;
  if (Object.hasOwn(raw, 'depth') && raw.depth !== undefined && raw.depth !== null) {
    check(typeof raw.depth === 'number' && Number.isInteger(raw.depth) && raw.depth >= 1,
      'PROJECT_RECORD_INVALID', 'Corrupt project.json: invalid depth');
    depth = raw.depth;
  }
  if (Object.hasOwn(raw, 'archived') && raw.archived !== undefined && raw.archived !== null) {
    check(typeof raw.archived === 'boolean', 'PROJECT_RECORD_INVALID', 'Corrupt project.json: archived must be boolean');
  }

  const inferredSubproject = parentProjectId !== null || (depth !== null && depth >= 1);
  if (Object.hasOwn(raw, 'projectKind') && raw.projectKind !== undefined && raw.projectKind !== null) {
    check(typeof raw.projectKind === 'string' && VALID_PROJECT_KINDS.has(raw.projectKind),
      'PROJECT_RECORD_INVALID', `Corrupt project.json: invalid projectKind ${String(raw.projectKind)}`);
    if (inferredSubproject) {
      check(raw.projectKind === 'subproject',
        'PROJECT_RECORD_INVALID', 'Subproject record cannot be classified as primary');
    } else {
      check(raw.projectKind === 'primary',
        'PROJECT_RECORD_INVALID', 'Subproject classification requires parentProjectId or depth >= 1');
    }
  }
  const projectKind = inferredSubproject ? 'subproject' : 'primary';

  if (projectKind === 'subproject') {
    for (const primaryOnly of ['goalLineageId', 'workspaceGeneration', 'supersedesProjectId', 'supersededByProjectId', 'derivedFrom']) {
      if (Object.hasOwn(raw, primaryOnly) && raw[primaryOnly] !== undefined && raw[primaryOnly] !== null) {
        throw fail('PROJECT_RECORD_INVALID', `Subproject record cannot set primary-only field ${primaryOnly}`);
      }
    }
    let lifecycle;
    if (Object.hasOwn(raw, 'lifecycle') && raw.lifecycle !== undefined && raw.lifecycle !== null) {
      check(typeof raw.lifecycle === 'string' && VALID_SUBPROJECT_LIFECYCLES.has(raw.lifecycle),
        'PROJECT_RECORD_INVALID', `Corrupt subproject lifecycle: ${String(raw.lifecycle)}`);
      lifecycle = raw.lifecycle;
    } else {
      lifecycle = raw.archived === true ? 'archived' : mapGoalStateToLifecycle(goalState);
    }
    return {
      projectKind: 'subproject',
      goalLineageId: null,
      workspaceGeneration: null,
      supersedesProjectId: null,
      supersededByProjectId: null,
      lifecycle,
      derivedFrom: null,
    };
  }

  let goalLineageId = raw.projectId;
  if (Object.hasOwn(raw, 'goalLineageId') && raw.goalLineageId !== undefined && raw.goalLineageId !== null) {
    check(typeof raw.goalLineageId === 'string' && LINEAGE_ID_RE.test(raw.goalLineageId),
      'PROJECT_RECORD_INVALID', 'Corrupt project.json: invalid goalLineageId');
    goalLineageId = raw.goalLineageId;
  }

  let workspaceGeneration = 1;
  if (Object.hasOwn(raw, 'workspaceGeneration') && raw.workspaceGeneration !== undefined && raw.workspaceGeneration !== null) {
    check(typeof raw.workspaceGeneration === 'number' && Number.isSafeInteger(raw.workspaceGeneration)
      && raw.workspaceGeneration >= 1,
    'PROJECT_RECORD_INVALID', 'Corrupt project.json: workspaceGeneration must be a positive integer');
    workspaceGeneration = raw.workspaceGeneration;
  }

  let supersedesProjectId = null;
  if (Object.hasOwn(raw, 'supersedesProjectId') && raw.supersedesProjectId !== undefined && raw.supersedesProjectId !== null) {
    check(typeof raw.supersedesProjectId === 'string' && PROJECT_ID_RE.test(raw.supersedesProjectId)
      && raw.supersedesProjectId !== raw.projectId,
    'PROJECT_RECORD_INVALID', 'Corrupt project.json: invalid supersedesProjectId');
    supersedesProjectId = raw.supersedesProjectId;
  }
  if (supersedesProjectId !== null) {
    check(workspaceGeneration >= 2,
      'PROJECT_RECORD_INVALID', 'Corrupt project.json: supersedesProjectId requires workspaceGeneration >= 2');
  } else {
    check(workspaceGeneration === 1,
      'PROJECT_RECORD_INVALID', 'Corrupt project.json: workspaceGeneration >= 2 requires supersedesProjectId');
  }

  let supersededByProjectId = null;
  if (Object.hasOwn(raw, 'supersededByProjectId') && raw.supersededByProjectId !== undefined && raw.supersededByProjectId !== null) {
    check(typeof raw.supersededByProjectId === 'string' && PROJECT_ID_RE.test(raw.supersededByProjectId)
      && raw.supersededByProjectId !== raw.projectId
      && raw.supersededByProjectId !== supersedesProjectId,
    'PROJECT_RECORD_INVALID', 'Corrupt project.json: invalid supersededByProjectId');
    supersededByProjectId = raw.supersededByProjectId;
  }

  const derivedFrom = normalizeDerivedFrom(raw.derivedFrom, raw.projectId);
  if (derivedFrom !== null) {
    if (derivedFrom.mode === 'supersede_goal') {
      check(supersedesProjectId === derivedFrom.sourceProjectId && workspaceGeneration >= 2,
        'PROJECT_RECORD_INVALID', 'Corrupt project.json: supersede_goal derivedFrom must match supersedesProjectId');
    } else if (derivedFrom.mode === 'derive_new_goal') {
      check(supersedesProjectId === null && workspaceGeneration === 1,
        'PROJECT_RECORD_INVALID', 'Corrupt project.json: derive_new_goal must be workspaceGeneration 1 without supersedesProjectId');
    }
  }

  let lifecycle;
  if (Object.hasOwn(raw, 'lifecycle') && raw.lifecycle !== undefined && raw.lifecycle !== null) {
    check(typeof raw.lifecycle === 'string' && VALID_PRIMARY_LIFECYCLES.has(raw.lifecycle),
      'PROJECT_RECORD_INVALID', `Corrupt project.json: invalid lifecycle ${String(raw.lifecycle)}`);
    if (supersededByProjectId !== null) {
      check(raw.lifecycle === 'superseded',
        'PROJECT_RECORD_INVALID', 'Corrupt project.json: supersededByProjectId requires lifecycle "superseded"');
    } else {
      check(raw.lifecycle !== 'superseded',
        'PROJECT_RECORD_INVALID', 'Corrupt project.json: lifecycle "superseded" requires supersededByProjectId');
    }
    lifecycle = raw.lifecycle;
  } else if (supersededByProjectId !== null) {
    lifecycle = 'superseded';
  } else {
    lifecycle = raw.archived === true ? 'archived' : mapGoalStateToLifecycle(goalState);
  }

  return {
    projectKind: 'primary',
    goalLineageId,
    workspaceGeneration,
    supersedesProjectId,
    supersededByProjectId,
    lifecycle,
    derivedFrom,
  };
}

/** Normalize a Project metadata record (project.json) into a read-only domain view without mutating the input. */
export function loadProjectMeta(raw, { projectId = null, goalState = null } = {}) {
  const lineage = normalizeProjectLineage(raw, { projectId, goalState });
  return {
    ...structuredClone(raw),
    schemaVersion: raw.schemaVersion ?? 1,
    ...lineage,
  };
}
