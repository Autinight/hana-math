/* Read-only dashboard. The embedding supplies project data and authority. */
'use strict';
const $ = (s) => document.querySelector(s);
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
const textOf = (s) => (s == null ? '' : String(s));

let current;
async function api(binding, path) {
  const r = await binding.request(path);
  if (!r.ok) throw new Error(path + ' ' + r.status);
  return r.json();
}
function connError(on) {
  const b = $('#conn-banner');
  b.hidden = !on;
  if (on) b.textContent = current ? '暂时无法加载看板数据。' : '看板尚未连接项目。';
}

// ---- markdown + math ----------------------------------------------------- //
// Recognize math in the Markdown parser itself, not by rewriting user text
// into placeholder strings. Code spans, links and fenced blocks keep their own rules.
const DISPLAY_MATH = ['$$', '\\['];
const KATEX_CACHE_MAX = 2500;
const MD_HTML_CACHE_MAX = 400;
const katexCache = new Map();
const mdHtmlCache = new Map();
function lruGet(cache, key) {
  if (!cache.has(key)) return undefined;
  const val = cache.get(key);
  cache.delete(key);
  cache.set(key, val);
  return val;
}
function lruSet(cache, key, val, max) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  if (cache.size > max) cache.delete(cache.keys().next().value);
}
let markdown;
function md() {
  if (!window.markdownit) return null;
  if (markdown) return markdown;
  const m = window.markdownit({ html: false, linkify: true, breaks: false });
  m.inline.ruler.before('escape', 'danus_math', (state, silent) => {
    const { src, pos, posMax } = state;
    const pair = src.slice(pos, pos + 2);
    const [open, close] = pair === '$$' ? ['$$', '$$'] : pair === '\\[' ? ['\\[', '\\]']
      : pair === '\\(' ? ['\\(', '\\)'] : src[pos] === '$' ? ['$', '$'] : [];
    if (!open) return false;
    const from = pos + open.length;
    const end = src.indexOf(close, from);
    if (end <= from || end + close.length > posMax) return false;
    const tex = src.slice(from, end);
    if (open === '$' && tex.includes('\n')) return false;
    if (!silent) {
      const token = state.push('danus_math', '', 0);
      token.content = tex;
      token.meta = { displayMode: DISPLAY_MATH.includes(open), raw: src.slice(pos, end + close.length) };
    }
    state.pos = end + close.length;
    return true;
  });
  // Standalone display math can cross paragraph boundaries.
  m.block.ruler.before('paragraph', 'danus_math', (state, start, end, silent) => {
    const line = i => state.src.slice(state.bMarks[i] + state.tShift[i], state.eMarks[i]);
    const open = line(start).trimEnd();
    if (!DISPLAY_MATH.includes(open)) return false;
    const close = open === '$$' ? '$$' : '\\]';
    let i = start + 1;
    for (; i < end && line(i).trimEnd() !== close; i++) {
      if (state.sCount[i] < state.blkIndent && !state.isEmpty(i)) return false;
    }
    if (i === end) return false;
    if (!silent) {
      const token = state.push('danus_math', '', 0);
      token.content = state.getLines(start + 1, i, state.blkIndent, false);
      token.meta = { displayMode: true, raw: state.getLines(start, i + 1, state.blkIndent, false) };
      state.line = i + 1;
    }
    return true;
  }, { alt: ['paragraph'] });
  m.renderer.rules.danus_math = (tokens, i) => {
    const { content, meta } = tokens[i];
    try {
      if (window.katex) {
        const key = (meta.displayMode ? 'D:' : 'I:') + content;
        const hit = lruGet(katexCache, key);
        if (hit !== undefined) return hit;
        const rendered = window.katex.renderToString(content, { displayMode: meta.displayMode, trust: false, throwOnError: true });
        if (content.length <= 4096) lruSet(katexCache, key, rendered, KATEX_CACHE_MAX);
        return rendered;
      }
    } catch { /* Keep the original formula on a parse failure. */ }
    return m.utils.escapeHtml(meta.raw);
  };
  // Never turn a Markdown image (even a relative path) into a resource request.
  m.renderer.rules.image = (tokens, i, options, env, self) =>
    m.utils.escapeHtml(self.renderInlineAsText(tokens[i].children, options, env) || '[image omitted]');
  return markdown = m;
}
export function renderMarkdownMath(node, value) {
  const text = textOf(value);
  node.classList.add('md');
  if (node.dataset && node.dataset.mdRendered === text) return;
  try {
    const parser = md();
    if (parser) {
      // Only markup emitted by the local renderers: Markdown HTML is disabled
      // and custom renderers return escaped text or KaTeX with trust disabled.
      let html = text.length <= 65536 ? lruGet(mdHtmlCache, text) : undefined;
      if (html === undefined) {
        html = parser.render(text);
        if (text.length <= 65536) lruSet(mdHtmlCache, text, html, MD_HTML_CACHE_MAX);
      }
      node.innerHTML = html;
      if (node.dataset) node.dataset.mdRendered = text;
      return;
    }
  } catch { /* A failed Markdown render falls back to the original text. */ }
  node.replaceChildren();
  for (const [i, line] of text.split('\n').entries()) {
    if (i) node.append(el('br'));
    node.append(line);
  }
  if (node.dataset) node.dataset.mdRendered = text;
}

// ---- tabs ---------------------------------------------------------------- //
function switchTab(name, proofJump) {
  if (!workspaceTabs.has(name)) return;
  document.querySelectorAll('.nav-link').forEach(a => {
    const active = a.dataset.tab === name;
    a.classList.toggle('active', active);
    a.setAttribute?.('aria-pressed', String(active));
  });
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  const binding = current;
  if (!binding) return;
  if (binding.snapshot || binding.workspace) {
    if (binding.workspace && binding.tab !== name) {
      binding.tab = name;
      binding.proofJump = proofJump;
      binding.graphClick = null; // Retire chart events from the previous visit.
    }
    if (name === 'graph') resizeGraphChart(binding);
    binding.workspace?.(name);
    return;
  }
  if (name === 'overview' || name === 'memory') void loadOverview(binding);
  if (name === 'graph') { resizeGraphChart(binding); void loadGraph(binding); }
}

// ---- overview ------------------------------------------------------------ //
const verdictLabels = { correct: '正确', wrong: '未通过', error: '核验异常' };
const issueLabels = { incorrect: '数学错误', incomplete: '待补证', unresolved: '审查未决' };
const subgoalLabels = { active: '进行中', solved: '已解决', abandoned: '已放弃', delegated: '已委派' };
const channelLabels = new Map(Object.entries({
  conclusion: '结论', example: '例子', counterexample: '反例', proof_attempt: '证明尝试',
  direction: '研究方向', obstacle: '障碍', dead_end: '未走通的思路', verification: '核验记录',
  elaboration: '详细论证', master_guidance: '研究指导',
}));
function bars(container, obj, emptyText, labels) {
  container.replaceChildren();
  const entries = Object.entries(obj).sort((a, b) => b[1] - a[1]);
  if (!entries.length) container.appendChild(el('div', 'empty', emptyText));
  const max = Math.max(1, ...entries.map((e) => e[1]));
  for (const [k, v] of entries) {
    const row = el('div', 'bar-row');
    const label = el('div', 'bar-label', labels?.get(k) ?? k);
    if (labels) label.title = k;
    row.appendChild(label);
    const track = el('div', 'bar-track');
    const fill = el('div', 'bar-fill');
    fill.style.width = (v / max * 100).toFixed(1) + '%';
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el('div', 'bar-val', String(v)));
    container.appendChild(row);
  }
}
let projectBadgeCopyTimer = null;
async function copyTextToClipboard(text) {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for restricted iframe clipboard permissions.
    }
  }
  if (typeof document === 'undefined' || !document.body || typeof document.execCommand !== 'function') return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}
function setProjectBadge(displayText, copyId = displayText) {
  const badge = $('#project-badge');
  if (!badge) return;
  const label = typeof displayText === 'string' ? displayText : '';
  const value = typeof copyId === 'string' ? copyId.trim() : '';
  badge.textContent = label;
  if (!label || !value) {
    clearTimeout(projectBadgeCopyTimer);
    projectBadgeCopyTimer = null;
    if (badge.dataset) {
      delete badge.dataset.copyValue;
      delete badge.dataset.copied;
    }
    badge.removeAttribute?.('title');
    badge.removeAttribute?.('role');
    badge.removeAttribute?.('tabindex');
    badge.onclick = null;
    badge.onkeydown = null;
    return;
  }
  if (badge.dataset) badge.dataset.copyValue = value;
  if (badge.dataset?.copied !== 'true') badge.title = `点击复制 ${value}`;
  badge.setAttribute?.('role', 'button');
  badge.setAttribute?.('tabindex', '0');
  const triggerCopy = () => {
    const target = badge.dataset?.copyValue || value;
    if (!target) return;
    void copyTextToClipboard(target).then(ok => {
      if (badge.dataset && badge.dataset.copyValue !== target) return;
      if (badge.dataset) {
        if (ok) badge.dataset.copied = 'true';
        else delete badge.dataset.copied;
      }
      badge.title = ok ? `已复制 ${target}` : `复制失败，请手动复制 ${target}`;
      clearTimeout(projectBadgeCopyTimer);
      projectBadgeCopyTimer = setTimeout(() => {
        projectBadgeCopyTimer = null;
        if (badge.dataset) delete badge.dataset.copied;
        if (badge.dataset?.copyValue) badge.title = `点击复制 ${badge.dataset.copyValue}`;
      }, 1600);
    });
  };
  badge.onclick = triggerCopy;
  badge.onkeydown = event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      triggerCopy();
    }
  };
}
async function loadOverview(binding) {
  if (binding.overviewLoading) return;
  binding.overviewLoading = true;
  try {
    const d = await api(binding, '/api/overview');
    if (current !== binding) return;
    connError(false);
    renderOverview(d, d.project || '', binding, d.project || '');
    if (!Object.hasOwn(d, 'collaboration') && $('.nav-link.active')?.dataset.tab === 'memory') void loadMemory(binding);
  } catch { if (current === binding) connError(true); }
  finally { binding.overviewLoading = false; }
}
const workerStates = {
  active: ['运行中', 'green'], idle: ['空闲', 'text-muted'], unknown: ['状态未知', 'orange'],
  accepted: ['已受理', 'accent-strong'], verifying: ['核验中', 'accent-strong'], standby: ['待机', 'blue'],
  available: ['可委派', 'green'], suspended: ['暂停接单', 'text-muted'], unavailable: ['不可用', 'text-muted'],
  started: ['研究中', 'green'], running: ['研究中', 'green'], unconfirmed: ['待确认', 'orange'], stopping: ['停止中', 'orange'],
  requested: ['已请求停止', 'orange'], delivered: ['停止已送达', 'orange'],
  cleanup: ['清理中', 'orange'], settled: ['已结清', 'text-muted'],
};

function noteLink(binding, objective, label) {
  const button = el('button', 'note-link', label);
  button.type = 'button';
  button.onclick = () => {
    if (current !== binding) return;
    binding.noteId = objective?.objectiveId;
    renderNotebook(binding);
    switchTab('memory');
    window.scrollTo?.(0, 0);
  };
  return button;
}

function renderNotebook(binding) {
  const tabs = $('#mem-subtabs'), list = $('#mem-list');
  const c = binding.collaboration;
  const selected = c?.objectives.find(o => o.objectiveId === binding.noteId);
  const signature = JSON.stringify([c?.objectives.map(o => [o.objectiveId, o.title, o.memory.length]), selected ?? c?.projectNotes]);
  if (binding.notebookSig === signature) return;
  binding.notebookSig = signature;
  tabs.replaceChildren();
  list.replaceChildren();
  if (!c) {
    list.appendChild(el('div', 'empty', '暂时无法读取笔记与交流。'));
    return;
  }
  for (const o of [null, ...c.objectives]) {
    const active = o?.objectiveId === selected?.objectiveId;
    const tab = el('button', 'subtab' + (active ? ' active' : ''), o ? o.title : '项目笔记');
    tab.type = 'button';
    tab.setAttribute('aria-pressed', String(active));
    if (o) tab.appendChild(el('span', 'cnt', o.memory.length));
    tab.onclick = () => {
      if (current !== binding || active) return;
      binding.noteId = o?.objectiveId;
      renderNotebook(binding);
      window.scrollTo?.(0, 0);
    };
    tabs.appendChild(tab);
  }
  function entry(label, content, time) {
    const row = el('article', 'entry'), head = el('div', 'entry-head'), body = el('div', 'entry-claim');
    head.appendChild(el('strong', 'entry-author', label));
    if (time != null) head.appendChild(el('span', 'entry-ts', new Date(time).toLocaleString()));
    renderMarkdownMath(body, content || '暂无笔记');
    row.append(head, body);
    list.appendChild(row);
  }
  if (!selected) return entry('项目笔记', c.projectNotes);
  entry(selected.title, selected.statement);
  entry('课题笔记', selected.notes);
  list.appendChild(el('h3', 'discussion-title', `组内交流 · ${selected.memory.length}`));
  for (const item of selected.memory) entry(item.author, item.content, item.time);
}

