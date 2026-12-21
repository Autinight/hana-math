import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createContextService, createContextStore, contextId } from '../packages/hana-math/context-service.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../packages/hana-math');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'math-context-native-'));
  const dataDir = path.join(root, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createContextService({ dataDir }, { packageRoot: PACKAGE_ROOT });
  return { root, dataDir, service, reopen: () => createContextService({ dataDir }, { packageRoot: PACKAGE_ROOT }) };
}

test('prepares clean native role workspaces with dynamic archive and one canonical shared root', async (t) => {
  const f = await fixture(t);
  const input = { projectId: 'project-native', problem: 'Prove X.\n', operatorProfile: 'Operator A.\n', workerTask: 'Task 1.\n' };
  const result = await f.service.prepare(input);
  assert.equal(result.state, 'ready');
  assert.equal(result.reused, false);
  assert.deepEqual(Object.keys(result.roles).sort(), ['main', 'verifier', 'worker']);
  assert.equal(result.shared.factGraph, path.join(f.dataDir, 'context/projects/project-native/shared/fact_graph'));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(result.shared.factGraph, 'glossary.json'), 'utf8')), {});
  assert.equal(result.shared.globalMemory, path.join(f.dataDir, 'context/projects/project-native/shared/global_memory'));
  for (const role of ['main', 'worker', 'verifier']) {
    const paths = JSON.parse(await fs.readFile(path.join(result.roles[role].cwd, 'PATHS.json'), 'utf8'));
    assert.equal(paths.shared.factGraph, result.shared.factGraph);
    assert.equal(paths.localMemory, role === 'worker' ? path.join(result.roles.worker.cwd, 'local_memory') : null);
    assert.equal(result.roles[role].files.every(file => file.kind === 'dynamic'), true);
  }
});

test('identical and concurrent requests reuse; different inputs never overwrite an existing project', async (t) => {
  const f = await fixture(t);
  const input = { projectId: 'project-reuse', problem: 'P1', operatorProfile: 'O1', workerTask: 'T1' };
  const [a, b] = await Promise.all([f.service.prepare(input), f.service.prepare(input)]);
  assert.equal(a.state, 'ready'); assert.equal(b.state, 'ready');
  assert.notEqual(a.reused, b.reused);
  await assert.rejects(f.service.prepare({ ...input, problem: 'P2' }), { code: 'PROJECT_CONFLICT' });
});

test('inspect detects tampered files and unfinished project markers', async (t) => {
  const f = await fixture(t);
  const input = { projectId: 'project-tamper', problem: 'P1', operatorProfile: 'O1', workerTask: 'T1' };
  const prepared = await f.service.prepare(input);
  await fs.writeFile(path.join(prepared.roles.main.cwd, 'PROBLEM.md'), 'Tampered');
  const damaged = await f.reopen().inspect(input.projectId);
  assert.equal(damaged.state, 'invalid');
  assert.ok(damaged.issues.some(i => i.code === 'FILE_HASH_MISMATCH'));
});

test('a matching research archive cannot be inspected, reused or probed as a diagnostic', async (t) => {
  const { service, reopen } = await fixture(t);
  const input = { projectId: 'project-same', problem: 'P', operatorProfile: 'O', workerTask: 'T' };
  await service.prepare(input);
  const contexts = reopen();
  const result = await contexts.inspect(input.projectId, 'diagnostic');
  assert.equal(result.state, 'invalid');
  assert.equal(result.issues[0].code, 'DIAGNOSTIC_CONTEXT_REQUIRED');
  assert.equal(result.roles, undefined);
  await assert.rejects(contexts.prepare(input, 'diagnostic'), { code: 'PROJECT_CONFLICT' });
  await assert.rejects(contexts.planProbe({ projectId: input.projectId, role: 'worker' }), { code: 'DIAGNOSTIC_CONTEXT_REQUIRED' });
  assert.equal((await contexts.inspect(input.projectId)).state, 'ready');
});

test('research workspaces use their verified archive and shared tree independently of probe contracts', async t => {
  const { service, dataDir, root } = await fixture(t);
  const projectId = 'project-independent';
  const prepared = await service.prepare({ projectId, problem: 'P', operatorProfile: 'O', workerTask: 'T' });
  const contexts = createContextService({ dataDir }, { packageRoot: root });
  const main = await contexts.prepareProjectWorkspace({ projectId, role: 'main' });
  assert.equal(await fs.readFile(path.join(main.cwd, 'PROBLEM.md'), 'utf8'), 'P');
  const paths = JSON.parse(await fs.readFile(path.join(main.cwd, 'PATHS.json'), 'utf8'));
  assert.equal(paths.shared.factGraph, prepared.shared.factGraph);
  assert.equal(Object.hasOwn(paths.shared, 'globalMemory'), false);
  await fs.rm(prepared.shared.globalMemory, { recursive: true });
  await assert.rejects(contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId: 'worker-a' }), { code: 'PROJECT_NOT_READY' });
});

