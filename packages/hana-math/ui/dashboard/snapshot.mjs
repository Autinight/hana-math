// Keep this document boundary independent of the live adapter and its routes.
import { validGraphProvenance } from './graph-provenance.mjs';

const MAX_BYTES = 1 << 20;
// Same admission limits as the exporting Project/Core graph.
const MAX_NODES = 2048, MAX_EDGES = 32768, MAX_PREDECESSORS = 128;
const MAX_BASE64 = 4 * Math.ceil(MAX_BYTES / 3);
const FACT_ID = /^[0-9a-f]{16}$/;
const INVALID = 'Invalid fact graph snapshot';
const check = condition => { if (!condition) throw new Error(INVALID); };
const hasShape = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const matches = (value, re) => typeof value === 'string' && re.test(value);
const integer = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const boundedList = (value, max) => Array.isArray(value) && value.length <= max;

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const text = v => typeof v === 'string';
const nonempty = v => text(v) && v.length > 0;

export function validCollaboration(value) {
  if (!hasShape(value, ['projectNotes', 'objectives']) || !text(value.projectNotes) || !Array.isArray(value.objectives)) return false;
  const ids = new Set(), members = new Set();
  for (const row of value.objectives) {
    if (!hasShape(row, ['objectiveId', 'title', 'statement', 'leader', 'members', 'notes', 'memory'])
      || !matches(row.objectiveId, ID) || ids.has(row.objectiveId) || !nonempty(row.title) || !nonempty(row.statement)
      || !text(row.notes) || !Array.isArray(row.members) || !(row.leader === null || row.members.includes(row.leader))
      || !Array.isArray(row.memory) || !row.memory.every(m => hasShape(m, ['id', 'author', 'time', 'content'])
        && matches(m.id, ID) && nonempty(m.author) && integer(m.time, 8.64e15) && text(m.content))) return false;
    ids.add(row.objectiveId);
    for (const name of row.members) {
      if (!nonempty(name) || members.has(name)) return false;
      members.add(name);
    }
  }
  return true;
}

const validPreds = ids => boundedList(ids, MAX_PREDECESSORS) && ids.every(id => matches(id, FACT_ID))
  && new Set(ids).size === ids.length;

// The index carries proof identities and separate dependency lists, not bodies.
// Only the selected proof must agree with the projected DAG; an alternative
// may cite a currently archived Fact.
export function validDashboardNode(n, { index = false, detailLoaded = false } = {}) {
  const keys = ['id', 'author', 'statement', 'predecessors', 'depth'];
  if (!index) keys.push('problem_id', 'proof', 'intuition');
  if (detailLoaded) keys.push('detailLoaded');
  const multiple = n != null && Object.hasOwn(n, 'proofs');
  if (multiple) keys.push('title', 'activeProofId', 'proofs');
  if (!hasShape(n, keys) || !matches(n.id, FACT_ID) || !text(n.author) || !nonempty(n.statement)
    || !integer(n.depth, Number.MAX_SAFE_INTEGER) || !validPreds(n.predecessors)
    || (!index && (!text(n.problem_id) || !nonempty(n.proof) || !text(n.intuition)))
    || (detailLoaded && n.detailLoaded !== false)) return false;
  if (!multiple) return true;
  if (!nonempty(n.title) || !matches(n.activeProofId, FACT_ID) || !boundedList(n.proofs, 4096)) return false;
  const proofKeys = ['proofId', 'author', 'objectiveId', 'predecessors'];
  if (!index) proofKeys.push('proof', 'intuition', 'externalRefs');
  const seen = new Set();
  for (const p of n.proofs) {
    if (!hasShape(p, proofKeys) || !matches(p.proofId, FACT_ID) || seen.has(p.proofId)
      || !nonempty(p.author) || !matches(p.objectiveId, ID) || !validPreds(p.predecessors) || p.predecessors.includes(n.id)) return false;
    if (!index && (!nonempty(p.proof) || !text(p.intuition) || !boundedList(p.externalRefs, 128)
      || !p.externalRefs.every(ref => ref !== null && typeof ref === 'object' && !Array.isArray(ref)))) return false;
    if (p.proofId === n.activeProofId && (p.author !== n.author || p.predecessors.length !== n.predecessors.length
      || p.predecessors.some((id, i) => id !== n.predecessors[i])
      || (!index && (p.proof !== n.proof || p.intuition !== n.intuition)))) return false;
    seen.add(p.proofId);
  }
  return seen.has(n.activeProofId);
}

