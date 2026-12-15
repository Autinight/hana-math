const strategies = {
  default: {
    policy: 'Pursue promising routes in parallel; drop obsolete side branches. Keep alternatives with a concrete use.',
    control: 'Rebalance independent tasks by recent progress. Check superseded tips.',
    audit: 'Compare remaining gaps and keep distinct approaches with a credible next step. Retire redundant branches.',
    event: 'Use each handoff or new Fact to update the prospects of the affected routes.',
  },
  focused: {
    policy: 'Assess routes independently; focus idle workers on the most promising one, attacking the same key obstacle from different angles. Proactively fold lower-value single Facts or groups of correct Facts. Switch routes as evidence changes.',
    control: 'Name the bottleneck. Check which new Facts narrowed it. Redirect peripheral tasks when workers finish and review their tips.',
    audit: 'Challenge the current route against alternatives. If only peripheral lemmas accumulated, change the plan. Sweep the frontier for low-value branches.',
    event: 'Check whether the result closes a gap, replaces a branch, or changes the best route.',
  },
};

const pruning = 'Abandon dead-end subgoals to fold linked memories; review their Facts too. '
  + 'Run fact_prune_preview on one or more fact_frontier tips. Check prunable, shared_boundary, affected_subgoals and in-flight work. '
  + 'If blocked_by_dependents, assess downstream tips instead; review_tips are candidates only. Keep shared premises and seeds. '
  + 'When safe and warranted, pass to fact_prune only explicitly selected IDs (max 64 per batch, tips first; preview again after each batch). '
  + 'fact_unprune restores Facts, not subgoal changes. No quotas.';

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
