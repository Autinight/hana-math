import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { setImmediate as turn } from 'node:timers/promises';
import { mountHorizonSettings } from '../packages/hana-math/ui/assets/horizons-settings.mjs';

const base = '/settings/horizons';
const create = {
  handoffId: 'handoff-1', agentId: 'assistant-1', stage: 'create', digest: 'a'.repeat(64),
  candidateGoalId: 'candidate-1', version: 7, mode: 'create', workers: 3,
  problem: '第一行\n<img src=x onerror=alert(1)>\nhttps://example.invalid/?q=Q',
  referenceProjectIds: ['project-a', 'project-b'],
  sources: [{ id: 'idea-3', kind: 'inspiration', version: 4, claims: [{ index: 0, status: 'verified' }] }],
};
const start = {
  ...create, handoffId: 'handoff-2', stage: 'start', digest: 'b'.repeat(64), mode: 'derive_new_goal',
  projectId: 'project-target', sourceProjectId: 'project-base', sourceArtifactId: 'pa-123', contentHash: 'c'.repeat(64),
  referenceProjectIds: undefined, sources: undefined,
};
const backup = { format: 'hana-math-horizons', schemaVersion: 1, checksum: 'sample-checksum', state: { body: create.problem } };
const raw = `  ${JSON.stringify(backup, null, 2)}\n`;

class Element extends EventTarget {
  children = [];
  disabled = false;
  checked = false;
  constructor(tag, doc) { super(); this.tag = tag; this.ownerDocument = doc; }
  setAttribute(name, value) { this[name] = value; }
  append(...items) {
    for (const child of items) {
      if (typeof child === 'string') this.textContent += child;
      else { child.parent = this; this.children.push(child); }
    }
  }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  all(tag) { return this.children.flatMap(child => [...(child.tag === tag ? [child] : []), ...child.all(tag)]); }
  contains(item) { return this.all(item.tag).includes(item); }
  get text() { return [this.textContent, ...this.children.map(child => child.text)].join('\n'); }
  button(name) { return this.all('button').find(button => button.textContent === name); }
  // Dispatch even on disabled controls to exercise the handlers' duplicate/stale-event guards.
  click() {
    if (this.tag === 'a') this.ownerDocument.downloads.push({ href: this.href, filename: this.download });
    this.dispatchEvent(new Event('click'));
  }
  change() { this.dispatchEvent(new Event('change')); }
  tick() { this.checked = true; this.change(); }
}

function setup(t, ...answers) {
  const calls = [];
  const doc = { downloads: [], createElement: tag => new Element(tag, doc) };
  const root = doc.createElement('main');
  const view = mountHorizonSettings(root, async (path, init) => {
    calls.push({ path, ...init });
    if (path === base) return Response.json({ ok: true, agents: [], projectIds: [], revision: 0 });
    const data = await answers.shift();
    if (data instanceof Error) throw data;
    return data instanceof Response ? data : Response.json(data);
  });
  t.after(() => view.destroy());
  const [handoffs, transfer] = root.all('details');
  const [file, check] = transfer.all('input');
  const select = async (input = new File([raw], 'backup.json')) => { file.files = [input]; file.change(); await turn(); };
  return { root, view, calls, handoffs, transfer, downloads: doc.downloads, select, check, file,
    read: handoffs.button('读取待授权项'), download: transfer.button('下载 JSON 备份'), restore: transfer.button('确认恢复') };
}

function assertPost(call, endpoint, body) {
  assert.equal(call.method, 'POST');
  assert.equal(call.path, `${base}/${endpoint}`);
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.deepEqual(typeof body === 'string' ? call.body : JSON.parse(call.body), body);
}

test('collapsed settings only load the existing binding; handoffs show literal full scope and never execute a project', async t => {
  const pending = Promise.withResolvers();
  const { root, calls, handoffs, read } = setup(t, { items: [create, start] }, pending.promise, { ok: true });
  await turn();
  assert.equal(root.all('details').length, 2);
  assert.ok(root.all('details').every(details => !details.open));
  assert.deepEqual(calls.map(c => [c.path, c.method]), [[base, 'GET']]);
  assert.match(handoffs.text, /原生助手对话.*另行授权/);
  read.click(); read.click();
  await turn();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].path, `${base}/handoffs`);
  assert.equal(calls[1].method, 'GET');
  const [first, second] = handoffs.all('article');
  for (const field of [create.problem, 'candidate-1', 'v7', 'assistant-1', 'Worker 数：3', 'project-a', 'project-b',
    'idea-3', 'inspiration', 'v4', '#0 verified', create.digest]) assert.ok(first.text.includes(field), field);
  for (const field of [start.mode, start.projectId, start.sourceProjectId, start.sourceArtifactId, start.contentHash, start.digest]) {
    assert.ok(second.text.includes(field), field);
  }
  assert.equal(root.all('a').length + root.all('img').length, 0);
  const approve = first.button('批准建项');
  assert.equal(approve.disabled, true);
  approve.click();
  assert.equal(calls.length, 2);
  first.all('input')[0].tick();
  assert.equal(approve.disabled, false);
  assert.equal(second.button('批准启动').disabled, true);
  approve.click(); approve.click(); read.click(); second.button('拒绝').click();
  assert.equal(calls.length, 3);
  assertPost(calls[2], 'handoffs', { handoffId: create.handoffId, stage: 'create', digest: create.digest, decision: 'approve' });
  pending.resolve({ ok: true });
  await turn();
  assert.equal(handoffs.contains(first), false);
  approve.click();
  second.button('拒绝').click();
  await turn();
  assert.equal(calls.length, 4);
  assertPost(calls[3], 'handoffs', { handoffId: start.handoffId, stage: 'start', digest: start.digest, decision: 'reject' });
  assert.match(handoffs.text, /已拒绝/);
});

