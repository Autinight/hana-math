import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createWorkspaceMonitor, WORKSPACE_POLL_INTERVAL_MS as interval } from '../packages/hana-math/ui/dashboard/workspace-monitor.mjs';

const prefix = '/workspace-monitor';
const genHeader = 'x-hana-math-monitor-generation';
const deadline = 30_000;
const active = (projectId, generation = `gen-${projectId}`) => ({ state: 'active', projectId, generation });
const snapshot = (projectId, generation = `snapshot-${projectId}`) => ({ state: 'snapshot', projectId, generation, endedAt: 1760000000123 });
const saved = (projectId = 'project-a', generation = 'scope-a', asOf = 1795312000123) => ({ state: 'saved', projectId, generation, asOf });
const ok = json => ({ ok: true, status: 200, json: async () => structuredClone(json) });
const overview = (project, facts) => ({ project, facts, facts_with_predecessors: 0,
  facts_by_author: {}, channel_counts: {}, verdicts: {} });
const graph = (id, proof = 'Opaque proof') => ({ nodes: [{ id, proof }], edges: [], max_depth: 0 });
const entries = (claim) => ({ entries: [{ claim }] });
const paths = calls => calls.map(call => call.path.slice(prefix.length));

function clock() {
  let now = 0, ordinal = 0;
  const timers = new Map();
  return {
    setTimer(fn, ms) { timers.set(++ordinal, { at: now + ms, fn }); return ordinal; },
    clearTimer(id) { timers.delete(id); },
    count: () => timers.size,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next) break;
        const [key, { at, fn }] = next;
        timers.delete(key); now = at; fn(); await flush();
      }
      now = end;
      await flush();
    },
  };
}

function fixture(t, initial = { state: 'idle' }) {
  const visibility = new EventTarget(); visibility.hidden = false;
  const lifecycle = new EventTarget(), c = clock(), requests = [], running = new Set();
  const events = [], statuses = [], commits = [];
  const UI = { badge: null, graph: null, detail: null, memory: null, selectedChannel: null, renderedEntries: null, overview: null };
  let target = initial, respond, handshakeCount = 0;
  const base = new Map([
    ['/api/overview', generation => overview(generation, 1)],
    ['/api/factgraph', generation => graph(generation)],
    ['/api/channels', () => ({ channels: [{ kind: 'direction', count: 1 }, { kind: 'verification', count: 1 }] })],
    ['/api/channel/direction', () => entries('first direction')],
    ['/api/channel/verification', () => entries('verification body')],
  ]);
  const hana = {
    async ready() { handshakeCount++; },
    get document() { assert.fail('monitor must not call document methods'); },
    get surface() { assert.fail('monitor must not call surface methods'); },
    api: { async fetch(path, init) {
      assert.ok(handshakeCount > 0);
      assert.equal(init.method, 'GET'); assert.equal(init.cache, 'no-store');
      assert.ok(path.startsWith(prefix));
      assert.equal([...running].filter(s => !s.aborted).length, 0, 'overlapping non-aborted fetches');
      const sub = path.slice(prefix.length), generation = init.headers?.[genHeader];
      if (sub === '/current') assert.equal(generation, undefined);
      else assert.deepEqual(init.headers, { [genHeader]: target.generation });
      const call = { path, sub, generation, signal: init.signal };
      requests.push(call);
      running.add(call.signal);
      try {
        const override = respond?.(call);
        if (override !== undefined) return await override;
        if (sub === '/current') return ok(target);
        const reply = base.get(sub); assert.ok(reply, `unexpected path: ${sub}`);
        return ok(reply(generation));
      } finally { running.delete(call.signal); }
    } },
  };
  const view = {
    clear() { events.push({ kind: 'clear' }); for (const key of Object.keys(UI)) UI[key] = null; },
    status(value) { statuses.push(value); events.push({ kind: 'status', value }); },
    render(value) {
      commits.push(value); events.push({ kind: 'commit', value }); UI.badge = value.scope.projectId;
      if (value.tab === 'overview') UI.overview = value.data;
      if (value.tab === 'graph') { UI.graph = value.data; }
      if (value.tab === 'memory') {
        if (value.changes.data) UI.memory = value.data;
        if (value.changes.channel) UI.selectedChannel = value.channel;
        if (value.changes.entries) UI.renderedEntries = value.entries;
      }
    },
  };
  let monitor;
  function open() {
    const transport = { ready: () => hana.ready(), fetch: (path, init) => hana.api.fetch(path, init) };
    monitor = createWorkspaceMonitor(transport, view, { visibility, lifecycle, deadline, setTimer: c.setTimer, clearTimer: c.clearTimer });
    return monitor;
  }
  t.after(() => monitor?.dispose());
  return { c, requests, commits, statuses, events, UI, open, setTarget: v => { target = v; }, setResponse: fn => { respond = fn; },
    base,
    handshakeCount: () => handshakeCount,
    hide(hidden) { visibility.hidden = hidden; visibility.dispatchEvent(new Event('visibilitychange')); },
    page(event) { lifecycle.dispatchEvent(new Event(event)); },
    lastStatus: () => statuses.at(-1),
  };
}

