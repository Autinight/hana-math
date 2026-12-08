import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPanel, projectRoles, registerPanel } from '../packages/hana-math/panel-service.mjs';
import { adaptContract, CONTRACT_REPLACEMENTS } from '../packages/hana-math/contract-adaptation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'packages', 'hana-math');
const read = (file) => fs.readFileSync(path.join(app, file), 'utf8');
const cards = ['main', 'worker', 'verifier', 'explorer'].map((id) => ({ id, card: JSON.parse(read(`roles/${id}/card.json`)) }));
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
  assert.deepEqual(roles.map(({ id, name }) => [id, name]), [['main', 'main'], ['worker', 'worker'], ['verifier', 'verifier'], ['explorer', 'math explorer']]);
  assert.doesNotMatch(JSON.stringify(roles), /PRIVATE_|prompts|identity|models|config|untrusted/);
});

test('panel needs no public assistant list and returns roles with their App avatars', async () => {
  const sdk = fakeSdk();
  const data = await loadPanel(sdk);
  assert.deepEqual(sdk.calls, [['roles.list'], ['agents.list', { lifecycle: 'all' }]]);
  assert.deepEqual(Object.keys(data), ['roles']);
  assert.equal(data.roles.state, 'ready');
  assert.deepEqual(data.roles.items.map((item) => [item.id, item.agentId]), [['main', null], ['worker', null], ['verifier', null], ['explorer', null]]);
  assert.ok(data.roles.items.every((item) => item.avatarUrl === './assets/avatars/preset.png'));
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
  for (const roles of [[], roleRows().slice(1), [...roleRows(), roleRows()[0]], roleRows().map((row) => ({ ...row, appId: 'other-app' }))]) {
    const sdk = fakeSdk(); sdk.roles.list = async () => ({ roles });
    assert.deepEqual(await loadPanel(sdk), { roles: { state: 'error', items: [] } });
  }
  const sdk = fakeSdk([{ id: 'foreign', name: 'Foreign Main', state: 'active', visibility: 'plugin_private', ownerPluginId: 'other' }]);
  sdk.storage.global.get = async (key) => key === 'profile.role.main' ? { agentId: 'foreign' } : null;
  // Forged binding on one role isolates that role as unavailable without hiding healthy sibling roles.
  const panel = await loadPanel(sdk);
  assert.equal(panel.roles.state, 'ready');
  assert.equal(panel.roles.items[0].state, 'unavailable');
  assert.equal(panel.roles.items[0].agentId, null);
  assert.equal(panel.roles.items[1].id, 'worker');
});

