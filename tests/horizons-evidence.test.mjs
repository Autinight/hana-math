import assert from 'node:assert/strict';
import test from 'node:test';
import { checkEvidence } from '../packages/hana-math/horizons/evidence.mjs';

const projectId = 'project-evidence', artifactId = 'pa-0123456789ab', contentHash = 'c'.repeat(64);
const factId = '0123456789abcdef', statement = '若 x > 0，则 x² > 0。';
const ref = { projectId, artifactId, contentHash, factId };
const fact = { factId, statement, sha256: 'd'.repeat(64), proof: 'private proof' };
const root = { factId: 'abcdef0123456789', statement: '若 x > 0，则 x⁴ > 0。', sha256: 'e'.repeat(64) };
const claim = (statement, ...proofs) => ({ statement, proofs });
const detail = (...claims) => ({ body: claims.map(c => c.statement).join('\n'), claims });

function snapshot(facts = [fact]) {
  return {
    projectId, artifactId, contentHash, facts, currentValidity: { status: 'valid' },
    proofManifest: { closureFactIds: facts.map(f => f.factId), factDigests: Object.fromEntries(facts.map(f => [f.factId, f.sha256])) },
  };
}

test('no claims means no reads, including history; no references means unverified', async () => {
  const calls = [];
  const service = { get: args => calls.push(args) };
  const history = [detail(claim(statement, ref))];
  for (const entry of [{ history }, { history, claims: [] }]) assert.equal(await checkEvidence(service, entry), entry);
  const entry = { ...detail(claim(statement)), history };
  assert.deepEqual(await checkEvidence(service, entry), { ...entry, claims: [{ statement, proofs: [], status: 'unverified' }] });
  assert.deepEqual(calls, []);
});

test('one live read per project and artifact, but pins and statements are checked separately', async () => {
  const calls = [];
  const other = { ...ref, projectId: 'another-project' };
  const service = { get(args) {
    calls.push(args);
    return { artifact: { ...snapshot(), projectId: args.projectId } };
  } };
  const entry = detail(claim(statement, { ...ref, contentHash: 'a'.repeat(64) }, ref, other),
    claim('x² > 0。', ref), claim(`${statement} `, ref), claim(statement.normalize('NFKC'), ref));
  const { claims } = await checkEvidence(service, entry);
  assert.deepEqual(calls, [projectId, other.projectId].map(projectId => ({ projectId, artifactId, refreshValidity: true })));
  assert.deepEqual(claims[0].proofs.map(p => p.validity), ['mismatch', 'valid', 'valid']);
  assert.deepEqual(claims.map(c => c.status), ['verified', 'unverified', 'unverified', 'unverified']);
});

test('missing, inconsistent or malformed evidence cannot verify or expose service details', async () => {
  async function expect(artifact, validity, pin = ref) {
    const service = { get: async () => ({ artifact, permissions: { private: true } }) };
    const entry = detail(claim(statement, pin));
    assert.deepEqual(await checkEvidence(service, entry), { ...entry, claims: [
      { statement, status: validity === 'not_covered' ? 'unverified' : 'needs_review', proofs: [{ ...pin, validity }] },
    ] });
  }
  const base = snapshot();
  await expect(undefined, 'source_unavailable');
  for (const status of [undefined, 'source_unavailable', '/private/project']) {
    await expect({ ...base, currentValidity: { status, reason: 'private' } }, 'source_unavailable');
  }
  await expect({ ...base, currentValidity: { status: 'valid', sourceAvailable: false } }, 'source_unavailable');
  await expect({ ...base, projectId: 'private-project' }, 'mismatch');
  await expect({ ...base, artifactId: 'pa-ffffff000000' }, 'mismatch');
  for (const hash of [contentHash.toUpperCase(), contentHash.slice(1)]) {
    await expect({ ...base, contentHash: hash }, 'mismatch', { ...ref, contentHash: hash });
  }
  const short = factId.slice(0, 8);
  await expect(snapshot([{ ...fact, factId: short }]), 'not_covered', { ...ref, factId: short });
  await expect({ ...base, proofManifest: undefined }, 'not_covered');
  await expect({ ...base, proofManifest: { ...base.proofManifest, closureFactIds: [] } }, 'not_covered');
  for (const factDigests of [undefined, {}, Object.create(base.proofManifest.factDigests)]) {
    await expect({ ...base, proofManifest: { ...base.proofManifest, factDigests } }, 'mismatch');
  }
  await expect({ ...base, facts: [] }, 'not_covered');
  await expect({ ...base, facts: [fact, { ...fact, statement: 'private' }] }, 'not_covered');
  await expect({ ...base, facts: [{ ...fact, sha256: root.sha256 }] }, 'mismatch');
  await expect(snapshot([{ ...fact, sha256: undefined }]), 'mismatch');
});

