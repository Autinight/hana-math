import { mountResearchers } from './researchers.mjs';
import { appUi, mountAppUi } from './app-ui.js';

const FALLBACK_AVATAR = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#e9e4dc"/><circle cx="48" cy="35" r="16" fill="#a49d91"/><path d="M16 94v-9a32 32 0 0 1 64 0v9" fill="#a49d91"/></svg>')}`;
const TEXT_FIELDS = ['name', 'latinName', 'identity', 'agentsMd'];
const FIELD_NAMES = { name: '名字', latinName: '罗马字名', model: '模型', thinkingLevel: '思考强度', identity: '身份简介', agentsMd: 'AGENTS.md', avatar: '头像', avatarDataUrl: '头像', agentId: '私有 Agent', instance: '私有 Agent 实例', binding: '角色绑定' };
const DEFAULT_THINKING_LABELS = new Map([
  ['off', '关闭'],
  ['minimal', '极低'],
  ['low', '低'],
  ['medium', '中'],
  ['high', '高'],
  ['xhigh', '超高'],
  ['max', '最高'],
]);

export function orderedThinkingLevels(model) {
  if (!model || model.reasoning === false || !Array.isArray(model.thinkingLevels) || !model.thinkingLevels.length) return [];
  const offered = [];
  const offeredSet = new Set();
  for (const level of model.thinkingLevels) {
    if (typeof level === 'string' && level && level !== 'auto' && !offeredSet.has(level)) {
      offeredSet.add(level);
      offered.push(level);
    }
  }
  const order = Array.isArray(model.thinkingLevelOrder) ? model.thinkingLevelOrder : [];
  if (!order.length) return offered;
  const result = [];
  const placed = new Set();
  for (const level of order) {
    if (offeredSet.has(level) && !placed.has(level)) {
      placed.add(level);
      result.push(level);
    }
  }
  for (const level of offered) {
    if (!placed.has(level)) {
      placed.add(level);
      result.push(level);
    }
  }
  return result;
}

export function thinkingLevelLabel(level, model) {
  if (!level) return '跟随模型默认';
  const custom = model?.thinkingLevelLabels?.[level];
  if (typeof custom === 'string' && custom.trim()) return custom.trim();
  return DEFAULT_THINKING_LABELS.get(level) || level;
}

export function thinkingLevelOptions(models, selectedModel, currentLevel) {
  const matched = selectedModel ? models.find((entry) => entry.provider === selectedModel.provider && entry.id === selectedModel.id) : null;
  const levels = orderedThinkingLevels(matched);
  const seen = new Set(levels);
  const options = [{ value: '', label: '跟随模型默认' }, ...levels.map((level) => ({ value: level, label: thinkingLevelLabel(level, matched) }))];
  if (currentLevel && !seen.has(currentLevel)) {
    options.push({ value: currentLevel, label: `${thinkingLevelLabel(currentLevel, matched)}（当前不可用）`, disabled: true });
  }
  return options;
}

export function defaultSelection(items, previous) {
  if (items.some((item) => item.id === previous)) return previous;
  return items.find((item) => item.id === 'main')?.id ?? items[0]?.id ?? null;
}

export function editorPath(id) {
  if (typeof id !== 'string' || !id) throw new Error('无效的编辑对象');
  return `/editor/role/${encodeURIComponent(id)}`;
}

const WORKER_FIELDS = [...TEXT_FIELDS, 'description', 'cost'];
const editorFields = editor => editor.kind === 'researcher' ? WORKER_FIELDS : TEXT_FIELDS;

export function draftFrom(editor) {
  return {
    ...Object.fromEntries(editorFields(editor).map((key) => [key, editor[key]])),
    model: editor.model ? { provider: editor.model.provider, id: editor.model.id } : null,
    thinkingLevel: typeof editor.thinkingLevel === 'string' && editor.thinkingLevel ? editor.thinkingLevel : null,
  };
}

export function isDirty(draft, editor) {
  return Boolean(draft.avatarDataUrl)
    || editorFields(editor).some((key) => draft[key] !== editor[key])
    || draft.model?.provider !== editor.model?.provider
    || draft.model?.id !== editor.model?.id
    || (draft.thinkingLevel || null) !== (editor.thinkingLevel || null);
}

export function savePayload(draft, editor) {
  return { revision: editor.revision, ...draftFrom(draft), ...(draft.avatarDataUrl ? { avatarDataUrl: draft.avatarDataUrl } : {}) };
}

const PROVIDER_LABELS = new Map([
  ['deepseek', 'DeepSeek'],
  ['openai-codex', 'OpenAI Codex (OAuth)'], ['openai-codex-oauth', 'OpenAI Codex (OAuth)'],
  ['xai-oauth', 'xAI Grok (OAuth)'], ['xai-grok-oauth', 'xAI Grok (OAuth)'],
]);