test('missing page transport is unsupported, not idle, and never falls back to a generic Hana route', async () => {
  for (const transport of [null, { ready: () => assert.fail('generic ready'), api: { fetch: () => assert.fail('generic fetch') } }]) {
    const effects = [];
    const monitor = createWorkspaceMonitor(transport, {
      clear() { effects.push('clear'); },
      render() { assert.fail('unexpected render without page transport'); },
      status(value) { effects.push(value); },
    }, { setTimer: () => assert.fail('scheduled without page transport') });
    monitor.select('memory', 'direction');
    monitor.dispose();
    await flush();
    assert.deepEqual(effects, ['clear', { state: 'unsupported', text: '当前版本无法连接实时研究看板' }]);
  }
});

test('workspace discovers idle → active without a bind, polls beyond fifteen minutes, and clears paused or completed state', async t => {
  const f = fixture(t); f.open(); await flush();
  assert.deepEqual(paths(f.requests), ['/current']);
  assert.equal(f.lastStatus().state, 'idle');
  f.setTarget(active('A'));
  await f.c.advance(interval);
  assert.equal(f.UI.badge, 'A');
  await f.c.advance(16 * 60 * 1000);
  assert.equal(f.commits.length, 1, 'an unchanged view stays open');
  f.setTarget({ state: 'idle' }); await f.c.advance(interval);
  assert.equal(f.UI.badge, null); assert.equal(f.UI.overview, null); assert.equal(f.lastStatus().state, 'idle');
  f.setTarget(active('B')); await f.c.advance(interval);
  assert.equal(f.UI.badge, 'B');
  f.setTarget({ state: 'idle' }); await f.c.advance(interval);
  assert.equal(f.UI.badge, null);
});

test('snapshot rechecks fresh authority, preserves the selected tab, and yields to the active selection', async t => {
  const f = fixture(t, active('A')), monitor = f.open(); await flush();
  monitor.select('graph'); await flush();
  assert.equal(f.UI.graph.nodes[0].id, 'gen-A');
  const pending = Promise.withResolvers();
  // Even if the backend reuses the token, active data must not be a snapshot.
  const terminal = { ...snapshot('A', 'gen-A'), projectName: 'Opaque A title' };
  f.setTarget(terminal);
  f.setResponse(call => call.sub === '/api/factgraph' ? pending.promise : undefined);
  const reads = f.requests.length;
  await f.c.advance(interval);
  assert.equal(f.UI.graph, null); assert.equal(f.UI.overview, null);
  assert.deepEqual(paths(f.requests.slice(reads)), ['/current', '/api/factgraph']);
  pending.resolve(ok(graph('canonical-final'))); await flush();
  assert.deepEqual(f.commits.at(-1).scope, terminal);
  assert.equal(f.UI.graph.nodes[0].id, 'canonical-final');
  assert.equal(f.lastStatus().state, 'snapshot');

  const late = Promise.withResolvers(), start = f.commits.length;
  f.setResponse(call => call.sub === '/api/factgraph' && call.generation === terminal.generation ? late.promise : undefined);
  await f.c.advance(interval);
  f.setTarget(active('B'));
  late.resolve(ok(graph('must-not-paint'))); await flush();
  assert.deepEqual(f.commits.slice(start).map(({ scope, tab }) => [scope.state, scope.projectId, tab]), [['active', 'B', 'graph']]);
  assert.equal(f.UI.graph.nodes[0].id, 'gen-B');
  assert.equal(f.lastStatus().state, 'active');
});

