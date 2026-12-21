// Software DOM + chart stubs, real registered workspace routes, monitor and app view.
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate as flush } from 'node:timers/promises';

const root = process.env.SIGMA_TEST_ROOT ? pathToFileURL(path.resolve(process.env.SIGMA_TEST_ROOT) + '/') : new URL('../', import.meta.url);
const appFile = name => new URL(`packages/hana-math/${name}`, root);
const { registerWorkspaceDashboardRoutes } = await import(appFile('workspace-dashboard-routes.mjs'));
const { mountWorkspaceDashboard, mountDashboard } = await import(appFile('ui/dashboard/app.js'));
const { createWorkspaceMonitor } = await import(appFile('ui/dashboard/workspace-monitor.mjs'));

class Node {
  children = []; dataset = {}; style = {}; className = ''; parentNode = null; text = '';
  classList = {
    contains: name => this.className.split(/\s+/).includes(name),
    toggle: (name, on) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      if (on ?? !set.has(name)) set.add(name); else set.delete(name);
      this.className = [...set].join(' ');
    },
    add: name => this.classList.toggle(name, true),
  };
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.replaceChildren(); this.text = String(text); }
  append(...children) { for (const child of children) this.appendChild(typeof child === 'string' ? Object.assign(new Node(), { text: child }) : child); }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, at) { child.remove(); child.parentNode = this; this.children.splice(at ? this.children.indexOf(at) : this.children.length, 0, child); return child; }
  replaceChildren(...children) { for (const child of [...this.children]) child.remove(); this.text = ''; this.append(...children); }
  remove() { const parent = this.parentNode; if (parent) parent.children.splice(parent.children.indexOf(this), 1); this.parentNode = null; }
  querySelector(selector) { return this.children.find(child => child.classList.contains(selector.slice(1))) ?? this.children.map(child => child.querySelector(selector)).find(Boolean); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  setAttribute() {}
}

function dom() {
  const tabs = ['overview', 'graph', 'memory'];
  const links = tabs.map(tab => Object.assign(new Node(), { dataset: { tab }, className: tab === 'overview' ? 'active' : '' }));
  const panels = tabs.map(tab => Object.assign(new Node(), { id: `tab-${tab}` }));
  const elements = new Map(), document = new EventTarget(), window = new EventTarget();
  Object.assign(document, { hidden: false, body: new Node(), createElement(tag) {
    return tag === 'canvas' ? { getContext: () => ({ clearRect() {}, fillRect() {}, getImageData: () => ({ data: [0, 0, 0, 255] }) }) } : new Node();
  }, createTextNode: text => Object.assign(new Node(), { text }),
  querySelectorAll: selector => selector === '.nav-link' ? links : selector === '.tab' ? panels : [],
  querySelector(selector) {
    if (selector === '.nav-link.active') return links.find(link => link.classList.contains('active'));
    if (!elements.has(selector)) elements.set(selector, new Node());
    return elements.get(selector);
  } });
  const prior = Object.fromEntries(['document', 'window', 'getComputedStyle', 'echarts'].map(key => [key, globalThis[key]]));
  const chart = { setOption(opt) { this.series = opt.series[0]; }, resize() {}, on(event, handler) { this[event] = handler; }, off() {}, dispose() {} };
  Object.assign(globalThis, { document, window, getComputedStyle: () => ({ getPropertyValue: () => '#000' }),
    echarts: { init: () => chart } });
  return { document, window, chart, restore: () => Object.assign(globalThis, prior) };
}

