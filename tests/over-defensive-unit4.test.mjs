import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import { utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareResearcher } from '../packages/hana-math/researcher-host.mjs';
import { createPrivatePool, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import { createContextService, createContextStore } from '../packages/hana-math/context-service.mjs';
import { deliverRefinerKickoff } from '../packages/hana-math/refiner-session.mjs';
import { createIdempotencyStore } from '../packages/hana-math/idempotency-store.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPaperDispatch, openRevision } from '../packages/hana-math/paper-studio/paper-dispatch.mjs';
import { createHorizonDialogue } from '../packages/hana-math/horizons/dialogue.mjs';
import { createProjectReportService } from '../packages/hana-math/project-report-service.mjs';

const execFileAsync = promisify(execFile);
const MODEL = { provider: 'fixture-provider', id: 'fixture-model' };

test('U4 #1: researcher-host cleans up failed creating marker and self-heals deleted ready Host agent', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u4-host-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const agents = new Map();
  const configs = new Map();
  const resources = new Map();
  let createFails = true;
  let createCalls = 0;
  const sdk = {
    dataDir,
    models: { async listAvailable() { return { ok: true, models: [MODEL] }; } },
    agents: {
      async list() { return { ok: true, agents: [...agents.values()] }; },
      async createFromRole({ id, roleId, name }) {
        createCalls++;
        if (createFails) throw Object.assign(new Error('transient host error'), { code: 'APP_HOST_ERROR' });
        const a = {
          id, roleId, name, state: 'active', deletedAt: null,
          ownerPluginId: 'hana-math', visibility: 'private',
          plugin: { ownerPluginId: 'hana-math', visibility: 'private', kind: 'role', roleId },
          memoryPolicy: { enabled: true },
        };
        agents.set(id, a);
        configs.set(id, { agent: { name, latinName: 'Iris', latinNameSource: 'user' }, tool_call_mode: 'full', models: { chat: MODEL }, extensions: { app: { 'hana-math': { enabled: true, tools: {} } } } });
        resources.set(`${id}:identity.md`, { content: '', version: { v: 1 } });
        resources.set(`${id}:AGENTS.md`, { content: '', version: { v: 1 } });
        return { ok: true, agent: a };
      },
      async profile({ agentId }) { return { ok: true, profile: agents.get(agentId) }; },
      async config({ agentId }) { return { ok: true, config: configs.get(agentId) }; },
      async update({ agentId, memoryPolicy }) {
        const a = agents.get(agentId);
        a.memoryPolicy = memoryPolicy;
        return { ok: true, agent: a };
      },
      async updateConfig({ agentId, partial }) {
        const cfg = configs.get(agentId);
        if (partial.agent) Object.assign(cfg.agent, partial.agent);
        if (partial.tool_call_mode) cfg.tool_call_mode = partial.tool_call_mode;
        if (partial.models) cfg.models = partial.models;
        return { ok: true, config: cfg };
      },
    },
    resources: {
      async read({ name, path: p }) { return { ok: true, ...resources.get(`${name}:${p}`) }; },
      async writeExpectedVersion({ name, path: p }, value) {
        const next = { content: value, version: { v: 2 } };
        resources.set(`${name}:${p}`, next);
        return { ok: true, version: next.version };
      },
    },
  };
  const profile = {
    profileId: 'person-' + 'a'.repeat(32),
    revision: 1,
    romanName: 'Iris',
    displayName: 'Iris',
    identity: 'Mathematical researcher.',
    model: MODEL,
    description: 'Proves lemmas.',
    instructions: 'Be rigorous.',
    cost: 1,
  };

  // 1) Failed createFromRole removes creating marker so retry succeeds.
  await assert.rejects(prepareResearcher(sdk, { projectId: 'project-u4', profile, assertAdmission() {} }), { code: 'APP_HOST_ERROR' });
  createFails = false;
  const sel1 = await prepareResearcher(sdk, { projectId: 'project-u4', profile, assertAdmission() {} });
  assert.ok(sel1.agentId.startsWith('hmr-'));
  assert.equal(createCalls, 2);

  // 2) Externally deleted ready Host agent is recreated cleanly instead of bricking forever.
  agents.delete(sel1.agentId);
  const sel2 = await prepareResearcher(sdk, { projectId: 'project-u4', profile, assertAdmission() {} });
  assert.equal(sel2.agentId, sel1.agentId);
  assert.equal(createCalls, 3);
  assert.equal(agents.has(sel1.agentId), true);
});

