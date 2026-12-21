"""Trusted offline research facade: dispatch(data_dir, request) -> envelope.

Request: {schemaVersion:1, requestId:UUID, operation, context:{projectId,
runId,role,author,workerId?}, arguments:{...}, verification?:{candidateDigest,
predecessorDigests:{fact_id:sha256},verifierSessionId,report}}.
Response: {schemaVersion:1,requestId,ok:true,result} or ok:false,error:{code,message}.
The Node backend owns context AND verification; this is NOT an authentication
boundary against arbitrary local Python callers. No model/network provider lives
here. A receipt is a context/candidate binding, not a cryptographic attestation.
Preparation and submission share the same input-only prechecks. Passing them
never substitutes for a trusted verification receipt.

All calls take an exclusive project lock with bounded nonblocking acquisition. Mutations journal start/end; duplicate
completed requests return the saved envelope, unsettled requests are indeterminate.
Shared Core writes run in a private snapshot and are published with per-file
atomic replacement, including partial Core writes on exception. LocalMemory uses
upstream append-only notes.jsonl and its events.jsonl mirror, NOT atomic file
replacement: either append can fail after partial persistence. No multi-file transaction
or exactly-once guarantee; a crash during publication requires reconciliation.
Owned data directories must not be concurrently modified by untrusted OS users.
"""
from __future__ import annotations

import base64
from contextlib import ExitStack, nullcontext
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import time
import uuid

from . import graph_nav as _graph_nav
from . import memory as _memory
from . import objective_graph as _objective
from . import proof_artifact as _proof_artifact
from . import subgoal as _subgoal
from . import subproject as _subproject
from .project_lock import ProjectLockBusy, lock_project
from hana_math_engine.core.factgraph import FactGraph, parse_frontmatter, statement_of
from hana_math_engine.core.global_memory import GlobalMemory
from hana_math_engine.core.local_memory import LocalMemory
from hana_math_engine.core.schema import AUTHOR_ID as AUTHOR, compute_fact_id, is_fact_author
from .service import CoreService
from . import read_pages as _pages
from .vendor.verify_prechecks import run_prechecks

if sys.platform == 'win32':
    from . import windows_io as _win
    from hana_math_engine.core._util import utc_now
else:
    _win = None

MAX_JSON = 1 << 20
MAX_TEXT = 256 << 10
MAX_SMALL_TEXT = 4096
MAX_ITEMS = 128
MAX_GLOSSARY_ITEMS = 4096
MAX_DEPTH = 6
MAX_TREE_FILES = 4096
MAX_TREE_ENTRIES = 2 * MAX_TREE_FILES
MAX_TREE_BYTES = 64 << 20
# Refusal-only control storage cap (journals + crash-left snapshots). No GC.
MAX_CONTROL_BYTES = 512 << 20
MAX_CONTROL_ENTRIES = 16384
# A cascade can append one escaped reason per fact before post-write inventory
# rejects a too-large log. Account for that transient growth, not just success.
CONTROL_SNAPSHOT_RESERVE_BYTES = (MAX_TREE_BYTES + 8 * MAX_JSON
                                  + MAX_TREE_FILES * (6 * MAX_SMALL_TEXT + 1024))
CONTROL_SNAPSHOT_RESERVE_ENTRIES = MAX_TREE_ENTRIES + 32
ID = re.compile(r'[a-z0-9][a-z0-9-]{0,63}')
PRIVATE_RESEARCHER = re.compile(r'person-[0-9a-f]{32}')
FID = re.compile(r'[0-9a-f]{16}')
SHA = re.compile(r'[0-9a-f]{64}')
SUBGOAL_MUTATIONS = frozenset((
    'subgoal_create', 'subgoal_update', 'subgoal_solve',
    'subgoal_abandon', 'subgoal_reopen',
    'subgoal_delegate', 'subgoal_undelegate',
))
SUBGOAL_READS = frozenset(('subgoal_list', 'subgoal_get'))
GRAPH_NAV_READS = frozenset(('fact_graph_map', 'graph_neighbors'))
MAIN_GRAPH_READS = frozenset(('fact_closure', 'fact_diff', 'fact_prune_preview', 'fact_frontier', 'fact_pruned_search'))
SUBPROJECT_MUTATIONS = frozenset(('subproject_mount_seeds', 'subproject_import_bundle'))
SUBPROJECT_READS = frozenset(('subproject_prepare_seeds', 'subproject_export_bundle', 'subproject_provenance'))
SEED_MUTATIONS = frozenset(('seed_mount_closure', 'seed_invalidate'))
SEED_READS = frozenset(('seed_status',))
PROOF_ARTIFACT_READS = frozenset(('proof_artifact_extract', 'proof_artifact_check_validity', 'proof_fact_evidence'))
REFINEMENT_GM_OPS = frozenset(('gm_add', 'gm_recent', 'gm_search', 'gm_get'))
REFINEMENT_SUBGOAL_OPS = SUBGOAL_MUTATIONS | SUBGOAL_READS
MUTATIONS = {'gm_add', 'fact_submit', 'fact_revoke', 'fact_prune', 'fact_unprune', 'local_memory_append', *SUBGOAL_MUTATIONS, *SUBPROJECT_MUTATIONS, *SEED_MUTATIONS}
CANDIDATE_FIELDS = {'statement', 'proof', 'predecessors', 'glossary_introduces',
                    'intuition', 'source_id', 'external_refs'}


class Rejected(Exception):
    def __init__(self, code, message, diagnostic=None, details=None):
        super().__init__(message)
        self.code = code
        self.diagnostic = diagnostic
        self.details = details


def require(ok, code='invalid_request', message='invalid request', *, diagnostic=None):
    if not ok:
        raise Rejected(code, message, diagnostic)


def refusal_diagnostic(reason, observed=None, lower=None, limit=None, reserve=None):
    # Measurements describe this refusal, not current disk usage or settlement.
    safe = lambda value, minimum: type(value) is int and minimum <= value <= (1 << 53) - 1
    observed = observed if safe(observed, 0) and type(lower) is bool else None
    return {'version': 1, 'reason': reason, 'observed': observed,
            'observedLowerBound': lower if observed is not None and type(lower) is bool else None,
            'limit': limit if safe(limit, 1) else None, 'reserve': reserve if safe(reserve, 0) else None}


def shared_file_reason(relative):
    parts = Path(relative).parts
    if len(parts) == 3 and parts[:2] == ('fact_graph', 'facts') and re.fullmatch(r'[0-9a-f]{16}\.md', parts[2]):
        return 'shared-fact-bytes'
    if parts == ('fact_graph', 'glossary.json'):
        return 'shared-glossary-bytes'
    if parts == ('global_memory', 'verification.jsonl'):
        return 'shared-verification-bytes'
    if len(parts) == 4 and parts[0] == 'refinement_audit' and parts[2:] == ('global_memory', 'verification.jsonl'):
        return 'shared-verification-bytes'
    return 'shared-other-file-bytes'


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(',', ':'), allow_nan=False).encode('utf-8')


def bounded(value, depth=0, *, allow_large_glossary=False, max_list_items=MAX_ITEMS, max_dict_items=MAX_ITEMS):
    require(depth <= MAX_DEPTH, message='object nesting limit')
    if isinstance(value, str):
        require(len(value.encode('utf-8')) <= MAX_TEXT and '\x00' not in value,
                message='text limit or NUL')
    elif isinstance(value, dict):
        limit = MAX_GLOSSARY_ITEMS if allow_large_glossary else max_dict_items
        require(len(value) <= limit, message='dictionary limit')
        for key, item in value.items():
            text(key, MAX_SMALL_TEXT)
            bounded(item, depth + 1)
    elif isinstance(value, list):
        require(len(value) <= max_list_items, message='list limit')
        for item in value:
            bounded(item, depth + 1)
    else:
        require(value is None or type(value) in (bool, int), message='unsupported JSON value')


def _bounded_seed_closure_facts(facts):
    """Validate seed_mount_closure facts while matching fact_submit's external_refs depth."""
    if not isinstance(facts, list):
        bounded(facts, depth=2, max_list_items=_subproject.MAX_CLOSURE_SEEDS)
        return
    require(len(facts) <= _subproject.MAX_CLOSURE_SEEDS, message='list limit')
    for item in facts:
        if isinstance(item, dict) and isinstance(item.get('externalRefs'), list):
            item_copy = dict(item)
            ext_refs = item_copy['externalRefs']
            item_copy['externalRefs'] = None
            bounded(item_copy, depth=3)
            bounded(ext_refs, depth=2)
        else:
            bounded(item, depth=3)


def bounded_request(request):
    """Validate request JSON bounds with explicit allowances for large glossary, closure validity, and refinementScope lists."""
    if not isinstance(request, dict):
        bounded(request)
        return
    req_copy = dict(request)
    ref_scope = req_copy.pop('refinementScope', None)
    if ref_scope is not None:
        require(isinstance(ref_scope, dict), message='refinementScope must be an object')
        scope_copy = {k: v for k, v in ref_scope.items() if k not in ('allowedFactIds', 'forbiddenFactIds')}
        bounded(scope_copy, depth=1)
        for key in ('allowedFactIds', 'forbiddenFactIds'):
            if key in ref_scope and ref_scope[key] is not None:
                bounded(ref_scope[key], depth=2, max_list_items=_proof_artifact.MAX_CLOSURE_FACTS)
    op = req_copy.get('operation')
    args = req_copy.get('arguments')
    if op == 'subproject_mount_seeds' and isinstance(args, dict) and isinstance(args.get('glossary'), dict):
        args_copy = {k: v for k, v in args.items() if k != 'glossary'}
        req_copy['arguments'] = args_copy
        bounded(req_copy)
        bounded(args['glossary'], depth=2, allow_large_glossary=True)
        return
    if op == 'seed_mount_closure' and isinstance(args, dict):
        args_copy = {k: v for k, v in args.items() if k not in ('facts', 'glossary')}
        req_copy['arguments'] = args_copy
        bounded(req_copy)
        if 'facts' in args:
            _bounded_seed_closure_facts(args['facts'])
        if 'glossary' in args and args['glossary'] is not None:
            bounded(args['glossary'], depth=2, allow_large_glossary=True)
        return
    if op == 'proof_artifact_check_validity' and isinstance(args, dict):
        args_copy = {k: v for k, v in args.items() if k not in ('closureFactIds', 'factDigests')}
        req_copy['arguments'] = args_copy
        bounded(req_copy)
        if 'closureFactIds' in args:
            bounded(args['closureFactIds'], depth=2, max_list_items=_proof_artifact.MAX_CLOSURE_FACTS)
        if 'factDigests' in args and args['factDigests'] is not None:
            bounded(args['factDigests'], depth=2, max_dict_items=_proof_artifact.MAX_CLOSURE_FACTS)
        return
    bounded(req_copy)


def validate_refinement_scope(scope):
    """Validate trusted Node-provided proof refinement scope envelope."""
    if scope is None:
        return None
    fields(scope, {'branchId', 'allowedFactIds', 'forbiddenFactIds'}, {'branchId', 'allowedFactIds'})
    require(matches(ID, scope['branchId']), message='invalid refinementScope.branchId')
    allowed = scope['allowedFactIds']
    require(isinstance(allowed, list) and len(allowed) <= _proof_artifact.MAX_CLOSURE_FACTS
            and all(matches(FID, f) for f in allowed) and len(allowed) == len(set(allowed)),
            message='refinementScope.allowedFactIds must be unique 16hex IDs')
    forbidden = scope.get('forbiddenFactIds') or []
    require(isinstance(forbidden, list) and len(forbidden) <= _proof_artifact.MAX_CLOSURE_FACTS
            and all(matches(FID, f) for f in forbidden) and len(forbidden) == len(set(forbidden)),
            message='refinementScope.forbiddenFactIds must be unique 16hex IDs')
    return {
        'branchId': scope['branchId'],
        'allowed': frozenset(allowed),
        'forbidden': frozenset(forbidden),
    }


def _check_refinement_predecessors(root, predecessors, scope, *, _inventory=None):
    """Enforce direct AND transitive refinement scope constraints on submitted predecessors."""
    allowed = scope['allowed']
    forbidden = scope['forbidden']
    visited = set()
    for direct in predecessors:
        if direct in forbidden:
            raise Rejected(
                'predecessor_forbidden_in_refinement',
                f'predecessor {direct} is forbidden in refinement branch {scope["branchId"]}',
            )
        if direct not in allowed:
            raise Rejected(
                'predecessor_out_of_refinement_scope',
                f'predecessor {direct} is outside the active refinement closure; import it explicitly first',
            )
        stack = [direct]
        while stack:
            cur = stack.pop()
            if cur in visited:
                continue
            visited.add(cur)
            value, _ = fact(root, cur, _inventory=_inventory)
            for anc in value['predecessors']:
                if anc in forbidden:
                    raise Rejected(
                        'predecessor_forbidden_in_refinement',
                        f'transitive predecessor {anc} (via {direct}) is forbidden in refinement branch {scope["branchId"]}',
                    )
                if anc not in allowed:
                    raise Rejected(
                        'predecessor_out_of_refinement_scope',
                        f'transitive predecessor {anc} (via {direct}) is outside the active refinement closure; import full dependency closure first',
                    )
                if anc not in visited:
                    stack.append(anc)


def text(value, maximum=MAX_TEXT, nonempty=False):
    require(isinstance(value, str) and len(value.encode('utf-8')) <= maximum
            and '\x00' not in value and (not nonempty or bool(value.strip())),
            message='invalid text')


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def fields(value, allowed, required=()):
    require(isinstance(value, dict) and set(required) <= value.keys()
            and value.keys() <= set(allowed), message='missing or unexpected fields')


