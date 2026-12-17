import templates from '../packages/hana-math/messages.generated.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeToolInput, exampleForTool } from '../packages/hana-math/tool-normalizer.mjs';
import { EXPLORE_APP_READ_TOOLS } from '../packages/hana-math/explorer-service.mjs';
import { managedExplorationGuidance } from '../packages/hana-math/native-exploration.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { buildWorkflowToolDefinitions } from '../packages/hana-math/workflow-tools.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgRoot = path.join(repoRoot, 'packages/hana-math');

const LEGACY_BANNED_RE = /\b(danus|codex|create_goal)\b|ARCHITECTURE\.md|clock\.sleep|data\/<NAME>|Danus original skills/i;

const ROLE_CARD_BUDGETS = Object.freeze({
  main: 2400,
  refiner: 2400,
  worker: 2400,
  verifier: 2200,
  explorer: 1100,
  'paper-editor': 3200,
  'paper-writer': 2200,
  'paper-referee': 1400,
  'paper-citation': 1800,
  'paper-reader': 1800,
});

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

test('all 10 role cards meet strict byte budgets, preserve core invariants, and have zero legacy residue', () => {
  let totalAgentsBytes = 0;
  const profileSrc = fs.readFileSync(path.join(pkgRoot, 'profile-service.mjs'), 'utf8');
  const sha256Trim = (s) => createHash('sha256').update(String(s ?? '').replace(/\r\n/g, '\n').trim()).digest('hex');
  for (const [role, maxBytes] of Object.entries(ROLE_CARD_BUDGETS)) {
    const cardPath = path.join(pkgRoot, 'roles', role, 'card.json');
    const raw = fs.readFileSync(cardPath, 'utf8');
    const card = JSON.parse(raw);
    const agentsBytes = Buffer.byteLength(card.prompts.agents, 'utf8');
    totalAgentsBytes += agentsBytes;
    assert.ok(agentsBytes <= maxBytes, `role ${role} prompts.agents ${agentsBytes}B exceeds budget ${maxBytes}B`);
    assert.doesNotMatch(JSON.stringify(card.prompts), /\p{Script=Han}/u, `Built-in ${role} instructions must be in English`);
    assert.match(card.prompts.agents, /(?:Work in English internally|Write internal communications in English)/);
    assert.equal(card.prompts.agents.match(/Write mathematical notation in TeX/g)?.length, 1);
    assert.match(card.prompts.agents, /including individual symbols.*\$\.\.\.\$.*\$\$\.\.\.\$\$/);
    assert.match(card.prompts.agents, /Preserve original problem text, quotations and historical records verbatim/);
    assert.equal(card.prompts.agents.includes(card.prompts.identity), false);
    assert.doesNotMatch(raw, LEGACY_BANNED_RE, `role ${role} card contains legacy residue`);
    assert.ok(profileSrc.includes(sha256Trim(card.prompts.agents)), `role ${role} current agents SHA missing from KNOWN_BUILTIN_PROMPT_SHAS`);
    assert.ok(profileSrc.includes(sha256Trim(card.prompts.identity)), `role ${role} current identity SHA missing from KNOWN_BUILTIN_PROMPT_SHAS`);
    assert.equal(card.assets?.avatar, 'avatar.png', `role ${role} card.json must declare assets.avatar = "avatar.png"`);
    assert.ok(fs.existsSync(path.join(pkgRoot, 'roles', role, 'avatar.png')), `role ${role} missing roles/${role}/avatar.png`);
  }
  assert.ok(totalAgentsBytes <= 19800, `total role prompts.agents ${totalAgentsBytes}B exceeds 19.8KB budget`);

  // Verifier skills are inlined into verifier/card.json (no verifier/skills/ directory)
  assert.equal(fs.existsSync(path.join(pkgRoot, 'roles/verifier/skills')), false, 'verifier/skills must be inlined and removed');
  const verifierCard = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'roles/verifier/card.json'), 'utf8'));
  assert.equal(verifierCard.skills, undefined);
  assert.match(verifierCard.prompts.agents, /Check definitions, quantifiers, hypotheses, boundary cases/);
  assert.match(verifierCard.prompts.agents, /Never supply an omitted argument/);
  assert.match(verifierCard.prompts.agents, /false step, a missing justification and insufficient evidence/);
  const prompts = templates;
  assert.match(prompts.V0[0], /math_verification_report.*without a verdict/);
});

