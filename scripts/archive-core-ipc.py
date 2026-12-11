#!/usr/bin/env python3
"""Offline macOS maintenance for Hana Math's retained Core IPC exchanges."""

import argparse
from contextlib import contextmanager, ExitStack
import ctypes
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
import uuid


CALL = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
BATCH = re.compile(r'[0-9a-f]{32}')
FILES = {'.complete', 'request.json', 'result.json'}
FRAME_SIZES = {'state.frame': 101, 'request.frame': 1024 ** 2, 'result.frame': 1024 ** 2}
PLAN = 'MOVE-PLAN.json'
MAX_BATCH = 16384
MAX_JSON = 16 * 1024 ** 2
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
MIN_AGE = 72 * 3600


class Refusal(RuntimeError):
    pass


def need(ok, message):
    if not ok:
        raise Refusal(message)


@contextmanager
def open_dir(name, parent=None, *, owned=True, private=False):
    fd = os.open(name, DIR_FLAGS, dir_fd=parent)
    try:
        s = os.fstat(fd)
        if owned:
            need(s.st_uid == os.geteuid() and not s.st_mode & 0o7022,
                 f'Unsafe directory owner or mode: {name}')
        if private:
            need(stat.S_IMODE(s.st_mode) == 0o700, f'Expected a private directory: {name}')
        yield fd
    finally:
        os.close(fd)


@contextmanager
def open_absolute(path):
    # Refuse symlinks in any component, not just the leaf. Never canonicalize away an alias.
    need(path.is_absolute() and path.anchor == '/' and '..' not in path.parts, 'Unsafe absolute path')
    with ExitStack() as stack:
        fd = stack.enter_context(open_dir('/', owned=False))
        for component in path.parts[1:]:
            child = stack.enter_context(open_dir(component, fd, owned=False))
            s = os.fstat(child)
            need(s.st_uid in (0, os.geteuid()) and (not s.st_mode & 0o022 or
                 (s.st_uid == 0 and s.st_mode & stat.S_ISVTX)), f'Unsafe path component: {component}')
            fd = child
        need(os.fstat(fd).st_uid == os.geteuid(), 'Expected directory owned by the current user')
        yield fd


def at(fd, name):
    try:
        return os.stat(name, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return None


def directory_id(s):
    return [s.st_dev, s.st_ino]


def identity(s):
    return directory_id(s) + [s.st_uid, s.st_mode, s.st_size, s.st_mtime_ns,
                             s.st_ctime_ns, s.st_nlink]


def private_file(s):
    return s is not None and stat.S_ISREG(s.st_mode) and not s.st_mode & 0o7022 and \
        s.st_uid == os.geteuid() and s.st_nlink == 1


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        need(key not in result, 'Repeated JSON key')
        result[key] = value
    return result


def read_json(parent, name, *, sync=False):
    start = at(parent, name)
    need(private_file(start) and start.st_size <= MAX_JSON, f'Unsafe or oversized {name}')
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, 'rb') as stream:
        need(identity(os.fstat(fd)) == identity(start), f'{name} changed before reading')
        raw = stream.read(MAX_JSON + 1)
        end = at(parent, name)
        need(len(raw) <= MAX_JSON and end is not None and identity(end) == identity(start)
             and identity(os.fstat(fd)) == identity(start), f'{name} changed during reading')
        if sync:
            os.fsync(fd)
    return json.loads(raw, object_pairs_hook=unique_keys)


def require_disabled(home):
    # Read-only check of the schema-v1 device install record written by the supported
    # host-level Extensions toggle. Per-agent off, on-demand idle and missing are not proof.
    with open_absolute(home / 'extensions') as parent:
        doc = read_json(parent, 'installs.json')
    need(isinstance(doc, dict) and type(doc.get('schemaVersion')) is int and doc['schemaVersion'] == 1
         and isinstance(doc.get('records'), list), 'Unsupported Hana extension install record schema')
    records = [r for r in doc['records'] if isinstance(r, dict) and (r.get('ref') == 'app:hana-math'
               or (r.get('kind'), r.get('id')) == ('app', 'hana-math'))]
    need(len(records) == 1, 'Cannot identify a unique installed Hana Math App')
    record = records[0]
    need((record.get('ref'), record.get('kind'), record.get('id')) == ('app:hana-math', 'app', 'hana-math')
         and record.get('location') == str(home / 'apps' / 'hana-math') and record.get('hostEnabled') is False,
         'Put Hana Math to sleep using the host-level Extensions toggle first')


