import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { readDeliveryCitations } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import {
  applyLedgerUpdates,
  evaluateReadinessGate,
  scanManuscriptTex,
  syncLedgerToRefsBib,
} from '../packages/hana-math/paper-studio/paper-review-schema.mjs';

function citationGate(files, entries, overrides = {}) {
  return evaluateReadinessGate({
    manuscriptDigest: 'current',
    compileSummary: { ok: true, pdfBytes: 42, manuscriptDigest: 'current' },
    headlineCheck: { valid: true },
    citationReviews: [{ stage: 'audit', verdict: 'pass', manuscriptDigest: 'current' }],
    refereeReviews: [{ round: 1, manuscriptDigest: 'current', issues: [] }],
    texScan: scanManuscriptTex(files),
    ledger: { entries },
    waivedIssues: [{ issueId: 'Discarded', reason: 'cannot waive citation errors' }],
    confirmMicroEdit: true,
    ...overrides,
  });
}

test('READY preserves failed investigations outside delivery; reuse or distributed entries are not waivable', () => {
  const clean = [
    { path: 'main.tex', text: 'See \\cite{X}. % \\cite{Discarded}\n\\nocite{*}' },
    { path: 'macros.tex', text: '\\newcommand{\\R}{\\mathbb{R}}\\citestyle{plain}' },
    { path: 'refs.bib', text: '@string{abc="Journal"}\n@article{X, title={{Test}}}' },
    { path: 'main.bbl', text: '\\bibitem[Author(2026)]{X} Test.' },
    { path: 'notes.log', text: '\\cite{Discarded}' },
    { path: 'empty.bbl', text: '\\begin{thebibliography}{1}\n\\end{thebibliography}' },
    { path: 'manual.tex', text: '\\begin{thebibliography}{1}\\bibitem{X} Text.\\end{thebibliography}' },
  ];
  const verified = { key: 'X', status: 'verified' };
  for (const status of ['mismatch', 'hallucinated', 'unverified']) {
    const entries = [verified, { key: 'Discarded', status }];
    const archived = citationGate(clean, entries);
    assert.equal(archived.stamp, 'READY', status);
    if (status !== 'unverified') assert.ok(archived.warnings.some(w => w.includes('Discarded') && w.includes(status)));
    for (const [path, text] of [
      ['part.tex', '\\citep*[see][p. 3]{X, Discarded}'],
      ['part.tex', '\\cite \n {Discarded}'],
      ['part.tex', '\\nocite{Discarded}'],
      ['local.sty', '\\newcommand{\\oldsource}{\\cite{Discarded}}'],
      ['part.tex', '\\begin{thebibliography}{1}\\bibitem{Discarded} Text.\\end{thebibliography}'],
      ['assets/other.BIB', '@book{Discarded,title={Old}}'],
      ['assets/other.bib', '@book(Discarded,title={Old})'],
      ['other.bbl', '\\bibitem[Label]{Discarded} Text.'],
    ]) {
      const result = citationGate([...clean, { path, text }], entries, { pipeline: 'polish', revisionScope: 'prose_only' });
      assert.equal(result.stamp, 'DRAFT', `${status}: ${text}`);
      assert.ok(result.blockers.some(b => b.gate === 'citation' && !b.waivable && b.message.includes('Discarded')));
    }
  }
  for (const text of ['\\cite{Missing}', '\\nocite{Missing}']) {
    const gate = citationGate([{ path: 'main.tex', text }], [verified]);
    assert.ok(gate.blockers.some(b => !b.waivable && b.message.includes('Missing')));
  }
});