test('consolidated skills meet byte budgets, have zero legacy residue, and match card bundles', () => {
  const skillFiles = walkFiles(path.join(pkgRoot, 'roles')).filter(f => f.endsWith('SKILL.md'));
  assert.equal(skillFiles.length, 6, 'expected 1 main skill + 5 worker skills');
  let totalSkillBytes = 0;
  for (const file of skillFiles) {
    const text = fs.readFileSync(file, 'utf8');
    const bytes = Buffer.byteLength(text, 'utf8');
    totalSkillBytes += bytes;
    assert.ok(bytes <= 1500, `${path.relative(pkgRoot, file)} (${bytes}B) exceeds 1.5KB per-skill budget`);
    assert.doesNotMatch(text, /\p{Script=Han}/u, `Role skill ${path.relative(pkgRoot, file)} must be in English`);
    assert.doesNotMatch(text, LEGACY_BANNED_RE, `${path.relative(pkgRoot, file)} contains legacy residue`);
  }
  assert.ok(totalSkillBytes <= 7500, `total SKILL.md bytes (${totalSkillBytes}B) exceeds 7.5KB budget`);

  const workerCard = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'roles/worker/card.json'), 'utf8'));
  assert.deepEqual(workerCard.skills.bundles[0].skills, [
    'skills/direct-proving',
    'skills/verify-proof',
    'skills/counterexamples-and-toys',
    'skills/diagnose-failures',
    'skills/literature-check',
  ]);
});

test('no Danus artifacts or legacy code remain in engine or package', () => {
  assert.equal(fs.existsSync(path.join(repoRoot, 'engine/src/danus')), false);
  assert.equal(fs.existsSync(path.join(pkgRoot, 'references/danus')), false);
  assert.equal(fs.existsSync(path.join(pkgRoot, 'upstream-kickoff.mjs')), false);
  for (const removed of ['contract-adaptation.mjs', 'prompt-sources.json', 'reference-sources.json', 'explorer-contract-sources.json', 'worker-skill-pins.mjs']) {
    assert.equal(fs.existsSync(path.join(pkgRoot, removed)), false, `${removed} must remain deleted`);
  }
});

test('Explorer tool surface is strictly read-only and isolated from write subgoal tool', () => {
  assert.ok(EXPLORE_APP_READ_TOOLS.includes('math_subgoal_read'));
  for (const forbidden of ['math_subgoal', 'gm_add', 'fact_submit', 'fact_revoke', 'fact_prune', 'fact_unprune', 'fact_closure', 'fact_diff', 'fact_prune_preview', 'fact_frontier', 'fact_pruned_search', 'math_assign', 'math_explore', 'math_project', 'math_goal', 'math_goal_main']) {
    assert.equal(EXPLORE_APP_READ_TOOLS.includes(forbidden), false, `explorer must never receive ${forbidden}`);
  }
  const guidance = managedExplorationGuidance({
    schemaVersion: 1,
    state: 'available',
    role: 'explorer',
    agentId: 'hana-math-explorer',
    model: { provider: 'p', id: 'm' },
    contract: {
      adapterContractSha256: 'a'.repeat(64),
      adapterIdentitySha256: 'b'.repeat(64),
      configuredIdentitySha256: 'c'.repeat(64),
      configuredContractSha256: 'd'.repeat(64),
    },
  });
  assert.ok(Buffer.byteLength(guidance, 'utf8') <= 450, `managedExplorationGuidance (${Buffer.byteLength(guidance)}B) exceeds 450B budget`);
});