test('U4 #2: private-pool recovers empty POOL_ROOT on EEXIST and isolates corrupt profile in settings()', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u4-pool-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  // Pre-create empty POOL_ROOT directory (simulating crash between mkdir and write(index.json)).
  await fs.mkdir(path.join(dataDir, POOL_ROOT), { recursive: true });
  const sdk = { dataDir, models: { async listAvailable() { return { ok: true, models: [MODEL] }; } } };
  const pool = createPrivatePool(sdk);
  const s0 = await pool.settings();
  assert.deepEqual(s0.people, []);

  // Add two profiles, corrupt one on disk: settings() still returns the healthy researcher!
  const auth = { actor: 'operator', guard() {}, async recheck() {} };
  const p1 = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Iris', displayName: 'Iris', model: MODEL, cost: 1 } }, auth);
  const p2 = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Rowan', displayName: 'Rowan', model: MODEL, cost: 1 } }, auth);
  const badDir = path.join(dataDir, POOL_ROOT, 'profiles', p1.profileId);
  const [badFile] = await fs.readdir(badDir);
  await fs.writeFile(path.join(badDir, badFile), '{corrupt json');

  const s1 = await pool.settings();
  assert.equal(s1.people.length, 1);
  assert.equal(s1.people[0].profileId, p2.profileId);
});

test('U4 #3: context-service tolerates prose referenceSha256 upgrades, recovers preparing workspace, and tolerates temp mtimeNs drift in writeGuarded', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u4-ctx-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const svc = createContextService({ dataDir });
  const store = createContextStore(dataDir);
  const pid = 'project-u4-ctx';
  await svc.prepare({ projectId: pid, problem: 'Prove P.', operatorProfile: 'Op.', workerTask: 'Task 1.' });

  // 1) Mutate referenceSha256 to simulate a pre-upgrade workspaceNotes prose change: inspect must still succeed.
  const metaPath = path.join(dataDir, 'context', 'projects', pid, 'project.json');
  const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
  meta.referenceSha256 = '0'.repeat(64);
  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');
  const inspected = await svc.inspect(pid);
  assert.equal(inspected.state, 'ready');

  // 2) Crash-left initial worker workspace with state === 'preparing' (and no files array) recovers cleanly.
  const workerDir = path.join(dataDir, 'context', 'projects', pid, 'workers', 'w1');
  await fs.mkdir(workerDir, { recursive: true });
  await fs.writeFile(path.join(workerDir, 'project-workspace.json'), JSON.stringify({
    schemaVersion: 1, scope: 'logical-worker', projectId: pid, role: 'worker', workerId: 'w1', state: 'preparing',
  }));
  const ws = await svc.prepareProjectWorkspace({ projectId: pid, role: 'worker', workerId: 'w1' });
  assert.equal(ws.state, 'ready');

  // 3) writeGuarded tolerates mtimeNs drift on its own temporary file during recheck (e.g. Spotlight/APFS).
  await store.write('test/target.json', Buffer.from('{"v":1}\n'), true);
  await store.writeGuarded('test/target.json', Buffer.from('{"v":2}\n'), {
    guard: () => true,
    async recheck() {
      const dir = path.join(dataDir, 'test');
      for (const name of await fs.readdir(dir)) {
        if (name.endsWith('.tmp')) {
          const past = new Date(Date.now() - 5000);
          utimesSync(path.join(dir, name), past, past);
        }
      }
    },
  });
  assert.equal((await store.readJson('test/target.json')).v, 2);
});

