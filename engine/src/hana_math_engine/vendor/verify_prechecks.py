"""Hana Math adaptation: check for missing input, not mathematical sufficiency."""

from __future__ import annotations

from typing import Optional, Tuple
from unicodedata import category

_PLACEHOLDERS = {'todo', 'fixme', 'tbd', 'to be done'}


def _is_padding(char: str) -> bool:
    # Keep letters, numbers and symbols (even a lone ⊤), except Markdown/TeX wrappers.
    return char in '`~>$' or category(char)[0] not in 'LNS'


def _body(text: str) -> str:
    """Ignore outer decoration only; inline and fenced formulas are still input."""
    start, end = 0, len(text)
    while start < end and _is_padding(text[start]):
        start += 1
    while start < end and _is_padding(text[end - 1]):
        end -= 1
    return text[start:end]


def run_prechecks(statement: str, proof: str) -> Optional[Tuple[int, str]]:
    """Return (status, detail) on input error, or None to proceed to verification."""
    for field, text in (('statement', statement), ('proof', proof)):
        body = _body(text)
        if not body:
            return 400, f'vacuous {field}: no content provided.'
        if body.casefold() in _PLACEHOLDERS:
            return 400, f'vacuous {field}: replace the placeholder with actual content.'
    return None
