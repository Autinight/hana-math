"""Opaque, isolated software fixtures only; no mathematical candidates/models."""
from pathlib import Path
import tempfile
import unittest
import uuid
from hana_math_engine import research as r


class FactPageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name).resolve()
        self.root = self.data / 'context/projects/project-page/shared'
        self.facts = self.root / 'fact_graph/facts'
        self.facts.mkdir(parents=True)

    def put(self, index, statement='opaque', proof='opaque payload', preds=()):
        fid = f'{index:016x}'
        raw = f'---\nfact_id: {fid}\nauthor: fixture\npredecessors: [{", ".join(preds)}]\nexternal_refs: []\n---\n## statement\n{statement}\n## proof\n{proof}\n'
        (self.facts / f'{fid}.md').write_text(raw, encoding='utf-8')
        return fid

    def call(self, args=None, operation='fact_list_page', role='main', project='project-page'):
        return r.dispatch(self.data, {'schemaVersion': 1, 'requestId': str(uuid.uuid4()),
            'operation': operation, 'context': {'projectId': project, 'runId': 'run-page',
            'role': role, 'author': 'fixture'}, 'arguments': args or {}})

    def page(self, args=None):
        reply = self.call(args)
        self.assertTrue(reply['ok'], reply)
        value = reply['result']
        self.assertLessEqual(len(r.encoded(value)), 16384)
        self.assertEqual(value['page']['returned'], len(value['facts']))
        return value

    def test_large_stable_traversal_and_full_get_coexist(self):
        ids = [self.put(i, proof='opaque:' + 'x' * 18000) for i in range(90)]
        old = self.call(operation='fact_list')
        self.assertFalse(old['ok']); self.assertEqual(old['error']['code'], 'size_limit'); self.assertNotIn('result', old)
        found, args, observation = [], {'limit': 11}, None
        while True:
            value = self.page(args); p = value['page']
            self.assertEqual(p['startIndex'], len(found)); self.assertEqual(p['total'], len(ids))
            if observation is not None: self.assertEqual(observation, p['asOf'])
            observation = p['asOf']; found.extend(f['fact_id'] for f in value['facts'])
            self.assertFalse(p['allFactsIncluded']); self.assertTrue(p['previewOnly'])
            if not p['hasMore']: break
            args = {'cursor': p['nextCursor']}
        self.assertEqual(found, ids)
        full = self.call({'fact_id': ids[-1]}, 'fact_get')['result']
        self.assertEqual(full['markdown'].encode(), (self.facts / (ids[-1] + '.md')).read_bytes())

    def test_empty_graph_and_invalid_cursors(self):
        for role in ['main', 'worker', 'verifier']:
            value = self.call(role=role)['result']
            self.assertEqual(value['facts'], []); self.assertTrue(value['page']['allFactsIncluded'])
            self.assertEqual(value['page']['total'], 0); self.assertIsNone(value['page']['nextCursor'])
        self.put(0)
        self.put(1)
        cursor = self.page({'limit': 1})['page']['nextCursor']
        foreign = self.call({'cursor': cursor}, project='project-other')
        self.assertEqual(foreign['error']['code'], 'invalid_cursor')
        self.assertEqual(self.call({'cursor': '!'})['error']['code'], 'invalid_cursor')

    def test_unicode_preview_stays_valid_when_truncated(self):
        self.put(0, statement='  '+ '界😀' * 100 + '\n## nested\nnot part of projection')
        f = self.page()['facts'][0]
        self.assertTrue(f['statementPreviewTruncated']); self.assertLessEqual(len(f['statementPreview'].encode()), 512)
        self.assertNotIn('\ufffd', f['statementPreview'])
        self.assertEqual(f['canonicalBytes'], (self.facts / ('0' * 16 + '.md')).stat().st_size)
        self.put(1, statement='a' * 512)
        self.assertFalse(self.page()['facts'][1]['statementPreviewTruncated'])

    def test_escaping_and_dense_predecessors_adapt_rows_and_real_cursor(self):
        preds = [f'{1000+i:016x}' for i in range(128)]
        for i in range(64): self.put(i, statement=('"\\\t' * 180), preds=preds)
        value = self.page(); p = value['page']
        self.assertLess(p['returned'], p['limit']); self.assertTrue(p['hasMore'])
        for row in value['facts']: self.assertEqual(row['predecessors'], preds)
        found = [row['fact_id'] for row in value['facts']]
        while p['hasMore']:
            value = self.page({'cursor': p['nextCursor']}); p = value['page']; found += [row['fact_id'] for row in value['facts']]
        self.assertEqual(found, [f'{i:016x}' for i in range(64)]); self.assertFalse(p['allFactsIncluded'])

    def test_predecessors_invalid_never_clipped(self):
        for preds in [['bad'], ['a' * 16] * 2, [f'{i:016x}' for i in range(129)]]:
            self.put(0, preds=preds)
            self.assertEqual(self.call()['error']['code'], 'invalid_fact')

    def test_changing_attribution_without_changing_the_id_invalidates_a_cursor(self):
        self.put(0); self.put(1)
        target = self.facts / ('0' * 16 + '.md')
        cursor = self.page({'limit': 1})['page']['nextCursor']
        target.write_bytes(target.read_bytes().replace(b'author: fixture', b'author: changed'))
        reply = self.call({'cursor': cursor})
        self.assertEqual(reply['error']['code'], 'fact_page_changed')
        self.assertNotIn('result', reply)

    def test_adding_or_revoking_facts_invalidates_a_cursor(self):
        for i in range(4): self.put(i)
        old = self.page({'limit': 3})['page']['nextCursor']
        self.put(4); self.assertEqual(self.call({'cursor': old})['error']['code'], 'fact_page_changed')
        old = self.page({'limit': 4})['page']['nextCursor']
        for i in [4, 3, 2]:
            reply = self.call({'fact_id': f'{i:016x}', 'reason': 'opaque fixture removal'}, 'fact_revoke')
            self.assertTrue(reply['ok'], reply)
        self.assertEqual(self.call({'cursor': old})['error']['code'], 'fact_page_changed')


if __name__ == '__main__':
    unittest.main()
