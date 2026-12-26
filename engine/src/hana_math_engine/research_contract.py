"""Shared input limits, verification reports and JSON representation for research and dashboard reads."""
from __future__ import annotations

import json
import re

MAX_JSON = 1 << 20
MAX_TEXT = 256 << 10
MAX_SMALL_TEXT = 4096
MAX_ITEMS = 128
MAX_TREE_FILES = 4096
MAX_TREE_BYTES = 64 << 20
FID = re.compile(r'[0-9a-f]{16}')
VERIFICATION_REASONS = ('incorrect', 'incomplete', 'unresolved')


class Rejected(Exception):
    def __init__(self, code, message, diagnostic=None, details=None):
        super().__init__(message)
        self.code = code
        self.diagnostic = diagnostic
        self.details = details


def require(ok, code='invalid_request', message='invalid request', *, diagnostic=None):
    if not ok:
        raise Rejected(code, message, diagnostic)


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(',', ':'), allow_nan=False).encode('utf-8')


def text(value, maximum=MAX_TEXT, nonempty=False):
    require(isinstance(value, str) and len(value.encode('utf-8')) <= maximum
            and '\x00' not in value and (not nonempty or bool(value.strip())),
            message='invalid text')


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def fields(value, allowed, required=()):
    require(isinstance(value, dict) and set(required) <= value.keys()
            and value.keys() <= set(allowed), message='missing or unexpected fields')


def report(value):
    fields(value, {'verification_report', 'verdict', 'repair_hints'},
           {'verification_report', 'verdict', 'repair_hints'})
    body = value['verification_report']
    fields(body, {'summary', 'critical_errors', 'gaps'}, {'summary', 'critical_errors', 'gaps'})
    text(body['summary'])
    for key in ('critical_errors', 'gaps'):
        require(isinstance(body[key], list), message='report issues must be lists')
        for issue in body[key]:
            fields(issue, {'location', 'issue', 'reason'}, {'location', 'issue'})
            text(issue['location'], MAX_SMALL_TEXT, True)
            text(issue['issue'], nonempty=True)
            require('reason' not in issue or issue['reason'] in VERIFICATION_REASONS,
                    'invalid_report', 'invalid verification issue reason')
    text(value['repair_hints'])
    issues = bool(body['critical_errors'] or body['gaps'])
    require((value['verdict'] == 'correct' and not issues and not value['repair_hints'].strip())
            or (value['verdict'] == 'wrong' and issues and bool(value['repair_hints'].strip())),
            'invalid_report', 'verdict/report contradiction')
