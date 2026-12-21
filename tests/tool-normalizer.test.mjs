import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import { normalizeToolInput, exampleForTool } from '../packages/hana-math/tool-normalizer.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';

const FID = '0123456789abcdef';
const PRED = 'fedcba9876543210';

test('tool-normalizer maps snake_case <-> camelCase aliases across research and paper tools', () => {
  const cases = [
    // Facts and graph navigation
    ['fact_get', { factId: FID }, { fact_id: FID }],
    ['fact_get', { id: FID }, { fact_id: FID }],
    ['fact_revoke', { factId: FID, reason: 'bad' }, { fact_id: FID, reason: 'bad' }],
    ['search_arxiv_theorems', { query: 'Q', numResults: '15' }, { query: 'Q', num_results: 15 }],
    ['search_arxiv_theorems', { query: 'riemann', numResults: '500' }, { query: 'riemann', num_results: 100 }],
    ['fact_graph_map', { includeSolvedSubgoals: true }, { include_solved_subgoals: true }],
    ['graph_neighbors', { subgoal_id: 'sg-01', depth: '2', includeFolded: true }, { anchorId: 'sg-01', depth: 2, include_folded: true }],
    ['graph_neighbors', { anchor_id: 'sg-1', includeFolded: true, includeVerified: false, depth: '2' },
      { anchorId: 'sg-1', include_folded: true, include_verified: false, depth: 2 }],

    // Memory, assignments and project controls
    ['gm_recent', { subgoalId: 'sg-02', beforeId: FID, includeVerified: true, limit: 200 },
      { subgoal: 'sg-02', before_id: FID, include_verified: true, limit: 50 }],
    ['gm_recent', { beforeId: FID, includeVerified: true, includeFolded: false, limit: '999' },
      { before_id: FID, include_verified: true, include_folded: false, limit: 50 }],
    ['gm_search', { query: 'Q', limit: '8', includeFolded: false }, { query: 'Q', limit_per_kind: 8, include_folded: false }],
    ['gm_search', { query: 'x', limitPerKind: '999', includeVerified: true, includeFolded: true },
      { query: 'x', limit_per_kind: 128, include_verified: true, include_folded: true }],
    ['gm_get', { entry_id: FID }, { id: FID }],
    ['gm_get', { entryId: FID }, { id: FID }],
    ['math_subgoal_read', { action: 'get', subgoal_id: 'sg-01', status: null }, { action: 'get', subgoalId: 'sg-01' }],
    ['math_timed_subgoal', { action: 'solve', subgoal_id: 'sg-01', fact_ids: [FID] }, { action: 'solve', subgoalId: 'sg-01', factIds: [FID] }],
    ['math_timed_subgoal', { action: 'create', title: 'T', depends_on_fact_ids: [FID], depends_on_subgoal_ids: ['sg-00'] },
      { action: 'create', title: 'T', dependsOnFactIds: [FID], dependsOnSubgoalIds: ['sg-00'] }],
    ['math_timed_subgoal', { action: 'create', title: 'T', description: 'D', depends_on_fact_ids: FID, depends_on_subgoal_ids: 'sg-01' },
      { action: 'create', title: 'T', description: 'D', dependsOnFactIds: [FID], dependsOnSubgoalIds: ['sg-01'] }],
    ['math_project', { action: 'recheck', project_id: 'project-1', researcher: 'Iris', run_id: 'run-1' },
      { action: 'recheck', projectId: 'project-1', researcher: 'Iris', runId: 'run-1' }],
    ['math_project', { action: 'result', project_id: 'project-1', fact_id: FID, limit: '32' },
      { action: 'result', projectId: 'project-1', factId: FID, limit: 32 }],
    ['math_goal', { action: 'resume', project_id: 'project-1', max_automatic_continues: '3' },
      { action: 'resume', projectId: 'project-1', maxAutomaticContinues: 3 }],
    ['math_reference_read', { action: 'fact_get', project_id: 'project-ref', fact_id: FID },
      { action: 'fact_get', projectId: 'project-ref', factId: FID }],
    ['math_reference_read', { action: 'gm_search', query: 'q', limit_per_kind: '100', include_verified: true },
      { action: 'gm_search', query: 'q', limitPerKind: 25, includeVerified: true }],
    ['math_timed_memory', { action: 'read', limit: '500', offset: '0' }, { action: 'read', limit: 500, offset: 0 }],

    // Submission, independent review and paper tools
    ['fact_submit', { statement: 'S', proof: 'P', sourceId: FID, externalRefs: [{ key: 'K1' }], glossaryIntroduces: { X: 'set' } },
      { statement: 'S', proof: 'P', source_id: FID, external_refs: [{ key: 'K1' }], glossary_introduces: { X: 'set' } }],
    ['fact_submit', { statement: 'S', proof: 'P', predecessors: FID, intuition: null, sourceId: FID, externalRefs: [], glossaryIntroduces: { X: 'def' } },
      { statement: 'S', proof: 'P', predecessors: [FID], source_id: FID, external_refs: [], glossary_introduces: { X: 'def' } }],
    ['math_verification_report', { reportPath: '/tmp/v.json', filePath: '/tmp/v.json', verdict: 'correct', verification_report: { summary: 'ok', critical_errors: [], gaps: [] } },
      { verdict: 'correct', verification_report: { summary: 'ok', critical_errors: [], gaps: [] }, repair_hints: '' }],
    ['paper_file', { action: 'read', path: 'OUTLINE.md', start_line: '1', end_line: '20', line_numbers: true },
      { action: 'read', path: 'OUTLINE.md', startLine: 1, endLine: 20, lineNumbers: true }],
    ['paper_source_graph', { action: 'get', project_id: 'project-1', fact_id: FID },
      { action: 'get', projectId: 'project-1', factId: FID }],
    ['paper_dispatch', { action: 'dispatch', paper_id: 'paper-1', fact_ids: [FID, FID] },
      { action: 'dispatch', paper_id: 'paper-1', factIds: [FID] }],
    ['paper_source_graph', { paper_id: 'paper-1' }, { paper_id: 'paper-1' }],
    ['paper_source_memory', { paper_id: 'paper-1' }, { paper_id: 'paper-1' }],
    ['math_paper', { fact_ids: [FID] }, { fact_ids: [FID] }],
    ['paper_dispatch', { action: 'status', run_id: 'run-1', revision_scope: 'math' },
      { action: 'status', runId: 'run-1', revisionScope: 'math' }],
    ['math_paper', { action: 'status', paper_id: 'paper-1', include_archived: true },
      { action: 'status', paperId: 'paper-1', includeArchived: true }],
  ];
  for (const [tool, input, expected] of cases) {
    assert.deepEqual(normalizeToolInput(tool, input), expected, `normalizer mismatch for ${tool} ${JSON.stringify(input)}`);
  }
  for (const tool of new Set(cases.map(([name]) => name))) {
    if (!tool.startsWith('paper_') && tool !== 'math_paper') assert.ok(exampleForTool(tool), `missing example for ${tool}`);
  }
});

