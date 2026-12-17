// M-07 large fact-graph tests (3157 facts, 8616 edges) across ProjectService,
// workspace routes, workspace monitor, and collectProjectGraph without raising IPC limits.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { collectProjectGraph, GRAPH_FACT_LIMIT, GRAPH_EDGE_LIMIT } from '../packages/hana-math/project-graph.mjs';
import { dashboardSelection } from '../packages/hana-math/dashboard-request.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { createWorkspaceMonitor } from '../packages/hana-math/ui/dashboard/workspace-monitor.mjs';
import { createAppResearchCore, validProjectDashboardReadArguments } from '../packages/hana-math/runtime/research-runtime.mjs';
import { fixtureFactPage } from './fact-page-fixture.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

const managed = { skip: process.platform !== 'darwin' || process.arch !== 'arm64' };
const sha = data => createHash('sha256').update(data).digest();

function buildScaleGraph(nodeCount = 3157, targetEdges = 8616) {
  const ids = Array.from({ length: nodeCount }, (_, i) => (i + 1).toString(16).padStart(16, '0'));
  const preds = Array.from({ length: nodeCount }, () => []);
  let edges = 0;
  for (let i = 1; i <= 40 && i < nodeCount && edges < targetEdges; i++) {
    preds[i].push(ids[i - 1]); edges++;
  }
  let idx = 10;
  while (edges < targetEdges) {
    for (let k = 1; k <= 5 && idx - k >= 0 && edges < targetEdges; k++) {
      const cand = ids[idx - k];
      if (!preds[idx].includes(cand)) { preds[idx].push(cand); edges++; }
    }
    idx = idx + 1 >= nodeCount ? 10 : idx + 1;
  }
  const depth = new Map();
  let maxDepth = 0;
  const nodes = ids.map((id, i) => {
    const d = preds[i].length ? 1 + Math.max(...preds[i].map(p => depth.get(p) ?? 0)) : 0;
    depth.set(id, d);
    if (d > maxDepth) maxDepth = d;
    return { id, author: `worker-${(i % 4) + 1}`, depth: d, statement: `Statement for ${id}`, predecessors: preds[i] };
  });
  return { ids, nodes, edgesCount: edges, maxDepth };
}

test('M-07 runtime argument validation allows index/fact modes while rejecting invalid payloads', () => {
  const sha = 'a'.repeat(64), fid = '0'.repeat(16);
  assert.equal(validProjectDashboardReadArguments('dashboard_factgraph', {}, false), true);
  assert.equal(validProjectDashboardReadArguments('dashboard_factgraph', { mode: 'index', offset: 0, limit: 512 }, false), true);
  assert.equal(validProjectDashboardReadArguments('dashboard_factgraph', { mode: 'index', offset: 512, limit: 512, asOf: sha, terminal: true }, true), true);
  assert.equal(validProjectDashboardReadArguments('dashboard_factgraph', { mode: 'fact', factId: fid }, false), true);
  assert.equal(validProjectDashboardReadArguments('dashboard_factgraph', { mode: 'fact', factId: fid, asOf: sha }, true), true);
  for (const bad of [
    { mode: 'unknown' }, { mode: 'index', offset: -1 }, { mode: 'index', offset: 4096 }, { mode: 'index', limit: 1025 },
    { mode: 'index', asOf: 'bad' }, { mode: 'fact' }, { mode: 'fact', factId: 'short' },
    { mode: 'fact', factId: fid, extra: 1 }, { mode: 'index', offset: 0, terminal: true },
  ]) {
    assert.equal(validProjectDashboardReadArguments('dashboard_factgraph', bad, false), false);
  }
});

