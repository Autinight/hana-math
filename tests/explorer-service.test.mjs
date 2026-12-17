import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_EXPLORE_TIMEOUT_MS,
  MAX_EXPLORE_TIMEOUT_SECONDS,
  EXPLORE_TOOL,
  EXPLORE_APP_READ_TOOLS,
  EXPLORE_TOOL_NAMES,
  validateExploreInput,
  createExplorerService,
} from '../packages/hana-math/explorer-service.mjs';
import { readExplorerContract } from '../packages/hana-math/explorer-profile.mjs';
import { RESEARCH_ROLE_TOOLS } from '../packages/hana-math/research-bindings.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { fixture as createProjectServiceFixture, origin } from './helpers/project-service-fixture.mjs';

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createFakeExplorerFixture({
  explorerAgentId = 'hana-math-explorer-1',
  explorerModel = { provider: 'openai', id: 'gpt-5.4-mini' },
  explorerThinkingLevel = 'medium',
  availableModels = null,
  maxConcurrentPerProject = 4,
  maxOpenPerProject = 6,
  idleTtlMs = 60_000,
  defaultTimeoutMs = 60_000,
} = {}) {
  const tasks = new Map();
  const taskCalls = [];
  let taskSeq = 0;

  const sdk = {
    models: {
      async listAvailable() {
        return {
          ok: true,
          models: availableModels || [
            { provider: 'openai', id: 'gpt-5.4-mini', reasoning: true, thinkingLevels: ['low', 'medium', 'high'] },
            { provider: 'anthropic', id: 'claude-sonnet', reasoning: true, thinkingLevels: ['low', 'high'] },
          ],
        };
      },
    },
    tasks: {
      async create(input) {
        const taskId = `task-exp-${++taskSeq}`;
        tasks.set(taskId, { taskId, status: 'running', input, result: null, reason: null, error: null });
        taskCalls.push({ op: 'create', taskId, input });
        return { taskId };
      },
      async complete(taskId, result) {
        const row = tasks.get(taskId);
        if (row) { row.status = 'completed'; row.result = result; }
        taskCalls.push({ op: 'complete', taskId, result });
        return { ok: true, taskId, status: 'completed' };
      },
      async cancel(taskId, reason) {
        const row = tasks.get(taskId);
        if (row) { row.status = 'canceled'; row.reason = reason; }
        taskCalls.push({ op: 'cancel', taskId, reason });
        return { ok: true, taskId, status: 'canceled' };
      },
      async fail(taskId, error) {
        const row = tasks.get(taskId);
        if (row) { row.status = 'failed'; row.error = error; }
        taskCalls.push({ op: 'fail', taskId, error });
        return { ok: true, taskId, status: 'failed' };
      },
    },
  };

  const started = [];
  const sessions = {
    start(input) {
      let currentTurn = deferred();
      const done = deferred();
      let state = 'running';
      let turn = 1;
      const prompts = [input.prompt];
      const sessionId = `sess-exp-${started.length + 1}`;
      const record = {
        input,
        sessionId,
        prompts,
        completedCalls: 0,
        stopCalls: 0,
        finishTurn(finalText, extra = {}) {
          const snap = {
            state: 'running',
            phase: 'awaiting-feedback',
            turnEnded: true,
            modelTurn: turn,
            modelStopReason: 'stop',
            sessionId,
            actualModel: { ...input.selection.model },
            finalText,
            ...extra,
          };
          currentTurn.resolve(snap);
        },
        failTurn(error = 'MODEL_TURN_FAILED') {
          state = 'failed';
          const snap = { state: 'failed', error, sessionId, finalText: '' };
          currentTurn.resolve(snap);
          done.resolve(snap);
        },
      };
      started.push(record);
      return {
        done: done.promise,
        snapshot: () => ({ state, sessionId, modelTurn: turn }),
        nextTurn: () => currentTurn.promise,
        async resume(nextPrompt) {
          turn += 1;
          prompts.push(nextPrompt);
          currentTurn = deferred();
          return { accepted: true, sessionId, modelTurn: turn };
        },
        async complete() {
          record.completedCalls += 1;
          state = 'completed';
          const snap = { state: 'completed', sessionId, finalText: '' };
          done.resolve(snap);
          return snap;
        },
        async stop() {
          record.stopCalls += 1;
          state = 'stopped';
          const snap = { state: 'stopped', error: 'EXPLICIT_STOP', sessionId, finalText: '' };
          currentTurn.resolve(snap);
          done.resolve(snap);
          return snap;
        },
      };
    },
  };

  let explorerConfig = {
    schemaVersion: 1,
    state: 'available',
    role: 'explorer',
    agentId: explorerAgentId,
    model: { ...explorerModel },
    ...(explorerThinkingLevel ? { thinkingLevel: explorerThinkingLevel } : {}),
  };
  let syncedRoles = [];
  const profiles = {
    async syncRolePrompts({ roles } = {}) { syncedRoles.push(roles); return { results: {} }; },
    async getExplorerSelection() { return structuredClone(explorerConfig); },
    async getRoleToolStatus() { return { agentId: explorerAgentId, appEnabled: true, disabledTools: [], resolvedMode: 'full' }; },
  };

  const service = createExplorerService({
    sdk,
    sessions,
    profiles,
    defaultTimeoutMs,
    idleTtlMs,
    maxConcurrentPerProject,
    maxOpenPerProject,
  });

  return {
    sdk,
    profiles,
    tasks,
    taskCalls,
    started,
    sessions,
    service,
    syncedRoles,
    setExplorerConfig(next) { explorerConfig = next; },
  };
}

