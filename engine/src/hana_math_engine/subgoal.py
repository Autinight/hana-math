"""Read historical DAGs from shared/subgoals.json and reconcile revoked or pruned Facts."""
from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any, Callable, Dict, FrozenSet, Iterable, List, Optional, Tuple

from hana_math_engine.core._util import utc_now

from . import memory as _memory

SUBGOALS_RELPATH = Path('subgoals.json')
SUBGOAL_STORE_VERSION = 1
MAX_SUBGOALS = 256
MAX_SUBGOAL_TITLE_BYTES = 256
MAX_SUBGOAL_DESCRIPTION_BYTES = 16384
MAX_ABANDONED_REASON_BYTES = 2048
MAX_REOPEN_REASON_BYTES = 2048
MAX_REOPEN_HISTORY = 32
MAX_SOLVED_FACTS = 64
MAX_DEP_ITEMS = 128
MAX_SAFE_INTEGER = (1 << 53) - 1
DESCRIPTION_PREVIEW_BYTES = 300
REASON_PREVIEW_BYTES = 300

SUBGOAL_ID_RE = re.compile(r'sg-[a-z0-9][a-z0-9-]{0,60}')
_FID_RE = re.compile(r'[0-9a-f]{16}')
_PROJECT_ID_RE = re.compile(r'[a-z0-9][a-z0-9-]{0,63}')
_AUTHOR_RE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}')

SUBGOAL_STATUSES: Tuple[str, ...] = ('active', 'solved', 'abandoned', 'delegated')
SUBGOAL_STATUS_SET = frozenset(SUBGOAL_STATUSES)
CLOSED_SUBGOAL_STATUSES = frozenset(('solved', 'abandoned'))

_RECORD_KEYS = frozenset((
    'subgoalId', 'title', 'description', 'status',
    'dependsOnFactIds', 'dependsOnSubgoalIds',
    'solvedFactIds', 'abandonedReason', 'delegatedProjectId',
    'reopenHistory', 'createdAt', 'updatedAt', 'createdBy',
))
_REOPEN_ENTRY_KEYS = frozenset((
    'timestamp_utc', 'fromStatus', 'reason', 'by', 'revokedFactIds',
))


class SubgoalError(Exception):
    """Domain error translated to ``research.Rejected`` by the dispatcher."""
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _require(ok: bool, code: str, message: str) -> None:
    if not ok:
        raise SubgoalError(code, message)


def is_valid_subgoal_id(value: Any) -> bool:
    return isinstance(value, str) and SUBGOAL_ID_RE.fullmatch(value) is not None


def _is_valid_fid(value: Any) -> bool:
    return isinstance(value, str) and _FID_RE.fullmatch(value) is not None


def _is_valid_text(value: Any, max_bytes: int, *, nonempty: bool = False) -> bool:
    if type(value) is not str or '\x00' in value:
        return False
    if nonempty and not value.strip():
        return False
    try:
        return len(value.encode('utf-8')) <= max_bytes
    except UnicodeError:
        return False


def _validate_unique_id_list(
    value: Any,
    checker: Callable[[Any], bool],
    max_items: int,
    *,
    message: str,
) -> List[str]:
    _require(isinstance(value, list) and len(value) <= max_items, 'invalid_subgoals', message)
    _require(all(checker(item) for item in value) and len(set(value)) == len(value), 'invalid_subgoals', message)
    return value


def _empty_store() -> Dict[str, Any]:
    return {'version': SUBGOAL_STORE_VERSION, 'nextSeq': 1, 'subgoals': []}


def _decode_json_strict(raw: bytes) -> Any:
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
        raise SubgoalError('invalid_subgoals', 'invalid subgoals.json') from None


