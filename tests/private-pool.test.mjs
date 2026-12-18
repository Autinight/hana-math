import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createPrivatePool, researcherPrompts, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import template from '../packages/hana-math/researcher-template.generated.mjs';

const model = { provider: 'private-provider', id: 'private-model' };
const operator = { actor: 'operator', guard() {}, async recheck() {} };
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-pool-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const catalog = [{ ...model, thinkingLevels: ['high'] }, { ...model, id: 'alternate' }];
  const sdk = { dataDir, models: { listAvailable: async () => ({ models: catalog }) } };
  const pool = createPrivatePool(sdk);
  const add = (romanName, extra) => pool.saveProfile({ expectedRevision: 0, changes: {
    displayName: '赵 • Private', romanName, model, thinkingLevel: 'high', ...extra,
  } }, operator);
  const copy = (p, romanName) => pool.saveProfile({ expectedRevision: p.revision, copyFrom: p.profileId, changes: { romanName } }, operator);
  const edit = (p, changes) => pool.saveProfile({ profileId: p.profileId, expectedRevision: p.revision, changes }, operator);
  const grant = (projectId, researchers, capacity = 4, expectedRevision = 0, source = operator) =>
    pool.authorize({ projectId, researchers, capacity, expectedRevision }, source);
  return { dataDir, sdk, pool, catalog, add, copy, edit, grant };
}

test('C01–05 empty pool, supplied Roman names only, separate copies, more than seven researchers, persistent identity', async t => {
  const f = await fixture(t);
  assert.deepEqual((await f.pool.settings()).people, []);
  await assert.rejects(f.add(undefined), { code: 'POOL_INVALID_ROMAN_NAME' });
  for (const cost of [0, -1, 0.1, null, '1']) await assert.rejects(f.add('Iris', { cost }), { code: 'POOL_INVALID_COST' });
  const iris = await f.add('Iris', { instructions: 'Check the boundary.', cost: 3 });
  assert.equal(iris.identity, template.identity);
  const names = ['Rowan', 'Talent', 'Sage', 'Dana', 'Hugo', 'Lina', 'Jade', 'hana-math-worker'];
  for (const name of names) {
    const p = await f.copy(iris, name);
    assert.notEqual(iris.profileId, p.profileId);
    assert.deepEqual(p, { ...iris, profileId: p.profileId, romanName: name });
    const prompts = researcherPrompts(p);
    assert.ok(prompts.agentsMd.endsWith('Check the boundary.\n'));
    assert.equal(prompts.agentsMd.split(template.writing).length, 2);
    assert.equal(prompts.agentsMd.split('Treat the statements of verified Facts as established theorems.').length, 2);
  }
  const after = createPrivatePool(f.sdk);
  assert.equal((await after.settings()).people.length, 9);
  const team = await f.grant('one', ['Iris', ...names]);
  assert.equal(team.researchers.length, 9);
  assert.deepEqual(await after.roster('one'), team);
  assert.doesNotMatch(JSON.stringify(team), /Private|person-|private-provider|private-model|high|boundary|赵/);
  await assert.rejects(f.grant('two', ['赵 • Private']), { code: 'POOL_NAME_UNAVAILABLE' });
  await f.grant('two', ['Iris']);
  const renamed = await f.edit(iris, { romanName: 'Irene' });
  const replacement = await f.add('Iris');
  assert.notEqual(replacement.profileId, renamed.profileId);
  for (const p of ['one', 'two']) {
    assert.equal((await f.pool.roster(p)).researchers[0].romanName, 'Irene');
    await after.transaction(({ index }) => assert.equal(index.grants[p].members[0].id, iris.profileId));
  }
});

