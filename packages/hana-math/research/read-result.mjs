// Validate observations before releasing a Worker exchange. Never trust a count,
// a page flag or a successful process exit as evidence of a complete response.
import { MODEL_TOOL_TEXT_BYTES } from '../fact-page.mjs';

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v, names) => record(v) && Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k));
const natural = v => Number.isSafeInteger(v) && v >= 0;
const id = v => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);
const ids = v => Array.isArray(v) && v.every(id) && v.length === new Set(v).size;
const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
const sha = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const corePosition = v => typeof v === 'string' && /^p[0-9]{1,10}_[0-9]{1,10}_[0-9a-f]{64}$/.test(v);
export const notePosition = v => typeof v === 'string' && /^n[0-9]{1,10}_[0-9]{1,10}_[0-9a-f]{64}$/.test(v);
const fact = (v, mode, depth) => keys(v, ['fact_id', 'depth', 'predecessors',
  ...(mode === 'full' ? ['statement'] : []), ...(depth == null ? [] : ['hop'])])
  && id(v.fact_id) && natural(v.depth) && ids(v.predecessors)
  && (mode !== 'full' || typeof v.statement === 'string' && !!v.statement.trim())
  && (depth == null || natural(v.hop) && v.hop <= depth);
const counts = (v, names) => keys(v.counts, names) && names.every(k => Array.isArray(v[k])
  && v[k].every(record) && natural(v.counts[k]) && v.counts[k] >= v[k].length);

function validFragment(op, args, f) {
  if (!record(f) || !keys(f, ['group', 'index', 'field', 'encoding', 'start', 'end', 'total', 'text', 'hasMore',
    ...('id' in f ? ['id'] : []), ...('fields' in f ? ['fields'] : [])])) return false;
  if (!natural(f.index) || !natural(f.start) || !natural(f.end) || !natural(f.total)
      || f.start >= f.end || f.end > f.total || f.hasMore !== (f.end < f.total)
      || typeof f.text !== 'string' || !f.text.isWellFormed() || [...f.text].length !== f.end - f.start
      || ('fields' in f && (f.start !== 0 || !record(f.fields)))
      || (f.field === null ? f.encoding !== 'json' : f.encoding !== 'text' || typeof f.field !== 'string')) return false;
  if (op === 'gm_get') return f.group === 'entry' && f.id === args.id && id(f.id) && f.index === 0
    && [null, 'claim', 'evidence'].includes(f.field) && (!f.fields || f.fields.id === f.id);
  if (op === 'local_memory_read') return f.group === 'entries' && [null, 'text'].includes(f.field);
  if (op === 'graph_neighbors' && f.group === 'anchor' && (f.id !== args.anchorId || f.index !== 0)) return false;
  const group = { fact_graph_map: ['facts', 'activeSubgoals', 'abandonedSubgoals', 'delegatedSubgoals', 'solvedSubgoals'],
    graph_neighbors: ['anchor', 'facts', 'subgoals', 'memories', 'edges'],
    fact_closure: ['nodes'], fact_search: ['results'] }[op];
  if (!group?.includes(f.group)) return false;
  if (f.field === null) return true;
  if (f.field !== 'statement' || !id(f.id) || !['facts', 'nodes', 'anchor', 'results'].includes(f.group)) return false;
  if (op !== 'graph_neighbors' && op !== 'fact_search' && args.mode !== 'full') return false;
  if (f.start > 0) return true;
  if (op === 'fact_search') return keys(f.fields, ['fact_id', 'score']) && f.fields.fact_id === f.id
    && Number.isFinite(f.fields.score) && f.fields.score > 0;
  return f.fields?.fact_id === f.id && fact(f.fields, 'structure', op === 'graph_neighbors' ? args.depth ?? 1 : null);
}

export function readPage(op, args, value) {
  if (!record(value) || Buffer.byteLength(JSON.stringify(value)) > MODEL_TOOL_TEXT_BYTES) return null;
  if (!Object.hasOwn(value, 'complete')) {
    if (args.cursor != null && !(op === 'local_memory_read' && notePosition(args.cursor) && args.cursor.split('_')[1] === '0')) return null;
    return { data: value, paged: false };
  }
  const { complete, hasMore, nextCursor, version, fragment, ...data } = value;
  const valid = op === 'local_memory_read' ? notePosition : corePosition;
  if (complete !== false || !sha(version) || typeof hasMore !== 'boolean'
    || (hasMore ? !valid(nextCursor) || nextCursor === args.cursor : nextCursor !== null || !args.cursor)
    || args.cursor != null && !valid(args.cursor)) return null;
  if (fragment !== undefined && (!validFragment(op, args, fragment)
    || fragment.hasMore && !hasMore || (args.cursor ? Number(args.cursor.split('_')[1]) : 0) !== fragment.start)) return null;
  if (fragment === undefined && (op === 'gm_get' || op === 'local_memory_read' || Number(args.cursor?.split('_')[1] ?? 0))) return null;
  if (op === 'fact_graph_map' || op === 'fact_closure' || op === 'graph_neighbors') data.version = version;
  return { data, paged: true, fragment };
}

