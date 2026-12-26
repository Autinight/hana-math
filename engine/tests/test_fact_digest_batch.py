"""Project-control digest tests over synthetic canonical files, never a live ledger."""
import hashlib
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

from hana_math_engine import research as r


class FactDigestBatchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name).resolve()
        self.project = self.data / 'context/projects/fixture'
        self.facts = self.project / 'shared/fact_graph/facts'
        self.ids = [f'{i:016x}' for i in range(1, 65)]
        self.run_id = 'control-00000000-0000-4000-8000-000000000001'

    def call(self, args=None, *, op='fact_digest_batch', role='main', run_id=None):
        return r.dispatch(self.data, {'schemaVersion': 1, 'requestId': str(uuid.uuid4()),
            'operation': op, 'context': {'projectId': 'fixture', 'runId': run_id or self.run_id,
                'role': role, 'author': 'fixture'}, 'arguments': args if args is not None else {'fact_ids': self.ids}})

    def seed(self, fid, raw=None):
        self.facts.mkdir(parents=True, exist_ok=True)
        if raw is None:
            raw = f'---\nfact_id: {fid}\npredecessors: []\n---\n## proof\n合成 fixture "α"\r\n'.encode()
        (self.facts / f'{fid}.md').write_bytes(raw)
        return hashlib.sha256(raw).hexdigest()

    @unittest.skipIf(sys.platform == 'win32', 'new Project digest read deliberately unavailable on Windows')
    def test_selected_fact_hashes_are_exact_and_use_one_locked_shared_inventory(self):
        import fcntl

        expected = {fid: self.seed(fid) for fid in self.ids}
        self.seed('f' * 16, b'\xff invalid unselected body')
        selected = self.ids[::-1]
        original = r.fact
        seen = []

        def selected_under_lock(root, fid, *, _inventory):
            seen.append(fid)
            with (self.project / 'research/control/project.lock').open('rb') as lock:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return original(root, fid, _inventory=_inventory)

        with patch.object(r, 'inventory', wraps=r.inventory) as inventory, patch.object(r, 'fact', selected_under_lock):
            response = self.call({'fact_ids': selected})
        self.assertTrue(response['ok'], response)
        self.assertEqual(response['result'], {'factDigests': expected})
        self.assertEqual(seen, selected)
        inventory.assert_called_once_with(self.project / 'shared', _shared=True, _directories=None)
        self.assertLess(len(r.encoded(response)), 6000)
        for fid in [self.ids[0], self.ids[-1]]:
            detail = self.call({'fact_id': fid}, op='fact_get')['result']
            self.assertEqual(expected[fid], hashlib.sha256(detail['markdown'].encode()).hexdigest())

    @unittest.skipIf(sys.platform == 'win32', 'new Project digest read deliberately unavailable on Windows')
    def test_any_selected_failure_refuses_whole_batch(self):
        a, b = self.ids[:2]
        self.seed(a)
        args = {'fact_ids': [a, b]}
        cases = [('not_found', None), ('invalid_request', b'\xff'),
                 ('invalid_fact', f'---\nfact_id: {a}\n'.encode()),
                 ('invalid_fact', f'---\nfact_id: {b}\npredecessors: [bad]\n---\n'.encode())]
        for code, contents in cases:
            with self.subTest(code=code):
                if contents is not None:
                    self.seed(b, contents)
                failed = self.call(args)
                self.assertEqual(failed['error']['code'], code)
                self.assertNotIn('result', failed)
        self.seed(b)
        revoked = self.facts.parent / '_revoked'
        revoked.mkdir()
        (revoked / f'{b}.md').write_bytes(b'revoked fixture')
        self.assertEqual(self.call(args)['error']['code'], 'revoked')

    @unittest.skipIf(sys.platform == 'win32', 'new Project digest read deliberately unavailable on Windows')
    def test_bad_inputs_refused_before_creating_the_project(self):
        a, b = self.ids[:2]
        for args in ({}, {'fact_ids': []}, {'fact_ids': [a]}, {'fact_ids': [a, a]}, {'fact_ids': 'bad'},
                     {'fact_ids': [a, 'f' * 16 + '\n']}, {'fact_ids': [a, 2]}, {'fact_ids': [a, b], 'path': 'outside'},
                     {'fact_ids': self.ids + ['f' * 16]}):
            with self.subTest(args=args):
                self.assertEqual(self.call(args)['error']['code'], 'invalid_request')
        for role, run in [('worker', self.run_id), ('verifier', self.run_id), ('main', 'ordinary-run')]:
            self.assertEqual(self.call({'fact_ids': [a, b]}, role=role, run_id=run)['error']['code'], 'forbidden')
        self.assertFalse(self.project.exists())

    def test_windows_dispatch_refuses_before_filesystem_access(self):
        class UnsafePath(OSError):
            pass

        with patch.object(r, '_win', SimpleNamespace(UnsafePath=UnsafePath)):
            self.assertEqual(self.call({'fact_ids': self.ids[:2]})['error']['code'], 'forbidden')
        self.assertFalse(self.project.exists())