test('validateExploreInput normalizes null optionals and snake_case aliases and gives actionable errors', () => {
  assert.equal(DEFAULT_EXPLORE_TIMEOUT_MS, 30 * 60 * 1000);
  assert.equal(MAX_EXPLORE_TIMEOUT_SECONDS, 1800);
  const spawn = validateExploreInput({
    action: 'spawn',
    task: 'Check whether a boundary counterexample exists for n=4',
    label: '  Boundary check  ',
    thinking_level: 'high',
    timeout_seconds: 300,
    model: null,
  });
  assert.deepEqual(spawn, {
    action: 'spawn',
    task: 'Check whether a boundary counterexample exists for n=4',
    label: 'Boundary check',
    thinkingLevel: 'high',
    timeoutSeconds: 300,
  });

  const reply = validateExploreInput({
    action: 'reply',
    explore_id: 'exp-abc123',
    task: 'Tighten the spectral estimate',
    timeout_seconds: null,
  });
  assert.deepEqual(reply, {
    action: 'reply',
    exploreId: 'exp-abc123',
    task: 'Tighten the spectral estimate',
  });

  assert.throws(
    () => validateExploreInput({ action: 'spawn', task: '   ' }),
    (err) => err.code === 'RESEARCH_TOOL_INVALID_INPUT' && /task must be a non-empty string/.test(err.message),
  );
  assert.throws(
    () => validateExploreInput({ action: 'spawn', task: 'ok', thinkingLevel: 'auto' }),
    (err) => err.code === 'RESEARCH_TOOL_INVALID_INPUT' && /omit instead of "auto"/.test(err.message),
  );
  assert.throws(
    () => validateExploreInput({ action: 'reply', exploreId: 'bad-id', task: 'ok' }),
    (err) => err.code === 'RESEARCH_TOOL_INVALID_INPUT' && /exploreId must be a valid exp-\.\.\. ID/.test(err.message),
  );
  assert.throws(
    () => validateExploreInput({ action: 'list', extra: 1 }),
    (err) => err.code === 'RESEARCH_TOOL_INVALID_INPUT' && /unsupported field\(s\) \[extra\]/.test(err.message),
  );
});

test('explorer-service runs spawn -> complete -> reply -> close via official SDK sessions and Host tasks', async (t) => {
  const f = createFakeExplorerFixture();
  t.after(() => f.service.dispose());
  const ctx = { callToken: 'tok-main-1', sessionPath: '/tmp/main.jsonl' };

  const spawned = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    mainAgentId: 'hana-math-main-1',
    args: { action: 'spawn', task: 'Check whether route B has a structural obstruction', label: 'Route B obstruction' },
  }, ctx);

  assert.equal(spawned.ok, true);
  assert.equal(spawned.async, true);
  assert.equal(spawned.speculative, true);
  assert.equal(spawned.status, 'running');
  assert.doesNotMatch(JSON.stringify(spawned), /agentId|model|thinkingLevel|taskId/);
  assert.match(spawned.exploreId, /^exp-/);
  assert.equal(f.tasks.get('task-exp-1').input.metadata.exploreId, spawned.exploreId);
  assert.equal(f.started.length, 1);

  // Verify full-vision read-only tools (native + read-only App tools, zero write tools) and controlled mode
  const sessionInput = f.started[0].input;
  assert.equal(sessionInput.role, 'explorer');
  assert.equal(sessionInput.selection.agentId, 'hana-math-explorer-1');
  assert.deepEqual(sessionInput.selection.model, { provider: 'openai', id: 'gpt-5.4-mini' });
  assert.equal(sessionInput.selection.thinkingLevel, 'medium');
  assert.equal(sessionInput.turnMode, 'controlled');
  assert.deepEqual(sessionInput.toolNames, EXPLORE_TOOL_NAMES);
  assert.deepEqual(sessionInput.toolNames, ['web_search', 'web_fetch', ...EXPLORE_APP_READ_TOOLS]);
  assert.equal(sessionInput.toolNames.includes('fact_submit'), false);
  assert.equal(sessionInput.toolNames.includes('gm_add'), false);
  assert.equal(sessionInput.toolNames.includes('math_assign'), false);
  assert.equal(sessionInput.prompt, 'Consultation for project-alpha · Route B obstruction\nCheck whether route B has a structural obstruction');

  // Complete turn 1
  f.started[0].finishTurn('Speculative finding: route B fails on cusp degenerations.');
  await new Promise((r) => setTimeout(r, 15));

  const task1 = f.tasks.get('task-exp-1');
  assert.equal(task1.status, 'completed');
  assert.equal(task1.result.speculative, true);
  assert.equal(task1.result.canReply, true);
  assert.match(task1.result.finalText, /cusp degenerations/);

  const res1 = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    args: { action: 'result', exploreId: spawned.exploreId },
  }, ctx);
  assert.equal(res1.status, 'idle');
  assert.equal(res1.canReply, true);
  assert.equal(res1.turn, 1);
  assert.deepEqual(res1, task1.result);
  assert.match(res1.warning, /provisional assessment.*turn 1/);
  assert.match(res1.finalText, /cusp degenerations/);

  // Cross-project isolation
  await assert.rejects(
    () => f.service.invoke({
      projectId: 'project-beta',
      cwd: '/tmp/projects/project-beta/main',
      args: { action: 'result', exploreId: spawned.exploreId },
    }, ctx),
    (err) => err.code === 'EXPLORE_NOT_FOUND',
  );

  // Reply on turn 2 reuses the same controlled session
  const replied = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    args: { action: 'reply', exploreId: spawned.exploreId, task: 'Does adding a positivity hypothesis avoid the cusp?' },
  }, ctx);
  assert.equal(replied.turn, 2);
  assert.equal(f.tasks.get('task-exp-2').input.metadata.exploreId, spawned.exploreId);
  assert.doesNotMatch(JSON.stringify(replied), /agentId|model|thinkingLevel|taskId/);
  assert.equal(f.started.length, 1);
  assert.equal(f.started[0].prompts.length, 2);
  assert.equal(f.started[0].prompts[1], 'Follow-up 2 · Route B obstruction\nDoes adding a positivity hypothesis avoid the cusp?');

  f.started[0].finishTurn('Yes, positivity excludes the cusp family.');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(f.tasks.get('task-exp-2').status, 'completed');

  // Stop on an idle session cleanly completes without aborting
  const closed = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    args: { action: 'stop', exploreId: spawned.exploreId },
  }, ctx);
  assert.equal(closed.status, 'closed');
  assert.equal(f.started[0].completedCalls, 1);
  assert.equal(f.started[0].stopCalls, 0);

  // Replying to a closed explorer fails cleanly
  await assert.rejects(
    () => f.service.invoke({
      projectId: 'project-alpha',
      cwd: '/tmp/projects/project-alpha/main',
      args: { action: 'reply', exploreId: spawned.exploreId, task: 'too late' },
    }, ctx),
    (err) => err.code === 'EXPLORE_SESSION_CLOSED',
  );
});

