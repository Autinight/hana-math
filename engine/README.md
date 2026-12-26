# Hana Math Engine

The Python package stores mathematical results and checks their structural consistency. The Hana App owns sessions, permissions, scheduling and independent review. Start with the [interface contracts](CONTRACTS.md) before adding or retiring an operation.

| Task | Start here |
|---|---|
| Trace a request from the App | [Runtime bridge](../packages/hana-math/runtime/research-runtime.mjs) → [Python entry](../packages/hana-math/runtime/research_entry.py) → [dispatcher](src/hana_math_engine/research.py) |
| Inspect a claim, a proof or a change of active proof | [Objective graph](src/hana_math_engine/objective_graph.py) and [identifiers](src/hana_math_engine/core/schema.py) |
| Trace a fixed proof or an inherited result | [Proof artifacts](src/hana_math_engine/proof_artifact.py) and [seed closures](src/hana_math_engine/subproject.py) |
| Debug a read | [Graph navigation](src/hana_math_engine/graph_nav.py), [memory search](src/hana_math_engine/memory.py), [pagination](src/hana_math_engine/read_pages.py) |
| Investigate an interrupted write | [Project locking](src/hana_math_engine/project_lock.py) and the request journal in `dispatch` |
| Test the standalone Python API | [CoreService](src/hana_math_engine/service.py) and [its role table](src/hana_math_engine/roles.py) |

## Local tests

From `engine/`, use Python 3.12 and the standard library. The separate [behavior replay](tests/research_behavior_gate.py) uses Python 3.12.14 to check verified publication, duplicate submissions and repeated requests on a synthetic project.

```sh
PYTHONPATH=src python3.12 -B -m unittest discover -s tests -v
python3.12 -I -S -B tests/research_behavior_gate.py
```

Use synthetic projects. Python tests do not prove what a model received or which tools a Host session could call. See [App validation](../docs/checklist.md) and the [upstream license](LICENSE).
