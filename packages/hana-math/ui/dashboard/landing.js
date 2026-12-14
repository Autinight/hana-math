import { hana } from '../assets/sdk.js';
import { installDashboardDrop } from '../assets/dashboard-launcher.mjs';
import { mountDashboard } from './app.js';
import { decodeSnapshotFile } from './snapshot.mjs';
import { startDashboard } from './theme.js';
import { installTabHitRegions } from './tab-hit-regions.mjs';
import { mountDashboardShell } from './shell.mjs';

// Only the legacy route opts into native document handoff; it is not a catalog entry.
// Neither URL input nor a selected file supplies a live-project identity.
const entry = document.body.dataset.dashboardEntry;
const ordinary = entry === 'card', workspaceMonitor = entry === 'page';
const EMPTY = '尚未连接项目';

mountDashboardShell(entry);

const input = document.querySelector('#snapshot-file');
const workspaceSnapshotInput = document.querySelector('#workspace-snapshot-file');
const workspaceSnapshotExit = document.querySelector('#workspace-snapshot-exit');
const state = document.querySelector('#landing-state');
const status = document.querySelector('#landing-status');
let generation = 0, importing = 0, stopSnapshot, stopDrop;
const dashboardReady = startDashboard(hana, { workspaceMonitor });
installTabHitRegions(hana, document.querySelector('.dashboard-landing > .header'));

document.getElementById('open-papers')?.addEventListener('click', async () => {
  status.textContent = '';
  try {
    await hana.ready();
    await hana.cards.open('paper-studio-page');
  } catch {
    status.textContent = '无法切换页面，请从 Hana 导航打开论文工作室。';
  }
});

function clearSnapshot() {
  stopSnapshot?.(); stopSnapshot = undefined;
  delete state.dataset.monitorState;
  if (workspaceSnapshotExit) workspaceSnapshotExit.hidden = true;
  if (!workspaceMonitor) state.textContent = EMPTY;
}
async function handleSnapshotFile(file) {
  const turn = ++importing, lifetime = generation;
  const current = () => lifetime === generation && turn === importing;
  status.textContent = '';
  let resumeMonitor = false;
  try {
    const snapshot = await decodeSnapshotFile(file);
    if (!current()) return;
    clearSnapshot();
    if (workspaceMonitor) {
      // Stop the live monitor before mounting the offline snapshot so polls cannot overwrite it.
      resumeMonitor = true;
      void startDashboard(hana, { workspaceMonitor: false });
      const switcher = document.querySelector('#project-switcher');
      if (switcher) { switcher.replaceChildren(); switcher.hidden = true; }
    }
    stopSnapshot = mountDashboard({ snapshot });
    state.dataset.monitorState = 'snapshot';
    state.textContent = '本地只读快照 · 不自动刷新';
    if (workspaceSnapshotExit) workspaceSnapshotExit.hidden = false;
  } catch {
    if (!current()) return;
    if (resumeMonitor) void startDashboard(hana, { workspaceMonitor: true });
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
