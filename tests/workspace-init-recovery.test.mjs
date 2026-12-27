import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { WORKSPACE_POLL_INTERVAL_MS as interval } from '../packages/hana-math/ui/dashboard/workspace-monitor.mjs';
const themeURL = new URL('../packages/hana-math/ui/dashboard/theme.js', import.meta.url);
const idle = '当前没有正在推进的研究';
const notReady = '研究状态暂不可用 · SDK 未就绪，尚未发请求';
const pending = '正在确认研究状态';
const injected = new Error('synthetic readiness / theme failure');
const projectId = 'fixture-project', generation = 'fixture-generation';
const lineagePath = '/workspace-monitor/api/project-lineage';
const currentPath = '/workspace-monitor/current', overviewPath = '/workspace-monitor/api/overview';
let instance = 0;

async function fixture(t, { ready, themeRead, themeSubscribe, facts, discovery } = {}) {
  const elements = new Map(), window = new EventTarget(), document = new EventTarget();
  const node = () => ({ dataset: {}, textContent: '', children: [], style: {},
    appendChild(child) { this.children.push(child); }, replaceChildren(...children) { this.textContent = ''; this.children = children; }, remove() {} });
  Object.assign(document, { hidden: false, body: node(), documentElement: { style: { removeProperty(k) { delete this[k]; } } },
    createElement: node, querySelectorAll: () => [], querySelector(selector) {
      if (selector === '.nav-link.active') return null;
      if (!elements.has(selector)) elements.set(selector, node());
      return elements.get(selector);
    }, head: { appendChild() {} } });
  const globals = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window, document });
  // Advance one deadline at a time and flush the real async continuations.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async ms => { t.mock.timers.tick(ms); await flush(); };
  let sdk = 0, reads = 0, subscribes = 0, unsubscribes = 0;
  const requests = [];
  const hana = { ready() { sdk++; return ready?.(sdk); },
    theme: { getSnapshot() { ++reads; return themeRead ? themeRead() : { appearance: 'light' }; },
      subscribe(callback) { ++subscribes; themeSubscribe?.(callback); return () => { ++unsubscribes; }; } },
    api: { async fetch(url, options) {
      const { signal, ...init } = options;
      if (url === lineagePath) {
        requests.push({ url, ...init });
        return Response.json({ projectId });
      }
      requests.push({ url, ...init, aborted: signal.aborted });
      assert.equal(options.method, 'GET'); assert.equal(signal.aborted, false);
      if (url === currentPath) {
        assert.equal(options.headers, undefined);
        return Response.json(discovery?.() ?? (facts ? { state: 'active', projectId, generation } : { state: 'idle' }));
      }
      assert.equal(url, overviewPath); assert.equal(typeof facts, 'function');
      assert.deepEqual(options.headers, { 'x-hana-math-monitor-generation': generation });
      return Response.json({ project: projectId, facts: facts(), facts_with_predecessors: 0,
        facts_by_author: {}, channel_counts: {}, verdicts: {}, updated_at: 1 });
    } }, document: { async getContext() { return null; } } };
  const { startDashboard } = await import(themeURL.href + `?fixture=${++instance}`);
  const page = (name, persisted = false) => window.dispatchEvent(Object.assign(new Event(name), { persisted }));
  const vis = hidden => { document.hidden = hidden; document.dispatchEvent(new Event('visibilitychange')); };
  const measure = label => {
    const el = document.querySelector('#landing-state');
    const row = { label, ready: sdk, get: requests.length, state: el.dataset.monitorState ?? null, text: el.textContent,
      themeReads: reads, subscriptions: subscribes, unsubscribes };
    return row;
  };
  t.after(() => { page('pagehide'); Object.assign(globalThis, globals); });
  return { start: (opts = { workspaceMonitor: true }) => startDashboard(hana, opts), page, vis, measure, advance, document };
}
function expect(row, counts, text) {
  assert.deepEqual([row.ready, row.get], counts, row.label);
  if (text !== undefined) assert.equal(row.text, text, row.label);
}

