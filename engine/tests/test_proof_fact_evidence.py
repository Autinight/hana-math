"""Read-only, closure-verified Fact evidence through the real research dispatcher."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine import research
from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine.proof_artifact import MAX_CLOSURE_FACTS


class TestProofFactEvidence(unittest.TestCase):
    project_id = 'project-evidence'

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name).resolve()
        self.project = self.data / 'context' / 'projects' / self.project_id
        self.graph = FactGraph(self.project / 'shared')
        self.leaf = self.add('Axiom')
        self.left = self.add('Left', [self.leaf])
        self.right = self.add('Right', [self.leaf])
        self.preds = sorted([self.left, self.right], reverse=True)
        self.statement = '结论\nSecond line.'
        self.root = self.add(self.statement, self.preds)
        self.add('Unrelated')

    def add(self, statement, preds=None):
        return self.graph.add(problem_id=self.project_id, author='private-author', statement=statement,
                              predecessors=preds, proof='Private proof.', intuition='Private intuition.')

    def call(self, op, args, *, role='main', project_id=None):
        return research.dispatch(self.data, {
            'schemaVersion': 1, 'requestId': str(uuid.uuid4()), 'operation': op, 'arguments': args,
            'context': {'projectId': project_id or self.project_id, 'runId': 'control-evidence',
                        'role': role, 'author': 'saved-' + role},
        })

    def evidence(self, fid, **kwargs):
        return self.call('proof_fact_evidence', {'factId': fid}, **kwargs)

    def extract(self, target):
        return self.call('proof_artifact_extract', {
            'rootFactIds': [self.root], 'artifactKind': 'goal_proof', 'targetStatement': target,
        })

    def rejected(self, response, code):
        self.assertFalse(response['ok'], response)
        self.assertEqual(response['error']['code'], code, response)
        self.assertNotIn('mutationState', response['error'])
        self.assertNotIn(str(self.data), str(response))

    def snapshot(self):
        return {p.relative_to(self.project): p.read_bytes() if p.is_file() else None
                for p in self.project.rglob('*')}

    def test_minimal_deterministic_manifest_before_and_after_prune(self):
        order = [self.leaf, *sorted(self.preds), self.root]
        digests = {fid: hashlib.sha256((self.graph.facts_dir / f'{fid}.md').read_bytes()).hexdigest()
                   for fid in order}
        expected = {
            'projectId': self.project_id, 'factId': self.root, 'statement': '结论\nSecond line.',
            'predecessors': self.preds, 'sha256': digests[self.root], 'pruned': False,
            'proofManifest': {'closureFactIds': order, 'factDigests': digests},
        }
        extracted = self.extract(self.statement)
        self.assertTrue(extracted['ok'], extracted)
        artifact = extracted['result']
        self.assertEqual(artifact['targetStatement'], expected['statement'])
        self.assertEqual(artifact['proofManifest']['closureFactIds'], order)
        for pruned in (False, True):
            if pruned:
                self.graph.prune([self.root, self.left], 'Archive suffix')
                ext_pruned = self.extract(self.statement)
                self.rejected(ext_pruned, 'fact_pruned')
                self.assertEqual(ext_pruned['error'].get('details', {}).get('prunedFactIds'), [self.left, self.root])
            before = self.snapshot()
            expected['pruned'] = pruned
            for _ in range(2):
                response = self.evidence(self.root)
                self.assertTrue(response['ok'], response)
                self.assertEqual(response['result'], expected)
                self.assertIs(response['result']['pruned'], pruned)
                self.assertEqual(list(response['result']['proofManifest']['factDigests']), order)
            self.assertEqual(self.snapshot(), before)
        # A mixed graph must not mark an active root as pruned, nor allow extraction.
        (self.graph.pruned_dir / f'{self.root}.md').rename(self.graph.facts_dir / f'{self.root}.md')
        self.assertIs(self.evidence(self.root)['result']['pruned'], False)
        ext_mixed = self.extract(self.statement)
        self.rejected(ext_mixed, 'fact_pruned')
        self.assertEqual(ext_mixed['error'].get('details', {}).get('prunedFactIds'), [self.left])

    def test_evidence_is_not_an_artifact_target(self):
        statement = '长' * 11000
        self.root = self.add(statement)
        self.rejected(self.extract(None), 'invalid_request')
        self.assertEqual(self.extract(statement)['result']['targetStatement'], statement)
        self.assertEqual(self.evidence(self.root)['result']['statement'], statement)

    def test_main_only_strict_arguments_and_no_project_creation(self):
        for role in ('worker', 'verifier'):
            self.rejected(self.evidence(self.root, role=role), 'forbidden')
        for args in ({}, {'fact_id': self.root}, {'factId': self.root, 'includeProof': True},
                     {'factId': self.root[:8]}, {'factId': 'F' * 16}, {'factId': None}, {'factId': [self.root]}):
            with self.subTest(args=args):
                self.rejected(self.call('proof_fact_evidence', args), 'invalid_request')
        self.rejected(self.evidence(self.root, project_id='project-absent'), 'io_error')
        self.assertFalse((self.project.parent / 'project-absent').exists())
        self.rejected(self.evidence('0' * 16), 'fact_missing')

    def test_revoked_root_and_transitive_dependency(self):
        self.graph.prune([self.root, self.left, self.right], 'Archive dependents')
        self.graph.revoke(self.leaf, 'Withdraw axiom')
        self.rejected(self.evidence(self.leaf), 'fact_revoked')
        self.rejected(self.evidence(self.root), 'fact_revoked')
        # A stale archive copy must never mask a revocation.
        name = f'{self.leaf}.md'
        (self.graph.pruned_dir / name).write_bytes((self.graph.revoked_dir / name).read_bytes())
        self.rejected(self.evidence(self.root), 'fact_revoked')

    def test_missing_corrupt_or_unsafe_pruned_dependency(self):
        self.graph.prune([self.root, self.left, self.right, self.leaf], 'Archive closure')
        path = self.graph.pruned_dir / f'{self.leaf}.md'
        raw = path.read_bytes()
        for damaged, code in ((b'\xff', 'invalid_fact'), (b'---\n', 'invalid_fact'),
                              (raw.replace(b'Private proof.', b'Altered.'), 'fact_tampered')):
            path.write_bytes(damaged)
            self.rejected(self.evidence(self.root), code)
        path.rename(self.data / 'moved.md')
        self.rejected(self.evidence(self.root), 'fact_missing')
        path.hardlink_to(self.data / 'moved.md')
        self.rejected(self.evidence(self.root), 'unsafe_path')

    def test_closure_limit_counts_transitive_facts(self):
        fid = self.leaf
        for i in range(MAX_CLOSURE_FACTS - 1):
            fid = self.add(f'Step {i}', [fid])
        result = self.evidence(fid)
        self.assertTrue(result['ok'], result)
        self.assertEqual(len(result['result']['proofManifest']['closureFactIds']), MAX_CLOSURE_FACTS)
        self.rejected(self.evidence(self.add('Overflow', [fid])), 'closure_too_large')

    def mount_seed(self):
        raw = (self.graph.facts_dir / f'{self.leaf}.md').read_bytes()
        dst = 'project-derived'
        mounted = self.call('seed_mount_closure', {
            'sourceProjectId': self.project_id, 'sourceArtifactId': 'pa-source', 'sourceContentHash': 'a' * 64,
            'rootFactIds': [self.leaf], 'facts': [{'factId': self.leaf, 'markdown': raw.decode('utf-8'),
                                                  'sourceContentSha256': hashlib.sha256(raw).hexdigest()}],
        }, project_id=dst)
        self.assertTrue(mounted['ok'], mounted)
        self.project_id = dst
        self.project = self.project.parent / dst
        self.graph = FactGraph(self.project / 'shared')
        self.root = self.add('Derived', [self.add('Intermediate', [self.leaf])])

    def test_invalidated_seed_rejects_transitive_evidence(self):
        self.mount_seed()
        self.assertIn(self.leaf, self.evidence(self.root)['result']['proofManifest']['closureFactIds'])
        invalid = self.call('seed_invalidate', {'factId': self.leaf, 'reason': 'Private reason'})
        self.assertTrue(invalid['ok'], invalid)
        for fid in (self.root, self.leaf):
            response = self.evidence(fid)
            self.rejected(response, 'seed_invalidated')
            self.assertNotIn('Private reason', str(response))

    def test_mounted_digest_cycle_and_corrupt_seed_store(self):
        self.mount_seed()
        path = self.graph.facts_dir / f'{self.leaf}.md'
        raw = path.read_bytes().replace(b'predecessors: []', f'predecessors: [{self.root}]'.encode())
        path.write_bytes(raw)
        self.rejected(self.evidence(self.root), 'fact_tampered')
        # A consistent mounted digest lets this corrupt fixture reach the DFS cycle guard.
        seeds = self.graph.dir / 'seeds.json'
        store = json.loads(seeds.read_bytes())
        store['seeds'][self.leaf].update(mountedSha256=hashlib.sha256(raw).hexdigest(), predecessors=[self.root])
        seeds.write_text(json.dumps(store), encoding='utf-8')
        self.rejected(self.evidence(self.root), 'dependency_cycle')
        seeds.write_bytes(b'{')
        self.rejected(self.evidence(self.root), 'invalid_seeds')
