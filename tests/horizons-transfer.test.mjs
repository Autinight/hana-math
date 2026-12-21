import { objectiveProjects } from './helpers/horizons-projects.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { checkEvidence } from '../packages/hana-math/horizons/evidence.mjs';
import { exportMarkdown, makeBackup, parseBackup } from '../packages/hana-math/horizons/transfer.mjs';

const a = 'project-a', b = 'project-b', c = 'project-c';
const user = { role: 'user' };
const director = { role: 'director', agentId: 'editor' };
const main = projectId => ({ role: 'main', agentId: 'owner', projectId });
const factId = '0123456789abcdef', artifactId = 'pa-0123456789ab', contentHash = 'b'.repeat(64);
const fact = { projectId: b, factId }, artifact = { projectId: a, factId, artifactId, contentHash };
const original = '  **观察**\r\n\r\n$$\\theta(r)$$\n';
const statement = '$x^2 ≥ 0$';
const invalid = { code: 'HORIZONS_INVALID_BACKUP' };
const checksum = state => createHash('sha256').update(JSON.stringify(state)).digest('hex');

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'horizons-transfer-'));
  await objectiveProjects(dataDir, 'project-a', 'project-b', 'project-c');
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const archive = createHorizonArchive({ dataDir });
  let key = 0;
  const write = (input, actor = director) => archive.write(actor, { ...input, idempotencyKey: `synthetic-${++key}` });
  const { nominationId } = await write({ action: 'nominate', body: original, source: '论文 §1', originGoalId: 'goal-1',
    reviewId: 'dr-0123456789ab', factIds: [factId] }, main(a));
  const { nominationId: correction } = await write({ action: 'nominate', body: '更正', correctsNominationId: nominationId }, main(a));
  await write({ action: 'review', nominationId, expectedVersion: 1, decision: 'Deferred', reason: '稍后' });
  const { inspirationId } = await write({ action: 'review', nominationId, expectedVersion: 2, decision: 'Accepted', reason: '保留' });
  await write({ action: 'revise', inspirationId, expectedVersion: 1, shared: true, reason: '推导', body: '旧主张', source: '引理 2',
    claims: [{ statement: '旧主张', proofs: [fact] }] });
  const { annotationId } = await write({ action: 'annotate', inspirationId, expectedVersion: 2, type: 'assessment', body: '独立意见', claimIndexes: [0] });
  const { aspirationId } = await write({ action: 'create', kind: 'aspiration', body: '野望原文', shared: true });
  const link = { action: 'link', inspirationId, aspirationId, note: '关联说明' };
  await write(link);
  await write({ ...link, action: 'unlink' });
  await write(link);
  const { candidateGoalId } = await write({ action: 'candidate', body: '问题原文', reason: '动机',
    sourceInspirationIds: [inspirationId], sourceAspirationIds: [aspirationId] });
  await write({ action: 'revise_candidate', candidateGoalId, expectedVersion: 1, status: 'deferred', body: '问题二版', reason: '调整' });
  await write({ action: 'annotate', candidateGoalId, expectedVersion: 2, type: 'reasoning', body: '试探' });
  const { nominationId: merged } = await write({ action: 'nominate', body: '另一种思路' }, main(c));
  await write({ action: 'review', nominationId: merged, decision: 'Merged', expectedVersion: 1,
    inspirationId, expectedInspirationVersion: 2, reason: '合并' });
  await write({ action: 'revise', inspirationId, expectedVersion: 3, body: `当前 ${statement}`, reason: '补证', shared: true,
    claims: [{ statement, proofs: [artifact] }] });
  await write({ action: 'annotate', inspirationId, expectedVersion: 4, type: 'investigation', body: '调查结果',
    source: '文献 3', scope: '1990–2020', claimIndexes: [0] });
  const { state } = JSON.parse(await fs.readFile(path.join(dataDir, 'horizons', 'archive.json'), 'utf8'));
  const get = id => archive.read(user, { action: 'get', ...id });
  return { state, get, inspirationId, aspirationId, nominationId, correction, merged, candidateGoalId, annotationId };
}