test('Explorer keeps the actual answer turn and a complete readback when the follow-up fails', async t => {
  const f = createFakeExplorerFixture();
  t.after(() => f.service.dispose());
  const ctx = { callToken: 'tok-main', sessionPath: '/tmp/main.jsonl' };
  const refs = [{ projectId: 'project-ref', label: 'Case A', note: 'Finite measure only.' }];
  const call = args => f.service.invoke({ projectId: 'project-alpha', beforeTurn: () => refs, args }, ctx);
  const { exploreId } = await call({ action: 'spawn', task: 'Test {{question}}.' });
  assert.equal(f.started[0].prompts[0], 'Consultation for project-alpha\nTest {{question}}.\n\nRead-only reference project-ref · Case A · Finite measure only.');
  assert.equal((await call({ action: 'result', exploreId })).ready, false);
  const answer = '\\beta {\"q\"}\n條件'.repeat(4500) + 'Only when x < 0.';
  f.started[0].finishTurn(answer);
  await t.waitFor(() => assert.equal(f.tasks.get('task-exp-1').status, 'completed'));
  const auto = f.tasks.get('task-exp-1').result;
  assert.ok(Buffer.byteLength(JSON.stringify(auto)) <= 32768);
  assert.equal(auto.hasMore, true);
  let page = await call({ action: 'result', exploreId });
  assert.deepEqual(page, auto);
  let joined = '';
  for (;;) {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32768);
    assert.equal(page.turn, 1);
    assert.equal(page.exploreId, exploreId);
    assert.equal(page.fragment.group, 'finalText');
    joined += page.fragment.text;
    if (!page.hasMore) break;
    page = await call({ action: 'result', exploreId, cursor: page.nextCursor });
  }
  assert.equal(joined, answer);
  await call({ action: 'reply', task: 'What about x = 0?', exploreId });
  assert.equal(f.started[0].prompts[1], 'Follow-up 2\nWhat about x = 0?');
  const pending = await call({ action: 'result', exploreId });
  assert.equal(pending.turn, 1);
  assert.equal(pending.requestedTurn, 2);
  assert.match(pending.warning, /turn 1.*Turn 2 is still running/);
  f.started[0].failTurn('private host and model diagnostics');
  await t.waitFor(() => assert.equal(f.tasks.get('task-exp-2').status, 'failed'));
  const stale = await call({ action: 'result', exploreId });
  assert.equal(stale.status, 'failed');
  assert.equal(stale.turn, 1);
  assert.equal(stale.canReply, false);
  assert.match(stale.warning, /Turn 2 ended.*turn 1/);
  assert.doesNotMatch(JSON.stringify([stale, await call({ action: 'status', exploreId }), await call({ action: 'list' }),
    f.tasks.get('task-exp-2').error, auto]), /private host|agentId|actualModel|thinkingLevel|model|taskId|gpt-5/);
});