test('authorized objective notebooks refresh on the selected topic, including vacant teams and generation changes', async t => {
  const { document, restore } = dom(), read = selector => document.querySelector(selector);
  const scope = { state: 'active', projectId: 'project-fixture', generation: 'g1' };
  const objective = { objectiveId: 'o1', title: 'Area', statement: 'Estimate $A$', leader: 'Iris', members: ['Iris', 'Dawn'],
    notes: 'Sharp constant', memory: [{ id: 'm1', author: 'Dawn', time: 1740000000000, content: 'Try a cutoff' }] };
  const team = { remaining: 0, capacity: 3, members: [
    { romanName: 'Iris', cost: 2, state: 'active', status: 'standby', objectiveId: 'o1', leader: true },
    { romanName: 'Dawn', cost: 1, state: 'active', status: 'verifying', objectiveId: 'o1', leader: false },
    { romanName: 'Noon', cost: 1, status: 'idle' },
  ] };
  const collaboration = { projectNotes: 'Project plan', objectives: [objective, { ...objective, objectiveId: 'o2', title: 'Vacant', leader: null,
    members: [], notes: 'Saved progress', memory: [] }] };
  const overview = { facts: 0, facts_by_author: {}, verdicts: {}, team, collaboration, updated_at: 1 };
  const calls = [];
  const view = mountWorkspaceDashboard(tab => monitor.select(tab));
  const monitor = createWorkspaceMonitor({ ready() {}, fetch(path) {
    calls.push(path);
    return Response.json(path.endsWith('/current') ? scope : overview);
  } }, view);
  t.after(() => { try { monitor.dispose(); view.dispose(); } finally { restore(); } });
  await flush();
  assert.match(read('#ov-workers').textContent, /0 \/ 3.*Area.*Iris.*占用 2 点.*待机Leader.*Dawn.*核验中.*Vacant.*暂无成员.*Noon.*空闲/);
  assert.doesNotMatch(read('#ov-cards').textContent, /子目标|频道/);
  read('#ov-workers').querySelector('.note-link').onclick(); await flush();
  assert.match(read('#mem-list').textContent, /Estimate.*Sharp constant.*Dawn.*Try a cutoff/);
  view.select('overview'); await flush();
  objective.notes = 'Revised notes';
  view.select('memory'); await flush();
  assert.match(read('#mem-list').textContent, /Revised notes/);
  read('#mem-subtabs').children[2].onclick();
  assert.match(read('#mem-list').textContent, /Saved progress/);
  read('#mem-subtabs').children[0].onclick();
  assert.match(read('#mem-list').textContent, /Project plan/);
  view.select('overview'); await flush();
  scope.generation = 'g2'; overview.collaboration = null;
  view.select('memory'); await flush();
  assert.doesNotMatch(read('#mem-list').textContent, /Project plan/);
  assert.match(read('#mem-list').textContent, /暂时无法/);
  assert.ok(calls.every(p => p.endsWith('/current') || p.endsWith('/api/overview')));
});

test('workspace, live preview and offline snapshot distinguish browsing a proof from adopting it', async t => {
  const { document, chart, restore } = dom(), read = selector => document.querySelector(selector);
  const scope = { state: 'active', projectId: 'project-fixture', generation: 'g1' };
  const [a, b, c] = ['a', 'b', 'c'].map(s => s.repeat(16));
  const proofs = [a, b].map((id, i) => ({ proofId: 'p' + i, objectiveId: 'o' + i, author: 'Iris', predecessors: [id],
    proof: 'Proof ' + i, intuition: 'Idea ' + i, externalRefs: [{ title: 'Ref ' + i }] }));
  const graph = i => ({ max_depth: 1, nodes: [
    ...[a, b].map(id => ({ id, title: 'Lemma ' + id[0], depth: 0, statement: id, predecessors: [], proof: 'Base' })),
    { id: c, depth: 1, statement: '$A$', title: 'Bound', activeProofId: proofs[i].proofId, proofs, ...proofs[i] },
  ], edges: [{ source: proofs[i].predecessors[0], target: c }] });
  const detail = read('#fact-detail');
  const pick = () => chart.click({ dataType: 'node', data: chart.series.data[2] });
  const browse = () => {
    pick();
    assert.match(detail.textContent, /Bound.*当前采用.*Proof 0.*Idea 0.*Ref 0/);
    assert.equal(detail.querySelector('.pred-link').textContent, 'Lemma a');
    detail.querySelector('.proof-choices').children[1].onclick();
    assert.match(detail.textContent, /备选.*Proof 1.*Idea 1.*Ref 1/);
    assert.equal(detail.querySelector('.pred-link').textContent, 'Lemma b');
    assert.doesNotMatch(detail.textContent, /Proof 0|Lemma a/);
    assert.deepEqual(chart.series.links, [{ source: a, target: c }]);
    detail.querySelector('.pred-link').onclick();
    assert.equal(detail.querySelector('.fid').textContent, b);
    pick();
  };
  const view = mountWorkspaceDashboard(() => {});
  t.after(restore);
  view.select('graph');
  for (const i of [0, 1]) {
    const data = graph(i);
    view.render({ scope, tab: 'graph', data }); view.graphValidated(scope, data);
    if (!i) browse();
  }
  assert.match(detail.textContent, /当前采用.*Proof 1/);
  assert.deepEqual(chart.series.links, [{ source: b, target: c }]);
  view.dispose();
  const offline = mountDashboard({ snapshot: { projectId: scope.projectId, capturedAt: 1760000000000, graph: graph(0) } });
  browse(); offline();
  let liveGraph = graph(0);
  const stop = mountDashboard({ request: async () => Response.json(liveGraph) });
  try {
    await flush(); browse();
    liveGraph = graph(1);
    document.querySelectorAll('.nav-link')[1].onclick(); await flush();
    assert.match(detail.textContent, /当前采用.*Proof 1/);
  } finally { stop(); }
});

