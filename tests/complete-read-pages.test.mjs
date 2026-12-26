import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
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

test('G16 a reference cursor expires when the mount, source task or reader changes', async t => {
  const current = 'project-own';
  const mounts = [{ projectId: source, label: 'Source A', attachedAt: 42 }];
  let taskId = 'task-a';
  const store = {
    async readJson(name) {
      const projectId = name.split('/')[2];
      return { projectId, schemaVersion: 2, collaboration: 'objective', state: 'ready',
        ...(projectId === current ? { referenceProjects: mounts } : { taskId }) };
    },
    async read(name) {
      assert.equal(name, `context/projects/${source}/main/PROBLEM.md`);
      return Buffer.from(data);
    },
  };
  const reader = createProjectReferenceReader({ store, resolveMounted: () => mounts });
  t.after(() => reader.dispose());
  const read = (cursor, session = 'iris') => reader.readObjective(current,
    { action: 'problem', reference: source, ...(cursor && { cursor }) },
    { subject: ['main', session], recheck: () => true });
  const first = await collect(read);
  assert.equal(first.readOnlyReference, true);
  assert.equal(first.referenceProjectId, source);
  await assert.rejects(read(first.nextCursor, 'rowan'), { code: 'READ_POSITION_INVALID' });
  taskId = 'task-b';
  await assert.rejects(read(first.nextCursor), { code: 'READ_POSITION_INVALID' });
  taskId = 'task-a';
  mounts[0].attachedAt++;
  await assert.rejects(read(first.nextCursor), { code: 'READ_POSITION_INVALID' });
  mounts.pop();
  await assert.rejects(read(first.nextCursor), { code: 'PROJECT_REFERENCE_NOT_MOUNTED' });
});

test('G16 paper project documents and completion IDs share the final cursor budget', async t => {
  const { store, handlers, ctx } = await paperFixture(t);
  const ids = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(16, '0'));
  const completion = { at: 12345, factIds: ids };
  const narrative = 'The project has a complete proof.';
  await store.write(`research/main-controls/${source}.json`, JSON.stringify({ state: 'completed', completion }), true);
  await store.write(`research/projects/${source}/RESEARCH_NARRATIVE.md`, narrative, true);
  for (const size of [31780, 32000]) {
    const problem = 'P'.repeat(size);
    await store.write(`context/projects/${source}/main/PROBLEM.md`, problem, true);
    const facts = [], records = [];
    let cursor, body = '', notes = '';
    do {
      const page = await handlers.paper_source_memory({ action: 'project_docs', cursor }, ctx);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32768);
      assert.equal(page.authority, 'non-canonical-memory');
      facts.push(...page.completionFactIds);
      if (page.completion) records.push(page.completion);
      body += page.problem ?? (page.fragment?.group === 'problem' ? page.fragment.text : '');
      notes += page.researchNarrative ?? '';
      assert.notEqual(page.nextCursor, cursor);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(facts, ids);
    assert.deepEqual(records, [completion]);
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

async function paperFixture(t) {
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
  return { store: createContextStore(dataDir), paperStore, handlers, bindings, ctx };
}

test('G16 paper reads verify the current binding, file version and source before every continuation', async t => {
  const { store, paperStore, handlers, bindings, ctx } = await paperFixture(t);
  const proof = await collect(cursor => handlers.paper_source_graph({ action: 'get', factId: fid, cursor }, ctx));
  assert.equal(proof.fragment.fields.fact_id, fid);
  await assert.rejects(handlers.paper_source_graph({ action: 'get', factId: id, cursor: proof.nextCursor }, ctx),
    { code: 'READ_POSITION_INVALID' });
  const notes = `research/projects/${source}/objectives/project.md`;
  await store.write(notes, data, true);
  const memory = cursor => handlers.paper_source_memory({ action: 'project_docs', cursor }, ctx);
  const docs = await collect(memory);
  assert.equal(docs.fragment.group, 'projectNotes');
  await store.write(notes, data + ' changed', true);
  await assert.rejects(memory(docs.nextCursor), { code: 'READ_POSITION_INVALID' });
  const first = await collect(cursor => handlers.paper_file({ action: 'read', path: file, cursor }, ctx));
  await paperStore.writeText(paperId, file, data + ' changed');
  await assert.rejects(handlers.paper_file({ action: 'read', path: file, cursor: first.nextCursor }, ctx),
    { code: 'READ_POSITION_INVALID' });
  bindings.unregister(ctx.sessionPath);
  await assert.rejects(handlers.paper_source_graph({ action: 'get', factId: fid, cursor: proof.nextCursor }, ctx),
    { code: 'PAPER_CALLER_UNBOUND' });
});