function providerLabel(provider) {
  if (PROVIDER_LABELS.has(provider)) return PROVIDER_LABELS.get(provider);
  return provider.split(/[-_.]+/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(' ');
}

export function modelOptions(models) {
  const groups = new Map();
  for (const model of models) {
    if (!groups.has(model.provider)) groups.set(model.provider, { provider: model.provider, label: providerLabel(model.provider), models: [] });
    groups.get(model.provider).models.push({ value: JSON.stringify([model.provider, model.id]), label: model.name || model.id });
  }
  return [...groups.values()];
}

export function saveErrorMessage(error = {}) {
  const message = typeof error.message === 'string' && error.message ? error.message : '保存失败，请重试。';
  const applied = Array.isArray(error.applied) ? error.applied.filter((key) => typeof key === 'string') : [];
  const parts = [message];
  if (applied.length) parts.push(`已保存：${applied.map((key) => FIELD_NAMES[key] || key).join('、')}；其余字段未确认保存。`);
  else if (error.code === 'PARTIAL_SAVE') parts.push('部分字段可能已保存，服务端未提供字段清单。');
  if (error.code === 'CONFLICT') parts.push('版本冲突：未自动覆盖。全部草稿已保留，请关闭并重新打开核对。');
  else if (error.code === 'PARTIAL_SAVE' || applied.length) parts.push('全部草稿已保留，请关闭并重新打开核对后再保存。');
  return parts.join(' ');
}

function validateEditor(editor, id) {
  if (!editor || editor.kind !== 'role' || editor.id !== id || typeof editor.revision !== 'string' || !editor.revision || !Array.isArray(editor.models) || TEXT_FIELDS.some((key) => typeof editor[key] !== 'string')) throw new Error('编辑数据不完整，请重新打开核对。');
  if (editor.model !== null && (!editor.model || typeof editor.model.provider !== 'string' || typeof editor.model.id !== 'string')) throw new Error('模型数据不完整');
  if (editor.thinkingLevel !== undefined && editor.thinkingLevel !== null && (typeof editor.thinkingLevel !== 'string' || !editor.thinkingLevel)) throw new Error('思考强度数据不完整');
  if (editor.models.some((model) => !model || typeof model.provider !== 'string' || typeof model.id !== 'string')) throw new Error('模型目录不完整');
  return editor;
}

// Software image processing only: no host file access or avatar API is used.
export async function compressAvatar(file, document, signal) {
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('请选择 PNG、JPEG 或 WebP 图片');
  if (file.size > 8 * 1024 * 1024) throw new Error('请选择不超过 8 MB 的图片');
  const win = document.defaultView;
  const url = win.URL.createObjectURL(file);
  const image = new win.Image();
  let timer;
  let abort;
  try {
    await new Promise((resolve, reject) => {
      const fail = (message) => reject(new Error(message));
      abort = () => fail('头像处理已取消');
      image.onload = resolve;
      image.onerror = () => fail('无法读取这张图片，请重新选择');
      timer = win.setTimeout(() => fail('图片读取超时，请重新选择'), 10000);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      else image.src = url;
    });
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height || width * height > 32000000) throw new Error('图片尺寸过大或无效');
    const scale = Math.min(1, 256 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前环境无法处理头像图片');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/png');
    if (!data.startsWith('data:image/png;base64,') || data.length > 512 * 1024) throw new Error('压缩后头像超过 512 KB，请选择更小的图片');
    return data;
  } finally {
    win.clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    image.onload = null;
    image.onerror = null;
    win.URL.revokeObjectURL(url);
  }
}

