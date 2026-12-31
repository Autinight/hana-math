"""fact graph — project-shared, verified, content-addressed DAG.

One human/agent-readable markdown file per fact: YAML frontmatter (fact_id /
problem_id / author / predecessors / glossary_introduces) + a markdown body
(## statement / ## proof / optional ## intuition). Plus the project glossary, a
revocation log, and a ``_revoked/`` archive. See DATA_MODEL.md §3.

Pure data-structure I/O. *Whether* a claim deserves to be a fact is the
verifier's call (the gate lives in ``fact submit``, which calls ``add`` only on
accept). ``add`` keeps the project glossary up to date and exposes a glossary
coverage check so the graph stays readable.
"""

from __future__ import annotations

import json
import re
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from . import bm25
from . import glossary as _glossary
from ._util import append_jsonl, utc_now
from .schema import Fact, clean_external_refs, compute_fact_id

_PRED_RE = re.compile(r"^predecessors:\s*\[(.*)\]\s*$")
_GLOSS_LINE_RE = re.compile(r"^\s{2}([^:]+):\s*(.*)$")


_SECTION = re.compile(r"^[ \t]*## (statement|proof|intuition)[ \t]*\r?$", re.I | re.M)


def fact_sections(text: str) -> Dict[str, str]:
    """Read exact reserved fields, retaining every other heading and interior byte."""
    body = text
    exact = False
    if text.startswith('---'):
        fence = re.match(r'^---\r?\n.*?^---(?:\r?\n|$)', text, re.M | re.S)
        if not fence:
            raise ValueError('missing fact frontmatter delimiter')
        # Objective proof records own exactly one newline after each heading,
        # two between sections and one at EOF. The rest belongs to the author.
        exact = '\nproof_id: ' in fence[0]
        body = text[fence.end():]
    marks = list(_SECTION.finditer(body))
    names = [m[1].lower() for m in marks]
    if names not in (['statement', 'proof'], ['statement', 'proof', 'intuition']) or body[:marks[0].start()].strip():
        raise ValueError('missing, duplicate or ambiguous fact section: statement, proof, intuition')
    result = {'intuition': ''}
    for i, name in enumerate(names):
        end = marks[i+1].start() if i+1 < len(marks) else len(body)
        value = body[marks[i].end():end]
        if exact:
            ending = '\n\n' if i + 1 < len(marks) else '\n'
            if not value.startswith('\n') or not value.endswith(ending):
                raise ValueError('invalid proof section framing')
            result[name] = value[1:-len(ending)]
        else:
            result[name] = value.strip()
        if name != 'intuition' and not result[name].strip():
            raise ValueError(f'empty fact {name}')
    return result


def statement_of(text: str) -> str:
    return fact_sections(text)['statement']


def serialize_fact(fact: Fact) -> str:
    """Render a Fact to its readable markdown-with-frontmatter form."""
    lines = [
        "---",
        f"fact_id: {fact.fact_id}",
        f"problem_id: {fact.problem_id}",
        f"author: {fact.author}",
        f"predecessors: [{', '.join(fact.predecessors)}]",
    ]
    if fact.glossary_introduces:
        lines.append("glossary_introduces:")
        for k in sorted(fact.glossary_introduces):
            lines.append(f"  {k}: {fact.glossary_introduces[k]}")
    else:
        lines.append("glossary_introduces: {}")
    # external_refs: a JSON flow-array on one line (valid YAML, trivially parsed).
    # Always emitted (`[]` when empty), like glossary_introduces.
    lines.append("external_refs: " + json.dumps(fact.external_refs, ensure_ascii=False))
    lines += ["---", "", "## statement", fact.statement.strip(),
              "", "## proof", fact.proof.strip()]
    if fact.intuition.strip():
        lines += ["", "## intuition", fact.intuition.strip()]
    lines.append("")
    return "\n".join(lines)


