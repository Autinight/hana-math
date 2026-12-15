# Hana Math Engine (`hana-math-engine`)

Zero-dependency Python 3.10+ core package consumed by the Hana Math v2 App through its bundled runtime entrypoints (`runtime/core_entry.py` and `runtime/research_entry.py`).

## Package Structure

- `src/hana_math_engine/core/`: file-backed `FactGraph`, `GlobalMemory`, `LocalMemory`, `Glossary`, `glossary_global.json`, two-stage BM25 index (`bm25.py`), schema constants (`schema.py`), and atomic file helpers (`_util.py`).
- `src/hana_math_engine/roles.py`: role permission table data (permission metadata only; runtime authorization is enforced by the App).
- `src/hana_math_engine/research.py`, `service.py`, `subgoals.py`, `subproject_bridge.py`, `summary.py`: offline research facade, flat subgoal DAG & folding, subproject seed/merge provenance, and project locking.
- `src/hana_math_engine/vendor/verify_prechecks.py`: rejects empty input and standalone placeholders in both `prepare_submission` and `fact_submit`. Mathematical sufficiency is for the independent verifier.

The engine never invokes models, shells, or network services directly. Upstream Apache-2.0 `LICENSE` is retained.

## Local Tests

Standard library only (Python 3.12, no external dependencies):

```sh
cd engine
PYTHONPATH=src python3.12 -B -m unittest discover -s tests -v
```
