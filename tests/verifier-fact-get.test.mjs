import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { objectiveTools, objectiveToolNames } from '../packages/hana-math/objective-tools.mjs';
import { createResearchBindings } from '../packages/hana-math/research-bindings.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createResearchInvocation } from '../packages/hana-math/research/run-invocation.mjs';

const FID = '0123456789abcdef';

test('Verifier gets dedicated verifier_fact_get (factId + cursor only) and does NOT receive shared fact_get', () => {
  const verifierTools = objectiveToolNames('verifier');
  assert.ok(verifierTools.includes('verifier_fact_get'));
  assert.ok(verifierTools.includes('math_verification_report'));
  assert.ok(verifierTools.includes('search_arxiv_theorems'));
  assert.equal(verifierTools.includes('fact_get'), false, 'fact_get must NOT be exposed to Verifier');

  for (const role of ['main', 'worker']) {
    const tools = objectiveToolNames(role);
    assert.ok(tools.includes('fact_get'), `${role} must keep fact_get`);
    assert.equal(tools.includes('verifier_fact_get'), false, `${role} must NOT receive verifier_fact_get`);
  }

  const decl = objectiveTools.verifier_fact_get;
  assert.ok(decl);
  assert.deepEqual(Object.keys(decl.parameters.properties).sort(), ['cursor', 'factId']);
  assert.deepEqual(decl.parameters.required, ['factId']);
  assert.equal(decl.parameters.additionalProperties, false);
  assert.equal(Object.hasOwn(decl.parameters.properties, 'section'), false);
  assert.equal(Object.hasOwn(decl.parameters.properties, 'proofId'), false);
});

test('verifier_fact_get succeeds with O(1) session:get even when session:list explodes (APP_RPC_MESSAGE_TOO_LARGE), rejects fact_get for Verifier, and blocks other roles', async t => {
  const registered = new Map();
  const readCalls = [];
  let sessionGetCalls = 0;
  let sessionListCalls = 0;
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
        sessionGetCalls += 1;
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
        sessionListCalls += 1;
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

  let allowReadStatement = true;
  const reviewHandle = {
    entry,
    handle: { snapshot: () => ({ sessionId: 'verifier-e2e', state: 'running', roundEnded: false }) },
    get readStatement() {
      if (!allowReadStatement) return undefined;
      return async (factId) => {
        readCalls.push(factId);
        return { factId, statement: 'Every bounded monotone sequence converges.' };
      };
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

  // 1. Valid verifier_fact_get calls succeed with 1 session:get and ZERO session:list calls
  for (const args of [{ factId: FID }, { factId: FID, cursor: null }]) {
    const res = await callVerifierGet(args);
    assert.equal(res.isError, false, JSON.stringify(res.details));
    assert.equal(res.details.factId, FID);
    assert.equal(res.details.statement, 'Every bounded monotone sequence converges.');
    assert.equal(Object.hasOwn(res.details, 'proof'), false);
  }
  assert.equal(readCalls.length, 2);
  assert.equal(sessionListCalls, 0, 'verifier_fact_get must never call session:list');
  assert.equal(sessionGetCalls, 4, 'O(1) session:get at entry + post-lookup delivery reauth per call, zero session:list');

  // 2. Extra fields (section / proofId) are rejected at schema validation
  for (const args of [{ factId: FID, section: 'full' }, { factId: FID, proofId: 'fedcba9876543210' }]) {
    const res = await callVerifierGet(args);
    assert.equal(res.isError, true);
    assert.equal(res.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.equal(res.details.error.category, 'invalid_input');
  }
  assert.equal(readCalls.length, 2);

  // 3. Verifier calling shared fact_get is refused with ROLE_DENIED
  const oldToolDenied = await registered.get('fact_get').execute({ factId: FID, context });
  assert.equal(oldToolDenied.isError, true);
  assert.equal(oldToolDenied.details.error.code, 'ROLE_DENIED');
  assert.equal(sessionListCalls, 0);

  // 4. Malformed factId returns VERIFIER_FACT_ID_INVALID
  const badId = await callVerifierGet({ factId: 'not-a-valid-fact-id' });
  assert.equal(badId.isError, true);
  assert.equal(badId.details.error.code, 'VERIFIER_FACT_ID_INVALID');
  assert.equal(badId.details.error.category, 'invalid_input');

  // 5. Post-lookup delivery reauthorization blocks statement delivery if Verifier role is retired mid-read
  const origRead = reviewHandle.readStatement;
  Object.defineProperty(reviewHandle, 'readStatement', {
    configurable: true,
    get() {
      if (!allowReadStatement) return undefined;
      return async (factId) => {
        agent.state = 'retired';
        return origRead(factId);
      };
    },
  });
  const revokedMidRead = await callVerifierGet({ factId: FID });
  assert.equal(revokedMidRead.isError, true);
  assert.equal(revokedMidRead.details.error.code, 'ROLE_DENIED');
  agent.state = 'active';
  assert.equal(sessionListCalls, 0);

  // 6. Unauthorized Verifier without active readStatement grant fails with ROLE_DENIED
  allowReadStatement = false;
  const denied = await callVerifierGet({ factId: FID });
  assert.equal(denied.isError, true);
  assert.equal(denied.details.error.code, 'ROLE_DENIED');
  assert.equal(sessionListCalls, 0);
});

test('relocated Verifier calling verifier_fact_get routes to researchService.invoke instead of projects.invokeObjective', async t => {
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