test('M-07 ProjectService dashboard view streams 3157 facts and 8616 edges via paginated index on size_limit and loads proof on demand', managed, async t => {
  const scale = buildScaleGraph(3157, 8616);
  const provenance = { parentProjectId: 'project-source', seedFactIds: [scale.ids[0]], imports: [],
    seedMode: 'closure_dag', invalidatedSeedFactIds: [] };
  let asOf = 'b'.repeat(64);
  let driftedOnce = false, rowBudget = 512, wrongId = false, incomplete = false;
  const fullCalls = [], indexCalls = [], factCalls = [], frameSizes = [];
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-math-m07-pkg-')));
  await fs.mkdir(path.join(root, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(root, 'dependencies/python/bin/python3'), '#!/bin/sh\n', { mode: 0o755 });
  await fs.writeFile(path.join(root, 'dependencies/runtime.json'), JSON.stringify({
    schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3',
  }));
  for (const rel of ['runtime/research_entry.py', 'runtime/research_read_frame.py', 'engine/src/hana_math_engine/research.py']) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), '# fixture\n');
  }
  let appCore;
  const f = await fixture(t, { multiWorker: true, createCore: options => appCore.createCore(options) });
  appCore = createAppResearchCore(f.sdk, { packageRoot: root });
  t.after(async () => { await appCore.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  const receipts = new Map();
  f.sdk.runtime = {
    async start(input) {
      const file = name => path.join(input.cwd, `${name}.frame`);
      const state = await fs.readFile(file('state'));
      const length = state.readUInt32BE(33);
      const request = JSON.parse((await fs.readFile(file('request'))).subarray(0, length));
      assert.equal(request.operation, 'dashboard_factgraph');
      const args = request.arguments;
      let envelope;
      if (!args.mode) {
        fullCalls.push(args);
        envelope = {
          schemaVersion: 1, requestId: request.requestId, ok: false,
          error: { code: 'size_limit', message: 'result exceeds 1 MiB; not truncated' },
          diagnostic: { version: 1, reason: 'response-bytes', observed: 1049000, observedLowerBound: false, limit: 1048576, reserve: 0 },
        };
      } else if (args.mode === 'index') {
        indexCalls.push(args);
        if (!driftedOnce && args.offset === 512) {
          driftedOnce = true;
          asOf = 'c'.repeat(64);
          envelope = { schemaVersion: 1, requestId: request.requestId, ok: false, error: { code: 'fact_page_changed', message: 'factgraph observation changed' } };
        } else {
          const offset = args.offset ?? 0, limit = args.limit ?? 512;
          // A byte-limited page can return fewer rows than the requested maximum.
          const slice = scale.nodes.slice(offset, offset + Math.min(limit, rowBudget));
          const next = offset + slice.length;
          const hasMore = next < scale.nodes.length;
          envelope = {
            schemaVersion: 1, requestId: request.requestId, ok: true,
            result: {
              projectId: request.context.projectId, asOf,
              page: {
                ...(offset === 0 ? { provenance } : {}),
                nodes: slice, max_depth: scale.maxDepth, total_nodes: scale.nodes.length,
                total_edges: scale.edgesCount + Number(incomplete), offset, returned: slice.length,
                has_more: hasMore, next_offset: hasMore ? next : null,
              },
            },
          };
        }
      } else if (args.mode === 'fact') {
        factCalls.push(args);
        const n = scale.nodes.find(x => x.id === args.factId);
        envelope = {
          schemaVersion: 1, requestId: request.requestId, ok: true,
          result: {
            projectId: request.context.projectId, asOf,
            fact: {
              id: wrongId ? scale.ids[0] : n.id, author: n.author, problem_id: request.context.projectId,
              statement: `Full statement for ${n.id}`, proof: `Complete proof for ${n.id}`,
              intuition: `Intuition for ${n.id}`, predecessors: n.predecessors, depth: n.depth,
            },
          },
        };
      } else {
        throw new Error(`unexpected args ${JSON.stringify(args)}`);
      }
      const body = Buffer.from(JSON.stringify(envelope));
      assert.ok(body.length <= (1 << 20), `IPC envelope exceeded 1 MiB: ${body.length}`);
      frameSizes.push(body.length);
      const resultFrame = Buffer.alloc(1 << 20);
      body.copy(resultFrame);
      state[8] = 3; state.writeUInt32BE(body.length, 33);
      sha(body).copy(state, 37); sha(state.subarray(0, 69)).copy(state, 69);
      await fs.writeFile(file('result'), resultFrame);
      await fs.writeFile(file('state'), state);
      const receipt = { runtimeId: request.requestId, state: 'exited', exitCode: 0, runtime: 'command', profile: 'scoped', network: 'none' };
      receipts.set(request.requestId, receipt);
      return receipt;
    },
    async get(runtimeId) { return receipts.get(runtimeId); },
    watch() { assert.fail('no watch with exited fixture'); },
    stop() { assert.fail('no stop with exited fixture'); },
  };
  const p = await f.create();
  const reader = await f.service.authorizeDashboardView({ projectId: p.projectId }, origin);

  const graph = await reader({ view: 'factgraph' }, () => true);
  assert.equal(graph.nodes.length, 3157);
  assert.equal(graph.edges.length, 8616);
  assert.equal(graph.max_depth, scale.maxDepth);
  assert.equal(graph.detailOnDemand, true);
  assert.deepEqual(graph.provenance, provenance);
  assert.equal(graph.asOf, asOf);
  assert.equal(graph.nodes[0].detailLoaded, false);
  // 2 pages before drift + 7 pages on retry = 9 index calls.
  assert.equal(indexCalls.length, 2 + Math.ceil(3157 / 512));
  assert.ok(frameSizes.every(sz => sz <= (1 << 20)));

  const targetId = scale.ids[1234];
  const detail = await reader({ view: 'fact', factId: targetId }, () => true);
  assert.equal(detail.id, targetId);
  assert.equal(detail.proof, `Complete proof for ${targetId}`);
  assert.deepEqual(detail.predecessors, scale.nodes[1234].predecessors);
  assert.equal(factCalls.length, 1);
  assert.equal(factCalls[0].asOf, graph.asOf);
  assert.equal(detail.asOf, graph.asOf);
  rowBudget = 1024;

  // Subsequent factgraph poll skips the failing full-graph call and goes directly to index mode.
  const second = await reader({ view: 'factgraph' }, () => true);
  assert.equal(second.nodes.length, 3157);
  assert.equal(second.detailOnDemand, true);
  assert.equal(fullCalls.length, 1, 'large project does not repeat failing full-graph read on every poll');
  assert.equal(indexCalls.length, 9 + Math.ceil(3157 / 1024));
  assert.deepEqual(indexCalls.slice(-4).map(c => c.offset), [0, 1024, 2048, 3072]);
  assert.ok(indexCalls.slice(-3).every(c => c.asOf === second.asOf));

  // A different view sees the update. Even a successful but wrong-version Core reply
  // must not supply a detail to the original reader, or change that reader's pin.
  asOf = 'd'.repeat(64);
  const other = await f.service.authorizeDashboardView({ projectId: p.projectId }, origin);
  const next = await other({ view: 'factgraph' }, () => true);
  assert.notEqual(next.asOf, second.asOf);
  const click = read => read({ view: 'fact', factId: targetId }, () => true);
  await assert.rejects(click(reader));
  assert.equal(factCalls.at(-1).asOf, second.asOf);
  assert.equal((await click(other)).asOf, next.asOf);
  assert.equal(factCalls.at(-1).asOf, next.asOf);
  wrongId = true;
  await assert.rejects(click(other));
  wrongId = false;
  incomplete = true;
  await assert.rejects(other({ view: 'factgraph' }, () => true));
  incomplete = false;

  // The active grant caches the complete payload including its version. A same-size
  // edit in place does not change the directory stamp and must still miss the cache.
  f.research.projectWorkerMonitor = () => ({ state: 'active' });
  await f.service.assign({ task: 'Synthetic fixture', workerId: 'worker-1' }, p.context);
  await f.service.start({ projectId: p.projectId, workerId: 'worker-1' }, p.context);
  const dashboard = f.service.workspaceDashboard, scope = await dashboard.current(() => true);
  assert.equal(scope.state, 'active');
  const read = route => dashboard.read(dashboardSelection(route), scope.generation, () => true);
  const dir = path.join(f.dataDir, 'context/projects', p.projectId, 'shared/fact_graph/facts');
  const file = path.join(dir, targetId + '.md');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file, 'before');
  const active = await read('/api/factgraph');
  assert.equal(active.asOf, next.asOf);
  const calls = indexCalls.length;
  assert.equal((await read('/api/factgraph')).asOf, active.asOf);
  assert.equal(indexCalls.length, calls);
  assert.equal((await read('/api/fact/' + targetId)).asOf, active.asOf);
  assert.equal(factCalls.at(-1).asOf, active.asOf);
  await fs.writeFile(file, 'after!');
  asOf = 'e'.repeat(64);
  assert.equal((await read('/api/factgraph')).asOf, asOf);
  assert.equal(indexCalls.length, calls + 4);
  assert.equal((await read('/api/fact/' + targetId)).asOf, asOf);
  assert.equal(factCalls.at(-1).asOf, asOf);
});

