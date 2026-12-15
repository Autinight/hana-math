import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { evaluateUpstreamSeedProvenance as evaluate } from '../packages/hana-math/seed-provenance.mjs';

const source = 'project-private', middle = 'project-middle', leaf = 'project-leaf';
const fid = 'abcd1234abcd1234', other = 'ab12'.repeat(4);
const digest = text => createHash('sha256').update(text).digest('hex');
const original = `---\nfact_id: ${fid}\nproblem_id: ${source}\nauthor: worker-1\npredecessors: []\n---\n\n## statement\nP\n\n## proof\nQ\n`;
const mounted = original.replace('predecessors: []', 'predecessors: []\nexternal_refs: []');
const local = { requireProvenance: true, allowedProjectIds: null };
const scoped = (...allowedProjectIds) => ({ requireProvenance: true, allowedProjectIds });
const writeJson = (file, value) => fs.writeFile(file, JSON.stringify(value));

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'horizons-provenance-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const graph = id => path.join(root, 'context', 'projects', id, 'shared', 'fact_graph');
  const metadata = id => path.join(root, 'research', 'projects', id, 'project.json');
  const seeds = id => path.join(graph(id), 'seeds.json');
  const fact = (id, dir = 'facts') => path.join(graph(id), dir, `${fid}.md`);
  async function project(id, parent) {
    await fs.mkdir(path.dirname(metadata(id)), { recursive: true });
    await fs.mkdir(path.dirname(fact(id)), { recursive: true });
    await fs.writeFile(fact(id), parent ? mounted : original);
    const origin = { sourceProjectId: parent, sourceArtifactId: 'pa-12345678', sourceContentHash: 'c'.repeat(64) };
    const derivedFrom = parent && { ...origin, mode: 'derive_new_goal', createdAt: 1 };
    await writeJson(metadata(id), { schemaVersion: 1, projectId: id, derivedFrom });
    if (!parent) return;
    const record = {
      version: 2, mode: 'closure_dag', rootFactIds: [fid], source: origin, mountedAt: 'now', invalidated: {},
      seeds: { [fid]: {
        factId: fid, origin: 'seeded', readonly: true, predecessors: [], sourceAuthor: 'worker-1',
        statementPreview: 'P', mountedSha256: digest(mounted),
        seedProvenance: {
          sourceProjectId: parent, sourceFactId: fid, sourceArtifactId: origin.sourceArtifactId,
          sourceContentSha256: digest(parent === source ? original : mounted),
        },
      } },
    };
    await writeJson(seeds(id), record);
    return record;
  }
  await project(source);
  const base = await project(middle, source);
  await project(leaf, middle);
  const check = (id = leaf, policy = local) => evaluate(root, id, [fid], policy);
  return { root, metadata, graph, seeds, fact, project, check, base };
}

function unavailable(result) {
  assert.equal(result.status, 'source_unavailable');
  assert.equal(result.sourceAvailable, false);
  assert.deepEqual(result.upstreamUnavailableFactIds, [fid]);
  assert.ok(result.upstreamUnavailableReasons[fid]);
  assert.deepEqual(result.provenanceByFactId, {});
  assert.doesNotMatch(JSON.stringify(result), /project-private|pa-12345678|private reason|\.md/);
}

test('V2 verifies separate mounted and source bytes at each hop, including an archived source; revocation wins', async t => {
  const { check, fact, graph, base } = await fixture(t);
  const direct = await check(middle);
  assert.equal(direct.status, 'valid');
  assert.deepEqual(direct.checkedSeedFactIds, [fid]);
  assert.deepEqual(direct.provenanceByFactId[fid], base.seeds[fid].seedProvenance);
  const policy = scoped(leaf, middle, source);
  assert.equal((await check(leaf, policy)).status, 'valid');
  await fs.mkdir(path.join(graph(source), '_pruned'));
  await fs.rename(fact(source), fact(source, '_pruned'));
  assert.equal((await check(leaf, policy)).status, 'valid');
  await fs.mkdir(path.join(graph(source), '_revoked'));
  await fs.rename(fact(source, '_pruned'), fact(source, '_revoked'));
  const revoked = await check(leaf, policy);
  assert.equal(revoked.status, 'invalid');
  assert.deepEqual(revoked.upstreamRevokedFactIds, [fid]);
  await fs.writeFile(fact(source), original);
  assert.equal((await check()).status, 'invalid');
});

test('nested tampering, intermediate invalidation, disappearance and recovery are read live', async t => {
  const { check, fact, seeds, base } = await fixture(t);
  for (const [id, text] of [[source, original], [middle, mounted], [leaf, mounted]]) {
    await fs.writeFile(fact(id), `${text}changed`);
    const changed = await check();
    assert.equal(changed.status, 'invalid');
    assert.deepEqual(changed.upstreamTamperedFactIds, [fid]);
    await fs.writeFile(fact(id), text);
  }
  await writeJson(seeds(middle), { ...base, invalidated: { [fid]: { factId: fid, reason: 'private reason' } } });
  const invalid = await check();
  assert.equal(invalid.status, 'invalid');
  assert.deepEqual(invalid.upstreamInvalidatedFactIds, [fid]);
  assert.doesNotMatch(JSON.stringify(invalid), /private reason/);
  await writeJson(seeds(middle), base);
  await fs.rename(fact(source), `${fact(source)}.away`);
  unavailable(await check());
  await fs.rename(`${fact(source)}.away`, fact(source));
  assert.equal((await check()).status, 'valid');
});

