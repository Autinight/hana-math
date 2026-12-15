import { hana } from '../assets/sdk.js';
import { mountHorizons } from './view.mjs';

const themeLink = document.getElementById('host-theme');
const startup = document.getElementById('startup');
const main = document.querySelector('main');
const refresh = document.getElementById('refresh');
let session, view;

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
  if (previous.visible) view.hide();
  main.hidden = true;
}

async function start() {
  if (session) return;
  const current = { visible: false };
  session = current;
  refresh.disabled = true;
  startup.hidden = false;
  startup.textContent = '正在加载研究视野…';
  try {
    await hana.ready();
    if (typeof hana.api?.fetch !== 'function') throw new Error('Archive API unavailable');
  } catch {
    if (session !== current) return;
    stop();
    startup.textContent = '研究视野暂不可用，请在 Hana 中刷新重试。';
    refresh.disabled = false;
    return;
  }
  if (session !== current) return;
  try { followTheme(hana.theme.getSnapshot()); } catch { /* Shared theme fallback. */ }
  try {
    current.stopTheme = hana.theme.subscribe(snapshot => {
      if (session === current) followTheme(snapshot);
    });
  } catch { /* The initial snapshot still applies. */ }
  view ??= mountHorizons(main, (path, init) => hana.api.fetch(path, init),
    typeof hana.cards?.open === 'function' ? () => hana.cards.open('research-dashboard-page') : null);
  startup.hidden = true;
  let hostVisible = true;
  current.onVisibility = () => {
    const visible = hostVisible && !document.hidden;
    if (session !== current || visible === current.visible) return;
    current.visible = visible;
    if (visible) {
      main.hidden = false;
      refresh.disabled = false;
      void view.refresh();
    } else {
      view.hide();
      refresh.disabled = true;
      main.hidden = true;
    }
  };
  document.addEventListener('visibilitychange', current.onVisibility);
  try {
    current.stopLifecycle = hana.lifecycle?.subscribe(snapshot => {
      hostVisible = snapshot.visible;
      current.onVisibility();
    });
  } catch { /* Document visibility still covers tab changes. */ }
  current.onVisibility();
}

refresh.onclick = () => session ? view.refresh() : start();
window.addEventListener('pagehide', stop);
window.addEventListener('pageshow', event => { if (event.persisted) void start(); });
void start();
