import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import {
  applyLedgerUpdates,
  syncLedgerToRefsBib,
} from '../packages/hana-math/paper-studio/paper-review-schema.mjs';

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
    papers.bindings.register({ sessionPath: '/sessions/cit.jsonl', paperId, roleId: 'paper-citation', activeVersion: 'v1' });

    const res = await papers.toolHandlers.paper_ledger_update({
      stage: 'pre_draft',
      round: 1,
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
    const frozenRes = await papers.toolHandlers.paper_ledger_update({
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
