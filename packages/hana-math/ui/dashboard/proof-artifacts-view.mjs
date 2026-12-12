// Proof Artifacts Panel UI controller (Phase 1D).
// Available on BOTH unfinished and completed projects inside the Workspace Dashboard:
// - Unfinished projects: extract, inspect, highlight closure, and export independent_result;
//   clearly disables goal_proof extraction, canonical promotion, and Proof Refinement.
// - Completed projects: full support for independent_result + goal_proof, canonical view,
//   version history with immutable validationSnapshot vs live currentValidity, export & confirmed restore.
'use strict';

const PREFIX = '/workspace-monitor/api/proof-artifacts';

const el = (tag, cls, txt) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (txt != null) node.textContent = String(txt);
  return node;
};

function shortHash(h) {
  return typeof h === 'string' && h.length >= 12 ? h.slice(0, 12) : '—';
}

function validityMeta(validity) {
  const status = validity?.status || 'unknown';
  if (status === 'valid') return { cls: 'pa-badge-valid', label: '当前有效' };
  if (status === 'invalid') {
    const rev = Array.isArray(validity.revokedFactIds) ? validity.revokedFactIds.length : 0;
    const miss = Array.isArray(validity.missingFactIds) ? validity.missingFactIds.length : 0;
    const detail = rev ? `含 ${rev} 条已撤销依赖` : miss ? `缺 ${miss} 条依赖` : '依赖校验未通过';
    return { cls: 'pa-badge-invalid', label: `当前失效 · ${detail}` };
  }
  if (status === 'source_unavailable') return { cls: 'pa-badge-warn', label: '源项目已归档/不可用（保留快照）' };
  return { cls: 'pa-badge-muted', label: status };
}

