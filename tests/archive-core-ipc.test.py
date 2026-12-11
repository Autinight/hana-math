"""Synthetic fixtures only; never invoke the CLI against the installed Hana data."""

import io
from contextlib import redirect_stdout
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import uuid


spec = importlib.util.spec_from_file_location('archive_core_ipc',
    Path(__file__).resolve().parents[1] / 'scripts' / 'archive-core-ipc.py')
ipc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ipc)


@unittest.skipUnless(sys.platform == 'darwin', 'macOS IPC archive')
class ArchiveTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.base = self.home / 'app-data' / 'hana-math' / 'research'
        self.root = self.base / 'core-calls'
        self.archive = self.base / 'core-calls-archive'
        self.root.mkdir(parents=True)
        (self.home / 'extensions').mkdir()
        self.set_enabled(False)
        # Isolate process identity from unrelated live Hana instances. lsof and rename remain real.
        ps = patch.object(ipc.subprocess, 'check_output', return_value='1 /sbin/launchd\n')
        ps.start()
        self.addCleanup(ps.stop)
        self.log = io.StringIO()
        stdout = redirect_stdout(self.log)
        stdout.__enter__()
        self.addCleanup(stdout.__exit__, None, None, None)

    def set_enabled(self, enabled):
        (self.home / 'extensions' / 'installs.json').write_text(json.dumps({'schemaVersion': 1,
            'records': [{'ref': 'app:hana-math', 'kind': 'app', 'id': 'hana-math',
                         'location': str(self.home / 'apps' / 'hana-math'), 'hostEnabled': enabled}]}))

    def call(self, *, marker_only=False):
        path = self.root / str(uuid.uuid4())
        path.mkdir(mode=0o700)
        for name, data in {'.complete': b'', 'request.json': b'{}', 'result.json': b'{"ok":true}'}.items():
            if not marker_only or name == '.complete':
                (path / name).write_bytes(data)
                (path / name).chmod(0o600)
        return path

    def run_maintenance(self, action, **kwargs):
        ipc.maintain(self.base, action=action, limit=20, now=lambda: time.time() + ipc.MIN_AGE + 60,
                     quiet=lambda paths: ipc.require_quiet(self.home, paths), **kwargs)

    def test_dry_run_apply_restore_with_real_macos_rename_and_lsof(self):
        complete, pending = self.call(), self.call(marker_only=True)
        old_inode = complete.stat().st_ino
        self.run_maintenance('dry-run')
        self.assertIn('would select 1', self.log.getvalue())
        self.assertFalse(self.archive.exists())
        self.run_maintenance('apply')
        batch, = self.archive.iterdir()
        self.assertFalse(complete.exists())
        self.assertTrue(pending.exists())
        self.assertEqual((batch / complete.name).stat().st_ino, old_inode)
        self.run_maintenance('restore', batch_id=batch.name)
        self.run_maintenance('restore', batch_id=batch.name)
        self.assertEqual(complete.stat().st_ino, old_inode)
        self.assertEqual((complete / 'result.json').read_bytes(), b'{"ok":true}')
        self.assertEqual(set(batch.iterdir()), {batch / ipc.PLAN})

    def test_mixed_tree_leaves_reuse_slots_and_unfinished_json_in_place(self):
        eligible = self.call()
        untouched = []
        for names in [ipc.FRAME_SIZES, {'state.frame': 101, 'request.frame': 0},
                      {'request.json': 2}, {'request.json': 2, '.complete': 0}]:
            path = self.root / str(uuid.uuid4())
            path.mkdir(mode=0o700)
            for name, size in names.items():
                file = path / name
                file.touch(mode=0o600)
                os.truncate(file, size)
            untouched.append(path)
        self.run_maintenance('dry-run')
        self.assertIn('would select 1', self.log.getvalue())
        self.run_maintenance('apply')
        batch, = self.archive.iterdir()
        self.assertEqual(set(self.root.iterdir()), set(untouched))
        self.assertEqual(set(batch.iterdir()), {batch / eligible.name, batch / ipc.PLAN})
        # A symlink using a recognized frame name still invalidates the whole scan.
        (untouched[0] / 'result.frame').unlink()
        (untouched[0] / 'result.frame').symlink_to('request.frame')
        with self.assertRaisesRegex(ipc.Refusal, 'Unsafe IPC file'):
            self.run_maintenance('dry-run')

    def test_interrupted_apply_can_roll_back_without_overwriting_conflict(self):
        for _ in range(2):
            self.call()
        names = {p.name for p in self.root.iterdir()}
        moves = []

        def interrupt(src, name, dst):
            if moves:
                raise OSError('synthetic interruption')
            ipc.rename_exclusive(src, name, dst)
            moves.append(name)

        with self.assertRaisesRegex(OSError, 'synthetic interruption'):
            self.run_maintenance('apply', rename=interrupt)
        batch, = self.archive.iterdir()
        self.assertTrue((batch / ipc.PLAN).is_file())
        self.assertEqual(len(moves), 1)
        conflict = self.root / moves[0]
        conflict.mkdir(mode=0o700)
        with self.assertRaisesRegex(ipc.Refusal, 'Both copies present'):
            self.run_maintenance('restore', batch_id=batch.name)
        self.assertTrue((batch / moves[0]).is_dir())
        conflict.rmdir()
        self.run_maintenance('restore', batch_id=batch.name)
        self.assertEqual({p.name for p in self.root.iterdir()}, names)

    def test_refuses_enabled_app_and_possible_running_app(self):
        self.call()
        self.set_enabled(True)
        with self.assertRaisesRegex(ipc.Refusal, 'host-level Extensions toggle'):
            self.run_maintenance('apply')
        self.set_enabled(False)
        app = self.home / 'apps' / 'hana-math'
        for command in (f'node {app}/index.js', 'node /host/app-host-entry.js',
                        'python3 -I -S -B /elsewhere/research_read_frame.py'):
            with self.subTest(command=command), patch.object(ipc.subprocess, 'check_output',
                    return_value=f'1 {command}\n'):
                with self.assertRaisesRegex(ipc.Refusal, 'App/Core process'):
                    self.run_maintenance('apply')
        self.assertFalse(self.archive.exists())

    def test_refuses_open_handle_from_another_process(self):
        path = self.call() / 'request.json'
        code = 'import sys,time; f=open(sys.argv[1]); print("ready",flush=True); time.sleep(10)'
        with subprocess.Popen([sys.executable, '-c', code, str(path.relative_to(self.home))],
                              cwd=self.home, stdout=subprocess.PIPE, text=True) as child:
            try:
                self.assertEqual(child.stdout.readline().strip(), 'ready')
                with self.assertRaisesRegex(ipc.Refusal, 'Open handles or lsof'):
                    ipc.require_quiet(self.home, (self.root,))
            finally:
                child.terminate()
        self.assertFalse(self.archive.exists())

    def test_refuses_unknown_files_and_symlinks_even_in_dry_run(self):
        complete = self.call()
        unexpected = complete / 'unknown.txt'
        unexpected.touch()
        with self.assertRaisesRegex(ipc.Refusal, 'Unknown or mixed-layout file'):
            self.run_maintenance('dry-run')
        unexpected.unlink()
        (complete / 'result.json').unlink()
        (complete / 'result.json').symlink_to('request.json')
        with self.assertRaisesRegex(ipc.Refusal, 'Unsafe IPC file'):
            self.run_maintenance('dry-run')
        self.assertFalse(self.archive.exists())


if __name__ == '__main__':
    unittest.main()
