// Short-lived App task authority for trusted project-main Core calls only.
// Task completion is resource accounting, never a mathematical verdict.
import { randomUUID, createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';
import { PROJECT_CORE_OPERATIONS, PROJECT_FACT_DIGEST_BATCH, isProjectFactDigestBatchArguments } from './runtime/research-runtime.mjs';
import { runtimeFailureInfo, runtimeManagedIpcRefusal, takeProjectReadScratch, takeDashboardBusyFrame, takeDashboardGraphFallbackFrame, projectReadScratchOptions, projectDashboardFactgraphOptions,
  projectDashboardMemoryOptions, projectDashboardViewOptions, validProjectDashboardMemorySelection,
  validProjectDashboardReadArguments, projectExchangeOptions, takeSettledCoreExchange } from './runtime/research-runtime.mjs';
import { GRAPH_FACT_LIMIT, GRAPH_EDGE_LIMIT } from './project-graph.mjs';
import { isCanonicalFact, validateFactPage } from './fact-page.mjs';
import { validGraphProvenance } from './ui/dashboard/graph-provenance.mjs';
import { validDashboardNode } from './ui/dashboard/snapshot.mjs';

const settledReadScratch = new WeakMap(), settledDashboardExchange = new WeakMap(), recyclableReads = new WeakMap();
// Only the consumer of this instance's exact result can retire its Host task.
export function recycleSettledProjectRead(access, value, guard) {
  const proof = recyclableReads.get(value);
  if (!proof || proof.access !== access) return;
  recyclableReads.delete(value);
  return proof.recycle(guard);
}
export function takeDeliveredDashboardExchange(access, operation, value) {
  const proof = settledDashboardExchange.get(value);
  if (!proof || proof.access !== access || proof.operation !== operation) return null;
  settledDashboardExchange.delete(value);
  return proof.retire;
}
// Only this instance's exact returned (not persisted or copied) value can be consumed.
export function releaseValidatedProjectRead(access, value) {
  const proof = settledReadScratch.get(value);
  if (!proof || proof.access !== access || proof.view) return;
  settledReadScratch.delete(value);
  proof.release();
}
export function acceptDashboardViewRead(access, value) {
  const proof = settledReadScratch.get(value);
  if (!proof || proof.access !== access || !proof.view) return false;
  settledReadScratch.delete(value);
  return proof.release() === true;
}
// Unlike successful readbacks, these receipts carry no value. Only this exact
// durably failed operation can rearm the frame for a later authorized call.
const settledDashboardBusy = new WeakMap(), settledDashboardGraphFallback = new WeakMap();
export function acceptDashboardViewBusy(access, error) {
  const proof = settledDashboardBusy.get(error);
  if (!proof || proof.access !== access) return false;
  settledDashboardBusy.delete(error);
  return proof.release() === true;
}
export function acceptDashboardViewGraphFallback(access, error) {
  const proof = settledDashboardGraphFallback.get(error);
  if (!proof || proof.access !== access) return false;
  settledDashboardGraphFallback.delete(error);
  return proof.release() === true;
}
const reportedIpcRefusals = new WeakMap();
// Exact in-memory wrapper only; nothing is reconstructed from error fields or persisted state.
export function projectCoreManagedIpcRefusal(error) { return reportedIpcRefusals.get(error) ?? null; }

const APP = 'hana-math', CONTROL_MS = 15000, CALL_MS = 25000, CLEANUP_MS = 15000, RECYCLE_MS = 3000;
const MAX_JSON = 1 << 20;
const DASHBOARD_OPERATION = 'dashboard_factgraph', DASHBOARD_MEMORY = 'dashboard_memory';
const RECYCLABLE_READS = new Set(['fact_get', 'fact_list_page', 'objective_memory_search', 'objective_fact_history', DASHBOARD_MEMORY, DASHBOARD_OPERATION]);
// Ordinary onState acknowledgements still work, but cannot authorize recycling.
export const PROJECT_CORE_STATE_PERSISTED = Symbol('persisted Project Core operation');
// Canonical shape: nine JSON values per fact, four per dependency (reference
// and edge), plus fixed envelope/audit metadata. Byte budgets stay unchanged.
const DASHBOARD_JSON_NODES = 9 * GRAPH_FACT_LIMIT + 4 * GRAPH_EDGE_LIMIT + 256;
const OPS = new Set(PROJECT_CORE_OPERATIONS);
const ACTIVE_TASKS = new Set(['pending', 'running']);
const TERMINAL_TASKS = new Set(['completed', 'failed', 'canceled', 'aborted']);
const TASK_STATES = new Set([...ACTIVE_TASKS, ...TERMINAL_TASKS, 'paused', 'blocked', 'recovering']);
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/, AUTHOR = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/;
const LOCAL_CODES = new Set(['PROJECT_CORE_INVALID_BINDING', 'PROJECT_CORE_INVALID_INPUT', 'PROJECT_CORE_FORBIDDEN_OPERATION', 'PROJECT_CORE_BUSY', 'PROJECT_CORE_DISPOSED',
  'PROJECT_CORE_TIMEOUT', 'PROJECT_CORE_PERSISTENCE_FAILED', 'PROJECT_CORE_TASK_CREATE_FAILED', 'PROJECT_CORE_TASK_RECEIPT_INVALID', 'PROJECT_CORE_TASK_INACTIVE',
  'PROJECT_CORE_FACTORY_FAILED', 'PROJECT_CORE_CALL_FAILED', 'PROJECT_CORE_CLEANUP_FAILED', 'PROJECT_CORE_SETTLEMENT_FAILED', 'PROJECT_CORE_INVALID_RESULT']);
const object = (value) => value !== null && typeof value === 'object' && !isProxy(value) && !Array.isArray(value) && [null, Object.prototype].includes(Object.getPrototypeOf(value));
const fail = (code, cause) => Object.assign(new Error(code, cause ? { cause } : undefined), { code });
function check(ok, code) { if (!ok) throw fail(code); }
function jsonCopy(value, maximum = MAX_JSON, nodeLimit = maximum > MAX_JSON ? 32768 : 16384) {
  const ancestors = new Set(); let count = 0, bytes = 0;
  function add(text) { check(text.length <= maximum, 'PROJECT_CORE_INVALID_INPUT'); bytes += Buffer.byteLength(text); check(bytes <= maximum, 'PROJECT_CORE_INVALID_INPUT'); }
  function visit(item, depth) {
    check(++count <= nodeLimit && depth <= (maximum > MAX_JSON ? 24 : 16), 'PROJECT_CORE_INVALID_INPUT');
    if (item === null || typeof item === 'boolean' || typeof item === 'string' || typeof item === 'number' && Number.isFinite(item)) {
      if (typeof item === 'string') check(item.length <= maximum, 'PROJECT_CORE_INVALID_INPUT');
      add(JSON.stringify(item)); return;
    }
    check(!isProxy(item) && (object(item) || Array.isArray(item) && Object.getPrototypeOf(item) === Array.prototype) && !ancestors.has(item), 'PROJECT_CORE_INVALID_INPUT');
    add('{}');
    ancestors.add(item);
    const keys = Reflect.ownKeys(item).filter((key) => !(Array.isArray(item) && key === 'length'));
    if (Array.isArray(item)) check(keys.length === item.length, 'PROJECT_CORE_INVALID_INPUT');
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      check(typeof key === 'string' && descriptor.enumerable && Object.hasOwn(descriptor, 'value'), 'PROJECT_CORE_INVALID_INPUT');
      if (Array.isArray(item)) check(/^(0|[1-9][0-9]*)$/.test(key) && Number(key) < item.length, 'PROJECT_CORE_INVALID_INPUT');
      else { check(key.length <= maximum, 'PROJECT_CORE_INVALID_INPUT'); add(JSON.stringify(key)); }
      visit(descriptor.value, depth + 1);
    }
    ancestors.delete(item);
  }
  visit(value, 0); const encoded = JSON.stringify(value);
  check(Buffer.byteLength(encoded) <= maximum, 'PROJECT_CORE_INVALID_INPUT'); return JSON.parse(encoded);
}
// Shared bounded admission copy; call() still independently validates its input.
export function normalizeProjectCoreArguments(operation, args) {
  return argumentsOf(operation, args);
}
function argumentsOf(operation, args) {
  check(OPS.has(operation), 'PROJECT_CORE_FORBIDDEN_OPERATION');
  const value = jsonCopy(args); check(object(value), 'PROJECT_CORE_INVALID_INPUT');
  const spec = {
    fact_search: [['cursor', 'query', 'limit'], ['query']],
    objective_fact_get: [['factId', 'proofId', 'section', 'cursor'], ['factId']],
    objective_fact_search: [['query', 'limit', 'cursor'], ['query']],
    objective_fact_history: [['action', 'asOf', 'startSeq', 'endSeq', 'factId', 'factIds', 'proofId', 'section',
      'left', 'right', 'depth', 'mode', 'query', 'limit', 'cursor'], ['action']],
    objective_memory_search: [['objectiveId', 'query', 'cursor'], ['objectiveId', 'query']],
    objective_fact_graph: [['action', 'factId', 'factIds', 'proofId', 'depth', 'left', 'right', 'mode', 'cursor'], ['action']],
    objective_fact_prune: [['action', 'factIds', 'reason', 'query', 'limit', 'cursor'], ['action']],
    objective_fact_revoke: [['action', 'factId', 'proofId', 'reason'], ['action', 'factId']],
    fact_get: [['fact_id', 'proof_id'], ['fact_id']], fact_list: [[], []], fact_list_page: [['cursor', 'limit'], []],
    seed_mount_closure: [['sourceProjectId', 'sourceArtifactId', 'sourceContentHash', 'rootFactIds', 'facts', 'glossary'], ['sourceProjectId', 'sourceArtifactId', 'sourceContentHash', 'rootFactIds', 'facts']],
    seed_invalidate: [['factId', 'reason', 'evidenceSummary'], ['factId', 'reason']],
    seed_status: [[], []],
    graph_neighbors: [['view', 'cursor', 'anchorId', 'depth'], ['anchorId']],
    proof_artifact_extract: [['rootFactIds', 'artifactKind', 'targetStatement'], ['rootFactIds', 'artifactKind', 'targetStatement']],
    proof_artifact_check_validity: [['closureFactIds', 'factDigests'], ['closureFactIds']],
    proof_fact_evidence: [['factId'], ['factId']],
  }[operation];
  check(Object.keys(value).every((key) => spec[0].includes(key)) && spec[1].every((key) => Object.hasOwn(value, key)), 'PROJECT_CORE_INVALID_INPUT');
  if (operation === 'proof_fact_evidence') check(typeof value.factId === 'string' && FACT_ID_RE.test(value.factId), 'PROJECT_CORE_INVALID_INPUT');
  // Python remains the authority for the original business schemas. This boundary
  // rejects identity/path selectors without reimplementing Core's mathematical data.
  return value;
}
// Keep the completion requirement local to finalize, not every fact_get consumer.
const finalizeDetails = new WeakSet();
export function projectFinalizeFactArguments(factId) {
  const args = Object.freeze(argumentsOf('fact_get', { fact_id: factId }));
  finalizeDetails.add(args);
  return args;
}
function finalizeDigestResult(value, factIds) {
  const result = jsonCopy(value), digests = result?.factDigests;
  check(object(result) && Object.keys(result).length === 1 && object(digests) && Object.keys(digests).length === factIds.length
    && factIds.every(id => Object.hasOwn(digests, id) && typeof digests[id] === 'string' && digests[id].length === 64
      && /^[0-9a-f]{64}$/.test(digests[id])), 'PROJECT_CORE_INVALID_RESULT');
  return result;
}
function copyOperation(operation, value, maximum) {
  return jsonCopy(value, maximum, operation === DASHBOARD_OPERATION ? DASHBOARD_JSON_NODES : undefined);
}
function validExchangeResult(operation, projectId, input, value) {
  if (!object(value) || value.ok === false || Object.hasOwn(value, 'error') || Object.hasOwn(value, 'write_error')) return false;
  // The outer Project result path also checks these readbacks. A transport
  // change must not erase their original exchange before a failed validation.
  if (operation === 'fact_get') return isCanonicalFact(value) && value.fact_id === input.fact_id
    && typeof value.markdown === 'string' && value.markdown.length > 0;
  if (operation === 'fact_list_page') {
    try { validateFactPage(value, projectId, input); } catch { return false; }
  }
  return true;
}
function dashboardEnvelope(result, projectId, terminal, fields) {
  const expected = terminal ? [...fields, 'inventoryRevision'] : fields;
  check(object(result) && result.projectId === projectId
    && Object.keys(result).length === expected.length && expected.every(key => Object.hasOwn(result, key))
    && (!terminal || typeof result.inventoryRevision === 'string' && result.inventoryRevision.length === 64
      && /^[a-f0-9]{64}$/.test(result.inventoryRevision)), 'PROJECT_CORE_INVALID_RESULT');
}
const SUBGOAL_ID_RE = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;
const FACT_ID_RE = /^[a-f0-9]{16}$/;
const SUBGOAL_STATUS_SET = new Set(['active', 'solved', 'abandoned', 'delegated']);
const SUBGOAL_EDGE_KINDS = new Set(['fact_to_subgoal', 'subgoal_to_subgoal', 'subgoal_solved_by']);
function validSubgoalCounts(c) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  return object(c) && Object.keys(c).sort().join(',') === 'abandoned,active,delegated,solved,total'
    && Object.values(c).every(count)
    && c.active + c.solved + c.abandoned + c.delegated === c.total;
}
function validSubgoalOverlay(container) {
  const hasSg = Object.hasOwn(container, 'subgoals'), hasEdges = Object.hasOwn(container, 'subgoal_edges');
  if (!hasSg && !hasEdges) return true;
  if (!hasSg || !hasEdges) return false;
  const { subgoals, subgoal_edges: edges } = container;
  if (!Array.isArray(subgoals) || subgoals.length > 256 || !Array.isArray(edges) || edges.length > 4096) return false;
  const nodeKeys = 'abandonedReason,createdAt,delegatedProjectId,dependsOnFactIds,dependsOnSubgoalIds,depth,description,id,reopenCount,solvedFactIds,status,title,updatedAt';
  const count = n => Number.isSafeInteger(n) && n >= 0;
  for (const sg of subgoals) {
    if (!object(sg) || Object.keys(sg).sort().join(',') !== nodeKeys) return false;
    if (typeof sg.id !== 'string' || !SUBGOAL_ID_RE.test(sg.id)) return false;
    if (!SUBGOAL_STATUS_SET.has(sg.status)) return false;
    if (typeof sg.title !== 'string' || typeof sg.description !== 'string') return false;
    if (typeof sg.createdAt !== 'string' || typeof sg.updatedAt !== 'string') return false;
    if (sg.abandonedReason !== null && typeof sg.abandonedReason !== 'string') return false;
    if (sg.delegatedProjectId !== null && typeof sg.delegatedProjectId !== 'string') return false;
    if (!count(sg.depth) || !count(sg.reopenCount)) return false;
    if (!Array.isArray(sg.dependsOnFactIds) || !sg.dependsOnFactIds.every(x => typeof x === 'string' && FACT_ID_RE.test(x))) return false;
    if (!Array.isArray(sg.dependsOnSubgoalIds) || !sg.dependsOnSubgoalIds.every(x => typeof x === 'string' && SUBGOAL_ID_RE.test(x))) return false;
    if (!Array.isArray(sg.solvedFactIds) || !sg.solvedFactIds.every(x => typeof x === 'string' && FACT_ID_RE.test(x))) return false;
  }
  for (const e of edges) {
    if (!object(e) || Object.keys(e).sort().join(',') !== 'kind,source,target') return false;
    if (!SUBGOAL_EDGE_KINDS.has(e.kind) || typeof e.source !== 'string' || typeof e.target !== 'string') return false;
  }
  return true;
}
function validProvenanceOverlay(container) {
  if (!Object.hasOwn(container, 'provenance')) return true;
  const prov = container.provenance;
  if (!object(prov) || !validGraphProvenance(prov)) return false;
  for (const imp of prov.imports) {
    if (!object(imp) || typeof imp.importId !== 'string' || typeof imp.subgoalId !== 'string'
      || typeof imp.childProjectId !== 'string' || typeof imp.author !== 'string'
      || !['encapsulated', 'closure'].includes(imp.mode)
      || !Array.isArray(imp.importedParentFactIds) || !Array.isArray(imp.seedFactIds)
      || !Number.isSafeInteger(imp.closureCount) || !Array.isArray(imp.closure)) return false;
  }
  return true;
}
function dashboardResult(value, projectId, terminal, input = {}) {
  const result = copyOperation(DASHBOARD_OPERATION, value);
  if (input?.mode === 'index') {
    const page = result?.page;
    dashboardEnvelope(result, projectId, terminal, ['asOf', 'page', 'projectId']);
    const allowedPageKeys = new Set(['has_more', 'max_depth', 'next_offset', 'nodes', 'offset', 'returned', 'total_edges', 'total_nodes']);
    const rawPageKeys = object(page) ? Object.keys(page) : [];
    const extraPageKeys = rawPageKeys.filter(k => !allowedPageKeys.has(k));
    const hasCorePageKeys = allowedPageKeys.size === rawPageKeys.length - extraPageKeys.length;
    const validExtra = extraPageKeys.length === 0
      || (page?.offset === 0 && extraPageKeys.every(k => ['subgoals', 'subgoal_edges', 'provenance', 'pruned_count'].includes(k)));
    check(typeof result.asOf === 'string' && /^[a-f0-9]{64}$/.test(result.asOf)
      && object(page) && hasCorePageKeys && validExtra && validSubgoalOverlay(page) && validProvenanceOverlay(page)
      && (!Object.hasOwn(page, 'pruned_count') || (Number.isSafeInteger(page.pruned_count) && page.pruned_count >= 0))
      && Array.isArray(page.nodes) && page.nodes.length === page.returned
      && page.nodes.every(node => validDashboardNode(node, { index: true }))
      && Number.isSafeInteger(page.total_nodes) && page.total_nodes >= 0 && page.total_nodes <= GRAPH_FACT_LIMIT
      && Number.isSafeInteger(page.total_edges) && page.total_edges >= 0 && page.total_edges <= GRAPH_EDGE_LIMIT
      && Number.isSafeInteger(page.offset) && page.offset >= 0
      && Number.isSafeInteger(page.max_depth) && page.max_depth >= 0
      && typeof page.has_more === 'boolean'
      && (page.has_more ? Number.isSafeInteger(page.next_offset) && page.next_offset > page.offset : page.next_offset === null),
    'PROJECT_CORE_INVALID_RESULT');
    return result;
  }
  if (input?.mode === 'fact') {
    const detail = result?.fact;
    dashboardEnvelope(result, projectId, terminal, ['asOf', 'fact', 'projectId']);
    check(typeof result.asOf === 'string' && /^[a-f0-9]{64}$/.test(result.asOf)
      && validDashboardNode(detail), 'PROJECT_CORE_INVALID_RESULT');
    return result;
  }
  const graph = result?.graph;
  dashboardEnvelope(result, projectId, terminal, ['asOf', 'graph', 'projectId']);
  const allowedGraphKeys = new Set(['edges', 'max_depth', 'nodes']);
  const rawGraphKeys = object(graph) ? Object.keys(graph) : [];
  const extraGraphKeys = rawGraphKeys.filter(k => !allowedGraphKeys.has(k));
  const hasCoreGraphKeys = allowedGraphKeys.size === rawGraphKeys.length - extraGraphKeys.length;
  check(typeof result.asOf === 'string' && /^[a-f0-9]{64}$/.test(result.asOf)
    && object(graph) && hasCoreGraphKeys
    && extraGraphKeys.every(k => ['subgoals', 'subgoal_edges', 'provenance', 'pruned_count'].includes(k))
    && validSubgoalOverlay(graph) && validProvenanceOverlay(graph)
    && (!Object.hasOwn(graph, 'pruned_count') || (Number.isSafeInteger(graph.pruned_count) && graph.pruned_count >= 0))
    && Array.isArray(graph.nodes) && graph.nodes.length <= GRAPH_FACT_LIMIT
    && graph.nodes.every(node => object(node) && (!['title', 'proofs', 'activeProofId'].some(k => Object.hasOwn(node, k))
      || validDashboardNode(node)))
    && Array.isArray(graph.edges) && graph.edges.length <= GRAPH_EDGE_LIMIT
    && Number.isSafeInteger(graph.max_depth) && graph.max_depth >= 0, 'PROJECT_CORE_INVALID_RESULT');
  return result;
}
function dashboardMemoryResult(value, projectId, selection) {
  const result = jsonCopy(value), data = result?.data;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const keys = (v, expected) => object(v) && Object.keys(v).sort().join(',') === expected;
  dashboardEnvelope(result, projectId, Object.hasOwn(selection, 'terminal'), ['data', 'projectId']);
  if (selection.view === 'overview') {
    const hasSubgoals = object(data) && Object.hasOwn(data, 'subgoal_counts');
    const hasPruned = object(data) && Object.hasOwn(data, 'pruned_facts');
    const expectedOverviewKeys = [
      'channel_counts', 'facts', 'facts_by_author', 'facts_with_predecessors', 'project', 'updated_at', 'verdicts',
      ...(hasSubgoals ? ['subgoal_counts'] : []),
      ...(hasPruned ? ['pruned_facts'] : []),
    ].sort().join(',');
    check(keys(data, expectedOverviewKeys)
      && (!hasSubgoals || validSubgoalCounts(data.subgoal_counts))
      && (!hasPruned || count(data.pruned_facts))
      && data.project === projectId && count(data.facts) && count(data.facts_with_predecessors)
      && data.facts_with_predecessors <= data.facts && Number.isFinite(data.updated_at)
      && [data.channel_counts, data.facts_by_author, data.verdicts].every(v => object(v) && Object.values(v).every(count))
      && Object.keys(data.channel_counts).length === 10
      && Object.keys(data.channel_counts).every(kind => validProjectDashboardMemorySelection({ view: 'channel', kind })), 'PROJECT_CORE_INVALID_RESULT');
  } else if (selection.view === 'channels') {
    check(keys(data, 'channels') && Array.isArray(data.channels) && data.channels.length === 10
      && new Set(data.channels.map(c => c?.kind)).size === 10
      && data.channels.every(c => keys(c, 'count,kind,role') && count(c.count) && typeof c.role === 'string'
        && validProjectDashboardMemorySelection({ view: 'channel', kind: c.kind })), 'PROJECT_CORE_INVALID_RESULT');
  } else {
    check(keys(data, 'count,entries,kind') && data.kind === selection.kind && Array.isArray(data.entries)
      && data.entries.every(object) && data.count === data.entries.length, 'PROJECT_CORE_INVALID_RESULT');
  }
  return result;
}
function diagnostic(cause, fallback) {
  const runtime = runtimeFailureInfo(cause);
  return { code: runtime.code || (LOCAL_CODES.has(cause?.code) ? cause.code : fallback), runtime };
}
function bounded(promise, ms, code = 'PROJECT_CORE_TIMEOUT') {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail(code)), Math.max(1, ms)); })]).finally(() => clearTimeout(timer));
}

