import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createPrivatePool, POOL_ROOT, researcherPrompts } from '../packages/hana-math/private-pool.mjs';
import { prepareResearcher, researcherStatus } from '../packages/hana-math/researcher-host.mjs';
import { installResearcherFixture } from './helpers/researcher-sdk.mjs';
import { objectiveRole, objectiveLeaderDuty } from '../packages/hana-math/objective-tools.mjs';
import template from '../packages/hana-math/researcher-template.generated.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const deferred = () => { let resolve, reject; const promise = new Promise((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; };
const model = { provider: 'test-provider', id: 'worker-model-a' };
const altModel = { provider: 'test-provider', id: 'worker-model-b' };
const operator = { actor: 'operator', guard() {} };

async function createHostFixture(t, existingDataDir = null) {
  const dataDir = existingDataDir ?? await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-researcher-host-')));
  if (!existingDataDir) t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const agents = [];
  const catalog = [
    { ...model, thinkingLevels: ['low', 'high'] },
    { ...altModel, thinkingLevels: ['high'] },
  ];
  const sdk = {
    dataDir,
    agents: {
      async list() { return { agents: structuredClone(agents) }; },
      async config() { return { error: 'not found' }; },
    },
    models: {
      async listAvailable() { return { models: structuredClone(catalog) }; },
    },
    resources: {},
  };
  const host = installResearcherFixture(sdk, agents);
  const pool = createPrivatePool(sdk);
  const readMarker = async agentId => JSON.parse(await fs.readFile(path.join(dataDir, POOL_ROOT, 'instances', `${agentId}.json`), 'utf8'));
  const markerPath = agentId => path.join(dataDir, POOL_ROOT, 'instances', `${agentId}.json`);
  return { dataDir, agents, sdk, host, pool, readMarker, markerPath };
}

function promptDigests(profile) {
  return Object.fromEntries(Object.entries(researcherPrompts(profile)).map(([k, v]) => [k, sha(v)]));
}

test('Objective personas retain personal preferences without leaking leadership or changing refinement', async t => {
  const { sdk, pool, host } = await createHostFixture(t);
  const role = objectiveRole('worker');
  const saved = await pool.saveProfile({ expectedRevision: 0, changes: {
    romanName: 'Iris', displayName: 'Iris', model,
  } }, operator);
  const options = { projectId: 'project-iris', assertAdmission() {} };
  const read = (selection, file) => host.resources.get(`${selection.agentId}/${file}`).content;
  const initial = await prepareResearcher(sdk, { ...options, profile: saved });
  assert.equal(read(initial, 'identity.md'), role.identity);
  assert.equal(read(initial, 'AGENTS.md'), `${template.heading}\n\n${role.common}\n\n${role.duty}\n`);
  const preference = 'Test $x_{{title}}$ at the boundary.\nCheck the sign.';
  const profile = await pool.saveProfile({ profileId: saved.profileId, expectedRevision: saved.revision,
    changes: { identity: 'I study geometric inequalities.', instructions: `${saved.instructions}\n\n${preference}` },
  }, operator);
  const [ordinary, refinement] = await Promise.all([false, true].map(refinement =>
    prepareResearcher(sdk, { ...options, profile, refinement })));
  assert.notEqual(ordinary.agentId, refinement.agentId);
  assert.equal(read(ordinary, 'identity.md'), profile.identity);
  const contract = read(ordinary, 'AGENTS.md');
  assert.equal(contract, `${template.heading}\n\n${role.common}\n\n${role.duty}\n\n${preference}\n`);
  assert.ok(!contract.includes(objectiveLeaderDuty));
  assert.equal(read(refinement, 'AGENTS.md'), [template.heading, template.writing, template.standards, profile.instructions].join('\n\n') + '\n');
});

