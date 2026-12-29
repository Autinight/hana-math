// The three entry points supply their own transport. No research data enters this markup.
const paths = {
  sigma: 'M18 5H6l6.5 7L6 19h12',
  overview: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v5H3zM14 15h7v5h-7z',
  graph: 'M12 8v4M6 16v-4h12v4M9 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0M15 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  memory: 'M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14',
  upload: 'M4 15v5h16v-5M12 15V3M7 8l5-5 5 5',
  arrow: 'M6 18 18 6M7 6h11v11',
  workers: 'M4 20v-1a6 6 0 0 1 12 0v1M6.5 6.5a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M17 4a3 3 0 0 1 0 6M18 14q3 1 3 6',
  check: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8 11l3 3 5-6',
  bars: 'M4 4v16h16M8 7h11M8 12h8M8 17h4',
};
const icon = name => `<svg class="symbol" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;

const workspaceTools = `
  <div id="project-switcher" class="project-switcher" role="group" aria-label="项目切换" hidden></div>
  <div class="workspace-snapshot-tools">
    <label class="landing-action">${icon('upload')}导入快照<input id="workspace-snapshot-file" type="file" accept=".hanamathgraph"></label>
    <button class="landing-action" id="workspace-snapshot-exit" type="button" hidden>返回实时看板</button>
    <button class="landing-action" id="open-papers" type="button">论文工作室${icon('arrow')}</button>
  </div>`;
const cardTools = `
  <label class="landing-action">${icon('upload')}导入只读快照<input id="snapshot-file" type="file" accept=".hanamathgraph"></label>
  <button class="landing-action" id="new-dashboard" type="button" disabled>新建空白看板文件…</button>
  <span class="muted">也可拖入 .hanamathboard，在任一助手对话中指定要绑定的项目。</span>`;

export function dashboardMarkup(entry) {
  const workspace = entry === 'page';
  const preview = entry === 'preview';
  return `
    <header class="header">
      <h1>${icon('sigma')}研究看板</h1>
      <nav class="header-nav" aria-label="看板视图">
        <button type="button" class="nav-link active" data-tab="overview" aria-controls="tab-overview" aria-pressed="true">${icon('overview')}总览</button>
        <button type="button" class="nav-link" data-tab="graph" aria-controls="tab-graph" aria-pressed="false">${icon('graph')}证明图</button>
        <button type="button" class="nav-link" data-tab="memory" aria-controls="tab-memory" aria-pressed="false">${icon('memory')}笔记与交流</button>
      </nav>
      <span id="refresh-note" class="refresh-note"></span>
    </header>
    <div id="conn-banner" class="conn-banner" role="status" hidden></div>
    <div class="landing-tools">
      ${preview ? '' : `<span id="landing-state" role="status">${workspace ? '正在确认研究状态' : '尚未连接项目'}</span>`}
      <span id="project-badge" class="badge-project"></span>
      ${workspace ? workspaceTools : preview ? '' : cardTools}
      ${preview ? '' : '<span id="landing-status" role="status"></span>'}
    </div>
    ${workspace ? '<div id="project-lineage-bar" class="project-lineage-bar" hidden></div>' : ''}
    <main class="main">
      ${workspace ? `<section class="workspace-empty">
        ${icon('graph')}<h2>等待研究项目</h2>
        <p>项目开始后，看板会自动跟踪。也可以用上方的「导入快照」查看已有的证明图。</p>
      </section>` : ''}
      <section id="tab-overview" class="tab active" aria-label="研究总览">
        <div id="ov-cards" class="cards"></div>
        <div class="ov-grid">
          <div class="ov-column">
            <section id="ov-workers-panel" class="panel" hidden>
              <h2 class="panel-h">${icon('workers')}课题与研究员<span id="ov-research-mode" class="tag" hidden></span></h2>
              <div id="ov-workers"></div>
            </section>
            <section class="panel"><h2 class="panel-h">${icon('bars')}事实贡献</h2><div id="ov-authors" class="bars"></div></section>
          </div>
          <div class="ov-column">
            <section class="panel"><h2 class="panel-h">${icon('check')}核验明细</h2><div id="ov-verdicts"></div></section>
            <section class="panel"><h2 class="panel-h">${icon('memory')}研究记录</h2><div id="ov-channels" class="bars"></div></section>
          </div>
        </div>
      </section>
      <section id="tab-graph" class="tab" aria-label="证明图">
        <div class="graph-wrap">
          <div class="graph-toolbar">
            <div id="graph-view-mode" class="graph-view-mode" hidden></div>
            <div class="graph-options">
              <span class="legend" title="节点大小与颜色深浅表示依赖深度">浅<span class="depth-scale"></span>深</span>
              <span id="graph-subgoal-controls" class="graph-subgoal-controls" hidden></span>
            </div>
          </div>
          <div class="graph-stage">
            <div id="graph" class="graph" aria-label="证明依赖图"></div>
            <div class="graph-footer">
              <div id="graph-stat" class="graph-stat"></div>
              <button type="button" class="landing-action" id="inspect-open" aria-controls="graph-inspector">查看详情</button>
            </div>
          </div>
          <aside id="graph-inspector" class="graph-inspector" aria-label="证明与节点详情">
            <button type="button" id="inspect-close">‹ 返回证明图</button>
            <section id="fact-detail" class="fact-detail" tabindex="0"><div class="muted">选择节点查看陈述、证明与直接前件。</div></section>
            ${workspace ? '<section id="proof-artifacts-panel" class="proof-artifacts-panel" hidden></section><section id="proof-refinement-panel" class="proof-refinement-panel" hidden></section>' : ''}
          </aside>
        </div>
      </section>
      <section id="tab-memory" class="tab" aria-label="笔记与交流">
        <nav id="mem-subtabs" class="subtabs" aria-label="研究记录"></nav>
        <div class="reading-column">
          <div id="mem-filters" class="mem-filters" hidden></div>
          <div id="mem-list" class="mem-list"></div>
        </div>
      </section>
    </main>`;
}

export function mountDashboardShell(entry, host = document.body) {
  host.innerHTML = dashboardMarkup(entry);
  const graph = document.getElementById('tab-graph');
  const open = document.getElementById('inspect-open');
  const close = document.getElementById('inspect-close');
  open.onclick = () => {
    graph.dataset.inspect = 'open';
    close.focus({ preventScroll: true });
  };
  close.onclick = () => {
    delete graph.dataset.inspect;
    open.focus({ preventScroll: true });
  };
  const escape = event => {
    if (event.key === 'Escape' && close.getClientRects().length) close.click();
  };
  document.addEventListener('keydown', escape);
  return () => document.removeEventListener('keydown', escape);
}
