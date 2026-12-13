// Proof Refinement & Proof Diff Review UI controller (Phase 3C).
// Strictly separates:
// - Prune (自然退出新版闭包): non-destructive, amber/neutral dashed, old facts & historical versions preserved.
// - Revoke (数学错误撤销): destructive mathematical invalidation, crimson red, requires explicit confirmation.
// Uses inline two-step confirmation bars (never window.confirm) for Hana sandboxed iframes.
'use strict';

import { normalizeInlineLatex } from './proof-artifacts-view.mjs';

const PREFIX = '/workspace-monitor/api/proof-refinement';

const el = (tag, cls, txt) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (txt != null) node.textContent = String(txt);
  return node;
};

const TASK_STATUS_META = Object.freeze({
  draft: { cls: 'pr-status-muted', label: '草稿 (draft)' },
  ready: { cls: 'pr-status-info', label: '就绪 (ready)' },
  running: { cls: 'pr-status-run', label: '精炼中 (running)' },
  paused: { cls: 'pr-status-warn', label: '已暂停 (paused)' },
  validating: { cls: 'pr-status-run', label: '验证中 (validating)' },
  review_ready: { cls: 'pr-status-review', label: '待用户审核 (review_ready)' },
  merged: { cls: 'pr-status-ok', label: '已合并 (merged)' },
  saved_alternative: { cls: 'pr-status-alt', label: '已保存替代证明' },
  abandoned: { cls: 'pr-status-muted', label: '已放弃 (abandoned)' },
  blocked: { cls: 'pr-status-warn', label: '已阻塞 (blocked)' },
  failed: { cls: 'pr-status-revoke', label: '失败 (failed)' },
});

const BRANCH_STATUS_META = Object.freeze({
  open: { cls: 'pr-status-info', label: '活跃分支' },
  active: { cls: 'pr-status-info', label: '活跃分支' },
  frozen: { cls: 'pr-status-revoke', label: '⚠ 原证明疑错冻结' },
  merged: { cls: 'pr-status-ok', label: '已合并' },
  saved_alternative: { cls: 'pr-status-alt', label: '已存替代版' },
  abandoned: { cls: 'pr-status-muted', label: '已放弃' },
});

