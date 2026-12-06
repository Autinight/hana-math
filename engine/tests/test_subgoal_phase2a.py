"""Phase 2A flat subgoal storage, DAG validation, state machine & revoke tests (synthetic fixtures only)."""
from __future__ import annotations

import copy
import json
from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine import research as r
from hana_math_engine import subgoal as sg

CORRECT_REPORT = {
    'verification_report': {'summary': 'synthetic pass', 'critical_errors': [], 'gaps': []},
    'verdict': 'correct',
    'repair_hints': '',
}


class Phase2ASubgoalTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name).resolve()

    def request(
        self,
        op,
        args=None,
        *,
        role='main',
        author=None,
        run='run-a',
        project='project-a',
        worker=None,
        request_id=None,
    ):
        if author is None:
            author = role if role != 'worker' else (worker or 'worker-1')
        ctx = {'projectId': project, 'runId': run, 'role': role, 'author': author}
        if role == 'worker' and worker is not None:
            ctx['workerId'] = worker
        return {
            'schemaVersion': 1,
            'requestId': request_id or str(uuid.uuid4()),
            'operation': op,
            'context': ctx,
            'arguments': copy.deepcopy(args or {}),
        }

    def call(self, op, args=None, **kw):
        return r.dispatch(self.data, self.request(op, args, **kw))

    def submit_fact(self, label: str, *, predecessors=None, worker='worker-1') -> str:
        cand = {
            'statement': f'Synthetic statement {label}',
            'proof': f'Synthetic proof fixture body for {label} with distinct tokens.',
        }
        if predecessors:
            cand['predecessors'] = list(predecessors)
        req = self.request('fact_submit', cand, role='worker', author=worker, worker=worker)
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

    @property
    def shared(self) -> Path:
        return self.data / 'context/projects/project-a/shared'

    # 1. Legacy project compatibility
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

    # 2. Role permissions & strict verifier isolation
    def test_role_permissions_and_verifier_isolation(self):
        created = self.call('subgoal_create', {'title': 'Root target'}, role='main')
        self.assertTrue(created['ok'], created)
        sg_id = created['result']['subgoal']['subgoalId']

        # Worker can read, cannot mutate
        self.assertTrue(self.call('subgoal_list', role='worker', worker='worker-1')['ok'])
        self.assertTrue(self.call('subgoal_get', {'subgoalId': sg_id}, role='worker', worker='worker-1')['ok'])
        for op, args in [
            ('subgoal_create', {'title': 'Nope'}),
            ('subgoal_update', {'subgoalId': sg_id, 'title': 'Nope'}),
            ('subgoal_solve', {'subgoalId': sg_id, 'factIds': ['0' * 16]}),
            ('subgoal_abandon', {'subgoalId': sg_id, 'reason': 'nope'}),
            ('subgoal_reopen', {'subgoalId': sg_id, 'reason': 'nope'}),
        ]:
            res = self.call(op, args, role='worker', worker='worker-1')
            self.assertFalse(res['ok'], op)
            self.assertEqual(res['error']['code'], 'forbidden', op)

        # Verifier cannot read OR write any subgoal operation
        for op, args in [
            ('subgoal_list', {}),
            ('subgoal_get', {'subgoalId': sg_id}),
            ('subgoal_create', {'title': 'Nope'}),
            ('subgoal_update', {'subgoalId': sg_id, 'title': 'Nope'}),
            ('subgoal_solve', {'subgoalId': sg_id, 'factIds': ['0' * 16]}),
            ('subgoal_abandon', {'subgoalId': sg_id, 'reason': 'nope'}),
            ('subgoal_reopen', {'subgoalId': sg_id, 'reason': 'nope'}),
        ]:
            res = self.call(op, args, role='verifier', author='verifier')
            self.assertFalse(res['ok'], op)
            self.assertEqual(res['error']['code'], 'forbidden', op)

    # 3. Strictly flat schema (no parentSubgoalId), ID generation & conflicts
    def test_flat_schema_forbids_parent_and_handles_ids(self):
        # parentSubgoalId strictly rejected
        bad = self.call('subgoal_create', {'title': 'Child', 'parentSubgoalId': 'sg-0001'})
        self.assertFalse(bad['ok'])
        self.assertEqual(bad['error']['code'], 'invalid_request')
        self.assertNotIn('mutationState', bad['error'])

        # Auto-generated sequential IDs + custom sg-* ID
        s1 = self.call('subgoal_create', {'title': '  First target  ', 'description': 'Detail A'})
        self.assertTrue(s1['ok'], s1)
        self.assertEqual(s1['result']['subgoal']['subgoalId'], 'sg-0001')
        self.assertEqual(s1['result']['subgoal']['title'], 'First target')

        s2 = self.call('subgoal_create', {'subgoalId': 'sg-custom-bound', 'title': 'Custom target'})
        self.assertTrue(s2['ok'], s2)
        self.assertEqual(s2['result']['subgoal']['subgoalId'], 'sg-custom-bound')

        # Duplicate custom ID -> conflict without indeterminate
        dup = self.call('subgoal_create', {'subgoalId': 'sg-custom-bound', 'title': 'Dup'})
        self.assertFalse(dup['ok'])
        self.assertEqual(dup['error']['code'], 'conflict')
        self.assertNotIn('mutationState', dup['error'])

        # Next auto ID skips used sequential slot cleanly
        s3 = self.call('subgoal_create', {'title': 'Second auto'})
        self.assertEqual(s3['result']['subgoal']['subgoalId'], 'sg-0002')

        # parentSubgoalId rejected on update too
        bad_upd = self.call('subgoal_update', {'subgoalId': 'sg-0001', 'parentSubgoalId': 'sg-0002'})
        self.assertFalse(bad_upd['ok'])
        self.assertEqual(bad_upd['error']['code'], 'invalid_request')

        # Invalid subgoalId patterns rejected
        for bad_id in ['0123456789abcdef', 'SG-0001', 'sg-', 'sg_0001', '../sg-1']:
            self.assertEqual(
                self.call('subgoal_create', {'subgoalId': bad_id, 'title': 'Bad'})['error']['code'],
                'invalid_request',
                bad_id,
            )

    # 4. Dependency validation & DAG cycle rejection
    def test_dependencies_and_cycle_rejection(self):
        f1 = self.submit_fact('dep-f1')
        f_rev = self.submit_fact('dep-frev')
        self.assertTrue(self.call('fact_revoke', {'fact_id': f_rev, 'reason': 'retire'})['ok'])

        # Missing fact -> not_found; revoked fact -> revoked; neither is indeterminate
        missing_f = self.call('subgoal_create', {'title': 'Need missing', 'dependsOnFactIds': ['a' * 16]})
        self.assertEqual(missing_f['error']['code'], 'not_found')
        self.assertNotIn('mutationState', missing_f['error'])

        revoked_f = self.call('subgoal_create', {'title': 'Need revoked', 'dependsOnFactIds': [f_rev]})
        self.assertEqual(revoked_f['error']['code'], 'revoked')
        self.assertNotIn('mutationState', revoked_f['error'])

        # Diamond DAG: A <- B, A <- C, (B, C) <- D (all valid)
        a = self.call('subgoal_create', {'title': 'A', 'dependsOnFactIds': [f1]})['result']['subgoal']['subgoalId']
        b = self.call('subgoal_create', {'title': 'B', 'dependsOnSubgoalIds': [a]})['result']['subgoal']['subgoalId']
        c = self.call('subgoal_create', {'title': 'C', 'dependsOnSubgoalIds': [a]})['result']['subgoal']['subgoalId']
        d = self.call('subgoal_create', {'title': 'D', 'dependsOnSubgoalIds': [b, c]})
        self.assertTrue(d['ok'], d)
        d_id = d['result']['subgoal']['subgoalId']

        # Direct self-cycle rejected
        self_cyc = self.call('subgoal_update', {'subgoalId': a, 'dependsOnSubgoalIds': [a]})
        self.assertEqual(self_cyc['error']['code'], 'cycle_detected')
        self.assertNotIn('mutationState', self_cyc['error'])

        # 2-cycle (A -> B -> A) rejected
        cyc2 = self.call('subgoal_update', {'subgoalId': a, 'dependsOnSubgoalIds': [b]})
        self.assertEqual(cyc2['error']['code'], 'cycle_detected')
        self.assertNotIn('mutationState', cyc2['error'])

        # 3-cycle (A -> D -> B -> A) rejected
        cyc3 = self.call('subgoal_update', {'subgoalId': a, 'dependsOnSubgoalIds': [d_id]})
        self.assertEqual(cyc3['error']['code'], 'cycle_detected')
        self.assertNotIn('mutationState', cyc3['error'])

        # Unknown predecessor subgoal rejected
        miss_sg = self.call('subgoal_create', {'title': 'E', 'dependsOnSubgoalIds': ['sg-9999']})
        self.assertEqual(miss_sg['error']['code'], 'not_found')

        # Cannot add a new dependency on an abandoned subgoal; existing downstream still updates title cleanly
        self.assertTrue(self.call('subgoal_abandon', {'subgoalId': c, 'reason': 'dead branch'})['ok'])
        dep_abandoned = self.call('subgoal_create', {'title': 'F', 'dependsOnSubgoalIds': [c]})
        self.assertEqual(dep_abandoned['error']['code'], 'invalid_state')
        upd_d_title = self.call('subgoal_update', {'subgoalId': d_id, 'title': 'D revised'})
        self.assertTrue(upd_d_title['ok'], upd_d_title)

    # 5. State machine transitions & Phase 3 delegated reservation
    def test_state_machine_and_delegated_reservation(self):
        f1 = self.submit_fact('sm-1')
        f2 = self.submit_fact('sm-2')
        f_rev = self.submit_fact('sm-rev')
        self.assertTrue(self.call('fact_revoke', {'fact_id': f_rev, 'reason': 'bad step'})['ok'])

        s_id = self.call('subgoal_create', {'title': 'Core lemma'})['result']['subgoal']['subgoalId']

        # Cannot reopen active subgoal
        self.assertEqual(self.call('subgoal_reopen', {'subgoalId': s_id, 'reason': 'already open'})['error']['code'], 'invalid_state')

        # Cannot solve with revoked or missing fact
        self.assertEqual(self.call('subgoal_solve', {'subgoalId': s_id, 'factIds': [f_rev]})['error']['code'], 'revoked')
        self.assertEqual(self.call('subgoal_solve', {'subgoalId': s_id, 'factIds': ['b' * 16]})['error']['code'], 'not_found')
        self.assertEqual(self.call('subgoal_solve', {'subgoalId': s_id, 'factIds': []})['error']['code'], 'invalid_request')

        # Link & Close with multiple facts (many-to-one)
        solved = self.call('subgoal_solve', {'subgoalId': s_id, 'factIds': [f1, f2]})
        self.assertTrue(solved['ok'], solved)
        self.assertEqual(solved['result']['subgoal']['status'], 'solved')
        self.assertEqual(solved['result']['subgoal']['solvedFactIds'], [f1, f2])
        self.assertEqual(sg.closed_subgoal_ids(self.shared), frozenset((s_id,)))

        # Solved subgoal rejects update, solve, abandon
        self.assertEqual(self.call('subgoal_update', {'subgoalId': s_id, 'title': 'Edit'})['error']['code'], 'invalid_state')
        self.assertEqual(self.call('subgoal_solve', {'subgoalId': s_id, 'factIds': [f1]})['error']['code'], 'invalid_state')
        self.assertEqual(self.call('subgoal_abandon', {'subgoalId': s_id, 'reason': 'too late'})['error']['code'], 'invalid_state')

        # Manual reopen from solved -> active
        reopened = self.call('subgoal_reopen', {'subgoalId': s_id, 'reason': 'need stronger bound'})
        self.assertTrue(reopened['ok'], reopened)
        rec = reopened['result']['subgoal']
        self.assertEqual(rec['status'], 'active')
        self.assertEqual(rec['solvedFactIds'], [])
        self.assertEqual(len(rec['reopenHistory']), 1)
        self.assertEqual(rec['reopenHistory'][0]['fromStatus'], 'solved')
        self.assertEqual(rec['reopenHistory'][0]['revokedFactIds'], [])
        self.assertEqual(sg.closed_subgoal_ids(self.shared), frozenset())

        # Abandon -> reopen -> active
        ab = self.call('subgoal_abandon', {'subgoalId': s_id, 'reason': 'route superseded'})
        self.assertTrue(ab['ok'], ab)
        self.assertEqual(ab['result']['subgoal']['status'], 'abandoned')
        self.assertEqual(sg.closed_subgoal_ids(self.shared), frozenset((s_id,)))
        self.assertEqual(self.call('subgoal_update', {'subgoalId': s_id, 'title': 'Edit'})['error']['code'], 'invalid_state')

        re2 = self.call('subgoal_reopen', {'subgoalId': s_id, 'reason': 'revived'})
        self.assertTrue(re2['ok'], re2)
        self.assertEqual(re2['result']['subgoal']['status'], 'active')
        self.assertIsNone(re2['result']['subgoal']['abandonedReason'])
        self.assertEqual(len(re2['result']['subgoal']['reopenHistory']), 2)
        self.assertEqual(re2['result']['subgoal']['reopenHistory'][1]['fromStatus'], 'abandoned')

        # Phase 3 reserved 'delegated' state loads cleanly and refuses Phase 2 direct mutation
        store = sg.load_store(self.shared)
        store['subgoals'][0]['status'] = 'delegated'
        store['subgoals'][0]['delegatedProjectId'] = 'project-child-1'
        sg.save_store(self.shared, store)

        listed = self.call('subgoal_list', {'status': 'delegated'})
        self.assertTrue(listed['ok'], listed)
        self.assertEqual(listed['result']['counts']['delegated'], 1)
        self.assertEqual(listed['result']['subgoals'][0]['delegatedProjectId'], 'project-child-1')
        for op, args in [
            ('subgoal_update', {'subgoalId': s_id, 'title': 'No'}),
            ('subgoal_solve', {'subgoalId': s_id, 'factIds': [f1]}),
            ('subgoal_abandon', {'subgoalId': s_id, 'reason': 'No'}),
            ('subgoal_reopen', {'subgoalId': s_id, 'reason': 'No'}),
        ]:
            self.assertEqual(self.call(op, args)['error']['code'], 'invalid_state', op)

    # 6. Mechanical reopen on direct & cascade fact_revoke
    def test_fact_revoke_mechanically_reopens_direct_and_cascade_solved_subgoals(self):
        f_root = self.submit_fact('chain-root')
        f_child = self.submit_fact('chain-child', predecessors=[f_root])
        f_other = self.submit_fact('independent')

        sg_direct = self.call('subgoal_create', {'title': 'Direct target'})['result']['subgoal']['subgoalId']
        sg_cascade = self.call('subgoal_create', {'title': 'Cascade target'})['result']['subgoal']['subgoalId']
        sg_unrelated = self.call('subgoal_create', {'title': 'Unrelated target'})['result']['subgoal']['subgoalId']

        self.assertTrue(self.call('subgoal_solve', {'subgoalId': sg_direct, 'factIds': [f_root, f_other]})['ok'])
        self.assertTrue(self.call('subgoal_solve', {'subgoalId': sg_cascade, 'factIds': [f_child]})['ok'])
        self.assertTrue(self.call('subgoal_solve', {'subgoalId': sg_unrelated, 'factIds': [f_other]})['ok'])
        self.assertEqual(sg.closed_subgoal_ids(self.shared), frozenset((sg_direct, sg_cascade, sg_unrelated)))

        # Revoking f_root cascades to f_child and reopens BOTH sg_direct and sg_cascade, leaving sg_unrelated solved
        rev = self.call('fact_revoke', {'fact_id': f_root, 'reason': 'counterexample found'})
        self.assertTrue(rev['ok'], rev)
        self.assertEqual(set(rev['result']['revoked']), {f_root, f_child})
        self.assertEqual(rev['result']['reopenedSubgoals'], [sg_direct, sg_cascade])

        got_direct = self.call('subgoal_get', {'subgoalId': sg_direct})['result']['subgoal']
        got_cascade = self.call('subgoal_get', {'subgoalId': sg_cascade})['result']['subgoal']
        got_unrelated = self.call('subgoal_get', {'subgoalId': sg_unrelated})['result']['subgoal']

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

    # 7. Idempotent replay, compact list previews, 32 KiB guard & corrupt store handling
    def test_journal_replay_preview_budget_and_corrupt_store_refusal(self):
        # Idempotent replay on duplicate requestId
        req = self.request('subgoal_create', {'title': 'Idempotent goal', 'description': 'x' * 500})
        first = r.dispatch(self.data, req)
        self.assertTrue(first['ok'], first)
        second = r.dispatch(self.data, req)
        self.assertEqual(second, first)
        self.assertEqual(self.call('subgoal_list')['result']['counts']['total'], 1)

        # Same requestId with mutated args -> request_conflict
        conflict_req = copy.deepcopy(req)
        conflict_req['arguments']['title'] = 'Different title'
        self.assertEqual(r.dispatch(self.data, conflict_req)['error']['code'], 'request_conflict')

        # subgoal_list returns truncated preview; subgoal_get returns full description
        listed = self.call('subgoal_list')['result']
        self.assertTrue(listed['subgoals'][0]['descriptionTruncated'])
        self.assertLessEqual(len(listed['subgoals'][0]['descriptionPreview'].encode('utf-8')), sg.DESCRIPTION_PREVIEW_BYTES)
        got = self.call('subgoal_get', {'subgoalId': 'sg-0001'})['result']['subgoal']
        self.assertEqual(got['description'], 'x' * 500)

        # Corrupt subgoals.json rejected on read, mutation, and fact_revoke (without revoking the fact!)
        fid = self.submit_fact('safe-fact')
        (self.shared / 'subgoals.json').write_text('{"version":1,"nextSeq":1,"subgoals":[{"subgoalId":"sg-0001","parentSubgoalId":"sg-0000"}]}', encoding='utf-8')
        self.assertEqual(self.call('subgoal_list')['error']['code'], 'invalid_subgoals')
        bad_create = self.call('subgoal_create', {'title': 'Blocked'})
        self.assertEqual(bad_create['error']['code'], 'invalid_subgoals')
        self.assertNotIn('mutationState', bad_create['error'])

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

        # Injected cycle on disk rejected
        cycle_store = {
            'version': 1, 'nextSeq': 3,
            'subgoals': [
                {
                    'subgoalId': 'sg-0001', 'title': 'A', 'description': '', 'status': 'active',
                    'dependsOnFactIds': [], 'dependsOnSubgoalIds': ['sg-0002'],
                    'solvedFactIds': [], 'abandonedReason': None, 'delegatedProjectId': None,
                    'reopenHistory': [], 'createdAt': '2026-12-06T00:00:00+00:00',
                    'updatedAt': '2026-12-06T00:00:00+00:00', 'createdBy': 'main',
                },
                {
                    'subgoalId': 'sg-0002', 'title': 'B', 'description': '', 'status': 'active',
                    'dependsOnFactIds': [], 'dependsOnSubgoalIds': ['sg-0001'],
                    'solvedFactIds': [], 'abandonedReason': None, 'delegatedProjectId': None,
                    'reopenHistory': [], 'createdAt': '2026-12-06T00:00:00+00:00',
                    'updatedAt': '2026-12-06T00:00:00+00:00', 'createdBy': 'main',
                },
            ],
        }
        (self.shared / 'subgoals.json').write_text(json.dumps(cycle_store), encoding='utf-8')
        self.assertEqual(self.call('subgoal_list')['error']['code'], 'invalid_subgoals')

    # 8. List/get 32 KiB guards, update edge validation & existing dashboard compatibility
    def test_size_guards_update_validation_and_dashboard_compatibility(self):
        fid = self.submit_fact('dash-compat')
        # Create 80 subgoals with 300B descriptions -> exceeds 32 KiB when listed all at once
        for idx in range(80):
            res = self.call('subgoal_create', {
                'title': f'Synthetic subgoal target number {idx:03d} for budget check',
                'description': ('D' * 280) + f'-{idx:03d}',
                'dependsOnFactIds': [fid] if idx == 0 else [],
            })
            self.assertTrue(res['ok'], res)

        listed = self.call('subgoal_list')['result']
        self.assertTrue(listed['truncated'])
        self.assertEqual(listed['counts']['total'], 80)
        self.assertEqual(listed['counts']['active'], 80)
        self.assertLess(len(listed['subgoals']), 80)
        self.assertLessEqual(len(r.encoded(listed)), 32768)

        # Update with no updatable fields or explicit None rejected
        self.assertEqual(self.call('subgoal_update', {'subgoalId': 'sg-0001'})['error']['code'], 'invalid_request')
        self.assertEqual(
            self.call('subgoal_update', {'subgoalId': 'sg-0001', 'title': None})['error']['code'],
            'invalid_request',
        )

        # subgoal_get enforces 32 KiB tool-text guard on oversized single record
        store = sg.load_store(self.shared)
        target = store['subgoals'][0]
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
        sg.save_store(self.shared, store)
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
