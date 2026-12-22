import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { strictifyJsonSchema } from '../packages/hana-math/action-registry.mjs';
import { objectiveTools, verifierToolRequest, workerToolRequest } from '../packages/hana-math/objective-tools.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { createResearchRunExecution } from '../packages/hana-math/research/run-execution.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';

const FID = 'a1b2c3d4e5f60718';
const PID = '0123456789abcdef';
const MODEL = { provider: 'fixture-provider', id: 'fixture-model' };

const turn = () => new Promise(setImmediate);
async function until(predicate) {
  for (let i = 0; i < 5000; i += 1) {
    if (predicate()) return;
    await turn();
  }
  assert.fail('Fixture condition did not settle');
}

function makeFactGetDecl(name = 'fact_get', { strict = true, schemaKey = 'parameters' } = {}) {
  const base = structuredClone(objectiveTools.fact_get);
  const schema = strict ? strictifyJsonSchema(base.parameters) : base.parameters;
  return { name, description: base.description, [schemaKey]: schema };
}

test('verifierToolRequest removes section and proofId from fact_get across provider formats and Host aliases', () => {
  const otherTool = {
    name: 'math_verification_report',
    description: 'Submit independent review.',
    parameters: { type: 'object', properties: { verdict: { type: 'string' } }, required: ['verdict'], additionalProperties: false },
  };
  const selection = {
    requested: ['web_search', 'web_fetch', 'fact_get', 'search_arxiv_theorems', 'math_verification_report'],
    resolved: ['web_search', 'web_fetch', 'opaque-fact-get-1', 'search_arxiv_theorems', 'math_verification_report'],
    effective: 'current',
    pendingToolNames: null,
  };

  // OpenAI Chat Completions (tools[].function.parameters, strict required)
  const chatPayload = {
    tools: [
      { type: 'function', function: { ...makeFactGetDecl('opaque-fact-get-1', { strict: true }), strict: true } },
      { type: 'function', function: otherTool },
    ],
  };
  const chatOut = verifierToolRequest(chatPayload, selection);
  assert.ok(chatOut);
  const chatFn = chatOut.payload.tools[0].function;
  assert.deepEqual(Object.keys(chatFn.parameters.properties).sort(), ['cursor', 'factId']);
  assert.deepEqual(chatFn.parameters.required, ['factId', 'cursor']);
  assert.equal(chatFn.parameters.additionalProperties, false);
  assert.equal(chatFn.strict, true);
  assert.match(chatFn.description, /only read verified statements/i);
  assert.equal(chatOut.payload.tools[1].function, otherTool);
  // Original payload is not mutated.
  assert.ok(Object.hasOwn(chatPayload.tools[0].function.parameters.properties, 'section'));

  // OpenAI Responses (input[].tools[] + messages untouched)
  const msg = { type: 'message', role: 'user', content: 'fact_get section full' };
  const responsesPayload = {
    input: [
      msg,
      { type: 'additional_tools', tools: [{ type: 'function', ...makeFactGetDecl('opaque-fact-get-1', { strict: true }) }] },
    ],
  };
  const responsesOut = verifierToolRequest(responsesPayload, selection);
  assert.ok(responsesOut);
  assert.equal(responsesOut.payload.input[0], msg);
  assert.deepEqual(Object.keys(responsesOut.payload.input[1].tools[0].parameters.properties).sort(), ['cursor', 'factId']);
  assert.deepEqual(responsesOut.payload.input[1].tools[0].parameters.required, ['factId', 'cursor']);

  // Anthropic (input_schema, non-strict required)
  const anthropicPayload = {
    tools: [makeFactGetDecl('opaque-fact-get-1', { strict: false, schemaKey: 'input_schema' })],
  };
  const anthropicOut = verifierToolRequest(anthropicPayload, selection);
  assert.ok(anthropicOut);
  assert.deepEqual(Object.keys(anthropicOut.payload.tools[0].input_schema.properties).sort(), ['cursor', 'factId']);
  assert.deepEqual(anthropicOut.payload.tools[0].input_schema.required, ['factId']);

  // Gemini (config.tools[].functionDeclarations[].parametersJsonSchema)
  const geminiPayload = {
    config: {
      tools: [{ functionDeclarations: [makeFactGetDecl('opaque-fact-get-1', { strict: false, schemaKey: 'parametersJsonSchema' })] }],
    },
  };
  const geminiOut = verifierToolRequest(geminiPayload, selection);
  assert.ok(geminiOut);
  const geminiDecl = geminiOut.payload.config.tools[0].functionDeclarations[0];
  assert.deepEqual(Object.keys(geminiDecl.parametersJsonSchema.properties).sort(), ['cursor', 'factId']);
  assert.deepEqual(geminiDecl.parametersJsonSchema.required, ['factId']);

  // Tool name outside confirmed selection is ignored (returns undefined)
  assert.equal(verifierToolRequest({ tools: [makeFactGetDecl('unlisted-fact-get')] }, selection), undefined);

  // pendingToolNames takes precedence over resolved
  const deferredSelection = { ...selection, pendingToolNames: ['pending-fact-get-2'] };
  const deferredOut = verifierToolRequest({ tools: [makeFactGetDecl('pending-fact-get-2')] }, deferredSelection);
  assert.ok(deferredOut);
  assert.deepEqual(Object.keys(deferredOut.payload.tools[0].parameters.properties).sort(), ['cursor', 'factId']);

  // Shared helper still projects Worker scoped records cleanly
  const workerSelection = { requested: ['objective'], resolved: ['opaque-objective'], effective: 'current', pendingToolNames: null };
  const workerPayload = {
    tools: [{ name: 'opaque-objective', description: objectiveTools.objective.description, parameters: strictifyJsonSchema(objectiveTools.objective.parameters) }],
  };
  const workerOut = workerToolRequest(workerPayload, workerSelection);
  assert.ok(workerOut);
  assert.equal(Object.hasOwn(workerOut.payload.tools[0].parameters.properties, 'objectiveId'), false);
  assert.deepEqual(workerOut.payload.tools[0].parameters.properties.action.enum, ['get']);
});

