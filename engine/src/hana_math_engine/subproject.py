"""Phase 3A subproject read-only seed mounting, mechanical merge verification, and provenance ledger.

Keeps vendored ``danus.core`` untouched while providing:
- Read-only parent seed mounting (``shared/fact_graph/seeds.json`` + mounted
  ``shared/fact_graph/facts/<fid>.md`` files + inherited ``glossary.json``).
- Deterministic child closure export (``export_bundle``) verifying every
  non-seed fact's ``compute_fact_id`` integrity and every mounted seed's SHA-256.
- Deterministic parent import (``import_bundle``) without re-running Verifier:
  verifies bundle integrity, live parent seed hashes/non-revocation, glossary
  non-conflict, writes ``encapsulated`` (default) or ``closure`` facts with
  ``author = sub-<uuid前8位>`` and exact parent seed predecessor closure for
  ``fact_revoke`` cascade integrity, appends provenance to
  ``shared/fact_graph/imports.json``, and atomically transitions the parent
  ``subgoal`` from ``delegated`` to ``solved``.
"""
from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
import re
from typing import Any, Callable, Dict, Iterable, KeysView, List, Optional, Set, Tuple

from hana_math_engine.core._util import utc_now
from hana_math_engine.core.factgraph import FactGraph, fact_sections, parse_frontmatter, serialize_fact
from hana_math_engine.core.schema import AUTHOR_ID, Fact, clean_external_refs, compute_fact_id, is_fact_author

from . import memory as _memory
from . import objective_graph as _objective
from . import subgoal as _subgoal

SEEDS_RELPATH = Path('fact_graph') / 'seeds.json'
IMPORTS_RELPATH = Path('fact_graph') / 'imports.json'
GLOSSARY_RELPATH = Path('fact_graph') / 'glossary.json'

SEEDS_STORE_VERSION = 1
CLOSURE_SEEDS_STORE_VERSION = 2
IMPORTS_STORE_VERSION = 1
MAX_SEEDS = 128
MAX_CLOSURE_SEEDS = 512
MAX_CLOSURE_ROOTS = 64
MAX_SELECTED_FACTS = 64
MAX_CLOSURE_FACTS = 128
MAX_IMPORTS = 256
MAX_INVALIDATION_REASON_BYTES = 4096
STATEMENT_PREVIEW_BYTES = 300

_FID_RE = re.compile(r'[0-9a-f]{16}')
_SHA_RE = re.compile(r'[0-9a-f]{64}')
_PROJECT_ID_RE = re.compile(r'[a-z0-9][a-z0-9-]{0,63}')
_ARTIFACT_ID_RE = re.compile(r'pa-[a-z0-9][a-z0-9-]{0,63}')
_MERGE_MODES = frozenset(('encapsulated', 'closure'))


class SubprojectError(Exception):
    """Domain error translated to ``research.Rejected`` by the dispatcher."""
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _require(ok: bool, code: str, message: str) -> None:
    if not ok:
        raise SubprojectError(code, message)


def _canonical_json_bytes(value: Any) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False,
    ).encode('utf-8')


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


def subproject_author(child_project_id: str) -> str:
    """Derive canonical imported fact author ``sub-<uuid前8位>`` from ``childProjectId``."""
    _require(
        isinstance(child_project_id, str) and _PROJECT_ID_RE.fullmatch(child_project_id) is not None,
        'invalid_request', 'invalid childProjectId',
    )
    tail = child_project_id[len('project-'):] if child_project_id.startswith('project-') else child_project_id
    short = tail[:8].rstrip('-')
    if not short:
        short = child_project_id[:8].rstrip('-')
    author = f'sub-{short}'
    _require(AUTHOR_ID.fullmatch(author) is not None, 'invalid_request', 'invalid derived subproject author')
    return author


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


