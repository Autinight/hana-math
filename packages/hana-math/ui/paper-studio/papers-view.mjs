// Paper Studio workspace.
// Displays Paper Studio papers, currentVersion, source project mappings,
// sections, Auditor/Referee/Citation status, inline PDF preview, and arXiv zip download.
'use strict';

const API_BASE = '/papers/api';

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = String(text);
  return node;
}

function statusBadge(status, frozen) {
  if (status === 'READY' || frozen) return { text: 'READY', cls: 'paper-badge is-ready' };
  if (status === 'DRAFT') return { text: 'DRAFT', cls: 'paper-badge is-draft' };
  if (status === 'IN_PROGRESS') return { text: '起草中', cls: 'paper-badge is-progress' };
  return { text: status || '未知', cls: 'paper-badge' };
}

function ledgerBadgeClass(status) {
  if (status === 'verified') return 'paper-ledger-status is-verified';
  if (status === 'user_accepted') return 'paper-ledger-status is-accepted';
  if (status === 'mismatch' || status === 'hallucinated') return 'paper-ledger-status is-danger';
  return 'paper-ledger-status is-unverified';
}

function fmtTime(ts) {
  if (!Number.isSafeInteger(ts) || ts <= 0) return '—';
  try { return new Date(ts).toLocaleString(); } catch { return '—'; }
}