test('saved verification click waits for recheck and opens the exact fact despite a shared prefix', async t => {
  const { document, window, restore } = dom(), read = selector => document.querySelector(selector);
  let monitor, view;
  t.after(() => { try { monitor?.dispose(); view?.dispose(); } finally { restore(); } });
  const scope = { state: 'saved', projectId: 'project-fixture', generation: 'saved-generation', asOf: 1767323045678 };
  const ids = ['0123456789000001', '0123456789000002'];
  const graph = { max_depth: 1, edges: [], nodes: ids.map((id, i) => ({ id, depth: 0, predecessors: [], proof: `exact proof ${i + 1}` })) };
  const overview = { facts: 2, facts_with_predecessors: 0, channel_counts: {}, facts_by_author: {}, verdicts: {}, updated_at: 1 };
  const handlers = new Map(), calls = [];
  const proofRead = Promise.withResolvers(); let holdGraph = true;
  registerWorkspaceDashboardRoutes({ get: (route, handler) => handlers.set(route, handler) }, {
    current: () => scope,
    async read(selection, generation, guard) {
      assert.equal(generation, scope.generation); assert.equal(guard(), true);
      if (selection.view === 'overview') return overview;
      if (selection.view === 'channels') return { channels: [{ kind: 'verification', count: 1 }] };
      if (selection.view === 'channel') return { entries: [{ id: 'entry', fact_id: ids[1], claim: 'fixture verification' }] };
      assert.equal(selection.view, 'factgraph');
      if (holdGraph) await proofRead.promise;
      return graph;
    },
  });
  const stamp = { appId: 'hana-math', agentId: null, document: null, principal: { kind:'app', appId:'hana-math', credentialKind:'app_surface_session', connectionKind:'local', credentialId:'fixture' } };
  view = mountWorkspaceDashboard((tab, channel) => monitor.select(tab, channel));
  monitor = createWorkspaceMonitor({ ready() {}, fetch(route, init) {
    calls.push(route.slice('/workspace-monitor'.length));
    return handlers.get(route)({ req: { raw: new Request('http://fixture.invalid' + route, init) }, get: () => stamp });
  } }, view, { visibility: document, lifecycle: window });
  await flush();
  assert.equal(read('#landing-state').textContent, '当前已保存结果（只读）');
  assert.equal(read('#refresh-note').textContent, `读取基准时间 ${new Date(scope.asOf).toISOString()}`);
  view.select('memory'); await flush();
  const button = read('#mem-list').querySelector('.fid');
  assert.equal(button.textContent, ids[0].slice(0, 10)); // Intentionally ambiguous display label.
  button.onclick(); await flush();
  assert.equal(read('#fact-detail').querySelector('.fid'), undefined);
  assert.deepEqual(calls.slice(-2), ['/current', '/api/factgraph']);
  holdGraph = false; proofRead.resolve(); await flush();
  assert.equal(calls.at(-1), '/current');
  assert.equal(read('#fact-detail').querySelector('.fid').textContent, ids[1]);
  assert.match(read('#fact-detail').textContent, /exact proof 2/);
  assert.doesNotMatch(read('#fact-detail').textContent, /exact proof 1/);
  assert.equal(read('#refresh-note').textContent, `读取基准时间 ${new Date(scope.asOf).toISOString()}`);
});
