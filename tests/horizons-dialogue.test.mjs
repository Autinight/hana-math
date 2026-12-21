import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { createHorizonAccess } from '../packages/hana-math/horizons/access.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonDialogue } from '../packages/hana-math/horizons/dialogue.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerHorizonTools } from '../packages/hana-math/horizons/tools.mjs';

const question = { action: 'ask', mode: 'discussion', body: 'Where is the boundary count used?', idempotencyKey: 'which-step' };
const director = 'ordinary-user-agent';
const denied = { code: 'HORIZONS_DIALOGUE_DENIED' };

async function mainOf(f, projectId) {
  return JSON.parse(await readFile(path.join(f.dataDir, 'research/projects', projectId, 'project.json'))).main;
}

async function grant(f, projectId) {
  await f.service.privateProjectSettings('authorize', { projectId, researchers: [], capacity: 1, expectedRevision: 0 }, () => {});
}

async function setup(t, { bind = true, toolAliases, legacy } = {}) {
  const f = await fixture(t, { privatePool: true, recoveryIdle: true, toolAliases });
  const p = await f.create({ problem: 'Which boundaries?', startGoal: false });
  await grant(f, p.projectId);
  await f.service.goal('start', { projectId: p.projectId, authorized: true,
    ...(legacy && { restartAuthorization: { resume: 'preserve-budget' } }) }, origin);
  await t.waitFor(async () => assert.equal((await f.service.horizonReceipt(p.projectId, origin)).startup.state, 'accepted'));
  p.main = await mainOf(f, p.projectId);
  const { sdk, dataDir } = f;
  f.agents.push({ id: director, state: 'active', deletedAt: null, visibility: 'public', ownerPluginId: null });
  const bucket = new Map();
  sdk.storage = { agent: () => bucket };
  sdk.tasks.list = async options => { assert.deepEqual(options, { scope: 'own' }); return structuredClone([...f.tasks.values()]); };
  const access = createHorizonAccess(sdk), archive = createHorizonArchive({ dataDir });
  if (bind) await access.bind({ agentId: director, expectedRevision: 0 });
  let turn;
  if (legacy) {
    await f.service.dispose();
    const file = path.join(dataDir, 'research/projects', p.projectId, 'project.json');
    const meta = JSON.parse(await readFile(file));
    const saved = meta.main.toolSelection, { sessionId, requested } = saved;
    const base = requested.filter(name => name !== 'math_horizons_dialogue');
    if (legacy !== 'withdraw') saved.resolved = (await sdk.sessions.setActiveTools({ sessionId, toolNames: base })).toolNames;
    if (legacy !== 'enable') saved.requested = base;
    if (legacy !== 'base') {
      turn = deferSelection(sdk.sessions);
      const pending = await sdk.sessions.setActiveTools({ sessionId, toolNames: saved.requested });
      saved.effective = pending.effective;
      saved.pendingToolNames = pending.pendingToolNames;
      if (legacy === 'enable') saved.replyAlias = saved.pendingToolNames.find(name => !saved.resolved.includes(name));
    }
    await writeFile(file, JSON.stringify(meta));
    await f.open();
  }
  const reopen = () => createHorizonDialogue({ sdk, projects: f.service, access });
  const dialogue = reopen();
  function execute(input, context = origin, service = dialogue) {
    return access.withDirector(context, (actor, guard) => service[input.action](actor, input, context, guard));
  }
  const ask = (changes, service) => execute({ ...question, projectId: p.projectId, ...changes }, origin, service);
  const check = (requestId, context, service) => execute({ action: 'check', requestId }, context, service);
  const reply = (requestId, body, context = p.context) => dialogue.main({ action: 'reply', requestId, body }, context);
  return { f, p, sdk, access, archive, dialogue, reopen, ask, check, reply, turn };
}

function deferSelection(sessions, onSet) {
  const { setActiveTools, getToolSelection } = sessions;
  let pending;
  sessions.setActiveTools = async input => {
    const current = pending ?? await getToolSelection(input);
    const target = await setActiveTools(input);
    pending = { ...current, effective: 'next-turn', pendingToolNames: target.toolNames };
    await onSet?.(pending);
    return structuredClone(pending);
  };
  sessions.getToolSelection = async input => pending ? structuredClone(pending) : getToolSelection(input);
  return { apply() { pending = null; }, get pending() { return pending; } };
}