test('createResearchSessions.beforeProviderRequest projects fact_get for active bound Verifier runs only', async t => {
  const known = new Map();
  const selections = new Map();
  const callbacks = new Map();
  let count = 0;

  const appTools = ['fact_get', 'search_arxiv_theorems', 'math_verification_report', 'math_material_read']
    .map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
  const aliases = new Map([['fact_get', 'opaque-fact-get-9']]);
  const sdk = {
    models: { async listAvailable() { return { models: [{ ...MODEL }] }; } },
    tools: { async list() { return structuredClone(appTools); } },
    sessions: {
      async create(input) {
        count += 1;
        const sessionId = `verifier-s-${count}`;
        const sessionPath = `/fixture/sessions/${sessionId}.jsonl`;
        const session = {
          ok: true, namespace: 'app', sessionId, sessionPath, path: sessionPath,
          agentId: input.agentId, cwd: input.cwd, modelProvider: input.model.provider, modelId: input.model.id,
          ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: input.kind ?? null,
          sessionRef: { sessionId, sessionPath },
        };
        known.set(sessionId, { ...session, lifecycle: 'active' });
        return structuredClone(session);
      },
      async get({ sessionId }) {
        const { kind, lifecycle, ...value } = structuredClone(known.get(sessionId));
        return { session: { ...value, sessionKind: kind } };
      },
      async list() { return { sessions: [...known.values()].map(s => structuredClone(s)) }; },
      async context({ sessionId }) { return { sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: 'fixture', model: MODEL }; },
      async setActiveTools(input) {
        const toolNames = input.toolNames.map(n => aliases.get(n) ?? n);
        const sel = { sessionId: input.sessionId, toolNames, effective: 'current', pendingToolNames: null };
        selections.set(input.sessionId, sel);
        return structuredClone(sel);
      },
      async getToolSelection(input) { return structuredClone(selections.get(input.sessionId)); },
      async send(input) {
        const s = known.get(input.sessionId);
        return { accepted: true, sessionId: s.sessionId, sessionPath: s.sessionPath, sessionRef: { ...s.sessionRef } };
      },
      async abort(input) {
        const s = known.get(input.sessionId);
        return { aborted: true, sessionId: s.sessionId, sessionRef: { ...s.sessionRef } };
      },
    },
    bus: {
      async subscribe(listener, filter) {
        callbacks.set(filter.sessionPath, listener);
        const dispose = async () => { callbacks.delete(filter.sessionPath); };
        return Object.assign(dispose, { ready: Promise.resolve(), disposeAsync: dispose });
      },
    },
  };

  const sessions = createResearchSessions(sdk);
  t.after(() => sessions.dispose());

  // Objective Verifier run (has fact_get)
  const objectiveRun = sessions.start({
    role: 'verifier',
    selection: { agentId: 'hana-math-verifier-saved', model: { ...MODEL } },
    cwd: '/fixture/research/run/verifier-1',
    toolNames: ['web_search', 'web_fetch', 'fact_get', 'search_arxiv_theorems', 'math_verification_report'],
    prompt: 'Review candidate.',
    deadlineAt: Date.now() + 60000,
    onBound: async () => {},
  });
  await until(() => objectiveRun.snapshot().sendState === 'accepted');
  const snap = objectiveRun.snapshot();

  const payload = { tools: [makeFactGetDecl('opaque-fact-get-9', { strict: true })] };
  const projectedById = sessions.beforeProviderRequest({ session: { sessionId: snap.sessionId, sessionPath: snap.sessionPath }, payload });
  assert.ok(projectedById);
  assert.deepEqual(Object.keys(projectedById.payload.tools[0].parameters.properties).sort(), ['cursor', 'factId']);
  assert.deepEqual(projectedById.payload.tools[0].parameters.required, ['factId', 'cursor']);

  const projectedByPath = sessions.beforeProviderRequest({ session: { sessionPath: snap.sessionPath }, payload });
  assert.ok(projectedByPath);
  assert.deepEqual(Object.keys(projectedByPath.payload.tools[0].parameters.properties).sort(), ['cursor', 'factId']);

  // Unrelated session is ignored
  assert.equal(sessions.beforeProviderRequest({ session: { sessionId: 'other-session' }, payload }), undefined);

  // Timed Verifier run (no fact_get in requested tools) is ignored
  const timedRun = sessions.start({
    role: 'verifier',
    selection: { agentId: 'hana-math-verifier-saved', model: { ...MODEL } },
    cwd: '/fixture/research/run/verifier-2',
    toolNames: ['web_search', 'web_fetch', 'search_arxiv_theorems', 'math_material_read', 'math_verification_report'],
    prompt: 'Review timed candidate.',
    deadlineAt: Date.now() + 60000,
    onBound: async () => {},
  });
  await until(() => timedRun.snapshot().sendState === 'accepted');
  const timedSnap = timedRun.snapshot();
  assert.equal(sessions.beforeProviderRequest({ session: { sessionId: timedSnap.sessionId }, payload }), undefined);

  // Once the Objective Verifier completes, beforeProviderRequest stops projecting
  callbacks.get(snap.sessionPath)({
    type: 'agent_end',
    messages: [{ role: 'assistant', content: 'Review complete.', stopReason: 'stop' }],
  }, snap.sessionPath);
  await objectiveRun.done;
  assert.equal(sessions.beforeProviderRequest({ session: { sessionId: snap.sessionId }, payload }), undefined);
});

