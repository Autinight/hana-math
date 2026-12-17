"""Read visible graph data under the project lock. The dispatcher pages these values."""
from __future__ import annotations

from collections import Counter, defaultdict, deque
import json
from pathlib import Path
import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

from hana_math_engine.core.bm25 import bm25_scores, tokenize
from hana_math_engine.core.factgraph import fact_sections, parse_frontmatter, statement_of

from . import memory as _memory
from . import subgoal as _subgoal
from . import subproject as _subproject

ABANDONED_TOMBSTONE_BYTES = 200
MAX_PRUNE_FACT_IDS = 64
MAX_PREVIEW_HINTS = 16
_FID_RE = re.compile(r'[0-9a-f]{16}')


class GraphNavError(Exception):
    """Domain error translated to ``research.Rejected`` by the dispatcher."""
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _one_line(text: str, max_bytes: int) -> str:
    collapsed = ' '.join(text.split())
    return _memory.truncate_utf8(collapsed, max_bytes)


def _is_fact_revoked(
    root: Path,
    fid: str,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
) -> bool:
    rel = Path('fact_graph') / '_revoked' / f'{fid}.md'
    if inventory is not None:
        return rel in inventory
    return (root / rel).exists()


def _author_of(raw: str) -> str:
    """Extract frontmatter ``author`` line from a serialized fact file."""
    lines = raw.splitlines()
    if not lines or lines[0].strip() != '---':
        return ''
    for line in lines[1:]:
        if line.strip() == '---':
            break
        if line.startswith('author:'):
            return line.split(':', 1)[1].strip()
    return ''


def _load_active_facts(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    allowed_fact_ids: Optional[Set[str]] = None,
) -> Dict[str, Dict[str, Any]]:
    raw_by_id: Dict[str, str] = {}
    if inventory is not None:
        facts_dir = Path('fact_graph/facts')
        revoked_dir = Path('fact_graph/_revoked')
        for rel in sorted(inventory.keys(), key=lambda p: p.as_posix()):
            if rel.parent != facts_dir or rel.suffix != '.md':
                continue
            fid = rel.stem
            if not _FID_RE.fullmatch(fid):
                continue
            if allowed_fact_ids is not None and fid not in allowed_fact_ids:
                continue
            if (revoked_dir / rel.name) in inventory:
                continue
            raw_by_id[fid] = inventory[rel].decode('utf-8')
    else:
        facts_dir = root / 'fact_graph' / 'facts'
        revoked_dir = root / 'fact_graph' / '_revoked'
        if facts_dir.exists():
            for path in sorted(facts_dir.glob('*.md'), key=lambda p: p.name):
                fid = path.stem
                if not _FID_RE.fullmatch(fid):
                    continue
                if allowed_fact_ids is not None and fid not in allowed_fact_ids:
                    continue
                if (revoked_dir / path.name).exists():
                    continue
                data = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
                raw_by_id[fid] = data.decode('utf-8')

    parsed: Dict[str, Dict[str, Any]] = {}
    for fid, raw in raw_by_id.items():
        meta = parse_frontmatter(raw)
        raw_preds = meta['predecessors']
        if not all(isinstance(p, str) and _FID_RE.fullmatch(p) for p in raw_preds):
            raise GraphNavError('invalid_fact', f'cannot confirm direct predecessors for {fid}')
        preds = list(dict.fromkeys(
            p for p in raw_preds if allowed_fact_ids is None or p in allowed_fact_ids
        ))
        try:
            parts = fact_sections(raw)
        except ValueError as error:
            raise GraphNavError('invalid_fact', f'{fid}: {error}') from None
        parsed[fid] = {
            'fact_id': fid,
            'author': _author_of(raw),
            'predecessors': preds,
            'statement': parts['statement'],
            'proof_chars': len(parts['proof']),
            'depth': 0,
        }

    # Iterative Kahn traversal also handles chains longer than Python's call stack.
    pending = {}
    children = defaultdict(list)
    for fid, entry in parsed.items():
        pending[fid] = 0
        for pred in entry['predecessors']:
            if pred in parsed:
                pending[fid] += 1
                children[pred].append(fid)
    queue = deque(fid for fid in parsed if not pending[fid])
    while queue:
        fid = queue.popleft()
        for child in children[fid]:
            parsed[child]['depth'] = max(parsed[child]['depth'], parsed[fid]['depth'] + 1)
            pending[child] -= 1
            if not pending[child]:
                queue.append(child)
    if any(pending.values()):
        raise GraphNavError('invalid_graph', 'cannot determine depth in a cyclic fact graph')
    return parsed