function renderWorkers({ researchMode, team, workers, collaboration }, binding) {
  const panel = $('#ov-workers-panel'), list = $('#ov-workers'), mode = $('#ov-research-mode');
  if (mode) {
    mode.textContent = researchMode === 'focused' ? '钻研攻坚' : researchMode === 'default' ? '默认模式' : '';
    mode.hidden = !mode.textContent;
  }
  if (!panel || !list) return;
  list.replaceChildren();
  const rows = team?.members ?? workers ?? [];
  panel.hidden = collaboration === undefined && team === undefined && !rows.length && (!mode || mode.hidden);
  if (team !== undefined) {
    const summary = !team ? '暂时无法读取研究员和点数' : team.capacity === null ? '私有池尚未授权'
      : `私有池 · 可用点数 ${team.remaining} / ${team.capacity}${rows.length ? '' : ' · 空名单'}`;
    list.appendChild(el('div', 'team-points', summary));
  }
  function worker(w, leader) {
    const chip = el('div', 'chip worker-chip');
    const dot = el('span', 'dot');
    const status = w.status ?? w.state;
    const [state, color] = workerStates[status] ?? workerStates.unknown;
    dot.style.background = `var(--${color})`;
    chip.appendChild(dot);
    if (team || collaboration !== undefined) {
      const name = el('span', 'worker-name', w.displayName || w.romanName);
      const reserved = !['idle', 'settled', 'available', 'suspended'].includes(status);
      const details = [
        w.displayName && w.displayName !== w.romanName && w.romanName,
        w.cost != null && `${reserved ? '占用' : '需'} ${w.cost} 点`,
        w.displayName === null && '资料未能读取',
        w.accepting === null ? '已撤权' : w.accepting === false && status !== 'suspended' && '暂停接单',
      ];
      name.appendChild(el('small', 'muted', details.filter(Boolean).join(' · ')));
      chip.appendChild(name);
    } else {
      const title = w.label?.trim() ? `${textOf(w.workerId)} · ${w.label.trim()}` : textOf(w.workerId);
      chip.appendChild(el('span', 'worker-name', title));
    }
    chip.appendChild(el('span', 'worker-state', state));
    if (collaboration !== undefined) {
      if (leader) chip.appendChild(el('span', 'tag leader', 'Leader'));
    } else if (typeof w.subgoalId === 'string' && w.subgoalId) {
      const btn = el('button', 'tag subgoal', w.subgoalId);
      btn.type = 'button';
      btn.onclick = () => {
        if (!binding || current !== binding) return;
        if (binding.workspace && binding.scope) switchTab('graph', { scope: binding.scope, subgoalId: w.subgoalId });
        else {
          binding.pendingSubgoalJump = w.subgoalId;
          switchTab('graph');
        }
      };
      chip.appendChild(btn);
    } else {
      chip.appendChild(el('span', 'muted', '未分配'));
    }
    return chip;
  }
  if (collaboration === undefined) {
    for (const w of rows) list.appendChild(worker(w));
    return;
  }
  const people = new Map(rows.map(w => [w.romanName, w]));
  if (!collaboration) list.appendChild(el('div', 'empty', '暂时无法读取课题。'));
  else if (!collaboration.objectives.length) list.appendChild(el('div', 'empty', '尚未提出课题'));
  for (const o of collaboration?.objectives ?? []) {
    const group = el('section', 'objective');
    const head = el('div', 'objective-head');
    head.append(el('strong', null, o.title), noteLink(binding, o, `笔记与交流 (${o.memory.length})`));
    group.appendChild(head);
    const members = o.members.map(romanName => people.get(romanName) ?? { romanName });
    const summary = [members.length ? `${members.length} 人` : '暂无成员'];
    if (members.length && members.every(w => Number.isFinite(w.cost))) {
      summary.push(`占用 ${members.reduce((sum, w) => sum + w.cost, 0)} 点`);
    }
    if (members.length && !o.leader) summary.push('Leader 空缺');
    group.appendChild(el('div', 'muted', summary.join(' · ')));
    for (const member of members) {
      group.appendChild(worker(member, o.leader === member.romanName));
      people.delete(member.romanName);
    }
    list.appendChild(group);
  }
  if (people.size) {
    const other = el('section', 'objective');
    other.appendChild(el('strong', null, '其他研究员'));
    for (const member of people.values()) other.appendChild(worker(member, member.leader));
    list.appendChild(other);
  }
}

function renderOverview(d, project, binding, copyId = project) {
    setProjectBadge(project, copyId);
    $('#refresh-note').textContent = '更新于 ' + new Date(d.updated_at * 1000).toLocaleTimeString();
    const collaborative = Object.hasOwn(d, 'collaboration');
    const objectives = d.collaboration?.objectives;
    if (collaborative) {
      binding.collaboration = d.collaboration;
      renderNotebook(binding);
    }
    const overviewSig = JSON.stringify([d.researchMode, d.facts, d.facts_with_predecessors, d.pruned_facts ?? 0,
      d.channel_counts, d.facts_by_author, d.verdicts, d.subgoal_counts, d.workers, d.team, collaborative,
      objectives?.map(o => [o.objectiveId, o.title, o.leader, o.members, o.memory.length])]);
    if (binding && binding.lastOverviewSig === overviewSig) return;
    if (binding) binding.lastOverviewSig = overviewSig;
    const prunedCount = Number.isSafeInteger(d.pruned_facts) && d.pruned_facts > 0 ? d.pruned_facts : 0;
    const { correct = 0, wrong = 0 } = d.verdicts;
    const summary = `${verdictLabels.correct} ${correct} · ${verdictLabels.wrong} ${wrong}`;
    const cards = [
      ['已核验事实', d.facts, `有前驱 ${d.facts_with_predecessors ?? '—'} · 剪枝 ${prunedCount}`],
      collaborative ? ['研究课题', objectives?.length ?? '—', objectives ? `有成员 ${objectives.filter(o => o.members.length).length} · 交流 ${objectives.reduce((n, o) => n + o.memory.length, 0)} 条` : '暂不可用']
        : ['研究记录', Object.values(d.channel_counts).reduce((a, b) => a + b, 0), `${Object.keys(d.channel_counts).length} 个频道`],
      ['核验结果', correct + wrong, summary],
    ];
    if (!collaborative && d.subgoal_counts && typeof d.subgoal_counts === 'object') {
      const sc = d.subgoal_counts;
      const parts = Object.entries(subgoalLabels).map(([key, label]) => `${label} ${sc[key] || 0}`);
      cards.push(['子目标', sc.total || 0, parts.join(' · ')]);
    }
    const c = $('#ov-cards'); c.replaceChildren();
    for (const [k, v, sub] of cards) {
      const card = el('div', 'card');
      card.appendChild(el('div', 'k', k));
      card.appendChild(el('div', 'v', String(v)));
      card.appendChild(el('div', 'sub', sub));
      c.appendChild(card);
    }
    renderWorkers(d, binding);
    if (collaborative) {
      const records = $('#ov-channels');
      records.replaceChildren(noteLink(binding, null, '项目笔记'));
      for (const o of objectives ?? []) records.appendChild(noteLink(binding, o, o.title));
    } else bars($('#ov-channels'), d.channel_counts, '暂无研究记录', channelLabels);
    bars($('#ov-authors'), d.facts_by_author, '暂无作者记录');
    const vd = $('#ov-verdicts'); vd.replaceChildren();
    if (!Object.keys(d.verdicts).length) {
      vd.appendChild(el('div', 'empty', '暂无核验结果'));
      return;
    }
    const chips = el('div', 'chips');
    const vmap = { correct: 'var(--green)', wrong: 'var(--red)', error: 'var(--orange)' };
    for (const [k, v] of Object.entries(d.verdicts)) {
      const chip = el('div', 'chip');
      const dot = el('span', 'dot'); dot.style.background = vmap[k] || 'var(--text-muted)';
      chip.appendChild(dot); chip.appendChild(document.createTextNode(`${verdictLabels[k] || k} ${v}`));
      chips.appendChild(chip);
    }
    vd.appendChild(chips);
}

