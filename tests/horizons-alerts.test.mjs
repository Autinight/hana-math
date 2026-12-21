import { objectiveProjects } from './helpers/horizons-projects.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonAlerts } from '../packages/hana-math/horizons/alerts.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { checkEvidence } from '../packages/hana-math/horizons/evidence.mjs';

const user = { role: 'user' };
const projectId = 'project-one', other = 'project-two';
const director = { role: 'director', agentId: 'private-director', revision: 4 };
const direct = { projectId, factId: '1'.repeat(16) }, dependency = 'e'.repeat(16);
const pinned = { projectId, factId: '2'.repeat(16), artifactId: 'pa-0123456789ab', contentHash: 'c'.repeat(64) };
const alt = { projectId: other, factId: direct.factId };
const claim = (statement, ...proofs) => ({ statement, proofs });
const empty = { items: [], total: 0 };

async function fixture(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'horizons-alerts-'));
  await objectiveProjects(dataDir, projectId, other);
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const archive = createHorizonArchive({ dataDir }), gets = [], lookups = [];
  const reopen = () => createHorizonAlerts({ dataDir, archive: { read(actor, input) {
    gets.push(input);
    return archive.read(actor, input);
  } } });
  const alerts = reopen();
  const snapshot = () => readFile(path.join(dataDir, 'horizons', 'alerts.json'), 'utf8');
  let seq = 0;
  const write = input => archive.write(director, { idempotencyKey: `key-${++seq}`, ...input });
  async function create(claims, kind = 'inspiration') {
    const body = 'private-body ' + claims.map(c => c.statement).join('\n');
    const receipt = await write({ action: 'create', kind, body, claims });
    return { [`${kind}Id`]: receipt[`${kind}Id`] };
  }
  const sources = new Map();
  function set(ref, statement, validity = { status: 'valid' }, closure = [ref.factId]) {
    const { factId } = ref, sha256 = 'a'.repeat(64);
    const fact = { factId, statement, sha256 };
    sources.set(`${ref.projectId}:${ref.artifactId ?? factId}`, { ...ref, ...fact, facts: [fact], currentValidity: validity,
      proofManifest: { closureFactIds: closure, factDigests: { [factId]: sha256 } } });
  }
  function lookup(ref) {
    lookups.push(ref);
    return sources.get(`${ref.projectId}:${ref.artifactId ?? ref.factId}`);
  }
  const service = { factEvidence: lookup, get: ref => ({ artifact: lookup(ref) }) };
  async function inspect(id, actor = user) {
    const raw = await archive.read(actor, { action: 'get', ...id }), dependencies = [];
    const entry = await checkEvidence(service, raw, (index, proof, closureFactIds) => {
      dependencies.push({ index, proof, closureFactIds });
    });
    return { entry, dependencies };
  }
  async function observe(id, actor = user) {
    const { entry, dependencies } = await inspect(id, actor);
    await alerts.observe(actor, entry, dependencies);
    return entry;
  }
  return { dataDir, archive, alerts, reopen, snapshot, write, create, set, inspect, observe, gets, lookups };
}

test('only formerly live evidence alerts; fresh observations merge, recover and survive restart without payloads', async t => {
  const { create, set, observe, alerts, inspect, reopen, snapshot, gets, lookups } = await fixture(t);
  const id = await create([claim('private-P', direct, direct), claim('private-Q', pinned), claim('private-R')]);
  await observe(id);
  assert.deepEqual(await alerts.list(user), empty);
  set(direct, 'private-P');
  set(pinned, 'private-Q');
  await observe(id);
  set(direct, 'private-P', { status: 'invalid', revokedFactIds: [direct.factId], reason: 'private-reason' });
  set({ ...pinned, contentHash: '0'.repeat(64) }, 'private-Q');
  await observe(id);
  await observe(id);
  const reads = lookups.length;
  const base = { kind: 'inspiration', id: id.inspirationId, version: 1, projectId };
  assert.deepEqual(await reopen().list(user), { total: 2, items: [
    { ...base, claimIndex: 0, cause: 'revoked', factId: direct.factId },
    { ...base, claimIndex: 1, cause: 'mismatch', factId: pinned.factId },
  ] });
  assert.deepEqual(gets, [{ action: 'get', ...id }]);
  assert.equal(lookups.length, reads);
  set(pinned, 'private-Q');
  const { entry, dependencies } = await inspect(id);
  for (const proof of entry.claims[0].proofs) proof.cause = 'private-token';
  dependencies[0].closureFactIds.push('private-payload');
  await alerts.observe(user, entry, dependencies);
  assert.equal((await alerts.list(user)).items[0].cause, 'invalid');
  assert.doesNotMatch(await snapshot(), /private|contentHash|statement|body|sha256/);
  set(direct, 'private-P');
  await observe(id);
  assert.deepEqual(await alerts.list(user), empty);
});

