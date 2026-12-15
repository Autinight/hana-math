import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { setImmediate as turn } from 'node:timers/promises';
import { mountHorizonSettings } from '../packages/hana-math/ui/assets/horizons-settings.mjs';

const base = '/settings/horizons';
const backup = { format: 'hana-math-horizons', schemaVersion: 1, checksum: 'sample-checksum', state: { body: '第一行\n第二行' } };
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
    if (path === base) return Response.json({ ok: true, agents: [{ id: 'alpha', name: 'Alpha' }], agentId: 'alpha', revision: 1 });
    const data = await answers.shift();
    if (data instanceof Error) throw data;
    return data instanceof Response ? data : Response.json(data);
  });
  t.after(() => view.destroy());
  const transfer = root.all('details').at(-1);
  const [file, check] = transfer.all('input');
  const select = async (input = new File([raw], 'backup.json')) => { file.files = [input]; file.change(); await turn(); };
  return { root, view, calls, transfer, downloads: doc.downloads, select, check, file,
    download: transfer.button('下载 JSON 备份'), restore: transfer.button('确认恢复') };
}

function assertPost(call, endpoint, body) {
  assert.equal(call.method, 'POST');
  assert.equal(call.path, `${base}/${endpoint}`);
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.deepEqual(typeof body === 'string' ? call.body : JSON.parse(call.body), body);
}

test('settings only load Director selection and keep backup collapsed without project lists or approvals', async t => {
  const { root, calls, transfer } = setup(t);
  await turn();
  assert.deepEqual(calls.map(c => [c.path, c.method]), [[base, 'GET']]);
  assert.equal(root.all('select').length, 1);
  assert.equal(root.all('textarea').length, 0);
  assert.doesNotMatch(root.text, /项目 ID|交接|待授权|批准/);
  assert.equal(root.all('details').length, 1);
  assert.ok(!transfer.open);
});

test('backup downloads only a validated envelope via a temporary local JSON URL', async t => {
  const { transfer, calls, download, downloads, view } = setup(t, { url: 'https://example.invalid' }, backup);
  assert.match(transfer.text, /仅可恢复到空档案.*不会覆盖已有内容.*不更改 Director 绑定/);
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
  const { root, calls, transfer, file, select, check, restore } = setup(t, { ok: true, restored: 3, needsReview: 2 });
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
  assert.equal(root.all('select')[0].value, 'alpha');
  assert.match(transfer.text, /已恢复 3.*需复核 2/);
  assert.ok(!file.disabled && restore.disabled && !check.checked);
});

test('restore conflict and lost receipt never auto-retry or report success', async t => {
  const { calls, select, transfer, check, restore } = setup(t, new Response(null, { status: 409 }), new Error('private'));
  for (const outcome of [/恢复冲突.*档案为空/, /无法确认恢复结果/]) {
    await select(); check.tick(); restore.click(); await turn();
    assert.match(transfer.text, outcome);
    assert.doesNotMatch(transfer.text, /已恢复|private|解除 Director 绑定/);
    check.tick(); restore.click();
  }
  assert.equal(calls.length, 3);
});

test('leaving aborts pending requests and late replies cannot start a download', async t => {
  const file = Promise.withResolvers();
  const { calls, view, root, download, downloads } = setup(t, file.promise);
  download.click(); view.destroy();
  assert.ok(calls.every(call => call.signal.aborted));
  file.resolve(backup);
  await turn();
  assert.equal(root.children.length, 0);
  assert.equal(downloads.length, 0);
});