test('cross-project reuse shares one schemaVersion 2 instance and forks on config changes', async t => {
  const f = await createHostFixture(t);
  const iris = await f.pool.saveProfile({
    expectedRevision: 0,
    changes: { romanName: 'Iris', displayName: 'Iris Display', model, instructions: 'Check boundary cases.' },
  }, operator);

  const selA = await prepareResearcher(f.sdk, { projectId: 'project-aaaa1111', profile: iris, assertAdmission() {} });
  const selB = await prepareResearcher(f.sdk, { projectId: 'project-bbbb2222', profile: iris, assertAdmission() {} });
  const selUndefinedThinking = await prepareResearcher(f.sdk, {
    projectId: 'project-cccc3333',
    profile: { ...iris, thinkingLevel: undefined },
    assertAdmission() {},
  });

  assert.deepEqual(selB, selA);
  assert.deepEqual(selUndefinedThinking, selA);
  assert.equal(f.host.created.length, 1);

  const marker = await f.readMarker(selA.agentId);
  assert.deepEqual(Object.keys(marker).sort(), ['agentId', 'displayNameRevision', 'hash', 'profileId', 'schemaVersion', 'state']);
  assert.equal(Object.hasOwn(marker, 'projectId'), false);
  assert.equal(marker.schemaVersion, 2);
  assert.equal(marker.profileId, iris.profileId);
  assert.equal(marker.agentId, selA.agentId);
  assert.equal(marker.state, 'ready');
  assert.equal(marker.displayNameRevision, 1);

  const variants = [
    await f.pool.saveProfile({ profileId: iris.profileId, expectedRevision: 1, changes: { model: altModel } }, operator),
    await f.pool.saveProfile({ profileId: iris.profileId, expectedRevision: 2, changes: { thinkingLevel: 'high' } }, operator),
    await f.pool.saveProfile({ profileId: iris.profileId, expectedRevision: 3, changes: { romanName: 'Irene' } }, operator),
    await f.pool.saveProfile({ profileId: iris.profileId, expectedRevision: 4, changes: { identity: 'Updated identity.' } }, operator),
    await f.pool.saveProfile({ profileId: iris.profileId, expectedRevision: 5, changes: { instructions: 'Updated instructions.' } }, operator),
  ];
  const ids = new Set([selA.agentId]);
  for (const variant of variants) {
    const sel = await prepareResearcher(f.sdk, { projectId: 'project-aaaa1111', profile: variant, assertAdmission() {} });
    assert.equal(ids.has(sel.agentId), false, `revision ${variant.revision} must create a distinct instance`);
    ids.add(sel.agentId);
  }
  assert.equal(ids.size, 6);
  assert.equal(f.host.created.length, 6);

  const createdBeforeInvalid = f.host.created.length;
  await assert.rejects(prepareResearcher(f.sdk, { projectId: 'INVALID_PROJECT', profile: iris, assertAdmission() {} }), { code: 'INVALID_ID' });
  for (const revision of [0, -1, 1.5, undefined, '1']) {
    await assert.rejects(prepareResearcher(f.sdk, { projectId: 'project-aaaa1111', profile: { ...iris, revision }, assertAdmission() {} }),
      { code: 'POOL_UNKNOWN_PROFILE' });
  }
  for (const displayName of ['', '   ', null, 42]) {
    await assert.rejects(prepareResearcher(f.sdk, { projectId: 'project-aaaa1111', profile: { ...iris, displayName }, assertAdmission() {} }),
      { code: 'POOL_INVALID_INPUT' });
  }
  assert.equal(f.host.created.length, createdBeforeInvalid);
});