// ---- fact graph (echarts) ------------------------------------------------ //
// importance = dependency depth (longest path from an axiom/leaf up to a fact).
// Use the same endpoints as the legend. Normalize resolved CSS colors for
// ECharts' canvas (its palette does not resolve CSS variables itself).
const PALETTE_KEYS = ['--dash-depth-shallow', '--dash-depth-deep', '--border-strong', '--text-secondary', '--orange', '--green', '--text-muted', '--accent', '--accent-strong', '--text-primary', '--bg-primary', '--border', '--red', '--rewired', '--blue'];
let palettePixel = null, cachedPaletteSig = '', cachedPalette = null;
function graphPalette(forceRefresh = false) {
  const css = getComputedStyle(document.body);
  const raw = Object.fromEntries(PALETTE_KEYS.map(key => [key, css.getPropertyValue(key)?.trim() || '']));
  const sig = [css.colorScheme, ...Object.values(raw)].join('|');
  if (!forceRefresh && cachedPalette && cachedPaletteSig === sig) return cachedPalette;
  if (!palettePixel) {
    const canvas = document.createElement('canvas');
    canvas.width = 1; canvas.height = 1;
    palettePixel = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
  }
  // Detached canvases can choose the wrong branch of light-dark(). Resolve the
  // theme in the page first; only pay for these style reads on a palette change.
  const probe = palettePixel.canvas;
  if (probe) {
    probe.hidden = true;
    document.body.appendChild(probe);
    try {
      for (const key of PALETTE_KEYS) {
        probe.style.color = `var(${key})`;
        raw[key] = getComputedStyle(probe).color;
      }
    } finally { probe.remove(); }
  }
  const rgbMap = new Map();
  const rgb = key => {
    let val = rgbMap.get(key);
    if (val) return val;
    palettePixel.clearRect(0, 0, 1, 1);
    palettePixel.fillStyle = raw[key] || raw['--text-muted'] || 'gray';
    palettePixel.fillRect(0, 0, 1, 1);
    val = [...palettePixel.getImageData(0, 0, 1, 1).data].slice(0, 3);
    rgbMap.set(key, val);
    return val;
  };
  const cssRgb = key => `rgb(${rgb(key).join(',')})`;
  const mix = (key, alpha) => `rgba(${rgb(key).join(',')},${alpha})`;
  cachedPaletteSig = sig;
  cachedPalette = {
    shallow: rgb('--dash-depth-shallow'), deep: rgb('--dash-depth-deep'),
    edge: cssRgb('--border-strong'),
    refinement: {
      added: cssRgb('--green'), replaced: cssRgb('--blue'), rewired: cssRgb('--rewired'),
      pruned: cssRgb('--orange'), revoke: cssRgb('--red'), retained: cssRgb('--text-muted'),
      prunedFill: mix('--orange', 0.2), revokeFill: mix('--red', 0.2),
    },
    label: cssRgb('--text-secondary'),
    subgoal: {
      active: {
        color: cssRgb('--orange'),
        borderColor: cssRgb('--bg-primary'),
        borderWidth: 1.5,
        shadowBlur: 6,
        shadowColor: mix('--orange', 0.28),
      },
      solved: {
        color: mix('--green', 0.86),
        borderColor: cssRgb('--bg-primary'),
        borderWidth: 1.2,
      },
      abandoned: {
        color: mix('--text-muted', 0.55),
        borderColor: cssRgb('--bg-primary'),
        borderWidth: 1,
      },
      delegated: {
        color: cssRgb('--accent-strong'),
        borderColor: cssRgb('--bg-primary'),
        borderWidth: 1.5,
        shadowBlur: 6,
        shadowColor: mix('--accent', 0.28),
      },
    },
    subgoalEdge: cssRgb('--orange'),
    solvedEdge: cssRgb('--green'),
    seedBorder: cssRgb('--text-muted'),
    importedBorder: cssRgb('--accent-strong'),
    completionFill: cssRgb('--orange'),
    completionBorder: cssRgb('--text-primary'),
    completionLabel: cssRgb('--orange'),
    completionGlow: mix('--orange', 0.45),
    tooltip: { backgroundColor: cssRgb('--bg-primary'), borderColor: cssRgb('--border'),
      textStyle: { color: cssRgb('--text-primary') } },
  };
  return cachedPalette;
}
function resizeGraphChart(binding) {
  const chart = binding?.chart;
  if (!chart) return;
  const host = $('#graph');
  const w = host?.clientWidth || 0, h = host?.clientHeight || 0;
  if (w > 0 && h > 0 && binding.chartSize && binding.chartSize.w === w && binding.chartSize.h === h) return;
  if (w > 0 && h > 0) binding.chartSize = { w, h };
  chart.resize();
}
function captureGraphPositions(binding) {
  const positions = binding.nodePositions ??= new Map();
  try {
    const graph = binding.chart?.getModel?.()?.getSeriesByIndex?.(0)?.getGraph?.();
    if (!graph || typeof graph.eachNode !== 'function') return positions;
    graph.eachNode(node => {
      const layout = node.getLayout?.();
      if (Array.isArray(layout) && Number.isFinite(layout[0]) && Number.isFinite(layout[1])) {
        const id = node.id ?? node.getModel?.()?.get?.('id');
        if (id) positions.set(id, { x: layout[0], y: layout[1] });
      }
    });
  } catch { /* Non-ECharts test stub or uninitialized model. */ }
  return positions;
}
function depthColor(depth, maxDepth, { shallow, deep }) {
  const t = maxDepth > 0 ? Math.min(1, depth / maxDepth) : 0;
  return `rgb(${shallow.map((x, i) => Math.round(x + t * (deep[i] - x))).join(',')})`;
}
function factItemStyle(depth, maxDepth, palette, flags) {
  const { diffRole, highlight } = flags;
  if (diffRole) return refinementRoleStyle(diffRole, palette);
  const style = factBaseStyle(depth, maxDepth, palette, flags);
  if (highlight === 'dim') return { ...style, opacity: 0.18 };
  if (highlight) return { ...style, borderColor: palette.completionLabel, borderWidth: highlight === 'root' ? 2.5 : 1.5, opacity: 1 };
  return style;
}
function factBaseStyle(depth, maxDepth, palette, { isSeed, isImported, isCompletion }) {
  if (isCompletion) {
    return {
      color: palette.completionFill,
      borderColor: palette.completionBorder,
      borderWidth: 2.5,
      shadowBlur: 14,
      shadowColor: palette.completionGlow,
    };
  }
  return {
    color: depthColor(depth, maxDepth, palette),
    ...(isSeed ? { borderColor: palette.seedBorder, borderWidth: 1.5, borderType: 'dashed' }
      : isImported ? { borderColor: palette.importedBorder, borderWidth: 2 } : {}),
  };
}
function subgoalItemStyle(status, palette) {
  return palette.subgoal[status] || palette.subgoal.active;
}
function subgoalSymbolSize(status) {
  if (status === 'solved') return 8.5;
  if (status === 'abandoned') return 7.5;
  return 11;
}
function subgoalEdgeStyle(edgeKind, targetStatus, palette, large = false) {
  const isSolved = edgeKind === 'subgoal_solved_by' || targetStatus === 'solved';
  const isAbandoned = !isSolved && targetStatus === 'abandoned';
  const isDelegated = !isSolved && targetStatus === 'delegated';
  const color = isSolved ? palette.solvedEdge
    : isAbandoned ? palette.seedBorder
    : isDelegated ? palette.importedBorder
    : palette.subgoalEdge;
  const opacity = isAbandoned
    ? (large ? 0.14 : 0.22)
    : isSolved
      ? (large ? 0.2 : 0.30)
      : (large ? 0.26 : 0.40);
  return {
    type: 'dashed',
    width: isSolved || isAbandoned ? 1.05 : 1.2,
    opacity,
    curveness: large ? 0 : 0.08,
    color,
  };
}
export function repaintDashboardTheme() {
  const graphChart = current?.chart;
  if (!graphChart) return;
  const palette = graphPalette(true);
  const seriesOpt = graphChart.getOption().series[0];
  const nodes = seriesOpt.data || [];
  const links = seriesOpt.links || [];
  const factNodes = nodes.filter(n => n.nodeKind !== 'subgoal');
  const maxDepth = current.graphData?.max_depth || 1;
  const large = factNodes.length > LARGE_GRAPH_THRESHOLD;
  graphChart.setOption({ tooltip: palette.tooltip, series: [{ lineStyle: { color: palette.edge },
    data: nodes.map(n => n.nodeKind === 'subgoal'
      ? { ...n, itemStyle: { ...n.itemStyle, ...subgoalItemStyle(n.status, palette) } }
      : { ...n, itemStyle: factItemStyle(n.depth, maxDepth, palette, n),
          ...(n.isCompletion || n.label?.show ? { label: { ...(n.label || {}), color: palette.completionLabel } } : {}) }),
    links: links.map(l => {
      if (l.edgeKind) return { ...l, lineStyle: subgoalEdgeStyle(l.edgeKind, l.targetStatus, palette, large) };
      if (l.diffRole) return { ...l, lineStyle: refinementEdgeStyle(l.diffRole, palette) };
      if (l.inClosure) return { ...l, lineStyle: { ...l.lineStyle, color: palette.completionLabel } };
      return l;
    }) }] });
}
export function factTooltip(data, statement) {
  const tip = el('div');
  if (data.isCompletion) tip.append(el('b', null, '★ 主定理结果'), ' · ');
  if (data.title) tip.append(el('b', null, data.title), el('br'));
  if (data.activeProofId) tip.append('采用证明 ' + data.activeProofId, el('br'));
  const text = textOf(statement);
  tip.append(el('b', null, textOf(data.id)), ` · 作者 ${textOf(data.author)}`, el('br'),
    `依赖深度 ${textOf(data.depth)} 层`, el('br'), text.length > 100 ? `${text.slice(0, 100)}…` : text);
  return tip;
}
export function subgoalTooltip(data, sg) {
  const tip = el('div');
  const status = sg?.status || data?.status || 'active';
  tip.append(el('b', null, textOf(data?.id)), ` · ${subgoalLabels[status] || status}`, el('br'), textOf(sg?.title || '').slice(0, 120));
  const detail = status === 'abandoned' ? sg?.abandonedReason : sg?.description;
  if (detail) tip.append(el('br'), textOf(detail).slice(0, 120));
  return tip;
}
async function loadGraph(binding) {
  if (binding.graphLoading) return;
  binding.graphLoading = true;
  try {
    const d = await api(binding, '/api/factgraph');
    if (current !== binding) return;
    connError(false);
    workspaceGraph(binding, d);
    if (binding.pendingSubgoalJump) {
      const jumpId = binding.pendingSubgoalJump;
      binding.pendingSubgoalJump = null;
      if (binding.subgoals?.has(jumpId)) showSubgoal(binding, jumpId);
    }
  } catch { if (current === binding) connError(true); }
  finally { binding.graphLoading = false; }
}
const LARGE_GRAPH_THRESHOLD = 500;
function mergeGraphFacts(prevFacts, nodes, asOf) {
  return new Map(nodes.map(n => {
    const prior = prevFacts?.get(n.id);
    if (n.detailLoaded === false && asOf && prior?.asOf === asOf && prior.detailLoaded === true && prior.statement && prior.proof) {
      return [n.id, { ...n, ...prior, depth: n.depth, predecessors: n.predecessors, detailLoaded: true }];
    }
    return [n.id, n];
  }));
}
function refinementColor(role, { refinement }) {
  if (role === 'replacement') return refinement.replaced;
  if (role === 'forbidden' || role === 'revoked') return refinement.revoke;
  return refinement[role] || refinement.retained;
}
function refinementRoleStyle(role, palette) {
  const color = refinementColor(role, palette);
  if (role === 'pruned') return { color: palette.refinement.prunedFill, borderColor: color, borderWidth: 2, borderType: 'dashed', opacity: 0.85 };
  if (role === 'forbidden' || role === 'revoke' || role === 'revoked') {
    return { color: palette.refinement.revokeFill, borderColor: color, borderWidth: 2.5, borderType: 'solid', opacity: 0.9 };
  }
  return { color, borderColor: color, borderWidth: role === 'retained' ? 1.2 : 2, opacity: role === 'retained' ? 0.92 : 1 };
}
function refinementEdgeStyle(role, palette) {
  const color = refinementColor(role, palette);
  if (role === 'added') return { color, width: 2, opacity: 0.92 };
  if (role === 'pruned') return { color, width: 1.4, type: 'dashed', opacity: 0.72 };
  return { color, width: 1.3, type: 'solid', opacity: 0.72 };
}
function setInspect(open) {
  const tab = $('#tab-graph');
  if (!tab?.dataset) return;
  if (open) tab.dataset.inspect = 'open';
  else delete tab.dataset.inspect;
}
function syncSidePanels(binding) {
  const paPanel = $('#proof-artifacts-panel');
  const prPanel = $('#proof-refinement-panel');
  const detail = $('#fact-detail');
  if (paPanel) paPanel.hidden = !binding.proofPanelOpen;
  if (prPanel) prPanel.hidden = !binding.refinementPanelOpen;
  const drawerOpen = binding.proofPanelOpen || binding.refinementPanelOpen;
  if (detail) detail.hidden = Boolean(drawerOpen);
  setInspect(drawerOpen || binding.selectedFact || binding.selectedSubgoal);
}
function openNodeDetail(binding) {
  if (!binding.proofPanelOpen && !binding.refinementPanelOpen) return setInspect(true);
  binding.proofPanelOpen = binding.refinementPanelOpen = false;
  syncSidePanels(binding);
  renderGraphViewModeControls(binding);
}
function renderGraphViewModeControls(binding) {
  const host = $('#graph-view-mode');
  if (!host) return;
  const pa = binding.proofArtifacts;
  const paState = binding.proofArtifactsState || null;
  const pr = binding.proofRefinement;
  const prState = binding.refinementState || null;
  if (!pa && !paState && !pr && !prState) {
    host.hidden = true;
    host.replaceChildren();
    return;
  }
  host.hidden = false;
  host.replaceChildren();

  const hasCanonical = Boolean(paState?.canonicalArtifact && Array.isArray(paState.canonicalArtifact.closureFactIds) && paState.canonicalArtifact.closureFactIds.length > 0);
  const hasRefinementOverlay = Boolean(binding.refinementOverlay && Array.isArray(binding.refinementOverlay.nodes) && binding.refinementOverlay.nodes.length > 0);
  const mode = (binding.graphViewMode === 'refinement' && hasRefinementOverlay)
    ? 'refinement'
    : (binding.graphViewMode === 'canonical' && hasCanonical)
      ? 'canonical'
      : 'research';

  const group = el('span', 'graph-mode-group');
  const btnResearch = el('button', `graph-mode-btn${mode === 'research' ? ' active' : ''}`, '研究全图');
  btnResearch.type = 'button';
  btnResearch.dataset.graphMode = 'research';
  btnResearch.setAttribute?.('aria-pressed', mode === 'research' ? 'true' : 'false');
  btnResearch.onclick = () => {
    if (current !== binding) return;
    binding.graphViewMode = 'research';
    binding.graphViewModeUserPinned = true;
    if (binding.highlightClosure?.mode === 'isolate') {
      pa?.clearHighlight?.();
      binding.highlightClosure = null;
    }
    if (binding.graphData) renderGraph(binding, binding.graphData);
  };

  const btnCanon = el('button', `graph-mode-btn${mode === 'canonical' ? ' active' : ''}`, '规范证明');
  btnCanon.type = 'button';
  btnCanon.dataset.graphMode = 'canonical';
  btnCanon.disabled = !hasCanonical;
  btnCanon.setAttribute?.('aria-pressed', mode === 'canonical' ? 'true' : 'false');
  btnCanon.title = hasCanonical
    ? `仅显示当前规范版闭包（${paState.canonicalArtifact.displayVersion} · ${paState.canonicalArtifact.factCount} 条事实${paState.canonicalArtifact.coversOriginalGoal ? ' · 覆盖原目标' : ' · 独立成果'}）`
    : '当前项目暂无规范证明';
  btnCanon.onclick = () => {
    if (current !== binding || !hasCanonical) return;
    binding.graphViewMode = 'canonical';
    binding.graphViewModeUserPinned = true;
    if (binding.graphData) renderGraph(binding, binding.graphData);
  };

  const btnRefine = el('button', `graph-mode-btn${mode === 'refinement' ? ' active' : ''}`, '精炼对比');
  btnRefine.type = 'button';
  btnRefine.dataset.graphMode = 'refinement';
  btnRefine.disabled = !hasRefinementOverlay;
  btnRefine.setAttribute?.('aria-pressed', mode === 'refinement' ? 'true' : 'false');
  btnRefine.title = hasRefinementOverlay
    ? '绿色为新增，蓝色为替代，紫色为依赖变化，灰色为保留。橙色虚线表示剪枝，红色实线表示撤销。'
    : '暂无对比数据。可在证明精炼面板查看待审任务的差异。';
  btnRefine.onclick = () => {
    if (current !== binding || !hasRefinementOverlay) return;
    binding.graphViewMode = 'refinement';
    binding.graphViewModeUserPinned = true;
    if (binding.graphData) renderGraph(binding, binding.graphData);
  };
  group.append(btnResearch, btnCanon, btnRefine);
  host.appendChild(group);

  if (pa) {
    const count = Array.isArray(paState?.artifacts) ? paState.artifacts.length : 0;
    const panelOpen = Boolean(binding.proofPanelOpen);
    const toggleBtn = el('button', `graph-mode-btn pa-drawer-toggle${panelOpen ? ' active' : ''}`, `证明成果 (${count})`);
    toggleBtn.type = 'button';
    toggleBtn.dataset.action = 'toggle-proof-artifacts';
    toggleBtn.setAttribute?.('aria-pressed', panelOpen ? 'true' : 'false');
    toggleBtn.title = panelOpen ? '收起证明成果' : '查看证明成果及其依赖闭包';
    toggleBtn.onclick = () => {
      if (current !== binding) return;
      // On a narrow page, returning to the graph hides (but retains) the current panel.
      binding.proofPanelOpen = !binding.proofPanelOpen || $('#graph-inspector')?.checkVisibility?.() === false;
      if (binding.proofPanelOpen) binding.refinementPanelOpen = false;
      syncSidePanels(binding);
      renderGraphViewModeControls(binding);
      if (binding.proofPanelOpen && binding.scope?.projectId) void pa.refresh(binding.scope.projectId);
    };
    host.appendChild(toggleBtn);
  }

  if (pr) {
    const branchCount = Array.isArray(prState?.branches) ? prState.branches.length : 0;
    const reviewReadyCount = Array.isArray(prState?.tasks) ? prState.tasks.filter(t => t.status === 'review_ready').length : 0;
    const prOpen = Boolean(binding.refinementPanelOpen);
    const label = reviewReadyCount > 0 ? `证明精炼 (${branchCount} · ${reviewReadyCount}待审)` : `证明精炼 (${branchCount})`;
    const prBtn = el('button', `graph-mode-btn pr-drawer-toggle${prOpen ? ' active' : ''}`, label);
    prBtn.type = 'button';
    prBtn.dataset.action = 'toggle-proof-refinement';
    prBtn.setAttribute?.('aria-pressed', prOpen ? 'true' : 'false');
    prBtn.title = prOpen ? '收起证明精炼' : '查看精炼分支、任务和证明差异';
    prBtn.onclick = () => {
      if (current !== binding) return;
      binding.refinementPanelOpen = !binding.refinementPanelOpen || $('#graph-inspector')?.checkVisibility?.() === false;
      if (binding.refinementPanelOpen) binding.proofPanelOpen = false;
      syncSidePanels(binding);
      renderGraphViewModeControls(binding);
      if (binding.refinementPanelOpen && binding.scope?.projectId) {
        void pr.refresh(binding.scope.projectId);
        void pa?.refresh?.(binding.scope.projectId);
      }
    };
    host.appendChild(prBtn);
  }

  if (prState?.hasFrozenBranch) {
    host.appendChild(el('span', 'tag pa-canon-invalid-warn', '⚠ 精炼发现原证明疑似错误并已冻结，请复核'));
  } else if (binding.proofArtifactsState?.canonicalArtifact?.currentValidity?.status === 'invalid') {
    const warn = el('span', 'tag pa-canon-invalid-warn', '⚠ 当前主维护版本存在已撤销依赖，请复核后再继续精炼');
    host.appendChild(warn);
  }

  if (binding.highlightClosure && mode === 'research') {
    const hl = binding.highlightClosure;
    const isIso = hl.mode === 'isolate';
    const prefix = isIso ? '仅看闭包' : '闭包高亮';
    const chip = el('button', `tag pa-hl-pill${isIso ? ' is-isolate' : ''}`, `${prefix}: ${hl.title || hl.artifactId} (${hl.closureFactIds.length}) ×`);
    chip.type = 'button';
    chip.onclick = () => {
      if (current !== binding) return;
      pa?.clearHighlight?.();
      binding.highlightClosure = null;
      if (binding.graphData) renderGraph(binding, binding.graphData);
    };
    host.appendChild(chip);
  }
}
function renderGraphSubgoalControls(binding, allSubgoals) {
  const host = $('#graph-subgoal-controls');
  if (!host) return;
  const parentId = binding.provenance?.parentProjectId || null;
  const completionIds = Array.isArray(binding.completionFactIds) ? binding.completionFactIds : [];
  if (!allSubgoals.length && !parentId && !completionIds.length) {
    host.hidden = true;
    host.replaceChildren();
    return;
  }
  host.hidden = false;
  host.replaceChildren();
  for (const [idx, fid] of completionIds.entries()) {
    const label = completionIds.length > 1 ? `★ 主定理 #${idx + 1} · ${fid.slice(0, 7)}` : `★ 主定理 · ${fid.slice(0, 7)}`;
    const btn = el('button', 'tag completion-pill', label);
    btn.type = 'button';
    btn.title = `点击查看主定理结论 ${fid}`;
    btn.onclick = () => {
      if (current !== binding) return;
      showFact(binding, fid);
      const dataIndex = binding.graphData?.nodes?.findIndex(n => n.id === fid) ?? -1;
      if (dataIndex >= 0 && binding.chart) {
        binding.chart.dispatchAction({ type: 'downplay', seriesIndex: 0 });
        binding.chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex });
      }
    };
    host.appendChild(btn);
  }
  if (parentId) {
    const seedCount = binding.seedFactSet?.size || 0;
    host.appendChild(el('span', 'tag seed-tag', `父项目 ${parentId}${seedCount ? ` · 挂载种子事实 ${seedCount} 条` : ''}`));
  }
  if (!allSubgoals.length) return;
  const solvedCount = allSubgoals.filter(s => s.status === 'solved').length;
  const abandonedCount = allSubgoals.filter(s => s.status === 'abandoned').length;
  const swatchWrap = el('span', 'legend');
  swatchWrap.appendChild(el('span', 'sg-swatch'));
  swatchWrap.appendChild(document.createTextNode('进行中的子目标'));
  host.appendChild(swatchWrap);
  const addToggle = (label, checked, onChange) => {
    const wrap = el('label', 'graph-toggle');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = Boolean(checked);
    box.onchange = () => onChange(box.checked);
    wrap.appendChild(box);
    wrap.appendChild(document.createTextNode(label));
    host.appendChild(wrap);
  };
  addToggle(`已解决 (${solvedCount})`, binding.showSolvedSubgoals, checked => {
    if (current !== binding) return;
    binding.showSolvedSubgoals = checked;
    if (binding.graphData) renderGraph(binding, binding.graphData);
  });
  addToggle(`已放弃 (${abandonedCount})`, binding.showAbandonedSubgoals, checked => {
    if (current !== binding) return;
    binding.showAbandonedSubgoals = checked;
    if (binding.graphData) renderGraph(binding, binding.graphData);
  });
}
function attachWorkspaceGraphClick(binding) {
  if (!binding.workspace || !binding.chart) return;
  const click = binding.graphClick = p => {
    if (binding.graphClick !== click || !canPickWorkspaceFact(binding) || p.dataType !== 'node') return;
    if (p.data?.nodeKind === 'subgoal') showSubgoal(binding, p.data.id);
    else showFact(binding, p.data.id);
  };
  binding.chart.off('click');
  binding.chart.on('click', click);
}
function renderGraph(binding, d) {
    binding.graphData = d;
    binding.facts = mergeGraphFacts(binding.facts, d.nodes, d.asOf);
    const provenance = d.provenance || null;
    binding.provenance = provenance;
    binding.seedFactSet = new Set(Array.isArray(provenance?.seedFactIds) ? provenance.seedFactIds : []);
    binding.importsByFactId = new Map();
    if (Array.isArray(provenance?.imports)) {
      for (const imp of provenance.imports) {
        for (const fid of (imp.importedParentFactIds || [])) binding.importsByFactId.set(fid, imp);
      }
    }
    const allSubgoals = Array.isArray(d.subgoals) ? d.subgoals : [];
    const allSubgoalEdges = Array.isArray(d.subgoal_edges) ? d.subgoal_edges : [];
    const factIds = new Set(d.nodes.map(n => n.id));
    const completionIds = Array.isArray(d.completion_fact_ids)
      ? [...new Set(d.completion_fact_ids.filter(id => factIds.has(id)))]
      : [];
    binding.completionFactIds = completionIds;
    binding.completionFactSet = new Set(completionIds);
    binding.subgoals = new Map(allSubgoals.map(s => [s.id, s]));
    binding.proofArtifacts?.setFacts?.(binding.facts, completionIds);
    renderGraphViewModeControls(binding);
    const refinementOverlay = (binding.graphViewMode === 'refinement' && binding.refinementOverlay && Array.isArray(binding.refinementOverlay.nodes) && binding.refinementOverlay.nodes.length)
      ? binding.refinementOverlay
      : null;
    const refinementNodeRoles = refinementOverlay ? new Map(refinementOverlay.nodes.map(n => [n.factId ?? n.id, n.diffRole])) : null;
    const refinementEdgeRoles = refinementOverlay
      ? new Map((refinementOverlay.edges || []).map(e => [`${e.source ?? e.to}->${e.target ?? e.from}`, e.diffRole]))
      : null;
    const refinementClosureSet = refinementNodeRoles ? new Set(refinementNodeRoles.keys()) : null;
    const canonicalArt = binding.proofArtifactsState?.canonicalArtifact || null;
    const canonicalClosureSet = (!refinementClosureSet && binding.graphViewMode === 'canonical' && canonicalArt && Array.isArray(canonicalArt.closureFactIds) && canonicalArt.closureFactIds.length)
      ? new Set(canonicalArt.closureFactIds)
      : null;
    const isolatedHl = (!refinementClosureSet && !canonicalClosureSet && binding.highlightClosure?.mode === 'isolate' && Array.isArray(binding.highlightClosure.closureFactIds) && binding.highlightClosure.closureFactIds.length)
      ? binding.highlightClosure
      : null;
    const isolatedClosureSet = isolatedHl ? new Set(isolatedHl.closureFactIds) : null;
    const activeSubsetSet = refinementClosureSet || canonicalClosureSet || isolatedClosureSet;
    const canonicalRootSet = canonicalClosureSet ? new Set(canonicalArt.rootFactIds || []) : null;
    const isolatedRootSet = isolatedHl ? new Set(isolatedHl.rootFactIds || []) : null;
    const subsetKey = refinementOverlay
      ? `refinement:${refinementOverlay.taskId}`
      : canonicalClosureSet
        ? `canonical:${canonicalArt.artifactId}`
        : isolatedHl
          ? `isolate:${isolatedHl.artifactId}`
          : 'research';
    const subsetChanged = binding.lastGraphSubsetKey !== undefined && binding.lastGraphSubsetKey !== subsetKey;
    binding.lastGraphSubsetKey = subsetKey;
    const displayFactNodes = activeSubsetSet
      ? d.nodes.filter(n => activeSubsetSet.has(n.id))
      : d.nodes;
    const displayFactIds = new Set(displayFactNodes.map(n => n.id));
    const displayFactEdges = activeSubsetSet
      ? d.edges.filter(e => displayFactIds.has(e.source) && displayFactIds.has(e.target))
      : d.edges;
    const highlightClosureSet = (!activeSubsetSet && binding.highlightClosure && Array.isArray(binding.highlightClosure.closureFactIds))
      ? new Set(binding.highlightClosure.closureFactIds)
      : null;
    const highlightRootSet = highlightClosureSet
      ? new Set(binding.highlightClosure.rootFactIds || [])
      : null;
    renderGraphSubgoalControls(binding, activeSubsetSet ? [] : allSubgoals);
    const visibleSubgoals = activeSubsetSet ? [] : allSubgoals.filter(s => s.status === 'active' || s.status === 'delegated'
      || (s.status === 'solved' && binding.showSolvedSubgoals)
      || (s.status === 'abandoned' && binding.showAbandonedSubgoals));
    const maxD = d.max_depth || 1, palette = graphPalette();
    const large = displayFactNodes.length > LARGE_GRAPH_THRESHOLD;
    const hadChart = Boolean(binding.chart);
    // When switching between full Research Graph and an isolated/canonical closure,
    // discard previous coordinates so ECharts runs a fresh centered adaptive layout.
    if (subsetChanged) binding.nodePositions?.clear();
    const savedPositions = (hadChart && !subsetChanged) ? captureGraphPositions(binding) : (binding.nodePositions ??= new Map());
    const hasSavedPositions = hadChart && !subsetChanged && savedPositions.size > 0;
    // Seed deterministic layered coordinates for large graphs (>500 nodes) or
    // preserve already-laid-out positions on incremental updates; normal graphs
    // keep the clean full-repulsion ECharts force layout with generous spacing.
    const layerCounts = (large || hasSavedPositions) ? new Map() : null;
    const layerCursor = (large || hasSavedPositions) ? new Map() : null;
    if (layerCounts) {
      for (const n of displayFactNodes) {
        const dp = n.depth || 0;
        layerCounts.set(dp, (layerCounts.get(dp) || 0) + 1);
      }
      for (const sg of visibleSubgoals) {
        const dp = sg.depth || 0;
        layerCounts.set(dp, (layerCounts.get(dp) || 0) + 1);
      }
    }
    const seedCoord = (id, dp, preds) => {
      if (hasSavedPositions) {
        const existing = savedPositions.get(id);
        if (existing) return existing;
        if (Array.isArray(preds) && preds.length) {
          let sx = 0, sy = 0, cnt = 0;
          for (const pid of preds) {
            const pos = savedPositions.get(pid);
            if (pos) { sx += pos.x; sy += pos.y; cnt++; }
          }
          if (cnt > 0) {
            const idx = layerCursor.get(dp) || 0;
            layerCursor.set(dp, idx + 1);
            const angle = (idx * 2.39996) % (2 * Math.PI);
            return { x: sx / cnt + Math.cos(angle) * 80, y: sy / cnt + Math.sin(angle) * 80 };
          }
        }
      }
      if (!large) return {};
      const idx = layerCursor.get(dp) || 0;
      layerCursor.set(dp, idx + 1);
      const count = layerCounts.get(dp) || 1;
      const radius = 140 + dp * 90;
      const angle = (2 * Math.PI * idx) / Math.max(1, count) + dp * 0.37;
      return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
    };
    const visibleSubgoalIds = new Set(visibleSubgoals.map(s => s.id));
    const nodes = displayFactNodes.map((n) => {
      const dp = n.depth || 0;
      const coords = seedCoord(n.id, dp, n.predecessors);
      const isSeed = binding.seedFactSet.has(n.id) || n.author === 'parent-seed';
      const isImported = binding.importsByFactId.has(n.id) || (typeof n.author === 'string' && n.author.startsWith('sub-'));
      const isCanonicalRoot = Boolean(canonicalRootSet?.has(n.id));
      const isIsolatedRoot = Boolean(isolatedRootSet?.has(n.id));
      const isHighlightRoot = Boolean(highlightRootSet?.has(n.id));
      const isCompletion = isCanonicalRoot || isIsolatedRoot || isHighlightRoot || binding.completionFactSet.has(n.id);
      const diffRole = refinementNodeRoles?.get(n.id) || null;
      const highlight = !highlightClosureSet ? null : !highlightClosureSet.has(n.id) ? 'dim' : isHighlightRoot ? 'root' : 'member';
      const flags = { isSeed, isImported, isCompletion, diffRole, highlight };
      const completionIdx = isCompletion ? completionIds.indexOf(n.id) : -1;
      const completionTag = isCanonicalRoot
        ? `★ 规范根结论`
        : isIsolatedRoot
          ? `★ 成果根结论`
          : isHighlightRoot
            ? `★ 闭包根事实`
            : (completionIds.length > 1 ? `★ 主定理 #${completionIdx + 1}` : '★ 主定理');
      return {
        id: n.id, name: n.title || n.id.slice(0, 7), nodeKind: 'fact', title: n.title, activeProofId: n.activeProofId,
        ...(isCompletion ? {
          symbol: 'diamond',
          symbolSize: Math.max(22, 12 + Math.min(16, dp * 2.5)),
          z: 10,
          label: { show: true, position: 'top', fontSize: 11, fontWeight: 700, color: palette.completionLabel, formatter: () => completionTag },
          emphasis: { label: { show: true } },
        } : {
          symbolSize: Math.min(22, (large ? 6 : 10) + dp * 2.5),
          ...(n.title && displayFactNodes.length <= 12 ? { label: { show: true, position: 'bottom',
            width: 108, overflow: 'truncate', fontSize: 11, color: palette.completionLabel } } : {}),
        }),
        itemStyle: factItemStyle(dp, maxD, palette, flags),
        depth: dp, author: n.author, ...flags,
        ...coords,
      };
    });
    for (const sg of visibleSubgoals) {
      const dp = sg.depth || 0;
      const coords = seedCoord(sg.id, dp, sg.dependsOnFactIds);
      nodes.push({
        id: sg.id, name: sg.id, nodeKind: 'subgoal', status: sg.status,
        symbol: 'roundRect', symbolRotate: 45, symbolSize: subgoalSymbolSize(sg.status),
        z: sg.status === 'active' || sg.status === 'delegated' ? 5 : 3,
        itemStyle: highlightClosureSet ? { ...subgoalItemStyle(sg.status, palette), opacity: 0.14 } : subgoalItemStyle(sg.status, palette),
        label: { show: false },
        emphasis: { scale: 1.35, label: { show: false } },
        depth: dp,
        ...coords,
      });
    }
    const links = displayFactEdges.map((e) => {
      if (refinementEdgeRoles) {
        const er = refinementEdgeRoles.get(`${e.source}->${e.target}`) || 'retained';
        return { source: e.source, target: e.target, diffRole: er, lineStyle: refinementEdgeStyle(er, palette) };
      }
      if (!highlightClosureSet) return { source: e.source, target: e.target };
      const inClosure = highlightClosureSet.has(e.source) && highlightClosureSet.has(e.target);
      return {
        source: e.source, target: e.target, inClosure,
        lineStyle: inClosure
          ? { color: palette.completionLabel, width: 1.8, opacity: 0.9 }
          : { opacity: 0.08 },
      };
    });
    for (const e of (activeSubsetSet ? [] : allSubgoalEdges)) {
      const srcVisible = displayFactIds.has(e.source) || visibleSubgoalIds.has(e.source);
      const dstVisible = displayFactIds.has(e.target) || visibleSubgoalIds.has(e.target);
      if (!srcVisible || !dstVisible) continue;
      const targetStatus = binding.subgoals.get(e.target)?.status || null;
      links.push({
        source: e.source, target: e.target, edgeKind: e.kind, targetStatus,
        lineStyle: subgoalEdgeStyle(e.kind, targetStatus, palette, large),
        emphasis: {
          lineStyle: {
            width: 2,
            opacity: 0.9,
          },
        },
      });
    }
    const graphHost = $('#graph');
    const graphChart = binding.chart ??= echarts.init(graphHost);
    if (!binding.graphResizeObserver && typeof ResizeObserver === 'function' && graphHost) {
      let resizeRaf = 0;
      binding.graphResizeObserver = new ResizeObserver(() => {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0;
          if (current === binding && binding.chart) resizeGraphChart(binding);
        });
      });
      binding.graphResizeObserver.observe(graphHost);
    }
    const rearmWorkspace = Boolean(binding.workspace && binding.graphClick);
    if (binding.workspace) binding.graphClick = null;
    const focusedForce = activeSubsetSet && !large
      ? { repulsion: 260, edgeLength: 105, gravity: 0.08 }
      : (large
        ? { repulsion: 90, edgeLength: 55, gravity: 0.12, layoutAnimation: false, friction: 0.65 }
        : { repulsion: 160, edgeLength: 80, gravity: 0.06 });
    graphChart.setOption({
      tooltip: {
        ...palette.tooltip, renderMode: 'html', className: 'graph-tooltip', confine: true,
        // ECharts accepts an HTMLElement here. Research text is never HTML.
        formatter: (p) => {
          if (current !== binding || p.dataType !== 'node') return '';
          if (p.data?.nodeKind === 'subgoal') return subgoalTooltip(p.data, binding.subgoals?.get(p.data.id));
          return factTooltip(p.data, binding.facts.get(p.data.id)?.statement);
        },
      },
      series: [{
        type: 'graph', layout: 'force', roam: true, draggable: true,
        // Frame the initial force layout without resetting a user's zoom on refresh.
        ...((!hadChart || subsetChanged) && !large && nodes.length >= 16 && graphHost.clientWidth > 0
          ? { zoom: Math.min(1, Math.max(0.6, graphHost.clientWidth / 560)) } : {}),
        force: focusedForce,
        label: { show: false },
        emphasis: { focus: 'adjacency', label: { show: false }, lineStyle: { width: 1.8, opacity: 0.9 } },
        blur: { itemStyle: { opacity: 0.14 }, lineStyle: { opacity: 0.06 } },
        lineStyle: { color: palette.edge, width: activeSubsetSet ? 1.4 : 1, opacity: activeSubsetSet ? 0.75 : (large ? 0.4 : 0.55), curveness: large ? 0 : 0.05 },
        edgeSymbol: ['none', 'arrow'], edgeSymbolSize: activeSubsetSet ? 6 : 5,
        data: nodes, links: links,
      }],
    }, subsetChanged);
    if (!binding.workspace) {
      graphChart.off('click');
      graphChart.on('click', (p) => {
        if (p.dataType !== 'node') return;
        if (p.data?.nodeKind === 'subgoal') showSubgoal(binding, p.data.id);
        else showFact(binding, p.data.id);
      });
    } else if (rearmWorkspace) {
      attachWorkspaceGraphClick(binding);
    }
    const activeCount = allSubgoals.filter(s => s.status === 'active').length;
    const prunedGraphSuffix = Number.isSafeInteger(d.pruned_count) && d.pruned_count > 0 ? ` · 剪枝 ${d.pruned_count}` : '';
    $('#graph-stat').textContent = refinementOverlay
      ? `精炼对比 (${refinementOverlay.branchName}) · 绿色新增 ${refinementOverlay.metrics?.addedCount ?? 0} · 橙色虚线剪枝 ${refinementOverlay.pruneCount ?? 0}（退出闭包，非撤销） · 灰色保留`
      : canonicalClosureSet
        ? `规范证明 (${canonicalArt.displayVersion}) · ${displayFactNodes.length}/${d.nodes.length} 条事实 · ${displayFactEdges.length} 条边 · 最大深度 ${canonicalArt.maxDepth ?? d.max_depth}`
        : isolatedHl
          ? `仅看闭包 (${isolatedHl.title || isolatedHl.artifactId}) · ${displayFactNodes.length}/${d.nodes.length} 条事实 · ${displayFactEdges.length} 条边${isolatedHl.maxDepth != null ? ` · 最大深度 ${isolatedHl.maxDepth}` : ''}`
          : `${d.nodes.length} 条事实${prunedGraphSuffix} · ${d.edges.length} 条边 · 最大深度 ${d.max_depth}`
            + (allSubgoals.length ? ` · 子目标进行中 ${activeCount} / ${allSubgoals.length}` : '');
    resizeGraphChart(binding);
}
function canPickWorkspaceFact(binding) {
  return current === binding && binding.tab === 'graph' && !document.hidden && binding.graphClick && !binding.proofJump;
}
const importLabels = { encapsulated: '封装导入', closure: '闭包导入' };
function detailLink(binding, host, id, open, label = id.slice(0, 10)) {
  const button = el('button', 'pred-link', label);
  button.type = 'button';
  button.title = id;
  button.setAttribute?.('aria-label', open === showFact ? `查看事实 ${id}` : `查看子目标 ${label}`);
  button.onclick = () => {
    if (host.contains(button) && (!binding.workspace || canPickWorkspaceFact(binding))) open(binding, id);
  };
  return button;
}
function renderFactDetail(binding, f, { loading = false, error = false } = {}) {
  const d = $('#fact-detail'); d.replaceChildren();
  const isSeed = binding.seedFactSet?.has(f.id) || f.author === 'parent-seed';
  const isCompletion = binding.completionFactSet?.has(f.id);
  const imp = binding.importsByFactId?.get(f.id) || null;
  const head = el('div', 'detail-head');
  head.appendChild(el('div', 'fid', f.id));
  if (isCompletion) head.appendChild(el('span', 'tag completion-tag', '★ 主定理结果'));
  if (isSeed) head.appendChild(el('span', 'tag seed-tag', '挂载种子事实'));
  if (imp) head.appendChild(el('span', 'tag import-tag', importLabels[imp.mode] || imp.mode));
  d.appendChild(head);
  if (f.title) {
    const title = el('div', 'fact-title');
    renderMarkdownMath(title, f.title);
    d.appendChild(title);
  }
  if (!f.activeProofId && (f.author || f.problem_id)) d.appendChild(el('div', 'muted', `${f.author || '?'} · ${f.problem_id || ''}`));
  if (isSeed && binding.provenance?.parentProjectId) {
    d.appendChild(el('div', 'muted', `只读种子事实，来自父项目 ${binding.provenance.parentProjectId}`));
  }
  const addSec = (h, txt) => { if (!txt) return; d.appendChild(el('div', 'sec-h', h)); const m = el('div', 'math'); renderMarkdownMath(m, txt); d.appendChild(m); };
  addSec('陈述', f.statement);
  const proofs = f.proofs ?? [];
  const selected = proofs.find(p => p.proofId === binding.previewProofId) ?? proofs.find(p => p.proofId === f.activeProofId);
  const proof = selected ?? f;
  if (f.activeProofId && !loading && !error) {
    const options = el('div', 'proof-choices');
    for (const [i, p] of proofs.entries()) {
      const active = p.proofId === f.activeProofId;
      const button = el('button', 'filter-pill' + (p === selected ? ' active' : ''),
        `证明 ${i + 1} · ${p.author}${active ? ' · 采用中' : ''}`);
      button.type = 'button';
      button.title = p.proofId;
      button.setAttribute('aria-pressed', String(p === selected));
      button.onclick = () => {
        if (current !== binding || binding.selectedFact !== f.id || !d.contains(button)
          || (binding.workspace && !canPickWorkspaceFact(binding))) return;
        binding.previewProofId = active ? null : p.proofId;
        renderFactDetail(binding, binding.facts.get(f.id));
      };
      options.appendChild(button);
    }
    d.appendChild(options);
    const adopted = !selected || selected.proofId === f.activeProofId;
    const topic = binding.collaboration?.objectives.find(o => o.objectiveId === proof.objectiveId);
    const meta = el('div', 'muted', [adopted ? '当前采用' : '备选 · 图中连边仍按采用证明显示',
      selected?.proofId ?? f.activeProofId].join(' · '));
    if (topic) meta.append(' · ', noteLink(binding, topic, topic.title));
    else if (proof.objectiveId) meta.append(` · 课题 ${proof.objectiveId}`);
    d.appendChild(meta);
  }
  if (proof.predecessors.length || f.activeProofId) {
    d.appendChild(el('div', 'sec-h', `直接前件 (${proof.predecessors.length})`));
    const wrap = el('div');
    for (const id of proof.predecessors) {
      const pred = binding.facts.get(id);
      if (pred) wrap.appendChild(detailLink(binding, d, id, showFact, pred.title || id));
      else wrap.appendChild(el('div', 'muted', `${id}（不在本图）`));
    }
    d.appendChild(wrap);
  }
  if (loading) d.appendChild(el('div', 'muted', '正在加载完整陈述和证明…'));
  else if (error) d.appendChild(el('div', 'muted', '无法加载完整证明。'));
  else {
    addSec('证明', proof.proof);
    addSec('直观思路', proof.intuition);
    if (proof.externalRefs?.length) {
      d.appendChild(el('div', 'sec-h', '引用文献'));
      for (const ref of proof.externalRefs) {
        const label = Object.entries(ref).map(([k, v]) => k + ': ' + (typeof v === 'object' ? JSON.stringify(v) : v)).join(' · ');
        d.appendChild(el('div', 'prov-row', label));
      }
    }
  }
  if (imp) {
    d.appendChild(el('div', 'sec-h', '子项目来源'));
    const box = el('div', 'prov-box');
    box.appendChild(el('div', 'muted', `来源 ${imp.childProjectId} · 子目标 ${imp.subgoalId} · ${importLabels[imp.mode] || imp.mode}（${imp.closureCount} 条内部事实）`));
    if (Array.isArray(imp.closure) && imp.closure.length) {
      const details = document.createElement('details');
      details.className = 'prov-details';
      const summary = document.createElement('summary');
      summary.textContent = `查看子项目已核验闭包 (${imp.closure.length})`;
      details.appendChild(summary);
      for (const item of imp.closure) {
        const row = el('div', 'prov-row');
        const idSpan = el('span', 'fid', item.childFactId.slice(0, 10));
        idSpan.title = item.childFactId;
        row.appendChild(idSpan);
        row.appendChild(el('span', 'muted', ` ${item.author}${item.selected ? ' [接口]' : ''}：${item.statementPreview || ''}`));
        details.appendChild(row);
      }
      box.appendChild(details);
    }
    d.appendChild(box);
  }
  if (binding.subgoals?.size) {
    const related = [...binding.subgoals.values()].filter(s => s.dependsOnFactIds.includes(f.id) || s.solvedFactIds.includes(f.id));
    if (related.length) {
      d.appendChild(el('div', 'sec-h', `相关子目标 (${related.length})`));
      const wrap = el('div');
      for (const sg of related) {
        wrap.appendChild(detailLink(binding, d, sg.id, showSubgoal, `${sg.id} [${subgoalLabels[sg.status] || sg.status}]`));
      }
      d.appendChild(wrap);
    }
  }
}
function renderSubgoalDetail(binding, sg) {
  const d = $('#fact-detail'); d.replaceChildren();
  const head = el('div', 'detail-head');
  head.appendChild(el('div', 'fid', sg.id));
  head.appendChild(el('span', `tag status-${sg.status}`, subgoalLabels[sg.status] || sg.status));
  if (sg.reopenCount > 0) head.appendChild(el('span', 'tag', `重新开启 ${sg.reopenCount} 次`));
  d.appendChild(head);
  const addSec = (h, txt) => { if (!txt) return; d.appendChild(el('div', 'sec-h', h)); const m = el('div', 'math'); renderMarkdownMath(m, txt); d.appendChild(m); };
  addSec('标题', sg.title);
  addSec('描述', sg.description);
  if (sg.abandonedReason) addSec('放弃原因', sg.abandonedReason);
  if (sg.delegatedProjectId) {
    d.appendChild(el('div', 'sec-h', '受委派的子项目'));
    d.appendChild(el('div', 'fid', sg.delegatedProjectId));
    if (binding.workspace && typeof binding.selectProject === 'function') {
      const jumpBtn = el('button', 'subproject-jump-btn', '切换到子项目看板 →');
      jumpBtn.type = 'button';
      jumpBtn.onclick = () => { void binding.selectProject(sg.delegatedProjectId); };
      d.appendChild(jumpBtn);
    }
  }
  const sgImports = (binding.provenance?.imports || []).filter(imp => imp.subgoalId === sg.id);
  if (sgImports.length) {
    d.appendChild(el('div', 'sec-h', '已合并的子项目'));
    for (const imp of sgImports) {
      const box = el('div', 'prov-box');
      box.appendChild(el('div', 'muted', `${imp.childProjectId} · ${importLabels[imp.mode] || imp.mode} · ${imp.closureCount} 条内部事实`));
      d.appendChild(box);
    }
  }
  if (sg.dependsOnFactIds?.length) {
    d.appendChild(el('div', 'sec-h', `依赖的事实 (${sg.dependsOnFactIds.length})`));
    const wrap = el('div');
    for (const id of sg.dependsOnFactIds) wrap.appendChild(detailLink(binding, d, id, showFact));
    d.appendChild(wrap);
  }
  if (sg.dependsOnSubgoalIds?.length) {
    d.appendChild(el('div', 'sec-h', `依赖的子目标 (${sg.dependsOnSubgoalIds.length})`));
    const wrap = el('div');
    for (const id of sg.dependsOnSubgoalIds) wrap.appendChild(detailLink(binding, d, id, showSubgoal, id));
    d.appendChild(wrap);
  }
  if (sg.solvedFactIds?.length) {
    d.appendChild(el('div', 'sec-h', `解决该子目标的事实 (${sg.solvedFactIds.length})`));
    const wrap = el('div');
    for (const id of sg.solvedFactIds) wrap.appendChild(detailLink(binding, d, id, showFact));
    d.appendChild(wrap);
  }
}
function showSubgoal(binding, id) {
  if (current !== binding) return;
  const sg = binding.subgoals?.get(id); if (!sg) return;
  binding.selectedFact = null;
  binding.selectedSubgoal = id;
  openNodeDetail(binding);
  renderSubgoalDetail(binding, sg);
}
function showFact(binding, id) {
  if (current !== binding) return;
  const f = binding.facts?.get(id); if (!f) return;
  binding.selectedSubgoal = null;
  binding.selectedFact = id;
  binding.previewProofId = null;
  $('#fact-detail').scrollTop = 0;
  openNodeDetail(binding);
  loadFactDetail(binding, f);
}
function loadFactDetail(binding, f) {
  const id = f.id;
  if (f.detailLoaded !== false) { renderFactDetail(binding, f); return; }
  const load = binding.fetchFact ?? (binding.request ? fid => api(binding, `/api/fact/${fid}`) : null);
  const asOf = binding.graphData?.asOf;
  if (!load || !asOf) { renderFactDetail(binding, f, { error: true }); return; }
  renderFactDetail(binding, f, { loading: true });
  Promise.resolve(load(id)).then(detail => {
    // Shared workspace readers can serve multiple surfaces. Never merge a
    // different surface's observation, or a late response after a graph refresh.
    if (current !== binding || binding.graphData?.asOf !== asOf) return;
    const latest = binding.facts?.get(id);
    if (!latest || latest.detailLoaded !== false) return;
    if (detail?.id !== id || detail.asOf !== asOf) {
      if (binding.selectedFact === id) renderFactDetail(binding, latest, { error: true });
      return;
    }
    const merged = { ...latest, ...detail, depth: latest.depth, detailLoaded: true };
    binding.facts.set(id, merged);
    if (binding.selectedFact === id) renderFactDetail(binding, merged);
  }, () => {
    const latest = binding.facts?.get(id);
    if (current === binding && binding.graphData?.asOf === asOf && binding.selectedFact === id && latest?.detailLoaded === false) {
      renderFactDetail(binding, latest, { error: true });
    }
  });
}