def is_seed_fact(
    root: Path,
    fact_id: str,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> bool:
    if not (isinstance(fact_id, str) and _FID_RE.fullmatch(fact_id)):
        return False
    return fact_id in load_seed_fact_ids(root, inventory=inventory, read_file_bytes=read_file_bytes)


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


def _save_imports(root: Path, store: Dict[str, Any]) -> None:
    validated = _validate_imports_store(store)
    path = root / IMPORTS_RELPATH
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        (json.dumps(validated, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + '\n').encode('utf-8')
    )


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


def mount_seeds(
    root: Path,
    *,
    child_project_id: str,
    parent_project_id: str,
    seeds: List[Dict[str, Any]],
    glossary: Optional[Dict[str, str]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Freeze and mount read-only parent seed facts + glossary into a child project."""
    _require(isinstance(parent_project_id, str) and _PROJECT_ID_RE.fullmatch(parent_project_id) is not None,
             'invalid_request', 'invalid parentProjectId')
    _require(parent_project_id != child_project_id, 'invalid_request', 'child project cannot mount itself as parent')
    _require(not (root / SEEDS_RELPATH).exists(), 'already_mounted', 'subproject seeds are already mounted')
    _require(isinstance(seeds, list) and len(seeds) <= MAX_SEEDS, 'invalid_request', 'invalid seeds list')

    seen_fids: Set[str] = set()
    mounted_map: Dict[str, Dict[str, Any]] = {}
    merged_glossary: Dict[str, str] = _read_glossary(root, read_file_bytes=read_file_bytes)
    if glossary:
        for key, val in glossary.items():
            merged_glossary[str(key)] = str(val)

    facts_dir = root / 'fact_graph' / 'facts'
    pending_writes: List[Tuple[str, bytes]] = []
    mounted_ids: List[str] = []
    for item in seeds:
        _require(isinstance(item, dict) and set(item.keys()) == {'factId', 'parentSha256', 'markdown'},
                 'invalid_request', 'each seed requires factId, parentSha256, markdown')
        fid = item['factId']
        parent_sha = item['parentSha256']
        markdown = item['markdown']
        _require(isinstance(fid, str) and _FID_RE.fullmatch(fid) is not None and fid not in seen_fids,
                 'invalid_request', 'seed factId must be unique 16hex')
        _require(isinstance(parent_sha, str) and _SHA_RE.fullmatch(parent_sha) is not None,
                 'invalid_request', 'seed parentSha256 must be 64hex')
        _require(isinstance(markdown, str) and '\x00' not in markdown,
                 'invalid_request', 'invalid seed markdown')
        raw_bytes = markdown.encode('utf-8')
        _require(_sha256_bytes(raw_bytes) == parent_sha, 'digest_mismatch',
                 f'seed {fid} markdown SHA-256 does not match parentSha256')

        parsed = parse_fact_markdown(markdown)
        _require(parsed['fact_id'] == fid, 'invalid_fact', f'seed frontmatter fact_id mismatch for {fid}')
        _require(parsed['problem_id'] == parent_project_id, 'invalid_fact',
                 f'seed {fid} problem_id does not match parentProjectId')

        # Mount as a root node (predecessors=[]) inside child's local graph so child DAG has no dangling parent edges.
        mounted_fact = Fact(
            fact_id=fid,
            problem_id=parent_project_id,
            author='parent-seed',
            predecessors=[],
            statement=parsed['statement'],
            proof=parsed['proof'],
            glossary_introduces=parsed['glossary_introduces'],
            intuition=parsed['intuition'],
            external_refs=parsed['external_refs'],
        )
        mounted_bytes = serialize_fact(mounted_fact).replace('\r\n', '\n').encode('utf-8')
        fact_path = facts_dir / f'{fid}.md'
        _require(not fact_path.exists(), 'conflict', f'seed fact already exists in child: {fid}')
        for sym, defn in parsed['glossary_introduces'].items():
            merged_glossary.setdefault(sym, defn)

        mounted_map[fid] = {
            'factId': fid,
            'parentProjectId': parent_project_id,
            'parentAuthor': parsed['author'],
            'parentSha256': parent_sha,
            'mountedSha256': _sha256_bytes(mounted_bytes),
            'statementPreview': _memory.truncate_utf8(parsed['statement'], STATEMENT_PREVIEW_BYTES),
        }
        seen_fids.add(fid)
        mounted_ids.append(fid)
        pending_writes.append((fid, mounted_bytes))

    # All validation passed — write files atomically into working snapshot.
    if pending_writes:
        facts_dir.mkdir(parents=True, exist_ok=True)
        for fid, mounted_bytes in pending_writes:
            (facts_dir / f'{fid}.md').write_bytes(mounted_bytes)

    _save_seeds(root, {
        'version': SEEDS_STORE_VERSION,
        'parentProjectId': parent_project_id,
        'seeds': mounted_map,
    })
    if merged_glossary:
        _write_glossary(root, merged_glossary)

    return {
        'parentProjectId': parent_project_id,
        'mountedCount': len(mounted_ids),
        'seedFactIds': mounted_ids,
        'glossaryCount': len(merged_glossary),
    }


def _compute_bundle_sha256(
    *,
    child_project_id: str,
    parent_project_id: str,
    selected_fact_ids: List[str],
    reached_seeds: List[Dict[str, str]],
    closure_facts: List[Dict[str, str]],
) -> str:
    payload = {
        'childProjectId': child_project_id,
        'parentProjectId': parent_project_id,
        'selectedFactIds': selected_fact_ids,
        'reachedSeeds': reached_seeds,
        'closureFacts': closure_facts,
    }
    return _sha256_bytes(_canonical_json_bytes(payload))


def _read_shared_fact_bytes(
    root: Path,
    fid: str,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> bytes:
    rev_rel = Path('fact_graph') / '_revoked' / f'{fid}.md'
    fact_rel = Path('fact_graph') / 'facts' / f'{fid}.md'
    if inventory is not None:
        _require(rev_rel not in inventory, 'revoked', f'fact is revoked: {fid}')
        _require(fact_rel in inventory, 'not_found', f'fact not found: {fid}')
        return inventory[fact_rel]
    _require(not (root / rev_rel).exists(), 'revoked', f'fact is revoked: {fid}')
    path = root / fact_rel
    _require(path.exists(), 'not_found', f'fact not found: {fid}')
    return read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()


def export_bundle(
    root: Path,
    *,
    child_project_id: str,
    fact_ids: List[str],
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Deterministically verify and export a child project's transitive closure bundle."""
    _require(isinstance(fact_ids, list) and 1 <= len(fact_ids) <= MAX_SELECTED_FACTS,
             'invalid_request', 'factIds must contain 1..64 unique 16hex IDs')
    _require(all(isinstance(f, str) and _FID_RE.fullmatch(f) for f in fact_ids) and len(set(fact_ids)) == len(fact_ids),
             'invalid_request', 'factIds must contain 1..64 unique 16hex IDs')

    seeds_store = load_seeds(root, inventory=inventory, read_file_bytes=read_file_bytes)
    _require(seeds_store.get('version') == SEEDS_STORE_VERSION,
             'not_subproject', 'project has no mounted subproject parent')
    parent_project_id = seeds_store.get('parentProjectId')
    _require(isinstance(parent_project_id, str) and bool(parent_project_id),
             'not_subproject', 'project has no mounted subproject parent')
    seeds = seeds_store['seeds']

    for fid in fact_ids:
        _require(fid not in seeds, 'invalid_request', f'cannot export mounted parent seed directly: {fid}')

    visit_state: Dict[str, int] = {}  # 1 = visiting, 2 = done
    reached_seeds_map: Dict[str, Dict[str, str]] = {}
    closure_facts: List[Dict[str, str]] = []

    def visit(fid: str) -> None:
        mark = visit_state.get(fid, 0)
        if mark == 2:
            return
        _require(mark == 0, 'cycle_detected', f'fact predecessor cycle involving {fid}')
        visit_state[fid] = 1

        if fid in seeds:
            raw_bytes = _read_shared_fact_bytes(root, fid, inventory=inventory, read_file_bytes=read_file_bytes)
            _require(_sha256_bytes(raw_bytes) == seeds[fid]['mountedSha256'],
                     'seed_tampered', f'mounted seed {fid} does not match frozen digest')
            reached_seeds_map[fid] = {
                'factId': fid,
                'parentSha256': seeds[fid]['parentSha256'],
            }
            visit_state[fid] = 2
            return

        raw_bytes = _read_shared_fact_bytes(root, fid, inventory=inventory, read_file_bytes=read_file_bytes)
        try:
            raw_text = raw_bytes.decode('utf-8')
        except UnicodeError:
            raise SubprojectError('invalid_fact', f'non-UTF-8 fact file: {fid}') from None
        parsed = parse_fact_markdown(raw_text)
        _require(parsed['fact_id'] == fid, 'fact_integrity_failed', f'frontmatter fact_id mismatch: {fid}')
        _require(parsed['problem_id'] == child_project_id, 'fact_integrity_failed',
                 f'fact {fid} problem_id does not match child project')
        expected_fid = compute_fact_id(
            problem_id=child_project_id,
            predecessors=parsed['predecessors'],
            glossary_introduces=parsed['glossary_introduces'],
            statement=parsed['statement'],
            proof=parsed['proof'],
        )
        _require(expected_fid == fid, 'fact_integrity_failed',
                 f'fact {fid} content hash does not match canonical fact_id')

        for pred in parsed['predecessors']:
            visit(pred)

        _require(len(closure_facts) < MAX_CLOSURE_FACTS, 'size_limit',
                 f'subproject closure exceeds {MAX_CLOSURE_FACTS} facts')
        closure_facts.append({
            'factId': fid,
            'sha256': _sha256_bytes(raw_bytes),
            'markdown': raw_text,
        })
        visit_state[fid] = 2

    for fid in fact_ids:
        visit(fid)

    reached_seeds = [reached_seeds_map[k] for k in sorted(reached_seeds_map)]
    bundle_sha = _compute_bundle_sha256(
        child_project_id=child_project_id,
        parent_project_id=parent_project_id,
        selected_fact_ids=list(fact_ids),
        reached_seeds=reached_seeds,
        closure_facts=closure_facts,
    )
    return {
        'childProjectId': child_project_id,
        'parentProjectId': parent_project_id,
        'selectedFactIds': list(fact_ids),
        'reachedSeeds': reached_seeds,
        'closureFacts': closure_facts,
        'bundleSha256': bundle_sha,
    }


def _collect_encapsulated_boundary(
    target_cid: str,
    *,
    selected_set: Set[str],
    seed_set: Set[str],
    parsed_by_cid: Dict[str, Dict[str, Any]],
) -> Tuple[List[str], List[str], List[str]]:
    """Walk ancestors of ``target_cid`` inside child closure.

    Stops at any *other* selected fact in the same merge batch or at any mounted
    parent seed, returning ``(reached_seed_ids, dep_selected_cids, internal_cids)``.
    """
    reached_seeds: Set[str] = set()
    dep_selected: Set[str] = set()
    internal_cids: List[str] = []
    visited: Set[str] = set()

    def walk(cid: str, is_root: bool) -> None:
        for pred in parsed_by_cid[cid]['predecessors']:
            if pred in seed_set:
                reached_seeds.add(pred)
                continue
            if not is_root and pred in selected_set and pred != target_cid:
                dep_selected.add(pred)
                continue
            if pred in selected_set and pred != target_cid:
                dep_selected.add(pred)
                continue
            if pred not in visited:
                visited.add(pred)
                walk(pred, False)
                internal_cids.append(pred)

    walk(target_cid, True)
    return sorted(reached_seeds), sorted(dep_selected), internal_cids


def _merge_external_refs(refs_lists: Iterable[List[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    merged: List[Dict[str, Any]] = []
    seen: Set[bytes] = set()
    for refs in refs_lists:
        for ref in refs:
            sig = _canonical_json_bytes(ref)
            if sig not in seen:
                seen.add(sig)
                merged.append(ref)
    return merged


def import_bundle(
    root: Path,
    *,
    parent_project_id: str,
    subgoal_id: str,
    mode: str,
    child_project_id: str,
    selected_fact_ids: List[str],
    reached_seeds: List[Dict[str, str]],
    closure_facts: List[Dict[str, str]],
    bundle_sha256: str,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Mechanically verify a child bundle, write facts into parent FactGraph + imports.json, and solve subgoal."""
    _require(_subgoal.is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    _require(mode in _MERGE_MODES, 'invalid_request', 'mode must be encapsulated or closure')
    _require(isinstance(child_project_id, str) and _PROJECT_ID_RE.fullmatch(child_project_id) is not None,
             'invalid_request', 'invalid childProjectId')
    _require(child_project_id != parent_project_id, 'invalid_request', 'cannot import project into itself')
    _require(isinstance(selected_fact_ids, list) and 1 <= len(selected_fact_ids) <= MAX_SELECTED_FACTS
             and all(isinstance(f, str) and _FID_RE.fullmatch(f) for f in selected_fact_ids)
             and len(set(selected_fact_ids)) == len(selected_fact_ids),
             'invalid_request', 'invalid selectedFactIds')
    _require(isinstance(reached_seeds, list) and len(reached_seeds) <= MAX_SEEDS,
             'invalid_request', 'invalid reachedSeeds')
    _require(isinstance(closure_facts, list) and 1 <= len(closure_facts) <= MAX_CLOSURE_FACTS,
             'invalid_request', 'invalid closureFacts')
    _require(isinstance(bundle_sha256, str) and _SHA_RE.fullmatch(bundle_sha256) is not None,
             'invalid_request', 'invalid bundleSha256')

    # 1. Verify bundle hash first (cheap, deterministic).
    expected_bundle_sha = _compute_bundle_sha256(
        child_project_id=child_project_id,
        parent_project_id=parent_project_id,
        selected_fact_ids=selected_fact_ids,
        reached_seeds=reached_seeds,
        closure_facts=closure_facts,
    )
    _require(expected_bundle_sha == bundle_sha256, 'bundle_mismatch',
             'bundleSha256 does not match bundle payload')

    # 2. Verify parent subgoal is delegated to this exact childProjectId.
    sg_store = _subgoal.load_store(root, read_file_bytes=read_file_bytes)
    target_sg = next((sg for sg in sg_store['subgoals'] if sg['subgoalId'] == subgoal_id), None)
    _require(target_sg is not None, 'not_found', f'subgoal not found: {subgoal_id}')
    _require(target_sg['status'] == 'delegated', 'invalid_state',
             f'subgoal {subgoal_id} must be delegated to merge (current status: {target_sg["status"]})')
    _require(target_sg['delegatedProjectId'] == child_project_id, 'conflict',
             f'subgoal {subgoal_id} is delegated to {target_sg["delegatedProjectId"]}, not {child_project_id}')

    # 3. Verify every reached parent seed is still active and unmodified in parent FactGraph.
    seed_set: Set[str] = set()
    seed_ids_ordered: List[str] = []
    for seed in reached_seeds:
        _require(isinstance(seed, dict) and set(seed.keys()) == {'factId', 'parentSha256'},
                 'invalid_request', 'invalid reachedSeeds entry')
        sfid = seed['factId']
        psha = seed['parentSha256']
        _require(isinstance(sfid, str) and _FID_RE.fullmatch(sfid) and sfid not in seed_set,
                 'invalid_request', 'invalid or duplicate reached seed factId')
        _require(isinstance(psha, str) and _SHA_RE.fullmatch(psha),
                 'invalid_request', 'invalid reached seed parentSha256')
        rev_path = root / 'fact_graph' / '_revoked' / f'{sfid}.md'
        _require(not rev_path.exists(), 'seed_revoked', f'parent seed fact was revoked: {sfid}')
        fact_path = root / 'fact_graph' / 'facts' / f'{sfid}.md'
        _require(fact_path.exists(), 'seed_not_found', f'parent seed fact missing: {sfid}')
        live_bytes = read_file_bytes(fact_path) if read_file_bytes is not None else fact_path.read_bytes()
        _require(_sha256_bytes(live_bytes) == psha, 'seed_drift',
                 f'parent seed fact content drifted since delegation: {sfid}')
        seed_set.add(sfid)
        seed_ids_ordered.append(sfid)

    # 4. Re-verify every child fact's content hash, compute_fact_id, and topological closure.
    parsed_by_cid: Dict[str, Dict[str, Any]] = {}
    sha_by_cid: Dict[str, str] = {}
    ordered_cids: List[str] = []
    for item in closure_facts:
        _require(isinstance(item, dict) and set(item.keys()) == {'factId', 'sha256', 'markdown'},
                 'invalid_request', 'invalid closureFacts entry')
        cid = item['factId']
        csha = item['sha256']
        md = item['markdown']
        _require(isinstance(cid, str) and _FID_RE.fullmatch(cid) and cid not in parsed_by_cid and cid not in seed_set,
                 'invalid_request', 'invalid or duplicate closure factId')
        _require(isinstance(csha, str) and _SHA_RE.fullmatch(csha) and isinstance(md, str),
                 'invalid_request', 'invalid closure fact payload')
        raw_bytes = md.encode('utf-8')
        _require(_sha256_bytes(raw_bytes) == csha, 'digest_mismatch',
                 f'closure fact {cid} sha256 mismatch')
        parsed = parse_fact_markdown(md)
        _require(parsed['fact_id'] == cid, 'fact_integrity_failed', f'closure fact_id mismatch: {cid}')
        _require(parsed['problem_id'] == child_project_id, 'fact_integrity_failed',
                 f'closure fact {cid} problem_id mismatch')
        recomputed = compute_fact_id(
            problem_id=child_project_id,
            predecessors=parsed['predecessors'],
            glossary_introduces=parsed['glossary_introduces'],
            statement=parsed['statement'],
            proof=parsed['proof'],
        )
        _require(recomputed == cid, 'fact_integrity_failed',
                 f'closure fact {cid} failed compute_fact_id integrity check')
        for pred in parsed['predecessors']:
            _require(pred in parsed_by_cid or pred in seed_set, 'incomplete_closure',
                     f'closure fact {cid} references unknown or out-of-order predecessor {pred}')
        parsed_by_cid[cid] = parsed
        sha_by_cid[cid] = csha
        ordered_cids.append(cid)

    selected_set = set(selected_fact_ids)
    for sfid in selected_fact_ids:
        _require(sfid in parsed_by_cid, 'incomplete_closure',
                 f'selected fact {sfid} absent from closureFacts')

    # 5. Check glossary conflicts (within closure and against parent glossary.json).
    parent_glossary = _read_glossary(root, read_file_bytes=read_file_bytes)
    proposed_glossary: Dict[str, str] = {}
    glossary_conflicts: List[str] = []
    for cid in ordered_cids:
        for sym, defn in parsed_by_cid[cid]['glossary_introduces'].items():
            clean_defn = defn.strip()
            if sym in parent_glossary and parent_glossary[sym].strip() != clean_defn:
                if sym not in glossary_conflicts:
                    glossary_conflicts.append(sym)
            elif sym in proposed_glossary and proposed_glossary[sym].strip() != clean_defn:
                if sym not in glossary_conflicts:
                    glossary_conflicts.append(sym)
            else:
                proposed_glossary[sym] = clean_defn
    _require(not glossary_conflicts, 'glossary_conflict',
             f'glossary conflict on symbol(s): {", ".join(sorted(glossary_conflicts))}')

    # 6. Build parent facts to write (encapsulated or closure) and precheck revoked candidates.
    import_author = subproject_author(child_project_id)
    fact_id_map: Dict[str, str] = {}
    to_write: List[Dict[str, Any]] = []

    if mode == 'encapsulated':
        selected_in_topo = [cid for cid in ordered_cids if cid in selected_set]
        for cid in selected_in_topo:
            parsed = parsed_by_cid[cid]
            dep_seeds, dep_selected, internal_cids = _collect_encapsulated_boundary(
                cid,
                selected_set=selected_set,
                seed_set=seed_set,
                parsed_by_cid=parsed_by_cid,
            )
            parent_preds = sorted(set(dep_seeds) | {fact_id_map[sc] for sc in dep_selected})
            # Carry newly introduced symbols from internal helpers + selected fact so parent fact stays self-contained.
            fact_glossary: Dict[str, str] = {}
            for icid in internal_cids + [cid]:
                for sym, defn in parsed_by_cid[icid]['glossary_introduces'].items():
                    if sym not in parent_glossary:
                        fact_glossary[sym] = defn.strip()
            merged_refs = _merge_external_refs(
                [parsed_by_cid[icid]['external_refs'] for icid in internal_cids + [cid]]
            )
            parent_fid = compute_fact_id(
                problem_id=parent_project_id,
                predecessors=parent_preds,
                glossary_introduces=fact_glossary,
                statement=parsed['statement'],
                proof=parsed['proof'],
            )
            _require(not (root / 'fact_graph' / '_revoked' / f'{parent_fid}.md').exists(),
                     'revoked_candidate', f'target parent fact {parent_fid} is revoked')
            fact_id_map[cid] = parent_fid
            to_write.append({
                'child_cid': cid,
                'parent_fid': parent_fid,
                'predecessors': parent_preds,
                'glossary_introduces': fact_glossary,
                'statement': parsed['statement'],
                'proof': parsed['proof'],
                'intuition': parsed['intuition'],
                'external_refs': merged_refs,
            })
    else:
        for cid in ordered_cids:
            parsed = parsed_by_cid[cid]
            parent_preds = [p if p in seed_set else fact_id_map[p] for p in parsed['predecessors']]
            fact_glossary = {
                sym: defn.strip()
                for sym, defn in parsed['glossary_introduces'].items()
                if sym not in parent_glossary
            }
            parent_fid = compute_fact_id(
                problem_id=parent_project_id,
                predecessors=parent_preds,
                glossary_introduces=fact_glossary,
                statement=parsed['statement'],
                proof=parsed['proof'],
            )
            _require(not (root / 'fact_graph' / '_revoked' / f'{parent_fid}.md').exists(),
                     'revoked_candidate', f'target parent fact {parent_fid} is revoked')
            fact_id_map[cid] = parent_fid
            to_write.append({
                'child_cid': cid,
                'parent_fid': parent_fid,
                'predecessors': parent_preds,
                'glossary_introduces': fact_glossary,
                'statement': parsed['statement'],
                'proof': parsed['proof'],
                'intuition': parsed['intuition'],
                'external_refs': parsed['external_refs'],
            })

    # 7. Write facts to parent FactGraph (pure mathematical proof, canonical LF newlines).
    fg = FactGraph(root)
    for spec in to_write:
        written_fid = fg.add(
            problem_id=parent_project_id,
            author=import_author,
            statement=spec['statement'],
            proof=spec['proof'],
            predecessors=spec['predecessors'],
            glossary_introduces=spec['glossary_introduces'],
            intuition=spec['intuition'],
            external_refs=spec['external_refs'],
        )
        _require(written_fid == spec['parent_fid'], 'internal_error', 'computed fact_id mismatch on write')

    # Ensure LF newlines for all written facts and glossary.
    for spec in to_write:
        fpath = root / 'fact_graph' / 'facts' / f'{spec["parent_fid"]}.md'
        fpath.write_bytes(fpath.read_bytes().replace(b'\r\n', b'\n'))
    if (root / GLOSSARY_RELPATH).exists():
        gpath = root / GLOSSARY_RELPATH
        gpath.write_bytes(gpath.read_bytes().replace(b'\r\n', b'\n'))

    # 8. Append provenance record to shared/fact_graph/imports.json.
    imports_store = load_imports(root, read_file_bytes=read_file_bytes)
    _require(len(imports_store['imports']) < MAX_IMPORTS, 'size_limit',
             f'project import ledger limit ({MAX_IMPORTS}) reached')
    seq = imports_store['nextSeq']
    import_id = f'imp-{seq:04d}'
    imports_store['nextSeq'] = seq + 1

    imported_selected_parent_fids: List[str] = []
    for sfid in selected_fact_ids:
        pfid = fact_id_map[sfid]
        if pfid not in imported_selected_parent_fids:
            imported_selected_parent_fids.append(pfid)

    closure_summary = [
        {
            'childFactId': cid,
            'parentFactId': fact_id_map.get(cid),
            'author': parsed_by_cid[cid]['author'],
            'predecessors': list(parsed_by_cid[cid]['predecessors']),
            'statementPreview': _memory.truncate_utf8(parsed_by_cid[cid]['statement'], STATEMENT_PREVIEW_BYTES),
            'sha256': sha_by_cid[cid],
            'selected': cid in selected_set,
        }
        for cid in ordered_cids
    ]
    provenance_record = {
        'importId': import_id,
        'timestamp_utc': utc_now(),
        'subgoalId': subgoal_id,
        'childProjectId': child_project_id,
        'author': import_author,
        'mode': mode,
        'selectedChildFactIds': list(selected_fact_ids),
        'importedParentFactIds': imported_selected_parent_fids,
        'writtenParentFactIds': [spec['parent_fid'] for spec in to_write],
        'factIdMap': dict(fact_id_map),
        'seedFactIds': seed_ids_ordered,
        'bundleSha256': bundle_sha256,
        'closure': closure_summary,
    }
    imports_store['imports'].append(provenance_record)
    _save_imports(root, imports_store)

    # 9. Atomically transition parent subgoal from delegated -> solved(importedParentFactIds).
    def _verify_written(fid: str) -> None:
        _require((root / 'fact_graph' / 'facts' / f'{fid}.md').exists()
                 and not (root / 'fact_graph' / '_revoked' / f'{fid}.md').exists(),
                 'internal_error', f'imported fact missing: {fid}')

    try:
        solve_result = _subgoal.apply_solve_from_delegated(
            sg_store,
            subgoal_id=subgoal_id,
            expected_project_id=child_project_id,
            fact_ids=imported_selected_parent_fids,
            verify_active_fact=_verify_written,
        )
        _subgoal.save_store(root, sg_store)
    except _subgoal.SubgoalError as error:
        raise SubprojectError(error.code, str(error)) from None

    return {
        'importId': import_id,
        'subgoal': solve_result['subgoal'],
        'mode': mode,
        'author': import_author,
        'importedFactIds': imported_selected_parent_fids,
        'writtenFactIds': [spec['parent_fid'] for spec in to_write],
        'factIdMap': dict(fact_id_map),
        'seedFactIds': seed_ids_ordered,
        'closureCount': len(ordered_cids),
        'bundleSha256': bundle_sha256,
    }


def prepare_seeds(
    root: Path,
    *,
    parent_project_id: str,
    fact_ids: List[str],
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Snapshot active parent seed facts (with exact SHA-256) and parent glossary for delegation."""
    _require(isinstance(fact_ids, list) and len(fact_ids) <= MAX_SEEDS,
             'invalid_request', f'factIds must be a list of at most {MAX_SEEDS} unique 16hex IDs')
    _require(all(isinstance(f, str) and _FID_RE.fullmatch(f) for f in fact_ids) and len(set(fact_ids)) == len(fact_ids),
             'invalid_request', 'factIds must be unique 16hex IDs')

    seeds: List[Dict[str, str]] = []
    for fid in fact_ids:
        raw_bytes = _read_shared_fact_bytes(root, fid, inventory=inventory, read_file_bytes=read_file_bytes)
        try:
            raw_text = raw_bytes.decode('utf-8')
        except UnicodeError:
            raise SubprojectError('invalid_fact', f'non-UTF-8 fact file: {fid}') from None
        parsed = parse_fact_markdown(raw_text)
        _require(parsed['fact_id'] == fid, 'invalid_fact', f'frontmatter fact_id mismatch: {fid}')
        _require(parsed['problem_id'] == parent_project_id, 'invalid_fact',
                 f'seed fact {fid} does not belong to {parent_project_id}')
        seeds.append({
            'factId': fid,
            'parentSha256': _sha256_bytes(raw_bytes),
            'markdown': raw_text,
        })

    if inventory is not None:
        raw_gloss = inventory.get(GLOSSARY_RELPATH)
        if raw_gloss is None:
            glossary_map: Dict[str, str] = {}
        else:
            decoded = _decode_json_strict(raw_gloss, code='invalid_glossary', label='glossary.json')
            _require(isinstance(decoded, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in decoded.items()),
                     'invalid_glossary', 'glossary.json must be a string map')
            glossary_map = dict(decoded)
    else:
        glossary_map = _read_glossary(root, read_file_bytes=read_file_bytes)

    return {
        'parentProjectId': parent_project_id,
        'seeds': seeds,
        'glossary': glossary_map,
    }


def read_provenance(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Read both seeds.json and imports.json summaries for a project (empty when absent)."""
    seeds = load_seeds(root, inventory=inventory, read_file_bytes=read_file_bytes)
    imports = load_imports(root, inventory=inventory, read_file_bytes=read_file_bytes)
    if seeds.get('version') == CLOSURE_SEEDS_STORE_VERSION:
        return {
            'parentProjectId': seeds['source']['sourceProjectId'],
            'mode': seeds['mode'],
            'source': seeds['source'],
            'rootFactIds': seeds['rootFactIds'],
            'seeds': seeds['seeds'],
            'invalidated': seeds['invalidated'],
            'imports': imports['imports'],
        }
    return {
        'parentProjectId': seeds['parentProjectId'],
        'seeds': seeds['seeds'],
        'imports': imports['imports'],
    }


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
            raise ValueError(f'corrupt fact file {fid}: {err}') from err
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