test('cross-project concurrent prepareResearcher serializes creation, aborts revoked waiters cleanly, and isolates dataDirs', async t => {
  const f = await createHostFixture(t);
  const iris = await f.pool.saveProfile({
    expectedRevision: 0,
    changes: { romanName: 'Iris', displayName: 'Iris Alpha', model, instructions: 'Verify every lemma.' },
  }, operator);

  const createEntered = deferred();
  const createGate = deferred();
  const originalCreate = f.sdk.agents.createFromRole;
  let createCalls = 0;
  f.sdk.agents.createFromRole = async input => {
    createCalls += 1;
    if (createCalls === 1) {
      createEntered.resolve();
      await createGate.promise;
    }
    return originalCreate(input);
  };

  let listCount = 0;
  const allListed = deferred();
  const originalListModels = f.sdk.models.listAvailable;
  f.sdk.models.listAvailable = async () => {
    const result = await originalListModels();
    listCount += 1;
    if (listCount === 3) allListed.resolve();
    return result;
  };

  const p1 = prepareResearcher(f.sdk, { projectId: 'project-1111', profile: iris, assertAdmission() {} });
  await createEntered.promise;
  const p2 = prepareResearcher(f.sdk, { projectId: 'project-2222', profile: iris, assertAdmission() {} });

  let revoked = false;
  const revokedError = new Error('admission revoked while queued');
  const p3HostCalls = [];
  const p3Sdk = {
    ...f.sdk,
    agents: Object.fromEntries(Object.entries(f.sdk.agents).map(([k, fn]) => [k, async (...args) => { p3HostCalls.push(`agents.${k}`); return fn(...args); }])),
    resources: Object.fromEntries(Object.entries(f.sdk.resources).map(([k, fn]) => [k, async (...args) => { p3HostCalls.push(`resources.${k}`); return fn(...args); }])),
  };
  const p3 = prepareResearcher(p3Sdk, {
    projectId: 'project-3333',
    profile: iris,
    assertAdmission() { if (revoked) throw revokedError; },
  });

  const other = await createHostFixture(t);
  const otherSel = await prepareResearcher(other.sdk, { projectId: 'project-9999', profile: iris, assertAdmission() {} });
  assert.equal(other.host.created.length, 1);

  await allListed.promise;
  await new Promise(resolve => setImmediate(resolve));
  revoked = true;

  createGate.resolve();
  const [sel1, sel2] = await Promise.all([p1, p2]);
  await assert.rejects(p3, revokedError);

  assert.deepEqual(sel2, sel1);
  assert.equal(sel1.agentId, otherSel.agentId);
  assert.equal(createCalls, 1);
  assert.equal(f.host.created.length, 1);
  assert.deepEqual(p3HostCalls, [], 'revoked queued caller must not touch Host');

  const transient = new Error('transient host list failure');
  const listOrig = f.sdk.agents.list;
  let failOnce = true;
  f.sdk.agents.list = async (...args) => {
    if (failOnce) { failOnce = false; throw transient; }
    return listOrig(...args);
  };
  await assert.rejects(prepareResearcher(f.sdk, { projectId: 'project-4444', profile: iris, assertAdmission() {} }), transient);
  const selAfterError = await prepareResearcher(f.sdk, { projectId: 'project-4444', profile: iris, assertAdmission() {} });
  assert.deepEqual(selAfterError, sel1);
});

