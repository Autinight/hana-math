import { createHash } from 'node:crypto';
import { readCursorSchema } from './read-pages.mjs';

export const WORKER_CONTEXT_TOOL = 'math_worker_context';
export const WORKER_CONTEXT_CORE = 'worker_context';
export const WORKER_CONTEXT_SECTIONS = Object.freeze(['assignment', 'guidance', 'glossary', 'review']);
export const WORKER_CONTEXT_SYMBOL_LIMIT = 128;
export const WORKER_CONTEXT_SYMBOL_PATTERN = '^(?![\\s\\S]*[\\u0000-\\u001f\\u007f])[\\s\\S]*\\S';
const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;
const symbolPattern = new RegExp(WORKER_CONTEXT_SYMBOL_PATTERN);
const TEXT = 256 * 1024, SMALL = 4096, TASK = 128 * 1024 + 1;
const EXPOSURE = 'app/tools.expose-to-model';
const object = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => object(value) && Reflect.ownKeys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const cleanText = (value, max, nonempty = false) => typeof value === 'string' && value.isWellFormed()
  && !value.includes('\0') && Buffer.byteLength(value) <= max && (!nonempty || Boolean(value.trim()));
const fault = code => Object.assign(new Error(code), { code });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Used only after each boundary has verified the argument is plain JSON.
export function validWorkerContextInput(raw) {
  if (!object(raw)) return false;
  const { cursor, ...value } = raw;
  if (cursor != null && (typeof cursor !== 'string' || cursor.length > readCursorSchema.maxLength
    || !new RegExp(readCursorSchema.pattern).test(cursor))) return false;
  if (!object(value) || !WORKER_CONTEXT_SECTIONS.includes(value.section)) return false;
  if (value.section === 'review') return exact(value, ['section', 'submissionId'])
    && typeof value.submissionId === 'string' && /^submission-[0-9a-f-]{36}$/.test(value.submissionId);
  if (value.section !== 'glossary') {
    if (exact(value, ['section'])) return true;
    return exact(value, ['section', 'symbol']) && (value.symbol === null || value.symbol === '');
  }
  return exact(value, ['section', 'symbol']) && typeof value.symbol === 'string'
    && value.symbol.length <= 2 * WORKER_CONTEXT_SYMBOL_LIMIT && value.symbol.isWellFormed()
    && [...value.symbol].length <= WORKER_CONTEXT_SYMBOL_LIMIT && symbolPattern.test(value.symbol);
}

export function workerContextToolEnabled(name, sessionId, capabilities, selection, bound) {
  const grants = capabilities?.ok !== false && !capabilities?.error && Array.isArray(capabilities?.capabilities)
    && capabilities.capabilities.filter(row => row?.capability === EXPOSURE);
  const confirmed = bound?.toolSelection;
  // Host readback may use opaque model-facing names. Compare to the exact
  // readback confirmed for this session's request, not an inferred alias.
  return grants && grants.length === 1 && ['hard', 'advisory'].includes(grants[0].enforcement)
    && ['always', 'session'].includes(grants[0].status) && bound?.sessionId === sessionId
    && confirmed?.effective === 'current' && confirmed.pendingToolNames === null
    && Array.isArray(confirmed.requested) && confirmed.requested.includes(name) && Array.isArray(confirmed.resolved)
    && confirmed.resolved.length === confirmed.requested.length
    && selection?.ok !== false && !selection?.error && selection?.sessionId === sessionId
    && selection.effective === 'current' && selection.pendingToolNames === null && Array.isArray(selection.toolNames)
    && new Set(selection.toolNames).size === selection.toolNames.length
    && confirmed.resolved.every(tool => selection.toolNames.includes(tool));
}

// Follow only the active binding's canonical workspace. Its existing receipt
// confirms identity and the observed file; it never supplies assignment prose.
export async function readWorkerAssignment(store, binding, live) {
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
    const hasSubgoal = Object.hasOwn(receipt, 'subgoalId');
    if (hasSubgoal && (!logical || typeof receipt.subgoalId !== 'string' || !SUBGOAL_ID.test(receipt.subgoalId)))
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
    return hasSubgoal ? { section: 'assignment', task, subgoalId: receipt.subgoalId } : { section: 'assignment', task };
  } catch {
    live();
    // Do not expose OS paths, receipt internals or malformed file contents.
    throw fault('WORKER_ASSIGNMENT_INVALID');
  }
}

export function checkedWorkerContextResult(input, value) {
  let valid = value?.section === input.section;
  if (valid && input.section === 'assignment') {
    const hasSubgoal = Object.hasOwn(value, 'subgoalId');
    valid = exact(value, hasSubgoal ? ['section', 'task', 'subgoalId'] : ['section', 'task'])
      && cleanText(value.task, TASK, true)
      && (!hasSubgoal || (typeof value.subgoalId === 'string' && SUBGOAL_ID.test(value.subgoalId)));
  } else if (valid && input.section === 'guidance') {
    const row = value.entry;
    valid = exact(value, ['section', 'entry']) && (row === null
      || exact(row, ['id', 'kind', 'timestamp_utc', 'author', 'claim', 'evidence']) && row.kind === 'master_guidance'
        && typeof row.id === 'string' && row.id.length === 16 && /^[a-f0-9]{16}$/.test(row.id)
        && typeof row.author === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.exec(row.author)?.[0] === row.author
        && cleanText(row.timestamp_utc, SMALL, true) && cleanText(row.claim, TEXT, true) && cleanText(row.evidence, TEXT));
  } else if (valid && input.section === 'glossary') {
    valid = exact(value, ['section', 'symbol', 'project', 'global']) && value.symbol === input.symbol
      && [value.project, value.global].every(item => item === null || cleanText(item, SMALL, true));
  }
  if (!valid) throw fault('WORKER_CONTEXT_RESULT_INVALID');
  return value;
}
