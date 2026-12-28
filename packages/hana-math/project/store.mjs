import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { contextId } from '../context-service.mjs';
import { submissionProjection } from '../submission-diagnostics.mjs';
import { workerDisplayTitle } from '../worker-selection.mjs';
import { isResearcherId } from '../project-workers.mjs';
import { isObjectiveProject, normalizeProjectLineage } from '../data-compat.mjs';
import { workspaceFollowBinding } from '../workspace-follow-consent.mjs';
import { extractSnippet } from '../session-naming.mjs';
import {
  APP, BASE, DASHBOARD_MAIN_IDENTITY, PAPER_ID,
  object, copy, check, json, code, targetRecordValid, workersOf,
  isProjectSuperseded, workerRecordValid, validResearchMode,
  mathematicalUnsettled, coreUnsettled, hasRecord,
} from './primitives.mjs';


export function createProjectStore({ store, dataDir, lineages, peekGoalState = () => null }) {
  const projects = new Map();
  const damaged = new Set();
  const freshProjects = new WeakSet();

  const location = (p, name = 'project.json') => `${BASE}/${p.meta.projectId}/${name}`;

  const wrap = meta => ({
    meta,
    writes: Promise.resolve(),
    coreWrites: Promise.resolve(),
    records: new Map(),
    mathematicalFences: new Set(),
    core: null,
    coreQueue: [],
    coreWaiting: new Set(),
    coreDraining: false,
    coreActiveJob: null,
    controlCoreGate: null,
    control: false,
    controlWorkers: new Set(),
    controlTail: Promise.resolve(),
    coreBusy: false,
    persistenceFailed: false,
    coreBlocked: false,
    jobs: new Set(),
    readJobs: new Set(),
    scheduleCleanups: new Map(),
    nonce: null,
    setup: null,
    setupPermit: false,
    targets: new Map(),
    targetWrites: Promise.resolve(),
    targetControl: Promise.resolve(),
  });

  function save(p, update, updateGuard, updateRecheck) {
    const staged = typeof update === 'function';
    const patch = update !== undefined && !staged;
    const dirty = !staged && !patch;
    const guarded = updateGuard !== undefined || updateRecheck !== undefined;
    if (patch) check(object(update), 'PROJECT_INVALID_INPUT');
    if (guarded) check(typeof updateGuard === 'function' && typeof updateRecheck === 'function', 'PROJECT_INVALID_INPUT');
    let admissionRefused = false;
    let writeAttempted = false;
    const guard = () => {
      try { updateGuard(); } catch (error) { admissionRefused = true; throw error; }
    };
    const recheck = async () => {
      try { await updateRecheck(); } catch (error) { admissionRefused = true; throw error; }
    };
    const writing = p.writes.catch(() => {}).then(async () => {
      if (guarded) guard();
      const nextRevision = p.meta.revision + 1;
      let payload;
      if (staged) {
        payload = copy(p.meta);
        payload.revision = nextRevision;
        update(payload);
      } else {
        payload = patch ? { ...p.meta, revision: nextRevision, ...update } : { ...p.meta, revision: nextRevision };
      }
      const state = json(payload);
      check(Buffer.byteLength(state) <= 2 * 1024 * 1024, 'PROJECT_RECORD_TOO_LARGE');
      writeAttempted = true;
      if (guarded) await store.writeGuarded(location(p), state, { guard, recheck });
      else await store.write(location(p), state, true);
      p.meta.revision = nextRevision;
      if (staged) update(p.meta);
      else if (patch) Object.assign(p.meta, update);
      p.persistenceFailed = false;
    });
    p.writes = writing.catch(error => {
      if ((writeAttempted || dirty) && !admissionRefused) {
        p.persistenceFailed = true;
        throw error;
      }
    });
    p.writes.catch(() => {});
    return writing;
  }

  // Controlled mutation entry for Main sessionPath migration during non-readOnly authorization.
  function migrateMainSessionPath(p, binding, nextPath, priorFollow) {
    binding.sessionPath = nextPath;
    if ((priorFollow === 'enabled' || priorFollow === 'disabled') && p.meta.workspaceFollow) {
      p.meta.workspaceFollow = Object.freeze({
        ...p.meta.workspaceFollow,
        binding: workspaceFollowBinding(p.meta, p.meta.workspaceFollow.enabled ? DASHBOARD_MAIN_IDENTITY : []),
      });
    }
    return save(p);
  }

  // Guarded full-record commit used by setup recovery so project.json writes stay owned by store.
  async function commitRecoveredSetup(p, recovered, guard) {
    p.writes = p.writes.catch(() => {}).then(() => store.writeGuarded(location(p), json(recovered), { guard }));
    try { await p.writes; } catch (error) { p.persistenceFailed = true; throw error; }
    Object.assign(p.meta, recovered);
  }

  function track(p, job, { readOnly = false } = {}) {
    const bucket = readOnly ? (p.readJobs ??= new Set()) : p.jobs;
    bucket.add(job);
    job.finally(() => bucket.delete(job)).catch(() => {});
    return job;
  }
  function targetExclusive(p, action) {
    const job = p.targetControl.catch(() => {}).then(action);
    p.targetControl = job;
    job.catch(() => {});
    return job;
  }

  function get(id) {
    contextId(id);
    check(!damaged.has(id), 'PROJECT_RECORD_INVALID');
    const p = projects.get(id);
    check(p, 'PROJECT_NOT_FOUND');
    return p;
  }

  function coreGate(p) {
    const snap = p.core?.snapshot();
    check(!p.detailsDeferred && !p.coreBlocked && !hasRecord(p.records, mathematicalUnsettled)
      && !(snap?.ownershipBlocked ?? snap?.pending), 'PROJECT_CORE_UNSETTLED');
  }

  function view(p) {
    const project = w => {
      const worker = { ...w };
      if (object(worker.status)) worker.status = { ...worker.status, submissionDiagnostics: submissionProjection(worker.status.submissionDiagnostics, worker.status.executionPolicy) };
      return worker;
    };
    const workers = workersOf(p.meta).map(project);
    const goalState = peekGoalState(p.meta.projectId)?.state ?? null;
    const lineage = normalizeProjectLineage(p.meta, { projectId: p.meta.projectId, goalState });
    return copy({
      projectId: p.meta.projectId,
      taskId: p.meta.taskId,
      state: p.meta.state,
      error: p.meta.error,
      ...lineage,
      researchMode: p.meta.researchMode ?? 'default',
      main: p.meta.main,
      startup: p.meta.startup,
      workers,
      persistenceFailed: p.persistenceFailed,
      ...(p.meta.setupRecovery ? {
        setupRecovery: {
          state: p.meta.setupRecovery.state,
          error: p.meta.setupRecovery.error,
          originalError: p.meta.setupRecovery.original?.error,
          originalFailurePhase: p.meta.setupRecovery.original?.main?.failurePhase,
          originalTaskStatus: p.meta.setupRecovery.original?.taskStatus,
        },
      } : {}),
      scheduleCleanup: p.meta.scheduleCleanup ? {
        state: ['pending', 'confirmed', 'failed'].includes(p.meta.scheduleCleanup.state) ? p.meta.scheduleCleanup.state : 'unknown',
        error: p.meta.scheduleCleanup.error ? code({ code: p.meta.scheduleCleanup.error }) : null,
        removed: p.meta.scheduleCleanup.removed === true,
      } : null,
      targets: [...p.targets.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, target]) => target),
      coreUnsettled: !!p.detailsDeferred || p.coreBlocked || hasRecord(p.records, coreUnsettled) || !!p.core?.snapshot().pending,
      coreOperations: [...p.records.values()].map(r => ({
        operationId: r.operationId,
        revision: r.revision,
        operation: r.operation,
        pending: r.pending,
        outcome: r.outcome?.state,
        indeterminate: mathematicalUnsettled(r) || r.outcome?.failure?.runtime?.indeterminate === true,
        mathematicalUnsettled: mathematicalUnsettled(r),
      })),
      theoremEstablished: false,
      ...(Array.isArray(p.meta.referenceProjects) && p.meta.referenceProjects.length ? { referenceProjects: p.meta.referenceProjects } : {}),
    });
  }

  async function resolveProofProjectState(projectId) {
    let meta = projects.get(projectId)?.meta;
    if (!meta) {
      // Evidence can be published by a different App instance. Only read a current source.
      try { meta = await store.readJson(`${BASE}/${projectId}/project.json`); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (meta?.projectId !== projectId || !isObjectiveProject(meta)) return { exists: false };
    }
    const liveGoal = peekGoalState(projectId);
    let goalState = liveGoal?.state ?? null;
    let goalId = liveGoal?.goalId ?? null;
    let completionFactIds = Array.isArray(liveGoal?.completion?.factIds) ? [...liveGoal.completion.factIds] : [];
    let completionCoverage = liveGoal?.completion?.coverageEvidence;
    let completionAt = Number.isSafeInteger(liveGoal?.completion?.at) ? liveGoal.completion.at : null;
    if (!goalState || goalState === 'unmanaged' || liveGoal?.historicalDeferred === true || (goalState === 'completed' && completionFactIds.length === 0)) {
      let g = null;
      try { g = await store.readJson(`research/main-controls/${projectId}.json`); }
      catch (error) { if (error?.code !== 'ENOENT') throw error; }
      if (object(g)) {
        if (typeof g.state === 'string') {
          goalState = liveGoal?.historicalDeferred === true && ['active', 'stopping'].includes(g.state) ? 'blocked' : g.state;
        }
        if (typeof g.goalId === 'string') goalId = g.goalId;
        if (object(g.completion) && Array.isArray(g.completion.factIds)) {
          completionFactIds = [...g.completion.factIds];
          completionCoverage = g.completion.coverageEvidence;
          if (Number.isSafeInteger(g.completion.at)) completionAt = g.completion.at;
        } else if (Array.isArray(g.completionFactIds)) {
          completionFactIds = [...g.completionFactIds];
        }
      }
    }
    let problemText = null;
    try { problemText = (await store.read(`context/projects/${projectId}/shared/PROBLEM.md`)).toString('utf8'); }
    catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      try { problemText = (await store.read(`context/projects/${projectId}/main/PROBLEM.md`)).toString('utf8'); }
      catch (mainErr) { if (mainErr?.code !== 'ENOENT') throw mainErr; problemText = null; }
    }
    return {
      exists: true,
      state: goalState || 'unmanaged',
      goalId,
      completionFactIds,
      completionAt, completionCoverage,
      title: typeof meta?.title === 'string' ? meta.title : null,
      lifecycle: typeof meta?.lifecycle === 'string' ? meta.lifecycle : null,
      isSuperseded: isProjectSuperseded(meta),
      problemText,
    };
  }

  // Load a project's Core journal and paper targets only when an authorized
  // caller actually requests this project. Empty maps before this read are
  // not evidence of a clean Core or an empty archive.
  async function loadProjectDetails(p) {
    const meta = p.meta, projectId = meta.projectId;
    const DETAIL_CONCURRENCY = 32;
    try {
      let files; try { files = await store.list(location(p, 'core')); } catch (error) { if (error.code === 'ENOENT') files = []; else throw error; }
      const ids = [];
      for (const file of files) {
        if (!file.endsWith('.json') || file.startsWith('._')) continue;
        ids.push(contextId(file.slice(0, -5)));
      }
      let next = 0, failed = null;
      await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, ids.length) }, async () => {
        while (!failed) {
          const i = next++;
          if (i >= ids.length) return;
          const id = ids[i];
          try {
            const record = await store.readJson(location(p, `core/${id}.json`));
            check(record?.operationId === id && record.projectId === projectId && record.author === meta.main?.agentId && record.role === 'main'
              && Number.isSafeInteger(record.revision), 'PROJECT_CORE_RECORD_INVALID');
            p.records.set(id, record);
          } catch (error) { failed ||= error; return; }
        }
      }));
      if (failed) throw failed;
    } catch { p.coreBlocked = true; p.coreLoadCorrupt = true; }
    try {
      let files; try { files = await store.list(location(p, 'targets')); } catch (error) { if (error.code === 'ENOENT') files = []; else throw error; }
      const targetFiles = files.filter(file => !file.endsWith('.tmp')); // Leftover atomic-write temporary, never a record.
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, targetFiles.length) }, async () => {
        while (true) {
          const i = next++;
          if (i >= targetFiles.length) return;
          const file = targetFiles[i];
          const paperId = file.endsWith('.json') && PAPER_ID.test(file.slice(0, -5)) ? file.slice(0, -5) : null;
          let record = null;
          if (paperId) { try { record = await store.readJson(location(p, `targets/${paperId}.json`)); } catch { record = null; } }
          p.targets.set(paperId ?? file, paperId && targetRecordValid(record, projectId, paperId)
            ? { ...record, valid: true } : { paperId, valid: false, error: 'PROJECT_TARGET_RECORD_INVALID' });
        }
      }));
    } catch { p.targets.set('', { paperId: null, valid: false, error: 'PROJECT_TARGET_RECORD_INVALID' }); }
  }

  async function ensureProjectDetails(p) {
    if (!p.detailsDeferred) return;
    if (!p.detailsLoad) p.detailsLoad = loadProjectDetails(p).then(() => { p.detailsDeferred = false; });
    await p.detailsLoad;
  }

  async function loadAll() {
    await store.mkdir(BASE);
    for (const projectId of await store.list(BASE)) {
      try {
        contextId(projectId); const meta = await store.readJson(`${BASE}/${projectId}/project.json`);
        if (!isObjectiveProject(meta)) continue;
        check(meta.projectId === projectId && Number.isSafeInteger(meta.revision), 'PROJECT_RECORD_INVALID');
        check(Array.isArray(meta.researchers)
          && meta.researchers.every(w => isResearcherId(w?.workerId) && workerRecordValid(w, w.workerId))
          && new Set(meta.researchers.map(w => w.workerId)).size === meta.researchers.length, 'PROJECT_RECORD_INVALID');
        check(!Object.hasOwn(meta, 'researchMode') || validResearchMode(meta.researchMode), 'PROJECT_RECORD_INVALID');
        for (const { assignment } of workersOf(meta)) {
          // Optional display metadata must neither invalidate a project nor restore an unconfirmed title.
          if (Object.hasOwn(assignment, 'displayTitle')) {
            const displayTitle = assignment.state === 'assigned' ? workerDisplayTitle(assignment.displayTitle) : undefined;
            if (displayTitle === undefined) delete assignment.displayTitle;
            else assignment.displayTitle = displayTitle;
          }
          if (Object.hasOwn(assignment, 'taskPreview')) {
            const preview = assignment.state === 'assigned' && typeof assignment.taskPreview === 'string'
              ? extractSnippet(assignment.taskPreview, 36) : '';
            if (!preview) delete assignment.taskPreview;
            else assignment.taskPreview = preview;
          }
        }
        // Single load boundary validation for project classification & lineage (read-only; never mutates meta on disk).
        normalizeProjectLineage(meta, { projectId });
        if (meta.state === 'ready') check(meta.main?.state === 'ready' && meta.main.identityConfirmed === true
          && meta.main.namespace === 'home' && meta.main.visibility === 'public' && meta.main.ownerPluginId === APP
          && meta.main.cwd === store.absolute(`context/projects/${projectId}/main`) && meta.main.kind === `math-project:${projectId}:main`
          && typeof meta.main.sessionId === 'string' && typeof meta.main.agentId === 'string', 'PROJECT_RECORD_INVALID');
        else { meta.error ||= 'PROJECT_SETUP_INTERRUPTED'; }
        const p = wrap(meta);
        p.detailsDeferred = true;
        projects.set(projectId, p);
      } catch { damaged.add(projectId); }
    }
    await lineages.reconcile({
      listLoadedProjects: () => [...projects.values()].map((p) => ({
        projectId: p.meta.projectId,
        ...normalizeProjectLineage(p.meta, { projectId: p.meta.projectId }),
      })),
      materializeProject: async ({
        projectId,
        goalLineageId,
        workspaceGeneration,
        supersedesProjectId,
        supersededByProjectId,
        lifecycle,
        lineageStatus,
      }) => {
        const p = projects.get(projectId);
        if (!p) return false;
        const current = normalizeProjectLineage(p.meta, { projectId });
        const effectiveStatus = lineageStatus || (lifecycle === 'superseded' ? 'superseded' : (lifecycle === 'archived' ? 'rolled_back' : 'active'));
        if (effectiveStatus === 'active') {
          // Distinguish active lineage generation from project running lifecycle (e.g. paused/completed/archived).
          // Only transition lifecycle to 'active' when healing an uncommitted 'staging' or previously 'superseded' record.
          const rawLifecycle = p.meta.lifecycle;
          const lifecycleNeedsHealing = rawLifecycle === 'staging' || rawLifecycle === 'superseded';
          const pointerNeedsUpdate = current.goalLineageId !== goalLineageId
            || current.workspaceGeneration !== workspaceGeneration
            || current.supersedesProjectId !== supersedesProjectId
            || current.supersededByProjectId !== null
            || (p.meta.supersededByProjectId ?? null) !== null;
          if (!lifecycleNeedsHealing && !pointerNeedsUpdate) return false;
          p.meta.projectKind = 'primary';
          p.meta.goalLineageId = goalLineageId;
          p.meta.workspaceGeneration = workspaceGeneration;
          p.meta.supersedesProjectId = supersedesProjectId;
          p.meta.supersededByProjectId = null;
          if (lifecycleNeedsHealing) {
            p.meta.lifecycle = 'active';
          }
          await save(p);
          return true;
        }
        const needsUpdate = current.goalLineageId !== goalLineageId
          || current.workspaceGeneration !== workspaceGeneration
          || current.supersedesProjectId !== supersedesProjectId
          || current.supersededByProjectId !== supersededByProjectId
          || current.lifecycle !== lifecycle
          || p.meta.lifecycle !== lifecycle
          || (p.meta.supersededByProjectId ?? null) !== supersededByProjectId;
        if (!needsUpdate) return false;
        p.meta.projectKind = 'primary';
        p.meta.goalLineageId = goalLineageId;
        p.meta.workspaceGeneration = workspaceGeneration;
        p.meta.supersedesProjectId = supersedesProjectId;
        p.meta.supersededByProjectId = supersededByProjectId;
        p.meta.lifecycle = lifecycle;
        await save(p);
        return true;
      },
      cleanupStagingProject: async ({ projectId }) => {
        const staged = projects.get(projectId);
        if (staged?.meta.lifecycle !== 'staging') return;
        projects.delete(projectId);
        await fsPromises.rm(path.join(dataDir, 'research', 'projects', projectId), { recursive: true, force: true }).catch(() => {});
        await fsPromises.rm(path.join(dataDir, 'context', 'projects', projectId), { recursive: true, force: true }).catch(() => {});
      },
    });
  }

  return Object.freeze({
    projects,
    damaged,
    freshProjects,
    location,
    wrap,
    save,
    migrateMainSessionPath,
    commitRecoveredSetup,
    track,
    targetExclusive,
    get,
    coreGate,
    view,
    resolveProofProjectState,
    ensureProjectDetails,
    loadAll,
  });
}
