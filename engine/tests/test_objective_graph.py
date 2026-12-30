"""Synthetic Objective projects through the public dispatcher. No model calls."""
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

from hana_math_engine import research as core
from hana_math_engine.objective_graph import validate_proof


class ObjectiveGraphTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name).resolve()
        self.root = self.data / 'context/projects/demo/shared/fact_graph'
        self.worker = {'role': 'worker', 'workerId': 'person-' + 'a' * 32, 'author': 'Iris'}
        self.main = {'role': 'main', 'author': 'Main'}

    def request(self, op, args, actor=None):
        return {'schemaVersion': 1, 'requestId': str(uuid.uuid4()), 'operation': op,
                'context': {'projectId': 'demo', 'runId': 'run-a', **(actor or self.main)}, 'arguments': args}

    def send(self, request, code=None):
        reply = core.dispatch(self.data, request)
        if code:
            self.assertFalse(reply['ok'], str(reply)[:400])
            self.assertEqual(reply['error']['code'], code, reply)
            return reply['error']
        self.assertTrue(reply['ok'], str(reply)[:400])
        return reply['result']

    def call(self, op, actor=None, code=None, **args):
        return self.send(self.request(op, args, actor), code)

    def submission(self, label, preds=(), fid=None, actor=None, **extra):
        args = {'objective_id': 'obj-1', 'proof': 'Derivation ' + label, 'predecessors': list(preds)}
        args.update({'fact_id': fid} if fid else {'title': 'Title ' + label, 'statement': 'Claim ' + label})
        args.update(extra)
        request = self.request('fact_submit', args, actor or self.worker)
        result = self.call('prepare_submission', actor or self.worker, **args)
        request['verification'] = {'candidateDigest': result['candidateDigest'],
                                   'predecessorDigests': result['predecessorDigests'],
                                   'verifierSessionId': 'review-1', 'report': {'verdict': 'correct',
                                   'verification_report': {'summary': 'fixture', 'critical_errors': [], 'gaps': []},
                                   'repair_hints': ''}}
        return request

    def add(self, *args, **kwargs):
        row = self.send(self.submission(*args, **kwargs))
        self.assertTrue(row['accepted'])
        return row['fact_id'], row['proof_id']

    def snapshot(self):
        return {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}

    def graph(self, action, **kwargs):
        return self.call('objective_fact_graph', action=action, **kwargs)

    def history(self, action, project='demo', **kwargs):
        control = dict(self.main, projectId=project, runId='control-' + str(uuid.uuid4()))
        return self.call('objective_fact_history', control, action=action, **kwargs)

    def test_successor_mounts_only_the_pinned_proofs_as_readonly_premises(self):
        a, first = self.add('A', statement='  Claim A\r\n', external_refs=[{'key': 'book'}])
        _, other = self.add('alternative', fid=a)
        b, second = self.add('B', [a])
        artifact = self.call('proof_artifact_extract', rootFactIds=[b], artifactKind='independent_result',
                             targetStatement='Claim B')
        facts = [{**{k: v for k, v in f.items() if k not in ('rawMarkdown', 'depth', 'sha256')},
                  'sourceContentSha256': f['sha256']} for f in artifact['facts']]
        mount = dict(sourceProjectId='demo', sourceArtifactId='pa-seed0001abcde',
                     sourceContentHash=artifact['contentHash'], rootFactIds=[b], facts=facts)
        main = dict(self.main, projectId='child')
        worker = dict(self.worker, projectId='child')
        child_graph = self.data / 'context/projects/child/shared/fact_graph'
        for changed, code in [({'statement': 'Altered'}, 'fact_tampered'), ({'proof': 'Other'}, 'fact_tampered'),
                              ({'proofId': other}, 'fact_tampered'), ({'predecessors': []}, 'fact_tampered'),
                              ({'sourceContentSha256': '0' * 64}, 'digest_mismatch')]:
            with self.subTest(changed=changed):
                bad = [facts[0], {**facts[1], **changed}]
                self.call('seed_mount_closure', main, code, **{**mount, 'facts': bad})
                self.assertFalse((child_graph / 'seeds.json').exists())
                self.assertFalse(list(child_graph.glob('**/*.md')))
        self.call('seed_mount_closure', main, 'dangling_predecessor', **{**mount, 'facts': facts[1:]})
        unpinned = {'factId': a, 'markdown': artifact['facts'][0]['rawMarkdown'],
                    'sourceContentSha256': facts[0]['sourceContentSha256']}
        self.call('seed_mount_closure', main, 'invalid_request', **{**mount, 'facts': [unpinned, facts[1]]})
        self.assertEqual(self.call('seed_mount_closure', main, **mount)['edgeCount'], 1)
        self.assertEqual(self.call('fact_get', worker, fact_id=a, proof_id=first), self.call('fact_get', fact_id=a))
        self.call('fact_get', worker, 'not_found', fact_id=a, proof_id=other)
        self.call('prepare_submission', worker, 'seed_readonly', objective_id='obj-2', fact_id=b, proof='Other')
        self.call('objective_fact_prune', main, 'seed_readonly', action='archive', factIds=[b], reason='test')
        self.call('objective_fact_revoke', main, 'seed_readonly', action='revoke_fact', factId=a, reason='test')
        self.call('objective_fact_graph', main, 'seed_readonly', action='switch_proof', factId=b, proofId=second)
        c, third = self.add('C', [b], actor=worker)
        self.assertEqual(self.history('scope', 'child', startSeq=1)['factIds'], [c])
        self.assertCountEqual([row['factId'] for row in self.history('base', 'child', asOf=0)['results']], [a, b])
        result = self.call('proof_artifact_extract', main, rootFactIds=[c], artifactKind='independent_result',
                           targetStatement='Claim C')
        self.assertEqual(result['proofManifest']['proofIds'], {a: first, b: second, c: third})
        self.assertEqual(result['facts'][:2], artifact['facts'])
        self.call('seed_invalidate', main, factId=a, reason='Counterexample')
        self.call('prepare_submission', worker, 'seed_invalidated', objective_id='obj-2', title='D',
                  statement='Claim D', proof='By C', predecessors=[c])
        independent, _ = self.add('Independent', actor=worker)
        self.assertCountEqual([r['factId'] for r in self.history('map', 'child', asOf=1)['nodes']], [a, b, c])
        self.assertEqual([r['factId'] for r in self.history('map', 'child', asOf=2)['nodes']], [independent])

        # Even a genuine alternative of the same statement is not the inherited proof.
        alternative = self.call('fact_get', fact_id=a, proof_id=other)['markdown'].encode()
        (child_graph / 'proofs' / a / f'{other}.md').write_bytes(alternative)
        (child_graph / 'facts' / f'{a}.md').write_bytes(alternative)
        self.call('objective_fact_get', worker, 'fact_tampered', factId=a)

    def test_reproof_keeps_statement_and_previous_proof(self):
        statement = '  Flux\r\n\n## Hypotheses\n边界 $x=1$.\n'
        title = 'Flux "title"\nProperty'
        req = self.submission('D', title=title, statement=statement, external_refs=[{'key': 'ref'}])
        result = self.send(req)
        self.assertFalse(result['alternative'])
        before = self.snapshot()
        self.assertEqual(self.send(req), result)
        self.assertEqual(before, self.snapshot())
        d, p1 = result['fact_id'], result['proof_id']
        old = self.call('fact_get', fact_id=d)
        self.assertEqual(set(old), {'fact_id', 'predecessors', 'markdown'})
        self.assertEqual(validate_proof(old['markdown'])['statement'], statement)
        self.assertEqual(self.call('objective_fact_get', factId=d),
                         {'factId': d, 'factSeq': 1, 'title': title, 'statement': statement})
        self.assertEqual(self.call('objective_fact_get', factId=d, section='full')['externalRefs'], [{'key': 'ref'}])
        for text in ('Flux', 'Derivation', 'Iris', 'obj-1', 'ref', p1, d):
            with self.assertRaises(ValueError):
                validate_proof(old['markdown'].replace(text, 'x'))
        e = self.submission('E', [d])
        self.assertEqual(e['verification']['predecessorDigests'], {d: hashlib.sha256(statement.encode()).hexdigest()})
        rose = dict(self.worker, workerId='person-' + 'b' * 32, author='Rose')
        new = self.submission('another', fid=d, actor=rose, objective_id='obj-2', intuition='uniquetoken')
        prepared = self.call('prepare_submission', rose, **new['arguments'])
        self.assertEqual((prepared['statement'], prepared['title']), (statement, title))
        self.assertNotIn('statement', new['arguments'])
        alt = self.send(new)
        p2 = alt['proof_id']
        self.assertTrue(alt['alternative'])
        self.assertNotEqual(p1, p2)
        self.assertEqual(self.call('fact_get', fact_id=d), old)
        self.assertEqual(self.call('objective_fact_search', self.worker, query='uniquetoken')['results'],
                         [{'factId': d, 'factSeq': 1, 'statement': statement}])
        proofs = self.call('objective_fact_get', factId=d, section='proofs')['proofs']
        self.assertCountEqual([(q['author'], q['objectiveId'], q['active']) for q in proofs],
                              [('Iris', 'obj-1', True), ('Rose', 'obj-2', False)])
        before = self.snapshot()
        self.graph('switch_proof', factId=d, proofId=p2)
        after = self.snapshot()
        self.assertEqual([k for k in after.keys() | before.keys() if after.get(k) != before.get(k)], [Path(f'facts/{d}.md')])
        self.assertEqual(after[Path(f'facts/{d}.md')], before[Path(f'proofs/{d}/{p2}.md')])
        self.assertEqual(self.call('fact_get', fact_id=d, proof_id=p1), old)
        self.assertEqual(self.call('objective_fact_get', factId=d, section='proof')['proof'], 'Derivation another')
        second = self.send(e)
        self.assertTrue(second['accepted'])
        self.assertEqual(second['factSeq'], 2)
        self.assertEqual(self.history('search', asOf=1, query='uniquetoken')['results'], [])
        self.assertEqual(self.history('get', asOf=1, factId=d, section='proof')['proofId'], p1)
        self.history('get', asOf=1, factId=second['fact_id'], code='not_found')
        closure = self.history('closure', asOf=2, factIds=[second['fact_id']])['nodes']
        self.assertEqual({r['factSeq']: r['activeProofId'] for r in closure}, {1: p2, 2: second['proof_id']})

    def test_existing_knowledge_does_not_fill_the_first_window(self):
        a, _ = self.add('A')
        (self.root / 'sequence.json').unlink()  # project saved before sequencing
        b, _ = self.add('B', [a])
        self.add('C', [b])
        self.assertEqual(self.history('base', asOf=0)['results'][0]['factId'], a)
        rows = self.history('range', asOf=2, startSeq=1, endSeq=1)['results']
        self.assertEqual([(row['factId'], row['factSeq']) for row in rows], [(b, 1)])

    def test_queries_and_archive_use_only_selected_edges(self):
        a, ap = self.add('A')
        b, _ = self.add('B')
        c, _ = self.add('C')
        d, p1 = self.add('D', [b, c])
        _, p2 = self.add('D2', [a], fid=d)
        e, _ = self.add('E', [d])
        f, _ = self.add('F', [c])
        _, circular = self.add('D3', [e], fid=d)

        def ids(action, **args):
            return {r['factId'] for r in self.graph(action, actor=self.worker, **args)['nodes']}

        self.assertEqual(ids('map'), {a, b, c, d, e, f})
        self.assertEqual(ids('closure', factIds=[e]), {b, c, d, e})
        self.assertEqual(ids('dependencies', factId=e), {d})
        self.assertEqual(ids('dependencies', factId=e, depth=2), {b, c, d})
        self.assertEqual(ids('dependents', factId=c), {d, f})
        self.assertEqual(ids('frontier'), {a, e, f})
        diff = self.graph('diff', left=[e], right=[f], mode='full')
        self.assertEqual({k: {r['statement'] for r in rows} for k, rows in diff.items()},
                         {'common': {'Claim C'}, 'leftOnly': {'Claim B', 'Claim D', 'Claim E'}, 'rightOnly': {'Claim F'}})
        before = self.snapshot()
        self.graph('switch_proof', factId=d, proofId=circular, code='cycle')
        self.graph('switch_proof', factId=d, proofId=ap, code='not_found')
        self.graph('switch_proof', factId=d, proofId=p2, actor=self.worker, code='forbidden')
        self.assertEqual(before, self.snapshot())
        self.graph('switch_proof', factId=d, proofId=p2)
        self.assertEqual(ids('closure', factIds=[e]), {a, d, e})
        self.assertEqual(ids('dependents', factId=c), {f})
        prune = 'objective_fact_prune'
        preview = self.call(prune, action='preview', factIds=[b, c])
        self.assertEqual(preview['blockingFactIds'], [f])
        self.assertEqual(preview['archivableFactIds'], [b])
        self.assertEqual(preview['affectedProofs'], [{'factId': d, 'proofId': p1}])
        before = self.snapshot()
        self.call(prune, action='archive', factIds=[b, c], reason='fixture', code='has_active_dependents')
        self.assertEqual(before, self.snapshot())
        pending = self.submission('X', [b])
        self.call(prune, action='archive', factIds=[b, c, f], reason='fixture')
        self.send(pending, code='stale_verification')
        self.assertEqual(ids('map'), {a, d, e})
        self.assertEqual(len(self.call(prune, action='search', query='Claim')['results']), 3)
        self.call('fact_get', fact_id=b, code='not_found')
        missing = self.call(prune, action='restore', factIds=[f], code='missing_predecessor')
        self.assertEqual(missing['details']['missingFactIds'], [c])
        self.graph('switch_proof', factId=d, proofId=p1, code='missing_predecessor')
        self.call(prune, action='restore', factIds=[b, c, f])
        self.graph('switch_proof', factId=d, proofId=p1)
        self.assertEqual(ids('closure', factIds=[e]), {b, c, d, e})

    def test_revoke_requires_independent_switch_and_keeps_downstream(self):
        a, _ = self.add('A')
        b, bp = self.add('B')
        d, p1 = self.add('D', [b], intuition='withdrawnword')
        _, p2 = self.add('second', [a], fid=d)
        e, ep = self.add('E', [d])
        _, circular = self.add('circular', [e], fid=d)
        revoked = 'objective_fact_revoke'
        before = self.snapshot()
        preview = self.call(revoked, action='preview', factId=b)
        self.assertEqual(preview['alternatives'], [{'factId': d, 'proofId': p2}])
        self.assertEqual(preview['revokedFactIds'], [b])
        self.assertEqual(preview['unprovedFactIds'], [])
        self.assertCountEqual(preview['invalidProofs'], [
            {'factId': b, 'proofId': bp, 'cause': 'fact_revoked'},
            {'factId': d, 'proofId': p1, 'cause': 'premise_lost'},
        ])
        refusal = self.call(revoked, action='revoke_fact', factId=b, reason='bad', code='switch_required')
        self.assertEqual(refusal['details'], {**preview, 'proofIds': [p2]})
        self.assertEqual(before, self.snapshot())
        self.graph('switch_proof', factId=d, proofId=p2)
        changed = self.call(revoked, action='revoke_fact', factId=b, reason='bad')
        self.assertEqual(changed['invalidProofs'], preview['invalidProofs'])
        self.assertEqual(changed['alternatives'], [])
        self.call('fact_get', fact_id=b, code='revoked')
        self.call('fact_get', fact_id=d, proof_id=p1, code='revoked')
        self.assertEqual(self.call('objective_fact_search', query='withdrawnword')['results'], [])
        self.assertEqual(self.call('fact_get', fact_id=e)['predecessors'], [d])
        self.assertEqual(self.call('fact_get', fact_id=d)['predecessors'], [a])
        self.assertTrue((self.root / f'_revoked_proofs/{d}/{p1}.json').is_file())
        self.assertEqual((self.root / f'proofs/{d}/{p1}.md').read_bytes(), before[Path(f'proofs/{d}/{p1}.md')])
        self.call('objective_fact_prune', action='archive', factIds=[e], reason='archive')
        preview = self.call(revoked, action='preview', factId=d, proofId=p2)
        self.assertEqual(preview['alternatives'], [])
        self.assertEqual(preview['revokedFactIds'], [])
        self.assertCountEqual(preview['unprovedFactIds'], [d, e])
        self.assertCountEqual(preview['invalidProofs'], [
            {'factId': d, 'proofId': p2, 'cause': 'proof_revoked'},
            {'factId': d, 'proofId': circular, 'cause': 'premise_lost'},
            {'factId': e, 'proofId': ep, 'cause': 'premise_lost'},
        ])
        self.assertEqual(self.call(revoked, action='revoke_proof', factId=d, proofId=p2, reason='bad'), preview)
        self.call('objective_fact_prune', action='restore', factIds=[e], code='not_found')
        self.assertEqual(self.call('objective_fact_prune', action='search', query='Claim')['results'], [])
        self.assertEqual([n['factId'] for n in self.graph('map')['nodes']], [a])
        self.assertEqual(self.add('new independent proof', [a], fid=d)[0], d)
        self.call('fact_get', fact_id=e, code='not_found')
        self.call('prepare_submission', self.worker, 'revoked', fact_id=b, proof='Retry', objective_id='obj-1')

    def test_dependent_backup_requires_upstream_switch_in_the_right_order(self):
        a, _ = self.add('A')
        self.add('other A', fid=a)
        b, _ = self.add('B')
        d, _ = self.add('D', [b])
        e, _ = self.add('E', [d])
        _, e2 = self.add('E2', [a], fid=e)
        _, d2 = self.add('D2', [a, e], fid=d)
        for fid, pid in ((e, e2), (d, d2)):
            impact = self.call('objective_fact_revoke', action='preview', factId=b)
            self.assertEqual(impact['alternatives'], [{'factId': fid, 'proofId': pid}])
            self.graph('switch_proof', factId=fid, proofId=pid)
        self.assertEqual(self.call('objective_fact_revoke', action='revoke_fact', factId=b,
                                   reason='bad')['revokedFactIds'], [b])

    def test_missing_first_proof_is_not_replaced_by_its_projection(self):
        d, pid = self.add('D')
        (self.root / f'proofs/{d}/{pid}.md').unlink()
        self.call('fact_get', fact_id=d, code='invalid_fact')
        self.call('objective_fact_get', factId=d, code='invalid_fact')

    def test_archived_independent_support_must_not_be_revoked(self):
        a, _ = self.add('A')
        d, p = self.add('D', [a])
        _, alt = self.add('alt', fid=d)
        self.call('objective_fact_prune', action='archive', factIds=[d], reason='later')
        err = self.call('objective_fact_revoke', action='revoke_fact', factId=a, reason='bad', code='switch_required')
        self.assertEqual(err['details']['alternatives'], [{'factId': d, 'proofId': alt, 'restoreFactIds': [d]}])
        self.call('objective_fact_prune', action='restore', factIds=[d])
        self.graph('switch_proof', factId=d, proofId=alt)
        self.call('objective_fact_revoke', action='revoke_proof', factId=d, proofId=p, reason='gap')
        self.assertEqual(self.call('objective_fact_get', factId=d, section='proof')['proofId'], alt)
        self.graph('switch_proof', factId=d, proofId=p, code='revoked')

    def test_rejected_and_unauthorized_requests_publish_nothing(self):
        d, pid = self.add('D')
        before = self.snapshot()
        verifier = {'role': 'verifier', 'author': 'Audit'}
        for op, args in [('objective_fact_get', {'factId': d}), ('objective_fact_graph', {'action': 'map'}),
                         ('objective_fact_search', {'query': 'Claim'}), ('fact_get', {'fact_id': d}), ('fact_list', {})]:
            self.call(op, verifier, code='forbidden', **args)
        for op, args in [('objective_fact_prune', {'action': 'preview', 'factIds': [d]}),
                         ('objective_fact_revoke', {'action': 'preview', 'factId': d})]:
            self.call(op, self.worker, code='forbidden', **args)
        self.call('fact_revoke', fact_id=d, reason='bypass', code='forbidden')
        req = self.submission('alt', fid=d)
        args = req['arguments']
        self.call('prepare_submission', code='forbidden', **args)
        self.call('prepare_submission', {'role': 'worker', 'author': 'Iris'}, code='forbidden', **args)
        self.call('prepare_submission', self.worker, **args, statement='other', code='invalid_request')
        self.call('fact_submit', self.worker, code='verification_required', **args)
        args['proof'] += ' '
        self.send(req, 'digest_mismatch')
        req = self.submission('alt', fid=d)
        req['context']['workerId'] = 'worker-2'
        self.send(req, 'digest_mismatch')
        req = self.submission('alt', fid=d)
        req['verification']['report']['repair_hints'] = 'inconsistent verdict'
        self.send(req, 'invalid_report')
        self.send(self.submission('T', proof='TODO'), 'precheck_rejected')
        self.assertEqual(self.snapshot(), before)
        req = self.submission('alt', fid=d)
        report = req['verification']['report']
        report.update(verdict='wrong', repair_hints='fill the gap')
        report['verification_report']['gaps'].append({'location': 'last step', 'issue': 'missing'})
        self.assertEqual(self.send(req), {'accepted': False, 'undefined_symbols': [], **report})
        self.assertEqual([p['proofId'] for p in self.call('objective_fact_get', factId=d, section='proofs')['proofs']], [pid])

    def test_dashboard_counts_each_objective_verification_once(self):
        a, _ = self.add('A')
        self.add('alt', fid=a)
        main = dict(self.main, runId=f'control-{uuid.uuid4()}')
        before = self.call('dashboard_memory', main, view='overview', terminal=True)
        req = self.submission('rejected', fid=a)
        report = req['verification']['report']
        report.update(verdict='wrong', repair_hints='fill the gap')
        report['verification_report']['gaps'].append({'location': 'last step', 'issue': 'missing'})
        self.assertFalse(self.send(req)['accepted'])
        overview = self.call('dashboard_memory', main, view='overview', terminal=True)
        self.assertEqual(overview['data']['facts'], 1)
        self.assertEqual(overview['data']['verdicts'], {'correct': 2, 'wrong': 1})
        self.assertNotEqual(overview['inventoryRevision'], before['inventoryRevision'])
        self.assertEqual(overview['data']['channel_counts']['verification'], 3)
        channel = self.call('dashboard_memory', main, view='channel', kind='verification', terminal=True)
        self.assertEqual(channel['inventoryRevision'], overview['inventoryRevision'])
        self.assertCountEqual(channel['data']['entries'], [{'verdict': 'correct'}] * 2 + [{'verdict': 'wrong'}])

    def test_preflight_and_publication_failure_preserve_graph(self):
        d, _ = self.add('D')
        before = self.snapshot()
        req = self.submission('second', fid=d)
        with patch.object(core, 'MAX_TREE_FILES', len(before)):
            self.assertNotIn('mutationState', self.send(req, 'size_limit'))
        self.assertEqual(before, self.snapshot())
        self.assertTrue(self.send(req)['alternative'])
        before = self.snapshot()
        req = self.request('objective_fact_prune', {'action': 'archive', 'factIds': [d], 'reason': 'unused'})
        write = core.atomic_write
        def fail_after_write(path, data, **kwargs):
            write(path, data, **kwargs)
            if path.name == 'prune_log.jsonl':
                raise OSError('simulated disk error')
        with patch.object(core, 'atomic_write', fail_after_write):
            self.assertEqual(self.send(req, 'io_error')['mutationState'], 'indeterminate')
        self.assertEqual(self.snapshot(), before)
        self.send(req, 'indeterminate')
        self.assertEqual(self.call('objective_fact_get', factId=d)['statement'], 'Claim D')

    def test_pages_are_lossless_and_bound_to_reader_and_proof(self):
        text = 'First.\n## Hypotheses\n' + 'α极小 \\alpha ' * 5000 + '\nLast.'
        d, _ = self.add('D', statement=text, proof=text)
        _, alt = self.add('new', fid=d)
        for op, args in [('objective_fact_get', {'factId': d, 'section': 'proof'}),
                         ('objective_fact_graph', {'action': 'map', 'mode': 'full'}),
                         ('objective_fact_search', {'query': '极小'})]:
            page = self.call(op, **args)
            self.assertTrue(page['hasMore'])
            self.call(op, self.worker, **args, cursor=page['nextCursor'], code='invalid_cursor')
            parts = []
            while True:
                self.assertLessEqual(len(core.encoded(page)), 32768)
                parts.append(page['fragment']['text'])
                if not page['hasMore']:
                    break
                page = self.call(op, **args, cursor=page['nextCursor'])
            self.assertEqual(''.join(parts), text)
        query = {'factId': d, 'section': 'proof'}
        cursor = self.call('objective_fact_get', **query)['nextCursor']
        self.graph('switch_proof', factId=d, proofId=alt)
        self.call('objective_fact_get', **query, cursor=cursor, code='invalid_cursor')
