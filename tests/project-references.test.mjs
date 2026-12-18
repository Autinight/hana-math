// Tests for read-only reference project mounting (create.referenceProjects, mid-project
// attach_reference / detach_reference) and math_reference_read for Main and Workers
// (strictly isolated from Verifier and unmounted projects).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fixtureFactPage } from './fact-page-fixture.mjs';
import { fixture } from './helpers/project-service-fixture.mjs';
import {
  MAX_PROJECT_REFERENCES,
  REFERENCE_READ_TOOL,
  REFERENCE_GRAPH_AUTHORITY,
  REFERENCE_MEMORY_AUTHORITY,
  normalizeReferenceProjects,
  mergeReferenceProjects,
  detachReferenceProjects,
  validateReferenceReadInput,
  createProjectReferenceReader,
} from '../packages/hana-math/project-references.mjs';
import { RESEARCH_ROLE_TOOLS } from '../packages/hana-math/research-bindings.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';

const F1 = '1111111111111111';
const F2 = '2222222222222222';
const GM1 = 'aaaaaaaaaaaaaaaa';

const ASSISTANT_B = Object.freeze({
  callToken: 'assistant-b-ref-token',
  sessionId: 'assistant-b-ref-session',
  sessionPath: '/fixture/assistant-b-ref.jsonl',
});

test('project-references validation, merging and detaching', () => {
  const norm = normalizeReferenceProjects([
    { projectId: 'project-3d', label: '3D Proof', note: 'Use vector field construction' },
  ]);
  assert.equal(norm.length, 1);
  assert.equal(norm[0].projectId, 'project-3d');
  assert.equal(norm[0].label, '3D Proof');
  assert.equal(norm[0].note, 'Use vector field construction');

  // Self-reference and duplicates rejected
  assert.throws(() => normalizeReferenceProjects([{ projectId: 'project-self' }], { selfProjectId: 'project-self' }),
    { code: 'PROJECT_INVALID_INPUT' });
  assert.throws(() => normalizeReferenceProjects([{ projectId: 'project-a' }, { projectId: 'project-a' }]),
    { code: 'PROJECT_INVALID_INPUT' });

  // Merge updates existing note idempotently and adds new project
  const merged = mergeReferenceProjects(norm, [
    { projectId: 'project-3d', note: 'Updated guidance note' },
    { projectId: 'project-2d', label: '2D Baseline' },
  ], { selfProjectId: 'project-4d' });
  assert.deepEqual(merged.addedProjectIds, ['project-2d']);
  assert.deepEqual(merged.updatedProjectIds, ['project-3d']);
  assert.equal(merged.referenceProjects.length, 2);
  assert.equal(merged.referenceProjects.find(r => r.projectId === 'project-3d').note, 'Updated guidance note');

  // Cap enforced
  const many = Array.from({ length: MAX_PROJECT_REFERENCES }, (_, i) => ({ projectId: `project-ref-${i}` }));
  assert.throws(() => mergeReferenceProjects(many, [{ projectId: 'project-overflow' }]),
    { code: 'PROJECT_REFERENCE_LIMIT_EXCEEDED' });

  // Detach removes cleanly
  const detached = detachReferenceProjects(merged.referenceProjects, ['project-2d']);
  assert.deepEqual(detached.removedProjectIds, ['project-2d']);
  assert.deepEqual(detached.referenceProjects.map(r => r.projectId), ['project-3d']);

  // Input validation rejects unknown fields & malformed IDs
  assert.throws(() => validateReferenceReadInput({ action: 'fact_get', factId: 'not-hex' }),
    { code: 'RESEARCH_TOOL_INVALID_INPUT' });
  assert.throws(() => validateReferenceReadInput({ action: 'list', extra: true }),
    { code: 'RESEARCH_TOOL_INVALID_INPUT' });
});

