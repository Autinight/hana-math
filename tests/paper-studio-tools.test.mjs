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

test('bound authors edit their own files and only independent reviewers can submit evidence for the current text', async () => {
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

    const readQuery = createProjectReadQuery({ dataDir });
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

    const handlers = createPaperToolHandlers({ paperStore, readQuery, sourceReader, bindings });

    // Referee and Reader are strictly forbidden from source tools
    await assert.rejects(() => handlers.paper_source_graph({ action: 'skeleton' }, ctxReferee), { code: 'PAPER_TOOL_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_source_memory({ action: 'project_docs' }, ctxReferee), { code: 'PAPER_TOOL_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_source_graph({ action: 'skeleton' }, ctxReader), { code: 'PAPER_TOOL_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_review_submit({ round: 1, verdict: 'accept', summary: 'ok', issues: [] }, ctxReader), { code: 'PAPER_TOOL_FORBIDDEN' });

    // paper_source_memory always sets authority="non-canonical-memory"
    const memRes = await handlers.paper_source_memory({ action: 'project_docs' }, ctxWriter);
    assert.equal(memRes.authority, NON_CANONICAL_MEMORY_AUTHORITY);
    assert.equal(memRes.projectId, 'project-s');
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
    for (const name of ['REFERENCE_LEDGER.json', 'versions/v1/manuscript/main.tex', 'versions/v1/reviews/referee-round-1.json',
      'versions/v1/builds/latest/summary.json', 'paper.json']) {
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
    }, { handlers: { ...handlers, async paper_dispatch() {
      throw Object.assign(new Error('private project path'), { code: 'REFINEMENT_PROJECT_GOAL_ACTIVE' });
    } } });
    for (const [context, name, edits] of [
      [ctxEditor, 'paper_file', ['write', 'patch']],
      [ctxWriter, 'paper_writer_file', ['write', 'patch']],
      [ctxReferee, 'paper_review_file', []],
      [ctxCitation, 'paper_citation_file', []],
      [ctxReader, 'paper_reader_file', ['write']],
    ]) {
      const { roleId } = await bindings.resolve(context);
      const tool = tools.get(name);
      assert.ok(paperRoleToolNames(roleId).includes(name));
      for (const edit of ['write', 'patch']) assert.equal(tool.parameters.properties.action.enum.includes(edit), edits.includes(edit));
      const result = await tool.execute({ context, action: 'read', path: 'versions/v1/manuscript/main.tex',
        start_line: 2, end_line: 2, line_numbers: true });
      assert.equal(result.details.content, '2: \\begin{document}', name);
    }
    const patch = { action: 'patch', path: 'versions/v1/manuscript/main.tex', old_text: 'Theorem 1 holds.', new_text: 'Lemma 1 holds.' };
    const denied = await tools.get('paper_writer_file').execute({ context: ctxReferee, ...patch });
    assert.equal(denied.details.error.code, 'PAPER_TOOL_FORBIDDEN');
    assert.match(await paperStore.readText('paper-1e', 'versions/v1/manuscript/main.tex'), /Theorem 1 holds/);
    const result = await tools.get('paper_dispatch').execute({ context: ctxEditor, action: 'list_proposals' });
    assert.equal(result.details.error.code, 'REFINEMENT_PROJECT_GOAL_ACTIVE');
    assert.doesNotMatch(JSON.stringify(result), /private project path|math_goal/);
    const patched = await tools.get('paper_writer_file').execute({ context: ctxWriter, ...patch });
    assert.equal(patched.details.ok, true, JSON.stringify(patched.details));
    assert.match(await paperStore.readText('paper-1e', patch.path), /Lemma 1 holds/);
    await handlers.paper_writer_file({ action: 'patch', path: patch.path, oldText: patch.new_text, newText: patch.old_text }, ctxWriter);
    await dispose();

    await assert.rejects(() => handlers.paper_review_file({ action: 'read', path: 'NARRATIVE.md' }, ctxReferee), { code: 'PAPER_FILE_FORBIDDEN' });
    await assert.rejects(() => handlers.paper_writer_file({ action: 'write', path: 'BRIEF.md', content: 'hack' }, ctxWriter), { code: 'PAPER_FILE_FORBIDDEN' });
    const listRef = await handlers.paper_review_file({ action: 'list' }, ctxReferee);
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

    // paper_review_submit validates schema, renders markdown, enforces Round 2 resolutions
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
    assert.match(ref1Md, /REF-1/);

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

    // paper_ledger_update checks citation agent statuses and \cite coverage
    await assert.rejects(() => handlers.paper_ledger_update({
      stage: 'revision', entries: [{ key: 'RefA', status: 'user_accepted' }],
    }, ctxCitation), { code: 'PAPER_LEDGER_INVALID_INPUT' });

    await assert.rejects(handlers.paper_ledger_update({ stage: 'revision', entries: [{ key: 'A', status: 'verified' }] },
      ctxEditor), { code: 'PAPER_TOOL_FORBIDDEN' });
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

test('unresolved review findings need explicit exceptions and citation evidence cannot be waived', () => {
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

  const check = changes => evaluateReadinessGate({
    manuscriptDigest: digest, texDigest, citationDigest: citDigest, compileSummary: cleanCompile,
    texScan: cleanScan, headlineCheck: cleanHeadlines, ledger: cleanLedger,
    citationReviews: cleanCitAudit, refereeReviews: cleanRef, ...changes,
  });
  assert.equal(check({}).ready, true, 'a layout warning is not a mathematical blocker');
  const overclaim = { ...cleanCitAudit[0], verdict: 'issues-found',
    issues: [{ key: 'A', severity: 'must-fix', problem: 'A conjecture is presented as an established theorem.' }] };
  for (const change of [
    { citationReviews: [] },
    { citationReviews: [overclaim] },
    { ledger: { entries: [{ key: 'A', status: 'hallucinated' }] }, waivedIssues: [{ issueId: 'A', reason: 'Ignore' }] },
    { citationDigest: 'b'.repeat(64), confirmMicroEdit: true, staleDiffSummary: 'Wording only' },
  ]) {
    const result = check(change);
    assert.ok(result.blockers.some(b => b.gate === 'citation' && !b.waivable), JSON.stringify(result.blockers));
  }

  // Open REF-1 must-fix can be waived by explicit human override
  const refWithIssue = [{
    round: 1,
    manuscriptDigest: digest,
    texDigest,
    issues: [{ id: 'REF-1', severity: 'must-fix', category: 'notation', problem: 'Symbol clash', suggestion: 'Rename' }],
    resolutions: [],
  }];
  for (const verdict of ['reject', 'major-revision']) {
    const assess = (refereeReviews, waivedIssues = []) => check({ refereeReviews, waivedIssues });
    const empty = { ...refWithIssue[0], verdict, issues: [] };
    const contradictory = assess([empty]);
    assert.deepEqual(contradictory.blockers.map(b => [b.gate, b.waivable]), [['referee', false]]);
    const carry = { ...empty, round: 2, resolutions: [{ issueId: 'REF-1', status: 'still-open', note: 'Unchanged' }] };
    const rounds = [refWithIssue[0], carry];
    assert.deepEqual(assess(rounds).blockers.map(b => b.issueIds), [['REF-1']]);
    assert.equal(assess(rounds, [{ issueId: 'REF-1', reason: 'Established convention' }]).ready, true);
  }
});

test('a blind review accepts optional location fields from a strict-schema client', () => {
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
});

test('report unfinished work at the source location without mistaking discussion of a gap for a marker', () => {
  const text = ['A spectral gap. % ordinary comment', 'At 10\\% compare [GAP analysis].', '[GAP: missing]',
    '  [GAP]', '[GAP:', '  later]', '% [GAP: comment]', '% PROOF_TODO', 'TODO:', 'FIXME:'].join('\n');
  const scan = scanManuscriptTex([{ path: 'part.tex', text }]);
  assert.deepEqual(scan.forbiddenMarkers.map(x => [x.file, x.line, x.column]),
    [3,4,5,7,8,9,10].map((line, i) => ['part.tex', line, [1,3,1,3,3,1,1][i]]));
  assert.equal(scanManuscriptTex([{ path: 'part.tex', text: '% No known gap.\nA gap estimate holds for $x$.\n50\\% of cases.\n' }]).forbiddenMarkers.length, 0);
});