test('malformed snapshots never reach a business GET and a valid unnamed snapshot recovers', async t => {
  const f = fixture(t); f.open(); await flush();
  const valid = snapshot('A');
  const missingTime = { ...valid, endedAt: undefined };
  for (const target of [missingTime, { ...valid, generation: '' }]) {
    const start = f.requests.length;
    f.setTarget(target); await f.c.advance(interval);
    assert.deepEqual(paths(f.requests.slice(start)), ['/current']);
    assert.equal(f.UI.badge, null);
    assert.deepEqual(f.lastStatus(), failure('发现 GET：HTTP 200：响应无法使用'));
  }
  assert.equal(f.commits.length, 0);
  f.setTarget(valid); await f.c.advance(interval);
  assert.deepEqual(f.commits.at(-1).scope, valid);
  assert.equal(f.UI.badge, 'A'); assert.equal(f.lastStatus().state, 'snapshot');
});

test('saved uses all protected tabs; a changed reading basis invalidates the in-flight body even with the same generation', async t => {
  const first = saved(), f = fixture(t, first), monitor = f.open(); await flush();
  assert.equal(f.lastStatus().state, 'saved');
  assert.deepEqual(f.commits.at(-1).scope, first);
  monitor.select('memory', 'verification'); await flush();
  assert.deepEqual(paths(f.requests).slice(-4), ['/current', '/api/channels', '/api/channel/verification', '/current']);
  assert.equal(f.UI.renderedEntries[0].claim, 'verification body');
  monitor.select('graph'); await flush();
  assert.deepEqual(paths(f.requests).slice(-3), ['/current', '/api/factgraph', '/current']);
  assert.deepEqual(f.commits.map(x => x.tab), ['overview', 'memory', 'graph']);

  const withheld = Promise.withResolvers(), start = f.commits.length;
  f.setResponse(call => call.sub === '/api/factgraph' ? withheld.promise : undefined);
  await f.c.advance(interval);
  const later = { ...first, asOf: first.asOf + 1 };
  f.setTarget(later); f.setResponse(undefined);
  withheld.resolve(ok(graph('outgoing-saved'))); await flush();
  assert.deepEqual(f.commits.slice(start).map(x => x.scope), [later]);
  assert.notEqual(f.UI.graph.nodes[0].id, 'outgoing-saved');
  for (const replacement of [snapshot(first.projectId, first.generation), active(first.projectId, first.generation)]) {
    f.setTarget(replacement); await f.c.advance(interval);
    assert.deepEqual(f.commits.at(-1).scope, replacement);
  }
});

test('active tab refreshes; unchanged graph and memory body are preserved, including an explicitly selected channel', async t => {
  const f = fixture(t, active('A')), monitor = f.open(); await flush();
  f.base.set('/api/overview', () => overview('A', 2)); await f.c.advance(interval);
  assert.equal(f.UI.overview.facts, 2);
  monitor.select('graph'); await flush();
  const oldGraph = f.UI.graph;
  f.UI.detail = { open: true, text: 'currently reading' };
  await f.c.advance(interval);
  assert.equal(f.UI.graph, oldGraph);
  assert.equal(f.UI.detail.text, 'currently reading');
  f.base.set('/api/factgraph', () => graph('second')); await f.c.advance(interval);
  assert.equal(f.UI.graph.nodes[0].id, 'second');
  monitor.select('memory', 'verification'); await flush();
  assert.equal(f.UI.selectedChannel, 'verification');
  const body = f.UI.renderedEntries;
  assert.deepEqual(paths(f.requests).slice(-4), ['/current', '/api/channels', '/api/channel/verification', '/current']);
  f.base.set('/api/channels', () => ({ channels: [{ kind: 'direction', count: 2 }, { kind: 'verification', count: 1 }] }));
  await f.c.advance(interval);
  assert.equal(f.UI.memory.channels[0].count, 2); assert.equal(f.UI.renderedEntries, body);
  assert.equal(f.commits.at(-1).changes.entries, false);
  f.base.set('/api/channel/verification', () => entries('new verification body'));
  await f.c.advance(interval);
  assert.equal(f.UI.selectedChannel, 'verification'); assert.equal(f.UI.renderedEntries[0].claim, 'new verification body');
  f.setTarget(active('A', 'gen-new-incarnation'));
  await f.c.advance(interval);
  assert.equal(f.UI.detail, null); assert.equal(f.UI.graph, null);
  assert.equal(f.UI.selectedChannel, 'direction', 'generation changes clear selection even when project id repeats');
});

