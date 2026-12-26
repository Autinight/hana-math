import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { scopedCallOptions } from '../packages/hana-math/runtime/research-runtime.mjs';
import { createPackagedRuntime } from './helpers/proof-runtime-fixture.mjs';
import { seedFacts } from './helpers/proof-core-fixture.mjs';

test('Phase 2B: real research-runtime -> Python Core enforces hard closure isolation and explicit import unblocks facts', async (t) => {
  const { dataDir, bridge } = await createPackagedRuntime(t);
  const projectId = 'project-ref2b-hard';
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(sharedRoot, { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), '# Refinement 2B Problem\n', 'utf8');

  const ids = seedFacts(sharedRoot, projectId, [
    { key: 'base', statement: 'Base lemma ALPHA_IN_CLOSURE.' },
    { key: 'mid', preds: ['base'], statement: 'Intermediate lemma BETA_FORBIDDEN.' },
    { key: 'root', preds: ['mid'], statement: 'Target theorem GAMMA_ROOT.' },
    { key: 'ext0', statement: 'External base DELTA_OUTSIDE_BASE.' },
    { key: 'ext1', preds: ['ext0'], statement: 'External helper EPSILON_OUTSIDE.' },
  ]);

  const mainBinding = { projectId, runId: 'control-ref2b-main', role: 'main', author: 'main-agent' };
  const workerBinding = { projectId, runId: 'run-ref2b-w1', role: 'worker', author: 'Iris', workerId: 'person-' + 'a'.repeat(32) };

  const callCore = async (pid, op, args) => bridge.call({ ...mainBinding, projectId: pid }, op, args);
  const resolveProjectState = async () => ({
    exists: true,
    state: 'paused',
    goalId: 'goal-2b',
    completionFactIds: [],
    title: 'Refinement 2B Test',
    problemText: '# Refinement 2B Problem\n',
  });

  // A historical memory linked to a permitted fact is visible to Main outside the branch.
  const memory = { id: '1234567890abcdef', kind: 'direction', status: 'open', author: 'Iris',
    timestamp_utc: '2026-01-01T00:00:00Z', claim: 'Original direction.', evidence: 'Synthetic evidence.',
    verifiable: false, fact_id: null, links: { fact_ids: [ids.mid] }, glossary: {} };
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'global_memory/direction.jsonl'), JSON.stringify(memory) + '\n');
  const neighbors = { anchorId: ids.mid, depth: 1 };
  const outside = await bridge.call(mainBinding, 'graph_neighbors', neighbors);
  assert.equal(outside.memories.length, 1);

  const proofArtifacts = createProofArtifactService({ dataDir, callCore, resolveProjectState });
  const refinement = createProofRefinementService({ dataDir, proofArtifacts, callCore, resolveProjectState });

  const baseline = await proofArtifacts.extract({
    projectId,
    rootFactIds: [ids.root],
    artifactKind: 'independent_result',
    targetStatement: 'Target theorem GAMMA_ROOT.',
    title: 'Gamma Closure',
  });

  const { branch } = await refinement.createBranch({
    projectId,
    baseArtifactId: baseline.artifact.artifactId,
    name: 'Bypass Beta',
    objective: 'Bypass intermediate lemma BETA_FORBIDDEN using cleaner derivation.',
  });

  const { task, effectiveScope: initialScope } = await refinement.createTask({
    projectId,
    branchId: branch.branchId,
    type: 'bypass',
    objective: 'Prove GAMMA_ROOT without BETA_FORBIDDEN.',
    scope: {
      startFactIds: [ids.base],
      targetFactIds: [ids.root],
      forbidFactIds: [ids.mid],
    },
  });
  const coreScopeInitial = {
    branchId: initialScope.branchId,
    allowedFactIds: [...initialScope.allowedFactIds],
    forbiddenFactIds: [...initialScope.forbiddenFactIds],
  };

  // 1. Scoped worker can read in-closure base, CANNOT read ext1
  const baseFact = await bridge.call(workerBinding, 'fact_get', { fact_id: ids.base }, undefined, scopedCallOptions(undefined, coreScopeInitial));
  assert.equal(baseFact.fact_id, ids.base);

  await assert.rejects(
    () => bridge.call(workerBinding, 'fact_get', { fact_id: ids.ext1 }, undefined, scopedCallOptions(undefined, coreScopeInitial)),
    (err) => err?.coreError?.code === 'fact_out_of_refinement_scope',
  );

  // 2. Scoped worker CANNOT search outside facts or read original GM / subgoals
  const searchOut = await bridge.call(workerBinding, 'fact_search', { query: 'EPSILON_OUTSIDE', limit: 10 }, undefined, scopedCallOptions(undefined, coreScopeInitial));
  assert.equal(searchOut.results.length, 0);

  const nearby = args => bridge.call(workerBinding, 'graph_neighbors', args, undefined, scopedCallOptions(undefined, coreScopeInitial));
  const gmap = await nearby(neighbors);
  assert.deepEqual(new Set([gmap.anchor.id, ...gmap.facts.map(f => f.fact_id)]), new Set([ids.base, ids.mid, ids.root]));
  assert.deepEqual(gmap.subgoals, []);
  assert.deepEqual(gmap.memories, []);
  await assert.rejects(nearby({ anchorId: 'sg-hidden' }), err => err.coreError?.code === 'refinement_subgoal_isolated');
  await assert.rejects(nearby({ anchorId: ids.ext1 }), err => err.coreError?.code === 'fact_out_of_refinement_scope');

  // 3. Scoped worker CANNOT submit proof citing ext1 (out-of-scope) or mid (direct forbid) or root (transitive forbid!)
  await assert.rejects(
    () => bridge.call(workerBinding, 'prepare_submission', {
      statement: 'Attempt citing unimported external fact.',
      proof: 'Uses ext1.',
      predecessors: [ids.ext1],
    }, undefined, scopedCallOptions(undefined, coreScopeInitial)),
    (err) => err?.coreError?.code === 'predecessor_out_of_refinement_scope',
  );

  await assert.rejects(
    () => bridge.call(workerBinding, 'prepare_submission', {
      statement: 'Attempt citing transitive forbidden fact via root.',
      proof: 'Uses root which depends on forbidden mid.',
      predecessors: [ids.root],
    }, undefined, scopedCallOptions(undefined, coreScopeInitial)),
    (err) => err?.coreError?.code === 'predecessor_forbidden_in_refinement',
  );

  // 4. Unscoped Explorer/Main retains full read-only visibility
  const unscopedExt = await bridge.call(mainBinding, 'fact_get', { fact_id: ids.ext1 });
  assert.equal(unscopedExt.fact_id, ids.ext1);

  // 5. Explicit importProjectFacts pulls FULL transitive closure (ext1 + ext0) into branch -> now worker CAN read & cite ext1!
  const imported = await refinement.importProjectFacts({
    projectId,
    branchId: branch.branchId,
    factIds: [ids.ext1],
  });
  assert.ok(imported.importedClosureFactIds.includes(ids.ext0));
  assert.ok(imported.importedClosureFactIds.includes(ids.ext1));

  const updatedScope = {
    branchId: branch.branchId,
    allowedFactIds: [...imported.allowedFactIds],
    forbiddenFactIds: [...task.scope.forbidFactIds],
  };

  const extNow = await bridge.call(workerBinding, 'fact_get', { fact_id: ids.ext1 }, undefined, scopedCallOptions(undefined, updatedScope));
  assert.equal(extNow.fact_id, ids.ext1);

  const prepOk = await bridge.call(workerBinding, 'prepare_submission', {
    statement: 'New bypass proof using base and explicitly imported ext1.',
    proof: 'Combines base and ext1 directly without touching forbidden mid.',
    predecessors: [ids.base, ids.ext1],
  }, undefined, scopedCallOptions(undefined, updatedScope));
  assert.ok(prepOk.candidateDigest);
  assert.equal(prepOk.precheck.passed, true);
});
