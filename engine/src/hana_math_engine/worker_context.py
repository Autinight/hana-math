"""Targeted read-only projections of canonical worker context, under the project lock."""
import json
from pathlib import Path
import re

from hana_math_engine.core import glossary as notation

from .research import AUTHOR, FID, MAX_SMALL_TEXT, MAX_TEXT, Rejected, fields, matches, read_bytes, require, safe_path

_GUIDANCE = Path('global_memory/master_guidance.jsonl')
_GLOSSARY = Path('fact_graph/glossary.json')
_GLOBAL = Path(notation.__file__).with_name(notation._GLOBAL_RESOURCE)
_GUIDANCE_FIELDS = ('id', 'kind', 'timestamp_utc', 'author', 'claim', 'evidence')
# Match the registered schema's ECMA whitespace and count Unicode code points.
_WHITESPACE = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
_CONTROLS = re.compile(r'[\x00-\x1f\x7f]')


def validate_selection(args):
    section = args.get('section')
    if section == 'guidance':
        fields(args, {'section'}, {'section'})
    elif section == 'glossary':
        fields(args, {'section', 'symbol'}, {'section', 'symbol'})
        symbol = args['symbol']
        require(type(symbol) is str and len(symbol) <= 128 and symbol.strip(_WHITESPACE)
                and not _CONTROLS.search(symbol), message='invalid glossary symbol')
    else:
        raise Rejected('invalid_request', 'unknown worker context section')


def _decode(raw, message):
    def unique(pairs):
        value = dict(pairs)
        if len(value) != len(pairs):
            raise ValueError('duplicate key')
        return value

    def reject_constant(_):
        raise ValueError('invalid JSON constant')

    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_constant=reject_constant)
    except (ValueError, RecursionError):
        raise Rejected('invalid_worker_context', message) from None


def _text(value, limit, nonblank=True):
    if type(value) is not str or '\0' in value or (nonblank and not value.strip(_WHITESPACE)):
        return False
    try:
        return len(value.encode('utf-8')) <= limit
    except UnicodeError:
        return False


def _optional(path):
    try:
        return read_bytes(path)
    except FileNotFoundError:
        # A missing optional file is not the same as a damaged shared layout.
        safe_path(path.parent, directory=True)
        return None


def _latest_guidance(root):
    raw = _optional(root / _GUIDANCE)
    if raw is None or raw == b'':
        return None
    # Appended records are LF/CRLF-delimited. Only the last record is relevant;
    # historical corruption cannot block it, and corrupt current data cannot
    # cause us to silently deliver outdated instructions.
    tail = raw.removesuffix(b'\n').rpartition(b'\n')[2]
    message = 'invalid latest master guidance entry'
    row = _decode(tail, message)
    require(type(row) is dict and row.get('kind') == 'master_guidance'
            and matches(FID, row.get('id')) and matches(AUTHOR, row.get('author'))
            and _text(row.get('timestamp_utc'), MAX_SMALL_TEXT)
            and _text(row.get('claim'), MAX_TEXT) and _text(row.get('evidence'), MAX_TEXT, False),
            'invalid_worker_context', message)
    return {key: row[key] for key in _GUIDANCE_FIELDS}


def _project_definition(root, symbol):
    raw = _optional(root / _GLOSSARY)
    if raw is None:
        return None
    message = 'invalid project glossary'
    table = _decode(raw, message)
    require(type(table) is dict and all(_text(key, MAX_SMALL_TEXT) and _text(value, MAX_SMALL_TEXT)
            for key, value in table.items()), 'invalid_worker_context', message)
    return table.get(symbol)


def _global_definition(symbol):
    # The upstream convenience loader treats corrupt/unavailable data as {};
    # use its resource and alias expansion, but guard the stored shape first.
    message = 'invalid packaged global glossary'
    table = _decode(read_bytes(_GLOBAL), message)
    require(type(table) is dict and type(table.get('version')) is int and table['version'] == 1
            and type(table.get('terms')) is dict and table['terms'], 'invalid_worker_context', message)
    seen = set()
    for key, row in table['terms'].items():
        require(type(row) is dict and _text(row.get('definition'), MAX_SMALL_TEXT)
                and type(row.get('aliases')) is list, 'invalid_worker_context', message)
        for term in [key, *row['aliases']]:
            require(_text(term, MAX_SMALL_TEXT) and term not in seen, 'invalid_worker_context', message)
            seen.add(term)
    return notation.flatten(table).get(symbol)


def read_worker_context(root, args):
    section = args['section']
    if section == 'guidance':
        return {'section': section, 'entry': _latest_guidance(root)}
    symbol = args['symbol']
    return {'section': section, 'symbol': symbol, 'project': _project_definition(root, symbol),
            'global': _global_definition(symbol)}
