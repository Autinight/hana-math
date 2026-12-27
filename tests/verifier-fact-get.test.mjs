import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createResearchBindings } from '../packages/hana-math/research-bindings.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createResearchInvocation } from '../packages/hana-math/research/run-invocation.mjs';

const FID = '0123456789abcdef';

test('a verifier can read a statement without listing all sessions and loses access on retirement', async t => {
  const registered = new Map();
  const sessionPath = '/fixture/verifier-e2e.jsonl';
  const entry = { sessionId: 'verifier-e2e', submissionId: 'sub-1' };
  const agent = {
    id: 'saved-verifier',
    state: 'active',
    deletedAt: null,
    ownerPluginId: 'hana-math',
    visibility: 'plugin_private',
    plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'verifier' },
  };
  const bindingSdk = {
    agents: {
      async list() { return { ok: true, agents: [agent] }; },
    },
    sessions: {
      async get(ref) {
        assert.equal(ref.sessionPath, sessionPath);
        return {
          session: {
            sessionId: 'verifier-e2e',
            path: sessionPath,
            ownerPluginId: 'hana-math',
            visibility: 'plugin_private',
            namespace: 'app',
            agentId: 'saved-verifier',
            cwd: '/fixture/research/run-1/verifier',
            sessionKind: 'math-research:run-1:1',
          },
        };
      },
      async list() {
        throw Object.assign(new Error('App RPC message exceeds the 32 MiB limit'), { code: 'APP_RPC_MESSAGE_TOO_LARGE' });
      },
    },
  };
  const bindings = createResearchBindings(bindingSdk, { isRunActive: (id) => id === 'run-1' });
  bindings.register({
    runId: 'run-1',
    projectId: 'proj-1',
    role: 'verifier',
    agentId: 'saved-verifier',
    author: 'saved-verifier',
    sessionId: 'verifier-e2e',
    sessionPath,
    cwd: '/fixture/research/run-1/verifier',
    submissionId: 'sub-1',
    objectiveId: 'obj-1',
  });

  let retireDuringRead = false;
  const reviewHandle = {
    entry,
    handle: { snapshot: () => ({ sessionId: 'verifier-e2e', state: 'running', roundEnded: false }) },
    async readStatement(factId) {
      if (retireDuringRead) agent.state = 'retired';
      return { factId, statement: 'Every bounded monotone sequence converges.' };
    },
  };
  const runRecord = {
    meta: {
      runId: 'run-1',
      projectId: 'proj-1',
      state: 'running',
      assignmentVersion: 1,
      privateAssignment: { objectiveId: 'obj-1', assignmentVersion: 1 },
      submissions: [{ submissionId: 'sub-1', state: 'verifying', assignmentVersion: 1 }],
    },
    handles: [reviewHandle],
    operations: new Set(),
  };
  const runs = new Map([['run-1', runRecord]]);
  const invoke = createResearchInvocation({
    runs, bindings,
    toolScope: () => ({ objective: true }),
    assertInvocation: () => entry,
    tryHandleCoverageReport: () => ({ handled: false }),
    coreCall: async () => { throw new Error('unexpected core call'); },
  });

  const researchService = {
    handlesSession: (p) => p === sessionPath,
    run: async () => ({}),
    status: async () => ({}),
    setupStatus: async () => ({}),
    setToolMode: async () => ({}),
    result: async () => ({}),
    stop: async () => ({}),
    invoke,
    recordSubmissionInputRejection: async () => {},
  };
  const toolSdk = {
    dataDir: path.join(os.tmpdir(), 'hana-math-verifier-fact-get-test'),
    tools: {
      async register(def) {
        registered.set(def.name, def);
        return () => registered.delete(def.name);
      },
    },
    resources: { stageFile: async () => ({}) },
  };
  const reg = await registerMathResearch(toolSdk, researchService);
  t.after(() => reg.dispose());

  const context = Object.freeze({ callToken: 'tok-verifier-1', sessionPath });
  const callVerifierGet = (args) => registered.get('verifier_fact_get').execute({ ...args, context });

  const res = await callVerifierGet({ factId: FID });
  assert.equal(res.isError, false, JSON.stringify(res.details));
  assert.equal(res.details.factId, FID);
  assert.equal(res.details.statement, 'Every bounded monotone sequence converges.');
  assert.equal(Object.hasOwn(res.details, 'proof'), false);
  const oldToolDenied = await registered.get('fact_get').execute({ factId: FID, context });
  assert.equal(oldToolDenied.isError, true);
  assert.equal(oldToolDenied.details.error.code, 'ROLE_DENIED');
  retireDuringRead = true;
  const revokedMidRead = await callVerifierGet({ factId: FID });
  assert.equal(revokedMidRead.isError, true);
  assert.equal(revokedMidRead.details.error.code, 'ROLE_DENIED');
  agent.state = 'active';
  delete reviewHandle.readStatement;
  const denied = await callVerifierGet({ factId: FID });
  assert.equal(denied.isError, true);
  assert.equal(denied.details.error.code, 'ROLE_DENIED');
});

test('a relocated verifier still reads the statement for its own review', async t => {
  const registered = new Map();
  const oldPath = '/fixture/verifier-old.jsonl';
  const relocatedPath = '/fixture/verifier-relocated.jsonl';
  const invoked = [];
  let invokeObjectiveCalls = 0;
  const toolSdk = {
    dataDir: path.join(os.tmpdir(), 'hana-math-verifier-relocate-test'),
    tools: {
      async register(def) {
        registered.set(def.name, def);
        return () => registered.delete(def.name);
      },
    },
    resources: { stageFile: async () => ({}) },
  };
  const researchService = {
    handlesSession: (p) => p === oldPath,
    run: async () => ({}),
    status: async () => ({}),
    setupStatus: async () => ({}),
    setToolMode: async () => ({}),
    result: async () => ({}),
    stop: async () => ({}),
    invoke: async (name, args, ctx) => {
      invoked.push({ name, args, sessionPath: ctx.sessionPath });
      return { factId: args.factId, statement: 'Relocated read succeeded.' };
    },
    recordSubmissionInputRejection: async () => {},
  };
  const projects = {
    create: async () => ({}),
    list: async () => ({}),
    status: async () => ({}),
    stop: async () => ({}),
    result: async () => ({}),
    invoke: async () => ({}),
    handles: () => false,
    goal: async () => ({}),
    handlesRefiner: async () => false,
    invokeRefiner: async () => { throw new Error('unexpected refiner call'); },
    invokeObjective: async () => { invokeObjectiveCalls++; throw Object.assign(new Error('ROLE_DENIED'), { code: 'ROLE_DENIED' }); },
  };
  const reg = await registerMathResearch(toolSdk, researchService, projects);
  t.after(() => reg.dispose());

  const res = await registered.get('verifier_fact_get').execute({
    factId: FID,
    context: Object.freeze({ callToken: 'tok-relocated', sessionPath: relocatedPath }),
  });
  assert.equal(res.isError, false, JSON.stringify(res.details));
  assert.equal(res.details.statement, 'Relocated read succeeded.');
  assert.equal(invokeObjectiveCalls, 0, 'must never route verifier_fact_get to projects.invokeObjective');
  assert.deepEqual(invoked, [{ name: 'verifier_fact_get', args: { factId: FID }, sessionPath: relocatedPath }]);
});
