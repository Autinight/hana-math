import { createHash } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual, types } from 'node:util';
import { contextId } from '../context-service.mjs';
import { takeDeliveredDashboardExchange } from '../project-core-access.mjs';
import { offerReadDelivery } from '../runtime/settled-read-delivery.mjs';
import { decodeSnapshot, validCollaboration } from '../ui/dashboard/snapshot.mjs';
import { liveStamp, sameLiveStamp } from '../ui/dashboard/live-protocol.mjs';
import { validProjectDashboardMemorySelection } from '../runtime/research-runtime.mjs';
import { GRAPH_FACT_LIMIT, GRAPH_EDGE_LIMIT } from '../project-graph.mjs';
import { createTerminalReadFence, terminalWriteState } from '../terminal-dashboard-read.mjs';
import { FACT_ID, DASHBOARD_MAIN_IDENTITY, SHA256, object, check, fields, invocation, snapshotPlanData } from './primitives.mjs';

export function createDashboardReaders({
  store, objectiveSnapshot, get, paperCreatorGuard, authorize, ready, dashboardAdmissions, queueCore,
  dashboardMemoryAdmissions, workspaceCoreWrites, getGoalDashboard, live, projects, getWorkerObservation,
  freshProjects, dashboardFollowPermits, getFollowState, getFollowStamp, verifyPublicationOwner,
  readSetupReceipt, dashboardViewAdmissions, projectDashboardWriteState, prepareProjectHistory,
}) {
  const dashboardReadCache = new WeakMap();
  const largeFactgraphProjects = new WeakSet();
  const publicationGuards = new WeakSet();

  // Only the snapshot publisher may finish a read while the service drains.
  function readForPublication(read, selection, guard, endedAt) {
    const internal = () => guard();
    publicationGuards.add(internal);
    return read(selection, internal, endedAt);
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
    const [seeds, imports, revLog, pruneLog, factsDir, revokedDir, prunedDir, reviewsDir, gmDir, factsNames, prunedNames, gmNames] = await Promise.all([
      statSig('fact_graph/seeds.json'),
      statSig('fact_graph/imports.json'),
      statSig('fact_graph/revocation_log.jsonl'),
      statSig('fact_graph/prune_log.jsonl'),
      statSig('fact_graph/facts'),
      statSig('fact_graph/_revoked'),
      statSig('fact_graph/_pruned'),
      // Each review adds a request file, even if the selected proof did not change.
      graph ? '-' : statSig('fact_graph/verification'),
      statSig('global_memory'),
      dirList('fact_graph/facts'),
      dirList('fact_graph/_pruned'),
      dirList('global_memory'),
    ]);
    if ([seeds, imports, revLog, pruneLog, factsDir, revokedDir, prunedDir, reviewsDir, gmDir, factsNames, prunedNames, gmNames].some(v => v === null)) return null;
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
      const files = factFiles.map(name => `fact_graph/facts/${name}`);
      // Adding or revoking an alternative does not touch the selected Markdown.
      const list = rel => store.list(`context/projects/${projectId}/shared/${rel}`);
      for (const dir of ['fact_graph/proofs', 'fact_graph/_revoked_proofs']) {
        const ids = await list(dir).catch(e => e.code === 'ENOENT' ? [] : null);
        if (!ids || ids.length > GRAPH_FACT_LIMIT || ids.some(id => !FACT_ID.test(id))) return null;
        for (let i = 0; i < ids.length; i += 128) {
          const paths = ids.slice(i, i + 128).map(id => `${dir}/${id}`);
          const lists = await Promise.all(paths.map(rel => list(rel).catch(() => null)));
          for (const [j, names] of lists.entries()) {
            if (!names || files.length + names.length > GRAPH_FACT_LIMIT) return null;
            for (const name of names) files.push(`${paths[j]}/${name}`);
          }
        }
      }
      files.sort();
      for (let i = 0; i < files.length; i += 128) {
        const batch = files.slice(i, i + 128);
        const stats = await Promise.all(batch.map(statSig));
        if (stats.some(s => !s || s === '-')) return null;
        hash.update(JSON.stringify([batch, stats]));
      }
      factStamp = hash.digest('hex');
    }
    const prunedCount = prunedNames.filter(n => n.endsWith('.md')).length;
    const gmBytes = gmStats.reduce((acc, item) => acc + item.size, 0n);
    const nonEmpty = factCount > 0 || prunedCount > 0 || gmBytes > 0n;
    const key = [seeds, imports, revLog, pruneLog, factsDir, `fc:${factCount}`, factStamp, revokedDir, prunedDir, `pc:${prunedCount}`, reviewsDir, gmDir, ...gmStats.map(s => s.sig)].join('|');
    return { key, nonEmpty };
  }

  async function cacheKey(p, graph, guard) {
    const { projectId } = p.meta;
    const fp = await sharedDiskFingerprint(projectId, graph);
    guard();
    if (!fp?.nonEmpty || p.coreBlocked || p.persistenceFailed || p.coreBusy) return null;
    const coreWriteAt = workspaceCoreWrites.get(p)?.endedAt ?? 0;
    const writes = projectDashboardWriteState?.(projectId);
    return `${fp.key}|cw:${coreWriteAt}|rw:${writes?.pending ? 1 : 0}:${writes?.endedAt ?? 0}`;
  }

  async function readCollaboration(meta, guard) {
    guard();
    const value = await objectiveSnapshot(meta.projectId);
    guard();
    check(validCollaboration(value), 'PROJECT_DASHBOARD_SNAPSHOT_INVALID');
    return value;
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
    const collaboration = await readCollaboration(p.meta, guard);
    const observed = await queueCore(p, 'dashboard_factgraph', {}, ctx, false, null, admission);
    guard();
    check(isDeepStrictEqual(collaboration, await readCollaboration(p.meta, guard)), 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
    await checkDelivery();
    const { asOf, graph } = observed;
    check(observed.projectId === projectId && typeof asOf === 'string' && SHA256.test(asOf) && object(graph)
      && Array.isArray(graph.nodes) && graph.nodes.length <= GRAPH_FACT_LIMIT
      && Array.isArray(graph.edges) && graph.edges.length <= GRAPH_EDGE_LIMIT
      && Number.isSafeInteger(graph.max_depth) && graph.max_depth >= 0, 'PROJECT_DASHBOARD_SNAPSHOT_INVALID');
    // A point-in-time graph already settled by CoreAccess, not a live poll.
    const capturedAt = Date.now();
    check(Number.isSafeInteger(capturedAt) && capturedAt >= 0, 'PROJECT_DASHBOARD_SNAPSHOT_INVALID');
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'hana-math.factgraph-snapshot', projectId, asOf, capturedAt,
      collaboration,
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
    let data = observed.data;
    if (selection.view === 'overview') {
      data = await attachTeam(data, p.meta, guard);
      await checkDelivery();
    }
    const core = p.core, retire = offerOverview && takeDeliveredDashboardExchange(core, 'dashboard_memory', observed);
    if (retire) {
      const expected = JSON.stringify(data);
      offerReadDelivery(data, ctx, 'dashboard_overview', { retire,
        matches: output => JSON.stringify(output) === expected,
        async reauthorize() { await checkDelivery(); return () => { guard(); return p.core === core && !p.coreBlocked && !p.persistenceFailed; }; },
      });
    }
    return data;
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

  async function attachTeam(overview, meta, guard) {
    guard();
    const { team, ...collaboration } = await objectiveSnapshot(meta.projectId, { dashboard: true });
    guard();
    check(validCollaboration(collaboration), 'PROJECT_DASHBOARD_SNAPSHOT_INVALID');
    return { ...overview, researchMode: meta.researchMode ?? 'default', collaboration, team: dashboardTeam(team) };
  }

  // Preserve the archive's state vocabulary; allocation, duty and live run
  // status come from the same pool snapshot as team.status and Main recovery.
  function dashboardTeam({ capacity = null, remaining = null, researchers } = {}) {
    if (!researchers) return { capacity: null, remaining: null, members: [] };
    const states = { started: 'active', suspended: 'idle', available: 'idle', unavailable: 'active' };
    const members = researchers.map(row => {
      const state = row.status === 'stopping' ? row.stop : states[row.status] ?? row.status;
      return { romanName: row.romanName, displayName: row.displayName, state, status: state,
        accepting: row.revoked ? null : row.accepting !== false, cost: row.cost, subgoalId: null,
        objectiveId: row.objectiveId ?? null, leader: row.leader === true };
    });
    return { capacity, remaining, members };
  }

  // Separate lexical scope: no invocation, token, document binding or Host
  // access supplied at mint time can be retained or replayed by this reader.
  function makeDashboardViewReader(p, mode = 'document', recordRevision, followStamp = null, archiveRevision) {
    const fence = mode === 'snapshot' && createTerminalReadFence(() => terminalWriteState(workspaceCoreWrites.get(p) ?? null,
      projectDashboardWriteState(p.meta.projectId)));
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
      if (fence && projectDashboardWriteState(projectId) === null) {
        const expected = getWorkerObservation().historicalRunRefs(p);
        await prepareProjectHistory(projectId, expected, () => { assertProjectOwned(); return true; },
          { fresh: freshProjects.has(p) });
      }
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
          const readPurpose = mode === 'active' ? 'live' : 'history';
          await verifyPublicationOwner(p, active, publication ? 'strict' : readPurpose);
        } else if (mode === 'document' && meta.taskId) {
          await readSetupReceipt(p, active);
        }
        active();
      };
      await recheck(); guard();
      // Notes and assignments are outside Core. Never put them in the Core cache.
      const attachWorkers = overview => input.view === 'overview' ? attachTeam(overview, meta, guard) : overview;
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
        cacheFpKey = await cacheKey(p, graph, guard);
        if (cacheFpKey) {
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
            let offset = 0, asOf, maxDepth, totalNodes, totalEdges, revision, provenanceOverlay = null, prunedCountOverlay = 0;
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
                && page.offset === offset && (!page.has_more || page.next_offset === offset + page.returned), 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
              if (page.offset === 0 && page.provenance) provenanceOverlay = page.provenance;
              if (page.offset === 0 && Number.isSafeInteger(page.pruned_count) && page.pruned_count > 0) prunedCountOverlay = page.pruned_count;
              for (const n of page.nodes) {
                nodes.push({ id: n.id, author: n.author, depth: n.depth, statement: n.statement,
                  predecessors: [...n.predecessors], detailLoaded: false,
                  ...(n.proofs && { title: n.title, activeProofId: n.activeProofId, proofs: n.proofs }) });
                for (const pred of n.predecessors) edges.push({ source: pred, target: n.id });
              }
              if (!page.has_more) break;
              offset = page.next_offset;
            }
            const ids = new Set(nodes.map(n => n.id));
            check(nodes.length === totalNodes && ids.size === totalNodes && nodes.length <= GRAPH_FACT_LIMIT
              && edges.length === totalEdges && edges.length <= GRAPH_EDGE_LIMIT && edges.every(e => ids.has(e.source)), 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
            return {
              graph: {
                nodes, edges, max_depth: maxDepth, detailOnDemand: true, ...(!publication ? { asOf } : {}),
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
          && (!archiveRevision || result.inventoryRevision === archiveRevision), 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
        result = { ...result, fact: { ...result.fact, asOf: archiveRevision ?? result.asOf } };
      }
      if (graph && !publication) result = { ...result, graph: { ...result.graph, asOf: result.asOf } };
      if (terminal) {
        const projected = fence.project(terminal, input, result);
        if (graph && !publication) displayedAsOf = projected.asOf;
        const data = graph ? attachCompletionFacts(projected) : await attachWorkers(projected);
        if (graph || input.view === 'overview') {
          const snapshot = data.collaboration ?? await readCollaboration(meta, guard);
          const digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
          if (input.view === 'overview' && !publication) terminal.collaboration = digest;
          else {
            terminal.collaboration ??= digest;
            check(terminal.collaboration === digest, 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
          }
          fence.assert(terminal);
        }
        recordRevision?.(endedAt, result.inventoryRevision);
        return data;
      }
      const rawPayload = graph ? result.graph : factDetail ? result.fact : result.data;
      if (cacheableView && cacheFpKey && rawPayload && !p.coreBlocked && !p.persistenceFailed && !p.coreBusy) {
        const postFpKey = await cacheKey(p, graph, guard);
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
  return {
    dashboardSnapshot, readDashboard, dashboardOverview, authorizeDashboardView, makeDashboardViewReader,
    readForPublication,
  };
}
