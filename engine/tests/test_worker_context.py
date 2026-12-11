import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

from hana_math_engine.core.global_memory import GlobalMemory
from hana_math_engine import research, worker_context
from hana_math_engine.project_lock import lock_project


class WorkerContextTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.data = Path(directory.name).resolve()
        for project in ('own-project', 'other-project'):
            root = self.shared(project)
            (root / 'global_memory').mkdir(parents=True)
            (root / 'fact_graph').mkdir()
        self.root = self.shared()
        self.guidance = self.root / 'global_memory/master_guidance.jsonl'
        self.glossary = self.root / 'fact_graph/glossary.json'

    def shared(self, project='own-project'):
        return self.data / 'context/projects' / project / 'shared'

    def call(self, section, *, project='own-project', role='worker', **args):
        return research.dispatch(self.data, {'schemaVersion': 1, 'requestId': str(uuid.uuid4()),
            'operation': 'worker_context',
            'context': {'role': role, 'projectId': project, 'runId': 'synthetic-run', 'author': 'fixture'},
            'arguments': {'section': section, **args}})

    def result(self, section, **kwargs):
        actual = self.call(section, **kwargs)
        self.assertTrue(actual['ok'], actual)
        return actual['result']

    def refusal(self, code, section, **kwargs):
        actual = self.call(section, **kwargs)
        self.assertFalse(actual['ok'], actual)
        self.assertEqual(actual['error']['code'], code, actual)
        self.assertNotIn('result', actual)
        self.assertNotIn(str(self.data), json.dumps(actual))
        return actual

    def test_guidance_uses_last_append_not_timestamp_or_relevance_and_is_project_local(self):
        self.assertEqual(self.result('guidance'), {'section': 'guidance', 'entry': None})
        own = GlobalMemory(self.root)
        other = GlobalMemory(self.shared('other-project'))
        with patch('hana_math_engine.core.global_memory.utc_now', side_effect=['2040-01-01T00:00:00Z', '2030-01-01T00:00:00Z']):
            first = own.append('master_guidance', 'earlier with later timestamp', 'old evidence', 'fixture')
            latest = own.append('master_guidance', 'current full guidance\nα', '', 'main-role',
                                unknown={'path': str(self.data), 'project': 'other-project'})
        other.append('master_guidance', 'only the other project', '', 'fixture')
        own.append('dead_end', 'not guidance', '', 'fixture')
        own.set_status(first, 'open')
        self.assertEqual(self.result('guidance'), {'section': 'guidance', 'entry': {'id': latest,
            'kind': 'master_guidance', 'timestamp_utc': '2030-01-01T00:00:00Z', 'author': 'main-role',
            'claim': 'current full guidance\nα', 'evidence': ''}})
        self.assertEqual(self.result('guidance', project='other-project')['entry']['claim'], 'only the other project')

    def test_glossary_keeps_project_and_packaged_aliases_separate_and_does_not_scan(self):
        self.glossary.write_text(json.dumps({'R': 'Project-specific R', 'k': 'Only this project'}), encoding='utf-8')
        other = self.shared('other-project') / 'fact_graph/glossary.json'
        other.write_text('{"R":"Other project R","k":"Other project k"}', encoding='utf-8')
        with patch.object(research, 'inventory', side_effect=AssertionError('whole project scan')), \
                patch.object(research, 'check_control_capacity', side_effect=AssertionError('whole control scan')):
            self.assertEqual(self.result('glossary', symbol='R'), {'section': 'glossary', 'symbol': 'R',
                'project': 'Project-specific R', 'global': 'The field of real numbers.'})
            self.assertEqual(self.result('glossary', project='other-project', symbol='R')['project'], 'Other project R')
            self.assertEqual(self.result('glossary', symbol='reals')['global'], 'The field of real numbers.')
            self.assertEqual(self.result('glossary', symbol='k')['project'], 'Only this project')
            self.assertEqual(self.result('glossary', symbol='𝑥' * 128), {'section': 'glossary', 'symbol': '𝑥' * 128,
                'project': None, 'global': None})
        self.assertEqual(self.glossary.read_text(encoding='utf-8'), '{"R": "Project-specific R", "k": "Only this project"}')
        self.assertEqual([file.name for file in (self.root.parent / 'research/control').iterdir()], ['project.lock'])

    def test_damaged_latest_record_fails_but_old_damage_and_other_channels_are_isolated(self):
        self.guidance.write_bytes(b'\xff historical fixture\n')
        GlobalMemory(self.root).append('master_guidance', 'new valid', '', 'fixture')
        self.assertEqual(self.result('guidance')['entry']['claim'], 'new valid')
        saved = self.guidance.read_bytes()
        for tail in (b'{broken', b'{"claim":""}\n', b'\xff\n', b'\n', b'{"claim":"a","claim":"b"}\n'):
            with self.subTest(tail=tail):
                self.guidance.write_bytes(saved + tail)
                self.refusal('invalid_worker_context', 'guidance')
                self.assertIsNone(self.result('glossary', symbol='not-present')['project'])
        self.guidance.write_bytes(b'x' * (research.MAX_JSON + 1))
        refusal = self.refusal('size_limit', 'guidance')
        self.assertEqual(refusal['diagnostic']['limit'], research.MAX_JSON)
        self.assertIsNone(self.result('glossary', symbol='not-present')['project'])

    def test_damaged_glossaries_are_errors_not_missing_symbols(self):
        self.assertIsNone(self.result('glossary', symbol='not-present')['project'])
        for raw in (b'', b'[]', b'{"something":false}', b'{"k":"a","k":"duplicate"}', b'{"k":"\\ud800"}'):
            with self.subTest(raw=raw):
                self.glossary.write_bytes(raw)
                self.refusal('invalid_worker_context', 'glossary', symbol='not-present')
                self.assertIsNone(self.result('guidance')['entry'])
        self.glossary.write_bytes(b'x' * (research.MAX_JSON + 1))
        self.refusal('size_limit', 'glossary', symbol='R')
        self.glossary.unlink()
        catalog = self.data / 'synthetic-global.json'
        with patch.object(worker_context, '_GLOBAL', catalog):
            self.refusal('io_error', 'glossary', symbol='R')
            catalog.write_text('{"version":1,"terms":{"R":{"definition":"fixture","aliases":[3]}}}', encoding='utf-8')
            self.refusal('invalid_worker_context', 'glossary', symbol='R')
            catalog.write_text('{"version":1,"terms":{}}', encoding='utf-8')
            self.refusal('invalid_worker_context', 'glossary', symbol='R')
        self.glossary.parent.rmdir()
        self.refusal('io_error', 'glossary', symbol='R')

    def test_only_exact_worker_arguments_and_no_creation_of_unknown_project(self):
        for role in ('main', 'verifier'):
            self.refusal('forbidden', 'guidance', role=role)
        self.refusal('invalid_request', 'guidance', symbol='R')
        self.refusal('invalid_request', 'glossary', projectId='other-project', symbol='R')
        self.refusal('invalid_request', 'assignment')  # confirmed workspace is read by Node, not Core
        self.refusal('invalid_request', 'glossary')
        for symbol in (None, '', '   ', 'x\x1f', '𝑥' * 129):
            self.refusal('invalid_request', 'glossary', symbol=symbol)
        self.refusal('io_error', 'guidance', project='unknown-project')
        self.assertFalse(self.shared('unknown-project').parent.exists())

    @unittest.skipIf(os.name == 'nt', 'fixture lock descriptor is POSIX; uses existing Core Windows IO in production')
    def test_lock_contention_refuses_without_delivering_and_link_is_rejected(self):
        project = self.root.parent
        lock_file = project / 'research/control/project.lock'
        lock_file.parent.mkdir(parents=True)
        fd = os.open(lock_file, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            lock_project(fd)
            self.refusal('busy', 'guidance')
        finally:
            os.close(fd)
        secret = self.shared('other-project') / 'global_memory/master_guidance.jsonl'
        GlobalMemory(self.shared('other-project')).append('master_guidance', 'private fixture', '', 'fixture')
        self.guidance.symlink_to(secret)
        self.refusal('unsafe_path', 'guidance')
        self.guidance.unlink()
        os.link(secret, self.guidance)
        self.refusal('unsafe_path', 'guidance')


if __name__ == '__main__':
    unittest.main()
