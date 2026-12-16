import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createResearchBindings } from '../packages/hana-math/research-bindings.mjs';
import { createMainControlService } from '../packages/hana-math/main-control-service.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createPaperDispatch } from '../packages/hana-math/paper-studio/paper-dispatch.mjs';
import { createPaperBindings } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { applyLedgerUpdates } from '../packages/hana-math/paper-studio/paper-review-schema.mjs';
import { fixture as projectFixture, origin as projectOrigin } from './helpers/project-service-fixture.mjs';

// ============================================================================
// Wave 5C (A3): Ordinary worker start captures late failure receipt with runId
// ============================================================================

test('Wave 5C A3: ordinary worker start records late failure runId, runOwnership, and delivers stop after bounded timeout', async (t) => {
  let releaseGate;
  const startGate = { promise: new Promise((resolve) => { releaseGate = resolve; }) };
  let entered;
  const startEntered = new Promise((resolve) => { entered = resolve; });

  const f = await projectFixture(t, {
    timeouts: { controlMs: 250, coreQueueWaitMs: 5000 },
    onAdmission: () => entered(),
    startGate,
    startError: true,
    startErrorCode: 'LATE_START_FAILED',
    knownRun: true,
  });

  const created = await f.create({ problem: 'Wave 5C A3 late failure', title: 'A3', startGoal: false });
  const mainCtx = created.context;
  await f.service.assign({ task: 'Prove A3 lemma', idempotencyKey: 'a3-assign-1' }, mainCtx);

  const startPromise = f.service.start({ projectId: created.projectId, idempotencyKey: 'a3-start-1' }, mainCtx);
  await startEntered;
  await assert.rejects(startPromise, (err) => err?.code === 'PROJECT_CONTROL_TIMEOUT');

  // Request stop while late receipt has not arrived yet
  await f.service.stop({ projectId: created.projectId }, projectOrigin).catch(() => {});

  // Now the late failure receipt WITH runId ('run-1') arrives from ResearchService!
  releaseGate();
  await new Promise((resolve) => setTimeout(resolve, 60));

  const saved = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research', 'projects', created.projectId, 'project.json'), 'utf8'));
  const w = saved.worker;
  assert.equal(w.lastRun, 'run-1', 'late failure runId must be recorded on worker.lastRun');
  assert.ok(w.runs.includes('run-1'), 'late failure runId must be recorded in worker.runs');
  assert.equal(w.start.runId, 'run-1', 'late failure runId must be recorded on worker.start.runId');
  assert.equal(w.start.state, 'settled', 'delivering pending stop to late runId settles worker start state');
  assert.equal(w.runOwnership?.['run-1']?.kind, 'goal');
  assert.equal(w.runOwnership?.['run-1']?.idempotencyKey, 'a3-start-1');
  assert.ok(f.calls.stops.some((s) => s.runId === 'run-1'), 'pending stop must be delivered to late failed runId');
});

// ============================================================================
// Wave 5C (A4): Aligned Main handoff recovers from workerStop unknown when live settled
// ============================================================================

