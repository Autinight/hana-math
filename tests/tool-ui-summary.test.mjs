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
  const factId = 'abcdef0123456789';
  for (const name of ['main_fact_graph', 'worker_fact_graph', 'refiner_fact_graph']) {
    assert.equal(formatToolUiSummary(name, { action: 'map' }, {}), `${name} · map`);
    assert.equal(formatToolUiSummary(name, { action: 'dependencies', factId, depth: 1 }, {}),
      `${name} · dependencies · abcdef01`);
  }
  assert.equal(formatToolUiSummary('fact_revoke', { action: 'preview', factId }, {}), 'fact_revoke · 预览撤销 abcdef01');
  assert.equal(formatToolUiSummary('fact_revoke', { action: 'revoke_proof', factId, reason: 'wrong sign' }, {}),
    'fact_revoke · 撤销证明 abcdef01 · wrong sign');
  assert.equal(formatToolUiSummary('fact_search', { query: 'bridge' }, { results: [{ fact_id: factId }] }),
    'fact_search · 搜定理 "bridge" · 1 条');
  assert.equal(formatToolUiSummary('fact_get', { factId }, { statement: 'Morse index characterization' }),
    'fact_get · 读定理 abcdef01 · Morse index characterization');
  assert.equal(formatToolUiSummary('main_objective', { action: 'create', title: 'Characterization bridge' }, {}),
    'main_objective · create · Characterization bridge');
  assert.equal(formatToolUiSummary('team', { action: 'assign', researchers: ['Iris'] }, {}), 'team · assign');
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
  const originalDetails = Object.freeze({ counts: { facts: 5 } });
  const contentText = JSON.stringify(originalDetails);
  const original = Object.freeze({
    content: [{ type: 'text', text: contentText }],
    details: originalDetails,
    isError: false,
  });

  const decorated = attachToolUiSummary('main_fact_graph', { action: 'map' }, original);
  assert.equal(decorated.content[0].text, contentText, 'LLM content must stay byte-for-byte identical');
  assert.equal(decorated.isError, false);
  assert.equal(decorated.details.summary, 'main_fact_graph · map');
  assert.deepEqual(decorated.details.locations, [{ path: 'main_fact_graph · map' }]);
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
