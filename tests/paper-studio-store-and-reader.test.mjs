import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createPaperSourceReader } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';

const F1 = '1111111111111111';
const F2 = '2222222222222222';
const F3 = '3333333333333333';
const G1 = '4444444444444444';

function makeFact(id, statement, predecessors = [], { glossary = {}, externalRefs = [] } = {}) {
  const glLines = Object.keys(glossary).length
    ? ['glossary_introduces:', ...Object.entries(glossary).map(([k, v]) => `  ${k}: ${v}`)]
    : ['glossary_introduces: {}'];
  const refLine = externalRefs.length ? `external_refs: ${JSON.stringify(externalRefs)}` : 'external_refs: []';
  return {
    fact_id: id,
    predecessors,
    markdown: `---\nfact_id: ${id}\npredecessors: [${predecessors.join(', ')}]\n${glLines.join('\n')}\n${refLine}\n---\n\n## Statement\n${statement}\n\n## Proof\nComplete proof of ${id}.\n`,
  };
}

test('a successor reads the full mounted seed closure without access to the original project', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-seeds-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const sourceProjectId = 'project-origin', projectId = 'project-successor';
  const core = proofCoreCaller(dataDir, 'control-paper-seeds');
  const { base, root } = seedFacts(path.join(dataDir, 'context/projects', sourceProjectId, 'shared'), sourceProjectId, [
    { key: 'base', statement: 'First lemma.' },
    { key: 'root', statement: 'Second theorem.', preds: ['base'] },
  ]);
  const facts = [];
  for (const factId of [base, root]) {
    const { markdown } = await core(sourceProjectId, 'fact_get', { fact_id: factId });
    facts.push({ factId, markdown, sourceContentSha256: createHash('sha256').update(markdown).digest('hex') });
  }
  await core(projectId, 'seed_mount_closure', {
    sourceProjectId, sourceArtifactId: 'pa-original', sourceContentHash: 'a'.repeat(64), rootFactIds: [root], facts,
  });
  const readQuery = createProjectReadQuery({ dataDir, readCore: core, allowedProjectIds: [projectId] });
  const reader = createPaperSourceReader({ readQuery });
  const { sources } = await reader.computeClosure([{ projectId, headlineFactIds: [root] }]);
  const saved = await reader.computeClosure(sources);
  assert.deepEqual(saved.nodes.map(n => n.markdown), facts.map(f => f.markdown));
  assert.deepEqual(saved.nodes[1].predecessors, [`${projectId}:${base}`]);
  await assert.rejects(readQuery.factGet({ projectId: sourceProjectId, factId: base }), { code: 'PAPER_QUERY_PROJECT_FORBIDDEN' });
});

test('citation evidence covers nocite, spaced citations and literal bibliography sources', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-citation-evidence-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createPaperStore({ dataDir });
  const paperId = 'paper-citation-evidence';
  await store.createPaper({ paperId, sources: [{ projectId: 'project-3d', label: '3D Study', headlineFactIds: [F2] }] });
  for (const [file, text] of [
    ['main.tex', '\\nocite{X}'],
    ['main.tex', 'See \\cite \n {X}'],
    ['main.tex', '\\bibitem{Key} Title X'],
    ['more.bbl', '\\bibitem{Key} Title X'],
  ]) {
    const path = `versions/v1/manuscript/${file}`;
    await store.writeText(paperId, path, text);
    const before = await store.computeManuscriptDigest(paperId, 'v1');
    await store.patchText(paperId, path, 'X', 'Y');
    const after = await store.computeManuscriptDigest(paperId, 'v1');
    assert.notEqual(before.citationDigest, after.citationDigest, text);
    assert.notEqual(before.texDigest, after.texDigest, 'preserve existing manuscript review evidence');
  }
});

test('case-sensitive file keys retain case but match composed and decomposed names on macOS', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-file-key-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createPaperStore({ dataDir });
  const { paperId } = await store.createPaper({ sources: [{ projectId: 'source-a' }] });
  const stat = fs.stat;
  const probe = t.mock.method(fs, 'stat', (file, ...args) => file === store.absolutePath(paperId, 'VERSIONS')
    ? stat(file + '.absent') : stat(file, ...args));
  syncBuiltinESMExports();
  try {
    const key = await store.fileKey(paperId);
    assert.notEqual(key('Lemma.tex'), key('lemma.tex'));
    assert.equal(key('é.tex') === key('e\u0301.tex'), process.platform === 'darwin');
  } finally { probe.mock.restore(); syncBuiltinESMExports(); }
});

