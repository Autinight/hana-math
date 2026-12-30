"""Objective Facts. All operations plan against a single locked Core inventory.

The selected Markdown is a projection, not a second mutable source of proof data.
Only research.dispatch publishes changes, after validation and capacity checks.
"""
from __future__ import annotations

from collections import defaultdict, deque
from graphlib import CycleError, TopologicalSorter
import hashlib
import json
from pathlib import Path
import re

from . import memory, read_pages as pages
from .core._util import utc_now
from .core.factgraph import fact_sections, parse_frontmatter
from .core.schema import compute_proof_id, compute_statement_id, is_fact_author

ROOT = Path('fact_graph')
PROOFS = ROOT / 'proofs'
SEQUENCE = ROOT / 'sequence.json'
REVOKED = ROOT / '_revoked_proofs'
OPERATIONS = frozenset(('objective_fact_get', 'objective_fact_search', 'objective_fact_graph',
                        'objective_fact_prune', 'objective_fact_revoke', 'objective_memory_search',
                        'objective_fact_history'))
WRITES = frozenset(('switch_proof', 'archive', 'restore', 'revoke_fact', 'revoke_proof'))
READ_DEFAULTS = {'section': 'statement', 'limit': 10, 'mode': 'structure', 'depth': 1}
ID = re.compile(r'[a-z0-9][a-z0-9-]{0,63}')
HEX = re.compile(r'[0-9a-f]{16}')


class GraphError(ValueError):
    def __init__(self, code, message, details=None):
        super().__init__(message)
        self.code, self.details = code, details


def _json(value):
    # JSON strings in frontmatter must remain on one line even for splitlines().
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False).replace(
        '\x85', '\\u0085').replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')


def _render(p):
    lines = ['---', f"fact_id: {p['fact_id']}", f"problem_id: {p['problem_id']}",
             f"proof_id: {p['proof_id']}", f"title: {_json(p['title'])}",
             f"objective_id: {p['objective_id']}", f"worker_id: {p['worker_id']}",
             f"author: {p['author']}", f"predecessors: [{', '.join(p['predecessors'])}]",
             'glossary_introduces: {}', 'external_refs: ' + _json(p['external_refs']),
             '---', '', '## statement', p['statement'], '', '## proof', p['proof']]
    if p['intuition']:
        lines.extend(('', '## intuition', p['intuition']))
    return '\n'.join([*lines, ''])


def validate_proof(raw: str) -> dict:
    """Validate both IDs and canonical bytes. The caller checks path and eligibility."""
    if not isinstance(raw, str) or '\x00' in raw or not raw.startswith('---\n'):
        raise ValueError('invalid Objective proof')
    try:
        head, _ = raw[4:].split('\n---\n', 1)
        p = dict(line.split(': ', 1) for line in head.split('\n'))
        proof_id = p.pop('proof_id')
        del p['glossary_introduces']
        p['title'] = json.loads(p['title'])
        p['external_refs'] = json.loads(p['external_refs'])
        preds = p['predecessors'] = parse_frontmatter(raw)['predecessors']
        p.update(fact_sections(raw))
        if (not all(ID.fullmatch(p[k]) for k in ('worker_id', 'objective_id', 'problem_id'))
                or not is_fact_author(p['author']) or not isinstance(p['title'], str) or not p['title'].strip()
                or not isinstance(p['external_refs'], list) or not all(isinstance(x, dict) for x in p['external_refs'])
                or not all(HEX.fullmatch(x) for x in preds) or len(set(preds)) != len(preds)
                or p['fact_id'] in preds or p['fact_id'] != compute_statement_id(p['problem_id'], p['statement'])
                or proof_id != compute_proof_id(p)):
            raise ValueError('invalid proof identity')
        p['proof_id'] = proof_id
        if _render(p) != raw:
            raise ValueError('noncanonical proof')
        return p
    except (KeyError, TypeError, ValueError, RecursionError) as error:
        raise ValueError('invalid Objective proof or content ID') from error