test('late A response is not painted after the route rotates; clear old badge, proof and memory before B commits', async t => {
  const f = fixture(t, active('A')), monitor = f.open(); await flush();
  monitor.select('memory'); await flush();
  monitor.select('graph'); await flush();
  f.UI.detail = { text: 'old A proof' };
  const pending = Promise.withResolvers();
  f.setResponse(call => call.sub === '/api/factgraph' && call.generation === 'gen-A' ? pending.promise : undefined);
  await f.c.advance(interval);
  assert.equal(f.requests.at(-1).generation, 'gen-A');
  const previous = f.events.length;
  f.setTarget(active('B')); pending.resolve(ok(graph('late A'))); await flush();
  const events = f.events.slice(previous);
  assert.equal(events[0].kind, 'clear');
  assert.deepEqual(events.filter(row => row.kind === 'commit').map(row => row.value.scope.projectId), ['B']);
  assert.equal(f.UI.badge, 'B'); assert.equal(f.UI.detail, null);
  assert.equal(f.UI.memory, null); assert.equal(f.UI.renderedEntries, null);
  assert.equal(f.UI.graph.nodes[0].id, 'gen-B');
});

test('tab changes coalesce with an in-flight request and cannot paint the just-left panel', async t => {
  const f = fixture(t, active('A')), monitor = f.open(); await flush();
  const pending = Promise.withResolvers();
  f.setResponse(call => call.sub === '/api/factgraph' ? pending.promise : undefined);
  monitor.select('graph'); await flush();
  const started = f.requests.length;
  monitor.select('overview'); monitor.select('memory', 'direction'); monitor.select('memory', 'verification');
  assert.equal(f.requests.length, started);
  pending.resolve(ok(graph('not wanted'))); await flush();
  assert.deepEqual(f.commits.map(row => row.tab), ['overview', 'memory']);
  assert.deepEqual(paths(f.requests).slice(started), ['/current', '/current', '/api/channels', '/api/channel/verification', '/current']);
});

test('visibility preserves rendered view while pausing polls; pagehide and dispose clear and ignore stale replies', async t => {
  const f = fixture(t, active('A')), first = f.open(); await flush();
  const pending = Promise.withResolvers();
  let calls = 0;
  f.setResponse(call => call.sub === '/api/overview' && ++calls === 1 ? pending.promise : undefined);
  await f.c.advance(interval);
  const abandoned = f.requests.at(-1);
  f.hide(true);
  assert.equal(abandoned.signal.aborted, true); assert.equal(f.UI.badge, 'A'); assert.equal(f.c.count(), 0);
  await f.c.advance(interval * 2); assert.equal(f.requests.at(-1), abandoned);
  f.setTarget(active('B')); f.hide(false); await flush();
  assert.equal(f.UI.badge, 'B');
  pending.resolve(ok(overview('stale', 99))); await flush();
  assert.equal(f.UI.overview.project, 'gen-B');
  f.page('pagehide'); assert.equal(f.UI.badge, null); assert.equal(f.c.count(), 0);
  f.page('pageshow'); await flush(); assert.equal(f.UI.badge, 'B');
  first.dispose(); assert.equal(f.c.count(), 0); assert.equal(f.UI.badge, null);
  const second = f.open(); await flush();
  assert.equal(f.UI.badge, 'B'); assert.equal(f.handshakeCount(), 4);
  second.dispose(); const requestCount = f.requests.length;
  f.page('pageshow'); f.hide(false); await f.c.advance(interval * 2);
  assert.equal(f.requests.length, requestCount);
});

