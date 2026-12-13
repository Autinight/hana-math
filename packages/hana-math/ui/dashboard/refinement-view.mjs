// Proof Refinement & Proof Diff Review UI controller — strictly read-only observation & graph overlay.
// All mutations (create branch/task, launch worker, merge_promote, save_alternative, resolve_error)
// are executed by Agent in conversation via `start_refinement`, `math_proof_refinement`, and `decide_refinement_review`.
// Strictly separates:
// - Prune (自然退出新版闭包): non-destructive, amber/neutral dashed, old facts & historical versions preserved.
// - Revoke (数学错误撤销): destructive mathematical invalidation, crimson red.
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
  review_ready: { cls: 'pr-status-review', label: '待审核 (review_ready)' },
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
    activeOverlayTaskId: null,
  };
  let hostEl = null;
  let refreshToken = 0;
  let disposed = false;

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
      activeOverlayTaskId: null,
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
        const chip = el('code', 'pr-chip pr-chip-pruned lineage-fact-id', fid);
        chip.dataset.factId = fid;
        chips.appendChild(chip);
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
      ['保留事实 (Retained)', cats.retained, 'pr-chip-retained'],
      ['自然退出闭包 (Pruned)', cats.pruned, 'pr-chip-pruned'],
      ['显式引入 (Imported)', cats.imported, 'pr-chip-imported'],
      ['替代映射 (Replaced)', cats.replaced, 'pr-chip-replaced'],
      ['依赖重连 (Rewired)', cats.rewired, 'pr-chip-rewired'],
      ['新增边 (Added Edges)', cats.addedEdges, 'pr-chip-added'],
      ['移除边 (Removed Edges)', cats.removedEdges, 'pr-chip-pruned'],
      ['外部依赖变化', extDeps, 'pr-chip-muted'],
    ];
    const catWrap = el('div', 'pr-diff-cats');
    for (const [label, items, chipCls] of catList) {
      if (!Array.isArray(items) || items.length === 0) continue;
      const sec = el('div', 'pr-diff-cat');
      sec.appendChild(el('span', 'pr-cat-label', `${label} (${items.length})`));
      const chips = el('div', 'pr-id-chips');
      for (const item of items.slice(0, 12)) {
        const txt = typeof item === 'string'
          ? item
          : item?.from && item?.to
            ? `${String(item.from).slice(0, 8)}→${String(item.to).slice(0, 8)}`
            : item?.oldFactId && item?.newFactId
              ? `${String(item.oldFactId).slice(0, 8)}⇒${String(item.newFactId).slice(0, 8)}`
              : item?.factId
                ? String(item.factId)
                : String(item?.ref || JSON.stringify(item)).slice(0, 28);
        chips.appendChild(el('span', `pr-chip ${chipCls}`, txt));
      }
      if (items.length > 12) chips.appendChild(el('span', 'pr-chip pr-chip-muted', `+${items.length - 12}`));
      sec.appendChild(chips);
      catWrap.appendChild(sec);
    }
    wrap.appendChild(catWrap);

    // 4. Separate Main qualitative commentary
    if (diff.commentary) {
      const cBox = el('div', 'pr-commentary-box');
      cBox.appendChild(el('div', 'pr-sec-sub', 'Main 定性说明（仅供参考）'));
      const cBody = el('div', 'pr-commentary-body');
      renderMathText(cBody, diff.commentary, renderMath);
      cBox.appendChild(cBody);
      wrap.appendChild(cBox);
    }

    // 5. Read-only review status notice (ZERO mutation buttons — decisions happen via Agent in chat)
    if (task.status === 'review_ready') {
      const frozen = branch?.errorFreeze?.frozen === true;
      const notice = el('div', 'pa-perm-banner is-unfinished');
      notice.dataset.role = 'refinement-review-readonly-hint';
      notice.appendChild(el('span', '', frozen
        ? '分支因原证明疑错冻结 · 请在对话中交由 Agent 先完成疑错复核。'
        : '候选证明待审核 · reviewId '));
      if (!frozen && review.reviewId) {
        const ridCode = el('code', 'lineage-fact-id', review.reviewId);
        ridCode.dataset.reviewId = review.reviewId;
        ridCode.title = '完整 reviewId，可复制后在对话中交由 Agent 确认合并或另存';
        notice.appendChild(ridCode);
        notice.appendChild(el('span', '', ' · 请在对话中告知 Agent 确认 Merge & Promote / Save Alternative / 放弃。'));
      }
      wrap.appendChild(notice);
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
        ? `只读观测面板（${state.projectState}）· 创建精炼、审核合并与疑错处置请在对话中交由 Agent 完成。自然精简（Prune）仅让旧 Fact 退出新版闭包，绝不等于错误撤销（Revoke）。`
        : `只读观测面板 · 原 Goal 正在运行（${state.projectState}），启动精炼前请在对话中让 Agent 暂停原 Goal。`);
    hostEl.appendChild(statusBanner);

    if (state.error) hostEl.appendChild(el('div', 'pa-alert pa-alert-error', state.error));
    if (state.statusMessage) hostEl.appendChild(el('div', 'pa-alert pa-alert-ok', state.statusMessage));

    hostEl.appendChild(el('div', 'pa-sec-h', `精炼分支与对比 (${state.branches.length} 分支 · ${state.tasks.length} 任务)`));
    if (state.branches.length === 0) {
      hostEl.appendChild(el('div', 'muted pa-empty', '尚无证明精炼分支。如需对某份 Proof Artifact 启动证明精炼，请在对话中交由 Agent 编排。'));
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
      const bidCode = el('code', 'lineage-fact-id', branch.branchId);
      bidCode.dataset.branchId = branch.branchId;
      bidCode.title = '完整分支 ID';
      const baseCnt = Array.isArray(branch.baseClosureFactIds) ? branch.baseClosureFactIds.length : 0;
      const impCnt = Array.isArray(branch.importedFactIds) ? branch.importedFactIds.length : 0;
      const newCnt = Array.isArray(branch.newFactIds) ? branch.newFactIds.length : 0;
      meta.appendChild(bidCode);
      meta.appendChild(el('span', '', ` · 基线闭包 ${baseCnt} · 显式引入 ${impCnt} · 分支新增 ${newCnt}`));
      card.appendChild(meta);

      // Original-proof error freeze banner — crimson RED strictly reserved for Revoke, read-only!
      if (isFrozen) {
        const freezeStatus = branch.errorFreeze?.status;
        const isPendingReviewFreeze = freezeStatus === 'pending_review';
        const freezeBox = el('div', 'pr-revoke-box');
        freezeBox.dataset.semantic = 'revoke-error-freeze';
        const fHead = el('div', 'pr-prune-head');
        fHead.appendChild(el('span', 'pr-badge pr-badge-revoke',
          isPendingReviewFreeze ? 'Revoke · 原证明疑错冻结' : 'Revoke · 已确认数学错误并撤销'));
        freezeBox.appendChild(fHead);
        const suspectIds = isPendingReviewFreeze
          ? (branch.errorFreeze.suspectFactIds || [])
          : (branch.errorFreeze?.resolution?.revokedFactIds || branch.errorFreeze?.suspectFactIds || []);
        const noteEl = el('div', 'pr-revoke-note');
        noteEl.appendChild(el('span', '', isPendingReviewFreeze ? '怀疑存在数学错误（' : '已确认原证明存在数学错误并执行撤销（'));
        suspectIds.forEach((fid, idx) => {
          if (idx > 0) noteEl.appendChild(el('span', '', ', '));
          const fidCode = el('code', 'lineage-fact-id', fid);
          fidCode.dataset.factId = fid;
          noteEl.appendChild(fidCode);
        });
        noteEl.appendChild(el('span', '', isPendingReviewFreeze
          ? `）：${branch.errorFreeze.reason || '待独立复核'}。请在对话中交由 Agent 复核并决定解除冻结或执行 Revoke。`
          : `）：${branch.errorFreeze?.resolution?.reason || branch.errorFreeze?.reason || '已撤销'}。该分支已终态锁定，不可再合并。`));
        freezeBox.appendChild(noteEl);
        card.appendChild(freezeBox);
      }

      // Tasks belonging to this branch
      const branchTasks = state.tasks.filter((t) => t.branchId === branch.branchId);
      for (const task of branchTasks) {
        const tMeta = TASK_STATUS_META[task.status] || { cls: 'pr-status-muted', label: task.status };
        const tBox = el('div', 'pr-task-box');
        const tHead = el('div', 'pa-card-head');
        const tidCode = el('code', 'pr-task-id lineage-fact-id', task.taskId);
        tidCode.dataset.taskId = task.taskId;
        tHead.appendChild(tidCode);
        tHead.appendChild(el('span', 'pa-badge pa-badge-muted', task.type));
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