test('tool-normalizer fixes harmless LLM quirks without weakening security/bounds checks', () => {
  // Never translate a researcher's name into a numbered slot.
  const stop = { action: 'stop_worker', researcher: 'Iris' };
  assert.deepEqual(normalizeToolInput('math_proof_refinement', stop), stop);

  // Null intuition is omitted, an empty string survives, and predecessors are deduplicated.
  assert.deepEqual(normalizeToolInput('fact_submit', {
    statement: 'S', proof: 'P', intuition: null, predecessors: PRED,
  }), { statement: 'S', proof: 'P', predecessors: [PRED] });
  assert.deepEqual(normalizeToolInput('fact_submit', {
    statement: 'S', proof: 'P', intuition: '', predecessors: [PRED, PRED],
  }), { statement: 'S', proof: 'P', intuition: '', predecessors: [PRED] });

  // math_verification_report strips accidental filePath/reportPath and fills empty repair_hints on correct
  assert.deepEqual(normalizeToolInput('math_verification_report', {
    verificationReport: { summary: 'Ok', critical_errors: [], gaps: [] },
    verdict: 'correct',
    reportPath: '/tmp/verification.json',
    filePath: '/tmp/verification.json',
  }), {
    verification_report: { summary: 'Ok', critical_errors: [], gaps: [] },
    verdict: 'correct',
    repair_hints: '',
  });

  // Read-only limits clamp gracefully instead of failing
  assert.equal(normalizeToolInput('fact_search', { query: 'Q', limit: 999 }).limit, 128);
  assert.equal(normalizeToolInput('search_arxiv_theorems', { query: 'Q', num_results: 500 }).num_results, 100);
  assert.equal(normalizeToolInput('graph_neighbors', { anchorId: 'sg-01', depth: 5 }).depth, 5);
  assert.equal(normalizeToolInput('math_reference_read', { action: 'fact_search', query: 'Q', limit: 200 }).limit, 50);

  // Security spoof keys are NEVER silently stripped
  for (const key of ['sessionId', 'sessionPath', 'agentId', 'callToken', 'ownerPluginId', 'scope', 'role', 'cwd', 'readOnly', 'budget']) {
    assert.equal(normalizeToolInput('fact_get', { factId: FID, [key]: 'forged' })[key], 'forged', key);
  }
  const spoofed = normalizeToolInput('fact_get', { fact_id: FID, sessionPath: '/evil', callToken: 'tok', author: 'spoof' });
  assert.equal(spoofed.sessionPath, '/evil');
  assert.equal(spoofed.callToken, 'tok');
  assert.equal(spoofed.author, 'spoof');

  const assignment = { task: 'T', worker_id: 'W1', thinking_level: 'auto' };
  assert.deepEqual(normalizeToolInput('math_timed_assign', assignment), assignment);

  // Self-healing example helper returns clean per-action and fallback examples
  assert.deepEqual(exampleForTool('fact_get'), { fact_id: FID });
  assert.ok(exampleForTool('math_verification_report')?.verdict === 'correct');
  assert.equal(exampleForTool('math_project', 'create')?.action, 'create');
  assert.ok(typeof exampleForTool('math_project', 'create')?.operatorProfile === 'string');
  assert.equal(exampleForTool('math_project', 'unknown_action')?.action, 'status');
  assert.equal(exampleForTool('math_timed_subgoal', 'solve')?.action, 'solve');
});

