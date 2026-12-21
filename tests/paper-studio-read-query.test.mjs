import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createProjectReadQuery,
  CANONICAL_GRAPH_AUTHORITY,
  NON_CANONICAL_MEMORY_AUTHORITY,
  formatResearchNarrative,
  validateCompletionNarrative,
  RESEARCH_NARRATIVE_FILENAME,
} from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createMainControlService } from '../packages/hana-math/main-control-service.mjs';

const F1 = '1111111111111111';
const F2 = '2222222222222222';
const GM1 = 'bbbbbbbbbbbbbbbb';

function makeFact(id, statement, predecessors = []) {
  return {
    fact_id: id,
    predecessors,
    markdown: `---\nfact_id: ${id}\npredecessors: [${predecessors.join(', ')}]\n---\n\n## Statement\n${statement}\n\n## Proof\nProof of ${id}.\n`,
  };
}

async function setupSyntheticDataDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-1a-'));
  await fs.mkdir(path.join(dir, 'context/projects/project-alpha/main'), { recursive: true });
  await fs.mkdir(path.join(dir, 'context/projects/project-alpha/shared/fact_graph'), { recursive: true });
  await fs.mkdir(path.join(dir, 'research/projects/project-alpha'), { recursive: true });
  await fs.mkdir(path.join(dir, 'research/main-controls'), { recursive: true });

  await fs.writeFile(path.join(dir, 'context/projects/project-alpha/main/PROBLEM.md'), '# Problem Alpha\nProve X.\n');
  await fs.writeFile(path.join(dir, 'context/projects/project-alpha/main/OPERATOR.md'), '# Operator\nPrefer clean geometry.\n');
  await fs.writeFile(path.join(dir, 'context/projects/project-alpha/shared/fact_graph/glossary.json'),
    JSON.stringify({ '\\Sigma': 'Minimal surface', '\\lambda_1': 'First Steklov eigenvalue' }));
  await fs.writeFile(path.join(dir, 'research/projects/project-alpha', RESEARCH_NARRATIVE_FILENAME),
    formatResearchNarrative({ projectId: 'project-alpha', goalId: 'goal-1', factIds: [F2], narrative: 'We reduced the bound to a sharp spectral gap.' }));
  await fs.writeFile(path.join(dir, 'research/main-controls/project-alpha.json'),
    JSON.stringify({ state: 'completed', completion: { at: 1700000000000, factIds: [F2] } }));
  return dir;
}

