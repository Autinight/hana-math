"""Standalone memory, glossary and FactGraph behavior."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from hana_math_engine.core import FactGraph, GlobalMemory, LocalMemory, compute_fact_id, parse_frontmatter
from hana_math_engine.core import glossary as _glossary
from hana_math_engine.core import factgraph as _factgraph


def test_glossary_flatten_and_undefined():
    # nested {version, terms:{term:{definition, aliases}}} shape + flat shape
    nested = {"version": 1, "terms": {"S_M": {"definition": "a set", "aliases": ["SM"]}}}
    fl = _glossary.flatten(nested)
    assert fl["S_M"] == "a set" and fl["SM"] == "a set"  # alias inherits definition
    assert _glossary.flatten({"K_F": "canonical"}) == {"K_F": "canonical"}  # flat entry
    # undefined_symbols: a token whose base-form (sans arg list) is defined is OK.
    # "S_M(x)" is an interesting token; its base "S_M" is in `defined` -> not flagged.
    assert _glossary.undefined_symbols(
        statement="S_M(x) applied", proof="", defined={"S_M"}) == []
    # and if neither the token nor its base is defined, it IS flagged
    assert _glossary.undefined_symbols(
        statement="S_M(x) applied", proof="", defined=set()) == ["S_M(x)"]


def test_corrupt_project_glossary_is_not_overwritten():
    with tempfile.TemporaryDirectory() as d:
        fg = FactGraph(Path(d) / "proj")
        fg.glossary_path.parent.mkdir(parents=True, exist_ok=True)
        fg.glossary_path.write_text("{not json", encoding="utf-8")
        with unittest.TestCase().assertRaises(OSError):
            fg.add(problem_id="P", author="w", statement="A holds", proof="pf",
                   glossary_introduces={"A": "new definition"})
        assert fg.glossary_path.read_text(encoding="utf-8") == "{not json"


def test_updating_references_on_historical_and_malformed_facts():
    with tempfile.TemporaryDirectory() as d:
        fg = FactGraph(Path(d) / "proj")
        # a fact whose file has NO external_refs line (legacy) -> the line is inserted
        fid = compute_fact_id(problem_id="P", predecessors=[], glossary_introduces={},
                              statement="L holds", proof="pf L")
        fg.facts_dir.mkdir(parents=True, exist_ok=True)
        legacy = (f"---\r\nfact_id: {fid}\r\nproblem_id: P\r\nauthor: w\r\n"
                  "predecessors: []\r\nglossary_introduces: {}\r\n---\r\n\r\n"
                  "## statement\nL holds\r\n\n## proof\r\npf L").encode("utf-8")
        fg._path(fid).write_bytes(legacy)
        refs = [{"key": "K1", "title": "T1"}]
        assert fg.set_external_refs(fid, refs) == refs
        assert fg.external_refs(fid) == refs
        prefix, field, rest = fg._path(fid).read_bytes().partition(b"external_refs: ")
        assert field and prefix + rest.split(b"\r\n", 1)[1] == legacy

        # a malformed file (no frontmatter close) -> ValueError
        bad = compute_fact_id(problem_id="P", predecessors=[], glossary_introduces={},
                              statement="M", proof="p")
        fg._path(bad).write_text("---\nfact_id: x\nno close here\n", encoding="utf-8")
        try:
            fg.set_external_refs(bad, refs)
            assert False, "should raise on malformed frontmatter"
        except ValueError as e:
            assert "malformed" in str(e)


def test_nested_statement_headings_survive_projection():
    raw = "## statement\nA holds\n## Hypotheses\nand more\n\n## proof\nirrelevant\n"
    assert _factgraph.statement_of(raw) == "A holds\n## Hypotheses\nand more"


def test_local_memory():
    with tempfile.TemporaryDirectory() as d:
        lm = LocalMemory(Path(d) / "worker_high")
        lm.append("notes", {"thought": "try a Beatty-sequence decomposition"})
        lm.append("events", {"did": "searched arxiv for floor-sum bounds"})
        hits = lm.search("Beatty decomposition")
        assert hits["results_by_channel"]["notes"]["count"] == 1
        assert len(lm.read("events")) >= 2  # explicit event + auto breadcrumb


def test_global_memory():
    with tempfile.TemporaryDirectory() as d:
        gm = GlobalMemory(Path(d) / "project")

        # judgment (verifiable=false): no evidence required
        pid = gm.append("direction", claim="reduce to the q>=2 case", evidence="", author="worker_high")
        assert [e for e in gm.read("direction") if e["id"] == pid][0]["status"] == "open"

        # main-agent strategic guidance
        gm.append("master_guidance", claim="prioritize the symplectic-rank route",
                  evidence="pro: the rank obstruction is the crux", author="main_agent")

        # main-agent elaboration (judgment synthesis; verifiable=false, cited fact_ids in links)
        eid = gm.append("elaboration", claim="**Not solved.** Main blocker: rank obstruction",
                        evidence="## 0. Mathematical verdict\n**Not solved.** ...", author="main_agent",
                        links={"fact_ids": ["abc123"]})
        eentry = [e for e in gm.read("elaboration") if e["id"] == eid][0]
        assert eentry["status"] == "open" and eentry["links"]["fact_ids"] == ["abc123"]

        # verification trace (logged by fact_submit; verifiable=false, extra fields allowed)
        vid = gm.append("verification", claim="Lemma L fails for n=2", evidence="verdict: correct",
                        author="worker_xhigh", verdict="correct", fact_id="abc123")
        ventry = [e for e in gm.read("verification") if e["id"] == vid][0]
        assert ventry["verdict"] == "correct" and ventry["fact_id"] == "abc123"

        # verifiable kind with empty evidence is rejected
        try:
            gm.append("conclusion", claim="c", evidence="", author="w")
            assert False, "should require evidence"
        except ValueError:
            pass

        # a verifiable claim, then status transitions (agent-driven)
        gid = gm.append("counterexample", claim="Lemma L fails for n=2",
                        evidence="Take X=P^1; ... QED.", author="worker_xhigh")
        assert [e for e in gm.read("counterexample") if e["id"] == gid][0]["status"] == "unverified"
        gm.set_status(gid, "verified", fact_id="abc123")
        entry = [e for e in gm.read("counterexample") if e["id"] == gid][0]
        assert entry["status"] == "verified" and entry["fact_id"] == "abc123"


def test_factgraph():
    with tempfile.TemporaryDirectory() as d:
        fg = FactGraph(Path(d) / "proj2")
        base = fg.add(problem_id="P", author="P_high", statement="A holds", proof="proof of A",
                      glossary_introduces={"X": "a complex manifold"})
        child = fg.add(problem_id="P", author="P_high", statement="B from A", proof="uses A",
                       predecessors=[base])
        grand = fg.add(problem_id="P", author="P_high", statement="C from B", proof="uses B",
                       predecessors=[child])

        # content addressing: same content (incl. glossary) -> same id
        assert base == compute_fact_id(problem_id="P", predecessors=[],
                                       glossary_introduces={"X": "a complex manifold"},
                                       statement="A holds", proof="proof of A")
        assert fg.predecessors(child) == [base]
        assert set(fg.descendants(base)) == {child, grand}
        assert "## statement" in fg.get_raw(base) and "## proof" in fg.get_raw(base)

        # derived fact index: BM25 search over fact bodies, rebuilt on demand
        hits = fg.search("B from A")
        assert hits and hits[0]["fact_id"] == child
        assert hits[0]["statement"] == "B from A"          # snippet is the ## statement body
        assert all(h["score"] > 0 for h in hits)           # zero-score hits are dropped
        assert fg.search("nonexistent symplectic quark") == []

        # glossary: serialized in the node, merged into the project glossary, parsed back
        assert "X: a complex manifold" in fg.get_raw(base)
        assert fg.glossary().get("X") == "a complex manifold"
        assert parse_frontmatter(fg.get_raw(base))["glossary_introduces"] == {"X": "a complex manifold"}

        # coverage check: a symbol defined in a predecessor is OK; an undefined one is flagged
        assert fg.undefined_symbols(statement="K_F equals zero", proof="by X",
                                    predecessors=[base], glossary_introduces={}) == ["K_F"]
        assert fg.undefined_symbols(statement="X is nice", proof="X is a manifold",
                                    predecessors=[base]) == []
        # global glossary: universal notation counts as defined everywhere (no project def needed)
        assert fg.undefined_symbols(statement="let epsilon in R+", proof="Z+ is nonempty") == []

        # cascade revoke + predecessor-revoked refusal
        revoked = fg.revoke(base, reason="A was wrong")
        assert set(revoked) == {base, child, grand}
        assert not fg.exists(base) and not fg.exists(child) and not fg.exists(grand)
        try:
            fg.add(problem_id="P", author="P_high", statement="D from A", proof="uses A",
                   predecessors=[base])
            assert False, "should refuse revoked predecessor"
        except ValueError as e:
            assert "predecessor_revoked" in str(e)


def test_external_refs():
    with tempfile.TemporaryDirectory() as d:
        fg = FactGraph(Path(d) / "proj3")
        refs = [{"key": "HL26", "authors": ["Han", "Liu"], "title": "On X",
                 "arxiv": "2603.03817", "year": 2026, "cited_for": "Theorem 1.2"}]

        # 1) BACKWARD COMPAT (load-bearing): external_refs is NOT hashed, so adding
        #    refs does not change the fact_id, and the id equals the bare compute_fact_id.
        bare = compute_fact_id(problem_id="P", predecessors=[], glossary_introduces={},
                               statement="A holds", proof="proof of A")
        fid_a = fg.add(problem_id="P", author="w", statement="A holds", proof="proof of A",
                       external_refs=refs)
        assert fid_a == bare, "external_refs must not change the fact_id"

        # 2) refs round-trip through serialize/parse and the read helper
        assert fg.external_refs(fid_a) == refs
        assert parse_frontmatter(fg.get_raw(fid_a))["external_refs"] == refs
        assert "external_refs:" in fg.get_raw(fid_a)

        # 3) same content + no refs => SAME id (dedup); re-adding is idempotent
        fid_a2 = fg.add(problem_id="P", author="w", statement="A holds", proof="proof of A")
        assert fid_a2 == fid_a

        # 4) a fact written without refs reads back as [] (and old-format files too)
        fid_b = fg.add(problem_id="P", author="w", statement="B holds", proof="proof of B")
        assert fg.external_refs(fid_b) == []
        legacy = ("---\nfact_id: deadbeefdeadbeef\nproblem_id: P\nauthor: w\n"
                  "predecessors: []\nglossary_introduces: {}\n---\n\n## statement\nx\n\n## proof\ny\n")
        assert parse_frontmatter(legacy)["external_refs"] == []   # no field -> default []

        # 5) set_external_refs (the auditor's path): rewrites refs, preserves id + body
        path = fg._path(fid_b)
        before = path.read_bytes().replace(b"B holds\n", b"B holds\r\n").replace(b"## proof\n", b"## proof\r\n")
        path.write_bytes(before)
        body_before = path.read_bytes().split(b"\n---\n", 1)[1]
        assert b"B holds\r\n\n## proof\r\n" in body_before
        out = fg.set_external_refs(fid_b, refs)
        assert out == refs and fg.external_refs(fid_b) == refs
        assert fg.exists(fid_b)                                            # id/file unchanged
        assert path.read_bytes().split(b"\n---\n", 1)[1] == body_before


def load_tests(loader, tests, pattern):
    tests.addTests(unittest.FunctionTestCase(fn) for name, fn in globals().items() if name.startswith("test_"))
    return tests


if __name__ == "__main__":
    unittest.main()
