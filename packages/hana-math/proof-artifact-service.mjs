// Proof Artifact management service (Phase 1B).
// Manages first-class immutable Proof Artifacts (versioned closures Cl_V(R_V)) with:
//   - strict 3-row permission matrix (unfinished vs completed; goal_proof vs independent_result)
//   - strict target-coverage gate (never inferring coverage from legacy completed flag or human-only sign-off)
//   - independent artifactFamilyId lineages (goal-proof canonical chain vs per-family independent results)
//   - immutable validationSnapshot & contentHash separated from live dynamic currentValidity
//   - embedded evidence persistence guarantee (readable even if source project is archived/removed)
//   - atomic serialized persistence & dual-semantics Restore
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { factSections } from './fact-sections.mjs';
import { MAX_TARGET_STATEMENT_BYTES } from './tool-contracts.mjs';
import { assertProofPin, selectedProofId } from './proof-artifact-pins.mjs';
import { createContextStore, contextId } from './context-service.mjs';
import { createProjectCoreAccess, PROJECT_CORE_STATE_PERSISTED } from './project-core-access.mjs';
import {
  resolveCoversOriginalGoal,
  loadProofArtifact,
  loadProofArtifactIndex,
} from './data-compat.mjs';
import { queryListItems } from './id-resolver.mjs';
import { intactArtifact } from './horizons/integrity.mjs';
import { isProjectSuperseded } from './project/primitives.mjs';
import {
  evaluateUpstreamSeedProvenance,
  readSeedsStore,
} from './seed-provenance.mjs';

export const PROOF_ARTIFACT_SCHEMA_VERSION = 1;
export const PROOF_ARTIFACT_KINDS = Object.freeze(['goal_proof', 'independent_result']);
export const GOAL_PROOF_FAMILY_ID = 'goal-proof';
export const ARTIFACT_ID_RE = /^pa-[a-f0-9]{12}$/;
export const FAMILY_ID_RE = /^(?:goal-proof|fam-[a-f0-9]{12})$/;
const FACT_ID_RE = /^[a-f0-9]{16}$/;
const DISPLAY_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const MAX_ROOT_FACTS = 64;
const MAX_CLOSURE_FACTS = 512;
const MAX_TITLE_BYTES = 200;
const MAX_DESCRIPTION_BYTES = 8 * 1024;
const MAX_ARTIFACT_FILE_BYTES = 16 * 1024 * 1024;
const COVERAGE_BASES = new Set(['verified_concluding_fact', 'human_confirmation_only', 'legacy_completed_flag']);
const TRUSTED_VERIFIER_ATTESTATIONS = new WeakSet();

/** Mint an unforgeable in-process Verifier Goal-Coverage attestation (plain JSON from untrusted callers is rejected). */
export function mintVerifierCoverageAttestation({ verifierSessionId, goalId = null, concludingFactId, concludingFactSha256, targetStatementSha256 }) {
  check(typeof verifierSessionId === 'string' && verifierSessionId.trim().length > 0 && verifierSessionId.length <= 128,
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'verifierSessionId is required');
  check(typeof concludingFactId === 'string' && FACT_ID_RE.test(concludingFactId),
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Valid concludingFactId is required');
  check(typeof concludingFactSha256 === 'string' && /^[a-f0-9]{64}$/.test(concludingFactSha256),
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Valid concludingFactSha256 is required');
  check(typeof targetStatementSha256 === 'string' && /^[a-f0-9]{64}$/.test(targetStatementSha256),
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Valid targetStatementSha256 is required');
  const attestation = Object.freeze({
    verdict: 'correct',
    verifierSessionId: verifierSessionId.trim(),
    goalId: typeof goalId === 'string' && goalId.trim() ? goalId.trim() : null,
    concludingFactId,
    concludingFactSha256,
    targetStatementSha256,
  });
  TRUSTED_VERIFIER_ATTESTATIONS.add(attestation);
  return attestation;
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details && typeof details === 'object') err.details = details;
  return err;
}

function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

function cleanText(value, maxBytes, code, { required = false, singleLine = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw fail(code, 'Required text field is missing');
    return null;
  }
  check(typeof value === 'string' && !value.includes('\0'), code, 'Text must be a string without NUL bytes');
  if (singleLine) check(!/[\x00-\x1f\x7f]/.test(value), code, 'Text must be single-line');
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw fail(code, 'Required text field cannot be blank');
    return null;
  }
  check(Buffer.byteLength(trimmed, 'utf8') <= maxBytes, code, `Text exceeds ${maxBytes} bytes`);
  return trimmed;
}

function normalizeRootFactIds(raw) {
  check(Array.isArray(raw) && raw.length >= 1 && raw.length <= MAX_ROOT_FACTS,
    'PROOF_ARTIFACT_INVALID_INPUT', `rootFactIds must contain 1..${MAX_ROOT_FACTS} fact IDs`);
  const out = [];
  const seen = new Set();
  for (const id of raw) {
    check(typeof id === 'string' && FACT_ID_RE.test(id),
      'PROOF_ARTIFACT_INVALID_INPUT', `Invalid factId: ${String(id)}`);
    check(!seen.has(id), 'PROOF_ARTIFACT_INVALID_INPUT', `Duplicate root factId: ${id}`);
    seen.add(id);
    out.push(id);
  }
  return out;
}

function nextDisplayVersion(existingCount) {
  if (!Number.isSafeInteger(existingCount) || existingCount <= 0) return 'v1.0';
  return `v1.${existingCount}`;
}

function makeArtifactId() {
  return `pa-${randomBytes(6).toString('hex')}`;
}

function makeFamilyId() {
  return `fam-${randomBytes(6).toString('hex')}`;
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function readClosureFacts(projectId, extracted, invokeCore) {
  if (!extracted.bodiesOmitted) return extracted.facts;
  const facts = [];
  for (const item of extracted.facts) {
    const { factId } = item;
    const { markdown } = await invokeCore(projectId, 'fact_get', {
      fact_id: factId, ...(item.proofId ? { proof_id: item.proofId } : {}),
    });
    check(typeof markdown === 'string' && sha256Hex(markdown) === extracted.proofManifest.factDigests[factId],
      'PROOF_FACT_TAMPERED', `Fact ${factId} changed since closure extraction`);
    facts.push({ ...item, ...factSections(markdown, factId), ...(item.proofId ? { rawMarkdown: markdown } : {}) });
  }
  return facts;
}

export function completionTarget(problem, factIds, factStatements) {
  const goal = normalizeStatement(problem);
  const concludingFactId = goal && factIds.find(id => normalizeStatement(factStatements[id]) === goal);
  if (concludingFactId) return { artifactKind: 'goal_proof', targetStatement: problem, concludingFactId };
  const statements = factIds.map(id => factStatements[id]).join('\n\n');
  // The full propositions always live in artifact.facts, even for an oversized collection.
  return { artifactKind: 'independent_result', targetStatement: Buffer.byteLength(statements) <= MAX_TARGET_STATEMENT_BYTES
    ? statements : factIds.join(', ') };
}

function goalTarget(projectInfo, requestedTarget) {
  const problem = projectInfo.problemText;
  const normalized = normalizeStatement(problem);
  check(typeof problem === 'string' && normalized
    && (requestedTarget === null || normalizeStatement(requestedTarget) === normalized),
  'PROOF_TARGET_COVERAGE_UNVERIFIED', 'The target must match the full original problem');
  return cleanText(problem, MAX_TARGET_STATEMENT_BYTES, 'PROOF_TARGET_COVERAGE_UNVERIFIED', { required: true });
}

/** Deterministic normalization for exact mathematical statement identity checks (no heuristic equivalence). */
export function normalizeStatement(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。]+$/, '')
    .trim();
}