test('math_reference_read enforces mounted whitelist, read-only authority tags, and single/multi-project selection', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-proj-ref-reader-'));
  try {
    // Seed two existing reference projects + one unmounted secret project
    for (const [pid, title, narrative] of [
      ['project-3d', '# 3D Fraser-Schoen Proof\n', '# Research Narrative: project-3d\n\nVector field flux proof.\n'],
      ['project-2d', '# 2D Conformal Bound\n', null],
      ['project-unmounted', '# Secret Unmounted Project\n', null],
    ]) {
      await fs.mkdir(path.join(dataDir, `research/projects/${pid}`), { recursive: true });
      await fs.mkdir(path.join(dataDir, `context/projects/${pid}/main`), { recursive: true });
      await fs.mkdir(path.join(dataDir, `context/projects/${pid}/shared/fact_graph`), { recursive: true });
      await fs.writeFile(path.join(dataDir, `research/projects/${pid}/project.json`), JSON.stringify({ projectId: pid, state: 'ready' }));
      await fs.writeFile(path.join(dataDir, `context/projects/${pid}/main/PROBLEM.md`), title);
      if (narrative) {
        await fs.writeFile(path.join(dataDir, `research/projects/${pid}/RESEARCH_NARRATIVE.md`), narrative);
      }
      await fs.writeFile(path.join(dataDir, `context/projects/${pid}/shared/fact_graph/glossary.json`), JSON.stringify({ X: 'vector field' }));
    }

    // Current project starts with 1 mounted reference (project-3d)
    let mounted = [{ projectId: 'project-3d', label: '3D Proof', note: 'Check Lemma 2 construction', attachedAt: 1700000000000 }];

    const reader = createProjectReferenceReader({
      dataDir,
      resolveMounted: async () => mounted,
      readCore: async (pid, op, args) => {
        if (op === 'fact_list_page') {
          mounted = mergeReferenceProjects(mounted, [{ projectId: pid }]).referenceProjects;
          return fixtureFactPage([{ fact_id: F1, predecessors: [] }, { fact_id: F2, predecessors: [F1] }], args, pid);
        }
        if (op === 'fact_get') {
          return { fact_id: args.fact_id, predecessors: [], markdown: `## Statement\nVerified fact in ${pid}.\n` };
        }
        if (op === 'fact_search') {
          return { results: [{ fact_id: F1, score: 1.5, statement: `Matched in ${pid}` }] };
        }
        if (op === 'gm_recent') {
          return { entries: [{ id: GM1, kind: 'obstacle', claim_preview: `Pitfall in ${pid}` }] };
        }
        if (op === 'gm_get') {
          return { id: args.id, kind: 'obstacle', claim: `Detailed pitfall in ${pid}`, evidence: 'Failed near boundary.' };
        }
        if (op === 'subgoal_list') return { subgoals: [] };
        throw new Error(`unexpected op ${op}`);
      },
    });

    // 1. list returns enriched metadata + read-only warning
    const listed = await reader.read('project-4d', { action: 'list' });
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 1);
    assert.equal(listed.readOnlyReference, true);
    assert.equal(listed.referenceProjects[0].projectId, 'project-3d');
    assert.equal(listed.referenceProjects[0].hasResearchNarrative, true);
    assert.equal(listed.referenceProjects[0].totalFacts, 2);
    assert.match(listed.referenceProjects[0].problemPreview, /3D Fraser-Schoen/);

    // 2. Single mounted reference allows omitting projectId
    const docs = await reader.read('project-4d', { action: 'docs' });
    assert.equal(docs.referenceProjectId, 'project-3d');
    assert.equal(docs.authority, REFERENCE_MEMORY_AUTHORITY);
    assert.match(docs.problemMd, /3D Fraser-Schoen/);
    assert.match(docs.researchNarrativeMd, /Vector field flux proof/);
    assert.equal(docs.glossary.X, 'vector field');

    const fact = await reader.read('project-4d', { action: 'fact_get', factId: F1 });
    assert.equal(fact.authority, REFERENCE_GRAPH_AUTHORITY);
    assert.equal(fact.readOnlyReference, true);
    assert.match(fact.warning, /never cite these fact_ids/i);
    assert.match(fact.fact.markdown, /Verified fact in project-3d/);

    const gm = await reader.read('project-4d', { action: 'gm_get', id: GM1 });
    assert.equal(gm.authority, REFERENCE_MEMORY_AUTHORITY);
    assert.match(gm.entry.claim, /Detailed pitfall in project-3d/);

    // 3. Unmounted project is strictly refused
    await assert.rejects(
      () => reader.read('project-4d', { action: 'docs', projectId: 'project-unmounted' }),
      { code: 'PROJECT_REFERENCE_NOT_MOUNTED' },
    );

    // 4. Mid-flight attach of a second project requires explicit projectId
    mounted = [...mounted, { projectId: 'project-2d', label: '2D Bound', attachedAt: 1700000001000 }];
    await assert.rejects(
      () => reader.read('project-4d', { action: 'docs' }),
      { code: 'PROJECT_REFERENCE_AMBIGUOUS' },
    );
    const docs2d = await reader.read('project-4d', { action: 'docs', projectId: 'project-2d' });
    assert.equal(docs2d.referenceProjectId, 'project-2d');
    // Label auto-resolves to the uniquely matching mounted projectId (case-insensitive)
    const docsByLabel = await reader.read('project-4d', { action: 'docs', projectId: '3d proof' });
    assert.equal(docsByLabel.referenceProjectId, 'project-3d');
    const docsByLabelKey = await reader.read('project-4d', { action: 'docs', label: '2D Bound' });
    assert.equal(docsByLabelKey.referenceProjectId, 'project-2d');
    mounted[0].label = 'project-2d';
    assert.equal((await reader.read('project-4d', { action: 'docs', projectId: 'project-2d' })).referenceProjectId, 'project-2d');
    await assert.rejects(
      () => reader.read('project-4d', { action: 'docs', projectId: 'Unknown Label' }),
      { code: 'PROJECT_REFERENCE_NOT_MOUNTED' },
    );
    assert.match(docs2d.problemMd, /2D Conformal Bound/);

    // 5. Detaching all references blocks subsequent queries with PROJECT_REFERENCE_NONE
    mounted = [];
    await assert.rejects(
      () => reader.read('project-4d', { action: 'fact_graph_map' }),
      { code: 'PROJECT_REFERENCE_NONE' },
    );

    // 6. Verifier never has math_reference_read in RESEARCH_ROLE_TOOLS
    assert.ok(RESEARCH_ROLE_TOOLS.main.includes(REFERENCE_READ_TOOL));
    assert.ok(RESEARCH_ROLE_TOOLS.worker.includes(REFERENCE_READ_TOOL));
    assert.equal(RESEARCH_ROLE_TOOLS.verifier.includes(REFERENCE_READ_TOOL), false);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('project-service supports create.referenceProjects, mid-project attach_reference & detach_reference from any external assistant, and Main math_reference_read', async t => {
  const f = await fixture(t, { workerPolicy: { maxRounds: 4 } });

  // Create reference project A first
  const refA = await f.create({ problem: '3D geometric bound reference project', startGoal: false });
  const refB = await f.create({ problem: '2D conformal comparison reference project', startGoal: false });

  // Creating with a nonexistent reference project fails before creating project
  await assert.rejects(
    () => f.service.create({
      problem: '4D problem with bogus ref',
      referenceProjects: [{ projectId: 'project-does-not-exist' }],
      startGoal: false,
    }, ASSISTANT_B),
    { code: 'PROJECT_REFERENCE_NOT_FOUND' },
  );

  // Create target project with refA mounted at create time (startGoal: true sends kickoff to Main)
  const target = await f.create({
    problem: '4D extension using 3D construction as reference',
    referenceProjects: [{ projectId: refA.projectId, label: '3D Proof', note: 'Inspect vector field construction' }],
    startGoal: true,
  });

  // status surfaces mounted referenceProjects
  const stBefore = await f.service.status(target.projectId, ASSISTANT_B);
  assert.equal(stBefore.referenceProjects.length, 1);
  assert.equal(stBefore.referenceProjects[0].projectId, refA.projectId);
  assert.equal(stBefore.referenceProjects[0].label, '3D Proof');

  // Main kickoff prompt included the mounted reference summary
  assert.ok(f.calls.sends.some(msg => msg.sessionId === stBefore.main.sessionId && msg.text.includes(`Read-only reference ${refA.projectId} · 3D Proof · Inspect vector field construction`)));

  // Bound Main can call math_reference_read(list) and math_reference_read(docs)
  const mainCtx = { sessionPath: stBefore.main.sessionPath, callToken: 'main-ref-tok' };
  const mainList = await f.service.invoke(REFERENCE_READ_TOOL, { action: 'list' }, mainCtx);
  assert.equal(mainList.ok, true);
  assert.equal(mainList.count, 1);
  assert.equal(mainList.referenceProjects[0].projectId, refA.projectId);

  const mainDocs = await f.service.invoke(REFERENCE_READ_TOOL, { action: 'docs' }, mainCtx);
  assert.equal(mainDocs.referenceProjectId, refA.projectId);
  assert.match(mainDocs.problemMd, /3D geometric bound reference project/);

  // Mid-project attach_reference from another external assistant mounts refB and updates refA's note
  const attached = await f.service.attachReference({
    projectId: target.projectId,
    referenceProjects: [
      { projectId: refA.projectId, note: 'Focus on boundary flux lemma' },
      { projectId: refB.projectId, label: 'L²/L¹' },
    ],
  }, ASSISTANT_B);
  assert.deepEqual(attached.addedProjectIds, [refB.projectId]);
  assert.deepEqual(attached.updatedProjectIds, [refA.projectId]);
  assert.equal(attached.referenceProjects.length, 2);

  // Self-attach is rejected
  await assert.rejects(
    () => f.service.attachReference({
      projectId: target.projectId,
      referenceProjects: [{ projectId: target.projectId }],
    }, ASSISTANT_B),
    { code: 'PROJECT_INVALID_INPUT' },
  );

  // Main immediately sees refB without restarting
  const mainDocsB = await f.service.invoke(REFERENCE_READ_TOOL, { action: 'docs', projectId: 'L²/L¹' }, mainCtx);
  assert.equal(mainDocsB.referenceProjectId, refB.projectId);
  assert.match(mainDocsB.problemMd, /2D conformal comparison reference project/);

  // Mid-project detach_reference removes refB and immediately revokes Main access to refB
  const detached = await f.service.detachReference({
    projectId: target.projectId,
    referenceProjectIds: [refB.projectId],
  }, ASSISTANT_B);
  assert.deepEqual(detached.removedProjectIds, [refB.projectId]);
  assert.deepEqual(detached.referenceProjects.map(r => r.projectId), [refA.projectId]);

  await assert.rejects(
    () => f.service.invoke(REFERENCE_READ_TOOL, { action: 'docs', projectId: refB.projectId }, mainCtx),
    { code: 'PROJECT_REFERENCE_NOT_MOUNTED' },
  );

  // Concurrent attachReference and concurrent detachReference must not drop updates or resurrect removed refs.
  const refC = await f.create({ problem: '1D toy model reference project', startGoal: false });
  const [attB, attC] = await Promise.all([
    f.service.attachReference({ projectId: target.projectId, referenceProjects: [{ projectId: refB.projectId, label: 'B' }] }, ASSISTANT_B),
    f.service.attachReference({ projectId: target.projectId, referenceProjects: [{ projectId: refC.projectId, label: 'C' }] }, ASSISTANT_B),
  ]);
  assert.deepEqual(attB.addedProjectIds, [refB.projectId]);
  assert.deepEqual(attC.addedProjectIds, [refC.projectId]);
  const stAfterAttach = await f.service.status(target.projectId, ASSISTANT_B);
  assert.deepEqual(stAfterAttach.referenceProjects.map(r => r.projectId).sort(), [refA.projectId, refB.projectId, refC.projectId].sort());
  const diskAfterAttach = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', target.projectId, 'project.json'), 'utf8'));
  assert.deepEqual(diskAfterAttach.referenceProjects, stAfterAttach.referenceProjects);

  const [detB, detC] = await Promise.all([
    f.service.detachReference({ projectId: target.projectId, referenceProjectIds: [refB.projectId] }, ASSISTANT_B),
    f.service.detachReference({ projectId: target.projectId, referenceProjectIds: [refC.projectId] }, ASSISTANT_B),
  ]);
  assert.deepEqual(detB.removedProjectIds, [refB.projectId]);
  assert.deepEqual(detC.removedProjectIds, [refC.projectId]);
  const stAfterDetach = await f.service.status(target.projectId, ASSISTANT_B);
  assert.deepEqual(stAfterDetach.referenceProjects.map(r => r.projectId), [refA.projectId]);
  // Non-write validation rejection must not poison p.writes / dispose().
  const extras = [];
  for (let i = 0; i < 8; i++) extras.push((await f.create({ problem: `Extra ref ${i}`, startGoal: false })).projectId);
  await assert.rejects(
    () => f.service.attachReference({ projectId: target.projectId, referenceProjects: extras.map(projectId => ({ projectId })) }, ASSISTANT_B),
    { code: 'PROJECT_REFERENCE_LIMIT_EXCEEDED' },
  );
  const disposed = await f.service.dispose();
  assert.deepEqual(disposed.errors, []);
});

test('math_reference_read normalizes aliases, resumes by full ID and reports how to resolve ambiguous mounts', async t => {
  // 1. Null optional stripping + snake_case aliases + gm_search limit / fact_get id
  const normGmSearch = validateReferenceReadInput({
    action: 'gm_search',
    project_id: 'project-3d',
    query: 'Mayer',
    limit: 10,
    limitPerKind: null,
    kinds: null,
    include_verified: true,
    include_folded: false,
    factId: null,
  });
  assert.deepEqual(normGmSearch, {
    action: 'gm_search',
    projectId: 'project-3d',
    query: 'Mayer',
    limitPerKind: 10,
    includeVerified: true,
    includeFolded: false,
  });

  const normFactGet = validateReferenceReadInput({
    action: 'fact_get',
    fact_id: F1,
    projectId: null,
  });
  assert.deepEqual(normFactGet, { action: 'fact_get', factId: F1 });

  const normFactGetById = validateReferenceReadInput({
    action: 'fact_get',
    id: F2,
  });
  assert.deepEqual(normFactGetById, { action: 'fact_get', factId: F2 });

  const normMap = validateReferenceReadInput({
    action: 'fact_graph_map',
    include_solved_subgoals: true,
    query: null,
  });
  assert.deepEqual(normMap, { action: 'fact_graph_map', includeSolvedSubgoals: true });

  const normList = validateReferenceReadInput({
    action: 'list',
    projectId: null,
    query: null,
  });
  assert.deepEqual(normList, { action: 'list' });

  // 2. End-to-end registerMathResearch tool wrapper returns actionable hints (not generic fallback)
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-ref-tool-hint-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const registered = new Map();
  const invoked = [];
  let mounted = normalizeReferenceProjects([
    { projectId: 'project-3d', label: 'L²/L¹' },
    { projectId: 'project-2d', label: '2D Bound' },
  ]);
  const sources = [];
  const reader = createProjectReferenceReader({
    dataDir,
    resolveMounted: () => mounted,
    readCore: (pid, op) => {
      sources.push(pid);
      if (op === 'gm_get') return { id: GM1, claim: 'x'.repeat(40000) };
      return { results: [] };
    },
  });
  t.after(() => reader.dispose());
  const fakeSdk = {
    dataDir,
    tools: {
      register: async (def) => {
        registered.set(def.name, def);
        return () => registered.delete(def.name);
      },
    },
  };
  const fakeResearch = {
    run: async () => ({}),
    status: async () => ({}),
    setupStatus: async () => ({}),
    setToolMode: async () => ({}),
    result: async () => ({}),
    stop: async () => ({}),
    invoke: async (name, args) => { invoked.push({ name, args }); return reader.read('project-4d', args); },
    recordSubmissionInputRejection: async () => {},
  };
  const reg = await registerMathResearch(fakeSdk, fakeResearch);
  t.after(() => reg.dispose());

  const refTool = registered.get(REFERENCE_READ_TOOL);
  assert.ok(refTool, 'math_reference_read should be registered');
  const ctx = { sessionPath: '/fixture/main.jsonl', callToken: 'tok-ref-1' };

  // Valid snake_case + null call succeeds and forwards normalized camelCase args
  const okReply = await refTool.execute({
    action: 'gm_search',
    project_id: 'project-3d',
    query: 'Mayer',
    limit_per_kind: 5,
    include_verified: true,
    kinds: null,
    context: ctx,
  });
  assert.equal(okReply.isError, false);
  assert.deepEqual(invoked[0], {
    name: REFERENCE_READ_TOOL,
    args: {
      action: 'gm_search',
      projectId: 'project-3d',
      query: 'Mayer',
      limitPerKind: 5,
      includeVerified: true,
    },
  });

  const note = { action: 'gm_get', id: GM1, context: ctx };
  const first = await refTool.execute({ ...note, projectId: 'L²/L¹' });
  assert.equal(first.details.referenceProjectId, 'project-3d');
  assert.equal(first.details.hasMore, true);
  mounted = mergeReferenceProjects(mounted, [{ projectId: 'project-3d', label: '2d bound', note: 'Updated' }]).referenceProjects;
  const last = await refTool.execute({ ...note, projectId: first.details.referenceProjectId, cursor: first.details.nextCursor });
  assert.equal(last.details.referenceProjectId, 'project-3d');
  assert.equal(first.details.fragment.text + last.details.fragment.text, 'x'.repeat(40000));

  sources.length = 0;
  for (const projectId of [null, '2D Bound']) {
    const { error } = (await refTool.execute({ ...note, projectId })).details;
    assert.equal(error.code, 'PROJECT_REFERENCE_AMBIGUOUS');
    assert.equal(error.category, 'invalid_input');
    assert.match(error.message, /full project ID/);
    assert.equal(error.recovery.action, 'list');
  }
  const unmounted = await refTool.execute({ ...note, projectId: '/tmp/Mayer' });
  assert.equal(unmounted.details.error.code, 'PROJECT_REFERENCE_NOT_MOUNTED');
  assert.equal(unmounted.details.error.category, 'recoverable_state');
  assert.doesNotMatch(JSON.stringify(unmounted), /Mayer/);
  mounted = [];
  const empty = await refTool.execute(note);
  assert.equal(empty.details.error.code, 'PROJECT_REFERENCE_NONE');
  assert.equal(empty.details.error.category, 'recoverable_state');
  assert.deepEqual(sources, []);

  const badProjReply = await refTool.execute({
    action: 'docs',
    projectId: 'not\none line',
    context: ctx,
  });
  assert.equal(badProjReply.isError, true);
  assert.equal(badProjReply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.match(badProjReply.details.error.message, /projectId must be a mounted project-\.\.\. ID/i);
  assert.doesNotMatch(badProjReply.details.error.message, /The research tool request did not complete/);

  // Unsupported field (e.g. path:"/") returns explicit diagnostic hint naming the field
  const badFieldReply = await refTool.execute({
    action: 'docs',
    path: '/',
    context: ctx,
  });
  assert.equal(badFieldReply.isError, true);
  assert.equal(badFieldReply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.match(badFieldReply.details.error.message, /unsupported field\(s\) \[path\]/i);
  assert.match(badFieldReply.details.error.message, /Allowed fields:/i);
});
