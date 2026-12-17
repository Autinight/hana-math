import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shortProjectTag,
  shortWorkerTag,
  extractSnippet,
  extractProjectTitle,
  formatMainSessionTitle,
  formatSubprojectMainTitle,
  formatWorkerSessionTitle,
  formatVerifierSessionTitle,
  formatExplorerSessionTitle,
  formatReportSessionTitle,
  formatPaperEditorTitle,
  formatPaperSubagentTitle,
} from '../packages/hana-math/session-naming.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { createProjectMainSession } from '../packages/hana-math/project-main-session.mjs';
import { createPaperEditorSession } from '../packages/hana-math/paper-studio/paper-editor-session.mjs';

test('session-naming pure helpers extract clean zero-cost anchors and snippets', () => {
  assert.equal(shortProjectTag('project-8f3ca12b-0000-4000-8000-000000000000'), '#8f3c');
  assert.equal(shortProjectTag('project-rh'), '#rh');
  assert.equal(shortProjectTag(''), '');

  assert.equal(shortWorkerTag('worker-1'), 'W1');
  assert.equal(shortWorkerTag('worker-7'), 'W7');
  assert.equal(shortWorkerTag(''), '');

  const md = `---
author: test
---
\`\`\`tex
% ignored fence
\`\`\`
---
# Problem: **黎曼猜想**零点密度估计与临界带界限
Second line should not be used.`;
  assert.equal(extractSnippet(md, 14), '黎曼猜想零点密度估计与临界…');
  assert.equal(extractProjectTitle(md, null, 20), '黎曼猜想零点密度估计与临界带界限');
  assert.equal(extractProjectTitle(md, '自定义标题'), '自定义标题');
  assert.equal(extractProjectTitle('   \n---\n   '), '数学研究');
});

test('session-naming formats all role titles consistently', () => {
  assert.equal(
    formatMainSessionTitle({ projectId: 'project-8f3ca12b-1111-4000-8000-000000000000', problem: '# 黎曼猜想零点密度估计\n正文' }),
    '[Main · #8f3c] 黎曼猜想零点密度估计',
  );
  assert.equal(
    formatSubprojectMainTitle({
      parentProjectId: 'project-8f3ca12b-1111-4000-8000-000000000000',
      projectId: 'project-9999aaaa-1111-4000-8000-000000000000',
      subgoalId: 'sg-03',
      subgoalTitle: 'L函数二阶矩上界',
    }),
    '[Sub · #8f3c/sg-03] L函数二阶矩上界',
  );
  assert.equal(
    formatWorkerSessionTitle({
      projectId: 'project-8f3ca12b-1111-4000-8000-000000000000',
      workerId: 'worker-1',
      subgoalId: 'sg-02',
      displayTitle: 'Catenoid curvature',
    }),
    '[W1 · #8f3c · sg-02] Catenoid curvature',
  );
  assert.equal(
    formatWorkerSessionTitle({
      projectId: 'project-8f3ca12b-1111-4000-8000-000000000000',
      workerId: 'worker-2',
      task: 'Task: Prove Lemma 2.1 for compact hyperbolic surfaces',
    }),
    '[W2 · #8f3c] Prove Lemma 2.1 for compact hyp…',
  );
  assert.equal(
    formatVerifierSessionTitle({
      projectId: 'project-8f3ca12b-1111-4000-8000-000000000000',
      workerId: 'worker-1',
      statement: 'Lemma: For every smooth f on M, the energy is nonnegative.',
      submissionId: 'sub-abcdef123456',
    }),
    '[Verify · #8f3c · W1] Lemma: For every smooth f on M, the…',
  );
  assert.equal(
    formatExplorerSessionTitle({
      projectId: 'project-8f3ca12b-1111-4000-8000-000000000000',
      label: '查文献：Selberg 筛法',
      task: 'Search literature on Selberg sieve',
      exploreId: 'exp-1234',
    }),
    '[Explore · #8f3c] 查文献：Selberg 筛法',
  );
  assert.equal(
    formatReportSessionTitle({ projectId: 'project-8f3ca12b-1111-4000-8000-000000000000', reportKind: 'summary' }),
    '[Report · #8f3c] 证明总结',
  );
  assert.equal(
    formatPaperEditorTitle({
      paperId: 'paper-01',
      title: 'Sharp Zero-Density Bounds',
      sourceProjectId: 'project-8f3ca12b-1111-4000-8000-000000000000',
    }),
    '[Paper · #8f3c] Sharp Zero-Density Bounds',
  );
  assert.equal(
    formatPaperSubagentTitle({
      shortRole: 'referee',
      paperId: 'paper-01',
      section: 'Sec 3',
      round: 2,
      sourceProjectId: 'project-8f3ca12b-1111-4000-8000-000000000000',
    }),
    '[Paper:referee · #8f3c] Sec 3 · r2',
  );
});

