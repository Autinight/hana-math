"""Stateless positions for authorized, versioned reads.

Callers re-open the source under the current project's lock before checking a
position. A position detects drift or accidental reuse. It grants no access.
Offsets within strings count Unicode code points and are half-open.
"""
from __future__ import annotations

from decimal import Decimal
from hashlib import sha256
from hmac import compare_digest
import json
import re

MODEL_TOOL_TEXT_BYTES = 32 * 1024
GRAPH = frozenset(('fact_graph_map', 'graph_neighbors', 'fact_closure',
                   'fact_frontier', 'fact_search'))
GROUPS = {
    'fact_graph_map': ('facts', 'activeSubgoals', 'abandonedSubgoals', 'delegatedSubgoals', 'solvedSubgoals'),
    'graph_neighbors': ('anchor', 'facts', 'subgoals', 'memories', 'edges'),
    'fact_closure': ('nodes',),
    'fact_frontier': ('frontier',),
    'fact_pruned_search': ('results',),
    'fact_search': ('results',),
    'gm_get': ('entry',),
    'gm_search': ('results_by_kind',),
}
DEFAULTS = {
    'fact_graph_map': {'mode': 'structure', 'include_solved_subgoals': False},
    'graph_neighbors': {'view': 'all', 'depth': 1, 'include_folded': False, 'include_verified': False},
    'fact_closure': {'mode': 'structure'},
    'fact_frontier': {'limit': 64},
    'fact_pruned_search': {'limit': 10, 'query': ''},
    'fact_search': {'limit': 10},
    'gm_search': {'limit_per_kind': 10, 'include_verified': False, 'include_folded': False},
}
_POSITION = re.compile(r'([pn])([0-9]{1,10})_([0-9]{1,10})_([0-9a-f]{64})')


class InvalidPosition(ValueError):
    def __init__(self):
        super().__init__('Reading position changed or invalid. Discard earlier parts and restart this read.')


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=True,
                      allow_nan=False).encode('utf-8')


def _number_expansion(value):
    """Extra bytes when JSON.stringify writes an exponent in decimal notation."""
    if isinstance(value, dict):
        return sum(map(_number_expansion, value.values()))
    if isinstance(value, (list, tuple)):
        return sum(map(_number_expansion, value))
    if isinstance(value, float) and (1e-6 <= abs(value) < 1e-4 or 1e16 <= abs(value) < 1e21):
        number = repr(value)
        return len(format(Decimal(number), 'f')) - len(number)
    return 0


def fits(value):
    size = len(encode(value))
    return size <= MODEL_TOOL_TEXT_BYTES and size + _number_expansion(value) <= MODEL_TOOL_TEXT_BYTES


def digest(value):
    return sha256(encode(value)).hexdigest()


def binding(request):
    ctx = request['context']
    subject = None
    if ctx['role'] == 'worker':
        subject = ['worker', ctx['workerId']] if 'workerId' in ctx else ['run', ctx['runId']]
    return [ctx['projectId'], ctx['role'], subject, request.get('refinementScope')]


def position(tag, key, index, offset):
    return f'{tag}{index}_{offset}_' + digest([tag, key, index, offset])


def unpack(cursor, tag):
    match = _POSITION.fullmatch(cursor) if isinstance(cursor, str) else None
    if not match or match[1] != tag:
        raise InvalidPosition()
    return int(match[2]), int(match[3])


def check_position(cursor, tag, key, index, offset):
    if not compare_digest(position(tag, key, index, offset), cursor):
        raise InvalidPosition()


def _graph_revision(inventory, scope):
    """Bind even structure pages to the current *visible* fact versions."""
    allowed = set(scope['allowedFactIds']) if scope else None
    data = sha256()
    for path in sorted(inventory):
        if path.parts[:2] not in (('fact_graph', 'facts'), ('fact_graph', '_revoked')):
            continue
        if allowed is not None and path.stem not in allowed:
            continue
        data.update(encode(path.as_posix()))
        data.update(sha256(inventory[path]).digest())
    return data.hexdigest()


def _fragment_source(item, field):
    """Prefer readable original text. Use lossless JSON only for composite oversize records."""
    if isinstance(item, dict):
        for candidate in (field, 'statement', 'claim', 'evidence', 'text', 'markdown', 'reason'):
            if not isinstance(item.get(candidate), str) or not item[candidate]:
                continue
            rest = {k: v for k, v in item.items() if k != candidate}
            if len(encode(rest)) < MODEL_TOOL_TEXT_BYTES // 2:
                return candidate, item[candidate], rest
    return None, encode(item).decode('utf-8'), {}


