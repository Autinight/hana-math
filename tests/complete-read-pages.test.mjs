import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { buildPaperToolDefinitions, createPaperBindings, createPaperToolHandlers } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createProjectReferenceReader } from '../packages/hana-math/project-references.mjs';
import { readPages } from '../packages/hana-math/read-pages.mjs';

const fid = 'a'.repeat(16), id = 'b'.repeat(16);
const source = 'project-reference', paperId = 'paper-bound';
const data = 'START\n' + 'Σ\\alpha "test"\r\n'.repeat(3300) + 'HYPOTHESIS\u2028β\n' + 'a'.repeat(42000) + 'END';
const file = 'versions/v1/manuscript/main.tex';
const readCore = async (pid, op) => {
  assert.equal(pid, source);
  if (op === 'fact_get') return { fact_id: fid, predecessors: [], markdown: data };
  if (op === 'gm_get') return { entry: { id, evidence: data, claim: 'observation' } };
  if (op === 'gm_recent') return { entries: [] };
  throw new Error('unsupported fixture read');
};
async function collect(read) {
  let cursor = null, version, text = '', first;
  do {
    const page = await read(cursor);
    if (!first) { first = page; version = page.readVersion; }
    assert.equal(page.readVersion, version);
    assert.equal(page.complete, false);
    assert.equal(page.hasMore, !!page.nextCursor);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32768);
    if (page.fragment) {
      assert.equal(page.fragment.start, [...text].length);
      text += page.fragment.text;
    }
    assert.notEqual(cursor, page.nextCursor);
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(text, data);
  return first;
}

test('G16 wrapped Core fragment keeps original offsets and version across outer and inner pages', async () => {
  const chars = [...data], cursor = 'p0_31000_' + 'a'.repeat(64);
  const page = (start, end, next) => ({
    version: '1'.repeat(64), complete: false, hasMore: !!next, nextCursor: next,
    referenceProjectId: source, warning: 'read only'.repeat(60),
    fragment: { field: 'claim', group: 'entry', encoding: 'text', start, end, total: chars.length,
      text: chars.slice(start, end).join(''), hasMore: !!next },
  });
  const split = i => i ? page(31000, chars.length, null) : page(0, 31000, cursor);
  await collect(c => readPages(['mount', source], { cursor: c, id }, inner => split(inner)));
});

test('G16 G37 source documents distinguish empty, partial and unavailable subgoals and survive unrelated failures', async () => {
  const mounts = [{ projectId: source, label: 'Source A', attachedAt: 42 }];
  let goals = { subgoals: [], counts: { total: 0 } };
  const store = {
    async read(name) {
      if (name.endsWith('/PROBLEM.md')) return Buffer.from('Problem statement');
      if (name.endsWith('/RESEARCH_NARRATIVE.md')) return Buffer.from(data);
      throw Object.assign(new Error(), { code: 'ENOENT' });
    },
    async readJson() { return {}; },
  };
  const reader = createProjectReferenceReader({ store, resolveMounted: () => mounts,
    readCore: (pid, op) => {
      if (op !== 'subgoal_list') return readCore(pid, op);
      if (!goals) throw new Error('SECRET unavailable path');
      return goals;
    } });
  const read = (args, subject = 'iris') => reader.read('project-own', args, { subject });
  for (const [selected, status] of [[goals, 'complete'], [null, 'unavailable'],
    [{ subgoals: [{ subgoalId: 'sg-a' }], counts: { total: 3 }, truncated: true }, 'partial']]) {
    goals = selected;
    const docs = await read({ action: 'docs', projectId: 'source a' });
    assert.equal(docs.subgoalStatus, status);
    assert.equal(docs.partial, status !== 'complete');
    assert.deepEqual(docs.subgoals, goals?.subgoals ?? null);
    assert.deepEqual(docs.subgoalCounts, goals?.counts ?? null);
    assert.equal(docs.referenceProjectId, source);
    assert.doesNotMatch(JSON.stringify(docs), /SECRET/);
    let page = docs, problem = '', body = '';
    while (true) {
      if (page.problemMd) problem = page.problemMd;
      if (page.fragment?.group === 'researchNarrativeMd') body += page.fragment.text;
      if (!page.hasMore) break;
      page = await read({ action: 'docs', projectId: source, cursor: page.nextCursor });
    }
    assert.equal(problem, 'Problem statement');
    assert.equal(body, data);
  }
  const fact = { action: 'fact_get', factId: fid };
  const start = await collect(cursor => read({ ...fact, cursor }));
  assert.equal(start.fragment.fields.fact_id, fid);
  await collect(cursor => read({ action: 'gm_get', id, cursor }));
  await assert.rejects(read({ ...fact, cursor: start.nextCursor }, 'rowan'), { code: 'READ_POSITION_INVALID' });
  await assert.rejects(read({ ...fact, factId: id, cursor: start.nextCursor }), { code: 'READ_POSITION_INVALID' });
  mounts.push({ projectId: 'project-two', label: 'SOURCE A' });
  await assert.rejects(read({ ...fact, projectId: 'Source A' }), { code: 'PROJECT_REFERENCE_AMBIGUOUS' });
  mounts.pop();
  mounts[0].attachedAt++;
  await assert.rejects(read({ ...fact, cursor: start.nextCursor }), { code: 'READ_POSITION_INVALID' });
  mounts.pop();
  await assert.rejects(read({ ...fact, cursor: start.nextCursor }), { code: 'PROJECT_REFERENCE_NONE' });
  await reader.dispose();
});