test('M-07 workspace routes and monitor enforce strict factId validation and generation checks on /api/fact/:factId', async () => {
  const fid = '0123456789abcdef';
  assert.deepEqual(dashboardSelection(`/api/fact/${fid}`), { view: 'fact', factId: fid });
  assert.equal(dashboardSelection('/api/fact/not-a-hex-id'), undefined);
  assert.equal(dashboardSelection('/api/fact/0123456789abcdef/extra'), undefined);

  const handlers = new Map();
  const scope = { state: 'active', projectId: 'project-m07', generation: 'gen-1' };
  const stamp = Object.freeze({
    appId: 'hana-math', agentId: null, document: null,
    principal: Object.freeze({ appId: 'hana-math', kind: 'app', credentialKind: 'app_surface_session', connectionKind: 'local', credentialId: 'sess-1' }),
  });
  registerWorkspaceDashboardRoutes({ get(path, h) { handlers.set(path, h); } }, {
    current: () => scope,
    read: async (selection, gen) => {
      if (gen !== scope.generation) return { state: 'unavailable' };
      if (selection.view === 'fact') return { id: selection.factId, author: 'worker-1', problem_id: 'project-m07', statement: 'S', proof: 'P', intuition: '', predecessors: [], depth: 0 };
      if (selection.view === 'overview') return { channel_counts: {}, facts_by_author: {}, verdicts: {} };
      return { nodes: [], edges: [], max_depth: 0 };
    },
  });
  const factHandler = handlers.get('/workspace-monitor/api/fact/:factId');
  assert.ok(factHandler);
  const send = (pathname, headers = { 'x-hana-math-monitor-generation': 'gen-1' }) => factHandler({
    req: { raw: new Request(`http://fixture.invalid${pathname}`, { headers }) },
    get: () => stamp,
  });
  const okRes = await send(`/workspace-monitor/api/fact/${fid}`);
  assert.equal(okRes.status, 200);
  assert.equal((await okRes.json()).proof, 'P');
  assert.equal((await send('/workspace-monitor/api/fact/bad')).status, 400);
  assert.equal((await send(`/workspace-monitor/api/fact/${fid}`, { 'x-hana-math-monitor-generation': 'stale' })).status, 409);

  // Monitor readFact succeeds for current scope and rejects invalid factIds.
  const listeners = new Map();
  const stub = { hidden: false, addEventListener: (k, fn) => listeners.set(k, fn), removeEventListener() {} };
  const monitor = createWorkspaceMonitor({
    ready: async () => {},
    fetch: async (url, init) => {
      if (url === '/workspace-monitor/current') return Response.json(scope);
      if (url === '/workspace-monitor/api/overview') return Response.json({ channel_counts: {}, facts_by_author: {}, verdicts: {} });
      if (url.startsWith('/workspace-monitor/api/fact/')) return send(url, init.headers);
      return new Response(null, { status: 404 });
    },
  }, { clear() {}, render() {}, status() {}, graphValidated() {} }, { visibility: stub, lifecycle: stub, interval: 60000 });
  await new Promise(r => setImmediate(r));
  const loaded = await monitor.readFact(fid);
  assert.equal(loaded.id, fid);
  assert.equal(loaded.proof, 'P');
  await assert.rejects(monitor.readFact('bad-id'));
  monitor.dispose();
});

