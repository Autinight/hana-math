"""Phase 2C read-only flat DAG map & local neighborhood navigation.

Provides two model-facing read views (Main + Worker only; Verifier isolated):
- ``fact_graph_map``: compact flat DAG skeleton combining solid verified Facts,
  dashed ``active`` subgoals (with active linked memory count), 1-line
  ``abandoned`` tombstones, and Phase-3 ``delegated`` placeholders — never
  returning proof/evidence bodies and strictly capped at 32 KiB.
- ``graph_neighbors``: 1..2 hop neighborhood expansion from a ``subgoalId`` or
  ``fact_id`` anchor across Fact predecessors, Subgoal dependencies, and
  non-verification Global Memory links, hiding folded (``solved``/``abandoned``)
  and ``verified`` entries by default, strictly capped at 32 KiB.
"""
from __future__ import annotations

from collections import Counter, defaultdict, deque
from pathlib import Path
import re
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from hana_math_engine.core.factgraph import parse_frontmatter, statement_of

from . import memory as _memory
from . import subgoal as _subgoal

MAP_STATEMENT_PREVIEW_BYTES = 180
NEIGHBOR_STATEMENT_PREVIEW_BYTES = 300
ABANDONED_TOMBSTONE_BYTES = 200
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
        raw_preds = meta.get('predecessors')
        preds = [
            p for p in (raw_preds if isinstance(raw_preds, list) else [])
            if isinstance(p, str) and _FID_RE.fullmatch(p)
            and (allowed_fact_ids is None or p in allowed_fact_ids)
        ]
        # Preserve order while deduplicating
        preds = list(dict.fromkeys(preds))
        parsed[fid] = {
            'fact_id': fid,
            'predecessors': preds,
            'statement': statement_of(raw).strip(),
        }

    # Compute cycle-safe topological depth over active predecessors
    depths: Dict[str, int] = {}
    visiting: Set[str] = set()

    def compute_depth(fid: str) -> int:
        if fid in depths:
            return depths[fid]
        if fid in visiting:
            return 0
        visiting.add(fid)
        active_preds = [p for p in parsed[fid]['predecessors'] if p in parsed]
        d = 0 if not active_preds else 1 + max(compute_depth(p) for p in active_preds)
        visiting.remove(fid)
        depths[fid] = d
        return d

    for fid in parsed:
        parsed[fid]['depth'] = compute_depth(fid)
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
    include_solved_subgoals: bool = False,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    max_bytes: int = _memory.MODEL_TOOL_TEXT_BYTES,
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

    pinned_fact_ids: Set[str] = set()
    for sg in active_records + delegated_records:
        pinned_fact_ids.update(sg['dependsOnFactIds'])

    fact_nodes = [
        {
            'fact_id': f['fact_id'],
            'predecessors': list(f['predecessors']),
            'depth': f['depth'],
            'statement_preview': _one_line(f['statement'], MAP_STATEMENT_PREVIEW_BYTES),
        }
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
    omitted = {
        'facts': 0,
        'activeSubgoals': 0,
        'abandonedSubgoals': 0,
        'delegatedSubgoals': 0,
        'solvedSubgoals': 0,
    }

    def build() -> Dict[str, Any]:
        return {
            'facts': fact_nodes,
            'activeSubgoals': active_nodes,
            'abandonedSubgoals': abandoned_nodes,
            'delegatedSubgoals': delegated_nodes,
            'solvedSubgoals': solved_nodes,
            'counts': total_counts,
            'truncated': any(omitted.values()),
            'omitted': dict(omitted),
        }

    # Pre-sort droppable fact indices: drop unpinned shallowest facts first, keeping frontier & pinned facts.
    fact_drop_order = sorted(
        range(len(fact_nodes)),
        key=lambda i: (fact_nodes[i]['fact_id'] in pinned_fact_ids, fact_nodes[i]['depth'], fact_nodes[i]['fact_id']),
    )
    dropped_fact_positions: Set[int] = set()
    drop_cursor = 0

    result = build()
    if _memory._canonical_bytes(result) > max_bytes:
        # 1. Trim optional solvedSubgoals first
        while solved_nodes and _memory._canonical_bytes(result) > max_bytes:
            solved_nodes.pop()
            omitted['solvedSubgoals'] += 1
            result = build()
        # 2. Trim oldest abandoned tombstones next
        while abandoned_nodes and _memory._canonical_bytes(result) > max_bytes:
            abandoned_nodes.pop(0)
            omitted['abandonedSubgoals'] += 1
            result = build()
        # 3. Trim lowest-priority (unpinned, shallowest) facts while keeping frontier & active-subgoal deps
        if _memory._canonical_bytes(result) > max_bytes and fact_nodes:
            # Remove in batches if huge, then fine-tune one by one
            all_facts_orig = list(fact_nodes)
            while drop_cursor < len(fact_drop_order) and _memory._canonical_bytes(result) > max_bytes:
                remaining = len(fact_drop_order) - drop_cursor
                over = _memory._canonical_bytes(result) - max_bytes
                step = max(1, min(remaining, over // 120)) if over > 4096 else 1
                for _ in range(step):
                    dropped_fact_positions.add(fact_drop_order[drop_cursor])
                    drop_cursor += 1
                    omitted['facts'] += 1
                fact_nodes[:] = [n for idx, n in enumerate(all_facts_orig) if idx not in dropped_fact_positions]
                result = build()
        # 4. Trim delegatedSubgoals then activeSubgoals if still over budget
        while delegated_nodes and _memory._canonical_bytes(result) > max_bytes:
            delegated_nodes.pop()
            omitted['delegatedSubgoals'] += 1
            result = build()
        while active_nodes and _memory._canonical_bytes(result) > max_bytes:
            active_nodes.pop()
            omitted['activeSubgoals'] += 1
            result = build()

    return result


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


def _summarize_fact_node(f: Dict[str, Any], *, hop: Optional[int] = None) -> Dict[str, Any]:
    item: Dict[str, Any] = {
        'fact_id': f['fact_id'],
        'predecessors': list(f['predecessors']),
        'depth': f['depth'],
        'statement_preview': _one_line(f['statement'], NEIGHBOR_STATEMENT_PREVIEW_BYTES),
    }
    if hop is not None:
        item = {'hop': hop, **item}
    return item


def graph_neighbors(
    root: Path,
    anchor_id: str,
    *,
    depth: int = 1,
    include_folded: bool = False,
    include_verified: bool = False,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    max_bytes: int = _memory.MODEL_TOOL_TEXT_BYTES,
    allowed_fact_ids: Optional[Set[str]] = None,
    include_subgoals: bool = True,
    include_memories: bool = True,
) -> Dict[str, Any]:
    """Expand 1..2 hops of active neighborhood around a subgoalId or fact_id anchor."""
    if type(depth) is not int or depth not in (1, 2):
        raise GraphNavError('invalid_request', 'depth must be 1 or 2')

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
            'node': _summarize_subgoal_node(anchor_sg, mem_counts),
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
            'node': _summarize_fact_node(anchor_fact),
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

    # Build directed typed edges & undirected adjacency over visible nodes only
    raw_edges: Set[Tuple[Tuple[str, str], Tuple[str, str], str]] = set()
    adj: Dict[Tuple[str, str], Set[Tuple[str, str]]] = defaultdict(set)

    def add_edge(src: Tuple[str, str], dst: Tuple[str, str], relation: str) -> None:
        if src == dst:
            return
        raw_edges.add((src, dst, relation))
        adj[src].add(dst)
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

    # BFS up to depth (1 or 2)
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
    hop1_mem = sorted([m for m in memory_list if m['hop'] == 1], key=lambda m: (m['timestamp_utc'], m['id']), reverse=True)
    hop2_mem = sorted([m for m in memory_list if m['hop'] == 2], key=lambda m: (m['timestamp_utc'], m['id']), reverse=True)
    memory_list = hop1_mem + hop2_mem

    kept_keys: Set[Tuple[str, str]] = set(dist.keys())

    def current_edges() -> List[Dict[str, str]]:
        selected = [
            {'from': src[1], 'to': dst[1], 'relation': rel}
            for src, dst, rel in raw_edges
            if src in kept_keys and dst in kept_keys
        ]
        selected.sort(key=lambda e: (e['relation'], e['from'], e['to']))
        return selected

    edge_list = current_edges()
    total_counts = {
        'facts': len(fact_list),
        'subgoals': len(subgoal_list),
        'memories': len(memory_list),
        'edges': len(edge_list),
    }
    truncated = False

    def build() -> Dict[str, Any]:
        return {
            'anchor': anchor_info,
            'depth': depth,
            'facts': fact_list,
            'subgoals': subgoal_list,
            'memories': memory_list,
            'edges': edge_list,
            'counts': total_counts,
            'truncated': truncated,
        }

    result = build()
    if _memory._canonical_bytes(result) > max_bytes:
        truncated = True
        # Trim hop-2 memories -> hop-2 subgoals/facts -> hop-1 memories -> hop-1 subgoals/facts
        def drop_last(lst: List[Dict[str, Any]], kind: str, id_key: str, *, hop_filter: Optional[int] = None) -> bool:
            for idx in range(len(lst) - 1, -1, -1):
                if hop_filter is None or lst[idx]['hop'] == hop_filter:
                    removed = lst.pop(idx)
                    kept_keys.discard((kind, removed[id_key]))
                    return True
            return False

        for target_hop in (2, 1):
            while _memory._canonical_bytes(result) > max_bytes and drop_last(memory_list, 'memory', 'id', hop_filter=target_hop):
                edge_list = current_edges()
                result = build()
            while _memory._canonical_bytes(result) > max_bytes and drop_last(subgoal_list, 'subgoal', 'subgoalId', hop_filter=target_hop):
                edge_list = current_edges()
                result = build()
            while _memory._canonical_bytes(result) > max_bytes and drop_last(fact_list, 'fact', 'fact_id', hop_filter=target_hop):
                edge_list = current_edges()
                result = build()
        while edge_list and _memory._canonical_bytes(result) > max_bytes:
            edge_list.pop()
            result = build()

    return result