test('U4 #4: deliverRefinerKickoff reconciles in_progress kickoff intent via Host session inspection instead of bricking forever', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u4-refiner-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const idempotency = createIdempotencyStore({ dataDir });
  const session = { projectId: 'project-u4', branchId: 'br-1', taskId: 'rt-1', sessionId: 'ref-s1', sessionPath: '/ref/s1.jsonl' };
  const scope = 'refinement:kickoff:project-u4';
  const key = 'kickoff-key-1';

  // Case A: First attempt times out/unconfirmed; Host confirms messageCount === 0 and idle -> retry sends cleanly!
  let sendAttempts = 0;
  let msgCount = 0;
  const sdk = {
    sessions: {
      async send() {
        sendAttempts++;
        if (sendAttempts === 1) throw new Error('network timeout');
        msgCount = 1;
        return { accepted: true, sessionId: session.sessionId, sessionPath: session.sessionPath };
      },
      async get() { return { session: { sessionId: session.sessionId, messageCount: msgCount } }; },
      async context() { return { sessionId: session.sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
    },
  };
  await assert.rejects(
    deliverRefinerKickoff(sdk, session, 'Start refinement', { idempotency, scope, key, bounded: pr => pr }),
    { code: 'REFINEMENT_KICKOFF_UNCONFIRMED' },
  );
  const retried = await deliverRefinerKickoff(sdk, session, 'Start refinement', { idempotency, scope, key, bounded: pr => pr });
  assert.equal(retried.accepted, true);
  assert.equal(sendAttempts, 2);

  // Case B: First attempt timed out AFTER Host actually persisted the message (messageCount === 1) -> reconcile returns accepted WITHOUT resending!
  const key2 = 'kickoff-key-2';
  sendAttempts = 0;
  const sdkDelivered = {
    sessions: {
      async send() { sendAttempts++; throw new Error('reply lost after delivery'); },
      async get() { return { session: { sessionId: session.sessionId, messageCount: 1 } }; },
      async context() { return { sessionId: session.sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
    },
  };
  await assert.rejects(
    deliverRefinerKickoff(sdkDelivered, session, 'Start refinement', { idempotency, scope, key: key2, bounded: pr => pr }),
    { code: 'REFINEMENT_KICKOFF_UNCONFIRMED' },
  );
  const reconciled = await deliverRefinerKickoff(sdkDelivered, session, 'Start refinement', { idempotency, scope, key: key2, bounded: pr => pr });
  assert.equal(reconciled.accepted, true);
  assert.equal(sendAttempts, 1, 'must NOT resend when Host confirms messageCount > 0');
});

test('U4 #5: paper-studio openRevision breaks Round-2 DRAFT review budget deadlock and stop clears activeRuns promptly', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u4-paper-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const paperStore = createPaperStore({ dataDir });
  const meta = await paperStore.createPaper({
    paperId: 'paper-u4-deadlock',
    title: 'Deadlock Test',
    sources: [{ projectId: 'project-u4' }],
  });
  await paperStore.markVersionDraft(meta.paperId, 'v1', { blockers: [{ gate: 'referee', message: 'open must-fix' }] });
  // Non-exhausted DRAFT still requires READY.
  await assert.rejects(openRevision(paperStore, { paperId: meta.paperId }, { theme: 'structure' }), { code: 'PAPER_POLISH_REQUIRES_READY' });
  // Write 2 referee reviews (reaching DRAFT limit = 2): now openRevision succeeds and opens v2!
  await paperStore.writeJson(meta.paperId, 'versions/v1/reviews/referee-round-1.json', { role: 'paper-referee', round: 1, verdict: 'major-revision', summary: 'r1', issues: [], resolutions: [] });
  await paperStore.writeJson(meta.paperId, 'versions/v1/reviews/referee-round-2.json', { role: 'paper-referee', round: 2, verdict: 'major-revision', summary: 'r2', issues: [], resolutions: [] });
  const rev = await openRevision(paperStore, { paperId: meta.paperId }, { theme: 'structure', instructions: 'Fix remaining issue.' });
  assert.equal(rev.version, 'v2');
  assert.equal(rev.alreadyOpen, false);
  // Reopening the already-open polish version from an exhausted DRAFT returns alreadyOpen: true cleanly.
  const reopened = await openRevision(paperStore, { paperId: meta.paperId }, { theme: 'structure' });
  assert.equal(reopened.version, 'v2');
  assert.equal(reopened.alreadyOpen, true);
  // If v2 itself becomes an exhausted polish DRAFT, start_polish opens v3 instead of reopening v2 forever!
  await paperStore.markVersionDraft(meta.paperId, 'v2', { blockers: [{ gate: 'referee', message: 'still open' }] });
  await paperStore.writeJson(meta.paperId, 'versions/v2/reviews/referee-round-1.json', { role: 'paper-referee', round: 1, verdict: 'major-revision', summary: 'r1', issues: [], resolutions: [] });
  await paperStore.writeJson(meta.paperId, 'versions/v2/reviews/referee-round-2.json', { role: 'paper-referee', round: 2, verdict: 'major-revision', summary: 'r2', issues: [], resolutions: [] });
  const rev3 = await openRevision(paperStore, { paperId: meta.paperId }, { theme: 'structure', instructions: 'Round 3 fix.' });
  assert.equal(rev3.version, 'v3');
  assert.equal(rev3.alreadyOpen, false);
  // Even when v1 is frozen READY (currentVersion: 'v1'), reopening v3 (based on exhausted polish v2) returns alreadyOpen: true instead of forking v4 from v1.
  const metaWithReadyV1 = await paperStore.readPaperMeta(meta.paperId);
  metaWithReadyV1.currentVersion = 'v1';
  await paperStore.writeJson(meta.paperId, 'paper.json', metaWithReadyV1);
  const v1Status = await paperStore.readVersionStatus(meta.paperId, 'v1');
  await paperStore.writeJson(meta.paperId, 'versions/v1/status.json', { ...v1Status, status: 'READY', frozen: true, frozenAt: Date.now() });
  const reopenedV3 = await openRevision(paperStore, { paperId: meta.paperId }, { theme: 'structure' });
  assert.equal(reopenedV3.version, 'v3');
  assert.equal(reopenedV3.alreadyOpen, true);

  // Stop clears activeRuns immediately and cancels taskId WITHOUT triggering spurious tasks.fail even when handle.stop() resolves handle.done synchronously!
  const taskEvents = [];
  let failStop = false;
  let finishSecond;
  const dispatch = createPaperDispatch({
    sdk: {
      tasks: {
        async create() { return { taskId: failStop ? 'pt-2' : 'pt-1' }; },
        async cancel(id) { taskEvents.push(`cancel:${id}`); },
        async complete(id) { taskEvents.push(`complete:${id}`); },
        async fail(id) { taskEvents.push(`fail:${id}`); },
      },
    },
    paperStore,
    bindings: { register() {}, unregister() {}, updateVersion() {} },
    resolveRoleSelection: async () => ({ agentId: 'a-r', model: MODEL }),
    sessions: {
      start() {
        if (!failStop) {
          let resolveDone;
          const done = new Promise(res => { resolveDone = res; });
          return {
            done,
            stop: async () => {
              // Mirrors real createResearchSessions: handle.stop() resolves handle.done BEFORE returning!
              resolveDone({ state: 'stopped', error: 'EXPLICIT_STOP' });
              await Promise.resolve();
            },
          };
        }
        return {
          done: new Promise(res => { finishSecond = res; }),
          stop: async () => { throw new Error('stop rpc failed'); },
        };
      },
    },
  });
  const started = await dispatch.dispatch(
    { paperId: meta.paperId, activeVersion: 'v3', sessionPath: '/ed.jsonl' },
    { action: 'dispatch', role: 'reader', mode: 'skeleton-check', task: 'Check skeleton', async: true },
    { callToken: 'tok' },
  );
  assert.equal(started.status, 'running');
  const stopped = await dispatch.dispatch(
    { paperId: meta.paperId, activeVersion: 'v3', sessionPath: '/ed.jsonl' },
    { action: 'stop', runId: started.runId },
  );
  assert.equal(stopped.status, 'stopped');
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(taskEvents, ['cancel:pt-1'], 'normal stop must ONLY cancel taskId, never call tasks.fail first');
  const st = await dispatch.dispatch(
    { paperId: meta.paperId, activeVersion: 'v3', sessionPath: '/ed.jsonl' },
    { action: 'status' },
  );
  assert.equal(st.activeCount, 0);

  // If handle.stop() rejects, stop must NOT strand taskId via stopRequested: later completion settles task cleanly.
  failStop = true;
  const started2 = await dispatch.dispatch(
    { paperId: meta.paperId, activeVersion: 'v3', sessionPath: '/ed.jsonl' },
    { action: 'dispatch', role: 'reader', mode: 'skeleton-check', task: 'Check skeleton 2', async: true },
    { callToken: 'tok' },
  );
  await assert.rejects(dispatch.dispatch(
    { paperId: meta.paperId, activeVersion: 'v3', sessionPath: '/ed.jsonl' },
    { action: 'stop', runId: started2.runId },
  ), /stop rpc failed/);
  finishSecond({ state: 'completed', finalText: 'done' });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(taskEvents.includes('complete:pt-2'), 'task pt-2 must settle cleanly after failed stop');
});

test('U4 #6: project-report-service retries prepareHistory after transient list failure and heals damaged', async () => {
  let listAttempts = 0;
  const p = { meta: { projectId: 'project-u4-rep', state: 'ready', creator: { sessionId: 'c1', sessionPath: '/c1' } } };
  const svc = await createProjectReportService({
    sdk: {},
    store: {
      async list() {
        listAttempts++;
        if (listAttempts === 1) throw Object.assign(new Error('transient EIO'), { code: 'EIO' });
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
    },
    authorizeCreator: async () => {},
    projects: () => [p],
    getProject: () => p,
    assertLive: () => {},
    projectLocation: () => 'research/projects/project-u4-rep',
    deferHistoricalWork: true,
    isFreshProject: () => false,
  });

  // First call hits transient EIO -> damaged; second call MUST retry instead of staying poisoned forever!
  const missingReportId = 'report-00000000-0000-4000-8000-000000000001';
  await assert.rejects(
    svc.status(p, { reportId: missingReportId }, { callToken: 't', sessionPath: '/c1' }),
    { code: 'PROJECT_REPORT_NOT_FOUND' },
  );
  assert.equal(listAttempts, 1);
  assert.equal(svc.dashboardShutdownIdle(), false, 'project should be damaged after transient EIO');
  await assert.rejects(
    svc.status(p, { reportId: missingReportId }, { callToken: 't', sessionPath: '/c1' }),
    { code: 'PROJECT_REPORT_NOT_FOUND' },
  );
  assert.equal(listAttempts, 2);
  assert.equal(svc.dashboardShutdownIdle(), true, 'project should heal damaged and open history on retry');
  await svc.dispose();
});

test('U4 #7: horizons/dialogue settleFailure settles cleanly when tasks.create failed before creating a task', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u4-hz-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const sdk = {
    dataDir,
    sessions: {
      async get() { return { ok: true, session: { sessionId: 'caller-s1', path: '/caller.jsonl', ownerPluginId: null, lifecycle: 'active' } }; },
      async send() { throw new Error('should not be called'); },
    },
    tasks: {
      async create() { throw new Error('task create rejected before persistence'); },
      async list() { return []; },
      async get() { return null; },
      async complete() {},
      async fail() {},
    },
  };
  const dialogue = createHorizonDialogue({
    sdk,
    projects: {
      async horizonTarget(projectId) {
        return { projectId, sessionId: 'main-s1', agentId: 'a-main', assertCurrent() {} };
      },
      async prepareHorizonReply() { return true; },
    },
  });
  const res = await dialogue.ask(
    { role: 'operator', agentId: 'session-' + 'a'.repeat(24) },
    { projectId: 'project-u4-hz', mode: 'discussion', body: 'Hello', idempotencyKey: 'k1' },
    { callToken: 'tok', sessionPath: '/caller.jsonl', sessionId: 'caller-s1' },
    () => true,
  );
  assert.equal(res.status, 'failed');
  assert.equal(res.settlement, undefined);
  assert.equal(res.cleanupPending, undefined, 'must NOT leave cleanupPending true when zero Host tasks were created');
});

test('U4 #8: Python Core tolerates OS ancestor symlink on data_dir and prunes old completed UUID journals at capacity', async (t) => {
  const realBase = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u4-py-real-')));
  const dataReal = path.join(realBase, 'data');
  await fs.mkdir(dataReal, { recursive: true, mode: 0o700 });
  const linkBase = path.join(os.tmpdir(), `hana-u4-py-link-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.symlink(realBase, linkBase);
  t.after(async () => {
    await fs.rm(linkBase, { force: true });
    await fs.rm(realBase, { recursive: true, force: true });
  });

  const pyScript = `
import json, os, sys, uuid
from pathlib import Path
from unittest.mock import patch
from hana_math_engine import research as r

link_data = sys.argv[1]
real_data = sys.argv[2]

# 1) Dispatch through OS-ancestor-symlinked data_dir succeeds!
req = {
    'schemaVersion': 1,
    'requestId': str(uuid.uuid4()),
    'operation': 'fact_list',
    'context': {'projectId': 'project-u4-py', 'runId': 'run-1', 'role': 'main', 'author': 'main'},
    'arguments': {},
}
res = r.dispatch(link_data, req)
assert res['ok'] is True, f'ancestor symlink dispatch failed: {res}'

# 2) Direct symlinked data_dir itself is STILL rejected!
direct_link = Path(real_data).parent / 'direct-link'
os.symlink(real_data, direct_link)
res_bad = r.dispatch(str(direct_link), {**req, 'requestId': str(uuid.uuid4())})
assert res_bad['ok'] is False and res_bad['error']['code'] == 'unsafe_path', f'direct symlink must fail: {res_bad}'

# 3) Real ended UUID journals produced by dispatch() above keep=256 are pruned under capacity pressure, while started journals stay untouched!
control = Path(real_data) / 'context' / 'projects' / 'project-u4-py' / 'research' / 'control'
started_file = control / f'{uuid.uuid4()}.json'
started_file.write_text(json.dumps({'state': 'started'}))
for i in range(265):
    mres = r.dispatch(real_data, {
        'schemaVersion': 1,
        'requestId': str(uuid.uuid4()),
        'operation': 'local_memory_append',
        'context': {'projectId': 'project-u4-py', 'runId': 'run-1', 'role': 'worker', 'author': 'w1'},
        'arguments': {'text': f'note {i}'},
    })
    assert mres['ok'] is True, f'local_memory_append {i} failed: {mres}'
with patch.object(r, 'MAX_CONTROL_ENTRIES', 265):
    r.check_control_capacity(control, 'local_memory_append')
assert started_file.exists(), 'started journal must never be pruned'
remaining_json = [p for p in control.iterdir() if p.suffix == '.json']
assert len(remaining_json) <= 258, f'expected real ended journals pruned, got {len(remaining_json)}'
print('PY_OK')
`;
  const { stdout } = await execFileAsync('/Users/austin/.local/bin/python3.12', ['-B', '-c', pyScript, path.join(linkBase, 'data'), dataReal], {
    env: { ...process.env, PYTHONPATH: path.resolve('engine/src') },
  });
  assert.match(stdout, /PY_OK/);
});
