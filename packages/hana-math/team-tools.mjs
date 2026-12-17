// Global SDK tool declarations must stay distinct from legacy slot controls.
import lines from './lines.generated.mjs';
import { line } from './messages.mjs';
import { validateAgainstRawSchema } from './action-registry.mjs';

const text = { type: 'string', minLength: 1 };
const positive = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const bool = { type: 'boolean' };
const omit = (schema, keys) => Object.fromEntries(Object.entries(schema.properties).filter(([key]) => !keys.includes(key)));
const described = (schema, key) => ({ ...schema, description: lines[key] });
export const names = described({ type: 'array', items: { ...text, maxLength: 64 }, uniqueItems: true }, 'rosterList');
export const capacity = described(positive, 'capacity');
const teamActions = ['status', 'spawn', 'steer', 'stop', 'doctor', 'result',
  'horizons_search', 'horizons_nominate', 'horizons_reviews', 'horizons_reply'];
const goalActions = ['status', 'resume', 'acknowledge', 'pause', 'stop', 'complete'];
export const teamBase = Object.freeze({
  math_team_main: 'math_project_main', math_team_goal: 'math_goal_main',
  math_team_subgoal: 'math_subgoal', math_child_subgoal: 'math_subgoal', math_team_explore: 'math_explore',
});
export function teamTools(main, goal, subgoal, explore) {
  function tool(description, properties, required = ['action']) {
    return { description, parameters: { type: 'object', additionalProperties: false, required, properties } };
  }
  return {
    math_team_main: tool(lines.teamMain, {
      ...omit(main, ['workerId', 'model', 'thinkingLevel']),
      action: { type: 'string', enum: teamActions },
      cursor: { type: 'string', minLength: 1, maxLength: 1024, description: 'Continue the same status or result observation.' },
      researcher: described(text, 'researcher'), decision: described({ type: 'string', pattern: '^d[a-f0-9]{20}$' }, 'decision'),
      task: described(text, 'giveTask'), guidance: described(text, 'advice'),
      all: described(bool, 'chooseAll'), reassign: described(bool, 'newTarget'),
      subgoalId: { type: 'string', pattern: '^sg-[a-z0-9][a-z0-9-]{0,60}$' }, displayTitle: text,
      timeoutSeconds: described({ type: 'integer', minimum: 60, maximum: 900 }, 'teamTimeout'),
      offset: described({ type: 'integer', minimum: 0, maximum: 1000000 }, 'teamOffset'),
      limit: described({ type: 'integer', minimum: 1, maximum: 64 }, 'teamLimit'),
    }),
    math_team_goal: tool(lines.teamGoal, {
      ...omit(goal, []), action: { type: 'string', enum: goalActions },
      goalId: { type: 'string', maxLength: 64 }, generation: positive,
    }),
    math_team_subgoal: tool(lines.teamSubgoal, { ...omit(subgoal, ['workers']), researchers: described(names, 'childSelection') }),
    math_child_subgoal: tool(lines.childSubgoal, {
      ...omit(subgoal, ['extraSeedFactIds', 'workers', 'maxRounds', 'maxAutomaticContinues', 'brief', 'message',
        'addAutomaticContinues', 'mode', 'outcome', 'force']),
      action: described({ type: 'string', enum: subgoal.properties.action.enum.filter(a => a !== 'delegate' && !a.startsWith('subproject_')) }, 'childAction'),
    }),
    math_team_explore: tool(lines.teamExplore, omit(explore, ['model', 'thinkingLevel'])),
    math_staffing: tool(lines.roster, {
      action: { type: 'string', enum: ['read', 'authorize'], description: lines.rosterRead },
      projectId: text, expectedRevision: described({ ...positive, minimum: 0 }, 'expectedRevision'),
      researchers: names, capacity, suspended: described(names, 'rosterSuspended'),
    }, ['action', 'projectId']),
  };
}

export function teamInput(input, def) {
  const clean = validateAgainstRawSchema(input, def.parameters, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
  if (def.parameters.properties.action.enum === goalActions) {
    const allowed = { status: [], resume: [], pause: [], stop: ['force'],
      acknowledge: ['goalId', 'generation', 'controlAt', 'auditAt'], complete: ['goalId', 'generation', 'factIds', 'narrative'] };
    const keys = new Set(['action', 'projectId', ...allowed[clean.action]]);
    if (Object.keys(clean).some(key => !keys.has(key))) throw Object.assign(new Error('Fields do not match this Goal action.'),
      { code: 'RESEARCH_TOOL_INVALID_INPUT' });
  }
  return clean;
}

export function teamError(code, action) {
  const key = ({
    POOL_ACCESS_DENIED: 'unauthorizedStaffing', POOL_ROSTER_REQUIRED: action === 'delegate' ? 'childRequired' : 'noRoster', POOL_INVALID_CAPACITY: 'noCapacity',
    POOL_NAME_UNAVAILABLE: action === 'delegate' ? 'childDenied' : 'unmatched', POOL_CONFLICT: 'conflict', POOL_INVALID_STOP: 'invalidStop',
    POOL_DECISION_REQUIRED: 'decisionRequired', POOL_DECISION_CONFLICT: 'decisionConflict',
    POOL_DECISION_STALE: action === 'stop' ? 'staleStop' : 'decisionRequired',
    POOL_LEGACY_DENIED: 'unconfirmedStaffing',
  })[code];
  return key && lines[key];
}

export function teamReceipt(result) {
  const key = ({
    refused: 'refused', started: 'startedAssignment', 'not-started': 'startReleased',
    unconfirmed: result.assignment ? 'startUnknown' : null, pending: 'reassignmentPending',
    accepted: result.assignment ? 'acceptedAssignment' : 'adviceAccepted',
  })[result.state];
  if (!key || !result.researcher) return result;
  return { ...result, message: line(key, { ...result, romanName: result.researcher, assignmentLabel: result.version }) };
}
