// Synthetic fixtures only. No live calls, stored sessions, or App activation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fixture, origin } from '../../tests/helpers/project-service-fixture.mjs';
import { createContextStore } from '../../packages/hana-math/context-service.mjs';
import { researchModeGuidance } from '../../packages/hana-math/research-mode.mjs';
import { mainFrame, preStep, route, scopeKey, wake, WakeIndex, workerKickoff } from './projection.mjs';

const owner = { active: true, role: 'main', projectId: 'project-a', goalId: 'goal-a', generation: 2,
  sessionId: 'sid', sessionPath: '/fixture/main.jsonl' };
const session = { sessionId: owner.sessionId, sessionPath: owner.sessionPath };
const goal = { ...owner, main: session, state: 'active', due: { control: null, audit: null } };
const roster = { scope: scopeKey(owner), revision: 1, mode: 'default', observedAt: 1, free: 1,
  workers: [{ key: 'alpha', authorized: true, state: 'idle', prompt: 'private prompt' },
    { key: 'forbidden', authorized: false, state: 'idle' }] };
const event = { kind: 'worker_handoff', projectId: 'project-a', workerId: 'worker-1', runId: 'run-1' };
const ok = { ...session, accepted: true };
const sha = x => createHash('sha256').update(x).digest('hex');

test('current Goal controller: accepted kickoff is not ACK; exact control and audit survive separate acknowledgement', async t => {
  const f = await fixture(t);
  const { projectId, context } = await f.create({ problem: 'synthetic theorem' });
  const g = await f.service.goal('status', { projectId }, origin);
  const binding = { ...owner, projectId, generation: g.generation, goalId: g.goalId,
    sessionId: g.main.sessionId, sessionPath: g.main.sessionPath };
  const board = { ...roster, scope: scopeKey(binding) };
  const view = mainFrame(binding, g, board);
  assert.equal(f.calls.sends.length, 1);
  assert.ok(g.due.control.notified && g.due.audit.notified);
  assert.ok(wake(view, 'review').includes(researchModeGuidance('default', 'control+audit')));
  const { controlAt, auditAt, ...ref } = view.reviewKey;
  const invoke = (action, extra = {}) => f.service.mainGoal(action, { ...ref, ...extra }, context);
  await assert.rejects(invoke('wait'), { code: 'MAIN_CONTROL_DUE_UNACKNOWLEDGED' });
  await assert.rejects(invoke('acknowledge', { controlAt: controlAt + 1 }), { code: 'MAIN_CONTROL_ACK_MISMATCH' });
  const next = await invoke('acknowledge', { controlAt });
  const rebuilt = mainFrame(binding, JSON.parse(JSON.stringify(next)), { ...board, revision: 2 });
  assert.deepEqual(rebuilt.due, { auditAt });
  assert.ok(wake(rebuilt, 'recover').includes(researchModeGuidance('default', 'audit')));
  await assert.rejects(invoke('wait'), { code: 'MAIN_CONTROL_DUE_UNACKNOWLEDGED' });
  await invoke('acknowledge', { auditAt });
  assert.equal((await invoke('wait')).waiting, true);
});

test('ordinary Worker receives task directly from the verified receipt; a newer valid assignment cannot replace the pinned run input', async t => {
  const f = await fixture(t, { multiWorker: true });
  const { projectId, context } = await f.create({ problem: 'synthetic theorem', workers: 2, startGoal: false });
  const workerId = 'worker-1', runId = 'run-fixture';
  const task = 'Determine the equality case. 保留所有前提。';
  await f.service.assign({ task, workerId }, context);
  const store = createContextStore(f.dataDir);
  const binding = { active: true, role: 'worker', projectId, workerId, runId,
    cwd: join(f.dataDir, 'context/projects', projectId, 'workers', workerId) };
  const pinned = { projectId, workerId, runId, sha256: sha(task + '\n') };
  const first = (pin = pinned, maxBytes) => workerKickoff(store, binding, () => {}, pin, maxBytes);
  assert.equal(JSON.parse(await first()).target, task + '\n');
  await assert.rejects(first({ ...pinned, runId: 'other' }), /WRONG_RUN/);
  await assert.rejects(first(pinned, 10), /NEED_VERIFIED_PAGING/);
  await f.service.assign({ task: 'second assignment', workerId }, context);
  await assert.rejects(first(), /ASSIGNMENT_CHANGED/);
});

