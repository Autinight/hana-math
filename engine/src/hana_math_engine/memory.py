"""Phase 1 context and memory read/search primitives for Hana Math.

Keeps vendored ``danus.core`` untouched while providing:
- Fixed BM25 tokenization (value-only text extraction without JSON key noise,
  supporting English/ASCII identifiers, LaTeX commands, Unicode math/Greek
  symbols, and CJK unigrams + bigrams).
- Channel tiering: ``verification`` is completely excluded from model-facing
  global memory reads/searches; ``master_guidance`` and ``elaboration`` expose
  only their latest entry in search/recent views (historical versions stay on
  disk for dashboard/audit).
- Two-stage global memory reading: ``gm_search`` and ``gm_recent`` return
  compact previews without ``evidence``; ``gm_get`` fetches a single full entry
  by 16-hex ID under the strict 32 KiB model tool text budget.
- Paginated + searchable worker-private ``local_memory`` and bounded ``wrong``
  verification feedback note formatting.
"""
from __future__ import annotations

from collections import Counter
import json
import math
from pathlib import Path
import re
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from hana_math_engine.core.factgraph import parse_frontmatter, statement_of
from hana_math_engine.core.schema import GLOBAL_KINDS
from . import read_pages as _pages

MODEL_GLOBAL_KINDS: Tuple[str, ...] = tuple(
    kind for kind in GLOBAL_KINDS if kind not in ('verification', 'plan')
)
MODEL_GLOBAL_KIND_SET = frozenset(MODEL_GLOBAL_KINDS)
OVERWRITE_GLOBAL_KINDS = frozenset(('master_guidance', 'elaboration'))

MODEL_TOOL_TEXT_BYTES = _pages.MODEL_TOOL_TEXT_BYTES
CLAIM_PREVIEW_BYTES = 300
LINKS_PREVIEW_BYTES = 1024
DEFAULT_GM_SEARCH_LIMIT = 10
DEFAULT_GM_RECENT_LIMIT = 20
MAX_GM_RECENT_LIMIT = 50
DEFAULT_LOCAL_READ_LIMIT = 20
MAX_LOCAL_READ_LIMIT = 100
DEFAULT_LOCAL_SEARCH_LIMIT = 10
MAX_LOCAL_SEARCH_LIMIT = 50
LOCAL_WRONG_NOTE_MAX_BYTES = 8192

_LATEX_SHORT_COLLISIONS = frozenset((
    'in', 'to', 'or', 'if', 'at', 'by', 'on', 'of', 'as', 'is', 'no', 'so', 'do',
    'le', 'ge', 'ne', 'lt', 'gt', 'eq',
))
_TOKEN_SCAN_RE = re.compile(
    r'\\[A-Za-z]+'
    r'|[A-Za-z0-9_]+'
    r'|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+'
    r'|[\u0370-\u03ff\u1f00-\u1fff\u2100-\u214f\u2190-\u21ff\u2200-\u22ff\u27c0-\u27ef\u2980-\u29ff\u2a00-\u2aff]'
)
_CJK_FIRST_RE = re.compile(r'[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]')
_PUBLIC_ENTRY_FIELDS = (
    'id', 'kind', 'author', 'timestamp_utc', 'claim', 'evidence',
    'verifiable', 'status', 'fact_id', 'links', 'glossary',
)
_COMPACT_LINK_KEYS = ('source_id', 'subgoal', 'predecessors', 'fact_ids')


def _canonical_bytes(value: Any) -> int:
    return len(_pages.encode(value))


def truncate_utf8(text: str, max_bytes: int, *, ellipsis: str = '...') -> str:
    if not isinstance(text, str):
        return ''
    raw = text.encode('utf-8')
    if len(raw) <= max_bytes:
        return text
    suffix = ellipsis.encode('utf-8')
    budget = max(0, max_bytes - len(suffix))
    clipped = raw[:budget].decode('utf-8', errors='ignore')
    return clipped + ellipsis if budget > 0 else raw[:max_bytes].decode('utf-8', errors='ignore')