test('a changed or unconfirmed handoff discards approvals and requires a fresh read', async t => {
  const page = { items: [start] };
  const { calls, handoffs, read } = setup(t, page, new Response(null, { status: 409 }), page, new Error('private'), { items: [] });
  for (const outcome of [/已更改/, /无法确认/]) {
    read.click(); await turn();
    const approve = handoffs.button('批准启动');
    assert.equal(approve.disabled, true);
    handoffs.all('input')[0].tick();
    approve.click(); await turn();
    assertPost(calls.at(-1), 'handoffs', { handoffId: start.handoffId, stage: 'start', digest: start.digest, decision: 'approve' });
    assert.match(handoffs.text, outcome);
    assert.doesNotMatch(handoffs.text, /private|assistant-1/);
    approve.click();
  }
  read.click(); await turn();
  assert.match(handoffs.text, /没有待授权/);
  assert.equal(calls.length, 6);
});

test('backup downloads only a validated envelope via a temporary local JSON URL', async t => {
  const { transfer, calls, download, downloads, view } = setup(t, { url: 'https://example.invalid' }, backup);
  assert.match(transfer.text, /仅可恢复到空档案.*解除 Director 绑定.*不恢复授权或自主活动/);
  download.click(); await turn();
  assert.equal(downloads.length, 0);
  download.click(); download.click(); await turn();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].path, `${base}/backup`);
  assert.equal(calls[2].method, 'GET');
  assert.equal(downloads.length, 1);
  const [{ href, filename }] = downloads;
  assert.equal(filename, 'hana-math-horizons.json');
  assert.match(href, /^blob:/);
  const blob = resolveObjectURL(href);
  assert.equal(blob.type, 'application/json');
  assert.deepEqual(JSON.parse(await blob.text()), backup);
  assert.equal(transfer.all('a').length, 0);
  view.destroy();
  assert.equal(resolveObjectURL(href), undefined);
});

test('file limits precede reading; replacing a file invalidates consent; restore sends exact original text once', async t => {
  const { calls, transfer, file, select, check, restore } = setup(t, { ok: true, restored: 3, needsReview: 2 });
  const limit = 16 * 1024 * 1024;
  let reads = 0;
  const input = { name: 'copy.JSON', size: limit + 1, async text() { reads++; return raw; } };
  await select(input);
  assert.equal(reads, 0);
  assert.match(transfer.text, /不超过 16 MiB/);
  await select(new File(['{'], 'broken.json'));
  assert.match(transfer.text, /有效的研究视野/);
  await select(new File(['{}'], 'wrong.json'));
  restore.click();
  assert.equal(calls.length, 1);
  await select(); check.tick();
  assert.equal(restore.disabled, false);
  await select({ ...input, size: limit });
  assert.equal(reads, 1);
  assert.equal(check.checked, false);
  assert.equal(restore.disabled, true);
  assert.ok(transfer.text.includes(backup.checksum));
  restore.click();
  assert.equal(calls.length, 1);
  check.tick(); restore.click(); restore.click();
  assert.ok(file.disabled);
  await turn();
  assert.equal(calls.length, 2);
  assertPost(calls[1], 'restore', raw);
  assert.match(transfer.text, /已恢复 3.*需复核 2/);
  assert.ok(!file.disabled && restore.disabled && !check.checked);
});

test('restore conflict and lost receipt never auto-retry or report success', async t => {
  const { calls, select, transfer, check, restore } = setup(t, new Response(null, { status: 409 }), new Error('private'));
  for (const outcome of [/恢复冲突.*档案为空.*解除 Director 绑定/, /无法确认恢复结果/]) {
    await select(); check.tick(); restore.click(); await turn();
    assert.match(transfer.text, outcome);
    assert.doesNotMatch(transfer.text, /已恢复|private/);
    check.tick(); restore.click();
  }
  assert.equal(calls.length, 3);
});

test('leaving aborts pending requests and late replies cannot show handoffs or start a download', async t => {
  const page = Promise.withResolvers(), file = Promise.withResolvers();
  const { calls, view, root, read, handoffs, download, downloads } = setup(t, page.promise, file.promise);
  read.click(); download.click(); view.destroy();
  assert.ok(calls.every(call => call.signal.aborted));
  page.resolve({ items: [create] }); file.resolve(backup);
  await turn();
  assert.equal(root.children.length, 0);
  assert.equal(downloads.length, 0);
  assert.equal(handoffs.all('article').length, 0);
});
