import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWorkspaceDashboard, repaintDashboardTheme } from '../packages/hana-math/ui/dashboard/app.js';

class Element {
  children = []; style = {}; dataset = {}; attributes = {};
  classList = { toggle() {}, add() {} };
  appendChild(child) { this.children.push(child); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute(key, value) { this.attributes[key] = value; }
}

test('dashboard keeps selected details, refinement roles and closure highlights across refreshes', async t => {
  const elements = new Map(), get = key => {
    if (!elements.has(key)) elements.set(key, new Element());
    return elements.get(key);
  };
  const nav = ['overview', 'graph', 'memory'].map(tab => Object.assign(new Element(), { dataset: { tab } }));
  const colors = { '--orange': 'rgb(1,2,3)', '--red': 'rgb(4,5,6)', '--blue': 'rgb(7,8,9)', '--green': 'rgb(11,12,13)', '--rewired': 'rgb(17,18,19)' };
  const pixel = { clearRect() {}, fillRect() {}, getImageData() { return { data: this.fillStyle.match(/\d+/g)?.map(Number) ?? [50,50,50] }; } };
  let series, click;
  const chart = { on(event, handler) { click = handler; }, off() {}, dispose() {}, resize() {},
    setOption(option) { series = option.series[0]; }, getOption() { return { series: [series] }; } };
  const prior = Object.fromEntries(['window', 'document', 'getComputedStyle', 'echarts'].map(key => [key, globalThis[key]]));
  Object.assign(globalThis, { window: {}, echarts: { init: () => chart }, getComputedStyle: () => ({ getPropertyValue: key => colors[key] }),
    document: { body: new Element(), createElement: tag => tag === 'canvas' ? { getContext: () => pixel } : new Element(),
      createTextNode: textContent => ({ textContent }), querySelector: s => s === '.nav-link.active' ? nav[0] : get(s),
      querySelectorAll: s => s === '.nav-link' ? nav : [] } });
  const drawer = { mount() {}, refresh() {} };
  const pending = [];
  const view = mountWorkspaceDashboard(() => {}, { proofArtifacts: drawer, proofRefinement: drawer,
    fetchFact: id => new Promise(resolve => pending.push((asOf, proof) => resolve({ id, asOf, proof, statement: 'Same preview' }))) });
  t.after(() => { try { view.dispose(); } finally { Object.assign(globalThis, prior); } });
  const scope = { state: 'active', generation: 'g1', projectId: 'project-test' };
  view.render({ scope, tab: 'overview', data: { updated_at: 2, facts: 0, channel_counts: {}, facts_by_author: {}, verdicts: {} } });
  for (const id of ['#ov-channels', '#ov-authors', '#ov-verdicts']) assert.match(get(id).children[0].textContent, /^暂无/);
  nav[1].onclick();
  assert.deepEqual(nav.map(n => n.attributes['aria-pressed']), ['false', 'true', 'false']);
  const roles = ['added', 'pruned', 'revoke', 'replaced', 'rewired', 'retained'];
  const nodes = roles.map((id, i) => ({ id, depth: i, statement: id, proof: 'proof', predecessors: i ? [roles[i-1]] : [] }));
  const edges = roles.slice(1).map((target, i) => ({ source: roles[i], target }));
  const data = { nodes, edges, max_depth: 5, subgoals: [{ id: 'sg', status: 'active', dependsOnFactIds: [], solvedFactIds: [] }] };
  const render = graph => { view.render({ scope, tab: 'graph', data: graph }); view.graphValidated(scope, graph); };
  render(data);
  const researchGraph = series;
  view.setProofArtifactsState({ artifacts: [], permissions: { isCompleted: false } });
  view.setHighlightClosure(null);
  view.setRefinementOverlay(null);
  assert.equal(series, researchGraph, 'empty proof panels should not restart the force layout');
  const tab = get('#tab-graph'), panel = get('#proof-artifacts-panel'), detail = get('#fact-detail');
  const toggle = action => get('#graph-view-mode').children.find(n => n.dataset.action === action).onclick();
  toggle('toggle-proof-artifacts');
  assert.equal(tab.dataset.inspect, 'open'); assert.equal(panel.hidden, false); assert.equal(detail.hidden, true);
  click({ dataType: 'node', data: series.data[0] });
  assert.equal(panel.hidden, true); assert.equal(detail.hidden, false); assert.equal(tab.dataset.inspect, 'open');
  toggle('toggle-proof-refinement');
  delete tab.dataset.inspect;
  render({ ...data, nodes: [{ ...nodes[0], statement: 'new' }, ...nodes.slice(1)] });
  assert.equal(tab.dataset.inspect, undefined); assert.equal(detail.hidden, true);
  click({ dataType: 'node', data: series.data.at(-1) });
  assert.equal(detail.hidden, false); assert.equal(tab.dataset.inspect, 'open');
  render({ ...data, subgoals: [] });
  assert.equal(tab.dataset.inspect, undefined);

  view.setRefinementOverlay({ taskId: 't', branchName: 'test', nodes: roles.map(id => ({ factId: id, diffRole: id })),
    edges: edges.map(edge => ({ ...edge, diffRole: edge.target })) });
  const checkRoles = () => {
    const expected = [colors['--green'], colors['--orange'], colors['--red'], colors['--blue'], colors['--rewired']];
    assert.deepEqual(series.data.slice(0, 5).map(n => n.itemStyle.borderColor), expected);
    assert.deepEqual(series.links.slice(0, 4).map(e => e.lineStyle.color), expected.slice(1));
    assert.deepEqual(series.links.slice(0, 2).map(e => e.lineStyle.type), ['dashed', 'solid']);
    assert.deepEqual(series.data.slice(1, 3).map(n => n.itemStyle.borderType), ['dashed', 'solid']);
  };
  checkRoles();
  Object.assign(colors, { '--orange': 'rgb(30,40,50)', '--red': 'rgb(60,70,80)', '--rewired': 'rgb(80,90,100)' });
  repaintDashboardTheme();
  checkRoles();
  view.setHighlightClosure({ mode: 'highlight', rootFactIds: ['pruned'], closureFactIds: ['added', 'pruned'] });
  colors['--orange'] = 'rgb(55,66,77)';
  repaintDashboardTheme();
  assert.equal(series.data[1].itemStyle.borderColor, colors['--orange']);
  assert.equal(series.data[2].itemStyle.opacity, 0.18);
  assert.equal(series.links[0].lineStyle.color, colors['--orange']);
  assert.equal(series.links[1].lineStyle.opacity, 0.08);
  toggle('toggle-proof-artifacts');
  assert.equal(tab.dataset.inspect, 'open');
  view.clear();
  assert.equal(tab.dataset.inspect, undefined); assert.equal(panel.hidden, true);

  // The layout and previews are identical even when only proof bytes change.
  const preview = { id: 'a'.repeat(16), depth: 0, statement: 'Same preview', predecessors: [], detailLoaded: false };
  const page = asOf => ({ asOf, detailOnDemand: true, nodes: [preview], edges: [], max_depth: 0 });
  const first = '1'.repeat(64), next = '2'.repeat(64), last = '3'.repeat(64);
  const clickPreview = () => click({ dataType: 'node', data: preview });
  const displayed = text => detail.children.some(child => child.children.includes(text));
  nav[1].onclick();
  render(page(first)); clickPreview();
  assert.equal(pending.length, 1);
  render(page(next));
  assert.equal(pending.length, 2);
  pending[1](next, 'Current proof'); await Promise.resolve();
  assert.ok(displayed('Current proof'));
  pending[0](first, 'Late proof'); await Promise.resolve();
  assert.ok(displayed('Current proof'));
  render(page(next)); clickPreview();
  assert.equal(pending.length, 2, 'same-version proof is reusable');
  render(page(last));
  assert.equal(pending.length, 3);
  assert.ok(!displayed('Current proof'));
  pending[2](next, 'Mismatched proof'); await Promise.resolve();
  assert.ok(!displayed('Mismatched proof'));
  clickPreview();
  assert.equal(pending.length, 4, 'a mismatched response never marks the detail as loaded');
  pending[3](last, 'Latest proof'); await Promise.resolve();
  assert.ok(displayed('Latest proof'));
});
