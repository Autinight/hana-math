import { createHash } from 'node:crypto';
import { contextId } from '../context-service.mjs';
import {
  createProjectCoreAccess,
  normalizeProjectCoreArguments,
  projectFinalizeFactArguments,
  projectCoreManagedIpcRefusal,
  releaseValidatedProjectRead,
  acceptDashboardViewRead,
  acceptDashboardViewBusy,
  acceptDashboardViewGraphFallback,
  recycleSettledProjectRead,
  PROJECT_CORE_STATE_PERSISTED,
} from '../project-core-access.mjs';
import { EXPLORE_CORE_READ_OPS } from '../explorer-service.mjs';
import { verificationReadBudget } from '../verification-read-audit.mjs';
import { factPageOptions, validateFactPage, isCanonicalFact } from '../fact-page.mjs';
import {
  readManagedIpcUsage,
  PROJECT_FACT_DIGEST_BATCH,
  projectFactDigestBatchArguments,
  isProjectFactDigestBatchArguments,
} from '../runtime/research-runtime.mjs';
import { collectProjectGraph } from '../project-graph.mjs';
import { callerLabel } from '../operator-identity.mjs';
import { workspaceProjectBusy } from '../dashboard-monitor-transport.mjs';
import {
  CORE_QUEUE_LIMIT, CORE_MUTATIONS, FACT_ID, PAPER_ID, MAX_TARGET_FACTS,
  object, copy, failure, check, fields, json, factPageChanged,
  assertNotSuperseded, invocation,
} from './primitives.mjs';