test('G16 reference text and row metadata share the final cursor budget', async t => {
  let problem;
  const narrative = 'The project includes one active subgoal.';
  const goal = { subgoalId: 'sg-a', title: 'T'.repeat(100), descriptionPreview: 'D'.repeat(300), status: 'active' };
  const reader = createProjectReferenceReader({
    store: {
      async read(name) { return Buffer.from(name.endsWith('/PROBLEM.md') ? problem : narrative); },
      async readJson() { return {}; },
    },
    resolveMounted: () => [{ projectId: source, label: 'Source', attachedAt: 42 }],
    readCore: () => ({ subgoals: [goal], counts: { total: 1 } }),
  });
  t.after(() => reader.dispose());
  for (const size of [31780, 32000]) {
    problem = 'P'.repeat(size);
    const goals = [];
    let cursor, body = '', notes = '';
    do {
      const page = await reader.read('project-own', { action: 'docs', projectId: source, cursor });
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32768);
      goals.push(...page.subgoals);
      body += page.problemMd ?? (page.fragment?.group === 'problemMd' ? page.fragment.text : '');
      notes += page.researchNarrativeMd ?? '';
      assert.notEqual(page.nextCursor, cursor);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(goals, [goal]);
    assert.equal(body, problem);
    assert.equal(notes, narrative);
  }
});

test('G16 variable fields leave room for inline metadata on a long row', async () => {
  const caption = 'A'.repeat(20 * 1024), note = 'B'.repeat(14 * 1024);
  const raw = { caption, entries: [{ text: data, note }] };
  let cursor, text = '', heading = '', metadata;
  do {
    const page = await readPages('doc', { cursor }, () => raw);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32768);
    heading += page.caption ?? '';
    if (page.fragment) {
      assert.equal(page.fragment.start, [...text].length);
      text += page.fragment.text;
      metadata ??= page.fragment.fields;
    }
    assert.notEqual(page.nextCursor, cursor);
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(text, data);
  assert.deepEqual(metadata, { note });
  assert.equal(heading, caption);
});

test('B13 public source inspection preserves all terminal previews and candidate IDs across envelopes', async () => {
  const terminalFacts = Array.from({ length: 32 }, (_, i) => ({
    factId: String(i).padStart(16, '0'), statementPreview: '\\mu\\nu\\xi'.repeat(70), statementPreviewTruncated: true,
  }));
  const suggestedHeadlineFactIds = terminalFacts.map(f => f.factId);
  const result = { projectId: source, problemPreview: '曲面'.repeat(950), terminalFacts, suggestedHeadlineFactIds };
  const paperService = { invoke: async () => result };
  const tool = buildPaperToolDefinitions({ paperService }).find(t => t.name === 'math_paper');
  const pages = [];
  let cursor;
  do {
    const response = await tool.execute({ action: 'inspect_source', projectId: source, cursor }, { sessionPath: '/synthetic/user' });
    const text = response.content[0].text;
    assert.ok(!response.isError, text);
    assert.ok(Buffer.byteLength(text) <= 32768);
    const page = JSON.parse(text);
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(pages.flatMap(page => page.terminalFacts), terminalFacts);
  assert.deepEqual(pages.flatMap(page => page.suggestedHeadlineFactIds), suggestedHeadlineFactIds);
});

test('G16 paper reads verify the current binding, file version and source before every continuation', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'hana-source-'));
  t.after(() => rm(dataDir, { force: true, recursive: true }));
  const paperStore = createPaperStore({ dataDir });
  const sources = [{ projectId: source, headlineFactIds: [fid] }];
  await paperStore.createPaper({ paperId, title: 'Readback', sources });
  await paperStore.writeText(paperId, file, data);
  const ctx = { sessionPath: '/synthetic/editor' };
  const bindings = createPaperBindings();
  bindings.register({ ...ctx, sessionId: 'editor', paperId, roleId: 'paper-editor', activeVersion: 'v1' });
  const readQuery = createProjectReadQuery({ dataDir, readCore });
  t.after(() => readQuery.dispose());
  const handlers = createPaperToolHandlers({ paperStore, bindings, readQuery });
  const proof = await collect(cursor => handlers.paper_source_graph({ action: 'get', factId: fid, cursor }, ctx));
  assert.equal(proof.fragment.fields.fact_id, fid);
  await collect(cursor => handlers.paper_source_memory({ action: 'gm_get', id, cursor }, ctx));
  const first = await collect(cursor => handlers.paper_file({ action: 'read', path: file, cursor }, ctx));
  await paperStore.writeText(paperId, file, data + ' changed');
  await assert.rejects(handlers.paper_file({ action: 'read', path: file, cursor: first.nextCursor }, ctx),
    { code: 'READ_POSITION_INVALID' });
  bindings.unregister(ctx.sessionPath);
  await assert.rejects(handlers.paper_source_graph({ action: 'get', factId: fid, cursor: proof.nextCursor }, ctx),
    { code: 'PAPER_CALLER_UNBOUND' });
});