def safe_path(path, *, directory=False, create=False):
    """Check every ancestor, not just the last component; reject hardlinks too."""
    path = Path(path)
    if _win:
        if directory:
            with _win.pinned_directory(path, create=create):
                pass
        else:
            _win.inspect(path, False, missing=True)
        return path
    require(path.is_absolute() and '..' not in path.parts, 'unsafe_path', 'absolute canonical path required')
    current = Path(path.anchor)
    for index, part in enumerate(path.parts[1:]):
        current /= part
        last = index == len(path.parts) - 2
        want_dir = not last or directory
        try:
            info = current.lstat()
        except FileNotFoundError:
            if create and want_dir:
                current.mkdir(mode=0o700, exist_ok=True)
                info = current.lstat()
            elif last and not directory:
                return path
            else:
                raise
        require(not stat.S_ISLNK(info.st_mode) and
                (stat.S_ISDIR(info.st_mode) if want_dir else
                 stat.S_ISREG(info.st_mode) and info.st_nlink == 1),
                'unsafe_path', 'symlink, hardlink or nonregular path')
    return path


def read_bytes(path, *, _reason='other-file-bytes', _verified=False):
    if _win:
        fd = _win.open_read(path)
    else:
        if not _verified:
            safe_path(path)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        if not _win:
            info = os.fstat(handle.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'unsafe_path', 'not a regular file')
        data = handle.read(MAX_JSON + 1)
    require(len(data) <= MAX_JSON, 'size_limit', 'file exceeds 1 MiB',
            diagnostic=refusal_diagnostic(_reason, len(data), True, MAX_JSON, 0))
    return data


def atomic_write(path, data, *, _reason='other-file-bytes'):
    require(len(data) <= MAX_JSON, 'size_limit', 'file exceeds 1 MiB',
            diagnostic=refusal_diagnostic(_reason, len(data), False, MAX_JSON, 0))
    safe_path(path.parent, directory=True, create=True)
    if _win:
        _win.atomic_write(path, data)
        return
    safe_path(path)
    fd, temporary = tempfile.mkstemp(prefix='.write-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        directory_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def _stage_snapshot_file(working, relative, data, created_dirs, *, _reason='other-file-bytes'):
    """Write a read-only snapshot copy into the private TemporaryDirectory without fsync."""
    require(len(data) <= MAX_JSON, 'size_limit', 'file exceeds 1 MiB',
            diagnostic=refusal_diagnostic(_reason, len(data), False, MAX_JSON, 0))
    target = working / relative
    if _win:
        atomic_write(target, data, _reason=_reason)
        return
    parent = relative.parent
    if parent != Path('.') and parent not in created_dirs:
        current = working
        rel_acc = Path('.')
        for part in parent.parts:
            rel_acc = rel_acc / part
            current = current / part
            if rel_acc not in created_dirs:
                try:
                    current.mkdir(mode=0o700)
                except FileExistsError:
                    pass
                created_dirs.add(rel_acc)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(data)


def inventory(root, *, _shared=False, _windows_before=None, _directories=None):
    safe_path(root, directory=True)
    result = {}
    total = entries = 0

    def count(n):
        nonlocal entries
        entries += n
        require(entries <= MAX_TREE_ENTRIES, 'size_limit', 'project directory/file entry limit',
                diagnostic=refusal_diagnostic('shared-tree-entries', entries, True, MAX_TREE_ENTRIES, 0) if _shared else None)

    def record_file(relative, data):
        nonlocal total
        total += len(data)
        require(len(result) < MAX_TREE_FILES and total <= MAX_TREE_BYTES,
                'size_limit', 'project storage limit', diagnostic=(refusal_diagnostic('shared-tree-files', len(result) + 1, True, MAX_TREE_FILES, 0)
                if len(result) >= MAX_TREE_FILES else refusal_diagnostic('shared-tree-bytes', total, True, MAX_TREE_BYTES, 0)) if _shared else None)
        result[relative] = data

    if _win:
        def collect(path):
            relative = path.relative_to(root)
            reason = shared_file_reason(relative) if _shared else 'other-file-bytes'
            if _windows_before is None:
                data = read_bytes(path, _reason=reason)
            else:
                # A lone LF can consume two bytes in upstream's temporary Windows
                # text output. Inspect a bounded raw prefix, then charge the same
                # canonical file/tree limits as POSIX rather than charging CRLF twice.
                with os.fdopen(_win.open_read(path), 'rb') as stream:
                    raw = stream.read(2 * MAX_JSON + 1)
                data = _canonical_core_bytes(relative, raw, _windows_before.get(relative))
                require(len(data) <= MAX_JSON, 'size_limit', 'file exceeds 1 MiB',
                        diagnostic=refusal_diagnostic(reason, MAX_JSON + 1, True, MAX_JSON, 0))
            record_file(relative, data)

        seen = set()
        for path, directory, _ in _win.walk(root):
            count(1)
            require(path not in seen, 'unsafe_path', 'case-colliding filesystem entries')
            seen.add(path)
            if directory and _directories is not None:
                _directories.add(path.relative_to(root))
            if not directory:
                collect(path)
    else:
        stack = [(os.fspath(root), Path())]
        while stack:
            parent_str, rel_parent = stack.pop()
            with os.scandir(parent_str) as it:
                dir_entries = list(it)
            count(len(dir_entries))
            subdirs = []
            files = []
            for entry in dir_entries:
                info = entry.stat(follow_symlinks=False)
                mode = info.st_mode
                require(not stat.S_ISLNK(mode), 'unsafe_path', 'symlink, hardlink or nonregular path')
                if stat.S_ISDIR(mode):
                    subdirs.append((entry.path, rel_parent / entry.name))
                    if _directories is not None:
                        _directories.add(rel_parent / entry.name)
                else:
                    require(stat.S_ISREG(mode) and info.st_nlink == 1,
                            'unsafe_path', 'symlink, hardlink or nonregular path')
                    files.append((entry.path, rel_parent / entry.name))
            for file_path, relative in files:
                reason = shared_file_reason(relative) if _shared else 'other-file-bytes'
                data = read_bytes(Path(file_path), _reason=reason, _verified=True)
                record_file(relative, data)
            for subdir in reversed(subdirs):
                stack.append(subdir)
    return result


def glossary(value):
    if value is None:
        return
    require(isinstance(value, dict), message='glossary must be an object')
    for key, val in value.items():
        text(key, 128, True)
        text(val, MAX_SMALL_TEXT, True)
        # Frontmatter stores `  <key>: <val>`; forbid colons/control chars in keys
        # and control/line-separator chars in values, while allowing normal math notation.
        require(key == key.strip() and ':' not in key
                and not any(ord(c) < 32 or c in '\x7f\x85\u2028\u2029' for c in key),
                message='unsafe glossary key')
        require(not any(ord(c) < 32 or c in '\x7f\x85\u2028\u2029' for c in val)
                and val == val.strip() and not val.startswith('#'), message='unsafe glossary value')


def inherited_glossary(value):
    """Validate an inherited parent glossary.json map (already stored in parent project)."""
    if value is None:
        return
    require(isinstance(value, dict) and len(value) <= MAX_GLOSSARY_ITEMS,
            message='inherited glossary must be an object within size limit')
    for key, val in value.items():
        text(key, MAX_SMALL_TEXT)
        text(val, MAX_TEXT)


def candidate(args):
    if 'objective_id' in args:
        required = {'objective_id', 'proof'} | ({'fact_id'} if 'fact_id' in args else {'title', 'statement'})
        fields(args, required | {'intuition', 'predecessors', 'external_refs'}, required)
        require(matches(ID, args['objective_id']), message='invalid objective_id')
        if 'fact_id' in args:
            require(matches(FID, args['fact_id']), message='invalid fact_id')
        else:
            text(args['title'], MAX_SMALL_TEXT, True)
        text(args.get('intuition', ''))
        for key in ('predecessors', 'external_refs'):
            require(args.get(key, []) is not None, message=f'{key} must be a list')
    else:
        fields(args, CANDIDATE_FIELDS, {'statement', 'proof'})
        text(args.get('intuition') or '')
    if 'statement' in args:
        text(args['statement'], nonempty=True)
    text(args['proof'], nonempty=True)
    for key in ('statement', 'proof', 'intuition'):
        require(not re.search(r'^[ \t]*## (statement|proof|intuition)[ \t]*\r?$', args.get(key) or '', re.M | re.I),
                message=f'reserved section heading in {key}. Rename the internal heading.')
    if args.get('source_id') is not None:
        text(args['source_id'], MAX_SMALL_TEXT)
    preds = args.get('predecessors') or []
    require(isinstance(preds, list) and all(matches(FID, p) for p in preds)
            and len(preds) == len(set(preds)), message='predecessors must be unique 16hex IDs')
    require(args.get('predecessors') is None or isinstance(args['predecessors'], list))
    glossary(args.get('glossary_introduces'))
    refs = args.get('external_refs')
    require(refs is None or isinstance(refs, list) and all(isinstance(r, dict) for r in refs),
            message='external_refs must be a list of objects')


def fact(root, fid, *, _inventory=None, _strict_missing=False):
    require(matches(FID, fid), message='invalid fact ID')
    relative = Path('fact_graph') / 'facts' / (fid + '.md')
    revoked = Path('fact_graph') / '_revoked' / (fid + '.md')
    if _inventory is None:
        require(not (root / revoked).exists(), 'revoked', 'fact is revoked')
        path = root / relative
        require(path.exists(), 'not_found', 'fact not found')
        data = read_bytes(path, _reason='shared-fact-bytes')
    else:
        require(revoked not in _inventory, 'revoked', 'fact is revoked')
        if _strict_missing and not _win:
            # Internal only: bytes already safety-checked and charged by the
            # inventory of this shared root while the same project lock is held.
            require(relative in _inventory, 'invalid_fact', 'fact absent from project observation')
        else:
            require(relative in _inventory, 'not_found', 'fact not found')
        data = _inventory[relative]
    raw = data.decode('utf-8')
    require(raw.startswith('---\nfact_id: ' + fid + '\n'), 'invalid_fact', 'noncanonical fact')
    return {'fact_id': fid, 'markdown': raw,
            'predecessors': parse_frontmatter(raw)['predecessors']}, hashlib.sha256(data).hexdigest()


FACT_PAGE_BYTES = 16 << 10
FACT_PAGE_ROWS = 64
FACT_PREVIEW_BYTES = 512
MAX_SAFE_INTEGER = (1 << 53) - 1


def fact_page_cursor(project_id, as_of, offset, limit):
    return base64.urlsafe_b64encode(encoded({'v': 1, 'projectId': project_id,
        'asOf': as_of, 'offset': offset, 'limit': limit})).decode('ascii').rstrip('=')


def fact_page_options(args, project_id=None):
    fields(args, {'cursor', 'limit'})
    cursor = None
    code = 'invalid_cursor' if 'cursor' in args else 'invalid_request'
    if 'limit' in args:
        require(type(args['limit']) is int and 1 <= args['limit'] <= FACT_PAGE_ROWS,
                code, 'invalid page limit')
    if 'cursor' in args:
        token = args['cursor']
        require(isinstance(token, str) and 1 <= len(token) <= 1024
                and re.fullmatch(r'[A-Za-z0-9_-]+', token) is not None,
                'invalid_cursor', 'invalid fact page cursor')
        def unique_pairs(pairs):
            result = {}
            for key, value in pairs:
                require(key not in result, 'invalid_cursor', 'duplicate cursor key')
                result[key] = value
            return result
        try:
            raw = base64.urlsafe_b64decode(token + '=' * (-len(token) % 4))
            require(base64.urlsafe_b64encode(raw).decode('ascii').rstrip('=') == token,
                    'invalid_cursor', 'noncanonical cursor encoding')
            cursor = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_pairs)
        except (ValueError, UnicodeError) as error:
            raise Rejected('invalid_cursor', 'invalid fact page cursor') from error
        require(isinstance(cursor, dict) and set(cursor) == {'v', 'projectId', 'asOf', 'offset', 'limit'}
                and type(cursor['v']) is int and cursor['v'] == 1
                and matches(ID, cursor['projectId']) and matches(SHA, cursor['asOf'])
                and type(cursor['offset']) is int and 0 <= cursor['offset'] <= MAX_SAFE_INTEGER
                and type(cursor['limit']) is int and 1 <= cursor['limit'] <= FACT_PAGE_ROWS
                and (project_id is None or cursor['projectId'] == project_id)
                and ('limit' not in args or args['limit'] == cursor['limit']),
                'invalid_cursor', 'invalid fact page cursor')
        require(raw == encoded(cursor), 'invalid_cursor', 'noncanonical cursor JSON')
    return cursor, args.get('limit', cursor['limit'] if cursor else FACT_PAGE_ROWS)


def fact_index_as_of(project_id, hashes):
    return hashlib.sha256(encoded({'kind': 'hana-math-fact-index', 'version': 1,
        'projectId': project_id, 'facts': hashes})).hexdigest()


def fact_list_page(root, project_id, args, *, _inventory=None, allowed_fact_ids=None):
    # Syntax/project/scalars precede observation; drift precedes offset vs total.
    cursor, limit = fact_page_options(args, project_id)
    ids = _fact_ids(root, _inventory)
    if allowed_fact_ids is not None:
        ids = [fid for fid in ids if fid in allowed_fact_ids]
    hashes = [[fid, fact(root, fid, _inventory=_inventory)[1]] for fid in ids]
    as_of = fact_index_as_of(project_id, hashes)
    start = cursor['offset'] if cursor else 0
    if cursor:
        require(cursor['asOf'] == as_of, 'fact_page_changed', 'fact page observation changed')
        require(start < len(ids), 'invalid_cursor', 'cursor offset outside observation')
    rows = []
    # Retain at most limit projections, never all complete Markdown bodies.
    for fid in ids[start:start + limit]:
        value, _ = fact(root, fid, _inventory=_inventory)
        preds = value['predecessors']
        require(len(preds) <= MAX_ITEMS and len(set(preds)) == len(preds)
                and all(matches(FID, p) for p in preds), 'invalid_fact', 'invalid predecessors')
        projection = ' '.join(statement_of(value['markdown']).split()).encode('utf-8')
        preview = projection[:FACT_PREVIEW_BYTES].decode('utf-8', errors='ignore')
        require('\x00' not in preview, 'invalid_fact', 'invalid preview text')
        rows.append({'fact_id': fid, 'predecessors': preds, 'statementPreview': preview,
                     'statementPreviewTruncated': len(projection) > FACT_PREVIEW_BYTES,
                     'canonicalBytes': len(value['markdown'].encode('utf-8'))})
    while True:
        end = start + len(rows)
        more = end < len(ids)
        page = {'version': 1, 'asOf': as_of, 'total': len(ids), 'startIndex': start,
                'returned': len(rows), 'limit': limit,
                'nextCursor': fact_page_cursor(project_id, as_of, end, limit) if more else None,
                'hasMore': more, 'allFactsIncluded': start == 0 and end == len(ids), 'previewOnly': True}
        result = {'facts': rows, 'page': page}
        page_bytes = len(encoded(result))
        if page_bytes <= FACT_PAGE_BYTES:
            require(rows or not ids, 'size_limit', 'fact page row exceeds response budget',
                    diagnostic=refusal_diagnostic('fact-page-bytes', page_bytes, False, FACT_PAGE_BYTES, 0))
            return result
        require(len(rows) > 1, 'size_limit', 'fact page row exceeds response budget',
                diagnostic=refusal_diagnostic('fact-page-bytes', page_bytes, False, FACT_PAGE_BYTES, 0))
        rows.pop()


