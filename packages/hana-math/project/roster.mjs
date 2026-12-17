import { check, fields, assertNotSuperseded, isProjectSuperseded, projectWorkerPolicy } from './primitives.mjs';
import { readAvatarAttachment } from '../session-attachments.mjs';
import { publicResearcher } from '../private-pool.mjs';
import { contextId } from '../context-service.mjs';
import { line, message, referenceText, substitute } from '../messages.mjs';
import templates from '../messages.generated.mjs';

export function teamText({ researchers, capacity, remaining }) {
  const [head, row, points] = templates.M2[0].split('\n');
  return [researchers.length ? head : line('empty'),
    ...researchers.map(({ romanName, description, cost, status }) =>
      substitute(row, { romanName, brief: description, cost, availability: status }, 'M2')),
    substitute(points, { capacity, remaining }, 'M2')].join('\n');
}

export function reviewText(projectId, mode, info, { combined = false } = {}) {
  const { generation, goalId, auditAt, controlAt } = info;
  const dueLines = [controlAt != null && line('control', { controlAt }), auditAt != null && line('audit', { auditAt })]
    .filter(Boolean).join('\n');
  const text = message('M3', { projectId, goalId, generation, strategy: line(mode), dueLines }).replace('through math_goal_main.', 'through math_team_goal.');
  return (combined ? text.slice(text.indexOf('Goal ')) : text).split('\n').slice(0, dueLines ? undefined : 2).join('\n');
}

