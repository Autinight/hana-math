"""Deterministic Proof Artifact closure extraction, content hashing, and dynamic validity.

Implements Phase 1A of Proof Management & Refinement (v2.1 Frozen):
- Deterministic versioned closure ``Cl_V(R_V)`` over real verified predecessors
  (no version-layer predecessor rewriting in V1).
- Cycle, missing-fact, revoked-fact, and fact-content integrity detection.
- Immutable ``contentHash`` covering only canonical mathematical content
  (excluding ``currentValidity``, timestamps, and mutable runtime/UI state).
- Dynamic ``check_validity`` against live ``fact_graph`` without mutating
  immutable snapshots or hashes.
"""
from __future__ import annotations

import hashlib
import heapq
import json
from pathlib import Path
import re
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from hana_math_engine.core._util import utc_now
from hana_math_engine.core.factgraph import fact_sections, parse_frontmatter
from hana_math_engine.core.schema import clean_external_refs, compute_fact_id

from . import subproject as _subproject

ARTIFACT_KINDS = frozenset(('goal_proof', 'independent_result'))
MAX_ROOT_FACTS = 64
MAX_CLOSURE_FACTS = 512
MAX_TARGET_STATEMENT_BYTES = 256 * 1024

_FID_RE = re.compile(r'[0-9a-f]{16}')
_SHA_RE = re.compile(r'[0-9a-f]{64}')
_GLOSSARY_RELPATH = Path('fact_graph') / 'glossary.json'
_REVOCATION_LOG_RELPATH = Path('fact_graph') / 'revocation_log.jsonl'


class ProofArtifactError(Exception):
    """Domain error translated to ``research.Rejected`` by the dispatcher."""

    def __init__(self, code: str, message: str, details: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.code = code
        self.details = details


def _require(ok: bool, code: str, message: str) -> None:
    if not ok:
        raise ProofArtifactError(code, message)


def _canonical_json_bytes(value: Any) -> bytes:
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(',', ':'),
        allow_nan=False,
    ).encode('utf-8')


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _default_read_bytes(path: Path) -> bytes:
    return path.read_bytes()


def _parse_fact(raw: str) -> Dict[str, Any]:
    """Parse canonical fact markdown; permits non-ASCII author names while enforcing structure."""
    _require(isinstance(raw, str) and '\x00' not in raw, 'invalid_fact', 'invalid fact markdown')
    lines = raw.replace('\r\n', '\n').split('\n')
    _require(len(lines) >= 3 and lines[0].strip() == '---', 'invalid_fact', 'missing frontmatter start')
    close_idx = next((i for i in range(1, len(lines)) if lines[i].strip() == '---'), None)
    _require(close_idx is not None, 'invalid_fact', 'missing frontmatter close')

    fact_id = None
    problem_id = None
    author = None
    for line in lines[1:close_idx]:
        if line.startswith('proof_id:'):
            from .objective_graph import validate_proof
            try:
                return {**validate_proof(raw), 'glossary_introduces': {}, 'rawMarkdown': raw}
            except ValueError as error:
                raise ProofArtifactError('fact_tampered', 'Objective proof identity mismatch') from error
        if line.startswith('fact_id:'):
            fact_id = line[len('fact_id:'):].strip()
        elif line.startswith('problem_id:'):
            problem_id = line[len('problem_id:'):].strip()
        elif line.startswith('author:'):
            author = line[len('author:'):].strip()

    _require(isinstance(fact_id, str) and _FID_RE.fullmatch(fact_id) is not None,
             'invalid_fact', 'invalid frontmatter fact_id')
    _require(isinstance(problem_id, str) and bool(problem_id),
             'invalid_fact', 'invalid frontmatter problem_id')
    _require(isinstance(author, str) and bool(author),
             'invalid_fact', 'invalid frontmatter author')

    fm = parse_frontmatter(raw)
    preds = fm['predecessors']
    _require(isinstance(preds, list) and all(isinstance(p, str) and _FID_RE.fullmatch(p) for p in preds),
             'invalid_fact', 'invalid frontmatter predecessors')
    gloss = fm['glossary_introduces']
    _require(isinstance(gloss, dict), 'invalid_fact', 'invalid frontmatter glossary_introduces')
    refs = clean_external_refs(fm.get('external_refs'))

    try:
        sections = fact_sections(raw)
    except ValueError as error:
        _require(False, 'invalid_fact', str(error))
    statement, proof, intuition = (sections[key] for key in ('statement', 'proof', 'intuition'))

    return {
        'fact_id': fact_id,
        'problem_id': problem_id,
        'author': author,
        'predecessors': list(preds),
        'glossary_introduces': {str(k): str(v) for k, v in gloss.items()},
        'external_refs': refs,
        'statement': statement,
        'proof': proof,
        'intuition': intuition,
    }


