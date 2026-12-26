import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { createContextStore } from '../context-service.mjs';
import { plain, check, safeCode, string, id, failed, SMALL, TOTAL } from './tool-values.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

const STAGE_FILE_CAPABILITY = 'app/session.stage-file';
function isStageFileDenial(cause) {
  if (['EACCES', 'EPERM', 'ERR_ACCESS_DENIED'].includes(cause?.code)) return false;
  const permission = cause?.kind === 'permission' || ['APP_CAPABILITY_DENIED', 'CAPABILITY_DENIED', 'FORBIDDEN', 'PERMISSION_DENIED'].includes(cause?.code);
  const legacy = (cause?.code === undefined || cause.code === 'APP_HOST_ERROR') && (cause?.kind === undefined || cause.kind === 'host');
  if (!permission && !legacy) return false;
  if (cause?.capability != null) return cause.capability === STAGE_FILE_CAPABILITY;
  const message = typeof cause?.message === 'string' ? cause.message : '';
  const named = /(?:^|[^A-Za-z0-9_./-])app\/session\.stage-file(?:$|[^A-Za-z0-9_./-])/.test(message);
  return named && (permission || /denied|unauthori[sz]ed|not (?:allowed|authori[sz]ed|granted|enabled)|requires?|required|missing|未授权|未获|未开启|未允许|拒绝|需要|缺少/i.test(message));
}

function inFlight(map, key, fn) {
  if (map.has(key)) return map.get(key);
  const job = Promise.resolve().then(fn); map.set(key, job);
  job.finally(() => { if (map.get(key) === job) map.delete(key); }).catch(() => {});
  return job;
}

function sessionFile(receipt, code) {
  const resource = receipt?.resource;
  check(plain(receipt) && !failed(receipt) && plain(resource) && resource.kind === 'session-file', code);
  string(resource.fileId, SMALL, true, null, code, code);
  string(resource.sessionId, SMALL, true, null, code, code);
  return { kind: 'session-file', fileId: resource.fileId, sessionId: resource.sessionId };
}