// ---- global memory ------------------------------------------------------- //
// channels whose entries are long markdown (summary/strategy) — render full, no clamp.
const LONGFORM = new Set(['elaboration', 'master_guidance', 'verification']);
const entryStatusLabels = {
  unverified: '未核验', verifying: '核验中', verified: '已核验', refuted: '已驳回',
  open: '待定', supported: '有支持', challenged: '有争议', revoked: '已撤销', abandoned: '已放弃',
};
function emptyChannel(subgoal) {
  return el('div', 'empty', subgoal ? `子目标 ${subgoal} 暂无记录` : '此频道暂无记录');
}
async function loadMemory(binding) {
  if (binding.memInit) return;
  binding.memInit = true;
  try {
    const d = await api(binding, '/api/channels');
    if (current !== binding) return;
    connError(false);
    const st = $('#mem-subtabs'); st.replaceChildren();
    d.channels.forEach((ch, i) => {
      const b = el('button', 'subtab' + (i === 0 ? ' active' : ''));
      b.type = 'button';
      b.setAttribute?.('aria-pressed', String(i === 0));
      b.title = ch.kind;
      b.appendChild(document.createTextNode(channelLabels.get(ch.kind) ?? ch.kind));
      b.appendChild(el('span', 'cnt', String(ch.count)));
      b.onclick = () => {
        if (current !== binding) return;
        st.querySelectorAll('.subtab').forEach(x => {
          x.classList.toggle('active', x === b);
          x.setAttribute?.('aria-pressed', String(x === b));
        });
        void loadChannel(binding, ch.kind);
      };
      st.appendChild(b);
    });
    if (d.channels.length) void loadChannel(binding, d.channels[0].kind);
  } catch { if (current === binding) { connError(true); binding.memInit = false; } }
}
function entrySubgoal(e) {
  return typeof e?.links?.subgoal === 'string' && e.links.subgoal.trim() ? e.links.subgoal.trim() : null;
}
function renderMemoryFilters(binding, rawEntries, onSelect) {
  const host = $('#mem-filters');
  if (!host) return;
  const counts = new Map();
  for (const e of rawEntries) {
    const sg = entrySubgoal(e);
    if (sg) counts.set(sg, (counts.get(sg) || 0) + 1);
  }
  if (!counts.size) {
    binding.subgoalFilter = null;
    host.hidden = true;
    host.replaceChildren();
    return;
  }
  if (binding.subgoalFilter && !counts.has(binding.subgoalFilter)) binding.subgoalFilter = null;
  host.hidden = false;
  host.replaceChildren();
  const makePill = (label, value) => {
    const btn = el('button', 'filter-pill' + (binding.subgoalFilter === value ? ' active' : ''), label);
    btn.type = 'button';
    btn.setAttribute?.('aria-pressed', String(binding.subgoalFilter === value));
    btn.onclick = () => {
      if (current !== binding) return;
      binding.subgoalFilter = binding.subgoalFilter === value ? null : value;
      onSelect();
    };
    return btn;
  };
  const allBtn = el('button', 'filter-pill' + (binding.subgoalFilter === null ? ' active' : ''), `全部 (${rawEntries.length})`);
  allBtn.type = 'button';
  allBtn.setAttribute?.('aria-pressed', String(binding.subgoalFilter === null));
  allBtn.onclick = () => {
    if (current !== binding || binding.subgoalFilter === null) return;
    binding.subgoalFilter = null;
    onSelect();
  };
  host.appendChild(allBtn);
  for (const sg of [...counts.keys()].sort()) {
    host.appendChild(makePill(`${sg} (${counts.get(sg)})`, sg));
  }
}
function renderChannelEntriesList(binding, entries, longform, rerender) {
  const list = $('#mem-list');
  const filtered = binding.subgoalFilter ? entries.filter(e => entrySubgoal(e) === binding.subgoalFilter) : entries;
  list.replaceChildren();
  if (!filtered.length) {
    list.appendChild(emptyChannel(binding.subgoalFilter));
    return;
  }
  const toggleSubgoal = sg => {
    if (current !== binding) return;
    binding.subgoalFilter = binding.subgoalFilter === sg ? null : sg;
    rerender();
  };
  for (const e of filtered) list.appendChild(renderEntry(e, longform, false, undefined, toggleSubgoal));
}
async function loadChannel(binding, kind) {
  const selection = binding.selection = {};
  const selected = () => current === binding && binding.selection === selection;
  const list = $('#mem-list'); list.replaceChildren(el('div', 'empty', '正在加载…'));
  const longform = LONGFORM.has(kind);
  try {
    const d = await api(binding, '/api/channel/' + encodeURIComponent(kind));
    if (!selected()) return;
    binding.subgoalFilter = null;
    const rerender = () => {
      renderMemoryFilters(binding, d.entries, rerender);
      renderChannelEntriesList(binding, d.entries, longform, rerender);
    };
    rerender();
  } catch { if (selected()) list.replaceChildren(el('div', 'empty', '无法加载此频道。')); }
}
const EVIDENCE_LAZY_THRESHOLD = 1600;
const SYNC_ENTRY_BATCH = 24;
const FRAME_ENTRY_BATCH = 16;
function safePreviewSlice(text, maxChars = 1400) {
  if (typeof text !== 'string' || text.length <= maxChars) return null;
  // Find a clean paragraph or line break with balanced $$ and $ delimiters so KaTeX never breaks.
  const window = text.slice(0, maxChars);
  let cut = window.lastIndexOf('\n\n');
  if (cut < 400) cut = window.lastIndexOf('\n');
  if (cut < 400) return null;
  const candidate = window.slice(0, cut);
  const displayCount = (candidate.match(/\$\$/g) || []).length;
  if (displayCount % 2 !== 0) return null;
  const withoutDisplay = candidate.replace(/\$\$/g, '');
  const inlineCount = (withoutDisplay.match(/(?<!\\)\$/g) || []).length;
  if (inlineCount % 2 !== 0) return null;
  return candidate;
}
function renderEntry(e, longform, expanded = false, openProof, onSubgoalClick) {
      const card = el('div', 'entry' + (longform ? ' longform' : ''));
      const head = el('div', 'entry-head');
      head.appendChild(el('span', 'entry-author', e.author || '?'));
      if (e.verdict) head.appendChild(el('span', 'tag ' + (e.verdict === 'correct' ? 'correct' : e.verdict === 'wrong' ? 'wrong' : ''), verdictLabels[e.verdict] || e.verdict));
      if (e.fact_id) {
        const label = String(e.fact_id).slice(0, 10), tag = el(openProof ? 'button' : 'span', 'tag fid', label);
        tag.title = String(e.fact_id);
        if (openProof) {
          tag.type = 'button';
          tag.setAttribute?.('aria-label', `查看证明 ${e.fact_id}`);
          tag.onclick = () => openProof(card);
        }
        head.appendChild(tag);
      }
      const sg = entrySubgoal(e);
      if (sg) {
        const sgTag = el(onSubgoalClick ? 'button' : 'span', 'tag subgoal', sg);
        if (onSubgoalClick) {
          sgTag.type = 'button';
          sgTag.setAttribute?.('aria-label', `按子目标筛选 ${sg}`);
          sgTag.onclick = () => onSubgoalClick(sg);
        }
        head.appendChild(sgTag);
      }
      if (e.cost_usd != null) head.appendChild(el('span', 'tag cost', '$' + e.cost_usd));
      if (e.status) {
        const cls = e.status === 'verified' ? 'tag verified'
          : (e.status === 'revoked' || e.status === 'abandoned') ? 'tag wrong' : 'tag';
        head.appendChild(el('span', cls, entryStatusLabels[e.status] || e.status));
      }
      head.appendChild(el('span', 'entry-ts', (e.timestamp_utc || '').slice(0, 19).replace('T', ' ')));
      card.appendChild(head);
      const claim = el('div', 'entry-claim'); renderMarkdownMath(claim, e.claim); card.appendChild(claim);
      if (e.verdict === 'wrong' && e.verification_report) {
        const issues = ['critical_errors', 'gaps'].flatMap(key => e.verification_report[key] ?? []);
        if (issues.some(item => item?.reason)) for (const item of issues) {
          const label = issueLabels[item.reason] ?? '未分类';
          card.appendChild(el('div', 'entry-evidence', `【${label}】${item.location}: ${item.issue}`));
        }
      }
      if (e.evidence) {
        const ev = el('div', 'entry-evidence' + (longform ? '' : expanded ? ' clamp open' : ' clamp'));
        const fullEvidence = textOf(e.evidence);
        const lazyPreview = (!longform && !expanded && fullEvidence.length > EVIDENCE_LAZY_THRESHOLD)
          ? safePreviewSlice(fullEvidence) : null;
        let fullRendered = !lazyPreview;
        renderMarkdownMath(ev, lazyPreview || fullEvidence);
        card.appendChild(ev);
        if (!longform) {
          const more = el('button', 'more');
          more.type = 'button';
          const setExpanded = open => {
            more.textContent = open ? '收起 ▴' : '展开 ▾';
            more.setAttribute?.('aria-expanded', String(open));
          };
          setExpanded(expanded);
          more.onclick = () => {
            const open = ev.classList.toggle('open');
            if (open && !fullRendered) {
              fullRendered = true;
              renderMarkdownMath(ev, fullEvidence);
            }
            setExpanded(open);
          };
          card.appendChild(more);
        }
      }
      return card;
}

