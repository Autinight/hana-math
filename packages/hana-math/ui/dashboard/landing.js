import { hana } from '../assets/sdk.js';
import { installDashboardDrop } from '../assets/dashboard-launcher.mjs';
import { mountDashboard } from './app.js';
import { decodeSnapshotFile } from './snapshot.mjs';
import { startDashboard } from './theme.js';
import { installTabHitRegions } from './tab-hit-regions.mjs';
import { mountPapersView } from './papers-view.mjs';

// Only the legacy route opts into native document handoff; it is not a catalog entry.
// Neither URL input nor a selected file supplies a live-project identity.
const entry = document.body.dataset.dashboardEntry;
const ordinary = entry === 'card', workspaceMonitor = entry === 'page';
const EMPTY = '尚未连接项目';

document.body.innerHTML = `
  <div id="conn-banner" hidden></div>
  <header class="header">
    <h1>研究看板</h1>
    <span class="badge badge-version">Danus</span>
    <span id="project-badge" class="badge badge-project"></span>
    <nav class="header-nav" aria-label="看板视图">
      <button type="button" class="nav-link active" data-tab="overview" aria-controls="tab-overview">总览</button>
      <button type="button" class="nav-link" data-tab="graph" aria-controls="tab-graph">事实图</button>
      <button type="button" class="nav-link" data-tab="memory" aria-controls="tab-memory">共享记忆</button>
      ${workspaceMonitor ? '<button type="button" class="nav-link" data-tab="papers" aria-controls="tab-papers">论文</button>' : ''}
    </nav>
    <span id="refresh-note" class="refresh-note"></span>
  </header>
  <div class="landing-tools">
    <span id="landing-state" role="status">${workspaceMonitor ? '正在确认研究状态' : EMPTY}</span>
    ${workspaceMonitor ? '<div id="project-switcher" class="project-switcher" role="group" aria-label="项目与子项目切换" hidden></div><div class="workspace-snapshot-tools"><label class="landing-action workspace-snapshot-import">导入快照 <input id="workspace-snapshot-file" type="file" accept=".hanamathgraph"></label><button class="landing-action workspace-snapshot-exit" id="workspace-snapshot-exit" type="button" hidden>返回实时看板</button></div>' : ''}
    ${ordinary ? '<label class="landing-action">导入只读快照 <input id="snapshot-file" type="file" accept=".hanamathgraph"></label><button class="landing-action" id="new-dashboard" type="button" disabled>新建空白看板文件…</button><span class="landing-hint">也可拖入 .hanamathboard，然后在创建项目的对话中绑定。</span>' : ''}
    <span id="landing-status" role="status"></span>
  </div>
  ${workspaceMonitor ? '<div id="project-lineage-bar" class="project-lineage-bar" hidden></div>' : ''}
  <main class="main">
    <!-- Overview -->
    <section id="tab-overview" class="tab active">
      <div id="ov-cards" class="cards"></div>
      <div id="ov-workers-panel" class="panel ov-workers-panel" hidden><div class="panel-h">Worker subgoal bindings</div><div id="ov-workers" class="chips"></div></div>
      <div class="ov-grid">
        <div class="panel"><div class="panel-h">Global-memory channels</div><div id="ov-channels" class="bars"></div></div>
        <div class="panel"><div class="panel-h">Verifier verdicts</div><div id="ov-verdicts"></div></div>
        <div class="panel"><div class="panel-h">Facts by author</div><div id="ov-authors" class="bars"></div></div>
      </div>
    </section>

    <!-- Fact Graph -->
    <section id="tab-graph" class="tab">
      <div class="graph-wrap">
        <div class="graph-toolbar">
          <span id="graph-view-mode" class="graph-view-mode" hidden></span>
          <span class="muted">size + shade = dependency depth:</span>
          <span class="legend">axiom</span>
          <span style="width:130px;height:11px;border-radius:6px;display:inline-block;background:linear-gradient(90deg,var(--dash-depth-shallow),var(--dash-depth-deep))"></span>
          <span class="legend">deep result</span>
          <span id="graph-subgoal-controls" class="graph-subgoal-controls" hidden></span>
          <span id="graph-stat" class="muted"></span>
        </div>
        <div id="graph" class="graph"></div>
        <aside id="fact-detail" class="fact-detail">
          <div class="muted">Click a node to inspect its statement, proof, and predecessors.</div>
        </aside>
        ${workspaceMonitor ? '<aside id="proof-artifacts-panel" class="proof-artifacts-panel" hidden></aside><aside id="proof-refinement-panel" class="proof-refinement-panel" hidden></aside>' : ''}
      </div>
    </section>

    <!-- Global Memory -->
    <section id="tab-memory" class="tab">
      <div id="mem-subtabs" class="subtabs"></div>
      <div id="mem-filters" class="mem-filters" hidden></div>
      <div id="mem-list" class="mem-list"></div>
    </section>

    ${workspaceMonitor ? `<!-- Paper Studio Papers View (Phase 3A) -->
    <section id="tab-papers" class="tab">
      <div id="papers-root" class="papers-root"></div>
    </section>` : ''}
  </main>
`;

