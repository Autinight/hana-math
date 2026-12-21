import { exact, id, liveChannels } from './live-protocol.mjs';

const PREFIX = '/workspace-monitor';
const GENERATION = 'x-hana-math-monitor-generation';
export const WORKSPACE_POLL_INTERVAL_MS = 8000;
const LABEL = { idle: '当前没有正在推进的研究', unavailable: '研究状态暂不可用', unsupported: '当前版本无法连接实时研究看板',
  pending: '正在确认研究状态', active: '正在跟踪研究', snapshot: '只读快照', saved: '当前已保存结果（只读）' };
const TABS = { overview: '/api/overview', graph: '/api/factgraph', memory: '/api/channels' };
const channelNames = new Set(liveChannels);
const PROJECT_STATES = new Set(['active', 'paused', 'stopped', 'completed', 'blocked', 'idle']);
const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;
const object = v => !!v && typeof v === 'object' && !Array.isArray(v) && !Object.hasOwn(v, 'error');
const readable = scope => scope.state === 'active' || scope.state === 'snapshot' || scope.state === 'saved';
const epochMs = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
const same = (a, b) => !!a && !!b && a.state === b.state && a.projectId === b.projectId && a.generation === b.generation
  && (a.state !== 'snapshot' || a.endedAt === b.endedAt && a.projectName === b.projectName)
  && (a.state !== 'saved' || a.asOf === b.asOf);
const refusal = () => new Error('Workspace monitor unavailable');
const STAGE = { sdk: 'SDK 就绪', discovery: '发现 GET', business: '业务读取', verify: '最终代次复核' };
const SDK_NOT_READY = `${LABEL.unavailable} · SDK 未就绪，尚未发请求`;
const REASON = { missing: '未收到 HTTP 响应', invalid: '响应无法使用',
  unavailable: '服务返回不可用', deadline: '超过时限', other: '未完成', busy: '项目正忙，看板会自动重试' };
const IPC_CAPACITY = new Map([['directories', 'IPC 目录数已达上限'], ['bytes', 'IPC 存储字节数已达上限'], ['entries', 'IPC 条目数已达上限']]);
const httpCode = value => Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
function failureText(stage, reason, code = null) {
  if (reason === 'sdk') return SDK_NOT_READY;
  const detail = reason === 'http' ? `HTTP ${code}${code === 403 ? '（请求被拒绝）' : code === 409 ? '（读取未获确认）' : ''}`
    : `${code === null ? '' : `HTTP ${code}：`}${REASON[reason] ?? IPC_CAPACITY.get(reason)}`;
  return `${LABEL.unavailable} · ${STAGE[stage]}：${detail}`;
}
export const workspaceSdkUnavailable = Object.freeze({ state: 'unavailable', text: failureText('sdk', 'sdk') });
const comparable = value => JSON.stringify(value, (_, part) => object(part)
  ? Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]])) : part);

function parseProjects(list) {
  if (!Array.isArray(list) || list.length < 2 || list.length > 32) return null;
  const out = [], seen = new Set();
  for (const item of list) {
    if (!object(item) || !id(item.projectId) || seen.has(item.projectId)) return null;
    if (item.role !== 'parent') return null;
    if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 96) return null;
    if (!PROJECT_STATES.has(item.state)) return null;
    if (Object.hasOwn(item, 'subgoalId') && !(typeof item.subgoalId === 'string' && SUBGOAL_ID.test(item.subgoalId))) return null;
    seen.add(item.projectId);
    out.push(Object.freeze({
      projectId: item.projectId, role: item.role, label: item.label, state: item.state,
      ...(Object.hasOwn(item, 'subgoalId') ? { subgoalId: item.subgoalId } : {}),
    }));
  }
  return Object.freeze(out);
}

function discovery(value) {
  if (!object(value)) throw refusal();
  if (value.state === 'idle' || value.state === 'unavailable') return { state: value.state };
  if (!readable(value) || !id(value.projectId) || !id(value.generation)) throw refusal();
  const hasProjects = Object.hasOwn(value, 'projects');
  const projects = hasProjects ? parseProjects(value.projects) : null;
  if (hasProjects && !projects) throw refusal();
  const { state, projectId, generation } = value;
  if (state === 'active') return Object.freeze({ state, projectId, generation, ...(projects ? { projects } : {}) });
  if (state === 'saved') {
    if (!exact(value, ['state', 'projectId', 'generation', 'asOf', ...(hasProjects ? ['projects'] : [])])
      || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(projectId)
      || generation.includes(',') || !epochMs(value.asOf)) throw refusal();
    return Object.freeze({ state, projectId, generation, asOf: value.asOf, ...(projects ? { projects } : {}) });
  }
  const named = Object.hasOwn(value, 'projectName'), { endedAt, projectName } = value;
  if (!exact(value, ['state', 'projectId', 'generation', 'endedAt', ...(named ? ['projectName'] : []), ...(hasProjects ? ['projects'] : [])])
    || !epochMs(endedAt) || (named && typeof projectName !== 'string')) throw refusal();
  return Object.freeze({ state, projectId, generation, endedAt, ...(named ? { projectName } : {}), ...(projects ? { projects } : {}) });
}

