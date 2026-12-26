// Software-only Host/worker/Core fixtures. No real model, network or private data.
import test from 'node:test';
import { fixtureFactPage } from './fact-page-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createResearchRunStore } from '../packages/hana-math/research/run-store.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { addResearcher, authorizeTeam, directorAccess, objectiveProject, researchHost } from './helpers/objective-project-fixture.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';
import { APP, defer, fixture, origin } from './helpers/project-service-fixture.mjs';
const automatic = { problem: 'Automatic startup.', researchers: [], capacity: 1 };
const readProject = async (f, projectId) => JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', projectId, 'project.json')));
const assignIris = (f, p) => f.service.invokeObjective('team', { action: 'assign', objectiveId: p.objectiveId, researchers: ['Iris'] }, p.context);
async function assignedProject(t) {
  const f = await fixture(t), p = await objectiveProject(f);
  const { researchers: [run] } = await assignIris(f, p);
  assert.equal(run.state, 'started');
  return { f, p, run };
}

async function fileSnapshot(root) {
  const result = {};
  async function visit(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name), key = path.relative(root, file);
      result[key] = entry.isDirectory() ? 'directory' : (await fs.readFile(file)).toString('base64');
      if (entry.isDirectory()) await visit(file);
    }
  }
  await visit(root); return result;
}

async function doctorFixture(t, { corePending = false, startState = 'settled' } = {}) {
  const f = await fixture(t), p = await f.create({ problem: 'opaque doctor fixture', startGoal: false });
  const workerId = await addResearcher(f.sdk);
  await authorizeTeam(f.service, p.projectId, ['Iris']);
  await f.service.dispose();
  const projectFile = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), meta = JSON.parse(await fs.readFile(projectFile));
  meta.researchers = [{ workerId, assignment: { state: 'assigned' }, runs: ['run-clean', 'run-unavailable'], lastRun: 'run-last', start: { state: startState, runId: 'run-start' } }];
  meta.assignmentHistory = { available: true, coverage: 'complete', total: 1, omitted: 0, assignments: [{ sha256: 'a'.repeat(64), at: 1, lastRun: 'run-history', workerId }] };
  await fs.writeFile(projectFile, JSON.stringify(meta));
  const clean = runId => ({ projectId: p.projectId, workerId, runId, mode: 'project-worker', state: 'finished',
    cleanupPending: false, runtimeCleanupPending: false, indeterminate: false, coreTaskCreatePending: false, coreTaskSettlementPending: false,
    resourceBlocked: false, taskCreatePending: false, taskSettlementPending: false, schedulePending: false,
    coordinatorActive: false, finalizing: false, recoveryUnsettled: false, pendingMutations: [], unsettledMutation: false, recoveryWarnings: [] });
  for (const runId of ['run-clean', 'run-unavailable', 'run-last', 'run-start', 'run-history']) f.jobs.set(runId, clean(runId));
  const runFile = path.join(f.dataDir, 'research/runs/run-clean/run.json'); await fs.mkdir(path.dirname(runFile), { recursive: true });
  await fs.writeFile(runFile, JSON.stringify({ privateText: 'PRIVATE_RUN_BODY' }));
  const files = [projectFile, runFile];
  if (corePending) {
    const file = path.join(f.dataDir, 'research/projects', p.projectId, 'core/operation-fixture.json'); await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ operationId: 'operation-fixture', projectId: p.projectId, author: 'saved-main', role: 'main', revision: 1,
      pending: true, phase: 'running', operation: 'objective_fact_prune', outcome: { state: 'pending' } })); files.push(file);
  }
  await f.open(); return { f, p, files };
}

test('M04 healthy doctor admits external operators and bound Main, denies owned workers and leaves files unchanged', async t => {
  const f = await fixture(t), p = await f.create({ problem: 'opaque healthy doctor', startGoal: false }), file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json');
  await authorizeTeam(f.service, p.projectId);
  await f.service.dispose(); await f.open(); // Settled loaded fixture, not setup's still-draining completion receipt.
  const before = await fs.readFile(file), calls = Object.fromEntries(Object.entries(f.calls).map(([key, value]) => [key, value.length]));
  const creatorView = await f.service.doctor({ projectId: p.projectId }, origin);
  const workerPath = '/fixture/worker.jsonl';
  f.host.set(workerPath, { ...f.host.get(p.context.sessionPath), sessionId: 'owned-worker', path: workerPath, agentId: 'saved-worker', namespace: 'app', visibility: 'plugin_private' });
  await assert.rejects(f.service.doctor({ projectId: p.projectId }, { callToken: 'opaque-worker', sessionPath: workerPath }), { code: 'PROJECT_OWNER_DENIED' });
  const result = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.deepEqual(creatorView, result, 'creator and bound main read the same diagnostic');
  assert.equal(result.ready, true, JSON.stringify(result)); assert.equal(result.persistenceFailed, false); assert.deepEqual(result.runs, []);
  assert.equal(Object.hasOwn(result, 'readiness'), false); assert.deepEqual(result.issues, []);
  assert.equal(result.goal, null); assert.equal(Object.hasOwn(result, 'core'), false);
  assert.deepEqual(await fs.readFile(file), before);
  for (const key of ['tasks', 'schedules', 'unschedules', 'sessions', 'sends', 'starts', 'stops', 'core', 'factories']) assert.equal(f.calls[key].length, calls[key]);
  assert.doesNotMatch(JSON.stringify(result), /sessionPath|provider|agentId|TASK|token|opaque|model/);
});

test('M04 doctor handles settled Core records totaling over 2 MiB without rewriting them', async t => {
  const f = await fixture(t), p = await f.create({ problem: 'opaque doctor history', startGoal: false });
  await authorizeTeam(f.service, p.projectId);
  await f.service.dispose();
  const dir = path.join(f.dataDir, 'research/projects', p.projectId, 'core'), limit = 2 * 1024 * 1024;
  await fs.mkdir(dir, { recursive: true });
  let total = 0;
  for (let i = 0; i < 3; i++) {
    const operationId = `operation-history-${i}`;
    const record = JSON.stringify({ operationId, projectId: p.projectId, author: 'saved-main', role: 'main', revision: 1,
      pending: false, phase: 'finished', operation: 'fact_get', cleanup: { confirmed: true }, settlement: { confirmed: true },
      outcome: { state: 'succeeded', result: { markdown: 'x'.repeat(768 * 1024) } } });
    assert.ok(Buffer.byteLength(record) < limit);
    total += Buffer.byteLength(record);
    await fs.writeFile(path.join(dir, `${operationId}.json`), record);
  }
  assert.ok(total > limit);
  await f.open();
  const before = await fileSnapshot(f.dataDir);
  const result = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.equal(result.ready, true);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(await fileSnapshot(f.dataDir), before);
});

test('M04 doctor isolates missing, unknown and malformed runs and reads the full reference union without writes', async t => {
  const { f, p, files } = await doctorFixture(t);
  const bytes = await Promise.all(files.map(file => fs.readFile(file))), queried = [], original = f.research.projectWorkerDiagnostic;
  f.research.projectWorkerDiagnostic = async (projectId, runId) => {
    queried.push(runId);
    if (runId === 'run-unavailable') throw Object.assign(new Error('PRIVATE_HOST_MESSAGE'), { code: 'RUN_NOT_FOUND' });
    if (runId === 'run-last') return { state: 'missing' };
    if (runId === 'run-start') return { state: 'unknown' };
    if (runId === 'run-history') return { state: 'unexpected', private: 'PRIVATE_UNEXPECTED_STATE' };
    const result = await original(projectId, runId);
    result.recoveryWarnings = [{ runId, error: { code: 'STOP_UNCONFIRMED', message: 'PRIVATE_WARNING' } }, { runId: 'run-other', error: { code: 'PRIVATE_OTHER_RUN' } }];
    result.model = { provider: 'PRIVATE_PROVIDER' }; result.finalText = 'PRIVATE_RESPONSE';
    result.cleanupPending = 'PRIVATE_BAD_BOOLEAN'; delete result.pendingMutations; delete result.pendingMutationCount; return result;
  };
  const forbidden = () => assert.fail('Doctor must not mutate or sample recovery readiness');
  const directoryBefore = await fileSnapshot(f.dataDir);
  const originalOpen = fs.open, authCalls = { sessions: 0, agents: 0 };
  const sessionInfo = f.sdk.sessions.get, agentsList = f.sdk.agents.list;
  f.sdk.sessions.get = (...args) => { authCalls.sessions++; return sessionInfo(...args); };
  f.sdk.agents.list = (...args) => { authCalls.agents++; return agentsList(...args); };
  const methods = ['writeFile', 'rename', 'mkdir', 'unlink'].map(name => t.mock.method(fs, name, forbidden));
  methods.push(t.mock.method(fs, 'open', (file, flags = 'r', ...args) => {
    const write = typeof flags === 'number' ? (flags & (fsConstants.O_WRONLY | fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_APPEND)) !== 0
      : /[wa+]/.test(flags);
    assert.equal(write, false, 'Doctor must not open files for writing');
    return originalOpen(file, flags, ...args);
  })); syncBuiltinESMExports();
  const models = f.sdk.models.listAvailable, context = f.sdk.sessions.context, tools = f.sdk.tools, capabilities = f.sdk.capabilities;
  f.sdk.models.listAvailable = forbidden; f.sdk.sessions.context = forbidden;
  f.sdk.tools = new Proxy({}, { get: forbidden }); f.sdk.capabilities = new Proxy({}, { get: forbidden });
  let result;
  try { result = await f.service.doctor({ projectId: p.projectId }, p.context); }
  finally { methods.forEach(mock => mock.mock.restore()); syncBuiltinESMExports(); f.sdk.models.listAvailable = models; f.sdk.sessions.context = context;
    f.sdk.sessions.get = sessionInfo; f.sdk.agents.list = agentsList; f.sdk.tools = tools; f.sdk.capabilities = capabilities; }
  assert.ok(authCalls.sessions >= 2); assert.ok(authCalls.agents >= 2);
  assert.deepEqual(await fileSnapshot(f.dataDir), directoryBefore);
  assert.deepEqual(queried.sort(), ['run-clean', 'run-history', 'run-last', 'run-start', 'run-unavailable']);
  assert.equal(result.runs.find(row => row.runId === 'run-last').state, 'missing');
  assert.equal(result.runs.find(row => row.runId === 'run-history').error.code, 'PROJECT_DOCTOR_RUN_STATUS_INVALID');
  assert.equal(result.runs.find(row => row.runId === 'run-unavailable').error.code, 'RUN_NOT_FOUND');
  assert.deepEqual(result.runs.find(row => row.runId === 'run-clean').recoveryWarnings, [{ code: 'STOP_UNCONFIRMED' }]);
  assert.equal(result.runs.find(row => row.runId === 'run-start').indeterminate, 'unknown');
  assert.equal(result.runs.find(row => row.runId === 'run-clean').cleanupPending, 'unknown');
  assert.equal(result.runs.find(row => row.runId === 'run-clean').pendingMutationCount, 'unknown');
  assert.equal(result.ready, 'unknown');
  for (const code of ['RUN_NOT_FOUND', 'PROJECT_DOCTOR_RUN_UNKNOWN', 'PROJECT_DOCTOR_RUN_STATUS_INVALID', 'PROJECT_DOCTOR_UNKNOWN'])
    assert.ok(result.issues.includes(code), code);
  assert.equal(result.runs.length, queried.length); assert.ok(result.runs.every(row => row.researcher === 'Iris'));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|workerId|sessionPath|provider|TASK|finalText|model|callToken/);
  for (let i = 0; i < files.length; i++) assert.deepEqual(await fs.readFile(files[i]), bytes[i]);
});

test('M04 doctor reports known cleanup, mutations and Core blockers without repairing them', async t => {
  const { f, p, files } = await doctorFixture(t, { corePending: true });
  Object.assign(f.jobs.get('run-clean'), { cleanupPending: true, indeterminate: true, coreTaskSettlementPending: true, pendingMutations: [{ private: 'PRIVATE_MUTATION' }], unsettledMutation: true });
  const bytes = await Promise.all(files.map(file => fs.readFile(file)));
  const result = await f.service.doctor({ projectId: p.projectId }, p.context), row = result.runs.find(row => row.runId === 'run-clean');
  assert.ok(result.issues.includes('PROJECT_CORE_UNSETTLED'));
  assert.equal(result.ready, false);
  assert.ok(result.issues.includes('PROJECT_DOCTOR_UNSETTLED'));
  assert.equal(row.cleanupPending, true); assert.equal(row.indeterminate, true);
  assert.equal(row.pendingMutationCount, 1); assert.equal(row.unsettledMutation, true);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|pendingMutations/);
  for (let i = 0; i < files.length; i++) assert.deepEqual(await fs.readFile(files[i]), bytes[i]);
});

test('M04 actual Research doctor diagnostic reports unsettled mutations without timeout warnings or I/O', async t => {
  const f = await fixture(t), p = await objectiveProject(f), { sdk } = f;
  const open = researchHost(f, p), forbidden = () => assert.fail('No diagnostic I/O');
  const research = await open();
  let queued;
  try {
    Object.assign(f.research, { confirmProjectAdmission: research.confirmProjectAdmission,
      prepareResearcher: research.prepareResearcher, startWorkerRun: research.startWorkerRun });
    const batch = await assignIris(f, p);
    [queued] = batch.researchers;
    assert.equal(queued.state, 'accepted', JSON.stringify(batch));
    const diagnostic = research.projectWorkerDiagnostic(p.projectId, queued.runId);
    assert.equal(diagnostic instanceof Promise, false); assert.equal(diagnostic.pendingMutationCount, 0); assert.equal(diagnostic.unsettledMutation, false);
    for (const key of ['resourceBlocked', 'taskCreatePending', 'taskSettlementPending', 'schedulePending']) assert.equal(diagnostic[key], false, key);
    const ordinary = await research.projectWorkerStatus(p.projectId, queued.runId);
    for (const key of ['pendingMutationCount', 'resourceBlocked', 'taskCreatePending', 'taskSettlementPending', 'schedulePending']) assert.equal(Object.hasOwn(ordinary, key), false, key);
    assert.throws(() => research.projectWorkerDiagnostic('project-foreign', queued.runId), { code: 'PROJECT_WORKER_MISMATCH' });
    await research.stopProjectWorker(p.projectId, queued.runId, { force: true });
  } finally { await f.service.dispose(); await research.dispose(); }
  const file = path.join(f.dataDir, 'research/runs', queued.runId, 'run.json'), meta = JSON.parse(await fs.readFile(file));
  meta.pendingMutations = [{ callTag: 'mutation-fixture', operation: 'fact_submit', createdAt: 1,
    requestFile: `research/runs/${queued.runId}/mutations/mutation-fixture/request.json`, receiptFile: `research/runs/${queued.runId}/mutations/mutation-fixture/receipt.json` }];
  const bytes = Buffer.from(JSON.stringify(meta));
  await fs.writeFile(file, bytes);
  const other = path.join(f.dataDir, 'research/runs/run-other/run.json'); await fs.mkdir(path.dirname(other), { recursive: true }); await fs.writeFile(other, 'PRIVATE_DAMAGED_RUN');
  const history = createResearchRunStore({ sdk, store: createContextStore(f.dataDir), isDisposed: () => false });
  Object.assign(f.research, { prepareProjectWorkerHistory: history.prepareProjectWorkerHistory,
    projectWorkerStatus: history.projectWorkerStatus, projectWorkerDiagnostic: history.projectWorkerDiagnostic });
  await f.open();
  assert.throws(() => history.projectWorkerDiagnostic(p.projectId, queued.runId), { code: 'RUN_NOT_FOUND' });
  await f.service.status(p.projectId, origin);
  const loaded = history.runs.get(queued.runId).meta;
  assert.deepEqual([...history.runs.keys()], [queued.runId]);
  const methods = ['readFile', 'writeFile', 'rename', 'mkdir', 'unlink'].map(name => t.mock.method(fs, name, forbidden)); syncBuiltinESMExports();
  try {
    const diagnostic = history.projectWorkerDiagnostic(p.projectId, queued.runId);
    assert.equal(diagnostic.pendingMutationCount, 1); assert.equal(diagnostic.unsettledMutation, true);
    assert.equal(diagnostic.indeterminate, meta.indeterminate); assert.equal(diagnostic.recoveryUnsettled, true);
    assert.deepEqual(diagnostic.recoveryWarnings, []);
    assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_|requestFile|receiptFile|provider|model|sessionPath|callToken/);
    for (const [key, value, expected] of [['resourceBlocked', undefined, false], ['resourceBlocked', { code: 'RESEARCH_RESOURCE_BLOCKED', detail: 'PRIVATE_RESOURCE' }, true],
      ['resourceBlocked', 'PRIVATE_BAD_RESOURCE', 'unknown'], ['taskSettlementPending', undefined, false],
      ['taskCreatePending', undefined, 'unknown'], ['schedulePending', undefined, 'unknown']]) {
      const descriptor = Object.getOwnPropertyDescriptor(loaded, key);
      try {
        if (value === undefined) delete loaded[key]; else loaded[key] = value;
        const scalar = history.projectWorkerDiagnostic(p.projectId, queued.runId);
        assert.equal(scalar[key], expected, key); assert.doesNotMatch(JSON.stringify(scalar), /PRIVATE_RESOURCE|PRIVATE_BAD_RESOURCE/);
        if (value === undefined) assert.equal(Object.hasOwn(loaded, key), false, 'The getter must not initialize absent metadata');
      } finally { if (descriptor) Object.defineProperty(loaded, key, descriptor); else delete loaded[key]; }
    }
  } finally { methods.forEach(mock => mock.mock.restore()); syncBuiltinESMExports(); }
  assert.deepEqual(await fs.readFile(file), bytes);
});