test('registered research + paper tool descriptions meet strict byte budgets, English-only, and zero legacy residue', async () => {
  const registered = [];
  const sdk = {
    dataDir: '/tmp/hana-math-budget-fixture',
    tools: {
      async register(def) { registered.push(def); return () => {}; },
    },
  };
  const noop = () => {};
  const researchService = { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop };
  const projects = { create: noop, list: noop, status: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, mainGoal: noop };
  const reg = await registerMathResearch(sdk, researchService, projects);
  await reg.dispose();

  const main = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'roles/main/card.json'), 'utf8'));
  const subgoal = registered.find(tool => tool.name === 'math_subgoal');
  for (const prompt of [main.prompts.agents, subgoal.description]) {
    assert.doesNotMatch(prompt, /\d+\s*[-–]\s*\d+ (?:verified )?facts each/i, 'Subgoals have no Fact quota');
  }

  const paperDefs = buildPaperToolDefinitions({ handlers: {}, paperService: {} });
  const workflowDefs = buildWorkflowToolDefinitions({ projects: {}, papers: {} });
  const allTools = [...registered, ...paperDefs, ...workflowDefs];

  let totalDescBytes = 0;
  for (const tool of allTools) {
    const descBytes = Buffer.byteLength(tool.description, 'utf8');
    totalDescBytes += descBytes;
    const serialized = JSON.stringify({ description: tool.description, parameters: tool.parameters });
    assert.doesNotMatch(serialized, /\p{Script=Han}/u, `tool ${tool.name} contains non-English Han characters`);
    assert.doesNotMatch(serialized, LEGACY_BANNED_RE, `tool ${tool.name} contains legacy residue`);
  }
  assert.ok(totalDescBytes <= 11200, `total descriptions across ${allTools.length} tools (${totalDescBytes}B) exceeds 11.2KB budget`);
});