function diffMatches(args, v) {
  const groups = ['shared', 'left_only', 'right_only'];
  if (!keys(v, ['left_roots', 'right_roots', 'metrics', 'delta', 'jaccard_overlap', 'shared_count', 'left_only_count',
    'right_only_count', ...groups, 'truncated']) || !same(v.left_roots, args.left) || !same(v.right_roots, args.right)
    || !ids(v.left_roots) || !ids(v.right_roots) || typeof v.truncated !== 'boolean'
    || !groups.every(g => ids(v[g]) && natural(v[g + '_count']) && v[g + '_count'] >= v[g].length)
    || !ids(groups.flatMap(g => v[g])) || v.truncated !== groups.some(g => v[g].length < v[g + '_count'])
    || !keys(v.metrics, ['left', 'right']) || !keys(v.delta, ['total_facts', 'depth', 'proof_chars'])) return false;
  const union = v.shared_count + v.left_only_count + v.right_only_count;
  return union > 0 && Number.isFinite(v.jaccard_overlap) && Math.abs(v.jaccard_overlap - v.shared_count / union) <= 0.000051
    && ['left', 'right'].every(side => {
      const m = v.metrics[side];
      return keys(m, ['total_facts', 'shared_facts', 'unique_facts', 'depth', 'proof_chars']) && Object.values(m).every(natural)
        && m.shared_facts === v.shared_count && m.unique_facts === v[side + '_only_count']
        && m.total_facts === m.shared_facts + m.unique_facts && m.total_facts >= args[side].length
        && (v.truncated || args[side].every(x => v.shared.includes(x) || v[side + '_only'].includes(x)));
    }) && Object.keys(v.delta).every(k => v.delta[k] === v.metrics.right[k] - v.metrics.left[k]);
}

export function graphResultMatches(op, args, { data: v, paged, fragment }) {
  if (op === 'fact_diff') return !paged && diffMatches(args, v);
  if (!sha(v.version) || v.truncated !== paged) return false;
  if (op === 'graph_neighbors') {
    const groups = ['facts', 'subgoals', 'memories', 'edges'];
    if (!keys(v, ['anchor', 'depth', 'view', ...groups, 'counts', 'truncated', 'version'])
      || !counts(v, groups) || v.view !== (args.view ?? 'all') || v.depth !== (args.depth ?? 1)
      || !natural(v.depth) || v.depth < 1 || v.anchor?.id !== args.anchorId
      || v.anchor.kind !== (id(args.anchorId) ? 'fact' : 'subgoal')) return false;
    const anchor = v.anchor.node;
    if (anchor === undefined ? !paged || !keys(v.anchor, ['kind', 'id'])
      : !keys(v.anchor, ['kind', 'id', 'node']) || anchor?.hop !== 0
        || (v.anchor.kind === 'fact' ? !fact(anchor, 'full', 0) || anchor.fact_id !== args.anchorId : anchor.subgoalId !== args.anchorId)) return false;
    return v.facts.every(f => fact(f, 'full', v.depth) && f.hop > 0 && f.fact_id !== args.anchorId)
      && [...v.subgoals, ...v.memories].every(n => natural(n.hop) && n.hop > 0 && n.hop <= v.depth)
      && v.edges.every(e => keys(e, ['from', 'to', 'relation']) && Object.values(e).every(s => typeof s === 'string'))
      && (!['dependencies', 'dependents'].includes(v.view) || !v.memories.length)
      && (v.view !== 'notes' || !v.facts.length && !v.subgoals.length);
  }
  if (v.mode !== (args.mode ?? 'structure') || !['full', 'structure'].includes(v.mode)) return false;
  if (op === 'fact_graph_map') {
    const groups = ['facts', 'activeSubgoals', 'abandonedSubgoals', 'delegatedSubgoals', 'solvedSubgoals'];
    return keys(v, ['mode', ...groups, 'counts', 'truncated', 'version']) && counts(v, groups)
      && v.facts.every(f => fact(f, v.mode)) && (args.include_solved_subgoals === true || !v.solvedSubgoals.length);
  }
  if (!keys(v, ['mode', 'roots', 'closure', 'size', 'depth', 'proof_chars', 'nodes', 'truncated', 'version'])
    || !same(v.roots, args.fact_ids) || !ids(v.roots) || !ids(v.closure) || !natural(v.size)
    || !natural(v.depth) || !natural(v.proof_chars) || !Array.isArray(v.nodes) || v.size < v.closure.length
    || !v.nodes.every(n => fact(n, v.mode))) return false;
  if (fragment) return !v.nodes.length && same(v.closure, fragment.start ? [] : [fragment.id]);
  if (!same(v.closure, v.nodes.map(n => n.fact_id)) || !v.nodes.length) return false;
  if (paged) return true;
  const seen = new Map();
  for (const n of v.nodes) {
    if (!n.predecessors.every(p => seen.has(p)) || n.depth !== Math.max(-1, ...n.predecessors.map(p => seen.get(p))) + 1) return false;
    seen.set(n.fact_id, n.depth);
  }
  return v.size === seen.size && v.roots.every(x => seen.has(x)) && v.depth === Math.max(...seen.values());
}
