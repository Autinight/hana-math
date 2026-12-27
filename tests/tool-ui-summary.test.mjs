import test from 'node:test';
import assert from 'node:assert/strict';
import { attachToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';

test('rejected fact submissions do not echo the rejected statement in either host display field', () => {
  const input = { statement: 'PRIVATE rejected statement', proof: 'PRIVATE evidence' };
  const details = { error: { code: 'RESEARCH_TOOL_INVALID_INPUT' } };
  const result = attachToolUiSummary('fact_submit', input, { isError: true, details });
  assert.ok(result.details.summary.includes(details.error.code));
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
  assert.ok(decorated.details.summary.includes('main_fact_graph'));
  assert.equal(decorated.details.locations[0].path, decorated.details.summary);
  assert.notEqual(decorated.details.locations[0].openable, true);
  assert.equal(Object.hasOwn(originalDetails, 'locations'), false, 'must not mutate original details');
});

test('an existing attachment stays openable with its original summary', () => {
  const preExisting = {
    content: [{ type: 'text', text: '{}' }],
    details: { summary: 'custom', locations: [{ path: '/real/file.md', openable: true }] },
    isError: false,
  };
  const kept = attachToolUiSummary('fact_get', { fact_id: 'abcdef0123456789' }, preExisting);
  assert.equal(kept.details.summary, 'custom');
  assert.deepEqual(kept.details.locations, [{ path: '/real/file.md', openable: true }]);
});
