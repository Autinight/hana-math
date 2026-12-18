import { randomUUID, createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual, types } from 'node:util';
import { balance, memberState } from '../private-pool.mjs';
import { workerStopDelivery } from '../worker-stop-reconciliation.mjs';
import { contextId } from '../context-service.mjs';
import { takeDeliveredDashboardExchange } from '../project-core-access.mjs';
import { offerReadDelivery } from '../runtime/settled-read-delivery.mjs';
import { decodeSnapshot } from '../ui/dashboard/snapshot.mjs';
import { liveStamp, sameLiveStamp } from '../ui/dashboard/live-protocol.mjs';
import { acceptedSetupRecoveryMain } from '../project-setup-recovery.mjs';
import { readResearchSessionInfo } from '../research-session-info.mjs';
import {
  resetManagedDashboardSlot,
  supportsManagedDashboardReads,
  validProjectDashboardMemorySelection,
} from '../runtime/research-runtime.mjs';
import { GRAPH_FACT_LIMIT, GRAPH_EDGE_LIMIT } from '../project-graph.mjs';
import { normalizeProjectLineage } from '../data-compat.mjs';
import { readSeedReviewAlerts } from '../seed-provenance.mjs';
import { mapTaskResearchers, publicProofResult } from '../refinement/public-view.mjs';
import {
  observeProjectLifecycle,
  observeProjectSnapshot,
  createWorkspaceMonitorSelection,
  createWorkspaceDashboardSelection,
} from '../dashboard-monitor-selection.mjs';
import {
  createWorkspaceDashboard,
  workspaceIpcCapacityRefusal,
  workspaceProjectBusy,
} from '../dashboard-monitor-transport.mjs';
import { createTerminalReadFence, terminalWriteState } from '../terminal-dashboard-read.mjs';
import { createWorkspaceSnapshotArchive } from '../workspace-snapshot-archive.mjs';
import { createWorkspaceFollowConsent, workspaceFollowBinding } from '../workspace-follow-consent.mjs';
import { createSnapshotPublisher, withPublishedWorkspaceDashboard } from '../workspace-snapshot-publication.mjs';
import {
  PAUSED_DASHBOARD_STATES,
  buildDashboardCatalog,
  isHistoricalOrDerivedCandidateViewable,
  isIdleForkedDashboardItem,
  selectDefaultFallbackRootId,
  selectDefaultSelectRootId,
} from './dashboard-catalog.mjs';
import {
  APP, BASE, HANDLER, TASK_ID, CORE_MUTATIONS, FACT_ID, DASHBOARD_MAIN_IDENTITY, SHA256,
  object, failure, check, fields, json,
  workersOf, isProjectSuperseded, isHiddenFromPrimaryDashboard, isSubproject,
  setupTaskSettled, startupSettled, invocation, coreUnsettled, snapshotPlanData,
} from './primitives.mjs';