test('real snapshot round trip preserves exact text, reviews, corrections, annotations, links, candidates and receipts without aliasing', async t => {
  const { state, inspirationId, nominationId, correction, candidateGoalId } = await fixture(t);
  const backup = makeBackup(state);
  assert.deepEqual(backup, { format: 'hana-math-horizons', schemaVersion: 1, state, checksum: checksum(state) });
  assert.doesNotMatch(JSON.stringify(backup), /synthetic-|session|credential|handoff|private|validity/);
  const clean = parseBackup(JSON.parse(JSON.stringify(backup)));
  assert.deepEqual(clean, state);
  assert.equal(clean.records[correction].correctsNominationId, nominationId);
  assert.equal(clean.records[inspirationId].versions[0].body, original);
  assert.deepEqual(clean.records[inspirationId].projectIds, [a, b, c]);
  assert.deepEqual(clean.records[candidateGoalId].sourceInspirationIds, [inspirationId]);
  const detached = parseBackup(backup);
  backup.state.records[inspirationId].annotations[0].body = 'changed';
  assert.deepEqual(detached, state);
  assert.notEqual(state.records[inspirationId].annotations[0].body, 'changed');
});

test('only the exact envelope and checksum are accepted; corruption is not an empty archive', () => {
  const state = { records: {}, links: [], receipts: {} };
  const backup = makeBackup(state);
  assert.deepEqual(parseBackup(backup), state);
  for (const payload of [null, [], {}, 'not JSON', { ...backup, format: 'archive' }, { ...backup, schemaVersion: '1' },
    { ...backup, checksum: '0'.repeat(64) }, { ...backup, access: {} }, { ...backup, state: null },
    Object.assign(Object.create({ session: true }), backup), { ...backup, ['__proto__']: {} }]) {
    assert.throws(() => parseBackup(payload), invalid);
  }
});

// Recompute SHA independently: these failures must come from the schema and
// relationships, not the outer transport checksum.
function tamper(base, changes) {
  for (const change of changes) {
    const state = structuredClone(base);
    change(state.records, state);
    const payload = { format: 'hana-math-horizons', schemaVersion: 1, state, checksum: checksum(state) };
    assert.throws(() => parseBackup(payload), invalid, String(change));
    assert.throws(() => makeBackup(state), invalid, String(change));
  }
}

test('no extra data, prototype tricks, author spoofing, cached verdicts, malformed claims or oversized text', async t => {
  const { state, inspirationId: id } = await fixture(t);
  const row = r => r[id].versions[1], claim = r => row(r).claims[0], pin = r => r[id].versions.at(-1).claims[0].proofs[0];
  tamper(state, [
    (_, s) => { s.access = {}; }, (_, s) => { s.handoffs = []; }, (_, s) => { s.links[0].session = 'secret'; },
    r => { r.__proto__ = { access: true }; }, r => { r.constructor = {}; }, r => { r[id].privateNotes = []; },
    r => { r[id].versions.extra = 'secret'; }, r => { row(r).actor.callToken = 'secret'; }, r => { row(r).actor.role = 'user'; },
    r => { row(r).actor.role = 'operator'; }, r => { row(r).actor.agentId = '__proto__'; },
    r => { row(r).updatedAt = 'yesterday'; }, r => { row(r).reason = ' '; },
    r => { row(r).version = 4; }, r => { row(r).shared = 1; }, r => { row(r).body = '旧主张' + 'a'.repeat(65534); },
    r => { row(r).source = 'a'.repeat(4097); }, r => { row(r).status = 'verified'; }, r => { claim(r).status = 'verified'; },
    r => { claim(r).statement = '未写入正文'; }, r => { row(r).claims.push(claim(r)); }, r => { claim(r).proofs = Array(5).fill(fact); },
    r => { claim(r).proofs[0].validity = 'valid'; }, r => { claim(r).proofs[0].factId = 'abc'; }, r => { delete pin(r).contentHash; },
    r => { pin(r).contentHash = 'b'.repeat(63); }, r => { pin(r).artifactId = 'bad'; }, r => { pin(r).projectId = 'project-A'; },
    r => { Object.defineProperty(pin(r), 'hidden', { value: 'secret' }); }, r => { pin(r)[Symbol('extra')] = true; },
    r => { Object.defineProperty(pin(r), 'factId', { get: () => factId }); }, r => { delete row(r).claims[0]; },
  ]);
});

