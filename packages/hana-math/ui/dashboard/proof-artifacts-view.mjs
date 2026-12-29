// Proof Artifacts Panel UI controller — strictly read-only observation, closure visualization & ZIP export.
// All mutations (extract, switch Canonical/family version, start refinement) are executed by Agent in chat
// via `manage_proof_artifact` and `start_refinement`.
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
  if (status === 'source_unavailable') return { cls: 'pa-badge-warn', label: '当前无法核实来源（保留快照）' };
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
      isSuperseded: false,
      isCompleted: false,
      isActiveGoal: false,
      canExtractIndependent: true,
      canExtractGoalProof: false,
      canPromoteCanonical: true,
      canRefine: true,
      completionFactIds: [],
    },
    highlightedArtifactId: null,
    closureViewMode: null, // null | 'highlight' | 'isolate'
  };
  let hostEl = null;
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
      highlightedArtifactId: null,
      closureViewMode: null,
    };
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
      ...(artifact.facts && { graph: {
        nodes: artifact.facts.map(f => ({ ...f, id: f.factId, problem_id: f.problemId })),
        edges: artifact.facts.flatMap(f => f.predecessors.map(source => ({ source, target: f.factId }))),
        max_depth: artifact.proofManifest.maxDepth,
        asOf: artifact.artifactId,
      } }),
    });
    emitState();
    render();
  }

  function bytesToBase64(bytes) {
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return btoa(chunks.join(''));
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
        const saved = await saveFile({
          suggestedName: filename,
          mimeType: 'application/zip',
          contentBase64: bytesToBase64(buf),
        });
        if (saved?.kind === 'canceled') {
          state.statusMessage = null;
          render();
          return;
        }
        if (saved?.kind === 'conflict') {
          state.statusMessage = null;
          state.error = '导出冲突，目标文件已变化，请重试';
          render();
          return;
        }
        if (saved?.kind !== 'saved' && saved?.kind !== 'download-started') {
          state.statusMessage = null;
          state.error = '导出未确认，请重试';
          render();
          return;
        }
        const savedPath = typeof saved.resource?.path === 'string' ? saved.resource.path : null;
        state.statusMessage = savedPath
          ? `已导出 ${savedPath}（时点验证快照）`
          : `已导出 ${filename}（时点验证快照）`;
        render();
        return;
      }
      defaultTriggerDownload(buf, filename);
      state.statusMessage = `已导出 ${filename}（时点验证快照）`;
      render();
    } catch {
      state.statusMessage = null;
      state.error = '导出物理成果包失败';
      render();
    }
  }

  function render() {
    if (!hostEl) return;
    hostEl.replaceChildren();
    const perms = state.permissions;

    const head = el('div', 'pa-head');
    head.appendChild(el('div', 'pa-title', '证明成果'));
    const refreshBtn = el('button', 'pa-btn pa-btn-ghost', state.loading ? '刷新中…' : '刷新');
    refreshBtn.type = 'button';
    refreshBtn.disabled = state.loading;
    refreshBtn.onclick = () => void refresh(state.projectId);
    head.appendChild(refreshBtn);
    hostEl.appendChild(head);

    if (perms.isSuperseded) {
      const permBanner = el('div', 'pa-perm-banner is-superseded');
      permBanner.textContent = '已换代旧代际（只读封存）';
      hostEl.appendChild(permBanner);
    }

    if (state.error) hostEl.appendChild(el('div', 'pa-alert pa-alert-error', state.error));
    if (state.statusMessage) hostEl.appendChild(el('div', 'pa-alert pa-alert-ok', state.statusMessage));

    const listTitle = el('div', 'pa-sec-h', `已提取成果 (${state.artifacts.length})`);
    hostEl.appendChild(listTitle);

    if (state.artifacts.length === 0) {
      hostEl.appendChild(el('div', 'muted pa-empty', '尚无证明成果'));
      return;
    }

    const list = el('div', 'pa-list');
    for (const a of state.artifacts) {
      const coversGoal = a.coversOriginalGoal === true;
      const card = el('div', `pa-card${a.isCanonical ? ' is-canonical' : ''}${state.highlightedArtifactId === a.artifactId ? ' is-highlighted' : ''}`);
      const cardHead = el('div', 'pa-card-head');
      cardHead.appendChild(el('span', 'pa-ver', a.displayVersion || 'v1.0'));
      cardHead.appendChild(el('span', `pa-kind ${coversGoal ? 'is-goal' : 'is-ind'}`,
        coversGoal ? '覆盖原目标' : '独立成果'));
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
      const idCode = el('code', 'lineage-fact-id', a.artifactId);
      idCode.dataset.artifactId = a.artifactId;
      idCode.title = '完整 Artifact ID';
      meta.appendChild(idCode);
      meta.appendChild(el('span', '', ` · ${a.factCount} 条事实 · 深度 ${a.maxDepth} · ${a.externalRefCount} 条引用 · 哈希 ${shortHash(a.contentHash)} · 创建快照：${a.validationSnapshot?.status || 'verified'}`));
      card.appendChild(meta);

      // Strictly read-only visualization & local export actions (ZERO project mutations)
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
      isoBtn.title = '隐藏全部无关节点，仅对该闭包重新自适应布局';
      isoBtn.onclick = () => {
        if (isIsolated) clearHighlight();
        else setArtifactGraphView(a, 'isolate');
      };
      btnRow.appendChild(isoBtn);

      const expBtn = el('button', 'pa-btn', '导出 .zip');
      expBtn.type = 'button';
      expBtn.dataset.action = 'export-zip';
      expBtn.onclick = () => handleExportZip(a);
      btnRow.appendChild(expBtn);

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
    setFacts() {},
    resetForProject,
    refresh,
    isolate: artifact => setArtifactGraphView(artifact, 'isolate'),
    clearHighlight,
    getState: () => ({
      ...state,
      canonicalArtifact: canonicalArtifact(),
    }),
    dispose() {
      disposed = true;
      hostEl = null;
    },
  });
}
