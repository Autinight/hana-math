import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';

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
        'runId': 'control-a2-baselines',
        'author': 'refinement-baseline-test',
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

function seedFacts(sharedRoot, projectId, specs, existingIds = {}) {
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
req = json.loads(sys.stdin.read())
fg = FactGraph(Path(req['sharedRoot']))
ids = dict(req.get('existingIds', {}))
for item in req['specs']:
    preds = [ids.get(p, p) for p in item.get('preds', [])]
    fid = fg.add(
        problem_id=req['projectId'],
        author=item.get('author', 'worker-1'),
        predecessors=preds,
        glossary_introduces=item.get('glossary', {}),
        external_refs=item.get('external_refs', []),
        statement=item['statement'],
        proof=item.get('proof', 'Complete synthetic proof.'),
    )
    ids[item['key']] = fid
sys.stdout.write(json.dumps(ids))
`;
  const out = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ sharedRoot, projectId, specs, existingIds }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

async function setupWorkspace(projectId, specs, {
  state = 'paused',
  completionFactKeys = [],
  wrapCallCore = null,
  wrapProofArtifacts = null,
  verifyGoalCoverage = null,
  onDiscoveryReviewCreated = null,
} = {}) {
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-a2-base-'));
  const dataDir = await fs.realpath(rawTmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', '_revoked'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  const ids = seedFacts(sharedRoot, projectId, specs);
  const completionFactIds = completionFactKeys.map((k) => ids[k]);
  const resolveProjectState = async () => ({
    state,
    completionFactIds,
    title: 'Synthetic A2 Baseline Project',
    problem: 'Prove the synthetic target theorem cleanly.',
  });

  const makeServices = ({
    customCallCore = null,
    customWrapArtifacts = null,
    customVerifyGoalCoverage = verifyGoalCoverage,
    customOnDiscoveryReviewCreated = onDiscoveryReviewCreated,
  } = {}) => {
    const rawCallCore = async (pid, op, args) => runPythonCore(dataDir, { projectId: pid, operation: op, args });
    const callCore = customCallCore ? customCallCore(rawCallCore) : rawCallCore;
    const rawProofArtifacts = createProofArtifactService({ dataDir, callCore, resolveProjectState });
    const proofArtifacts = customWrapArtifacts ? customWrapArtifacts(rawProofArtifacts) : rawProofArtifacts;
    const proofRefinement = createProofRefinementService({
      dataDir,
      proofArtifacts,
      callCore,
      resolveProjectState,
      ...(customVerifyGoalCoverage ? { verifyGoalCoverage: customVerifyGoalCoverage } : {}),
      ...(customOnDiscoveryReviewCreated ? { onDiscoveryReviewCreated: customOnDiscoveryReviewCreated } : {}),
    });
    return { callCore, rawProofArtifacts, proofArtifacts, proofRefinement };
  };

  const initial = makeServices({
    customCallCore: wrapCallCore,
    customWrapArtifacts: wrapProofArtifacts,
  });

  return {
    dataDir,
    sharedRoot,
    ids,
    resolveProjectState,
    makeServices,
    ...initial,
    cleanup: () => fs.rm(rawTmp, { recursive: true, force: true }),
  };
}

async function prepareRefinedCandidate(ws, projectId, {
  artifactKind = 'independent_result',
  baseRootKey = 'baseRoot',
  targetStatement = 'Target theorem T holds for all synthetic n >= 1.',
  candidateSpecs = [
    {
      key: 'dep',
      statement: 'Helper lemma H holds for all synthetic n >= 1.',
      proof: 'Proof of helper lemma H.',
    },
    {
      key: 'candRoot',
      preds: ['dep'],
      statement: 'Target theorem T holds for all synthetic n >= 1.',
      proof: 'Direct refined proof of theorem T using helper lemma H.',
    },
  ],
  concludingFactKey = 'candRoot',
} = {}) {
  const baseExtracted = await ws.proofArtifacts.extract({
    projectId,
    rootFactIds: [ws.ids[baseRootKey]],
    artifactKind,
    targetStatement,
    title: 'Base Proof',
    description: 'Initial synthetic proof.',
    setCanonical: artifactKind === 'goal_proof',
    ...(artifactKind === 'goal_proof' ? { concludingFactId: ws.ids[baseRootKey] } : {}),
  });
  const baseArtifact = baseExtracted.artifact;

  const { branch } = await ws.proofRefinement.createBranch({
    projectId,
    baseArtifactId: baseArtifact.artifactId,
    name: 'a2-baseline-branch',
    objective: 'Simplify proof using helper lemma H',
  });
  const { task } = await ws.proofRefinement.createTask({
    projectId,
    branchId: branch.branchId,
    type: 'rebuild',
    objective: 'Simplify proof using helper lemma H',
  });

  const newIds = seedFacts(ws.sharedRoot, projectId, candidateSpecs, ws.ids);
  for (const spec of candidateSpecs) {
    await ws.proofRefinement.recordBranchFact({
      projectId,
      branchId: branch.branchId,
      factId: newIds[spec.key],
    });
  }

  const prepared = await ws.proofRefinement.prepareCandidateReview({
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    candidateRootFactIds: [newIds[concludingFactKey]],
    targetStatement,
    concludingFactId: newIds[concludingFactKey],
    commentary: 'Cleaner two-step derivation.',
  });

  return {
    baseArtifact,
    branch,
    task,
    newIds,
    prepared,
  };
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

async function listJsonFiles(dirPath) {
  try {
    const entries = await fs.readdir(dirPath);
    return entries.filter((f) => f.endsWith('.json')).sort();
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

// ============================================================================
// Phase 2.4 — A2a Baselines: Review Snapshot vs Published Content
// ============================================================================

test('Phase 2.4 A2a (control): unchanged candidate publishes identical contentHash on merge_promote', async () => {
  const projectId = 'proj-a2a-control';
  const ws = await setupWorkspace(projectId, [
    { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original long proof of T.' },
  ]);
  try {
    const { task, prepared } = await prepareRefinedCandidate(ws, projectId);
    const merged = await ws.proofRefinement.applyUserDecision({
      projectId,
      taskId: task.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: prepared.reviewId,
      expectedReviewDigest: prepared.reviewDigest,
    });
    assert.equal(merged.artifact.contentHash, prepared.candidateReview.candidateContentHash);
    assert.equal(merged.task.result.contentHash, prepared.candidateReview.candidateContentHash);
    assert.equal(merged.task.status, 'merged');
    assert.equal(merged.branch.status, 'merged');
  } finally {
    await ws.cleanup();
  }
});

test('Wave 5B A2a (merge_promote without attestation): post-review external_refs mutation rejected with REFINEMENT_REVIEW_STALE + changedFactIds, then succeeds after prepareCandidateReview refresh', async () => {
  const projectId = 'proj-a2a-merge-diverge';
  let armed = false;
  let extractCountInDecision = 0;
  let mutateTarget = null;
  let readdedId = null;

  const ws = await setupWorkspace(projectId, [
    { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original long proof of T.' },
  ], {
    wrapCallCore: (raw) => async (pid, op, args) => {
      const res = await raw(pid, op, args);
      if (armed && op === 'proof_artifact_extract') {
        extractCountInDecision += 1;
        if (extractCountInDecision === 1 && mutateTarget) {
          const updated = seedFacts(mutateTarget.sharedRoot, pid, [
            {
              key: 'depMutated',
              statement: 'Helper lemma H holds for all synthetic n >= 1.',
              proof: 'Proof of helper lemma H.',
              external_refs: [{ title: 'Post-review synthetic reference' }],
            },
          ]);
          readdedId = updated.depMutated;
        }
      }
      return res;
    },
  });

  try {
    const { branch, task, newIds, prepared } = await prepareRefinedCandidate(ws, projectId);
    mutateTarget = { sharedRoot: ws.sharedRoot };
    armed = true;

    let caught = null;
    await assert.rejects(
      () => ws.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      }),
      (err) => {
        caught = err;
        return err?.code === 'REFINEMENT_REVIEW_STALE';
      },
    );

    assert.equal(extractCountInDecision, 2);
    assert.equal(readdedId, newIds.dep, 're-adding identical math with new external_refs preserves Fact ID');
    assert.deepEqual(caught.details?.changedFactIds, [newIds.dep], 'stale error must identify the exact changed fact');
    assert.equal(caught.details?.expectedContentHash, prepared.candidateReview.candidateContentHash);
    assert.notEqual(caught.details?.actualContentHash, prepared.candidateReview.candidateContentHash);
    assert.equal((await ws.proofArtifacts.list({ projectId, refreshValidity: false })).artifacts.length, 1);
    assert.equal((await ws.proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'review_ready');

    // Refresh review snapshot (no Verifier re-run) and re-confirm -> publishes exact matched hash!
    armed = false;
    const refreshed = await ws.proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [newIds.candRoot],
      targetStatement: 'Target theorem T holds for all synthetic n >= 1.',
      concludingFactId: newIds.candRoot,
      commentary: 'Refreshed after external_refs update.',
    });
    const merged = await ws.proofRefinement.applyUserDecision({
      projectId,
      taskId: task.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: refreshed.reviewId,
      expectedReviewDigest: refreshed.reviewDigest,
    });
    assert.equal(merged.artifact.contentHash, refreshed.candidateReview.candidateContentHash);
    assert.equal(merged.task.status, 'merged');
  } finally {
    await ws.cleanup();
  }
});

test('Wave 5B A2a (save_alternative): rejects post-review external_refs mutation with changedFactIds while allowing unchanged goal_proof -> independent_result conversion', async () => {
  // Part 1: independent_result base with post-review external_refs drift -> REFINEMENT_REVIEW_STALE
  {
    const projectId = 'proj-a2a-alt-diverge';
    let armed = false;
    let extractCountInDecision = 0;
    let mutateTarget = null;
    let readdedId = null;

    const ws = await setupWorkspace(projectId, [
      { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original long proof of T.' },
    ], {
      wrapCallCore: (raw) => async (pid, op, args) => {
        const res = await raw(pid, op, args);
        if (armed && op === 'proof_artifact_extract') {
          extractCountInDecision += 1;
          if (extractCountInDecision === 1 && mutateTarget) {
            const updated = seedFacts(mutateTarget.sharedRoot, pid, [
              {
                key: 'depMutated',
                statement: 'Helper lemma H holds for all synthetic n >= 1.',
                proof: 'Proof of helper lemma H.',
                external_refs: [{ title: 'Post-review alternative reference' }],
              },
            ]);
            readdedId = updated.depMutated;
          }
        }
        return res;
      },
    });

    try {
      const { baseArtifact, task, newIds, prepared } = await prepareRefinedCandidate(ws, projectId);
      mutateTarget = { sharedRoot: ws.sharedRoot };
      armed = true;

      let caught = null;
      await assert.rejects(
        () => ws.proofRefinement.applyUserDecision({
          projectId,
          taskId: task.taskId,
          decision: 'save_alternative',
          confirmed: true,
          expectedReviewId: prepared.reviewId,
          expectedReviewDigest: prepared.reviewDigest,
        }),
        (err) => {
          caught = err;
          return err?.code === 'REFINEMENT_REVIEW_STALE';
        },
      );

      assert.equal(extractCountInDecision, 2);
      assert.equal(readdedId, newIds.dep);
      assert.deepEqual(caught.details?.changedFactIds, [newIds.dep]);
      const listed = await ws.proofArtifacts.list({ projectId, refreshValidity: false });
      assert.equal(listed.artifacts.length, 1);
      assert.equal(listed.artifacts[0].artifactId, baseArtifact.artifactId);
      assert.equal((await ws.proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'review_ready');
    } finally {
      await ws.cleanup();
    }
  }

  // Part 2: unchanged goal_proof saved as independent_result alternative succeeds cleanly
  {
    const projectId = 'proj-a2a-alt-kind-conv';
    const ws = await setupWorkspace(projectId, [
      { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original goal proof of T.' },
    ], {
      state: 'completed',
      completionFactKeys: ['baseRoot'],
    });
    try {
      const { baseArtifact, task, prepared } = await prepareRefinedCandidate(ws, projectId, {
        artifactKind: 'goal_proof',
        targetStatement: 'Target theorem T holds for all synthetic n >= 1.',
      });
      const saved = await ws.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'save_alternative',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      });
      assert.equal(saved.artifact.artifactKind, 'independent_result');
      assert.equal(saved.task.status, 'saved_alternative');
      assert.equal(saved.branch.status, 'open');
      assert.equal(saved.canonicalArtifactId, baseArtifact.artifactId);
    } finally {
      await ws.cleanup();
    }
  }
});

test('Phase 2.4 A2a (merge_promote with verifierCoverageAttestation): post-review non-concluding external_refs mutation rejected as REFINEMENT_REVIEW_STALE', async () => {
  const projectId = 'proj-a2a-attested-reject';
  let armed = false;
  let extractCountInDecision = 0;
  let mutateTarget = null;
  let readdedId = null;
  let verifierCalls = 0;

  const ws = await setupWorkspace(projectId, [
    { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original goal proof of T.' },
  ], {
    state: 'completed',
    completionFactKeys: ['baseRoot'],
    verifyGoalCoverage: async () => {
      verifierCalls += 1;
      return {
        verdict: 'correct',
        verifierSessionId: 'verifier-sess-a2a-1',
        summary: 'Synthetic verifier confirmed concluding fact covers target theorem T.',
      };
    },
    wrapCallCore: (raw) => async (pid, op, args) => {
      const res = await raw(pid, op, args);
      if (armed && op === 'proof_artifact_extract') {
        extractCountInDecision += 1;
        if (extractCountInDecision === 1 && mutateTarget) {
          // Mutate NON-concluding predecessor external_refs so concludingFactSha256 stays valid,
          // isolating proofArtifacts.extract's expectedContentHash check.
          const updated = seedFacts(mutateTarget.sharedRoot, pid, [
            {
              key: 'depMutated',
              statement: 'Helper lemma H holds for all synthetic n >= 1.',
              proof: 'Proof of helper lemma H.',
              external_refs: [{ title: 'Post-review attested predecessor reference' }],
            },
          ]);
          readdedId = updated.depMutated;
        }
      }
      return res;
    },
  });

  try {
    const { task, newIds, prepared } = await prepareRefinedCandidate(ws, projectId, {
      artifactKind: 'goal_proof',
      targetStatement: 'Target theorem T holds for all synthetic n >= 1.',
      candidateSpecs: [
        {
          key: 'dep',
          statement: 'Helper lemma H holds for all synthetic n >= 1.',
          proof: 'Proof of helper lemma H.',
        },
        {
          key: 'candRoot',
          preds: ['dep'],
          // Slightly rephrased concluding statement (not in completionFactIds) triggers verifyGoalCoverage
          statement: 'For every synthetic integer n >= 1, target theorem T holds cleanly.',
          proof: 'Refined goal proof of T from helper lemma H.',
        },
      ],
    });
    assert.equal(verifierCalls, 1, 'goal_proof refinement with rephrased concluding fact should invoke verifyGoalCoverage');
    assert.equal(prepared.candidateReview.hasVerifierCoverageAttestation, true);

    mutateTarget = { sharedRoot: ws.sharedRoot };
    armed = true;

    await assert.rejects(
      () => ws.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      }),
      (err) => err?.code === 'REFINEMENT_REVIEW_STALE',
    );

    assert.equal(extractCountInDecision, 2);
    assert.equal(readdedId, newIds.dep);

    const listed = await ws.proofArtifacts.list({ projectId, refreshValidity: false });
    assert.equal(listed.artifacts.length, 1, 'no new artifact should be published when expectedContentHash fails');
    const taskAfter = await ws.proofRefinement.getTask({ projectId, taskId: task.taskId });
    assert.equal(taskAfter.task.status, 'review_ready');
  } finally {
    await ws.cleanup();
  }
});

// ============================================================================
// Phase 2.4 — A2b Baselines: Failure Injection Across Commit Steps & Restart Retry
// ============================================================================

for (const decision of ['merge_promote', 'save_alternative']) {
  test(`Phase 2.4 A2b FP1 (${decision}): failure before proof-artifacts/index.json commit rolls back orphan artifact and retries cleanly after restart`, async () => {
    const projectId = `proj-a2b-fp1-${decision.replace(/_/g, '-')}`;
    let extractCalls = 0;
    let guardCalls = 0;
    let filesBeforeSaveIndex = 0;
    let artDir = null;

    const ws = await setupWorkspace(projectId, [
      { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original proof of T.' },
    ], {
      wrapProofArtifacts: (raw) => ({
        ...raw,
        extract: async (input) => {
          extractCalls += 1;
          if (extractCalls === 2) {
            return raw.extract(input, () => {
              guardCalls += 1;
              // Guard #1 runs before atomicWriteJson(artFile); guard #2 runs right after
              // artFile is written and right before saveIndex(index.json) -> fs.unlink(artFile).
              if (guardCalls === 2) {
                filesBeforeSaveIndex = fsSync.readdirSync(artDir).filter((f) => f.endsWith('.json')).length;
                const err = new Error('Injected FP1 failure before proof-artifacts index commit');
                err.code = 'INJECTED_FP1';
                throw err;
              }
            });
          }
          return raw.extract(input);
        },
      }),
    });
    artDir = path.join(ws.dataDir, 'proof-artifacts', projectId, 'artifacts');

    try {
      const { baseArtifact, branch, task, prepared } = await prepareRefinedCandidate(ws, projectId);
      await assert.rejects(
        () => ws.proofRefinement.applyUserDecision({
          projectId,
          taskId: task.taskId,
          decision,
          confirmed: true,
          expectedReviewId: prepared.reviewId,
          expectedReviewDigest: prepared.reviewDigest,
        }),
        (err) => err?.code === 'INJECTED_FP1',
      );
      assert.equal(guardCalls, 2, 'guard must fire both before artFile write and before saveIndex');
      assert.equal(filesBeforeSaveIndex, 2, 'new artifact file must exist on disk before saveIndex fails');

      // Verify clean rollback on disk: only base artifact exists, orphan file unlinked, 0 discovery reviews, task still review_ready
      assert.equal((await listJsonFiles(artDir)).length, 1, 'orphan artifact file must be unlinked on FP1 failure');
      const artIdx = await readJson(path.join(ws.dataDir, 'proof-artifacts', projectId, 'index.json'));
      assert.deepEqual(Object.keys(artIdx.artifacts), [baseArtifact.artifactId]);
      assert.equal((await ws.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 0);
      assert.equal((await ws.proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'review_ready');
      assert.equal((await ws.proofRefinement.getBranch({ projectId, branchId: branch.branchId })).branch.status, 'open');

      // Simulate restart with fresh services and retry the exact same decision
      const restarted = ws.makeServices();
      const retried = await restarted.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision,
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      });

      const listedAfter = await restarted.proofArtifacts.list({ projectId, refreshValidity: false });
      assert.equal(listedAfter.artifacts.length, 2, 'clean retry after FP1 produces exactly 1 new artifact');
      assert.equal((await restarted.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 1);
      assert.equal(retried.task.status, decision === 'merge_promote' ? 'merged' : 'saved_alternative');
      assert.equal(retried.branch.status, decision === 'merge_promote' ? 'merged' : 'open');
    } finally {
      await ws.cleanup();
    }
  });
}

test('Wave 5A A2b FP2 (save_alternative): failure during Discovery Review write after index commit recovers idempotently without duplicating artifact', async () => {
  const projectId = 'proj-a2b-fp2-alt';
  let extractCalls = 0;
  let blockerPath = null;

  const ws = await setupWorkspace(projectId, [
    { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original proof of T.' },
  ], {
    wrapProofArtifacts: (raw) => ({
      ...raw,
      extract: async (input) => {
        extractCalls += 1;
        const result = await raw.extract(input);
        if (extractCalls === 2) {
          // Proof artifact index already committed; block discovery-reviews dir creation with a regular file
          await fs.writeFile(blockerPath, 'fp2-blocker', 'utf8');
        }
        return result;
      },
    }),
  });
  blockerPath = path.join(ws.dataDir, 'proof-refinement', projectId, 'discovery-reviews');

  try {
    const { baseArtifact, task, prepared } = await prepareRefinedCandidate(ws, projectId);
    await assert.rejects(
      () => ws.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'save_alternative',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      }),
      (err) => err?.code === 'REFINEMENT_UNSAFE_PATH',
    );

    const listedMid = await ws.proofArtifacts.list({ projectId, refreshValidity: false });
    assert.equal(listedMid.artifacts.length, 2);
    const committedAlt = listedMid.artifacts.find((a) => a.artifactId !== baseArtifact.artifactId);
    assert.equal((await ws.proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'review_ready');

    await fs.unlink(blockerPath);
    const restarted = ws.makeServices();
    const retried = await restarted.proofRefinement.applyUserDecision({
      projectId,
      taskId: task.taskId,
      decision: 'save_alternative',
      confirmed: true,
      expectedReviewId: prepared.reviewId,
      expectedReviewDigest: prepared.reviewDigest,
    });

    const listedAfter = await restarted.proofArtifacts.list({ projectId, refreshValidity: false });
    assert.equal(listedAfter.artifacts.length, 2, 'idempotent retry must NOT duplicate alternative artifact');
    assert.equal(retried.artifact.artifactId, committedAlt.artifactId);
    assert.equal(retried.task.status, 'saved_alternative');
    assert.equal(retried.branch.status, 'open');
    assert.equal((await restarted.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 1);
  } finally {
    await ws.cleanup();
  }
});

test('Wave 5A A2b FP2 (merge_promote): failure during Discovery Review write recovers idempotently without REFINEMENT_BASELINE_CONFLICT and preserves subsequent pointer changes', async () => {
  const projectId = 'proj-a2b-fp2-merge';
  let extractCalls = 0;
  let blockerPath = null;

  const ws = await setupWorkspace(projectId, [
    { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original proof of T.' },
  ], {
    wrapProofArtifacts: (raw) => ({
      ...raw,
      extract: async (input) => {
        extractCalls += 1;
        const result = await raw.extract(input);
        if (extractCalls === 2) {
          await fs.writeFile(blockerPath, 'fp2-blocker', 'utf8');
        }
        return result;
      },
    }),
  });
  blockerPath = path.join(ws.dataDir, 'proof-refinement', projectId, 'discovery-reviews');

  try {
    const { baseArtifact, branch, task, prepared } = await prepareRefinedCandidate(ws, projectId);
    await assert.rejects(
      () => ws.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      }),
      (err) => err?.code === 'REFINEMENT_UNSAFE_PATH',
    );

    const listedMid = await ws.proofArtifacts.list({ projectId, refreshValidity: false });
    assert.equal(listedMid.artifacts.length, 2);
    const mergedArt = listedMid.artifacts.find((a) => a.artifactId !== baseArtifact.artifactId);
    assert.equal(mergedArt.isFamilyCurrent, true, 'family head already switched on disk');

    // Simulate a subsequent family pointer restore back to baseArtifact before retry.
    await ws.proofArtifacts.restore({ projectId, artifactId: baseArtifact.artifactId, target: 'family' });

    await fs.unlink(blockerPath);
    const restarted = ws.makeServices();
    const retried = await restarted.proofRefinement.applyUserDecision({
      projectId,
      taskId: task.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: prepared.reviewId,
      expectedReviewDigest: prepared.reviewDigest,
    });

    assert.equal(retried.artifact.artifactId, mergedArt.artifactId);
    assert.equal(retried.task.status, 'merged');
    assert.equal(retried.branch.status, 'merged');
    assert.equal((await restarted.proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'merged');
    assert.equal((await restarted.proofRefinement.getBranch({ projectId, branchId: branch.branchId })).branch.status, 'merged');
    assert.equal((await restarted.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 1);

    // Subsequent pointer change (restore back to baseArtifact) must NOT be overwritten by retry!
    const listedAfter = await restarted.proofArtifacts.list({ projectId, refreshValidity: false });
    assert.equal(listedAfter.artifacts.length, 2);
    const baseAfter = listedAfter.artifacts.find((a) => a.artifactId === baseArtifact.artifactId);
    assert.equal(baseAfter.isFamilyCurrent, true, 'retry must preserve subsequent family head pointer');
  } finally {
    await ws.cleanup();
  }
});

test('Wave 5A A2b FP3 (saveTask failure after Discovery Review write): both merge_promote and save_alternative reuse existing discovery review and converge without duplicates', async () => {
  // 3a: merge_promote
  {
    const projectId = 'proj-a2b-fp3-merge';
    let tasksDir = null;
    const ws = await setupWorkspace(projectId, [
      { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original proof of T.' },
    ], {
      onDiscoveryReviewCreated: async () => {
        await fs.chmod(tasksDir, 0o500);
      },
    });
    tasksDir = path.join(ws.dataDir, 'proof-refinement', projectId, 'tasks');

    try {
      const { branch, task, prepared } = await prepareRefinedCandidate(ws, projectId);
      await assert.rejects(
        () => ws.proofRefinement.applyUserDecision({
          projectId,
          taskId: task.taskId,
          decision: 'merge_promote',
          confirmed: true,
          expectedReviewId: prepared.reviewId,
          expectedReviewDigest: prepared.reviewDigest,
        }),
        (err) => err?.code === 'EACCES',
      );
      await fs.chmod(tasksDir, 0o700);

      const drDir = path.join(ws.dataDir, 'proof-refinement', projectId, 'discovery-reviews');
      const drFilesBefore = await listJsonFiles(drDir);
      assert.equal(drFilesBefore.length, 1, 'discovery review JSON file already persisted on disk');
      assert.equal((await ws.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 0, 'index.json not updated yet');

      const restarted = ws.makeServices({ customOnDiscoveryReviewCreated: null });
      const retried = await restarted.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      });

      assert.equal(retried.task.status, 'merged');
      assert.equal(retried.branch.status, 'merged');
      assert.equal((await restarted.proofArtifacts.list({ projectId, refreshValidity: false })).artifacts.length, 2);
      assert.deepEqual(await listJsonFiles(drDir), drFilesBefore, 'retry must reuse the existing discovery review file on disk');
      assert.equal((await restarted.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 1);
      assert.equal((await restarted.proofRefinement.getBranch({ projectId, branchId: branch.branchId })).branch.status, 'merged');
    } finally {
      await fs.chmod(tasksDir, 0o700).catch(() => {});
      await ws.cleanup();
    }
  }

  // 3b: save_alternative
  {
    const projectId = 'proj-a2b-fp3-alt';
    let tasksDir = null;
    const ws = await setupWorkspace(projectId, [
      { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original proof of T.' },
    ], {
      onDiscoveryReviewCreated: async () => {
        await fs.chmod(tasksDir, 0o500);
      },
    });
    tasksDir = path.join(ws.dataDir, 'proof-refinement', projectId, 'tasks');

    try {
      const { task, prepared } = await prepareRefinedCandidate(ws, projectId);
      await assert.rejects(
        () => ws.proofRefinement.applyUserDecision({
          projectId,
          taskId: task.taskId,
          decision: 'save_alternative',
          confirmed: true,
          expectedReviewId: prepared.reviewId,
          expectedReviewDigest: prepared.reviewDigest,
        }),
        (err) => err?.code === 'EACCES',
      );
      await fs.chmod(tasksDir, 0o700);

      const drDir = path.join(ws.dataDir, 'proof-refinement', projectId, 'discovery-reviews');
      const drFilesBefore = await listJsonFiles(drDir);
      assert.equal(drFilesBefore.length, 1, 'discovery review JSON file already persisted on disk');

      const restarted = ws.makeServices({ customOnDiscoveryReviewCreated: null });
      const retried = await restarted.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'save_alternative',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      });
      assert.equal(retried.task.status, 'saved_alternative');
      assert.equal(retried.branch.status, 'open');
      assert.equal((await restarted.proofArtifacts.list({ projectId, refreshValidity: false })).artifacts.length, 2);
      assert.deepEqual(await listJsonFiles(drDir), drFilesBefore, 'retry must reuse the existing discovery review file on disk');
      assert.equal((await restarted.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 1);
    } finally {
      await fs.chmod(tasksDir, 0o700).catch(() => {});
      await ws.cleanup();
    }
  }
});

test('Wave 5A A2b FP4 (saveBranch failure), FP5 (saveIndex failure), replay idempotence, and non-reuse across different decisions/snapshots', async () => {
  // FP4: saveTask succeeds, saveBranch fails on merge_promote
  {
    const projectId = 'proj-a2b-fp4-merge';
    let branchesDir = null;
    const ws = await setupWorkspace(projectId, [
      { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original proof of T.' },
    ], {
      onDiscoveryReviewCreated: async () => {
        await fs.chmod(branchesDir, 0o500);
      },
    });
    branchesDir = path.join(ws.dataDir, 'proof-refinement', projectId, 'branches');

    try {
      const { branch, task, prepared } = await prepareRefinedCandidate(ws, projectId);
      await assert.rejects(
        () => ws.proofRefinement.applyUserDecision({
          projectId,
          taskId: task.taskId,
          decision: 'merge_promote',
          confirmed: true,
          expectedReviewId: prepared.reviewId,
          expectedReviewDigest: prepared.reviewDigest,
        }),
        (err) => err?.code === 'EACCES',
      );
      await fs.chmod(branchesDir, 0o700);

      assert.equal((await ws.proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'merged');
      assert.equal((await ws.proofRefinement.getBranch({ projectId, branchId: branch.branchId })).branch.status, 'open');

      const restarted = ws.makeServices({ customOnDiscoveryReviewCreated: null });

      // Different decision or different snapshot digest MUST NOT reuse the merge_promote receipt!
      await assert.rejects(
        () => restarted.proofRefinement.applyUserDecision({
          projectId,
          taskId: task.taskId,
          decision: 'save_alternative',
          confirmed: true,
          expectedReviewId: prepared.reviewId,
          expectedReviewDigest: prepared.reviewDigest,
        }),
        (err) => err?.code === 'REFINEMENT_REVIEW_REQUIRED',
      );
      await assert.rejects(
        () => restarted.proofRefinement.applyUserDecision({
          projectId,
          taskId: task.taskId,
          decision: 'merge_promote',
          confirmed: true,
          expectedReviewId: prepared.reviewId,
          expectedReviewDigest: '0'.repeat(64),
        }),
        (err) => err?.code === 'REFINEMENT_REVIEW_REQUIRED',
      );

      // Exact same decision & snapshot converges branch + index cleanly
      const retried = await restarted.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      });
      assert.equal(retried.task.status, 'merged');
      assert.equal(retried.branch.status, 'merged');
      assert.equal((await restarted.proofRefinement.getBranch({ projectId, branchId: branch.branchId })).branch.status, 'merged');
      const rawIdx = await readJson(path.join(ws.dataDir, 'proof-refinement', projectId, 'index.json'));
      assert.equal(rawIdx.tasks[task.taskId].status, 'merged');
      assert.equal(rawIdx.branches[branch.branchId].status, 'merged');

      // Replaying an already-settled identical decision is a pure idempotent no-op
      const historyLenBefore = retried.task.statusHistory.length;
      const replayed = await restarted.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      });
      assert.equal(replayed.artifact.artifactId, retried.artifact.artifactId);
      assert.equal(replayed.task.statusHistory.length, historyLenBefore);
      assert.equal((await restarted.proofArtifacts.list({ projectId, refreshValidity: false })).artifacts.length, 2);
      assert.equal((await restarted.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 1);
    } finally {
      await fs.chmod(branchesDir, 0o700).catch(() => {});
      await ws.cleanup();
    }
  }

  // FP5: saveIndex fails after saveTask (+ saveBranch for merge_promote)
  for (const decision of ['merge_promote', 'save_alternative']) {
    const projectId = `proj-a2b-fp5-${decision.replace(/_/g, '-')}`;
    let projDir = null;
    const ws = await setupWorkspace(projectId, [
      { key: 'baseRoot', statement: 'Target theorem T holds for all synthetic n >= 1.', proof: 'Original proof of T.' },
    ], {
      onDiscoveryReviewCreated: async () => {
        await fs.chmod(projDir, 0o500);
      },
    });
    projDir = path.join(ws.dataDir, 'proof-refinement', projectId);

    try {
      const { branch, task, prepared } = await prepareRefinedCandidate(ws, projectId);
      await assert.rejects(
        () => ws.proofRefinement.applyUserDecision({
          projectId,
          taskId: task.taskId,
          decision,
          confirmed: true,
          expectedReviewId: prepared.reviewId,
          expectedReviewDigest: prepared.reviewDigest,
        }),
        (err) => err?.code === 'EACCES',
      );
      await fs.chmod(projDir, 0o700);

      const rawIdxBefore = await readJson(path.join(projDir, 'index.json'));
      assert.equal(rawIdxBefore.tasks[task.taskId].status, 'review_ready', 'index.json still lags behind saved task file');

      const restarted = ws.makeServices({ customOnDiscoveryReviewCreated: null });
      const retried = await restarted.proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision,
        confirmed: true,
        expectedReviewId: prepared.reviewId,
        expectedReviewDigest: prepared.reviewDigest,
      });

      const expectedTaskStatus = decision === 'merge_promote' ? 'merged' : 'saved_alternative';
      const expectedBranchStatus = decision === 'merge_promote' ? 'merged' : 'open';
      assert.equal(retried.task.status, expectedTaskStatus);
      assert.equal(retried.branch.status, expectedBranchStatus);
      const rawIdxAfter = await readJson(path.join(projDir, 'index.json'));
      assert.equal(rawIdxAfter.tasks[task.taskId].status, expectedTaskStatus);
      assert.equal(rawIdxAfter.branches[branch.branchId].status, expectedBranchStatus);
      assert.equal((await restarted.proofArtifacts.list({ projectId, refreshValidity: false })).artifacts.length, 2);
      assert.equal((await restarted.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 1);
    } finally {
      await fs.chmod(projDir, 0o700).catch(() => {});
      await ws.cleanup();
    }
  }
});
