# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 FrenzyMath (Danus observability portions).
# From Danus 6d92e8d415933ca2ef52fd1a4da73fdfcd418f1c,
# danus/observability/app.py. Adapted for Hana DTOs and canonical Fact sections.
"""Pure inner adapter for Danus's /api/factgraph response shape."""
from __future__ import annotations

from collections.abc import Iterable
import re
from typing import Any, Dict, List, Optional

from .core.factgraph import fact_sections
from .research_contract import MAX_ITEMS, MAX_JSON, MAX_TREE_BYTES, MAX_TREE_FILES, encoded


_FM = re.compile(r"^---\s*\n(.*?)\n---\s*\n(.*)$", re.DOTALL)


def _parse_fact_frontmatter(text: str) -> Dict[str, Any]:
    """Fast frontmatter-only parser (skips scanning multi-KB proof bodies for overview)."""
    fm: Dict[str, Any] = {}
    if text.startswith("---"):
        nl = text.find("\n")
        if nl != -1:
            end = text.find("\n---", nl + 1)
            if end != -1:
                for line in text[nl + 1:end].splitlines():
                    if ":" not in line:
                        continue
                    k, v = line.split(":", 1)
                    k, v = k.strip(), v.strip()
                    if v.startswith("[") and v.endswith("]"):
                        inner = v[1:-1].strip()
                        fm[k] = [x.strip().strip("'\"") for x in inner.split(",") if x.strip()] if inner else []
                    else:
                        fm[k] = v
    return {
        "fact_id": fm.get("fact_id", ""),
        "problem_id": fm.get("problem_id", ""),
        "author": fm.get("author", ""),
        "predecessors": fm.get("predecessors", []) or [],
    }


def _parse_fact(text: str) -> Dict[str, Any]:
    """fact md = YAML-ish frontmatter (fact_id / problem_id / author /
    predecessors) + ``## statement`` / ``## proof`` / ``## intuition`` sections."""
    m = _FM.match(text)
    fm: Dict[str, Any] = {}
    if m:
        for line in m.group(1).splitlines():
            if ":" not in line:
                continue
            k, v = line.split(":", 1)
            k, v = k.strip(), v.strip()
            if v.startswith("[") and v.endswith("]"):
                inner = v[1:-1].strip()
                fm[k] = [x.strip().strip("'\"") for x in inner.split(",") if x.strip()] if inner else []
            else:
                fm[k] = v
    return {
        "fact_id": fm.get("fact_id", ""),
        "problem_id": fm.get("problem_id", ""),
        "author": fm.get("author", ""),
        "predecessors": fm.get("predecessors", []) or [],
        **fact_sections(text),
    }


def _depths(deps: Dict[str, List[str]]) -> Dict[str, int]:
    """depth = longest path from a leaf (no-predecessor) node up to this one —
    how many dependency layers a fact is built on. Leaves = 0. Iterative and
    cycle-guarded so deep DAGs up to MAX_TREE_FILES never hit RecursionError."""
    depth: Dict[str, int] = {}
    for root in deps:
        if root in depth:
            continue
        # Explicit stack entries: (node_id, expanded, path_set)
        stack: List[tuple[str, bool]] = [(root, False)]
        active: set[str] = set()
        while stack:
            fid, expanded = stack.pop()
            if fid in depth:
                continue
            if expanded:
                active.discard(fid)
                ps = deps.get(fid, [])
                # A cycle edge (p still in active or missing) contributes 0 just like the recursive guard.
                depth[fid] = 0 if not ps else 1 + max(depth.get(p, 0) for p in ps)
                continue
            if fid in active:
                continue
            active.add(fid)
            stack.append((fid, True))
            for p in deps.get(fid, []):
                if p not in depth and p not in active:
                    stack.append((p, False))
    return depth


_ID = re.compile(r'[0-9a-f]{16}')
_HEADER = ('fact_id', 'predecessors', 'author', 'problem_id')
_DTO = {'fact_id', 'predecessors', 'markdown'}


class FactgraphSizeLimit(ValueError):
    """A bounded observation cannot be represented without truncation."""


