import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { hana } from '../packages/hana-math/ui/assets/sdk.js';

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; }
  children = [];
  text = '';
  get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
  set textContent(value) { this.text = value; this.children = []; }
  setAttribute(key, value) { this[key] = value; }
  getAttribute(key) { return this[key]; }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.append(node); }
  replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
  find(match) {
    if (match(this)) return this;
    for (const child of this.children) {
      const found = child.find(match);
      if (found) return found;
    }
  }
  contains(node) { return !!this.find(item => item === node); }
  querySelector(selector) { return this.find(item => item.className?.split(' ').includes(selector.slice(1))); }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
}

test('Paper Studio waits for the SDK, reads only papers, ignores stale selections and resumes the selected version', async t => {
  const root = new Element('main'), link = new Element('link');
  const button = label => root.find(item => item.tag === 'button' && item.textContent.startsWith(label));
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { style: {} }, createElement: tag => new Element(tag),
    getElementById: id => ({ 'papers-root': root, 'host-theme': link })[id],
  });
  t.after(() => { window.dispatchEvent(new Event('pagehide')); delete globalThis.window; delete globalThis.document; });

  const ready = Promise.withResolvers(), late = Promise.withResolvers(), oldPdf = Promise.withResolvers();
  const requests = [], saves = [];
  let theme, visibility;
  let first = true;
  t.mock.method(hana, 'ready', () => {
    if (first) { first = false; return ready.promise; }
  });
  t.mock.method(hana.theme, 'getSnapshot', () => ({ appearance: 'light', cssUrl: '/light.css' }));
  t.mock.method(hana.theme, 'subscribe', fn => { theme = fn; return () => { theme = null; }; });
  t.mock.method(hana.lifecycle, 'subscribe', fn => {
    visibility = fn; fn({ visible: true }); return () => { visibility = null; };
  });
  t.mock.method(hana.resources, 'saveFile', async input => { saves.push(input); return { kind: 'saved' }; });
  t.mock.method(hana.api, 'fetch', async (path, options) => {
    requests.push(`${options.method} ${path}`);
    if (path.startsWith('/papers/api/list')) return Response.json({ papers: [{ paperId: 'A' }, { paperId: 'B' }] });
    if (path === '/papers/api/status/A') return late.promise;
    if (path === '/papers/api/status/B') return Response.json({
      paperId: 'B', title: 'Second paper', currentVersion: 'v1',
      versions: ['v1', 'v2'].map(version => ({ version, sections: [`${version}.tex`], artifacts: { hasPdf: true, hasZip: true } })),
      sources: [{ projectId: 'P', artifactId: 'pinned' }], revocationAlerts: [{ projectId: 'P', revokedFactIds: ['F'] }],
      ledgerEntries: [{ key: 'Ref1', status: 'verified' }],
    });
    if (path === '/papers/api/artifact/B/v1/pdf') return oldPdf.promise;
    return new Response('file');
  });

  await import('../packages/hana-math/ui/paper-studio/workspace.mjs');
  assert.match(root.textContent, /正在加载/);
  assert.deepEqual(requests, []);
  ready.reject(new Error('offline')); await settle();
  assert.match(root.textContent, /暂不可用/);
  assert.deepEqual(requests, []);
  button('重试').click(); await settle();
  assert.deepEqual(requests, ['GET /papers/api/list', 'GET /papers/api/status/A']);
  assert.equal(link.href, '/light.css');
  theme({ appearance: 'dark', cssUrl: '/dark.css' });
  assert.equal(document.documentElement.style.colorScheme, 'dark');
  assert.equal(link.href, '/dark.css');
  button('B').click(); await settle();
  late.resolve(Response.json({ paperId: 'A', title: 'First paper' })); await settle();
  assert.match(root.textContent, /Second paper.*pinned.*跨版本撤销广播.*v1\.tex.*Ref1/s);
  assert.doesNotMatch(root.textContent, /First paper/);
  button('下载 main.pdf').click();
  button('v2').click();
  oldPdf.resolve(new Response('old')); await settle();
  assert.deepEqual(saves, []);
  button('下载 arXiv').click(); await settle();
  assert.equal(requests.at(-1), 'GET /papers/api/artifact/B/v2/zip');
  assert.deepEqual(saves, [{ suggestedName: 'B-v2-arxiv-source.zip', mimeType: 'application/zip', contentBase64: 'ZmlsZQ==' }]);

  button('预览 PDF').click(); await settle();
  assert.equal(requests.at(-1), 'GET /papers/api/artifact/B/v2/pdf');
  assert.match(root.find(node => node.tag === 'iframe').src, /^blob:/);
  button('收起 PDF').click();
  assert.equal(root.find(node => node.tag === 'iframe'), undefined);

  const checkbox = root.find(item => item.type === 'checkbox');
  checkbox.checked = true; checkbox.dispatchEvent(new Event('change')); await settle();
  const refresh = ['GET /papers/api/list?includeArchived=1', 'GET /papers/api/status/B'];
  assert.deepEqual(requests.slice(-2), refresh);
  const before = requests.length;
  visibility({ visible: false }); visibility({ visible: true }); await settle();
  assert.deepEqual(requests.slice(before), refresh);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(theme, null); assert.equal(visibility, null);
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })); await settle();
  assert.deepEqual(requests.slice(before + 2), refresh);
  assert.match(root.textContent, /sections\/v2\.tex/);
});
