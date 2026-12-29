import { randomUUID } from 'node:crypto';
import { contextId } from '../context-service.mjs';
import { objectiveEvent, objectiveLeaderDuty as leaderDuty } from '../objective-tools.mjs';
import { readPages } from '../read-pages.mjs';
import { BASE, check, text } from './primitives.mjs';

const root = pid => `${BASE}/${contextId(pid)}/objectives`;
const file = (pid, id) => `${root(pid)}/${contextId(id)}.json`;
const notes = (pid, id) => `${root(pid)}/${id ? contextId(id) : 'project'}.md`;
const memory = (pid, id) => `${root(pid)}/${contextId(id)}`;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const newId = prefix => `${prefix}-${randomUUID().slice(0, 12)}`;

const send = (team, body) => team.map(member => ({ runId: member.attempt, text: typeof body === 'function' ? body(member) : body }));
const roster = view => [objectiveEvent('team', { members: view.members.join(', ') || 'None' }),
  objectiveEvent('leader', { leader: view.leader ?? 'None' })].join('\n');
const noteBody = notes => Buffer.byteLength(notes) > 128 * 1024 ? 'Read Objective Notes.' : notes;

function members(index, pid) {
  const assignments = Object.values(index.reservations);
  return assignments.filter(a => a.projectId === pid && a.kind === 'goal' && a.objectiveId && !a.stopping
    && index.grants[pid].members.some(m => m.id === a.person && m.membership === a.membership))
    .map(a => ({ ...a, romanName: index.people[a.person].romanName }));
}

function teamOf(row, assignments) {
  const team = assignments.filter(a => a.objectiveId === row.objectiveId);
  const { leaderLease, ...objective } = row;
  const leader = team.find(a => a.id === leaderLease)?.romanName ?? null;
  return { team, view: { ...objective, leader, members: team.map(a => a.romanName) } };
}

function requireMember(assignments, lease) {
  const active = assignments.find(a => a.id === lease.id && a.attempt === lease.attempt && a.version === lease.version
    && a.person === lease.person && a.objectiveId === lease.objectiveId && a.membership === lease.membership);
  check(active, 'POOL_ASSIGNMENT_STALE');
  return active;
}

