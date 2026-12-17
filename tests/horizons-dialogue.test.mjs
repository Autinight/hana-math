import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { createHorizonAccess } from '../packages/hana-math/horizons/access.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonReviews } from '../packages/hana-math/horizons/reviews.mjs';
import { createHorizonDialogue } from '../packages/hana-math/horizons/dialogue.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerHorizonTools } from '../packages/hana-math/horizons/tools.mjs';

const question = { action: 'ask', mode: 'discussion', body: 'Where is the boundary count used?', idempotencyKey: 'which-step' };
const director = 'ordinary-user-agent';
const denied = { code: 'HORIZONS_DIALOGUE_DENIED' };

async function setup(t, { bind = true, team = false } = {}) {
  const f = await fixture(t), p = await f.create();
  const { sdk, dataDir } = f;
  f.agents.push({ id: director, state: 'active', deletedAt: null, visibility: 'public', ownerPluginId: null });
  const bucket = new Map();
  sdk.storage = { agent: () => bucket };
  sdk.tasks.list = async options => { assert.deepEqual(options, { scope: 'own' }); return structuredClone([...f.tasks.values()]); };
  const access = createHorizonAccess(sdk), archive = createHorizonArchive({ dataDir });
  if (bind) await access.bind({ agentId: director, expectedRevision: 0 });
  const projects = team ? { ...f.service, horizonTarget: async id => ({ ...await f.service.horizonTarget(id), privatePool: true }) } : f.service;
  const reopen = () => createHorizonDialogue({ sdk, projects, archive: createHorizonArchive({ dataDir }), access });
  const dialogue = reopen();
  function execute(input, context = origin, service = dialogue) {
    return access.withDirector(context, (actor, guard) => service[input.action](actor, input, context, guard));
  }
  const ask = (changes, service) => execute({ ...question, projectId: p.projectId, ...changes }, origin, service);
  const check = (requestId, context, service) => execute({ action: 'check', requestId }, context, service);
  const reply = (requestId, body, context = p.context) => dialogue.main({ action: 'reply', requestId, body }, context);
  return { f, p, sdk, access, archive, dialogue, reopen, ask, check, reply };
}

async function register(t, f, horizons) {
  const tools = new Map();
  f.sdk.tools.register = async tool => { tools.set(tool.name, tool); return () => {}; };
  const legacy = Object.fromEntries(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'recordSubmissionInputRejection', 'invoke']
    .map(key => [key, () => assert.fail('unexpected legacy dispatch')]));
  const registration = await registerMathResearch(f.sdk, legacy, f.service, { horizons });
  t.after(() => registration.dispose());
  return tools;
}

test('Main reads only its own historical review, corrects a nomination without changing the original or waiting for a Director', async t => {
  const { f, p, archive, access } = await setup(t, { bind: false });
  const { projectId, context } = p;
  const factId = '5f5ff9ffd6d86c9e', reviewId = 'dr-0123456789ab';
  const review = { projectId, reviewId, decision: 'saved_alternative', createdAt: '2026-01-01', baseArtifactId: 'pa-000000000001',
    exitedResults: [], newlyCreatedResults: [{ factId }], importedExistingResults: [], strengthenedResults: [], alternativeMethods: {} };
  let available = true, reads = 0;
  const reviews = createHorizonReviews({ dataDir: f.dataDir, proofRefinement: {
    listDiscoveryReviews: async () => ({ reviews: [review] }),
    getDiscoveryReview: async () => { reads++; return { review: available ? review : null }; },
  } });
  const dialogue = createHorizonDialogue({ sdk: f.sdk, projects: f.service, archive, access, reviews });
  const main = (await register(t, f, dialogue)).get('math_project_main');
  const list = await main.execute({ action: 'horizons_reviews', context });
  assert.equal(list.details.items[0].reviewId, reviewId);
  assert.deepEqual((await main.execute({ action: 'horizons_reviews', context, offset: 1, limit: 1 })).details.items, []);
  const get = { action: 'horizons_reviews', context, reviewId };
  const read = await main.execute(get);
  assert.equal(read.details.evidence, 'historical_snapshot_only');
  assert.equal(read.details.contributions[0].decision, undefined);
  assert.equal((await main.execute({ ...get, projectId: 'project-foreign' })).isError, true);
  const submission = { action: 'horizons_nominate', context, body: 'Gauss 双覆盖六域定理', reviewId, factIds: [factId], idempotencyKey: 'six-domains' };
  const first = await main.execute(submission);
  assert.equal(first.isError, false, JSON.stringify(first.details));
  const { nominationId } = first.details;
  const beforeRetry = reads;
  available = false;
  assert.deepEqual((await main.execute(submission)).details, first.details);
  for (const change of [{ body: 'different' }, { source: 'other' }, { reviewId: 'dr-000000000000' },
    { factIds: ['abcdef0123456789'] }, { correctsNominationId: nominationId }]) {
    assert.equal((await main.execute({ ...submission, ...change })).details.error.code, 'HORIZONS_IDEMPOTENCY_CONFLICT', JSON.stringify(change));
  }
  assert.equal(reads, beforeRetry);
  const amendment = { ...submission, body: '须为嵌入三孔情形。', correctsNominationId: nominationId, idempotencyKey: 'conditions' };
  assert.equal((await main.execute(amendment)).details.error.code, 'HORIZONS_NOMINATION_UNCONFIRMED');
  assert.equal(reads, beforeRetry + 1);
  assert.equal((await archive.read({ role: 'user' }, { action: 'search', kind: 'nomination' })).total, 1);
  available = true;
  const second = await main.execute(amendment);
  assert.equal(second.isError, false, JSON.stringify(second.details));
  const user = { role: 'user' };
  const original = await archive.read(user, { action: 'get', nominationId });
  assert.equal(original.body, submission.body);
  assert.deepEqual(original.factIds, [factId]);
  assert.equal(original.corrections[0].nominationId, second.details.nominationId);
  assert.equal((await archive.read(user, { action: 'search', nominationStatus: 'Pending' })).total, 2);
  await assert.rejects(archive.write({ role: 'main', projectId: 'project-other', agentId: 'other' }, {
    action: 'nominate', correctsNominationId: nominationId, body: 'No', idempotencyKey: 'wrong-origin' }), { code: 'HORIZONS_NOT_FOUND' });
});

