import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createHorizonAccess } from '../packages/hana-math/horizons/access.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { writeSnapshot } from '../packages/hana-math/horizons/storage.mjs';
import { createProjectLineageService } from '../packages/hana-math/project-lineage-service.mjs';
import { appendSeedReviewAlert, readSeedReviewAlerts } from '../packages/hana-math/seed-provenance.mjs';
import { createWindowsManagedReadOwner } from '../packages/hana-math/runtime/windows-managed-read-owner.mjs';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.resolve('.permission-writes-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

if (!process.permission) test('Director, archive, succession, seed alerts and read slots persist under restricted Node permissions', async t => {
  const data = await fixture(t);
  const pkg = path.resolve(import.meta.dirname, '../packages/hana-math');
  const grants = [`--allow-fs-read=${pkg}`, `--allow-fs-read=${import.meta.filename}`, `--allow-fs-read=${data}`, `--allow-fs-write=${data}`];
  await promisify(execFile)(process.execPath, ['--permission', ...grants, import.meta.filename], {
    cwd: data, timeout: 15000, env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
});

const projectId = 'project-source';
const staging = { goalLineageId: projectId, currentActiveProjectId: projectId, currentWorkspaceGeneration: 1,
  stagedProjectId: 'project-next', sourceArtifactId: 'pa-000011112222', sourceContentHash: 'b'.repeat(64) };

async function prepareSlot(data) {
  const root = path.join(data, 'research/core-calls');
  await fs.mkdir(root, { recursive: true });
  const owner = createWindowsManagedReadOwner({ dataDir: data }, { withHostSlotLease: (_, use) => use(Symbol()) });
  const requestId = randomUUID();
  const request = JSON.stringify({ schemaVersion: 1, requestId, operation: 'fact_get', context: { projectId, role: 'main' }, arguments: {} });
  try {
    const slot = await owner.prepareFact({ data, projectId, requestId, request, guard() {}, reserve: (_, use) => use(root) });
    assert.equal((await fs.readFile(path.join(slot.directory, 'request.frame'))).subarray(0, request.length).toString(), request);
  } finally { await owner.dispose(); }
}

if (process.permission) {
  test('Director binding survives reopen', async t => {
    const dataDir = await fixture(t), bucket = new Map();
    const agent = { id: 'alpha', state: 'active', deletedAt: null, visibility: 'public', ownerPluginId: null };
    const sdk = { dataDir, agents: { list: () => ({ agents: [agent] }) }, storage: { agent: () => bucket } };
    const saved = await createHorizonAccess(sdk).bind({ agentId: agent.id, expectedRevision: 0 });
    assert.equal(saved.revision, 1);
    assert.deepEqual(await createHorizonAccess(sdk).settings(), saved);
  });

  test('archive receipt survives reopen; a rejected guard leaves the original snapshot and no temp', async t => {
    const dataDir = await fixture(t);
    const actor = { role: 'director', agentId: 'alpha' };
    const entry = { action: 'create', idempotencyKey: 'test', kind: 'inspiration', body: 'synthetic' };
    const receipt = await createHorizonArchive({ dataDir }).write(actor, entry);
    const reopened = createHorizonArchive({ dataDir });
    assert.deepEqual(await reopened.write(actor, entry), receipt);
    await assert.rejects(reopened.write(actor, { ...entry, idempotencyKey: 'blocked' }, () => false), { code: 'HORIZONS_DENIED' });
    assert.equal((await reopened.read(actor, { action: 'search' })).total, 1);
    assert.deepEqual(await fs.readdir(path.join(dataDir, 'horizons')), ['archive.json']);
  });

  test('lineage staging is not a commit; only the atomic succession changes the active generation', async t => {
    const dataDir = await fixture(t), service = createProjectLineageService({ dataDir });
    await service.beginStaging(staging);
    assert.equal((await service.read(projectId)).activeProjectId, projectId);
    await service.commitSuccession({ goalLineageId: projectId, previousProjectId: projectId, newProjectId: staging.stagedProjectId,
      newWorkspaceGeneration: 2, sourceArtifactId: staging.sourceArtifactId, sourceContentHash: staging.sourceContentHash });
    assert.equal((await service.read(projectId)).activeProjectId, staging.stagedProjectId);
    await assert.rejects(service.beginStaging(staging), { code: 'PROJECT_LINEAGE_CONFLICT' });
  });

  test('an appended seed alert returns its receipt exactly once', async t => {
    const dir = await fixture(t);
    await fs.mkdir(path.join(dir, 'research/projects', projectId), { recursive: true });
    const result = await appendSeedReviewAlert(dir, projectId, { reason: 'synthetic' });
    assert.equal(result.delivered, true);
    const { alerts } = await readSeedReviewAlerts(dir, projectId);
    assert.deepEqual(alerts.map(a => a.alertId), [result.alert.alertId]);
  });

  test('standalone managed read slot writes and checks its frames', async t => prepareSlot(await fixture(t)));
}

{
  const method = process.permission ? 'writeFile' : 'sync';
  test(`injected ${method} failures propagate and leave no staged snapshot or lineage temp`, async t => {
    const dataDir = await fixture(t), service = createProjectLineageService({ dataDir });
    const file = path.join(dataDir, 'horizons/access.json');
    await writeSnapshot(file, 'original');
    const before = await service.beginStaging(staging);
    await fs.mkdir(path.join(dataDir, 'research/projects', projectId), { recursive: true });
    const probe = await fs.open(file, 'r');
    await probe.close();
    const fault = Object.assign(new Error(method), { code: method === 'sync' ? 'EIO' : 'ENOSPC' });
    t.mock.method(Object.getPrototypeOf(probe), method, async () => { throw fault; });
    await assert.rejects(writeSnapshot(file, 'new'), fault);
    await assert.rejects(service.beginStaging({ ...staging, stagedProjectId: 'project-other' }), fault);
    await assert.rejects(appendSeedReviewAlert(dataDir, projectId, {}), fault);
    if (method === 'sync') await assert.rejects(prepareSlot(dataDir), fault);
    assert.equal(await fs.readFile(file, 'utf8'), 'original');
    assert.deepEqual((await service.read(projectId)).staging, before.staging);
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['access.json']);
    assert.deepEqual(await fs.readdir(path.join(dataDir, 'research/lineages')), [`${projectId}.json`]);
  });
}
