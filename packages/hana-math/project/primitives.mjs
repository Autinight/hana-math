import { types } from 'node:util';
import { runtimeRejectionInfo } from '../runtime/research-runtime.mjs';

export const APP = 'hana-math';
export const BASE = 'research/projects';
export const HANDLER = 'math-project-setup';
export const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/;
export const CORE_QUEUE_LIMIT = 16;
export const PROJECT_CORE_QUEUE_WAIT_MS = 60000;
export const PROJECT_CONTROL_MS = 30000;
export const CORE_MUTATIONS = new Set([
  'objective_fact_graph', 'objective_fact_prune', 'objective_fact_revoke', 'seed_mount_closure', 'seed_invalidate',
]);
export function isCoreMutation(operation, args) {
  if (!CORE_MUTATIONS.has(operation)) return false;
  if (!object(args)) return true;
  if (operation === 'objective_fact_graph') return args.action === 'switch_proof';
  if (operation === 'objective_fact_prune') return !['preview', 'search'].includes(args.action);
  if (operation === 'objective_fact_revoke') return args.action !== 'preview';
  return true;
}
export const FACT_ID = /^[a-f0-9]{16}$/;
const MAIN_IDENTITY = [
  'sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace',
  'visibility', 'ownerPluginId', 'state', 'identityConfirmed',
];
export const DASHBOARD_MAIN_IDENTITY = [...MAIN_IDENTITY, 'role', 'phase'];
export const mainIdentity = main => Object.fromEntries(MAIN_IDENTITY.map(key => [key, main?.[key]]));
export const sameMain = (main, expected) => !!main && MAIN_IDENTITY.every(key => main[key] === expected[key]);
export const PAPER_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SHA256 = /^[a-f0-9]{64}$/;
export const MAX_TARGET_FACTS = 64;
const TARGET_KEYS = ['schemaVersion', 'projectId', 'paperId', 'factIds', 'factDigests', 'finalizedBy', 'at'];

export const object = v => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
export const copy = v => structuredClone(v);
export const failure = code => Object.assign(new Error(code), { code });
export function check(ok, code) { if (!ok) throw failure(code); }
export function fields(v, allowed, required = allowed) {
  check(object(v) && Object.keys(v).every(k => allowed.includes(k)) && required.every(k => Object.hasOwn(v, k)), 'PROJECT_INVALID_INPUT');
}
export function text(v) { check(typeof v === 'string' && v.trim() && !v.includes('\0') && Buffer.byteLength(v) <= 128 * 1024, 'PROJECT_INVALID_INPUT'); }
export function json(v, limit = 2 * 1024 * 1024) {
  const s = JSON.stringify(v);
  check(typeof s === 'string' && Buffer.byteLength(s) <= limit, 'PROJECT_RECORD_TOO_LARGE');
  return s + '\n';
}
export function code(e) { return typeof e?.code === 'string' && /^[A-Za-z0-9_]{1,96}$/.test(e.code) ? e.code : 'PROJECT_OPERATION_FAILED'; }

// Facade refusal for a drifted fact-index observation. Checks the checked
// runtime projection first, then the own-data Core cause; never runs getters.
export function factPageChanged(error) {
  const own = (value, key) => value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
  if (runtimeRejectionInfo(own(error, 'runtime'))?.reason === 'fact-page-changed') return true;
  for (let cause = error, depth = 0; cause && depth < 4; cause = own(cause, 'cause'), depth++) {
    if (own(own(cause, 'coreError'), 'code') === 'fact_page_changed') return true;
  }
  return false;
}

export function targetRecordValid(record, projectId, paperId) {
  if (!object(record) || Object.keys(record).length !== TARGET_KEYS.length || !TARGET_KEYS.every(key => Object.hasOwn(record, key))) return false;
  const ids = record.factIds;
  return record.schemaVersion === 1 && record.projectId === projectId && record.paperId === paperId
    && typeof record.finalizedBy === 'string' && /^(?:creator|operator:(?:session-[a-f0-9]{24}|unknown)|director:[A-Za-z0-9][A-Za-z0-9_-]{0,63})$/.test(record.finalizedBy)
    && Number.isSafeInteger(record.at) && record.at >= 0
    && Array.isArray(ids) && ids.length >= 1 && ids.length <= MAX_TARGET_FACTS && ids.every(id => typeof id === 'string' && FACT_ID.test(id)) && new Set(ids).size === ids.length
    && object(record.factDigests) && Object.keys(record.factDigests).length === ids.length
    && ids.every(id => Object.hasOwn(record.factDigests, id) && typeof record.factDigests[id] === 'string' && SHA256.test(record.factDigests[id]));
}