export function mountPapersView(root, { fetchApi, saveFile = null, selection = {} }) {
  if (!root || typeof fetchApi !== 'function') {
    return Object.freeze({ refresh: async () => {}, dispose: () => {} });
  }

  let disposed = false;
  let listRequest = 0, detailRequest = 0;
  let { includeArchived = false, selectedPaperId = null, selectedVersion = null } = selection;
  let papers = [];
  let detailCache = null;
  let activeObjectUrls = [];

  function revokeObjectUrls() {
    for (const url of activeObjectUrls) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    activeObjectUrls = [];
  }

  async function fetchJson(subPath) {
    const res = await fetchApi(`${API_BASE}${subPath}`, { method: 'GET', cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function fetchArtifactBlob(paperId, version, kind) {
    const res = await fetchApi(`${API_BASE}/artifact/${encodeURIComponent(paperId)}/${encodeURIComponent(version)}/${encodeURIComponent(kind)}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.blob();
  }

  function bytesToBase64(bytes) {
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return btoa(chunks.join(''));
  }

  async function triggerDownload(paperId, version, kind, filename, isCurrent) {
    const blob = await fetchArtifactBlob(paperId, version, kind);
    if (!isCurrent()) return;
    const mimeType = kind === 'zip' ? 'application/zip' : 'application/pdf';
    if (typeof saveFile === 'function') {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!isCurrent()) return;
      const result = await saveFile({
        suggestedName: filename,
        mimeType,
        contentBase64: bytesToBase64(bytes),
      });
      if (result?.kind === 'canceled') return { status: 'canceled' };
      if (result?.kind === 'saved') {
        const savedPath = typeof result.resource?.path === 'string' ? result.resource.path : null;
        return { status: 'saved', path: savedPath };
      }
      if (result?.kind === 'download-started') return { status: 'download-started' };
      if (result?.kind === 'conflict') throw new Error('SAVE_CONFLICT');
      return { status: 'saved', path: null };
    }
    const url = URL.createObjectURL(blob);
    activeObjectUrls.push(url);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return { status: 'download-started' };
  }

  function renderEmpty(container, title, subtitle) {
    container.replaceChildren();
    const box = el('div', 'papers-empty');
    box.append(el('h3', '', title), el('p', 'muted', subtitle));
    container.appendChild(box);
  }

  function renderDetail(detailPane) {
    revokeObjectUrls();
    if (!detailCache) {
      renderEmpty(detailPane, '请选择一篇论文', '点击左侧论文卡片查看版本快照、源项目映射、审稿/引文状态、PDF 预览与 arXiv 源码下载。');
      return;
    }

    const d = detailCache;
    const versions = Array.isArray(d.versions) ? d.versions : [];
    const activeVerObj = versions.find(v => v.version === selectedVersion)
      || versions.find(v => v.version === d.currentVersion)
      || versions.at(-1)
      || null;
    if (activeVerObj) selectedVersion = activeVerObj.version;

    detailPane.replaceChildren();

    // Header
    const head = el('div', 'paper-detail-head');
    const titleWrap = el('div', 'paper-detail-title-wrap');
    titleWrap.append(el('h2', 'paper-detail-title', d.title || d.paperId));
    const metaRow = el('div', 'paper-meta-row');
    metaRow.append(el('code', '', d.paperId));
    if (d.currentVersion) {
      metaRow.append(el('span', 'paper-badge is-ready', `当前 READY: ${d.currentVersion}`));
    } else {
      metaRow.append(el('span', 'paper-badge is-draft', '尚无 READY 版本'));
    }
    if (d.archived) metaRow.append(el('span', 'paper-badge', '已归档'));
    titleWrap.appendChild(metaRow);
    head.appendChild(titleWrap);

    // Version pills
    if (versions.length > 0) {
      const verBar = el('div', 'paper-version-bar');
      verBar.setAttribute('role', 'tablist');
      verBar.setAttribute('aria-label', '论文版本切换');
      for (const v of versions) {
        const btn = el('button', `paper-ver-pill${v.version === selectedVersion ? ' active' : ''}`);
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(v.version === selectedVersion));
        const badge = statusBadge(v.status, v.frozen);
        btn.append(el('span', '', `${v.version} · ${v.pipeline === 'polish' ? '精修' : '起草'}`));
        btn.append(el('span', badge.cls, badge.text));
        btn.addEventListener('click', () => {
          selectedVersion = v.version;
          renderDetail(detailPane);
        });
        verBar.appendChild(btn);
      }
      head.appendChild(verBar);
    }
    detailPane.appendChild(head);

    // Source project & pinned Proof Artifact mappings (Phase 4A/4B/4C)
    const srcPanel = el('div', 'panel paper-section-panel');
    srcPanel.appendChild(el('div', 'panel-h', '源研究项目与固定 Proof Artifact 绑定（严格只读）'));
    const srcList = el('div', 'paper-sources-list');
    const bindingByKey = new Map(
      (Array.isArray(d.artifactBindings) ? d.artifactBindings : [])
        .map(b => [b.artifactId ? `${b.projectId}:${b.artifactId}` : b.projectId, b]),
    );
    for (const s of d.sources || []) {
      const chip = el('div', 'paper-source-chip');
      chip.append(el('strong', '', s.label || s.projectId));
      chip.append(el('code', '', s.projectId));
      const bind = bindingByKey.get(s.artifactId ? `${s.projectId}:${s.artifactId}` : s.projectId) || null;
      if (s.artifactId) {
        chip.append(el('span', 'paper-badge', `📌 ${s.artifactDisplayVersion || s.artifactId} · hash ${(s.artifactContentHash || '').slice(0, 10)}`));
        if (bind?.currentValidity?.status === 'invalid') {
          chip.append(el('span', 'paper-badge is-draft', `⚠ 依赖含已撤销事实 (${(bind.currentValidity.revokedFactIds || []).length})`));
        }
        if (bind?.upgradeAvailable && bind?.latestArtifact) {
          const delta = bind.diffSummary?.factCountDelta ?? 0;
          const deltaStr = delta > 0 ? `+${delta}` : String(delta);
          chip.append(el('span', 'paper-badge is-progress',
            `⬆ 可选升级 ${bind.latestArtifact.displayVersion} (Δ ${deltaStr} facts, 现版本保持锁定)`));
        }
      }
      const ids = Array.isArray(s.headlineFactIds) ? s.headlineFactIds : [];
      chip.append(el('span', 'muted', `★ 主定理 (${ids.length}): ${ids.map(id => id.slice(0, 8)).join(', ') || '—'}`));
      srcList.appendChild(chip);
    }
    srcPanel.appendChild(srcList);
    if (Array.isArray(d.revocationAlerts) && d.revocationAlerts.length > 0) {
      const latestAlert = d.revocationAlerts.at(-1);
      srcPanel.appendChild(el('div', 'pa-alert pa-alert-error',
        `⚠ 跨版本撤销广播：源项目 ${latestAlert.projectId} 撤销了 ${(latestAlert.revokedFactIds || []).length} 条事实，历史论文快照保持完整但请复核数学有效性。`));
    }
    if (Array.isArray(d.refinementProposals) && d.refinementProposals.length > 0) {
      const pending = d.refinementProposals.filter(p => p.status === 'pending_authorization').length;
      const authorized = d.refinementProposals.filter(p => p.status === 'authorized').length;
      srcPanel.appendChild(el('div', 'muted',
        `精炼提案 (Refinement Proposals)：共 ${d.refinementProposals.length} 条 · 待授权 ${pending} · 已转源项目精炼 ${authorized}`));
    }
    detailPane.appendChild(srcPanel);

    if (!activeVerObj) return;

    // 4 KPI cards: Compile, Referee, Reader Diagnosis, Citations
    const cards = el('div', 'cards paper-kpis');

    const comp = activeVerObj.compile;
    const cCard = el('div', 'card');
    cCard.append(el('div', 'card-label', 'TeX 编译'));
    cCard.append(el('div', `card-value ${comp?.ok ? 'is-ok' : ''}`, comp ? (comp.ok ? `通过 · ${comp.pdfPages || 0} 页` : `失败 (${comp.errorCount || 0} 错)`) : '未编译'));
    cCard.append(el('div', 'card-sub muted', comp ? `未定义引用: ${comp.warnings?.undefinedRefs ?? 0} · 未定义引文: ${comp.warnings?.undefinedCites ?? 0}` : '尚未运行 paper_compile'));
    cards.appendChild(cCard);

    const ref = activeVerObj.referee || { rounds: 0, openMustFixCount: 0 };
    const rCard = el('div', 'card');
    rCard.append(el('div', 'card-label', '成稿盲审 (Referee)'));
    rCard.append(el('div', 'card-value', ref.rounds > 0 ? `${ref.openMustFixCount} must-fix` : '未审'));
    rCard.append(el('div', 'card-sub muted', ref.rounds > 0 ? `共 ${ref.rounds} 轮 · 最新结论: ${ref.latestVerdict || '—'}` : '待派发 paper-referee'));
    cards.appendChild(rCard);

    const readerInfo = activeVerObj.reader || { count: 0, issueCount: 0 };
    const rdCard = el('div', 'card');
    rdCard.append(el('div', 'card-label', '冷读体检 (Reader)'));
    rdCard.append(el('div', 'card-value', readerInfo.count > 0 ? `${readerInfo.issueCount} 项建议` : '未体检'));
    rdCard.append(el('div', 'card-sub muted', readerInfo.count > 0 ? `共 ${readerInfo.count} 份冷读诊断（供决定是否重构）` : '成稿后附带冷读体检'));
    cards.appendChild(rdCard);

    const led = d.citationLedger || { total: 0, countsByStatus: {} };
    const counts = led.countsByStatus || {};
    const lCard = el('div', 'card');
    lCard.append(el('div', 'card-label', '引文核验账本'));
    lCard.append(el('div', 'card-value', `${counts.verified || 0} / ${led.total || 0} 已核`));
    lCard.append(el('div', 'card-sub muted', `错位: ${counts.mismatch || 0} · 未核: ${counts.unverified || 0} · 虚假: ${counts.hallucinated || 0}`));
    cards.appendChild(lCard);

    detailPane.appendChild(cards);

    // Actions bar: PDF preview, PDF download, arXiv zip download
    const actionPanel = el('div', 'panel paper-actions-panel');
    const isCurrent = () => !disposed && root.contains(actionPanel);
    const actionRow = el('div', 'paper-actions-row');
    const actionStatus = el('span', 'muted paper-action-status', '');
    const previewContainer = el('div', 'paper-pdf-preview-wrap');
    previewContainer.hidden = true;

    const previewBtn = el('button', 'landing-action paper-btn-primary', '预览 PDF');
    previewBtn.type = 'button';
    previewBtn.disabled = !activeVerObj.artifacts?.hasPdf;

    const pdfDlBtn = el('button', 'landing-action', '下载 main.pdf');
    pdfDlBtn.type = 'button';
    pdfDlBtn.disabled = !activeVerObj.artifacts?.hasPdf;

    const zipDlBtn = el('button', 'landing-action', '下载 arXiv 源码 (.zip)');
    zipDlBtn.type = 'button';
    zipDlBtn.disabled = !activeVerObj.artifacts?.hasZip;

    previewBtn.addEventListener('click', async () => {
      if (!previewContainer.hidden) {
        previewContainer.hidden = true;
        previewContainer.replaceChildren();
        revokeObjectUrls();
        previewBtn.textContent = '预览 PDF';
        return;
      }
      previewBtn.disabled = true;
      actionStatus.textContent = '正在加载 PDF…';
      try {
        const blob = await fetchArtifactBlob(d.paperId, activeVerObj.version, 'pdf');
        if (!isCurrent()) return;
        const url = URL.createObjectURL(blob);
        activeObjectUrls.push(url);
        const frame = el('iframe', 'paper-pdf-frame');
        frame.title = `${d.title} (${activeVerObj.version}) PDF 预览`;
        frame.src = url;
        previewContainer.replaceChildren(frame);
        previewContainer.hidden = false;
        previewBtn.textContent = '收起 PDF 预览';
        actionStatus.textContent = '';
      } catch {
        if (isCurrent()) actionStatus.textContent = '无法加载 PDF 预览，请确认当前版本已完成编译。';
      } finally {
        previewBtn.disabled = false;
      }
    });

    pdfDlBtn.addEventListener('click', async () => {
      actionStatus.textContent = '正在准备 PDF…';
      try {
        const out = await triggerDownload(d.paperId, activeVerObj.version, 'pdf', `${d.paperId}-${activeVerObj.version}.pdf`, isCurrent);
        if (isCurrent()) {
          actionStatus.textContent = out?.status === 'canceled'
            ? '已取消保存'
            : out?.path ? `已保存：${out.path}` : '已保存 PDF';
        }
      } catch {
        if (isCurrent()) actionStatus.textContent = 'PDF 保存失败（请检查 Math 的文件写入权限）。';
      }
    });

    zipDlBtn.addEventListener('click', async () => {
      actionStatus.textContent = '正在打包 arXiv 源码…';
      try {
        const out = await triggerDownload(d.paperId, activeVerObj.version, 'zip', `${d.paperId}-${activeVerObj.version}-arxiv-source.zip`, isCurrent);
        if (isCurrent()) {
          if (out?.status === 'canceled') actionStatus.textContent = '已取消保存';
          else if (out?.path) actionStatus.textContent = activeVerObj.artifacts?.hasBbl ? `已保存（含 .bbl）：${out.path}` : `已保存：${out.path}`;
          else actionStatus.textContent = activeVerObj.artifacts?.hasBbl ? '已保存（含 .bbl）' : '已保存';
        }
      } catch {
        if (isCurrent()) actionStatus.textContent = '源码包保存失败（请检查 Math 的文件写入权限）。';
      }
    });

    actionRow.append(previewBtn, pdfDlBtn, zipDlBtn, actionStatus);
    actionPanel.append(actionRow, previewContainer);
    detailPane.appendChild(actionPanel);

    // Two-column lower grid: Sections & Review summaries | Citation ledger table
    const lower = el('div', 'paper-lower-grid');

    // Sections + Review summaries
    const secPanel = el('div', 'panel');
    secPanel.appendChild(el('div', 'panel-h', `章节文件 (${(activeVerObj.sections || []).length})`));
    if ((activeVerObj.sections || []).length === 0) {
      secPanel.appendChild(el('p', 'muted', '尚无 sections/*.tex 文件。'));
    } else {
      const ul = el('ul', 'paper-sections-list');
      for (const sec of activeVerObj.sections) {
        const li = el('li', '');
        li.appendChild(el('code', '', `sections/${sec}`));
        ul.appendChild(li);
      }
      secPanel.appendChild(ul);
    }

    const legacyAudRev = activeVerObj.latestReviews?.legacyAuditor || activeVerObj.latestReviews?.auditor || null;
    if (activeVerObj.latestReviews?.referee || activeVerObj.latestDiagnosis || legacyAudRev) {
      secPanel.appendChild(el('div', 'panel-h paper-sub-heading', '最新审稿与冷读体检摘要'));
      for (const [label, rev] of [
        ['成稿盲审 (Referee)', activeVerObj.latestReviews?.referee],
        ['历史源图谱审计 (Legacy Auditor)', legacyAudRev],
      ]) {
        if (!rev) continue;
        const box = el('div', 'paper-review-note');
        box.append(el('div', 'paper-review-note-head', `${label} · Round ${rev.round} · ${rev.verdict} (${rev.issueCount} 项)`));
        box.append(el('p', 'muted', rev.summary));
        secPanel.appendChild(box);
      }
      if (activeVerObj.latestDiagnosis) {
        const diag = activeVerObj.latestDiagnosis;
        const box = el('div', 'paper-review-note');
        box.append(el('div', 'paper-review-note-head', `冷读体检 (Reader) · ${diag.issueCount} 项不满意建议`));
        if (diag.summary) box.append(el('p', 'muted', diag.summary));
        if (diag.untouchedSections?.length) {
          box.append(el('p', 'muted', `建议不动章节：${diag.untouchedSections.join(', ')}`));
        }
        secPanel.appendChild(box);
      }
    }
    lower.appendChild(secPanel);

    // Citation ledger
    const ledPanel = el('div', 'panel');
    const entries = Array.isArray(d.ledgerEntries) ? d.ledgerEntries : [];
    ledPanel.appendChild(el('div', 'panel-h', `引文账本 (${entries.length})`));
    if (entries.length === 0) {
      ledPanel.appendChild(el('p', 'muted', 'REFERENCE_LEDGER.json 暂无引文记录。'));
    } else {
      const table = el('table', 'paper-ledger-table');
      const thead = el('thead');
      const trH = el('tr');
      for (const h of ['Key', '状态', '文献 / 标识']) trH.appendChild(el('th', '', h));
      thead.appendChild(trH);
      table.appendChild(thead);
      const tbody = el('tbody');
      for (const entry of entries.slice(0, 80)) {
        const tr = el('tr');
        const tdKey = el('td');
        tdKey.appendChild(el('code', '', entry.key));
        const tdSt = el('td');
        tdSt.appendChild(el('span', ledgerBadgeClass(entry.status), entry.status));
        const infoParts = [entry.title, entry.year, entry.arxiv ? `arXiv:${entry.arxiv}` : '', entry.doi ? `doi:${entry.doi}` : ''].filter(Boolean);
        const tdInfo = el('td', '', infoParts.join(' · ') || '—');
        tr.append(tdKey, tdSt, tdInfo);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      ledPanel.appendChild(table);
    }
    lower.appendChild(ledPanel);

    detailPane.appendChild(lower);
  }

  function renderShell(state) {
    const scrollTop = root.querySelector('.papers-list')?.scrollTop || 0;
    root.replaceChildren();
    const layout = el('div', 'papers-layout');

    // Left sidebar
    const sidebar = el('aside', 'papers-sidebar');
    const sideHead = el('div', 'papers-sidebar-head');
    sideHead.appendChild(el('span', 'panel-h', '论文列表'));
    const controls = el('div', 'papers-sidebar-controls');
    const archLabel = el('label', 'papers-archived-toggle');
    const archInput = el('input');
    archInput.type = 'checkbox';
    archInput.checked = includeArchived;
    archInput.addEventListener('change', () => {
      includeArchived = archInput.checked;
      void refresh();
    });
    archLabel.append(archInput, el('span', '', '含归档'));
    const refreshBtn = el('button', 'landing-action', '刷新');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => void refresh());
    controls.append(archLabel, refreshBtn);
    sideHead.appendChild(controls);
    sidebar.appendChild(sideHead);

    const listEl = el('div', 'papers-list');
    if (state === 'list-error') {
      listEl.appendChild(el('div', 'papers-list-empty muted', '无法读取论文列表'));
    } else if (papers.length === 0) {
      listEl.appendChild(el('div', 'papers-list-empty muted', '暂无 Paper Studio 论文。可在对话中调用 math_paper({ action: "create", sources: [...] }) 创建。'));
    } else {
      for (const item of papers) {
        const card = el('button', `paper-list-item${item.paperId === selectedPaperId ? ' active' : ''}`);
        card.type = 'button';
        const top = el('div', 'paper-list-item-top');
        top.appendChild(el('span', 'paper-list-item-title', item.title || item.paperId));
        const badge = item.currentVersion
          ? { text: `READY ${item.currentVersion}`, cls: 'paper-badge is-ready' }
          : statusBadge(item.latestStatus, false);
        top.appendChild(el('span', badge.cls, badge.text));
        const sub = el('div', 'paper-list-item-sub muted',
          `${(item.sources || []).length} 个源项目 · ${item.pdfPages ? `${item.pdfPages} 页` : '未编译'} · ${fmtTime(item.updatedAt)}`);
        card.append(top, sub);
        card.addEventListener('click', () => {
          if (selectedPaperId === item.paperId && state !== 'detail-error') return;
          selectedPaperId = item.paperId;
          selectedVersion = item.currentVersion || item.latestVersion || 'v1';
          void loadDetail();
        });
        listEl.appendChild(card);
      }
    }
    sidebar.appendChild(listEl);

    // Right detail pane
    const detailPane = el('div', 'papers-detail');
    if (state === 'loading') renderEmpty(detailPane, '正在读取论文…', '');
    else if (state === 'list-error' || state === 'detail-error') {
      renderEmpty(detailPane, state === 'list-error' ? '无法读取论文列表' : '无法读取论文详情', 'Paper Studio 服务暂不可用，请点击刷新重试。');
    } else renderDetail(detailPane);

    layout.append(sidebar, detailPane);
    root.appendChild(layout);
    listEl.scrollTop = scrollTop;
  }

  async function loadDetail() {
    const request = ++detailRequest;
    detailCache = null;
    if (!selectedPaperId) return renderShell();
    revokeObjectUrls();
    renderShell('loading');
    try {
      const data = await fetchJson(`/status/${encodeURIComponent(selectedPaperId)}`);
      if (disposed || request !== detailRequest) return;
      if (data?.paperId !== selectedPaperId) return renderShell('detail-error');
      detailCache = data;
      renderShell();
    } catch {
      if (!disposed && request === detailRequest) renderShell('detail-error');
    }
  }

  async function refresh() {
    if (disposed) return;
    const request = ++listRequest;
    ++detailRequest;
    try {
      const data = await fetchJson(`/list${includeArchived ? '?includeArchived=1' : ''}`);
      if (disposed || request !== listRequest) return;
      papers = Array.isArray(data?.papers) ? data.papers : [];
      if (selectedPaperId && !papers.some(p => p.paperId === selectedPaperId)) {
        selectedPaperId = null;
        selectedVersion = null;
        detailCache = null;
      }
      if (!selectedPaperId && papers.length > 0) {
        selectedPaperId = papers[0].paperId;
        selectedVersion = papers[0].currentVersion || papers[0].latestVersion || 'v1';
      }
      await loadDetail();
    } catch {
      if (disposed || request !== listRequest) return;
      ++detailRequest;
      revokeObjectUrls();
      renderShell('list-error');
    }
  }

  return Object.freeze({
    refresh,
    get selection() { return { includeArchived, selectedPaperId, selectedVersion }; },
    dispose() {
      disposed = true;
      revokeObjectUrls();
    },
  });
}
