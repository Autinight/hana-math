"""Read historical subgoal records and reconcile them on Fact revocation."""
from __future__ import annotations

import copy
from pathlib import Path
import tempfile
import unittest
import uuid

from legacy_subgoals import goal, write_subgoals
from hana_math_engine import research as r
from hana_math_engine import subgoal as sg

CORRECT_REPORT = {
    'verification_report': {'summary': 'synthetic pass', 'critical_errors': [], 'gaps': []},
    'verdict': 'correct',
    'repair_hints': '',
}


class HistoricalSubgoalTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name).resolve()
        self.shared = self.data / 'context/projects/project-a/shared'
        self.shared.mkdir(parents=True)

    def request(self, op, args=None, *, role='main', run='run-a', worker=None):
        context = {'projectId': 'project-a', 'runId': run, 'role': role, 'author': worker or role}
        if worker:
            context['workerId'] = worker
        return {'schemaVersion': 1, 'requestId': str(uuid.uuid4()), 'operation': op,
                'context': context, 'arguments': args or {}}

    def call(self, op, args=None, **kw):
        return r.dispatch(self.data, self.request(op, args, **kw))

    def submit_fact(self, label: str, *, predecessors=None, worker='worker-1') -> str:
        cand = {
            'statement': f'Synthetic statement {label}',
            'proof': f'Synthetic proof fixture body for {label} with distinct tokens.',
        }
        if predecessors:
            cand['predecessors'] = list(predecessors)
        req = self.request('fact_submit', cand, role='worker', worker=worker)
        prep = copy.deepcopy(req)
        prep['operation'] = 'prepare_submission'
        prep['requestId'] = str(uuid.uuid4())
        receipt = r.dispatch(self.data, prep)
        self.assertTrue(receipt['ok'], receipt)
        req['verification'] = {
            'candidateDigest': receipt['result']['candidateDigest'],
            'predecessorDigests': receipt['result']['predecessorDigests'],
            'verifierSessionId': 'fixture-verifier',
            'report': copy.deepcopy(CORRECT_REPORT),
        }
        res = r.dispatch(self.data, req)
        self.assertTrue(res['ok'], res)
        self.assertTrue(res['result']['accepted'], res)
        return res['result']['fact_id']

    def test_legacy_project_without_subgoals_json(self):
        fid = self.submit_fact('legacy-1')
        self.assertFalse((self.shared / 'subgoals.json').exists())

        listed = self.call('subgoal_list', role='worker', worker='worker-1')
        self.assertTrue(listed['ok'], listed)
        self.assertEqual(listed['result'], {
            'subgoals': [],
            'counts': {'active': 0, 'solved': 0, 'abandoned': 0, 'delegated': 0, 'total': 0},
            'truncated': False,
        })
        self.assertEqual(self.call('subgoal_get', {'subgoalId': 'sg-0001'})['error']['code'], 'not_found')

        # fact_revoke on a legacy project does not create subgoals.json
        rev = self.call('fact_revoke', {'fact_id': fid, 'reason': 'synthetic cleanup'}, role='main')
        self.assertTrue(rev['ok'], rev)
        self.assertEqual(rev['result']['revoked'], [fid])
        self.assertEqual(rev['result']['reopenedSubgoals'], [])
        self.assertFalse((self.shared / 'subgoals.json').exists())

    def test_role_permissions_and_previews(self):
        write_subgoals(self.shared, goal('sg-0001', 'Root target', description='x' * 500))
        for op, args in [('subgoal_list', {}), ('subgoal_get', {'subgoalId': 'sg-0001'})]:
            self.assertTrue(self.call(op, args, role='worker', worker='worker-1')['ok'])
            self.assertEqual(self.call(op, args, role='verifier')['error']['code'], 'forbidden')
        # subgoal_list returns truncated preview; subgoal_get returns full description
        listed = self.call('subgoal_list')['result']
        self.assertTrue(listed['subgoals'][0]['descriptionTruncated'])
        self.assertLessEqual(len(listed['subgoals'][0]['descriptionPreview'].encode('utf-8')), sg.DESCRIPTION_PREVIEW_BYTES)
        got = self.call('subgoal_get', {'subgoalId': 'sg-0001'})['result']['subgoal']
        self.assertEqual(got['description'], 'x' * 500)

    def test_fact_revoke_mechanically_reopens_direct_and_cascade_solved_subgoals(self):
        f_root = self.submit_fact('chain-root')
        f_child = self.submit_fact('chain-child', predecessors=[f_root])
        f_other = self.submit_fact('independent')

        sg_direct, sg_cascade, sg_unrelated = 'sg-direct', 'sg-cascade', 'sg-unrelated'
        write_subgoals(self.shared,
            goal(sg_direct, 'Direct target', status='solved', solvedFactIds=[f_root, f_other]),
            goal(sg_cascade, 'Cascade target', status='solved', solvedFactIds=[f_child]),
            goal(sg_unrelated, 'Unrelated target', status='solved', solvedFactIds=[f_other]))
        self.assertEqual(sg.closed_subgoal_ids(self.shared), frozenset((sg_direct, sg_cascade, sg_unrelated)))

        # Revoking f_root cascades to f_child and reopens BOTH sg_direct and sg_cascade, leaving sg_unrelated solved
        request = self.request('fact_revoke', {'fact_id': f_root, 'reason': 'counterexample found'})
        rev = r.dispatch(self.data, request)
        self.assertEqual(r.dispatch(self.data, request), rev)
        request['arguments']['reason'] = 'Different reason'
        self.assertEqual(r.dispatch(self.data, request)['error']['code'], 'request_conflict')
        self.assertTrue(rev['ok'], rev)
        self.assertEqual(set(rev['result']['revoked']), {f_root, f_child})
        self.assertEqual(rev['result']['reopenedSubgoals'], [sg_direct, sg_cascade])

        got_direct = self.call('subgoal_get', {'subgoalId': sg_direct})['result']['subgoal']
        got_cascade = self.call('subgoal_get', {'subgoalId': sg_cascade})['result']['subgoal']
        got_unrelated = self.call('subgoal_get', {'subgoalId': sg_unrelated})['result']['subgoal']

        self.assertEqual(len(got_direct['reopenHistory']), 1)
        self.assertEqual(got_direct['status'], 'active')
        self.assertEqual(got_direct['solvedFactIds'], [])
        self.assertEqual(got_direct['reopenHistory'][-1]['revokedFactIds'], [f_root])
        self.assertIn('counterexample found', got_direct['reopenHistory'][-1]['reason'])

        self.assertEqual(got_cascade['status'], 'active')
        self.assertEqual(got_cascade['solvedFactIds'], [])
        self.assertEqual(got_cascade['reopenHistory'][-1]['revokedFactIds'], [f_child])

        self.assertEqual(got_unrelated['status'], 'solved')
        self.assertEqual(got_unrelated['solvedFactIds'], [f_other])
        self.assertEqual(sg.closed_subgoal_ids(self.shared), frozenset((sg_unrelated,)))

    def test_corrupt_store_blocks_reads_and_revocation(self):
        fid = self.submit_fact('safe-fact')
        write_subgoals(self.shared, goal('sg-1', 'Bad hierarchy', parentSubgoalId='sg-2'))
        self.assertEqual(self.call('subgoal_list')['error']['code'], 'invalid_subgoals')
        # fact_revoke refuses before touching fact_graph when subgoals.json is corrupt
        bad_rev = self.call('fact_revoke', {'fact_id': fid, 'reason': 'attempt'})
        self.assertFalse(bad_rev['ok'])
        self.assertEqual(bad_rev['error']['code'], 'invalid_subgoals')
        # Fact remains intact and unrevoked!
        self.assertTrue(self.call('fact_get', {'fact_id': fid})['ok'])

        # Duplicate JSON key rejected
        (self.shared / 'subgoals.json').write_text(
            '{"version":1,"version":1,"nextSeq":1,"subgoals":[]}', encoding='utf-8'
        )
        self.assertEqual(self.call('subgoal_list')['error']['code'], 'invalid_subgoals')

        write_subgoals(self.shared, goal('sg-1', 'A', dependsOnSubgoalIds=['sg-2']),
                       goal('sg-2', 'B', dependsOnSubgoalIds=['sg-1']))
        self.assertEqual(self.call('subgoal_list')['error']['code'], 'invalid_subgoals')

    def test_read_budgets_and_dashboard_compatibility(self):
        fid = self.submit_fact('dash-compat')
        records = [
            goal(f'sg-{idx+1:04d}', f'Synthetic subgoal target number {idx:03d} for budget check',
                 description=('D' * 280) + f'-{idx:03d}', dependsOnFactIds=[fid] if idx == 0 else [])
            for idx in range(80)
        ]
        write_subgoals(self.shared, *records)
        listed = self.call('subgoal_list')['result']
        self.assertTrue(listed['truncated'])
        self.assertEqual(listed['counts']['total'], 80)
        self.assertEqual(listed['counts']['active'], 80)
        self.assertLess(len(listed['subgoals']), 80)
        self.assertLessEqual(len(r.encoded(listed)), 32768)

        # subgoal_get enforces 32 KiB tool-text guard on oversized single record
        target = records[0]
        target['description'] = 'Z' * sg.MAX_SUBGOAL_DESCRIPTION_BYTES
        target['reopenHistory'] = [
            {
                'timestamp_utc': '2026-12-06T00:00:00+00:00',
                'fromStatus': 'abandoned',
                'reason': 'R' * 1500,
                'by': 'main',
                'revokedFactIds': [],
            }
            for _ in range(16)
        ]
        write_subgoals(self.shared, *records)
        oversized = self.call('subgoal_get', {'subgoalId': 'sg-0001'})
        self.assertFalse(oversized['ok'])
        self.assertEqual(oversized['error']['code'], 'size_limit')
        self.assertEqual(oversized['diagnostic']['reason'], 'response-bytes')

        # Existing dashboard reads stay green when shared/subgoals.json is present
        control_run = f'control-{uuid.uuid4()}'
        dm = self.call('dashboard_memory', {'view': 'overview'}, role='main', run=control_run)
        self.assertTrue(dm['ok'], dm)
        df = self.call('dashboard_factgraph', {}, role='main', run=control_run)
        self.assertTrue(df['ok'], df)


if __name__ == '__main__':
    unittest.main()