export function workersOf(meta) { return meta.researchers; }
export function isProjectSuperseded(meta) {
  return Boolean(meta && (meta.lifecycle === 'superseded'
    || (typeof meta.supersededByProjectId === 'string' && meta.supersededByProjectId.length > 0)));
}
export function isHiddenFromPrimaryDashboard(meta) {
  if (!meta || typeof meta !== 'object') return true;
  if (isProjectSuperseded(meta)) return true;
  if (meta.lifecycle === 'staging') return true;
  return false;
}
export function assertNotSuperseded(p) {
  check(!isProjectSuperseded(p?.meta), 'PROJECT_SUPERSEDED_READONLY');
}
export function setupTaskSettled(meta) {
  return meta?.taskCreation === 'confirmed' && meta.taskSettlement === 'confirmed';
}
export function startupSettled(state) { return state === 'accepted' || state === 'skipped'; }
export function workerRecordValid(worker, workerId) {
  return object(worker) && worker.workerId === workerId && object(worker.assignment) && object(worker.start) && Array.isArray(worker.runs);
}
export function validResearchMode(mode) { return mode === 'default' || mode === 'focused'; }
export function invocation(ctx) { check(typeof ctx?.callToken === 'string' && ctx.callToken && typeof ctx.sessionPath === 'string' && ctx.sessionPath, 'CALLER_UNBOUND'); }
export function boundedFor(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(failure('PROJECT_CONTROL_TIMEOUT')), ms); })]).finally(() => clearTimeout(timer));
}
export function mathematicalUnsettled(record) {
  if (record.mutatesCore === false) return false;
  return CORE_MUTATIONS.has(record.operation) && (record.mathematicalUnsettled === true
    || record.outcome?.state === 'pending' || record.outcome?.failure?.runtime?.indeterminate === true);
}
export function resourceUnsettled(record) {
  return record.pending !== false || record.phase !== 'finished' || !record.cleanup?.confirmed || !record.settlement?.confirmed
    || !['succeeded', 'failed', 'not-started', 'pending'].includes(record.outcome?.state)
    || record.outcome?.failure?.runtime?.startOutcome === 'unknown' || record.outcome?.failure?.runtime?.cleanup?.confirmed === false;
}
export function coreUnsettled(record) { return mathematicalUnsettled(record) || resourceUnsettled(record); }
export function jobUnsettled(value) {
  return !['finished', 'failed', 'stopped', 'interrupted'].includes(value.state) || value.coordinatorActive !== false
    || value.cleanupPending !== false || value.runtimeCleanupPending !== false || value.indeterminate !== false
    || Object.hasOwn(value, 'candidateSettlement') && value.candidateSettlement !== null
    || value.finalizing !== false || value.coreTaskCreatePending !== false || value.coreTaskSettlementPending !== false || value.recoveryUnsettled === true;
}

// Own-data snapshot before authority awaits. No model, filesystem or Core access.
export function snapshotPlanData(value, errCode = 'PROJECT_INVALID_INPUT', depth = 0) {
  if (typeof value === 'string' || typeof value === 'boolean' || value === null || Number.isSafeInteger(value)) return value;
  if (!value || typeof value !== 'object' || types.isProxy(value) || depth > 10
    || (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) throw failure(errCode);
  const array = Array.isArray(value), keys = Reflect.ownKeys(value).filter(key => !(array && key === 'length'));
  if (keys.length > 2048 || array && keys.length !== value.length) throw failure(errCode);
  const entries = keys.map((key, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')
      || array && key !== String(index)) throw failure(errCode);
    return [key, snapshotPlanData(descriptor.value, errCode, depth + 1)];
  });
  return array ? entries.map(([, item]) => item) : Object.fromEntries(entries);
}

export function workerFor(p, { workerId }) {
  const worker = workersOf(p.meta).find(w => w.workerId === workerId);
  check(worker, 'PROJECT_WORKER_DENIED');
  return worker;
}
export function hasRecord(records, predicate) {
  for (const record of records.values()) if (predicate(record)) return true;
  return false;
}