test('monotonic displayName sync enforces profile.revision across ready updates, drift repair, interrupted creating, and restarts', async t => {
  const f = await createHostFixture(t);
  const rev1 = await f.pool.saveProfile({
    expectedRevision: 0,
    changes: { romanName: 'Iris', displayName: 'Iris One', model, instructions: 'Check signs.' },
  }, operator);
  const rev2 = await f.pool.saveProfile({ profileId: rev1.profileId, expectedRevision: 1, changes: { displayName: 'Iris Two' } }, operator);
  const rev3 = await f.pool.saveProfile({ profileId: rev1.profileId, expectedRevision: 2, changes: { displayName: 'Iris One' } }, operator);
  const rev4 = await f.pool.saveProfile({ profileId: rev1.profileId, expectedRevision: 3, changes: { cost: 2 } }, operator);

  const sel = await prepareResearcher(f.sdk, { projectId: 'project-1111', profile: rev1, assertAdmission() {} });
  assert.equal(f.host.configs.get(sel.agentId).agent.name, 'Iris One');
  assert.equal((await f.readMarker(sel.agentId)).displayNameRevision, 1);

  const updateCalls = [];
  const origUpdateConfig = f.sdk.agents.updateConfig;
  f.sdk.agents.updateConfig = async input => {
    updateCalls.push(structuredClone(input));
    return origUpdateConfig(input);
  };

  await prepareResearcher(f.sdk, { projectId: 'project-2222', profile: rev2, assertAdmission() {} });
  assert.equal(f.host.configs.get(sel.agentId).agent.name, 'Iris Two');
  assert.equal((await f.readMarker(sel.agentId)).displayNameRevision, 2);
  assert.deepEqual(updateCalls.at(-1), {
    agentId: sel.agentId,
    partial: { agent: { name: 'Iris Two', latinName: 'Iris', latinNameSource: 'user' } },
  });

  const callsBeforeDelayed = updateCalls.length;
  await prepareResearcher(f.sdk, { projectId: 'project-1111', profile: rev1, assertAdmission() {} });
  assert.equal(updateCalls.length, callsBeforeDelayed);
  assert.equal(f.host.configs.get(sel.agentId).agent.name, 'Iris Two');
  assert.equal((await f.readMarker(sel.agentId)).displayNameRevision, 2);

  delete f.host.configs.get(sel.agentId).agent.latinNameSource;
  await prepareResearcher(f.sdk, { projectId: 'project-1111', profile: rev1, assertAdmission() {} });
  assert.deepEqual(updateCalls.at(-1), {
    agentId: sel.agentId,
    partial: { agent: { latinName: 'Iris', latinNameSource: 'user' } },
  });
  assert.equal(f.host.configs.get(sel.agentId).agent.name, 'Iris Two');
  assert.equal(f.host.configs.get(sel.agentId).agent.latinNameSource, 'user');
  assert.equal((await f.readMarker(sel.agentId)).displayNameRevision, 2);

  await prepareResearcher(f.sdk, { projectId: 'project-2222', profile: rev3, assertAdmission() {} });
  assert.equal(f.host.configs.get(sel.agentId).agent.name, 'Iris One');
  assert.equal((await f.readMarker(sel.agentId)).displayNameRevision, 3);

  const callsBeforeDelayedRev2 = updateCalls.length;
  await prepareResearcher(f.sdk, { projectId: 'project-1111', profile: rev2, assertAdmission() {} });
  assert.equal(updateCalls.length, callsBeforeDelayedRev2);
  assert.equal(f.host.configs.get(sel.agentId).agent.name, 'Iris One');
  assert.equal((await f.readMarker(sel.agentId)).displayNameRevision, 3);

  await prepareResearcher(f.sdk, { projectId: 'project-2222', profile: rev4, assertAdmission() {} });
  assert.equal(updateCalls.length, callsBeforeDelayedRev2);
  assert.equal((await f.readMarker(sel.agentId)).displayNameRevision, 4);

  const restartedSdk = { ...f.sdk };
  await prepareResearcher(restartedSdk, { projectId: 'project-3333', profile: rev2, assertAdmission() {} });
  assert.equal(f.host.configs.get(sel.agentId).agent.name, 'Iris One');
  assert.equal((await f.readMarker(sel.agentId)).displayNameRevision, 4);

  const rowan1 = await f.pool.saveProfile({
    expectedRevision: 0,
    changes: { romanName: 'Rowan', displayName: 'Rowan One', model, instructions: 'Check convergence.' },
  }, operator);
  const rowan2 = await f.pool.saveProfile({ profileId: rowan1.profileId, expectedRevision: 1, changes: { displayName: 'Rowan Two' } }, operator);

  const origCreate = f.sdk.agents.createFromRole;
  const lostReply = new Error('create reply lost after host creation');
  f.sdk.agents.createFromRole = async input => {
    await origCreate(input);
    throw lostReply;
  };
  await assert.rejects(prepareResearcher(f.sdk, { projectId: 'project-1111', profile: rowan2, assertAdmission() {} }), lostReply);
  f.sdk.agents.createFromRole = origCreate;

  const rowanId = f.host.created.at(-1).id;
  assert.equal((await f.readMarker(rowanId)).state, 'creating');
  assert.equal((await f.readMarker(rowanId)).displayNameRevision, 2);

  const rowanSel = await prepareResearcher(f.sdk, { projectId: 'project-2222', profile: rowan1, assertAdmission() {} });
  assert.equal(rowanSel.agentId, rowanId);
  assert.equal(f.host.configs.get(rowanId).agent.name, 'Rowan Two');
  assert.equal(f.host.configs.get(rowanId).agent.latinName, 'Rowan');
  assert.equal(f.host.configs.get(rowanId).agent.latinNameSource, 'user');
  assert.equal(f.host.profiles.get(rowanId).memoryPolicy.enabled, false);
  assert.equal((await f.readMarker(rowanId)).state, 'ready');
  assert.equal((await f.readMarker(rowanId)).displayNameRevision, 2);
});

test('inspectResearcher enforces experiencePolicy isolation while tolerating omitted key', async t => {
  const f = await createHostFixture(t);
  const iris = await f.pool.saveProfile({
    expectedRevision: 0,
    changes: { romanName: 'Iris', displayName: 'Iris', model, instructions: 'Prove carefully.' },
  }, operator);
  const sel = await prepareResearcher(f.sdk, { projectId: 'project-1111', profile: iris, assertAdmission() {} });
  const hostProfile = f.host.profiles.get(sel.agentId);

  assert.equal((await researcherStatus(f.sdk, sel)).agentId, sel.agentId);

  delete hostProfile.experiencePolicy;
  assert.equal((await researcherStatus(f.sdk, sel)).agentId, sel.agentId);
  assert.deepEqual(await prepareResearcher(f.sdk, { projectId: 'project-1111', profile: iris, assertAdmission() {} }), sel);

  hostProfile.experiencePolicy = undefined;
  assert.equal((await researcherStatus(f.sdk, sel)).agentId, sel.agentId);

  for (const invalidPolicy of [{ enabled: true }, null, {}]) {
    hostProfile.experiencePolicy = invalidPolicy;
    await assert.rejects(researcherStatus(f.sdk, sel), { code: 'POOL_INSTANCE_UNCONFIRMED' });
    await assert.rejects(prepareResearcher(f.sdk, { projectId: 'project-1111', profile: iris, assertAdmission() {} }),
      { code: 'POOL_INSTANCE_UNCONFIRMED' });
  }
});

