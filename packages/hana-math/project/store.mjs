import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { contextId } from '../context-service.mjs';
import { submissionProjection } from '../submission-diagnostics.mjs';
import { normalizeWorkerDispatch, workerDisplayTitle } from '../worker-selection.mjs';
import { PROJECT_WORKER_IDS, isResearcherId, isProjectWorkerCount, isProjectWorkerId, workerRoster } from '../project-workers.mjs';
import { normalizeProjectLineage } from '../data-compat.mjs';
import { workspaceFollowBinding } from '../workspace-follow-consent.mjs';
import { MAX_SUBPROJECT_DEPTH } from '../subproject-helpers.mjs';
import { extractSnippet } from '../session-naming.mjs';
import {
  APP, BASE, WORKER, SUBGOAL_ID, DASHBOARD_MAIN_IDENTITY, PAPER_ID,
  object, copy, check, json, code, targetRecordValid, workersOf,
  isProjectSuperseded, workerRecordValid, validResearchMode, projectWorkerPolicy,
  mathematicalUnsettled, coreUnsettled, hasRecord,
} from './primitives.mjs';

export function createProjectStore({ store, dataDir, deferHistoricalWork = false, lineages, peekGoalState = () => null }) {
  const projects = new Map();
  const damaged = new Set();
  const freshProjects = new WeakSet();

  const location = (p, name = 'project.json') => `${BASE}/${p.meta.projectId}/${name}`;
  const subprojectsOf = parentId => [...projects.values()].filter(c => c.meta.parentProjectId === parentId);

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

  function track(p, job) { p.jobs.add(job); job.finally(() => p.jobs.delete(job)).catch(() => {}); return job; }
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
    check(!p.detailsDeferred && !p.coreBlocked && !hasRecord(p.records, mathematicalUnsettled) && !p.core?.snapshot().pending, 'PROJECT_CORE_UNSETTLED');
  }

  function assignmentProjection(value) {
    const unavailable = history => ({ available: false, history, coverage: history, recordingComplete: false });
    if (value === undefined) return unavailable('unknown');
    const uint = n => Number.isSafeInteger(n) && n >= 0;
    try {
      check(object(value) && value.available === true && ['complete', 'since-instrumentation'].includes(value.coverage)
        && (!Object.hasOwn(value, 'recordingComplete') || typeof value.recordingComplete === 'boolean')
        && uint(value.total) && uint(value.omitted) && Array.isArray(value.assignments)
        && value.assignments.length === Math.min(128, value.total) && value.omitted === value.total - value.assignments.length, 'PROJECT_ASSIGNMENT_HISTORY_INVALID');
      const assignments = value.assignments.map(a => {
        check(object(a) && typeof a.sha256 === 'string' && /^[a-f0-9]{64}$/.test(a.sha256) && uint(a.at)
          && (a.lastRun === null || typeof a.lastRun === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(a.lastRun)), 'PROJECT_ASSIGNMENT_HISTORY_INVALID');
        return {
          sha256: a.sha256,
          at: a.at,
          lastRun: a.lastRun,
          ...(isProjectWorkerId(a.workerId) ? { workerId: a.workerId } : {}),
          ...(Object.hasOwn(a, 'dispatch') ? { dispatch: normalizeWorkerDispatch(a.dispatch) } : {}),
          ...(typeof a.subgoalId === 'string' && SUBGOAL_ID.test(a.subgoalId) ? { subgoalId: a.subgoalId } : {}),
        };
      });
      return { available: true, coverage: value.coverage, total: value.total, omitted: value.omitted, assignments, recordingComplete: value.recordingComplete !== false };
    } catch { return unavailable('invalid'); }
  }

  function view(p) {
    const policy = projectWorkerPolicy(p.meta);
    const assignmentHistory = assignmentProjection(p.meta.assignmentHistory);
    if (p.persistenceFailed) assignmentHistory.recordingComplete = false;
    const project = w => {
      const worker = { ...w };
      if (object(worker.status)) worker.status = { ...worker.status, submissionDiagnostics: submissionProjection(worker.status.submissionDiagnostics, worker.status.executionPolicy) };
      return worker;
    };
    const workers = workersOf(p.meta).map(project), worker = workers[0];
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
      worker,
      workers,
      ...workerRoster(workers),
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
      assignmentHistory,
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
      ...(policy ? { workerPolicy: policy } : {}),
      workerBridge: policy ? 'configured-research-rounds' : 'bounded-three-mathematical-rounds',
      theoremEstablished: false,
      ...(Array.isArray(p.meta.referenceProjects) && p.meta.referenceProjects.length ? { referenceProjects: p.meta.referenceProjects } : {}),
      ...(lineage.projectKind === 'subproject' ? { parentProjectId: p.meta.parentProjectId ?? null, parentSubgoalId: p.meta.parentSubgoalId ?? null, depth: p.meta.depth ?? 1 } : {}),
      ...(subprojectsOf(p.meta.projectId).length ? {
        subprojects: subprojectsOf(p.meta.projectId).map(c => ({
          childProjectId: c.meta.projectId,
          subgoalId: c.meta.parentSubgoalId ?? null,
          state: c.meta.state,
          goalState: peekGoalState(c.meta.projectId)?.state ?? 'unmanaged',
        })),
      } : {}),
    });
  }

  async function resolveProofProjectState(projectId) {
    const loaded = projects.get(projectId);
    let meta = loaded?.meta ?? null;
    if (!meta) {
      try { meta = await store.readJson(`${BASE}/${projectId}/project.json`); }
      catch { meta = null; }
    }
    const liveGoal = peekGoalState(projectId);
    let goalState = liveGoal?.state ?? null;
    let goalId = liveGoal?.goalId ?? null;
    let completionFactIds = Array.isArray(liveGoal?.completion?.factIds) ? [...liveGoal.completion.factIds] : [];
    let completionAt = Number.isSafeInteger(liveGoal?.completion?.at) ? liveGoal.completion.at : null;
    if (!goalState || goalState === 'unmanaged' || liveGoal?.historicalDeferred === true || (goalState === 'completed' && completionFactIds.length === 0)) {
      let g = null;
      try { g = await store.readJson(`research/main-controls/${projectId}.json`); }
      catch { g = null; }
      if (!object(g)) {
        try { g = await store.readJson(`${BASE}/${projectId}/goal.json`); }
        catch { g = null; }
      }
      if (object(g)) {
        if (typeof g.state === 'string') goalState = g.state;
        if (typeof g.goalId === 'string') goalId = g.goalId;
        if (object(g.completion) && Array.isArray(g.completion.factIds)) {
          completionFactIds = [...g.completion.factIds];
          if (Number.isSafeInteger(g.completion.at)) completionAt = g.completion.at;
        } else if (Array.isArray(g.completionFactIds)) {
          completionFactIds = [...g.completionFactIds];
        }
      }
    }
    let problemText = null;
    try { problemText = (await store.read(`context/projects/${projectId}/shared/PROBLEM.md`)).toString('utf8'); }
    catch {
      try { problemText = (await store.read(`context/projects/${projectId}/main/PROBLEM.md`)).toString('utf8'); }
      catch { problemText = null; }
    }
    return {
      exists: Boolean(meta),
      state: goalState || 'unmanaged',
      goalId,
      completionFactIds,
      completionAt,
      title: typeof meta?.title === 'string' ? meta.title : null,
      lifecycle: typeof meta?.lifecycle === 'string' ? meta.lifecycle : null,
      isSuperseded: isProjectSuperseded(meta),
      problemText,
    };
  }

  async function assertReferenceProjectsExist(refs) {
    for (const ref of refs) {
      if (projects.has(ref.projectId)) continue;
      let exists = false;
      try {
        await store.readJson(`${BASE}/${ref.projectId}/project.json`);
        exists = true;
      } catch {
        exists = false;
      }
      check(exists, 'PROJECT_REFERENCE_NOT_FOUND');
    }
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
        if (file.endsWith('.tmp') || file === '.DS_Store' || file.startsWith('._')) continue;
        check(file.endsWith('.json'), 'PROJECT_CORE_RECORD_INVALID');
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
    } catch { p.coreBlocked = true; }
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
        check(meta?.projectId === projectId && Number.isSafeInteger(meta.revision), 'PROJECT_RECORD_INVALID');
        if (meta.schemaVersion === 2) {
          check(!Object.hasOwn(meta, 'worker') && !Object.hasOwn(meta, 'extraWorkers') && Array.isArray(meta.researchers)
            && meta.researchers.every(w => isResearcherId(w?.workerId) && workerRecordValid(w, w.workerId))
            && new Set(meta.researchers.map(w => w.workerId)).size === meta.researchers.length, 'PROJECT_RECORD_INVALID');
        } else check(meta.schemaVersion === 1 && !Object.hasOwn(meta, 'researchers') && workerRecordValid(meta.worker, WORKER)
          && (!Object.hasOwn(meta, 'extraWorkers') || Array.isArray(meta.extraWorkers) && meta.extraWorkers.length >= 1 && isProjectWorkerCount(meta.extraWorkers.length + 1)
            && meta.extraWorkers.every((w, i) => workerRecordValid(w, PROJECT_WORKER_IDS[i + 1]))), 'PROJECT_RECORD_INVALID');
        check(!Object.hasOwn(meta, 'researchMode') || validResearchMode(meta.researchMode), 'PROJECT_RECORD_INVALID');
        projectWorkerPolicy(meta); // Persisted opt-in policy must be complete; never default damaged history.
        for (const { assignment } of workersOf(meta)) {
          if (Object.hasOwn(assignment, 'dispatch')) normalizeWorkerDispatch(assignment.dispatch);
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
        check(!Object.hasOwn(meta, 'workerPlan'), 'PROJECT_RECORD_INVALID'); // Unreleased named-tier records cannot enter the per-run selection path.
        // Single load boundary validation for project classification & lineage (read-only; never mutates meta on disk).
        normalizeProjectLineage(meta, { projectId });
        if (Object.hasOwn(meta, 'depth') && meta.depth !== undefined && meta.depth !== null) {
          check(Number.isInteger(meta.depth) && meta.depth >= 1 && meta.depth <= MAX_SUBPROJECT_DEPTH, 'PROJECT_RECORD_INVALID');
        }
        if (Object.hasOwn(meta, 'parentSubgoalId') && meta.parentSubgoalId !== undefined && meta.parentSubgoalId !== null) {
          check(typeof meta.parentSubgoalId === 'string' && SUBGOAL_ID.test(meta.parentSubgoalId), 'PROJECT_RECORD_INVALID');
        }
        if (meta.state === 'ready') check(meta.main?.state === 'ready' && meta.main.identityConfirmed === true
          && meta.main.namespace === 'home' && meta.main.visibility === 'public' && meta.main.ownerPluginId === APP
          && meta.main.cwd === store.absolute(`context/projects/${projectId}/main`) && meta.main.kind === `math-project:${projectId}:main`
          && typeof meta.main.sessionId === 'string' && typeof meta.main.agentId === 'string', 'PROJECT_RECORD_INVALID');
        else { meta.error ||= 'PROJECT_SETUP_INTERRUPTED'; }
        const p = wrap(meta); projects.set(projectId, p);
        p.detailsDeferred = deferHistoricalWork;
        if (!deferHistoricalWork) await loadProjectDetails(p);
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
        if (staged && staged.meta?.lifecycle !== 'staging') return;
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
    subprojectsOf,
    wrap,
    save,
    migrateMainSessionPath,
    commitRecoveredSetup,
    track,
    targetExclusive,
    get,
    coreGate,
    assignmentProjection,
    view,
    resolveProofProjectState,
    assertReferenceProjectsExist,
    ensureProjectDetails,
    loadAll,
  });
}
