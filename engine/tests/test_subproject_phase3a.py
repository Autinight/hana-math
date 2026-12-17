import copy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))

from hana_math_engine import research
from hana_math_engine import subgoal as sg
from hana_math_engine import subproject as sp


class SubprojectPhase3ATests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmp.name).resolve()
        self.parent_id = 'project-a1b2c3d4-0000-4000-8000-000000000001'
        self.child_id = 'project-f9e8d7c6-1111-4111-8111-111111111111'
        self.parent_shared = self.data_dir / 'context' / 'projects' / self.parent_id / 'shared'
        self.child_shared = self.data_dir / 'context' / 'projects' / self.child_id / 'shared'

    def tearDown(self):
        self.tmp.cleanup()

    def call(self, project_id, op, args, *, role='main', author='main', run_id='run-1',
             worker_id=None, verification=None):
        ctx = {'projectId': project_id, 'runId': run_id, 'role': role, 'author': author}
        if worker_id is not None:
            ctx['workerId'] = worker_id
        req = {
            'schemaVersion': 1,
            'requestId': str(uuid.uuid4()),
            'operation': op,
            'context': ctx,
            'arguments': args,
        }
        if verification is not None:
            req['verification'] = verification
        return research.dispatch(self.data_dir, req)

    def submit_fact(self, project_id, label, *, predecessors=None, glossary_introduces=None,
                    external_refs=None, author='worker-1', worker_id='worker-1'):
        args = {
            'statement': f'Theorem ({label}): for every $n \\ge 1$, $P_{{{label}}}(n)$ holds.',
            'proof': (
                f'Step 1 ({label}): establish base case $n=1$ directly from the hypothesis.\n'
                f'Step 2 ({label}): assume the claim for $n$ and deduce $n+1$ by induction.'
            ),
            'predecessors': list(predecessors or []),
        }
        if glossary_introduces:
            args['glossary_introduces'] = dict(glossary_introduces)
        if external_refs:
            args['external_refs'] = list(external_refs)
        prep = self.call(project_id, 'prepare_submission', args,
                         role='worker', author=author, worker_id=worker_id)
        self.assertTrue(prep['ok'], prep)
        res = self.call(
            project_id, 'fact_submit', args,
            role='worker', author=author, worker_id=worker_id,
            verification={
                'candidateDigest': prep['result']['candidateDigest'],
                'predecessorDigests': prep['result']['predecessorDigests'],
                'verifierSessionId': 'verifier-session-1',
                'report': {
                    'verification_report': {'summary': 'synthetic pass', 'critical_errors': [], 'gaps': []},
                    'verdict': 'correct',
                    'repair_hints': '',
                },
            },
        )
        self.assertTrue(res['ok'] and res['result']['accepted'], res)
        return res['result']['fact_id']

    # 1. Subgoal delegate / undelegate & RBAC
    def test_delegate_and_undelegate_state_machine_and_rbac(self):
        created = self.call(self.parent_id, 'subgoal_create', {'title': 'Auxiliary lemma'})
        self.assertTrue(created['ok'], created)
        sg_id = created['result']['subgoal']['subgoalId']

        # Worker & verifier cannot delegate or undelegate
        for role, author in (('worker', 'worker-1'), ('verifier', 'verifier-1')):
            r = self.call(self.parent_id, 'subgoal_delegate',
                          {'subgoalId': sg_id, 'delegatedProjectId': self.child_id},
                          role=role, author=author)
            self.assertEqual(r['error']['code'], 'forbidden')

        expected = {key: created['result']['subgoal'][key] for key in
                    ('title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds')}
        request = {'subgoalId': sg_id, 'delegatedProjectId': self.child_id, 'objective': expected}
        self.assertTrue(self.call(self.parent_id, 'subgoal_update',
                                  {'subgoalId': sg_id, 'description': 'With the endpoint included.'})['ok'])
        self.assertEqual(self.call(self.parent_id, 'subgoal_delegate', request)['error']['code'], 'conflict')
        expected['description'] = 'With the endpoint included.'
        self.assertTrue(self.call(self.parent_id, 'subgoal_create', {'title': 'Independent lemma'})['ok'])
        deleg = self.call(self.parent_id, 'subgoal_delegate', request)
        self.assertTrue(deleg['ok'], deleg)
        self.assertEqual(deleg['result']['subgoal']['status'], 'delegated')
        self.assertEqual(deleg['result']['subgoal']['delegatedProjectId'], self.child_id)

        # Duplicate binding of same childProjectId to another subgoal is rejected
        sg2 = self.call(self.parent_id, 'subgoal_create', {'title': 'Second lemma'})['result']['subgoal']['subgoalId']
        dup = self.call(self.parent_id, 'subgoal_delegate',
                        {'subgoalId': sg2, 'delegatedProjectId': self.child_id})
        self.assertEqual(dup['error']['code'], 'conflict')

        # Undelegate back to active records reopenHistory with fromStatus='delegated'
        reclaimed = self.call(self.parent_id, 'subgoal_undelegate', {
            'subgoalId': sg_id,
            'targetStatus': 'active',
            'reason': 'Budget exhausted; reclaimed partial summary',
        })
        self.assertTrue(reclaimed['ok'], reclaimed)
        self.assertEqual(reclaimed['result']['previousDelegatedProjectId'], self.child_id)
        sub = reclaimed['result']['subgoal']
        self.assertEqual(sub['status'], 'active')
        self.assertIsNone(sub['delegatedProjectId'])
        self.assertEqual(sub['reopenHistory'][-1]['fromStatus'], 'delegated')

        # Re-delegate and undelegate directly to abandoned
        self.assertTrue(self.call(self.parent_id, 'subgoal_delegate',
                                  {'subgoalId': sg_id, 'delegatedProjectId': self.child_id})['ok'])
        abandoned = self.call(self.parent_id, 'subgoal_undelegate', {
            'subgoalId': sg_id,
            'targetStatus': 'abandoned',
            'reason': 'Counterexample found in subproject',
        })
        self.assertTrue(abandoned['ok'], abandoned)
        self.assertEqual(abandoned['result']['subgoal']['status'], 'abandoned')
        self.assertIsNone(abandoned['result']['subgoal']['delegatedProjectId'])
        self.assertEqual(abandoned['result']['subgoal']['abandonedReason'], 'Counterexample found in subproject')

    # 2. Seed mounting, read-only revoke protection, child worker citation
    def test_seed_mount_readonly_and_child_citation(self):
        seed_fid = self.submit_fact(
            self.parent_id, 'parent-seed',
            glossary_introduces={'K_0': 'Base constant K_0 > 0'},
        )
        prep = self.call(self.parent_id, 'subproject_prepare_seeds', {'factIds': [seed_fid]})
        self.assertTrue(prep['ok'], prep)
        self.assertEqual(prep['result']['parentProjectId'], self.parent_id)
        self.assertEqual(len(prep['result']['seeds']), 1)
        self.assertEqual(prep['result']['glossary']['K_0'], 'Base constant K_0 > 0')

        mounted = self.call(self.child_id, 'subproject_mount_seeds', {
            'parentProjectId': self.parent_id,
            'seeds': prep['result']['seeds'],
            'glossary': prep['result']['glossary'],
        })
        self.assertTrue(mounted['ok'], mounted)
        self.assertEqual(mounted['result']['mountedCount'], 1)
        self.assertEqual(mounted['result']['seedFactIds'], [seed_fid])

        # Re-mounting is rejected
        again = self.call(self.child_id, 'subproject_mount_seeds', {
            'parentProjectId': self.parent_id,
            'seeds': [],
        })
        self.assertEqual(again['error']['code'], 'already_mounted')

        for pid, expected_seed in ((self.parent_id, False), (self.child_id, True)):
            tip = self.call(pid, 'fact_frontier', {})['result']['frontier'][0]
            self.assertEqual(tip['fact_id'], seed_fid)
            self.assertIs(tip['is_seed'], expected_seed)
        preview = self.call(self.child_id, 'fact_prune_preview', {'fact_ids': [seed_fid]})['result']
        self.assertEqual(preview['blocked_seeds'], [seed_fid])
        self.assertEqual(preview['prunable'], [])
        self.assertEqual(preview['count'], 0)
        self.assertEqual(preview['proof_chars'], 0)

        # Child worker can read and cite the mounted seed in a new verified fact
        got = self.call(self.child_id, 'fact_get', {'fact_id': seed_fid}, role='worker', author='worker-1')
        self.assertTrue(got['ok'], got)
        self.assertEqual(got['result']['predecessors'], [])
        child_fid = self.submit_fact(self.child_id, 'child-step', predecessors=[seed_fid])
        self.assertTrue(child_fid)
        preview = self.call(self.child_id, 'fact_prune_preview', {'fact_ids': [child_fid]})['result']
        self.assertEqual(preview['prunable'], [child_fid])
        self.assertEqual(preview['shared_boundary'], [seed_fid])
        self.assertEqual(preview['blocked_seeds'], [])

        # Child cannot revoke mounted parent seed
        rev = self.call(self.child_id, 'fact_revoke', {'fact_id': seed_fid, 'reason': 'try revoke seed'})
        self.assertEqual(rev['error']['code'], 'seed_readonly')

        # Provenance read on child reports parentProjectId & seeds
        prov = self.call(self.child_id, 'subproject_provenance', {})
        self.assertTrue(prov['ok'], prov)
        self.assertEqual(prov['result']['parentProjectId'], self.parent_id)
        self.assertIn(seed_fid, prov['result']['seeds'])

    def test_private_worker_authors_survive_delegation_and_merge(self):
        for index, name in enumerate(('Iris', 'Carl Gauss', 'René', "O'Brien")):
            with self.subTest(author=name):
                parent, child = f'{self.parent_id}-{index}', f'{self.child_id}-{index}'
                worker = {'worker_id': f'person-{index:032x}', 'author': name}
                seed = self.submit_fact(parent, 'seed', **worker)
                goal = self.call(parent, 'subgoal_create', {'title': 'Lemma', 'dependsOnFactIds': [seed]})
                goal_id = goal['result']['subgoal']['subgoalId']
                self.assertTrue(self.call(parent, 'subgoal_delegate', {
                    'subgoalId': goal_id, 'delegatedProjectId': child,
                })['ok'])
                prep = self.call(parent, 'subproject_prepare_seeds', {'factIds': [seed]})
                self.assertTrue(prep['ok'], prep)
                mounted = self.call(child, 'subproject_mount_seeds', prep['result'])
                self.assertTrue(mounted['ok'], mounted)
                prov = self.call(child, 'subproject_provenance', {})['result']
                self.assertEqual(prov['seeds'][seed]['parentAuthor'], name)
                self.assertIn('author: parent-seed', self.call(child, 'fact_get', {'fact_id': seed})['result']['markdown'])

                target = self.submit_fact(child, 'step', predecessors=[seed], **worker)
                bundle = self.call(child, 'subproject_export_bundle', {'factIds': [target]})['result']
                self.assertEqual(bundle.pop('parentProjectId'), parent)
                merged = self.call(parent, 'subproject_import_bundle', {'subgoalId': goal_id, **bundle})
                self.assertTrue(merged['ok'], merged)
                imported = merged['result']['factIdMap'][target]
                self.assertIn('author: sub-f9e8d7c6', self.call(parent, 'fact_get', {'fact_id': imported})['result']['markdown'])
                provenance = self.call(parent, 'subproject_provenance', {})['result']
                self.assertEqual(provenance['imports'][0]['closure'][0]['author'], name)

    def test_private_names_do_not_replace_internal_ids(self):
        for params in ({'author': 'Carl Gauss'}, {'role': 'worker', 'worker_id': 'worker-1', 'author': 'René'},
                       {'role': 'worker', 'worker_id': "O'Brien"}, {'run_id': 'Carl Gauss'}):
            with self.subTest(params=params):
                self.assertEqual(self.call(self.parent_id, 'fact_list', {}, **params)['error']['code'], 'invalid_request')

    # 3. Encapsulated merge, pure proof, provenance ledger, subgoal folding & cascade revoke reopen
    def test_encapsulated_merge_and_cascade_revoke_reopen(self):
        seed_fid = self.submit_fact(
            self.parent_id, 'seed-alpha',
            glossary_introduces={'alpha_0': 'Initial parameter alpha_0'},
        )
        sg_res = self.call(self.parent_id, 'subgoal_create', {
            'title': 'Prove interface bound',
            'dependsOnFactIds': [seed_fid],
        })
        sg_id = sg_res['result']['subgoal']['subgoalId']
        # Attach local process memory on parent subgoal to verify folding upon merge
        gm_res = self.call(self.parent_id, 'gm_add', {
            'kind': 'obstacle',
            'claim': 'Initial naive bound fails for small n',
            'links': {'subgoal': sg_id},
        })
        self.assertTrue(gm_res['ok'], gm_res)

        # Delegate & mount seeds
        self.assertTrue(self.call(self.parent_id, 'subgoal_delegate', {
            'subgoalId': sg_id, 'delegatedProjectId': self.child_id,
        })['ok'])
        prep = self.call(self.parent_id, 'subproject_prepare_seeds', {'factIds': [seed_fid]})['result']
        self.assertTrue(self.call(self.child_id, 'subproject_mount_seeds', {
            'parentProjectId': self.parent_id,
            'seeds': prep['seeds'],
            'glossary': prep['glossary'],
        })['ok'])

        # Child builds 3-step chain: seed -> helper1 -> helper2 -> target
        h1 = self.submit_fact(self.child_id, 'helper-1', predecessors=[seed_fid],
                              glossary_introduces={'beta_sub': 'Subproject auxiliary constant'})
        h2 = self.submit_fact(self.child_id, 'helper-2', predecessors=[h1])
        target = self.submit_fact(
            self.child_id, 'interface-main', predecessors=[h2],
            glossary_introduces={'gamma_out': 'Exported interface constant'},
            external_refs=[{'key': 'Ref2025', 'authors': 'Doe', 'title': 'Bounds', 'year': 2025}],
        )

        # Export bundle from child for only [target]
        exported = self.call(self.child_id, 'subproject_export_bundle', {'factIds': [target]})
        self.assertTrue(exported['ok'], exported)
        bundle = exported['result']
        self.assertEqual(bundle['selectedFactIds'], [target])
        self.assertEqual([f['factId'] for f in bundle['closureFacts']], [h1, h2, target])
        self.assertEqual([s['factId'] for s in bundle['reachedSeeds']], [seed_fid])

        # Import into parent in default encapsulated mode
        imported = self.call(self.parent_id, 'subproject_import_bundle', {
            'subgoalId': sg_id,
            'mode': 'encapsulated',
            'childProjectId': bundle['childProjectId'],
            'selectedFactIds': bundle['selectedFactIds'],
            'reachedSeeds': bundle['reachedSeeds'],
            'closureFacts': bundle['closureFacts'],
            'bundleSha256': bundle['bundleSha256'],
        })
        self.assertTrue(imported['ok'], imported)
        res = imported['result']
        self.assertEqual(res['author'], 'sub-f9e8d7c6')
        self.assertEqual(res['mode'], 'encapsulated')
        self.assertEqual(res['closureCount'], 3)
        self.assertEqual(len(res['importedFactIds']), 1)
        self.assertEqual(len(res['writtenFactIds']), 1)
        parent_target_fid = res['importedFactIds'][0]

        # Parent FactGraph only gained 1 encapsulated fact (seed + target = 2 total, NOT helper1/helper2)
        parent_facts = self.call(self.parent_id, 'fact_list', {})['result']['facts']
        self.assertEqual({f['fact_id'] for f in parent_facts}, {seed_fid, parent_target_fid})

        # Verify pure mathematical proof, author, predecessors=[seed_fid], and inherited glossary
        got_parent = self.call(self.parent_id, 'fact_get', {'fact_id': parent_target_fid})['result']
        self.assertEqual(got_parent['predecessors'], [seed_fid])
        self.assertIn('author: sub-f9e8d7c6', got_parent['markdown'])
        self.assertNotIn(h1, got_parent['markdown'])
        self.assertNotIn(h2, got_parent['markdown'])
        parent_glossary = json.loads((self.parent_shared / 'fact_graph' / 'glossary.json').read_text('utf-8'))
        self.assertEqual(parent_glossary['beta_sub'], 'Subproject auxiliary constant')
        self.assertEqual(parent_glossary['gamma_out'], 'Exported interface constant')

        # Subgoal atomically transitioned to solved & its local memory is now folded
        sg_after = self.call(self.parent_id, 'subgoal_get', {'subgoalId': sg_id})['result']['subgoal']
        self.assertEqual(sg_after['status'], 'solved')
        self.assertEqual(sg_after['solvedFactIds'], [parent_target_fid])
        self.assertIsNone(sg_after['delegatedProjectId'])
        recent_active = self.call(self.parent_id, 'gm_recent', {})['result']['entries']
        self.assertEqual(recent_active, [])
        recent_all = self.call(self.parent_id, 'gm_recent', {'include_folded': True})['result']['entries']
        self.assertEqual(len(recent_all), 1)

        # Provenance ledger recorded complete 3-node closure
        prov = self.call(self.parent_id, 'subproject_provenance', {})['result']
        self.assertEqual(len(prov['imports']), 1)
        imp = prov['imports'][0]
        self.assertEqual(imp['importId'], 'imp-0001')
        self.assertEqual(imp['subgoalId'], sg_id)
        self.assertEqual(imp['childProjectId'], self.child_id)
        self.assertEqual([c['childFactId'] for c in imp['closure']], [h1, h2, target])

        # Cascade revocation: revoking parent seed cascades to imported fact & mechanically reopens subgoal!
        rev = self.call(self.parent_id, 'fact_revoke', {'fact_id': seed_fid, 'reason': 'Seed assumption flawed'})
        self.assertTrue(rev['ok'], rev)
        self.assertIn(parent_target_fid, rev['result']['revoked'])
        self.assertEqual(rev['result']['reopenedSubgoals'], [sg_id])
        sg_reopened = self.call(self.parent_id, 'subgoal_get', {'subgoalId': sg_id})['result']['subgoal']
        self.assertEqual(sg_reopened['status'], 'active')
        self.assertEqual(sg_reopened['reopenHistory'][-1]['revokedFactIds'], [parent_target_fid])

    # 4. Multi-selected encapsulated DAG (minimal predecessors) & closure mode
    def test_multi_selected_encapsulated_and_closure_mode(self):
        seed_fid = self.submit_fact(self.parent_id, 'seed-m')
        sg1 = self.call(self.parent_id, 'subgoal_create', {'title': 'Multi encapsulated'})['result']['subgoal']['subgoalId']
        self.assertTrue(self.call(self.parent_id, 'subgoal_delegate', {'subgoalId': sg1, 'delegatedProjectId': self.child_id})['ok'])
        prep = self.call(self.parent_id, 'subproject_prepare_seeds', {'factIds': [seed_fid]})['result']
        self.assertTrue(self.call(self.child_id, 'subproject_mount_seeds', {
            'parentProjectId': self.parent_id, 'seeds': prep['seeds'], 'glossary': prep['glossary'],
        })['ok'])

        c1 = self.submit_fact(self.child_id, 'c-helper', predecessors=[seed_fid])
        c2 = self.submit_fact(self.child_id, 'c-iface-1', predecessors=[c1])
        c3 = self.submit_fact(self.child_id, 'c-mid', predecessors=[c2])
        c4 = self.submit_fact(self.child_id, 'c-iface-2', predecessors=[c3])

        bundle = self.call(self.child_id, 'subproject_export_bundle', {'factIds': [c2, c4]})['result']
        imp = self.call(self.parent_id, 'subproject_import_bundle', {
            'subgoalId': sg1, 'mode': 'encapsulated',
            'childProjectId': bundle['childProjectId'],
            'selectedFactIds': bundle['selectedFactIds'],
            'reachedSeeds': bundle['reachedSeeds'],
            'closureFacts': bundle['closureFacts'],
            'bundleSha256': bundle['bundleSha256'],
        })
        self.assertTrue(imp['ok'], imp)
        p_c2 = imp['result']['factIdMap'][c2]
        p_c4 = imp['result']['factIdMap'][c4]
        self.assertEqual(self.call(self.parent_id, 'fact_get', {'fact_id': p_c2})['result']['predecessors'], [seed_fid])
        # c4 depends on c2 without redundant skip-edge to seed_fid
        self.assertEqual(self.call(self.parent_id, 'fact_get', {'fact_id': p_c4})['result']['predecessors'], [p_c2])

        # Now test closure mode on a second child project
        child2 = 'project-11223344-2222-4222-8222-222222222222'
        sg2 = self.call(self.parent_id, 'subgoal_create', {'title': 'Full closure'})['result']['subgoal']['subgoalId']
        self.assertTrue(self.call(self.parent_id, 'subgoal_delegate', {'subgoalId': sg2, 'delegatedProjectId': child2})['ok'])
        self.assertTrue(self.call(child2, 'subproject_mount_seeds', {
            'parentProjectId': self.parent_id, 'seeds': prep['seeds'], 'glossary': prep['glossary'],
        })['ok'])
        d1 = self.submit_fact(child2, 'd-1', predecessors=[seed_fid])
        d2 = self.submit_fact(child2, 'd-2', predecessors=[d1])
        b2 = self.call(child2, 'subproject_export_bundle', {'factIds': [d2]})['result']
        imp2 = self.call(self.parent_id, 'subproject_import_bundle', {
            'subgoalId': sg2, 'mode': 'closure',
            'childProjectId': b2['childProjectId'],
            'selectedFactIds': b2['selectedFactIds'],
            'reachedSeeds': b2['reachedSeeds'],
            'closureFacts': b2['closureFacts'],
            'bundleSha256': b2['bundleSha256'],
        })
        self.assertTrue(imp2['ok'], imp2)
        self.assertEqual(len(imp2['result']['writtenFactIds']), 2)
        self.assertEqual(len(imp2['result']['importedFactIds']), 1)
        p_d1 = imp2['result']['factIdMap'][d1]
        p_d2 = imp2['result']['factIdMap'][d2]
        self.assertEqual(self.call(self.parent_id, 'fact_get', {'fact_id': p_d1})['result']['predecessors'], [seed_fid])
        self.assertEqual(self.call(self.parent_id, 'fact_get', {'fact_id': p_d2})['result']['predecessors'], [p_d1])

    # 5. Deterministic mechanical rejection checks (zero disk mutation on failure)
    def test_mechanical_verification_rejections(self):
        seed_fid = self.submit_fact(
            self.parent_id, 'seed-check',
            glossary_introduces={'Delta': 'Parent definition of Delta'},
        )
        sg_id = self.call(self.parent_id, 'subgoal_create', {'title': 'Check rejections'})['result']['subgoal']['subgoalId']
        self.assertTrue(self.call(self.parent_id, 'subgoal_delegate', {'subgoalId': sg_id, 'delegatedProjectId': self.child_id})['ok'])
        prep = self.call(self.parent_id, 'subproject_prepare_seeds', {'factIds': [seed_fid]})['result']
        self.assertTrue(self.call(self.child_id, 'subproject_mount_seeds', {
            'parentProjectId': self.parent_id, 'seeds': prep['seeds'], 'glossary': prep['glossary'],
        })['ok'])

        # Direct export of mounted seed is rejected
        bad_exp = self.call(self.child_id, 'subproject_export_bundle', {'factIds': [seed_fid]})
        self.assertEqual(bad_exp['error']['code'], 'invalid_request')

        # Glossary conflict: same symbol, different definition
        conflict_fid = self.submit_fact(
            self.child_id, 'conflict-gloss', predecessors=[seed_fid],
            glossary_introduces={'Delta': 'Conflicting child definition of Delta'},
        )
        b_conf = self.call(self.child_id, 'subproject_export_bundle', {'factIds': [conflict_fid]})['result']
        r_conf = self.call(self.parent_id, 'subproject_import_bundle', {
            'subgoalId': sg_id, 'mode': 'encapsulated',
            'childProjectId': b_conf['childProjectId'],
            'selectedFactIds': b_conf['selectedFactIds'],
            'reachedSeeds': b_conf['reachedSeeds'],
            'closureFacts': b_conf['closureFacts'],
            'bundleSha256': b_conf['bundleSha256'],
        })
        self.assertEqual(r_conf['error']['code'], 'glossary_conflict')
        self.assertEqual(self.call(self.parent_id, 'subgoal_get', {'subgoalId': sg_id})['result']['subgoal']['status'], 'delegated')

        # Valid child fact with same symbol + identical definition passes glossary check,
        # but tampered bundleSha256 is rejected
        ok_fid = self.submit_fact(
            self.child_id, 'same-gloss', predecessors=[seed_fid],
            glossary_introduces={'Delta': 'Parent definition of Delta'},
        )
        b_ok = self.call(self.child_id, 'subproject_export_bundle', {'factIds': [ok_fid]})['result']
        r_sha = self.call(self.parent_id, 'subproject_import_bundle', {
            'subgoalId': sg_id, 'mode': 'encapsulated',
            'childProjectId': b_ok['childProjectId'],
            'selectedFactIds': b_ok['selectedFactIds'],
            'reachedSeeds': b_ok['reachedSeeds'],
            'closureFacts': b_ok['closureFacts'],
            'bundleSha256': '0' * 64,
        })
        self.assertEqual(r_sha['error']['code'], 'bundle_mismatch')

        # Tampered child fact on disk fails export_bundle integrity check
        fact_path = self.child_shared / 'fact_graph' / 'facts' / f'{ok_fid}.md'
        orig_bytes = fact_path.read_bytes()
        fact_path.write_bytes(orig_bytes.replace(b'base case', b'tampered case'))
        r_tamper = self.call(self.child_id, 'subproject_export_bundle', {'factIds': [ok_fid]})
        self.assertEqual(r_tamper['error']['code'], 'fact_integrity_failed')
        fact_path.write_bytes(orig_bytes)

        # Parent seed revoked before import -> seed_revoked
        self.assertTrue(self.call(self.parent_id, 'fact_revoke', {'fact_id': seed_fid, 'reason': 'Invalidated'})['ok'])
        r_rev = self.call(self.parent_id, 'subproject_import_bundle', {
            'subgoalId': sg_id, 'mode': 'encapsulated',
            'childProjectId': b_ok['childProjectId'],
            'selectedFactIds': b_ok['selectedFactIds'],
            'reachedSeeds': b_ok['reachedSeeds'],
            'closureFacts': b_ok['closureFacts'],
            'bundleSha256': b_ok['bundleSha256'],
        })
        self.assertEqual(r_rev['error']['code'], 'seed_revoked')

    # 6. Legacy project without seeds.json / imports.json reads cleanly with zero files created
    def test_legacy_project_provenance_empty_and_no_files_created(self):
        self.submit_fact(self.parent_id, 'legacy-fact')
        prov = self.call(self.parent_id, 'subproject_provenance', {})
        self.assertTrue(prov['ok'], prov)
        self.assertEqual(prov['result'], {'parentProjectId': None, 'seeds': {}, 'imports': []})
        self.assertFalse((self.parent_shared / sp.SEEDS_RELPATH).exists())
        self.assertFalse((self.parent_shared / sp.IMPORTS_RELPATH).exists())

    # 7. Mature parent project with >128 glossary entries and colon/special math notation mounts cleanly
    def test_mount_seeds_handles_large_inherited_glossary_with_special_notation(self):
        seed_fid = self.submit_fact(self.parent_id, 'large-glossary-seed')
        large_glossary = {f'sym_{i}': f'Definition of symbol {i}' for i in range(200)}
        large_glossary['f: B^n -> R^n'] = '# notation with colon and leading hash  '
        gloss_path = self.parent_shared / sp.GLOSSARY_RELPATH
        gloss_path.parent.mkdir(parents=True, exist_ok=True)
        gloss_path.write_text(json.dumps(large_glossary, ensure_ascii=False, indent=2), encoding='utf-8')

        prep = self.call(self.parent_id, 'subproject_prepare_seeds', {'factIds': [seed_fid]})
        self.assertTrue(prep['ok'], prep)
        self.assertEqual(len(prep['result']['glossary']), 201)

        mounted = self.call(self.child_id, 'subproject_mount_seeds', {
            'parentProjectId': self.parent_id,
            'seeds': prep['result']['seeds'],
            'glossary': prep['result']['glossary'],
        })
        self.assertTrue(mounted['ok'], mounted)
        self.assertEqual(mounted['result']['mountedCount'], 1)
        self.assertEqual(mounted['result']['glossaryCount'], 201)
        child_gloss = json.loads((self.child_shared / sp.GLOSSARY_RELPATH).read_text(encoding='utf-8'))
        self.assertEqual(child_gloss['f: B^n -> R^n'], '# notation with colon and leading hash  ')


if __name__ == '__main__':
    unittest.main()
