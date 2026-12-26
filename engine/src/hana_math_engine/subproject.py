"""Mount and invalidate fixed proof closures, and read historical seed and import ledgers."""
from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
import re
from typing import Any, Callable, Dict, Iterable, KeysView, List, Optional, Set, Tuple

from hana_math_engine.core._util import utc_now
from hana_math_engine.core.factgraph import fact_sections, parse_frontmatter, serialize_fact
from hana_math_engine.core.schema import Fact, clean_external_refs, compute_fact_id, is_fact_author

from . import memory as _memory
from . import objective_graph as _objective

SEEDS_RELPATH = Path('fact_graph') / 'seeds.json'
IMPORTS_RELPATH = Path('fact_graph') / 'imports.json'
GLOSSARY_RELPATH = Path('fact_graph') / 'glossary.json'

SEEDS_STORE_VERSION = 1
CLOSURE_SEEDS_STORE_VERSION = 2
IMPORTS_STORE_VERSION = 1
MAX_SEEDS = 128
MAX_CLOSURE_SEEDS = 512
MAX_CLOSURE_ROOTS = 64
MAX_IMPORTS = 256
MAX_INVALIDATION_REASON_BYTES = 4096
STATEMENT_PREVIEW_BYTES = 300

_FID_RE = re.compile(r'[0-9a-f]{16}')
_SHA_RE = re.compile(r'[0-9a-f]{64}')
_PROJECT_ID_RE = re.compile(r'[a-z0-9][a-z0-9-]{0,63}')
_ARTIFACT_ID_RE = re.compile(r'pa-[a-z0-9][a-z0-9-]{0,63}')


class SubprojectError(Exception):
    """Domain error translated to ``research.Rejected`` by the dispatcher."""
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _require(ok: bool, code: str, message: str) -> None:
    if not ok:
        raise SubprojectError(code, message)


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _decode_json_strict(raw: bytes, *, code: str, label: str) -> Any:
    def unique_pairs(pairs):
        obj = {}
        for key, val in pairs:
            if key in obj:
                raise ValueError('duplicate key')
            obj[key] = val
        return obj

    def reject_constant(_):
        raise ValueError('invalid JSON constant')

    try:
        return json.loads(
            raw.decode('utf-8'),
            object_pairs_hook=unique_pairs,
            parse_constant=reject_constant,
        )
    except (ValueError, UnicodeError, RecursionError):
        raise SubprojectError(code, f'invalid {label}') from None


def parse_fact_markdown(raw: str) -> Dict[str, Any]:
    """Parse canonical Danus fact markdown into its structured fields."""
    _require(isinstance(raw, str) and '\x00' not in raw, 'invalid_fact', 'invalid fact markdown')
    lines = raw.splitlines()
    _require(len(lines) >= 3 and lines[0].strip() == '---', 'invalid_fact', 'missing frontmatter start')
    close_idx = next((i for i in range(1, len(lines)) if lines[i].strip() == '---'), None)
    _require(close_idx is not None, 'invalid_fact', 'missing frontmatter close')

    fact_id = None
    problem_id = None
    author = None
    for line in lines[1:close_idx]:
        if line.startswith('fact_id:'):
            fact_id = line[len('fact_id:'):].strip()
        elif line.startswith('problem_id:'):
            problem_id = line[len('problem_id:'):].strip()
        elif line.startswith('author:'):
            author = line[len('author:'):].strip()

    _require(isinstance(fact_id, str) and _FID_RE.fullmatch(fact_id) is not None,
             'invalid_fact', 'invalid frontmatter fact_id')
    _require(isinstance(problem_id, str) and _PROJECT_ID_RE.fullmatch(problem_id) is not None,
             'invalid_fact', 'invalid frontmatter problem_id')
    _require(is_fact_author(author), 'invalid_fact', 'invalid frontmatter author')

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


def _empty_seeds_store() -> Dict[str, Any]:
    return {'version': SEEDS_STORE_VERSION, 'parentProjectId': None, 'seeds': {}}