test('delivery reads included fragments even when the file is not named .tex', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-citation-inc-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createPaperStore({ dataDir }), pid = 'paper-fragment';
  const write = (file, text) => store.writeText(pid, `versions/v1/manuscript/${file}`, text);
  await write('main.tex', '\\input{refs.inc}');
  await write('refs.inc', '\\cite{Bad}\n\\begin{thebibliography}{1}\\bibitem{Bad} Fiction.\\end{thebibliography}');
  const { texScan } = await readDeliveryCitations(store, pid, 'v1', await store.computeManuscriptDigest(pid, 'v1'));
  assert.deepEqual(texScan.citeKeys, ['Bad']);
  await write('refs.inc', 'Prose\n% PROOF_TODO\n[GAP: incomplete]\n');
  const draft = await readDeliveryCitations(store, pid, 'v1', await store.computeManuscriptDigest(pid, 'v1'));
  const blocked = citationGate([], [], { texScan: draft.texScan });
  assert.deepEqual(blocked.blockers.map(b => b.gate), ['compile']);
  assert.match(blocked.blockers[0].message, /refs.inc:2:3 PROOF_TODO.*refs.inc:3:1/);
  const gate = citationGate([], [{ key: 'Bad', status: 'hallucinated' }], { texScan });
  assert.equal(gate.stamp, 'DRAFT');
  assert.ok(gate.blockers.some(b => !b.waivable && b.message.includes('Bad')));
});

test('unresolved delivery references identify the source line; no TeX expansion or silent audit bypass', () => {
  for (const [path, text] of [
    ['macros.tex', '\\newcommand{\\refpaper}[1]{\\cite{#1}}'],
    ['main.tex', '\\nocite{\\keys}'],
    ['main.tex', '\\nocite{*}'],
    ['main.tex', '\\bibliography{\\database}'],
    ['main.tex', '\\input{refs.custom}'],
    ['main.tex', '\\input{\\refFile}'],
    ['main.tex', '\\csname cite\\endcsname{X}'],
    ['main.tex', '\\cite{X'],
    ['main.tex', '\\parencite{X}'],
    ['main.tex', '\\cites{X}{Unknown}'],
    ['main.tex', '\\begin{thebibliography}{1}\\item Unknown\\end{thebibliography}'],
    ['main.bbl', '\\bibitem[Label]{\\key}'],
    ['other.bbl', '\\entry{X}{book}{}'],
    ['other.bib', '@article{X,title={unfinished}'],
  ]) {
    const gate = citationGate([{ path, text: `% comment\n${text}` }], [{ key: 'X', status: 'verified' }]);
    assert.ok(gate.blockers.some(b => b.gate === 'citation' && !b.waivable && b.message.includes(`${path}:2`)), text);
  }
  const discrepancy = citationGate([{ path: 'main.tex', text: '\\cite{X}' }], [{ key: 'X', status: 'verified' }], {
    pipeline: 'polish', revisionScope: 'prose_only',
    citationReviews: [{ stage: 'audit', verdict: 'issues-found', issues: [{ key: 'X', severity: 'must-fix', problem: 'Overclaim' }] }],
  });
  assert.ok(discrepancy.blockers.some(b => !b.waivable && /discrepancy/.test(b.message)));
});

test('prose-only revisions reuse a matching READY source, never an outdated audit', () => {
  const entries = [{ key: 'X', status: 'verified' }, { key: 'Past', status: 'mismatch' }];
  const files = [{ path: 'refs.bib', text: '@article{X,title={Good}}' }];
  assert.equal(citationGate(files, entries, { citationReviews: [] }).stamp, 'READY');
  const prose = { pipeline: 'polish', revisionScope: 'prose_only', bodyDigest: 'body',
    citationReviews: [{ stage: 'audit', verdict: 'pass', citationDigest: 'earlier' }], citationDigest: 'current' };
  const cited = [...files, { path: 'main.tex', text: '\\cite{X}' }];
  assert.equal(citationGate(cited, entries, { ...prose, base: { bodyDigest: 'body', citationDigest: 'current' } }).stamp, 'DRAFT');
  const inherited = { ...prose, citationReviews: [], base: { bodyDigest: 'body', citationDigest: 'current' } };
  assert.equal(citationGate(cited, entries, inherited).stamp, 'READY');
  assert.equal(citationGate(cited, entries, { ...inherited, base: { bodyDigest: 'body', citationDigest: 'earlier' } }).stamp, 'DRAFT');
  assert.equal(citationGate(cited, entries, { ...inherited, base: null }).stamp, 'DRAFT');
  assert.equal(citationGate([...files, { path: 'main.tex', text: '\\cite{Past}' }], entries, prose).stamp, 'DRAFT');
});

