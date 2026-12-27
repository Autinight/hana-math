// Opaque software evidence only; hashes test byte/protocol handling, never mathematics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readPages } from '../packages/hana-math/read-pages.mjs';
import { parseVerificationReads, READ_EVIDENCE_LIMITS as L, sha256 } from '../packages/hana-math/verification-read-evidence.mjs';
const ids = { projectId: 'project-fixture', runId: 'run-fixture', submissionId: 'submission-fixture', workerId: 'worker-1' };
const fid = 'a'.repeat(16), cwd = '/fixture/app/context/projects/project-fixture/research/run-fixture/verifiers/submission-fixture';
const canonical = '/fixture/app/context/projects/project-fixture/shared/fact_graph/facts/' + fid + '.md';
const raw = '---\nfact_id: ' + fid + '\n---\nopaque 原样 UTF-8\r\n';
const pred = [{ factId: fid, expectedSHA: sha256(Buffer.from(raw)) }];
const message = (id, parentId, body) => ({ id, parentId, type: 'message', message: body });
const call = (id = 'call-1', args = { path: canonical }) => ({ type: 'toolCall', id, name: 'read', arguments: args });
const result = (id = 'call-1', text = raw) => ({ role: 'toolResult', toolCallId: id, toolName: 'read', isError: false, content: [{ type: 'text', text }], details: { truncation: { truncated: false } } });
const pair = (args, text) => [message('a', null, { role: 'assistant', content: [call('call-1', args)] }), message('b', 'a', result('call-1', text))];
test('material receipts establish a predecessor match only after one complete, contiguous reading', async () => {
  const path = `facts/${fid}.md`, content = raw.repeat(1700), entries = [];
  const expected = [{ factId: fid, expectedSHA: sha256(content) }];
  let cursor = null, parent = null;
  do {
    const args = { path, cursor }, page = await readPages(['verifier'], args, () => ({ path, content }));
    const id = String(entries.length), name = 'math_material_read';
    entries.push(message('a' + id, parent, { role: 'assistant', content: [{ ...call(id, args), name }] }),
      message('b' + id, 'a' + id, { ...result(id, JSON.stringify(page)), toolName: name }));
    parent = 'b' + id;
    cursor = page.nextCursor;
    const dto = parse(entries, parent, expected);
    assert.equal(dto.predecessors[0].exactMatchCount, cursor ? 0 : 1);
    quiet(dto);
  } while (cursor);
  assert.ok(entries.length >= 6);
  entries[2].message.content[0].arguments.cursor = 'other';
  assert.equal(parse(entries, parent, expected).predecessors[0].exactMatchCount, 0);
});
const parse = (entries, leafId = 'b', predecessors = pred, paths = [canonical]) => parseVerificationReads({ entries, leafId }, ids, predecessors, cwd, paths, 'verifier-sid');
function quiet(dto) {
  const s = JSON.stringify(dto); assert.ok(Buffer.byteLength(s) <= L.outputBytes);
  assert.doesNotMatch(s, /fixture\/app|SECRET|opaque 原样|thinking body|proof body/);
  assert.equal(dto.verdictTiming, 'not-established'); assert.equal(dto.hostMaterializationBounded, false);
  assert.equal(dto.currentGraphValidity, 'not-queried'); assert.equal(dto.coverageScope, 'returned-active-branch');
}
test('only exact bytes on the active branch count toward predecessor evidence', () => {
  const entries = pair(); entries[0].timestamp = 900; entries[1].timestamp = 1;
  entries.push(message('decoy', 'a', result('call-1', 'SECRET off branch')));
  const dto = parse([entries[2], entries[1], entries[0]]); quiet(dto);
  assert.equal(dto.coverage, 'complete'); const row = dto.predecessors[0];
  assert.deepEqual([row.invocationCount, row.successfulResultCount, row.exactMatchCount, row.ambiguousCount], [1, 1, 1, 0]);
  assert.equal(row.firstExactMatch.bytes, Buffer.byteLength(raw)); assert.equal(row.firstExactMatch.sha256, pred[0].expectedSHA);
});
test('normalizing newlines would give false matches', () => {
  for (const text of [raw.trimEnd(), raw.replace(/\r\n/g, '\n')]) {
    assert.equal(parse(pair(undefined, text)).predecessors[0].exactMatchCount, 0);
  }
});
for (const args of [
  { path: '../../../../shared/fact_graph/facts/' + fid + '.md', offset: 1, limit: 10 },
  { resource: { kind: 'local-file', path: canonical }, offset: 2, limit: 1 },
]) test(`a ${args.resource ? 'local resource' : 'relative path'} retains the requested range and basis for the match`, () => {
  // Four lexical parents reach the project; this is not a physical path assertion.
  const dto = parse(pair(args)); const row = dto.predecessors[0];
  assert.equal(row.exactMatchCount, 1); assert.deepEqual(row.firstCall.range, { offset: args.offset, limit: args.limit });
  assert.match(row.firstCall.matchBasis, args.resource ? /^absolute/ : /verified-cwd-lexical/); quiet(dto);
});
test('Windows verifier paths match the exact drive-local predecessor, without interpreting URLs or drive-relative paths', () => {
  const winCwd = 'D:' + cwd.replaceAll('/', '\\'), winFile = 'D:' + canonical.replaceAll('/', '\\');
  const observe = file => parseVerificationReads({ entries: pair({ path: file }), leafId: 'b' }, ids, pred, winCwd, [winFile], 'verifier-sid');
  for (const file of [winFile, `..\\..\\..\\..\\shared\\fact_graph\\facts\\${fid}.md`]) {
    const dto = observe(file); assert.equal(dto.coverage, 'complete'); assert.equal(dto.predecessors[0].exactMatchCount, 1);
  }
  for (const file of ['D:relative', '\\root-relative', '\\\\server\\share', 'https://example.invalid', winFile + ':stream']) {
    const dto = observe(file); assert.equal(dto.coverage, 'limited'); assert.equal(dto.predecessors[0].invocationCount, 0);
  }
  assert.equal(observe(winFile.replace('D:', 'C:')).predecessors[0].invocationCount, 0);
});
test('an ambiguous resource cannot be credited as a local file read', () => {
  const dto = parse(pair({ path: canonical, url: 'https://example.invalid' }));
  assert.equal(dto.coverage, 'limited');
  assert.equal(dto.predecessors[0].exactMatchCount, 0);
  quiet(dto);
});
test('a cycle in the active branch invalidates provisional matches', () => {
  const entries = pair();
  entries[0].parentId = 'b';
  const dto = parse(entries);
  assert.equal(dto.coverage, 'unavailable'); assert.equal(dto.predecessors[0].exactMatchCount, 0); quiet(dto);
});
test('empty returned active branch means not observed here, not never read', () => {
  const dto = parse([], null); assert.equal(dto.coverage, 'complete'); assert.equal(dto.predecessors[0].invocationCount, 0); quiet(dto);
});
test('two results for one read cannot prove which bytes were returned', () => {
  const entries = pair();
  entries.push(message('c', 'b', result()));
  const dto = parse(entries, 'c');
  assert.equal(dto.coverage, 'limited'); assert.equal(dto.predecessors[0].exactMatchCount, 0); assert.ok(dto.predecessors[0].ambiguousCount > 0); quiet(dto);
});
test('a failed call cannot establish a successful read even if the text matches', () => {
  const entries = pair();
  entries[1].message.isError = true;
  const dto = parse(entries); assert.equal(dto.predecessors[0].successfulResultCount, 0); assert.equal(dto.predecessors[0].exactMatchCount, 0); quiet(dto);
});
test('truncation is recorded independently of whether the bytes match', () => {
  const entries = pair(); delete entries[1].message.details;
  const absent = parse(entries); assert.equal(absent.coverage, 'complete'); assert.deepEqual(absent.reasons, []); assert.equal(absent.predecessors[0].exactMatchCount, 1); assert.deepEqual(absent.predecessors[0].firstExactMatch.truncation, { known: false });
  entries[1].message.details = { truncation: { truncated: true, truncatedBy: 'bytes', outputBytes: 8, totalBytes: 99, SECRET: 'hidden' } };
  const explicit = parse(entries); assert.equal(explicit.predecessors[0].exactMatchCount, 1); assert.equal(explicit.predecessors[0].firstExactMatch.truncation.truncated, true); quiet(explicit);
});
test('an oversized result is excluded from evidence', () => {
  const over = parse(pair(undefined, 'x'.repeat(L.resultBytes + 1))); assert.ok(over.reasons.includes('RESULT_TEXT_LIMIT')); assert.equal(over.predecessors[0].exactMatchCount, 0);
});
test('large reviews retain observed counts when details exceed the response budget', () => {
  const preds = [], paths = [], entries = []; let parent = null;
  for (let i = 0; i < 128; i++) {
    const factId = i.toString(16).padStart(16, '0'), file = '/facts/' + factId + '.md'; preds.push({ factId, expectedSHA: sha256('x') }); paths.push(file);
    const a = 'a' + i + '-'.repeat(245), b = 'b' + i + '-'.repeat(245), c = 'c' + i + '-'.repeat(245);
    entries.push(message(a, parent, { role: 'assistant', content: [call(c, { path: file, offset: 1, limit: 1 })] }), message(b, a, result(c, 'x'))); parent = b;
  }
  const dto = parse(entries, parent, preds, paths); quiet(dto); assert.equal(dto.predecessors.length, 128);
  assert.ok(dto.reasons.includes('OUTPUT_LIMIT')); assert.ok(dto.predecessors.every(p => p.exactMatchCount === 1 && p.firstExactMatch === null));
});