test('a timed-out read cannot replace a fresh overview', async t => {
  const f = fixture(t); f.open(); await flush();
  f.setTarget(active('B'));
  const hung = Promise.withResolvers();
  f.setResponse(call => call.sub === '/api/overview' ? hung.promise : undefined);
  await f.c.advance(interval); const request = f.requests.at(-1);
  await f.c.advance(deadline);
  assert.equal(request.signal.aborted, true); assert.equal(f.UI.badge, null);
  assert.equal(f.lastStatus().state, 'unavailable');
  hung.resolve(ok(overview('late', 99))); f.setResponse(undefined);
  await f.c.advance(interval);
  assert.equal(f.UI.badge, 'B'); assert.equal(f.UI.overview.facts, 1);
});

const failure = tail => ({ state: 'unavailable', text: `研究状态暂不可用 · ${tail}` });
const confidential = 'synthetic-private-body https://fixture.invalid/hidden?token=synthetic';
const rejectResponse = status => ({ ok: false, status, json() { assert.fail('must not read HTTP error bodies'); } });
const busyBody = { state: 'unavailable', reason: 'project_busy' };
const conflict = json => ({ ok: false, status: 409, json });

test('loss of permission during refresh clears the old view and withholds new data', async t => {
  const f = fixture(t, active('secret-project', 'secret-generation'));
  f.open(); await flush(); assert.equal(f.UI.badge, 'secret-project');
  f.base.set('/api/overview', generation => overview(generation, 2));
  let current = 0;
  f.setResponse(call => call.sub === '/current' && ++current === 2 ? rejectResponse(403) : undefined);
  await f.c.advance(interval);
  assert.equal(f.lastStatus().state, 'unavailable');
  assert.equal(f.UI.badge, null); assert.equal(f.UI.overview, null);
  assert.equal(f.commits.length, 1);
  assert.doesNotMatch(JSON.stringify(f.statuses), /secret-project|secret-generation/);
  f.setResponse(undefined); await f.c.advance(interval);
  assert.equal(f.lastStatus().state, 'active');
});

test('the dashboard recovers from a busy project and withdraws stale data on persistent failure', async t => {
  const f = fixture(t, active('A'));
  f.open(); await flush();
  assert.equal(f.UI.overview.facts, 1);
  f.setResponse(call => call.sub === '/api/overview' ? conflict(async () => busyBody) : undefined);
  await f.c.advance(interval);
  assert.match(f.lastStatus().text, /忙/);
  assert.equal(f.UI.overview.facts, 1);
  f.setResponse(undefined); f.base.set('/api/overview', generation => overview(generation, 2));
  await f.c.advance(interval);
  assert.equal(f.UI.overview.facts, 2); assert.equal(f.commits.length, 2);
  f.setResponse(call => call.sub === '/api/overview' ? conflict(async () => ({ ...busyBody, reason: 'unknown', private: confidential })) : undefined);
  await f.c.advance(interval * 5);
  assert.equal(f.UI.overview, null);
  assert.equal(f.lastStatus().state, 'unavailable');
  assert.doesNotMatch(f.lastStatus().text, /忙/);
  assert.doesNotMatch(JSON.stringify(f.statuses), /synthetic-private|fixture\.invalid|token/);
});

test('fact detail reports capacity without a generation retry or replacing the panel', async t => {
  const f = fixture(t, active('A')), monitor = f.open(); await flush();
  const route = '/api/fact/1111111111111111', before = f.requests.length;
  f.setResponse(call => call.sub === route ? conflict(async () => ({ state: 'unavailable', reason: 'ipc_capacity', resource: 'entries' })) : undefined);
  await assert.rejects(monitor.readFact('1111111111111111'));
  assert.deepEqual(paths(f.requests).slice(before), [route]);
  assert.match(f.lastStatus().text, /IPC.*条目/);
  assert.equal(f.UI.overview.facts, 1);
});

