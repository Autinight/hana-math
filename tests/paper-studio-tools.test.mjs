import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createProjectReadQuery, NON_CANONICAL_MEMORY_AUTHORITY } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createPaperSourceReader } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { paperRoleToolNames } from '../packages/hana-math/paper-studio/paper-roles.mjs';
import { createPaperBindings, createPaperToolHandlers, registerPaperStudioTools } from '../packages/hana-math/paper-studio/paper-tools.mjs';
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
    const ctxReferee = { sessionPath: '/sess/referee' };
    const ctxCitation = { sessionPath: '/sess/citation' };
    const ctxReader = { sessionPath: '/sess/reader' };

    bindings.register({ sessionPath: ctxEditor.sessionPath, paperId: 'paper-1e', roleId: 'paper-editor', activeVersion: 'v1' });
    bindings.register({ ...ctxWriter, paperId: 'paper-1e', roleId: 'paper-writer', activeVersion: 'v1',
      assignedFiles: new Set(['versions/v1/manuscript/main.tex']) });
    const receipt = { files: new Set() };
    const bindReferee = async round => bindings.register({ ...ctxReferee, paperId: 'paper-1e', roleId: 'paper-referee',
      activeVersion: 'v1', round, runId: 'ref-' + round, receipt,
      reviewDigest: (await paperStore.computeManuscriptDigest('paper-1e', 'v1')).texDigest });
    await bindReferee(1);
    bindings.register({ sessionPath: ctxCitation.sessionPath, paperId: 'paper-1e', roleId: 'paper-citation', activeVersion: 'v1', stage: 'revision', runId: 'cite-1', receipt });
    const bindReader = (diagnosisPath, mode) => bindings.register({ ...ctxReader, paperId: 'paper-1e',
      roleId: 'paper-reader', activeVersion: 'v1', diagnosisPath, mode, runId: mode, receipt });
    bindReader('versions/v1/reviews/diagnosis-v1.json', 'skeleton-check');

    // Retired paper-auditor cannot bind
    assert.throws(() => bindings.register({ sessionPath: '/sess/auditor', paperId: 'paper-1e', roleId: 'paper-auditor', activeVersion: 'v1' }),
      { code: 'PAPER_BINDING_INVALID' });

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

    // B31. A generic edit cannot substitute for independent evidence.
    for (const name of ['BRIEF.md', 'OUTLINE.md', 'NOTATION.md', 'STYLE_GUIDE.md']) {
      const original = await paperStore.readText('paper-1e', name);
      await handlers.paper_file({ action: 'write', path: name, content: 'Plan A' }, ctxEditor);
      await handlers.paper_file({ action: 'patch', path: name, oldText: 'Plan A', newText: 'Plan B' }, ctxEditor);
      assert.equal((await paperStore.readText('paper-1e', name)).trim(), 'Plan B');
      await handlers.paper_file({ action: 'write', path: name, content: original }, ctxEditor);
    }
    for (const name of ['REFERENCE_LEDGER.json', 'NARRATIVE.md', 'versions/v1/manuscript/main.tex',
      'versions/v1/manuscript/refs.bib', 'versions/v1/reviews/referee-round-1.json',
      'versions/v1/reviews/citation-round-1.json', 'versions/v1/reviews/diagnosis-v1.json',
      'versions/v1/builds/latest/summary.json', 'versions/v1/polish-plan.json', 'paper.json']) {
      const read = () => paperStore.readText('paper-1e', name).catch(e => { if (e.code !== 'ENOENT') throw e; return null; });
      const before = await read();
      for (const edit of [{ action: 'write', content: 'forged' },
        { action: 'patch', oldText: before || 'absent', newText: 'forged' }]) {
        await assert.rejects(handlers.paper_file({ ...edit, path: name }, ctxEditor), { code: 'PAPER_FILE_FORBIDDEN' });
        assert.equal(await read(), before);
      }
    }

    const tools = new Map();
    const dispose = await registerPaperStudioTools({
      tools: { async register(tool) { tools.set(tool.name, tool); return () => {}; } },
    }, { handlers });
    for (const [context, name, edits] of [
      [ctxEditor, 'paper_file', ['write', 'patch']],
      [ctxWriter, 'paper_writer_file', ['write', 'patch']],
      [ctxReferee, 'paper_review_file', []],
      [ctxCitation, 'paper_citation_file', []],
      [ctxReader, 'paper_reader_file', ['write']],
    ]) {
      const { roleId } = await bindings.resolve(context);
      assert.deepEqual(paperRoleToolNames(roleId).filter(n => n.endsWith('_file')), [name]);
      const tool = tools.get(name);
      const { properties } = tool.parameters;
      assert.deepEqual(properties.action.enum, ['list', 'read', ...edits]);
      assert.equal('content' in properties, edits.includes('write'));
      assert.equal('oldText' in properties, edits.includes('patch'));
      assert.equal('newText' in properties, edits.includes('patch'));
      const result = await tool.execute({ context, action: 'read', path: 'versions/v1/manuscript/main.tex',
        start_line: 2, end_line: 2, line_numbers: true });
      assert.equal(result.details.content, '2: \\begin{document}', name);
    }
    const denied = await tools.get('paper_writer_file').execute({ context: ctxReferee, action: 'write',
      path: 'versions/v1/manuscript/main.tex', content: 'forged' });
    assert.equal(denied.details.error.code, 'PAPER_TOOL_FORBIDDEN');
    assert.match(await paperStore.readText('paper-1e', 'versions/v1/manuscript/main.tex'), /Theorem 1 holds/);
    await dispose();

    await assert.rejects(() => handlers.paper_review_file({ action: 'read', path: 'NARRATIVE.md' }, ctxReferee), { code: 'PAPER_FILE_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_writer_file({ action: 'write', path: 'BRIEF.md', content: 'hack' }, ctxWriter), { code: 'PAPER_FILE_FORBIDDEN' });
    const listRef = await handlers.paper_review_file({ action: 'list' }, ctxReferee);
    assert.ok(!listRef.files.includes('NARRATIVE.md'));
    assert.ok(!listRef.files.includes('OUTLINE.md'));
    assert.ok(listRef.files.includes('versions/v1/manuscript/main.tex'));

    assert.ok(listRef.files.every(file => file.startsWith('versions/v1/manuscript/')));
    for (const [ctx, path] of [[ctxReferee, 'BRIEF.md'], [ctxReferee, 'versions/v2/manuscript/main.tex'],
      [ctxReader, 'versions/v1/reviews/diagnosis-unrelated.json'], [ctxReader, 'BRIEF.md']]) {
      const read = ctx === ctxReferee ? handlers.paper_review_file : handlers.paper_reader_file;
      await assert.rejects(read({ action: 'read', path }, ctx), { code: 'PAPER_FILE_FORBIDDEN' });
    }
    await assert.rejects(handlers.paper_reader_file({ action: 'write', path: 'versions/v1/reviews/diagnosis-other.json',
      content: '{}' }, ctxReader), { code: 'PAPER_FILE_FORBIDDEN' });
    await handlers.paper_reader_file({
      action: 'write',
      path: 'versions/v1/reviews/diagnosis-v1.json',
      content: JSON.stringify({ mode: 'skeleton-check', frictionPoints: [] }),
    }, ctxReader);
    await assert.rejects(() => handlers.paper_reader_file({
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

    const oldReview = { round: 1, verdict: 'accept', summary: 'Previous text', issues: [] };
    for (const verdict of ['reject', 'major-revision']) {
      await assert.rejects(handlers.paper_review_submit({ ...oldReview, verdict }, ctxReferee), { code: 'PAPER_REVIEW_INVALID_INPUT' });
    }
    const main = 'versions/v1/manuscript/main.tex';
    const original = await paperStore.readText('paper-1e', main);
    await handlers.paper_writer_file({ action: 'write', path: main, content: original + 'New theorem.' }, ctxWriter);
    await assert.rejects(handlers.paper_review_submit(oldReview, ctxReferee), { code: 'PAPER_DIGEST_MISMATCH' });
    await handlers.paper_writer_file({ action: 'write', path: main, content: original }, ctxWriter);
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

    assert.equal(receipt.review.runId, 'ref-1');
    await assert.rejects(handlers.paper_review_submit(oldReview, ctxReferee), { code: 'PAPER_REVIEW_INVALID_INPUT' });
    assert.equal((await paperStore.readJson('paper-1e', ref1.jsonPath)).verdict, 'major-revision');
    await bindReferee(2);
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
      stage: 'revision', entries: [{ key: 'RefA', status: 'user_accepted' }],
    }, ctxCitation), { code: 'PAPER_LEDGER_INVALID_INPUT' });

    const beforeUpdate = await paperStore.readText('paper-1e', 'REFERENCE_LEDGER.json');
    for (const extra of [{ stage: 'revision', round: 1 }, { stage: 'audit', auditVerdict: 'pass' }]) {
      await assert.rejects(handlers.paper_ledger_update({ ...extra, entries: [{ key: 'Foo', status: 'verified' }] }, ctxCitation),
        { code: 'PAPER_LEDGER_INVALID_INPUT' });
      assert.equal(await paperStore.readText('paper-1e', 'REFERENCE_LEDGER.json'), beforeUpdate);
    }
    const ledRes = await handlers.paper_ledger_update({
      stage: 'revision',
      entries: [{ key: 'RefA', status: 'verified', title: 'Paper A', year: '2020', arxiv: '2001.00001' }],
    }, ctxCitation);
    assert.equal(ledRes.countsByStatus.verified, 1);
    assert.equal(ledRes.roundPath, undefined);
    assert.equal(receipt.ledger.stage, 'revision');
    assert.equal(receipt.ledger.runId, 'cite-1');
    assert.ok(!(await paperStore.listFiles('paper-1e')).some(path => path.includes('citation-round')));
    bindings.register({ ...ctxWriter, paperId: 'paper-1e', roleId: 'paper-writer', activeVersion: 'v1',
      parallel: true, assignedFiles: new Set(['versions/v1/manuscript/section.tex']), receipt });
    await assert.rejects(handlers.paper_writer_file({ action: 'write', path: main, content: 'oops' }, ctxWriter), { code: 'PAPER_FILE_FORBIDDEN' });
    await assert.rejects(handlers.paper_compile({}, ctxWriter), { code: 'PAPER_TOOL_FORBIDDEN' });
    const section = 'versions/v1/manuscript/section.tex';
    await handlers.paper_writer_file({ action: 'write', path: section, content: 'Section' }, ctxWriter);
    assert.ok(receipt.files.has(section));
    assert.equal(ledRes.missingFromLedgerKeys, undefined);
    const { citationDigest } = await paperStore.computeManuscriptDigest('paper-1e', 'v1', { includeCitationSources: true });
    bindings.register({ ...ctxCitation, paperId: 'paper-1e', roleId: 'paper-citation', activeVersion: 'v1',
      stage: 'audit', round: 1, runId: 'cite-2', recheckDigest: citationDigest, receipt });
    const submit = () => handlers.paper_ledger_update({ stage: 'audit', auditVerdict: 'pass',
      auditSummary: 'Checked RefA against the cited theorem.' }, ctxCitation);
    const audit = await submit();
    assert.deepEqual(audit.missingFromLedgerKeys, []);
    assert.equal(receipt.ledger.audit.runId, 'cite-2');
    await assert.rejects(submit(), { code: 'PAPER_LEDGER_INVALID_INPUT' });
    // Reader can write diagnosis-*.json even on a frozen READY version (post-delivery checkup)
    const { digest } = await paperStore.computeManuscriptDigest('paper-1e', 'v1');
    await paperStore.promoteVersion('paper-1e', 'v1', { manuscriptDigest: digest });
    bindReader('versions/v1/reviews/diagnosis-v1-post-delivery.json', 'delivery-checkup');
    const postFreezeDiag = await handlers.paper_reader_file({
      action: 'write',
      path: 'versions/v1/reviews/diagnosis-v1-post-delivery.json',
      content: JSON.stringify({ mode: 'delivery-checkup', summary: 'Clean overall.', issues: [], untouchedSections: ['sections/intro.tex'] }),
    }, ctxReader);
    assert.equal(postFreezeDiag.ok, true);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('evaluateReadinessGate supports Stage 5 diff-driven revisionScope (prose_only / citation_only / math)', () => {
  const digest = 'c'.repeat(64);
  const cleanCompile = {
    ok: true,
    pdfBytes: 2048,
    pdfPages: 10,
    manuscriptDigest: digest,
    warnings: { undefinedRefs: 0, undefinedCites: 0, overfullBoxes: 0 },
  };
  const cleanScan = scanManuscriptTex([{ path: 'main.tex', text: 'See \\cite{A}.\n' }]);
  const cleanHeadlines = { valid: true, checkedCount: 1, invalid: [] };
  const cleanLedger = { entries: [{ key: 'A', status: 'verified' }] };
  const cleanCitAudit = [{ round: 1, stage: 'audit', verdict: 'pass', manuscriptDigest: digest, citationDigest: 'd'.repeat(64), issues: [] }];

  // v1 draft ALWAYS requires referee even if someone passes prose_only
  const v1Blocked = evaluateReadinessGate({
    manuscriptDigest: digest,
    citationDigest: 'd'.repeat(64),
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: cleanCitAudit,
    refereeReviews: [],
    pipeline: 'draft',
    revisionScope: 'prose_only',
  });
  assert.equal(v1Blocked.ready, false);
  assert.equal(v1Blocked.revisionScope, 'math');

  const base = { citationDigest: 'd'.repeat(64), bodyDigest: 'body', texDigest: 'text' };
  // Only revisions with matching evidence from the frozen base can inherit a review.
  const v2Prose = evaluateReadinessGate({
    manuscriptDigest: digest,
    citationDigest: 'd'.repeat(64),
    base, bodyDigest: 'body',
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    refereeReviews: [],
    pipeline: 'polish',
    revisionScope: 'prose_only',
  });
  assert.equal(v2Prose.ready, true);
  assert.equal(v2Prose.revisionScope, 'prose_only');

  // Stage 5 polish with citation_only requires both verified ledger AND Stage 4/5 citation audit
  const v2CitBlocked = evaluateReadinessGate({
    manuscriptDigest: digest,
    citationDigest: 'd'.repeat(64),
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: { entries: [{ key: 'A', status: 'unverified' }] },
    citationReviews: cleanCitAudit,
    refereeReviews: [],
    pipeline: 'polish',
    base, texDigest: 'text',
    revisionScope: 'citation_only',
  });
  assert.equal(v2CitBlocked.ready, false);

  const v2CitPass = evaluateReadinessGate({
    manuscriptDigest: digest,
    citationDigest: 'd'.repeat(64),
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: cleanCitAudit,
    refereeReviews: [],
    pipeline: 'polish',
    base, texDigest: 'text',
    revisionScope: 'citation_only',
  });
  assert.equal(v2CitPass.ready, true);

  // Stage 5 polish with math scope requires fresh referee
  const v2MathBlocked = evaluateReadinessGate({
    manuscriptDigest: digest,
    citationDigest: 'd'.repeat(64),
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: cleanCitAudit,
    refereeReviews: [],
    pipeline: 'polish',
    revisionScope: 'math',
  });
  assert.equal(v2MathBlocked.ready, false);
});

test('evaluateReadinessGate separates Stage 0 ledger existence from Stage 4 citation audit and uses texDigest for Blind Referee', () => {
  const digest = 'a'.repeat(64);
  const texDigest = 't'.repeat(64);
  const citDigest = 'z'.repeat(64);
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
  const cleanCitAudit = [{ round: 1, stage: 'audit', verdict: 'pass', manuscriptDigest: digest, citationDigest: citDigest, issues: [] }];
  const cleanRef = [{ round: 1, manuscriptDigest: digest, texDigest, issues: [], resolutions: [] }];

  // All clean -> READY
  const g1 = evaluateReadinessGate({
    manuscriptDigest: digest,
    texDigest,
    citationDigest: citDigest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: cleanCitAudit,
    refereeReviews: cleanRef,
  });
  assert.equal(g1.ready, true);
  assert.equal(g1.stamp, 'READY');
  assert.equal(g1.warnings.length, 1); // overfull hbox is soft warning

  // Verified ledger WITHOUT Stage 4 citation audit blocks READY
  const gNoCitAudit = evaluateReadinessGate({
    manuscriptDigest: digest,
    texDigest,
    citationDigest: citDigest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: [],
    refereeReviews: cleanRef,
  });
  assert.equal(gNoCitAudit.ready, false);
  assert.ok(gNoCitAudit.blockers.some(b => b.gate === 'citation' && /No Stage 4 manuscript citation audit/.test(b.message)));

  // Stage 4 citation audit flagging in-text prose overstatement blocks READY even though ledger entry is verified
  const gCitOverclaim = evaluateReadinessGate({
    manuscriptDigest: digest,
    texDigest,
    citationDigest: citDigest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: [{
      round: 1,
      stage: 'audit',
      verdict: 'issues-found',
      manuscriptDigest: digest,
      citationDigest: citDigest,
      issues: [{ key: 'A', severity: 'must-fix', problem: 'Prose turns a conjecture into an established theorem.' }],
    }],
    refereeReviews: cleanRef,
  });
  assert.equal(gCitOverclaim.ready, false);
  assert.ok(gCitOverclaim.blockers.some(b => b.gate === 'citation' && /discrepancy/.test(b.message)));

  // Pure refs.bib edit changes manuscriptDigest & citationDigest, leaves texDigest UNCHANGED -> Referee stays FRESH!
  const bibOnlyNewDigest = 'f'.repeat(64);
  const bibOnlyNewCitDigest = 'e'.repeat(64);
  const gBibOnlyUpdated = evaluateReadinessGate({
    manuscriptDigest: bibOnlyNewDigest,
    texDigest, // unchanged!
    citationDigest: bibOnlyNewCitDigest,
    compileSummary: { ...cleanCompile, manuscriptDigest: bibOnlyNewDigest },
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: [{ round: 2, stage: 'audit', verdict: 'pass', manuscriptDigest: bibOnlyNewDigest, citationDigest: bibOnlyNewCitDigest, issues: [] }],
    refereeReviews: cleanRef, // still Round 1 with original texDigest!
  });
  assert.equal(gBibOnlyUpdated.ready, true, 'pure refs.bib edit must not stale Blind Referee');
  assert.equal(gBibOnlyUpdated.stale.referee, false);

  // [GAP: ...] marker blocks READY
  const gapScan = scanManuscriptTex([{ path: 'main.tex', text: 'Proof: [GAP: missing bound] \\cite{A}.\n' }]);
  const gGap = evaluateReadinessGate({
    manuscriptDigest: digest,
    texDigest,
    citationDigest: citDigest,
    compileSummary: cleanCompile,
    texScan: gapScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: cleanCitAudit,
    refereeReviews: cleanRef,
  });
  assert.equal(gGap.ready, false);
  assert.equal(gGap.stamp, 'DRAFT');

  // Hallucinated citation cannot be waived
  const gHall = evaluateReadinessGate({
    manuscriptDigest: digest,
    texDigest,
    citationDigest: citDigest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: { entries: [{ key: 'A', status: 'hallucinated' }] },
    citationReviews: cleanCitAudit,
    refereeReviews: cleanRef,
    waivedIssues: [{ issueId: 'A', reason: 'trying to waive' }],
  });
  assert.equal(gHall.ready, false);

  // Open REF-1 must-fix can be waived by explicit human override
  const refWithIssue = [{
    round: 1,
    manuscriptDigest: digest,
    texDigest,
    issues: [{ id: 'REF-1', severity: 'must-fix', category: 'notation', problem: 'Symbol clash', suggestion: 'Rename' }],
    resolutions: [],
  }];
  for (const verdict of ['reject', 'major-revision']) {
    const assess = (refereeReviews, waivedIssues = []) => evaluateReadinessGate({
      manuscriptDigest: digest, texDigest, citationDigest: citDigest, compileSummary: cleanCompile,
      texScan: cleanScan, headlineCheck: cleanHeadlines, ledger: cleanLedger, citationReviews: cleanCitAudit,
      refereeReviews, waivedIssues,
    });
    const empty = { ...refWithIssue[0], verdict, issues: [] };
    const contradictory = assess([empty]);
    assert.deepEqual(contradictory.blockers.map(b => [b.gate, b.waivable]), [['referee', false]]);
    const carry = { ...empty, round: 2, resolutions: [{ issueId: 'REF-1', status: 'still-open', note: 'Unchanged' }] };
    const rounds = [refWithIssue[0], carry];
    assert.deepEqual(assess(rounds).blockers.map(b => b.issueIds), [['REF-1']]);
    assert.equal(assess(rounds, [{ issueId: 'REF-1', reason: 'Established convention' }]).ready, true);
  }
  const gBlocked = evaluateReadinessGate({
    manuscriptDigest: digest,
    texDigest,
    citationDigest: citDigest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: cleanCitAudit,
    refereeReviews: refWithIssue,
  });
  assert.equal(gBlocked.ready, false);

  const gWaived = evaluateReadinessGate({
    manuscriptDigest: digest,
    texDigest,
    citationDigest: citDigest,
    compileSummary: cleanCompile,
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: cleanCitAudit,
    refereeReviews: refWithIssue,
    waivedIssues: [{ issueId: 'REF-1', reason: 'Author prefers standard notation' }],
  });
  assert.equal(gWaived.ready, true);
  assert.equal(gWaived.waivedApplied.length, 1);

  // A stale review needs matching body evidence and confirmation. Citation freshness is independent.
  const newDigest = 'b'.repeat(64);
  const newTexDigest = 'u'.repeat(64);
  const newCitDigest = 'v'.repeat(64);
  const freshCitAfterEdit = [{ round: 2, stage: 'audit', verdict: 'pass', manuscriptDigest: newDigest, citationDigest: newCitDigest, issues: [] }];
  const gStaleBlocked = evaluateReadinessGate({
    manuscriptDigest: newDigest,
    texDigest: newTexDigest,
    citationDigest: newCitDigest,
    compileSummary: { ...cleanCompile, manuscriptDigest: newDigest },
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: freshCitAfterEdit,
    refereeReviews: cleanRef,
    confirmMicroEdit: false,
  });
  assert.equal(gStaleBlocked.ready, false);
  assert.equal(gStaleBlocked.stale.referee, true);

  const gStaleConfirmed = evaluateReadinessGate({
    bodyDigest: 'same',
    manuscriptDigest: newDigest,
    texDigest: newTexDigest,
    citationDigest: newCitDigest,
    compileSummary: { ...cleanCompile, manuscriptDigest: newDigest },
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: freshCitAfterEdit,
    refereeReviews: [{ ...cleanRef[0], bodyDigest: 'same' }],
    confirmMicroEdit: true,
    staleDiffSummary: 'Added an editorial comment.',
  });
  assert.equal(gStaleConfirmed.ready, true);
  assert.ok(gStaleConfirmed.warnings.some(w => w.includes('micro-edit confirmation')));

  // confirmMicroEdit must NEVER waive a stale citation audit
  const gStaleCitStillBlocked = evaluateReadinessGate({
    manuscriptDigest: newDigest,
    texDigest: newTexDigest,
    citationDigest: newCitDigest,
    compileSummary: { ...cleanCompile, manuscriptDigest: newDigest },
    texScan: cleanScan,
    headlineCheck: cleanHeadlines,
    ledger: cleanLedger,
    citationReviews: cleanCitAudit, // stale citationDigest!
    bodyDigest: 'same',
    refereeReviews: [{ ...cleanRef[0], bodyDigest: 'same' }],
    confirmMicroEdit: true,
    staleDiffSummary: 'trying to bypass citation audit',
  });
  assert.equal(gStaleCitStillBlocked.ready, false);
  assert.equal(gStaleCitStillBlocked.stale.citation, true);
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

test('B32 scan explicit unfinished markers in raw TeX with source coordinates', () => {
  const text = ['A spectral gap. % ordinary comment', 'At 10\\% compare [GAP analysis].', '[GAP: missing]',
    '  [GAP]', '[GAP:', '  later]', '% [GAP: comment]', '% PROOF_TODO', 'TODO:', 'FIXME:'].join('\n');
  const scan = scanManuscriptTex([{ path: 'part.tex', text }]);
  for (const extension of ['TEX', 'inc', 'sty', 'def', 'cls', 'clo']) {
    const file = 'sections/part.' + extension;
    const { forbiddenMarkers } = scanManuscriptTex([{ path: file, text }]);
    assert.deepEqual(forbiddenMarkers, scan.forbiddenMarkers.map(marker => ({ ...marker, file })));
  }
  assert.deepEqual(scan.forbiddenMarkers.map(x => [x.file, x.line, x.column]),
    [3,4,5,7,8,9,10].map((line, i) => ['part.tex', line, [1,3,1,3,3,1,1][i]]));
  assert.equal(scanManuscriptTex([{ path: 'part.tex', text: '% No known gap.\nA gap estimate holds for $x$.\n50\\% of cases.\n' }]).forbiddenMarkers.length, 0);
});