test('saved workspace overview labels the reading basis instead of an end time', async t => {
  const asOf = Date.parse('2026-01-02T03:04:05.678Z');
  let target = { state: 'saved', projectId, generation, asOf };
  const f = await fixture(t, { facts: () => 1, discovery: () => target });
  await f.start(); await flush();
  assert.equal(f.measure('saved').state, 'saved');
  assert.equal(f.document.querySelector('#landing-state').textContent, '当前已保存结果（只读）');
  assert.equal(f.document.querySelector('#refresh-note').textContent, '读取基准时间 2026-01-02T03:04:05.678Z');
  target = { state: 'active', projectId, generation };
  await f.advance(interval);
  assert.equal(f.measure('active').state, 'active');
  assert.doesNotMatch(f.document.querySelector('#refresh-note').textContent, /读取基准时间|结束时间/);
});

test('a visible dashboard recovers from SDK failure and shows a new Fact without reloading', async t => {
  let facts = 0;
  const f = await fixture(t, { ready: n => n === 1 ? Promise.reject(injected) : undefined, facts: () => facts });
  await f.start(); await flush();
  expect(f.measure('SDK rejects before any read'), [1, 0], notReady);
  await f.advance(interval);
  const first = f.measure('visible without interaction: retry mounts the active monitor');
  assert.equal(first.state, 'active');
  const count = () => f.document.querySelector('#ov-cards').children[0]?.children[1]?.textContent;
  assert.equal(f.document.querySelector('#project-badge').textContent, projectId);
  assert.equal(count(), '0');
  facts = 1;
  await f.advance(interval);
  assert.equal(count(), '1');
});

test('a pending timed retry is single-flight across elapsed intervals and visibility edges', async t => {
  const late = Promise.withResolvers();
  const f = await fixture(t, { ready(n) { if (n === 1) throw injected; return late.promise; } });
  await f.start(); await f.advance(interval);
  expect(f.measure('timed retry has started and is pending'), [2, 0]);
  f.vis(true); f.vis(false); await f.advance(interval);
  expect(f.measure('no duplicate retry'), [2, 0]);
  late.resolve(); await flush(); expect(f.measure('one monitor is installed when retry resolves'), [2, 1], idle);
  await f.advance(interval); expect(f.measure('post-recovery monitor poll does not call ready again'), [2, 2], idle);
});

for (const part of ['theme read', 'theme subscribe']) test(`${part} exception does not block the known idle response at initial mount`, async t => {
  const fail = () => { throw injected; };
  const f = await fixture(t, part === 'theme read' ? { themeRead: fail } : { themeSubscribe: fail });
  await f.start(); await flush();
  assert.equal(f.measure('dashboard').state, 'idle');
});

test('unresolved setup stays single-flight; resolving while hidden cannot GET until visible', async t => {
  const late = Promise.withResolvers(), f = await fixture(t, { ready: () => late.promise });
  const first = f.start(); f.vis(true); f.vis(false); f.vis(true); await flush(); expect(f.measure('ready pending, repeated edges'), [1, 0]);
  late.resolve(); await first; await flush(); expect(f.measure('ready resolves while hidden'), [1, 0], pending);
  f.vis(false); f.vis(false); await flush(); expect(f.measure('same mount becomes visible'), [1, 1], idle);
});

for (const outcome of ['resolve', 'reject']) test(`pagehide revokes late ${outcome}; adjacent persisted pageshow starts exactly once`, async t => {
  const late = Promise.withResolvers(), f = await fixture(t, { ready: n => n === 1 ? late.promise : undefined });
  const first = f.start(); f.page('pagehide', true); f.vis(true); f.vis(false); await flush();
  expect(f.measure('suspended before SDK completion'), [1, 0]);
  f.page('pageshow', true); f.page('pageshow', true); await flush();
  const restored = f.measure('adjacent persisted shows');
  late[outcome](outcome === 'reject' ? injected : undefined); await first; await flush();
  const settled = f.measure('stale completion after restore');
  f.page('pageshow', true); await flush();
  const repeated = f.measure('repeated persisted show after healthy restore');
  expect(restored, [2, 1], idle); expect(settled, [2, 1], idle); expect(repeated, [2, 1], idle);
  assert.deepEqual([settled.themeReads, settled.subscriptions, settled.unsubscribes], [1, 1, 0]);
});

test('a synchronous theme replay does not hide an unrelated renderer exception', async t => {
  const f = await fixture(t, { themeSubscribe(callback) { callback({ appearance: 'dark', cssUrl: '/fixture.css' }); } });
  f.document.head.appendChild = () => { throw injected; };
  await assert.rejects(f.start(), error => error === injected);
  expect(f.measure('renderer exception propagated outside subscription'), [1, 0]);
});