export function decodeSnapshot(readResult) {
  // The bound Preview read returns the byte payload as {content, encoding:"base64", ...metadata}.
  const content = readResult?.content;
  check(readResult?.encoding === 'base64' && typeof content === 'string' && content.length <= MAX_BASE64
    && content.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(content));
  const binary = atob(content);
  check(binary.length > 0 && binary.length <= MAX_BYTES);
  return decodeSnapshotBytes(Uint8Array.from(binary, c => c.charCodeAt(0)));
}

export async function decodeSnapshotFile(file) {
  check(typeof file?.name === 'string' && /\.hanamathgraph$/i.test(file.name)
    && Number.isSafeInteger(file.size) && file.size > 0 && file.size <= MAX_BYTES);
  const bytes = new Uint8Array(await file.arrayBuffer());
  check(bytes.byteLength === file.size);
  return decodeSnapshotBytes(bytes);
}

function decodeSnapshotBytes(bytes) {
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const keys = ['schemaVersion', 'kind', 'projectId', 'asOf', 'capturedAt', 'graph'];
  if (value != null && Object.hasOwn(value, 'collaboration')) {
    check(validCollaboration(value.collaboration));
    keys.push('collaboration');
  }
  check(hasShape(value, keys)
    && value.schemaVersion === 1 && value.kind === 'hana-math.factgraph-snapshot'
    && matches(value.projectId, ID) && matches(value.asOf, /^[a-f0-9]{64}$/)
    && integer(value.capturedAt, 8.64e15));
  const g = value.graph;
  const hasSubgoals = g !== null && typeof g === 'object' && !Array.isArray(g)
    && (Object.hasOwn(g, 'subgoals') || Object.hasOwn(g, 'subgoal_edges'));
  const hasProvenance = g !== null && typeof g === 'object' && !Array.isArray(g)
    && Object.hasOwn(g, 'provenance');
  const hasCompletion = g !== null && typeof g === 'object' && !Array.isArray(g)
    && Object.hasOwn(g, 'completion_fact_ids');
  const graphKeys = ['nodes', 'edges', 'max_depth', ...(hasSubgoals ? ['subgoals', 'subgoal_edges'] : []), ...(hasProvenance ? ['provenance'] : []), ...(hasCompletion ? ['completion_fact_ids'] : [])];
  check(hasShape(g, graphKeys) && boundedList(g.nodes, MAX_NODES)
    && boundedList(g.edges, MAX_EDGES) && integer(g.max_depth, Math.max(0, g.nodes.length - 1)));
  if (hasSubgoals) {
    check(boundedList(g.subgoals, 256) && boundedList(g.subgoal_edges, 4096));
  }
  if (hasProvenance) check(validGraphProvenance(g.provenance));
  if (hasCompletion) {
    check(Array.isArray(g.completion_fact_ids) && g.completion_fact_ids.length > 0 && g.completion_fact_ids.length <= 64
      && g.completion_fact_ids.every(f => matches(f, FACT_ID))
      && new Set(g.completion_fact_ids).size === g.completion_fact_ids.length);
  }
  const nodes = new Map();
  for (const n of g.nodes) {
    check(validDashboardNode(n) && !nodes.has(n.id) && n.depth <= g.max_depth);
    nodes.set(n.id, n);
  }
  let max = 0;
  const edges = new Set();
  for (const n of nodes.values()) {
    let depth = 0;
    for (const id of n.predecessors) {
      check(matches(id, FACT_ID) && nodes.has(id));
      const key = id + n.id;
      check(!edges.has(key) && edges.size < MAX_EDGES);
      edges.add(key);
      depth = Math.max(depth, nodes.get(id).depth + 1);
    }
    // Each predecessor must be shallower, which also rules out cycles.
    check(n.depth === depth);
    max = Math.max(max, depth);
  }
  check(g.max_depth === max && g.edges.length === edges.size);
  for (const edge of g.edges) {
    check(hasShape(edge, ['source', 'target']) && matches(edge.source, FACT_ID) && matches(edge.target, FACT_ID)
      && edges.delete(edge.source + edge.target));
  }
  return value;
}

export function isReadOnlyPreview(context) {
  return context?.appId === 'hana-math' && context.providerId === 'app:hana-math/factgraph-snapshot'
    && typeof context.documentId === 'string' && context.documentId.length > 0
    && typeof context.viewId === 'string' && context.viewId.length > 0
    && Number.isSafeInteger(context.generation) && context.generation > 0
    && Array.isArray(context.capabilities) && context.capabilities.length === 1 && context.capabilities[0] === 'read';
}

export function samePreview(a, b) {
  return isReadOnlyPreview(b) && a.documentId === b.documentId && a.viewId === b.viewId && a.generation === b.generation;
}