def seed_proof_bytes(item):
    """Rebuild the pinned projection without normalizing the original proof text."""
    p = dict(fact_id=item['factId'], problem_id=item['problemId'], proof_id=item['proofId'],
             title=item['title'], objective_id=item['objectiveId'], worker_id=item['workerId'],
             author=item['author'], predecessors=item['predecessors'], external_refs=item['externalRefs'],
             statement=item['statement'], proof=item['proof'], intuition=item['intuition'])
    raw = _render(p)
    if validate_proof(raw) != p:
        raise ValueError('invalid Objective seed projection')
    return raw.encode('utf-8')


def _path(folder, fid):
    return ROOT / folder / (fid + '.md')


def _proof_path(fid, pid):
    return PROOFS / fid / (pid + '.md')


def is_projection(data):
    return b'\nproof_id: ' in data.partition(b'\n---\n')[0]


def _marker(fid, pid):
    return REVOKED / fid / (pid + '.json')


def _dag(edges):
    try:
        TopologicalSorter(edges).prepare()
    except CycleError:
        raise GraphError('cycle', 'the selected proofs would form a cycle') from None


def _reach(edges, roots, depth=None):
    seen = set(roots)
    queue = deque((fid, 0) for fid in seen)
    while queue:
        fid, level = queue.popleft()
        if level == depth:
            continue
        for other in edges.get(fid, ()):
            if other not in seen:
                seen.add(other)
                queue.append((other, level + 1))
    return seen


def _ref(fid, pid):
    return {'factId': fid, 'proofId': pid}


def _sequence(files):
    if SEQUENCE not in files:
        return {'base': {}, 'steps': []}
    try:
        data = json.loads(files[SEQUENCE])
        ids = [step['factId'] for step in data['steps']]
        if (isinstance(data['base'], dict) and len(set(ids)) == len(ids)
                and all(HEX.fullmatch(fid) and fid in step['proofs'] for fid, step in zip(ids, data['steps']))):
            return data
    except (ValueError, TypeError, KeyError):
        pass
    raise GraphError('invalid_fact', 'invalid Fact sequence')


def _index_at(sequence, through):
    # The first proof in each list is the selected proof. Empty lists mark withdrawals.
    index = sequence['base'].copy()
    for step in sequence['steps'][:through]:
        index.update(step['proofs'])
    return index


def history(files, project_id, seeds, args):
    """Reconstruct only the requested prefix from immutable proof files."""
    sequence = _sequence(files)
    ids = [step['factId'] for step in sequence['steps']]
    action = args['action']
    if action == 'scope':
        result = {'latestSeq': len(ids)}
        if 'startSeq' in args:
            result['factIds'] = ids[args['startSeq'] - 1:args.get('endSeq')]
        return result
    through = args['asOf']
    if through > len(ids) or args.get('endSeq', 0) > through:
        raise GraphError('invalid_request', 'range exceeds the last registered Fact')
    if not ids:
        sequence['base'] = ObjectiveGraph(files, project_id, seeds).proof_index()
    snapshot = {}
    for fid, proofs in _index_at(sequence, through).items():
        for pid in proofs:
            path = _proof_path(fid, pid)
            if path not in files:
                raise GraphError('invalid_fact', 'missing historical proof')
            snapshot[path] = files[path]
        if proofs:
            snapshot[_path('facts', fid)] = files[_proof_path(fid, proofs[0])]
    graph = ObjectiveGraph(snapshot, project_id, seeds)
    graph.fact_seq = {fid: seq for seq, fid in enumerate(ids[:through], 1)}
    if action in ('base', 'range'):
        selected = sorted(sequence['base']) if action == 'base' else ids[args['startSeq'] - 1:args['endSeq']]
        return {'results': [graph.get({'factId': fid}) if fid in graph.active else
                            {'factId': fid, 'factSeq': graph.fact_seq.get(fid), 'withdrawn': True}
                            for fid in selected]}
    if action == 'get':
        return graph.get(args)
    if action == 'search':
        return graph.search(args)
    return graph.graph(args)


