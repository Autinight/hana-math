// Global SDK tool declarations must stay distinct from legacy slot controls.
import lines from './lines.generated.mjs';
import { line } from './messages.mjs';
import { validateAgainstRawSchema } from './action-registry.mjs';

const text = { type: 'string', minLength: 1 };
const positive = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const bool = { type: 'boolean' };
const omit = (schema, keys) => Object.fromEntries(Object.entries(schema.properties).filter(([key]) => !keys.includes(key)));
export const names = { type: 'array', items: { ...text, maxLength: 64 }, uniqueItems: true };
export const capacity = positive;
const teamActions = ['status', 'spawn', 'steer', 'stop', 'doctor', 'result',
  'horizons_search', 'horizons_nominate', 'horizons_reviews', 'horizons_reply'];
const goalActions = ['status', 'resume', 'acknowledge', 'pause', 'stop', 'complete'];
export const teamBase = Object.freeze({
  math_team_main: 'math_project_main', math_team_goal: 'math_goal_main',
  math_team_subgoal: 'math_subgoal', math_child_subgoal: 'math_subgoal', math_team_explore: 'math_explore',
});
function tool(properties, required = ['action']) {
  return { type: 'object', additionalProperties: false, required, properties };
}
export function localSubgoalSchema(subgoal) {
  return tool({
    ...omit(subgoal, ['extraSeedFactIds', 'workers', 'maxRounds', 'maxAutomaticContinues', 'brief', 'message',
      'addAutomaticContinues', 'mode', 'outcome', 'force']),
    status: { anyOf: [{ type: 'string', enum: subgoal.properties.status.anyOf[0].enum.filter(value => value !== 'delegated') }, { type: 'null' }] },
    action: { type: 'string', enum: subgoal.properties.action.enum.filter(a => a !== 'delegate' && !a.startsWith('subproject_')) },
  });
}

export function teamTools(main, goal, subgoal, explore) {
  return {
    math_team_main: tool({
      ...omit(main, ['workerId', 'model', 'thinkingLevel']),
      action: { type: 'string', enum: teamActions },
      cursor: { type: 'string', minLength: 1, maxLength: 1024 },
      researcher: text, decision: { type: 'string', pattern: '^d[a-f0-9]{20}$' },
      task: text, guidance: text,
      all: bool, reassign: bool,
      subgoalId: { type: 'string', pattern: '^sg-[a-z0-9][a-z0-9-]{0,60}$' }, displayTitle: text,
      timeoutSeconds: { type: 'integer', minimum: 60, maximum: 900 },
      offset: { type: 'integer', minimum: 0, maximum: 1000000 },
      limit: { type: 'integer', minimum: 1, maximum: 64 },
    }),
    math_team_goal: tool({
      ...goal.properties, action: { type: 'string', enum: goalActions },
      goalId: { type: 'string', maxLength: 64 }, generation: positive,
    }),
    math_team_subgoal: tool({ ...omit(subgoal, ['workers']), researchers: names }),
    math_child_subgoal: localSubgoalSchema(subgoal),
    math_team_explore: tool(omit(explore, ['model', 'thinkingLevel'])),
    math_staffing: tool({
      action: { type: 'string', enum: ['read', 'authorize'] },
      projectId: text, expectedRevision: { ...positive, minimum: 0 },
      researchers: names, capacity, suspended: names,
    }, ['action', 'projectId']),
  };
}

export function teamInput(name, input, schema) {
  const clean = validateAgainstRawSchema(input, schema, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
  if (name === 'math_team_goal') {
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
