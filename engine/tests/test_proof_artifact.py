"""Unit tests for Phase 1A deterministic Proof Artifact closure extraction & dynamic validity."""
from __future__ import annotations

import tempfile
import unittest
import uuid
from pathlib import Path

from hana_math_engine import research
from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine.proof_artifact import (
    ProofArtifactError,
    check_validity,
    compute_content_hash,
    extract_closure,
)


def _dispatch(data_dir: Path, project_id: str, op: str, args: dict, *, role: str = 'main') -> dict:
    return research.dispatch(data_dir, {
        'schemaVersion': 1,
        'requestId': str(uuid.uuid4()),
        'operation': op,
        'arguments': args,
        'context': {
            'projectId': project_id,
            'runId': f'control-{uuid.uuid4().hex[:8]}',
            'author': f'saved-{role}',
            'role': role,
        },
    })


def _seed_isomorphic_graph(shared_root: Path, project_id: str) -> dict:
    """Build a synthetic DAG isomorphic to the Phase 1 acceptance topology:
    - 7-fact closure under root_theta (mixing geometric & early spectral facts)
    - 1 additional root_variation sharing predecessors -> 8-fact union (not naive sum)
    - 3 unrelated sibling-route facts that MUST stay outside both closures
    """
    fg = FactGraph(shared_root)
    f_dirichlet = fg.add(
        problem_id=project_id, author='worker-1',
        statement='Synthetic support function and Dirichlet spectral property.',
        proof='Direct spectral integration by parts on the boundary.',
        glossary_introduces={'h_support': 'Synthetic support function'},
        external_refs=[{'key': 'S01', 'title': 'Spectral Basis', 'year': 2020}],
    )
    f_radial = fg.add(
        problem_id=project_id, author='worker-1',
        statement='Synthetic radial map and embedding property.',
        proof='Follows from boundary monotonicity.',
        predecessors=[f_dirichlet],
    )
    f_convex = fg.add(
        problem_id=project_id, author='worker-2',
        statement='Synthetic convex complement disk and Gauss map structure.',
        proof='Uses the radial embedding and boundary support.',
        predecessors=[f_radial, f_dirichlet],
    )
    f_spectral_count = fg.add(
        problem_id=project_id, author='worker-2',
        statement='Synthetic closed Gauss cover spectral counting (mixed index-4 context).',
        proof='Spectral multiplicity count over the branched cover.',
        predecessors=[f_convex, f_dirichlet],
    )
    f_genus0_index = fg.add(
        problem_id=project_id, author='worker-3',
        statement='Synthetic general genus-zero index bound and Gauss extension.',
        proof='Combines cover counting with convex complement geometry.',
        predecessors=[f_spectral_count, f_convex],
    )
    f_six_domains = fg.add(
        problem_id=project_id, author='worker-3',
        statement='Synthetic Gauss double cover six-domain decomposition.',
        proof='Follows directly from the Gauss extension.',
        predecessors=[f_genus0_index, f_radial],
        glossary_introduces={'D_6': 'Six-domain decomposition'},
    )
    f_theta = fg.add(
        problem_id=project_id, author='worker-3',
        statement='Synthetic theta-graph rigidity and positive-height end-pair merging.',
        proof='Concludes rigidity from the six-domain decomposition.',
        predecessors=[f_six_domains, f_genus0_index],
        external_refs=[{'key': 'G02', 'title': 'Rigidity Notes', 'year': 2024}],
    )
    # Multi-root partner sharing f_dirichlet and f_convex (union = 8 facts, not 7 + 3 = 10)
    f_variation = fg.add(
        problem_id=project_id, author='worker-2',
        statement='Synthetic support-difference interface variational formula.',
        proof='First variation using support function and complement disk.',
        predecessors=[f_dirichlet, f_convex],
    )
    # Unrelated sibling branches (must NOT enter either closure)
    f_unrelated_1 = fg.add(
        problem_id=project_id, author='worker-4',
        statement='Unrelated one-sided surface route lemma.',
        proof='Independent calculation.',
    )
    f_unrelated_2 = fg.add(
        problem_id=project_id, author='worker-4',
        statement='Unrelated genus-one obstruction.',
        proof='Independent genus-one argument.',
        predecessors=[f_unrelated_1],
    )
    f_unrelated_3 = fg.add(
        problem_id=project_id, author='worker-4',
        statement='Unrelated parity corollary.',
        proof='Follows from unrelated genus-one obstruction.',
        predecessors=[f_unrelated_2],
    )
    return {
        'fg': fg,
        'theta_closure': {
            f_dirichlet, f_radial, f_convex, f_spectral_count,
            f_genus0_index, f_six_domains, f_theta,
        },
        'root_theta': f_theta,
        'root_variation': f_variation,
        'mixed_spectral': f_spectral_count,
        'leaf_dirichlet': f_dirichlet,
        'unrelated': {f_unrelated_1, f_unrelated_2, f_unrelated_3},
    }


