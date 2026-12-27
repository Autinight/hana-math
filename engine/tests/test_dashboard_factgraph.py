"""The dashboard observes one project's saved proof graph."""
from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine import dashboard_factgraph as graph
from hana_math_engine import research

_IDS = [f'{i:016x}' for i in range(1, 5)]


class DashboardFactgraphTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        # The real Core reader rejects ancestor aliases (e.g. macOS /var).
        self.data = Path(tmp.name).resolve()
        self.root = self.data / 'context/projects/project-dashboard/shared'
        self.facts = self.root / 'fact_graph/facts'
        self.facts.mkdir(parents=True)

    def put(self, fid, predecessors=(), author='fixture', statement='Base', proof='Proof', intuition=''):
        raw = (f'---\nfact_id: {fid}\nproblem_id: fixture-problem\nauthor: {author}\n'
               f'predecessors: [{", ".join(predecessors)}]\nexternal_refs: []\n---\n\n'
               f'## statement\n{statement}\n\n## proof\n{proof}\n')
        if intuition:
            raw += f'\n## intuition\n{intuition}\n'
        (self.facts / f'{fid}.md').write_bytes(raw.encode('utf-8'))
        return research.fact(self.root, fid)[0]

    def compare(self, records, expected):
        actual = graph.build_factgraph(records)
        self.assertEqual(actual, expected)

    def test_empty_graph(self):
        self.compare(iter(()), {'nodes': [], 'edges': [], 'max_depth': 0})

    def test_fork_preserves_full_statements_and_proofs(self):
        a, b, c, d = _IDS
        statement = r'设 $x\in\mathbb R$。' + '\n\n' + 'Retain this second paragraph ' + 'x' * 540
        proof = '证明：第一步。\n\n' + r'\[x^2\ge 0.\]' + '\n第二步∶不用省略。'
        intuition = '直观：平方非负。\n另看边界。'
        records = [self.put(d, [a], 'fork'), self.put(b, [a]), self.put(a),
                   self.put(c, [b, a], '研究者', statement, proof, intuition)]
        def node(fid, preds=(), depth=0, author='fixture', stmt='Base', prf='Proof', hint=''):
            return {'id': fid, 'author': author, 'problem_id': 'fixture-problem', 'statement': stmt,
                    'proof': prf, 'intuition': hint, 'predecessors': list(preds), 'depth': depth}
        self.compare(iter(records), {'nodes': [node(a), node(b, [a], 1),
            node(c, [b, a], 2, '研究者', statement, proof, intuition), node(d, [a], 1, 'fork')],
            'edges': [{'source': a, 'target': b}, {'source': b, 'target': c},
                      {'source': a, 'target': c}, {'source': a, 'target': d}], 'max_depth': 2})

    def test_incomplete_or_inconsistent_input_fails_closed(self):
        a, b, c, _ = _IDS
        pa, pb, pc = self.put(a), self.put(b), self.put(c, [b, a])
        for record in ({'fact_id': a, 'predecessors': [], 'statementPreview': 'not full text'},
                       dict(pa, fact_id=b), dict(pc, predecessors=[a, b]),
                       dict(pa, markdown=pa['markdown'].replace('predecessors: []\n', '')),
                       dict(pa, markdown=pa['markdown'].replace('predecessors: []', 'predecessors:')),
                       dict(pa, markdown=pa['markdown'].replace('author: fixture', 'author: first\nauthor: fixture')),
                       dict(pa, markdown=pa['markdown'].split('## proof')[0])):
            with self.subTest(keys=record.keys()), self.assertRaises(ValueError):
                graph.build_factgraph([record])
        with self.assertRaisesRegex(ValueError, 'missing a predecessor'):
            graph.build_factgraph([pa, pc])
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            graph.build_factgraph([pa, pa])
        self.assertEqual(graph.build_factgraph([pc, pb, pa])['max_depth'], 1)

    def test_file_and_result_byte_limits_are_not_relaxed(self):
        a, b, *_ = _IDS
        pa, pb = (self.put(fid, proof='数' * (research.MAX_JSON // 5)) for fid in (a, b))
        with self.assertRaisesRegex(ValueError, 'file byte budget'):
            graph.build_factgraph([dict(pa, markdown=pa['markdown'] + 'x' * research.MAX_JSON)])
        with self.assertRaisesRegex(ValueError, 'result byte budget'):
            graph.build_factgraph([pa, pb])

    def request(self, *, role='main', args=None, project_id='project-dashboard', run_id=None):
        return {'schemaVersion': 1, 'requestId': str(uuid.uuid4()), 'operation': 'dashboard_factgraph',
                'context': {'projectId': project_id, 'runId': run_id or f'control-{uuid.uuid4()}',
                            'role': role, 'author': 'fixture-main'},
                'arguments': {} if args is None else args}

    def test_dashboard_graph_matches_the_project_and_fact_page_revision(self):
        project_id = 'project-dashboard'
        f = FactGraph(self.root)
        a = f.add(problem_id=project_id, author='fixture-main', statement=r'$x^2\ge 0$', proof='由平方非负。')
        b = f.add(problem_id=project_id, author='fixture-writer', statement='推论', proof='代入上式。',
                  predecessors=[a], intuition='观察符号。')
        other = self.data / 'context/projects/project-other/shared'
        c = FactGraph(other).add(problem_id='project-other', author='fixture-other', statement='隔离', proof='fixture proof')
        watched = [self.facts / (name + '.md') for name in (a, b)] + [other / 'fact_graph/facts' / (c + '.md')]
        before = [(p.read_bytes(), p.stat().st_mtime_ns) for p in watched]
        reply = research.dispatch(self.data, self.request())
        self.assertTrue(reply['ok'], reply)
        result = reply['result']
        self.assertEqual(result['projectId'], project_id)
        self.assertEqual(result['asOf'], research.fact_list_page(self.root, project_id, {'limit': 1})['page']['asOf'])
        self.assertEqual(result['graph']['edges'], [{'source': a, 'target': b}])
        self.assertEqual(result['graph']['max_depth'], 1)
        self.assertEqual([(p.read_bytes(), p.stat().st_mtime_ns) for p in watched], before)
        self.assertFalse((other.parent / 'research').exists())

    def test_core_rejects_worker_verifier_extra_args_and_nonproject_main(self):
        requests = [(self.request(role=role), 'forbidden') for role in ('worker', 'verifier')]
        requests += [(self.request(args={'projectId': 'project-other'}), 'invalid_request'),
                     (self.request(args={'path': '/no/such/path'}), 'invalid_request'),
                     (self.request(args=[]), 'invalid_request'),
                     (self.request(run_id='run-dashboard'), 'forbidden')]
        for req, code in requests:
            reply = research.dispatch(self.data, req)
            self.assertEqual(reply['error']['code'], code)
            self.assertNotIn('result', reply)
        reply = research.dispatch(self.data, self.request(project_id='project-missing'))
        self.assertFalse(reply['ok'])
        self.assertFalse((self.root.parent.parent / 'project-missing').exists())

    def test_core_rejects_full_envelope_and_graph_limits_without_partial_result(self):
        # This creates a graph that fits alone, but does not fit together with
        # project ID, asOf, request ID and the existing protocol envelope.
        a, b, *_ = _IDS
        pad = 'x' * (research.MAX_JSON // 2 - 4096)
        rows = [self.put(a, proof=pad), self.put(b, proof=pad)]
        length = len(research.encoded(graph.build_factgraph(rows)))
        rows[1] = self.put(b, proof=pad + 'x' * (research.MAX_JSON - length))
        self.assertEqual(len(research.encoded(graph.build_factgraph(rows))), research.MAX_JSON)
        reply = research.dispatch(self.data, self.request())
        self.assertFalse(reply['ok']); self.assertEqual(reply['error']['code'], 'size_limit')
        self.assertEqual(reply['diagnostic']['reason'], 'response-bytes')
        self.assertNotIn('result', reply)

    def test_a_large_deep_graph_pages_without_losing_nodes_or_edges(self):
        n_facts, target_edges = 3157, 8616
        ids = [f'{i:016x}' for i in range(1, n_facts + 1)]
        preds_by_idx = [[] for _ in range(n_facts)]
        edge_count = 0
        # Build a 1100-deep spine first to verify iterative depth computation never hits RecursionError.
        for i in range(1, 1101):
            preds_by_idx[i].append(ids[i - 1])
            edge_count += 1
        # Distribute remaining edges cleanly as valid acyclic predecessors (j < i).
        i = 10
        while edge_count < target_edges:
            k = 1
            while edge_count < target_edges and k <= 5 and i - k >= 0:
                cand = ids[i - k]
                if cand not in preds_by_idx[i]:
                    preds_by_idx[i].append(cand)
                    edge_count += 1
                k += 1
            i = 10 if i + 1 >= n_facts else i + 1
        self.assertEqual(edge_count, target_edges)

        for idx, fid in enumerate(ids):
            preds = preds_by_idx[idx]
            stmt = f'Fact {idx}: synthetic statement for M-07 scale benchmark.'
            proof = f'Proof {idx}: ' + ('x' * 200)
            raw = (f'---\nfact_id: {fid}\nproblem_id: m07-scale\nauthor: worker-{(idx % 4) + 1}\n'
                   f'predecessors: [{", ".join(preds)}]\nexternal_refs: []\n---\n\n'
                   f'## statement\n{stmt}\n\n## proof\n{proof}\n')
            (self.facts / f'{fid}.md').write_bytes(raw.encode('utf-8'))

        # Paginated index mode streams all 3157 facts & 8616 edges strictly within MAX_JSON (1 MiB) per call.
        offset, as_of, collected_nodes, collected_edges, pages = 0, None, [], 0, 0
        while True:
            args = {'mode': 'index', 'offset': offset, 'limit': 1024}
            if as_of is not None:
                args['asOf'] = as_of
            reply = research.dispatch(self.data, self.request(args=args))
            self.assertTrue(reply['ok'], reply)
            self.assertLessEqual(len(research.encoded(reply)), research.MAX_JSON)
            res = reply['result']
            as_of = as_of or res['asOf']
            self.assertEqual(res['asOf'], as_of)
            page = res['page']
            self.assertEqual(page['total_nodes'], n_facts)
            self.assertEqual(page['total_edges'], target_edges)
            self.assertGreaterEqual(page['max_depth'], 1100)
            collected_nodes.extend(page['nodes'])
            collected_edges += sum(len(n['predecessors']) for n in page['nodes'])
            pages += 1
            if not page['has_more']:
                break
            offset = page['next_offset']
        self.assertEqual(len(collected_nodes), n_facts)
        self.assertEqual(collected_edges, target_edges)
        self.assertGreaterEqual(pages, 2)

        # Drift on asOf is rejected cleanly.
        drift = research.dispatch(self.data, self.request(args={'mode': 'index', 'offset': 0, 'asOf': '0' * 64}))
        self.assertFalse(drift['ok'])
        self.assertEqual(drift['error']['code'], 'fact_page_changed')

        # On-demand single-fact detail loads complete proof & predecessors within 1 MiB.
        target_fid = ids[1100]
        detail_reply = research.dispatch(self.data, self.request(args={'mode': 'fact', 'factId': target_fid, 'asOf': as_of}))
        self.assertTrue(detail_reply['ok'], detail_reply)
        self.assertLessEqual(len(research.encoded(detail_reply)), research.MAX_JSON)
        detail = detail_reply['result']['fact']
        self.assertEqual(detail['id'], target_fid)
        self.assertIn('Proof 1100:', detail['proof'])
        self.assertEqual(detail['predecessors'], preds_by_idx[1100])

        # Overview memory summary also works at 3157 facts (<= MAX_TREE_FILES = 4096).
        overview_req = self.request()
        overview_req['operation'] = 'dashboard_memory'
        overview_req['arguments'] = {'view': 'overview'}
        ov_reply = research.dispatch(self.data, overview_req)
        self.assertTrue(ov_reply['ok'], ov_reply)
        self.assertEqual(ov_reply['result']['data']['facts'], n_facts)

    def test_detail_detects_graph_drift_and_invalid_dependencies(self):
        a, b, c = _IDS[:3]
        self.put(a)
        self.put(b, [a])
        self.put(c)
        page = self.request(args={'mode': 'index', 'offset': 0, 'limit': 1})
        version = research.dispatch(self.data, page)['result']['asOf']
        args = {'mode': 'fact', 'factId': b, 'asOf': version}
        reply = research.dispatch(self.data, self.request(args=args))
        self.assertTrue(reply['ok'], reply)
        self.assertEqual(reply['result']['asOf'], version)
        self.assertEqual(reply['result']['fact']['predecessors'], [a])
        self.put(c, proof='Other')  # Same-length proof-only edit outside the page.
        self.assertEqual(research.dispatch(self.data, self.request(args=args))['error']['code'], 'fact_page_changed')
        refreshed = research.dispatch(self.data, self.request(args={'mode': 'fact', 'factId': b}))
        self.assertNotEqual(refreshed['result']['asOf'], version)
        pruned = self.facts.parent / '_pruned'
        pruned.mkdir()
        (self.facts / (c + '.md')).rename(pruned / (c + '.md'))
        args['asOf'] = refreshed['result']['asOf']
        self.assertEqual(research.dispatch(self.data, self.request(args=args))['error']['code'], 'fact_page_changed')
        index = research.dispatch(self.data, page)['result']
        self.assertEqual(index['page']['pruned_count'], 1)
        path = self.facts / (a + '.md')
        canonical = path.read_bytes()
        path.write_bytes(canonical.replace(a.encode(), c.encode()))
        self.assertEqual(research.dispatch(self.data, self.request(args=args))['error']['code'], 'invalid_fact')
        path.write_bytes(canonical + b'\xff')
        self.assertEqual(research.dispatch(self.data, self.request(args=args))['error']['code'], 'invalid_request')
        path.write_bytes(canonical)
        revoked = self.facts.parent / '_revoked'
        revoked.mkdir()
        (revoked / (a + '.md')).write_bytes(b'revoked')
        args['asOf'] = index['asOf']
        self.assertEqual(research.dispatch(self.data, self.request(args=args))['error']['code'], 'revoked')


if __name__ == '__main__':
    unittest.main()