// onState receives a detached, bounded operation record (operationId + revision),
// not snapshot's instance wrapper. It must acknowledge durable persistence before
// task creation/Core execution. snapshot.current retains the last known result;
// pending includes unacknowledged resource/persistence work. No restart recovery.
// pending=false does not establish mutation/mathematical certainty; retain outcome.failure.runtime.indeterminate.
// Calls get 25s total for preparation/execution, then at most 5s for cleanup.
// A service owns one queue per source project. The main project queue has its
// own durable journal and admission rules, and never uses this in-memory pool.
export function createProjectCorePool(sdk, { author, createCore, assertOpen }) {
  const sources = new Map();
  function call(projectId, operation, args, authorize) {
    let source = sources.get(projectId);
    if (!source) {
      assertOpen();
      const access = createProjectCoreAccess(sdk, {
        projectId, author, createCore, onState: () => PROJECT_CORE_STATE_PERSISTED,
      });
      source = { access, tail: Promise.resolve() };
      sources.set(projectId, source);
    }
    const job = source.tail.then(async () => {
      assertOpen();
      if (authorize) await authorize();
      return source.access.call(operation, args);
    });
    source.tail = job.then(() => {}, () => {});
    return job;
  }

  async function dispose() {
    const results = await Promise.allSettled([...sources.values()].map(({ access }) => access.dispose()));
    sources.clear();
    const rejected = results.find(result => result.status === 'rejected');
    if (rejected) throw rejected.reason;
  }

  return { call, dispose };
}

