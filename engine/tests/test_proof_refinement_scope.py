"""Unit tests for Phase 2B Proof Refinement hard closure isolation in Python Core."""
from __future__ import annotations

import tempfile
import unittest
import uuid
from pathlib import Path

from hana_math_engine import research
from hana_math_engine.core.factgraph import FactGraph


def _dispatch(
    data_dir: Path,
    project_id: str,
    op: str,
    args: dict,
    *,
    role: str = 'worker',
    run_id: str | None = None,
    refinement_scope: dict | None = None,
    verification: dict | None = None,
) -> dict:
    req = {
        'schemaVersion': 1,
        'requestId': str(uuid.uuid4()),
        'operation': op,
        'arguments': args,
        'context': {
            'projectId': project_id,
            'runId': run_id or f'run-{uuid.uuid4().hex[:8]}',
            'author': f'saved-{role}',
            'role': role,
            **({'workerId': 'worker-1'} if role == 'worker' else {}),
        },
    }
    if refinement_scope is not None:
        req['refinementScope'] = refinement_scope
    if verification is not None:
        req['verification'] = verification
    return research.dispatch(data_dir, req)


def _accept_report() -> dict:
    return {
        'verdict': 'correct',
        'verification_report': {
            'summary': 'Verified synthetic refinement proof.',
            'critical_errors': [],
            'gaps': [],
        },
        'repair_hints': '',
    }