async function modeDelivery(t, { f, p }, researchMode = 'focused') {
  const { projectId } = p, before = f.calls.sends.length;
  assert.equal((await f.service.setResearchMode({ projectId, researchMode }, origin)).notificationQueued, true);
  let goal, recipients;
  await t.waitFor(async () => {
    goal = await f.service.goal('status', { projectId }, origin);
    recipients = f.calls.sends.slice(before).filter(send => send.deliverAs === 'steer').map(send => send.sessionId);
    assert.ok(goal.state !== 'active' || recipients.length);
  });
  return { state: goal.state, error: goal.error, recipients };
}

for (const legacy of ['enable', 'withdraw']) test(`Main receives mode changes across a saved next-turn reply ${legacy}`, async t => {
  const h = await setup(t, { legacy });
  await h.f.service.activateRestarts();
  const delivered = { state: 'active', error: null, recipients: [h.p.main.sessionId] };
  assert.deepEqual(await modeDelivery(t, h), delivered);
  h.turn.apply();
  assert.deepEqual(await modeDelivery(t, h, 'default'), delivered);
  assert.equal((await h.ask()).status, 'accepted');
});

for (const recovery of ['restart', 'resume']) test(`legacy Main upgrades before ${recovery} without scanning historical reply tasks`, async t => {
  const h = await setup(t, { legacy: 'base', toolAliases: new Map([['math_horizons_dialogue', 'opaque-reply']]) });
  const { sdk, f, p } = h;
  const sets = t.mock.method(sdk.sessions, 'setActiveTools');
  const list = t.mock.method(sdk.tasks, 'list', async () => { throw new Error('unrelated task history unavailable'); });
  const send = sdk.sessions.send, before = f.calls.sends.length;
  let atWake;
  sdk.sessions.send = async input => {
    atWake = (await mainOf(f, p.projectId)).toolSelection;
    return send(input);
  };
  if (recovery === 'restart') await f.service.activateRestarts();
  else await f.service.goal('resume', { projectId: p.projectId }, origin);
  await t.waitFor(() => assert.equal(f.calls.sends.length, before + 1));
  const saved = (await mainOf(f, p.projectId)).toolSelection;
  assert.deepEqual(atWake, saved);
  assert.ok(saved.requested.includes('math_horizons_dialogue'));
  assert.equal(saved.replyAlias, 'opaque-reply');
  assert.deepEqual(saved.resolved, (await sdk.sessions.getToolSelection({ sessionId: p.main.sessionId })).toolNames);
  const first = await h.ask();
  assert.equal(first.status, 'accepted');
  assert.equal((await h.reply(first.requestId, 'Done.')).settlement, 'completed');
  assert.equal(sets.mock.callCount(), 1);
  assert.equal(list.mock.callCount(), 0);
});

test('busy legacy Main saves one deferred upgrade, refuses premature mail and still receives mode changes', async t => {
  const h = await setup(t, { legacy: 'base' });
  const { f, sdk, p } = h, entered = defer(), release = defer();
  const sets = t.mock.method(sdk.sessions, 'setActiveTools');
  const turn = deferSelection(sdk.sessions, () => { entered.resolve(); return release.promise; });
  const before = f.calls.sends.length;
  const request = h.ask();
  await entered.promise;
  const activation = f.service.activateRestarts();
  release.resolve();
  const failed = await request;
  assert.equal(failed.status, 'failed');
  assert.equal(f.tasks.get(failed.taskId).status, 'failed');
  assert.equal((await mainOf(f, p.projectId)).toolSelection.effective, 'next-turn');
  await activation;
  assert.equal((await h.ask({ idempotencyKey: 'still-busy' })).status, 'failed');
  assert.ok(!f.calls.sends.slice(before).some(send => send.text.includes('Director ·')));
  assert.deepEqual(await modeDelivery(t, h), { state: 'active', error: null, recipients: [p.main.sessionId] });
  turn.apply();
  assert.deepEqual(await h.ask({}, h.reopen()), failed);
  assert.equal((await h.ask({ idempotencyKey: 'after-apply' })).status, 'accepted');
  assert.equal(sets.mock.callCount(), 1);
});

test('next-turn reply cannot adopt an unrecognized live tool even when set and read agree', async t => {
  const h = await setup(t, { legacy: 'base' });
  deferSelection(h.sdk.sessions, receipt => receipt.toolNames.splice(-1, 1, 'foreign'));
  const before = h.f.calls.sends.length;
  assert.equal((await h.ask()).status, 'failed');
  assert.equal(h.f.calls.sends.length, before);
});