test('schemaVersion 1 compatibility and fail-closed tampered marker validation', async t => {
  const f = await createHostFixture(t);
  const iris = await f.pool.saveProfile({
    expectedRevision: 0,
    changes: { romanName: 'Iris', displayName: 'Iris V1', model, instructions: 'Preserve v1 compatibility.' },
  }, operator);
  const projectId = 'project-v1-compat';
  const body = researcherPrompts(iris);
  const prompts = promptDigests(iris);

  const v1Hash = sha(JSON.stringify([projectId, iris.profileId, iris.romanName, model.provider, model.id, null, prompts]));
  const v1AgentId = 'hmr-' + v1Hash.slice(0, 40);
  await f.sdk.agents.createFromRole({ id: v1AgentId, roleId: 'worker', name: iris.displayName, importMemory: false });
  await f.sdk.agents.update({ agentId: v1AgentId, memoryPolicy: { enabled: false } });
  await f.sdk.agents.updateConfig({
    agentId: v1AgentId,
    partial: { agent: { name: iris.displayName, latinName: iris.romanName, latinNameSource: 'user' }, tool_call_mode: 'full', models: { chat: model } },
  });
  f.host.put(v1AgentId, 'identity.md', body.identity);
  f.host.put(v1AgentId, 'AGENTS.md', body.agentsMd);

  const v1MarkerRaw = JSON.stringify({ schemaVersion: 1, projectId, profileId: iris.profileId, agentId: v1AgentId, hash: v1Hash, state: 'ready' });
  await fs.mkdir(path.dirname(f.markerPath(v1AgentId)), { recursive: true });
  await fs.writeFile(f.markerPath(v1AgentId), v1MarkerRaw);
  const v1AgentBefore = structuredClone(f.agents.find(a => a.id === v1AgentId));
  const v1ConfigBefore = structuredClone(f.host.configs.get(v1AgentId));

  const v1Selection = { role: 'worker', source: 'private-pool', instanceState: 'active', agentId: v1AgentId, model, romanName: iris.romanName, prompts };
  const v1Status = await researcherStatus(f.sdk, v1Selection);
  assert.deepEqual(v1Status, { role: 'worker', agentId: v1AgentId, appEnabled: true, resolvedMode: 'full', disabledTools: [] });

  const v2Selection = await prepareResearcher(f.sdk, { projectId, profile: iris, assertAdmission() {} });
  assert.notEqual(v2Selection.agentId, v1AgentId);
  assert.equal(await fs.readFile(f.markerPath(v1AgentId), 'utf8'), v1MarkerRaw);
  assert.deepEqual(f.agents.find(a => a.id === v1AgentId), v1AgentBefore);
  assert.deepEqual(f.host.configs.get(v1AgentId), v1ConfigBefore);

  const validV2Marker = await f.readMarker(v2Selection.agentId);
  const v2Path = f.markerPath(v2Selection.agentId);

  const invalidMarkers = [
    JSON.stringify({ schemaVersion: 1, projectId, profileId: iris.profileId, agentId: v2Selection.agentId, hash: validV2Marker.hash, state: 'ready' }),
    JSON.stringify({ ...validV2Marker, projectId }),
    JSON.stringify({ ...validV2Marker, extra: true }),
    JSON.stringify({ ...validV2Marker, displayNameRevision: 0 }),
    JSON.stringify({ ...validV2Marker, displayNameRevision: -2 }),
    JSON.stringify({ ...validV2Marker, displayNameRevision: 1.5 }),
    JSON.stringify({ ...validV2Marker, displayNameRevision: '1' }),
    JSON.stringify({ ...validV2Marker, hash: '0'.repeat(64) }),
    'null',
    '[]',
    '"broken"',
    '{"schemaVersion":2',
  ];
  for (const payload of invalidMarkers) {
    await fs.writeFile(v2Path, payload);
    await assert.rejects(prepareResearcher(f.sdk, { projectId, profile: iris, assertAdmission() {} }),
      { code: 'POOL_INSTANCE_UNCONFIRMED' }, `payload should fail closed: ${payload}`);
  }

  for (const badStateMarker of [{ ...validV2Marker, state: 'retired' }, (({ state: _, ...rest }) => rest)(validV2Marker)]) {
    await fs.writeFile(v2Path, JSON.stringify(badStateMarker));
    await assert.rejects(prepareResearcher(f.sdk, { projectId, profile: iris, assertAdmission() {} }),
      { code: 'POOL_CREATION_UNCONFIRMED' });
  }
});