export function createProjectCoreAccess(sdk, { projectId, author, createCore, onState } = {}) {
  check(typeof projectId === 'string' && ID.test(projectId) && typeof author === 'string' && AUTHOR.test(author), 'PROJECT_CORE_INVALID_BINDING');
  check(typeof createCore === 'function' && typeof onState === 'function'
    && ['create', 'get', 'complete', 'fail'].every((key) => typeof sdk?.tasks?.[key] === 'function'), 'PROJECT_CORE_INVALID_BINDING');
  let disposed = false, active = null, last = null, recycleInFlight = false, recycleCooldownUntil = 0;
  function recycleTask(taskId, guard) {
    if (disposed || recycleInFlight || Date.now() < recycleCooldownUntil) return;
    guard?.();
    if (typeof sdk.tasks.recycle !== 'function') return;
    recycleInFlight = true;
    try {
      return bounded(Promise.resolve(sdk.tasks.recycle(taskId)), RECYCLE_MS).then(receipt => {
        if (receipt?.ok !== true) recycleCooldownUntil = Date.now() + 60000;
      }).catch(() => {
        recycleCooldownUntil = Date.now() + 60000;
      }).finally(() => {
        recycleInFlight = false;
      });
    } catch {
      recycleInFlight = false;
      recycleCooldownUntil = Date.now() + 60000;
    } // Optional Host accounting never changes the operation outcome.
  }
  function snapshot() { return stateFor(active || last); }
  function stateFor(s) {
    return copyOperation(s?.meta.operation, { projectId, author, disposed, busy: active !== null, pending: s ? unresolved(s) : false,
      ownershipBlocked: s ? isOwnershipBlocked(s) : false,
      current: s?.meta || null, persistencePending: !!s?.writing, persistenceError: s?.persistenceError || null }, 2 * MAX_JSON);
  }
  function touch(s) { s.meta.revision++; s.meta.updatedAt = Date.now(); }
  function update(s, phase) { s.meta.phase = phase; s.meta.pending = phase !== 'finished'; touch(s); }
  function publish(s) {
    if (s.writing) return s.writing.then(() => s.persisted === s.meta.revision ? undefined : publish(s));
    const revision = s.meta.revision, packet = copyOperation(s.meta.operation, s.meta, 2 * MAX_JSON);
    let job;
    job = Promise.resolve().then(() => onState(packet)).then((receipt) => {
      check(receipt !== false && receipt?.ok !== false && !receipt?.error, 'PROJECT_CORE_PERSISTENCE_FAILED'); s.persisted = revision; s.persistenceError = null;
      if (receipt === PROJECT_CORE_STATE_PERSISTED) s.durableRevision = revision;
    }).catch((cause) => { s.persistenceFailedOnce = true; s.persistenceError = diagnostic(cause, 'PROJECT_CORE_PERSISTENCE_FAILED'); throw fail('PROJECT_CORE_PERSISTENCE_FAILED', cause); })
      .finally(() => { if (s.writing === job) s.writing = null; });
    s.writing = job;
    return job;
  }
  function track(s, promise) {
    let tracked;
    tracked = promise.finally(() => s.pending.delete(tracked));
    s.pending.add(tracked);
    return tracked;
  }
  function cancel(s, code) {
    if (!s.cancelled) { s.cancelled = true; s.cancelCode = code; s.controller.abort(); s.halt(); }
  }
  function live(s) {
    check(!disposed && !s.cancelled, s.cancelCode || 'PROJECT_CORE_DISPOSED');
    check(Date.now() < s.deadlineAt, 'PROJECT_CORE_TIMEOUT');
  }
  async function step(s, action, limit = CONTROL_MS) {
    live(s);
    try {
      const result = await Promise.race([bounded(Promise.resolve().then(() => { live(s); return action(); }), Math.min(limit, s.deadlineAt - Date.now())),
        s.interrupted.then(() => { throw fail(s.cancelCode || 'PROJECT_CORE_DISPOSED'); })]);
      live(s); return result;
    } catch (e) { if (e?.code === 'PROJECT_CORE_TIMEOUT') cancel(s, e.code); throw e; }
  }
  function task(s, receipt) {
    check(receipt && receipt.ok !== false && typeof receipt.taskId === 'string' && TASK_ID.test(receipt.taskId)
      && (!s.meta.taskId || receipt.taskId === s.meta.taskId) && receipt.pluginId === APP && receipt.scope === 'app' && receipt.delivery === 'none'
      && receipt.parentSessionId === null && receipt.parentSessionPath === null
      && TASK_STATES.has(receipt.status) && receipt.metadata?.controlId === s.meta.operationId && receipt.metadata.projectId === projectId && receipt.metadata.operation === s.meta.operation
      && (!s.recoveredFromList || receipt.metadata.externalId === s.meta.operationId),
    'PROJECT_CORE_TASK_RECEIPT_INVALID');
    // Narrower than launch authority: a missing or incompatible DTO field
    // preserves the task, without changing existing task/accounting semantics.
    if (RECYCLABLE_READS.has(s.meta.operation) && s.temporaryTask !== false) {
      s.temporaryTask = (!!s.meta.taskId || ACTIVE_TASKS.has(receipt.status)) && receipt.parentTaskId == null
        && receipt.handlerKey === null && receipt.retryable === false && receipt.metadata.externalId === s.meta.operationId;
    }
    return receipt;
  }
  function bindTask(s, receipt) {
    const created = task(s, receipt);
    s.meta.taskId = created.taskId;
    s.meta.taskCreation = 'confirmed';
    s.meta.taskStatus = created.status;
    s.meta.settlement = { state: 'not-started', confirmed: false, expected: null, failure: null };
    touch(s);
    return created;
  }
  function refreshFailure(s) {
    if (s.coreError) s.meta.outcome.failure = diagnostic(s.coreError, 'PROJECT_CORE_CALL_FAILED');
  }
  function isOwnershipBlocked(s) {
    refreshFailure(s);
    const runtime = s.meta.outcome.failure?.runtime;
    const unconfirmedCreate = s.createAttempted && !s.meta.taskId && s.meta.taskCreation !== 'failed';
    return !!(s.pending.size || s.writing || unconfirmedCreate
      || (s.core && !s.meta.cleanup.confirmed) || runtime?.startOutcome === 'unknown' || runtime?.cleanup?.confirmed === false);
  }
  function unresolved(s) {
    refreshFailure(s);
    const runtime = s.meta.outcome.failure?.runtime;
    const unconfirmedCreate = s.createAttempted && !s.meta.taskId && s.meta.taskCreation !== 'failed';
    return !!(s.meta.phase !== 'finished' || s.pending.size || s.writing || s.persisted !== s.meta.revision || unconfirmedCreate
      || s.core && !s.meta.cleanup.confirmed || s.meta.taskId && !s.meta.settlement.confirmed
      || runtime?.startOutcome === 'unknown' || runtime?.cleanup?.confirmed === false);
  }
  function release(s) {
    // Release active slot once execution/cleanup finished and Core/task ownership is settled,
    // even if Host task settlement or final audit persistence had a transient failure.
    if (active === s && !s.executing && !s.finishing && !isOwnershipBlocked(s)) active = null;
  }
  function late(s) {
    if (!s.cancelled && !disposed && !s.finalizationRequested) return;
    Promise.resolve(s.finishing).catch(() => {}).then(() => {
      if (!s.executing && (active === s || last === s) && unresolved(s)) return finish(s);
    }).catch(() => {});
  }
  async function finish(s) {
    if (s.finishing) return s.finishing;
    s.finalizationRequested = true;
    const deadline = Date.now() + CLEANUP_MS;
    const wait = (action) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return Promise.reject(fail('PROJECT_CORE_TIMEOUT'));
      return bounded(Promise.resolve().then(action), remaining);
    };
    const work = (async () => {
      try {
        // A late task/factory receipt may be cleaned, but can never start Core work.
        const creating = s.creating, factory = s.factory;
        if (creating) await wait(() => creating.catch(() => {}));
        if (factory) await wait(() => factory.catch(() => {}));
        if (!s.createAttempted) s.meta.taskCreation = 'not-attempted';
        // A lost create reply never authorizes a launch. A unique matching Host record
        // can still be settled after its identity is verified again by tasks.get.
        if (s.meta.taskCreation === 'unconfirmed' && typeof sdk.tasks.list === 'function') {
          const tasks = await wait(() => sdk.tasks.list());
          const matches = tasks.filter(row => row.metadata?.externalId === s.meta.operationId);
          if (matches.length === 1) {
            s.recoveredFromList = true;
            bindTask(s, matches[0]);
          }
        }
        if (s.core && !s.meta.cleanup.confirmed) {
          update(s, 'disposing');
          try { await wait(() => publish(s)); } catch {} // Still attempt release if persistence itself failed.
          if (!s.disposing) {
            const promise = track(s, Promise.resolve().then(() => s.core.dispose()).then((receipt) => {
              check(receipt !== false && receipt?.ok !== false && receipt?.confirmed !== false && receipt?.cleanupPending !== true, 'PROJECT_CORE_CLEANUP_FAILED');
              s.meta.cleanup = { confirmed: true, failure: null }; touch(s);
            }, (cause) => {
              s.meta.cleanup = { confirmed: false, failure: diagnostic(cause, 'PROJECT_CORE_CLEANUP_FAILED') }; touch(s); throw cause;
            }));
            s.disposing = promise;
            promise.finally(() => { if (s.disposing === promise) s.disposing = null; }).catch(() => {});
            promise.then(() => late(s), () => {});
          }
          const disposing = s.disposing;
          try { await wait(() => disposing); }
          catch (cause) { s.meta.cleanup = { confirmed: false, failure: diagnostic(cause, 'PROJECT_CORE_CLEANUP_FAILED') }; throw cause; }
        } else if (!s.core && !s.factory) s.meta.cleanup = { confirmed: !s.createAttempted || !!s.meta.taskId || s.meta.taskCreation === 'failed', failure: null };
        const calling = s.callPending;
        if (calling) await wait(() => calling.catch(() => {}));
        refreshFailure(s);
        const runtime = s.meta.outcome.failure?.runtime;
        check(!s.createAttempted || !!s.meta.taskId || s.meta.taskCreation === 'failed', 'PROJECT_CORE_TASK_CREATE_FAILED');
        check(!s.pending.size && s.meta.cleanup.confirmed && runtime?.startOutcome !== 'unknown' && runtime?.cleanup?.confirmed !== false, 'PROJECT_CORE_CLEANUP_FAILED');
        if (s.meta.taskId && !s.meta.settlement.confirmed) {
          const expected = s.meta.outcome.state === 'succeeded' ? 'completed' : 'failed';
          s.meta.settlement.expected = expected; s.meta.settlement.state = 'pending'; update(s, 'settling');
          try { await wait(() => publish(s)); } catch {} // Resource release must not depend on a healthy disk callback.
          let rawTask;
          try { rawTask = await wait(() => sdk.tasks.get(s.meta.taskId)); }
          catch (err) {
            if (['NOT_FOUND', 'TASK_NOT_FOUND'].includes(err?.code)) rawTask = null;
            else throw err;
          }
          if (rawTask === null) {
            s.meta.taskStatus = 'pruned'; s.meta.settlement.state = 'confirmed'; s.meta.settlement.confirmed = true;
          } else {
            const current = task(s, rawTask);
            s.meta.taskStatus = current.status;
            if (TERMINAL_TASKS.has(current.status)) {
              // Accept already-terminal tasks without deadlocking future calls.
              s.meta.settlement.state = 'confirmed'; s.meta.settlement.confirmed = true;
            } else {
              s.settlementPayload ||= { controlId: s.meta.operationId, projectId, operation: s.meta.operation,
                coreOutcome: s.meta.outcome.state, resourcesDisposed: true, ...(s.meta.outcome.failure ? { failure: s.meta.outcome.failure } : {}) };
              if (!s.settling) {
                const promise = track(s, Promise.resolve().then(() => sdk.tasks[expected === 'completed' ? 'complete' : 'fail'](s.meta.taskId, s.settlementPayload)).then((value) => {
                  const receipt = task(s, value);
                  // The Host can cancel a finalize read between get and complete.
                  check(receipt.status === expected || (s.finalizeRead && TERMINAL_TASKS.has(receipt.status)), 'PROJECT_CORE_SETTLEMENT_FAILED');
                  const result = receipt.result;
                  s.temporaryCompletion = s.temporaryTask && expected === 'completed' && receipt.status === expected && result?.controlId === s.meta.operationId
                    && result.projectId === projectId && result.operation === s.meta.operation && result.coreOutcome === 'succeeded' && result.resourcesDisposed === true;
                  s.meta.taskStatus = receipt.status; s.meta.settlement.state = 'confirmed'; s.meta.settlement.confirmed = true; touch(s); return receipt;
                }));
                s.settling = promise;
                promise.finally(() => { if (s.settling === promise) s.settling = null; }).catch(() => {});
                promise.then(() => late(s), () => {});
              }
              const settling = s.settling; await wait(() => settling);
            }
          }
          s.meta.settlement.state = 'confirmed'; s.meta.settlement.confirmed = true;
        } else if (!s.meta.taskId) s.meta.settlement = { state: 'not-required', confirmed: true, expected: null, failure: null };
        update(s, 'finished');
      } catch (cause) {
        if (s.meta.phase === 'settling') s.meta.settlement.failure = diagnostic(cause, 'PROJECT_CORE_SETTLEMENT_FAILED');
        s.meta.error ||= diagnostic(cause, 'PROJECT_CORE_CLEANUP_FAILED'); update(s, 'unsettled');
      }
      const recording = publish(s);
      try { await wait(() => recording); } catch (cause) { if (!s.meta.error) { s.meta.error = diagnostic(cause, 'PROJECT_CORE_PERSISTENCE_FAILED'); touch(s); } }
      if (s.finishing === work) s.finishing = null;
      release(s);
    })();
    s.finishing = work;
    return work;
  }
  function reported(s, cause) {
    const summary = s.meta.error || diagnostic(cause, 'PROJECT_CORE_CALL_FAILED');
    const error = fail(summary.code, cause); error.state = stateFor(s); error.runtime = summary.runtime;
    if (s.ipcRefusal?.summary === summary) reportedIpcRefusals.set(error, s.ipcRefusal.reason);
    return error;
  }
  function call(operation, args = {}) { return runCall(operation, args, false, arguments.length <= 2); }
  function callScoped(operation, args = {}, refinementScope = null) {
    return runCall(operation, args, false, arguments.length >= 2 && arguments.length <= 3, false, false, undefined, refinementScope);
  }
  function callReadScratch(operation, args = {}) { return runCall(operation, args, true, arguments.length <= 2); }
  // Separate internal method: broad operation dispatch/normalization never
  // accepts this operation. A future Project caller must authorize first.
  function dashboardFactgraph(args = {}) { return runCall(DASHBOARD_OPERATION, args, false, arguments.length <= 1, true); }
  function dashboardMemory(args) { return runCall(DASHBOARD_MEMORY, args, false, arguments.length === 1, false, true); }
  function dashboardViewRead(operation, args, guard) {
    const graph = operation === DASHBOARD_OPERATION, memory = operation === DASHBOARD_MEMORY;
    return runCall(operation, args, true, arguments.length === 3 && (graph || memory) && typeof guard === 'function', graph, memory, guard);
  }
  async function runCall(operation, args, captureScratch, validArity, dashboard = false, memory = false, viewGuard, refinementScope = null) {
    let input, scopeCopy = null;
    try {
      check(validArity, 'PROJECT_CORE_INVALID_INPUT');
      if (refinementScope !== null && refinementScope !== undefined) {
        scopeCopy = jsonCopy(refinementScope);
        check(object(scopeCopy) && typeof scopeCopy.branchId === 'string' && ID.test(scopeCopy.branchId)
          && Array.isArray(scopeCopy.allowedFactIds) && scopeCopy.allowedFactIds.every(f => typeof f === 'string' && /^[0-9a-f]{16}$/.test(f))
          && (scopeCopy.forbiddenFactIds === undefined || Array.isArray(scopeCopy.forbiddenFactIds) && scopeCopy.forbiddenFactIds.every(f => typeof f === 'string' && /^[0-9a-f]{16}$/.test(f))),
          'PROJECT_CORE_INVALID_INPUT');
      }
      viewGuard?.();
      if (operation === PROJECT_FACT_DIGEST_BATCH) {
        check(!captureScratch && isProjectFactDigestBatchArguments(projectId, args), 'PROJECT_CORE_FORBIDDEN_OPERATION');
        // The immutable brand must reach the one-shot runtime by identity.
        input = args;
      } else if (dashboard || memory) {
        input = jsonCopy(args);
        check(object(input) && validProjectDashboardReadArguments(operation, input, !!viewGuard), 'PROJECT_CORE_INVALID_INPUT');
      } else input = argumentsOf(operation, args);
      check(!disposed, 'PROJECT_CORE_DISPOSED'); if (active) release(active); check(!active, 'PROJECT_CORE_BUSY');
    } catch (cause) { cause.state = snapshot(); throw cause; }
    const operationId = `control-${randomUUID()}`;
    let halt;
    const s = { meta: { operationId, runId: operationId, projectId, author, role: 'main', operation, revision: 0,
      argumentsDigest: createHash('sha256').update(JSON.stringify(input)).digest('hex'), createdAt: Date.now(), updatedAt: Date.now(), phase: 'preparing', pending: true, taskId: null,
      taskCreation: 'not-attempted', taskStatus: null, outcome: { state: 'not-started' }, cleanup: { confirmed: true, failure: null },
      settlement: { state: 'not-required', confirmed: true, expected: null, failure: null }, error: null },
      finalizeRead: operation === PROJECT_FACT_DIGEST_BATCH || (operation === 'fact_get' && finalizeDetails.has(args)),
      pending: new Set(), persisted: -1, writing: null, controller: new AbortController(), interrupted: new Promise((resolve) => { halt = resolve; }),
      deadlineAt: Date.now() + CALL_MS, halt: () => halt(), cancelled: false, executing: true, core: null };
    active = last = s;
    let primary, coreAttempt, rawValue, transientValue, failedWhileLive = false;
    try {
      s.meta.taskCreation = 'pending'; update(s, 'creating'); await step(s, () => publish(s));
      await step(s, () => {
        const promise = track(s, Promise.resolve().then(() => {
          live(s); viewGuard?.(); s.createAttempted = true;
          return sdk.tasks.create({ scope: 'app', delivery: 'none', label: 'Math project Core operation', externalId: operationId,
            metadata: { controlId: operationId, projectId, operation } });
        }).then(receipt => bindTask(s, receipt)).catch((cause) => {
          const refused = ['APP_CAPABILITY_DENIED', 'CAPABILITY_DENIED', 'APP_SDK_HOST_UNSUPPORTED'].includes(cause?.code);
          s.meta.taskCreation = !s.createAttempted ? 'not-attempted' : (refused ? 'failed' : 'unconfirmed');
          s.meta.error ||= diagnostic(cause, 'PROJECT_CORE_TASK_CREATE_FAILED'); touch(s); throw cause;
        }));
        s.creating = promise;
        promise.finally(() => { s.creating = null; late(s); }).catch(() => {}); return promise;
      });
      await step(s, () => publish(s));
      const current = task(s, await step(s, () => sdk.tasks.get(s.meta.taskId)));
      check(ACTIVE_TASKS.has(current.status), 'PROJECT_CORE_TASK_INACTIVE');
      s.meta.taskStatus = current.status; update(s, 'core-pending'); await step(s, () => publish(s));
      await step(s, () => {
        s.meta.cleanup = { confirmed: false, failure: null }; touch(s);
        const promise = track(s, Promise.resolve().then(() => { live(s); viewGuard?.(); return createCore({ taskId: s.meta.taskId }); }).then((core) => {
          check(core && typeof core.call === 'function' && typeof core.dispose === 'function', 'PROJECT_CORE_FACTORY_FAILED');
          s.core = core; s.meta.cleanup = { confirmed: false, failure: null }; touch(s); return core;
        }));
        s.factory = promise; promise.finally(() => { s.factory = null; late(s); }).catch(() => {}); return promise;
      });
      s.meta.outcome = { state: 'pending' }; update(s, 'calling'); await step(s, () => publish(s));
      await step(s, () => {
        const promise = track(s, Promise.resolve().then(() => {
          // View revocation stops admission/launch, not validation and settlement
          // of a command that has already been launched by the App.
          live(s); viewGuard?.();
          const options = viewGuard ? projectDashboardViewOptions(operation, s.controller.signal, viewGuard)
            : dashboard ? projectDashboardFactgraphOptions(s.controller.signal)
            : memory ? projectDashboardMemoryOptions(s.controller.signal)
            : captureScratch ? projectReadScratchOptions(s.controller.signal) : projectExchangeOptions(s.controller.signal, scopeCopy);
          coreAttempt = s.core.call({ projectId, runId: operationId, role: 'main', author }, operation, input, undefined, options);
          return coreAttempt;
        }).then((value) => {
          let result; try {
            result = dashboard ? dashboardResult(value, projectId, Object.hasOwn(input, 'terminal'), input)
              : memory ? dashboardMemoryResult(value, projectId, input)
              : operation === PROJECT_FACT_DIGEST_BATCH ? finalizeDigestResult(value, input.fact_ids) : jsonCopy(value);
          } catch (cause) { throw fail('PROJECT_CORE_INVALID_RESULT', cause); }
          rawValue = value;
          // Keep shared prose and transient search rankings out of Core operation state.
          if (memory || viewGuard || operation === 'objective_memory_search' || operation === 'objective_fact_history') {
            transientValue = result; s.meta.outcome = { state: 'succeeded' };
          }
          else s.meta.outcome = { state: 'succeeded', result };
          touch(s); return result;
        }).catch((cause) => { s.coreError = cause; s.meta.outcome = { state: 'failed', failure: diagnostic(cause, 'PROJECT_CORE_CALL_FAILED') }; touch(s); throw cause; }));
        s.callPending = promise; promise.finally(() => { s.callPending = null; late(s); }).catch(() => {}); return promise;
      }, CALL_MS);
    } catch (cause) {
      primary = cause;
      // Latch before cancel() seals the failed call for normal cleanup. A
      // timeout, disposal or guard failure is not the Core's busy receipt.
      failedWhileLive = !!viewGuard && !disposed && !s.cancelled && !s.meta.error && cause === s.coreError;
      if (!s.meta.error) {
        const summary = s.meta.error = diagnostic(cause, 'PROJECT_CORE_CALL_FAILED');
        if (summary.code === 'RESEARCH_RUNTIME_CAPACITY' && cause === s.coreError) {
          const reason = runtimeManagedIpcRefusal(s.core, coreAttempt, cause, operation);
          if (reason !== null) s.ipcRefusal = { summary, reason };
        }
      }
      cancel(s, LOCAL_CODES.has(cause?.code) ? cause.code : 'PROJECT_CORE_CALL_FAILED'); touch(s);
    }
    try { await finish(s); }
    catch (cause) { primary ||= cause; s.meta.error ||= diagnostic(cause, 'PROJECT_CORE_CLEANUP_FAILED'); update(s, 'unsettled'); }
    finally { s.executing = false; release(s); }
    if (!primary && !disposed && !s.cancelled && !unresolved(s) && s.meta.outcome.state === 'succeeded') {
      const completed = !s.meta.error && s.meta.settlement.confirmed && s.meta.settlement.expected === 'completed'
        && s.meta.taskStatus === 'completed' && s.meta.cleanup.confirmed;
      // A terminal or pruned task releases resources, but only completion authorizes a target.
      if (s.finalizeRead && !completed) throw reported(s, fail('PROJECT_CORE_SETTLEMENT_FAILED'));
      const value = copyOperation(operation, transientValue ?? s.meta.outcome.result);
      const recyclable = s.temporaryCompletion && s.durableRevision === s.meta.revision;
      const valid = completed && !s.persistenceFailedOnce && (!captureScratch || recyclable) && validExchangeResult(operation, projectId, input, value);
      if (captureScratch && completed && object(value)) {
        const retire = takeProjectReadScratch(s.core, coreAttempt, operation, rawValue);
        if (retire) settledReadScratch.set(value, { access, view: !!viewGuard, release: () => !disposed && !s.cancelled && retire() });
      } else if (!captureScratch && valid) {
        // Completed task and final audit. Dashboard still needs its specific
        // consumer's validation/authorization; never expose this proof as data.
        const retire = takeSettledCoreExchange(s.core, coreAttempt, operation, rawValue);
        if (retire && (dashboard || memory)) settledDashboardExchange.set(value, { access, operation,
          retire: guard => retire(() => !disposed && !s.cancelled && guard() === true) });
        else if (retire) await retire(() => !disposed && !s.cancelled);
      }
      if (recyclable && valid) {
        const taskId = s.meta.taskId;
        recyclableReads.set(value, { access, recycle: guard => recycleTask(taskId, guard) });
      }
      return value;
    }
    const error = reported(s, primary || fail(disposed ? 'PROJECT_CORE_DISPOSED' : 'PROJECT_CORE_CLEANUP_FAILED'));
    if (failedWhileLive && !disposed && !s.persistenceFailedOnce && !unresolved(s) && s.meta.outcome.state === 'failed'
      && s.meta.taskStatus === 'failed' && s.meta.settlement.expected === 'failed' && s.meta.settlement.confirmed && s.meta.cleanup.confirmed) {
      const release = takeDashboardBusyFrame(s.core, coreAttempt, operation, primary);
      if (release) settledDashboardBusy.set(error, { access, release });
      else {
        const graphRelease = takeDashboardGraphFallbackFrame(s.core, coreAttempt, operation, primary);
        if (graphRelease) settledDashboardGraphFallback.set(error, { access, release: graphRelease });
      }
    }
    throw error;
  }
  async function dispose() {
    disposed = true;
    const s = active || (last && unresolved(last) ? last : null);
    if (s) { cancel(s, 'PROJECT_CORE_DISPOSED'); await finish(s); }
    const state = snapshot();
    if (state.pending) { const error = fail('PROJECT_CORE_CLEANUP_FAILED'); error.state = state; throw error; }
    return state;
  }
  const access = Object.freeze({ call, callScoped, callReadScratch, dashboardFactgraph, dashboardMemory, dashboardViewRead, snapshot, dispose });
  return access;
}
