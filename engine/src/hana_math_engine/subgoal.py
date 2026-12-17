"""Phase 2A flat subgoal storage, DAG validation, and state machine.

Keeps vendored ``danus.core`` untouched while storing strictly flat project
subgoals in ``shared/subgoals.json``:
- Flat DAG only: no ``parentSubgoalId``; dependencies use ``dependsOnFactIds``
  and ``dependsOnSubgoalIds`` (validated acyclic).
- State machine (Main-only mutations):
  ``active`` -> ``solved(factIds)`` | ``abandoned(reason)`` (reserving
  ``delegated(delegatedProjectId)`` for Phase 3), plus ``reopen`` back to
  ``active`` (both manual and mechanical on ``fact_revoke``).
- Legacy projects without ``shared/subgoals.json`` are treated as empty on
  read and untouched by ``fact_revoke``.
"""
from __future__ import annotations

import copy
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
    code: str = 'invalid_request',
    message: str,
) -> List[str]:
    _require(isinstance(value, list) and len(value) <= max_items, code, message)
    seen = set()
    out: List[str] = []
    for item in value:
        _require(checker(item) and item not in seen, code, message)
        seen.add(item)
        out.append(item)
    return out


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


def _validate_reopen_history(value: Any) -> List[Dict[str, Any]]:
    _require(isinstance(value, list) and len(value) <= MAX_REOPEN_HISTORY,
             'invalid_subgoals', 'invalid subgoal reopenHistory')
    out: List[Dict[str, Any]] = []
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
        revoked_fids = _validate_unique_id_list(
            item['revokedFactIds'], _is_valid_fid, MAX_SOLVED_FACTS,
            code='invalid_subgoals', message='invalid reopenHistory revokedFactIds',
        )
        out.append({
            'timestamp_utc': item['timestamp_utc'],
            'fromStatus': item['fromStatus'],
            'reason': item['reason'],
            'by': item['by'],
            'revokedFactIds': revoked_fids,
        })
    return out


