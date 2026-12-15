import test from 'node:test';
import assert from 'node:assert/strict';
import { createReader } from '../packages/hana-math/ui/research-horizons/reader.mjs';
import { renderAlerts } from '../packages/hana-math/ui/research-horizons/view.mjs';
import { registerHorizonRoutes } from '../packages/hana-math/horizons/routes.mjs';

const idea = { kind: 'inspiration', inspirationId: 'i1', body: '面积比', version: 1, updatedAt: 1770000000000 };
const goal = { kind: 'aspiration', aspirationId: 'a1', body: '坏尺度', version: 2, updatedAt: 1770000000000 };
const page = (...items) => ({ items, total: items.length });
function setup(...answers) {
  const paths = [];
  let state;
  const reader = createReader(async (path, init) => {
    paths.push([path, init]);
    const answer = await answers.shift();
    return answer instanceof Response ? answer : Response.json(answer);
  }, value => { state = value; });
  return { reader, paths, get view() { return state; } };
}

test('search, page, open a linked entry and return without losing the search or reading position', async () => {
  const app = setup({ items: [idea], total: 31 }, { items: [idea], total: 31 }, { ...idea, related: [goal] }, goal, idea);
  await app.reader.search('inspiration', ' 面积 & # ');
  await app.reader.page(1);
  await app.reader.open(app.view.items[0]);
  app.view.path.at(-1).top = 80;
  await app.reader.follow(app.view.detail.related[0]);
  assert.equal(app.view.detail.body, goal.body);
  await app.reader.back();
  assert.equal(app.view.detail.body, idea.body);
  assert.equal(app.view.path.at(-1).top, 80);
  await app.reader.back();
  assert.equal(app.view.detail, null);
  assert.equal(app.view.offset, 30);
  assert.equal(app.view.query, '面积 & #');
  assert.deepEqual(app.paths, [
    '/horizons/api/search?kind=inspiration&query=%E9%9D%A2%E7%A7%AF+%26+%23&offset=0&limit=30',
    '/horizons/api/search?kind=inspiration&query=%E9%9D%A2%E7%A7%AF+%26+%23&offset=30&limit=30',
    '/horizons/api/get?inspirationId=i1', '/horizons/api/get?aspirationId=a1', '/horizons/api/get?inspirationId=i1',
  ].map(path => [path, { method: 'GET', cache: 'no-store' }]));
});

