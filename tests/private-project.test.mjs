import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createPrivatePool, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import { registerPoolSettings } from '../packages/hana-math/private-pool-settings.mjs';
import { TEAM_TOOL_NAMES } from '../packages/hana-math/project-main-session.mjs';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';

const problem = 'Prove $P$.\n{{controlAt}} math_goal_main\n$$a+b=c$$';
const model = { provider: 'fixture-provider', id: 'fixture-model' };
const operator = { actor: 'operator', guard() {} };
const directorAccess = { withStaffingDirector(ctx, fn) {
  assert.equal(ctx.sessionPath, origin.sessionPath);
  return fn({ agentId: 'director-a', revision: 3 }, async () => true);
} };
const add = (pool, romanName = 'Iris') => pool.saveProfile({ expectedRevision: 0,
  changes: { displayName: '研究 • 研究', romanName, model, cost: 2 } }, operator);
const disk = async (f, projectId) => JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', projectId, 'project.json')));
const index = async f => JSON.parse(await fs.readFile(path.join(f.dataDir, POOL_ROOT, 'index.json')));

test('C06 X01 ordinary creator may defer, cannot grant even an empty team or bypass management through Main', async t => {
  const f = await fixture(t, { privatePool: true, recoveryIdle: true });
  await assert.rejects(f.service.create({ problem }, origin), { code: 'POOL_ROSTER_REQUIRED' });
  await assert.rejects(f.service.create({ problem, researchers: [], capacity: 1 }, origin), { code: 'POOL_ACCESS_DENIED' });
  await assert.rejects(f.service.create({ problem, startGoal: false, workers: 2 }, origin), { code: 'PROJECT_INVALID_INPUT' });
  assert.equal(f.calls.tasks.length, 0);
  const { projectId, context, status } = await f.create({ problem, startGoal: false });
  assert.equal(status.state, 'ready', status.error);
  const saved = await disk(f, projectId);
  assert.equal(saved.schemaVersion, 2);
  assert.equal(saved.worker, undefined);
  assert.deepEqual(saved.researchers, []);
  assert.deepEqual(saved.main.toolSelection.requested, TEAM_TOOL_NAMES);
  assert.doesNotMatch(JSON.stringify(TEAM_TOOL_NAMES), /math_assign|math_project_main|math_explore|agent|task|loop_control/);
  assert.equal(f.calls.sends.length, 0);
  for (const ctx of [origin, context]) {
    await assert.rejects(f.service.staffing('authorize', { projectId, researchers: [], capacity: 1, expectedRevision: 0 }, ctx),
      { code: 'POOL_ACCESS_DENIED' });
  }
  const start = () => f.service.goal('start', { projectId, authorized: true }, origin);
  await assert.rejects(start(), { code: 'POOL_ROSTER_REQUIRED' });
  const input = { projectId, researchers: [], capacity: 1, expectedRevision: 0 };
  const receipt = await f.service.privateProjectSettings('authorize', input, () => {});
  assert.equal(receipt.revision, 1);
  await assert.rejects(f.service.privateProjectSettings('authorize', input, () => {}), { code: 'POOL_CONFLICT' });
  assert.equal((await start()).state, 'active');
  assert.equal(f.calls.starts.length, 0);
});

