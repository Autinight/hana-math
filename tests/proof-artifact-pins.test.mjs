import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { computeProofDiff } from '../packages/hana-math/proof-refinement-diff.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { buildProofArtifactZip } from '../packages/hana-math/proof-artifact-export.mjs';
import { engineSource, proofCoreCaller, proofPython, readProofZip } from './helpers/proof-core-fixture.mjs';

const projectId = 'project-proof-pins';
async function workspace(t) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-proof-pins-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const shared = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  const versions = JSON.parse(execFileSync(proofPython, ['-B', '-c', `
import json, sys
from pathlib import Path
from test_proof_artifact import seed_proof_versions
print(json.dumps(seed_proof_versions(Path(sys.argv[1]), sys.argv[2])))
`, shared, projectId], {
    env: { ...process.env, PYTHONPATH: [engineSource, path.resolve(engineSource, '../tests')].join(path.delimiter) },
    encoding: 'utf8',
  }));
  const callCore = proofCoreCaller(dataDir, 'control-pin');
  const proofArtifacts = createProofArtifactService({ dataDir, callCore,
    resolveProjectState: async () => ({ exists: true, state: 'paused' }),
  });
  t.after(() => proofArtifacts.dispose());
  return { ...versions, dataDir, callCore, proofArtifacts,
    extract: () => proofArtifacts.extract({ projectId, artifactKind: 'independent_result',
      rootFactIds: [versions.root.fact_id], targetStatement: 'Theorem' }),
    select: ({ fact_id: factId, proof_id: proofId }) => callCore(projectId, 'objective_fact_graph',
      { action: 'switch_proof', factId, proofId }),
    revoke: ({ fact_id: factId, proof_id: proofId }) => callCore(projectId, 'objective_fact_revoke',
      { action: 'revoke_proof', factId, proofId, reason: 'Synthetic invalid proof.' }),
  };
}

test('creation recovery uses the persisted selection even when the project switched before scaffolding', async t => {
  const env = await workspace(t);
  const { dataDir, callCore: readCore, root, second } = env;
  const store = createContextStore(dataDir);
  const paperStore = createPaperStore({ dataDir, store: { ...store, async write(name, ...args) {
    await store.write(name, ...args);
    if (name.endsWith('/paper.json')) throw Object.assign(new Error('Interrupted'), { simulateProcessCrash: true });
  } } });
  const args = { sources: [{ projectId, headlineFactIds: [root.fact_id] }], autoDraft: false, idempotencyKey: 'pin-retry' };
  const first = createPaperService({ dataDir }, { readCore, paperStore });
  await assert.rejects(first.create(args), { simulateProcessCrash: true });
  await first.dispose();
  await env.select(second);
  const retry = createPaperService({ dataDir }, { readCore });
  t.after(() => retry.dispose());
  const recovered = await retry.create(args);
  assert.equal(recovered.recoveredFromCrash, true);
  const ledger = await retry.store.readJson(recovered.paperId, 'REFERENCE_LEDGER.json');
  assert.deepEqual(ledger.entries.map(entry => entry.key), ['first', 'root']);
});

test('paper creation, reopening, source tools and ledger use the same pinned proofs on both routes', async t => {
  const env = await workspace(t);
  const { first, second, root, alternative, proofArtifacts } = env;
  const { artifact } = await env.extract();
  const open = () => createPaperService({ dataDir: env.dataDir }, { readCore: env.callCore, proofArtifacts });
  const paper = open();
  const sources = [{ projectId, headlineFactIds: [root.fact_id] }, { projectId, artifactId: artifact.artifactId }];
  const created = [];
  for (const source of sources) created.push(await paper.create({ sources: [source], autoDraft: false }));
  await paper.dispose();
  await env.select(second);
  const reopened = open();
  t.after(() => reopened.dispose());
  const newer = await reopened.create({ sources: [sources[0]], autoDraft: false });
  await env.select(alternative);
  for (const { paperId } of created) {
    const { sources } = await reopened.store.readPaperMeta(paperId);
    const reader = reopened.sourceReader;
    const init = await reader.initializeFromSources(sources);
    assert.deepEqual(init.skeleton.nodes.map(n => n.proofId), [first.proof_id, root.proof_id]);
    assert.deepEqual(init.referenceLedger.entries.map(e => e.key), ['first', 'root']);
    assert.equal((await reader.verifyHeadlineFacts(sources)).valid, true);
    const ctx = { sessionPath: `/synthetic/${paperId}` };
    reopened.bindings.register({ ...ctx, paperId, roleId: 'paper-editor', activeVersion: 'v1' });
    const read = args => reopened.toolHandlers.paper_source_graph(args, ctx);
    const single = await read({ action: 'get', factId: first.fact_id });
    assert.equal(single.fact.markdown, artifact.facts[0].rawMarkdown);
    const batch = await read({ action: 'batch_get', factIds: [root.fact_id, first.fact_id] });
    assert.deepEqual(batch.facts.map(f => f.markdown), [artifact.facts[1].rawMarkdown, artifact.facts[0].rawMarkdown]);
    await assert.rejects(read({ action: 'get', projectId: 'other', factId: first.fact_id }), { code: 'PAPER_QUERY_PROJECT_FORBIDDEN' });
  }
  const revoked = await env.revoke(first);
  assert.deepEqual(revoked.revokedFactIds, []);
  const { affectedPapers } = await reopened.scanRevocationImpact({ projectId, ...revoked });
  assert.deepEqual(affectedPapers.map(p => p.paperId).sort(), created.map(p => p.paperId).sort());
  assert.deepEqual(await reopened.store.readRevocationAlerts(newer.paperId), []);
  const [directAlert] = await reopened.store.readRevocationAlerts(created[0].paperId);
  assert.deepEqual(directAlert.revokedProofs, { [first.fact_id]: first.proof_id });
  assert.deepEqual(directAlert.affectedHeadlineFactIds, []);
  for (const { paperId } of created) {
    const { sources } = await reopened.store.readPaperMeta(paperId);
    const validity = await reopened.sourceReader.verifyHeadlineFacts(sources);
    assert.equal(validity.valid, false);
    assert.deepEqual(validity.invalid[0].revokedProofs, { [first.fact_id]: first.proof_id });
    const historical = await reopened.sourceReader.computeClosure(sources, { allowInvalidPinned: true });
    assert.equal(historical.nodes[0].markdown, artifact.facts[0].rawMarkdown);
  }
});