def _dashboard_factgraph(root, project_id, shared_files, args=None):
    # Deferred import: the pure adapter already shares this module's budgets.
    from .dashboard_factgraph import (
        FactgraphSizeLimit, build_factgraph, build_factgraph_fact, build_factgraph_index_page,
    )

    args = args or {}
    mode = args.get('mode')
    ids = _fact_ids(root, shared_files if _win else None)
    if mode is None:
        require(len(ids) <= 2048, 'size_limit', 'dashboard fact index exceeds 2048 facts')
    else:
        require(len(ids) <= MAX_TREE_FILES, 'size_limit', f'dashboard fact index exceeds {MAX_TREE_FILES} facts')
    facts_dir = Path('fact_graph/facts')
    revoked_dir = Path('fact_graph/_revoked')
    visible = {p.stem: p for p in shared_files if p.parent == facts_dir and p.suffix == '.md'}
    for path in visible.values():
        require(revoked_dir / path.name not in shared_files, 'revoked', 'fact is revoked')
    require(ids == sorted(visible), 'invalid_fact', 'fact index differs from project observation')
    seeds = _objective_seeds(root, shared_files)
    objectives = _objective.ObjectiveGraph(shared_files, project_id, seeds)
    hashes = []

    def witness(fid, digest):
        # The projection pins the selection, but adding/revoking an alternative
        # changes the inspector too. Proof IDs bind validated canonical content.
        row = [fid, digest]
        if fid in objectives.active:
            row.append(sorted(objectives.proofs[fid]))
        hashes.append(row)

    if mode == 'fact':
        fid = args['factId']
        revoked = Path('fact_graph/_revoked')
        value = None
        # The locked inventory already contains the exact budgeted bytes. Only the
        # selected DTO needs predecessors; every active file still binds the version.
        for item_id in ids:
            if item_id == fid:
                value, digest = fact(root, fid, _inventory=shared_files)
            else:
                path = visible[item_id]
                require(matches(FID, item_id), message='invalid fact ID')
                require(revoked / path.name not in shared_files, 'revoked', 'fact is revoked')
                data = shared_files[path]
                require(data.decode('utf-8').startswith(f'---\nfact_id: {item_id}\n'), 'invalid_fact', 'noncanonical fact')
                digest = hashlib.sha256(data).hexdigest()
            witness(item_id, digest)
        current_as_of = fact_index_as_of(project_id, hashes)
        if 'asOf' in args:
            require(current_as_of == args['asOf'], 'fact_page_changed', 'factgraph observation changed')
        require(value is not None, 'not_found', 'fact not found in current graph observation')
        try:
            detail = build_factgraph_fact(value, objectives=objectives)
        except FactgraphSizeLimit as error:
            raise Rejected('size_limit', str(error)) from None
        except ValueError:
            raise Rejected('invalid_fact', 'canonical dashboard fact input is inconsistent') from None
        return {'projectId': project_id, 'asOf': current_as_of, 'fact': detail}

    def records():
        edges = 0
        for fid in ids:
            value, digest = fact(root, fid, _inventory=shared_files)
            edges += len(value['predecessors'])
            require(edges <= 32768, 'size_limit', 'dashboard fact index exceeds 32768 edges')
            witness(fid, digest)
            yield value

    subgoals = _subgoal.load_store(root, inventory=shared_files)['subgoals']
    from .dashboard_factgraph import build_provenance_overlay
    provenance = build_provenance_overlay(
        seeds,
        _subproject.load_imports(root, inventory=shared_files),
    )
    pruned_dir = Path('fact_graph/_pruned')
    pruned_count = sum(
        1 for p in shared_files
        if p.parent == pruned_dir and p.suffix == '.md' and matches(FID, p.stem)
        and revoked_dir / p.name not in shared_files
        and facts_dir / p.name not in shared_files
    )

    if mode == 'index':
        all_records = list(records())
        current_as_of = fact_index_as_of(project_id, hashes)
        expected_as_of = args.get('asOf')
        if expected_as_of is not None:
            require(current_as_of == expected_as_of, 'fact_page_changed', 'factgraph observation changed')
        try:
            page = build_factgraph_index_page(
                all_records, objectives=objectives,
                offset=args.get('offset', 0),
                limit=args.get('limit', 512),
                subgoals=subgoals,
                provenance=provenance,
                pruned_count=pruned_count,
            )
        except FactgraphSizeLimit as error:
            raise Rejected('size_limit', str(error)) from None
        except ValueError:
            raise Rejected('invalid_request', 'invalid factgraph index request') from None
        return {'projectId': project_id, 'asOf': current_as_of, 'page': page}

    try:
        graph = build_factgraph(records(), objectives=objectives, subgoals=subgoals,
                                provenance=provenance, pruned_count=pruned_count)
    except FactgraphSizeLimit as error:
        raise Rejected('size_limit', str(error)) from None
    except ValueError:
        raise Rejected('invalid_fact', 'canonical dashboard graph input is inconsistent') from None
    return {'projectId': project_id, 'asOf': fact_index_as_of(project_id, hashes), 'graph': graph}


def _assert_no_revoked_ancestor(root, direct_preds, observed=None):
    visited = set()
    stack = [p for p in direct_preds if isinstance(p, str) and matches(FID, p)]
    while stack:
        fid = stack.pop()
        if fid in visited:
            continue
        visited.add(fid)
        revoked = Path('fact_graph') / '_revoked' / (fid + '.md')
        is_revoked = (revoked in observed) if observed is not None else (root / revoked).exists()
        require(not is_revoked, 'revoked', f'predecessor {fid} is revoked')
        raw = None
        for folder in ('facts', '_pruned'):
            rel = Path('fact_graph') / folder / (fid + '.md')
            if observed is not None:
                if rel in observed:
                    raw = observed[rel].decode('utf-8')
                    break
            else:
                path = root / rel
                if path.exists():
                    raw = read_bytes(path, _reason='shared-fact-bytes').decode('utf-8')
                    break
        if raw is not None:
            for pred in parse_frontmatter(raw)['predecessors']:
                if isinstance(pred, str) and matches(FID, pred) and pred not in visited:
                    stack.append(pred)


def snapshot(root, args, observed=None):
    direct = args.get('predecessors') or []
    result = {p: fact(root, p, _inventory=observed)[1] for p in direct}
    _assert_no_revoked_ancestor(root, direct, observed)
    return result


VERIFICATION_REASONS = ('incorrect', 'incomplete', 'unresolved')


def report(value):
    fields(value, {'verification_report', 'verdict', 'repair_hints'},
           {'verification_report', 'verdict', 'repair_hints'})
    body = value['verification_report']
    fields(body, {'summary', 'critical_errors', 'gaps'}, {'summary', 'critical_errors', 'gaps'})
    text(body['summary'])
    for key in ('critical_errors', 'gaps'):
        require(isinstance(body[key], list), message='report issues must be lists')
        for issue in body[key]:
            fields(issue, {'location', 'issue', 'reason'}, {'location', 'issue'})
            text(issue['location'], MAX_SMALL_TEXT, True)
            text(issue['issue'], nonempty=True)
            require('reason' not in issue or issue['reason'] in VERIFICATION_REASONS,
                    'invalid_report', 'invalid verification issue reason')
    text(value['repair_hints'])
    issues = bool(body['critical_errors'] or body['gaps'])
    require((value['verdict'] == 'correct' and not issues and not value['repair_hints'].strip())
            or (value['verdict'] == 'wrong' and issues and bool(value['repair_hints'].strip())),
            'invalid_report', 'verdict/report contradiction')


def _objective_arguments(op, args, role, project_worker):
    require(role == 'main' or role == 'worker' and project_worker, 'forbidden', 'bound project role required')
    if op in ('objective_fact_prune', 'objective_fact_revoke') or args.get('action') == 'switch_proof':
        require(role == 'main', 'forbidden', 'project-main-only operation')
    action = args.get('action')
    if op == 'objective_fact_get':
        fields(args, {'factId', 'proofId', 'section', 'cursor'}, {'factId'})
        section = args.get('section', _objective.READ_DEFAULTS['section'])
        require(section in ('statement', 'proof', 'intuition', 'proofs', 'full'))
        require('proofId' not in args or section in ('proof', 'intuition', 'full'))
    elif op == 'objective_memory_search':
        fields(args, {'objectiveId', 'query', 'cursor'}, {'objectiveId', 'query'})
        require(matches(ID, args['objectiveId']) and args['objectiveId'].startswith('obj-'))
        text(args['query'], nonempty=True)
    elif op == 'objective_fact_search' or op == 'objective_fact_prune' and action == 'search':
        fields(args, {'query', 'limit', 'cursor'} | ({'action'} if op == 'objective_fact_prune' else set()), {'query'})
        text(args['query'], MAX_SMALL_TEXT, True)
        limit = args.get('limit', _objective.READ_DEFAULTS['limit'])
        require(type(limit) is int and 1 <= limit <= MAX_ITEMS)
    else:
        actions = {
            'objective_fact_graph': {'map': (), 'dependencies': ('factId',), 'dependents': ('factId',),
                                     'closure': ('factIds',), 'frontier': (), 'diff': ('left', 'right'),
                                     'switch_proof': ('factId', 'proofId')},
            'objective_fact_prune': {'preview': ('factIds',), 'archive': ('factIds', 'reason'), 'restore': ('factIds',)},
            'objective_fact_revoke': {'preview': ('factId',), 'revoke_proof': ('factId', 'proofId', 'reason'),
                                      'revoke_fact': ('factId', 'reason')},
        }[op]
        require(isinstance(action, str) and action in actions, message='invalid action')
        required = {'action', *actions[action]}
        optional = set()
        if op == 'objective_fact_graph' and action != 'switch_proof':
            optional.update(('mode', 'cursor'))
            require(args.get('mode', _objective.READ_DEFAULTS['mode']) in ('structure', 'full'))
            if action in ('dependencies', 'dependents'):
                optional.add('depth')
                depth = args.get('depth', _objective.READ_DEFAULTS['depth'])
                require(type(depth) is int and 1 <= depth <= MAX_SAFE_INTEGER)
        if op == 'objective_fact_revoke' and action == 'preview':
            optional.add('proofId')
        fields(args, required | optional, required)
    for key in ('factId', 'proofId'):
        if key in args:
            require(matches(FID, args[key]), message=f'invalid {key}')
    for key in ('factIds', 'left', 'right'):
        if key in args:
            ids = args[key]
            require(isinstance(ids, list) and ids and all(matches(FID, fid) for fid in ids),
                    message=f'{key} must be a nonempty list of Fact IDs')
            if action not in ('closure', 'diff'):
                require(len(ids) == len(set(ids)), message=f'{key} must contain unique Fact IDs')
    if 'reason' in args:
        text(args['reason'], MAX_SMALL_TEXT, True)
    if 'cursor' in args:
        _pages.unpack(args['cursor'], 'p')