def require_no_processes(home):
    output = subprocess.check_output(['/bin/ps', '-ww', '-axo', 'pid=,command='], text=True, timeout=15)
    need(bool(output.strip()), 'Empty process snapshot')
    app = str(home / 'apps' / 'hana-math')
    data = str(home / 'app-data' / 'hana-math')
    for line in output.splitlines():
        parts = line.split(None, 1)
        need(len(parts) == 2 and parts[0].isdigit(), 'Unrecognized process snapshot')
        pid, command = parts
        if int(pid) == os.getpid():
            continue
        app_host = re.search(r'\bapp-host-entry(?:\.[\w-]+)?\.(?:js|mjs)\b', command)
        if (any(token in command for token in (app, data)) or
                re.search(r'\b(?:research_entry|research_read_frame|research_read_windows_slot|core_entry)\.py\b', command)
                or (app_host and ('hana-math' in command or '--allow-fs-write=' not in command))):
            # A host child without the expected scoped launch flags cannot be attributed safely.
            raise Refusal(f'Possible Hana Math App/Core process still running: PID {pid}')


def require_quiet(home, paths):
    require_disabled(home)
    require_no_processes(home)
    for path in paths:
        result = subprocess.run(['/usr/sbin/lsof', '-nP', '-a', '-p', f'^{os.getpid()}',
                                 '+D', str(path), '-Fpn'], text=True, capture_output=True, timeout=30)
        need(result.returncode == 1 and not (result.stdout.strip() or result.stderr.strip()),
             f'Open handles or lsof could not prove absence: {path.name}')
    require_no_processes(home)
    require_disabled(home)


def exchange(parent, name, device, cutoff=None):
    """Check every entry, including in unfinished calls; only complete triples are movable."""
    need(CALL.fullmatch(name), f'Unknown IPC entry: {name}')
    with open_dir(name, parent, private=True) as fd:
        s = os.fstat(fd)
        need(s.st_dev == device, f'IPC directory on another volume: {name}')
        names = set(os.listdir(fd))
        framed = bool(names & FRAME_SIZES.keys())
        need(names <= (FRAME_SIZES.keys() if framed else FILES), f'Unknown or mixed-layout file in IPC directory: {name}')
        evidence = {}
        old = cutoff is None or max(s.st_mtime, s.st_birthtime, s.st_ctime) < cutoff
        for entry in sorted(names):
            f = at(fd, entry)
            need(private_file(f) and stat.S_IMODE(f.st_mode) == 0o600 and f.st_dev == device,
                 f'Unsafe IPC file: {name}/{entry}')
            need(entry != '.complete' or f.st_size == 0, f'Invalid IPC completion marker: {name}')
            # Interrupted slot creation can leave a short frame. Never move or adopt any frame.
            need(not framed or f.st_size <= FRAME_SIZES[entry], f'Oversized IPC frame: {name}/{entry}')
            old = old and (cutoff is None or max(f.st_mtime, f.st_birthtime, f.st_ctime) < cutoff)
            evidence[entry] = identity(f)
        need(identity(os.fstat(fd)) == identity(s), f'IPC directory changed during scan: {name}')
        # Directory ctime changes on rename. Children are not renamed; retain their full identities.
        directory = directory_id(s) + [s.st_uid, s.st_mode, s.st_size, s.st_mtime_ns, s.st_nlink]
        return [directory, evidence] if not framed and names == FILES and old else None


def rename_exclusive(source, name, destination):
    # Darwin renameatx_np(RENAME_EXCL): an empty colliding directory is not overwritten either.
    rename = ctypes.CDLL(None, use_errno=True).renameatx_np
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    name_bytes = os.fsencode(name)
    if rename(source, name_bytes, destination, name_bytes, 0x00000004) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), name)