def _fact_id(value: object) -> bool:
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def _checked_fact(record: dict) -> tuple[dict, int]:
    if not isinstance(record, dict) or set(record) != _DTO:
        raise ValueError('factgraph requires canonical fact DTOs')
    fid, preds, raw = record['fact_id'], record['predecessors'], record['markdown']
    if (not _fact_id(fid) or not isinstance(preds, list) or len(preds) > MAX_ITEMS
            or not all(_fact_id(p) for p in preds) or len(set(preds)) != len(preds)
            or not isinstance(raw, str) or not raw.startswith(f'---\nfact_id: {fid}\n')):
        raise ValueError('invalid canonical fact identity or ancestry')
    if len(raw) > MAX_JSON or (size := len(raw.encode('utf-8'))) > MAX_JSON:
        raise FactgraphSizeLimit('canonical fact exceeds file byte budget')
    match = _FM.match(raw)
    header = ([line.split(':', 1)[0].strip() for line in match.group(1).splitlines()
               if ':' in line] if match else [])
    if any(header.count(key) != 1 for key in _HEADER):
        raise ValueError('missing or ambiguous canonical frontmatter')
    # The original parser defaults missing fields and accepts an empty scalar as
    # []. Explicitly require the predecessor list syntax for this trusted path.
    pred_line = next(line for line in match.group(1).splitlines()
                     if line.split(':', 1)[0].strip() == 'predecessors' and ':' in line)
    if not re.fullmatch(r'\s*\[.*\]\s*', pred_line.split(':', 1)[1]):
        raise ValueError('canonical predecessors must be a list')
    fact = _parse_fact(raw)
    if (fact['fact_id'] != fid or fact['predecessors'] != preds
            or not all(isinstance(fact[k], str) and fact[k] for k in ('author', 'problem_id', 'statement', 'proof'))):
        raise ValueError('canonical fact disagrees with dashboard input or lacks full text')
    return fact, size


def build_subgoal_overlay(
    subgoals: Optional[Iterable[dict]],
    fact_ids: set[str],
    fact_depths: Dict[str, int],
    *,
    max_description_chars: Optional[int] = None,
) -> tuple[List[dict], List[dict]]:
    """Project flat subgoals onto the verified fact DAG without mutating fact nodes/edges."""
    if not subgoals:
        return [], []
    records = sorted(list(subgoals), key=lambda sg: sg['subgoalId'])
    sg_ids = {sg['subgoalId'] for sg in records}
    # Compute layered DAG depth across both fact dependencies and subgoal dependencies.
    combined_deps: Dict[str, List[str]] = {}
    for sg in records:
        sid = sg['subgoalId']
        dep_fids = [fid for fid in sg['dependsOnFactIds'] if fid in fact_ids]
        dep_sids = [dep for dep in sg['dependsOnSubgoalIds'] if dep in sg_ids]
        combined_deps[sid] = dep_fids + dep_sids
    sg_depth: Dict[str, int] = dict(fact_depths)
    for root in combined_deps:
        if root in sg_depth:
            continue
        stack: List[tuple[str, bool]] = [(root, False)]
        active: set[str] = set()
        while stack:
            nid, expanded = stack.pop()
            if nid in sg_depth:
                continue
            if expanded:
                active.discard(nid)
                ps = combined_deps.get(nid, [])
                sg_depth[nid] = 0 if not ps else 1 + max(sg_depth.get(p, 0) for p in ps)
                continue
            if nid in active:
                continue
            active.add(nid)
            stack.append((nid, True))
            for p in combined_deps.get(nid, []):
                if p not in sg_depth and p not in active:
                    stack.append((p, False))

    sg_nodes: List[dict] = []
    sg_edges: List[dict] = []
    for sg in records:
        sid = sg['subgoalId']
        dep_fids = [fid for fid in sg['dependsOnFactIds'] if fid in fact_ids]
        dep_sids = [dep for dep in sg['dependsOnSubgoalIds'] if dep in sg_ids]
        solved_fids = [fid for fid in sg['solvedFactIds'] if fid in fact_ids]
        desc = sg['description']
        if max_description_chars is not None and len(desc) > max_description_chars:
            desc = desc[:max_description_chars]
        sg_nodes.append({
            'id': sid,
            'title': sg['title'],
            'status': sg['status'],
            'description': desc,
            'dependsOnFactIds': dep_fids,
            'dependsOnSubgoalIds': dep_sids,
            'solvedFactIds': solved_fids,
            'abandonedReason': sg['abandonedReason'],
            'delegatedProjectId': sg['delegatedProjectId'],
            'reopenCount': len(sg['reopenHistory']),
            'depth': sg_depth.get(sid, 0),
            'createdAt': sg['createdAt'],
            'updatedAt': sg['updatedAt'],
        })
        for fid in dep_fids:
            sg_edges.append({'source': fid, 'target': sid, 'kind': 'fact_to_subgoal'})
        for dep_sid in dep_sids:
            sg_edges.append({'source': dep_sid, 'target': sid, 'kind': 'subgoal_to_subgoal'})
        if sg['status'] == 'solved':
            for fid in solved_fids:
                sg_edges.append({'source': sid, 'target': fid, 'kind': 'subgoal_solved_by'})
    return sg_nodes, sg_edges