test('paper-store enforces path sandbox, exact patchText, immutable READY freeze, and monotonic promotion', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-store-'));
  try {
    const store = createPaperStore({ dataDir });
    const meta = await store.createPaper({
      paperId: 'paper-test-1',
      title: 'Sharp Steklov Eigenvalues',
      sources: [{ projectId: 'project-3d', label: '3D Study', headlineFactIds: [F2] }],
    });
    assert.equal(meta.paperId, 'paper-test-1');
    assert.equal(meta.currentVersion, null);
    assert.equal(meta.latestVersion, 'v1');
    assert.deepEqual(meta.versions, ['v1']);

    // Path traversal & invalid IDs rejected
    await assert.rejects(() => store.readText('paper-test-1', '../outside.txt'), { code: 'PAPER_UNSAFE_PATH' });
    await assert.rejects(() => store.writeText('paper-test-1', '/etc/passwd', 'x'), { code: 'PAPER_UNSAFE_PATH' });
    await assert.rejects(() => store.readPaperMeta('bad_id!'), { code: 'PAPER_INVALID_ID' });

    // Write & exact patch in v1/manuscript
    await store.writeText('paper-test-1', 'versions/v1/manuscript/main.tex', '\\documentclass{amsart}\n\\begin{document}\nHello world.\n\\end{document}\n');
    await store.patchText('paper-test-1', 'versions/v1/manuscript/main.tex', 'Hello world.', 'Hello math.');
    const updatedTex = await store.readText('paper-test-1', 'versions/v1/manuscript/main.tex');
    assert.match(updatedTex, /Hello math\./);

    // Missing or ambiguous patch fails explicitly
    await assert.rejects(() => store.patchText('paper-test-1', 'versions/v1/manuscript/main.tex', 'NONEXISTENT', 'x'), { code: 'PAPER_PATCH_NOT_FOUND' });
    await store.writeText('paper-test-1', 'versions/v1/manuscript/sections/01-intro.tex', 'foo\nfoo\n');
    await assert.rejects(() => store.patchText('paper-test-1', 'versions/v1/manuscript/sections/01-intro.tex', 'foo', 'bar'), { code: 'PAPER_PATCH_AMBIGUOUS' });

    // Promote v1 to READY -> freezes v1 immutably and advances currentVersion
    const digest1 = await store.computeManuscriptDigest('paper-test-1', 'v1');
    const promoted = await store.promoteVersion('paper-test-1', 'v1', { manuscriptDigest: digest1.digest });
    assert.equal(promoted.status, 'READY');
    assert.equal(promoted.frozen, true);
    const metaAfterV1 = await store.readPaperMeta('paper-test-1');
    assert.equal(metaAfterV1.currentVersion, 'v1');

    // Writes/patches to frozen v1 are refused
    await assert.rejects(
      () => store.writeText('paper-test-1', 'versions/v1/manuscript/main.tex', 'tamper'),
      { code: 'PAPER_VERSION_FROZEN' },
    );
    await assert.rejects(
      () => store.patchText('paper-test-1', 'versions/v1/manuscript/main.tex', 'Hello math.', 'tamper'),
      { code: 'PAPER_VERSION_FROZEN' },
    );

    // Create v2 for polish cloning v1 manuscript; v2 as DRAFT never touches currentVersion
    const v2Status = await store.createVersion('paper-test-1', {
      pipeline: 'polish',
      baseVersion: 'v1',
      polishPlan: { theme: 'structure', goals: ['merge micro-lemmas'] },
    });
    assert.equal(v2Status.version, 'v2');
    assert.equal(v2Status.baseVersion, 'v1');
    const v2Main = await store.readText('paper-test-1', 'versions/v2/manuscript/main.tex');
    assert.match(v2Main, /Hello math\./);

    await store.markVersionDraft('paper-test-1', 'v2', { blockers: ['REF-1 still open'] });
    const metaWhileDraft = await store.readPaperMeta('paper-test-1');
    assert.equal(metaWhileDraft.currentVersion, 'v1');

    // Archive hides from default listPapers
    await store.archivePaper('paper-test-1', true);
    assert.equal((await store.listPapers()).length, 0);
    assert.equal((await store.listPapers({ includeArchived: true })).length, 1);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('paper-source-reader computes multi-project closure, seeds narrative/notation/ledger, and checks headline validity', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-reader-'));
  await fs.mkdir(path.join(dataDir, 'context/projects/project-3d/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'context/projects/project-3d/shared/fact_graph'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'context/projects/project-4d/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'context/projects/project-4d/shared/fact_graph'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });

  await fs.writeFile(path.join(dataDir, 'context/projects/project-3d/main/PROBLEM.md'), '# 3D Problem\n');
  await fs.writeFile(path.join(dataDir, 'context/projects/project-3d/shared/fact_graph/glossary.json'),
    JSON.stringify({ '\\Sigma': 'Free boundary minimal surface in B^3' }));
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-3d.json'),
    JSON.stringify({ state: 'completed', completion: { at: 1700000000000, factIds: [F2] } }));

  await fs.writeFile(path.join(dataDir, 'context/projects/project-4d/main/PROBLEM.md'), '# 4D Problem\n');
  await fs.writeFile(path.join(dataDir, 'context/projects/project-4d/shared/fact_graph/glossary.json'),
    JSON.stringify({ '\\Sigma': 'Free boundary minimal hypersurface in B^4' }));

  let revokedG1 = false;
  const facts = {
    'project-3d': {
      [F1]: makeFact(F1, '3D base estimate.', [], {
        glossary: { '\\sigma_1': 'First Steklov eigenvalue' },
        externalRefs: [{ key: 'FraserSchoen2016', authors: ['A. Fraser', 'R. Schoen'], year: 2016, title: 'Sharp eigenvalue bounds', arxiv: '1209.3789', cited_for: 'Theorem 5.4' }],
      }),
      [F2]: makeFact(F2, '3D main theorem.', [F1], {
        externalRefs: [{ key: 'FraserSchoen2016', cited_for: 'Corollary 5.5' }],
      }),
    },
    'project-4d': {
      [G1]: makeFact(G1, '4D main theorem.\n\n## Hypotheses\nAssume the free boundary condition.', [], {
        externalRefs: [{ authors: ['M. Karpukhin'], year: 2021, title: 'Index of minimal spheres', arxiv: '2101.00001' }],
      }),
    },
  };

  const readCore = async (projectId, op, args) => {
    if (op === 'fact_get') {
      if (projectId === 'project-4d' && args.fact_id === G1 && revokedG1) {
        throw Object.assign(new Error('fact revoked'), { code: 'FACT_REVOKED' });
      }
      const f = facts[projectId]?.[args.fact_id];
      if (!f) throw Object.assign(new Error('not found'), { code: 'FACT_NOT_FOUND' });
      return f;
    }
    if (op === 'gm_recent') return { entries: [] };
    throw new Error(`unexpected op ${op}`);
  };

  try {
    const readQuery = createProjectReadQuery({ dataDir, readCore });
    const reader = createPaperSourceReader({ readQuery });

    // Missing completion_fact_ids AND missing explicit headlineFactIds -> hard error
    await assert.rejects(
      () => reader.initializeFromSources([{ projectId: 'project-4d' }]),
      { code: 'PAPER_HEADLINE_FACTS_REQUIRED' },
    );

    // Multi-project init: project-3d inherits completionFactIds [F2], project-4d provides explicit [G1]
    const init = await reader.initializeFromSources([
      { projectId: 'project-3d', label: '3D Study' },
      { projectId: 'project-4d', label: '4D Study', headlineFactIds: [G1] },
    ]);

    assert.equal(init.closure.totalFacts, 3);
    const full = '4D main theorem.\n\n## Hypotheses\nAssume the free boundary condition.';
    assert.equal(init.skeleton.nodes.find(n => n.factId === G1).statement, full);
    assert.ok(init.narrative.includes(full));
    assert.ok(!init.narrative.includes('Complete proof of'));
    assert.deepEqual(init.skeleton.nodes.map(n => n.ref), [
      `project-3d:${F1}`,
      `project-3d:${F2}`,
      `project-4d:${G1}`,
    ]);
    assert.equal(init.skeleton.nodes[0].depth, 0);
    assert.equal(init.skeleton.nodes[0].dependents, 1);
    assert.equal(init.skeleton.nodes[1].depth, 1);
    assert.equal(init.skeleton.nodes[1].isHeadline, true);
    assert.equal(init.skeleton.requiresExplicitPivotSelection, false);

    // NOTATION.md detects symbol collision for \Sigma across 3D and 4D
    const [agreed, conflicts] = init.notation.split('## Conventions requiring a choice');
    assert.doesNotMatch(agreed, /\\Sigma/);
    assert.match(conflicts, /surface in B\^3 · 3D Study/);
    assert.match(conflicts, /hypersurface in B\^4 · 4D Study/);
    assert.match(init.notation, /\\Sigma/);
    assert.match(init.notation, /\\sigma_1/);

    // REFERENCE_LEDGER.json merges duplicate keys and starts all entries unverified
    assert.equal(init.referenceLedger.entries.length, 2);
    const fsEntry = init.referenceLedger.entries.find(e => e.key === 'FraserSchoen2016');
    assert.ok(fsEntry);
    assert.equal(fsEntry.status, 'unverified');
    assert.deepEqual(fsEntry.citedFor, ['Theorem 5.4', 'Corollary 5.5']);
    assert.deepEqual(fsEntry.usedInFacts, [`project-3d:${F1}`, `project-3d:${F2}`]);

    // Two pinned proofs can share a project and Fact ID but change a definition.
    const pins = ['pa-000000000001', 'pa-000000000002'];
    const pinned = createPaperSourceReader({ readQuery, proofArtifacts: {
      get: async ({ artifactId }) => ({ artifact: {
        artifactId, currentValidity: { status: 'valid' }, contentHash: artifactId.at(-1).repeat(64),
        rootFactIds: [F1], definitions: { r: `radius ${artifactId.at(-1)}` },
        facts: [{ factId: F1, statement: `Bound for ${artifactId}` }],
      } }),
    } });
    const mounted = await pinned.initializeFromSources(pins.map(artifactId => ({ projectId: 'project-3d', artifactId })));
    assert.deepEqual(mounted.skeleton.nodes.map(n => n.artifactId), pins);
    for (const id of pins) {
      assert.ok(mounted.narrative.includes(`Bound for ${id}`));
      assert.ok(mounted.notation.includes(`radius ${id.at(-1)}`));
    }

    // Headline validity check detects live vs revoked facts
    const validCheck = await reader.verifyHeadlineFacts(init.sources);
    assert.equal(validCheck.valid, true);
    assert.equal(validCheck.checkedCount, 2);

    revokedG1 = true;
    const revokedCheck = await reader.verifyHeadlineFacts(init.sources);
    assert.equal(revokedCheck.valid, false);
    assert.equal(revokedCheck.invalid.length, 1);
    assert.equal(revokedCheck.invalid[0].ref, `project-4d:${G1}`);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('listFiles skips atomic staging temp files, tolerates concurrent rename ENOENT, and still refuses symlinks', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-store-race-'));
  try {
    const store = createPaperStore({ dataDir });
    const created = await store.createPaper({
      title: 'Concurrent Review Listing',
      sources: [{ projectId: 'project-race', label: 'Race', headlineFactIds: ['0123456789abcdef'] }],
    });
    const pid = created.paperId;
    const reviewsDir = store.absolutePath(pid, 'versions/v1/reviews');
    await fs.mkdir(reviewsDir, { recursive: true });

    // 1) Transient atomic staging file (<name>.<uuid>.tmp) must never appear in listFiles
    const tmpName = 'referee-round-1.json.12345678-1234-4123-8123-123456789abc.tmp';
    await fs.writeFile(path.join(reviewsDir, tmpName), '{"partial":true}', 'utf8');
    await store.writeJson(pid, 'versions/v1/reviews/citation-round-1.json', { round: 1, verdict: 'pass' });
    const listedWithTmp = await store.listFiles(pid, 'versions/v1/reviews');
    assert.deepEqual(listedWithTmp, ['versions/v1/reviews/citation-round-1.json']);
    await fs.unlink(path.join(reviewsDir, tmpName));

    // 2) Parallel atomic writes + concurrent listFiles must never throw ENOENT or leak .tmp names
    const ops = [];
    for (let i = 0; i < 30; i++) {
      ops.push(store.writeJson(pid, `versions/v1/reviews/referee-round-${(i % 5) + 1}.json`, { round: (i % 5) + 1, iter: i }));
      ops.push(store.listFiles(pid, 'versions/v1/reviews').then((files) => {
        for (const f of files) assert.equal(f.endsWith('.tmp'), false, `Transient temp file leaked: ${f}`);
      }));
    }
    await Promise.all(ops);

    // 3) Symlinks remain strictly refused even when named like an atomic staging temp file
    const symlinkPath = path.join(reviewsDir, 'evil.12345678-1234-4123-8123-123456789abc.tmp');
    await fs.symlink('/etc/hosts', symlinkPath);
    await assert.rejects(
      () => store.listFiles(pid, 'versions/v1/reviews'),
      (err) => err.code === 'PAPER_SYMLINK_REFUSED',
    );
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
