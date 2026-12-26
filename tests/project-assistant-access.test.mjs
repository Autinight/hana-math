import { authorizeTeam } from './helpers/objective-project-fixture.mjs';
// Synthetic fixture tests verifying that ANY external (non-App-owned) Hana assistant
// session can list, inspect, and manage Hana Math projects while App-owned internal
// sessions (worker, verifier, foreign main, paper roles) and UI/app principals remain denied.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';

const ASSISTANT_B = Object.freeze({
  callToken: 'assistant-b-token',
  sessionId: 'assistant-b-session',
  sessionPath: '/fixture/assistant-b.jsonl',
});

const ASSISTANT_C = Object.freeze({
  callToken: 'assistant-c-token',
  sessionId: 'assistant-c-session',
  sessionPath: '/fixture/assistant-c.jsonl',
});

test('any external Hana assistant can list, inspect, configure, finalize, follow, and manage Goals for projects created in another chat', async t => {
  const f = await fixture(t);
  const p = await f.create({ problem: 'Cross-assistant management fixture', startGoal: false });
  await authorizeTeam(f.service, p.projectId);
  const other = await f.create({ problem: 'Second project fixture', startGoal: false });

  // Assistant B (not the original creator session) can list all projects
  const listed = await f.service.list(ASSISTANT_B);
  assert.equal(listed.projects.length, 2);
  assert.ok(listed.projects.some(row => row.projectId === p.projectId));

  // Assistant B can inspect status, set research mode, read facts, finalize, follow/unfollow, and control Goal
  const st = await f.service.status(p.projectId, ASSISTANT_B);
  assert.equal(st.projectId, p.projectId);
  assert.equal(st.state, 'ready');

  const updated = await f.service.setResearchMode({ projectId: p.projectId, researchMode: 'focused' }, ASSISTANT_B);
  assert.equal(updated.researchMode, 'focused');

  const page = await f.service.result({ projectId: p.projectId }, ASSISTANT_B);
  assert.equal(page.projectId, p.projectId);

  const fin = await f.service.finalize({ projectId: p.projectId, factIds: ['a'.repeat(16)] }, ASSISTANT_B);
  assert.equal(fin.projectId, p.projectId);
  assert.deepEqual(fin.factIds, ['a'.repeat(16)]);

  const followed = await f.service.dashboardFollow({ projectId: p.projectId }, ASSISTANT_B);
  assert.deepEqual(followed, { projectId: p.projectId, enabled: true });
  const unfollowed = await f.service.dashboardUnfollow({ projectId: p.projectId }, ASSISTANT_B);
  assert.deepEqual(unfollowed, { projectId: p.projectId, enabled: false });

  // External sessions share Goal control. The bound Main cannot use either control path.
  const startedGoal = await f.service.goal('start', { projectId: p.projectId, authorized: true }, ASSISTANT_B);
  assert.equal(startedGoal.state, 'active');
  const mainDenied = async action => {
    await assert.rejects(f.service.invokeObjective('goal', { action }, p.context), { code: 'PROJECT_TOOL_DENIED' });
    await assert.rejects(f.service.goal(action, { projectId: p.projectId }, p.context), { code: 'MAIN_CONTROL_FORBIDDEN' });
  };
  await mainDenied('stop');
  const pausedGoal = await f.service.goal('pause', { projectId: p.projectId }, ASSISTANT_B);
  assert.equal(pausedGoal.state, 'paused');
  const resumedGoal = await f.service.goal('resume', { projectId: p.projectId }, ASSISTANT_C);
  assert.equal(resumedGoal.state, 'active');
  const stoppedGoal = await f.service.goal('stop', { projectId: p.projectId }, ASSISTANT_C);
  assert.equal(stoppedGoal.state, 'stopped');
  await mainDenied('resume');
  await assert.rejects(f.service.goal('resume', { projectId: p.projectId, newMain: true }, p.context), { code: 'PROJECT_OWNER_DENIED' });
  const current = await f.service.invokeObjective('goal', { action: 'status' }, p.context);
  assert.equal(current.state, 'stopped');
  assert.equal(current.generation, stoppedGoal.generation);

  // External assistant can also run read-only doctor diagnostics
  const doc = await f.service.doctor({ projectId: p.projectId }, ASSISTANT_B);
  assert.equal(doc.projectId, p.projectId);

  // Bound-main-only tools remain denied for external assistants
  for (const [tool, args] of [['team', { action: 'status' }], ['objective', { action: 'create', title: 'No', statement: 'No' }], ['goal', { action: 'status' }]]) {
    await assert.rejects(f.service.invokeObjective(tool, args, ASSISTANT_B), { code: 'PROJECT_MAIN_DENIED' });
  }
  assert.deepEqual(f.calls.starts, []);

  // App-owned internal sessions (foreign project's main, worker, paper-editor) and document/app principals remain denied
  const workerCtx = { callToken: 'worker-tok', sessionPath: '/fixture/app-worker.jsonl' };
  const paperCtx = { callToken: 'paper-tok', sessionPath: '/fixture/app-paper-editor.jsonl' };
  f.host.set(workerCtx.sessionPath, { sessionId: 'app-worker-1', path: workerCtx.sessionPath, agentId: 'worker-agent', namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active' });
  f.host.set(paperCtx.sessionPath, { sessionId: 'app-paper-1', path: paperCtx.sessionPath, agentId: 'paper-editor-agent', namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math', lifecycle: 'active' });

  for (const denied of [other.context, workerCtx, paperCtx, { ...ASSISTANT_B, document: { id: 'doc-1' } }, { ...ASSISTANT_B, principal: { kind: 'app', appId: 'hana-math' } }]) {
    await assert.rejects(f.service.status(p.projectId, denied), { code: 'PROJECT_OWNER_DENIED' });
    await assert.rejects(f.service.setResearchMode({ projectId: p.projectId, researchMode: 'focused' }, denied), { code: 'PROJECT_OWNER_DENIED' });
    await assert.rejects(f.service.finalize({ projectId: p.projectId, factIds: ['a'.repeat(16)] }, denied), { code: 'PROJECT_OWNER_DENIED' });
    await assert.rejects(f.service.goal('status', { projectId: p.projectId }, denied), { code: 'PROJECT_OWNER_DENIED' });
  }
});

test('dashboard_snapshot and summary stage attachments to the calling Hana assistant session rather than the lost original creator', async t => {
  const f = await fixture(t, {
    multiWorker: true,
    summaryWriter: {
      async start() { return { sessionId: 'summary-writer-1', sessionPath: '/fixture/summary-writer-1.jsonl', agentId: 'summary-writer' }; },
      async stop() {},
    },
    coreCall(binding, operation) {
      if (operation === 'dashboard_factgraph') {
        return {
          projectId: binding.projectId,
          asOf: '1'.padStart(64, '0'),
          graph: {
            nodes: [{ id: 'a'.repeat(16), author: 'fixture', problem_id: binding.projectId, statement: 'S', proof: 'P', intuition: '', predecessors: [], depth: 0 }],
            edges: [],
            max_depth: 0,
          },
        };
      }
      return { opaque: operation, accepted: true };
    },
  });
  const p = await f.create({ problem: 'Cross-assistant export fixture', startGoal: false });

  // Configure fake Host tasks.create and resources.stage to stamp the calling session (Assistant B)
  const staged = [];
  f.sdk.resources = {
    async stage(input) {
      staged.push(input);
      return {
        ok: true,
        resource: { kind: 'session-file', sessionId: ASSISTANT_B.sessionId, fileId: `file-${staged.length}` },
      };
    },
  };
  const origTasksCreate = f.sdk.tasks.create;
  f.sdk.tasks.create = async input => {
    if (input.scope === 'session' && input.callToken === ASSISTANT_B.callToken) {
      f.calls.tasks.push(input);
      const taskId = `task-${f.calls.tasks.length}`;
      const row = {
        ...input,
        taskId,
        pluginId: 'hana-math',
        status: 'pending',
        parentSessionId: ASSISTANT_B.sessionId,
        parentSessionPath: ASSISTANT_B.sessionPath,
      };
      f.tasks.set(taskId, row);
      return structuredClone(row);
    }
    return origTasksCreate(input);
  };

  const tools = new Map();
  const noopResearch = { run() {}, status() {}, setupStatus() {}, setToolMode() {}, result() {}, stop() {}, invoke() {}, recordSubmissionInputRejection() {} };
  const reg = await registerMathResearch(
    { ...f.sdk, tools: { async register(def) { tools.set(def.name, def); return () => tools.delete(def.name); } } },
    noopResearch,
    f.service,
  );
  t.after(() => reg.dispose());

  // dashboard_snapshot from Assistant B succeeds and stages to Assistant B's sessionId
  const snapReply = await tools.get('math_project').execute({
    action: 'dashboard_snapshot',
    projectId: p.projectId,
    context: ASSISTANT_B,
  });
  assert.equal(snapReply.isError, false, JSON.stringify(snapReply.details));
  assert.equal(snapReply.details.resource.sessionId, ASSISTANT_B.sessionId);

  // summary started from Assistant B binds its task to Assistant B and can be queried by Assistant C
  const sumQueued = await f.service.summary({ projectId: p.projectId, language: 'Chinese' }, ASSISTANT_B);
  assert.equal(sumQueued.state, 'queued');
  const sumStatusFromC = await f.service.summaryStatus({ projectId: p.projectId, reportId: sumQueued.reportId }, ASSISTANT_C);
  assert.equal(sumStatusFromC.reportId, sumQueued.reportId);
  assert.equal(sumStatusFromC.projectId, p.projectId);
  // Sanity: original creator can still query too
  const sumStatusFromOrigin = await f.service.summaryStatus({ projectId: p.projectId, reportId: sumQueued.reportId }, origin);
  assert.equal(sumStatusFromOrigin.reportId, sumQueued.reportId);
});