def build_provenance_overlay(
    seeds_store: Optional[dict],
    imports_store: Optional[dict],
) -> Optional[dict]:
    """Build compact read-only provenance overlay for subprojects, closure seeds, and parent imports."""
    parent_id = None
    seed_mode = None
    invalidated_seed_ids: List[str] = []
    if isinstance(seeds_store, dict):
        if seeds_store.get('version') == 2 and isinstance(seeds_store.get('source'), dict):
            parent_id = seeds_store['source'].get('sourceProjectId')
            seed_mode = seeds_store.get('mode', 'closure_dag')
            if isinstance(seeds_store.get('invalidated'), dict):
                invalidated_seed_ids = sorted(seeds_store['invalidated'].keys())
        else:
            parent_id = seeds_store.get('parentProjectId')
    seeds_map = seeds_store.get('seeds') if isinstance(seeds_store, dict) and isinstance(seeds_store.get('seeds'), dict) else {}
    raw_imports = imports_store.get('imports') if isinstance(imports_store, dict) and isinstance(imports_store.get('imports'), list) else []
    if parent_id is None and not raw_imports:
        return None
    imports_out = []
    for imp in raw_imports:
        if not isinstance(imp, dict):
            continue
        closure = []
        for entry in (imp.get('closure') or []):
            if not isinstance(entry, dict):
                continue
            closure.append({
                'childFactId': str(entry.get('childFactId', '')),
                'author': str(entry.get('author', '')),
                'statementPreview': str(entry.get('statementPreview', ''))[:300],
                'selected': bool(entry.get('selected', False)),
            })
        imports_out.append({
            'importId': str(imp.get('importId', '')),
            'subgoalId': str(imp.get('subgoalId', '')),
            'childProjectId': str(imp.get('childProjectId', '')),
            'author': str(imp.get('author', '')),
            'mode': str(imp.get('mode', 'encapsulated')),
            'importedParentFactIds': list(imp.get('importedParentFactIds') or []),
            'seedFactIds': list(imp.get('seedFactIds') or []),
            'closureCount': len(closure),
            'closure': closure,
        })
    out = {
        'parentProjectId': parent_id,
        'seedFactIds': sorted(seeds_map.keys()),
        'imports': imports_out,
    }
    if seed_mode is not None:
        out['seedMode'] = seed_mode
        out['invalidatedSeedFactIds'] = invalidated_seed_ids
    return out


def _proof_fields(objectives, fid, *, preview=False):
    if objectives is None or fid not in objectives.active:
        return {}
    active = objectives.selected[fid]
    proofs = []
    for pid, p in objectives.proofs[fid].items():
        row = {'proofId': pid, 'author': p['author'], 'objectiveId': p['objective_id'],
               'predecessors': p['predecessors']}
        if not preview:
            row.update(proof=p['proof'], intuition=p['intuition'], externalRefs=p['external_refs'])
        proofs.append(row)
    return {'title': active['title'], 'activeProofId': active['proof_id'], 'proofs': proofs}


