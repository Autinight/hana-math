import { exampleForTool } from '../packages/hana-math/research/tool-declarations.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import { normalizeToolInput } from '../packages/hana-math/tool-normalizer.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';

const FID = '0123456789abcdef';

test('tool-normalizer maps snake_case <-> camelCase aliases across research and paper tools', () => {
  const cases = [
    ['search_arxiv_theorems', { query: 'Q', numResults: '15' }, { query: 'Q', num_results: 15 }],
    ['search_arxiv_theorems', { query: 'riemann', numResults: '500' }, { query: 'riemann', num_results: 100 }],
    ['math_project', { action: 'recheck', project_id: 'project-1', researcher: 'Iris', run_id: 'run-1' },
      { action: 'recheck', projectId: 'project-1', researcher: 'Iris', runId: 'run-1' }],
    ['math_project', { action: 'result', project_id: 'project-1', fact_id: FID, limit: '32' },
      { action: 'result', projectId: 'project-1', factId: FID, limit: 32 }],
    ['math_goal', { action: 'resume', project_id: 'project-1', new_main: true },
      { action: 'resume', projectId: 'project-1', newMain: true }],
    ['math_proof_refinement', { action: 'task_list', project_id: 'project-1', branch_id: 'rb-1' },
      { action: 'task_list', projectId: 'project-1', branchId: 'rb-1' }],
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
});

test('tool-normalizer fixes harmless LLM quirks without weakening security/bounds checks', () => {
  // Never translate a researcher's name into a numbered slot.
  const stop = { action: 'stop_worker', researcher: 'Iris' };
  assert.deepEqual(normalizeToolInput('math_proof_refinement', stop), stop);

  // Coercion applies to declared project selectors. Conflicting spellings
  // stay visible so the action validator can reject the whole request.
  assert.deepEqual(normalizeToolInput('math_project', { run_ids: 'run-1' }), { runIds: ['run-1'] });
  assert.deepEqual(normalizeToolInput('math_project', { fact_ids: [FID, FID] }), { factIds: [FID] });
  const conflict = { project_id: 'project-a', projectId: 'project-b' };
  assert.deepEqual(normalizeToolInput('math_project', conflict), conflict);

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

  assert.equal(normalizeToolInput('search_arxiv_theorems', { query: 'Q', num_results: 500 }).num_results, 100);
  assert.equal(normalizeToolInput('math_project', { action: 'list', limit: 200 }).limit, 200);

  // Security spoof keys are NEVER silently stripped
  for (const key of ['sessionId', 'sessionPath', 'agentId', 'callToken', 'ownerPluginId', 'scope', 'role', 'cwd', 'readOnly', 'budget']) {
    assert.equal(normalizeToolInput('math_project', { factId: FID, [key]: 'forged' })[key], 'forged', key);
  }
  const spoofed = normalizeToolInput('math_project', { fact_id: FID, sessionPath: '/evil', callToken: 'tok', author: 'spoof' });
  assert.equal(spoofed.sessionPath, '/evil');
  assert.equal(spoofed.callToken, 'tok');
  assert.equal(spoofed.author, 'spoof');

  assert.deepEqual(exampleForTool('fact_get'), { factId: FID });
  assert.ok(exampleForTool('math_verification_report')?.verdict === 'correct');
  assert.equal(exampleForTool('math_project', 'create')?.action, 'create');
  assert.deepEqual(exampleForTool('math_project', 'attach_reference').referenceProjects, [{ projectId: 'project-ref' }]);
  assert.equal(exampleForTool('math_project', 'unknown_action')?.action, 'status');
  assert.equal(exampleForTool('math_team_refinement', 'unknown')?.action, 'branch_list');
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
  assert.equal(registered.has('math_timed_subgoal'), false);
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

  const graphErr = parseErr(await registered.get('worker_fact_graph').execute({ action: 'closure', context: boundMainCtx }));
  assert.equal(graphErr.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.match(graphErr.message, /factIds/);
  assert.equal(graphErr.example?.action, 'map');
  assert.equal(calls.length, 2);

  const startErr = parseErr(await registered.get('math_goal').execute({ action: 'start', projectId: 'project-1', context: creatorCtx }));
  assert.ok(startErr.message.includes('missing required field(s) [authorized]'));
  assert.equal(startErr.example?.action, 'start');
});