def parse_frontmatter(text: str) -> Dict[str, object]:
    """Extract ``predecessors`` (list), ``glossary_introduces`` (dict), and
    ``external_refs`` (list of dicts) from a fact's frontmatter. ``external_refs``
    defaults to ``[]`` for facts written before the field existed."""
    preds: List[str] = []
    gloss: Dict[str, str] = {}
    refs: List[Dict[str, object]] = []
    in_gloss = False
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if i > 0 and line.strip() == "---":
            break
        m = _PRED_RE.match(line.strip())
        if m:
            preds = [x.strip() for x in m.group(1).split(",") if x.strip()]
            in_gloss = False
            continue
        if line.strip().startswith("glossary_introduces:"):
            in_gloss = "{}" not in line
            continue
        if line.strip().startswith("external_refs:"):
            in_gloss = False
            payload = line.strip()[len("external_refs:"):].strip()
            try:
                refs = json.loads(payload) if payload else []
            except json.JSONDecodeError:
                refs = []
            continue
        if in_gloss:
            gm = _GLOSS_LINE_RE.match(line)
            if gm:
                gloss[gm.group(1).strip()] = gm.group(2).strip()
            else:
                in_gloss = False
    return {"predecessors": preds, "glossary_introduces": gloss, "external_refs": refs}


