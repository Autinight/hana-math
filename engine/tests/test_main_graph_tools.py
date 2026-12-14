"""Unit and dispatcher tests for Main's 5 deterministic read-only graph tools
(fact_closure, fact_diff, fact_prune_preview, fact_frontier, fact_pruned_search)
and dashboard pruned_facts / pruned_count reporting."""

from __future__ import annotations

from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine.research import dispatch


def _req(op: str, project_id: str, args: dict, *, role: str = 'main', author: str = 'main') -> dict:
    return {
        'schemaVersion': 1,
        'requestId': str(uuid.uuid4()),
        'operation': op,
        'context': {
            'projectId': project_id,
            'runId': 'run-graph-tools-1',
            'role': role,
            'author': author,
        },
        'arguments': args,
    }


def _add_fact(fg: FactGraph, pid: str, statement: str, proof: str, preds: list[str] | None = None, author: str = 'worker-1') -> str:
    return fg.add(
        problem_id=pid,
        statement=statement,
        proof=proof,
        author=author,
        predecessors=list(preds or []),
    )


class TestMainGraphTools(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name).resolve()
        self.project_id = 'project-graph-tools'
        self.shared = self.data_dir / 'context' / 'projects' / self.project_id / 'shared'
        (self.shared / 'fact_graph' / 'facts').mkdir(parents=True, exist_ok=True)
        (self.shared / 'fact_graph' / '_revoked').mkdir(parents=True, exist_ok=True)
        (self.shared / 'global_memory').mkdir(parents=True, exist_ok=True)
        self.fg = FactGraph(self.shared)

    def tearDown(self):
        self._tmp.cleanup()

    def test_fact_closure_topological_order_size_depth_and_proof_chars(self):
        # A -> B -> D -> F, C -> B, E -> D
        a = _add_fact(self.fg, self.project_id, 'Axiom A.', 'Proof of A.')
        c = _add_fact(self.fg, self.project_id, 'Axiom C.', 'Proof of C.')
        b = _add_fact(self.fg, self.project_id, 'Lemma B.', 'Proof of B.', [a, c])
        e = _add_fact(self.fg, self.project_id, 'Lemma E.', 'Proof of E.')
        d = _add_fact(self.fg, self.project_id, 'Lemma D.', 'Proof of D.', [b, e])
        f = _add_fact(self.fg, self.project_id, 'Theorem F.', 'Proof of F.', [d])
        unrelated = _add_fact(self.fg, self.project_id, 'Unrelated U.', 'Proof of U.')

        resp = dispatch(self.data_dir, _req('fact_closure', self.project_id, {'fact_ids': [f]}))
        self.assertTrue(resp['ok'], resp)
        res = resp['result']
        self.assertEqual(res['size'], 6)
        self.assertEqual(res['depth'], 3)
        self.assertEqual(set(res['closure']), {a, b, c, d, e, f})
        self.assertNotIn(unrelated, res['closure'])
        # Verify topological order: every predecessor appears before its dependent
        pos = {fid: idx for idx, fid in enumerate(res['closure'])}
        self.assertLess(pos[a], pos[b])
        self.assertLess(pos[c], pos[b])
        self.assertLess(pos[b], pos[d])
        self.assertLess(pos[e], pos[d])
        self.assertLess(pos[d], pos[f])
        self.assertEqual(res['proof_chars'], sum(len(f'Proof of {x}.') for x in 'ABCDEF'))

        # Non-main role rejected
        worker_resp = dispatch(self.data_dir, _req('fact_closure', self.project_id, {'fact_ids': [f]}, role='worker', author='worker-1'))
        self.assertFalse(worker_resp['ok'])
        self.assertEqual(worker_resp['error']['code'], 'forbidden')

    def test_fact_diff_compares_two_routes_with_overlap_and_metrics(self):
        # Shared base A -> B; Route F: B -> C -> F; Route G: B -> G (shorter)
        a = _add_fact(self.fg, self.project_id, 'Base A.', 'A' * 100)
        b = _add_fact(self.fg, self.project_id, 'Shared B.', 'B' * 200, [a])
        c = _add_fact(self.fg, self.project_id, 'Detour C.', 'C' * 500, [b])
        f = _add_fact(self.fg, self.project_id, 'Route F.', 'F' * 400, [c])
        g = _add_fact(self.fg, self.project_id, 'Direct Route G.', 'G' * 250, [b])

        resp = dispatch(self.data_dir, _req('fact_diff', self.project_id, {'left': [f], 'right': [g]}))
        self.assertTrue(resp['ok'], resp)
        res = resp['result']
        self.assertEqual(res['shared_count'], 2)
        self.assertEqual(res['left_only_count'], 2)
        self.assertEqual(res['right_only_count'], 1)
        self.assertEqual(set(res['shared']), {a, b})
        self.assertEqual(set(res['left_only']), {c, f})
        self.assertEqual(res['right_only'], [g])
        self.assertEqual(res['metrics']['left'], {
            'total_facts': 4, 'shared_facts': 2, 'unique_facts': 2, 'depth': 3, 'proof_chars': 1200,
        })
        self.assertEqual(res['metrics']['right'], {
            'total_facts': 3, 'shared_facts': 2, 'unique_facts': 1, 'depth': 2, 'proof_chars': 550,
        })
        self.assertEqual(res['delta'], {'total_facts': -1, 'depth': -1, 'proof_chars': -650})

    def test_fact_prune_preview_computes_exact_prunable_suffix_and_executes_cleanly(self):
        # A -> B -> C -> D -> F, and B -> E -> G
        a = _add_fact(self.fg, self.project_id, 'Base A.', 'Proof A.')
        b = _add_fact(self.fg, self.project_id, 'Branch point B.', 'Proof B.', [a])
        c = _add_fact(self.fg, self.project_id, 'Dead C.', 'Proof C.', [b])
        d = _add_fact(self.fg, self.project_id, 'Dead D.', 'Proof D.', [c])
        f = _add_fact(self.fg, self.project_id, 'Dead tip F.', 'Proof F.', [d])
        e = _add_fact(self.fg, self.project_id, 'Live E.', 'Proof E.', [b])
        g = _add_fact(self.fg, self.project_id, 'Live tip G.', 'Proof G.', [e])

        # Preview pruning F stops at shared boundary B
        prev = dispatch(self.data_dir, _req('fact_prune_preview', self.project_id, {'fact_ids': [f]}))
        self.assertTrue(prev['ok'], prev)
        res = prev['result']
        self.assertEqual(res['prunable'], [c, d, f])
        self.assertEqual(res['shared_boundary'], [b])
        self.assertEqual(res['count'], 3)
        self.assertEqual(res['blocked_by_dependents'], [])

        # Previewing an interior node B reports active dependents and prunes nothing
        interior = dispatch(self.data_dir, _req('fact_prune_preview', self.project_id, {'fact_ids': [b]}))
        self.assertTrue(interior['ok'], interior)
        self.assertEqual(interior['result']['prunable'], [])
        self.assertEqual(len(interior['result']['blocked_by_dependents']), 1)
        self.assertEqual(set(interior['result']['blocked_by_dependents'][0]['active_dependents']), {c, e})

        # Passing preview.prunable directly to fact_prune succeeds cleanly
        pruned = dispatch(self.data_dir, _req('fact_prune', self.project_id, {
            'fact_ids': res['prunable'],
            'reason': 'Abandoned dead route in favor of G',
            'replaced_by': [g],
        }))
        self.assertTrue(pruned['ok'], pruned)
        self.assertEqual(set(pruned['result']['pruned']), {c, d, f})

        # Dashboard overview & factgraph immediately report pruned_facts == 3 / pruned_count == 3
        ov_req = _req('dashboard_memory', self.project_id, {'view': 'overview'})
        ov_req['context']['runId'] = f'control-{uuid.uuid4()}'
        ov = dispatch(self.data_dir, ov_req)
        self.assertTrue(ov['ok'], ov)
        self.assertEqual(ov['result']['data']['facts'], 4)
        self.assertEqual(ov['result']['data']['pruned_facts'], 3)

        fg_req = _req('dashboard_factgraph', self.project_id, {})
        fg_req['context']['runId'] = f'control-{uuid.uuid4()}'
        fg_resp = dispatch(self.data_dir, fg_req)
        self.assertTrue(fg_resp['ok'], fg_resp)
        self.assertEqual(fg_resp['result']['graph']['pruned_count'], 3)

        # fact_pruned_search finds pruned F and computes exact restore_requires = [c, d]
        search = dispatch(self.data_dir, _req('fact_pruned_search', self.project_id, {'query': 'Dead tip'}))
        self.assertTrue(search['ok'], search)
        sres = search['result']
        self.assertEqual(sres['total_pruned'], 3)
        hit = next(item for item in sres['results'] if item['fact_id'] == f)
        self.assertEqual(hit['reason'], 'Abandoned dead route in favor of G')
        self.assertEqual(hit['replaced_by'], [g])
        self.assertEqual(hit['predecessors'], [d])
        self.assertTrue(hit['restorable'])
        self.assertEqual(hit['restore_requires'], [c, d])

        # Passing [restore_requires..., f] to fact_unprune restores cleanly
        restored = dispatch(self.data_dir, _req('fact_unprune', self.project_id, {
            'fact_ids': [*hit['restore_requires'], f],
            'reason': 'Reopening branch',
        }))
        self.assertTrue(restored['ok'], restored)
        self.assertEqual(set(restored['result']['unpruned']), {c, d, f})

    def test_fact_frontier_lists_maximal_facts_sorted_by_closure_size(self):
        a = _add_fact(self.fg, self.project_id, 'Curvature seed A.', 'Proof A.')
        b = _add_fact(self.fg, self.project_id, 'Curvature bound B.', 'Proof B.', [a])
        c = _add_fact(self.fg, self.project_id, 'Lifetime bound C.', 'Proof C.', [b])
        x = _add_fact(self.fg, self.project_id, 'Symmetry X.', 'Proof X.')

        sg = dispatch(self.data_dir, _req('subgoal_create', self.project_id, {
            'title': 'Lifetime milestone',
            'description': 'Prove lifetime bound.',
        }))
        sg_id = sg['result']['subgoal']['subgoalId']
        dispatch(self.data_dir, _req('subgoal_solve', self.project_id, {
            'subgoalId': sg_id,
            'factIds': [c],
        }))

        resp = dispatch(self.data_dir, _req('fact_frontier', self.project_id, {}))
        self.assertTrue(resp['ok'], resp)
        res = resp['result']
        self.assertEqual(res['total_active_facts'], 4)
        self.assertEqual(res['frontier_count'], 2)
        self.assertEqual([e['fact_id'] for e in res['frontier']], [c, x])
        self.assertEqual(res['frontier'][0]['closure_size'], 3)
        self.assertEqual(res['frontier'][0]['depth'], 2)
        self.assertEqual(res['frontier'][0]['subgoals'], [sg_id])
        self.assertEqual(res['frontier'][1]['closure_size'], 1)
        self.assertEqual(res['frontier'][1]['depth'], 0)


if __name__ == '__main__':
    unittest.main()