def tokenize(text: str) -> List[str]:
    """Tokenize math prose, English/ASCII identifiers, LaTeX commands,
    Unicode math/Greek symbols, and CJK text (unigrams + bigrams)."""
    if not isinstance(text, str) or not text:
        return []
    tokens: List[str] = []
    for match in _TOKEN_SCAN_RE.finditer(text):
        tok = match.group(0)
        first = tok[0]
        if first == '\\':
            low = tok.lower()
            tokens.append(low)
            bare = low[1:]
            if bare and bare not in _LATEX_SHORT_COLLISIONS:
                tokens.append(bare)
        elif first.isascii():
            tokens.append(tok.lower())
        elif _CJK_FIRST_RE.match(first):
            # Unigrams support single-character recall; bigrams boost phrase precision.
            for ch in tok:
                tokens.append(ch)
            for idx in range(len(tok) - 1):
                tokens.append(tok[idx:idx + 2])
        else:
            # Preserve exact Unicode math/Greek symbol (e.g. Γ vs γ, ℝ, ≤, ∞).
            tokens.append(tok)
    return tokens


def bm25_scores(
    query: str,
    documents: List[List[str]],
    *,
    k1: float = 1.5,
    b: float = 0.75,
) -> List[float]:
    query_tokens = tokenize(query)
    if not query_tokens or not documents:
        return [0.0 for _ in documents]

    query_term_counts = Counter(query_tokens)
    document_frequencies: Counter = Counter()
    document_term_counts = [Counter(doc) for doc in documents]
    document_lengths = [len(doc) for doc in documents]
    avg_doc_length = sum(document_lengths) / len(document_lengths) if document_lengths else 0.0
    total_documents = len(documents)

    for doc in documents:
        for token in set(doc):
            document_frequencies[token] += 1

    scores: List[float] = []
    for doc_counts, doc_length in zip(document_term_counts, document_lengths):
        score = 0.0
        norm = k1 * (1.0 - b + b * (doc_length / avg_doc_length)) if avg_doc_length > 0 else k1
        for token, query_tf in query_term_counts.items():
            tf = doc_counts.get(token, 0)
            if tf <= 0:
                continue
            df = document_frequencies.get(token, 0)
            idf = math.log(1.0 + ((total_documents - df + 0.5) / (df + 0.5)))
            score += query_tf * idf * (tf * (k1 + 1.0)) / (tf + norm)
        scores.append(score)
    return scores


def bm25_rank(query: str, ids: List[str], document: Callable[[str], str]) -> List[str]:
    """Rank matching IDs, preserving the caller's order for equal scores."""
    scores = bm25_scores(query, [tokenize(document(key)) for key in ids])
    ranked = sorted(zip(ids, scores), key=lambda pair: -pair[1])
    return [key for key, score in ranked if score > 0]


def _collect_string_values(value: Any, out: List[str], *, skip_top_keys: frozenset[str] = frozenset(), depth: int = 0) -> None:
    if depth > 6:
        return
    if isinstance(value, str):
        if value:
            out.append(value)
    elif isinstance(value, dict):
        for k, v in value.items():
            if depth == 0 and k in skip_top_keys:
                continue
            _collect_string_values(v, out, depth=depth + 1)
    elif isinstance(value, list):
        for item in value:
            _collect_string_values(item, out, depth=depth + 1)


def extract_gm_text(entry: Dict[str, Any]) -> str:
    """Extract only semantic values from a global-memory entry (no JSON key noise)."""
    parts: List[str] = []
    for key in ('claim', 'evidence', 'author', 'id', 'fact_id'):
        val = entry.get(key)
        if isinstance(val, str) and val:
            parts.append(val)
    gloss = entry.get('glossary')
    if isinstance(gloss, dict):
        for sym, defn in gloss.items():
            if isinstance(sym, str) and sym:
                parts.append(sym)
            if isinstance(defn, str) and defn:
                parts.append(defn)
    links = entry.get('links')
    if isinstance(links, dict):
        _collect_string_values(links, parts)
    return '\n'.join(parts)


def extract_local_text(record: Dict[str, Any]) -> str:
    """Extract only semantic values from a local-memory note record (no JSON key noise)."""
    parts: List[str] = []
    _collect_string_values(record, parts, skip_top_keys=frozenset(('requestId',)))
    return '\n'.join(parts)


