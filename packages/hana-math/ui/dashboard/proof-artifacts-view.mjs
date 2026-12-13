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
  onStateChange = () => {},
  onHighlightClosure = () => {},
  onStartRefinement = null,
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
      isActiveGoal: false,
      canExtractIndependent: true,
      canExtractGoalProof: false,
      canPromoteCanonical: true,
      canRefine: true,
      completionFactIds: [],
    },
    selectedRoots: [],
    highlightedArtifactId: null,
    closureViewMode: null, // null | 'highlight' | 'isolate'
    pendingConfirm: null, // { artifactId, target: 'canonical' | 'family' }
  };
  let formDraft = {
    artifactKind: 'independent_result',
    artifactFamilyId: '',
    targetStatement: '',
    targetStatementAuto: true,
    title: '',
    setCanonical: false,
    concludingFactId: null,
  };
  let hostEl = null;
  let factsMap = new Map();
  let graphCompletionFactIds = [];
  let refreshToken = 0;
  let disposed = false;

  function effectiveCompletionFactIds() {
    const fromPerms = Array.isArray(state.permissions?.completionFactIds) ? state.permissions.completionFactIds : [];
    return fromPerms.length > 0 ? fromPerms : graphCompletionFactIds;
  }

  function syncConcludingAndStatement({ forceStatement = false } = {}) {
    const compIds = effectiveCompletionFactIds();
    if (formDraft.artifactKind === 'goal_proof') {
      if (!formDraft.concludingFactId || !state.selectedRoots.includes(formDraft.concludingFactId)) {
        const preferred = state.selectedRoots.find((id) => compIds.includes(id))
          || state.selectedRoots[state.selectedRoots.length - 1]
          || null;
        formDraft.concludingFactId = preferred;
      }
      if (formDraft.concludingFactId && (forceStatement || formDraft.targetStatementAuto || !formDraft.targetStatement.trim())) {
        const f = factsMap.get(formDraft.concludingFactId);
        if (f?.statement) {
          formDraft.targetStatement = String(f.statement).trim();
          formDraft.targetStatementAuto = true;
        }
      }
    } else if (state.selectedRoots.length === 1 && (forceStatement || formDraft.targetStatementAuto || !formDraft.targetStatement.trim())) {
      const f = factsMap.get(state.selectedRoots[0]);
      if (f?.statement) {
        formDraft.targetStatement = String(f.statement).trim();
        formDraft.targetStatementAuto = true;
      }
    }
  }

  function autoPrefillGoalRoots() {
    const compIds = effectiveCompletionFactIds();
    if (compIds.length === 0) return;
    if (state.selectedRoots.length === 0) {
      state.selectedRoots = [...compIds];
    }
    syncConcludingAndStatement({ forceStatement: formDraft.targetStatementAuto || !formDraft.targetStatement.trim() });
  }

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
      pendingConfirm: null,
    };
    formDraft = {
      artifactKind: 'independent_result',
      artifactFamilyId: '',
      targetStatement: '',
      targetStatementAuto: true,
      title: '',
      setCanonical: false,
      concludingFactId: null,
    };
    graphCompletionFactIds = [];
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
      if (formDraft.concludingFactId === factId) formDraft.concludingFactId = null;
    } else {
      state.selectedRoots.push(factId);
      selected = true;
    }
    syncConcludingAndStatement();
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
      state.error = '请先至少选择 1 条已验证 Fact 作为目标结论。';
      render();
      return;
    }
    const stmt = formDraft.targetStatement.trim();
    if (!stmt) {
      state.error = '请填写该证明成果对应的数学结论陈述（targetStatement）。';
      render();
      return;
    }
    const kind = state.permissions.canExtractGoalProof ? formDraft.artifactKind : 'independent_result';
    const concludingId = kind === 'goal_proof'
      ? (state.selectedRoots.length === 1 ? state.selectedRoots[0] : (formDraft.concludingFactId || null))
      : null;
    if (kind === 'goal_proof' && !concludingId) {
      state.error = '多条目标结论提取 goal_proof 时，请先在下方指定最终归纳主定理（concludingFactId）。';
      render();
      return;
    }
    const payload = {
      artifactKind: kind,
      rootFactIds: [...state.selectedRoots],
      targetStatement: stmt,
      setCanonical: Boolean(formDraft.setCanonical),
      ...(kind === 'independent_result' && formDraft.artifactFamilyId ? { artifactFamilyId: formDraft.artifactFamilyId } : {}),
      ...(formDraft.title.trim() ? { title: formDraft.title.trim() } : {}),
      ...(kind === 'goal_proof' ? {
        coverageBasis: 'verified_concluding_fact',
        concludingFactId: concludingId,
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
      formDraft.targetStatementAuto = true;
      formDraft.title = '';
      formDraft.artifactFamilyId = '';
      formDraft.setCanonical = false;
      formDraft.concludingFactId = null;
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

  async function executeRestore(artifact, target = 'canonical') {
    state.pendingConfirm = null;
    state.error = null;
    state.statusMessage = `正在复核依赖并切换至 ${artifact.displayVersion}…`;
    render();
    try {
      const res = await fetchApi(`${PREFIX}/${artifact.artifactId}/restore`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true, target }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        state.statusMessage = null;
        state.error = body?.error?.message || body?.error?.code || `切换失败 (HTTP ${res.status})`;
        render();
        return;
      }
      state.statusMessage = target === 'canonical'
        ? `已将 ${artifact.displayVersion} 设为本项目主维护规范版（历史版本保留，原 Goal 状态不变）`
        : `已将 ${artifact.displayVersion} 设为该谱系当前版本`;
      await refresh(state.projectId);
    } catch {
      state.statusMessage = null;
      state.error = '切换版本请求失败';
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

    const permBanner = el('div', `pa-perm-banner ${perms.isSuperseded ? 'is-superseded' : (perms.isCompleted ? 'is-completed' : 'is-unfinished')}`);
    permBanner.textContent = perms.isSuperseded
      ? '已换代旧代际（只读封存）· 可浏览、高亮与导出已有成果；如需基于有效成果派生新课题或起草论文，请在对话中交由 Agent 编排。'
      : perms.isCompleted
        ? '已完成项目 · 支持提取独立成果与原 Goal 证明、显式设为项目规范版与独立导出。'
        : perms.isActiveGoal
          ? '研究进行中（active）· 支持提取独立成果、显式设为项目规范版与导出（不影响原 Goal）；启动证明精炼需先暂停原 Goal。'
          : `非运行中项目（${perms.projectState}）· 支持提取独立成果、显式设为项目主维护规范版与导出（不改原 Goal 状态）；支持直接精炼。`;
    hostEl.appendChild(permBanner);

    if (state.error) hostEl.appendChild(el('div', 'pa-alert pa-alert-error', state.error));
    if (state.statusMessage) hostEl.appendChild(el('div', 'pa-alert pa-alert-ok', state.statusMessage));

    const compIds = effectiveCompletionFactIds();
    const compSet = new Set(compIds);

    // Extraction composer
    const form = el('div', 'pa-form');
    form.appendChild(el('div', 'pa-sec-h', '提取确定性证明闭包 Cl(R)'));

    // Artifact kind selector FIRST so switching to goal_proof immediately prefills ★ 主定理!
    const kindRow = el('div', 'pa-kind-row');
    const kindSelect = document.createElement('select');
    kindSelect.className = 'pa-select';
    kindSelect.dataset.field = 'artifact-kind';
    const optInd = document.createElement('option');
    optInd.value = 'independent_result';
    optInd.textContent = 'independent_result（独立数学成果）';
    kindSelect.appendChild(optInd);
    const optGoal = document.createElement('option');
    optGoal.value = 'goal_proof';
    optGoal.textContent = perms.canExtractGoalProof
      ? `goal_proof（项目原 Goal 规范证明${compIds.length ? ` · 含 ${compIds.length} 条结题主定理` : ''}）`
      : 'goal_proof（需项目完成后可用）';
    optGoal.disabled = !perms.canExtractGoalProof;
    kindSelect.appendChild(optGoal);
    kindSelect.value = perms.canExtractGoalProof ? formDraft.artifactKind : 'independent_result';
    kindSelect.onchange = () => {
      formDraft.artifactKind = kindSelect.value;
      if (formDraft.artifactKind === 'goal_proof') {
        formDraft.artifactFamilyId = '';
        autoPrefillGoalRoots();
      } else {
        formDraft.setCanonical = false;
        formDraft.concludingFactId = null;
      }
      render();
    };
    kindRow.appendChild(kindSelect);
    form.appendChild(kindRow);

    // Optional lineage continuation selector for independent_result (v1.0 -> v1.1 under existing family)
    const indFamilies = Object.values(state.families || {}).filter((f) => f && f.artifactKind === 'independent_result');
    if (formDraft.artifactKind === 'independent_result' && indFamilies.length > 0) {
      const famSelect = document.createElement('select');
      famSelect.className = 'pa-select';
      famSelect.dataset.field = 'artifact-family';
      const optNew = document.createElement('option');
      optNew.value = '';
      optNew.textContent = '保存方式：创建新的独立成果谱系';
      famSelect.appendChild(optNew);
      for (const fam of indFamilies) {
        const opt = document.createElement('option');
        opt.value = fam.artifactFamilyId;
        const count = Array.isArray(fam.artifactIds) ? fam.artifactIds.length : 1;
        opt.textContent = `续接已有成果：${String(fam.title || fam.artifactFamilyId).slice(0, 36)} (→ v1.${count})`;
        famSelect.appendChild(opt);
      }
      famSelect.value = indFamilies.some((f) => f.artifactFamilyId === formDraft.artifactFamilyId) ? formDraft.artifactFamilyId : '';
      famSelect.onchange = () => { formDraft.artifactFamilyId = famSelect.value; };
      form.appendChild(famSelect);
    }

    // Selected target conclusion chips + quick selector
    const rootsRow = el('div', 'pa-roots-row');
    if (state.selectedRoots.length === 0) {
      rootsRow.appendChild(el('span', 'muted', '尚未选择目标结论（点击图节点后按“选为目标结论”，或在下方添加）'));
    } else {
      for (const fid of state.selectedRoots) {
        const chip = el('span', `pa-root-chip${compSet.has(fid) ? ' is-completion' : ''}`);
        chip.appendChild(el('span', 'fid', `${compSet.has(fid) ? '★ ' : ''}${fid.slice(0, 10)}`));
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
      placeholder.textContent = '+ 从已验证 Fact 添加目标结论…';
      select.appendChild(placeholder);
      const sortedFacts = [...factsMap.values()].sort((a, b) => Number(compSet.has(b.id)) - Number(compSet.has(a.id)));
      for (const f of sortedFacts) {
        if (state.selectedRoots.includes(f.id)) continue;
        const opt = document.createElement('option');
        opt.value = f.id;
        const preview = String(f.statement || '').replace(/\s+/g, ' ').trim().slice(0, 48);
        opt.textContent = `${compSet.has(f.id) ? '★ ' : ''}${f.id.slice(0, 8)} · ${preview || '(fact)'}`;
        select.appendChild(opt);
      }
      select.onchange = () => {
        if (select.value) toggleRoot(select.value);
      };
      pickerRow.appendChild(select);
      form.appendChild(pickerRow);
    }

    // Multi-theorem concludingFactId selector when extracting goal_proof with 2+ targets
    if (formDraft.artifactKind === 'goal_proof' && state.selectedRoots.length > 1) {
      const concWrap = el('div', 'pa-concluding-wrap');
      concWrap.appendChild(el('div', 'pa-hint', '多主定理提取 goal_proof 需指定最终归纳主定理（若彼此独立无总定理，请改选 independent_result）：'));
      const concSelect = document.createElement('select');
      concSelect.className = 'pa-select';
      concSelect.dataset.field = 'concluding-fact';
      for (const fid of state.selectedRoots) {
        const f = factsMap.get(fid);
        const opt = document.createElement('option');
        opt.value = fid;
        const preview = String(f?.statement || '').replace(/\s+/g, ' ').trim().slice(0, 46);
        opt.textContent = `${compSet.has(fid) ? '★ 结题主定理 · ' : ''}${fid.slice(0, 8)} · ${preview || '(fact)'}`;
        concSelect.appendChild(opt);
      }
      concSelect.value = formDraft.concludingFactId || state.selectedRoots[0];
      concSelect.onchange = () => {
        formDraft.concludingFactId = concSelect.value;
        syncConcludingAndStatement({ forceStatement: true });
        render();
      };
      concWrap.appendChild(concSelect);
      form.appendChild(concWrap);
    }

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
    stmtInput.placeholder = '目标数学结论陈述（targetStatement，必填；goal_proof 须与最终主定理陈述一致）';
    stmtInput.value = formDraft.targetStatement;
    stmtInput.oninput = () => {
      formDraft.targetStatement = stmtInput.value;
      formDraft.targetStatementAuto = false;
    };
    form.appendChild(stmtInput);

    const actionsRow = el('div', 'pa-form-actions');
    const extractBtn = el('button', 'pa-btn pa-btn-primary', '提取证明闭包');
    extractBtn.type = 'button';
    extractBtn.dataset.action = 'extract';
    extractBtn.onclick = () => handleExtract();
    actionsRow.appendChild(extractBtn);

    const promoteBtn = el('button', `pa-btn${formDraft.setCanonical ? ' is-active' : ''}`,
      formDraft.setCanonical ? '✓ 提取并设为规范版' : '提取并设为规范版');
    promoteBtn.type = 'button';
    promoteBtn.dataset.action = 'promote-canonical';
    promoteBtn.disabled = !perms.canPromoteCanonical;
    promoteBtn.title = '显式将本次提取成果设为本项目当前主维护规范版（不改变原 Goal 状态）';
    promoteBtn.onclick = () => {
      formDraft.setCanonical = !formDraft.setCanonical;
      render();
    };
    actionsRow.appendChild(promoteBtn);

    const refineBtn = el('button', 'pa-btn pa-btn-muted', '启动证明精炼');
    refineBtn.type = 'button';
    refineBtn.dataset.action = 'start-refinement';
    const validForRefine = canonicalArtifact()?.currentValidity?.status === 'valid'
      ? canonicalArtifact()
      : state.artifacts.find((item) => item?.currentValidity?.status === 'valid') || null;
    refineBtn.disabled = !(typeof onStartRefinement === 'function' && perms.canRefine && validForRefine);
    refineBtn.title = !perms.canRefine
      ? '原 Goal 正在运行中（active），请先暂停或完成原 Goal 后再启动精炼'
      : !validForRefine
        ? '请先提取至少一份有效的 Proof Artifact 后再启动精炼'
        : '打开证明精炼面板，基于已提取的有效 Proof Artifact 创建精炼分支';
    if (typeof onStartRefinement === 'function') {
      refineBtn.onclick = () => {
        if (perms.canRefine && validForRefine) onStartRefinement(validForRefine);
      };
    }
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
      const coversGoal = a.coversOriginalGoal === true;
      const card = el('div', `pa-card${a.isCanonical ? ' is-canonical' : ''}${state.highlightedArtifactId === a.artifactId ? ' is-highlighted' : ''}`);
      const cardHead = el('div', 'pa-card-head');
      cardHead.appendChild(el('span', 'pa-ver', a.displayVersion || 'v1.0'));
      cardHead.appendChild(el('span', `pa-kind ${coversGoal ? 'is-goal' : 'is-ind'}`,
        coversGoal ? '覆盖原 Goal' : '独立成果'));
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

      if (typeof onStartRefinement === 'function') {
        const cardRefineBtn = el('button', 'pa-btn', '精炼此成果');
        cardRefineBtn.type = 'button';
        cardRefineBtn.dataset.action = 'refine-artifact';
        cardRefineBtn.disabled = !(perms.canRefine && a.currentValidity?.status === 'valid');
        cardRefineBtn.title = !perms.canRefine
          ? '原 Goal 正在运行中（active），请先暂停或完成原 Goal 后再精炼'
          : a.currentValidity?.status !== 'valid'
            ? '当前成果含已撤销/失效依赖，不可作为精炼基线'
            : '以该版本为基线创建证明精炼分支';
        cardRefineBtn.onclick = () => {
          if (perms.canRefine && a.currentValidity?.status === 'valid') onStartRefinement(a);
        };
        btnRow.appendChild(cardRefineBtn);
      }

      const isGoal = a.artifactKind === 'goal_proof';
      const isValid = a.currentValidity?.status === 'valid';
      const canPromoteCanon = !a.isCanonical && isValid && (!isGoal || perms.isCompleted);
      const isCanonConfirmOpen = state.pendingConfirm?.artifactId === a.artifactId && state.pendingConfirm?.target === 'canonical';
      const canonBtn = el('button', `pa-btn${isCanonConfirmOpen ? ' is-active' : ''}`, a.isCanonical ? '已是规范版' : '设为规范版');
      canonBtn.type = 'button';
      canonBtn.dataset.action = 'switch-version';
      canonBtn.disabled = !canPromoteCanon;
      if (a.isCanonical) canonBtn.title = '已是当前项目主维护规范版';
      else if (!isValid) canonBtn.title = '含已撤销或失效依赖，禁止切换';
      canonBtn.onclick = () => {
        state.pendingConfirm = isCanonConfirmOpen ? null : { artifactId: a.artifactId, target: 'canonical' };
        render();
      };
      btnRow.appendChild(canonBtn);

      // For independent_result versions that are not current in their own family, allow family-only switch without touching Canonical
      if (!isGoal && !a.isFamilyCurrent) {
        const isFamConfirmOpen = state.pendingConfirm?.artifactId === a.artifactId && state.pendingConfirm?.target === 'family';
        const famBtn = el('button', `pa-btn${isFamConfirmOpen ? ' is-active' : ''}`, '设为谱系版');
        famBtn.type = 'button';
        famBtn.dataset.action = 'switch-family-version';
        famBtn.disabled = !isValid;
        famBtn.title = isValid ? '仅切换该独立成果谱系的当前版本，不改动项目规范版' : '含已撤销或失效依赖，禁止切换';
        famBtn.onclick = () => {
          state.pendingConfirm = isFamConfirmOpen ? null : { artifactId: a.artifactId, target: 'family' };
          render();
        };
        btnRow.appendChild(famBtn);
      }

      card.appendChild(btnRow);

      // Inline two-step confirmation bar (safe inside Hana sandboxed iframes where window.confirm is blocked)
      if (state.pendingConfirm?.artifactId === a.artifactId && isValid) {
        const target = state.pendingConfirm.target;
        const confirmBar = el('div', 'pa-confirm-bar');
        const msg = target === 'canonical'
          ? (coversGoal
            ? `确认将 ${a.displayVersion} 设为本项目规范版（Canonical Proof，覆盖原 Goal）？历史版本均会保留。`
            : `确认将独立成果 ${a.displayVersion} 设为本项目主维护规范版（Canonical Proof，coversOriginalGoal: false）？不会改变原 Goal 状态，历史版本均会保留。`)
          : `确认将 ${a.displayVersion} 设为独立成果谱系 ${a.artifactFamilyId} 的当前版本？（不影响项目规范版）`;
        confirmBar.appendChild(el('div', 'pa-confirm-msg', msg));
        const confirmActions = el('div', 'pa-confirm-actions');
        const okBtn = el('button', 'pa-btn pa-btn-primary', '确认切换');
        okBtn.type = 'button';
        okBtn.dataset.action = 'confirm-switch-version';
        okBtn.onclick = () => executeRestore(a, target);
        const cancelBtn = el('button', 'pa-btn', '取消');
        cancelBtn.type = 'button';
        cancelBtn.dataset.action = 'cancel-switch-version';
        cancelBtn.onclick = () => {
          state.pendingConfirm = null;
          render();
        };
        confirmActions.append(okBtn, cancelBtn);
        confirmBar.appendChild(confirmActions);
        card.appendChild(confirmBar);
      }

      list.appendChild(card);
    }
    hostEl.appendChild(list);
  }

  return Object.freeze({
    mount(container) {
      hostEl = container;
      render();
    },
    setFacts(nextFactsMap, nextCompletionFactIds = null) {
      factsMap = nextFactsMap instanceof Map ? nextFactsMap : new Map();
      if (Array.isArray(nextCompletionFactIds)) {
        graphCompletionFactIds = [...nextCompletionFactIds];
      }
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