def compute_content_hash(
    *,
    artifact_kind: str,
    target_statement: str,
    root_fact_ids: Sequence[str],
    facts: Sequence[Dict[str, Any]],
    definitions: Dict[str, str],
) -> str:
    """Compute immutable SHA-256 content hash over mathematical content only.

    Deliberately excludes ``currentValidity``, timestamps, runtime status,
    mutable UI display fields, and non-mathematical metadata so later Fact
    revocations never mutate historical hashes or break Paper Studio bindings.
    """
    _require(artifact_kind in ARTIFACT_KINDS, 'invalid_request', 'invalid artifactKind')
    normalized_roots = sorted(dict.fromkeys(root_fact_ids))
    sorted_facts = sorted(facts, key=lambda item: item['factId'])
    canonical_payload = {
        'schemaVersion': 1,
        'artifactKind': artifact_kind,
        'targetStatement': target_statement.strip(),
        'rootFactIds': normalized_roots,
        'facts': [
            {
                'factId': item['factId'],
                'predecessors': list(item['predecessors']),
                'statement': item['statement'],
                'proof': item['proof'],
                'glossaryIntroduces': {
                    str(k): str(v) for k, v in sorted((item.get('glossaryIntroduces') or {}).items())
                },
                'externalRefs': item.get('externalRefs') or [],
            }
            for item in sorted_facts
        ],
        'definitions': {str(k): str(v) for k, v in sorted(definitions.items())},
    }
    return _sha256_bytes(_canonical_json_bytes(canonical_payload))


def _load_json_object(path: Path, read_file_bytes: Callable[[Path], bytes], label: str) -> Dict[str, Any]:
    try:
        data = json.loads(read_file_bytes(path).decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError) as err:
        raise OSError(f'corrupt {label}: {err}') from err
    if not isinstance(data, dict):
        raise OSError(f'corrupt {label}: expected object')
    return data


def _load_project_glossary(shared_root: Path, read_file_bytes: Callable[[Path], bytes]) -> Dict[str, str]:
    path = shared_root / _GLOSSARY_RELPATH
    if not path.exists():
        return {}
    data = _load_json_object(path, read_file_bytes, 'project glossary.json')
    return {str(k): str(v) for k, v in data.items() if isinstance(k, str) and isinstance(v, str)}


def _load_revocation_reasons(shared_root: Path, read_file_bytes: Callable[[Path], bytes]) -> Dict[str, str]:
    path = shared_root / _REVOCATION_LOG_RELPATH
    if not path.exists():
        return {}
    reasons: Dict[str, str] = {}
    try:
        raw = read_file_bytes(path).decode('utf-8')
        for line in raw.split('\n'):
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            if isinstance(row, dict) and isinstance(row.get('fact_id'), str):
                reason = row.get('reason')
                if isinstance(reason, str) and reason.strip():
                    reasons[row['fact_id']] = reason
    except (UnicodeDecodeError, json.JSONDecodeError) as err:
        raise OSError(f'corrupt revocation log: {err}') from err
    return reasons


def _load_seed_hashes(shared_root: Path, read_file_bytes: Callable[[Path], bytes]) -> Dict[str, str]:
    path = shared_root / _subproject.SEEDS_RELPATH
    if not path.exists():
        return {}
    store = _load_json_object(path, read_file_bytes, 'seeds.json')
    seeds = store.get('seeds')
    if seeds is None:
        return {}
    if not isinstance(seeds, dict):
        raise OSError('corrupt seeds.json: seeds must be an object')
    out: Dict[str, str] = {}
    for fid, rec in seeds.items():
        if not (isinstance(fid, str) and isinstance(rec, dict)):
            continue
        digest = rec.get('mountedSha256') or rec.get('sha256')
        if isinstance(digest, str):
            out[fid] = digest
    return out