test('C02–09 name check and save linearize across services, stale edits and revoked commits have no effect', async t => {
  const f = await fixture(t);
  const p = await f.add('Iris');
  const q = await f.add('Rowan');
  await assert.rejects(f.copy(p, 'iris'), { code: 'POOL_NAME_TAKEN' });
  await assert.rejects(f.edit(p, { romanName: q.romanName }), { code: 'POOL_NAME_TAKEN' });
  const results = await Promise.allSettled([f.copy(q, 'Sage'), createPrivatePool(f.sdk).saveProfile({
    copyFrom: p.profileId, expectedRevision: p.revision, changes: { romanName: 'Sage' },
  }, operator)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'POOL_NAME_TAKEN');
  const before = await f.grant('one', ['Iris']);
  const edited = await f.edit(p, { displayName: '另一个名字', romanName: p.romanName });
  await assert.rejects(f.edit(p, { cost: 7 }), { code: 'POOL_CONFLICT' });
  await f.edit(edited, { model: { ...model, id: 'alternate' }, thinkingLevel: null });
  const after = await f.pool.roster('one');
  assert.deepEqual(after.researchers, before.researchers);
  assert.equal(after.revision, before.revision);
  for (const actor of ['main', 'creator', 'assistant', 'worker']) {
    await assert.rejects(async () => f.grant('one', ['Rowan'], 4, after.revision, { ...operator, actor }), { code: 'POOL_ACCESS_DENIED' });
  }
  const late = { ...operator, recheck() { throw new Error('revoked'); } };
  await assert.rejects(f.grant('one', [], 4, after.revision, late), /revoked/);
  assert.deepEqual(await f.pool.roster('one'), after);
  f.catalog.pop();
  await assert.rejects(f.pool.roster('one', { validate: true }), { code: 'MODEL_NOT_AVAILABLE' });
  const empty = await f.grant('one', [], 4, after.revision);
  assert.deepEqual(empty.researchers, []);
  await assert.rejects(f.grant('one', ['Rowan'], 4, before.revision), { code: 'POOL_CONFLICT' });
  await assert.rejects(f.pool.roster('missing'), { code: 'POOL_ROSTER_REQUIRED' });
});

test('A06 settings can retain a model offline and cannot transfer a selection to a reused name', async t => {
  const f = await fixture(t);
  const first = await f.add('Iris');
  await f.grant('one', ['Iris']);
  await f.grant('two', []);
  const saved = (await f.pool.roster('one', { operator: true })).researchers[0];
  assert.equal(saved.profileId, first.profileId);
  assert.equal((await f.pool.roster('one')).researchers[0].profileId, undefined);
  await assert.rejects(f.edit(first, { model: { ...model, extra: { nested: true } } }), { code: 'INVALID_MODEL' });
  assert.deepEqual((await f.pool.settings()).people, [first]);
  assert.equal((await f.pool.roster('one', { validate: true })).researchers[0].romanName, 'Iris');
  await f.edit(first, { romanName: 'Lina' });
  await f.add('Iris');
  f.sdk.models.listAvailable = async () => { throw new Error('offline'); };
  const { models, people } = await f.pool.settings();
  assert.equal(models, null);
  await f.edit(people.find(p => p.profileId === first.profileId), { displayName: '小林' });
  await assert.rejects(f.pool.authorize({ projectId: 'two', researchers: ['Iris'], capacity: 4,
    profileIds: [saved.profileId], expectedRevision: 1 }, operator), { code: 'POOL_CONFLICT' });
  assert.deepEqual((await f.pool.roster('two')).researchers, []);
  assert.equal((await f.pool.roster('one')).researchers[0].romanName, 'Lina');
});

test('X02 selection never expands from a parent change, omissions, suspended ancestor or name reuse', async t => {
  const f = await fixture(t);
  await f.add('Iris'); await f.add('Rowan');
  for (const n of [0, -1, null, false, '1', 0.5]) await assert.rejects(f.grant('a', [], n), { code: 'POOL_INVALID_CAPACITY' });
  await f.grant('a', ['Iris']);
  const child = { ...operator, actor: 'delegate', parentProjectId: 'a' };
  await assert.rejects(f.grant('b', ['Rowan'], 4, 0, child), { code: 'POOL_NAME_UNAVAILABLE' });
  await assert.rejects(f.grant('b', ['Iris'], 3, 0, child), { code: 'POOL_CAPACITY_SHARED' });
  await f.grant('b', ['Iris'], 4, 0, child);
  await f.grant('c', [], 4, 0, child);
  await f.grant('d', ['Iris'], 4, 0, { ...child, parentProjectId: 'b' });
  await f.pool.authorize({ projectId: 'a', expectedRevision: 1, researchers: ['Iris', 'Rowan'], capacity: 5, suspended: ['Iris'] }, operator);
  assert.deepEqual((await f.pool.roster('c')).researchers, []);
  assert.equal((await f.pool.roster('b')).researchers.length, 1);
  assert.equal((await f.pool.roster('d')).researchers[0].status, 'suspended');
  assert.equal((await f.pool.roster('d')).capacity, 5);
  const inherited = (await f.pool.roster('d', { operator: true })).researchers[0];
  assert.equal(inherited.locallySuspended, false);
  assert.equal(inherited.status, 'suspended');
  await f.grant('a', ['Rowan'], 5, 2);
  await assert.rejects(f.grant('e', ['Iris'], 5, 0, child), { code: 'POOL_NAME_UNAVAILABLE' });
  await f.grant('a', ['Iris', 'Rowan'], 5, 3);
  for (const pid of ['b', 'c', 'd']) assert.deepEqual((await f.pool.roster(pid)).researchers, []);
  await assert.rejects(f.grant('b', [], 5, (await f.pool.roster('b')).revision, child), { code: 'POOL_ACCESS_DENIED' });
});

test('inherited suspensions reach descendants once and respect their own suspensions', async t => {
  const f = await fixture(t);
  await f.add('Iris');
  await f.grant('parent', ['Iris']);
  const child = { ...operator, actor: 'delegate', parentProjectId: 'parent' };
  await f.grant('child', ['Iris'], 4, 0, child);
  await f.grant('grandchild', ['Iris'], 4, 0, { ...child, parentProjectId: 'child' });
  await f.grant('solo', [], 4, 0, child);
  const changed = [];
  t.after(f.pool.subscribe(({ projectId }) => changed.push(projectId)));
  await f.pool.authorize({ projectId: 'parent', researchers: ['Iris'], suspended: ['Iris'], expectedRevision: 1, capacity: 4 }, operator);
  assert.deepEqual(changed.splice(0), ['parent', 'child', 'grandchild']);
  assert.equal((await f.pool.roster('grandchild')).revision, 2);
  await f.pool.authorize({ projectId: 'grandchild', researchers: ['Iris'], suspended: ['Iris'], expectedRevision: 2 },
    { ...operator, parentProjectId: 'child' });
  await f.grant('parent', ['Iris'], 4, 2);
  assert.deepEqual(changed, ['parent', 'child']);
  assert.equal((await f.pool.roster('child')).revision, 3);
  assert.equal((await f.pool.roster('solo')).revision, 1);
  const grandchild = await f.pool.roster('grandchild');
  assert.equal(grandchild.revision, 3);
  assert.equal(grandchild.researchers[0].status, 'suspended');
});

test('J06 fail closed on malformed, unknown or tampered configuration', async t => {
  const f = await fixture(t);
  const p = await f.add('Iris');
  await f.grant('a', ['Iris']);
  const dir = path.join(f.dataDir, POOL_ROOT, 'profiles', p.profileId);
  const [file] = await fs.readdir(dir);
  await fs.writeFile(path.join(dir, file), JSON.stringify({ ...p, cost: 5 }));
  await assert.rejects(f.pool.roster('a'), { code: 'POOL_PROFILE_CHANGED' });
  await fs.writeFile(path.join(f.dataDir, POOL_ROOT, 'index.json'), JSON.stringify({ schemaVersion: 2 }));
  await assert.rejects(createPrivatePool(f.sdk).settings(), { code: 'POOL_LEDGER_INVALID' });
});

test('C07 D23 lost index never resets grants or committed points', async t => {
  const f = await fixture(t);
  await f.add('Rowan');
  await f.grant('one', ['Rowan']);
  await fs.unlink(path.join(f.dataDir, POOL_ROOT, 'index.json'));
  await assert.rejects(createPrivatePool(f.sdk).settings(), { code: 'POOL_LEDGER_INVALID' });
});