def _validate_closure_seeds_store(data: Dict[str, Any]) -> Dict[str, Any]:
    _require(
        set(data.keys()) == {'version', 'mode', 'source', 'rootFactIds', 'mountedAt', 'seeds', 'invalidated'},
        'invalid_seeds', 'invalid closure seeds.json shape',
    )
    _require(data['mode'] == 'closure_dag', 'invalid_seeds', 'invalid closure seeds mode')
    source = data['source']
    _require(
        isinstance(source, dict) and set(source.keys()) == {'sourceProjectId', 'sourceArtifactId', 'sourceContentHash'},
        'invalid_seeds', 'invalid closure seeds source',
    )
    src_pid = source['sourceProjectId']
    src_aid = source['sourceArtifactId']
    src_hash = source['sourceContentHash']
    _require(isinstance(src_pid, str) and _PROJECT_ID_RE.fullmatch(src_pid) is not None,
             'invalid_seeds', 'invalid closure sourceProjectId')
    _require(isinstance(src_aid, str) and _ARTIFACT_ID_RE.fullmatch(src_aid) is not None,
             'invalid_seeds', 'invalid closure sourceArtifactId')
    _require(isinstance(src_hash, str) and _SHA_RE.fullmatch(src_hash) is not None,
             'invalid_seeds', 'invalid closure sourceContentHash')
    root_fids = data['rootFactIds']
    _require(
        isinstance(root_fids, list) and 1 <= len(root_fids) <= MAX_CLOSURE_ROOTS
        and all(isinstance(f, str) and _FID_RE.fullmatch(f) is not None for f in root_fids)
        and len(set(root_fids)) == len(root_fids),
        'invalid_seeds', 'invalid closure rootFactIds',
    )
    _require(isinstance(data['mountedAt'], str) and bool(data['mountedAt']) and '\x00' not in data['mountedAt'],
             'invalid_seeds', 'invalid closure mountedAt')
    raw_seeds = data['seeds']
    _require(isinstance(raw_seeds, dict) and 1 <= len(raw_seeds) <= MAX_CLOSURE_SEEDS,
             'invalid_seeds', 'invalid closure seeds map')
    cleaned_seeds: Dict[str, Dict[str, Any]] = {}
    expected_seed_keys = {
        'factId', 'predecessors', 'sourceAuthor', 'mountedSha256',
        'statementPreview', 'origin', 'readonly', 'seedProvenance',
    }
    expected_prov_keys = {'sourceProjectId', 'sourceArtifactId', 'sourceFactId', 'sourceContentSha256'}
    for fid, entry in raw_seeds.items():
        _require(isinstance(fid, str) and _FID_RE.fullmatch(fid) is not None,
                 'invalid_seeds', 'invalid closure seed factId key')
        _require(isinstance(entry, dict) and set(entry.keys()) == expected_seed_keys,
                 'invalid_seeds', 'invalid closure seed entry fields')
        _require(entry['factId'] == fid, 'invalid_seeds', 'mismatched closure seed factId')
        preds = entry['predecessors']
        _require(
            isinstance(preds, list) and all(isinstance(p, str) and _FID_RE.fullmatch(p) is not None for p in preds)
            and len(set(preds)) == len(preds),
            'invalid_seeds', 'invalid closure seed predecessors',
        )
        _require(isinstance(entry['sourceAuthor'], str) and bool(entry['sourceAuthor']) and '\x00' not in entry['sourceAuthor'],
                 'invalid_seeds', 'invalid closure seed sourceAuthor')
        _require(isinstance(entry['mountedSha256'], str) and _SHA_RE.fullmatch(entry['mountedSha256']) is not None,
                 'invalid_seeds', 'invalid closure seed mountedSha256')
        _require(isinstance(entry['statementPreview'], str) and '\x00' not in entry['statementPreview'],
                 'invalid_seeds', 'invalid closure seed statementPreview')
        _require(entry['origin'] == 'seeded' and entry['readonly'] is True,
                 'invalid_seeds', 'closure seed must be origin=seeded and readonly=true')
        prov = entry['seedProvenance']
        _require(isinstance(prov, dict) and set(prov.keys()) == expected_prov_keys,
                 'invalid_seeds', 'invalid seedProvenance')
        _require(prov['sourceProjectId'] == src_pid and prov['sourceArtifactId'] == src_aid
                 and prov['sourceFactId'] == fid
                 and isinstance(prov['sourceContentSha256'], str) and _SHA_RE.fullmatch(prov['sourceContentSha256']) is not None,
                 'invalid_seeds', 'invalid seedProvenance values')
        cleaned_seeds[fid] = {
            'factId': fid,
            'predecessors': list(preds),
            'sourceAuthor': entry['sourceAuthor'],
            'mountedSha256': entry['mountedSha256'],
            'statementPreview': entry['statementPreview'],
            'origin': 'seeded',
            'readonly': True,
            'seedProvenance': dict(prov),
        }
    for root_id in root_fids:
        _require(root_id in cleaned_seeds, 'invalid_seeds', f'closure root {root_id} missing from seeds')

    raw_inv = data['invalidated']
    _require(isinstance(raw_inv, dict), 'invalid_seeds', 'invalid closure invalidated map')
    cleaned_inv: Dict[str, Dict[str, Any]] = {}
    expected_inv_keys = {'factId', 'reason', 'evidenceSummary', 'author', 'invalidatedAt'}
    for fid, rec in raw_inv.items():
        _require(isinstance(fid, str) and fid in cleaned_seeds,
                 'invalid_seeds', f'invalidated seed {fid} is not a mounted seed')
        _require(isinstance(rec, dict) and set(rec.keys()) == expected_inv_keys,
                 'invalid_seeds', 'invalid seed invalidation entry')
        _require(rec['factId'] == fid, 'invalid_seeds', 'mismatched invalidated factId')
        _require(isinstance(rec['reason'], str) and bool(rec['reason'].strip()) and '\x00' not in rec['reason'],
                 'invalid_seeds', 'invalid seed invalidation reason')
        _require(rec['evidenceSummary'] is None or (isinstance(rec['evidenceSummary'], str) and '\x00' not in rec['evidenceSummary']),
                 'invalid_seeds', 'invalid seed invalidation evidenceSummary')
        _require(isinstance(rec['author'], str) and bool(rec['author']) and '\x00' not in rec['author'],
                 'invalid_seeds', 'invalid seed invalidation author')
        _require(isinstance(rec['invalidatedAt'], str) and bool(rec['invalidatedAt']) and '\x00' not in rec['invalidatedAt'],
                 'invalid_seeds', 'invalid seed invalidation timestamp')
        cleaned_inv[fid] = dict(rec)

    return {
        'version': CLOSURE_SEEDS_STORE_VERSION,
        'mode': 'closure_dag',
        'source': dict(source),
        'rootFactIds': list(root_fids),
        'mountedAt': data['mountedAt'],
        'seeds': cleaned_seeds,
        'invalidated': cleaned_inv,
    }


