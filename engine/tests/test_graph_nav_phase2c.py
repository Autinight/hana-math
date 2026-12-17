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
            {k: v for k, v in res_with_solved.items() if k != 'version'},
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
            {k: v for k, v in n2.items() if k != 'version'},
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
        self.assertTrue(self.call('graph_neighbors', {'anchorId': f1, 'depth': 3})['ok'])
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
                f'timestamp_utc: 2026-12-06T00:00:00+00:00\npredecessors: [{", ".join(preds)}]\n'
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

        pages = self.read_all('fact_graph_map', {'mode': 'full'})
        self.assertGreater(len(pages), 1)
        self.assertTrue(all(page['counts']['facts'] == 220 for page in pages))
        returned_fids = [f['fact_id'] for page in pages for f in page['facts']]
        self.assertEqual(returned_fids, [f'{i:016x}' for i in range(220)])
        self.assertEqual(pages[-1]['activeSubgoals'][0]['dependsOnFactIds'], [pinned_id])

        # A dense one-hop neighborhood spans pages without losing memories or edges.
        gm = GlobalMemory(self.shared)
        for i in range(140):
            gm.append(
                'dead_end',
                f'Synthetic dead end {i:03d} ' + ('C' * 260),
                'SECRET_EV_LARGE',
                'worker-1',
                links={'subgoal': sg_pin},
            )
        pages = self.read_all('graph_neighbors', {'anchorId': sg_pin})
        self.assertGreater(len(pages), 1)
        self.assertEqual(pages[0]['counts']['memories'], 140)
        ids = {m['id'] for page in pages for m in page['memories']}
        self.assertEqual(len(ids), 140)
        edges = [e for page in pages for e in page['edges']]
        self.assertEqual(len(edges), pages[0]['counts']['edges'])
        self.assertEqual({e['from'] for e in edges if e['to'] == sg_pin}, ids)

    def read_all(self, op, args, worker='worker-1'):
        pages = []
        cursor = None
        while True:
            res = self.call(op, {**args, **({'cursor': cursor} if cursor else {})}, role='worker' if worker else 'main', worker=worker)
            self.assertTrue(res['ok'], res.get('error'))
            page = res['result']
            self.assertLessEqual(len(r.encoded(page)), mem.MODEL_TOOL_TEXT_BYTES)
            if cursor or page.get('hasMore'):
                self.assertFalse(page['complete'])
                self.assertEqual(page['hasMore'], page['nextCursor'] is not None)
                if pages:
                    self.assertEqual(page['version'], pages[0]['version'])
            pages.append(page)
            if not page.get('hasMore'):
                return pages
            self.assertNotEqual(cursor, page['nextCursor'])
            cursor = page['nextCursor']

    def test_directed_views_union_diff_and_only_bound_workers(self):
        e = self.submit_fact('E')['fact_id']
        d = self.submit_fact('D', predecessors=[e])['fact_id']
        c = self.submit_fact('C', predecessors=[d])['fact_id']
        b = self.submit_fact('B', predecessors=[c])['fact_id']
        a = self.submit_fact('A', predecessors=[c])['fact_id']
        isolated = self.submit_fact('island')['fact_id']
        note = self.call('gm_add', {'kind': 'direction', 'claim': 'α', 'links': {'fact_ids': [c]}})['result']['id']
        previous = r.inventory(self.shared, _shared=True)
        def neighbor(anchor, **kw):
            return self.read_all('graph_neighbors', {'anchorId': anchor, **kw})[0]
        result = neighbor(a, view='dependencies', depth=3)
        self.assertEqual(result['anchor']['node']['hop'], 0)
        self.assertEqual([(f['fact_id'], f['hop'], f['depth']) for f in result['facts']],
                         [(c, 1, 2), (d, 2, 1), (e, 3, 0)])
        self.assertEqual(result['memories'], [])
        self.assertEqual(neighbor(a, view='dependencies', depth=10**12)['facts'], result['facts'])
        self.assertEqual(neighbor(isolated, depth=10**12)['facts'], [])
        self.assertEqual({f['fact_id'] for f in neighbor(c, view='dependents')['facts']}, {a, b})
        notes = neighbor(c, view='notes')
        self.assertEqual(notes['facts'], [])
        self.assertEqual([m['id'] for m in notes['memories']], [note])
        self.assertEqual({f['fact_id'] for f in neighbor(c)['facts']}, {a, b, d})
        self.assertEqual([m['id'] for m in neighbor(c)['memories']], [note])
        self.assertEqual({f['fact_id'] for f in neighbor(a, depth=2)['facts']}, {b, c, d})
        self.assertEqual({(edge['from'], edge['to']) for edge in result['edges']}, {(a, c), (c, d), (d, e)})
        for op, args in [('fact_graph_map', {}), ('fact_closure', {'fact_ids': [a]})]:
            structures = self.read_all(op, args)
            self.assertEqual(structures, self.read_all(op, {**args, 'mode': 'structure'}))
            full = self.read_all(op, {**args, 'mode': 'full'})
            records = full[0]['nodes' if args else 'facts']
            self.assertTrue(all('Synthetic lemma' in row.pop('statement') for row in records))
            full[0]['mode'] = 'structure'
            self.assertEqual(structures, full)
            self.assertNotIn('statement', json.dumps(structures))
        self.assertEqual(structures[0]['closure'], [e, d, c, a])
        roots = {'fact_ids': [a, b]}
        union = self.read_all('fact_closure', roots)[0]
        self.assertEqual(union['closure'], [e, d, c, *sorted([a, b])])
        self.assertEqual(union['size'], 5)
        self.assertEqual(union['depth'], 3)
        compare = {'left': [a], 'right': [b]}
        diff = self.read_all('fact_diff', compare)[0]
        self.assertEqual(diff['shared'], [e, d, c])
        flipped = self.read_all('fact_diff', {'left': [b], 'right': [a]})[0]
        self.assertEqual((diff['left_only'], diff['right_only']), ([a], [b]))
        self.assertEqual((flipped['left_only'], flipped['right_only']), ([b], [a]))
        same = self.read_all('fact_diff', {'left': [a], 'right': [a]})[0]
        self.assertEqual((same['left_only'], same['right_only']), ([], []))
        for op, args in [('fact_closure', roots), ('fact_diff', compare)]:
            self.assertEqual(self.read_all(op, args), self.read_all(op, args, worker=None))
            for role in ('worker', 'verifier'):
                self.assertEqual(self.call(op, args, role=role)['error']['code'], 'forbidden')
            req = self.request(op, args, role='worker', worker='worker-1')
            req['refinementScope'] = {'branchId': 'branch', 'allowedFactIds': [a]}
            self.assertEqual(r.dispatch(self.data, req)['error']['code'], 'forbidden')
        self.assertTrue(self.call('fact_prune_preview', roots)['ok'])
        for bad in [{'mode': 'full'}, {'cursor': None}]:
            self.assertFalse(self.call('fact_prune_preview', {**roots, **bad})['ok'])
        for op in ('fact_prune_preview', 'fact_prune', 'fact_revoke', 'fact_frontier', 'fact_pruned_search'):
            self.assertFalse(self.call(op, roots, role='worker', worker='worker-1')['ok'])
        self.assertEqual(previous, r.inventory(self.shared, _shared=True))
        (self.shared / 'fact_graph/facts' / f'{d}.md').unlink()
        for op, args in [('fact_closure', roots), ('fact_diff', compare)]:
            denied = self.call(op, args, role='worker', worker='worker-1')
            self.assertEqual(denied['error']['code'], 'incomplete_closure')
            self.assertNotIn(d, str(denied))

    def test_unrelated_section_error_does_not_block_structure_or_local_reads(self):
        a = self.submit_fact('original')['fact_id']
        b = self.submit_fact('other')['fact_id']
        file = self.shared / 'fact_graph/facts' / f'{b}.md'
        file.write_text(file.read_text() + '\n## proof\nambiguous')
        self.assertTrue(self.call('fact_graph_map')['ok'])
        self.assertTrue(self.call('fact_closure', {'fact_ids': [a], 'mode': 'full'})['ok'])
        self.assertTrue(self.call('graph_neighbors', {'anchorId': a})['ok'])
        self.assertEqual(self.call('fact_closure', {'fact_ids': [b]})['error']['code'], 'invalid_fact')

    def test_long_statements_modes_cursors_graph_changes_and_complete_lists(self):
        fid = self.submit_fact('target')['fact_id']
        file = self.shared / 'fact_graph/facts' / f'{fid}.md'
        body = 'conormal ' + ('Σ "x" \n' * 7000) + '\n## Hypotheses\nonly at the boundary'
        file.write_text(file.read_text().replace('Synthetic lemma target about spectral gap', body))
        for op, args, alternate in [
            ('fact_graph_map', {'mode': 'full'}, {'mode': 'structure'}),
            ('graph_neighbors', {'anchorId': fid}, {'view': 'dependencies'}),
            ('graph_neighbors', {'anchorId': fid}, {'depth': 3}),
            ('fact_closure', {'fact_ids': [fid], 'mode': 'full'}, {'mode': 'structure'}),
            ('fact_search', {'query': 'conormal'}, {'query': 'boundary'}),
            ('fact_frontier', {}, {'limit': 2}),
        ]:
            worker = None if op == 'fact_frontier' else 'worker-1'
            pages = self.read_all(op, args, worker=worker)
            self.assertGreater(len(pages), 1)
            self.assertEqual(''.join(p['fragment']['text'] for p in pages), body)
            self.assertEqual(pages[0]['fragment']['field'], 'statement')
            if op == 'fact_closure':
                self.assertEqual([f for p in pages for f in p['closure']], [fid])
            cursor = pages[0]['nextCursor']
            for new, subject in [({**args, **alternate}, worker), (args, 'worker-2')]:
                denied = self.call(op, {**new, 'cursor': cursor}, role='worker' if subject else 'main', worker=subject)
                self.assertFalse(denied['ok'])
        mapping = self.read_all('fact_graph_map', {'mode': 'full'})
        self.submit_fact('new graph version')
        invalid = self.call('fact_graph_map', {'mode': 'full', 'cursor': mapping[0]['nextCursor']},
                            role='worker', worker='worker-1')
        self.assertEqual(invalid['error']['code'], 'invalid_cursor')

    def test_long_deep_closure_structure_and_diff_truncation(self):
        facts = self.shared / 'fact_graph/facts'
        facts.mkdir(parents=True)
        ids = [f'{i:016x}' for i in range(1800)]
        for i, fid in enumerate(ids):
            pred = ids[i-1] if i else ''
            (facts / f'{fid}.md').write_text(
                f'---\nfact_id: {fid}\npredecessors: [{pred}]\n---\n\n## statement\nX\n\n## proof\nY\n')
        for mode in ('structure', 'full'):
            pages = self.read_all('fact_closure', {'fact_ids': [ids[-1]], 'mode': mode})
            self.assertEqual([f for p in pages for f in p['closure']], ids)
            self.assertEqual([n['fact_id'] for p in pages for n in p['nodes']], ids)
            self.assertEqual(pages[-1]['proof_chars'], len(ids))
            self.assertEqual(pages[-1]['depth'], len(ids) - 1)
        diff = self.read_all('fact_diff', {'left': [ids[-1]], 'right': [ids[-1]]})[0]
        self.assertTrue(diff['truncated'])
        self.assertLess(len(diff['shared']), len(ids))
        self.assertEqual(diff['shared_count'], len(ids))
        self.assertNotIn('nextCursor', diff)


if __name__ == '__main__':
    unittest.main()