def paginate(request, result):
    """Share Core's bounded fragment format and actor-bound continuation tokens."""
    args = request['arguments']
    cursor = args.get('cursor')
    if not cursor and pages.fits(result):
        return result
    query = {k: v for k, v in args.items()
             if k != 'cursor' and (k not in READ_DEFAULTS or v != READ_DEFAULTS[k])}
    version = pages.digest(result)
    key = pages.digest([pages.binding(request), request['operation'], query, version])
    groups = [k for k in ('nodes', 'results', 'proofs', 'common', 'leftOnly', 'rightOnly') if k in result]
    rows = [(k, i, row) for k in groups for i, row in enumerate(result[k])] or [('fact', 0, result)]
    first = offset = 0
    if cursor:
        first, offset = pages.unpack(cursor, 'p')
        pages.check_position(cursor, 'p', key, first, offset)
        if first >= len(rows):
            raise pages.InvalidPosition()

    def build(end, part=None, continuation=0):
        more = end < len(rows)
        out = {'complete': False, 'version': version, 'hasMore': more,
               'nextCursor': pages.position('p', key, end, continuation) if more else None,
               **{k: [] for k in groups}}
        if 'factId' in result:
            out['factId'] = result['factId']
        if 'factSeq' in result:
            out['factSeq'] = result['factSeq']
        if part is not None:
            out['fragment'] = part
        else:
            for group, _, row in rows[first:end]:
                out[group].append(row)
        return out

    if groups and not offset and pages.fits(build(first + 1)):
        lo, hi = first + 1, len(rows) + 1
        while lo + 1 < hi:
            mid = (lo + hi) // 2
            if pages.fits(build(mid)):
                lo = mid
            else:
                hi = mid
        return build(lo)
    group, index, row = rows[first]
    return pages.fragment_page(row, group, index, offset,
                               lambda part, rest: build(first if rest else first + 1, part, rest),
                               field=args.get('section'), record_id=row.get('factId') or row.get('proofId'))