def build_factgraph(
    records: Iterable[dict],
    *,
    objectives=None,
    subgoals: Optional[Iterable[dict]] = None,
    provenance: Optional[dict] = None,
    pruned_count: int = 0,
) -> dict:
    """Build from one complete, authorized canonical observation (no filesystem IO).

    Unlike the upstream file walker, reject missing dependency nodes rather
    than rendering an incomplete observation as a shallower graph.
    """
    facts, ids, total = [], set(), 0
    for record in records:
        if len(facts) >= MAX_TREE_FILES:
            raise FactgraphSizeLimit('factgraph exceeds tree file budget')
        fact, size = _checked_fact(record)
        total += size
        if total > MAX_TREE_BYTES:
            raise FactgraphSizeLimit('factgraph exceeds tree byte budget')
        if fact['fact_id'] in ids:
            raise ValueError('duplicate canonical fact ID')
        ids.add(fact['fact_id'])
        facts.append(fact)
    if any(p not in ids for f in facts for p in f['predecessors']):
        raise ValueError('factgraph observation is missing a predecessor')
    facts.sort(key=lambda f: f['fact_id'])
    deps = {f['fact_id']: f['predecessors'] for f in facts}
    try:
        depth = _depths(deps)
    except RecursionError:
        raise FactgraphSizeLimit('factgraph exceeds upstream depth computation') from None
    nodes = [{
        'id': f['fact_id'], 'author': f['author'], 'problem_id': f['problem_id'],
        'statement': f['statement'], 'proof': f['proof'], 'intuition': f['intuition'],
        'predecessors': deps[f['fact_id']], 'depth': depth.get(f['fact_id'], 0),
        **_proof_fields(objectives, f['fact_id']),
    } for f in facts]
    edges = [{'source': p, 'target': f['fact_id']} for f in facts for p in deps[f['fact_id']]]
    result: Dict[str, Any] = {'nodes': nodes, 'edges': edges, 'max_depth': max(depth.values(), default=0)}
    sg_nodes, sg_edges = build_subgoal_overlay(subgoals, ids, depth)
    if sg_nodes:
        result['subgoals'] = sg_nodes
        result['subgoal_edges'] = sg_edges
    if provenance:
        result['provenance'] = provenance
    if isinstance(pruned_count, int) and pruned_count > 0:
        result['pruned_count'] = pruned_count
    if len(encoded(result)) > MAX_JSON:
        raise FactgraphSizeLimit('factgraph exceeds result byte budget')
    return result


INDEX_PREVIEW_CHARS = 120
INDEX_PAGE_MAX_BYTES = 512 << 10
INDEX_PAGE_MAX_LIMIT = 1024


def _collect_checked_facts(records: Iterable[dict]) -> tuple[List[dict], Dict[str, List[str]], Dict[str, int], int]:
    facts, ids, total, total_edges = [], set(), 0, 0
    for record in records:
        if len(facts) >= MAX_TREE_FILES:
            raise FactgraphSizeLimit('factgraph exceeds tree file budget')
        fact, size = _checked_fact(record)
        total += size
        if total > MAX_TREE_BYTES:
            raise FactgraphSizeLimit('factgraph exceeds tree byte budget')
        if fact['fact_id'] in ids:
            raise ValueError('duplicate canonical fact ID')
        ids.add(fact['fact_id'])
        total_edges += len(fact['predecessors'])
        facts.append(fact)
    if any(p not in ids for f in facts for p in f['predecessors']):
        raise ValueError('factgraph observation is missing a predecessor')
    facts.sort(key=lambda f: f['fact_id'])
    deps = {f['fact_id']: f['predecessors'] for f in facts}
    depth = _depths(deps)
    return facts, deps, depth, total_edges


