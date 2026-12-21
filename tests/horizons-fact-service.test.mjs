import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { normalizeProjectCoreArguments } from '../packages/hana-math/project-core-access.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { checkEvidence } from '../packages/hana-math/horizons/evidence.mjs';
import { readHorizon } from '../packages/hana-math/horizons/tools.mjs';
import { PROJECT_CORE_OPERATIONS, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { fixture } from './helpers/project-service-fixture.mjs';

const exec = promisify(execFile);
const operation = 'proof_fact_evidence';
const policy = { requireProvenance: true };
const factId = '0123456789abcdef', projectId = 'project-source';

test('only trusted project Core accepts a full factId, without path, policy or role selectors', async t => {
  assert.ok(PROJECT_CORE_OPERATIONS.includes(operation));
  assert.deepEqual(normalizeProjectCoreArguments(operation, { factId }), { factId });
  for (const args of [{}, { fact_id: factId }, { factId: 'abc' }, { factId: [factId] }, { factId, projectId },
    { factId, path: '/private' }, { factId, policy }, { factId, role: 'main' }]) {
    assert.throws(() => normalizeProjectCoreArguments(operation, args), { code: 'PROJECT_CORE_INVALID_INPUT' });
  }
  const runtime = createResearchRuntime({}, { taskId: 'synthetic-task' });
  t.after(() => runtime.dispose());
  for (const role of ['main', 'worker', 'verifier']) {
    const binding = { projectId, role, author: 'synthetic', runId: `control-${randomUUID()}` };
    await assert.rejects(runtime.call(binding, operation, { factId }), { code: 'RESEARCH_RUNTIME_INVALID_REQUEST', phase: 'validation' });
  }
});

test('reject malformed or mismatched evidence before validity; map Core errors without propagating paths', async t => {
  const pred = 'a'.repeat(16), sha256 = 'b'.repeat(64);
  const closureFactIds = [pred, factId], factDigests = { [pred]: 'c'.repeat(64), [factId]: sha256 };
  const dto = { projectId, factId, statement: 'A', predecessors: [pred], sha256, pruned: false, proofManifest: { closureFactIds, factDigests } };
  let result, failure;
  const svc = createProofArtifactService({ dataDir: import.meta.dirname,
    resolveProjectState: async () => ({ exists: true, lifecycle: 'active' }),
    callCore: async (id, op, args) => {
      assert.equal(id, projectId);
      assert.equal(op, operation);
      assert.deepEqual(args, { factId });
      if (failure) throw { coreError: { code: failure, message: '/private/path' } };
      return result;
    },
  });
  t.after(() => svc.dispose());
  await assert.rejects(svc.factEvidence({ projectId, factId, policy }), { code: 'PROOF_ARTIFACT_INVALID_INPUT' });
  for (const patch of [{ projectId: 'other' }, { factId: pred }, { statement: ' ' }, { pruned: 'false' },
    { path: '/private/path' }, { sha256: factDigests[pred] }, { predecessors: [factId] }, { predecessors: ['d'.repeat(16)] },
    { predecessors: [] }, { predecessors: [pred, pred] }, { proofManifest: null },
    { proofManifest: { closureFactIds, factDigests, path: '/private/path' } },
    { proofManifest: { closureFactIds: [pred, pred, factId], factDigests } },
    { proofManifest: { closureFactIds: [pred], factDigests: { [pred]: sha256 } } },
    { proofManifest: { closureFactIds, factDigests: { [factId]: sha256 } } },
    { proofManifest: { closureFactIds, factDigests: { ...factDigests, [pred]: 'bad' } } },
    { proofManifest: { closureFactIds, factDigests: { ...factDigests, extra: sha256 } } }]) {
    result = { ...dto, ...patch };
    await assert.rejects(svc.factEvidence({ projectId, factId }, policy), { code: 'PROOF_ARTIFACT_CORE_INVALID' });
  }
  for (const [coreCode, code] of Object.entries({ invalid_fact: 'PROOF_FACT_INVALID', seed_invalidated: 'PROOF_SEED_INVALIDATED',
    fact_revoked: 'PROOF_FACT_REVOKED', fact_missing: 'PROOF_FACT_MISSING', fact_tampered: 'PROOF_FACT_TAMPERED' })) {
    failure = coreCode;
    await assert.rejects(svc.factEvidence({ projectId, factId }), err => err.code === code && !err.message.includes('/private'));
  }
});

async function dispatch(dataDir, context, op, args, verification) {
  const request = { schemaVersion: 1, requestId: randomUUID(), context, operation: op, arguments: args, verification };
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.research import dispatch
print(json.dumps(dispatch(Path(sys.argv[1]), json.loads(sys.argv[2]))))`;
  const { stdout } = await exec(process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12', ['-B', '-c', script, dataDir, JSON.stringify(request)], {
    env: { ...process.env, PYTHONPATH: path.resolve(import.meta.dirname, '../engine/src') }, timeout: 15000,
  });
  const envelope = JSON.parse(stdout);
  if (!envelope.ok) throw Object.assign(new Error(envelope.error.message), { coreError: envelope.error });
  return envelope.result;
}

async function realCore(t) {
  const f = await fixture(t, { createCore: () => ({
    call: (binding, op, args) => dispatch(f.dataDir, binding, op, args),
    dispose: async () => ({ confirmed: true }),
  }) });
  const main = (id, op, args) => dispatch(f.dataDir, { projectId: id, runId: `control-${randomUUID()}`, role: 'main', author: 'saved-main' }, op, args);
  const worker = id => ({ projectId: id, runId: 'run-horizons', role: 'worker', author: 'worker-1', workerId: 'worker-1' });
  async function submit(id, statement, predecessors = []) {
    const proof = predecessors.length ? 'Adding one to a nonnegative number gives a positive number.'
      : 'The product of two real numbers of the same sign is nonnegative.';
    const args = { statement, proof, predecessors, glossary_introduces: {}, intuition: 'Synthetic fact.', external_refs: [] };
    const { candidateDigest, predecessorDigests } = await dispatch(f.dataDir, worker(id), 'prepare_submission', args);
    const result = await dispatch(f.dataDir, worker(id), 'fact_submit', args, {
      candidateDigest, predecessorDigests, verifierSessionId: 'verifier-horizons',
      report: { verdict: 'correct', verification_report: { summary: 'Valid.', critical_errors: [], gaps: [] }, repair_hints: '' },
    });
    assert.equal(result.accepted, true);
    return result.fact_id;
  }
  async function project(id, lifecycle = 'active', derivedFrom) {
    const dir = path.join(f.dataDir, 'research/projects', id);
    await fs.mkdir(dir, { recursive: true });
    const supersededByProjectId = lifecycle === 'superseded' ? 'project-next' : null;
    await fs.writeFile(path.join(dir, 'project.json'), JSON.stringify({ projectId: id, schemaVersion: 2, collaboration: 'objective', researchers: [], lifecycle, supersededByProjectId, derivedFrom }));
  }
  const svc = f.service.proofArtifacts;
  const extract = async (id, root) => (await svc.extract({ projectId: id, rootFactIds: [root], artifactKind: 'independent_result', targetStatement: 'Synthetic result.' })).artifact;
  return { svc, main, submit, project, extract, dataDir: f.dataDir, worker, calls: f.calls };
}

test('real Core: a target alone is not covered and an alternative proof survives revocation', async t => {
  const { project, svc, submit, extract, main } = await realCore(t);
  await project(projectId);
  const statement = 'Every real square is nonnegative.';
  const next = 'Every real square plus one is positive.';
  const base = await submit(projectId, statement), root = await submit(projectId, next, [base]);
  const full = await extract(projectId, root), alternative = await extract(projectId, base);
  const pin = ({ artifactId, contentHash }, factId) => ({ projectId, artifactId, contentHash, factId });
  const entry = { claims: [
    { statement: next, proofs: [pin(full, root)] },
    { statement, proofs: [pin(full, base), pin(alternative, base)] },
    { statement: full.targetStatement, proofs: [pin(full, root)] },
  ] };
  const before = structuredClone(entry), reads = [];
  const read = () => checkEvidence({ get(input, policy) { reads.push(input.artifactId); return svc.get(input, policy); } }, entry);
  const first = await read();
  assert.deepEqual(first.claims.map(c => c.status), ['verified', 'verified', 'unverified']);
  assert.deepEqual(first.claims.map(c => c.proofs.map(p => p.validity)), [['valid'], ['valid', 'valid'], ['not_covered']]);
  await main(projectId, 'fact_revoke', { fact_id: root, reason: 'private reason' });
  const updated = await read();
  assert.deepEqual(updated.claims.map(c => c.status), ['needs_review', 'verified', 'unverified']);
  assert.deepEqual(updated.claims[1].proofs.map(p => p.validity), ['invalid', 'valid']);
  assert.doesNotMatch(JSON.stringify(updated), /private/);
  assert.deepEqual(entry, before);
  assert.deepEqual(reads, [full.artifactId, alternative.artifactId, full.artifactId, alternative.artifactId]);
});

test('real Core: strict reads check both artifact contents and committed hash before live validity', async t => {
  const { svc, submit, project, extract, dataDir, calls } = await realCore(t);
  await project(projectId);
  const root = await submit(projectId, 'Every real square is nonnegative.');
  const { artifactId } = await extract(projectId, root);
  const ref = { projectId, artifactId };
  assert.equal((await svc.get(ref, policy)).artifact.currentValidity.status, 'valid');
  const before = calls.factories.length;
  const dir = path.join(dataDir, 'proof-artifacts', projectId);
  const file = path.join(dir, 'artifacts', `${artifactId}.json`);
  const original = await fs.readFile(file, 'utf8');
  const altered = JSON.parse(original);
  altered.facts[0].proof = 'Different proof text.';
  await fs.writeFile(file, JSON.stringify(altered));
  await assert.rejects(svc.get(ref, policy), { code: 'PROOF_ARTIFACT_INTEGRITY' });
  assert.equal((await svc.get({ ...ref, refreshValidity: false })).artifact.facts[0].proof, altered.facts[0].proof);
  await fs.writeFile(file, original);
  const indexFile = path.join(dir, 'index.json');
  const index = JSON.parse(await fs.readFile(indexFile, 'utf8'));
  index.artifacts[artifactId].contentHash = '0'.repeat(64);
  await fs.writeFile(indexFile, JSON.stringify(index));
  await assert.rejects(svc.get(ref, policy), { code: 'PROOF_ARTIFACT_INTEGRITY' });
  assert.equal(calls.factories.length, before);
});

test('real Core: a superseded project keeps pruned evidence read-only until its dependency is revoked', async t => {
  const { svc, main, submit, project, extract, dataDir, worker } = await realCore(t);
  await project(projectId);
  const pred = await submit(projectId, 'Every real square is nonnegative.');
  const root = await submit(projectId, 'Every real square plus one is positive.', [pred]);
  const ref = { projectId, factId: root };
  await assert.rejects(dispatch(dataDir, worker(projectId), operation, { factId: root }), err => err.coreError?.code === 'forbidden');
  const { artifactId, proofManifest } = await extract(projectId, root);
  const active = await svc.factEvidence(ref, policy);
  assert.equal(active.pruned, false);
  assert.equal(active.currentValidity.status, 'valid');
  await main(projectId, 'fact_prune', { fact_ids: [root], reason: 'Archived before succession.' });
  await project(projectId, 'superseded');
  const { currentValidity, ...archived } = await svc.factEvidence(ref, policy);
  assert.equal(currentValidity.status, 'valid');
  assert.deepEqual(archived, { ...ref, statement: 'Every real square plus one is positive.', predecessors: [pred], pruned: true, sha256: active.sha256,
    proofManifest: { closureFactIds: [pred, root], factDigests: proofManifest.factDigests } });
  const readArtifact = async () => (await svc.get({ projectId, artifactId }, policy)).artifact.currentValidity;
  assert.equal((await readArtifact()).status, 'valid');
  const graph = path.join(dataDir, 'context/projects', projectId, 'shared/fact_graph');
  await fs.access(path.join(graph, '_pruned', `${root}.md`));
  await assert.rejects(fs.access(path.join(graph, 'facts', `${root}.md`)), { code: 'ENOENT' });
  await main(projectId, 'fact_revoke', { fact_id: pred, reason: 'Synthetic correction.' });
  await assert.rejects(svc.factEvidence(ref, policy), { code: 'PROOF_FACT_REVOKED' });
  assert.deepEqual((await readArtifact()).revokedFactIds, [pred]);
  await project(projectId, 'staging');
  for (const id of [projectId, 'project-missing']) {
    await assert.rejects(svc.factEvidence({ projectId: id, factId: root }), { code: 'PROJECT_NOT_FOUND' });
    await assert.rejects(svc.get({ projectId: id, artifactId }, policy), { code: 'PROJECT_NOT_FOUND' });
  }
  assert.equal((await svc.get({ projectId, artifactId })).artifact.currentValidity.status, 'invalid');
});

test('20–21: a second closure cannot move a pin; a missed revocation affects only the dependent claim across two projects', async t => {
  const { svc, main, submit, project, extract, dataDir } = await realCore(t);
  const second = 'project-second';
  await project(projectId);
  await project(second);
  const first = 'Every real square is nonnegative.', next = 'Every real square plus one is positive.';
  const a = await submit(projectId, first), b = await submit(second, first);
  const root = await submit(second, next, [b]);
  const { artifactId, contentHash } = await extract(second, root);
  const archive = createHorizonArchive({ dataDir });
  const actor = { role: 'director', agentId: 'director' };
  const { aspirationId } = await archive.write(actor, { action: 'create', kind: 'aspiration', idempotencyKey: 'two-sources',
    body: `${first}\n${next}`, claims: [
      { statement: first, proofs: [{ projectId, factId: a }, { projectId: second, factId: b }] },
      { statement: next, proofs: [{ projectId: second, factId: root, artifactId, contentHash }] },
    ] });
  const read = () => readHorizon({ archive, proofArtifacts: svc }, actor, { action: 'get', aspirationId });
  const initial = await read();
  assert.deepEqual(initial.claims.map(c => c.status), ['verified', 'verified']);
  const replacement = await extract(second, b);
  assert.ok(!replacement.proofManifest.closureFactIds.includes(root));
  assert.deepEqual((await read()).claims, initial.claims);
  await main(second, 'fact_revoke', { fact_id: b, reason: 'No broadcast in this fixture.' });
  const result = await read();
  assert.deepEqual(result.claims.map(c => c.status), ['verified', 'needs_review']);
  assert.deepEqual(result.claims[0].proofs.map(p => p.validity), ['valid', 'invalid']);
  assert.equal(result.claims[1].proofs[0].contentHash, contentHash);
  assert.equal(result.version, 1);
});

test('real Core: Fact and Artifact reads follow seed provenance across projects and reject local invalidation', async t => {
  const { svc, main, submit, project, extract } = await realCore(t);
  const child = 'project-derived';
  await project(projectId);
  const seed = await submit(projectId, 'Every real square is nonnegative.');
  const source = await extract(projectId, seed);
  const origin = { sourceProjectId: projectId, sourceArtifactId: source.artifactId, sourceContentHash: source.contentHash };
  await project(child, 'active', { ...origin, mode: 'derive_new_goal', createdAt: 1 });
  await main(child, 'seed_mount_closure', {
    ...origin,
    rootFactIds: [seed], facts: source.facts.map(f => ({
      factId: f.factId, sourceContentSha256: f.sha256, problemId: f.problemId, author: f.author,
      predecessors: f.predecessors, statement: f.statement, proof: f.proof, intuition: f.intuition,
      glossaryIntroduces: f.glossaryIntroduces, externalRefs: f.externalRefs,
    })),
  });
  const root = await submit(child, 'Every real square plus one is positive.', [seed]);
  const { artifactId } = await extract(child, root);
  const fact = () => svc.factEvidence({ projectId: child, factId: root }, policy);
  const artifact = async () => (await svc.get({ projectId: child, artifactId }, policy)).artifact.currentValidity;
  assert.equal((await fact()).currentValidity.status, 'valid');
  assert.equal((await artifact()).status, 'valid');
  await main(projectId, 'fact_revoke', { fact_id: seed, reason: 'Source correction.' });
  const validity = (await fact()).currentValidity;
  assert.equal(validity.status, 'invalid');
  assert.deepEqual(validity.upstreamRevokedFactIds, [seed]);
  assert.equal((await artifact()).status, 'invalid');
  await main(child, 'seed_invalidate', { factId: seed, reason: 'Local correction.' });
  await assert.rejects(fact(), { code: 'PROOF_SEED_INVALIDATED' });
});