def _load_invalidated_seeds(shared_root: Path, read_file_bytes: Callable[[Path], bytes]) -> Dict[str, str]:
    path = shared_root / _subproject.SEEDS_RELPATH
    if not path.exists():
        return {}
    store = _load_json_object(path, read_file_bytes, 'seeds.json')
    inv = store.get('invalidated')
    if inv is None:
        return {}
    if not isinstance(inv, dict):
        raise OSError('corrupt seeds.json: invalidated must be an object')
    out: Dict[str, str] = {}
    for fid, rec in inv.items():
        if isinstance(fid, str) and isinstance(rec, dict):
            reason = rec.get('reason')
            out[fid] = reason.strip() if isinstance(reason, str) and reason.strip() else 'locally invalidated seed'
    return out


def _dedupe_external_refs(facts: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    seen: Set[str] = set()
    ordered: List[Tuple[str, Dict[str, Any]]] = []
    for fact in facts:
        for ref in fact.get('externalRefs') or []:
            key = _canonical_json_bytes(ref).decode('utf-8')
            if key in seen:
                continue
            seen.add(key)
            sort_key = (
                f"{str(ref.get('key', '')).lower()}|"
                f"{str(ref.get('arxiv', '')).lower()}|"
                f"{str(ref.get('title', '')).lower()}|{key}"
            )
            ordered.append((sort_key, ref))
    ordered.sort(key=lambda pair: pair[0])
    return [item for _, item in ordered]


def _proof_revoked(graph: Path, fid: str, proof_id: str) -> bool:
    return (graph / '_revoked_proofs' / fid / f'{proof_id}.json').exists()


def _check_selected_copy(graph: Path, fid: str, proof_id: str, raw: bytes,
                         reader: Callable[[Path], bytes]) -> None:
    archived = graph / 'proofs' / fid / f'{proof_id}.md'
    _require(archived.exists(), 'fact_missing', f'proof {proof_id} of {fid} not found')
    _require(reader(archived) == raw, 'fact_tampered', f'proof {proof_id} of {fid} differs from archive')


def _pinned_proof(graph: Path, fid: str, live: bytes, digest: Optional[str],
                  reader: Callable[[Path], bytes]) -> Optional[str]:
    """Resolve the existing digest-only IPC pin, never treating arbitrary drift as a switch."""
    selected = _parse_fact(live.decode('utf-8'))
    _require(selected['fact_id'] == fid, 'fact_tampered', 'fact identity mismatch')
    proof_id = selected.get('proof_id')
    if proof_id:
        _check_selected_copy(graph, fid, proof_id, live, reader)
    if digest is None or _sha256_bytes(live) == digest:
        return proof_id
    if proof_id:
        # Only a verified alternative of this very statement can justify a digest change.
        for path in (graph / 'proofs' / fid).glob('*.md'):
            if not _FID_RE.fullmatch(path.stem) or path.stem == proof_id:
                continue
            raw = reader(path)
            if _sha256_bytes(raw) != digest:
                continue
            pinned = _parse_fact(raw.decode('utf-8'))
            _require(pinned['fact_id'] == fid and pinned.get('proof_id') == path.stem
                     and pinned['statement'] == selected['statement'] and pinned['title'] == selected['title'],
                     'fact_tampered', 'proof identity mismatch')
            return path.stem
    raise ProofArtifactError('fact_tampered', f'fact {fid} digest mismatch')


def _read_verified_closure(
    shared_root: Path,
    roots: Sequence[str],
    reader: Callable[[Path], bytes],
    *,
    project_id: str,
    for_evidence: bool,
) -> Dict[str, Dict[str, Any]]:
    """Verify every reachable fact; only evidence reads can follow archived facts."""
    graph = shared_root / 'fact_graph'
    if for_evidence:
        # Evidence must fail closed on malformed seed metadata, not treat it as absent.
        try:
            store = _subproject.load_seeds(shared_root, read_file_bytes=reader)
        except _subproject.SubprojectError as error:
            raise ProofArtifactError(error.code, 'invalid seed metadata') from None
        seed_hashes = {fid: rec['mountedSha256'] for fid, rec in store['seeds'].items()}
        invalidated_seeds = store.get('invalidated', {})
    else:
        seed_hashes = _load_seed_hashes(shared_root, reader)
        invalidated_seeds = _load_invalidated_seeds(shared_root, reader)
    parsed_by_id: Dict[str, Dict[str, Any]] = {}
    pruned_ids: List[str] = []

    # 3-color DFS (0=unvisited, 1=visiting, 2=done) detects cycles & visits closure faithfully.
    color: Dict[str, int] = {}

    def visit(fid: str) -> None:
        state = color.get(fid, 0)
        if state == 2:
            return
        if state == 1:
            raise ProofArtifactError('dependency_cycle', f'cyclic fact dependency detected at {fid}')
        color[fid] = 1

        if fid in invalidated_seeds:
            reason = '' if for_evidence else f': {invalidated_seeds[fid]}'
            raise ProofArtifactError('seed_invalidated', f'seed fact {fid} is locally invalidated{reason}')
        if (graph / '_revoked' / f'{fid}.md').exists():
            raise ProofArtifactError('fact_revoked', f'fact {fid} has been revoked')
        fact_path = graph / 'facts' / f'{fid}.md'
        active = fact_path.exists()
        if not active:
            fact_path = graph / '_pruned' / f'{fid}.md'
            if not fact_path.exists():
                raise ProofArtifactError('fact_missing', f'fact {fid} not found in fact_graph')
            if not for_evidence:
                pruned_ids.append(fid)

        raw_bytes = reader(fact_path)
        sha = _sha256_bytes(raw_bytes)
        try:
            raw_text = raw_bytes.decode('utf-8')
        except UnicodeDecodeError:
            raise ProofArtifactError('invalid_fact', f'fact {fid} is not valid UTF-8') from None
        parsed = _parse_fact(raw_text)
        _require(parsed['fact_id'] == fid, 'invalid_fact',
                 f'fact filename {fid} does not match frontmatter fact_id {parsed["fact_id"]}')

        if fid in seed_hashes:
            _require(sha == seed_hashes[fid], 'fact_tampered', f'mounted seed fact {fid} digest mismatch')
        elif parsed.get('proof_id'):
            _require(parsed['problem_id'] == project_id, 'invalid_fact', f'proof of {fid} belongs to another project')
        else:
            expected_id = compute_fact_id(
                problem_id=parsed['problem_id'],
                predecessors=parsed['predecessors'],
                glossary_introduces=parsed['glossary_introduces'],
                statement=parsed['statement'],
                proof=parsed['proof'],
            )
            _require(expected_id == fid, 'fact_tampered',
                     f'fact {fid} content hash mismatch (expected {expected_id})')

        if proof_id := parsed.get('proof_id'):
            _require(not _proof_revoked(graph, fid, proof_id), 'fact_revoked',
                     f'proof {proof_id} of fact {fid} has been revoked')
            _check_selected_copy(graph, fid, proof_id, raw_bytes, reader)
        parsed['sha256'] = sha
        parsed['pruned'] = not active
        parsed_by_id[fid] = parsed
        _require(len(parsed_by_id) <= MAX_CLOSURE_FACTS, 'closure_too_large',
                 f'proof closure exceeds maximum of {MAX_CLOSURE_FACTS} facts')

        for pred in parsed['predecessors']:
            visit(pred)
        color[fid] = 2

    for root_id in roots:
        visit(root_id)
    if not for_evidence and pruned_ids:
        pruned_set = set(pruned_ids)
        ordered_ids, _, _ = _order_closure(parsed_by_id)
        ordered_pruned = [fid for fid in ordered_ids if fid in pruned_set]
        raise ProofArtifactError(
            'fact_pruned',
            f'pruned fact(s) in closure ({", ".join(ordered_pruned)}); have the project Main run fact_unprune with reason to restore them before extracting a new proof',
            details={'prunedFactIds': ordered_pruned},
        )
    return parsed_by_id


def _order_closure(
    parsed_by_id: Dict[str, Dict[str, Any]],
) -> Tuple[List[str], List[Dict[str, str]], Dict[str, int]]:
    # Canonical topological order (Kahn's algorithm with min-heap by fact_id: axioms first, roots last).
    in_degree: Dict[str, int] = {fid: 0 for fid in parsed_by_id}
    dependents: Dict[str, List[str]] = {fid: [] for fid in parsed_by_id}
    edges: List[Dict[str, str]] = []
    for fid, parsed in parsed_by_id.items():
        seen_preds: Set[str] = set()
        for pred in parsed['predecessors']:
            if pred in seen_preds:
                continue
            seen_preds.add(pred)
            in_degree[fid] += 1
            dependents[pred].append(fid)
            edges.append({'source': pred, 'target': fid})
    edges.sort(key=lambda e: (e['source'], e['target']))

    heap = [fid for fid, deg in in_degree.items() if deg == 0]
    heapq.heapify(heap)
    topo_order: List[str] = []
    depth_by_id: Dict[str, int] = {}
    while heap:
        fid = heapq.heappop(heap)
        topo_order.append(fid)
        preds = parsed_by_id[fid]['predecessors']
        depth_by_id[fid] = 0 if not preds else 1 + max(depth_by_id[p] for p in preds)
        for dep in dependents[fid]:
            in_degree[dep] -= 1
            if in_degree[dep] == 0:
                heapq.heappush(heap, dep)

    _require(len(topo_order) == len(parsed_by_id), 'dependency_cycle', 'cyclic dependency detected in closure')
    return topo_order, edges, depth_by_id


def proof_fact_evidence(
    shared_root: Path,
    *,
    project_id: str,
    fact_id: str,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Read a single claim and its verified dependency digests without building an artifact."""
    _require(isinstance(fact_id, str) and _FID_RE.fullmatch(fact_id) is not None,
             'invalid_request', 'invalid factId')
    facts = _read_verified_closure(shared_root, [fact_id], read_file_bytes or _default_read_bytes,
                                   project_id=project_id, for_evidence=True)
    order, _, _ = _order_closure(facts)
    root = facts[fact_id]
    return {
        'projectId': project_id,
        'factId': fact_id,
        'statement': root['statement'],
        'predecessors': root['predecessors'],
        'sha256': root['sha256'],
        'pruned': root['pruned'],
        'proofManifest': {
            'closureFactIds': order,
            'factDigests': {fid: facts[fid]['sha256'] for fid in order},
        },
    }


def extract_closure(
    shared_root: Path,
    *,
    project_id: str,
    root_fact_ids: Sequence[str],
    artifact_kind: str,
    target_statement: Optional[str],
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Deterministically extract ``Cl_V(R_V)`` over real verified predecessors.

    Faithfully includes every declared predecessor of every reached fact without
    semantic pruning. Rejects missing facts, revoked facts, tampered fact IDs,
    and cyclic dependencies.
    """
    reader = read_file_bytes or _default_read_bytes
    _require(artifact_kind in ARTIFACT_KINDS, 'invalid_request',
             'artifactKind must be goal_proof or independent_result')
    _require(isinstance(root_fact_ids, (list, tuple)) and 1 <= len(root_fact_ids) <= MAX_ROOT_FACTS,
             'invalid_request', f'rootFactIds must contain 1..{MAX_ROOT_FACTS} unique 16hex IDs')

    roots: List[str] = []
    seen_roots: Set[str] = set()
    for fid in root_fact_ids:
        _require(isinstance(fid, str) and _FID_RE.fullmatch(fid) is not None,
                 'invalid_request', f'invalid root factId: {fid}')
        _require(fid not in seen_roots, 'invalid_request', f'duplicate root factId: {fid}')
        seen_roots.add(fid)
        roots.append(fid)

    # The App resolves the original problem. A single root is not evidence of its target.
    _require(isinstance(target_statement, str) and bool(target_statement.strip())
             and len(target_statement.encode('utf-8')) <= MAX_TARGET_STATEMENT_BYTES
             and '\x00' not in target_statement,
             'invalid_request', 'targetStatement must be non-empty UTF-8 within 256 KiB')
    parsed_by_id = _read_verified_closure(shared_root, roots, reader, project_id=project_id, for_evidence=False)

    topo_order, edges, depth_by_id = _order_closure(parsed_by_id)
    # Collect definitions introduced by facts in the closure (preferring closure fact declarations,
    # supplemented by project glossary for matching keys).
    project_glossary = _load_project_glossary(shared_root, reader)
    definitions: Dict[str, str] = {}
    for fid in topo_order:
        for sym, desc in parsed_by_id[fid]['glossary_introduces'].items():
            definitions[sym] = desc
    for sym in list(definitions.keys()):
        if not definitions[sym] and sym in project_glossary:
            definitions[sym] = project_glossary[sym]
    definitions = {k: definitions[k] for k in sorted(definitions)}

    facts_out: List[Dict[str, Any]] = []
    for fid in topo_order:
        p = parsed_by_id[fid]
        facts_out.append({
            'factId': fid,
            **({'proofId': p['proof_id'], 'rawMarkdown': p['rawMarkdown'], 'title': p['title'],
                'objectiveId': p.get('objective_id'), 'workerId': p.get('worker_id')}
               if p.get('proof_id') else {}),
            'problemId': p['problem_id'],
            'author': p['author'],
            'predecessors': list(p['predecessors']),
            'statement': p['statement'],
            'proof': p['proof'],
            'intuition': p['intuition'],
            'glossaryIntroduces': dict(sorted(p['glossary_introduces'].items())),
            'externalRefs': list(p['external_refs']),
            'sha256': p['sha256'],
            'depth': depth_by_id[fid],
        })

    external_refs = _dedupe_external_refs(facts_out)
    max_depth = max(depth_by_id.values(), default=0)
    checked_at = utc_now()
    content_hash = compute_content_hash(
        artifact_kind=artifact_kind,
        target_statement=target_statement,
        root_fact_ids=roots,
        facts=facts_out,
        definitions=definitions,
    )

    result = {
        'schemaVersion': 1,
        'projectId': project_id,
        'artifactKind': artifact_kind,
        'targetStatement': target_statement.strip(),
        'rootFactIds': roots,
        'proofManifest': {
            'rootFactIds': roots,
            'closureFactIds': topo_order,
            'factDigests': {fid: parsed_by_id[fid]['sha256'] for fid in topo_order},
            'factCount': len(topo_order),
            'edgeCount': len(edges),
            'maxDepth': max_depth,
        },
        'facts': facts_out,
        'bodiesOmitted': False,
        'edges': edges,
        'definitions': definitions,
        'externalRefs': external_refs,
        'contentHash': content_hash,
        'validationSnapshot': {
            'status': 'verified',
            'checkedAt': checked_at,
            'factCount': len(topo_order),
            'edgeCount': len(edges),
            'allFactsPresent': True,
            'cycleFree': True,
            'revokedFactIds': [],
            'missingFactIds': [],
        },
        'currentValidity': {
            'status': 'valid',
            'checkedAt': checked_at,
            'revokedFactIds': [],
            'missingFactIds': [],
            'tamperedFactIds': [],
            'revocationReasons': {},
            'reason': None,
        },
    }
    proof_ids = {item['factId']: item['proofId'] for item in facts_out if 'proofId' in item}
    if proof_ids:
        result['proofManifest']['proofIds'] = proof_ids
    # Guard Core 1 MiB IPC ceiling: contentHash is already computed over full proof bodies;
    # for very large closures, omit inline proof/intuition text so App hydrates via fact_get.
    encoded_size = len(json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
    if encoded_size > 768 * 1024:
        result['bodiesOmitted'] = True
        result['facts'] = [
            {k: v for k, v in item.items() if k not in ('proof', 'intuition', 'rawMarkdown')}
            for item in facts_out
        ]
    return result


def check_validity(
    shared_root: Path,
    *,
    closure_fact_ids: Sequence[str],
    fact_digests: Optional[Dict[str, str]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Dynamically evaluate current mathematical validity of a closure against live ``fact_graph``.

    Read-only and side-effect free: never modifies any immutable snapshot or ``contentHash``.
    """
    reader = read_file_bytes or _default_read_bytes
    _require(isinstance(closure_fact_ids, (list, tuple)) and 1 <= len(closure_fact_ids) <= MAX_CLOSURE_FACTS,
             'invalid_request', f'closureFactIds must contain 1..{MAX_CLOSURE_FACTS} unique 16hex IDs')
    seen: Set[str] = set()
    ids: List[str] = []
    for fid in closure_fact_ids:
        _require(isinstance(fid, str) and _FID_RE.fullmatch(fid) is not None,
                 'invalid_request', f'invalid closure factId: {fid}')
        _require(fid not in seen, 'invalid_request', f'duplicate closure factId: {fid}')
        seen.add(fid)
        ids.append(fid)

    digests = fact_digests or {}
    if fact_digests is not None:
        _require(isinstance(fact_digests, dict), 'invalid_request', 'factDigests must be an object')
        for k, v in fact_digests.items():
            _require(isinstance(k, str) and _FID_RE.fullmatch(k) is not None
                     and isinstance(v, str) and _SHA_RE.fullmatch(v) is not None,
                     'invalid_request', 'invalid factDigests entry')

    facts_dir = shared_root / 'fact_graph' / 'facts'
    pruned_dir = shared_root / 'fact_graph' / '_pruned'
    revoked_dir = shared_root / 'fact_graph' / '_revoked'
    invalidated_seeds = _load_invalidated_seeds(shared_root, reader)
    revoked_ids: List[str] = []
    revoked_proofs: Dict[str, str] = {}
    missing_ids: List[str] = []
    tampered_ids: List[str] = []
    invalidated_seed_ids: List[str] = []
    invalidation_reasons: Dict[str, str] = {}

    for fid in ids:
        fact_path = facts_dir / f'{fid}.md'
        pruned_path = pruned_dir / f'{fid}.md'
        revoked_path = revoked_dir / f'{fid}.md'
        if revoked_path.exists():
            revoked_ids.append(fid)
            continue
        live_path = fact_path if fact_path.exists() else (pruned_path if pruned_path.exists() else None)
        # A lost last proof still has an immutable pin. Resolve it for the
        # invalidation report only; this projection can never establish validity.
        unproved = live_path is None
        if unproved:
            live_path = facts_dir.parent / '_unproved' / f'{fid}.md'
            if not live_path.exists():
                missing_ids.append(fid)
                continue
        if fid in invalidated_seeds:
            invalidated_seed_ids.append(fid)
            invalidation_reasons[fid] = invalidated_seeds[fid]
        try:
            proof_id = _pinned_proof(facts_dir.parent, fid, reader(live_path), digests.get(fid), reader)
            if proof_id and _proof_revoked(facts_dir.parent, fid, proof_id):
                revoked_proofs[fid] = proof_id
            elif unproved:
                tampered_ids.append(fid)
        except (ProofArtifactError, ValueError) as error:
            if isinstance(error, ProofArtifactError) and error.code == 'fact_missing':
                missing_ids.append(fid)
            else:
                tampered_ids.append(fid)

    revocation_reasons: Dict[str, str] = {}
    if revoked_ids:
        all_reasons = _load_revocation_reasons(shared_root, reader)
        for fid in revoked_ids:
            if fid in all_reasons:
                revocation_reasons[fid] = all_reasons[fid]

    valid = not revoked_ids and not revoked_proofs and not missing_ids and not tampered_ids and not invalidated_seed_ids
    reason_parts: List[str] = []
    if revoked_ids:
        reason_parts.append(f'revoked dependency ({len(revoked_ids)}): {", ".join(revoked_ids)}')
    if revoked_proofs:
        reason_parts.append(f'revoked proof(s): {", ".join(revoked_proofs.values())}')
    if invalidated_seed_ids:
        reason_parts.append(f'invalidated seed dependency ({len(invalidated_seed_ids)}): {", ".join(invalidated_seed_ids)}')
    if missing_ids:
        reason_parts.append(f'missing dependency ({len(missing_ids)}): {", ".join(missing_ids)}')
    if tampered_ids:
        reason_parts.append(f'digest mismatch ({len(tampered_ids)}): {", ".join(tampered_ids)}')

    return {
        'status': 'valid' if valid else 'invalid',
        'checkedAt': utc_now(),
        'revokedFactIds': revoked_ids,
        'revokedProofIds': list(revoked_proofs.values()),
        'revokedProofs': revoked_proofs,
        'invalidatedSeedFactIds': invalidated_seed_ids,
        'missingFactIds': missing_ids,
        'tamperedFactIds': tampered_ids,
        'revocationReasons': revocation_reasons,
        'invalidationReasons': invalidation_reasons,
        'reason': None if valid else f'Created as verified; currently invalid due to {"; ".join(reason_parts)}',
    }