def fragment_page(item, group, index, offset, make_page, *, field=None, record_id=None):
    """Measure the actual escaped text and all metadata, including the position."""
    field, text, rest = _fragment_source(item, field)
    if offset >= len(text):
        raise InvalidPosition()

    def build(end):
        fragment = {
            'group': group, 'index': index, 'field': field, 'encoding': 'text' if field else 'json',
            'start': offset, 'end': end, 'total': len(text), 'text': text[offset:end],
            'hasMore': end < len(text),
        }
        if record_id:
            fragment['id'] = record_id
        if offset == 0 and rest:
            fragment['fields'] = rest
        return make_page(fragment, end if end < len(text) else 0)

    # A final part has no continuation and may fit where a shorter one would not.
    end = min(len(text), offset + MODEL_TOOL_TEXT_BYTES)
    page = build(end)
    if fits(page):
        return page
    lo, hi = offset, end
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if fits(build(mid)):
            lo = mid
        else:
            hi = mid
    if lo == offset:
        raise ValueError('the reading envelope leaves no space for the record')
    return build(lo)


def _rows(op, result):
    fixed = {k: v for k, v in result.items() if k not in GROUPS[op]}
    rows = []
    if op == 'fact_closure':
        del fixed['closure']
    for group in GROUPS[op]:
        if group == 'results_by_kind':
            for kind, bucket in result[group].items():
                rows.extend((kind, i, item) for i, item in enumerate(bucket['results']))
        elif group in ('entry', 'anchor'):
            rows.append((group, 0, result[group]))
        else:
            rows.extend((group, i, item) for i, item in enumerate(result[group]))
    return fixed, rows


def paginate(request, result, inventory):
    op = request['operation']
    args = request['arguments']
    cursor = args.get('cursor')
    graph = _graph_revision(inventory, request.get('refinementScope')) if op in GRAPH else None
    if op in ('fact_graph_map', 'fact_closure', 'graph_neighbors'):
        result = {**result, 'version': graph}
    if cursor is None and fits(result):
        return result

    query = {**DEFAULTS.get(op, {}), **{k: v for k, v in args.items() if k != 'cursor' and v is not None}}
    selected = result['results'] if op == 'fact_pruned_search' and args.get('fact_id') else result
    version = digest([graph, selected])
    key = digest([binding(request), op, query, version])
    fixed, rows = _rows(op, result)
    first = offset = 0
    if cursor is not None:
        first, offset = unpack(cursor, 'p')
        check_position(cursor, 'p', key, first, offset)
    if first >= len(rows):
        raise InvalidPosition()

    def build(end, continuation=0, fragment=None):
        more = end < len(rows)
        out = {
            **fixed, 'complete': False, 'version': graph or version, 'hasMore': more,
            'nextCursor': position('p', key, end, continuation) if more else None,
        }
        if 'truncated' in out:
            out['truncated'] = True
        if op == 'gm_search':
            out['results_by_kind'] = {kind: {'count': 0, 'results': []} for kind in result['results_by_kind']}
        else:
            for group in GROUPS[op]:
                if group == 'anchor':
                    out[group] = {k: v for k, v in result[group].items() if k != 'node'}
                elif group != 'entry':
                    out[group] = []
        if fragment is not None:
            out['fragment'] = fragment
        else:
            for group, _, item in rows[first:end]:
                if op == 'gm_search':
                    bucket = out['results_by_kind'][group]
                    bucket['results'].append(item)
                    bucket['count'] += 1
                elif group in ('entry', 'anchor'):
                    out[group] = item
                else:
                    out[group].append(item)
        if op == 'fact_closure':
            out['closure'] = [item['fact_id'] for item in out['nodes']]
            if fragment and fragment['start'] == 0:
                out['closure'].append(fragment['id'])
        if 'returned' in out:
            out['returned'] = len(out[GROUPS[op][0]])
        return out

    if not offset and fits(build(first + 1)):
        lo, hi = first + 1, first + 2
        while hi <= len(rows) and fits(build(hi)):
            lo, hi = hi, first + 2 * (hi - first)
        hi = min(hi, len(rows) + 1)
        while lo + 1 < hi:
            mid = (lo + hi) // 2
            if fits(build(mid)):
                lo = mid
            else:
                hi = mid
        return build(lo)

    group, index, item = rows[first]
    if group == 'anchor':
        item = item['node']
    record_id = item.get('fact_id') or item.get('id') or item.get('subgoalId')
    if op == 'gm_get':
        record_id = args['id']
    return fragment_page(
        item, group, index, offset,
        lambda part, rest: build(first if rest else first + 1, rest, part),
        record_id=record_id,
    )