export function mountMathPanel(root, { request }) {
  if (!root?.ownerDocument || typeof request !== 'function') throw new Error('需要挂载节点与 request');
  const document = root.ownerDocument;
  const win = document.defaultView;
  const handles = new Set();
  const controllers = new Set();
  const retries = new Map();
  let alive = true;
  let editorSession = null;
  root.setAttribute('data-hana-app-ui', '');

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function control(host, type, props) {
    const handle = mountAppUi(host, type, props);
    handles.add(handle);
    return handle;
  }
  function dispose(handle) { if (handle) { handle.destroy(); handles.delete(handle); } }
  function focusLater(getElement) {
    const apply = () => { if (alive) getElement()?.focus(); };
    if (win.requestAnimationFrame) win.requestAnimationFrame(apply);
    else queueMicrotask(apply);
  }
  async function call(path, init = {}, owner) {
    const controller = new AbortController(); controllers.add(controller); owner?.controllers.add(controller);
    const delays = init.method === 'GET' && (path === '/panel' || path === '/settings/researchers')
      ? [300, 800, 1800, 3500] : [];
    try {
      for (let attempt = 0; ; attempt++) {
        const response = await request(path, { ...init, signal: controller.signal });
        let data;
        try { data = await response.json(); } catch {
          if (response.status !== 404) throw new Error('服务器返回了无法读取的数据');
        }
        if (response.ok && data?.ok !== false) return data;
        const pending = response.status === 404 || response.status === 503 && data?.error?.code === 'MATH_BOOTSTRAP_PENDING';
        if (!alive || !pending || attempt >= delays.length) {
          const error = new Error(data?.error?.message || '请求失败，请重试');
          error.detail = data?.error || {};
          throw error;
        }
        await new Promise(resolve => {
          const timer = win.setTimeout(() => { retries.delete(timer); resolve(); }, delays[attempt]);
          retries.set(timer, resolve);
        });
        if (!alive) return;
      }
    } finally { controllers.delete(controller); owner?.controllers.delete(controller); }
  }
  function portrait(item, unavailable) {
    const image = node('img', 'avatar-image');
    image.alt = item.name;
    image.draggable = false;
    let failed = !item.avatarUrl;
    image.addEventListener('error', () => {
      if (failed) return;
      failed = true;
      image.src = FALLBACK_AVATAR;
      image.title = '图片不可用';
      unavailable();
    });
    image.src = item.avatarUrl || FALLBACK_AVATAR;
    if (failed) { image.title = '图片不可用'; unavailable(); }
    return image;
  }

  const shell = node('div', 'math-panel');
  const title = node('h1', 'math-title', 'Math'); title.tabIndex = -1;
  shell.appendChild(title); root.appendChild(shell);
  function makeRoleGroup({ label = '子代理 Agent', className = 'member-group role-group', editAriaLabel = '编辑子代理', before = null } = {}) {
    const section = node('fieldset', className);
    section.setAttribute('aria-label', label);
    const heading = node('legend', 'group-heading', label);
    const cluster = node('div', 'member-cluster');
    const stage = node('div', 'avatar-stage');
    const list = node('ul', 'avatar-stack'); list.setAttribute('aria-label', label);
    const status = node('p', 'group-status', '正在读取…'); status.setAttribute('role', 'status');
    const editHost = node('div', 'edit-action'); editHost.hidden = true;
    stage.appendChild(list); cluster.append(stage, editHost, status); section.append(heading, cluster);
    if (before && typeof shell.insertBefore === 'function') shell.insertBefore(section, before);
    else {
      shell.appendChild(section);
      if (before) shell.appendChild(before);
    }
    const group = { section, list, editHost, status, items: [], selected: null, mounted: true };
    control(editHost, 'Button', { size: 'sm', variant: 'secondary', children: '编辑', 'aria-label': editAriaLabel, onClick: () => {
      const item = group.items.find((entry) => entry.id === group.selected);
      if (item) editRole(item, () => group.editHost.querySelector('button'), () => {
        renderGroup(group, { state: 'ready', items: group.items });
      });
    } });
    return group;
  }
  const roleGroup = makeRoleGroup();
  const workers = mountResearchers(shell, { node, call, openEditor, editRole });
  let paperRoleGroup = null;
  function ensurePaperRoleGroup() {
    if (paperRoleGroup) return paperRoleGroup;
    paperRoleGroup = makeRoleGroup({
      label: '论文角色',
      className: 'member-group role-group paper-role-group',
      editAriaLabel: '编辑论文角色',
      before: texSection,
    });
    return paperRoleGroup;
  }

  // LaTeX compiler path settings section (settings-only; models cannot mutate).
  const texSection = node('section', 'member-group tex-group');
  texSection.setAttribute('aria-label', 'LaTeX 编译');
  texSection.hidden = true;
  const texHeading = node('h2', 'group-heading', 'LaTeX 编译');
  const texDesc = node('p', 'tex-desc', '配置本机 pdflatex 或 pdftex 可执行文件位置，供论文编译与交付生成 PDF。留空时自动按系统常用路径查找。');
  const texRow = node('div', 'tex-row');
  const texInput = node('input', 'tex-input');
  texInput.type = 'text';
  texInput.autocomplete = 'off';
  texInput.spellcheck = false;
  texInput.setAttribute('aria-label', 'TeX 编译器路径');
  texInput.placeholder = '留空自动查找，例如 /Library/TeX/texbin/pdflatex';
  const texActions = node('div', 'tex-actions');
  const texSaveHost = node('div');
  const texTestHost = node('div');
  texActions.append(texSaveHost, texTestHost);
  texRow.append(texInput, texActions);
  const texStatus = node('p', 'tex-status'); texStatus.setAttribute('role', 'status');
  texSection.append(texHeading, texDesc, texRow, texStatus);
  shell.appendChild(texSection);

  let texBusy = false;
  function setTexStatus(text, isError = false) {
    texStatus.textContent = text;
    texStatus.className = isError ? 'tex-status is-error' : 'tex-status';
  }
  const texSaveBtn = control(texSaveHost, 'Button', { size: 'sm', variant: 'primary', children: '保存路径', onClick: () => void saveTex() });
  const texTestBtn = control(texTestHost, 'Button', { size: 'sm', variant: 'secondary', children: '测试编译', onClick: () => void testTex() });
  function syncTexButtons() {
    texInput.disabled = texBusy;
    texSaveBtn.update({ size: 'sm', variant: 'primary', children: '保存路径', disabled: texBusy, onClick: () => void saveTex() });
    texTestBtn.update({ size: 'sm', variant: 'secondary', children: '测试编译', disabled: texBusy, onClick: () => void testTex() });
  }
  function renderTexState(tex) {
    if (!tex) return;
    texSection.hidden = false;
    if (tex.defaultHint) texInput.placeholder = `留空自动查找，例如 ${tex.defaultHint}`;
    texInput.value = tex.configuredPath || '';
    if (tex.available && tex.resolvedPath) {
      setTexStatus(`${tex.mode === 'custom' ? '自定义路径可用' : '自动探测可用'}：${tex.resolvedPath}`, false);
    } else if (tex.error?.message) {
      setTexStatus(tex.error.message, true);
    } else {
      setTexStatus('尚未检测到可用的 pdflatex。', true);
    }
  }
  async function saveTex() {
    if (!alive || texBusy) return;
    texBusy = true; syncTexButtons(); setTexStatus('正在保存并检测…', false);
    try {
      const data = await call('/settings/tex', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ compilerPath: texInput.value.trim() || null }),
      });
      if (!alive) return;
      renderTexState(data.tex);
    } catch (error) {
      if (alive) setTexStatus(error.detail?.message || error.message || '保存失败，请检查路径后重试。', true);
    } finally { if (alive) { texBusy = false; syncTexButtons(); } }
  }
  async function testTex() {
    if (!alive || texBusy) return;
    texBusy = true; syncTexButtons(); setTexStatus('正在测试编译最小样例…', false);
    try {
      const data = await call('/settings/tex/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ compilerPath: texInput.value.trim() || null }),
      });
      if (!alive) return;
      const r = data.result;
      if (r?.ok) {
        setTexStatus(`测试编译通过（${r.pdfBytes} 字节 PDF）\n编译器：${r.resolvedPath}${r.version ? `\n${r.version}` : ''}`, false);
      } else {
        const msg = r?.error?.message || '测试编译失败';
        setTexStatus(r?.logExcerpt ? `${msg}\n${r.logExcerpt.slice(0, 400)}` : msg, true);
      }
    } catch (error) {
      if (alive) setTexStatus(error.detail?.message || error.message || '测试编译失败。', true);
    } finally { if (alive) { texBusy = false; syncTexButtons(); } }
  }

  function renderGroup(group, section) {
    const version = group.version = (group.version || 0) + 1;
    const rosterReady = section?.state === 'ready' && Array.isArray(section.items);
    group.items = rosterReady ? section.items : [];
    group.selected = defaultSelection(group.items, group.selected);
    group.list.replaceChildren();
    group.status.textContent = !rosterReady ? '暂时无法读取角色预设' : !group.items.length ? '暂无可显示的角色预设' : '';
    group.editHost.hidden = !group.selected;
    function updateSelection(focus = false) {
      for (const button of group.list.querySelectorAll('button')) {
        const selected = button.dataset.memberId === group.selected;
        button.setAttribute('aria-pressed', String(selected)); button.tabIndex = selected ? 0 : -1;
        if (selected && focus) button.focus();
      }
    }
    group.items.forEach((item, index) => {
      const member = node('li', 'stack-member'); member.style.setProperty('--member-z', String(group.items.length - index));
      const button = node('button', 'avatar-button'); button.type = 'button'; button.dataset.memberId = item.id;
      const unavailable = item.id === 'explorer' && item.state === 'unavailable';
      button.setAttribute('aria-label', `选择${item.name}${unavailable ? '，暂不可用，初始化或配置未确认' : !item.agentId ? '，角色预设' : ''}`);
      const image = portrait(item, () => { if (alive && group.version === version) group.status.textContent = '头像图片不可用，已显示通用人像'; });
      const dot = node('span', 'selection-dot'); dot.setAttribute('aria-hidden', 'true');
      const name = node('span', 'member-name', `${item.name}${unavailable ? '（暂不可用）' : ''}`);
      button.append(image, dot, name); member.appendChild(button); group.list.appendChild(member);
      button.addEventListener('click', () => { group.selected = item.id; updateSelection(); });
      button.addEventListener('keydown', (event) => {
        let next;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % group.items.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + group.items.length) % group.items.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = group.items.length - 1;
        if (next !== undefined) { event.preventDefault(); group.selected = group.items[next].id; updateSelection(true); }
      });
    });
    updateSelection();
  }

  async function loadPanel() {
    try {
      const data = await call('/panel', { method: 'GET' });
      if (!alive) return;
      const roles = data.roles;
      if (roles?.state === 'ready' && Array.isArray(roles.items)) {
        workers.setPreset(roles.items.find(item => item.id === 'worker'));
        renderGroup(roleGroup, { state: 'ready', items: roles.items.filter(item => item.id !== 'worker') });
      } else renderGroup(roleGroup, roles);
      if (data?.paperRoles) renderGroup(ensurePaperRoleGroup(), data.paperRoles);
      if (data?.tex) renderTexState(data.tex);
    } catch {
      if (alive) {
        renderGroup(roleGroup, null);
        const retryBtn = node('button', 'math-btn', '重试加载');
        retryBtn.type = 'button';
        retryBtn.addEventListener('click', () => { void loadPanel(); });
        roleGroup.list.appendChild(retryBtn);
      }
    }
  }

  function editRole(item, focus, changed) {
    openEditor({
      title: item.name, caption: item.id, focus,
      async read(session) {
        const data = await call(editorPath(item.id), { method: 'GET' }, session);
        if (data.ok !== true) throw new Error('编辑资料读取失败');
        return validateEditor(data.editor, item.id);
      },
      async save(draft, snapshot, session) {
        const data = await call(editorPath(item.id), { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(savePayload(draft, snapshot)) }, session);
        if (data.ok !== true) throw new Error('保存结果不完整，请重新打开核对');
        const next = validateEditor(data.editor, item.id);
        if (!session.disposed) {
          Object.assign(item, { name: next.name, avatarUrl: next.avatarUrl, avatarSource: next.avatarSource, agentId: next.agentId });
          changed?.();
        }
        return next;
      },
    });
  }

  async function openEditor(editor) {
    if (!alive || editorSession) return;
    const dialog = node('dialog', 'math-editor'); dialog.tabIndex = -1;
    dialog.setAttribute('aria-label', editor.title); dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('data-hana-app-ui', '');
    shell.appendChild(dialog);
    const header = node('header', 'editor-header');
    const editorTitle = node('h2', '', editor.title);
    const editorId = node('code', 'editor-id', editor.caption);
    header.append(editorTitle, editorId);
    const body = node('div', 'editor-body');
    const content = node('div', 'editor-content'); content.hidden = true;
    const notices = node('div', 'editor-notices');
    const message = node('p', 'editor-message', '正在读取…'); message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
    const confirmation = node('div', 'discard-confirmation'); confirmation.hidden = true;
    confirmation.setAttribute('role', 'alert');
    const confirmText = node('p', '', '有未保存的更改，确定放弃吗？');
    const confirmActions = node('div'); confirmation.append(confirmText, confirmActions);
    notices.append(message, confirmation);
    const footer = node('footer', 'editor-footer');
    const saveRow = node('div', 'save-row'); saveRow.hidden = true;
    const closeHost = node('div', 'editor-close'); footer.append(saveRow, closeHost);
    body.appendChild(content); dialog.append(header, body, notices, footer);
    let modelMenu = null;
    let closeModelMenu = () => {};
    let thinkingMenu = null;
    let closeThinkingMenu = () => {};
    const session = { dialog, handles: [], controllers: new Set(), snapshot: null, draft: null, pending: false, uploading: false, disposed: false, blocked: false, saveStatus: 'idle', updates: [], beforeConfirm: null };
    editorSession = session;
    function mount(host, type, props) { const handle = control(host, type, props); session.handles.push(handle); return handle; }
    function showMessage(text, error = false) { message.textContent = text; message.classList.toggle('is-error', error); message.setAttribute('role', error ? 'alert' : 'status'); }
    function update() { if (!session.disposed) { dialog.setAttribute('aria-busy', String(session.pending)); for (const refresh of session.updates) refresh(); } }
    function fieldChange(key, value) { session.draft[key] = value; session.saveStatus = 'idle'; update(); }
    function finish(restore = true) {
      if (session.disposed) return;
      session.disposed = true;
      for (const controller of session.controllers) controller.abort(); session.controllers.clear();
      document.removeEventListener('keydown', trap);
      document.removeEventListener('focusin', containFocus);
      for (const handle of session.handles) dispose(handle);
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      dialog.remove(); if (editorSession === session) editorSession = null;
      if (restore) focusLater(() => editor.focus() || title);
    }
    session.finish = finish;
    function requestClose() {
      if (session.pending) return;
      if (session.uploading || (session.draft && isDirty(session.draft, session.snapshot))) {
        session.beforeConfirm = document.activeElement;
        confirmation.hidden = false;
        focusLater(() => confirmActions.querySelector('button'));
      } else finish();
    }
    const closeProps = () => ({ variant: 'secondary', children: '关闭', disabled: session.pending, onClick: requestClose });
    const close = mount(closeHost, 'Button', closeProps()); session.updates.push(() => close.update(closeProps()));
    mount(confirmActions, 'Inline', { gap: 'sm', children: [
      appUi('Button', { variant: 'danger', children: '放弃更改', onClick: () => { if (!session.pending) finish(); } }),
      appUi('Button', { variant: 'secondary', children: '继续编辑', onClick: () => { confirmation.hidden = true; session.beforeConfirm?.focus(); } }),
    ] });
    function expandedPopup() { return dialog.querySelector('[aria-expanded="true"]'); }
    function visibleFocusable() {
      return Array.from(dialog.querySelectorAll('button, input, textarea, select, [tabindex]')).filter((element) => !element.disabled && element.tabIndex !== -1 && !element.closest('[hidden]') && (!win.getComputedStyle || (win.getComputedStyle(element).display !== 'none' && win.getComputedStyle(element).visibility !== 'hidden')));
    }
    function trap(event) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        if (modelMenu && !modelMenu.hidden) { event.preventDefault(); closeModelMenu(true); return; }
        if (thinkingMenu && !thinkingMenu.hidden) { event.preventDefault(); closeThinkingMenu(true); return; }
        if (!expandedPopup()) { event.preventDefault(); requestClose(); }
      }
      if (event.key !== 'Tab' || event.defaultPrevented) return;
      const focusable = visibleFocusable(); const first = focusable[0]; const last = focusable.at(-1);
      if (!first) { event.preventDefault(); dialog.focus(); return; }
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement) || document.activeElement === dialog)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement) || document.activeElement === dialog)) { event.preventDefault(); first.focus(); }
    }
    function containFocus(event) { if (!session.disposed && !dialog.contains(event.target)) dialog.focus(); }
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      if (modelMenu && !modelMenu.hidden) { closeModelMenu(true); return; }
      if (thinkingMenu && !thinkingMenu.hidden) { closeThinkingMenu(true); return; }
      if (!expandedPopup()) requestClose();
    });
    document.addEventListener('keydown', trap); document.addEventListener('focusin', containFocus);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else { dialog.setAttribute('open', ''); dialog.setAttribute('role', 'dialog'); }
    dialog.focus();

    try {
      const snapshot = await editor.read(session);
      if (session.disposed || !alive) return;
      session.snapshot = snapshot;
      session.draft = draftFrom(snapshot);
      const worker = snapshot.kind === 'researcher';
      if (worker) dialog.classList.toggle('worker-editor', true);
      else {
        editorTitle.textContent = snapshot.name; editorId.textContent = snapshot.agentId || snapshot.id;
        dialog.setAttribute('aria-label', `编辑${snapshot.name}`);
      }
      const upper = node('div', 'editor-upper');
      const left = node('div', 'editor-left');
      upper.appendChild(left);
      content.appendChild(upper);
      const avatarSlot = node('button', 'editor-avatar');
      avatarSlot.type = 'button';
      avatarSlot.setAttribute('aria-label', '更换头像');
      avatarSlot.title = '点击更换头像';
      const avatarFrame = node('span', 'avatar-frame');
      const avatarOverlay = node('span', 'avatar-overlay', '更换头像');
      avatarOverlay.setAttribute('aria-hidden', 'true');
      avatarSlot.append(avatarFrame, avatarOverlay);
      const avatarNote = node('p', 'avatar-availability');
      const fileInput = node('input'); fileInput.type = 'file'; fileInput.accept = 'image/png,image/jpeg,image/webp'; fileInput.hidden = true;
      left.append(avatarSlot, avatarNote, fileInput);
      function updateAvatar() {
        const version = session.avatarVersion = (session.avatarVersion || 0) + 1;
        avatarNote.textContent = '';
        avatarFrame.replaceChildren(portrait({ name: session.draft.name, avatarUrl: session.draft.avatarDataUrl || session.snapshot.avatarUrl }, () => { if (!session.disposed && session.avatarVersion === version) avatarNote.textContent = '图片不可用'; }));
      }
      updateAvatar();
      avatarSlot.addEventListener('click', () => {
        if (!session.pending && !session.uploading) fileInput.click();
      });
      session.updates.push(() => {
        const busy = session.pending || session.uploading;
        fileInput.disabled = busy;
        avatarSlot.disabled = busy;
        avatarSlot.classList.toggle('is-uploading', session.uploading);
        avatarOverlay.textContent = session.uploading ? '处理中…' : '更换头像';
      });
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0]; if (!file || !alive || session.disposed || session.pending || session.uploading) return;
        const controller = new AbortController(); controllers.add(controller); session.controllers.add(controller);
        session.uploading = true; update();
        try {
          const dataUrl = await compressAvatar(file, document, controller.signal);
          if (session.disposed || !alive) return;
          fieldChange('avatarDataUrl', dataUrl); updateAvatar(); showMessage('头像草稿已更新，保存后生效。');
        } catch (error) { if (!session.disposed && alive) showMessage(error.message || '头像处理失败', true); }
        finally { controllers.delete(controller); session.controllers.delete(controller); session.uploading = false; fileInput.value = ''; update(); }
      });
      function inputField(parent, key, label, type = 'TextInput', attributes) {
        const wrapper = node('label', `editor-field field-${key}`);
        const labelText = node('span', 'field-label', label); const host = node('div', 'field-control');
        wrapper.append(labelText, host); parent.appendChild(wrapper);
        const props = () => ({ 'aria-label': label, value: session.draft[key], disabled: session.pending, ...attributes, onChange: (event) => fieldChange(key, event.target.value) });
        const handle = mount(host, type, props());
        session.updates.push(() => handle.update(props()));
      }
      function placePopupMenu(trigger, menu, maxHeight = 180) {
        if (typeof trigger.getBoundingClientRect !== 'function') return;
        const viewportWidth = Number.isFinite(win.innerWidth) ? win.innerWidth : 1100;
        const viewportHeight = Number.isFinite(win.innerHeight) ? win.innerHeight : 900;
        const rect = trigger.getBoundingClientRect();
        const width = Math.max(140, Math.min(rect.width, viewportWidth - 32));
        const leftPos = Math.max(16, Math.min(rect.left, viewportWidth - width - 16));
        menu.style.left = `${leftPos}px`; menu.style.width = `${width}px`;
        const height = Math.min(menu.scrollHeight || maxHeight, Math.min(maxHeight, viewportHeight - 32));
        const below = rect.bottom + 6;
        const topPos = below + height <= viewportHeight - 16 ? below : Math.max(16, rect.top - height - 6);
        menu.style.top = `${topPos}px`;
      }
      const modelLabel = worker ? '研究模型' : '助手模型';
      const modelsField = node('div', 'editor-field model-field'); modelsField.appendChild(node('span', 'field-label', modelLabel));
      const modelPicker = node('div', 'model-picker');
      const modelTrigger = node('button', 'model-picker-trigger'); modelTrigger.setAttribute('type', 'button'); modelTrigger.setAttribute('aria-label', modelLabel); modelTrigger.setAttribute('aria-haspopup', 'listbox'); modelTrigger.setAttribute('aria-expanded', 'false');
      const selectedName = node('span', 'model-picker-name');
      const modelChevron = node('span', 'model-picker-chevron'); modelChevron.setAttribute('aria-hidden', 'true');
      modelTrigger.append(selectedName, modelChevron); modelPicker.appendChild(modelTrigger); modelsField.appendChild(modelPicker);
      upper.appendChild(modelsField);
      modelMenu = node('div', 'model-picker-menu'); modelMenu.hidden = true; modelMenu.setAttribute('role', 'listbox'); modelMenu.setAttribute('aria-label', '可用模型'); dialog.appendChild(modelMenu);
      closeModelMenu = (restoreFocus = false) => {
        modelMenu.hidden = true; modelTrigger.setAttribute('aria-expanded', 'false'); modelChevron.className = 'model-picker-chevron';
        if (restoreFocus) modelTrigger.focus();
      };
      function renderModelPicker() {
        const current = session.draft?.model || null;
        selectedName.textContent = current ? session.snapshot.models?.find((model) => model.provider === current.provider && model.id === current.id)?.name || current.id : '未选择模型';
        modelTrigger.disabled = session.pending || !session.snapshot.models;
        if (!session.snapshot.models) return;
        modelTrigger.setAttribute('aria-expanded', String(!modelMenu.hidden));
        modelChevron.className = `model-picker-chevron${modelMenu.hidden ? '' : ' is-open'}`;
        const groups = modelOptions(session.snapshot.models).map((group) => ({ ...group, options: [...group.models] }));
        if (current && !groups.some((group) => group.options.some((option) => option.value === JSON.stringify([current.provider, current.id])))) {
          let group = groups.find((entry) => entry.provider === current.provider);
          if (!group) { group = { provider: current.provider, label: providerLabel(current.provider), options: [] }; groups.push(group); }
          group.options.unshift({ value: JSON.stringify([current.provider, current.id]), label: `${current.id}（当前不可用）`, disabled: true });
        }
        modelMenu.replaceChildren();
        if (!groups.length) modelMenu.appendChild(node('div', 'model-picker-empty', '当前没有可用模型'));
        for (const group of groups) {
          const section = node('section', 'model-provider-group'); section.setAttribute('role', 'group'); section.setAttribute('aria-label', group.label);
          const heading = node('div', 'model-provider-heading', group.label);
          section.appendChild(heading);
          for (const option of group.options) {
            const button = node('button', `model-picker-option${option.disabled ? ' is-unavailable' : ''}`, option.label);
            button.setAttribute('type', 'button'); button.setAttribute('role', 'option'); button.setAttribute('data-value', option.value); button.setAttribute('aria-selected', String(option.value === (current ? JSON.stringify([current.provider, current.id]) : '')));
            if (option.disabled) button.disabled = true;
            button.addEventListener('click', () => {
              if (!alive || session.disposed || session.pending || button.disabled) return;
              const model = session.snapshot.models.find((entry) => JSON.stringify([entry.provider, entry.id]) === option.value);
              if (!model) return;
              closeModelMenu();
              session.draft.model = { provider: model.provider, id: model.id };
              const nextLevels = orderedThinkingLevels(model);
              if (session.draft.thinkingLevel && !nextLevels.includes(session.draft.thinkingLevel)) {
                session.draft.thinkingLevel = null;
              }
              session.saveStatus = 'idle';
              update();
              modelTrigger.focus();
            });
            section.appendChild(button);
          }
          modelMenu.appendChild(section);
        }
      }
      modelTrigger.addEventListener('click', () => {
        if (session.pending) return;
        if (modelMenu.hidden) { closeThinkingMenu(); renderModelPicker(); modelMenu.hidden = false; modelTrigger.setAttribute('aria-expanded', 'true'); modelChevron.className = 'model-picker-chevron is-open'; placePopupMenu(modelTrigger, modelMenu, 180); }
        else closeModelMenu();
      });
      modelTrigger.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' && modelMenu.hidden) {
          event.preventDefault(); modelTrigger.click();
          [...modelMenu.querySelectorAll('[role="option"]')].find((option) => !option.disabled)?.focus();
        }
      });
      modelMenu.addEventListener('keydown', (event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const options = [...modelMenu.querySelectorAll('[role="option"]')].filter((option) => !option.disabled);
        if (!options.length) return;
        event.preventDefault(); const index = options.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        options[next].focus();
      });
      modelMenu.addEventListener('click', (event) => event.stopPropagation());

      const thinkingField = node('div', 'editor-field thinking-field'); thinkingField.appendChild(node('span', 'field-label', '思考强度'));
      const thinkingPicker = node('div', 'thinking-picker');
      const thinkingTrigger = node('button', 'thinking-picker-trigger'); thinkingTrigger.setAttribute('type', 'button'); thinkingTrigger.setAttribute('aria-label', '思考强度'); thinkingTrigger.setAttribute('aria-haspopup', 'listbox'); thinkingTrigger.setAttribute('aria-expanded', 'false');
      const thinkingValue = node('span', 'thinking-picker-name');
      const thinkingChevron = node('span', 'thinking-picker-chevron'); thinkingChevron.setAttribute('aria-hidden', 'true');
      thinkingTrigger.append(thinkingValue, thinkingChevron); thinkingPicker.appendChild(thinkingTrigger); thinkingField.appendChild(thinkingPicker);
      upper.appendChild(thinkingField);
      thinkingMenu = node('div', 'thinking-picker-menu'); thinkingMenu.hidden = true; thinkingMenu.setAttribute('role', 'listbox'); thinkingMenu.setAttribute('aria-label', '思考强度'); dialog.appendChild(thinkingMenu);
      closeThinkingMenu = (restoreFocus = false) => {
        thinkingMenu.hidden = true; thinkingTrigger.setAttribute('aria-expanded', 'false'); thinkingChevron.className = 'thinking-picker-chevron';
        if (restoreFocus) thinkingTrigger.focus();
      };
      function renderThinkingPicker() {
        const currentModel = session.draft?.model || null;
        const matched = currentModel ? session.snapshot.models?.find((entry) => entry.provider === currentModel.provider && entry.id === currentModel.id) : null;
        const currentLevel = session.draft?.thinkingLevel || null;
        const options = session.snapshot.models ? thinkingLevelOptions(session.snapshot.models, currentModel, currentLevel) : [];
        const unsupported = matched?.reasoning === false && !currentLevel;
        const noChoices = options.length <= 1;
        thinkingValue.textContent = unsupported ? '不支持思考' : thinkingLevelLabel(currentLevel, matched);
        thinkingTrigger.disabled = session.pending || unsupported || noChoices;
        if (thinkingTrigger.disabled && !thinkingMenu.hidden) closeThinkingMenu();
        thinkingTrigger.setAttribute('aria-expanded', String(!thinkingMenu.hidden));
        thinkingChevron.className = `thinking-picker-chevron${thinkingMenu.hidden ? '' : ' is-open'}`;
        thinkingMenu.replaceChildren();
        for (const option of options) {
          const button = node('button', `thinking-picker-option${option.disabled ? ' is-unavailable' : ''}`, option.label);
          button.setAttribute('type', 'button'); button.setAttribute('role', 'option'); button.setAttribute('data-value', option.value);
          button.setAttribute('aria-selected', String(option.value === (currentLevel || '')));
          if (option.disabled) button.disabled = true;
          button.addEventListener('click', () => {
            if (!alive || session.disposed || session.pending || button.disabled) return;
            closeThinkingMenu(); fieldChange('thinkingLevel', option.value || null); thinkingTrigger.focus();
          });
          thinkingMenu.appendChild(button);
        }
      }
      thinkingTrigger.addEventListener('click', () => {
        if (session.pending) return;
        if (thinkingMenu.hidden) { closeModelMenu(); renderThinkingPicker(); thinkingMenu.hidden = false; thinkingTrigger.setAttribute('aria-expanded', 'true'); thinkingChevron.className = 'thinking-picker-chevron is-open'; placePopupMenu(thinkingTrigger, thinkingMenu, 220); }
        else closeThinkingMenu();
      });
      thinkingTrigger.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' && thinkingMenu.hidden) {
          event.preventDefault(); thinkingTrigger.click();
          [...thinkingMenu.querySelectorAll('[role="option"]')].find((option) => !option.disabled)?.focus();
        }
      });
      thinkingMenu.addEventListener('keydown', (event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const options = [...thinkingMenu.querySelectorAll('[role="option"]')].filter((option) => !option.disabled);
        if (!options.length) return;
        event.preventDefault(); const index = options.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        options[next].focus();
      });
      thinkingMenu.addEventListener('click', (event) => event.stopPropagation());

      dialog.addEventListener('click', (event) => {
        if (!modelPicker.contains(event.target) && !modelMenu.contains(event.target)) closeModelMenu();
        if (!thinkingPicker.contains(event.target) && !thinkingMenu.contains(event.target)) closeThinkingMenu();
      });
      session.updates.push(renderModelPicker, renderThinkingPicker);
      renderModelPicker(); renderThinkingPicker();
      inputField(upper, 'name', worker ? '显示名' : '名字', 'TextInput', { autoFocus: true, placeholder: worker ? '自己看的名字' : undefined });
      inputField(upper, 'latinName', worker ? '罗马名' : '罗马字名', 'TextInput', worker ? { placeholder: '团队称呼，如 Iris' } : {});
      if (worker) inputField(upper, 'cost', '每次运行点数', 'TextInput', { type: 'number', min: 1, step: 1 });
      content.appendChild(node('hr', 'editor-divider'));
      const personaStack = node('div', 'editor-persona');
      content.appendChild(personaStack);
      if (worker) {
        inputField(personaStack, 'description', '给团队的简介 · 英文', 'TextArea', { rows: 2 });
        inputField(personaStack, 'identity', '身份简介 · 英文', 'TextArea', { rows: 3 });
        inputField(personaStack, 'agentsMd', '个人规范 · 英文', 'TextArea', { rows: 5 });
        const shared = node('details', 'worker-standards');
        shared.append(node('summary', '', '自动附加的共用规范'), node('p', '', snapshot.writing), node('p', '', snapshot.standards));
        personaStack.appendChild(shared);
        if (editor.copy) {
          const host = node('div', 'worker-copy');
          footer.insertBefore(host, saveRow);
          const copyProps = () => ({
            variant: 'secondary', children: '复制为新研究员',
            disabled: session.pending || session.uploading || isDirty(session.draft, snapshot),
            onClick: () => { finish(false); editor.copy(); },
          });
          const copy = mount(host, 'Button', copyProps());
          session.updates.push(() => copy.update(copyProps()));
        }
      } else {
        const syncBar = node('div', 'prompt-sync-bar');
        syncBar.hidden = true;
        const syncText = node('span', 'prompt-sync-text');
        const syncActionHost = node('div', 'prompt-sync-action');
        syncBar.append(syncText, syncActionHost);
        personaStack.appendChild(syncBar);
        function applyTemplatePrompts() {
          const tpl = session.snapshot?.templatePrompts;
          if (!alive || session.disposed || session.pending || !tpl) return;
          session.draft.identity = tpl.identity;
          session.draft.agentsMd = tpl.agentsMd;
          session.saveStatus = 'idle';
          showMessage('已载入当前版本默认提示词，点击「保存」即可写入。');
          update();
        }
        const syncButtonProps = () => ({
          size: 'sm',
          variant: 'secondary',
          children: '载入默认模板',
          disabled: session.pending || session.blocked,
          onClick: applyTemplatePrompts,
        });
        const syncButton = mount(syncActionHost, 'Button', syncButtonProps());
        function renderPromptSyncBar() {
          const tpl = session.snapshot?.templatePrompts;
          const differs = Boolean(tpl && typeof tpl.identity === 'string' && typeof tpl.agentsMd === 'string'
            && (session.draft.identity.trim() !== tpl.identity.trim() || session.draft.agentsMd.trim() !== tpl.agentsMd.trim()));
          syncBar.hidden = !differs;
          if (!differs) return;
          const outdatedBuiltin = session.snapshot.promptSyncStatus === 'outdated-builtin'
            && session.draft.identity === session.snapshot.identity
            && session.draft.agentsMd === session.snapshot.agentsMd;
          syncText.textContent = outdatedBuiltin
            ? '检测到新版内置提示词（启动项目时会自动更新，也可点此立即载入）。'
            : '当前提示词与安装包默认模板不同，可恢复为当前版本默认模板（保留模型与思考强度）。';
          syncButton.update(syncButtonProps());
        }
        session.updates.push(renderPromptSyncBar);
        inputField(personaStack, 'identity', '身份简介', 'TextArea', { rows: 4 });
        inputField(personaStack, 'agentsMd', 'AGENTS.md', 'TextArea', { rows: 9 });
      }
      const saveHost = node('div'); saveRow.appendChild(saveHost); saveRow.hidden = false;
      const canSave = () => !session.pending && !session.uploading && !session.blocked && session.draft.model
        && (session.snapshot.isPreset || isDirty(session.draft, session.snapshot));
      const saveProps = () => ({
        status: session.saveStatus, labels: { idle: '保存', saving: '正在保存…', saved: '已保存' },
        disabled: !canSave(), onClick: () => void save(),
        onSavedFeedbackEnd: () => {
          if (!session.disposed && session.saveStatus === 'saved') { session.saveStatus = 'idle'; update(); }
        },
      });
      const saveButton = mount(saveHost, 'SaveButton', saveProps());
      session.updates.push(() => saveButton.update(saveProps()));
      async function save() {
        if (!alive || session.disposed || !canSave()) return;
        closeModelMenu(); closeThinkingMenu();
        session.pending = true; session.saveStatus = 'saving'; confirmation.hidden = true; showMessage('正在保存…'); update();
        try {
          const next = await editor.save(session.draft, session.snapshot, session);
          if (session.disposed || !alive) return;
          if (worker) { finish(); return; }
          session.snapshot = next; session.draft = draftFrom(next); session.saveStatus = 'saved';
          editorTitle.textContent = next.name; editorId.textContent = next.agentId || next.id;
          dialog.setAttribute('aria-label', `编辑${next.name}`);
          updateAvatar(); showMessage('已保存');
        } catch (error) {
          if (session.disposed || !alive) return;
          session.saveStatus = 'idle';
          const detail = error.detail || error;
          session.blocked = (editor.editableErrors ? !editor.editableErrors.has(detail.code)
            : ['CONFLICT', 'PARTIAL_SAVE', 'SAVE_NOT_CONFIRMED', 'AMBIGUOUS_INSTANCE', 'VERSION_UNAVAILABLE'].includes(detail.code))
            || (Array.isArray(detail.applied) && detail.applied.length > 0);
          showMessage(saveErrorMessage(detail), true);
        } finally { session.pending = false; update(); }
      }
      content.hidden = false; showMessage(editor.notice ?? ''); update();
    } catch (error) { if (!session.disposed && alive) showMessage(error.message || '暂时无法读取编辑资料', true); }
  }

  const ready = loadPanel();
  return { ready, destroy() {
    if (!alive) return;
    alive = false;
    for (const [timer, resolve] of retries) { win.clearTimeout(timer); resolve(); }
    retries.clear();
    editorSession?.finish(false); workers.destroy();
    for (const controller of controllers) controller.abort(); controllers.clear();
    for (const handle of handles) handle.destroy(); handles.clear();
    shell.remove();
  } };
}
