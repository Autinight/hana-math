"""Synthetic classified reports through the real submission and dashboard boundaries."""
import copy
from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine import research
from hana_math_engine.core.global_memory import GlobalMemory


class VerificationReasonTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name).resolve()
        self.shared = self.data / 'context/projects/project-a/shared'
        self.candidate = {'statement': 'Opaque fixture statement',
                          'proof': 'Synthetic fixture proof with several distinct opaque payload tokens only.'}
        prepared = self.call('prepare_submission', self.candidate)['result']
        self.binding = {key: prepared[key] for key in ('candidateDigest', 'predecessorDigests')}
        self.binding['verifierSessionId'] = 'fixture-verifier'

    def call(self, op, args=None, worker='worker-1', **extra):
        context = {'projectId': 'project-a', 'runId': 'run-a', 'role': 'worker', 'workerId': worker, 'author': worker}
        if op == 'dashboard_memory':
            context = {'projectId': 'project-a', 'runId': f'control-{uuid.uuid4()}', 'role': 'main', 'author': 'fixture'}
        return research.dispatch(self.data, {'schemaVersion': 1, 'requestId': str(uuid.uuid4()),
            'operation': op, 'context': context, 'arguments': copy.deepcopy(args or {}), **extra})

    def submit(self, body, **overrides):
        report = {'verification_report': copy.deepcopy(body), 'verdict': 'wrong', 'repair_hints': 'Review each item.', **overrides}
        return self.call('fact_submit', self.candidate, verification={**self.binding, 'report': report})

    def test_mixed_and_unclassified_entries_survive_without_becoming_facts(self):
        body = {'summary': 'Fixture review', 'critical_errors': [
            {'location': 'A', 'issue': 'Sign mismatch', 'reason': 'incorrect'}], 'gaps': [
            {'location': 'B', 'issue': 'Missing derivation', 'reason': 'incomplete'},
            {'location': 'C', 'issue': '  无法查阅原文\n§2.3  ', 'reason': 'unresolved'},
            {'location': 'D', 'issue': 'Unresolved by wording only'}]}
        result = self.submit(body)
        self.assertTrue(result['ok'], result)
        self.assertFalse(result['result']['accepted'])
        self.assertEqual(result['result']['verification_report'], body)
        audit = GlobalMemory(self.shared).read('verification')[0]
        self.assertIsNone(audit['fact_id'])
        self.assertEqual(audit['verification_report'], body)
        projected = self.call('dashboard_memory', {'view': 'channel', 'kind': 'verification'})
        self.assertEqual(projected['result']['data']['entries'][0]['verification_report'], body)
        note = self.call('local_memory_read')['result']['entries'][0]['text']
        for item in body['critical_errors'] + body['gaps']:
            self.assertIn(item['issue'].strip(), note)
            if 'reason' in item:
                self.assertIn(item['reason'], note)
        self.assertIn('[gap] D: Unresolved by wording only', note)
        self.assertEqual(self.call('local_memory_read', worker='worker-2')['result']['entries'], [])
        self.assertEqual(self.call('gm_get', {'id': audit['id']})['error']['code'], 'not_found')

    def test_each_reason_blocks_registration_including_unresolved_alone(self):
        for reason in ('unresolved', 'incomplete', 'incorrect'):
            with self.subTest(reason=reason):
                body = {'summary': '', 'critical_errors': [], 'gaps': [
                    {'location': 'S', 'issue': 'Review required', 'reason': reason}]}
                result = self.submit(body)
                self.assertTrue(result['ok'], result)
                self.assertFalse(result['result']['accepted'])
                self.assertEqual(result['result']['verdict'], 'wrong')
                self.assertEqual(self.call('fact_list')['result']['facts'], [])
                if reason == 'unresolved':
                    note = self.call('local_memory_read')['result']['entries'][0]['text']
                    self.assertIn('unresolved', note)
                    self.assertIn('not a refutation', note)
                    self.assertNotRegex(note.lower(), r'incorrect|counterexample|disproved')

    def test_reason_cannot_replace_verdict_or_issue_or_represent_runtime_failure(self):
        item = {'location': 'p', 'issue': 'Source inaccessible', 'reason': 'unresolved'}
        body = {'summary': '', 'critical_errors': [], 'gaps': [item]}
        for overrides in ({'verdict': 'unresolved'}, {'verdict': 'correct', 'repair_hints': ''},
                          {'reason': 'unresolved'}, {'repair_hints': ''}):
            self.assertFalse(self.submit(body, **overrides)['ok'])
        self.assertFalse(self.submit({**body, 'reason': 'unresolved'})['ok'])
        for invalid in ('wrong', 'timeout', 'error', 'Unresolved', '', [], {}):
            self.assertFalse(self.submit({**body, 'gaps': [{**item, 'reason': invalid}]})['ok'])
        self.assertFalse(self.submit({**body, 'gaps': [{'location': 'p', 'reason': 'unresolved'}]})['ok'])
        self.assertEqual(GlobalMemory(self.shared).read('verification'), [])
        self.assertEqual(self.call('local_memory_read')['result']['entries'], [])