test('Verifier fact_get returns clear invalid_input on non-statement/proofId/bad factId and preserves statement-only and ROLE_DENIED boundaries', async t => {
  const registered = new Map();
  const readCalls = [];
  const sessionPath = '/fixture/sessions/verifier-e2e.jsonl';
  const entry = { sessionId: 'verifier-e2e', submissionId: 'sub-1' };
  const binding = {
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
  };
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
  const bindings = {
    hasActivePath: (p) => p === sessionPath,
    authorize: async (_name, ctx) => {
      assert.equal(ctx.sessionPath, sessionPath);
      return binding;
    },
  };
  const runExecution = createResearchRunExecution({
    sdk: { dataDir: '/fixture/data' },
    store: {},
    contexts: {},
    profiles: {},
    createCore: () => { throw new Error('unexpected core call'); },
    literature: {},
    bindings,
    referenceReader: {},
    sessionCleanup: {},
    deferHistoricalWork: true,
    isDisposed: () => false,
    runStore: {
      runs,
      nonces: new Map(),
      recoveryErrors: [],
      unconfirmedWorkers: new Set(),
      admittedProjects: new Set(['proj-1']),
      isDataRootFailed: () => false,
      getActive: () => null,
      setActive: () => {},
      persist: async () => {},
      ensure: () => {},
      assertRound: () => {},
      view: () => ({}),
      releaseCoordinator: () => {},
      unschedule: async () => {},
      confirmGlobalResearchIdle: async () => {},
      owned: async () => runRecord,
      projectWorker: () => null,
      objectiveSessionFailure: () => {},
      inGracefulRound: () => false,
      recoveryCheck: async () => ({}),
    },
    runRuntime: {
      step: async (_r, fn) => fn(),
      createCoreTask: async () => {},
      terminate: async () => {},
      phase: async () => {},
      coreCall: async () => { throw new Error('unexpected core call'); },
      round: async () => {},
      workspace: async () => ({}),
      toolScope: () => ({ objective: true }),
      assertInvocation: () => entry,
    },
    verification: {
      tryHandleCoverageReport: () => ({ handled: false }),
      handleVerificationReport: async () => ({}),
      handleFactSubmit: async () => ({}),
      readReview: async () => ({}),
      handleSubmissionAttemptError: async ({ error }) => { throw error; },
      recordSubmissionInputRejection: async () => {},
    },
  });

  const researchService = {
    handlesSession: (p) => p === sessionPath,
    run: async () => ({}),
    status: async () => ({}),
    setupStatus: async () => ({}),
    setToolMode: async () => ({}),
    result: async () => ({}),
    stop: async () => ({}),
    invoke: runExecution.invoke,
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
  const callFactGet = (args) => registered.get('fact_get').execute({ ...args, context });

  // 1. Valid statement reads succeed (default, explicit section='statement', and strict null padding)
  for (const args of [
    { factId: FID },
    { factId: FID, section: 'statement' },
    { factId: FID, section: null, proofId: null, cursor: null },
  ]) {
    const res = await callFactGet(args);
    assert.equal(res.isError, false, JSON.stringify(res.details));
    assert.equal(res.details.factId, FID);
    assert.equal(res.details.statement, 'Every bounded monotone sequence converges.');
    assert.equal(Object.hasOwn(res.details, 'proof'), false);
    assert.equal(Object.hasOwn(res.details, 'intuition'), false);
  }
  assert.equal(readCalls.length, 3);

  // 2. Non-statement sections and proofId return clear invalid_input (never opaque ROLE_DENIED)
  for (const args of [
    { factId: FID, section: 'full' },
    { factId: FID, section: 'proof' },
    { factId: FID, section: 'intuition' },
    { factId: FID, section: 'proofs' },
    { factId: FID, section: 'proof', proofId: PID },
  ]) {
    const res = await callFactGet(args);
    assert.equal(res.isError, true);
    assert.equal(res.details.error.code, 'VERIFIER_STATEMENT_ONLY');
    assert.equal(res.details.error.category, 'invalid_input');
    assert.equal(res.details.error.retryable, false);
    assert.match(res.details.error.message, /only read verified Fact statements/i);
    assert.match(res.details.error.message, /factId only/i);
  }
  assert.equal(readCalls.length, 3);

  // 3. Malformed factId returns actionable VERIFIER_FACT_ID_INVALID (never ROLE_DENIED)
  const badId = await callFactGet({ factId: 'not-a-valid-fact-id' });
  assert.equal(badId.isError, true);
  assert.equal(badId.details.error.code, 'VERIFIER_FACT_ID_INVALID');
  assert.equal(badId.details.error.category, 'invalid_input');
  assert.equal(badId.details.error.retryable, false);
  assert.match(badId.details.error.message, /16-character lowercase hexadecimal/i);
  assert.equal(readCalls.length, 3);

  // 4. Unauthorized Verifier (no active readStatement grant) still fails with ROLE_DENIED
  allowReadStatement = false;
  const denied = await callFactGet({ factId: FID, section: 'full' });
  assert.equal(denied.isError, true);
  assert.equal(denied.details.error.code, 'ROLE_DENIED');
  assert.equal(denied.details.error.category, 'permission_denied');
});