test('re-signed splices cannot weaken scope or detach a review, correction, link, candidate, annotation or receipt', async t => {
  const { state, inspirationId: id, aspirationId: other, nominationId: n, correction, merged, candidateGoalId: goal, annotationId } = await fixture(t);
  const note = r => r[id].annotations[1];
  const receipt = s => Object.values(s.receipts).find(x => x.receipt.status === 'Accepted').receipt;
  tamper(state, [
    r => { delete r[id].projectIds; }, r => { r[id].projectIds = []; }, r => { r[id].projectIds = [a, c]; },
    r => { r[id].projectIds = [a, b]; }, r => { r[n].projectIds = []; }, r => { r[goal].projectIds = [a]; },
    r => { r[id].versions[2].shared = true; }, r => { r[n].versions[0].shared = true; }, r => { r[goal].versions[0].shared = true; },
    r => { r[id].versions[2].nominationId = n; }, r => { delete r[id].versions[3].nominationId; },
    r => { r[n].versions[1].body = '改写'; }, r => { r[n].versions[2].inspirationVersion = 2; }, r => { r[n].factIds = ['x']; },
    r => {
      const agentId = 'session-' + 'a'.repeat(24);
      r[n].versions[2].actor = { role: 'operator', agentId };
      r[id].versions[0].actor = { role: 'director', agentId };
    },
    r => { r[correction].correctsNominationId = merged; }, r => { r[n].correctsNominationId = correction; },
    r => { r[correction].correctsNominationId = null; }, r => { delete r[merged]; }, r => { r[id].inspirationId = other; },
    r => { r[goal].sourceInspirationIds = [other]; }, r => { r[goal].sourceAspirationIds = ['aspiration-' + '0'.repeat(32)]; },
    r => { r[goal].versions[1].status = 'started'; }, (_, s) => { s.links.push(s.links[0]); }, (_, s) => { s.links[0].aspirationId = id; },
    r => { note(r).version = 3; }, r => { note(r).claimIndexes = [1]; }, r => { delete note(r).scope; }, r => { note(r).private = true; },
    r => { note(r).annotationId = annotationId; }, r => { note(r).actor.role = 'main'; }, r => { note(r).type = 'private'; },
    (_, s) => { s.receipts = {}; }, (_, s) => { receipt(s).inspirationVersion = 2; }, (_, s) => { receipt(s).credentials = 'secret'; },
    (_, s) => { Object.values(s.receipts)[0].hash = 'bad'; }, (_, s) => { s.receipts['1'.repeat(64)] = Object.values(s.receipts)[0]; },
  ]);
});

test('Markdown preserves versions and approved citations, never checked history, context, link bodies or private notes', async t => {
  const { get, inspirationId, aspirationId, nominationId, merged, candidateGoalId, annotationId } = await fixture(t);
  const sha256 = 'c'.repeat(64);
  const service = { get: async () => ({ artifact: { ...artifact, isCanonical: false, coversOriginalGoal: true,
    facts: [{ statement, factId, sha256 }], proofManifest: { closureFactIds: [factId], factDigests: { [factId]: sha256 } },
    currentValidity: { status: 'valid' } } }) };
  const entry = await checkEvidence(service, await get({ inspirationId }));
  assert.equal(entry.claims[0].status, 'verified');
  entry.history[1].claims[0].status = 'verified';
  Object.assign(entry.history[1].claims[0].proofs[0], { validity: 'valid', scope: 'SECRET', sha256 });
  Object.assign(entry, { context: 'SECRET', handoffs: ['SECRET'], privateNotes: 'SECRET', sourceLocations: ['SECRET'] });
  entry.claims[0].proofs[0].internal = 'SECRET';
  entry.actor.session = 'SECRET';
  entry.annotations[0].privateNotes = 'SECRET';
  entry.annotations.push({ ...entry.annotations[0], body: 'SECRET', private: true }, { type: 'private', body: 'SECRET' });
  const { filename, markdown } = exportMarkdown(entry);
  assert.match(filename, /^inspiration-[a-f0-9]{32}-v4\.md$/);
  for (const text of [original, '旧主张', '引理 2', '论文 §1', '当前 ' + statement, '历史版本 v1', '当前版本 v4',
    '历史引用，未复核', nominationId, merged, aspirationId, candidateGoalId, 'dr-0123456789ab', '来源索引',
    a, b, c, factId, artifactId, contentHash, '非规范版本', '覆盖原目标', annotationId, '独立评价', '独立意见',
    '调查记录', '调查结果', '文献 3', '1990–2020', '对应主张：1']) assert.ok(markdown.includes(text), text);
  assert.equal(markdown.match(/\(verified\)/g)?.length, 1);
  assert.doesNotMatch(markdown, /SECRET|野望原文|问题二版|关联说明|cccccccccccccccc/);
  const unavailable = await checkEvidence({}, await get({ inspirationId }));
  assert.match(exportMarkdown(unavailable).markdown, /needs_review[\s\S]*source_unavailable/);
  const direction = exportMarkdown(await get({ aspirationId }));
  assert.ok(direction.markdown.includes(inspirationId));
  assert.match(direction.markdown, /野望原文/);
  assert.doesNotMatch(direction.markdown, /旧主张|独立意见/);
  assert.throws(() => exportMarkdown({ kind: 'candidate', candidateGoalId }), { code: 'HORIZONS_INVALID_INPUT' });
});