def move(source, destination, name, expected, device, rename, cutoff=None):
    need(at(destination, name) is None, f'Destination conflict: {name}')
    need(exchange(source, name, device, cutoff) == expected, f'IPC identity changed: {name}')
    rename(source, name, destination)
    os.fsync(destination)
    os.fsync(source)
    need(at(source, name) is None and exchange(destination, name, device) == expected,
         f'IPC identity changed across rename: {name}')


def write_plan(fd, base, root, batch, rows):
    doc = {'schemaVersion': 1, 'base': str(base), 'root': directory_id(os.fstat(root)),
           'batch': directory_id(os.fstat(batch)), 'directories': rows}
    plan = os.open(PLAN, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
    with os.fdopen(plan, 'w', encoding='utf-8') as stream:
        json.dump(doc, stream, separators=(',', ':'))
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())
    os.fsync(fd)


def valid_identity(values, length):
    return isinstance(values, list) and len(values) == length and all(type(v) is int for v in values)


def restore_rows(base, root, batch, device):
    doc = read_json(batch, PLAN, sync=True)
    need(isinstance(doc, dict) and set(doc) == {'schemaVersion', 'base', 'root', 'batch', 'directories'}
         and type(doc['schemaVersion']) is int and doc['schemaVersion'] == 1 and doc['base'] == str(base)
         and doc['root'] == directory_id(os.fstat(root)) and doc['batch'] == directory_id(os.fstat(batch)),
         'Move plan does not identify this IPC root and archive batch')
    rows = doc['directories']
    need(isinstance(rows, dict) and 0 < len(rows) <= MAX_BATCH, 'Invalid move plan rows')
    need(set(os.listdir(batch)) <= rows.keys() | {PLAN}, 'Unknown entry in archive batch')
    pending = {}
    for name, evidence in rows.items():
        need(CALL.fullmatch(name) and isinstance(evidence, list) and len(evidence) == 2
             and valid_identity(evidence[0], 7) and isinstance(evidence[1], dict)
             and evidence[1].keys() == FILES and all(valid_identity(v, 8) for v in evidence[1].values()),
             'Invalid exchange evidence in move plan')
        live, archived = at(root, name), at(batch, name)
        need((live is None) != (archived is None), f'Both copies present or both missing: {name}')
        need(exchange(root if archived is None else batch, name, device) == evidence,
             f'IPC identity differs from move plan: {name}')
        if archived is not None:
            pending[name] = evidence
    return pending