test('late busy JSON cannot replace a timed-out or suspended business read', async t => {
  for (const cancel of ['deadline', 'pagehide']) {
    const f = fixture(t, active('A'));
    const pending = Promise.withResolvers(); let bodyReads = 0;
    f.setResponse(call => call.sub === '/api/overview' ? conflict(() => { bodyReads++; return pending.promise; }) : undefined);
    f.open(); await flush(); assert.equal(bodyReads, 1);
    assert.equal(f.lastStatus().state, 'pending');
    if (cancel === 'deadline') {
      await f.c.advance(deadline);
      assert.equal(f.lastStatus().state, 'unavailable');
    } else f.page('pagehide');
    assert.equal(f.requests[1].signal.aborted, true);
    f.setResponse(undefined);
    if (cancel === 'deadline') await f.c.advance(interval);
    else { f.page('pageshow'); await flush(); }
    const count = f.requests.length;
    pending.resolve(busyBody); await flush();
    assert.equal(f.lastStatus().state, 'active'); assert.equal(f.commits.length, 1);
    assert.doesNotMatch(f.lastStatus().text, /忙/); assert.equal(f.requests.length, count);
  }
});

test('workspace monitor publishes catalog and switches projects via selectProject', async t => {
  const visibility = new EventTarget(); visibility.hidden = false;
  const lifecycle = new EventTarget(), c = clock();
  const family = [
    { projectId: 'project-alpha', role: 'parent', label: '主项目', state: 'active' },
    { projectId: 'project-beta', role: 'parent', label: 'Project Beta', state: 'active' },
  ];
  let currentScope = { state: 'active', projectId: 'project-alpha', generation: 'gen-alpha', projects: family };
  const projectEvents = [], commits = [], calls = [];
  const transport = {
    async ready() {},
    async fetch(path, init) {
      calls.push({ path, method: init.method, body: init.body });
      if (path === `${prefix}/current`) return ok(currentScope);
      if (path === `${prefix}/select`) {
        assert.equal(init.method, 'POST');
        const { projectId } = JSON.parse(init.body);
        if (projectId === 'project-beta') {
          currentScope = { state: 'active', projectId: 'project-beta', generation: 'gen-beta', projects: family };
          return ok(currentScope);
        }
        return { ok: false, status: 403, json: async () => ({ state: 'unavailable' }) };
      }
      if (path === `${prefix}/api/overview`) {
        const gen = init.headers[genHeader];
        return ok(overview(gen, gen === 'gen-beta' ? 7 : 2));
      }
      throw new Error(`unexpected ${path}`);
    },
  };
  const monitor = createWorkspaceMonitor(transport, {
    clear() {},
    render(payload) { commits.push(payload); },
    status() {},
    projects(list, activeId) { projectEvents.push({ list, activeId }); },
  }, { visibility, lifecycle, deadline, setTimer: c.setTimer, clearTimer: c.clearTimer, interval, deadline });
  t.after(() => monitor.dispose());
  await flush();
  assert.equal(commits.length, 1);
  assert.equal(commits[0].scope.projectId, 'project-alpha');
  assert.equal(commits[0].data.facts, 2);
  assert.deepEqual(projectEvents.at(-1), { list: family, activeId: 'project-alpha' });

  // Sibling state change updates projects callback without wiping/re-rendering unchanged overview.
  const updatedFamily = [family[0], { ...family[1], state: 'paused' }];
  currentScope = { ...currentScope, projects: updatedFamily };
  await c.advance(interval);
  assert.equal(commits.length, 1);
  assert.deepEqual(projectEvents.at(-1), { list: updatedFamily, activeId: 'project-alpha' });

  // Clicking another project switches the overview via POST /workspace-monitor/select.
  const switched = await monitor.selectProject('project-beta');
  assert.equal(switched, true);
  await flush();
  assert.equal(commits.length, 2);
  assert.equal(commits[1].scope.projectId, 'project-beta');
  assert.equal(commits[1].data.facts, 7);
  assert.deepEqual(projectEvents.at(-1), { list: family, activeId: 'project-beta' });
  assert.ok(calls.some(entry => entry.path === `${prefix}/select` && entry.method === 'POST'));
});

