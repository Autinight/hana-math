import { randomUUID, createHash } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { contextId } from '../context-service.mjs';
import { line } from '../messages.mjs';
import { normalizeResearchWorkerPolicy } from '../worker-policy.mjs';
import {
  DEFAULT_PROJECT_WORKERS, PROJECT_WORKER_IDS, isProjectWorkerCount, normalizeWorkerLabelsInput,
} from '../project-workers.mjs';
import { normalizeIdempotencyKey } from '../idempotency-store.mjs';
import { resolveShortId } from '../id-resolver.mjs';
import { ARTIFACT_ID_RE } from '../proof-artifact-service.mjs';
import { normalizeProjectLineage } from '../data-compat.mjs';
import {
  appendSeedReviewAlert,
  evaluateSeedInvalidationImpact,
  evaluateUpstreamSeedProvenance,
  readSeedReviewAlerts,
} from '../seed-provenance.mjs';
import { callerLabel } from '../operator-identity.mjs';
import {
  APP, BASE, WORKER, FACT_ID, SHA256,
  object, copy, failure, check, fields, text, json,
  workersOf, assertNotSuperseded, projectWorkerPolicy, setupKickoff,
} from './primitives.mjs';

const SAFE_CORE_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ABSOLUTE_PATH_RE = /(?:(?:\/[A-Za-z0-9._-]+){2,}|[A-Za-z]:\\[^\s"'`<>]+)/g;

const SEED_MOUNT_CORE_ERROR_MAP = Object.freeze({
  invalid_request: Object.freeze({ code: 'FORK_SEED_MOUNT_INVALID_REQUEST', safeReason: true }),
  size_limit: Object.freeze({ code: 'FORK_SEED_MOUNT_SIZE_LIMIT', safeReason: true }),
  capacity_exceeded: Object.freeze({ code: 'FORK_SEED_MOUNT_CAPACITY_EXCEEDED', safeReason: false }),
  already_mounted: Object.freeze({ code: 'FORK_SEED_MOUNT_ALREADY_MOUNTED', safeReason: true }),
  missing_root: Object.freeze({ code: 'FORK_SEED_MOUNT_MISSING_ROOT', safeReason: true }),
  dangling_predecessor: Object.freeze({ code: 'FORK_SEED_MOUNT_DANGLING_PREDECESSOR', safeReason: true }),
  dependency_cycle: Object.freeze({ code: 'FORK_SEED_MOUNT_DEPENDENCY_CYCLE', safeReason: true }),
  unreachable_fact: Object.freeze({ code: 'FORK_SEED_MOUNT_UNREACHABLE_FACT', safeReason: true }),
  fact_tampered: Object.freeze({ code: 'FORK_SEED_MOUNT_FACT_TAMPERED', safeReason: true }),
  digest_mismatch: Object.freeze({ code: 'FORK_SEED_MOUNT_DIGEST_MISMATCH', safeReason: true }),
  invalid_fact: Object.freeze({ code: 'FORK_SEED_MOUNT_INVALID_FACT', safeReason: true }),
  invalid_glossary: Object.freeze({ code: 'FORK_SEED_MOUNT_INVALID_GLOSSARY', safeReason: true }),
  conflict: Object.freeze({ code: 'FORK_SEED_MOUNT_CONFLICT', safeReason: true }),
  busy: Object.freeze({ code: 'FORK_SEED_MOUNT_BUSY', safeReason: true }),
  io_error: Object.freeze({ code: 'FORK_SEED_MOUNT_IO_ERROR', safeReason: false }),
  unsafe_path: Object.freeze({ code: 'FORK_SEED_MOUNT_UNSAFE_PATH', safeReason: false }),
  internal_error: Object.freeze({ code: 'FORK_SEED_MOUNT_INTERNAL_ERROR', safeReason: false }),
});

function sanitizeCoreReason(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(ABSOLUTE_PATH_RE, '<redacted-path>')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  return cleaned || null;
}

function mapSeedMountCoreError(error) {
  const nested = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' ? error.cause : null;
  const direct = error?.code === 'RESEARCH_RUNTIME_REJECTED' ? error : null;
  const core = (nested && nested.operation === 'seed_mount_closure')
    ? nested
    : (direct && (direct.operation === 'seed_mount_closure' || direct.runtime?.operation === 'seed_mount_closure') ? direct : null);
  if (!core) return null;
  const rawCode = core.coreError?.code ?? core.coreCode ?? error?.coreError?.code ?? error?.coreCode ?? null;
  const coreCode = typeof rawCode === 'string' && SAFE_CORE_CODE_RE.test(rawCode) ? rawCode : null;
  const spec = coreCode && Object.hasOwn(SEED_MOUNT_CORE_ERROR_MAP, coreCode)
    ? SEED_MOUNT_CORE_ERROR_MAP[coreCode]
    : { code: 'FORK_SEED_MOUNT_REJECTED', safeReason: false };
  const rawMsg = core.coreError?.message ?? error?.coreError?.message ?? null;
  const safeReason = spec.safeReason ? sanitizeCoreReason(rawMsg) : null;
  const message = safeReason
    ? `Closure seed mount rejected by Python Core (${coreCode}): ${safeReason}`
    : (coreCode
      ? `Closure seed mount rejected by Python Core (${coreCode}).`
      : 'Closure seed mount rejected by Python Core.');
  const details = {
    coreOperation: 'seed_mount_closure',
    ...(coreCode ? { coreCode } : {}),
  };
  return Object.assign(new Error(message, { cause: error }), {
    code: spec.code,
    coreCode,
    details,
    ...(error?.runtime ? { runtime: error.runtime } : {}),
  });
}

export function createProjectSuccession({
  sdk,
  store,
  dataDir,
  privateProject,
  contexts,
  profiles,
  createMainSession,
  idempotency,
  lineages,
  proofArtifacts,
  proofRefinement,
  bounded,
  onSuccessionPhase,
  projects,
  freshProjects,
  get,
  wrap,
  location,
  openForBusiness,
  live,
  ready,
  save,
  track,
  resolveProofProjectState,
  authorize,
  isAnyWorkerBusy,
  queueSubprojectCore,
  withFactMutationLock,
  invalidateDashboardProjectAvailability,
  getGoals,
}) {
  async function assertSourceArtifactClosureLiveOnDisk(sourceProjectId, artifact) {
    const fgRoot = path.join(dataDir, 'context', 'projects', sourceProjectId, 'shared', 'fact_graph');
    const factsDir = path.join(fgRoot, 'facts');
    const prunedDir = path.join(fgRoot, '_pruned');
    const revokedDir = path.join(fgRoot, '_revoked');
    try {
      const st = await fsPromises.stat(factsDir);
      if (!st.isDirectory()) throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
    } catch (err) {
      if (err?.code === 'ENOENT') throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
      throw err;
    }
    let invalidatedSeeds = null;
    try {
      const rawSeeds = JSON.parse(await fsPromises.readFile(path.join(fgRoot, 'seeds.json'), 'utf8'));
      if (object(rawSeeds?.invalidated)) invalidatedSeeds = rawSeeds.invalidated;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw failure('FORK_ARTIFACT_INVALID');
    }
    const closureIds = Array.isArray(artifact?.proofManifest?.closureFactIds) && artifact.proofManifest.closureFactIds.length > 0
      ? artifact.proofManifest.closureFactIds
      : (Array.isArray(artifact?.facts) ? artifact.facts.map((f) => f.factId) : []);
    check(closureIds.length > 0, 'FORK_ARTIFACT_INVALID');
    const digests = object(artifact?.proofManifest?.factDigests) ? artifact.proofManifest.factDigests : {};
    const prunedDependencyFactIds = [];
    for (const fid of closureIds) {
      if (invalidatedSeeds && Object.hasOwn(invalidatedSeeds, fid)) {
        throw failure('FORK_ARTIFACT_INVALID');
      }
      const factFile = path.join(factsDir, `${fid}.md`);
      const prunedFile = path.join(prunedDir, `${fid}.md`);
      const revFile = path.join(revokedDir, `${fid}.md`);
      let isRevoked = false;
      try {
        const revStat = await fsPromises.lstat(revFile);
        isRevoked = !revStat.isSymbolicLink() && revStat.isFile();
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      if (isRevoked) throw failure('FORK_ARTIFACT_INVALID');
      let rawBytes;
      try {
        rawBytes = await fsPromises.readFile(factFile);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          try {
            rawBytes = await fsPromises.readFile(prunedFile);
            prunedDependencyFactIds.push(fid);
          } catch (pruneErr) {
            if (pruneErr?.code === 'ENOENT') {
              throw failure('FORK_ARTIFACT_INVALID');
            }
            throw pruneErr;
          }
        } else {
          throw err;
        }
      }
      if (typeof digests[fid] === 'string' && SHA256.test(digests[fid])) {
        const liveSha = createHash('sha256').update(rawBytes).digest('hex');
        if (liveSha !== digests[fid]) throw failure('FORK_ARTIFACT_INVALID');
      }
    }
    const upstream = await evaluateUpstreamSeedProvenance(dataDir, sourceProjectId, closureIds);
    if (upstream.status === 'invalid') throw failure('FORK_ARTIFACT_INVALID');
    if (upstream.status === 'source_unavailable') throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
    return { prunedDependencyFactIds };
  }

  async function assertSourceStationaryForSuccession(source) {
    const goals = getGoals();
    const sourceId = source.meta.projectId;
    const sourceLineage = normalizeProjectLineage(source.meta, { projectId: sourceId });
    check(sourceLineage.projectKind === 'primary', 'PROJECT_SUCCESSION_SUBPROJECT_FORBIDDEN');
    check(sourceLineage.lifecycle !== 'superseded' && sourceLineage.lifecycle !== 'staging',
      'PROJECT_ALREADY_SUPERSEDED');
    const existingLineage = await lineages.read(sourceLineage.goalLineageId);
    if (existingLineage) {
      check(existingLineage.activeProjectId === sourceId, 'PROJECT_LINEAGE_CONFLICT');
    }
    const peekedGoal = goals?.peekState(sourceId)?.state ?? null;
    const resolvedState = await resolveProofProjectState(sourceId);
    check(peekedGoal !== 'active' && resolvedState.state !== 'active', 'PROJECT_SUCCESSION_GOAL_ACTIVE');
    check(!(await isAnyWorkerBusy(source)), 'PROJECT_SUCCESSION_SOURCE_BUSY');
    const tasksRes = await proofRefinement.listTasks({ projectId: sourceId });
    const activeRefTask = (tasksRes?.tasks || []).find((t) => ['running', 'validating'].includes(t.status));
    check(!activeRefTask, 'PROJECT_SUCCESSION_REFINEMENT_ACTIVE');
    return sourceLineage;
  }

  function seedMarker({ mode, sourceProjectId, sourceArtifactId }) {
    const source = `${sourceProjectId} / ${sourceArtifactId}`;
    const header = mode === 'supersede_goal'
      ? `Succession Workspace (same Goal, clean DAG closure from ${source})`
      : `Derived Research Goal (seeded from ${source})`;
    return `\n\n---\n<!-- ${header} -->\n`;
  }

  function buildForkProblemText(question, derivedFrom, artifact) {
    const { mode, sourceProjectId } = derivedFrom;
    const body = question + seedMarker(derivedFrom);
    if (privateProject) return body + line(mode === 'supersede_goal' ? 'continues' : 'derived',
      { sourceProjectId, artifactId: artifact.artifactId });
    return body + [
      `Seeded Proof Artifact: \`${artifact.artifactId}\` (source \`${sourceProjectId}\`, hash \`${artifact.contentHash.slice(0, 12)}\`, ${artifact.facts.length} verified closure facts mounted as read-only DAG seeds).`,
      'Read `./SEED_PROVENANCE.json` for exact seed provenance. All mounted seed facts and their intermediate lemmas may be cited directly as verified predecessors.',
    ].join('\n');
  }

  async function forkFromProof(input, ctx) {
    const goals = getGoals();
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    fields(input, [
      'sourceProjectId', 'sourceArtifactId', 'sourceBranchId', 'seedRootFactIds',
      'snapshotTitle', 'snapshotTargetStatement',
      'mode', 'title', 'newProblem', 'workers', 'workerLabels', 'workerPolicy',
      'startGoal', 'confirmSupersede', 'idempotencyKey',
    ], ['sourceProjectId', 'mode']);

    const sourceProjectId = contextId(input.sourceProjectId);
    const mode = input.mode;
    check(mode === 'supersede_goal' || mode === 'derive_new_goal', 'PROJECT_INVALID_INPUT');
    if (mode === 'supersede_goal') {
      check(input.confirmSupersede === true, 'PROJECT_SUCCESSION_CONFIRMATION_REQUIRED');
    }

    const hasBranch = input.sourceBranchId != null;
    if (!hasBranch) {
      check(input.sourceArtifactId == null || ARTIFACT_ID_RE.test(input.sourceArtifactId), 'PROJECT_INVALID_INPUT');
      check(input.seedRootFactIds == null, 'PROJECT_INVALID_INPUT');
    } else {
      check(input.sourceArtifactId == null && /^rb-[a-z0-9][a-z0-9-]{0,63}$/.test(input.sourceBranchId), 'PROJECT_INVALID_INPUT');
      check(Array.isArray(input.seedRootFactIds) && input.seedRootFactIds.length >= 1
        && input.seedRootFactIds.length <= 64
        && input.seedRootFactIds.every((fid) => typeof fid === 'string' && FACT_ID.test(fid))
        && new Set(input.seedRootFactIds).size === input.seedRootFactIds.length,
      'PROJECT_INVALID_INPUT');
    }

    if (mode === 'derive_new_goal') text(input.newProblem);
    if (input.title !== undefined && input.title !== null) text(input.title, 160);
    if (input.snapshotTitle !== undefined && input.snapshotTitle !== null) text(input.snapshotTitle, 160);
    if (input.snapshotTargetStatement !== undefined && input.snapshotTargetStatement !== null) text(input.snapshotTargetStatement, 32768);
    if (input.startGoal !== undefined) check(typeof input.startGoal === 'boolean', 'PROJECT_INVALID_INPUT');
    const startGoal = input.startGoal === undefined ? false : input.startGoal;

    const source = get(sourceProjectId);
    live(source);
    check(await authorize(source, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    const sourceLineage = normalizeProjectLineage(source.meta, { projectId: sourceProjectId });
    check(sourceLineage.projectKind === 'primary', 'PROJECT_SUCCESSION_SUBPROJECT_FORBIDDEN');

    // T46 carries no grant. A new team starts only after the creator has
    // obtained independent authorization for this project's own ID.
    if (privateProject) {
      check(!Object.hasOwn(input, 'workers') && !Object.hasOwn(input, 'workerLabels'), 'POOL_LEGACY_DENIED');
      check(!startGoal, 'POOL_ROSTER_REQUIRED');
    }
    const slots = privateProject ? null : legacyWorkers(input, source.meta);
    const workerPolicy = normalizeResearchWorkerPolicy(input.workerPolicy
      ?? (privateProject ? {} : projectWorkerPolicy(source.meta) ?? {}));

    const idemKey = normalizeIdempotencyKey(input.idempotencyKey);
    const plannedProjectId = `project-${randomUUID()}`;
    const goalLineageId = mode === 'supersede_goal' ? sourceLineage.goalLineageId : plannedProjectId;

    const receipt = await idempotency.execute({
      scope: `project:fork:${sourceProjectId}`,
      key: idemKey,
      payload: {
        sourceProjectId,
        mode,
        sourceArtifactId: input.sourceArtifactId ?? null,
        sourceBranchId: hasBranch ? input.sourceBranchId : null,
        seedRootFactIds: hasBranch ? [...input.seedRootFactIds] : null,
        snapshotTitle: hasBranch ? (input.snapshotTitle ?? null) : null,
        snapshotTargetStatement: hasBranch ? (input.snapshotTargetStatement ?? null) : null,
        title: input.title ?? null,
        newProblem: mode === 'derive_new_goal' ? input.newProblem : null,
        ...slots,
        workerPolicy,
        startGoal,
      },
      metadata: {
        plannedProjectId,
        goalLineageId,
        mode,
        sourceProjectId,
      },
      reconcile: async (intent) => {
        const prevPlannedId = intent?.metadata?.plannedProjectId;
        const prevLineageId = intent?.metadata?.goalLineageId;
        if (!prevPlannedId) return null;
        if (mode === 'supersede_goal' && prevLineageId) {
          const rec = await lineages.read(prevLineageId);
          // R1 fix: ANY generation already committed in lineage.generations (active, superseded, OR rolled_back)
          // means the original request ALREADY succeeded! NEVER delete an archived/rolled_back generation or re-run!
          const committedGen = rec?.generations?.find((g) => g.projectId === prevPlannedId) || null;
          if (committedGen) {
            const adopted = projects.get(prevPlannedId);
            const adoptedLineage = adopted ? normalizeProjectLineage(adopted.meta, { projectId: prevPlannedId }) : null;
            const df = adoptedLineage?.derivedFrom ?? null;
            return {
              mode,
              projectId: prevPlannedId,
              sourceProjectId,
              sourceArtifactId: df?.sourceArtifactId ?? committedGen.sourceArtifactId ?? null,
              sourceContentHash: df?.sourceContentHash ?? committedGen.sourceContentHash ?? null,
              goalLineageId: prevLineageId,
              workspaceGeneration: committedGen.workspaceGeneration,
              supersedesProjectId: committedGen.supersedesProjectId ?? sourceProjectId,
              snapshotCreatedFromBranch: hasBranch,
              mountedSeedCount: adopted?.meta?.seedSummary?.mountedCount ?? null,
              mountedEdgeCount: adopted?.meta?.seedSummary?.edgeCount ?? null,
              ...(committedGen.status !== 'active' ? { generationStatus: committedGen.status } : {}),
            };
          }
          // Only clean up strictly uncommitted staging leftovers (never delete any non-staging project on disk!).
          const maybeStaged = projects.get(prevPlannedId);
          if (maybeStaged && maybeStaged.meta?.lifecycle !== 'staging') {
            return null;
          }
          await lineages.abortStaging({ goalLineageId: prevLineageId, stagedProjectId: prevPlannedId }).catch(() => {});
          projects.delete(prevPlannedId);
          await fsPromises.rm(path.join(dataDir, 'research', 'projects', prevPlannedId), { recursive: true, force: true }).catch(() => {});
          await fsPromises.rm(path.join(dataDir, 'context', 'projects', prevPlannedId), { recursive: true, force: true }).catch(() => {});
          return null;
        }
        const existingDerived = projects.get(prevPlannedId);
        if (existingDerived && existingDerived.meta?.state === 'ready'
            && existingDerived.meta?.lifecycle !== 'staging'
            && Number.isInteger(existingDerived.meta?.seedSummary?.mountedCount)) {
          const dLineage = normalizeProjectLineage(existingDerived.meta, { projectId: prevPlannedId });
          const df = dLineage.derivedFrom;
          return {
            mode,
            projectId: prevPlannedId,
            sourceProjectId,
            sourceArtifactId: df?.sourceArtifactId ?? null,
            sourceContentHash: df?.sourceContentHash ?? null,
            goalLineageId: dLineage.goalLineageId,
            workspaceGeneration: dLineage.workspaceGeneration,
            supersedesProjectId: null,
            snapshotCreatedFromBranch: hasBranch,
            mountedSeedCount: existingDerived.meta.seedSummary?.mountedCount ?? null,
            mountedEdgeCount: existingDerived.meta.seedSummary?.edgeCount ?? null,
          };
        }
        if (!existingDerived || existingDerived.meta?.lifecycle === 'staging') {
          projects.delete(prevPlannedId);
          await fsPromises.rm(path.join(dataDir, 'research', 'projects', prevPlannedId), { recursive: true, force: true }).catch(() => {});
          await fsPromises.rm(path.join(dataDir, 'context', 'projects', prevPlannedId), { recursive: true, force: true }).catch(() => {});
        }
        return null;
      },
      run: async (intent) => {
        const newProjectId = intent?.metadata?.plannedProjectId || plannedProjectId;
        const resolvedLineageId = mode === 'supersede_goal' ? sourceLineage.goalLineageId : newProjectId;

        // 1. Stationary gate BEFORE any snapshot or staging write for supersede_goal.
        if (mode === 'supersede_goal') {
          await assertSourceStationaryForSuccession(source);
        }

        // 2. Unified single-channel entry: branch forks MUST materialize an immutable snapshot Proof Artifact first (setCanonical: false).
        let resolvedArtifactId = input.sourceArtifactId;
        if (hasBranch) {
          assertNotSuperseded(source);
          const branchInfo = await proofRefinement.getBranch({ projectId: sourceProjectId, branchId: input.sourceBranchId });
          const br = branchInfo.branch;
          const allowedBranchFacts = new Set([
            ...(br.baseClosureFactIds || []),
            ...(br.importedFactIds || []),
            ...(br.newFactIds || []),
          ]);
          for (const fid of input.seedRootFactIds) {
            check(allowedBranchFacts.has(fid), 'FORK_BRANCH_FACT_OUT_OF_SCOPE');
          }
          const snapTarget = typeof input.snapshotTargetStatement === 'string' && input.snapshotTargetStatement.trim()
            ? input.snapshotTargetStatement.trim()
            : `Verified closure snapshot from refinement branch ${input.sourceBranchId} (roots: ${input.seedRootFactIds.join(', ')})`;
          const snapTitle = typeof input.snapshotTitle === 'string' && input.snapshotTitle.trim()
            ? input.snapshotTitle.trim()
            : `Branch ${input.sourceBranchId} Snapshot`;
          const snap = await proofArtifacts.extract({
            projectId: sourceProjectId,
            rootFactIds: input.seedRootFactIds,
            artifactKind: 'independent_result',
            targetStatement: snapTarget,
            title: snapTitle,
            setCanonical: false,
            createdBy: 'fork_branch_snapshot',
          });
          resolvedArtifactId = snap.artifact.artifactId;
        } else if (!resolvedArtifactId) {
          // Resolve the current pointer only for a new request. A replay owns
          // the previously committed version, even if the pointer has moved.
          resolvedArtifactId = (await proofArtifacts.canonicalSummary(sourceProjectId))?.artifactId;
          check(resolvedArtifactId, 'REFINEMENT_NO_CANONICAL_ARTIFACT');
        }

        // 3. Real-time dynamic currentValidity.status === 'valid' gate (NEVER trust validationSnapshot alone).
        const artRes = await proofArtifacts.get({
          projectId: sourceProjectId,
          artifactId: resolvedArtifactId,
          refreshValidity: true,
        });
        const artifact = artRes.artifact;
        const validityStatus = artifact?.currentValidity?.status;
        if (validityStatus === 'source_unavailable') {
          throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
        }
        check(validityStatus === 'valid', 'FORK_ARTIFACT_INVALID');
        check(Array.isArray(artifact.facts) && artifact.facts.length >= 1
          && Array.isArray(artifact.rootFactIds) && artifact.rootFactIds.length >= 1
          && typeof artifact.contentHash === 'string' && SHA256.test(artifact.contentHash),
        'FORK_ARTIFACT_INVALID');

        // A proof statement cannot replace the source question. Private
        // derivations use their own question and never import a legacy roster.
        let question = mode === 'derive_new_goal' ? input.newProblem.trim() : null;
        let sourceOperatorProfile = line('noPreferences');
        if (mode === 'supersede_goal' || !privateProject) {
          const srcInput = await store.readJson(location(source, 'input.json'));
          if (mode === 'supersede_goal') {
            question = srcInput.problem;
            text(question);
            // Carry the question verbatim, replacing the previous generation's seed note.
            if (srcInput.derivedFrom) {
              const prior = question.lastIndexOf(seedMarker(srcInput.derivedFrom));
              if (prior > 0) question = question.slice(0, prior);
            }
          }
          if ((!privateProject || source.meta.schemaVersion === 2) && srcInput.operatorProfile?.trim()) {
            sourceOperatorProfile = srcInput.operatorProfile;
          }
        }

        const createdAtIso = new Date().toISOString();
        let nextWorkspaceGeneration = 1;
        if (mode === 'supersede_goal') {
          const stagedLineage = await lineages.beginStaging({
            goalLineageId: resolvedLineageId,
            currentActiveProjectId: sourceProjectId,
            currentWorkspaceGeneration: sourceLineage.workspaceGeneration,
            stagedProjectId: newProjectId,
            sourceArtifactId: resolvedArtifactId,
            sourceContentHash: artifact.contentHash,
          });
          nextWorkspaceGeneration = stagedLineage.allocatedWorkspaceGeneration;
        }

        const childTitle = typeof input.title === 'string' && input.title.trim()
          ? input.title.trim()
          : (mode === 'supersede_goal'
            ? (typeof source.meta.title === 'string' && source.meta.title.trim() ? source.meta.title.trim() : null)
            : (typeof artifact.title === 'string' && artifact.title.trim() ? artifact.title.trim() : null));
        const blank = (workerId) => ({
          workerId,
          ...(slots.workerLabels[workerId] ? { label: slots.workerLabels[workerId] } : {}),
          assignment: { state: 'unassigned' },
          start: { state: 'idle' },
          lastRun: null,
          runs: [],
          status: null,
        });
        const derivedFrom = {
          sourceProjectId,
          sourceArtifactId: resolvedArtifactId,
          sourceArtifactFamilyId: artifact.artifactFamilyId ?? null,
          sourceContentHash: artifact.contentHash,
          mode,
          createdAt: createdAtIso,
        };
        const forkProblem = buildForkProblemText(question, derivedFrom, artifact);
        const child = wrap({
          schemaVersion: privateProject ? 2 : 1,
          projectId: newProjectId,
          revision: 0,
          state: 'preparing',
          ...(childTitle ? { title: childTitle } : {}),
          projectKind: 'primary',
          goalLineageId: resolvedLineageId,
          workspaceGeneration: nextWorkspaceGeneration,
          supersedesProjectId: mode === 'supersede_goal' ? sourceProjectId : null,
          supersededByProjectId: null,
          lifecycle: 'staging',
          derivedFrom,
          creator: source.meta.creator ? copy(source.meta.creator) : null,
          taskId: null,
          taskCreation: 'confirmed',
          taskSettlement: 'confirmed',
          main: null,
          startup: { state: startGoal ? 'not-sent' : 'skipped' },
          error: null,
          workerPolicy,
          researchMode: source.meta.researchMode ?? 'default',
          assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
          ...(privateProject ? { researchers: [] } : {
            worker: blank(WORKER),
            ...(slots.workers > 1 && { extraWorkers: PROJECT_WORKER_IDS.slice(1, slots.workers).map(blank) }),
          }),
        });
        projects.set(newProjectId, child);

        let committedSuccession = false;
        let createdMainSessionId = null;
        try {
          await store.mkdir(`${BASE}/${newProjectId}`, true);
          freshProjects.add(child);
          await store.write(location(child, 'input.json'), json({
            problem: forkProblem,
            ...(childTitle ? { title: childTitle } : {}),
            operatorProfile: sourceOperatorProfile,
            workerPolicy,
            ...slots,
            startGoal,
            derivedFrom,
          }));
          await save(child);

          const prepared = await bounded(contexts.prepare({
            projectId: newProjectId,
            problem: forkProblem,
            operatorProfile: sourceOperatorProfile,
            workerTask: line('unassigned'),
          }));
          check(prepared?.projectId === newProjectId && prepared.state === 'ready' && prepared.reused !== true, 'PROJECT_NOT_FRESH');
          const mainWs = await bounded(contexts.prepareProjectWorkspace({ projectId: newProjectId, role: 'main' }));
          for (const worker of workersOf(child.meta)) {
            await bounded(contexts.prepareProjectWorkspace({ projectId: newProjectId, role: 'worker', workerId: worker.workerId }));
          }
          const cwd = store.absolute(`context/projects/${newProjectId}/main`);
          const kind = `math-project:${newProjectId}:main`;
          check(mainWs?.state === 'ready' && mainWs.cwd === cwd && mainWs.scope === 'project-main' && mainWs.localMemory === null,
            'PROJECT_WORKSPACE_MISMATCH');

          await store.write(`context/projects/${newProjectId}/main/SEED_PROVENANCE.json`, json({
            schemaVersion: 1,
            mode,
            sourceProjectId,
            sourceArtifactId: resolvedArtifactId,
            sourceArtifactFamilyId: artifact.artifactFamilyId ?? null,
            sourceContentHash: artifact.contentHash,
            rootFactIds: [...artifact.rootFactIds],
            closureFactIds: artifact.facts.map((f) => f.factId),
            goalLineageId: resolvedLineageId,
            workspaceGeneration: nextWorkspaceGeneration,
            createdAt: createdAtIso,
          }));

          const binding = await bounded(track(child, createMainSession(sdk, {
            profiles,
            cwd,
            kind,
            ...(childTitle ? { title: childTitle } : {}),
            includeGoalTools: true,
            ...(privateProject && { privatePool: true }),
            onState: async (state) => { child.meta.main = copy(state); await save(child); },
          })));
          check(binding?.state === 'ready' && binding.identityConfirmed === true && binding.cwd === cwd && binding.kind === kind
            && binding.namespace === 'home' && binding.visibility === 'public' && binding.ownerPluginId === APP
            && typeof binding.sessionId === 'string', 'PROJECT_MAIN_UNCONFIRMED');
          createdMainSessionId = binding.sessionId;

          child.meta.main = copy(binding);
          child.meta.state = 'ready';
          await save(child);

          // Mount full-DAG read-only closure seeds in Python Core BEFORE committing succession!
          const seedFactsPayload = artifact.facts.map((f) => ({
            factId: f.factId,
            sourceContentSha256: f.sha256 || artifact.proofManifest?.factDigests?.[f.factId],
            problemId: f.problemId || sourceProjectId,
            author: f.author || 'worker-1',
            predecessors: Array.isArray(f.predecessors) ? [...f.predecessors] : [],
            statement: f.statement,
            proof: f.proof,
            intuition: typeof f.intuition === 'string' ? f.intuition : '',
            glossaryIntroduces: object(f.glossaryIntroduces) ? { ...f.glossaryIntroduces } : {},
            externalRefs: Array.isArray(f.externalRefs) ? copy(f.externalRefs) : [],
          }));
          let mountRes;
          try {
            mountRes = await queueSubprojectCore(child, 'seed_mount_closure', {
              sourceProjectId,
              sourceArtifactId: resolvedArtifactId,
              sourceContentHash: artifact.contentHash,
              rootFactIds: [...artifact.rootFactIds],
              facts: seedFactsPayload,
              glossary: object(artifact.definitions) ? { ...artifact.definitions } : {},
            });
          } catch (error) {
            throw mapSeedMountCoreError(error) || error;
          }
          const mountedSeedCount = Number.isInteger(mountRes?.mountedCount) ? mountRes.mountedCount : seedFactsPayload.length;
          const mountedEdgeCount = Number.isInteger(mountRes?.edgeCount)
            ? mountRes.edgeCount
            : seedFactsPayload.reduce((acc, f) => acc + f.predecessors.length, 0);
          child.meta.seedSummary = {
            mode: 'closure_dag',
            mountedCount: mountedSeedCount,
            edgeCount: mountedEdgeCount,
            sourceArtifactId: resolvedArtifactId,
            sourceContentHash: artifact.contentHash,
          };
          await save(child);

          if (typeof onSuccessionPhase === 'function') {
            await onSuccessionPhase('after_staging_ready', {
              goalLineageId: resolvedLineageId,
              sourceProjectId,
              newProjectId,
              workspaceGeneration: nextWorkspaceGeneration,
              mode,
            });
          }

          // R3 fix: re-verify live source artifact validity right before final commit (both via Core AND under
          // the shared fact-mutation lock serialized with fact_revoke so no revoked fact can ever become active!).
          const liveRecheck = await proofArtifacts.get({
            projectId: sourceProjectId,
            artifactId: resolvedArtifactId,
            refreshValidity: true,
          });
          if (liveRecheck?.artifact?.currentValidity?.status === 'source_unavailable') {
            throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
          }
          check(liveRecheck?.artifact?.currentValidity?.status === 'valid', 'FORK_ARTIFACT_INVALID');

          let prunedDependencyFactIds = [];
          if (mode === 'supersede_goal') {
            await withFactMutationLock(sourceProjectId, async () => {
              await assertSourceStationaryForSuccession(source);
              ({ prunedDependencyFactIds } = await assertSourceArtifactClosureLiveOnDisk(sourceProjectId, artifact));
              await lineages.commitSuccession({
                goalLineageId: resolvedLineageId,
                previousProjectId: sourceProjectId,
                newProjectId,
                newWorkspaceGeneration: nextWorkspaceGeneration,
                sourceArtifactId: resolvedArtifactId,
                sourceContentHash: artifact.contentHash,
              });
              committedSuccession = true;
              // Enforce read-only access before queued fact mutations can resume, even if persistence stalls.
              source.meta.projectKind = 'primary';
              source.meta.goalLineageId = resolvedLineageId;
              source.meta.workspaceGeneration = sourceLineage.workspaceGeneration;
              source.meta.supersededByProjectId = newProjectId;
              source.meta.lifecycle = 'superseded';
            });

            if (typeof onSuccessionPhase === 'function') {
              await onSuccessionPhase('after_lineage_commit', {
                goalLineageId: resolvedLineageId,
                sourceProjectId,
                newProjectId,
                workspaceGeneration: nextWorkspaceGeneration,
                mode,
              });
            }

            // Persist the successor before the superseded project.
            child.meta.lifecycle = 'active';
            await save(child);

            if (typeof onSuccessionPhase === 'function') {
              await onSuccessionPhase('after_new_materialized', {
                goalLineageId: resolvedLineageId,
                sourceProjectId,
                newProjectId,
                workspaceGeneration: nextWorkspaceGeneration,
                mode,
              });
            }

            await save(source);
          } else {
            // Only promote derive_new_goal from staging -> active AFTER re-verifying live closure under lock.
            await withFactMutationLock(sourceProjectId, async () => {
              ({ prunedDependencyFactIds } = await assertSourceArtifactClosureLiveOnDisk(sourceProjectId, artifact));
              child.meta.lifecycle = 'active';
              await save(child);
              committedSuccession = true;
            });
          }

          if (startGoal) {
            child.meta.startup = { state: 'pending' };
            await save(child);
            const goalInfo = await bounded(goals.startFromSetup(newProjectId, binding));
            const kickoffText = setupKickoff(child.meta, binding, goalInfo);
            const sent = await bounded(track(child, sdk.sessions.send({ sessionId: binding.sessionId, text: kickoffText })));
            check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath,
              'PROJECT_STARTUP_UNCONFIRMED');
            child.meta.startup = { state: 'accepted' };
            await save(child);
          }
          invalidateDashboardProjectAvailability(newProjectId);
          invalidateDashboardProjectAvailability(sourceProjectId);

          return {
            mode,
            projectId: newProjectId,
            sourceProjectId,
            sourceArtifactId: resolvedArtifactId,
            sourceContentHash: artifact.contentHash,
            goalLineageId: resolvedLineageId,
            workspaceGeneration: nextWorkspaceGeneration,
            supersedesProjectId: mode === 'supersede_goal' ? sourceProjectId : null,
            snapshotCreatedFromBranch: hasBranch,
            mountedSeedCount,
            mountedEdgeCount,
            prunedDependencyFactIds,
          };
        } catch (err) {
          if (!committedSuccession && err?.simulateProcessCrash !== true) {
            // Respect visible-main non-deletion contract: archive only if Host exposes archive; never delete visible main.
            if (createdMainSessionId && typeof sdk.sessions?.archive === 'function') {
              await bounded(sdk.sessions.archive({ sessionId: createdMainSessionId })).catch(() => {});
            }
            if (mode === 'supersede_goal') {
              await lineages.abortStaging({ goalLineageId: resolvedLineageId, stagedProjectId: newProjectId }).catch(() => {});
            }
            projects.delete(newProjectId);
            await fsPromises.rm(path.join(dataDir, 'research', 'projects', newProjectId), { recursive: true, force: true }).catch(() => {});
            await fsPromises.rm(path.join(dataDir, 'context', 'projects', newProjectId), { recursive: true, force: true }).catch(() => {});
          }
          throw err;
        }
      },
    });
    if (receipt.idempotentReplay) {
      const lifecycle = projects.get(receipt.projectId)?.meta.lifecycle;
      if (lifecycle === 'superseded') return { ...receipt, generationStatus: 'superseded' };
      if (lifecycle === 'archived' && mode === 'supersede_goal') return { ...receipt, generationStatus: 'rolled_back' };
    }
    return receipt;
  }

  async function rollbackSuccession(input, ctx) {
    const goals = getGoals();
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId', 'reason', 'confirmRollback'], ['projectId']);
    check(input.confirmRollback === true, 'PROJECT_ROLLBACK_CONFIRMATION_REQUIRED');
    if (input.reason !== undefined && input.reason !== null) text(input.reason, 4096);

    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p);
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');

    const pLineage = normalizeProjectLineage(p.meta, { projectId });
    check(pLineage.projectKind === 'primary' && pLineage.workspaceGeneration >= 2
      && typeof pLineage.supersedesProjectId === 'string', 'PROJECT_ROLLBACK_INVALID');
    const restoreProjectId = pLineage.supersedesProjectId;
    const restored = get(restoreProjectId);
    live(restored);

    // Target project must be stationary before rollback (R2 fix: use canonical settled worker check).
    const peekedGoal = goals?.peekState(projectId)?.state ?? null;
    const resolvedState = await resolveProofProjectState(projectId);
    check(peekedGoal !== 'active' && resolvedState.state !== 'active', 'PROJECT_ROLLBACK_GOAL_ACTIVE');
    check(!(await isAnyWorkerBusy(p)), 'PROJECT_ROLLBACK_BUSY');

    // Enforce 0-new-facts invariant: rollback is only allowed when the new generation has 0 new non-seed facts.
    const [seedRes, factListRes] = await Promise.all([
      queueSubprojectCore(p, 'seed_status', {}),
      queueSubprojectCore(p, 'fact_list', {}),
    ]);
    const seedIds = new Set(Array.isArray(seedRes?.seedFactIds) ? seedRes.seedFactIds : []);
    const allFacts = Array.isArray(factListRes?.facts) ? factListRes.facts : [];
    const newFacts = allFacts.filter((f) => typeof f?.fact_id === 'string' && !seedIds.has(f.fact_id));
    check(newFacts.length === 0, 'PROJECT_ROLLBACK_HAS_NEW_FACTS');

    const committed = await lineages.commitRollback({
      goalLineageId: pLineage.goalLineageId,
      activeProjectId: projectId,
      restoreProjectId,
      reason: input.reason ?? null,
    });

    p.meta.lifecycle = 'archived';
    p.meta.supersededByProjectId = null;
    await save(p);

    restored.meta.lifecycle = 'active';
    restored.meta.supersededByProjectId = null;
    await save(restored);
    invalidateDashboardProjectAvailability(projectId);
    invalidateDashboardProjectAvailability(restoreProjectId);

    return {
      rolledBackProjectId: projectId,
      restoredProjectId: restoreProjectId,
      goalLineageId: pLineage.goalLineageId,
      activeWorkspaceGeneration: committed.activeWorkspaceGeneration,
    };
  }

  async function lineageInfo(projectIdRaw, ctx) {
    openForBusiness();
    const projectId = contextId(projectIdRaw);
    const p = get(projectId);
    live(p);
    await authorize(p, ctx);
    const norm = normalizeProjectLineage(p.meta, { projectId });
    if (norm.projectKind !== 'primary') {
      return { projectId, ...norm, lineage: null };
    }
    const record = await lineages.read(norm.goalLineageId);
    return {
      projectId,
      ...norm,
      lineage: record,
    };
  }

  /**
   * Phase 3B (Reverse): Locally invalidate a mounted closure seed fact on a derived/successor project.
   * - Calls Python Core `seed_invalidate` (strictly local to this project; never touches source fact_graph/).
   * - Refreshes local Proof Artifacts' live `currentValidity` & freezes any affected open refinement branches.
   * - Appends a structured read-only review alert to the source project (`seed-review-alerts.jsonl`)
   *   so the source researcher can review and decide whether to run formal `fact_revoke`.
   */
  async function invalidateProjectSeed(args, ctx) {
    openForBusiness();
    fields(args, ['projectId', 'factId', 'reason', 'evidenceSummary'], ['projectId', 'factId', 'reason']);
    const projectId = contextId(args.projectId);
    check(typeof args.factId === 'string' && FACT_ID.test(args.factId), 'PROJECT_INVALID_INPUT');
    check(typeof args.reason === 'string' && args.reason.trim().length > 0 && !args.reason.includes('\0')
      && Buffer.byteLength(args.reason, 'utf8') <= 4096, 'PROJECT_INVALID_INPUT');
    let evidenceSummary = null;
    if (args.evidenceSummary !== undefined && args.evidenceSummary !== null) {
      check(typeof args.evidenceSummary === 'string' && !args.evidenceSummary.includes('\0')
        && Buffer.byteLength(args.evidenceSummary, 'utf8') <= 4096, 'PROJECT_INVALID_INPUT');
      evidenceSummary = args.evidenceSummary.trim() || null;
    }
    const p = get(projectId);
    live(p); ready(p);
    const actorRole = await authorize(p, ctx, false);
    const actor = actorRole === 'creator' ? await callerLabel(sdk, ctx) : actorRole;
    live(p);
    assertNotSuperseded(p);

    const coreRes = await withFactMutationLock(projectId, async () => {
      try {
        return await queueSubprojectCore(p, 'seed_invalidate', {
          factId: args.factId,
          reason: args.reason.trim(),
          ...(evidenceSummary !== null ? { evidenceSummary } : {}),
        });
      } catch (error) {
        const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' ? error.cause : error;
        const coreCode = core?.coreError?.code || core?.coreCode || null;
        if (coreCode === 'not_a_seed') throw Object.assign(failure('SEED_NOT_FOUND'), { cause: error });
        if (coreCode === 'already_invalidated') throw Object.assign(failure('SEED_ALREADY_INVALIDATED'), { cause: error });
        if (coreCode === 'unsupported_seed_mode') throw Object.assign(failure('SEED_INVALIDATION_UNSUPPORTED'), { cause: error });
        if (coreCode === 'invalid_request') throw Object.assign(failure('PROJECT_INVALID_INPUT'), { cause: error });
        throw error;
      }
    });

    // Refresh local Proof Artifacts dynamically (immutable contentHash & validationSnapshot untouched)
    const affectedSet = new Set(Array.isArray(coreRes?.affectedFactIds) ? coreRes.affectedFactIds : [args.factId]);
    let affectedArtifacts = [];
    try {
      const listed = await proofArtifacts.list({ projectId, refreshValidity: true });
      affectedArtifacts = (listed.artifacts || [])
        .filter((a) => a.currentValidity?.status !== 'valid'
          && (a.currentValidity?.invalidatedSeedFactIds || []).some((fid) => affectedSet.has(fid)))
        .map((a) => ({
          artifactId: a.artifactId,
          status: a.currentValidity?.status || 'invalid',
          invalidatedSeedFactIds: a.currentValidity?.invalidatedSeedFactIds || [],
        }));
    } catch {
      affectedArtifacts = [];
    }

    // Freeze any open local refinement branches impacted by the invalidated seed
    if (typeof proofRefinement?.markRevokedFactsImpact === 'function') {
      await proofRefinement.markRevokedFactsImpact({
        projectId,
        revokedFactIds: [...affectedSet],
        reason: coreRes.reason,
        actor,
      }).catch(() => {});
    }

    // Append read-only review alert to the source project (NEVER mutates source fact_graph!)
    const prov = object(coreRes?.seedProvenance) ? coreRes.seedProvenance : null;
    const sourceAlert = prov?.sourceProjectId
      ? await appendSeedReviewAlert(dataDir, prov.sourceProjectId, {
        sourceArtifactId: prov.sourceArtifactId ?? null,
        sourceFactId: prov.sourceFactId ?? args.factId,
        sourceContentSha256: prov.sourceContentSha256 ?? null,
        reporterProjectId: projectId,
        reporterProjectTitle: typeof p.meta.title === 'string' ? p.meta.title : null,
        reporterActor: actor,
        reason: coreRes.reason,
        evidenceSummary: coreRes.evidenceSummary ?? null,
        reporterAffectedSeedFactIds: coreRes.affectedSeedFactIds || [],
        reporterAffectedLocalFactIds: coreRes.affectedLocalFactIds || [],
      })
      : { delivered: false, reason: 'NO_SOURCE_PROVENANCE' };

    return {
      projectId,
      invalidatedFactId: coreRes.invalidatedFactId,
      seedProvenance: copy(prov),
      reason: coreRes.reason,
      evidenceSummary: coreRes.evidenceSummary ?? null,
      author: coreRes.author,
      invalidatedAt: coreRes.invalidatedAt,
      affectedSeedFactIds: [...(coreRes.affectedSeedFactIds || [])],
      affectedLocalFactIds: [...(coreRes.affectedLocalFactIds || [])],
      affectedFactIds: [...(coreRes.affectedFactIds || [])],
      affectedArtifacts,
      sourceAlert,
    };
  }

  /** Phase 3B: Read downstream seed invalidation review alerts recorded on a source project (allowed on active & superseded). */
  async function listSeedReviewAlerts(projectIdRaw, ctx) {
    openForBusiness();
    const projectId = contextId(projectIdRaw);
    const p = get(projectId);
    live(p);
    await authorize(p, ctx, false, undefined, { readOnly: true });
    return await readSeedReviewAlerts(dataDir, projectId);
  }

  /** Phase 3B (Forward): Read mounted closure seed status overlaid with live upstream `seedProvenance` validity & downstream impact. */
  async function seedStatus(projectIdRaw, ctx) {
    openForBusiness();
    const projectId = contextId(projectIdRaw);
    const p = get(projectId);
    live(p); ready(p);
    await authorize(p, ctx, false, undefined, { readOnly: true });
    const coreRes = await queueSubprojectCore(p, 'seed_status', {});
    if (coreRes?.mode !== 'closure_dag') {
      return {
        ...coreRes,
        sourceAvailable: true,
        upstreamStatus: 'valid',
        upstreamRevokedFactIds: [],
        upstreamRevocationReasons: {},
        upstreamInvalidatedFactIds: [],
        upstreamInvalidationReasons: {},
        upstreamTamperedFactIds: [],
        upstreamUnavailableFactIds: [],
        combinedInvalidSeedFactIds: [],
      };
    }
    const impact = await evaluateSeedInvalidationImpact(dataDir, projectId);
    return {
      ...coreRes,
      sourceAvailable: impact.upstream.sourceAvailable,
      upstreamStatus: impact.upstream.status,
      upstreamRevokedFactIds: impact.upstream.upstreamRevokedFactIds,
      upstreamRevocationReasons: impact.upstream.upstreamRevocationReasons,
      upstreamInvalidatedFactIds: impact.upstream.upstreamInvalidatedFactIds,
      upstreamInvalidationReasons: impact.upstream.upstreamInvalidationReasons,
      upstreamTamperedFactIds: impact.upstream.upstreamTamperedFactIds,
      upstreamUnavailableFactIds: impact.upstream.upstreamUnavailableFactIds,
      combinedInvalidSeedFactIds: impact.combinedInvalidSeedFactIds,
      affectedSeedFactIds: impact.affectedSeedFactIds,
      affectedLocalFactIds: impact.affectedLocalFactIds,
      affectedFactIds: impact.affectedFactIds,
    };
  }

  async function manageProofArtifact(input, ctx) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    fields(input, [
      'action', 'projectId', 'artifactId', 'rootFactIds', 'artifactKind',
      'targetStatement', 'title', 'description', 'concludingFactId',
      'artifactFamilyId', 'setCanonical', 'target', 'confirm',
    ], ['action', 'projectId']);
    const action = input.action;
    check(['list', 'get', 'extract', 'restore'].includes(action), 'PROJECT_INVALID_INPUT');
    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p); ready(p);
    const readOnly = action === 'list' || action === 'get';
    check(await authorize(p, ctx, false, undefined, { readOnly }) === 'creator', 'PROJECT_OWNER_DENIED');
    if (action === 'list') {
      return await proofArtifacts.list({ projectId, refreshValidity: true });
    }
    let artifactId = input.artifactId;
    if (action === 'get' || action === 'restore') {
      check(typeof artifactId === 'string' && artifactId.length > 0, 'PROJECT_INVALID_INPUT');
      if (!ARTIFACT_ID_RE.test(artifactId)) {
        const { artifacts } = await proofArtifacts.list({ projectId, refreshValidity: false });
        artifactId = resolveShortId(artifactId, artifacts.map(a => a.artifactId), { entityType: 'artifact' }).id;
      }
    }
    if (action === 'get') return proofArtifacts.get({ projectId, artifactId, refreshValidity: true });
    assertNotSuperseded(p);
    if (action === 'extract') {
      return await proofArtifacts.extract({
        projectId,
        rootFactIds: input.rootFactIds,
        artifactKind: input.artifactKind,
        targetStatement: input.targetStatement,
        title: input.title ?? null,
        description: input.description ?? null,
        concludingFactId: input.concludingFactId ?? null,
        artifactFamilyId: input.artifactFamilyId ?? null,
        setCanonical: input.setCanonical === true,
        createdBy: await callerLabel(sdk, ctx),
      });
    }
    // action === 'restore'
    check(input.confirm === true, 'PROOF_RESTORE_CONFIRMATION_REQUIRED');
    const target = input.target ?? 'canonical';
    check(target === 'canonical' || target === 'family', 'PROJECT_INVALID_INPUT');
    return await proofArtifacts.restore({
      projectId,
      artifactId,
      target,
      actor: await callerLabel(sdk, ctx),
    });
  }

  return Object.freeze({
    forkFromProof,
    rollbackSuccession,
    lineageInfo,
    invalidateProjectSeed,
    listSeedReviewAlerts,
    seedStatus,
    manageProofArtifact,
  });
}

function legacyWorkers(input, meta) {
  const labels = Array.isArray(input.workerLabels) ? input.workerLabels.length : 0;
  const workers = Object.hasOwn(input, 'workers') ? input.workers
    : labels || workersOf(meta).length || DEFAULT_PROJECT_WORKERS;
  check(isProjectWorkerCount(workers), 'PROJECT_INVALID_INPUT');
  let workerLabels = {};
  if (Object.hasOwn(input, 'workerLabels') && input.workerLabels !== null) {
    try { workerLabels = normalizeWorkerLabelsInput(input.workerLabels, workers); }
    catch { throw failure('PROJECT_INVALID_INPUT'); }
  }
  return { workers, workerLabels };
}
