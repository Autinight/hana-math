import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPanel, projectRoles, registerPanel } from '../packages/hana-math/panel-service.mjs';
import { objectiveMainInstructions } from '../packages/hana-math/profile-service.mjs';
import { objectiveRole } from '../packages/hana-math/objective-tools.mjs';
import { message } from '../packages/hana-math/messages.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'packages', 'hana-math');
const read = (file) => fs.readFileSync(path.join(app, file), 'utf8');
const cards = ['main', 'refiner', 'worker', 'verifier'].map((id) => ({ id, card: JSON.parse(read(`roles/${id}/card.json`)) }));
const roleRows = () => cards.map(({ id, card }) => ({ roleId: id, appId: 'hana-math', agent: card.agent, prompts: card.prompts }));
function fakeSdk(agents = []) {
  const calls = [];
  return {
    calls,
    agents: { async list(input) {
      calls.push(['agents.list', input]);
      assert.deepEqual(input, { lifecycle: 'all' }, 'only the App role binding list is available');
      return { agents };
    } },
    roles: { async list() { calls.push(['roles.list']); return { roles: roleRows() }; } },
    storage: { global: { async get() { return null; } } },
  };
}

test('role projection preserves order without exposing identity, config, models, prompts or untrusted avatars', () => {
  const roles = projectRoles({ roles: roleRows().map((row) => ({ ...row, agent: { ...row.agent, identity: 'PRIVATE_IDENTITY', models: { secret: 'PRIVATE_MODEL' }, config: { token: 'PRIVATE_CONFIG' }, avatar: '/untrusted' } })) });
  assert.deepEqual(roles.map(({ id, name }) => [id, name]), [['main', 'main'], ['refiner', 'refiner'], ['worker', 'worker'], ['verifier', 'verifier']]);
  assert.doesNotMatch(JSON.stringify(roles), /PRIVATE_|prompts|identity|models|config|untrusted/);
});

test('panel needs no public assistant list and returns roles with their App avatars', async () => {
  const sdk = fakeSdk();
  const data = await loadPanel(sdk);
  assert.deepEqual(sdk.calls, [['roles.list'], ['agents.list', { lifecycle: 'all' }]]);
  assert.deepEqual(Object.keys(data), ['roles']);
  assert.equal(data.roles.state, 'ready');
  assert.deepEqual(data.roles.items.map((item) => [item.id, item.agentId]), [['main', null], ['refiner', null], ['worker', null], ['verifier', null]]);
  assert.ok(data.roles.items.every((item) => item.avatarUrl === `./assets/avatars/role-${item.id}.png`));
  for (const id of ['main', 'refiner', 'worker', 'verifier', 'paper-editor', 'paper-writer', 'paper-referee', 'paper-citation', 'paper-reader']) {
    assert.ok(fs.existsSync(path.join(app, 'ui', 'assets', 'avatars', `role-${id}.png`)), `missing role-${id}.png`);
  }
});

test('role settings and optional TeX settings report read failures independently', async () => {
  const tex = { configuredPath: null, available: false };
  for (const failure of [() => { throw new Error('PRIVATE_HOST_ERROR'); }, () => ({ roles: null }), () => ({ error: 'unsupported' }),
    () => ({ ok: false, roles: roleRows() }), () => ({ roles: roleRows(), error: 'PRIVATE_HOST_ERROR' })]) {
    const sdk = fakeSdk();
    sdk.roles.list = async () => failure();
    const result = await loadPanel(sdk, { getSettingsPanel: async () => tex });
    assert.deepEqual(result, { roles: { state: 'error', items: [] }, tex });
  }
  const result = await loadPanel(fakeSdk(), { async getSettingsPanel() { throw new Error('PRIVATE_TEX_ERROR'); } });
  assert.equal(result.roles.items.length, 4);
  assert.equal(result.tex.error.code, 'TEX_SETTINGS_READ_FAILED');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TEX_ERROR/);
});

test('invalid/foreign/duplicate role templates and forged private bindings fail closed', async () => {
  for (const roles of [[], roleRows().map((row) => ({ ...row, appId: 'other-app' }))]) {
    const sdk = fakeSdk(); sdk.roles.list = async () => ({ roles });
    assert.deepEqual(await loadPanel(sdk), { roles: { state: 'error', items: [] } });
  }
  for (const roles of [roleRows().slice(1), [...roleRows(), roleRows()[0]]]) {
    const sdk = fakeSdk(); sdk.roles.list = async () => ({ roles });
    const panel = await loadPanel(sdk);
    assert.deepEqual(panel.roles.unavailable, ['main']);
    assert.deepEqual(panel.roles.items.map(item => item.id), ['refiner', 'worker', 'verifier']);
  }
  const sdk = fakeSdk([{ id: 'foreign', name: 'Foreign Main', state: 'active', visibility: 'plugin_private', ownerPluginId: 'other' }]);
  sdk.storage.global.get = async (key) => key === 'profile.role.main' ? { agentId: 'foreign' } : null;
  // Forged binding on one role isolates that role as unavailable without hiding healthy sibling roles.
  const panel = await loadPanel(sdk);
  assert.equal(panel.roles.state, 'ready');
  assert.equal(panel.roles.items[0].state, 'unavailable');
  assert.equal(panel.roles.items[0].agentId, null);
  assert.equal(panel.roles.items[1].id, 'refiner');
  assert.equal(panel.roles.items[2].id, 'worker');
});