function registeredGet(services, isLocal) {
  const handlers = new Map();
  registerHorizonRoutes({
    get: (path, handler) => handlers.set(path, handler),
    post: path => assert.doesNotMatch(path, /^\/horizons\/api\//),
  }, services, context => context === 'local');
  return (path, init) => {
    const raw = new Request(`https://example.invalid${path}`, init);
    assert.equal(raw.method, 'GET');
    return handlers.get(new URL(raw.url).pathname)({ req: { raw }, get: () => isLocal() ? 'local' : 'remote' });
  };
}

test('wide opening works through the registered GET routes, including an empty query; remote refresh clears access', async () => {
  let state, local = true;
  const reads = [];
  const row = { ...idea, inspirationId: `inspiration-${'c'.repeat(32)}` };
  const fetchApi = registeredGet({
    archive: { read(actor, input) {
      assert.deepEqual(actor, { role: 'user' });
      reads.push(input);
      return input.action === 'search' ? page(row) : row;
    } },
  }, () => local);
  const reader = createReader(fetchApi, value => { state = value; }, { wide: () => true });
  await reader.refresh();
  assert.deepEqual(state.detail, row);
  assert.deepEqual(reads, [
    { action: 'search', kind: 'inspiration', query: '', offset: 0, limit: 30 },
    { action: 'get', inspirationId: row.inspirationId },
  ]);
  local = false;
  await reader.refresh();
  assert.equal(state.phase, 'denied');
  assert.deepEqual(state.items, []);
  assert.equal(state.detail, null);
  assert.equal(reads.length, 2);
});

test('registered GET routes accept filters and alerts and export only an authorized asset', async () => {
  const row = { ...idea, inspirationId: `inspiration-${'a'.repeat(32)}`, reason: 'create',
    actor: { role: 'director', agentId: 'fixture' }, updatedAt: new Date(idea.updatedAt).toISOString() };
  const alert = { kind: row.kind, id: row.inspirationId, version: 1, cause: 'revoked' };
  const reads = [];
  let state, local = true;
  const fetchApi = registeredGet({
    archive: { pendingCorrections: () => [], read(actor, input) { reads.push(input); return input.action === 'search' ? page() : row; } },
    alerts: { list(actor, input) { reads.push(input); return { items: [alert], total: 1 }; } },
  }, () => local);
  const reader = createReader(fetchApi, value => { state = value; });
  const filters = { nominationStatus: 'Pending', relatedTo: row.inspirationId };
  await reader.search('nomination', '', 0, filters);
  await reader.panel('alerts');
  assert.deepEqual(state.detail, [alert]);
  await reader.follow(row);
  const files = [];
  const download = (filename, markdown) => files.push({ filename, markdown });
  await reader.exportMarkdown(download);
  assert.equal(files[0].filename, `${row.inspirationId}-v1.md`);
  assert.match(files[0].markdown, /面积比/);
  local = false;
  await reader.exportMarkdown(download);
  assert.equal(files.length, 1);
  assert.equal(state.phase, 'denied');
  assert.deepEqual(reads, [
    { action: 'search', kind: 'nomination', query: '', offset: 0, limit: 30, ...filters }, { action: 'alerts' },
    { action: 'get', inspirationId: row.inspirationId }, { action: 'get', inspirationId: row.inspirationId },
  ]);
});

test('Pending and full related IDs survive paging; switching category only drops nomination status', async () => {
  const relatedTo = `inspiration-${'a'.repeat(32)}`;
  const app = setup(page(), page(), page(goal), page());
  await app.reader.search('nomination', '观察', 0, { nominationStatus: 'Pending', relatedTo });
  await app.reader.page(1);
  await app.reader.search('aspiration');
  await app.reader.search('aspiration', '', 0, {});
  const queries = app.paths.map(([path]) => Object.fromEntries(new URL(path, 'https://example.invalid').searchParams));
  assert.deepEqual(queries, [
    { kind: 'nomination', query: '观察', offset: '0', limit: '30', nominationStatus: 'Pending', relatedTo },
    { kind: 'nomination', query: '观察', offset: '30', limit: '30', nominationStatus: 'Pending', relatedTo },
    { kind: 'aspiration', query: '', offset: '0', limit: '30', relatedTo },
    { kind: 'aspiration', query: '', offset: '0', limit: '30' },
  ]);
});

test('cross-category comparison reads every pick afresh, never restores bodies from selection and fails closed', async () => {
  const candidate = { kind: 'candidate', candidateGoalId: 'c1', body: '候选' };
  const updated = { ...idea, version: 2, body: '修订版本', claims: [{ status: 'refuted' }] };
  const app = setup(page(idea), page(goal), page(candidate), updated, goal, candidate,
    page(candidate), idea, new Response('', { status: 403 }), candidate);
  for (const row of [idea, goal, candidate]) {
    await app.reader.search(row.kind);
    app.reader.pick(row, true);
  }
  assert.equal(app.paths.length, 3);
  assert.equal(app.reader.pickCount, 3);
  await app.reader.panel('compare');
  assert.deepEqual(app.view.detail, [updated, goal, candidate]);
  const lookups = ['inspirationId=i1', 'aspirationId=a1', 'candidateGoalId=c1'].map(query =>
    [`/horizons/api/get?${query}`, { method: 'GET', cache: 'no-store' }]);
  assert.deepEqual(app.paths.slice(-3), lookups);
  app.reader.hide();
  assert.deepEqual(app.view.items, []);
  assert.equal(app.view.detail, null);
  assert.doesNotMatch(JSON.stringify(app.reader.selection), /修订版本|候选|面积比|坏尺度/);
  await app.reader.refresh();
  assert.deepEqual(app.paths.slice(-3), lookups);
  assert.equal(app.view.phase, 'denied');
  assert.equal(app.reader.pickCount, 0);
  assert.equal(app.view.detail, null);
  assert.deepEqual(app.view.items, []);
});

test('alerts load on demand even from an empty page; late replies cannot replace the hidden view', async () => {
  const alert = { kind: 'aspiration', id: 'a1', version: 2, claimIndex: 0, cause: 'revoked' };
  const pending = Promise.withResolvers();
  const app = setup(page(), { items: [alert], total: 1 }, goal, pending.promise);
  await app.reader.refresh();
  assert.equal(app.paths.length, 1);
  await app.reader.panel('alerts');
  assert.deepEqual(app.paths[1], ['/horizons/api/alerts', { method: 'GET', cache: 'no-store' }]);
  assert.deepEqual(app.view.detail, [alert]);
  await app.reader.follow(goal);
  assert.equal(app.view.detail.body, goal.body);
  const loading = app.reader.back();
  app.reader.hide();
  pending.resolve({ items: [alert] });
  await loading;
  assert.equal(app.view.phase, 'hidden');
  assert.equal(app.view.detail, null);
});

test('important changes page independently and reread the same page and position after following a correction', async () => {
  const nomination = { kind: 'nomination', nominationId: `nomination-${'b'.repeat(32)}`, body: '更正' };
  const correction = { kind: nomination.kind, id: nomination.nominationId, version: 1, cause: 'nomination_corrected' };
  const alerts = Array.from({ length: 61 }, (_, i) => ({ kind: idea.kind, id: `i${i}`, version: 1, cause: 'revoked' }));
  alerts[35] = correction;
  const reads = [];
  let state;
  const fetchApi = registeredGet({
    archive: { pendingCorrections: () => [], read(actor, input) {
      if (input.action === 'search') return { items: [idea], total: 31 };
      assert.deepEqual(input, { action: 'get', nominationId: nomination.nominationId });
      return nomination;
    } },
    alerts: { list(actor, { offset = 0, limit = 30 }) {
      reads.push([offset, limit]);
      return { items: alerts.slice(offset, offset + limit), total: alerts.length };
    } },
  }, () => true);
  const reader = createReader(fetchApi, value => { state = value; });
  await reader.search('inspiration', '面积', 30);
  reader.selection.listTop = 90;
  await reader.panel('alerts');
  assert.deepEqual(state.detail, alerts.slice(0, 30));
  assert.equal(state.alertTotal, 61);
  assert.deepEqual(reads, [[0, 30]]);
  state.path.at(-1).top = 100;
  await reader.alertPage(1);
  assert.equal(state.path.at(-1).top, 0);
  assert.deepEqual(state.detail, alerts.slice(30, 60));
  state.path.at(-1).top = 250;
  await reader.follow(nomination);
  assert.deepEqual(state.detail, nomination);
  alerts[35] = { ...correction, version: 2 };
  await reader.back();
  assert.equal(state.path.at(-1).top, 250);
  assert.deepEqual(state.detail, alerts.slice(30, 60));
  await reader.alertPage(1);
  assert.equal(state.path.at(-1).offset, 60);
  assert.deepEqual(state.detail, alerts.slice(60));
  await reader.alertPage(-1);
  assert.deepEqual(state.detail, alerts.slice(30, 60));
  await reader.back();
  assert.deepEqual(reads, [[0, 30], [30, 30], [30, 30], [60, 30], [30, 30]]);
  assert.equal(state.query, '面积');
  assert.equal(state.offset, 30);
  assert.equal(state.listTop, 90);
  assert.equal(state.total, 31);
  assert.equal(state.alertTotal, 0);
});

test('alert controls reflect page boundaries; correction and pending notices only navigate to records', t => {
  const previous = globalThis.document;
  t.after(() => { globalThis.document = previous; });
  globalThis.document = { createElement(tag) {
    return { tag, children: [], append(...nodes) { this.children.push(...nodes); }, setAttribute(key, value) { this[key] = value; } };
  } };
  const rows = [
    { kind: 'nomination', id: 'n1', version: 1, cause: 'nomination_corrected' },
    { kind: 'candidate', id: 'c1', version: 2, cause: 'pending_create' },
    { kind: 'candidate', id: 'c2', version: 3, cause: 'pending_start' },
  ];
  const turns = [], opened = [];
  const draw = (items, offset, total) => renderAlerts(items, offset, total, row => opened.push(row), delta => turns.push(delta)).children;
  const [, first] = draw(Array(30).fill(rows[0]), 0, 33);
  assert.deepEqual(first.children.map(node => node.textContent), ['1–30 / 33', '上一页', '下一页']);
  assert.equal(first.children[1].disabled, true);
  assert.equal(first.children[2].disabled, false);
  first.children[2].onclick();
  const [, last, ...buttons] = draw(rows, 30, 33);
  assert.equal(last.children[0].textContent, '31–33 / 33');
  assert.equal(last.children[1].disabled, false);
  assert.equal(last.children[2].disabled, true);
  last.children[1].onclick();
  assert.deepEqual(turns, [1, -1]);
  assert.deepEqual(buttons.map(button => button.children[1].textContent),
    ['提名有更正', '建项待确认 · 请在设置中核对', '启动待确认 · 请在设置中核对']);
  for (const button of buttons) button.onclick();
  assert.deepEqual(opened, [{ kind: 'nomination', nominationId: 'n1' },
    { kind: 'candidate', candidateGoalId: 'c1' }, { kind: 'candidate', candidateGoalId: 'c2' }]);
  const [, empty, notice] = draw([], 30, 29);
  assert.equal(empty.children[1].disabled, false);
  assert.equal(empty.children[2].disabled, true);
  assert.match(notice.textContent, /返回上一页/);
});

test('late alert pages cannot restore data after denial; invalid totals fail closed', async () => {
  const alert = { kind: 'aspiration', id: 'a1', version: 2, cause: 'revoked' };
  const first = { items: Array(30).fill(alert), total: 31 };
  const pending = Promise.withResolvers();
  const app = setup(page(idea), first, pending.promise, page(idea), new Response('', { status: 403 }));
  await app.reader.refresh();
  app.reader.pick(idea, true);
  await app.reader.panel('alerts');
  const loading = app.reader.alertPage(1);
  assert.deepEqual(app.paths.at(-1), ['/horizons/api/alerts?offset=30&limit=30', { method: 'GET', cache: 'no-store' }]);
  assert.equal(app.view.detail, null);
  assert.equal(app.view.alertTotal, 0);
  await app.reader.refresh();
  assert.equal(app.view.phase, 'denied');
  pending.resolve({ items: [alert], total: 31 });
  await loading;
  assert.equal(app.view.phase, 'denied');
  assert.equal(app.view.detail, null);
  assert.equal(app.view.alertTotal, 0);
  assert.deepEqual(app.view.items, []);
  assert.deepEqual(app.view.path, []);
  assert.equal(app.reader.pickCount, 0);
  for (const total of [-1, '31', 0, undefined]) {
    const invalid = setup(page(idea), { items: [alert], total });
    await invalid.reader.refresh();
    await invalid.reader.panel('alerts');
    assert.equal(invalid.view.phase, 'unavailable');
    assert.deepEqual(invalid.view.items, []);
    assert.equal(invalid.view.detail, null);
  }
});

test('Markdown export only delivers the authorized current asset, suppressing stale or malformed downloads', async () => {
  const file = { filename: '笔记.md', markdown: '# 正文' };
  const downloads = [];
  const download = (...args) => downloads.push(args);
  for (const [row, query] of [[idea, 'inspirationId=i1'], [goal, 'aspirationId=a1']]) {
    const app = setup(row, file, file);
    await app.reader.open(row);
    await app.reader.exportMarkdown(download);
    assert.deepEqual(app.paths[1], [`/horizons/api/export?${query}`, { method: 'GET', cache: 'no-store' }]);
    const saving = app.reader.exportMarkdown(download);
    app.reader.hide();
    await saving;
  }
  for (const [response, phase] of [[{ ...file, filename: '../note.md' }, 'unavailable'], [new Response('', { status: 401 }), 'denied']]) {
    const app = setup(page(idea), idea, response);
    await app.reader.refresh();
    await app.reader.open(idea);
    await app.reader.exportMarkdown(download);
    assert.equal(app.view.phase, phase);
    assert.deepEqual(app.view.items, []);
    assert.equal(app.view.detail, null);
  }
  assert.deepEqual(downloads, [[file.filename, file.markdown], [file.filename, file.markdown]]);
});

test('secondary entries use their own id keys; a new category resets pagination', async () => {
  for (const [kind, key] of [['nomination', 'nominationId'], ['candidate', 'candidateGoalId']]) {
    const row = { kind, [key]: 'x', body: '观察', version: 1, updatedAt: 1770000000000 };
    const app = setup(page(row), row, page());
    await app.reader.search(kind);
    await app.reader.open(row);
    assert.equal(app.paths[1][0], `/horizons/api/get?${key}=x`);
    await app.reader.search('aspiration');
    assert.equal(app.view.phase, 'ready');
    assert.equal(app.view.total, 0);
    assert.equal(app.view.detail, null);
  }
});

test('late search and detail replies cannot revive data after switching, hiding or losing access', async () => {
  const search = Promise.withResolvers(), get = Promise.withResolvers();
  const app = setup(search.promise, page(goal), get.promise, new Response('', { status: 403 }), page(idea));
  const first = app.reader.refresh();
  await app.reader.search('aspiration');
  search.resolve(page(idea));
  await first;
  assert.deepEqual(app.view.items, [goal]);
  const opening = app.reader.open(goal);
  await app.reader.refresh();
  get.resolve(goal);
  await opening;
  assert.equal(app.view.phase, 'denied');
  assert.deepEqual(app.view.items, []);
  assert.equal(app.view.detail, null);
  assert.deepEqual(app.view.path, []);
  const loading = app.reader.search('inspiration');
  app.reader.hide();
  await loading;
  assert.equal(app.view.phase, 'hidden');
  assert.deepEqual(app.view.items, []);
});

test('detail failure or a mismatched response removes both panes; retry and visibility restore recheck access', async () => {
  for (const [answer, phase] of [[new Response('', { status: 403 }), 'denied'], [new Response('', { status: 500 }), 'unavailable'], [goal, 'unavailable']]) {
    const app = setup(page(idea), idea, page(idea), answer, page(idea));
    await app.reader.refresh();
    await app.reader.open(idea);
    app.reader.hide();
    assert.equal(app.view.detail, null);
    assert.ok(!JSON.stringify(app.reader.selection).includes(idea.body));
    await app.reader.refresh();
    assert.equal(app.view.phase, phase);
    assert.deepEqual(app.view.items, []);
    assert.equal(app.view.detail, null);
    await app.reader.refresh();
    assert.deepEqual(app.view.items, [idea]);
  }
});
