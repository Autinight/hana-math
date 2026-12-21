// Offline contract check. No installed App, session, project, model or network is used.
// node scripts/check-model-tool-arguments.mjs <hana-server-dir> <app-dir>
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [server, app, extra] = process.argv.slice(2);
assert(server && app && !extra, 'Pass the matching Hana Server and App directories');
const { validateToolArguments } = await import(pathToFileURL(resolve(server, 'node_modules/@earendil-works/pi-ai/dist/utils/validation.js')));
const { registerMathResearch } = await import(pathToFileURL(resolve(app, 'research-tools.mjs')));
const projectId = 'project-fixture';
const dataDir = await mkdtemp(join(tmpdir(), 'hana-schema-replay-'));
const context = { sessionPath: '/fixture/session', callToken: 'synthetic-fixture-only' };
const tools = new Map(), calls = [];
const record = (tool, action, args, ctx) => { assert.strictEqual(ctx, context); calls.push({ tool, action, args }); return { ok: true }; };
const unused = () => { throw Error('Unexpected service call'); };
const research = Object.fromEntries(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'recordSubmissionInputRejection'].map(k => [k, unused]));
research.invoke = (name, input, ctx) => record(name, input.section ?? input.action, input, ctx);
const projects = Object.fromEntries(['create', 'list', 'status', 'stop', 'result', 'invoke', 'handles', 'goal'].map(k => [k, unused]));
projects.invokeObjective = (name, args, ctx) => record(name, args.action, args, ctx);
projects.goal = (action, args, ctx) => record('math_goal', action, args, ctx);
projects.status = (projectId, ctx) => record('math_project', 'status', { projectId }, ctx);
projects.stop = (args, ctx) => record('math_project', 'stop', args, ctx);
projects.recheck = (args, ctx) => record('math_project', 'recheck', args, ctx);
projects.refinement = (args, ctx, name) => record(name, args.action, args, ctx);
research.status = (runId, ctx) => record('math_research', 'status', { runId }, ctx);
const sdk = { dataDir, tools: { register(tool) { tools.set(tool.name, tool); return () => {}; } } };
const cases = [
  ['goal', { action: 'status', force: false, factIds: [], narrative: '' }, { action: 'status' }],
  ['goal', { action: 'stop', force: true, factIds: null, narrative: null }, { action: 'stop', force: true }],
  ...[['assignment', 'R'], ['assignment', ' '], ['assignment', '/'], ['guidance', 'R']]
    .map(([section, symbol]) => ['math_worker_context', { section, symbol }, { section }, 'App']),
  ['math_timed_memory', { action: 'read', limit: 15, offset: 0, query: 'progress', text: 'progress' }, { action: 'read', limit: 15, offset: 0 }, 'App'],
  ['math_timed_memory', { action: 'read', query: '', text: '' }, { action: 'read' }, 'App'],
  ['math_timed_memory', { action: 'append', text: 'note', query: '', limit: 0, offset: 0 }, { action: 'append', text: 'note' }, 'Host'],
  ['math_research', { action: 'status', runId: 'run-fixture', factId: '', problem: 'fixture' }, { runId: 'run-fixture' }],
  ['math_project', { action: 'status', projectId, runIds: [], problem: 'fixture' }, { projectId }],
  ['math_timed_subgoal', { action: 'list', status: 'active', title: 'fixture' }, { action: 'list', status: 'active' }],
  ['math_goal', { action: 'resume', projectId, authorized: false, force: false }, { projectId }],
];
let registration;
try {
  registration = await registerMathResearch(sdk, research, projects);
  const id = 'a'.repeat(16);
  // Cover every research-tool definition, including tools that did not fail on site.
  // This sweep checks Host schemas only and never initiates a write or a model call.
  const samples = {
    math_goal: { action: 'status', projectId }, math_project: { action: 'status', projectId },
    math_research: { action: 'status', runId: 'run-fixture' }, math_worker_context: { section: 'assignment' },
    math_reference_read: { action: 'list' },
    gm_add: { kind: 'direction', claim: 'fixture' }, gm_get: { id }, gm_recent: {}, gm_search: { query: 'fixture' },
    fact_get: { fact_id: id }, fact_graph_map: {}, fact_revoke: { fact_id: id, reason: 'fixture' }, fact_search: { query: 'fixture' },
    fact_submit: { statement: 'fixture', proof: 'fixture' }, graph_neighbors: { anchorId: id }, search_arxiv_theorems: { query: 'fixture' },
    math_verification_report: { verification_report: { summary: 'fixture', critical_errors: [], gaps: [] }, verdict: 'correct', repair_hints: '' },
  };
  // Use the reviewed Objective examples rather than keeping a second set here.
  const examples = await readFile(new URL('../docs/prompts/calls.md', import.meta.url), 'utf8');
  for (const [, name, source] of examples.matchAll(/^## T60 (\w+)\n.*?^```json\n(.*?)^```$/gms)) {
    samples[name] = JSON.parse(source)[0];
  }
  const blanks = name => Object.fromEntries(tools.get(name).parameters.required.map(key => [key, null]));
  const empty = blanks('math_proof_refinement');
  Object.assign(samples, {
    math_coverage_report: samples.math_verification_report,
    math_timed_assign: { task: 'Test the endpoints.' }, math_timed_subgoal: { action: 'list' },
    math_timed_memory: { action: 'read' }, math_branch_memory: { action: 'read' },
    math_branch_context: { section: 'assignment' }, branch_fact_submit: { statement: 'Claim', proof: 'Proof.' },
    branch_fact_graph_map: {}, branch_graph_neighbors: { anchorId: id },
    math_material_read: { path: 'PROBLEM.md' },
    math_staffing: { action: 'authorize', projectId, researchers: [], expectedRevision: 0, capacity: 1 },
    math_researcher: { action: 'create', romanName: 'Iris', avatarFileId: 'fixture-avatar', model: { provider: 'fixture', id: 'fixture-model' } },
    math_proof_refinement: { ...empty, action: 'branch_list', projectId },
    math_subgoal_read: { action: 'list' }, math_worker_handoff: { status: 'blocked', summary: 'fixture' },
  });
  const planId = `rp-${'a'.repeat(64)}`;
  const save = { action: 'plan_save', projectId, baseArtifactId: 'pa-0123456789ab', name: 'Direct proof', objective: 'Replace a lemma', type: 'bypass' };
  const taskId = 'rt-0123456789ab';
  for (const args of [
    save, { action: 'plan_get', projectId, planId }, { action: 'plan_start', projectId, planId },
    { action: 'stop_worker', projectId, taskId, runId: 'run-fixture' },
  ]) cases.push(['math_proof_refinement', { ...empty, ...args }, args]);
  const run = { action: 'run_worker', projectId, branchId: 'rb-0123456789ab', taskId, researcher: 'Iris', workerTask: 'Replace a lemma' };
  samples.math_team_refinement = { ...blanks('math_team_refinement'), ...run };
  cases.push(['math_team_refinement', samples.math_team_refinement, run]);
  cases.push(['math_proof_refinement', { ...empty, ...save, taskBudget: {
    maxWorkers: 1, maxRounds: null, maxFacts: null, timeoutSeconds: null,
  } }, { ...save, taskBudget: { maxWorkers: 1 } }]);
  for (const action of ['stop', 'recheck']) {
    const target = { projectId, researcher: 'Iris', ...(action === 'recheck' && { runId: 'run-1' }) };
    cases.push(['math_project', { action, ...target }, target]);
  }
  const legacyIssue = { location: 'old', issue: 'No classification' };
  const classified = { verdict: 'wrong', repair_hints: 'Review the source.', verification_report: {
    summary: 'Fixture', critical_errors: [{ location: 'A', issue: 'Sign', reason: 'incorrect' }],
    gaps: [{ location: 'B', issue: 'Missing step', reason: 'incomplete' },
      { location: 'C', issue: 'Source unavailable', reason: 'unresolved' }, legacyIssue],
  } };
  const strict = structuredClone(classified);
  strict.verification_report.gaps.at(-1).reason = null;
  const name = 'math_verification_report';
  for (const reason of ['timeout', 'wrong', '', 0, false]) {
    const invalid = structuredClone(strict);
    invalid.verification_report.gaps[0].reason = reason;
    assert.throws(() => validateToolArguments(tools.get(name), { name, arguments: invalid }));
  }
  cases.push([name, strict, classified], [name, classified, classified]);
  cases.push(['fact_get', { fact_id: id, cursor: null }, { fact_id: id }],
    ['fact_get', { fact_id: id, cursor: 'start' }, { fact_id: id, cursor: 'start' }]);
  assert.deepEqual([...tools.keys()].sort(), Object.keys(samples).sort());
  for (const [name, args] of Object.entries(samples)) assert.deepEqual(validateToolArguments(tools.get(name), { name, arguments: args }), args, name);
  console.log(`${tools.size} research tool registrations passed the Host canonical-argument check`);
  cases.push(
    ['math_worker_context', { section: 'assignment', symbol: null }, { section: 'assignment' }],
    ['math_timed_memory', { action: 'read', limit: 100, query: null }, { action: 'read', limit: 100 }],
    ['math_branch_memory', { action: 'append', text: 'note', offset: null }, { action: 'append', text: 'note' }],
  );
  for (const [name, original, canonical, target = 'pass'] of cases) {
    const tool = tools.get(name); assert(tool);
    const before = calls.length;
    let layer = 'Host', parsed;
    try { parsed = validateToolArguments(tool, { name, arguments: original }); } catch (error) { if (target !== 'Host') throw error; }
    if (parsed) {
      const reply = await tool.execute({ ...parsed, context });
      layer = reply.isError ? 'App' : 'pass';
      if (reply.isError) assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    }
    assert.equal(layer, target, `${name} ${original.section ?? original.action}`);
    assert.equal(calls.length - before, layer === 'pass' ? 1 : 0);
    if (layer === 'pass') assert.deepEqual(calls.at(-1), { tool: name, action: original.section ?? original.action, args: canonical });
    console.log(`${name} ${original.section ?? original.action ?? original.verdict ?? original.cursor ?? 'default'}: ${layer}`);
  }
  assert.throws(() => validateToolArguments(tools.get('math_goal'), { name: 'math_goal',
    arguments: { action: 'wait', projectId } }), /action/);
  assert.throws(() => validateToolArguments(tools.get('math_timed_subgoal'), { name: 'math_timed_subgoal',
    arguments: { action: 'solve', subgoalId: 'sg-fixture', factIds: [] } }), /factIds/);
  const denials = [
    ['goal', { action: 'complete', factIds: [] }],
    ['math_goal', { action: 'start', projectId, authorized: false }],
    ['math_project', { action: 'status', projectId, researcher: 'Iris' }],
    ['team', { action: 'assign', objectiveId: 'obj-1', researchers: [] }],
    ['math_research', { action: 'result', runId: 'run-fixture', factId: id, limit: 1 }],
    ['math_timed_subgoal', { action: 'solve', subgoalId: 'sg-fixture' }],
    ['math_worker_context', { section: 'glossary', symbol: ' ' }],
    ['math_timed_memory', { action: 'append', text: '' }],
  ];
  const before = calls.length;
  for (const [name, args] of denials) {
    const tool = tools.get(name), parsed = validateToolArguments(tool, { name, arguments: args });
    const response = await tool.execute({ ...parsed, context });
    assert.equal(response.details?.error?.code, 'RESEARCH_TOOL_INVALID_INPUT', name);
  }
  assert.equal(calls.length, before);
  console.log(`${denials.length} invalid or scope-conflicting requests refused before service dispatch`);
} finally { await registration?.dispose(); await rm(dataDir, { recursive: true, force: true }); }