test('probe uses a fresh leaf cwd with native role contract, nonce, and required reads', async (t) => {
  const f = await fixture(t);
  const input = { projectId: 'project-probe', problem: 'P1', operatorProfile: 'O1', workerTask: 'T1' };
  const prepared = await f.service.prepare(input, 'diagnostic');
  assert.equal(prepared.purpose, 'diagnostic');
  assert.equal((await f.reopen().prepare(input, 'diagnostic')).reused, true);
  await assert.rejects(f.service.prepare(input), { code: 'PROJECT_CONFLICT' });
  await assert.rejects(f.service.prepareProjectWorkspace({ projectId: input.projectId, role: 'main' }), { code: 'PROJECT_NOT_READY' });
  await fs.rm(path.join(prepared.roles.main.cwd, 'TASK.md'));
  assert.equal((await f.reopen().inspect(input.projectId, 'diagnostic')).state, 'invalid');
  const writeProbe = await f.service.planProbe({ projectId: 'project-probe', role: 'worker' });
  const probe = await writeProbe();
  assert.equal(probe.state, 'ready');
  assert.ok(probe.requiredReadPaths.some(p => p.endsWith('/AGENTS.md')));
  assert.ok(probe.requiredReadPaths.some(p => p.endsWith('/READ-PROBE-NONCE.txt')));
  assert.equal(await fs.readFile(path.join(probe.cwd, 'READ-PROBE-NONCE.txt'), 'utf8'), probe.expectedNonce);
  assert.equal(Object.keys(probe.contractMarkers).length, 3);
  await fs.writeFile(path.join(prepared.shared.root, '../request.json'), JSON.stringify({ ...input, problem: 'other' }));
  await assert.rejects(f.service.planProbe({ projectId: input.projectId, role: 'worker' }), { code: 'INPUT_HASH_MISMATCH' });
});

test('research workspaces isolate verifier from problem/operator/task and assignResearchTask replaces TASK atomically', async (t) => {
  const f = await fixture(t);
  const input = { projectId: 'project-res', problem: 'P1', operatorProfile: 'O1', workerTask: 'T1' };
  const prepared = await f.service.prepare(input);
  await fs.rm(path.join(prepared.roles.main.cwd, 'TASK.md'));

  const workerWs = await f.service.prepareResearchWorkspace({ projectId: input.projectId, runId: 'run-1', role: 'worker' });
  assert.equal(workerWs.state, 'ready');
  const assigned = await f.service.assignResearchTask({ projectId: input.projectId, runId: 'run-1', task: 'New task' });
  assert.equal(assigned.sha256, sha('New task\n'));
  assert.equal(await fs.readFile(path.join(workerWs.cwd, 'TASK.md'), 'utf8'), 'New task\n');

  const verifyWs = await f.service.prepareResearchWorkspace({ projectId: input.projectId, runId: 'run-1', role: 'verifier', verificationId: 'sub-1' });
  assert.equal(verifyWs.state, 'ready');
  for (const forbidden of ['PROBLEM.md', 'OPERATOR.md', 'TASK.md']) {
    await assert.rejects(fs.lstat(path.join(verifyWs.cwd, forbidden)), { code: 'ENOENT' });
  }
  const vPaths = JSON.parse(await fs.readFile(path.join(verifyWs.cwd, 'PATHS.json'), 'utf8'));
  assert.equal(Object.hasOwn(vPaths.shared, 'globalMemory'), false);
  assert.equal(vPaths.localMemory, null);
});

test('rejects invalid IDs, symlink roots, and ancestor AGENTS.md inheritance', async (t) => {
  const f = await fixture(t);
  for (const bad of ['', '../x', 'UPPER', 'a/b']) assert.throws(() => contextId(bad), { code: 'INVALID_ID' });

  const linkData = path.join(f.root, 'data-link');
  await fs.symlink(f.dataDir, linkData);
  const linkedSvc = createContextService({ dataDir: linkData }, { packageRoot: PACKAGE_ROOT });
  await assert.rejects(linkedSvc.prepare({ projectId: 'project-sym', problem: 'P', operatorProfile: 'O', workerTask: 'T' }), { code: 'SYMLINK_REFUSED' });

  const p = await f.service.prepare({ projectId: 'project-anc', problem: 'P', operatorProfile: 'O', workerTask: 'T' });
  await fs.writeFile(path.join(f.dataDir, 'AGENTS.md'), '# Rogue ancestor\n');
  const inspected = await f.reopen().inspect(p.projectId);
  assert.equal(inspected.state, 'invalid');
  assert.ok(inspected.issues.some(i => i.code === 'INHERITED_CONTRACT'));
});

test('context-store remove validates parent paths, removes only files and tolerates missing files', async (t) => {
  const f = await fixture(t);
  const store = createContextStore(f.dataDir);
  await store.write('tmp/a.txt', Buffer.from('ok'));
  await store.remove('tmp/a.txt');
  await store.remove('tmp/a.txt');
  await assert.rejects(fs.lstat(path.join(f.dataDir, 'tmp/a.txt')), { code: 'ENOENT' });
});

test('reconcileWorkerTask survives a concurrently rejecting lock holder and repairs preparing workspace', async (t) => {
  const f = await fixture(t);
  const projectId = 'project-lock-reconcile', workerId = 'worker-a';
  await f.service.prepare({ projectId, problem: 'P1', operatorProfile: 'O1', workerTask: 'Task 1\n' });
  const prepared = await f.service.prepareProjectWorkspace({ projectId, role: 'worker', workerId });
  const prevSha = sha('Task 1\n'), nextSha = sha('Task 2\n');
  const receiptPath = path.join(prepared.cwd, 'project-workspace.json');
  const receipt = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
  await fs.writeFile(receiptPath, JSON.stringify({ ...receipt, state: 'preparing' }, null, 2) + '\n');

  const [prepResult, reconcileResult] = await Promise.allSettled([
    f.service.prepareProjectWorkspace({ projectId, role: 'worker', workerId }),
    f.service.reconcileWorkerTask(
      { projectId, person: workerId, sha256: prevSha },
      { projectId, person: workerId, sha256: nextSha },
    ),
  ]);
  assert.equal(prepResult.status, 'rejected');
  assert.equal(prepResult.reason.code, 'WORKSPACE_MISMATCH');
  assert.equal(reconcileResult.status, 'fulfilled');
  const repaired = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
  assert.equal(repaired.state, 'ready');
});