function defaultTriggerDownload(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const BARE_LATEX_CMD_RE = /(\\(?:mathbb|mathcal|mathfrak|mathrm|mathbf|operatorname)\{[^{}]+\}(?:[_^](?:\{[^{}]+\}|[A-Za-z0-9]))*|\\(?:alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega|infty|partial|nabla|pm|mp|times|cdot|leq|geq|neq|approx|equiv|sim|subset|subseteq|supset|in|notin|forall|exists|to|mapsto|rightarrow|Rightarrow|leftrightarrow|Leftrightarrow)(?:[_^](?:\{[^{}]+\}|[A-Za-z0-9]))*)/g;

/** Wrap bare LaTeX commands (e.g. `\theta` in a title) in `$...$` only when no explicit math delimiters exist. */
export function normalizeInlineLatex(text) {
  const s = String(text ?? '');
  if (!s || s.includes('$') || s.includes('\\(') || s.includes('\\[')) return s;
  if (!s.includes('\\')) return s;
  return s.replace(BARE_LATEX_CMD_RE, '$$$1$$');
}

/** Truncate math-bearing text without slicing inside an open `$...$` span. */
function safeMathPreview(text, maxChars = 280) {
  const s = String(text ?? '').trim();
  if (s.length <= maxChars) return s;
  let cut = s.slice(0, maxChars);
  // If we cut inside an unclosed inline `$`, roll back before that `$`.
  const unescapedDollars = (cut.match(/(?<!\\)\$/g) || []).length;
  if (unescapedDollars % 2 === 1) {
    const lastDollar = cut.lastIndexOf('$');
    if (lastDollar > 20) cut = cut.slice(0, lastDollar).trimEnd();
  }
  return `${cut}…`;
}

export function createProofArtifactsController({
  fetchApi,
  saveFile = null,
  renderMath = null,
  confirmAction = (msg) => (typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(msg) : false),
  onStateChange = () => {},
  onHighlightClosure = () => {},
} = {}) {
  let state = {
    projectId: null,
    loading: false,
    error: null,
    statusMessage: null,
    canonicalArtifactId: null,
    families: {},
    artifacts: [],
    permissions: {
      projectState: 'unknown',
      isCompleted: false,
      canExtractIndependent: true,
      canExtractGoalProof: false,
      canPromoteCanonical: false,
      canRefine: false,
    },
    selectedRoots: [],
    highlightedArtifactId: null,
    closureViewMode: null, // null | 'highlight' | 'isolate'
  };
  let formDraft = {
    artifactKind: 'independent_result',
    targetStatement: '',
    title: '',
    setCanonical: false,
  };
  let hostEl = null;
  let factsMap = new Map();
  let refreshToken = 0;
  let disposed = false;

  function canonicalArtifact() {
    if (!state.canonicalArtifactId) return null;
    return state.artifacts.find((a) => a.artifactId === state.canonicalArtifactId) || null;
  }

  function emitState() {
    onStateChange({
      projectId: state.projectId,
      canonicalArtifactId: state.canonicalArtifactId,
      canonicalArtifact: canonicalArtifact(),
      artifacts: state.artifacts,
      permissions: state.permissions,
      selectedRoots: [...state.selectedRoots],
      highlightedArtifactId: state.highlightedArtifactId,
      closureViewMode: state.closureViewMode,
    });
  }

  function resetForProject(projectId) {
    if (state.projectId === projectId) return;
    state = {
      ...state,
      projectId,
      error: null,
      statusMessage: null,
      canonicalArtifactId: null,
      families: {},
      artifacts: [],
      selectedRoots: [],
      highlightedArtifactId: null,
      closureViewMode: null,
    };
    formDraft = { artifactKind: 'independent_result', targetStatement: '', title: '', setCanonical: false };
    onHighlightClosure(null);
    emitState();
    render();
  }

  async function refresh(projectId) {
    if (disposed || typeof fetchApi !== 'function') return null;
    if (projectId && projectId !== state.projectId) resetForProject(projectId);
    const token = ++refreshToken;
    state.loading = true;
    state.error = null;
    render();
    try {
      const res = await fetchApi(PREFIX, { method: 'GET', cache: 'no-store' });
      if (disposed || token !== refreshToken) return null;
      if (!res?.ok) {
        state.loading = false;
        state.error = res?.status === 503 ? '当前看板不支持证明成果接口' : `加载证明成果失败 (HTTP ${res?.status ?? '?'})`;
        render();
        return null;
      }
      const data = await res.json();
      if (disposed || token !== refreshToken) return null;
      state.loading = false;
      state.projectId = data.projectId || projectId || state.projectId;
      state.canonicalArtifactId = data.canonicalArtifactId || null;
      state.families = data.families || {};
      state.artifacts = Array.isArray(data.artifacts) ? data.artifacts : [];
      state.permissions = data.permissions || state.permissions;
      if (!state.permissions.canExtractGoalProof && formDraft.artifactKind === 'goal_proof') {
        formDraft.artifactKind = 'independent_result';
        formDraft.setCanonical = false;
      }
      emitState();
      render();
      return data;
    } catch {
      if (disposed || token !== refreshToken) return null;
      state.loading = false;
      state.error = '读取证明成果失败';
      render();
      return null;
    }
  }

  function toggleRoot(factId) {
    if (!factId) return false;
    const idx = state.selectedRoots.indexOf(factId);
    let selected;
    if (idx >= 0) {
      state.selectedRoots.splice(idx, 1);
      selected = false;
    } else {
      state.selectedRoots.push(factId);
      selected = true;
      if (!formDraft.targetStatement) {
        const f = factsMap.get(factId);
        if (f?.statement) formDraft.targetStatement = String(f.statement).trim().slice(0, 280);
      }
    }
    emitState();
    render();
    return selected;
  }

  function clearHighlight() {
    state.highlightedArtifactId = null;
    state.closureViewMode = null;
    onHighlightClosure(null);
    emitState();
    render();
  }

  function setArtifactGraphView(artifact, mode) {
    if (!artifact) {
      clearHighlight();
      return;
    }
    state.highlightedArtifactId = artifact.artifactId;
    state.closureViewMode = mode;
    onHighlightClosure({
      mode,
      artifactId: artifact.artifactId,
      title: artifact.title || artifact.displayVersion,
      closureFactIds: artifact.closureFactIds || artifact.proofManifest?.closureFactIds || [],
      rootFactIds: artifact.rootFactIds || [],
      maxDepth: artifact.maxDepth ?? artifact.proofManifest?.maxDepth ?? null,
    });
    emitState();
    render();
  }

  async function handleExtract() {
    if (state.selectedRoots.length === 0) {
      state.error = '请先至少选择 1 条已验证 Fact 作为根事实。';
      render();
      return;
    }
    const stmt = formDraft.targetStatement.trim();
    if (!stmt) {
      state.error = '请填写该证明成果对应的数学结论描述（targetStatement）。';
      render();
      return;
    }
    const kind = state.permissions.canExtractGoalProof ? formDraft.artifactKind : 'independent_result';
    const payload = {
      artifactKind: kind,
      rootFactIds: [...state.selectedRoots],
      targetStatement: stmt,
      ...(formDraft.title.trim() ? { title: formDraft.title.trim() } : {}),
      ...(kind === 'goal_proof' ? {
        coverageBasis: 'verified_concluding_fact',
        setCanonical: Boolean(formDraft.setCanonical),
        ...(state.selectedRoots.length === 1 ? { concludingFactId: state.selectedRoots[0] } : {}),
      } : {}),
    };
    state.error = null;
    state.statusMessage = '正在提取确定性证明闭包…';
    render();
    try {
      const res = await fetchApi(`${PREFIX}/extract`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        state.statusMessage = null;
        state.error = body?.error?.message || body?.error?.code || `提取失败 (HTTP ${res.status})`;
        render();
        return;
      }
      const created = body.artifact;
      state.selectedRoots = [];
      formDraft.targetStatement = '';
      formDraft.title = '';
      formDraft.setCanonical = false;
      state.statusMessage = `已提取 ${created.displayVersion}（${created.proofManifest.factCount} 条闭包含事实）`;
      await refresh(state.projectId);
      if (created?.artifactId) {
        setArtifactGraphView(created, 'highlight');
      }
    } catch {
      state.statusMessage = null;
      state.error = '提取请求失败';
      render();
    }
  }

  async function handleExportZip(artifact) {
    state.error = null;
    state.statusMessage = `正在打包 ${artifact.displayVersion} 独立物理成果包…`;
    render();
    try {
      const res = await fetchApi(`${PREFIX}/${artifact.artifactId}/export`, { method: 'GET', cache: 'no-store' });
      if (!res.ok) {
        state.statusMessage = null;
        state.error = `导出失败 (HTTP ${res.status})`;
        render();
        return;
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      const filename = `${artifact.projectId}-${artifact.artifactId}-${artifact.displayVersion || 'v1'}.zip`;
      if (typeof saveFile === 'function') {
        await saveFile({ bytes: buf, filename, mimeType: 'application/zip' });
      } else {
        defaultTriggerDownload(buf, filename);
      }
      state.statusMessage = `已导出 ${filename}（时点验证快照）`;
      render();
    } catch {
      state.statusMessage = null;
      state.error = '导出物理成果包失败';
      render();
    }
  }

  async function handleRestore(artifact) {
    const isGoal = artifact.artifactKind === 'goal_proof';
    const msg = isGoal
      ? `确认将 ${artifact.displayVersion} (${artifact.artifactId}) 恢复为本项目的规范证明（Canonical Proof）？历史版本均会保留，不会删除。`
      : `确认将 ${artifact.displayVersion} (${artifact.artifactId}) 恢复为其独立成果谱系 (${artifact.artifactFamilyId}) 的当前版本？不会改动项目规范证明指针。`;
    if (!confirmAction(msg)) return;
    state.error = null;
    state.statusMessage = `正在复核依赖并恢复 ${artifact.displayVersion}…`;
    render();
    try {
      const res = await fetchApi(`${PREFIX}/${artifact.artifactId}/restore`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        state.statusMessage = null;
        state.error = body?.error?.message || body?.error?.code || `恢复失败 (HTTP ${res.status})`;
        render();
        return;
      }
      state.statusMessage = `已恢复至 ${artifact.displayVersion}`;
      await refresh(state.projectId);
    } catch {
      state.statusMessage = null;
      state.error = '恢复操作失败';
      render();
    }
  }

  function render() {
    if (!hostEl) return;
    hostEl.replaceChildren();
    const perms = state.permissions;

    // Header + permission status banner
    const head = el('div', 'pa-head');
    head.appendChild(el('div', 'pa-title', 'Proof Artifacts · 证明成果'));
    const refreshBtn = el('button', 'pa-btn pa-btn-ghost', state.loading ? '刷新中…' : '刷新');
    refreshBtn.type = 'button';
    refreshBtn.disabled = state.loading;
    refreshBtn.onclick = () => void refresh(state.projectId);
    head.appendChild(refreshBtn);
    hostEl.appendChild(head);

    const permBanner = el('div', `pa-perm-banner ${perms.isCompleted ? 'is-completed' : 'is-unfinished'}`);
    permBanner.textContent = perms.isCompleted
      ? '已完成项目 · 支持提取独立成果与规范证明，支持版本恢复与独立导出。'
      : `未完成项目（${perms.projectState}）· 允许提取、高亮与导出独立成果；规范证明与证明精炼需项目完成后启用。`;
    hostEl.appendChild(permBanner);

    if (state.error) hostEl.appendChild(el('div', 'pa-alert pa-alert-error', state.error));
    if (state.statusMessage) hostEl.appendChild(el('div', 'pa-alert pa-alert-ok', state.statusMessage));

    // Extraction composer
    const form = el('div', 'pa-form');
    form.appendChild(el('div', 'pa-sec-h', '提取确定性证明闭包 Cl(R)'));

    // Selected root fact chips + quick selector
    const rootsRow = el('div', 'pa-roots-row');
    if (state.selectedRoots.length === 0) {
      rootsRow.appendChild(el('span', 'muted', '尚未选择根事实（点击图节点后按“选为根事实”，或在下方添加）'));
    } else {
      for (const fid of state.selectedRoots) {
        const chip = el('span', 'pa-root-chip');
        chip.appendChild(el('span', 'fid', fid.slice(0, 10)));
        const rm = el('button', 'pa-chip-rm', '×');
        rm.type = 'button';
        rm.title = `移除 ${fid}`;
        rm.onclick = () => toggleRoot(fid);
        chip.appendChild(rm);
        rootsRow.appendChild(chip);
      }
    }
    form.appendChild(rootsRow);

    if (factsMap.size > 0) {
      const pickerRow = el('div', 'pa-picker-row');
      const select = document.createElement('select');
      select.className = 'pa-select';
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '+ 从已验证 Fact 添加根事实…';
      select.appendChild(placeholder);
      for (const f of factsMap.values()) {
        if (state.selectedRoots.includes(f.id)) continue;
        const opt = document.createElement('option');
        opt.value = f.id;
        const preview = String(f.statement || '').replace(/\s+/g, ' ').trim().slice(0, 48);
        opt.textContent = `${f.id.slice(0, 8)} · ${preview || '(fact)'}`;
        select.appendChild(opt);
      }
      select.onchange = () => {
        if (select.value) toggleRoot(select.value);
      };
      pickerRow.appendChild(select);
      form.appendChild(pickerRow);
    }

    // Artifact kind selector (enforcing 3-row matrix in UI)
    const kindRow = el('div', 'pa-kind-row');
    const kindSelect = document.createElement('select');
    kindSelect.className = 'pa-select';
    const optInd = document.createElement('option');
    optInd.value = 'independent_result';
    optInd.textContent = 'independent_result（独立数学成果）';
    kindSelect.appendChild(optInd);
    const optGoal = document.createElement('option');
    optGoal.value = 'goal_proof';
    optGoal.textContent = perms.canExtractGoalProof
      ? 'goal_proof（项目原 Goal 规范证明）'
      : 'goal_proof（需项目完成后可用）';
    optGoal.disabled = !perms.canExtractGoalProof;
    kindSelect.appendChild(optGoal);
    kindSelect.value = perms.canExtractGoalProof ? formDraft.artifactKind : 'independent_result';
    kindSelect.onchange = () => {
      formDraft.artifactKind = kindSelect.value;
      if (formDraft.artifactKind !== 'goal_proof') formDraft.setCanonical = false;
      render();
    };
    kindRow.appendChild(kindSelect);
    form.appendChild(kindRow);

    const titleInput = document.createElement('input');
    titleInput.className = 'pa-input';
    titleInput.type = 'text';
    titleInput.placeholder = '成果名称（可选，如 θ 图刚性定理）';
    titleInput.value = formDraft.title;
    titleInput.oninput = () => { formDraft.title = titleInput.value; };
    form.appendChild(titleInput);

    const stmtInput = document.createElement('textarea');
    stmtInput.className = 'pa-textarea';
    stmtInput.rows = 2;
    stmtInput.placeholder = '目标数学结论陈述（targetStatement，必填）';
    stmtInput.value = formDraft.targetStatement;
    stmtInput.oninput = () => { formDraft.targetStatement = stmtInput.value; };
    form.appendChild(stmtInput);

    const actionsRow = el('div', 'pa-form-actions');
    const extractBtn = el('button', 'pa-btn pa-btn-primary', '提取证明闭包');
    extractBtn.type = 'button';
    extractBtn.dataset.action = 'extract';
    extractBtn.onclick = () => handleExtract();
    actionsRow.appendChild(extractBtn);

    const promoteBtn = el('button', 'pa-btn pa-btn-muted', '设为规范证明');
    promoteBtn.type = 'button';
    promoteBtn.dataset.action = 'promote-canonical';
    if (!perms.canPromoteCanonical) {
      promoteBtn.disabled = true;
      promoteBtn.title = '未完成项目禁止将成果设为项目规范证明';
    } else {
      promoteBtn.disabled = formDraft.artifactKind !== 'goal_proof';
      promoteBtn.textContent = formDraft.setCanonical ? '✓ 提取并设为规范证明' : '设为规范证明';
      promoteBtn.onclick = () => {
        formDraft.setCanonical = !formDraft.setCanonical;
        render();
      };
    }
    actionsRow.appendChild(promoteBtn);

    const refineBtn = el('button', 'pa-btn pa-btn-muted', '启动证明精炼');
    refineBtn.type = 'button';
    refineBtn.dataset.action = 'start-refinement';
    refineBtn.disabled = true;
    refineBtn.title = perms.canRefine
      ? '证明精炼分支将在 Phase 2 开放'
      : '未完成项目禁止启动证明精炼（仅已完成项目可用）';
    actionsRow.appendChild(refineBtn);

    form.appendChild(actionsRow);
    hostEl.appendChild(form);

    // Version list
    const listTitle = el('div', 'pa-sec-h', `已提取成果 (${state.artifacts.length})`);
    hostEl.appendChild(listTitle);

    if (state.artifacts.length === 0) {
      hostEl.appendChild(el('div', 'muted pa-empty', '尚无 Proof Artifact。可选择任意已验证 Fact 提取独立数学成果闭包。'));
      return;
    }

    const list = el('div', 'pa-list');
    for (const a of state.artifacts) {
      const card = el('div', `pa-card${a.isCanonical ? ' is-canonical' : ''}${state.highlightedArtifactId === a.artifactId ? ' is-highlighted' : ''}`);
      const cardHead = el('div', 'pa-card-head');
      cardHead.appendChild(el('span', 'pa-ver', a.displayVersion || 'v1.0'));
      cardHead.appendChild(el('span', `pa-kind ${a.artifactKind === 'goal_proof' ? 'is-goal' : 'is-ind'}`,
        a.artifactKind === 'goal_proof' ? '规范目标证明' : '独立成果'));
      if (a.isCanonical) cardHead.appendChild(el('span', 'pa-badge-canon', '★ Canonical'));
      else if (a.isFamilyCurrent && a.artifactKind === 'independent_result') {
        cardHead.appendChild(el('span', 'pa-badge-fam', '当前谱系版'));
      }
      const vm = validityMeta(a.currentValidity);
      cardHead.appendChild(el('span', `pa-badge ${vm.cls}`, vm.label));
      card.appendChild(cardHead);

      if (a.title) {
        const titleEl = el('div', 'pa-card-title');
        const titleText = normalizeInlineLatex(a.title);
        if (typeof renderMath === 'function') renderMath(titleEl, titleText);
        else titleEl.textContent = a.title;
        card.appendChild(titleEl);
      }
      const stmtEl = el('div', 'pa-card-stmt');
      const stmtPreview = normalizeInlineLatex(safeMathPreview(a.targetStatement || '', 280));
      if (typeof renderMath === 'function') renderMath(stmtEl, stmtPreview);
      else stmtEl.textContent = stmtPreview;
      card.appendChild(stmtEl);

      const meta = el('div', 'pa-card-meta');
      meta.textContent = `${a.factCount} facts · depth ${a.maxDepth} · ${a.externalRefCount} refs · hash ${shortHash(a.contentHash)} · 创建快照: ${a.validationSnapshot?.status || 'verified'}`;
      card.appendChild(meta);

      const btnRow = el('div', 'pa-card-actions');
      const isHighlighted = state.highlightedArtifactId === a.artifactId && state.closureViewMode === 'highlight';
      const isIsolated = state.highlightedArtifactId === a.artifactId && state.closureViewMode === 'isolate';

      const hlBtn = el('button', `pa-btn${isHighlighted ? ' is-active' : ''}`, isHighlighted ? '取消高亮' : '高亮闭包');
      hlBtn.type = 'button';
      hlBtn.dataset.action = 'highlight-closure';
      hlBtn.onclick = () => {
        if (isHighlighted) clearHighlight();
        else setArtifactGraphView(a, 'highlight');
      };
      btnRow.appendChild(hlBtn);

      const isoBtn = el('button', `pa-btn${isIsolated ? ' is-active' : ''}`, isIsolated ? '返回全图' : '仅看闭包');
      isoBtn.type = 'button';
      isoBtn.dataset.action = 'isolate-closure';
      isoBtn.title = '隐藏全部无关节点与子目标，仅对该闭包重新自适应布局';
      isoBtn.onclick = () => {
        if (isIsolated) clearHighlight();
        else setArtifactGraphView(a, 'isolate');
      };
      btnRow.appendChild(isoBtn);

      const expBtn = el('button', 'pa-btn', '导出 .zip');
      expBtn.type = 'button';
      expBtn.onclick = () => handleExportZip(a);
      btnRow.appendChild(expBtn);

      const isCurrent = a.artifactKind === 'goal_proof' ? a.isCanonical : a.isFamilyCurrent;
      const canRestore = !isCurrent && a.currentValidity?.status === 'valid'
        && (a.artifactKind !== 'goal_proof' || perms.isCompleted);
      const restoreBtn = el('button', 'pa-btn', '恢复此版本');
      restoreBtn.type = 'button';
      restoreBtn.disabled = !canRestore;
      if (isCurrent) restoreBtn.title = '已是当前活跃版本';
      else if (a.currentValidity?.status !== 'valid') restoreBtn.title = '含已撤销或失效依赖，禁止恢复';
      restoreBtn.onclick = () => handleRestore(a);
      btnRow.appendChild(restoreBtn);

      card.appendChild(btnRow);
      list.appendChild(card);
    }
    hostEl.appendChild(list);
  }

  return Object.freeze({
    mount(container) {
      hostEl = container;
      render();
    },
    setFacts(nextFactsMap) {
      factsMap = nextFactsMap instanceof Map ? nextFactsMap : new Map();
      render();
    },
    resetForProject,
    refresh,
    toggleRoot,
    clearHighlight,
    getState: () => ({
      ...state,
      canonicalArtifact: canonicalArtifact(),
      selectedRoots: [...state.selectedRoots],
    }),
    isRootSelected: (factId) => state.selectedRoots.includes(factId),
    dispose() {
      disposed = true;
      hostEl = null;
    },
  });
}