class FactGraph:
    """Rooted at the project directory; the only correctness source."""

    def __init__(self, root: Path) -> None:
        self.dir = Path(root) / "fact_graph"
        self.facts_dir = self.dir / "facts"
        self.revoked_dir = self.dir / "_revoked"
        self.pruned_dir = self.dir / "_pruned"
        self.glossary_path = self.dir / "glossary.json"
        self.revocation_log = self.dir / "revocation_log.jsonl"
        self.prune_log = self.dir / "prune_log.jsonl"

    def _path(self, fact_id: str) -> Path:
        return self.facts_dir / f"{fact_id}.md"

    def is_revoked(self, fact_id: str) -> bool:
        return (self.revoked_dir / f"{fact_id}.md").exists()

    def _revoked_ancestor(self, fact_ids: Sequence[str]) -> Optional[str]:
        """Return the first revoked fact ID reachable from ``fact_ids`` (inclusive)."""
        visited: set[str] = set()
        stack: List[str] = [fid for fid in fact_ids if isinstance(fid, str) and fid]
        while stack:
            fid = stack.pop()
            if fid in visited:
                continue
            visited.add(fid)
            if self.is_revoked(fid):
                return fid
            path = self._path(fid)
            if not path.exists():
                path = self.pruned_dir / f"{fid}.md"
            if path.exists():
                preds = parse_frontmatter(path.read_text(encoding="utf-8")).get("predecessors") or []
                for pred in preds:
                    if isinstance(pred, str) and pred and pred not in visited:
                        stack.append(pred)
        return None

    # ------------------------------------------------------------------ write
    def add(
        self,
        *,
        problem_id: str,
        author: str,
        statement: str,
        proof: str,
        predecessors: Optional[List[str]] = None,
        glossary_introduces: Optional[Dict[str, str]] = None,
        intuition: str = "",
        external_refs: Optional[List[Dict[str, object]]] = None,
    ) -> str:
        """Write a verified fact; return its content-addressed fact_id.

        Refuses a revoked predecessor (cascade integrity). Idempotent: identical
        content -> identical id -> identical file. Merges the fact's introduced
        symbols into the project glossary. ``external_refs`` is structured
        bibliography for cited external results; it does NOT affect the fact_id
        (mutable metadata — see ``compute_fact_id``).
        """
        predecessors = [p for p in (predecessors or []) if p]
        glossary_introduces = glossary_introduces or {}
        external_refs = clean_external_refs(external_refs)
        revoked_pred = self._revoked_ancestor(predecessors)
        if revoked_pred is not None:
            raise ValueError(f"predecessor_revoked: {revoked_pred}")
        fact_id = compute_fact_id(
            problem_id=problem_id,
            predecessors=predecessors,
            glossary_introduces=glossary_introduces,
            statement=statement,
            proof=proof,
        )
        if self.is_revoked(fact_id):
            raise ValueError(f"fact_revoked: {fact_id}")
        fact = Fact(
            fact_id=fact_id, problem_id=problem_id, author=author,
            predecessors=predecessors, statement=statement, proof=proof,
            glossary_introduces=glossary_introduces, intuition=intuition,
            external_refs=external_refs,
        )
        raw = serialize_fact(fact)
        sections = fact_sections(raw)
        if any(sections[k] != getattr(fact, k).strip() for k in sections):
            raise ValueError('reserved fact heading inside mathematical text')
        self.facts_dir.mkdir(parents=True, exist_ok=True)
        # The research reader checks canonical UTF-8 bytes, including LF on Windows.
        self._path(fact_id).write_text(raw, encoding="utf-8", newline="\n")
        self._merge_glossary(glossary_introduces)
        return fact_id

    def _merge_glossary(self, new: Dict[str, str]) -> None:
        if not new:
            return
        cur = self.glossary()
        cur.update({str(k): str(v) for k, v in new.items()})
        self.glossary_path.parent.mkdir(parents=True, exist_ok=True)
        self.glossary_path.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")

    # ------------------------------------------------------------------- read
    def exists(self, fact_id: str) -> bool:
        return self._path(fact_id).exists() and not self.is_revoked(fact_id)

    def list(self) -> List[str]:
        if not self.facts_dir.exists():
            return []
        return sorted(p.stem for p in self.facts_dir.glob("*.md") if not self.is_revoked(p.stem))

    def get_raw(self, fact_id: str) -> Optional[str]:
        """The fact's markdown (agents read markdown directly)."""
        if self.is_revoked(fact_id):
            return None
        p = self._path(fact_id)
        return p.read_text(encoding="utf-8") if p.exists() else None

    def glossary(self) -> Dict[str, str]:
        """The accumulated project glossary (symbol -> definition)."""
        if self.glossary_path.exists():
            try:
                data = json.loads(self.glossary_path.read_text(encoding="utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as err:
                raise OSError(f"corrupt glossary.json: {err}") from err
            if not isinstance(data, dict):
                raise OSError("corrupt glossary.json: expected JSON object")
            return data
        return {}

    def search(self, query: str, limit: int = 10) -> List[Dict[str, object]]:
        """BM25 over the fact bodies (statement + proof + intuition + glossary),
        the derived fact index rebuilt **on demand** from ``facts/*.md`` — no
        persisted board, so no double-write drift (DATA_MODEL.md §3). Returns the
        top matches as ``{fact_id, score, statement}`` for novelty checks ("does a
        fact like this already exist?") and citation lookup ("which verified facts
        bear on my subgoal?"). The fact graph stays the single source of truth;
        this is just a read view over it."""
        fids = self.list()
        if not fids:
            return []
        raws = [self.get_raw(fid) or "" for fid in fids]
        docs = [bm25.tokenize(r) for r in raws]
        scores = bm25.bm25_scores(query, docs)
        ranked: List[Dict[str, object]] = []
        for fid, raw, score in sorted(zip(fids, raws, scores), key=lambda t: -t[2]):
            if score <= 0:
                break
            ranked.append({"fact_id": fid, "score": score, "statement": statement_of(raw)})
            if len(ranked) >= limit:
                break
        return ranked

    def predecessors(self, fact_id: str) -> List[str]:
        raw = self.get_raw(fact_id) or ""
        return parse_frontmatter(raw)["predecessors"]  # type: ignore[return-value]

    def external_refs(self, fact_id: str) -> List[Dict[str, object]]:
        """The fact's structured external bibliography (``[]`` if none / absent)."""
        raw = self.get_raw(fact_id) or ""
        return parse_frontmatter(raw)["external_refs"]  # type: ignore[return-value]

    def set_external_refs(self, fact_id: str, external_refs: List[Dict[str, object]]) -> List[Dict[str, object]]:
        """Replace a fact's ``external_refs`` in place — the reference auditor's
        write path. Touches only this mutable frontmatter line; the body and the
        content-addressed ``fact_id`` are unchanged (refs are not hashed). Returns
        the normalized refs written. Raises if the fact does not exist."""
        p = self._path(fact_id)
        if not self.exists(fact_id):
            raise ValueError(f"unknown fact_id: {fact_id}")
        refs = clean_external_refs(external_refs)
        new_line = ("external_refs: " + json.dumps(refs, ensure_ascii=False)).encode("utf-8")
        # Preserve every byte outside the edited line, including mixed body newlines.
        lines = p.read_bytes().splitlines(keepends=True)
        if not lines or lines[0].strip() != b"---":
            raise ValueError(f"malformed fact file (no frontmatter open): {fact_id}")
        close = next((i for i in range(1, len(lines)) if lines[i].strip() == b"---"), None)
        if close is None:
            raise ValueError(f"malformed fact file (no frontmatter close): {fact_id}")
        idx = next((i for i in range(1, close) if lines[i].startswith(b"external_refs:")), None)
        # Legacy files inherit the line ending immediately before the closing fence.
        source = lines[idx if idx is not None else close - 1]
        ending = source[len(source.rstrip(b"\r\n")):]
        if idx is not None:
            lines[idx] = new_line + ending
        else:
            lines.insert(close, new_line + ending)
        p.write_bytes(b"".join(lines))
        return refs

    def descendants(self, fact_id: str) -> List[str]:
        """All facts that (transitively) depend on ``fact_id``."""
        children: Dict[str, List[str]] = {}
        for fid in self.list():
            for pred in self.predecessors(fid):
                children.setdefault(pred, []).append(fid)
        out: List[str] = []
        seen = set()
        frontier = [fact_id]
        while frontier:
            cur = frontier.pop()
            for fid in children.get(cur, ()):
                if fid in seen:
                    continue
                out.append(fid)
                seen.add(fid)
                frontier.append(fid)
        return out

    # --------------------------------------------------------- glossary check
    def undefined_symbols(
        self,
        *,
        statement: str,
        proof: str,
        intuition: str = "",
        predecessors: Optional[List[str]] = None,
        glossary_introduces: Optional[Dict[str, str]] = None,
    ) -> List[str]:
        """Symbols used in the body but defined nowhere available: (this fact's
        glossary) ∪ (each predecessor's glossary) ∪ (the project glossary) ∪ (the
        repo-wide global glossary of universal notation). Used by `fact submit` to
        keep the graph readable (advisory)."""
        defined = _glossary.global_terms()  # universal notation, all projects
        defined |= set(self.glossary())
        defined |= set(glossary_introduces or {})
        for pid in (predecessors or []):
            raw = self.get_raw(pid)
            if raw:
                defined |= set(parse_frontmatter(raw)["glossary_introduces"])  # type: ignore[arg-type]
        return _glossary.undefined_symbols(
            statement=statement, proof=proof, intuition=intuition, defined=defined
        )

    # --------------------------------------------------------------- revoke
    def revoke(self, fact_id: str, reason: str) -> List[str]:
        """Cascade-revoke ``fact_id`` (active or pruned) and everything depending on it.
        Moves the files into ``_revoked/`` and logs each. Returns the revoked ids."""
        if not (self.exists(fact_id) or self.is_pruned(fact_id)):
            raise ValueError(f"unknown fact_id: {fact_id}")
        to_revoke = [fact_id] + self.descendants(fact_id)
        self.revoked_dir.mkdir(parents=True, exist_ok=True)
        for fid in to_revoke:
            src = self._path(fid)
            if not src.exists():
                pruned_src = self.pruned_dir / f"{fid}.md"
                if pruned_src.exists():
                    src = pruned_src
            if src.exists():
                shutil.move(str(src), str(self.revoked_dir / f"{fid}.md"))
            append_jsonl(
                self.revocation_log,
                {
                    "timestamp_utc": utc_now(),
                    "fact_id": fid,
                    "reason": reason,
                    "revoked_as_dependent_of": fid != fact_id and fact_id or None,
                },
            )
        return to_revoke

    # --------------------------------------------------------- prune / unprune
    def is_pruned(self, fact_id: str) -> bool:
        return (self.pruned_dir / f"{fact_id}.md").exists() and not self.is_revoked(fact_id) and not self.exists(fact_id)

    def list_pruned(self) -> List[str]:
        if not self.pruned_dir.exists():
            return []
        return sorted(
            p.stem for p in self.pruned_dir.glob("*.md")
            if not self.is_revoked(p.stem) and not self._path(p.stem).exists()
        )

    def prune(
        self,
        fact_ids: Sequence[str],
        reason: str,
        *,
        replaced_by: Sequence[str] = (),
        author: str = "",
    ) -> Dict[str, Any]:
        """Atomically fold leaf fact(s) or a closed dead-branch suffix out of the
        active Fact Graph into ``_pruned/``.

        Mathematically true facts are preserved in ``_pruned/`` (never treated as
        revoked errors). Refuses if any active fact outside ``fact_ids`` depends on
        any fact in ``fact_ids``.
        """
        ordered = list(dict.fromkeys(fact_ids))
        if not ordered:
            raise ValueError("empty_fact_ids: at least one fact_id is required")
        prune_set = set(ordered)
        for fid in ordered:
            if not self.exists(fid):
                raise ValueError(f"unknown_fact: {fid}")

        replacements = list(dict.fromkeys(replaced_by or ()))
        for rid in replacements:
            if rid in prune_set or not self.exists(rid):
                raise ValueError(f"invalid_replaced_by: {rid}")

        # Strict leaf / closed-suffix guard: no active fact outside prune_set may depend on prune_set.
        blocking: List[str] = []
        for other_id in self.list():
            if other_id in prune_set:
                continue
            raw = self.get_raw(other_id)
            if raw is None:
                continue
            meta = parse_frontmatter(raw)
            preds = meta.get("predecessors") or []
            if any(p in prune_set for p in preds):
                blocking.append(other_id)
        if blocking:
            raise ValueError(f"has_active_dependents: {', '.join(blocking[:16])}")

        self.pruned_dir.mkdir(parents=True, exist_ok=True)
        for fid in ordered:
            src = self._path(fid)
            dst = self.pruned_dir / f"{fid}.md"
            if src.exists():
                shutil.move(str(src), str(dst))
            append_jsonl(
                self.prune_log,
                {
                    "timestamp_utc": utc_now(),
                    "action": "prune",
                    "fact_id": fid,
                    "reason": reason,
                    "replaced_by": replacements,
                    "author": author,
                },
            )
        return {"pruned": ordered, "replaced_by": replacements}

    def unprune(
        self,
        fact_ids: Sequence[str],
        reason: str,
        *,
        author: str = "",
    ) -> Dict[str, Any]:
        """Atomically restore previously pruned fact(s) from ``_pruned/`` back
        into active ``facts/``. Refuses if any predecessor is revoked or missing
        from ``active ∪ fact_ids``."""
        ordered = list(dict.fromkeys(fact_ids))
        if not ordered:
            raise ValueError("empty_fact_ids: at least one fact_id is required")
        restore_set = set(ordered)
        parsed_meta: Dict[str, Dict[str, Any]] = {}
        for fid in ordered:
            if self.is_revoked(fid):
                raise ValueError(f"fact_revoked: {fid}")
            p = self.pruned_dir / f"{fid}.md"
            if self.exists(fid) or not p.exists():
                raise ValueError(f"not_pruned: {fid}")
            raw = p.read_text(encoding="utf-8")
            parsed_meta[fid] = parse_frontmatter(raw)

        for fid in ordered:
            preds = parsed_meta[fid].get("predecessors") or []
            for pid in preds:
                if self.is_revoked(pid):
                    raise ValueError(f"predecessor_revoked: {pid}")
                if not self.exists(pid) and pid not in restore_set:
                    raise ValueError(f"missing_predecessor: {pid}")
            revoked_anc = self._revoked_ancestor(preds)
            if revoked_anc is not None:
                raise ValueError(f"predecessor_revoked: {revoked_anc}")

        self.facts_dir.mkdir(parents=True, exist_ok=True)
        for fid in ordered:
            src = self.pruned_dir / f"{fid}.md"
            dst = self._path(fid)
            if src.exists():
                shutil.move(str(src), str(dst))
            gloss = parsed_meta[fid].get("glossary_introduces")
            if isinstance(gloss, dict) and gloss:
                self._merge_glossary(gloss)
            append_jsonl(
                self.prune_log,
                {
                    "timestamp_utc": utc_now(),
                    "action": "unprune",
                    "fact_id": fid,
                    "reason": reason,
                    "author": author,
                },
            )
        return {"unpruned": ordered}
