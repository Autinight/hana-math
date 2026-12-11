import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeToolInput, normalizeWorkerIdValue, exampleForTool } from '../packages/hana-math/tool-normalizer.mjs';

const FID = '0123456789abcdef';
const PRED = 'fedcba9876543210';

test('tool-normalizer maps snake_case <-> camelCase aliases across research and paper tools', () => {
  assert.deepEqual(normalizeToolInput('fact_get', { factId: FID }), { fact_id: FID });
  assert.deepEqual(normalizeToolInput('fact_get', { id: FID }), { fact_id: FID });
  assert.deepEqual(normalizeToolInput('fact_revoke', { factId: FID, reason: 'Bad' }), { fact_id: FID, reason: 'Bad' });
  assert.deepEqual(normalizeToolInput('fact_submit', {
    statement: 'S', proof: 'P', sourceId: FID, externalRefs: [{ key: 'K1' }], glossaryIntroduces: { X: 'set' },
  }), { statement: 'S', proof: 'P', source_id: FID, external_refs: [{ key: 'K1' }], glossary_introduces: { X: 'set' } });
  assert.deepEqual(normalizeToolInput('search_arxiv_theorems', { query: 'Q', numResults: '15' }), { query: 'Q', num_results: 15 });
  assert.deepEqual(normalizeToolInput('fact_graph_map', { includeSolvedSubgoals: true }), { include_solved_subgoals: true });
  assert.deepEqual(normalizeToolInput('graph_neighbors', { subgoal_id: 'sg-01', depth: '2', includeFolded: true }), { anchorId: 'sg-01', depth: 2, include_folded: true });
  assert.deepEqual(normalizeToolInput('gm_recent', { subgoalId: 'sg-02', beforeId: FID, includeVerified: true, limit: 200 }), { subgoal: 'sg-02', before_id: FID, include_verified: true, limit: 50 });
  assert.deepEqual(normalizeToolInput('gm_search', { query: 'Q', limit: '8', includeFolded: false }), { query: 'Q', limit_per_kind: 8, include_folded: false });
  assert.deepEqual(normalizeToolInput('gm_get', { entryId: FID }), { id: FID });
  assert.deepEqual(normalizeToolInput('math_assign', { task: 'T', worker_id: 'W2', subgoal_id: 'sg-01', thinking_level: 'high', display_title: 'Title' }), {
    task: 'T', workerId: 'worker-2', subgoalId: 'sg-01', thinkingLevel: 'high', displayTitle: 'Title',
  });
  assert.deepEqual(normalizeToolInput('math_subgoal', {
    action: 'create', title: 'T', description: 'D', depends_on_fact_ids: FID, depends_on_subgoal_ids: 'sg-01',
  }), { action: 'create', title: 'T', description: 'D', dependsOnFactIds: [FID], dependsOnSubgoalIds: ['sg-01'] });
  assert.deepEqual(normalizeToolInput('math_project', { action: 'set_max_rounds', project_id: 'project-1', max_rounds: '12' }), {
    action: 'set_max_rounds', projectId: 'project-1', maxRounds: 12,
  });
  assert.deepEqual(normalizeToolInput('math_goal_main', { action: 'acknowledge', project_id: 'project-1', goal_id: 'goal-1', generation: '3', control_at: '100' }), {
    action: 'acknowledge', projectId: 'project-1', goalId: 'goal-1', generation: 3, controlAt: 100,
  });
  assert.deepEqual(normalizeToolInput('math_paper', { action: 'status', paper_id: 'paper-1' }), { action: 'status', paperId: 'paper-1' });
  assert.deepEqual(normalizeToolInput('paper_dispatch', { action: 'dispatch', paper_id: 'paper-1', fact_ids: [FID, FID] }), {
    action: 'dispatch', paperId: 'paper-1', factIds: [FID],
  });
});

test('tool-normalizer fixes harmless LLM quirks without weakening security/bounds checks', () => {
  // Compact worker aliases only in valid 1..7 range
  assert.equal(normalizeWorkerIdValue('W1'), 'worker-1');
  assert.equal(normalizeWorkerIdValue('w7'), 'worker-7');
  assert.equal(normalizeWorkerIdValue('worker_3'), 'worker-3');
  assert.equal(normalizeWorkerIdValue('worker-0'), 'worker-0');
  assert.equal(normalizeWorkerIdValue('worker-8'), 'worker-8');

  // thinkingLevel "auto" / "default" / "" / null -> omitted
  for (const val of ['auto', 'default', '', '  ', null]) {
    const res = normalizeToolInput('math_assign', { task: 'T', thinkingLevel: val });
    assert.equal(Object.hasOwn(res, 'thinkingLevel'), false);
  }

  // fact_submit intuition null/"" omitted; single predecessor wrapped and deduped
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
  assert.equal(normalizeToolInput('graph_neighbors', { anchorId: 'sg-01', depth: 5 }).depth, 2);
  assert.equal(normalizeToolInput('math_reference_read', { action: 'fact_search', query: 'Q', limit: 200 }).limit, 50);

  // Security spoof keys are NEVER silently stripped
  const spoofed = normalizeToolInput('fact_get', { fact_id: FID, sessionPath: '/evil', callToken: 'tok', author: 'spoof' });
  assert.equal(spoofed.sessionPath, '/evil');
  assert.equal(spoofed.callToken, 'tok');
  assert.equal(spoofed.author, 'spoof');

  // Legacy math_assign never gains native workerId/thinkingLevel via aliasing
  const legacyAssign = normalizeToolInput('math_assign', { task: 'T', worker_id: 'W1' }, { allowNativeProjectFields: false });
  assert.equal(legacyAssign.worker_id, 'W1');
  assert.equal(Object.hasOwn(legacyAssign, 'workerId'), false);

  // Self-healing example helper returns clean examples
  assert.deepEqual(exampleForTool('fact_get'), { fact_id: FID });
  assert.ok(exampleForTool('math_verification_report')?.verdict === 'correct');
});