test('Explorer marks incomplete advice, keeps disabled tools out and permits only one concurrent follow-up', async t => {
  const f = createFakeExplorerFixture();
  t.after(() => f.service.dispose());
  f.profiles.getRoleToolStatus = async () => ({ agentId: 'hana-math-explorer-1', appEnabled: true,
    resolvedMode: 'full', disabledTools: ['math_reference_read'] });
  const ask = args => f.service.invoke({ projectId: 'project-beta', beforeTurn: () => [{ projectId: 'project-hidden' }], args }, origin);
  const { exploreId } = await ask({ action: 'spawn', task: 'Check equality.' });
  assert.ok(!f.started[0].input.toolNames.includes('math_reference_read'));
  assert.doesNotMatch(f.started[0].prompts[0], /project-hidden/);
  f.started[0].finishTurn('The condition is', { modelStopReason: 'length' });
  await t.waitFor(() => assert.equal(f.tasks.get('task-exp-1').status, 'completed'));
  assert.match(f.tasks.get('task-exp-1').result.warning, /may be incomplete/);
  const attempts = await Promise.allSettled(['A', 'B'].map(task => ask({ action: 'reply', exploreId, task })));
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(r => r.status === 'rejected').reason.code, 'EXPLORE_BUSY');
  assert.equal(f.tasks.size, 2);
  f.started[0].finishTurn('New assessment.');
  await t.waitFor(() => assert.equal(f.tasks.get('task-exp-2').status, 'completed'));
  const next = await ask({ action: 'result', exploreId });
  assert.equal(next.turn, 2);
  assert.equal(next.finalText, 'New assessment.');
  assert.match(next.warning, /provisional assessment/);
});

test('Unavailable automatic delivery leaves the consultation result readable', async t => {
  const f = createFakeExplorerFixture();
  t.after(() => f.service.dispose());
  f.sdk.tasks.create = async () => { throw new Error('private host diagnostics'); };
  const invoke = args => f.service.invoke({ projectId: 'project-alpha', args }, origin);
  const launch = await invoke({ action: 'spawn', task: 'Check Case B.' });
  assert.match(launch.hint, /Automatic delivery is unavailable/);
  f.started[0].finishTurn('Only with a compact boundary.');
  await t.waitFor(async () => {
    const result = await invoke({ action: 'result', exploreId: launch.exploreId });
    assert.equal(result.finalText, 'Only with a compact boundary.');
  });
});

test('stopping a running explorer cancels its Host task via sdk.tasks.cancel (never failed)', async (t) => {
  const f = createFakeExplorerFixture();
  t.after(() => f.service.dispose());
  const ctx = { callToken: 'tok-main-2', sessionPath: '/tmp/main.jsonl' };

  const spawned = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    mainAgentId: 'hana-math-main-1',
    args: { action: 'spawn', task: 'Investigate alternative literature approach' },
  }, ctx);

  const stopped = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    args: { action: 'stop', exploreId: spawned.exploreId },
  }, ctx);

  assert.equal(stopped.ok, true);
  assert.equal(stopped.status, 'stopped');
  assert.equal(f.started[0].stopCalls, 1);
  assert.equal([...f.tasks.values()].find(task => task.input.metadata?.exploreId === spawned.exploreId).status, 'canceled');
  assert.equal(f.taskCalls.some((c) => c.op === 'fail'), false);
  const result = await f.service.invoke({ projectId: 'project-alpha', args: { action: 'result', exploreId: spawned.exploreId } }, ctx);
  assert.equal(result.ready, false);
  assert.match(result.hint, /No assessment/);
});

test('explorer-service enforces concurrency cap, auto-closes oldest idle session, and rejects same-main agent', async (t) => {
  const f = createFakeExplorerFixture({ maxConcurrentPerProject: 2, maxOpenPerProject: 2 });
  t.after(() => f.service.dispose());
  const ctx = { callToken: 'tok-main-3', sessionPath: '/tmp/main.jsonl' };

  // Rejects when explorer agentId matches mainAgentId
  await assert.rejects(
    () => f.service.invoke({
      projectId: 'project-alpha',
      cwd: '/tmp/projects/project-alpha/main',
      mainAgentId: 'hana-math-explorer-1',
      args: { action: 'spawn', task: 'Check route' },
    }, ctx),
    (err) => err.code === 'EXPLORER_UNAVAILABLE',
  );

  const r1 = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    mainAgentId: 'hana-math-main-1',
    args: { action: 'spawn', task: 'Question 1' },
  }, ctx);
  await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    mainAgentId: 'hana-math-main-1',
    args: { action: 'spawn', task: 'Question 2' },
  }, ctx);

  // 3rd concurrent run hits concurrency cap
  await assert.rejects(
    () => f.service.invoke({
      projectId: 'project-alpha',
      cwd: '/tmp/projects/project-alpha/main',
      mainAgentId: 'hana-math-main-1',
      args: { action: 'spawn', task: 'Question 3' },
    }, ctx),
    (err) => err.code === 'EXPLORE_CONCURRENCY_LIMIT',
  );

  // Finish r1 -> becomes idle -> spawning Question 3 auto-closes r1 to stay under maxOpenPerProject=2
  f.started[0].finishTurn('Answer 1');
  await new Promise((r) => setTimeout(r, 15));
  const r3 = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    mainAgentId: 'hana-math-main-1',
    args: { action: 'spawn', task: 'Question 3' },
  }, ctx);
  assert.equal(r3.ok, true);
  assert.equal(f.started[0].completedCalls, 1);

  const st1 = await f.service.invoke({
    projectId: 'project-alpha',
    cwd: '/tmp/projects/project-alpha/main',
    args: { action: 'status', exploreId: r1.exploreId },
  }, ctx);
  assert.equal(st1.status, 'closed');
});