def _load_model_memories(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> List[Tuple[str, Dict[str, Any]]]:
    """Load non-verification model-visible entries (latest-only for overwrite kinds)."""
    latest_status = _memory._latest_status_map(
        root, inventory=inventory, read_file_bytes=read_file_bytes,
    )
    items: List[Tuple[str, Dict[str, Any]]] = []
    for kind in _memory.MODEL_GLOBAL_KINDS:
        entries = _memory._channel_entries(
            root, kind, latest_status,
            inventory=inventory, read_file_bytes=read_file_bytes,
            latest_only=(kind in _memory.OVERWRITE_GLOBAL_KINDS),
        )
        for entry in entries:
            items.append((kind, entry))
    return items


def _active_memory_counts(
    memories: List[Tuple[str, Dict[str, Any]]],
    active_subgoal_ids: Set[str],
) -> Counter:
    counts: Counter = Counter()
    if not active_subgoal_ids:
        return counts
    for kind, entry in memories:
        if kind in _memory.OVERWRITE_GLOBAL_KINDS:
            continue
        if entry.get('status') == 'verified':
            continue
        sg_id = _memory.entry_subgoal_id(entry)
        if sg_id in active_subgoal_ids:
            counts[sg_id] += 1
    return counts


def fact_graph_map(
    root: Path,
    *,
    mode: str = 'structure',
    include_solved_subgoals: bool = False,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    allowed_fact_ids: Optional[Set[str]] = None,
    include_subgoals: bool = True,
) -> Dict[str, Any]:
    """Build the compact flat DAG minimap (solid facts + dashed active subgoals + tombstones)."""
    facts_by_id = _load_active_facts(
        root, inventory=inventory, read_file_bytes=read_file_bytes, allowed_fact_ids=allowed_fact_ids,
    )
    if include_subgoals:
        store = _subgoal.load_store(root, inventory=inventory, read_file_bytes=read_file_bytes)
        subgoals = store['subgoals']
        memories = _load_model_memories(root, inventory=inventory, read_file_bytes=read_file_bytes)
    else:
        subgoals = []
        memories = []

    active_records = [sg for sg in subgoals if sg['status'] == 'active']
    abandoned_records = [sg for sg in subgoals if sg['status'] == 'abandoned']
    delegated_records = [sg for sg in subgoals if sg['status'] == 'delegated']
    solved_records = [sg for sg in subgoals if sg['status'] == 'solved']

    active_ids = {sg['subgoalId'] for sg in active_records}
    mem_counts = _active_memory_counts(memories, active_ids)

    fact_nodes = [
        _summarize_fact_node(f, mode=mode)
        for f in sorted(facts_by_id.values(), key=lambda item: (item['depth'], item['fact_id']))
    ]
    active_nodes = [
        {
            'subgoalId': sg['subgoalId'],
            'title': sg['title'],
            'dependsOnFactIds': list(sg['dependsOnFactIds']),
            'dependsOnSubgoalIds': list(sg['dependsOnSubgoalIds']),
            'activeMemoryCount': mem_counts.get(sg['subgoalId'], 0),
        }
        for sg in active_records
    ]
    abandoned_nodes = [
        {
            'subgoalId': sg['subgoalId'],
            'title': sg['title'],
            'abandonedReason': _one_line(sg['abandonedReason'] or '', ABANDONED_TOMBSTONE_BYTES),
        }
        for sg in abandoned_records
    ]
    delegated_nodes = [
        {
            'subgoalId': sg['subgoalId'],
            'title': sg['title'],
            'delegatedProjectId': sg['delegatedProjectId'],
            'dependsOnFactIds': list(sg['dependsOnFactIds']),
            'dependsOnSubgoalIds': list(sg['dependsOnSubgoalIds']),
        }
        for sg in delegated_records
    ]
    solved_nodes = [
        {
            'subgoalId': sg['subgoalId'],
            'title': sg['title'],
            'solvedFactIds': list(sg['solvedFactIds']),
        }
        for sg in solved_records
    ] if include_solved_subgoals else []

    total_counts = {
        'facts': len(fact_nodes),
        'activeSubgoals': len(active_nodes),
        'abandonedSubgoals': len(abandoned_nodes),
        'delegatedSubgoals': len(delegated_nodes),
        'solvedSubgoals': len(solved_records),
    }
    return {
        'mode': mode,
        'facts': fact_nodes,
        'activeSubgoals': active_nodes,
        'abandonedSubgoals': abandoned_nodes,
        'delegatedSubgoals': delegated_nodes,
        'solvedSubgoals': solved_nodes,
        'counts': total_counts,
        'truncated': False,
    }


def _summarize_subgoal_node(
    sg: Dict[str, Any],
    mem_counts: Counter,
    *,
    hop: Optional[int] = None,
) -> Dict[str, Any]:
    abandoned_reason = sg['abandonedReason']
    if isinstance(abandoned_reason, str):
        abandoned_reason = _one_line(abandoned_reason, ABANDONED_TOMBSTONE_BYTES)
    item: Dict[str, Any] = {
        'subgoalId': sg['subgoalId'],
        'title': sg['title'],
        'status': sg['status'],
        'descriptionPreview': _memory.truncate_utf8(sg['description'], _subgoal.DESCRIPTION_PREVIEW_BYTES),
        'dependsOnFactIds': list(sg['dependsOnFactIds']),
        'dependsOnSubgoalIds': list(sg['dependsOnSubgoalIds']),
        'solvedFactIds': list(sg['solvedFactIds']),
        'abandonedReason': abandoned_reason,
        'delegatedProjectId': sg['delegatedProjectId'],
        'activeMemoryCount': mem_counts.get(sg['subgoalId'], 0),
    }
    if hop is not None:
        item = {'hop': hop, **item}
    return item


def _summarize_fact_node(f: Dict[str, Any], *, mode: str = 'full', hop: Optional[int] = None) -> Dict[str, Any]:
    item: Dict[str, Any] = {
        'fact_id': f['fact_id'],
        'predecessors': list(f['predecessors']),
        'depth': f['depth'],
        **({'statement': f['statement']} if mode == 'full' else {}),
    }
    if hop is not None:
        item = {'hop': hop, **item}
    return item


def graph_neighbors(
    root: Path,
    anchor_id: str,
    *,
    view: str = 'all',
    depth: int = 1,
    include_folded: bool = False,
    include_verified: bool = False,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    allowed_fact_ids: Optional[Set[str]] = None,
    include_subgoals: bool = True,
    include_memories: bool = True,
) -> Dict[str, Any]:
    """Shortest distances in the requested view, retaining original edge directions."""
    if type(depth) is not int or depth <= 0:
        raise GraphNavError('invalid_request', 'depth must be a positive integer')
    if view == 'notes' and not include_memories:
        raise GraphNavError('refinement_memory_isolated', 'note links are unavailable in this view')
    if view not in ('all', 'dependencies', 'dependents', 'notes'):
        raise GraphNavError('invalid_request', 'unknown graph view')

    is_subgoal_anchor = _subgoal.is_valid_subgoal_id(anchor_id)
    is_fact_anchor = _FID_RE.fullmatch(anchor_id) is not None if isinstance(anchor_id, str) else False
    if not (is_subgoal_anchor or is_fact_anchor):
        raise GraphNavError('invalid_request', 'anchorId must be a valid subgoalId (sg-*) or 16hex fact_id')
    if is_subgoal_anchor and not include_subgoals:
        raise GraphNavError('refinement_subgoal_isolated', 'original project subgoals are isolated during proof refinement')
    if is_fact_anchor and allowed_fact_ids is not None and anchor_id not in allowed_fact_ids:
        raise GraphNavError(
            'fact_out_of_refinement_scope',
            f'fact {anchor_id} is outside the active refinement closure; import it explicitly first',
        )

    facts_by_id = _load_active_facts(
        root, inventory=inventory, read_file_bytes=read_file_bytes, allowed_fact_ids=allowed_fact_ids,
    )
    if include_subgoals:
        store = _subgoal.load_store(root, inventory=inventory, read_file_bytes=read_file_bytes)
        subgoals_by_id = {sg['subgoalId']: sg for sg in store['subgoals']}
    else:
        subgoals_by_id = {}
    closed_set = frozenset(
        sg_id for sg_id, sg in subgoals_by_id.items()
        if sg['status'] in _subgoal.CLOSED_SUBGOAL_STATUSES
    )
    memories = (
        _load_model_memories(root, inventory=inventory, read_file_bytes=read_file_bytes)
        if include_memories else []
    )
    active_ids = {sg_id for sg_id, sg in subgoals_by_id.items() if sg['status'] == 'active'}
    mem_counts = _active_memory_counts(memories, active_ids)

    if is_subgoal_anchor:
        anchor_sg = subgoals_by_id.get(anchor_id)
        if anchor_sg is None:
            raise GraphNavError('not_found', f'subgoal not found: {anchor_id}')
        anchor_key = ('subgoal', anchor_id)
        anchor_info = {
            'kind': 'subgoal',
            'id': anchor_id,
            'node': _summarize_subgoal_node(anchor_sg, mem_counts, hop=0),
        }
    else:
        if _is_fact_revoked(root, anchor_id, inventory=inventory):
            raise GraphNavError('revoked', 'fact is revoked')
        anchor_fact = facts_by_id.get(anchor_id)
        if anchor_fact is None:
            raise GraphNavError('not_found', f'fact not found: {anchor_id}')
        anchor_key = ('fact', anchor_id)
        anchor_info = {
            'kind': 'fact',
            'id': anchor_id,
            'node': _summarize_fact_node(anchor_fact, hop=0),
        }

    # Visible node sets (folded subgoals/memories & verified memories excluded by default)
    visible_facts = set(facts_by_id.keys())
    visible_subgoals = {
        sg_id for sg_id, sg in subgoals_by_id.items()
        if include_folded or sg['status'] not in _subgoal.CLOSED_SUBGOAL_STATUSES
    }
    traversable_subgoals = set(visible_subgoals)
    if anchor_key[0] == 'subgoal':
        traversable_subgoals.add(anchor_id)

    visible_memories: Dict[str, Dict[str, Any]] = {}
    for kind, entry in memories:
        eid = entry.get('id')
        if not isinstance(eid, str) or not eid:
            continue
        if not include_verified and entry.get('status') == 'verified':
            continue
        if not include_folded and _memory.is_entry_folded_by_subgoal(entry, kind, closed_set):
            continue
        visible_memories[eid] = entry

    # Build typed edges and view-specific adjacency over visible nodes only
    raw_edges: Set[Tuple[Tuple[str, str], Tuple[str, str], str]] = set()
    adj: Dict[Tuple[str, str], Set[Tuple[str, str]]] = defaultdict(set)

    def add_edge(src: Tuple[str, str], dst: Tuple[str, str], relation: str) -> None:
        if src == dst:
            return
        note_link = src[0] == 'memory'
        if view == 'notes' and not note_link:
            return
        if view in ('dependencies', 'dependents') and note_link:
            return
        raw_edges.add((src, dst, relation))
        if view in ('all', 'dependencies') or (view == 'notes' and dst[0] == 'memory'):
            adj[src].add(dst)
        if view in ('all', 'dependents', 'notes'):
            adj[dst].add(src)

    # 1. Fact -> Fact predecessors
    for fid, f in facts_by_id.items():
        for pred in f['predecessors']:
            if pred in visible_facts:
                add_edge(('fact', fid), ('fact', pred), 'fact_predecessor')

    # 2. Subgoal -> Fact & Subgoal -> Subgoal
    for sg_id in traversable_subgoals:
        sg = subgoals_by_id[sg_id]
        for fid in sg['dependsOnFactIds']:
            if fid in visible_facts:
                add_edge(('subgoal', sg_id), ('fact', fid), 'subgoal_depends_on_fact')
        for fid in sg['solvedFactIds']:
            if fid in visible_facts:
                add_edge(('subgoal', sg_id), ('fact', fid), 'subgoal_solved_by_fact')
        for dep_id in sg['dependsOnSubgoalIds']:
            if dep_id in traversable_subgoals:
                add_edge(('subgoal', sg_id), ('subgoal', dep_id), 'subgoal_depends_on_subgoal')
            elif not include_folded:
                # Bridge through a solved prerequisite subgoal directly to its verified solving facts
                dep_sg = subgoals_by_id.get(dep_id)
                if dep_sg is not None and dep_sg['status'] == 'solved':
                    for fid in dep_sg['solvedFactIds']:
                        if fid in visible_facts:
                            add_edge(('subgoal', sg_id), ('fact', fid), 'solved_subgoal_fact')

    # 3. Memory -> Subgoal, Memory -> Fact, Memory -> Memory
    for eid, entry in visible_memories.items():
        mkey = ('memory', eid)
        sg_id = _memory.entry_subgoal_id(entry)
        if sg_id is not None and sg_id in traversable_subgoals:
            add_edge(mkey, ('subgoal', sg_id), 'memory_for_subgoal')
        fid = entry.get('fact_id')
        if isinstance(fid, str) and fid in visible_facts:
            add_edge(mkey, ('fact', fid), 'memory_fact')
        links = entry.get('links')
        if isinstance(links, dict):
            for lkey in ('fact_ids', 'predecessors'):
                vals = links.get(lkey)
                if isinstance(vals, list):
                    for lfid in vals:
                        if isinstance(lfid, str) and lfid in visible_facts:
                            add_edge(mkey, ('fact', lfid), 'memory_links_fact')
            src_id = links.get('source_id')
            if isinstance(src_id, str) and src_id != eid and src_id in visible_memories:
                add_edge(mkey, ('memory', src_id), 'memory_source')

    # BFS stops when the visible component is exhausted
    dist: Dict[Tuple[str, str], int] = {anchor_key: 0}
    queue: deque = deque([anchor_key])
    while queue:
        cur = queue.popleft()
        cur_d = dist[cur]
        if cur_d >= depth:
            continue
        for nbr in sorted(adj.get(cur, ())):
            if nbr not in dist:
                dist[nbr] = cur_d + 1
                queue.append(nbr)

    # Build sorted neighbor summaries (excluding anchor itself)
    fact_list: List[Dict[str, Any]] = []
    subgoal_list: List[Dict[str, Any]] = []
    memory_list: List[Dict[str, Any]] = []

    for key, hop in dist.items():
        if key == anchor_key:
            continue
        kind, nid = key
        if kind == 'fact':
            fact_list.append(_summarize_fact_node(facts_by_id[nid], hop=hop))
        elif kind == 'subgoal':
            subgoal_list.append(_summarize_subgoal_node(subgoals_by_id[nid], mem_counts, hop=hop))
        elif kind == 'memory':
            summary = _memory.summarize_gm_entry(visible_memories[nid])
            memory_list.append({'hop': hop, **summary})

    fact_list.sort(key=lambda item: (item['hop'], item['fact_id']))
    subgoal_list.sort(key=lambda item: (item['hop'], item['subgoalId']))
    # Within each hop, newest memories first
    memory_list.sort(key=lambda m: (m['timestamp_utc'], m['id']), reverse=True)
    memory_list.sort(key=lambda m: m['hop'])
    edges = [
        {'from': src[1], 'to': dst[1], 'relation': rel}
        for src, dst, rel in raw_edges
        if src in dist and dst in dist
    ]
    edges.sort(key=lambda e: (e['relation'], e['from'], e['to']))
    groups = {'facts': fact_list, 'subgoals': subgoal_list, 'memories': memory_list, 'edges': edges}
    return {
        'anchor': anchor_info, 'depth': depth, 'view': view,
        **groups, 'counts': {k: len(v) for k, v in groups.items()}, 'truncated': False,
    }


def _compute_closure_order(
    active: Dict[str, Dict[str, Any]],
    root_ids: Sequence[str],
) -> Tuple[List[str], Dict[str, int], int]:
    """Return ``(topological_closure_ids, induced_depths, total_proof_chars)``."""
    ordered_roots = list(dict.fromkeys(root_ids))
    missing = [fid for fid in ordered_roots if fid not in active]
    if missing:
        raise GraphNavError('not_found', f'active fact(s) not found: {", ".join(missing[:8])}')

    # Backward BFS for transitive predecessor closure
    closure_set: Set[str] = set()
    stack: List[str] = list(ordered_roots)
    while stack:
        fid = stack.pop()
        if fid in closure_set:
            continue
        if fid not in active:
            raise GraphNavError('incomplete_closure', 'a required premise is unavailable')
        closure_set.add(fid)
        stack.extend(active[fid]['predecessors'])

    # All ancestors are present. Their global DAG depths are the induced depths.
    sub_depth = {fid: active[fid]['depth'] for fid in closure_set}
    topo = sorted(closure_set, key=lambda f: (sub_depth[f], f))
    total_proof_chars = sum(active[fid]['proof_chars'] for fid in topo)
    return topo, sub_depth, total_proof_chars


def fact_closure(
    root: Path,
    fact_ids: Sequence[str],
    *,
    mode: str = 'structure',
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Return transitive predecessor closure of ``fact_ids`` in topological order."""
    ordered_roots = list(dict.fromkeys(fact_ids))
    if not ordered_roots:
        raise GraphNavError('invalid_request', 'fact_ids must contain at least one fact_id')
    active = _load_active_facts(root, inventory=inventory, read_file_bytes=read_file_bytes)
    topo, sub_depth, total_proof_chars = _compute_closure_order(active, ordered_roots)
    max_depth = max(sub_depth.values(), default=0)

    return {
        'mode': mode, 'roots': ordered_roots, 'closure': topo,
        'size': len(topo), 'depth': max_depth, 'proof_chars': total_proof_chars,
        'nodes': [_summarize_fact_node(active[fid], mode=mode) for fid in topo],
        'truncated': False,
    }


def fact_diff(
    root: Path,
    left: Sequence[str],
    right: Sequence[str],
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    max_bytes: int = _memory.MODEL_TOOL_TEXT_BYTES,
) -> Dict[str, Any]:
    """Compare two proof routes by computing exact closure set differences and metrics."""
    left_roots = list(dict.fromkeys(left))
    right_roots = list(dict.fromkeys(right))
    if not left_roots or not right_roots:
        raise GraphNavError('invalid_request', 'both left and right must contain at least one fact_id')

    active = _load_active_facts(root, inventory=inventory, read_file_bytes=read_file_bytes)
    left_topo, left_depths, left_chars = _compute_closure_order(active, left_roots)
    right_topo, right_depths, right_chars = _compute_closure_order(active, right_roots)

    left_set = set(left_topo)
    right_set = set(right_topo)
    shared = [fid for fid in left_topo if fid in right_set]
    left_only = [fid for fid in left_topo if fid not in right_set]
    right_only = [fid for fid in right_topo if fid not in left_set]

    left_depth = max(left_depths.values(), default=0)
    right_depth = max(right_depths.values(), default=0)
    union_size = len(left_set | right_set)
    overlap = round(len(shared) / union_size, 4) if union_size > 0 else 1.0

    truncated = False
    shared_out = list(shared)
    left_only_out = list(left_only)
    right_only_out = list(right_only)

    def build() -> Dict[str, Any]:
        return {
            'left_roots': left_roots,
            'right_roots': right_roots,
            'metrics': {
                'left': {
                    'total_facts': len(left_topo),
                    'shared_facts': len(shared),
                    'unique_facts': len(left_only),
                    'depth': left_depth,
                    'proof_chars': left_chars,
                },
                'right': {
                    'total_facts': len(right_topo),
                    'shared_facts': len(shared),
                    'unique_facts': len(right_only),
                    'depth': right_depth,
                    'proof_chars': right_chars,
                },
            },
            'delta': {
                'total_facts': len(right_topo) - len(left_topo),
                'depth': right_depth - left_depth,
                'proof_chars': right_chars - left_chars,
            },
            'jaccard_overlap': overlap,
            'shared_count': len(shared),
            'left_only_count': len(left_only),
            'right_only_count': len(right_only),
            'shared': shared_out,
            'left_only': left_only_out,
            'right_only': right_only_out,
            'truncated': truncated,
        }

    result = build()
    if _memory._canonical_bytes(result) > max_bytes:
        truncated = True
        for bucket in (shared_out, left_only_out, right_only_out):
            while bucket and _memory._canonical_bytes(build()) > max_bytes:
                bucket.pop()
        result = build()
    return result


def fact_prune_preview(
    root: Path,
    fact_ids: Sequence[str],
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    max_bytes: int = _memory.MODEL_TOOL_TEXT_BYTES,
) -> Dict[str, Any]:
    """Compute the maximal closed suffix prunable by abandoning ``fact_ids``.

    Starts from ``fact_ids`` and peels upward through predecessors whose active
    dependents all lie inside the prunable region, stopping at any node still
    used by an outside active fact or protected as a mounted seed.
    """
    ordered_targets = list(dict.fromkeys(fact_ids))
    if not ordered_targets:
        raise GraphNavError('invalid_request', 'fact_ids must contain at least one fact_id')

    active = _load_active_facts(root, inventory=inventory, read_file_bytes=read_file_bytes)
    missing = [fid for fid in ordered_targets if fid not in active]
    if missing:
        raise GraphNavError('not_found', f'active fact(s) not found: {", ".join(missing[:8])}')

    seed_ids = _subproject.load_seed_fact_ids(root, inventory=inventory, read_file_bytes=read_file_bytes)
    blocked_seeds = [fid for fid in ordered_targets if fid in seed_ids]
    non_seed_targets = [fid for fid in ordered_targets if fid not in seed_ids]

    remaining_children: Dict[str, Set[str]] = defaultdict(set)
    for fid, info in active.items():
        for pred in info['predecessors']:
            if pred in active:
                remaining_children[pred].add(fid)

    queue = deque(fid for fid in non_seed_targets if not remaining_children.get(fid))
    prunable_set = set(queue)
    shared_boundary_set: Set[str] = set()
    while queue:
        cur = queue.popleft()
        for pred in active[cur]['predecessors']:
            if pred not in active:
                continue
            remaining_children[pred].remove(cur)
            if pred in seed_ids or remaining_children[pred]:
                shared_boundary_set.add(pred)
            else:
                prunable_set.add(pred)
                shared_boundary_set.discard(pred)
                queue.append(pred)

    blocked_by_dependents = [
        {'fact_id': fid, 'active_dependents': sorted(remaining_children[fid])[:MAX_PREVIEW_HINTS]}
        for fid in non_seed_targets if fid not in prunable_set
    ]

    # Order prunable in deterministic topological order (predecessors before dependents).
    prunable_sorted = sorted(prunable_set, key=lambda f: (active[f]['depth'], f))
    boundary_sorted = sorted(shared_boundary_set, key=lambda f: (active[f]['depth'], f))

    # Inspect subgoal impact (mirrors subgoal.reconcile_for_pruned_facts).
    store = _subgoal.load_store(root, inventory=inventory, read_file_bytes=read_file_bytes)
    affected_subgoals: List[Dict[str, Any]] = []
    for sg in store.get('subgoals', []):
        deps = [fid for fid in (sg.get('dependsOnFactIds') or ()) if fid in prunable_set]
        solved = [fid for fid in (sg.get('solvedFactIds') or ()) if fid in prunable_set]
        if not deps and not solved:
            continue
        all_solved = sg.get('solvedFactIds') or []
        would_auto_fold = (
            sg.get('status') == 'solved'
            and bool(all_solved)
            and all(fid in prunable_set for fid in all_solved)
        )
        affected_subgoals.append({
            'subgoalId': sg['subgoalId'],
            'title': _one_line(str(sg.get('title', '')), 120),
            'status': sg.get('status', 'active'),
            'matched_depends_on': deps,
            'matched_solved_facts': solved,
            'would_auto_fold': would_auto_fold,
        })

    proof_chars = sum(active[fid]['proof_chars'] for fid in prunable_sorted)
    result: Dict[str, Any] = {
        'targets': ordered_targets,
        'prunable': prunable_sorted,
        'shared_boundary': boundary_sorted,
        'blocked_by_dependents': blocked_by_dependents,
        'blocked_seeds': blocked_seeds,
        'affected_subgoals': affected_subgoals,
        'count': len(prunable_sorted),
        'proof_chars': proof_chars,
    }
    if len(prunable_sorted) > MAX_PRUNE_FACT_IDS:
        result['requires_batching'] = True
        result['fact_prune_limit'] = MAX_PRUNE_FACT_IDS
    if blocked_by_dependents:
        stack = [item['fact_id'] for item in blocked_by_dependents]
        if any(len(remaining_children[fid]) > MAX_PREVIEW_HINTS for fid in stack):
            result['truncated'] = True
        seen: Set[str] = set()
        tips: List[str] = []
        while stack:
            fid = stack.pop()
            if fid in seen:
                continue
            seen.add(fid)
            if remaining_children.get(fid):
                stack.extend(remaining_children[fid])
            elif fid not in seed_ids:
                tips.append(fid)
        result['review_tips'] = sorted(tips)[:MAX_PREVIEW_HINTS]
        if len(tips) > MAX_PREVIEW_HINTS:
            result['truncated'] = True
    if _memory._canonical_bytes(result) > max_bytes:
        if 'review_tips' in result:
            result.pop('review_tips')
            result['truncated'] = True
        while affected_subgoals and _memory._canonical_bytes(result) > max_bytes:
            affected_subgoals.pop()
            result['truncated'] = True
        while boundary_sorted and _memory._canonical_bytes(result) > max_bytes:
            boundary_sorted.pop()
            result['truncated'] = True
    return result


def fact_frontier(
    root: Path,
    *,
    limit: int = 64,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Return maximal elements of the active Fact Graph (``out_degree == 0``)."""
    active = _load_active_facts(root, inventory=inventory, read_file_bytes=read_file_bytes)
    has_child: Set[str] = set()
    for info in active.values():
        for pred in info['predecessors']:
            if pred in active:
                has_child.add(pred)

    seed_ids = _subproject.load_seed_fact_ids(root, inventory=inventory, read_file_bytes=read_file_bytes)
    store = _subgoal.load_store(root, inventory=inventory, read_file_bytes=read_file_bytes)
    subgoals_by_fact: Dict[str, List[str]] = defaultdict(list)
    for sg in store.get('subgoals', []):
        sgid = sg['subgoalId']
        linked = set(sg.get('solvedFactIds') or ()) | set(sg.get('dependsOnFactIds') or ())
        for fid in linked:
            subgoals_by_fact[fid].append(sgid)

    # Precompute closure size per frontier node (memoized ancestor sets)
    ancestors_cache: Dict[str, Set[str]] = {}

    def closure_set_of(fid: str) -> Set[str]:
        if fid in ancestors_cache:
            return ancestors_cache[fid]
        seen: Set[str] = {fid}
        stack = [p for p in active[fid]['predecessors'] if p in active]
        while stack:
            cur = stack.pop()
            if cur in seen:
                continue
            seen.add(cur)
            if cur in ancestors_cache:
                seen.update(ancestors_cache[cur])
                continue
            for p in active[cur]['predecessors']:
                if p in active and p not in seen:
                    stack.append(p)
        ancestors_cache[fid] = seen
        return seen

    frontier_ids = [fid for fid in active if fid not in has_child]
    entries: List[Dict[str, Any]] = []
    for fid in frontier_ids:
        cset = closure_set_of(fid)
        entries.append({
            'fact_id': fid,
            'depth': active[fid]['depth'],
            'closure_size': len(cset),
            'author': active[fid]['author'],
            'is_seed': fid in seed_ids,
            'subgoals': sorted(set(subgoals_by_fact.get(fid, ()))),
            'statement': active[fid]['statement'],
        })

    entries.sort(key=lambda e: (-e['closure_size'], -e['depth'], e['fact_id']))
    total_frontier = len(entries)
    truncated = total_frontier > limit
    entries = entries[:limit]

    return {
        'total_active_facts': len(active), 'frontier_count': total_frontier,
        'returned': len(entries), 'frontier': entries, 'truncated': truncated,
    }


def _load_pruned_facts(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Dict[str, Any]]:
    raw_by_id: Dict[str, str] = {}
    if inventory is not None:
        pruned_dir = Path('fact_graph/_pruned')
        facts_dir = Path('fact_graph/facts')
        revoked_dir = Path('fact_graph/_revoked')
        for rel in sorted(inventory.keys(), key=lambda p: p.as_posix()):
            if rel.parent != pruned_dir or rel.suffix != '.md':
                continue
            fid = rel.stem
            if not _FID_RE.fullmatch(fid):
                continue
            if (revoked_dir / rel.name) in inventory or (facts_dir / rel.name) in inventory:
                continue
            raw_by_id[fid] = inventory[rel].decode('utf-8')
    else:
        pruned_dir = root / 'fact_graph' / '_pruned'
        facts_dir = root / 'fact_graph' / 'facts'
        revoked_dir = root / 'fact_graph' / '_revoked'
        if pruned_dir.exists():
            for path in sorted(pruned_dir.glob('*.md'), key=lambda p: p.name):
                fid = path.stem
                if not _FID_RE.fullmatch(fid) or (revoked_dir / path.name).exists() or (facts_dir / path.name).exists():
                    continue
                data = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
                raw_by_id[fid] = data.decode('utf-8')

    parsed: Dict[str, Dict[str, Any]] = {}
    for fid, raw in raw_by_id.items():
        meta = parse_frontmatter(raw)
        raw_preds = meta.get('predecessors')
        preds = list(dict.fromkeys(
            p for p in (raw_preds if isinstance(raw_preds, list) else [])
            if isinstance(p, str) and _FID_RE.fullmatch(p)
        ))
        parsed[fid] = {
            'fact_id': fid,
            'author': _author_of(raw),
            'predecessors': preds,
            'statement': statement_of(raw).strip(),
        }
    return parsed


def _load_prune_log_latest(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Dict[str, Any]]:
    rel = Path('fact_graph/prune_log.jsonl')
    raw_bytes: Optional[bytes] = None
    if inventory is not None:
        raw_bytes = inventory.get(rel)
    else:
        path = root / rel
        if path.exists():
            raw_bytes = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
    if not raw_bytes:
        return {}
    latest: Dict[str, Dict[str, Any]] = {}
    for line in raw_bytes.decode('utf-8').split('\n'):
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except Exception:
            continue
        if not isinstance(row, dict) or row.get('action') != 'prune':
            continue
        fid = row.get('fact_id')
        if isinstance(fid, str) and _FID_RE.fullmatch(fid):
            latest[fid] = row
    return latest


def fact_pruned_search(
    root: Path,
    query: str = '',
    *,
    limit: int = 10,
    fact_id: Optional[str] = None,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Search archived pruned facts in ``_pruned/`` with provenance & restore needs."""
    pruned = _load_pruned_facts(root, inventory=inventory, read_file_bytes=read_file_bytes)
    active = _load_active_facts(root, inventory=inventory, read_file_bytes=read_file_bytes)
    log_meta = _load_prune_log_latest(root, inventory=inventory, read_file_bytes=read_file_bytes)

    def restore_plan(fid: str) -> Tuple[List[str], List[str]]:
        """Return ``(extra_pruned_needed_in_topo_order, blocked_predecessors)``."""
        needed: Set[str] = set()
        blocked: Set[str] = set()
        visited: Set[str] = {fid}
        stack = list(pruned[fid]['predecessors'])
        while stack:
            pred = stack.pop()
            if pred in visited:
                continue
            visited.add(pred)
            if _is_fact_revoked(root, pred, inventory=inventory):
                blocked.add(pred)
                continue
            if pred in active:
                stack.extend(active[pred]['predecessors'])
                continue
            if pred in pruned:
                needed.add(pred)
                stack.extend(pruned[pred]['predecessors'])
            else:
                blocked.add(pred)
        # Order needed pruned predecessors bottom-up (dependencies before dependents)
        ordered_needed: List[str] = []
        vis: Set[str] = set()

        for n in sorted(needed):
            stack = [(n, False)]
            while stack:
                node, expanded = stack.pop()
                if expanded:
                    ordered_needed.append(node)
                elif node not in vis:
                    vis.add(node)
                    stack.append((node, True))
                    stack.extend((p, False) for p in reversed(pruned[node]['predecessors']) if p in needed)
        return ordered_needed, sorted(blocked)

    q = (query or '').strip()
    scored_ids: List[Tuple[str, Optional[float]]] = []
    if fact_id is not None:
        if fact_id not in pruned:
            raise GraphNavError('not_found', 'archived fact unavailable')
        scored_ids = [(fact_id, None)]
    elif not pruned:
        scored_ids = []
    elif q:
        ordered_ids = sorted(pruned.keys())
        tokenized_docs: List[List[str]] = []
        raw_texts: List[str] = []
        for fid in ordered_ids:
            info = pruned[fid]
            meta = log_meta.get(fid, {})
            reason = str(meta.get('reason') or '')
            replaced_str = ' '.join(meta.get('replaced_by') or ())
            doc_text = f"{fid} {info['statement']} {reason} {replaced_str}"
            raw_texts.append(doc_text.lower())
            tokenized_docs.append(tokenize(doc_text))
        scores = bm25_scores(q, tokenized_docs)
        q_lower = q.lower()
        ranked_hits: List[Tuple[float, str]] = []
        for fid, score, raw_low in zip(ordered_ids, scores, raw_texts):
            if score > 0.0:
                ranked_hits.append((score, fid))
            elif q_lower in raw_low:
                # Fallback substring hit for CJK or non-ASCII queries
                ranked_hits.append((1.0, fid))
        ranked_hits.sort(key=lambda pair: (-pair[0], pair[1]))
        scored_ids = [(fid, round(score, 4)) for score, fid in ranked_hits[:limit]]
    else:
        ranked = sorted(
            pruned.keys(),
            key=lambda fid: (str(log_meta.get(fid, {}).get('timestamp_utc') or ''), fid),
            reverse=True,
        )
        scored_ids = [(fid, None) for fid in ranked[:limit]]

    results: List[Dict[str, Any]] = []
    for fid, score in scored_ids:
        info = pruned[fid]
        meta = log_meta.get(fid, {})
        restore_requires, blocked_preds = restore_plan(fid)
        entry: Dict[str, Any] = {
            'fact_id': fid,
            'statement': info['statement'],
            'reason': str(meta.get('reason') or ''),
            'predecessors': info['predecessors'],
            'replaced_by': [
                r for r in (meta.get('replaced_by') or ())
                if isinstance(r, str) and _FID_RE.fullmatch(r)
            ],
            'pruned_at': meta.get('timestamp_utc') or None,
            'restorable': len(blocked_preds) == 0,
            'restore_requires': restore_requires,
            'blocked_predecessors': blocked_preds,
        }
        if fact_id is not None:
            rel = Path('fact_graph/_pruned') / (fid + '.md')
            raw = (inventory[rel] if inventory is not None else (read_file_bytes or Path.read_bytes)(root / rel)).decode('utf-8')
            if not raw.startswith('---\nfact_id: ' + fid + '\n'):
                raise GraphNavError('invalid_fact', 'inconsistent archive record')
            entry.update(fact_sections(raw), markdown=raw, archived=True)
        if score is not None:
            entry['score'] = score
        results.append(entry)

    truncated = False

    return {
        'query': q, 'total_pruned': len(pruned), 'returned': len(results),
        'results': results, 'truncated': truncated,
    }
