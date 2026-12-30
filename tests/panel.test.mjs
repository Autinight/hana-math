import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPanel, projectRoles } from '../packages/hana-math/panel-service.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'packages', 'hana-math');
const read = (file) => fs.readFileSync(path.join(app, file), 'utf8');
const cards = ['main', 'refiner', 'worker', 'verifier', 'evaluator'].map((id) => ({ id, card: JSON.parse(read(`roles/${id}/card.json`)) }));
const roleRows = () => cards.map(({ id, card }) => ({ roleId: id, appId: 'hana-math', agent: card.agent, prompts: card.prompts }));
function fakeSdk(agents = []) {
  return {
    agents: { async list() { return { agents }; } },
    roles: { async list() { return { roles: roleRows() }; } },
    storage: { global: { async get() { return null; } } },
  };
}

test('role projection preserves order without exposing identity, config, models, prompts or untrusted avatars', () => {
  const roles = projectRoles({ roles: roleRows().map((row) => ({ ...row, agent: { ...row.agent, identity: 'PRIVATE_IDENTITY', models: { secret: 'PRIVATE_MODEL' }, config: { token: 'PRIVATE_CONFIG' }, avatar: '/untrusted' } })) });
  assert.deepEqual(roles.map(({ id, name }) => [id, name]), [['main', 'main'], ['refiner', 'refiner'], ['worker', 'worker'], ['verifier', 'verifier'], ['evaluator', 'evaluator']]);
  assert.doesNotMatch(JSON.stringify(roles), /PRIVATE_|prompts|identity|models|config|untrusted/);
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
  assert.equal(result.roles.items.length, cards.length);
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
    assert.deepEqual(panel.roles.items.map(item => item.id), ['refiner', 'worker', 'verifier', 'evaluator']);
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

test('the published settings, cards and document handlers point to usable pages', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.version, JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version);
  const { settings, cards, previewers } = manifest.contributes;
  for (const { route } of [settings.ui, ...cards, ...previewers]) {
    assert.ok(fs.existsSync(path.join(app, 'ui', route)), route);
  }
  for (const extension of ['hanamathgraph', 'hanamathboard']) {
    assert.ok(previewers.some(view => view.mode === 'read' && view.selectors.some(s => s.extensions.includes(extension))), extension);
  }
});