test('M04 healthy diagnostic counts are known and stale started state follows the associated run', async t => {
  const { f, p } = await doctorFixture(t, { startState: 'started' });
  f.research.projectWorkerStatus = () => assert.fail('Doctor must use the dedicated diagnostic, not status');
  const result = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.ok(result.runs.every(row => row.pendingMutationCount === 0 && row.unsettledMutation === false));
  assert.equal(result.runs.length, 5); assert.deepEqual(result.issues, []); assert.equal(result.ready, true);
  const run = f.jobs.get('run-start');
  run.unsettledMutation = true;
  const pending = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.equal(pending.ready, false); assert.ok(pending.issues.includes('PROJECT_DOCTOR_UNSETTLED'));
  run.unsettledMutation = false; run.state = 'unknown';
  const unknown = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.ok(unknown.issues.includes('PROJECT_DOCTOR_WORKER_UNKNOWN'));
  assert.equal(unknown.ready, 'unknown');
  await f.service.privateProjectSettings('authorize', { projectId: p.projectId, researchers: [], capacity: 1, expectedRevision: 1 }, () => {});
  const revoked = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.equal(revoked.ready, 'unknown'); assert.deepEqual(revoked.runs, []);
  assert.doesNotMatch(JSON.stringify(revoked), /Iris|workerId|run-start/);
});

test('M04 invalid history references cannot be omitted from readiness or leak their bytes', async t => {
  const f = await fixture(t), p = await f.create({ problem: 'opaque invalid history', startGoal: false });
  await authorizeTeam(f.service, p.projectId);
  await f.service.dispose();
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), meta = JSON.parse(await fs.readFile(file));
  meta.assignmentHistory.assignments = [{ lastRun: 'PRIVATE_INVALID_REFERENCE' }]; await fs.writeFile(file, JSON.stringify(meta)); await f.open();
  const result = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.equal(result.ready, 'unknown'); assert.ok(result.issues.includes('PROJECT_DOCTOR_RUN_REFERENCE_INVALID'));
  assert.equal(result.runs.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_INVALID_REFERENCE/);
});

test('M04 project task, startup and schedule evidence is projected and aggregated without promoting unknown', async t => {
  const f = await fixture(t), p = await f.create({ problem: 'opaque doctor project', startGoal: false }); await authorizeTeam(f.service, p.projectId); await f.service.dispose();
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), clean = JSON.parse(await fs.readFile(file));
  const cases = [
    ['taskCreation', { taskCreation: 'pending' }, false], ['taskSettlement', { taskSettlement: 'unknown' }, 'unknown'],
    ['startup', { startup: { state: 'unknown', private: 'PRIVATE_STARTUP' } }, 'unknown'],
    ['scheduleCleanup', { scheduleCleanup: { state: 'pending', removed: false } }, false],
    ['scheduleCleanup', { scheduleCleanup: { state: 'unknown', removed: 'PRIVATE_FLAG' } }, 'unknown'],
  ];
  for (const [field, patch, expected] of cases) {
    await fs.writeFile(file, JSON.stringify({ ...clean, ...patch })); await f.open();
    const before = await fileSnapshot(f.dataDir), result = await f.service.doctor({ projectId: p.projectId }, p.context);
    assert.equal(result.ready, expected, JSON.stringify(result));
    assert.ok(result.issues.includes(expected === false ? 'PROJECT_DOCTOR_PROJECT_UNSETTLED' : 'PROJECT_DOCTOR_PROJECT_UNKNOWN'), field);
    assert.equal(Object.hasOwn(result, 'project'), false);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
    assert.deepEqual(await fileSnapshot(f.dataDir), before);
    await f.service.dispose();
  }
});

test('M04 worker pending and unknown states expose only stable worker/field issues', async t => {
  const f = await fixture(t), p = await f.create({ problem: 'opaque doctor worker', startGoal: false });
  const workerId = await addResearcher(f.sdk);
  await authorizeTeam(f.service, p.projectId, ['Iris']); await f.service.dispose();
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), clean = JSON.parse(await fs.readFile(file));
  clean.researchers = [{ workerId, assignment: { state: 'unassigned' }, start: { state: 'idle' }, runs: [] }];
  for (const field of ['assignment', 'start']) for (const state of ['pending', 'unknown', 'PRIVATE_BAD_STATE']) {
    const meta = structuredClone(clean); meta.researchers[0][field].state = state;
    meta.researchers[0][field].private = 'PRIVATE_TASK_OR_MODEL';
    await fs.writeFile(file, JSON.stringify(meta)); await f.open();
    const before = await fileSnapshot(f.dataDir), result = await f.service.doctor({ projectId: p.projectId }, p.context);
    assert.equal(result.ready, state === 'pending' ? false : 'unknown');
    assert.ok(result.issues.includes(state === 'pending' ? 'PROJECT_DOCTOR_WORKER_UNSETTLED' : 'PROJECT_DOCTOR_WORKER_UNKNOWN'), field);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|provider|TASK|model/);
    assert.deepEqual(await fileSnapshot(f.dataDir), before); await f.service.dispose();
  }
});

test('M04 empty Objective history is settled but a blocked Goal is not ready', async t => {
  const f = await fixture(t), p = await objectiveProject(f);
  const doctor = () => f.service.doctor({ projectId: p.projectId }, p.context);
  await t.waitFor(async () => assert.equal((await readProject(f, p.projectId)).startup.state, 'accepted'));
  const active = await doctor();
  assert.deepEqual(active.runs, []); assert.deepEqual(active.issues, []); assert.equal(active.ready, true);
  assert.deepEqual(active.goal, { state: 'active', generation: p.goal.generation, cleanupPending: false, sendState: 'accepted' });
  await f.service.dispose(); await f.open();
  await f.service.goal('status', { projectId: p.projectId }, origin);
  const blocked = await doctor();
  assert.deepEqual(blocked.runs, []); assert.deepEqual(blocked.issues, []);
  assert.equal(blocked.goal.state, 'blocked'); assert.equal(blocked.ready, false);
});

test('M04 doctor rejects a Host main identity change during run reads instead of returning diagnostics', async t => {
  const { f, p } = await doctorFixture(t), original = f.research.projectWorkerDiagnostic;
  f.research.projectWorkerDiagnostic = async (...args) => { const result = await original(...args); f.host.get(p.context.sessionPath).agentId = 'foreign-main'; return result; };
  await assert.rejects(f.service.doctor({ projectId: p.projectId }, p.context), { code: 'PROJECT_MAIN_DENIED' });
});

test('M04 doctor exposes an existing persistence failure without attempting to save it again', async t => {
  const f = await fixture(t), p = await f.create({ problem: 'opaque doctor persist', startGoal: false }); await authorizeTeam(f.service, p.projectId); await f.service.dispose(); await f.open();
  const open = t.mock.method(fs, 'open', async () => { throw Object.assign(new Error('PRIVATE_WRITE_ERROR'), { code: 'EIO' }); }); syncBuiltinESMExports();
  try { await assert.rejects(f.service.setResearchMode({ projectId: p.projectId, researchMode: 'focused' }, origin), { code: 'EIO' }); }
  finally { open.mock.restore(); syncBuiltinESMExports(); }
  const result = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.equal(result.persistenceFailed, true); assert.equal(result.ready, false);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_WRITE_ERROR|failed assignment/);
});

test('M04 damaged project doctor returns a fixed code while a separate valid project remains queryable', async t => {
  const f = await fixture(t), damaged = await f.create({ problem: 'opaque damaged', startGoal: false }), healthy = await f.create({ problem: 'opaque healthy', startGoal: false }); await authorizeTeam(f.service, healthy.projectId); await f.service.dispose();
  const file = path.join(f.dataDir, 'research/projects', damaged.projectId, 'project.json'); await fs.writeFile(file, 'PRIVATE_BROKEN_JSON'); await f.open();
  assert.deepEqual(await f.service.doctor({ projectId: damaged.projectId }, damaged.context), { projectId: damaged.projectId, state: 'invalid', error: { code: 'PROJECT_RECORD_INVALID' } });
  assert.equal((await f.service.doctor({ projectId: healthy.projectId }, healthy.context)).ready, true);
  assert.equal(await fs.readFile(file, 'utf8'), 'PRIVATE_BROKEN_JSON');
});

async function createReadyProject(f) {
  const p = await f.create();
  assert.equal(p.status.state, 'ready', `fixture setup did not reach ready: ${p.status.error ?? 'no setup error'}`);
  assert.ok(p.context, 'ready fixture must have a bound main');
  return p;
}

for (const caller of ['creator', 'main', 'moved-main']) test(`verification_reads ${caller} is authorized with zero writes, locator mutation or lifecycle calls`, async t => {
  const { f, p, run } = await assignedProject(t);
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json');
  await admissionsTurn(); const before = await fs.readFile(file), oldPath = p.main.sessionPath;
  let ctx = caller === 'creator' ? origin : p.context;
  if (caller === 'moved-main') {
    const row = f.host.get(oldPath); f.host.delete(oldPath); const moved = '/fixture/read-audit-moved.jsonl';
    f.host.set(moved, { ...row, path: moved }); ctx = { ...p.context, sessionPath: moved };
  }
  const counts = Object.fromEntries(['tasks', 'schedules', 'unschedules', 'sessions', 'sends', 'starts', 'stops', 'core', 'factories'].map(k => [k, f.calls[k].length]));
  const status = f.research.projectWorkerStatus, stop = f.research.stopProjectWorker;
  f.research.projectWorkerStatus = () => assert.fail('No status/refresh'); f.research.stopProjectWorker = () => assert.fail('No stop');
  const open = fs.open;
  t.mock.method(fs, 'open', async (file, flags, ...rest) => { assert.equal(flags & 3, 0, 'No writable open'); return open(file, flags, ...rest); });
  for (const name of ['writeFile', 'rename', 'mkdir', 'unlink']) t.mock.method(fs, name, () => assert.fail('Read action must not write: ' + name));
  try {
    const dto = await f.service.verificationReads({ projectId: p.projectId, runId: run.runId, submissionId: 'submission-fixture' }, ctx);
    assert.equal(dto.coverage, 'not-needed'); assert.equal(dto.workerId, p.workerId);
    assert.deepEqual(f.calls.readAudits, [{ projectId: p.projectId, runId: run.runId, workerId: p.workerId, submissionId: 'submission-fixture' }]);
    assert.deepEqual(await fs.readFile(file), before);
    for (const [key, count] of Object.entries(counts)) assert.equal(f.calls[key].length, count, key);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); f.research.projectWorkerStatus = status; f.research.stopProjectWorker = stop; }
  assert.equal((await readProject(f, p.projectId)).main.sessionPath, oldPath);
  if (caller === 'moved-main') {
    await f.service.invokeObjective('fact_search', { query: 'bound' }, ctx);
    assert.equal((await readProject(f, p.projectId)).main.sessionPath, ctx.sessionPath);
  }
});
for (const [key, value] of [['sessionId', 'other-main-sid'], ['agentId', 'other-saved-main'], ['cwd', '/fixture/other-cwd'], ['kind', 'math-project:other:main'],
  ['sessionPath', '/fixture/other-locator.jsonl'], ['namespace', 'app'], ['visibility', 'plugin_private'], ['ownerPluginId', 'other-app']]) {
  test(`read-only main authorization rejects in-place ${key} change during final agents.list`, async t => {
    const { f, p, run } = await assignedProject(t);
    await f.service.dispose();
    // Capture the actual object supplied by the fixture's persisted-record decoder,
    // not a status projection/copy. No production test hook or config write is added.
    const parse = JSON.parse; let record;
    const decode = t.mock.method(JSON, 'parse', (...args) => {
      const value = parse(...args); if (value?.projectId === p.projectId && value.main?.sessionId === p.main.sessionId && Array.isArray(value.researchers)) record = value;
      return value;
    });
    try { await f.open(); } finally { decode.mock.restore(); }
    assert.ok(record); const binding = record.main, before = structuredClone(binding);
    const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), bytes = await fs.readFile(file);
    const original = f.sdk.agents.list; let changed = false;
    f.sdk.agents.list = async input => {
      const reply = await original(input); binding[key] = value; changed = true;
      assert.equal(record.main, binding); assert.equal(binding.state, 'ready'); assert.equal(binding.identityConfirmed, true);
      // In the agentId case the reply is another fully valid owned-main, so role
      // validation alone would succeed against the mutated field.
      if (key === 'agentId') reply.agents = [{ ...reply.agents[0], id: value }];
      return reply;
    };
    try {
      await assert.rejects(f.service.verificationReads({ projectId: p.projectId, runId: run.runId, submissionId: 'submission-fixture' }, p.context), { code: 'PROJECT_MAIN_DENIED' });
      assert.equal(changed, true); assert.equal(f.calls.readAudits, undefined, 'No Research evidence work after changed main identity');
      assert.deepEqual(await fs.readFile(file), bytes, 'No locator/state persistence by read-only authorization');
    } finally { Object.assign(binding, before); f.sdk.agents.list = original; }
  });
}

function ownedRole(f, role) {
  const sessionPath = `/fixture/owned-${role}.jsonl`;
  f.host.set(sessionPath, { sessionId: `owned-${role}`, path: sessionPath, ownerPluginId: APP,
    namespace: 'app', visibility: 'plugin_private', lifecycle: 'active', agentId: `saved-${role}`, cwd: '/fixture/private', kind: 'opaque' });
  return { callToken: 'host-fixture', sessionPath };
}
for (const caller of ['worker', 'verifier', 'foreign Main']) test(`verification_reads denies ${caller} before Research disclosure`, async t => {
  const f = await fixture(t), p = await createReadyProject(f);
  const context = caller === 'foreign Main' ? (await createReadyProject(f)).context : ownedRole(f, caller);
  await assert.rejects(f.service.verificationReads({ projectId: p.projectId, runId: 'run-foreign', submissionId: 'submission-fixture' }, context), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(f.calls.readAudits, undefined);
});

test('verification_reads requires recorded run membership and exact identity-only input', async t => {
  const f = await fixture(t), p = await f.create();
  const args = { projectId: p.projectId, runId: 'run-foreign', submissionId: 'submission-fixture' };
  await assert.rejects(f.service.verificationReads(args, origin), { code: 'PROJECT_WORKER_MISMATCH' });
  for (const field of ['sessionId', 'sessionPath', 'role', 'author', 'workerId', 'readOnly']) await assert.rejects(f.service.verificationReads({ ...args, [field]: 'opaque' }, origin), { code: 'PROJECT_INVALID_INPUT' });
  assert.equal(f.calls.readAudits, undefined);
});
test('read-only permission is rechecked after Research awaits; errors are not evidence DTOs', async t => {
  const { f, p, run } = await assignedProject(t);
  f.behavior.auditHook = () => { f.agents[0].state = 'archived'; };
  await assert.rejects(f.service.verificationReads({ projectId: p.projectId, runId: run.runId, submissionId: 'submission-fixture' }, p.context), { code: 'PROJECT_MAIN_DENIED' });
  assert.equal(f.calls.readAudits.length, 1);
});

// Fixture authorization consists solely of resolved SDK promises; one event-loop turn
// drains that microtask chain, without shortening any production deadline.
const admissionsTurn = () => new Promise(resolve => setImmediate(resolve));

test('main Core FIFO snapshots nested input and does not lock another project', async t => {
  const entered = defer(), release = defer(); let blockedProject;
  const f = await fixture(t, { async coreCall(binding, operation) {
    if (binding.projectId === blockedProject && operation === 'fact_list_page') { entered.resolve(); await release.promise; }
    return operation === 'fact_list_page' ? { facts: [] } : { entries: [] };
  } }), p = await f.create(), other = await f.create(); blockedProject = p.projectId;
  const first = f.service.result({ projectId: p.projectId }, origin), waiting = [];
  try {
    await entered.promise;
    const args = { action: 'preview', factIds: ['a'.repeat(16)] };
    waiting.push(f.service.invokeObjective('fact_prune', args, p.context)); await admissionsTurn();
    args.action = 'archive'; args.factIds.push('b'.repeat(16));
    waiting.push(f.service.invokeObjective('fact_search', { query: 'opaque next' }, p.context)); await admissionsTurn();
    assert.deepEqual(await f.service.result({ projectId: other.projectId }, origin), { projectId: other.projectId, ...fixtureFactPage([], {}, other.projectId) });
    assert.equal(f.calls.core.filter(c => c.binding.projectId === p.projectId).length, 1);
    release.resolve(); await first; await Promise.all(waiting);
    const own = f.calls.core.filter(c => c.binding.projectId === p.projectId);
    assert.deepEqual(own.map(c => c.operation), ['fact_list_page', 'objective_fact_prune', 'objective_fact_search']);
    assert.deepEqual(own[1].args, { action: 'preview', factIds: ['a'.repeat(16)] });
  } finally { release.resolve(); await Promise.allSettled([first, ...waiting]); }
});

for (const uncertain of [false, true]) test(`main Core queue retains prior ${uncertain ? 'unknown mutation fence' : 'clean failure semantics'}`, async t => {
  const entered = defer(), release = defer();
  const f = await fixture(t, { async coreCall(_binding, operation) {
    if (operation === 'objective_fact_prune') { entered.resolve(); await release.promise; throw Object.assign(new Error('opaque failure'), { indeterminate: uncertain, cleanup: { confirmed: true } }); }
    return { facts: [] };
  } }), p = await f.create();
  const first = assert.rejects(f.service.invokeObjective('fact_prune', { action: 'archive', factIds: ['a'.repeat(16)], reason: 'opaque' }, p.context)); let next;
  try {
    await entered.promise; next = f.service.result({ projectId: p.projectId }, origin);
    const outcome = uncertain ? assert.rejects(next, { code: 'PROJECT_CORE_UNSETTLED' }) : next;
    await admissionsTurn(); release.resolve(); await first; await outcome;
    assert.equal(f.calls.core.length, uncertain ? 1 : 2);
    if (uncertain) {
      const directory = path.join(f.dataDir, 'research/projects', p.projectId, 'core');
      const [file] = await fs.readdir(directory); assert.equal(JSON.parse(await fs.readFile(path.join(directory, file))).mathematicalUnsettled, true);
    }
  } finally { release.resolve(); await Promise.allSettled([first, next]); }
});

test('main Core admission rejects forbidden selectors, oversized arguments and unauthorized roles without work', async t => {
  const f = await fixture(t), p = await f.create();
  for (const args of [{ query: 'opaque', actor: 'main' }, { query: 'opaque', sessionId: 'main' }, { query: 'opaque', context: origin }, { query: 'x'.repeat((1 << 20) + 1) }]) {
    await assert.rejects(f.service.invokeObjective('fact_search', args, p.context), { code: 'PROJECT_CORE_INVALID_INPUT' });
  }
  await assert.rejects(f.service.invokeObjective('fact_search', { query: 'opaque' }, origin), { code: 'PROJECT_MAIN_DENIED' });
  await assert.rejects(f.service.result({ projectId: p.projectId }, ownedRole(f, 'worker')), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(f.calls.factories.length, 0);
});

test('main Core queue reauthorizes identity before dispatch', async t => {
  const entered = defer(), release = defer();
  const f = await fixture(t, { async coreCall() { entered.resolve(); await release.promise; return { facts: [] }; } }), p = await f.create();
  const first = f.service.result({ projectId: p.projectId }, origin); let next;
  try {
    await entered.promise; next = assert.rejects(f.service.invokeObjective('fact_search', { query: 'opaque' }, p.context), { code: 'PROJECT_MAIN_DENIED' });
    await admissionsTurn(); f.host.get(p.context.sessionPath).agentId = 'changed-identity';
    release.resolve(); await first; await next; assert.equal(f.calls.factories.length, 1);
  } finally { release.resolve(); await Promise.allSettled([first, next]); }
});

test('a different external session at the same path cannot inherit a queued Core read', async t => {
  const entered = defer(), release = defer();
  const f = await fixture(t, { async coreCall() { entered.resolve(); await release.promise; return { facts: [] }; } });
  const { projectId } = await f.create(), caller = { sessionPath: '/fixture/other.jsonl', callToken: 'other-token' };
  const first = f.service.result({ projectId }, origin); let next;
  try {
    await entered.promise;
    const before = f.calls.gets.length;
    next = assert.rejects(f.service.result({ projectId }, caller), { code: 'PROJECT_OWNER_DENIED' });
    await admissionsTurn();
    assert.ok(f.calls.gets.slice(before).some(ref => ref.scope === 'all' && ref.sessionPath === caller.sessionPath));
    f.host.get(caller.sessionPath).sessionId = 'replacement';
    release.resolve(); await first; await next;
    assert.equal(f.calls.factories.length, 1);
  } finally { release.resolve(); await Promise.allSettled([first, next]); }
});

test('main Core queue caps waiting at sixteen and expired slots never dispatch or fence mathematics', async t => {
  const entered = defer(), release = defer();
  const f = await fixture(t, { async coreCall() { entered.resolve(); await release.promise; return { facts: [] }; } }), p = await f.create();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const first = f.service.result({ projectId: p.projectId }, origin), waiting = [];
  try {
    await entered.promise;
    waiting.push(assert.rejects(f.service.invokeObjective('fact_prune',
      { action: 'archive', factIds: ['a'.repeat(16)], reason: 'Must expire in queue' }, p.context), { code: 'PROJECT_CORE_QUEUE_TIMEOUT' }));
    for (let i = 1; i < 16; i++) waiting.push(assert.rejects(f.service.invokeObjective('fact_search', { query: String(i) }, p.context), { code: 'PROJECT_CORE_QUEUE_TIMEOUT' }));
    await admissionsTurn();
    await assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: 'PROJECT_CORE_QUEUE_FULL' });
    t.mock.timers.tick(10_000);
    await Promise.all(waiting); release.resolve(); await first; await admissionsTurn();
    assert.equal(f.calls.factories.length, 1);
    const directory = path.join(f.dataDir, 'research/projects', p.projectId, 'core'), files = await fs.readdir(directory);
    assert.equal(files.length, 1); assert.equal(JSON.parse(await fs.readFile(path.join(directory, files[0]))).mathematicalUnsettled, false);
    await f.service.result({ projectId: p.projectId }, origin); assert.equal(f.calls.factories.length, 2);
  } finally { release.resolve(); await Promise.allSettled([first, ...waiting]); }
});