const input = document.querySelector('#snapshot-file');
const workspaceSnapshotInput = document.querySelector('#workspace-snapshot-file');
const workspaceSnapshotExit = document.querySelector('#workspace-snapshot-exit');
const state = document.querySelector('#landing-state');
const status = document.querySelector('#landing-status');
let generation = 0, importing = 0, stopSnapshot, stopDrop;
const dashboardReady = startDashboard(hana, { workspaceMonitor });
installTabHitRegions(hana, document.querySelector('.dashboard-landing > .header'));

let papersView = null;
if (workspaceMonitor) {
  const papersRoot = document.querySelector('#papers-root');
  const papersTabBtn = document.querySelector('.nav-link[data-tab="papers"]');
  if (papersRoot && typeof hana?.api?.fetch === 'function') {
    papersView = mountPapersView(papersRoot, {
      fetchApi: async (path, init) => {
        await Promise.resolve(hana.ready());
        return hana.api.fetch(path, init);
      },
      saveFile: typeof hana?.resources?.saveFile === 'function'
        ? async input => {
          await Promise.resolve(hana.ready());
          return hana.resources.saveFile(input);
        }
        : null,
    });
    papersTabBtn?.addEventListener('click', () => {
      void papersView.refresh();
    });
    window.addEventListener('pagehide', () => papersView?.dispose());
  }
}

function clearSnapshot() {
  stopSnapshot?.(); stopSnapshot = undefined;
  delete document.body.dataset.hasSnapshot;
  if (workspaceSnapshotExit) workspaceSnapshotExit.hidden = true;
  if (!workspaceMonitor) state.textContent = EMPTY;
}
async function handleSnapshotFile(file) {
  const turn = ++importing, lifetime = generation;
  const current = () => lifetime === generation && turn === importing;
  clearSnapshot(); status.textContent = '';
  try {
    const snapshot = await decodeSnapshotFile(file);
    if (!current()) return;
    if (workspaceMonitor) {
      // Stop the live monitor before mounting the offline snapshot so polls cannot overwrite it.
      startDashboard(hana, { workspaceMonitor: false });
      const switcher = document.querySelector('#project-switcher');
      if (switcher) { switcher.replaceChildren(); switcher.hidden = true; }
    }
    document.body.dataset.hasSnapshot = '';
    stopSnapshot = mountDashboard({ snapshot });
    state.textContent = '本地只读快照 · 不自动刷新';
    if (workspaceSnapshotExit) workspaceSnapshotExit.hidden = false;
  } catch {
    if (!current()) return;
    clearSnapshot();
    status.textContent = '无法导入：请选择有效的 .hanamathgraph 快照（不超过 1 MiB）。';
  }
}
input?.addEventListener('change', async () => {
  const file = input.files?.length === 1 ? input.files[0] : null;
  input.value = '';
  if (!file) return;
  await handleSnapshotFile(file);
});
workspaceSnapshotInput?.addEventListener('change', async () => {
  const file = workspaceSnapshotInput.files?.length === 1 ? workspaceSnapshotInput.files[0] : null;
  workspaceSnapshotInput.value = '';
  if (!file) return;
  await handleSnapshotFile(file);
});
workspaceSnapshotExit?.addEventListener('click', () => {
  generation++;
  clearSnapshot();
  status.textContent = '';
  void startDashboard(hana, { workspaceMonitor: true });
});

async function armCard(ready) {
  if (!ordinary) return;
  const lifetime = generation;
  try {
    await ready;
    if (lifetime !== generation) return;
    stopDrop = installDashboardDrop(hana, document.body, status, document.querySelector('#new-dashboard'));
  } catch { /* The local snapshot importer remains available without the Host. */ }
}
if (ordinary) {
  window.addEventListener('pagehide', () => { generation++; clearSnapshot(); status.textContent = ''; stopDrop?.(); stopDrop = undefined; });
  window.addEventListener('pageshow', e => { if (e.persisted) void armCard(hana.ready()); });
  void armCard(dashboardReady);
}
