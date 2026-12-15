import { renderMarkdownMath } from '../dashboard/app.js';
import { createReader, idOf, kinds, limit } from './reader.mjs';

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function math(text, cls) {
  const node = el('div', cls);
  renderMarkdownMath(node, text);
  for (const link of node.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  return node;
}

const decisions = { Pending: '待审', Accepted: '已采纳', Merged: '已合并', Deferred: '暂缓', Declined: '未采纳',
  open: '讨论中', deferred: '暂放', withdrawn: '已放弃' };
const evidenceLabels = { verified: '项目内部已验证', partially_verified: '部分已验证', unverified: '未验证', needs_review: '待复核', refuted: '已反驳' };
const pinLabels = { valid: '有效', invalid: '依据失效', source_unavailable: '来源不可用', mismatch: '版本不符', not_covered: '未覆盖该陈述' };
const causeLabels = { revocation_pending: '撤销待核对', revoked: '已撤销', missing: '依赖缺失', tampered: '哈希不符', seed_invalidated: '基座失效',
  upstream_revoked: '上游已撤销', upstream_tampered: '上游哈希不符', upstream_invalidated: '上游基座失效',
  upstream_unavailable: '上游不可用', malformed: '内容损坏', cycle: '依赖成环', too_large: '闭包超限',
  nomination_corrected: '提名有更正' };
function proofDetails(section, claim, historical = false) {
  const item = el('section', 'revision');
  const label = historical ? '历史引用，未复查' : evidenceLabels[claim.status] ?? '待核对';
  item.append(el('div', 'meta', label), math(claim.statement));
  for (const ref of claim.proofs) {
    const state = historical ? '' : (pinLabels[ref.validity] ?? '待核对') + ' · ';
    const fields = [ref.projectId, ref.artifactId, ref.factId, causeLabels[ref.cause], ref.pruned && '已剪枝', ref.refutation && '反驳依据'];
    item.append(el('code', 'source-id', state + fields.filter(Boolean).join(' · ')));
    if (ref.scope) item.append(math('核实范围：' + ref.scope));
    if (ref.contentHash || ref.sha256) item.append(el('code', 'source-id', 'SHA-256 ' + (ref.contentHash ?? ref.sha256)));
    if (typeof ref.isCanonical === 'boolean') item.append(el('span', 'meta', ref.isCanonical ? '规范版本' : '非规范版本'));
    if (typeof ref.coversOriginalGoal === 'boolean') item.append(el('span', 'meta', ref.coversOriginalGoal ? ' · 覆盖原目标' : ' · 未认证覆盖原目标'));
  }
  section.append(item);
}
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
function metadata(row, full = false) {
  const time = new Date(row.updatedAt);
  const stamp = Number.isFinite(time.getTime()) ? (full ? time.toLocaleString('zh-CN') : date.format(time)) : '';
  const actor = row.actor;
  const role = { director: '研究主管', operator: '普通助手', main: '项目 Main', user: '用户' }[actor?.role];
  const by = typeof actor === 'string' ? actor : [role ?? actor?.role, actor?.agentId].filter(Boolean).join(' · ');
  return el('div', 'meta', [decisions[row.status], `v${row.version}`, stamp, full && by].filter(Boolean).join('  ·  '));
}

function downloadMarkdown(filename, markdown) {
  const link = el('a');
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

function renderEntry(row, target, { follow, reader, openDashboard }) {
  const article = el('article');
  const heading = el('div', 'heading');
  heading.append(el('h2', null, kinds[row.kind].label), metadata(row, true));
  article.append(heading, math(row.body, 'body'));

  function disclosure(key, title, populate) {
    const section = el('details');
    if (target.panel === 'compare') key = `${idOf(row)}:${key}`;
    section.dataset.key = key;
    section.append(el('summary', null, title));
    if (target.expanded.includes(key)) {
      section.open = true;
      populate(section);
    } else {
      section.addEventListener('toggle', () => populate(section), { once: true });
    }
    article.append(section);
  }

  let relatedKind;
  function related(entry, label = kinds[entry.kind].label, parent = article) {
    relatedKind ??= entry.kind;
    const button = el('button', 'related');
    button.append(el('span', 'label', `${label} ↗`),
      entry.body ? math(entry.body, 'preview') : el('code', null, idOf(entry)));
    button.onclick = () => follow(entry);
    parent.append(button);
    if (entry.note) parent.append(math(entry.note, 'note'));
  }
  for (const other of row.related ?? []) related(other);
  for (const inspirationId of row.sourceInspirationIds ?? []) related({ kind: 'inspiration', inspirationId });
  for (const aspirationId of row.sourceAspirationIds ?? []) related({ kind: 'aspiration', aspirationId });
  if (row.kind === 'nomination' && row.inspirationId) related({ kind: 'inspiration', inspirationId: row.inspirationId });
  if (row.kind === 'inspiration' && row.nominationId) related({ kind: 'nomination', nominationId: row.nominationId });

  if (row.correctsNominationId) related({ kind: 'nomination', nominationId: row.correctsNominationId }, '更正的原提名');
  if (row.corrections?.length) {
    relatedKind ??= 'nomination';
    disclosure('corrections', `后续更正 · ${row.corrections.length}`, section => {
      for (const correction of row.corrections) related({ ...correction, kind: 'nomination' }, '更正提名', section);
    });
  }

  if (row.claims?.length) {
    const pending = row.claims.filter(claim => claim.status === 'needs_review').length;
    const title = '逐条核对 · ' + row.claims.length + (pending ? '（' + pending + ' 条待复核）' : '');
    disclosure('claims', title, section => {
      for (const claim of row.claims) proofDetails(section, claim);
    });
  }
  if (row.motivation) disclosure('motivation', '选题理由', section => section.append(math(row.motivation)));
  if (row.reason && !['create', 'nominate', row.motivation].includes(row.reason)) {
    disclosure('reason', '修订与审阅说明', section => section.append(math(row.reason)));
  }
  for (const note of row.annotations ?? []) {
    const title = { assessment: '评价', investigation: '调查', reasoning: '推演' }[note.type];
    disclosure(note.annotationId, `${title} · v${note.version}`, section => {
      section.append(metadata(note, true), math(note.body));
      if (note.claimIndexes?.length) section.append(el('div', 'meta', `对应 v${note.version} 陈述 ${note.claimIndexes.map(i => i + 1).join('、')}`));
      if (note.scope) section.append(math('范围：' + note.scope));
      if (note.source) section.append(math('来源：' + note.source));
      section.append(el('code', 'source-id', note.annotationId));
    });
  }
  if (row.source || row.projectIds?.length || row.reviewId || row.sourceLocations?.length || row.originGoalId || row.factIds?.length) {
    disclosure('source', '来源', section => {
      if (row.source) section.append(math(row.source));
      const locations = row.sourceLocations ?? [];
      for (const id of row.projectIds ?? []) {
        if (!locations.some(place => place.projectId === id)) section.append(el('code', 'source-id', `项目 ${id}`));
      }
      for (const place of locations) {
        if (place.lifecycle === 'unavailable' || place.workspaceGeneration == null) {
          section.append(el('code', 'source-id', `代际暂不可读 · ${place.projectId}`));
          continue;
        }
        const lineage = el('div', 'lineage');
        const original = el('div');
        const state = { active: '现役', superseded: '已换代', archived: '已归档' }[place.lifecycle] ?? place.lifecycle;
        original.append(el('div', 'meta', `原代际 · 第 ${place.workspaceGeneration} 代 · ${state}`), el('code', null, place.projectId));
        if (place.parentProjectId) original.append(el('code', 'source-id', `父项目 ${place.parentProjectId}`));
        lineage.append(original);
        if (place.activeProjectId) {
          const active = el('div');
          active.append(el('div', 'meta', '现役项目'), el('code', null, place.activeProjectId));
          lineage.append(active);
        }
        section.append(lineage);
      }
      if (row.reviewId) section.append(el('code', 'source-id', `回顾 ${row.reviewId}`));
      if (row.originGoalId || row.factIds?.length) {
        section.append(el('p', 'muted', '以下为来源线索，不是证明。'));
        if (row.originGoalId) section.append(el('code', 'source-id', `Goal ${row.originGoalId}`));
        for (const id of row.factIds ?? []) section.append(el('code', 'source-id', `Fact ${id}`));
      }
      if (openDashboard && locations.some(place => place.lifecycle !== 'unavailable' && place.workspaceGeneration != null)) {
        const open = el('button', 'landing-action', '打开研究看板');
        open.onclick = async () => {
          try { await openDashboard(); }
          catch { open.textContent = '无法打开，请从 Hana 导航进入研究看板'; }
        };
        section.append(open);
      }
    });
  }
  if (row.handoffs?.length) disclosure('handoffs', '项目交接', section => {
    const states = { prepared: '已准备，尚未建项', queued: '建项排队中，待核对', ready: '已建项',
      create_unconfirmed: '建项结果未确认', setup_unconfirmed: '初始化待核对',
      start_unconfirmed: '启动结果未确认', started: '已启动' };
    for (const handoff of row.handoffs) {
      const fields = [`候选问题 v${handoff.version}`, states[handoff.state] ?? handoff.state, handoff.projectId,
        row.kind !== 'candidate' && handoff.candidateGoalId, handoff.handoffId];
      section.append(el('code', 'source-id', fields.filter(Boolean).join(' · ')));
    }
  });
  if (row.history?.length) {
    disclosure('history', `历史版本 · ${row.history.length}`, section => {
      for (const old of row.history.toReversed()) {
        const revision = el('section', 'revision');
        revision.append(metadata(old, true), math(old.body));
        const reason = old.reason === 'create' ? '初次收录' : old.reason === 'nominate' ? '提交提名' : old.reason;
        if (reason) revision.append(el('p', 'muted', `说明：${reason}`));
        if (old.source) revision.append(el('p', 'muted', `来源：${old.source}`));
        for (const claim of old.claims ?? []) proofDetails(revision, claim, true);
        section.append(revision);
      }
    });
  }
  const actions = el('div', 'entry-actions');
  if (target.panel === 'compare') {
    const read = el('button', 'landing-action', '单独阅读');
    read.onclick = () => follow(row);
    actions.append(read);
  } else {
    if (relatedKind) {
      const filter = el('button', 'landing-action filter-related', '筛选关联');
      filter.onclick = () => reader.search(relatedKind, '', 0, { relatedTo: idOf(row) });
      actions.append(filter);
    }
    if (['inspiration', 'aspiration'].includes(row.kind)) {
      const save = el('button', 'landing-action export', '导出 Markdown');
      save.onclick = async () => {
        save.disabled = true;
        await reader.exportMarkdown(downloadMarkdown);
        save.disabled = false;
      };
      actions.append(save);
    }
  }
  if (actions.childElementCount) article.append(actions);
  article.append(el('code', 'entry-id', idOf(row)));
  return article;
}

export function renderAlerts(items, offset, total, follow, turnPage) {
  const article = el('article');
  article.append(el('h2', null, '重要变更'));
  if (offset || total > limit) {
    const pager = el('div', 'alert-pages meta');
    const end = offset + items.length;
    const count = el('span', null, items.length ? `${offset + 1}–${end} / ${total}` : `共 ${total} 条`);
    count.setAttribute('role', 'status');
    const prev = el('button', 'landing-action', '上一页');
    const next = el('button', 'landing-action', '下一页');
    prev.disabled = offset === 0;
    next.disabled = end >= total || !items.length;
    prev.onclick = () => turnPage(-1);
    next.onclick = () => turnPage(1);
    pager.append(count, prev, next);
    article.append(pager);
  }
  if (!items.length) article.append(el('p', 'notice', offset ? '本页已无记录，请返回上一页。' : '暂无重要变更。'));
  for (const item of items) {
    const kind = kinds[item.kind];
    const button = el('button', 'alert related');
    const claim = item.claimIndex == null ? '' : ` · 陈述 ${item.claimIndex + 1}`;
    button.append(el('span', 'label', `${kind.label} v${item.version}${claim} ↗`),
      el('span', null, causeLabels[item.cause] ?? pinLabels[item.cause] ?? evidenceLabels[item.cause] ?? item.cause),
      el('code', 'source-id', [item.id, item.projectId, item.factId].filter(Boolean).join(' · ')));
    button.onclick = () => follow({ kind: item.kind, [kind.key]: item.id });
    article.append(button);
  }
  return article;
}

export function mountHorizons(main, fetchApi, openDashboard) {
  const $ = selector => document.querySelector(selector);
  const list = $('#list'), detail = $('#detail'), input = $('input[type="search"]'), back = $('#back');
  const pending = $('#pending'), clearRelated = $('#clear-related'), compare = $('#compare');
  const narrow = matchMedia('(max-width: 720px)');
  const reader = createReader(fetchApi, render, { wide: () => !narrow.matches });
  let renderedItems;

  function remember() {
    const selection = reader.selection;
    if (list.clientWidth && list.querySelector('.result')) selection.listTop = list.scrollTop;
    const target = selection.path.at(-1);
    if (target && detail.querySelector('article')) {
      target.top = detail.scrollTop;
      target.expanded = [...detail.querySelectorAll('details[open]')].map(node => node.dataset.key);
    }
  }
  function follow(row) {
    remember();
    void reader.follow(row);
    detail.focus({ preventScroll: true });
  }
  function updatePicks() {
    const count = reader.pickCount;
    compare.hidden = $('#clear-picks').hidden = count === 0;
    compare.disabled = count < 2;
    compare.textContent = `对比 · ${count}`;
    compare.title = '勾选至少两条记录，可跨分类对比';
  }
  function render({ phase, kind, query, offset, nominationStatus, relatedTo, items, total, path, listTop, detail: row, alertTotal }) {
    const hidden = phase === 'hidden';
    const loading = phase === 'searching';
    const target = path.at(-1);
    const error = phase === 'denied' ? '无权访问研究视野。' : phase === 'unavailable' ? '档案暂不可读，请刷新重试。' : '';
    const panel = path.some(entry => entry.panel);
    main.classList.toggle('reading', !!target);
    main.classList.toggle('panel-open', panel);
    $('#tools').hidden = hidden || loading || !!error || panel;
    updatePicks();
    pending.parentNode.hidden = kind !== 'nomination' || hidden || !!error;
    pending.checked = nominationStatus === 'Pending';
    clearRelated.hidden = !relatedTo || hidden || !!error;
    clearRelated.textContent = clearRelated.hidden ? '' : `关联 · ${relatedTo.slice(0, 16)}… ×`;
    clearRelated.title = clearRelated.hidden ? '' : `取消关联筛选：${relatedTo}`;
    back.hidden = !target || loading;
    back.classList.toggle('to-list', path.length === 1 && !panel);
    const previous = { alerts: '重要变更', compare: '对比' }[path.at(-2)?.panel];
    back.textContent = `← 返回${previous ?? (path.length > 1 ? '上条' : '列表')}`;
    if (hidden || loading || error) input.value = hidden ? '' : query;
    input.placeholder = `搜索${kinds[kind].label}`;
    for (const button of main.querySelectorAll('nav button')) {
      button.setAttribute('aria-pressed', String(button.dataset.kind === kind));
    }
    const end = offset + items.length;
    $('#count').textContent = hidden || error || loading ? '' : items.length ? `${offset + 1}–${end} / ${total}` : `共 ${total} 条`;
    $('#prev').disabled = loading || offset === 0;
    $('#next').disabled = loading || end >= total || !items.length;
    detail.replaceChildren();
    if (!items.length) {
      renderedItems = null;
      list.replaceChildren();
      if (hidden) return;
      const filtered = query || relatedTo || nominationStatus;
      const empty = offset ? '本页已无记录，请返回上一页。' : filtered ? '没有匹配的记录。' : `暂无${kinds[kind].label}。`;
      const message = el('p', 'notice', error || (loading ? '正在读取…' : empty));
      message.setAttribute('role', 'status');
      list.append(message);
      if (!target) return;
    } else if (items !== renderedItems) {
      renderedItems = items;
      list.replaceChildren();
      for (const item of items) {
        const button = el('button', 'result');
        button.append(math(item.body, 'preview'), metadata(item));
        button.onclick = () => {
          remember();
          void reader.open(item);
          detail.focus({ preventScroll: true });
        };
        const wrapper = el('div', 'result-row');
        const pick = el('input', 'pick');
        pick.type = 'checkbox';
        pick.checked = reader.picked(item);
        pick.title = '加入对比，可跨分类勾选';
        pick.setAttribute('aria-label', `加入对比：${item.body.slice(0, 48)}`);
        pick.onchange = () => {
          reader.pick(item, pick.checked);
          updatePicks();
        };
        wrapper.append(button, pick);
        list.append(wrapper);
      }
      list.scrollTop = listTop;
    }
    items.forEach((item, i) => list.children[i].firstChild.setAttribute('aria-current', String(path[0]?.id === idOf(item))));
    if (!panel && (!target || !narrow.matches)) list.scrollTop = listTop;
    if (!row) {
      detail.append(el('p', 'notice', target ? '正在读取…' : '选择一条记录阅读。'));
      return;
    }
    const actions = { follow, reader, openDashboard };
    if (target.panel === 'alerts') {
      detail.append(renderAlerts(row, target.offset, alertTotal, follow, delta => {
        void reader.alertPage(delta);
        detail.focus({ preventScroll: true });
      }));
    } else if (target.panel === 'compare') {
      const grid = el('div', 'comparison');
      for (const entry of row) grid.append(renderEntry(entry, target, actions));
      detail.append(el('h2', 'comparison-title', `对比 · ${row.length} 条`), grid);
    } else detail.append(renderEntry(row, target, actions));
    detail.scrollTop = target.top;
  }

  for (const [kind, { label }] of Object.entries(kinds)) {
    const button = el('button', null, label);
    button.dataset.kind = kind;
    button.onclick = () => reader.search(kind);
    $('nav').append(button);
  }
  $('form').onsubmit = event => {
    event.preventDefault();
    void reader.search(reader.selection.kind, input.value);
  };
  for (const id of ['compare', 'alerts']) {
    $('#' + id).onclick = () => {
      remember();
      void reader.panel(id);
      detail.focus({ preventScroll: true });
    };
  }
  $('#clear-picks').onclick = () => {
    reader.clearPicks();
    for (const pick of list.querySelectorAll('.pick')) pick.checked = false;
    updatePicks();
  };
  pending.onchange = () => reader.search('nomination', input.value, 0, {
    nominationStatus: pending.checked ? 'Pending' : undefined, relatedTo: reader.selection.relatedTo,
  });
  clearRelated.onclick = () => reader.search(reader.selection.kind, input.value, 0, { nominationStatus: reader.selection.nominationStatus });
  $('#prev').onclick = () => reader.page(-1);
  $('#next').onclick = () => reader.page(1);
  back.onclick = () => {
    const selected = list.querySelector('[aria-current="true"]');
    void reader.back();
    if (!reader.selection.path.length) selected?.focus({ preventScroll: true });
  };
  return {
    refresh() { remember(); return reader.refresh(); },
    hide() { remember(); reader.hide(); },
  };
}
