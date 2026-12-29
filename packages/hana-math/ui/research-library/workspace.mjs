import { hana } from '../assets/sdk.js';
import { copyTextToClipboard } from '../dashboard/app.js';
import { mountDashboardShell } from '../dashboard/shell.mjs';
import { startDashboard, stopDashboard } from '../dashboard/theme.js';
import { installTabHitRegions } from '../dashboard/tab-hit-regions.mjs';
import { button, directoryItem, filterDirectory, node, renderEntry, rowId } from './reader.mjs';

const el = id => document.getElementById(id);
const library = el('library'), board = el('library-board');
const directory = el('directory'), reader = el('reader'), search = el('query');
const modes = ['projects', 'artifacts'];
const initial = archived => ({ archived, mode: 'projects', query: '', fullText: false, selected: {}, reading: false });
let scope = initial(false), home, catalog, currentRow, revision = 0;
let stopRegions, stopShell, stopTheme, stopVisibility;
const target = ({ projectId, artifactId, archived }) => ({ projectId, artifactId, archived });

async function fetchJson(path, init) {
  const res = await hana.api.fetch(path, init);
  if (res.status === 403) throw new Error('当前无法访问此项目');
  if (res.status === 404) throw new Error('此条目已变更，请刷新研究库');
  if (!res.ok) throw new Error('读取失败，请稍后刷新');
  return res.json();
}

const request = (action, input) => fetchJson('/library', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...input }),
});

function notice(text, undo) {
  el('notice').hidden = !text;
  el('message').textContent = text || '';
  el('undo').hidden = !undo;
  el('undo').onclick = undo || null;
}
el('dismiss').onclick = () => notice();

async function copy(text, done) {
  notice(await copyTextToClipboard(text) ? done : '请手动复制　' + text);
}

function setReading(value) {
  scope.reading = value;
  library.dataset.reading = String(value);
}

async function read(row, position) {
  const id = rowId(row);
  scope.selected[scope.mode] = id;
  for (const item of directory.children) item.setAttribute('aria-current', String(item.dataset.id === id));
  if (currentRow === row) return;
  currentRow = row;
  const current = ++revision;
  if (!position) reader.textContent = '正在读取…';
  try {
    const result = await request('read', target(row));
    if (current !== revision) return;
    renderEntry(reader, result, { select: follow, back: () => setReading(false), change, copy, open: openBoard });
    if (position?.proof && el('library-proof')) el('library-proof').open = true;
    reader.scrollTop = position?.top || 0;
  } catch (error) {
    if (current === revision) {
      currentRow = null;
      reader.textContent = error.message;
    }
  }
}

function display(position) {
  const { mode, archived, selected } = scope;
  const visible = scope.fullText ? catalog : filterDirectory(catalog, scope.query);
  for (const name of modes) {
    el(name).setAttribute('aria-pressed', String(name === mode));
    el(name).querySelector('span').textContent = visible[name].length;
  }
  const rows = visible[mode];
  const row = rows.find(r => rowId(r) === selected[mode]) || rows[0];
  library.dataset.empty = String(!row);
  directory.replaceChildren(...rows.map(entry => {
    const item = directoryItem(entry, () => {
      setReading(true);
      void read(entry);
    });
    item.dataset.id = rowId(entry);
    return item;
  }));
  if (!row) {
    revision++;
    currentRow = null;
    setReading(false);
    reader.replaceChildren();
    const noun = mode === 'projects' ? '项目' : '证明成果';
    const message = scope.query ? '没有匹配的' + noun + (scope.fullText ? '' : '，回车搜索全文') : (archived ? '没有已归档的' : '暂无') + noun;
    directory.append(node('div', 'empty', message));
    return;
  }
  setReading(scope.reading);
  const preserve = position?.id === rowId(row);
  directory.scrollTop = preserve ? position.left : 0;
  void read(row, preserve ? position : null);
  if (!preserve) directory.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
}

function position() {
  return { id: scope.selected[scope.mode], left: directory.scrollTop, top: reader.scrollTop, proof: el('library-proof')?.open };
}

async function refresh(saved = position()) {
  const current = ++revision;
  catalog = null;
  currentRow = null;
  library.dataset.archive = String(scope.archived);
  el('heading').textContent = scope.archived ? '已归档' : '研究库';
  el('scope').textContent = scope.archived ? '‹ 返回研究库' : '已归档 ›';
  search.placeholder = (scope.archived ? '搜索归档' : '项目、成果或 ID') + ' · 回车搜索全文';
  search.setAttribute('aria-label', search.placeholder);
  search.value = scope.query;
  el('refresh').disabled = true;
  directory.inert = true;
  reader.inert = true;
  try {
    const result = await request('list', { archived: scope.archived, query: scope.fullText ? scope.query : '' });
    if (current !== revision) return;
    catalog = result;
    el('unavailable').hidden = !result.unavailable;
    el('unavailable').textContent = result.unavailable ? '部分条目暂时无法读取，请稍后刷新。' : '';
  } catch (error) {
    if (current !== revision) return;
    library.dataset.empty = 'true';
    setReading(false);
    reader.replaceChildren();
    directory.replaceChildren(node('div', 'empty', error.message));
    for (const mode of modes) el(mode).querySelector('span').textContent = '';
    return;
  } finally {
    if (current === revision) {
      directory.inert = reader.inert = false;
      el('refresh').disabled = false;
    }
  }
  display(saved);
}

