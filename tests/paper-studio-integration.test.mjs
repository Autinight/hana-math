import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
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

test('createPaperEditorSession creates home/public session and falls back cleanly from Hana 1.6.40+ task to 1.6.31 wait_for_tasks', async () => {
  const attempts = [];
  const sdk = {
    sessions: {
      create: async input => {
        assert.equal(input.namespace, 'home');
        assert.equal(input.visibility, 'public');
        return { sessionId: 'ed-1', sessionPath: '/home/ed-1.jsonl' };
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
  assert.ok(attempts[1].includes('wait_for_tasks'));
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
            await h.paper_file({ action: 'write', path: 'versions/v1/manuscript/main.tex', content: '\\documentclass{amsart}\n\\input{macros}\n\\begin{document}\n\\input{sections/01-intro}\n\\input{sections/02-main}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n' }, ctx);
            await h.paper_file({ action: 'write', path: 'versions/v1/manuscript/sections/01-intro.tex', content: 'Intro citing \\cite{FS2016}.\n' }, ctx);
            await h.paper_file({ action: 'write', path: 'versions/v1/manuscript/refs.bib', content: '@article{FS2016, title={Sharp bounds}, author={Fraser, A.}, year={2016}}\n' }, ctx);
          } else if (input.prompt.includes('Draft Main')) {
            await h.paper_file({ action: 'write', path: 'versions/v1/manuscript/sections/02-main.tex', content: 'Theorem: X holds (hypothesis omitted).\n' }, ctx);
          } else if (input.prompt.includes('Fix AUD-1')) {
            await h.paper_file({ action: 'patch', path: 'versions/v1/manuscript/sections/02-main.tex', oldText: '(hypothesis omitted)', newText: 'under smoothness hypothesis' }, ctx);
            await h.paper_compile({}, ctx);
          } else if (input.prompt.includes('Polish refactor')) {
            await h.paper_file({ action: 'patch', path: 'versions/v2/manuscript/sections/01-intro.tex', oldText: 'Intro citing', newText: 'Clear roadmap and intro citing' }, ctx);
            await h.paper_compile({}, ctx);
          }
        } else if (input.role === 'paper-citation') {
          await h.paper_ledger_update({ round: 1, entries: [{ key: 'FS2016', status: 'verified', title: 'Sharp bounds', year: '2016', arxiv: '1209.3789' }] }, ctx);
        } else if (input.role === 'paper-auditor') {
          if (input.prompt.includes('Review Round: 1') && input.prompt.includes('pipeline: draft')) {
            await h.paper_review_submit({
              round: 1,
              verdict: 'major-revision',
              summary: 'Missing smoothness hypothesis in Sec 2.',
              issues: [{
                id: 'AUD-1',
                severity: 'must-fix',
                category: 'hypothesis-mismatch',
                location: { file: 'manuscript/sections/02-main.tex', startLine: 1, endLine: 1, quote: 'hypothesis omitted', factIds: [`project-geo:${hexId(2)}`] },
                problem: 'Smoothness hypothesis missing.',
                suggestion: 'Restore smoothness hypothesis.',
              }],
            }, ctx);
          } else if (input.prompt.includes('Review Round: 2')) {
            // Verify Round 2 cold-start contract injected open issues, Author Response, AND unified diff!
            assert.match(input.prompt, /AUD-1/);
            assert.match(input.prompt, /Restored smoothness hypothesis in Section 2/);
            assert.match(input.prompt, /\-Theorem: X holds \(hypothesis omitted\)\./);
            assert.match(input.prompt, /\+Theorem: X holds under smoothness hypothesis\./);
            await h.paper_review_submit({
              round: 2,
              verdict: 'accept',
              summary: 'Hypothesis restored.',
              issues: [],
              resolutions: [{ issueId: 'AUD-1', status: 'resolved', note: 'Verified in diff.' }],
            }, ctx);
          } else {
            // Polish pipeline lightweight headline fidelity check
            assert.match(input.prompt, /Lightweight Fidelity Scope/);
            await h.paper_review_submit({ round: 1, verdict: 'accept', summary: 'Headline theorem faithful.', issues: [] }, ctx);
          }
        } else if (input.role === 'paper-referee') {
          // Strict blind isolation: zero source tools, no NARRATIVE/OUTLINE in prompt
          assert.ok(!input.toolNames.includes('paper_source_graph'));
          assert.ok(!input.toolNames.includes('paper_source_memory'));
          assert.doesNotMatch(input.prompt, /NARRATIVE\.md/);
          await h.paper_review_submit({ round: 1, verdict: 'accept', summary: 'Self-contained and rigorous.', issues: [] }, ctx);
        } else if (input.role === 'paper-reader') {
          assert.ok(!input.toolNames.includes('paper_review_submit'));
          await h.paper_file({
            action: 'write',
            path: 'versions/v2/reviews/diagnosis-v1.json',
            content: JSON.stringify({ version: 'v1', mode: 'initial-diagnosis', frictionPoints: ['Intro needs roadmap'] }),
          }, ctx);
        }
        return { state: 'completed', finalText: `${input.role} done` };
      })();
      return { done, stop: async () => {} };
    },
    dispose: async () => {},
  };

  paperService = createPaperService(sdk, {
    sessions: mockSessions,
    texCompiler: makeMockCompiler(dataDir),
    readCore: async (_pid, op, args) => {
      if (op === 'fact_get') return facts[args.fact_id];
      if (op === 'subproject_provenance') return { parentProjectId: null, seedFactIds: [], imports: [] };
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
      sources: [{ projectId: 'project-geo', label: 'Geo Study' }],
    }, { sessionPath: '/creator.jsonl' });
    assert.equal(created.paperId, 'paper-geo-1');
    assert.equal(created.closureSize, 2);
    assert.equal(created.currentVersion, null);
    assert.equal(editorMessages.length, 1); // autoDraft kickoff sent

    const editorCtx = { sessionPath: created.editorSession.sessionPath };
    const h = paperService.toolHandlers;

    // Parallel multi-section writer dispatch
    const writeBatch = await h.paper_dispatch({
      role: 'writer',
      task: 'batch',
      parallelGroup: 'v1-sections',
      items: [
        { role: 'writer', section: '01-intro', task: 'Draft Intro' },
        { role: 'writer', section: '02-main', task: 'Draft Main' },
      ],
    }, editorCtx);
    assert.equal(writeBatch.ok, true);
    assert.equal(writeBatch.results.length, 2);

    const compiledV1 = await h.paper_compile({}, editorCtx);
    assert.equal(compiledV1.ok, true);

    // Parallel Auditor + Citation Round 1
    const qc1 = await h.paper_dispatch({
      role: 'auditor',
      task: 'batch',
      items: [
        { role: 'auditor', task: 'Audit V1 Round 1', round: 1 },
        { role: 'citation', task: 'Verify citations', round: 1 },
      ],
    }, editorCtx);
    assert.equal(qc1.ok, true);
    assert.equal(qc1.results[0].reviewSummary.openMustFixCount, 1);

    // Fix AUD-1 & Auditor Round 2 (with Author Response + unified diff)
    await h.paper_dispatch({ role: 'writer', section: '02-main', task: 'Fix AUD-1' }, editorCtx);
    const aud2 = await h.paper_dispatch({
      role: 'auditor',
      round: 2,
      task: 'Re-audit Round 2',
      authorResponse: 'Restored smoothness hypothesis in Section 2.',
    }, editorCtx);
    assert.equal(aud2.reviewSummary.openMustFixCount, 0);

    // Blind Referee Round 1
    const ref1 = await h.paper_dispatch({ role: 'referee', round: 1, task: 'Blind referee V1' }, editorCtx);
    assert.equal(ref1.reviewSummary.openMustFixCount, 0);

    // Deliver V1 -> stamps READY, freezes v1, advances currentVersion = v1, stages 3 attachments
    const deliveredV1 = await h.paper_deliver({}, editorCtx);
    assert.equal(deliveredV1.ready, true);
    assert.equal(deliveredV1.stamp, 'READY');
    assert.equal(deliveredV1.currentVersion, 'v1');
    assert.equal(deliveredV1.artifacts.includesBbl, true);
    assert.equal(deliveredV1.artifacts.staged.length, 3);

    // Frozen v1 refuses further writer dispatch
    await assert.rejects(
      () => h.paper_dispatch({ role: 'writer', version: 'v1', task: 'tamper' }, editorCtx),
      { code: 'PAPER_VERSION_FROZEN' },
    );

    // === PIPELINE B: polish -> v2 DRAFT (v1 stays READY) -> v2 READY ===
    const polished = await paperService.invoke({
      action: 'polish',
      paperId: 'paper-geo-1',
      theme: 'structure',
      instructions: 'Add clear intro roadmap',
    });
    assert.equal(polished.version, 'v2');
    assert.equal(polished.baseVersion, 'v1');
    assert.equal(polished.currentVersion, 'v1');

    // Reader diagnosis + Writer refactor
    await h.paper_dispatch({ role: 'reader', task: 'Cold read v1 for v2 polish' }, editorCtx);
    await h.paper_dispatch({ role: 'writer', task: 'Polish refactor' }, editorCtx);

    // Delivering v2 BEFORE referee/auditor stamps DRAFT-v2 and preserves currentVersion === 'v1'!
    const draftV2 = await h.paper_deliver({ version: 'v2' }, editorCtx);
    assert.equal(draftV2.ready, false);
    assert.equal(draftV2.stamp, 'DRAFT-v2');
    assert.equal(draftV2.currentVersion, 'v1');

    // Gate v2: Blind Referee + Lightweight Auditor
    await h.paper_dispatch({
      role: 'referee',
      task: 'batch',
      items: [
        { role: 'referee', round: 1, task: 'Cold-start blind referee v2' },
        { role: 'auditor', round: 1, task: 'Lightweight headline fidelity v2' },
      ],
    }, editorCtx);

    const readyV2 = await h.paper_deliver({ version: 'v2' }, editorCtx);
    assert.equal(readyV2.ready, true);
    assert.equal(readyV2.stamp, 'READY');
    assert.equal(readyV2.currentVersion, 'v2');

    // Check status & list external actions
    const st = await paperService.invoke({ action: 'status', paperId: 'paper-geo-1' });
    assert.equal(st.currentVersion, 'v2');
    assert.equal(st.versions.length, 2);
    assert.equal(st.versions[0].frozen, true);
    assert.equal(st.versions[1].frozen, true);
  } finally {
    await paperService.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('pivot factIds guard (>=10 closure), review budget cap, and Phase 1 [GAP] circuit breaker + restart recovery', async () => {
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
        if (input.role === 'paper-auditor') {
          const round = input.prompt.includes('Review Round: 2') ? 2 : 1;
          await service.toolHandlers.paper_review_submit({
            round,
            verdict: 'reject',
            summary: 'Confirmed source graph gap.',
            issues: round === 1 ? [{
              id: 'AUD-1',
              severity: 'must-fix',
              category: 'math-gap',
              location: { file: 'manuscript/main.tex', quote: 'step 3', factIds: [`project-big:${hexId(12)}`] },
              problem: 'Unproved transition in source graph.',
              suggestion: 'Return to research project to prove lemma.',
              isSourceGraphGap: true,
            }] : [],
            resolutions: round === 2 ? [{ issueId: 'AUD-1', status: 'still-open', note: 'Still unproved.' }] : [],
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
      if (op === 'subproject_provenance') return { parentProjectId: null, seedFactIds: [], imports: [] };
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

    // 2. Confirmed source [GAP] triggers Phase 1 circuit breaker
    const aud1 = await service.toolHandlers.paper_dispatch({ role: 'auditor', round: 1, task: 'Audit R1' }, editorCtx);
    assert.equal(aud1.circuitBreaker.triggered, true);
    assert.equal(aud1.circuitBreaker.reason, 'CONFIRMED_SOURCE_GRAPH_GAP');

    // 3. Round budget cap: Round 2 allowed, Round 3 blocked with PAPER_REVIEW_BUDGET_EXHAUSTED
    await service.toolHandlers.paper_dispatch({ role: 'auditor', round: 2, task: 'Audit R2' }, editorCtx);
    await assert.rejects(
      () => service.toolHandlers.paper_dispatch({ role: 'auditor', round: 3, task: 'Audit R3' }, editorCtx),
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
