"""Phase 2E Python Core dashboard tests:
- inventory_revision tracks global_memory/_status.jsonl and shared/subgoals.json across all views
- dashboard_memory merges _status.jsonl latest status/fact_id and keeps full audit history + links.subgoal
- dashboard_memory overview adds subgoal_counts when subgoals.json exists, omits for legacy projects
- dashboard_factgraph projects flat subgoal DAG overlay (full and paginated index modes) while keeping legacy projects unchanged
"""
from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine.core.global_memory import GlobalMemory
from hana_math_engine import dashboard_memory, research


class DashboardPhase2ETests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name).resolve()
        self.project = 'project-2e'
        self.shared = self.data / 'context/projects' / self.project / 'shared'
        self.shared.mkdir(parents=True)

    def _req(self, op, args, *, role='main', control=True):
        return {
            'schemaVersion': 1,
            'requestId': str(uuid.uuid4()),
            'operation': op,
            'arguments': args,
            'context': {
                'projectId': self.project,
                'runId': f'control-{uuid.uuid4()}' if control else 'run-worker-1',
                'author': 'main' if role == 'main' else 'worker-1',
                'role': role,
                **({'workerId': 'worker-1'} if role == 'worker' else {}),
            },
        }

    def _call(self, op, args, *, role='main', control=True):
        reply = research.dispatch(self.data, self._req(op, args, role=role, control=control))
        self.assertTrue(reply['ok'], reply)
        return reply['result']

    def test_status_merging_and_subgoal_counts_and_inventory_revision(self):
        fg = FactGraph(self.shared)
        gm = GlobalMemory(self.shared)
        f1 = fg.add(problem_id=self.project, author='worker-1', statement='Base lemma $x^2 \\ge 0$', proof='Trivial square.')
        f2 = fg.add(problem_id=self.project, author='worker-2', statement='Followup bound', proof='Uses base lemma.', predecessors=[f1])
        e_draft = gm.append('conclusion', 'Draft claim for sg-1', 'Draft proof body', 'worker-1', links={'subgoal': 'sg-1'})
        e_plain = gm.append('conclusion', 'Other open claim', 'Open proof body', 'worker-2', links={'subgoal': 'sg-2'})
        gm.append('master_guidance', 'Guidance v1', 'First strategy', 'main')
        gm.append('master_guidance', 'Guidance v2', 'Second strategy', 'main')
        gm.append('verification', 'Verified base', 'Looks good', 'verifier', verdict='correct', fact_id=f1)

        # Before subgoals.json exists: overview omits subgoal_counts (legacy compatibility)
        ov0 = self._call('dashboard_memory', {'view': 'overview', 'terminal': True})
        self.assertNotIn('subgoal_counts', ov0['data'])
        self.assertEqual(ov0['data']['channel_counts']['master_guidance'], 2)
        self.assertEqual(ov0['data']['verdicts'], {'correct': 1})
        rev0 = ov0['inventoryRevision']

        # Before _status.jsonl update: e_draft has original unverified status
        ch0 = self._call('dashboard_memory', {'view': 'channel', 'kind': 'conclusion', 'terminal': True})
        self.assertEqual(ch0['inventoryRevision'], rev0)
        by_id0 = {e['id']: e for e in ch0['data']['entries']}
        self.assertEqual(by_id0[e_draft]['status'], 'unverified')
        self.assertEqual(by_id0[e_draft]['links'], {'subgoal': 'sg-1'})

        # Write _status.jsonl promotion -> inventoryRevision changes & channel view shows merged verified + fact_id
        gm.set_status(e_draft, 'verified', fact_id=f1)
        ch1 = self._call('dashboard_memory', {'view': 'channel', 'kind': 'conclusion', 'terminal': True})
        rev1 = ch1['inventoryRevision']
        self.assertNotEqual(rev1, rev0)
        by_id1 = {e['id']: e for e in ch1['data']['entries']}
        self.assertEqual(len(by_id1), 2)
        self.assertEqual(by_id1[e_draft]['status'], 'verified')
        self.assertEqual(by_id1[e_draft]['fact_id'], f1)
        self.assertEqual(by_id1[e_plain]['status'], 'unverified')

        # All historical master_guidance & verification entries remain visible in dashboard channel views
        mg = self._call('dashboard_memory', {'view': 'channel', 'kind': 'master_guidance'})
        self.assertEqual(mg['data']['count'], 2)

        # Create subgoals via Core operations -> inventoryRevision changes & overview exposes subgoal_counts
        self._call('subgoal_create', {'subgoalId': 'sg-1', 'title': 'First step', 'description': 'Prove $f_1$'})
        self._call('subgoal_create', {
            'subgoalId': 'sg-2', 'title': 'Second step', 'description': 'Use $f_1$ and sg-1',
            'dependsOnFactIds': [f1], 'dependsOnSubgoalIds': ['sg-1'],
        })
        self._call('subgoal_create', {'subgoalId': 'sg-3', 'title': 'Dead end branch'})
        self._call('subgoal_solve', {'subgoalId': 'sg-1', 'factIds': [f1]})
        self._call('subgoal_abandon', {'subgoalId': 'sg-3', 'reason': 'Obstruction found'})

        ov2 = self._call('dashboard_memory', {'view': 'overview', 'terminal': True})
        rev2 = ov2['inventoryRevision']
        self.assertNotEqual(rev2, rev1)
        self.assertEqual(ov2['data']['subgoal_counts'], {
            'active': 1, 'solved': 1, 'abandoned': 1, 'delegated': 0, 'total': 3,
        })

        # Factgraph full mode & paginated index mode agree on subgoals + subgoal_edges + inventoryRevision
        fg_full = self._call('dashboard_factgraph', {'terminal': True})
        self.assertEqual(fg_full['inventoryRevision'], rev2)
        graph = fg_full['graph']
        self.assertEqual(len(graph['nodes']), 2)
        self.assertEqual(len(graph['edges']), 1)
        sg_by_id = {s['id']: s for s in graph['subgoals']}
        self.assertEqual(set(sg_by_id), {'sg-1', 'sg-2', 'sg-3'})
        self.assertEqual(sg_by_id['sg-1']['status'], 'solved')
        self.assertEqual(sg_by_id['sg-1']['solvedFactIds'], [f1])
        self.assertEqual(sg_by_id['sg-2']['status'], 'active')
        self.assertEqual(sg_by_id['sg-2']['depth'], 1)
        self.assertEqual(sg_by_id['sg-3']['status'], 'abandoned')
        self.assertEqual(sg_by_id['sg-3']['abandonedReason'], 'Obstruction found')
        self.assertIn({'source': f1, 'target': 'sg-2', 'kind': 'fact_to_subgoal'}, graph['subgoal_edges'])
        self.assertIn({'source': 'sg-1', 'target': 'sg-2', 'kind': 'subgoal_to_subgoal'}, graph['subgoal_edges'])
        self.assertIn({'source': 'sg-1', 'target': f1, 'kind': 'subgoal_solved_by'}, graph['subgoal_edges'])

        # Paginated index mode: offset=0 carries overlay, offset=1 omits duplicate overlay
        page0 = self._call('dashboard_factgraph', {'mode': 'index', 'offset': 0, 'limit': 1, 'terminal': True})
        self.assertEqual(page0['inventoryRevision'], rev2)
        self.assertEqual(len(page0['page']['subgoals']), 3)
        self.assertEqual(page0['page']['subgoal_edges'], graph['subgoal_edges'])
        page1 = self._call('dashboard_factgraph', {'mode': 'index', 'offset': 1, 'limit': 1, 'asOf': page0['asOf']})
        self.assertNotIn('subgoals', page1['page'])
        self.assertNotIn('subgoal_edges', page1['page'])

        # Revoking f1 mechanically reopens sg-1 and updates inventoryRevision + subgoal_counts + reopenCount
        revoked = self._call('fact_revoke', {'fact_id': f1, 'reason': 'Synthetic gap'})
        self.assertEqual(revoked['reopenedSubgoals'], ['sg-1'])
        ov3 = self._call('dashboard_memory', {'view': 'overview', 'terminal': True})
        self.assertNotEqual(ov3['inventoryRevision'], rev2)
        self.assertEqual(ov3['data']['subgoal_counts'], {
            'active': 2, 'solved': 0, 'abandoned': 1, 'delegated': 0, 'total': 3,
        })
        fg3 = self._call('dashboard_factgraph', {})
        sg3_by_id = {s['id']: s for s in fg3['graph']['subgoals']}
        self.assertEqual(sg3_by_id['sg-1']['status'], 'active')
        self.assertEqual(sg3_by_id['sg-1']['reopenCount'], 1)
        self.assertEqual(sg3_by_id['sg-1']['solvedFactIds'], [])
        # Closed edge for sg-1 -> f1 is removed once reopened & f1 revoked
        self.assertFalse(any(e['kind'] == 'subgoal_solved_by' for e in fg3['graph']['subgoal_edges']))

        # Check all 11 channels remain reported by inventory_revision consistently
        for kind, _ in dashboard_memory.CHANNELS:
            res = self._call('dashboard_memory', {'view': 'channel', 'kind': kind, 'terminal': True})
            self.assertEqual(res['inventoryRevision'], ov3['inventoryRevision'])

    def test_empty_facts_with_active_subgoals_and_index_mode(self):
        # Project with zero verified facts yet, but active subgoals created by Main
        self._call('subgoal_create', {'subgoalId': 'sg-init', 'title': 'Initial target', 'description': 'Before any fact exists'})
        fg_full = self._call('dashboard_factgraph', {})
        self.assertEqual(fg_full['graph']['nodes'], [])
        self.assertEqual(fg_full['graph']['edges'], [])
        self.assertEqual(len(fg_full['graph']['subgoals']), 1)
        self.assertEqual(fg_full['graph']['subgoals'][0]['id'], 'sg-init')
        self.assertEqual(fg_full['graph']['subgoal_edges'], [])

        fg_idx = self._call('dashboard_factgraph', {'mode': 'index', 'offset': 0, 'limit': 512})
        self.assertEqual(fg_idx['page']['total_nodes'], 0)
        self.assertEqual(len(fg_idx['page']['subgoals']), 1)
        self.assertEqual(fg_idx['page']['subgoals'][0]['id'], 'sg-init')

    def test_large_graph_index_mode_with_long_subgoal_descriptions_and_inventory_parity(self):
        from hana_math_engine import dashboard_factgraph, graph_nav, subgoal
        n_facts = 600
        ids = [f'{i:016x}' for i in range(1, n_facts + 1)]
        facts_dir = self.shared / 'fact_graph/facts'
        facts_dir.mkdir(parents=True, exist_ok=True)
        for idx, fid in enumerate(ids):
            preds = [ids[idx - 1]] if idx > 0 and idx % 50 != 0 else []
            raw = (
                f'---\nfact_id: {fid}\nproblem_id: {self.project}\nauthor: worker-1\n'
                f'predecessors: [{", ".join(preds)}]\nexternal_refs: []\n---\n\n'
                f'## statement\nSynthetic fact {idx}\n\n## proof\nProof {idx}.\n'
            )
            (facts_dir / f'{fid}.md').write_bytes(raw.encode('utf-8'))

        long_desc = 'D' * 2000
        self._call('subgoal_create', {
            'subgoalId': 'sg-large', 'title': 'Large graph frontier',
            'description': long_desc, 'dependsOnFactIds': [ids[0], ids[-1]],
        })
        p0 = self._call('dashboard_factgraph', {'mode': 'index', 'offset': 0, 'limit': 512})
        self.assertTrue(p0['page']['has_more'])
        self.assertEqual(len(p0['page']['subgoals']), 1)
        self.assertEqual(len(p0['page']['subgoals'][0]['description']), 600)
        self.assertLessEqual(len(research.encoded(p0['page'])), dashboard_factgraph.INDEX_PAGE_MAX_BYTES)
        p1 = self._call('dashboard_factgraph', {'mode': 'index', 'offset': p0['page']['next_offset'], 'limit': 512, 'asOf': p0['asOf']})
        self.assertNotIn('subgoals', p1['page'])
        self.assertNotIn('subgoal_edges', p1['page'])

        # Inventory-backed read parity (Windows read-only inventory snapshot path)
        inv = research.inventory(self.shared, _shared=True)
        self.assertEqual(subgoal.list_subgoals(self.shared)['subgoals'], subgoal.list_subgoals(Path('/nonexistent'), inventory=inv)['subgoals'])
        self.assertEqual(
            graph_nav.fact_graph_map(self.shared),
            graph_nav.fact_graph_map(Path('/nonexistent'), inventory=inv),
        )
        self.assertEqual(
            graph_nav.graph_neighbors(self.shared, 'sg-large', depth=1),
            graph_nav.graph_neighbors(Path('/nonexistent'), 'sg-large', depth=1, inventory=inv),
        )


if __name__ == '__main__':
    unittest.main()