export function createProjectWorkspaceDashboard({
  sdk,
  pool,
  store,
  dataDir,
  research,
  createCore,
  lineages,
  proofArtifacts,
  proofRefinement,
  bounded,
  deferHistoricalWork,
  projects,
  damaged,
  freshProjects,
  get,
  location,
  openForBusiness,
  live,
  ready,
  save,
  track,
  ensureProjectDetails,
  authorize,
  paperCreatorGuard,
  listAgents,
  ownSessions,
  hasPendingOperatorWork,
  dashboardAdmissions,
  dashboardMemoryAdmissions,
  dashboardViewAdmissions,
  workspaceCoreWrites,
  queueCore,
  taskReceipt,
  isClosing,
  isDisposed,
  getGoalActions,
  getWorkerObservation,
  getGoalDashboard,
  isReportsShutdownIdle,
}) {
  let drainingPublication = false;
  const publicationGuards = new WeakSet();
  let monitorActivation = 0;
  const nextMonitorActivation = () => ++monitorActivation;
  const dashboardSetupProofs = new WeakMap(), workspaceDashboardGrants = new WeakMap();
  let savedFollowChoice = null, savedFollowReader = null; // nomination is not a live grant or a terminal archive
  const ownerVerificationCache = new WeakMap(), dashboardHistoryPreparations = new WeakMap();
  const dashboardReadCache = new WeakMap();
  const largeFactgraphProjects = new WeakSet();
  const parkedDashboardRevisions = new WeakMap();
  const dashboardSurfaceSelections = new Map();
  const dashboardSubprojectScopes = new Map();
  const DASHBOARD_AVAILABILITY_TTL_MS = 10000;
  const dashboardDiskAvailability = new Map();
  let dashboardHostSnapshot = null;
  let dashboardHostSnapshotInflight = null;

  const archive = createWorkspaceSnapshotArchive(store);
  let archiveHealthy = true, offTerminal, offWorkerSettlement;

  async function loadArchive() {
    try { await archive.load(); } catch { archiveHealthy = false; } // A damaged publication cannot prevent Research startup.
  }

  async function publicDashboardRefinement(projectId, raw) {
    const view = publicProofResult(raw);
    const proj = projects.get(projectId);
    if (proj?.meta.schemaVersion !== 2 || !pool) return view;
    const hasWorkerData = t => t && (t.activeWorkerRuns?.length || t.activeWorkerRun || t.lastWorkerHandoff || t.lastWorkerExit);
    if (!hasWorkerData(view.task) && !view.tasks?.some(hasWorkerData)) return view;
    const names = await pool.authorizedNames(projectId).catch(() => new Map());
    if (view.task) view.task = mapTaskResearchers(view.task, names);
    if (view.tasks) view.tasks = view.tasks.map(t => mapTaskResearchers(t, names));
    return view;
  }

  async function sharedDiskFingerprint(projectId, graph = false) {
    const sharedRoot = store.absolute(`context/projects/${projectId}/shared`);
    const statSig = async (rel) => {
      try {
        const st = await fsPromises.lstat(path.join(sharedRoot, rel), { bigint: true });
        return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
      } catch (e) { return e?.code === 'ENOENT' ? '-' : null; }
    };
    const dirList = async (rel) => {
      try { return await fsPromises.readdir(path.join(sharedRoot, rel)); }
      catch (e) { return e?.code === 'ENOENT' ? [] : null; }
    };
    const [subgoals, seeds, imports, revLog, pruneLog, factsDir, revokedDir, prunedDir, gmDir, factsNames, prunedNames, gmNames] = await Promise.all([
      statSig('subgoals.json'),
      statSig('fact_graph/seeds.json'),
      statSig('fact_graph/imports.json'),
      statSig('fact_graph/revocation_log.jsonl'),
      statSig('fact_graph/prune_log.jsonl'),
      statSig('fact_graph/facts'),
      statSig('fact_graph/_revoked'),
      statSig('fact_graph/_pruned'),
      statSig('global_memory'),
      dirList('fact_graph/facts'),
      dirList('fact_graph/_pruned'),
      dirList('global_memory'),
    ]);
    if ([subgoals, seeds, imports, revLog, pruneLog, factsDir, revokedDir, prunedDir, gmDir, factsNames, prunedNames, gmNames].some(v => v === null)) return null;
    const gmFiles = gmNames.filter(n => n.endsWith('.jsonl')).sort();
    const gmStats = await Promise.all(gmFiles.map(async (name) => {
      try {
        const st = await fsPromises.lstat(path.join(sharedRoot, 'global_memory', name), { bigint: true });
        return { name, size: st.size, sig: `${name}=${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}` };
      } catch { return null; }
    }));
    if (gmStats.some(v => v === null)) return null;
    const factFiles = factsNames.filter(n => n.endsWith('.md'));
    const factCount = factFiles.length;
    // Directory stamps miss in-place proof edits. Never reuse a graph if even
    // one member cannot be observed. Memory-only views keep their existing cost.
    let factStamp = '';
    if (graph) {
      if (factCount > GRAPH_FACT_LIMIT) return null;
      const hash = createHash('sha256');
      factFiles.sort();
      for (let i = 0; i < factCount; i += 128) {
        const batch = factFiles.slice(i, i + 128);
        const stats = await Promise.all(batch.map(name => statSig(`fact_graph/facts/${name}`)));
        if (stats.some(s => !s || s === '-')) return null;
        hash.update(JSON.stringify([batch, stats]));
      }
      factStamp = hash.digest('hex');
    }
    const prunedCount = prunedNames.filter(n => n.endsWith('.md')).length;
    const gmBytes = gmStats.reduce((acc, item) => acc + item.size, 0n);
    const nonEmpty = factCount > 0 || prunedCount > 0 || gmBytes > 0n;
    const key = [subgoals, seeds, imports, revLog, pruneLog, factsDir, `fc:${factCount}`, factStamp, revokedDir, prunedDir, `pc:${prunedCount}`, gmDir, ...gmStats.map(s => s.sig)].join('|');
    return { key, nonEmpty };
  }

  const followConsent = createWorkspaceFollowConsent({
    binding: (p, enabled, main) => workspaceFollowBinding(p.meta, enabled ? DASHBOARD_MAIN_IDENTITY : [], main),
    authorize: authorizeDashboardFollow,
    save: (p, workspaceFollow, guard, recheck) => save(p, { workspaceFollow }, guard, recheck),
    changed: (p, enabled) => followPolicyChanged(p, enabled),
  });
  const getFollowState = followConsent.getState;
  const getFollowStamp = followConsent.getStamp;
  const getFollowArchiveStamp = followConsent.getArchiveStamp;

  function changeDashboardFollow(args, ctx, enabled) {
    const value = !types.isProxy(args) && object(args) && Reflect.ownKeys(args).length === 1
      ? Object.getOwnPropertyDescriptor(args, 'projectId') : null;
    check(value?.enumerable && Object.hasOwn(value, 'value'), 'PROJECT_INVALID_INPUT');
    const p = get(contextId(value.value));
    invocation(ctx); openForBusiness();
    check(ctx.sessionPath !== p.meta.main?.sessionPath && ctx.document == null && ctx.principal?.kind !== 'app', 'PROJECT_OWNER_DENIED');
    return track(p, followConsent.set(p, enabled, ctx));
  }
  async function dashboardFollow(args, ctx) { return changeDashboardFollow(args, ctx, true); }
  async function dashboardUnfollow(args, ctx) { return changeDashboardFollow(args, ctx, false); }
  async function authorizeDashboardFollow(p, ctx, enabled) {
    const goals = getGoalDashboard();
    const meta = p.meta, { projectId, creator, taskId } = meta;
    const { sessionId, sessionPath, callToken } = ctx, creatorId = creator?.sessionId, creatorPath = creator?.sessionPath;
    const stable = enabled ? paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_FOLLOW_CHANGED') : null;
    const guard = () => {
      live(p);
      check(projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId && meta.creator === creator
        && creatorId && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath && !meta.creatorRejected,
      'PROJECT_DASHBOARD_FOLLOW_CHANGED');
      check(typeof taskId === 'string' && TASK_ID.test(taskId) && meta.taskId === taskId && meta.taskCreation === 'confirmed'
        && meta.taskSettlement === 'confirmed' && !meta.taskError, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
      check(ctx.sessionId === sessionId && ctx.sessionPath === sessionPath
        && ctx.callToken === callToken && ctx.document == null && ctx.principal?.kind !== 'app', 'PROJECT_OWNER_DENIED');
      if (enabled) {
        stable();
        check(dashboardProjectReliable(p), 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
      }
    };
    const recheck = async () => {
      check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
      if (enabled) {
        if (meta.setupRecovery && meta.mainHandoff) {
          const goal = await goals.status({ projectId }, ctx); guard();
          check(['committed', 'aligned'].includes(goal.mainHandoff?.state), 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
        }
        await verifyPublicationOwner(p, guard);
      }
      // Revocation needs the original creator/setup witness, not a still-
      // readable main session or role. It never grants display authority.
      else await verifyDashboardSetupTask(p, guard);
      guard();
    };
    await recheck();
    return { guard, recheck };
  }

  async function dashboardSnapshot(args, ctx) {
    const input = snapshotPlanData(args, 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId']);
    const projectId = contextId(input.projectId), p = get(projectId);
    const guard = paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
    const checkDelivery = async () => {
      guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
      ready(p);
    };
    await checkDelivery();
    const sessionId = typeof ctx.sessionId === 'string' && ctx.sessionId
      ? ctx.sessionId
      : (ctx.sessionPath === p.meta.creator?.sessionPath ? p.meta.creator.sessionId : null);
    const admission = Object.freeze({ requiredActor: 'creator', guard });
    dashboardAdmissions.add(admission);
    const observed = await queueCore(p, 'dashboard_factgraph', {}, ctx, false, null, admission);
    guard();
    const { asOf, graph } = observed;
    check(observed.projectId === projectId && typeof asOf === 'string' && SHA256.test(asOf) && object(graph)
      && Array.isArray(graph.nodes) && graph.nodes.length <= GRAPH_FACT_LIMIT
      && Array.isArray(graph.edges) && graph.edges.length <= GRAPH_EDGE_LIMIT
      && Number.isSafeInteger(graph.max_depth) && graph.max_depth >= 0, 'PROJECT_DASHBOARD_SNAPSHOT_INVALID');
    // A point-in-time graph already settled by CoreAccess, not a live poll.
    const capturedAt = Date.now();
    check(Number.isSafeInteger(capturedAt) && capturedAt >= 0, 'PROJECT_DASHBOARD_SNAPSHOT_INVALID');
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'hana-math.factgraph-snapshot', projectId, asOf, capturedAt,
      graph: { nodes: graph.nodes, edges: graph.edges, max_depth: graph.max_depth } }), 'utf8');
    check(bytes.length <= (1 << 20), 'PROJECT_DASHBOARD_SNAPSHOT_TOO_LARGE');
    const snapshot = { bytes, sessionId, checkDelivery, summary: { projectId, asOf, capturedAt, nodeCount: graph.nodes.length, edgeCount: graph.edges.length } };
    const core = p.core, retire = takeDeliveredDashboardExchange(core, 'dashboard_factgraph', observed);
    if (retire) {
      const sha256 = createHash('sha256').update(bytes).digest('hex'), size = bytes.length;
      offerReadDelivery(snapshot, ctx, 'dashboard_snapshot', { retire,
        matches(output) {
          if (output.projectId !== projectId || output.asOf !== asOf || output.capturedAt !== capturedAt || output.sha256 !== sha256
            || output.bytes !== size || typeof output.resource?.sessionId !== 'string' || !output.resource.sessionId
            || (sessionId !== null && output.resource.sessionId !== sessionId) || output.nodeCount !== graph.nodes.length || output.edgeCount !== graph.edges.length) return false;
          // Same validator as the attachment consumer, in memory only. An
          // older preview schema that cannot load this graph leaves it intact.
          decodeSnapshot({ encoding: 'base64', content: bytes.toString('base64') });
          return createHash('sha256').update(bytes).digest('hex') === sha256;
        },
        async reauthorize() { await checkDelivery(); return () => { guard(); return p.core === core && !p.coreBlocked && !p.persistenceFailed; }; },
      });
    }
    return snapshot;
  }

  // Trusted backend callers only. No surface or model supplies this selection.
  async function readDashboard(args, ctx, offerOverview = false) {
    const input = snapshotPlanData(args, 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId', 'view', 'kind'], ['projectId', 'view']);
    const { projectId: id, ...selection } = input;
    check(validProjectDashboardMemorySelection(selection), 'PROJECT_INVALID_INPUT');
    invocation(ctx);
    const projectId = contextId(id), p = get(projectId);
    const guard = paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_OVERVIEW_CHANGED');
    const checkDelivery = async () => {
      guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard(); ready(p);
    };
    await checkDelivery();
    const admission = Object.freeze({ requiredActor: 'creator', guard });
    dashboardMemoryAdmissions.add(admission);
    const observed = await queueCore(p, 'dashboard_memory', selection, ctx, false, null, admission);
    guard();
    const core = p.core, retire = offerOverview && takeDeliveredDashboardExchange(core, 'dashboard_memory', observed);
    if (retire) {
      const expected = JSON.stringify(observed.data);
      offerReadDelivery(observed.data, ctx, 'dashboard_overview', { retire,
        matches: output => JSON.stringify(output) === expected,
        async reauthorize() { await checkDelivery(); return () => { guard(); return p.core === core && !p.coreBlocked && !p.persistenceFailed; }; },
      });
    }
    return observed.data;
  }

  async function dashboardOverview(args, ctx) {
    const input = snapshotPlanData(args, 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId']);
    return readDashboard({ projectId: input.projectId, view: 'overview' }, ctx, true);
  }

  async function authorizeDashboardView(args, ctx) {
    const input = snapshotPlanData(args, 'PROJECT_INVALID_INPUT'); fields(input, ['projectId']);
    invocation(ctx);
    const p = get(contextId(input.projectId)), stable = paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_VIEW_CHANGED');
    // Only this read-only mint accepts a live Preview. Keep the Host context
    // intact: a document never substitutes for an external assistant session.
    const { document, sessionId } = ctx, docAccess = document?.access, stamp = liveStamp(document?.context);
    const validate = () => {
      stable();
      check(ctx.sessionId === sessionId && ctx.appId == null && ctx.principal?.kind !== 'app' && ctx.document === document
        && (document == null || docAccess && docAccess === document.access && sameLiveStamp(stamp, liveStamp(document.context))), 'PROJECT_OWNER_DENIED');
    };
    validate(); check(await authorize(p, ctx, false, validate, { readOnly: true, dashboardDocument: document }) === 'creator', 'PROJECT_OWNER_DENIED');
    validate(); ready(p);
    return makeDashboardViewReader(p);
  }

  function teamState(worker, lease) {
    if (!lease) return worker?.lastRun ? 'settled' : 'idle';
    const match = status => status?.runId === lease.attempt && status.workerId === lease.person && status.projectId === lease.projectId;
    let run;
    try { run = research.projectWorkerDiagnostic(lease.projectId, lease.attempt); }
    catch { run = null; }
    const current = match(run) ? run : null;
    const stop = workerStopDelivery(worker, lease, current);
    if (stop) return stop;
    if (!current) return ['reserved', 'dispatching'].includes(lease.state) ? 'accepted' : 'unknown';
    if (current.verifying) return 'verifying';
    if (current.state === 'queued' || current.state === 'running' && current.firstRequest === false) return 'accepted';
    return current.state === 'running' ? 'active' : 'cleanup';
  }

  async function dashboardTeam(meta) {
    const { projectId } = meta;
    const { index, load } = await pool.transaction(({ index, load }) => ({ index, load }));
    const grant = index.grants[projectId];
    if (!grant) return { capacity: null, remaining: null, members: [] };
    const people = new Map(grant.members.map(m => [m.id, memberState(index, projectId, m)]));
    for (const active of Object.values(index.reservations)) {
      if (active.projectId === projectId && !people.has(active.person)) people.set(active.person, { active, accepting: null });
    }
    const members = await Promise.all([...people].map(async ([id, { active, accepting }]) => {
      const state = teamState(meta.researchers.find(w => w.workerId === id), active);
      const assignment = active?.switching?.previous ?? active;
      const profile = await load(id).catch(() => null);
      return { romanName: index.people[id].romanName, displayName: profile?.displayName ?? null,
        state, accepting, cost: active?.cost ?? profile?.cost ?? null, subgoalId: assignment?.subgoalId ?? null };
    }));
    return { ...balance(index, grant.root), members };
  }

  // Separate lexical scope: no invocation, token, document binding or Host
  // access supplied at mint time can be retained or replayed by this reader.
  function makeDashboardViewReader(p, mode = 'document', recordRevision, followStamp = null, archiveRevision) {
    const fence = mode === 'snapshot' && createTerminalReadFence(() => terminalWriteState(workspaceCoreWrites.get(p) ?? null,
      research.projectDashboardWriteState(p.meta.projectId)));
    const meta = p.meta, projectId = meta.projectId, creator = meta.creator, main = meta.main;
    const { sessionId: creatorId, sessionPath: creatorPath } = creator;
    const identity = Object.freeze(Object.fromEntries(DASHBOARD_MAIN_IDENTITY.map(k => [k, main[k]])));
    // Per reader, not per project: two open documents may display different graphs.
    let displayedAsOf;
    return Object.freeze(async (selection, viewGuard, endedAt) => {
      const goals = getGoalDashboard();
      const publication = mode === 'snapshot' && publicationGuards.has(viewGuard);
      live(p, publication);
      const assertProjectOwned = () => {
        check(projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId && meta.main === main
          && Object.entries(identity).every(([k,v]) => main[k] === v), 'PROJECT_DASHBOARD_VIEW_CHANGED');
        ready(p, publication);
      };
      const terminal = fence && fence.begin(endedAt);
      check(typeof viewGuard === 'function' && !types.isAsyncFunction(viewGuard), 'PROJECT_DASHBOARD_VIEW_GUARD_REQUIRED');
      const guard = () => {
        const allowed = viewGuard();
        if (types.isPromise(allowed)) Promise.prototype.then.call(allowed, undefined, () => {});
        check(allowed === undefined || allowed === true, 'PROJECT_DASHBOARD_VIEW_DENIED');
        assertProjectOwned();
        check(mode === 'document' || dashboardFollowPermits(p), 'PROJECT_DASHBOARD_VIEW_DENIED');
        check(meta.creator === creator && creator.sessionId === creatorId && creator.sessionPath === creatorPath
          && !meta.creatorRejected, 'PROJECT_DASHBOARD_VIEW_CHANGED');
        if (terminal) fence.assert(terminal);
      };
      const input = snapshotPlanData(selection, 'PROJECT_INVALID_INPUT');
      const graph = input?.view === 'factgraph' && Reflect.ownKeys(input).length === 1;
      const factDetail = input?.view === 'fact' && Reflect.ownKeys(input).length === 2 && typeof input.factId === 'string' && FACT_ID.test(input.factId);
      check(graph || factDetail || object(input) && validProjectDashboardMemorySelection(input), 'PROJECT_INVALID_INPUT');
      const detailAsOf = factDetail ? displayedAsOf : undefined;
      const recheck = async (active = guard) => {
        active();
        if (followStamp !== null) {
          check(getFollowState(p) === 'enabled' && getFollowStamp(p) === followStamp, 'PROJECT_DASHBOARD_VIEW_DENIED');
          await verifyPublicationOwner(p, active, { allowCache: mode === 'active' }); active(); return;
        }
        const own = await ownSessions();
        active();
        check(!own.some(row => row.path === creatorPath || row.sessionId === creatorId), 'PROJECT_OWNER_DENIED');
      };
      await recheck(); guard();
      const attachWorkers = async overview => {
        if (input.view !== 'overview') return overview;
        const researchMode = p.meta.researchMode ?? 'default';
        if (meta.schemaVersion === 2) {
          if (mode === 'document') return { ...overview, researchMode };
          const team = await dashboardTeam(meta).catch(() => null);
          guard();
          return { ...overview, researchMode, team };
        }
        const workers = workersOf(p.meta).map(w => ({
          workerId: w.workerId,
          ...(typeof w.label === 'string' && w.label ? { label: w.label } : {}),
          state: monitorWorker(projectId, w, true).state,
          subgoalId: typeof w.assignment?.subgoalId === 'string' ? w.assignment.subgoalId : null,
        }));
        const includeWorkers = Object.hasOwn(overview, 'subgoal_counts') || workers.some(w => w.subgoalId !== null || w.label);
        return { ...overview, researchMode, ...(includeWorkers ? { workers } : {}) };
      };
      const attachCompletionFacts = graphData => {
        if (!graph || !graphData || !Array.isArray(graphData.nodes)) return graphData;
        const goalState = goals?.peekState(projectId);
        const rawIds = goalState?.state === 'completed' ? goalState.completion?.factIds : null;
        if (!Array.isArray(rawIds) || !rawIds.length) return graphData;
        const nodeIds = new Set(graphData.nodes.map(n => n?.id));
        const completionIds = [...new Set(rawIds.filter(id => typeof id === 'string' && FACT_ID.test(id) && nodeIds.has(id)))];
        return completionIds.length ? { ...graphData, completion_fact_ids: completionIds } : graphData;
      };
      const cacheableView = mode === 'active' && !terminal && !factDetail && !p.coreBlocked && !p.persistenceFailed && !p.coreBusy;
      const cacheViewKey = cacheableView ? (graph ? 'factgraph' : input.view === 'channel' ? `channel:${input.kind}` : input.view) : null;
      let cacheFpKey = null;
      if (cacheableView) {
        const fp = await sharedDiskFingerprint(projectId, graph);
        guard();
        if (fp?.nonEmpty && !p.coreBlocked && !p.persistenceFailed && !p.coreBusy) {
          const coreWriteAt = workspaceCoreWrites.get(p)?.endedAt ?? 0;
          const researchWriteState = research.projectDashboardWriteState?.(projectId);
          cacheFpKey = `${fp.key}|cw:${coreWriteAt}|rw:${researchWriteState?.pending ? 1 : 0}:${researchWriteState?.endedAt ?? 0}`;
          const projectCache = dashboardReadCache.get(p);
          const hit = projectCache?.get(cacheViewKey);
          if (hit && hit.fpKey === cacheFpKey) {
            if (graph) {
              displayedAsOf = hit.payload.asOf;
              return attachCompletionFacts(hit.payload);
            }
            if (input.view === 'overview') return { ...await attachWorkers(hit.payload), updated_at: Math.floor(Date.now() / 1000) };
            return hit.payload;
          }
        }
      }
      const operation = graph || factDetail ? 'dashboard_factgraph' : 'dashboard_memory';
      const admission = Object.freeze({});
      dashboardViewAdmissions.set(admission, Object.freeze({ project: p, operation, guard, recheck, assertProjectOwned, publication, workspace: mode !== 'document' }));
      const args = graph ? {} : factDetail ? { mode: 'fact', factId: input.factId,
        ...(detailAsOf ? { asOf: detailAsOf } : {}), ...(archiveRevision ? { terminal: true } : {}) } : input;
      const isGraphSizeLimit = err => err?.coreError?.code === 'size_limit'
        || err?.runtime?.coreError?.code === 'size_limit'
        || err?.cause?.coreError?.code === 'size_limit'
        || err?.state?.current?.outcome?.failure?.runtime?.coreError?.code === 'size_limit';
      const isPageDrift = err => err?.coreError?.code === 'fact_page_changed'
        || err?.runtime?.coreError?.code === 'fact_page_changed'
        || err?.cause?.coreError?.code === 'fact_page_changed'
        || err?.state?.current?.outcome?.failure?.runtime?.coreError?.code === 'fact_page_changed';
      async function readFactgraphIndex() {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            let offset = 0, asOf, maxDepth, totalNodes, totalEdges, revision, subgoalsOverlay = null, subgoalEdgesOverlay = null, provenanceOverlay = null, prunedCountOverlay = 0;
            const nodes = [], edges = [];
            for (let pageNo = 0; pageNo < 64; pageNo++) {
              guard();
              // Each page starts a fresh Core and inventories the entire project.
              // Ask for its supported maximum; Core still shrinks to 512 KiB.
              const pageArgs = { mode: 'index', offset, limit: 1024, ...(asOf ? { asOf } : {}), ...(terminal ? { terminal: true } : {}) };
              const res = await queueCore(p, 'dashboard_factgraph', pageArgs, null, false, null, admission);
              guard();
              const page = res.page;
              asOf ??= res.asOf;
              totalNodes ??= page.total_nodes;
              totalEdges ??= page.total_edges;
              maxDepth ??= page.max_depth;
              revision ??= res.inventoryRevision;
              check(res.asOf === asOf && res.inventoryRevision === revision && page.total_nodes === totalNodes
                && page.total_edges === totalEdges && page.max_depth === maxDepth && page.offset === nodes.length
                && page.offset === offset && (!page.has_more || page.next_offset === offset + page.returned), 'PROJECT_DASHBOARD_VIEW_CHANGED');
              if (page.offset === 0 && Array.isArray(page.subgoals) && Array.isArray(page.subgoal_edges)) {
                subgoalsOverlay = page.subgoals;
                subgoalEdgesOverlay = page.subgoal_edges;
              }
              if (page.offset === 0 && page.provenance) provenanceOverlay = page.provenance;
              if (page.offset === 0 && Number.isSafeInteger(page.pruned_count) && page.pruned_count > 0) prunedCountOverlay = page.pruned_count;
              for (const n of page.nodes) {
                nodes.push({ id: n.id, author: n.author, depth: n.depth, statement: n.statement,
                  predecessors: [...n.predecessors], detailLoaded: false });
                for (const pred of n.predecessors) edges.push({ source: pred, target: n.id });
              }
              if (!page.has_more) break;
              offset = page.next_offset;
            }
            const ids = new Set(nodes.map(n => n.id));
            check(nodes.length === totalNodes && ids.size === totalNodes && nodes.length <= GRAPH_FACT_LIMIT
              && edges.length === totalEdges && edges.length <= GRAPH_EDGE_LIMIT && edges.every(e => ids.has(e.source)), 'PROJECT_DASHBOARD_VIEW_CHANGED');
            return {
              graph: {
                nodes, edges, max_depth: maxDepth, detailOnDemand: true, ...(!publication ? { asOf } : {}),
                ...(subgoalsOverlay ? { subgoals: subgoalsOverlay, subgoal_edges: subgoalEdgesOverlay } : {}),
                ...(provenanceOverlay ? { provenance: provenanceOverlay } : {}),
                ...(prunedCountOverlay > 0 ? { pruned_count: prunedCountOverlay } : {}),
              },
              asOf,
              ...(terminal ? { inventoryRevision: revision } : {}),
            };
          } catch (pageErr) {
            if (isPageDrift(pageErr) && attempt === 0) continue;
            throw pageErr;
          }
        }
        return null;
      }
      let result;
      if (graph && largeFactgraphProjects.has(p)) {
        result = await readFactgraphIndex();
      } else {
        try {
          result = await queueCore(p, operation, terminal ? { ...args, terminal: true } : args, null, false, null, admission);
        } catch (error) {
          if (factDetail && isPageDrift(error) && dashboardReadCache.get(p)?.get('factgraph')?.payload.asOf === detailAsOf) {
            dashboardReadCache.get(p)?.delete('factgraph');
          }
          if (!graph || !isGraphSizeLimit(error)) throw error;
          // Large fact graph (M-07): stream lightweight index pages within existing 1 MiB Core IPC cap.
          largeFactgraphProjects.add(p);
          result = await readFactgraphIndex();
        }
      }
      guard();
      if (factDetail) {
        check(result.fact.id === input.factId && detailAsOf === displayedAsOf && (!detailAsOf || result.asOf === detailAsOf)
          && (!archiveRevision || result.inventoryRevision === archiveRevision), 'PROJECT_DASHBOARD_VIEW_CHANGED');
        result = { ...result, fact: { ...result.fact, asOf: archiveRevision ?? result.asOf } };
      }
      if (terminal) {
        const projected = fence.project(terminal, input, result);
        if (graph && !publication) displayedAsOf = projected.asOf;
        const data = graph ? attachCompletionFacts(projected) : await attachWorkers(projected);
        recordRevision?.(endedAt, result.inventoryRevision);
        return data;
      }
      const rawPayload = graph ? result.graph : factDetail ? result.fact : result.data;
      if (cacheableView && cacheFpKey && rawPayload && !p.coreBlocked && !p.persistenceFailed && !p.coreBusy) {
        const postFp = await sharedDiskFingerprint(projectId, graph);
        guard();
        const postWriteAt = workspaceCoreWrites.get(p)?.endedAt ?? 0;
        const postResearch = research.projectDashboardWriteState?.(projectId);
        const postFpKey = postFp?.nonEmpty
          ? `${postFp.key}|cw:${postWriteAt}|rw:${postResearch?.pending ? 1 : 0}:${postResearch?.endedAt ?? 0}`
          : null;
        if (postFpKey === cacheFpKey) {
          let projectCache = dashboardReadCache.get(p);
          if (!projectCache) { projectCache = new Map(); dashboardReadCache.set(p, projectCache); }
          projectCache.set(cacheViewKey, { fpKey: cacheFpKey, payload: rawPayload });
          if (projectCache.size > 16) projectCache.delete(projectCache.keys().next().value);
        }
      }
      if (graph) displayedAsOf = result.graph.asOf;
      return graph ? attachCompletionFacts(result.graph) : factDetail ? result.fact : attachWorkers(result.data);
    });
  }

  // A Project stop flag, by itself, cannot tell whether a mathematical round
  // is still running. Only Research can witness that exact round and its exit.
  function admissionCanFollow(p, worker, runId) {
    if (!worker.stopRequested) return true;
    if (worker.stopForce !== false || worker.lastRun !== runId) return false;
    try {
      const obs = research.projectWorkerMonitor(p.meta.projectId, worker.workerId, runId);
      return obs.gracefulRound === true && (obs.state === 'active' || obs.state === 'idle' && obs.terminal?.runId === runId);
    } catch { return false; }
  }

  function monitorWorker(projectId, worker, forDashboard = false) {
    const { monitorWorkerStarts } = getWorkerObservation();
    if (!worker.lastRun) return { state: worker.start.state === 'idle' && !worker.start.runId ? 'idle' : 'unknown' };
    if (!['started', 'settled'].includes(worker.start.state) || worker.start.runId !== worker.lastRun
      || worker.runs.filter(id => id === worker.lastRun).length !== 1) return { state: 'unknown' };
    try {
      const { state, terminal, snapshotUnconfirmed, gracefulRound } = research.projectWorkerMonitor(projectId, worker.workerId, worker.lastRun);
      const graceful = forDashboard && gracefulRound === true && worker.stopRequested === true && worker.stopForce === false;
      const stamp = monitorWorkerStarts.get(worker);
      const activation = stamp?.runId === worker.lastRun ? { order: stamp.order } : null;
      if (state === 'idle') {
        if (snapshotUnconfirmed === true) return { state, snapshotUnconfirmed: true };
        if ((worker.stopRequested && !graceful) || terminal === undefined) return { state };
        if (terminal?.runId !== worker.lastRun) return { state, snapshotUnconfirmed: true };
        // Same logical worker, exact lastRun, and a project admission stamped in
        // this process. Research independently witnessed normal completion or
        // the clean end of the exact in-flight round requested to stop.
        return activation ? { state, terminal: { ...activation, startedAt: terminal.startedAt, endedAt: terminal.endedAt },
          ...(graceful && { gracefulRound: true }) } : { state };
      }
      if (state !== 'active') return { state: 'unknown' };
      if (worker.stopRequested && !graceful) return { state: 'idle', snapshotUnconfirmed: true };
      if (worker.start.state !== 'started') return { state: 'unknown' };
      return { state, activation };
    } catch { return { state: 'unknown' }; }
  }

  function originalDashboardRecoveryMain(p) {
    const { projectId } = p.meta;
    return acceptedSetupRecoveryMain(p.meta, store.absolute(`context/projects/${projectId}/main`), `math-project:${projectId}:main`);
  }

  function dashboardProjectReliable(p) {
    const goals = getGoalDashboard();
    const m = p.meta;
    if (isDisposed() || damaged.has(m.projectId) || p.persistenceFailed || p.coreBlocked || p.mathematicalFences.size !== 0
      || m.state !== 'ready' || m.error || m.creatorRejected || m.main?.state !== 'ready' || m.main.identityConfirmed !== true
      || !startupSettled(m.startup?.state) || !setupTaskSettled(m)) return false;
    if (!Object.hasOwn(m, 'setupRecovery')) return true;
    const original = originalDashboardRecoveryMain(p), { main, mainRebind: attempt, mainHandoff: handoff } = m;
    if (!original || main.phase !== 'ready' || main.error !== null || main.failurePhase !== null
      || !['agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'role'].every(key => main[key] === original[key])) return false;
    if (main.sessionId === original.sessionId) return !handoff && attempt?.state !== 'bound';
    const goal = goals?.peekState(m.projectId);
    if (handoff?.sessionId !== main.sessionId || typeof handoff.previousSessionId !== 'string' || !handoff.previousSessionId
      || handoff.previousSessionId === main.sessionId || typeof handoff.goalId !== 'string' || !handoff.goalId
      || (!goal?.historicalDeferred && goal?.goalId !== handoff.goalId)) return false;
    if (attempt?.state === 'failed' && attempt.candidate?.createState === 'not-attempted') return attempt.previousSessionId === main.sessionId;
    return attempt?.state === 'bound' && attempt.error === null
      && DASHBOARD_MAIN_IDENTITY.every(key => key === 'sessionPath' || attempt.candidate?.[key] === main[key]);
  }

  function dashboardFollowPermits(p, policy = getFollowState(p)) {
    return policy === 'enabled' && !!getFollowStamp(p) || policy === 'absent';
  }

  function observeWorkspaceProjects(forDashboard = false) {
    const goals = getGoalDashboard();
    if (isClosing()) return [{ lifecycle: 'unknown' }];
    const rows = [...projects].flatMap(([projectId, p]) => {
      // Delegated subprojects, superseded historical generations, and uncommitted staging workspaces
      // never hijack or poison top-level active workspace selection.
      if (forDashboard && isHiddenFromPrimaryDashboard(p.meta)) return [];
      const reliable = dashboardProjectReliable(p);
      const goal = reliable ? goals.monitorLifecycle(projectId) : null;
      const workers = reliable ? workersOf(p.meta).map(worker => monitorWorker(projectId, worker, forDashboard)) : [];
      const lifecycle = observeProjectLifecycle({ reliable, goal, workers });
      return [{ project: p, projectId, ...lifecycle,
        snapshot: lifecycle.lifecycle === 'active' || lifecycle.lifecycle === 'unknown' ? undefined : observeProjectSnapshot(goal, workers) }];
    });
    if (!forDashboard && damaged.size) rows.push({ lifecycle: 'unknown' });
    return rows;
  }

  function grantWorkspaceDashboard(p, goalOrder = null) {
    // A fresh creator setup/Goal or a current creator opt-in can issue a reader.
    // Across boots a genuine new worker admission may reuse that exact scoped opt-in only.
    try {
      const policy = getFollowState(p);
      if (!dashboardProjectReliable(p) || !dashboardFollowPermits(p, policy)) return;
      const followStamp = policy === 'enabled' ? getFollowStamp(p) : null;
      const { meta } = p, { creator, main, projectId } = meta;
      const creatorId = creator?.sessionId, creatorPath = creator?.sessionPath;
      if (typeof creatorId !== 'string' || !creatorId || typeof creatorPath !== 'string' || !creatorPath) return;
      const identity = DASHBOARD_MAIN_IDENTITY.map(k => main[k]);
      const sameIdentity = () => projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId
        && meta.creator === creator && creator.sessionId === creatorId && creator.sessionPath === creatorPath && !meta.creatorRejected
        && meta.main === main && DASHBOARD_MAIN_IDENTITY.every((k, i) => main[k] === identity[i]);
      let witnessedAt, revision;
      const grant = Object.freeze({ projectId, read: makeDashboardViewReader(p, 'active', undefined, followStamp),
        readSnapshot: makeDashboardViewReader(p, 'snapshot', (at,rev)=>{ witnessedAt=at; revision=rev; }, followStamp),
        snapshotRevision: at => at === witnessedAt ? revision : null });
      workspaceDashboardGrants.set(p, { grant, sameIdentity, goalOrder, followStamp });
    } catch { /* no display grant on incomplete evidence */ }
  }

  function lookupWorkspaceGrant(p) {
    const goals = getGoalDashboard();
    const record = workspaceDashboardGrants.get(p);
    if (!record) return;
    const policy = getFollowState(p);
    if (isDisposed() || !record.sameIdentity() || !dashboardFollowPermits(p, policy)
      || (policy === 'enabled' ? getFollowStamp(p) !== record.followStamp : record.followStamp !== null)) {
      workspaceDashboardGrants.delete(p); return;
    }
    if (record.goalOrder !== null) {
      const goal = goals.monitorLifecycle(record.grant.projectId);
      if (!(goal?.state === 'active' && goal.activation?.order === record.goalOrder
        || ['completed', 'stopped', 'paused'].includes(goal?.state) && goal.terminal?.order === record.goalOrder)) return;
    }
    return record.grant;
  }

  async function renewFollowAfterStart(p, worker, runId, order) {
    const goals = getGoalDashboard();
    // The worker already has its own admission. A denial/timeout during this
    // read-only check must neither fail that admission nor nominate a candidate.
    try {
      const policy = getFollowState(p), stamp = getFollowStamp(p), meta = p.meta, main = meta.main, creator = meta.creator;
      const guard = () => {
        live(p);
        const g = goals.monitorLifecycle(meta.projectId);
        check(dashboardProjectReliable(p) && projects.get(meta.projectId) === p && p.meta === meta && meta.main === main && meta.creator === creator
          && dashboardFollowPermits(p) && getFollowState(p) === policy && getFollowStamp(p) === stamp && worker.start.runId === runId && worker.lastRun === runId && admissionCanFollow(p, worker, runId)
          && (order === null ? g === null || ['paused', 'stopped', 'completed'].includes(g?.state) : g?.state === 'active' && g.activation?.order === order), 'PROJECT_DASHBOARD_VIEW_DENIED');
        return true;
      };
      await bounded(verifyPublicationOwner(p, guard)); guard();
      if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, order);
    } catch { /* No display grant and no change to the accepted worker run. */ }
  }

  function followPolicyChanged(p, enabled) {
    const goals = getGoalDashboard();
    ownerVerificationCache.delete(p);
    dashboardHistoryPreparations.delete(p);
    if (!enabled || isClosing() || getFollowState(p) !== 'enabled') {
      if (savedFollowChoice?.project === p) { savedFollowChoice = null; savedFollowReader = null; }
      workspaceDashboardGrants.delete(p); return; // Pending/revoked: retire before any regrant.
    }
    // Explicit creator follow heals any previously fenced dashboard read slot by
    // closing its old handles and allowing the next read to allocate a fresh slot.
    resetManagedDashboardSlot(createCore, p.meta.projectId);
    // Nominate the exact consent even if the worker is still stopping. Do not
    // capture a reading basis or infer quiescence from the follow receipt.
    const stamp = getFollowStamp(p);
    if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
      savedFollowChoice = { project: p, stamp }; savedFollowReader = null;
    }
    const goal = goals.monitorLifecycle(p.meta.projectId);
    if (goal !== null && !['active', 'completed', 'paused', 'stopped'].includes(goal?.state)) return;
    const goalOrder = goal?.state === 'active' ? (goal.activation?.order ?? null)
      : ['completed', 'stopped', 'paused'].includes(goal?.state) ? (goal.terminal?.order ?? null) : null;
    if ((goal?.state === 'active' || goal?.state === 'completed') && !Number.isSafeInteger(goalOrder)) {
      if (!workersOf(p.meta).some(w => monitorWorker(p.meta.projectId, w, true).state === 'active')) return;
    }
    if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, Number.isSafeInteger(goalOrder) ? goalOrder : null);
    publisher?.notify(p.meta.projectId); // May publish only an independently witnessed current-process terminal.
  }

  function restoreSavedFollowChoice() {
    let choice = null;
    for (const p of projects.values()) {
      if (getFollowState(p) !== 'enabled') continue;
      const rev = Number.isSafeInteger(p.meta.revision) ? p.meta.revision : 0;
      if (!choice || rev > choice.rev || (rev === choice.rev && p.meta.projectId > choice.project.meta.projectId)) {
        choice = { project: p, stamp: getFollowStamp(p), rev };
      }
    }
    return choice ? { project: choice.project, stamp: choice.stamp } : null;
  }

  function savedFollowScope(p) {
    const goals = getGoalDashboard();
    const { waitingForPublication } = getWorkerObservation();
    const m = p.meta, id = m.projectId, workers = workersOf(m);
    if (p.detailsDeferred || projects.get(id) !== p || !dashboardProjectReliable(p) || !setupTaskSettled(m) || m.taskError
      || p.control || waitingForPublication.has(p)) return null;
    const goal = goals.monitorLifecycle(id);
    if (goal !== null && (goal.snapshotUnconfirmed || !['stopped', 'completed', 'paused'].includes(goal.state))) return null;
    const goalState = goal === null ? null : goals.diagnostic(id);
    if (goal !== null && (goalState?.state !== goal.state || goalState.cleanupPending !== false || goalState.error)) return null;
    const completion = goal !== null ? goals.dashboardCompletionSeal(id) : null;
    if (goal !== null && (typeof completion !== 'string' || !SHA256.test(completion))) return null;
    for (const worker of workers) {
      const state = monitorWorker(id, worker);
      if (state.state !== 'idle' || state.snapshotUnconfirmed) return null;
    }
    const runIds = workers.flatMap(worker => worker.runs);
    if ((!runIds.length && !completion) || new Set(runIds).size !== runIds.length) return null;
    const history = research.projectDashboardHistorySeal?.(id, runIds);
    if (typeof history !== 'string' || !SHA256.test(history)) return null;
    const mutations = [...p.records.values()].filter(r => CORE_MUTATIONS.has(r.operation));
    if (mutations.some(coreUnsettled)) return null;
    return json([workers.map(w => [w.workerId, w.lastRun, w.runs]), history, completion,
      goalState && [goalState.state, goalState.generation],
      mutations.map(r => [r.operationId, r.revision, r.outcome.state]).sort((a,b) => a[0].localeCompare(b[0]))]);
  }

  function getSaved() {
    const choice = savedFollowChoice, clear = () => { savedFollowReader = null; return null; };
    if (!choice || !choice.stamp || isClosing()) return clear();
    const { project: p, stamp } = choice, { projectId, creator, main } = p.meta;
    try {
      if (getFollowState(p) !== 'enabled' || getFollowStamp(p) !== stamp) return clear();
      const seal = savedFollowScope(p);
      if (seal === null) return clear();
      const writes = terminalWriteState(workspaceCoreWrites.get(p) ?? null, research.projectDashboardWriteState(projectId));
      if (writes.pending) return clear();
      if (savedFollowReader?.choice === choice && savedFollowReader.seal === seal && savedFollowReader.creator === creator
        && savedFollowReader.main === main && writes.endedAt < savedFollowReader.asOf) return savedFollowReader;
      const asOf = Date.now(); // Reading basis for current saved bytes; never a run's end time.
      if (!Number.isSafeInteger(asOf) || asOf <= writes.endedAt || asOf > 8640000000000000) return clear();
      savedFollowReader = Object.freeze({ choice, seal, creator, main, projectId, asOf,
        authorize: guard => verifyPublicationOwner(p, guard), read: makeDashboardViewReader(p, 'snapshot', undefined, stamp) });
      return savedFollowReader;
    } catch { return clear(); }
  }

  function historicalCleanupOnly(p) {
    const goals = getGoalDashboard();
    const id = p.meta.projectId, goal = goals.monitorLifecycle(id);
    // Unknown Goal/start records are not historical Worker cleanup evidence.
    if (goal !== null) {
      if (!['stopped', 'completed'].includes(goal.state) || goal.snapshotUnconfirmed || goal.terminal) return false;
      const diagnostic = goals.diagnostic(id);
      if (diagnostic?.state !== goal.state || diagnostic.cleanupPending !== false || diagnostic.error) return false;
    }
    const expected = new Map();
    for (const worker of workersOf(p.meta)) {
      if (worker.lastRun ? !['started', 'settled'].includes(worker.start.state) || worker.start.runId !== worker.lastRun
        || !worker.runs.includes(worker.lastRun) : worker.start.state !== 'idle' || worker.start.runId || worker.runs.length) return false;
      for (const runId of worker.runs) {
        if (expected.has(runId)) return false;
        expected.set(runId, worker.workerId);
      }
    }
    return research.projectDashboardHistoricalCleanup?.(id, expected) === true;
  }

  function historicalFollowChoice(ticket) {
    const { waitingForPublication } = getWorkerObservation();
    const choice = savedFollowChoice;
    if (!choice?.stamp || !archiveHealthy || isClosing() || getGoalActions()) return null;
    const p = choice.project;
    if (getFollowState(p) !== 'enabled' || getFollowStamp(p) !== choice.stamp
      || (ticket && ticket.projectId !== p.meta.projectId)) return null;
    let historical = false;
    for (const row of observeWorkspaceProjects(true)) {
      const rp = row.project;
      if (!rp || !dashboardProjectReliable(rp) || rp.control || waitingForPublication.has(rp)
        || !setupTaskSettled(rp.meta) || rp.meta.taskError || workspaceCoreWrites.get(rp)?.pending
        || [...rp.records.values()].some(r => CORE_MUTATIONS.has(r.operation) && coreUnsettled(r))) return null;
      if (row.lifecycle === 'active') return null;
      if (row.snapshot?.lifecycle === 'snapshot') {
        // The only terminal this branch may select is A's existing exact
        // publication. After restart the archive scope is the durable witness.
        if (!ticket || rp !== choice.project || row.snapshot.endedAt !== ticket.endedAt || !lookupWorkspaceGrant(rp)) return null;
      } else if (row.lifecycle === 'unknown' || row.snapshot?.lifecycle === 'unknown') {
        if (rp === choice.project || !historicalCleanupOnly(rp)) return null;
        historical = true;
      } else if (row.snapshot?.lifecycle !== 'idle' || !['idle', 'paused', 'completed'].includes(row.lifecycle)
        || terminalWriteState(null, research.projectDashboardWriteState(row.projectId)).pending) return null;
    }
    return historical ? choice : null;
  }

  // A restored project with no current-process activity can remain parked.
  // This witnesses only the local deferral policy, never settlement of its old work.
  function parkedForDashboard(p) {
    const goals = getGoalDashboard();
    const { waitingForPublication, workerRunsStartedHere } = getWorkerObservation();
    if (parkedDashboardRevisions.get(p) !== p.meta.revision || freshProjects.has(p) || p.control
      || waitingForPublication.has(p) || workspaceCoreWrites.has(p) || lookupWorkspaceGrant(p)
      || workersOf(p.meta).some(w => workerRunsStartedHere.has(w))) return false;
    const id = p.meta.projectId, goal = goals.monitorLifecycle(id);
    return goal === null || goal.state === 'unknown' && (goal.historicalDeferred === true
      || goals.diagnostic(id)?.error?.code === 'MAIN_CONTROL_HISTORY_DEFERRED');
  }

  function deferredDashboardNominee(ticket) {
    const { waitingForPublication } = getWorkerObservation();
    if (!archiveHealthy || isClosing() || getGoalActions()) return null;
    const follow = savedFollowChoice, barrier = archive.barrier();
    const p = ticket ? projects.get(ticket.projectId) : follow?.project;
    if (!p || !dashboardProjectReliable(p) || !setupTaskSettled(p.meta) || p.meta.taskError
      || p.control || waitingForPublication.has(p) || workspaceCoreWrites.get(p)?.pending
      || [...p.records.values()].some(r => CORE_MUTATIONS.has(r.operation) && coreUnsettled(r))) return null;
    const policy = getFollowState(p), stamp = getFollowStamp(p);
    if (ticket ? archive.latest() !== ticket || barrier?.state !== 'published' || barrier.endedAt !== ticket.endedAt
      || !dashboardFollowPermits(p, policy)
      : barrier || archive.latest() || !follow?.stamp || policy !== 'enabled' || stamp !== follow.stamp) return null;
    return p;
  }

  function deferredDashboardChoice(ticket) {
    const p = deferredDashboardNominee(ticket);
    if (!p) return null;
    // Do not let unrelated damaged/unknown historical projects block showing the
    // explicitly followed project; yield only to genuinely active live research.
    for (const row of observeWorkspaceProjects(true)) {
      if (row.lifecycle === 'active') return null;
      if (row.project === p) {
        if (row.snapshot?.lifecycle === 'snapshot' && (!ticket || row.snapshot.endedAt !== ticket.endedAt)) return null;
      }
    }
    return p;
  }

  const getHistoricalSaved = () => (deferHistoricalWork ? deferredDashboardChoice() : historicalFollowChoice()) ? getSaved() : null;
  function getHistoricalPublication(ticket) {
    if (deferHistoricalWork) {
      const p = deferredDashboardChoice(ticket);
      return p && savedFollowScope(p) !== null ? ticket : null;
    }
    const choice = historicalFollowChoice(ticket);
    // In addition to the archive's scope/write checks, demand the followed
    // project's own clean lifecycle, exact history and settled mutations.
    return choice && savedFollowScope(choice.project) !== null ? choice : null;
  }

  const workspaceMonitor = createWorkspaceMonitorSelection(observeWorkspaceProjects, () => monitorActivation);
  const liveDashboard = createWorkspaceDashboard({
    workspaceMonitor: createWorkspaceDashboardSelection(() => observeWorkspaceProjects(true), () => monitorActivation, lookupWorkspaceGrant),
    lookupReader: id => lookupWorkspaceGrant(projects.get(id)),
  });

  // Negative witness only: persisted project/run rows alone never create an
  // archive, grant access to Core, or authorize retrospective publication.
  function archiveScope(p) {
    const goals = getGoalDashboard();
    const m = p.meta, owner = m.creator, main = m.main;
    check(!p.detailsDeferred && dashboardProjectReliable(p) && setupTaskSettled(m) && owner?.sessionId && owner.sessionPath && (m.taskId || (isSubproject(m) && m.parentProjectId)), 'PROJECT_DASHBOARD_VIEW_CHANGED');
    const goal = goals.monitorLifecycle(m.projectId);
    const workerSet = workersOf(m).map(w => [w.workerId,w.lastRun,w.runs]);
    const history=research.projectDashboardHistorySeal?.(m.projectId,workersOf(m).flatMap(w=>w.runs));
    const completion=goal === null ? null : goals.dashboardCompletionSeal(m.projectId);
    check(typeof history === 'string' && SHA256.test(history) && (goal === null || typeof completion === 'string' && SHA256.test(completion)), 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
    const mutations = [...p.records.values()].filter(r=>CORE_MUTATIONS.has(r.operation)).map(r=>[r.operationId,r.revision,r.phase,r.outcome?.state]).sort((a,b)=>a[0].localeCompare(b[0]));
    const policy = getFollowState(p);
    check(dashboardFollowPermits(p, policy), 'PROJECT_DASHBOARD_VIEW_DENIED');
    // Byte-identical pre-opt-in scope for 0.36.3 publications; once a project
    // opts in, its new consent epoch prevents resurrection after revocation.
    return createHash('sha256').update(JSON.stringify(['workspace-publication-v1',m.projectId,m.taskId,owner.sessionId,owner.sessionPath,
      DASHBOARD_MAIN_IDENTITY.map(k=>main[k]),workerSet,mutations,history,completion,
      ...(policy === 'enabled' && getFollowArchiveStamp(p) ? ['persistent-follow',getFollowArchiveStamp(p)] : [])])).digest('hex');
  }

  function terminalOf(p) {
    const goals = getGoalDashboard();
    if (!p || !dashboardProjectReliable(p)) return null;
    const id=p.meta.projectId, goal=goals.monitorLifecycle(id), workers=workersOf(p.meta).map(w=>monitorWorker(id,w,true));
    const row=observeProjectSnapshot(goal,workers);
    return row.lifecycle === 'snapshot' ? row : null;
  }

  function capture(id) {
    const { waitingForPublication } = getWorkerObservation();
    if (!archiveHealthy || isDisposed() || !supportsManagedDashboardReads(createCore)) return null;
    const p=projects.get(id);
    if (waitingForPublication.has(p)) return null;
    const terminal=terminalOf(p), grant=terminal && lookupWorkspaceGrant(p);
    if (!grant) return null;
    const {endedAt,source,activation}=terminal, scopeSeal=archiveScope(p);
    const guard=()=>{
      if (isDisposed() || lookupWorkspaceGrant(p)!==grant || archiveScope(p)!==scopeSeal) return false;
      const latest=terminalOf(p);
      if (!latest || latest.endedAt!==endedAt || latest.source!==source || latest.activation.order!==activation.order) return false;
      const writes=terminalWriteState(workspaceCoreWrites.get(p) ?? null,research.projectDashboardWriteState(id));
      return !writes.pending && writes.endedAt < endedAt;
    };
    return {endedAt,scopeSeal,guard,authorize:checkFn=>verifyPublicationOwner(p,checkFn),
      getRevision:()=>grant.snapshotRevision(endedAt),read:grant.readSnapshot};
  }

  function publishedAllowed(ticket) {
    if (!archiveHealthy || isDisposed() || archive.latest()!==ticket) return false;
    const p=projects.get(ticket.projectId);
    if (!p || archiveScope(p)!==ticket.scopeSeal) return false;
    const writes=terminalWriteState(workspaceCoreWrites.get(p) ?? null,research.projectDashboardWriteState(ticket.projectId));
    return !writes.pending && writes.endedAt < ticket.endedAt;
  }

  async function verifyDashboardSetupTask(p, guard) {
    guard();
    if (isSubproject(p.meta) && p.meta.taskId === null && setupTaskSettled(p.meta) && !p.meta.taskError) {
      const parent = projects.get(p.meta.parentProjectId);
      check(parent && parent.meta.creator?.sessionId === p.meta.creator?.sessionId
        && parent.meta.creator?.sessionPath === p.meta.creator?.sessionPath, 'PROJECT_OWNER_DENIED');
      return verifyDashboardSetupTask(parent, guard);
    }
    const { projectId, taskId } = p.meta;
    const isTaskMissing = error => error?.code === 'NOT_FOUND' || error?.code === 'TASK_NOT_FOUND';
    const setupAlreadyConfirmed = p.meta.taskCreation === 'confirmed' && p.meta.taskSettlement === 'confirmed' && !p.meta.taskError;
    if (!Object.hasOwn(p.meta, 'setupRecovery')) {
      let raw;
      try { raw = await bounded(sdk.tasks.get(taskId)); }
      catch (error) {
        guard();
        if (setupAlreadyConfirmed && isTaskMissing(error)) return;
        throw error;
      }
      guard();
      if (raw === null && setupAlreadyConfirmed) return;
      const receipt = taskReceipt(p, raw);
      check(receipt.status === 'completed', 'PROJECT_OWNER_DENIED');
      return;
    }
    const original = originalDashboardRecoveryMain(p);
    check(original, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
    let raw;
    try { raw = await bounded(sdk.tasks.get(taskId)); }
    catch (error) {
      guard();
      if (!(setupAlreadyConfirmed && isTaskMissing(error))) throw error;
      raw = null;
    }
    guard();
    if (raw !== null) {
      const receipt = taskReceipt(p, raw);
      check(receipt.ok !== false && receipt.status === 'failed' && receipt.handlerKey === HANDLER, 'PROJECT_OWNER_DENIED');
    } else {
      check(setupAlreadyConfirmed, 'PROJECT_OWNER_DENIED');
    }
    const fence = await bounded(store.readJson(location(p, 'setup-recovery.once'))).catch(() => null); guard();
    check(originalDashboardRecoveryMain(p) === original && isDeepStrictEqual(fence, { projectId, taskId, sessionId: original.sessionId }),
      'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
  }

  const OWNER_VERIFY_TTL_MS = 30000;
  async function verifyPublicationOwner(p, guard, { allowCache = false } = {}) {
    guard();
    const { creator, main, taskId } = p.meta;
    const cacheKey = json([creator?.sessionId, creator?.sessionPath, main?.sessionId, main?.agentId, taskId, getFollowStamp(p)]);
    if (allowCache) {
      const cached = ownerVerificationCache.get(p);
      if (cached && cached.key === cacheKey && Date.now() - cached.at < OWNER_VERIFY_TTL_MS) {
        if (p.meta.setupRecovery) {
          const original = originalDashboardRecoveryMain(p);
          check(original, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
          const fence = await bounded(store.readJson(location(p, 'setup-recovery.once'))).catch(() => null); guard();
          check(originalDashboardRecoveryMain(p) === original && isDeepStrictEqual(fence, { projectId: p.meta.projectId, taskId, sessionId: original.sessionId }),
            'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
        }
        return;
      }
    }
    await verifyDashboardSetupTask(p, guard);
    check(!(await ownSessions()).some(s => s.sessionId === creator.sessionId || s.path === creator.sessionPath), 'PROJECT_OWNER_DENIED'); guard();
    const info = await readResearchSessionInfo(sdk, { sessionId: main.sessionId }, { namespace: 'home' }); guard();
    check(info.lifecycle === 'active' && ['sessionId', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId'].every(k => info[k] === main[k]), 'PROJECT_MAIN_DENIED');
    const roster = await listAgents(); guard();
    const roles = roster?.ok !== false && !roster?.error && Array.isArray(roster?.agents) ? roster.agents.filter(a => a.id === main.agentId) : [];
    check(roles.length === 1 && roles[0].deletedAt == null && roles[0].state === 'active' && roles[0].ownerPluginId === APP && roles[0].plugin?.ownerPluginId === APP
      && ['private', 'plugin_private'].includes(roles[0].visibility) && ['private', 'plugin_private'].includes(roles[0].plugin?.visibility)
      && roles[0].plugin.kind === 'role' && roles[0].plugin.roleId === 'main', 'PROJECT_MAIN_DENIED');
    ownerVerificationCache.set(p, { key: cacheKey, at: Date.now() });
  }

  function publicationSlot(slot) { return dashboardViewAdmissions.get(slot?.creatorAdmission)?.publication === true; }
  function canDrainPublication() {
    const goals = getGoalDashboard();
    try {
      if (!archiveHealthy || !publisher || damaged.size || getGoalActions() || hasPendingOperatorWork()
        || research.dashboardShutdownIdle?.() !== true || isReportsShutdownIdle() !== true) return false;
      return [...projects.values()].every(p => {
        if (!dashboardProjectReliable(p) || p.control || p.meta.scheduleId || p.setupPermit || p.nonce
          || [...p.jobs].some(job => job !== p.corePump) || [...p.coreWaiting].some(slot => !publicationSlot(slot))
          || (p.coreDraining || p.coreBusy) && !publicationSlot(p.coreSlot)) return false;
        const goal = goals.monitorLifecycle(p.meta.projectId);
        return (goal === null || ['paused', 'stopped', 'completed'].includes(goal.state) && !goal.snapshotUnconfirmed)
          && workersOf(p.meta).every(worker => {
            const state = monitorWorker(p.meta.projectId, worker);
            return state.state === 'idle' && !state.snapshotUnconfirmed;
          });
      });
    } catch { return false; }
  }

  const authorizePublished = (ticket, guard) => verifyPublicationOwner(projects.get(ticket.projectId), guard);
  const publisher = createSnapshotPublisher({
    archive,
    capture: id => {
      const candidate = capture(id);
      if (!candidate) return null;
      return {
        ...candidate,
        guard: () => (!isClosing() || drainingPublication && !isDisposed() && canDrainPublication()) && candidate.guard(),
        read(selection, guard, endedAt) {
          // Only the publisher can mark its read capability. A route, document or
          // stale caller can never present this guard to the Project Core queue.
          const internal = () => guard();
          publicationGuards.add(internal);
          return candidate.read(selection, internal, endedAt);
        },
      };
    },
  });

  const publishedDashboard = withPublishedWorkspaceDashboard({
    live: liveDashboard,
    archive,
    allowed: publishedAllowed,
    authorize: authorizePublished,
    epoch: () => monitorActivation,
    getSaved,
    getHistoricalSaved,
    getHistoricalPublication,
    readFact(projectId, selection, guard, archiveRevision) {
      const p = projects.get(projectId);
      if (!p || !dashboardFollowPermits(p)) throw failure('PROJECT_DASHBOARD_VIEW_DENIED');
      const stamp = getFollowState(p) === 'enabled' ? getFollowStamp(p) : null;
      return makeDashboardViewReader(p, 'active', undefined, stamp, archiveRevision)(selection, guard);
    },
    liveOwnerCheck(cur) {
      if (cur?.state !== 'active' && cur?.state !== 'snapshot') return null;
      const p = projects.get(cur.projectId), record = workspaceDashboardGrants.get(p);
      return record?.followStamp ? guard => verifyPublicationOwner(p, guard, { allowCache: cur.state === 'active' || cur.state === 'snapshot' }) : null;
    },
  });

  const DASHBOARD_PREPARE_RETRY_MS = 15000;
  async function prepareDashboardCurrent(guard) {
    const goals = getGoalDashboard();
    const { historicalRunRefs } = getWorkerObservation();
    if (guard() !== true) return;
    const ticket = archive.latest(), p = deferredDashboardChoice(ticket);
    if (!p || savedFollowScope(p) !== null) return;
    const { projectId } = p.meta, expected = historicalRunRefs(p), stamp = getFollowStamp(p), revision = p.meta.revision;
    const key = json([revision, stamp, expected]), epoch = monitorActivation;
    const exact = () => {
      check(guard() === true && monitorActivation === epoch && p.meta.revision === revision && getFollowStamp(p) === stamp
        && deferredDashboardNominee(ticket) === p && json(historicalRunRefs(p)) === json(expected), 'PROJECT_DASHBOARD_VIEW_CHANGED');
      return true;
    };
    let entry = dashboardHistoryPreparations.get(p);
    if (entry?.key === key && (!entry.failedAt || Date.now() - entry.failedAt < DASHBOARD_PREPARE_RETRY_MS)) { await entry.job; return; }
    await verifyPublicationOwner(p, exact); exact();
    entry = dashboardHistoryPreparations.get(p);
    if (entry?.key === key && (!entry.failedAt || Date.now() - entry.failedAt < DASHBOARD_PREPARE_RETRY_MS)) { await entry.job; return; }
    if (entry?.pending) return; // A changed scope never joins or replaces an in-flight preparation.
    entry = { key, pending: true, failedAt: 0, job: null };
    dashboardHistoryPreparations.set(p, entry);
    entry.job = Promise.resolve().then(async () => {
      exact();
      await ensureProjectDetails(p);
      exact();
      await goals.prepareProject(projectId); // Local scoped load only; never runs alarm recovery.
      exact();
      await research.prepareProjectHistory(projectId, expected, exact, { fresh: freshProjects.has(p) });
      exact();
    }).catch(() => {
      if (dashboardHistoryPreparations.get(p) === entry) {
        // Immediate retry if caller closed/aborted; short cooldown on real failure so
        // rapid polls don't hammer disk while transient or pre-reconcile failures still self-heal.
        if (guard() !== true) dashboardHistoryPreparations.delete(p);
        else entry.failedAt = Date.now();
      }
    }).finally(() => { entry.pending = false; });
    await entry.job;
  }

  const baseWorkspaceDashboard = deferHistoricalWork ? Object.freeze({
    async current(guard) {
      try { await prepareDashboardCurrent(guard); }
      catch { return { state: 'unavailable' }; }
      return publishedDashboard.current(guard);
    },
    read: publishedDashboard.read, // A business request never loads absent historical scope.
  }) : publishedDashboard;

  function invalidateDashboardProjectAvailability(projectId = null) {
    if (projectId) dashboardDiskAvailability.delete(projectId);
    else dashboardDiskAvailability.clear();
    dashboardHostSnapshot = null;
  }
  function isDashboardHostSnapshotFresh() {
    return !!dashboardHostSnapshot && (Date.now() - dashboardHostSnapshot.at) < DASHBOARD_AVAILABILITY_TTL_MS;
  }
  function isDashboardProjectPresentOnDisk(p, { force = false } = {}) {
    const projectId = p?.meta?.projectId;
    if (!projectId) return false;
    const now = Date.now();
    const cached = !force ? dashboardDiskAvailability.get(projectId) : null;
    if (cached && (now - cached.at) < DASHBOARD_AVAILABILITY_TTL_MS) return cached.ok;
    let ok = true;
    try {
      const metaStat = lstatSync(store.absolute(`${BASE}/${projectId}/project.json`));
      const sharedStat = lstatSync(store.absolute(`context/projects/${projectId}/shared`));
      ok = metaStat.isFile() && sharedStat.isDirectory();
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') ok = false;
    }
    dashboardDiskAvailability.set(projectId, { at: now, ok });
    return ok;
  }
  async function refreshDashboardHostSnapshot({ force = false } = {}) {
    if (isClosing() || isDisposed()) return dashboardHostSnapshot;
    if (!force && isDashboardHostSnapshotFresh()) return dashboardHostSnapshot;
    if (!force && dashboardHostSnapshotInflight) return dashboardHostSnapshotInflight;
    const job = (async () => {
      const [sessionsResult, agentsResult] = await Promise.all([
        ownSessions().catch(() => null),
        listAgents().catch(() => null),
      ]);
      const activeSessionIds = Array.isArray(sessionsResult)
        ? new Set(sessionsResult.filter(r => r.lifecycle === 'active' && typeof r.sessionId === 'string').map(r => r.sessionId))
        : (dashboardHostSnapshot?.activeSessionIds ?? null);
      const activeAgentIds = agentsResult?.ok !== false && !agentsResult?.error && Array.isArray(agentsResult?.agents)
        ? new Set(agentsResult.agents.filter(a => a && a.deletedAt == null && a.state === 'active' && typeof a.id === 'string').map(a => a.id))
        : (dashboardHostSnapshot?.activeAgentIds ?? null);
      dashboardHostSnapshot = { at: Date.now(), activeSessionIds, activeAgentIds };
      return dashboardHostSnapshot;
    })();
    dashboardHostSnapshotInflight = job;
    job.finally(() => { if (dashboardHostSnapshotInflight === job) dashboardHostSnapshotInflight = null; }).catch(() => {});
    return job;
  }
  function isDashboardProjectAvailable(p, { forceDisk = false } = {}) {
    if (!p || !isDashboardProjectPresentOnDisk(p, { force: forceDisk })) return false;
    const main = p.meta?.main;
    if (dashboardHostSnapshot?.activeSessionIds instanceof Set && typeof main?.sessionId === 'string' && main.sessionId) {
      if (!dashboardHostSnapshot.activeSessionIds.has(main.sessionId)) return false;
    }
    if (dashboardHostSnapshot?.activeAgentIds instanceof Set && typeof main?.agentId === 'string' && main.agentId) {
      if (!dashboardHostSnapshot.activeAgentIds.has(main.agentId)) return false;
    }
    return true;
  }
  function dashboardCatalogDescriptor(p, { checkAvailable = true, forceDisk = false } = {}) {
    const goals = getGoalDashboard();
    const m = p.meta;
    const sub = isSubproject(m);
    const hiddenFromPrimary = isHiddenFromPrimaryDashboard(m);
    const superseded = isProjectSuperseded(m);
    const staging = m?.lifecycle === 'staging';
    const reliable = !(!sub && hiddenFromPrimary) && dashboardProjectReliable(p);
    const childEligible = reliable && (!checkAvailable || isDashboardProjectAvailable(p, { forceDisk }));
    const rootEligible = childEligible && dashboardFollowPermits(p);
    const g = goals?.peekState(m.projectId);
    const liveProject = (sub ? childEligible : rootEligible) ? subprojectIsLive(p) : false;
    const lifecycle = liveProject && !sub ? goals?.monitorLifecycle(m.projectId) : null;
    return {
      projectId: m.projectId,
      title: m.title ?? null,
      isSubproject: sub,
      parentProjectId: m.parentProjectId ?? null,
      parentSubgoalId: m.parentSubgoalId ?? null,
      subgoalTitle: m.subprojectMeta?.subgoalTitle ?? null,
      subprojectCreatedAt: m.subprojectMeta?.createdAt ?? 0,
      hiddenFromPrimary,
      superseded,
      staging,
      rootEligible,
      childEligible,
      live: liveProject,
      goalState: g?.state ?? null,
      goalActivationOrder: Number.isSafeInteger(lifecycle?.activation?.order) ? lifecycle.activation.order : 0,
      goalUpdatedAt: g?.updatedAt ?? null,
      goalCompletedAt: g?.completion?.at ?? null,
      updatedAt: m.updatedAt ?? null,
      createdAt: m.createdAt ?? null,
      isForkedOrNextGen: Boolean(m.derivedFrom) || (Number.isInteger(m.workspaceGeneration) && m.workspaceGeneration >= 2),
    };
  }
  function dashboardCatalogDescriptors() {
    const map = new Map();
    for (const p of projects.values()) map.set(p.meta.projectId, dashboardCatalogDescriptor(p));
    return map;
  }
  async function prepareDeferredGoalsForCatalog() {
    const goals = getGoalDashboard();
    if (!deferHistoricalWork || isClosing() || isDisposed()) return;
    for (const p of projects.values()) {
      if (isHiddenFromPrimaryDashboard(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectPresentOnDisk(p)) continue;
      if (goals?.peekState(p.meta.projectId)?.historicalDeferred === true) {
        await goals.prepareProject(p.meta.projectId).catch(() => {});
      }
    }
  }
  function isIdleForkedDashboardCandidate(p) {
    if (!p) return false;
    return isIdleForkedDashboardItem(dashboardCatalogDescriptor(p, { checkAvailable: false }));
  }
  function dashboardCatalogResultFor(primaryRootId, selectedProjectId = null, descriptors = dashboardCatalogDescriptors()) {
    const result = buildDashboardCatalog(descriptors, primaryRootId, selectedProjectId);
    const catalog = result.projectIds.map(id => projects.get(id)).filter(Boolean);
    return { ...result, catalog };
  }
  function dashboardCatalogFor(primaryRootId, selectedProjectId = null) {
    return dashboardCatalogResultFor(primaryRootId, selectedProjectId).catalog;
  }
  function subprojectIsLive(p) {
    const goals = getGoalDashboard();
    const goalState = goals?.peekState(p.meta.projectId)?.state;
    if (goalState === 'active') return true;
    return workersOf(p.meta).some(w => monitorWorker(p.meta.projectId, w, true).state === 'active');
  }
  function rootOfProject(p) {
    if (!p) return null;
    return isSubproject(p.meta) ? (projects.get(p.meta.parentProjectId) || p) : p;
  }
  function hasCatalogFallbackCandidates() {
    const goals = getGoalDashboard();
    if (isClosing() || isDisposed()) return false;
    for (const p of projects.values()) {
      if (isHiddenFromPrimaryDashboard(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectPresentOnDisk(p)) continue;
      const g = goals?.peekState(p.meta.projectId);
      if ((deferHistoricalWork && g?.historicalDeferred === true)
        || g?.state === 'completed'
        || PAUSED_DASHBOARD_STATES.has(g?.state)
        || isIdleForkedDashboardCandidate(p)) {
        return true;
      }
    }
    return false;
  }
  function lineageCandidateDescriptor(p, historyEligible = false) {
    const sub = isSubproject(p.meta);
    const norm = sub ? null : normalizeProjectLineage(p.meta, { projectId: p.meta.projectId });
    return {
      projectId: p.meta.projectId,
      isSubproject: sub,
      staging: p.meta?.lifecycle === 'staging',
      historyEligible,
      goalLineageId: norm?.goalLineageId ?? null,
      derivedSourceProjectId: norm?.derivedFrom?.sourceProjectId ?? null,
    };
  }
  function isHistoricalOrDerivedViewable(candidate, catalog, selectedProjectId = null) {
    if (!candidate || candidate.meta?.lifecycle === 'staging' || isSubproject(candidate.meta)) return false;
    if (!dashboardProjectReliable(candidate) || !dashboardFollowPermits(candidate) || !isDashboardProjectAvailable(candidate, { forceDisk: true })) {
      return false;
    }
    const selProj = selectedProjectId ? projects.get(selectedProjectId) : null;
    return isHistoricalOrDerivedCandidateViewable(
      lineageCandidateDescriptor(candidate, true),
      catalog.map(item => lineageCandidateDescriptor(item)),
      selProj ? lineageCandidateDescriptor(selProj) : null,
    );
  }

  const workspaceDashboard = Object.freeze({
    current(guard, surfaceKey = 'default') {
      const goals = getGoalDashboard();
      const resolveWith = async baseCurrent => {
        if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
        const baseRawReadable = ['active', 'snapshot', 'saved'].includes(baseCurrent?.state);
        const baseProj = baseRawReadable && baseCurrent?.projectId ? projects.get(baseCurrent.projectId) : null;
        const baseReadable = baseRawReadable && (!baseProj || !isHiddenFromPrimaryDashboard(baseProj.meta));
        const pendingArchiveBlocked = baseCurrent?.state === 'unavailable' && !archive.latest() && archive.barrier?.()?.state === 'pending';
        const catalogRecoverable = baseCurrent?.state === 'unavailable' && hasCatalogFallbackCandidates();
        if (!baseRawReadable && baseCurrent?.state !== 'idle' && !pendingArchiveBlocked && !catalogRecoverable) {
          dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return baseCurrent;
        }
        await prepareDeferredGoalsForCatalog();
        if (guard() !== true) return { state: 'unavailable' };
        const hasAnyViewableRoot = baseReadable
          || [...projects.values()].some(p => !isHiddenFromPrimaryDashboard(p.meta) && dashboardProjectReliable(p) && dashboardFollowPermits(p)
            && isDashboardProjectPresentOnDisk(p)
            && (goals?.peekState(p.meta.projectId)?.state === 'completed'
              || PAUSED_DASHBOARD_STATES.has(goals?.peekState(p.meta.projectId)?.state)
              || isIdleForkedDashboardCandidate(p)));
        if (hasAnyViewableRoot && projects.size > 0) {
          await refreshDashboardHostSnapshot();
          if (guard() !== true) return { state: 'unavailable' };
        }
        const selected = dashboardSurfaceSelections.get(surfaceKey);
        const descriptors = dashboardCatalogDescriptors();
        let defaultRootId = baseReadable ? rootOfProject(projects.get(baseCurrent.projectId))?.meta.projectId ?? baseCurrent.projectId : null;
        if (!baseReadable) {
          defaultRootId = selectDefaultFallbackRootId(descriptors, savedFollowChoice?.project?.meta?.projectId ?? null);
          if (!defaultRootId) {
            dashboardSurfaceSelections.delete(surfaceKey);
            dashboardSubprojectScopes.delete(surfaceKey);
            return baseCurrent;
          }
        }
        const { catalog, entries: projectList } = dashboardCatalogResultFor(defaultRootId, selected?.projectId ?? null, descriptors);
        const chosen = selected?.projectId
          ? (catalog.find(p => p.meta.projectId === selected.projectId)
            || (() => {
              const cand = projects.get(selected.projectId);
              return isHistoricalOrDerivedViewable(cand, catalog) ? cand : null;
            })())
          : (!baseReadable ? projects.get(defaultRootId) : null);
        if (baseReadable && (!chosen || chosen.meta.projectId === baseCurrent.projectId)) {
          if (selected && !chosen) dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return projectList ? Object.freeze({ ...baseCurrent, projects: projectList }) : baseCurrent;
        }
        const target = chosen || projects.get(defaultRootId);
        if (!target || !dashboardProjectReliable(target) || !dashboardFollowPermits(target) || !isDashboardProjectAvailable(target)) {
          dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return baseCurrent;
        }
        if (target.detailsDeferred) await ensureProjectDetails(target).catch(() => {});
        if (deferHistoricalWork && goals?.peekState(target.meta.projectId)?.historicalDeferred === true) {
          await goals.prepareProject(target.meta.projectId).catch(() => {});
        }
        if (guard() !== true) return { state: 'unavailable' };
        const liveTarget = subprojectIsLive(target);
        let scoped = dashboardSubprojectScopes.get(surfaceKey);
        if (!scoped || scoped.projectId !== target.meta.projectId || scoped.live !== liveTarget) {
          scoped = {
            rootId: rootOfProject(target)?.meta.projectId ?? target.meta.projectId,
            projectId: target.meta.projectId,
            live: liveTarget,
            generation: randomUUID(),
            asOf: Date.now(),
            read: makeDashboardViewReader(target, 'active', undefined, null),
          };
          dashboardSubprojectScopes.set(surfaceKey, scoped);
        }
        return Object.freeze({
          state: liveTarget ? 'active' : 'saved',
          projectId: target.meta.projectId,
          generation: scoped.generation,
          ...(liveTarget ? {} : { asOf: scoped.asOf }),
          ...(projectList ? { projects: projectList } : {}),
        });
      };
      const finish = baseCurrent => {
        // Preserve synchronous return on simple idle/unavailable when no deferred/completed/paused goals exist.
        const baseRawReadable = ['active', 'snapshot', 'saved'].includes(baseCurrent?.state);
        const baseProj = baseRawReadable && baseCurrent?.projectId ? projects.get(baseCurrent.projectId) : null;
        const baseReadable = baseRawReadable && (!baseProj || !isHiddenFromPrimaryDashboard(baseProj.meta));
        const pendingArchiveBlocked = baseCurrent?.state === 'unavailable' && !archive.latest() && archive.barrier?.()?.state === 'pending';
        const catalogRecoverable = baseCurrent?.state === 'unavailable' && hasCatalogFallbackCandidates();
        if (!baseRawReadable && !pendingArchiveBlocked && !catalogRecoverable && baseCurrent?.state !== 'idle') {
          dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return baseCurrent;
        }
        const hasDeferredGoal = deferHistoricalWork && [...projects.values()].some(
          p => !isSubproject(p.meta) && dashboardProjectReliable(p) && dashboardFollowPermits(p)
            && isDashboardProjectPresentOnDisk(p) && goals?.peekState(p.meta.projectId)?.historicalDeferred === true,
        );
        if (!hasDeferredGoal && !baseReadable) {
          const descriptors = dashboardCatalogDescriptors();
          if (selectDefaultSelectRootId(descriptors) === null) {
            dashboardSurfaceSelections.delete(surfaceKey);
            dashboardSubprojectScopes.delete(surfaceKey);
            return baseCurrent;
          }
        }
        if (!hasDeferredGoal && baseReadable && (projects.size <= 1 || isDashboardHostSnapshotFresh())) {
          const descriptors = dashboardCatalogDescriptors();
          const selected = dashboardSurfaceSelections.get(surfaceKey);
          const defaultRootId = rootOfProject(projects.get(baseCurrent.projectId))?.meta.projectId ?? baseCurrent.projectId;
          const { catalog, entries: projectList } = dashboardCatalogResultFor(defaultRootId, selected?.projectId ?? null, descriptors);
          const chosen = selected?.projectId
            ? (catalog.find(p => p.meta.projectId === selected.projectId)
              || (() => {
                const cand = projects.get(selected.projectId);
                return isHistoricalOrDerivedViewable(cand, catalog) ? cand : null;
              })())
            : null;
          if (!chosen || chosen.meta.projectId === baseCurrent.projectId) {
            if (selected && !chosen) dashboardSurfaceSelections.delete(surfaceKey);
            dashboardSubprojectScopes.delete(surfaceKey);
            if (!projectList) return baseCurrent;
            return Object.freeze({ ...baseCurrent, projects: projectList });
          }
        }
        return resolveWith(baseCurrent);
      };
      const raw = baseWorkspaceDashboard.current(guard);
      return raw && typeof raw.then === 'function' ? raw.then(finish) : finish(raw);
    },
    async select(targetProjectId, guard, surfaceKey = 'default') {
      const goals = getGoalDashboard();
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const baseCurrent = await baseWorkspaceDashboard.current(guard);
      const baseRawReadable = ['active', 'snapshot', 'saved'].includes(baseCurrent?.state);
      const baseProj = baseRawReadable && baseCurrent?.projectId ? projects.get(baseCurrent.projectId) : null;
      const baseReadable = baseRawReadable && (!baseProj || !isHiddenFromPrimaryDashboard(baseProj.meta));
      const pendingArchiveBlocked = baseCurrent?.state === 'unavailable' && !archive.latest() && archive.barrier?.()?.state === 'pending';
      const catalogRecoverable = baseCurrent?.state === 'unavailable' && hasCatalogFallbackCandidates();
      if (guard() !== true || (!baseRawReadable && baseCurrent?.state !== 'idle' && !pendingArchiveBlocked && !catalogRecoverable)) {
        return { state: 'unavailable' };
      }
      await prepareDeferredGoalsForCatalog();
      await refreshDashboardHostSnapshot({ force: true });
      if (guard() !== true) return { state: 'unavailable' };
      const descriptors = dashboardCatalogDescriptors();
      const defaultRootId = baseReadable
        ? (rootOfProject(projects.get(baseCurrent.projectId))?.meta.projectId ?? baseCurrent.projectId)
        : selectDefaultSelectRootId(descriptors);
      const selected = dashboardSurfaceSelections.get(surfaceKey);
      const { catalog } = dashboardCatalogResultFor(defaultRootId, selected?.projectId ?? null, descriptors);
      let target = catalog.find(p => p.meta.projectId === targetProjectId) || null;
      if (!target) {
        // Allow selecting a subproject of any catalog root, OR a read-only historical generation / derived source.
        const candidate = projects.get(targetProjectId);
        if (candidate && isSubproject(candidate.meta) && dashboardProjectReliable(candidate)
          && isDashboardProjectAvailable(candidate, { forceDisk: true })
          && catalog.some(r => !isSubproject(r.meta) && r.meta.projectId === candidate.meta.parentProjectId)) {
          target = candidate;
        } else if (isHistoricalOrDerivedViewable(candidate, catalog, selected?.projectId ?? null)) {
          target = candidate;
        }
      }
      if (!target) {
        // If target existed in projects but was cleared on disk or in Host, return unavailable (409)
        // without corrupting the current surface selection.
        const known = projects.get(targetProjectId);
        if (known && !isDashboardProjectAvailable(known, { forceDisk: true })) return { state: 'unavailable' };
        return { state: 'forbidden' };
      }
      if (!isDashboardProjectAvailable(target, { forceDisk: true })) {
        invalidateDashboardProjectAvailability(target.meta.projectId);
        return { state: 'unavailable' };
      }
      if (baseReadable && target.meta.projectId === baseCurrent.projectId) {
        dashboardSurfaceSelections.delete(surfaceKey);
        dashboardSubprojectScopes.delete(surfaceKey);
      } else {
        if (target.detailsDeferred) await ensureProjectDetails(target).catch(() => {});
        if (deferHistoricalWork) await goals.prepareProject(target.meta.projectId).catch(() => {});
        if (guard() !== true) return { state: 'unavailable' };
        const rootId = rootOfProject(target)?.meta.projectId ?? target.meta.projectId;
        dashboardSurfaceSelections.set(surfaceKey, { rootId, projectId: target.meta.projectId });
        dashboardSubprojectScopes.delete(surfaceKey);
      }
      resetManagedDashboardSlot(createCore, target.meta.projectId);
      return workspaceDashboard.current(guard, surfaceKey);
    },
    async read(selection, generation, guard, surfaceKey = 'default') {
      const scoped = dashboardSubprojectScopes.get(surfaceKey);
      if (scoped && scoped.generation === generation) {
        try {
          if (isClosing() || isDisposed() || guard() !== true) return { state: 'unavailable' };
          const target = projects.get(scoped.projectId);
          if (!target || !dashboardProjectReliable(target) || !dashboardFollowPermits(target)
            || !isDashboardProjectAvailable(target) || subprojectIsLive(target) !== scoped.live) {
            dashboardSubprojectScopes.delete(surfaceKey);
            return { state: 'unavailable' };
          }
          return await scoped.read(selection, guard);
        } catch (error) {
          if (error === workspaceProjectBusy) return workspaceProjectBusy;
          const capacity = workspaceIpcCapacityRefusal(error);
          if (capacity && !isClosing() && !isDisposed() && guard() === true && dashboardSubprojectScopes.get(surfaceKey) === scoped) {
            const target = projects.get(scoped.projectId);
            if (target && dashboardProjectReliable(target) && dashboardFollowPermits(target)
              && isDashboardProjectAvailable(target) && subprojectIsLive(target) === scoped.live) return capacity;
          }
          const errCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
          if (errCode !== 'WORKSPACE_MONITOR_UNAVAILABLE' && errCode !== 'PROJECT_DASHBOARD_VIEW_DENIED') {
            console.warn(`[hana-math:dashboard] scoped read unavailable (${scoped.projectId}): ${errCode}`);
          }
          const target = projects.get(scoped.projectId);
          if (!target || !isDashboardProjectPresentOnDisk(target, { force: true })
            || errCode === 'PROJECT_MAIN_DENIED' || errCode === 'PROJECT_OWNER_DENIED') {
            invalidateDashboardProjectAvailability(scoped.projectId);
            dashboardSurfaceSelections.delete(surfaceKey);
            dashboardSubprojectScopes.delete(surfaceKey);
          }
          return { state: 'unavailable' };
        }
      }
      return baseWorkspaceDashboard.read(selection, generation, guard);
    },
    async listProofArtifacts(guard, surfaceKey = 'default', filters = {}) {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofArtifacts.list({ projectId: cur.projectId, ...filters });
      return guard() === true ? publicProofResult(result) : { state: 'unavailable' };
    },
    async getProofArtifact(artifactId, guard, surfaceKey = 'default') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofArtifacts.get({ projectId: cur.projectId, artifactId });
      return guard() === true ? publicProofResult(result) : { state: 'unavailable' };
    },
    async extractProofArtifact(input, guard, surfaceKey = 'default') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofArtifacts.extract({ ...input, projectId: cur.projectId, createdBy: 'dashboard-user' });
      return guard() === true ? publicProofResult(result) : { state: 'unavailable' };
    },
    async restoreProofArtifact(artifactId, guard, surfaceKey = 'default', target = 'auto') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofArtifacts.restore({ projectId: cur.projectId, artifactId, actor: 'dashboard-user', target });
      return guard() === true ? publicProofResult(result) : { state: 'unavailable' };
    },
    async getProofRefinementState(guard, surfaceKey = 'default') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.getProjectRefinementOverview({ projectId: cur.projectId });
      const projected = await publicDashboardRefinement(cur.projectId, result);
      return guard() === true ? projected : { state: 'unavailable' };
    },
    async createRefinementBranch(input, guard, surfaceKey = 'default') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.createBranch({
        projectId: cur.projectId,
        baseArtifactId: input.baseArtifactId,
        name: input.name,
        objective: input.objective,
        createdBy: 'dashboard-user',
      });
      return guard() === true ? publicProofResult(result) : { state: 'unavailable' };
    },
    async createRefinementTask(input, guard, surfaceKey = 'default') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.createTask({
        projectId: cur.projectId,
        branchId: input.branchId,
        type: input.type,
        objective: input.objective,
        scope: input.constraints ?? input.scope ?? {},
        budget: input.taskBudget ?? input.budget ?? {},
        createdBy: 'dashboard-user',
      });
      const projected = await publicDashboardRefinement(cur.projectId, result);
      return guard() === true ? projected : { state: 'unavailable' };
    },
    async decideRefinementTask(taskId, input, guard, surfaceKey = 'default') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.applyUserDecision({
        projectId: cur.projectId,
        taskId,
        decision: input.decision,
        confirmed: input.confirmed === true,
        expectedReviewId: input.expectedReviewId ?? null,
        expectedReviewDigest: input.expectedReviewDigest ?? null,
        promoteCanonical: typeof input.promoteCanonical === 'boolean' ? input.promoteCanonical : null,
        reason: input.reason ?? null,
        actor: 'dashboard-user',
      });
      const projected = await publicDashboardRefinement(cur.projectId, result);
      return guard() === true ? projected : { state: 'unavailable' };
    },
    async resolveRefinementError(branchId, input, guard, surfaceKey = 'default') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.resolveOriginalProofError({
        projectId: cur.projectId,
        branchId,
        outcome: input.outcome,
        reason: input.reason ?? null,
        confirmRevoke: input.confirmRevoke === true,
        actor: 'dashboard-user',
      });
      return guard() === true ? publicProofResult(result) : { state: 'unavailable' };
    },
    async getProjectLineage(guard, surfaceKey = 'default') {
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const p = projects.get(cur.projectId);
      if (!p) return { state: 'unavailable' };
      const norm = normalizeProjectLineage(p.meta, { projectId: p.meta.projectId });
      const catalog = dashboardCatalogFor(cur.projectId, cur.projectId);
      let activeProjectId = p.meta.projectId;
      let activeWorkspaceGeneration = norm.workspaceGeneration ?? 1;
      const historicalGenerations = [];

      if (norm.projectKind === 'primary' && norm.goalLineageId) {
        const rec = await lineages.read(norm.goalLineageId).catch(() => null);
        if (guard() !== true) return { state: 'unavailable' };
        if (rec) {
          activeProjectId = rec.activeProjectId || activeProjectId;
          activeWorkspaceGeneration = Number.isInteger(rec.activeWorkspaceGeneration)
            ? rec.activeWorkspaceGeneration
            : activeWorkspaceGeneration;
          for (const g of rec.generations || []) {
            if (!g || g.projectId === activeProjectId) continue;
            const hist = projects.get(g.projectId);
            const selectable = Boolean(hist && isHistoricalOrDerivedViewable(hist, catalog));
            historicalGenerations.push({
              projectId: g.projectId,
              workspaceGeneration: g.workspaceGeneration,
              title: typeof hist?.meta?.title === 'string' && hist.meta.title.trim() ? hist.meta.title.trim() : null,
              lifecycle: hist?.meta?.lifecycle || g.status || 'superseded',
              status: g.status || 'superseded',
              sourceArtifactId: g.sourceArtifactId ?? null,
              selectable,
            });
          }
          historicalGenerations.sort((a, b) => (b.workspaceGeneration - a.workspaceGeneration));
        }
      }

      let derivedFrom = null;
      if (norm.derivedFrom && typeof norm.derivedFrom.sourceProjectId === 'string') {
        const srcProj = projects.get(norm.derivedFrom.sourceProjectId);
        let sourceArtifactTitle = null;
        let sourceArtifactDisplayVersion = null;
        if (norm.derivedFrom.sourceArtifactId) {
          try {
            const art = await proofArtifacts.get({
              projectId: norm.derivedFrom.sourceProjectId,
              artifactId: norm.derivedFrom.sourceArtifactId,
              refreshValidity: false,
            });
            sourceArtifactTitle = typeof art?.artifact?.title === 'string' ? art.artifact.title : null;
            sourceArtifactDisplayVersion = typeof art?.artifact?.displayVersion === 'string' ? art.artifact.displayVersion : null;
          } catch { /* optional display enrichment */ }
        }
        if (guard() !== true) return { state: 'unavailable' };
        const sourceSelectable = Boolean(
          srcProj && (
            catalog.some(item => item.meta.projectId === srcProj.meta.projectId)
            || isHistoricalOrDerivedViewable(srcProj, catalog)
          ),
        );
        derivedFrom = {
          sourceProjectId: norm.derivedFrom.sourceProjectId,
          sourceProjectTitle: typeof srcProj?.meta?.title === 'string' && srcProj.meta.title.trim() ? srcProj.meta.title.trim() : null,
          sourceArtifactId: norm.derivedFrom.sourceArtifactId ?? null,
          sourceArtifactTitle,
          sourceArtifactDisplayVersion,
          mode: norm.derivedFrom.mode ?? null,
          sourceSelectable,
        };
      }

      const seedReviewAlerts = await readSeedReviewAlerts(dataDir, p.meta.projectId).catch(() => ({
        projectId: p.meta.projectId, count: 0, pendingCount: 0, alerts: [],
      }));
      if (guard() !== true) return { state: 'unavailable' };

      return {
        projectId: p.meta.projectId,
        title: typeof p.meta.title === 'string' && p.meta.title.trim() ? p.meta.title.trim() : null,
        projectKind: norm.projectKind,
        lifecycle: norm.lifecycle,
        isSuperseded: isProjectSuperseded(p.meta),
        goalLineageId: norm.goalLineageId ?? null,
        workspaceGeneration: norm.workspaceGeneration ?? null,
        activeProjectId,
        activeWorkspaceGeneration,
        historicalGenerations,
        derivedFrom,
        seedReviewAlerts: {
          count: seedReviewAlerts.count,
          pendingCount: seedReviewAlerts.pendingCount,
          alerts: (seedReviewAlerts.alerts || []).slice(-20).map((a) => ({
            alertId: a.alertId,
            sourceFactId: a.sourceFactId,
            reporterProjectId: a.reporterProjectId,
            reporterProjectTitle: a.reporterProjectTitle ?? null,
            reason: a.reason,
            evidenceSummary: a.evidenceSummary ?? null,
            sourceFactStatus: a.sourceFactStatus,
            reviewStatus: a.reviewStatus,
            createdAt: a.createdAt,
          })),
        },
      };
    },
  });

  function activateAfterLoad() {
    const goals = getGoalDashboard();
    if (deferHistoricalWork) {
      for (const p of projects.values()) parkedDashboardRevisions.set(p, p.meta.revision);
    }
    if (archiveHealthy && typeof research.subscribeProjectDashboardTerminal === 'function') {
      offTerminal = research.subscribeProjectDashboardTerminal(publisher.notify);
    }
    if (archiveHealthy && typeof research.subscribeProjectWorkerSettlement === 'function') {
      offWorkerSettlement = research.subscribeProjectWorkerSettlement(id => {
        goals.refreshDashboardTerminal(id);
        // Stopping never emits a normal finished-run event. Only a witnessed,
        // clean round boundary can wake the unmanaged project's publisher here.
        const p = projects.get(id);
        if (p && dashboardProjectReliable(p) && goals.monitorLifecycle(id) === null
          && workersOf(p.meta).some(worker => monitorWorker(id, worker, true).gracefulRound === true)) publisher.notify(id);
      });
    }
    savedFollowChoice = restoreSavedFollowChoice(); // No live grant or Core read on restore.
  }

  async function syncGoalActiveDashboard(p, result, ctx, action) {
    const goals = getGoalDashboard();
    try {
      const activation = goals.monitorLifecycle(result.projectId)?.activation?.order;
      const current = goals.diagnostic(result.projectId);
      if (p && Number.isSafeInteger(activation) && activation > 0 && current?.generation === result.generation
        && ['sessionId', 'agentId', 'cwd', 'kind'].every(k => p.meta.main?.[k] === result.main?.[k])
        && ctx.document == null && ctx.principal?.kind !== 'app' && ctx.sessionPath !== p.meta.main?.sessionPath) {
        if (getFollowState(p) === 'absent' && !(action === 'resume' && result.sendInFlight)) {
          try { await track(p, followConsent.set(p, true, ctx)); } catch { /* fall back to in-memory active grant */ }
        } else if (getFollowState(p) === 'enabled') {
          const stamp = getFollowStamp(p);
          if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
            savedFollowChoice = { project: p, stamp }; savedFollowReader = null;
          }
        }
        resetManagedDashboardSlot(createCore, p.meta.projectId);
        invalidateDashboardProjectAvailability(p.meta.projectId);
        if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, activation);
      }
    } catch { /* the successful Goal result is independent of display */ }
  }

  function syncMainGoalResumeDashboard(p, result) {
    const goals = getGoalDashboard();
    try {
      const activation = goals.monitorLifecycle(result.projectId)?.activation?.order;
      const current = goals.diagnostic(result.projectId);
      if (Number.isSafeInteger(activation) && activation > 0 && current?.generation === result.generation
        && ['sessionId', 'agentId', 'cwd', 'kind'].every(k => p.meta.main?.[k] === result.main?.[k])
        && dashboardFollowPermits(p)) {
        if (getFollowState(p) === 'enabled') {
          const stamp = getFollowStamp(p);
          if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
            savedFollowChoice = { project: p, stamp }; savedFollowReader = null;
          }
        }
        resetManagedDashboardSlot(createCore, p.meta.projectId);
        invalidateDashboardProjectAvailability(p.meta.projectId);
        if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, activation);
      }
    } catch { /* the successful Goal result is independent of display */ }
  }

  function syncMainGoalCompleteDashboard(p, result) {
    const goals = getGoalDashboard();
    try {
      if (dashboardFollowPermits(p)) {
        if (getFollowState(p) === 'enabled') {
          const stamp = getFollowStamp(p);
          if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
            savedFollowChoice = { project: p, stamp }; savedFollowReader = null;
          }
        }
        resetManagedDashboardSlot(createCore, p.meta.projectId);
        invalidateDashboardProjectAvailability(p.meta.projectId);
        const terminalOrder = goals.monitorLifecycle(result.projectId)?.terminal?.order;
        if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, Number.isSafeInteger(terminalOrder) ? terminalOrder : null);
        publisher?.notify(p.meta.projectId);
      }
    } catch { /* the successful Goal result is independent of display */ }
  }

  async function drainPublication() {
    if (canDrainPublication()) {
      drainingPublication = true;
      // Do not rely on a settlement observer's deferred callback running
      // before shutdown. notify performs the original capture checks now.
      for (const p of projects.values()) publisher.notify(p.meta.projectId);
      if (publisher.pending) await bounded(publisher.drain());
    }
  }

  function endDrainPublication() {
    drainingPublication = false;
  }

  function closePublisher() {
    publisher?.close();
  }

  function unsubscribeDashboardEvents() {
    offTerminal?.();
    offWorkerSettlement?.();
  }

  return Object.freeze({
    loadArchive,
    activateAfterLoad,
    nextMonitorActivation,
    followConsent,
    getFollowState,
    originalDashboardRecoveryMain,
    dashboardSetupProofs,
    workspaceDashboardGrants,
    dashboardSubprojectScopes,
    publisher,
    isDrainingPublication: () => drainingPublication,
    drainPublication,
    endDrainPublication,
    closePublisher,
    unsubscribeDashboardEvents,
    dashboardFollow,
    dashboardUnfollow,
    dashboardSnapshot,
    readDashboard,
    dashboardOverview,
    authorizeDashboardView,
    admissionCanFollow,
    dashboardFollowPermits,
    grantWorkspaceDashboard,
    lookupWorkspaceGrant,
    renewFollowAfterStart,
    invalidateDashboardProjectAvailability,
    workspaceMonitor,
    workspaceDashboard,
    syncGoalActiveDashboard,
    syncMainGoalResumeDashboard,
    syncMainGoalCompleteDashboard,
  });
}