class TestProofRefinementScope(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name).resolve()
        self.project_id = 'project-ref-scope-test'
        self.shared_root = self.data_dir / 'context' / 'projects' / self.project_id / 'shared'
        self.shared_root.mkdir(parents=True, exist_ok=True)

        fg = FactGraph(self.shared_root)
        # In-closure chain: f_base -> f_mid -> f_root
        self.f_base = fg.add(
            problem_id=self.project_id, author='worker-1',
            statement='Base axiom for refinement scope test (ALPHA_TOKEN).',
            proof='Axiomatic foundation.',
        )
        self.f_mid = fg.add(
            problem_id=self.project_id, author='worker-1',
            statement='Intermediate technical lemma to bypass (BETA_TOKEN).',
            proof='Follows from base.',
            predecessors=[self.f_base],
        )
        self.f_root = fg.add(
            problem_id=self.project_id, author='worker-1',
            statement='Target theorem of original closure (GAMMA_TOKEN).',
            proof='Follows from intermediate lemma.',
            predecessors=[self.f_mid],
        )
        # Out-of-closure fact with an unimported ancestor
        self.f_outside_base = fg.add(
            problem_id=self.project_id, author='worker-2',
            statement='Unimported external foundation (OUTSIDE_BASE_TOKEN).',
            proof='Independent lemma.',
        )
        self.f_outside = fg.add(
            problem_id=self.project_id, author='worker-2',
            statement='Unimported external theorem (OUTSIDE_TOKEN).',
            proof='Uses unimported external foundation.',
            predecessors=[self.f_outside_base],
        )

        # Seed original project Global Memory & Subgoal to verify isolation
        gm_res = _dispatch(
            self.data_dir, self.project_id, 'gm_add',
            {'kind': 'direction', 'claim': 'Original project secret finding SECRET_GM_TOKEN.'},
            role='main',
        )
        self.assertTrue(gm_res['ok'], gm_res)
        self.gm_id = gm_res['result']['id']
        sg_res = _dispatch(
            self.data_dir, self.project_id, 'subgoal_create',
            {'title': 'Original project subgoal', 'description': 'Should be isolated.'},
            role='main',
        )
        self.assertTrue(sg_res['ok'], sg_res)
        self.subgoal_id = sg_res['result']['subgoal']['subgoalId']

        self.scope = {
            'branchId': 'rb-scope-1',
            'allowedFactIds': [self.f_base, self.f_mid, self.f_root],
            'forbiddenFactIds': [self.f_mid],
        }

    def tearDown(self):
        self._tmp.cleanup()

    def test_fact_get_blocks_out_of_scope_and_allows_in_scope(self):
        ok_res = _dispatch(
            self.data_dir, self.project_id, 'fact_get',
            {'fact_id': self.f_base}, refinement_scope=self.scope,
        )
        self.assertTrue(ok_res['ok'], ok_res)
        self.assertEqual(ok_res['result']['fact_id'], self.f_base)

        blocked = _dispatch(
            self.data_dir, self.project_id, 'fact_get',
            {'fact_id': self.f_outside}, refinement_scope=self.scope,
        )
        self.assertFalse(blocked['ok'])
        self.assertEqual(blocked['error']['code'], 'fact_out_of_refinement_scope')

        # Unscoped read (Explorer / Main L4) still sees full project
        unscoped = _dispatch(
            self.data_dir, self.project_id, 'fact_get',
            {'fact_id': self.f_outside}, role='main', refinement_scope=None,
        )
        self.assertTrue(unscoped['ok'], unscoped)

    def test_fact_search_list_and_graph_nav_strictly_filtered(self):
        # fact_search omits OUTSIDE_TOKEN
        s_out = _dispatch(
            self.data_dir, self.project_id, 'fact_search',
            {'query': 'OUTSIDE_TOKEN', 'limit': 10}, refinement_scope=self.scope,
        )
        self.assertTrue(s_out['ok'], s_out)
        self.assertEqual(s_out['result']['results'], [])

        s_in = _dispatch(
            self.data_dir, self.project_id, 'fact_search',
            {'query': 'ALPHA_TOKEN', 'limit': 10}, refinement_scope=self.scope,
        )
        self.assertTrue(s_in['ok'], s_in)
        self.assertEqual([i['fact_id'] for i in s_in['result']['results']], [self.f_base])

        # fact_list & fact_list_page omit out-of-scope facts
        lst = _dispatch(
            self.data_dir, self.project_id, 'fact_list',
            {}, refinement_scope=self.scope,
        )
        self.assertTrue(lst['ok'], lst)
        self.assertEqual(
            {f['fact_id'] for f in lst['result']['facts']},
            {self.f_base, self.f_mid, self.f_root},
        )
        page = _dispatch(
            self.data_dir, self.project_id, 'fact_list_page',
            {}, refinement_scope=self.scope,
        )
        self.assertTrue(page['ok'], page)
        self.assertEqual(page['result']['page']['total'], 3)

        # fact_graph_map hides out-of-scope facts AND original project subgoals
        gmap = _dispatch(
            self.data_dir, self.project_id, 'fact_graph_map',
            {'include_solved_subgoals': True}, refinement_scope=self.scope,
        )
        self.assertTrue(gmap['ok'], gmap)
        self.assertEqual(
            {f['fact_id'] for f in gmap['result']['facts']},
            {self.f_base, self.f_mid, self.f_root},
        )
        self.assertEqual(gmap['result']['activeSubgoals'], [])
        self.assertEqual(gmap['result']['counts']['activeSubgoals'], 0)

        # graph_neighbors rejects out-of-scope fact anchor and subgoal anchor
        nb_out = _dispatch(
            self.data_dir, self.project_id, 'graph_neighbors',
            {'anchorId': self.f_outside, 'depth': 1}, refinement_scope=self.scope,
        )
        self.assertFalse(nb_out['ok'])
        self.assertEqual(nb_out['error']['code'], 'fact_out_of_refinement_scope')

        nb_sg = _dispatch(
            self.data_dir, self.project_id, 'graph_neighbors',
            {'anchorId': self.subgoal_id, 'depth': 1}, refinement_scope=self.scope,
        )
        self.assertFalse(nb_sg['ok'])
        self.assertEqual(nb_sg['error']['code'], 'refinement_subgoal_isolated')

        nb_in = _dispatch(
            self.data_dir, self.project_id, 'graph_neighbors',
            {'anchorId': self.f_base, 'depth': 2}, refinement_scope=self.scope,
        )
        self.assertTrue(nb_in['ok'], nb_in)
        self.assertEqual(nb_in['result']['subgoals'], [])
        self.assertEqual(nb_in['result']['memories'], [])

    def test_global_memory_and_subgoals_isolated_in_refinement(self):
        for op, args in [
            ('gm_add', {'kind': 'direction', 'claim': 'Leak attempt'}),
            ('gm_recent', {'limit': 5}),
            ('gm_search', {'query': 'SECRET_GM_TOKEN'}),
            ('gm_get', {'id': self.gm_id}),
        ]:
            res = _dispatch(
                self.data_dir, self.project_id, op, args, refinement_scope=self.scope,
            )
            self.assertFalse(res['ok'], f'{op} should be blocked')
            self.assertEqual(res['error']['code'], 'refinement_memory_isolated')

        for op, args in [
            ('subgoal_list', {}),
            ('subgoal_get', {'subgoalId': self.subgoal_id}),
            ('subgoal_create', {'title': 'Attempted subgoal write from scoped worker'}),
        ]:
            res = _dispatch(
                self.data_dir, self.project_id, op, args, refinement_scope=self.scope,
            )
            self.assertFalse(res['ok'], f'{op} should be blocked')
            self.assertEqual(res['error']['code'], 'refinement_subgoal_isolated')

    def test_prepare_and_fact_submit_enforce_direct_and_transitive_scope(self):
        # 1. Direct out-of-scope predecessor rejected
        cand_out = {
            'statement': 'Direct out-of-scope citation attempt.',
            'proof': 'Cites an unimported fact directly.',
            'predecessors': [self.f_outside],
        }
        p_out = _dispatch(
            self.data_dir, self.project_id, 'prepare_submission',
            cand_out, refinement_scope=self.scope,
        )
        self.assertFalse(p_out['ok'])
        self.assertEqual(p_out['error']['code'], 'predecessor_out_of_refinement_scope')

        # 2. Direct forbidden predecessor rejected
        cand_forbid = {
            'statement': 'Direct forbidden predecessor attempt.',
            'proof': 'Cites forbidden intermediate lemma.',
            'predecessors': [self.f_mid],
        }
        p_forbid = _dispatch(
            self.data_dir, self.project_id, 'prepare_submission',
            cand_forbid, refinement_scope=self.scope,
        )
        self.assertFalse(p_forbid['ok'])
        self.assertEqual(p_forbid['error']['code'], 'predecessor_forbidden_in_refinement')

        # 3. Transitive forbidden predecessor rejected (citing f_root which depends on forbidden f_mid!)
        cand_trans_forbid = {
            'statement': 'Transitive forbidden predecessor attempt.',
            'proof': 'Cites f_root which transitively depends on forbidden f_mid.',
            'predecessors': [self.f_root],
        }
        p_trans = _dispatch(
            self.data_dir, self.project_id, 'prepare_submission',
            cand_trans_forbid, refinement_scope=self.scope,
        )
        self.assertFalse(p_trans['ok'])
        self.assertEqual(p_trans['error']['code'], 'predecessor_forbidden_in_refinement')

        # 4. Partial import without transitive closure rejected (allowed contains f_outside but NOT f_outside_base)
        partial_scope = {
            'branchId': 'rb-scope-1',
            'allowedFactIds': [self.f_base, self.f_outside],
            'forbiddenFactIds': [],
        }
        p_partial = _dispatch(
            self.data_dir, self.project_id, 'prepare_submission',
            cand_out, refinement_scope=partial_scope,
        )
        self.assertFalse(p_partial['ok'])
        self.assertEqual(p_partial['error']['code'], 'predecessor_out_of_refinement_scope')

        # 5. Valid in-scope predecessor (f_base) passes prepare_submission AND fact_submit without touching original GM!
        same_run = 'run-ref-submit-ok'
        cand_ok = {
            'statement': 'Direct bypass theorem from base without intermediate lemma.',
            'proof': 'Short direct derivation from f_base.',
            'predecessors': [self.f_base],
            'source_id': self.gm_id,  # must NOT mutate original GM status when refinementScope is active
        }
        prep = _dispatch(
            self.data_dir, self.project_id, 'prepare_submission',
            cand_ok, run_id=same_run, refinement_scope=self.scope,
        )
        self.assertTrue(prep['ok'], prep)
        submit = _dispatch(
            self.data_dir, self.project_id, 'fact_submit',
            cand_ok,
            run_id=same_run,
            refinement_scope=self.scope,
            verification={
                'candidateDigest': prep['result']['candidateDigest'],
                'predecessorDigests': prep['result']['predecessorDigests'],
                'verifierSessionId': 'verifier-session-1',
                'report': _accept_report(),
            },
        )
        self.assertTrue(submit['ok'], submit)
        self.assertTrue(submit['result']['accepted'])
        self.assertIsInstance(submit['result']['fact_id'], str)

        # Verify original GM entry was NOT mutated to 'verified' AND shared/global_memory/ received ZERO writes
        gm_check = _dispatch(
            self.data_dir, self.project_id, 'gm_get',
            {'id': self.gm_id}, role='main', refinement_scope=None,
        )
        self.assertTrue(gm_check['ok'], gm_check)
        self.assertNotEqual(gm_check['result'].get('status'), 'verified')
        self.assertFalse((self.shared_root / 'global_memory' / 'verification.jsonl').exists())
        branch_audit = self.shared_root / 'refinement_audit' / self.scope['branchId'] / 'global_memory' / 'verification.jsonl'
        self.assertTrue(branch_audit.exists())
        self.assertIn(submit['result']['fact_id'], branch_audit.read_text('utf-8'))

        # 6. Even if prepare_submission was done unscoped, fact_submit with scope STILL rejects forbidden predecessors
        forbid_run = 'run-ref-submit-forbid'
        prep_unscoped = _dispatch(
            self.data_dir, self.project_id, 'prepare_submission',
            cand_trans_forbid, run_id=forbid_run, refinement_scope=None,
        )
        self.assertTrue(prep_unscoped['ok'], prep_unscoped)
        submit_forbid = _dispatch(
            self.data_dir, self.project_id, 'fact_submit',
            cand_trans_forbid,
            run_id=forbid_run,
            refinement_scope=self.scope,
            verification={
                'candidateDigest': prep_unscoped['result']['candidateDigest'],
                'predecessorDigests': prep_unscoped['result']['predecessorDigests'],
                'verifierSessionId': 'verifier-session-2',
                'report': _accept_report(),
            },
        )
        self.assertFalse(submit_forbid['ok'])
        self.assertEqual(submit_forbid['error']['code'], 'predecessor_forbidden_in_refinement')


if __name__ == '__main__':
    unittest.main()