test('no cross-session projection, stale generations, inactive Main, recovery errors, or credential fields', () => {
  const f = mainFrame(owner, goal, roster);
  assert.doesNotMatch(f.content, /private prompt|forbidden|fixture|sessionPath|sessionId/);
  for (const foreign of [{ sessionPath: '/wrong' }, { sessionId: 'other' }, { sessionId: null }]) {
    assert.equal(preStep({ session: { ...session, ...foreign }, messages: [] }, owner, f), undefined);
  }
  for (const other of [{ generation: 3 }, { active: false }, { role: 'verifier' }, { projectId: 'elsewhere' }]) {
    assert.equal(preStep({ session, messages: [] }, { ...owner, ...other }, f), undefined);
  }
  assert.equal(preStep({ session, messages: [], signal: AbortSignal.abort() }, owner, f), undefined);
  assert.throws(() => mainFrame(owner, { ...goal, persistenceFailed: true }, roster), /SCOPE/);
  assert.throws(() => mainFrame(owner, goal, { ...roster, dirty: true }), /SCOPE/);
  assert.throws(() => mainFrame(owner, { ...goal, historicalDeferred: true }, roster), /SCOPE/);
  assert.throws(() => mainFrame(owner, { ...goal, due: { control: { generation: 1, at: 12 }, audit: null } }, roster), /STALE_DUE/);
  assert.throws(() => mainFrame(owner, goal, { ...roster, workers: [roster.workers[0], roster.workers[0]] }), /AMBIGUOUS/);
});

test('routing is sparse, opt-in and separate from scheduled wakes and bound status reads', () => {
  const frame = mainFrame(owner, goal, roster);
  const input = { frame, trigger: 'step' };
  assert.deepEqual(route({ ...input, changed: true }), {});
  assert.deepEqual(route({ ...input, hook: true }), {});
  assert.equal(route({ ...input, hook: true, recovering: true }).overlay, frame);
  assert.equal(route({ ...input, hook: true, changed: true }).overlay, frame);
  assert.equal(route({ frame, trigger: 'status' }).status, frame.content);
  assert.match(route({ frame, trigger: 'event', changed: true }).text, /Refresh bound status/);
  assert.equal(route({ frame, trigger: 'continue' }).text, route({ frame, trigger: 'continue', hook: true }).text);
});

test('1000 steps: one projection, immutable input including tool pairs, stable frame for the same revision', t => {
  const history = [{ role: 'user', content: 'start' }];
  let bytes = 0;
  for (let i = 1; i <= 1000; i++) {
    history.push({ role: 'assistant', content: [{ type: 'toolCall', id: `call-${i}` }] },
      { role: 'toolResult', toolCallId: `call-${i}`, content: [] });
    const frame = mainFrame(owner, goal, { ...roster, revision: i, observedAt: i });
    const { messages } = preStep({ session, messages: history }, owner, frame);
    assert.equal(messages.length, history.length + 1);
    assert.ok(messages.slice(0, -1).every((m, j) => m === history[j]));
    assert.equal(messages.at(-2).toolCallId, `call-${i}`);
    assert.equal(JSON.parse(messages.at(-1).content.split('\n')[1]).revision, i);
    assert.equal(preStep({ session, messages }, owner, frame), undefined);
    assert.deepEqual(preStep({ session, messages: history }, owner, frame).messages.at(-1), messages.at(-1));
    bytes += Buffer.byteLength(frame.content);
  }
  assert.equal(history.filter(m => m.role === 'custom').length, 0);
  t.diagnostic(`1000 synthetic projections: ${bytes} UTF-8 bytes across requests, 0 frames written to input history`);
});

test('without a hook: Beat remains substantive, ordinary wake carries references, not a roster dump or recurring tutorial', () => {
  const active = { ...goal, due: { control: { generation: 2, at: 123, notified: false }, audit: null } };
  const f = mainFrame(owner, active, roster);
  assert.match(wake(f, 'review'), /30m control/);
  assert.match(wake(f, 'event', ['terminal/run-1']), /controlAt.*123/);
  assert.doesNotMatch(wake(f, 'event', ['terminal/run-1']), /fact_prune_preview|alpha|forbidden/);
  assert.throws(() => wake(f, 'event', ['untrusted task description']), /INVALID_REFS/);
  assert.throws(() => wake(mainFrame(owner, goal, roster), 'review'), /NO_REVIEW/);
});

test('event coalescing preserves different runs, different facts, overflow and arrivals after reserve', () => {
  const x = new WakeIndex(owner);
  assert.ok(x.record(owner, event));
  assert.equal(x.record(owner, { ...event, kind: 'worker_exited' }), false);
  assert.throws(() => x.record(owner, { ...event, refinementBranchId: 'r' }), /FOREIGN/);
  for (let i = 0; i < 20; i++) x.record(owner, { ...event, kind: 'fact_accepted', factId: i.toString(16).padStart(16, '0') });
  const batch = x.reserve(owner, 'send-1');
  assert.equal(batch.length, 8);
  x.record(owner, { ...event, runId: 'run-2' });
  assert.throws(() => x.settle({ ...owner, generation: 3 }, 'send-1', ok), /STALE/);
  x.settle(owner, 'send-1', ok);
  assert.equal(x.snapshot().unread.length, 22);
  assert.equal(x.snapshot().queue.length, 14);
  assert.equal(x.snapshot().queue.at(-1), 'terminal/run-2');
  assert.throws(() => x.reserve(owner, 'send-1'), /REUSED/);
});

