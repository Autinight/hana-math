// ./node_modules/.bin/electron tests/dashboard-layout.cjs packages/hana-math/ui dist/.audit/layout-01
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, protocol, session } = require('electron');

const [uiPath, outputPath] = process.argv.slice(2);
const origin = 'layout-test://isolated';
const errors = [];
function fail(error) { console.error(error, errors); app.exit(1); }
process.on('uncaughtException', fail);
const ui = fs.realpathSync(uiPath), out = path.resolve(outputPath);
fs.mkdirSync(out);
const exportedGraph = path.join(out, 'exported-graph.html');
const profile = path.join(out, 'profile');
fs.mkdirSync(profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setAppLogsPath(path.join(profile, 'logs'));
app.disableHardwareAcceleration();
protocol.registerSchemesAsPrivileged([{ scheme: 'layout-test', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

function localSession() {
  const isolated = session.fromPartition('dashboard-layout');
  isolated.webRequest.onBeforeRequest(({ url }, reply) => {
    const allowed = url === pathToFileURL(exportedGraph).href || url.startsWith(origin + '/') || url.startsWith('data:');
    if (!allowed) errors.push(`Blocked ${url}`);
    reply({ cancel: !allowed });
  });
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
  isolated.protocol.handle('layout-test', request => {
    const file = path.resolve(ui, '.' + decodeURIComponent(new URL(request.url).pathname));
    if (!file.startsWith(ui + path.sep) || !fs.existsSync(file) || !fs.realpathSync(file).startsWith(ui + path.sep)) {
      errors.push(`Missing or outside UI: ${file}`);
      return new Response('', { status: 404 });
    }
    const type = mime[path.extname(file)];
    let body = fs.readFileSync(file);
    // Keep each shipped page's styles, vendor scripts and DOM, but never boot the Host adapter.
    if (type === 'text/html') {
      const html = body.toString();
      body = html.replace(/<script type="module" src="\.\/(landing\.js|workspace\.mjs)"><\/script>/, '');
      if (body === html) throw new Error(`Unknown workspace bootstrap: ${file}`);
    }
    return new Response(body, { headers: { 'content-type': type } });
  });
  return isolated;
}

async function mountDashboard(projectId) {
  const { mountDashboardShell } = await import('./shell.mjs');
  const { mountWorkspaceDashboard, renderMarkdownMath } = await import('./app.js');
  const { createProofArtifactsController } = await import('./proof-artifacts-view.mjs');
  const { createProofRefinementController } = await import('./refinement-view.mjs');
  mountDashboardShell('page');
  const scope = { state: 'active', projectId, generation: 'layout' };
  const workers = ['边界正则性', '曲率估计与紧性', '变分构造', '反例检验'].map((label, i) => ({
    workerId: `worker-${i + 1}`, label, state: i === 3 ? 'idle' : 'active', subgoalId: `sg-${i + 1}`,
  }));
  const subgoals = workers.map(({ subgoalId: id, label: title }, i) => ({ id, title, status: ['active', 'active', 'delegated', 'solved'][i],
    depth: 4, dependsOnFactIds: [factId(8 + i)], dependsOnSubgoalIds: [], solvedFactIds: [] }));
  function factId(i) { return (0xade30000 + i * 2077).toString(16).padEnd(16, '0'); }
  const estimate = String.raw`\int_{\Sigma}|A|^2\eta^2u^2\,d\mu \leq \int_{\Sigma}|\nabla(\eta u)|^2\,d\mu = \int_{\Sigma}\left(\eta^2|\nabla u|^2+2\eta u\langle\nabla\eta,\nabla u\rangle+u^2|\nabla\eta|^2\right)\,d\mu \leq 2\int_{\Sigma}\eta^2|\nabla u|^2\,d\mu+2\int_{\Sigma}u^2|\nabla\eta|^2\,d\mu`;
  const proof = String.raw`由**稳定性不等式**，取紧支撑试验函数 $\varphi=\eta u$，展开梯度得到

$$\int_{\Sigma}|A|^2\varphi^2\,d\mu = ${estimate}.$$`;
  const longProof = proof + '\n\n取一列截断函数，逐项使用上述估计，再令截断半径趋于无穷。'.repeat(28);
  const nodes = Array.from({ length: 32 }, (_, i) => ({ id: factId(i), author: workers[i % 4].label, problem_id: projectId,
    depth: Math.floor(Math.log2(i + 1)), predecessors: i ? [factId(Math.floor((i - 1) / 2))] : [],
    statement: `局部估计 ${i + 1}：设 $\\Sigma$ 为欧氏空间中的双侧稳定极小曲面。`, proof: longProof }));
  const graph = { nodes, subgoals, max_depth: 5, pruned_count: 3,
    edges: nodes.slice(1).map(n => ({ source: n.predecessors[0], target: n.id })),
    subgoal_edges: subgoals.map(s => ({ source: s.dependsOnFactIds[0], target: s.id, kind: 'depends_on_fact' })) };
  const channel_counts = { verification: 8, obstacle: 3, conclusion: 12, example: 5, proof_attempt: 17, direction: 4, master_guidance: 1 };
  const overview = { workers, researchMode: 'focused', channel_counts, updated_at: 1770000000, facts: 32, facts_with_predecessors: 31, pruned_facts: 3,
    facts_by_author: Object.fromEntries(workers.map(w => [w.label, 8])), verdicts: { correct: 35, wrong: 7, error: 1 },
    subgoal_counts: { total: 4, active: 2, delegated: 1, solved: 1 } };
  const memory = { channels: Object.entries(channel_counts).map(([kind, count]) => ({ kind, count })) };
  const entries = nodes.slice(0, 7).map((n, i) => ({ id: `entry-${i}`, author: n.author, links: { subgoal: workers[i % 4].subgoalId },
    verdict: 'correct', fact_id: n.id, claim: n.statement, evidence: proof, timestamp_utc: '2026-01-02T03:04:05Z' }));
  entries.unshift({ id: 'unresolved', kind: 'verification', claim: '待核对', verdict: 'wrong',
    verification_report: { gaps: [{ location: '§3', issue: 'Source unavailable', reason: 'unresolved' }] } });
  function select(tab) {
    const data = { overview, graph, memory }[tab];
    view.render({ scope, tab, data, channel: 'verification', entries, changes: { data: true, channel: true, entries: true } });
    if (tab === 'graph') view.graphValidated(scope, data);
  }
  // Two paths in the same graph: the candidate forks at node 3 and skips one step.
  const retained = [0, 1, 3].map(factId), pruned = [7, 15, 31].map(factId), added = [8, 17].map(factId);
  const closureFactIds = [...retained, ...pruned];
  const artifact = { projectId, artifactId: 'pa-abcdef012345', displayVersion: 'v1.0', isCanonical: true,
    coversOriginalGoal: true, currentValidity: { status: 'valid' }, title: '稳定极小曲面的局部估计', targetStatement: `$$${estimate}.$$`,
    closureFactIds, rootFactIds: [factId(31)], factCount: closureFactIds.length, maxDepth: 5, externalRefCount: 0,
    contentHash: 'abc123de'.repeat(8) };
  const branch = { branchId: 'rb-1234567890ab', name: '缩短估计链', status: 'active', baseArtifactId: artifact.artifactId,
    objective: String.raw`直接估计 $|A|^2$ 的加权积分。`, baseClosureFactIds: closureFactIds, newFactIds: added };
  const roles = new Map([...closureFactIds, ...added].map(id => [id, added.includes(id) ? 'added' : pruned.includes(id) ? 'pruned' : 'retained']));
  const diff = { structural: { retained, pruned, added }, prunePreview: { prunedFactIds: pruned, prunedCount: pruned.length },
    metrics: { baseFactCount: 6, candidateFactCount: 5, factDelta: -1, baseMaxDepth: 5, candidateMaxDepth: 4, depthDelta: -1,
      addedCount: added.length, prunedCount: pruned.length },
    graphOverlay: { nodes: Array.from(roles, ([factId, diffRole]) => ({ factId, diffRole })),
      edges: graph.edges.filter(e => roles.has(e.target)).map(e => ({ ...e, diffRole: roles.get(e.target) })) } };
  const task = { branchId: branch.branchId, taskId: 'rt-abcdef123456', type: 'bypass', status: 'review_ready',
    candidateReview: { reviewId: 'rr-123456abcdef', diff } };
  async function fetchApi(url, { method }) {
    if (method === 'GET' && url === '/workspace-monitor/api/proof-artifacts') return Response.json({ projectId,
      canonicalArtifactId: artifact.artifactId, artifacts: [artifact], permissions: { isCompleted: true } });
    if (method === 'GET' && url === '/workspace-monitor/api/proof-refinement') return Response.json({ projectId,
      projectState: 'completed', canRefine: true, branches: [branch], tasks: [task] });
    throw new Error(`${method} ${url}`);
  }
  const proofArtifacts = createProofArtifactsController({ fetchApi, renderMath: renderMarkdownMath,
    onStateChange(state) {
      view.setProofArtifactsState(state);
      proofRefinement.setArtifacts(state.artifacts);
    },
    onHighlightClosure: highlight => view.setHighlightClosure(highlight),
  });
  const proofRefinement = createProofRefinementController({ fetchApi, renderMath: renderMarkdownMath,
    onStateChange: state => view.setRefinementState(state),
    onOverlayChange: overlay => view.setRefinementOverlay(overlay),
  });
  const view = mountWorkspaceDashboard(select, { proofArtifacts, proofRefinement });
  view.status({ state: 'active', text: '研究进行中' });
  select('overview');
}

async function mountObjectives(projectId, count) {
  const { mountDashboardShell } = await import('./shell.mjs');
  const { mountDashboard } = await import('./app.js');
  mountDashboardShell('preview');
  const title = '局部稳定性估计', objectiveId = 'o1';
  const members = ['Iris', 'Rose'].map((romanName, i) => ({ romanName, objectiveId, displayName: ['鸢尾', '蔷薇'][i],
    leader: !i, cost: i + 1, status: i ? 'verifying' : 'standby', accepting: true }));
  const overview = { project: projectId, updated_at: 1770000000, facts: 2, facts_with_predecessors: 1,
    facts_by_author: { Iris: 1, Rose: 1 }, verdicts: { correct: 3 }, team: { capacity: 4, remaining: 1, members },
    collaboration: { projectNotes: '先研究曲率界。', objectives: [{ title, objectiveId, statement: '估计曲率 $|A|$。',
      leader: 'Iris', members: ['Iris', 'Rose'], notes: '局部化到半径 $r$ 的球。',
      memory: [{ id: 'm1', author: 'Rose', time: 1770000000000, content: '改用截断函数。' }] }] } };
  const a = 'a'.repeat(16), b = 'b'.repeat(16);
  const proofs = members.map(({ romanName: author }, i) => ({ author, objectiveId, proofId: String(i).repeat(16),
    proof: i ? '直接证明，无需引理。' : '应用引理。', predecessors: i ? [] : [a], intuition: '', externalRefs: [] }));
  const graph = { nodes: [{ id: a, title: '稳定性引理', statement: '稳定。', depth: 0, ...proofs[1] },
    { id: b, title, statement: '有局部曲率界。', depth: 1, ...proofs[0], activeProofId: proofs[0].proofId, proofs }],
    max_depth: 1, edges: [{ source: a, target: b }], completion_fact_ids: [b] };
  for (let i = graph.nodes.length; i < count; i++) {
    const id = i.toString(16).padStart(16, '0');
    graph.nodes.push({ id, statement: '引理 ' + i, depth: 1, predecessors: [a], proof: '应用引理。' });
    graph.edges.push({ source: a, target: id });
  }
  overview.facts = graph.nodes.length;
  overview.facts_with_predecessors = graph.edges.length;
  mountDashboard({ request: async path => Response.json({ '/api/overview': overview, '/api/factgraph': graph }[path]) });
}

async function mountPapers(projectId) {
  const { mountPapersView } = await import('./papers-view.mjs');
  const papers = ['稳定极小曲面的曲率估计与边界紧性定理', '自由边界问题旧稿', '局部面积增长'].map((title, i) => ({
    title, paperId: `paper-${i}-${projectId}`, sources: [{ projectId, label: '曲率估计' }], updatedAt: 1770000000000,
    currentVersion: ['v2', 'v1', null][i], latestStatus: i === 2 ? 'DRAFT' : 'READY', pdfPages: [28, 16, null][i],
  }));
  const versions = ['v1', 'v2'].map((version, i) => ({ version, pipeline: i ? 'polish' : 'draft', status: 'READY', frozen: true,
    compile: { ok: true, pdfPages: i ? 28 : 22 } }));
  const view = mountPapersView(document.querySelector('#papers-root'), { fetchApi: async url => {
    if (url === '/papers/api/list') return Response.json({ papers });
    if (url === `/papers/api/status/${papers[0].paperId}`) return Response.json({ ...papers[0], versions });
    throw new Error(url);
  } });
  await view.refresh();
}

async function nodePoint(kind = 'fact') {
  const host = document.querySelector('#graph');
  const data = echarts.getInstanceByDom(host).getModel().getSeriesByIndex(0).getData();
  const last = [], until = performance.now() + 1500;
  do {
    await new Promise(requestAnimationFrame);
    const bounds = host.getBoundingClientRect();
    for (let i = data.count() - 1; i >= 0; i--) {
      if (data.getRawDataItem(i).nodeKind !== kind) continue;
      const item = data.getItemGraphicEl(i), r = item.getBoundingRect();
      const [dx, dy] = item.transformCoordToGlobal(r.x + r.width / 2, r.y + r.height / 2);
      const x = Math.round(bounds.x + dx), y = Math.round(bounds.y + dy);
      const previous = last[i];
      last[i] = { x, y };
      if (previous?.x === x && previous.y === y && document.elementFromPoint(x, y)?.closest('#graph')) return { x, y };
    }
  } while (performance.now() < until);
  throw new Error(`No stable visible ${kind} node`);
}

async function checkExportedGraph(win, run) {
  const { renderProjectGraph } = await import(pathToFileURL(path.join(ui, '../project-graph-renderer.mjs')));
  const [a, b, missing, circular] = ['a', 'b', 'c', 'd'].map(c => c.repeat(16));
  const literal = '</script><script>globalThis.injection = true</script><b>hypothesis</b>';
  const fact = (fact_id, predecessors, statementPreview) =>
    ({ fact_id, predecessors, statementPreview, statementPreviewTruncated: false, canonicalBytes: 180 });
  const html = renderProjectGraph({ projectId: 'fixture', asOf: '1'.repeat(64), capturedAt: 1700000000000,
    facts: [fact(a, [missing], literal), fact(b, [a], 'Consequence'), fact(circular, [circular], 'Cycle')] });
  fs.writeFileSync(exportedGraph, html);
  await win.loadFile(exportedGraph);
  const view = await run(() => {
    const find = selector => document.querySelector(selector);
    const filter = find('#filter');
    filter.value = 'Consequence';
    filter.dispatchEvent(new Event('input'));
    const matches = [...document.querySelectorAll('#node-list button')].filter(button => button.checkVisibility());
    matches[0].click();
    const example = JSON.parse(find('#proof-example').textContent);
    find('#predecessors button').click();
    const statement = find('#preview').textContent;
    find('#predecessors button').click();
    const placeholder = find('#selection-status').textContent;
    find('#dependents button').click();
    const zoom = () => find('#zoom-status').textContent;
    const initial = zoom();
    find('#zoom-in').click();
    const changed = zoom() !== initial;
    find('#reset').click();
    return { count: matches.length, example, statement, placeholder, selected: find('#fact-id').value,
      warnings: find('#warnings').textContent, injected: Boolean(globalThis.injection),
      zoomedAndReset: changed && zoom() === initial };
  });
  assert.equal(view.count, 1);
  assert.deepEqual(view.example, { action: 'result', projectId: 'fixture', factId: b });
  assert.equal(view.statement, literal);
  assert.equal(view.injected, false);
  assert.match(view.placeholder, /placeholder/i);
  assert.match(view.warnings, /cycle/i);
  assert.equal(view.selected, a);
  assert.ok(view.zoomedAndReset);
  assert.deepEqual(errors, []);
}

async function check(isolated, width, height, theme) {
  const name = `${width}-${theme}`;
  console.log(name);
  const win = new BrowserWindow({ width, height, show: false, frame: false, useContentSize: true,
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());
  wc.on('console-message', message => { if (message.level === 'error') errors.push(message.message); });
  wc.debugger.attach('1.3');
  const run = (fn, ...args) => wc.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  const frames = () => run(async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); });
  async function load(folder, mount, ...args) {
    await win.loadURL(`${origin}/${folder}/workspace.html`);
    await run(value => { document.documentElement.style.colorScheme = value; }, theme);
    await run(mount, 'project-63ef0045-6e66-4018-b0ba-6ac229820efd', ...args);
    await frames();
  }
  async function click(target) {
    const point = typeof target === 'string' ? await run(sel => {
      const el = document.querySelector(sel);
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (!el.contains(document.elementFromPoint(x, y))) throw new Error(`Not clickable: ${sel}`);
      return { x, y };
    }, target) : target;
    for (const type of ['mousePressed', 'mouseReleased']) await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    await frames();
  }
  async function moveOffNode() {
    const point = await run(() => {
      const host = document.querySelector('#graph'), r = host.getBoundingClientRect();
      const zr = echarts.getInstanceByDom(host).getZr();
      for (let x = 12; x < r.width; x += 16) {
        if (!zr.findHover(x, 12).target) return { x: r.left + x, y: r.top + 12 };
      }
      throw new Error('No blank graph point');
    });
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    // Let ECharts finish its tooltip hide delay and fade without modifying the chart.
    await run(async () => {
      const until = performance.now() + 1500;
      do {
        await new Promise(requestAnimationFrame);
        if (!document.querySelector('#graph b')?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
      } while (performance.now() < until);
      throw new Error('Graph tooltip still visible');
    });
  }
  async function checkEquation(container) {
    const result = await run(selector => {
      const panel = document.querySelector(selector), eq = panel.querySelector('.katex-display');
      eq.scrollLeft = eq.scrollWidth;
      const measured = { width: eq.clientWidth, fullWidth: eq.scrollWidth, offset: eq.scrollLeft,
        overflow: getComputedStyle(eq).overflowX, panelOverflow: panel.scrollWidth - panel.clientWidth };
      eq.scrollLeft = 0;
      return measured;
    }, container);
    assert.ok(result.width > 0 && result.fullWidth > result.width && result.offset > 0 && result.panelOverflow === 0 &&
      ['auto', 'scroll'].includes(result.overflow), `${container}: expected local equation scroll, got ${JSON.stringify(result)}`);
  }
  async function graphMode(mode, count) {
    await click(`[data-graph-mode="${mode}"]`);
    const actual = await run(() => {
      const chart = echarts.getInstanceByDom(document.querySelector('#graph'));
      const facts = chart.getOption().series[0].data.filter(n => n.nodeKind === 'fact');
      return { mode: document.querySelector('[data-graph-mode][aria-pressed="true"]')?.dataset.graphMode,
        count: facts.length, roles: [...new Set(facts.map(n => n.diffRole).filter(Boolean))].sort() };
    });
    assert.deepEqual(actual, { mode, count, roles: mode === 'refinement' ? ['added', 'pruned', 'retained'] : [] });
  }
  async function capture(label, tab, content) {
    const layout = await run((tab, content) => {
      const visible = el => {
        const r = el.getBoundingClientRect();
        return el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.left < innerWidth && r.right > 0;
      };
      const panel = document.querySelector(tab ? `#tab-${tab}.active` : '#papers-root');
      return { size: [innerWidth, innerHeight], overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        active: tab ? document.querySelector('.header-nav > .nav-link.active')?.dataset.tab : null,
        visible: !!panel && visible(panel) && [...panel.querySelectorAll(content)].some(visible), text: panel?.innerText };
    }, tab, content);
    fs.writeFileSync(path.join(out, `${name}-${label}.png`), (await wc.capturePage()).toPNG(), { flag: 'wx' });
    assert.deepEqual(errors, []);
    assert.deepEqual(layout.size, [width, height]);
    assert.equal(layout.overflow, 0, `${label}: horizontal overflow ${layout.overflow}px`);
    assert.equal(layout.active, tab);
    assert.ok(layout.visible, `${label}: ${content} not visible`);
    return layout.text;
  }
  await load('dashboard', mountDashboard);
  const background = () => run(() => getComputedStyle(document.body).backgroundColor);
  const dashboard = await background();
  const overviewText = await capture('overview', 'overview', '#ov-cards');
  assert.match(overviewText, /边界正则性/);
  assert.match(overviewText, /钻研攻坚/);
  await click('.header-nav > .nav-link[data-tab="graph"]');
  // A review-ready task initially selects the overlay; exercise the full graph first.
  await graphMode('research', 32);
  const themeColors = await run(() => {
    const tooltip = echarts.getInstanceByDom(document.querySelector('#graph')).getOption().tooltip[0];
    const page = getComputedStyle(document.querySelector('.header'));
    return { graph: [tooltip.textStyle.color, tooltip.backgroundColor], page: [page.color, page.backgroundColor].map(c => c.replaceAll(' ', '')) };
  });
  assert.deepEqual(themeColors.graph, themeColors.page, 'ECharts tooltip must follow the current page theme');
  await capture('graph', 'graph', '#graph canvas');
  const graphBounds = () => run(() => {
    const r = document.querySelector('#graph').getBoundingClientRect();
    return { top: r.top, height: r.height, pageHeight: document.scrollingElement.scrollHeight, scroll: window.scrollY };
  });
  const initial = await graphBounds();
  await click(await run(nodePoint));
  await moveOffNode();
  const detail = await run(() => {
    const el = document.querySelector('#fact-detail'), r = el.getBoundingClientRect();
    return { height: el.clientHeight, content: el.scrollHeight, x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const opened = await graphBounds();
  console.log(`Graph height: ${initial.height} -> ${opened.height}; proof: ${detail.content}px in ${detail.height}px`);
  assert.deepEqual(opened, initial, 'Opening a long proof must not resize or move the graph or page');
  assert.ok(detail.content > detail.height && detail.height > 0, 'Long proof must overflow inside the inspector');
  assert.match(await capture('detail', 'graph', '#fact-detail .katex-display'), /稳定性不等式/);
  await checkEquation('#fact-detail');
  await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: detail.x, y: detail.y, deltaX: 0, deltaY: 280 });
  const offset = await run(async () => {
    const el = document.querySelector('#fact-detail'), until = performance.now() + 1000;
    while (!el.scrollTop && performance.now() < until) await new Promise(requestAnimationFrame);
    return el.scrollTop;
  });
  assert.ok(offset > 0, 'Wheel must scroll the proof');
  await frames();
  assert.deepEqual(await graphBounds(), initial, 'Wheel in the inspector must not move the graph or page');
  if (width === 390) {
    const inspector = async open => {
      const actual = await run(() => {
        const detail = document.querySelector('#fact-detail'), r = detail.getBoundingClientRect();
        const visible = detail.checkVisibility({ visibilityProperty: true }) && r.width > 0 && r.height > 0 && r.left < innerWidth && r.right > 0 && r.top < innerHeight && r.bottom > 0;
        return { open: document.querySelector('#tab-graph').dataset.inspect === 'open', visible };
      });
      assert.deepEqual(actual, { open, visible: open }, 'Narrow graph inspector');
    };
    await inspector(true);
    await click('#inspect-close');
    await inspector(false);
    await run(nodePoint);
    await click('#inspect-open');
    await inspector(true);
    await click('#inspect-close');
    await inspector(false);
  }
  await click(await run(nodePoint, 'subgoal'));
  assert.match(await run(() => document.querySelector('#fact-detail .fid').textContent), /^sg-/);
  assert.deepEqual(await graphBounds(), initial, 'Short subgoal and long fact must share a stable graph viewport');
  if (width === 390) await click('#inspect-close');
  if (width === 1200) {
    const visibleIds = () => run(() => echarts.getInstanceByDom(document.querySelector('#graph'))
      .getOption().series[0].data.map(n => n.id));
    assert.ok(!(await visibleIds()).includes('sg-4'));
    await click('#graph-subgoal-controls input');
    assert.ok((await visibleIds()).includes('sg-4'));
  }
  await click('[data-action="toggle-proof-artifacts"]');
  assert.match(await capture('artifacts', 'graph', '#proof-artifacts-panel .is-canonical .katex-display'), /当前有效/);
  await checkEquation('#proof-artifacts-panel');
  await click('[data-action="highlight-closure"]');
  await click('.pa-hl-pill');
  if (width === 390) {
    await click('#inspect-close');
    await click('[data-action="toggle-proof-artifacts"]');
    assert.ok(await run(() => document.querySelector('#proof-artifacts-panel').checkVisibility()), 'Reopen the same drawer after returning to the graph');
    await click('#inspect-close');
  }
  await graphMode('canonical', 6);
  assert.match(await capture('canonical', 'graph', '#graph canvas'), /规范证明 \(v1\.0\) · 6\/32 条事实/);
  await graphMode('refinement', 8);
  assert.match(await capture('refinement', 'graph', '#graph canvas'), /精炼对比 \(缩短估计链\)/);
  await click('[data-action="toggle-proof-refinement"]');
  const review = await capture('review', 'graph', '#proof-refinement-panel .pr-status-review');
  assert.match(review, /待审核/);
  assert.match(review, /证明结构对比/);
  await click('[data-action="toggle-refinement-overlay"].is-active');
  await click('[data-action="toggle-refinement-overlay"]:not(.is-active)');
  if (width === 390) await click('#inspect-close');
  await graphMode('research', 32);
  await click('.header-nav > .nav-link[data-tab="memory"]');
  assert.match(await capture('memory', 'memory', '#mem-list .katex-display'), /局部估计/);
  await checkEquation('#mem-list');
  if (width === 1200) {
    const memoryText = () => run(() => document.querySelector('#mem-list').textContent);
    assert.match(await memoryText(), /审查未决[\s\S]*§3[\s\S]*Source unavailable/);
    await click('#mem-filters button:nth-child(2)');
    assert.match(await memoryText(), /局部估计 1/);
    assert.doesNotMatch(await memoryText(), /局部估计 2|Source unavailable/);
    await click('#mem-filters button:first-child');
    assert.match(await memoryText(), /Source unavailable/);
  }
  const size = width === 1200 && theme === 'light' ? 700 : 2;
  await load('dashboard', mountObjectives, size);
  const team = await capture('team', 'overview', '#ov-workers .note-link');
  assert.match(team, /可用点数\s*1\s*\/\s*4/);
  assert.match(team, /待机[\s\S]*Leader[\s\S]*核验中/);
  await click('#ov-workers .note-link');
  assert.match(await capture('notes', 'memory', '#mem-list .katex'), /改用截断函数/);
  await click('.header-nav > .nav-link[data-tab="graph"]');
  if (size === 700) {
    const zoom = () => run(() => echarts.getInstanceByDom(document.querySelector('#graph')).getOption().series[0].zoom);
    const initialZoom = await zoom();
    const point = await run(nodePoint);
    const mouse = event => wc.debugger.sendCommand('Input.dispatchMouseEvent', { ...point, ...event });
    await mouse({ type: 'mouseWheel', deltaX: 0, deltaY: -180 });
    await frames();
    assert.ok(await zoom() > initialZoom, 'Wheel over the large graph should zoom in');
    const start = await run(nodePoint);
    await run(count => {
      const chart = echarts.getInstanceByDom(document.querySelector('#graph'));
      if (chart.getModel().getSeriesByIndex(0).getData().count() !== count) throw new Error('Incomplete large graph');
      chart.getZr().on('drag', () => { window.dragged = true; });
    }, size);
    await mouse({ type: 'mousePressed', ...start, button: 'left', buttons: 1 });
    await mouse({ type: 'mouseMoved', ...start, x: start.x + 30, buttons: 1 });
    await mouse({ type: 'mouseReleased', ...start, x: start.x + 30, button: 'left' });
    assert.ok(await run(() => window.dragged), 'A node should drag independently of the viewport');
  }
  await click('.completion-pill');
  assert.match(await capture('adopted', 'graph', '.proof-choices'), /稳定性引理/);
  await click('.proof-choices button:last-child');
  assert.match(await capture('alternative', 'graph', '.proof-choices'), /直接证明，无需引理/);
  await load('paper-studio', mountPapers);
  const papers = await capture('papers', null, '.paper-list-item');
  assert.match(papers, /自由边界问题旧稿/);
  assert.match(papers, /v1/);
  assert.match(papers, /v2/);
  const paperStudio = await background();
  if (width === 1200 && theme === 'light') await checkExportedGraph(win, run);
  win.destroy();
  return { dashboard, paperStudio };
}

app.on('window-all-closed', e => e.preventDefault());
setTimeout(() => fail(new Error('Layout test timed out')), 60000);
app.whenReady().then(async () => {
  app.dock?.hide();
  const isolated = localSession();
  const unchanged = [];
  for (const [width, height] of [[1200, 800], [390, 780]]) {
    const light = await check(isolated, width, height, 'light');
    const dark = await check(isolated, width, height, 'dark');
    for (const page of Object.keys(light)) {
      if (light[page] === dark[page]) unchanged.push(`${width} ${page}: ${light[page]}`);
    }
  }
  assert.deepEqual(unchanged, [], 'Theme did not change page backgrounds');
  console.log(`Dashboard layout passed: ${out}`);
  app.exit(0);
}).catch(fail);