def maintain(base, *, action, limit, batch_id=None, quiet, rename=rename_exclusive, now=time.time):
    """Test-only dependency seam; the CLI always uses the fixed production paths and checks."""
    need(0 < limit <= MAX_BATCH and action in {'dry-run', 'apply', 'restore'}, 'Invalid maintenance options')
    need(action != 'restore' or (batch_id is not None and BATCH.fullmatch(batch_id)), 'Invalid batch ID')
    root_path, archive_path = base / 'core-calls', base / 'core-calls-archive'
    cutoff = now() - MIN_AGE
    with open_absolute(base) as parent, ExitStack() as stack:
        fcntl.flock(parent, fcntl.LOCK_EX | fcntl.LOCK_NB)
        root = stack.enter_context(open_dir(root_path.name, parent))
        device, _ = directory_id(os.fstat(root))
        need(device == os.fstat(parent).st_dev, 'IPC root is on a different volume')
        archive = batch = None
        if at(parent, archive_path.name) is not None:
            archive = stack.enter_context(open_dir(archive_path.name, parent, private=True))
            need(os.fstat(archive).st_dev == device, 'Archive is on a different volume')
        if action == 'restore':
            need(archive is not None, 'Archive not found')
            batch = stack.enter_context(open_dir(batch_id, archive, private=True))
            need(os.fstat(batch).st_dev == device, 'Batch is on a different volume')

        def verify_quiet(paths):
            quiet(paths)
            with open_absolute(base) as check:
                need(directory_id(os.fstat(check)) == directory_id(os.fstat(parent)), 'Research root changed')
            for fd, container, name in [(root, parent, root_path.name), (archive, parent, archive_path.name),
                                        (batch, archive, batch_id)]:
                if fd is not None:
                    current = at(container, name)
                    need(current is not None and stat.S_ISDIR(current.st_mode)
                         and directory_id(current) == directory_id(os.fstat(fd)), f'Directory changed: {name}')

        candidates = []
        for name in sorted(os.listdir(root)):
            evidence = exchange(root, name, device, cutoff)
            if evidence is not None:
                candidates.append((evidence[0][5], name, evidence))
        rows = {name: evidence for _, name, evidence in sorted(candidates)[:limit]}
        if action == 'dry-run':
            print(f'Dry run: {len(candidates)} old completed candidates; would select {len(rows)}. '
                  'Quiescence not checked; nothing written.')
            return

        if action == 'restore':
            paths = (root_path, archive_path / batch_id)
            verify_quiet(paths)
            pending = restore_rows(base, root, batch, device)
            os.fsync(batch)
            os.fsync(archive)
            os.fsync(parent)
            print(f'Restore {batch_id}: {len(pending)} exchanges pending', flush=True)
            verify_quiet(paths)
            for name, evidence in pending.items():
                move(batch, root, name, evidence, device, rename)
            verify_quiet(paths)
            print(f'Restored {len(pending)} exchanges; move plan retained')
            return

        paths = (root_path,) if archive is None else (root_path, archive_path)
        verify_quiet(paths)
        if not rows:
            print('No eligible exchanges; nothing written.')
            return
        if archive is None:
            os.mkdir(archive_path.name, 0o700, dir_fd=parent)
            os.fsync(parent)
            archive = stack.enter_context(open_dir(archive_path.name, parent, private=True))
            need(os.fstat(archive).st_dev == device, 'Archive is on a different volume')
        batch_id = uuid.uuid4().hex
        os.mkdir(batch_id, 0o700, dir_fd=archive)
        batch = stack.enter_context(open_dir(batch_id, archive, private=True))
        need(os.fstat(batch).st_dev == device, 'Batch is on a different volume')
        write_plan(batch, base, root, batch, rows)
        os.fsync(archive)
        os.fsync(parent)
        print(f'Move plan persisted for {len(rows)} exchanges; restore with --restore {batch_id}', flush=True)
        paths = (root_path, archive_path / batch_id)
        verify_quiet(paths)
        for name, evidence in rows.items():
            move(root, batch, name, evidence, device, rename, cutoff)
        verify_quiet(paths)
        print(f'Archived {len(rows)} exchanges; no deletions')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument('--apply', action='store_true', help='archive the oldest eligible exchanges')
    actions.add_argument('--restore', metavar='BATCH', help='restore or roll back a batch using its move plan')
    parser.add_argument('--limit', type=int, help='maximum exchanges per dry-run/apply (default: 1500)')
    args = parser.parse_args()
    if args.restore is not None and args.limit is not None:
        parser.error('--limit does not apply to --restore')
    need(sys.platform == 'darwin' and os.geteuid() != 0 and os.getuid() == os.geteuid(),
         'Run as the owning user on macOS, without sudo')
    # Ignore HOME and HANA_HOME overrides: no production option accepts arbitrary paths.
    import pwd
    home = Path(pwd.getpwuid(os.getuid()).pw_dir) / '.hanako'
    maintain(home / 'app-data' / 'hana-math' / 'research',
             action='apply' if args.apply else 'restore' if args.restore is not None else 'dry-run',
             limit=args.limit if args.limit is not None else 1500, batch_id=args.restore,
             quiet=lambda paths: require_quiet(home, paths))


if __name__ == '__main__':
    try:
        main()
    except (Refusal, OSError, ValueError, subprocess.SubprocessError, KeyboardInterrupt) as exc:
        sys.exit(f'Archive maintenance stopped: {exc}. Do not discard any move plan; keep the App asleep.')
