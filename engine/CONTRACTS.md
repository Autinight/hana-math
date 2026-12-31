# Python Core contracts

[Module index](README.md) · [Runtime and authorization](../docs/architecture/runtime.md) · [Proof versions](../docs/architecture/proofs.md)

Identify the caller before changing an operation. A model-visible tool, an App-to-Core request and a method on `CoreService` are three different interfaces.

## App requests

The [App protocol](../packages/hana-math/runtime/core-protocol.mjs) checks `OPS` before starting Python. The [entry point](../packages/hana-math/runtime/research_entry.py) passes the request to [`dispatch(data_dir, request)`](src/hana_math_engine/research.py). The dispatcher independently checks the envelope, role, arguments, paths and scope. A successful direct Python call does not imply that the App exposes the operation.

[Shared research values](src/hana_math_engine/research_contract.py) define the input limits, rejection type, verification report checks and JSON encoding used by the dispatcher and dashboard readers. Readers can validate stored values without importing the dispatcher. [Page sizing](src/hana_math_engine/read_pages.py) uses the same encoder as the response, including for non-ASCII text.

| Field | Contract |
|---|---|
| `schemaVersion`, `requestId` | Integer `1` and a canonical UUID string. The encoded request is at most 1 MiB. |
| `operation`, `arguments` | Internal operation name and argument object. The App translates public tool names before calling the bridge. |
| `context` | The trusted caller supplies `projectId`, `runId`, `role` and `author`. Only a Worker may have `workerId`. Host call tokens are not Core identifiers. |
| `verification` | Allowed only on `fact_submit`. A model cannot issue its own verification receipt. |
| `refinementScope` | When supplied, isolates the branch from original-project writes and constrains eligible dependencies. Objective operations do not run inside a refinement scope. |

### Submission and publication

1. `prepare_submission` validates the candidate. For `prepare_submission` and `fact_submit`, `objective_id` selects the Objective path. Without that selector, timed and refinement submissions still use their own path. Do not remove it merely because ordinary projects use Objectives.
2. The [App verification coordinator](../packages/hana-math/research/verification.mjs) obtains an independent verdict. Structural checks in Python do not establish mathematical truth. A technical interruption is not a negative mathematical judgment.
3. Registration checks the submitted content and its dependencies. A new proof of an existing Objective claim keeps its `factId`. The App reads back the returned proof version, not whichever proof is currently active. A pending submission, a positive verdict and a confirmed registration are distinct states.
4. Fixed artifacts record a proof closure. Later switching the active proof does not rewrite that closure. Recheck current validity separately from historical readability.

### Fact registration order

Each generation has its own project graph. The [Objective graph](src/hana_math_engine/objective_graph.py) records registration order in `fact_graph/sequence.json` under the project lock, in the same write as the proofs. Numbering starts at 1. Replaying a request, changing a proof or restoring a Fact preserves its number. Withdrawals leave the original position occupied.

Only evaluation history includes `factSeq` on Fact records. The Evaluator sees `null` for inherited Facts and Facts present before numbering began. The Director can read the latest sequence number and assessment intervals through `math_evaluation`. Ordinary reads and submission receipts omit the field entirely.

The index stores proof IDs for the base and changes at each registration. Proof content and hashes stay in their original files. The project-control read `objective_fact_history` resolves inclusive intervals and reconstructs the proof choices immediately after a registration. `asOf: 0` selects the base. A proof added between two registrations first appears at the next registration. The App binds each Evaluator to a project and an upper bound before issuing these reads.

### Interrupted operations

For journaled writes, inspect the original request under the project lock. Replay requires a matching fingerprint and an `ended` record. A `started` record without a confirmed outcome is not permission to repeat the write with a new ID. Preserve evidence for reconciliation. IPC cleanup and business completion are separate decisions.

## Standalone CoreService

[`CoreService`](src/hana_math_engine/service.py) is a trusted, synchronous library interface, not the App tool registry or an OS sandbox. The caller binds a project directory, author, role, optional problem ID, verifier, literature search and optional verification audit directory. No tool argument may replace those bindings. The [offline diagnostic](../packages/hana-math/runtime/core_entry.py) also uses this interface.

`available_tools` returns an immutable snapshot of [the Python role table](src/hana_math_engine/roles.py). `call` and the named methods check permissions. Unknown roles get the Verifier subset; `all` is a trusted development role. Unknown tools raise `ValueError`, denied operations raise `PermissionError`, and invalid call shapes can raise `TypeError`. Do not use this table to infer what an Objective Verifier receives.

| Observation in `CoreService.fact_submit` | Meaning |
|---|---|
| Verifier absent, raises, or returns a non-dictionary | `accepted: false`, `verdict: error`; no graph addition or verification trace. |
| Dictionary with a verdict other than `correct` | No graph addition. A verification trace is attempted, including for an unknown verdict. |
| `accepted: true` with `fact_id: null` and `write_error` | The verifier accepted but persistence failed. Check for partial writes before retrying. |
| Trace append raises | The exception propagates even if a Fact already exists. Trace and graph writes are not a single transaction. |

The library checks the verdict, not the App's full report contract. Glossary coverage is advisory. A configured `verification_audit_dir` redirects the verification trace to branch storage. Literature search requires an injected provider; there is no built-in network fallback. See [standalone tests](tests/test_service.py) and [entry-point tests](tests/test_research_entry.py).

## Compatibility boundaries

When changing an operation, check the App protocol, Python dispatcher, standalone callers and persisted data separately. A read may still need a record that current projects never create.

| Boundary | What to preserve |
|---|---|
| [Offline diagnostic](../packages/hana-math/runtime/core_entry.py) | The standalone `gm_add`, `gm_search` and `fact_submit` calls check local storage and refusal without a verifier. |
| [Historical subgoals](src/hana_math_engine/subgoal.py) | Preserve store validation, list and detail reads, graph and dashboard overlays, memory folding and the effects of pruning or revoking a referenced Fact. |
| [Inherited proofs](src/hana_math_engine/subproject.py) | Keep v1 seed and import records readable. Mounted seeds remain read-only. Use `seed_mount_closure`, `seed_status` and `seed_invalidate` for fixed closures. |
| [Submission](src/hana_math_engine/research.py) | Exercise Objective, timed and refinement contexts separately. Preserve completed journals for replay. |
