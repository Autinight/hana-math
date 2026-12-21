import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fixtureFactPage } from './fact-page-fixture.mjs';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPaperCompileService } from '../packages/hana-math/paper-compile-service.mjs';
import { createPaperEditorSession } from '../packages/hana-math/paper-studio/paper-editor-session.mjs';
import { computeUnifiedDiff } from '../packages/hana-math/paper-studio/paper-dispatch.mjs';

const MINIMAL_PDF = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n', 'latin1');

function hexId(n) {
  return String(n).padStart(16, '0');
}

function makeFact(id, statement, predecessors = [], externalRefs = []) {
  return {
    fact_id: id,
    predecessors,
    markdown: `---\nfact_id: ${id}\npredecessors: [${predecessors.join(', ')}]\nglossary_introduces: {}\nexternal_refs: ${JSON.stringify(externalRefs)}\n---\n\n## Statement\n${statement}\n\n## Proof\nComplete proof of ${id}.\n`,
  };
}

function makeMockCompiler(dataDir) {
  const texBin = '/Library/TeX/texbin/pdflatex';
  const bibBin = '/Library/TeX/texbin/bibtex';
  return createPaperCompileService({ dataDir }, {
    resolveExecutable: async candidates => (candidates.some(c => c.includes('bibtex'))
      ? { path: bibBin, mtimeMs: 1, size: 100 }
      : { path: texBin, mtimeMs: 1, size: 100 }),
    execCompiler: async (command, _args, options) => {
      if (command === bibBin) {
        await fs.writeFile(path.join(options.cwd, 'main.bbl'), '\\begin{thebibliography}{1}\n\\bibitem{FS2016} Fraser.\n\\end{thebibliography}\n');
        await fs.writeFile(path.join(options.cwd, 'main.blg'), 'This is BibTeX\n');
        return { exitCode: 0, signal: null, stdout: '', stderr: '' };
      }
      await fs.writeFile(path.join(options.cwd, 'main.aux'), '\\bibdata{refs}\n\\citation{FS2016}\n');
      await fs.writeFile(path.join(options.cwd, 'main.pdf'), MINIMAL_PDF);
      await fs.writeFile(path.join(options.cwd, 'main.fls'), `PWD ${options.cwd}\nINPUT ${path.join(options.cwd, 'main.tex')}\nOUTPUT ${path.join(options.cwd, 'main.pdf')}\n`);
      await fs.writeFile(path.join(options.cwd, 'main.log'), 'This is pdfTeX, Version 3.141592653\nOutput written on main.pdf (6 pages, 42 bytes).\n');
      return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    },
  });
}

async function checkRedelivery(papers, delivered, editor) {
  const { paperId, version, artifacts } = delivered;
  const fields = ['pdfPath', 'zipPath', 'manifestPath'];
  const readOriginals = () => Promise.all(fields.map(key => fs.readFile(artifacts[key])));
  const original = await readOriginals();
  for (const copy of [
    await papers.invoke({ action: 'deliver', paperId, version }),
    await papers.toolHandlers.paper_deliver({ version }, editor),
  ]) {
    assert.equal(copy.ready, true, JSON.stringify(copy.blockers));
    assert.equal(copy.promoted, false);
    assert.equal(copy.revisionScope, delivered.revisionScope);
    assert.deepEqual(copy.waivedApplied, delivered.waivedApplied);
    assert.deepEqual(copy.warnings, delivered.warnings);
    for (const key of fields) assert.equal(copy.artifacts[key], artifacts[key]);
    assert.deepEqual(await readOriginals(), original);
  }
}

test('citation audit and delivery share source and generated bibliography evidence without reviving discarded history', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-delivery-refs-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const messages = [];
  let valid = true;
  const papers = createPaperService({ dataDir }, {
    sourceReader: { verifyHeadlineFacts: async () => ({ valid }) },
    createEditorSession: async () => ({ sessionId: 'new-editor', sessionPath: '/new-editor' }),
    resolveRoleSelection: async role => ({ agentId: role }),
    sendEditorMessage: async (_sdk, _editor, text) => { messages.push(text); return { accepted: true }; },
    texCompiler: makeMockCompiler(dataDir),
  });
  const { store } = papers;
  const paperId = 'paper-delivery-refs';
  await store.createPaper({ paperId, sources: [{ projectId: 'p1', label: 'p1', headlineFactIds: [hexId(1)] }] });
  const ctx = { sessionPath: '/sessions/citation.jsonl' };
  const audit = async (activeVersion, round, entries = []) => {
    const { citationDigest } = await store.computeManuscriptDigest(paperId, activeVersion);
    papers.bindings.register({
      ...ctx, paperId, roleId: 'paper-citation', activeVersion, stage: 'audit', round,
      runId: `audit-${activeVersion}-${round}`, recheckDigest: citationDigest,
    });
    return papers.toolHandlers.paper_ledger_update({
      stage: 'audit', round, auditVerdict: 'pass', auditSummary: 'Checked every visible use and bibliography source.', entries,
    }, ctx);
  };
  const manuscript = 'versions/v1/manuscript';
  const build = 'versions/v1/builds/latest';
  await store.writeText(paperId, `${manuscript}/main.tex`, 'See \\cite{X}.');
  await store.writeText(paperId, `${manuscript}/extra.bib`, '@misc{Missing,title={Uncited}}');
  await store.writeText(paperId, `${manuscript}/.hidden/notes.bib`, '@misc{Hidden,title={Not shipped}}');
  await store.writeText(paperId, `${manuscript}/appendix.bbl`, '\\bibitem{Source} Source.');
  const first = await audit('v1', 1, [
    { key: 'X', status: 'verified', title: 'Good' },
    { key: 'Source', status: 'verified' },
    { key: 'Discarded', status: 'mismatch', verificationNote: 'Wrong title', correctedBibtex: '@book{Discarded,title={Wrong}}' },
  ]);
  assert.equal(first.auditVerdict, 'issues-found');
  assert.deepEqual(first.missingFromLedgerKeys, ['Missing']);
  assert.deepEqual(first.syncedBibKeys, ['X']);
  await store.writeText(paperId, `${manuscript}/extra.bib`, '% removed from source');
  const { digest } = await store.computeManuscriptDigest(paperId, 'v1');
  await store.writeJson(paperId, 'versions/v1/reviews/referee-round-1.json', { round: 1, manuscriptDigest: digest, issues: [] });
  await store.writeFileRaw(paperId, `${build}/main.pdf`, MINIMAL_PDF);
  const summary = { ok: true, pdfBytes: MINIMAL_PDF.length, manuscriptDigest: digest, bblGenerated: true };
  await store.writeJson(paperId, `${build}/summary.json`, summary);
  await store.writeText(paperId, `${build}/main.bbl`, '\\bibitem{Discarded} Wrong.');
  const second = await audit('v1', 2);
  assert.equal(second.auditVerdict, 'issues-found');
  assert.deepEqual(second.deliveryKeys, ['Discarded', 'Source', 'X']);
  const blocked = await papers.deliver({ paperId });
  assert.equal(blocked.ready, false);
  assert.ok(blocked.artifacts.includesBbl);
  assert.ok(blocked.blockers.some(b => !b.waivable && b.message.includes('Discarded')));

  // compileDirectory does not delete main.bbl when the next compilation produces none.
  // A fresh version has its own round budget. The old bibliography is still on disk.
  await store.createVersion(paperId, { baseVersion: 'v1' });
  const next = 'versions/v2/builds/latest';
  await store.writeFileRaw(paperId, `${next}/main.pdf`, MINIMAL_PDF);
  await store.writeText(paperId, `${next}/main.bbl`, '\\bibitem{Discarded} Wrong.');
  await store.writeJson(paperId, `${next}/summary.json`, { ...summary, bblGenerated: false });
  await store.writeJson(paperId, 'versions/v2/reviews/referee-round-1.json', { round: 1, manuscriptDigest: digest, issues: [] });
  const final = await audit('v2', 1);
  assert.equal(final.auditVerdict, 'pass');
  const record = await store.readJson(paperId, final.roundPath);
  assert.deepEqual(record.citedKeys, ['X']);
  assert.deepEqual(record.deliveryKeys, ['Source', 'X']);
  assert.ok(record.citationWarnings.some(w => w.includes('Discarded')));
  const history = (await store.readJson(paperId, 'REFERENCE_LEDGER.json')).entries.find(e => e.key === 'Discarded');
  assert.equal(history.status, 'mismatch');
  assert.equal(history.verificationNote, 'Wrong title');
  const ready = await papers.deliver({ paperId });
  assert.equal(ready.stamp, 'READY');
  assert.ok(ready.warnings.some(w => w.includes('Discarded')));
  assert.ok(ready.artifacts.zipEntries.includes('appendix.bbl'));
  assert.ok(!ready.artifacts.zipEntries.includes('main.bbl'));
  assert.ok(!ready.artifacts.zipEntries.includes('.hidden/notes.bib'));
  assert.equal(ready.nextHint, undefined);
  assert.equal(messages.length, 0);

  // An external promotion without an Editor can hand over once at the next resume.
  await papers.resume({ paperId });
  assert.match(messages[0], /^Frozen version v2\.[\s\S]*Request one delivery-checkup reading for v2\./);
  await papers.resume({ paperId });
  assert.doesNotMatch(messages[1], /Request one|Stage 0/);
  const manifest = await fs.readFile(ready.artifacts.manifestPath, 'utf8');
  valid = false;
  const recheck = await papers.deliver({ paperId });
  assert.equal(recheck.ready, false);
  assert.equal(recheck.frozen, true);
  assert.equal(recheck.currentVersion, 'v2');
  assert.equal(recheck.stamp, 'READY');
  assert.equal(await fs.readFile(ready.artifacts.manifestPath, 'utf8'), manifest);
});

test('citation recheck uses its own verified source, not a referee snapshot or an intervening edit', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-local-citation-'));
  const paperId = 'paper-recheck', editor = { sessionPath: '/ed' }, citation = { sessionPath: '/cit' };
  const main = 'versions/v1/manuscript/main.tex';
  const claim = 'The bound is due to X \\cite{X}.\n\n';
  const prompts = [];
  const files = createPaperStore({ dataDir });
  let onAudit, changeBib = false;
  const papers = createPaperService({ dataDir }, {
    paperStore: { ...files, async readText(id, file) {
      if (changeBib && file.endsWith('/refs.bib')) {
        changeBib = false;
        await files.writeText(id, file, '@misc{X,title={A different source}}');
      }
      return files.readText(id, file);
    } },
    resolveRoleSelection: async role => ({ agentId: role }),
    sessions: { start(input) {
      prompts.push(input.prompt);
      const done = input.onBound(citation).then(async () => {
        await onAudit?.();
        return { state: 'completed' };
      });
      return { done, stop: async () => {} };
    } },
  });
  t.after(async () => { await papers.dispose(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const { store, toolHandlers: h } = papers;
  await store.createPaper({ paperId, sources: [{ projectId: 'p1', label: 'p1', headlineFactIds: [hexId(1)] }] });
  papers.bindings.register({ ...editor, paperId, roleId: 'paper-editor', activeVersion: 'v1' });
  const dispatch = () => h.paper_dispatch({ role: 'citation', task: 'Check attribution', stage: 'audit' }, editor);
  const submit = (overrides = {}) => h.paper_ledger_update({ stage: 'audit', auditVerdict: 'pass', auditSummary: 'Checked attribution against the source.', entries: [], ...overrides }, citation);
  const write = suffix => store.writeText(paperId, main, claim + suffix);
  await write('Their theorem applies only to embedded surfaces.');
  onAudit = () => submit({ entries: [{ key: 'X', title: 'Bounds', status: 'verified' }] });
  assert.equal((await dispatch()).citationAuditSummary.verdict, 'pass');
  await write('Their theorem applies to all immersed surfaces.');
  onAudit = async () => {
    await assert.rejects(submit({ auditVerdict: null }), { code: 'PAPER_LEDGER_INVALID_INPUT' });
    await write('In that paper the authors also establish the equality case.');
    await assert.rejects(submit(), { code: 'PAPER_DIGEST_MISMATCH' });
  };
  const stale = await dispatch();
  assert.equal(stale.ok, true, JSON.stringify(stale));
  assert.equal(stale.citationAuditSummary.recorded, false);
  assert.match(stale.finalText, /expected citation audit for v1 is unconfirmed/);
  assert.match(prompts.at(-1), /-Their theorem applies only to embedded surfaces\./);
  assert.match(prompts.at(-1), /\+Their theorem applies to all immersed surfaces\./);
  let syncError;
  onAudit = async () => {
    changeBib = true;
    await submit({ entries: [{ key: 'Y', title: 'Added reference', status: 'verified' }] })
      .catch(error => { syncError = error.code; });
  };
  const raced = await dispatch();
  assert.equal(syncError, 'PAPER_DIGEST_MISMATCH');
  assert.equal(raced.citationAuditSummary.recorded, false);
  assert.equal(await store.readText(paperId, 'versions/v1/manuscript/refs.bib'), '@misc{X,title={A different source}}');
  onAudit = null;
  await write('Long change. '.repeat(5000));
  await dispatch();
  assert.match(prompts.at(-1), /Check every cited claim/);
  await store.writeJson(paperId, 'versions/v1/reviews/snapshot-citation.json', { 'main.tex': 'Unrelated version' });
  await write('Another claim.');
  await dispatch();
  assert.match(prompts.at(-1), /Check every cited claim/);
  assert.doesNotMatch(prompts.at(-1), /Unrelated version/);
});

test('createPaperEditorSession creates home/public session and falls back cleanly from Hana 1.6.40+ task to 1.6.31 wait_for_tasks', async () => {
  const attempts = [];
  const sdk = {
    sessions: {
      create: async input => {
        assert.equal(input.namespace, 'home');
        assert.equal(Object.hasOwn(input, 'visibility'), false);
        assert.equal(Object.hasOwn(input, 'title'), false);
        return { sessionId: 'ed-1', sessionPath: '/home/ed-1.jsonl', namespace: 'home', visibility: 'public' };
      },
      setActiveTools: async ({ toolNames }) => {
        attempts.push(toolNames);
        if (toolNames.includes('task')) {
          throw Object.assign(new Error('session tool selection contains unavailable tool names: task'), {
            code: 'APP_HOST_ERROR',
            operation: 'session:set-active-tools',
          });
        }
        return { sessionId: 'ed-1', toolNames, effective: 'current' };
      },
    },
  };
  const session = await createPaperEditorSession(sdk, {
    paperId: 'paper-compat',
    title: 'Compat Check',
    cwd: '/tmp/paper-compat',
    selection: { agentId: 'hana-math-paper-editor', model: { provider: 'openai', id: 'gpt-5' } },
  });
  assert.equal(session.namespace, 'home');
  assert.equal(session.visibility, 'public');
  assert.equal(session.toolSelection.compatibility, 'hana-1.6.31');
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].includes('task'));
  assert.ok(attempts.every(names => !names.includes('read')));
  assert.ok(attempts[1].includes('wait_for_tasks'));
  assert.ok(!attempts[0].includes('web_search') && !attempts[0].includes('web_fetch'), 'paper-editor must use read-only Matlas, not general web search');
  assert.ok(attempts[0].includes('search_arxiv_theorems'));
});