def extract_fact_text(fid: str, raw_markdown: str) -> str:
    """Extract semantic text from a canonical fact markdown file without frontmatter key noise."""
    parts: List[str] = [fid]
    meta = parse_frontmatter(raw_markdown)
    gloss = meta.get('glossary_introduces')
    if isinstance(gloss, dict):
        for sym, defn in gloss.items():
            if isinstance(sym, str) and sym:
                parts.append(sym)
            if isinstance(defn, str) and defn:
                parts.append(defn)
    refs = meta.get('external_refs')
    if isinstance(refs, list):
        _collect_string_values(refs, parts)
    # Body after closing '---'
    body = raw_markdown
    if raw_markdown.startswith('---\n'):
        close = raw_markdown.find('\n---\n', 4)
        if close >= 0:
            body = raw_markdown[close + 5:]
    # Strip canonical section headings so queries for "statement"/"proof" don't match every fact.
    cleaned_lines = [
        line for line in body.splitlines()
        if line.strip() not in ('## statement', '## proof', '## intuition')
    ]
    body_text = '\n'.join(cleaned_lines).strip()
    if body_text:
        parts.append(body_text)
    return '\n'.join(parts)


def _compact_links(links: Any) -> Dict[str, Any]:
    if not isinstance(links, dict) or not links:
        return {}
    if _canonical_bytes(links) <= LINKS_PREVIEW_BYTES:
        return links
    narrow = {k: links[k] for k in _COMPACT_LINK_KEYS if k in links}
    if narrow and _canonical_bytes(narrow) <= LINKS_PREVIEW_BYTES:
        return narrow
    return {'_truncated': True}


def summarize_gm_entry(entry: Dict[str, Any]) -> Dict[str, Any]:
    """Build the compact two-stage directory summary for a global-memory entry (never includes evidence)."""
    claim = entry.get('claim')
    claim_str = claim if isinstance(claim, str) else ''
    return {
        'id': entry.get('id') if isinstance(entry.get('id'), str) else '',
        'kind': entry.get('kind') if isinstance(entry.get('kind'), str) else '',
        'author': entry.get('author') if isinstance(entry.get('author'), str) else '',
        'timestamp_utc': entry.get('timestamp_utc') if isinstance(entry.get('timestamp_utc'), str) else '',
        'status': entry.get('status') if isinstance(entry.get('status'), str) else '',
        'fact_id': entry.get('fact_id') if isinstance(entry.get('fact_id'), str) else None,
        'links': _compact_links(entry.get('links')),
        'claim_preview': truncate_utf8(claim_str.strip(), CLAIM_PREVIEW_BYTES),
    }


def normalize_gm_full_entry(entry: Dict[str, Any]) -> Dict[str, Any]:
    """Return the clean full-entry fields for gm_get."""
    return {
        'id': entry.get('id') if isinstance(entry.get('id'), str) else '',
        'kind': entry.get('kind') if isinstance(entry.get('kind'), str) else '',
        'author': entry.get('author') if isinstance(entry.get('author'), str) else '',
        'timestamp_utc': entry.get('timestamp_utc') if isinstance(entry.get('timestamp_utc'), str) else '',
        'claim': entry.get('claim') if isinstance(entry.get('claim'), str) else '',
        'evidence': entry.get('evidence') if isinstance(entry.get('evidence'), str) else '',
        'verifiable': bool(entry.get('verifiable', False)),
        'status': entry.get('status') if isinstance(entry.get('status'), str) else '',
        'fact_id': entry.get('fact_id') if isinstance(entry.get('fact_id'), str) else None,
        'links': entry.get('links') if isinstance(entry.get('links'), dict) else {},
        'glossary': entry.get('glossary') if isinstance(entry.get('glossary'), dict) else {},
    }