test('crash image and uncertain receipt: no automatic resend, no cross-generation replay', () => {
  const a = new WakeIndex(owner);
  a.record(owner, event); a.reserve(owner, 'send-a');
  const image = JSON.parse(JSON.stringify(a.snapshot()));
  assert.throws(() => new WakeIndex({ ...owner, generation: 3 }, image), /STALE_OWNER/);
  const b = new WakeIndex(owner, image);
  assert.throws(() => b.reserve(owner, 'send-b'), /RECONCILE/);
  assert.equal(b.settle(owner, 'send-a', { ...ok, sessionPath: '/different' }), 'reconcile');
  assert.throws(() => b.reserve(owner, 'send-b'), /RECONCILE/);
  assert.equal(b.settle(owner, 'send-a', { ...session, accepted: false }), 'not-accepted');
  assert.deepEqual(b.reserve(owner, 'send-b'), ['terminal/run-1']);
  assert.throws(() => b.settle(owner, 'send-a', ok), /STALE/);
  b.settle(owner, 'send-b', ok);
  assert.equal(b.snapshot().unread.length, 1);
  b.reviewed(owner, 'terminal/run-1');
  assert.equal(b.snapshot().unread.length, 0);
});

test('next-step receipt suppresses only an unsent terminal hint, not facts, in-flight sends or business review', () => {
  const x = new WakeIndex(owner);
  const run = { projectId: owner.projectId, owner: session, runId: 'run-1', taskId: 'task-1', attemptId: 'a' };
  const receipt = { state: 'delivered', delivered: true, taskId: 'task-1', attemptId: 'a' };
  x.record(owner, event);
  const fact = { ...event, kind: 'fact_accepted', factId: 'a'.repeat(16) };
  x.record(owner, fact);
  for (const diff of [{ delivered: false }, { state: 'published' }, { taskId: 'other' }, { attemptId: 'old' }]) {
    assert.throws(() => x.delivered(owner, run, { ...receipt, ...diff }), /BAD_DELIVERY/);
  }
  assert.ok(x.delivered(owner, run, receipt));
  assert.deepEqual(x.reserve(owner, 'send-1'), ['fact/run-1/' + fact.factId]);
  assert.equal(x.snapshot().unread.length, 2);
  const y = new WakeIndex(owner);
  y.record(owner, event); y.reserve(owner, 'send-a');
  assert.equal(y.delivered(owner, run, receipt), false);
  assert.equal(y.snapshot().queue.length, 1);
  y.settle(owner, 'send-a', { ...session, accepted: false });
  assert.equal(y.snapshot().queue.length, 0);
  assert.equal(y.snapshot().unread.length, 1);
  // Production can check Host delivery before the terminal run event is emitted.
  const z = new WakeIndex(owner);
  z.delivered(owner, run, receipt);
  const restored = new WakeIndex(owner, z.snapshot());
  assert.ok(restored.record(owner, event));
  assert.deepEqual(restored.reserve(owner, 'send-after-delivery'), []);
  assert.equal(restored.snapshot().unread.length, 1);
});

test('4 simulated hours: full guidance retained at every due point, no periodic tutorial on progress-only ticks', t => {
  let oldGuidance = 0, newWake = 0, reviews = 0, ordinary = 0;
  for (let minute = 1; minute <= 240; minute++) {
    const control = minute % 30 === 0, audit = minute % 240 === 0;
    const due = { control: control ? { at: minute, generation: 2 } : null, audit: audit ? { at: minute, generation: 2 } : null };
    const f = mainFrame(owner, { ...goal, due }, { ...roster, revision: minute });
    const kind = control ? 'review' : minute % 3 === 0 ? 'event' : 'continue';
    const baseline = researchModeGuidance('default', control ? audit ? 'control+audit' : 'control' : kind);
    const text = wake(f, kind, kind === 'event' ? [`terminal/run-${minute}`] : []);
    oldGuidance += Buffer.byteLength(baseline);
    newWake += Buffer.byteLength(text);
    if (control) { reviews++; assert.ok(text.includes(baseline)); }
    else { ordinary++; assert.doesNotMatch(text, /fact_prune_preview/); }
  }
  assert.deepEqual([reviews, ordinary], [8, 232]);
  t.diagnostic(`synthetic 240 wakes: old strategy field ${oldGuidance} bytes, candidate wake texts ${newWake} bytes (no pre-step; not whole model traffic)`);
});