test('tool-normalizer absorbs 30+ common LLM quirks while preserving security spoof rejection', () => {
  const fid = '0123456789abcdef';
  const cases = [
    // snake_case <-> camelCase across tools
    ['fact_get', { factId: fid }, { fact_id: fid }],
    ['fact_get', { id: fid }, { fact_id: fid }],
    ['fact_revoke', { factId: fid, reason: 'bad' }, { fact_id: fid, reason: 'bad' }],
    ['fact_closure', { factId: fid }, { fact_ids: [fid] }],
    ['fact_diff', { leftIds: fid, rightIds: 'fedcba9876543210' }, { left: [fid], right: ['fedcba9876543210'] }],
    ['fact_prune_preview', { factIds: fid }, { fact_ids: [fid] }],
    ['fact_frontier', { limit: '20' }, { limit: 20 }],
    ['fact_pruned_search', { q: 'curvature', limit: '5' }, { query: 'curvature', limit: 5 }],
    ['fact_graph_map', { includeSolvedSubgoals: true }, { include_solved_subgoals: true }],
    ['graph_neighbors', { anchor_id: 'sg-1', includeFolded: true, includeVerified: false, depth: '2' }, { anchorId: 'sg-1', include_folded: true, include_verified: false, depth: 2 }],
    ['gm_recent', { beforeId: fid, includeVerified: true, includeFolded: false, limit: '999' }, { before_id: fid, include_verified: true, include_folded: false, limit: 50 }],
    ['gm_search', { query: 'x', limitPerKind: '999', includeVerified: true, includeFolded: true }, { query: 'x', limit_per_kind: 128, include_verified: true, include_folded: true }],
    ['gm_get', { entry_id: fid }, { id: fid }],
    ['gm_get', { entryId: fid }, { id: fid }],
    ['math_subgoal_read', { action: 'get', subgoal_id: 'sg-01', status: null }, { action: 'get', subgoalId: 'sg-01' }],
    ['math_subgoal', { action: 'solve', subgoal_id: 'sg-01', fact_ids: [fid] }, { action: 'solve', subgoalId: 'sg-01', factIds: [fid] }],
    ['math_subgoal', { action: 'create', title: 'T', depends_on_fact_ids: [fid], depends_on_subgoal_ids: ['sg-00'] }, { action: 'create', title: 'T', dependsOnFactIds: [fid], dependsOnSubgoalIds: ['sg-00'] }],
    ['math_assign', { worker_id: 'W2', task: 'prove', subgoal_id: 'sg-01', display_title: 'L2', thinking_level: 'auto' }, { workerId: 'worker-2', task: 'prove', subgoalId: 'sg-01', displayTitle: 'L2' }],
    ['math_assign', { workerId: 'worker_7', task: 'prove', thinkingLevel: 'default' }, { workerId: 'worker-7', task: 'prove' }],
    ['math_project', { action: 'start', project_id: 'project-1', worker_id: 'W1', thinking_level: '' }, { action: 'start', projectId: 'project-1', workerId: 'worker-1' }],
    ['math_project', { action: 'set_max_rounds', project_id: 'project-1', max_rounds: '12' }, { action: 'set_max_rounds', projectId: 'project-1', maxRounds: 12 }],
    ['math_project', { action: 'result', project_id: 'project-1', fact_id: fid, limit: '32' }, { action: 'result', projectId: 'project-1', factId: fid, limit: 32 }],
    ['math_goal_main', { action: 'acknowledge', project_id: 'project-1', goal_id: 'goal-1', generation: '3', control_at: '100', audit_at: '200' }, { action: 'acknowledge', projectId: 'project-1', goalId: 'goal-1', generation: 3, controlAt: 100, auditAt: 200 }],
    ['math_goal', { action: 'complete', project_id: 'project-1', goal_id: 'goal-1', generation: '2', fact_ids: [fid] }, { action: 'complete', projectId: 'project-1', goalId: 'goal-1', generation: 2, factIds: [fid] }],
    ['math_explore', { action: 'spawn', task: 'check', subgoal_id: 'sg-2', timeout_seconds: '300', thinking_level: 'auto' }, { action: 'spawn', task: 'check', subgoalId: 'sg-2', timeoutSeconds: 300 }],
    ['math_explore', { action: 'reply', explore_id: 'exp-1', task: 'more' }, { action: 'reply', exploreId: 'exp-1', task: 'more' }],
    ['math_reference_read', { action: 'fact_get', project_id: 'project-ref', fact_id: fid }, { action: 'fact_get', projectId: 'project-ref', factId: fid }],
    ['math_reference_read', { action: 'gm_search', query: 'q', limit_per_kind: '100', include_verified: true }, { action: 'gm_search', query: 'q', limitPerKind: 25, includeVerified: true }],
    ['search_arxiv_theorems', { query: 'riemann', numResults: '500' }, { query: 'riemann', num_results: 100 }],
    ['math_local_memory', { action: 'read', limit: '500', offset: '0' }, { action: 'read', limit: 500, offset: 0 }],
    ['fact_submit', { statement: 'S', proof: 'P', predecessors: fid, intuition: null, sourceId: fid, externalRefs: [], glossaryIntroduces: { X: 'def' } }, { statement: 'S', proof: 'P', predecessors: [fid], source_id: fid, external_refs: [], glossary_introduces: { X: 'def' } }],
    ['math_verification_report', { reportPath: '/tmp/v.json', filePath: '/tmp/v.json', verdict: 'correct', verification_report: { summary: 'ok', critical_errors: [], gaps: [] } }, { verdict: 'correct', verification_report: { summary: 'ok', critical_errors: [], gaps: [] }, repair_hints: '' }],
    ['paper_file', { action: 'read', path: 'OUTLINE.md', start_line: '1', end_line: '20', line_numbers: true }, { action: 'read', path: 'OUTLINE.md', startLine: 1, endLine: 20, lineNumbers: true }],
    ['paper_source_graph', { action: 'get', project_id: 'project-1', fact_id: fid, expand_encapsulated: true }, { action: 'get', projectId: 'project-1', factId: fid, expandEncapsulated: true }],
    ['paper_dispatch', { action: 'status', run_id: 'run-1', revision_scope: 'math' }, { action: 'status', runId: 'run-1', revisionScope: 'math' }],
    ['math_paper', { action: 'status', paper_id: 'paper-1', include_archived: true }, { action: 'status', paperId: 'paper-1', includeArchived: true }],
  ];
  for (const [tool, input, expected] of cases) {
    assert.deepEqual(normalizeToolInput(tool, input), expected, `normalizer mismatch for ${tool}`);
    assert.ok(exampleForTool(tool) || tool.startsWith('paper_') || tool === 'math_paper', `missing example for ${tool}`);
  }

  // Security spoof keys must NEVER be stripped (so downstream strict validators reject them)
  for (const spoof of ['sessionId', 'sessionPath', 'agentId', 'callToken', 'ownerPluginId', 'scope', 'role', 'cwd', 'readOnly', 'budget']) {
    const out = normalizeToolInput('fact_get', { factId: fid, [spoof]: 'forged' });
    assert.equal(out[spoof], 'forged', `spoof key ${spoof} must be preserved for strict rejection`);
  }
  // Out-of-bounds worker IDs stay invalid
  assert.equal(normalizeToolInput('math_assign', { workerId: 'W0', task: 't' }).workerId, 'W0');
  assert.equal(normalizeToolInput('math_assign', { workerId: 'worker_8', task: 't' }).workerId, 'worker_8');
});
