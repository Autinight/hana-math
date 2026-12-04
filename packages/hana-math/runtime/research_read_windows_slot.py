"""Host-managed Windows read child. Never create, resize, delete or adopt a slot.

The bridge starts only the exact prepared generation, with a verified exclusive
Host App-data tenure. LockFileEx excludes other children on the original control
file throughout consumption, engine dispatch and publication. The parent does
not acquire LockFileEx; it relies on the tenure and verified Host terminal GET
before using its own pinned descriptions again. Unsupported identities refuse.
"""
from contextlib import ExitStack
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import re
import struct
import sys
import uuid

FRAME = 1 << 20
HEAD = struct.Struct('>8sBQ16sI32s')
STATE = HEAD.size + 32
MAGIC = b'HMRFRM01'
FILES = ('state.frame', 'request.frame', 'result.frame')
OPS = frozenset(('fact_get', 'fact_list_page', 'dashboard_factgraph', 'dashboard_memory'))


class Refusal(Exception):
    pass


def need(value, code):
    if not value:
        raise Refusal(code)


def nonce(text):
    value = uuid.UUID(text)
    need(str(value) == text and value.version == 4, 'ARGUMENTS')
    return value


def state(phase, generation, request_id, body):
    header = HEAD.pack(MAGIC, phase, generation, request_id, len(body), sha256(body).digest())
    return header + sha256(header).digest()


def read(fd, size):
    os.lseek(fd, 0, os.SEEK_SET)
    body = bytearray()
    while len(body) < size:
        data = os.read(fd, size - len(body))
        need(data, 'SHORT_READ')
        body.extend(data)
    return bytes(body)


def write(fd, body):
    os.lseek(fd, 0, os.SEEK_SET)
    view = memoryview(body)
    while view:
        count = os.write(fd, view)
        need(count > 0, 'SHORT_WRITE')
        view = view[count:]
    os.fsync(fd)


def strict(pairs):
    value = {}
    for k, v in pairs:
        need(k not in value, 'REQUEST_SHAPE')
        value[k] = v
    return value