test('revocation before initializing or updateConfig never advances marker state or displayNameRevision', async t => {
  const f = await createHostFixture(t);
  const rev1 = await f.pool.saveProfile({
    expectedRevision: 0,
    changes: { romanName: 'Iris', displayName: 'Iris Rev 1', model, instructions: 'Guard initializing writes.' },
  }, operator);
  const rev2 = await f.pool.saveProfile({
    profileId: rev1.profileId,
    expectedRevision: 1,
    changes: { displayName: 'Iris Rev 2' },
  }, operator);

  let createdAgentId;
  const origUpdate = f.sdk.agents.update;
  const origProfile = f.sdk.agents.profile;
  const origUpdateConfig = f.sdk.agents.updateConfig;
  let updateConfigCalls = 0;
  f.sdk.agents.updateConfig = async input => { updateConfigCalls += 1; return origUpdateConfig(input); };

  f.sdk.agents.update = async input => {
    createdAgentId = input.agentId;
    throw Object.assign(new Error('interrupted after create'), { code: 'TEST_INTERRUPTED' });
  };
  await assert.rejects(
    prepareResearcher(f.sdk, { projectId: 'project-1111', profile: rev1, assertAdmission() {} }),
    { code: 'TEST_INTERRUPTED' },
  );
  assert.ok(createdAgentId);
  await fs.writeFile(
    f.markerPath(createdAgentId),
    JSON.stringify({ ...(await f.readMarker(createdAgentId)), state: 'creating', displayNameRevision: 1 }),
  );
  f.sdk.agents.update = origUpdate;

  let admitted = true;
  const assertAdmitted = () => {
    if (!admitted) throw Object.assign(new Error('admission revoked'), { code: 'POOL_ADMISSION_REVOKED' });
  };
  f.sdk.agents.profile = async input => {
    const res = await origProfile(input);
    admitted = false;
    return res;
  };
  await assert.rejects(
    prepareResearcher(f.sdk, { projectId: 'project-2222', profile: rev2, assertAdmission: assertAdmitted }),
    { code: 'POOL_ADMISSION_REVOKED' },
  );
  f.sdk.agents.profile = origProfile;
  assert.equal((await f.readMarker(createdAgentId)).state, 'creating');
  assert.equal((await f.readMarker(createdAgentId)).displayNameRevision, 1);
  assert.equal(updateConfigCalls, 0);

  admitted = true;
  f.sdk.agents.update = async input => {
    const res = await origUpdate(input);
    admitted = false;
    return res;
  };
  await assert.rejects(
    prepareResearcher(f.sdk, { projectId: 'project-2222', profile: rev2, assertAdmission: assertAdmitted }),
    { code: 'POOL_ADMISSION_REVOKED' },
  );
  f.sdk.agents.update = origUpdate;
  assert.equal((await f.readMarker(createdAgentId)).state, 'initializing');
  assert.equal((await f.readMarker(createdAgentId)).displayNameRevision, 1);
  assert.equal(f.host.configs.get(createdAgentId).agent.name, 'Iris Rev 1');
  assert.equal(updateConfigCalls, 0);

  const sel = await prepareResearcher(f.sdk, { projectId: 'project-2222', profile: rev2, assertAdmission() {} });
  assert.equal(sel.agentId, createdAgentId);
  assert.equal((await f.readMarker(createdAgentId)).state, 'ready');
  assert.equal((await f.readMarker(createdAgentId)).displayNameRevision, 2);
  assert.equal(f.host.configs.get(createdAgentId).agent.name, 'Iris Rev 2');
});