test('refs.bib sync never inserts failed or pending correctedBibtex, and does not erase existing evidence', () => {
  const existing = '@book{Old,title={Manual}}\n';
  const entries = ['mismatch', 'hallucinated', 'unverified'].map(status => ({
    key: status, status, correctedBibtex: `@article{${status},title={Failed}}`,
  }));
  entries.push({ key: 'Old', status: 'mismatch', correctedBibtex: '@book{Old,title={Replacement}}' });
  const sync = syncLedgerToRefsBib(existing, entries);
  assert.deepEqual(sync.syncedKeys, []);
  assert.equal(sync.bibText, existing);
  assert.equal(citationGate([{ path: 'refs.bib', text: sync.bibText }], entries).ready, false);
  const corrected = syncLedgerToRefsBib('@book(Old,title="Text (2026)")\n% footer\n', [
    { key: 'Old', status: 'verified', correctedBibtex: '@book{Old,title={New}}' },
  ]);
  assert.equal(corrected.bibText, '@book{Old,title={New}}\n% footer\n');
});

function makeStubSdk(dataDir) {
  const registered = new Map();
  return {
    dataDir,
    tools: {
      register: async (def) => {
        registered.set(def.name, def);
        return async () => { registered.delete(def.name); };
      },
    },
    logger: { info: async () => {}, warn: async () => {}, error: async () => {} },
    registered,
  };
}

function makeStubResearch() {
  return {
    run: async () => ({ ok: true }),
    status: async () => ({ ok: true }),
    setupStatus: async () => ({ ok: true }),
    setToolMode: async () => ({ ok: true }),
    result: async () => ({ ok: true }),
    stop: async () => ({ ok: true }),
    recordSubmissionInputRejection: async () => {},
    handlesSession: () => false,
    invoke: async () => {
      const err = new Error('not a bound research session');
      err.code = 'RESEARCH_CALLER_UNBOUND';
      throw err;
    },
  };
}

