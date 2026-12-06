// Danus worker kickoff, with the workspace-contract sentence omitted and inputs adapted.
// Source: danus/execution/loop.py `kickoff()` at
// Danus commit 839c471d0560b9b5308afc6cbb59a138819fe16c
// (file SHA-256 66eebac286eaa60a1d21b6ed0a8e516870c593f9fe6ac269364c8d1af0f27014).
// Preserve the rest of the upstream wording (docs/danus-parity.md D-02).
export const UPSTREAM_KICKOFF_SOURCE = Object.freeze({
  path: 'danus/execution/loop.py',
  gitHead: '839c471d0560b9b5308afc6cbb59a138819fe16c',
  sha256: '66eebac286eaa60a1d21b6ed0a8e516870c593f9fe6ac269364c8d1af0f27014',
});

export function upstreamKickoff(project, worker) {
  return `You are worker '${worker}' on project '${project}'. Continue solving the `
    + 'problem (this is a continuation round, not a fresh start).\n'
    + '1. Call math_worker_context({section:"assignment"}) for your current assignment (which direction/subgoal is yours; may include a bound subgoalId).\n'
    + '2. Drive toward a full verified result.\n'
    + '3. Resume from state: call math_worker_context({section:"guidance"}) for the latest '
    + 'master_guidance; orient with fact_graph_map and graph_neighbors({anchorId}) (from your subgoalId or target fact_id); use gm_recent / gm_search for additional compact summaries of relevant findings and dead ends, then gm_get({id}) for full entries. Use fact_get({fact_id}) '
    + 'for known facts; use fact_search({query}) to find IDs. DO NOT restart from zero; build on what is already there.\n'
    + '4. Keep going: assess -> pick skills adaptively -> act -> persist, repeatedly. '
    + 'An open problem is not a reason to stop. Do NOT finalize prematurely.\n'
    + '5. Persist as you go: rough progress via math_local_memory; shareable findings via '
    + 'gm_add; any verified result via fact_submit.';
}
