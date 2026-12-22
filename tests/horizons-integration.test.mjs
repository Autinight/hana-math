import { objectiveProjects } from './helpers/horizons-projects.mjs';
// Software fixtures only. No real agent, host credential, model, or research workspace.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonReviews } from '../packages/hana-math/horizons/reviews.mjs';
import { createHorizonAccess } from '../packages/hana-math/horizons/access.mjs';
import { checkedSources, registerHorizonTools } from '../packages/hana-math/horizons/tools.mjs';
import { createHorizonHandoffs } from '../packages/hana-math/horizons/handoffs.mjs';
import { createHorizonAlerts } from '../packages/hana-math/horizons/alerts.mjs';
import { createHorizonSources } from '../packages/hana-math/horizons/sources.mjs';
import { registerPanel } from '../packages/hana-math/panel-service.mjs';
import { attachToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';
import { padStrictNullableFields, validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';

const projectId = 'project-fixture', reviewId = 'dr-000000000001', artifactId = 'pa-000000000001';
const contentHash = 'd'.repeat(64);
const assistant = id => ({ id, name: id, state: 'active', visibility: 'public', ownerPluginId: null, deletedAt: null });
const operator = Object.freeze({ role: 'operator', agentId: 'session-' + 'a'.repeat(24) });
const other = Object.freeze({ role: 'operator', agentId: 'session-' + 'b'.repeat(24) });
const agents = [assistant('math-a'), assistant('math-b'), assistant(operator.agentId)];
async function authorizeOperator(context) {
  if (context.sessionPath === '/fixture/math-a') return operator;
  if (context.sessionPath === '/fixture/math-b') return other;
  throw Object.assign(new Error('private session'), { code: 'PROJECT_OWNER_DENIED' });
}
const local = { appId: 'hana-math', agentId: null, document: null, principal: {
  kind: 'app', appId: 'hana-math', connectionKind: 'local', credentialKind: 'app_surface_session', credentialId: 'test-only' } };

async function setup(t, extra = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'horizons-integration-'));
  await objectiveProjects(dataDir, projectId, 'project-ab', 'project-other', 'project-destination');
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const tools = new Map(), endpoints = new Map(), storage = new Map();
  let acting = 'math-a';
  const sdk = { dataDir, agents: { list: async () => ({ agents }) },
    storage: { agent: (id = acting) => ({ get: key => storage.get(`${id}/${key}`), set: (key, v) => storage.set(`${id}/${key}`, v) }) },
    tools: { register: async def => { assert.ok(!tools.has(def.name)); tools.set(def.name, def); } },
    routes: { register: async register => register({ get: (p, f) => endpoints.set(`GET ${p}`, f), post: (p, f) => endpoints.set(`POST ${p}`, f) }) } };
  const access = createHorizonAccess(sdk), archive = createHorizonArchive(sdk);
  const reviews = createHorizonReviews({ dataDir, proofRefinement: extra.proofRefinement });
  const pool = createPrivatePool(sdk);
  const services = { ...extra, pool, projects: { authorizeOperator, ...extra.projects }, access, archive, reviews,
    sources: createHorizonSources({ dataDir }), alerts: createHorizonAlerts({ dataDir, archive }) };
  services.handoffs = createHorizonHandoffs({ ...services, dataDir, checkSources: (...args) => checkedSources(services, ...args) });
  await registerPanel(sdk, null, null, null, null, null, services);
  await registerHorizonTools(sdk, services);
  const route = (relative, { stamp = local, body } = {}) => {
    const req = new Request(`https://example.invalid${relative}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
    return endpoints.get(`${req.method} ${new URL(req.url).pathname}`)({ req: { raw: req }, get: k => k === 'appRequestContext' ? stamp : null });
  };
  const bind = async (expectedRevision, agentId) => {
    const res = await route('/settings/horizons', { body: { agentId, expectedRevision } });
    assert.equal(res.status, 200); assert.doesNotMatch(JSON.stringify(await res.json()), /credential|callToken|sessionPath/);
  };
  const call = async (suffix, input, expectCode) => {
    const tool = tools.get(`math_horizons${suffix}`);
    const padded = padStrictNullableFields(input, tool.parameters);
    const result = validateStrictJsonSchemaValue(padded, tool.parameters);
    assert.equal(result.ok, true, result.errors.join('; '));
    const out = await tool.execute({ ...padded, context: { sessionPath: `/fixture/${acting}`, callToken: 'synthetic-only' } });
    assert.deepEqual(JSON.parse(out.content[0].text), out.details);
    assert.doesNotMatch(JSON.stringify(out), /credentialHash|synthetic-only|\/fixture\//);
    assert.equal(out.details?.error?.code, expectCode, JSON.stringify(out.details));
    return out.details;
  };
  return { route, endpoints, bind, call, tools, archive, sdk, pool, switchAgent: id => { acting = id; } };
}

test('ordinary assistants manage the same notes before and after Director rotation without impersonating the binding', async t => {
  const { call, tools, route, bind, switchAgent } = await setup(t);
  assert.deepEqual(await (await route('/horizons/api/search?kind=inspiration')).json(), { items: [], total: 0 });
  assert.deepEqual(await call('', { action: 'search' }), { items: [], total: 0 });
  switchAgent('internal');
  await call('', { action: 'search' }, 'HORIZONS_ACCESS_DENIED');
  switchAgent('math-a');
  await bind(0, 'math-a');
  const body = '每坏一次，$\\Theta$ 要下降多少？';
  const first = { action: 'create', kind: 'inspiration', body, idempotencyKey: 'idea-1' };
  const created = await call('_write', first);
  assert.deepEqual(await call('_write', first), created);
  const { inspirationId } = created;
  const { aspirationId } = await call('_write', { action: 'create', kind: 'aspiration', body: '定量分层', idempotencyKey: 'direction-1' });
  await call('_write', { action: 'link', inspirationId, aspirationId, note: '坏尺度计数', idempotencyKey: 'edge' });
  const idea = await (await route(`/horizons/api/get?inspirationId=${inspirationId}`)).json();
  assert.equal(idea.body, body); assert.equal(idea.related[0].aspirationId, aspirationId);
  assert.equal((await call('', { action: 'get', aspirationId })).related[0].inspirationId, inspirationId);
  const edit = { action: 'revise', inspirationId, body: `${body}\n只作类比。`, reason: '补注', expectedVersion: 1, idempotencyKey: 'edit' };
  await call('_write', edit);
  const clash = await call('_write', { ...edit, idempotencyKey: 'other' }, 'HORIZONS_VERSION_CONFLICT');
  assert.deepEqual(clash.error.details, { currentVersion: 2, changedFields: ['body'] });
  const { candidateGoalId } = await call('_curate', { action: 'candidate', body: '有多少坏尺度？', reason: '需要定量估计', sourceInspirationIds: [inspirationId], idempotencyKey: 'candidate-1' });
  assert.deepEqual((await call('', { action: 'get', candidateGoalId })).sourceAspirationIds, []);
  await call('_curate', { action: 'revise_candidate', candidateGoalId, expectedVersion: 1, status: 'deferred',
    body: '坏尺度的个数是否有统一上界？', reason: '先检查尺度假设', idempotencyKey: 'defer-1' });
  const revised = await call('', { action: 'get', candidateGoalId });
  assert.equal(revised.status, 'deferred');
  assert.equal(revised.motivation, '需要定量估计');
  assert.equal((await call('', { action: 'get', inspirationId })).related.find(r => r.kind === 'candidate').candidateGoalId, candidateGoalId);
  const spoof = await tools.get('math_horizons_write').execute({ ...first, agentId: 'math-a' });
  assert.equal(spoof.details.error.code, 'HORIZONS_INVALID_INPUT');
  await call('', { action: 'get', inspirationId, aspirationId }, 'HORIZONS_INVALID_INPUT');
  await bind(1, 'math-b');
  assert.deepEqual((await call('', { action: 'get', inspirationId })).actor, { role: 'director', agentId: 'math-a' });
  const next = { ...edit, body: `${body}\n复查`, expectedVersion: 2 };
  await call('_write', next);
  switchAgent('math-b');
  const current = await call('', { action: 'get', inspirationId });
  assert.deepEqual(current.actor, operator);
  assert.equal(current.history[0].body, body);
  const stale = await call('_write', next, 'HORIZONS_VERSION_CONFLICT');
  assert.deepEqual(stale.error.details, { currentVersion: 3, changedFields: ['body'] });
  await bind(2, null);
  await call('_write', { action: 'annotate', type: 'assessment', inspirationId, body: '继续追踪', expectedVersion: 3, idempotencyKey: 'note' });
  assert.deepEqual((await call('', { action: 'get', inspirationId })).annotations[0].actor, other);
  assert.equal((await (await route('/horizons/api/search?kind=inspiration&offset=0&limit=30&query=坏')).json()).total, 1);
});

test('offline binding never blocks operator edits, mixed-author backup, restoration or Markdown', async t => {
  const { call, bind, sdk, route, switchAgent } = await setup(t);
  const first = { action: 'create', kind: 'inspiration', body: '选题', idempotencyKey: 'create' };
  await bind(0, operator.agentId);
  switchAgent(operator.agentId);
  const original = await call('_write', first);
  switchAgent('math-a');
  sdk.storage.agent = () => { throw new Error('offline'); };
  const next = await call('_write', first);
  assert.notEqual(next.inspirationId, original.inspirationId);
  assert.deepEqual(await call('_write', first), next);
  const { inspirationId } = original;
  await call('_write', { action: 'revise', inspirationId, expectedVersion: 1, body: '整理选题', reason: '补充', idempotencyKey: 'edit' });
  await call('_write', { action: 'annotate', type: 'reasoning', body: '论证', inspirationId, expectedVersion: 2, idempotencyKey: 'note' });
  const { markdown } = await (await route('/horizons/api/export?inspirationId=' + inspirationId)).json();
  assert.ok(markdown.includes(`Director ${operator.agentId}`));
  assert.equal(markdown.split(`Operator ${operator.agentId}`).length, 3);
  const body = await (await route('/settings/horizons/backup')).json();
  assert.doesNotMatch(JSON.stringify(body), /sessionPath|callToken|\/fixture\//);
  const restored = await setup(t);
  assert.equal((await restored.route('/settings/horizons/restore', { body })).status, 200);
  assert.deepEqual(await restored.call('_write', first), next);
  const row = await restored.call('', { action: 'get', inspirationId });
  assert.deepEqual(row.actor, operator);
  assert.deepEqual(row.annotations[0].actor, operator);
  assert.deepEqual(row.history[0].actor, { role: 'director', agentId: operator.agentId });
});

test('an unavailable Director directory cannot grant a signature; operator changes before commit fail closed', async t => {
  let drift = false;
  const { sdk, call, bind, archive } = await setup(t, { projects: { async authorizeOperator() {
    if (drift) return other;
    drift = true;
    return operator;
  } } });
  await bind(0, 'math-a');
  sdk.agents.list = async () => { throw new Error('offline'); };
  const input = { action: 'create', kind: 'aspiration', body: '猜想', idempotencyKey: 'test' };
  await call('_write', input, 'HORIZONS_ACCESS_DENIED');
  assert.equal((await archive.read({ role: 'user' }, { action: 'search' })).total, 0);
  const { aspirationId } = await call('_write', input);
  assert.deepEqual((await call('', { action: 'get', aspirationId })).actor, other);
});

test('a Director business failure is not retried under an operator identity', async t => {
  let attempts = 0;
  const { bind, call } = await setup(t, { proofArtifacts: { async factEvidence() {
    attempts++;
    throw Object.assign(new Error('private failure'), { code: 'HORIZONS_ACCESS_DENIED' });
  } } });
  await bind(0, 'math-a');
  await call('_sources', { action: 'check_fact', projectId, factId: '0'.repeat(16) }, 'HORIZONS_ACCESS_DENIED');
  assert.equal(attempts, 1);
});

test('binding alone lets the Director cite and recheck project evidence without a project list', async t => {
  const factId = '0'.repeat(16), sha256 = '1'.repeat(64), statement = '三孔时成立。';
  let status = 'valid', reads = 0;
  const { call, bind, route } = await setup(t, { proofArtifacts: { async get(args) {
    reads++;
    assert.deepEqual(args, { projectId, artifactId, refreshValidity: true });
    return { artifact: { projectId, artifactId, contentHash, currentValidity: { status },
      proofManifest: { closureFactIds: [factId], factDigests: { [factId]: sha256 } }, facts: [{ factId, sha256, statement }] } };
  } } });
  const proofs = [{ projectId, artifactId, contentHash, factId }];
  const question = '更多边界分量时呢？';
  const create = { action: 'create', kind: 'aspiration', body: statement + question,
    claims: [{ statement, proofs }, { statement: question, proofs }], idempotencyKey: 'one-fact' };
  await bind(0, 'math-a');
  const { aspirationId } = await call('_write', create);
  await call('', { action: 'search', kind: 'aspiration' });
  assert.equal(reads, 0);
  const detail = await call('', { action: 'get', aspirationId });
  assert.deepEqual(detail.claims.map(c => c.status), ['verified', 'unverified']);
  assert.equal(reads, 1);
  status = 'invalid';
  const page = await (await route('/horizons/api/get?aspirationId=' + aspirationId)).json();
  assert.deepEqual(page.claims.map(c => c.status), ['needs_review', 'unverified']);
  assert.equal(page.status, undefined);
  assert.deepEqual((await call('', { action: 'get', aspirationId })).claims, page.claims);
  assert.equal(reads, 3);
});

test('strict schema allows independent and unsupported claims but never accepts half a pin', async t => {
  const factId = '0'.repeat(16), sha256 = '1'.repeat(64), statement = '三孔时成立。';
  const { call } = await setup(t, { proofArtifacts: { async factEvidence() {
    return { projectId, factId, sha256, statement, predecessors: [], pruned: false, currentValidity: { status: 'valid' },
      proofManifest: { closureFactIds: [factId], factDigests: { [factId]: sha256 } } };
  } } });
  const input = { action: 'create', kind: 'inspiration', body: statement + '四孔时呢？', idempotencyKey: 'independent' };
  const claims = [{ statement, proofs: [{ projectId, factId }] }, { statement: '四孔时呢？', proofs: [] }];
  await call('_write', { ...input, claims: [{ statement, proofs: [{ projectId, factId, artifactId }] }] }, 'HORIZONS_INVALID_INPUT');
  const { inspirationId } = await call('_write', { ...input, claims });
  const row = await call('', { action: 'get', inspirationId });
  assert.equal(row.remindersUnavailable, undefined);
  assert.deepEqual(await call('', { action: 'alerts' }), { items: [], total: 0 });
  assert.equal((await call('_sources', { action: 'search_sources', query: '三孔' })).evidence, 'lead_only_not_proof');
  assert.deepEqual(row.claims.map(c => c.status), ['verified', 'unverified']);
  const source = await call('_sources', { action: 'check_fact', projectId, factId });
  assert.equal(source.statement, statement);
  assert.equal(source.sha256, sha256);
  assert.equal(source.validity, 'valid');
});

for (const role of ['operator', 'director']) test(`${role} can create from a checked candidate and start only with a matching project grant`, async t => {
  const destination = 'project-destination', taskId = 'fixture-setup', problem = '对一般边界分量数，合并树是否存在？';
  let created = 0, started = 0;
  const { bind, call, route, endpoints, switchAgent, pool } = await setup(t, { projects: {
    async create(input, context, save) {
      created++;
      assert.deepEqual(input, { problem, startGoal: false });
      const receipt = { projectId: destination, taskId, state: 'queued' };
      await save(receipt);
      return receipt;
    },
    async horizonReceipt(id) {
      assert.equal(id, destination);
      return { projectId: destination, taskId, state: 'ready', startup: { state: 'skipped' }, startGoal: false,
        problem, goalState: started ? 'active' : 'unmanaged', referenceProjectIds: [] };
    },
    async goal(action, data) {
      assert.equal(action, 'start'); assert.deepEqual(data, { projectId: destination, authorized: true });
      started++; return { projectId: destination, state: 'active' };
    },
  } });
  if (role === 'director') await bind(0, 'math-a');
  const { inspirationId } = await call('_write', { action: 'create', kind: 'inspiration', body: '分割高度', idempotencyKey: 'i' });
  const { candidateGoalId } = await call('_curate', { action: 'candidate', body: problem, reason: '研究一般情形',
    sourceInspirationIds: [inspirationId], idempotencyKey: 'q' });
  for (const method of ['GET', 'POST']) assert.equal(endpoints.has(method + ' /settings/horizons/handoffs'), false);
  const prepare = { action: 'prepare', candidateGoalId, expectedVersion: 1, researchers: [], capacity: 2, mode: 'create', idempotencyKey: 'h' };
  const { handoffId, state } = await call('_handoff', prepare);
  assert.equal(state, 'prepared');
  assert.equal(created, 0);
  assert.deepEqual(await (await route('/horizons/api/alerts')).json(), { total: 0, items: [] });
  assert.equal((await call('_handoff', { action: 'execute', handoffId })).state, 'ready');
  assert.equal((await call('', { action: 'get', inspirationId })).handoffs[0].projectId, destination);
  assert.equal((await call('_handoff', { action: 'links', projectId: destination })).items[0].candidateGoalId, candidateGoalId);
  await call('_handoff', { action: 'start', handoffId }, 'HORIZONS_ROSTER_REQUIRED');
  assert.equal(started, 0);
  await pool.authorize({ projectId: destination, researchers: [], capacity: 2, expectedRevision: 0 },
    { actor: 'operator', guard() {}, recheck() {} });
  await bind(role === 'director' ? 1 : 0, operator.agentId);
  switchAgent(operator.agentId);
  assert.notEqual((await call('_handoff', prepare)).handoffId, handoffId);
  assert.equal((await call('_handoff', { action: 'check', handoffId })).projectId, destination);
  switchAgent('internal');
  await call('_handoff', { action: 'start', handoffId }, 'HORIZONS_ACCESS_DENIED');
  assert.equal(started, 0);
  if (role === 'operator') {
    switchAgent('math-a');
    assert.equal((await call('_handoff', prepare)).handoffId, handoffId);
  } else switchAgent(operator.agentId);
  assert.equal((await call('_handoff', { action: 'start', handoffId })).state, 'started');
  assert.deepEqual([created, started], [1, 1]);
});

test('links recover prepared and queued handoffs across sessions without disclosing the pinned draft', async t => {
  const destination = 'project-destination', taskId = 'setup-1', problem = 'Private question';
  const { call, switchAgent } = await setup(t, { projects: {
    async create() { return { projectId: destination, taskId }; },
    async horizonReceipt() {
      return { projectId: destination, taskId, state: 'preparing', problem, startGoal: false, referenceProjectIds: [] };
    },
  } });
  const { candidateGoalId } = await call('_curate', { action: 'candidate', body: problem, reason: 'Private motivation', idempotencyKey: 'q' });
  const prepared = await call('_handoff', { action: 'prepare', candidateGoalId, expectedVersion: 1, mode: 'create',
    researchers: [], capacity: 2, idempotencyKey: 'h' });
  switchAgent('math-b');
  const links = await call('_handoff', { action: 'links', candidateGoalId });
  assert.deepEqual(links.items, [{ handoffId: prepared.handoffId, candidateGoalId, version: 1, mode: 'create', state: 'prepared' }]);
  const { handoffId } = links.items[0];
  assert.equal((await call('_handoff', { action: 'execute', handoffId })).state, 'queued');
  switchAgent('math-a');
  const queued = [{ ...prepared, state: 'queued', projectId: destination }];
  assert.deepEqual((await call('_handoff', { action: 'links', projectId: destination })).items, queued);
  assert.deepEqual((await call('', { action: 'get', candidateGoalId })).handoffs, queued);
  assert.equal((await call('_handoff', { action: 'check', handoffId: queued[0].handoffId })).state, 'queued');
  await call('_handoff', { action: 'links', candidateGoalId, projectId: destination }, 'HORIZONS_INVALID_INPUT');
  switchAgent('internal');
  await call('_handoff', { action: 'links', candidateGoalId }, 'HORIZONS_ACCESS_DENIED');
});

test('ordinary nominations stay silent; a correction is listed only until reviewed', async t => {
  const { bind, call, route, archive } = await setup(t);
  const projectId = 'project-ab', main = { role: 'main', agentId: 'main', projectId };
  const notices = async () => (await route('/horizons/api/alerts')).json();
  const original = await archive.write(main, { action: 'nominate', body: 'original', idempotencyKey: 'origin' });
  assert.deepEqual(await notices(), { items: [], total: 0 });
  const { nominationId } = await archive.write(main, { action: 'nominate', body: 'correction', idempotencyKey: 'fix',
    correctsNominationId: original.nominationId });
  const expected = { items: [{ kind: 'nomination', id: nominationId, version: 1, cause: 'nomination_corrected' }], total: 1 };
  assert.deepEqual(await notices(), expected);
  await bind(0, 'math-a');
  assert.deepEqual(await call('', { action: 'alerts' }), expected);
  await call('_curate', { action: 'review', decision: 'Deferred', nominationId, reason: 'check scope', expectedVersion: 1, idempotencyKey: 'defer' });
  assert.deepEqual(await notices(), { items: [], total: 0 });
});

test('a revoked result keeps its assessments and prompts a recheck in both views', async t => {
  const statement = '边界恰有三个分量。', factId = 'b'.repeat(16), sha256 = '1'.repeat(64);
  let revoked = false;
  const { call, bind, route } = await setup(t, { proofArtifacts: { async factEvidence() {
    if (revoked) throw Object.assign(new Error('/private/fact'), { code: 'PROOF_FACT_REVOKED' });
    return { projectId, factId, sha256, statement, predecessors: [], pruned: false, currentValidity: { status: 'valid' },
      proofManifest: { closureFactIds: [factId], factDigests: { [factId]: sha256 } } };
  } } });
  await bind(0, 'math-a');
  const { aspirationId } = await call('_write', { action: 'create', kind: 'aspiration', body: statement,
    claims: [{ statement, proofs: [{ projectId, factId }] }], idempotencyKey: 'a' });
  const detail = await call('', { action: 'get', aspirationId });
  assert.equal(detail.claims[0].status, 'verified');
  const notes = [];
  for (const type of ['assessment', 'investigation', 'reasoning']) {
    const note = { action: 'annotate', type, body: '界面公式与端点配对', expectedVersion: 1, aspirationId, claimIndexes: [0], idempotencyKey: type };
    if (type === 'investigation') {
      await call('_write', note, 'HORIZONS_INVALID_INPUT');
      Object.assign(note, { source: 'Example §1', scope: '仅核对例一' });
    }
    const saved = await call('_write', note);
    assert.deepEqual(await call('_write', note), saved);
    notes.push(saved.annotationId);
  }
  assert.equal((await call('', { action: 'search', query: '端点配对', originProjectId: projectId })).total, 1);
  const { candidateGoalId } = await call('_curate', { action: 'candidate', body: '四孔呢？', reason: '类比', sourceAspirationIds: [aspirationId], idempotencyKey: 'c' });
  assert.equal((await call('', { action: 'search', relatedTo: aspirationId })).items[0].candidateGoalId, candidateGoalId);
  revoked = true;
  const exported = await (await route('/horizons/api/export?aspirationId=' + aspirationId)).json();
  assert.ok(exported.markdown?.includes(statement), JSON.stringify(exported));
  assert.doesNotMatch(exported.markdown, /private/);
  const latest = await call('', { action: 'get', aspirationId });
  assert.equal(latest.version, 1); assert.equal(latest.claims[0].status, 'needs_review');
  assert.equal(latest.annotations.length, 3);
  const reminders = await call('', { action: 'alerts' });
  assert.equal(reminders.total, 1);
  assert.deepEqual(reminders.items[0].candidateGoalIds, [candidateGoalId]);
  assert.deepEqual(reminders.items[0].annotationIds, notes);
  assert.deepEqual(await (await route('/horizons/api/alerts')).json(), reminders);
  assert.equal((await route('/horizons/api/export?aspirationId=' + aspirationId, { stamp: null })).status, 403);
});

test('restore into an empty archive keeps its current Director and never imports the old binding', async t => {
  const source = await setup(t), destination = await setup(t);
  await source.bind(0, 'math-a');
  const { inspirationId } = await source.call('_write', { action: 'create', kind: 'inspiration', body: '原文', idempotencyKey: 'note' });
  await source.call('_write', { action: 'revise', inspirationId, expectedVersion: 1, body: '补正', reason: '新出处', idempotencyKey: 'revision' });
  const backup = '/settings/horizons/backup', restore = '/settings/horizons/restore';
  const body = await (await source.route(backup)).json();
  assert.equal(body.format, 'hana-math-horizons');
  assert.doesNotMatch(JSON.stringify(body), /credential|sessionPath|callToken|private/i);
  assert.equal((await source.route(restore, { body })).status, 409);
  assert.equal((await destination.route(restore, { body, stamp: null })).status, 403);
  assert.equal((await destination.route(restore, { body: { ...body, checksum: 'x' } })).status, 400);
  await destination.bind(0, 'math-b');
  assert.deepEqual(await (await destination.route(restore, { body })).json(), { ok: true, restored: 1, needsReview: 0 });
  assert.equal((await destination.route(restore, { body })).status, 409);
  assert.deepEqual((await destination.call('', { action: 'get', inspirationId })).actor, { role: 'director', agentId: 'math-a' });
  await destination.call('_write', { action: 'annotate', type: 'assessment', inspirationId, body: '核对', expectedVersion: 2, idempotencyKey: 'assessment' });
  destination.switchAgent('math-b');
  const restored = await destination.call('', { action: 'get', inspirationId });
  assert.equal(restored.body, '补正'); assert.equal(restored.history[0].body, '原文');
  assert.deepEqual(restored.annotations[0].actor, operator);
});

test('restore rechecks the target workspace and never treats old verification as authority', async t => {
  const statement = 'Synthetic result', factId = '3'.repeat(16), sha256 = '5'.repeat(64);
  const source = await setup(t, { proofArtifacts: { factEvidence: () => ({ projectId, factId, statement, sha256,
    proofManifest: { closureFactIds: [factId], factDigests: { [factId]: sha256 } }, pruned: false, currentValidity: { status: 'valid' } }) } });
  await source.bind(0, 'math-a');
  const { inspirationId } = await source.call('_write', { action: 'create', kind: 'inspiration', body: statement,
    claims: [{ statement, proofs: [{ projectId, factId }] }], idempotencyKey: 'pin' });
  const read = { action: 'get', inspirationId };
  assert.equal((await source.call('', read)).claims[0].status, 'verified');
  const body = await (await source.route('/settings/horizons/backup')).json();
  let attempts = 0;
  const destination = await setup(t, { proofArtifacts: { factEvidence() { attempts++; throw new Error('absent source'); } } });
  const receipt = await destination.route('/settings/horizons/restore', { body });
  assert.deepEqual(await receipt.json(), { ok: true, restored: 1, needsReview: 1 });
  assert.equal(attempts, 1);
  await destination.bind(0, 'math-b'); destination.switchAgent('math-b');
  assert.equal((await destination.call('', read)).claims[0].status, 'needs_review');
  assert.equal(attempts, 2);
});

test('activity summaries omit search terms and proposed content, even on denial', () => {
  for (const [tool, action] of [['math_horizons', 'search'], ['math_horizons_write', 'create'], ['math_horizons_handoff', 'check']]) {
    const result = attachToolUiSummary(tool, { action, query: 'private query', body: 'private text' },
      { details: { error: { code: 'HORIZONS_ACCESS_DENIED' } }, isError: true });
    assert.ok(result.details.summary.includes(action));
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});

test('surface refuses indirect and ambiguous reads; bad query cannot turn a page into an author', async t => {
  const { route } = await setup(t);
  for (const stamp of [null, { ...local, agentId: 'math-a' }, { ...local, document: {} }, { ...local, principal: { ...local.principal, connectionKind: 'remote' } }]) {
    assert.equal((await route('/horizons/api/search', { stamp })).status, 403);
    assert.equal((await route('/settings/horizons', { stamp, body: { agentId: 'math-a', expectedRevision: 0 } })).status, 403);
  }
  for (const args of ['?action=create', '?limit=-1', '?limit=2&limit=3', '?kind=nomination&agentId=x', '?role=user', '?__proto__=x']) {
    const denied = await route(`/horizons/api/search${args}`);
    assert.equal(denied.status, 400); assert.equal(denied.headers.get('cache-control'), 'no-store');
  }
  assert.equal((await route('/horizons/api/get')).status, 400);
});

test('recording a merged contribution requires the exact project, review and reciprocal inspiration version', async t => {
  const review = { projectId, reviewId, decision: 'saved_alternative', createdAt: '2026-01-01', baseArtifactId: artifactId,
    newlyCreatedResults: [], exitedResults: [{ factId: 'a'.repeat(16) }, { factId: 'b'.repeat(16) }],
    importedExistingResults: [], strengthenedResults: [], alternativeMethods: {} };
  const { call, archive } = await setup(t, { proofRefinement: { getDiscoveryReview: async () => ({ review }) } });
  const { contributions } = await call('_sources', { action: 'read_review', projectId, reviewId });
  const { inspirationId } = await call('_write', { action: 'create', kind: 'inspiration', body: 'Another origin', idempotencyKey: 'start' });
  const decision = { action: 'decide_contribution', projectId, reviewId, contributionId: contributions[0].contributionId,
    decision: 'recorded', inspirationId, reason: 'Merged', idempotencyKey: 'contribution' };
  const merge = async (expectedInspirationVersion, origin = projectId, source = reviewId) => {
    const { nominationId } = await archive.write({ role: 'main', agentId: 'fixture', projectId: origin }, {
      action: 'nominate', reviewId: source, body: 'Result', idempotencyKey: `nominate-${expectedInspirationVersion}` });
    await call('_curate', { action: 'review', nominationId, decision: 'Merged', expectedVersion: 1, inspirationId,
      expectedInspirationVersion, reason: 'Combine', idempotencyKey: `merge-${expectedInspirationVersion}` });
    return nominationId;
  };
  await merge(1, 'project-other');
  await merge(2, projectId, 'dr-000000000002');
  await call('_sources', decision, 'HORIZONS_INVALID_INPUT');
  const nominationId = await merge(3);
  const read = archive.read;
  for (const wrong of [{ nominationId: 'nomination-' + '0'.repeat(32) }, { inspirationId: 'inspiration-' + '0'.repeat(32) },
    { inspirationVersion: 3 }, { status: 'Deferred' }]) {
    archive.read = async (actor, input) => {
      const row = await read(actor, input);
      return input.nominationId === nominationId ? { ...row, ...wrong } : row;
    };
    await call('_sources', decision, 'HORIZONS_INVALID_INPUT');
  }
  archive.read = read;
  const recorded = await call('_sources', decision);
  assert.equal(recorded.inspirationId, inspirationId);
  await call('_write', { action: 'revise', inspirationId, expectedVersion: 4, body: 'New wording', reason: 'Edit', idempotencyKey: 'revise' });
  await merge(5, 'project-other');
  assert.deepEqual(await call('_sources', decision), recorded);
  const historical = await call('_sources', { ...decision, contributionId: contributions[1].contributionId, idempotencyKey: 'historical' });
  assert.equal(historical.inspirationId, inspirationId);
});

test('review snapshots cannot confer verification; pinned source validity is refreshed and access checked at read time', async t => {
  const review = { projectId, reviewId, decision: 'saved_alternative', createdAt: '2026-01-01', baseArtifactId: artifactId,
    newlyCreatedResults: [], exitedResults: [{ factId: 'e'.repeat(16), isRevoked: false }], importedExistingResults: [], strengthenedResults: [], alternativeMethods: {} };
  let validity = 'valid', reads = 0, available = true;
  const { bind, call, archive, switchAgent } = await setup(t, {
    proofRefinement: { listDiscoveryReviews: async () => ({ reviews: [review] }), getDiscoveryReview: async () => ({ review: available ? review : null }) },
    proofArtifacts: { async get(input) {
      assert.deepEqual(input, { projectId, artifactId, refreshValidity: true }); reads++;
      return { artifact: { projectId, artifactId, contentHash, currentValidity: { status: validity }, targetStatement: 'T', isCanonical: false, coversOriginalGoal: false } };
    } },
  });
  await bind(0, operator.agentId);
  assert.equal((await call('_sources', { action: 'list_reviews', projectId })).items[0].reviewId, reviewId);
  assert.equal((await call('_sources', { action: 'read_review', projectId, reviewId })).evidence, 'historical_snapshot_only');
  const sourceIdea = { action: 'create', kind: 'inspiration', body: '观察', originProjectId: projectId, reviewId, idempotencyKey: 'review-origin' };
  const receipt = await call('_write', sourceIdea);
  const { inspirationId } = receipt;
  available = false;
  assert.deepEqual(await call('_write', sourceIdea), receipt);
  await call('_write', { ...sourceIdea, idempotencyKey: 'different-origin' }, 'HORIZONS_UNAVAILABLE');
  available = true;
  const { contributions } = await call('_sources', { action: 'read_review', projectId, reviewId });
  const decision = { action: 'decide_contribution', projectId, reviewId, contributionId: contributions[0].contributionId,
    decision: 'recorded', inspirationId, reason: '保留这一步的方法', idempotencyKey: 'review-contribution' };
  const outcome = await call('_sources', decision);
  assert.equal(outcome.inspirationId, inspirationId);
  assert.deepEqual([outcome.role, outcome.agentId], ['operator', operator.agentId]);
  assert.deepEqual(await call('_sources', decision), outcome);
  switchAgent(operator.agentId);
  await call('_sources', { ...decision, reason: '修改理由' }, 'HORIZONS_CONTRIBUTION_CONFLICT');
  switchAgent('math-a');
  const proof = { action: 'check_artifact', projectId, artifactId, contentHash };
  assert.equal((await call('_sources', proof)).validity, 'valid');
  validity = 'source_unavailable'; assert.equal((await call('_sources', proof)).validity, 'source_unavailable');
  await call('_sources', { ...proof, contentHash: 'a'.repeat(64) }, 'HORIZONS_EVIDENCE_MISMATCH');
  const origin = await archive.write({ role: 'main', agentId: 'fixture', projectId }, { action: 'nominate', body: '用另一种方式取迹', idempotencyKey: 'nomination-1' });
  const incorporated = await call('_curate', { action: 'review', decision: 'Accepted', nominationId: origin.nominationId, expectedVersion: 1, reason: '换个角度', idempotencyKey: 'decision-1' });
  assert.notEqual(incorporated.inspirationId, inspirationId);
  assert.deepEqual((await call('', { action: 'get', nominationId: origin.nominationId })).actor, operator);
  assert.deepEqual((await call('', { action: 'get', inspirationId: incorporated.inspirationId })).actor, operator);
  assert.equal((await archive.backup()).format, 'hana-math-horizons');
  await bind(1, 'math-b');
  assert.equal((await call('_sources', proof)).validity, 'source_unavailable');
  assert.equal(reads, 4);
  switchAgent('math-b');
  assert.equal((await call('', { action: 'search', kind: 'inspiration' })).total, 2);
  assert.equal((await call('', { action: 'get', inspirationId })).originProjectId, projectId);
});

test('T49 T52 long records and source statements survive strict transport, version changes and caller changes', async t => {
  const factId = 'a'.repeat(16);
  const body = 'A. ' + 'α\\beta"\n'.repeat(3200) + 'For x ≥ 0 only.\n' + '数'.repeat(11600) + ' End.';
  const { bind, call, switchAgent } = await setup(t, { proofArtifacts: {
    async factEvidence() {
      return { projectId, factId, sha256: 'b'.repeat(64), statement: body, predecessors: [], currentValidity: { status: 'valid' }, pruned: true };
    },
  } });
  await bind(0, 'math-a');
  const { inspirationId } = await call('_write', { action: 'create', kind: 'inspiration', body, idempotencyKey: 'long' });
  const get = { action: 'get', inspirationId };
  for (const [tool, query, field] of [['', get, 'body'], ['_sources', { action: 'check_fact', projectId, factId }, 'statement']]) {
    let cursor = null, output = '', first;
    do {
      const page = await call(tool, cursor ? { ...query, cursor } : query);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32768, 'serialized model response must fit the Host budget');
      first ??= page.nextCursor;
      assert.equal(page.hasMore, !!page.nextCursor);
      if (page.fragment?.group === field) {
        assert.equal(page.fragment.start, [...output].length);
        output += page.fragment.text;
      }
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(output, body);
    switchAgent('internal');
    await call(tool, { ...query, cursor: first }, 'HORIZONS_ACCESS_DENIED');
    switchAgent('math-b');
    await call(tool, { ...query, cursor: first }, 'READ_POSITION_INVALID');
    switchAgent('math-a');
    if (tool === '') {
      await call('_write', { action: 'revise', inspirationId, body: 'Revised.', expectedVersion: 1, reason: 'Shorter', idempotencyKey: 'revision' });
      await call('', { ...get, cursor: first }, 'READ_POSITION_INVALID');
    }
  }
});