def _validate_seeds_store(data: Any) -> Dict[str, Any]:
    _require(isinstance(data, dict) and type(data.get('version')) is int,
             'invalid_seeds', 'invalid seeds.json shape')
    if data['version'] == CLOSURE_SEEDS_STORE_VERSION:
        return _validate_closure_seeds_store(data)
    _require(set(data.keys()) == {'version', 'parentProjectId', 'seeds'},
             'invalid_seeds', 'invalid seeds.json shape')
    _require(data['version'] == SEEDS_STORE_VERSION,
             'invalid_seeds', 'unsupported seeds.json version')
    parent_id = data['parentProjectId']
    _require(parent_id is None or (isinstance(parent_id, str) and _PROJECT_ID_RE.fullmatch(parent_id) is not None),
             'invalid_seeds', 'invalid seeds parentProjectId')
    raw_seeds = data['seeds']
    _require(isinstance(raw_seeds, dict) and len(raw_seeds) <= MAX_SEEDS,
             'invalid_seeds', 'invalid seeds map')
    cleaned: Dict[str, Dict[str, Any]] = {}
    for fid, entry in raw_seeds.items():
        _require(isinstance(fid, str) and _FID_RE.fullmatch(fid) is not None,
                 'invalid_seeds', 'invalid seed factId key')
        _require(isinstance(entry, dict), 'invalid_seeds', 'invalid seed entry')
        _require(
            set(entry.keys()) == {'factId', 'parentProjectId', 'parentAuthor', 'parentSha256', 'mountedSha256', 'statementPreview'},
            'invalid_seeds', 'invalid seed entry fields',
        )
        _require(entry['factId'] == fid, 'invalid_seeds', 'mismatched seed factId')
        _require(isinstance(entry['parentProjectId'], str) and entry['parentProjectId'] == parent_id,
                 'invalid_seeds', 'mismatched seed parentProjectId')
        _require(is_fact_author(entry['parentAuthor']), 'invalid_seeds', 'invalid seed parentAuthor')
        _require(isinstance(entry['parentSha256'], str) and _SHA_RE.fullmatch(entry['parentSha256']) is not None,
                 'invalid_seeds', 'invalid seed parentSha256')
        _require(isinstance(entry['mountedSha256'], str) and _SHA_RE.fullmatch(entry['mountedSha256']) is not None,
                 'invalid_seeds', 'invalid seed mountedSha256')
        _require(isinstance(entry['statementPreview'], str) and '\x00' not in entry['statementPreview'],
                 'invalid_seeds', 'invalid seed statementPreview')
        cleaned[fid] = dict(entry)
    return {'version': SEEDS_STORE_VERSION, 'parentProjectId': parent_id, 'seeds': cleaned}