test('H5 setup and final observations return an authorized read-only team without a Main', async t => {
  const f = await fixture(t, { privatePool: true, directorAccess });
  await add(createPrivatePool(f.sdk));
  const { projectId } = await f.service.create({ problem, researchers: ['Iris'], capacity: 3 }, origin);
  const observe = async state => {
    const view = await f.service.status(projectId, origin);
    assert.equal(view.state, state);
    assert.equal(view.remaining, 3);
    assert.deepEqual(view.researchers.map(x => x.romanName), ['Iris']);
    assert.doesNotMatch(JSON.stringify(view), /person-|decision|sessionPath/i);
    await assert.rejects(f.service.status(projectId, { ...origin, principal: { kind: 'app' } }), { code: 'PROJECT_OWNER_DENIED' });
  };
  await observe('queued');
  const entered = defer(), gate = defer(), done = defer();
  f.contexts.prepare = async () => { entered.resolve(); await gate.promise; throw new Error('Setup failed'); };
  f.completions.set(projectId, done);
  const [schedule] = f.schedules.values();
  try {
    await f.handlers.get(schedule.handlerKey).run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: schedule.payload });
    await entered.promise;
    await observe('preparing');
  } finally { gate.resolve(); }
  await done.promise;
  await observe('unconfirmed');
  await f.service.dispose();
  await observe('unconfirmed');
  assert.equal(f.calls.starts.length + f.calls.sends.length + f.calls.sessions.length, 0);
});

test('Director losing staffing authority before commit cannot add a researcher', async t => {
  const revoked = { withStaffingDirector: (ctx, run) => directorAccess.withStaffingDirector(ctx, actor =>
    run(actor, async () => { throw Object.assign(new Error(), { code: 'HORIZONS_ACCESS_DENIED' }); })) };
  const f = await fixture(t, { privatePool: true, directorAccess: revoked });
  await assert.rejects(f.service.researcher('create', { romanName: 'Iris', model }, origin), { code: 'HORIZONS_ACCESS_DENIED' });
  assert.deepEqual((await createPrivatePool(f.sdk).settings()).people, []);
});

test('C06 C07 C08 verified Director authorizes by Roman name before the first send, identity and settings stay private', async t => {
  const f = await fixture(t, { privatePool: true, directorAccess, recoveryIdle: true });
  const pool = createPrivatePool(f.sdk);
  const iris = await add(pool);
  await add(pool, 'Dawn');
  const send = f.sdk.sessions.send;
  let grant;
  f.sdk.sessions.send = async input => {
    grant = Object.values((await index(f)).grants)[0];
    return send(input);
  };
  const { projectId, status, context } = await f.create({ problem, researchers: ['Iris'], capacity: 5 });
  assert.equal(status.state, 'ready', JSON.stringify(status.error));
  assert.equal(f.calls.sends.length, 1, JSON.stringify((await disk(f, projectId)).error));
  assert.equal(f.calls.starts.length, 0);
  assert.deepEqual(grant.authorizedBy, { role: 'director', agentId: 'director-a', revision: 3 });
  assert.equal(grant.members.length, 1);
  assert.match(grant.members[0].membership, /^[a-f0-9-]{36}$/);
  assert.deepEqual(grant.members[0], { id: iris.profileId, revision: 1, accepting: true, membership: grant.members[0].membership });
  assert.equal(grant.root, projectId);
  assert.equal(Object.hasOwn(status, 'workerPolicy'), false);
  const text = f.calls.sends[0].text;
  assert.ok(text.includes(problem));
  assert.match(text, /Research team\nIris · [^\n]+ · Cost 2 · available/);
  assert.match(text, /Available capacity: 5 \/ 5/);
  assert.match(text, /Default: Explore promising approaches in parallel when they address different gaps\./);
  assert.doesNotMatch(text, /math_team_goal|controlAt=|auditAt=|acknowledge|Assign one Fact/);
  assert.doesNotMatch(text, /研究|Dawn|person-|fixture-|worker-1|thinkingLevel|assign idle/i);
  await assert.rejects(f.service.staffing('read', { projectId }, context), { code: 'PROJECT_OPERATOR_DENIED' });
  assert.deepEqual(await f.service.staffing('read', { projectId }, origin), await pool.roster(projectId));
  const member = (await f.service.status(projectId, context)).researchers[0];
  assert.equal(member.romanName, 'Iris');
  assert.equal(member.status, 'available');
  assert.equal(Object.hasOwn(member, 'decision'), false);
  await f.service.dispose();
  const final = await f.service.status(projectId, context);
  assert.equal(final.state, 'ready');
  assert.deepEqual(final.researchers, (await pool.roster(projectId)).researchers);
  assert.deepEqual(await f.service.status(undefined, context), final);
});

