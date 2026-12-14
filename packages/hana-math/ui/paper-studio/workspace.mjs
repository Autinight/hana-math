import { hana } from '../assets/sdk.js';
import { mountPapersView } from './papers-view.mjs';

const root = document.getElementById('papers-root');
const themeLink = document.getElementById('host-theme');
let session, selection;

function followTheme(snapshot) {
  const appearance = snapshot?.appearance;
  document.documentElement.style.colorScheme = ['light', 'dark'].includes(appearance) ? appearance : '';
  if (snapshot?.cssUrl && themeLink.getAttribute('href') !== snapshot.cssUrl) {
    themeLink.href = snapshot.cssUrl;
  }
}

function stop() {
  if (!session) return;
  const previous = session;
  session = null;
  previous.stopTheme?.();
  previous.stopLifecycle?.();
  if (previous.onVisibility) document.removeEventListener('visibilitychange', previous.onVisibility);
  if (previous.view) {
    selection = previous.view.selection;
    previous.view.dispose();
  }
}

async function start() {
  if (session) return;
  const current = {};
  session = current;
  const notice = document.createElement('p');
  notice.className = 'muted';
  notice.setAttribute('role', 'status');
  notice.textContent = '正在加载论文工作室…';
  root.replaceChildren(notice);
  try {
    await hana.ready();
    if (typeof hana.api?.fetch !== 'function') throw new Error('Paper API unavailable');
  } catch {
    if (session !== current) return;
    notice.textContent = '论文工作室暂不可用，请在 Hana 中重试。';
    const retry = document.createElement('button');
    retry.className = 'landing-action';
    retry.textContent = '重试';
    retry.addEventListener('click', () => { stop(); void start(); });
    root.appendChild(retry);
    return;
  }
  if (session !== current) return;
  try { followTheme(hana.theme.getSnapshot()); } catch { /* The SDK can still publish changes. */ }
  try {
    current.stopTheme = hana.theme.subscribe(snapshot => {
      if (session === current) followTheme(snapshot);
    });
  } catch { /* Use the shared theme fallback. */ }

  current.view = mountPapersView(root, {
    selection,
    fetchApi: (path, init) => hana.api.fetch(path, init),
    saveFile: typeof hana.resources?.saveFile === 'function' ? input => hana.resources.saveFile(input) : null,
  });
  let hostVisible = true, visible = false;
  current.onVisibility = () => {
    const next = hostVisible && !document.hidden;
    if (session === current && next && !visible) void current.view.refresh();
    visible = next;
  };
  document.addEventListener('visibilitychange', current.onVisibility);
  try {
    current.stopLifecycle = hana.lifecycle?.subscribe(snapshot => {
      hostVisible = snapshot.visible;
      current.onVisibility();
    });
  } catch { /* Document visibility still covers browser tab changes. */ }
  current.onVisibility();
}

window.addEventListener('pagehide', stop);
window.addEventListener('pageshow', event => { if (event.persisted) void start(); });
void start();