function normalizeCompletionFactIds(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const id of raw) {
    if (typeof id === 'string' && FACT_ID_RE.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function validateVerifierCoverageAttestation(raw, { goalId, concludingFactId, concludingFactSha256, targetStatementSha256 }) {
  if (raw === undefined || raw === null) return null;
  check(TRUSTED_VERIFIER_ATTESTATIONS.has(raw), 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    'Untrusted or unbranded verifierCoverageAttestation rejected');
  check(isPlainObject(raw), 'PROOF_TARGET_COVERAGE_UNVERIFIED', 'verifierCoverageAttestation must be an object');
  check(raw.verdict === 'correct', 'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation verdict must be "correct"');
  check(typeof raw.verifierSessionId === 'string' && raw.verifierSessionId.trim().length > 0 && raw.verifierSessionId.length <= 128,
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation requires verifierSessionId');
  check(raw.concludingFactId === concludingFactId, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    'Verifier coverage attestation concludingFactId mismatch');
  check(typeof raw.concludingFactSha256 === 'string' && raw.concludingFactSha256 === concludingFactSha256,
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation concludingFactSha256 mismatch');
  check(typeof raw.targetStatementSha256 === 'string' && raw.targetStatementSha256 === targetStatementSha256,
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation targetStatementSha256 mismatch');
  if (goalId && raw.goalId !== undefined && raw.goalId !== null) {
    check(raw.goalId === goalId, 'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation goalId mismatch');
  }
  return {
    verifierSessionId: raw.verifierSessionId.trim(),
    goalId: raw.goalId ?? goalId ?? null,
    concludingFactId,
    concludingFactSha256,
    targetStatementSha256,
  };
}

async function ensureSafeDir(dirPath, rootDir) {
  const boundary = path.resolve(rootDir);
  const resolved = path.resolve(dirPath);
  check(resolved === boundary || resolved.startsWith(`${boundary}${path.sep}`),
    'PROOF_ARTIFACT_UNSAFE_PATH', 'Path escapes data root');
  const rootStat = await fs.lstat(boundary);
  check(!rootStat.isSymbolicLink() && rootStat.isDirectory(),
    'PROOF_ARTIFACT_UNSAFE_PATH', 'Data root is invalid');
  const rel = path.relative(boundary, resolved);
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = boundary;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Unsafe directory component');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      try { await fs.mkdir(cur, { mode: 0o700 }); } catch (mkErr) { if (mkErr?.code !== 'EEXIST') throw mkErr; }
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Unsafe directory component');
    }
  }
  return resolved;
}

async function atomicWriteJson(filePath, rootDir, payload) {
  const target = path.resolve(filePath);
  const dir = path.dirname(target);
  await ensureSafeDir(dir, rootDir);
  const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  check(bytes.length <= MAX_ARTIFACT_FILE_BYTES, 'PROOF_ARTIFACT_TOO_LARGE', 'Artifact JSON exceeds 16 MiB limit');
  try {
    const existing = await fs.lstat(target);
    check(!existing.isSymbolicLink() && existing.isFile(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Target is not a regular file');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const tmp = `${target}.${randomUUID()}.tmp`;
  const handle = await fs.open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

async function safeReadJson(filePath, rootDir) {
  const target = path.resolve(filePath);
  const boundary = path.resolve(rootDir);
  check(target.startsWith(`${boundary}${path.sep}`), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Path escapes data root');
  // Verify no symlinks along path inside rootDir
  const parts = path.relative(boundary, target).split(path.sep).filter(Boolean);
  let cur = boundary;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    const st = await fs.lstat(cur);
    check(!st.isSymbolicLink(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Symlink refused');
    if (i < parts.length - 1) check(st.isDirectory(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Non-directory parent');
  }
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await handle.stat();
    check(st.isFile() && st.size <= MAX_ARTIFACT_FILE_BYTES, 'PROOF_ARTIFACT_INVALID_RECORD', 'Invalid artifact file');
    const raw = await handle.readFile();
    return JSON.parse(raw.toString('utf8'));
  } finally {
    await handle.close();
  }
}

function makeEmptyIndex(projectId) {
  return {
    schemaVersion: PROOF_ARTIFACT_SCHEMA_VERSION,
    projectId,
    canonicalArtifactId: null,
    families: {},
    artifacts: {},
    history: [],
    updatedAt: null,
  };
}

function summarizeArtifact(artifact) {
  const coversOriginalGoal = resolveCoversOriginalGoal(artifact);
  return {
    artifactId: artifact.artifactId,
    artifactFamilyId: artifact.artifactFamilyId,
    projectId: artifact.projectId,
    goalId: artifact.goalId ?? null,
    artifactKind: artifact.artifactKind,
    coversOriginalGoal,
    displayVersion: artifact.displayVersion,
    title: artifact.title ?? null,
    description: artifact.description ?? null,
    targetStatement: artifact.targetStatement,
    parentArtifactIds: Array.isArray(artifact.parentArtifactIds) ? [...artifact.parentArtifactIds] : [],
    rootFactIds: [...artifact.rootFactIds],
    closureFactIds: [...artifact.proofManifest.closureFactIds],
    factCount: artifact.proofManifest.factCount,
    edgeCount: artifact.proofManifest.edgeCount,
    maxDepth: artifact.proofManifest.maxDepth,
    externalRefCount: Array.isArray(artifact.externalRefs) ? artifact.externalRefs.length : 0,
    contentHash: artifact.contentHash,
    // Keep the mathematical contentHash protocol unchanged. Bind the exact versioned
    // record (including attribution and raw Markdown) separately at the commit point.
    ...(artifact.proofManifest.proofIds ? { recordHash: sha256Hex(JSON.stringify(artifact)) } : {}),
    validationSnapshot: structuredClone(artifact.validationSnapshot),
    ...(isPlainObject(artifact.refinementMetadata?.decisionIdentity)
      ? { refinementDecisionIdentity: structuredClone(artifact.refinementMetadata.decisionIdentity) }
      : {}),
    createdAt: artifact.createdAt,
    createdBy: artifact.createdBy,
  };
}

function permissionsForProjectState(projectState, completionFactIds = [], { isSuperseded = false } = {}) {
  const completed = projectState === 'completed';
  const activeGoal = projectState === 'active';
  const superseded = isSuperseded === true;
  const normalizedIds = normalizeCompletionFactIds(completionFactIds);
  return Object.freeze({
    projectState: projectState || 'unknown',
    isCompleted: completed,
    isActiveGoal: activeGoal,
    isSuperseded: superseded,
    canExtractIndependent: true,
    canExtractGoalProof: completed,
    canPromoteCanonical: true,
    canRefine: !activeGoal && !superseded,
    canRefineIndependent: !activeGoal && !superseded,
    canRefineGoalProof: !activeGoal && !superseded,
    completionFactIds: Object.freeze(normalizedIds),
  });
}

function hasExactFields(value, keys) {
  return isPlainObject(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validateFactEvidence(dto, projectId, factId) {
  const validIds = ids => Array.isArray(ids) && ids.length <= MAX_CLOSURE_FACTS && new Set(ids).size === ids.length
    && [...ids].every(id => typeof id === 'string' && FACT_ID_RE.test(id));
  const manifest = dto?.proofManifest;
  const ids = manifest?.closureFactIds, digests = manifest?.factDigests;
  check(hasExactFields(dto, ['projectId', 'factId', 'statement', 'predecessors', 'sha256', 'pruned', 'proofManifest'])
    && dto.projectId === projectId && dto.factId === factId && typeof dto.pruned === 'boolean'
    && typeof dto.statement === 'string' && dto.statement.trim() && !dto.statement.includes('\0')
    && hasExactFields(manifest, ['closureFactIds', 'factDigests'])
    && validIds(ids) && ids.includes(factId) && hasExactFields(digests, ids)
    && ids.every(id => typeof digests[id] === 'string' && /^[a-f0-9]{64}$/.test(digests[id]))
    && dto.sha256 === digests[factId] && validIds(dto.predecessors)
    && (ids.length === 1 || dto.predecessors.length > 0)
    && dto.predecessors.every(id => id !== factId && Object.hasOwn(digests, id)),
  'PROOF_ARTIFACT_CORE_INVALID', 'Unexpected response from proof_fact_evidence');
}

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
        fail('PROOF_FACT_PRUNED', msg, { prunedFactIds, recoveryAction: 'objective_fact_prune.restore' }),
        { prunedFactIds, recoveryAction: 'objective_fact_prune.restore' },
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

/**
 * Create the Proof Artifact persistence & version management service.
 *
 * Options:
 * - sdk: Hana App SDK (provides dataDir and tasks)
 * - dataDir: explicit root override for unit tests
 * - createCore: Python Core factory (used via createProjectCoreAccess)
 * - callCore: optional test injection `async (projectId, operation, args) => result`
 * - resolveProjectState: optional `async (projectId) => { exists, state, goalId, title, problemText }`
 * - store: optional createContextStore(dataDir)
 */
export function createProofArtifactService({
  sdk = null,
  dataDir = sdk?.dataDir,
  createCore = null,
  callCore = null,
  resolveProjectState = null,
  store = null,
  withFactMutationLock = null,
  author = 'proof-artifact-service',
} = {}) {
  check(typeof dataDir === 'string' && path.isAbsolute(dataDir), 'PROOF_ARTIFACT_INVALID_CONFIG', 'Absolute dataDir is required');
  const rootDir = path.resolve(dataDir);
  const ctxStore = store || createContextStore(rootDir);

  const projectLocks = new Map();
  const corePool = new Map();
  const coreQueues = new Map();
  let disposed = false;

  const runWithFactLock = typeof withFactMutationLock === 'function'
    ? (projectId, fn) => withFactMutationLock(projectId, fn)
    : (_projectId, fn) => fn();

  /**
   * Direct on-disk fact-graph liveness check executed INSIDE the shared fact-mutation
   * critical section right before atomic index.json commit (Blocker 02 fix).
   * Eliminates the revoke-vs-publish race even when a concurrent fact_revoke completed
   * after the last Core RPC returned and before pointer flip!
   */
  async function assertClosureLiveOnDisk(projectId, closureFactIds, factDigests = {}, {
    revokedCode = 'PROOF_FACT_REVOKED', restoring = false, proofIds = {},
  } = {}) {
    const fgRoot = path.join(rootDir, 'context', 'projects', projectId, 'shared', 'fact_graph');
    const factsDir = path.join(fgRoot, 'facts');
    const prunedDir = path.join(fgRoot, '_pruned');
    const revokedDir = path.join(fgRoot, '_revoked');
    let hasFactGraphDir = false;
    for (const candidateDir of [factsDir, revokedDir, prunedDir]) {
      try {
        const st = await fs.stat(candidateDir);
        if (st.isDirectory()) {
          hasFactGraphDir = true;
          break;
        }
      } catch {
        // continue
      }
    }
    if (!hasFactGraphDir) {
      check(!Object.keys(proofIds).length, revokedCode, 'Source proof graph unavailable before atomic commit');
      return { prunedFactIds: [] };
    }

    const seedsStore = await readSeedsStore(rootDir, projectId);
    const localInvalidatedSeeds = seedsStore && seedsStore.version === 2 && isPlainObject(seedsStore.invalidated)
      ? seedsStore.invalidated
      : null;

    const prunedFactIds = [];
    for (const fid of closureFactIds || []) {
      check(typeof fid === 'string' && FACT_ID_RE.test(fid), 'PROOF_FACT_TAMPERED', 'Invalid closure fact ID');
      if (localInvalidatedSeeds && Object.hasOwn(localInvalidatedSeeds, fid)) {
        throw fail(revokedCode, `Seed fact ${fid} is locally invalidated; atomic artifact commit blocked.`, { invalidatedSeedFactId: fid });
      }
      const revokedPath = path.join(revokedDir, `${fid}.md`);
      const factPath = path.join(factsDir, `${fid}.md`);
      const prunedPath = path.join(prunedDir, `${fid}.md`);
      let isRevoked = false;
      try {
        await fs.access(revokedPath);
        isRevoked = true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (isRevoked) {
        throw fail(revokedCode, `Fact ${fid} was revoked before atomic artifact commit; publish blocked.`, { revokedFactId: fid });
      }
      let rawBytes;
      try {
        rawBytes = await fs.readFile(factPath);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          let prunedBytes = null;
          try {
            prunedBytes = await fs.readFile(prunedPath);
          } catch (pErr) {
            if (pErr?.code !== 'ENOENT') throw pErr;
          }
          if (prunedBytes !== null) {
            if (!restoring) {
              throw Object.assign(
                fail('PROOF_FACT_PRUNED', `Fact ${fid} is pruned; have the project Main call objective_fact_prune.restore with factIds to restore it before extracting a new proof.`, {
                  prunedFactIds: [fid],
                  missingFactId: fid,
                  recoveryAction: 'objective_fact_prune.restore',
                }),
                { prunedFactIds: [fid], recoveryAction: 'objective_fact_prune.restore' },
              );
            }
            rawBytes = prunedBytes;
            prunedFactIds.push(fid);
          } else {
            throw fail(revokedCode, `Fact ${fid} is missing or revoked before atomic artifact commit; publish blocked.`, { missingFactId: fid });
          }
        } else {
          throw err;
        }
      }
      await assertProofPin(ctxStore, projectId, fid, rawBytes, {
        proofId: proofIds[fid], sha256: factDigests?.[fid], historical: restoring, revokedCode,
      });
    }

    const upstream = await evaluateUpstreamSeedProvenance(rootDir, projectId, closureFactIds || []);
    if (upstream.status === 'invalid') {
      const firstId = upstream.upstreamRevokedFactIds[0]
        || upstream.upstreamInvalidatedFactIds[0]
        || upstream.upstreamTamperedFactIds[0]
        || null;
      throw fail(revokedCode, `Upstream seeded dependency ${firstId || ''} is invalid/revoked; atomic artifact commit blocked.`, {
        upstreamRevokedFactIds: upstream.upstreamRevokedFactIds,
        upstreamInvalidatedFactIds: upstream.upstreamInvalidatedFactIds,
        upstreamTamperedFactIds: upstream.upstreamTamperedFactIds,
      });
    }
    return { prunedFactIds };
  }

  function assertOpen() {
    check(!disposed, 'PROOF_ARTIFACT_DISPOSED', 'ProofArtifactService has been disposed');
  }

  function withProjectLock(projectId, fn) {
    const prev = projectLocks.get(projectId) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => {}, () => {});
    projectLocks.set(projectId, tail);
    tail.finally(() => {
      if (projectLocks.get(projectId) === tail) projectLocks.delete(projectId);
    });
    return run;
  }

  function projectDir(projectId) {
    return path.join(rootDir, 'proof-artifacts', projectId);
  }

  function indexPath(projectId) {
    return path.join(projectDir(projectId), 'index.json');
  }

  function artifactPath(projectId, artifactId) {
    return path.join(projectDir(projectId), 'artifacts', `${artifactId}.json`);
  }

  async function readIndex(projectId) {
    try {
      const idx = await safeReadJson(indexPath(projectId), rootDir);
      return loadProofArtifactIndex(idx, { projectId });
    } catch (err) {
      if (err?.code === 'ENOENT') return makeEmptyIndex(projectId);
      throw err;
    }
  }

  async function saveIndex(projectId, idx) {
    idx.updatedAt = new Date().toISOString();
    await atomicWriteJson(indexPath(projectId), rootDir, idx);
  }

  async function readArtifactRecord(projectId, artifactId, summary = null) {
    check(typeof artifactId === 'string' && ARTIFACT_ID_RE.test(artifactId),
      'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid artifactId');
    try {
      const rec = await safeReadJson(artifactPath(projectId, artifactId), rootDir);
      if (rec?.proofManifest?.proofIds || summary?.recordHash) {
        const committed = summary ?? (await readIndex(projectId)).artifacts[artifactId];
        check(committed?.recordHash === sha256Hex(JSON.stringify(rec)) && committed.contentHash === rec.contentHash,
          'PROOF_ARTIFACT_INTEGRITY', 'Pinned proof artifact differs from its committed record');
      }
      return loadProofArtifact(rec, { projectId, artifactId });
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('PROOF_ARTIFACT_NOT_FOUND', `Proof artifact ${artifactId} not found`);
      throw err;
    }
  }

  async function invokeCore(projectId, operation, args) {
    if (typeof callCore === 'function') {
      try { return await callCore(projectId, operation, args); }
      catch (err) { throw mapCoreError(err); }
    }
    check(sdk && typeof createCore === 'function', 'PROOF_ARTIFACT_CORE_UNAVAILABLE', 'Python Core adapter is unavailable');
    const prev = coreQueues.get(projectId) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    coreQueues.set(projectId, prev.catch(() => {}).then(() => gate));
    await prev.catch(() => {});
    try {
      let access = corePool.get(projectId);
      if (!access) {
        access = createProjectCoreAccess(sdk, {
          projectId,
          author,
          createCore,
          onState: () => PROJECT_CORE_STATE_PERSISTED,
        });
        corePool.set(projectId, access);
      }
      return await access.call(operation, args);
    } catch (err) {
      throw mapCoreError(err);
    } finally {
      release();
    }
  }

  async function defaultResolveProjectState(projectId) {
    let meta = null;
    try { meta = await ctxStore.readJson(`research/projects/${projectId}/project.json`); }
    catch (err) { if (err?.code !== 'ENOENT') throw err; }
    let goalState = 'unmanaged';
    let goalId = null;
    let completionFactIds = [];
    let completionAt = null;
    // Prefer authoritative MainControl goal record (research/main-controls/<pid>.json),
    // falling back to research/projects/<pid>/goal.json for legacy/synthetic fixtures.
    let g = null;
    try { g = await ctxStore.readJson(`research/main-controls/${projectId}.json`); }
    catch { g = null; }
    if (!isPlainObject(g)) {
      try { g = await ctxStore.readJson(`research/projects/${projectId}/goal.json`); }
      catch { g = null; }
    }
    if (isPlainObject(g)) {
      if (typeof g.state === 'string') goalState = g.state;
      if (typeof g.goalId === 'string') goalId = g.goalId;
      if (isPlainObject(g.completion)) {
        completionFactIds = normalizeCompletionFactIds(g.completion.factIds);
        if (Number.isSafeInteger(g.completion.at)) completionAt = g.completion.at;
      } else if (Array.isArray(g.completionFactIds)) {
        completionFactIds = normalizeCompletionFactIds(g.completionFactIds);
      }
    }
    let problemText = null;
    try {
      problemText = (await ctxStore.read(`context/projects/${projectId}/shared/PROBLEM.md`)).toString('utf8');
    } catch {
      try {
        problemText = (await ctxStore.read(`context/projects/${projectId}/main/PROBLEM.md`)).toString('utf8');
      } catch { problemText = null; }
    }
    return {
      exists: Boolean(meta),
      state: goalState,
      goalId,
      completionFactIds,
      completionAt,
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

  async function sourceFactGraphPresent(projectId) {
    if (typeof callCore === 'function') return true;
    try {
      const st = await fs.lstat(path.join(rootDir, 'context', 'projects', projectId, 'shared', 'fact_graph'));
      return !st.isSymbolicLink() && st.isDirectory();
    } catch {
      return false;
    }
  }

  /** Dynamically check current mathematical validity against live fact_graph without mutating immutable snapshots. */
  async function evaluateCurrentValidity(projectId, artifact, policy) {
    const checkedAt = new Date().toISOString();
    const present = await sourceFactGraphPresent(projectId);
    if (!present) {
      return {
        status: 'source_unavailable',
        checkedAt,
        sourceAvailable: false,
        revokedFactIds: [],
        missingFactIds: [],
        tamperedFactIds: [],
        revocationReasons: {},
        reason: 'Source project fact_graph is no longer present on disk; preserved immutable evidence snapshot remains readable.',
      };
    }
    try {
      const res = await invokeCore(projectId, 'proof_artifact_check_validity', {
        closureFactIds: artifact.proofManifest.closureFactIds,
        factDigests: artifact.proofManifest.factDigests,
      });
      const localStatus = res.status === 'valid' ? 'valid' : 'invalid';
      const invalidatedSeedFactIds = Array.isArray(res.invalidatedSeedFactIds) ? res.invalidatedSeedFactIds : [];
      const invalidationReasons = isPlainObject(res.invalidationReasons) ? res.invalidationReasons : {};
      const upstream = await evaluateUpstreamSeedProvenance(rootDir, projectId, artifact.proofManifest.closureFactIds, policy);

      const upstreamUnavailable = upstream.upstreamUnavailableFactIds.length > 0;
      const sourceAvailable = !upstreamUnavailable;
      let finalStatus = localStatus;
      const reasonParts = [];
      if (typeof res.reason === 'string' && res.reason) {
        reasonParts.push(res.reason);
      }
      if (upstream.status === 'invalid') {
        finalStatus = 'invalid';
        if (upstream.upstreamRevokedFactIds.length > 0) {
          reasonParts.push(`upstream revoked seed dependency (${upstream.upstreamRevokedFactIds.length}): ${upstream.upstreamRevokedFactIds.join(', ')}`);
        }
        if (upstream.upstreamInvalidatedFactIds.length > 0) {
          reasonParts.push(`upstream invalidated seed dependency (${upstream.upstreamInvalidatedFactIds.length}): ${upstream.upstreamInvalidatedFactIds.join(', ')}`);
        }
        if (upstream.upstreamTamperedFactIds.length > 0) {
          reasonParts.push(`upstream seed digest mismatch (${upstream.upstreamTamperedFactIds.length}): ${upstream.upstreamTamperedFactIds.join(', ')}`);
        }
      }
      if (upstreamUnavailable) {
        if (finalStatus === 'valid') {
          finalStatus = 'source_unavailable';
        }
        reasonParts.push(`upstream source fact_graph is unavailable for seeded dependency (${upstream.upstreamUnavailableFactIds.length}): ${upstream.upstreamUnavailableFactIds.join(', ')}`);
      }

      return {
        status: finalStatus,
        checkedAt: res.checkedAt || checkedAt,
        sourceAvailable,
        revokedFactIds: Array.isArray(res.revokedFactIds) ? res.revokedFactIds : [],
        revokedProofIds: Array.isArray(res.revokedProofIds) ? res.revokedProofIds : [],
        revokedProofs: isPlainObject(res.revokedProofs) ? res.revokedProofs : {},
        invalidatedSeedFactIds,
        missingFactIds: Array.isArray(res.missingFactIds) ? res.missingFactIds : [],
        tamperedFactIds: Array.isArray(res.tamperedFactIds) ? res.tamperedFactIds : [],
        revocationReasons: isPlainObject(res.revocationReasons) ? res.revocationReasons : {},
        invalidationReasons,
        upstreamRevokedFactIds: upstream.upstreamRevokedFactIds,
        upstreamRevocationReasons: upstream.upstreamRevocationReasons,
        upstreamInvalidatedFactIds: upstream.upstreamInvalidatedFactIds,
        upstreamInvalidationReasons: upstream.upstreamInvalidationReasons,
        upstreamTamperedFactIds: upstream.upstreamTamperedFactIds,
        upstreamUnavailableFactIds: upstream.upstreamUnavailableFactIds,
        reason: finalStatus === 'valid' ? null : reasonParts.join('; '),
      };
    } catch (err) {
      return {
        status: 'source_unavailable',
        checkedAt,
        sourceAvailable: false,
        revokedFactIds: [],
        missingFactIds: [],
        tamperedFactIds: [],
        revocationReasons: {},
        reason: `Unable to evaluate live fact_graph validity (${err?.code || 'CORE_UNAVAILABLE'}).`,
      };
    }
  }

  // Internal evidence read only: policy is supplied by the caller, never via Core arguments.
  async function factEvidence(input, policy) {
    assertOpen();
    check(hasExactFields(input, ['projectId', 'factId']) && typeof input.factId === 'string' && FACT_ID_RE.test(input.factId),
      'PROOF_ARTIFACT_INVALID_INPUT', 'Expected projectId and a full factId');
    const projectId = contextId(input.projectId);
    const { factId } = input;
    await evidenceProjectInfo(projectId);
    let dto;
    try {
      dto = await invokeCore(projectId, 'proof_fact_evidence', { factId });
    } catch (err) {
      // The mapped code is useful to callers; the underlying exception may contain a disk path.
      throw fail(err.code, 'Unable to read fact evidence');
    }
    validateFactEvidence(dto, projectId, factId);
    return { ...dto, currentValidity: await evaluateCurrentValidity(projectId, dto, policy) };
  }

  /**
   * Shared Goal-coverage resolver & preflight evaluator (Wave 1B).
   * Used identically by BOTH `proofRefinement.prepareCandidateReview` (early fail-fast gate)
   * AND `proofArtifacts.extract` (final atomic commit under lock — NEVER weakened!).
   */
  function evaluateGoalCoveragePreflightSync({
    targetStatement,
    rootFactIds,
    closureFactIds,
    facts,
    concludingFactId = null,
    allowAutoSelectUniqueMatch = false,
    verifierCoverageAttestation = null,
    parentRec = null,
    allowVerification = false,
    projectInfo = {},
  }) {
    check(projectInfo.state === 'completed', 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT',
      `Cannot establish goal_proof while project state is "${projectInfo.state || 'unknown'}". Only completed projects can establish a goal_proof (coversOriginalGoal: true); extract an independent_result instead.`);

    const normTarget = normalizeStatement(targetStatement);
    const targetStatementSha256 = sha256Hex(Buffer.from(normTarget, 'utf8'));

    // Resolve concludingFactId strictly without fuzzy similarity:
    const exactMatches = [];
    for (const fid of rootFactIds) {
      const f = facts.find((x) => x.factId === fid);
      if (f && typeof f.statement === 'string' && normTarget.length > 0 && normalizeStatement(f.statement) === normTarget) {
        exactMatches.push(fid);
      }
    }

    let resolvedConcludingFactId = null;
    let autoSelectedConcludingFact = false;
    if (concludingFactId !== null && concludingFactId !== undefined) {
      check(typeof concludingFactId === 'string' && FACT_ID_RE.test(concludingFactId),
        'PROOF_ARTIFACT_INVALID_INPUT', 'concludingFactId must be a 16-hex factId');
      check(rootFactIds.includes(concludingFactId),
        'PROOF_TARGET_COVERAGE_INCOMPLETE',
        'concludingFactId must be one of rootFactIds',
        { candidates: [...rootFactIds], exactMatches });
      resolvedConcludingFactId = concludingFactId;
    } else if (rootFactIds.length === 1) {
      resolvedConcludingFactId = rootFactIds[0];
      autoSelectedConcludingFact = true;
    } else if (allowAutoSelectUniqueMatch && exactMatches.length === 1) {
      resolvedConcludingFactId = exactMatches[0];
      autoSelectedConcludingFact = true;
    } else {
      throw fail(
        'PROOF_TARGET_COVERAGE_INCOMPLETE',
        exactMatches.length > 1
          ? `Multiple candidate roots [${exactMatches.join(', ')}] strictly match targetStatement; pass concludingFactId explicitly.`
          : 'Multiple rootFactIds for goal_proof require an explicit Verifier-verified concludingFactId directly establishing targetStatement (no unique strict match found).',
        {
          candidates: [...rootFactIds],
          exactMatches,
          reason: exactMatches.length > 1 ? 'ambiguous_concluding_fact' : 'concluding_fact_required',
        },
      );
    }

    const concludingFact = facts.find((f) => f.factId === resolvedConcludingFactId);
    check(concludingFact && typeof concludingFact.statement === 'string' && typeof concludingFact.sha256 === 'string',
      'PROOF_TARGET_COVERAGE_UNVERIFIED',
      `Concluding fact ${resolvedConcludingFactId} missing from verified closure`);
    const normConcluding = normalizeStatement(concludingFact.statement);
    const statementExactMatch = normTarget.length > 0 && normTarget === normConcluding;
    const authoritativeCompletionIds = normalizeCompletionFactIds(projectInfo.completionFactIds);
    const inGoalCompletion = authoritativeCompletionIds.includes(resolvedConcludingFactId);

    if (parentRec) {
      const parentNormTarget = normalizeStatement(parentRec.targetStatement || '');
      check(parentRec.artifactKind === 'goal_proof' && parentRec.coversOriginalGoal === true
        && parentNormTarget.length > 0 && parentNormTarget === normTarget,
      'PROOF_TARGET_COVERAGE_UNVERIFIED',
      'Refinement merge cannot alter original Goal statement or promote a non-goal_proof parent (or one with unknown coverage) to goal_proof.');
    }
    const binding = {
      goalId: projectInfo.goalId ?? null,
      concludingFactId: resolvedConcludingFactId,
      concludingFactSha256: concludingFact.sha256,
      targetStatementSha256,
    };
    const validatedAttestation = validateVerifierCoverageAttestation(verifierCoverageAttestation, binding);

    if (validatedAttestation) {
      if (parentRec) check(verifierCoverageAttestation.goalId === binding.goalId, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
        'The Goal changed after coverage verification. Refresh the baseline and resubmit the candidate.');
      return {
        concludingFactId: resolvedConcludingFactId,
        autoSelectedConcludingFact,
        targetCoverageVerified: true,
        coverageEvidence: {
          basis: 'verifier_coverage_attestation',
          goalId: validatedAttestation.goalId,
          concludingFactId: resolvedConcludingFactId,
          concludingFactSha256: concludingFact.sha256,
          targetStatementSha256,
          statementExactMatch,
          verifierSessionId: validatedAttestation.verifierSessionId,
        },
      };
    }

    if (parentRec) {
      if (!statementExactMatch && allowVerification === true) {
        check(normConcluding.length && /^[a-f0-9]{64}$/.test(concludingFact.sha256)
          && closureFactIds?.includes(resolvedConcludingFactId), 'PROOF_TARGET_COVERAGE_UNVERIFIED',
        'Select a verified concluding fact with a complete statement and digest in the candidate closure.');
        return { concludingFactId: resolvedConcludingFactId, autoSelectedConcludingFact,
          targetCoverageVerified: false, coverageEvidence: null, needsVerification: binding };
      }
      check(statementExactMatch, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
        'Refined concluding fact statement does not match original Goal targetStatement and has no Verifier coverage attestation.',
        { candidates: [...rootFactIds], exactMatches, concludingFactId: resolvedConcludingFactId });
      return {
        concludingFactId: resolvedConcludingFactId,
        autoSelectedConcludingFact,
        targetCoverageVerified: true,
        coverageEvidence: {
          basis: 'refined_goal_proof_exact_statement',
          goalId: projectInfo.goalId ?? parentRec.goalId ?? null,
          baseArtifactId: parentRec.artifactId,
          concludingFactId: resolvedConcludingFactId,
          concludingFactSha256: concludingFact.sha256,
          targetStatementSha256,
          statementExactMatch: true,
        },
      };
    }

    check(inGoalCompletion, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
      `Fact ${resolvedConcludingFactId} is not in authoritative Goal completion facts (${authoritativeCompletionIds.length ? authoritativeCompletionIds.join(', ') : 'none recorded'}) and has no Verifier coverage attestation. Extract an independent_result or bind Goal completion evidence.`);
    const closureSet = new Set(closureFactIds || []);
    const missingCompletionIds = authoritativeCompletionIds.filter((id) => !closureSet.has(id));
    check(missingCompletionIds.length === 0, 'PROOF_TARGET_COVERAGE_INCOMPLETE',
      `Closure does not cover all authoritative Goal completion facts (missing: ${missingCompletionIds.join(', ')}). Include all completion facts or extract as independent_result.`);
    check(statementExactMatch, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
      'The verified statement of concludingFactId does not match targetStatement, and no Verifier coverage attestation links them. Phase 1 refuses unverified goal_proof coverage; extract an independent_result instead.');
    return {
      concludingFactId: resolvedConcludingFactId,
      autoSelectedConcludingFact,
      targetCoverageVerified: true,
      coverageEvidence: {
        basis: 'goal_completion_exact_statement',
        goalId: projectInfo.goalId ?? null,
        concludingFactId: resolvedConcludingFactId,
        concludingFactSha256: concludingFact.sha256,
        targetStatementSha256,
        statementExactMatch: true,
        completionAt: projectInfo.completionAt ?? null,
        completionFactIds: authoritativeCompletionIds,
      },
    };
  }

  /**
   * Async preflight entry point called by ProofRefinementService.prepareCandidateReview BEFORE review_ready.
   * Executes the exact same Goal coverage validation used by final atomic extract().
   */
  async function preflightMergeCoverage({
    projectId: rawProjectId,
    baseArtifactId,
    rootFactIds,
    closureFactIds,
    facts,
    targetStatement,
    concludingFactId = null,
    verifierCoverageAttestation = null,
    allowVerification = false,
  } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const [projectInfo, parentRec] = await Promise.all([
      getProjectInfo(projectId),
      readArtifactRecord(projectId, baseArtifactId),
    ]);
    if (parentRec.artifactKind !== 'goal_proof') {
      return {
        artifactKind: parentRec.artifactKind,
        concludingFactId: concludingFactId ?? (rootFactIds.length === 1 ? rootFactIds[0] : null),
        autoSelectedConcludingFact: !concludingFactId && rootFactIds.length === 1,
        targetCoverageVerified: false,
        coverageEvidence: null,
      };
    }
    const evaluated = evaluateGoalCoveragePreflightSync({
      targetStatement: goalTarget(projectInfo, targetStatement || parentRec.targetStatement),
      rootFactIds,
      closureFactIds,
      facts,
      concludingFactId,
      allowAutoSelectUniqueMatch: true,
      allowVerification,
      verifierCoverageAttestation,
      parentRec,
      projectInfo,
    });
    return {
      artifactKind: 'goal_proof',
      ...evaluated,
    };
  }

  /**
   * Extract a deterministic versioned Proof Artifact Cl_V(R_V).
   *
   * Enforces:
   * - 3-row permission matrix: unfinished projects -> independent_result ONLY;
   *   completed projects -> goal_proof or independent_result;
   *   only goal_proof with verified target coverage can become Canonical Proof.
   * - Strict target-coverage gate for goal_proof:
   *   NEVER infers coverage from legacy completed flag or human-only confirmation.
   */
  async function extract(input = {}, guard = null) {
    assertOpen();
    check(isPlainObject(input), 'PROOF_ARTIFACT_INVALID_INPUT', 'Input must be a plain object');
    const projectId = contextId(input.projectId);
    const artifactKind = input.artifactKind;
    check(PROOF_ARTIFACT_KINDS.includes(artifactKind),
      'PROOF_ARTIFACT_INVALID_INPUT', 'artifactKind must be goal_proof or independent_result');
    const rootFactIds = normalizeRootFactIds(input.rootFactIds);
    const requestedTarget = input.targetStatement === null && artifactKind === 'goal_proof' && rootFactIds.length === 1
      ? null : cleanText(input.targetStatement, MAX_TARGET_STATEMENT_BYTES, 'PROOF_ARTIFACT_INVALID_INPUT', { required: true });
    const title = cleanText(input.title, MAX_TITLE_BYTES, 'PROOF_ARTIFACT_INVALID_INPUT', { singleLine: true });
    const description = cleanText(input.description, MAX_DESCRIPTION_BYTES, 'PROOF_ARTIFACT_INVALID_INPUT');
    const createdBy = cleanText(input.createdBy, 128, 'PROOF_ARTIFACT_INVALID_INPUT', { singleLine: true }) || 'user';
    const setCanonical = input.setCanonical === true;
    const coverageBasis = input.coverageBasis === undefined ? null : input.coverageBasis;
    if (coverageBasis !== null) {
      check(typeof coverageBasis === 'string' && COVERAGE_BASES.has(coverageBasis),
        'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid coverageBasis');
    }
    const concludingFactId = input.concludingFactId === undefined || input.concludingFactId === null
      ? null
      : input.concludingFactId;
    if (concludingFactId !== null) {
      check(typeof concludingFactId === 'string' && FACT_ID_RE.test(concludingFactId),
        'PROOF_ARTIFACT_INVALID_INPUT', 'concludingFactId must be a 16-char lowercase hex fact ID');
    }
    let requestedFamilyId = null;
    if (input.artifactFamilyId !== undefined && input.artifactFamilyId !== null && input.artifactFamilyId !== '') {
      check(typeof input.artifactFamilyId === 'string' && FAMILY_ID_RE.test(input.artifactFamilyId),
        'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid artifactFamilyId');
      requestedFamilyId = input.artifactFamilyId;
    }
    let requestedDisplayVersion = null;
    if (input.displayVersion !== undefined && input.displayVersion !== null && input.displayVersion !== '') {
      check(typeof input.displayVersion === 'string' && DISPLAY_VERSION_RE.test(input.displayVersion),
        'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid displayVersion');
      requestedDisplayVersion = input.displayVersion;
    }
    const parentArtifactIds = [];
    if (input.parentArtifactIds !== undefined) {
      check(Array.isArray(input.parentArtifactIds) && input.parentArtifactIds.length <= 16,
        'PROOF_ARTIFACT_INVALID_INPUT', 'parentArtifactIds must be an array of <= 16 artifact IDs');
      for (const pid of input.parentArtifactIds) {
        check(typeof pid === 'string' && ARTIFACT_ID_RE.test(pid),
          'PROOF_ARTIFACT_INVALID_INPUT', `Invalid parentArtifactId: ${String(pid)}`);
        parentArtifactIds.push(pid);
      }
    }

    return withProjectLock(projectId, async () => {
      assertOpen();
      const projectInfo = await getProjectInfo(projectId);
      const isCompleted = projectInfo.state === 'completed';

      if (createdBy === 'refinement-auto') {
        guard?.();
        check(!projectInfo.isSuperseded, 'PROJECT_SUPERSEDED_READONLY', 'Cannot refine a superseded project.');
        check(isCompleted && projectInfo.completionFactIds?.length === 1 && projectInfo.completionFactIds[0] === rootFactIds[0],
          'REFINEMENT_NO_CANONICAL_ARTIFACT', 'A unique Goal completion fact is required for automatic refinement.');
        const idx = await readIndex(projectId);
        const ids = Object.keys(idx.artifacts);
        if (ids.length || idx.canonicalArtifactId) {
          const existing = ids.length === 1 ? await get({ projectId, artifactId: ids[0] }) : null;
          const art = existing?.artifact;
          check(!idx.canonicalArtifactId && art?.createdBy === 'refinement-auto' && art.artifactKind === 'goal_proof'
            && art.projectId === projectId && art.goalId === projectInfo.goalId && art.coversOriginalGoal === true
            && art.rootFactIds.length === 1 && art.rootFactIds[0] === rootFactIds[0]
            && normalizeStatement(art.targetStatement) === normalizeStatement(goalTarget(projectInfo, requestedTarget)),
          'REFINEMENT_NO_CANONICAL_ARTIFACT', 'Select a baseline explicitly or retry after the artifact list changed.');
          return existing;
        }
      }

      // --- v2.2 Permission Matrix (verified / isCanonical / coversOriginalGoal decoupled) ---
      if (artifactKind === 'goal_proof') {
        check(isCompleted, 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT',
          `Cannot extract goal_proof while project state is "${projectInfo.state}". Only completed projects can establish a goal_proof (coversOriginalGoal: true); extract an independent_result instead.`);
        check(!requestedFamilyId || requestedFamilyId === GOAL_PROOF_FAMILY_ID,
          'PROOF_ARTIFACT_INVALID_INPUT', 'goal_proof must use the goal-proof lineage');
      } else {
        check(requestedFamilyId !== GOAL_PROOF_FAMILY_ID,
          'PROOF_ARTIFACT_INVALID_INPUT', 'independent_result cannot use the goal-proof lineage');
      }

      // --- Strict Target-Coverage Gate for goal_proof (§1B + Blocker 01 fix) ---
      let resolvedConcludingFactId = null;
      let targetCoverageVerified = false;
      let coverageEvidence = null;
      if (artifactKind === 'goal_proof') {
        check(coverageBasis !== 'human_confirmation_only' && coverageBasis !== 'legacy_completed_flag',
          'PROOF_TARGET_COVERAGE_UNVERIFIED',
          'Human confirmation or legacy completed status alone cannot certify goal_proof mathematical coverage; a Verifier-verified concluding fact directly covering targetStatement is required.');
        check(input.missingConcludingFact !== true && input.rootDirectlyCoversTarget !== false,
          'PROOF_TARGET_COVERAGE_INCOMPLETE',
          'Root facts do not directly cover targetStatement. Re-select target/roots or verify a concluding synthesis fact via Verifier before initializing goal_proof.');
      }

      const targetStatement = artifactKind === 'goal_proof' ? goalTarget(projectInfo, requestedTarget) : requestedTarget;
      // --- Deterministic Closure Extraction via Python Core ---
      const extracted = await invokeCore(projectId, 'proof_artifact_extract', {
        rootFactIds,
        artifactKind,
        targetStatement,
      });
      check(isPlainObject(extracted) && isPlainObject(extracted.proofManifest)
        && Array.isArray(extracted.facts) && typeof extracted.contentHash === 'string',
      'PROOF_ARTIFACT_CORE_INVALID', 'Unexpected response from proof_artifact_extract');

      let digestDrift = null;
      if (isPlainObject(input.expectedFactDigests)) {
        const expected = input.expectedFactDigests;
        const actual = isPlainObject(extracted.proofManifest?.factDigests) ? extracted.proofManifest.factDigests : {};
        const changedFactIds = [];
        const addedFactIds = [];
        const removedFactIds = [];
        for (const fid of Object.keys(expected).sort()) {
          if (!Object.hasOwn(actual, fid)) removedFactIds.push(fid);
          else if (actual[fid] !== expected[fid]) changedFactIds.push(fid);
        }
        for (const fid of Object.keys(actual).sort()) {
          if (!Object.hasOwn(expected, fid)) addedFactIds.push(fid);
        }
        if (changedFactIds.length > 0 || addedFactIds.length > 0 || removedFactIds.length > 0) {
          digestDrift = { changedFactIds, addedFactIds, removedFactIds };
        }
      }
      const hashMismatch = input.expectedContentHash !== undefined && extracted.contentHash !== input.expectedContentHash;
      if (hashMismatch || digestDrift) {
        const driftNote = digestDrift?.changedFactIds?.length
          ? ` Changed facts: ${digestDrift.changedFactIds.join(', ')}.`
          : '';
        throw fail(
          'REFINEMENT_REVIEW_STALE',
          `Candidate closure changed after review.${driftNote} Refresh review with prepare_review and re-confirm before publishing.`,
          {
            expectedContentHash: input.expectedContentHash ?? null,
            actualContentHash: extracted.contentHash,
            ...(digestDrift || {}),
          },
        );
      }
      const facts = await readClosureFacts(projectId, extracted, invokeCore);
      for (const fact of facts) {
        const id = extracted.proofManifest.proofIds?.[fact.factId];
        if (!id && !fact.proofId) continue;
        check(id === fact.proofId && selectedProofId(fact.rawMarkdown) === id
          && sha256Hex(fact.rawMarkdown) === extracted.proofManifest.factDigests[fact.factId],
        'PROOF_FACT_TAMPERED', `Inconsistent pinned proof of fact ${fact.factId}`);
      }

      // --- Substantive Goal-Coverage Evidence Verification (shared with prepareCandidateReview; NEVER weakened!) ---
      if (artifactKind === 'goal_proof') {
        const isRefinementMerge = isPlainObject(input.refinementMetadata)
          && typeof input.refinementMetadata.baseArtifactId === 'string'
          && parentArtifactIds.includes(input.refinementMetadata.baseArtifactId);
        const parentRec = isRefinementMerge
          ? await readArtifactRecord(projectId, input.refinementMetadata.baseArtifactId)
          : null;
        const preflight = evaluateGoalCoveragePreflightSync({
          targetStatement,
          rootFactIds,
          closureFactIds: extracted.proofManifest.closureFactIds || [],
          facts,
          concludingFactId,
          allowAutoSelectUniqueMatch: false,
          verifierCoverageAttestation: input.verifierCoverageAttestation,
          parentRec,
          projectInfo,
        });
        resolvedConcludingFactId = preflight.concludingFactId;
        coverageEvidence = preflight.coverageEvidence;
        targetCoverageVerified = preflight.targetCoverageVerified;
      }

      // Atomic commit critical section serialized jointly with fact_revoke (Blocker 02 + M4 fix).
      // Notice Core extraction already completed above so we never hold the shared fact lock across
      // slow Core RPCs (zero deadlock), yet we re-verify authoritative on-disk fact liveness right
      // before writing the artifact and atomically renaming index.json!
      return runWithFactLock(projectId, async () => {
        assertOpen();
        await assertClosureLiveOnDisk(
          projectId,
          extracted.proofManifest.closureFactIds,
          extracted.proofManifest.factDigests,
          { revokedCode: input.revokedErrorCode || 'PROOF_FACT_REVOKED', proofIds: extracted.proofManifest.proofIds },
        );

        const idx = await readIndex(projectId);

        // Verify parentArtifactIds belong to this project if supplied
        for (const pid of parentArtifactIds) {
          check(Object.hasOwn(idx.artifacts, pid),
            'PROOF_ARTIFACT_PARENT_NOT_FOUND', `Parent artifact ${pid} does not exist in project ${projectId}`);
        }

        // Determine stable artifactFamilyId
        let artifactFamilyId;
        if (artifactKind === 'goal_proof') {
          artifactFamilyId = GOAL_PROOF_FAMILY_ID;
        } else if (requestedFamilyId) {
          if (Object.hasOwn(idx.families, requestedFamilyId)) {
            check(idx.families[requestedFamilyId].artifactKind === 'independent_result',
              'PROOF_ARTIFACT_FAMILY_MISMATCH', 'Target family does not match artifactKind');
          }
          artifactFamilyId = requestedFamilyId;
        } else {
          artifactFamilyId = makeFamilyId();
        }

        const existingFamily = idx.families[artifactFamilyId] || null;

        // Phase 3C atomic concurrency guard: re-verify lineage baseline & canonical pointer under lock!
        if (input.expectedFamilyHeadId !== undefined && input.expectedFamilyHeadId !== null) {
          const liveHead = existingFamily?.currentArtifactId ?? null;
          check(liveHead === input.expectedFamilyHeadId,
            'REFINEMENT_BASELINE_CONFLICT',
            `Lineage ${artifactFamilyId} head changed concurrently (expected ${input.expectedFamilyHeadId}, found ${liveHead || 'none'})`,
            { artifactFamilyId, expectedFamilyHeadId: input.expectedFamilyHeadId, currentHeadId: liveHead });
        }
        if (input.expectedCanonicalArtifactId !== undefined) {
          const liveCanon = idx.canonicalArtifactId ?? null;
          check(liveCanon === input.expectedCanonicalArtifactId,
            'REFINEMENT_BASELINE_CONFLICT',
            `Canonical pointer changed concurrently (expected ${input.expectedCanonicalArtifactId || 'none'}, found ${liveCanon || 'none'})`,
            { expectedCanonicalArtifactId: input.expectedCanonicalArtifactId, currentCanonicalArtifactId: liveCanon });
        }

        const existingCount = existingFamily ? existingFamily.artifactIds.length : 0;
        const displayVersion = requestedDisplayVersion || nextDisplayVersion(existingCount);
        const artifactId = makeArtifactId();
        const createdAt = new Date().toISOString();

        const effectiveParents = parentArtifactIds.length > 0
          ? parentArtifactIds
          : (existingFamily?.currentArtifactId ? [existingFamily.currentArtifactId] : []);

        const preserveFamilyCurrent = input.preserveFamilyCurrent === true;
        const replacementMap = Array.isArray(input.replacementMap) || isPlainObject(input.replacementMap)
          ? structuredClone(input.replacementMap)
          : {};
        const refinementMetadata = isPlainObject(input.refinementMetadata)
          ? structuredClone(input.refinementMetadata)
          : null;

        const coversOriginalGoal = artifactKind === 'goal_proof' && targetCoverageVerified === true;
        const artifact = {
          schemaVersion: PROOF_ARTIFACT_SCHEMA_VERSION,
          artifactId,
          artifactFamilyId,
          projectId,
          goalId: projectInfo.goalId ?? null,
          artifactKind,
          coversOriginalGoal,
          displayVersion,
          title: title || (artifactKind === 'goal_proof'
            ? (projectInfo.title ? `${projectInfo.title} — Canonical Proof` : 'Canonical Goal Proof')
            : targetStatement.slice(0, 80)),
          description,
          targetStatement,
          parentArtifactIds: effectiveParents,
          rootFactIds: [...extracted.rootFactIds],
          proofManifest: structuredClone(extracted.proofManifest),
          replacementMap,
          ...(refinementMetadata ? { refinementMetadata } : {}),
          facts,
          edges: Array.isArray(extracted.edges) ? extracted.edges : [],
          definitions: isPlainObject(extracted.definitions) ? extracted.definitions : {},
          externalRefs: Array.isArray(extracted.externalRefs) ? extracted.externalRefs : [],
          problemText: typeof projectInfo.problemText === 'string' ? projectInfo.problemText : null,
          validationSnapshot: {
            ...structuredClone(extracted.validationSnapshot),
            targetCoverageVerified,
            ...(resolvedConcludingFactId ? { concludingFactId: resolvedConcludingFactId } : {}),
            ...(coverageEvidence ? { coverageEvidence } : {}),
          },
          contentHash: extracted.contentHash,
          createdAt,
          createdBy,
        };

        // Write immutable artifact record FIRST, then atomically commit index.json.
        // If index.json write fails, clean up the uncommitted artifact file (M4 fix) so no orphan remains!
        const artFile = artifactPath(projectId, artifactId);
        guard?.();
        await atomicWriteJson(artFile, rootDir, artifact);

        // Major 01 + v2.2: strictly respect explicit setCanonical (never silently promote when false/omitted);
        // any valid Artifact (goal_proof or independent_result) may be explicitly chosen as Canonical Proof.
        const promotedCanonical = setCanonical === true;

        idx.artifacts[artifactId] = summarizeArtifact(artifact);
        if (!idx.families[artifactFamilyId]) {
          idx.families[artifactFamilyId] = {
            artifactFamilyId,
            artifactKind,
            title: artifact.title,
            targetStatement: artifact.targetStatement,
            currentArtifactId: preserveFamilyCurrent ? null : (artifactKind === 'independent_result' ? artifactId : (promotedCanonical ? artifactId : null)),
            artifactIds: [artifactId],
            createdAt,
            updatedAt: createdAt,
          };
        } else {
          idx.families[artifactFamilyId].artifactIds.push(artifactId);
          idx.families[artifactFamilyId].updatedAt = createdAt;
          if (!preserveFamilyCurrent && (artifactKind === 'independent_result' || promotedCanonical)) {
            idx.families[artifactFamilyId].currentArtifactId = artifactId;
          }
        }

        if (promotedCanonical) {
          idx.canonicalArtifactId = artifactId;
          idx.families[artifactFamilyId].currentArtifactId = artifactId;
        }

        idx.history.push({
          event: preserveFamilyCurrent
            ? 'save_alternative'
            : (promotedCanonical ? 'extract_and_promote_canonical' : 'extract'),
          artifactId,
          artifactFamilyId,
          artifactKind,
          displayVersion,
          actor: createdBy,
          at: createdAt,
        });

        try {
          guard?.();
          await saveIndex(projectId, idx);
        } catch (saveErr) {
          await fs.unlink(artFile).catch(() => {});
          throw saveErr;
        }

        return {
          artifact: {
            ...structuredClone(artifact),
            currentValidity: structuredClone(extracted.currentValidity),
            isCanonical: idx.canonicalArtifactId === artifactId,
            isFamilyCurrent: idx.families[artifactFamilyId].currentArtifactId === artifactId,
          },
          canonicalArtifactId: idx.canonicalArtifactId,
          permissions: permissionsForProjectState(projectInfo.state, projectInfo.completionFactIds, { isSuperseded: projectInfo.isSuperseded }),
        };
      });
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
  } = {}) {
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

    const items = [];
    for (const summary of Object.values(idx.artifacts)) {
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
      permissions: permissionsForProjectState(projectInfo.state, projectInfo.completionFactIds, { isSuperseded: projectInfo.isSuperseded }),
    };
  }

  /** Read a single committed Proof Artifact with embedded immutable evidence + live dynamic currentValidity. */
  async function get({ projectId: rawProjectId, artifactId, refreshValidity = true } = {}, policy) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    // M4 fix: index.json is the commit point — uncommitted/orphan artifact files MUST NOT be readable via get().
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
      permissions: permissionsForProjectState(projectInfo.state, projectInfo.completionFactIds, { isSuperseded: projectInfo.isSuperseded }),
    };
  }

  /**
   * Restore / switch active Proof Artifact version (v2.2 dual-scope semantics):
   * - target: 'canonical' (or 'auto' for goal_proof): promotes any valid Artifact to project Canonical Pointer
   *   (goal_proof re-checks completed + coverageEvidence; independent_result keeps coversOriginalGoal: false and
   *   NEVER mutates original Goal state).
   * - target: 'family' (or 'auto' for independent_result): restores ONLY its own artifactFamilyId current pointer
   *   and NEVER touches project Canonical Pointer.
   * Always re-verifies live currentValidity === 'valid' inside project lock; never deletes historical versions.
   */
  async function restore({ projectId: rawProjectId, artifactId, actor = 'user', target = 'auto' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const cleanActor = cleanText(actor, 128, 'PROOF_ARTIFACT_INVALID_INPUT', { singleLine: true }) || 'user';
    check(['auto', 'canonical', 'family'].includes(target),
      'PROOF_ARTIFACT_INVALID_INPUT', 'target must be "auto", "canonical", or "family"');

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      check(Object.hasOwn(idx.artifacts, artifactId), 'PROOF_ARTIFACT_NOT_FOUND', `Artifact ${artifactId} not found`);
      const record = await readArtifactRecord(projectId, artifactId, idx.artifacts[artifactId]);
      const projectInfo = await getProjectInfo(projectId);

      // Re-verify live validity inside the project lock right before pointer flip!
      const liveValidity = await evaluateCurrentValidity(projectId, record);
      check(liveValidity.status === 'valid', 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID',
        liveValidity.reason || 'Cannot restore artifact whose dependencies are no longer valid',
        { currentValidity: liveValidity });

      const now = new Date().toISOString();
      const previousCanonicalId = idx.canonicalArtifactId;
      const previousFamilyCurrentId = idx.families[record.artifactFamilyId]?.currentArtifactId ?? null;
      const promoteCanonical = target === 'canonical' || (target === 'auto' && record.artifactKind === 'goal_proof');
      const coversOriginalGoal = record.coversOriginalGoal;

      if (promoteCanonical) {
        if (record.artifactKind === 'goal_proof') {
          check(projectInfo.state === 'completed', 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT',
            'Cannot restore canonical goal_proof when project is not completed');
          check(record.validationSnapshot?.targetCoverageVerified === true, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
            'Cannot restore goal_proof without verified target coverage');
          // Blocker 01: re-verify traceable Goal coverage evidence on every goal_proof canonical restore.
          const ev = record.validationSnapshot?.coverageEvidence;
          check(isPlainObject(ev) && typeof ev.concludingFactId === 'string'
            && typeof ev.concludingFactSha256 === 'string' && typeof ev.targetStatementSha256 === 'string',
          'PROOF_TARGET_COVERAGE_UNVERIFIED',
          'Historical goal_proof lacks traceable coverageEvidence and cannot be restored as Canonical Proof');
          check(record.rootFactIds.includes(ev.concludingFactId)
            && record.proofManifest?.factDigests?.[ev.concludingFactId] === ev.concludingFactSha256,
          'PROOF_TARGET_COVERAGE_UNVERIFIED',
          'goal_proof coverageEvidence concludingFactSha256 no longer matches manifest digest');
          const expectedTargetSha = sha256Hex(normalizeStatement(goalTarget(projectInfo, record.targetStatement)));
          check(ev.targetStatementSha256 === expectedTargetSha, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
            'goal_proof coverageEvidence targetStatementSha256 mismatch');
          if (projectInfo.goalId && ev.goalId) {
            check(projectInfo.goalId === ev.goalId, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
              'goal_proof coverageEvidence goalId does not match current project Goal');
          }
          if (ev.basis === 'goal_completion_exact_statement') {
            const cf = (record.facts || []).find((f) => f.factId === ev.concludingFactId);
            check(cf && normalizeStatement(cf.statement) === normalizeStatement(record.targetStatement),
              'PROOF_TARGET_COVERAGE_UNVERIFIED',
              'goal_proof concluding fact statement no longer matches targetStatement');
            const liveCompletionIds = normalizeCompletionFactIds(projectInfo.completionFactIds);
            check(liveCompletionIds.includes(ev.concludingFactId),
              'PROOF_TARGET_COVERAGE_UNVERIFIED',
              'goal_proof concludingFactId is no longer present in authoritative Goal completion facts');
          } else if (ev.basis === 'refined_goal_proof_exact_statement') {
            const cf = (record.facts || []).find((f) => f.factId === ev.concludingFactId);
            check(cf && normalizeStatement(cf.statement) === normalizeStatement(record.targetStatement),
              'PROOF_TARGET_COVERAGE_UNVERIFIED',
              'Refined goal_proof concluding fact statement no longer matches targetStatement');
          } else {
            check(ev.basis === 'verifier_coverage_attestation' && typeof ev.verifierSessionId === 'string' && ev.verifierSessionId.length > 0,
              'PROOF_TARGET_COVERAGE_UNVERIFIED',
              'Unrecognized goal_proof coverageEvidence basis');
          }
        }
        return runWithFactLock(projectId, async () => {
          const { prunedFactIds } = await assertClosureLiveOnDisk(
            projectId,
            record.proofManifest?.closureFactIds || [],
            record.proofManifest?.factDigests || {},
            { revokedCode: 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID', restoring: true, proofIds: record.proofManifest.proofIds },
          );
          idx.canonicalArtifactId = artifactId;
          if (idx.families[record.artifactFamilyId]) {
            idx.families[record.artifactFamilyId].currentArtifactId = artifactId;
            idx.families[record.artifactFamilyId].updatedAt = now;
          }
          idx.history.push({
            event: 'restore_canonical',
            artifactId,
            artifactFamilyId: record.artifactFamilyId,
            artifactKind: record.artifactKind,
            coversOriginalGoal,
            previousArtifactId: previousCanonicalId,
            actor: cleanActor,
            at: now,
          });
          await saveIndex(projectId, idx);
          return {
            restoredArtifactId: artifactId,
            artifactKind: record.artifactKind,
            coversOriginalGoal,
            artifactFamilyId: record.artifactFamilyId,
            target: 'canonical',
            previousCanonicalId,
            canonicalArtifactId: idx.canonicalArtifactId,
            previousFamilyCurrentId,
            familyCurrentArtifactId: idx.families[record.artifactFamilyId]?.currentArtifactId ?? null,
            currentValidity: liveValidity,
            prunedDependencyFactIds: prunedFactIds,
          };
        });
      }

      // family-scoped restore: restore ONLY its own family pointer, never touching Canonical Pointer!
      check(Object.hasOwn(idx.families, record.artifactFamilyId),
        'PROOF_ARTIFACT_FAMILY_NOT_FOUND', `Family ${record.artifactFamilyId} missing in index`);
      return runWithFactLock(projectId, async () => {
        const { prunedFactIds } = await assertClosureLiveOnDisk(
          projectId,
          record.proofManifest?.closureFactIds || [],
          record.proofManifest?.factDigests || {},
          { revokedCode: 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID', restoring: true, proofIds: record.proofManifest.proofIds },
        );
        idx.families[record.artifactFamilyId].currentArtifactId = artifactId;
        idx.families[record.artifactFamilyId].updatedAt = now;
        idx.history.push({
          event: 'restore_family',
          artifactId,
          artifactFamilyId: record.artifactFamilyId,
          artifactKind: record.artifactKind,
          coversOriginalGoal,
          previousArtifactId: previousFamilyCurrentId,
          actor: cleanActor,
          at: now,
        });
        await saveIndex(projectId, idx);
        return {
          restoredArtifactId: artifactId,
          artifactKind: record.artifactKind,
          coversOriginalGoal,
          artifactFamilyId: record.artifactFamilyId,
          target: 'family',
          previousCanonicalId,
          canonicalArtifactId: idx.canonicalArtifactId,
          previousFamilyCurrentId,
          familyCurrentArtifactId: idx.families[record.artifactFamilyId]?.currentArtifactId ?? null,
          currentValidity: liveValidity,
          prunedDependencyFactIds: prunedFactIds,
        };
      });
    });
  }

  /** Deterministic structural diff between two Proof Artifacts in the same project. */
  async function compare({ projectId: rawProjectId, baseArtifactId, candidateArtifactId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const [base, cand] = await Promise.all([
      readArtifactRecord(projectId, baseArtifactId),
      readArtifactRecord(projectId, candidateArtifactId),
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

  /** Read-only storage consistency diagnostic (Minor 01): reports orphaned disk records without deleting mathematical evidence. */
  async function diagnose({ projectId: rawProjectId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    const indexedIds = new Set(Object.keys(idx.artifacts));
    const artifactsDir = path.join(projectDir(projectId), 'artifacts');
    const diskArtifactIds = [];
    const staleTempFiles = [];
    try {
      const entries = await fs.readdir(artifactsDir);
      for (const name of entries.sort()) {
        if (name.endsWith('.tmp')) {
          staleTempFiles.push(name);
          continue;
        }
        if (name.endsWith('.json')) {
          const id = name.slice(0, -5);
          if (ARTIFACT_ID_RE.test(id)) diskArtifactIds.push(id);
        }
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    const diskSet = new Set(diskArtifactIds);
    const orphanedArtifactIds = diskArtifactIds.filter((id) => !indexedIds.has(id));
    const missingDiskArtifactIds = [...indexedIds].filter((id) => !diskSet.has(id));
    const canonicalMissing = Boolean(idx.canonicalArtifactId && (!indexedIds.has(idx.canonicalArtifactId) || !diskSet.has(idx.canonicalArtifactId)));
    return {
      projectId,
      indexedCount: indexedIds.size,
      diskRecordCount: diskArtifactIds.length,
      orphanedArtifactIds,
      missingDiskArtifactIds,
      staleTempFiles,
      canonicalArtifactId: idx.canonicalArtifactId,
      canonicalConsistent: !canonicalMissing,
      healthy: orphanedArtifactIds.length === 0 && missingDiskArtifactIds.length === 0 && staleTempFiles.length === 0 && !canonicalMissing,
    };
  }

  /** Fast helper to check whether a project has a canonical Proof Artifact and return its closure IDs for Dashboard dual-graph view. */
  async function canonicalSummary(rawProjectId) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    if (!idx.canonicalArtifactId || !idx.artifacts[idx.canonicalArtifactId]) return null;
    const summary = idx.artifacts[idx.canonicalArtifactId];
    return structuredClone(summary);
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    const accesses = [...corePool.values()];
    corePool.clear();
    await Promise.allSettled(accesses.map((a) => a.dispose?.()));
  }

  return Object.freeze({
    extract,
    preflightMergeCoverage,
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
