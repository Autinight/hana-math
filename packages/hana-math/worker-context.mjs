import { createHash } from 'node:crypto';
const TASK = 128 * 1024 + 1;
const EXPOSURE = 'app/tools.expose-to-model';
const object = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const cleanText = (value, max, nonempty = false) => typeof value === 'string' && value.isWellFormed()
  && !value.includes('\0') && Buffer.byteLength(value) <= max && (!nonempty || Boolean(value.trim()));
const fault = code => Object.assign(new Error(code), { code });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function sameToolNames(names, expected) {
  return Array.isArray(names) && Array.isArray(expected) && names.length === expected.length
    && new Set(names).size === names.length && expected.every(name => names.includes(name));
}

export function matchesWorkerTools(sessionId, selection, confirmed, nextInput = false) {
  if (!confirmed || !selection || selection.ok === false || selection.error || selection.sessionId !== sessionId) return false;
  const target = confirmed.pendingToolNames ?? confirmed.resolved;
  const current = sameToolNames(selection.toolNames, target);
  if (selection.effective === 'current') return current && selection.pendingToolNames === null;
  return nextInput && selection.effective === 'next-turn' && sameToolNames(selection.pendingToolNames, target)
    && (current || sameToolNames(selection.toolNames, confirmed.resolved));
}

export function workerContextToolEnabled(name, sessionId, capabilities, selection, bound) {
  const grants = capabilities?.ok !== false && !capabilities?.error && Array.isArray(capabilities?.capabilities)
    && capabilities.capabilities.filter(row => row?.capability === EXPOSURE);
  const confirmed = bound?.toolSelection;
  // session:tools reports the running turn. A queued selection is not a grant for it.
  return grants && grants.length === 1 && ['hard', 'advisory'].includes(grants[0].enforcement)
    && ['always', 'session'].includes(grants[0].status) && bound?.sessionId === sessionId
    && selection && selection.ok !== false && !selection.error && (selection.sessionId == null || selection.sessionId === sessionId)
    && (!selection.sessionRef || selection.sessionRef.sessionId === sessionId && selection.sessionRef.sessionPath === bound.sessionPath)
    && confirmed?.requested.includes(name) && (sameToolNames(selection.toolNames, confirmed.resolved)
      || sameToolNames(selection.toolNames, confirmed.pendingToolNames));
}

// Follow only the active binding's canonical workspace. Its existing receipt
// confirms identity and the observed file; it never supplies assignment prose.
export async function readWorkerAssignment(store, binding, live = () => {}) {
  const logical = Object.hasOwn(binding, 'workerId');
  const base = `context/projects/${binding.projectId}/${logical ? `workers/${binding.workerId}` : `research/${binding.runId}/worker`}`;
  const receiptName = `${base}/${logical ? 'project-workspace.json' : 'research-workspace.json'}`;
  const taskName = `${base}/TASK.md`;
  const decode = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  try {
    live();
    if (store.absolute(base) !== binding.cwd) throw fault('WORKER_ASSIGNMENT_INVALID');
    const saved = await store.readWitness(receiptName);
    live();
    const receipt = JSON.parse(decode(saved.bytes));
    if (!object(receipt) || receipt.schemaVersion !== 1 || receipt.state !== 'ready' || receipt.role !== 'worker'
      || receipt.projectId !== binding.projectId || receipt.cwd !== binding.cwd || receipt.verificationId !== null
      || !(logical ? receipt.scope === 'logical-worker' && receipt.workerId === binding.workerId && !Object.hasOwn(receipt, 'runId')
        : receipt.runId === binding.runId && !Object.hasOwn(receipt, 'workerId')) || !Array.isArray(receipt.files))
      throw fault('WORKER_ASSIGNMENT_INVALID');
    const taskEntries = receipt.files.filter(file => file?.path === 'TASK.md');
    if (taskEntries.length !== 1 || taskEntries[0].kind !== 'dynamic') throw fault('WORKER_ASSIGNMENT_INVALID');
    const current = await store.readWitness(taskName);
    live();
    const [receiptIdentity, taskIdentity] = await Promise.all([store.fileIdentity(receiptName), store.fileIdentity(taskName)]);
    if (current.bytes.length > TASK || sha(current.bytes) !== taskEntries[0].sha256
      || receiptIdentity !== saved.identity || taskIdentity !== current.identity) throw fault('WORKER_ASSIGNMENT_INVALID');
    live();
    const task = decode(current.bytes);
    if (!cleanText(task, TASK, true)) throw fault('WORKER_ASSIGNMENT_INVALID');
    return { task, receiptIdentity, taskIdentity };
  } catch {
    live();
    // Do not expose OS paths, receipt internals or malformed file contents.
    throw fault('WORKER_ASSIGNMENT_INVALID');
  }
}