for (const cancellation of ['timeout', 'dispose']) test(`main Core ${cancellation} during dequeue authorization cannot dispatch late`, async t => {
  const entered = defer(), release = defer(), authorizing = defer(), authorizationRelease = defer();
  const f = await fixture(t, { async coreCall() { entered.resolve(); await release.promise; return { facts: [] }; } }), p = await f.create();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const first = f.service.result({ projectId: p.projectId }, origin); let next, disposing, block = false;
  const get = f.sdk.sessions.get;
  f.sdk.sessions.get = async input => {
    if (block && input.scope === 'all' && input.sessionPath === origin.sessionPath) { authorizing.resolve(); await authorizationRelease.promise; }
    return get(input);
  };
  try {
    await entered.promise;
    next = assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: cancellation === 'timeout' ? 'PROJECT_CORE_QUEUE_TIMEOUT' : 'PROJECT_CORE_QUEUE_CANCELLED' });
    // Spend half the queue budget before authorization so its own timeout is still pending.
    await admissionsTurn(); t.mock.timers.tick(5_000);
    block = true; release.resolve(); await first; await authorizing.promise;
    if (cancellation === 'dispose') disposing = f.service.dispose();
    else t.mock.timers.tick(5_000);
    await next; block = false; authorizationRelease.resolve(); await disposing; await admissionsTurn();
    assert.equal(f.calls.factories.length, 1);
    if (cancellation === 'dispose') await assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: 'PROJECT_DISPOSED' });
  } finally { block = false; release.resolve(); authorizationRelease.resolve(); f.sdk.sessions.get = get; await Promise.allSettled([first, next, disposing]); }
});

test('dispose cancels queued Core work and rejects admission already awaiting its initial authorization', async t => {
  const entered = defer(), release = defer(), authorizing = defer(), authorizationRelease = defer();
  const f = await fixture(t, { async coreCall() { entered.resolve(); await release.promise; return { facts: [] }; } }), p = await f.create();
  const first = f.service.result({ projectId: p.projectId }, origin); first.catch(() => {}); let next, racing, disposing;
  const get = f.sdk.sessions.get;
  try {
    await entered.promise;
    next = assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: 'PROJECT_CORE_QUEUE_CANCELLED' }); await admissionsTurn();
    f.sdk.sessions.get = async input => {
      if (input.scope === 'all' && input.sessionPath === origin.sessionPath) { authorizing.resolve(); await authorizationRelease.promise; }
      return get(input);
    };
    racing = assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: 'PROJECT_DISPOSED' });
    await authorizing.promise; disposing = f.service.dispose(); await next;
    authorizationRelease.resolve(); release.resolve(); await racing; await disposing; await Promise.allSettled([first]);
    assert.equal(f.calls.factories.length, 1);
  } finally { release.resolve(); authorizationRelease.resolve(); f.sdk.sessions.get = get; await Promise.allSettled([first, next, racing, disposing]); }
});

test('Objective completion waits in the Project FIFO, rejects revoked and missing facts and rechecks pause', async t => {
  const entered = defer(), release = defer(), reading = defer(), resume = defer();
  const operations = [], refusals = [];
  const f = await fixture(t, { directorAccess, createCore: () => ({
    async call(binding, op, args) {
      operations.push(op);
      if (op === 'fact_list_page') { entered.resolve(); await release.promise; return fixtureFactPage([], args, binding.projectId); }
      const value = await proofCoreCaller(f.dataDir, binding.runId)(binding.projectId, op, args)
        .catch(error => { refusals.push(error.code); throw error; });
      if (op === 'proof_artifact_extract') { reading.resolve(); await resume.promise; }
      return value;
    }, async dispose() { return { confirmed: true }; },
  }) });
  const { projectId, context } = await f.create(automatic);
  const shared = path.join(f.dataDir, 'context/projects', projectId, 'shared');
  const statement = 'The outward conormal is radial.\n\n## Hypotheses\nAssume the free boundary condition.';
  const { accepted, revoked } = seedFacts(shared, projectId, [
    { key: 'accepted', statement, proof: 'Private proof body.' }, { key: 'revoked', statement: 'Incorrect claim.' },
  ]);
  await proofCoreCaller(f.dataDir, 'control-revoke')(projectId, 'fact_revoke', { fact_id: revoked, reason: 'fixture' });
  const narrative = '    \\[x \\ge 0\\]\n\n## Equality case\n  Equality holds for $x=0$.  ';
  const complete = id => f.service.invokeObjective('goal', { action: 'complete', factIds: [id], narrative }, context);
  for (const id of ['c'.repeat(16), revoked]) {
    await assert.rejects(complete(id));
    assert.equal(operations.at(-1), 'proof_artifact_extract');
    assert.equal((await readControl(f, { projectId })).completion, null);
    assert.equal((await f.service.goal('status', { projectId }, origin)).state, 'active');
  }
  assert.deepEqual(refusals, ['fact_missing', 'fact_revoked']);
  const first = f.service.result({ projectId }, origin);
  await entered.promise;
  const count = f.calls.factories.length, completing = complete(accepted);
  try {
    await admissionsTurn(); assert.equal(f.calls.factories.length, count);
    release.resolve(); await first;
    await Promise.race([reading.promise, completing.then(() => assert.fail('early completion'))]);
    await f.service.goal('pause', { projectId }, origin); resume.resolve();
    await assert.rejects(completing, { code: 'MAIN_CONTROL_STALE' });
  } finally { release.resolve(); resume.resolve(); await Promise.allSettled([first, completing]); }
  assert.ok(operations.indexOf('fact_list_page') < operations.lastIndexOf('proof_artifact_extract'));
  const file = path.join(f.dataDir, 'research/projects', projectId, 'RESEARCH_NARRATIVE.md');
  await assert.rejects(fs.readFile(file), { code: 'ENOENT' });
  assert.equal((await f.service.goal('status', { projectId }, origin)).completion, null);
  await f.service.goal('resume', { projectId }, origin);
  const result = await complete(accepted);
  assert.equal(result.state, 'completed'); assert.deepEqual(result.completion.factIds, [accepted]);
  assert.equal(result.completion.artifact?.artifactKind, 'independent_result', JSON.stringify(result.completion));
  assert.equal(result.completion.artifact.coversOriginalGoal, false);
  assert.equal(result.completionSemantics.appCheck, 'verified-dependency-closure');
  const handoff = await fs.readFile(file, 'utf8');
  assert.ok(handoff.includes(narrative));
  const other = await f.create(automatic);
  const { fact } = seedFacts(path.join(f.dataDir, 'context/projects', other.projectId, 'shared'), other.projectId,
    [{ key: 'fact', statement, proof: 'Private proof body.' }]);
  const receipt = await f.service.invokeObjective('goal', { action: 'complete', factIds: [fact] }, other.context);
  assert.equal(receipt.state, 'completed');
  const summary = await fs.readFile(path.join(f.dataDir, 'research/projects', other.projectId, 'RESEARCH_NARRATIVE.md'), 'utf8');
  assert.ok(summary.includes(fact + '\n' + statement), summary);
  assert.doesNotMatch(summary, /Private proof body/);
  assert.doesNotMatch(handoff, /Private proof body|Incorrect claim/);
});

test('Objective reservations survive uncertain admission, and settled evidence alone frees capacity', async t => {
  const f = await fixture(t, { startError: true, startErrorCode: 'WORKER_BUSY', knownRun: true });
  const p = await objectiveProject(f, '  Prove $a=b$.\r\n\t');
  const first = await assignIris(f, p);
  const [{ runId, code }] = first.researchers;
  assert.equal(code, 'WORKER_BUSY'); assert.equal(first.remaining, 0);
  const meta = await readProject(f, p.projectId), [worker] = meta.researchers;
  assert.equal(worker.start.state, 'unknown'); assert.equal(worker.lastRun, runId);
  assert.deepEqual(worker.runs, [runId]);
  assert.equal(worker.runOwnership[runId].decision, worker.assignment.decision);
  assert.equal(await fs.readFile(path.join(f.dataDir, worker.assignment.taskFile), 'utf8'), '  Prove $a=b$.\r\n\t\n');
  const row = f.jobs.get(runId);
  Object.assign(row, { state: 'failed', coordinatorActive: false });
  const status = () => f.service.status(p.projectId, origin);
  for (const [key, value] of [['unsettledMutation', true], ['pendingMutationCount', 1], ['coreTaskSettlementPending', true],
    ['runtimeCleanupPending', true], ['taskCreatePending', true], ['recoveryUnsettled', true], ['cleanupPending', undefined]]) {
    row[key] = value;
    assert.equal((await status()).remaining, 0, key);
    await assert.rejects(assignIris(f, p), { code: 'POOL_UNAVAILABLE' });
    row[key] = key === 'pendingMutationCount' ? 0 : false;
  }
  assert.equal(f.calls.starts.length, 1);
  assert.equal((await status()).remaining, 1);
  f.behavior.startError = false;
  f.behavior.admissionError = 'WORKER_BUSY';
  const refused = await assignIris(f, p);
  assert.equal(refused.researchers[0].state, 'not-started'); assert.equal(refused.remaining, 1);
  const prior = (await readProject(f, p.projectId)).researchers[0];
  assert.equal(prior.lastRun, runId); assert.deepEqual(prior.runs, [runId]);
  f.behavior.admissionError = null;
  const next = await assignIris(f, p);
  assert.equal(next.researchers[0].state, 'started'); assert.notEqual(next.researchers[0].runId, runId);
  const saved = await readProject(f, p.projectId);
  assert.deepEqual(saved.researchers[0].runs, [runId, next.researchers[0].runId]);
  assert.equal(saved.assignmentHistory.assignments.at(-1).lastRun, runId);
  assert.doesNotMatch(JSON.stringify(await status()), /person-|workerId|assignmentHistory|Prove|runOwnership|callToken/);
});

test('An Objective TASK failure releases the reservation without starting or recording work', async t => {
  const f = await fixture(t), p = await objectiveProject(f);
  const real = f.contexts.assignWorkerTask;
  f.contexts.assignWorkerTask = async () => { throw Object.assign(new Error('PRIVATE_FAILURE'), { code: 'EIO' }); };
  const failed = await assignIris(f, p);
  assert.equal(failed.researchers[0].state, 'not-started'); assert.equal(failed.researchers[0].code, 'EIO');
  assert.equal(failed.remaining, 1); assert.equal(f.calls.starts.length, 0);
  const saved = await readProject(f, p.projectId);
  assert.deepEqual(saved.researchers, []); assert.equal(saved.assignmentHistory.total, 0);
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_FAILURE|person-/);
  f.contexts.assignWorkerTask = real;
  assert.equal((await assignIris(f, p)).researchers[0].state, 'started');
  assert.equal(f.calls.starts.length, 1);
});

for (const action of ['pause', 'stop']) test(`Goal ${action} fences late Objective admission without replay`, async t => {
  const entered = defer(), gate = defer();
  const f = await fixture(t, { onAdmission: entered.resolve, admissionGate: gate, checkLateAdmission: true });
  const p = await objectiveProject(f), launch = assignIris(f, p);
  try {
    await Promise.race([entered.promise, launch.then(() => assert.fail('admission did not reach gate'))]);
    const [worker] = (await readProject(f, p.projectId)).researchers;
    assert.equal(worker.start.state, 'pending'); assert.equal(worker.lastRun, null);
    const stopped = await f.service.goal(action, { projectId: p.projectId }, origin);
    if (action === 'stop') assert.equal(stopped.workerStop.cleanupPending, true);
    else assert.equal(stopped.state, 'paused');
  } finally { gate.resolve(); }
  const result = await launch;
  assert.equal(f.jobs.size, 0); assert.equal(f.calls.starts.length, 1);
  assert.equal(result.remaining, 0);
  assert.equal(result.researchers[0].state, action === 'stop' ? 'stop-requested' : 'unconfirmed');
  await f.service.dispose(); await f.open();
  // No run journal was published before admission closed. Recovery can now release the point.
  assert.equal((await f.service.status(p.projectId, origin)).remaining, 1);
  assert.equal(f.calls.starts.length, 1);
});

for (const startError of [false, true]) test(`dispose stops a late Objective ${startError ? 'failure' : 'success'} once without forging user force`, async t => {
  const started = defer(), gate = defer();
  const f = await fixture(t, { startGate: gate, onStart: started.resolve, startError, knownRun: true });
  const p = await objectiveProject(f), intent = assignIris(f, p);
  const runId = await Promise.race([started.promise, intent.then(() => assert.fail('launch missed the gate'))]);
  const disposal = f.service.dispose();
  gate.resolve();
  const receipt = await intent;
  assert.equal(receipt.researchers[0].runId, runId);
  if (startError) assert.equal(receipt.researchers[0].code, 'START_UNKNOWN');
  assert.equal((await disposal).mainSessionsAborted, false);
  assert.deepEqual(f.calls.stops, [{ projectId: p.projectId, runId, options: { force: true } }]);
  assert.equal(f.jobs.get(runId).state, 'stopped');
  const saved = await readProject(f, p.projectId);
  assert.equal(saved.main.sessionId, p.main.sessionId);
  assert.equal(saved.researchers[0].stopForce, false);
  assert.equal(saved.researchers[0].stopRequested, false);
  await assert.rejects(assignIris(f, p), { code: 'PROJECT_DISPOSED' });
  assert.equal(f.calls.starts.length, 1);
});

test('Live Main replacement keeps active work and rejects stale callbacks and old Main authority', async t => {
  const f = await fixture(t, { recoveryIdle: true }), subscriptions = new Map();
  f.sdk.bus.subscribe = async (listener, { sessionPath }) => {
    subscriptions.set(sessionPath, listener);
    return Object.assign(() => subscriptions.delete(sessionPath), { ready: Promise.resolve() });
  };
  const p = await objectiveProject(f), { projectId } = p;
  const { researchers: [{ runId }] } = await assignIris(f, p);
  const goal = (action, args) => f.service.goal(action, { projectId, ...args }, origin);
  const prior = await readControl(f, p), old = subscriptions.get(p.main.sessionPath);
  const beat = f.schedules.get(prior.alarm.id);
  const read = f.sdk.sessions.context;
  f.sdk.sessions.context = input => {
    assert.notEqual(input.sessionId, p.main.sessionId, 'must not wait for a stuck Main');
    return read(input);
  };
  const resumed = await goal('resume', { newMain: true });
  assert.equal(resumed.goalId, p.goal.goalId); assert.equal(resumed.state, 'active');
  assert.equal((await settledGoal(goal)).mainHandoff.wakeState, 'accepted');
  const next = await readControl(f, p);
  assert.notEqual(next.main.sessionId, p.main.sessionId); assert.equal(next.main.cwd, p.main.cwd);
  assert.deepEqual([...subscriptions.keys()], [next.main.sessionPath]);
  assert.equal(Object.hasOwn(next, 'continuationBudget'), false);
  assert.equal(f.jobs.get(runId).state, 'running'); assert.equal(f.calls.stops.length, 0);
  assert.equal(f.calls.starts.length, 1); assert.equal(f.calls.starts[0].context, p.context);
  await assert.rejects(assignIris(f, p), { code: 'PROJECT_MAIN_DENIED' });
  for (const event of [{ type: 'agent_end' }, { type: 'turn_end', aborted: true }, { type: 'error', source: 'session:send' }]) old(event, p.main.sessionPath);
  const stale = await f.handlers.get(beat.handlerKey).run({ kind: 'schedule', scheduleId: beat.scheduleId, input: beat.payload });
  assert.equal(stale.status, 'ignored'); await admissionsTurn();
  assert.equal((await settledGoal(goal)).generation, next.generation);
  assert.equal(f.calls.sends.filter(input => input.sessionId === next.main.sessionId).length, 1);
  assert.deepEqual([...f.schedules.keys()], [next.alarm.id]);
});

