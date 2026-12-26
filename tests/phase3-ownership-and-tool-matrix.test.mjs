import { exampleForTool } from '../packages/hana-math/research/tool-declarations.mjs';
import { proofCoreCaller } from './helpers/proof-core-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  computeLocalDownstreamAffected,
  evaluateUpstreamSeedProvenance,
} from '../packages/hana-math/seed-provenance.mjs';
import { isProjectSuperseded } from '../packages/hana-math/project/primitives.mjs';
import { SPOOF_KEYS } from '../packages/hana-math/tool-normalizer.mjs';
import { UNSAFE_TOOLS } from '../packages/hana-math/prepared-tool-selection.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { researchToolNames } from '../packages/hana-math/research-bindings.mjs';
import { REFINER_APP_TOOLS } from '../packages/hana-math/refiner-session.mjs';
import {
  PAPER_ROLE_IDS,
  PAPER_ROLE_APP_TOOLS,
  paperRoleAppToolNames,
  checkPaperFileAccess,
} from '../packages/hana-math/paper-studio/paper-roles.mjs';
import { createPaperBindings } from '../packages/hana-math/paper-studio/paper-tools.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');

function runPython(code, payload) {
  const stdout = execFileSync('python3.12', ['-B', '-c', code], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify(payload),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

// ============================================================================
// Phase 3.2 — Cross-Language Semantic Parity & Consolidated Predicates
// ============================================================================

test('Core seed_status and JS agree on downstream invalidation of proof seeds', async () => {
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-p3-parity-'));
  const dataDir = await fs.realpath(rawTmp);
  const projectId = 'proj-p3-parity';
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  const fgDir = path.join(sharedRoot, 'fact_graph');

  try {
    await fs.mkdir(path.join(fgDir, 'facts'), { recursive: true });
    await fs.mkdir(path.join(fgDir, '_revoked'), { recursive: true });

    const seedA = '1111111111111111';
    const seedB = '2222222222222222';
    const seedChildOfA = '3333333333333333';
    const loc1 = 'aaaa1111aaaa1111';
    const loc2 = 'bbbb2222bbbb2222';
    const loc3 = 'cccc3333cccc3333';
    const revLoc = 'dddd4444dddd4444';

    const writeFact = async (dir, fid, preds, stmt) => {
      const md = `---\nfact_id: ${fid}\nproblem_id: ${projectId}\nauthor: worker-1\npredecessors: [${preds.join(', ')}]\n---\n\n## statement\n${stmt}\n\n## proof\nSynthetic proof.\n`;
      await fs.writeFile(path.join(fgDir, dir, `${fid}.md`), md, 'utf8');
    };

    await writeFact('facts', seedA, [], 'Seed A');
    await writeFact('facts', seedB, [], 'Seed B');
    await writeFact('facts', seedChildOfA, [seedA], 'Seed Child of A');
    await writeFact('facts', loc1, [seedA], 'Local 1 depends on Seed A');
    await writeFact('facts', loc2, [loc1], 'Local 2 depends on Local 1');
    await writeFact('facts', loc3, [seedB], 'Local 3 depends on Seed B');
    await writeFact('_revoked', revLoc, [seedA], 'Revoked local fact');

    const source = { sourceProjectId: 'project-src', sourceArtifactId: 'pa-1234567890ab', sourceContentHash: 'd'.repeat(64) };
    const seed = (factId, predecessors = []) => ({
      factId, predecessors, sourceAuthor: 'Iris', statementPreview: 'Fixture', origin: 'seeded', readonly: true,
      mountedSha256: 'a'.repeat(64), seedProvenance: { sourceProjectId: source.sourceProjectId,
        sourceArtifactId: source.sourceArtifactId, sourceFactId: factId, sourceContentSha256: 'b'.repeat(64) },
    });
    const seedsStore = {
      version: 2, mode: 'closure_dag', source, mountedAt: '2026-01-01T00:00:00Z', rootFactIds: [seedChildOfA, seedB],
      seeds: { [seedA]: seed(seedA), [seedB]: seed(seedB), [seedChildOfA]: seed(seedChildOfA, [seedA]) },
      invalidated: {
        [seedA]: { factId: seedA, reason: 'Synthetic invalidation', evidenceSummary: null, invalidatedAt: '2026-01-02T00:00:00Z', author: 'user' },
      },
    };
    await fs.writeFile(path.join(fgDir, 'seeds.json'), JSON.stringify(seedsStore, null, 2), 'utf8');

    const jsResult = await computeLocalDownstreamAffected(dataDir, projectId, [seedA]);
    const pyResult = await proofCoreCaller(dataDir, 'run-parity')(projectId, 'seed_status');

    assert.deepEqual(jsResult.affectedSeedFactIds, pyResult.affectedSeedFactIds);
    assert.deepEqual(jsResult.affectedLocalFactIds, pyResult.affectedLocalFactIds);
    assert.deepEqual(jsResult.affectedFactIds, pyResult.affectedFactIds);
    assert.deepEqual(jsResult.affectedSeedFactIds, [seedChildOfA]);
    assert.deepEqual(jsResult.affectedLocalFactIds, [loc1, loc2].sort());
    assert.deepEqual(jsResult.affectedFactIds, [seedA, seedChildOfA, loc1, loc2].sort());
    assert.ok(!jsResult.affectedFactIds.includes(revLoc), 'revoked local fact must not appear in active downstream impact');
    assert.ok(!jsResult.affectedFactIds.includes(seedB));
    assert.ok(!jsResult.affectedFactIds.includes(loc3));
  } finally {
    await fs.rm(rawTmp, { recursive: true, force: true });
  }
});

test('Phase 3.2 cross-language parity: Python _load_revocation_reasons matches JS upstream revocation reason parsing', async () => {
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-p3-revlog-'));
  const dataDir = await fs.realpath(rawTmp);
  const srcProjectId = 'project-src-revlog';
  const childProjectId = 'proj-child-revlog';
  const srcFg = path.join(dataDir, 'context', 'projects', srcProjectId, 'shared', 'fact_graph');
  const childFg = path.join(dataDir, 'context', 'projects', childProjectId, 'shared', 'fact_graph');

  try {
    await fs.mkdir(path.join(srcFg, '_revoked'), { recursive: true });
    await fs.mkdir(path.join(srcFg, 'facts'), { recursive: true });
    await fs.mkdir(path.join(childFg, 'facts'), { recursive: true });

    const fid = '9999999999999999';
    const md = `---\nfact_id: ${fid}\nproblem_id: ${srcProjectId}\nauthor: worker-1\npredecessors: []\n---\n\n## statement\nSource lemma\n\n## proof\nSource proof\n`;
    await fs.writeFile(path.join(srcFg, '_revoked', `${fid}.md`), md, 'utf8');
    await fs.writeFile(path.join(childFg, 'facts', `${fid}.md`), md, 'utf8');
    const srcShared = path.join(dataDir, 'context', 'projects', srcProjectId, 'shared');
    await fs.writeFile(
      path.join(srcFg, 'revocation_log.jsonl'),
      [
        '',
        JSON.stringify({ fact_id: fid, reason: 'First reason' }),
        JSON.stringify({ fact_id: fid, reason: 'Latest confirmed reason' }),
      ].join('\n') + '\n',
      'utf8',
    );
    const digest = createHash('sha256').update(md).digest('hex');
    const source = { sourceProjectId: srcProjectId, sourceArtifactId: 'pa-aaaaaaaaaaaa', sourceContentHash: 'a'.repeat(64) };
    await fs.writeFile(path.join(childFg, 'seeds.json'), JSON.stringify({
      version: 2, mode: 'closure_dag', source, mountedAt: '2026-01-01T00:00:00Z', rootFactIds: [fid],
      seeds: {
        [fid]: {
          factId: fid, predecessors: [], sourceAuthor: 'worker-1', statementPreview: 'Source lemma',
          origin: 'seeded', readonly: true, mountedSha256: digest,
          seedProvenance: { sourceProjectId: srcProjectId, sourceArtifactId: source.sourceArtifactId,
            sourceFactId: fid, sourceContentSha256: digest },
        },
      },
      invalidated: {},
    }), 'utf8');

    const pyReasons = runPython(`
import json, sys
from pathlib import Path
from hana_math_engine.proof_artifact import _load_revocation_reasons
req = json.loads(sys.stdin.read())
sys.stdout.write(json.dumps(_load_revocation_reasons(Path(req['srcShared']), lambda p: p.read_bytes())))
`, { srcShared });
    const jsUpstream = await evaluateUpstreamSeedProvenance(dataDir, childProjectId, [fid]);

    assert.equal(pyReasons[fid], 'Latest confirmed reason');
    assert.equal(jsUpstream.status, 'invalid');
    assert.deepEqual(jsUpstream.upstreamRevokedFactIds, [fid]);
    assert.equal(jsUpstream.upstreamRevocationReasons[fid], pyReasons[fid]);
  } finally {
    await fs.rm(rawTmp, { recursive: true, force: true });
  }
});

test('Phase 3.2 consolidated predicates: isProjectSuperseded, SPOOF_KEYS, UNSAFE_TOOLS', () => {
  assert.equal(isProjectSuperseded(null), false);
  assert.equal(isProjectSuperseded({ lifecycle: 'active' }), false);
  assert.equal(isProjectSuperseded({ lifecycle: 'superseded' }), true);
  assert.equal(isProjectSuperseded({ lifecycle: 'active', supersededByProjectId: 'proj-gen2' }), true);

  for (const key of ['sessionId', 'sessionPath', 'agentId', 'callToken', 'ownerPluginId', 'scope', 'role', 'cwd', 'readOnly', 'budget']) {
    assert.equal(SPOOF_KEYS.has(key), true);
  }
  for (const tool of ['write', 'edit', 'exec', 'bash', 'shell', 'python', 'terminal', 'run_command']) {
    assert.equal(UNSAFE_TOOLS.has(tool), true);
  }
  const main = researchToolNames('main', { objective: true });
  for (const name of ['main_fact_graph', 'team', 'goal', 'main_objective', 'fact_prune', 'fact_revoke', 'search_arxiv_theorems']) assert.ok(main.includes(name), name);
  for (const name of ['math_timed_assign', 'math_project', 'math_goal']) assert.ok(!main.includes(name), name);
});

// ============================================================================
// Phase 3.3 — Tool Matrix: Registration, Visibility, Execution & Expected Denial
// ============================================================================

async function registerResearchToolSurface({
  projects = null,
  research = null,
} = {}) {
  const registered = new Map();
  const sdk = {
    dataDir: os.tmpdir(),
    tools: {
      register(def) {
        registered.set(def.name, def);
        return () => registered.delete(def.name);
      },
    },
  };
  await registerMathResearch(
    sdk,
    {
      run: async () => ({}),
      status: async () => ({}),
      setupStatus: async () => ({}),
      setToolMode: async () => ({}),
      result: async () => ({}),
      stop: async () => ({}),
      recordSubmissionInputRejection: async () => false,
      invoke: async (name, args) => ({ routedTo: 'research', name, args }),
      ...(research || {}),
    },
    {
      create: async () => ({}),
      list: async () => ({}),
      status: async () => ({}),
      stop: async () => ({}),
      result: async () => ({}),
      invoke: async () => ({ handled: false }),
      handles: () => false,
      goal: async () => ({}),
      invokeObjective: async (name, args) => ({ routedTo: 'main', name, args }),
      invokeRefiner: async () => ({ handled: false }),
      refinement: async () => ({ handled: false }),
      doctor: async () => ({}),
      ...(projects || {}),
    },
  );
  return registered;
}

test('Wave 5C catalog: readOnly sessionPermission markers vs mutating tools', async () => {
  const tools = await registerResearchToolSurface();
  const expectedReadOnlyMarked = [
    'fact_get', 'verifier_fact_get', 'fact_search', 'search_arxiv_theorems', 'math_material_read', 'math_reference_read',
  ];
  for (const name of expectedReadOnlyMarked) {
    assert.equal(tools.get(name)?.sessionPermission?.readOnly, true, `${name} should declare sessionPermission.readOnly=true`);
  }

  const mustNotBeReadOnly = [
    'math_research', 'math_project', 'math_goal', 'goal', 'team', 'main_objective', 'main_fact_graph',
    'fact_submit', 'fact_revoke', 'fact_prune', 'main_project_notes', 'leader_objective_notes', 'worker_objective_memory',
    'math_verification_report', 'math_proof_refinement', 'math_team_refinement',
  ];
  for (const name of mustNotBeReadOnly) {
    assert.ok(tools.has(name), `${name} must be registered`);
    assert.notEqual(tools.get(name)?.sessionPermission?.readOnly, true, `mutating/mixed tool ${name} must NOT declare readOnly=true`);
  }
});

test('team assignment requires an Objective and a named roster', async () => {
  const tools = await registerResearchToolSurface();
  const context = { sessionPath: '/fixture/main.jsonl', callToken: 'fixture' };
  assert.equal(tools.has('math_timed_assign'), false);
  const team = tools.get('team'), assignment = { action: 'assign', objectiveId: 'obj-1', researchers: ['Iris'] };
  assert.deepEqual((await team.execute({ ...assignment, context })).details, { routedTo: 'main', name: team.name, args: assignment });
  for (const args of [{ action: 'assign', researchers: ['Iris'] }, { ...assignment, workerId: 'worker-1' },
    { ...assignment, researchers: [] }, { ...assignment, individualGuidance: { Vera: 'Other' } }]) {
    assert.equal((await team.execute({ ...args, context })).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
});

test('role capabilities keep Objective, timed, refinement and paper authority separate', async () => {
  const tools = await registerResearchToolSurface();
  const refinementWorker = researchToolNames('worker', { refinement: true });
  const timedWorker = researchToolNames('worker', { timed: true });
  assert.deepEqual(timedWorker, ['web_search', 'web_fetch', 'fact_search', 'fact_get', 'search_arxiv_theorems', 'math_material_read', 'fact_submit']);
  assert.deepEqual(refinementWorker, timedWorker);
  for (const name of ['gm_add', 'math_subgoal_read', 'branch_fact_submit', 'math_branch_memory', 'math_branch_context']) {
    assert.equal(tools.has(name), false, name);
  }
  for (const role of ['main', 'worker', 'verifier']) {
    for (const options of [{ objective: true }, { timed: true }, ...(role === 'worker' ? [{ objective: true, leader: true }, { refinement: true }] : [])]) {
      for (const name of researchToolNames(role, options)) {
        assert.ok(!UNSAFE_TOOLS.has(name), name);
        assert.ok(tools.has(name) || ['web_search', 'web_fetch'].includes(name), name);
      }
    }
  }
  assert.deepEqual(researchToolNames('verifier'), ['web_search', 'web_fetch', 'search_arxiv_theorems', 'math_material_read', 'math_verification_report']);

  for (const forbidden of ['fact_submit', 'fact_revoke', 'gm_add', 'math_timed_assign', 'math_timed_subgoal', 'team', 'goal', 'fact_prune', 'main_fact_graph', 'decide_refinement_review', 'manage_proof_artifact', 'start_refinement']) {
    assert.ok(!REFINER_APP_TOOLS.includes(forbidden), `refiner must not have ${forbidden}`);
  }
  for (const unsafe of UNSAFE_TOOLS) {
    assert.ok(!REFINER_APP_TOOLS.includes(unsafe), `refiner must not have unsafe tool ${unsafe}`);
  }

  // 4. All 5 Paper Studio roles
  assert.deepEqual([...PAPER_ROLE_IDS].sort(), ['paper-citation', 'paper-editor', 'paper-reader', 'paper-referee', 'paper-writer']);
  assert.ok(!paperRoleAppToolNames('paper-editor').includes('paper_ledger_update'), 'documented baseline: paper-editor lacks paper_ledger_update');
  assert.ok(!paperRoleAppToolNames('paper-editor').includes('paper_review_submit'));
  assert.deepEqual(paperRoleAppToolNames('paper-referee'), ['paper_review_file', 'paper_review_submit']);
  assert.deepEqual(paperRoleAppToolNames('paper-reader'), ['paper_reader_file']);
  assert.ok(paperRoleAppToolNames('paper-citation').includes('paper_ledger_update'));
  assert.ok(!paperRoleAppToolNames('paper-citation').includes('paper_compile'));
  assert.ok(!paperRoleAppToolNames('paper-writer').includes('paper_deliver'));

  // Verify runtime Paper binding rejects paper-editor calling paper_ledger_update with PAPER_TOOL_FORBIDDEN
  const paperSdk = {
    sessions: {
      get: async () => ({
        ok: true,
        session: {
          sessionId: 'ps-1',
          sessionPath: '/tmp/ps-1.jsonl',
          agentId: 'agent-paper-editor',
          cwd: '/tmp/paper-ws',
          ownerPluginId: 'hana-math',
          visibility: 'plugin_private',
          active: true,
        },
      }),
    },
  };
  const paperBindings = createPaperBindings(paperSdk);
  paperBindings.register({
    paperId: 'paper-1',
    roleId: 'paper-editor',
    agentId: 'agent-paper-editor',
    sessionId: 'ps-1',
    sessionPath: '/tmp/ps-1.jsonl',
    cwd: '/tmp/paper-ws',
    activeVersion: 'v1',
    pipeline: 'draft',
  });
  await assert.rejects(
    () => paperBindings.authorize('paper_ledger_update', { sessionId: 'ps-1', sessionPath: '/tmp/ps-1.jsonl', callToken: 'tok-ps' }),
    (err) => err?.code === 'PAPER_TOOL_FORBIDDEN',
  );

  // Verify paper_file ACL across roles
  assert.equal(checkPaperFileAccess('paper-referee', 'read', 'NARRATIVE.md', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-referee', 'write', 'versions/v1/manuscript/main.tex', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-reader', 'write', 'versions/v1/manuscript/main.tex', 'v1').ok, false);
  const diagnosisPath = 'versions/v1/reviews/diagnosis-1.json';
  assert.equal(checkPaperFileAccess('paper-reader', 'write', diagnosisPath, 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-reader', 'write', diagnosisPath, 'v1', { diagnosisPath }).ok, true);
  assert.equal(checkPaperFileAccess('paper-editor', 'write', 'versions/v1/manuscript/main.tex', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-editor', 'write', 'OUTLINE.md', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-writer', 'write', 'versions/v1/manuscript/main.tex', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-writer', 'write', 'versions/v1/manuscript/refs.bib', 'v1').ok, false);
  assert.equal(PAPER_ROLE_APP_TOOLS['paper-editor'].includes('paper_deliver'), true);
});

test('retired actions are absent from schemas and fail before dispatch', async () => {
  const calls = [];
  const tools = await registerResearchToolSurface({ projects: { invokeObjective: async (...args) => { calls.push(args); return {}; } } });
  // 1. branch_create is absent from math_proof_refinement schema, examples, error replies, and diagnostics skill
  const refTool = tools.get('math_proof_refinement');
  assert.ok(!refTool.parameters.properties.action.enum.includes('branch_create'));
  assert.doesNotMatch(refTool.description, /branch_create/);
  assert.equal(exampleForTool('math_proof_refinement', 'branch_create')?.action === 'branch_create', false);
  const badBranchCreate = await refTool.execute({
    action: 'branch_create',
    projectId: 'project-1',
    baseArtifactId: 'pa-1',
    name: 'Removed',
    objective: 'Removed',
    context: { sessionId: 'ext-1', sessionPath: '/tmp/ext-1.jsonl', callToken: 'tok-ext' },
  });
  assert.equal(badBranchCreate.isError, true);
  assert.doesNotMatch(badBranchCreate.content[0].text, /branch_create/);

  const diagSkill = await fs.readFile(path.join(REPO_ROOT, 'packages/hana-math/skills/research-diagnostics/SKILL.md'), 'utf8');
  assert.doesNotMatch(diagSkill, /branch_create/);

  assert.equal(tools.has('math_timed_subgoal'), false);
  for (const [name, forbidden] of [
    ['main_objective', /delegate|subproject_/],
    ['team', /worker_models|workerId|slot|thinkingLevel/i],
    ['goal', /continue_work|math_project_main/],
    ['math_team_refinement', /workerId|legacy slot|plan_save|plan_start/],
    ['math_proof_refinement', /run_worker|task_create/],
  ]) {
    const { parameters, description } = tools.get(name);
    assert.doesNotMatch(JSON.stringify([description, parameters]), forbidden, name);
    for (const action of parameters.properties.action.enum) {
      assert.ok(parameters.properties.action.description?.includes(action), name + '.' + action);
    }
  }
  const context = { sessionId: 'main', sessionPath: '/tmp/main.jsonl', callToken: 'tok' };
  const objectives = tools.get('main_objective');
  assert.equal((await objectives.execute({ action: 'list', context })).isError, false);
  for (const action of ['delegate', 'subproject_status', 'subproject_merge']) {
    const denied = await objectives.execute({ action, context });
    assert.equal(denied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.deepEqual(calls, [['objective', { action: 'list' }, context]]);
});