test('full dual-pipeline lifecycle: Pipeline A (v1 READY) -> Pipeline B (v2 DRAFT -> v2 READY) with cold-start Round 2 diff, blind referee isolation, and immutable version freeze', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-e2e-'));
  await fs.mkdir(path.join(dataDir, 'context/projects/project-geo/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'context/projects/project-geo/shared/fact_graph'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'context/projects/project-geo/main/PROBLEM.md'), '# Geometric Inequality\n');
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-geo.json'),
    JSON.stringify({ state: 'completed', completion: { at: 1700000000000, factIds: [hexId(2)] } }));

  const facts = {
    [hexId(1)]: makeFact(hexId(1), 'Base Lemma.', [], [{ key: 'FS2016', authors: ['A. Fraser'], year: 2016, title: 'Sharp bounds', arxiv: '1209.3789' }]),
    [hexId(2)]: makeFact(hexId(2), 'Main Theorem.', [hexId(1)]),
  };

  const editorMessages = [];
  const stagedAttachments = [];
  const dispatchedInputs = [];

  const sdk = {
    dataDir,
    sessions: {
      create: async input => ({ sessionId: `sess-${input.kind}`, sessionPath: `/sessions/${input.kind}.jsonl` }),
      setActiveTools: async ({ sessionId, toolNames }) => ({ sessionId, toolNames, effective: 'current' }),
      send: async input => { editorMessages.push(input); return { accepted: true }; },
    },
    resources: {
      stage: async req => {
        const fileId = `sf-${stagedAttachments.length + 1}`;
        stagedAttachments.push({ ...req, fileId });
        return { resource: { kind: 'session-file', fileId, sessionId: 'sess-editor' } };
      },
    },
  };

  let paperService;
  const mockSessions = {
    start(input) {
      dispatchedInputs.push(input);
      const sessionPath = `/sub/${input.role}-${dispatchedInputs.length}.jsonl`;
      const done = (async () => {
        await input.onBound({ sessionId: `sub-${dispatchedInputs.length}`, sessionPath });
        const ctx = { sessionPath };
        const h = paperService.toolHandlers;

        if (input.role === 'paper-writer') {
          if (input.prompt.includes('Draft Intro')) {
            await h.paper_writer_file({ action: 'write', path: 'versions/v1/manuscript/main.tex', content: '\\documentclass{amsart}\n\\input{macros}\n\\begin{document}\n\\input{sections/01-intro}\n\\input{sections/02-main}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n' }, ctx);
            await h.paper_writer_file({ action: 'write', path: 'versions/v1/manuscript/sections/01-intro.tex', content: 'Intro citing \\cite{FS2016}.\n' }, ctx);
          } else if (input.prompt.includes('Draft Main')) {
            await h.paper_writer_file({ action: 'write', path: 'versions/v1/manuscript/sections/02-main.tex', content: 'Theorem: X holds (hypothesis omitted).\n' }, ctx);
          } else if (input.prompt.includes('Fix AUD-1')) {
            assert.ok(input.toolNames.includes('paper_compile'));
            await assert.rejects(h.paper_writer_file({ action: 'write', path: 'versions/v1/manuscript/main.tex',
              content: 'unassigned' }, ctx), { code: 'PAPER_FILE_FORBIDDEN' });
            await h.paper_writer_file({ action: 'patch', path: 'versions/v1/manuscript/sections/02-main.tex', oldText: '(hypothesis omitted)', newText: 'under smoothness hypothesis' }, ctx);
            await h.paper_compile({}, ctx);
          } else if (input.prompt.includes('Polish refactor')) {
            await h.paper_writer_file({ action: 'patch', path: 'versions/v2/manuscript/sections/01-intro.tex', oldText: 'Intro citing', newText: 'Clear roadmap and intro citing' }, ctx);
            await h.paper_compile({}, ctx);
          }
        } else if (input.role === 'paper-citation') {
          const { stage, round } = await paperService.bindings.resolve(ctx);
          const isPreDraft = stage === 'pre_draft';
          if (isPreDraft) {
            await h.paper_ledger_update({
              stage: 'pre_draft',
              entries: [{
                key: 'FS2016',
                status: 'verified',
                role: 'origin',
                motivation: 'Intro: foundational 2D case.',
                verifiedNote: 'Invent. Math. 2016, Theorem 3.3.',
                title: 'Sharp bounds',
                authors: ['A. Fraser'],
                year: '2016',
                arxiv: '1209.3789',
              }],
            }, ctx);
          } else {
            await h.paper_ledger_update({
              stage: 'audit',
              round,
              auditVerdict: 'pass',
              auditSummary: 'All in-text citations match verified sources.',
              entries: [],
            }, ctx);
          }
        } else if (input.role === 'paper-referee') {
          // Strict blind isolation: zero source tools, no NARRATIVE/OUTLINE in prompt
          assert.ok(!input.toolNames.includes('paper_source_graph'));
          assert.ok(!input.toolNames.includes('paper_source_memory'));
          assert.doesNotMatch(input.prompt, /NARRATIVE\.md/);
          const { round, pipeline } = await paperService.bindings.resolve(ctx);
          assert.match(input.prompt, new RegExp(`Blind mathematical review · round ${round}`));
          if (round === 1 && pipeline === 'draft') {
            await h.paper_review_submit({
              round: 1,
              verdict: 'major-revision',
              summary: 'Missing smoothness hypothesis in Sec 2.',
              issues: [{
                id: 'REF-1',
                severity: 'must-fix',
                category: 'hypothesis-mismatch',
                location: { file: 'manuscript/sections/02-main.tex', startLine: 1, endLine: 1, quote: 'hypothesis omitted' },
                problem: 'Smoothness hypothesis missing.',
                suggestion: 'Restore smoothness hypothesis.',
              }],
            }, ctx);
          } else if (round === 2) {
            // Verify Round 2 cold-start contract injected open issues, Author Response, AND unified diff!
            assert.match(input.prompt, /REF-1/);
            assert.match(input.prompt, /Restored smoothness hypothesis in Section 2/);
            assert.match(input.prompt, /\-Theorem: X holds \(hypothesis omitted\)\./);
            assert.match(input.prompt, /\+Theorem: X holds under smoothness hypothesis\./);
            await h.paper_review_submit({
              round: 2,
              verdict: 'accept',
              summary: 'Hypothesis restored; all sections rigorous.',
              issues: [],
              resolutions: [{ issueId: 'REF-1', status: 'resolved', note: 'Verified in diff.' }],
            }, ctx);
          } else {
            await h.paper_review_submit({ round: 1, verdict: 'accept', summary: 'Self-contained and rigorous.', issues: [] }, ctx);
          }
        } else if (input.role === 'paper-reader') {
          assert.ok(!input.toolNames.includes('paper_review_submit'));
          const { activeVersion: targetVer, mode } = await paperService.bindings.resolve(ctx);
          const isSkeleton = mode === 'skeleton-check';
          const diagPath = isSkeleton
            ? `versions/${targetVer}/reviews/diagnosis-skeleton-${targetVer}.json`
            : (targetVer === 'v1'
              ? `versions/${targetVer}/reviews/diagnosis-delivery-${targetVer}.json`
              : `versions/${targetVer}/reviews/diagnosis-revision-${targetVer}.json`);
          assert.ok(input.prompt.includes(diagPath));
          assert.ok(input.prompt.includes(`mode "${mode}"`));
          if (mode === 'post-revision-checkup') assert.match(input.prompt, /Comparison base v1 · prior diagnosis versions\/v1\/reviews\/diagnosis-delivery-v1\.json/);
          await h.paper_reader_file({
            action: 'write',
            path: diagPath,
            content: JSON.stringify({
              version: targetVer,
              mode,
              summary: isSkeleton ? 'Skeleton clean.' : (targetVer === 'v1' ? 'Intro needs roadmap.' : 'Roadmap added cleanly.'),
              issues: (!isSkeleton && targetVer === 'v1') ? [{ id: 'RD-1', severity: 'exposition', location: 'sections/01-intro.tex', problem: 'Intro lacks roadmap' }] : [],
              untouchedSections: ['sections/02-main.tex'],
            }),
          }, ctx);
        }
        return { state: 'completed', finalText: `${input.role} done` };
      })();
      return { done, stop: async () => {} };
    },
    dispose: async () => {},
  };

  const disabledWriterTools = ['paper_compile'];
  paperService = createPaperService(sdk, {
    profiles: { async getRoleToolStatus(role) {
      return { resolvedMode: 'full', disabledTools: role === 'paper-writer' ? disabledWriterTools : [] };
    } },
    sessions: mockSessions,
    texCompiler: makeMockCompiler(dataDir),
    readCore: async (_pid, op, args) => {
      if (op === 'fact_get') return facts[args.fact_id];
      if (op === 'gm_recent') return { entries: [] };
      throw new Error(`unexpected op ${op}`);
    },
    resolveRoleSelection: async roleId => ({
      agentId: `hana-math-${roleId}`,
      model: { provider: 'openai', id: `model-${roleId}` },
    }),
  });

  try {
    // === PIPELINE A: create -> v1 READY ===
    const created = await paperService.invoke({
      action: 'create',
      paperId: 'paper-geo-1',
      title: 'Sharp Geometric Bounds',
      brief: '# Paper brief\nIntended audience — Geometers\n## Private\nPurpose — project-geo\nOther private material.',
      sources: [{ projectId: 'project-geo', label: 'Geo Study' }],
    }, { sessionPath: '/creator.jsonl' });
    assert.equal(created.paperId, 'paper-geo-1');
    assert.equal(created.closureSize, 2);
    assert.equal(created.currentVersion, null);
    assert.equal(editorMessages.length, 1);
    assert.match(editorMessages[0].text, /^Draft Sharp Geometric Bounds · paper-geo-1 · v1/);
    assert.match(editorMessages[0].text, /Geo Study · project-geo · headline Facts/);

    const editorCtx = { sessionPath: created.editorSession.sessionPath };
    const h = paperService.toolHandlers;

    // Stage 0 gate: cannot dispatch writer before OUTLINE.md is authored and Stage 0 citation pooling finishes
    await assert.rejects(
      () => h.paper_dispatch({ role: 'writer', section: '01-intro', task: 'Premature draft' }, editorCtx),
      { code: 'PAPER_STAGE0_OUTLINE_REQUIRED' },
    );
    await h.paper_file({
      action: 'write',
      path: 'OUTLINE.md',
      content: '# Paper Outline\n\n## Section 1: Introduction\n## Section 2: Main Theorem\n',
    }, editorCtx);
    await assert.rejects(
      () => h.paper_dispatch({ role: 'writer', section: '01-intro', task: 'Premature draft before citation' }, editorCtx),
      { code: 'PAPER_STAGE0_CITATION_REQUIRED' },
    );
    const stage0Cit = await h.paper_dispatch({ role: 'citation', stage: 'pre_draft', task: 'Stage 0 literature pooling' }, editorCtx);
    assert.equal(stage0Cit.ok, true);

    // Parallel multi-section writer dispatch (now allowed after Stage 0)
    const writeBatch = await h.paper_dispatch({
      role: 'writer',
      task: 'batch',
      parallelGroup: 'v1-sections',
      items: [
        { role: 'writer', section: '01-intro', task: 'Draft Intro', files: ['main.tex', 'sections/01-intro.tex'] },
        { role: 'writer', section: '02-main', task: 'Draft Main', files: ['sections/02-main.tex'] },
      ],
    }, editorCtx);
    assert.equal(writeBatch.ok, true);
    assert.equal(writeBatch.results.length, 2);
    assert.match(writeBatch.results[0].finalText, /Changed files versions\/v1\/manuscript\/main.tex/);
    const writers = dispatchedInputs.filter(i => i.role === 'paper-writer');
    assert.ok(writers.every(i => !i.toolNames.includes('paper_compile')));
    assert.ok(writers.every(i => i.prompt.includes('combined build') && !i.prompt.includes('Compile the edited manuscript')));
    const collision = await h.paper_dispatch({ items: [
      { role: 'writer', task: 'Check entry file', files: ['./main.tex'] },
      { role: 'writer', task: 'Another edit', files: ['versions/v1/manuscript/main.tex'] },
    ] }, editorCtx);
    assert.equal(collision.results[0].ok, true);
    assert.equal(collision.results[1].error.code, 'PAPER_DISPATCH_FILE_CONFLICT');
    const unassigned = await h.paper_dispatch({ items: [
      { role: 'writer', task: 'Edit sections' },
      { role: 'writer', task: 'Also edit sections' },
      { role: 'writer', task: 'Check main file', files: ['main.tex'] },
    ] }, editorCtx);
    assert.equal(unassigned.results[0].ok, true);
    assert.equal(unassigned.results[1].error?.code, 'PAPER_DISPATCH_FILE_CONFLICT');
    assert.equal(unassigned.results[2].ok, true);
    await assert.rejects(h.paper_dispatch({ role: 'writer', task: 'Compile the draft' }, editorCtx),
      { code: 'PAPER_ROLE_TOOLS_DISABLED' });
    disabledWriterTools.length = 0;
    await assert.rejects(h.paper_dispatch({
      role: 'reader', mode: 'skeleton-check', task: 'Follow OUTLINE.md and project-geo',
    }, editorCtx), { code: 'PAPER_FILE_FORBIDDEN' });

    // Stage 1 Reader skeleton check writes diagnosis-skeleton-v1.json (must NOT be overwritten by delivery-checkup)
    const skelCheck = await h.paper_dispatch({ role: 'reader', mode: 'skeleton-check', version: 'v1', task: 'Stage 1 skeleton check' }, editorCtx);
    assert.equal(skelCheck.ok, true);
    assert.match(skelCheck.finalText, /diagnosis-skeleton-v1\.json/);
    assert.match(dispatchedInputs.at(-1).prompt, /Geometers/);
    assert.doesNotMatch(dispatchedInputs.at(-1).prompt, /project-geo|private material/);

    const compiledV1 = await h.paper_compile({}, editorCtx);
    assert.equal(compiledV1.ok, true);

    // Parallel Blind Referee + Citation Stage 4 Audit Round 1
    const qc1 = await h.paper_dispatch({
      role: 'referee',
      task: 'batch',
      items: [
        { role: 'referee', task: 'Blind referee V1 Round 1', round: 1 },
        { role: 'citation', stage: 'audit', task: 'Audit in-text citations', round: 1 },
      ],
    }, editorCtx);
    assert.equal(qc1.ok, true);
    assert.equal(qc1.results[0].reviewSummary.openMustFixCount, 1);
    assert.equal(qc1.results[1].citationAuditSummary.recorded, true);
    assert.equal(qc1.results[1].citationAuditSummary.verdict, 'pass');
    const blind = dispatchedInputs.find(i => i.role === 'paper-referee');
    assert.doesNotMatch(blind.prompt + blind.title, /project-geo|private material|NARRATIVE\.md/);
    assert.ok(!blind.toolNames.includes('read'));
    // A new session resumes only the remaining stages and rounds.
    const meta = await paperService.store.readPaperMeta(created.paperId);
    await paperService.store.writePaperMeta(created.paperId, { ...meta, editorSession: null });
    const resumed = await paperService.resume({ paperId: created.paperId });
    editorCtx.sessionPath = resumed.editorSession.sessionPath;
    assert.match(editorMessages.at(-1).text, /Current stage — Stage 4/);
    assert.match(editorMessages.at(-1).text, /citation 1, referee 1/);
    assert.doesNotMatch(editorMessages.at(-1).text, /Stage 0|^Draft/);

    assert.match(dispatchedInputs.find(i => i.prompt.includes('Audit in-text citations')).prompt, /Check every cited claim/);
    const audited = await paperService.store.computeManuscriptDigest(created.paperId, 'v1');
    // The theorem's hypothesis changes in a second input file. A file break alone
    // cannot establish that the source cited in the intro still supports the claim.
    const amendment = await h.paper_dispatch({ role: 'writer', section: '02-main', task: 'Fix AUD-1',
      files: ['sections/02-main.tex'] }, editorCtx);
    assert.equal(amendment.ok, true);
    const ref2 = await h.paper_dispatch({
      role: 'referee',
      round: 2,
      task: 'Blind referee V1 Round 2',
      authorResponse: 'Restored smoothness hypothesis in Section 2.',
    }, editorCtx);
    assert.equal(ref2.reviewSummary.openMustFixCount, 0);
    const corrected = await paperService.store.computeManuscriptDigest(created.paperId, 'v1');
    assert.notEqual(corrected.citationDigest, audited.citationDigest);
    const audit2 = await h.paper_dispatch({
      role: 'citation', stage: 'audit', round: 2, task: 'Recheck the restored smoothness hypothesis',
    }, editorCtx);
    assert.equal(audit2.citationAuditSummary.recorded, true);
    assert.equal(audit2.citationAuditSummary.verdict, 'pass');
    const local = dispatchedInputs.at(-1).prompt;
    assert.match(local, /Changes relative to the checked text/);
    assert.match(local, /\+\+\+ b\/sections\/02-main.tex/);
    assert.match(local, /-Theorem: X holds \(hypothesis omitted\)/);
    assert.match(local, /\+Theorem: X holds under smoothness hypothesis/);
    assert.doesNotMatch(local, /Check every cited claim|\+\+\+ b\/sections\/01-intro.tex/);

    // Both entry points must enforce the same marker gate, even after a successful compile.
    async function checkDraftMarkers(version) {
      const source = 'versions/' + version + '/manuscript/sections/02-main.tex';
      const clean = await paperService.store.readText(created.paperId, source);
      const current = (await paperService.store.readPaperMeta(created.paperId)).currentVersion;
      for (const marker of ['[GAP]', '[GAP: missing\ncondition]', '% [GAP: pending]', '% PROOF_TODO']) {
        await paperService.store.writeText(created.paperId, source, clean + '\n' + marker + '\n');
        assert.equal((await h.paper_compile({ version }, editorCtx)).ok, true);
        for (const draft of [await h.paper_deliver({ version }, editorCtx),
          await paperService.invoke({ action: 'deliver', paperId: created.paperId, version })]) {
          assert.equal(draft.ready, false);
          assert.match(draft.stamp, /^DRAFT/);
          assert.ok(draft.blockers.some(b => !b.waivable && /02-main\.tex:\d+/.test(b.message)), JSON.stringify(draft.blockers));
          assert.equal(draft.currentVersion, current);
        }
      }
      await paperService.store.writeText(created.paperId, source, clean);
      assert.equal((await h.paper_compile({ version }, editorCtx)).ok, true);
    }
    await checkDraftMarkers('v1');
    // Deliver V1 -> stamps READY, freezes v1, advances currentVersion = v1, stages 3 attachments, still prompts for delivery-checkup
    const deliveredV1 = await h.paper_deliver({}, editorCtx);
    assert.equal(deliveredV1.ready, true);
    assert.equal(deliveredV1.stamp, 'READY');
    assert.equal(deliveredV1.currentVersion, 'v1');
    assert.equal(deliveredV1.artifacts.includesBbl, true);
    assert.equal(deliveredV1.artifacts.staged.length, 3);
    assert.match(deliveredV1.nextHint, /Request one delivery-checkup reading for v1/);
    const recheckV1 = await h.paper_deliver({}, editorCtx);
    assert.equal(recheckV1.promoted, false);
    assert.equal(recheckV1.nextHint, undefined);

    // Non-blocking post-delivery Reader checkup writes diagnosis-delivery-v1.json onto frozen v1 (coexists with diagnosis-skeleton-v1.json)
    const readerCheckupV1 = await h.paper_dispatch({ role: 'reader', mode: 'delivery-checkup', version: 'v1', task: 'Post-delivery cold-read checkup on v1' }, editorCtx);
    assert.equal(readerCheckupV1.ok, true);

    // Frozen v1 refuses further writer dispatch
    await assert.rejects(
      () => h.paper_dispatch({ role: 'writer', version: 'v1', task: 'tamper' }, editorCtx),
      { code: 'PAPER_VERSION_FROZEN' },
    );

    // === STAGE 5: user-guided revision -> v2 DRAFT (v1 stays READY) -> v2 READY ===
    const polished = await paperService.invoke({
      action: 'polish',
      paperId: 'paper-geo-1',
      theme: 'structure',
      revisionScope: 'math',
      instructions: 'Adopt RD-1: add clear intro roadmap',
    });
    assert.equal(polished.version, 'v2');
    assert.equal(polished.baseVersion, 'v1');
    assert.equal(polished.currentVersion, 'v1');
    assert.equal(polished.priorDiagnosisFile, 'versions/v1/reviews/diagnosis-delivery-v1.json');
    assert.match(editorMessages.at(-1).text, /Frozen base v1 · working version v2/);
    assert.doesNotMatch(editorMessages.at(-1).text, /Stage 0|diagnosis-skeleton/);

    // Writer guided refactor (edited citing paragraph in 01-intro.tex, so v2 needs fresh Referee + Citation audit)
    const writerPolishRes = await h.paper_dispatch({ role: 'writer', task: 'Polish refactor' }, editorCtx);
    assert.equal(writerPolishRes.baseVersionDiff?.baseVersion, 'v1');
    assert.deepEqual(writerPolishRes.baseVersionDiff?.changedFiles, ['sections/01-intro.tex']);
    assert.match(writerPolishRes.baseVersionDiff?.diff || '', /\+Clear roadmap and intro citing/);

    // Delivering v2 (math scope) BEFORE referee stamps DRAFT-v2 and preserves currentVersion === 'v1'!
    const draftV2 = await h.paper_deliver({ version: 'v2' }, editorCtx);
    assert.equal(draftV2.ready, false);
    assert.equal(draftV2.stamp, 'DRAFT-v2');
    assert.equal(draftV2.currentVersion, 'v1');
    const reopened = await paperService.polish({ paperId: created.paperId, theme: 'prose' });
    assert.equal(reopened.version, 'v2');
    assert.equal(reopened.revisionScope, 'math');
    const revisionMeta = await paperService.store.readPaperMeta(created.paperId);
    await paperService.store.writePaperMeta(created.paperId, { ...revisionMeta, editorSession: null });
    const resumedRevision = await paperService.resume({ paperId: created.paperId });
    editorCtx.sessionPath = resumedRevision.editorSession.sessionPath;
    const handoff = editorMessages.at(-1).text;
    assert.match(handoff, /^Resume Sharp Geometric Bounds · paper-geo-1 · v2 · polish/);
    assert.match(handoff, /Adopt RD-1: add clear intro roadmap/);
    assert.match(handoff, /prior reading diagnosis versions\/v1\/reviews\/diagnosis-delivery-v1\.json/i);
    assert.doesNotMatch(handoff, /Stage 0|Guided revision of|\{\{version\}\}/);

    const mislabeled = await h.paper_deliver({ version: 'v2', revisionScope: 'prose_only' }, editorCtx);
    assert.equal(mislabeled.ready, false);
    assert.ok(mislabeled.blockers.some(b => b.gate === 'citation' && b.stale));

    // Gate v2: Blind Referee + Citation audit
    await h.paper_dispatch({ role: 'referee', round: 1, task: 'Cold-start blind referee v2' }, editorCtx);
    await h.paper_dispatch({ role: 'citation', stage: 'audit', round: 1, task: 'Audit v2 citations' }, editorCtx);

    assert.match(dispatchedInputs.at(-1).prompt, /Changes relative to the checked text/);
    assert.match(dispatchedInputs.at(-1).prompt, /\+Clear roadmap and intro citing/);
    await checkDraftMarkers('v2');
    const readyV2 = await h.paper_deliver({ version: 'v2' }, editorCtx);
    assert.equal(readyV2.ready, true);
    assert.equal(readyV2.stamp, 'READY');
    assert.equal(readyV2.currentVersion, 'v2');

    // Post-revision Reader comparison checkup on frozen v2
    const readerCheckupV2 = await h.paper_dispatch({ role: 'reader', mode: 'post-revision-checkup', version: 'v2', task: 'Post-revision checkup on v2' }, editorCtx);
    assert.equal(readerCheckupV2.ok, true);

    // Check status & list external actions (skeleton-check and delivery-checkup BOTH preserved!)
    const st = await paperService.invoke({ action: 'status', paperId: 'paper-geo-1' });
    assert.equal(st.currentVersion, 'v2');
    assert.equal(st.versions.length, 2);
    assert.equal(st.versions[0].frozen, true);
    assert.equal(st.versions[1].frozen, true);
    assert.equal(st.versions[0].reader.count, 2);
    assert.equal(st.versions[0].reader.skeletonCheck.file, 'versions/v1/reviews/diagnosis-skeleton-v1.json');
    assert.equal(st.versions[0].reader.deliveryCheckup.file, 'versions/v1/reviews/diagnosis-delivery-v1.json');
    assert.equal(st.versions[0].reader.issueCount, 1);
    assert.equal(st.versions[1].reader.issueCount, 0);
  } finally {
    await paperService.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Stage 5 prose_only polish plan does not auto-waive referee when revisionScope is omitted; explicit prose_only still promotes pure prose edits', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-scope-rework-'));
  await fs.mkdir(path.join(dataDir, 'context/projects/project-scope/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'context/projects/project-scope/main/PROBLEM.md'), '# Scope Test\n');
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-scope.json'),
    JSON.stringify({ state: 'completed', completion: { at: 1700000000000, factIds: [hexId(1)] } }));

  const facts = {
    [hexId(1)]: makeFact(hexId(1), 'Theorem X holds under smoothness hypothesis.'),
  };
  const editorSessionPath = '/home/paper-editor-scope.jsonl';
  const sdk = {
    dataDir,
    sessions: {
      create: async () => ({ sessionId: 'ed-scope', sessionPath: editorSessionPath }),
      setActiveTools: async ({ sessionId, toolNames }) => ({ sessionId, toolNames, effective: 'current' }),
      send: async () => ({ accepted: true }),
    },
  };

  let paperService;
  let refereeDispatchesV3 = 0;
  const mockSessions = {
    start(input) {
      const sessionPath = `/sub/${input.role}-${Math.random().toString(36).slice(2)}.jsonl`;
      const done = (async () => {
        await input.onBound({ sessionId: `sub-${Math.random().toString(36).slice(2)}`, sessionPath });
        const ctx = { sessionPath };
        const h = paperService.toolHandlers;
        if (input.role === 'paper-writer') {
          if (input.prompt.includes('Edit theorem hypothesis')) {
            await h.paper_writer_file({
              action: 'patch',
              path: 'versions/v2/manuscript/sections/02-main.tex',
              oldText: 'under smoothness hypothesis',
              newText: 'under weaker continuity hypothesis',
            }, ctx);
            await h.paper_compile({}, ctx);
          } else if (input.prompt.includes('Pure prose polish')) {
            await h.paper_writer_file({
              action: 'patch',
              path: 'versions/v3/manuscript/sections/02-main.tex',
              oldText: 'We begin with a brief overview.',
              newText: 'This section is organized as follows.',
            }, ctx);
            await h.paper_compile({}, ctx);
          }
        } else if (input.role === 'paper-citation') {
          await h.paper_ledger_update({
            stage: 'audit',
            round: 1,
            auditVerdict: 'pass',
            auditSummary: 'All citations verified.',
            entries: [],
          }, ctx);
        } else if (input.role === 'paper-referee') {
          if ((await paperService.bindings.resolve(ctx)).activeVersion === 'v3') refereeDispatchesV3 += 1;
          await h.paper_review_submit({
            round: 1,
            verdict: 'accept',
            summary: 'Revised hypothesis verified.',
            issues: [],
          }, ctx);
        }
        return { state: 'completed', finalText: `${input.role} done` };
      })();
      return { done, stop: async () => {} };
    },
    dispose: async () => {},
  };

  const mockCompiler = {
    async compileDirectory({ manuscriptDir, buildDir, manuscriptDigest }) {
      await fs.mkdir(buildDir, { recursive: true });
      const pdfBytes = Buffer.from('%PDF-1.4\n%fake\n%%EOF\n');
      await fs.writeFile(path.join(buildDir, 'main.pdf'), pdfBytes);
      const summary = {
        ok: true,
        pdfPages: 3,
        pdfBytes: pdfBytes.length,
        manuscriptDigest,
        errors: [],
        warnings: { undefinedRefs: 0, undefinedCites: 0, overfullBoxes: 0 },
      };
      await fs.writeFile(path.join(buildDir, 'summary.json'), JSON.stringify(summary, null, 2));
      return { ok: true, summary, logExcerpt: 'ok' };
    },
    async packageArxivSource({ outputZipPath }) {
      const buf = Buffer.from('PK\x05\x06' + '\0'.repeat(18));
      await fs.writeFile(outputZipPath, buf);
      return { zipPath: outputZipPath, bytes: buf.length, entries: ['main.tex'], includesBbl: false };
    },
  };

  paperService = createPaperService(sdk, {
    sessions: mockSessions,
    readCore: async (_pid, op, args) => {
      if (op === 'fact_get') return facts[args.fact_id];
      if (op === 'gm_recent') return { entries: [] };
      throw new Error(`unexpected op ${op}`);
    },
    texCompiler: mockCompiler,
    resolveRoleSelection: async roleId => ({ agentId: `agent-${roleId}`, model: { provider: 'openai', id: `model-${roleId}` } }),
  });

  try {
    await paperService.invoke({
      action: 'create',
      paperId: 'paper-scope-1',
      title: 'Scope Guard Paper',
      sources: [{ projectId: 'project-scope', headlineFactIds: [hexId(1)] }],
    });
    const h = paperService.toolHandlers;
    const editorCtx = { sessionPath: editorSessionPath };

    // Seed and freeze v1 READY with verified citation
    await paperService.store.writeText(
      'paper-scope-1',
      'versions/v1/manuscript/main.tex',
      '\\documentclass{amsart}\n\\begin{document}\n\\input{sections/01-intro}\n\\input{sections/02-main}\n\\bibliography{refs}\n\\end{document}\n',
    );
    await paperService.store.writeText('paper-scope-1', 'versions/v1/manuscript/sections/01-intro.tex', 'Intro citing \\cite{FS2016}.\n');
    await paperService.store.writeText('paper-scope-1', 'versions/v1/manuscript/sections/02-main.tex', 'We begin with a brief overview.\n\nTheorem: X holds under smoothness hypothesis.\nRemark: direct.\n');
    await paperService.store.writeJson('paper-scope-1', 'REFERENCE_LEDGER.json', {
      schemaVersion: 1,
      entries: [{ key: 'FS2016', status: 'verified', role: 'origin', motivation: 'Context', verifiedNote: 'Checked' }],
    });
    const v1Digest = await paperService.store.computeManuscriptDigest('paper-scope-1', 'v1');
    await paperService.store.promoteVersion('paper-scope-1', 'v1', { manuscriptDigest: v1Digest.digest });

    // Start a prose_only polish branch v2, but Writer modifies a theorem hypothesis
    const polishV2 = await paperService.invoke({
      action: 'polish',
      paperId: 'paper-scope-1',
      theme: 'prose',
      revisionScope: 'prose_only',
      instructions: 'Tighten wording in Section 2',
    });
    assert.equal(polishV2.version, 'v2');
    assert.equal(polishV2.revisionScope, 'prose_only');

    const writerV2 = await h.paper_dispatch({ role: 'writer', task: 'Edit theorem hypothesis' }, editorCtx);
    assert.equal(writerV2.baseVersionDiff?.baseVersion, 'v1');
    assert.deepEqual(writerV2.baseVersionDiff?.changedFiles, ['sections/02-main.tex']);
    assert.match(writerV2.baseVersionDiff?.diff || '', /-Theorem: X holds under smoothness hypothesis\./);
    assert.match(writerV2.baseVersionDiff?.diff || '', /\+Theorem: X holds under weaker continuity hypothesis\./);

    // Citation audit passes on v2, but NO blind referee yet
    await h.paper_dispatch({ role: 'citation', stage: 'audit', round: 1, task: 'Audit v2 citations' }, editorCtx);

    // Omitting revisionScope on BOTH paper_deliver and math_paper(deliver) MUST NOT auto-inherit prose_only!
    const internalDeliverV2 = await h.paper_deliver({ version: 'v2' }, editorCtx);
    assert.equal(internalDeliverV2.ready, false);
    assert.equal(internalDeliverV2.stamp, 'DRAFT-v2');
    assert.equal(internalDeliverV2.revisionScope, 'math');
    assert.equal(internalDeliverV2.currentVersion, 'v1');
    assert.ok(internalDeliverV2.blockers.some(b => b.gate === 'referee'));
    assert.deepEqual(internalDeliverV2.baseVersionDiff?.changedFiles, ['sections/02-main.tex']);

    const externalDeliverV2 = await paperService.invoke({ action: 'deliver', paperId: 'paper-scope-1', version: 'v2' });
    assert.equal(externalDeliverV2.ready, false);
    assert.equal(externalDeliverV2.stamp, 'DRAFT-v2');
    assert.equal(externalDeliverV2.revisionScope, 'math');
    assert.equal(externalDeliverV2.currentVersion, 'v1');
    assert.ok(externalDeliverV2.blockers.some(b => b.gate === 'referee'));

    for (const draft of [
      await h.paper_deliver({ version: 'v2', revisionScope: 'prose_only' }, editorCtx),
      await paperService.invoke({ action: 'deliver', paperId: 'paper-scope-1', version: 'v2', revisionScope: 'citation_only' }),
    ]) {
      assert.equal(draft.ready, false);
      assert.equal(draft.revisionScope, 'math');
      assert.deepEqual(draft.blockers.map(b => b.gate), ['referee']);
      assert.equal(draft.currentVersion, 'v1');
    }
    const v2BeforeRef = await paperService.store.readVersionStatus('paper-scope-1', 'v2');
    assert.equal(v2BeforeRef.frozen, false);

    // After blind referee passes, v2 promotes to READY
    await h.paper_dispatch({ role: 'referee', round: 1, task: 'Blind referee v2 hypothesis change' }, editorCtx);
    const section = 'versions/v2/manuscript/sections/02-main.tex';
    const reviewed = await paperService.store.readText('paper-scope-1', section);
    await paperService.store.writeText('paper-scope-1', section, reviewed.replace('weaker continuity', 'boundedness'));
    await h.paper_compile({ version: 'v2' }, editorCtx);
    const stale = await h.paper_deliver({ version: 'v2', confirmMicroEdit: true, staleDiffSummary: 'Wording only.' }, editorCtx);
    assert.ok(stale.blockers.some(b => b.gate === 'referee' && b.stale));

    await paperService.store.writeText('paper-scope-1', section, '% Editorial note\n' + reviewed);
    await h.paper_compile({ version: 'v2' }, editorCtx);
    const readyV2 = await h.paper_deliver({ version: 'v2', confirmMicroEdit: true, staleDiffSummary: 'Editorial comment only.' }, editorCtx);
    assert.equal(readyV2.ready, true);
    assert.equal(readyV2.stamp, 'READY');
    assert.equal(readyV2.currentVersion, 'v2');
    assert.ok(readyV2.warnings.some(w => w.includes('Editorial comment only.')));
    await checkRedelivery(paperService, readyV2, editorCtx);
    assert.equal((await paperService.store.readVersionStatus('paper-scope-1', 'v2')).frozen, true);

    // Pure prose edit in v3 with explicit revisionScope: 'prose_only' promotes without a new blind referee
    const polishV3 = await paperService.invoke({
      action: 'polish',
      paperId: 'paper-scope-1',
      theme: 'prose',
      revisionScope: 'prose_only',
      instructions: 'Tighten remark prose',
    });
    assert.equal(polishV3.version, 'v3');
    const writerV3 = await h.paper_dispatch({ role: 'writer', task: 'Pure prose polish' }, editorCtx);
    assert.equal(writerV3.baseVersionDiff?.baseVersion, 'v2');
    assert.deepEqual(writerV3.baseVersionDiff?.changedFiles, ['sections/02-main.tex']);
    await h.paper_dispatch({ role: 'citation', stage: 'audit', round: 1, task: 'Audit v3 citations' }, editorCtx);

    const readyV3 = await h.paper_deliver({ version: 'v3', revisionScope: 'prose_only' }, editorCtx);
    assert.equal(readyV3.ready, true);
    assert.equal(readyV3.stamp, 'READY');
    assert.equal(readyV3.revisionScope, 'prose_only');
    assert.equal(readyV3.currentVersion, 'v3');
    assert.equal(refereeDispatchesV3, 0);
    await checkRedelivery(paperService, readyV3, editorCtx);
    assert.equal((await paperService.store.readVersionStatus('paper-scope-1', 'v3')).frozen, true);

    // Corrupted freeze metadata ({READY, frozen:false} or {DRAFT, frozen:true}) must never certify READY or stage attachments.
    const v3StatusPath = paperService.store.absolutePath('paper-scope-1', 'versions/v3/status.json');
    const goodV3Status = await paperService.store.readVersionStatus('paper-scope-1', 'v3');
    for (const corrupt of [{ status: 'READY', frozen: false }, { status: 'DRAFT', frozen: true }]) {
      await fs.writeFile(v3StatusPath, JSON.stringify({ ...goodV3Status, ...corrupt }, null, 2) + '\n');
      const blocked = await paperService.invoke({ action: 'deliver', paperId: 'paper-scope-1', version: 'v3' });
      assert.equal(blocked.ready, false, JSON.stringify(corrupt));
      assert.equal(blocked.stamp, 'DRAFT-v3', JSON.stringify(corrupt));
      assert.equal(blocked.artifacts, undefined, JSON.stringify(corrupt));
      assert.ok(blocked.blockers.some(b => b.gate === 'status'), JSON.stringify(blocked.blockers));
    }
    await fs.writeFile(v3StatusPath, JSON.stringify(goodV3Status, null, 2) + '\n');
  } finally {
    await paperService.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Stage 5 citation_only polish returns baseVersionDiff after citation updates refs.bib before delivery', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-citation-only-'));
  await fs.mkdir(path.join(dataDir, 'context/projects/project-cite/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'context/projects/project-cite/main/PROBLEM.md'), '# Citation Polish Test\n');
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-cite.json'),
    JSON.stringify({ state: 'completed', completion: { at: 1700000000000, factIds: [hexId(1)] } }));

  const facts = {
    [hexId(1)]: makeFact(hexId(1), 'Theorem Y holds.'),
  };
  const editorSessionPath = '/home/paper-editor-cite.jsonl';
  const sdk = {
    dataDir,
    sessions: {
      create: async () => ({ sessionId: 'ed-cite', sessionPath: editorSessionPath }),
      setActiveTools: async ({ sessionId, toolNames }) => ({ sessionId, toolNames, effective: 'current' }),
      send: async () => ({ accepted: true }),
    },
  };

  let paperService;
  let refereeDispatches = 0;
  const mockSessions = {
    start(input) {
      const sessionPath = `/sub/${input.role}-${Math.random().toString(36).slice(2)}.jsonl`;
      const done = (async () => {
        await input.onBound({ sessionId: `sub-${Math.random().toString(36).slice(2)}`, sessionPath });
        const ctx = { sessionPath };
        const h = paperService.toolHandlers;
        if (input.role === 'paper-citation') {
          if ((await paperService.bindings.resolve(ctx)).stage === 'revision') {
            assert.match(input.prompt, /Check the requested additional sources/);
            assert.doesNotMatch(input.prompt, /Audit citation use in round/);
            await h.paper_ledger_update({
              stage: 'revision',
              entries: [{
                key: 'FS2016',
                status: 'verified',
                role: 'origin',
                motivation: 'Foundational 2D case.',
                verifiedNote: 'Invent. Math. 2016, Theorem 3.3.',
                title: 'Sharp eigenvalue bounds',
                authors: ['A. Fraser', 'R. Schoen'],
                year: '2016',
                venue: 'Invent. Math.',
                correctedBibtex: '@article{FS2016,\n  author = {Fraser, Ailana and Schoen, Richard},\n  title = {Sharp eigenvalue bounds},\n  journal = {Invent. Math.},\n  year = {2016}\n}',
              }],
            }, ctx);
          } else {
            await h.paper_ledger_update({
              stage: 'audit',
              round: 1,
              auditVerdict: 'pass',
              auditSummary: 'Updated refs.bib entry verified.',
              entries: [],
            }, ctx);
          }
        } else if (input.role === 'paper-referee') {
          refereeDispatches += 1;
        }
        return { state: 'completed', finalText: `${input.role} done` };
      })();
      return { done, stop: async () => {} };
    },
    dispose: async () => {},
  };

  const mockCompiler = {
    async compileDirectory({ buildDir, manuscriptDigest }) {
      await fs.mkdir(buildDir, { recursive: true });
      const pdfBytes = Buffer.from('%PDF-1.4\n%cite\n%%EOF\n');
      await fs.writeFile(path.join(buildDir, 'main.pdf'), pdfBytes);
      const summary = {
        ok: true,
        pdfPages: 2,
        pdfBytes: pdfBytes.length,
        manuscriptDigest,
        errors: [],
        warnings: { undefinedRefs: 0, undefinedCites: 0, overfullBoxes: 0 },
      };
      await fs.writeFile(path.join(buildDir, 'summary.json'), JSON.stringify(summary, null, 2));
      return { ok: true, summary, logExcerpt: 'ok' };
    },
    async packageArxivSource({ outputZipPath }) {
      const buf = Buffer.from('PK\x05\x06' + '\0'.repeat(18));
      await fs.writeFile(outputZipPath, buf);
      return { zipPath: outputZipPath, bytes: buf.length, entries: ['main.tex', 'refs.bib'], includesBbl: false };
    },
  };

  paperService = createPaperService(sdk, {
    sessions: mockSessions,
    readCore: async (_pid, op, args) => {
      if (op === 'fact_get') return facts[args.fact_id];
      if (op === 'gm_recent') return { entries: [] };
      throw new Error(`unexpected op ${op}`);
    },
    texCompiler: mockCompiler,
    resolveRoleSelection: async roleId => ({ agentId: `agent-${roleId}`, model: { provider: 'openai', id: `model-${roleId}` } }),
  });

  try {
    await paperService.invoke({
      action: 'create',
      paperId: 'paper-cite-1',
      title: 'Citation Only Polish Paper',
      sources: [{ projectId: 'project-cite', headlineFactIds: [hexId(1)] }],
    });
    const h = paperService.toolHandlers;
    const editorCtx = { sessionPath: editorSessionPath };

    // Seed and freeze v1 READY
    await paperService.store.writeText(
      'paper-cite-1',
      'versions/v1/manuscript/main.tex',
      '\\documentclass{amsart}\n\\begin{document}\nSee \\cite{FS2016}.\n\\bibliography{refs}\n\\end{document}\n',
    );
    await paperService.store.writeText(
      'paper-cite-1',
      'versions/v1/manuscript/refs.bib',
      '@article{FS2016,\n  author = {Fraser},\n  title = {Old title},\n  year = {2016}\n}\n',
    );
    await paperService.store.writeJson('paper-cite-1', 'REFERENCE_LEDGER.json', {
      schemaVersion: 1,
      entries: [{ key: 'FS2016', status: 'verified', role: 'origin', motivation: 'Context', verifiedNote: 'Initial' }],
    });
    const v1Digest = await paperService.store.computeManuscriptDigest('paper-cite-1', 'v1');
    await paperService.store.promoteVersion('paper-cite-1', 'v1', { manuscriptDigest: v1Digest.digest });

    // Start citation_only polish branch v2
    const polished = await paperService.invoke({
      action: 'polish',
      paperId: 'paper-cite-1',
      theme: 'custom',
      revisionScope: 'citation_only',
      instructions: 'Update FS2016 BibTeX metadata in refs.bib',
    });
    assert.equal(polished.version, 'v2');

    // Citation revision updates refs.bib -> Editor sees baseVersionDiff BEFORE compiling or delivering!
    await assert.rejects(h.paper_dispatch({
      role: 'citation', stage: 'revision', round: 1, task: 'Update FS2016 BibTeX',
    }, editorCtx), { code: 'PAPER_DISPATCH_INVALID_INPUT' });
    const revRes = await h.paper_dispatch({ role: 'citation', stage: 'revision', task: 'Update FS2016 BibTeX' }, editorCtx);
    assert.equal(revRes.ok, true);
    assert.match(revRes.finalText, /revision ledger update confirmed for v2/);
    assert.equal(revRes.round, undefined);
    assert.equal(revRes.citationAuditSummary, undefined);
    assert.equal(revRes.baseVersionDiff?.baseVersion, 'v1');
    assert.equal(revRes.baseVersionDiff?.version, 'v2');
    assert.deepEqual(revRes.baseVersionDiff?.changedFiles, ['refs.bib']);
    assert.match(revRes.baseVersionDiff?.diff || '', /-  title = \{Old title\},/);
    assert.match(revRes.baseVersionDiff?.diff || '', /\+  title = \{Sharp eigenvalue bounds\},/);

    // Compile + citation audit -> audit result also includes baseVersionDiff before delivery
    await h.paper_compile({ version: 'v2' }, editorCtx);
    const auditRes = await h.paper_dispatch({ role: 'citation', stage: 'audit', round: 1, task: 'Audit v2 refs.bib' }, editorCtx);
    assert.equal(auditRes.ok, true);
    assert.deepEqual(auditRes.baseVersionDiff?.changedFiles, ['refs.bib']);

    const originalBib = paperService.store.absolutePath('paper-cite-1', 'versions/v1/manuscript/refs.bib');
    const originalBytes = await fs.readFile(originalBib);
    await fs.appendFile(originalBib, '% Unexpected edit\n');
    const changedBase = await h.paper_deliver({ version: 'v2', revisionScope: 'citation_only' }, editorCtx);
    assert.equal(changedBase.revisionScope, 'math');
    assert.deepEqual(changedBase.blockers.map(b => b.gate), ['referee']);
    await fs.writeFile(originalBib, originalBytes);

    // Editor delivers v2 with explicit citation_only -> READY without blind referee
    const delivered = await h.paper_deliver({ version: 'v2', revisionScope: 'citation_only' }, editorCtx);
    assert.equal(delivered.ready, true);
    assert.equal(delivered.stamp, 'READY');
    assert.equal(delivered.revisionScope, 'citation_only');
    assert.equal(delivered.currentVersion, 'v2');
    assert.equal(refereeDispatches, 0);
    await checkRedelivery(paperService, delivered, editorCtx);
    assert.equal((await paperService.store.readVersionStatus('paper-cite-1', 'v2')).frozen, true);
  } finally {
    await paperService.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('pivot factIds guard (>=10 closure), review budget cap, source gap investigation and restart recovery', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-guards-'));
  await fs.mkdir(path.join(dataDir, 'context/projects/project-big/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'context/projects/project-big/main/PROBLEM.md'), '# Big Problem\n');
  // Build a 12-fact chain
  const facts = {};
  for (let i = 1; i <= 12; i += 1) {
    facts[hexId(i)] = makeFact(hexId(i), `Lemma ${i}.`, i > 1 ? [hexId(i - 1)] : []);
  }
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-big.json'),
    JSON.stringify({ state: 'completed', completion: { at: 1700000000000, factIds: [hexId(12)] } }));

  const sdk = {
    dataDir,
    sessions: {
      create: async input => ({ sessionId: 'ed-big', sessionPath: '/home/ed-big.jsonl' }),
      setActiveTools: async ({ sessionId, toolNames }) => ({ sessionId, toolNames, effective: 'current' }),
      send: async () => ({ accepted: true }),
    },
  };

  let service;
  const mockSessions = {
    start(input) {
      const sessionPath = `/sub/${input.role}-${Math.random().toString(36).slice(2)}.jsonl`;
      const done = (async () => {
        await input.onBound({ sessionId: 'sub-x', sessionPath });
        const ctx = { sessionPath };
        if (input.role === 'paper-referee') {
          const { round } = await service.bindings.resolve(ctx);
          await service.toolHandlers.paper_review_submit({
            round,
            verdict: 'reject',
            summary: 'Confirmed mathematical gap in Step 3.',
            issues: round === 1 ? [{
              id: 'REF-1',
              severity: 'must-fix',
              category: 'math-gap',
              location: { file: 'manuscript/main.tex', quote: 'step 3' },
              problem: 'Unproved transition.',
              suggestion: 'Return to research project to prove lemma.',
              isSourceGraphGap: true,
            }] : [],
            resolutions: round === 2 ? [{ issueId: 'REF-1', status: 'still-open', note: 'Still unproved.' }] : [],
          }, ctx);
        }
        return { state: 'completed', finalText: 'done' };
      })();
      return { done, stop: async () => {} };
    },
    dispose: async () => {},
  };

  const makeService = () => createPaperService(sdk, {
    sessions: mockSessions,
    texCompiler: makeMockCompiler(dataDir),
    readCore: async (_pid, op, args) => {
      if (op === 'fact_get') return facts[args.fact_id];
      if (op === 'gm_recent') return { entries: [] };
      throw new Error(`unexpected op ${op}`);
    },
    resolveRoleSelection: async roleId => ({
      agentId: `hana-math-${roleId}`,
      model: { provider: 'openai', id: 'gpt-5' },
    }),
  });

  service = makeService();
  try {
    const created = await service.invoke({
      action: 'create',
      paperId: 'paper-big-1',
      autoDraft: false,
      sources: [{ projectId: 'project-big' }],
    });
    assert.equal(created.closureSize, 12);
    assert.equal(created.requiresExplicitPivotSelection, true);

    const editorCtx = { sessionPath: created.editorSession.sessionPath };

    // Complete Stage 0 prerequisites first (outline + self-contained ledger)
    await service.store.writeText('paper-big-1', 'OUTLINE.md', '# Outline\n\n## Section 1\n');
    await service.store.writeJson('paper-big-1', 'REFERENCE_LEDGER.json', { schemaVersion: 1, preDraftCompletedAt: Date.now(), noExternalRefsNeeded: true, entries: [] });

    // 1. Closure >= 10 requires explicit pivot factIds on writer dispatch
    await assert.rejects(
      () => service.toolHandlers.paper_dispatch({ role: 'writer', section: '01-intro', task: 'Write without pivots' }, editorCtx),
      { code: 'PAPER_DISPATCH_PIVOT_FACTS_REQUIRED' },
    );

    // Supplying pivot factIds succeeds
    const okWrite = await service.toolHandlers.paper_dispatch({
      role: 'writer',
      section: '01-intro',
      task: 'Write with pivots',
      factIds: [hexId(11), hexId(12)],
    }, editorCtx);
    assert.equal(okWrite.ok, true);

    // 2. A referee's suspicion calls for source inspection by the Editor.
    const ref1 = await service.toolHandlers.paper_dispatch({ role: 'referee', round: 1, task: 'Referee R1' }, editorCtx);
    assert.deepEqual(ref1.reviewSummary.sourceGraphGapIds, ['REF-1']);
    assert.match(ref1.finalText, /Possible underlying proof gap at REF-1/);
    assert.equal(ref1.circuitBreaker, undefined);

    // 3. Round budget cap: Round 2 allowed, Round 3 blocked with PAPER_REVIEW_BUDGET_EXHAUSTED
    await service.toolHandlers.paper_dispatch({ role: 'referee', round: 2, task: 'Referee R2' }, editorCtx);
    await assert.rejects(
      () => service.toolHandlers.paper_dispatch({ role: 'referee', round: 3, task: 'Referee R3' }, editorCtx),
      { code: 'PAPER_REVIEW_BUDGET_EXHAUSTED' },
    );

    // 4. Restart conversational recovery: a fresh PaperService instance re-authorizes the persisted editorSession!
    await service.dispose();
    const restarted = makeService();
    const listAfterRestart = await restarted.toolHandlers.paper_file({ action: 'list' }, editorCtx);
    assert.equal(listAfterRestart.ok, true);
    assert.equal(listAfterRestart.paperId, 'paper-big-1');
    await restarted.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('any Hana assistant can discover source projects, inspect terminal facts, check role_status, and create a paper without PROJECT_OWNER_DENIED', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-any-assistant-'));
  // Only the two registered Objective projects can be mounted.
  await fs.mkdir(path.join(dataDir, 'research/projects/project-alpha'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/projects/project-beta'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/projects/project-unlisted'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'context/projects/project-alpha/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'context/projects/project-beta/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });

  await fs.writeFile(path.join(dataDir, 'research/projects/project-alpha/project.json'), JSON.stringify({
    projectId: 'project-alpha',
    schemaVersion: 2, collaboration: 'objective', researchers: [],
    state: 'ready',
    creator: { sessionId: 'secret-creator', sessionPath: '/private/other-creator.jsonl' },
    main: { sessionId: 'secret-main', sessionPath: '/private/main.jsonl' },
  }));
  await fs.writeFile(path.join(dataDir, 'research/projects/project-beta/project.json'), JSON.stringify({
    projectId: 'project-beta',
    supersedesProjectId: 'project-alpha',
    workspaceGeneration: 2,
    schemaVersion: 2, collaboration: 'objective', researchers: [],
    state: 'ready',
    creator: { sessionId: 'secret-creator-2', sessionPath: '/private/other-creator-2.jsonl' },
  }));
  await fs.writeFile(path.join(dataDir, 'research/projects/project-unlisted/project.json'), JSON.stringify({
    projectId: 'project-unlisted',
    schemaVersion: 2, collaboration: 'objective', researchers: [],
    state: 'ready',
  }));
  await fs.writeFile(path.join(dataDir, 'context/projects/project-alpha/main/PROBLEM.md'), '# Sharp bound for n >= 5\n');
  await fs.writeFile(path.join(dataDir, 'context/projects/project-beta/main/PROBLEM.md'), '# In-progress conjecture\n');
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-alpha.json'), JSON.stringify({
    state: 'completed',
    completion: { at: 1700000000000, factIds: [hexId(2)] },
  }));

  const factsByProject = {
    'project-alpha': {
      [hexId(1)]: makeFact(hexId(1), 'Base lemma.', []),
      [hexId(2)]: makeFact(hexId(2), 'Main theorem for n >= 5.', [hexId(1)]),
    },
    'project-beta': {
      [hexId(3)]: makeFact(hexId(3), 'Partial estimate.', []),
      [hexId(4)]: makeFact(hexId(4), 'Stronger intermediate theorem.', [hexId(3)]),
    },
  };

  const sdk = {
    dataDir,
    sessions: {
      create: async () => ({ sessionId: 'ed-any', sessionPath: '/home/ed-any.jsonl' }),
      setActiveTools: async ({ sessionId, toolNames }) => ({ sessionId, toolNames, effective: 'current' }),
      send: async () => ({ accepted: true }),
    },
  };

  let missingWriter = true;
  const mountable = new Set(['project-alpha', 'project-beta']);
  const paperService = createPaperService(sdk, {
    canMountSource: id => mountable.has(id),
    texCompiler: makeMockCompiler(dataDir),
    readCore: async (pid, op, args) => {
      const bag = factsByProject[pid] || {};
      if (op === 'fact_list_page') return fixtureFactPage(Object.values(bag), args, pid);
      if (op === 'fact_get') return bag[args.fact_id];
      if (op === 'gm_recent') return { entries: [] };
      throw new Error(`unexpected op ${op}`);
    },
    resolveRoleSelection: async roleId => {
      if (missingWriter && roleId === 'paper-writer') {
        const e = new Error('ROLE_NOT_CONFIGURED');
        e.code = 'ROLE_NOT_CONFIGURED';
        throw e;
      }
      return { agentId: `hana-math-${roleId}`, model: { provider: 'openai', id: 'gpt-5' } };
    },
  });

  // Arbitrary unrelated assistant context (e.g. Shiraha in a fresh chat)
  const shirahaCtx = { callToken: 'shiraha-token', sessionPath: '/home/shiraha-chat.jsonl' };

  try {
    // 1. role_status reports missing paper-writer clearly, then ready: true once configured
    const rsBefore = await paperService.invoke({ action: 'role_status' }, shirahaCtx);
    assert.equal(rsBefore.ok, true);
    assert.equal(rsBefore.ready, false);
    assert.deepEqual(rsBefore.missingRoles, ['paper-writer']);

    missingWriter = false;
    const rsAfter = await paperService.invoke({ action: 'role_status' }, shirahaCtx);
    assert.equal(rsAfter.ready, true);
    assert.equal(rsAfter.roles.length, 5);

    // 2. Discovery and direct access use the same registry without exposing session paths.
    const listed = await paperService.invoke({ action: 'list_sources' }, shirahaCtx);
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.projects.map(p => p.projectId), ['project-alpha', 'project-beta']);
    assert.equal(JSON.stringify(listed).includes('secret-creator'), false);
    assert.equal(JSON.stringify(listed).includes('/private/'), false);
    await assert.rejects(paperService.invoke({ action: 'inspect_source', projectId: 'project-unlisted' }, shirahaCtx),
      { code: 'PAPER_QUERY_PROJECT_FORBIDDEN' });
    await assert.rejects(paperService.invoke({ action: 'create', sources: [
      { projectId: 'project-alpha' }, { projectId: 'project-unlisted', headlineFactIds: [hexId(1)] },
    ] }, shirahaCtx), { code: 'PAPER_QUERY_PROJECT_FORBIDDEN' });

    // 3. inspect_source returns completionFactIds and terminalFacts for both completed & in-progress projects
    const alphaInfo = await paperService.invoke({ action: 'inspect_source', projectId: 'project-alpha' }, shirahaCtx);
    assert.equal(alphaInfo.ok, true);
    assert.equal(alphaInfo.completed, true);
    assert.deepEqual(alphaInfo.completionFactIds, [hexId(2)]);
    assert.deepEqual(alphaInfo.suggestedHeadlineFactIds, [hexId(2)]);

    const betaInfo = await paperService.invoke({ action: 'inspect_source', projectId: 'project-beta' }, shirahaCtx);
    assert.equal(betaInfo.ok, true);
    assert.equal(betaInfo.completed, false);
    assert.equal(betaInfo.totalFacts, 2);
    assert.deepEqual(betaInfo.terminalFacts.map(f => f.factId), [hexId(4)]);
    assert.deepEqual(betaInfo.suggestedHeadlineFactIds, [hexId(4)]);

    for (let i = 5; i <= 67; i++) {
      factsByProject['project-beta'][hexId(i)] = makeFact(hexId(i), `Extension ${i}.`, [hexId(i - 1)]);
    }
    const extended = await paperService.invoke({ action: 'inspect_source', projectId: 'project-beta' }, shirahaCtx);
    assert.equal(extended.totalFacts, 65);
    assert.deepEqual(extended.suggestedHeadlineFactIds, [hexId(67)]);

    // 4. Shiraha creates a paper from project-alpha + project-beta directly without PROJECT_OWNER_DENIED
    const created = await paperService.invoke({
      action: 'create',
      paperId: 'paper-shiraha-1',
      autoDraft: false,
      sources: [
        { projectId: 'project-alpha' },
        { projectId: 'project-beta', headlineFactIds: [hexId(4)] },
      ],
    }, shirahaCtx);
    assert.equal(created.ok, true);
    assert.equal(created.paperId, 'paper-shiraha-1');
    assert.equal(created.closureSize, 4);
    assert.equal(created.editorSession.sessionId, 'ed-any');
    mountable.clear();
    assert.deepEqual((await paperService.listSources()).projects, []);
    const saved = await paperService.store.readPaperMeta(created.paperId);
    assert.equal((await paperService.sourceReader.computeClosure(saved.sources)).totalFacts, 4);

    // 5. Root Skill exists with valid paper-studio frontmatter
    const skillText = await fs.readFile(new URL('../packages/hana-math/skills/paper-studio/SKILL.md', import.meta.url), 'utf8');
    assert.match(skillText, /^---\s*\nname:\s*paper-studio\n/);
    assert.match(skillText, /math_paper/);
  } finally {
    await paperService.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('computeUnifiedDiff generates clean deterministic diffs', () => {
  const diff = computeUnifiedDiff(
    { 'sections/01.tex': 'line 1\nold line\nline 3' },
    { 'sections/01.tex': 'line 1\nnew line\nline 3' },
  );
  assert.match(diff, /--- a\/sections\/01\.tex/);
  assert.match(diff, /\+\+\+ b\/sections\/01\.tex/);
  assert.match(diff, /-old line/);
  assert.match(diff, /\+new line/);
});

test('real-host SDK contract: auto-upgrades standard role tool_call_mode to full, uses valid sessions.create/update/send(text), unpacks args.context, and supports resume on orphaned workspaces', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-realhost-'));
  await fs.mkdir(path.join(dataDir, 'research/projects/project-rh'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'context/projects/project-rh/main'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/projects/project-rh/project.json'), JSON.stringify({
    projectId: 'project-rh',
    state: 'ready',
  }));
  await fs.writeFile(path.join(dataDir, 'context/projects/project-rh/main/PROBLEM.md'), '# Real Host Test Problem\n');
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-rh.json'), JSON.stringify({
    state: 'completed',
    completion: { at: 1700000000000, factIds: [hexId(2)] },
  }));
  const factsBag = {
    [hexId(1)]: makeFact(hexId(1), 'Base Lemma.', []),
    [hexId(2)]: makeFact(hexId(2), 'Main Theorem.', [hexId(1)]),
  };

  // Simulate Hana Host strictness:
  // - Paper Studio role agents start in default 'standard' tool_call_mode
  // - setActiveTools rejects paper_* tools unless the role agent is in 'full' mode
  // - sessions.create rejects non-contract keys (visibility, title)
  // - sessions.send requires `text` (rejects `message`)
  // - tools execute with single object ({ ...input, context })
  const roleModes = new Map([
    ['paper-editor', 'standard'],
    ['paper-writer', 'standard'],
    ['paper-referee', 'standard'],
    ['paper-citation', 'standard'],
    ['paper-reader', 'standard'],
  ]);
  const updatedTitles = [];
  const sentPayloads = [];
  const registeredTools = new Map();
  let sessionSeq = 0;
  const sessionAgents = new Map();

  const strictSdk = {
    dataDir,
    tools: {
      async register(def) {
        registeredTools.set(def.name, def);
        return async () => { registeredTools.delete(def.name); };
      },
    },
    sessions: {
      async create(req) {
        assert.equal(Object.hasOwn(req, 'visibility'), false, 'sessions.create must not pass visibility');
        assert.equal(Object.hasOwn(req, 'title'), false, 'sessions.create must not pass title');
        assert.equal(req.namespace, 'home');
        assert.equal(req.memoryEnabled, false);
        assert.equal(req.thinkingLevel, 'high', 'paper-editor sessions.create must inherit saved thinkingLevel');
        sessionSeq += 1;
        const sessionId = `sess-ed-${sessionSeq}`;
        const sessionPath = `/home/sessions/${sessionId}.jsonl`;
        sessionAgents.set(sessionId, req.agentId);
        return {
          ok: true,
          sessionId,
          sessionPath,
          path: sessionPath,
          agentId: req.agentId,
          cwd: req.cwd,
          namespace: 'home',
          visibility: 'public',
          ownerPluginId: 'hana-math',
          kind: req.kind,
        };
      },
      async update({ sessionId, title, thinkingLevel }) {
        updatedTitles.push({ sessionId, title, thinkingLevel });
        return { ok: true, sessionId };
      },
      async setActiveTools({ sessionId, toolNames }) {
        const agentId = sessionAgents.get(sessionId);
        const roleId = agentId.replace(/^hana-math-/, '');
        if (roleModes.get(roleId) !== 'full') {
          const unavailable = toolNames.filter(t => t.startsWith('paper_'));
          const err = new Error(`setSessionActiveTools: requested tools are unavailable for this session: ${unavailable.join(', ')}`);
          err.code = 'APP_HOST_ERROR';
          err.operation = 'session:set-active-tools';
          throw err;
        }
        return { sessionId, toolNames: [...toolNames], effective: 'current', pendingToolNames: null };
      },
      async send(req) {
        assert.equal(Object.hasOwn(req, 'message'), false, 'sessions.send must use `text`, not `message`');
        assert.equal(typeof req.text, 'string');
        assert.ok(req.text.trim().length > 0);
        sentPayloads.push(req);
        return { ok: true, accepted: true, sessionId: req.sessionId };
      },
    },
  };

  const strictProfiles = {
    async getRoleModel(role) {
      return { role, agentId: `hana-math-${role}`, model: { provider: 'anthropic', id: 'claude-sonnet' }, thinkingLevel: 'high' };
    },
    async getRoleToolStatus(role) {
      return {
        role,
        agentId: `hana-math-${role}`,
        resolvedMode: roleModes.get(role),
        appEnabled: true,
        disabledTools: [],
      };
    },
    async setRoleToolMode(role, expectedAgentId, mode) {
      assert.equal(expectedAgentId, `hana-math-${role}`);
      roleModes.set(role, mode);
      return { saved: true, changed: true };
    },
  };

  const paperService = createPaperService(strictSdk, {
    profiles: strictProfiles,
    readCore: async (pid, op, args) => {
      assert.equal(pid, 'project-rh');
      if (op === 'fact_graph_map') {
        const nodes = Object.values(factsBag).map(f => ({ fact_id: f.fact_id, predecessors: f.predecessors, statement: f.markdown }));
        return { total_facts: nodes.length, facts: nodes };
      }
      if (op === 'fact_get') return factsBag[args.fact_id];
      if (op === 'gm_recent') return { entries: [] };
      throw new Error(`unexpected op ${op}`);
    },
  });
  const disposeTools = await paperService.registerTools(strictSdk);

  try {
    // 1. Invoke math_paper using Hana Host's single-argument shape ({ ...input, context })
    const mathPaperTool = registeredTools.get('math_paper');
    assert.ok(mathPaperTool);
    const createRes = await mathPaperTool.execute({
      action: 'create',
      paperId: 'paper-rh-1',
      title: 'Real Host Test Paper',
      sources: [{ projectId: 'project-rh' }],
      context: { sessionPath: '/home/sessions/shiraha.jsonl', callToken: 'tok-1' },
    });
    assert.equal(createRes.isError, undefined, JSON.stringify(createRes.details));
    assert.equal(createRes.details.ok, true);
    assert.equal(roleModes.get('paper-editor'), 'full', 'paper-editor should be auto-upgraded to full tool_call_mode');
    assert.equal(updatedTitles.length, 1);
    assert.match(updatedTitles[0].title, /Real Host Test Paper/);
    assert.equal(updatedTitles[0].thinkingLevel, 'high');
    assert.equal(sentPayloads.length, 1);
    assert.match(sentPayloads[0].text, /Stage 0\. Read the brief[\s\S]*Stage 4\. Obtain an independent/);

    // 2. Invoke internal paper_source_graph and paper_file using Hana Host's single-argument shape ({ ...input, context })
    const edSessionPath = createRes.details.editorSession.sessionPath;
    const graphRes = await registeredTools.get('paper_source_graph').execute({
      action: 'skeleton',
      context: { sessionPath: edSessionPath, callToken: 'tok-ed-1' },
    });
    assert.equal(graphRes.isError, undefined, JSON.stringify(graphRes.details));
    assert.equal(graphRes.details.ok, true);
    assert.equal(graphRes.details.skeleton.totalFacts, 2);

    const fileRes = await registeredTools.get('paper_file').execute({
      action: 'list',
      context: { sessionPath: edSessionPath, callToken: 'tok-ed-2' },
    });
    assert.equal(fileRes.isError, undefined, JSON.stringify(fileRes.details));
    assert.equal(fileRes.details.ok, true);

    // 2b. paper_file handles '.', './', trailing '/' and hides absolute paths on missing files while still blocking '..'
    for (const dir of ['.', './', 'versions/v1/']) {
      const dotList = await registeredTools.get('paper_file').execute({
        action: 'list',
        dir,
        context: { sessionPath: edSessionPath, callToken: 'tok-ed-dot' },
      });
      assert.equal(dotList.isError, undefined, `dir=${dir}: ${JSON.stringify(dotList.details)}`);
      assert.equal(dotList.details.ok, true);
    }
    const dotRead = await registeredTools.get('paper_file').execute({
      action: 'read',
      path: './BRIEF.md',
      context: { sessionPath: edSessionPath, callToken: 'tok-ed-read' },
    });
    assert.equal(dotRead.isError, undefined, JSON.stringify(dotRead.details));
    assert.equal(dotRead.details.path, 'BRIEF.md');

    const missingRead = await registeredTools.get('paper_file').execute({
      action: 'read',
      path: 'builds/latest/compile.log',
      context: { sessionPath: edSessionPath, callToken: 'tok-ed-missing' },
    });
    assert.equal(missingRead.isError, true);
    assert.equal(missingRead.details.error.code, 'PAPER_FILE_NOT_FOUND');
    assert.equal(missingRead.details.error.message.includes(dataDir), false, 'must not leak absolute host path');

    const traversalList = await registeredTools.get('paper_file').execute({
      action: 'list',
      dir: '../outside',
      context: { sessionPath: edSessionPath, callToken: 'tok-ed-trav' },
    });
    assert.equal(traversalList.isError, true);
    assert.equal(traversalList.details.error.code, 'PAPER_UNSAFE_PATH');

    // 3. Simulate an orphaned workspace left with editorSession: null (like a prior failed create) and recover via resume
    await paperService.store.createPaper({
      paperId: 'paper-orphan-1',
      title: 'Orphaned Workspace',
      sources: [{ projectId: 'project-rh', label: 'rh', headlineFactIds: [hexId(2)] }],
      brief: '',
      narrative: '',
      notation: '',
      referenceLedger: { schemaVersion: 1, entries: [] },
    });
    roleModes.set('paper-editor', 'standard'); // Reset to standard to prove resume upgrades too
    const resumeCreated = await mathPaperTool.execute({
      action: 'resume',
      paperId: 'paper-orphan-1',
      instructions: 'Focus on Theorem 1.',
      context: { sessionPath: '/home/sessions/shiraha.jsonl' },
    });
    assert.equal(resumeCreated.isError, undefined, JSON.stringify(resumeCreated.details));
    assert.equal(resumeCreated.details.ok, true);
    assert.equal(resumeCreated.details.resumed, 'editor-created');
    assert.equal(roleModes.get('paper-editor'), 'full');
    assert.equal(sentPayloads.length, 2);
    assert.match(sentPayloads[1].text, /Focus on Theorem 1\./);

    // Calling resume again on an existing editorSession sends a follow-up nudge without duplicating the session
    const resumeNudge = await mathPaperTool.execute({
      action: 'resume',
      paperId: 'paper-orphan-1',
      instructions: 'Continue drafting Section 2.',
      context: { sessionPath: '/home/sessions/shiraha.jsonl' },
    });
    assert.equal(resumeNudge.isError, undefined, JSON.stringify(resumeNudge.details));
    assert.equal(resumeNudge.details.resumed, 'message-sent');
    assert.equal(sentPayloads.length, 3);
    assert.equal(sentPayloads[2].text, 'Continue drafting Section 2.');
  } finally {
    await disposeTools();
    await paperService.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('paper_dispatch runs non-blocking via Host sdk.tasks, settles on completion, and supports status/result/stop', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-async-dispatch-'));
  await fs.mkdir(path.join(dataDir, 'research/projects/project-ad'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'context/projects/project-ad/main'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/projects/project-ad/project.json'), JSON.stringify({ projectId: 'project-ad', state: 'ready' }));
  await fs.writeFile(path.join(dataDir, 'context/projects/project-ad/main/PROBLEM.md'), '# Async Dispatch Test\n');
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-ad.json'), JSON.stringify({
    state: 'completed',
    completion: { at: 1700000000000, factIds: [hexId(2)] },
  }));
  const factsBag = {
    [hexId(1)]: makeFact(hexId(1), 'Base Lemma.', []),
    [hexId(2)]: makeFact(hexId(2), 'Main Theorem.', [hexId(1)]),
  };

  let taskSeq = 0;
  const tasks = new Map();
  const inFlight = new Map();
  let stoppedCount = 0;

  const asyncSdk = {
    dataDir,
    tasks: {
      async create(input) {
        assert.equal(input.scope, 'session');
        assert.equal(input.delivery, 'next-step');
        assert.ok(input.callToken);
        taskSeq += 1;
        const taskId = `task-paper-${taskSeq}`;
        tasks.set(taskId, { taskId, status: 'running', input, result: null, error: null });
        return { taskId, scope: 'session', delivery: 'next-step' };
      },
      async complete(taskId, result) {
        const t = tasks.get(taskId);
        t.status = 'completed';
        t.result = result;
        return t;
      },
      async fail(taskId, error) {
        const t = tasks.get(taskId);
        t.status = 'failed';
        t.error = error;
        return t;
      },
      async cancel(taskId, reason) {
        const t = tasks.get(taskId);
        t.status = 'canceled';
        t.error = reason;
        return t;
      },
    },
    sessions: {
      async create() { return { sessionId: 'ed-async', sessionPath: '/home/ed-async.jsonl', namespace: 'home', visibility: 'public' }; },
      async setActiveTools({ sessionId, toolNames }) { return { sessionId, toolNames, effective: 'current' }; },
      async send() { return { ok: true, accepted: true }; },
    },
  };

  const deferredSessions = {
    start(spec) {
      let resolveDone;
      const done = new Promise(resolve => { resolveDone = resolve; });
      const key = `${spec.role}:${inFlight.size + 1}`;
      inFlight.set(key, {
        spec,
        finish: outcome => resolveDone(outcome),
      });
      return {
        done,
        stop: async () => {
          stoppedCount += 1;
          resolveDone({ state: 'stopped', error: 'STOPPED', finalText: '' });
        },
      };
    },
    dispose: async () => {},
  };

  const paperService = createPaperService(asyncSdk, {
    sessions: deferredSessions,
    resolveRoleSelection: async role => ({ agentId: `hana-math-${role}`, model: { provider: 'openai', id: 'gpt-5' } }),
    readCore: async (_pid, op, args) => {
      if (op === 'fact_graph_map') {
        const nodes = Object.values(factsBag).map(f => ({ fact_id: f.fact_id, predecessors: f.predecessors, statement: f.markdown }));
        return { total_facts: nodes.length, facts: nodes };
      }
      if (op === 'fact_get') return factsBag[args.fact_id];
      if (op === 'gm_recent') return { entries: [] };
      throw new Error(`unexpected op ${op}`);
    },
  });

  try {
    const created = await paperService.create({
      paperId: 'paper-async-1',
      autoDraft: false,
      sources: [{ projectId: 'project-ad' }],
    });
    const edCtx = { sessionPath: created.editorSession.sessionPath, callToken: 'tok-async-ed' };

    // Complete Stage 0 prerequisites before writer dispatch
    await paperService.store.writeText('paper-async-1', 'OUTLINE.md', '# Outline\n\n## Section 1\n## Section 2\n');
    await paperService.store.writeJson('paper-async-1', 'REFERENCE_LEDGER.json', { schemaVersion: 1, preDraftCompletedAt: Date.now(), noExternalRefsNeeded: true, entries: [] });

    // 1. Parallel batch dispatch returns immediately WITHOUT waiting for subagents to finish
    const batch = await paperService.toolHandlers.paper_dispatch({
      parallelGroup: 'draft-v1',
      items: [
        { role: 'writer', section: '01-intro', task: 'Write intro', files: ['sections/01-intro.tex'] },
        { role: 'writer', section: '02-main', task: 'Write main', files: ['sections/02-main.tex'] },
      ],
    }, edCtx);
    assert.equal(batch.ok, true);
    assert.equal(batch.async, true);
    assert.equal(batch.status, 'running');
    assert.equal(batch.parallel, true);
    assert.equal(batch.taskIds.length, 2);
    assert.deepEqual(batch.taskIds, batch.runs.map(run => run.taskId));
    assert.equal(inFlight.size, 2);

    const run1 = batch.runs[0];
    const run2 = batch.runs[1];

    // 2. status reports 2 active runs while still in flight
    const st = await paperService.toolHandlers.paper_dispatch({ action: 'status' }, edCtx);
    assert.equal(st.ok, true);
    assert.equal(st.activeCount, 2);

    // 3. Complete run1 -> Host task completes and action:"result" returns full completed output
    const flight1 = [...inFlight.values()].find(f => f.spec.kind.endsWith(`:${run1.runId}`));
    const flight2 = [...inFlight.values()].find(f => f.spec.kind.endsWith(`:${run2.runId}`));
    assert.ok(flight1 && flight2, 'both flights matched by runId');
    flight1.finish({ state: 'completed', finalText: 'Section 1 written.' });
    for (let i = 0; i < 50 && tasks.get(run1.taskId).status !== 'completed'; i += 1) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.equal(tasks.get(run1.taskId).status, 'completed');
    assert.match(tasks.get(run1.taskId).result.finalText, /Writer returned work for v1.*Section 1 written\./);

    const res1 = await paperService.toolHandlers.paper_dispatch({ action: 'result', runId: run1.runId }, edCtx);
    assert.equal(res1.ok, true);
    assert.equal(res1.status, 'completed');
    assert.equal(res1.finalText, tasks.get(run1.taskId).result.finalText);

    // 4. Stop run2 cleanly -> aborts handle and cancels Host task
    const stop2 = await paperService.toolHandlers.paper_dispatch({ action: 'stop', runId: run2.runId }, edCtx);
    assert.equal(stop2.ok, true);
    assert.equal(stop2.status, 'stopped');
    assert.ok(stoppedCount >= 1);
    assert.equal(tasks.get(run2.taskId).status, 'canceled');
    void flight2;

    // 5. Self-service paper_dispatch({ action: "start_polish" }):
    //    - Refused before v1 is READY
    await assert.rejects(
      () => paperService.toolHandlers.paper_dispatch({ action: 'start_polish', theme: 'structure' }, edCtx),
      { code: 'PAPER_POLISH_REQUIRES_READY' },
    );
    //    - Promote v1 to READY -> start_polish creates v2, updates active version, and stays idempotent while v2 is IN_PROGRESS
    await paperService.store.writeText('paper-async-1', 'versions/v1/manuscript/main.tex', '\\documentclass{amsart}\n\\begin{document}\nV1 text.\n\\end{document}\n');
    const digestV1 = await paperService.store.computeManuscriptDigest('paper-async-1', 'v1');
    await paperService.store.promoteVersion('paper-async-1', 'v1', { manuscriptDigest: digestV1.digest });

    const forked = await paperService.toolHandlers.paper_dispatch({
      action: 'start_polish',
      theme: 'structure',
      instructions: 'Reorganize geometric reduction ahead of Section 2.',
    }, edCtx);
    assert.equal(forked.ok, true);
    assert.equal(forked.alreadyOpen, false);
    assert.equal(forked.baseVersion, 'v1');
    assert.equal(forked.version, 'v2');
    assert.equal(forked.pipeline, 'polish');

    // Calling start_polish again while v2 is IN_PROGRESS reuses v2 without duplicating v3
    const repeated = await paperService.toolHandlers.paper_dispatch({ action: 'start_polish', theme: 'structure' }, edCtx);
    assert.equal(repeated.ok, true);
    assert.equal(repeated.alreadyOpen, true);
    assert.equal(repeated.version, 'v2');

    // Editor cannot write manuscript/*.tex directly; writer can write v2 while v1 remains frozen
    await assert.rejects(
      () => paperService.toolHandlers.paper_file({
        action: 'write',
        path: 'versions/v2/manuscript/main.tex',
        content: 'editor direct edit blocked',
      }, edCtx),
      { code: 'PAPER_FILE_FORBIDDEN' },
    );
    const writerCtx = { sessionPath: '/sub/writer-v2.jsonl' };
    paperService.bindings.register({ sessionPath: writerCtx.sessionPath, paperId: 'paper-async-1', roleId: 'paper-writer', activeVersion: 'v2' });
    const v2Write = await paperService.toolHandlers.paper_writer_file({
      action: 'write',
      path: 'versions/v2/manuscript/main.tex',
      content: '\\documentclass{amsart}\n\\begin{document}\nV2 polished text.\n\\end{document}\n',
    }, writerCtx);
    assert.equal(v2Write.ok, true);
    await assert.rejects(
      () => paperService.toolHandlers.paper_writer_file({
        action: 'write',
        path: 'versions/v1/manuscript/main.tex',
        content: 'tamper',
      }, writerCtx),
      { code: 'PAPER_FILE_FORBIDDEN' },
    );
    await assert.rejects(
      () => paperService.store.writeText('paper-async-1', 'versions/v1/manuscript/main.tex', 'tamper'),
      { code: 'PAPER_VERSION_FROZEN' },
    );
  } finally {
    await paperService.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

async function compiledReview(store, paperId, review) {
  await store.createPaper({ paperId, sources: [{ projectId: 'source-a' }] });
  await store.writeText(paperId, 'versions/v1/manuscript/main.tex', 'Reviewed.');
  const digest = await compiledVersion(store, paperId, 'v1');
  await store.writeJson(paperId, 'versions/v1/reviews/referee-round-1.json',
    { round: 1, manuscriptDigest: digest, ...review });
}

async function compiledVersion(store, paperId, version) {
  const { digest } = await store.computeManuscriptDigest(paperId, version);
  const build = `versions/${version}/builds/latest`;
  await store.writeFileRaw(paperId, `${build}/main.pdf`, MINIMAL_PDF);
  await store.writeJson(paperId, `${build}/summary.json`, { ok: true, pdfBytes: MINIMAL_PDF.length, manuscriptDigest: digest });
  await store.writeText(paperId, `${build}/compile.log`, 'Passed');
  return digest;
}

test('freezing a delivery rejects pending build and review writes and refuses new ones', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-freeze-'));
  const paperId = 'paper-freeze', version = 'v1', editor = { sessionPath: '/editor' };
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  let compileCalls = 0, sessionCalls = 0;
  const papers = createPaperService({ dataDir }, {
    sourceReader: { verifyHeadlineFacts: async () => ({ valid: true }) },
    resolveRoleSelection: async role => ({ agentId: role }),
    sessions: {
      start({ role, onBound }) {
        ++sessionCalls;
        const done = onBound({ sessionPath: '/' + role }).then(() => resume.promise).then(() => ({ state: 'completed' }));
        return { done, stop: () => resume.resolve() };
      },
    },
    texCompiler: {
      ...makeMockCompiler(dataDir),
      async compileDirectory({ buildDir }) {
        ++compileCalls;
        started.resolve();
        await resume.promise;
        for (const file of ['main.pdf', 'summary.json', 'compile.log']) await fs.writeFile(path.join(buildDir, file), 'failed');
        return { ok: false, summary: { ok: false } };
      },
    },
  });
  let compile;
  t.after(async () => {
    resume.resolve();
    await compile?.catch(() => {});
    await papers.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const { store, toolHandlers: h, bindings } = papers;
  await compiledReview(store, paperId, { verdict: 'accept', issues: [] });
  bindings.register({ ...editor, roleId: 'paper-editor', paperId, activeVersion: version });
  const review = { role: 'referee', task: 'Recheck', round: 2, async: true };
  const audit = { role: 'citation', task: 'Audit', stage: 'audit', round: 1, async: true };
  await h.paper_dispatch(review, editor);
  await h.paper_dispatch(audit, editor);
  compile = h.paper_compile({ version }, editor);
  await started.promise;
  const frozen = await papers.invoke({ action: 'deliver', paperId, version });
  assert.equal(frozen.promoted, true);
  const snapshot = async () => {
    const files = await store.listFiles(paperId);
    return Promise.all(files.map(async file => [file, await store.readFileRaw(paperId, file)]));
  };
  const before = await snapshot();
  const blocked = { code: 'PAPER_VERSION_FROZEN' };
  await assert.rejects(h.paper_review_submit({ round: 2, verdict: 'accept', issues: [], summary: 'Late review' },
    { sessionPath: '/paper-referee' }), blocked);
  await assert.rejects(h.paper_ledger_update({ stage: 'audit', round: 1, auditVerdict: 'pass', auditSummary: 'Late audit' },
    { sessionPath: '/paper-citation' }), blocked);
  resume.resolve();
  await assert.rejects(compile, blocked);
  await assert.rejects(h.paper_compile({ version }, editor), blocked);
  await assert.rejects(h.paper_dispatch(review, editor), blocked);
  await assert.rejects(h.paper_dispatch(audit, editor), blocked);
  assert.equal(compileCalls, 1);
  assert.equal(sessionCalls, 2);
  assert.deepEqual(await snapshot(), before);
});

test('redelivery repairs a missing current version only after rechecking all frozen evidence', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-promote-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const paperId = 'paper-promotion', version = 'v1', args = { action: 'deliver', paperId, version };
  const sourceReader = { verifyHeadlineFacts: async () => ({ valid: true }) };
  const files = createContextStore(dataDir);
  const store = createPaperStore({ dataDir, store: files });
  const service = createPaperService({ dataDir }, { paperStore: store, sourceReader, texCompiler: makeMockCompiler(dataDir) });
  await compiledReview(store, paperId, { verdict: 'accept', issues: [] });
  const write = files.write;
  files.write = async (name, ...rest) => {
    if (name.endsWith('/paper.json')) throw new Error('Interrupted metadata write');
    return write(name, ...rest);
  };
  await assert.rejects(service.invoke(args), /Interrupted metadata write/);
  await service.dispose();
  const restored = createPaperService({ dataDir }, { sourceReader });
  t.after(() => restored.dispose());
  const original = await store.readVersionStatus(paperId, version);
  assert.equal(original.frozen, true);
  const file = store.absolutePath(paperId, 'versions/v1/builds/latest/main.pdf');
  const pdf = await fs.readFile(file);
  await fs.writeFile(file, 'Changed PDF');
  assert.equal((await restored.invoke(args)).ready, false);
  assert.equal((await store.readPaperMeta(paperId)).currentVersion, null);
  await fs.writeFile(file, pdf);
  assert.equal((await restored.invoke(args)).currentVersion, version);
  assert.equal((await restored.invoke(args)).promoted, false);
  assert.deepEqual(await store.readVersionStatus(paperId, version), original);
});

async function revisionFixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-revision-'));
  const paperId = 'paper-revision', editor = { sessionPath: '/editor' };
  const papers = createPaperService({ dataDir }, {
    sourceReader: { verifyHeadlineFacts: async () => ({ valid: true }) },
    texCompiler: makeMockCompiler(dataDir), sessions: { start: () => assert.fail('unexpected launch') },
  });
  t.after(async () => {
    await papers.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const { store } = papers;
  await compiledReview(store, paperId, { verdict: 'accept', issues: [] });
  const deliver = args => papers.invoke({ action: 'deliver', paperId, ...args });
  assert.equal((await deliver()).currentVersion, 'v1');
  papers.bindings.register({ ...editor, paperId, roleId: 'paper-editor', activeVersion: 'v1' });
  return { store, paperId, deliver, polish: () => papers.invoke({ action: 'polish', paperId }),
    start: () => papers.toolHandlers.paper_dispatch({ action: 'start_polish' }, editor) };
}

for (const entry of ['deliver', 'polish', 'start']) {
  test(`interrupted v2 promotion: ${entry} rechecks the latest frozen version before choosing a base`, async t => {
    const fixture = await revisionFixture(t);
    const { store, paperId, polish, deliver } = fixture;
    await polish();
    assert.equal((await deliver()).version, 'v1');
    const before = await store.readPaperMeta(paperId);
    await store.writeText(paperId, 'versions/v2/manuscript/refs.bib', '% Corrected.');
    await compiledVersion(store, paperId, 'v2');
    const frozen = await deliver({ version: 'v2', revisionScope: 'citation_only' });
    assert.equal(frozen.currentVersion, 'v2');
    await store.writePaperMeta(paperId, before);
    assert.equal((await deliver({ version: 'v1' })).currentVersion, 'v1');
    const file = frozen.artifacts.pdfPath;
    await fs.writeFile(file, 'Different PDF');
    if (entry === 'deliver') {
      const blocked = await deliver();
      assert.equal(blocked.version, 'v2');
      assert.equal(blocked.ready, false);
    } else await assert.rejects(fixture[entry](), { code: 'PAPER_POLISH_REQUIRES_READY' });
    const unchanged = await store.readPaperMeta(paperId);
    assert.deepEqual([unchanged.currentVersion, unchanged.latestVersion], ['v1', 'v2']);
    await fs.writeFile(file, MINIMAL_PDF);
    const result = await fixture[entry]();
    assert.equal(result.currentVersion, 'v2');
    if (entry === 'deliver') {
      assert.equal(result.version, 'v2');
      assert.equal(result.promoted, true);
    } else {
      assert.equal(result.version, 'v3');
      assert.equal(result.baseVersion, 'v2');
      assert.equal(await store.readText(paperId, 'versions/v3/manuscript/refs.bib'), '% Corrected.');
    }
  });
}

test('revision requests share delivery exclusion', async t => {
  const { deliver, polish, start } = await revisionFixture(t);
  const delivering = deliver();
  await assert.rejects(polish(), { code: 'PAPER_WRITE_BUSY' });
  assert.equal((await delivering).ready, true);
  const [opened, concurrent] = await Promise.allSettled([polish(), start()]);
  assert.equal(opened.value?.version, 'v2');
  assert.equal(concurrent.reason?.code, 'PAPER_WRITE_BUSY');
  assert.equal((await start()).alreadyOpen, true);
});

test('revision requests refuse an open version with no saved plan', async t => {
  const { store, paperId, polish, start } = await revisionFixture(t);
  await polish();
  const plan = store.absolutePath(paperId, 'versions/v2/polish-plan.json');
  await fs.rename(plan, plan + '.lost');
  for (const open of [polish, start]) {
    await assert.rejects(open(), { code: 'PAPER_META_INVALID', message: /v2.*revision plan/ });
  }
  assert.equal((await store.readPaperMeta(paperId)).latestVersion, 'v2');
});

for (const revisionScope of ['citation_only', 'prose_only']) {
  test(`revision ${revisionScope} inherits review by digest despite a truncated diff`, async t => {
    const { store, paperId, deliver, polish } = await revisionFixture(t);
    await polish();
    const file = revisionScope === 'citation_only' ? 'refs.bib' : 'main.tex';
    const text = await store.readText(paperId, `versions/v1/manuscript/${file}`);
    await store.writeText(paperId, `versions/v2/manuscript/${file}`, '% ' + 'a'.repeat(50000) + '\n' + text + '\n% End');
    await compiledVersion(store, paperId, 'v2');
    const args = { version: 'v2', revisionScope };
    const promoted = await deliver(args);
    assert.equal(promoted.baseVersionDiff.complete, false);
    assert.equal(promoted.revisionScope, revisionScope);
    assert.equal(promoted.ready, true, JSON.stringify(promoted.blockers));
  });
}

test('revision requests cannot inherit a review if the base status is missing', async t => {
  const { store, paperId, deliver, polish } = await revisionFixture(t);
  await polish();
  await compiledVersion(store, paperId, 'v2');
  const base = store.absolutePath(paperId, 'versions/v1/status.json');
  await fs.rename(base, base + '.lost');
  const blocked = await deliver({ version: 'v2', revisionScope: 'prose_only' });
  assert.equal(blocked.revisionScope, 'math');
  assert.equal(blocked.ready, false);
});

test('an exception and its files survive restart, package failure never promotes, and changed files never redeliver', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-redeliver-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const paperId = 'paper-redeliver', version = 'v1', editor = { sessionPath: '/editor' };
  const sourceReader = { verifyHeadlineFacts: async () => ({ valid: true }) };
  const compiler = makeMockCompiler(dataDir);
  let failPackage = true;
  const papers = createPaperService({ dataDir }, {
    sourceReader,
    texCompiler: { async packageArxivSource(options) {
      if (failPackage) throw new Error('Package failed');
      return compiler.packageArxivSource(options);
    } },
  });
  const { store } = papers;
  await compiledReview(store, paperId, {
    verdict: 'major-revision',
    issues: [{ id: 'REF-1', severity: 'must-fix', problem: 'Use a different symbol.' }],
  });
  const args = { action: 'deliver', paperId, version, waiveIssues: [{ issueId: 'REF-1', reason: 'Standard convention.' }] };
  await assert.rejects(papers.invoke(args), /Package failed/);
  assert.equal((await store.readPaperMeta(paperId)).currentVersion, null);
  assert.equal(await store.isVersionFrozen(paperId, version), false);
  failPackage = false;
  const first = await papers.invoke(args);
  assert.equal(first.promoted, true);
  assert.equal(first.waivedApplied[0].reason, 'Standard convention.');
  await papers.dispose();

  const restarted = createPaperService({ dataDir }, { sourceReader });
  t.after(() => restarted.dispose());
  await assert.rejects(restarted.toolHandlers.paper_deliver({ version }, editor), { code: 'PAPER_CALLER_UNBOUND' });
  restarted.bindings.register({ ...editor, paperId, roleId: 'paper-editor', activeVersion: version });
  await checkRedelivery(restarted, first, editor);
  const recheck = () => restarted.invoke({ action: 'deliver', paperId, version });
  for (const key of ['pdfPath', 'zipPath', 'manifestPath']) {
    const file = first.artifacts[key];
    const original = await fs.readFile(file);
    const altered = Buffer.from(original);
    altered[0] ^= 1;
    await fs.writeFile(file, altered);
    const blocked = await recheck();
    assert.equal(blocked.ready, false);
    assert.equal(blocked.frozen, true);
    assert.equal(blocked.artifacts, undefined);
    assert.ok(blocked.blockers.some(b => b.message.includes(path.basename(file))));
    assert.deepEqual(await fs.readFile(file), altered);
    await fs.writeFile(file, original);
  }
  const statusPath = store.absolutePath(paperId, 'versions/v1/status.json');
  const original = await fs.readFile(statusPath, 'utf8');
  const legacy = JSON.parse(original);
  delete legacy.artifacts;
  delete legacy.revisionScope;
  await fs.writeFile(statusPath, JSON.stringify(legacy));
  const unavailable = await recheck();
  assert.equal(unavailable.frozen, true);
  assert.equal(unavailable.ready, false);
  assert.deepEqual(unavailable.blockers.map(b => b.gate), ['artifacts']);
  assert.deepEqual(await store.readVersionStatus(paperId, version), legacy);
  await fs.writeFile(statusPath, original);
  await fs.rm(first.artifacts.zipPath);
  assert.equal((await recheck()).ready, false);
  await assert.rejects(fs.stat(first.artifacts.zipPath), { code: 'ENOENT' });
});

test('one review starts per paper, version, role and round even if selection returns after a competing submission', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-round-'));
  const paperId = 'paper-round', editor = { sessionPath: '/editor' };
  const selecting = Promise.withResolvers(), resume = Promise.withResolvers();
  const starts = [];
  let delay = false;
  const papers = createPaperService({ dataDir }, {
    resolveRoleSelection: async role => {
      if (delay) {
        delay = false;
        selecting.resolve();
        await resume.promise;
      }
      return { agentId: role };
    },
    sessions: { start(input) {
      starts.push(input.role);
      const ctx = { sessionPath: '/review-' + starts.length };
      const done = input.onBound(ctx).then(async () => {
        if (starts.length === 1) return { state: 'failed', error: 'No submission' };
        const { round } = await papers.bindings.resolve(ctx);
        if (input.role === 'paper-referee') {
          await papers.toolHandlers.paper_review_submit({ round, verdict: 'accept', issues: [], summary: 'Sound.' }, ctx);
        } else {
          await papers.toolHandlers.paper_ledger_update({ stage: 'audit', round, auditVerdict: 'pass', auditSummary: 'Checked.' }, ctx);
        }
        return { state: 'completed' };
      });
      return { done, stop: async () => {} };
    } },
  });
  t.after(async () => {
    resume.resolve();
    await papers.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  await papers.store.createPaper({ paperId, sources: [{ projectId: 'source-a' }] });
  papers.bindings.register({ ...editor, roleId: 'paper-editor', paperId, activeVersion: 'v1' });
  const dispatch = args => papers.toolHandlers.paper_dispatch(args, editor);
  const review = { role: 'referee', round: 1, task: 'Check the proof.' };
  assert.equal((await dispatch(review)).ok, false);

  delay = true;
  const slow = dispatch(review);
  await selecting.promise;
  const fast = await dispatch(review);
  assert.equal(fast.reviewSummary.verdict, 'accept');
  resume.resolve();
  await assert.rejects(slow, { code: 'PAPER_DISPATCH_INVALID_INPUT' });
  assert.equal(starts.length, 2);

  const audit = { role: 'citation', stage: 'audit', task: 'Check references.' };
  const batch = await dispatch({ items: [{ ...review, round: 2 }, audit, audit] });
  assert.equal(batch.ok, false);
  assert.equal(batch.results[0].reviewSummary.round, 2);
  assert.equal(batch.results[1].citationAuditSummary.verdict, 'pass');
  assert.equal(batch.results[2].error.code, 'PAPER_DISPATCH_INVALID_INPUT');
  assert.equal(starts.length, 4);
});

test('concurrent writers own their actual files across batches, including solo tasks and volume aliases', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-owners-'));
  const editor = { sessionPath: '/editor' }, paperId = 'paper-owners', version = 'v1';
  const runs = [];
  const papers = createPaperService({ dataDir }, {
    resolveRoleSelection: async role => ({ agentId: role }),
    sessions: { start({ onBound }) {
      const { promise: done, resolve } = Promise.withResolvers();
      const run = { sessionPath: '/writer-' + runs.length, finish: () => resolve({ state: 'stopped' }) };
      runs.push(run);
      onBound(run);
      return { done, stop: run.finish };
    } },
  });
  t.after(async () => {
    await papers.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const { store, bindings, toolHandlers: h } = papers;
  await store.createPaper({ paperId, sources: [{ projectId: 'source-a' }],
    outline: '# Outline\n\nProof', referenceLedger: { entries: [], preDraftCompletedAt: Date.now() } });
  bindings.register({ ...editor, paperId, roleId: 'paper-editor', activeVersion: version });
  const writer = (...files) => ({ role: 'writer', task: 'Edit the lemma', files });
  const dispatch = spec => h.paper_dispatch({ ...spec, async: true }, editor);
  const conflict = { code: 'PAPER_DISPATCH_FILE_CONFLICT' };

  const upper = 'sections/Lemma.tex', lower = 'sections/lemma.tex';
  const dir = 'versions/v1/manuscript/';
  await store.writeText(paperId, dir + upper, 'Original');
  const sameFile = await fs.stat(store.absolutePath(paperId, dir + lower)).then(() => true, e => {
    if (e.code === 'ENOENT') return false;
    throw e;
  });
  const batch = await dispatch({ items: [writer(upper), writer(lower), writer('main.tex')] });
  assert.equal(batch.results[0].ok, true);
  assert.equal(batch.results[2].ok, true);
  if (sameFile) assert.equal(batch.results[1].error?.code, conflict.code);
  else assert.equal(batch.results[1].ok, true);
  assert.equal(runs.length, sameFile ? 2 : 3);
  for (const [one, two] of [['Maß', 'Mass'], ['Σ', 'ς'], ['µ', 'μ'], ['ı', 'I']]) {
    const a = 'sections/' + one + '.tex', b = 'sections/' + two + '.tex';
    await store.writeText(paperId, dir + a, 'Original');
    const [file, alias] = await Promise.all([a, b].map(name => fs.stat(store.absolutePath(paperId, dir + name))
      .catch(e => { if (e.code !== 'ENOENT') throw e; return null; })));
    const same = alias && file.dev === alias.dev && file.ino === alias.ino;
    assert.ok((await dispatch(writer(a))).ok);
    if (same) await assert.rejects(dispatch(writer(b)), conflict);
    else assert.ok((await dispatch(writer(b))).ok);
  }
  await assert.rejects(dispatch(writer('manuscript/' + upper)), conflict);
  await assert.rejects(dispatch(writer()), conflict);
  assert.equal((await dispatch(writer('sections/proof.tex'))).ok, true);
  assert.equal((await dispatch(writer('NOTATION.md'))).ok, true);
  await assert.rejects(h.paper_file({ action: 'write', path: 'NOTATION.md', content: 'Changed' }, editor),
    { code: 'PAPER_FILE_FORBIDDEN' });

  const intruder = { sessionPath: '/sole-writer' };
  bindings.register({ ...intruder, paperId, roleId: 'paper-writer', activeVersion: version });
  const edit = { action: 'write', path: dir + lower, content: 'Changed' };
  await assert.rejects(h.paper_writer_file(edit, intruder), { code: 'PAPER_FILE_FORBIDDEN' });
  assert.equal(await store.readText(paperId, dir + upper), 'Original');
  const owner = bindings.snapshot().find(b => b.assignedFiles?.has(dir + upper));
  await assert.rejects(h.paper_writer_file({ ...edit, path: dir + upper }, owner), { code: 'PAPER_FILE_FORBIDDEN' });
  bindings.unregister(intruder.sessionPath);
  await h.paper_writer_file({ ...edit, path: dir + upper }, owner);
  assert.equal(await store.readText(paperId, dir + upper), 'Changed');

  await store.createVersion(paperId, { pipeline: 'polish', baseVersion: 'v1' });
  bindings.register({ ...editor, paperId, roleId: 'paper-editor' });
  const latest = await dispatch({ items: [writer('main.tex'), writer()] });
  assert.equal(latest.ok, true, JSON.stringify(latest.results));
  assert.deepEqual(latest.results.map(r => r.version), ['v2', 'v2']);
  await assert.rejects(dispatch(writer('sections/other.tex')), conflict);
});

test('blind paper IDs are checked before creating any workspace, including explicit IDs', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-blind-id-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createPaperStore({ dataDir });
  const sources = [{ projectId: 'geo-alpha', headlineFactIds: ['abcdef0123456789'] }];
  for (const paperId of ['paper-geo-alpha-case', 'paper-abcdef0123456789', 'paper-fedcba9876543210']) {
    await assert.rejects(store.createPaper({ paperId, sources }), { code: 'PAPER_INVALID_ID' });
  }
  await assert.rejects(store.createPaper({ sources: [{ projectId: 'paper' }] }), { code: 'PAPER_INVALID_ID' });
  assert.deepEqual(await store.listPapers(), []);
  const safe = await store.createPaper({ paperId: 'paper-public', sources });
  assert.equal(safe.paperId, 'paper-public');
});

test('blind assignments and live reads allow public reference identifiers without exposing source records', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-blind-'));
  const source = 'abcdef0123456789', key = 'ae0123456789abcd';
  const bib = `@article{${key}, doi={10.1000/${key}}, url={https://example.org/p/${key}}}`;
  let expectedBib = bib;
  const main = `See \\cite[vol. 3]{${key}} and \\bibitem{${key}}. \\citep*[cf.][p. 2]{X, ${key}} \\nocite{${key}}
    https://example.org/?page=3\\&ref=${key} and 10.1000/result\\#${key}.`;
  let expectedMain = main;
  let calls = 0;
  const papers = createPaperService({ dataDir }, {
    resolveRoleSelection: async role => ({ agentId: role }),
    sessions: { start(input) {
      ++calls;
      const ctx = { sessionPath: '/' + input.role };
      const done = input.onBound(ctx).then(async () => {
        assert.match(input.prompt, /Geo Alpha/);
        assert.doesNotMatch(input.prompt, /geo-alpha|private notes|abcdef0123456789/i);
        const read = input.role === 'paper-reader' ? h.paper_reader_file : h.paper_review_file;
        const query = path => read({ action: 'read', path }, ctx);
        assert.equal((await query('versions/v1/manuscript/refs.bib')).content, expectedBib);
        assert.equal((await query('versions/v1/manuscript/main.tex')).content, expectedMain);
        await assert.rejects(query('NARRATIVE.md'), { code: 'PAPER_FILE_FORBIDDEN' });
        await write('main.tex', bib);
        await assert.rejects(query('versions/v1/manuscript/main.tex'), { code: 'PAPER_FILE_FORBIDDEN' });
        await write('main.tex', expectedMain);
        await write('refs.bib', `@article{X,doi={10.1000/${source}}}`);
        await assert.rejects(query('versions/v1/manuscript/refs.bib'), { code: 'PAPER_FILE_FORBIDDEN' });
        await write('refs.bib', expectedBib);
        return { state: 'completed' };
      });
      return { done, stop: async () => {} };
    } },
  });
  t.after(async () => { await papers.dispose(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const { store, bindings, toolHandlers: h } = papers;
  const sources = [{ projectId: 'geo-alpha', headlineFactIds: [source] }];
  const { paperId } = await store.createPaper({ title: 'Geo Alpha', sources, narrative: 'private notes' });
  const editor = { sessionPath: '/editor' };
  bindings.register({ ...editor, paperId, roleId: 'paper-editor', activeVersion: 'v1' });
  const dispatch = role => h.paper_dispatch({ role, task: 'Check this manuscript.' }, editor);
  const write = (file, text) => store.writeText(paperId, 'versions/v1/manuscript/' + file, text);
  await write('main.tex', main);
  await write('refs.bib', bib);
  for (const role of ['referee', 'reader']) {
    const result = await dispatch(role);
    assert.equal(result.ok, true, result.error);
  }
  for (const privateText of [source, 'context/projects/geo-alpha/main/PROBLEM.md', `Fact ID: ${key}`, key, 'NARRATIVE.md',
    `https://example.org/${source}`, `\\cite{${source}}`, bib, `\\mycite{${key}}`, `\\cites{${key}}`,
    `\\parencites{${key}}`, `\\citecustom{${key}}`, `\\cite[${key}]{X}`,
    `% comment \\cite{${key}}`, `\\verb|\\cite{${key}}|`,
    `https://example.org/doc,(${key})`, `https://example.org/doc);(${key})`,
    `https://example.org/doc;id=${key}`, `https://example.org/doc，${key}`,
    ...['（', '）', '、', '【', '】', '`', "'", '|', '**', '*', '$', '!', '~~', '~'].map(mark => `https://example.org/doc${mark}${key}`),
    `https://example.com/paper~see-${key}`,
    `https://example.com/p\\$${key}`,
    `https://example.com/p\\%${key}`,
    `https://example.com/p\\_${key}`,
    `https://example.org/~${key}`,
    `https://example.org/paper/~see-${key}`,
    `10.1000/paper/~see-${key}`,
    `https://example.org/doc__${key}__`,
    `https://example.org/doc.see-${key}`,
    `https://example.org/doc:see-${key}`,
    `https://example.org/doc&${key}`,
    '_pa-0123456789ab',
    'pa-0123456789ab_v2',
    '__pa-0123456789ab__',
    `See fact_${key} for details.`,
    ...['https://example.org/page', '10.1000/paper'].flatMap(link => [...',)];.:'].map(mark => link + mark + key))]) {
    await write('main.tex', privateText);
    await assert.rejects(dispatch('referee'), { code: 'PAPER_FILE_FORBIDDEN' });
  }
  expectedMain = `${main}\nSee https://example.org/item.1234567890123456/${key}, https://example.org/~alice/${key}, and 10.1000/paper:1234567890123456/${key}.`;
  await write('main.tex', expectedMain);
  assert.equal((await dispatch('referee')).ok, true);
  expectedMain = main;
  await write('main.tex', main);
  await assert.rejects(h.paper_dispatch({ role: 'referee', task: `Check \\cite{${key}}.` }, editor), { code: 'PAPER_FILE_FORBIDDEN' });
  await store.writeJson(paperId, 'versions/v1/reviews/referee-round-1.json', {
    role: 'paper-referee', round: 1, runId: 'r1', verdict: 'major-revision', summary: 'Need proof check.',
    issues: [{
      id: 'REF-1', severity: 'must-fix', category: 'clarity',
      location: { file: 'versions/v1/manuscript/main.tex', quote: `See \\cite[vol. 3]{${key}}.` },
      problem: 'Clarify citation.', suggestion: 'Expand sentence.',
    }, {
      id: `REF-${source}`, severity: 'minor', category: 'clarity',
      location: { file: 'versions/v1/manuscript/main.tex', quote: 'Minor wording.' },
      problem: 'Minor note.', suggestion: 'Optional.',
    }],
    resolutions: [],
  });
  await store.writeJson(paperId, 'versions/v1/reviews/snapshot-referee-round-1.json', {
    runId: 'r1', files: { 'main.tex': main, 'refs.bib': bib },
  });
  await assert.rejects(
    h.paper_dispatch({ role: 'referee', round: 2, task: 'Recheck revision.', authorResponse: 'Updated bibliography.' }, editor),
    { code: 'PAPER_FILE_FORBIDDEN' },
  );
  await store.writeJson(paperId, 'versions/v1/reviews/referee-round-1.json', {
    role: 'paper-referee', round: 1, runId: 'r1', verdict: 'major-revision', summary: 'Need proof check.',
    issues: [{
      id: 'REF-1', severity: 'must-fix', category: 'clarity',
      location: { file: 'versions/v1/manuscript/main.tex', quote: `See \\cite[vol. 3]{${key}}.` },
      problem: 'Clarify citation.', suggestion: 'Expand sentence.',
    }],
    resolutions: [],
  });
  await store.writeJson(paperId, 'versions/v1/reviews/snapshot-referee-round-1.json', {
    runId: 'r1', files: null,
  });
  const r2NullFiles = await h.paper_dispatch({ role: 'referee', round: 2, task: 'Recheck with corrupt snapshot.', authorResponse: 'Updated bibliography.' }, editor);
  assert.equal(r2NullFiles.ok, true, r2NullFiles.error);
  await store.writeJson(paperId, 'versions/v1/reviews/snapshot-referee-round-1.json', {
    runId: 'r1', files: { 'main.tex': main, 'refs.bib': bib },
  });
  expectedBib = `@article{${key}, title={Revised}, doi={10.1000/${key}}, url={https://example.org/p/${key}}}`;
  await write('refs.bib', expectedBib);
  const r2 = await h.paper_dispatch({ role: 'referee', round: 2, task: 'Recheck revision.', authorResponse: 'Updated bibliography.' }, editor);
  assert.equal(r2.ok, true, r2.error);
  await assert.rejects(h.paper_dispatch({ role: 'referee', round: 2, task: 'Recheck.', authorResponse: `See \\cite{${key}}` }, editor),
    { code: 'PAPER_FILE_FORBIDDEN' });
  assert.equal(calls, 5);

  // Corrupted READY status with frozen:false on v2 must not be reopened by start_polish
  const v1Digest = (await store.computeManuscriptDigest(paperId, 'v1')).digest;
  await store.promoteVersion(paperId, 'v1', { manuscriptDigest: v1Digest });
  const openV2 = await h.paper_dispatch({ action: 'start_polish', theme: 'prose', instructions: 'Polish wording.' }, editor);
  assert.equal(openV2.version, 'v2');
  assert.equal(openV2.alreadyOpen, false);
  const v2Status = await store.readVersionStatus(paperId, 'v2');
  await fs.writeFile(
    store.absolutePath(paperId, 'versions/v2/status.json'),
    JSON.stringify({ ...v2Status, status: 'READY', frozen: false }, null, 2) + '\n',
  );
  const openV3 = await h.paper_dispatch({ action: 'start_polish', theme: 'prose', instructions: 'Fresh revision.' }, editor);
  assert.equal(openV3.version, 'v3');
  assert.equal(openV3.alreadyOpen, false);
});
