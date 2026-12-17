import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { contextId } from '../context-service.mjs';
import { ARTIFACT_ID_RE } from '../proof-artifact-service.mjs';
import { hashRequestPayload, normalizeIdempotencyKey } from '../idempotency-store.mjs';
import { queryListItems } from '../id-resolver.mjs';
import {
  loadRefinementIndex,
  loadRefinementBranch,
  loadRefinementTask,
} from '../data-compat.mjs';
import {
  REFINEMENT_SCHEMA_VERSION,
  BRANCH_ID_RE,
  TASK_ID_RE,
  DISCOVERY_REVIEW_ID_RE,
  REFINEMENT_MEMORY_AUTHORITY,
  FACT_ID_RE,
  MAX_RECORD_BYTES,
  isPlainObject,
  fail,
  check,
  cleanText,
  setRefinementWorkerRuns,
  releaseWorkerRun,
  normalizeTask,
  makeBranchId,
  makeTaskId,
  makeMemoryId,
  makeDiscoveryReviewId,
  makeEmptyIndex,
  summarizeBranch,
  summarizeTask,
  summarizeDiscoveryReview,
} from './primitives.mjs';
import {
  computeBranchAllowedFactIds,
  validateTaskScope,
  buildEffectiveCoreScope,
} from './scope.mjs';

async function ensureSafeDir(dirPath, rootDir) {
  const boundary = path.resolve(rootDir);
  const resolved = path.resolve(dirPath);
  check(resolved === boundary || resolved.startsWith(`${boundary}${path.sep}`),
    'REFINEMENT_UNSAFE_PATH', 'Path escapes data root');
  const rootStat = await fs.lstat(boundary);
  check(!rootStat.isSymbolicLink() && rootStat.isDirectory(), 'REFINEMENT_UNSAFE_PATH', 'Data root is invalid');
  const rel = path.relative(boundary, resolved);
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = boundary;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'REFINEMENT_UNSAFE_PATH', 'Unsafe directory component');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      try { await fs.mkdir(cur, { mode: 0o700 }); } catch (mkErr) { if (mkErr?.code !== 'EEXIST') throw mkErr; }
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'REFINEMENT_UNSAFE_PATH', 'Unsafe directory component');
    }
  }
  return resolved;
}

async function atomicWriteJson(filePath, rootDir, payload) {
  const target = path.resolve(filePath);
  await ensureSafeDir(path.dirname(target), rootDir);
  const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  check(bytes.length <= MAX_RECORD_BYTES, 'REFINEMENT_RECORD_TOO_LARGE', 'Record exceeds 16 MiB limit');
  try {
    const existing = await fs.lstat(target);
    check(!existing.isSymbolicLink() && existing.isFile(), 'REFINEMENT_UNSAFE_PATH', 'Target is not a regular file');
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
  check(target.startsWith(`${boundary}${path.sep}`), 'REFINEMENT_UNSAFE_PATH', 'Path escapes data root');
  const parts = path.relative(boundary, target).split(path.sep).filter(Boolean);
  let cur = boundary;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    const st = await fs.lstat(cur);
    check(!st.isSymbolicLink(), 'REFINEMENT_UNSAFE_PATH', 'Symlink refused');
    if (i < parts.length - 1) check(st.isDirectory(), 'REFINEMENT_UNSAFE_PATH', 'Non-directory parent');
  }
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await handle.stat();
    check(st.isFile() && st.size <= MAX_RECORD_BYTES, 'REFINEMENT_INVALID_RECORD', 'Invalid refinement file');
    const raw = await handle.readFile();
    return JSON.parse(raw.toString('utf8'));
  } finally {
    await handle.close();
  }
}