def _read_jsonl_dicts(
    root: Path,
    relative: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> List[Dict[str, Any]]:
    if inventory is not None:
        raw = inventory.get(relative)
        if not raw:
            return []
        text = raw.decode('utf-8')
    else:
        path = root / relative
        if not path.exists():
            return []
        raw = read_file_bytes(path) if read_file_bytes is not None else path.read_bytes()
        text = raw.decode('utf-8')
    out: List[Dict[str, Any]] = []
    for line in text.split('\n'):
        stripped = line.strip(' \t\r')
        if not stripped:
            continue
        try:
            obj = json.loads(stripped)
        except json.JSONDecodeError:
            raise ValueError('cannot read a damaged shared memory record') from None
        if not isinstance(obj, dict):
            raise ValueError('cannot read a damaged shared memory record')
        out.append(obj)
    return out


def _latest_status_map(
    root: Path,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Dict[str, Any]]:
    latest: Dict[str, Dict[str, Any]] = {}
    for rec in _read_jsonl_dicts(
        root, Path('global_memory') / '_status.jsonl',
        inventory=inventory, read_file_bytes=read_file_bytes,
    ):
        entry_id = rec.get('id')
        if isinstance(entry_id, str) and entry_id:
            latest[entry_id] = rec
    return latest


def _fold_status(entry: Dict[str, Any], latest: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    st = latest.get(entry.get('id', ''))
    if not st:
        return entry
    return {
        **entry,
        'status': st.get('status', entry.get('status')),
        'fact_id': st.get('fact_id') or entry.get('fact_id'),
    }


def _channel_entries(
    root: Path,
    kind: str,
    latest_status: Dict[str, Dict[str, Any]],
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
    latest_only: bool = False,
) -> List[Dict[str, Any]]:
    entries = _read_jsonl_dicts(
        root, Path('global_memory') / f'{kind}.jsonl',
        inventory=inventory, read_file_bytes=read_file_bytes,
    )
    if latest_only and entries:
        entries = [entries[-1]]
    return [_fold_status(e, latest_status) for e in entries]


def gm_entry_exists(
    root: Path,
    entry_id: str,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> bool:
    """Return True iff entry_id exists in any non-verification global-memory channel."""
    for kind in MODEL_GLOBAL_KINDS:
        for entry in _read_jsonl_dicts(
            root, Path('global_memory') / f'{kind}.jsonl',
            inventory=inventory, read_file_bytes=read_file_bytes,
        ):
            if entry.get('id') == entry_id:
                return True
    return False


def entry_subgoal_id(entry: Dict[str, Any]) -> Optional[str]:
    links = entry.get('links')
    if not isinstance(links, dict):
        return None
    val = links.get('subgoal')
    return val if isinstance(val, str) and val else None


def is_entry_folded_by_subgoal(
    entry: Dict[str, Any],
    kind: str,
    closed_subgoals: Optional[Iterable[str]],
) -> bool:
    if not closed_subgoals or kind in OVERWRITE_GLOBAL_KINDS:
        return False
    sg_id = entry_subgoal_id(entry)
    return sg_id is not None and sg_id in closed_subgoals


def gm_search(
    root: Path,
    query: str,
    *,
    kinds: Optional[List[str]] = None,
    limit_per_kind: int = DEFAULT_GM_SEARCH_LIMIT,
    include_verified: bool = False,
    include_folded: bool = False,
    closed_subgoals: Optional[Iterable[str]] = None,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Two-stage BM25 search over model-visible global memory (never includes verification;
    only the latest entry of master_guidance / elaboration enters the pool; folds entries
    attached to solved/abandoned subgoals unless include_folded=True; returns compact summaries)."""
    chosen_kinds = list(dict.fromkeys(kinds)) if kinds else list(MODEL_GLOBAL_KINDS)
    closed_set = frozenset(closed_subgoals) if closed_subgoals else frozenset()
    latest_status = _latest_status_map(root, inventory=inventory, read_file_bytes=read_file_bytes)
    results_by_kind: Dict[str, Dict[str, Any]] = {}
    for kind in chosen_kinds:
        if kind not in MODEL_GLOBAL_KIND_SET:
            continue
        entries = _channel_entries(
            root, kind, latest_status,
            inventory=inventory, read_file_bytes=read_file_bytes,
            latest_only=(kind in OVERWRITE_GLOBAL_KINDS),
        )
        if not include_verified:
            entries = [e for e in entries if e.get('status') != 'verified']
        if not include_folded and closed_set:
            entries = [e for e in entries if not is_entry_folded_by_subgoal(e, kind, closed_set)]
        docs = [tokenize(extract_gm_text(e)) for e in entries]
        scores = bm25_scores(query, docs)
        indexed = list(enumerate(zip(entries, scores)))
        indexed.sort(key=lambda item: (-item[1][1], -item[0]))
        ranked: List[Dict[str, Any]] = []
        for _, (entry, score) in indexed:
            if score <= 0:
                break
            ranked.append({'score': score, 'entry': summarize_gm_entry(entry)})
            if len(ranked) >= limit_per_kind:
                break
        results_by_kind[kind] = {'count': len(ranked), 'results': ranked}

    result: Dict[str, Any] = {'query': query, 'results_by_kind': results_by_kind}
    return result


def gm_recent(
    root: Path,
    *,
    limit: int = DEFAULT_GM_RECENT_LIMIT,
    kinds: Optional[List[str]] = None,
    author: Optional[str] = None,
    subgoal: Optional[str] = None,
    before_id: Optional[str] = None,
    include_verified: bool = False,
    include_folded: bool = False,
    closed_subgoals: Optional[Iterable[str]] = None,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Dict[str, Any]:
    """Chronological descending (newest-first) summary listing of model-visible global memory."""
    chosen_kinds = list(dict.fromkeys(kinds)) if kinds else list(MODEL_GLOBAL_KINDS)
    closed_set = frozenset(closed_subgoals) if closed_subgoals else frozenset()
    latest_status = _latest_status_map(root, inventory=inventory, read_file_bytes=read_file_bytes)

    all_visible: List[Tuple[str, int, Dict[str, Any]]] = []
    filtered: List[Tuple[str, int, Dict[str, Any]]] = []
    seq = 0
    for kind in MODEL_GLOBAL_KINDS:
        entries = _channel_entries(
            root, kind, latest_status,
            inventory=inventory, read_file_bytes=read_file_bytes,
            latest_only=(kind in OVERWRITE_GLOBAL_KINDS),
        )
        for entry in entries:
            ts = entry.get('timestamp_utc') if isinstance(entry.get('timestamp_utc'), str) else ''
            item = (ts, seq, entry)
            seq += 1
            all_visible.append(item)
            if kind not in chosen_kinds:
                continue
            if not include_verified and entry.get('status') == 'verified':
                continue
            if not include_folded and is_entry_folded_by_subgoal(entry, kind, closed_set):
                continue
            if author is not None and entry.get('author') != author:
                continue
            if subgoal is not None:
                links = entry.get('links')
                if not isinstance(links, dict) or links.get('subgoal') != subgoal:
                    continue
            filtered.append(item)

    filtered.sort(key=lambda item: (item[0], item[1]), reverse=True)
    total = len(filtered)

    if before_id is not None:
        anchor_idx = next((i for i, (_, _, e) in enumerate(filtered) if e.get('id') == before_id), None)
        if anchor_idx is not None:
            window = filtered[anchor_idx + 1:]
        else:
            # Fall back to timestamp anchor if before_id exists in another channel/filter.
            anchor = next(((ts, e.get('id', '')) for ts, _, e in all_visible if e.get('id') == before_id), None)
            if anchor is None:
                window = []
            else:
                window = [item for item in filtered if (item[0], item[2].get('id', '')) < anchor]
    else:
        window = filtered

    page_items = window[:limit]
    summaries = [summarize_gm_entry(entry) for _, _, entry in page_items]
    has_more = len(window) > len(summaries)

    def build() -> Dict[str, Any]:
        return {
            'entries': summaries,
            'total': total,
            'returned': len(summaries),
            'has_more': has_more,
            'next_before_id': summaries[-1]['id'] if has_more and summaries else None,
        }

    result = build()
    while len(summaries) > 1 and _canonical_bytes(result) > MODEL_TOOL_TEXT_BYTES:
        summaries.pop()
        has_more = True
        result = build()
    return result


def gm_get(
    root: Path,
    entry_id: str,
    *,
    inventory: Optional[Dict[Path, bytes]] = None,
    read_file_bytes: Optional[Callable[[Path], bytes]] = None,
) -> Optional[Dict[str, Any]]:
    """Fetch one full non-verification global-memory entry by 16-hex ID, or None if absent."""
    latest_status = _latest_status_map(root, inventory=inventory, read_file_bytes=read_file_bytes)
    for kind in MODEL_GLOBAL_KINDS:
        entries = _read_jsonl_dicts(
            root, Path('global_memory') / f'{kind}.jsonl',
            inventory=inventory, read_file_bytes=read_file_bytes,
        )
        for entry in reversed(entries):
            if entry.get('id') == entry_id:
                folded = _fold_status(entry, latest_status)
                return {'entry': normalize_gm_full_entry(folded)}
    return None


def fact_search(
    fids: List[str],
    raws: List[str],
    query: str,
    *,
    limit: int = 10,
) -> Dict[str, Any]:
    """BM25 search over canonical fact files using the fixed tokenizer (no frontmatter key noise)."""
    if not fids:
        return {'query': query, 'results': []}
    docs = [tokenize(extract_fact_text(fid, raw)) for fid, raw in zip(fids, raws)]
    scores = bm25_scores(query, docs)
    indexed = list(enumerate(zip(fids, raws, scores)))
    indexed.sort(key=lambda item: (-item[1][2], item[0]))
    ranked: List[Dict[str, Any]] = []
    for _, (fid, raw, score) in indexed:
        if score <= 0:
            break
        ranked.append({'fact_id': fid, 'score': score, 'statement': statement_of(raw)})
        if len(ranked) >= limit:
            break
    return {'query': query, 'results': ranked}


def _note_key(note, subject):
    # Physical append order plus original timestamp and record survive later appends.
    return _pages.digest([subject, note])


def paginate_local_notes(
    notes: List[Dict[str, Any]],
    *,
    limit: int = DEFAULT_LOCAL_READ_LIMIT,
    offset: int = 0,
    cursor: Optional[str] = None,
    subject=None,
) -> Dict[str, Any]:
    """Browse newest windows in chronological order, or resume one specific note."""
    valid = [note for note in notes if isinstance(note, dict) and isinstance(note.get('record'), dict)]
    total = len(valid)
    end = max(0, total - offset)
    start = max(0, end - limit)
    part = 0
    if cursor is not None:
        start, part = _pages.unpack(cursor, 'n')
        if start >= total:
            raise _pages.InvalidPosition()
        _pages.check_position(cursor, 'n', _note_key(valid[start], subject), start, part)
        end = start + 1
        offset = total - end

    def batch(entries, returned):
        older = offset + returned < total
        return {
            'entries': entries, 'total': total, 'offset': offset, 'limit': limit,
            'returned': returned, 'has_more': older,
            **({'nextOffset': offset + returned} if older else {}),
        }

    if not part:
        window = [note['record'] for note in valid[start:end]]
        while window:
            result = batch(window, len(window))
            if _pages.fits(result):
                return result
            window.pop(0)
        if end == 0:
            return batch([], 0)

    index = end - 1
    note = valid[index]
    key = _note_key(note, subject)

    def segment(fragment, rest):
        return {
            **batch([], 1), 'fragment': fragment, 'version': key, 'complete': False,
            'hasMore': bool(rest), 'nextCursor': _pages.position('n', key, index, rest) if rest else None,
        }
    return _pages.fragment_page(note['record'], 'entries', index, part, segment, field='text')


def _match_span(text, query):
    for term in (query, *tokenize(query)):
        match = re.search(re.escape(term), text, re.ASCII | re.IGNORECASE)
        if match:
            return match.span()
    raise ValueError('positive search score without a matching term')


def search_local_notes(
    notes: List[Dict[str, Any]],
    query: str,
    *,
    limit: int = DEFAULT_LOCAL_SEARCH_LIMIT,
    subject=None,
) -> Dict[str, Any]:
    """Search this Worker's notes. Excerpts always point to the beginning of the record."""
    valid = [note for note in notes if isinstance(note, dict) and isinstance(note.get('record'), dict)]
    texts = [extract_local_text(note['record']) for note in valid]
    scores = bm25_scores(query, [tokenize(text) for text in texts])
    hits = sorted((i for i, score in enumerate(scores) if score > 0), key=lambda i: (-scores[i], -i))[:limit]
    ranked = []
    for i in hits:
        note = valid[i]
        ranked.append({
            'score': scores[i], 'timestamp_utc': note.get('timestamp_utc') or '',
            'entry': note['record'],
        })

    result = {'query': query, 'count': len(ranked), 'results': ranked}
    if _pages.fits(result):
        return result

    excerpts = []
    for i, row in zip(hits, ranked):
        excerpt = {
            'score': row['score'], 'timestamp_utc': row['timestamp_utc'], 'excerptOnly': True,
            'startCursor': _pages.position('n', _note_key(valid[i], subject), i, 0),
        }
        excerpts.append((texts[i], _match_span(texts[i], query), excerpt, _canonical_bytes(row)))

    longest = max(end - start for _, (start, end), _, _ in excerpts)

    def window(budget):
        context = max(0, budget - longest)
        entries = []
        for row, (text, (start, end), excerpt, size) in zip(ranked, excerpts):
            width = min(budget, end - start) + context
            left = max(0, min(start - context // 2, len(text) - width))
            part = {**excerpt, 'matchExcerpt': text[left:left + width]}
            entries.append(part if _canonical_bytes(part) < size else row)
        return {**result, 'results': entries}

    lo, hi = 0, longest + min(MODEL_TOOL_TEXT_BYTES, max(len(texts[i]) for i in hits))
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if _pages.fits(window(mid)):
            lo = mid
        else:
            hi = mid - 1
    if not lo:
        raise ValueError('search results exceed this page. Choose a smaller limit')
    return window(lo)


def build_wrong_verification_note(
    request: Dict[str, Any],
    result: Dict[str, Any],
) -> Dict[str, Any]:
    """Build a bounded private local-memory note for a rejected (verdict='wrong') fact_submit."""
    args = request['arguments']
    ctx = request['context']
    report = result.get('verification_report') if isinstance(result.get('verification_report'), dict) else {}
    lines: List[str] = ['[fact_submit rejected: wrong]']
    if any(item.get('reason') == 'unresolved' for key in ('critical_errors', 'gaps')
           for item in report.get(key, []) if isinstance(item, dict)):
        lines.append('An unresolved issue means insufficient review evidence, not a refutation. Check sources or seek review.')
    stmt = args.get('statement', '')
    if isinstance(stmt, str) and stmt.strip():
        lines.append('Statement: ' + truncate_utf8(stmt.strip(), 600))
    source_id = args.get('source_id')
    if isinstance(source_id, str) and source_id.strip():
        lines.append('Source ID: ' + truncate_utf8(source_id.strip(), 128))
    summary = report.get('summary')
    if isinstance(summary, str) and summary.strip():
        lines.append('Summary: ' + summary)
    issue_lines: List[str] = []
    for kind_label, key in (('critical', 'critical_errors'), ('gap', 'gaps')):
        items = report.get(key)
        if isinstance(items, list):
            for item in items:
                if isinstance(item, dict):
                    loc = str(item.get('location', ''))
                    msg = str(item.get('issue', ''))
                    reason = f" [{item['reason']}]" if item.get('reason') else ''
                    issue_lines.append(f'- [{kind_label}]{reason} {loc}: {msg}')
    if issue_lines:
        lines.append('Issues:\n' + '\n'.join(issue_lines))
    hints = result.get('repair_hints')
    if isinstance(hints, str) and hints.strip():
        lines.append('Repair hints: ' + hints)
    note_text = '\n'.join(lines)
    if len(note_text.encode()) > LOCAL_WRONG_NOTE_MAX_BYTES:
        notice = '\nThis note is incomplete. Consult the review for this submission before using it.'
        note_text = truncate_utf8(note_text, LOCAL_WRONG_NOTE_MAX_BYTES - len(notice.encode())) + notice
    return {
        'requestId': request['requestId'],
        'author': ctx['author'],
        'kind': 'verification_wrong',
        'text': note_text,
    }