for (const names of ['toolNames', 'pendingToolNames']) test(`Main blocks next-turn reply drift in ${names}`, async t => {
  const h = await setup(t, { legacy: 'enable' });
  await h.f.service.activateRestarts();
  h.turn.pending[names].splice(-1, 1, 'foreign');
  assert.equal((await h.ask()).status, 'failed');
  assert.deepEqual(await modeDelivery(t, h), { state: 'blocked', error: 'MAIN_CONTROL_TOOLS_UNCONFIRMED', recipients: [] });
});

async function register(t, f, horizons) {
  const tools = new Map();
  f.sdk.tools.register = async tool => { tools.set(tool.name, tool); return () => {}; };
  const research = Object.fromEntries(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'recordSubmissionInputRejection', 'invoke']
    .map(key => [key, () => assert.fail('unexpected research dispatch')]));
  const registration = await registerMathResearch(f.sdk, research, f.service);
  t.after(() => registration.dispose());
  await registerHorizonTools(f.sdk, { projects: f.service, dialogue: horizons });
  return tools;
}

test('busy Main can answer a followUp with this turn’s opaque tools', async t => {
  const aliases = new Map([['objective', 'opaque-3'], ['math_horizons_dialogue', 'opaque-9']]);
  const { f, p, sdk, access, dialogue } = await setup(t, { toolAliases: aliases });
  const tools = new Map();
  sdk.tools.register = async spec => tools.set(aliases.get(spec.name) ?? spec.name, spec);
  await registerHorizonTools(sdk, { projects: f.service, access, dialogue });
  const active = (await sdk.sessions.getToolSelection({ sessionId: p.main.sessionId })).toolNames;
  const turn = deferSelection(sdk.sessions);
  const contact = input => tools.get('math_horizons_contact').execute({ ...input, context: origin });
  const context = sdk.sessions.context;
  sdk.sessions.context = async ref => ({ ...await context(ref), isStreaming: true });
  // A selection for the next model request is not proof of this turn's tools.
  let visible = active.filter(name => name !== 'opaque-9');
  sdk.sessions.tools = async ({ sessionId }) => ({ sessionId, toolNames: visible });
  const before = f.calls.sends.length;
  const missing = await contact({ ...question, projectId: p.projectId, idempotencyKey: 'not-visible' });
  assert.equal(missing.details.status, 'failed');
  assert.equal(f.calls.sends.length, before);
  visible = active;
  const { details: sent } = await contact({ ...question, projectId: p.projectId });
  assert.equal(sent.status, 'accepted');
  const message = f.calls.sends.at(-1);
  assert.equal(message.deliverAs, 'followUp');
  assert.equal(message.sessionId, p.main.sessionId);
  assert.ok(message.text.includes(sent.requestId));
  const reply = active.map(name => tools.get(name)).find(tool => tool?.parameters.properties.action.enum.includes('reply'));
  assert.ok(reply, `No reply tool this turn; pending: ${turn.pending?.pendingToolNames}`);
  const body = 'In the pairing argument.';
  const result = await reply.execute({ action: 'reply', requestId: sent.requestId, body, context: p.context });
  assert.equal(result.details.settlement, 'completed');
  assert.equal((await contact({ action: 'check', requestId: sent.requestId })).details.reply, body);
  assert.equal(turn.pending, undefined);
});

test('a project outside Objective cannot receive dialogue or claim a handoff after reload', async t => {
  const f = await fixture(t);
  const { projectId, context } = await f.create({ problem: 'Retired', startGoal: false });
  await f.service.dispose();
  const file = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const meta = JSON.parse(await readFile(file));
  delete meta.collaboration;
  await writeFile(file, JSON.stringify(meta));
  await f.open();
  await assert.rejects(f.service.horizonTarget(projectId), { code: 'PROJECT_NOT_FOUND' });
  await assert.rejects(f.service.horizonMain(projectId, context), { code: 'PROJECT_MAIN_DENIED' });
  await assert.rejects(f.service.horizonReceipt(projectId, origin), { code: 'PROJECT_NOT_FOUND' });
  assert.equal(f.calls.sends.length, 0);
});

test('the reply channel grants no archive access, even to the bound Main', async t => {
  const { p, dialogue, archive } = await setup(t, { bind: false });
  for (const action of ['nominate', 'reviews', 'search']) {
    await assert.rejects(dialogue.main({ action, body: 'Idea', idempotencyKey: 'key', query: 'Idea' }, p.context),
      { code: 'HORIZONS_INVALID_INPUT' });
  }
  assert.equal((await archive.read({ role: 'user' }, { action: 'search', kind: 'nomination' })).total, 0);
});