function switchScope() {
  if (!scope.archived) {
    home = { scope, position: position() };
    scope = initial(true);
    scope.mode = home.scope.mode;
  } else scope = home.scope;
}

function follow(row) {
  if (row.archived !== scope.archived) switchScope();
  scope.mode = row.artifactId ? 'artifacts' : 'projects';
  scope.selected[scope.mode] = rowId(row);
  scope.query = '';
  scope.fullText = false;
  setReading(true);
  void refresh(null);
}

async function change(row, action) {
  reader.inert = true;
  el('undo').disabled = true;
  try {
    await request(action, target(row));
    if (action === 'reset_description') notice('已恢复原文');
    else {
      const archived = action === 'archive';
      const moved = { ...row, archived };
      if (archived === scope.archived) scope.selected[scope.mode] = rowId(row);
      else if (!archived) home.scope.selected[scope.mode] = rowId(row);
      notice('「' + row.title + '」' + (archived ? '已归档' : '已恢复'), () => change(moved, archived ? 'restore' : 'archive'));
    }
    await refresh();
  } catch (error) { notice(error.message); }
  finally { reader.inert = false; el('undo').disabled = false; }
}

function bindHeader() {
  stopRegions = installTabHitRegions(hana, el('library-header'), 'input,button');
}

async function openBoard(row) {
  const saved = position();
  library.inert = true;
  try {
    const selected = await request('open', target(row));
    if (selected.projectId !== row.projectId) throw new Error('无法打开此项目的看板');
    let initialArtifact;
    if (row.artifactId) {
      const result = await fetchJson('/workspace-monitor/api/proof-artifacts/' + row.artifactId, { method: 'GET', cache: 'no-store' });
      initialArtifact = result.artifact;
      if (initialArtifact?.artifactId !== row.artifactId || initialArtifact.projectId !== row.projectId) throw new Error('无法定位此证明');
    }
    stopRegions();
    library.hidden = true;
    board.hidden = false;
    stopShell = mountDashboardShell('page', board);
    const back = button('← 返回' + (scope.archived ? '已归档' : '研究库'), () => closeBoard(saved), 'landing-action');
    board.querySelector('.workspace-snapshot-tools').replaceChildren(back);
    stopRegions = installTabHitRegions(hana, board.querySelector('.header'));
    await startDashboard(hana, { workspaceMonitor: true, initialArtifact });
  } catch (error) {
    await closeBoard(saved);
    notice(error.message);
  } finally { library.inert = false; }
}

async function closeBoard(saved) {
  stopDashboard();
  stopShell?.();
  stopRegions();
  board.hidden = true;
  board.replaceChildren();
  library.hidden = false;
  bindHeader();
  followTheme(hana.theme.getSnapshot());
  library.inert = true;
  try { await request('close'); }
  catch { notice('未能关闭看板选择，请刷新研究库'); }
  finally { library.inert = false; }
  await refresh(saved);
}

for (const mode of modes) el(mode).onclick = () => {
  if (mode === scope.mode) return;
  scope.mode = mode;
  setReading(false);
  if (catalog) display();
};
el('scope').onclick = () => {
  notice();
  switchScope();
  void refresh(scope.archived ? null : home.position);
};
search.oninput = event => {
  if (event.isComposing) return;
  scope.query = search.value;
  setReading(false);
  if (scope.fullText) {
    scope.fullText = false;
    void refresh(null);
  } else if (catalog) display();
};
search.onkeydown = event => {
  if (event.key !== 'Enter' || event.isComposing || !scope.query.trim()) return;
  scope.fullText = true;
  void refresh(null);
};

function followTheme(snapshot) {
  const { appearance, cssUrl } = snapshot || {};
  if (appearance) document.documentElement.style.colorScheme = appearance;
  if (cssUrl && el('host-theme').getAttribute('href') !== cssUrl) el('host-theme').href = cssUrl;
}

async function start() {
  el('refresh').disabled = true;
  try {
    await hana.ready();
    followTheme(hana.theme.getSnapshot());
    stopTheme = hana.theme.subscribe(followTheme);
    bindHeader();
    stopVisibility = hana.lifecycle?.subscribe(({ visible }) => {
      if (visible && board.hidden && catalog) void refresh();
    });
    el('refresh').onclick = () => refresh();
    await refresh();
  } catch {
    el('refresh').disabled = false;
    directory.textContent = '暂时无法连接研究库，请刷新重试。';
  }
}

el('refresh').onclick = start;
window.addEventListener('pagehide', () => {
  revision++;
  stopRegions?.();
  stopVisibility?.();
  stopTheme?.();
});
window.addEventListener('pageshow', event => { if (event.persisted) void start(); });
void start();
