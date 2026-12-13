// Phase 4B: Clean, read-only Project Lineage, Historical Generations Drawer & Seed Review Alert strip.
// Strictly observational & navigational — zero multi-line text forms or heavy fork/snapshot builders
// (all complex research orchestration belongs to Agent conversations via `fork_project_from_proof`).

const PREFIX = '/workspace-monitor';

function makeEl(doc, tag, className = '', text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = String(text);
  return node;
}

function shortTag(id) {
  if (typeof id !== 'string' || !id) return '';
  return id.replace(/^project-/, '').slice(0, 8);
}

function truncateText(text, max = 96) {
  const s = String(text || '').trim().replace(/\s+/g, ' ');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function createProjectLineageController({
  fetchApi,
  onSelectProject = null,
  documentRef = globalThis.document,
} = {}) {
  let hostEl = null;
  let disposed = false;
  let requestToken = 0;
  let drawerOpen = false;
  let alertsExpanded = false;
  let state = {
    projectId: null,
    data: null,
    dataDigest: null,
    loading: false,
  };

  function hasVisibleContent(data) {
    if (!data || typeof data !== 'object') return false;
    const hasHist = Array.isArray(data.historicalGenerations) && data.historicalGenerations.length > 0;
    const isSup = data.isSuperseded === true;
    const hasDerived = Boolean(data.derivedFrom && data.derivedFrom.sourceProjectId);
    const hasPendingAlerts = Number.isInteger(data.seedReviewAlerts?.pendingCount) && data.seedReviewAlerts.pendingCount > 0;
    return hasHist || isSup || hasDerived || hasPendingAlerts;
  }

  function render() {
    if (disposed || !hostEl) return;
    const doc = hostEl.ownerDocument || documentRef;
    const data = state.data;
    if (!hasVisibleContent(data)) {
      hostEl.replaceChildren();
      hostEl.hidden = true;
      return;
    }

    hostEl.hidden = false;
    hostEl.replaceChildren();

    const row = makeEl(doc, 'div', 'lineage-strip-row');
    const histList = Array.isArray(data.historicalGenerations) ? data.historicalGenerations : [];
    const curGen = Number.isInteger(data.workspaceGeneration) ? data.workspaceGeneration : 1;
    const activeGen = Number.isInteger(data.activeWorkspaceGeneration) ? data.activeWorkspaceGeneration : curGen;

    // 1. Historical / Active Generation badge & collapsible read-only drawer
    if (data.isSuperseded === true) {
      const badge = makeEl(doc, 'span', 'lineage-pill lineage-pill-superseded', `历史代际 · Gen ${curGen}（只读封存）`);
      row.appendChild(badge);
      if (data.activeProjectId && data.activeProjectId !== data.projectId && typeof onSelectProject === 'function') {
        const backBtn = makeEl(doc, 'button', 'lineage-btn lineage-btn-return', `返回现役 Gen ${activeGen}`);
        backBtn.type = 'button';
        backBtn.dataset.action = 'return-active-generation';
        backBtn.dataset.projectId = data.activeProjectId;
        backBtn.onclick = () => {
          drawerOpen = false;
          return onSelectProject(data.activeProjectId);
        };
        row.appendChild(backBtn);
      }
    } else if (histList.length > 0) {
      const toggleBtn = makeEl(
        doc,
        'button',
        `lineage-btn lineage-drawer-toggle${drawerOpen ? ' is-open' : ''}`,
        `Gen ${curGen} · 历史 ${histList.length} 代 ${drawerOpen ? '▴' : '▾'}`,
      );
      toggleBtn.type = 'button';
      toggleBtn.dataset.action = 'toggle-history-drawer';
      toggleBtn.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
      toggleBtn.onclick = () => {
        drawerOpen = !drawerOpen;
        render();
      };
      row.appendChild(toggleBtn);
    }

    // 2. Compact Derived-From provenance badge
    if (data.derivedFrom && data.derivedFrom.sourceProjectId) {
      const srcLabel = data.derivedFrom.sourceProjectTitle
        ? truncateText(data.derivedFrom.sourceProjectTitle, 28)
        : shortTag(data.derivedFrom.sourceProjectId);
      const artLabel = data.derivedFrom.sourceArtifactTitle
        ? truncateText(data.derivedFrom.sourceArtifactTitle, 28)
        : (data.derivedFrom.sourceArtifactId || 'Proof Artifact');
      const badgeText = `衍生自：${srcLabel} · ${artLabel}`;
      if (data.derivedFrom.sourceSelectable && typeof onSelectProject === 'function') {
        const srcBtn = makeEl(doc, 'button', 'lineage-btn lineage-derived-badge', badgeText);
        srcBtn.type = 'button';
        srcBtn.dataset.action = 'jump-derived-source';
        srcBtn.dataset.sourceProjectId = data.derivedFrom.sourceProjectId;
        srcBtn.title = `只读查看源项目 ${data.derivedFrom.sourceProjectId}`;
        srcBtn.onclick = () => {
          drawerOpen = false;
          return onSelectProject(data.derivedFrom.sourceProjectId);
        };
        row.appendChild(srcBtn);
      } else {
        const srcSpan = makeEl(doc, 'span', 'lineage-pill lineage-derived-badge', badgeText);
        srcSpan.title = `源项目 ${data.derivedFrom.sourceProjectId}`;
        row.appendChild(srcSpan);
      }
    }

    if (row.childNodes.length > 0) {
      hostEl.appendChild(row);
    }

    // Collapsible read-only historical generations drawer
    if (drawerOpen && histList.length > 0 && data.isSuperseded !== true) {
      const drawer = makeEl(doc, 'div', 'lineage-history-drawer');
      drawer.dataset.role = 'historical-generations-drawer';
      drawer.appendChild(makeEl(doc, 'span', 'lineage-drawer-hint', '历史代际（只读封存，点击切换查阅）'));
      const listEl = makeEl(doc, 'div', 'lineage-history-list');
      for (const gen of histList) {
        const titlePart = gen.title ? ` · ${truncateText(gen.title, 32)}` : '';
        const text = `Gen ${gen.workspaceGeneration}${titlePart}（${shortTag(gen.projectId)}）`;
        if (gen.selectable && typeof onSelectProject === 'function') {
          const itemBtn = makeEl(doc, 'button', 'lineage-history-item', text);
          itemBtn.type = 'button';
          itemBtn.dataset.action = 'select-historical-generation';
          itemBtn.dataset.projectId = gen.projectId;
          itemBtn.onclick = () => {
            drawerOpen = false;
            return onSelectProject(gen.projectId);
          };
          listEl.appendChild(itemBtn);
        } else {
          listEl.appendChild(makeEl(doc, 'span', 'lineage-history-item is-disabled', text));
        }
      }
      drawer.appendChild(listEl);
      hostEl.appendChild(drawer);
    }

    // 3. Concise top read-only seed review alert banner (for source projects with pending downstream alerts)
    const pendingAlerts = (data.seedReviewAlerts?.alerts || []).filter((a) => a.reviewStatus === 'pending_review');
    if (pendingAlerts.length > 0) {
      const banner = makeEl(doc, 'div', 'lineage-alert-banner');
      banner.setAttribute('role', 'status');
      banner.dataset.role = 'seed-review-alert-banner';

      const first = pendingAlerts[0];
      const reporter = first.reporterProjectTitle
        ? truncateText(first.reporterProjectTitle, 24)
        : shortTag(first.reporterProjectId);
      const fullFid = typeof first.sourceFactId === 'string' ? first.sourceFactId : '';
      const alertTextEl = makeEl(doc, 'span', 'lineage-alert-text');
      alertTextEl.appendChild(makeEl(doc, 'span', '', `待复核基座告警（${pendingAlerts.length}）：来自 ${reporter} · Fact `));
      const fidCode = makeEl(doc, 'code', 'lineage-fact-id', fullFid);
      fidCode.dataset.factId = fullFid;
      fidCode.title = '完整 Fact ID，可复制后在对话中交由 Agent 复核';
      alertTextEl.appendChild(fidCode);
      alertTextEl.appendChild(makeEl(doc, 'span', '', ` — ${truncateText(first.reason, 72)} · 请复制 Fact ID 并在对话中交由 Agent 复核处理`));
      banner.appendChild(alertTextEl);

      if (pendingAlerts.length > 1) {
        const moreBtn = makeEl(doc, 'button', 'lineage-alert-toggle', alertsExpanded ? '收起' : `查看全部 ${pendingAlerts.length} 条`);
        moreBtn.type = 'button';
        moreBtn.dataset.action = 'toggle-alerts-list';
        moreBtn.onclick = () => {
          alertsExpanded = !alertsExpanded;
          render();
        };
        banner.appendChild(moreBtn);
      }
      hostEl.appendChild(banner);

      if (alertsExpanded && pendingAlerts.length > 1) {
        const details = makeEl(doc, 'div', 'lineage-alert-list');
        for (const alert of pendingAlerts) {
          const rep = alert.reporterProjectTitle
            ? truncateText(alert.reporterProjectTitle, 24)
            : shortTag(alert.reporterProjectId);
          const fid = typeof alert.sourceFactId === 'string' ? alert.sourceFactId : '';
          const itemEl = makeEl(doc, 'div', 'lineage-alert-item');
          itemEl.appendChild(makeEl(doc, 'span', '', `• ${rep} → Fact `));
          const itemFid = makeEl(doc, 'code', 'lineage-fact-id', fid);
          itemFid.dataset.factId = fid;
          itemFid.title = '完整 Fact ID，可复制后在对话中交由 Agent 复核';
          itemEl.appendChild(itemFid);
          itemEl.appendChild(makeEl(doc, 'span', '', `：${truncateText(alert.reason, 110)}`));
          details.appendChild(itemEl);
        }
        hostEl.appendChild(details);
      }
    }
  }

  async function refresh(projectId = null) {
    if (disposed || typeof fetchApi !== 'function') return null;
    const token = ++requestToken;
    state.loading = true;
    if (projectId && state.projectId !== projectId) {
      state.projectId = projectId;
      drawerOpen = false;
      alertsExpanded = false;
    }
    try {
      const resp = await fetchApi(`${PREFIX}/api/project-lineage`, { method: 'GET', cache: 'no-store' });
      if (disposed || token !== requestToken) return null;
      if (!resp || !resp.ok) {
        state.loading = false;
        const hadData = state.data !== null;
        state.data = null;
        state.dataDigest = null;
        if (hadData) render();
        return null;
      }
      const data = await resp.json();
      if (disposed || token !== requestToken) return null;
      state.loading = false;
      const nextData = data && typeof data === 'object' ? data : null;
      const nextDigest = nextData ? JSON.stringify(nextData) : null;
      state.projectId = nextData?.projectId ?? projectId;
      if (nextDigest !== state.dataDigest) {
        state.data = nextData;
        state.dataDigest = nextDigest;
        render();
      }
      return state.data;
    } catch {
      if (disposed || token !== requestToken) return null;
      state.loading = false;
      if (state.data !== null) {
        state.data = null;
        state.dataDigest = null;
        render();
      }
      return null;
    }
  }

  function clear() {
    requestToken += 1;
    drawerOpen = false;
    alertsExpanded = false;
    state = { projectId: null, data: null, dataDigest: null, loading: false };
    render();
  }

  return Object.freeze({
    mount(el) {
      hostEl = el || null;
      render();
    },
    refresh,
    clear,
    getState: () => ({ ...state, drawerOpen, alertsExpanded }),
    dispose() {
      disposed = true;
      requestToken += 1;
      if (hostEl) {
        hostEl.replaceChildren();
        hostEl.hidden = true;
      }
      hostEl = null;
    },
  });
}