const controlFile = (f, p) => path.join(f.dataDir, 'research/main-controls', p.projectId + '.json');
const readControl = async (f, p) => JSON.parse(await fs.readFile(controlFile(f, p)));
async function settledGoal(goal) {
  for (let i = 0; i < 200; i++) {
    const status = await goal('status');
    if (!status.sendInFlight && status.mainHandoff?.wakeState !== 'pending') return status;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Main send did not settle');
}

async function pausedAfterWorkerStop(t, { pending = true, historical = true } = {}) {
  const f = await fixture(t, { recoveryIdle: true });
  const people = ['Iris', 'Rowan'];
  for (const person of people) await addResearcher(f.sdk, person);
  const p = await f.create({ problem: 'Main replacement', researchMode: 'focused' });
  const { projectId } = p;
  await authorizeTeam(f.service, projectId, people);
  const goal = (action, args) => f.service.goal(action, { projectId, ...args }, origin);
  const initial = await goal('start', { authorized: true });
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Bounds', statement: 'Check both cases.' }, p.context);
  const batch = await f.service.invokeObjective('team', { action: 'assign', objectiveId, researchers: people }, p.context);
  assert.deepEqual(batch.researchers.map(r => r.state), ['started', 'started']);
  if (pending) f.research.stopProjectWorker = async (projectId, runId, options) => {
    f.calls.stops.push({ projectId, runId, options });
    return structuredClone(f.jobs.get(runId));
  };
  const stopped = await goal('stop');
  assert.deepEqual(stopped.workerStop, { state: 'requested', generation: 2, cleanupPending: pending });
  const { workerStopScope } = await readControl(f, p);
  assert.equal(workerStopScope.generation, stopped.workerStop.generation);
  assert.deepEqual(workerStopScope.targets.map(t => t.runId).sort(), [...f.jobs.keys()].sort());
  for (const row of f.jobs.values()) Object.assign(row, { state: 'stopped', coordinatorActive: false, pendingMutationCount: 0, unsettledMutation: false });
  await goal('resume'); await settledGoal(goal);
  const paused = await goal('pause');
  assert.equal(paused.generation, 4);
  assert.equal(paused.workerStopReconciliation.state, 'settled');
  if (historical) {
    await f.service.dispose(); await f.open();
  }
  return { f, p, goal, initial, stopped, workerStopScope };
}

for (const [historical, pending, newMain] of [[true, true, true], [true, false, false], [false, true, false], [false, false, true]]) {
  test(`Main handoff stop scope: historical=${historical} pending=${pending} newMain=${newMain}`, async t => {
    const { f, p, goal, initial, stopped, workerStopScope } = await pausedAfterWorkerStop(t, { pending, historical });
    const before = await goal('status');
    assert.equal(Object.hasOwn(before, 'main'), false);
    assert.equal(before.state, 'paused');
    assert.equal(before.workerStopReconciliation.state, 'settled');
    const resumed = await goal('resume', { newMain });
    assert.equal(resumed.state, 'active');
    assert.equal(resumed.generation, 5);
    assert.equal(resumed.goalId, initial.goalId);
    assert.equal((await readProject(f, p.projectId)).main.sessionId !== p.main.sessionId, newMain);
    assert.equal(f.calls.sessions.length, newMain ? 2 : 1);
    assert.deepEqual(resumed.workerStop, stopped.workerStop);
    assert.deepEqual((await readControl(f, p)).workerStopScope, workerStopScope);
    assert.deepEqual(resumed.workerStopReconciliation.targets.map(row => row.state), ['settled', 'settled']);
    assert.equal((await f.service.status(p.projectId, origin)).researchMode, 'focused');
  });
}

test('Main handoff does not enumerate unrelated Host tasks to resume a historical Goal', async t => {
  const { f, p, goal } = await pausedAfterWorkerStop(t);
  const list = t.mock.fn(async () => []);
  f.sdk.tasks.list = list;
  const resumed = await goal('resume', { newMain: true });
  assert.equal(list.mock.callCount(), 0);
  assert.equal(resumed.state, 'active');
  assert.notEqual((await readProject(f, p.projectId)).main.sessionId, p.main.sessionId);
  assert.equal((await settledGoal(goal)).mainHandoff.wakeState, 'accepted');
});

async function interruptedHandoff(t) {
  const setup = await pausedAfterWorkerStop(t);
  const { f, p, goal, workerStopScope } = setup;
  const target = workerStopScope.targets[1], row = f.jobs.get(target.runId);
  // The first Worker check must pass. Invalidate its evidence during Host
  // session creation, between that check and Goal activation.
  const create = f.sdk.sessions.create;
  f.sdk.sessions.create = async input => {
    const session = await create(input);
    row.pendingMutationCount = 1;
    return session;
  };
  await assert.rejects(goal('resume', { newMain: true }), { code: 'PROJECT_WORKER_UNSETTLED' });
  const current = await goal('status');
  assert.equal(current.generation, 4); assert.equal(current.state, 'paused');
  assert.equal(current.mainHandoff.state, 'committed');
  const control = await readControl(f, p), candidate = (await readProject(f, p.projectId)).main;
  assert.equal(control.main.sessionId, p.main.sessionId);
  assert.notEqual(candidate.sessionId, p.main.sessionId);
  assert.equal(current.mainHandoff.wakeState, 'not-sent');
  assert.deepEqual(current.workerStopReconciliation.targets[1], { runId: target.runId, complete: true,
    state: 'pending', reasons: ['WORKER_STOP_RUN_PENDING'] });
  assert.equal(f.calls.sends.filter(input => input.sessionId === candidate.sessionId).length, 0);
  return { ...setup, row, current, candidate };
}

test('Main handoff committed before recovery resumes once on the saved binding, retaining the receipt and discarding the legacy budget', async t => {
  const { f, p, goal, initial, stopped, row, current, candidate, workerStopScope } = await interruptedHandoff(t);
  await assert.rejects(goal('resume', { newMain: true }), { code: 'PROJECT_MAIN_HANDOFF_PENDING' });
  await f.service.dispose();
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json');
  const saved = JSON.parse(await fs.readFile(file));
  saved.mainRebind.previousSessionId = 'other-project-snapshot'; // Not the previous Goal binding.
  await fs.writeFile(file, JSON.stringify(saved));
  const control = path.join(f.dataDir, 'research/main-controls', `${p.projectId}.json`);
  const prior = JSON.parse(await fs.readFile(control)); prior.continuationBudget = { limit: 4, reserved: 2 };
  await fs.writeFile(control, JSON.stringify(prior));
  row.pendingMutationCount = 0; await f.open();
  const before = await fileSnapshot(f.dataDir), contexts = f.calls.contexts.length;
  const status = await goal('status');
  assert.deepEqual(status.mainHandoff, current.mainHandoff);
  assert.equal(status.workerStopReconciliation.state, 'settled');
  assert.equal(f.calls.contexts.length, contexts); assert.deepEqual(await fileSnapshot(f.dataDir), before);
  await assert.rejects(goal('resume', { newMain: true }), { code: 'PROJECT_MAIN_HANDOFF_PENDING' });
  const resumed = await goal('resume');
  assert.equal(resumed.goalId, initial.goalId); assert.equal(resumed.generation, 5);
  assert.equal((await readControl(f, p)).main.sessionId, candidate.sessionId);
  assert.equal(resumed.mainHandoff.state, 'aligned'); assert.equal(resumed.mainHandoff.wakeState, 'pending');
  const active = await settledGoal(goal);
  assert.equal(active.state, 'active'); assert.equal(active.mainHandoff.wakeState, 'accepted');
  const confirmed = await readControl(f, p);
  assert.equal(confirmed.handoffWake.sendId, confirmed.send.id);
  assert.equal(Object.hasOwn(confirmed, 'continuationBudget'), false);
  assert.deepEqual(active.workerStop, stopped.workerStop); assert.deepEqual((await readControl(f, p)).workerStopScope, workerStopScope);
  assert.equal(f.calls.sessions.length, 2);
  assert.equal(f.calls.sends.filter(input => input.sessionId === candidate.sessionId).length, 1);
  const replacement = { ...p.context, sessionPath: candidate.sessionPath };
  assert.equal((await f.service.invokeObjective('goal', { action: 'status' }, replacement)).goalId, initial.goalId);
  for (const caller of [p.context, origin]) {
    await assert.rejects(f.service.invokeObjective('goal', { action: 'complete', factIds: ['a'.repeat(16)] }, caller), { code: 'PROJECT_MAIN_DENIED' });
    await assert.rejects(f.service.invokeObjective('team', { action: 'status' }, caller), { code: 'PROJECT_MAIN_DENIED' });
  }
  assert.equal((await goal('status')).state, 'active');
  const project = await f.service.status(p.projectId, origin);
  assert.equal(project.researchMode, 'focused');
  assert.deepEqual(project.researchers.map(r => r.romanName).sort(), ['Iris', 'Rowan']);
});

test('Main handoff refuses missing or conflicting links before any tool sync, substitution or creation', async t => {
  const { f, p, goal, row } = await interruptedHandoff(t);
  await f.service.dispose(); row.pendingMutationCount = 0;
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json');
  const control = path.join(f.dataDir, 'research/main-controls', `${p.projectId}.json`);
  const project = JSON.parse(await fs.readFile(file)), prior = JSON.parse(await fs.readFile(control));
  for (const reason of ['mainHandoff', 'goalId', 'previousSessionId', 'sessionId', 'agentId', 'cwd', 'kind']) {
    const bad = structuredClone(project), old = structuredClone(prior);
    if (reason === 'mainHandoff') delete bad.mainHandoff;
    else if (Object.hasOwn(bad.mainHandoff, reason)) bad.mainHandoff[reason] = 'wrong';
    else old.main[reason] = 'wrong';
    await fs.writeFile(file, JSON.stringify(bad)); await fs.writeFile(control, JSON.stringify(old)); await f.open();
    const before = await fileSnapshot(f.dataDir), status = await goal('status');
    assert.equal(status.mainHandoff.state, 'mismatch'); assert.equal(Object.hasOwn(status.mainHandoff, 'reason'), false);
    assert.equal(status.workerStopReconciliation.state, 'unknown');
    for (const newMain of [false, true]) await assert.rejects(goal('resume', { newMain }), { code: 'MAIN_CONTROL_BINDING_MISMATCH' });
    assert.equal(f.calls.sessions.length, 2); assert.deepEqual(await fileSnapshot(f.dataDir), before);
    await f.service.dispose();
  }
});

test('Main handoff cannot repair an incomplete or wrongly attributed historical stop target', async t => {
  const { f, p, goal, row } = await interruptedHandoff(t);
  await f.service.dispose(); row.pendingMutationCount = 0;
  const file = path.join(f.dataDir, 'research/main-controls', `${p.projectId}.json`);
  const prior = JSON.parse(await fs.readFile(file));
  for (const reason of ['WORKER_STOP_UNBOUND_SCOPE', 'WORKER_STOP_SCOPE_INCOMPLETE', 'WORKER_STOP_OWNER_MISMATCH']) {
    const bad = structuredClone(prior), scope = bad.workerStopScope;
    if (reason === 'WORKER_STOP_UNBOUND_SCOPE') scope.generation = bad.generation;
    if (reason === 'WORKER_STOP_SCOPE_INCOMPLETE') scope.targets[1].complete = false;
    if (reason === 'WORKER_STOP_OWNER_MISMATCH') [scope.targets[0].runId, scope.targets[1].runId] = [scope.targets[1].runId, scope.targets[0].runId];
    const bytes = JSON.stringify(bad); await fs.writeFile(file, bytes); await f.open();
    await assert.rejects(goal('resume'), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
    const status = await goal('status');
    assert.equal(status.mainHandoff.state, 'committed'); assert.deepEqual(status.workerStopReconciliation.reasons, [reason]);
    assert.equal(await fs.readFile(file, 'utf8'), bytes); await f.service.dispose();
  }
});

test('Main handoff never exposes a staged candidate if the Project commit fails', async t => {
  const { f, p, goal } = await pausedAfterWorkerStop(t);
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json');
  const consent = async () => JSON.parse(await fs.readFile(file)).workspaceFollow, prior = await consent();
  assert.equal(prior.enabled, true);
  const open = fs.open, entered = defer(), release = defer();
  const mock = t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).startsWith(file + '.') && String(args[0]).endsWith('.tmp')) {
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async bytes => {
        const staged = JSON.parse(bytes);
        if (staged.mainRebind?.state !== 'bound') return write(bytes);
        entered.resolve(staged.workspaceFollow); await release.promise; throw Object.assign(new Error('commit interrupted'), { code: 'EIO' });
      };
    }
    return handle;
  });
  syncBuiltinESMExports();
  const switching = goal('resume', { newMain: true });
  try {
    const staged = await Promise.race([entered.promise, switching.then(() => assert.fail('missing staged commit'))]);
    assert.notEqual(staged.binding, prior.binding);
    assert.deepEqual(await consent(), prior);
    assert.equal((await readProject(f, p.projectId)).main.sessionId, p.main.sessionId);
    const status = await goal('status');
    assert.equal(status.mainHandoff.state, 'unconfirmed'); assert.equal(Object.hasOwn(status.mainHandoff, 'candidateSessionId'), false);
    await assert.rejects(goal('resume'), { code: 'PROJECT_CONTROL_BUSY' });
    await assert.rejects(goal('resume', { newMain: true }), { code: 'PROJECT_CONTROL_BUSY' });
  } finally {
    release.resolve(); await assert.rejects(switching, { code: 'EIO' }); mock.mock.restore(); syncBuiltinESMExports();
  }
  assert.deepEqual(await consent(), prior);
  await f.service.dispose(); await f.open();
  assert.equal((await readProject(f, p.projectId)).main.sessionId, p.main.sessionId);
  await assert.rejects(goal('resume'), { code: 'PROJECT_MAIN_REBIND_UNCONFIRMED' });
  const stagedId = (await readProject(f, p.projectId)).mainRebind.candidate.sessionId;
  assert.equal(f.calls.sends.some(input => input.sessionId === stagedId), false);
  const retry = await goal('resume', { newMain: true });
  assert.equal(retry.state, 'active');
  assert.equal((await settledGoal(goal)).mainHandoff.wakeState, 'accepted');
  assert.notEqual((await readProject(f, p.projectId)).main.sessionId, stagedId);
  assert.equal(f.calls.sessions.length, 3);
});

test('Main handoff failed creation of unknown outcome cannot publish a candidate or repeat after restart', async t => {
  const { f, goal, p } = await pausedAfterWorkerStop(t);
  f.behavior.createError = true;
  await assert.rejects(goal('resume', { newMain: true }), { code: 'HOST_CREATE_UNKNOWN' });
  f.behavior.createError = false; await f.service.dispose(); await f.open();
  assert.equal((await readProject(f, p.projectId)).main.sessionId, p.main.sessionId);
  const status = await goal('status'); assert.equal(status.mainHandoff.state, 'unconfirmed');
  assert.equal(Object.hasOwn(status.mainHandoff, 'candidateSessionId'), false);
  for (const newMain of [false, true]) await assert.rejects(goal('resume', { newMain }), { code: 'PROJECT_MAIN_REBIND_UNCONFIRMED' });
  assert.equal(f.calls.sessions.length, 2);
});

test('Main handoff interrupted after Goal save but before wake continues on the same Main', async t => {
  const { f, goal, p } = await pausedAfterWorkerStop(t);
  const subscribe = f.sdk.bus.subscribe;
  f.sdk.bus.subscribe = async () => { throw Object.assign(new Error('subscription rejected'), { code: 'HOST_SUBSCRIBE_FAILED' }); };
  await assert.rejects(goal('resume', { newMain: true }), { code: 'HOST_SUBSCRIBE_FAILED' });
  const blocked = await goal('status'), candidate = (await readProject(f, p.projectId)).main;
  assert.equal(blocked.state, 'blocked'); assert.equal(blocked.mainHandoff.state, 'aligned');
  assert.equal(blocked.mainHandoff.wakeState, 'not-sent');
  assert.equal(f.calls.sends.filter(row => row.sessionId === candidate.sessionId).length, 0);
  f.sdk.bus.subscribe = subscribe;
  await assert.rejects(goal('resume', { newMain: true }), { code: 'PROJECT_MAIN_HANDOFF_PENDING' });
  const resumed = await goal('resume');
  assert.equal(resumed.state, 'active');
  const control = await readControl(f, p);
  assert.equal(control.main.sessionId, candidate.sessionId); assert.equal(Object.hasOwn(control, 'continuationBudget'), false);
  assert.equal((await settledGoal(goal)).mainHandoff.wakeState, 'accepted');
  const sends = f.calls.sends.filter(row => row.sessionId === candidate.sessionId);
  assert.equal(sends.length, 1); assert.ok(sends[0].text.includes(p.projectId));
  assert.equal(f.calls.sessions.length, 2);
});

test('Main handoff unknown wake keeps its original request across restart and refuses replay', async t => {
  const { f, goal, p } = await pausedAfterWorkerStop(t);
  f.behavior.sendError = true;
  const resumed = await goal('resume', { newMain: true });
  assert.equal(resumed.state, 'active');
  // A team read spanning the transition to blocked must reject the stale decision.
  const control = await t.waitFor(async () => {
    const record = await readControl(f, p);
    assert.equal(record.handoffWake?.state, 'unknown');
    return record;
  });
  assert.equal(control.handoffWake.sendId, control.send.id);
  const blocked = await settledGoal(goal);
  assert.equal(blocked.state, 'blocked'); assert.equal(blocked.lastSend.state, 'unknown');
  assert.equal(blocked.mainHandoff.state, 'aligned'); assert.equal(blocked.mainHandoff.wakeState, 'unknown');
  f.behavior.sendError = false; await f.service.dispose(); await f.open();
  await assert.rejects(goal('resume'), { code: 'MAIN_CONTROL_SEND_UNSETTLED' });
  assert.deepEqual((await goal('status')).mainHandoff, blocked.mainHandoff);
  assert.equal(f.calls.sessions.length, 2);
  const switched = await goal('resume', { newMain: true });
  assert.equal(switched.state, 'active');
  assert.equal((await settledGoal(goal)).mainHandoff.wakeState, 'accepted');
  assert.equal(f.calls.sessions.length, 3);
  assert.equal(f.calls.sends.filter(input => input.sessionId === control.main.sessionId).length, 1);
});