class ObjectiveGraph:
    def __init__(self, files, project_id, seed_store=None):
        self.files = dict(files)
        self.sequence = _sequence(files)
        self.fact_seq = {step['factId']: seq for seq, step in enumerate(self.sequence['steps'], 1)}
        self.seeds = (seed_store or {}).get('seeds', {})
        self.invalidated = (seed_store or {}).get('invalidated', {})
        self.project_id = project_id
        self.proofs = defaultdict(dict)
        self.selected = {}
        self.active = set()
        self.archived = set()
        self.unproved = {}
        self.edges = {}
        self.children = defaultdict(set)
        # Legacy refinement records may live alongside these records. They are
        # not Objective premises, and never acquire a synthetic proof identity.
        for path in sorted(files):
            if path.parent.parent != PROOFS or path.suffix != '.md':
                continue
            fid, pid = path.parent.name, path.stem
            if _path('_revoked', fid) in files:
                continue
            invalid = _marker(fid, pid) in files
            if invalid and files.get(_path('_unproved', fid)) != files[path]:
                continue
            try:
                p = validate_proof(files[path].decode('utf-8'))
            except ValueError as error:
                raise GraphError('invalid_fact', str(error)) from None
            if (p['fact_id'], p['proof_id']) != (fid, pid):
                raise GraphError('invalid_fact', 'proof path mismatch')
            if fid in self.seeds:
                seed = self.seeds[fid]
                digest = hashlib.sha256(files[path]).hexdigest()
                if (digest != seed['mountedSha256'] or digest != seed.get('seedProvenance', {}).get('sourceContentSha256')
                        or p['predecessors'] != seed['predecessors']):
                    raise GraphError('fact_tampered', 'proof does not match mounted seed')
            elif p['problem_id'] != project_id:
                raise GraphError('invalid_fact', 'proof project mismatch')
            if invalid:
                # Retain the exact statement for reproof, never as a premise.
                self.unproved[fid] = p
            else:
                self.proofs[fid][pid] = p
        unproved = {path.stem for path in files if path.parent == ROOT / '_unproved' and path.suffix == '.md'}
        if unproved != self.unproved.keys() or not unproved.isdisjoint(self.proofs):
            raise GraphError('invalid_fact', 'missing or conflicting unproved statement')
        for folder, ids in (('facts', self.active), ('_pruned', self.archived)):
            for path, raw in files.items():
                if path.parent != ROOT / folder or path.suffix != '.md':
                    continue
                fid = path.stem
                if fid not in self.proofs and not is_projection(raw):
                    continue
                if fid in self.selected or _path('_revoked', fid) in files:
                    raise GraphError('invalid_fact', 'conflicting Objective projections')
                p = next((p for pid, p in self.proofs[fid].items() if files[_proof_path(fid, pid)] == raw), None)
                if not p or any((q['statement'], q['title']) != (p['statement'], p['title'])
                                for q in self.proofs[fid].values()):
                    raise GraphError('invalid_fact', 'missing or divergent selected proof')
                self.selected[fid] = p
                ids.add(fid)
                self.edges[fid] = p['predecessors']
        if self.proofs.keys() != self.selected.keys():
            raise GraphError('invalid_fact', 'missing Objective projection')
        for fid, proofs in self.proofs.items():
            if any(pred not in self.selected for p in proofs.values() for pred in p['predecessors']):
                raise GraphError('invalid_fact', 'proof with missing or revoked premise')
            if fid in self.active:
                for pred in self.edges[fid]:
                    if pred not in self.active:
                        raise GraphError('invalid_fact', 'inactive premise of an active proof')
                    self.children[pred].add(fid)
        _dag(self.edges)

    def _check(self, ids, *, archived=False):
        for fid in ids:
            if _path('_revoked', fid) in self.files:
                raise GraphError('revoked', f'Fact {fid} is revoked')
            if fid not in self.active and not (archived and fid in self.archived):
                raise GraphError('not_found', f'Fact {fid} is not active')

    def proof(self, fid, pid=None, *, archived=False):
        self._check([fid], archived=archived)
        if pid is None:
            return self.selected[fid]
        if _marker(fid, pid) in self.files:
            raise GraphError('revoked', f'Proof {pid} is revoked')
        if pid not in self.proofs[fid]:
            raise GraphError('not_found', f'Proof {pid} does not belong to Fact {fid}')
        return self.proofs[fid][pid]

    def markdown(self, fid, pid=None):
        p = self.proof(fid, pid)
        raw = self.files[_proof_path(fid, p['proof_id'])].decode('utf-8')
        return {'fact_id': fid, 'markdown': raw, 'predecessors': p['predecessors']}

    def _check_premises(self, ids):
        if self.invalidated and not self.invalidated.keys().isdisjoint(_reach(self.edges, ids)):
            raise GraphError('seed_invalidated', 'premise is or depends on an invalidated seed')

    def candidate(self, args, ctx):
        if 'fact_id' in args:
            fid = args['fact_id']
            if fid not in self.unproved:
                self._check([fid])
        else:
            fid = compute_statement_id(self.project_id, args['statement'])
            if _path('_revoked', fid) in self.files:
                raise GraphError('revoked_candidate', 'the statement was revoked')
            if fid in self.archived:
                raise GraphError('not_found', 'restore the Fact before submitting another proof')
            if fid not in self.selected and any(_path(folder, fid) in self.files for folder in ('facts', '_pruned')):
                raise GraphError('invalid_fact', 'Fact identity conflict')
        if fid in self.seeds:
            raise GraphError('seed_readonly', 'cannot add a proof to a mounted seed')
        source = self.selected.get(fid) or self.unproved.get(fid) or args
        if 'statement' in args and args['statement'] != source['statement']:
            raise GraphError('invalid_fact', 'statement ID collision')
        preds = args.get('predecessors', [])
        if fid in preds:
            raise GraphError('cycle', 'a proof cannot directly cite its own statement')
        self._check(preds)
        self._check_premises(preds)
        p = dict(fact_id=fid, problem_id=self.project_id, statement=source['statement'], title=source['title'],
                 worker_id=ctx['workerId'], author=ctx['author'], objective_id=args['objective_id'],
                 predecessors=preds, proof=args['proof'], intuition=args.get('intuition', ''),
                 external_refs=args.get('external_refs', []))
        pid = p['proof_id'] = compute_proof_id(p)
        if _marker(fid, pid) in self.files:
            raise GraphError('revoked_candidate', 'this proof was revoked')
        raw = _render(p)
        validate_proof(raw)
        path = _proof_path(fid, pid)
        if path in self.files and self.files[path] != raw.encode('utf-8'):
            raise GraphError('invalid_fact', 'proof ID collision')
        digests = {f: hashlib.sha256(self.selected[f]['statement'].encode('utf-8')).hexdigest() for f in preds}
        return p, digests

    def proof_index(self):
        unavailable = set(self.invalidated)
        if unavailable:
            for fid in TopologicalSorter(self.edges).static_order():
                if not unavailable.isdisjoint(self.edges[fid]):
                    unavailable.add(fid)
        return {fid: [selected['proof_id'], *(pid for pid, proof in self.proofs[fid].items()
                     if proof is not selected and unavailable.isdisjoint(proof['predecessors']))]
                for fid, selected in self.selected.items() if fid not in unavailable}

    def _number(self, fid, pid):
        # Old projects and inherited closures form the unnumbered starting state.
        # Record only changed proof references between registrations. No proof bytes
        # are copied, and a later replacement cannot change an earlier assessment.
        steps = self.sequence['steps']
        current = self.proof_index()
        if not steps:
            self.sequence['base'] = current.copy()
        previous = _index_at(self.sequence, len(steps))
        current[fid] = [pid]
        changes = {f: current.get(f, []) for f in previous.keys() | current.keys()
                   if current.get(f, []) != previous.get(f, [])}
        steps.append({'factId': fid, 'proofs': changes})
        self.fact_seq[fid] = len(steps)
        self.files[SEQUENCE] = pages.encode(self.sequence)

    def register(self, p, request):
        fid, pid = p['fact_id'], p['proof_id']
        verification = request['verification']
        report = verification['report']
        audit = ROOT / 'verification' / (request['requestId'] + '.json')
        self.files[audit] = pages.encode({'factId': fid, 'proofId': pid, 'workerId': p['worker_id'],
                                          'objectiveId': p['objective_id'], 'verification': verification})
        if report['verdict'] != 'correct':
            return {'accepted': False, 'undefined_symbols': [], **report}
        alternative = fid in self.active
        data = _render(p).encode('utf-8')
        self.files[_proof_path(fid, pid)] = data
        if not alternative:
            if fid not in self.unproved:
                self._number(fid, pid)
            self.files.pop(_path('_unproved', fid), None)
            self.files[_path('facts', fid)] = data
        return {'accepted': True, 'fact_id': fid, 'proof_id': pid, 'alternative': alternative,
                'factSeq': self.fact_seq.get(fid), 'undefined_symbols': []}

    def get(self, args):
        fid = args['factId']
        p = self.proof(fid, args.get('proofId'))
        section = args.get('section', READ_DEFAULTS['section'])
        fact = {'factId': fid, 'factSeq': self.fact_seq.get(fid), 'title': p['title'], 'statement': p['statement']}
        if section == 'statement':
            return fact
        if section == 'proofs':
            return {'factId': fid, 'factSeq': fact['factSeq'], 'proofs': [
                {'proofId': pid, 'author': q['author'], 'workerId': q['worker_id'],
                 'objectiveId': q['objective_id'], 'predecessors': q['predecessors'], 'active': q is p}
                for pid, q in self.proofs[fid].items()]}
        proof = {**_ref(fid, p['proof_id']), 'factSeq': fact['factSeq']}
        if section == 'intuition':
            return {**proof, 'intuition': p['intuition']}
        proof.update(proof=p['proof'], predecessors=p['predecessors'])
        if section == 'proof':
            return proof
        return {**fact, **proof, 'author': p['author'], 'workerId': p['worker_id'],
                'objectiveId': p['objective_id'], 'intuition': p['intuition'], 'externalRefs': p['external_refs']}

    def search(self, args, *, archived=False):
        def document(fid):
            parts = [self.selected[fid]['statement']]
            for p in self.proofs[fid].values():
                parts.extend((p['proof'], p['intuition']))
            return '\n'.join(parts)

        ids = sorted(self.archived if archived else self.active)
        ranked = memory.bm25_rank(args['query'], ids, document)
        return {'results': [{'factId': fid, 'factSeq': self.fact_seq.get(fid), 'statement': self.selected[fid]['statement']}
                            for fid in ranked[:args.get('limit', READ_DEFAULTS['limit'])]]}

    def _switch_error(self, fid, p):
        # The current selection is a DAG. Only an edge back to fid can close a cycle.
        path = _reach(self.edges, p['predecessors'])
        if fid in path:
            return GraphError('cycle', 'the selected proofs would form a cycle')
        if not self.invalidated.keys().isdisjoint(path):
            return GraphError('seed_invalidated', 'premise is or depends on an invalidated seed')
        missing = path - self.active
        if missing:
            return GraphError('missing_predecessor', 'restore the missing premises before switching',
                              {'missingFactIds': sorted(missing)})

    def graph(self, args):
        action = args['action']
        def nodes(ids):
            rows = []
            for fid in sorted(ids):
                current = self.selected[fid]
                row = {'factId': fid, 'factSeq': self.fact_seq.get(fid), 'title': current['title'], 'activeProofId': current['proof_id'],
                       'proofs': [{'proofId': pid, 'predecessors': p['predecessors']}
                                  for pid, p in self.proofs[fid].items()]}
                if args.get('mode') == 'full':
                    row['statement'] = current['statement']
                rows.append(row)
            return rows

        if action == 'switch_proof':
            fid, pid = args['factId'], args['proofId']
            try:
                blocked = self._switch_error(fid, self.proof(fid, pid))
                if blocked:
                    raise blocked
            except GraphError as error:
                if fid not in self.active:
                    raise
                usable = [key for key, p in self.proofs[fid].items() if not self._switch_error(fid, p)]
                error.details = {**(error.details or {}), 'proofIds': usable,
                                 'activeProofId': self.selected[fid]['proof_id']}
                raise
            self.files[_path('facts', fid)] = self.files[_proof_path(fid, pid)]
            return {'factId': fid, 'activeProofId': pid}
        if action == 'diff':
            self._check(args['left'] + args['right'])
            left, right = (_reach(self.edges, args[key]) for key in ('left', 'right'))
            return {'common': nodes(left & right), 'leftOnly': nodes(left - right), 'rightOnly': nodes(right - left)}
        if action == 'map':
            ids = self.active
        elif action == 'frontier':
            ids = self.active - self.children.keys()
        elif action == 'closure':
            self._check(args['factIds'])
            ids = _reach(self.edges, args['factIds'])
        else:
            fid = args['factId']
            self._check([fid])
            edges = self.edges if action == 'dependencies' else self.children
            ids = _reach(edges, [fid], args.get('depth', READ_DEFAULTS['depth'])) - {fid}
        return {'nodes': nodes(ids)}

    def _move(self, ids, source, destination):
        for fid in ids:
            self.files[_path(destination, fid)] = self.files.pop(_path(source, fid))

    def _log(self, name, entries):
        path = ROOT / name
        self.files[path] = self.files.get(path, b'') + b''.join(pages.encode(row) + b'\n' for row in entries)

    def prune(self, args, author):
        action = args['action']
        if action == 'search':
            return self.search(args, archived=True)
        ids = args['factIds']
        selected = set(ids)
        if action == 'restore':
            self._check(ids, archived=True)
            if not selected <= self.archived:
                raise GraphError('not_pruned', 'restore requires archived Facts')
            missing = _reach(self.edges, selected) - selected - self.active
            if missing:
                raise GraphError('missing_predecessor', 'restore the missing premises together',
                                 {'missingFactIds': sorted(missing)})
            self._move(ids, '_pruned', 'facts')
        else:
            self._check(ids)
            blocking = {child for fid in ids for child in self.children.get(fid, ())} - selected
            affected = [_ref(fid, pid) for fid, proofs in self.proofs.items() if fid not in selected
                        for pid, p in proofs.items() if p is not self.selected[fid]
                        and not selected.isdisjoint(p['predecessors'])]
            preview = {'archivableFactIds': sorted(selected - _reach(self.edges, blocking)),
                       'blockingFactIds': sorted(blocking), 'affectedProofs': affected}
            if action == 'preview':
                return preview
            if blocking:
                raise GraphError('has_active_dependents', 'active dependents outside selection', preview)
            self._move(ids, 'facts', '_pruned')
        self._log('prune_log.jsonl', ({'timestamp_utc': utc_now(), 'author': author, 'fact_id': fid,
                                      'action': 'prune' if action == 'archive' else 'unprune',
                                      'reason': args.get('reason', '')} for fid in ids))
        return {'archivedFactIds' if action == 'archive' else 'restoredFactIds': ids}

    def _impact(self, target, proof_id):
        # Least fixed point: a statement needs one proof grounded in already
        # derivable statements. A mutually citing group cannot seed itself.
        counts = {}
        waiting = defaultdict(list)
        ready = deque()
        for fid, proofs in self.proofs.items():
            for pid, p in proofs.items():
                if fid == target and proof_id in (None, pid):
                    continue
                counts[fid, pid] = len(p['predecessors'])
                for pred in p['predecessors']:
                    waiting[pred].append((fid, pid))
                if not p['predecessors']:
                    ready.append(fid)
        supported = set()
        while ready:
            fid = ready.popleft()
            if fid in supported:
                continue
            supported.add(fid)
            for key in waiting[fid]:
                counts[key] -= 1
                if not counts[key]:
                    ready.append(key[0])
        invalid = [(fid, pid) for fid, proofs in self.proofs.items() for pid in proofs
                   if counts.get((fid, pid)) != 0]
        lost = self.selected.keys() - supported
        switch = {fid for fid, pid in invalid if self.selected[fid]['proof_id'] == pid} - lost
        # Offer only safe next steps. If D's backup depends on E whose selected
        # proof uses D, E must first switch to its independent proof, if any.
        dependents = defaultdict(set)
        for fid, preds in self.edges.items():
            for pred in preds:
                dependents[pred].add(fid)
        affected = _reach(dependents, switch)
        alternatives = []
        pending = switch.copy()
        seen = set()
        while pending:
            fid = pending.pop()
            seen.add(fid)
            for pid, p in self.proofs[fid].items():
                if counts.get((fid, pid)) != 0 or p is self.selected[fid]:
                    continue
                path = _reach(self.edges, p['predecessors'])
                if path & switch:
                    pending.update((path & affected) - seen - lost)
                    continue
                item = _ref(fid, pid)
                restore = (path | _reach(self.edges, [fid])) & self.archived
                if restore:
                    item['restoreFactIds'] = sorted(restore)
                alternatives.append(item)
        alternatives.sort(key=lambda x: (x['factId'], x['proofId']))
        rejected = {target} if proof_id is None else set()

        def cause(fid, pid):
            if fid in rejected:
                return 'fact_revoked'
            return 'proof_revoked' if (fid, pid) == (target, proof_id) else 'premise_lost'

        return {'invalidProofs': [{**_ref(fid, pid), 'cause': cause(fid, pid)} for fid, pid in invalid],
                'affectedFactIds': sorted({fid for fid, _ in invalid} | rejected),
                'revokedFactIds': sorted(rejected), 'unprovedFactIds': sorted(lost - rejected),
                'alternatives': alternatives}

    def revoke(self, args, author):
        fid, pid = args['factId'], args.get('proofId')
        if pid is not None or fid not in self.unproved:
            self.proof(fid, pid, archived=True)
        impact = self._impact(fid, pid)
        if args['action'] == 'preview':
            return impact
        if impact['alternatives']:
            raise GraphError('switch_required', 'switch to independent proofs before revocation',
                             {**impact, 'proofIds': [item['proofId'] for item in impact['alternatives']]})
        entry = {'timestamp_utc': utc_now(), 'author': author, 'action': args['action'],
                 'reason': args['reason'], 'targetFactId': fid, 'targetProofId': pid}
        for ref in impact['invalidProofs']:
            self.files[_marker(ref['factId'], ref['proofId'])] = pages.encode({**entry, **ref})
        for key, destination in (('revokedFactIds', '_revoked'), ('unprovedFactIds', '_unproved')):
            for f in impact[key]:
                source = 'facts' if f in self.active else '_pruned' if f in self.archived else '_unproved'
                self._move([f], source, destination)
        if impact['revokedFactIds']:
            self._log('revocation_log.jsonl', [{**entry, 'fact_id': fid, 'revoked_as_dependent_of': None}])
        return impact