test('selectProject does not let an aborted in-flight poll wipe the new selection, and failed selection/read keeps the switcher usable', async t => {
  const visibility = new EventTarget(); visibility.hidden = false;
  const lifecycle = new EventTarget(), c = clock();
  const projects = [
    { projectId: 'project-a', role: 'parent', label: 'project-a', state: 'active' },
    { projectId: 'project-b', role: 'parent', label: 'project-b', state: 'active' },
    { projectId: 'project-stale', role: 'parent', label: 'project-stale', state: 'completed' },
  ];
  let currentScope = { state: 'active', projectId: 'project-a', generation: 'gen-a', projects };
  let failOverviewForGen = null;
  const holdFirstOverview = new Promise(() => {});
  let overviewCalls = 0;
  const projectEvents = [], commits = [], statuses = [];
  const transport = {
    async ready() {},
    async fetch(path, init) {
      if (path === `${prefix}/current`) return ok(currentScope);
      if (path === `${prefix}/select`) {
        const { projectId } = JSON.parse(init.body);
        if (projectId === 'project-stale') {
          // Prune stale project from next /current and return 409.
          currentScope = { ...currentScope, projects: projects.slice(0, 2) };
          return { ok: false, status: 409, json: async () => ({ state: 'unavailable' }) };
        }
        if (projectId === 'project-b') {
          currentScope = { state: 'active', projectId: 'project-b', generation: 'gen-b', projects: currentScope.projects };
          return ok(currentScope);
        }
        if (projectId === 'project-a') {
          currentScope = { state: 'active', projectId: 'project-a', generation: 'gen-a', projects: currentScope.projects };
          return ok(currentScope);
        }
        return { ok: false, status: 403, json: async () => ({ state: 'unavailable' }) };
      }
      if (path === `${prefix}/api/overview`) {
        const gen = init.headers[genHeader];
        overviewCalls += 1;
        if (overviewCalls === 1) {
          await new Promise((resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            holdFirstOverview.then(resolve, reject);
          });
        }
        if (failOverviewForGen === gen) {
          return { ok: false, status: 409, json: async () => ({ state: 'unavailable' }) };
        }
        return ok(overview(gen, gen === 'gen-b' ? 11 : 3));
      }
      throw new Error(`unexpected ${path}`);
    },
  };
  const monitor = createWorkspaceMonitor(transport, {
    clear() {},
    render(payload) { commits.push(payload); },
    status(payload) { statuses.push(payload); },
    projects(list, activeId) { projectEvents.push({ list, activeId }); },
  }, { visibility, lifecycle, deadline, setTimer: c.setTimer, clearTimer: c.clearTimer, interval, deadline });
  t.after(() => monitor.dispose());

  // First poll is suspended inside /api/overview; switch to project-b immediately.
  await flush();
  const switchedB = await monitor.selectProject('project-b');
  assert.equal(switchedB, true);
  await flush();
  assert.equal(commits.at(-1)?.scope.projectId, 'project-b');
  assert.equal(commits.at(-1)?.data.facts, 11);
  assert.equal(statuses.at(-1)?.state, 'active');

  // Clicking a cleared/stale project returns false, preserves project-b view, and prunes the stale pill.
  const pickedStale = await monitor.selectProject('project-stale');
  assert.equal(pickedStale, false);
  await flush();
  assert.equal(commits.at(-1)?.scope.projectId, 'project-b');
  assert.deepEqual(projectEvents.at(-1)?.list.map(p => p.projectId), ['project-a', 'project-b']);

  // If switching to project-a hits a 409 during overview read, the project switcher remains visible so the user can switch back.
  failOverviewForGen = 'gen-a';
  const switchedA = await monitor.selectProject('project-a');
  assert.equal(switchedA, true);
  await flush();
  assert.equal(statuses.at(-1)?.state, 'unavailable');
  assert.deepEqual(projectEvents.at(-1)?.list.map(p => p.projectId), ['project-a', 'project-b']);

  // Switching back to project-b recovers cleanly.
  failOverviewForGen = null;
  const recoveredB = await monitor.selectProject('project-b');
  assert.equal(recoveredB, true);
  await flush();
  assert.equal(commits.at(-1)?.scope.projectId, 'project-b');
  assert.equal(statuses.at(-1)?.state, 'active');
});
