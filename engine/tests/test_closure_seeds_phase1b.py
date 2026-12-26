"""Phase 1B tests: full-DAG read-only closure seed mounting and local seed invalidation."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine.core.factgraph import parse_frontmatter
from hana_math_engine.core.schema import compute_fact_id
from hana_math_engine.research import dispatch


def _req(project_id: str, op: str, args: dict, *, role: str = 'main', author: str = 'main-1',
         run_id: str = 'run-1', verification: dict | None = None) -> dict:
    payload = {
        'schemaVersion': 1,
        'requestId': str(uuid.uuid4()),
        'operation': op,
        'context': {
            'projectId': project_id,
            'runId': run_id,
            'role': role,
            'author': author,
            **({'workerId': 'worker-1'} if role == 'worker' else {}),
        },
        'arguments': args,
    }
    if verification is not None:
        payload['verification'] = verification
    return payload


def _call(data_dir: Path, project_id: str, op: str, args: dict, *, role: str = 'main',
          author: str = 'main-1', run_id: str = 'run-1', verification: dict | None = None) -> dict:
    return dispatch(data_dir, _req(project_id, op, args, role=role, author=author, run_id=run_id, verification=verification))


def _submit_verified(data_dir: Path, project_id: str, statement: str, proof: str, *,
                     predecessors: list[str] | None = None,
                     glossary_introduces: dict[str, str] | None = None,
                     external_refs: list[dict] | None = None) -> str:
    args = {
        'statement': statement,
        'proof': proof,
        'predecessors': list(predecessors or []),
        'glossary_introduces': dict(glossary_introduces or {}),
        'intuition': 'synthetic test fact',
        'external_refs': list(external_refs or []),
    }
    prep = _call(data_dir, project_id, 'prepare_submission', args, role='worker', author='worker-1')
    assert prep['ok'], prep
    ver = {
        'candidateDigest': prep['result']['candidateDigest'],
        'predecessorDigests': prep['result']['predecessorDigests'],
        'verifierSessionId': 'verifier-1',
        'report': {
            'verdict': 'correct',
            'verification_report': {'summary': 'All steps verified.', 'critical_errors': [], 'gaps': []},
            'repair_hints': '',
        },
    }
    sub = _call(data_dir, project_id, 'fact_submit', args, role='worker', author='worker-1', verification=ver)
    assert sub['ok'] and sub['result']['accepted'], sub
    return sub['result']['fact_id']


def _tree_snapshot(root: Path) -> dict[str, str]:
    snap: dict[str, str] = {}
    if not root.exists():
        return snap
    for p in sorted(root.rglob('*')):
        if p.is_file():
            snap[p.relative_to(root).as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    return snap


class TestClosureSeedsPhase1B(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name).resolve()
        self.src_id = 'project-src-0001'
        self.dst_id = 'project-dst-0002'

        # Build source graph: A -> B -> C, plus unrelated U
        self.fid_a = _submit_verified(
            self.data_dir, self.src_id,
            'Axiom A: every compact surface Sigma has finite genus g.',
            'Standard classification of compact surfaces yields finite genus g.',
            glossary_introduces={'Sigma': 'compact orientable surface'},
            external_refs=[{'key': 'Klass2020', 'authors': 'Lee', 'title': 'Surfaces', 'year': 2020}],
        )
        self.fid_b = _submit_verified(
            self.data_dir, self.src_id,
            'Lemma B: on Sigma, the Dirichlet energy satisfies E(u) >= 0.',
            'By positivity of the squared gradient integrand on Sigma, E(u) >= 0.',
            predecessors=[self.fid_a],
            glossary_introduces={'E_dir': 'Dirichlet energy functional'},
        )
        self.fid_c = _submit_verified(
            self.data_dir, self.src_id,
            'Theorem C: harmonic minimizers on Sigma are critical points of E_dir.',
            'Using Lemma B, first variation of E_dir vanishes at minimizers.',
            predecessors=[self.fid_b],
        )
        self.fid_u = _submit_verified(
            self.data_dir, self.src_id,
            'Unrelated U: auxiliary spectral estimate outside closure.',
            'Direct integration by parts on the boundary yields the spectral estimate cleanly.',
        )

        # Extract verified closure from source project
        ext = _call(self.data_dir, self.src_id, 'proof_artifact_extract', {
            'rootFactIds': [self.fid_c],
            'artifactKind': 'independent_result',
            'targetStatement': 'Theorem C: harmonic minimizers on Sigma are critical points of E_dir.',
        })
        self.assertTrue(ext['ok'], ext)
        self.artifact = ext['result']
        self.artifact_id = 'pa-src0001abcde'

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _mount_args(self) -> dict:
        return {
            'sourceProjectId': self.src_id,
            'sourceArtifactId': self.artifact_id,
            'sourceContentHash': self.artifact['contentHash'],
            'rootFactIds': list(self.artifact['rootFactIds']),
            'facts': [
                {
                    'factId': f['factId'],
                    'sourceContentSha256': f['sha256'],
                    'problemId': f['problemId'],
                    'author': f['author'],
                    'predecessors': list(f['predecessors']),
                    'statement': f['statement'],
                    'proof': f['proof'],
                    'intuition': f['intuition'],
                    'glossaryIntroduces': dict(f['glossaryIntroduces']),
                    'externalRefs': list(f['externalRefs']),
                }
                for f in self.artifact['facts']
            ],
            'glossary': dict(self.artifact['definitions']),
        }

    def test_historical_flat_seeds_and_imports_are_readable_without_replaying_a_merge(self):
        # A v1 seed is a local root with the original project and Fact ID.
        projects = self.data_dir / 'context/projects'
        source = projects / self.src_id / 'shared/fact_graph'
        target = projects / self.dst_id / 'shared/fact_graph'
        fid = self.fid_a
        raw = (source / 'facts' / f'{fid}.md').read_bytes()
        mounted = raw.replace(b'author: worker-1\n', b'author: parent-seed\n')
        (target / 'facts').mkdir(parents=True)
        (target / 'facts' / f'{fid}.md').write_bytes(mounted)
        pin = {'factId': fid, 'parentProjectId': self.src_id, 'parentAuthor': 'worker-1',
               'parentSha256': hashlib.sha256(raw).hexdigest(), 'mountedSha256': hashlib.sha256(mounted).hexdigest(),
               'statementPreview': 'Axiom A'}
        (target / 'seeds.json').write_text(json.dumps({
            'version': 1, 'parentProjectId': self.src_id, 'seeds': {fid: pin},
        }), encoding='utf-8')

        def call(op, args=None):
            return _call(self.data_dir, self.dst_id, op, args or {}, run_id=f'control-{uuid.uuid4()}')

        before = _tree_snapshot(target)
        status = call('seed_status')['result']
        self.assertEqual(status['mode'], 'subproject_flat')
        self.assertEqual(status['parentProjectId'], self.src_id)
        self.assertEqual(status['seeds'], {fid: pin})
        self.assertTrue(call('fact_frontier')['result']['frontier'][0]['is_seed'])
        preview = call('fact_prune_preview', {'fact_ids': [fid]})['result']
        self.assertEqual(preview['blocked_seeds'], [fid])
        self.assertEqual(preview['prunable'], [])
        self.assertEqual(preview['count'], 0)
        self.assertEqual(preview['proof_chars'], 0)
        for op, fields in [('fact_revoke', {'fact_id': fid}), ('fact_prune', {'fact_ids': [fid]})]:
            self.assertEqual(call(op, {**fields, 'reason': 'fixture'})['error']['code'], 'seed_readonly')
        self.assertEqual(_tree_snapshot(target), before)

        got = _call(self.data_dir, self.dst_id, 'fact_get', {'fact_id': fid}, role='worker', author='worker-1')
        self.assertIn('author: parent-seed', got['result']['markdown'])
        self.assertEqual(got['result']['predecessors'], [])
        child = _submit_verified(self.data_dir, self.dst_id, 'Child step.', 'Cite the inherited root.', predecessors=[fid])
        preview = call('fact_prune_preview', {'fact_ids': [child]})['result']
        self.assertEqual(preview['prunable'], [child])
        self.assertEqual(preview['shared_boundary'], [fid])
        self.assertEqual(preview['blocked_seeds'], [])

        # The parent dashboard retains the provenance of earlier imports.
        ledger = {'version': 1, 'nextSeq': 2, 'imports': [{
            'importId': 'imp-0001', 'subgoalId': 'sg-1', 'childProjectId': self.dst_id, 'author': 'sub-dst',
            'mode': 'encapsulated', 'importedParentFactIds': [self.fid_b], 'seedFactIds': [fid],
            'closure': [{'childFactId': child, 'author': 'René', 'statementPreview': 'Child step.', 'selected': True}],
        }]}
        (source / 'imports.json').write_text(json.dumps(ledger), encoding='utf-8')
        before = _tree_snapshot(source)
        parent = _call(self.data_dir, self.src_id, 'dashboard_factgraph', {}, run_id=f'control-{uuid.uuid4()}')
        self.assertEqual(parent['result']['graph']['provenance']['imports'], [{**ledger['imports'][0], 'closureCount': 1}])
        self.assertEqual(_tree_snapshot(source), before)

    def test_prune_preview_stops_at_mounted_closure_and_matches_execution(self) -> None:
        mounted = _call(self.data_dir, self.dst_id, 'seed_mount_closure', self._mount_args())
        self.assertTrue(mounted['ok'], mounted)
        local = _submit_verified(
            self.data_dir, self.dst_id, 'Corollary D: the energy is bounded below.',
            'By Lemma B the energy is nonnegative, hence bounded below by zero.',
            predecessors=[self.fid_b],
        )
        frontier = _call(self.data_dir, self.dst_id, 'fact_frontier', {})['result']['frontier']
        self.assertEqual({tip['fact_id']: tip['is_seed'] for tip in frontier}, {self.fid_c: True, local: False})
        targets = [self.fid_b, self.fid_c, local]
        preview = _call(self.data_dir, self.dst_id, 'fact_prune_preview', {'fact_ids': targets})['result']
        self.assertEqual(preview['blocked_seeds'], [self.fid_b, self.fid_c])
        self.assertEqual(preview['blocked_by_dependents'], [])
        self.assertEqual(preview['prunable'], [local])
        self.assertEqual(preview['count'], 1)
        self.assertEqual(preview['shared_boundary'], [self.fid_b])
        denied = _call(self.data_dir, self.dst_id, 'fact_prune', {'fact_ids': targets, 'reason': 'Includes seeds'})
        self.assertEqual(denied['error']['code'], 'seed_readonly')
        pruned = _call(self.data_dir, self.dst_id, 'fact_prune', {
            'fact_ids': preview['prunable'], 'reason': 'Fold local corollary only',
        })
        self.assertTrue(pruned['ok'], pruned)
        self.assertEqual(pruned['result']['pruned'], [local])

    def test_full_dag_mount_intermediate_citation_and_self_contained_artifact(self) -> None:
        args = self._mount_args()
        args['glossary'].update({f'k{i}': f'value {i}' for i in range(200)})
        args['glossary']['f: B^n -> R^n'] = '# notation with colon and leading hash  '
        mounted = _call(self.data_dir, self.dst_id, 'seed_mount_closure', args)
        self.assertTrue(mounted['ok'], mounted)
        res = mounted['result']
        self.assertEqual(res['mode'], 'closure_dag')
        self.assertEqual(res['mountedCount'], 3)
        glossary_path = self.data_dir / 'context/projects' / self.dst_id / 'shared/fact_graph/glossary.json'
        self.assertEqual(json.loads(glossary_path.read_bytes()), args['glossary'])
        self.assertEqual(res['edgeCount'], 2)
        self.assertEqual(set(res['seedFactIds']), {self.fid_a, self.fid_b, self.fid_c})
        self.assertNotIn(self.fid_u, res['seedFactIds'])

        # Double mounting rejected
        again = _call(self.data_dir, self.dst_id, 'seed_mount_closure', self._mount_args())
        self.assertFalse(again['ok'])
        self.assertEqual(again['error']['code'], 'already_mounted')

        # Internal DAG edges preserved verbatim (B -> A, C -> B)
        got_b = _call(self.data_dir, self.dst_id, 'fact_get', {'fact_id': self.fid_b})
        self.assertTrue(got_b['ok'], got_b)
        self.assertEqual(got_b['result']['predecessors'], [self.fid_a])
        got_c = _call(self.data_dir, self.dst_id, 'fact_get', {'fact_id': self.fid_c})
        self.assertEqual(got_c['result']['predecessors'], [self.fid_b])

        # seed_status exposes origin=seeded, readonly=True, and exact seedProvenance
        status = _call(self.data_dir, self.dst_id, 'seed_status', {})
        self.assertTrue(status['ok'], status)
        st = status['result']
        self.assertEqual(st['mode'], 'closure_dag')
        self.assertEqual(st['source']['sourceProjectId'], self.src_id)
        self.assertEqual(st['source']['sourceArtifactId'], self.artifact_id)
        self.assertEqual(st['seeds'][self.fid_b]['origin'], 'seeded')
        self.assertIs(st['seeds'][self.fid_b]['readonly'], True)
        self.assertEqual(st['seeds'][self.fid_b]['seedProvenance']['sourceFactId'], self.fid_b)

        # Graph navigation, search, and dashboard factgraph work cleanly over full-DAG seeds
        gmap = _call(self.data_dir, self.dst_id, 'fact_graph_map', {})
        self.assertTrue(gmap['ok'], gmap)
        dash = _call(self.data_dir, self.dst_id, 'dashboard_factgraph', {},
                     role='main', author='main-1', run_id=f'control-{uuid.uuid4()}')
        self.assertTrue(dash['ok'], dash)
        self.assertEqual(dash['result']['graph']['provenance']['seedMode'], 'closure_dag')
        self.assertEqual(set(dash['result']['graph']['provenance']['seedFactIds']),
                         {self.fid_a, self.fid_b, self.fid_c})

        # Worker can cite intermediate seeded lemma B directly (not collapsed!) and build D -> E
        fid_d = _submit_verified(
            self.data_dir, self.dst_id,
            'Corollary D: strict positivity for non-constant maps follows from Lemma B.',
            'Applying Lemma B to non-constant maps yields E_dir(u) > 0.',
            predecessors=[self.fid_b],
        )
        fid_e = _submit_verified(
            self.data_dir, self.dst_id,
            'Theorem E: combining Theorem C and Corollary D classifies non-trivial minimizers.',
            'Combine Theorem C with Corollary D to conclude uniqueness.',
            predecessors=[self.fid_c, fid_d],
        )

        # Extracting a Proof Artifact in dst_id produces a 100% self-contained 5-fact DAG
        ext_dst = _call(self.data_dir, self.dst_id, 'proof_artifact_extract', {
            'rootFactIds': [fid_e],
            'artifactKind': 'goal_proof',
            'targetStatement': 'Theorem E: combining Theorem C and Corollary D classifies non-trivial minimizers.',
        })
        self.assertTrue(ext_dst['ok'], ext_dst)
        dst_art = ext_dst['result']
        self.assertEqual(set(dst_art['proofManifest']['closureFactIds']),
                         {self.fid_a, self.fid_b, self.fid_c, fid_d, fid_e})
        self.assertEqual(dst_art['proofManifest']['edgeCount'], 5)
        self.assertEqual(dst_art['currentValidity']['status'], 'valid')

        # Mounted seeds cannot be revoked via fact_revoke
        rev = _call(self.data_dir, self.dst_id, 'fact_revoke',
                    {'fact_id': self.fid_b, 'reason': 'attempt revoke seed'})
        self.assertFalse(rev['ok'])
        self.assertEqual(rev['error']['code'], 'seed_readonly')

    def test_seed_invalidate_cascades_blocks_writes_and_preserves_source(self) -> None:
        mounted = _call(self.data_dir, self.dst_id, 'seed_mount_closure', self._mount_args())
        self.assertTrue(mounted['ok'], mounted)

        fid_d = _submit_verified(
            self.data_dir, self.dst_id,
            'Corollary D depending on intermediate seed B.',
            'Follows directly from Lemma B by restricting to smooth non-constant variations.',
            predecessors=[self.fid_b],
        )
        fid_e = _submit_verified(
            self.data_dir, self.dst_id,
            'Theorem E depending on C and D.',
            'Follows from Theorem C and Corollary D by combining criticality with strict positivity.',
            predecessors=[self.fid_c, fid_d],
        )
        ext_before = _call(self.data_dir, self.dst_id, 'proof_artifact_extract', {
            'rootFactIds': [fid_e],
            'artifactKind': 'goal_proof',
            'targetStatement': 'Theorem E depending on C and D.',
        })
        self.assertTrue(ext_before['ok'], ext_before)

        # Snapshot ENTIRE source project directory before local seed_invalidate
        src_root = self.data_dir / 'context' / 'projects' / self.src_id
        src_snap_before = _tree_snapshot(src_root)
        self.assertTrue(src_snap_before, 'source project files must exist')

        # Invalidating non-seed local fact D rejected
        bad_non_seed = _call(self.data_dir, self.dst_id, 'seed_invalidate', {
            'factId': fid_d,
            'reason': 'not a seed',
        })
        self.assertFalse(bad_non_seed['ok'])
        self.assertEqual(bad_non_seed['error']['code'], 'not_a_seed')

        # Worker cannot call seed_invalidate (main-only)
        bad_role = _call(self.data_dir, self.dst_id, 'seed_invalidate', {
            'factId': self.fid_b,
            'reason': 'worker forbidden',
        }, role='worker', author='worker-1')
        self.assertFalse(bad_role['ok'])
        self.assertEqual(bad_role['error']['code'], 'forbidden')

        # Main marks intermediate seed B locally invalidated
        inv = _call(self.data_dir, self.dst_id, 'seed_invalidate', {
            'factId': self.fid_b,
            'reason': 'Found sign error in energy inequality under non-orientable boundary.',
            'evidenceSummary': 'Counterexample on Mobius strip.',
        })
        self.assertTrue(inv['ok'], inv)
        ir = inv['result']
        self.assertEqual(ir['invalidatedFactId'], self.fid_b)
        self.assertEqual(ir['seedProvenance']['sourceProjectId'], self.src_id)
        self.assertEqual(ir['seedProvenance']['sourceArtifactId'], self.artifact_id)
        self.assertEqual(ir['seedProvenance']['sourceFactId'], self.fid_b)
        self.assertEqual(ir['affectedSeedFactIds'], [self.fid_c])
        self.assertEqual(ir['affectedLocalFactIds'], sorted([fid_d, fid_e]))
        self.assertEqual(ir['affectedFactIds'], sorted([self.fid_b, self.fid_c, fid_d, fid_e]))
        self.assertNotIn(self.fid_a, ir['affectedFactIds'])

        # Duplicate invalidation rejected
        dup = _call(self.data_dir, self.dst_id, 'seed_invalidate', {
            'factId': self.fid_b,
            'reason': 'duplicate attempt',
        })
        self.assertFalse(dup['ok'])
        self.assertEqual(dup['error']['code'], 'already_invalidated')

        # Worker citing invalidated seed B directly -> blocked
        prep_b = _call(self.data_dir, self.dst_id, 'prepare_submission', {
            'statement': 'Attempt using B.',
            'proof': 'Uses B.',
            'predecessors': [self.fid_b],
        }, role='worker', author='worker-1')
        self.assertFalse(prep_b['ok'])
        self.assertEqual(prep_b['error']['code'], 'seed_invalidated')

        # Worker citing downstream local fact E (transitively tainted by B) -> blocked
        prep_e = _call(self.data_dir, self.dst_id, 'prepare_submission', {
            'statement': 'Attempt using E.',
            'proof': 'Uses E.',
            'predecessors': [fid_e],
        }, role='worker', author='worker-1')
        self.assertFalse(prep_e['ok'])
        self.assertEqual(prep_e['error']['code'], 'seed_invalidated')

        # Worker citing unaffected ancestor seed A -> still allowed!
        fid_alt = _submit_verified(
            self.data_dir, self.dst_id,
            'Alternative Lemma B2: corrected bound directly from Axiom A.',
            'Derived solely from Axiom A without using flawed Lemma B.',
            predecessors=[self.fid_a],
        )
        self.assertTrue(fid_alt)

        # Proof Artifact extraction over tainted closure -> blocked
        bad_ext = _call(self.data_dir, self.dst_id, 'proof_artifact_extract', {
            'rootFactIds': [fid_e],
            'artifactKind': 'goal_proof',
            'targetStatement': 'Theorem E depending on C and D.',
        })
        self.assertFalse(bad_ext['ok'])
        self.assertEqual(bad_ext['error']['code'], 'seed_invalidated')

        # Previously extracted closure dynamically evaluates to invalid!
        val_after = _call(self.data_dir, self.dst_id, 'proof_artifact_check_validity', {
            'closureFactIds': ext_before['result']['proofManifest']['closureFactIds'],
            'factDigests': ext_before['result']['proofManifest']['factDigests'],
        })
        self.assertTrue(val_after['ok'], val_after)
        self.assertEqual(val_after['result']['status'], 'invalid')
        self.assertEqual(val_after['result']['invalidatedSeedFactIds'], [self.fid_b])
        self.assertIn(self.fid_b, val_after['result']['invalidationReasons'])

        # Source project MUST be 100% byte-for-byte untouched!
        src_snap_after = _tree_snapshot(src_root)
        self.assertEqual(src_snap_before, src_snap_after)

    def test_mount_validation_rejects_dangling_cyclic_unreachable_and_tampered(self) -> None:
        base_args = self._mount_args()

        # 1) Self-mounting rejected
        self_mount = _call(self.data_dir, self.src_id, 'seed_mount_closure', base_args)
        self.assertFalse(self_mount['ok'])
        self.assertEqual(self_mount['error']['code'], 'invalid_request')

        # 2) Dangling predecessor rejected (drop Axiom A while keeping B -> A)
        dangling = dict(base_args)
        dangling['facts'] = [f for f in base_args['facts'] if f['factId'] != self.fid_a]
        r_dang = _call(self.data_dir, 'project-bad-dang', 'seed_mount_closure', dangling)
        self.assertFalse(r_dang['ok'])
        self.assertEqual(r_dang['error']['code'], 'dangling_predecessor')
        self.assertFalse((self.data_dir / 'context' / 'projects' / 'project-bad-dang' / 'shared' / 'fact_graph' / 'seeds.json').exists())

        # 3) Unreachable orphan fact rejected (include U which is not reachable from root C)
        u_fact = _call(self.data_dir, self.src_id, 'fact_get', {'fact_id': self.fid_u})['result']
        u_raw = (self.data_dir / 'context' / 'projects' / self.src_id / 'shared' / 'fact_graph' / 'facts' / f'{self.fid_u}.md').read_bytes()
        unreach = dict(base_args)
        unreach['facts'] = list(base_args['facts']) + [{
            'factId': self.fid_u,
            'sourceContentSha256': hashlib.sha256(u_raw).hexdigest(),
            'markdown': u_raw.decode('utf-8'),
        }]
        r_unreach = _call(self.data_dir, 'project-bad-unreach', 'seed_mount_closure', unreach)
        self.assertFalse(r_unreach['ok'])
        self.assertEqual(r_unreach['error']['code'], 'unreachable_fact')

        # 4) Tampered statement mismatching compute_fact_id rejected
        tampered = dict(base_args)
        tampered['facts'] = [dict(f) for f in base_args['facts']]
        tampered['facts'][0]['statement'] = 'Forged statement!'
        r_tamp = _call(self.data_dir, 'project-bad-tamp', 'seed_mount_closure', tampered)
        self.assertFalse(r_tamp['ok'])
        self.assertEqual(r_tamp['error']['code'], 'fact_tampered')

        # 5) Cyclic dependency rejected (via markdown mode with two mutually dependent facts)
        f1_id = '1111111111111111'
        f2_id = '2222222222222222'
        md1 = f'---\nfact_id: {f1_id}\nproblem_id: {self.src_id}\nauthor: worker-1\npredecessors: [{f2_id}]\nglossary_introduces: {{}}\nexternal_refs: []\n---\n\n## statement\nS1\n\n## proof\nP1\n'
        md2 = f'---\nfact_id: {f2_id}\nproblem_id: {self.src_id}\nauthor: worker-1\npredecessors: [{f1_id}]\nglossary_introduces: {{}}\nexternal_refs: []\n---\n\n## statement\nS2\n\n## proof\nP2\n'
        cyc_args = {
            'sourceProjectId': self.src_id,
            'sourceArtifactId': self.artifact_id,
            'sourceContentHash': 'f' * 64,
            'rootFactIds': [f1_id],
            'facts': [
                {'factId': f1_id, 'sourceContentSha256': hashlib.sha256(md1.encode('utf-8')).hexdigest(), 'markdown': md1},
                {'factId': f2_id, 'sourceContentSha256': hashlib.sha256(md2.encode('utf-8')).hexdigest(), 'markdown': md2},
            ],
        }
        r_cyc = _call(self.data_dir, 'project-bad-cyc', 'seed_mount_closure', cyc_args)
        self.assertFalse(r_cyc['ok'])
        self.assertEqual(r_cyc['error']['code'], 'dependency_cycle')

    def test_closure_mount_preserves_multi_author_array_and_string_external_refs(self) -> None:
        src_multi = 'project-src-multi'
        dst_multi = 'project-dst-multi'
        refs_string = [
            {'key': 'Classic2020', 'authors': 'Single Author', 'title': 'Compact Surfaces', 'year': 2020},
        ]
        refs_two_authors = [
            {
                'key': 'FL2014',
                'authors': ['Author One', 'Author Two'],
                'title': 'Free Boundary Surfaces',
                'year': 2014,
                'cited_for': 'Theorem 1.1',
            },
        ]
        refs_three_authors_nested = [
            {
                'key': 'FKS2023',
                'authors': ['Author Alpha', 'Author Beta', 'Author Gamma'],
                'title': 'Index Bounds',
                'year': 2023,
                'meta': {'tags': ['index', 'rigidity']},
            },
        ]

        f1 = _submit_verified(
            self.data_dir, src_multi,
            'Synthetic Lemma 1: baseline surface compactness property.',
            'Standard compactness argument citing Classic2020 establishes Synthetic Lemma 1.',
            glossary_introduces={'M_0': 'compact manifold with boundary'},
            external_refs=refs_string,
        )
        f2 = _submit_verified(
            self.data_dir, src_multi,
            'Synthetic Lemma 2: free boundary area bound on M_0.',
            'Combining Synthetic Lemma 1 with FL2014 gives the required area bound on M_0.',
            predecessors=[f1],
            external_refs=refs_two_authors,
        )
        f3 = _submit_verified(
            self.data_dir, src_multi,
            'Synthetic Theorem 3: Morse index rigidity on M_0.',
            'Applying Synthetic Lemma 2 alongside FKS2023 yields Morse index rigidity on M_0.',
            predecessors=[f2],
            external_refs=refs_three_authors_nested,
        )

        ext = _call(self.data_dir, src_multi, 'proof_artifact_extract', {
            'rootFactIds': [f3],
            'artifactKind': 'independent_result',
            'targetStatement': 'Synthetic Theorem 3: Morse index rigidity on M_0.',
        })
        self.assertTrue(ext['ok'], ext)
        art = ext['result']

        mount_args = {
            'sourceProjectId': src_multi,
            'sourceArtifactId': 'pa-multi0001abc',
            'sourceContentHash': art['contentHash'],
            'rootFactIds': list(art['rootFactIds']),
            'facts': [
                {
                    'factId': f['factId'],
                    'sourceContentSha256': f['sha256'],
                    'problemId': f['problemId'],
                    'author': f['author'],
                    'predecessors': list(f['predecessors']),
                    'statement': f['statement'],
                    'proof': f['proof'],
                    'intuition': f['intuition'],
                    'glossaryIntroduces': dict(f['glossaryIntroduces']),
                    'externalRefs': list(f['externalRefs']),
                }
                for f in art['facts']
            ],
            'glossary': dict(art['definitions']),
        }
        mounted = _call(self.data_dir, dst_multi, 'seed_mount_closure', mount_args)
        self.assertTrue(mounted['ok'], mounted)
        self.assertEqual(mounted['result']['mountedCount'], 3)
        self.assertEqual(mounted['result']['edgeCount'], 2)
        self.assertEqual(set(mounted['result']['seedFactIds']), {f1, f2, f3})

        # Verify every mounted fact preserves exact external_refs (arrays and strings) without coercion
        expected_authors = {
            f1: ['Single Author'],
            f2: [['Author One', 'Author Two']],
            f3: [['Author Alpha', 'Author Beta', 'Author Gamma']],
        }
        for fid, want_authors in expected_authors.items():
            got = _call(self.data_dir, dst_multi, 'fact_get', {'fact_id': fid})
            self.assertTrue(got['ok'], got)
            fm = parse_frontmatter(got['result']['markdown'])
            self.assertEqual([r['authors'] for r in fm['external_refs']], want_authors)
        got_f3 = _call(self.data_dir, dst_multi, 'fact_get', {'fact_id': f3})
        self.assertEqual(
            parse_frontmatter(got_f3['result']['markdown'])['external_refs'][0]['meta'],
            {'tags': ['index', 'rigidity']},
        )

        # Re-extracting from mounted closure yields identical contentHash, edges, and refs
        re_ext = _call(self.data_dir, dst_multi, 'proof_artifact_extract', {
            'rootFactIds': [f3],
            'artifactKind': 'independent_result',
            'targetStatement': 'Synthetic Theorem 3: Morse index rigidity on M_0.',
        })
        self.assertTrue(re_ext['ok'], re_ext)
        self.assertEqual(re_ext['result']['contentHash'], art['contentHash'])
        self.assertEqual(re_ext['result']['proofManifest']['factCount'], 3)
        self.assertEqual(re_ext['result']['proofManifest']['edgeCount'], 2)
        self.assertEqual(re_ext['result']['externalRefs'], art['externalRefs'])

    def test_closure_mount_rejects_excessive_nesting_and_preserves_global_depth_limit(self) -> None:
        base_args = self._mount_args()

        # 1) Overly deep nesting inside externalRefs (exceeding fact_submit's MAX_DEPTH=6) rejected
        deep_ref_args = dict(base_args)
        deep_ref_args['facts'] = [dict(f) for f in base_args['facts']]
        deep_ref_args['facts'][0]['externalRefs'] = [
            {'key': 'TooDeep', 'authors': [[['depth-exceeds-fact-submit-limit']]]},
        ]
        r_deep_ref = _call(self.data_dir, 'project-bad-deep-ref', 'seed_mount_closure', deep_ref_args)
        self.assertFalse(r_deep_ref['ok'])
        self.assertEqual(r_deep_ref['error']['code'], 'invalid_request')
        self.assertEqual(r_deep_ref['error']['message'], 'object nesting limit')
        self.assertFalse(
            (self.data_dir / 'context' / 'projects' / 'project-bad-deep-ref' / 'shared' / 'fact_graph' / 'seeds.json').exists()
        )

        # 2) Overly deep nesting outside externalRefs inside a fact item still rejected at global MAX_DEPTH=6
        deep_other_args = dict(base_args)
        deep_other_args['facts'] = [dict(f) for f in base_args['facts']]
        deep_other_args['facts'][0]['bogus'] = {'a': {'b': {'c': 'too-deep-outside-refs'}}}
        r_deep_other = _call(self.data_dir, 'project-bad-deep-other', 'seed_mount_closure', deep_other_args)
        self.assertFalse(r_deep_other['ok'])
        self.assertEqual(r_deep_other['error']['code'], 'invalid_request')
        self.assertEqual(r_deep_other['error']['message'], 'object nesting limit')

        # 3) Non-list or non-dict externalRefs rejected cleanly
        bad_refs_str = dict(base_args)
        bad_refs_str['facts'] = [dict(f) for f in base_args['facts']]
        bad_refs_str['facts'][0]['externalRefs'] = 'not-a-list'
        r_str_refs = _call(self.data_dir, 'project-bad-refs-str', 'seed_mount_closure', bad_refs_str)
        self.assertFalse(r_str_refs['ok'])
        self.assertEqual(r_str_refs['error']['code'], 'invalid_request')

        bad_refs_elem = dict(base_args)
        bad_refs_elem['facts'] = [dict(f) for f in base_args['facts']]
        bad_refs_elem['facts'][0]['externalRefs'] = ['bare-string-entry']
        r_elem_refs = _call(self.data_dir, 'project-bad-refs-elem', 'seed_mount_closure', bad_refs_elem)
        self.assertFalse(r_elem_refs['ok'])
        self.assertEqual(r_elem_refs['error']['code'], 'invalid_request')

        # 4) Global MAX_DEPTH=6 still enforced on unrelated operations (prepare_submission and gm_add)
        deep_submit = _call(self.data_dir, self.src_id, 'prepare_submission', {
            'statement': 'Deep ref check.',
            'proof': 'Checks that global MAX_DEPTH=6 still applies to prepare_submission.',
            'external_refs': [{'key': 'TooDeep', 'authors': [[['depth-7']]]}],
        }, role='worker', author='worker-1')
        self.assertFalse(deep_submit['ok'])
        self.assertEqual(deep_submit['error']['code'], 'invalid_request')
        self.assertEqual(deep_submit['error']['message'], 'object nesting limit')

        deep_gm = _call(self.data_dir, self.src_id, 'gm_add', {
            'kind': 'direction',
            'claim': 'Deep link nesting check.',
            'verifiable': False,
            'links': {'a': {'b': {'c': {'d': {'e': 'depth-7'}}}}},
        })
        self.assertFalse(deep_gm['ok'])
        self.assertEqual(deep_gm['error']['code'], 'invalid_request')
        self.assertEqual(deep_gm['error']['message'], 'object nesting limit')


if __name__ == '__main__':
    unittest.main()