// ---- init + polling ------------------------------------------------------ //
function unmountDashboard(binding) {
  if (current !== binding) return;
  current = undefined; // Invalidate pending work before disposing its visible state.
  clearInterval(binding.timer);
  binding.memChunkToken = (binding.memChunkToken || 0) + 1;
  binding.graphResizeObserver?.disconnect();
  binding.graphResizeObserver = undefined;
  binding.chart?.dispose();
  binding.chart = undefined;
  binding.chartSize = undefined;
  binding.nodePositions?.clear();
  binding.channelEntriesCache?.clear();
  binding.facts?.clear();
  binding.subgoals?.clear();
  setProjectBadge('');
  for (const selector of ['#project-badge', '#refresh-note', '#ov-cards', '#ov-research-mode', '#ov-workers', '#ov-channels', '#ov-authors',
    '#ov-verdicts', '#graph', '#graph-view-mode', '#graph-subgoal-controls', '#graph-stat', '#mem-subtabs', '#mem-filters', '#mem-list']) $(selector)?.replaceChildren();
  for (const hiddenSel of ['#ov-workers-panel', '#graph-view-mode', '#graph-subgoal-controls', '#mem-filters', '#proof-artifacts-panel', '#proof-refinement-panel']) {
    const node = $(hiddenSel);
    if (node) node.hidden = true;
  }
  const detailNode = $('#fact-detail');
  if (detailNode) detailNode.hidden = false;
  clearFactDetail();
  connError(true);
}
function clearFactDetail() {
  if (!current?.proofPanelOpen && !current?.refinementPanelOpen) setInspect(false);
  $('#fact-detail').replaceChildren(el('div', 'muted', '选择节点查看陈述、证明与直接前件。'));
}
const workspaceTabs = new Set(['overview', 'graph', 'memory']);
const canonicalFactId = value => typeof value === 'string' && value.length === 16 && /^[0-9a-f]{16}$/.test(value);
const sameWorkspaceScope = (a, b) => !!a && a.state === b.state && a.projectId === b.projectId && a.generation === b.generation
  && (a.state !== 'saved' || a.asOf === b.asOf);