def load_seeds(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    if inventory is not None:
        raw = inventory.get(SEEDS_RELPATH)
        if raw is None:
            return _empty_seeds_store()
    else:
        path = root / SEEDS_RELPATH
        if not path.exists():
            return _empty_seeds_store()
        raw = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
    return _validate_seeds_store(_decode_json_strict(raw, code='invalid_seeds', label='seeds.json'))


def load_seed_fact_ids(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> KeysView[str]:
    """Read-only fact IDs for both subproject and closure DAG mounts."""
    store = load_seeds(root, inventory=inventory, read_file_bytes=read_file_bytes)
    return store['seeds'].keys()


def _save_seeds(root: Path, store: Dict[str, Any]) -> None:
    validated = _validate_seeds_store(store)
    path = root / SEEDS_RELPATH
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        (json.dumps(validated, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + '\n').encode('utf-8')
    )


def _empty_imports_store() -> Dict[str, Any]:
    return {'version': IMPORTS_STORE_VERSION, 'nextSeq': 1, 'imports': []}


def _validate_imports_store(data: Any) -> Dict[str, Any]:
    _require(isinstance(data, dict) and set(data.keys()) == {'version', 'nextSeq', 'imports'},
             'invalid_imports', 'invalid imports.json shape')
    _require(type(data['version']) is int and data['version'] == IMPORTS_STORE_VERSION,
             'invalid_imports', 'unsupported imports.json version')
    _require(type(data['nextSeq']) is int and 1 <= data['nextSeq'] <= ((1 << 53) - 1),
             'invalid_imports', 'invalid imports nextSeq')
    _require(isinstance(data['imports'], list) and len(data['imports']) <= MAX_IMPORTS,
             'invalid_imports', 'invalid imports list')
    return copy.deepcopy(data)


def load_imports(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    if inventory is not None:
        raw = inventory.get(IMPORTS_RELPATH)
        if raw is None:
            return _empty_imports_store()
    else:
        path = root / IMPORTS_RELPATH
        if not path.exists():
            return _empty_imports_store()
        raw = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
    return _validate_imports_store(_decode_json_strict(raw, code='invalid_imports', label='imports.json'))


def _read_glossary(root: Path, *, read_file_bytes: Optional[Callable[[Path], bytes]] = None) -> Dict[str, str]:
    path = root / GLOSSARY_RELPATH
    if not path.exists():
        return {}
    raw = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
    data = _decode_json_strict(raw, code='invalid_glossary', label='glossary.json')
    _require(isinstance(data, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in data.items()),
             'invalid_glossary', 'glossary.json must be a string map')
    return dict(data)


def _write_glossary(root: Path, glossary_map: Dict[str, str]) -> None:
    path = root / GLOSSARY_RELPATH
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        (json.dumps(glossary_map, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + '\n').encode('utf-8')
    )


def _parse_closure_seed_item(item: Dict[str, Any], default_problem_id: str) -> Dict[str, Any]:
    """Validate and normalize one full-DAG seed input item (markdown or structured fields)."""
    _require(isinstance(item, dict), 'invalid_request', 'each closure seed must be an object')
    structured = {
        'factId', 'sourceContentSha256', 'problemId', 'author', 'predecessors',
        'statement', 'proof', 'intuition', 'glossaryIntroduces', 'externalRefs',
    }
    objective = 'proofId' in item
    if objective:
        required = structured | {'proofId', 'title', 'objectiveId', 'workerId'}
        _require(item.keys() == required and item['glossaryIntroduces'] == {},
                 'invalid_request', 'invalid Objective closure seed fields')
    else:
        _require(item.keys() <= structured | {'markdown'}, 'invalid_request', 'unexpected field in closure seed item')
    fid = item.get('factId')
    src_sha = item.get('sourceContentSha256')
    _require(isinstance(fid, str) and _FID_RE.fullmatch(fid) is not None,
             'invalid_request', 'closure seed factId must be 16hex')
    _require(isinstance(src_sha, str) and _SHA_RE.fullmatch(src_sha) is not None,
             'invalid_request', 'closure seed sourceContentSha256 must be 64hex')

    if 'markdown' in item and item['markdown'] is not None:
        markdown = item['markdown']
        _require(isinstance(markdown, str) and '\x00' not in markdown,
                 'invalid_request', 'invalid closure seed markdown')
        raw_bytes = markdown.encode('utf-8')
        _require(_sha256_bytes(raw_bytes) == src_sha, 'digest_mismatch',
                 f'closure seed {fid} markdown SHA-256 does not match sourceContentSha256')
        _require(not _objective.is_projection(raw_bytes), 'invalid_request', 'Objective seeds require a proof pin')
        parsed = parse_fact_markdown(markdown)
        _require(parsed['fact_id'] == fid, 'invalid_fact', f'closure seed frontmatter fact_id mismatch for {fid}')
        return {
            'factId': fid,
            'sourceContentSha256': src_sha,
            'problemId': parsed['problem_id'],
            'author': parsed['author'],
            'predecessors': list(parsed['predecessors']),
            'statement': parsed['statement'],
            'proof': parsed['proof'],
            'intuition': parsed['intuition'],
            'glossaryIntroduces': dict(parsed['glossary_introduces']),
            'externalRefs': list(parsed['external_refs']),
        }

    # Structured seeds bind either the canonical Objective proof or the complete generic fact.
    problem_id = item.get('problemId', default_problem_id)
    author = item.get('author')
    preds = item.get('predecessors')
    statement = item.get('statement')
    proof = item.get('proof')
    intuition = item.get('intuition') or ''
    gloss = item.get('glossaryIntroduces') or {}
    refs = item.get('externalRefs')

    _require(isinstance(problem_id, str) and _PROJECT_ID_RE.fullmatch(problem_id) is not None,
             'invalid_request', f'invalid problemId for closure seed {fid}')
    _require(isinstance(author, str) and bool(author.strip()) and '\x00' not in author,
             'invalid_request', f'invalid author for closure seed {fid}')
    _require(isinstance(preds, list) and all(isinstance(p, str) and _FID_RE.fullmatch(p) is not None for p in preds)
             and len(set(preds)) == len(preds),
             'invalid_request', f'invalid predecessors for closure seed {fid}')
    _require(isinstance(statement, str) and bool(statement.strip()) and '\x00' not in statement,
             'invalid_request', f'invalid statement for closure seed {fid}')
    _require(isinstance(proof, str) and bool(proof.strip()) and '\x00' not in proof,
             'invalid_request', f'invalid proof for closure seed {fid}')
    _require(isinstance(intuition, str) and '\x00' not in intuition,
             'invalid_request', f'invalid intuition for closure seed {fid}')
    _require(isinstance(gloss, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in gloss.items()),
             'invalid_request', f'invalid glossaryIntroduces for closure seed {fid}')
    _require(refs is None or (isinstance(refs, list) and all(isinstance(r, dict) for r in refs)),
             'invalid_request', f'invalid externalRefs for closure seed {fid}')
    if objective:
        try:
            raw_bytes = _objective.seed_proof_bytes(item)
        except (TypeError, ValueError) as error:
            raise SubprojectError('fact_tampered', f'closure seed {fid} proof identity mismatch') from error
        _require(_sha256_bytes(raw_bytes) == src_sha, 'digest_mismatch',
                 f'closure seed {fid} proof does not match sourceContentSha256')
        return {**item, 'proofBytes': raw_bytes}

    cleaned_refs = clean_external_refs(refs or [])
    expected_id = compute_fact_id(
        problem_id=problem_id,
        predecessors=preds,
        glossary_introduces=gloss,
        statement=statement,
        proof=proof,
    )
    _require(expected_id == fid, 'fact_tampered',
             f'closure seed {fid} content hash mismatch (expected {expected_id})')
    return {
        'factId': fid,
        'sourceContentSha256': src_sha,
        'problemId': problem_id,
        'author': author,
        'predecessors': list(preds),
        'statement': statement.strip(),
        'proof': proof.strip(),
        'intuition': intuition.strip(),
        'glossaryIntroduces': {str(k): str(v) for k, v in gloss.items()},
        'externalRefs': cleaned_refs,
    }


def mount_closure_seeds(
    root: Path,
    *,
    project_id: str,
    source_project_id: str,
    source_artifact_id: str,
    source_content_hash: str,
    root_fact_ids: List[str],
    facts: List[Dict[str, Any]],
    glossary: Optional[Dict[str, str]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Mount a full-DAG verified Proof Artifact closure as read-only seeds into a new project.

    Preserves every internal predecessor edge (no flat black-box collapsing),
    validates acyclicity, no dangling edges, root reachability, and fact integrity
    before writing any files.
    """
    _require(isinstance(source_project_id, str) and _PROJECT_ID_RE.fullmatch(source_project_id) is not None,
             'invalid_request', 'invalid sourceProjectId')
    _require(source_project_id != project_id, 'invalid_request', 'project cannot mount closure seeds from itself')
    _require(isinstance(source_artifact_id, str) and _ARTIFACT_ID_RE.fullmatch(source_artifact_id) is not None,
             'invalid_request', 'invalid sourceArtifactId')
    _require(isinstance(source_content_hash, str) and _SHA_RE.fullmatch(source_content_hash) is not None,
             'invalid_request', 'invalid sourceContentHash')
    _require(not (root / SEEDS_RELPATH).exists(), 'already_mounted', 'project seeds are already mounted')
    _require(isinstance(root_fact_ids, list) and 1 <= len(root_fact_ids) <= MAX_CLOSURE_ROOTS
             and all(isinstance(f, str) and _FID_RE.fullmatch(f) is not None for f in root_fact_ids)
             and len(set(root_fact_ids)) == len(root_fact_ids),
             'invalid_request', f'rootFactIds must contain 1..{MAX_CLOSURE_ROOTS} unique 16hex IDs')
    _require(isinstance(facts, list) and 1 <= len(facts) <= MAX_CLOSURE_SEEDS,
             'invalid_request', f'facts must contain 1..{MAX_CLOSURE_SEEDS} items')

    parsed_by_id: Dict[str, Dict[str, Any]] = {}
    for item in facts:
        parsed = _parse_closure_seed_item(item, source_project_id)
        fid = parsed['factId']
        _require(fid not in parsed_by_id, 'invalid_request', f'duplicate closure seed factId: {fid}')
        parsed_by_id[fid] = parsed

    for rid in root_fact_ids:
        _require(rid in parsed_by_id, 'missing_root', f'root factId {rid} missing from closure facts')

    # Verify no dangling edges, strictly acyclic (3-color DFS), and every fact is reachable from rootFactIds.
    for fid, entry in parsed_by_id.items():
        for pred in entry['predecessors']:
            _require(pred != fid, 'dependency_cycle', f'self-dependency detected at {fid}')
            _require(pred in parsed_by_id, 'dangling_predecessor',
                     f'closure seed {fid} depends on missing predecessor {pred}')
            _require('proofId' not in entry or 'proofId' in parsed_by_id[pred],
                     'invalid_fact', f'Objective seed {fid} has an unpinned premise {pred}')

    color: Dict[str, int] = {}
    reachable: Set[str] = set()

    def dfs(fid: str) -> None:
        state = color.get(fid, 0)
        if state == 2:
            return
        _require(state == 0, 'dependency_cycle', f'cyclic dependency detected at {fid}')
        color[fid] = 1
        reachable.add(fid)
        for pred in parsed_by_id[fid]['predecessors']:
            dfs(pred)
        color[fid] = 2

    for rid in root_fact_ids:
        dfs(rid)

    unreachable = sorted(set(parsed_by_id.keys()) - reachable)
    _require(not unreachable, 'unreachable_fact',
             f'closure contains facts not reachable from rootFactIds: {", ".join(unreachable[:5])}')

    facts_dir = root / 'fact_graph' / 'facts'
    merged_glossary: Dict[str, str] = _read_glossary(root, read_file_bytes=read_file_bytes)
    if glossary:
        for key, val in glossary.items():
            merged_glossary[str(key)] = str(val)

    pending_writes: List[Tuple[Path, bytes]] = []
    mounted_map: Dict[str, Dict[str, Any]] = {}
    edge_count = 0
    for fid in sorted(parsed_by_id.keys()):
        entry = parsed_by_id[fid]
        fact_path = facts_dir / f'{fid}.md'
        _require(not fact_path.exists(), 'conflict', f'seed fact already exists in project: {fid}')
        if 'proofId' in entry:
            proof_dir = root / _objective.PROOFS / fid
            _require(not proof_dir.exists(), 'conflict', f'seed proofs already exist in project: {fid}')
            mounted_bytes = entry['proofBytes']
            pending_writes.append((proof_dir / (entry['proofId'] + '.md'), mounted_bytes))
        else:
            mounted_fact = Fact(
                fact_id=fid,
                problem_id=entry['problemId'],
                author=entry['author'],
                predecessors=entry['predecessors'],
                statement=entry['statement'],
                proof=entry['proof'],
                glossary_introduces=entry['glossaryIntroduces'],
                intuition=entry['intuition'],
                external_refs=entry['externalRefs'],
            )
            mounted_bytes = serialize_fact(mounted_fact).replace('\r\n', '\n').encode('utf-8')
        for sym, defn in entry['glossaryIntroduces'].items():
            merged_glossary.setdefault(sym, defn)
        edge_count += len(entry['predecessors'])
        mounted_map[fid] = {
            'factId': fid,
            'predecessors': list(entry['predecessors']),
            'sourceAuthor': entry['author'],
            'mountedSha256': _sha256_bytes(mounted_bytes),
            'statementPreview': _memory.truncate_utf8(entry['statement'], STATEMENT_PREVIEW_BYTES),
            'origin': 'seeded',
            'readonly': True,
            'seedProvenance': {
                'sourceProjectId': source_project_id,
                'sourceArtifactId': source_artifact_id,
                'sourceFactId': fid,
                'sourceContentSha256': entry['sourceContentSha256'],
            },
        }
        pending_writes.append((fact_path, mounted_bytes))

    # All validation passed — write files into working snapshot.
    for path, mounted_bytes in pending_writes:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(mounted_bytes)

    mounted_at = utc_now()
    _save_seeds(root, {
        'version': CLOSURE_SEEDS_STORE_VERSION,
        'mode': 'closure_dag',
        'source': {
            'sourceProjectId': source_project_id,
            'sourceArtifactId': source_artifact_id,
            'sourceContentHash': source_content_hash,
        },
        'rootFactIds': list(root_fact_ids),
        'mountedAt': mounted_at,
        'seeds': mounted_map,
        'invalidated': {},
    })
    if merged_glossary:
        _write_glossary(root, merged_glossary)

    return {
        'mode': 'closure_dag',
        'sourceProjectId': source_project_id,
        'sourceArtifactId': source_artifact_id,
        'sourceContentHash': source_content_hash,
        'rootFactIds': list(root_fact_ids),
        'mountedCount': len(mounted_map),
        'edgeCount': edge_count,
        'seedFactIds': sorted(mounted_map.keys()),
        'glossaryCount': len(merged_glossary),
        'mountedAt': mounted_at,
    }


def _collect_local_dependents_map(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, List[str]]:
    """Build forward adjacency map ``pred -> [dependent_fact_ids]`` over live local facts."""
    dependents: Dict[str, List[str]] = {}
    if inventory is not None:
        fact_prefix = Path('fact_graph') / 'facts'
        rev_prefix = Path('fact_graph') / '_revoked'
        entries: List[Tuple[str, bytes]] = []
        for rel, data in inventory.items():
            if rel.parent == fact_prefix and rel.suffix.lower() == '.md' and _FID_RE.fullmatch(rel.stem):
                if (rev_prefix / rel.name) not in inventory:
                    entries.append((rel.stem, data))
    else:
        facts_dir = root / 'fact_graph' / 'facts'
        rev_dir = root / 'fact_graph' / '_revoked'
        entries = []
        if facts_dir.exists():
            for path in sorted(facts_dir.glob('*.md')):
                fid = path.stem
                if not _FID_RE.fullmatch(fid):
                    continue
                if (rev_dir / path.name).exists():
                    continue
                raw = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
                entries.append((fid, raw))
    for fid, raw in entries:
        try:
            fm = parse_frontmatter(raw.decode('utf-8'))
        except (UnicodeDecodeError, ValueError) as err:
            raise OSError(f'corrupt fact file {fid}: {err}') from err
        for pred in (fm.get('predecessors') or ()):
            if isinstance(pred, str) and _FID_RE.fullmatch(pred):
                dependents.setdefault(pred, []).append(fid)
    return dependents


def _compute_downstream_affected(
    root: Path,
    seed_ids_all: Set[str],
    start_ids: Iterable[str],
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Tuple[List[str], List[str], List[str]]:
    """Compute transitive downstream facts from ``start_ids``.

    Returns ``(affected_seed_ids, affected_local_ids, all_affected_ids)`` where
    ``affected_seed_ids`` excludes ``start_ids`` themselves and ``all_affected_ids``
    includes ``start_ids`` plus every transitively dependent fact.
    """
    starts = set(start_ids)
    if not starts:
        return [], [], []
    dependents = _collect_local_dependents_map(root, inventory=inventory, read_file_bytes=read_file_bytes)
    visited: Set[str] = set(starts)
    stack = list(starts)
    while stack:
        cur = stack.pop()
        for nxt in dependents.get(cur, ()):
            if nxt not in visited:
                visited.add(nxt)
                stack.append(nxt)
    downstream = visited - starts
    affected_seeds = sorted(fid for fid in downstream if fid in seed_ids_all)
    affected_local = sorted(fid for fid in downstream if fid not in seed_ids_all)
    return affected_seeds, affected_local, sorted(visited)


def invalidated_seed_closure(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Return locally invalidated seeds and every local/seeded fact transitively depending on them."""
    store = load_seeds(root, inventory=inventory, read_file_bytes=read_file_bytes)
    if store.get('version') != CLOSURE_SEEDS_STORE_VERSION or not store.get('invalidated'):
        return {
            'invalidatedSeeds': {},
            'affectedSeedFactIds': [],
            'affectedLocalFactIds': [],
            'affectedFactIds': set(),
        }
    inv_map = store['invalidated']
    seed_ids = set(store['seeds'].keys())
    aff_seeds, aff_local, aff_all = _compute_downstream_affected(
        root, seed_ids, inv_map.keys(), inventory=inventory, read_file_bytes=read_file_bytes,
    )
    return {
        'invalidatedSeeds': inv_map,
        'affectedSeedFactIds': aff_seeds,
        'affectedLocalFactIds': aff_local,
        'affectedFactIds': set(aff_all),
    }


def invalidate_seed(
    root: Path,
    *,
    fact_id: str,
    reason: str,
    author: str,
    evidence_summary: Optional[str] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Locally mark a mounted closure seed fact as invalidated and compute downstream cascade.

    Strictly local: never touches or revokes any file in the source project.
    """
    _require(isinstance(fact_id, str) and _FID_RE.fullmatch(fact_id) is not None,
             'invalid_request', 'invalid factId')
    _require(isinstance(reason, str) and bool(reason.strip()) and '\x00' not in reason
             and len(reason.encode('utf-8')) <= MAX_INVALIDATION_REASON_BYTES,
             'invalid_request', 'reason must be non-empty UTF-8 within 4096 bytes')
    if evidence_summary is not None:
        _require(isinstance(evidence_summary, str) and '\x00' not in evidence_summary
                 and len(evidence_summary.encode('utf-8')) <= MAX_INVALIDATION_REASON_BYTES,
                 'invalid_request', 'evidenceSummary must be UTF-8 within 4096 bytes')
        evidence_summary = evidence_summary.strip() or None
    _require(isinstance(author, str) and bool(author.strip()) and '\x00' not in author,
             'invalid_request', 'invalid author')

    _require((root / SEEDS_RELPATH).exists(), 'not_a_seed', 'project has no mounted seeds')
    store = load_seeds(root, read_file_bytes=read_file_bytes)
    _require(store.get('version') == CLOSURE_SEEDS_STORE_VERSION,
             'unsupported_seed_mode', 'local seed invalidation requires closure_dag mounted seeds')
    _require(fact_id in store['seeds'], 'not_a_seed', f'fact {fact_id} is not a mounted seed')
    _require(fact_id not in store['invalidated'], 'already_invalidated',
             f'seed fact {fact_id} is already locally invalidated')

    invalidated_at = utc_now()
    record = {
        'factId': fact_id,
        'reason': reason.strip(),
        'evidenceSummary': evidence_summary,
        'author': author.strip(),
        'invalidatedAt': invalidated_at,
    }
    store['invalidated'][fact_id] = record
    _save_seeds(root, store)

    seed_entry = store['seeds'][fact_id]
    aff_seeds, aff_local, aff_all = _compute_downstream_affected(
        root, set(store['seeds'].keys()), [fact_id], read_file_bytes=read_file_bytes,
    )
    return {
        'invalidatedFactId': fact_id,
        'seedProvenance': dict(seed_entry['seedProvenance']),
        'reason': record['reason'],
        'evidenceSummary': record['evidenceSummary'],
        'author': record['author'],
        'invalidatedAt': invalidated_at,
        'affectedSeedFactIds': aff_seeds,
        'affectedLocalFactIds': aff_local,
        'affectedFactIds': aff_all,
    }


def seed_status(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Read-only summary of mounted seeds, provenance, and local invalidation impact."""
    store = load_seeds(root, inventory=inventory, read_file_bytes=read_file_bytes)
    if store.get('version') == CLOSURE_SEEDS_STORE_VERSION:
        inv_info = invalidated_seed_closure(root, inventory=inventory, read_file_bytes=read_file_bytes)
        return {
            'mode': 'closure_dag',
            'source': store['source'],
            'rootFactIds': store['rootFactIds'],
            'mountedAt': store['mountedAt'],
            'seedCount': len(store['seeds']),
            'seedFactIds': sorted(store['seeds'].keys()),
            'seeds': store['seeds'],
            'invalidated': store['invalidated'],
            'invalidatedSeedFactIds': sorted(store['invalidated'].keys()),
            'affectedSeedFactIds': inv_info['affectedSeedFactIds'],
            'affectedLocalFactIds': inv_info['affectedLocalFactIds'],
            'affectedFactIds': sorted(inv_info['affectedFactIds']),
        }
    if store.get('parentProjectId') is not None:
        return {
            'mode': 'subproject_flat',
            'parentProjectId': store['parentProjectId'],
            'seedCount': len(store['seeds']),
            'seedFactIds': sorted(store['seeds'].keys()),
            'seeds': store['seeds'],
            'invalidated': {},
            'invalidatedSeedFactIds': [],
            'affectedSeedFactIds': [],
            'affectedLocalFactIds': [],
            'affectedFactIds': [],
        }
    return {
        'mode': 'none',
        'seedCount': 0,
        'seedFactIds': [],
        'seeds': {},
        'invalidated': {},
        'invalidatedSeedFactIds': [],
        'affectedSeedFactIds': [],
        'affectedLocalFactIds': [],
        'affectedFactIds': [],
    }