test('createProjectMainSession applies title via sessions.update without passing title to sessions.create', async () => {
  const createdRequests = [];
  const updateRequests = [];
  const sessionId = 'sess-main-1';
  const sessionPath = '/fixture/home/sess-main-1.jsonl';
  const agentId = 'math-main-1';
  const cwd = '/fixture/project/main';
  const kind = 'math-project:project-8f3c:main';
  const model = { provider: 'openai', id: 'gpt-5' };
  const row = {
    sessionId, path: sessionPath, sessionPath, agentId, cwd, kind,
    namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math', lifecycle: 'active',
  };

  let activeTools = [];
  const sdk = {
    models: {
      async listAvailable() { return { ok: true, models: [{ provider: 'openai', id: 'gpt-5', thinkingLevels: ['low', 'high'] }] }; },
    },
    tools: {
      async list() {
        return [
          'math_material_read', 'math_project', 'math_project_main', 'math_proof_refinement', 'submit_refinement_review', 'math_goal_main', 'math_assign', 'math_subgoal', 'math_explore', 'math_reference_read',
          'fact_graph_map', 'graph_neighbors', 'gm_add', 'gm_search', 'gm_recent', 'gm_get',
          'fact_search', 'fact_get', 'fact_revoke', 'fact_prune', 'fact_unprune', 'fact_closure', 'fact_diff', 'fact_prune_preview', 'fact_frontier', 'fact_pruned_search', 'search_arxiv_theorems',
        ].map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
      },
    },
    sessions: {
      async create(req) {
        createdRequests.push(req);
        assert.equal(Object.hasOwn(req, 'title'), false, 'sessions.create must not receive title');
        return { ok: true, ...row, modelProvider: model.provider, modelId: model.id, thinkingLevel: null };
      },
      async update(req) {
        updateRequests.push(req);
        return { ok: true, sessionId: req.sessionId, session: { ...row, title: req.title } };
      },
      async get() { return { session: { ...row, modelProvider: model.provider, modelId: model.id } }; },
      async list() { return { sessions: [{ ...row, modelProvider: model.provider, modelId: model.id }] }; },
      async context() { return { sessionId, model: { provider: model.provider, id: model.id }, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
      async setActiveTools({ sessionId: sid, toolNames }) {
        activeTools = [...toolNames];
        return { ok: true, sessionId: sid, toolNames: [...activeTools], effective: 'current', pendingToolNames: null };
      },
      async getToolSelection({ sessionId: sid }) {
        return { ok: true, sessionId: sid, toolNames: [...activeTools], effective: 'current', pendingToolNames: null };
      },
    },
  };
  const profiles = {
    async getRoleModel() { return { role: 'main', agentId, model, thinkingLevel: 'high', source: 'saved-role', instanceState: 'active' }; },
    async getRoleToolStatus() {
      return { ok: true, role: 'main', agentId, resolvedMode: 'full', appEnabled: true, disabledTools: [] };
    },
    async syncRolePrompts() {},
  };

  const result = await createProjectMainSession(sdk, {
    profiles,
    cwd,
    kind,
    title: '[Main · #8f3c] 黎曼猜想零点密度估计',
    includeGoalTools: false,
    onState: async () => ({ ok: true }),
  });
  assert.equal(result.state, 'ready');
  assert.equal(createdRequests.length, 1);
  assert.deepEqual(updateRequests, [{
    sessionId,
    title: '[Main · #8f3c] 黎曼猜想零点密度估计',
    thinkingLevel: 'high',
  }]);
});

test('createResearchSessions applies title via sessions.update and tolerates update failures', async () => {
  for (const shouldFailUpdate of [false, true]) {
    const updates = [];
    let emit = null;
    const sessionId = 'sess-worker-1';
    const sessionPath = '/fixture/app/sess-worker-1.jsonl';
    const cwd = '/fixture/project/workers/worker-1';
    const agentId = 'math-worker-1';
    const model = { provider: 'openai', id: 'gpt-5' };
    const sdk = {
      models: { async listAvailable() { return { ok: true, models: [model] }; } },
      tools: { async list() { return [{ name: 'math_material_read', source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }]; } },
      sessions: {
        async create(req) {
          assert.equal(Object.hasOwn(req, 'title'), false, 'sessions.create must not receive title');
          return {
            ok: true, sessionId, sessionPath, path: sessionPath, agentId, cwd, kind: req.kind,
            namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math',
            modelProvider: model.provider, modelId: model.id,
          };
        },
        async update(req) {
          updates.push(req);
          if (shouldFailUpdate) throw new Error('UPDATE_UNAVAILABLE');
          return { ok: true, sessionId: req.sessionId, session: { sessionId: req.sessionId, title: req.title } };
        },
        async setActiveTools({ sessionId: sid, toolNames }) {
          return { ok: true, sessionId: sid, toolNames: [...toolNames], effective: 'current', pendingToolNames: null };
        },
        async send({ sessionId: sid }) {
          queueMicrotask(() => {
            emit?.({ type: 'message_end', sessionId: sid, message: { role: 'assistant', content: 'Done', stopReason: 'stop' } }, sessionPath);
            emit?.({ type: 'agent_end', sessionId: sid, willRetry: false }, sessionPath);
          });
          return { ok: true, accepted: true, sessionId: sid, sessionPath };
        },
      },
      bus: {
        async subscribe(handler) {
          emit = handler;
          return () => { emit = null; };
        },
      },
    };

    const sessions = createResearchSessions(sdk);
    const handle = sessions.start({
      role: 'worker',
      selection: { agentId, model },
      cwd,
      kind: 'math-research:run-1:0',
      title: '[W1 · #8f3c · sg-02] Catenoid curvature',
      toolNames: ['math_material_read'],
      prompt: 'Prove Lemma 1.',
      deadlineAt: Date.now() + 30_000,
      onBound: async () => ({ ok: true }),
    });
    const done = await handle.done;
    assert.equal(done.state, 'completed');
    assert.deepEqual(updates, [{ sessionId, title: '[W1 · #8f3c · sg-02] Catenoid curvature' }]);
    await sessions.dispose();
  }
});

test('createPaperEditorSession includes sourceProjectId anchor in session title', async () => {
  const updates = [];
  const sessionId = 'sess-paper-1';
  const sessionPath = '/fixture/home/sess-paper-1.jsonl';
  const sdk = {
    sessions: {
      async create(req) {
        assert.equal(Object.hasOwn(req, 'title'), false);
        return { ok: true, sessionId, sessionPath, path: sessionPath, namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math' };
      },
      async update(req) {
        updates.push(req);
        return { ok: true, sessionId: req.sessionId, session: { sessionId: req.sessionId, title: req.title } };
      },
      async setActiveTools({ sessionId: sid, toolNames }) {
        return { ok: true, sessionId: sid, toolNames: [...toolNames], effective: 'current', pendingToolNames: null };
      },
    },
  };
  const editor = await createPaperEditorSession(sdk, {
    paperId: 'paper-abc',
    title: 'Sharp Zero-Density Bounds',
    sourceProjectId: 'project-8f3ca12b-0000-4000-8000-000000000000',
    cwd: '/fixture/papers/paper-abc',
    selection: { agentId: 'paper-editor-1', model: { provider: 'openai', id: 'gpt-5' } },
  });
  assert.equal(editor.title, '[Paper · #8f3c] Sharp Zero-Density Bounds');
  assert.deepEqual(updates, [{ sessionId, title: '[Paper · #8f3c] Sharp Zero-Density Bounds' }]);
});

test('createResearchSessions updates title after send and serializes concurrent workers sharing an agentId', async () => {
  const order = [];
  const emitted = new Map();
  let seq = 0;
  let inFlightUpdates = 0;
  let maxConcurrentUpdates = 0;
  // Simulate Host unlocked read-modify-write on agents/<agentId>/sessions/session-titles.json
  let persistedTitles = {};
  const agentId = 'math-worker-shared';
  const model = { provider: 'openai', id: 'gpt-5' };

  const sdk = {
    models: { async listAvailable() { return { ok: true, models: [model] }; } },
    tools: { async list() { return [{ name: 'math_material_read', source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }]; } },
    sessions: {
      async create(req) {
        const id = `sess-w-${++seq}`;
        const p = `/fixture/app/${id}.jsonl`;
        order.push(`create:${id}`);
        return {
          ok: true, sessionId: id, sessionPath: p, path: p, agentId: req.agentId, cwd: req.cwd, kind: req.kind,
          namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math',
          modelProvider: model.provider, modelId: model.id,
        };
      },
      async setActiveTools({ sessionId: sid, toolNames }) {
        return { ok: true, sessionId: sid, toolNames: [...toolNames], effective: 'current', pendingToolNames: null };
      },
      async send({ sessionId: sid }) {
        const p = `/fixture/app/${sid}.jsonl`;
        order.push(`send:${sid}`);
        queueMicrotask(() => {
          const handler = emitted.get(p);
          handler?.({ type: 'message_end', sessionId: sid, message: { role: 'assistant', content: 'Done', stopReason: 'stop' } }, p);
          handler?.({ type: 'agent_end', sessionId: sid, willRetry: false }, p);
        });
        return { ok: true, accepted: true, sessionId: sid, sessionPath: p };
      },
      async update(req) {
        inFlightUpdates += 1;
        maxConcurrentUpdates = Math.max(maxConcurrentUpdates, inFlightUpdates);
        order.push(`update:${req.sessionId}`);
        const snapshot = { ...persistedTitles };
        await new Promise((resolve) => setTimeout(resolve, 15));
        snapshot[req.sessionId] = req.title;
        persistedTitles = snapshot;
        inFlightUpdates -= 1;
        return { ok: true, sessionId: req.sessionId, session: { sessionId: req.sessionId, title: req.title } };
      },
    },
    bus: {
      async subscribe(handler, filter) {
        emitted.set(filter.sessionPath, handler);
        return () => { emitted.delete(filter.sessionPath); };
      },
    },
  };

  const sessions = createResearchSessions(sdk);
  const titles = [
    '[W1 · #e2d0 · sg-01] Rigidity lemma',
    '[W2 · #e2d0 · sg-02] Curvature bound',
    '[W3 · #e2d0 · sg-03] Spectral gap',
  ];
  const handles = titles.map((title, idx) => sessions.start({
    role: 'worker',
    selection: { agentId, model },
    cwd: `/fixture/project/workers/worker-${idx + 1}`,
    kind: `math-research:run-${idx + 1}:0`,
    title,
    toolNames: ['math_material_read'],
    prompt: `Prove goal ${idx + 1}.`,
    deadlineAt: Date.now() + 30_000,
    onBound: async () => ({ ok: true }),
  }));

  const results = await Promise.all(handles.map((h) => h.done));
  assert.equal(results.every((r) => r.state === 'completed'), true);
  assert.equal(maxConcurrentUpdates, 1, 'concurrent workers sharing agentId must serialize sessions.update');
  for (let i = 0; i < titles.length; i += 1) {
    const sid = `sess-w-${i + 1}`;
    assert.ok(order.indexOf(`send:${sid}`) < order.indexOf(`update:${sid}`), `${sid} must update title after send`);
    assert.equal(persistedTitles[sid], titles[i], `${sid} title must not be clobbered`);
  }
  await sessions.dispose();
});