test('a proof rewrite with the same premises is neither retained nor a dependency rewire', async t => {
  const env = await workspace(t);
  const { artifact: baseArtifact } = await env.extract();
  await env.select(env.second);
  const { artifact: candidateExtracted } = await env.extract();
  const diff = computeProofDiff({ baseArtifact, candidateExtracted });
  assert.deepEqual(diff.structural.retained.map(f => f.factId), [env.root.fact_id]);
  assert.equal(diff.metrics.rewiredCount, 0);
  assert.equal(diff.metrics.rewrittenCount, 1);
  assert.equal(diff.structural.rewritten[0].oldProofId, env.first.proof_id);
  assert.equal(diff.structural.rewritten[0].newProofId, env.second.proof_id);
  assert.equal(diff.graphOverlay.nodes.find(n => n.factId === env.first.fact_id).diffRole, 'rewritten');
  const noIds = record => ({ ...record, facts: record.facts.map(({ proofId, ...f }) => f),
    proofManifest: { closureFactIds: record.proofManifest.closureFactIds } });
  assert.equal(computeProofDiff({ baseArtifact: noIds(baseArtifact), candidateExtracted: noIds(candidateExtracted) })
    .structural.rewritten[0].factId, env.first.fact_id);
});

test('versioned artifacts restore and export the old closure; revoking its proof blocks only that version', async t => {
  const env = await workspace(t);
  const { proofArtifacts, first, second, alternative } = env;
  const { artifact } = await env.extract();
  const pin = { projectId, artifactId: artifact.artifactId };
  const before = artifact.facts.find(f => f.factId === first.fact_id);
  assert.equal(before.proofId, first.proof_id);
  await env.select(second);
  await env.select(alternative);
  const { artifact: next } = await env.extract();
  assert.deepEqual(next.proofManifest.closureFactIds, [alternative.fact_id]);
  const restored = await proofArtifacts.restore({ ...pin, target: 'canonical' });
  assert.equal(restored.canonicalArtifactId, pin.artifactId);
  await env.revoke(first);
  const { artifact: historical } = await proofArtifacts.get(pin);
  assert.equal(historical.currentValidity.status, 'invalid');
  assert.deepEqual(historical.currentValidity.revokedProofs, { [first.fact_id]: first.proof_id });
  assert.equal(historical.contentHash, artifact.contentHash);
  const files = readProofZip(buildProofArtifactZip(historical).zipBytes, pin.artifactId);
  assert.equal(files[`facts/${first.fact_id}.md`], before.rawMarkdown);
  assert.equal(JSON.parse(files['MANIFEST.json']).validityAtExport.status, 'invalid');
  await assert.rejects(proofArtifacts.restore(pin), { code: 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID' });
  assert.equal((await proofArtifacts.get({ projectId, artifactId: next.artifactId })).artifact.currentValidity.status, 'valid');
  const file = path.join(env.dataDir, 'proof-artifacts', projectId, 'artifacts', `${pin.artifactId}.json`);
  const record = JSON.parse(await fs.readFile(file, 'utf8'));
  record.facts[0].rawMarkdown += 'Forgery';
  await fs.writeFile(file, JSON.stringify(record));
  await assert.rejects(proofArtifacts.get(pin), { code: 'PROOF_ARTIFACT_INTEGRITY' });
});