def _validate_reopen_history(value: Any) -> None:
    _require(isinstance(value, list) and len(value) <= MAX_REOPEN_HISTORY,
             'invalid_subgoals', 'invalid subgoal reopenHistory')
    for item in value:
        _require(isinstance(item, dict) and set(item.keys()) == _REOPEN_ENTRY_KEYS,
                 'invalid_subgoals', 'invalid reopenHistory entry')
        _require(_is_valid_text(item['timestamp_utc'], 128, nonempty=True),
                 'invalid_subgoals', 'invalid reopenHistory timestamp')
        _require(item['fromStatus'] in ('solved', 'abandoned', 'delegated'),
                 'invalid_subgoals', 'invalid reopenHistory fromStatus')
        _require(_is_valid_text(item['reason'], MAX_REOPEN_REASON_BYTES, nonempty=True),
                 'invalid_subgoals', 'invalid reopenHistory reason')
        _require(isinstance(item['by'], str) and _AUTHOR_RE.fullmatch(item['by']) is not None,
                 'invalid_subgoals', 'invalid reopenHistory actor')
        _validate_unique_id_list(
            item['revokedFactIds'], _is_valid_fid, MAX_SOLVED_FACTS,
            message='invalid reopenHistory revokedFactIds',
        )


def _assert_acyclic(subgoals_by_id: Dict[str, Dict[str, Any]]) -> None:
    """Verify the subgoal dependency graph is a strict DAG (0 = unvisited, 1 = visiting, 2 = done)."""
    state: Dict[str, int] = {}

    def visit(node_id: str) -> None:
        mark = state.get(node_id, 0)
        if mark == 2:
            return
        _require(mark == 0, 'invalid_subgoals', f'subgoal dependency cycle involving {node_id}')
        state[node_id] = 1
        for dep_id in subgoals_by_id[node_id]['dependsOnSubgoalIds']:
            _require(dep_id in subgoals_by_id,
                     'invalid_subgoals',
                     f'unknown predecessor subgoal: {dep_id}')
            visit(dep_id)
        state[node_id] = 2

    for sg_id in subgoals_by_id:
        visit(sg_id)


def _validate_store(data: Any) -> Dict[str, Any]:
    _require(isinstance(data, dict) and set(data.keys()) == {'version', 'nextSeq', 'subgoals'},
             'invalid_subgoals', 'invalid subgoals store shape')
    _require(type(data['version']) is int and data['version'] == SUBGOAL_STORE_VERSION,
             'invalid_subgoals', 'unsupported subgoals store version')
    _require(type(data['nextSeq']) is int and 1 <= data['nextSeq'] <= MAX_SAFE_INTEGER,
             'invalid_subgoals', 'invalid subgoals nextSeq')
    raw_list = data['subgoals']
    _require(isinstance(raw_list, list) and len(raw_list) <= MAX_SUBGOALS,
             'invalid_subgoals', 'invalid subgoals list')

    by_id: Dict[str, Dict[str, Any]] = {}
    for item in raw_list:
        _require(isinstance(item, dict) and set(item.keys()) == _RECORD_KEYS,
                 'invalid_subgoals', 'invalid subgoal record fields')
        sg_id = item['subgoalId']
        _require(is_valid_subgoal_id(sg_id) and sg_id not in by_id,
                 'invalid_subgoals', 'invalid or duplicate subgoalId')
        _require(_is_valid_text(item['title'], MAX_SUBGOAL_TITLE_BYTES, nonempty=True),
                 'invalid_subgoals', 'invalid subgoal title')
        _require(_is_valid_text(item['description'], MAX_SUBGOAL_DESCRIPTION_BYTES),
                 'invalid_subgoals', 'invalid subgoal description')
        status = item['status']
        _require(isinstance(status, str) and status in SUBGOAL_STATUS_SET, 'invalid_subgoals', 'invalid subgoal status')
        _validate_unique_id_list(
            item['dependsOnFactIds'], _is_valid_fid, MAX_DEP_ITEMS,
            message='invalid dependsOnFactIds',
        )
        dep_sgs = _validate_unique_id_list(
            item['dependsOnSubgoalIds'], is_valid_subgoal_id, MAX_DEP_ITEMS,
            message='invalid dependsOnSubgoalIds',
        )
        _require(sg_id not in dep_sgs, 'invalid_subgoals', 'subgoal cannot depend on itself')
        solved_fids = _validate_unique_id_list(
            item['solvedFactIds'], _is_valid_fid, MAX_SOLVED_FACTS,
            message='invalid solvedFactIds',
        )
        abandoned_reason = item['abandonedReason']
        delegated_project = item['delegatedProjectId']
        if status == 'active':
            _require(not solved_fids and abandoned_reason is None and delegated_project is None,
                     'invalid_subgoals', 'inconsistent active subgoal fields')
        elif status == 'solved':
            _require(bool(solved_fids) and abandoned_reason is None and delegated_project is None,
                     'invalid_subgoals', 'inconsistent solved subgoal fields')
        elif status == 'abandoned':
            _require(not solved_fids
                     and _is_valid_text(abandoned_reason, MAX_ABANDONED_REASON_BYTES, nonempty=True)
                     and delegated_project is None,
                     'invalid_subgoals', 'inconsistent abandoned subgoal fields')
        elif status == 'delegated':
            _require(not solved_fids and abandoned_reason is None
                     and isinstance(delegated_project, str)
                     and _PROJECT_ID_RE.fullmatch(delegated_project) is not None,
                     'invalid_subgoals', 'inconsistent delegated subgoal fields')
        _validate_reopen_history(item['reopenHistory'])
        _require(_is_valid_text(item['createdAt'], 128, nonempty=True)
                 and _is_valid_text(item['updatedAt'], 128, nonempty=True),
                 'invalid_subgoals', 'invalid subgoal timestamps')
        _require(isinstance(item['createdBy'], str)
                 and _AUTHOR_RE.fullmatch(item['createdBy']) is not None,
                 'invalid_subgoals', 'invalid subgoal createdBy')
        by_id[sg_id] = item

    _assert_acyclic(by_id)
    return data