export function createToolDelivery(dataDir, stage) {
  const store = createContextStore(dataDir);
  const files = new Map(), deliveries = new Map(), delivered = new Map();
  async function exportFile(directory, name, bytes, sha256) {
    const relative = `${directory}/${name}`;
    await inFlight(files, relative, async () => {
      await store.mkdir(directory);
      try { await store.write(relative, bytes); } catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
    });
    await store.mkdir(directory); // Recheck every ancestor before opening a reused export.
    const handle = await fs.open(store.absolute(relative), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat(), size = bytes.length;
      check(stat.isFile() && stat.nlink === 1 && (process.platform === 'win32' || (stat.mode & 0o777) === 0o600) && stat.size === size, 'FACT_EXPORT_CONFLICT');
      const buffer = Buffer.alloc(size + 1); // One extra byte detects growth without reading the whole file.
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      check(offset === size && digest(buffer.subarray(0, size)) === sha256, 'FACT_EXPORT_CONFLICT');
    } finally { await handle.close(); }
    return { path: store.absolute(relative), name, sha256, bytes: bytes.length };
  }
  async function stageFact(value, context, projectScoped) {
    string(context.callToken, SMALL, true); string(context.sessionPath, SMALL, true);
    const bytes = Buffer.from(value.fact.markdown, 'utf8'), sha256 = digest(bytes);
    // The service reauthorizes every request before this cache. The key uses only
    // the exact host-stamped origin, never an argument or a stored callToken.
    const key = JSON.stringify([context.sessionPath, value.projectId, projectScoped ? null : value.runId, value.fact.fact_id, sha256]);
    if (delivered.has(key)) return delivered.get(key);
    return inFlight(deliveries, key, async () => {
      const directory = projectScoped ? `research/project-exports/${value.projectId}` : `research/exports/${value.projectId}/${value.runId}`;
      const file = await exportFile(directory, `${value.fact.fact_id}-${sha256}.md`, bytes, sha256);
      let receipt;
      try { receipt = await stage({ path: file.path, name: file.name, mime: 'text/markdown', deliverAs: 'attachment' }); }
      catch (cause) {
        // Only this SDK call can diagnose the delivery capability; local export
        // writes and malformed receipts must never suggest granting it.
        if (isStageFileDenial(cause)) return { error: { cause: safeCode(cause), requiredCapability: STAGE_FILE_CAPABILITY } };
        throw cause;
      }
      const resource = sessionFile(receipt, 'FACT_STAGE_RECEIPT_INVALID');
      const delivery = { fileId: resource.fileId, resource, sha256, bytes: file.bytes };
      if (delivered.size >= 256) delivered.delete(delivered.keys().next().value);
      delivered.set(key, delivery); return delivery;
    });
  }
  async function exportDashboardSnapshot(snapshot) {
    const { bytes, summary, sessionId, checkDelivery } = snapshot;
    const { projectId, asOf, capturedAt, nodeCount, edgeCount } = summary;
    id(projectId); if (sessionId !== null) string(sessionId, SMALL, true);
    check(Buffer.isBuffer(bytes) && bytes.length <= (1 << 20), 'PROJECT_DASHBOARD_SNAPSHOT_TOO_LARGE');
    const sha256 = digest(bytes), name = 'factgraph.hanamathgraph';
    let file, receipt;
    try { file = await exportFile(`research/project-exports/${projectId}/dashboard-snapshot/${sha256}`, name, bytes, sha256); }
    catch { check(false, 'PROJECT_DASHBOARD_SNAPSHOT_EXPORT_FAILED'); }
    // Same caller reauthorized after disk I/O, immediately before Host staging.
    await checkDelivery();
    try { receipt = await stage({ path: file.path, name, mime: 'application/vnd.hana-math.factgraph+json', deliverAs: 'attachment' }); }
    catch { check(false, 'PROJECT_DASHBOARD_SNAPSHOT_STAGE_FAILED'); }
    const resource = sessionFile(receipt, 'PROJECT_DASHBOARD_SNAPSHOT_STAGE_INVALID');
    check(sessionId === null || resource.sessionId === sessionId, 'PROJECT_DASHBOARD_SNAPSHOT_STAGE_INVALID');
    return { projectId, asOf, capturedAt, nodeCount, edgeCount, sha256, bytes: file.bytes, resource };
  }
  async function exportGraph(snapshot, context) {
    string(context.callToken, SMALL, true); string(context.sessionPath, SMALL, true); id(snapshot.projectId);
    const { renderProjectGraph } = await import('../project-graph-renderer.mjs');
    const bytes = Buffer.from(renderProjectGraph(snapshot), 'utf8');
    check(bytes.length <= 2 * TOTAL, 'PROJECT_GRAPH_SIZE_LIMIT');
    const sha256 = digest(bytes), name = `fact-graph-${sha256}.html`;
    const file = await exportFile(`research/project-exports/${snapshot.projectId}`, name, bytes, sha256);
    const receipt = await stage({ path: file.path, name, mime: 'text/html', deliverAs: 'attachment' });
    const resource = sessionFile(receipt, 'PROJECT_GRAPH_STAGE_UNCONFIRMED');
    return { projectId: snapshot.projectId, asOf: snapshot.asOf, capturedAt: snapshot.capturedAt, previewOnly: true,
      facts: snapshot.facts.length, edges: snapshot.facts.reduce((n, f) => n + f.predecessors.length, 0),
      fileId: resource.fileId, resource, sha256, bytes: bytes.length };
  }

  return {
    async exportFact(value, context, projectScoped) {
      try { return structuredClone(await stageFact(value, context, projectScoped)); }
      catch (cause) { return { error: { cause: safeCode(cause) } }; }
    },
    exportDashboardSnapshot,
    exportGraph,
    clear: () => delivered.clear(),
  };
}