test('broadcast uses only verified project-scoped closures and pins, flags potential impact and never writes sources', async t => {
  const { create, observe, set, alerts, archive, snapshot, gets, lookups } = await fixture(t);
  const id = await create([claim('P', direct), claim('Q', pinned), claim('R', alt), claim('uncovered', direct)], 'aspiration');
  set(direct, 'P', undefined, [direct.factId, dependency]);
  set(pinned, 'Q');
  set(alt, 'R', undefined, [alt.factId, dependency]);
  await observe(id);
  const read = () => archive.read(user, { action: 'get', ...id });
  const before = await read(), reads = lookups.length;
  const event = { projectId, revokedFactIds: [dependency, dependency], reason: 'private-reason',
    affectedArtifacts: [{ artifactId: pinned.artifactId, other: 'private-metadata' }] };
  await alerts.revoked(event);
  const first = await snapshot();
  await alerts.revoked(event);
  assert.equal(await snapshot(), first);
  assert.doesNotMatch(first, /private/);
  assert.deepEqual(gets, []);
  assert.deepEqual(await read(), before);
  const result = await alerts.list(director);
  assert.equal(lookups.length, reads);
  assert.deepEqual(result.items.map(i => [i.kind, i.claimIndex, i.factId, i.cause]), [
    ['aspiration', 0, direct.factId, 'needs_review'], ['aspiration', 1, pinned.factId, 'needs_review'],
  ]);
  set(direct, 'P', { status: 'invalid', missingFactIds: [dependency] });
  await observe(id);
  await alerts.revoked({ projectId, revokedFactIds: [dependency] });
  assert.deepEqual((await alerts.list(user)).items.map(i => i.cause), ['missing']);
});

test('alternative full proofs and a complete conjunction prevent false alarms until the remaining support changes', async t => {
  const { create, observe, set, alerts, archive } = await fixture(t);
  const extra = { projectId, factId: '3'.repeat(16) };
  const id = await create([claim('P', direct, alt), claim('(P) ∧ (Q)', direct, pinned, extra)]);
  set(direct, 'P');
  set(alt, 'P');
  set(pinned, 'Q');
  set(extra, '(P) ∧ (Q)');
  await observe(id);
  await alerts.revoked({ projectId, revokedFactIds: [extra.factId] });
  assert.deepEqual(await alerts.list(user), empty);
  const offline = await checkEvidence({}, await archive.read(director, { action: 'get', ...id }));
  assert.ok(offline.claims.every(c => c.proofs.every(p => p.validity === 'source_unavailable')));
  await alerts.observe(director, offline, []);
  assert.deepEqual(await alerts.list(user), empty);
  set(extra, 'no longer covered');
  set(alt, 'P', { status: 'invalid' });
  assert.deepEqual((await observe(id)).claims.map(c => c.status), ['verified', 'verified']);
  assert.deepEqual(await alerts.list(user), empty);
  set(direct, 'P', { status: 'invalid' });
  assert.deepEqual((await observe(id)).claims.map(c => c.status), ['needs_review', 'partially_verified']);
  const { items } = await alerts.list(user);
  assert.deepEqual(items.map(i => [i.claimIndex, i.projectId, i.cause]), [
    [0, projectId, 'invalid'], [0, other, 'invalid'], [1, projectId, 'invalid'], [1, projectId, 'not_covered'],
  ]);
});

test('unavailability stays with the observing reader and binding, independent of the other reader’s recheck', async t => {
  const { create, observe, set, alerts, snapshot } = await fixture(t);
  const id = await create([claim('private-P', direct)]);
  set(direct, 'private-P');
  await observe(id);
  await observe(id, director);
  const operator = { role: 'operator', agentId: 'session-' + 'a'.repeat(24) };
  const other = { role: 'operator', agentId: 'session-' + 'b'.repeat(24) };
  await observe(id, operator);
  set(direct, 'private-P', { status: 'source_unavailable', upstreamUnavailableFactIds: [dependency] });
  await observe(id, director);
  await observe(id, operator);
  set(direct, 'private-P');
  await observe(id);
  await observe(id, other);
  assert.equal((await alerts.list(director)).items[0].cause, 'upstream_unavailable');
  assert.equal((await alerts.list(operator)).items[0].cause, 'upstream_unavailable');
  for (const actor of [user, other, { ...director, revision: 5 }, { ...director, agentId: 'next' }]) {
    assert.deepEqual(await alerts.list(actor), empty);
  }
  set(direct, 'private-P', { status: 'source_unavailable' });
  await observe(id);
  set(direct, 'private-P');
  await observe(id, director);
  assert.deepEqual(await alerts.list(director), empty);
  assert.equal((await alerts.list(user)).items[0].cause, 'source_unavailable');
  assert.doesNotMatch(await snapshot(), /private|project-two/);
});

