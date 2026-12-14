"""Tests for atomic Main fact_prune / fact_unprune, subgoal reconciliation, and Proof Artifact validity."""

from __future__ import annotations

import json
import tempfile
import unittest
import uuid
from pathlib import Path

from hana_math_engine import proof_artifact, research
from hana_math_engine.core import FactGraph


class FactPruneTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="hana-math-prune-")
        self.addCleanup(tmp.cleanup)
        self.data_dir = Path(tmp.name).resolve()
        self.project_id = "project-prune-test"
        self.shared_root = self.data_dir / "context" / "projects" / self.project_id / "shared"
        (self.shared_root / "fact_graph" / "facts").mkdir(parents=True, exist_ok=True)
        (self.shared_root / "fact_graph" / "_revoked").mkdir(parents=True, exist_ok=True)
        (self.shared_root / "global_memory").mkdir(parents=True, exist_ok=True)
        self.fg = FactGraph(self.shared_root)

    def _call(self, operation: str, arguments: dict, *, role: str = "main", author: str = "saved-main") -> dict:
        return research.dispatch(self.data_dir, {
            "schemaVersion": 1,
            "requestId": str(uuid.uuid4()),
            "operation": operation,
            "context": {
                "projectId": self.project_id,
                "runId": "run-prune-1",
                "role": role,
                "author": author,
            },
            "arguments": arguments,
        })

    def _add(self, statement: str, preds: list[str] | None = None, glossary: dict | None = None) -> str:
        return self.fg.add(
            problem_id=self.project_id,
            author="worker-1",
            predecessors=preds or [],
            glossary_introduces=glossary or {},
            external_refs=[],
            statement=statement,
            proof=f"Complete synthetic proof of: {statement}",
        )

    def test_leaf_and_closed_suffix_prune_unprune_and_artifact_validity(self) -> None:
        a = self._add("Foundational Axiom A for pruning tests.")
        b = self._add("Intermediate Heavy Lemma B depending on A.", [a])
        c_old = self._add("Old Theorem C depending on Heavy Lemma B.", [b])
        c_new = self._add("Shorter Direct Theorem C depending directly on A.", [a])

        # Extract a Proof Artifact over the original closure [a, b, c_old] BEFORE pruning
        extracted_res = self._call("proof_artifact_extract", {
            "rootFactIds": [c_old],
            "artifactKind": "independent_result",
            "targetStatement": "Old Theorem C depending on Heavy Lemma B.",
        })
        self.assertTrue(extracted_res["ok"], extracted_res)
        extracted = extracted_res["result"]

        # Trying to prune internal node B alone while C_old still depends on it MUST fail
        denied_internal = self._call("fact_prune", {"fact_ids": [b], "reason": "B is heavy"})
        self.assertFalse(denied_internal["ok"])
        self.assertEqual(denied_internal["error"]["code"], "has_active_dependents")
        self.assertTrue(self.fg.exists(b))

        # Worker role CANNOT call fact_prune
        denied_worker = self._call("fact_prune", {"fact_ids": [c_old], "reason": "worker try"}, role="worker", author="worker-1")
        self.assertFalse(denied_worker["ok"])

        # Atomically pruning the closed dead-branch suffix [b, c_old] succeeds in one call!
        pruned = self._call("fact_prune", {
            "fact_ids": [b, c_old],
            "reason": "Replaced by shorter direct proof c_new",
            "replaced_by": [c_new],
        })
        self.assertTrue(pruned["ok"], pruned)
        self.assertEqual(pruned["result"]["pruned"], [b, c_old])
        self.assertEqual(pruned["result"]["replaced_by"], [c_new])
        self.assertEqual(self.fg.list(), sorted([a, c_new]))
        self.assertEqual(self.fg.list_pruned(), sorted([b, c_old]))
        self.assertFalse((self.shared_root / "fact_graph" / "_revoked" / f"{b}.md").exists())

        # Historical Proof Artifact referencing pruned (still mathematically true!) facts remains VALID
        validity = proof_artifact.check_validity(
            self.shared_root,
            closure_fact_ids=extracted["proofManifest"]["closureFactIds"],
            fact_digests=extracted["proofManifest"]["factDigests"],
        )
        self.assertEqual(validity["status"], "valid", validity)

        # Unpruning C_old alone while B is still pruned MUST fail (missing_predecessor)
        bad_unprune = self._call("fact_unprune", {"fact_ids": [c_old], "reason": "missing pred"})
        self.assertFalse(bad_unprune["ok"])
        self.assertEqual(bad_unprune["error"]["code"], "missing_predecessor")

        # Unpruning [b, c_old] together restores both cleanly!
        restored = self._call("fact_unprune", {"fact_ids": [b, c_old], "reason": "Reusing lemma B"})
        self.assertTrue(restored["ok"], restored)
        self.assertEqual(self.fg.list(), sorted([a, b, c_old, c_new]))
        self.assertEqual(self.fg.list_pruned(), [])

        # Revoking A after re-pruning [b, c_old] blocks unpruning B with predecessor_revoked
        self.assertTrue(self._call("fact_prune", {"fact_ids": [b, c_old], "reason": "prune again"})["ok"])
        self.assertTrue(self._call("fact_revoke", {"fact_id": a, "reason": "A was wrong"})["ok"])
        rev_unprune = self._call("fact_unprune", {"fact_ids": [b], "reason": "should fail"})
        self.assertFalse(rev_unprune["ok"])
        self.assertEqual(rev_unprune["error"]["code"], "predecessor_revoked")

    def test_subgoal_migration_and_folding_on_fact_prune(self) -> None:
        a = self._add("Base Lemma A for subgoal pruning tests.")
        old_l = self._add("Old Lemma L to be subsumed.", [a])
        dead_l = self._add("Dead-end Lemma D not needed.", [a])
        new_l = self._add("Superior Lemma L* subsuming old L.", [a])

        sg_old = self._call("subgoal_create", {"title": "Prove old L", "dependsOnFactIds": [a]})["result"]["subgoal"]["subgoalId"]
        self._call("subgoal_solve", {"subgoalId": sg_old, "factIds": [old_l]})
        sg_down = self._call("subgoal_create", {"title": "Downstream depending on old L", "dependsOnFactIds": [old_l]})["result"]["subgoal"]["subgoalId"]

        sg_dead = self._call("subgoal_create", {"title": "Dead-end exploration", "dependsOnFactIds": [a]})["result"]["subgoal"]["subgoalId"]
        self._call("subgoal_solve", {"subgoalId": sg_dead, "factIds": [dead_l]})

        # 1. Subsumption prune with replaced_by migrates both solvedFactIds and dependsOnFactIds to new_l
        res_migrate = self._call("fact_prune", {
            "fact_ids": [old_l],
            "reason": "Subsumed by superior lemma L*",
            "replaced_by": [new_l],
        })
        self.assertTrue(res_migrate["ok"], res_migrate)
        self.assertIn(sg_old, res_migrate["result"]["migratedSubgoals"])
        self.assertIn(sg_down, res_migrate["result"]["migratedSubgoals"])
        down_after = self._call("subgoal_get", {"subgoalId": sg_down})["result"]["subgoal"]
        self.assertEqual(down_after["dependsOnFactIds"], [new_l])
        old_after = self._call("subgoal_get", {"subgoalId": sg_old})["result"]["subgoal"]
        self.assertEqual(old_after["status"], "solved")
        self.assertEqual(old_after["solvedFactIds"], [new_l])

        # 2. Pure dead-branch fold (no replaced_by) folds (abandons) solved subgoal whose only fact was pruned
        res_fold = self._call("fact_prune", {
            "fact_ids": [dead_l],
            "reason": "Dead-end lemma not useful for Goal",
        })
        self.assertTrue(res_fold["ok"], res_fold)
        self.assertEqual(res_fold["result"]["foldedSubgoals"], [sg_dead])
        dead_after = self._call("subgoal_get", {"subgoalId": sg_dead})["result"]["subgoal"]
        self.assertEqual(dead_after["status"], "abandoned")
        self.assertEqual(dead_after["solvedFactIds"], [])

    def test_mounted_seed_facts_cannot_be_pruned(self) -> None:
        a = self._add("Mounted Seed Fact A from parent project.")
        raw_bytes = (self.shared_root / "fact_graph" / "facts" / f"{a}.md").read_bytes()
        import hashlib
        sha = hashlib.sha256(raw_bytes).hexdigest()
        seeds_path = self.shared_root / "fact_graph" / "seeds.json"
        seeds_path.write_text(json.dumps({
            "version": 1,
            "parentProjectId": "project-parent-001",
            "seeds": {
                a: {
                    "factId": a,
                    "parentProjectId": "project-parent-001",
                    "parentAuthor": "worker-1",
                    "parentSha256": sha,
                    "mountedSha256": sha,
                    "statementPreview": "Mounted Seed Fact A",
                },
            },
        }), encoding="utf-8")
        res = self._call("fact_prune", {"fact_ids": [a], "reason": "try pruning seed"})
        self.assertFalse(res["ok"])
        self.assertEqual(res["error"]["code"], "seed_readonly")
        self.assertTrue(self.fg.exists(a))


if __name__ == "__main__":
    unittest.main()