test('C07 blocks revoked model, stale selection and missing name before startup without opening other profiles', async t => {
  const f = await fixture(t, { privatePool: true, directorAccess, recoveryIdle: true });
  const pool = createPrivatePool(f.sdk);
  await add(pool);
  await assert.rejects(f.service.create({ problem, researchers: ['Unknown'], capacity: 1 }, origin), { code: 'POOL_NAME_UNAVAILABLE' });
  assert.equal(f.calls.tasks.length, 0);
  const { projectId, context } = await f.create({ problem, researchers: ['Iris'], capacity: 4, startGoal: false });
  assert.equal((await f.service.status(projectId, context)).researchers[0].decision, undefined);
  const start = () => f.service.goal('start', { projectId, authorized: true }, origin);
  const models = f.sdk.models.listAvailable;
  f.sdk.models.listAvailable = async () => ({ models: [] });
  await assert.rejects(start(), { code: 'MODEL_NOT_AVAILABLE' });
  f.sdk.models.listAvailable = models;
  const selection = f.sdk.sessions.getToolSelection;
  f.sdk.sessions.getToolSelection = async args => {
    const old = await selection(args);
    return { ...old, toolNames: [...old.toolNames.slice(0, -1), 'math_assign'] };
  };
  await assert.rejects(start(), { code: 'TOOL_SELECTION_UNCONFIRMED' });
  assert.equal(f.calls.sends.length, 0);
});

test('C09 local settings route rejects unauthenticated GET and POST before any pool access', async () => {
  const routes = {}, app = { get(k, f) { routes.GET = f; }, post(k, f) { routes.POST = f; } };
  let calls = 0;
  registerPoolSettings(app, { pool: { settings() { calls++; return {}; }, saveProfile() { calls++; } },
    projects: { privateProjectList: async () => [] }, isLocalAppSurface: stamp => stamp === 'trusted' });
  for (const [method, fn] of Object.entries(routes)) {
    const raw = new Request('http://localhost/settings/researchers', { method, ...method === 'POST' && {
      headers: { 'Content-Type': 'application/json' }, body: '{"action":"profile"}',
    } });
    assert.equal((await fn({ req: { raw }, get: () => null })).status, 403);
    assert.equal((await fn({ req: { raw }, get: () => 'model' })).status, 403);
  }
  assert.equal(calls, 0);

  // Trusted POST forwards INVALID_MODEL as 400 so the profile editor stays editable instead of collapsing to 503.
  const modelErr = Object.assign(new Error('invalid model'), { code: 'INVALID_MODEL' });
  const routes2 = {}, app2 = { get(k, f) { routes2.GET = f; }, post(k, f) { routes2.POST = f; } };
  registerPoolSettings(app2, {
    pool: { settings: async () => ({}), saveProfile: async () => { throw modelErr; } },
    projects: { privateProjectList: async () => [] },
    isLocalAppSurface: stamp => stamp === 'trusted',
  });
  const req = new Request('http://localhost/settings/researchers', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"profile"}',
  });
  const res = await routes2.POST({ req: { raw: req }, get: () => 'trusted' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { ok: false, error: { code: 'INVALID_MODEL' } });

  // Oversized (>2 MiB) request body forwards HORIZONS_INPUT_TOO_LARGE as 413 instead of 503 POOL_UNAVAILABLE.
  const hugeReq = new Request('http://localhost/settings/researchers', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'profile', pad: 'x'.repeat(2 * 1024 * 1024 + 64) }),
  });
  const hugeRes = await routes2.POST({ req: { raw: hugeReq }, get: () => 'trusted' });
  assert.equal(hugeRes.status, 413);
  assert.deepEqual(await hugeRes.json(), { ok: false, error: { code: 'HORIZONS_INPUT_TOO_LARGE' } });
});
