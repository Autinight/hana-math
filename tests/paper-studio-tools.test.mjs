import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createProjectReadQuery, NON_CANONICAL_MEMORY_AUTHORITY } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createPaperSourceReader } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { createPaperBindings, createPaperToolHandlers } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { evaluateReadinessGate, scanManuscriptTex, validateReviewSubmission } from '../packages/hana-math/paper-studio/paper-review-schema.mjs';

const F1 = '1111111111111111';

function makeFact(id, statement) {
  return {
    fact_id: id,
    predecessors: [],
    markdown: `---\nfact_id: ${id}\npredecessors: []\n---\n\n## Statement\n${statement}\n\n## Proof\nProof.\n`,
  };
}

test('paper internal tools enforce strict role isolation, non-canonical memory tag, review schema + round-2 resolution, and ledger updates', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-1e-'));
  try {
    const paperStore = createPaperStore({ dataDir });
    await paperStore.createPaper({
      paperId: 'paper-1e',
      title: 'Spectral Rigidity',
      sources: [{ projectId: 'project-s', label: 'S', headlineFactIds: [F1] }],
    });
    await paperStore.writeText('paper-1e', 'versions/v1/manuscript/main.tex',
      '\\documentclass{amsart}\n\\begin{document}\nBy \\cite{RefA}, Theorem 1 holds.\n\\end{document}\n');

    const readQuery = createProjectReadQuery({
      dataDir,
      readCore: async (_pid, op, args) => {
        if (op === 'fact_get') return makeFact(args.fact_id, 'Main theorem.');
        if (op === 'subproject_provenance') return { parentProjectId: null, seedFactIds: [], imports: [] };
        if (op === 'gm_recent') return { entries: [{ id: F1, kind: 'obstacle', claim_preview: 'Barrier' }] };
        if (op === 'fact_graph_map') return { nodes: [{ id: F1 }], subgoals: [] };
        throw new Error(`unexpected op ${op}`);
      },
    });
    const sourceReader = createPaperSourceReader({ readQuery });
    const bindings = createPaperBindings();

    const ctxEditor = { sessionPath: '/sess/editor' };
    const ctxWriter = { sessionPath: '/sess/writer' };
    const ctxAuditor = { sessionPath: '/sess/auditor' };
    const ctxReferee = { sessionPath: '/sess/referee' };
    const ctxCitation = { sessionPath: '/sess/citation' };
    const ctxReader = { sessionPath: '/sess/reader' };

    bindings.register({ sessionPath: ctxEditor.sessionPath, paperId: 'paper-1e', roleId: 'paper-editor', activeVersion: 'v1' });
    bindings.register({ sessionPath: ctxWriter.sessionPath, paperId: 'paper-1e', roleId: 'paper-writer', activeVersion: 'v1' });
    bindings.register({ sessionPath: ctxAuditor.sessionPath, paperId: 'paper-1e', roleId: 'paper-auditor', activeVersion: 'v1' });
    bindings.register({ sessionPath: ctxReferee.sessionPath, paperId: 'paper-1e', roleId: 'paper-referee', activeVersion: 'v1' });
    bindings.register({ sessionPath: ctxCitation.sessionPath, paperId: 'paper-1e', roleId: 'paper-citation', activeVersion: 'v1' });
    bindings.register({ sessionPath: ctxReader.sessionPath, paperId: 'paper-1e', roleId: 'paper-reader', activeVersion: 'v1' });

    const handlers = createPaperToolHandlers({ paperStore, readQuery, sourceReader, bindings });

    // 1. Referee and Reader are strictly forbidden from source tools
    await assert.rejects(() => handlers.paper_source_graph({ action: 'skeleton' }, ctxReferee), { code: 'PAPER_TOOL_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_source_memory({ action: 'gm_recent' }, ctxReferee), { code: 'PAPER_TOOL_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_source_graph({ action: 'skeleton' }, ctxReader), { code: 'PAPER_TOOL_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_review_submit({ round: 1, verdict: 'accept', summary: 'ok', issues: [] }, ctxReader), { code: 'PAPER_TOOL_FORBIDDEN' });

    // 2. paper_source_memory always sets authority="non-canonical-memory"
    const memRes = await handlers.paper_source_memory({ action: 'gm_recent', kinds: ['obstacle'] }, ctxWriter);
    assert.equal(memRes.authority, NON_CANONICAL_MEMORY_AUTHORITY);
    const glRes = await handlers.paper_source_memory({ action: 'glossary' }, ctxEditor);
    assert.equal(glRes.authority, NON_CANONICAL_MEMORY_AUTHORITY);

    // 3. paper_file enforces role sandboxing & blind isolation
    await assert.rejects(() => handlers.paper_file({ action: 'read', path: 'NARRATIVE.md' }, ctxReferee), { code: 'PAPER_FILE_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_file({ action: 'write', path: 'BRIEF.md', content: 'hack' }, ctxWriter), { code: 'PAPER_FILE_FORBIDDEN' });
    const listRef = await handlers.paper_file({ action: 'list' }, ctxReferee);
    assert.ok(!listRef.files.includes('NARRATIVE.md'));
    assert.ok(!listRef.files.includes('OUTLINE.md'));
    assert.ok(listRef.files.includes('versions/v1/manuscript/main.tex'));

    // Reader can write diagnosis-*.json only
    await handlers.paper_file({
      action: 'write',
      path: 'versions/v1/reviews/diagnosis-v1.json',
      content: JSON.stringify({ mode: 'initial-diagnosis', frictionPoints: [] }),
    }, ctxReader);
    await assert.rejects(() => handlers.paper_file({
      action: 'write',
      path: 'versions/v1/manuscript/main.tex',
      content: 'no',
    }, ctxReader), { code: 'PAPER_FILE_FORBIDDEN' });

    // 4. paper_review_submit validates schema, renders markdown, enforces Round 2 resolutions
    // Referee cannot supply source factIds
    await assert.rejects(() => handlers.paper_review_submit({
      round: 1,
      verdict: 'major-revision',
      summary: 'Bad',
      issues: [{
        id: 'REF-1',
        severity: 'must-fix',
        category: 'math-gap',
        location: { file: 'manuscript/main.tex', quote: 'Theorem 1 holds.', factIds: [F1] },
        problem: 'Leak',
        suggestion: 'Fix',
      }],
    }, ctxReferee), { code: 'PAPER_REVIEW_INVALID_INPUT' });

    // Valid Round 1 referee submission
    const ref1 = await handlers.paper_review_submit({
      round: 1,
      verdict: 'major-revision',
      summary: 'Needs constant definition.',
      issues: [{
        id: 'REF-1',
        severity: 'must-fix',
        category: 'self-containment',
        location: { file: 'manuscript/main.tex', startLine: 3, endLine: 3, quote: 'Theorem 1 holds.' },
        problem: 'Constant C_0 undefined.',
        suggestion: 'Define C_0 explicitly.',
      }],
    }, ctxReferee);
    assert.equal(ref1.mustFixCount, 1);
    assert.deepEqual(ref1.openMustFixIds, ['REF-1']);
    const ref1Md = await paperStore.readText('paper-1e', ref1.mdPath);
    assert.match(ref1Md, /Blind Referee Report — Round 1/);
    assert.match(ref1Md, /REF-1 — \[MUST-FIX\]/);

    // Round 2 omitting resolution for REF-1 is rejected
    await assert.rejects(() => handlers.paper_review_submit({
      round: 2,
      verdict: 'accept',
      summary: 'Looks good.',
      issues: [],
      resolutions: [],
    }, ctxReferee), { code: 'PAPER_REVIEW_MISSING_RESOLUTIONS' });

    // Round 2 resolving REF-1 closes open must-fix count to 0
    const ref2 = await handlers.paper_review_submit({
      round: 2,
      verdict: 'accept',
      summary: 'All issues resolved.',
      issues: [],
      resolutions: [{ issueId: 'REF-1', status: 'resolved', note: 'C_0 defined in Section 2.' }],
    }, ctxReferee);
    assert.equal(ref2.mustFixCount, 0);
    assert.deepEqual(ref2.openMustFixIds, []);

    // 5. paper_ledger_update checks citation agent statuses and \cite coverage
    await assert.rejects(() => handlers.paper_ledger_update({
      entries: [{ key: 'RefA', status: 'user_accepted' }],
    }, ctxCitation), { code: 'PAPER_LEDGER_INVALID_INPUT' });

    const ledRes = await handlers.paper_ledger_update({
      round: 1,
      entries: [{ key: 'RefA', status: 'verified', title: 'Paper A', year: '2020', arxiv: '2001.00001' }],
    }, ctxCitation);
    assert.equal(ledRes.countsByStatus.verified, 1);
    assert.deepEqual(ledRes.missingFromLedgerKeys, []);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('evaluateReadinessGate mechanically enforces READY matrix, non-waivable rules, human override, and micro-edit stale confirmation', () => {
  const digest = 'a'.repeat(64);
  const cleanCompile = {
    ok: true,
    pdfBytes: 1234,
    pdfPages: 8,
    manuscriptDigest: digest,
    warnings: { undefinedRefs: 0, undefinedCites: 0, overfullBoxes: 1 },
  };
  const cleanScan = scanManuscriptTex([{ path: 'main.tex', text: 'See \\cite{A}.\n' }]);
  const cleanHeadlines = { valid: true, checkedCount: 1, invalid: [] };
  const cleanLedger = { entries: [{ key: 'A', status: 'verified' }] };
  const cleanAudit = [{ round: 1, manuscriptDigest: digest, issues: [], resolutions: [] }];
  const cleanRef = [{ round: 1, manuscriptDigest: digest, issues: [], resolutions: [] }];

  // All clean -> READY
  const g1 = evaluateReadinessGate({
    manuscriptDigest: digest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    auditReviews: cleanAudit,
    refereeReviews: cleanRef,
  });
  assert.equal(g1.ready, true);
  assert.equal(g1.stamp, 'READY');
  assert.equal(g1.warnings.length, 1); // overfull hbox is soft warning

  // [GAP: ...] marker blocks READY
  const gapScan = scanManuscriptTex([{ path: 'main.tex', text: 'Proof: [GAP: missing bound] \\cite{A}.\n' }]);
  const gGap = evaluateReadinessGate({
    manuscriptDigest: digest,
    compileSummary: cleanCompile,
    texScan: gapScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    auditReviews: cleanAudit,
    refereeReviews: cleanRef,
  });
  assert.equal(gGap.ready, false);
  assert.equal(gGap.stamp, 'DRAFT');

  // Hallucinated citation cannot be waived
  const gHall = evaluateReadinessGate({
    manuscriptDigest: digest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: { entries: [{ key: 'A', status: 'hallucinated' }] },
    auditReviews: cleanAudit,
    refereeReviews: cleanRef,
    waivedIssues: [{ issueId: 'A', reason: 'trying to waive' }],
  });
  assert.equal(gHall.ready, false);

  // Open REF-1 must-fix can be waived by explicit human override
  const refWithIssue = [{
    round: 1,
    manuscriptDigest: digest,
    issues: [{ id: 'REF-1', severity: 'must-fix', category: 'notation', problem: 'Symbol clash', suggestion: 'Rename' }],
    resolutions: [],
  }];
  const gBlocked = evaluateReadinessGate({
    manuscriptDigest: digest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    auditReviews: cleanAudit,
    refereeReviews: refWithIssue,
  });
  assert.equal(gBlocked.ready, false);

  const gWaived = evaluateReadinessGate({
    manuscriptDigest: digest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    auditReviews: cleanAudit,
    refereeReviews: refWithIssue,
    waivedIssues: [{ issueId: 'REF-1', reason: 'Author prefers standard notation' }],
  });
  assert.equal(gWaived.ready, true);
  assert.equal(gWaived.waivedApplied.length, 1);

  // Stale review blocks READY unless confirmMicroEdit is true
  const newDigest = 'b'.repeat(64);
  const gStaleBlocked = evaluateReadinessGate({
    manuscriptDigest: newDigest,
    compileSummary: { ...cleanCompile, manuscriptDigest: newDigest },
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    auditReviews: cleanAudit,
    refereeReviews: cleanRef,
    confirmMicroEdit: false,
  });
  assert.equal(gStaleBlocked.ready, false);
  assert.equal(gStaleBlocked.stale.referee, true);

  const gStaleConfirmed = evaluateReadinessGate({
    manuscriptDigest: newDigest,
    compileSummary: { ...cleanCompile, manuscriptDigest: newDigest },
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    auditReviews: cleanAudit,
    refereeReviews: cleanRef,
    confirmMicroEdit: true,
    staleDiffSummary: 'fixed 2 typos in Section 1',
  });
  assert.equal(gStaleConfirmed.ready, true);
  assert.ok(gStaleConfirmed.warnings.some(w => w.includes('micro-edit confirmation')));
});

test('validateReviewSubmission accepts strict-schema null/empty optional fields for paper-referee while rejecting non-empty source factIds', () => {
  const accepted = validateReviewSubmission('paper-referee', {
    round: 1,
    verdict: 'minor-revision',
    summary: 'Sound proof with one minor expositional remark.',
    resolutions: null,
    issues: [
      {
        id: 'REF-1',
        severity: 'minor',
        category: 'clarity',
        location: {
          file: 'sections/02-main.tex',
          startLine: null,
          endLine: null,
          label: null,
          quote: 'Consider the operator $L$.',
          factIds: [],
        },
        problem: 'Notation could be introduced earlier.',
        suggestion: 'Define $L$ in Section 1.',
        isSourceGraphGap: null,
      },
      {
        id: 'REF-2',
        severity: 'should-fix',
        category: 'notation',
        location: {
          file: 'main.tex',
          quote: 'Let $C > 0$.',
          factIds: null,
        },
        problem: 'Clarify dependence of $C$ on dimension.',
        suggestion: 'Write $C(n) > 0$.',
      },
    ],
  });
  assert.equal(accepted.issues.length, 2);
  assert.equal(Object.hasOwn(accepted.issues[0].location, 'factIds'), false);
  assert.equal(Object.hasOwn(accepted.issues[1].location, 'factIds'), false);

  assert.throws(
    () => validateReviewSubmission('paper-referee', {
      round: 1,
      verdict: 'major-revision',
      summary: 'Leaked source id.',
      issues: [{
        id: 'REF-1',
        severity: 'must-fix',
        category: 'math-gap',
        location: {
          file: 'main.tex',
          quote: 'Theorem 1.',
          factIds: ['1111111111111111'],
        },
        problem: 'Should not cite source factId.',
        suggestion: 'Fix.',
      }],
    }),
    { code: 'PAPER_REVIEW_INVALID_INPUT' },
  );
});