def run(args):
    need(sys.platform == 'win32' and struct.calcsize('P') == 8 and sys.version_info[:3] == (3, 12, 14)
         and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode, 'RUNTIME')
    need(len(args) == 9 and re.fullmatch(r'[1-9][0-9]{0,15}', args[0]), 'ARGUMENTS')
    generation, request_id = int(args[0]), nonce(args[1])
    need(generation <= (1 << 53) - 1 and all(re.fullmatch(r'(?:0|[1-9][0-9]{0,19}):[1-9][0-9]{0,19}', i) for i in args[2:]), 'ARGUMENTS')
    ids = [tuple(map(int, i.split(':'))) for i in args[2:]]
    need(all(all(x < 1 << 64 for x in pair) for pair in ids), 'ARGUMENTS')
    directory = Path.cwd()
    need(directory.parent.name == 'core-calls' and directory.parent.parent.name == 'research'
         and nonce(directory.name) != request_id, 'SLOT_PATH')
    data = directory.parents[2]
    source = Path(__file__).absolute().parent.parent / 'engine' / 'src'
    # Must be the fixed immutable Host-supplied package, never supplied in argv.
    sys.path.insert(0, str(source))
    from hana_math_engine import windows_io as win
    from hana_math_engine.project_lock import lock_project, ProjectLockBusy
    import msvcrt

    def inspect(handle, expected, is_dir, size=None):
        full, _, size_found = win._inspect(handle, is_dir)
        legacy = win._FileInfo()
        win._check(win._info(handle, win.C.byref(legacy)))
        index = (legacy.index_hi << 32) | legacy.index_lo
        # Require a provable mapping from Node's bigint dev/ino to the real ID.
        # No lossy numeric conversion or identity fallback on other filesystems.
        need((legacy.volume, index) == expected and full[0] == legacy.volume
             and int.from_bytes(full[1], 'little') == index and index != 0, 'IDENTITY')
        need(size is None or size_found == size, 'FRAME_LENGTH')
        return full

    with ExitStack() as scoped:
        # Pin all ancestors using the existing Win no-reparse/no-delete API.
        name = scoped.enter_context(win.pinned_directory(directory))
        folders = [name.rsplit('\\', i)[0] if i else name for i in (3, 2, 1, 0)]
        snapshots = []
        for p, expected in zip(folders, ids[:4], strict=True):
            fd = win._open(p, win._ATTR, win._SHARE_READ)
            scoped.callback(win._close_checked, fd)
            snapshots.append((p, inspect(fd, expected, True), True))

        handles, fds = [], []
        for i, (leaf, size) in enumerate(zip(FILES, (STATE, FRAME, FRAME), strict=True)):
            p = name.rstrip('\\') + '\\' + leaf
            writable = i != 1
            handle = win._open(p, win._READ | (win._WRITE if writable else 0), win._SHARE_READ | win._SHARE_WRITE)
            try:
                full = inspect(handle, ids[4+i], False, size)
                win._verify_name(p, full, False)
                fd = msvcrt.open_osfhandle(handle, (os.O_RDWR if writable else os.O_RDONLY) | os.O_BINARY | os.O_NOINHERIT)
            except BaseException:
                win._close_checked(handle)
                raise
            scoped.callback(os.close, fd)
            handles.append(handle); fds.append(fd); snapshots.append((p, full, False))
            if i == 0:
                try:
                    lock_project(fd)
                except ProjectLockBusy:
                    raise Refusal('LOCK_BUSY') from None

        def verify():
            need(set(os.listdir(name)) == set(FILES), 'SLOT_CONTENTS')
            for p, full, is_dir in snapshots:
                win._verify_name(p, full, is_dir)
            for i, (handle, size) in enumerate(zip(handles, (STATE, FRAME, FRAME), strict=True)):
                need(inspect(handle, ids[4+i], False, size) == snapshots[4+i][1], 'IDENTITY')

        control, req, result = fds
        verify()
        original = read(control, STATE)
        _, _, _, _, length, _ = HEAD.unpack_from(original)
        need(0 < length <= FRAME, 'STATE_INVALID')
        frame = read(req, FRAME)
        body = frame[:length]
        need(not any(frame[length:]) and original == state(1, generation, request_id.bytes, body), 'STATE_MISMATCH')
        request = json.loads(body.decode('utf-8'), object_pairs_hook=strict)
        need(isinstance(request, dict) and type(request.get('schemaVersion')) is int and request['schemaVersion'] == 1
             and set(request) == {'schemaVersion','requestId','operation','context','arguments'} and request['requestId'] == str(request_id)
             and isinstance(request['operation'], str) and request['operation'] in OPS and isinstance(request['arguments'], dict)
             and isinstance(request['context'], dict) and request['context'].get('role') == 'main', 'READ_ONLY')
        project = request['context'].get('projectId')
        need(isinstance(project, str) and re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}', project), 'PROJECT')
        lane = 'dashboard' if request['operation'].startswith('dashboard_') else 'fact'
        slot_id = uuid.UUID(bytes=sha256(f'hana-math-win-read-slot\0{lane}\0{project}'.encode()).digest()[:16], version=4)
        need(str(slot_id) == directory.name, 'PROJECT')
        from hana_math_engine import research
        need(Path(research.__file__).resolve() == (source / 'hana_math_engine/research.py').resolve(), 'PACKAGE')
        verify(); need(read(control, STATE) == original, 'STATE_MISMATCH')
        consumed = state(2, generation, request_id.bytes, body)
        write(control, consumed)
        response = research.dispatch(data, request)
        need(isinstance(response, dict) and response.get('schemaVersion') == 1 and response.get('requestId') == str(request_id)
             and type(response.get('ok')) is bool, 'RESPONSE_IDENTITY')
        encoded = research.encoded(response)
        need(0 < len(encoded) <= FRAME, 'RESPONSE_LENGTH')
        verify(); need(read(control, STATE) == consumed, 'STATE_MISMATCH')
        write(result, encoded.ljust(FRAME, b'\0'))
        verify(); need(read(control, STATE) == consumed, 'STATE_MISMATCH')
        write(control, state(3, generation, request_id.bytes, encoded))
        verify()


def main():
    try:
        run(sys.argv[1:])
    except Refusal as exc:
        print(f'WINDOWS_MANAGED_READ_REFUSED:{exc}', file=sys.stderr)
        return 1
    except Exception:
        print('WINDOWS_MANAGED_READ_FAILED', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