const graphLayout = d => JSON.stringify([
  d.max_depth,
  d.nodes.map(n => [n.id, n.depth, n.author, n.title, n.activeProofId]),
  d.edges.map(e => [e.source, e.target]),
  Array.isArray(d.subgoals) ? d.subgoals.map(s => [s.id, s.status, s.depth]) : [],
  Array.isArray(d.subgoal_edges) ? d.subgoal_edges.map(e => [e.source, e.target, e.kind]) : [],
  d.provenance?.parentProjectId || null,
  Array.isArray(d.provenance?.seedFactIds) ? d.provenance.seedFactIds : [],
  Array.isArray(d.provenance?.imports) ? d.provenance.imports.map(i => i.importId) : [],
  Array.isArray(d.completion_fact_ids) ? d.completion_fact_ids : [],
]);
const factDetail = f => JSON.stringify([f.title, f.author, f.problem_id, f.statement, f.proof, f.intuition, f.predecessors, f.activeProofId, f.proofs]);
const subgoalDetailKey = s => JSON.stringify([s.id, s.status, s.title, s.description, s.abandonedReason, s.delegatedProjectId, s.reopenCount, s.dependsOnFactIds, s.dependsOnSubgoalIds, s.solvedFactIds]);
const entryContent = e => JSON.stringify([e.author, e.verdict, e.fact_id, e.cost_usd, e.status, entrySubgoal(e), e.timestamp_utc, e.claim, e.evidence, e.verification_report]);