test('paper readers reject patch aliases under the original field name while writers can patch', async () => {
  const defs = buildPaperToolDefinitions({ handlers: { paper_writer_file: async input => input } });
  const file = name => defs.find(d => d.name === name);
  for (const name of ['paper_review_file', 'paper_reader_file', 'paper_citation_file']) {
    const result = await file(name).execute({ action: 'read', path: 'x', old_text: 'old' });
    assert.equal(result.details.error.code, 'PAPER_INVALID_INPUT');
    assert.match(result.details.error.message, /old_text/);
  }
  const patched = await file('paper_writer_file').execute({ action: 'patch', path: 'x', old_text: 'old', new_text: 'new' });
  assert.deepEqual(patched.details, { action: 'patch', path: 'x', oldText: 'old', newText: 'new' });
});

test('pinpoint actionFields errors include exact offending/missing fields and action-specific examples', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-norm-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const registered = new Map();
  const calls = [];
  const noop = async () => ({});
  const sdk = {
    dataDir,
    tools: {
      register: async (spec) => {
        registered.set(spec.name, spec);
        return () => {};
      },
    },
  };
  const researchService = {
    run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop,
    recordSubmissionInputRejection: async () => false,
  };
  const projects = {
    create: noop, list: noop, status: noop, stop: noop, result: noop, invoke: noop,
    handles: async () => false,
    goal: noop,
    verificationReads: async (input, ctx) => { calls.push({ fn: 'verificationReads', input, ctx }); return { coverage: 'unavailable' }; },
    invokeObjective: async (fn, input, ctx) => { calls.push({ fn, input, ctx }); return { state: 'running' }; },
  };
  const reg = await registerMathResearch(sdk, researchService, projects);
  t.after(() => reg.dispose());
  const mathProject = registered.get('math_project');
  const goal = registered.get('goal');
  const mathSubgoal = registered.get('math_timed_subgoal');
  const parseErr = (res) => JSON.parse(res.content[0].text).error;
  const creatorCtx = { sessionPath: '/creator.jsonl', callToken: 'tok-creator' };
  const boundMainCtx = { sessionPath: '/bound-main.jsonl', callToken: 'tok-main' };

  for (const [name, key] of [['math_team_refinement', 'plan_id'], ['math_team_refinement', 'worker_id'], ['math_proof_refinement', 'candidate_root_fact_ids']]) {
    const result = await registered.get(name).execute({ action: 'branch_list', project_id: 'project-1', [key]: 'x', context: creatorCtx });
    assert.equal(result.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.match(result.details.error.message, new RegExp(`\\[${key}\\]`));
  }

  // 1. Unknown field on create names exact field + returns create example
  const unknownErr = parseErr(await mathProject.execute({
    action: 'create', problem: 'Prove X', workerRoster: 'worker-1', context: creatorCtx,
  }));
  assert.equal(unknownErr.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.match(unknownErr.message, /unknown field\(s\) \[workerRoster\]/);
  assert.equal(unknownErr.example?.action, 'create');

  // 2. Wrong-action field on create names exact field + returns create example
  const wrongActionErr = parseErr(await mathProject.execute({
    action: 'create', problem: 'Prove X', researcher: 'Iris', context: creatorCtx,
  }));
  assert.equal(wrongActionErr.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.match(wrongActionErr.message, /field\(s\) \[researcher\] are not used by action="create"/);
  assert.equal(wrongActionErr.example?.action, 'create');

  const missingErr = parseErr(await mathProject.execute({ action: 'status', context: creatorCtx }));
  assert.equal(missingErr.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.match(missingErr.message, /missing required field\(s\) \[projectId\]/);
  assert.equal(missingErr.example?.action, 'status');

  const goalRes = await goal.execute({ action: 'status', context: boundMainCtx });
  assert.equal(goalRes.isError, false);
  assert.deepEqual(calls, [{ fn: 'goal', input: { action: 'status' }, ctx: boundMainCtx }]);

  const vrBoundRes = await mathProject.execute({
    action: 'verification_reads', projectId: 'project-bound1', runId: 'run-1', submissionId: 'sub-1', context: creatorCtx,
  });
  assert.equal(vrBoundRes.isError, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].fn, 'verificationReads');
  assert.equal(calls[1].input.projectId, 'project-bound1');

  const vrMissingErr = parseErr(await mathProject.execute({
    action: 'verification_reads', context: creatorCtx,
  }));
  assert.match(vrMissingErr.message, /missing required field\(s\) \[projectId, runId, submissionId\]/);
  assert.equal(vrMissingErr.example?.action, 'verification_reads');

  const sgErr = parseErr(await mathSubgoal.execute({
    action: 'solve', subgoalId: 'sg-01', context: boundMainCtx,
  }));
  assert.match(sgErr.message, /missing required field\(s\) \[factIds\]/);
  assert.equal(sgErr.example?.action, 'solve');

  const startErr = parseErr(await registered.get('math_goal').execute({ action: 'start', projectId: 'project-1', context: creatorCtx }));
  assert.ok(startErr.message.includes('missing required field(s) [authorized]'));
  assert.equal(startErr.example?.action, 'start');
});