test('session task and delivery stay with the original caller; retry and restart do not repeat effects', async t => {
  const { f, p, sdk, dialogue, ask, check, reply, reopen } = await setup(t);
  const sent = f.calls.sends.length, before = f.calls.tasks.length;
  const first = await ask();
  const { requestId, taskId } = first;
  assert.equal(first.status, 'accepted');
  assert.equal(first.reply, undefined);
  assert.equal(f.calls.sends.at(-1).sessionId, p.main.sessionId);
  for (const word of ['Director', 'Discussion:', requestId, question.body]) assert.ok(f.calls.sends.at(-1).text.includes(word));
  const task = f.calls.tasks.at(-1);
  assert.equal(task.callToken, origin.callToken);
  assert.equal(task.scope, 'session');
  assert.equal(task.delivery, 'next-step');
  assert.deepEqual(await ask({}, reopen()), first);
  await assert.rejects(ask({ mode: 'instruction' }), { code: 'HORIZONS_IDEMPOTENCY_CONFLICT' });
  assert.equal(f.calls.sends.length, sent + 1);
  assert.equal(f.calls.tasks.length, before + 1);
  const tools = await register(t, f, dialogue);
  const complete = sdk.tasks.complete;
  let notification = { state: 'published', delivered: false };
  sdk.tasks.getDelivery = async id => { assert.equal(id, taskId); return notification; };
  let completions = 0;
  sdk.tasks.complete = (...args) => { completions++; return complete(...args); };
  const body = 'Only in the pairing argument.';
  const answered = await tools.get('math_horizons_dialogue').execute({ action: 'reply', body, requestId, context: p.context });
  assert.deepEqual(answered.details, { requestId, status: 'replied', settlement: 'completed', delivery: 'published' });
  assert.deepEqual(await reply(requestId, body), answered.details);
  await assert.rejects(reply(requestId, 'other answer'), { code: 'HORIZONS_IDEMPOTENCY_CONFLICT' });
  assert.equal(completions, 1);
  assert.equal(f.tasks.get(taskId).result.requestId, requestId);
  assert.match(f.tasks.get(taskId).result.next, /math_horizons_contact/);
  assert.doesNotMatch(JSON.stringify(f.tasks.get(taskId).result), /pairing argument|sessionPath/);
  assert.equal(f.tasks.get(taskId).parentSessionPath, origin.sessionPath);
  notification = { state: 'delivered', delivered: true };
  assert.equal((await check(requestId)).delivery, 'delivered');
  sdk.tasks.getDelivery = async () => { throw new Error('temporarily offline'); };
  const recovered = await check(requestId, origin, reopen());
  assert.equal(recovered.reply, body);
  assert.equal(recovered.delivery, 'unconfirmed');
  assert.equal(recovered.settlement, 'completed');
  await assert.rejects(check(requestId, { ...origin, sessionPath: '/fixture/other' }), denied);
  f.host.get(origin.sessionPath).sessionId = 'different-session-same-path';
  await assert.rejects(check(requestId), denied);
  const data = await readFile(path.join(f.dataDir, 'horizons/dialogue', `${requestId}.json`), 'utf8');
  assert.doesNotMatch(data, /callToken|opaque-origin-token|opaque-main-token/);
});

test('Director requests keep the original binding, session and retry key on reopen', async t => {
  const { f, ask, check, reply, reopen, access } = await setup(t);
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const { requestId, taskId } = await ask();
  assert.equal(requestId, 'hd-' + digest([director, question.idempotencyKey]));
  assert.equal(f.tasks.get(taskId).parentSessionPath, origin.sessionPath);
  const before = f.calls.sends.length;
  assert.equal((await ask({}, reopen())).taskId, taskId);
  assert.equal(f.calls.sends.length, before);
  assert.equal((await reply(requestId, 'old session')).settlement, 'completed');
  assert.equal((await check(requestId)).reply, 'old session');
  assert.equal((await access.bind({ agentId: director, expectedRevision: 1 })).revision, 1);
  assert.equal((await check(requestId)).reply, 'old session');
  await access.bind({ agentId: null, expectedRevision: 1 });
  await assert.rejects(check(requestId), { code: 'HORIZONS_ACCESS_DENIED' });
});

