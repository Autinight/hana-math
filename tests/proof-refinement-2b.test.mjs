import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import {
  createResearchRuntime,
  scopedCallOptions,
} from '../packages/hana-math/runtime/research-runtime.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');
const runFile = promisify(execFile);
const PYTHON = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';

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
    )
    ids[item['key']] = fid
sys.stdout.write(json.dumps(ids))
`;
  const out = execFileSync(PYTHON, ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ sharedRoot, projectId, specs }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

async function createPackagedFixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-ref2b-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const packageRoot = path.join(base, 'package');
  const dataDir = path.join(base, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.cp(ENGINE_SRC, path.join(packageRoot, 'engine', 'src'), {
    recursive: true,
    filter: (source) => !source.includes('__pycache__') && !source.endsWith('.pyc'),
  });
  await fs.mkdir(path.join(packageRoot, 'runtime'), { recursive: true });
  await fs.copyFile(
    path.join(REPO_ROOT, 'packages/hana-math/runtime/research_entry.py'),
    path.join(packageRoot, 'runtime/research_entry.py'),
  );
  await fs.mkdir(path.join(packageRoot, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(packageRoot, 'dependencies/python/bin/python3'), 'software runtime placeholder', { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, 'dependencies/runtime.json'), JSON.stringify({
    schemaVersion: 1,
    platform: 'darwin',
    arch: 'arm64',
    pythonVersion: '3.12.14',
    executable: 'dependencies/python/bin/python3',
  }));
  const states = new Map();
  let seq = 0;
  const sdk = {
    dataDir,
    runtime: {
      async start(input) {
        await runFile(PYTHON, input.args, { cwd: input.cwd, timeout: 20000, maxBuffer: 2 << 20 });
        const runtimeId = String(++seq).padStart(8, '0');
        const info = { runtimeId, state: 'exited', exitCode: 0, signal: null, runtime: 'command', profile: 'scoped', network: 'none' };
        states.set(runtimeId, info);
        return { ...info };
      },
      async get(id) { return { ...states.get(id) }; },
      async watch() { throw new Error('exited fixture must not watch'); },
      async stop(id) { return { ...states.get(id) }; },
    },
  };
  const bridge = createResearchRuntime(sdk, {
    packageRoot,
    platform: 'darwin',
    arch: 'arm64',
    timeoutMs: 20000,
    cleanupTimeoutMs: 3000,
  });
  t.after(() => bridge.dispose());
  return { base, dataDir, packageRoot, sdk, bridge };
}

test('Phase 2B: real research-runtime -> Python Core enforces hard closure isolation and explicit import unblocks facts', async (t) => {
  const { dataDir, bridge } = await createPackagedFixture(t);
  const projectId = 'project-ref2b-hard';
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', '_revoked'), { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), '# Refinement 2B Problem\n', 'utf8');

  const ids = seedFacts(sharedRoot, projectId, [
    { key: 'base', statement: 'Base lemma ALPHA_IN_CLOSURE.' },
    { key: 'mid', preds: ['base'], statement: 'Intermediate lemma BETA_FORBIDDEN.' },
    { key: 'root', preds: ['mid'], statement: 'Target theorem GAMMA_ROOT.' },
    { key: 'ext0', statement: 'External base DELTA_OUTSIDE_BASE.' },
    { key: 'ext1', preds: ['ext0'], statement: 'External helper EPSILON_OUTSIDE.' },
  ]);

  const mainBinding = { projectId, runId: 'control-ref2b-main', role: 'main', author: 'main-agent' };
  const workerBinding = { projectId, runId: 'run-ref2b-w1', role: 'worker', author: 'worker-1', workerId: 'worker-1' };

  const callCore = async (pid, op, args) => bridge.call({ ...mainBinding, projectId: pid }, op, args);
  const resolveProjectState = async () => ({
    exists: true,
    state: 'paused',
    goalId: 'goal-2b',
    completionFactIds: [],
    title: 'Refinement 2B Test',
    problemText: '# Refinement 2B Problem\n',
  });

  // Seed original project Global Memory and Subgoal
  await bridge.call(mainBinding, 'gm_add', { kind: 'direction', claim: 'Original secret direction.' });
  await bridge.call(mainBinding, 'subgoal_create', { title: 'Original SG', description: 'Must stay isolated.' });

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

  const gmap = await bridge.call(workerBinding, 'fact_graph_map', { include_solved_subgoals: true }, undefined, scopedCallOptions(undefined, coreScopeInitial));
  assert.deepEqual(new Set(gmap.facts.map((f) => f.fact_id)), new Set([ids.base, ids.mid, ids.root]));
  assert.equal(gmap.activeSubgoals.length, 0);

  await assert.rejects(
    () => bridge.call(workerBinding, 'gm_recent', { limit: 5 }, undefined, scopedCallOptions(undefined, coreScopeInitial)),
    (err) => err?.coreError?.code === 'refinement_memory_isolated',
  );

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