test('M-07 collectProjectGraph supports 3157 facts and 8616 edges within updated 4096-fact cap', async () => {
  assert.ok(GRAPH_FACT_LIMIT >= 3157 && GRAPH_EDGE_LIMIT >= 8616);
  const scale = buildScaleGraph(3157, 8616);
  const rows = scale.nodes.map(n => ({ fact_id: n.id, predecessors: n.predecessors }));
  const snapshot = await collectProjectGraph({
    projectId: 'project-m07',
    now: () => 123456,
    changed: () => false,
    readPage: async options => ({ projectId: 'project-m07', ...fixtureFactPage(rows, options, 'project-m07') }),
  });
  assert.equal(snapshot.facts.length, 3157);
  assert.equal(snapshot.facts.reduce((sum, f) => sum + f.predecessors.length, 0), 8616);
});

test('workspace dashboard transport, saved and archived snapshot paths all serve /api/fact/:factId and retry busy/generation conflicts', async () => {
  const [{ createWorkspaceDashboard, workspaceProjectBusy }, { withPublishedWorkspaceDashboard }] = await Promise.all([
    import('../packages/hana-math/dashboard-monitor-transport.mjs'),
    import('../packages/hana-math/workspace-snapshot-publication.mjs'),
  ]);
  const fid = '0123456789abcdef';
  const factPayload = { id: fid, author: 'worker-4', problem_id: 'project-m07', statement: 'Full S', proof: 'Full Proof', intuition: 'I', predecessors: [], depth: 2 };
  const ticket = Object.freeze({ status: 'selected', selection: 'sel-1', generation: 'g1' });
  const grant = {
    projectId: 'project-m07',
    read: async (selection) => {
      if (selection.view === 'fact' && selection.factId === fid) return factPayload;
      return { channel_counts: {}, facts_by_author: {}, verdicts: {} };
    },
  };
  const live = createWorkspaceDashboard({
    workspaceMonitor: {
      current: () => ticket,
      read: () => ({ status: 'ok', lifecycle: 'active', projectId: 'project-m07' }),
    },
    lookupReader: () => grant,
  });
  const cur = live.current(() => true);
  assert.equal(cur.state, 'active');
  const activeFact = await live.read(Object.freeze({ view: 'fact', factId: fid }), cur.generation, () => true);
  assert.deepEqual(activeFact, factPayload);
  assert.deepEqual(await live.read(Object.freeze({ view: 'fact', factId: 'not-hex' }), cur.generation, () => true), { state: 'unavailable' });

  // Saved state serves /api/fact/:factId
  const savedReader = Object.freeze({
    projectId: 'project-m07', asOf: Date.now(),
    authorize: async () => {},
    read: async (sel) => sel.view === 'fact' && sel.factId === fid ? factPayload : { channel_counts: {}, facts_by_author: {}, verdicts: {} },
  });
  const savedDashboard = withPublishedWorkspaceDashboard({
    live: { current: () => ({ state: 'idle' }), read: async () => ({ state: 'unavailable' }) },
    archive: { latest: () => null, barrier: () => null, read: () => null },
    allowed: () => true,
    authorize: async () => {},
    epoch: () => 1,
    getSaved: () => savedReader,
  });
  const savedCur = await savedDashboard.current(() => true);
  assert.equal(savedCur.state, 'saved');
  assert.deepEqual(await savedDashboard.read(Object.freeze({ view: 'fact', factId: fid }), savedCur.generation, () => true), factPayload);

  // Archived snapshot state serves /api/fact/:factId via readFact hook
  const archivedTicket = Object.freeze({ projectId: 'project-m07', endedAt: Date.now() - 1000, scopeSeal: 's' });
  const archivedDashboard = withPublishedWorkspaceDashboard({
    live: { current: () => ({ state: 'idle' }), read: async () => ({ state: 'unavailable' }) },
    archive: { latest: () => archivedTicket, barrier: () => ({ state: 'published', endedAt: archivedTicket.endedAt }), read: () => ({ channel_counts: {}, facts_by_author: {}, verdicts: {} }) },
    allowed: () => true,
    authorize: async () => {},
    epoch: () => 1,
    readFact: async (projectId, sel) => projectId === 'project-m07' && sel.factId === fid ? factPayload : workspaceProjectBusy,
  });
  const archCur = await archivedDashboard.current(() => true);
  assert.equal(archCur.state, 'snapshot');
  assert.deepEqual(await archivedDashboard.read(Object.freeze({ view: 'fact', factId: fid }), archCur.generation, () => true), factPayload);

  // A published large-graph panel has an inventory witness separate from the
  // fact-index version. Its detail reader must receive the archived witness.
  const ticketWithRevision = { ...archivedTicket, inventoryRevision: 'a'.repeat(64) };
  const panel = { nodes: [], edges: [], max_depth: 0, detailOnDemand: true };
  let currentTicket = ticketWithRevision;
  const pinnedArchive = withPublishedWorkspaceDashboard({
    live: { current: () => ({ state: 'idle' }) },
    archive: { latest: () => currentTicket, read: () => panel },
    allowed: () => true, authorize: async () => {}, epoch: () => 1,
    readFact: async (projectId, sel, guard, revision) => ({ ...factPayload, asOf: revision }),
  });
  const pinned = await pinnedArchive.current(() => true);
  const pinnedRead = route => pinnedArchive.read(dashboardSelection(route), pinned.generation, () => true);
  assert.equal((await pinnedRead('/api/factgraph')).asOf, ticketWithRevision.inventoryRevision);
  assert.equal((await pinnedRead(`/api/fact/${fid}`)).asOf, ticketWithRevision.inventoryRevision);
  assert.equal(panel.asOf, undefined);
  currentTicket = archivedTicket;
  const legacy = await pinnedArchive.current(() => true);
  assert.deepEqual(await pinnedArchive.read(dashboardSelection('/api/factgraph'), legacy.generation, () => true), panel);
  assert.deepEqual(await pinnedArchive.read(dashboardSelection('/api/fact/' + fid), legacy.generation, () => true), { state: 'unavailable' });

  // Monitor readFact retries transient project_busy and generation rotation cleanly
  let currentGen = 'gen-1', factCalls = 0;
  const listeners = new Map();
  const stub = { hidden: false, addEventListener: (k, fn) => listeners.set(k, fn), removeEventListener() {} };
  const monitor = createWorkspaceMonitor({
    ready: async () => {},
    fetch: async (url, init) => {
      if (url === '/workspace-monitor/current') return Response.json({ state: 'active', projectId: 'project-m07', generation: currentGen });
      if (url === '/workspace-monitor/api/overview') return Response.json({ channel_counts: {}, facts_by_author: {}, verdicts: {} });
      if (url === `/workspace-monitor/api/fact/${fid}`) {
        factCalls += 1;
        if (factCalls === 1) return Response.json({ state: 'unavailable', reason: 'project_busy' }, { status: 409 });
        if (factCalls === 2) { currentGen = 'gen-2'; return Response.json({ state: 'unavailable' }, { status: 409 }); }
        assert.equal(init.headers['x-hana-math-monitor-generation'], 'gen-2');
        return Response.json(factPayload);
      }
      return new Response(null, { status: 404 });
    },
  }, { clear() {}, render() {}, status() {}, graphValidated() {} }, { visibility: stub, lifecycle: stub, interval: 60000, setTimer: (fn, ms) => setTimeout(fn, ms > 5000 ? ms : 5), clearTimer: clearTimeout });
  await new Promise(r => setImmediate(r));
  const recovered = await monitor.readFact(fid);
  assert.equal(recovered.proof, 'Full Proof');
  assert.equal(factCalls, 3);
  monitor.dispose();
});
