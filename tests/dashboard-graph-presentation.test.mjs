import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWorkspaceDashboard } from '../packages/hana-math/ui/dashboard/app.js';

class Element {
  children = []; style = {}; dataset = {}; attributes = {};
  classList = { toggle() {}, add() {} };
  appendChild(child) { this.children.push(child); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute(key, value) { this.attributes[key] = value; }
}

test('graph detail follows the selected revision even when the preview is unchanged', async t => {
  const elements = new Map(), get = key => {
    if (!elements.has(key)) elements.set(key, new Element());
    return elements.get(key);
  };
  const nav = ['overview', 'graph', 'memory'].map(tab => Object.assign(new Element(), { dataset: { tab } }));
  const pixel = { clearRect() {}, fillRect() {}, getImageData() { return { data: this.fillStyle.match(/\d+/g)?.map(Number) ?? [50,50,50] }; } };
  let series, click;
  const chart = { on(event, handler) { click = handler; }, off() {}, dispose() {}, resize() {},
    setOption(option) { series = option.series[0]; }, getOption() { return { series: [series] }; } };
  const prior = Object.fromEntries(['window', 'document', 'getComputedStyle', 'echarts'].map(key => [key, globalThis[key]]));
  Object.assign(globalThis, { window: {}, echarts: { init: () => chart }, getComputedStyle: () => ({ getPropertyValue: () => '' }),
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
  const detail = get('#fact-detail');
  const render = graph => { view.render({ scope, tab: 'graph', data: graph }); view.graphValidated(scope, graph); };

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
