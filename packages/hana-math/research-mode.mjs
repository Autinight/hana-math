const strategies = {
  default: {
    policy: 'Pursue promising routes in parallel; drop obsolete side branches. Keep alternatives with a concrete use.',
    control: 'Rebalance independent tasks by recent progress. Check superseded tips.',
    audit: 'Compare remaining gaps and keep distinct approaches with a credible next step. Retire redundant branches.',
    event: 'Use each handoff or new Fact to update the prospects of the affected routes.',
  },
  focused: {
    policy: 'Assess routes independently; focus idle workers on the most promising one, attacking the same key obstacle from different angles. Actively prune Facts of relatively low value to the current Goal, individually or in groups. Switch routes as evidence changes.',
    control: 'Name the bottleneck. Check which new Facts narrowed it. Prune low-value branches and redirect workers as they finish.',
    audit: 'Challenge the current route against alternatives. Reassess the frontier against the chosen route and prune low-value branches.',
    event: 'Check whether the result closes a gap, replaces a branch, or changes the best route.',
  },
};

const pruning = 'Abandon dead-end subgoals to fold linked memories; review their Facts too. '
  + 'Run fact_prune_preview on one or more fact_frontier tips. Check prunable, shared_boundary, affected_subgoals and in-flight work. '
  + 'For blocked_by_dependents, assess downstream candidates in review_tips. Keep shared premises and seeds. '
  + 'Call fact_prune with selected IDs from prunable (max 64 per batch, tips first; preview again after each batch). '
  + 'fact_unprune restores Facts; subgoal changes persist.';

export function researchModeGuidance(mode, phase) {
  const strategy = strategies[mode];
  const both = phase === 'startup' || phase === 'control+audit';
  return [
    `Research mode: ${mode}. ${strategy.policy}`,
    (both || phase === 'control') && `30m control: check workers, subgoals and global memory. ${strategy.control} Then dispatch idle workers.`,
    (both || phase === 'audit') && `4h strategic audit: reassess the whole goal (fact_closure/fact_diff). ${strategy.audit}`,
    phase === 'event' && strategy.event,
    pruning,
  ].filter(Boolean).join(' ');
}