def validate_operation(op, args, role, *, project_worker=False):
    if op in _objective.OPERATIONS:
        return _objective_arguments(op, args, role, project_worker)
    if op in _pages.GROUPS or op == 'local_memory_read':
        cursor = args.get('cursor')
        if cursor is not None:
            _pages.unpack(cursor, 'n' if op == 'local_memory_read' else 'p')
            if op == 'local_memory_read':
                require(args.get('offset') is None and args.get('limit') is None,
                        message='use cursor alone to continue one note')
        args = {k: v for k, v in args.items() if k != 'cursor'}
    if op in ('fact_graph_map', 'fact_closure') and args.get('mode') is not None:
        require(args['mode'] in ('structure', 'full'), message='mode must be structure or full')

    if op == 'worker_context':
        require(role == 'worker', 'forbidden', 'worker-only operation')
        from .worker_context import validate_selection
        validate_selection(args)
        return
    if op == 'fact_digest_batch':
        require(role == 'main' and _win is None, 'forbidden', 'project-main digest operation unavailable')
        fields(args, {'fact_ids'}, {'fact_ids'})
        ids = args['fact_ids']
        require(isinstance(ids, list) and 2 <= len(ids) <= 64
                and all(matches(FID, fid) for fid in ids) and len(set(ids)) == len(ids),
                message='digest batch needs 2 to 64 unique fact IDs')
        return
    if op in ('dashboard_factgraph', 'dashboard_memory'):
        require(role == 'main', 'forbidden', 'project-main-only operation')
        if 'terminal' in args:
            require(args['terminal'] is True, message='terminal must be true')
            args = {key: value for key, value in args.items() if key != 'terminal'}
        if op == 'dashboard_factgraph':
            if 'mode' not in args:
                fields(args, set())
            elif args['mode'] == 'index':
                fields(args, {'mode', 'offset', 'limit', 'asOf'}, {'mode'})
                offset = args.get('offset', 0)
                limit = args.get('limit', 512)
                require(type(offset) is int and 0 <= offset < MAX_TREE_FILES, message='invalid factgraph offset')
                require(type(limit) is int and 1 <= limit <= 1024, message='invalid factgraph limit')
                if 'asOf' in args:
                    require(matches(SHA, args['asOf']), message='invalid factgraph asOf')
            elif args['mode'] == 'fact':
                fields(args, {'mode', 'factId', 'asOf'}, {'mode', 'factId'})
                require(matches(FID, args['factId']), message='invalid factId')
                if 'asOf' in args:
                    require(matches(SHA, args['asOf']), message='invalid factgraph asOf')
            else:
                raise Rejected('invalid_request', 'unknown dashboard_factgraph mode')
        else:
            from .dashboard_memory import valid_selection
            require(valid_selection(args), message='invalid shared dashboard selection')
        return
    if op in ('prepare_submission', 'fact_submit', 'local_memory_append', 'local_memory_read', 'local_memory_search'):
        require(role == 'worker', 'forbidden', 'worker-only operation')
    elif op in ('fact_closure', 'fact_diff') and role == 'worker':
        require(project_worker, 'forbidden', 'bound project Worker required')
    elif op in SUBGOAL_MUTATIONS or op in SUBPROJECT_MUTATIONS or op in SUBPROJECT_READS or op in SEED_MUTATIONS or op in PROOF_ARTIFACT_READS or op in MAIN_GRAPH_READS:
        require(role == 'main', 'forbidden', 'project-main-only operation')
    elif op in ('gm_recent', 'gm_get', *SUBGOAL_READS, *GRAPH_NAV_READS, *SEED_READS):
        require(role in ('main', 'worker'), 'forbidden', 'operation not allowed for role')
    elif op not in ('fact_get', 'fact_list', 'fact_list_page'):
        require(op in CoreService(Path('/'), author='validation', role=role).available_tools,
                'forbidden', 'operation not allowed for role')
    if op in ('prepare_submission', 'fact_submit'):
        if 'objective_id' in args:
            require(project_worker, 'forbidden', 'bound project Worker required')
        candidate(args)
    elif op == 'gm_add':
        fields(args, {'kind', 'claim', 'evidence', 'verifiable', 'glossary', 'links'}, {'kind', 'claim'})
        require(args['kind'] in _memory.MODEL_GLOBAL_KIND_SET,
                message='plan channel is retired; use direction for route proposals or math_subgoal for formal subgoals'
                if args['kind'] == 'plan' else 'invalid request')
        text(args['claim'], nonempty=True)
        text(args.get('evidence') or '')
        require(args.get('verifiable') is None or type(args['verifiable']) is bool)
        glossary(args.get('glossary'))
        links = args.get('links')
        require(links is None or isinstance(links, dict))
        if links is not None and 'subgoal' in links and links['subgoal'] is not None:
            require(_subgoal.is_valid_subgoal_id(links['subgoal']),
                    message='links.subgoal must be a valid sg-* subgoalId or null')
    elif op in ('gm_search', 'fact_search'):
        key = 'limit_per_kind' if op == 'gm_search' else 'limit'
        fields(args, {'query', key, 'kinds', 'include_verified', 'include_folded'} if op == 'gm_search' else {'query', key}, {'query'})
        text(args['query'], MAX_SMALL_TEXT)
        limit = args.get(key)
        if limit is None:
            limit = 10
        require(type(limit) is int and 1 <= limit <= MAX_ITEMS)
        if op == 'gm_search':
            if 'kinds' in args and args['kinds'] is not None:
                require(isinstance(args['kinds'], list)
                        and all(isinstance(k, str) and k in _memory.MODEL_GLOBAL_KIND_SET for k in args['kinds']))
            if 'include_verified' in args and args['include_verified'] is not None:
                require(type(args['include_verified']) is bool)
            if 'include_folded' in args and args['include_folded'] is not None:
                require(type(args['include_folded']) is bool)
    elif op == 'gm_recent':
        fields(args, {'limit', 'kinds', 'author', 'subgoal', 'before_id', 'include_verified', 'include_folded'})
        if 'limit' in args and args['limit'] is not None:
            require(type(args['limit']) is int and 1 <= args['limit'] <= _memory.MAX_GM_RECENT_LIMIT)
        if 'kinds' in args and args['kinds'] is not None:
            require(isinstance(args['kinds'], list)
                    and all(isinstance(k, str) and k in _memory.MODEL_GLOBAL_KIND_SET for k in args['kinds']))
        if 'author' in args and args['author'] is not None:
            text(args['author'], 128, True)
        if 'subgoal' in args and args['subgoal'] is not None:
            text(args['subgoal'], 128, True)
        if 'before_id' in args and args['before_id'] is not None:
            require(matches(FID, args['before_id']), message='invalid before_id')
        if 'include_verified' in args and args['include_verified'] is not None:
            require(type(args['include_verified']) is bool)
        if 'include_folded' in args and args['include_folded'] is not None:
            require(type(args['include_folded']) is bool)
    elif op == 'gm_get':
        fields(args, {'id'}, {'id'})
        require(matches(FID, args['id']), message='invalid global memory ID')
    elif op in ('fact_get', 'fact_revoke'):
        fields(args, {'fact_id', 'reason'} if op == 'fact_revoke' else {'fact_id', 'proof_id'},
               {'fact_id', 'reason'} if op == 'fact_revoke' else {'fact_id'})
        if 'proof_id' in args:
            require(role == 'main' or project_worker, 'forbidden', 'bound project role required')
            require(matches(FID, args['proof_id']), message='invalid proof ID')
        require(matches(FID, args['fact_id']))
        if op == 'fact_revoke':
            text(args['reason'], MAX_SMALL_TEXT, True)
    elif op == 'fact_prune':
        fields(args, {'fact_ids', 'reason', 'replaced_by'}, {'fact_ids', 'reason'})
        limit = _graph_nav.MAX_PRUNE_FACT_IDS
        require(isinstance(args['fact_ids'], list) and 1 <= len(args['fact_ids']) <= limit
                and all(matches(FID, fid) for fid in args['fact_ids']),
                message=f'fact_ids must be a list of 1..{limit} valid 16-hex fact IDs')
        text(args['reason'], MAX_SMALL_TEXT, True)
        if 'replaced_by' in args and args['replaced_by'] is not None:
            require(isinstance(args['replaced_by'], list) and len(args['replaced_by']) <= 32
                    and all(matches(FID, fid) for fid in args['replaced_by']),
                    message='replaced_by must be a list of <= 32 valid 16-hex fact IDs')
    elif op == 'fact_unprune':
        fields(args, {'fact_ids', 'reason'}, {'fact_ids', 'reason'})
        require(isinstance(args['fact_ids'], list) and 1 <= len(args['fact_ids']) <= 64
                and all(matches(FID, fid) for fid in args['fact_ids']),
                message='fact_ids must be a list of 1..64 valid 16-hex fact IDs')
        text(args['reason'], MAX_SMALL_TEXT, True)
    elif op == 'fact_list_page':
        fact_page_options(args)
    elif op == 'fact_list':
        fields(args, set())
    elif op == 'local_memory_read':
        fields(args, {'limit', 'offset'})
        if 'limit' in args and args['limit'] is not None:
            require(type(args['limit']) is int and 1 <= args['limit'] <= _memory.MAX_LOCAL_READ_LIMIT)
        if 'offset' in args and args['offset'] is not None:
            require(type(args['offset']) is int and 0 <= args['offset'] <= MAX_SAFE_INTEGER)
    elif op == 'local_memory_search':
        fields(args, {'query', 'limit'}, {'query'})
        text(args['query'], MAX_SMALL_TEXT, nonempty=True)
        if 'limit' in args and args['limit'] is not None:
            require(type(args['limit']) is int and 1 <= args['limit'] <= _memory.MAX_LOCAL_SEARCH_LIMIT)
    elif op == 'local_memory_append':
        fields(args, {'text'}, {'text'})
        text(args['text'], nonempty=True)
    elif op == 'subgoal_list':
        fields(args, {'status'})
        if 'status' in args and args['status'] is not None:
            require(args['status'] in _subgoal.SUBGOAL_STATUS_SET, message='invalid subgoal status')
    elif op == 'subgoal_get':
        fields(args, {'subgoalId'}, {'subgoalId'})
        require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
    elif op == 'subgoal_create':
        fields(args, {'subgoalId', 'title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds'}, {'title'})
        text(args['title'], _subgoal.MAX_SUBGOAL_TITLE_BYTES, nonempty=True)
        if 'subgoalId' in args and args['subgoalId'] is not None:
            require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
        if 'description' in args and args['description'] is not None:
            text(args['description'], _subgoal.MAX_SUBGOAL_DESCRIPTION_BYTES)
        if 'dependsOnFactIds' in args and args['dependsOnFactIds'] is not None:
            dep_facts = args['dependsOnFactIds']
            require(isinstance(dep_facts, list) and len(dep_facts) <= MAX_ITEMS
                    and all(matches(FID, f) for f in dep_facts) and len(dep_facts) == len(set(dep_facts)),
                    message='dependsOnFactIds must be unique 16hex IDs')
        if 'dependsOnSubgoalIds' in args and args['dependsOnSubgoalIds'] is not None:
            dep_sgs = args['dependsOnSubgoalIds']
            require(isinstance(dep_sgs, list) and len(dep_sgs) <= MAX_ITEMS
                    and all(_subgoal.is_valid_subgoal_id(s) for s in dep_sgs) and len(dep_sgs) == len(set(dep_sgs)),
                    message='dependsOnSubgoalIds must be unique sg-* IDs')
    elif op == 'subgoal_update':
        fields(args, {'subgoalId', 'title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds'}, {'subgoalId'})
        require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
        updatable = ('title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds')
        require(any(k in args for k in updatable), message='at least one field to update is required')
        if 'title' in args:
            text(args['title'], _subgoal.MAX_SUBGOAL_TITLE_BYTES, nonempty=True)
        if 'description' in args:
            text(args['description'], _subgoal.MAX_SUBGOAL_DESCRIPTION_BYTES)
        if 'dependsOnFactIds' in args:
            dep_facts = args['dependsOnFactIds']
            require(isinstance(dep_facts, list) and len(dep_facts) <= MAX_ITEMS
                    and all(matches(FID, f) for f in dep_facts) and len(dep_facts) == len(set(dep_facts)),
                    message='dependsOnFactIds must be unique 16hex IDs')
        if 'dependsOnSubgoalIds' in args:
            dep_sgs = args['dependsOnSubgoalIds']
            require(isinstance(dep_sgs, list) and len(dep_sgs) <= MAX_ITEMS
                    and all(_subgoal.is_valid_subgoal_id(s) for s in dep_sgs) and len(dep_sgs) == len(set(dep_sgs)),
                    message='dependsOnSubgoalIds must be unique sg-* IDs')
    elif op == 'subgoal_solve':
        fields(args, {'subgoalId', 'factIds'}, {'subgoalId', 'factIds'})
        require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
        fids = args['factIds']
        require(isinstance(fids, list) and 1 <= len(fids) <= _subgoal.MAX_SOLVED_FACTS
                and all(matches(FID, f) for f in fids) and len(fids) == len(set(fids)),
                message='factIds must be non-empty unique 16hex IDs')
    elif op == 'subgoal_abandon':
        fields(args, {'subgoalId', 'reason'}, {'subgoalId', 'reason'})
        require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
        text(args['reason'], _subgoal.MAX_ABANDONED_REASON_BYTES, nonempty=True)
    elif op == 'subgoal_reopen':
        fields(args, {'subgoalId', 'reason'}, {'subgoalId', 'reason'})
        require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
        text(args['reason'], _subgoal.MAX_REOPEN_REASON_BYTES, nonempty=True)
    elif op == 'subgoal_delegate':
        fields(args, {'subgoalId', 'delegatedProjectId', 'objective'}, {'subgoalId', 'delegatedProjectId'})
        require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
        require(matches(ID, args['delegatedProjectId']), message='invalid delegatedProjectId')
    elif op == 'subgoal_undelegate':
        fields(args, {'subgoalId', 'targetStatus', 'reason'}, {'subgoalId', 'targetStatus', 'reason'})
        require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
        require(args['targetStatus'] in ('active', 'abandoned'), message='targetStatus must be active or abandoned')
        text(args['reason'], _subgoal.MAX_REOPEN_REASON_BYTES, nonempty=True)
    elif op == 'subproject_prepare_seeds':
        fields(args, {'factIds'}, {'factIds'})
        fids = args['factIds']
        require(isinstance(fids, list) and len(fids) <= _subproject.MAX_SEEDS
                and all(matches(FID, f) for f in fids) and len(fids) == len(set(fids)),
                message='factIds must be unique 16hex IDs')
    elif op == 'subproject_mount_seeds':
        fields(args, {'parentProjectId', 'seeds', 'glossary'}, {'parentProjectId', 'seeds'})
        require(matches(ID, args['parentProjectId']), message='invalid parentProjectId')
        require(isinstance(args['seeds'], list) and len(args['seeds']) <= _subproject.MAX_SEEDS,
                message='invalid seeds list')
        if 'glossary' in args and args['glossary'] is not None:
            inherited_glossary(args['glossary'])
    elif op == 'subproject_export_bundle':
        fields(args, {'factIds'}, {'factIds'})
        fids = args['factIds']
        require(isinstance(fids, list) and 1 <= len(fids) <= _subproject.MAX_SELECTED_FACTS
                and all(matches(FID, f) for f in fids) and len(fids) == len(set(fids)),
                message='factIds must be 1..64 unique 16hex IDs')
    elif op == 'subproject_import_bundle':
        fields(
            args,
            {'subgoalId', 'mode', 'childProjectId', 'selectedFactIds', 'reachedSeeds', 'closureFacts', 'bundleSha256'},
            {'subgoalId', 'childProjectId', 'selectedFactIds', 'reachedSeeds', 'closureFacts', 'bundleSha256'},
        )
        require(_subgoal.is_valid_subgoal_id(args['subgoalId']), message='invalid subgoalId')
        if 'mode' in args and args['mode'] is not None:
            require(args['mode'] in ('encapsulated', 'closure'), message='mode must be encapsulated or closure')
        require(matches(ID, args['childProjectId']), message='invalid childProjectId')
        require(matches(SHA, args['bundleSha256']), message='invalid bundleSha256')
    elif op == 'subproject_provenance':
        fields(args, set())
    elif op == 'seed_mount_closure':
        fields(
            args,
            {'sourceProjectId', 'sourceArtifactId', 'sourceContentHash', 'rootFactIds', 'facts', 'glossary'},
            {'sourceProjectId', 'sourceArtifactId', 'sourceContentHash', 'rootFactIds', 'facts'},
        )
        require(matches(ID, args['sourceProjectId']), message='invalid sourceProjectId')
        require(isinstance(args['sourceArtifactId'], str)
                and _subproject._ARTIFACT_ID_RE.fullmatch(args['sourceArtifactId']) is not None,
                message='invalid sourceArtifactId')
        require(matches(SHA, args['sourceContentHash']), message='invalid sourceContentHash')
        roots = args['rootFactIds']
        require(isinstance(roots, list) and 1 <= len(roots) <= _subproject.MAX_CLOSURE_ROOTS
                and all(matches(FID, f) for f in roots) and len(roots) == len(set(roots)),
                message='rootFactIds must be 1..64 unique 16hex IDs')
        require(isinstance(args['facts'], list) and 1 <= len(args['facts']) <= _subproject.MAX_CLOSURE_SEEDS,
                message='facts must be 1..512 items')
        if 'glossary' in args and args['glossary'] is not None:
            inherited_glossary(args['glossary'])
    elif op == 'seed_invalidate':
        fields(args, {'factId', 'reason', 'evidenceSummary'}, {'factId', 'reason'})
        require(matches(FID, args['factId']), message='invalid factId')
        text(args['reason'], _subproject.MAX_INVALIDATION_REASON_BYTES, nonempty=True)
        if 'evidenceSummary' in args and args['evidenceSummary'] is not None:
            text(args['evidenceSummary'], _subproject.MAX_INVALIDATION_REASON_BYTES)
    elif op == 'seed_status':
        fields(args, set())
    elif op == 'proof_fact_evidence':
        fields(args, {'factId'}, {'factId'})
        require(matches(FID, args['factId']), message='invalid factId')
    elif op == 'proof_artifact_extract':
        fields(args, {'rootFactIds', 'artifactKind', 'targetStatement'}, {'rootFactIds', 'artifactKind', 'targetStatement'})
        fids = args['rootFactIds']
        require(isinstance(fids, list) and 1 <= len(fids) <= _proof_artifact.MAX_ROOT_FACTS
                and all(matches(FID, f) for f in fids) and len(fids) == len(set(fids)),
                message='rootFactIds must be 1..64 unique 16hex IDs')
        require(args['artifactKind'] in _proof_artifact.ARTIFACT_KINDS,
                message='artifactKind must be goal_proof or independent_result')
        if not (args['targetStatement'] is None and args['artifactKind'] == 'goal_proof' and len(fids) == 1):
            text(args['targetStatement'], _proof_artifact.MAX_TARGET_STATEMENT_BYTES, nonempty=True)
    elif op == 'proof_artifact_check_validity':
        fields(args, {'closureFactIds', 'factDigests'}, {'closureFactIds'})
        fids = args['closureFactIds']
        require(isinstance(fids, list) and 1 <= len(fids) <= _proof_artifact.MAX_CLOSURE_FACTS
                and all(matches(FID, f) for f in fids) and len(fids) == len(set(fids)),
                message='closureFactIds must be 1..512 unique 16hex IDs')
        if 'factDigests' in args and args['factDigests'] is not None:
            require(isinstance(args['factDigests'], dict)
                    and all(matches(FID, k) and matches(SHA, v) for k, v in args['factDigests'].items()),
                    message='factDigests must map 16hex factIds to 64hex sha256 digests')
    elif op == 'fact_graph_map':
        fields(args, {'include_solved_subgoals', 'mode'})
        if 'include_solved_subgoals' in args and args['include_solved_subgoals'] is not None:
            require(type(args['include_solved_subgoals']) is bool)
    elif op == 'graph_neighbors':
        fields(args, {'anchorId', 'depth', 'view', 'include_folded', 'include_verified'}, {'anchorId'})
        if args.get('view') is not None:
            require(args['view'] in ('all', 'dependencies', 'dependents', 'notes'),
                    message='view must be all, dependencies, dependents or notes')
        require(_subgoal.is_valid_subgoal_id(args['anchorId']) or matches(FID, args['anchorId']),
                message='anchorId must be a valid subgoalId (sg-*) or 16hex fact_id')
        if 'depth' in args and args['depth'] is not None:
            require(type(args['depth']) is int and args['depth'] > 0, message='depth must be a positive integer')
        if 'include_folded' in args and args['include_folded'] is not None:
            require(type(args['include_folded']) is bool)
        if 'include_verified' in args and args['include_verified'] is not None:
            require(type(args['include_verified']) is bool)
    elif op == 'fact_closure' or op == 'fact_prune_preview':
        fields(args, {'fact_ids', 'mode'} if op == 'fact_closure' else {'fact_ids'}, {'fact_ids'})
        fids = args['fact_ids']
        require(isinstance(fids, list) and 1 <= len(fids) <= 64
                and all(matches(FID, f) for f in fids) and len(fids) == len(set(fids)),
                message='fact_ids must be 1..64 unique 16hex IDs')
    elif op == 'fact_diff':
        fields(args, {'left', 'right'}, {'left', 'right'})
        for side in ('left', 'right'):
            fids = args[side]
            require(isinstance(fids, list) and 1 <= len(fids) <= 64
                    and all(matches(FID, f) for f in fids) and len(fids) == len(set(fids)),
                    message=f'{side} must be 1..64 unique 16hex IDs')
    elif op == 'fact_frontier':
        fields(args, {'limit'})
        if 'limit' in args and args['limit'] is not None:
            require(type(args['limit']) is int and 1 <= args['limit'] <= 128,
                    message='limit must be integer 1..128')
    elif op == 'fact_pruned_search':
        fields(args, {'query', 'limit', 'fact_id'})
        if 'fact_id' in args:
            require(matches(FID, args['fact_id']) and set(args) == {'fact_id'},
                    message='supply the full archived fact_id alone')
        if 'query' in args and args['query'] is not None:
            text(args['query'], MAX_SMALL_TEXT)
        if 'limit' in args and args['limit'] is not None:
            require(type(args['limit']) is int and 1 <= args['limit'] <= 50,
                    message='limit must be integer 1..50')
    else:
        raise Rejected('unsupported_operation', 'network retrieval belongs to Node')