test('persisted active role instance supplies the edited name without leaking private config', async () => {
  const sdk = fakeSdk([{ id: 'hana-math-main', name: 'Saved Main', state: 'active', ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' }, config: { secret: 'SECRET' } }]);
  sdk.storage.global.get = async (key) => key === 'profile.role.main' ? { agentId: 'hana-math-main' } : null;
  const result = await loadPanel(sdk);
  assert.equal(result.roles.items[0].name, 'Saved Main'); assert.equal(result.roles.items[0].agentId, 'hana-math-main');
  assert.doesNotMatch(JSON.stringify(result), /SECRET|config|plugin_private/);
});

test('three read-only CharacterCards pin verbatim Danus static contracts and first paragraphs without a runtime source dependency', () => {
  // These hashes lock decoded UTF-8 prompt bytes; this test never reads a sibling repository.
  const locked = {
    main: ['AGENTS.md', '2a6ba2b3fd4e267e587e90bcc63c45d0f8c73bf16e403b3ba0e18a56673ae975'],
    worker: ['agents/contracts/worker.md', '44576585a4975f4417f0adf78e6ec1bb71be316fde7e4ab182020d831ef8ab19'],
    verifier: ['agents/contracts/verifier.md', '256229a5ee9f95c4d03ec2d1258eb3bb75f78df6e36ac193e870bea4ef32c563'],
  };
  // The upstream hashes above pin the originals. Cards carry the registered
  // environment adaptation (parity D-03), so the byte equality is against it.
  const provenance = JSON.parse(read('prompt-sources.json'));
  assert.equal(provenance.schemaVersion, 1); assert.equal(provenance.sourceRepository, 'Danus');
  assert.deepEqual(Object.keys(provenance.roles).sort(), ['main', 'verifier', 'worker']);
  assert.deepEqual(fs.readdirSync(path.join(app, 'roles')).sort(), [
    'explorer', 'main',
    'paper-auditor', 'paper-citation', 'paper-editor', 'paper-reader', 'paper-referee', 'paper-writer',
    'verifier', 'worker',
  ]);
  // Explorer is separately derived/pinned; it is not inserted into the original verbatim map.
  for (const { id, card } of cards.filter(row => row.id !== 'explorer')) {
    assert.equal(card.kind, 'CharacterCard'); assert.equal(card.schemaVersion, 1);
    assert.equal(card.package.name, `Hana Math · ${id}`);
    assert.deepEqual(card.agent, { id: `math-${id}`, name: id, yuan: 'kong' });
    const [sourcePath, sha256] = locked[id];
    const upstream = readFileSync(path.join(app, 'references/danus', sourcePath), 'utf8');
    assert.equal(createHash('sha256').update(upstream, 'utf8').digest('hex'), sha256, `${id} upstream source is unchanged`);
    assert.deepEqual(provenance.roles[id], { sourcePath, sha256, adaptedSha256: createHash('sha256').update(card.prompts.agents, 'utf8').digest('hex'),
      sourceGitHead: '839c471d0560b9b5308afc6cbb59a138819fe16c', sourceLocallyModified: false,
      adaptation: { module: 'contract-adaptation.mjs', replacements: CONTRACT_REPLACEMENTS[id].filter((r) => r.from !== r.to).length } });
    assert.equal(card.prompts.agents, adaptContract(id, upstream), `${id} is upstream plus the registered replacements only`);
    const firstParagraph = card.prompts.agents.match(/^# [^\n]+\n\n([\s\S]*?)(?:\n\n|$)/)?.[1];
    assert.ok(firstParagraph, `${id} has a complete body paragraph after its title`);
    assert.equal(card.prompts.identity, firstParagraph, `${id} identity is verbatim, not an authored summary`);
    assert.equal(card.prompts.publicAgents, firstParagraph, `${id} publicAgents is the same original paragraph`);
    assert.ok(card.prompts.agents.endsWith('\n'));
    assert.match(card.prompts.agents, /text-only/i);
    assert.equal(Object.hasOwn(card, 'memory'), false); assert.equal(Object.hasOwn(card, 'identity'), false);
    assert.doesNotMatch(JSON.stringify(card), /\/Users\//);
  }
  const verifier = cards.find(({ id }) => id === 'verifier').card.prompts.agents;
  const verdictContract = verifier.match(/- `verdict` \(([^)\n]+)\)/)?.[1];
  assert.ok(verdictContract);
  assert.deepEqual([...verdictContract.matchAll(/"([^"]+)"/g)].map((match) => match[1]), ['correct', 'wrong']);
  assert.ok(verifier.includes('- Return `"correct"` if and only if both `critical_errors` and `gaps` are empty.'));
  assert.ok(verifier.includes('- Otherwise return `"wrong"`.'));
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

test('manifest contributes Math settings and exactly one primary dashboard page for Card Center and site navigation', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.version, JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version); assert.equal(manifest.id, 'hana-math'); assert.equal(manifest.manifestVersion, 2);
  assert.deepEqual(manifest.network, { allowedHosts: ['leansearch.net'], methods: ['POST'], allowLocalhost: false, defaultTimeoutMs: 20000, maxResponseBytes: 1048576 });
  assert.deepEqual(manifest.capabilities, ['app/agents.read', 'app/agents.manage', 'app/resources.read', 'app/resources.write', 'app/runtime.execute', 'app/runtime.native', 'app/runtime.network', 'app/process.spawn', 'app/tools.expose-to-model', 'app/tasks.manage', 'app/session.start-turn', 'app/session.switch-model', 'app/session.thinking-level', 'app/session.tools.configure', 'app/session.stage-file', 'app/sessions.home']);
  assert.deepEqual(Object.keys(manifest.contributes), ['settings', 'cards', 'previewers', 'cliFlags']);
  assert.deepEqual(manifest.contributes.cards, [{
    id: 'research-dashboard-page', title: '研究看板', face: { image: 'assets/cover.svg' },
    route: '/dashboard/workspace.html', realization: 'page', siteNavEntry: true, pageIcon: 'assets/dashboard-nav.svg',
    cardForm: 'edge-to-edge', titleMode: 'hide',
  }]);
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