test('fixture cleanup drains an in-flight context write after the setup deadline', { timeout: 15000 }, async t => {
  const entered = defer(), resume = defer(), disposed = defer();
  const mkdir = fs.mkdir, rm = fs.rm;
  let dataDir, preparing, deleting = false;
  t.mock.method(fs, 'mkdir', async (dir, ...args) => {
    if (dataDir && String(dir).startsWith(path.join(dataDir, 'context/projects') + path.sep)) {
      entered.resolve(); await resume.promise;
    }
    return mkdir(dir, ...args);
  });
  t.mock.method(fs, 'rm', (dir, ...args) => {
    if (dir === dataDir) deleting = true;
    return rm(dir, ...args);
  });
  syncBuiltinESMExports();
  const child = t.test('synthetic setup times out while preparing its own directory', async st => {
    const f = await fixture(st, { disposeHandler(key) { if (key === 'math-project-setup') disposed.resolve(); } });
    dataDir = f.dataDir;
    const prepare = f.contexts.prepare;
    f.contexts.prepare = (...args) => (preparing = prepare(...args));
    st.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const created = f.create();
      await Promise.race([entered.promise, created.then(() => assert.fail('setup returned before entering context preparation'))]);
      st.mock.timers.tick(10001);
      const p = await created;
      assert.equal(p.status.error, 'PROJECT_CONTROL_TIMEOUT'); assert.equal(p.context, null);
    } finally { st.mock.timers.reset(); }
  });
  let premature;
  try {
    await Promise.race([disposed.promise, child]);
    await admissionsTurn();
    premature = deleting;
  } finally {
    resume.resolve();
    await Promise.allSettled([child, preparing]);
    t.mock.restoreAll(); syncBuiltinESMExports();
  }
  assert.equal(premature, false, 'fixture removed its directory while context preparation was still writing');
  assert.equal(deleting, true);
});

const setupHandler = f => f.handlers.get('math-project-setup');
const setupFile = (f, q) => path.join(f.dataDir, 'research/projects', q.projectId, 'project.json');
const setupRecord = (f, q) => fs.readFile(setupFile(f, q));
function gateSetupSave(t, f, q, match) {
  const entered = defer(), resume = defer(), rename = fs.rename;
  let gated = false;
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    if (to !== setupFile(f, q) || gated || !match(JSON.parse(await fs.readFile(from)))) return rename(from, to);
    gated = true; await rename(from, to); entered.resolve(); await resume.promise;
  });
  syncBuiltinESMExports();
  return { entered: entered.promise, resume: resume.resolve, restore() { mock.mock.restore(); syncBuiltinESMExports(); } };
}
const queueSetup = f => f.service.create({ startGoal: false, problem: 'Opaque setup abort fixture.' }, origin);
function dispatchSetup(f, q) {
  const schedule = [...f.schedules.values()].find(row => row.payload.projectId === q.projectId);
  return setupHandler(f).run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: schedule.payload });
}
function observeSetupSettlementAfterAbort(f, q) {
  const reached = defer(), get = f.sdk.tasks.get;
  let reads = 0;
  f.sdk.tasks.get = (...args) => {
    if (args[0] === q.taskId && ++reads === 2) reached.resolve(); // Abort reads first; settlement reads second.
    return get(...args);
  };
  return reached.promise;
}
async function ignoreSetupAbort(f, q, handler = setupHandler(f)) {
  const before = await setupRecord(f, q), task = structuredClone(f.tasks.get(q.taskId));
  const result = await handler.abort(q.taskId);
  assert.deepEqual(await setupRecord(f, q), before, 'ignored abort rewrote project bytes or revision');
  assert.deepEqual(f.tasks.get(q.taskId), task, 'ignored abort changed Host task');
  assert.deepEqual(result, { status: 'ignored' });
}

test('Project setup abort ignores archived ready and queued records, even with a live-looking Host task', async t => {
  const f = await fixture(t), { queued: q } = await f.create(), pending = await queueSetup(f);
  const pendingBytes = await setupRecord(f, pending);
  const handler = setupHandler(f);
  await f.service.dispose();
  // Model a prior process that expired before clearing its queued record. Keep
  // the real ready history and its settled data as a separate negative control.
  await fs.writeFile(setupFile(f, pending), pendingBytes);
  f.tasks.get(pending.taskId).status = 'pending';
  await f.open();
  const current = await queueSetup(f), before = await fileSnapshot(f.dataDir), currentTask = structuredClone(f.tasks.get(current.taskId));
  await ignoreSetupAbort(f, q);
  await ignoreSetupAbort(f, pending);
  await ignoreSetupAbort(f, q, handler);
  assert.deepEqual(await setupHandler(f).abort('unknown-task'), { status: 'ignored' });
  assert.deepEqual(await fileSnapshot(f.dataDir), before);
  assert.deepEqual(f.tasks.get(current.taskId), currentTask);
  assert.deepEqual(f.calls.starts, []); assert.deepEqual(f.calls.core, []);
});

test('Project setup abort cancels one live queued setup and ignores duplicate and stale schedule delivery', async t => {
  const f = await fixture(t), q = await queueSetup(f), before = JSON.parse(await setupRecord(f, q));
  const results = await Promise.all([setupHandler(f).abort(q.taskId), setupHandler(f).abort(q.taskId)]);
  assert.equal(results.filter(row => row.status === 'stopping-setup-only').length, 1);
  assert.equal(results.filter(row => row.status === 'ignored').length, 1);
  const after = JSON.parse(await setupRecord(f, q));
  assert.equal(after.revision, before.revision + 1);
  assert.equal(after.state, 'unconfirmed'); assert.equal(after.error, 'PROJECT_SETUP_CANCELLED');
  await ignoreSetupAbort(f, q);
  assert.deepEqual(await dispatchSetup(f, q), { status: 'ignored' });
  assert.deepEqual(f.calls.sessions, []); assert.deepEqual(f.calls.sends, []);
});

test('Project setup abort cancels a still-preparing setup without starting main or double-writing on repeated abort', async t => {
  const f = await fixture(t), q = await queueSetup(f);
  const entered = defer(), resume = defer(), finished = defer(), prepare = f.contexts.prepare;
  f.completions.set(q.projectId, finished);
  f.contexts.prepare = async (...args) => { entered.resolve(); await resume.promise; return prepare(...args); };
  assert.equal((await dispatchSetup(f, q)).status, 'started');
  try {
    await entered.promise;
    const before = JSON.parse(await setupRecord(f, q)); assert.equal(before.state, 'preparing');
    assert.deepEqual(await setupHandler(f).abort(q.taskId), { status: 'stopping-setup-only' });
    assert.equal(JSON.parse(await setupRecord(f, q)).revision, before.revision + 1);
    await ignoreSetupAbort(f, q);
  } finally { resume.resolve(); await finished.promise; await f.service.dispose(); }
  const after = JSON.parse(await setupRecord(f, q));
  assert.equal(after.state, 'unconfirmed'); assert.equal(after.error, 'PROJECT_SETUP_CANCELLED');
  assert.equal(after.taskSettlement, 'confirmed');
  assert.deepEqual(f.calls.sessions, []); assert.deepEqual(f.calls.sends, []);
});

test('Project setup abort ignores completed and failed Host tasks while the local record is still preparing', async t => {
  const f = await fixture(t), q = await queueSetup(f);
  const entered = defer(), resume = defer(), finished = defer(), prepare = f.contexts.prepare;
  f.completions.set(q.projectId, finished);
  f.contexts.prepare = async (...args) => { entered.resolve(); await resume.promise; return prepare(...args); };
  assert.equal((await dispatchSetup(f, q)).status, 'started');
  try {
    await entered.promise;
    assert.equal(JSON.parse(await setupRecord(f, q)).state, 'preparing');
    for (const status of ['completed', 'failed']) {
      f.tasks.get(q.taskId).status = status;
      await ignoreSetupAbort(f, q);
    }
  } finally { f.tasks.get(q.taskId).status = 'pending'; resume.resolve(); await finished.promise; }
});

for (const status of ['canceled', 'aborted']) test(`Project setup abort honors Host-first ${status} before contexts.prepare`, { timeout: 5000 }, async t => {
  const f = await fixture(t), q = await queueSetup(f);
  const gate = gateSetupSave(t, f, q, meta => meta.state === 'preparing');
  const prepare = f.contexts.prepare;
  let prepares = 0;
  f.contexts.prepare = (...args) => { prepares++; return prepare(...args); };
  try {
    assert.equal((await dispatchSetup(f, q)).status, 'started');
    await gate.entered;
    f.tasks.get(q.taskId).status = status;
    const settling = observeSetupSettlementAfterAbort(f, q);
    const abort = setupHandler(f).abort(q.taskId);
    // Cancel and its write queue must be able to advance after releasing the save.
    gate.resume();
    assert.deepEqual(await abort, { status: 'stopping-setup-only' });
    await settling;
  } finally { gate.resume(); try { await f.service.dispose(); } finally { gate.restore(); } }
  const meta = JSON.parse(await setupRecord(f, q));
  assert.equal(prepares, 0); assert.deepEqual(f.calls.sessions, []); assert.deepEqual(f.calls.sends, []);
  assert.equal(meta.state, 'unconfirmed'); assert.equal(meta.error, 'PROJECT_SETUP_CANCELLED');
  assert.equal(f.tasks.get(q.taskId).status, status);
});

test('Project setup abort blocks new session mutations after an in-flight main readback', { timeout: 5000 }, async t => {
  const f = await fixture(t), q = await queueSetup(f);
  const reading = defer(), reply = defer(), context = f.sdk.sessions.context, select = f.sdk.sessions.setActiveTools;
  let selections = 0;
  f.sdk.sessions.context = async (...args) => { reading.resolve(); await reply.promise; return context(...args); };
  f.sdk.sessions.setActiveTools = (...args) => { selections++; return select(...args); };
  try {
    assert.equal((await dispatchSetup(f, q)).status, 'started');
    await reading.promise;
    assert.equal(f.calls.sessions.length, 1);
    f.tasks.get(q.taskId).status = 'aborted';
    const settling = observeSetupSettlementAfterAbort(f, q);
    assert.deepEqual(await setupHandler(f).abort(q.taskId), { status: 'stopping-setup-only' });
    reply.resolve(); await settling;
    assert.equal(selections, 0);
  } finally { reply.resolve(); await f.service.dispose(); }
  const meta = JSON.parse(await setupRecord(f, q));
  assert.equal(meta.main.sessionId, 'main-1'); assert.equal(meta.error, 'PROJECT_SETUP_CANCELLED');
  assert.deepEqual(f.calls.sends, []);
});

test('Project setup abort fences startup dispatch while a Host receipt is pending on a ready project', { timeout: 5000 }, async t => {
  const f = await fixture(t, { directorAccess }), q = await f.service.create(automatic, origin);
  const gate = gateSetupSave(t, f, q, meta => meta.state === 'ready' && meta.startup.state === 'pending');
  const requested = defer(), reply = defer(), get = f.sdk.tasks.get;
  try {
    assert.equal((await dispatchSetup(f, q)).status, 'started');
    await gate.entered;
    assert.equal(f.calls.sessions.length, 1);
    f.tasks.get(q.taskId).status = 'aborted';
    f.sdk.tasks.get = async (...args) => { requested.resolve(); await reply.promise; return get(...args); };
    const abort = setupHandler(f).abort(q.taskId);
    assert.equal(await Promise.race([requested.promise.then(() => 'requested'), abort.then(() => 'finished')]), 'requested');
    gate.resume(); await admissionsTurn();
    assert.deepEqual(f.calls.sends, [], 'startup must not pass an in-flight abort check');
    reply.resolve();
    assert.deepEqual(await abort, { status: 'stopping-setup-only' });
  } finally { reply.resolve(); gate.resume(); try { await f.service.dispose(); } finally { gate.restore(); } }
  const meta = JSON.parse(await setupRecord(f, q));
  assert.equal(meta.state, 'ready'); assert.equal(meta.startup.state, 'not-sent');
  assert.equal(meta.error, 'PROJECT_SETUP_CANCELLED'); assert.equal(f.tasks.get(q.taskId).status, 'aborted');
  assert.deepEqual(f.calls.sends, []);
});

test('Project setup abort is ignored after dispatch and a late kickoff receipt preserves a pause', async t => {
  const f = await fixture(t, { directorAccess }), q = await f.service.create(automatic, origin);
  const sending = defer(), sent = defer(), settling = defer(), settled = defer(), finished = defer();
  const send = f.sdk.sessions.send, complete = f.sdk.tasks.complete;
  f.completions.set(q.projectId, finished);
  f.sdk.sessions.send = async (...args) => { const receipt = await send(...args); sending.resolve(); await sent.promise; return receipt; };
  f.sdk.tasks.complete = async (...args) => { settling.resolve(); await settled.promise; return complete(...args); };
  assert.equal((await dispatchSetup(f, q)).status, 'started');
  try {
    await sending.promise;
    assert.equal(JSON.parse(await setupRecord(f, q)).state, 'ready');
    await ignoreSetupAbort(f, q);
    await f.service.goal('pause', { projectId: q.projectId }, origin);
    sent.resolve(); await settling.promise;
    assert.equal(JSON.parse(await setupRecord(f, q)).startup.state, 'accepted');
    assert.equal((await f.service.goal('status', { projectId: q.projectId }, origin)).state, 'paused');
    await ignoreSetupAbort(f, q);
  } finally { sent.resolve(); settled.resolve(); await finished.promise; await f.service.dispose(); }
  const meta = JSON.parse(await setupRecord(f, q));
  assert.equal(meta.error, null); assert.equal(meta.taskSettlement, 'confirmed');
  assert.equal(f.calls.sends.length, 1); assert.equal(f.tasks.get(q.taskId).status, 'completed');
});

test('Project setup abort stops trusting a pending task read when disposal starts', async t => {
  const f = await fixture(t), q = await queueSetup(f), handler = setupHandler(f);
  const requested = defer(), reply = defer(), get = f.sdk.tasks.get;
  f.sdk.tasks.get = async (...args) => {
    const pending = await get(...args);
    if (args[0] === q.taskId) { requested.resolve(); await reply.promise; }
    return pending;
  };
  const before = await setupRecord(f, q);
  const abort = handler.abort(q.taskId);
  try {
    // The abort must be waiting on a Host receipt, not already writing.
    assert.equal(await Promise.race([requested.promise.then(() => 'requested'), abort.then(() => 'finished')]), 'requested');
    assert.deepEqual(await setupRecord(f, q), before);
    const disposing = f.service.dispose();
    reply.resolve();
    assert.deepEqual(await abort, { status: 'ignored' });
    await disposing;
    await ignoreSetupAbort(f, q, handler);
    assert.notEqual(JSON.parse(await setupRecord(f, q)).error, 'PROJECT_SETUP_CANCELLED');
  } finally { reply.resolve(); await abort.catch(() => {}); }
});

test('default helper confirms configured model through context despite empty disk model projections', async t => {
  const f = await fixture(t, { directorAccess }), p = await f.create(automatic), sessionId = p.main.sessionId;
  assert.equal(p.status.state, 'ready'); assert.equal(p.status.startup.state, 'accepted');
  assert.deepEqual(f.calls.contexts, [{ sessionId }]); assert.equal(f.calls.sends.length, 1);
  assert.equal(p.main.modelReadback.source, 'sessions.context');
  assert.equal(p.main.modelReadback.configurationConfirmed, true);
  assert.deepEqual(p.main.modelReadback.model, { id: 'fixture-model', provider: 'fixture-provider' });
  const get = (await f.sdk.sessions.get({ sessionId })).session;
  const list = (await f.sdk.sessions.list({ scope: 'own', lifecycle: 'all', ownerPluginId: APP, agentId: p.main.agentId })).sessions.find(row => row.sessionId === sessionId);
  for (const row of [get, list]) { assert.equal(row.modelId, null); assert.equal(Object.hasOwn(row, 'modelProvider'), false); }
  for (const side of ['get', 'list']) {
    assert.equal(p.main.modelProjection[side].modelId.state, 'null');
    assert.equal(p.main.modelProjection[side].modelProvider.state, 'missing');
  }
  for (const id of ['unknown-session', 'creator-stable']) await assert.rejects(f.sdk.sessions.context({ sessionId: id }), { code: 'SESSION_ACCESS_DENIED' });
});

test('context readback failure keeps setup failed with readable code and no startup send', async t => {
  const f = await fixture(t, { contextError: true }), p = await f.create();
  assert.equal(p.status.state, 'unconfirmed'); assert.equal(p.main.state, 'unconfirmed');
  assert.equal(p.main.failurePhase, 'model-readback'); assert.equal(p.main.modelReadback.state, 'failed');
  assert.equal(p.status.error, 'HOST_CONTEXT_FAILED'); assert.equal(p.status.startup.state, 'not-sent');
  assert.equal(f.calls.contexts.length, 1); assert.equal(f.calls.sends.length, 0);
  assert.equal(f.tasks.get(p.queued.taskId).error, 'Project setup failed: HOST_CONTEXT_FAILED.');
});