export function createProjectRoster({ sdk, pool, directorAccess, get, projects, store, location, getGoals, live, openForBusiness, authorizeOperator, reconcileLease }) {
  function privateProjectList() {
    return [...projects.values()].filter(p => p.meta.schemaVersion === 2 && !isProjectSuperseded(p.meta)
      && p.meta.state === 'ready').map(({ meta: m }) => ({ projectId: m.projectId, title: m.title }));
  }

  function guardFor(p, checkSource) {
    const state = p.meta.state, main = p.meta.main, session = main?.sessionId, path = main?.sessionPath;
    const goalState = () => getGoals()?.diagnostic(p.meta.projectId);
    const before = goalState();
    const guard = () => {
      live(p); checkSource(); assertNotSuperseded(p);
      const goal = goalState();
      check(p.meta.schemaVersion === 2 && p.meta.state === state && p.meta.main === main && main?.sessionId === session
        && main?.sessionPath === path && !p.rebindingMain && !p.recoveringSetup && goal?.generation === before?.generation
        && goal?.state === before?.state, 'POOL_CONFLICT');
    };
    guard(); return guard;
  }
  async function readRoster(p, ui = false) {
    const { projectId, parentProjectId } = p.meta;
    const roster = await pool.roster(projectId, { operator: ui }).catch(error => {
      if (error.code !== 'POOL_ROSTER_REQUIRED') throw error;
      return { revision: 0, authorized: false, researchers: null };
    });
    if (ui) {
      if (parentProjectId) {
        const parent = await pool.roster(parentProjectId);
        roster.eligible = parent.researchers.map(r => r.romanName);
        roster.capacity = parent.capacity;
        roster.shared = true;
      }
      roster.researchers ??= [];
    }
    return roster;
  }
  function publicProject(p) {
    const m = p.meta;
    return { projectId: m.projectId, ...(m.title && { title: m.title }), state: m.state, startup: m.startup,
      researchMode: m.researchMode ?? 'default', workerPolicy: projectWorkerPolicy(m), error: m.error,
      ...(m.parentProjectId && { parentProjectId: m.parentProjectId, parentSubgoalId: m.parentSubgoalId }),
      ...(m.referenceProjects && { referenceProjects: m.referenceProjects }),
      persistenceFailed: p.persistenceFailed, theoremEstablished: false };
  }

  async function status(p) {
    const team = await readRoster(p);
    return { ...publicProject(p), ...team };
  }

  async function privateProjectSettings(action, input, checkSource) {
    const p = get(contextId(input.projectId));
    check(p.meta.schemaVersion === 2 && p.meta.state === 'ready', 'POOL_ACCESS_DENIED');
    const guard = guardFor(p, checkSource);
    if (action === 'read') {
      fields(input, ['projectId']);
      const roster = await readRoster(p, true);
      guard(); return roster;
    }
    check(action === 'authorize', 'POOL_INVALID_INPUT');
    return pool.authorize(input, { actor: 'operator', guard, recheck: checkSource, parentProjectId: p.meta.parentProjectId });
  }
  async function withStaffingDirector(context, run) {
    check(typeof directorAccess?.withStaffingDirector === 'function', 'POOL_ACCESS_DENIED');
    await authorizeOperator(context);
    return directorAccess.withStaffingDirector(context, (actor, confirm) => run({
      actor: 'director', agentId: actor.agentId, bindingRevision: actor.revision,
      async recheck() { await authorizeOperator(context); await confirm(); openForBusiness(); },
    }));
  }
  function researcher(action, input, context) {
    return withStaffingDirector(context, async authority => {
      if (action === 'check') {
        fields(input, ['romanName']);
        const result = await pool.checkProfile(input.romanName);
        await authority.recheck();
        return result;
      }
      const { romanName: name, expectedRevision, avatarFileId, ...changes } = input;
      if (action === 'create') {
        check(expectedRevision === undefined, 'POOL_INVALID_INPUT');
        changes.romanName = name;
      } else {
        check(Number.isSafeInteger(expectedRevision) && expectedRevision > 0, 'POOL_INVALID_INPUT');
        if (action === 'retire') fields(input, ['romanName', 'expectedRevision']);
        else check(action === 'update' && (avatarFileId || Object.keys(changes).length), 'POOL_INVALID_INPUT');
      }
      if (avatarFileId) {
        changes.avatarDataUrl = await readAvatarAttachment(sdk, context, avatarFileId);
        await authority.recheck();
      }
      const target = action === 'create' ? { expectedRevision: 0 } : { targetName: name, expectedRevision, retire: action === 'retire' };
      const { romanName, revision, cost } = await pool.saveProfile({ ...target, changes }, { ...authority, guard: openForBusiness, reconcileLease });
      const outcome = { create: 'created', update: 'updated', retire: 'retired' }[action];
      return { [outcome]: true, romanName, revision, cost };
    });
  }
  function staffing(action, input, context) {
    return withStaffingDirector(context, async authority => {
      const p = get(contextId(input.projectId));
      check(p.meta.schemaVersion === 2 && (p.meta.state === 'ready' || action === 'initial' && p.meta.state === 'queued'), 'POOL_ACCESS_DENIED');
      const guard = guardFor(p, () => {});
      async function recheck() { await authority.recheck(); guard(); }
      if (action === 'read') {
        fields(input, ['projectId']);
        const roster = await readRoster(p);
        await recheck(); return roster;
      }
      check(['authorize', 'initial'].includes(action), 'POOL_INVALID_INPUT');
      return pool.authorize(input, { ...authority, guard, recheck, parentProjectId: p.meta.parentProjectId });
    });
  }
  async function update({ projectId, reason, memberId }) {
    const p = projects.get(projectId), main = p?.meta.main;
    const controller = getGoals();
    if (!main?.privatePool || !controller?.isActive(projectId) || p.meta.startup?.state !== 'accepted') return;
    const epoch = controller.peekState(projectId)?.generation;
    const guard = () => p.meta.main === main && !p.rebindingMain && !isProjectSuperseded(p.meta)
      && controller.isActive(projectId) && controller.peekState(projectId)?.generation === epoch;
    const render = async () => {
      if (!guard()) return null;
      const team = await pool.roster(projectId);
      if (!guard()) return null;
      if (reason === 'capacity') return line('limitChange', team);
      if (reason === 'member') {
        const name = await pool.transaction(async ({ index }) => index.people[memberId]?.romanName);
        const row = team.researchers.find(r => r.romanName === name);
        if (!row || !guard()) return null;
        return line('update', { ...row, availability: row.status, brief: row.description });
      }
      return line('changes') + '\n' + teamText(team);
    };
    const text = await render();
    if (text && guard()) controller.rosterChanged(projectId, { text, confirm: async () => text === await render() });
  }
  async function kickoff(p, info) {
    const { projectId, referenceProjects, researchMode = 'default', parentProjectId, parentSubgoalId, subprojectMeta } = p.meta;
    const [{ problem }, { rows, capacity, remaining }] = await Promise.all([
      store.readJson(location(p, 'input.json')),
      pool.transaction(({ index }) => pool.team(index, projectId)),
    ]);
    const researchers = rows.map(publicResearcher);
    const work = [];
    for (const { active, member, romanName } of rows) {
      if (active?.kind !== 'goal' || active.membership !== member.membership) continue;
      const task = active.switching?.previous ?? active;
      const state = active.stopping ? 'stopping' : active.state === 'unknown' ? 'unconfirmed' : 'busy';
      work.push([romanName, 'Assignment ' + task.version, task.title, task.subgoalId, state].filter(Boolean).join(' · '));
    }
    const policy = projectWorkerPolicy(p.meta);
    return [message('M1', { projectId, objective: problem }), teamText({ researchers, capacity, remaining }),
      work.length ? line('outstanding', { currentWork: work.join('\n') }) : null,
      parentProjectId && line('childObjective', { parentProjectId, subgoalId: parentSubgoalId }),
      parentProjectId && (subprojectMeta.seedFactIds.length
        ? line('childSeeds', { seedIds: subprojectMeta.seedFactIds.join(', ') }) : line('noSeeds')),
      parentProjectId && line('child'),
      policy && line('limits', { roundLimit: policy.maxRounds || 'unlimited', seconds: policy.roundTimeoutSeconds,
        delay: policy.roundDelaySeconds, failureLimit: policy.maxConsecutiveFailures || 'disabled' }),
      referenceText(referenceProjects),
      info && reviewText(projectId, researchMode, info, { combined: true })].filter(Boolean).join('\n\n');
  }
  return { privateProjectList, privateProjectSettings, staffing, researcher, kickoff, publicProject, status, update };
}