def build_factgraph_index_page(
    records: Iterable[dict],
    *,
    offset: int = 0,
    limit: int = 512,
    max_bytes: int = INDEX_PAGE_MAX_BYTES,
    objectives=None,
    subgoals: Optional[Iterable[dict]] = None,
    provenance: Optional[dict] = None,
    pruned_count: int = 0,
) -> dict:
    """Build one bounded, lightweight topology/hover page for large graphs (up to MAX_TREE_FILES).

    Never raises Core's 1 MiB IPC cap: omits proof/intuition bodies and shrinks the page to fit max_bytes.
    """
    if type(offset) is not int or offset < 0 or type(limit) is not int or not (1 <= limit <= INDEX_PAGE_MAX_LIMIT):
        raise ValueError('invalid factgraph index pagination')
    facts, deps, depth, total_edges = _collect_checked_facts(records)
    fact_ids = set(deps.keys())
    total_nodes = len(facts)
    max_depth = max(depth.values(), default=0)
    sg_nodes, sg_edges = (
        build_subgoal_overlay(subgoals, fact_ids, depth, max_description_chars=600)
        if offset == 0 and subgoals else ([], [])
    )
    prov_overlay = provenance if (offset == 0 and provenance) else None
    if total_nodes == 0:
        if offset != 0:
            raise ValueError('invalid factgraph index offset')
        empty: Dict[str, Any] = {
            'nodes': [], 'max_depth': 0, 'total_nodes': 0, 'total_edges': 0,
            'offset': 0, 'returned': 0, 'has_more': False, 'next_offset': None,
        }
        if sg_nodes:
            empty['subgoals'] = sg_nodes
            empty['subgoal_edges'] = sg_edges
        if prov_overlay:
            empty['provenance'] = prov_overlay
        if offset == 0 and isinstance(pruned_count, int) and pruned_count > 0:
            empty['pruned_count'] = pruned_count
        if len(encoded(empty)) > max_bytes:
            raise FactgraphSizeLimit('factgraph index overlay exceeds response byte budget')
        return empty
    if offset >= total_nodes:
        raise ValueError('factgraph index offset out of range')
    rows = []
    for f in facts[offset:offset + limit]:
        fid = f['fact_id']
        stmt = f['statement']
        preview = stmt[:INDEX_PREVIEW_CHARS] if len(stmt) > INDEX_PREVIEW_CHARS else stmt
        rows.append({
            'id': fid, 'author': f['author'], 'depth': depth.get(fid, 0),
            'statement': preview, 'predecessors': deps[fid],
            **_proof_fields(objectives, fid, preview=True),
        })
    while True:
        end = offset + len(rows)
        has_more = end < total_nodes
        page: Dict[str, Any] = {
            'nodes': rows, 'max_depth': max_depth, 'total_nodes': total_nodes,
            'total_edges': total_edges, 'offset': offset, 'returned': len(rows),
            'has_more': has_more, 'next_offset': end if has_more else None,
        }
        if sg_nodes:
            page['subgoals'] = sg_nodes
            page['subgoal_edges'] = sg_edges
        if prov_overlay:
            page['provenance'] = prov_overlay
        if offset == 0 and isinstance(pruned_count, int) and pruned_count > 0:
            page['pruned_count'] = pruned_count
        if len(encoded(page)) <= max_bytes:
            return page
        if len(rows) <= 1:
            raise FactgraphSizeLimit('factgraph index row exceeds response byte budget')
        rows = rows[:max(1, len(rows) // 2)]


def build_factgraph_fact(record: dict, *, depth: int = 0, objectives=None) -> dict:
    """Build one complete fact DTO for on-demand inspection in a large graph."""
    fact, _ = _checked_fact(record)
    result = {
        'id': fact['fact_id'], 'author': fact['author'], 'problem_id': fact['problem_id'],
        'statement': fact['statement'], 'proof': fact['proof'], 'intuition': fact['intuition'],
        'predecessors': fact['predecessors'], 'depth': depth,
        **_proof_fields(objectives, fact['fact_id']),
    }
    if len(encoded(result)) > MAX_JSON:
        raise FactgraphSizeLimit('factgraph detail exceeds result byte budget')
    return result