for (const missingNative of ['web_search', 'web_fetch']) test(`Objective Main setup refuses missing ${missingNative} without a kickoff`, async t => {
  const f = await fixture(t, { missingNative, directorAccess }), p = await f.create(automatic);
  assert.equal(p.status.state, 'unconfirmed'); assert.equal(p.main.state, 'unconfirmed'); assert.equal(p.main.createState, 'confirmed');
  assert.equal(p.main.failurePhase, 'tool-selection'); assert.equal(p.status.error, 'APP_HOST_ERROR'); assert.equal(p.status.startup.state, 'not-sent');
  assert.equal(p.main.sessionId, 'main-1'); assert.equal(f.calls.sends.length + f.calls.starts.length + f.calls.core.length, 0);
  assert.equal(f.tasks.get(p.queued.taskId).status, 'failed');
  assert.equal((await readProject(f, p.projectId)).scheduleCleanup.state, 'confirmed');
});
test('failed home setup keeps diagnostic identity, never deletes or aborts, and displays a readable failure code', async t => {
  const f = await fixture(t, { toolSelectionError: true }), p = await f.create();
  assert.equal(p.main.sessionId, 'main-1'); assert.equal(p.main.state, 'unconfirmed');
  assert.equal(p.main.failurePhase, 'tool-selection'); assert.equal(p.status.state, 'unconfirmed');
  const task = f.tasks.get(p.queued.taskId);
  assert.equal(task.status, 'failed'); assert.equal(task.error, 'Project setup failed: HOST_TOOL_SELECTION_FAILED.');
  assert.ok(!task.error.includes('[object Object]')); assert.ok(!task.error.includes('private fixture text'));
  assert.equal(f.calls.sends.length, 0);
  await f.service.dispose(); f.host.delete(p.main.sessionPath); await f.open();
  const recorded = await readProject(f, p.projectId);
  assert.equal(Object.hasOwn(await f.service.status(p.projectId, origin), 'main'), false);
  assert.equal(recorded.main.sessionId, 'main-1'); assert.equal(recorded.main.state, 'unconfirmed');
  assert.equal(recorded.main.failurePhase, 'tool-selection'); // A recorded locator is not evidence of continued liveness.
  assert.equal(f.calls.sessions.length, 1); assert.equal(f.calls.sends.length, 0);
});

function observeSetupWrites(t, f) {
  const writes = [];
  for (const name of ['complete', 'fail', 'cancel']) {
    const write = f.sdk.tasks[name];
    t.mock.method(f.sdk.tasks, name, (id, ...args) => {
      writes.push({ id, name });
      return write(id, ...args);
    });
  }
  return taskId => writes.filter(w => w.id === taskId).map(w => w.name);
}

for (const startup of ['skipped', 'accepted']) test(`pending setup receipt after ${startup} startup is not rewritten on exit`, async t => {
  const f = await fixture(t, { directorAccess, completeUnconfirmed: true }), writes = observeSetupWrites(t, f);
  const p = await f.create(startup === 'accepted' ? automatic : undefined), task = f.tasks.get(p.queued.taskId);
  assert.equal(p.status.error, null); assert.equal(p.status.startup.state, startup);
  assert.equal(task.status, 'pending');
  const disposed = await f.service.dispose();
  assert.deepEqual(writes(p.queued.taskId), ['complete']);
  assert.equal(task.status, 'pending'); assert.equal(disposed.cleanupPending, true);
  assert.equal((await readProject(f, p.projectId)).taskSettlement, 'unknown');
  assert.equal(f.calls.sends.length, startup === 'accepted' ? 1 : 0);
});