test('Phase 1A: search_arxiv_theorems routes bound paper-citation & paper-editor sessions to Matlas and blocks other Paper roles & external chats', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-math-p2-matlas-'));
  try {
    const sdk = makeStubSdk(tmpDir);
    const searchCalls = [];
    const literature = {
      search: async (query, numResults) => {
        searchCalls.push({ query, numResults });
        return {
          ok: true,
          results: [{ title: 'Sharp eigenvalue bounds', arxiv_id: '1209.3789', theorem_id: 'Theorem 3.3', statement: 'Conformal area comparison.' }],
        };
      },
    };
    const papers = createPaperService(sdk, { literature });
    const research = makeStubResearch();
    await registerMathResearch(sdk, research, undefined, { papers });

    const tool = sdk.registered.get('search_arxiv_theorems');
    assert.ok(tool, 'search_arxiv_theorems tool should be registered');

    const paperId = 'paper-matlas-route-test';
    papers.bindings.register({ sessionPath: '/sessions/citation-1.jsonl', paperId, roleId: 'paper-citation', activeVersion: 'v1' });
    papers.bindings.register({ sessionPath: '/sessions/writer-1.jsonl', paperId, roleId: 'paper-writer', activeVersion: 'v1' });
    papers.bindings.register({ sessionPath: '/sessions/editor-1.jsonl', paperId, roleId: 'paper-editor', activeVersion: 'v1' });
    papers.bindings.register({ sessionPath: '/sessions/referee-1.jsonl', paperId, roleId: 'paper-referee', activeVersion: 'v1' });
    papers.bindings.register({ sessionPath: '/sessions/reader-1.jsonl', paperId, roleId: 'paper-reader', activeVersion: 'v1' });

    // Allowed: paper-citation and paper-editor (read-only Matlas scouting)
    const okRes = await tool.execute({
      query: 'free boundary minimal surface conformal boundary area inequality',
      num_results: 5,
      context: { sessionPath: '/sessions/citation-1.jsonl', callToken: 'tok-cit' },
    });
    assert.notEqual(okRes.isError, true);
    const okPayload = JSON.parse(okRes.content[0].text);
    assert.equal(okPayload.ok, true);
    assert.equal(okPayload.results[0].arxiv_id, '1209.3789');

    const edRes = await tool.execute({
      query: 'Fraser Schoen conformal boundary length Theorem 3.3',
      num_results: 3,
      context: { sessionPath: '/sessions/editor-1.jsonl', callToken: 'tok-ed' },
    });
    assert.notEqual(edRes.isError, true);
    const edPayload = JSON.parse(edRes.content[0].text);
    assert.equal(edPayload.ok, true);
    assert.deepEqual(searchCalls, [
      { query: 'free boundary minimal surface conformal boundary area inequality', numResults: 5 },
      { query: 'Fraser Schoen conformal boundary length Theorem 3.3', numResults: 3 },
    ]);

    // Denied: paper-writer, paper-referee, paper-reader, and external chats
    for (const sessionPath of [
      '/sessions/writer-1.jsonl',
      '/sessions/referee-1.jsonl',
      '/sessions/reader-1.jsonl',
      '/sessions/external-chat.jsonl',
    ]) {
      const denied = await tool.execute({
        query: 'Steklov eigenvalue bound',
        context: { sessionPath, callToken: 'tok-deny' },
      });
      assert.equal(denied.isError, true, `${sessionPath} must be denied search_arxiv_theorems`);
    }
    assert.equal(searchCalls.length, 2, 'denied callers must never reach literature.search');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1B: REFERENCE_LEDGER supports role/motivation/verifiedNote, syncs refs.bib, preserves legacy entries, and respects frozen versions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-math-p2-ledger-'));
  try {
    // Pure schema validation & legacy compatibility
    const legacyLedger = {
      schemaVersion: 1,
      entries: [{ key: 'legacy-2010', status: 'verified', title: 'Legacy Paper', authors: ['A. Author'], year: '2010' }],
    };
    const { ledger, countsByStatus } = applyLedgerUpdates(legacyLedger, [
      {
        key: 'fraser-schoen-2016',
        status: 'verified',
        role: 'origin',
        motivation: 'Intro: establish 2D conformal boundary-length comparison and motivate 3D conjecture.',
        verifiedNote: 'Invent. Math. 203 (2016), Theorem 3.3 proves the 2D case; Conjecture 3.7 poses the higher-dimensional analogue.',
        title: 'Sharp eigenvalue bounds and minimal surfaces in the ball',
        authors: ['Ailana Fraser', 'Richard Schoen'],
        year: '2016',
        venue: 'Inventiones Mathematicae',
        arxiv: '1209.3789',
      },
      {
        key: 'brendle-2021',
        status: 'verified',
        role: 'method',
        motivation: 'Intro/Remarks: contrast vector-field flux proof with ABP isoperimetric method.',
        verifiedNote: 'abstract-only: proves sharp isoperimetric inequality for minimal submanifolds in Euclidean space.',
        title: 'The isoperimetric inequality for a minimal submanifold in Euclidean space',
        authors: ['Simon Brendle'],
        year: '2021',
        arxiv: '1907.09446',
      },
    ], { roleId: 'paper-citation' });

    assert.equal(countsByStatus.verified, 3);
    const fsEntry = ledger.entries.find(e => e.key === 'fraser-schoen-2016');
    assert.equal(fsEntry.role, 'origin');
    assert.match(fsEntry.motivation, /conformal boundary-length/);
    assert.match(fsEntry.verifiedNote, /Theorem 3\.3/);
    assert.ok(ledger.entries.find(e => e.key === 'legacy-2010'), 'legacy entry preserved');

    assert.throws(() => applyLedgerUpdates(ledger, [
      { key: 'bad-role', status: 'verified', role: 'invalid-role' },
    ]), err => err.code === 'PAPER_LEDGER_INVALID_INPUT');

    // BibTeX deterministic sync + correctedBibtex override
    const synced1 = syncLedgerToRefsBib('% header\n', ledger.entries);
    assert.deepEqual(synced1.addedKeys.sort(), ['brendle-2021', 'fraser-schoen-2016', 'legacy-2010']);
    assert.match(synced1.bibText, /@article\{fraser-schoen-2016,/);
    assert.match(synced1.bibText, /@misc\{brendle-2021,/);
    assert.match(synced1.bibText, /eprint = \{1907\.09446\}/);

    const synced2 = syncLedgerToRefsBib(synced1.bibText, [
      {
        key: 'brendle-2021',
        status: 'verified',
        correctedBibtex: '@article{brendle-2021,\n  author = {Simon Brendle},\n  title = {{The isoperimetric inequality for a minimal submanifold in Euclidean space}},\n  journal = {J. Amer. Math. Soc.},\n  year = {2021}\n}',
      },
    ]);
    assert.deepEqual(synced2.updatedKeys, ['brendle-2021']);
    assert.match(synced2.bibText, /journal = \{J\. Amer\. Math\. Soc\.\}/);

    // End-to-end paper_ledger_update via paper-service tool handler
    const sdk = makeStubSdk(tmpDir);
    const store = createPaperStore({ sdk });
    const paperId = 'paper-ledger-sync-test';
    await store.createPaper({
      paperId,
      title: 'Test Paper',
      sources: [{ projectId: 'project-1', label: 'p1', headlineFactIds: ['aaaaaaaaaaaaaaaa'] }],
      brief: 'Test brief',
      narrative: 'Test narrative',
      notation: 'Test notation',
      ledger: { schemaVersion: 1, entries: [] },
    });

    const papers = createPaperService(sdk, { paperStore: store });
    papers.bindings.register({ sessionPath: '/sessions/cit.jsonl', paperId, roleId: 'paper-citation', activeVersion: 'v1', runId: 'cit-1', stage: 'pre_draft' });

    const res = await papers.toolHandlers.paper_ledger_update({
      stage: 'pre_draft',
      entries: [
        {
          key: 'huang-2019',
          status: 'verified',
          role: 'prior_result',
          motivation: 'Context: concise algebraic proof template.',
          verifiedNote: 'Ann. of Math. 190 (2019), Theorem 1.1 proves max degree >= sqrt(n).',
          title: 'Induced subgraphs of hypercubes and a proof of the Sensitivity Conjecture',
          authors: ['Hao Huang'],
          year: '2019',
          venue: 'Annals of Mathematics',
          arxiv: '1907.00847',
        },
      ],
    }, { sessionPath: '/sessions/cit.jsonl' });

    assert.equal(res.ok, true);
    assert.equal(res.refsBibSynced, true);
    assert.deepEqual(res.syncedBibKeys, ['huang-2019']);
    const bibText = await store.readText(paperId, 'versions/v1/manuscript/refs.bib');
    assert.match(bibText, /@article\{huang-2019,/);

    // Frozen version refs.bib must not be touched
    const { digest } = await store.computeManuscriptDigest(paperId, 'v1');
    await store.promoteVersion(paperId, 'v1', { manuscriptDigest: digest });
    papers.bindings.register({ sessionPath: '/sessions/cit.jsonl', paperId, roleId: 'paper-citation', activeVersion: 'v1',
      runId: 'cit-2', stage: 'revision' });
    const frozenRes = await papers.toolHandlers.paper_ledger_update({
      stage: 'revision',
      entries: [
        {
          key: 'new-after-freeze',
          status: 'verified',
          title: 'Should Not Touch Frozen Bib',
          authors: ['X'],
          year: '2025',
        },
      ],
    }, { sessionPath: '/sessions/cit.jsonl' });
    assert.equal(frozenRes.ok, true);
    assert.equal(frozenRes.refsBibSynced, false);
    const bibAfterFreeze = await store.readText(paperId, 'versions/v1/manuscript/refs.bib');
    assert.doesNotMatch(bibAfterFreeze, /new-after-freeze/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