def load_store(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Load and validate ``shared/subgoals.json``; missing file -> empty store."""
    if inventory is not None:
        raw = inventory.get(SUBGOALS_RELPATH)
        if raw is None:
            return _empty_store()
    else:
        path = root / SUBGOALS_RELPATH
        if not path.exists():
            return _empty_store()
        raw = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
    return _validate_store(_decode_json_strict(raw))


def _save_store(root: Path, store: Dict[str, Any]) -> None:
    data = json.dumps(_validate_store(store), ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False)
    (root / SUBGOALS_RELPATH).write_bytes((data + '\n').encode('utf-8'))


def _counts(subgoals: List[Dict[str, Any]]) -> Dict[str, int]:
    counts = {status: 0 for status in SUBGOAL_STATUSES}
    for sg in subgoals:
        counts[sg['status']] += 1
    counts['total'] = len(subgoals)
    return counts


def _summarize(record: Dict[str, Any]) -> Dict[str, Any]:
    desc = record['description']
    desc_bytes = len(desc.encode('utf-8'))
    abandoned_reason = record['abandonedReason']
    if isinstance(abandoned_reason, str):
        abandoned_reason = _memory.truncate_utf8(abandoned_reason, REASON_PREVIEW_BYTES)
    return {
        'subgoalId': record['subgoalId'],
        'title': record['title'],
        'status': record['status'],
        'descriptionPreview': _memory.truncate_utf8(desc, DESCRIPTION_PREVIEW_BYTES),
        'descriptionTruncated': desc_bytes > DESCRIPTION_PREVIEW_BYTES,
        'dependsOnFactIds': list(record['dependsOnFactIds']),
        'dependsOnSubgoalIds': list(record['dependsOnSubgoalIds']),
        'solvedFactIds': list(record['solvedFactIds']),
        'abandonedReason': abandoned_reason,
        'delegatedProjectId': record['delegatedProjectId'],
        'reopenCount': len(record['reopenHistory']),
        'createdAt': record['createdAt'],
        'updatedAt': record['updatedAt'],
    }


def list_subgoals(
    root: Path,
    *,
    status: Optional[str] = None,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    max_bytes: int = _memory.MODEL_TOOL_TEXT_BYTES,
) -> Dict[str, Any]:
    if status is not None:
        _require(status in SUBGOAL_STATUS_SET, 'invalid_request', 'invalid subgoal status filter')
    store = load_store(root, inventory=inventory, read_file_bytes=read_file_bytes)
    all_records = store['subgoals']
    counts = _counts(all_records)
    filtered = [sg for sg in all_records if status is None or sg['status'] == status]
    summaries = [_summarize(sg) for sg in filtered]

    truncated = False
    while True:
        payload = {'subgoals': summaries, 'counts': counts, 'truncated': truncated}
        if _memory._canonical_bytes(payload) <= max_bytes or not summaries:
            return payload
        summaries.pop()
        truncated = True


def get_subgoal(
    root: Path,
    subgoal_id: str,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Optional[Dict[str, Any]]:
    _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    store = load_store(root, inventory=inventory, read_file_bytes=read_file_bytes)
    for sg in store['subgoals']:
        if sg['subgoalId'] == subgoal_id:
            return sg
    return None


def closed_subgoal_ids(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> FrozenSet[str]:
    """Return IDs of subgoals whose local process memory is folded by default."""
    store = load_store(root, inventory=inventory, read_file_bytes=read_file_bytes)
    return frozenset(
        sg['subgoalId'] for sg in store['subgoals']
        if sg['status'] in CLOSED_SUBGOAL_STATUSES
    )


def reopen_for_revoked_facts(
    root: Path, store: Dict[str, Any], revoked_fact_ids: Iterable[str], *, reason: str, author: str,
) -> List[str]:
    """Reopen solved subgoals bound to a revoked fact in the validated snapshot."""
    revoked_set = set(revoked_fact_ids)
    reopened: List[str] = []
    now = utc_now()
    reopen_reason = _memory.truncate_utf8(
        f'fact_revoke: {reason.strip() or "fact revoked"}',
        MAX_REOPEN_REASON_BYTES,
    )
    for sg in store['subgoals']:
        if sg['status'] != 'solved':
            continue
        hit = [fid for fid in sg['solvedFactIds'] if fid in revoked_set]
        if not hit:
            continue
        history = list(sg['reopenHistory'])
        history.append({
            'timestamp_utc': now,
            'fromStatus': 'solved',
            'reason': reopen_reason,
            'by': author,
            'revokedFactIds': hit,
        })
        sg['reopenHistory'] = history[-MAX_REOPEN_HISTORY:]
        sg['status'] = 'active'
        sg['solvedFactIds'] = []
        sg['abandonedReason'] = None
        sg['updatedAt'] = now
        reopened.append(sg['subgoalId'])

    if reopened:
        _save_store(root, store)
    return reopened


def reconcile_for_pruned_facts(
    root: Path, store: Dict[str, Any], pruned_fact_ids: Iterable[str], *, replaced_by: List[str], reason: str,
) -> Dict[str, List[str]]:
    """Reconcile subgoals after atomic ``fact_prune``:
    - If ``replaced_by`` is provided (subsumption / superior replacement), migrate
      ``dependsOnFactIds`` and ``solvedFactIds`` referencing pruned facts over to
      ``replaced_by`` (deduplicated).
    - Otherwise (pure dead-branch folding), strip pruned fact references and fold
      (abandon) any ``solved`` subgoal whose ``solvedFactIds`` becomes empty.
    """
    pruned_set = set(pruned_fact_ids)
    migrated: List[str] = []
    folded: List[str] = []
    changed = False
    now = utc_now()
    fold_reason = _memory.truncate_utf8(
        f'fact_prune: {reason.strip() or "pruned dead branch"}',
        MAX_ABANDONED_REASON_BYTES,
    )

    def rewrite(ids: List[str]) -> List[str]:
        if pruned_set.isdisjoint(ids):
            return ids
        # Keep first occurrence order when a replacement is already a dependency.
        return list(dict.fromkeys(item for fid in ids for item in (replaced_by if fid in pruned_set else [fid])))

    for sg in store['subgoals']:
        new_deps = rewrite(sg['dependsOnFactIds'])
        new_solved = rewrite(sg['solvedFactIds'])
        if new_deps == sg['dependsOnFactIds'] and new_solved == sg['solvedFactIds']:
            continue
        changed = True
        sg['dependsOnFactIds'] = new_deps
        sg['solvedFactIds'] = new_solved
        sg['updatedAt'] = now
        if replaced_by:
            migrated.append(sg['subgoalId'])
        elif sg['status'] == 'solved' and not new_solved:
            sg['status'] = 'abandoned'
            sg['abandonedReason'] = fold_reason
            folded.append(sg['subgoalId'])

    if changed:
        _save_store(root, store)
    return {'migratedSubgoals': migrated, 'foldedSubgoals': folded}
