// Phase 2E tests: live dashboard synchronization across Python Core, ProjectCoreAccess,
// ProjectService, WorkspaceSnapshotArchive, .hanamathgraph compatibility, and dashboard UI (app.js).
// Synthetic software fixtures only; never uses an installed Host or real research data.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { dashboardSelection } from '../packages/hana-math/dashboard-request.mjs';
import { createWorkspaceSnapshotArchive } from '../packages/hana-math/workspace-snapshot-archive.mjs';
import { createAppResearchCore, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { decodeSnapshot } from '../packages/hana-math/ui/dashboard/snapshot.mjs';
import { liveChannels, livePaths } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { directorAccess, authorizeTeam } from './helpers/dashboard-objective.mjs';
import { fixture, origin, initialCollaboration } from './helpers/project-service-fixture.mjs';

const run = promisify(execFile);
const REPO = fileURLToPath(new URL('..', import.meta.url));
const python = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';
const posixOnly = { skip: process.platform === 'win32', timeout: 30000 };
const managed = process.platform === 'darwin' && process.arch === 'arm64';

const SEED_SCRIPT = String.raw`import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine.core.global_memory import GlobalMemory

data_dir = Path(sys.argv[2])
project_id = sys.argv[3]
shared = data_dir / 'context/projects' / project_id / 'shared'
shared.mkdir(parents=True, exist_ok=True)
fg, gm = FactGraph(shared), GlobalMemory(shared)
f1 = fg.add(problem_id=project_id, author='Iris', statement='Synthetic base lemma $x^2 \\ge 0$', proof='Trivial proof for f1.')
f2 = fg.add(problem_id=project_id, author='Sage', statement='Synthetic corollary', proof='Follows from f1.', predecessors=[f1])
e1 = gm.append('conclusion', 'Draft theorem for sg-step-1', 'Full proof draft 1', 'Iris', links={'subgoal': 'sg-step-1'})
e2 = gm.append('conclusion', 'Open candidate for sg-step-2', 'Draft proof 2', 'Sage', links={'subgoal': 'sg-step-2'})
gm.append('verification', 'Verified f1', 'Approved', 'verifier', verdict='correct', fact_id=f1)
gm.set_status(e1, 'verified', fact_id=f1)

print(json.dumps({'f1': f1, 'f2': f2, 'e1': e1, 'e2': e2}))`;

async function seededDashboard(t) {
  const pkg = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2e-pkg-')));
  t.after(() => fs.rm(pkg, { recursive: true, force: true }));
  await fs.cp(path.join(REPO, 'engine/src'), path.join(pkg, 'engine/src'), {
    recursive: true, filter: p => !p.includes('__pycache__') && !p.endsWith('.pyc'),
  });
  await fs.mkdir(path.join(pkg, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(pkg, 'dependencies/python/bin/python3'), 'fixture runtime placeholder', { mode: 0o700 });
  await fs.writeFile(path.join(pkg, 'dependencies/runtime.json'), JSON.stringify({
    schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3',
  }));
  await fs.mkdir(path.join(pkg, 'runtime'));
  for (const name of ['research_entry.py', 'research_read_frame.py']) {
    await fs.copyFile(path.join(REPO, 'packages/hana-math/runtime', name), path.join(pkg, 'runtime', name));
  }

  let f, appCore;
  const receipts = new Map();
  f = await fixture(t, {
    directorAccess,
    createCore({ taskId }) {
      return appCore ? appCore.createCore({ taskId }) : createResearchRuntime(f.sdk, { taskId, packageRoot: pkg, platform: 'darwin', arch: 'arm64' });
    },
  });
  if (managed) {
    appCore = createAppResearchCore(f.sdk, { packageRoot: pkg });
    t.after(() => appCore.dispose());
  }

  f.sdk.runtime = {
    async start(cmd) {
      const isFrame = cmd.args[3]?.endsWith('research_read_frame.py');
      const requestId = isFrame ? cmd.args[5] : JSON.parse(await fs.readFile(cmd.args[4], 'utf8')).requestId;
      await run(python, cmd.args, { cwd: cmd.cwd, timeout: 15000 });
      const receipt = { runtimeId: requestId, state: 'exited', exitCode: 0, runtime: 'command', profile: 'scoped', network: 'none' };
      receipts.set(requestId, receipt);
      return receipt;
    },
    async get(id) { return receipts.get(id); },
    async stop(id) { return receipts.get(id); },
    watch() { assert.fail('Terminal fixture receipt needs no watch'); },
  };

  const p = await f.create({ problem: 'Synthetic 2E problem', researchers: [], capacity: 1 });
  const seeded = JSON.parse((await run(python, ['-I', '-S', '-B', '-c', SEED_SCRIPT, path.join(pkg, 'engine/src'), f.dataDir, p.projectId], { timeout: 15000 })).stdout);
  return { f, p, seeded };
}

test('active successor can open its inherited graph, then overview and memory on the same dashboard', { skip: !managed }, async t => {
  const { f, p, seeded } = await seededDashboard(t);
  await f.service.goal('pause', { projectId: p.projectId }, origin);
  const { artifact } = await f.service.proofArtifacts.extract({
    projectId: p.projectId, rootFactIds: [seeded.f2], artifactKind: 'independent_result',
    targetStatement: 'Synthetic corollary', createdBy: 'creator',
  });
  const { projectId } = await f.service.forkFromProof({
    sourceProjectId: p.projectId, sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal', confirmSupersede: true, idempotencyKey: 'dashboard-successor',
  }, origin);
  await authorizeTeam(f, { projectId });
  await f.service.goal('start', { projectId, authorized: true }, origin);
  const dashboard = f.service.workspaceDashboard;
  const scope = await dashboard.current(() => true);
  assert.equal(scope.projectId, projectId);
  assert.equal(scope.state, 'active');
  const read = path => dashboard.read(dashboardSelection(path), scope.generation, () => true);
  const graph = await read('/api/factgraph');
  const overview = await read('/api/overview');
  const memory = await read('/api/channels');
  assert.deepEqual(graph.provenance, {
    parentProjectId: p.projectId, seedMode: 'closure_dag', seedFactIds: [seeded.f1, seeded.f2].sort(),
    invalidatedSeedFactIds: [], imports: [],
  });
  assert.deepEqual(graph.edges, [{ source: seeded.f1, target: seeded.f2 }]);
  assert.equal(overview.project, projectId);
  assert.equal(overview.facts, 2);
  assert.deepEqual(memory.channels.map(c => c.kind), liveChannels);
});

test('Phase 2E end-to-end: live dashboard views (Objective overview, factgraph, merged _status) & .hanamathgraph compat with real Python Core', posixOnly, async (t) => {
  const { f, p, seeded } = await seededDashboard(t);
  const initial = await initialCollaboration(f, p.projectId);

  const { objectiveId } = await f.service.invokeObjective('objective', {
    action: 'create', title: 'Base step', statement: 'Prove the base lemma.',
  }, p.context);
  const reader = await f.service.authorizeDashboardView({ projectId: p.projectId }, origin);

  const ov1 = await reader({ view: 'overview' }, () => true);
  const [free] = initial.objectives;
  assert.deepEqual(ov1.collaboration.objectives.map(o => o.objectiveId).sort(), [free.objectiveId, objectiveId].sort());
  assert.deepEqual(ov1.collaboration.objectives.find(o => o.objectiveId === free.objectiveId), free);
  assert.equal(ov1.workers, undefined);
  assert.deepEqual(ov1.team, { capacity: 1, remaining: 1, members: [] });
  assert.equal(ov1.researchMode, 'default');
  await f.service.setResearchMode({ projectId: p.projectId, researchMode: 'focused' }, origin);
  const switched = await reader({ view: 'overview' }, () => true);
  assert.equal(switched.researchMode, 'focused');
  assert.deepEqual(switched.collaboration, ov1.collaboration);
  assert.equal(ov1.verdicts.correct, 1);
  assert.equal(ov1.channel_counts.conclusion, 2);

  const fg = await reader({ view: 'factgraph' }, () => true);
  assert.equal(fg.nodes.length, 2);
  assert.equal(fg.edges.length, 1);
  assert.deepEqual(fg.edges, [{ source: seeded.f1, target: seeded.f2 }]);

  const ch = await reader({ view: 'channel', kind: 'conclusion' }, () => true);
  assert.equal(ch.count, 2);
  const e1 = ch.entries.find(e => e.id === seeded.e1);
  const e2 = ch.entries.find(e => e.id === seeded.e2);
  assert.equal(e1.status, 'verified');
  assert.equal(e1.fact_id, seeded.f1);
  assert.deepEqual(e1.links, { subgoal: 'sg-step-1' });
  assert.equal(e2.status, 'unverified');
  assert.deepEqual(e2.links, { subgoal: 'sg-step-2' });

  // Export binds the Objective snapshot to the verified facts.
  const snap = await f.service.dashboardSnapshot({ projectId: p.projectId }, origin);
  const decoded = decodeSnapshot({ encoding: 'base64', content: snap.bytes.toString('base64') });
  assert.equal(decoded.projectId, p.projectId);
  assert.equal(decoded.graph.nodes.length, 2);
  assert.deepEqual(decoded.collaboration, ov1.collaboration);
  assert.equal(Object.hasOwn(decoded.graph, 'subgoals'), false);
});

test('Legacy snapshot compatibility: WorkspaceSnapshotArchive validates archived subgoal_counts, subgoals, and subgoal_edges and rejects tampering', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2e-archive-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createContextStore(dir);
  const archive = createWorkspaceSnapshotArchive(store);
  const f1 = '0123456789abcdef';
  const endedAt = 1760000000123;
  const meta = { projectId: 'project-2e-arch', endedAt, scopeSeal: 'a'.repeat(64), inventoryRevision: 'b'.repeat(64) };
  const subgoals = [
    {
      id: 'sg-1', title: 'Solved step', status: 'solved', description: 'Done',
      dependsOnFactIds: [], dependsOnSubgoalIds: [], solvedFactIds: [f1],
      abandonedReason: null, delegatedProjectId: null, reopenCount: 0, depth: 0,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
    },
    {
      id: 'sg-2', title: 'Active step', status: 'active', description: 'Next',
      dependsOnFactIds: [f1], dependsOnSubgoalIds: ['sg-1'], solvedFactIds: [],
      abandonedReason: null, delegatedProjectId: null, reopenCount: 0, depth: 1,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
    },
  ];
  const subgoal_edges = [
    { source: f1, target: 'sg-2', kind: 'fact_to_subgoal' },
    { source: 'sg-1', target: 'sg-2', kind: 'subgoal_to_subgoal' },
    { source: 'sg-1', target: f1, kind: 'subgoal_solved_by' },
  ];
  const channelCounts = Object.fromEntries(liveChannels.map(k => [k, 0]));
  const roles = ['result', 'result', 'result', 'result', 'judgment', 'judgment', 'deadend', 'deadend', 'verify', 'strategy', 'strategy'];
  const panels = {
    '/api/overview': {
      project: meta.projectId, researchMode: 'focused', facts: 1, facts_with_predecessors: 0, facts_by_author: { 'Iris': 1 },
      channel_counts: channelCounts, verdicts: {}, updated_at: endedAt / 1000,
      subgoal_counts: { active: 1, solved: 1, abandoned: 0, delegated: 0, total: 2 },
    },
    '/api/factgraph': {
      nodes: [{ id: f1, author: 'Iris', problem_id: meta.projectId, statement: 'Stmt', proof: 'Proof', intuition: '', predecessors: [], depth: 0 }],
      edges: [], max_depth: 0, subgoals, subgoal_edges,
      provenance: { parentProjectId: 'project-source', seedFactIds: [f1], imports: [],
        seedMode: 'closure_dag', invalidatedSeedFactIds: [f1] },
    },
    '/api/channels': { channels: liveChannels.map((kind, i) => ({ kind, role: roles[i], count: 0 })) },
    ...Object.fromEntries(liveChannels.map(kind => [`/api/channel/${kind}`, { kind, count: 0, entries: [] }])),
  };

  await archive.publish({ ...meta, panels }, () => true);
  const reloaded = createWorkspaceSnapshotArchive(store);
  const ticket = await reloaded.load();
  assert.equal(ticket.projectId, meta.projectId);
  const ov = reloaded.read(ticket, { view: 'overview' }, () => true);
  assert.equal(ov.researchMode, 'focused');
  assert.deepEqual(ov.subgoal_counts, { active: 1, solved: 1, abandoned: 0, delegated: 0, total: 2 });
  const fg = reloaded.read(ticket, { view: 'factgraph' }, () => true);
  assert.equal(fg.subgoals.length, 2);
  assert.deepEqual(fg.provenance, panels['/api/factgraph'].provenance);

  // Tampered subgoal_counts mismatch with graph subgoals is rejected
  const badPanels = structuredClone(panels);
  badPanels['/api/overview'].subgoal_counts.active = 99;
  badPanels['/api/overview'].subgoal_counts.total = 100;
  const badDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2e-bad-')));
  t.after(() => fs.rm(badDir, { recursive: true, force: true }));
  const badArchive = createWorkspaceSnapshotArchive(createContextStore(badDir));
  const badMode = structuredClone(panels);
  badMode['/api/overview'].researchMode = 'custom';
  await assert.rejects(badArchive.publish({ ...meta, panels: badMode }, () => true), { code: 'WORKSPACE_SNAPSHOT_INVALID' });
  await assert.rejects(
    badArchive.publish({ ...meta, panels: badPanels }, () => true),
    { code: 'WORKSPACE_SNAPSHOT_INVALID' },
  );
});

test('Objective team, costs and Leader in overview; archived graph and memory overlays remain readable', async (t) => {
  // Lightweight synthetic DOM supporting selectors, classes, checkboxes, and events
  class FakeNode {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.parentNode = null;
      this.hidden = false;
      this.checked = false;
      this.scrollTop = 0;
      this._text = '';
      this._className = '';
      this.attributes = new Map();
      this.classList = {
        add: (...cls) => { const s = new Set(this.className.split(/\s+/).filter(Boolean)); cls.forEach(c => s.add(c)); this.className = [...s].join(' '); },
        remove: (...cls) => { const s = new Set(this.className.split(/\s+/).filter(Boolean)); cls.forEach(c => s.delete(c)); this.className = [...s].join(' '); },
        toggle: (c, force) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean));
          const on = force === undefined ? !s.has(c) : Boolean(force);
          if (on) s.add(c); else s.delete(c);
          this.className = [...s].join(' ');
          return on;
        },
        contains: c => this.className.split(/\s+/).includes(c),
      };
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v || ''); }
    get textContent() {
      return this._text + this.children.map(c => typeof c === 'string' ? c : c.textContent).join('');
    }
    set textContent(v) { this.children = []; this._text = v == null ? '' : String(v); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    appendChild(child) {
      if (typeof child === 'string') { this.children.push(child); return child; }
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...items) { for (const x of items) this.appendChild(x); }
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    }
    replaceChildren(...items) {
      for (const c of this.children) if (c && typeof c === 'object') c.parentNode = null;
      this.children = [];
      this._text = '';
      for (const x of items) this.appendChild(x);
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i !== -1) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
    contains(other) {
      if (other === this) return true;
      return this.children.some(c => c && typeof c === 'object' && c.contains(other));
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    querySelectorAll(sel) {
      const out = [];
      const match = node => {
        if (sel.startsWith('.')) return sel.slice(1).split('.').every(c => node.classList.contains(c));
        return node.tagName.toLowerCase() === sel.toLowerCase();
      };
      const walk = node => {
        for (const c of node.children) {
          if (c instanceof FakeNode) {
            if (match(c)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
  }

  const byId = new Map();
  const ids = ['#conn-banner', '#project-badge', '#refresh-note', '#landing-state', '#ov-cards', '#ov-workers-panel', '#ov-research-mode', '#ov-workers',
    '#ov-channels', '#ov-authors', '#ov-verdicts', '#graph', '#graph-subgoal-controls', '#graph-stat', '#fact-detail',
    '#mem-subtabs', '#mem-filters', '#mem-list', '#tab-overview', '#tab-graph', '#tab-memory'];
  for (const id of ids) byId.set(id, new FakeNode());
  const navLinks = ['overview', 'graph', 'memory'].map((tab, i) => {
    const n = new FakeNode('button');
    n.className = 'nav-link' + (i === 0 ? ' active' : '');
    n.dataset.tab = tab;
    return n;
  });
  const tabs = ['overview', 'graph', 'memory'].map((tab, i) => {
    const n = byId.get(`#tab-${tab}`);
    n.id = `tab-${tab}`;
    n.className = 'tab' + (i === 0 ? ' active' : '');
    return n;
  });

  let lastChartOption = null, chartClickHandler = null;
  const fakeChart = {
    setOption(opt) { lastChartOption = opt; },
    getOption() { return lastChartOption; },
    off(evt) { if (evt === 'click') chartClickHandler = null; },
    on(evt, fn) { if (evt === 'click') chartClickHandler = fn; },
    resize() {},
    dispose() { chartClickHandler = null; },
  };
  const fakeDocument = {
    hidden: false,
    body: new FakeNode('body'),
    createElement(tag) {
      if (tag === 'canvas') {
        return { getContext: () => ({ clearRect() {}, fillRect() {}, getImageData: () => ({ data: [100, 120, 140, 255] }) }) };
      }
      return new FakeNode(tag);
    },
    createTextNode(txt) { return { textContent: String(txt), remove() {}, parentNode: null }; },
    querySelector(sel) {
      if (sel === '.nav-link.active') return navLinks.find(n => n.classList.contains('active')) ?? null;
      return byId.get(sel) ?? null;
    },
    querySelectorAll(sel) {
      if (sel === '.nav-link') return navLinks;
      if (sel === '.tab') return tabs;
      return [];
    },
  };
  const prevGlobals = {
    document: globalThis.document, window: globalThis.window, echarts: globalThis.echarts,
    getComputedStyle: globalThis.getComputedStyle,
  };
  globalThis.document = fakeDocument;
  globalThis.window = { markdownit: null, katex: null };
  globalThis.echarts = { init: () => fakeChart };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#6366f1' });
  t.after(() => Object.assign(globalThis, prevGlobals));

  const appUrl = pathToFileURL(path.join(REPO, 'packages/hana-math/ui/dashboard/app.js')).href + `?phase2e=${Date.now()}`;
  const { mountWorkspaceDashboard, mountDashboard } = await import(appUrl);

  const selectedCalls = [];
  const ws = mountWorkspaceDashboard((tab, ch) => selectedCalls.push([tab, ch]));
  const scope = { state: 'active', projectId: 'project-ui', generation: 'gen-1' };

  // 1. Overview groups members by Objective, with available points and Leader.
  const overview = {
    scope, tab: 'overview', changes: { data: true, channel: false, entries: false },
    data: {
      project: 'project-ui', facts: 2, facts_with_predecessors: 1, pruned_facts: 3, facts_by_author: { 'Iris': 2 },
      channel_counts: { conclusion: 2, plan: 1 }, verdicts: { correct: 2, wrong: 1 }, updated_at: 1760000000,
      collaboration: { projectNotes: '', objectives: [{ objectiveId: 'obj-1', title: 'Base step',
        statement: 'Prove the base lemma.', members: ['Iris'], leader: 'Iris', memory: [] }] },
      team: { capacity: 3, remaining: 1, members: [
        { romanName: 'Iris', state: 'active', cost: 2 },
        { romanName: 'Sage', state: 'idle', cost: 1 },
      ] },
    },
  };
  const mode = byId.get('#ov-research-mode');
  ws.render(overview);
  assert.equal(mode.hidden, true);
  for (const [researchMode, name] of [['focused', '钻研攻坚'], ['default', '默认模式']]) {
    ws.render({ ...overview, data: { ...overview.data, researchMode } });
    assert.equal(mode.hidden, false);
    assert.equal(mode.textContent, name);
  }
  const cards = byId.get('#ov-cards').children;
  assert.equal(cards.length, 3);
  assert.equal(cards[0].textContent.startsWith('已核验事实'), true);
  assert.match(cards[0].textContent, /已核验事实2有前驱 1 · 剪枝 3/);
  assert.match(cards[2].textContent, /核验结果3正确 2 · 未通过 1/);
  assert.match(byId.get('#ov-verdicts').textContent, /未通过 1/);
  assert.match(cards[1].textContent, /研究课题1有成员 1 · 交流 0 条/);
  assert.equal(byId.get('#ov-workers-panel').hidden, false);
  const [points, objective, others] = byId.get('#ov-workers').children;
  assert.equal(points.textContent, '私有池 · 可用点数 1 / 3');
  assert.match(objective.textContent, /Base step.*Iris.*占用 2 点.*运行中Leader/);
  assert.match(others.textContent, /其他研究员.*Sage.*需 1 点.*空闲/);

  // 1b. Clicking #project-badge copies the canonical projectId without mutating textContent
  const copiedTexts = [];
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async txt => { copiedTexts.push(txt); } } },
  });
  t.after(() => {
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    else delete globalThis.navigator;
  });
  const badge = byId.get('#project-badge');
  assert.equal(badge.textContent, 'project-ui');
  assert.equal(badge.dataset.copyValue, 'project-ui');
  assert.equal(typeof badge.onclick, 'function');
  badge.onclick();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(copiedTexts, ['project-ui']);
  assert.equal(badge.dataset.copied, 'true');
  assert.equal(badge.textContent, 'project-ui');

  // 2. Fact Graph shows solid facts + active subgoal by default; toggles reveal solved/abandoned; click opens subgoal detail
  const f1 = '0123456789abcdef';
  const graphData = {
    nodes: [{ id: f1, author: 'Iris', problem_id: 'project-ui', statement: 'Base', proof: 'Proof', intuition: '', predecessors: [], depth: 0 }],
    edges: [], max_depth: 0,
    subgoals: [
      { id: 'sg-step-1', title: 'Solved base', status: 'solved', description: 'Done', dependsOnFactIds: [], dependsOnSubgoalIds: [], solvedFactIds: [f1], abandonedReason: null, delegatedProjectId: null, reopenCount: 0, depth: 0, createdAt: '', updatedAt: '' },
      { id: 'sg-step-2', title: 'Active target', status: 'active', description: 'Prove next', dependsOnFactIds: [f1], dependsOnSubgoalIds: ['sg-step-1'], solvedFactIds: [], abandonedReason: null, delegatedProjectId: null, reopenCount: 0, depth: 1, createdAt: '', updatedAt: '' },
      { id: 'sg-dead', title: 'Dead branch', status: 'abandoned', description: '', dependsOnFactIds: [], dependsOnSubgoalIds: [], solvedFactIds: [], abandonedReason: 'Blocked', delegatedProjectId: null, reopenCount: 0, depth: 0, createdAt: '', updatedAt: '' },
    ],
    subgoal_edges: [
      { source: f1, target: 'sg-step-2', kind: 'fact_to_subgoal' },
      { source: 'sg-step-1', target: 'sg-step-2', kind: 'subgoal_to_subgoal' },
      { source: 'sg-step-1', target: f1, kind: 'subgoal_solved_by' },
    ],
  };
  navLinks[1].onclick(); // switch to graph tab
  ws.render({ scope, tab: 'graph', data: graphData, changes: { data: true, channel: false, entries: false } });
  ws.graphValidated(scope, graphData);
  assert.equal(byId.get('#graph-subgoal-controls').hidden, false);
  // Default: only 1 fact + 1 active subgoal (solved & abandoned hidden by default)
  assert.deepEqual(lastChartOption.series[0].data.map(n => n.id), [f1, 'sg-step-2']);
  assert.equal(lastChartOption.series[0].links.length, 1); // only f1 -> sg-step-2
  assert.match(byId.get('#graph-stat').textContent, /1 条事实 · 0 条边 · 最大深度 0 · 子目标进行中 1 \/ 3/);

  // Toggle "solved (1)" ON -> reveals sg-step-1 + subgoal_to_subgoal + subgoal_solved_by edges
  const toggles = byId.get('#graph-subgoal-controls').querySelectorAll('input');
  assert.equal(toggles.length, 2);
  toggles[0].checked = true;
  toggles[0].onchange();
  assert.deepEqual(lastChartOption.series[0].data.map(n => n.id), [f1, 'sg-step-1', 'sg-step-2']);
  assert.equal(lastChartOption.series[0].links.length, 3);
  const solvedSgNode = lastChartOption.series[0].data.find(n => n.id === 'sg-step-1');
  const activeSgNode = lastChartOption.series[0].data.find(n => n.id === 'sg-step-2');
  assert.equal(activeSgNode.symbol, 'roundRect');
  assert.equal(activeSgNode.symbolRotate, 45);
  assert.equal(activeSgNode.symbolSize, 11);
  assert.equal(activeSgNode.label.show, false);
  assert.equal(solvedSgNode.symbol, 'roundRect');
  assert.equal(solvedSgNode.symbolRotate, 45);
  assert.equal(solvedSgNode.symbolSize, 8.5);
  assert.equal(solvedSgNode.label.show, false);
  const activeDepLink = lastChartOption.series[0].links.find(l => l.source === f1 && l.target === 'sg-step-2');
  const solvedByLink = lastChartOption.series[0].links.find(l => l.source === 'sg-step-1' && l.target === f1);
  assert.equal(activeDepLink.lineStyle.type, 'dashed');
  assert.equal(activeDepLink.lineStyle.opacity, 0.4);
  assert.equal(solvedByLink.lineStyle.opacity, 0.3);
  assert.equal(activeDepLink.emphasis.lineStyle.opacity, 0.9);

  // Clicking active subgoal node renders full subgoal detail panel
  assert.ok(typeof chartClickHandler === 'function');
  chartClickHandler({ dataType: 'node', data: { id: 'sg-step-2', nodeKind: 'subgoal' } });
  const detailText = byId.get('#fact-detail').textContent;
  assert.match(detailText, /sg-step-2/);
  assert.match(detailText, /Active target/);
  assert.match(detailText, /Prove next/);
  assert.match(detailText, /依赖的事实/);
  assert.match(detailText, /依赖的子目标/);

  // 3. Global Memory renders merged verified status badge, subgoal tags, and interactive subgoal filtering
  navLinks[2].onclick(); // switch to memory tab
  const memEntries = [
    { id: '1111111111111111', author: 'Iris', status: 'verified', fact_id: f1, links: { subgoal: 'sg-step-1' }, timestamp_utc: '2026-01-01T00:00:01Z', claim: 'Claim one', evidence: '' },
    { id: '2222222222222222', author: 'Sage', status: 'unverified', fact_id: null, links: { subgoal: 'sg-step-2' }, timestamp_utc: '2026-01-01T00:00:02Z', claim: 'Claim two', evidence: '' },
  ];
  ws.render({
    scope, tab: 'memory', channel: 'conclusion',
    data: { channels: [{ kind: 'conclusion', role: 'result', count: 2 }] },
    entries: memEntries,
    changes: { data: true, channel: true, entries: true },
  });
  assert.equal(byId.get('#mem-filters').hidden, false);
  const pills = byId.get('#mem-filters').querySelectorAll('.filter-pill');
  assert.deepEqual(pills.map(p => p.textContent), ['全部 (2)', 'sg-step-1 (1)', 'sg-step-2 (1)']);
  assert.equal(byId.get('#mem-list').children.length, 2);
  assert.equal(byId.get('#mem-list').querySelectorAll('.tag.verified').length, 1);
  assert.equal(byId.get('#mem-list').querySelectorAll('.tag.subgoal').length, 2);

  // Filter by sg-step-2 -> only Claim two visible; click All -> both restored
  pills[2].onclick();
  assert.equal(byId.get('#mem-list').children.length, 1);
  assert.match(byId.get('#mem-list').textContent, /Claim two/);
  const refreshedPills = byId.get('#mem-filters').querySelectorAll('.filter-pill');
  refreshedPills[0].onclick();
  assert.equal(byId.get('#mem-list').children.length, 2);

  ws.render({ scope, tab: 'memory', channel: 'verification',
    data: { channels: [{ kind: 'verification', role: 'verify', count: 1 }] },
    entries: [{ ...memEntries[0], status: 'open', fact_id: null, kind: 'verification', verdict: 'wrong',
      verification_report: { gaps: [{ location: '§3', issue: 'Source unavailable', reason: 'unresolved' }] } }],
    changes: { data: true, channel: true, entries: true } });
  assert.match(byId.get('#mem-list').textContent, /未通过.*审查未决.*§3.*Source unavailable/);
  assert.doesNotMatch(byId.get('#mem-list').textContent, /错误|反例|证伪/);

  // 4. Legacy snapshot without subgoals renders cleanly with overlay controls hidden
  const unmountSnap = mountDashboard({
    snapshot: {
      projectId: 'legacy-snap', capturedAt: 1760000000000,
      graph: { nodes: graphData.nodes, edges: [], max_depth: 0 },
    },
  });
  assert.equal(byId.get('#graph-subgoal-controls').hidden, true);
  assert.equal(byId.get('#graph-stat').textContent, '1 条事实 · 0 条边 · 最大深度 0');
  unmountSnap();
  ws.dispose();
});