for (const startup of ['skipped', 'accepted']) test(`setup receipt: a failed local commit after ${startup} startup cannot fail the task`, async t => {
  const f = await fixture(t, { directorAccess });
  const q = startup === 'accepted' ? await f.service.create(automatic, origin) : await queueSetup(f);
  const writes = observeSetupWrites(t, f), { rename } = fs;
  let failed = false;
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    if (!failed && to === setupFile(f, q)) {
      const meta = JSON.parse(await fs.readFile(from));
      if (startup === 'accepted' ? meta.startup.state !== 'accepted' : meta.taskSettlement !== 'confirmed') return rename(from, to);
      failed = true;
      throw Object.assign(new Error('settlement write failed'), { code: 'EIO' });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await dispatchSetup(f, q);
    await t.waitFor(() => assert.equal(failed, true));
    await f.service.dispose();
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
  const saved = await readProject(f, q.projectId);
  assert.equal(saved.state, 'ready');
  assert.equal(saved.startup.state, startup);
  assert.equal(saved.error, null);
  assert.equal(f.tasks.get(q.taskId).status, 'completed');
  await f.open();
  await f.service.dashboardFollow({ projectId: q.projectId }, origin);
  assert.equal((await readProject(f, q.projectId)).taskSettlement, 'confirmed');
  assert.deepEqual(writes(q.taskId), ['complete']);
  assert.equal(f.calls.sends.length, startup === 'accepted' ? 1 : 0);
});

test('setup receipt: a failed preflight permits one first completion after restart, even with concurrent requests', async t => {
  const f = await fixture(t, { directorAccess, recoveryIdle: true }), q = await f.service.create(automatic, origin);
  const { projectId, taskId } = q, writes = observeSetupWrites(t, f), { get } = f.sdk.tasks;
  const task = f.tasks.get(taskId);
  let offline = true;
  f.sdk.tasks.get = async id => {
    if (id === taskId && f.calls.sends.length && offline) throw new Error('Host unavailable before completion');
    return get(id);
  };
  await dispatchSetup(f, q);
  await t.waitFor(async () => assert.ok((await readProject(f, projectId)).taskError));
  offline = false;
  assert.equal((await f.service.dispose()).cleanupPending, true);
  assert.deepEqual(writes(taskId), []);
  await f.open();
  await f.service.goal('pause', { projectId }, origin);
  const follow = () => f.service.dashboardFollow({ projectId }, origin);
  const original = task.parentSessionId;
  task.parentSessionId = 'another-creator';
  await assert.rejects(follow(), { code: 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE' });
  assert.deepEqual(writes(taskId), []);
  task.parentSessionId = original;
  const caller = f.host.get(origin.sessionPath);
  f.sdk.tasks.get = async id => {
    if (id === taskId) f.host.delete(origin.sessionPath);
    return get(id);
  };
  await assert.rejects(follow(), { code: 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE' });
  assert.deepEqual(writes(taskId), []);
  f.host.set(origin.sessionPath, caller);
  f.sdk.tasks.get = get;
  const resume = () => f.service.goal('resume', { projectId }, origin);
  const results = await Promise.allSettled([resume(), resume()]);
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value.state === 'active').length, 1);
  assert.equal(task.status, 'completed');
  assert.equal(task.result.startup, 'accepted');
  assert.deepEqual(await follow(), { projectId, enabled: true });
  assert.equal(f.calls.sends.filter(send => send.text === f.calls.sends[0].text).length, 1);
  assert.deepEqual(writes(taskId), ['complete']);
});

test('lost setup receipt: newMain retries only against the original completed task after manual startup', async t => {
  const f = await fixture(t, { recoveryIdle: true }), q = await queueSetup(f);
  const { projectId, taskId } = q, { get, complete } = f.sdk.tasks;
  const goal = (action, args) => f.service.goal(action, { projectId, ...args }, origin);
  let offline = false;
  f.sdk.tasks.complete = async (id, result) => {
    const receipt = await complete(id, result);
    if (id !== taskId) return receipt;
    offline = true;
    throw new Error('lost setup completion reply');
  };
  f.sdk.tasks.get = async id => {
    if (id === taskId && offline) throw new Error('setup lookup unavailable');
    return get(id);
  };
  const writes = observeSetupWrites(t, f);
  assert.equal((await dispatchSetup(f, q)).status, 'started');
  await t.waitFor(async () => assert.equal((await readProject(f, projectId)).taskSettlement, 'unknown'));
  const original = await get(taskId);
  assert.equal(original.status, 'completed'); assert.equal(original.result.startup, 'skipped');
  assert.equal(f.calls.sends.length, 0);
  await authorizeTeam(f.service, projectId);
  const { goalId } = await goal('start', { authorized: true });
  assert.equal((await settledGoal(goal)).lastSend.state, 'accepted');
  assert.equal((await f.service.dispose()).cleanupPending, true);
  const before = await readProject(f, projectId);
  assert.equal(before.startup.state, 'accepted'); assert.equal(before.taskSettlement, 'unknown');
  offline = false;
  await f.open();
  for (const patch of [
    { status: 'pending' }, { parentSessionId: 'different-creator' }, { handlerKey: 'other' },
    { metadata: { projectId: 'other' } }, { result: { ...original.result, projectId: 'other' } },
    { result: { ...original.result, startup: 'accepted' } }, { result: { ...original.result, startup: undefined } }, { result: undefined },
  ]) {
    f.tasks.set(taskId, { ...original, ...patch });
    await assert.rejects(goal('resume', { newMain: true }), `accepted mismatched receipt: ${JSON.stringify(patch)}`);
    const blocked = await readProject(f, projectId);
    assert.equal(blocked.taskSettlement, 'unknown'); assert.equal(blocked.main.sessionId, before.main.sessionId);
    assert.equal(f.calls.sessions.length, 1); assert.equal(f.calls.sends.length, 1);
    assert.deepEqual(writes(taskId), ['complete']);
  }
  f.tasks.set(taskId, original);
  const resumed = await goal('resume', { newMain: true });
  assert.equal(resumed.goalId, goalId); assert.equal(resumed.state, 'active');
  assert.equal((await settledGoal(goal)).mainHandoff.wakeState, 'accepted');
  const after = await readProject(f, projectId);
  assert.equal(after.taskSettlement, 'confirmed'); assert.ok(!after.taskError);
  assert.equal(after.startup.state, 'accepted'); assert.notEqual(after.main.sessionId, before.main.sessionId);
  assert.equal(f.calls.sessions.length, 2);
  assert.deepEqual(f.calls.sends.map(s => s.sessionId), [before.main.sessionId, after.main.sessionId]);
  assert.deepEqual(writes(taskId), ['complete']);
});

test('real project routing preserves lookup failures after a main locator moves, without legacy fallback', async t => {
  const f = await fixture(t), tools = new Map(), legacyCalls = [];
  f.sdk.tools.register = async tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name); };
  const unused = () => assert.fail('unexpected legacy control operation');
  const legacy = { run: unused, status: unused, setupStatus: unused, setToolMode: unused, result: unused, stop: unused, recordSubmissionInputRejection: unused,
    async invoke(...args) { legacyCalls.push(args); return { legacy: true }; } };
  const registration = await registerMathResearch(f.sdk, legacy, f.service); t.after(() => registration.dispose());
  const invoke = context => tools.get('search_arxiv_theorems').execute({ query: 'opaque fixture', context });
  const lookupError = Object.assign(new Error('opaque Host inventory failure'), { code: 'OWN_LOOKUP_FAILED' });
  f.behavior.ownListError = lookupError;
  const before = f.calls.lists.length;
  assert.equal((await invoke(origin)).details.legacy, true); // No project binding: no lookup dependency.
  assert.equal(f.calls.lists.length, before); assert.equal(legacyCalls.length, 1);
  delete f.behavior.ownListError;
  const p = await f.create(), moved = { ...p.context, sessionPath: '/fixture/moved-main.jsonl' };
  const row = f.host.get(p.context.sessionPath); f.host.delete(p.context.sessionPath);
  f.host.set(moved.sessionPath, { ...row, path: moved.sessionPath });
  f.behavior.ownListError = lookupError;
  await assert.rejects(f.service.handles(moved), error => error === lookupError);
  const failed = await invoke(moved);
  assert.equal(failed.isError, true); assert.equal(failed.details.error.code, 'OWN_LOOKUP_FAILED');
  assert.equal(legacyCalls.length, 1); assert.equal(f.calls.core.length, 0);
  assert.equal(await f.service.handles(p.context), true); // Cached routing never grants business authority.
  const cached = await invoke(p.context);
  assert.equal(cached.isError, true); assert.equal(cached.details.error.code, 'SESSION_ACCESS_DENIED');
  assert.equal(legacyCalls.length, 1);
  delete f.behavior.ownListError;
  const routed = await invoke(moved);
  assert.equal(routed.isError, false); assert.deepEqual(routed.details, { query: 'opaque fixture', results: [] }); assert.equal(legacyCalls.length, 1);
  assert.equal((await readProject(f, p.projectId)).main.sessionPath, moved.sessionPath);
  assert.equal((await invoke(origin)).details.legacy, true);
  const workerPath = '/fixture/private-legacy-worker.jsonl';
  f.host.set(workerPath, { ...row, sessionId: 'legacy-worker', path: workerPath, namespace: 'app', visibility: 'plugin_private' });
  assert.equal((await invoke({ callToken: 'opaque-worker', sessionPath: workerPath })).details.legacy, true);
  assert.equal(legacyCalls.length, 3);
});

for (const namespace of ['code', 'bridge', 'phone']) test(`${namespace} creator uses only current-session metadata, never history`, async t => {
  const f = await fixture(t, { creatorNamespace: namespace });
  f.sdk.sessions.history = t.mock.fn(); f.sdk.sessions.entries = t.mock.fn();
  const p = await f.create();
  assert.equal(p.status.state, 'ready');
  assert.equal(f.tasks.get(p.queued.taskId).parentSessionId, 'creator-stable');
  await f.service.list(origin);
  await f.service.result({ projectId: p.projectId }, origin); await f.service.stop({ projectId: p.projectId }, origin);
  const expected = await f.service.status(p.projectId, origin);
  const external = f.calls.gets.filter(ref => ref.scope === 'all');
  assert.ok(external.length > 0);
  for (const ref of external) assert.deepEqual(ref, { scope: 'all', sessionPath: origin.sessionPath });
  assert.equal(await f.service.handles(origin), false);

  const shifted = { ...origin, sessionPath: '/fixture/moved-creator.jsonl' };
  f.host.set(shifted.sessionPath, { ...f.host.get(origin.sessionPath), path: shifted.sessionPath });
  f.host.delete(origin.sessionPath);
  assert.deepEqual(await f.service.status(p.projectId, shifted), expected);
  await assert.rejects(f.service.status(p.projectId, { ...shifted, principal: { kind: 'app' } }), { code: 'PROJECT_OWNER_DENIED' });
  await assert.rejects(f.service.status(p.projectId, ownedRole(f, 'worker')), { code: 'PROJECT_OWNER_DENIED' });
  await assert.rejects(f.service.status(p.projectId, { sessionPath: origin.sessionPath }), { code: 'CALLER_UNBOUND' });
  assert.equal(f.sdk.sessions.history.mock.callCount(), 0); assert.equal(f.sdk.sessions.entries.mock.callCount(), 0);
});

test('another assistant can manage a project without looking up its original creator', async t => {
  const f = await fixture(t), { projectId } = await f.create();
  const caller = { sessionPath: '/fixture/other.jsonl', sessionId: 'other', callToken: 'other-token' };
  f.host.get(caller.sessionPath).ownerPluginId = 'other-app';
  f.host.delete(origin.sessionPath);
  const before = f.calls.gets.length;
  assert.deepEqual((await f.service.list(caller)).projects.map(p => p.projectId), [projectId]);
  assert.equal((await f.service.status(projectId, caller)).state, 'ready');
  assert.equal((await f.service.result({ projectId }, caller)).projectId, projectId);
  const queries = f.calls.gets.slice(before);
  assert.ok(queries.length > 0);
  for (const ref of queries) assert.deepEqual(ref, { scope: 'all', sessionPath: caller.sessionPath });
});

test('App-owned roles and supplied IDs that disagree with the Host cannot create a creator entry', async t => {
  const f = await fixture(t), p = await f.create();
  const before = f.calls.tasks.length;
  for (const ctx of [p.context, ownedRole(f, 'worker'), { ...origin, sessionId: 'owned-worker' }]) {
    await assert.rejects(f.service.create({ startGoal: false, problem: 'opaque' }, ctx), { code: 'PROJECT_CREATOR_DENIED' });
  }
  assert.equal(f.calls.tasks.length, before);
  assert.equal(f.calls.sessions.length, 1);
});

test('a setup receipt for another session at the same path fails the task and grants no access', async t => {
  const f = await fixture(t);
  f.host.get(origin.sessionPath).sessionId = 'current-assistant'; // Host task still stamps creator-stable.
  await assert.rejects(queueSetup(f), { code: 'PROJECT_CREATOR_DENIED' });
  assert.equal(f.calls.tasks.length, 1);
  const [task] = f.tasks.values();
  assert.equal(task.status, 'failed'); assert.equal(task.parentSessionPath, origin.sessionPath);
  assert.equal(f.calls.schedules.length, 0); assert.equal(f.calls.sessions.length, 0);
  await assert.rejects(f.service.status(task.metadata.projectId, origin), { code: 'PROJECT_OWNER_DENIED' });
  assert.deepEqual((await f.service.list(origin)).projects, []);
});

test('only a confirmed current assistant can start setup', async t => {
  const f = await fixture(t), get = f.sdk.sessions.get;
  const row = f.host.get(origin.sessionPath);
  const missingOwner = { ...row }; delete missingOwner.ownerPluginId;
  for (const [reason, reply] of [
    ['failed', { ok: false, session: row }], ['error', { error: 'failed', session: row }], ['missing session', {}],
    ['missing owner', { session: missingOwner }], ['blank owner', { session: { ...row, ownerPluginId: ' ' } }],
    ['ambiguous owner', { session: { ...row, ownerPluginId: false } }], ['missing ID', { session: { ...row, sessionId: null } }],
    ['blank ID', { session: { ...row, sessionId: ' ' } }], ['missing path', { session: { ...row, path: null } }],
    ['wrong path', { session: { ...row, path: '/fixture/other.jsonl' } }],
  ]) {
    f.sdk.sessions.get = async input => input.scope === 'all' ? structuredClone(reply) : get(input);
    await assert.rejects(queueSetup(f), { code: 'PROJECT_CREATOR_DENIED' }, reason);
  }
  const failure = Object.assign(new Error('Host unavailable'), { code: 'SESSION_LOOKUP_FAILED' });
  f.sdk.sessions.get = async () => { throw failure; };
  await assert.rejects(queueSetup(f), error => error === failure);
  f.sdk.sessions.get = get;
  f.host.delete(origin.sessionPath);
  await assert.rejects(queueSetup(f), { code: 'PROJECT_CREATOR_DENIED' });
  assert.equal(f.calls.tasks.length, 0); assert.equal(f.calls.sessions.length, 0);
});

test('changing a caller while the Host resolves its identity cannot transfer setup authority', async t => {
  const f = await fixture(t), get = f.sdk.sessions.get;
  for (const change of [{ sessionId: 'other' }, { sessionPath: '/fixture/other.jsonl' }, { callToken: 'other-token' }]) {
    const ctx = { ...origin };
    f.sdk.sessions.get = async input => {
      const reply = await get(input);
      Object.assign(ctx, change);
      return reply;
    };
    await assert.rejects(f.service.create({ startGoal: false, problem: 'opaque' }, ctx), { code: 'PROJECT_CREATOR_DENIED' });
  }
  assert.equal(f.calls.tasks.length, 0); assert.equal(f.calls.schedules.length, 0);
});

test('valid historical own rows need no agent/cwd and null IDs cannot become routing identities', async t => {
  const f = await fixture(t, { createError: true });
  const legacy = { sessionId: null, path: '/fixture/legacy-one', ownerPluginId: APP, visibility: 'plugin_private', lifecycle: 'archived' };
  f.host.set(legacy.path, legacy);
  f.host.set('/fixture/legacy-two', { ...legacy, path: '/fixture/legacy-two', agentId: null, cwd: null });
  f.host.set('/fixture/legacy-stable', { ...legacy, path: '/fixture/legacy-stable', sessionId: 'legacy-stable' });
  const p = await f.create(); // Session creation fails by fixture, not the legal historical inventory.
  assert.equal(p.status.error, 'HOST_CREATE_UNKNOWN'); assert.equal(f.calls.sessions.length, 1);
  assert.equal(await f.service.handles({ sessionPath: legacy.path }), false);
  await assert.rejects(f.service.invokeObjective('team', { action: 'status' }, { callToken: 'opaque', sessionPath: legacy.path }), { code: 'PROJECT_MAIN_DENIED' });
  const count = f.calls.tasks.length;
  await assert.rejects(f.service.create({ startGoal: false, problem: 'opaque owned path' }, { callToken: 'opaque', sessionPath: legacy.path }), { code: 'PROJECT_CREATOR_DENIED' });
  assert.equal(f.calls.tasks.length, count);
  f.behavior.createError = false;
  const ready = await f.create({ problem: 'opaque fresh project beside historical rows' }); assert.equal(ready.status.state, 'ready');
  await f.service.invokeObjective('fact_search', { query: 'opaque' }, ready.context);
});

test('moved Main routing tolerates unrelated malformed rows but rejects ambiguous ID or path in its own agent', async t => {
  const f = await fixture(t), p = await f.create();
  const moved = { ...p.context, sessionPath: '/fixture/moved-main.jsonl' };
  const row = { ...f.host.get(p.context.sessionPath), path: moved.sessionPath };
  f.host.delete(p.context.sessionPath); f.host.set(row.path, row);
  const list = f.sdk.sessions.list;
  let extra;
  f.sdk.sessions.list = async input => {
    const result = await list(input);
    result.sessions.unshift(extra);
    return result;
  };
  for (extra of [null, { sessionId: 'incomplete', path: '/fixture' }, { ...row, ownerPluginId: 'foreign-app' }]) {
    assert.equal(await f.service.handles(moved), true);
    await assert.rejects(f.service.create({ startGoal: false, problem: 'opaque' }, moved), { code: 'PROJECT_CREATOR_DENIED' });
  }
  for (extra of [{ ...row, path: '/fixture/duplicate-id' }, { ...row, sessionId: 'duplicate-path' }]) {
    await assert.rejects(f.service.handles(moved), { code: 'PROJECT_SESSION_LIST_INVALID' });
  }
  assert.equal(f.calls.tasks.length, 1); assert.equal(f.calls.sessions.length, 1);
  f.sdk.sessions.list = list;
  const queued = await queueSetup(f);
  assert.equal(queued.state, 'queued'); assert.equal(f.tasks.get(queued.taskId).parentSessionPath, origin.sessionPath);
});

for (const cleanupFails of [false, true]) test(cleanupFails
  ? 'late first cleanup failure remains visible without rolling back dispatched setup or failing its root task'
  : 'late schedule receipt shares handler cleanup after root admission without failing an accepted main', async t => {
  const entered = defer(), mainGate = defer(), receiptGate = defer(), settling = defer();
  const f = await fixture(t, { directorAccess, autoDispatch: true, scheduleReceiptGate: receiptGate,
    handlerWithoutScheduleId: cleanupFails, unscheduleError: cleanupFails });
  t.after(() => { mainGate.resolve(); receiptGate.resolve(); });
  const createMain = f.sdk.sessions.create;
  f.sdk.sessions.create = async input => { entered.resolve(); await mainGate.promise; return createMain(input); };
  const getTask = f.sdk.tasks.get;
  f.sdk.tasks.get = async id => {
    const row = await getTask(id);
    const meta = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', row.metadata.projectId, 'project.json')));
    if (meta.startup.state === 'accepted') settling.resolve();
    return row;
  };
  const creating = f.service.create({ ...automatic, problem: 'opaque deterministic unschedule race' }, origin).then(value => ({ value }), error => ({ error }));
  await entered.promise; // setup already passed root-task active check; main is not ready yet.
  receiptGate.resolve(); const receipt = await creating;
  mainGate.resolve(); await settling.promise;
  const scheduleInput = f.calls.schedules[0];
  assert.equal((await f.handlers.get(scheduleInput.handlerKey).run({ kind: 'schedule', scheduleId: 'schedule-1', input: scheduleInput.payload })).status, 'ignored');
  const disposed = await f.service.dispose();
  const projectId = receipt.value?.projectId || receipt.error.projectId;
  const status = await readProject(f, projectId), root = [...f.tasks.values()][0];
  t.diagnostic(JSON.stringify({ createError: receipt.error?.code || null, state: status.state, startup: status.startup.state,
    rootTask: root.status, unscheduleCalls: f.calls.unschedules.length, mainStarts: f.calls.sends.length }));
  if (cleanupFails) { assert.equal(receipt.error.code, 'APP_HOST_ERROR'); assert.equal(status.scheduleCleanup.state, 'failed'); assert.equal(status.scheduleCleanup.error, 'APP_HOST_ERROR'); }
  else { assert.equal(receipt.error, undefined); assert.equal(receipt.value.state, 'queued'); assert.equal(status.scheduleCleanup.state, 'confirmed'); }
  assert.equal(disposed.cleanupPending, cleanupFails);
  assert.equal(status.state, 'ready'); assert.equal(status.startup.state, 'accepted');
  assert.equal(root.status, 'completed'); assert.equal(f.calls.unschedules.length, cleanupFails ? 3 : 2);
  assert.equal(f.calls.sessions.length, 1); assert.equal(f.calls.sends.length, 1);
  const meta = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', projectId, 'project.json')));
  assert.equal(meta.scheduleId, cleanupFails ? 'schedule-1' : null); assert.equal(meta.taskSettlement, 'confirmed');
});

test('first handler cleanup rejection is shared and visible, with no setup replay or false completion', async t => {
  const done = defer(); let f;
  f = await fixture(t, { autoDispatch: true, unscheduleError: true,
    onSchedule: row => f.completions.set(row.payload.projectId, done) });
  const error = await f.service.create({ startGoal: false, problem: 'opaque cleanup rejection' }, origin).then(() => assert.fail('must reject'), error => error);
  assert.equal(error.code, 'APP_HOST_ERROR'); await done.promise;
  const disposed = await f.service.dispose(), status = await readProject(f, error.projectId);
  assert.equal(status.state, 'unconfirmed'); assert.equal(status.error, 'APP_HOST_ERROR');
  assert.equal(status.scheduleCleanup.state, 'failed'); assert.equal(status.scheduleCleanup.removed, false);
  assert.equal(f.tasks.get(error.taskId).status, 'failed'); assert.equal(disposed.cleanupPending, true);
  f.behavior.unscheduleError = false; // dispose() is idempotent and returns its cached disposal result.
  assert.equal((await f.service.dispose()).cleanupPending, true);
  assert.equal(f.calls.unschedules.length, 3); assert.equal(f.calls.sessions.length, 0); assert.equal(f.calls.sends.length, 0);
  assert.equal(f.schedules.size, 1);
});

test('dispose and a late schedule acknowledgement remove once without starting main or retaining the deleted ID', async t => {
  const scheduled = defer(), receiptGate = defer();
  const f = await fixture(t, { onSchedule: scheduled.resolve, scheduleReceiptGate: receiptGate });
  t.after(() => receiptGate.resolve());
  const creating = f.service.create({ startGoal: false, problem: 'opaque late schedule disposal' }, origin).catch(error => error);
  await scheduled.promise;
  const stopping = f.service.dispose(); receiptGate.resolve();
  const [error, disposed] = await Promise.all([creating, stopping]);
  assert.equal(error.code, 'PROJECT_DISPOSED'); assert.equal(disposed.cleanupPending, false);
  assert.equal(f.calls.unschedules.length, 1); assert.equal(f.schedules.size, 0);
  assert.equal(f.calls.sessions.length, 0); assert.equal(f.calls.sends.length, 0);
  const meta = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', error.projectId, 'project.json')));
  assert.equal(meta.scheduleId, null); assert.equal(meta.scheduleCleanup.state, 'confirmed');
  assert.equal(f.tasks.get(error.taskId).status, 'failed');
});

test('concurrent dispose callers share one in-flight schedule deletion', async t => {
  const entered = defer(), gate = defer();
  const f = await fixture(t, { onUnschedule: entered.resolve, unscheduleGate: gate });
  t.after(() => gate.resolve());
  const queued = await f.service.create({ startGoal: false, problem: 'opaque concurrent disposal' }, origin);
  const first = f.service.dispose(); await entered.promise;
  const second = f.service.dispose(); gate.resolve();
  const results = await Promise.all([first, second]);
  assert.ok(results.every(result => !result.cleanupPending)); assert.equal(f.calls.unschedules.length, 1);
  assert.equal(f.schedules.size, 0); assert.equal(f.tasks.get(queued.taskId).status, 'failed');
  assert.equal(f.calls.sessions.length, 0); assert.equal(f.calls.sends.length, 0);
});

test('create acknowledges queued even when the App schedule starts immediately, without waiting for main creation', async t => {
  const f = await fixture(t, { directorAccess, autoDispatch: true }), entered = defer(), gate = defer(); t.after(() => gate.resolve());
  const original = f.sdk.sessions.create;
  f.sdk.sessions.create = async input => { entered.resolve(); await gate.promise; return original(input); };
  const queued = await f.service.create({ ...automatic, problem: 'opaque immediate schedule' }, origin);
  assert.deepEqual(Object.keys(queued).sort(), ['projectId', 'state', 'taskId']); assert.equal(queued.state, 'queued');
  const done = defer(); f.completions.set(queued.projectId, done); await entered.promise;
  assert.equal(f.calls.sends.length, 0); gate.resolve(); await done.promise;
  assert.equal((await f.service.status(queued.projectId, origin)).startup.state, 'accepted');
});

test('creator, foreign same-agent and worker cannot act as bound main; handles never authorizes', async t => {
  const f = await fixture(t), p = await f.create(), q = await f.create({ problem: 'opaque other project' });
  await assert.rejects(f.service.invokeObjective('team', { action: 'status' }, origin), { code: 'PROJECT_MAIN_DENIED' });
  await assert.rejects(f.service.invokeObjective('goal', { action: 'complete', factIds: ['a'.repeat(16)] }, origin), { code: 'PROJECT_MAIN_DENIED' });
  await assert.rejects(f.service.status(p.projectId, q.context), { code: 'PROJECT_OWNER_DENIED' });
  const foreign = { ...f.host.get(p.context.sessionPath), sessionId: 'foreign-main', path: '/fixture/foreign.jsonl' }; f.host.set(foreign.path, foreign);
  await assert.rejects(f.service.invokeObjective('team', { action: 'status' }, { callToken: 'opaque', sessionPath: foreign.path }), { code: 'PROJECT_MAIN_DENIED' });
  const worker = { ...foreign, sessionId: 'private-worker', path: '/fixture/worker.jsonl', agentId: 'saved-worker', namespace: 'app', visibility: 'plugin_private' }; f.host.set(worker.path, worker);
  await assert.rejects(f.service.stop({ projectId: p.projectId }, { callToken: 'opaque-worker', sessionPath: worker.path }), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(await f.service.handles({ sessionPath: p.context.sessionPath }), true);
  await assert.rejects(f.service.invokeObjective('team', { action: 'status' }, { sessionPath: p.context.sessionPath }), { code: 'CALLER_UNBOUND' });
  f.agents[0].state = 'deleted';
  await assert.rejects(f.service.invokeObjective('team', { action: 'status' }, p.context), { code: 'PROJECT_MAIN_DENIED' });
  assert.equal((await f.service.status(p.projectId, origin)).projectId, p.projectId);
  assert.equal(f.calls.starts.length, 0);
});

test('main route follows verified stable identity after locator move, not an Agent name', async t => {
  const f = await fixture(t), p = await f.create(); const row = f.host.get(p.context.sessionPath); f.host.delete(row.path);
  row.path = '/fixture/moved.jsonl'; f.host.set(row.path, row); const ctx = { ...p.context, sessionPath: row.path };
  assert.equal(await f.service.handles(ctx), true);
  await f.service.invokeObjective('fact_search', { query: 'moved' }, ctx);
  assert.equal((await readProject(f, p.projectId)).main.sessionPath, row.path);
});

test('Core operations retain separate full records, canonical results and mathematical uncertainty across restart', async t => {
  const behavior = {}, f = await fixture(t, behavior), p = await f.create();
  await f.service.invokeObjective('fact_prune', { action: 'archive', factIds: ['a'.repeat(16)], reason: 'opaque fixture' }, p.context);
  await f.service.invokeObjective('fact_search', { query: 'opaque fixture' }, p.context);
  const canonical = await f.service.result({ projectId: p.projectId, factId: 'a'.repeat(16) }, origin);
  assert.deepEqual(canonical, { projectId: p.projectId, fact: { fact_id: 'a'.repeat(16), markdown: 'opaque canonical full fixture', predecessors: [] } });
  const coreDir = path.join(f.dataDir, 'research/projects', p.projectId, 'core');
  assert.equal((await fs.readdir(coreDir)).length, 3);
  const records = await Promise.all((await fs.readdir(coreDir)).map(file => fs.readFile(path.join(coreDir, file), 'utf8').then(JSON.parse)));
  assert.ok(records.every(r => r.revision > 0 && r.role === 'main' && r.author === 'saved-main' && r.pending === false && r.argumentsDigest && r.outcome.result));
  assert.deepEqual(records.map(r => r.operation).sort(), ['fact_get', 'objective_fact_prune', 'objective_fact_search']);
  behavior.coreUncertain = true;
  await assert.rejects(f.service.invokeObjective('fact_prune', { action: 'archive', factIds: ['a'.repeat(16)], reason: 'opaque uncertain fixture' }, p.context));
  const unknown = (await Promise.all((await fs.readdir(coreDir)).map(async name => JSON.parse(await fs.readFile(path.join(coreDir, name))))))
    .find(r => r.outcome.failure?.runtime?.indeterminate);
  assert.ok(unknown); assert.equal(unknown.pending, false);
  await f.service.dispose(); behavior.coreUncertain = false;
  const uncertainFile = path.join(coreDir, unknown.operationId + '.json');
  const persisted = JSON.parse(await fs.readFile(uncertainFile)); assert.equal(persisted.mathematicalUnsettled, true);
  persisted.outcome.failure.runtime.indeterminate = false; // A later resource observation cannot erase the separate mathematical fence.
  await fs.writeFile(uncertainFile, JSON.stringify(persisted));
  await f.open();
  const before = f.calls.factories.length;
  await assert.rejects(f.service.invokeObjective('fact_search', { query: 'opaque' }, p.context), { code: 'PROJECT_CORE_UNSETTLED' });
  assert.equal(f.calls.factories.length, before);
  await f.service.stop({ projectId: p.projectId }, origin);
  const other = await f.create({ problem: 'opaque independent fixture' });
  await f.service.invokeObjective('fact_search', { query: 'opaque independent' }, other.context);
});

for (const operation of ['fact_get', 'fact_list_page', 'objective_fact_search', 'objective_fact_get']) test(`cleaned ${operation} result loss is not a shared-write fence`, async t => {
  const behavior = { coreUncertain: true }, f = await fixture(t, behavior), p = await f.create();
  const call = () => operation === 'fact_get' ? f.service.result({ projectId: p.projectId, factId: 'a'.repeat(16) }, origin)
    : operation === 'fact_list_page' ? f.service.result({ projectId: p.projectId }, origin)
      : f.service.invokeObjective(operation.slice('objective_'.length), operation === 'objective_fact_get' ? { factId: 'a'.repeat(16) } : { query: 'opaque read' }, p.context);
  await assert.rejects(call());

  const dir = path.join(f.dataDir, 'research/projects', p.projectId, 'core');
  const record = JSON.parse(await fs.readFile(path.join(dir, (await fs.readdir(dir))[0])));
  assert.equal(record.pending, false);
  assert.equal(record.mathematicalUnsettled, false); assert.equal(record.outcome.failure.runtime.indeterminate, true);
  behavior.coreUncertain = false; await call();
  const stopped = await f.service.dispose(); assert.equal(stopped.mathematicalUnsettled, false);
  await f.open(); await call();
});

test('fact_revoke uncertainty remains a project-local mutation fence after confirmed resource cleanup', async t => {
  const behavior = { coreUncertain: true }, f = await fixture(t, behavior), p = await f.create();
  await assert.rejects(f.service.invokeObjective('fact_revoke', { action: 'revoke_fact', factId: 'a'.repeat(16), reason: 'opaque fixture' }, p.context));
  const dir = path.join(f.dataDir, 'research/projects', p.projectId, 'core');
  const record = JSON.parse(await fs.readFile(path.join(dir, (await fs.readdir(dir))[0])));
  assert.equal(record.pending, false); assert.equal(record.mathematicalUnsettled, true);
  await f.service.dispose(); behavior.coreUncertain = false; await f.open();
  await assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: 'PROJECT_CORE_UNSETTLED' });
  const other = await f.create({ problem: 'opaque independent project' });
  assert.ok((await f.service.result({ projectId: other.projectId }, origin)).facts);
});