test('operator replies follow the original session through binding, rotation and restart; Director tasks cannot be reclaimed', async t => {
  const { f, p, sdk, access, archive, reply } = await setup(t, { bind: false });
  const operator = Object.freeze({ role: 'operator', agentId: 'session-' + 'a'.repeat(24) });
  f.agents.push({ id: operator.agentId, state: 'active', deletedAt: null, visibility: 'public', ownerPluginId: null });
  const projects = { ...f.service, async authorizeOperator(context) {
    if (context.sessionPath === origin.sessionPath) return operator;
    if (context.sessionPath === '/fixture/other') return Object.freeze({ role: 'operator', agentId: 'session-' + 'b'.repeat(24) });
    throw new Error('internal');
  } };
  const tools = new Map();
  sdk.tools.register = async spec => tools.set(spec.name, spec);
  const register = () => registerHorizonTools(sdk, { projects, access, archive,
    dialogue: createHorizonDialogue({ sdk, projects, access }) });
  await register();
  const call = async (input, context = origin, error) => {
    const result = await tools.get('math_horizons_contact').execute({ ...input, context });
    assert.equal(result.details?.error?.code, error, JSON.stringify(result.details));
    return result.details;
  };
  const ask = { ...question, projectId: p.projectId };
  const before = f.calls.sends.length;
  await call({ ...ask, senderRole: 'Director' }, origin, 'HORIZONS_INVALID_INPUT');
  await call({ ...ask, mode: 'instruction', actor: operator }, origin, 'HORIZONS_INVALID_INPUT');
  assert.equal(f.calls.sends.length, before);
  const [first, retry] = await Promise.all([call(ask), call(ask)]);
  assert.deepEqual(first, retry);
  assert.equal(first.status, 'accepted');
  assert.equal(first.operatorAgentId, operator.agentId);
  assert.equal(first.directorAgentId, undefined);
  assert.equal(f.calls.sends.length, before + 1);
  assert.match(f.calls.sends.at(-1).text, /Operator · hd-[a-f0-9]{64}\nDiscussion:/);
  assert.doesNotMatch(f.calls.sends.at(-1).text, /Director|session-|\/fixture\//);
  const check = { action: 'check', requestId: first.requestId };
  await call(check, { ...origin, sessionPath: '/fixture/other' }, denied.code);
  await call(check, { ...origin, sessionId: 'other' }, denied.code);
  await call(check, p.context, 'HORIZONS_ACCESS_DENIED');
  await access.bind({ agentId: operator.agentId, expectedRevision: 0 });
  const bound = await call(ask);
  assert.notEqual(bound.requestId, first.requestId);
  assert.equal(bound.directorAgentId, operator.agentId);
  assert.equal((await call(check)).status, 'accepted');
  const changed = await access.bind({ agentId: null, expectedRevision: 1 });
  assert.equal(changed.cleanupPending, undefined);
  assert.equal(f.tasks.get(bound.taskId).status, 'canceled');
  assert.equal(f.tasks.get(first.taskId).parentSessionPath, origin.sessionPath);
  await assert.rejects(reply(bound.requestId, 'stale'), denied);
  await call({ action: 'check', requestId: bound.requestId }, origin, denied.code);
  await register();
  const bodies = ['Only in the final comparison.', 'A different answer.'];
  const replies = await Promise.allSettled(bodies.map(body => reply(first.requestId, body)));
  const winner = replies.findIndex(r => r.value?.settlement === 'completed');
  assert.notEqual(winner, -1);
  assert.equal(replies[1 - winner].reason?.code, 'HORIZONS_IDEMPOTENCY_CONFLICT');
  assert.doesNotMatch(JSON.stringify(f.tasks.get(first.taskId).result), /final comparison|different answer/);
  assert.equal((await call(check)).reply, bodies[winner]);
  assert.equal((await call(ask)).reply, bodies[winner]);
  assert.equal(f.calls.sends.length, before + 2);
});

test('discussion, a follow-up and an instruction keep distinct replies and the same Main through a pause', async t => {
  const { f, p, ask, check, reply, reopen } = await setup(t);
  const turns = [
    ['discussion', question.body, 'In the pairing argument.'],
    ['discussion', 'Which endpoints are paired?', 'The adjacent endpoints.'],
    ['instruction', 'Check four boundaries first.\n  Preserve {{requestId}} and math_project_main.  ', 'The four-boundary case is still unresolved.'],
  ];
  const sent = [];
  for (const [mode, body, answer] of turns) {
    if (sent.length === 1) assert.equal((await f.service.goal('pause', { projectId: p.projectId }, origin)).state, 'paused');
    const { requestId, status, mainSessionId } = await ask({ mode, body, idempotencyKey: `turn-${sent.length}` }, reopen());
    assert.equal(status, 'accepted');
    assert.equal(mainSessionId, p.main.sessionId);
    const message = f.calls.sends.at(-1);
    assert.equal(message.sessionId, mainSessionId);
    assert.equal(message.deliverAs, 'followUp');
    assert.ok(message.text.startsWith(`Director · ${requestId}\n`));
    assert.ok(!message.text.includes(director));
    assert.ok(message.text.includes(mode === 'discussion' ? 'without changing the research plan' : "within the project's authority"));
    assert.ok(message.text.endsWith(body));
    const instructions = message.text.slice(0, -body.length);
    assert.doesNotMatch(instructions, /\p{Script=Han}/u);
    assert.doesNotMatch(instructions, /horizons_nominate/);
    await reply(requestId, answer);
    sent.push(requestId);
  }
  assert.equal(new Set(sent).size, 3);
  for (const [i, id] of sent.entries()) {
    const receipt = await check(id, origin, reopen());
    assert.equal(receipt.mode, turns[i][0]);
    if (receipt.mode === 'instruction') assert.equal(receipt.execution, 'unconfirmed');
    assert.equal(receipt.reply, turns[i][2]);
    assert.equal(receipt.directorAgentId, director);
  }
  assert.equal((await f.service.goal('status', { projectId: p.projectId }, origin)).state, 'paused');
});

test('D1 the fixed reply tool grants no authority outside the request and preserves the instruction body', async t => {
  const { f, p, ask, dialogue, reply, access } = await setup(t);
  const sets = t.mock.method(f.sdk.sessions, 'setActiveTools');
  const before = await f.sdk.sessions.getToolSelection({ sessionId: p.main.sessionId });
  assert.deepEqual(before.toolNames.filter(name => name.startsWith('math_horizons_')), ['math_horizons_dialogue']);
  const tools = await register(t, f, dialogue);
  const tool = tools.get('math_horizons_dialogue');
  assert.deepEqual(tool.parameters.properties.action.enum, ['reply']);
  assert.deepEqual(Object.keys(tool.parameters.properties), ['action', 'requestId', 'body']);
  const body = 'Do not expand {{projectId}} or rewrite math_project_main in my question.';
  const { requestId } = await ask({ mode: 'instruction', body });
  assert.equal(f.calls.sends.at(-1).text, "Director · " + requestId + "\nInstruction: Act within the project's authority and report what you did or could not do.\n"
    + 'Choose the tool for replying to a research request addressed to you. Set action=reply, requestId to the ID above, and body to your answer. A normal chat reply will not reach the sender.\n' + body);
  const answer = { action: 'reply', requestId, body: 'Done.', context: p.context };
  for (const extra of [{ action: 'ask' }, { projectId: p.projectId }, { senderRole: 'Director' }, { context: origin }]) {
    assert.equal((await tool.execute({ ...answer, ...extra })).isError, true);
  }
  const { requestId: next } = await ask({ idempotencyKey: 'another' });
  await reply(requestId, 'Done.');
  await reply(next, 'Done.');
  const last = await ask({ idempotencyKey: 'last' });
  await access.bind({ agentId: null, expectedRevision: 1 });
  assert.equal((await tool.execute({ ...answer, requestId: last.requestId })).details.error.code, denied.code);
  assert.equal(sets.mock.callCount(), 0);
  assert.deepEqual(await f.sdk.sessions.getToolSelection({ sessionId: p.main.sessionId }), before);
});

test('T53 a delivery update does not change the reply being read by its original caller', async t => {
  const { sdk, access, archive, dialogue, reply, ask, f } = await setup(t);
  const { requestId } = await ask();
  const text = '中\\n'.repeat(9000) + 'Only in the positive case.';
  const tools = new Map();
  sdk.tools.register = async tool => tools.set(tool.name, tool);
  let delivered = false;
  sdk.tasks.getDelivery = async () => ({ state: delivered ? 'delivered' : 'published', delivered });
  await registerHorizonTools(sdk, { projects: f.service, access, archive, dialogue });
  await reply(requestId, text);
  const tool = tools.get('math_horizons_contact');
  let cursor, recovered = '';
  do {
    const page = await tool.execute({ action: 'check', requestId, ...(cursor && { cursor }), context: origin });
    assert.equal(page.isError, undefined, page.details.error?.code);
    assert.ok(Buffer.byteLength(page.content[0].text) <= 32768);
    if (!cursor) assert.equal(page.details.delivery, 'published');
    const { fragment, reply, nextCursor } = page.details;
    recovered += fragment?.text ?? reply ?? '';
    cursor = nextCursor;
    delivered = true;
  } while (cursor);
  assert.equal(recovered, text);
});

test('one binding reaches a new project and each request stays with its own Main', async t => {
  const { f, p, access, ask, check, reply } = await setup(t);
  const other = await f.create({ problem: 'Other', startGoal: false });
  const sent = f.calls.sends.length;
  const second = await ask({ projectId: other.projectId, idempotencyKey: 'other-project' });
  assert.equal(second.status, 'accepted');
  assert.equal(f.calls.sends.length, sent + 1);
  assert.equal(f.calls.sends.at(-1).sessionId, (await mainOf(f, other.projectId)).sessionId);
  await assert.rejects(reply(second.requestId, 'wrong Main', p.context), denied);
  await reply(second.requestId, 'other answer', other.context);
  assert.equal((await check(second.requestId)).reply, 'other answer');
  const { requestId, taskId } = await ask({ mode: 'instruction' });
  assert.equal(f.calls.sends.at(-1).sessionId, p.main.sessionId);
  assert.match(f.calls.sends.at(-1).text, /Instruction:/);
  await assert.rejects(reply(requestId, 'cross-project', other.context), denied);
  const task = f.tasks.get(taskId);
  task.parentSessionId = 'wrong-chat';
  await assert.rejects(reply(requestId, 'wrong session'), denied);
  task.parentSessionId = 'creator-stable';
  await access.bind({ agentId: director, expectedRevision: 1 });
  assert.equal((await check(requestId)).status, 'accepted');
  const next = 'new-director';
  f.agents.push({ id: next, state: 'active', deletedAt: null, visibility: 'public', ownerPluginId: null });
  await access.bind({ agentId: next, expectedRevision: 1 });
  await assert.rejects(reply(requestId, 'after change'), denied);
  await assert.rejects(check(requestId), denied);
  assert.equal(task.result, undefined);
  assert.equal(task.status, 'canceled');
});

test('revoke settles every unfinished reply, leaving unrelated Host tasks alone', async t => {
  const { f, ask, access } = await setup(t);
  const queue = [];
  for (const status of ['pending', 'running', 'paused', 'blocked', 'recovering']) {
    const { taskId } = await ask({ idempotencyKey: 'ask-' + status });
    const task = f.tasks.get(taskId);
    task.status = status;
    queue.push(task);
  }
  const other = { ...queue[0], taskId: 'other', metadata: { kind: 'coverage' } };
  f.tasks.set(other.taskId, other);
  const result = await access.bind({ agentId: null, expectedRevision: 1 });
  assert.equal(result.cleanupPending, undefined);
  assert.ok(queue.every(task => task.status === 'canceled'));
  assert.equal(other.status, 'pending');
});

test('ordinary operator and Director sessions use the same Goal controls; old answers retain the original Main', async t => {
  // Synthetic sessions exercise the public Goal tool, not Host identity resolution.
  const { f, p, dialogue, ask, check, reply } = await setup(t);
  const goal = (await register(t, f, dialogue)).get('math_goal');
  const operator = { sessionPath: '/fixture/operator.jsonl', callToken: 'operator-fixture' };
  const { projectId } = p;
  let previous = p.main.sessionId;
  for (const [i, context] of [operator, origin].entries()) {
    const control = async (action, extra) => {
      const response = await goal.execute({ action, projectId, context, ...extra });
      assert.equal(response.isError, false, JSON.stringify(response.details));
      return response.details;
    };
    assert.equal((await control('status')).state, 'active');
    assert.equal((await control('pause')).state, 'paused');
    assert.equal((await control('resume')).state, 'active');
    const { requestId } = await ask({ idempotencyKey: `before-${i}` });
    const active = await mainOf(f, projectId);
    assert.equal(active.sessionId, previous);
    await reply(requestId, `answer ${i}`, { ...p.context, sessionPath: active.sessionPath });
    assert.equal((await control('resume', { newMain: true })).state, 'active');
    const answer = await check(requestId);
    assert.equal(answer.mainSessionId, previous);
    assert.equal(answer.reply, `answer ${i}`);
    const target = await mainOf(f, projectId);
    assert.notEqual(target.sessionId, previous);
    previous = target.sessionId;
  }
  assert.equal((await ask({ idempotencyKey: 'after-both' })).mainSessionId, previous);
});

test('Main replacement blocks dispatch mid-switch and never redirects an old request', { timeout: 6000 }, async t => {
  const { f, p, ask, check, reply } = await setup(t);
  const old = await ask();
  const canceled = defer(), cancel = f.sdk.tasks.cancel;
  f.sdk.tasks.cancel = async (...args) => {
    const result = await cancel(...args);
    if (result.taskId === old.taskId) canceled.resolve();
    return result;
  };
  const entered = defer(), resume = defer(), create = f.sdk.sessions.create;
  f.sdk.sessions.create = async input => { entered.resolve(); await resume.promise; return create(input); };
  const switching = f.service.goal('resume', { projectId: p.projectId, newMain: true }, origin);
  await entered.promise;
  try {
    await assert.rejects(ask({ idempotencyKey: 'during' }), { code: 'PROJECT_MAIN_DENIED' });
    await assert.rejects(reply(old.requestId, 'during'), { code: 'PROJECT_MAIN_DENIED' });
  } finally { resume.resolve(); }
  await switching;
  await canceled.promise; // No Director check is required for cleanup.
  const current = await mainOf(f, p.projectId);
  assert.notEqual(current.sessionId, old.mainSessionId);
  await assert.rejects(reply(old.requestId, 'retired'), { code: 'PROJECT_MAIN_DENIED' });
  await assert.rejects(reply(old.requestId, 'redirected', { ...p.context, sessionPath: current.sessionPath }), denied);
  assert.equal((await check(old.requestId)).status, 'retired');
  assert.equal(f.tasks.get(old.taskId).status, 'canceled');
  assert.equal((await ask({ idempotencyKey: 'new' })).mainSessionId, current.sessionId);
  assert.equal(f.calls.sends.at(-1).sessionId, current.sessionId);
});

test('rebind cleanup cannot cancel a swapped task or re-enable access when settlement fails', async t => {
  const { f, ask, access, reply } = await setup(t);
  const { requestId, taskId } = await ask();
  const task = f.tasks.get(taskId);
  task.parentSessionId = 'someone-else';
  const result = await access.bind({ agentId: null, expectedRevision: 1 });
  assert.equal(result.cleanupPending, true);
  assert.equal(task.status, 'pending');
  assert.equal((await access.settings()).agentId, null);
  await assert.rejects(reply(requestId, 'do not send'), denied);
  assert.equal(task.result, undefined);
});

test('task creation cannot authorize delivery to an archived Main or a different parent session', async t => {
  const { f, p, sdk, ask, reopen } = await setup(t);
  const sent = f.calls.sends.length;
  const create = sdk.tasks.create;
  sdk.tasks.create = async input => ({ ...await create(input), parentSessionId: 'different-session', parentSessionPath: '/wrong' });
  assert.equal((await ask()).status, 'failed');
  sdk.tasks.create = async input => {
    const task = await create(input);
    f.host.get(p.context.sessionPath).lifecycle = 'archived';
    return task;
  };
  const request = { idempotencyKey: 'archived' };
  const failed = await ask(request);
  assert.equal(failed.status, 'failed');
  assert.equal(f.tasks.get(failed.taskId).status, 'failed');
  assert.deepEqual(await ask(request, reopen()), failed);
  assert.equal(f.calls.sends.length, sent);
});

test('revocation during task creation blocks dispatch without blocking status', async t => {
  const { f, p, sdk, ask } = await setup(t);
  const sent = f.calls.sends.length, create = sdk.tasks.create;
  sdk.tasks.create = async input => {
    const task = await create(input);
    f.agents.find(agent => agent.id === director).state = 'inactive';
    return task;
  };
  await assert.rejects(ask(), { code: 'HORIZONS_ACCESS_DENIED' });
  assert.equal(f.calls.sends.length, sent);
  assert.equal((await f.service.status(p.projectId, origin)).state, 'ready');
});

test('an uncertain send never replays; only the identical reply notice may retry', async t => {
  const { f, sdk, ask, check, reply, reopen } = await setup(t);
  f.behavior.sendError = true;
  const sent = f.calls.sends.length;
  const uncertain = await ask();
  assert.equal(uncertain.status, 'unconfirmed');
  f.behavior.sendError = false;
  assert.deepEqual(await ask({}, reopen()), uncertain);
  assert.equal(f.calls.sends.length, sent + 1);
  const { requestId } = await ask({ idempotencyKey: 'follow-up' });
  const attempts = [], complete = sdk.tasks.complete;
  sdk.tasks.complete = async (...args) => {
    attempts.push(structuredClone(args));
    const receipt = await complete(...args);
    if (attempts.length === 1) throw new Error('publication failed after persistence');
    return receipt;
  };
  const result = await reply(requestId, 'recoverable');
  assert.equal(result.delivery, 'unconfirmed');
  assert.equal((await check(requestId, origin, reopen())).reply, 'recoverable');
  await assert.rejects(reply(requestId, 'changed'), { code: 'HORIZONS_IDEMPOTENCY_CONFLICT' });
  assert.equal((await reply(requestId, 'recoverable')).settlement, 'completed');
  assert.equal((await reply(requestId, 'recoverable')).settlement, 'completed');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.doesNotMatch(JSON.stringify(attempts), /recoverable/);
  assert.equal(f.calls.sends.length, sent + 2);
});