test('math_explore is main-only in RESEARCH_ROLE_TOOLS and surfaces actionable validationHints through registerMathResearch', async () => {
  assert.ok(RESEARCH_ROLE_TOOLS.main.includes(EXPLORE_TOOL));
  assert.equal(RESEARCH_ROLE_TOOLS.worker.includes(EXPLORE_TOOL), false);
  assert.equal(RESEARCH_ROLE_TOOLS.verifier.includes(EXPLORE_TOOL), false);

  const registered = new Map();
  const sdk = {
    dataDir: '/tmp/hana-explore-tool-test',
    tools: {
      async register(def) {
        registered.set(def.name, def);
        return () => {};
      },
    },
  };
  const invoked = [];
  const projects = {
    async create() { return {}; },
    async list() { return {}; },
    async status() { return {}; },
    async assign() { return {}; },
    async start() { return {}; },
    async stop() { return {}; },
    async result() { return {}; },
    async goal() { return {}; },
    async mainGoal() { return {}; },
    async handles() { return true; },
    async invoke(name, args) { invoked.push({ name, args }); return { ok: true, items: [] }; },
  };
  const research = {
    handlesSession: () => false,
    async run() { return {}; },
    async status() { return {}; },
    async setupStatus() { return {}; },
    async setToolMode() { return {}; },
    async result() { return {}; },
    async stop() { return {}; },
    async invoke() { return {}; },
    async recordSubmissionInputRejection() { return {}; },
  };
  await registerMathResearch(sdk, research, projects);

  const tool = registered.get(EXPLORE_TOOL);
  assert.ok(tool, 'math_explore should be registered');

  const okResp = await tool.execute({
    action: 'list',
    exploreId: null,
    context: { callToken: 'tok-1', sessionPath: '/tmp/main.jsonl' },
  });
  assert.equal(okResp.isError, false);
  assert.deepEqual(invoked, [{ name: EXPLORE_TOOL, args: { action: 'list' } }]);

  const badResp = await tool.execute({
    action: 'spawn',
    task: '',
    context: { callToken: 'tok-1', sessionPath: '/tmp/main.jsonl' },
  });
  assert.equal(badResp.isError, true);
  const parsed = JSON.parse(badResp.content[0].text);
  assert.equal(parsed.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.match(parsed.error.message, /task must be a non-empty string/);
});

test('Main treats the Explorer assessment as a lead and chooses the next mathematical task', () => {
  const mainCard = JSON.parse(readFileSync(new URL('../packages/hana-math/roles/main/card.json', import.meta.url), 'utf8'));
  assert.match(mainCard.prompts.agents, /exploratory advice as leads, not proof/);
  assert.match(mainCard.prompts.agents, /choose a task that advances the argument/);
  assert.doesNotMatch(mainCard.prompts.agents, /A freed slot is unused mathematical capacity/);
  assert.doesNotMatch(mainCard.prompts.agents, /Leave the lane idle only when the project is\s+complete/);
});

function enableExplorer(f, disabledTools = []) {
  const roleStatus = f.profiles.getRoleToolStatus;
  f.profiles.getRoleToolStatus = (role, options) => role === 'explorer'
    ? { agentId: 'saved-explorer', appEnabled: true, disabledTools, resolvedMode: 'full' }
    : roleStatus(role, options);
}

test('Private Main cannot select an Explorer model or intensity through a compatibility alias', async t => {
  const fake = createFakeExplorerFixture();
  t.after(() => fake.service.dispose());
  const f = await createProjectServiceFixture(t, {
    privatePool: true, recoveryIdle: true, explorerSessions: fake.sessions,
  });
  enableExplorer(f);
  f.profiles.getExplorerSelection = async () => ({ state: 'available', agentId: 'saved-explorer',
    model: { provider: 'fixture-provider', id: 'fixture-model' } });
  await f.service.dispose();
  await f.open();
  const p = await f.create({ problem: 'A private consultation', startGoal: false });
  const invoke = input => f.service.invoke(EXPLORE_TOOL, { action: 'spawn', task: 'Compare approaches.', ...input }, p.context);
  for (const selection of [{ model: { provider: 'other', id: 'test' } }, { thinkingLevel: 'high' }, { thinking_level: 'high' }]) {
    await assert.rejects(invoke(selection), { code: 'POOL_LEGACY_DENIED' });
  }
  assert.equal(fake.started.length, 0);
  assert.equal(f.calls.tasks.some(call => call.metadata?.role === 'explorer'), false);
  assert.ok((await invoke({})).exploreId);
  assert.deepEqual(fake.started[0].input.selection.model, { provider: 'fixture-provider', id: 'fixture-model' });
});

test('project-service integration: bound Main runs math_explore, non-Main is denied, and Goal stop cancels active explorers', async (t) => {
  const fake = createFakeExplorerFixture({
    explorerAgentId: 'saved-explorer',
    explorerModel: { provider: 'fixture-provider', id: 'fixture-model' },
    explorerThinkingLevel: null,
  });
  const contract = await readExplorerContract();
  const f = await createProjectServiceFixture(t, { explorerSessions: fake.started ? { start: (input) => {
    const turn = deferred();
    const done = deferred();
    let state = 'running';
    const record = {
      input,
      stopCalls: 0,
      completedCalls: 0,
      finishTurn(finalText) {
        turn.resolve({ state: 'running', phase: 'awaiting-feedback', turnEnded: true, modelTurn: 1, sessionId: 'exp-sess-1', actualModel: { ...input.selection.model }, finalText });
      },
    };
    fake.started.push(record);
    return {
      done: done.promise,
      snapshot: () => ({ state, sessionId: 'exp-sess-1', modelTurn: 1 }),
      nextTurn: () => turn.promise,
      async resume() { return { accepted: true, sessionId: 'exp-sess-1', modelTurn: 2 }; },
      async complete() { record.completedCalls += 1; state = 'completed'; done.resolve({ state: 'completed' }); return { state: 'completed' }; },
      async stop() { record.stopCalls += 1; state = 'stopped'; const snap = { state: 'stopped', error: 'EXPLICIT_STOP' }; turn.resolve(snap); done.resolve(snap); return snap; },
    };
  } } : null });
  enableExplorer(f);
  f.profiles.getExplorerSelection = async () => ({
    schemaVersion: 1,
    state: 'available',
    role: 'explorer',
    agentId: 'saved-explorer',
    model: { provider: 'fixture-provider', id: 'fixture-model' },
    contract: { ...contract.binding, configuredIdentitySha256: 'a'.repeat(64), configuredContractSha256: 'b'.repeat(64) },
  });
  await f.service.dispose();
  await f.open();

  const p = await f.create({ problem: 'Test problem for managed explorer' });
  assert.doesNotMatch(f.calls.sends[0].text, /saved-explorer|fixture-model|thinkingLevel|subagent_/);
  assert.ok(p.status.main.toolSelection.requested.includes('math_explore'));

  // Non-Main (creator) is denied math_explore
  await assert.rejects(
    () => f.service.invoke(EXPLORE_TOOL, { action: 'spawn', task: 'Unauthorized' }, origin),
    (err) => err.code === 'PROJECT_MAIN_DENIED',
  );

  // Bound Main spawns an explorer
  const spawned = await f.service.invoke(EXPLORE_TOOL, {
    action: 'spawn',
    task: 'Check if a counterexample exists for boundary case',
    label: 'Boundary check',
  }, p.context);
  assert.equal(spawned.ok, true);
  assert.equal(spawned.status, 'running');
  assert.equal(fake.started.length, 1);
  assert.equal(fake.started[0].input.cwd, p.status.main.cwd);
  assert.deepEqual(fake.started[0].input.toolNames, EXPLORE_TOOL_NAMES);

  // Stopping the project Goal cancels the running explorer and its Host task cleanly
  await f.service.goal('stop', { projectId: p.projectId }, origin);
  assert.equal(fake.started[0].stopCalls, 1);
  assert.equal([...f.tasks.values()].find(task => task.metadata?.exploreId === spawned.exploreId).status, 'canceled');
  const st = await f.service.invoke(EXPLORE_TOOL, { action: 'status', exploreId: spawned.exploreId }, p.context);
  assert.equal(st.status, 'stopped');
});

for (const liveRead of ['read', 'math_material_read']) test(`Main may resume with pending Explorer only when live file access is scoped: ${liveRead}`, async (t) => {
  const f = await createProjectServiceFixture(t);
  const p = await f.create({ problem: 'Historical project resume under frozen prompt cache' });
  await f.service.goal('pause', { projectId: p.projectId }, origin);

  // Simulate a pre-0.44.5 Main session whose prompt cache prefix is frozen:
  // live toolNames already contain all pre-0.44.5 Goal tools (including math_goal_main),
  // while adding math_explore stays in pendingToolNames (effective: "next-turn").
  const livePreExploreTools = [
    liveRead, 'web_search', 'web_fetch', 'subagent', 'subagent_reply', 'subagent_message', 'subagent_close',
    'wait_for_tasks', 'current_status', 'loop_control',
    'gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke',
    'fact_graph_map', 'graph_neighbors', 'math_subgoal_read', 'math_reference_read',
    'search_arxiv_theorems', 'math_assign', 'math_project', 'math_goal_main',
  ];
  let pendingUpgraded = null;
  f.sdk.sessions.setActiveTools = async ({ sessionId, toolNames }) => {
    pendingUpgraded = [...toolNames];
    return { sessionId, toolNames: [...livePreExploreTools], effective: 'next-turn', pendingToolNames: [...pendingUpgraded] };
  };
  f.sdk.sessions.getToolSelection = async ({ sessionId }) => ({
    sessionId,
    toolNames: [...livePreExploreTools],
    effective: pendingUpgraded ? 'next-turn' : 'current',
    pendingToolNames: pendingUpgraded ? [...pendingUpgraded] : null,
  });

  const resume = f.service.mainGoal('resume', { projectId: p.projectId }, p.context);
  if (liveRead === 'read') await assert.rejects(resume, { code: 'MAIN_CONTROL_TOOLS_PENDING' });
  else assert.equal((await resume).state, 'active');
  assert.ok(pendingUpgraded.includes('math_explore') && pendingUpgraded.includes('math_material_read'));
  assert.equal(pendingUpgraded.includes('read'), false);
});

test('explorer-service supports subgoalId focus, session title anchor, and auto-upgrades standard explorer role to full tool mode', async (t) => {
  const f = createFakeExplorerFixture();
  t.after(() => f.service.dispose());
  const modeCalls = [];
  f.profiles.getRoleToolStatus = async (role) => ({ role, agentId: 'hana-math-explorer-1', resolvedMode: 'standard', appEnabled: true, disabledTools: [] });
  f.profiles.setRoleToolMode = async (role, agentId, mode) => {
    modeCalls.push({ role, agentId, mode });
    return { saved: true, status: { role, agentId, appEnabled: true, resolvedMode: mode, disabledTools: [] } };
  };

  const normalized = validateExploreInput({ action: 'spawn', task: 'Audit sg-02', subgoal_id: 'sg-02' });
  assert.equal(normalized.subgoalId, 'sg-02');
  assert.throws(
    () => validateExploreInput({ action: 'spawn', task: 'Bad subgoal', subgoalId: 'not-a-sg' }),
    (err) => err.code === 'RESEARCH_TOOL_INVALID_INPUT',
  );

  const spawned = await f.service.invoke({
    projectId: 'project-8f3ca12b-0000-4000-8000-000000000000',
    cwd: '/tmp/hana-math-explore-test',
    args: { action: 'spawn', task: 'Audit boundary case on sg-02', label: 'Boundary audit', subgoalId: 'sg-02' },
  }, origin);

  assert.equal(spawned.subgoalId, 'sg-02');
  assert.deepEqual(modeCalls, [{ role: 'explorer', agentId: 'hana-math-explorer-1', mode: 'full' }]);
  assert.equal(f.started[0].input.title, '[Explore · #8f3c · sg-02] Boundary audit');
  assert.match(f.started[0].input.prompt, /Subgoal sg-02 · Boundary audit/);
  assert.doesNotMatch(f.started[0].input.prompt, /math_subgoal_read|graph_neighbors/);
});

test('project-service + registerMathResearch: full-vision read-only explorer reads graph/subgoals/memory/literature/references and is hard-denied on write actions', async (t) => {
  const fake = createFakeExplorerFixture({
    explorerAgentId: 'saved-explorer',
    explorerModel: { provider: 'fixture-provider', id: 'fixture-model' },
    explorerThinkingLevel: null,
  });
  const contract = await readExplorerContract();
  const explorerSessionPath = '/fixture/app/explorer-read-only-1.jsonl';
  const coreOps = [];
  let beforeFactReturn;
  const fact_id = '0123456789abcdef';
  const markdown = `---\nfact_id: ${fact_id}\npredecessors: []\n---\n\n## statement\nS\n\n## proof\n${'长'.repeat(12000)}\n`;
  const f = await createProjectServiceFixture(t, {
    coreCall: async (_binding, operation, args) => {
      coreOps.push({ operation, args });
      if (operation === 'fact_get') {
        await beforeFactReturn?.();
        return { fact_id, predecessors: [], markdown };
      }
      if (operation === 'fact_graph_map') return { facts: [], activeSubgoals: [{ subgoalId: 'sg-alpha', title: 'Subgoal Alpha' }], abandonedSubgoals: [] };
      if (operation === 'subgoal_list') return { subgoals: [{ subgoalId: 'sg-alpha', status: 'active', title: 'Subgoal Alpha' }] };
      if (operation === 'subgoal_get') return { subgoal: { subgoalId: args.subgoalId, status: 'active', title: 'Subgoal Alpha', description: 'Prove alpha bound' } };
      if (operation === 'gm_recent') return { entries: [], hasMore: false };
      if (operation === 'gm_search') return { results: [] };
      if (operation === 'fact_search') return { results: [] };
      if (operation === 'graph_neighbors') return { anchorId: args.anchorId, facts: [], subgoals: [], memories: [] };
      return { opaque: operation, accepted: true };
    },
    explorerSessions: {
      start: (input) => {
        const turn = deferred();
        const done = deferred();
        let state = 'running';
        const record = { input, stopCalls: 0 };
        fake.started.push(record);
        void Promise.resolve(input.onBound?.({
          sessionId: 'exp-sess-ro-1',
          sessionPath: explorerSessionPath,
          agentId: input.selection.agentId,
          role: 'explorer',
          model: input.selection.model,
          cwd: input.cwd,
          kind: input.kind,
        }));
        return {
          done: done.promise,
          snapshot: () => ({ state, sessionId: 'exp-sess-ro-1', modelTurn: 1 }),
          nextTurn: () => turn.promise,
          async resume() { return { accepted: true, sessionId: 'exp-sess-ro-1', modelTurn: 2 }; },
          async complete() { state = 'completed'; done.resolve({ state: 'completed' }); return { state: 'completed' }; },
          async stop() { record.stopCalls += 1; state = 'stopped'; const snap = { state: 'stopped', error: 'EXPLICIT_STOP' }; turn.resolve(snap); done.resolve(snap); return snap; },
        };
      },
    },
  });
  enableExplorer(f, ['gm_search']);
  f.profiles.getExplorerSelection = async () => ({
    schemaVersion: 1,
    state: 'available',
    role: 'explorer',
    agentId: 'saved-explorer',
    model: { provider: 'fixture-provider', id: 'fixture-model' },
    contract: { ...contract.binding, configuredIdentitySha256: 'a'.repeat(64), configuredContractSha256: 'b'.repeat(64) },
  });
  await f.service.dispose();
  await f.open();

  const registeredTools = new Map();
  const toolSdk = {
    dataDir: f.sdk.dataDir,
    tools: {
      async register(tool) {
        registeredTools.set(tool.name, tool);
        return () => { registeredTools.delete(tool.name); };
      },
    },
    resources: { async stage() { throw new Error('unused'); } },
  };
  const researchStub = {
    async run() { throw new Error('unused'); },
    async status() { throw new Error('unused'); },
    async result() { throw new Error('unused'); },
    async stop() { throw new Error('unused'); },
    async setupStatus() { throw new Error('unused'); },
    async setToolMode() { throw new Error('unused'); },
    async recordSubmissionInputRejection() {},
    handlesSession() { return false; },
    async invoke() { throw Object.assign(new Error('LEGACY_FALLBACK_FORBIDDEN'), { code: 'LEGACY_FALLBACK_FORBIDDEN' }); },
  };
  const registration = await registerMathResearch(toolSdk, researchStub, f.service);
  t.after(() => registration.dispose());

  const p = await f.create({ problem: 'Full-vision explorer read-only test' });
  const subgoalId = 'sg-alpha';

  const spawned = await f.service.invoke(EXPLORE_TOOL, {
    action: 'spawn',
    task: 'Inspect graph and subgoal alpha',
    subgoalId,
    label: 'Inspect Alpha',
  }, p.context);
  assert.equal(spawned.ok, true);
  assert.equal(spawned.subgoalId, subgoalId);

  const explorerCtx = { sessionPath: explorerSessionPath, callToken: 'explorer-token-1', messageId: null, messageText: null };
  assert.equal(f.service.handlesExplorer(explorerCtx), true);
  const material = (context, path) => registeredTools.get('math_material_read').execute({ context, path });
  for (const context of [explorerCtx, p.context]) {
    assert.equal((await material(context, './PROBLEM.md')).details.content.trim(), 'Full-vision explorer read-only test');
    assert.equal((await material(context, '../workers/worker-1/local_memory/notes.jsonl')).details.error.code, 'ROLE_DENIED');
  }
  assert.deepEqual((await material(p.context, 'skills')).details.skills, ['skills/elaboration/SKILL.md']);
  assert.equal((await material(explorerCtx, 'skills/elaboration/SKILL.md')).details.error.code, 'ROLE_DENIED');

  const read = (context, cursor) => registeredTools.get('fact_get').execute({ context, fact_id, cursor });
  assert.deepEqual((await read(explorerCtx, null)).details, (await read(explorerCtx, 'start')).details);
  const first = (await read(explorerCtx, 'start')).details;
  assert.ok(first.nextCursor);
  const second = (await read(explorerCtx, first.nextCursor)).details;
  assert.equal(second.offsetBytes, first.endBytes);
  assert.deepEqual(coreOps.at(-1), { operation: 'fact_get', args: { fact_id } });
  const other = await f.create({ problem: 'Another project with identical Markdown' });
  assert.equal((await read(other.context, first.nextCursor)).details.error.code, 'FACT_GET_CURSOR_INVALID');

  assert.equal(fake.started.at(-1).input.toolNames.includes('gm_search'), false);
  const mapRes = await registeredTools.get('fact_graph_map').execute({ context: explorerCtx });
  assert.equal(mapRes.isError, false);
  assert.equal(Array.isArray(mapRes.details.activeSubgoals), true);

  const sgListRes = await registeredTools.get('math_subgoal_read').execute({ action: 'list', context: explorerCtx });
  assert.equal(sgListRes.isError, false);
  assert.equal(sgListRes.details.subgoals.some((s) => s.subgoalId === subgoalId), true);

  const sgGetRes = await registeredTools.get('math_subgoal_read').execute({ action: 'get', subgoalId, context: explorerCtx });
  assert.equal(sgGetRes.isError, false);
  assert.equal(sgGetRes.details.subgoal.title, 'Subgoal Alpha');

  const gmRecentRes = await registeredTools.get('gm_recent').execute({ limit: 5, context: explorerCtx });
  assert.equal(gmRecentRes.isError, false);
  assert.equal(Array.isArray(gmRecentRes.details.entries), true);

  const refListRes = await registeredTools.get('math_reference_read').execute({ action: 'list', context: explorerCtx });
  assert.equal(refListRes.isError, false);
  assert.deepEqual(refListRes.details.referenceProjects, []);

  const litRes = await registeredTools.get('search_arxiv_theorems').execute({ query: 'Riemann Siegel', num_results: 3, context: explorerCtx });
  assert.equal(litRes.isError, false);

  const readCoreCountBeforeWrites = coreOps.length;
  for (const [toolName, args] of [
    ['math_subgoal', { action: 'create', title: 'Forbidden', description: 'Nope' }],
    ['gm_add', { kind: 'direction', claim: 'Forbidden write' }],
    ['gm_search', { query: 'disabled read' }],
    ['fact_submit', { statement: 'S', proof: 'P' }],
    ['fact_revoke', { fact_id: '0123456789abcdef', reason: 'Nope' }],
    ['math_assign', { task: 'Forbidden assignment' }],
    ['math_explore', { action: 'list' }],
  ]) {
    const denied = await registeredTools.get(toolName).execute({ ...args, context: explorerCtx });
    assert.equal(denied.isError, true, `${toolName} must be denied for explorer`);
    assert.equal(denied.details.error.code, 'EXPLORER_TOOL_DENIED', `${toolName} must return EXPLORER_TOOL_DENIED`);
  }
  assert.equal(coreOps.length, readCoreCountBeforeWrites, 'denied explorer writes must never touch Core');

  // Stopping the explorer also revokes a continuation while Core is reading.
  beforeFactReturn = () => f.service.invoke(EXPLORE_TOOL, { action: 'stop', exploreId: spawned.exploreId }, p.context);
  const stopped = await read(explorerCtx, first.nextCursor);
  assert.equal(f.service.handlesExplorer(explorerCtx), false);
  assert.equal(stopped.details.error?.code, 'EXPLORER_SESSION_INACTIVE');
  assert.equal((await read(explorerCtx, first.nextCursor)).isError, true);
  assert.equal(coreOps.length, readCoreCountBeforeWrites + 1);
});