export function createProjectCoreQueue({
  sdk,
  store,
  createCore,
  explorerService,
  coreQueueWaitMs,
  projects,
  get,
  location,
  live,
  ready,
  coreGate,
  track,
  targetExclusive,
  authorize,
  paperCreatorGuard,
  isClosing,
}) {
  const subprojectAuthorities = new WeakMap();
  const explorerReadAuthorities = new WeakMap();
  const refinerReadAuthorities = new WeakMap();
  const EXPLORER_CORE_READ_OP_SET = new Set(EXPLORE_CORE_READ_OPS);
  const REFINER_CORE_READ_OP_SET = new Set(['fact_get', 'fact_search', 'fact_graph_map', 'graph_neighbors', 'gm_search', 'gm_recent', 'gm_get']);
  const SUBPROJECT_INTERNAL_OPS = new Set([
    'subproject_mount_seeds', 'subproject_export_bundle', 'subproject_provenance',
    'seed_mount_closure', 'seed_invalidate', 'seed_status',
    'fact_list', 'fact_get', 'fact_list_page', 'gm_recent', 'subgoal_list',
  ]);
  const dashboardAdmissions = new WeakSet();
  const dashboardMemoryAdmissions = new WeakSet();
  const dashboardViewAdmissions = new WeakMap();
  const workspaceCoreWrites = new WeakMap(); // only App-managed shared mutations, not reads / polling

  async function ipcUsage(args, ctx) {
    fields(args, ['projectId']);
    const field = Object.getOwnPropertyDescriptor(args, 'projectId');
    check(Reflect.ownKeys(args).length === 1 && field?.enumerable && Object.hasOwn(field, 'value'), 'PROJECT_INVALID_INPUT');
    const p = get(contextId(field.value)), dataRoot = sdk.dataDir, budget = verificationReadBudget();
    const stable = paperCreatorGuard(p, ctx, 'PROJECT_IPC_USAGE_CHANGED');
    const guard = () => { budget.guard(); stable(); check(sdk.dataDir === dataRoot, 'PROJECT_IPC_USAGE_CHANGED'); };
    const recheck = () => budget.step(async () => {
      guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    });
    await recheck();
    let usage;
    try { usage = await budget.step(() => readManagedIpcUsage(dataRoot, guard)); }
    catch { guard(); await recheck(); throw failure('PROJECT_IPC_USAGE_UNAVAILABLE'); }
    await recheck(); guard();
    return usage;
  }

  function queueSubprojectCore(child, operation, args = {}) {
    check(SUBPROJECT_INTERNAL_OPS.has(operation), 'PROJECT_CORE_ADMISSION_DENIED');
    const auth = {
      project: child,
      operation,
      assertActive: () => { live(child); },
      guard: async () => { live(child); ready(child); },
    };
    subprojectAuthorities.set(auth, true);
    return queueCore(child, operation, normalizeProjectCoreArguments(operation, args), null, false, auth);
  }

  function queueExplorerReadCore(p, operation, args, binding) {
    check(EXPLORER_CORE_READ_OP_SET.has(operation), 'EXPLORER_TOOL_DENIED');
    const assertBound = () => {
      live(p); ready(p);
      const current = explorerService?.resolveSession(binding.sessionPath);
      check(current && current.projectId === p.meta.projectId && current.exploreId === binding.exploreId, 'EXPLORER_SESSION_INACTIVE');
      if (operation === 'fact_get') assertNotSuperseded(p);
    };
    const auth = {
      project: p,
      operation,
      assertActive: assertBound,
      guard: async () => { assertBound(); },
    };
    explorerReadAuthorities.set(auth, true);
    const read = queueCore(p, operation, normalizeProjectCoreArguments(operation, args), null, false, auth);
    return operation === 'fact_get' ? read.then(value => { assertBound(); return value; }) : read;
  }

  function queueRefinerReadCore(p, operation, args, bound) {
    check(REFINER_CORE_READ_OP_SET.has(operation), 'REFINER_TOOL_DENIED');
    const assertBound = () => {
      live(p); ready(p);
      check(bound && bound.projectId === p.meta.projectId && typeof bound.branchId === 'string', 'REFINER_SESSION_INACTIVE');
    };
    const auth = {
      project: p,
      operation,
      assertActive: assertBound,
      guard: async () => { assertBound(); },
    };
    refinerReadAuthorities.set(auth, true);
    return queueCore(p, operation, normalizeProjectCoreArguments(operation, args), null, false, auth);
  }

  // Volatile admission only. No retries, persisted requests or relaxation of Core fences.
  function creatorCoreAdmission(admission, ctx, mainOnly = false, reportAuthority = null) {
    if (!admission) return;
    check(!reportAuthority && !mainOnly && object(admission) && Reflect.ownKeys(admission).length === 2
      && Object.hasOwn(admission, 'requiredActor') && admission.requiredActor === 'creator'
      && Object.hasOwn(admission, 'guard') && typeof admission.guard === 'function', 'PROJECT_CORE_ADMISSION_DENIED');
    invocation(ctx); admission.guard();
  }

  function queueCore(p, operation, args, ctx, mainOnly, reportAuthority = null, creatorAdmission = null, releaseScratch = false) {
    const view = dashboardViewAdmissions.get(creatorAdmission);
    live(p, view?.publication === true);
    if (view) {
      check(ctx === null && !mainOnly && !reportAuthority && !releaseScratch && view.project === p && view.operation === operation,
        'PROJECT_CORE_ADMISSION_DENIED');
      view.guard();
    } else creatorCoreAdmission(creatorAdmission, ctx, mainOnly, reportAuthority);
    check(p.coreWaiting.size < CORE_QUEUE_LIMIT, 'PROJECT_CORE_QUEUE_FULL');
    if (reportAuthority) {
      const isSubprojectAuth = subprojectAuthorities.has(reportAuthority);
      const isExplorerAuth = explorerReadAuthorities.has(reportAuthority);
      const isRefinerAuth = refinerReadAuthorities.has(reportAuthority);
      const allowed = isSubprojectAuth
        ? SUBPROJECT_INTERNAL_OPS.has(operation)
        : isExplorerAuth
          ? EXPLORER_CORE_READ_OP_SET.has(operation)
          : isRefinerAuth
            ? REFINER_CORE_READ_OP_SET.has(operation)
            : ['fact_get', 'fact_list_page'].includes(operation);
      check(ctx === null && allowed
        && typeof reportAuthority.guard === 'function' && typeof reportAuthority.assertActive === 'function',
      isExplorerAuth ? 'EXPLORER_TOOL_DENIED' : isRefinerAuth ? 'REFINER_TOOL_DENIED' : 'PROJECT_REPORT_READ_DENIED');
    }
    const dashboard = dashboardAdmissions.has(creatorAdmission), memory = dashboardMemoryAdmissions.has(creatorAdmission);
    const finalizeDigests = operation === PROJECT_FACT_DIGEST_BATCH;
    if (finalizeDigests) check(!view && creatorAdmission && !dashboard && !memory && !releaseScratch
      && isProjectFactDigestBatchArguments(p.meta.projectId, args), 'PROJECT_CORE_ADMISSION_DENIED');
    if (!view) {
      check((operation === 'dashboard_factgraph') === dashboard && (operation === 'dashboard_memory') === memory
        && (!(dashboard || memory) || !releaseScratch), 'PROJECT_CORE_ADMISSION_DENIED');
      if (creatorAdmission && !dashboard && !memory && !finalizeDigests) check(['fact_get', 'fact_list_page'].includes(operation), 'PROJECT_CORE_ADMISSION_DENIED');
    }
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const slot = { valid: true, operation, args, ctx, mainOnly, reportAuthority, creatorAdmission, releaseScratch, resolve, reject, timer: null,
      ipcObserver: null, expiresAt: Date.now() + coreQueueWaitMs,
      invalidate(error) {
        if (!slot.valid) return;
        slot.valid = false; clearTimeout(slot.timer); p.coreWaiting.delete(slot);
        const index = p.coreQueue.indexOf(slot); if (index >= 0) p.coreQueue.splice(index, 1);
        reject(error);
      } };
    slot.timer = setTimeout(() => slot.invalidate(failure('PROJECT_CORE_QUEUE_TIMEOUT')), coreQueueWaitMs);
    p.coreWaiting.add(slot); p.coreQueue.push(slot);
    if (!p.coreDraining) {
      p.corePump = track(p, drainCore(p));
    }
    return promise;
  }

  async function drainCore(p) {
    p.coreDraining = true;
    try {
      while (p.coreQueue.length) {
        if (p.controlCoreGate) await p.controlCoreGate;
        if (!p.coreQueue.length) break;
        const slot = p.coreQueue.shift();
        p.coreSlot = slot;
        try {
          // Keep one tracked pump even if authorization outlives cancellation.
          // Caller timeout is immediate; no second authorization is started behind
          // an unresolved one, and the late return cannot dispatch Core work.
          const view = dashboardViewAdmissions.get(slot.creatorAdmission);
          const assertAdmission = () => {
            check(slot.valid, 'PROJECT_CORE_QUEUE_CANCELLED'); live(p, view?.publication === true);
            slot.reportAuthority?.assertActive();
            if (view) view.guard(); else slot.creatorAdmission?.guard();
            check(Date.now() < slot.expiresAt, 'PROJECT_CORE_QUEUE_TIMEOUT');
          };
          assertAdmission();
          if (view) await view.recheck(assertAdmission);
          else if (slot.reportAuthority) await slot.reportAuthority.guard();
          else if (slot.creatorAdmission) {
            const actor = await authorize(p, slot.ctx, slot.mainOnly, assertAdmission, { readOnly: true });
            check(actor === 'creator', 'PROJECT_OWNER_DENIED');
          } else await authorize(p, slot.ctx, slot.mainOnly, assertAdmission);
          assertAdmission();
          if (!slot.valid) continue;
          if (Date.now() >= slot.expiresAt) { slot.invalidate(failure('PROJECT_CORE_QUEUE_TIMEOUT')); continue; }
          ready(p, view?.publication === true); coreGate(p);
          // No await between final admission checks and CoreAccess.call inside coreCall.
          slot.valid = false; clearTimeout(slot.timer); p.coreWaiting.delete(slot);
          let value;
          try {
            value = await coreCall(p, slot.operation, slot.args, slot.ipcObserver, slot.releaseScratch,
              dashboardAdmissions.has(slot.creatorAdmission), dashboardMemoryAdmissions.has(slot.creatorAdmission), view);
          } catch (error) {
            if (view) {
              // Transport reuse, like the successful path below, conveys no
              // content authority. Never convert failed task accounting to success.
              view.assertProjectOwned();
              if (!p.coreBlocked && !p.persistenceFailed && acceptDashboardViewBusy(p.core, error) && view.workspace) {
                await view.recheck(); view.guard(); throw workspaceProjectBusy;
              }
              if (!p.coreBlocked && !p.persistenceFailed) acceptDashboardViewGraphFallback(p.core, error);
              view.guard();
            }
            throw error;
          }
          if (view) {
            // Accept only the exact validated, durably settled App operation.
            // Rearming transport does not grant the view delivery authority.
            const accepted = acceptDashboardViewRead(p.core, value);
            view.assertProjectOwned();
            check(accepted, 'PROJECT_DASHBOARD_VIEW_FRAME_UNCONFIRMED');
          } else slot.creatorAdmission?.guard();
          // Recycle is accounting, not delivery authority. Keep the final view
          // recheck after this optional RPC, with no new await before outboxing.
          const recycling = !p.coreBlocked && !p.persistenceFailed && recycleSettledProjectRead(p.core, value,
            view?.guard ?? (slot.reportAuthority ? () => slot.reportAuthority.assertActive() : undefined));
          if (recycling) await recycling;
          if (view) { await view.recheck(); view.guard(); }
          else if (recycling) { live(p); slot.creatorAdmission?.guard(); }
          slot.resolve(value);
        } catch (error) {
          if (slot.valid) slot.invalidate(error); else slot.reject(error);
        } finally { p.coreSlot = null; }
      }
    } finally { p.coreDraining = false; }
  }

  async function coreCall(p, operation, args, ipcObserver, releaseScratch, dashboard = false, memory = false, view) {
    ready(p, view?.publication === true); coreGate(p); check(!p.coreBusy, 'PROJECT_CORE_BUSY'); p.coreBusy = true;
    let releaseCoreJob;
    p.coreActiveJob = new Promise(resolve => { releaseCoreJob = resolve; });
    const writesShared = CORE_MUTATIONS.has(operation);
    if (writesShared) workspaceCoreWrites.set(p, { pending:true, endedAt:0 });
    try {
      p.core ||= createProjectCoreAccess(sdk, { projectId: p.meta.projectId, author: p.meta.main.agentId, createCore, onState: record => {
        const writing = p.coreWrites.catch(() => {}).then(async () => {
          contextId(record.operationId);
          check(record.projectId === p.meta.projectId && record.author === p.meta.main.agentId && record.role === 'main'
            && Number.isSafeInteger(record.revision) && record.revision >= 0, 'PROJECT_CORE_RECORD_INVALID');
          const prior = p.records.get(record.operationId);
          const packet = { ...copy(record), mathematicalUnsettled: CORE_MUTATIONS.has(record.operation) && (p.mathematicalFences.has(record.operationId) || prior?.mathematicalUnsettled === true
            || prior?.outcome?.failure?.runtime?.indeterminate === true || record.outcome?.failure?.runtime?.indeterminate === true) };
          if (packet.mathematicalUnsettled) p.mathematicalFences.add(record.operationId);
          check(!prior || record.revision > prior.revision || record.revision === prior.revision && json(packet) === json(prior), 'PROJECT_CORE_REVISION_INVALID');
          await store.write(location(p, `core/${record.operationId}.json`), json(packet), true);
          p.records.set(record.operationId, packet);
          return PROJECT_CORE_STATE_PERSISTED;
        });
        p.coreWrites = writing; writing.catch(() => { p.coreBlocked = true; }); return writing;
      } });
      try { return await (view ? p.core.dashboardViewRead(operation, args, view.guard)
        : dashboard ? p.core.dashboardFactgraph(args) : memory ? p.core.dashboardMemory(args)
        : releaseScratch ? p.core.callReadScratch(operation, args) : p.core.call(operation, args)); }
      catch (error) {
        // Only this slot's direct CoreAccess rejection can confer current evidence.
        // Never adopt an error from queue authorization, a guard, or report/storage handling.
        const reason = ipcObserver && projectCoreManagedIpcRefusal(error);
        if (reason) ipcObserver.set(error, reason);
        throw error;
      }
    } finally {
      if (writesShared) workspaceCoreWrites.set(p, { pending:false, endedAt:Date.now() });
      p.coreBusy = false;
      p.coreActiveJob = null;
      releaseCoreJob();
    }
  }

  function validatedRead(p, value, factId, options, releaseScratch) {
    check(object(value) && value.ok !== false && !value.error, 'PROJECT_CORE_INVALID_RESULT');
    const projectId = p.meta.projectId;
    let dto;
    if (factId === undefined) dto = { projectId, ...validateFactPage(value, projectId, options, 'PROJECT_CORE_INVALID_RESULT') };
    else {
      check(isCanonicalFact(value) && value.fact_id === factId && typeof value.markdown === 'string' && value.markdown.length > 0, 'PROJECT_CORE_INVALID_RESULT');
      dto = { projectId, fact: copy(value) };
    }
    // No new await between the original guard, validation, optional release and return.
    if (releaseScratch && !isClosing() && !p.persistenceFailed && !p.coreBlocked && projects.get(projectId) === p) releaseValidatedProjectRead(p.core, value);
    return dto;
  }

  async function result(args, ctx, creatorAdmission = null, releaseScratch = false) {
    fields(args, ['projectId', 'factId', 'cursor', 'limit'], ['projectId']);
    const projectId = contextId(args.projectId), factId = args.factId;
    if (factId !== undefined) check(typeof factId === 'string' && FACT_ID.test(factId), 'PROJECT_INVALID_INPUT');
    const options = factPageOptions(Object.fromEntries(['cursor', 'limit'].filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]])),
      { projectId, factId, code: 'PROJECT_INVALID_INPUT' });
    args = { projectId, factId }; const p = get(projectId);
    const operation = factId === undefined ? 'fact_list_page' : 'fact_get';
    const input = normalizeProjectCoreArguments(operation, factId === undefined ? options : { fact_id: factId });
    if (creatorAdmission) {
      creatorCoreAdmission(creatorAdmission, ctx);
      const actor = await authorize(p, ctx, false, creatorAdmission.guard, { readOnly: true });
      check(actor === 'creator', 'PROJECT_OWNER_DENIED'); creatorAdmission.guard();
    } else await authorize(p, ctx);
    const value = await queueCore(p, operation, input, ctx, false, null, creatorAdmission, releaseScratch);
    creatorAdmission?.guard();
    return validatedRead(p, value, args.factId, options, releaseScratch);
  }

  async function graph(args, ctx) {
    fields(args, ['projectId']);
    const projectId = contextId(args.projectId);
    return collectProjectGraph({ projectId, readPage: options => result({ projectId, ...options }, ctx), changed: factPageChanged });
  }

  // External operators can finalize without stopping workers or changing the Goal.
  async function terminalFacts(projectId, ctx) {
    const facts = []; let options = {};
    for (;;) {
      const page = await result({ projectId, ...options }, ctx);
      facts.push(...page.facts);
      if (!page.page.hasMore) break;
      options = { cursor: page.page.nextCursor };
    }
    const predecessors = new Set(facts.flatMap(fact => fact.predecessors));
    return [...new Set(facts.map(fact => fact.fact_id))].filter(id => !predecessors.has(id)).sort();
  }

  async function finalize(args, ctx) {
    fields(args, ['projectId', 'paperId', 'factIds'], ['projectId']);
    const projectId = contextId(args.projectId), paperId = Object.hasOwn(args, 'paperId') ? args.paperId : 'main';
    check(typeof paperId === 'string' && PAPER_ID.test(paperId), 'PROJECT_INVALID_INPUT');
    let factIds;
    if (Object.hasOwn(args, 'factIds')) {
      check(Array.isArray(args.factIds) && args.factIds.length >= 1 && args.factIds.length <= MAX_TARGET_FACTS
        && args.factIds.every(id => typeof id === 'string' && FACT_ID.test(id)), 'PROJECT_INVALID_INPUT');
      factIds = [...new Set(args.factIds)];
    }
    const p = get(projectId);
    check(await authorize(p, ctx) === 'creator', 'PROJECT_FINALIZE_DENIED');
    if (!factIds) {
      // Suggestion only: no record is written. One restart on observation drift.
      let suggested;
      try { suggested = await terminalFacts(projectId, ctx); }
      catch (error) { if (!factPageChanged(error)) throw error; suggested = await terminalFacts(projectId, ctx); }
      return { projectId, paperId, suggested };
    }
    const finalizedBy = await callerLabel(sdk, ctx);
    assertNotSuperseded(p);
    const guard = paperCreatorGuard(p, ctx, 'PROJECT_FINALIZE_CHANGED');
    const admission = Object.freeze({ requiredActor: 'creator', guard });
    const single = factIds.length === 1;
    const input = single ? projectFinalizeFactArguments(factIds[0]) : projectFactDigestBatchArguments(projectId, factIds);
    const value = await queueCore(p, single ? 'fact_get' : PROJECT_FACT_DIGEST_BATCH, input, ctx, false, null, admission);
    let factDigests;
    if (single) {
      const { fact } = validatedRead(p, value, factIds[0], input, false);
      factDigests = { [fact.fact_id]: createHash('sha256').update(fact.markdown, 'utf8').digest('hex') };
    } else factDigests = value.factDigests;
    const record = { schemaVersion: 1, projectId, paperId, factIds, factDigests, finalizedBy, at: Date.now() };
    const packet = json(record);
    const writing = targetExclusive(p, async () => {
      check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_FINALIZE_DENIED');
      guard();
      await store.write(location(p, `targets/${paperId}.json`), packet, true);
      p.targets.set(paperId, { ...copy(record), valid: true });
    });
    p.targetWrites = writing; await writing;
    return copy(record);
  }

  // Report reads share the Core FIFO, with a private durable-task authority.
  // No model argument or saved invocation token can select this path.
  async function reportResult(projectId, options, authority) {
    const p = get(projectId), factId = options.factId;
    authority.assertActive();
    const operation = factId === undefined ? 'fact_list_page' : 'fact_get';
    const args = factId === undefined ? factPageOptions(options, { projectId, code: 'PROJECT_INVALID_INPUT' }) : { fact_id: factId };
    const value = await queueCore(p, operation, normalizeProjectCoreArguments(operation, args), null, false, authority, null, false);
    authority.assertActive();
    return validatedRead(p, value, factId, args, false);
  }

  async function requireSnapshot(projectId, authority, asOf) {
    let page;
    try { page = await reportResult(projectId, { limit: 1 }, authority); }
    catch (error) { if (factPageChanged(error)) throw failure('PROJECT_SUMMARY_GRAPH_CHANGED'); throw error; }
    check(page.page.asOf === asOf, 'PROJECT_SUMMARY_GRAPH_CHANGED');
  }

  function cancelQueuedCalls() {
    for (const p of projects.values()) {
      for (const slot of p.coreWaiting) slot.invalidate(failure('PROJECT_CORE_QUEUE_CANCELLED'));
    }
  }

  return Object.freeze({
    dashboardAdmissions,
    dashboardMemoryAdmissions,
    dashboardViewAdmissions,
    workspaceCoreWrites,
    ipcUsage,
    queueSubprojectCore,
    queueExplorerReadCore,
    queueRefinerReadCore,
    queueCore,
    result,
    graph,
    finalize,
    reportResult,
    requireSnapshot,
    cancelQueuedCalls,
  });
}
