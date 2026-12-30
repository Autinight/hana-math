import test from 'node:test';
import assert from 'node:assert/strict';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { MODEL_TOOL_TEXT_BYTES } from '../packages/hana-math/fact-page.mjs';
import { createProjectReferenceReader, normalizeReferenceProjects } from '../packages/hana-math/project-references.mjs';
import { createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { fixture } from './helpers/project-service-fixture.mjs';
import { packagedProofCore } from './helpers/proof-runtime-fixture.mjs';

const main = { subject: ['main', 'session-a'], recheck: () => true };
const worker = { subject: ['worker', 'person-' + 'a'.repeat(32), 'session-b', 'run-iris'], recheck: () => true };

test('Objective references preserve the original problem and both proofs through Core and outer pagination', async t => {
  const { packageRoot, runtime } = await packagedProofCore(t);
  const f = await fixture(t, { privatePool: true });
  const problem = '  \r\n' + '直径 ✨🧮\n'.repeat(2800) + '\n ';
  const { projectId: reference } = await f.create({ problem, startGoal: false });
  const { projectId } = await f.create({ problem: 'Local', startGoal: false, referenceProjects: [{ projectId: reference, label: 'Remote' }] });
  const sdk = { ...f.sdk, runtime };
  const createCore = opts => createResearchRuntime(sdk, { packageRoot, platform: 'darwin', arch: 'arm64', ...opts });
  const reader = createProjectReferenceReader({ sdk, createCore });
  t.after(() => reader.dispose());
  const read = (args, actor = main) => reader.readObjective(projectId, args, actor);
  const core = createCore();
  t.after(() => core.dispose());
  const sender = { projectId: reference, role: 'worker', author: 'Iris', workerId: worker.subject[1], runId: 'run-author' };
  async function add(input) {
    const args = { objective_id: 'obj-1', ...input };
    const { candidateDigest, predecessorDigests } = await core.call(sender, 'prepare_submission', args);
    return core.call(sender, 'fact_submit', args, { candidateDigest, predecessorDigests, verifierSessionId: 'review',
      report: { verdict: 'correct', verification_report: { summary: 'fixture', critical_errors: [], gaps: [] }, repair_hints: '' } });
  }
  const statement = '  Remote claim.\n';
  const { fact_id: factId, proof_id: active } = await add({ title: 'Remote', statement, proof: 'First.' });
  const proof = '  \n' + '🧮 $a = b$.\n'.repeat(2700) + '\n ';
  const { proof_id: proofId } = await add({ fact_id: factId, proof, intuition: 'Narrowneck' });
  assert.deepEqual(await read({ action: 'list' }), { references: [{ reference, label: 'Remote' }] });
  const get = { action: 'fact_get', reference, factId };
  const { results } = await read({ action: 'fact_search', reference, query: 'Narrowneck', limit: 1 }, worker);
  assert.deepEqual(results, [{ factId, factSeq: 1, statement }]);
  assert.equal((await read(get)).statement, statement);
  const full = await read({ ...get, section: 'full' });
  assert.equal(full.proofId, active);
  assert.equal(full.proof, 'First.');
  assert.deepEqual(full.externalRefs, []);
  const { proofs } = await read({ ...get, section: 'proofs' }, worker);
  assert.deepEqual(proofs.find(p => p.active)?.proofId, active);
  assert.equal(proofs.find(p => p.proofId === proofId).active, false);
  assert.equal((await read({ ...get, section: 'intuition', proofId })).intuition, 'Narrowneck');
  for (const [args, original] of [[{ action: 'problem', reference }, problem], [{ ...get, section: 'proof', proofId }, proof]]) {
    let page = await read(args, worker), text = '';
    assert.ok(page.nextCursor);
    await assert.rejects(read({ ...args, cursor: page.nextCursor }), { code: 'READ_POSITION_INVALID' });
    for (;;) {
      assert.equal(page.referenceProjectId, reference);
      assert.equal(page.readOnlyReference, true);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= MODEL_TOOL_TEXT_BYTES);
      assert.equal(page.fragment.start, [...text].length);
      text += page.fragment.text;
      if (!page.hasMore) break;
      page = await read({ ...args, cursor: page.nextCursor }, worker);
    }
    assert.equal(text, original);
  }
});

test('Objective reader excludes legacy projects, requires an exact mount and rechecks credentials and mount generation', async t => {
  const { dataDir } = await fixture(t);
  const store = createContextStore(dataDir);
  const save = (projectId, extra) => store.write(`research/projects/${projectId}/project.json`,
    JSON.stringify({ projectId, state: 'ready', schemaVersion: 2, collaboration: 'objective', ...extra }), true);
  const reference = 'project-source', current = 'project-local', old = 'project-legacy';
  const refs = normalizeReferenceProjects([{ projectId: reference, label: 'Alias' }, { projectId: old, note: 'hidden' }], { now: 1 });
  await save(reference); await save(old, { collaboration: undefined }); await save(current, { referenceProjects: refs });
  let calls = 0, bound = true, live = refs;
  const reader = createProjectReferenceReader({ store, dataDir, resolveMounted: () => live, readCore: async () => {
    if (++calls === 1) bound = false;
    else {
      live = [{ ...refs[0], attachedAt: 2 }];
      await save(current, { referenceProjects: live });
    }
    return { results: [] };
  } });
  t.after(() => reader.dispose());
  const args = { action: 'fact_search', query: 'test', reference };
  await assert.rejects(reader.assertObjectiveReferences(refs), { code: 'PROJECT_REFERENCE_NOT_FOUND' });
  assert.deepEqual(await reader.getObjectiveMounted(current), [refs[0]]);
  assert.deepEqual(await reader.readObjective(current, { action: 'list' }, worker), { references: [{ reference, label: 'Alias' }] });
  for (const selector of [old, 'Alias', 'project-other']) {
    await assert.rejects(reader.readObjective(current, { ...args, reference: selector }, main), { code: 'PROJECT_REFERENCE_NOT_MOUNTED' });
  }
  for (const actor of [{ subject: ['verifier', 'id'], recheck: () => true }, { subject: main.subject }]) {
    await assert.rejects(reader.readObjective(current, args, actor), { code: 'ROLE_DENIED' });
  }
  for (const input of [{ action: 'problem' }, { action: 'docs', reference }, { ...args, projectId: reference },
    { action: 'fact_get', reference, factId: 'A', section: 'proofs', proofId: 'P' }]) {
    await assert.rejects(reader.readObjective(current, input, worker), { code: 'RESEARCH_TOOL_INVALID_INPUT' });
  }
  live = [];
  await assert.rejects(reader.readObjective(current, args, main), { code: 'PROJECT_REFERENCE_NOT_MOUNTED' });
  live = refs;
  assert.equal(calls, 0);
  await assert.rejects(reader.readObjective(current, args, { ...worker, recheck: () => bound }), { code: 'ROLE_DENIED' });
  await assert.rejects(reader.readObjective(current, args, main), { code: 'PROJECT_REFERENCE_NOT_MOUNTED' });
});