for (const mutation of [false, true]) test(`persisted outcome and resource uncertainty are separate (mutation=${mutation})`, async t => {
  const f = await fixture(t), p = await f.create();
  await f.service.invokeObjective(mutation ? 'fact_prune' : 'fact_search', mutation ? { action: 'archive', factIds: ['a'.repeat(16)], reason: 'opaque' } : { query: 'opaque' }, p.context);
  await f.service.dispose();
  const dir = path.join(f.dataDir, 'research/projects', p.projectId, 'core'), file = path.join(dir, (await fs.readdir(dir))[0]);
  const record = JSON.parse(await fs.readFile(file)); record.outcome = { state: 'pending' }; record.pending = false;
  await fs.writeFile(file, JSON.stringify(record)); await f.open();
  if (mutation) await assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: 'PROJECT_CORE_UNSETTLED' });
  else assert.ok((await f.service.result({ projectId: p.projectId }, origin)).facts);
  await f.service.dispose(); record.pending = true; record.phase = 'unsettled'; record.cleanup.confirmed = false;
  await fs.writeFile(file, JSON.stringify(record)); await f.open();
  if (mutation) await assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: 'PROJECT_CORE_UNSETTLED' });
  else assert.ok((await f.service.result({ projectId: p.projectId }, origin)).facts);
});

test('native public pages traverse a >1MiB opaque graph and coexist with full export', { timeout: 45000 }, async t => {
  const execute = promisify(execFile), engine = fileURLToPath(new URL('../engine/src', import.meta.url)), envelopes = [];
  const f = await fixture(t, { coreCall: async (binding, operation, args, dataDir) => {
    const request = { schemaVersion: 1, requestId: randomUUID(), operation, context: binding, arguments: args };
    const script = 'import sys,json; sys.path.insert(0,sys.argv[1]); from hana_math_engine.research import dispatch; print(json.dumps(dispatch(sys.argv[2],json.loads(sys.argv[3]))))';
    const { stdout } = await execute(process.env.PYTHON312 || 'python3.12', ['-B', '-c', script, engine, dataDir, JSON.stringify(request)], { timeout: 15000, maxBuffer: 2 << 20 });
    const envelope = JSON.parse(stdout); envelopes.push(envelope);
    if (!envelope.ok) throw Object.assign(new Error('private fixture path must not escape'), { code: 'RESEARCH_RUNTIME_REJECTED', coreError: envelope.error });
    return envelope.result;
  } }), p = await f.create(), tools = new Map(), staged = [];
  const directory = path.join(f.dataDir, 'context/projects', p.projectId, 'shared/fact_graph/facts'); await fs.mkdir(directory, { recursive: true });
  const ids = Array.from({ length: 80 }, (_, i) => i.toString(16).padStart(16, '0'));
  for (const id of ids) await fs.writeFile(path.join(directory, `${id}.md`), `---\nfact_id: ${id}\npredecessors: []\n---\n## statement\nopaque ${id}\n## proof\n${'x'.repeat(18000)}\n`);
  f.sdk.tools.register = async tool => { tools.set(tool.name, tool); return () => {}; };
  f.sdk.resources = { stage: async input => { staged.push(await fs.readFile(input.path)); return { resource: { kind: 'session-file', fileId: 'fixture-export', sessionId: 'creator-stable' } }; } };
  const unused = () => assert.fail('legacy path must not be used');
  const registration = await registerMathResearch(f.sdk, Object.fromEntries(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection'].map(k => [k, unused])), f.service);
  t.after(() => registration.dispose());
  const call = options => tools.get('math_project').execute({ action: 'result', projectId: p.projectId, ...options, context: origin });
  let options = { limit: 13 }, seen = [], first;
  for (;;) {
    const reply = await call(options); assert.equal(reply.isError, false, JSON.stringify(reply.details)); const value = reply.details;
    first ??= value; assert.equal(value.page.startIndex, seen.length); assert.equal(value.page.asOf, first.page.asOf);
    assert.ok(Buffer.byteLength(JSON.stringify({ facts: value.facts, page: value.page })) <= 16384);
    assert.equal(value.page.allFactsIncluded, false); seen.push(...value.facts.map(row => row.fact_id));
    if (!value.page.hasMore) break; options = { cursor: value.page.nextCursor };
  }
  assert.deepEqual(seen, ids);
  const exported = await call({ factId: ids[0] }); assert.equal(exported.isError, false, JSON.stringify(exported.details));
  assert.equal(exported.details.fullTextInFile, true); assert.deepEqual(staged[0], await fs.readFile(path.join(directory, `${ids[0]}.md`)));
  const before = f.calls.core.length;
  for (const invalid of [{ factId: ids[0], limit: 1 }, { cursor: first.page.nextCursor, limit: 2 }, { limit: 65 }]) assert.equal((await call(invalid)).isError, true);
  await assert.rejects(f.service.result({ projectId: p.projectId, cursor: first.page.nextCursor }, ownedRole(f, 'worker')), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(f.calls.core.length, before);
  await fs.appendFile(path.join(directory, `${ids[0]}.md`), '\n## intuition\nopaque byte change');
  const stale = await call({ cursor: first.page.nextCursor }); assert.equal(stale.isError, true); assert.equal(stale.details.facts, undefined);
  assert.equal(envelopes.at(-1).error.code, 'fact_page_changed'); assert.ok(!JSON.stringify(stale).includes('private fixture path'));
  assert.equal(f.calls.starts.length + f.calls.sends.length, 0);
});

test('graph uses authorized index reads only and preserves existing project/Goal/worker behavior', async t => {
  const f = await fixture(t), p = await f.create({ problem: 'opaque graph', startGoal: false });
  for (const ctx of [origin, p.context]) {
    const snapshot = await f.service.graph({ projectId: p.projectId }, ctx);
    assert.equal(snapshot.projectId, p.projectId); assert.equal(snapshot.facts.length, 1);
    assert.match(snapshot.asOf, /^[a-f0-9]{64}$/); assert.ok(Number.isSafeInteger(snapshot.capturedAt));
  }
  assert.ok(f.calls.core.every(c => c.operation === 'fact_list_page'));
  assert.equal(f.calls.core.length, 4); const before = f.calls.core.length;
  await assert.rejects(f.service.graph({ projectId: p.projectId }, ownedRole(f, 'worker')), { code: 'PROJECT_OWNER_DENIED' });
  for (const extra of [{ factId: 'a'.repeat(16) }, { cursor: 'opaque' }, { limit: 1 }, { context: origin }]) {
    await assert.rejects(f.service.graph({ projectId: p.projectId, ...extra }, origin), { code: 'PROJECT_INVALID_INPUT' });
  }
  assert.equal(f.calls.core.length, before); assert.equal(f.calls.starts.length, 0); assert.equal(f.calls.stops.length, 0);
  assert.equal(f.calls.sends.length, 0); assert.deepEqual(await f.service.goal('status', { projectId: p.projectId }, origin), {
    projectId: p.projectId, managed: false, authorized: false, inFlight: false, state: 'unmanaged', researchers: null,
  });
});

test('result envelope preserves full canonical Markdown, projects listings, and rejects invalid Core receipts', async t => {
  const behavior = {}, f = await fixture(t, behavior), p = await f.create(), id = 'a'.repeat(16), predecessor = 'b'.repeat(16);
  const markdown = 'opaque full tail\r\n\t'.repeat(3000);
  behavior.coreReply = fixtureFactPage([{ fact_id: id, predecessors: [predecessor], markdown }], {}, p.projectId);
  assert.deepEqual(await f.service.result({ projectId: p.projectId }, origin), { projectId: p.projectId, ...behavior.coreReply });
  assert.equal(Object.hasOwn(behavior.coreReply.facts[0], 'markdown'), false);
  behavior.coreReply = { fact_id: id, predecessors: [predecessor], markdown };
  assert.deepEqual(await f.service.result({ projectId: p.projectId, factId: id }, origin), { projectId: p.projectId, fact: behavior.coreReply });
  for (const bad of [null, { facts: null }, { facts: [{ fact_id: 'invalid', predecessors: [] }] },
    fixtureFactPage([{ fact_id: id, predecessors: ['invalid'] }], {}, p.projectId), fixtureFactPage([{ fact_id: id, predecessors: [] }, { fact_id: id, predecessors: [] }], {}, p.projectId)]) {
    behavior.coreReply = bad; await assert.rejects(f.service.result({ projectId: p.projectId }, origin), { code: 'PROJECT_CORE_INVALID_RESULT' });
  }
  for (const bad of [{ fact_id: predecessor, predecessors: [], markdown }, { fact_id: id, predecessors: [] },
    { fact_id: id, predecessors: 'invalid', markdown }, { fact_id: id, predecessors: [], markdown: '' }]) {
    behavior.coreReply = bad; await assert.rejects(f.service.result({ projectId: p.projectId, factId: id }, origin), { code: 'PROJECT_CORE_INVALID_RESULT' });
  }
});

for (const stage of ['createError', 'sendError']) test(`unknown ${stage} is retained and never retried/replaced on startup`, async t => {
  const behavior = { directorAccess, [stage]: true }, f = await fixture(t, behavior), p = await f.create(automatic);
  assert.equal(p.status.error, stage === 'createError' ? 'HOST_CREATE_UNKNOWN' : 'HOST_SEND_UNKNOWN');
  if (stage === 'sendError') assert.equal(p.status.startup.state, 'unknown');
  const creates = f.calls.sessions.length, sends = f.calls.sends.length;
  await f.service.dispose(); behavior[stage] = false; await f.open();
  await f.service.status(p.projectId, origin);
  assert.equal(f.calls.sessions.length, creates); assert.equal(f.calls.sends.length, sends);
});

test('corrupt project metadata does not recreate its main or freeze a new independent project', async t => {
  const f = await fixture(t), p = await f.create(); await f.service.dispose();
  await fs.writeFile(path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), '{opaque corruption');
  await f.open(); await assert.rejects(f.service.status(p.projectId, origin), { code: 'PROJECT_RECORD_INVALID' });
  assert.equal(f.calls.sessions.length, 1);
  const next = await f.create({ problem: 'opaque independent project' }); assert.equal(next.status.state, 'ready');
  assert.equal(f.calls.sessions.length, 2);
});

test('create/input and tool selectors cannot override identity; literature uses the existing adapter', async t => {
  const f = await fixture(t);
  await assert.rejects(f.service.create({ startGoal: false, problem: 'opaque', workerTask: 'forbidden' }, origin), { code: 'PROJECT_INVALID_INPUT' });
  await assert.rejects(f.service.create({ startGoal: false, problem: 'opaque', projectId: 'project-import' }, origin), { code: 'PROJECT_INVALID_INPUT' });
  const p = await f.create();
  await assert.rejects(f.service.invokeObjective('objective_fact_submit', {}, p.context), { code: 'ROLE_DENIED' });
  await assert.rejects(f.service.invokeObjective('fact_search', { query: 'opaque', projectId: 'project-other' }, p.context));
  await f.service.invoke('search_arxiv_theorems', { query: 'opaque literature' }, p.context);
  assert.deepEqual(f.calls.literature, [['opaque literature', 10]]);
});

test('research mode switches across external sessions without interrupting Workers; only changes notify active Main', async t => {
  const f = await fixture(t, { directorAccess });
  await addResearcher(f.sdk);
  await assert.rejects(f.service.create({ startGoal: false, problem: 'invalid', researchMode: 'other' }, origin), { code: 'PROJECT_INVALID_INPUT' });
  const { projectId, context, status } = await f.create({ problem: 'mode', researchers: ['Iris'], capacity: 1, researchMode: 'focused' });
  assert.equal(status.researchMode, 'focused');
  assert.match(f.calls.sends[0].text, /Focused:/);
  assert.equal((await f.service.status(undefined, context)).researchMode, 'focused');
  assert.equal((await f.service.list(origin)).projects[0].researchMode, 'focused');
  const dir = path.join(f.dataDir, 'research/projects', projectId);
  const disk = () => fs.readFile(path.join(dir, 'project.json'), 'utf8');
  assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(path.join(dir, 'input.json'))), 'researchMode'), false);
  const change = { projectId, researchMode: 'default' };
  const other = { callToken: 'other-token', sessionPath: '/fixture/other.jsonl', sessionId: 'other' };
  const worker = { callToken: 'worker-token', sessionPath: '/fixture/worker.jsonl', sessionId: 'worker' };
  f.host.set(worker.sessionPath, { ...f.host.get(context.sessionPath), path: worker.sessionPath, sessionId: worker.sessionId,
    agentId: 'worker-agent', namespace: 'app', visibility: 'plugin_private' });
  for (const denied of [context, worker, { ...other, sessionId: worker.sessionId }, { ...origin, document: {} }, { ...origin, principal: { kind: 'app' } }]) {
    await assert.rejects(f.service.setResearchMode(change, denied), { code: 'PROJECT_OWNER_DENIED' });
  }
  await assert.rejects(f.service.setResearchMode({ projectId, researchMode: 'other' }, origin), { code: 'PROJECT_INVALID_INPUT' });
  assert.deepEqual(await f.service.setResearchMode({ projectId, researchMode: 'focused' }, origin),
    { projectId, previousResearchMode: 'focused', researchMode: 'focused', changed: false, notificationQueued: false });
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Mode', statement: 'Keep working.' }, context);
  const { researchers: [{ runId }] } = await assignIris(f, { objectiveId, context });
  assert.deepEqual(await f.service.setResearchMode(change, other),
    { projectId, previousResearchMode: 'focused', researchMode: 'default', changed: true, notificationQueued: true });
  assert.equal(JSON.parse(await disk()).researchMode, 'default');
  assert.equal((await f.service.status(undefined, context)).researchMode, 'default');
  assert.equal((await f.service.setResearchMode({ projectId, researchMode: 'focused' }, origin)).changed, true);
  assert.equal((await f.service.status(projectId, other)).researchMode, 'focused');
  assert.equal(f.jobs.get(runId).state, 'running');
  assert.equal(f.calls.starts.length, 1);
  assert.equal(f.calls.stops.length, 0);
  await assert.rejects(assignIris(f, { objectiveId, context: other }), { code: 'PROJECT_MAIN_DENIED' });
});

test('legacy mode reads default without migration, concurrent updates serialize and reopen with the last saved mode', async t => {
  const f = await fixture(t), { projectId } = await f.create({ problem: 'legacy', startGoal: false });
  await f.service.dispose();
  const file = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const meta = JSON.parse(await fs.readFile(file));
  assert.equal(meta.researchMode, 'default');
  delete meta.researchMode;
  const legacy = JSON.stringify(meta);
  await fs.writeFile(file, legacy); await f.open();
  assert.equal((await f.service.status(projectId, origin)).researchMode, 'default');
  const set = researchMode => f.service.setResearchMode({ projectId, researchMode }, origin);
  assert.equal((await set('default')).changed, false);
  assert.equal(await fs.readFile(file, 'utf8'), legacy);
  const results = await Promise.all([set('focused'), set('focused'), set('default'), set('focused')]);
  assert.deepEqual(results.map(r => r.changed), [true, false, true, true]);
  assert.deepEqual(results.map(r => r.previousResearchMode), ['default', 'focused', 'focused', 'default']);
  assert.ok(results.every(r => r.notificationQueued === false));
  assert.equal(f.calls.sends.length, 0);
  await f.service.dispose(); await f.open();
  assert.equal((await f.service.status(projectId, origin)).researchMode, 'focused');
  await f.service.dispose(); await fs.writeFile(file, JSON.stringify({ ...meta, researchMode: 'invalid' })); await f.open();
  await assert.rejects(f.service.status(projectId, origin), { code: 'PROJECT_RECORD_INVALID' });
});

test('a failed research mode write never publishes a tentative mode to readers or a concurrent project save', async t => {
  const f = await fixture(t), { projectId } = await f.create({ problem: 'write failure', startGoal: false });
  const reference = await f.create({ problem: 'Independent project' });
  await f.service.dispose(); await f.open();
  const file = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const entered = defer(), release = defer(), open = fs.open;
  let failOnce = true;
  const gate = t.mock.method(fs, 'open', async (name, ...rest) => {
    if (failOnce && typeof name === 'string' && name.startsWith(`${file}.`)) {
      failOnce = false; entered.resolve(); await release.promise;
      throw Object.assign(new Error('fixture'), { code: 'EIO' });
    }
    return open(name, ...rest);
  });
  syncBuiltinESMExports();
  try {
    const rejected = assert.rejects(f.service.setResearchMode({ projectId, researchMode: 'focused' }, origin), { code: 'EIO' });
    await entered.promise;
    assert.equal((await f.service.status(projectId, origin)).researchMode, 'default');
    const otherSave = assert.rejects(f.service.attachReference({ projectId, referenceProjects: [{ projectId: reference.projectId }] }, origin),
      { code: 'PROJECT_PERSISTENCE_FAILED' });
    await admissionsTurn(); release.resolve();
    await Promise.all([rejected, otherSave]);
  } finally { release.resolve(); gate.mock.restore(); syncBuiltinESMExports(); }
  const saved = JSON.parse(await fs.readFile(file));
  assert.equal(saved.referenceProjects, undefined);
  assert.equal(saved.researchMode, 'default');
  // A status read retries persistence with the committed version.
  const recovered = await f.service.status(projectId, origin);
  assert.equal(recovered.persistenceFailed, false);
  assert.equal(recovered.researchMode, 'default');
  const retried = JSON.parse(await fs.readFile(file));
  assert.deepEqual(retried, { ...saved, revision: saved.revision + 1 });
});

test('Objective team assignment waits for an in-flight Core read instead of failing with PROJECT_CORE_UNSETTLED', async t => {
  const entered = defer(), release = defer();
  t.after(() => release.resolve());
  const behavior = {
    coreCall: async (binding, operation) => {
      if (operation === 'fact_list_page') {
        entered.resolve();
        await release.promise;
        return { projectId: binding.projectId, facts: [{ fact_id: 'a'.repeat(16), predecessors: [] }] };
      }
      return { opaque: operation, accepted: true };
    },
  };
  const f = await fixture(t, behavior);
  const p = await objectiveProject(f);

  // Start an in-flight Core read (simulating a live Research Dashboard poll or parallel Main read).
  const liveRead = f.service.result({ projectId: p.projectId }, origin);
  await entered.promise;

  // Concurrent start must wait for the healthy in-flight Core read rather than throwing PROJECT_CORE_UNSETTLED.
  const startWorker = assignIris(f, p);
  await admissionsTurn(); assert.equal(f.calls.starts.length, 0);
  release.resolve();
  const [readResult, started] = await Promise.all([liveRead, startWorker]);
  assert.ok(readResult.facts);
  assert.equal(started.researchers[0].state, 'started');
  assert.equal(f.calls.starts[0].input.workerId, p.workerId);
});
