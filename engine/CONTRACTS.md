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

## Retiring an operation

Check the App allowlist, Python dispatch, independent users, offline diagnostics and historical readers separately. For example, the seed-closure operations in [subproject.py](src/hana_math_engine/subproject.py) still support inherited projects even when older delegation operations are unreachable from the App. Retire a test only after identifying the guarantee it protected. See the [current plan](../docs/roadmap.md).

### Dispatch retirement scope

On 2026-12-26 the thirteen operations below were reachable only through internal Python dispatch. For each name, `runtimeOperation` returned `null`, all four [role sets](src/hana_math_engine/roles.py) excluded it, and `CoreService` exposed no such method. Inspection of the package exports, scripts, runtime entry points and tests found direct requests only in software fixtures. The scope excludes unknown callers of private modules outside this checkout.

| Retire from dispatch | Preserve |
|---|---|
| `worker_context` | The App supplies authorized project material. Offline diagnostics use `CoreService.gm_add`, `gm_search` and `fact_submit`. |
| `subgoal_create`, `subgoal_update`, `subgoal_solve`, `subgoal_abandon`, `subgoal_reopen`, `subgoal_delegate`, `subgoal_undelegate` | Historical store validation, list and detail reads, graph and dashboard overlays, memory folding and the reconciliation triggered by pruning or revoking an old Fact. |
| `subproject_prepare_seeds`, `subproject_mount_seeds`, `subproject_export_bundle`, `subproject_import_bundle`, `subproject_provenance` | v1 seed and import ledgers, source metadata and read-only seed checks. `seed_mount_closure`, `seed_status` and `seed_invalidate` support fixed project inheritance. |

The App allowlist alone cannot justify removal. Direct non-Objective candidate validation and submission, independent memory operations and historical readers remain separate compatibility obligations. Existing stored files and completed journals remain in place.
