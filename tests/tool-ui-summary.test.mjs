import test from 'node:test';
import assert from 'node:assert/strict';
import { formatToolUiSummary, attachToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';

test('formatToolUiSummary covers worker, main, verifier, and generic tools concisely', () => {
  assert.equal(
    formatToolUiSummary('fact_submit', { statement: 'For every free-boundary minimal surface Sigma in B^3 with index 4, the genus is bounded.' }, { pending: true, submissionId: 'sub-01' }, false),
    'fact_submit · 提交证明 → 待验证 (sub-01) · For every free-boundary minimal surface Sigma i…',
  );
  assert.equal(
    formatToolUiSummary('fact_submit', { statement: 'Lemma A' }, { accepted: true, fact_id: 'abcdef0123456789' }, false),
    'fact_submit · 证明通过 (abcdef01) · Lemma A',
  );
  assert.equal(
    formatToolUiSummary('fact_submit', { statement: 'Lemma A' }, { error: { code: 'RESEARCH_TOOL_INVALID_INPUT' } }, true),
    'fact_submit · 提交失败 (RESEARCH_TOOL_INVALID_INPUT)',
  );
  assert.equal(
    formatToolUiSummary('fact_graph_map', {}, { counts: { facts: 12, activeSubgoals: 3 } }, false),
    'fact_graph_map · 图谱总览 (12 定理 · 3 活跃子目标)',
  );
  assert.equal(
    formatToolUiSummary('graph_neighbors', { anchorId: 'sg-core-estimate', depth: 1 }, { counts: { facts: 4, subgoals: 2, memories: 5, edges: 6 } }, false),
    'graph_neighbors · 查邻域 sg-core-estimate (d=1) · 4 定理 · 2 子目标 · 5 记忆',
  );
  assert.equal(
    formatToolUiSummary('gm_add', { kind: 'conclusion', claim: 'Boundary curvature pinches the first eigenvalue' }, { id: '1122334455667788' }, false),
    'gm_add · 记全局记忆 [conclusion] · Boundary curvature pinches the first eigenvalue',
  );
  assert.equal(
    formatToolUiSummary('gm_recent', { subgoal: 'sg-bridge' }, { returned: 7, entries: [] }, false),
    'gm_recent · 最近全局记忆 (sg-bridge) · 7 条',
  );
  assert.equal(
    formatToolUiSummary('fact_get', { fact_id: 'abcdef0123456789' }, { fact: { statement: 'Morse index characterization' } }, false),
    'fact_get · 读定理 abcdef01 · Morse index characterization',
  );
  assert.equal(
    formatToolUiSummary('math_worker_context', { section: 'assignment' }, { section: 'assignment' }, false),
    'math_worker_context · 读上下文 assignment',
  );
  assert.equal(
    formatToolUiSummary('math_subgoal_read', { action: 'get', subgoalId: 'sg-bridge' }, { subgoal: { title: 'Characterization bridge' } }, false),
    'math_subgoal_read · 子目标 get · sg-bridge · Characterization bridge',
  );
  assert.equal(
    formatToolUiSummary('math_assign', { workerId: 'worker-2', subgoalId: 'sg-bridge', displayTitle: 'Prove bridge lemma', task: 'long task' }, {}, false),
    'math_assign · 派活 worker-2 · → sg-bridge · Prove bridge lemma',
  );
  assert.equal(
    formatToolUiSummary('math_verification_report', { verdict: 'correct', verification_report: { summary: 'All steps verified.' } }, {}, false),
    'math_verification_report · 审查结论 correct · All steps verified.',
  );
});

test('rejected fact submissions do not echo the rejected statement in either host display field', () => {
  const input = { statement: 'PRIVATE rejected statement', proof: 'PRIVATE evidence' };
  const details = { error: { code: 'RESEARCH_TOOL_INVALID_INPUT' } };
  const result = attachToolUiSummary('fact_submit', input, { isError: true, details });
  assert.equal(result.details.summary, 'fact_submit · 提交失败 (RESEARCH_TOOL_INVALID_INPUT)');
  assert.deepEqual(result.details.locations, [{ path: result.details.summary }]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('attachToolUiSummary never modifies content, never mutates input details, and sets non-openable locations', () => {
  const originalDetails = Object.freeze({ counts: { facts: 5, activeSubgoals: 2 } });
  const contentText = JSON.stringify(originalDetails);
  const original = Object.freeze({
    content: [{ type: 'text', text: contentText }],
    details: originalDetails,
    isError: false,
  });

  const decorated = attachToolUiSummary('fact_graph_map', {}, original);
  assert.equal(decorated.content[0].text, contentText, 'LLM content must stay byte-for-byte identical');
  assert.equal(decorated.isError, false);
  assert.equal(decorated.details.summary, 'fact_graph_map · 图谱总览 (5 定理 · 2 活跃子目标)');
  assert.deepEqual(decorated.details.locations, [{ path: 'fact_graph_map · 图谱总览 (5 定理 · 2 活跃子目标)' }]);
  assert.equal(Object.hasOwn(decorated.details.locations[0], 'openable'), false);
  assert.equal(Object.hasOwn(originalDetails, 'locations'), false, 'must not mutate original details');
});

test('attachToolUiSummary preserves existing summary/locations and never throws on hostile getters', () => {
  const preExisting = {
    content: [{ type: 'text', text: '{}' }],
    details: { summary: 'custom', locations: [{ path: '/real/file.md', openable: true }] },
    isError: false,
  };
  const kept = attachToolUiSummary('fact_get', { fact_id: 'abcdef0123456789' }, preExisting);
  assert.equal(kept.details.summary, 'custom');
  assert.deepEqual(kept.details.locations, [{ path: '/real/file.md', openable: true }]);

  const hostileInput = {};
  Object.defineProperty(hostileInput, 'statement', {
    enumerable: true,
    get() { throw new Error('getter must not run'); },
  });
  const safe = attachToolUiSummary('fact_submit', hostileInput, {
    content: [{ type: 'text', text: '{"pending":true}' }],
    details: { pending: true },
    isError: false,
  });
  assert.equal(safe.details.summary, 'fact_submit · 提交证明 → 待验证');
});