// Team membership and point ownership are the same reservation. Only the
// designated lease is stored on the objective, never a second member list.
export function createObjectiveRecords({ store, pool }) {
  const readNotes = async (pid, id) => utf8.decode(await store.read(notes(pid, id)));
  const inTeam = (pid, fn) => pool.transaction(({ index }) => fn(members(index, pid)));
  async function create(pid, title, statement, guard) {
    const objectiveId = newId('obj');
    const row = { objectiveId, title, statement, leaderLease: null };
    await store.mkdir(memory(pid, objectiveId), true);
    await store.write(notes(pid, objectiveId), '');
    guard();
    await store.write(file(pid, objectiveId), JSON.stringify(row));
    return { objectiveId };
  }
  function ensureFreeExploration(pid, guard = () => {}) {
    return inTeam(pid, async () => {
      const title = 'Free Exploration';
      if (!(await list(pid)).some(row => row.title === title)) {
        await create(pid, title, objectiveEvent('freeExploration'), guard);
      }
    });
  }
  async function initialize(pid) {
    await store.write(notes(pid), '');
    await ensureFreeExploration(pid);
  }
  async function load(pid, id) {
    check(typeof id === 'string' && /^obj-[a-f0-9-]+$/.test(id), 'OBJECTIVE_NOT_FOUND');
    const row = await store.readJson(file(pid, id)).catch(error => {
      check(error.code !== 'ENOENT', 'OBJECTIVE_NOT_FOUND');
      throw error;
    });
    check(row.objectiveId === id && typeof row.title === 'string' && typeof row.statement === 'string', 'OBJECTIVE_RECORD_INVALID');
    return row;
  }
  async function list(pid) {
    const names = await store.list(root(pid));
    return Promise.all(names.filter(n => n.endsWith('.json')).sort().map(n => load(pid, n.slice(0, -5))));
  }
  async function summaries(pid, assignments) {
    return (await list(pid)).map(row => {
      const { statement, ...summary } = teamOf(row, assignments).view;
      return summary;
    });
  }
  async function entries(pid, id, args = {}, observe, cursor) {
    const base = memory(pid, id);
    const read = async name => {
      const item = await store.readJson(`${base}/${contextId(name)}.json`).catch(error => {
        check(error.code !== 'ENOENT' || !args.id, 'OBJECTIVE_MEMORY_NOT_FOUND');
        throw error;
      });
      check(item.id === name && typeof item.content === 'string', 'OBJECTIVE_RECORD_INVALID');
      const { workerId, ...entry } = item;
      return entry;
    };
    if (args.id) return { entry: await read(args.id) };
    const search = args.action === 'search';
    const { results, ...page } = search
      ? await observe('objective_memory_search', { objectiveId: id, query: args.query, ...(cursor && { cursor }) })
      : { results: (await store.list(base)).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)) };
    const rows = [];
    for (const key of results) rows.push(await read(key));
    if (!search) rows.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
    return { ...page, entries: rows };
  }
  let liveTeam;
  async function snapshot(pid, { includeMemory = true, dashboard = false } = {}) {
    const [projectNotes, state] = await Promise.all([readNotes(pid), pool.transaction(async ({ index }) => {
      const all = members(index, pid);
      const objectives = (await list(pid)).map(row => teamOf(row, all).view);
      const team = (!includeMemory || dashboard) && liveTeam && await liveTeam(pid, index, objectives, dashboard);
      return { objectives, ...(team && { team }) };
    })]);
    const objectives = await Promise.all(state.objectives.map(async row => ({ ...row,
      notes: await readNotes(pid, row.objectiveId),
      ...(includeMemory && { memory: (await entries(pid, row.objectiveId)).entries }) })));
    return { ...state, projectNotes, objectives };
  }
  async function context(lease, { includeNotes = true } = {}) {
    const { projectId: pid, objectiveId: id } = lease;
    return inTeam(pid, async all => {
      const member = requireMember(all, lease), row = await load(pid, id);
      return { ...teamOf(row, all).view, ...(row.leaderLease === member.id && { leaderDuty }),
        ...(includeNotes && { notes: noteBody(await readNotes(pid, id)) }) };
    });
  }
  async function writeNotes(path, args, guard) {
    let content = args.content;
    if (args.action === 'edit') {
      const { oldText, newText } = args;
      check(typeof oldText === 'string' && oldText.length > 0 && typeof newText === 'string', 'PROJECT_INVALID_INPUT');
      const before = utf8.decode(await store.read(path));
      const at = before.indexOf(oldText);
      check(at >= 0 && before.lastIndexOf(oldText) === at, 'NOTES_MATCH_NOT_UNIQUE');
      content = before.slice(0, at) + newText + before.slice(at + oldText.length);
    } else check(args.action === 'write', 'PROJECT_INVALID_INPUT');
    check(typeof content === 'string' && content.isWellFormed() && !content.includes('\0'), 'PROJECT_INVALID_INPUT');
    await store.writeGuarded(path, content, { guard });
    return { result: { saved: true } };
  }
  async function changeLeader(pid, row, all, name, guard, joined = []) {
    const { team } = teamOf(row, all);
    const next = team.find(a => a.romanName === name);
    check(!name || next, 'OBJECTIVE_MEMBER_REQUIRED');
    const previous = row.leaderLease;
    const changed = next && previous !== next.id;
    const recipients = team.filter(m => !joined.some(a => a.id === m.id));
    const handoff = changed && recipients.includes(next) && noteBody(await readNotes(pid, row.objectiveId));
    if (changed) {
      row.leaderLease = next.id;
      await store.writeGuarded(file(pid, row.objectiveId), JSON.stringify(row), { guard });
    }
    const { view } = teamOf(row, all);
    const result = { objectiveId: row.objectiveId, leader: view.leader };
    if (!changed && !joined.length) return { result };
    const update = [joined.length && objectiveEvent('joined', { joinedNames: joined.map(a => a.romanName).join(', ') }),
      roster(view)].filter(Boolean).join('\n');
    const messages = send(recipients, member => [update,
      changed && member.id === previous && objectiveEvent('demoted'),
      changed && member === next && leaderDuty, member === next && handoff,
    ].filter(Boolean).join('\n'));
    return { result, messages };
  }
  function reserved(pid, leases, leader) {
    return inTeam(pid, async all => {
      for (const lease of leases) requireMember(all, lease);
      return changeLeader(pid, await load(pid, leases[0].objectiveId), all, leader, () => {}, leases);
    });
  }
  function departed({ snapshot: lease, romanName, result }) {
    const { projectId: pid, objectiveId: id } = lease;
    return inTeam(pid, async all => {
      const row = await load(pid, id);
      const vacancy = row.leaderLease === lease.id;
      if (vacancy) {
        row.leaderLease = null;
        await store.writeGuarded(file(pid, id), JSON.stringify(row), { guard: () => {} });
      }
      const { view, team } = teamOf(row, all);
      const researcher = lease.romanName ?? romanName;
      const update = [objectiveEvent('left', { departedNames: researcher }), roster(view)].join('\n');
      const messages = send(team, update);
      const failed = result.state === 'not-started' || result.outcome === 'failed';
      const needsLeader = vacancy && team.length;
      if (!failed && !needsLeader) return { messages };
      const main = [
        failed && objectiveEvent('assignment', { researcher, outcome: result.outcome ?? result.state, objectiveTitle: `${id} · ${view.title}` }),
        needsLeader && objectiveEvent('vacancy', { objectiveId: id, members: view.members.join(', ') }),
        objectiveEvent('capacity', result),
      ].filter(Boolean).join('\n');
      return { messages, main };
    });
  }
  async function invoke(pid, lease, name, args, guard = () => {}, observe) {
    const { action } = args;
    const id = lease ? lease.objectiveId : args.objectiveId;
    const scope = [pid, lease?.attempt ?? 'main', name];
    const result = await inTeam(pid, async all => {
      guard();
      const member = lease && requireMember(all, lease);
      if (name === 'project_notes') {
        if (action === 'read') return { result: { content: await readNotes(pid) } };
        check(!member && action === 'write', 'ROLE_DENIED');
        return writeNotes(notes(pid), args, guard);
      }
      if (name === 'objective' && !member) {
        if (action === 'create') {
          text(args.title); text(args.statement);
          check(Buffer.byteLength(args.title) <= 160, 'PROJECT_INVALID_INPUT');
          return { result: await create(pid, args.title, args.statement, guard) };
        }
        if (action === 'list') {
          return { result: { objectives: await summaries(pid, all) } };
        }
      }
      const row = await load(pid, id);
      const { view, team } = teamOf(row, all);
      const leader = member && member.id === row.leaderLease;
      if (name === 'objective') {
        if (action === 'get') return { result: view };
        check(!member && action === 'update', 'ROLE_DENIED');
        check(args.title !== undefined || args.statement !== undefined, 'PROJECT_INVALID_INPUT');
        for (const field of ['title', 'statement']) {
          if (args[field] !== undefined) { text(args[field]); row[field] = args[field]; }
        }
        check(Buffer.byteLength(row.title) <= 160, 'PROJECT_INVALID_INPUT');
        await store.writeGuarded(file(pid, id), JSON.stringify(row), { guard });
        return { result: { objectiveId: id, updated: true }, messages: send(team, args.statement !== undefined
          ? objectiveEvent('revised', row) : objectiveEvent('renamed', row)) };
      }
      if (name === 'team' && !member && action === 'set_leader') return changeLeader(pid, row, all, args.leader, guard);
      if (name === 'objective_notes') {
        if (action === 'read') return { result: { content: await readNotes(pid, id) } };
        check(leader, 'ROLE_DENIED');
        return writeNotes(notes(pid, id), args, guard);
      }
      if (name === 'objective_report') {
        check(leader, 'ROLE_DENIED'); text(args.text);
        return { main: objectiveEvent('report', { ...row, leader: member.romanName, text: args.text }) };
      }
      if (name === 'objective_memory' && (action === 'read' || action === 'search')) return { readMemory: true };
      const standby = name === 'research_mode' && action === 'standby';
      if (member && (standby || name === 'objective_memory' && action === 'write')) {
        const content = standby ? objectiveEvent('standby', { researcher: member.romanName, reason: args.reason }) : args.content;
        text(content);
        const entry = { id: newId('m'), author: member.romanName, workerId: member.person, time: Date.now(), content };
        guard();
        await store.write(`${memory(pid, id)}/${entry.id}.json`, JSON.stringify(entry), true);
        if (standby) return { result: { autonomous: false } };
        return { result: { id: entry.id, saved: true }, messages: send(team.filter(a => a.id !== member.id),
          objectiveEvent('memory', entry)) };
      }
      check(false, 'ROLE_DENIED');
    });
    if (result.readMemory) {
      return { result: await readPages(scope, args, source => entries(pid, id, args, observe, source), async () => {
        if (lease) await inTeam(pid, all => requireMember(all, lease));
        guard();
      }) };
    }
    if (['get', 'list', 'read'].includes(action)) result.result = await readPages(scope, args, () => result.result, guard);
    return result;
  }
  return { initialize, ensureFreeExploration, context, reserved, departed, snapshot, load,
    assignments: pid => inTeam(pid, all => all),
    connectTeam(read) { liveTeam = read; },
    summaries: (pid, index) => summaries(pid, members(index, pid)),
    main: (pid, ...rest) => invoke(pid, null, ...rest), worker: (lease, ...rest) => invoke(lease.projectId, lease, ...rest) };
}