test('project-read-query supports single-project default, multi-project isolation, and truth authority tags', async () => {
  const dataDir = await setupSyntheticDataDir();
  const coreCalls = [];
  const factsByProject = {
    'project-alpha': { [F1]: makeFact(F1, 'Base lemma'), [F2]: makeFact(F2, 'Main theorem', [F1]) },
  };
  const readCore = async (projectId, op, args) => {
    coreCalls.push({ projectId, op, args });
    if (op === 'fact_graph_map') return { nodes: [{ id: F1 }, { id: F2 }], subgoals: [] };
    if (op === 'fact_get') {
      const f = factsByProject[projectId]?.[args.fact_id];
      if (!f) throw Object.assign(new Error('not_found'), { code: 'FACT_NOT_FOUND' });
      return f;
    }
    if (op === 'gm_recent') {
      return { entries: [{ id: GM1, kind: 'obstacle', claim_preview: 'Obstacle note' }] };
    }
    if (op === 'gm_get') {
      return { id: GM1, kind: 'obstacle', claim: 'Obstacle note', evidence: 'Failed naive approach' };
    }
    if (op === 'gm_search') {
      return { query: args.query, results: [{ id: GM1, kind: 'obstacle' }] };
    }
    if (op === 'subgoal_list') {
      return { subgoals: [{ id: 'sg-helper', status: 'solved', title: 'Helper lemma' }] };
    }
    throw new Error(`unexpected op ${op}`);
  };

  try {
    const query = createProjectReadQuery({ dataDir, readCore, allowedProjectIds: ['project-alpha'] });

    // Single-project scope lets caller omit projectId
    const map = await query.factGraphMap();
    assert.equal(map.authority, CANONICAL_GRAPH_AUTHORITY);
    assert.equal(map.projectId, 'project-alpha');
    assert.equal(map.nodes.length, 2);

    const scoped = query.scope({ projectIds: ['project-alpha'] });
    const result = await scoped.factGet({ factId: F2 });
    assert.equal(result.authority, CANONICAL_GRAPH_AUTHORITY);
    assert.deepEqual(result.fact.predecessors, [F1]);
    const batch = await scoped.factBatchGet({ factIds: [F2, F1, GM1] });
    assert.deepEqual(batch.facts.map(f => f.fact_id), [F2, F1]);
    assert.deepEqual(batch.missing, [{ factId: GM1, code: 'FACT_NOT_FOUND' }]);
    await assert.rejects(scoped.factGet({ projectId: 'project-beta', factId: F2 }), { code: 'PAPER_QUERY_PROJECT_FORBIDDEN' });
    assert.throws(() => scoped.scope({ projectIds: ['project-beta'] }), { code: 'PAPER_QUERY_PROJECT_FORBIDDEN' });
    assert.ok(coreCalls.every(call => call.projectId === 'project-alpha'));

    // Global memory explicitly marked non-canonical-memory
    const recent = await query.gmRecent({ kinds: ['obstacle'] });
    assert.equal(recent.authority, NON_CANONICAL_MEMORY_AUTHORITY);
    const fullGm = await query.gmGet({ id: GM1 });
    assert.equal(fullGm.authority, NON_CANONICAL_MEMORY_AUTHORITY);
    assert.equal(fullGm.entry.evidence, 'Failed naive approach');
    const searched = await query.gmSearch({ query: 'obstacle' });
    assert.equal(searched.authority, NON_CANONICAL_MEMORY_AUTHORITY);

    // Glossary, subgoals, project docs (including RESEARCH_NARRATIVE.md)
    const gl = await query.glossary();
    assert.equal(gl.count, 2);
    assert.equal(gl.glossary['\\Sigma'], 'Minimal surface');
    const sgs = await query.subgoals();
    assert.equal(sgs.subgoals[0].id, 'sg-helper');
    const docs = await query.projectDocs();
    assert.equal(docs.authority, NON_CANONICAL_MEMORY_AUTHORITY);
    assert.match(docs.problem, /Problem Alpha/);
    assert.match(docs.researchNarrative, /sharp spectral gap/);
    assert.deepEqual(docs.completionFactIds, [F2]);

    // Refuses querying unlisted project directly
    await assert.rejects(() => query.factGraphMap({ projectId: 'project-beta' }), { code: 'PAPER_QUERY_PROJECT_FORBIDDEN' });

    // Multi-project scope requires explicit projectId
    const multi = createProjectReadQuery({ dataDir, readCore, allowedProjectIds: ['project-alpha', 'project-beta'] });
    await assert.rejects(() => multi.factGraphMap(), { code: 'PAPER_QUERY_PROJECT_REQUIRED' });
    const alphaOnly = await multi.factGraphMap({ projectId: 'project-alpha' });
    assert.equal(alphaOnly.projectId, 'project-alpha');
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('source listing requires a ready Objective record and propagates storage failures', async () => {
  const ready = { schemaVersion: 2, collaboration: 'objective', researchers: [], state: 'ready' };
  const records = {
    'project-ready': ready,
    'project-staging': { ...ready, lifecycle: 'staging' },
    'project-unready': { ...ready, state: 'creating' },
    'project-retired': { state: 'ready' },
    'project-invalid': { ...ready, workspaceGeneration: 2 },
  };
  const listing = failing => createProjectReadQuery({ store: {
    list: async () => [...Object.keys(records), 'project-missing', 'project-null', 'project-truncated'],
    read: async () => Buffer.from('Problem'),
    readJson: async file => {
      if (file === failing) throw Object.assign(new Error('Storage failure'), { code: 'EIO' });
      const projectId = file.split('/')[2];
      if (projectId === 'project-null') return null;
      if (projectId === 'project-truncated') throw new SyntaxError('Truncated record');
      if (records[projectId]) return { projectId, ...records[projectId] };
      throw Object.assign(new Error('Missing'), { code: 'ENOENT' });
    },
  } }).listProjects();
  assert.deepEqual((await listing()).projects.map(p => p.projectId), ['project-ready']);
  for (const file of ['research/projects/project-ready/project.json', 'research/main-controls/project-ready.json']) {
    await assert.rejects(listing(file), { code: 'EIO' });
  }
});

test('RESEARCH_NARRATIVE.md formatting and validation handle explicit and fallback narratives', () => {
  assert.equal(validateCompletionNarrative(undefined), undefined);
  assert.equal(validateCompletionNarrative('  Key proof insight  '), '  Key proof insight  ');
  assert.throws(() => validateCompletionNarrative('   '), { code: 'MAIN_CONTROL_INVALID_INPUT' });
  assert.throws(() => validateCompletionNarrative('bad\0text'), { code: 'MAIN_CONTROL_INVALID_INPUT' });

  const explicit = formatResearchNarrative({
    projectId: 'project-x',
    goalId: 'goal-1',
    factIds: [F1],
    narrative: 'Custom handoff narrative.',
  });
  assert.match(explicit, /## Main’s account/);
  assert.match(explicit, /Custom handoff narrative/);

  const problem = 'Y'.repeat(2401) + '\n## Additional condition\n{{factId}}';
  const fallback = formatResearchNarrative({
    projectId: 'project-x',
    factIds: [F1, F2],
    problemSummary: problem,
    factStatements: { [F1]: 'Theorem Y holds.' },
  });
  assert.match(fallback, /Summary from the completion record/);
  assert.ok(fallback.includes(problem));
  assert.ok(fallback.includes(`${F2}\nThe registered statement was unavailable`));
  assert.match(fallback, /Theorem Y holds/);
});

test('main-control-service complete invokes onComplete with validated narrative handoff', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-mc-narrative-'));
  let captured = null;
  const schedules = new Map();
  let nextSched = 0;
  const row = {
    sessionId: 's-main',
    sessionPath: '/main',
    path: '/main',
    agentId: 'a-main',
    cwd: dataDir,
    kind: 'math-project:project-demo:main',
    ownerPluginId: 'hana-math',
    visibility: 'public',
    namespace: 'home',
    lifecycle: 'active',
  };
  const sdk = {
    dataDir,
    tasks: {
      registerHandler: async () => Object.assign(() => {}, { ready: Promise.resolve() }),
      schedule: async input => {
        const record = { ...structuredClone(input), scheduleId: `alarm-${++nextSched}`, pluginId: 'hana-math', enabled: true, intervalMs: null };
        schedules.set(record.scheduleId, record);
        return structuredClone(record);
      },
      getSchedule: async id => (schedules.has(id) ? structuredClone(schedules.get(id)) : null),
      unschedule: async id => { schedules.delete(id); return { ok: true }; },
    },
    sessions: {
      get: async () => ({ session: { ...row } }),
      list: async () => ({ sessions: [{ ...row }] }),
      send: async () => ({ accepted: true, sessionId: 's-main', sessionPath: '/main' }),
    },
    bus: {
      subscribe: async () => Object.assign(() => {}, { ready: Promise.resolve() }),
    },
    logger: { info() {}, warn() {}, error() {} },
  };
  try {
    const creatorMc = await createMainControlService(sdk, {
      authorize: async (_ctx, { action }) => (action === 'start' ? 'creator' : 'main'),
      getMainBinding: async () => ({
        sessionId: 's-main',
        sessionPath: '/main',
        agentId: 'a-main',
        cwd: dataDir,
        kind: 'math-project:project-demo:main',
        identityConfirmed: true,
        privatePool: true,
      }),
      verifyCompletion: async (_ctx, { projectId, factIds }) => ({
        verified: true,
        projectId,
        factIds,
        pin: { projectId, factIds }, factStatements: { [F2]: 'Main theorem statement' },
      }),
      pinCompletion: async pin => {
        assert.deepEqual(pin, { projectId: 'project-demo', factIds: [F2] });
        return { artifactId: 'pa-123456789abc', coversOriginalGoal: false };
      },
      stopWorkers: async () => ({ requested: true, cleanupPending: false }),
      onComplete: async payload => {
        captured = payload;
      },
    });
    const ctx = { callToken: 'tok-1', sessionPath: '/main' };
    const started = await creatorMc.invoke('start', { projectId: 'project-demo', authorized: true }, ctx);
    assert.equal(started.state, 'active');

    const completed = await creatorMc.invoke('complete', {
      projectId: 'project-demo',
      goalId: started.goalId,
      generation: started.generation,
      factIds: [F2],
      narrative: 'Closed the theorem using spectral monotonicity.',
    }, ctx);
    assert.equal(completed.state, 'completed');
    assert.ok(captured);
    assert.equal(captured.projectId, 'project-demo');
    assert.deepEqual(captured.factIds, [F2]);
    assert.equal(captured.narrative, 'Closed the theorem using spectral monotonicity.');
    assert.equal(captured.factStatements[F2], 'Main theorem statement');
    await creatorMc.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