def _assert_acyclic(
    subgoals_by_id: Dict[str, Dict[str, Any]],
    *,
    code: str = 'cycle_detected',
) -> None:
    """Verify the subgoal dependency graph is a strict DAG (0 = unvisited, 1 = visiting, 2 = done)."""
    state: Dict[str, int] = {}

    def visit(node_id: str) -> None:
        mark = state.get(node_id, 0)
        if mark == 2:
            return
        _require(mark == 0, code, f'subgoal dependency cycle involving {node_id}')
        state[node_id] = 1
        node = subgoals_by_id.get(node_id)
        if node is not None:
            for dep_id in node['dependsOnSubgoalIds']:
                _require(dep_id in subgoals_by_id,
                         'invalid_subgoals' if code == 'invalid_subgoals' else 'not_found',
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
    cleaned: List[Dict[str, Any]] = []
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
        _require(status in SUBGOAL_STATUS_SET, 'invalid_subgoals', 'invalid subgoal status')
        dep_facts = _validate_unique_id_list(
            item['dependsOnFactIds'], _is_valid_fid, MAX_DEP_ITEMS,
            code='invalid_subgoals', message='invalid dependsOnFactIds',
        )
        dep_sgs = _validate_unique_id_list(
            item['dependsOnSubgoalIds'], is_valid_subgoal_id, MAX_DEP_ITEMS,
            code='invalid_subgoals', message='invalid dependsOnSubgoalIds',
        )
        _require(sg_id not in dep_sgs, 'invalid_subgoals', 'subgoal cannot depend on itself')
        solved_fids = _validate_unique_id_list(
            item['solvedFactIds'], _is_valid_fid, MAX_SOLVED_FACTS,
            code='invalid_subgoals', message='invalid solvedFactIds',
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
        reopen_history = _validate_reopen_history(item['reopenHistory'])
        _require(_is_valid_text(item['createdAt'], 128, nonempty=True)
                 and _is_valid_text(item['updatedAt'], 128, nonempty=True),
                 'invalid_subgoals', 'invalid subgoal timestamps')
        _require(isinstance(item['createdBy'], str)
                 and _AUTHOR_RE.fullmatch(item['createdBy']) is not None,
                 'invalid_subgoals', 'invalid subgoal createdBy')
        record = {
            'subgoalId': sg_id,
            'title': item['title'],
            'description': item['description'],
            'status': status,
            'dependsOnFactIds': dep_facts,
            'dependsOnSubgoalIds': dep_sgs,
            'solvedFactIds': solved_fids,
            'abandonedReason': abandoned_reason,
            'delegatedProjectId': delegated_project,
            'reopenHistory': reopen_history,
            'createdAt': item['createdAt'],
            'updatedAt': item['updatedAt'],
            'createdBy': item['createdBy'],
        }
        by_id[sg_id] = record
        cleaned.append(record)

    _assert_acyclic(by_id, code='invalid_subgoals')
    return {'version': SUBGOAL_STORE_VERSION, 'nextSeq': data['nextSeq'], 'subgoals': cleaned}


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


def serialize_store(store: Dict[str, Any]) -> bytes:
    """Validate and serialize canonical UTF-8 ``subgoals.json`` (LF newlines)."""
    validated = _validate_store(store)
    return (json.dumps(
        validated, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False
    ) + '\n').encode('utf-8')


def save_store(root: Path, store: Dict[str, Any]) -> None:
    """Validate and write canonical UTF-8 ``subgoals.json`` (LF newlines)."""
    (root / SUBGOALS_RELPATH).write_bytes(serialize_store(store))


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
            return copy.deepcopy(sg)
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


def _next_subgoal_id(store: Dict[str, Any], existing_ids: set) -> str:
    seq = store['nextSeq']
    while True:
        candidate = f'sg-{seq:04d}'
        seq += 1
        if candidate not in existing_ids:
            store['nextSeq'] = seq
            return candidate


def _check_subgoal_deps(
    target_id: str,
    dep_ids: List[str],
    by_id: Dict[str, Dict[str, Any]],
) -> None:
    for dep_id in dep_ids:
        _require(dep_id != target_id, 'cycle_detected', 'subgoal cannot depend on itself')
        dep = by_id.get(dep_id)
        _require(dep is not None, 'not_found', f'predecessor subgoal not found: {dep_id}')
        _require(dep['status'] != 'abandoned', 'invalid_state',
                 f'cannot depend on abandoned subgoal: {dep_id}')


def _apply_create(
    store: Dict[str, Any],
    *,
    author: str,
    title: str,
    description: str = '',
    subgoal_id: Optional[str] = None,
    depends_on_fact_ids: Optional[List[str]] = None,
    depends_on_subgoal_ids: Optional[List[str]] = None,
    verify_active_fact: Callable[[str], None],
) -> Dict[str, Any]:
    _require(_is_valid_text(title, MAX_SUBGOAL_TITLE_BYTES, nonempty=True),
             'invalid_request', 'invalid subgoal title')
    _require(_is_valid_text(description, MAX_SUBGOAL_DESCRIPTION_BYTES),
             'invalid_request', 'invalid subgoal description')
    dep_facts = _validate_unique_id_list(
        depends_on_fact_ids if depends_on_fact_ids is not None else [],
        _is_valid_fid, MAX_DEP_ITEMS,
        message='dependsOnFactIds must be unique 16hex IDs',
    )
    dep_sgs = _validate_unique_id_list(
        depends_on_subgoal_ids if depends_on_subgoal_ids is not None else [],
        is_valid_subgoal_id, MAX_DEP_ITEMS,
        message='dependsOnSubgoalIds must be unique sg-* IDs',
    )

    _require(len(store['subgoals']) < MAX_SUBGOALS, 'size_limit',
             f'project subgoal limit ({MAX_SUBGOALS}) reached')
    by_id = {sg['subgoalId']: sg for sg in store['subgoals']}

    if subgoal_id is not None:
        _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
        _require(subgoal_id not in by_id, 'conflict', f'subgoal already exists: {subgoal_id}')
        chosen_id = subgoal_id
    else:
        chosen_id = _next_subgoal_id(store, set(by_id))

    for fid in dep_facts:
        verify_active_fact(fid)
    _check_subgoal_deps(chosen_id, dep_sgs, by_id)

    now = utc_now()
    record = {
        'subgoalId': chosen_id,
        'title': title.strip(),
        'description': description,
        'status': 'active',
        'dependsOnFactIds': dep_facts,
        'dependsOnSubgoalIds': dep_sgs,
        'solvedFactIds': [],
        'abandonedReason': None,
        'delegatedProjectId': None,
        'reopenHistory': [],
        'createdAt': now,
        'updatedAt': now,
        'createdBy': author,
    }
    by_id[chosen_id] = record
    _assert_acyclic(by_id, code='cycle_detected')
    store['subgoals'].append(record)
    return {'subgoal': copy.deepcopy(record)}


def _apply_update(
    store: Dict[str, Any],
    *,
    subgoal_id: str,
    title: Optional[str] = None,
    description: Optional[str] = None,
    depends_on_fact_ids: Optional[List[str]] = None,
    depends_on_subgoal_ids: Optional[List[str]] = None,
    verify_active_fact: Callable[[str], None],
) -> Dict[str, Any]:
    _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    _require(
        any(val is not None for val in (title, description, depends_on_fact_ids, depends_on_subgoal_ids)),
        'invalid_request', 'at least one field to update is required',
    )
    if title is not None:
        _require(_is_valid_text(title, MAX_SUBGOAL_TITLE_BYTES, nonempty=True),
                 'invalid_request', 'invalid subgoal title')
    if description is not None:
        _require(_is_valid_text(description, MAX_SUBGOAL_DESCRIPTION_BYTES),
                 'invalid_request', 'invalid subgoal description')
    dep_facts = None
    if depends_on_fact_ids is not None:
        dep_facts = _validate_unique_id_list(
            depends_on_fact_ids, _is_valid_fid, MAX_DEP_ITEMS,
            message='dependsOnFactIds must be unique 16hex IDs',
        )
    dep_sgs = None
    if depends_on_subgoal_ids is not None:
        dep_sgs = _validate_unique_id_list(
            depends_on_subgoal_ids, is_valid_subgoal_id, MAX_DEP_ITEMS,
            message='dependsOnSubgoalIds must be unique sg-* IDs',
        )

    by_id = {sg['subgoalId']: sg for sg in store['subgoals']}
    target = by_id.get(subgoal_id)
    _require(target is not None, 'not_found', f'subgoal not found: {subgoal_id}')
    _require(target['status'] == 'active', 'invalid_state',
             f'cannot update subgoal in status {target["status"]}')

    if dep_facts is not None:
        for fid in dep_facts:
            verify_active_fact(fid)
    if dep_sgs is not None:
        _check_subgoal_deps(subgoal_id, dep_sgs, by_id)
        candidate = dict(target, dependsOnSubgoalIds=dep_sgs)
        trial = dict(by_id)
        trial[subgoal_id] = candidate
        _assert_acyclic(trial, code='cycle_detected')

    if title is not None:
        target['title'] = title.strip()
    if description is not None:
        target['description'] = description
    if dep_facts is not None:
        target['dependsOnFactIds'] = dep_facts
    if dep_sgs is not None:
        target['dependsOnSubgoalIds'] = dep_sgs
    target['updatedAt'] = utc_now()
    return {'subgoal': copy.deepcopy(target)}


def _apply_solve(
    store: Dict[str, Any],
    *,
    subgoal_id: str,
    fact_ids: List[str],
    verify_active_fact: Callable[[str], None],
) -> Dict[str, Any]:
    _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    solved_fids = _validate_unique_id_list(
        fact_ids, _is_valid_fid, MAX_SOLVED_FACTS,
        message='factIds must be non-empty unique 16hex IDs',
    )
    _require(len(solved_fids) >= 1, 'invalid_request', 'factIds must be non-empty')

    target = next((sg for sg in store['subgoals'] if sg['subgoalId'] == subgoal_id), None)
    _require(target is not None, 'not_found', f'subgoal not found: {subgoal_id}')
    _require(target['status'] == 'active', 'invalid_state',
             f'cannot solve subgoal in status {target["status"]}')

    for fid in solved_fids:
        verify_active_fact(fid)

    target['status'] = 'solved'
    target['solvedFactIds'] = solved_fids
    target['abandonedReason'] = None
    target['updatedAt'] = utc_now()
    return {'subgoal': copy.deepcopy(target)}


def _apply_abandon(
    store: Dict[str, Any],
    *,
    subgoal_id: str,
    reason: str,
) -> Dict[str, Any]:
    _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    _require(_is_valid_text(reason, MAX_ABANDONED_REASON_BYTES, nonempty=True),
             'invalid_request', 'invalid abandon reason')

    target = next((sg for sg in store['subgoals'] if sg['subgoalId'] == subgoal_id), None)
    _require(target is not None, 'not_found', f'subgoal not found: {subgoal_id}')
    _require(target['status'] == 'active', 'invalid_state',
             f'cannot abandon subgoal in status {target["status"]}')

    target['status'] = 'abandoned'
    target['abandonedReason'] = reason.strip()
    target['solvedFactIds'] = []
    target['updatedAt'] = utc_now()
    return {'subgoal': copy.deepcopy(target)}


def _apply_reopen(
    store: Dict[str, Any],
    *,
    subgoal_id: str,
    reason: str,
    author: str,
) -> Dict[str, Any]:
    _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    _require(_is_valid_text(reason, MAX_REOPEN_REASON_BYTES, nonempty=True),
             'invalid_request', 'invalid reopen reason')

    target = next((sg for sg in store['subgoals'] if sg['subgoalId'] == subgoal_id), None)
    _require(target is not None, 'not_found', f'subgoal not found: {subgoal_id}')
    _require(target['status'] in ('solved', 'abandoned'), 'invalid_state',
             f'cannot reopen subgoal in status {target["status"]}')

    now = utc_now()
    history = list(target['reopenHistory'])
    history.append({
        'timestamp_utc': now,
        'fromStatus': target['status'],
        'reason': reason.strip(),
        'by': author,
        'revokedFactIds': [],
    })
    target['reopenHistory'] = history[-MAX_REOPEN_HISTORY:]
    target['status'] = 'active'
    target['solvedFactIds'] = []
    target['abandonedReason'] = None
    target['updatedAt'] = now
    return {'subgoal': copy.deepcopy(target)}


def _apply_delegate(
    store: Dict[str, Any],
    *,
    subgoal_id: str,
    delegated_project_id: str,
    objective: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    _require(
        isinstance(delegated_project_id, str) and _PROJECT_ID_RE.fullmatch(delegated_project_id) is not None,
        'invalid_request', 'invalid delegatedProjectId',
    )

    target = next((sg for sg in store['subgoals'] if sg['subgoalId'] == subgoal_id), None)
    _require(target is not None, 'not_found', f'subgoal not found: {subgoal_id}')
    _require(target['status'] == 'active', 'invalid_state',
             f'cannot delegate subgoal in status {target["status"]}')
    if objective is not None:
        _require(objective == {key: target[key] for key in
                               ('title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds')},
                 'conflict', 'delegated objective changed during preparation')
    for sg in store['subgoals']:
        if sg['status'] == 'delegated' and sg['delegatedProjectId'] == delegated_project_id:
            raise SubgoalError('conflict', f'project {delegated_project_id} is already delegated to {sg["subgoalId"]}')

    target['status'] = 'delegated'
    target['delegatedProjectId'] = delegated_project_id
    target['solvedFactIds'] = []
    target['abandonedReason'] = None
    target['updatedAt'] = utc_now()
    return {'subgoal': copy.deepcopy(target)}


def _apply_undelegate(
    store: Dict[str, Any],
    *,
    subgoal_id: str,
    target_status: str,
    reason: str,
    author: str,
) -> Dict[str, Any]:
    _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    _require(target_status in ('active', 'abandoned'), 'invalid_request',
             'targetStatus must be active or abandoned')
    max_reason = MAX_REOPEN_REASON_BYTES if target_status == 'active' else MAX_ABANDONED_REASON_BYTES
    _require(_is_valid_text(reason, max_reason, nonempty=True),
             'invalid_request', 'invalid undelegate reason')

    target = next((sg for sg in store['subgoals'] if sg['subgoalId'] == subgoal_id), None)
    _require(target is not None, 'not_found', f'subgoal not found: {subgoal_id}')
    _require(target['status'] == 'delegated', 'invalid_state',
             f'cannot undelegate subgoal in status {target["status"]}')

    now = utc_now()
    previous_project = target['delegatedProjectId']
    if target_status == 'active':
        history = list(target['reopenHistory'])
        history.append({
            'timestamp_utc': now,
            'fromStatus': 'delegated',
            'reason': reason.strip(),
            'by': author,
            'revokedFactIds': [],
        })
        target['reopenHistory'] = history[-MAX_REOPEN_HISTORY:]
        target['status'] = 'active'
        target['solvedFactIds'] = []
        target['abandonedReason'] = None
        target['delegatedProjectId'] = None
    else:
        target['status'] = 'abandoned'
        target['solvedFactIds'] = []
        target['abandonedReason'] = reason.strip()
        target['delegatedProjectId'] = None
    target['updatedAt'] = now
    return {'subgoal': copy.deepcopy(target), 'previousDelegatedProjectId': previous_project}


def apply_solve_from_delegated(
    store: Dict[str, Any],
    *,
    subgoal_id: str,
    expected_project_id: str,
    fact_ids: List[str],
    verify_active_fact: Callable[[str], None],
) -> Dict[str, Any]:
    """Transition a ``delegated`` subgoal directly to ``solved`` upon verified merge."""
    _require(is_valid_subgoal_id(subgoal_id), 'invalid_request', 'invalid subgoalId')
    _require(
        isinstance(expected_project_id, str) and _PROJECT_ID_RE.fullmatch(expected_project_id) is not None,
        'invalid_request', 'invalid childProjectId',
    )
    solved_fids = _validate_unique_id_list(
        fact_ids, _is_valid_fid, MAX_SOLVED_FACTS,
        message='factIds must be non-empty unique 16hex IDs',
    )
    _require(len(solved_fids) >= 1, 'invalid_request', 'factIds must be non-empty')

    target = next((sg for sg in store['subgoals'] if sg['subgoalId'] == subgoal_id), None)
    _require(target is not None, 'not_found', f'subgoal not found: {subgoal_id}')
    _require(target['status'] == 'delegated', 'invalid_state',
             f'subgoal must be delegated to complete merge (current status: {target["status"]})')
    _require(target['delegatedProjectId'] == expected_project_id, 'conflict',
             f'subgoal {subgoal_id} is delegated to {target["delegatedProjectId"]}, not {expected_project_id}')

    for fid in solved_fids:
        verify_active_fact(fid)

    target['status'] = 'solved'
    target['solvedFactIds'] = solved_fids
    target['abandonedReason'] = None
    target['delegatedProjectId'] = None
    target['updatedAt'] = utc_now()
    return {'subgoal': copy.deepcopy(target)}


def prepare_mutation(
    op: str,
    root: Path,
    *,
    author: str,
    args: Dict[str, Any],
    inventory: Optional[Dict[Path, bytes]] = None,
    verify_active_fact: Callable[[str], None],
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Tuple[bytes, Dict[str, Any]]:
    """Purely validate and compute ``(next_subgoals_json_bytes, result)`` with zero disk writes."""
    store = load_store(root, inventory=inventory, read_file_bytes=read_file_bytes)
    if op == 'subgoal_create':
        result = _apply_create(
            store,
            author=author,
            title=args['title'],
            description=args.get('description') if args.get('description') is not None else '',
            subgoal_id=args.get('subgoalId'),
            depends_on_fact_ids=args.get('dependsOnFactIds'),
            depends_on_subgoal_ids=args.get('dependsOnSubgoalIds'),
            verify_active_fact=verify_active_fact,
        )
    elif op == 'subgoal_update':
        result = _apply_update(
            store,
            subgoal_id=args['subgoalId'],
            title=args.get('title'),
            description=args.get('description'),
            depends_on_fact_ids=args.get('dependsOnFactIds'),
            depends_on_subgoal_ids=args.get('dependsOnSubgoalIds'),
            verify_active_fact=verify_active_fact,
        )
    elif op == 'subgoal_solve':
        result = _apply_solve(
            store,
            subgoal_id=args['subgoalId'],
            fact_ids=args['factIds'],
            verify_active_fact=verify_active_fact,
        )
    elif op == 'subgoal_abandon':
        result = _apply_abandon(
            store,
            subgoal_id=args['subgoalId'],
            reason=args['reason'],
        )
    elif op == 'subgoal_reopen':
        result = _apply_reopen(
            store,
            subgoal_id=args['subgoalId'],
            reason=args['reason'],
            author=author,
        )
    elif op == 'subgoal_delegate':
        result = _apply_delegate(
            store,
            subgoal_id=args['subgoalId'],
            delegated_project_id=args['delegatedProjectId'],
            objective=args.get('objective'),
        )
    elif op == 'subgoal_undelegate':
        result = _apply_undelegate(
            store,
            subgoal_id=args['subgoalId'],
            target_status=args['targetStatus'],
            reason=args['reason'],
            author=author,
        )
    else:
        raise SubgoalError('invalid_request', f'unknown subgoal mutation: {op}')
    return serialize_store(store), result


def create_subgoal(
    root: Path,
    *,
    author: str,
    title: str,
    description: str = '',
    subgoal_id: Optional[str] = None,
    depends_on_fact_ids: Optional[List[str]] = None,
    depends_on_subgoal_ids: Optional[List[str]] = None,
    verify_active_fact: Callable[[str], None],
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    raw, result = prepare_mutation(
        'subgoal_create', root, author=author,
        args={
            'title': title,
            'description': description,
            'subgoalId': subgoal_id,
            'dependsOnFactIds': depends_on_fact_ids,
            'dependsOnSubgoalIds': depends_on_subgoal_ids,
        },
        verify_active_fact=verify_active_fact,
        read_file_bytes=read_file_bytes,
    )
    (root / SUBGOALS_RELPATH).write_bytes(raw)
    return result


def update_subgoal(
    root: Path,
    *,
    subgoal_id: str,
    title: Optional[str] = None,
    description: Optional[str] = None,
    depends_on_fact_ids: Optional[List[str]] = None,
    depends_on_subgoal_ids: Optional[List[str]] = None,
    verify_active_fact: Callable[[str], None],
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    raw, result = prepare_mutation(
        'subgoal_update', root, author='main',
        args={
            'subgoalId': subgoal_id,
            'title': title,
            'description': description,
            'dependsOnFactIds': depends_on_fact_ids,
            'dependsOnSubgoalIds': depends_on_subgoal_ids,
        },
        verify_active_fact=verify_active_fact,
        read_file_bytes=read_file_bytes,
    )
    (root / SUBGOALS_RELPATH).write_bytes(raw)
    return result


def solve_subgoal(
    root: Path,
    *,
    subgoal_id: str,
    fact_ids: List[str],
    verify_active_fact: Callable[[str], None],
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    raw, result = prepare_mutation(
        'subgoal_solve', root, author='main',
        args={'subgoalId': subgoal_id, 'factIds': fact_ids},
        verify_active_fact=verify_active_fact,
        read_file_bytes=read_file_bytes,
    )
    (root / SUBGOALS_RELPATH).write_bytes(raw)
    return result


def abandon_subgoal(
    root: Path,
    *,
    subgoal_id: str,
    reason: str,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    raw, result = prepare_mutation(
        'subgoal_abandon', root, author='main',
        args={'subgoalId': subgoal_id, 'reason': reason},
        verify_active_fact=lambda _fid: None,
        read_file_bytes=read_file_bytes,
    )
    (root / SUBGOALS_RELPATH).write_bytes(raw)
    return result


def reopen_subgoal(
    root: Path,
    *,
    subgoal_id: str,
    reason: str,
    author: str,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    raw, result = prepare_mutation(
        'subgoal_reopen', root, author=author,
        args={'subgoalId': subgoal_id, 'reason': reason},
        verify_active_fact=lambda _fid: None,
        read_file_bytes=read_file_bytes,
    )
    (root / SUBGOALS_RELPATH).write_bytes(raw)
    return result


def reopen_for_revoked_facts(
    root: Path,
    revoked_fact_ids: Iterable[str],
    *,
    reason: str,
    author: str,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> List[str]:
    """Mechanically reopen any ``solved`` subgoal bound to a revoked fact."""
    revoked_set = {fid for fid in revoked_fact_ids if _is_valid_fid(fid)}
    if not revoked_set or not (root / SUBGOALS_RELPATH).exists():
        return []

    store = load_store(root, read_file_bytes=read_file_bytes)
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
        save_store(root, store)
    return reopened


def reconcile_for_pruned_facts(
    root: Path,
    pruned_fact_ids: Iterable[str],
    *,
    replaced_by: Iterable[str] = (),
    reason: str = '',
    author: str = 'main',
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, List[str]]:
    """Reconcile subgoals after atomic ``fact_prune``:
    - If ``replaced_by`` is provided (subsumption / superior replacement), migrate
      ``dependsOnFactIds`` and ``solvedFactIds`` referencing pruned facts over to
      ``replaced_by`` (deduplicated).
    - Otherwise (pure dead-branch folding), strip pruned fact references and fold
      (abandon) any ``solved`` subgoal whose ``solvedFactIds`` becomes empty.
    """
    pruned_set = {fid for fid in pruned_fact_ids if _is_valid_fid(fid)}
    replacements = list(dict.fromkeys(fid for fid in (replaced_by or ()) if _is_valid_fid(fid)))
    if not pruned_set or not (root / SUBGOALS_RELPATH).exists():
        return {'migratedSubgoals': [], 'foldedSubgoals': []}

    store = load_store(root, read_file_bytes=read_file_bytes)
    migrated: List[str] = []
    folded: List[str] = []
    changed = False
    now = utc_now()
    fold_reason = _memory.truncate_utf8(
        f'fact_prune: {reason.strip() or "pruned dead branch"}',
        MAX_ABANDONED_REASON_BYTES,
    )

    def _rewrite(ids: List[str]) -> tuple[List[str], bool]:
        if not any(fid in pruned_set for fid in ids):
            return ids, False
        out: List[str] = []
        seen: set[str] = set()
        for fid in ids:
            if fid in pruned_set:
                for rid in replacements:
                    if rid not in seen:
                        seen.add(rid)
                        out.append(rid)
            else:
                if fid not in seen:
                    seen.add(fid)
                    out.append(fid)
        return out, True

    for sg in store['subgoals']:
        new_deps, deps_hit = _rewrite(list(sg['dependsOnFactIds']))
        new_solved, solved_hit = _rewrite(list(sg['solvedFactIds']))
        if not deps_hit and not solved_hit:
            continue
        changed = True
        sg['dependsOnFactIds'] = new_deps
        sg['solvedFactIds'] = new_solved
        sg['updatedAt'] = now
        if replacements:
            migrated.append(sg['subgoalId'])
        elif sg['status'] == 'solved' and solved_hit and not new_solved:
            sg['status'] = 'abandoned'
            sg['abandonedReason'] = fold_reason
            folded.append(sg['subgoalId'])

    if changed:
        save_store(root, store)
    return {'migratedSubgoals': migrated, 'foldedSubgoals': folded}