test('Wave 5C A4: aligned handoff allows resume after unknown workerStop when live workers are settled, but blocks when unsettled or send is unknown', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-wave5c-a4-')));
  let serviceToDispose = null;
  t.after(async () => {
    await serviceToDispose?.dispose?.();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  const PROJECT = 'project-a4-aligned';
  const BINDING = {
    agentId: 'main-agent',
    sessionId: 'sess-main-2',
    sessionPath: path.join(dir, 'main-2.jsonl'),
    cwd: path.join(dir, 'main'),
    kind: `math-project:${PROJECT}`,
    identityConfirmed: true,
    exploration: 'unavailable',
  };
  const creator = { sessionPath: path.join(dir, 'creator.jsonl'), callToken: 'tok-creator' };

  let readinessResult = { ready: true };
  let readinessCalls = 0;
  let sendShouldFail = false;

  const sdk = {
    dataDir: dir,
    sessions: {
      send: async () => {
        if (sendShouldFail) throw Object.assign(new Error('send failed'), { code: 'SESSION_SEND_ERROR' });
        return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath };
      },
      get: async () => ({ session: { ...BINDING, lifecycle: 'active' } }),
    },
    bus: {
      subscribe: async () => () => {},
    },
    tasks: {
      registerHandler: async () => () => {},
      schedule: async (spec) => ({ ...spec, scheduleId: 'sched-a4-1', pluginId: 'hana-math', enabled: true, intervalMs: null }),
      unschedule: async () => ({ ok: true }),
      getSchedule: async () => null,
    },
  };

  let stopWorkersThrows = true;
  const service = await createMainControlService(sdk, {
    authorize: () => 'creator',
    getMainBinding: () => BINDING,
    verifyCompletion: () => ({ verified: true }),
    stopWorkers: async () => {
      if (stopWorkersThrows) throw Object.assign(new Error('transient stop failure'), { code: 'OPAQUE_STOP_ERROR' });
      return { requested: true, cleanupPending: false };
    },
    inspectMainHandoff: () => ({
      state: 'aligned',
      sessionId: BINDING.sessionId,
      previousSessionId: 'sess-main-1',
    }),
    recoveryReadiness: async () => {
      readinessCalls += 1;
      return readinessResult;
    },
    deferHistoricalWork: false,
  });
  serviceToDispose = service;

  await service.start({ projectId: PROJECT, authorized: true }, creator);
  // Wait for initial send to settle cleanly
  for (let i = 0; i < 40; i++) {
    const st = await service.status({ projectId: PROJECT }, creator);
    if (!st.sendInFlight && st.send?.state === 'accepted') break;
    await new Promise((r) => setTimeout(r, 10));
  }

  // Trigger a stop where stopWorkers throws -> workerStop.state becomes 'unknown'
  await service.stop({ projectId: PROJECT }, creator);
  const stoppedStatus = await service.status({ projectId: PROJECT }, creator);
  assert.equal(stoppedStatus.workerStop.state, 'unknown');

  // 1. If live workers are NOT settled (recoveryReadiness -> ready: false), resume MUST STILL reject!
  readinessResult = { ready: false };
  await assert.rejects(
    service.resume({ projectId: PROJECT }, creator),
    { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' },
  );
  assert.equal(readinessCalls, 1);

  // 2. Once live workers ARE settled (recoveryReadiness -> ready: true), aligned handoff resumes cleanly!
  readinessResult = { ready: true };
  const resumed = await service.resume({ projectId: PROJECT }, creator);
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.workerStop.state, 'not-requested');
  assert.equal(readinessCalls, 2);
});

// ============================================================================
// Wave 5C (A5 cleanup): refinement worker authorize defense-in-depth & paper-editor ledger ban
// ============================================================================

test('Wave 5C A5 cleanup: bindings.authorize rejects stripped tools for refinement worker and applyLedgerUpdates rejects paper-editor', async () => {
  const sdk = {
    sessions: {
      get: async () => ({
        session: {
          sessionId: 'sess-ref-w1',
          path: '/tmp/ref-w1.jsonl',
          agentId: 'agent-worker',
          cwd: '/tmp/work',
          ownerPluginId: 'hana-math',
          visibility: 'plugin_private',
          namespace: 'app',
          lifecycle: 'active',
        },
      }),
    },
    agents: {
      list: async () => ({
        ok: true,
        agents: [{
          id: 'agent-worker',
          state: 'active',
          deletedAt: null,
          ownerPluginId: 'hana-math',
          visibility: 'plugin_private',
          plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'worker' },
        }],
      }),
    },
  };
  const bindings = createResearchBindings(sdk, { isRunActive: () => true });
  bindings.register({
    runId: 'run-ref-1',
    projectId: 'project-ref-1',
    role: 'worker',
    workerId: 'worker-1',
    refinement: true,
    agentId: 'agent-worker',
    author: 'worker-1',
    sessionId: 'sess-ref-w1',
    sessionPath: '/tmp/ref-w1.jsonl',
    cwd: '/tmp/work',
  });
  const ctx = { sessionPath: '/tmp/ref-w1.jsonl', callToken: 'tok-ref' };
  await assert.rejects(
    bindings.authorize('gm_add', ctx),
    (err) => err?.code === 'ROLE_DENIED',
  );
  await assert.rejects(
    bindings.authorize('math_subgoal_read', ctx),
    (err) => err?.code === 'ROLE_DENIED',
  );
  const okBinding = await bindings.authorize('fact_submit', ctx);
  assert.equal(okBinding.role, 'worker');
  assert.equal(okBinding.refinement, true);

  // applyLedgerUpdates dead paper-editor branch removed
  assert.throws(
    () => applyLedgerUpdates({ entries: [] }, [{ key: 'k1', status: 'user_accepted' }], { roleId: 'paper-editor' }),
    (err) => err?.code === 'PAPER_LEDGER_FORBIDDEN',
  );
});

