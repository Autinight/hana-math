// Read-only software Host/store fixtures; no actual App/session/Goal or mathematics.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { auditVerificationReads } from '../packages/hana-math/verification-read-audit.mjs';
import { sha256 } from '../packages/hana-math/verification-read-evidence.mjs';
const ids = { projectId: 'project-fixture', runId: 'run-fixture', workerId: 'person-' + '1'.repeat(32), submissionId: 'submission-fixture' };
const root = '/fixture/private-app', fid = 'a'.repeat(16), raw = 'opaque canonical Markdown\n';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const turn = () => new Promise(setImmediate);
async function until(fn) { for (let i = 0; i < 100; i++) { if (fn()) return; await turn(); } assert.fail('Fixture did not reach expected boundary'); }
function fixture(identity = ids) {
  const ids = identity;
  const absolute = relative => path.posix.join(root, relative);
  const candidateFile = `research/runs/${ids.runId}/submissions/${ids.submissionId}/candidate.json`;
  const cwd = absolute(`context/projects/${ids.projectId}/research/${ids.runId}/verifiers/${ids.submissionId}`), workerCwd = absolute(`context/projects/${ids.projectId}/workers/${ids.workerId}`);
  const selection = role => ({ role, source: 'saved-role', agentId: 'saved-' + role, model: { id: 'opaque', provider: 'fixture' } });
  const binding = (role, cwd) => ({ projectId: ids.projectId, runId: ids.runId, role, agentId: 'saved-' + role, author: 'saved-' + role,
    cwd, sessionId: role + '-sid', sessionPath: '/private-host/' + role + '.jsonl', active: true, ...(role === 'worker' ? { workerId: ids.workerId } : { submissionId: ids.submissionId }) });
  const worker = { role: 'worker', agentId: 'saved-worker', cwd: workerCwd, sessionId: 'worker-sid', sessionPath: '/private-host/worker.jsonl', binding: binding('worker', workerCwd) };
  const verifier = { role: 'verifier', agentId: 'saved-verifier', cwd, sessionId: 'verifier-sid', sessionPath: '/private-host/verifier.jsonl', binding: binding('verifier', cwd),
    submissionId: ids.submissionId, kind: 'math-research:run-fixture:1', state: 'completed', active: false, cleanupPending: false, finalizing: false, setupPending: false, sendPending: false, sendState: 'accepted', modelStopReason: 'stop', error: null };
  const meta = { ...ids, schemaVersion: 2, mode: 'project-worker', assignmentVersion: 3,
    privateAssignment: { kind: 'goal', objectiveId: 'obj-a', person: ids.workerId, projectId: ids.projectId, attempt: ids.runId, romanName: 'Iris', version: 3 },
    selections: { worker: { ...selection('worker'), source: 'private-pool', romanName: 'Iris' }, verifier: selection('verifier') },
    sessions: [worker, verifier], submissions: [{ submissionId: ids.submissionId, candidateFile, workerSessionId: worker.sessionId,
      workerAgentId: worker.agentId, assignmentVersion: 2, state: 'rejected' }] };
  worker.assignmentVersion = 2;
  Object.assign(worker.binding, { author: ids.workerId, romanName: 'Iris', assignmentVersion: 2 });
  const candidate = { assignmentVersion: 2, binding: { projectId: ids.projectId, runId: ids.runId, workerId: ids.workerId, role: 'worker', author: 'Iris' },
    arguments: { statement: 'SECRET candidate statement', proof: 'SECRET proof body', predecessors: [fid] },
    prepared: { candidateDigest: 'b'.repeat(64), predecessorDigests: { [fid]: sha256(raw) }, precheck: { passed: true } } };
  const host = { sessionId: verifier.sessionId, path: verifier.sessionPath, ownerPluginId: 'hana-math', namespace: 'app', visibility: 'plugin_private', agentId: verifier.agentId, cwd, kind: verifier.kind, lifecycle: 'active' };
  const canonical = absolute(`context/projects/${ids.projectId}/shared/fact_graph/facts/${fid}.md`);
  const response = { sessionId: host.sessionId, leafId: 'b', entries: [
    { id: 'a', parentId: null, type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'read-call', name: 'read', arguments: { path: canonical } }] } },
    { id: 'b', parentId: 'a', type: 'message', message: { role: 'toolResult', toolCallId: 'read-call', toolName: 'read', isError: false, content: [{ type: 'text', text: raw }], details: { truncation: { truncated: false } } } },
  ] };
  const calls = [], hooks = {}; let authorized = true;
  const sdk = { sessions: {
    async get(ref) { calls.push(['get', ref]); assert.deepEqual(ref, { sessionId: 'verifier-sid' }); if (hooks.get) await hooks.get(); return { session: structuredClone(host) }; },
    async list() { throw Object.assign(new Error('Session index exceeds 32 MiB'), { code: 'APP_RPC_MESSAGE_TOO_LARGE' }); },
    async entries(ref) { calls.push(['entries', ref]); assert.deepEqual(ref, { sessionId: 'verifier-sid', scope: 'own' }); if (hooks.entries) await hooks.entries(); return response; },
    send() { assert.fail('No send'); }, abort() { assert.fail('No abort'); }, create() { assert.fail('No create'); },
  }, tools: { invoke() { assert.fail('No tool invoke'); } }, runtime: { execute() { assert.fail('No runtime'); } } };
  const store = { absolute, async read(file) { calls.push(['read', file]); assert.equal(file, candidateFile, 'No worker memory, session file or current graph reads'); if (hooks.read) await hooks.read(); return Buffer.from(JSON.stringify(candidate)); },
    write() { assert.fail('No write'); }, readJson() { assert.fail('Only bounded candidate bytes'); }, list() { assert.fail('No storage scans'); }, mkdir() { assert.fail('No mkdir'); } };
  const recheck = async () => { calls.push(['recheck']); if (hooks.recheck) await hooks.recheck(); if (!authorized) throw Object.assign(new Error('SECRET authority detail'), { code: 'PROJECT_OWNER_DENIED' }); };
  return { meta, verifier, worker, candidate, host, response, sdk, store, calls, hooks, deny() { authorized = false; },
    run: () => auditVerificationReads(sdk, { identity: ids, getMeta: () => meta, store, recheck }) };
}
function privateFree(value) { assert.doesNotMatch(JSON.stringify(value), /SECRET|private-host|private-app|candidate statement|proof body|canonical Markdown/); }
test('a rejected proof can have confirmed reads even when the session index is too large', async () => {
  const f = fixture();
  const dto = await f.run(); privateFree(dto);
  assert.equal(dto.coverage, 'complete'); assert.equal(dto.verifierSessionId, 'verifier-sid'); assert.equal(dto.predecessors[0].exactMatchCount, 1);
  assert.equal(dto.verdictTiming, 'not-established'); assert.equal(dto.currentGraphValidity, 'not-queried'); assert.equal(dto.hostMaterializationBounded, false);
});
test('private review evidence uses the author and assignment bound to that submission', async () => {
  const f = fixture();
  for (const [target, key, wrong] of [
    [f.candidate, 'assignmentVersion', 3], [f.meta.privateAssignment, 'romanName', 'Ada'],
    [f.candidate.binding, 'author', 'foreign'], [f.candidate.prepared, 'predecessorDigests', {}],
  ]) {
    const value = target[key];
    target[key] = wrong;
    assert.equal((await f.run()).coverage, 'unavailable', key);
    target[key] = value;
  }
});
test('a submission from another project cannot grant access to files or messages', async () => {
  const f = fixture();
  f.meta.projectId = 'foreign';
  const dto = await f.run();
  assert.equal(dto.coverage, 'unavailable');
  assert.equal(f.calls.some(c => c[0] === 'entries' || c[0] === 'read'), false);
});
test('an unfinished review or foreign Host session cannot supply read evidence', async () => {
  const f = fixture();
  f.verifier.state = 'running';
  assert.equal((await f.run()).coverage, 'unavailable');
  const other = fixture();
  other.host.ownerPluginId = 'foreign';
  assert.equal((await other.run()).coverage, 'unavailable');
  for (const run of [f, other]) assert.equal(run.calls.some(c => c[0] === 'entries'), false);
});
test('entries response must name the exact independently confirmed SID', async () => {
  const f = fixture(); f.response.sessionId = 'foreign'; const dto = await f.run(); assert.deepEqual(dto.reasons, ['ENTRIES_SESSION_MISMATCH']); assert.equal(dto.predecessors.length, 0); privateFree(dto);
});
test('a changed candidate invalidates the observed matches', async () => {
  const f = fixture(); f.hooks.entries = () => { f.candidate.arguments.proof += 'changed'; };
  const dto = await f.run(); assert.deepEqual(dto.reasons, ['CANDIDATE_CHANGED']); assert.equal(dto.predecessors.length, 0); privateFree(dto);
});
test('withdrawing access while entries are loading prevents disclosure', async () => {
  const f = fixture();
  f.hooks.entries = () => f.deny();
  await assert.rejects(f.run(), { code: 'PROJECT_OWNER_DENIED' });
});
test('API errors do not mask later permission denial or leak raw details', async () => {
  const f = fixture(); f.hooks.entries = () => { f.deny(); throw new Error('SECRET raw SDK failure'); };
  await assert.rejects(f.run(), { code: 'PROJECT_OWNER_DENIED' });
  const g = fixture(); g.hooks.entries = () => { throw Object.assign(new Error('SECRET permission'), { code: 'APP_CAPABILITY_DENIED', kind: 'permission' }); };
  await assert.rejects(g.run(), error => { privateFree(error); assert.equal(error.message, 'APP_CAPABILITY_DENIED'); return error.code === 'APP_CAPABILITY_DENIED'; });
});
test('missing entries API and ordinary API failure are bounded unavailable evidence', async () => {
  const f = fixture(); delete f.sdk.sessions.entries; const dto = await f.run(); assert.deepEqual(dto.reasons, ['ENTRIES_UNSUPPORTED']); privateFree(dto);
  const g = fixture(); g.hooks.entries = () => { throw new Error('SECRET private provider failure'); }; const failed = await g.run(); assert.deepEqual(failed.reasons, ['HOST_OR_RECORD_UNAVAILABLE']); privateFree(failed);
});
test('no predecessors never requests entries, even if the API is absent', async () => {
  const f = fixture(); f.candidate.arguments.predecessors = null; f.candidate.prepared.predecessorDigests = {}; delete f.sdk.sessions.entries;
  const dto = await f.run(); assert.equal(dto.coverage, 'not-needed'); assert.equal(dto.verifierSessionId, 'verifier-sid'); assert.deepEqual(dto.predecessors, []); assert.equal(f.calls.some(c => c[0] === 'entries'), false);
});
test('a late verifier response cannot supply evidence after timeout', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const f = fixture(), gate = deferred(); let entered = false;
  f.hooks.entries = async () => { entered = true; await gate.promise; };
  const work = f.run(); await until(() => entered); t.mock.timers.tick(10000);
  const dto = await work; assert.deepEqual(dto.reasons, ['READ_TIMEOUT']); assert.equal(dto.verifierSessionId, null); assert.deepEqual(dto.predecessors, []);
  gate.resolve();
  await turn();
  assert.deepEqual(dto.predecessors, []);
  privateFree(dto);
});