function arrange(container, nodes) {
  const keep = new Set(nodes);
  for (const child of [...container.children]) if (!keep.has(child)) child.remove();
  for (const [i, child] of nodes.entries()) {
    const at = container.children[i];
    if (child !== at) container.insertBefore(child, at ?? null);
  }
}

function workspaceGraph(binding, data) {
  const selected = binding.selectedFact;
  const selectedSg = binding.selectedSubgoal;
  const old = selected && binding.facts?.get(selected);
  const versionChanged = binding.graphData?.asOf !== data.asOf;
  const oldSg = selectedSg && binding.subgoals?.get(selectedSg);
  const layout = graphLayout(data);
  if (layout !== binding.layout) {
    const hadPreviousLayout = binding.layout !== undefined;
    renderGraph(binding, data);
    binding.layout = layout;
    // When the project's Fact Graph changes (e.g. after fact_revoke or new verified fact),
    // refresh Proof Artifacts so live currentValidity updates immediately on screen.
    if (hadPreviousLayout && binding.scope?.projectId) {
      if (binding.proofArtifacts) void binding.proofArtifacts.refresh(binding.scope.projectId);
      if (binding.proofRefinement && binding.refinementPanelOpen) void binding.proofRefinement.refresh(binding.scope.projectId);
    }
  } else {
    binding.graphData = data;
    binding.facts = mergeGraphFacts(binding.facts, data.nodes, data.asOf);
    binding.subgoals = new Map((Array.isArray(data.subgoals) ? data.subgoals : []).map(s => [s.id, s]));
  }
  if (selectedSg) {
    const updatedSg = binding.subgoals?.get(selectedSg);
    if (!updatedSg) { binding.selectedSubgoal = null; clearFactDetail(); }
    else if (!oldSg || subgoalDetailKey(oldSg) !== subgoalDetailKey(updatedSg)) {
      const detail = $('#fact-detail'), scroll = detail.scrollTop;
      renderSubgoalDetail(binding, updatedSg);
      detail.scrollTop = scroll;
    }
    return;
  }
  if (!selected) return;
  const updated = binding.facts.get(selected);
  if (!updated) { binding.selectedFact = null; clearFactDetail(); }
  else if (versionChanged || !old || factDetail(old) !== factDetail(updated)) {
    const detail = $('#fact-detail'), scroll = detail.scrollTop;
    const switched = old?.activeProofId !== updated.activeProofId;
    if (switched) binding.previewProofId = null;
    loadFactDetail(binding, updated);
    detail.scrollTop = switched ? 0 : scroll;
  }
}

function applyWorkspaceMemoryFilter(binding, list, channel) {
  const visible = binding.subgoalFilter
    ? binding.entries.filter(row => row.subgoal === binding.subgoalFilter)
    : binding.entries;
  const readyNodes = [];
  for (const row of visible) if (row.node) readyNodes.push(row.node);
  arrange(list, readyNodes.length ? readyNodes
    : visible.length ? []
    : channel ? [emptyChannel(binding.subgoalFilter)] : []);
}

function workspaceMemory(binding, data, channel, entries, changes) {
  const subtabs = $('#mem-subtabs'), list = $('#mem-list');
  if (changes.data || changes.channel) {
    const next = new Map();
    for (const item of data.channels) {
      let row = binding.channels.get(item.kind);
      if (!row) {
        const button = el('button', 'subtab'), count = el('span', 'cnt');
        button.type = 'button';
        button.title = item.kind;
        button.append(document.createTextNode(channelLabels.get(item.kind) ?? item.kind), count);
        button.onclick = () => { if (current === binding) binding.workspace('memory', item.kind); };
        row = { button, count };
      }
      row.button.classList.toggle('active', item.kind === channel);
      row.button.setAttribute?.('aria-pressed', String(item.kind === channel));
      const count = String(item.count);
      if (row.count.textContent !== count) row.count.textContent = count;
      next.set(item.kind, row);
    }
    arrange(subtabs, [...next.values()].map(row => row.button));
    binding.channels = next;
  }
  if (!changes.entries) return;
  binding.memChunkToken = (binding.memChunkToken || 0) + 1;
  const chunkToken = binding.memChunkToken;
  const longform = LONGFORM.has(channel);
  const channelCache = binding.channelEntriesCache ??= new Map();
  if (binding.channel && binding.channel !== channel && binding.entries.length) {
    channelCache.set(binding.channel, binding.entries.filter(row => row.node));
  }
  const previous = channel === binding.channel
    ? binding.entries.slice()
    : (channelCache.get(channel) ?? []).slice();
  if (channel !== binding.channel) binding.subgoalFilter = null;
  binding.channel = channel;
  const rawEntries = entries ?? [];
  const onFilterChange = () => {
    renderMemoryFilters(binding, rawEntries, onFilterChange);
    applyWorkspaceMemoryFilter(binding, list, channel);
  };
  renderMemoryFilters(binding, rawEntries, onFilterChange);
  const byId = new Map();
  for (const item of previous) {
    if (!item.node) continue;
    const seen = byId.get(item.id) ?? [];
    seen.push(item); byId.set(item.id, seen);
  }
  const onSubgoalClick = sg => {
    if (current !== binding || binding.tab !== 'memory') return;
    binding.subgoalFilter = binding.subgoalFilter === sg ? null : sg;
    onFilterChange();
  };
  const buildEntryNode = (entry, old) => {
    const expanded = Boolean(old?.node?.querySelector('.entry-evidence.open'));
    const factId = entry.fact_id;
    const openProof = channel === 'verification' && canonicalFactId(factId) ? card => {
      if (current !== binding || document.hidden || binding.tab !== 'memory' || binding.channel !== 'verification'
          || card.parentNode !== list || !binding.scope) return;
      binding.selectedFact = null;
      binding.selectedSubgoal = null;
      clearFactDetail();
      switchTab('graph', { scope: binding.scope, factId });
    } : undefined;
    return renderEntry(entry, longform, expanded, openProof, onSubgoalClick);
  };
  const deferred = [];
  let syncBuilt = 0;
  binding.entries = rawEntries.map(entry => {
    const content = entryContent(entry), id = entry.id ?? content, sg = entrySubgoal(entry);
    const old = byId.get(id)?.shift();
    if (old?.content === content) return old;
    if (syncBuilt < SYNC_ENTRY_BATCH || typeof requestAnimationFrame !== 'function') {
      syncBuilt += 1;
      return { id, content, subgoal: sg, node: buildEntryNode(entry, old) };
    }
    const pendingRow = { id, content, subgoal: sg, node: null };
    deferred.push({ row: pendingRow, entry, old });
    return pendingRow;
  });
  applyWorkspaceMemoryFilter(binding, list, channel);
  if (deferred.length && typeof requestAnimationFrame === 'function') {
    let cursor = 0;
    const pump = () => {
      if (current !== binding || binding.memChunkToken !== chunkToken) return;
      const end = Math.min(deferred.length, cursor + FRAME_ENTRY_BATCH);
      for (; cursor < end; cursor++) {
        const item = deferred[cursor];
        item.row.node = buildEntryNode(item.entry, item.old);
      }
      applyWorkspaceMemoryFilter(binding, list, channel);
      if (cursor < deferred.length) requestAnimationFrame(pump);
      else if (binding.channel === channel) channelCache.set(channel, binding.entries.slice());
    };
    requestAnimationFrame(pump);
  } else if (channel) {
    channelCache.set(channel, binding.entries.slice());
  }
}