export function createRefinementStore({
  rootDir,
  idempotency,
  proofArtifacts,
  resolveProjectState,
  assertOpen,
  withProjectLock,
  runWithFactLock,
  onTaskSaved = null,
  onDiscoveryReviewCreated = null,
}) {
  function projectDir(projectId) {
    return path.join(rootDir, 'proof-refinement', projectId);
  }

  function indexPath(projectId) {
    return path.join(projectDir(projectId), 'index.json');
  }

  function branchPath(projectId, branchId) {
    return path.join(projectDir(projectId), 'branches', `${branchId}.json`);
  }

  function taskPath(projectId, taskId) {
    return path.join(projectDir(projectId), 'tasks', `${taskId}.json`);
  }

  function discoveryReviewPath(projectId, reviewId) {
    return path.join(projectDir(projectId), 'discovery-reviews', `${reviewId}.json`);
  }

  async function findDiscoveryReviewForPublishedDecision({ projectId, taskId, decision, publishedArtifactId }) {
    const dir = path.join(projectDir(projectId), 'discovery-reviews');
    let entries;
    try {
      entries = await fs.readdir(dir);
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
    for (const file of entries.filter((f) => f.endsWith('.json')).sort()) {
      const reviewId = file.slice(0, -5);
      if (!DISCOVERY_REVIEW_ID_RE.test(reviewId)) continue;
      let rec;
      try {
        rec = await safeReadJson(path.join(dir, file), rootDir);
      } catch {
        continue;
      }
      if (
        isPlainObject(rec)
        && rec.reviewId === reviewId
        && rec.projectId === projectId
        && rec.taskId === taskId
        && rec.decision === decision
        && rec.alternativeMethods?.publishedArtifactId === publishedArtifactId
      ) {
        return rec;
      }
    }
    return null;
  }

  async function saveDiscoveryReview(projectId, review) {
    await atomicWriteJson(discoveryReviewPath(projectId, review.reviewId), rootDir, review);
  }

  async function readDiscoveryReview(projectId, reviewId) {
    check(typeof reviewId === 'string' && DISCOVERY_REVIEW_ID_RE.test(reviewId),
      'REFINEMENT_INVALID_INPUT', 'Invalid discovery reviewId');
    try {
      const rec = await safeReadJson(discoveryReviewPath(projectId, reviewId), rootDir);
      check(isPlainObject(rec) && rec.reviewId === reviewId && rec.projectId === projectId,
        'REFINEMENT_INVALID_RECORD', 'Corrupt discovery review record');
      return rec;
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('REFINEMENT_DISCOVERY_REVIEW_NOT_FOUND', `Discovery review ${reviewId} not found`);
      throw err;
    }
  }

  /**
   * Phase 4C: Persist a structured Discovery Review snapshot on refinement completion
   * (merged / saved_alternative / abandoned). Covers exited old facts, newly created facts
   * (strictly excluding pre-existing imported project facts), imported existing facts,
   * and alternative/unmerged methods. Runs 100% standalone offline without any external discovery system.
   */
  async function persistDiscoveryReview({ projectId, branch, task, decision, publishedArtifact = null, idx }) {
    const candidateReview = task.candidateReview || null;
    const diff = candidateReview?.diff || null;
    const structural = diff?.structural || {};
    const nowIso = new Date().toISOString();

    const exitedResults = (structural.removed || []).map((item) => ({
      factId: item.factId,
      statement: item.statement || '',
      wasReplaced: Boolean(item.wasReplaced),
      preservedInHistory: true,
      isRevoked: false,
      candidateForIndependentArchive: true,
    }));

    const newFactIdSet = new Set(branch.newFactIds || []);
    const importedFactIdSet = new Set(branch.importedFactIds || []);
    const newlyCreatedById = new Map();
    const importedExistingById = new Map();
    for (const item of structural.added || []) {
      if (newFactIdSet.has(item.factId)) {
        newlyCreatedById.set(item.factId, {
          factId: item.factId,
          statement: item.statement || '',
          isReplacement: Boolean(item.isReplacement),
          rebuiltDownstream: Boolean(item.rebuiltDownstream),
        });
      } else {
        importedExistingById.set(item.factId, {
          factId: item.factId,
          statement: item.statement || '',
          wasExplicitlyImported: importedFactIdSet.has(item.factId),
          isReplacement: Boolean(item.isReplacement),
        });
      }
    }
    for (const rec of branch.newFactRecords || []) {
      if (rec?.factId && !newlyCreatedById.has(rec.factId)) {
        newlyCreatedById.set(rec.factId, {
          factId: rec.factId,
          statement: rec.statement || '',
          isReplacement: false,
          rebuiltDownstream: false,
        });
      }
    }
    for (const fid of branch.newFactIds || []) {
      if (!newlyCreatedById.has(fid)) {
        newlyCreatedById.set(fid, { factId: fid, statement: '', isReplacement: false, rebuiltDownstream: false });
      }
    }

    const strengthenedResults = (structural.strengthened || []).map((s) => ({
      oldFactId: s.oldFactId,
      newFactId: s.newFactId,
      newStatement: s.newStatement || '',
      note: s.note || '',
    }));

    const alternativeMethods = {
      decision,
      branchName: branch.name,
      branchObjective: branch.objective,
      taskType: task.type,
      taskObjective: task.objective,
      commentary: diff?.commentary || task.handoff || null,
      replacementMap: candidateReview?.replacementMap || [],
      publishedArtifactId: publishedArtifact?.artifactId || null,
      publishedDisplayVersion: publishedArtifact?.displayVersion || null,
      hasUnmergedAlternative: decision === 'saved_alternative' || (decision === 'abandoned' && newlyCreatedById.size > 0),
    };

    const record = {
      schemaVersion: 1,
      reviewId: makeDiscoveryReviewId(),
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      baseArtifactId: branch.baseArtifactId,
      decision,
      exitedResults,
      newlyCreatedResults: [...newlyCreatedById.values()],
      importedExistingResults: [...importedExistingById.values()],
      strengthenedResults,
      alternativeMethods,
      exportStatus: {
        exported: false,
        externalSystem: null,
        externalRef: null,
        exportedAt: null,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await saveDiscoveryReview(projectId, record);
    if (!isPlainObject(idx.discoveryReviews)) idx.discoveryReviews = {};
    idx.discoveryReviews[record.reviewId] = summarizeDiscoveryReview(record);

    if (typeof onDiscoveryReviewCreated === 'function') {
      try {
        await onDiscoveryReviewCreated(structuredClone(record));
      } catch {
        // Loose coupling: external discovery system failure must NEVER disrupt refinement settlement!
      }
    }
    return record;
  }

  async function readIndex(projectId) {
    try {
      const idx = await safeReadJson(indexPath(projectId), rootDir);
      return loadRefinementIndex(idx, { projectId });
    } catch (err) {
      if (err?.code === 'ENOENT') return makeEmptyIndex(projectId);
      throw err;
    }
  }

  async function saveIndex(projectId, idx) {
    idx.updatedAt = new Date().toISOString();
    await atomicWriteJson(indexPath(projectId), rootDir, idx);
  }

  async function readBranch(projectId, branchId) {
    check(typeof branchId === 'string' && BRANCH_ID_RE.test(branchId),
      'REFINEMENT_INVALID_INPUT', 'Invalid branchId');
    try {
      const rec = await safeReadJson(branchPath(projectId, branchId), rootDir);
      return loadRefinementBranch(rec, { projectId, branchId });
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('REFINEMENT_BRANCH_NOT_FOUND', `Branch ${branchId} not found`);
      throw err;
    }
  }

  async function saveBranch(projectId, branch) {
    branch.updatedAt = new Date().toISOString();
    await atomicWriteJson(branchPath(projectId, branch.branchId), rootDir, branch);
  }

  async function readTask(projectId, taskId) {
    check(typeof taskId === 'string' && TASK_ID_RE.test(taskId),
      'REFINEMENT_INVALID_INPUT', 'Invalid taskId');
    try {
      const rec = await safeReadJson(taskPath(projectId, taskId), rootDir);
      const task = loadRefinementTask(rec, { projectId, taskId });
      const runs = task.activeWorkerRuns ?? (task.activeWorkerRun ? [task.activeWorkerRun] : []);
      check(Array.isArray(runs) && runs.every((r) => typeof r?.runId === 'string' && typeof r.workerId === 'string'),
        'REFINEMENT_INVALID_RECORD', 'Invalid task worker runs');
      setRefinementWorkerRuns(task, runs);
      return task;
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('REFINEMENT_TASK_NOT_FOUND', `Task ${taskId} not found`);
      throw err;
    }
  }

  async function saveTask(projectId, task) {
    task.updatedAt = new Date().toISOString();
    await atomicWriteJson(taskPath(projectId, task.taskId), rootDir, task);
    onTaskSaved?.(projectId, task);
  }

  async function assertProjectNotSuperseded(projectId) {
    if (typeof resolveProjectState !== 'function') return null;
    const projectInfo = await resolveProjectState(projectId);
    if (projectInfo && (projectInfo.isSuperseded === true || projectInfo.lifecycle === 'superseded')) {
      throw fail('PROJECT_SUPERSEDED_READONLY',
        `Project ${projectId} has been superseded and is read-only for refinement writes.`);
    }
    return projectInfo;
  }

  // Plans are content-addressed records, never entries in the branch/task index.
  async function getPlan({ projectId: rawProjectId, planId }) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    check(typeof planId === 'string' && /^rp-[a-f0-9]{64}$/.test(planId), 'REFINEMENT_INVALID_INPUT', 'Invalid planId');
    let plan;
    try {
      plan = await safeReadJson(path.join(projectDir(projectId), 'plans', `${planId}.json`), rootDir);
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('REFINEMENT_PLAN_NOT_FOUND');
      if (err instanceof SyntaxError) throw fail('REFINEMENT_PLAN_CORRUPT');
      throw err;
    }
    check(isPlainObject(plan) && plan.schemaVersion === 1 && plan.projectId === projectId
      && `rp-${hashRequestPayload(plan)}` === planId, 'REFINEMENT_PLAN_CORRUPT');
    return { ...plan, planId };
  }

  async function getPlanBaseline(projectId, baseArtifactId, plan = null) {
    if (plan) check(plan.projectId === projectId && plan.baseArtifactId === baseArtifactId, 'REFINEMENT_PLAN_STALE');
    const baseline = await proofArtifacts.get({ projectId, artifactId: baseArtifactId, refreshValidity: true }, { requireProvenance: true });
    const { artifact } = baseline;
    check(artifact.artifactKind === 'independent_result', 'REFINEMENT_PLAN_REQUIRES_INDEPENDENT_RESULT');
    check(artifact.isFamilyCurrent && artifact.artifactId === baseArtifactId && artifact.projectId === projectId
      && (!plan || (artifact.contentHash === plan.contentHash && artifact.artifactFamilyId === plan.artifactFamilyId)), 'REFINEMENT_PLAN_STALE');
    check(artifact.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID');
    return baseline;
  }

  async function savePlan(input, beforeSave) {
    assertOpen();
    const projectId = contextId(input.projectId);
    const { baseArtifactId, workspaceGeneration, contentHash } = input;
    check(typeof baseArtifactId === 'string' && ARTIFACT_ID_RE.test(baseArtifactId), 'REFINEMENT_INVALID_INPUT');
    check(workspaceGeneration === null || (Number.isSafeInteger(workspaceGeneration) && workspaceGeneration > 0), 'REFINEMENT_INVALID_INPUT');
    const name = cleanText(input.name, 160, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
    const objective = cleanText(input.objective, 4096, 'REFINEMENT_INVALID_INPUT', { required: true });
    const workerTask = cleanText(input.workerTask ?? objective, 64 * 1024, 'REFINEMENT_INVALID_INPUT', { required: true });
    const task = normalizeTask({ type: input.type, objective, scope: input.constraints, budget: input.taskBudget });
    return runWithFactLock(projectId, async () => {
      await assertProjectNotSuperseded(projectId);
      const { artifact } = await getPlanBaseline(projectId, baseArtifactId);
      check(contentHash == null || contentHash === artifact.contentHash, 'REFINEMENT_PLAN_STALE');
      validateTaskScope(task.scope, artifact, { baseRootFactIds: artifact.rootFactIds, baseClosureFactIds: artifact.proofManifest.closureFactIds });
      const plan = {
        schemaVersion: 1, projectId, workspaceGeneration, baseArtifactId,
        artifactFamilyId: artifact.artifactFamilyId, contentHash: artifact.contentHash,
        name, objective, type: task.type, workerTask, constraints: task.scope, taskBudget: task.budget,
      };
      const planId = `rp-${hashRequestPayload(plan)}`;
      try { return await getPlan({ projectId, planId }); }
      catch (err) { if (err?.code !== 'REFINEMENT_PLAN_NOT_FOUND') throw err; }
      assertOpen();
      beforeSave?.();
      await atomicWriteJson(path.join(projectDir(projectId), 'plans', `${planId}.json`), rootDir, plan);
      return { ...plan, planId };
    });
  }

  /** Assert project Goal is NOT actively running ('active') and baseline Artifact is currently valid. */
  async function assertRefinementEntryGate(projectId, baseArtifactId, plan = null) {
    const projectInfo = await assertProjectNotSuperseded(projectId);
    const { artifact, permissions } = plan ? await getPlanBaseline(projectId, baseArtifactId, plan) : await proofArtifacts.get({
      projectId,
      artifactId: baseArtifactId,
      refreshValidity: true,
    });
    const projectState = projectInfo?.state || permissions?.projectState || 'unknown';
    check(projectState !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE',
      'Cannot start or create refinement while the original Goal is actively running ("active"). Pause, stop, or complete the original Goal first to prevent concurrent research conflicts.');
    check(artifact.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID',
      artifact.currentValidity?.reason || 'Baseline Proof Artifact is currently invalid (contains revoked/missing dependencies) and cannot be refined.',
      { currentValidity: artifact.currentValidity });
    return { artifact, permissions, projectState };
  }

  /** Create a new isolated Refinement Branch anchored on an immutable valid Proof Artifact. */
  async function createBranch(input = {}, { initialTask = null, beforeCreate = null, plan = null, bindTaskInDigest = true } = {}) {
    assertOpen();
    check(isPlainObject(input), 'REFINEMENT_INVALID_INPUT', 'Input must be a plain object');
    const projectId = contextId(input.projectId);
    await assertProjectNotSuperseded(projectId);
    const baseArtifactId = input.baseArtifactId;
    check(typeof baseArtifactId === 'string' && ARTIFACT_ID_RE.test(baseArtifactId),
      'REFINEMENT_INVALID_INPUT', 'Valid baseArtifactId is required');
    const name = cleanText(input.name, 160, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
    const objective = cleanText(input.objective, 4096, 'REFINEMENT_INVALID_INPUT', { required: true });
    const createdBy = cleanText(input.createdBy, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';
    const orchestratorRole = input.orchestratorRole === 'main'
      ? 'main'
      : input.orchestratorRole === 'refiner'
        ? 'refiner'
        : (createdBy === 'main' ? 'main' : 'refiner');
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    // Serialize the final plan check and the first branch write with revocation, version changes and succession.
    const createLocked = (fn) => withProjectLock(projectId, plan ? () => runWithFactLock(projectId, fn) : fn);

    return idempotency.execute({
      scope: `refinement:branch:${projectId}`,
      key: idempotencyKey,
      // Ordinary start_refinement pins the task in its outer request; preserve its existing branch digest.
      payload: { projectId, baseArtifactId, name, objective, ...(initialTask && bindTaskInDigest ? { initialTask, createdBy } : {}) },
      reconcile: async () => withProjectLock(projectId, async () => {
        const idx = await readIndex(projectId);
        // Scan BOTH index.json AND actual branches/*.json directory on disk so a SIGKILL
        // between saveBranch() and saveIndex() still adopts the created branch & heals index.json!
        const candidateIds = new Set(Object.keys(idx.branches));
        const branchesDir = path.join(projectDir(projectId), 'branches');
        try {
          const entries = await fs.readdir(branchesDir);
          for (const entry of entries) {
            if (entry.endsWith('.json')) candidateIds.add(entry.slice(0, -5));
          }
        } catch (err) { if (err?.code !== 'ENOENT') throw err; }
        for (const bid of candidateIds) {
          if (!BRANCH_ID_RE.test(bid)) continue;
          let b = null;
          try {
            b = await readBranch(projectId, bid);
          } catch (err) {
            if (err?.code !== 'REFINEMENT_BRANCH_NOT_FOUND') throw err;
            continue;
          }
          if (b.idempotencyKey === idempotencyKey) {
            // R2: Healing write is strictly OUTSIDE read try/catch!
            // If saveIndex() fails (e.g. EIO), abort and propagate instead of falling through to duplicate creation.
            if (!idx.branches[b.branchId]) {
              idx.branches[b.branchId] = summarizeBranch(b);
              await saveIndex(projectId, idx);
            }
            return {
              branch: structuredClone(b),
              projectState: 'reconciled',
              allowedFactIds: computeBranchAllowedFactIds(b),
            };
          }
        }
        return null;
      }),
      run: async () => createLocked(async () => {
        assertOpen();
        const { artifact, projectState } = await assertRefinementEntryGate(projectId, baseArtifactId, plan);
        const idx = await readIndex(projectId);
        const branchId = makeBranchId();
        const now = new Date().toISOString();

        const branch = {
          schemaVersion: REFINEMENT_SCHEMA_VERSION,
          branchId,
          projectId,
          baseArtifactId,
          artifactFamilyId: artifact.artifactFamilyId,
          artifactKind: artifact.artifactKind,
          orchestratorRole,
          leadSession: null,
          name,
          objective,
          baseClosureFactIds: [...artifact.proofManifest.closureFactIds],
          baseRootFactIds: [...artifact.rootFactIds],
          importedFactIds: [],
          importedFactRecords: [],
          importedClosures: [],
          newFactIds: [],
          newFactRecords: [],
          proposedReplacements: [],
          localMemory: [],
          taskIds: [],
          status: 'open',
          ...(idempotencyKey ? { idempotencyKey } : {}),
          createdAt: now,
          updatedAt: now,
          createdBy,
        };

        // A keyed branch receipt cannot be rolled back independently of its task.
        // Validate the proposed task before committing either the authorization or the branch.
        if (initialTask) validateTaskScope(normalizeTask(initialTask).scope, artifact, branch);
        if (beforeCreate) await beforeCreate();
        await saveBranch(projectId, branch);
        idx.branches[branchId] = summarizeBranch(branch);
        await saveIndex(projectId, idx);

        return {
          branch: structuredClone(branch),
          projectState,
          allowedFactIds: computeBranchAllowedFactIds(branch),
        };
      }),
    });
  }

  function visibleActiveTask(idx, branchId) {
    return !branchId || idx.tasks[idx.activeTaskId]?.branchId === branchId ? idx.activeTaskId : null;
  }

  async function listBranches({ projectId: rawProjectId, branchId = null, baseArtifactId = null, status = null, query = null, fields = null, limit = null, cursor = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    let items = Object.values(idx.branches);
    if (branchId) items = items.filter(b => b.branchId === branchId);
    if (baseArtifactId) items = items.filter((b) => b.baseArtifactId === baseArtifactId);
    if (status) items = items.filter((b) => b.status === status);
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const page = queryListItems(items, {
      query,
      fields,
      limit,
      cursor,
      scope: JSON.stringify(['refinement:branches', projectId, branchId || '', baseArtifactId || '', status || '']),
    });
    return {
      projectId,
      activeTaskId: visibleActiveTask(idx, branchId),
      branches: structuredClone(page.items),
      total: page.total,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
    };
  }

  async function getBranch({ projectId: rawProjectId, branchId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const branch = await readBranch(projectId, branchId);
    return {
      branch: structuredClone(branch),
      allowedFactIds: computeBranchAllowedFactIds(branch),
    };
  }

  /** Bind a Home-visible Refiner lead session descriptor to an open refinement branch. */
  async function bindLeadSession({ projectId: rawProjectId, branchId, leadSession } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(isPlainObject(leadSession) && typeof leadSession.sessionId === 'string' && leadSession.sessionId.length > 0
      && typeof leadSession.sessionPath === 'string' && leadSession.sessionPath.length > 0,
      'REFINEMENT_INVALID_INPUT', 'Valid leadSession with sessionId and sessionPath is required');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const branch = await readBranch(projectId, branchId);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
      branch.leadSession = structuredClone(leadSession);
      await saveBranch(projectId, branch);
      idx.branches[branchId] = summarizeBranch(branch);
      await saveIndex(projectId, idx);
      return { branch: structuredClone(branch) };
    });
  }

  /** Append a note to branch-local isolated memory (never writes to original Goal Global Memory). */
  async function appendBranchMemory({ projectId: rawProjectId, branchId, taskId = null, kind = 'note', author = 'main', claim, evidence = '', detail = '' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    const cleanClaim = cleanText(claim, 8192, 'REFINEMENT_INVALID_INPUT', { required: true });
    const cleanEvidence = cleanText(evidence || detail, 32768, 'REFINEMENT_INVALID_INPUT') || '';
    const cleanKind = cleanText(kind, 64, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'note';
    const cleanAuthor = cleanText(author, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'main';
    return withProjectLock(projectId, async () => {
      assertOpen();
      const branch = await readBranch(projectId, branchId);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
      if (taskId) check(branch.taskIds.includes(taskId), 'REFINEMENT_BRANCH_SCOPE_DENIED');
      const entry = {
        id: makeMemoryId(),
        ...(taskId && { taskId }),
        authority: REFINEMENT_MEMORY_AUTHORITY,
        kind: cleanKind,
        author: cleanAuthor,
        claim: cleanClaim,
        evidence: cleanEvidence,
        createdAt: new Date().toISOString(),
      };
      branch.localMemory.push(entry);
      await saveBranch(projectId, branch);
      return { branchId, entry };
    });
  }

  /** Create a Refinement Task on a Branch with full pre-start scope conflict detection. */
  async function createTask(input = {}) {
    assertOpen();
    check(isPlainObject(input), 'REFINEMENT_INVALID_INPUT', 'Input must be a plain object');
    const projectId = contextId(input.projectId);
    await assertProjectNotSuperseded(projectId);
    const branchId = input.branchId;
    const { type, objective, createdBy, budget, autoReady, idempotencyKey, scope } = normalizeTask(input);
    return idempotency.execute({
      scope: `refinement:task:${projectId}:${branchId}`,
      key: idempotencyKey,
      payload: { projectId, branchId, type, objective, scope, budget, autoReady },
      reconcile: async () => withProjectLock(projectId, async () => {
        const idx = await readIndex(projectId);
        const branch = await readBranch(projectId, branchId);
        // Scan BOTH index.json AND actual tasks/*.json directory on disk so a SIGKILL
        // between saveTask() and saveBranch()/saveIndex() adopts the task & heals branch/index!
        const candidateIds = new Set(Object.keys(idx.tasks));
        const tasksDir = path.join(projectDir(projectId), 'tasks');
        try {
          const entries = await fs.readdir(tasksDir);
          for (const entry of entries) {
            if (entry.endsWith('.json')) candidateIds.add(entry.slice(0, -5));
          }
        } catch (err) { if (err?.code !== 'ENOENT') throw err; }
        for (const tid of candidateIds) {
          if (!TASK_ID_RE.test(tid)) continue;
          let t = null;
          try {
            t = await readTask(projectId, tid);
          } catch (err) {
            if (err?.code !== 'REFINEMENT_TASK_NOT_FOUND') throw err;
            continue;
          }
          if (t.branchId === branchId && t.idempotencyKey === idempotencyKey) {
            // R2: Healing writes are strictly OUTSIDE read try/catch!
            // If saveBranch()/saveIndex() fails (e.g. EIO), abort and propagate instead of duplicating task.
            let healed = false;
            if (!branch.taskIds.includes(t.taskId)) {
              branch.taskIds.push(t.taskId);
              await saveBranch(projectId, branch);
              healed = true;
            }
            if (!idx.tasks[t.taskId] || healed) {
              idx.branches[branchId] = summarizeBranch(branch);
              idx.tasks[t.taskId] = summarizeTask(t);
              await saveIndex(projectId, idx);
            }
            return {
              task: structuredClone(t),
              effectiveScope: buildEffectiveCoreScope(branch, t),
            };
          }
        }
        return null;
      }),
      run: async () => withProjectLock(projectId, async () => {
        assertOpen();
        const idx = await readIndex(projectId);
        const branch = await readBranch(projectId, branchId);
        check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
        check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
          `Refinement branch ${branchId} is frozen due to reported original-proof error (${branch.errorFreeze?.status}); resolve review before creating new tasks.`,
          { errorFreeze: branch.errorFreeze });
        const { artifact } = await assertRefinementEntryGate(projectId, branch.baseArtifactId);

        validateTaskScope(scope, artifact, branch);

        const taskId = makeTaskId();
        const now = new Date().toISOString();
        const initialStatus = autoReady ? 'ready' : 'draft';
        const task = {
          schemaVersion: REFINEMENT_SCHEMA_VERSION,
          taskId,
          branchId,
          projectId,
          baseArtifactId: branch.baseArtifactId,
          type,
          objective,
          scope,
          budget,
          status: initialStatus,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          statusHistory: [
            { from: null, to: 'draft', reason: 'Task created', actor: createdBy, at: now },
            ...(autoReady ? [{ from: 'draft', to: 'ready', reason: 'Scope validated', actor: createdBy, at: now }] : []),
          ],
          metrics: {
            factsRead: 0,
            newFactsAdded: 0,
            verificationsRun: 0,
            importedFactsCount: branch.importedFactIds.length,
            startedAt: null,
            finishedAt: null,
            elapsedMs: 0,
          },
          result: null,
          handoff: null,
          activeWorkerRuns: [],
          activeWorkerRun: null,
          createdAt: now,
          updatedAt: now,
          createdBy,
        };

        await saveTask(projectId, task);
        branch.taskIds.push(taskId);
        await saveBranch(projectId, branch);
        idx.branches[branchId] = summarizeBranch(branch);
        idx.tasks[taskId] = summarizeTask(task);
        await saveIndex(projectId, idx);

        return {
          task: structuredClone(task),
          effectiveScope: buildEffectiveCoreScope(branch, task),
        };
      }),
    });
  }

  async function listTasks({ projectId: rawProjectId, branchId = null, status = null, query = null, fields = null, limit = null, cursor = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    let items = Object.values(idx.tasks);
    if (branchId) items = items.filter((t) => t.branchId === branchId);
    if (status) items = items.filter((t) => t.status === status);
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const page = queryListItems(items, {
      query,
      fields,
      limit,
      cursor,
      scope: JSON.stringify(['refinement:tasks', projectId, branchId || '', status || '']),
    });
    return {
      projectId,
      activeTaskId: visibleActiveTask(idx, branchId),
      tasks: structuredClone(page.items),
      total: page.total,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
    };
  }

  async function getTask({ projectId: rawProjectId, taskId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const task = await readTask(projectId, taskId);
    const branch = await readBranch(projectId, task.branchId);
    return {
      task: structuredClone(task),
      branch: summarizeBranch(branch),
      effectiveScope: buildEffectiveCoreScope(branch, task),
    };
  }

  /** Attach a launched Worker run to a running Refinement Task (for stop/status tracking). */
  async function attachWorkerRun({ projectId: rawProjectId, taskId, workerId, runId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(typeof workerId === 'string' && workerId.trim().length > 0, 'REFINEMENT_INVALID_INPUT', 'workerId required');
    check(typeof runId === 'string' && runId.trim().length > 0, 'REFINEMENT_INVALID_INPUT', 'runId required');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const task = await readTask(projectId, taskId);
      const ref = { workerId: workerId.trim(), runId: runId.trim() };
      const existing = task.activeWorkerRuns.find((run) => run.runId === ref.runId);
      check(!existing || existing.workerId === ref.workerId, 'REFINEMENT_WORKER_MISMATCH');
      if (existing || task.lastWorkerExit?.runId === ref.runId) return { task: structuredClone(task) };
      setRefinementWorkerRuns(task, [...task.activeWorkerRuns, { ...ref, startedAt: new Date().toISOString() }]);
      task.metrics.workerRuns = (task.metrics.workerRuns || 0) + 1;
      await saveTask(projectId, task);
      return { task: structuredClone(task) };
    });
  }

  /** Record a Worker handoff on a Refinement Task without touching the original Goal. */
  async function recordTaskHandoff({ projectId: rawProjectId, taskId, handoff, settled = false } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(isPlainObject(handoff), 'REFINEMENT_INVALID_INPUT', 'handoff must be an object');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const task = await readTask(projectId, taskId);
      const summary = typeof handoff.summary === 'string' ? handoff.summary : '';
      const status = typeof handoff.status === 'string' ? handoff.status.trim() : 'completed';
      const factIds = Array.isArray(handoff.factIds) ? handoff.factIds.filter((f) => typeof f === 'string' && FACT_ID_RE.test(f)) : [];
      task.lastWorkerHandoff = {
        status,
        factIds,
        summary,
        runId: typeof handoff.runId === 'string' ? handoff.runId : null,
        workerId: typeof handoff.workerId === 'string' ? handoff.workerId : null,
        at: new Date().toISOString(),
      };
      if (summary) task.handoff = summary;
      if (settled) releaseWorkerRun(task, handoff.runId, handoff.workerId);
      await saveTask(projectId, task);
      return { task: structuredClone(task) };
    });
  }

  /** Record a Worker run exit on a Refinement Task without touching the original Goal. */
  async function recordWorkerExit({ projectId: rawProjectId, taskId, state, runId = null, workerId = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    return withProjectLock(projectId, async () => {
      assertOpen();
      const task = await readTask(projectId, taskId);
      task.lastWorkerExit = {
        state: typeof state === 'string' ? state : 'unknown',
        runId: typeof runId === 'string' ? runId : null,
        workerId: typeof workerId === 'string' ? workerId : null,
        at: new Date().toISOString(),
      };
      releaseWorkerRun(task, runId, workerId);
      await saveTask(projectId, task);
      return { task: structuredClone(task) };
    });
  }

  /** Phase 4C: List persisted Discovery Review snapshots (loose-coupled interface for future Math Career System). */
  async function listDiscoveryReviews({ projectId: rawProjectId, pendingOnly = false } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    const summaries = Object.values(idx.discoveryReviews || {});
    const reviews = [];
    for (const s of summaries) {
      if (pendingOnly && s.exported) continue;
      try {
        reviews.push(await readDiscoveryReview(projectId, s.reviewId));
      } catch { /* ignore unreadable review */ }
    }
    reviews.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { projectId, count: reviews.length, reviews };
  }

  async function getDiscoveryReview({ projectId: rawProjectId, reviewId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const review = await readDiscoveryReview(projectId, reviewId);
    return { projectId, review: structuredClone(review) };
  }

  async function markDiscoveryReviewExported({ projectId: rawProjectId, reviewId, externalSystem, externalRef = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    const cleanSys = cleanText(externalSystem, 128, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
    const cleanRef = cleanText(externalRef, 256, 'REFINEMENT_INVALID_INPUT', { singleLine: true });
    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const review = await readDiscoveryReview(projectId, reviewId);
      const nowIso = new Date().toISOString();
      review.exportStatus = {
        exported: true,
        externalSystem: cleanSys,
        externalRef: cleanRef,
        exportedAt: nowIso,
      };
      review.updatedAt = nowIso;
      await saveDiscoveryReview(projectId, review);
      if (!isPlainObject(idx.discoveryReviews)) idx.discoveryReviews = {};
      idx.discoveryReviews[review.reviewId] = summarizeDiscoveryReview(review);
      await saveIndex(projectId, idx);
      return { projectId, review: structuredClone(review) };
    });
  }

  /** Return complete refinement overview for Dashboard Refinement Graph & Review UI. */
  async function getProjectRefinementOverview({ projectId: rawProjectId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    const projectInfo = typeof resolveProjectState === 'function'
      ? await resolveProjectState(projectId)
      : null;
    const branches = [];
    for (const bid of Object.keys(idx.branches)) {
      try {
        const b = await readBranch(projectId, bid);
        branches.push({
          ...summarizeBranch(b),
          baseClosureFactIds: [...(b.baseClosureFactIds || [])],
          importedFactIds: [...(b.importedFactIds || [])],
          newFactIds: [...(b.newFactIds || [])],
          errorFreeze: b.errorFreeze ? structuredClone(b.errorFreeze) : null,
          mergedArtifactId: b.mergedArtifactId || null,
        });
      } catch { /* ignore unreadable branch */ }
    }
    branches.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));

    const tasks = [];
    for (const tid of Object.keys(idx.tasks)) {
      try {
        const t = await readTask(projectId, tid);
        tasks.push(structuredClone(t));
      } catch { /* ignore unreadable task */ }
    }
    tasks.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));

    const discoveryReviews = Object.values(idx.discoveryReviews || {})
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    return {
      projectId,
      projectState: projectInfo?.state || 'unmanaged',
      isSuperseded: projectInfo?.isSuperseded === true,
      canRefine: projectInfo?.state !== 'active' && projectInfo?.isSuperseded !== true,
      activeTaskId: idx.activeTaskId,
      branches,
      tasks,
      discoveryReviews,
    };
  }

  /** Roll back a freshly created empty branch (0 tasks, 0 new facts) when a compound workflow (e.g. proposal authorization) fails mid-flight. */
  async function rollbackEmptyBranch({ projectId: rawProjectId, branchId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(typeof branchId === 'string' && BRANCH_ID_RE.test(branchId),
      'REFINEMENT_INVALID_INPUT', 'Invalid branchId');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      if (!Object.hasOwn(idx.branches, branchId)) return { rolledBack: false, branchId };
      const branch = await readBranch(projectId, branchId);
      check(
        branch.status === 'open'
        && (!branch.taskIds || branch.taskIds.length === 0)
        && (!branch.newFactIds || branch.newFactIds.length === 0),
        'REFINEMENT_BRANCH_NOT_EMPTY',
        `Branch ${branchId} already has tasks or verified facts and cannot be rolled back`,
      );
      await fs.unlink(branchPath(projectId, branchId)).catch((err) => {
        if (err?.code !== 'ENOENT') throw err;
      });
      delete idx.branches[branchId];
      await saveIndex(projectId, idx);
      return { rolledBack: true, branchId };
    });
  }

  return Object.freeze({
    readIndex,
    saveIndex,
    readBranch,
    saveBranch,
    readTask,
    saveTask,
    persistDiscoveryReview,
    findDiscoveryReviewForPublishedDecision,
    assertProjectNotSuperseded,
    assertRefinementEntryGate,
    getPlan,
    getPlanBaseline,
    savePlan,
    createBranch,
    listBranches,
    getBranch,
    bindLeadSession,
    appendBranchMemory,
    createTask,
    listTasks,
    getTask,
    attachWorkerRun,
    recordTaskHandoff,
    recordWorkerExit,
    listDiscoveryReviews,
    getDiscoveryReview,
    markDiscoveryReviewExported,
    getProjectRefinementOverview,
    rollbackEmptyBranch,
  });
}