test('list checks versions and live relationships before pagination; stale details cannot roll back the index', async t => {
  const { create, write, observe, inspect, set, alerts } = await fixture(t);
  const claims = [claim('P', direct), claim('Q')];
  const id = await create(claims), hidden = await create([claim('P', alt)]);
  set(direct, 'P');
  set(alt, 'P');
  await observe(id);
  const stale = await inspect(id);
  await observe(hidden);
  await alerts.revoked({ projectId, revokedFactIds: [direct.factId] });
  await alerts.revoked({ projectId: other, revokedFactIds: [alt.factId] });
  const candidate = sources => write({ action: 'candidate', body: 'private-candidate', reason: 'compare', sourceInspirationIds: sources });
  const visible = await candidate([id.inspirationId]);
  const restricted = await candidate([id.inspirationId, hidden.inspirationId]);
  const annotate = claimIndexes => write({ action: 'annotate', ...id, expectedVersion: 1, type: 'assessment', body: 'private-note', claimIndexes });
  const note = await annotate([0]);
  await annotate([1]);
  await annotate([]);
  const first = await alerts.list(director, { limit: 1 });
  assert.equal(first.total, 2);
  assert.equal(first.items[0].projectId, other);
  assert.deepEqual(first.items[0].candidateGoalIds, [restricted.candidateGoalId]);
  const second = await alerts.list(director, { offset: 1, limit: 1 });
  assert.deepEqual(second, await alerts.list(user, { offset: 1, limit: 1 }));
  assert.deepEqual(second.items[0].annotationIds, [note.annotationId]);
  assert.doesNotMatch(JSON.stringify(second.items), /private|project-two/);
  assert.equal(second.total, 2);
  assert.deepEqual(second.items[0].candidateGoalIds, [visible.candidateGoalId, restricted.candidateGoalId]);
  await write({ action: 'revise', ...id, expectedVersion: 1, body: 'P Q', reason: 'revision', claims });
  assert.deepEqual((await alerts.list(director)).items, first.items);
  await observe(id);
  await alerts.revoked({ projectId, revokedFactIds: [direct.factId] });
  await alerts.observe(user, stale.entry, stale.dependencies);
  const latest = await alerts.list(director);
  assert.equal(latest.items[0].version, 2);
  assert.equal(latest.items[0].annotationIds, undefined);
});

test('serialized writers, final guard, bounded pagination and damaged snapshot fail closed', async t => {
  const { create, set, inspect, alerts, snapshot, reopen, dataDir } = await fixture(t);
  const ids = await Promise.all([create([claim('P', direct)]), create([claim('P', direct)])]);
  set(direct, 'P');
  const checks = await Promise.all(ids.map(id => inspect(id)));
  await Promise.all([...checks.map(({ entry, dependencies }) => reopen().observe(user, entry, dependencies)),
    alerts.revoked({ projectId, revokedFactIds: [direct.factId] })]);
  assert.equal((await alerts.list(user)).total, 2);
  const before = await snapshot();
  const denied = { code: 'HORIZONS_DENIED' };
  await assert.rejects(alerts.observe(user, checks[0].entry, checks[0].dependencies, () => false), denied);
  assert.equal(await snapshot(), before);
  await assert.rejects(alerts.list(director, {}, async () => { throw new Error('private'); }), denied);
  await assert.rejects(alerts.list({ role: 'main', projectId }), denied);
  for (const input of [{ offset: -1 }, { limit: 0 }, { limit: 101 }, { limit: 1.2 }]) {
    await assert.rejects(alerts.list(user, input), { code: 'HORIZONS_INVALID_INPUT' });
  }
  await writeFile(path.join(dataDir, 'horizons', 'alerts.json'), 'broken');
  await assert.rejects(alerts.revoked({ projectId, revokedFactIds: [dependency] }), { code: 'HORIZONS_CORRUPT' });
  assert.equal(await snapshot(), 'broken');
});

test('Wave 5D A8: alerts.list opens archive snapshot once per call while preserving pagination, version, and corrupt-archive checks', async t => {
  const { create, set, observe, archive, dataDir } = await fixture(t);
  set(direct, 'P');
  const ids = [];
  for (let i = 0; i < 6; i++) {
    const id = await create([claim('P', direct)]);
    ids.push(id);
    await observe(id);
  }
  set(direct, 'P', { status: 'invalid', revokedFactIds: [direct.factId], reason: 'revoked' });
  for (const id of ids) await observe(id);

  let snapshotOpens = 0;
  let singleReads = 0;
  const countedArchive = {
    read(actor, input) { singleReads += 1; return archive.read(actor, input); },
    openSnapshot(actor) { snapshotOpens += 1; return archive.openSnapshot(actor); },
  };
  const pooledAlerts = createHorizonAlerts({ dataDir, archive: countedArchive });

  const page = await pooledAlerts.list(user, { offset: 0, limit: 2 });
  assert.equal(page.total, 6);
  assert.equal(page.items.length, 2);
  assert.equal(snapshotOpens, 1, 'alerts.list must load archive snapshot exactly once across all pending records');
  assert.equal(singleReads, 0, 'alerts.list must not fall back to per-record archive.read when openSnapshot is available');

  // Corrupt archive.json must still fail closed on the next alerts.list call (no cross-request cache!)
  await writeFile(path.join(dataDir, 'horizons', 'archive.json'), '{corrupt');
  await assert.rejects(pooledAlerts.list(user, { offset: 0, limit: 2 }), { code: 'HORIZONS_CORRUPT' });
});