test('only an explicit conjunction or an exact negation can be partially proved or refuted', async () => {
  const direct = { projectId, factId };
  let calls = 0, denied = false;
  const factEvidence = async (args, policy) => {
    assert.deepEqual(args, direct);
    assert.deepEqual(policy, { requireProvenance: true });
    calls++;
    if (denied) throw Object.assign(new Error('/private/path'), { code: 'PROOF_FACT_REVOKED' });
    return { ...direct, statement: 'P', sha256: fact.sha256, pruned: true, predecessors: [], currentValidity: { status: 'valid' },
      proofManifest: { closureFactIds: [factId], factDigests: { [factId]: fact.sha256 } } };
  };
  const service = { factEvidence, get: async () => ({ artifact: snapshot([{ ...fact, statement: '¬(R)' }]) }) };
  const item = detail(claim('P', direct), claim('(P) ∧ (Q)', direct), claim('P implies Q', direct), claim('R', ref), claim('R?', ref), claim('T'));
  const result = await checkEvidence(service, item);
  assert.equal(calls, 1);
  assert.deepEqual(result.claims.map(c => c.status), ['verified', 'partially_verified', 'unverified', 'refuted', 'unverified', 'unverified']);
  assert.equal(result.claims[1].proofs[0].scope, 'P');
  assert.equal(result.claims[1].proofs[0].pruned, true);
  denied = true;
  const next = await checkEvidence(service, item);
  assert.equal(next.claims[0].proofs[0].cause, 'revoked');
  assert.equal(next.claims[0].status, 'needs_review');
  assert.doesNotMatch(JSON.stringify(next), /private/);
  assert.equal(calls, 2);
});

test('full conjunct coverage, contradictory evidence and malformed negations are distinct', async () => {
  const facts = [fact, root, { ...fact, factId: '1'.repeat(16), statement: '¬(P)' },
    { ...root, factId: '2'.repeat(16), statement: '¬(P) ∨ (Q)' }];
  const service = { get: () => ({ artifact: snapshot([{ ...fact, statement: 'P' }, { ...root, statement: 'Q' }, ...facts.slice(2)]) }) };
  const [p, q, notP, malformed] = facts.map(({ factId }) => ({ ...ref, factId }));
  const result = await checkEvidence(service, detail(claim('(P) ∧ (Q)', p, q), claim('P', p, notP), claim('P) ∨ (Q', malformed)));
  assert.deepEqual(result.claims.map(c => c.status), ['verified', 'needs_review', 'unverified']);
  assert.deepEqual(result.claims[0].proofs.map(p => p.scope), ['P', 'Q']);
});

test('failed lookup is shared only for this detail and never returns raw errors', async () => {
  let calls = 0;
  const service = { async get() {
    if (++calls === 1) throw new Error('/private/other-project: denied');
    return { artifact: snapshot() };
  } };
  const entry = detail(claim(statement, ref), claim(root.statement, { ...ref, factId: root.factId }));
  assert.deepEqual(await checkEvidence(service, entry), { ...entry, claims: entry.claims.map(({ statement, proofs }) => ({
    statement, status: 'needs_review', proofs: [{ ...proofs[0], validity: 'source_unavailable' }],
  })) });
  assert.equal((await checkEvidence(service, entry)).claims[0].status, 'verified');
  assert.equal(calls, 2);
});
