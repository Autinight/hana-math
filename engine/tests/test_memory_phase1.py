"""Phase 1 context & memory management tests (synthetic fixtures only)."""
from __future__ import annotations

import copy
import json
from pathlib import Path
import tempfile
import unittest
import uuid

from hana_math_engine.core.global_memory import GlobalMemory
from hana_math_engine import memory as mem
from hana_math_engine import research as r

CANDIDATE = {
    'statement': 'Synthetic lemma about \\zeta(s) and 素数分布',
    'proof': 'Opaque synthetic proof payload with distinct software fixture tokens only.',
}
CORRECT_REPORT = {
    'verification_report': {'summary': 'synthetic pass', 'critical_errors': [], 'gaps': []},
    'verdict': 'correct',
    'repair_hints': '',
}
WRONG_REPORT = {
    'verification_report': {
        'summary': 'synthetic gap in step 2',
        'critical_errors': [{'location': 'step 2', 'issue': 'missing hypothesis for \\zeta(s)'}],
        'gaps': [{'location': 'step 3', 'issue': '边界估计不完整'}],
    },
    'verdict': 'wrong',
    'repair_hints': 'Add the missing convergence bound for \\zeta(s) and 边界估计.',
}


class Phase1MemoryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name).resolve()

    def request(self, op, args=None, *, role='worker', author='worker-1', run='run-a', project='project-a', worker='worker-1'):
        ctx = {'projectId': project, 'runId': run, 'role': role, 'author': author}
        if role == 'worker' and worker is not None:
            ctx['workerId'] = worker
        return {
            'schemaVersion': 1,
            'requestId': str(uuid.uuid4()),
            'operation': op,
            'context': ctx,
            'arguments': copy.deepcopy(args or {}),
        }

    def call(self, op, args=None, **kw):
        return r.dispatch(self.data, self.request(op, args, **kw))

    def submit(self, args=None, *, report=CORRECT_REPORT, **kw):
        args = copy.deepcopy(args or CANDIDATE)
        req = self.request('fact_submit', args, **kw)
        prep = copy.deepcopy(req)
        prep['operation'] = 'prepare_submission'
        prep['requestId'] = str(uuid.uuid4())
        receipt = r.dispatch(self.data, prep)
        self.assertTrue(receipt['ok'], receipt)
        req['verification'] = {
            'candidateDigest': receipt['result']['candidateDigest'],
            'predecessorDigests': receipt['result']['predecessorDigests'],
            'verifierSessionId': 'fixture-verifier',
            'report': copy.deepcopy(report),
        }
        return req, r.dispatch(self.data, req)

    @property
    def shared(self) -> Path:
        return self.data / 'context/projects/project-a/shared'

    # 1. verification out of global memory; wrong -> submitter local_memory
    def test_verification_excluded_from_model_gm_and_wrong_logged_to_submitter_local_memory(self):
        # Submit wrong as worker-1
        req, res = self.submit(report=WRONG_REPORT, worker='worker-1', author='worker-1')
        self.assertTrue(res['ok'], res)
        self.assertFalse(res['result']['accepted'])
        self.assertEqual(res['result']['verdict'], 'wrong')

        # Disk audit log still retains verification entry for dashboard
        ver_entries = GlobalMemory(self.shared).read('verification')
        self.assertEqual(len(ver_entries), 1)
        ver_id = ver_entries[0]['id']

        # Model-facing gm_add / gm_search / gm_recent reject kind='verification'
        self.assertFalse(self.call('gm_add', {'kind': 'verification', 'claim': 'nope'})['ok'])
        self.assertFalse(self.call('gm_search', {'query': 'synthetic', 'kinds': ['verification']})['ok'])
        self.assertFalse(self.call('gm_recent', {'kinds': ['verification']})['ok'])

        # Default gm_search and gm_recent never include verification
        searched = self.call('gm_search', {'query': 'synthetic'})['result']
        self.assertNotIn('verification', searched['results_by_kind'])
        recent = self.call('gm_recent')['result']
        self.assertEqual(recent['entries'], [])

        # gm_get cannot read verification IDs
        self.assertEqual(self.call('gm_get', {'id': ver_id})['error']['code'], 'not_found')

        # Submitter worker-1's private local_memory received the bounded wrong note
        w1_local = self.call('local_memory_read', worker='worker-1')['result']
        self.assertEqual(w1_local['total'], 1)
        note = w1_local['entries'][0]
        self.assertEqual(note['kind'], 'verification_wrong')
        self.assertIn('[fact_submit rejected: wrong]', note['text'])
        self.assertIn('missing hypothesis', note['text'])
        self.assertIn('边界估计不完整', note['text'])
        self.assertIn('Repair hints:', note['text'])

        # Sibling worker-2 does NOT see worker-1's wrong note
        w2_local = self.call('local_memory_read', worker='worker-2', author='worker-2')['result']
        self.assertEqual(w2_local['entries'], [])

        # Replay of completed fact_submit does not duplicate local_memory entry
        replay = r.dispatch(self.data, req)
        self.assertEqual(replay, res)
        self.assertEqual(self.call('local_memory_read', worker='worker-1')['result']['total'], 1)

        # Submitter can find its own wrong rejection via local_memory_search (Chinese + LaTeX)
        found_zh = self.call('local_memory_search', {'query': '边界估计'}, worker='worker-1')['result']
        self.assertEqual(found_zh['count'], 1)
        found_tex = self.call('local_memory_search', {'query': '\\zeta'}, worker='worker-1')['result']
        self.assertEqual(found_tex['count'], 1)

    def test_private_note_preserves_all_issues_or_marks_partial(self):
        request = {'arguments': {}, 'requestId': 'synthetic', 'context': {'author': 'Iris'}}
        gaps = [{'location': f'Equation ({i})', 'issue': f'  missing case {i}', 'reason': None} for i in range(22)]
        gaps[3]['issue'] += '未' * 320
        result = {'verification_report': {'summary': 'summary', 'gaps': gaps}, 'repair_hints': 'final hint'}
        text = mem.build_wrong_verification_note(request, result)['text']
        self.assertIn(gaps[3]['issue'], text)
        self.assertIn('Equation (21)', text)
        self.assertNotIn('[None]', text)
        self.assertIn('final hint', text)
        self.assertNotIn('note is incomplete', text)
        gaps[3]['issue'] += '🧮' * 3000
        partial = mem.build_wrong_verification_note(request, result)['text']
        self.assertLessEqual(len(partial.encode()), mem.LOCAL_WRONG_NOTE_MAX_BYTES)
        self.assertIn('note is incomplete', partial)
        self.assertNotIn('\ufffd', partial)

    def test_wrong_local_note_skips_gracefully_when_local_memory_at_cap(self):
        private = self.data / 'context/projects/project-a/workers/worker-1/local_memory'
        private.mkdir(parents=True)
        (private / 'notes.jsonl').write_bytes(b' ' * (r.MAX_JSON - 10))
        _, res = self.submit(report=WRONG_REPORT, worker='worker-1', author='worker-1')
        self.assertTrue(res['ok'], res)
        self.assertFalse(res['result']['accepted'])
        self.assertEqual(res['result']['verdict'], 'wrong')

    # 2. master_guidance & elaboration: only latest 1 enters search & recent
    def test_overwrite_kinds_only_expose_latest_in_search_and_recent(self):
        old_g = self.call('gm_add', {'kind': 'master_guidance', 'claim': 'oldalpha guidance v1'}, role='main', author='main')['result']['id']
        new_g = self.call('gm_add', {'kind': 'master_guidance', 'claim': 'newbeta guidance v2'}, role='main', author='main')['result']['id']
        old_e = self.call('gm_add', {'kind': 'elaboration', 'claim': 'oldgamma synthesis v1'}, role='main', author='main')['result']['id']
        new_e = self.call('gm_add', {'kind': 'elaboration', 'claim': 'newdelta synthesis v2'}, role='main', author='main')['result']['id']

        # Historical versions stay on disk for dashboard/audit
        self.assertEqual(len(GlobalMemory(self.shared).read('master_guidance')), 2)
        self.assertEqual(len(GlobalMemory(self.shared).read('elaboration')), 2)

        # Search only finds latest versions, never historical versions
        self.assertEqual(self.call('gm_search', {'query': 'oldalpha'})['result']['results_by_kind']['master_guidance']['count'], 0)
        self.assertEqual(self.call('gm_search', {'query': 'oldgamma'})['result']['results_by_kind']['elaboration']['count'], 0)
        hit_g = self.call('gm_search', {'query': 'newbeta'})['result']['results_by_kind']['master_guidance']['results']
        self.assertEqual([h['entry']['id'] for h in hit_g], [new_g])
        hit_e = self.call('gm_search', {'query': 'newdelta'})['result']['results_by_kind']['elaboration']['results']
        self.assertEqual([h['entry']['id'] for h in hit_e], [new_e])

        # gm_recent also exposes only latest 1 of each overwrite kind
        recent_ids = {e['id'] for e in self.call('gm_recent')['result']['entries']}
        self.assertEqual(recent_ids, {new_g, new_e})

        # Direct gm_get still resolves by exact ID
        self.assertEqual(self.call('gm_get', {'id': old_g})['result']['entry']['id'], old_g)
        self.assertEqual(self.call('gm_get', {'id': old_e})['result']['entry']['id'], old_e)

    # 3. Two-stage summary reading: gm_search, gm_recent, gm_get + 32 KiB guard
    def test_two_stage_gm_search_recent_and_get(self):
        long_claim = 'A' * 500 + ' uniqueclaimtoken'
        long_evidence = 'Detailed proof body with uniqueevidencetoken ' + ('E' * 4000)
        e1 = self.call('gm_add', {
            'kind': 'conclusion',
            'claim': long_claim,
            'evidence': long_evidence,
            'links': {'subgoal': 'sg-1'},
            'glossary': {'\\Phi': 'auxiliary kernel'},
        }, author='worker-1')['result']['id']
        e2 = self.call('gm_add', {
            'kind': 'obstacle',
            'claim': 'Secondary obstruction on sg-2',
            'evidence': 'obstruction details',
            'links': {'subgoal': 'sg-2'},
        }, author='worker-2', worker='worker-2')['result']['id']

        # gm_search matches tokens in evidence, yet returns ONLY compact summary (no evidence!)
        s = self.call('gm_search', {'query': 'uniqueevidencetoken'})['result']
        hits = s['results_by_kind']['conclusion']['results']
        self.assertEqual(len(hits), 1)
        summary = hits[0]['entry']
        self.assertEqual(
            set(summary),
            {'id', 'kind', 'author', 'timestamp_utc', 'status', 'fact_id', 'links', 'claim_preview'},
        )
        self.assertNotIn('evidence', summary)
        self.assertEqual(summary['id'], e1)
        self.assertLessEqual(len(summary['claim_preview'].encode('utf-8')), mem.CLAIM_PREVIEW_BYTES)
        self.assertTrue(summary['claim_preview'].endswith('...'))

        # gm_recent filters by author, subgoal, kinds and paginates with before_id
        all_recent = self.call('gm_recent', {'limit': 1}, role='main', author='main')['result']
        self.assertEqual(all_recent['total'], 2)
        self.assertEqual(all_recent['returned'], 1)
        self.assertTrue(all_recent['has_more'])
        self.assertEqual(all_recent['entries'][0]['id'], e2)
        self.assertEqual(all_recent['next_before_id'], e2)

        page2 = self.call('gm_recent', {'limit': 1, 'before_id': all_recent['next_before_id']}, role='main', author='main')['result']
        self.assertEqual([e['id'] for e in page2['entries']], [e1])
        self.assertFalse(page2['has_more'])
        self.assertIsNone(page2['next_before_id'])

        by_subgoal = self.call('gm_recent', {'subgoal': 'sg-1'})['result']
        self.assertEqual([e['id'] for e in by_subgoal['entries']], [e1])

        by_author = self.call('gm_recent', {'author': 'worker-2'})['result']
        self.assertEqual([e['id'] for e in by_author['entries']], [e2])

        # gm_get fetches full entry including evidence & glossary
        full = self.call('gm_get', {'id': e1}, role='main', author='main')['result']['entry']
        self.assertEqual(full['id'], e1)
        self.assertEqual(full['claim'], long_claim)
        self.assertEqual(full['evidence'], long_evidence)
        self.assertEqual(full['glossary'], {'\\Phi': 'auxiliary kernel'})

        # gm_get enforces strict 32 KiB limit
        huge_id = self.call('gm_add', {
            'kind': 'conclusion',
            'claim': 'huge entry',
            'evidence': 'X' * 40000,
        })['result']['id']
        for role, worker in [('main', None), ('worker', 'worker-2')]:
            args = {'id': huge_id}
            content = ''
            while True:
                page = self.call('gm_get', args, role=role, worker=worker)['result']
                self.assertLessEqual(len(r.encoded(page)), mem.MODEL_TOOL_TEXT_BYTES)
                self.assertFalse(page['complete'])
                self.assertEqual(page['fragment']['field'], 'evidence')
                self.assertEqual(page['fragment']['start'], len(content))
                content += page['fragment']['text']
                if not page['hasMore']:
                    self.assertIsNone(page['nextCursor'])
                    break
                args['cursor'] = page['nextCursor']
            self.assertEqual(content, 'X' * 40000)

        # Verifier cannot call gm_recent or gm_get
        self.assertEqual(self.call('gm_recent', role='verifier')['error']['code'], 'forbidden')
        self.assertEqual(self.call('gm_get', {'id': e1}, role='verifier')['error']['code'], 'forbidden')

    # 4. Fixed BM25: no JSON key noise, supports Chinese + LaTeX + Unicode math symbols
    def test_bm25_no_json_key_noise_and_supports_cjk_latex_unicode(self):
        e_zh = self.call('gm_add', {
            'kind': 'direction',
            'claim': '利用大筛法与黎曼ζ函数零点密度估计改进上界',
            'evidence': '参考 \\zeta(s) \\in \\mathbb{C} 与 λ ∈ ℝ 的光滑权重',
        })['result']['id']
        self.call('gm_add', {
            'kind': 'direction',
            'claim': 'Totally unrelated English note in general position',
            'evidence': 'simple algebra',
        })

        # JSON schema keys do NOT false-match
        for key_name in ('timestamp_utc', 'verifiable', 'evidence', 'claim', 'glossary', 'links'):
            res = self.call('gm_search', {'query': key_name, 'kinds': ['direction']})['result']
            self.assertEqual(res['results_by_kind']['direction']['count'], 0, f'JSON key {key_name} leaked into BM25')

        # Chinese phrase and single-char queries match
        zh_hits = self.call('gm_search', {'query': '大筛法 零点密度', 'kinds': ['direction']})['result']['results_by_kind']['direction']['results']
        self.assertEqual([h['entry']['id'] for h in zh_hits], [e_zh])

        # LaTeX command matches and \in does NOT collide with English "in"
        tex_hits = self.call('gm_search', {'query': '\\in', 'kinds': ['direction']})['result']['results_by_kind']['direction']['results']
        self.assertEqual([h['entry']['id'] for h in tex_hits], [e_zh])
        zeta_hits = self.call('gm_search', {'query': '\\zeta', 'kinds': ['direction']})['result']['results_by_kind']['direction']['results']
        self.assertEqual([h['entry']['id'] for h in zeta_hits], [e_zh])

        # Unicode math/Greek symbols match
        uni_hits = self.call('gm_search', {'query': 'ℝ', 'kinds': ['direction']})['result']['results_by_kind']['direction']['results']
        self.assertEqual([h['entry']['id'] for h in uni_hits], [e_zh])

        # fact_search also supports Chinese + LaTeX without frontmatter key pollution
        _, sub_res = self.submit()
        fid = sub_res['result']['fact_id']
        self.assertEqual([h['fact_id'] for h in self.call('fact_search', {'query': '素数分布'})['result']['results']], [fid])
        self.assertEqual([h['fact_id'] for h in self.call('fact_search', {'query': '\\zeta'})['result']['results']], [fid])
        self.assertEqual(self.call('fact_search', {'query': 'predecessors'})['result']['results'], [])

    # 5. local_memory pagination + search
    def test_local_memory_pagination_and_search(self):
        for idx in range(25):
            text = f'note number {idx}' + (' 特殊筛法标记 \\mathcal{F}' if idx == 3 else '')
            self.assertTrue(self.call('local_memory_append', {'text': text})['ok'])

        # Default read returns newest 20 in chronological order
        p1 = self.call('local_memory_read')['result']
        self.assertEqual(p1['total'], 25)
        self.assertEqual(p1['limit'], 20)
        self.assertEqual(p1['offset'], 0)
        self.assertEqual(p1['returned'], 20)
        self.assertTrue(p1['has_more'])
        self.assertEqual(p1['entries'][0]['text'], 'note number 5')
        self.assertEqual(p1['entries'][-1]['text'], 'note number 24')

        # Older page via offset/limit
        p2 = self.call('local_memory_read', {'limit': 10, 'offset': 20})['result']
        self.assertEqual(p2['returned'], 5)
        self.assertFalse(p2['has_more'])
        self.assertEqual([e['text'] for e in p2['entries']], [
            'note number 0', 'note number 1', 'note number 2',
            'note number 3 特殊筛法标记 \\mathcal{F}', 'note number 4',
        ])

        # Search finds the old note cleanly, with no JSON key noise
        hit = self.call('local_memory_search', {'query': '特殊筛法 \\mathcal'})['result']
        self.assertEqual(hit['count'], 1)
        self.assertIn('note number 3', hit['results'][0]['entry']['text'])
        self.assertEqual(self.call('local_memory_search', {'query': 'requestId'})['result']['count'], 0)

        # Role enforcement: main and verifier cannot call local_memory_search
        for role in ('main', 'verifier'):
            self.assertEqual(self.call('local_memory_search', {'query': 'note'}, role=role)['error']['code'], 'forbidden')

    def test_global_memory_line_separators_version_and_cross_scope(self):
        claim = 'before\u2028beginning\u2029end\ncondition'
        evidence = '證明 "原文" \\Gamma\n' * 4200 + 'ONLY UNDER ASSUMPTION H'
        note = self.call('gm_add', {'kind': 'example', 'claim': claim, 'evidence': evidence})['result']['id']
        for op, args in [('gm_recent', {}), ('gm_search', {'query': 'condition'})]:
            result = self.call(op, args)['result']
            rows = result['entries'] if op == 'gm_recent' else [
                hit['entry'] for hit in result['results_by_kind']['example']['results']]
            self.assertEqual([(row['id'], row['claim_preview']) for row in rows], [(note, claim)])
            self.assertNotIn('evidence', rows[0])
        for ctx in ({'role': 'main', 'author': 'main'}, {'worker': 'worker-b'}):
            part = self.call('gm_get', {'id': note}, **ctx)['result']
            self.assertEqual(part['fragment']['fields']['claim'], claim)
            body = ''
            cursor = part['nextCursor']
            while True:
                self.assertLessEqual(len(r.encoded(part)), 32768)
                self.assertEqual(part['fragment']['start'], len(body))
                body += part['fragment']['text']
                if not part['hasMore']:
                    break
                part = self.call('gm_get', {'id': note, 'cursor': part['nextCursor']}, **ctx)['result']
            self.assertEqual(body, evidence)
        for wrong in ({'worker': 'worker-c'}, {'role': 'verifier'}, {'project': 'project-b'}):
            denied = self.call('gm_get', {'id': note, 'cursor': cursor}, **wrong)
            self.assertFalse(denied['ok'])
        self.assertFalse(self.call('local_memory_read', {'cursor': cursor}, worker='worker-b')['ok'])
        file = self.shared / 'global_memory/example.jsonl'
        file.write_text(file.read_text().replace('ONLY UNDER', 'EXCEPT UNDER'))
        denied = self.call('gm_get', {'id': note, 'cursor': cursor}, worker='worker-b')
        self.assertEqual(denied['error']['code'], 'invalid_cursor')
        file.write_text(file.read_text() + '{broken\n')
        self.assertFalse(self.call('gm_recent')['ok'])

    def test_search_keeps_matches_at_original_offsets_and_positions_in_a_full_page(self):
        for query, body in [
            ('边界', '中' * 64 + '边界' + '文' * 114),
            ('endmarker', 'İ' * 350 + ' ENDMARKER'),
            ('startmarker', 'startmarker ' + '文' * 350),
        ]:
            with self.subTest(query=query):
                notes = [{'timestamp_utc': '2026-12-17T10:00:00Z', 'record': {
                    'requestId': str(uuid.UUID(int=i)), 'author': 'Iris', 'text': body,
                }} for i in range(50)]
                page = mem.search_local_notes(notes, query, limit=50)
                self.assertLessEqual(len(r.encoded(page)), 32768)
                self.assertEqual(len(page['results']), 50)
                self.assertTrue(any(row.get('excerptOnly') for row in page['results']))
                for row, note in zip(page['results'], reversed(notes)):
                    if row.get('excerptOnly'):
                        self.assertIn(query, row['matchExcerpt'].lower())
                        self.assertIn(row['matchExcerpt'], 'Iris\n' + body)
                        restored = mem.paginate_local_notes(notes, cursor=row['startCursor'])
                        self.assertEqual(restored['entries'], [note['record']])
                    else:
                        self.assertEqual(row['entry'], note['record'])

    def test_search_preserves_unequal_terms_before_spending_space_on_context(self):
        term = 'x' * 220
        notes = [{'timestamp_utc': '2026-12-17T10:00:00Z', 'record': {
            'requestId': str(uuid.UUID(int=i)), 'author': 'Iris',
            'text': '中' * 500 + ('边界' if i else f' {term} ') + '文' * 500,
        }} for i in range(50)]
        page = mem.search_local_notes(notes, '边界 ' + term, limit=50)
        self.assertLessEqual(len(r.encoded(page)), 32768)
        self.assertEqual(len(page['results']), 50)
        self.assertIn(term, page['results'][0]['matchExcerpt'])
        self.assertTrue(all('边界' in row['matchExcerpt'] for row in page['results'][1:]))

    def test_private_positions_offset_search_and_isolation(self):
        for i in range(10):
            self.assertTrue(self.call('local_memory_append', {'text': f'{i} ' + 'a' * 5000})['ok'])
        first = self.call('local_memory_read', {'limit': 10})['result']
        self.assertEqual(first['returned'], 6)
        self.assertEqual(first['nextOffset'], 6)
        second = self.call('local_memory_read', {'offset': first['nextOffset']})['result']
        self.assertEqual([int(n['text'][0]) for n in second['entries'] + first['entries']], list(range(10)))
        text = 'START\n' + 'Σ\\Gamma "text"\u2028\u2029' * 3000 + '\nconormal boundary\n' + '\\times ' * 9000 + 'END'
        self.call('local_memory_append', {'text': 'conormal older'})
        self.call('local_memory_append', {'text': text})
        part = self.call('local_memory_read', {'limit': 10})['result']
        self.assertTrue(part['has_more'])
        self.assertTrue(part['hasMore'])
        self.assertEqual(part['nextOffset'], 1)
        self.assertTrue(part['fragment']['text'].startswith('START'))
        self.call('local_memory_append', {'text': 'conormal newer'})
        hits = self.call('local_memory_search', {'query': 'conormal'})['result']['results']
        self.assertEqual(len(hits), 3)
        long = next(row for row in hits if row.get('excerptOnly'))
        self.assertIn('conormal boundary', long['matchExcerpt'])
        self.assertNotIn('entry', long)
        start = self.call('local_memory_read', {'cursor': long['startCursor']})['result']
        self.assertTrue(start['fragment']['text'].startswith('START'))
        self.assertEqual(start['version'], part['version'])
        cursor = part['nextCursor']
        for ctx in [{'worker': 'worker-b'}, {'worker': None}, {'project': 'project-b'}, {'role': 'main'}]:
            self.assertFalse(self.call('local_memory_read', {'cursor': cursor}, **ctx)['ok'])
        for bad in [{'offset': 0}, {'limit': 10}]:
            self.assertFalse(self.call('local_memory_read', {**bad, 'cursor': cursor})['ok'])
        self.assertFalse(self.call('gm_get', {'id': 'a' * 16, 'cursor': cursor})['ok'])
        joined = ''
        while True:
            self.assertLessEqual(len(r.encoded(part)), 32768)
            self.assertEqual(part['fragment']['start'], len(joined))
            joined += part['fragment']['text']
            if not part['hasMore']:
                break
            part = self.call('local_memory_read', {'cursor': part['nextCursor']}, run='run-next')['result']
            self.assertEqual(part['version'], start['version'])
            self.assertEqual(part['nextOffset'], 2)
        self.assertEqual(joined, text)
        file = self.shared.parent / 'workers/worker-1/local_memory/notes.jsonl'
        file.write_text(file.read_text().replace('boundary', 'change'))
        self.assertEqual(self.call('local_memory_read', {'cursor': cursor})['error']['code'], 'invalid_cursor')

    def test_private_limits_and_json_budget_boundary(self):
        for action, maximum in [('read', 100), ('search', 50)]:
            op = 'local_memory_' + action
            args = {} if action == 'read' else {'query': 'abc'}
            self.assertTrue(self.call(op, args)['ok'])
            for n in (None, 0, 50, 51, 100, 101):
                self.assertEqual(self.call(op, {**args, 'limit': n})['ok'], n is None or 1 <= n <= maximum)
            self.assertFalse(self.call(op, {**args, 'text': 'unused'})['ok'])
        example = [{'record': {'text': ''}}]
        capacity = 32768 - len(r.encoded(mem.paginate_local_notes(example)))
        for n in (4000, capacity, capacity + 1, 40000):
            example[0]['record']['text'] = 'x' * n
            part = mem.paginate_local_notes(example)
            self.assertLessEqual(len(r.encoded(part)), 32768)
            self.assertEqual('fragment' in part, n > capacity)
        example[0]['record']['text'] = '"' * 17000
        self.assertTrue(mem.paginate_local_notes(example)['hasMore'])

    # 6. fact_submit with source_id auto-marks verified and folds from default gm_search/gm_recent
    def test_fact_submit_marks_source_id_verified_and_folds_by_default(self):
        draft_id = self.call('gm_add', {
            'kind': 'conclusion',
            'claim': 'Promotable candidate lemma uniquealpha',
            'evidence': 'Draft proof body for uniquealpha',
        })['result']['id']

        # Before promotion, visible in default search & recent
        self.assertEqual(self.call('gm_search', {'query': 'uniquealpha'})['result']['results_by_kind']['conclusion']['count'], 1)
        self.assertEqual([e['id'] for e in self.call('gm_recent')['result']['entries']], [draft_id])

        # Rejected fact_submit does NOT mark verified
        _, wrong_res = self.submit({**CANDIDATE, 'source_id': draft_id}, report=WRONG_REPORT)
        self.assertFalse(wrong_res['result']['accepted'])
        self.assertEqual(self.call('gm_get', {'id': draft_id})['result']['entry']['status'], 'unverified')

        # Accepted fact_submit marks source_id verified with fact_id
        _, ok_res = self.submit({**CANDIDATE, 'source_id': draft_id}, report=CORRECT_REPORT)
        self.assertTrue(ok_res['result']['accepted'])
        fid = ok_res['result']['fact_id']

        # gm_get reflects verified status and fact_id
        promoted = self.call('gm_get', {'id': draft_id})['result']['entry']
        self.assertEqual(promoted['status'], 'verified')
        self.assertEqual(promoted['fact_id'], fid)

        # Default gm_search and gm_recent fold verified entries
        self.assertEqual(self.call('gm_search', {'query': 'uniquealpha'})['result']['results_by_kind']['conclusion']['count'], 0)
        self.assertEqual(self.call('gm_recent')['result']['entries'], [])

        # include_verified=True surfaces them with status='verified' and fact_id
        inc_search = self.call('gm_search', {'query': 'uniquealpha', 'include_verified': True})['result']['results_by_kind']['conclusion']['results']
        self.assertEqual(len(inc_search), 1)
        self.assertEqual(inc_search[0]['entry']['status'], 'verified')
        self.assertEqual(inc_search[0]['entry']['fact_id'], fid)

        inc_recent = self.call('gm_recent', {'include_verified': True})['result']['entries']
        self.assertEqual([e['id'] for e in inc_recent], [draft_id])
        self.assertEqual(inc_recent[0]['status'], 'verified')
        self.assertEqual(inc_recent[0]['fact_id'], fid)

        # Bogus / non-existent source_id does not break acceptance or pollute _status.jsonl
        status_before = (self.shared / 'global_memory/_status.jsonl').read_bytes()
        _, ok_bogus = self.submit({**CANDIDATE, 'statement': 'Another lemma', 'source_id': 'nonexistent-ref'}, report=CORRECT_REPORT)
        self.assertTrue(ok_bogus['result']['accepted'])
        self.assertEqual((self.shared / 'global_memory/_status.jsonl').read_bytes(), status_before)


if __name__ == '__main__':
    unittest.main()