test('authorization is checked before any denied directory lookup, even on a nested hop', async t => {
  const { check } = await fixture(t);
  const paths = [];
  const lstat = fs.lstat;
  const spy = t.mock.method(fs, 'lstat', (file, ...args) => { paths.push(file); return lstat(file, ...args); });
  syncBuiltinESMExports();
  try {
    for (const policy of [scoped(leaf, middle), scoped(middle), scoped(), { requireProvenance: true }]) {
      unavailable(await check(middle, policy));
    }
    unavailable(await check(leaf, scoped(leaf, middle)));
    assert.ok(paths.some(file => file.includes(middle)));
    assert.ok(!paths.some(file => file.includes(source)));
    paths.length = 0;
    unavailable(await check(leaf, scoped(leaf, source)));
    assert.ok(!paths.some(file => file.includes(middle) || file.includes(source)));
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
});

test('missing or malformed derivation stores and unknown versions fail closed, without changing legacy behavior', async t => {
  const { check, seeds, root, base, metadata } = await fixture(t);
  const plain = await check(source, scoped(source));
  assert.equal(plain.status, 'valid');
  assert.equal(plain.checked, false);
  await fs.rename(seeds(middle), `${seeds(middle)}.away`);
  unavailable(await check(middle));
  unavailable(await check());
  assert.equal((await evaluate(root, middle, [fid])).status, 'valid');
  for (const raw of ['{', 'null', '{}', '{"version":3,"seeds":{}}', '{"version":2,"seeds":{}}']) {
    await fs.writeFile(seeds(middle), raw);
    unavailable(await check());
    unavailable(await check(middle));
  }
  await writeJson(seeds(middle), base);
  await fs.writeFile(metadata(middle), '{');
  unavailable(await check());
});

test('missing or uncommitted upstream metadata is unavailable; a damaged base marks every requested dependency', async t => {
  const { check, metadata, root, seeds, base } = await fixture(t);
  await fs.rename(metadata(source), `${metadata(source)}.away`);
  unavailable(await check());
  await writeJson(metadata(source), { projectId: source, lifecycle: 'staging' });
  unavailable(await check());
  await writeJson(metadata(source), { projectId: source });
  base.source.sourceContentHash = 'e'.repeat(64);
  await writeJson(seeds(middle), base);
  const result = await evaluate(root, middle, [fid, other], local);
  assert.equal(result.status, 'source_unavailable');
  assert.deepEqual(result.upstreamUnavailableFactIds, [fid, other]);
});

test('partial, redirected or malformed provenance and cycles cannot become local leaves', async t => {
  const { check, seeds, project, base } = await fixture(t);
  for (const patch of [
    { sourceProjectId: '../project-private' }, { sourceProjectId: source + '/..' },
    { sourceFactId: other }, { sourceFactId: '../private' }, { sourceContentSha256: null },
    { sourceContentSha256: ['a'.repeat(64)] }, { sourceContentSha256: 'abc' }, { sourceArtifactId: undefined },
  ]) {
    const broken = structuredClone(base);
    Object.assign(broken.seeds[fid].seedProvenance, patch);
    if (patch.sourceProjectId) broken.source.sourceProjectId = patch.sourceProjectId;
    await writeJson(seeds(middle), broken);
    unavailable(await check());
    unavailable(await check(middle));
  }
  delete base.seeds[fid].seedProvenance;
  await writeJson(seeds(middle), base);
  unavailable(await check());
  await project(middle, leaf);
  unavailable(await check());
});

test('a V1 child seed, even when its store is missing, cannot establish current provenance', async t => {
  const { check, metadata, seeds } = await fixture(t);
  await writeJson(metadata(middle), { projectId: middle, parentProjectId: source, depth: 1, subprojectMeta: { seedFactIds: [fid] } });
  await writeJson(seeds(middle), { version: 1, parentProjectId: source, seeds: { [fid]: { factId: fid } } });
  unavailable(await check(middle));
  unavailable(await check());
  await fs.rename(seeds(middle), `${seeds(middle)}.away`);
  unavailable(await check(middle));
  unavailable(await check());
});

test('strict reads refuse symlinks at metadata, seed, graph ancestor, fact directory and file', async t => {
  const { check, graph, metadata, seeds, fact } = await fixture(t);
  for (const file of [metadata(source), seeds(leaf), seeds(middle), path.dirname(graph(source)), path.dirname(fact(source)), fact(source)]) {
    await fs.rename(file, `${file}.real`);
    await fs.symlink(`${file}.real`, file);
    unavailable(await check());
    await fs.unlink(file);
    await fs.rename(`${file}.real`, file);
  }
  assert.equal((await check()).status, 'valid');
});