// Explicitly mounted by the workspace page; the old card and both document
// Previews continue to use mountDashboard's independent modes.
export function mountWorkspaceDashboard(onSelect, { fetchFact, selectProject, proofArtifacts = null, proofRefinement = null, projectLineage = null } = {}) {
  if (typeof onSelect !== 'function') throw new TypeError('Workspace dashboard requires a selection sink');
  if (current) unmountDashboard(current);
  const links = [...document.querySelectorAll('.nav-link')];
  const saved = links.map(link => link.onclick);
  const handlers = links.map(link => () => switchTab(link.dataset.tab));
  links.forEach((link, i) => { link.onclick = handlers[i]; });
  let binding;
  let projectList = [], currentProjectId = null, lastProofRefreshProjectId = null, lastLineageRefreshProjectId = null, lineageRefreshedOnRender = false;
  const getTab = () => $('.nav-link.active')?.dataset.tab ?? 'overview';
  const newBinding = () => ({
    workspace: onSelect,
    fetchFact,
    selectProject,
    proofArtifacts,
    proofArtifactsState: null,
    proofPanelOpen: false,
    proofRefinement,
    refinementState: null,
    refinementOverlay: null,
    refinementPanelOpen: false,
    graphViewMode: 'research',
    graphViewModeUserPinned: false,
    highlightClosure: null,
    tab: getTab(),
    channels: new Map(),
    entries: [],
    subgoalFilter: null,
  });
  binding = current = newBinding();
  const paHost = $('#proof-artifacts-panel');
  if (proofArtifacts && paHost) proofArtifacts.mount(paHost);
  const prHost = $('#proof-refinement-panel');
  if (proofRefinement && prHost) proofRefinement.mount(prHost);
  const lineageHost = $('#project-lineage-bar');
  if (projectLineage && lineageHost) projectLineage.mount(lineageHost);
  function renderProjectSwitcher() {
    const bar = $('#project-switcher');
    if (!bar) return;
    if (!Array.isArray(projectList) || projectList.length < 2) {
      bar.replaceChildren();
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.replaceChildren();
    bar.appendChild(el('span', 'project-switcher-label', '切换项目'));
    for (const item of projectList) {
      const active = item.projectId === currentProjectId;
      const btn = el('button', `project-switch-btn${active ? ' active' : ''}`);
      btn.type = 'button';
      btn.dataset.projectId = item.projectId;
      btn.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      btn.appendChild(el('span', `project-switch-dot state-${item.state}`));
      const shortId = item.label.replace(/^project-/, '').slice(0, 8);
      const statePrefix = item.state === 'active' ? '进行中'
        : item.state === 'paused' ? '已暂停'
        : item.state === 'stopped' ? '已停止'
        : item.state === 'blocked' ? '已阻塞'
        : item.state === 'completed' ? '已完成'
        : item.state || '主项目';
      btn.title = `${item.projectId} (${statePrefix})${item.subgoalId ? ` · ${item.subgoalId}` : ''}`;
      const parentText = item.label === '主项目'
        ? (item.state === 'completed' ? '主项目 · 已完成'
          : item.state === 'paused' ? '主项目 · 已暂停'
          : item.state === 'stopped' ? '主项目 · 已停止'
          : item.state === 'blocked' ? '主项目 · 已阻塞'
          : '主项目')
        : `${statePrefix} · ${shortId}`;
      btn.appendChild(el('span', 'project-switch-text', item.role === 'parent' ? parentText : `子项目 · ${item.label}`));
      btn.onclick = () => {
        if (active || current !== binding || btn.disabled) return;
        btn.disabled = true;
        btn.setAttribute?.('aria-busy', 'true');
        Promise.resolve(selectProject?.(item.projectId)).finally(() => {
          btn.disabled = false;
          btn.removeAttribute?.('aria-busy');
        });
      };
      bar.appendChild(btn);
    }
  }
  function clear() {
    if (current !== binding) return;
    lastProofRefreshProjectId = null;
    lastLineageRefreshProjectId = null;
    lineageRefreshedOnRender = false;
    projectLineage?.clear?.();
    unmountDashboard(binding);
    binding = current = newBinding();
  }
  return Object.freeze({ clear, render({ scope, tab, data, channel, entries, changes }) {
    if (current !== binding || !workspaceTabs.has(tab)) return;
    if (binding.scope && !sameWorkspaceScope(binding.scope, scope)) clear();
    binding.scope = scope;
    const snapshot = scope.state === 'snapshot';
    const project = snapshot && scope.projectName?.trim() && scope.projectName !== scope.projectId
      ? `${scope.projectName} · ${scope.projectId}` : scope.projectId;
    setProjectBadge(project, scope.projectId);
    if (projectLineage && lastLineageRefreshProjectId !== scope.projectId) {
      lastLineageRefreshProjectId = scope.projectId;
      lineageRefreshedOnRender = true;
      void projectLineage.refresh(scope.projectId);
    }
    if (tab === 'overview') renderOverview(data, project, binding, scope.projectId);
    if (tab === 'graph') {
      workspaceGraph(binding, data);
      if ((proofArtifacts || proofRefinement) && lastProofRefreshProjectId !== scope.projectId) {
        lastProofRefreshProjectId = scope.projectId;
        void proofArtifacts?.refresh?.(scope.projectId);
        void proofRefinement?.refresh?.(scope.projectId);
      }
    }
    if (tab === 'memory') workspaceMemory(binding, data, channel, entries, changes);
    if (snapshot) $('#refresh-note').textContent = `结束时间 ${new Date(scope.endedAt).toISOString()}`;
    else if (scope.state === 'saved') $('#refresh-note').textContent = `读取基准时间 ${new Date(scope.asOf).toISOString()}`;
    connError(false);
  }, projects(list, activeProjectId) {
    if (current !== binding) return;
    projectList = Array.isArray(list) ? list : [];
    currentProjectId = activeProjectId ?? null;
    renderProjectSwitcher();
  }, synced(scope) {
    if (current !== binding || !projectLineage || !scope?.projectId) return;
    if (lineageRefreshedOnRender && lastLineageRefreshProjectId === scope.projectId) {
      lineageRefreshedOnRender = false;
      return;
    }
    lineageRefreshedOnRender = false;
    lastLineageRefreshProjectId = scope.projectId;
    void projectLineage.refresh(scope.projectId);
  }, graphValidated(scope, data) {
    const target = binding;
    if (current !== target || target.tab !== 'graph' || document.hidden || !sameWorkspaceScope(target.scope, scope)) return;
    const jump = target.proofJump;
    target.proofJump = null;
    if (jump && sameWorkspaceScope(jump.scope, scope)) {
      if (jump.factId && data.nodes.some(node => node.id === jump.factId)) showFact(target, jump.factId);
      else if (jump.subgoalId && target.subgoals?.has(jump.subgoalId)) showSubgoal(target, jump.subgoalId);
    }
    // Re-arm only on a confirmed graph after a tab or chart change, not on each poll.
    if (!target.graphClick && target.chart) attachWorkspaceGraphClick(target);
  }, status({ state, text }) {
    if (current !== binding) return;
    const notice = $('#landing-state');
    notice.dataset.monitorState = state;
    notice.textContent = text;
  }, select(tab) {
    if (current === binding && workspaceTabs.has(tab)) switchTab(tab);
  }, setProofArtifactsState(paState) {
    if (current !== binding) return;
    binding.proofArtifactsState = paState;
    const hasCanonical = Boolean(paState?.canonicalArtifact?.closureFactIds?.length);
    if (!binding.graphViewModeUserPinned) {
      binding.graphViewMode = (paState?.permissions?.isCompleted && hasCanonical) ? 'canonical' : 'research';
    } else if (binding.graphViewMode === 'canonical' && !hasCanonical) {
      binding.graphViewMode = 'research';
    }
    renderGraphViewModeControls(binding);
    if (binding.graphData && binding.tab === 'graph') renderGraph(binding, binding.graphData);
  }, setHighlightClosure(hl) {
    if (current !== binding) return;
    binding.highlightClosure = hl || null;
    if (hl && (binding.graphViewMode === 'canonical' || binding.graphViewMode === 'refinement')) {
      binding.graphViewMode = 'research';
      binding.graphViewModeUserPinned = true;
    }
    renderGraphViewModeControls(binding);
    if (binding.graphData && binding.tab === 'graph') renderGraph(binding, binding.graphData);
  }, setRefinementState(prState) {
    if (current !== binding) return;
    binding.refinementState = prState || null;
    renderGraphViewModeControls(binding);
  }, setRefinementOverlay(overlay) {
    if (current !== binding) return;
    binding.refinementOverlay = overlay || null;
    if (overlay && overlay.nodes?.length) {
      binding.graphViewMode = 'refinement';
      binding.graphViewModeUserPinned = true;
    } else if (!overlay && binding.graphViewMode === 'refinement') {
      binding.graphViewMode = 'research';
    }
    renderGraphViewModeControls(binding);
    if (binding.graphData && binding.tab === 'graph') renderGraph(binding, binding.graphData);
  }, getTab, dispose() {
    if (current !== binding) return;
    lastProofRefreshProjectId = null;
    unmountDashboard(binding);
    links.forEach((link, i) => { if (link.onclick === handlers[i]) link.onclick = saved[i]; });
    projectList = []; currentProjectId = null;
    renderProjectSwitcher();
    const notice = $('#landing-state');
    delete notice.dataset.monitorState;
    notice.textContent = '尚未连接项目';
  } });
}

export function mountDashboard({ request, snapshot, notice } = {}) {
  // Only a trusted embedding module can supply data for this view. The page
  // never derives authority, an endpoint, or a project from the URL or a message.
  if (current) unmountDashboard(current);
  document.querySelectorAll('.nav-link').forEach(a => { a.onclick = () => switchTab(a.dataset.tab); });
  if (snapshot) {
    const binding = current = { snapshot: true };
    try {
      connError(false);
      setProjectBadge(snapshot.projectId, snapshot.projectId);
      $('#refresh-note').textContent = `快照 · 取样时间 ${new Date(snapshot.capturedAt).toISOString()}`;
      $('#ov-cards').append(el('div', 'empty', '此快照没有总览数据。'));
      $('#mem-list').append(el('div', 'empty', '证明图快照不含笔记与交流。'));
      switchTab('graph');
      renderGraph(binding, snapshot.graph);
      return () => unmountDashboard(binding);
    } catch (error) {
      unmountDashboard(binding);
      throw error;
    }
  }
  if (!request) {
    connError(true);
    if (notice) $('#conn-banner').textContent = notice;
    return () => {};
  }
  const binding = current = { request };
  connError(false);
  const refresh = () => {
    if (current !== binding) return;
    if ($('.nav-link.active')?.dataset.tab === 'graph') void loadGraph(binding);
    else void loadOverview(binding);
  };
  refresh();
  binding.timer = setInterval(refresh, 15000);
  return () => unmountDashboard(binding);
}