function checked(tab, value) {
  if (!object(value)) throw refusal();
  if (tab === 'overview') {
    if (!object(value.facts_by_author) || !object(value.verdicts)) throw refusal();
    if (Object.hasOwn(value, 'collaboration')) {
      const c = value.collaboration;
      if (c !== null && (!object(c) || !Array.isArray(c.objectives) || c.objectives.some(o =>
        !object(o) || !Array.isArray(o.members) || !Array.isArray(o.memory)))) throw refusal();
    } else if (!object(value.channel_counts)) throw refusal();
  }
  if (tab === 'graph' && (!Array.isArray(value.nodes) || !Array.isArray(value.edges))) throw refusal();
  if (tab === 'memory' && (!Array.isArray(value.channels) || value.channels.some(c => !object(c) || !channelNames.has(c.kind))
    || new Set(value.channels.map(c => c.kind)).size !== value.channels.length)) throw refusal();
  if (tab === 'entries' && !Array.isArray(value.entries)) throw refusal();
  return value;
}

// The workspace surface supplies clear/render/status and invokes select on a
// tab or channel change. No project or session input is accepted from the view.
// A render is a synchronous commit; clear must remove *all* prior data and
// selection UI. Keep fact/entry selection on same-scope commits (sameScope is
// indicated by the absence of a preceding clear); unchanged panels aren't rendered.
// graphValidated is a non-rendering witness for the current graph read, even on a cache hit.
// The workspace entry supplies the Host's authenticated App route transport.
// This controller must not choose a different transport on its own.
export function createWorkspaceMonitor(transport, { clear, render, status, graphValidated, projects: onProjects, synced: onSynced }, {
  visibility = globalThis.document, lifecycle = globalThis.window, setTimer = setTimeout, clearTimer = clearTimeout,
  interval = WORKSPACE_POLL_INTERVAL_MS, deadline = 30000, initialTab = 'overview',
} = {}) {
  if (typeof transport?.ready !== 'function' || typeof transport?.fetch !== 'function') {
    clear();
    status({ state: 'unsupported', text: LABEL.unsupported });
    return Object.freeze({ select() {}, selectProject() { return Promise.resolve(false); }, dispose() {} });
  }
  let stopped = false, pageVisible = true, life = null;
  let tab = Object.hasOwn(TABS, initialTab) ? initialTab : 'overview', channel = null, selection = 0;
  let collaborative;
  let scope = null, dataCache = new Map(), visibleData = null, lastStatus = null, lastProjectsKey = '', firstFailure = null, consecutiveFailures = 0;
  let selectToken = 0, selectAbort = null;
  const packetRawText = new WeakMap();

  function publishProjects(list, currentProjectId) {
    if (typeof onProjects !== 'function') return;
    const items = Array.isArray(list) && list.length >= 2 ? list : [];
    const key = JSON.stringify([currentProjectId ?? null, items]);
    if (key === lastProjectsKey) return;
    lastProjectsKey = key;
    onProjects(items, currentProjectId ?? null);
  }
  function publish(state, detail, showFailure = true) {
    if (state === 'idle' || (readable({ state }) && !detail)) firstFailure = null;
    else if (detail && !readable({ state })) firstFailure = detail;
    const text = (showFailure && (detail || (!readable({ state }) && state !== 'idle' ? firstFailure : null))) || LABEL[state];
    if (lastStatus?.state === state && lastStatus.text === text) return;
    lastStatus = { state, text };
    status({ state, text });
  }
  function clearScope(state, detail, showFailure, { keepProjects = false } = {}) {
    if (scope || visibleData) clear();
    scope = null;
    collaborative = undefined;
    channel = null;
    dataCache = new Map();
    visibleData = null;
    consecutiveFailures = 0;
    if (!keepProjects) publishProjects([], null);
    publish(state, detail, showFailure);
  }

  function alive(l) { return life === l && !stopped && pageVisible && !visibility.hidden; }
  async function packet(l, signal, control, path, validate, generation) {
    if (!alive(l) || signal.aborted) throw refusal();
    let response;
    try {
      response = await transport.fetch(PREFIX + path, { method: 'GET', cache: 'no-store', signal,
        ...(generation === undefined ? {} : { headers: { [GENERATION]: generation } }) });
    } catch { throw control.fail('missing'); }
    if (!alive(l) || signal.aborted) throw refusal();
    const code = httpCode(response?.status);
    if (!response?.ok) {
      if (response?.ok === false && code === 409 && control.stage === 'business' && generation !== undefined) {
        let busy = false, capacity;
        try {
          const value = await response.json();
          busy = exact(value, ['state', 'reason']) && value.state === 'unavailable' && value.reason === 'project_busy';
          if (exact(value, ['state', 'reason', 'resource']) && value.state === 'unavailable'
            && value.reason === 'ipc_capacity' && IPC_CAPACITY.has(value.resource)) capacity = value.resource;
        } catch { /* Untyped or unreadable conflict stays a generic 409. */ }
        // Parsing shares the existing deadline. A late body/rejection cannot
        // classify an expired or suspended read or schedule another poll.
        if (!alive(l) || signal.aborted) throw refusal();
        if (busy) { control.busy = true; throw control.fail('busy'); }
        if (capacity) { control.capacity = capacity; throw control.fail(capacity); }
      }
      if (code === 403) control.forbidden = true;
      throw code === null ? control.fail('missing') : control.fail('http', code);
    }
    try {
      let result, rawText = null;
      if (typeof response.text === 'function') {
        rawText = await response.text();
        if (!alive(l) || signal.aborted) throw refusal();
        result = JSON.parse(rawText);
      } else {
        result = await response.json();
        if (!alive(l) || signal.aborted) throw refusal();
      }
      const checked = validate(result);
      if (rawText !== null && checked && typeof checked === 'object') packetRawText.set(checked, rawText);
      // The identical 200 packet cannot distinguish bootstrap from selection.
      if (path === '/current' && checked.state === 'unavailable') control.note('unavailable', code);
      return checked;
    } catch { throw control.fail('invalid', code); }
  }
  function applyDiscovery(next, detail) {
    if (next.state === 'idle') {
      consecutiveFailures = 0;
      clearScope('idle');
      return false;
    }
    if (!readable(next)) {
      if (visibleData && scope && ++consecutiveFailures < 3) {
        publish(scope.state, `${LABEL[scope.state]} · 正在重试同步`);
        return false;
      }
      clearScope(next.state, next.state === 'unavailable' ? detail : undefined);
      return false;
    }
    if (!same(scope, next)) {
      clearScope('pending', undefined, true, { keepProjects: Boolean(next.projects?.length) });
      scope = next;
    }
    publishProjects(next.projects, next.projectId);
    return true;
  }

  async function read(l, signal, control) {
    if (!l.ready) {
      try { await transport.ready(); } catch { throw control.fail('sdk'); }
      if (!alive(l) || signal.aborted) return;
      l.ready = true;
    }
    const readCurrent = () => packet(l, signal, control, '/current', discovery);
    control.stage = 'discovery';
    const next = await readCurrent();
    if (!alive(l) || signal.aborted || !applyDiscovery(next, control.first)) return;
    let target = tab;
    const requested = channel, stamp = selection;
    control.stage = 'business';
    const readTab = (url, view) => packet(l, signal, control, url, value => checked(view, value), next.generation);
    // Both notebook and team use one authorized overview. A generation change
    // can land directly on the notebook, before an overview has been read.
    let data;
    if (target === 'memory' && collaborative !== false) {
      data = await readTab(TABS.overview, 'overview');
      if (Object.hasOwn(data, 'collaboration')) target = 'overview';
      else data = undefined;
    }
    data ??= await readTab(TABS[target], target);
    let selectedChannel = null, entries = null, entriesRaw = null;
    if (target === 'memory' && stamp === selection) {
      selectedChannel = data.channels.find(row => row.kind === requested)?.kind ?? data.channels[0]?.kind ?? null;
      if (selectedChannel) {
        const entriesPacket = await readTab(`/api/channel/${selectedChannel}`, 'entries');
        entries = entriesPacket.entries;
        entriesRaw = packetRawText.get(entriesPacket) ?? null;
      }
    }
    // Buffer the payload. A response can have been valid when issued yet arrive
    // after a generation transition. Only commit after a fresh route witness.
    control.stage = 'verify';
    const latest = await readCurrent();
    if (!alive(l) || signal.aborted) return;
    if (!same(next, latest)) {
      // The backend selects active before terminal history. Recheck either kind
      // before delivery; do not keep or resurrect the outgoing tab's data.
      if (applyDiscovery(latest, control.first)) control.again = true;
      return;
    }
    if (stamp !== selection || !same(scope, next)) return;
    if (target === 'overview') collaborative = Object.hasOwn(data, 'collaboration');
    if (target === 'memory') { collaborative = false; channel = selectedChannel; }
    const prior = dataCache.get(target);
    const dataRaw = packetRawText.get(data) ?? null;
    const sameDataRaw = dataRaw !== null && prior?.dataRaw === dataRaw;
    const sameEntriesRaw = entriesRaw !== null && prior?.channel === selectedChannel && prior?.entriesRaw === entriesRaw;
    const dataComp = sameDataRaw ? prior.data : comparable(data);
    const entriesComp = sameEntriesRaw ? prior.entries : comparable(entries);
    const fresh = { data: dataComp, dataRaw, channel: selectedChannel, entries: entriesComp, entriesRaw };
    const changes = { data: prior?.data !== fresh.data, channel: prior?.channel !== fresh.channel,
      entries: prior?.entries !== fresh.entries || prior?.channel !== fresh.channel };
    // Do not recreate a chart or text nodes merely because a poll completed.
    // A channel count can update without replacing the entry body being read.
    if (changes.data || changes.channel || changes.entries) {
      render({ scope: next, tab: target, data, channel: selectedChannel, entries, changes });
      dataCache.set(target, fresh);
      visibleData = true;
    }
    if (target === 'graph') graphValidated?.(next, data);
    publishProjects(latest.projects, latest.projectId);
    onSynced?.(latest);
    consecutiveFailures = 0;
    publish(next.state);
  }

  function enqueue(l) {
    if (!alive(l)) return;
    if (l.poll !== undefined) { clearTimer(l.poll); l.poll = undefined; }
    if (l.running) { l.queued = true; return; }
    l.running = true;
    l.queued = false;
    const abort = l.abort = new AbortController();
    const control = { again: false, busy: false, forbidden: false, superseded: false, stage: 'sdk', first: null,
      note(reason, code) { this.first ??= failureText(this.stage, reason, code); },
      fail(reason, code) { this.note(reason, code); return refusal(); } };
    l.control = control;
    // Latch the deadline before abort listeners can report a second cause.
    const timeout = new Promise((_, reject) => {
      l.limit = setTimer(() => {
        const error = control.fail('deadline'); abort.abort(); reject(error);
      }, deadline);
    });
    void Promise.race([read(l, abort.signal, control), timeout]).catch(() => {
      if (control.superseded || !alive(l)) return;
      control.note('other');
      if (visibleData && scope && !control.forbidden && ++consecutiveFailures < 3) {
        const detail = control.busy ? REASON.busy : IPC_CAPACITY.get(control.capacity) ?? '刷新暂未完成，稍后重试';
        publish(scope.state, `${LABEL[scope.state]} · ${detail}`);
      } else {
        // Keep the project switcher visible on non-forbidden read errors so the user
        // is never trapped on a broken or cleared project without a way to switch back.
        clearScope('unavailable', control.first, true, { keepProjects: !control.forbidden });
      }
    }).finally(() => {
      clearTimer(l.limit);
      l.limit = undefined;
      if (l.abort === abort) l.abort = undefined;
      if (l.control === control) l.control = undefined;
      l.running = false;
      if (!alive(l)) return;
      if (!control.busy && (l.queued || control.again)) enqueue(l);
      else l.poll = setTimer(() => { l.poll = undefined; enqueue(l); }, interval);
    });
  }
  function suspend(keepView = false) {
    const old = life;
    life = null;
    selectToken += 1;
    selectAbort?.abort();
    selectAbort = null;
    if (old) {
      clearTimer(old.poll);
      clearTimer(old.limit);
      if (old.control) old.control.superseded = true;
      old.abort?.abort();
    }
    // Tab visibility changes pause polling while preserving the rendered view;
    // pagehide and dispose perform a full teardown.
    if (!keepView) clearScope('pending', undefined, false);
  }
  function sync() {
    if (stopped || !pageVisible) { if (life) suspend(false); return; }
    if (visibility.hidden) { if (life) suspend(true); return; }
    if (!life) {
      life = {};
      if (!visibleData) publish('pending');
      enqueue(life);
    }
  }
  function hide() { pageVisible = false; if (life) suspend(false); }
  function show() { pageVisible = true; sync(); }
  visibility.addEventListener('visibilitychange', sync);
  lifecycle.addEventListener('pagehide', hide);
  lifecycle.addEventListener('pageshow', show);
  clear();
  sync();

  async function readFact(factId) {
    const l = life, stamp = selection;
    let activeScope = scope;
    if (!l || !activeScope || !readable(activeScope) || typeof factId !== 'string' || !/^[0-9a-f]{16}$/.test(factId)) throw refusal();
    const validateFact = value => {
      if (!object(value) || value.id !== factId || typeof value.statement !== 'string'
        || typeof value.proof !== 'string' || !Array.isArray(value.predecessors)) throw refusal();
      return value;
    };
    const abort = new AbortController();
    let refreshedGeneration = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const control = { again: false, busy: false, forbidden: false, stage: 'business', first: null,
        note() {}, fail(reason, code) { this.code = code; return refusal(); } };
      try {
        const detail = await packet(l, abort.signal, control, `/api/fact/${factId}`, validateFact, activeScope.generation);
        if (!alive(l) || !same(scope, activeScope)) throw refusal();
        return detail;
      } catch (error) {
        if (!alive(l) || control.forbidden) throw error;
        if (control.capacity && stamp === selection && same(scope, activeScope)) {
          publish(scope.state, `${LABEL[scope.state]} · ${IPC_CAPACITY.get(control.capacity)}`);
        }
        if (control.busy && attempt < 2) {
          await new Promise(resolve => setTimer(resolve, 600 * (attempt + 1)));
          if (!alive(l)) throw refusal();
          activeScope = scope;
          if (!activeScope || !readable(activeScope)) throw refusal();
          continue;
        }
        if (control.code === 409 && !refreshedGeneration) {
          refreshedGeneration = true;
          const discoverControl = { again: false, busy: false, forbidden: false, stage: 'discovery', first: null, note() {}, fail() { return refusal(); } };
          const latest = await packet(l, abort.signal, discoverControl, '/current', discovery);
          if (!alive(l) || !readable(latest)) throw refusal();
          if (!same(activeScope, latest)) {
            scope = latest;
            activeScope = latest;
            continue;
          }
        }
        throw error;
      }
    }
    throw refusal();
  }

  async function selectProject(targetProjectId) {
    if (stopped || !life || !id(targetProjectId) || scope?.projectId === targetProjectId) return false;
    const l = life;
    selectAbort?.abort();
    const myToken = ++selectToken;
    const abort = selectAbort = new AbortController();
    const selectTimeout = setTimer(() => abort.abort(), Math.min(deadline, 12000));
    try {
      if (!l.ready) {
        await transport.ready();
        if (!alive(l) || myToken !== selectToken) return false;
        l.ready = true;
      }
      const response = await transport.fetch(`${PREFIX}/select`, {
        method: 'POST', cache: 'no-store', signal: abort.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: targetProjectId }),
      });
      if (!alive(l) || myToken !== selectToken) return false;
      if (!response?.ok) {
        if (scope && readable(scope)) publish(scope.state, `${LABEL[scope.state]} · 所选项目已清理或暂不可用`);
        enqueue(l);
        return false;
      }
      const body = await response.json();
      if (!alive(l) || myToken !== selectToken) return false;
      const next = discovery(body);
      if (!readable(next)) {
        if (scope && readable(scope)) publish(scope.state, `${LABEL[scope.state]} · 所选项目已清理或暂不可用`);
        enqueue(l);
        return false;
      }
      if (l.control) l.control.superseded = true;
      l.abort?.abort();
      applyDiscovery(next);
      selection += 1;
      enqueue(l);
      return true;
    } catch {
      if (alive(l) && myToken === selectToken) {
        if (scope && readable(scope)) publish(scope.state, `${LABEL[scope.state]} · 切换超时或项目不可用，已保持当前视图`);
        enqueue(l);
      }
      return false;
    } finally {
      clearTimer(selectTimeout);
      if (selectAbort === abort) selectAbort = null;
    }
  }

  return Object.freeze({ readFact, selectProject, select(next, nextChannel) {
    if (stopped || !Object.hasOwn(TABS, next)) return;
    if (nextChannel !== undefined && (next !== 'memory' || !channelNames.has(nextChannel))) return;
    if (tab === next && (nextChannel === undefined || nextChannel === channel)) return;
    tab = next;
    if (nextChannel !== undefined) channel = nextChannel;
    selection += 1;
    if (life) enqueue(life);
  }, dispose() {
    if (stopped) return;
    stopped = true;
    visibility.removeEventListener('visibilitychange', sync);
    lifecycle.removeEventListener('pagehide', hide);
    lifecycle.removeEventListener('pageshow', show);
    if (life) suspend(false);
    else clearScope('pending', undefined, false);
  } });
}
