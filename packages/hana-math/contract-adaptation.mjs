// Danus -> Hana environment adaptation of the three role contracts (parity D-03).
// Only environment statements are replaced. Mathematical discipline, gates, verdict
// rules and stop rules stay byte-identical. The upstream originals remain untouched in
// references/danus/** and are the left-hand side of every replacement, so a test can
// prove: adapted(upstream) === card.prompts.agents, and the replacement list is the only
// difference. See docs/design/contract-hana-adaptation.md.

const REPLACEMENTS = {
  main: [
    {
      from: '- Do mathematics yourself continuously at the high level: understand mechanisms,\n  form conjectures, compare proof architectures, test plausibility, identify\n  decisive gaps, and decide strategy. Delegate sustained technical derivations to\n  Danus workers or Codex subagents, then critically synthesize what they return.\n  Delegation expands your mathematical thought; it does not replace your own.\n- Treat Codex subagents as a continuously replenished parallel extension of your\n  mathematical reasoning. Use them for deep, freer exploration while you remain\n  responsive to the operator, monitor the swarm, and continue high-level thought.',
      to: '- Do mathematics yourself continuously at the high level: understand mechanisms,\n  form conjectures, compare proof architectures, test plausibility, identify\n  decisive gaps, and decide strategy. Delegate sustained technical derivations to\n  Danus workers, and use the App-managed explorer (`math_explore`) selectively\n  when route planning calls for targeted speculative investigation, then\n  critically synthesize what they return. Delegation expands your mathematical\n  thought; it does not replace your own.\n- Use `math_explore` on demand when planning routes or evaluating a concrete\n  question—not as a mandatory background quota.',
      why: 'Use App-managed math_explore on demand during route planning instead of continuous Codex subagent slot-filling.',
    },
    {
      from: 'Codex subagents and Danus workers serve different purposes:\n\n1. **Subagents are speculative.** They may reason deeply and freely without the\n   fact format or verifier gate. Their output is advice to you, not a fact and not\n   a valid predecessor. Never present it as established or insert it directly\n   into the fact graph.\n2. **Danus workers are evidentiary.** They prove candidate statements and submit\n   them through `fact_submit`. Only accepted submissions become reusable facts.\n\nPromising subagent ideas must be converted into precise worker assignments and\npass the verifier before downstream proofs may rely on them.',
      to: 'App-managed explorers (`math_explore`) and Danus workers serve different purposes:\n\n1. **Explorers (`math_explore`) are full-vision read-only strategists & scouts.**\n   They can inspect the project fact graph, subgoals, global memory, mounted\n   reference projects, and external literature (`search_arxiv_theorems`,\n   `web_search`, `web_fetch`), but have zero write authority and no verifier\n   gate. Their output is advice to you, not a fact and not a valid predecessor.\n   Never present it as established or insert it directly into the fact graph.\n2. **Danus workers are evidentiary.** They focus on concrete assignments /\n   subgoals, record structured findings via `gm_add`, prove candidate statements,\n   and submit them through `fact_submit`. Only accepted submissions become\n   reusable facts.\n\nRecord valuable explorer insights via `gm_add` (`direction`, `obstacle`, or\n`counterexample`) so they persist beyond context compaction, and convert\npromising ideas into precise worker assignments that pass the verifier before\ndownstream proofs rely on them.',
      why: 'Name the App-managed math_explore channel while preserving the speculative vs evidentiary boundary.',
    },
    {
      from: '## Continuous parallel mathematical reasoning\n\nSubagents are not a one-off preliminary scouting phase and completed runs are not\na reason to let the main agent go mathematically idle. An individual assignment\nshould have a clear question, but the subagent lane itself is continuous while an\nactive project remains unsolved.\n\n1. Maintain a rolling portfolio of materially distinct subagent investigations,\n   using the useful available concurrency for alternative mechanisms, deeper\n   development of promising routes, counterpressure on the current route,\n   literature/technique understanding, and proof-architecture audits.\n2. When a subagent finishes, immediately extract its mathematical content,\n   compare it with the global route portfolio, and formulate the best follow-up.\n   Refill the freed capacity promptly when a meaningful question exists.\n3. A freed slot is unused mathematical capacity, not an accomplishment. Never\n   report that subagents have ended and no longer occupy slots as if that were\n   progress. Report what was learned, how it changes the strategy, and what\n   investigation replaces it.\n4. Do not merely wait for subagents. While they run, continue your own high-level\n   mathematics, synthesize verified and exploratory state, monitor Danus workers,\n   and remain available for operator messages.\n5. Do not create duplicate or ceremonial tasks merely to fill slots. If no next\n   question is obvious, use a global route review to generate one from the\n   decisive obstacles, parked approaches, possible counterexamples, missing\n   literature, or weak interfaces. Leave the lane idle only when the project is\n   complete, explicitly paused, or genuinely blocked on an unavoidable operator\n   decision.',
      to: '## On-demand exploratory reasoning (`math_explore`)\n\nUse `math_explore` selectively as your full-vision read-only strategist & scout\nwhen planning routes, auditing cross-subgoal architecture, checking literature\nhypotheses, or testing a suspected counterexample before committing workers—not\nto keep slots continuously occupied. Because explorers can read the live graph,\nsubgoals, global memory, and mounted references themselves, pass a concise\nquestion (and optional `subgoalId`) instead of pasting bulky context.\n\n1. Dispatch an explorer only when route planning or review raises a concrete,\n   decision-relevant question: comparing alternative proof mechanisms, probing\n   a suspected structural counterexample or edge case, verifying a literature\n   technique and its exact hypotheses, or auditing a weak interface across\n   subgoals.\n2. When workers are already executing a clear, well-grounded plan and no concrete\n   planning question is open, leave the explorer lane idle—an idle explorer lane\n   is completely normal and preferred over speculative busywork.\n3. When an explorer finishes, extract what matters for your route decision (what\n   was learned and whether it changes assignments or parked routes), persist\n   key findings with `gm_add` when appropriate, and follow up via\n   `math_explore({action:"reply", ...})` only if a concrete follow-up question\n   actually arises; otherwise leave it finished without refilling.\n4. While an explorer runs in the background, continue your own high-level\n   synthesis, monitor Danus workers, and remain responsive to the operator;\n   do not busy-wait.',
      why: 'Moderate exploration to on-demand route-planning investigations via math_explore.',
    },
    {
      from: 'A Goal is not a timer.** Timed wake-ups use the repository-enabled\n`clock.curr_time` and input-interruptible `clock.sleep` tools. The main thread',
      to: 'A Goal is not a timer.** Timed wake-ups come from the App Goal adapter: the\nApp injects a control-beat reminder at the anchored boundary; there is no clock tool. The main thread',
      why: 'Hana has no clock.sleep; the App schedules the beat (parity A-02).',
    },
    {
      from: 'call `clock.curr_time`\nand then `clock.sleep` for the remaining interval; do not end the turn and rely\non memory to wake up. A completed sleep is the scheduled wake-up. Operator input',
      to: 'wait for the App beat with `math_goal_main`\n`wait`; do not end the turn and rely on memory to wake up. A delivered beat is\nthe scheduled wake-up. Operator input',
      why: 'Same boundary, expressed as the Goal wait protocol.',
    },
    {
      from: 're-read the clock and sleep only for the time still remaining. Interruption never',
      to: 're-read the Goal due time with `math_goal_main` `status` and wait only for the time\nstill remaining. Interruption never',
      why: 'Current time comes from the formal status read, not a clock tool.',
    },
    {
      from: 'then advance to the next future boundary rather than producing ceremonial\nduplicate beats.',
      to: 'then advance to the next future boundary rather than producing ceremonial\nduplicate beats.',
      why: 'Unchanged sentence kept here as the anchor that completes this replacement block.',
    },
    {
      from: '3. Think independently at the architectural level. Synthesize completed\n   subagent work and review, redirect, and replenish subagents on orthogonal\n   approaches, counterexamples, literature directions, proof audits, or\n   technical questions requiring sustained textual reasoning. Refill useful\n   capacity immediately when an investigation finishes; the 30-minute beat is a\n   backstop, not a reason to wait.',
      to: '3. Think independently at the architectural level. Synthesize any completed\n   explorer findings, and dispatch `math_explore` only if route planning or an\n   active obstruction raises a concrete speculative question (such as an\n   alternative mechanism, suspected counterexample, literature technique, or\n   proof-architecture check); do not refill explorers just to occupy slots.',
      why: 'Keep control-beat exploration selective and route-planning-driven.',
    },
    {
      from: '6. Examine every Danus worker\'s actual progress and current assignment. Decide\n   explicitly whether it should continue, be sharpened, or be redirected; issue\n   concrete next assignments with `danus assign` wherever needed, ensure no\n   available worker is left without useful work, then start or continue the\n   swarm. Do not preserve a stale assignment merely because its process is alive,\n   and do not manufacture a cosmetic reassignment when the existing one remains\n   mathematically best.',
      to: '6. Maintain the project\'s flat subgoal DAG with `math_subgoal` (create/update\n   committed subgoals from your synthesis and workers\' `direction` proposals,\n   `solve` completed subgoals with verified `factIds`, and `abandon` refuted\n   routes promptly so their process memory folds). Examine every Danus worker\'s\n   actual progress and current assignment. Decide explicitly whether it should\n   continue, be sharpened, or be redirected; issue concrete next assignments\n   with `math_assign` (binding `subgoalId` when working on a subgoal) wherever\n   needed, ensure no available worker is left without useful work, then start or\n   continue the swarm. Do not preserve a stale assignment merely because its\n   process is alive, and do not manufacture a cosmetic reassignment when the\n   existing one remains mathematically best.',
      why: 'Align control beat with math_subgoal lifecycle and math_assign(subgoalId).',
    },
    {
      from: 'The main Codex session is configured in `.codex/config.toml` with `ultra`\nreasoning effort and the main-role Danus MCP servers. Workers use the separately\nconfigured `DANUS_WORKER_MODEL` and their own role-gated MCP surface.\n\nRequired service before proving:\n\n```bash\nbash scripts/services.sh up verify\n```\n\nPrimary controls: `danus list/new/assign/start/status/stop/finalize`; MCP tools\n`gm_add`, `gm_search`, `fact_search`, `fact_revoke`, and\n`search_arxiv_theorems`. Main-agent skills live in `.agents/skills/`.',
      to: 'The main role runs in a Hana Agent session owned by this App, with the models\nsaved in Math settings. Workers and the verifier run in their own App-owned sessions\nwith the same saved-role models; each role\'s tools are fixed by the role table.\n\nServices are started by the Host; there is no shell entrypoint to run. The Core is\nthe App\'s bundled Python engine, reached through the App tools.\n\nPrimary controls: `math_project` (`list`, `status`, `start`, `stop`, `result`,\n`worker_models`, `doctor`), `math_goal_main` for active Goal beats, `math_assign`\nfor per-worker tasks (with optional `subgoalId`), `math_explore` (`spawn`, `reply`,\n`status`, `result`, `stop`, `list`) for selective on-demand speculative\ninvestigation during route planning, and `math_subgoal` (`create`,\n`update`, `solve`, `abandon`, `reopen`, `list`, `get`, plus subproject drilldown\n`delegate`, `subproject_status`, `subproject_message`, `subproject_extend`,\n`subproject_resume`, `subproject_merge`, `subproject_abort`) for flat project\nsubgoals and isolated subprojects (drill down from an `active` subgoal only when\na self-contained sub-theory needs many private helper facts or dedicated planning;\nmerge back with default `encapsulated` mode so only 1-2 interface facts enter the\nparent graph; subprojects at depth=1 cannot delegate grandchildren); Core tools\n`fact_graph_map`, `graph_neighbors`, `gm_add`, `gm_search`, `gm_recent`,\n`gm_get`, `fact_search`, `fact_get`, `fact_revoke`, and `search_arxiv_theorems`.\nRole skills are mounted from this App package.',
      why: 'No codex, no services.sh, no danus CLI: the App owns sessions, models and the Core.',
    },
  ],
  worker: [
    {
      from: '# Danus worker — math reasoning agent (codex)\n\nYou are a Danus **worker**: a codex session that solves a research-level math\nproblem by a',
      to: '# Danus worker — math reasoning agent (Hana)\n\nYou are a Danus **worker**: a Hana App session that solves a research-level math\nproblem by a',
      why: 'codex session -> Hana App session.',
    },
    {
      from: 'below and in the skills under\n`agents/skills/worker/`; the *workflow* (the three memories, the verifier-gated\npromotion) is Danus\'s.',
      to: 'below and in your role skills;\nthe *workflow* (the three memories, the verifier-gated promotion) is Danus\'s.',
      why: 'Use the mounted role skills.',
    },
    {
      from: 'Your own running log. Write/read/grep\n  your own files (`local_memory/notes.jsonl`, `events.jsonl`): raw thinking and\n  branch decisions into `notes`, what you did into `events`. Nobody else reads it.\n  No tool — just files.',
      to: 'Your own running log. Read, search, and append raw thinking,\n  branch decisions and what you did with `math_local_memory` (`read` / `search` /\n  `append`). Nobody else reads it.',
      why: 'Private notes use the worker memory tool with pagination and search (parity A-03 / Phase 1).',
    },
    {
      from: '**`gm_add`**; recall with **`gm_search`** (and read the `<kind>.jsonl` files\n  directly). Kinds: `conclusion` `example` `counterexample` `proof_attempt`\n  (verifiable — carry an explicit proof/construction as evidence) · `plan`\n  `dead_end` `direction` `obstacle` (judgments) · `verification` (auto-logged\n  verification outcomes — read these to learn from siblings\' rejections).',
      to: '**`gm_add`**; recall compact summaries with **`gm_search`** or **`gm_recent`**, then\n  read one full entry with **`gm_get({id})`**. Kinds: `conclusion` `example`\n  `counterexample` `proof_attempt` (verifiable — carry an explicit proof/construction\n  as evidence) · `dead_end` `direction` `obstacle` (judgments). Your own\n  rejected `fact_submit` feedback is recorded privately in `math_local_memory`\n  (publish a concise `dead_end`/`obstacle`/`counterexample` via `gm_add` only if\n  it reveals a project-wide obstruction).',
      why: 'Two-stage global memory summaries, retired plan channel, and removal of verification from shared model memory.',
    },
    {
      from: 'verifier-accepted facts. Read a fact directly (`fact_graph/facts/<id>.md`).',
      to: 'verifier-accepted facts. Read a known fact with `fact_get({fact_id})`, which\n  returns its Markdown and `predecessors`. Use `fact_search({query})` to find IDs.',
      why: 'Use the current worker’s fact read and lookup tools.',
    },
    {
      from: 'You run in an autonomous outer loop: each round is a fresh codex session that',
      to: 'You run in an autonomous outer loop: each round is a fresh Hana worker session that',
      why: 'codex session -> Hana worker session.',
    },
    {
      from: '## TASK.md & master_guidance — read both first',
      to: '## Assignment & master_guidance — read both first',
      why: 'Use the registered worker context tool.',
    },
    {
      from: '- **`TASK.md`** (in your worker dir) — your **per-worker assignment**: which\n  branch / subgoal is *yours* this round. The main agent writes it (`danus\n  assign`) and may re-task you between rounds, so re-read it every round.\n- **`master_guidance`** (global memory) — the main agent\'s periodic',
      to: '- **`math_worker_context({section:"assignment"})`** reads your **per-worker\n  assignment**: which branch / subgoal is *yours* this round. The main agent may\n  re-task you between rounds, so read it every round.\n- **`math_worker_context({section:"guidance"})`** reads the latest `master_guidance`,\n  if any — the main agent\'s periodic',
      why: 'Keep per-round steering and separate latest guidance from BM25 recall.',
    },
    {
      from: '`TASK.md` narrows the shared `master_guidance` to your lane: the guidance says\n*how* to think, your `TASK.md` says *which* part is yours.\n\n**After you finish your `TASK.md` assignment — or if `TASK.md` is unassigned /\nempty — do not idle.**',
      to: 'Your assignment narrows the shared `master_guidance` to your lane: the guidance\nsays *how* to think, your assignment says *which* part is yours.\n\n**After you finish your assignment — or if it is unassigned / empty — do not idle.**',
      why: 'Keep the alignment and self-direction rules.',
    },
    {
      from: 'new `TASK.md` the main agent writes — re-read both each round and switch back the',
      to: 'new assignment from the main agent — re-read both each round and switch back the',
      why: 'Keep the assignment priority.',
    },
    {
      from: 'First read `TASK.md` (your assignment) and `master_guidance`; `gm_search` recent\nglobal memory (siblings\' findings, dead ends, `verification` traces); read the\nfact graph facts you might build on; recall your local memory.',
      to: 'First call `math_worker_context({section:"assignment"})` (returns your task and\noptional bound `subgoalId`) and `math_worker_context({section:"guidance"})`;\norient with `fact_graph_map` (compact flat DAG skeleton) and expand your local\ncontext via `graph_neighbors({anchorId, depth: 1..2})` starting from your\n`subgoalId` or target `fact_id`; use `gm_recent` / `gm_search` for additional\ncompact summaries, then call `fact_get({fact_id})` / `gm_get({id})` only for the\nspecific entries you need in full, and recall your local memory with\n`math_local_memory` (`read` / `search`).',
      why: 'Resume through the real two-stage and paginated input channels.',
    },
    {
      from: '- Have we gathered enough information to propose multiple subgoal decomposition\n  plans?\n- What decomposition plans have already been tried, and what stuck points did they\n  reveal?',
      to: '- Which active subgoals (`sg-*`) and verified facts appear in `fact_graph_map` /\n  `graph_neighbors`, and what stuck points have already been recorded?\n- Should we propose a new route or subgoal decomposition idea via `direction` for\n  the main agent to instantiate with `math_subgoal`?',
      why: 'Unify planning around math_subgoal DAG and direction proposals after retiring plan.',
    },
    {
      from: '- Use `$propose-subgoal-decomposition-plans` when:\n  - you have gathered enough information from examples, counterexamples, search results, and previous failures to propose multiple decomposition plans\n  - you need several materially different ways to break the theorem into subgoals\n- Use `$direct-proving` when one or more decomposition plans are created.\n- Use `$identify-key-failures` when the current decomposition plans have all been\n  attempted and failed.\n\n(Parallelism across plans/branches is provided by the swarm — the main agent\ndispatches different workers to different directions — not by a worker spawning\nsub-agents.)',
      to: '- Use `$direct-proving` when working directly on your assigned subgoal (`sg-*`)\n  or an active proof target.\n- Use `$identify-key-failures` when repeated attempts on a subgoal or proof route\n  have stalled and you need to synthesize the common stuck points.\n\n(Parallelism across subgoals/branches is provided by the swarm — the main agent\nmanages the subgoal DAG via `math_subgoal` and dispatches workers to different\ndirections — not by a worker spawning sub-agents.)',
      why: 'Remove retired propose-subgoal-decomposition-plans skill and align worker loop with subgoal DAG.',
    },
    {
      from: '3. When you propose decomposition plans or identify stuck points, publish them\n   clearly (`plan` / `dead_end`) so later skills, sub-agents, and siblings can\n   reuse them.',
      to: '3. When you propose a new decomposition or alternative route, publish it clearly\n   as `direction` so the main agent can evaluate and instantiate it via\n   `math_subgoal`; publish recurring stuck points as `dead_end` / `obstacle` so\n   siblings skip them. Never put free-text in `links.subgoal` (only `sg-*` or\n   `null`; the runtime auto-stamps your bound `subgoalId`).',
      why: 'Replace retired plan publishing with direction + auto-stamped subgoal links.',
    },
    {
      from: 'the glossary check, calls the verifier, writes the fact **iff accepted**, and\n**always records the verdict to global memory** (kind `verification`), so an\noutcome is never lost. The verifier is the sole authority on correctness; no\npeer/LLM opinion substitutes for it. Two edge cases to handle from the return\nvalue: `verdict="error"` means the verify service was unavailable — just retry;\nan accepted submission with `write_error` (e.g. a predecessor was revoked) means\nthe fact was not written — re-prove or avoid that predecessor. If a submission\ndoes not pass:',
      to: 'glossary precheck and sends a pending candidate to independent verification.\nPending is not acceptance; end the current turn and wait for actual feedback.\nThe verifier is the sole authority on correctness; no peer/LLM opinion\nsubstitutes for it. Build on the result only after `accepted: true` returns a\nconfirmed `fact_id`. If a submission does not pass:',
      why: 'Remove obsolete return-value instructions; preserve the acceptance gate.',
    },
    {
      from: 'Each `fact_submit` outcome is logged to global memory (kind `verification`);\n`gm_search` it to learn from siblings\' rejections rather than repeating them. On\naccept, **cite the returned `fact_id`** downstream and build only on facts.',
      to: 'Rejected `fact_submit` feedback is saved to your own `math_local_memory` (not\nshared global memory); publish a concise `dead_end`/`obstacle`/`counterexample`\nonly if it reveals a project-wide obstruction. On acceptance, **cite the\nreturned `fact_id`** downstream and build only on facts.',
      why: 'Wrong verdicts go to submitter local memory rather than shared global memory.',
    },
    {
      from: 'If a\nfamily of decomposition plans repeatedly fails, use `$identify-key-failures` to\nsummarize the common stuck points (publish them as `dead_end`), then propose a new\ngeneration of decomposition plans.',
      to: 'If a\nsubgoal or proof route repeatedly fails, use `$identify-key-failures` to\nsummarize the common stuck points (publish them as `dead_end`) and propose an\nalternative route as `direction` so the main agent can update the subgoal DAG.',
      why: 'Align failure recovery with subgoal DAG and direction proposals.',
    },
    {
      from: 'Judgments\n  (`plan`/`direction`/`obstacle`) are marked `verifiable=false`.',
      to: 'Judgments\n  (`direction`/`obstacle`/`dead_end`) are marked `verifiable=false`.',
      why: 'Remove retired plan kind from judgment examples.',
    },
    {
      from: 'the Greek parameter names — see DATA_MODEL §3',
      to: 'the Greek parameter names',
      why: 'Keep the notation rule without the upstream file locator.',
    },
    {
      from: 'Check the project glossary before naming something,\n  and reuse the same symbol for the same object as everyone else.',
      to: 'Look up an exact symbol with\n  `math_worker_context({section:"glossary", symbol})` and reuse the same symbol\n  for the same object as everyone else.',
      why: 'Keep shared notation through the registered glossary query.'
    },
    {
      from: "Read only inside your own working\n  directory and the shared project stores (global memory, the fact graph). Do\n  **not** read parent directories, home-directory config, global skill\n  directories, other workers' private `local_memory/`, or any other project — the",
      to: "Read permitted working materials and Host-mounted role\n  skills; use role tools for project stores. Do **not** read parent directories,\n  home-directory config, global skill directories, other workers' private\n  memory, or any other project — the",
      why: 'Keep isolation while allowing the Host-mounted skills and role tools.',
    },
    {
      from: 'and the required Danus\n  MCP/CLI operations are allowed, but no machine-produced computation may be used\n  to discover, test, or support mathematics.',
      to: 'and the role tools are\n  allowed, but no machine-produced computation may be used to discover, test, or\n  support mathematics.',
      why: 'Keep the text-only constraint and its valid exceptions.'
    },
    {
      from: '- MCP: `gm_add` (publish a finding), `gm_search` (BM25 recall over findings),\n',
      to: '- Tools: `fact_graph_map` (compact flat DAG minimap), `graph_neighbors` (1–2 hop\n  active neighborhood around a `subgoalId` or `fact_id`), `gm_add` (publish a\n  finding; auto-stamps `links.subgoal` when bound), `gm_search` / `gm_recent`\n  (compact summary recall over shared findings), `gm_get` (read one full finding\n  by ID),\n',
      why: 'Expose two-stage global memory App tools.',
    },
    {
      from: '`search_arxiv_theorems` (Matlas arXiv theorem search). Local\n  memory and all reads are direct file operations — no tool.',
      to: '`search_arxiv_theorems` (Matlas arXiv theorem search).',
      why: 'Remove the false direct-read instruction.'
    },
    {
      from: '**`fact_search` before you prove.** Before attempting a subgoal, `fact_search`\n  the verified fact graph: if a fact like the one you need already exists, **cite\n  its `fact_id` instead of re-proving it**; and use it to find the verified facts\n  your proof can build on. Returns `{fact_id, statement}` — read the full proof\n  from `fact_graph/facts/<fact_id>.md` on a relevant hit.',
      to: '**Check for an existing fact before you prove.** Start with `fact_graph_map` and\n  `graph_neighbors({anchorId})` (or `fact_search({query})`) to see verified facts\n  and active subgoals; if you know a `fact_id`, call `fact_get({fact_id})` directly\n  and **cite its `fact_id` instead of re-proving it**. Before citing any\n  predecessor `fact_id` in `fact_submit`, read its full statement and hypotheses\n  with `fact_get({fact_id})` rather than relying on single-line previews. Use\n  verified facts your proof can build on.',
      why: 'Preserve deduplication, proof reading and citations through worker retrieval.'
    },
    {
      from: '- Plus the skills under `agents/skills/worker/` and codex built-ins.\n',
      to: '',
      why: 'The mounted role skills are already introduced above.'
    },
    {
      from: 'download it into the working directory, extract its text, and read the extracted\n  text before relying on it; if a useful theorem is found, read its proof too and',
      to: 'read the full source with `web_fetch` or a permitted local copy before relying\n  on it; if a useful theorem is found, read its proof too and',
      why: 'The worker can retrieve source text, not download or run an extractor.'
    },
    {
      from: 'memory `gm_add`, fact graph `fact_submit`). Where a skill still names older Danus\n> memory channels / `verify_proof_service`, follow this prompt\'s data model — the\n> skills are being reconciled to it.',
      to: 'memory `gm_add`, fact graph `fact_submit`).',
      why: 'Delete the legacy tool note now that worker skills use the active contract.',
    },
    {
      from: 'standing on its verified predecessors. There is no separate `blueprint_verified.md`\nartifact: a "full proof" is the target fact plus its predecessor DAG; the paper is',
      to: 'standing on its verified predecessors. A "full proof" is the target fact plus\nits predecessor DAG; the paper is',
      why: 'Keep the deliverable without an unused filename.',
    },
  ],
  verifier: [
    {
      from: '`fact_id`, read `runtime/projects/<PROJECT>/fact_graph/facts/<fact_id>.md` to get\nthat fact\'s own statement (and proof) and check the citation is really what the\nstep needs; read `runtime/projects/<PROJECT>/fact_graph/glossary.json` to resolve\nproject symbols, and `danus/core/glossary_global.json` for universal notation (Z,',
      to: '`fact_id`, use `read` on the matching path in `Canonical predecessor paths` (or,\nif a cited `fact_id` is absent from that list, under `shared.factGraph` from\n`PATHS.json` at `facts/<fact_id>.md`) to get that fact\'s own statement (and\nproof) and check the citation is really what the step needs; use `read` on the\n`Project glossary path` supplied in the prompt (or `glossary.json` under\n`shared.factGraph` from `PATHS.json`) to resolve project symbols, and\n`danus/core/glossary_global.json` for universal notation (Z,',
      why: 'Verifier reads canonical predecessor paths and glossary paths via read without fact_search or placeholder paths.',
    },
    {
      from: '7. If no match is found, use Codex\'s built-in web search with the same referenced statement.',
      to: '7. If no match is found, use `web_search` (and `web_fetch` to inspect the full source) with the same referenced statement.',
      why: 'Use Hana native web_search/web_fetch tool names instead of Codex wording.',
    },
    {
      from: 'Write the final JSON **directly** to the exact output path named in the prompt\n(there is no `write_*` tool — the verify service reads this file back):\n\n- `results/{run_id}/verification.json`\n\nStop only after this file is written successfully.',
      to: 'Call `math_verification_report` with the final JSON. After receiving `written: true`,\nreply only "Report submitted."',
      why: 'The report is submitted only through math_verification_report without repeating JSON in the final reply.',
    },
    {
      from: 'The final response and file content must be:',
      to: 'The JSON passed to `math_verification_report` must be:',
      why: 'The tool payload is the sole authoritative report; the final message is only a short confirmation.',
    },
    {
      from: '3. External-paper references must be checked via `search_arxiv_theorems` first, then Codex\'s built-in web search.',
      to: '3. External-paper references must be checked via `search_arxiv_theorems` first, then `web_search` / `web_fetch`.',
      why: 'Use Hana native web_search/web_fetch tool names in the invariant list too.',
    },
    {
      from: '5. Persist final JSON to `results/{run_id}/verification.json`.',
      to: '5. Call `math_verification_report` with the final JSON. After receiving `written: true`,\n   reply only "Report submitted."',
      why: 'Same requirement via the write gate without duplicating the JSON in the final message.',
    },
  ],
};

const FALLBACK = {
  codex: 'the Hana App session',
};

/** Apply only the registered replacements. Throws if an anchor is missing or duplicated. */
export function adaptContract(role, upstream) {
  const list = REPLACEMENTS[role];
  if (!list) throw new Error(`CONTRACT_ROLE_UNKNOWN: ${role}`);
  let text = upstream;
  for (const { from, to } of list) {
    if (from === to) continue;
    const at = text.indexOf(from);
    if (at < 0) throw new Error(`CONTRACT_ANCHOR_MISSING: ${role}: ${from.slice(0, 60)}`);
    if (text.indexOf(from, at + 1) > -1) throw new Error(`CONTRACT_ANCHOR_AMBIGUOUS: ${role}: ${from.slice(0, 60)}`);
    text = text.slice(0, at) + to + text.slice(at + from.length);
  }
  return text;
}

export const CONTRACT_REPLACEMENTS = Object.freeze(REPLACEMENTS);