test('starting a Goal after a nomination replays the first receipt only for the current project Main', async t => {
  const { f, p, dialogue, archive } = await setup(t, { bind: false });
  const { projectId, context } = await f.create({ problem: 'Before a Goal', startGoal: false });
  const main = (await register(t, f, dialogue)).get('math_project_main');
  const request = { action: 'horizons_nominate', body: 'Try a trace estimate', idempotencyKey: 'n'.repeat(128), context };
  const first = await main.execute(request);
  assert.equal(first.isError, false, JSON.stringify(first.details));
  const get = nominationId => archive.read({ role: 'user' }, { action: 'get', nominationId });
  const original = await get(first.details.nominationId);
  assert.deepEqual((await main.execute({ ...request, factIds: [] })).details, first.details);
  assert.equal(original.originProjectId, projectId);
  assert.equal(original.originGoalId, undefined);
  const goal = await f.service.goal('start', { projectId, authorized: true }, origin);
  assert.ok(goal.goalId);
  assert.deepEqual((await main.execute(request)).details, first.details);
  assert.deepEqual(await get(first.details.nominationId), original);
  const next = await main.execute({ ...request, idempotencyKey: 'next' });
  assert.equal((await get(next.details.nominationId)).originGoalId, goal.goalId);
  const other = await main.execute({ ...request, context: p.context });
  assert.equal((await get(other.details.nominationId)).originProjectId, p.projectId);
  assert.equal((await archive.read({ role: 'user' }, { action: 'search', kind: 'nomination' })).total, 3);
  await f.service.goal('resume', { projectId, newMain: true }, origin);
  assert.equal((await main.execute(request)).details.error.code, 'PROJECT_MAIN_DENIED');
  const { sessionPath } = (await f.service.status(projectId, origin)).main;
  assert.deepEqual((await main.execute({ ...request, context: { ...context, sessionPath } })).details, first.details);
});

