// Phase 3 end-to-end tests: subgoal drilldown subprojects, read-only seed mounting,
// guardrails (depth=1, active quota=3, parent Goal active), parent worker auto-unbinding,
// mechanical merge (encapsulated + closure), provenance ledger & dashboard overlay,
// cascade pause/stop, abort (reclaim + abandon), and fact_revoke cascade reopen.
// Uses real Python 3.12 Core (`hana_math_engine.research.dispatch`) with synthetic fixtures.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { defer, fixture as projectFixture, origin as creatorOrigin } from './helpers/project-service-fixture.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);
const PYTHON_CANDIDATES = ['/Users/austin/.local/bin/python3.12', 'python3.12', 'python3'];

async function resolvePython312() {
  for (const bin of PYTHON_CANDIDATES) {
    try {
      const { stdout } = await exec(bin, ['-c', 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")']);
      if (stdout.trim() === '3.12') return bin;
    } catch { /* try next */ }
  }
  return null;
}

async function runRealPythonCore(pythonBin, dataDir, request) {
  const script = [
    'import json, sys',
    'from pathlib import Path',
    'from hana_math_engine import research',
    'req = json.loads(sys.stdin.read())',
    'res = research.dispatch(Path(sys.argv[1]), req)',
    'sys.stdout.write(json.dumps(res, ensure_ascii=False))',
  ].join('\n');
  const { stdout } = await exec(pythonBin, ['-c', script, dataDir], {
    env: { ...process.env, PYTHONPATH: path.join(repo, 'engine/src') },
    input: undefined,
    maxBuffer: 4 * 1024 * 1024,
  }).catch(err => { throw err; });
  return JSON.parse(stdout);
}

// Helper using spawn with stdin so large JSON requests pass cleanly without argv limits.
import { spawn } from 'node:child_process';
function dispatchPythonCore(pythonBin, dataDir, request) {
  return new Promise((resolve, reject) => {
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from hana_math_engine import research',
      'req = json.loads(sys.stdin.read())',
      'res = research.dispatch(Path(sys.argv[1]), req)',
      'sys.stdout.write(json.dumps(res, ensure_ascii=False))',
    ].join('\n');
    const child = spawn(pythonBin, ['-c', script, dataDir], {
      env: { ...process.env, PYTHONPATH: path.join(repo, 'engine/src') },
    });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`Python exited ${code}: ${err}`));
      try { resolve(JSON.parse(out)); } catch (e) { reject(e); }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

async function submitFactDirect(pythonBin, dataDir, projectId, label, { predecessors = [], glossary_introduces = null, author = 'worker-1' } = {}) {
  const args = {
    statement: `Proposition (${label}): for all integers $n \\ge 1$, $Q_{${label}}(n)$ holds.`,
    proof: `Base case ($n=1$) for ${label} holds directly. Inductive step for ${label} follows by hypothesis.`,
    predecessors,
    ...(glossary_introduces ? { glossary_introduces } : {}),
  };
  const ctx = { projectId, runId: 'run-synth-1', role: 'worker', author, workerId: author };
  const prep = await dispatchPythonCore(pythonBin, dataDir, {
    schemaVersion: 1, requestId: crypto.randomUUID(), operation: 'prepare_submission', context: ctx, arguments: args,
  });
  assert.equal(prep.ok, true, JSON.stringify(prep));
  const res = await dispatchPythonCore(pythonBin, dataDir, {
    schemaVersion: 1, requestId: crypto.randomUUID(), operation: 'fact_submit', context: ctx, arguments: args,
    verification: {
      candidateDigest: prep.result.candidateDigest,
      predecessorDigests: prep.result.predecessorDigests,
      verifierSessionId: 'verifier-synth-1',
      report: {
        verification_report: { summary: 'synthetic pass', critical_errors: [], gaps: [] },
        verdict: 'correct',
        repair_hints: '',
      },
    },
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.accepted, true, JSON.stringify(res));
  return res.result.fact_id;
}

function good(reply) {
  assert.equal(reply.isError, false, JSON.stringify(reply.details));
  return reply.details;
}

async function registerSubprojectTools(t, f) {
  const tools = new Map();
  const researchStub = Object.fromEntries(
    ['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection']
      .map(name => [name, async () => ({})]),
  );
  const reg = await registerMathResearch(
    { dataDir: f.dataDir, tools: { register: async def => { tools.set(def.name, def); return () => tools.delete(def.name); } } },
    researchStub,
    f.service,
  );
  t.after(() => reg.dispose());

  return tools;
}

test('Phase 3 tool schema registers all subproject actions under math_subgoal without adding new tool names', async t => {
  const f = await projectFixture(t, { multiWorker: true });
  const tools = await registerSubprojectTools(t, f);
  const schema = tools.get('math_subgoal').parameters;
  for (const action of ['delegate', 'subproject_status', 'subproject_message', 'subproject_extend', 'subproject_resume', 'subproject_merge', 'subproject_abort']) {
    assert.ok(schema.properties.action.enum.includes(action), `missing action ${action}`);
  }
  // Validation rejects out-of-range workers / maxRounds / invalid mode
  const badWorkers = await tools.get('math_subgoal').execute({
    action: 'delegate', subgoalId: 'sg-0001', workers: 9, context: creatorOrigin,
  });
  assert.equal(badWorkers.isError, true);
  assert.equal(badWorkers.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');

  const badMode = await tools.get('math_subgoal').execute({
    action: 'subproject_merge', subgoalId: 'sg-0001', factIds: ['0123456789abcdef'], mode: 'raw', context: creatorOrigin,
  });
  assert.equal(badMode.isError, true);
  assert.equal(badMode.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
});

test('Phase 3 end-to-end: delegate, seed mounting, depth=1 guardrail, budget extend, encapsulated merge, dashboard provenance & cascade revoke reopen', async t => {
  const pythonBin = await resolvePython312();
  if (!pythonBin) { t.skip('Python 3.12 not available'); return; }

  let dataDirRef = null;
  const f = await projectFixture(t, {
    multiWorker: true,
    coreCall: async (binding, operation, args) => {
      const res = await dispatchPythonCore(pythonBin, dataDirRef, {
        schemaVersion: 1,
        requestId: crypto.randomUUID(),
        operation,
        context: { projectId: binding.projectId, runId: binding.runId, role: 'main', author: 'main' },
        arguments: args,
      });
      if (!res.ok) {
        throw Object.assign(new Error(res.error?.message || res.error?.code || 'core error'), {
          code: 'RESEARCH_RUNTIME_REJECTED',
          operation,
          coreError: res.error,
        });
      }
      return res.result;
    },
  });
  dataDirRef = f.dataDir;

  const tools = new Map();
  const researchStub = Object.fromEntries(
    ['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection']
      .map(name => [name, async () => ({})]),
  );
  const reg = await registerMathResearch(
    { dataDir: f.dataDir, tools: { register: async def => { tools.set(def.name, def); return () => tools.delete(def.name); } } },
    researchStub,
    f.service,
  );
  t.after(() => reg.dispose());

  // 1. Create parent project (Goal auto-starts active on setup!)
  const { projectId: parentId, status: parentState, context: parentMainCtx } = await f.create({ problem: 'Prove main theorem M.', workers: 2 });
  assert.equal(parentState.state, 'ready');
  const goalStatus = await f.service.goal('status', { projectId: parentId }, creatorOrigin);
  assert.equal(goalStatus.state, 'active');

  // 2. Submit a verified parent seed fact with glossary, create flat subgoal, bind parent worker-1 & add obstacle note
  const seedFid = await submitFactDirect(pythonBin, f.dataDir, parentId, 'seed-parent', {
    glossary_introduces: { C_0: 'Base parent constant C_0 > 0' },
  });
  const createdSg = good(await tools.get('math_subgoal').execute({
    action: 'create',
    subgoalId: 'sg-sub-1',
    title: 'Isolate spectral decay lemma',
    description: 'Prove spectral decay from C_0 using auxiliary Fourier estimates.',
    dependsOnFactIds: [seedFid],
    context: parentMainCtx,
  }));
  assert.equal(createdSg.subgoal.status, 'active');

  await f.service.assign({ task: 'Try initial decay bound', workerId: 'worker-1', subgoalId: 'sg-sub-1' }, parentMainCtx);
  assert.equal((await f.service.status(parentId, parentMainCtx)).workers[0].assignment.subgoalId, 'sg-sub-1');

  good(await tools.get('gm_add').execute({
    kind: 'obstacle',
    claim: 'Direct L2 integration by parts loses one derivative at boundary',
    verifiable: false,
    links: { subgoal: 'sg-sub-1' },
    context: parentMainCtx,
  }));

  // 3. Parent Main delegates sg-sub-1 into an isolated subproject
  const deleg = good(await tools.get('math_subgoal').execute({
    action: 'delegate',
    subgoalId: 'sg-sub-1',
    workers: 2,
    maxRounds: 6,
    maxAutomaticContinues: 10,
    brief: 'Return 1 clean spectral decay interface fact.',
    context: parentMainCtx,
  }));
  assert.equal(deleg.delegated, true);
  assert.equal(deleg.subgoalId, 'sg-sub-1');
  assert.deepEqual(deleg.seedFactIds, [seedFid]);
  assert.deepEqual(deleg.unboundParentWorkers, ['worker-1']);
  assert.deepEqual(deleg.budget, { workers: 2, maxRounds: 6, maxAutomaticContinues: 10 });
  const childId = deleg.childProjectId;

  // Verify parent worker-1 was automatically unbound and parent subgoal is now delegated
  const parentAfterDeleg = await f.service.status(parentId, parentMainCtx);
  assert.equal(parentAfterDeleg.workers[0].assignment.subgoalId, undefined);
  assert.equal(parentAfterDeleg.subprojects.length, 1);
  assert.equal(parentAfterDeleg.subprojects[0].childProjectId, childId);

  // Verify child PROBLEM.md contains handoff brief, mounted seed, and parent obstacle note
  const childProblem = await fs.readFile(path.join(f.dataDir, 'context/projects', childId, 'main', 'PROBLEM.md'), 'utf8');
  assert.match(childProblem, /^# Isolate spectral decay lemma\n\nParent project .+ · subgoal sg-sub-1/);
  assert.match(childProblem, /Return 1 clean spectral decay interface fact/);
  assert.match(childProblem, /Direct L2 integration by parts loses one derivative/);
  assert.match(childProblem, new RegExp(seedFid));

  // Verify child Main kickoff started with [Sub] and child Goal has continuationBudget.limit === 10
  const childState = await f.service.status(childId, creatorOrigin);
  assert.equal(childState.parentProjectId, parentId);
  assert.equal(childState.parentSubgoalId, 'sg-sub-1');
  assert.equal(childState.depth, 1);
  const childMainCtx = { sessionPath: childState.main.sessionPath, callToken: 'child-main-tok' };
  const childKickoffSend = f.calls.sends.find(s => s.sessionId === childState.main.sessionId);
  assert.ok(childKickoffSend && childKickoffSend.text.startsWith('[Sub] '), 'child kickoff should carry [Sub] prefix');
  const childGoal = await f.service.goal('status', { projectId: childId }, creatorOrigin);
  assert.equal(childGoal.state, 'active');
  assert.deepEqual(childGoal.continuationBudget, { limit: 10, reserved: 0 });

  // 4. Hard guardrails inside child: cannot revoke mounted seed, cannot delegate grandchild (depth=1)
  const revokeSeed = await tools.get('fact_revoke').execute({
    fact_id: seedFid, reason: 'try revoke parent seed', context: childMainCtx,
  });
  assert.equal(revokeSeed.isError, true);
  assert.equal(revokeSeed.details.error.code, 'SUBPROJECT_SEED_READONLY');

  assert.ok(childState.main.toolSelection.requested.includes('math_child_subgoal'));
  assert.equal(childState.main.toolSelection.requested.includes('math_subgoal'), false);
  const local = tools.get('math_child_subgoal');
  assert.equal(local.parameters.properties.action.enum.includes('delegate'), false);
  good(await local.execute({
    action: 'create', subgoalId: 'sg-grandchild', title: 'Grandchild attempt', context: childMainCtx,
  }));
  const grandAttempt = await tools.get('math_subgoal').execute({
    action: 'delegate', subgoalId: 'sg-grandchild', context: childMainCtx,
  });
  assert.equal(grandAttempt.isError, true);
  assert.equal(grandAttempt.details.error.code, 'SUBPROJECT_DEPTH_EXCEEDED');

  // 5. Parent Main inspects subproject_status, sends guidance message, and extends budget
  const msgRes = good(await tools.get('math_subgoal').execute({
    action: 'subproject_message', subgoalId: 'sg-sub-1', message: 'Focus on the high-frequency tail.', context: parentMainCtx,
  }));
  assert.equal(msgRes.accepted, true);
  assert.equal(msgRes.delivered, undefined);
  assert.ok(f.calls.sends.some(s => s.sessionId === childState.main.sessionId && s.text.includes('Focus on the high-frequency tail')));

  const extRes = good(await tools.get('math_subgoal').execute({
    action: 'subproject_extend', subgoalId: 'sg-sub-1', addAutomaticContinues: 4, maxRounds: 10, context: parentMainCtx,
  }));
  assert.equal(extRes.extended, true);
  assert.equal(extRes.summary.budgetUsed.continuesLimit, 14);
  assert.equal(extRes.summary.budgetUsed.maxRounds, 10);

  // 6. Child produces 2 verified facts (seed -> helper1 -> interfaceFact)
  const helper1 = await submitFactDirect(pythonBin, f.dataDir, childId, 'child-helper-1', {
    predecessors: [seedFid],
    glossary_introduces: { H_sub: 'Auxiliary subproject norm' },
  });
  const interfaceFact = await submitFactDirect(pythonBin, f.dataDir, childId, 'child-interface-main', {
    predecessors: [helper1],
    glossary_introduces: { S_decay: 'Spectral decay exponent' },
  });

  const statusBeforeMerge = good(await tools.get('math_subgoal').execute({
    action: 'subproject_status', subgoalId: 'sg-sub-1', context: parentMainCtx,
  }));
  assert.equal(statusBeforeMerge.subprojects[0].verifiedFactCount, 2);
  assert.ok(statusBeforeMerge.subprojects[0].candidateFactIds.includes(interfaceFact));

  // 7. Parent Main merges interfaceFact in encapsulated mode (no Verifier re-run)
  const merged = good(await tools.get('math_subgoal').execute({
    action: 'subproject_merge',
    subgoalId: 'sg-sub-1',
    factIds: [interfaceFact],
    mode: 'encapsulated',
    context: parentMainCtx,
  }));
  assert.equal(merged.merged, true);
  assert.equal(merged.mode, 'encapsulated');
  assert.equal(merged.closureCount, 2);
  assert.equal(merged.writtenFactIds.length, 1);
  assert.equal(merged.subgoal.status, 'solved');
  const parentMergedFid = merged.importedFactIds[0];

  // Child Goal was automatically stopped after merge
  const childGoalAfterMerge = await f.service.goal('status', { projectId: childId }, creatorOrigin);
  assert.equal(childGoalAfterMerge.state, 'stopped');

  // Verify parent FactGraph has ONLY [seedFid, parentMergedFid], and provenance overlay is exposed for dashboard
  const parentProv = await f.service.subprojectProvenance(parentId, creatorOrigin);
  assert.equal(parentProv.imports.length, 1);
  assert.equal(parentProv.imports[0].childProjectId, childId);
  assert.equal(parentProv.imports[0].closure.length, 2);

  const parentDashGraph = await dispatchPythonCore(pythonBin, f.dataDir, {
    schemaVersion: 1, requestId: crypto.randomUUID(), operation: 'dashboard_factgraph',
    context: { projectId: parentId, runId: `control-${crypto.randomUUID()}`, role: 'main', author: 'main' },
    arguments: {},
  });
  assert.equal(parentDashGraph.ok, true, JSON.stringify(parentDashGraph));
  assert.equal(parentDashGraph.result.graph.nodes.length, 2);
  assert.equal(parentDashGraph.result.graph.provenance.imports.length, 1);
  assert.equal(parentDashGraph.result.graph.provenance.imports[0].closureCount, 2);

  const childDashGraph = await dispatchPythonCore(pythonBin, f.dataDir, {
    schemaVersion: 1, requestId: crypto.randomUUID(), operation: 'dashboard_factgraph',
    context: { projectId: childId, runId: `control-${crypto.randomUUID()}`, role: 'main', author: 'main' },
    arguments: {},
  });
  assert.equal(childDashGraph.ok, true, JSON.stringify(childDashGraph));
  assert.equal(childDashGraph.result.graph.provenance.parentProjectId, parentId);
  assert.deepEqual(childDashGraph.result.graph.provenance.seedFactIds, [seedFid]);

  // 8. Revoking parent seed cascades to imported fact and mechanically reopens sg-sub-1!
  const rev = good(await tools.get('fact_revoke').execute({
    fact_id: seedFid, reason: 'Base assumption updated', context: parentMainCtx,
  }));
  assert.ok(rev.revoked.includes(parentMergedFid));
  assert.deepEqual(rev.reopenedSubgoals, ['sg-sub-1']);
  const sgReopened = good(await tools.get('math_subgoal').execute({
    action: 'get', subgoalId: 'sg-sub-1', context: parentMainCtx,
  }));
  assert.equal(sgReopened.subgoal.status, 'active');
});

function subprojectFixture(t, pythonBin, options = {}) {
  return projectFixture(t, {
    multiWorker: true,
    ...options,
    coreCall: async (binding, operation, args, dataDir) => {
      const res = await dispatchPythonCore(pythonBin, dataDir, {
        schemaVersion: 1,
        requestId: crypto.randomUUID(),
        operation,
        context: { projectId: binding.projectId, runId: binding.runId, role: 'main', author: 'main' },
        arguments: args,
      });
      if (!res.ok) {
        throw Object.assign(new Error(res.error?.message || res.error?.code || 'core error'), {
          code: 'RESEARCH_RUNTIME_REJECTED',
          operation,
          coreError: res.error,
        });
      }
      return res.result;
    },
  });
}

test('Phase 3 lifecycle cascade (pause/stop), active subproject cap (max 3), and abort (reclaim + abandon)', async t => {
  const pythonBin = await resolvePython312();
  if (!pythonBin) { t.skip('Python 3.12 not available'); return; }
  const f = await subprojectFixture(t, pythonBin);
  const tools = await registerSubprojectTools(t, f);
  const { projectId: parentId, context: parentMainCtx } = await f.create({ problem: 'Multi subproject test', workers: 2 });

  // Create 4 subgoals and delegate 3 (cap = 3 active)
  const childIds = [];
  for (let i = 1; i <= 4; i++) {
    good(await tools.get('math_subgoal').execute({
      action: 'create', subgoalId: `sg-cap-${i}`, title: `Branch ${i}`, context: parentMainCtx,
    }));
  }
  for (let i = 1; i <= 3; i++) {
    const d = good(await tools.get('math_subgoal').execute({
      action: 'delegate', subgoalId: `sg-cap-${i}`, context: parentMainCtx,
    }));
    childIds.push(d.childProjectId);
  }
  // 4th active delegation is rejected with SUBPROJECT_ACTIVE_LIMIT
  const capHit = await tools.get('math_subgoal').execute({
    action: 'delegate', subgoalId: 'sg-cap-4', context: parentMainCtx,
  });
  assert.equal(capHit.isError, true);
  assert.equal(capHit.details.error.code, 'SUBPROJECT_ACTIVE_LIMIT');

  // Abort #1 with reclaim -> stops child #1, records summary note on parent, returns sg-cap-1 to active
  const reclaimed = good(await tools.get('math_subgoal').execute({
    action: 'subproject_abort', subgoalId: 'sg-cap-1', outcome: 'reclaim', reason: 'Reclaiming after partial insights', context: parentMainCtx,
  }));
  assert.equal(reclaimed.subgoal.status, 'active');
  assert.equal((await f.service.goal('status', { projectId: childIds[0] }, creatorOrigin)).state, 'stopped');
  const reclaimedNotes = good(await tools.get('gm_recent').execute({ subgoal: 'sg-cap-1', context: parentMainCtx }));
  const reclaimedEntry = reclaimedNotes.entries.find(e => e.claim_preview.includes('Reclaiming after partial insights'));
  assert.ok(reclaimedEntry);
  assert.equal(reclaimedEntry.kind, 'direction');

  // Abort #2 with abandon -> stops child #2 and marks sg-cap-2 abandoned
  const abandoned = good(await tools.get('math_subgoal').execute({
    action: 'subproject_abort', subgoalId: 'sg-cap-2', outcome: 'abandon', reason: 'Disproved via counterexample', context: parentMainCtx,
  }));
  assert.equal(abandoned.subgoal.status, 'abandoned');
  assert.equal((await f.service.goal('status', { projectId: childIds[1] }, creatorOrigin)).state, 'stopped');

  // Parent Goal pause cascades to remaining active child #3!
  await f.service.goal('pause', { projectId: parentId }, creatorOrigin);
  assert.equal((await f.service.goal('status', { projectId: childIds[2] }, creatorOrigin)).state, 'paused');

  // Delegating while parent Goal is paused is rejected with SUBPROJECT_PARENT_GOAL_INACTIVE
  const pausedDeleg = await tools.get('math_subgoal').execute({
    action: 'delegate', subgoalId: 'sg-cap-4', context: parentMainCtx,
  });
  assert.equal(pausedDeleg.isError, true);
  assert.equal(pausedDeleg.details.error.code, 'SUBPROJECT_PARENT_GOAL_INACTIVE');

  // Parent Goal stop cascades stopped to paused child #3!
  await f.service.goal('stop', { projectId: parentId }, creatorOrigin);
  assert.equal((await f.service.goal('status', { projectId: childIds[2] }, creatorOrigin)).state, 'stopped');
});

test('24 completed and merged children retain their identities and provenance; only delegation 25 reports the history threshold', async t => {
  const pythonBin = await resolvePython312();
  assert.ok(pythonBin, 'Python 3.12 required for real subproject history');
  const f = await subprojectFixture(t, pythonBin, { deferHistoricalWork: true, recoveryIdle: true });
  const { projectId, context } = await f.create({ problem: 'Long-running parent', workers: 1 });
  let tools = await registerSubprojectTools(t, f);
  const call = (action, n, args = {}) => tools.get('math_subgoal').execute({
    action, subgoalId: `sg-history-${n}`, context, ...args,
  });
  const seed = await submitFactDirect(pythonBin, f.dataDir, projectId, 'history-seed');
  const create = async n => good(await call('create', n, { title: `Lemma ${n}`, dependsOnFactIds: [seed] }));
  const history = [];
  for (let n = 1; n <= 24; n++) {
    await create(n);
    const d = good(await call('delegate', n, { workers: 1 }));
    assert.equal(d.historyNotice, undefined);
    const child = await f.service.status(d.childProjectId, creatorOrigin);
    const factId = await submitFactDirect(pythonBin, f.dataDir, d.childProjectId, `lemma-${n}`, { predecessors: [seed] });
    const { goalId, generation } = await f.service.goal('status', { projectId: d.childProjectId }, creatorOrigin);
    const done = await f.service.mainGoal('complete', {
      projectId: d.childProjectId, goalId, generation, factIds: [factId],
    }, { ...context, sessionPath: child.main.sessionPath });
    assert.equal(done.state, 'completed');
    const merged = good(await call('subproject_merge', n, { factIds: [factId] }));
    assert.equal(merged.subgoal.status, 'solved');
    history.push({ childProjectId: d.childProjectId, subgoalId: d.subgoalId, state: 'ready', goalState: 'completed' });
  }
  const provenance = await f.service.subprojectProvenance(projectId, creatorOrigin);
  assert.equal(provenance.imports.length, 24);
  assert.deepEqual((await f.service.status(projectId, context)).subprojects, history);
  await create(25);
  await assert.rejects(f.service.invoke('math_subgoal', { action: 'delegate', subgoalId: 'sg-history-25' }, creatorOrigin),
    { code: 'PROJECT_MAIN_DENIED' });

  // The real Core's per-file limit still applies at the crossing. A refusal is not a handoff.
  const oversized = path.join(f.dataDir, 'context/projects', projectId, 'shared', 'oversized.txt');
  await fs.writeFile(oversized, Buffer.alloc((1 << 20) + 1));
  const refusal = await call('delegate', 25);
  assert.equal(refusal.isError, true);
  assert.equal(refusal.details.error.code, 'SUBPROJECT_SIZE_LIMIT');
  assert.match(refusal.details.error.message, /storage/);
  assert.deepEqual((await f.service.status(projectId, context)).subprojects, history);
  await fs.writeFile(oversized, '');

  const next = good(await call('delegate', 25));
  assert.equal(next.delegated, true);
  assert.equal(next.historyNotice.threshold, 24);
  assert.equal(next.historyNotice.total, 25);
  assert.match(next.historyNotice.message, /24/);
  assert.deepEqual(next.seedFactIds, [seed]);
  assert.deepEqual((await f.service.status(projectId, context)).subprojects.slice(0, 24), history);

  await f.service.dispose();
  await f.open();
  tools = await registerSubprojectTools(t, f);
  await f.service.mainGoal('resume', { projectId }, context);
  assert.equal(good(await call('subproject_resume', 25)).childProjectId, next.childProjectId);
  await create(26);
  assert.equal(good(await call('delegate', 26)).historyNotice, undefined);
  assert.deepEqual(await f.service.subprojectProvenance(projectId, creatorOrigin), provenance);
  await create(27);
  await create(28);
  const race = await Promise.all([call('delegate', 27), call('delegate', 28)]);
  assert.equal(race.filter(r => !r.isError && r.details.delegated).length, 1);
  assert.equal(race.find(r => r.isError).details.error.code, 'SUBPROJECT_ACTIVE_LIMIT');
  assert.equal((await f.service.status(projectId, context)).subprojects.length, 27);
});

test('delegation reserves slots through seed mounting, pause, competing resumes and deferred recovery', async t => {
  const pythonBin = await resolvePython312();
  assert.ok(pythonBin, 'Python 3.12 required for subproject admission');
  const f = await subprojectFixture(t, pythonBin, { deferHistoricalWork: true, recoveryIdle: true });
  const { projectId, context } = await f.create({ problem: 'Subproject admission' });
  const tools = await registerSubprojectTools(t, f);
  const call = (action, n, args = {}) => tools.get('math_subgoal').execute({ action, subgoalId: `sg-slot-${n}`, context, ...args });
  for (let n = 1; n <= 5; n++) good(await call('create', n, { title: `Branch ${n}` }));

  const a = good(await call('delegate', 1));
  const b = good(await call('delegate', 2));
  await f.service.goal('pause', { projectId: a.childProjectId }, creatorOrigin);
  const mounting = defer(), release = defer(), core = f.behavior.coreCall;
  f.behavior.coreCall = async (binding, op, ...rest) => {
    if (op === 'subproject_mount_seeds') {
      f.behavior.coreCall = core;
      mounting.resolve();
      await release.promise;
    }
    return core(binding, op, ...rest);
  };
  const third = call('delegate', 3);
  await Promise.race([mounting.promise, third.then(good)]);
  try {
    const fourth = await call('delegate', 4);
    assert.equal(fourth.isError, true);
    assert.equal(fourth.details.error.code, 'SUBPROJECT_ACTIVE_LIMIT');
  } finally {
    release.resolve();
    good(await third);
  }
  for (const n of [1, 2]) good(await call('subproject_abort', n, { outcome: 'abandon', reason: 'Park this route' }));
  good(await call('delegate', 4));
  const resumes = await Promise.allSettled([a, b].map(d => f.service.goal('resume', { projectId: d.childProjectId }, creatorOrigin)));
  assert.equal(resumes.filter(r => r.value?.state === 'active').length, 1);
  assert.equal(resumes.find(r => r.status === 'rejected').reason.code, 'SUBPROJECT_ACTIVE_LIMIT');

  // Only two routes are still delegated in Core, but three paused Goals occupy slots.
  await f.service.goal('pause', { projectId }, creatorOrigin);
  await f.service.dispose();
  await f.open();
  await f.service.mainGoal('resume', { projectId }, context);
  await assert.rejects(f.service.invoke('math_subgoal', { action: 'delegate', subgoalId: 'sg-slot-5' }, context),
    { code: 'SUBPROJECT_ACTIVE_LIMIT' });
  const resumed = await f.service.invoke('math_subgoal', { action: 'subproject_resume', subgoalId: 'sg-slot-3' }, context);
  assert.equal(resumed.goal.state, 'active');
});

test('Phase 3 post-restart subproject recovery (new & legacy), parent subproject_resume, bound-main resume, and workspaceDashboard switcher', async t => {
  const pythonBin = await resolvePython312();
  if (!pythonBin) { t.skip('python3.12 not available'); return; }

  let dataDirRef = null;
  const dashboardReads = [];
  const f = await projectFixture(t, {
    multiWorker: true,
    deferHistoricalWork: true,
    recoveryIdle: true,
    coreCall: async (binding, operation, args) => {
      if (operation === 'dashboard_memory' || operation === 'dashboard_factgraph') {
        dashboardReads.push({ projectId: binding.projectId, operation, args });
      }
      const res = await dispatchPythonCore(pythonBin, dataDirRef, {
        schemaVersion: 1,
        requestId: crypto.randomUUID(),
        operation,
        context: { projectId: binding.projectId, runId: binding.runId, role: 'main', author: 'main' },
        arguments: args || {},
      });
      if (!res.ok) {
        throw Object.assign(new Error(res.error?.message || res.error?.code || 'CORE_ERR'), {
          code: 'RESEARCH_RUNTIME_REJECTED',
          operation,
          coreError: res.error,
        });
      }
      return res.result;
    },
  });
  dataDirRef = f.dataDir;
  const tools = new Map();
  const researchStub = Object.fromEntries(
    ['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection']
      .map(name => [name, async () => ({})]),
  );
  const reg = await registerMathResearch(
    { dataDir: f.dataDir, tools: { register: async def => { tools.set(def.name, def); return () => tools.delete(def.name); } } },
    researchStub,
    f.service,
  );
  t.after(() => reg.dispose());

  // 1. Create parent project with active Goal and delegate 2 subprojects.
  const parent = await f.create({ problem: 'Subproject resume & dashboard switcher E2E', workers: 2 });
  const parentId = parent.projectId;
  const parentMainCtx = parent.context;

  good(await tools.get('math_subgoal').execute({ action: 'create', subgoalId: 'sg-res-new', title: 'New Subproject', context: parentMainCtx }));
  good(await tools.get('math_subgoal').execute({ action: 'create', subgoalId: 'sg-res-legacy', title: 'Legacy Subproject', context: parentMainCtx }));
  const delNew = good(await tools.get('math_subgoal').execute({ action: 'delegate', subgoalId: 'sg-res-new', workers: 1, maxAutomaticContinues: 6, context: parentMainCtx }));
  const delLegacy = good(await tools.get('math_subgoal').execute({ action: 'delegate', subgoalId: 'sg-res-legacy', workers: 1, maxAutomaticContinues: 6, context: parentMainCtx }));
  const childNewId = delNew.childProjectId;
  const childLegacyId = delLegacy.childProjectId;
  const childNewSessionInfo = await f.sdk.sessions.get({ sessionId: delNew.childMainSessionId });
  const childNewMainCtx = { callToken: 'child-new-token', sessionPath: childNewSessionInfo.session.path };

  // Seed one verified fact in parent and one in childNew so dashboard reads are distinguishable.
  await submitFactDirect(pythonBin, f.dataDir, parentId, 'ParentFact');
  await submitFactDirect(pythonBin, f.dataDir, childNewId, 'ChildNewFact');

  // 2. Verify embedded workspaceDashboard keeps parent active, lists full family, and switches per-surface.
  const guard = () => true;
  const curParent = await f.service.workspaceDashboard.current(guard, 'surface-a');
  assert.equal(curParent.state, 'active');
  assert.equal(curParent.projectId, parentId);
  assert.equal(curParent.projects.length, 3);
  assert.equal(curParent.projects[0].projectId, parentId);
  assert.equal(curParent.projects[0].role, 'parent');
  assert.ok(curParent.projects.some(item => item.projectId === childNewId && item.role === 'subproject' && item.subgoalId === 'sg-res-new'));
  assert.ok(curParent.projects.some(item => item.projectId === childLegacyId && item.role === 'subproject' && item.subgoalId === 'sg-res-legacy'));

  // Foreign project selection is rejected with forbidden.
  const foreignSel = await f.service.workspaceDashboard.select('project-unrelated-999', guard, 'surface-a');
  assert.equal(foreignSel.state, 'forbidden');

  // Switch surface-a to childNew while surface-b remains on parent.
  const curChild = await f.service.workspaceDashboard.select(childNewId, guard, 'surface-a');
  assert.equal(curChild.state, 'active');
  assert.equal(curChild.projectId, childNewId);
  assert.equal(curChild.projects.length, 3);
  const curSurfaceB = await f.service.workspaceDashboard.current(guard, 'surface-b');
  assert.equal(curSurfaceB.projectId, parentId);

  // Reading overview/factgraph with child generation dispatches Core reads bound to childNewId; stale parent generation is rejected before Core.
  const readsBefore = dashboardReads.length;
  await f.service.workspaceDashboard.read({ view: 'overview' }, curChild.generation, guard, 'surface-a');
  await f.service.workspaceDashboard.read({ view: 'factgraph' }, curChild.generation, guard, 'surface-a');
  const childDispatched = dashboardReads.slice(readsBefore);
  assert.equal(childDispatched.length, 2);
  assert.deepEqual(childDispatched.map(r => [r.projectId, r.operation]), [
    [childNewId, 'dashboard_memory'],
    [childNewId, 'dashboard_factgraph'],
  ]);
  const readsBeforeWrong = dashboardReads.length;
  const wrongGen = await f.service.workspaceDashboard.read({ view: 'overview' }, curParent.generation, guard, 'surface-a');
  assert.equal(wrongGen.state, 'unavailable');
  assert.equal(dashboardReads.length, readsBeforeWrong);

  // Switch surface-a back to parent.
  const backParent = await f.service.workspaceDashboard.select(parentId, guard, 'surface-a');
  assert.equal(backParent.projectId, parentId);

  // 3. Test live pause & resume by bound Main (root & subproject) and Parent Main.
  good(await tools.get('math_goal_main').execute({ action: 'pause', projectId: parentId, context: parentMainCtx }));
  assert.equal((await f.service.goal('status', { projectId: parentId }, creatorOrigin)).state, 'paused');
  assert.equal((await f.service.goal('status', { projectId: childNewId }, creatorOrigin)).state, 'paused');

  // Bound root Main can actively resume its own paused Goal!
  const rootResumed = good(await tools.get('math_goal_main').execute({ action: 'resume', projectId: parentId, context: parentMainCtx }));
  assert.equal(rootResumed.state, 'active');

  // Parent Main can resume paused child subproject via math_subgoal subproject_resume!
  const subResumed = good(await tools.get('math_subgoal').execute({
    action: 'subproject_resume', subgoalId: 'sg-res-new', maxAutomaticContinues: 10, context: parentMainCtx,
  }));
  assert.equal(subResumed.resumed, true);
  assert.equal(subResumed.childProjectId, childNewId);
  assert.equal(subResumed.goal.state, 'active');
  assert.equal(subResumed.goal.continuationBudget.limit, 10);

  // Subproject Main can also pause and resume its own Goal via math_goal_main!
  good(await tools.get('math_goal_main').execute({ action: 'pause', projectId: childNewId, context: childNewMainCtx }));
  assert.equal((await f.service.goal('status', { projectId: childNewId }, creatorOrigin)).state, 'paused');
  const childSelfResumed = good(await tools.get('math_goal_main').execute({ action: 'resume', projectId: childNewId, context: childNewMainCtx }));
  assert.equal(childSelfResumed.state, 'active');

  // 4. Simulate App restart: dispose + patch childLegacy project.json to legacy not-attempted/settled + f.open() with deferHistoricalWork: true.
  await f.service.dispose();
  const legacyMetaPath = path.join(f.dataDir, 'research/projects', childLegacyId, 'project.json');
  const legacyMeta = JSON.parse(await fs.readFile(legacyMetaPath, 'utf8'));
  legacyMeta.taskCreation = 'not-attempted';
  legacyMeta.taskSettlement = 'settled';
  await fs.writeFile(legacyMetaPath, `${JSON.stringify(legacyMeta)}\n`, 'utf8');

  const restartedService = await f.open();
  const restartedTools = new Map();
  const reg2 = await registerMathResearch(
    { dataDir: f.dataDir, tools: { register: async def => { restartedTools.set(def.name, def); return () => restartedTools.delete(def.name); } } },
    researchStub,
    restartedService,
  );
  t.after(() => reg2.dispose());

  // After restart, root Main self-resumes historical parent Goal (even while streaming this tool turn).
  const streamingSessionIds = new Set();
  const baseContext = f.sdk.sessions.context.bind(f.sdk.sessions);
  f.sdk.sessions.context = async input => {
    const res = await baseContext(input);
    return streamingSessionIds.has(input.sessionId) ? { ...res, isStreaming: true } : res;
  };
  const parentMainSessionId = f.host.get(parentMainCtx.sessionPath).sessionId;
  streamingSessionIds.add(parentMainSessionId);
  const parentAfterRestart = good(await restartedTools.get('math_goal_main').execute({ action: 'resume', projectId: parentId, context: parentMainCtx }));
  assert.equal(parentAfterRestart.state, 'active');
  streamingSessionIds.delete(parentMainSessionId);

  // Parent Main resumes BOTH newly-formatted and legacy (not-attempted/settled) historical subprojects without PROJECT_RECOVERY_UNSETTLED!
  const legacyRecovered = good(await restartedTools.get('math_subgoal').execute({
    action: 'subproject_resume', subgoalId: 'sg-res-legacy', context: parentMainCtx,
  }));
  assert.equal(legacyRecovered.resumed, true);
  assert.equal(legacyRecovered.goal.state, 'active');

  // Subproject Main self-resumes its own historical Goal after restart (even while streaming).
  streamingSessionIds.add(delNew.childMainSessionId);
  const childNewRecovered = good(await restartedTools.get('math_goal_main').execute({
    action: 'resume', projectId: childNewId, context: childNewMainCtx,
  }));
  assert.equal(childNewRecovered.state, 'active');
  streamingSessionIds.delete(delNew.childMainSessionId);

  // Parent Main may inspect; a sibling project's bound Main is not an external operator.
  const parentReconcileChild = good(await restartedTools.get('math_project').execute({
    action: 'reconcile_runs', projectId: childLegacyId, mode: 'inspect', context: parentMainCtx,
  }));
  assert.equal(parentReconcileChild.projectId, childLegacyId);
  assert.equal(parentReconcileChild.allSettled, true);
  const foreignReconcileChild = await restartedTools.get('math_project').execute({
    action: 'reconcile_runs', projectId: childLegacyId, mode: 'inspect',
    context: childNewMainCtx,
  });
  assert.equal(foreignReconcileChild.isError, true);
  assert.equal(foreignReconcileChild.details.error.code, 'PROJECT_OWNER_DENIED');

  // Creator can still pause and resume subproject Goal too.
  good(await restartedTools.get('math_goal').execute({ action: 'pause', projectId: childLegacyId, context: creatorOrigin }));
  assert.equal((await restartedService.goal('status', { projectId: childLegacyId }, creatorOrigin)).state, 'paused');
  const creatorResumedChild = good(await restartedTools.get('math_goal').execute({ action: 'resume', projectId: childLegacyId, context: creatorOrigin }));
  assert.equal(creatorResumedChild.state, 'active');
});