function parseIdList(text) {
  return String(text || '')
    .split(/[\s,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function signedDelta(n) {
  if (!Number.isFinite(n) || n === 0) return '0';
  return n > 0 ? `+${n}` : String(n);
}

function renderMathText(node, text, renderMath) {
  const normalized = normalizeInlineLatex(text || '');
  if (typeof renderMath === 'function') renderMath(node, normalized);
  else node.textContent = String(text || '');
}

export function createProofRefinementController({
  fetchApi,
  renderMath = null,
  onStateChange = () => {},
  onOverlayChange = () => {},
  onArtifactsChanged = () => {},
} = {}) {
  let state = {
    projectId: null,
    loading: false,
    error: null,
    statusMessage: null,
    projectState: 'unknown',
    isSuperseded: false,
    canRefine: false,
    branches: [],
    tasks: [],
    artifacts: [],
    selectedBranchId: null,
    activeOverlayTaskId: null,
    pendingDecision: null, // { taskId, decision, promoteCanonical, reason }
    pendingErrorResolve: null, // { branchId, outcome }
  };
  let branchDraft = {
    baseArtifactId: '',
    name: '',
    objective: '',
  };
  let taskDraft = {
    branchId: '',
    type: 'bypass',
    objective: '',
    targetFactIds: '',
    forbidFactIds: '',
    preserveFactIds: '',
    preferredMethods: '',
    excludedMethods: '',
    maxRounds: '12',
    maxWorkers: '1',
  };
  let hostEl = null;
  let refreshToken = 0;
  let disposed = false;
  let taskBranchPinnedByUser = false;

  function findTaskById(taskId) {
    return state.tasks.find((t) => t.taskId === taskId) || null;
  }

  function findBranchById(branchId) {
    return state.branches.find((b) => b.branchId === branchId) || null;
  }

  function currentOverlayPayload() {
    if (!state.activeOverlayTaskId) return null;
    const task = findTaskById(state.activeOverlayTaskId);
    const review = task?.candidateReview || null;
    const overlay = review?.diff?.graphOverlay || null;
    if (!overlay) return null;
    const branch = findBranchById(task.branchId);
    return {
      taskId: task.taskId,
      branchId: task.branchId,
      branchName: branch?.name || task.branchId,
      baseArtifactId: branch?.baseArtifactId || null,
      metrics: review.diff.metrics || null,
      pruneCount: review.diff?.prunePreview?.prunedCount ?? 0,
      nodes: overlay.nodes || [],
      edges: overlay.edges || [],
    };
  }

  function emitState() {
    onStateChange({
      projectId: state.projectId,
      projectState: state.projectState,
      isSuperseded: state.isSuperseded,
      canRefine: state.canRefine,
      branches: state.branches,
      tasks: state.tasks,
      activeOverlayTaskId: state.activeOverlayTaskId,
      hasReviewReady: state.tasks.some((t) => t.status === 'review_ready'),
      hasFrozenBranch: state.branches.some((b) => b.errorFreeze?.frozen === true),
    });
  }

  function emitOverlay() {
    onOverlayChange(currentOverlayPayload());
  }

  function setArtifacts(artifacts) {
    state.artifacts = Array.isArray(artifacts) ? artifacts : [];
    const validArts = state.artifacts.filter((a) => a?.currentValidity?.status === 'valid');
    if (branchDraft.baseArtifactId && !validArts.some((a) => a.artifactId === branchDraft.baseArtifactId)) {
      branchDraft.baseArtifactId = validArts[0]?.artifactId || '';
    } else if (!branchDraft.baseArtifactId && validArts.length > 0) {
      branchDraft.baseArtifactId = validArts[0].artifactId;
    }
    render();
  }

  function prefillBranchFromArtifact(artifact) {
    if (!artifact?.artifactId) return;
    branchDraft.baseArtifactId = artifact.artifactId;
    if (!branchDraft.name.trim()) {
      branchDraft.name = `${artifact.title || artifact.displayVersion || artifact.artifactId} · 精炼`;
    }
    state.error = null;
    state.statusMessage = `已选定基线成果 ${artifact.displayVersion || artifact.artifactId}，可填写精炼目标并创建分支。`;
    render();
  }

  function resetForProject(projectId) {
    if (state.projectId === projectId) return;
    state = {
      ...state,
      projectId,
      canRefine: false,
      isSuperseded: false,
      error: null,
      statusMessage: null,
      branches: [],
      tasks: [],
      selectedBranchId: null,
      activeOverlayTaskId: null,
      pendingDecision: null,
      pendingErrorResolve: null,
    };
    branchDraft = { baseArtifactId: '', name: '', objective: '' };
    taskBranchPinnedByUser = false;
    taskDraft = {
      branchId: '',
      type: 'bypass',
      objective: '',
      targetFactIds: '',
      forbidFactIds: '',
      preserveFactIds: '',
      preferredMethods: '',
      excludedMethods: '',
      maxRounds: '12',
      maxWorkers: '1',
    };
    onOverlayChange(null);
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
    let data;
    try {
      const res = await fetchApi(PREFIX, { method: 'GET', cache: 'no-store' });
      if (disposed || token !== refreshToken) return null;
      if (!res?.ok) {
        state.loading = false;
        state.error = res?.status === 503 ? '当前看板不支持证明精炼接口' : `加载证明精炼状态失败 (HTTP ${res?.status ?? '?'})`;
        render();
        return null;
      }
      data = await res.json();
    } catch {
      if (disposed || token !== refreshToken) return null;
      state.loading = false;
      state.error = '读取证明精炼状态失败';
      render();
      return null;
    }
    if (disposed || token !== refreshToken) return null;
    state.loading = false;
    state.projectId = data.projectId || projectId || state.projectId;
    state.projectState = data.projectState || 'unknown';
    state.isSuperseded = data.isSuperseded === true;
    state.canRefine = data.canRefine === true && !state.isSuperseded;
    state.branches = Array.isArray(data.branches) ? data.branches : [];
    state.tasks = Array.isArray(data.tasks) ? data.tasks : [];
    const openBranches = state.branches.filter((b) => b.status === 'open' && b.errorFreeze?.frozen !== true);
    if (!state.selectedBranchId && state.branches.length > 0) {
      state.selectedBranchId = openBranches[0]?.branchId || state.branches[0].branchId;
    } else if (state.selectedBranchId && !state.branches.some((b) => b.branchId === state.selectedBranchId)) {
      state.selectedBranchId = openBranches[0]?.branchId || state.branches[0]?.branchId || null;
    }
    if (!taskBranchPinnedByUser || !openBranches.some((b) => b.branchId === taskDraft.branchId)) {
      taskDraft.branchId = openBranches.some((b) => b.branchId === state.selectedBranchId)
        ? state.selectedBranchId
        : (openBranches[0]?.branchId || '');
    }
    if (state.activeOverlayTaskId && !findTaskById(state.activeOverlayTaskId)?.candidateReview?.diff?.graphOverlay) {
      state.activeOverlayTaskId = null;
    }
    if (!state.activeOverlayTaskId) {
      const firstReview = state.tasks.find((t) => t.status === 'review_ready' && t.candidateReview?.diff?.graphOverlay);
      if (firstReview) state.activeOverlayTaskId = firstReview.taskId;
    }
    emitState();
    emitOverlay();
    render();
    return data;
  }

  async function handleCreateBranch() {
    if (!branchDraft.baseArtifactId) {
      state.error = '请先选择一个有效的基线 Proof Artifact。';
      render();
      return;
    }
    if (!branchDraft.name.trim() || !branchDraft.objective.trim()) {
      state.error = '请填写精炼分支名称与精炼目标。';
      render();
      return;
    }
    state.error = null;
    state.statusMessage = '正在创建证明精炼分支…';
    render();
    try {
      const res = await fetchApi(`${PREFIX}/branches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          baseArtifactId: branchDraft.baseArtifactId,
          name: branchDraft.name.trim(),
          objective: branchDraft.objective.trim(),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        state.statusMessage = null;
        state.error = body?.error?.message || body?.error?.code || `创建分支失败 (HTTP ${res.status})`;
        render();
        return;
      }
      const created = body.branch;
      branchDraft.name = '';
      branchDraft.objective = '';
      if (created?.branchId) {
        state.selectedBranchId = created.branchId;
        taskDraft.branchId = created.branchId;
        taskBranchPinnedByUser = false;
      }
      state.statusMessage = `已创建精炼分支 ${created?.name || created?.branchId}`;
      await refresh(state.projectId);
    } catch {
      state.statusMessage = null;
      state.error = '创建精炼分支请求失败';
      render();
    }
  }

  async function handleCreateTask() {
    const branchId = taskDraft.branchId || state.selectedBranchId;
    if (!branchId) {
      state.error = '请先选择目标精炼分支。';
      render();
      return;
    }
    if (!taskDraft.objective.trim()) {
      state.error = '请填写精炼任务目标说明。';
      render();
      return;
    }
    const constraints = {};
    const targets = parseIdList(taskDraft.targetFactIds);
    const forbids = parseIdList(taskDraft.forbidFactIds);
    const preserves = parseIdList(taskDraft.preserveFactIds);
    const prefers = parseIdList(taskDraft.preferredMethods);
    const excludes = parseIdList(taskDraft.excludedMethods);
    if (targets.length) constraints.targetFactIds = targets;
    if (forbids.length) constraints.forbidFactIds = forbids;
    if (preserves.length) constraints.preserveFactIds = preserves;
    if (prefers.length) constraints.preferredMethods = prefers;
    if (excludes.length) constraints.excludedMethods = excludes;

    const taskBudget = {};
    const maxRounds = Number(taskDraft.maxRounds);
    const maxWorkers = Number(taskDraft.maxWorkers);
    if (Number.isInteger(maxRounds) && maxRounds >= 1 && maxRounds <= 64) taskBudget.maxRounds = maxRounds;
    if (Number.isInteger(maxWorkers) && maxWorkers >= 1 && maxWorkers <= 4) taskBudget.maxWorkers = maxWorkers;

    state.error = null;
    state.statusMessage = '正在创建精炼任务…';
    render();
    try {
      const res = await fetchApi(`${PREFIX}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          branchId,
          type: taskDraft.type,
          objective: taskDraft.objective.trim(),
          ...(Object.keys(constraints).length ? { constraints } : {}),
          ...(Object.keys(taskBudget).length ? { taskBudget } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        state.statusMessage = null;
        state.error = body?.error?.message || body?.error?.code || `创建任务失败 (HTTP ${res.status})`;
        render();
        return;
      }
      taskDraft.objective = '';
      taskDraft.targetFactIds = '';
      taskDraft.forbidFactIds = '';
      taskDraft.preserveFactIds = '';
      state.statusMessage = `已创建精炼任务 ${body.task?.taskId || ''}`;
      await refresh(state.projectId);
    } catch {
      state.statusMessage = null;
      state.error = '创建精炼任务请求失败';
      render();
    }
  }

  async function executeDecision(task, decision, { expectedReviewId = null, expectedReviewDigest = null, promoteCanonical = true, reason = '' } = {}) {
    state.pendingDecision = null;
    state.error = null;
    state.statusMessage = `正在执行用户决议 (${decision})…`;
    render();
    try {
      const needsBinding = decision === 'merge_promote' || decision === 'save_alternative';
      const boundReviewId = expectedReviewId ?? task?.candidateReview?.reviewId ?? null;
      const boundReviewDigest = expectedReviewDigest ?? task?.candidateReview?.reviewDigest ?? null;
      const payload = {
        decision,
        confirmed: true,
        ...(needsBinding && boundReviewId ? { expectedReviewId: boundReviewId } : {}),
        ...(needsBinding && boundReviewDigest ? { expectedReviewDigest: boundReviewDigest } : {}),
        ...(decision === 'merge_promote' ? { promoteCanonical: Boolean(promoteCanonical) } : {}),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      };
      const res = await fetchApi(`${PREFIX}/tasks/${task.taskId}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        state.statusMessage = null;
        if (body?.error?.code === 'REFINEMENT_REVIEW_STALE') {
          await refresh(state.projectId);
          state.error = '候选证明在确认前已更新，已刷新为最新对比结果，请重新审阅后再确认。';
          render();
          return;
        }
        state.error = body?.error?.message || body?.error?.code || `决议执行失败 (HTTP ${res.status})`;
        render();
        return;
      }
      if (decision === 'merge_promote') {
        const ver = body.artifact?.displayVersion || '';
        state.statusMessage = `已原子合并生成 ${ver}（历史版本与自然退出的旧 Fact 均完整保留）`;
        onArtifactsChanged();
      } else if (decision === 'save_alternative') {
        const ver = body.artifact?.displayVersion || '';
        state.statusMessage = `已保存为独立替代证明 ${ver}（原规范版与基线谱系未变更）`;
        onArtifactsChanged();
      } else if (decision === 'continue') {
        state.statusMessage = '已退回继续精炼。';
      } else if (decision === 'pause') {
        state.statusMessage = '已暂停该精炼任务。';
      } else if (decision === 'abandon') {
        state.statusMessage = '已放弃该精炼任务（原规范证明完好无损）。';
      }
      await refresh(state.projectId);
    } catch {
      state.statusMessage = null;
      state.error = '提交精炼决议失败';
      render();
    }
  }

  async function executeResolveError(branch, outcome) {
    state.pendingErrorResolve = null;
    state.error = null;
    state.statusMessage = outcome === 'confirmed_error'
      ? '正在执行数学错误撤销（Revoke）并更新受影响成果有效性…'
      : '正在确认无误并解除分支冻结…';
    render();
    try {
      const res = await fetchApi(`${PREFIX}/branches/${branch.branchId}/resolve-error`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          outcome,
          ...(outcome === 'confirmed_error' ? { confirmRevoke: true } : {}),
          reason: outcome === 'confirmed_error'
            ? '用户复核确认原证明存在数学错误并授权撤销'
            : '用户独立复核确认原证明无误，解除冻结',
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        state.statusMessage = null;
        state.error = body?.error?.message || body?.error?.code || `处理冻结失败 (HTTP ${res.status})`;
        render();
        return;
      }
      if (outcome === 'confirmed_error') {
        const revCount = Array.isArray(body.revokedFactIds) ? body.revokedFactIds.length : 0;
        state.statusMessage = `已执行数学错误撤销（Revoke ${revCount} 条 Fact），相关证明成果已标记动态失效。`;
        onArtifactsChanged();
      } else {
        state.statusMessage = '已确认原证明无误并解除精炼冻结。';
      }
      await refresh(state.projectId);
    } catch {
      state.statusMessage = null;
      state.error = '处理原证明疑错冻结失败';
      render();
    }
  }

  function renderProofDiffCard(task, branch) {
    const review = task.candidateReview;
    const diff = review?.diff;
    if (!diff) return null;

    const wrap = el('div', 'pr-diff-card');
    const head = el('div', 'pr-diff-head');
    head.appendChild(el('span', 'pr-diff-title', 'Proof Diff · 证明结构对比'));

    const isOverlayActive = state.activeOverlayTaskId === task.taskId;
    const overlayBtn = el('button', `pa-btn${isOverlayActive ? ' is-active' : ''}`,
      isOverlayActive ? '✓ 已在 Refinement Graph 叠加' : '在 Refinement Graph 查看差异');
    overlayBtn.type = 'button';
    overlayBtn.dataset.action = 'toggle-refinement-overlay';
    overlayBtn.onclick = () => {
      state.activeOverlayTaskId = isOverlayActive ? null : task.taskId;
      emitState();
      emitOverlay();
      render();
    };
    head.appendChild(overlayBtn);
    wrap.appendChild(head);

    // 1. Quantitative metrics table (strictly separate from qualitative commentary; never a single auto score)
    const m = diff.metrics || {};
    const table = document.createElement('table');
    table.className = 'pr-metrics-table';
    const tbody = document.createElement('tbody');
    const metricRows = [
      ['闭包事实数', `${m.baseFactCount ?? 0} → ${m.candidateFactCount ?? 0} (${signedDelta(m.factDelta)})`],
      ['最大依赖深度', `${m.baseMaxDepth ?? 0} → ${m.candidateMaxDepth ?? 0} (${signedDelta(m.depthDelta)})`],
      ['外部定理/引用', `${m.baseExternalRefCount ?? 0} → ${m.candidateExternalRefCount ?? 0} (${signedDelta(m.externalRefDelta)})`],
      ['新增事实 (Added)', String(m.addedCount ?? diff.structural?.added?.length ?? 0)],
      ['自然退出新版闭包 (Pruned)', String(m.prunedCount ?? diff.prunePreview?.prunedCount ?? 0)],
      ['替代 / 重连 (Replaced / Rewired)', `${m.replacedCount ?? 0} / ${m.rewiredCount ?? 0}`],
    ];
    for (const [label, value] of metricRows) {
      const tr = document.createElement('tr');
      tr.appendChild(el('th', null, label));
      tr.appendChild(el('td', null, value));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);

    // 2. Prune Preview — explicitly isolated from Revoke!
    const prunedIds = diff.prunePreview?.prunedFactIds || [];
    const pruneBox = el('div', 'pr-prune-box');
    pruneBox.dataset.semantic = 'prune-non-destructive';
    const pruneHead = el('div', 'pr-prune-head');
    pruneHead.appendChild(el('span', 'pr-badge pr-badge-prune', `Prune · 自然退出新版闭包 (${prunedIds.length})`));
    pruneBox.appendChild(pruneHead);
    pruneBox.appendChild(el('div', 'pr-prune-note',
      prunedIds.length > 0
        ? '以下旧 Fact 因不再处于新版证明闭包中而自然退出当前版本，并非数学错误撤销（Revoke）；原 Fact 与历史 Artifact 均完整保留。'
        : '本次精炼未使任何基线 Fact 退出新版闭包。'));
    if (prunedIds.length > 0) {
      const chips = el('div', 'pr-id-chips');
      for (const fid of prunedIds) {
        chips.appendChild(el('span', 'pr-chip pr-chip-pruned', fid.slice(0, 10)));
      }
      pruneBox.appendChild(chips);
    }
    wrap.appendChild(pruneBox);

    // 3. Structural diff categories (9 categories)
    const cats = diff.structural || {};
    const extDeps = cats.externalDependencies && typeof cats.externalDependencies === 'object'
      ? [
        ...(cats.externalDependencies.added || []).map((r) => ({ ref: `+ ${r.title || r.key || r.citation || JSON.stringify(r)}` })),
        ...(cats.externalDependencies.removed || []).map((r) => ({ ref: `- ${r.title || r.key || r.citation || JSON.stringify(r)}` })),
      ]
      : [];
    const catList = [
      ['新增事实 (Added)', cats.added, 'pr-chip-added'],
      ['替代关系 (Replaced)', cats.replaced, 'pr-chip-replaced'],
      ['重连依赖 (Rewired)', cats.rewired, 'pr-chip-rewired'],
      ['结论加强 (Strengthened)', cats.strengthened, 'pr-chip-added'],
      ['结论减弱 (Weakened)', cats.weakened, 'pr-chip-pruned'],
      ['新增前提假设 (New Assumptions)', cats.newAssumptions, 'pr-chip-warn'],
      ['外部引用变化 (External Deps)', extDeps, 'pr-chip-muted'],
      ['保留事实 (Retained)', cats.retained, 'pr-chip-retained'],
    ];
    const catWrap = el('div', 'pr-diff-cats');
    for (const [title, items, chipCls] of catList) {
      if (!Array.isArray(items) || items.length === 0) continue;
      const sec = el('div', 'pr-cat-row');
      sec.appendChild(el('span', 'pr-cat-label', `${title}: ${items.length}`));
      const chips = el('div', 'pr-id-chips');
      for (const item of items.slice(0, 12)) {
        const txt = typeof item === 'string'
          ? item.slice(0, 12)
          : (item.oldFactId && item.newFactId
            ? `${item.oldFactId.slice(0, 7)}→${item.newFactId.slice(0, 7)} (${item.relation || 'exact'})`
            : item.factId
              ? item.factId.slice(0, 10)
              : item.assumption || item.ref || JSON.stringify(item).slice(0, 24));
        chips.appendChild(el('span', `pr-chip ${chipCls}`, txt));
      }
      if (items.length > 12) chips.appendChild(el('span', 'pr-chip pr-chip-muted', `+${items.length - 12}`));
      sec.appendChild(chips);
      catWrap.appendChild(sec);
    }
    wrap.appendChild(catWrap);

    // 4. Separate Main qualitative commentary (never combined into an auto score)
    if (diff.commentary) {
      const cBox = el('div', 'pr-commentary-box');
      cBox.appendChild(el('div', 'pr-sec-sub', 'Main 定性说明（仅供参考，最终采用由用户决定）'));
      const cBody = el('div', 'pr-commentary-body');
      renderMathText(cBody, diff.commentary, renderMath);
      cBox.appendChild(cBody);
      wrap.appendChild(cBox);
    }

    // 5. User Decision Bar (only for review_ready tasks & non-frozen branches)
    if (task.status === 'review_ready') {
      const frozen = branch?.errorFreeze?.frozen === true;
      const actRow = el('div', 'pr-decision-actions');
      const addDecisionBtn = (decision, label, cls, disabled = false, title = '') => {
        const isOpen = state.pendingDecision?.taskId === task.taskId && state.pendingDecision?.decision === decision;
        const btn = el('button', `pa-btn ${cls}${isOpen ? ' is-active' : ''}`, label);
        btn.type = 'button';
        btn.dataset.action = `decision-${decision}`;
        btn.disabled = disabled;
        if (title) btn.title = title;
        btn.onclick = () => {
          state.pendingDecision = isOpen
            ? null
            : {
              taskId: task.taskId,
              decision,
              expectedReviewId: review.reviewId || null,
              expectedReviewDigest: review.reviewDigest || null,
              promoteCanonical: true,
              reason: '',
            };
          render();
        };
        actRow.appendChild(btn);
      };
      addDecisionBtn('merge_promote', 'Merge & Promote', 'pa-btn-primary', frozen,
        frozen ? '分支因原证明疑错冻结，须先解决错误复核' : '原子生成新版 Proof Artifact 并切版（会实时复核未撤销与基线未漂移）');
      addDecisionBtn('save_alternative', 'Save Alternative', '', frozen,
        frozen ? '分支已冻结' : '另存为独立替代证明，不修改当前 Canonical Pointer 与原基线谱系');
      addDecisionBtn('continue', 'Continue', '', frozen, '退回继续精炼');
      addDecisionBtn('pause', 'Pause', '', false, '暂停此精炼任务');
      addDecisionBtn('abandon', 'Abandon', '', false, '放弃此精炼任务（原规范证明完好无损）');
      wrap.appendChild(actRow);

      if (state.pendingDecision?.taskId === task.taskId) {
        const pd = state.pendingDecision;
        const confirmBar = el('div', 'pa-confirm-bar');
        const msgMap = {
          merge_promote: `确认执行 Merge & Promote？系统将在锁内实时复核所有候选依赖未被撤销、基线版本未漂移后原子生成新版本；${prunedIds.length} 条自然退出新版闭包的旧 Fact 均保留于原图与历史版本中（非 Revoke）。`,
          save_alternative: '确认保存为独立替代证明（Save Alternative）？当前项目规范版（Canonical Pointer）与原基线谱系均保持不变。',
          continue: '确认将该任务退回为就绪状态以继续精炼？',
          pause: '确认暂停该精炼任务？',
          abandon: '确认放弃该精炼任务？已生成的历史规范证明与所有旧 Fact 均不受影响。',
        };
        confirmBar.appendChild(el('div', 'pa-confirm-msg', msgMap[pd.decision] || '确认执行该操作？'));
        if (pd.decision === 'merge_promote') {
          const canonLabel = el('label', 'pr-inline-check');
          const canonBox = document.createElement('input');
          canonBox.type = 'checkbox';
          canonBox.checked = pd.promoteCanonical !== false;
          canonBox.onchange = () => { pd.promoteCanonical = canonBox.checked; };
          canonLabel.append(canonBox, document.createTextNode(' 同时提升为项目主维护规范版（Canonical Pointer）'));
          confirmBar.appendChild(canonLabel);
        }
        const cActions = el('div', 'pa-confirm-actions');
        const okBtn = el('button', 'pa-btn pa-btn-primary', '确认执行');
        okBtn.type = 'button';
        okBtn.dataset.action = 'confirm-refinement-decision';
        okBtn.onclick = () => executeDecision(task, pd.decision, {
          expectedReviewId: pd.expectedReviewId,
          expectedReviewDigest: pd.expectedReviewDigest,
          promoteCanonical: pd.promoteCanonical,
          reason: pd.reason,
        });
        const cancelBtn = el('button', 'pa-btn', '取消');
        cancelBtn.type = 'button';
        cancelBtn.dataset.action = 'cancel-refinement-decision';
        cancelBtn.onclick = () => {
          state.pendingDecision = null;
          render();
        };
        cActions.append(okBtn, cancelBtn);
        confirmBar.appendChild(cActions);
        wrap.appendChild(confirmBar);
      }
    }
    return wrap;
  }

  function render() {
    if (!hostEl) return;
    hostEl.replaceChildren();

    const head = el('div', 'pa-head');
    head.appendChild(el('div', 'pa-title', 'Proof Refinement · 证明精炼'));
    const refreshBtn = el('button', 'pa-btn pa-btn-ghost', state.loading ? '刷新中…' : '刷新');
    refreshBtn.type = 'button';
    refreshBtn.disabled = state.loading;
    refreshBtn.onclick = () => void refresh(state.projectId);
    head.appendChild(refreshBtn);
    hostEl.appendChild(head);

    const statusBanner = el('div', `pa-perm-banner ${state.isSuperseded ? 'is-superseded' : (state.canRefine ? 'is-completed' : 'is-unfinished')}`);
    statusBanner.textContent = state.isSuperseded
      ? '已换代旧代际（只读封存）· 仅允许只读查阅历史精炼分支与任务；禁止新建或继续精炼，请切换到现役代际继续研究。'
      : (state.canRefine
        ? `当前项目状态（${state.projectState}）允许创建与执行证明精炼。自然精简（Prune）仅让旧 Fact 退出新版闭包，绝不等于错误撤销（Revoke）。`
        : `原 Goal 正在运行（${state.projectState}）· 请先暂停或完成原 Goal 后再启动证明精炼（避免双管线互相干扰）。`);
    hostEl.appendChild(statusBanner);

    if (state.error) hostEl.appendChild(el('div', 'pa-alert pa-alert-error', state.error));
    if (state.statusMessage) hostEl.appendChild(el('div', 'pa-alert pa-alert-ok', state.statusMessage));

    // Branch creation form
    const validArts = state.artifacts.filter((a) => a?.currentValidity?.status === 'valid');
    const branchForm = el('div', 'pa-form');
    branchForm.appendChild(el('div', 'pa-sec-h', '1. 创建精炼分支（基于有效 Proof Artifact）'));
    const artSelect = document.createElement('select');
    artSelect.className = 'pa-select';
    artSelect.dataset.field = 'baseArtifactId';
    if (validArts.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '暂无有效 Proof Artifact（请先在“证明成果”面板提取）';
      artSelect.appendChild(opt);
      artSelect.disabled = true;
    } else {
      for (const a of validArts) {
        const opt = document.createElement('option');
        opt.value = a.artifactId;
        opt.textContent = `${a.displayVersion || a.artifactId} · ${a.title || a.artifactId} (${a.factCount} facts${a.isCanonical ? ' ★Canonical' : ''})`;
        if (a.artifactId === branchDraft.baseArtifactId) opt.selected = true;
        artSelect.appendChild(opt);
      }
      if (!branchDraft.baseArtifactId) branchDraft.baseArtifactId = validArts[0].artifactId;
      artSelect.onchange = () => { branchDraft.baseArtifactId = artSelect.value; };
    }
    branchForm.appendChild(artSelect);

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'pa-input';
    nameInput.placeholder = '分支名称（如：纯几何证明，去除谱论引理）';
    nameInput.value = branchDraft.name;
    nameInput.oninput = () => { branchDraft.name = nameInput.value; };
    branchForm.appendChild(nameInput);

    const objInput = document.createElement('textarea');
    objInput.className = 'pa-textarea';
    objInput.rows = 2;
    objInput.placeholder = '精炼目标（说明要简化、绕过或合并的证明结构）';
    objInput.value = branchDraft.objective;
    objInput.oninput = () => { branchDraft.objective = objInput.value; };
    branchForm.appendChild(objInput);

    const bActRow = el('div', 'pa-form-actions');
    const createBranchBtn = el('button', 'pa-btn pa-btn-primary', '创建精炼分支');
    createBranchBtn.type = 'button';
    createBranchBtn.dataset.action = 'create-branch';
    createBranchBtn.disabled = !state.canRefine || validArts.length === 0;
    createBranchBtn.onclick = () => handleCreateBranch();
    bActRow.appendChild(createBranchBtn);
    branchForm.appendChild(bActRow);
    hostEl.appendChild(branchForm);

    // Task creation form (shown when at least one active branch exists)
    const openBranches = state.branches.filter((b) => b.status === 'open' && b.errorFreeze?.frozen !== true);
    if (openBranches.length > 0) {
      const taskForm = el('div', 'pa-form');
      taskForm.appendChild(el('div', 'pa-sec-h', '2. 新建精炼任务'));

      const row1 = el('div', 'pr-form-row');
      const bSel = document.createElement('select');
      bSel.className = 'pa-select';
      bSel.dataset.field = 'taskBranchId';
      const effectiveTaskBranchId = openBranches.some((b) => b.branchId === taskDraft.branchId)
        ? taskDraft.branchId
        : (openBranches.some((b) => b.branchId === state.selectedBranchId)
          ? state.selectedBranchId
          : openBranches[0].branchId);
      taskDraft.branchId = effectiveTaskBranchId;
      for (const b of openBranches) {
        const opt = document.createElement('option');
        opt.value = b.branchId;
        opt.textContent = `${b.name} (${b.branchId})`;
        if (b.branchId === effectiveTaskBranchId) opt.selected = true;
        bSel.appendChild(opt);
      }
      bSel.value = effectiveTaskBranchId;
      bSel.onchange = () => {
        taskDraft.branchId = bSel.value;
        state.selectedBranchId = bSel.value;
        taskBranchPinnedByUser = true;
      };

      const tSel = document.createElement('select');
      tSel.className = 'pa-select';
      tSel.dataset.field = 'taskType';
      for (const [val, label] of [
        ['bypass', 'bypass · 绕过中间引理'],
        ['replace', 'replace · 局部替换证明'],
        ['consolidate', 'consolidate · 合并同类引理'],
        ['rebuild', 'rebuild · 新路径重建证明'],
      ]) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label;
        if (val === taskDraft.type) opt.selected = true;
        tSel.appendChild(opt);
      }
      tSel.onchange = () => { taskDraft.type = tSel.value; };
      row1.append(bSel, tSel);
      taskForm.appendChild(row1);

      const tObj = document.createElement('textarea');
      tObj.className = 'pa-textarea';
      tObj.rows = 2;
      tObj.placeholder = '任务具体指令（例如：绕过旧引理 F3，直接由 F1 构造新证明）';
      tObj.value = taskDraft.objective;
      tObj.oninput = () => { taskDraft.objective = tObj.value; };
      taskForm.appendChild(tObj);

      const forbidIn = document.createElement('input');
      forbidIn.type = 'text';
      forbidIn.className = 'pa-input';
      forbidIn.placeholder = '禁止依赖的 Fact ID（Forbid，可选，逗号分隔）';
      forbidIn.value = taskDraft.forbidFactIds;
      forbidIn.oninput = () => { taskDraft.forbidFactIds = forbidIn.value; };
      taskForm.appendChild(forbidIn);

      const preserveIn = document.createElement('input');
      preserveIn.type = 'text';
      preserveIn.className = 'pa-input';
      preserveIn.placeholder = '必须保留的 Fact ID（Preserve，可选，逗号分隔）';
      preserveIn.value = taskDraft.preserveFactIds;
      preserveIn.oninput = () => { taskDraft.preserveFactIds = preserveIn.value; };
      taskForm.appendChild(preserveIn);

      const tActRow = el('div', 'pa-form-actions');
      const createTaskBtn = el('button', 'pa-btn pa-btn-primary', '创建精炼任务');
      createTaskBtn.type = 'button';
      createTaskBtn.dataset.action = 'create-task';
      createTaskBtn.disabled = !state.canRefine;
      createTaskBtn.onclick = () => handleCreateTask();
      tActRow.appendChild(createTaskBtn);
      taskForm.appendChild(tActRow);
      hostEl.appendChild(taskForm);
    }

    // Branches & Tasks list
    hostEl.appendChild(el('div', 'pa-sec-h', `精炼分支与待审核对比 (${state.branches.length} 分支 · ${state.tasks.length} 任务)`));
    if (state.branches.length === 0) {
      hostEl.appendChild(el('div', 'muted pa-empty', '尚无证明精炼分支。可选择任一有效 Proof Artifact 创建精炼分支，再交由 Main / Worker 探索更优证明路径。'));
      return;
    }

    const list = el('div', 'pa-list');
    for (const branch of state.branches) {
      const isFrozen = branch.errorFreeze?.frozen === true;
      const bMeta = isFrozen
        ? BRANCH_STATUS_META.frozen
        : (BRANCH_STATUS_META[branch.status] || { cls: 'pr-status-muted', label: branch.status });
      const card = el('div', `pa-card pr-branch-card${isFrozen ? ' is-frozen' : ''}`);
      const cHead = el('div', 'pa-card-head');
      cHead.appendChild(el('span', 'pa-ver', branch.name || branch.branchId));
      cHead.appendChild(el('span', `pa-badge ${bMeta.cls}`, bMeta.label));
      cHead.appendChild(el('span', 'pa-badge pa-badge-muted', `基线 ${branch.baseArtifactId}`));
      card.appendChild(cHead);

      if (branch.objective) {
        const objEl = el('div', 'pa-card-stmt');
        renderMathText(objEl, branch.objective, renderMath);
        card.appendChild(objEl);
      }

      const meta = el('div', 'pa-card-meta');
      const baseCnt = Array.isArray(branch.baseClosureFactIds) ? branch.baseClosureFactIds.length : 0;
      const impCnt = Array.isArray(branch.importedFactIds) ? branch.importedFactIds.length : 0;
      const newCnt = Array.isArray(branch.newFactIds) ? branch.newFactIds.length : 0;
      meta.textContent = `${branch.branchId} · 基线闭包 ${baseCnt} · 显式引入 ${impCnt} · 分支新增 ${newCnt}`;
      card.appendChild(meta);

      // Original-proof error freeze banner — crimson RED strictly reserved for Revoke!
      if (isFrozen) {
        const freezeStatus = branch.errorFreeze?.status;
        const isPendingReviewFreeze = freezeStatus === 'pending_review';
        const freezeBox = el('div', 'pr-revoke-box');
        freezeBox.dataset.semantic = 'revoke-error-freeze';
        const fHead = el('div', 'pr-prune-head');
        fHead.appendChild(el('span', 'pr-badge pr-badge-revoke',
          isPendingReviewFreeze ? 'Revoke · 原证明疑错冻结' : 'Revoke · 已确认数学错误并撤销'));
        freezeBox.appendChild(fHead);
        if (isPendingReviewFreeze) {
          freezeBox.appendChild(el('div', 'pr-revoke-note',
            `怀疑存在数学错误（${(branch.errorFreeze.suspectFactIds || []).map((x) => x.slice(0, 10)).join(', ')}）：${branch.errorFreeze.reason || '待独立复核'}。在完成复核前禁止静默绕过或合并。`));
          const fActs = el('div', 'pa-card-actions');
          const unfreezeBtn = el('button', 'pa-btn', '复核无误·解除冻结');
          unfreezeBtn.type = 'button';
          unfreezeBtn.dataset.action = 'resolve-no-error';
          unfreezeBtn.onclick = () => {
            state.pendingErrorResolve = { branchId: branch.branchId, outcome: 'no_error' };
            render();
          };
          const revokeBtn = el('button', 'pa-btn pr-btn-danger', '确认数学错误并撤销 (Revoke)');
          revokeBtn.type = 'button';
          revokeBtn.dataset.action = 'resolve-confirmed-error';
          revokeBtn.onclick = () => {
            state.pendingErrorResolve = { branchId: branch.branchId, outcome: 'confirmed_error' };
            render();
          };
          fActs.append(unfreezeBtn, revokeBtn);
          freezeBox.appendChild(fActs);

          if (state.pendingErrorResolve?.branchId === branch.branchId) {
            const outcome = state.pendingErrorResolve.outcome;
            const bar = el('div', 'pa-confirm-bar');
            bar.appendChild(el('div', 'pa-confirm-msg', outcome === 'confirmed_error'
              ? '高风险确认：执行 Revoke 将撤销疑似错误 Fact，并使所有依赖它的 Proof Artifact 动态标记为失效（Invalid）。确定继续？'
              : '确认已完成独立复核且原证明无数学错误，解除该分支冻结？'));
            const acts = el('div', 'pa-confirm-actions');
            const ok = el('button', `pa-btn ${outcome === 'confirmed_error' ? 'pr-btn-danger' : 'pa-btn-primary'}`,
              outcome === 'confirmed_error' ? '确认执行 Revoke' : '确认解除冻结');
            ok.type = 'button';
            ok.dataset.action = 'confirm-resolve-error';
            ok.onclick = () => executeResolveError(branch, outcome);
            const cancel = el('button', 'pa-btn', '取消');
            cancel.type = 'button';
            cancel.onclick = () => { state.pendingErrorResolve = null; render(); };
            acts.append(ok, cancel);
            bar.appendChild(acts);
            freezeBox.appendChild(bar);
          }
        } else {
          const revIds = branch.errorFreeze?.resolution?.revokedFactIds || branch.errorFreeze?.suspectFactIds || [];
          freezeBox.appendChild(el('div', 'pr-revoke-note',
            `已确认原证明存在数学错误并执行撤销（${revIds.map((x) => x.slice(0, 10)).join(', ')}）：${branch.errorFreeze?.resolution?.reason || branch.errorFreeze?.reason || '已撤销'}。该分支已终态锁定，不可再合并。`));
        }
        card.appendChild(freezeBox);
      }

      // Tasks belonging to this branch
      const branchTasks = state.tasks.filter((t) => t.branchId === branch.branchId);
      for (const task of branchTasks) {
        const tMeta = TASK_STATUS_META[task.status] || { cls: 'pr-status-muted', label: task.status };
        const tBox = el('div', 'pr-task-box');
        const tHead = el('div', 'pa-card-head');
        tHead.appendChild(el('span', 'pr-task-id', `${task.taskId} · ${task.type}`));
        tHead.appendChild(el('span', `pa-badge ${tMeta.cls}`, tMeta.label));
        tBox.appendChild(tHead);
        if (task.objective) {
          const tObjEl = el('div', 'pr-task-obj');
          renderMathText(tObjEl, task.objective, renderMath);
          tBox.appendChild(tObjEl);
        }
        const diffCard = renderProofDiffCard(task, branch);
        if (diffCard) tBox.appendChild(diffCard);
        card.appendChild(tBox);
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
    setArtifacts,
    prefillBranchFromArtifact,
    resetForProject,
    refresh,
    getState: () => ({
      ...state,
      overlay: currentOverlayPayload(),
    }),
    dispose() {
      disposed = true;
      hostEl = null;
    },
  });
}