_UUID_JOURNAL_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$')
MAX_RETAINED_COMPLETED_JOURNALS = 256


def _prune_completed_journals(control, *, keep=MAX_RETAINED_COMPLETED_JOURNALS):
    """Prune only oldest completed UUID request journals under project flock, keeping the newest `keep`.

    Never removes in-progress ('started') journals, lock files, snapshot directories, or non-UUID files.
    """
    completed = []
    try:
        with os.scandir(os.fspath(control)) as it:
            for entry in it:
                if not _UUID_JOURNAL_RE.fullmatch(entry.name):
                    continue
                target_path = Path(entry.path)
                try:
                    if _win:
                        meta = _win.inspect(target_path, False, missing=True)
                        if meta is None or meta[0] or meta[1] > MAX_JSON:
                            continue
                        raw = read_bytes(target_path)
                        mtime = os.lstat(entry.path).st_mtime_ns
                    else:
                        info = entry.stat(follow_symlinks=False)
                        if not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_nlink != 1:
                            continue
                        if info.st_size > MAX_JSON:
                            continue
                        fd = os.open(entry.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                        with os.fdopen(fd, 'rb') as handle:
                            raw = handle.read(MAX_JSON + 1)
                        mtime = info.st_mtime_ns
                    doc = json.loads(raw.decode('utf-8'))
                except Exception:
                    continue
                if isinstance(doc, dict) and doc.get('state') == 'ended':
                    completed.append((mtime, entry.path))
    except OSError:
        return 0
    if len(completed) <= keep:
        return 0
    completed.sort(key=lambda row: row[0])
    removed = 0
    for _, target in completed[:-keep]:
        try:
            if _win:
                _win.unlink(Path(target))
            else:
                os.unlink(target)
            removed += 1
        except OSError:
            pass
    return removed


def check_control_capacity(control, operation, *, objective_write=False):
    """Under the project flock, stat only managed control files, never follow links.

    Reserve a full bounded working snapshot plus publication/journal temporaries
    before mutation. When approaching capacity, prune only oldest completed UUID
    request journals (retaining the newest 256 for replay); unsettled journals
    and crash-left snapshots are never deleted automatically.
    """
    def posix_entries():
        stack = [os.fspath(control)]
        while stack:
            parent_str = stack.pop()
            with os.scandir(parent_str) as it:
                for entry in it:
                    info = entry.stat(follow_symlinks=False)
                    mode = info.st_mode
                    is_dir = stat.S_ISDIR(mode)
                    require(not stat.S_ISLNK(mode) and
                            (is_dir or stat.S_ISREG(mode) and info.st_nlink == 1),
                            'unsafe_path', 'unsafe control storage entry')
                    if is_dir:
                        stack.append(entry.path)
                    yield entry.path, is_dir, info.st_size

    reserve_bytes = reserve_entries = 0
    if operation in MUTATIONS or objective_write:
        if objective_write or operation.startswith('local_memory_') or operation in SUBGOAL_MUTATIONS:
            reserve_bytes, reserve_entries = 2 * MAX_JSON, 4
        else:
            reserve_bytes = CONTROL_SNAPSHOT_RESERVE_BYTES
            reserve_entries = CONTROL_SNAPSHOT_RESERVE_ENTRIES

    for attempt in range(2):
        total = count = 0
        exceeded_early = None
        for _, directory, size in (_win.walk(control) if _win else posix_entries()):
            count += 1
            if not directory:
                total += size
            if count > MAX_CONTROL_ENTRIES or total > MAX_CONTROL_BYTES:
                exceeded_early = (count, total)
                break
        if exceeded_early is not None:
            if attempt == 0 and _prune_completed_journals(control) > 0:
                continue
            ec, et = exceeded_early
            require(False,
                    'capacity_exceeded', 'managed control storage is full; reconcile without automatic deletion',
                    diagnostic=refusal_diagnostic('control-entries', ec, True, MAX_CONTROL_ENTRIES, 0) if ec > MAX_CONTROL_ENTRIES
                    else refusal_diagnostic('control-bytes', et, True, MAX_CONTROL_BYTES, 0))
        if total + reserve_bytes > MAX_CONTROL_BYTES or count + reserve_entries > MAX_CONTROL_ENTRIES:
            if attempt == 0 and _prune_completed_journals(control) > 0:
                continue
            require(False,
                    'capacity_exceeded', 'insufficient managed control capacity for this operation',
                    diagnostic=refusal_diagnostic('control-bytes', total, False, MAX_CONTROL_BYTES, reserve_bytes) if total + reserve_bytes > MAX_CONTROL_BYTES
                    else refusal_diagnostic('control-entries', count, False, MAX_CONTROL_ENTRIES, reserve_entries))
        return


def local_record(request):
    return {'requestId': request['requestId'], 'author': request['context']['author'],
            'text': request['arguments']['text']}


def check_local_files(private, record=None):
    """Validate both fixed channels before ANY append, including projected size.

    Match upstream json.dumps(..., ensure_ascii=False) + newline. utc_now's
    ISO UTC timestamp has at most 32 ASCII characters; reserve that maximum so
    neither append can exceed MAX_JSON even when both files start near the cap.
    This is a size bound, not a replacement serialization or storage format.
    """
    safe_path(private, directory=True)
    projected = {
        'notes': {'timestamp_utc': '0' * 32, 'channel': 'notes', 'record': record},
        'events': {'timestamp_utc': '0' * 32, 'event_type': 'local_append', 'channel': 'notes'},
    }
    for channel in ('notes', 'events'):
        path = safe_path(private / (channel + '.jsonl'))
        size = len(_read_optional(path)) if _win else len(read_bytes(path)) if path.exists() else 0
        observed, reserve = size, 0
        if record is not None:
            reserve = len((json.dumps(projected[channel], ensure_ascii=False) + '\n').encode('utf-8'))
            size += reserve
        require(size <= MAX_JSON, 'size_limit', 'local memory channel exceeds 1 MiB',
                diagnostic=refusal_diagnostic('other-file-bytes', observed, False, MAX_JSON, reserve))


def _read_optional(path):
    try:
        return read_bytes(path)
    except FileNotFoundError:
        return b''


def _local_windows(private, request):
    def size_check(observed, reserve):
        require(observed + reserve <= MAX_JSON, 'size_limit', 'local memory channel exceeds 1 MiB',
                diagnostic=refusal_diagnostic('other-file-bytes', observed, False, MAX_JSON, reserve))

    op = request['operation']
    args = request['arguments']
    if op == 'local_memory_append':
        # Same record/timestamp ordering and partial-append behavior as LocalMemory.
        for channel, payload in [('notes', {'channel': 'notes', 'record': local_record(request)}),
                                 ('events', {'event_type': 'local_append', 'channel': 'notes'})]:
            line = json.dumps({'timestamp_utc': utc_now(), **payload}, ensure_ascii=False) + '\n'
            _win.append(private / (channel + '.jsonl'), line.encode('utf-8'), size_check)
    check_local_files(private)
    notes = []
    for line in io.StringIO(_read_optional(private / 'notes.jsonl').decode('utf-8'), newline=None):
        try:
            item = json.loads(line.strip())
        except json.JSONDecodeError:
            continue
        if isinstance(item, dict) and isinstance(item.get('record'), dict):
            notes.append(item)
    return _local_results(notes, request)


def _local_results(notes, request):
    args = request['arguments']
    subject = _pages.binding(request)
    if request['operation'] == 'local_memory_search':
        return _memory.search_local_notes(
            notes, args['query'], limit=args.get('limit') or _memory.DEFAULT_LOCAL_SEARCH_LIMIT,
            subject=subject,
        )
    return _memory.paginate_local_notes(
        notes, limit=args.get('limit') or _memory.DEFAULT_LOCAL_READ_LIMIT,
        offset=args.get('offset') or 0, cursor=args.get('cursor'), subject=subject,
    )


def _record_wrong_verification_locally(private, request, result, pins):
    """Persist a bounded copy of a rejected (verdict='wrong') fact_submit into the
    submitting worker's private local_memory. Best-effort on 1 MiB capacity limit."""
    record = _memory.build_wrong_verification_note(request, result)
    safe_path(private, directory=True, create=True)
    if _win:
        pins.enter_context(_win.pinned_directory(private))
    try:
        check_local_files(private, record)
    except Rejected as error:
        if error.code == 'size_limit':
            return
        raise
    if _win:
        def size_check(observed, reserve):
            require(observed + reserve <= MAX_JSON, 'size_limit', 'local memory channel exceeds 1 MiB',
                    diagnostic=refusal_diagnostic('other-file-bytes', observed, False, MAX_JSON, reserve))
        for channel, payload in [('notes', {'channel': 'notes', 'record': record}),
                                 ('events', {'event_type': 'local_append', 'channel': 'notes'})]:
            line = json.dumps({'timestamp_utc': utc_now(), **payload}, ensure_ascii=False) + '\n'
            _win.append(private / (channel + '.jsonl'), line.encode('utf-8'), size_check)
    else:
        LocalMemory(private.parent).append('notes', record)


class _ObservedPath:
    """Read-only view for upstream text readers, never a filesystem path."""
    def __init__(self, files, relative, *, directory=False):
        self.files, self.relative, self.directory = files, relative, directory

    def __truediv__(self, name):
        return _ObservedPath(self.files, self.relative / name)

    def exists(self):
        return self.directory or self.relative in self.files

    def open(self, mode, *, encoding):
        assert mode == 'r' and encoding == 'utf-8'
        return io.StringIO(self.files[self.relative].decode(encoding), newline=None)

    def read_text(self, *, encoding):
        with self.open('r', encoding=encoding) as stream:
            return stream.read()

    def glob(self, pattern):
        assert pattern == '*.md'
        return (p for p in self.files if p.parent == self.relative and p.suffix.lower() == '.md')


def _fact_ids(root, observed):
    if observed is None:
        return FactGraph(root).list()
    return sorted(p.stem for p in _ObservedPath(observed, Path('fact_graph/facts')).glob('*.md'))


def _verify_envelope(verification, digest):
    require(verification is not None, 'verification_required', 'trusted verification envelope required')
    keys = {'candidateDigest', 'predecessorDigests', 'verifierSessionId', 'report'}
    fields(verification, keys, keys)
    require(matches(SHA, verification['candidateDigest']) and verification['candidateDigest'] == digest,
            'digest_mismatch', 'candidate/context digest mismatch')
    require(matches(AUTHOR, verification['verifierSessionId']), message='invalid verifier session ID')
    require(isinstance(verification['predecessorDigests'], dict) and
            all(matches(FID, k) and matches(SHA, v) for k, v in verification['predecessorDigests'].items()))
    report(verification['report'])


def _precheck(statement, proof, digest, predecessors):
    check = run_prechecks(statement, proof)
    return {'candidateDigest': digest, 'predecessorDigests': predecessors,
            'precheck': {'passed': check is None, 'status': check[0] if check else None,
                         'detail': check[1] if check else None}}


def execute(root, private, request, *, _inventory=None):
    op, args, ctx = request['operation'], request['arguments'], request['context']
    verification = request.get('verification')
    scope = validate_refinement_scope(request.get('refinementScope'))
    if scope is not None:
        if op in REFINEMENT_GM_OPS:
            raise Rejected(
                'refinement_memory_isolated',
                'original project global memory is isolated during proof refinement; use branch memory or explicit L4 read-only search',
            )
        if op in REFINEMENT_SUBGOAL_OPS:
            raise Rejected(
                'refinement_subgoal_isolated',
                'original project subgoals are isolated during proof refinement',
            )
    provider = None
    if op in ('prepare_submission', 'fact_submit'):
        if scope is not None:
            _check_refinement_predecessors(root, args.get('predecessors') or [], scope, _inventory=_inventory)
        candidate_id = compute_fact_id(problem_id=ctx['projectId'],
            predecessors=args.get('predecessors') or [],
            glossary_introduces=args.get('glossary_introduces') or {},
            statement=args['statement'], proof=args['proof'])
        revoked_name = Path('fact_graph') / '_revoked' / (candidate_id + '.md')
        revoked = (root / revoked_name).exists() if _inventory is None else revoked_name in _inventory
        require(not revoked,
                'revoked_candidate', 'candidate content ID is revoked; submit corrected content instead')
        digest = hashlib.sha256(encoded({'context': ctx, 'arguments': args})).hexdigest()
        if op == 'fact_submit':
            _verify_envelope(verification, digest)
        try:
            inv_info = _subproject.invalidated_seed_closure(root, inventory=_inventory, read_file_bytes=read_bytes)
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
        if inv_info['affectedFactIds']:
            for pred in (args.get('predecessors') or []):
                if pred in inv_info['affectedFactIds']:
                    raise Rejected('seed_invalidated',
                                   f'predecessor {pred} is or depends on a locally invalidated seed fact')
        try:
            predecessors = snapshot(root, args, _inventory)
        except Rejected as error:
            if op == 'fact_submit' and error.code in ('not_found', 'revoked'):
                raise Rejected('stale_verification', 'predecessor missing or revoked') from error
            raise
        if op == 'fact_submit':
            require(verification['predecessorDigests'] == predecessors,
                    'stale_verification', 'predecessor snapshot changed')
        prepared = _precheck(args['statement'], args['proof'], digest, predecessors)
        if op == 'prepare_submission':
            return prepared
        require(prepared['precheck']['passed'], 'precheck_rejected', prepared['precheck']['detail'])
        # Only the already validated trusted report is injected, never a default
        # accepting provider or a fallback on verifier failure.
        provider = lambda statement, proof: verification['report']
    if op == 'fact_get':
        if scope is not None and args['fact_id'] not in scope['allowed']:
            raise Rejected(
                'fact_out_of_refinement_scope',
                f"fact {args['fact_id']} is outside the active refinement closure; import it explicitly first",
            )
        return fact(root, args['fact_id'], _inventory=_inventory)[0]
    if op == 'fact_digest_batch':
        # Validate just the selected facts from the same budgeted inventory and
        # lock tenure. The result is at most 64 pairs and carries no prose.
        digests = {}
        for fid in args['fact_ids']:
            require(Path('fact_graph/facts') / (fid + '.md') in _inventory, 'not_found', 'fact not found')
            value, digest = fact(root, fid, _inventory=_inventory)
            require(all(matches(FID, pred) for pred in value['predecessors']), 'invalid_fact', 'invalid predecessors')
            digests[fid] = digest
        return {'factDigests': digests}
    if op == 'fact_list':
        ids = _fact_ids(root, _inventory)
        if scope is not None:
            ids = [fid for fid in ids if fid in scope['allowed']]
        return {'facts': [fact(root, fid, _inventory=_inventory)[0] for fid in ids]}
    if op == 'fact_list_page':
        return fact_list_page(
            root, ctx['projectId'], args, _inventory=_inventory,
            allowed_fact_ids=scope['allowed'] if scope is not None else None,
        )
    if op.startswith('local_memory_'):
        if _win:
            return _local_windows(private, request)
        memory = LocalMemory(private.parent)
        if op == 'local_memory_append':
            # Preserve upstream notes + events mirror and partial-append errors.
            # Do not expose LocalMemory.append's absolute-path return value.
            memory.append('notes', local_record(request))
        check_local_files(private)
        notes = memory.read('notes')
        return _local_results(notes, request)
    if op == 'gm_search':
        limit = args.get('limit_per_kind') if args.get('limit_per_kind') is not None else _memory.DEFAULT_GM_SEARCH_LIMIT
        include_folded = bool(args.get('include_folded', False))
        try:
            closed_sgs = frozenset() if include_folded else _subgoal.closed_subgoal_ids(
                root, inventory=_inventory, read_file_bytes=read_bytes,
            )
        except _subgoal.SubgoalError as error:
            raise Rejected(error.code, str(error)) from None
        return _memory.gm_search(
            root, args['query'],
            kinds=args.get('kinds'),
            limit_per_kind=limit,
            include_verified=bool(args.get('include_verified', False)),
            include_folded=include_folded,
            closed_subgoals=closed_sgs,
            inventory=_inventory,
            read_file_bytes=read_bytes,
        )
    if op == 'gm_recent':
        limit = args.get('limit') if args.get('limit') is not None else _memory.DEFAULT_GM_RECENT_LIMIT
        include_folded = bool(args.get('include_folded', False))
        try:
            closed_sgs = frozenset() if include_folded else _subgoal.closed_subgoal_ids(
                root, inventory=_inventory, read_file_bytes=read_bytes,
            )
        except _subgoal.SubgoalError as error:
            raise Rejected(error.code, str(error)) from None
        return _memory.gm_recent(
            root,
            limit=limit,
            kinds=args.get('kinds'),
            author=args.get('author'),
            subgoal=args.get('subgoal'),
            before_id=args.get('before_id'),
            include_verified=bool(args.get('include_verified', False)),
            include_folded=include_folded,
            closed_subgoals=closed_sgs,
            inventory=_inventory,
            read_file_bytes=read_bytes,
        )
    if op == 'gm_get':
        found = _memory.gm_get(root, args['id'], inventory=_inventory, read_file_bytes=read_bytes)
        require(found is not None, 'not_found', 'global memory entry not found')
        return found
    if op == 'fact_search':
        ids = []
        raws = []
        for fid in _fact_ids(root, _inventory):
            if scope is not None and fid not in scope['allowed']:
                continue
            rel = Path('fact_graph') / 'facts' / (fid + '.md')
            rev = Path('fact_graph') / '_revoked' / (fid + '.md')
            if _inventory is not None:
                if rev in _inventory or rel not in _inventory:
                    continue
                raw = _inventory[rel].decode('utf-8')
            else:
                if (root / rev).exists():
                    continue
                raw = read_bytes(root / rel, _reason='shared-fact-bytes').decode('utf-8')
            ids.append(fid)
            raws.append(raw)
        limit = args.get('limit') if args.get('limit') is not None else 10
        return _memory.fact_search(ids, raws, args['query'], limit=limit)
    if op == 'subgoal_list':
        try:
            return _subgoal.list_subgoals(
                root,
                status=args.get('status'),
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _subgoal.SubgoalError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'subgoal_get':
        try:
            found = _subgoal.get_subgoal(
                root,
                args['subgoalId'],
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _subgoal.SubgoalError as error:
            raise Rejected(error.code, str(error)) from None
        require(found is not None, 'not_found', 'subgoal not found')
        result = {'subgoal': found}
        size = len(encoded(result))
        require(size <= _memory.MODEL_TOOL_TEXT_BYTES, 'size_limit',
                'subgoal exceeds 32 KiB tool text limit',
                diagnostic=refusal_diagnostic('response-bytes', size, False, _memory.MODEL_TOOL_TEXT_BYTES, 0))
        return result
    if op == 'fact_graph_map':
        try:
            return _graph_nav.fact_graph_map(
                root,
                mode=args.get('mode') or 'structure',
                include_solved_subgoals=bool(args.get('include_solved_subgoals', False)),
                inventory=_inventory,
                read_file_bytes=read_bytes,
                allowed_fact_ids=scope['allowed'] if scope is not None else None,
                include_subgoals=(scope is None),
            )
        except (_graph_nav.GraphNavError, _subgoal.SubgoalError) as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'graph_neighbors':
        try:
            depth = args['depth'] if args.get('depth') is not None else 1
            return _graph_nav.graph_neighbors(
                root,
                args['anchorId'],
                depth=depth,
                view=args.get('view') or 'all',
                include_folded=bool(args.get('include_folded', False)),
                include_verified=bool(args.get('include_verified', False)),
                inventory=_inventory,
                read_file_bytes=read_bytes,
                allowed_fact_ids=scope['allowed'] if scope is not None else None,
                include_subgoals=(scope is None),
                include_memories=(scope is None),
            )
        except (_graph_nav.GraphNavError, _subgoal.SubgoalError) as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'fact_closure':
        try:
            return _graph_nav.fact_closure(
                root,
                args['fact_ids'],
                mode=args.get('mode') or 'structure',
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _graph_nav.GraphNavError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'fact_diff':
        try:
            return _graph_nav.fact_diff(
                root,
                args['left'],
                args['right'],
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _graph_nav.GraphNavError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'fact_prune_preview':
        try:
            return _graph_nav.fact_prune_preview(
                root,
                args['fact_ids'],
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except (_graph_nav.GraphNavError, _subgoal.SubgoalError) as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'fact_frontier':
        try:
            limit = args['limit'] if args.get('limit') is not None else 64
            return _graph_nav.fact_frontier(
                root,
                limit=limit,
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except (_graph_nav.GraphNavError, _subgoal.SubgoalError) as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'fact_pruned_search':
        try:
            query = args['query'] if args.get('query') is not None else ''
            limit = args['limit'] if args.get('limit') is not None else 10
            return _graph_nav.fact_pruned_search(
                root,
                query,
                fact_id=args.get('fact_id'),
                limit=limit,
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _graph_nav.GraphNavError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'subproject_prepare_seeds':
        try:
            return _subproject.prepare_seeds(
                root,
                parent_project_id=ctx['projectId'],
                fact_ids=args['factIds'],
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'subproject_mount_seeds':
        try:
            return _subproject.mount_seeds(
                root,
                child_project_id=ctx['projectId'],
                parent_project_id=args['parentProjectId'],
                seeds=args['seeds'],
                glossary=args.get('glossary'),
                read_file_bytes=read_bytes,
            )
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'subproject_export_bundle':
        try:
            return _subproject.export_bundle(
                root,
                child_project_id=ctx['projectId'],
                fact_ids=args['factIds'],
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'subproject_import_bundle':
        try:
            return _subproject.import_bundle(
                root,
                parent_project_id=ctx['projectId'],
                subgoal_id=args['subgoalId'],
                mode=args.get('mode') or 'encapsulated',
                child_project_id=args['childProjectId'],
                selected_fact_ids=args['selectedFactIds'],
                reached_seeds=args['reachedSeeds'],
                closure_facts=args['closureFacts'],
                bundle_sha256=args['bundleSha256'],
                read_file_bytes=read_bytes,
            )
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'subproject_provenance':
        try:
            return _subproject.read_provenance(
                root,
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'seed_mount_closure':
        try:
            return _subproject.mount_closure_seeds(
                root,
                project_id=ctx['projectId'],
                source_project_id=args['sourceProjectId'],
                source_artifact_id=args['sourceArtifactId'],
                source_content_hash=args['sourceContentHash'],
                root_fact_ids=args['rootFactIds'],
                facts=args['facts'],
                glossary=args.get('glossary'),
                read_file_bytes=read_bytes,
            )
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'seed_invalidate':
        try:
            return _subproject.invalidate_seed(
                root,
                fact_id=args['factId'],
                reason=args['reason'],
                author=ctx['author'],
                evidence_summary=args.get('evidenceSummary'),
                read_file_bytes=read_bytes,
            )
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'seed_status':
        try:
            return _subproject.seed_status(
                root,
                inventory=_inventory,
                read_file_bytes=read_bytes,
            )
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'proof_fact_evidence':
        try:
            return _proof_artifact.proof_fact_evidence(
                root, project_id=ctx['projectId'], fact_id=args['factId'], read_file_bytes=read_bytes,
            )
        except _proof_artifact.ProofArtifactError as error:
            raise Rejected(error.code, str(error), details=error.details) from None
    if op == 'proof_artifact_extract':
        try:
            return _proof_artifact.extract_closure(
                root,
                project_id=ctx['projectId'],
                root_fact_ids=args['rootFactIds'],
                artifact_kind=args['artifactKind'],
                target_statement=args['targetStatement'],
                read_file_bytes=read_bytes,
            )
        except _proof_artifact.ProofArtifactError as error:
            raise Rejected(error.code, str(error), details=error.details) from None
    if op == 'proof_artifact_check_validity':
        try:
            return _proof_artifact.check_validity(
                root,
                closure_fact_ids=args['closureFactIds'],
                fact_digests=args.get('factDigests'),
                read_file_bytes=read_bytes,
            )
        except _proof_artifact.ProofArtifactError as error:
            raise Rejected(error.code, str(error), details=error.details) from None
    if op == 'fact_revoke':
        try:
            if _subproject.is_seed_fact(root, args['fact_id'], read_file_bytes=read_bytes):
                raise Rejected('seed_readonly', 'cannot revoke read-only mounted seed fact')
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op == 'fact_prune':
        try:
            for fid in args['fact_ids']:
                if _subproject.is_seed_fact(root, fid, read_file_bytes=read_bytes):
                    raise Rejected('seed_readonly', f'cannot prune read-only mounted seed fact: {fid}')
        except _subproject.SubprojectError as error:
            raise Rejected(error.code, str(error)) from None
    if op in ('fact_revoke', 'fact_prune') and (root / _subgoal.SUBGOALS_RELPATH).exists():
        try:
            _subgoal.load_store(root, read_file_bytes=read_bytes)
        except _subgoal.SubgoalError as error:
            raise Rejected(error.code, str(error)) from None
    audit_dir = (root / 'refinement_audit' / scope['branchId']) if (scope is not None and op == 'fact_submit') else None
    service = CoreService(root, author=ctx['author'], role=ctx['role'],
                          problem_id=ctx['projectId'], verifier=provider,
                          verification_audit_dir=audit_dir)
    if op in ('fact_prune', 'fact_unprune'):
        try:
            result = service.call(op, args)
        except ValueError as error:
            msg = str(error)
            prefix = msg.split(':', 1)[0].strip() if ':' in msg else 'invalid_request'
            code = prefix if prefix in (
                'empty_fact_ids', 'unknown_fact', 'invalid_replaced_by',
                'has_active_dependents', 'not_pruned', 'fact_revoked', 'predecessor_revoked', 'missing_predecessor',
            ) else 'invalid_request'
            raise Rejected(code, msg) from None
    else:
        result = service.call(op, args)
    if op == 'fact_revoke':
        try:
            reopened = _subgoal.reopen_for_revoked_facts(
                root,
                result.get('revoked') or (),
                reason=args['reason'],
                author=ctx['author'],
                read_file_bytes=read_bytes,
            )
        except _subgoal.SubgoalError as error:
            raise Rejected(error.code, str(error)) from None
        result = dict(result)
        result['reopenedSubgoals'] = reopened
    if op == 'fact_prune':
        try:
            sg_res = _subgoal.reconcile_for_pruned_facts(
                root,
                result.get('pruned') or (),
                replaced_by=result.get('replaced_by') or (),
                reason=args['reason'],
                author=ctx['author'],
                read_file_bytes=read_bytes,
            )
        except _subgoal.SubgoalError as error:
            raise Rejected(error.code, str(error)) from None
        result = dict(result)
        result['migratedSubgoals'] = sg_res['migratedSubgoals']
        result['foldedSubgoals'] = sg_res['foldedSubgoals']
    if (scope is None and op == 'fact_submit' and result.get('accepted') is True
            and isinstance(result.get('fact_id'), str) and not result.get('write_error')):
        source_id = args.get('source_id')
        if (isinstance(source_id, str) and matches(FID, source_id)
                and _memory.gm_entry_exists(root, source_id, read_file_bytes=read_bytes)):
            GlobalMemory(root).set_status(source_id, 'verified', fact_id=result['fact_id'])
    return result


def _canonical_core_bytes(relative, data, before):
    # Core writes native text in the private snapshot. Undo just that write's
    # newline translation, preserving existing bytes and raw verification digests.
    if data == before:
        return data
    if (relative.parent == Path('fact_graph/_revoked') and relative.suffix == '.md'):
        return data  # revocation moves the original file rather than rewriting it
    if relative.suffix == '.jsonl' and data.startswith(before or b''):
        prefix = before or b''
        return prefix + data[len(prefix):].replace(b'\r\n', b'\n')
    if relative == Path('fact_graph/glossary.json') or (
        relative.parent == Path('fact_graph/facts') and relative.suffix == '.md'
    ):
        return data.replace(b'\r\n', b'\n')
    return data


def _objective_seeds(root, files):
    try:
        return _subproject.load_seeds(root, inventory=files)
    except _subproject.SubprojectError as error:
        raise Rejected(error.code, str(error)) from None


def _objective_memory_search(data_dir, request):
    """Rank this objective's entries only. The App reads the originals by ID."""
    args = request['arguments']
    root = data_dir / 'research' / 'projects' / request['context']['projectId'] / 'objectives' / args['objectiveId']
    entries = {}
    for path in safe_path(root, directory=True).iterdir():
        if not path.name.endswith('.json'):
            continue
        key = path.stem
        require(matches(ID, key), message='invalid memory ID')
        entry = json.loads(read_bytes(path))
        require(isinstance(entry, dict) and entry.get('id') == key and isinstance(entry.get('content'), str)
                and type(entry.get('time')) is int, message='invalid memory entry')
        entries[key] = entry
    ids = sorted(entries, key=lambda key: (-entries[key]['time'], key))
    ranked = _memory.bm25_rank(args['query'], ids, lambda key: entries[key]['content'])
    return _objective.paginate(request, {'results': ranked})


def _objective_result(graph, request):
    op, args, ctx = request['operation'], request['arguments'], request['context']
    if args.get('action') in _objective.WRITES:
        targets = args.get('factIds', [args.get('factId')])
        require(graph.seeds.keys().isdisjoint(targets), 'seed_readonly', 'cannot modify a mounted seed')
    if op == 'fact_get':
        return graph.markdown(args['fact_id'], args.get('proof_id'))
    if op in ('prepare_submission', 'fact_submit'):
        try:
            p, predecessors = graph.candidate(args, ctx)
        except _objective.GraphError as error:
            if op == 'fact_submit' and error.code in ('not_found', 'revoked'):
                raise Rejected('stale_verification', 'target or premise no longer active') from error
            raise
        resolved = {'statement': p['statement'], 'title': p['title']}
        digest = _pages.digest({'context': ctx, 'arguments': {**resolved, **args}})
        prepared = _precheck(p['statement'], p['proof'], digest, predecessors)
        if op == 'prepare_submission':
            return {**prepared, **resolved}
        verification = request.get('verification')
        _verify_envelope(verification, digest)
        require(verification['predecessorDigests'] == predecessors,
                'stale_verification', 'predecessor snapshot changed')
        require(prepared['precheck']['passed'], 'precheck_rejected', prepared['precheck']['detail'])
        return graph.register(p, request)
    if op == 'objective_fact_get':
        result = graph.get(args)
    elif op == 'objective_fact_search':
        result = graph.search(args)
    elif op == 'objective_fact_graph':
        result = graph.graph(args)
    elif op == 'objective_fact_prune':
        result = graph.prune(args, ctx['author'])
    else:
        result = graph.revoke(args, ctx['author'])
    if args.get('action') == 'preview' or args.get('action') in _objective.WRITES:
        return result
    return _objective.paginate(request, result)


def _check_objective_capacity(files, directories):
    for path, data in files.items():
        require(len(data) <= MAX_JSON, 'size_limit', 'file exceeds 1 MiB',
                diagnostic=refusal_diagnostic(shared_file_reason(path), len(data), False, MAX_JSON, 0))
        directories.update(path.parents)
    directories.discard(Path('.'))
    require(not directories.intersection(files), 'unsafe_path', 'file in place of a project directory')
    for reason, observed, limit in (('shared-tree-files', len(files), MAX_TREE_FILES),
                                    ('shared-tree-entries', len(files) + len(directories), MAX_TREE_ENTRIES),
                                    ('shared-tree-bytes', sum(map(len, files.values())), MAX_TREE_BYTES)):
        require(observed <= limit, 'size_limit', 'project storage limit',
                diagnostic=refusal_diagnostic(reason, observed, False, limit, 0))


def _publish_objective(root, before, after):
    # The journal remains unsettled on I/O errors. Roll back even a replacement
    # whose directory fsync failed; never reuse the legacy partial-write path.
    changed = [path for path, data in after.items() if before.get(path) != data]
    changed.extend(before.keys() - after.keys())

    def publish(path, files):
        target = root / path
        if path in files:
            atomic_write(target, files[path], _reason=shared_file_reason(path))
        elif _win:
            if _win.inspect(target, False, missing=True) is not None:
                _win.unlink(target)
        else:
            safe_path(target).unlink(missing_ok=True)

    with ExitStack() as rollback:
        for path in changed:
            rollback.callback(publish, path, before)
            publish(path, after)
        rollback.pop_all()


def dispatch(data_dir, request):
    """Only exported dispatcher. Catch errors into a bounded protocol envelope."""
    rid = request.get('requestId') if isinstance(request, dict) else None
    base = {'schemaVersion': 1, 'requestId': rid if isinstance(rid, str) and len(rid) <= 36 else None}
    started = False
    lock = None
    journal = None
    pins = ExitStack()
    try:
        fields(request, {'schemaVersion', 'requestId', 'operation', 'context', 'arguments', 'verification', 'refinementScope'},
               {'schemaVersion', 'requestId', 'operation', 'context', 'arguments'})
        require(type(request['schemaVersion']) is int and request['schemaVersion'] == 1)
        require(isinstance(rid, str) and str(uuid.UUID(rid)) == rid, message='canonical UUID required')
        require(len(encoded(request)) <= MAX_JSON, 'size_limit', 'request exceeds 1 MiB')
        bounded_request(request)
        refinement_scope = validate_refinement_scope(request.get('refinementScope'))
        ctx = request['context']
        fields(ctx, {'projectId', 'runId', 'role', 'author', 'workerId'}, {'projectId', 'runId', 'role', 'author'})
        private_worker = ctx['role'] == 'worker' and matches(PRIVATE_RESEARCHER, ctx.get('workerId'))
        require(matches(ID, ctx['projectId']) and matches(ID, ctx['runId'])
                and is_fact_author(ctx['author'], allow_roman=private_worker))
        require(ctx['role'] in ('main', 'worker', 'verifier'), 'forbidden', 'invalid role')
        if 'workerId' in ctx:
            require(ctx['role'] == 'worker', 'forbidden', 'workerId is worker-only')
            require(matches(ID, ctx['workerId']), message='invalid workerId')
        op = request['operation']
        require(isinstance(op, str) and isinstance(request['arguments'], dict))
        require('verification' not in request or op == 'fact_submit', message='unexpected verification')
        if refinement_scope is not None:
            if op in REFINEMENT_GM_OPS:
                raise Rejected(
                    'refinement_memory_isolated',
                    'original project global memory is isolated during proof refinement; use branch memory or explicit L4 read-only search',
                )
            if op in REFINEMENT_SUBGOAL_OPS:
                raise Rejected(
                    'refinement_subgoal_isolated',
                    'original project subgoals are isolated during proof refinement',
                )
        validate_operation(op, request['arguments'], ctx['role'],
                           project_worker='workerId' in ctx and refinement_scope is None)
        args = request['arguments']
        objective = op in _objective.OPERATIONS or (op in ('prepare_submission', 'fact_submit') and 'objective_id' in args)
        objective_write = objective and (op == 'fact_submit' or args.get('action') in _objective.WRITES)
        if objective or op == 'fact_get' and 'proof_id' in args:
            require(refinement_scope is None, 'forbidden', 'Objective operation outside refinement scope')
        dashboard = op in ('dashboard_factgraph', 'dashboard_memory')
        digest_batch = op == 'fact_digest_batch'
        worker_context = op == 'worker_context'
        terminal = dashboard and request['arguments'].get('terminal') is True
        if dashboard or digest_batch:
            require(re.fullmatch(r'control-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', ctx['runId']),
                    'forbidden', 'project control binding required')
        raw_data_dir = Path(data_dir)
        require(raw_data_dir.is_absolute() and '..' not in raw_data_dir.parts, 'unsafe_path', 'absolute canonical path required')
        if not _win:
            try:
                root_info = raw_data_dir.lstat()
            except FileNotFoundError:
                raise
            require(not stat.S_ISLNK(root_info.st_mode) and stat.S_ISDIR(root_info.st_mode),
                    'unsafe_path', 'symlink, hardlink or nonregular path')
            raw_data_dir = Path(os.path.realpath(raw_data_dir))
        data_dir = safe_path(raw_data_dir, directory=True)
        # Team exchanges are App records, independent of the shared Fact inventory and lock.
        if op == 'objective_memory_search':
            return {**base, 'ok': True, 'result': _objective_memory_search(data_dir, request)}
        create_project = not (dashboard or worker_context or op == 'proof_fact_evidence')
        project = safe_path(data_dir / 'context' / 'projects' / ctx['projectId'], directory=True, create=create_project)
        if op == 'proof_fact_evidence':
            safe_path(project / 'shared', directory=True)
        control = safe_path(project / 'research' / 'control', directory=True, create=True)
        if _win:
            pins.enter_context(_win.pinned_directory(control))
            lock = _win.open_lock(control / 'project.lock')
        else:
            lock_path = safe_path(control / 'project.lock')
            lock = os.open(lock_path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        deadline = time.monotonic() + 2.0
        while True:
            try:
                lock_project(lock)
                break
            except ProjectLockBusy as error:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise Rejected('busy', 'project is busy') from error
                time.sleep(min(0.05, remaining))
                if time.monotonic() >= deadline:
                    raise Rejected('busy', 'project is busy') from error
        root = safe_path(project / 'shared', directory=True, create=create_project)
        if _win:
            pins.enter_context(_win.pinned_directory(root))
        private = project / 'research' / ctx['runId'] / 'worker' / 'local_memory'
        if 'workerId' in ctx:
            private = project / 'workers' / ctx['workerId'] / 'local_memory'
        fingerprint = hashlib.sha256(encoded(request)).hexdigest()
        if op in MUTATIONS or objective_write:
            journal = control / (rid + '.json')
            exists = _win.inspect(journal, False, missing=True) is not None if _win else journal.exists()
            if exists:
                previous = json.loads(read_bytes(journal))
                require(previous['fingerprint'] == fingerprint, 'request_conflict', 'request ID already used')
                require(previous['state'] == 'ended', 'indeterminate', 'unsettled request; reconcile before retry')
                return previous['response']
        if not worker_context:
            if op in MUTATIONS or objective_write:
                check_control_capacity(control, op, objective_write=objective_write)
            if objective_write:
                directories = set()
                shared_files = inventory(root, _shared=True, _directories=directories)
            else:
                shared_files = inventory(root, _shared=True)
            if op in ('fact_get', 'fact_list', 'fact_list_page', 'fact_revoke', 'fact_prune', 'fact_unprune'):
                proof_facts = {path.parent.name for path in shared_files if path.parent.parent == _objective.PROOFS}
                proof_facts.update(path.stem for path, raw in shared_files.items()
                                   if path.parent == _objective.ROOT / 'facts' and _objective.is_projection(raw))
                if proof_facts:
                    require(op in ('fact_get', 'fact_list', 'fact_list_page'), 'forbidden', 'use proof-aware Objective operations')
                    require(ctx['role'] != 'verifier', 'forbidden', 'Verifier cannot read Objective proofs')
                if op == 'fact_get' and refinement_scope is None:
                    objective = 'proof_id' in args or args['fact_id'] in proof_facts
                    if objective:
                        require(ctx['role'] == 'main' or 'workerId' in ctx, 'forbidden', 'bound project role required')
            if objective:
                graph = _objective.ObjectiveGraph(shared_files, ctx['projectId'], _objective_seeds(root, shared_files))
                result = _objective_result(graph, request)
                if objective_write:
                    _check_objective_capacity(graph.files, directories)
                    require(len(encoded({'state': 'ended', 'fingerprint': fingerprint, 'response': {
                        **base, 'ok': True, 'result': result}})) <= MAX_JSON, 'size_limit', 'result exceeds journal limit')
        if op.startswith('local_memory_'):
            safe_path(private, directory=True, create=True)
            if _win:
                pins.enter_context(_win.pinned_directory(private))
            inventory(private)
            check_local_files(private, local_record(request) if op == 'local_memory_append' else None)
        subgoal_payload = None
        if op in SUBGOAL_MUTATIONS:
            if op == 'subgoal_solve':
                try:
                    inv_info = _subproject.invalidated_seed_closure(root, inventory=shared_files)
                except _subproject.SubprojectError as error:
                    raise Rejected(error.code, str(error)) from None
                if inv_info['affectedFactIds']:
                    for fid in request['arguments'].get('factIds') or ():
                        if fid in inv_info['affectedFactIds']:
                            raise Rejected('seed_invalidated',
                                           f'fact {fid} is or depends on a locally invalidated seed fact')
            def _verify_active_fact(fid):
                revoked_rel = Path('fact_graph') / '_revoked' / (fid + '.md')
                require(revoked_rel not in shared_files, 'revoked', 'fact is revoked')
                fact_rel = Path('fact_graph') / 'facts' / (fid + '.md')
                require(fact_rel in shared_files, 'not_found', 'fact not found')
                fact(root, fid, _inventory=shared_files)
            try:
                next_bytes, subgoal_result = _subgoal.prepare_mutation(
                    op,
                    root,
                    author=ctx['author'],
                    args=request['arguments'],
                    inventory=shared_files,
                    verify_active_fact=_verify_active_fact,
                    read_file_bytes=read_bytes,
                )
            except _subgoal.SubgoalError as error:
                raise Rejected(error.code, str(error)) from None
            require(len(next_bytes) <= MAX_JSON, 'size_limit', 'file exceeds 1 MiB',
                    diagnostic=refusal_diagnostic('shared-other-file-bytes', len(next_bytes), False, MAX_JSON, 0))
            old_bytes = shared_files.get(_subgoal.SUBGOALS_RELPATH)
            new_files = len(shared_files) + (0 if old_bytes is not None else 1)
            require(new_files <= MAX_TREE_FILES, 'size_limit', 'project storage limit',
                    diagnostic=refusal_diagnostic('shared-tree-files', new_files, False, MAX_TREE_FILES, 0))
            new_total = (sum(len(v) for v in shared_files.values())
                         - (len(old_bytes) if old_bytes is not None else 0)
                         + len(next_bytes))
            require(new_total <= MAX_TREE_BYTES, 'size_limit', 'project storage limit',
                    diagnostic=refusal_diagnostic('shared-tree-bytes', new_total, False, MAX_TREE_BYTES, 0))
            subgoal_payload = (next_bytes, subgoal_result)
        if journal is not None:
            atomic_write(journal, encoded({'state': 'started', 'fingerprint': fingerprint}))
            started = True
        if objective:
            if objective_write:
                _publish_objective(root, shared_files, graph.files)
        elif subgoal_payload is not None:
            atomic_write(root / _subgoal.SUBGOALS_RELPATH, subgoal_payload[0], _reason='shared-other-file-bytes')
            result = subgoal_payload[1]
        elif op in MUTATIONS and not op.startswith('local_memory_'):
            before = shared_files
            core_returned = False
            prepublication_refusal = None
            with tempfile.TemporaryDirectory(prefix='core-', dir=control) as temporary:
                working = Path(temporary)
                created_dirs = set()
                for relative, data in before.items():
                    _stage_snapshot_file(working, relative, data, created_dirs, _reason=shared_file_reason(relative))
                try:
                    with _win.pinned_directory(working) if _win else nullcontext():
                        result = execute(working, private, request)
                    core_returned = True
                finally:
                    # Core errors still publish valid partial writes. Only this
                    # exact inventory refusal after normal return proves that
                    # no shared publication has even been attempted.
                    try:
                        after = (inventory(working, _shared=True, _windows_before=before) if _win
                                 else inventory(working, _shared=True))
                    except Rejected as error:
                        if not core_returned or error.code != 'size_limit':
                            raise
                        prepublication_refusal = error
                    else:
                        for relative, data in after.items():
                            if before.get(relative) != data:
                                atomic_write(root / relative, data, _reason=shared_file_reason(relative))
                        for relative in before.keys() - after.keys():
                            if _win:
                                _win.unlink(root / relative)
                            else:
                                safe_path(root / relative).unlink()
            if prepublication_refusal is not None:
                # Cleanup above and this failure journal must both complete
                # under the original lock. Any failure keeps the outer started
                # classification, including a post-replace directory fsync error.
                response = {**base, 'ok': False, 'error': {
                    'code': prepublication_refusal.code,
                    'message': str(prepublication_refusal)[:4096]}}
                if prepublication_refusal.diagnostic is not None:
                    response['diagnostic'] = prepublication_refusal.diagnostic
                response_bytes = len(encoded(response))
                require(response_bytes <= MAX_JSON, 'size_limit', 'result exceeds 1 MiB; not truncated',
                        diagnostic=refusal_diagnostic('response-bytes', response_bytes, False, MAX_JSON, 0))
                atomic_write(journal, encoded({'state': 'ended', 'fingerprint': fingerprint, 'response': response}))
                return response
            if op == 'fact_submit' and result.get('accepted') is False and result.get('verdict') == 'wrong':
                _record_wrong_verification_locally(private, request, result, pins)
        elif op == 'dashboard_factgraph':
            fg_args = ({key: value for key, value in request['arguments'].items() if key != 'terminal'}
                       if terminal else request['arguments'])
            result = _dashboard_factgraph(root, ctx['projectId'], shared_files, fg_args)
        elif op == 'dashboard_memory':
            from .dashboard_memory import build_dashboard_memory
            selection = request['arguments']
            if terminal:
                selection = {key: value for key, value in selection.items() if key != 'terminal'}
            result = {'projectId': ctx['projectId'], 'data': build_dashboard_memory(
                ctx['projectId'], shared_files, selection, updated_at=time.time())}
        elif worker_context:
            from .worker_context import read_worker_context
            result = read_worker_context(root, request['arguments'])
        else:
            result = execute(root, private, request, _inventory=shared_files)
        if op in _pages.GROUPS:
            result = _pages.paginate(request, result, shared_files)
        if terminal:
            # Use the same in-memory bytes as the selected result, before unlocking.
            from .dashboard_memory import inventory_revision
            result['inventoryRevision'] = inventory_revision(ctx['projectId'], shared_files)
        response = {**base, 'ok': True, 'result': result}
        if op == 'fact_submit' and result.get('accepted') is True and result.get('fact_id') is None and 'write_error' in result:
            # Core may already have written the fact before glossary/trace work.
            # Preserve its exact result, but never settle/replay this as success.
            response.update(ok=False, error={'code': 'fact_write_failed',
                'mutationState': 'indeterminate', 'message': str(result['write_error'])[:4096]})
            response_bytes = len(encoded(response))
            require(response_bytes <= MAX_JSON, 'size_limit', 'result exceeds 1 MiB; not truncated',
                    diagnostic=refusal_diagnostic('response-bytes', response_bytes, False, MAX_JSON, 0))
            return response
        response_bytes = len(encoded(response))
        require(response_bytes <= MAX_JSON, 'size_limit', 'result exceeds 1 MiB; not truncated',
                diagnostic=refusal_diagnostic('response-bytes', response_bytes, False, MAX_JSON, 0))
        if started:
            atomic_write(journal, encoded({'state': 'ended', 'fingerprint': fingerprint, 'response': response}))
        return response
    except Exception as error:
        context_read = isinstance(request, dict) and request.get('operation') == 'worker_context'
        if isinstance(error, _objective.GraphError):
            error = Rejected(error.code, str(error), details=error.details)
        if isinstance(error, _pages.InvalidPosition):
            error = Rejected('invalid_cursor', str(error))
        if _win and isinstance(error, _win.UnsafePath):
            error = Rejected('unsafe_path', 'unsafe worker context path' if context_read else str(error))
        code = (error.code if isinstance(error, Rejected)
                else 'io_error' if isinstance(error, (OSError, json.JSONDecodeError, UnicodeDecodeError))
                else 'invalid_request' if isinstance(error, (ValueError, TypeError))
                else 'internal_error')
        # A failed precondition cannot have mutated Core, but an exception after
        # start is conservatively unsettled (including publication/trace errors).
        # Do not carry OS paths or malformed file details into read DTOs.
        message = str(error)[:4096]
        if not isinstance(error, Rejected):
            if context_read:
                message = 'worker context read failed'
            elif isinstance(request, dict) and request.get('operation') == 'proof_fact_evidence':
                message = 'fact evidence read failed'
            elif isinstance(request, dict) and request.get('operation') == 'dashboard_memory':
                message = 'shared dashboard observation failed'
            elif isinstance(request, dict) and request.get('operation') == 'objective_memory_search':
                message = 'objective memory read failed'
        error_payload = {'code': code, 'message': message}
        if isinstance(error, Rejected) and isinstance(error.details, dict):
            error_payload['details'] = error.details
        response = {**base, 'ok': False, 'error': error_payload}
        if started:
            response['error']['mutationState'] = 'indeterminate'
        elif code == 'capacity_exceeded':
            response['error']['indeterminate'] = False
        diagnostic = error.diagnostic if isinstance(error, Rejected) else None
        if code in ('fact_page_changed', 'invalid_cursor') and request.get('operation') == 'fact_list_page':
            diagnostic = refusal_diagnostic('fact-page-changed' if code == 'fact_page_changed' else 'invalid-cursor')
        if diagnostic is not None:
            response['diagnostic'] = diagnostic
        return response
    finally:
        try:
            if lock is not None:
                os.close(lock)
        finally:
            pins.close()
