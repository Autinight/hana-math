"""Phase 0 (A1) tests: formal revocation takes precedence over active and pruned duplicates."""

from __future__ import annotations

import hashlib
import shutil
import tempfile
import unittest
import uuid
from pathlib import Path

from hana_math_engine import graph_nav, proof_artifact, research
from hana_math_engine.core import FactGraph


class RevocationPrecedenceTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="hana-math-phase0-a1-")
        self.addCleanup(tmp.cleanup)
        self.data_dir = Path(tmp.name).resolve()
        self.project_id = "project-phase0-a1"
        self.shared_root = self.data_dir / "context" / "projects" / self.project_id / "shared"
        (self.shared_root / "fact_graph" / "facts").mkdir(parents=True, exist_ok=True)
        (self.shared_root / "fact_graph" / "_revoked").mkdir(parents=True, exist_ok=True)
        (self.shared_root / "global_memory").mkdir(parents=True, exist_ok=True)
        self.fg = FactGraph(self.shared_root)

    def _call(
        self,
        operation: str,
        arguments: dict,
        *,
        role: str = "main",
        author: str = "saved-main",
        run_id: str = "run-phase0-1",
        verification: dict | None = None,
    ) -> dict:
        req = {
            "schemaVersion": 1,
            "requestId": str(uuid.uuid4()),
            "operation": operation,
            "context": {
                "projectId": self.project_id,
                "runId": run_id,
                "role": role,
                "author": author,
            },
            "arguments": arguments,
        }
        if verification is not None:
            req["verification"] = verification
        return research.dispatch(self.data_dir, req)

    def _add(self, statement: str, preds: list[str] | None = None) -> str:
        return self.fg.add(
            problem_id=self.project_id,
            author="worker-1",
            predecessors=preds or [],
            glossary_introduces={},
            external_refs=[],
            statement=statement,
            proof=f"Complete synthetic proof of: {statement}",
        )

    def _submit_via_dispatch(self, statement: str, preds: list[str] | None = None) -> dict:
        args = {
            "statement": statement,
            "proof": f"Complete synthetic proof of: {statement}",
            "predecessors": preds or [],
            "glossary_introduces": {},
            "intuition": "",
            "external_refs": [],
        }
        prep = self._call("prepare_submission", args, role="worker", author="worker-1")
        if not prep["ok"]:
            return prep
        verification = {
            "candidateDigest": prep["result"]["candidateDigest"],
            "predecessorDigests": prep["result"]["predecessorDigests"],
            "verifierSessionId": "verifier-phase0",
            "report": {
                "verdict": "correct",
                "repair_hints": "",
                "verification_report": {"summary": "Verified synthetic proof.", "critical_errors": [], "gaps": []},
            },
        }
        return self._call(
            "fact_submit",
            args,
            role="worker",
            author="worker-1",
            verification=verification,
        )

    def test_four_conflict_states_matrix(self) -> None:
        stmt_a = "Base Proposition A for A1 conflict matrix."
        a = self._add(stmt_a)
        extracted = self._call("proof_artifact_extract", {
            "rootFactIds": [a],
            "artifactKind": "independent_result",
            "targetStatement": stmt_a,
        })
        self.assertTrue(extracted["ok"], extracted)
        manifest = extracted["result"]["proofManifest"]
        original_hash = extracted["result"]["contentHash"]

        # 1. Pruned-only: historical proof stays valid, evidence succeeds as pruned, unprune works.
        self.assertTrue(self._call("fact_prune", {"fact_ids": [a], "reason": "fold A"})["ok"])
        self.assertTrue(self.fg.is_pruned(a))
        self.assertFalse(self.fg.exists(a))
        self.assertEqual(self.fg.list_pruned(), [a])
        v_pruned = proof_artifact.check_validity(
            self.shared_root,
            closure_fact_ids=manifest["closureFactIds"],
            fact_digests=manifest["factDigests"],
        )
        self.assertEqual(v_pruned["status"], "valid", v_pruned)
        ev_pruned = self._call("proof_fact_evidence", {"factId": a})
        self.assertTrue(ev_pruned["ok"], ev_pruned)
        self.assertIs(ev_pruned["result"]["pruned"], True)

        # 2. Revoked + pruned coexistence: resubmit identical A and formally revoke A.
        a_again = self._add(stmt_a)
        self.assertEqual(a_again, a)
        self.assertTrue(self._call("fact_revoke", {"fact_id": a, "reason": "A is false"})["ok"])
        pruned_file = self.shared_root / "fact_graph" / "_pruned" / f"{a}.md"
        revoked_file = self.shared_root / "fact_graph" / "_revoked" / f"{a}.md"
        self.assertTrue(pruned_file.exists(), "residual _pruned copy must be preserved, not deleted")
        self.assertTrue(revoked_file.exists())
        pruned_bytes_before = pruned_file.read_bytes()

        self.assertTrue(self.fg.is_revoked(a))
        self.assertFalse(self.fg.is_pruned(a))
        self.assertFalse(self.fg.exists(a))
        self.assertEqual(self.fg.list_pruned(), [])

        v_rev_pruned = proof_artifact.check_validity(
            self.shared_root,
            closure_fact_ids=manifest["closureFactIds"],
            fact_digests=manifest["factDigests"],
        )
        self.assertEqual(v_rev_pruned["status"], "invalid", v_rev_pruned)
        self.assertEqual(v_rev_pruned["revokedFactIds"], [a])
        self.assertEqual(v_rev_pruned["revocationReasons"].get(a), "A is false")

        ev_rev_pruned = self._call("proof_fact_evidence", {"factId": a})
        self.assertFalse(ev_rev_pruned["ok"])
        self.assertEqual(ev_rev_pruned["error"]["code"], "fact_revoked")

        unprune_rev = self._call("fact_unprune", {"fact_ids": [a], "reason": "attempt bypass"})
        self.assertFalse(unprune_rev["ok"])
        self.assertEqual(unprune_rev["error"]["code"], "fact_revoked")
        with self.assertRaisesRegex(ValueError, "fact_revoked"):
            self.fg.add(
                problem_id=self.project_id,
                author="worker-1",
                statement=stmt_a,
                proof=f"Complete synthetic proof of: {stmt_a}",
            )
        self.assertEqual(pruned_file.read_bytes(), pruned_bytes_before)

        # 3. Revoked + active coexistence: copy revoked file back into facts/ without touching _revoked/.
        active_file = self.shared_root / "fact_graph" / "facts" / f"{a}.md"
        shutil.copyfile(revoked_file, active_file)
        self.assertFalse(self.fg.exists(a))
        self.assertIsNone(self.fg.get_raw(a))
        self.assertNotIn(a, self.fg.list())

        v_rev_active = proof_artifact.check_validity(
            self.shared_root,
            closure_fact_ids=manifest["closureFactIds"],
            fact_digests=manifest["factDigests"],
        )
        self.assertEqual(v_rev_active["status"], "invalid", v_rev_active)
        self.assertEqual(v_rev_active["revokedFactIds"], [a])

        extract_rev_active = self._call("proof_artifact_extract", {
            "rootFactIds": [a],
            "artifactKind": "independent_result",
            "targetStatement": stmt_a,
        })
        self.assertFalse(extract_rev_active["ok"])
        self.assertEqual(extract_rev_active["error"]["code"], "fact_revoked")

        ev_rev_active = self._call("proof_fact_evidence", {"factId": a})
        self.assertFalse(ev_rev_active["ok"])
        self.assertEqual(ev_rev_active["error"]["code"], "fact_revoked")

        get_rev_active = self._call("fact_get", {"fact_id": a})
        self.assertFalse(get_rev_active["ok"])
        self.assertEqual(get_rev_active["error"]["code"], "revoked")

        # 4. Revoked-only (remove residual copies in test fixture only to check pure revoked state).
        active_file.unlink()
        pruned_file.unlink()
        v_rev_only = proof_artifact.check_validity(
            self.shared_root,
            closure_fact_ids=manifest["closureFactIds"],
            fact_digests=manifest["factDigests"],
        )
        self.assertEqual(v_rev_only["status"], "invalid", v_rev_only)
        self.assertEqual(v_rev_only["revokedFactIds"], [a])
        get_rev_only = self._call("fact_get", {"fact_id": a})
        self.assertFalse(get_rev_only["ok"])
        self.assertEqual(get_rev_only["error"]["code"], "revoked")
        self.assertEqual(extracted["result"]["contentHash"], original_hash)

    def test_indirect_dependencies_pruned_search_unprune_and_leftover_active_submission(self) -> None:
        stmt_a = "Indirect Root Lemma A."
        stmt_b = "Indirect Dependent Lemma B depending on A."
        a = self._add(stmt_a)
        b = self._add(stmt_b, [a])

        # Prune A and B together, resubmit identical A, then formally revoke A.
        self.assertTrue(self._call("fact_prune", {"fact_ids": [a, b], "reason": "prune chain"})["ok"])
        self.assertEqual(self._add(stmt_a), a)
        self.assertTrue(self._call("fact_revoke", {"fact_id": a, "reason": "A retracted"})["ok"])

        # fact_pruned_search must not mark A or B as restorable.
        search = self._call("fact_pruned_search", {"query": "", "limit": 20})
        self.assertTrue(search["ok"], search)
        by_id = {row["fact_id"]: row for row in search["result"]["results"]}
        if a in by_id:
            self.assertFalse(by_id[a]["restorable"], by_id[a])
        self.assertIn(b, by_id)
        self.assertFalse(by_id[b]["restorable"], by_id[b])
        self.assertIn(a, by_id[b]["blocked_predecessors"])

        # Neither batch unprune [a, b] nor sequential unprune(a) -> unprune(b) nor unprune([b]) may bypass revocation.
        batch_res = self._call("fact_unprune", {"fact_ids": [a, b], "reason": "batch bypass"})
        self.assertFalse(batch_res["ok"])
        self.assertEqual(batch_res["error"]["code"], "fact_revoked")
        self.assertFalse(self.fg.exists(a))
        self.assertFalse(self.fg.exists(b))

        first_a = self._call("fact_unprune", {"fact_ids": [a], "reason": "step 1"})
        self.assertFalse(first_a["ok"])
        self.assertEqual(first_a["error"]["code"], "fact_revoked")

        only_b = self._call("fact_unprune", {"fact_ids": [b], "reason": "step 2"})
        self.assertFalse(only_b["ok"])
        self.assertEqual(only_b["error"]["code"], "predecessor_revoked")

        # Fixture with leftover active copies: B in facts/ depending on revoked A (both with and without facts/A.md).
        shutil.copyfile(
            self.shared_root / "fact_graph" / "_pruned" / f"{b}.md",
            self.shared_root / "fact_graph" / "facts" / f"{b}.md",
        )
        shutil.copyfile(
            self.shared_root / "fact_graph" / "_revoked" / f"{a}.md",
            self.shared_root / "fact_graph" / "facts" / f"{a}.md",
        )

        # Cannot submit new Fact C depending on leftover active B via FactGraph.add or research.dispatch.
        stmt_c = "New Theorem C attempting to build on leftover B."
        with self.assertRaisesRegex(ValueError, "predecessor_revoked"):
            self._add(stmt_c, [b])

        prep_c = self._call("prepare_submission", {
            "statement": stmt_c,
            "proof": f"Complete synthetic proof of: {stmt_c}",
            "predecessors": [b],
            "glossary_introduces": {},
            "intuition": "",
            "external_refs": [],
        }, role="worker", author="worker-1")
        self.assertFalse(prep_c["ok"])
        self.assertEqual(prep_c["error"]["code"], "revoked")

        # Even if a caller forged/held a prior verification envelope, fact_submit must reject.
        b_sha = hashlib.sha256((self.shared_root / "fact_graph" / "facts" / f"{b}.md").read_bytes()).hexdigest()
        submit_args = {
            "statement": stmt_c,
            "proof": f"Complete synthetic proof of: {stmt_c}",
            "predecessors": [b],
            "glossary_introduces": {},
            "intuition": "",
            "external_refs": [],
        }
        ctx = {"projectId": self.project_id, "runId": "run-phase0-1", "role": "worker", "author": "worker-1"}
        cand_digest = hashlib.sha256(research.encoded({"context": ctx, "arguments": submit_args})).hexdigest()
        sub_c = self._call(
            "fact_submit",
            submit_args,
            role="worker",
            author="worker-1",
            verification={
                "candidateDigest": cand_digest,
                "predecessorDigests": {b: b_sha},
                "verifierSessionId": "verifier-phase0",
                "report": {
                    "verdict": "correct",
                    "repair_hints": "",
                    "verification_report": {"summary": "Stale verification.", "critical_errors": [], "gaps": []},
                },
            },
        )
        self.assertFalse(sub_c["ok"])
        self.assertEqual(sub_c["error"]["code"], "stale_verification")

        # Also check pruned D depending on leftover active B cannot be unpruned or marked restorable.
        d_raw = (
            "---\n"
            f"fact_id: {'d' * 16}\n"
            f"problem_id: {self.project_id}\n"
            "author: worker-1\n"
            f"predecessors: [{b}]\n"
            "glossary_introduces: {}\n"
            "external_refs: []\n"
            "---\n\n## statement\nPruned D depending on leftover B.\n\n## proof\nProof of D.\n"
        )
        (self.shared_root / "fact_graph" / "_pruned" / f"{'d' * 16}.md").write_text(d_raw, encoding="utf-8")
        search_with_d = self._call("fact_pruned_search", {"query": "", "limit": 20})
        self.assertTrue(search_with_d["ok"], search_with_d)
        by_id_d = {row["fact_id"]: row for row in search_with_d["result"]["results"]}
        self.assertFalse(by_id_d["d" * 16]["restorable"], by_id_d["d" * 16])
        self.assertIn(a, by_id_d["d" * 16]["blocked_predecessors"])
        unprune_d = self._call("fact_unprune", {"fact_ids": ["d" * 16], "reason": "try indirect D"})
        self.assertFalse(unprune_d["ok"])
        self.assertEqual(unprune_d["error"]["code"], "predecessor_revoked")

    def test_wave5a_dashboard_memory_and_factgraph_respect_revoked_precedence(self) -> None:
        a = self._add("Dashboard revoked precedence A.")
        keep = self._add("Dashboard active fact K.")
        p_only = self._add("Dashboard pruned-only fact P.")

        # Prune A and P, then re-add A and formally revoke A (leaving _revoked/A + _pruned/A).
        self.assertTrue(self._call("fact_prune", {"fact_ids": [a, p_only], "reason": "prune"})["ok"])
        self.assertEqual(self._add("Dashboard revoked precedence A."), a)
        self.assertTrue(self._call("fact_revoke", {"fact_id": a, "reason": "revoked A"})["ok"])

        # dashboard_memory overview & dashboard_factgraph pruned_count must exclude _revoked/A from pruned_facts / pruned_count.
        def call_control(op: str, arguments: dict) -> dict:
            return research.dispatch(
                self.data_dir,
                {
                    "schemaVersion": 1,
                    "requestId": str(uuid.uuid4()),
                    "operation": op,
                    "arguments": arguments,
                    "context": {
                        "projectId": self.project_id,
                        "runId": f"control-{uuid.uuid4()}",
                        "author": "main",
                        "role": "main",
                    },
                },
            )

        ov = call_control("dashboard_memory", {"view": "overview"})
        self.assertTrue(ov["ok"], ov)
        self.assertEqual(ov["result"]["data"]["facts"], 1)
        self.assertEqual(ov["result"]["data"].get("pruned_facts"), 1)

        fg_view = call_control("dashboard_factgraph", {})
        self.assertTrue(fg_view["ok"], fg_view)
        self.assertEqual(fg_view["result"]["graph"].get("pruned_count"), 1)

        # Residual active copy alongside _revoked/A must be shadowed in dashboard_memory overview, not crash or count as active.
        shutil.copyfile(
            self.shared_root / "fact_graph" / "_revoked" / f"{a}.md",
            self.shared_root / "fact_graph" / "facts" / f"{a}.md",
        )
        ov_coexist = call_control("dashboard_memory", {"view": "overview"})
        self.assertTrue(ov_coexist["ok"], ov_coexist)
        self.assertEqual(ov_coexist["result"]["data"]["facts"], 1)
        self.assertEqual(ov_coexist["result"]["data"].get("pruned_facts"), 1)

    def test_wave5b_direct_revoke_of_pruned_only_fact(self) -> None:
        a = self._add("Pruned-only revoke root A.")
        b = self._add("Pruned-only revoke dependent B.", preds=[a])
        self.assertTrue(self._call("fact_prune", {"fact_ids": [a, b], "reason": "fold dead branch"})["ok"])
        self.assertTrue(self.fg.is_pruned(a))
        self.assertTrue(self.fg.is_pruned(b))

        # Directly revoking a pruned-only fact succeeds without requiring unprune first.
        rev = self._call("fact_revoke", {"fact_id": a, "reason": "mathematical error found after pruning"})
        self.assertTrue(rev["ok"], rev)
        self.assertEqual(rev["result"]["revoked"], [a])
        self.assertTrue(self.fg.is_revoked(a))
        self.assertFalse(self.fg.is_pruned(a))
        self.assertTrue((self.shared_root / "fact_graph" / "_revoked" / f"{a}.md").exists())
        self.assertFalse((self.shared_root / "fact_graph" / "_pruned" / f"{a}.md").exists())

        # Dependent pruned fact B is now blocked from unpruning and marked non-restorable.
        unprune_b = self._call("fact_unprune", {"fact_ids": [b], "reason": "try restore B"})
        self.assertFalse(unprune_b["ok"])
        self.assertEqual(unprune_b["error"]["code"], "predecessor_revoked")
        search = self._call("fact_pruned_search", {"query": "", "limit": 20})
        self.assertTrue(search["ok"], search)
        by_id = {row["fact_id"]: row for row in search["result"]["results"]}
        self.assertNotIn(a, by_id)
        self.assertFalse(by_id[b]["restorable"])
        self.assertIn(a, by_id[b]["blocked_predecessors"])

    def test_wave5d_descendants_single_pass_reverse_index_matches_naive_order(self) -> None:
        # Build a branching DAG: root -> b1, b2; b1 -> c1; b1, b2 -> merge -> leaf
        root = self._add("DAG root.")
        b1 = self._add("Branch 1.", preds=[root])
        b2 = self._add("Branch 2.", preds=[root])
        c1 = self._add("Branch 1 child.", preds=[b1])
        merge = self._add("Merge node.", preds=[b1, b2])
        leaf = self._add("Leaf node.", preds=[merge])
        unrelated = self._add("Unrelated node.")

        # Reference O(N^2) order for exact parity check
        expected = []
        seen = set()
        frontier = [root]
        while frontier:
            cur = frontier.pop()
            for fid in self.fg.list():
                if fid in seen:
                    continue
                if cur in self.fg.predecessors(fid):
                    expected.append(fid)
                    seen.add(fid)
                    frontier.append(fid)

        calls = 0
        orig = self.fg.predecessors
        def counted(fid: str):
            nonlocal calls
            calls += 1
            return orig(fid)

        self.fg.predecessors = counted
        try:
            actual = self.fg.descendants(root)
        finally:
            self.fg.predecessors = orig

        self.assertEqual(actual, expected)
        self.assertEqual(set(actual), {b1, b2, c1, merge, leaf})
        self.assertNotIn(unrelated, actual)
        self.assertEqual(calls, len(self.fg.list()), "descendants must scan each active fact's predecessors exactly once")

    def test_rework_a1_extract_distinguishes_pruned_from_missing_and_revoked(self) -> None:
        stmt_a = "Base Axiom A for pruned extract feedback."
        stmt_b = "Derived Theorem B for pruned extract feedback."
        a = self._add(stmt_a)
        b = self._add(stmt_b, preds=[a])

        self.assertTrue(self._call("fact_prune", {"fact_ids": [a, b], "reason": "fold branch"})["ok"])

        # Pruned closure -> fact_pruned with ordered prunedFactIds and fact_unprune hint
        ext_pruned = self._call("proof_artifact_extract", {
            "rootFactIds": [b],
            "artifactKind": "independent_result",
            "targetStatement": stmt_b,
        })
        self.assertFalse(ext_pruned["ok"])
        self.assertEqual(ext_pruned["error"]["code"], "fact_pruned")
        self.assertEqual(ext_pruned["error"].get("details", {}).get("prunedFactIds"), [a, b])
        self.assertIn("fact_unprune", ext_pruned["error"]["message"])

        # Truly missing fact -> fact_missing, no prunedFactIds and no fact_unprune hint
        ext_missing = self._call("proof_artifact_extract", {
            "rootFactIds": ["deadbeefdeadbeef"],
            "artifactKind": "independent_result",
            "targetStatement": "Missing theorem.",
        })
        self.assertFalse(ext_missing["ok"])
        self.assertEqual(ext_missing["error"]["code"], "fact_missing")
        self.assertNotIn("details", ext_missing["error"])
        self.assertNotIn("fact_unprune", ext_missing["error"]["message"])

        # Revocation takes precedence over pruned
        self.assertTrue(self._call("fact_revoke", {"fact_id": a, "reason": "A refuted"})["ok"])
        ext_revoked = self._call("proof_artifact_extract", {
            "rootFactIds": [b],
            "artifactKind": "independent_result",
            "targetStatement": stmt_b,
        })
        self.assertFalse(ext_revoked["ok"])
        self.assertEqual(ext_revoked["error"]["code"], "fact_revoked")

    def test_rework_a1_resubmit_identical_fact_unifies_pruned_count_across_all_three_views(self) -> None:
        def read_counts() -> tuple[int, int, int, int, int]:
            search = self._call("fact_pruned_search", {"query": "", "limit": 20})
            self.assertTrue(search["ok"], search)
            fg_idx = self._call("dashboard_factgraph", {"mode": "index"}, run_id=f"control-{uuid.uuid4()}")
            self.assertTrue(fg_idx["ok"], fg_idx)
            fg_full = self._call("dashboard_factgraph", {}, run_id=f"control-{uuid.uuid4()}")
            self.assertTrue(fg_full["ok"], fg_full)
            mem = self._call("dashboard_memory", {"view": "overview"}, run_id=f"control-{uuid.uuid4()}")
            self.assertTrue(mem["ok"], mem)
            overview = mem["result"]["data"]
            return (
                search["result"]["total_pruned"],
                fg_idx["result"]["page"].get("pruned_count", 0),
                fg_full["result"]["graph"].get("pruned_count", 0),
                overview.get("pruned_facts", 0),
                overview["facts"],
            )

        # 0. Empty project: 0, 0, 0, 0 (0 active facts)
        self.assertEqual(read_counts(), (0, 0, 0, 0, 0))

        # 1. Submit 1 fact via normal entry: 0, 0, 0, 0 (1 active fact)
        stmt = "Unique Lemma for pruned count parity after identical resubmission."
        sub1 = self._submit_via_dispatch(stmt)
        self.assertTrue(sub1["ok"], sub1)
        fid = sub1["result"]["fact_id"]
        self.assertEqual(read_counts(), (0, 0, 0, 0, 1))

        # 2. Prune the fact: 1, 1, 1, 1 (0 active facts)
        pruned = self._call("fact_prune", {"fact_ids": [fid], "reason": "fold for test"})
        self.assertTrue(pruned["ok"], pruned)
        self.assertEqual(read_counts(), (1, 1, 1, 1, 0))

        # 3. Re-submit identical content: historical _pruned file stays on disk, only 1 active fact,
        #    and all views report 0 pruned (overview omits pruned_facts when 0).
        sub2 = self._submit_via_dispatch(stmt)
        self.assertTrue(sub2["ok"], sub2)
        self.assertEqual(sub2["result"]["fact_id"], fid)
        self.assertTrue((self.shared_root / "fact_graph" / "_pruned" / f"{fid}.md").exists())
        self.assertEqual(read_counts(), (0, 0, 0, 0, 1))
        mem_after = self._call("dashboard_memory", {"view": "overview"}, run_id=f"control-{uuid.uuid4()}")
        self.assertNotIn("pruned_facts", mem_after["result"]["data"])


if __name__ == "__main__":
    unittest.main()
