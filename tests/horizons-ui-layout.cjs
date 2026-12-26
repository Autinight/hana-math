// electron tests/horizons-ui-layout.cjs packages/hana-math/ui dist/horizons-layout-01
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, protocol, session } = require('electron');
const [uiPath, outputPath] = process.argv.slice(2);
const ui = fs.realpathSync(uiPath), out = path.resolve(outputPath);
const origin = 'layout-test://isolated';
const errors = [];
function fail(error) { console.error(error, errors); app.exit(1); }
process.on('uncaughtException', fail);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(out);
const profile = path.join(out, 'profile');
fs.mkdirSync(profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setAppLogsPath(path.join(profile, 'logs'));
app.disableHardwareAcceleration();
protocol.registerSchemesAsPrivileged([{ scheme: 'layout-test', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

function fixture() {
  const base = { updatedAt: '2026-05-17T09:30:00Z', version: 2, actor: { role: 'director', agentId: 'test' } };
  const bodies = [
    '能否用面积比的增量控制坏尺度的数目？',
    '把切锥的唯一性问题转化为相邻环域上的振荡估计。',
    '先固定边界迹，再比较两种竞争曲面的面积。',
    '等周不等式中的亏量能否控制偏离球面的程度？',
    '在吹起极限中追踪能量集中的位置。',
    '覆盖引理能否把逐点估计提升为整体估计？',
    '试用曲率积分替代逐点曲率上界。',
  ];
  const ideas = Array.from({ length: 31 }, (_, i) => ({ ...base, kind: 'inspiration', inspirationId: `inspiration-${String(i).padStart(32, '0')}`,
    body: bodies[i] ?? `环域上的局部估计，例 ${i + 1}` }));
  const goal = { ...base, kind: 'aspiration', aspirationId: `aspiration-${'a'.repeat(32)}`, body: '研究驻定调和映射的定量分层。' };
  const candidate = { ...base, kind: 'candidate', candidateGoalId: `candidate-${'c'.repeat(32)}`, body: '一个候选问题', sourceInspirationIds: [ideas[0].inspirationId] };
  const estimate = Array.from({ length: 12 }, (_, i) => `\\left(\\Theta(2r_{${i+1}})-\\Theta(r_{${i+1}})\\right)`).join('+');
  const detail = { ...ideas[0], body: `${bodies[0]}\n\n**一个观察**　若每经过一个坏尺度，面积比至少下降 $\\varepsilon$，那么坏尺度不应无限多。\n\n$$ N\\varepsilon \\leq ${estimate} $$\n\n需要核对的是，能否在每个坏环域上取得与尺度无关的正下界。`,
    related: [{ ...goal, note: '类比归一化能量的单调性，尚须检查边界项。' }], source: '合成笔记 [外链](https://invalid.test) ![图片](https://invalid.test/img) <img src="https://invalid.test/bad"> $\\includegraphics{https://invalid.test/math}$',
    claims: [{ statement: '若每经过一个坏尺度，面积比至少下降 $\\varepsilon$，那么坏尺度不应无限多。', status: 'needs_review',
      proofs: [{ projectId: 'project-fixture', artifactId: 'pa-000000000001', factId: 'c'.repeat(16), contentHash: 'a'.repeat(64), validity: 'source_unavailable' }] }],
    sourceLocations: [{ projectId: 'project-fixture', workspaceGeneration: 1, lifecycle: 'superseded',
      activeProjectId: 'project-live' }, { projectId: 'project-unreadable', lifecycle: 'unavailable' }],
    annotations: [{ ...base, annotationId: 'note-i', type: 'investigation', body: '核查边界条件', scope: '曲面情形', source: '合成文献', claimIndexes: [0] },
      { ...base, annotationId: 'note-a', type: 'assessment', body: '结构上的类比' },
      { ...base, annotationId: 'note-r', type: 'reasoning', body: '逐项求和' }],
    handoffs: [{ projectId: 'project-created', state: 'ready', version: 2 }],
    projectIds: ['project-fixture'], history: [{ ...base, version: 1, body: '旧稿文字。'.repeat(160), reason: '初稿' }] };
  const rows = { inspiration: ideas, aspiration: [goal], nomination: [], candidate: [candidate] };
  const original = { ...base, kind: 'nomination', nominationId: `nomination-${'b'.repeat(32)}`, body: '原始估计', status: 'Accepted' };
  const correction = { ...base, kind: 'nomination', nominationId: `nomination-${'d'.repeat(32)}`, body: '更正估计', status: 'Pending',
    correctsNominationId: original.nominationId, originGoalId: 'goal-origin', factIds: ['abcde12345678901'] };
  const records = [detail, ...ideas.slice(1), { ...goal, related: [ideas[0]] }, candidate, { ...original, corrections: [correction] }, correction];
  window.fake = { ready: false, paths: [], status: 200, cards: [], publish: () => rows.nomination.push(original, correction) };
  // Observe the browser download handoff without opening an OS dialog or writing a download.
  const objectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = blob => { fake.blob = blob; return objectURL(blob); };
  HTMLAnchorElement.prototype.click = function () { fake.download = [this.download, this.protocol]; };
  return {
    async ready() { fake.ready = true; },
    cards: { async open(...args) { fake.cards.push(args); } },
    theme: { getSnapshot: () => ({ appearance: 'light' }), subscribe(fn) { fake.theme = fn; return () => { fake.theme = null; }; } },
    lifecycle: { subscribe(fn) { fake.visibility = fn; return () => { fake.visibility = null; }; } },
    api: { async fetch(path, init) {
      if (!fake.ready || init.method !== 'GET' || init.cache !== 'no-store') throw new Error('Unexpected request');
      fake.paths.push(path);
      if (fake.status !== 200) return Response.json({ error: { code: 'private error text' } }, { status: fake.status });
      const { pathname, searchParams } = new URL(path, location.href);
      const { kind, query, offset, limit, nominationStatus, relatedTo } = Object.fromEntries(searchParams);
      if (pathname === '/horizons/api/alerts') {
        const alerts = Array.from({ length: 31 }, (_, i) => ({ kind: 'inspiration', id: detail.inspirationId,
          version: 2, cause: 'revoked', claimIndex: i, projectId: 'project-alert', factId: 'c'.repeat(16) }));
        const start = Number(offset ?? 0);
        return Response.json({ items: alerts.slice(start, start + 30), total: alerts.length });
      }
      if (pathname === '/horizons/api/export' && searchParams.size === 1 && searchParams.get('inspirationId') === detail.inspirationId) {
        return Response.json({ filename: '记录.md', markdown: '# 获准导出' });
      }
      if (pathname === '/horizons/api/search' && limit === '30') {
        const result = rows[kind].filter(row => row.body.includes(query) && (!nominationStatus || row.status === nominationStatus)
          && (!relatedTo || (relatedTo === detail.inspirationId && row === goal)));
        return Response.json({ items: result.slice(+offset, +offset + 30), total: result.length });
      }
      if (pathname === '/horizons/api/get' && searchParams.size === 1) {
        const [[key, value]] = searchParams;
        return Response.json(records.find(row => row[key] === value));
      }
      throw new Error('Unknown route');
    } },
  };
}

function localSession() {
  const isolated = session.fromPartition('horizons-layout');
  isolated.webRequest.onBeforeRequest(({ url }, reply) => {
    const allowed = url.startsWith(origin + '/');
    if (!allowed) errors.push(`Blocked ${url}`);
    reply({ cancel: !allowed });
  });
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
  isolated.protocol.handle('layout-test', request => {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    const file = path.resolve(ui, '.' + pathname);
    if (!file.startsWith(ui + path.sep) || !fs.existsSync(file) || !fs.realpathSync(file).startsWith(ui + path.sep)) {
      errors.push(`Outside UI or missing: ${file}`);
      return new Response('', { status: 404 });
    }
    const body = pathname === '/assets/sdk.js' ? `export const hana = (${fixture})();` : fs.readFileSync(file);
    return new Response(body, { headers: { 'content-type': mime[path.extname(file)] } });
  });
  return isolated;
}

async function check(isolated, width, height) {
  const win = new BrowserWindow({ width, height, show: false, frame: false, useContentSize: true,
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  const run = (fn, ...args) => wc.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  const frames = () => run(async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); });
  async function click(selector) {
    await run(sel => {
      const node = document.querySelector(sel);
      if (!node?.checkVisibility() || node.disabled) throw new Error(`Unavailable control: ${sel}`);
      node.scrollIntoView({ block: 'nearest' });
      const rect = node.getBoundingClientRect();
      if (!node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) throw new Error(`Covered control: ${sel}`);
      node.click();
    }, selector);
    await frames();
  }
  const content = () => run(() => document.body.innerText);
  const capture = async name => {
    // A hidden window can still have the loading frame queued after the DOM is ready.
    await wc.capturePage();
    await frames();
    assert.ok(await run(() => [document.documentElement, document.body, document.querySelector('#detail'), document.querySelector('#list')]
      .every(node => node.scrollWidth <= node.clientWidth)), 'Only formulas should scroll horizontally');
    fs.writeFileSync(path.join(out, `${width}-${name}.png`), (await wc.capturePage()).toPNG());
  };
  await win.loadURL(`${origin}/research-horizons/workspace.html`);
  await frames();
  if (width === 390) {
    await capture('list');
    await click('.result');
  }
  assert.match(await content(), /核对的是/);
  assert.ok(await run(() => {
    const formula = document.querySelector('.body .katex-display');
    return formula.scrollWidth > formula.clientWidth && getComputedStyle(formula).overflowX === 'auto';
  }));
  await capture('light');
  const light = await run(() => getComputedStyle(document.body).backgroundColor);
  await run(() => fake.theme({ appearance: 'dark' }));
  await frames();
  assert.notEqual(await run(() => getComputedStyle(document.body).backgroundColor), light);
  await capture('dark');
  await click('.related');
  assert.equal(await run(() => document.querySelector('.heading h2').textContent), '野望');
  assert.match(await content(), /定量分层/);
  await click('#back');
  await click('[data-key="claims"] summary');
  assert.match(await content(), /来源不可用/);
  assert.doesNotMatch(await content(), /项目内部已验证/);
  await click('[data-key="source"] summary');
  assert.match(await content(), /合成笔记/);
  assert.deepEqual(await run(() => Array.from(document.querySelectorAll('[data-key="source"] .lineage > div'),
    item => [item.querySelector('.meta').textContent, item.querySelector('code').textContent])), [
    ['原代际 · 第 1 代 · 已换代', 'project-fixture'], ['现役项目', 'project-live'],
  ]);
  assert.match(await content(), /代际暂不可读 · project-unreadable/);
  assert.doesNotMatch(await content(), /undefined|核查边界条件|结构上的类比|逐项求和/);
  await click('[data-key="source"] button');
  assert.deepEqual(await run(() => fake.cards), [['research-dashboard-page']]);
  await click('[data-key="note-i"] summary');
  assert.match(await content(), /核查边界条件[\s\S]*对应 v2 陈述 1[\s\S]*曲面情形[\s\S]*合成文献/);
  assert.doesNotMatch(await content(), /结构上的类比|逐项求和/);
  await click('[data-key="note-a"] summary');
  await click('[data-key="note-r"] summary');
  assert.match(await content(), /结构上的类比[\s\S]*逐项求和/);
  await click('[data-key="handoffs"] summary');
  assert.match(await content(), /已建项 · project-created/);
  await click('.export');
  assert.deepEqual(await run(() => fake.download), ['记录.md', 'blob:']);
  assert.equal(await run(() => fake.blob.text()), '# 获准导出');
  assert.equal(await run(() => document.querySelectorAll('article a, article img, article script').length), 0);
  await click('[data-key="history"] summary');
  assert.match(await content(), /旧稿文字/);
  const top = await run(() => { const node = document.querySelector('#detail'); node.scrollTop = 240; return node.scrollTop; });
  assert.ok(top > 0);
  await run(() => fake.visibility({ visible: false }));
  assert.doesNotMatch(await run(() => document.body.textContent), /面积比|旧稿文字/);
  await run(() => fake.visibility({ visible: true }));
  await frames();
  assert.equal(await run(() => document.querySelector('#detail').scrollTop), top);
  assert.match(await content(), /旧稿文字/);
  if (width === 390) {
    await click('#back');
    await run(() => document.querySelector('.result-row:nth-child(20) .result').scrollIntoView({ block: 'center' }));
    const listTop = await run(() => document.querySelector('#list').scrollTop);
    assert.ok(listTop > 0);
    await click('.result-row:nth-child(20) .result');
    await click('#back');
    assert.equal(await run(() => document.querySelector('#list').scrollTop), listTop);
  }
  await click('#next');
  assert.match(await content(), /31–31 \/ 31/);
  await click('#prev');
  await run(() => { document.querySelector('input').value = '边界迹'; });
  await click('form button');
  assert.match(await content(), /1–1 \/ 1/);
  await click('[data-kind="nomination"]');
  assert.match(await content(), /暂无提名/);
  await run(() => fake.publish());
  await click('#pending');
  assert.match(await run(() => fake.paths.findLast(p => p.includes('/search?'))), /nominationStatus=Pending/);
  assert.match(await content(), /1–1 \/ 1/);
  if (width === 390) await click('.result');
  assert.match(await content(), /更正估计/);
  assert.equal(await run(() => document.querySelector('.export')), null);
  await click('[data-key="source"] summary');
  assert.match(await content(), /线索，不是证明[\s\S]*goal-origin[\s\S]*abcde12345678901/);
  await click('.related');
  assert.match(await content(), /原始估计/);
  await click('[data-key="corrections"] summary');
  await click('[data-key="corrections"] .related');
  assert.match(await run(() => document.querySelector('.body').textContent), /更正估计/);
  if (width === 390) for (let i = 0; i < 3; i++) await click('#back');
  await click('[data-kind="inspiration"]');
  const beforePick = await run(() => fake.paths.length);
  await click('.pick');
  assert.equal(await run(() => fake.paths.length), beforePick);
  if (width === 390) await click('.result');
  await click('.filter-related');
  assert.match(await run(() => fake.paths.findLast(p => p.includes('/search?'))), /relatedTo=inspiration-0{32}$/);
  assert.match(await content(), /定量分层/);
  await click('.pick');
  await click('#clear-related');
  await click('[data-kind="candidate"]');
  await click('.pick');
  await click('#compare');
  assert.deepEqual(await run(() => fake.paths.slice(-3).map(p => p.split('?')[1].split('=')[0])),
    ['inspirationId', 'aspirationId', 'candidateGoalId']);
  assert.equal(await run(() => document.querySelectorAll('.comparison article').length), 3);
  assert.match(await content(), /核对的是[\s\S]*定量分层[\s\S]*一个候选问题/);
  await click('.comparison [data-key$=":claims"] summary');
  assert.match(await content(), /来源不可用/);
  await capture('comparison');
  await run(() => fake.visibility({ visible: false }));
  assert.doesNotMatch(await run(() => document.body.textContent), /核对的是|定量分层|一个候选问题/);
  await run(() => fake.visibility({ visible: true }));
  await frames();
  assert.match(await content(), /来源不可用/);
  await click('#back');
  await click('#clear-picks');
  assert.equal(await run(() => document.querySelectorAll('.pick:checked').length), 0);
  assert.equal(await run(() => fake.paths.some(p => p.includes('/alerts'))), false);
  await click('#alerts');
  assert.match(await content(), /陈述 1[\s\S]*已撤销[\s\S]*project-alert/);
  await click('.alert-pages button:last-child');
  assert.match(await content(), /陈述 31/);
  await click('.alert');
  assert.match(await content(), /核对的是/);
  await click('#back');
  assert.match(await content(), /陈述 31/);
  await click('.alert-pages button:first-of-type');
  assert.match(await content(), /1–30 \/ 31/);
  await click('#back');
  if (width === 390) await click('.result');
  await click('.related');
  assert.match(await content(), /核对的是/);
  await run(() => { fake.status = 403; });
  await click('#refresh');
  assert.match(await content(), /无权访问/);
  assert.doesNotMatch(await run(() => document.body.textContent), /一个候选问题|面积比|private error text/);
  await run(() => { fake.status = 503; });
  await click('#refresh');
  assert.match(await content(), /暂不可读/);
  assert.deepEqual(errors, []);
  win.destroy();
}

app.on('window-all-closed', e => e.preventDefault());
setTimeout(() => fail(new Error('Layout test timed out')), 45000);
app.whenReady().then(async () => {
  app.dock?.hide();
  const isolated = localSession();
  for (const [width, height] of [[1200, 800], [390, 780]]) await check(isolated, width, height);
  console.log(`Electron ${process.versions.electron} horizons layout passed: ${out}`);
  app.exit(0);
}).catch(fail);