test('persisted active role instance supplies the edited name without leaking private config', async () => {
  const sdk = fakeSdk([{ id: 'hana-math-main', name: 'Saved Main', state: 'active', ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' }, config: { secret: 'SECRET' } }]);
  sdk.storage.global.get = async (key) => key === 'profile.role.main' ? { agentId: 'hana-math-main' } : null;
  const result = await loadPanel(sdk);
  assert.equal(result.roles.items[0].name, 'Saved Main'); assert.equal(result.roles.items[0].agentId, 'hana-math-main');
  assert.doesNotMatch(JSON.stringify(result), /SECRET|config|plugin_private/);
});

test('native CharacterCards enforce structural invariants, shared notation, and verifier verdict gate without upstream Danus files', () => {
  assert.deepEqual(fs.readdirSync(path.join(app, 'roles')).sort(), [
    'main',
    'paper-citation', 'paper-editor', 'paper-reader', 'paper-referee', 'paper-writer',
    'refiner', 'verifier', 'worker',
  ]);
  for (const { id, card } of cards) {
    assert.equal(card.kind, 'CharacterCard'); assert.equal(card.schemaVersion, 1);
    assert.equal(card.agent.id, `math-${id}`);
    assert.ok(card.prompts.identity.trim().length > 0);
    assert.ok(card.prompts.agents.trim().length > 0);
    assert.ok(card.prompts.agents.endsWith('\n'));
    assert.match(card.prompts.agents, /Write all mathematical notation in TeX\./);
    assert.equal(Object.hasOwn(card, 'memory'), false); assert.equal(Object.hasOwn(card, 'identity'), false);
    assert.doesNotMatch(JSON.stringify(card), /\/Users\//);
  }
  const verifier = cards.find(({ id }) => id === 'verifier').card.prompts.agents;
  assert.match(verifier, /Judge the claim as stated\./);
  assert.match(verifier, /Never supply an omitted argument on the author’s behalf\./);
});

test('Main shares the role card without mixing Objective and timed instructions', () => {
  const { prompts } = cards.find(({ id }) => id === 'main').card;
  const role = objectiveRole('main');
  assert.equal(prompts.identity, role.identity);
  const ordinary = prompts.agents + objectiveMainInstructions();
  assert.ok(ordinary.includes(role.common));
  assert.ok(ordinary.includes(role.duty));
  assert.doesNotMatch(ordinary, /handoff|due reviews|exploratory advice|gm_/i);
  const planning = message('B1', { deadline: 'noon' });
  assert.match(planning, /PROBLEM\.md.*TASK\.md.*one attainable objective/);
  const summary = message('B3', { assignment: 'Check the bridge', runFactIdsOrNone: 'none' });
  assert.match(summary, /Final summary only.*what remains open/);
  assert.match(summary, /Worker assignment\nCheck the bridge\n/);
  assert.match(summary, /non-revoked Fact IDs from this run — none/);
  for (const turn of [planning, summary]) {
    const timed = prompts.agents + turn;
    assert.doesNotMatch(timed, /math_timed_assign|gm_|worker_handoff/);
    assert.doesNotMatch(timed, /A freed slot is unused mathematical capacity/);
    assert.doesNotMatch(timed, /Leave the lane idle only when the project is\s+complete/);
    assert.doesNotMatch(timed, /Project Notes|shared objectives/);
  }
});

test('registration is awaited; only role editors and optional TeX settings accompany /panel', async () => {
  const tex = { configuredPath: null, available: false };
  for (const texService of [undefined, { getSettingsPanel: async () => tex }]) {
    const sdk = fakeSdk(); const routes = []; let registered = false;
    sdk.routes = { async register(registrar) {
      registrar({ get(route, handler) { routes.push({ method: 'GET', route, handler }); }, post(route, handler) { routes.push({ method: 'POST', route, handler }); } });
      await Promise.resolve(); registered = true;
    } };
    await registerPanel(sdk, undefined, undefined, texService);
    assert.equal(registered, true);
    assert.deepEqual(routes.map(({ method, route }) => [method, route]), [
      ['GET', '/panel'], ['GET', '/editor/role/:id'], ['POST', '/editor/role/:id'],
      ...(texService ? [['GET', '/settings/tex'], ['POST', '/settings/tex'], ['POST', '/settings/tex/test']] : []),
    ]);
    const result = await routes[0].handler({ json: (body) => body });
    assert.deepEqual(Object.keys(result), texService ? ['roles', 'tex'] : ['roles']);
    assert.equal(result.roles.items.length, 4);
    assert.equal(result.tex, texService ? tex : undefined);
    assert.deepEqual(sdk.calls, [['roles.list'], ['agents.list', { lifecycle: 'all' }]]);
  }
});

test('manifest contributes Math settings and independent Research, Paper Studio and Horizons pages', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.version, JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version); assert.equal(manifest.id, 'hana-math'); assert.equal(manifest.manifestVersion, 2);
  assert.deepEqual(manifest.network, { allowedHosts: ['leansearch.net'], methods: ['POST'], allowLocalhost: false, defaultTimeoutMs: 20000, maxResponseBytes: 1048576 });
  assert.deepEqual(manifest.capabilities, ['app/agents.read', 'app/agents.manage', 'app/resources.read', 'app/resources.write', 'app/runtime.execute', 'app/runtime.native', 'app/runtime.network', 'app/process.spawn', 'app/tools.expose-to-model', 'app/tasks.manage', 'app/session.start-turn', 'app/session.switch-model', 'app/session.thinking-level', 'app/session.tools.configure', 'app/session.stage-file', 'app/sessions.home', 'app/sessions.read']);
  assert.deepEqual(Object.keys(manifest.contributes), ['settings', 'cards', 'previewers', 'cliFlags']);
  assert.deepEqual(manifest.contributes.cards, [{
    id: 'research-dashboard-page', title: '研究看板', face: { image: 'assets/cover.svg' },
    route: '/dashboard/workspace.html', realization: 'page', siteNavEntry: true, pageIcon: 'assets/dashboard-nav.svg',
    cardForm: 'edge-to-edge', titleMode: 'hide',
  }, {
    id: 'paper-studio-page', title: '论文工作室', face: { image: 'assets/cover.svg' },
    route: '/paper-studio/workspace.html', realization: 'page', siteNavEntry: true, pageIcon: 'assets/paper-nav.svg',
    cardForm: 'edge-to-edge', titleMode: 'hide',
  }, {
    id: 'research-horizons-page', title: '研究视野', face: { image: 'assets/cover.svg' },
    route: '/research-horizons/workspace.html', realization: 'page', siteNavEntry: true, pageIcon: 'assets/horizons-nav.svg',
    cardForm: 'edge-to-edge', titleMode: 'hide',
  }]);
  for (const card of manifest.contributes.cards) {
    assert.match(read(`ui${card.route}`), /<!doctype html>/i);
    assert.match(read(`ui/${card.pageIcon}`), /<svg\b/);
  }
  assert.deepEqual(manifest.contributes.previewers, [{
    id: 'factgraph-snapshot', title: 'Hana Math Fact Graph',
    selectors: [{ extensions: ['hanamathgraph'] }], route: '/dashboard/index.html', mode: 'read',
  }, {
    id: 'live-dashboard', title: 'Hana Math Research Dashboard',
    selectors: [{ extensions: ['hanamathboard'] }], route: '/dashboard/live.html', mode: 'read',
  }]);
  assert.deepEqual(manifest.contributes.cliFlags, [{ name: 'core-self-test', type: 'boolean', description: 'Run one offline managed-core diagnostic during explicit validation startup', default: false }]);
  assert.equal(manifest.contributes.settings.ui.route, '/panel.html');
  assert.equal(manifest.icon, 'assets/icon.png');
  const icon = fs.readFileSync(path.join(app, manifest.icon));
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(read('ui/assets/cover.svg').trim(), fs.readFileSync(path.join(root, 'assets/icon.svg'), 'utf8').trim());
  assert.equal(fs.existsSync(path.join(app, 'tests')), false);
  const entry = read('index.js');
  // Allow only the entry's task-domain copy with the bootstrap handler binding.
  const adapter = /^[ \t]*const runtimeSdk = \{ \.\.\.sdk, tasks: \{ \.\.\.sdk\.tasks, registerHandler: boot\.attachHandler \} \};[ \t]*$/gm;
  assert.equal([...entry.matchAll(adapter)].length, 1, 'entry must wire exactly one bootstrap task adapter');
  const backend = [entry.replace(adapter, ''), read('panel-service.mjs'), read('profile-service.mjs')].join('\n');
  assert.doesNotMatch(backend, /\btasks\b/, 'no other task-domain access, including through runtimeSdk');
  assert.doesNotMatch(backend, /sdk\.(?:tools|tasks|sessions|config|bus)|\/api\/agents|app\/models\.infer|fetch\(|node:fs|setInterval/);
  assert.doesNotMatch(backend, /resources\.(?:materialize|edit|delete)\(/);
  // Agent resource refs and writes are checked behaviorally in profile.test.mjs.
});