// ============================================================================
// Wave 5C (A6): Paper Studio unified polish-plan.json read + resume pipeline
// ============================================================================

test('Wave 5C A6: start_polish reopen, status, deliver, and resume all read authoritative polish-plan.json and preserve polish pipeline', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-wave5c-a6-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const paperStore = createPaperStore({ dataDir: dir });
  const created = await paperStore.createPaper({
    title: 'A6 Polish Plan Paper',
    sources: [{ projectId: 'project-a6', headlineFactIds: ['0123456789abcdef'] }],
  });
  const paperId = created.paperId;

  // v1 is created automatically by createPaper; write main.tex and promote v1 to frozen READY
  await paperStore.writeText(paperId, 'versions/v1/manuscript/main.tex', '\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n');
  const v1Digest = await paperStore.computeManuscriptDigest(paperId, 'v1');
  await paperStore.promoteVersion(paperId, 'v1', { manuscriptDigest: v1Digest.digest });

  const editorSessionPath = path.join(dir, 'editor.jsonl');
  const bindings = createPaperBindings({
    sessions: {
      get: async () => ({
        session: {
          sessionId: 'sess-editor',
          path: editorSessionPath,
          agentId: 'agent-editor',
          cwd: paperStore.absolutePath(paperId),
          lifecycle: 'active',
        },
      }),
    },
  });
  bindings.register({
    paperId,
    roleId: 'paper-editor',
    agentId: 'agent-editor',
    sessionId: 'sess-editor',
    sessionPath: editorSessionPath,
    cwd: paperStore.absolutePath(paperId),
    activeVersion: 'v1',
    pipeline: 'draft',
  });
  await paperStore.writePaperMeta(paperId, {
    ...(await paperStore.readPaperMeta(paperId)),
    editorSession: { sessionId: 'sess-editor', sessionPath: editorSessionPath, title: 'Editor' },
  });

  const dispatch = createPaperDispatch({
    sdk: { dataDir: dir, sessions: {}, tasks: {} },
    paperStore,
    bindings,
    profiles: {},
    sessions: { start: async () => ({}), dispose: async () => {} },
  });
  const editorCtx = { sessionPath: editorSessionPath, callToken: 'tok-ed' };
  const editorBinding = await bindings.authorize('paper_dispatch', editorCtx);

  // 1. Open a prose_only polish branch (writes versions/v2/polish-plan.json)
  const opened = await dispatch.dispatch(
    editorBinding,
    { action: 'start_polish', theme: 'prose', revisionScope: 'prose_only', instructions: 'Tighten wording' },
    editorCtx,
  );
  assert.equal(opened.version, 'v2');
  assert.equal(opened.theme, 'prose');
  assert.equal(opened.revisionScope, 'prose_only');

  // 2. Reopen the same polish branch with a different theme -> MUST return saved prose / prose_only from polish-plan.json!
  const reopened = await dispatch.dispatch(
    editorBinding,
    { action: 'start_polish', theme: 'structure', instructions: 'Different theme probe' },
    editorCtx,
  );
  assert.equal(reopened.alreadyOpen, true);
  assert.equal(reopened.theme, 'prose', 'reopen must read saved theme from polish-plan.json');
  assert.equal(reopened.revisionScope, 'prose_only', 'reopen must read saved revisionScope from polish-plan.json');

  // 3. Rebuild a fresh PaperService instance (with its own empty bindings) to verify status, resume, and delivery
  const texCompiler = {
    async compileDirectory({ buildDir, manuscriptDigest }) {
      await fs.mkdir(buildDir, { recursive: true });
      const pdfBytes = Buffer.from('%PDF-1.4\n%wave5c\n%%EOF\n');
      await fs.writeFile(path.join(buildDir, 'main.pdf'), pdfBytes);
      const summary = {
        ok: true,
        pdfPages: 1,
        pdfBytes: pdfBytes.length,
        manuscriptDigest,
        errors: [],
        warnings: { undefinedRefs: 0, undefinedCites: 0, overfullBoxes: 0 },
      };
      await fs.writeFile(path.join(buildDir, 'summary.json'), JSON.stringify(summary, null, 2));
      return { ok: true, summary, logExcerpt: 'ok' };
    },
    async packageArxivSource({ outputZipPath }) {
      const buf = Buffer.from('PK\x05\x06' + '\0'.repeat(18));
      await fs.writeFile(outputZipPath, buf);
      return { zipPath: outputZipPath, bytes: buf.length, entries: ['main.tex'], includesBbl: false };
    },
  };

  const paperService = createPaperService(
    { dataDir: dir, sessions: {}, tasks: {} },
    {
      paperStore,
      sourceReader: {
        computeClosure: async () => ({ totalFacts: 1, facts: [] }),
        buildSkeleton: () => ({ totalFacts: 1, requiresExplicitPivotSelection: false }),
        verifyHeadlineFacts: async () => ({ valid: true, invalid: [] }),
      },
      readQuery: {},
      texCompiler,
      sendEditorMessage: async () => ({ accepted: true }),
    },
  );
  t.after(() => paperService.dispose());

  const st = await paperService.status({ paperId });
  const v2Summary = st.versions.find((v) => v.version === 'v2');
  assert.equal(v2Summary.pipeline, 'polish');
  assert.equal(v2Summary.revisionScope, 'prose_only', 'status must read revisionScope from polish-plan.json');

  // 4. Before resume, fresh PaperService's own bindings do not yet bind pipeline: 'polish'
  const beforeResume = await paperService.bindings.resolve(editorCtx);
  assert.notEqual(beforeResume.pipeline, 'polish', 'fresh service must require resume() to bind polish pipeline');

  // PaperService.resume on an open polish branch must bind pipeline: 'polish' on its OWN bindings
  await paperService.resume({ paperId });
  const resolved = await paperService.bindings.resolve(editorCtx);
  assert.equal(resolved.activeVersion, 'v2');
  assert.equal(resolved.pipeline, 'polish', 'resume must preserve active version pipeline on service bindings');

  // 5. Actually invoke deliver: omitting revisionScope defaults to math (stays DRAFT-v2, currentVersion remains v1);
  // explicit prose_only promotes v2 to frozen READY.
  await paperService.toolHandlers.paper_compile({ version: 'v2' }, editorCtx);

  const omittedScope = await paperService.deliver({ paperId, version: 'v2' });
  assert.equal(omittedScope.ready, false);
  assert.equal(omittedScope.stamp, 'DRAFT-v2');
  assert.equal(omittedScope.revisionScope, 'math');
  assert.equal(omittedScope.currentVersion, 'v1');
  assert.equal((await paperStore.readPaperMeta(paperId)).currentVersion, 'v1');
  assert.equal((await paperStore.readVersionStatus(paperId, 'v2')).frozen, false);

  const explicitProse = await paperService.deliver({ paperId, version: 'v2', revisionScope: 'prose_only' });
  assert.equal(explicitProse.ready, true);
  assert.equal(explicitProse.stamp, 'READY');
  assert.equal(explicitProse.revisionScope, 'prose_only');
  assert.equal(explicitProse.currentVersion, 'v2');
  assert.equal((await paperStore.readPaperMeta(paperId)).currentVersion, 'v2');
  assert.equal((await paperStore.readVersionStatus(paperId, 'v2')).frozen, true);
});
