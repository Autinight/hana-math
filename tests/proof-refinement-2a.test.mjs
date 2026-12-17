import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPaperSourceReader } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import {
  createProofRefinementService,
  ORIGINAL_PROJECT_READONLY_AUTHORITY,
  REFINEMENT_MEMORY_AUTHORITY,
} from '../packages/hana-math/proof-refinement-service.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');

function runPythonCore(dataDir, request) {
  const script = `
import json, sys, uuid
from pathlib import Path
from hana_math_engine import research
req = json.loads(sys.stdin.read())
res = research.dispatch(Path(req['dataDir']), {
    'schemaVersion': 1,
    'requestId': str(uuid.uuid4()),
    'operation': req['operation'],
    'arguments': req.get('args', {}),
    'context': {
        'projectId': req['projectId'],
        'runId': 'control-ref2a',
        'author': 'refinement-test',
        'role': 'main',
    },
})
sys.stdout.write(json.dumps(res, ensure_ascii=False))
`;
  const stdout = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ dataDir, ...request }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout);
  if (parsed.ok === false) {
    const err = new Error(parsed.error?.message || parsed.error?.code || 'core_error');
    err.coreError = parsed.error;
    err.code = parsed.error?.code;
    throw err;
  }
  return parsed.result;
}

function seedFacts(sharedRoot, projectId, specs) {
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
req = json.loads(sys.stdin.read())
fg = FactGraph(Path(req['sharedRoot']))
ids = {}
for item in req['specs']:
    preds = [ids[p] for p in item.get('preds', [])]
    fid = fg.add(
        problem_id=req['projectId'],
        author='worker-1',
        predecessors=preds,
        glossary_introduces=item.get('glossary', {}),
        external_refs=[],
        statement=item['statement'],
        proof=item.get('proof', 'Detailed synthetic proof body.'),
        intuition=item.get('intuition', ''),
    )
    ids[item['key']] = fid
sys.stdout.write(json.dumps(ids))
`;
  const out = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ sharedRoot, projectId, specs }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

async function setupWorkspace(projectId, specs, { state = 'paused' } = {}) {
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-ref2a-'));
  const dataDir = await fs.realpath(rawTmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', '_revoked'), { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), '# Synthetic Refinement Problem\nProve Theta-Graph Rigidity cleanly.\n', 'utf8');
  const ids = seedFacts(sharedRoot, projectId, specs);
  let projectState = state;
  const callCore = async (pid, op, args) => runPythonCore(dataDir, { projectId: pid, operation: op, args });
  const resolveProjectState = async () => ({
    exists: true,
    state: projectState,
    goalId: 'goal-1',
    completionFactIds: projectState === 'completed' ? [ids.root] : [],
    title: 'Index-4 Rigidity',
    problemText: '# Synthetic Refinement Problem\nProve Theta-Graph Rigidity cleanly.\n',
  });
  const proofArtifacts = createProofArtifactService({ dataDir, callCore, resolveProjectState });
  const makeRefinement = () => createProofRefinementService({ dataDir, proofArtifacts, callCore, resolveProjectState });
  return {
    dataDir,
    sharedRoot,
    callCore,
    ids,
    proofArtifacts,
    makeRefinement,
    setState(s) { projectState = s; },
    cleanup: async () => {
      await proofArtifacts.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    },
  };
}

test('B15 a large closure keeps each proof in the pinned paper source and a refinement import', async t => {
  const projectId = 'project-large-closure';
  const statement = 'The outward conormal is radial.\n\n## Hypotheses\nAssume the free boundary condition.';
  const proof = 'First step.\n\n## Second step\nLast step.';
  const intuition = 'An intuition marker outside the proof.';
  const lemmas = Array.from({ length: 4 }, (_, i) => ({
    key: 'p' + i, statement: '前件 ' + i, proof: '条件 $x$.\n'.repeat(17000) + `End of proof ${i}.`,
  }));
  const env = await setupWorkspace(projectId, [
    ...lemmas, { key: 'root', statement, proof, intuition, preds: lemmas.map(row => row.key) },
    { key: 'other', statement: 'A separate result.' },
  ]);
  const { ids, proofArtifacts } = env;
  const ref = env.makeRefinement();
  const readQuery = createProjectReadQuery({ dataDir: env.dataDir, readCore: env.callCore });
  t.after(async () => { await ref.dispose(); await readQuery.dispose(); await env.cleanup(); });
  const extract = root => proofArtifacts.extract({
    projectId, artifactKind: 'independent_result', rootFactIds: [root], targetStatement: 'A bound.', setCanonical: true,
  });
  const { artifact } = await extract(ids.root);
  const { artifact: other } = await extract(ids.other);
  const saved = await proofArtifacts.get({ projectId, artifactId: artifact.artifactId });
  assert.equal(saved.canonicalArtifactId, other.artifactId);
  const { branch } = await ref.createBranch({ projectId, baseArtifactId: other.artifactId,
    name: 'Import the large closure', objective: 'Check the assumptions.' });
  const scope = { projectId, branchId: branch.branchId };
  await ref.importProjectFacts({ ...scope, factIds: [ids.root] });
  const layer = await ref.readContextLayer({ ...scope, level: 'L3' });
  for (const { facts } of [saved.artifact, layer]) {
    const conclusion = facts.find(f => f.factId === ids.root);
    assert.equal(conclusion.statement, statement);
    assert.equal(conclusion.proof, proof);
    for (const { key, proof: body } of lemmas) assert.ok(facts.find(f => f.factId === ids[key]).proof === body, key);
  }
  assert.equal(saved.artifact.facts.find(f => f.factId === ids.root).intuition, intuition);
  const inspection = await readQuery.inspectProject({ projectId });
  const preview = inspection.terminalFacts.find(f => f.factId === ids.root);
  assert.equal(preview.statementPreview, statement.replace(/\s+/g, ' '));
  assert.equal(preview.statementPreviewTruncated, false);
  const reader = createPaperSourceReader({ readQuery, proofArtifacts });
  for (const source of [{ headlineFactIds: [ids.root] }, { artifactId: artifact.artifactId, artifactContentHash: artifact.contentHash }]) {
    const { skeleton, narrative } = await reader.initializeFromSources([{ projectId, ...source }]);
    assert.equal(skeleton.nodes.find(n => n.factId === ids.root).statement, statement);
    assert.ok(narrative.includes(statement));
    assert.ok(!narrative.includes(proof) && !narrative.includes(intuition));
  }
});

test('Phase 2A: entry gates (v2.2 active blocked / paused allowed / invalid baseline blocked), scope conflict detection, state machine, concurrency cap, and restart recovery', async () => {
  const pid = 'project-ref-2a';
  const env = await setupWorkspace(pid, [
    { key: 'specBase', statement: 'Early spectral Dirichlet base lemma' },
    { key: 'geomMid', statement: 'Geometric convex disk lemma', preds: ['specBase'] },
    { key: 'sixDom', statement: 'Six nodal domain theorem', preds: ['geomMid'] },
    { key: 'root', statement: 'Theta-graph rigidity theorem', preds: ['sixDom'] },
    // Unrelated verified fact in original project (outside baseline closure)
    { key: 'extBase', statement: 'Independent pure geometric axiom' },
    { key: 'extLemma', statement: 'Direct geometric shortcut lemma', preds: ['extBase'] },
  ], { state: 'paused' });

  try {
    const { artifact: baseArt } = await env.proofArtifacts.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [env.ids.root],
      targetStatement: 'Theta-graph rigidity theorem',
      setCanonical: true,
    });
    assert.equal(baseArt.proofManifest.factCount, 4);

    const ref = env.makeRefinement();

    // 1) Active original Goal MUST block refinement creation
    env.setState('active');
    await assert.rejects(
      () => ref.createBranch({
        projectId: pid,
        baseArtifactId: baseArt.artifactId,
        name: 'Strip spectral theory',
        objective: 'Bypass specBase with pure geometry',
      }),
      (err) => err.code === 'REFINEMENT_PROJECT_GOAL_ACTIVE',
    );

    // Planning on the active Goal persists separately, even across service restarts.
    const input = { projectId: pid, baseArtifactId: baseArt.artifactId, workspaceGeneration: 1,
      name: 'Strip spectral theory', type: 'bypass', objective: 'Bypass specBase with pure geometry' };
    // A synthetic live Goal alone cannot establish the source project's provenance.
    await assert.rejects(() => ref.savePlan(input), { code: 'REFINEMENT_BASELINE_INVALID' });
    const source = path.join(env.dataDir, 'research', 'projects', pid);
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, 'project.json'), JSON.stringify({ schemaVersion: 1, projectId: pid }));
    const draft = await ref.savePlan(input);
    assert.equal(draft.contentHash, baseArt.contentHash);
    const reopened = env.makeRefinement();
    try {
      assert.deepEqual(await reopened.getPlan({ projectId: pid, planId: draft.planId }), draft);
      const file = path.join(env.dataDir, 'proof-refinement', pid, 'plans', `${draft.planId}.json`);
      const corrupted = JSON.parse(await fs.readFile(file, 'utf8'));
      corrupted.objective = 'Tampered';
      await fs.writeFile(file, JSON.stringify(corrupted));
      await assert.rejects(() => reopened.getPlan({ projectId: pid, planId: draft.planId }), { code: 'REFINEMENT_PLAN_CORRUPT' });
      await assert.rejects(() => reopened.savePlan(input), { code: 'REFINEMENT_PLAN_CORRUPT' });
    } finally { await reopened.dispose(); }

    // 2) Paused original Goal permits creating branch on independent_result (v2.2!)
    env.setState('paused');
    await assert.rejects(() => ref.createBranch({ ...input, baseArtifactId: 'pa-000000000000' }, { plan: draft }),
      { code: 'REFINEMENT_PLAN_STALE' });
    const { branch } = await ref.createBranch({
      projectId: pid,
      baseArtifactId: baseArt.artifactId,
      name: 'Strip spectral theory',
      objective: 'Bypass specBase with pure geometry',
    });
    assert.equal(branch.status, 'open');
    assert.equal(branch.baseClosureFactIds.length, 4);

    // 3) Pre-start scope conflict detection:
    // 3a) Direct overlap: Preserve ∩ Forbid
    await assert.rejects(
      () => ref.createTask({
        projectId: pid,
        branchId: branch.branchId,
        type: 'bypass',
        objective: 'Invalid overlap',
        scope: { preserveFactIds: [env.ids.geomMid], forbidFactIds: [env.ids.geomMid] },
      }),
      (err) => err.code === 'REFINEMENT_SCOPE_CONFLICT',
    );
    // 3b) Transitive conflict: Start/Preserve geomMid while forbidding its predecessor specBase
    await assert.rejects(
      () => ref.createTask({
        projectId: pid,
        branchId: branch.branchId,
        type: 'bypass',
        objective: 'Invalid transitive forbid',
        scope: { preserveFactIds: [env.ids.geomMid], forbidFactIds: [env.ids.specBase] },
      }),
      (err) => err.code === 'REFINEMENT_SCOPE_TRANSITIVE_CONFLICT',
    );
    // 3c) Out-of-branch-closure fact referenced in Start before explicit import
    await assert.rejects(
      () => ref.createTask({
        projectId: pid,
        branchId: branch.branchId,
        type: 'rebuild',
        objective: 'Use unimported shortcut',
        scope: { startFactIds: [env.ids.extLemma], targetFactIds: [env.ids.root] },
      }),
      (err) => err.code === 'REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE',
    );
    // 3d) Method conflict: Prefer ∩ Avoid
    await assert.rejects(
      () => ref.createTask({
        projectId: pid,
        branchId: branch.branchId,
        type: 'rebuild',
        objective: 'Method conflict',
        scope: { preferredMethods: ['Direct Geometry'], excludedMethods: ['direct geometry'] },
      }),
      (err) => err.code === 'REFINEMENT_SCOPE_METHOD_CONFLICT',
    );

    // 4) Explicit import from original project pulls FULL transitive closure (extLemma + extBase)!
    const imported = await ref.importProjectFacts({
      projectId: pid,
      branchId: branch.branchId,
      factIds: [env.ids.extLemma],
      reason: 'Bring pure geometric shortcut into refinement branch',
    });
    assert.deepEqual(new Set(imported.importedClosureFactIds), new Set([env.ids.extBase, env.ids.extLemma]));
    assert.equal(imported.allowedFactIds.length, 6);

    // Now creating task starting from extLemma while forbidding specBase SUCCEEDS!
    const { task: t1 } = await ref.createTask({
      projectId: pid,
      branchId: branch.branchId,
      type: 'rebuild',
      objective: 'Prove root from extLemma without specBase',
      scope: {
        startFactIds: [env.ids.extLemma],
        targetFactIds: [env.ids.root],
        forbidFactIds: [env.ids.specBase],
        preferredMethods: ['Direct geometric construction'],
        excludedMethods: ['Spectral counting'],
      },
      autoReady: false,
    });
    assert.equal(t1.status, 'draft');

    // 5) Full state machine transitions & invalid transition rejection
    await assert.rejects(
      () => ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'merged' }),
      (err) => err.code === 'REFINEMENT_INVALID_TRANSITION',
    );
    await ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'ready' });
    await ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'running' });

    // 6) V1 concurrency cap: second task cannot start while t1 is running
    const { task: t2 } = await ref.createTask({
      projectId: pid,
      branchId: branch.branchId,
      type: 'replace',
      objective: 'Second concurrent task',
    });
    await assert.rejects(
      () => ref.transitionTask({ projectId: pid, taskId: t2.taskId, toStatus: 'running' }),
      (err) => err.code === 'REFINEMENT_CONCURRENCY_LIMIT',
    );

    // Pause -> Resume -> Validating -> Review Ready -> Continue -> Validating -> Review Ready -> Saved Alternative
    await ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'paused' });
    await ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'running' });
    await ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'validating' });
    await ref.transitionTask({
      projectId: pid,
      taskId: t1.taskId,
      toStatus: 'review_ready',
      handoff: 'Found pure geometric proof bypassing specBase.',
      result: { candidateRootFactIds: [env.ids.root] },
    });
    // Direct transition to saved_alternative is blocked (requires explicit user decision + Artifact publication)
    await assert.rejects(
      () => ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'saved_alternative' }),
      (err) => err.code === 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL',
    );
    const abandoned = await ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'abandoned' });
    assert.equal(abandoned.task.status, 'abandoned');
    assert.equal(abandoned.activeTaskId, null);

    // Terminal state cannot transition further
    await assert.rejects(
      () => ref.transitionTask({ projectId: pid, taskId: t1.taskId, toStatus: 'running' }),
      (err) => err.code === 'REFINEMENT_INVALID_TRANSITION',
    );

    // 7) Isolated branch memory & Restart recovery
    const mem = await ref.appendBranchMemory({
      projectId: pid,
      branchId: branch.branchId,
      kind: 'strategy',
      claim: 'Use direct Alexandrov reflection',
    });
    assert.equal(mem.entry.authority, REFINEMENT_MEMORY_AUTHORITY);
    await ref.dispose();

    const refReloaded = env.makeRefinement();
    const loadedBranch = await refReloaded.getBranch({ projectId: pid, branchId: branch.branchId });
    assert.equal(loadedBranch.branch.importedFactIds.length, 2);
    assert.equal(loadedBranch.branch.localMemory.length, 1);
    const loadedTask = await refReloaded.getTask({ projectId: pid, taskId: t1.taskId });
    assert.equal(loadedTask.task.status, 'abandoned');
    assert.equal(loadedTask.task.handoff, 'Found pure geometric proof bypassing specBase.');

    // 8) Revoking a baseline fact blocks starting t2 (invalid baseline entry gate!)
    runPythonCore(env.dataDir, {
      projectId: pid,
      operation: 'fact_revoke',
      args: { fact_id: env.ids.specBase, reason: 'Revoked spectral base' },
    });
    await assert.rejects(
      () => refReloaded.transitionTask({ projectId: pid, taskId: t2.taskId, toStatus: 'running' }),
      (err) => err.code === 'REFINEMENT_BASELINE_INVALID',
    );

    await refReloaded.dispose();
  } finally {
    await env.cleanup();
  }
});

test('Phase 2A/2B: L0-L4 layered context keeps large 300-fact project refinement startup compact without context bloat', async () => {
  const pid = 'project-large-300';
  // Build 300 facts: 295 unrelated exploration facts + 5-fact target closure
  const specs = [];
  for (let i = 0; i < 295; i += 1) {
    specs.push({
      key: `noise_${i}`,
      statement: `Unrelated exploratory lemma #${i} with lengthy background`,
      proof: `Noise proof body ${'x'.repeat(250)} #${i}`,
    });
  }
  specs.push({ key: 'c0', statement: 'Closure axiom C0', proof: 'Base proof C0.' });
  specs.push({ key: 'c1', statement: 'Closure lemma C1', proof: 'Proof C1.', preds: ['c0'] });
  specs.push({ key: 'c2', statement: 'Closure lemma C2', proof: 'Proof C2.', preds: ['c1'] });
  specs.push({ key: 'c3', statement: 'Closure lemma C3', proof: 'Proof C3.', preds: ['c2'] });
  specs.push({ key: 'root', statement: 'Target main theorem R', proof: 'Proof R.', preds: ['c3'] });

  const env = await setupWorkspace(pid, specs, { state: 'completed' });
  try {
    const { artifact } = await env.proofArtifacts.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [env.ids.root],
      targetStatement: 'Target main theorem R',
    });
    assert.equal(artifact.proofManifest.factCount, 5);

    const ref = env.makeRefinement();
    const { branch } = await ref.createBranch({
      projectId: pid,
      baseArtifactId: artifact.artifactId,
      name: 'Simplify C1-C3',
      objective: 'Bypass C2 cleanly',
    });
    const { task } = await ref.createTask({
      projectId: pid,
      branchId: branch.branchId,
      type: 'bypass',
      objective: 'Bypass C2 cleanly',
      scope: { startFactIds: [env.ids.c1], targetFactIds: [env.ids.root], forbidFactIds: [env.ids.c2] },
    });

    const l0 = await ref.readContextLayer({ projectId: pid, branchId: branch.branchId, taskId: task.taskId, level: 'L0' });
    assert.equal(l0.closureStats.baseFactCount, 5);
    assert.ok(Buffer.byteLength(JSON.stringify(l0), 'utf8') < 4096, 'L0 must stay tiny (<4KB) even in 300-fact project');

    const l1 = await ref.readContextLayer({ projectId: pid, branchId: branch.branchId, taskId: task.taskId, level: 'L1' });
    assert.equal(l1.targetFacts.length, 1);
    assert.equal(l1.directPredecessors.length, 1);
    assert.equal(l1.directPredecessors[0].factId, env.ids.c3);
    assert.equal(Object.hasOwn(l1.targetFacts[0], 'proof'), false, 'L1 must omit full proof bodies');

    const l2 = await ref.readContextLayer({ projectId: pid, branchId: branch.branchId, taskId: task.taskId, level: 'L2' });
    // Local subgraph Start(c1)..Target(root) excludes c0 (ancestor of Start) and all 295 noise facts!
    const l2Ids = new Set(l2.facts.map((f) => f.factId));
    assert.equal(l2Ids.has(env.ids.c0), false, 'L2 should exclude ancestors strictly below Start');
    assert.equal(l2Ids.has(env.ids.c1), true);
    assert.equal(l2Ids.has(env.ids.root), true);
    assert.equal(l2.facts.length, 4);

    // L4 on-demand original-project read-only search finds noise facts tagged inBranchScope=false
    const l4 = await ref.readContextLayer({
      projectId: pid,
      branchId: branch.branchId,
      taskId: task.taskId,
      level: 'L4',
      query: 'exploratory lemma',
      limit: 5,
    });
    assert.equal(l4.authority, ORIGINAL_PROJECT_READONLY_AUTHORITY);
    assert.ok(l4.results.length >= 1);
    assert.equal(l4.results[0].inBranchScope, false);

    await ref.dispose();
  } finally {
    await env.cleanup();
  }
});