def seed_proof_versions(shared: Path, project_id: str) -> dict:
    """Synthetic Objective graph shared by Core and App pinning tests."""
    from hana_math_engine.objective_graph import ObjectiveGraph

    files = {}
    versions = {}
    for key, claim, proof, deps in [('first', 'Lemma', 'First proof.', []),
                                    ('second', 'Lemma', 'Second proof.', []),
                                    ('root', 'Theorem', 'By the lemma.', ['first']),
                                    ('alternative', 'Theorem', 'Independent proof.', [])]:
        graph = ObjectiveGraph(files, project_id)
        candidate, _ = graph.candidate({
            'statement': claim, 'title': f'题目: {claim}', 'proof': proof, 'objective_id': 'obj-1',
            'intuition': 'Synthetic intuition.', 'external_refs': [{'key': key, 'title': proof}],
            'predecessors': [versions[k]['fact_id'] for k in deps],
        }, {'workerId': 'worker-1', 'author': 'Ada'})
        versions[key] = graph.register(candidate, {'requestId': str(uuid.uuid4()),
                                                   'verification': {'report': {'verdict': 'correct'}}})
        files = graph.files
    for relative, data in files.items():
        path = shared / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return versions


class TestProofArtifactCore(unittest.TestCase):
    def test_pins_each_proof_across_switch_and_distinguishes_revocation_from_tampering(self):
        with tempfile.TemporaryDirectory() as tmp:
            shared = Path(tmp)
            graph = shared / 'fact_graph'
            versions = seed_proof_versions(shared, 'project-pin')
            lemma = versions['first']['fact_id']
            root = versions['root']['fact_id']
            first = versions['first']['proof_id']
            second = versions['second']['proof_id']
            archived = graph / 'proofs' / lemma / f'{first}.md'
            original = archived.read_bytes()
            selected = graph / 'facts' / f'{lemma}.md'

            def extract():
                return extract_closure(shared, project_id='project-pin', root_fact_ids=[root],
                                       artifact_kind='goal_proof', target_statement='Theorem')

            def validity(snapshot):
                manifest = snapshot['proofManifest']
                return check_validity(shared, closure_fact_ids=manifest['closureFactIds'],
                                      fact_digests=manifest['factDigests'])

            before = extract()
            self.assertEqual(before['proofManifest']['proofIds'], {lemma: first, root: versions['root']['proof_id']})
            self.assertEqual(before['facts'][0]['rawMarkdown'].encode(), original)
            self.assertEqual(before['facts'][0]['title'], '题目: Lemma')
            selected.write_bytes(original.replace(b'First proof.', b'Forgery.'))
            self.assertEqual(validity(before)['tamperedFactIds'], [lemma])
            with self.assertRaises(ProofArtifactError) as err:
                extract()
            self.assertEqual(err.exception.code, 'fact_tampered')
            selected.write_bytes((graph / 'proofs' / lemma / f'{second}.md').read_bytes())
            after = extract()
            self.assertNotEqual(before['contentHash'], after['contentHash'])
            self.assertEqual(validity(before)['status'], 'valid')
            archived.write_bytes(original + b'!')
            self.assertEqual(validity(before)['tamperedFactIds'], [lemma])
            archived.write_bytes(original)
            marker = graph / '_revoked_proofs' / lemma / f'{first}.json'
            marker.parent.mkdir(parents=True)
            marker.write_text('{}')
            self.assertEqual(validity(before)['status'], 'invalid')
            self.assertEqual(validity(before)['revokedProofs'], {lemma: first})
            self.assertEqual(validity(after)['status'], 'valid')
            self.assertEqual(before['facts'][0]['proof'], 'First proof.')

    def test_single_root_multi_root_and_faithful_extraction(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            project_id = 'project-synth-phase1a'
            shared = data_dir / 'context' / 'projects' / project_id / 'shared'
            shared.mkdir(parents=True, exist_ok=True)
            seeded = _seed_isomorphic_graph(shared, project_id)

            # Test A: single root extracts exact 7-fact closure, excluding unrelated routes
            res_a = _dispatch(data_dir, project_id, 'proof_artifact_extract', {
                'rootFactIds': [seeded['root_theta']],
                'artifactKind': 'independent_result',
                'targetStatement': 'Synthetic theta-graph rigidity theorem.',
            })
            self.assertTrue(res_a['ok'], res_a)
            art_a = res_a['result']
            self.assertEqual(art_a['artifactKind'], 'independent_result')
            closure_a = set(art_a['proofManifest']['closureFactIds'])
            self.assertEqual(closure_a, seeded['theta_closure'])
            self.assertEqual(art_a['proofManifest']['factCount'], 7)
            self.assertTrue(closure_a.isdisjoint(seeded['unrelated']))
            # Test C: faithful inclusion of declared mixed-domain spectral predecessor
            self.assertIn(seeded['mixed_spectral'], closure_a)
            # Topological ordering: every predecessor appears before its dependent
            pos = {fid: idx for idx, fid in enumerate(art_a['proofManifest']['closureFactIds'])}
            for edge in art_a['edges']:
                self.assertLess(pos[edge['source']], pos[edge['target']])
            self.assertEqual(set(art_a['definitions'].keys()), {'D_6', 'h_support'})
            self.assertEqual(len(art_a['externalRefs']), 2)
            self.assertEqual(art_a['validationSnapshot']['status'], 'verified')
            self.assertEqual(art_a['currentValidity']['status'], 'valid')

            # Test B: multi-root union deduplicates shared predecessors -> exact 8 facts
            res_b = _dispatch(data_dir, project_id, 'proof_artifact_extract', {
                'rootFactIds': [seeded['root_theta'], seeded['root_variation']],
                'artifactKind': 'independent_result',
                'targetStatement': 'Combined theta-rigidity and variational interface result.',
            })
            self.assertTrue(res_b['ok'], res_b)
            art_b = res_b['result']
            self.assertEqual(art_b['proofManifest']['factCount'], 8)
            self.assertEqual(
                set(art_b['proofManifest']['closureFactIds']),
                seeded['theta_closure'] | {seeded['root_variation']},
            )
            self.assertTrue(set(art_b['proofManifest']['closureFactIds']).isdisjoint(seeded['unrelated']))

    def test_dispatch_requires_a_resolved_target_before_opening_project_and_hashes_it(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            project_id = 'project-target'

            def extract(target, roots, kind='goal_proof'):
                return _dispatch(data_dir, project_id, 'proof_artifact_extract', {
                    'rootFactIds': roots, 'artifactKind': kind, 'targetStatement': target,
                })

            roots = ['a' * 16]
            for rejected in (extract(None, roots), extract('', roots), extract('  ', roots),
                             extract(None, roots, 'independent_result'), extract(None, roots + ['b' * 16])):
                self.assertEqual(rejected['error']['code'], 'invalid_request')
            self.assertFalse((data_dir / 'context').exists())

            shared = data_dir / 'context' / 'projects' / project_id / 'shared'
            shared.mkdir(parents=True)
            seeded = _seed_isomorphic_graph(shared, project_id)
            roots = [seeded['root_theta']]
            statement = 'Original problem with its full hypotheses.'
            result = extract(statement, roots)
            self.assertTrue(result['ok'], result)
            self.assertEqual(result['result']['targetStatement'], statement)
            self.assertEqual(result['result']['contentHash'], extract(statement, roots)['result']['contentHash'])
            self.assertNotEqual(result['result']['contentHash'], extract('Other problem.', roots)['result']['contentHash'])

    def test_dynamic_validity_and_content_hash_stability_on_revoke(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            project_id = 'project-synth-revoke'
            shared = data_dir / 'context' / 'projects' / project_id / 'shared'
            shared.mkdir(parents=True, exist_ok=True)
            seeded = _seed_isomorphic_graph(shared, project_id)

            extracted = extract_closure(
                shared,
                project_id=project_id,
                root_fact_ids=[seeded['root_theta']],
                artifact_kind='goal_proof',
                target_statement='Synthetic theta-graph rigidity theorem.',
            )
            original_hash = extracted['contentHash']
            recomputed_hash = compute_content_hash(
                artifact_kind=extracted['artifactKind'],
                target_statement=extracted['targetStatement'],
                root_fact_ids=extracted['rootFactIds'],
                facts=extracted['facts'],
                definitions=extracted['definitions'],
            )
            self.assertEqual(original_hash, recomputed_hash)

            # Before revoke: dynamic validity is valid
            val_ok = _dispatch(data_dir, project_id, 'proof_artifact_check_validity', {
                'closureFactIds': extracted['proofManifest']['closureFactIds'],
                'factDigests': extracted['proofManifest']['factDigests'],
            })
            self.assertTrue(val_ok['ok'], val_ok)
            self.assertEqual(val_ok['result']['status'], 'valid')

            # Revoke a foundational fact (cascades across closure)
            rev = _dispatch(data_dir, project_id, 'fact_revoke', {
                'fact_id': seeded['mixed_spectral'],
                'reason': 'Synthetic counterexample found in spectral lemma',
            })
            self.assertTrue(rev['ok'], rev)

            # Dynamic validity flips to invalid while immutable contentHash stays unchanged
            val_bad = _dispatch(data_dir, project_id, 'proof_artifact_check_validity', {
                'closureFactIds': extracted['proofManifest']['closureFactIds'],
                'factDigests': extracted['proofManifest']['factDigests'],
            })
            self.assertTrue(val_bad['ok'], val_bad)
            self.assertEqual(val_bad['result']['status'], 'invalid')
            self.assertIn(seeded['mixed_spectral'], val_bad['result']['revokedFactIds'])
            self.assertIn(seeded['root_theta'], val_bad['result']['revokedFactIds'])
            self.assertIn('currently invalid due to revoked dependency', val_bad['result']['reason'])
            self.assertEqual(
                compute_content_hash(
                    artifact_kind=extracted['artifactKind'],
                    target_statement=extracted['targetStatement'],
                    root_fact_ids=extracted['rootFactIds'],
                    facts=extracted['facts'],
                    definitions=extracted['definitions'],
                ),
                original_hash,
            )

            # Attempting a fresh extraction on the revoked root is cleanly rejected
            refused = _dispatch(data_dir, project_id, 'proof_artifact_extract', {
                'rootFactIds': [seeded['root_theta']],
                'artifactKind': 'independent_result',
                'targetStatement': 'Should fail on revoked root',
            })
            self.assertFalse(refused['ok'])
            self.assertEqual(refused['error']['code'], 'fact_revoked')

    def test_revocation_reasons_keep_unicode_line_separators(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            shared = Path(tmp)
            graph = FactGraph(shared)
            reasons = {}
            for i, reason in enumerate(['First', '\u2028Second\u2028continued\u2028', 'Third']):
                fid = graph.add(problem_id='project-log', author='worker-1',
                                statement=f'Claim {i}', proof='Synthetic proof.')
                graph.revoke(fid, reason)
                reasons[fid] = reason

            result = check_validity(shared, closure_fact_ids=list(reasons))
            self.assertCountEqual(result['revokedFactIds'], reasons)
            self.assertEqual(result['revocationReasons'], reasons)

    def test_rejects_missing_tampered_cycle_and_worker_role(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp).resolve()
            project_id = 'project-synth-neg'
            shared = data_dir / 'context' / 'projects' / project_id / 'shared'
            shared.mkdir(parents=True, exist_ok=True)
            fg = FactGraph(shared)
            f1 = fg.add(problem_id=project_id, author='worker-1', statement='Leaf A.', proof='Proof A.')

            # Non-main role rejected
            forb = _dispatch(data_dir, project_id, 'proof_artifact_extract', {
                'rootFactIds': [f1],
                'artifactKind': 'independent_result',
                'targetStatement': 'Leaf A.',
            }, role='worker')
            self.assertFalse(forb['ok'])
            self.assertEqual(forb['error']['code'], 'forbidden')

            # Missing root rejected
            with self.assertRaises(ProofArtifactError) as ctx_miss:
                extract_closure(
                    shared, project_id=project_id,
                    root_fact_ids=['deadbeefcafebabe'],
                    artifact_kind='independent_result', target_statement='Missing',
                )
            self.assertEqual(ctx_miss.exception.code, 'fact_missing')

            # Cyclic facts rejected
            fid_a, fid_b = '1111111111111111', '2222222222222222'
            facts_dir = shared / 'fact_graph' / 'facts'
            (facts_dir / f'{fid_a}.md').write_text(
                f'---\nfact_id: {fid_a}\nproblem_id: {project_id}\nauthor: worker-1\n'
                f'predecessors: [{fid_b}]\nglossary_introduces: {{}}\nexternal_refs: []\n---\n\n'
                '## statement\nCycle A\n\n## proof\nFrom B\n',
                encoding='utf-8',
            )
            (facts_dir / f'{fid_b}.md').write_text(
                f'---\nfact_id: {fid_b}\nproblem_id: {project_id}\nauthor: worker-1\n'
                f'predecessors: [{fid_a}]\nglossary_introduces: {{}}\nexternal_refs: []\n---\n\n'
                '## statement\nCycle B\n\n## proof\nFrom A\n',
                encoding='utf-8',
            )
            with self.assertRaises(ProofArtifactError) as ctx_cyc:
                extract_closure(
                    shared, project_id=project_id,
                    root_fact_ids=[fid_a],
                    artifact_kind='independent_result', target_statement='Cycle',
                )
            self.assertIn(ctx_cyc.exception.code, ('dependency_cycle', 'fact_tampered'))

            # Tampered existing fact detected both on extract and on check_validity
            extracted_ok = extract_closure(
                shared, project_id=project_id,
                root_fact_ids=[f1], artifact_kind='independent_result', target_statement='Leaf A.',
            )
            fact_path = facts_dir / f'{f1}.md'
            fact_path.write_text(fact_path.read_text(encoding='utf-8') + '\ntampered\n', encoding='utf-8')
            with self.assertRaises(ProofArtifactError) as ctx_tamp:
                extract_closure(
                    shared, project_id=project_id,
                    root_fact_ids=[f1], artifact_kind='independent_result', target_statement='Leaf A.',
                )
            self.assertEqual(ctx_tamp.exception.code, 'fact_tampered')
            val_tamp = check_validity(
                shared,
                closure_fact_ids=extracted_ok['proofManifest']['closureFactIds'],
                fact_digests=extracted_ok['proofManifest']['factDigests'],
            )
            self.assertEqual(val_tamp['status'], 'invalid')
            self.assertEqual(val_tamp['tamperedFactIds'], [f1])


if __name__ == '__main__':
    unittest.main()
