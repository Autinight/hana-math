import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAPER_ROLE_IDS, paperRoleToolNames } from '../packages/hana-math/paper-studio/paper-roles.mjs';
import { loadPanel } from '../packages/hana-math/panel-service.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../packages/hana-math');

test('blind reviewers and readers cannot access the project or network, and writers work offline', () => {
  for (const blindRole of ['paper-referee', 'paper-reader']) {
    const tools = paperRoleToolNames(blindRole);
    assert.ok(!tools.includes('paper_source_graph'), `${blindRole} must not have paper_source_graph`);
    assert.ok(!tools.includes('paper_source_memory'), `${blindRole} must not have paper_source_memory`);
    assert.ok(!tools.includes('web_fetch'));
    assert.ok(!tools.includes('web_search'), `${blindRole} must not have web_search`);
  }
  for (const id of PAPER_ROLE_IDS) assert.ok(!paperRoleToolNames(id).includes('read'));
  for (const name of ['web_search', 'web_fetch']) {
    assert.ok(!paperRoleToolNames('paper-writer').includes(name));
  }
  assert.ok(!paperRoleToolNames('paper-reader').includes('paper_review_submit'));
});

test('the settings panel offers separate research and paper roles', async () => {
  const allIds = ['main', 'refiner', 'worker', 'verifier', ...PAPER_ROLE_IDS];
  const roleRows = allIds.map(id => {
    const card = JSON.parse(fs.readFileSync(path.join(appRoot, 'roles', id, 'card.json'), 'utf8'));
    return { roleId: id, appId: 'hana-math', agent: card.agent, prompts: card.prompts };
  });
  const sdk = {
    roles: { async list() { return { roles: roleRows }; } },
    agents: { async list() { return { agents: [] }; } },
    storage: { global: { async get() { return null; } } },
  };
  const data = await loadPanel(sdk);
  assert.equal(data.roles.state, 'ready');
  assert.ok(data.roles.items.some(role => role.id === 'main'));
  assert.equal(data.paperRoles.state, 'ready');
  assert.deepEqual(new Set(data.paperRoles.items.map(r => r.id)), new Set(['paper-editor', 'paper-writer', 'paper-referee', 'paper-citation', 'paper-reader']));
});