test('only Main can nominate without Director or search explicitly shared summaries', async t => {
  const { f, p, dialogue, archive, reopen } = await setup(t, { bind: false });
  const tools = await register(t, f, dialogue);
  const main = tools.get('math_project_main'), ordinary = tools.get('math_project');
  for (const action of ['horizons_nominate', 'horizons_reply', 'horizons_search']) {
    assert.ok(main.parameters.properties.action.enum.includes(action));
    assert.ok(!ordinary.parameters.properties.action.enum.includes(action));
  }
  const nominate = { action: 'horizons_nominate', body: 'Can we count bad scales?', idempotencyKey: 'density', context: p.context };
  const result = await main.execute({ ...nominate, source: null, kind: null, query: null, requestId: null });
  assert.equal(result.isError, false, JSON.stringify(result.details));
  const { nominationId } = result.details;
  assert.ok(nominationId);
  const submission = await archive.read({ role: 'user' }, { action: 'get', nominationId });
  assert.equal(submission.status, 'Pending');
  assert.equal(submission.body, nominate.body);
  assert.deepEqual(submission.projectIds, [p.projectId]);
  assert.deepEqual(await reopen().main({ action: 'nominate', body: nominate.body, idempotencyKey: 'density' }, p.context), result.details);
  assert.equal((await ordinary.execute(nominate)).isError, true);
  assert.equal((await main.execute({ ...nominate, context: origin })).isError, true);
  assert.equal((await main.execute({ ...nominate, projectId: 'project-other' })).isError, true);
  const author = { role: 'director', agentId: director, revision: 1 };
  for (const [key, shared, originProjectId] of [['public', true, p.projectId], ['private', false, p.projectId], ['foreign', true, 'project-other']]) {
    await archive.write(author, { action: 'create', kind: 'inspiration', originProjectId, body: `density ${key}`, shared, source: 'hidden source', idempotencyKey: key });
  }
  const search = { action: 'horizons_search', query: 'density', context: p.context };
  const found = await main.execute(search);
  assert.deepEqual(found.details.items.map(row => row.body).sort(), ['density foreign', 'density public']);
  assert.doesNotMatch(JSON.stringify(found), /hidden source|private|project-other|originProjectId/);
  assert.deepEqual((await main.execute({ ...search, query: 'hidden source' })).details.items, []);
  assert.deepEqual((await main.execute({ ...search, kind: 'aspiration' })).details.items, []);
  for (const args of [{ ...nominate, body: ' ' }, { ...nominate, idempotencyKey: null }, { ...search, query: null },
    { ...nominate, idempotencyKey: 'n'.repeat(129) }, { ...nominate, originGoalId: 'goal-spoof' },
    { ...search, kind: 'nomination' }, { ...search, agentId: director }, { ...nominate, action: 'horizons_reply', requestId: '../outside' }]) {
    assert.equal((await main.execute(args)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  const disabled = (await register(t, f)).get('math_project_main');
  assert.equal((await disabled.execute(search)).details.error.code, 'HORIZONS_UNAVAILABLE');
  assert.equal((await disabled.execute({ action: 'status', context: p.context })).isError, false);
});

test('session task and delivery stay with the original caller; retry and restart do not repeat effects', async t => {
  const { f, p, sdk, dialogue, ask, check, reply, reopen } = await setup(t);
  const sent = f.calls.sends.length, before = f.calls.tasks.length;
  const first = await ask();
  const { requestId, taskId } = first;
  assert.equal(first.status, 'accepted');
  assert.equal(first.reply, undefined);
  assert.equal(f.calls.sends.at(-1).sessionId, p.status.main.sessionId);
  for (const word of ['Director', 'discussion', requestId, 'math_project_main', 'horizons_reply', question.body]) assert.ok(f.calls.sends.at(-1).text.includes(word));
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
  const answered = await tools.get('math_project_main').execute({ action: 'horizons_reply', body, requestId, context: p.context });
  assert.deepEqual(answered.details, { requestId, status: 'replied', settlement: 'completed', delivery: 'published' });
  assert.deepEqual(await reply(requestId, body), answered.details);
  await assert.rejects(reply(requestId, 'other answer'), { code: 'HORIZONS_IDEMPOTENCY_CONFLICT' });
  assert.equal(completions, 1);
  assert.equal(f.tasks.get(taskId).result.requestId, requestId);
  assert.match(f.tasks.get(taskId).result.next, /math_horizons_dialogue/);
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
  const data = await readFile(path.join(f.dataDir, 'horizons/dialogue', `${requestId}.json`), 'utf8');
  assert.doesNotMatch(data, /callToken|opaque-origin-token|opaque-main-token/);
});

test('legacy Director requests keep the original binding, session and retry key on upgrade', async t => {
  const { f, p, ask, check, reply, reopen, access } = await setup(t);
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const { requestId, taskId } = await ask();
  assert.equal(requestId, 'hd-' + digest([director, question.idempotencyKey]));
  const task = f.tasks.get(taskId);
  const legacy = { schemaVersion: 1, requestId, taskId, status: 'accepted', projectId: p.projectId, mode: question.mode,
    fingerprint: digest([p.projectId, question.mode, question.body]), mainSessionId: p.status.main.sessionId,
    mainAgentId: p.status.main.agentId, directorAgentId: director, directorSessionId: task.parentSessionId,
    caller: digest(origin.sessionPath), revision: 1 };
  await writeFile(path.join(f.dataDir, 'horizons/dialogue', `${requestId}.json`), JSON.stringify(legacy));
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
    dialogue: createHorizonDialogue({ sdk, projects, access, archive }) });
  await register();
  const call = async (input, context = origin, error) => {
    const result = await tools.get('math_horizons_dialogue').execute({ ...input, context });
    assert.equal(result.details?.error?.code, error, JSON.stringify(result.details));
    return result.details;
  };
  const ask = { ...question, projectId: p.projectId };
  const before = f.calls.sends.length;
  const [first, retry] = await Promise.all([call(ask), call(ask)]);
  assert.deepEqual(first, retry);
  assert.equal(first.status, 'accepted');
  assert.equal(first.operatorAgentId, operator.agentId);
  assert.equal(first.directorAgentId, undefined);
  assert.equal(f.calls.sends.length, before + 1);
  assert.match(f.calls.sends.at(-1).text, /Research Horizons · Operator · discussion/);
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
    assert.equal(mainSessionId, p.status.main.sessionId);
    const message = f.calls.sends.at(-1);
    assert.equal(message.sessionId, mainSessionId);
    assert.ok(message.text.startsWith(`Research Horizons · Director · ${mode} · request ${requestId}\n`));
    assert.ok(!message.text.includes(director));
    assert.ok(message.text.includes(mode === 'discussion' ? 'without changing the research plan' : 'within the project’s existing authority'));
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

test('D1 a private Main receives only the selected reply tool and the exact instruction body', async t => {
  const { f, ask } = await setup(t, { team: true });
  const body = 'Do not expand {{projectId}} or rewrite math_project_main in my question.';
  const { requestId } = await ask({ mode: 'instruction', body });
  const [head, question] = f.calls.sends.at(-1).text.split('\n\n');
  assert.ok(head.includes(requestId));
  assert.match(head, /math_team_main horizons_reply/);
  assert.doesNotMatch(head, /math_project_main|ordinary-user-agent|session-/);
  assert.equal(question, body);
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
  const tool = tools.get('math_horizons_dialogue');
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
  const other = await f.create({ problem: 'Other' });
  const sent = f.calls.sends.length;
  const second = await ask({ projectId: other.projectId, idempotencyKey: 'other-project' });
  assert.equal(second.status, 'accepted');
  assert.equal(f.calls.sends.length, sent + 1);
  assert.equal(f.calls.sends.at(-1).sessionId, other.status.main.sessionId);
  await assert.rejects(reply(second.requestId, 'wrong Main', p.context), denied);
  await reply(second.requestId, 'other answer', other.context);
  assert.equal((await check(second.requestId)).reply, 'other answer');
  const { requestId, taskId } = await ask({ mode: 'instruction' });
  assert.equal(f.calls.sends.at(-1).sessionId, p.status.main.sessionId);
  assert.match(f.calls.sends.at(-1).text, /instruction/);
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
  let previous = p.status.main.sessionId;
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
    const active = (await f.service.status(projectId, origin)).main;
    assert.equal(active.sessionId, previous);
    await reply(requestId, `answer ${i}`, { ...p.context, sessionPath: active.sessionPath });
    assert.equal((await control('resume', { newMain: true })).state, 'active');
    const answer = await check(requestId);
    assert.equal(answer.mainSessionId, previous);
    assert.equal(answer.reply, `answer ${i}`);
    const target = (await f.service.status(projectId, origin)).main;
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
  const current = (await f.service.status(p.projectId, origin)).main;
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

test('revocation during task creation blocks dispatch; a failed nomination does not block status', async t => {
  const { f, p, sdk, ask, access } = await setup(t);
  const sent = f.calls.sends.length, create = sdk.tasks.create;
  sdk.tasks.create = async input => {
    const task = await create(input);
    f.agents.find(agent => agent.id === director).state = 'inactive';
    return task;
  };
  await assert.rejects(ask(), { code: 'HORIZONS_ACCESS_DENIED' });
  assert.equal(f.calls.sends.length, sent);
  const archive = { async write() { throw new Error('private path'); } };
  const dialogue = createHorizonDialogue({ sdk, projects: f.service, access, archive });
  const main = (await register(t, f, dialogue)).get('math_project_main');
  const failure = await main.execute({ context: p.context, action: 'horizons_nominate', body: 'Idea', idempotencyKey: 'key' });
  assert.equal(failure.details.error.code, 'HORIZONS_NOMINATION_UNCONFIRMED');
  assert.doesNotMatch(JSON.stringify(failure), /private path/);
  assert.equal((await main.execute({ context: p.context, action: 'status' })).isError, false);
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
