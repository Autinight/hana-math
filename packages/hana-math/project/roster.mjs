import { check, fields, assertNotSuperseded, isProjectSuperseded } from './primitives.mjs';
import { readAvatarAttachment } from '../session-attachments.mjs';
import { objectiveEvent } from '../objective-tools.mjs';
import { objectiveSessionInstructions } from '../profile-service.mjs';
import { contextId } from '../context-service.mjs';
import { line, referenceText } from '../messages.mjs';
import { SESSION_PROMPT_BYTES } from '../verification-report.mjs';

export function teamText({ researchers, capacity, remaining }) {
  return ['Research team', !researchers.length && line('empty'),
    ...researchers.map(({ romanName, description, cost, status }) =>
      `${romanName} · ${description} · Cost ${cost} · ${status}`),
    `Available capacity: ${remaining} / ${capacity}`].filter(Boolean).join('\n');
}

export function strategyText(mode) {
  return objectiveEvent(mode === 'focused' ? 'focusedStrategy' : 'defaultStrategy');
}

export function currentWork({ objectives }) {
  return objectives.map(({ objectiveId, title, statement, leader, members, notes }) =>
    `Objective ${objectiveId} · ${title}\n${statement}\nTeam: ${members.join(', ') || 'none'}\nLeader: ${leader || 'none'}`
      + (notes ? `\nObjective Notes: ${notes}` : '')).join('\n\n') || 'none';
}

export function restoredContext() {
  return objectiveEvent('mainRestored');
}

export function createProjectRoster({ sdk, pool, directorAccess, get, projects, store, location, getGoals, live, openForBusiness, authorizeOperator, reconcileLease, objectiveContext, referenceReader }) {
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
    const { projectId } = p.meta;
    const roster = await pool.roster(projectId, { operator: ui }).catch(error => {
      if (error.code !== 'POOL_ROSTER_REQUIRED') throw error;
      return { revision: 0, authorized: false, researchers: null };
    });
    if (ui) roster.researchers ??= [];
    return roster;
  }
  function publicProject(p) {
    const m = p.meta;
    return { projectId: m.projectId, ...(m.title && { title: m.title }), state: m.state, startup: m.startup,
      researchMode: m.researchMode ?? 'default', error: m.error,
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
    return pool.authorize(input, { actor: 'operator', guard, recheck: checkSource });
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
      return pool.authorize(input, { ...authority, guard, recheck });
    });
  }
  async function update({ projectId, reason, memberId }) {
    const p = projects.get(projectId), main = p?.meta.main;
    const controller = getGoals();
    if (!main?.privatePool || !controller || p.meta.startup?.state !== 'accepted') return;
    const goal = controller.peekState(projectId);
    if (!goal.generation || goal.state === 'completed') return;
    const guard = () => p.meta.main === main && !p.rebindingMain && !isProjectSuperseded(p.meta)
      && controller.peekState(projectId)?.generation === goal.generation;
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
    if (text && guard()) await controller.rosterChanged(projectId, { text, confirm: async () => text === await render() });
  }
  async function handoff(p) {
    const { projectId, researchMode = 'default' } = p.meta;
    // Main handoff (newMain): send only role duty, project header, strategy, mounted reference locators,
    // and on-demand tool recovery guidance. Never inline Project Notes, objectives, or research history.
    const [team, referenceProjects] = await Promise.all([
      pool.roster(projectId),
      referenceReader.getObjectiveMounted(projectId),
    ]);
    check(team?.researchers, 'POOL_ROSTER_REQUIRED');
    const references = referenceText(referenceProjects);
    const refLine = references && Buffer.byteLength(references) <= 4096
      ? references
      : (referenceProjects?.length ? 'Read-only references: math_reference_read (action: "list")' : '');
    const title = typeof p.meta.title === 'string' && p.meta.title.trim() ? Array.from(p.meta.title.trim()).slice(0, 128).join('') : '';
    return [
      objectiveSessionInstructions('main'),
      `Project ${projectId}${title ? ` · ${title}` : ''}`,
      [strategyText(researchMode), refLine].filter(Boolean).join('\n'),
      restoredContext(),
    ].filter(Boolean).join('\n\n');
  }
  async function kickoff(p, info) {
    const { projectId, researchMode = 'default' } = p.meta;
    const isInitial = Boolean(info) || p.meta.startup?.state === 'skipped';
    if (!isInitial) return handoff(p);
    const [{ problem, operatorProfile }, context, referenceProjects] = await Promise.all([
      store.readJson(location(p, 'input.json')),
      objectiveContext(projectId),
      p.recoveringSetup
        ? referenceReader.assertObjectiveReferences(p.meta.referenceProjects ?? []).then(() => p.meta.referenceProjects ?? [])
        : referenceReader.getObjectiveMounted(projectId),
    ]);
    check(context.team.researchers, 'POOL_ROSTER_REQUIRED');
    const prefix = [objectiveSessionInstructions('main'), `Project ${projectId} · Goal\n${problem}`,
      `Operator instructions\n${operatorProfile ?? line('noPreferences')}`,
      teamText(context.team),
      [strategyText(researchMode), 'math_material_read: PROBLEM.md, OPERATOR.md, skills', referenceText(referenceProjects)]
        .filter(Boolean).join('\n')].filter(Boolean).join('\n\n');
    const available = SESSION_PROMPT_BYTES - Buffer.byteLength(prefix) - 512;
    const work = currentWork(context);
    return prefix + '\n\n' + (Buffer.byteLength(work) <= available ? work : 'objective.list');
  }
  return { privateProjectList, privateProjectSettings, staffing, researcher, kickoff, handoff, publicProject, status, update };
}
