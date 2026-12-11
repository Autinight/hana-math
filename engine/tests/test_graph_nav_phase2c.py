"""Phase 2C tests: closed-subgoal folding + fact_graph_map & graph_neighbors (synthetic fixtures only)."""
from __future__ import annotations

import copy
import json
from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine.core.global_memory import GlobalMemory
from hana_math_engine import graph_nav as gnav
from hana_math_engine import memory as mem
from hana_math_engine import research as r
from hana_math_engine import subgoal as sg

CORRECT_REPORT = {
    'verification_report': {'summary': 'synthetic pass', 'critical_errors': [], 'gaps': []},
    'verdict': 'correct',
    'repair_hints': '',
}
WRONG_REPORT = {
    'verification_report': {
        'summary': 'synthetic failure',
        'critical_errors': [{'location': 'step 1', 'issue': 'synthetic gap'}],
        'gaps': [],
    },
    'verdict': 'wrong',
    'repair_hints': 'Repair synthetic gap.',
}


class Phase2CGraphNavTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name).resolve()

    def request(self, op, args=None, *, role='main', author=None, run='run-a', project='project-a', worker=None):
        if author is None:
            author = role if role != 'worker' else (worker or 'worker-1')
        ctx = {'projectId': project, 'runId': run, 'role': role, 'author': author}
        if role == 'worker' and worker is not None:
            ctx['workerId'] = worker
        return {
            'schemaVersion': 1,
            'requestId': str(uuid.uuid4()),
            'operation': op,
            'context': ctx,
            'arguments': copy.deepcopy(args or {}),
        }

    def call(self, op, args=None, **kw):
        return r.dispatch(self.data, self.request(op, args, **kw))

    def submit_fact(
        self,
        label: str,
        *,
        predecessors=None,
        source_id=None,
        report=CORRECT_REPORT,
        worker='worker-1',
    ) -> dict:
        cand = {
            'statement': f'Synthetic lemma {label} about spectral gap',
            'proof': f'SECRET_PROOF_BODY_{label} with opaque fixture reasoning steps.',
        }
        if predecessors:
            cand['predecessors'] = list(predecessors)
        if source_id:
            cand['source_id'] = source_id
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
            'report': copy.deepcopy(report),
        }
        res = r.dispatch(self.data, req)
        self.assertTrue(res['ok'], res)
        return res['result']

    @property
    def shared(self) -> Path:
        return self.data / 'context/projects/project-a/shared'

    # 1. Closed-subgoal automatic folding in gm_search / gm_recent and unfolding on reopen
    def test_closed_subgoal_folding_and_dynamic_unfolding_on_reopen(self):
        f1 = self.submit_fact('fold-f1')['fact_id']
        sg1 = self.call('subgoal_create', {'title': 'Subgoal one'})['result']['subgoal']['subgoalId']
        sg2 = self.call('subgoal_create', {'title': 'Subgoal two'})['result']['subgoal']['subgoalId']

        m1 = self.call('gm_add', {
            'kind': 'dead_end', 'claim': 'UniqueTokenAlpha route blocked for sg1',
            'evidence': 'SECRET_EV_M1', 'links': {'subgoal': sg1},
        }, role='worker', worker='worker-1')['result']['id']
        m2 = self.call('gm_add', {
            'kind': 'obstacle', 'claim': 'UniqueTokenAlpha barrier for sg2',
            'evidence': 'SECRET_EV_M2', 'links': {'subgoal': sg2},
        }, role='worker', worker='worker-2')['result']['id']
        m_global = self.call('gm_add', {
            'kind': 'direction', 'claim': 'UniqueTokenAlpha global direction note',
            'evidence': 'SECRET_EV_MG',
        }, role='main')['result']['id']

        # Both active -> all 3 visible
        rec0 = self.call('gm_recent', {}, role='worker', worker='worker-1')['result']
        self.assertEqual({e['id'] for e in rec0['entries']}, {m1, m2, m_global})
        s0 = self.call('gm_search', {'query': 'UniqueTokenAlpha'}, role='worker', worker='worker-1')['result']
        self.assertEqual(s0['results_by_kind']['dead_end']['count'], 1)
        self.assertEqual(s0['results_by_kind']['obstacle']['count'], 1)

        # Solve sg1 -> m1 folded out of default gm_search, gm_recent, and gm_recent(subgoal=sg1)
        self.assertTrue(self.call('subgoal_solve', {'subgoalId': sg1, 'factIds': [f1]})['ok'])
        rec1 = self.call('gm_recent', {}, role='worker', worker='worker-1')['result']
        self.assertEqual({e['id'] for e in rec1['entries']}, {m2, m_global})
        rec_sg1 = self.call('gm_recent', {'subgoal': sg1}, role='worker', worker='worker-1')['result']
        self.assertEqual(rec_sg1['entries'], [])
        s1 = self.call('gm_search', {'query': 'UniqueTokenAlpha'}, role='worker', worker='worker-1')['result']
        self.assertEqual(s1['results_by_kind']['dead_end']['count'], 0)
        self.assertEqual(s1['results_by_kind']['obstacle']['count'], 1)

        # Explicit include_folded=True expands m1; gm_get always reads m1 directly by ID
        rec1_all = self.call('gm_recent', {'subgoal': sg1, 'include_folded': True}, role='worker', worker='worker-1')['result']
        self.assertEqual([e['id'] for e in rec1_all['entries']], [m1])
        s1_all = self.call('gm_search', {'query': 'UniqueTokenAlpha', 'include_folded': True}, role='worker', worker='worker-1')['result']
        self.assertEqual(s1_all['results_by_kind']['dead_end']['count'], 1)
        self.assertTrue(self.call('gm_get', {'id': m1}, role='worker', worker='worker-1')['ok'])

        # Abandon sg2 -> m2 folded too
        self.assertTrue(self.call('subgoal_abandon', {'subgoalId': sg2, 'reason': 'superseded'})['ok'])
        rec2 = self.call('gm_recent', {}, role='main')['result']
        self.assertEqual([e['id'] for e in rec2['entries']], [m_global])

        # Mechanical reopen via fact_revoke(f1) immediately unfolds m1!
        rev = self.call('fact_revoke', {'fact_id': f1, 'reason': 'gap found'})
        self.assertEqual(rev['result']['reopenedSubgoals'], [sg1])
        rec3 = self.call('gm_recent', {}, role='main')['result']
        self.assertEqual({e['id'] for e in rec3['entries']}, {m1, m_global})

        # Manual reopen of sg2 immediately unfolds m2!
        self.assertTrue(self.call('subgoal_reopen', {'subgoalId': sg2, 'reason': 'retry'})['ok'])
        rec4 = self.call('gm_recent', {}, role='main')['result']
        self.assertEqual({e['id'] for e in rec4['entries']}, {m1, m2, m_global})

    # 2. fact_graph_map structure, no proof/evidence leakage, tombstones, delegated, legacy compat
    def test_fact_graph_map_topology_and_legacy_compatibility(self):
        # Legacy project without subgoals.json
        f0 = self.submit_fact('axiom-0')['fact_id']
        f1 = self.submit_fact('lemma-1', predecessors=[f0])['fact_id']
        legacy_map = self.call('fact_graph_map', {}, role='worker', worker='worker-1')
        self.assertTrue(legacy_map['ok'], legacy_map)
        lm = legacy_map['result']
        self.assertEqual([f['fact_id'] for f in lm['facts']], [f0, f1])
        self.assertEqual([f['depth'] for f in lm['facts']], [0, 1])
        self.assertEqual(lm['activeSubgoals'], [])
        self.assertEqual(lm['abandonedSubgoals'], [])
        self.assertFalse(lm['truncated'])
        self.assertNotIn('SECRET_PROOF_BODY_', json.dumps(lm))

        # Add subgoals in all states + linked memories + wrong verification trace
        sg_act = self.call('subgoal_create', {'title': 'Active target', 'dependsOnFactIds': [f1]})['result']['subgoal']['subgoalId']
        sg_ab = self.call('subgoal_create', {'title': 'Dead target'})['result']['subgoal']['subgoalId']
        sg_sol = self.call('subgoal_create', {'title': 'Closed target'})['result']['subgoal']['subgoalId']
        self.assertTrue(self.call('subgoal_abandon', {'subgoalId': sg_ab, 'reason': 'Line 1\nLine 2 dead'})['ok'])
        self.assertTrue(self.call('subgoal_solve', {'subgoalId': sg_sol, 'factIds': [f1]})['ok'])

        # Attach 2 active memories + 1 promoted/verified memory to sg_act, plus 1 rejected verification audit
        self.call('gm_add', {'kind': 'dead_end', 'claim': 'Try 1', 'evidence': 'SECRET_EV_1', 'links': {'subgoal': sg_act}}, role='worker', worker='worker-1')
        self.call('gm_add', {'kind': 'direction', 'claim': 'Try 2', 'evidence': 'SECRET_EV_2', 'links': {'subgoal': sg_act}}, role='worker', worker='worker-1')
        promoted_id = self.call('gm_add', {
            'kind': 'conclusion', 'claim': 'Promoted claim', 'evidence': 'SECRET_EV_3', 'links': {'subgoal': sg_act},
        }, role='worker', worker='worker-1')['result']['id']
        self.submit_fact('from-promoted', predecessors=[f1], source_id=promoted_id)
        self.submit_fact('rejected-one', report=WRONG_REPORT)

        # Add a Phase-3 delegated subgoal on disk
        store = sg.load_store(self.shared)
        store['subgoals'].append({
            'subgoalId': 'sg-deleg-1', 'title': 'Delegated lemma', 'description': '', 'status': 'delegated',
            'dependsOnFactIds': [f0], 'dependsOnSubgoalIds': [], 'solvedFactIds': [],
            'abandonedReason': None, 'delegatedProjectId': 'project-child-1',
            'reopenHistory': [], 'createdAt': '2026-12-06T00:00:00+00:00',
            'updatedAt': '2026-12-06T00:00:00+00:00', 'createdBy': 'main',
        })
        sg.save_store(self.shared, store)

        res = self.call('fact_graph_map', {}, role='main')['result']
        self.assertEqual(res['counts'], {
            'facts': 3, 'activeSubgoals': 1, 'abandonedSubgoals': 1,
            'delegatedSubgoals': 1, 'solvedSubgoals': 1,
        })
        self.assertEqual(res['activeSubgoals'][0]['subgoalId'], sg_act)
        # Only the 2 unverified active memories count (promoted verified entry excluded)
        self.assertEqual(res['activeSubgoals'][0]['activeMemoryCount'], 2)
        self.assertEqual(res['abandonedSubgoals'][0]['abandonedReason'], 'Line 1 Line 2 dead')
        self.assertEqual(res['delegatedSubgoals'][0]['delegatedProjectId'], 'project-child-1')
        self.assertEqual(res['solvedSubgoals'], [])

        # include_solved_subgoals=True surfaces solved summary
        res_with_solved = self.call('fact_graph_map', {'include_solved_subgoals': True}, role='main')['result']
        self.assertEqual(res_with_solved['solvedSubgoals'], [
            {'subgoalId': sg_sol, 'title': 'Closed target', 'solvedFactIds': [f1]},
        ])
        dumped = json.dumps(res_with_solved)
        self.assertNotIn('SECRET_PROOF_BODY_', dumped)
        self.assertNotIn('SECRET_EV_', dumped)
        self.assertNotIn('synthetic failure', dumped)

        # Inventory-backed (Windows parity) read matches direct POSIX read identically
        inv = r.inventory(self.shared, _shared=True)
        self.assertEqual(
            gnav.fact_graph_map(self.shared, include_solved_subgoals=True, inventory=inv),
            res_with_solved,
        )

    # 3. graph_neighbors: subgoal & fact anchors, depth 1 vs 2, solved bridging, isolation & no verification/evidence
    def test_graph_neighbors_subgoal_and_fact_anchors_with_folding_and_bridging(self):
        f0 = self.submit_fact('root-0')['fact_id']
        f_solved = self.submit_fact('solved-lemma', predecessors=[f0])['fact_id']
        f_linked = self.submit_fact('linked-fact')['fact_id']

        # sg_done is solved by f_solved, with a folded dead_end memory
        sg_done = self.call('subgoal_create', {'title': 'Prereq subgoal'})['result']['subgoal']['subgoalId']
        m_folded = self.call('gm_add', {
            'kind': 'dead_end', 'claim': 'Old folded noise on sg_done',
            'evidence': 'SECRET_EV_FOLDED', 'links': {'subgoal': sg_done},
        }, role='worker', worker='worker-1')['result']['id']
        self.assertTrue(self.call('subgoal_solve', {'subgoalId': sg_done, 'factIds': [f_solved]})['ok'])

        # sg_other is an unrelated active subgoal on another branch
        sg_other = self.call('subgoal_create', {'title': 'Unrelated branch'})['result']['subgoal']['subgoalId']
        m_other = self.call('gm_add', {
            'kind': 'obstacle', 'claim': 'Unrelated noise on sg_other',
            'evidence': 'SECRET_EV_OTHER', 'links': {'subgoal': sg_other},
        }, role='worker', worker='worker-2')['result']['id']

        # sg_mine depends on sg_done (solved!) and has its own active memory m_mine linking f_linked + m_followup
        sg_mine = self.call('subgoal_create', {
            'title': 'My active subgoal', 'dependsOnSubgoalIds': [sg_done],
        })['result']['subgoal']['subgoalId']
        m_mine = self.call('gm_add', {
            'kind': 'conclusion', 'claim': 'Partial step for sg_mine',
            'evidence': 'SECRET_EV_MINE', 'links': {'subgoal': sg_mine, 'fact_ids': [f_linked]},
        }, role='worker', worker='worker-1')['result']['id']
        m_followup = self.call('gm_add', {
            'kind': 'direction', 'claim': 'Followup referencing m_mine',
            'evidence': 'SECRET_EV_FOLLOW', 'links': {'source_id': m_mine},
        }, role='worker', worker='worker-1')['result']['id']
        # Also create a verification entry on disk to confirm it never enters graph_neighbors
        self.submit_fact('wrong-for-audit', report=WRONG_REPORT)

        # Depth 1 from sg_mine:
        # - Sees m_mine (hop 1)
        # - Bridges through solved sg_done directly to f_solved (hop 1, relation='solved_subgoal_fact')
        # - Does NOT see folded sg_done, m_folded, sg_other, m_other, m_followup, f0, f_linked!
        n1 = self.call('graph_neighbors', {'anchorId': sg_mine, 'depth': 1}, role='worker', worker='worker-1')['result']
        self.assertEqual(n1['anchor']['kind'], 'subgoal')
        self.assertEqual(n1['anchor']['id'], sg_mine)
        self.assertEqual([f['fact_id'] for f in n1['facts']], [f_solved])
        self.assertEqual(n1['subgoals'], [])
        self.assertEqual([m['id'] for m in n1['memories']], [m_mine])
        self.assertIn({'from': sg_mine, 'to': f_solved, 'relation': 'solved_subgoal_fact'}, n1['edges'])
        self.assertNotIn(m_folded, json.dumps(n1))
        self.assertNotIn(m_other, json.dumps(n1))
        self.assertNotIn('SECRET_EV_', json.dumps(n1))
        self.assertNotIn('SECRET_PROOF_BODY_', json.dumps(n1))
        self.assertNotIn('verification', json.dumps(n1))

        # Depth 2 from sg_mine:
        # - Expands f_solved -> f0 (hop 2), m_mine -> f_linked (hop 2), m_mine -> m_followup (hop 2)
        # - STILL hides folded sg_done, m_folded, and unrelated sg_other / m_other!
        n2 = self.call('graph_neighbors', {'anchorId': sg_mine, 'depth': 2}, role='worker', worker='worker-1')['result']
        self.assertEqual({f['fact_id']: f['hop'] for f in n2['facts']}, {f_solved: 1, f0: 2, f_linked: 2})
        self.assertEqual({m['id']: m['hop'] for m in n2['memories']}, {m_mine: 1, m_followup: 2})
        self.assertEqual(n2['subgoals'], [])
        self.assertNotIn(m_folded, json.dumps(n2))
        self.assertNotIn(m_other, json.dumps(n2))

        # Explicit include_folded=True reveals sg_done (hop 1) and m_folded (hop 2)
        n2_folded = self.call('graph_neighbors', {
            'anchorId': sg_mine, 'depth': 2, 'include_folded': True,
        }, role='main')['result']
        self.assertIn(sg_done, [s['subgoalId'] for s in n2_folded['subgoals']])
        self.assertIn(m_folded, [m['id'] for m in n2_folded['memories']])

        # Anchor on fact_id f_linked (depth 1 -> m_mine; depth 2 -> sg_mine & m_followup)
        nf = self.call('graph_neighbors', {'anchorId': f_linked, 'depth': 2}, role='worker', worker='worker-1')['result']
        self.assertEqual(nf['anchor']['kind'], 'fact')
        self.assertEqual([m['id'] for m in nf['memories']], [m_mine, m_followup])
        self.assertEqual([s['subgoalId'] for s in nf['subgoals']], [sg_mine])

        # Inventory-backed read matches POSIX read identically
        inv = r.inventory(self.shared, _shared=True)
        self.assertEqual(
            gnav.graph_neighbors(self.shared, sg_mine, depth=2, inventory=inv),
            n2,
        )

    # 4. Role isolation, Verifier forbidden, invalid/revoked/missing anchor errors
    def test_role_permissions_verifier_isolation_and_error_codes(self):
        f1 = self.submit_fact('perm-f1')['fact_id']
        f_rev = self.submit_fact('perm-rev')['fact_id']
        self.assertTrue(self.call('fact_revoke', {'fact_id': f_rev, 'reason': 'retire'})['ok'])

        # Verifier is strictly forbidden
        for op, args in [
            ('fact_graph_map', {}),
            ('graph_neighbors', {'anchorId': f1}),
        ]:
            res = self.call(op, args, role='verifier', author='verifier')
            self.assertFalse(res['ok'], op)
            self.assertEqual(res['error']['code'], 'forbidden', op)

        # Error codes on bad/missing/revoked anchors and bad depth
        self.assertEqual(self.call('graph_neighbors', {'anchorId': f_rev})['error']['code'], 'revoked')
        self.assertEqual(self.call('graph_neighbors', {'anchorId': 'f' * 16})['error']['code'], 'not_found')
        self.assertEqual(self.call('graph_neighbors', {'anchorId': 'sg-9999'})['error']['code'], 'not_found')
        self.assertEqual(self.call('graph_neighbors', {'anchorId': 'bad'})['error']['code'], 'invalid_request')
        self.assertEqual(self.call('graph_neighbors', {'anchorId': f1, 'depth': 3})['error']['code'], 'invalid_request')
        self.assertEqual(self.call('graph_neighbors', {'anchorId': f1, 'depth': 0})['error']['code'], 'invalid_request')
        self.assertEqual(self.call('graph_neighbors', {'anchorId': f1, 'depth': True})['error']['code'], 'invalid_request')

    # 5. Strict 32 KiB guardrails on both fact_graph_map and graph_neighbors
    def test_32kib_guardrails_on_map_and_neighbors(self):
        # Create 220 facts directly in shared/fact_graph/facts (fast synthetic fixture)
        facts_dir = self.shared / 'fact_graph' / 'facts'
        facts_dir.mkdir(parents=True, exist_ok=True)
        prev = None
        pinned_id = f'{0:016x}'
        for i in range(220):
            fid = f'{i:016x}'
            preds = [prev] if prev is not None and i > 10 else []
            raw = (
                f'---\nfact_id: {fid}\nproblem_id: project-a\nauthor: worker-1\n'
                f'timestamp_utc: 2026-12-06T00:00:00+00:00\npredecessors: {json.dumps(preds)}\n'
                f'glossary_introduces: {{}}\nexternal_refs: []\n---\n\n'
                f'## statement\nSynthetic statement {i:03d} ' + ('S' * 160) + '\n\n'
                f'## proof\nSECRET_PROOF_{i:03d}\n'
            )
            (facts_dir / f'{fid}.md').write_text(raw, encoding='utf-8')
            prev = fid

        # Pin depth-0 fact 0000...0000 via an active subgoal
        sg_pin = self.call('subgoal_create', {
            'title': 'Depends on pinned root', 'dependsOnFactIds': [pinned_id],
        })['result']['subgoal']['subgoalId']

        m = self.call('fact_graph_map', {}, role='worker', worker='worker-1')['result']
        self.assertTrue(m['truncated'])
        self.assertEqual(m['counts']['facts'], 220)
        self.assertGreater(m['omitted']['facts'], 0)
        self.assertLessEqual(len(r.encoded(m)), mem.MODEL_TOOL_TEXT_BYTES)
        returned_fids = {f['fact_id'] for f in m['facts']}
        # Pinned dependency fact and deepest frontier fact are retained
        self.assertIn(pinned_id, returned_fids)
        self.assertIn(f'{219:016x}', returned_fids)

        # Attach 140 memories with 280B claims to sg_pin -> graph_neighbors trims <= 32 KiB
        gm = GlobalMemory(self.shared)
        for i in range(140):
            gm.append(
                'dead_end',
                f'Synthetic dead end {i:03d} ' + ('C' * 260),
                'SECRET_EV_LARGE',
                'worker-1',
                links={'subgoal': sg_pin},
            )
        nbrs = self.call('graph_neighbors', {'anchorId': sg_pin, 'depth': 1}, role='worker', worker='worker-1')['result']
        self.assertTrue(nbrs['truncated'])
        self.assertEqual(nbrs['counts']['memories'], 140)
        self.assertLess(len(nbrs['memories']), 140)
        self.assertLessEqual(len(r.encoded(nbrs)), mem.MODEL_TOOL_TEXT_BYTES)
        # Edges only reference kept nodes
        kept_ids = {sg_pin} | {f['fact_id'] for f in nbrs['facts']} | {s['subgoalId'] for s in nbrs['subgoals']} | {x['id'] for x in nbrs['memories']}
        for edge in nbrs['edges']:
            self.assertIn(edge['from'], kept_ids)
            self.assertIn(edge['to'], kept_ids)


if __name__ == '__main__':
    unittest.main()
