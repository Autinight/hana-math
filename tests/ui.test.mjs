import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { mountResearchers } from '../packages/hana-math/ui/assets/researchers.mjs';
import { defaultSelection, editorPath, draftFrom, isDirty, savePayload, modelOptions, saveErrorMessage, compressAvatar } from '../packages/hana-math/ui/assets/math-view.mjs';

const uiSource = fs.readFileSync(new URL('../packages/hana-math/ui/assets/math-view.mjs', import.meta.url), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));
const turn = () => new Promise(setImmediate);
const response = (body, ok = true) => ({ ok, json: async () => clone(body) });
const panel = () => ({
  roles: { state: 'ready', items: ['main', 'refiner', 'worker', 'verifier', 'explorer'].map((id) => ({ id, name: id, avatarUrl: '/fixtures/role.png', avatarSource: 'app-reference', agentId: `saved-${id}` })) },
});
const editor = (id = 'main', isPreset = false) => ({
  kind: 'role', id, agentId: isPreset ? null : `saved-${id}`, name: id, latinName: 'Original', model: { provider: 'openai-codex', id: 'model-a' },
  identity: '身份草稿原文', agentsMd: '职责草稿原文', avatarUrl: '/fixtures/role.png', avatarSource: 'app-reference', revision: 'r1', isPreset,
  models: [{ provider: 'openai-codex', id: 'model-a', name: 'GPT-6.1 Sol' }, { provider: 'deepseek', id: 'model-b', name: 'DeepSeek Flash' }],
});
const texPanel = (configuredPath = null) => ({ configuredPath, resolvedPath: configuredPath || '/fixture/auto/pdflatex', mode: configuredPath ? 'custom' : 'auto', available: true });
const researcher = { displayName: '同名', romanName: 'Iris', profileId: 'original', revision: 1, cost: 1,
  model: { provider: 'previous', id: 'offline' }, thinkingLevel: 'high', description: 'Research', identity: 'I', instructions: 'Prove' };

// A DOM/control wiring fixture, not a browser screenshot or host acceptance.
// Real app-ui exports are imported above; only this harness replaces rendering.
function environment(poolRequest = () => response({ ok: true, people: [], models: [], projects: [] })) {
  const mounted = [];
  const listenerMap = new Map();
  const document = {
    activeElement: null,
    addEventListener(type, fn) { if (!listenerMap.has(type)) listenerMap.set(type, new Set()); listenerMap.get(type).add(fn); },
    removeEventListener(type, fn) { listenerMap.get(type)?.delete(fn); },
    dispatch(type, event = {}) { event.type = type; event.preventDefault ||= () => { event.defaultPrevented = true; }; for (const fn of [...listenerMap.get(type) || []]) fn(event); return event; },
    listenerCount: () => [...listenerMap.values()].reduce((sum, set) => sum + set.size, 0),
  };
  function matches(element, selector) {
    if (selector.startsWith('.')) return element.className.split(/\s+/).includes(selector.slice(1));
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (attr) return attr[2] === undefined ? element.attrs.has(attr[1]) : element.getAttribute(attr[1]) === attr[2];
    return element.tagName === selector.toUpperCase();
  }
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.ownerDocument = document; this.children = []; this.attrs = new Map(); this.dataset = {}; this.listeners = new Map(); this.className = ''; this.disabled = false; this._text = ''; this._tabIndex = ['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT'].includes(this.tagName) ? 0 : -1;
      this.style = { setProperty() {} };
      this.classList = { toggle: (name, enabled) => { const set = new Set(this.className.split(/\s+/).filter(Boolean)); if (enabled) set.add(name); else set.delete(name); this.className = [...set].join(' '); } };
    }
    get hidden() { return this.attrs.has('hidden'); } set hidden(value) { if (value) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }
    get tabIndex() { return this._tabIndex; } set tabIndex(value) { this._tabIndex = value; this.attrs.set('tabindex', String(value)); }
    get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
    set textContent(value) { this._text = String(value); this.replaceChildren(); }
    setAttribute(key, value) { this.attrs.set(key, String(value)); if (key === 'open') this.open = true; }
    getAttribute(key) { return this.attrs.get(key) ?? null; }
    append(...elements) { for (const element of elements) this.appendChild(element); }
    get localName() { return this.tagName.toLowerCase(); }
    get valueAsNumber() { return Number(this.value); }
    insertBefore(element, before) {
      if (!before) return this.appendChild(element);
      element.parentElement = this; this.children.splice(this.children.indexOf(before), 0, element); return element;
    }
    appendChild(element) { element.remove(); element.parentElement = this; this.children.push(element); return element; }
    replaceChildren(...elements) { for (const child of this.children) child.parentElement = null; this.children = []; for (const element of elements) this.appendChild(element); }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((child) => child !== this); this.parentElement = null; }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); }
    emit(type, extra = {}) { const event = { target: this, ...extra, preventDefault() { this.defaultPrevented = true; } }; for (const fn of [...this.listeners.get(type) || []]) fn(event); return event; }
    click() { if (!this.disabled) { this.focus(); this.emit('click'); } }
    focus() { document.activeElement = this; document.dispatch('focusin', { target: this }); }
    contains(element) { return this === element || this.children.some((child) => child.contains(element)); }
    closest(selector) { for (let element = this; element; element = element.parentElement) if (matches(element, selector)) return element; return null; }
    querySelectorAll(selectors) { const result = []; const parts = selectors.split(',').map((part) => part.trim()); const visit = (parent) => { for (const child of parent.children) { if (parts.some((part) => matches(child, part))) result.push(child); visit(child); } }; visit(this); return result; }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    showModal() { this.open = true; this.setAttribute('open', ''); }
    close() { this.open = false; this.attrs.delete('open'); this.emit('close'); }
  }
  const revoked = []; const canvases = [];
  document.defaultView = {
    requestAnimationFrame: (fn) => queueMicrotask(fn), getComputedStyle: (element) => ({ display: element.closest('[hidden]') ? 'none' : 'block', visibility: 'visible' }),
    setTimeout, clearTimeout,
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL: (url) => revoked.push(url) },
    Image: class { naturalWidth = 1024; naturalHeight = 512; set src(value) { queueMicrotask(() => this.onload?.()); } },
  };
  document.createElement = (tag) => {
    const element = new Element(tag);
    if (tag === 'canvas') { element.getContext = () => ({ drawImage() {} }); element.toDataURL = () => 'data:image/png;base64,ZmFrZQ=='; canvases.push(element); }
    return element;
  };
  document.body = document.createElement('body');
  const root = document.createElement('main'); document.body.appendChild(root);
  const appUi = (type, props) => ({ type, props });
  function mountAppUi(host, type, initial) {
    const optedIn = (element) => {
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) if (ancestor.attrs.has('data-hana-app-ui')) return true;
      return false;
    };
    assert.ok(optedIn(host), `Official ${type} mount requires a connected data-hana-app-ui ancestor`);
    const tag = type === 'TextInput' ? 'input' : type === 'TextArea' ? 'textarea' : type === 'Select' || type === 'Inline' ? 'div' : 'button';
    const element = document.createElement(tag); host.appendChild(element);
    const nested = [];
    const handle = { type, element: host, node: element, props: initial, destroyed: false,
      update(props) {
        this.props = props; element.disabled = Boolean(props.disabled); element.value = props.value;
        if (type === 'Button') element.textContent = props.children;
        if (type === 'SaveButton') element.textContent = props.labels[props.status];
        if (props['aria-label']) element.setAttribute('aria-label', props['aria-label']);
        if (type === 'Select') { element.setAttribute('role', 'combobox'); element.setAttribute('aria-expanded', 'false'); element.tabIndex = props.disabled ? -1 : 0; }
      }, destroy() { this.destroyed = true; for (const child of nested) child.destroy(); element.remove(); },
    };
    element.addEventListener('click', () => handle.props.onClick?.());
    element.addEventListener('change', (event) => handle.props.onChange?.(event));
    handle.update(initial);
    if (type === 'Inline') for (const child of initial.children) nested.push(mountAppUi(element, child.type, child.props));
    mounted.push(handle); return handle;
  }
  const context = { __controls: { appUi, mountAppUi }, mountResearchers, AbortController, queueMicrotask };
  const source = uiSource.replace("import { mountResearchers } from './researchers.mjs';", '')
    .replace("import { appUi, mountAppUi } from './app-ui.js';", 'const { appUi, mountAppUi } = __controls;').replace(/^export /gm, '') + '\nglobalThis.mount = mountMathPanel;';
  vm.runInNewContext(source, context, { filename: 'math-view.mjs' });
  const control = (type, label) => mounted.findLast((handle) => !handle.destroyed && handle.type === type && (!label || handle.props['aria-label'] === label || handle.props.ariaLabel === label || handle.props.children === label));
  const mount = (root, { request }) => context.mount(root, {
    request: (path, init) => (path === '/settings/researchers' ? poolRequest : request)(path, init),
  });
  return { root, document, mount, mounted, control, revoked, canvases };
}
async function setup(handler, payload = panel()) {
  const f = environment(); const calls = [];
  f.view = f.mount(f.root, { request: async (path, init) => { calls.push({ path, init }); return path === '/panel' ? response(payload) : handler(path, init); } });
  f.calls = calls; await f.view.ready; return f;
}
function edit(f) { f.control('Button', '编辑子代理').node.click(); }
function change(f, label, value) { const handle = f.control('TextInput', label) || f.control('TextArea', label); handle.props.onChange({ target: { value } }); }
function selectModel(f, provider, id) {
  f.root.querySelector('.model-picker-trigger').click();
  const value = JSON.stringify([provider, id]);
  const option = f.root.querySelectorAll('.model-picker-option').find((item) => item.getAttribute('data-value') === value);
  assert.ok(option && !option.disabled, `available model option ${value}`); option.click();
}

test('Math keeps Worker out of the four research roles and the empty private pool while retaining the legacy editor', async () => {
  const payload = {
    ...panel(), tex: texPanel(),
    assistants: { state: 'ready', items: [{ id: 'legacy-public', name: '旧版普通助手', isPrimary: true, avatarUrl: '/fixtures/legacy-public.png' }] },
  };
  const f = await setup((path) => response({ ok: true, editor: editor(path.split('/').at(-1)) }), payload);
  const shell = f.root.querySelector('.math-panel');
  assert.deepEqual(shell.children.map((element) => [element.tagName, element.getAttribute('aria-label')]), [
    ['H1', null], ['FIELDSET', '子代理 Agent'], ['FIELDSET', '研究员 Worker'], ['SECTION', 'LaTeX 编译'],
  ]);
  assert.equal(shell.children[0].textContent, 'Math');
  assert.equal(f.root.querySelector('.assistant-group'), null);
  assert.equal(f.root.querySelector('[aria-label="编辑助手"]'), null);
  assert.doesNotMatch(f.root.textContent, /旧版普通助手/);
  assert.equal(f.root.querySelector('.tex-group').hidden, false);
  const buttons = f.root.querySelectorAll('.avatar-button');
  const ids = ['main', 'refiner', 'verifier', 'explorer'];
  assert.deepEqual(buttons.map((button) => button.dataset.memberId), ids);
  for (const button of buttons) {
    button.click(); edit(f); await turn();
    assert.equal(f.control('TextInput', '名字').props.value, button.dataset.memberId);
    assert.ok(f.control('SaveButton'));
    f.document.dispatch('keydown', { key: 'Escape' }); await turn();
    assert.equal(f.root.querySelector('dialog'), null);
  }
  assert.equal(f.root.querySelector('.worker-member'), null);
  assert.ok(f.root.querySelector('.worker-add'));
  f.root.querySelector('.worker-legacy').click(); await turn();
  assert.equal(f.control('TextInput', '名字').props.value, 'worker');
  assert.deepEqual(f.calls.map(({ path, init }) => [init.method, path]), [['GET', '/panel'], ...[...ids, 'worker'].map((id) => ['GET', `/editor/role/${id}`])]);
  f.view.destroy();
});

test('TeX path and compile test send the edited path to their distinct settings routes', async () => {
  const configuredPath = '/fixture/custom/pdflatex', testPath = '/fixture/test/pdftex';
  const f = await setup((path) => path === '/settings/tex' ? response({ ok: true, tex: texPanel(configuredPath) })
    : response({ ok: true, result: { ok: true, pdfBytes: 140, resolvedPath: testPath } }), { ...panel(), tex: texPanel() });
  const input = f.root.querySelector('.tex-input');
  const status = f.root.querySelector('.tex-status');
  assert.equal(input.value, '');
  assert.match(status.textContent, /自动探测可用/);
  input.value = ` ${configuredPath} `;
  f.control('Button', '保存路径').node.click(); await turn();
  assert.equal(input.value, configuredPath);
  assert.match(status.textContent, /自定义路径可用/);
  input.value = ` ${testPath} `;
  f.control('Button', '测试编译').node.click(); await turn();
  assert.match(status.textContent, /测试编译通过（140 字节 PDF）/);
  assert.ok(status.textContent.includes(testPath));
  assert.deepEqual(f.calls.slice(1).map(({ path, init }) => [init.method, path, JSON.parse(init.body)]), [
    ['POST', '/settings/tex', { compilerPath: configuredPath }],
    ['POST', '/settings/tex/test', { compilerPath: testPath }],
  ]);
  f.view.destroy();
});

test('unconfirmed explorer displays unavailable, not fresh preset, while healthy role editors remain accessible', async () => {
  const payload = panel();
  Object.assign(payload.roles.items.find(({ id }) => id === 'explorer'), { name: 'math explorer', agentId: null, state: 'unavailable', errorCode: 'EXPLORER_CREATION_UNCONFIRMED', avatarUrl: '/fixtures/preset.png' });
  const f = await setup(() => response({ ok: true, editor: editor('verifier') }), payload);
  const group = f.root.querySelector('.role-group'), buttons = group.querySelectorAll('.avatar-button');
  assert.equal(buttons.length, 4);
  const unavailable = buttons.find(button => button.dataset.memberId === 'explorer');
  assert.match(unavailable.getAttribute('aria-label'), /暂不可用，初始化或配置未确认/);
  assert.doesNotMatch(unavailable.getAttribute('aria-label'), /角色预设/);
  assert.ok(group.querySelectorAll('.member-name').some(name => name.textContent === 'math explorer（暂不可用）'));
  buttons.find(button => button.dataset.memberId === 'verifier').click(); edit(f); await turn();
  assert.equal(f.calls.at(-1).path, '/editor/role/verifier'); assert.ok(f.root.querySelector('dialog'));
  assert.equal(f.calls.some(call => call.init.method === 'POST'), false); f.view.destroy();
});

test('default role selection is local: main preferred when present; explicit choices persist', () => {
  const items = panel().roles.items.slice().reverse();
  assert.equal(defaultSelection(items), 'main');
  assert.equal(defaultSelection(items, 'worker'), 'worker');
  assert.equal(defaultSelection(items.slice(0, 1), 'main'), 'explorer');
  assert.equal(defaultSelection([]), null);
});

test('editor paths, allowlisted save payload, dirty checks and model options come only from server data', () => {
  const snapshot = editor(); const draft = draftFrom(snapshot);
  assert.equal(editorPath('id/with spaces'), '/editor/role/id%2Fwith%20spaces');
  assert.throws(() => editorPath(), /无效的编辑对象/);
  assert.equal(isDirty(draft, snapshot), false);
  assert.equal(isDirty(draft, { ...snapshot, model: { id: snapshot.model.id, provider: snapshot.model.provider } }), false, 'property order is not a model change');
  draft.name = '修改名字';
  assert.equal(isDirty(draft, snapshot), true);
  draft.avatarDataUrl = 'data:image/png;base64,eA=='; draft.credentials = 'NOT_A_REAL_SECRET';
  assert.deepEqual(Object.keys(savePayload(draft, snapshot)).sort(), ['revision', 'name', 'latinName', 'model', 'thinkingLevel', 'identity', 'agentsMd', 'avatarDataUrl'].sort());
  assert.equal(savePayload(draft, snapshot).revision, 'r1');
  assert.equal(snapshot.name, 'main');
  const groups = modelOptions(snapshot.models);
  assert.deepEqual(groups.map(({ provider, label }) => [provider, label]), [['openai-codex', 'OpenAI Codex (OAuth)'], ['deepseek', 'DeepSeek']]);
  assert.deepEqual(groups.flatMap((group) => group.models).map((option) => [JSON.parse(option.value), option.label]), [[['openai-codex', 'model-a'], 'GPT-6.1 Sol'], [['deepseek', 'model-b'], 'DeepSeek Flash']]);
  assert.ok(groups.every((group) => group.models.every((option) => !option.label.includes(group.provider))));
  assert.deepEqual(modelOptions([]), []);
});

test('partial and conflicting saves disclose field results and never claim complete success', () => {
  const partial = saveErrorMessage({ code: 'PARTIAL_SAVE', message: '一项写入失败', applied: ['name', 'model', 'instance', 'binding'] });
  assert.match(partial, /已保存：名字、模型、私有 Agent 实例、角色绑定/); assert.match(partial, /其余字段未确认/); assert.match(partial, /全部草稿已保留/);
  assert.match(saveErrorMessage({ code: 'PARTIAL_SAVE' }), /未提供字段清单/);
  assert.match(saveErrorMessage({ code: 'CONFLICT' }), /未自动覆盖/);
});

test('stacked role images select without requests; arrow keys work and failed images use a silhouette', async () => {
  const f = await setup(() => { throw new Error('Unexpected editor request'); });
  assert.equal(f.calls.length, 1); assert.equal(f.root.querySelectorAll('img').length, 4);
  const roles = f.root.querySelector('.role-group').querySelectorAll('.avatar-button');
  assert.equal(roles[0].getAttribute('aria-pressed'), 'true');
  roles[1].click(); assert.equal(roles[1].getAttribute('aria-pressed'), 'true');
  roles[1].emit('keydown', { key: 'ArrowRight' });
  assert.equal(f.document.activeElement, roles[2]);
  assert.equal(roles[2].getAttribute('aria-pressed'), 'true'); assert.equal(f.calls.length, 1);
  const image = roles[0].querySelector('img'); image.emit('error');
  assert.match(image.src, /^data:image\/svg\+xml/);
  assert.match(f.root.textContent, /头像图片不可用/);
  f.view.destroy(); f.view.destroy(); assert.equal(f.document.listenerCount(), 0);
  assert.ok(f.mounted.every((handle) => handle.destroyed));
});

test('GET opens preset editor without creation; only explicit save posts and pending prevents duplicate/close', async () => {
  let resolveSave;
  const payload = panel(); payload.roles.items[0].agentId = null;
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: editor('main', true) }) : new Promise((resolve) => { resolveSave = resolve; }), payload);
  edit(f); await turn();
  assert.deepEqual(f.calls.map(({ path, init }) => [init.method, path]), [['GET', '/panel'], ['GET', '/editor/role/main']]);
  assert.equal(f.root.querySelector('.preset-note'), null);
  assert.equal(f.root.querySelector('.field-hint'), null);
  const save = f.control('SaveButton'); assert.equal(save.props.disabled, false);
  save.props.onClick(); save.props.onClick(); await turn();
  assert.deepEqual(f.calls.filter(({ init }) => init.method === 'POST').map(({ path }) => path), ['/editor/role/main']);
  assert.equal(f.control('Button', '关闭').props.disabled, true);
  f.document.dispatch('keydown', { key: 'Escape' }); assert.ok(f.root.querySelector('dialog'));
  assert.equal(f.control('TextInput', '名字').props.disabled, true);
  const next = { ...editor(), revision: 'r2', agentId: 'private-fixture', model: { provider: 'new-directory', id: 'new' }, models: [{ provider: 'new-directory', id: 'new', name: '新目录条目' }] };
  resolveSave(response({ ok: true, editor: next })); await turn();
  assert.equal(save.props.status, 'saved'); assert.match(f.root.querySelector('.editor-id').textContent, /private-fixture/);
  assert.match(f.root.querySelector('.model-picker-trigger').textContent, /新目录条目/);
  assert.equal(f.root.querySelector('.preset-note'), null);
  const editButton = f.root.querySelector('.role-group').querySelector('.edit-action').querySelector('button');
  f.control('Button', '关闭').node.click(); await turn();
  assert.equal(f.root.querySelector('dialog'), null); assert.equal(f.document.activeElement, editButton);
  f.view.destroy();
});

test('model-picker Escape closes only the menu, restores trigger focus, then exits the editor on the next Escape', async () => {
  const snapshot = { ...editor(), model: { provider: 'removed-provider', id: 'retired-model' } };
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: snapshot }) : response({ ok: true, editor: snapshot }));
  edit(f); await turn();
  const trigger = f.root.querySelector('.model-picker-trigger');
  trigger.emit('keydown', { key: 'ArrowDown' });
  const menu = f.root.querySelector('.model-picker-menu');
  const options = menu.querySelectorAll('[role="option"]');
  const unavailable = options.find((option) => option.getAttribute('data-value') === JSON.stringify(['removed-provider', 'retired-model']));
  assert.ok(unavailable?.disabled, 'unavailable current model is disabled');
  assert.equal(f.document.activeElement, options.find((option) => !option.disabled), 'ArrowDown focuses the first enabled model');
  assert.equal(menu.hidden, false);
  const escape = f.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(menu.hidden, true);
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(f.document.activeElement, trigger);
  assert.ok(f.root.querySelector('dialog'), 'first Escape leaves editor open');
  f.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(f.root.querySelector('dialog'), null, 'second Escape exits the editor');
  f.view.destroy();
});

test('native dialog cancel closes an expanded model menu first and returns focus to its trigger', async () => {
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: editor() }) : response({ ok: true, editor: editor() }));
  edit(f); await turn();
  const dialog = f.root.querySelector('dialog'); const trigger = dialog.querySelector('.model-picker-trigger');
  trigger.click(); const menu = dialog.querySelector('.model-picker-menu');
  assert.equal(menu.hidden, false);
  const cancel = dialog.emit('cancel');
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(menu.hidden, true); assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(f.document.activeElement, trigger);
  assert.ok(f.root.querySelector('dialog'), 'cancel while menu is open does not close the editor');
  f.view.destroy();
});

test('pending save closes model menu and ignores stale option clicks until completion and after destroy', async () => {
  let resolveSave;
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: editor() }) : new Promise((resolve) => { resolveSave = resolve; }));
  edit(f); await turn();
  const trigger = f.root.querySelector('.model-picker-trigger'); trigger.click();
  const option = f.root.querySelectorAll('.model-picker-option').find((entry) => entry.getAttribute('data-value') === JSON.stringify(['deepseek', 'model-b']));
  assert.ok(option);
  change(f, '名字', '保存期间不允许切换');
  f.control('SaveButton').props.onClick(); await turn();
  const post = f.calls.find(({ init }) => init.method === 'POST');
  assert.equal(f.root.querySelector('.model-picker-menu').hidden, true);
  assert.equal(trigger.disabled, true);
  option.click();
  assert.deepEqual(JSON.parse(post.init.body).model, { provider: 'openai-codex', id: 'model-a' });
  resolveSave(response({ ok: true, editor: { ...editor(), name: '保存期间不允许切换', revision: 'r2' } })); await turn();
  assert.equal(trigger.textContent.includes('GPT-6.1 Sol'), true);
  f.view.destroy();
  option.click();
  assert.equal(f.calls.filter(({ init }) => init.method === 'POST').length, 1);
});

test('failed save preserves all text/model drafts; unsaved close uses inline decisions and focus is trapped', async () => {
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: editor() }) : response({ ok: false, error: { code: 'SAVE_FAILED', message: '写入失败' } }, false));
  edit(f); await turn();
  change(f, '名字', '草稿名字'); change(f, '罗马字名', 'Draft'); change(f, '身份简介', '草稿简介'); change(f, 'AGENTS.md', '草稿职责');
  selectModel(f, 'deepseek', 'model-b');
  f.control('SaveButton').props.onClick(); await turn();
  assert.equal(f.control('TextInput', '名字').props.value, '草稿名字');
  assert.equal(f.control('TextArea', '身份简介').props.value, '草稿简介');
  assert.equal(f.control('TextArea', 'AGENTS.md').props.value, '草稿职责');
  assert.match(f.root.querySelector('.model-picker-trigger').textContent, /DeepSeek Flash/);
  assert.match(f.root.querySelector('.editor-message').textContent, /写入失败/);
  assert.equal(f.control('SaveButton').props.disabled, false);
  const post = f.calls.find(({ init }) => init.method === 'POST');
  assert.deepEqual(JSON.parse(post.init.body), { revision: 'r1', name: '草稿名字', latinName: 'Draft', identity: '草稿简介', agentsMd: '草稿职责', model: { provider: 'deepseek', id: 'model-b' }, thinkingLevel: null });
  const close = f.control('Button', '关闭'); close.node.focus();
  const tab = f.document.dispatch('keydown', { key: 'Tab' }); assert.equal(tab.defaultPrevented, true); assert.notEqual(f.document.activeElement, close.node);
  f.document.dispatch('keydown', { key: 'Escape' }); await turn();
  assert.equal(f.root.querySelector('.discard-confirmation').hidden, false);
  f.control('Button', '继续编辑').node.click(); assert.equal(f.root.querySelector('.discard-confirmation').hidden, true);
  assert.equal(f.control('TextInput', '名字').props.value, '草稿名字');
  close.node.click(); f.control('Button', '放弃更改').node.click(); await turn();
  assert.equal(f.root.querySelector('dialog'), null); f.view.destroy();
});

for (const code of ['PARTIAL_SAVE', 'CONFLICT']) test(`${code}: drafts and old revision remain; no automatic retry/overwrite`, async () => {
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: editor() }) : response({ ok: false, error: { code, message: '保存未完成', ...(code === 'PARTIAL_SAVE' ? { applied: ['name'] } : {}) } }, false));
  edit(f); await turn(); change(f, '名字', '保留草稿'); change(f, 'AGENTS.md', '未保存职责');
  const save = f.control('SaveButton'); save.props.onClick(); await turn();
  assert.equal(save.props.status, 'idle'); assert.equal(save.props.disabled, true);
  assert.equal(f.control('TextInput', '名字').props.value, '保留草稿');
  assert.equal(f.control('TextArea', 'AGENTS.md').props.value, '未保存职责');
  assert.match(f.root.querySelector('.editor-message').textContent, code === 'PARTIAL_SAVE' ? /已保存：名字/ : /未自动覆盖/);
  save.props.onClick(); await turn();
  assert.equal(f.calls.filter(({ init }) => init.method === 'POST').length, 1);
  assert.equal(JSON.parse(f.calls.at(-1).init.body).revision, 'r1'); f.view.destroy();
});

test('avatar compression accepts only image types, bounds dimensions/data, and always revokes object URLs', async () => {
  const f = environment();
  const data = await compressAvatar({ type: 'image/jpeg', size: 1000 }, f.document);
  assert.match(data, /^data:image\/png;base64,/); assert.equal(f.canvases[0].width, 256); assert.equal(f.canvases[0].height, 128);
  assert.deepEqual(f.revoked, ['blob:fixture']);
  await assert.rejects(compressAvatar({ type: 'image/svg+xml', size: 100 }, f.document), /PNG、JPEG 或 WebP/);
  await assert.rejects(compressAvatar({ type: 'image/png', size: 9 * 1024 * 1024 }, f.document), /8 MB/);
  const create = f.document.createElement;
  f.document.createElement = (tag) => { const element = create(tag); if (tag === 'canvas') element.toDataURL = () => `data:image/png;base64,${'a'.repeat(512 * 1024)}`; return element; };
  await assert.rejects(compressAvatar({ type: 'image/webp', size: 100 }, f.document), /512 KB/);
  assert.equal(f.revoked.length, 2);
});

test('uploaded image is only a draft until save and remains present after a failed save', async () => {
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: editor() }) : response({ ok: false, error: { message: '请稍后重试' } }, false));
  edit(f); await turn();
  const file = f.root.querySelectorAll('input').find((element) => element.type === 'file');
  file.files = [{ type: 'image/png', size: 1000 }]; file.emit('change'); await turn();
  assert.equal(f.calls.filter(({ init }) => init.method === 'POST').length, 0);
  assert.match(f.root.querySelector('.editor-avatar').querySelector('img').src, /^data:image\/png/);
  f.control('SaveButton').props.onClick(); await turn();
  const body = JSON.parse(f.calls.find(({ init }) => init.method === 'POST').init.body);
  assert.match(body.avatarDataUrl, /^data:image\/png;base64,/);
  assert.match(f.root.querySelector('.editor-avatar').querySelector('img').src, /^data:image\/png/);
  f.view.destroy(); assert.equal(f.document.listenerCount(), 0);
});

test('a transient panel registration miss can recover while unknown errors remain visible', async () => {
  for (const miss of [() => new Response('Not Found', { status: 404 }),
    () => Response.json({ error: { code: 'MATH_BOOTSTRAP_PENDING' } }, { status: 503 })]) {
    const timers = [], calls = [];
    const request = (path, init) => {
      const first = !calls.includes(path);
      calls.push(path);
      assert.equal(init.method, 'GET');
      if (first) return miss();
      return response(path === '/panel' ? panel() : { ok: true, people: [researcher], models: [], projects: [] });
    };
    const f = environment(request);
    f.document.defaultView.setTimeout = (callback) => { timers.push(callback); return callback; };
    f.document.defaultView.clearTimeout = (callback) => { timers.splice(timers.indexOf(callback), 1); };
    const view = f.mount(f.root, { request });
    await turn();
    const reads = ['/panel', '/settings/researchers'];
    assert.deepEqual(calls.toSorted(), reads); assert.equal(timers.length, 2);
    timers.splice(0).forEach(retry => retry()); await view.ready;
    assert.deepEqual(calls.toSorted(), [...reads, ...reads].sort());
    assert.equal(f.root.querySelector('.worker-member').textContent, researcher.displayName);
    assert.ok(f.root.querySelector('.worker-add'));
    assert.deepEqual(f.root.querySelectorAll('.member-name').map((node) => node.textContent), ['main', 'refiner', 'verifier', 'explorer']);
    view.destroy();
  }
  for (const miss of [() => Response.json({ error: { code: 'MATH_BOOTSTRAP_UNAVAILABLE' } }, { status: 503 }),
    () => Response.json({ error: { code: 'UNKNOWN' } }, { status: 503 }),
    () => { throw Object.assign(Error('unknown transport failure'), { status: 404 }); },
    () => Response.json({ roles: { state: 'ready' } })]) {
    const f = environment(); let calls = 0;
    f.document.defaultView.setTimeout = () => assert.fail('unknown or closed route must not retry');
    const view = f.mount(f.root, { request: async () => { calls++; return miss(); } });
    await view.ready; assert.equal(calls, 1);
    assert.match(f.root.textContent, /暂时无法读取角色预设/); assert.doesNotMatch(f.root.textContent, /暂无可显示的角色预设/);
    view.destroy();
  }
});

test('panel registration retry neither repeats indefinitely nor survives unmount', async () => {
  for (const destroy of [false, true]) {
    const timers = new Set(); let calls = 0;
    const miss = async () => { calls++; return new Response('Not Found', { status: 404 }); };
    const f = environment(miss);
    f.document.defaultView.setTimeout = callback => { timers.add(callback); return callback; };
    f.document.defaultView.clearTimeout = callback => timers.delete(callback);
    const view = f.mount(f.root, { request: miss });
    await turn(); assert.equal(timers.size, 2);
    if (destroy) view.destroy();
    else {
      for (let i = 0; i < 4; i++) {
        for (const retry of [...timers]) { timers.delete(retry); retry(); }
        await turn();
      }
    }
    assert.equal(timers.size, 0);
    await view.ready;
    assert.equal(calls, destroy ? 2 : 10);
    if (!destroy) {
      assert.match(f.root.textContent, /暂时无法读取角色预设/);
      assert.match(f.root.querySelector('.worker-pool').textContent, /刷新研究员名单/);
      assert.equal(f.root.querySelector('.worker-reload').disabled, false);
      view.destroy();
    }
  }
});

test('empty and failed panels stay distinct; failed editor GET never exposes save or creates an Agent', async () => {
  for (const [payload, expected] of [
    [{ roles: { state: 'ready', items: [] } }, '暂无可显示的角色预设'],
    [{ roles: { state: 'error', items: [] } }, '暂时无法读取角色预设'],
  ]) {
    const f = environment(); const view = f.mount(f.root, { request: async () => response(payload) });
    await view.ready; assert.match(f.root.textContent, new RegExp(expected)); assert.equal(f.root.querySelectorAll('img').length, 0); view.destroy();
  }
  const f = await setup(() => response({ ok: false, error: { code: 'FORBIDDEN', message: '没有编辑权限' } }, false));
  edit(f); await turn(); assert.match(f.root.querySelector('.editor-message').textContent, /没有编辑权限/);
  assert.equal(f.control('SaveButton'), undefined); assert.equal(f.calls.length, 2); f.view.destroy();
});

test('unavailable model remains unchanged; selections cannot invent a model outside the server directory', async () => {
  const snapshot = { ...editor(), model: { provider: 'unavailable', id: 'original' } };
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: snapshot }) : response({ ok: false, error: { message: '测试失败' } }, false));
  edit(f); await turn(); const trigger = f.root.querySelector('.model-picker-trigger');
  const currentValue = JSON.stringify([snapshot.model.provider, snapshot.model.id]);
  assert.equal(trigger.textContent.includes('original'), true);
  trigger.click();
  const unavailable = f.root.querySelectorAll('.model-picker-option').find((option) => option.getAttribute('data-value') === currentValue);
  assert.equal(unavailable.textContent, 'original（当前不可用）');
  assert.equal(unavailable.disabled, true);
  assert.equal(f.root.querySelectorAll('.model-picker-option').some((option) => option.getAttribute('data-value') === JSON.stringify(['invented', 'not-in-directory'])), false);
  change(f, '名字', '修改名字'); f.control('SaveButton').props.onClick(); await turn();
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body).model, snapshot.model); f.view.destroy();
});

test('template-backed profile fields render without explanatory helper text', async () => {
  const snapshot = { ...editor(), personaSources: { identity: 'template', agentsMd: 'agent' } };
  const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: snapshot }) : response({ ok: true, editor: { ...snapshot, identity: '自定义简介', revision: 'r2', personaSources: { identity: 'agent', agentsMd: 'agent' } } }));
  edit(f); await turn();
  assert.equal(f.root.querySelector('.field-hint'), null);
  change(f, '身份简介', '自定义简介');
  f.control('SaveButton').props.onClick(); await turn();
  assert.equal(f.root.querySelector('.field-hint'), null);
  f.view.destroy();
});

for (const [instanceState, label] of [['retired', '退役'], ['missing', '丢失']]) test(`${instanceState} preset explains replacement without claiming an original-instance mutation`, async () => {
  const f = await setup(() => response({ ok: true, editor: { ...editor('main', true), instanceState } }));
  edit(f); await turn();
  assert.equal(f.root.querySelector('.preset-note'), null);
  assert.equal(f.calls.filter(({ init }) => init.method === 'POST').length, 0);
  f.view.destroy();
});

test('recovered real instance does not display preset creation or replacement wording', async () => {
  const f = await setup(() => response({ ok: true, editor: { ...editor(), instanceState: 'recovered', agentId: 'recovered-agent' } }));
  edit(f); await turn();
  assert.equal(f.root.querySelector('.preset-note'), null); f.view.destroy();
});

test('model picker groups providers and requires an explicit model when no choice is configured', async () => {
  for (const isPreset of [false, true]) {
    const snapshot = { ...editor('main', isPreset), model: null, models: [] };
    const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: snapshot }) : response({ ok: true, editor: { ...snapshot, model: null, name: '修改名字', revision: 'r2' } }));
    edit(f); await turn();
    const trigger = f.root.querySelector('.model-picker-trigger');
    assert.ok(trigger, f.root.querySelector('.editor-message')?.textContent || 'model picker was not rendered');
    assert.match(trigger.textContent, /未选择模型/);
    assert.equal(f.root.querySelector('.model-hint'), null);
    assert.equal(f.control('SaveButton').props.disabled, true);
    trigger.click();
    assert.match(f.root.querySelector('.model-picker-menu').textContent, /当前没有可用模型/);
    assert.doesNotMatch(f.root.textContent, /跟随默认模型/);
    change(f, '名字', '修改名字'); f.control('SaveButton').props.onClick(); await turn();
    assert.equal(f.calls.some(({ init }) => init.method === 'POST'), false);
    f.view.destroy();
  }
});

test('an explicit choice from the provider groups unlocks save for existing and preset roles', async () => {
  for (const isPreset of [false, true]) {
    const snapshot = { ...editor('main', isPreset), model: null };
    const chosen = { provider: 'deepseek', id: 'model-b' };
    const f = await setup((path, init) => init.method === 'GET' ? response({ ok: true, editor: snapshot }) : response({ ok: true, editor: { ...snapshot, model: chosen, name: '修改名字', revision: 'r2', isPreset: false, agentId: 'saved-main' } }));
    edit(f); await turn();
    assert.equal(f.control('SaveButton').props.disabled, true);
    selectModel(f, chosen.provider, chosen.id);
    assert.match(f.root.querySelector('.model-picker-trigger').textContent, /DeepSeek Flash/);
    assert.equal(f.root.querySelector('.model-hint'), null);
    change(f, '名字', '修改名字'); assert.equal(f.control('SaveButton').props.disabled, false);
    f.control('SaveButton').props.onClick(); await turn();
    assert.deepEqual(JSON.parse(f.calls.find(({ init }) => init.method === 'POST').init.body).model, chosen);
    f.view.destroy();
  }
});

test('closing a still-loading editor cancels its GET without creating or saving', async () => {
  let resolve;
  const f = await setup(() => new Promise((done) => { resolve = done; }));
  edit(f); await turn(); const signal = f.calls.at(-1).init.signal;
  f.control('Button', '关闭').node.click(); assert.equal(signal.aborted, true);
  resolve(response({ ok: true, editor: editor() })); await turn();
  assert.equal(f.root.querySelector('dialog'), null); assert.equal(f.calls.length, 2); f.view.destroy();
});

test('destroy aborts pending reads and detached callbacks cannot save', async () => {
  let resolve;
  const f = await setup(() => new Promise((done) => { resolve = done; }));
  edit(f); await turn(); const signal = f.calls.at(-1).init.signal;
  f.view.destroy(); assert.equal(signal.aborted, true); assert.equal(f.document.listenerCount(), 0);
  resolve(response({ ok: true, editor: editor() })); await turn(); assert.equal(f.root.children.length, 0);
  const live = await setup(() => response({ ok: true, editor: editor() }));
  edit(live); await turn(); change(live, '名字', '草稿'); const staleSave = live.control('SaveButton').props.onClick;
  live.view.destroy(); staleSave(); await turn(); assert.equal(live.calls.filter(({ init }) => init.method === 'POST').length, 0);
});

test('thinkingLevel picker strictly follows provider levels, labels, order and reasoning flag', async () => {
  const snapshot = {
    ...editor(),
    thinkingLevel: null,
    models: [
      {
        provider: 'openai-codex', id: 'model-a', name: 'GPT-6.1 Sol', reasoning: true,
        thinkingLevels: ['low', 'medium', 'high', 'deep-math'],
        thinkingLevelLabels: { low: '快速', 'deep-math': '深度推演' },
        thinkingLevelOrder: ['deep-math', 'high', 'low'],
      },
      { provider: 'deepseek', id: 'model-b', name: 'DeepSeek Non-Reasoning', reasoning: false },
    ],
  };
  const f = await setup((path, init) => init.method === 'GET'
    ? response({ ok: true, editor: snapshot })
    : response({ ok: true, editor: { ...snapshot, ...JSON.parse(init.body), revision: 'r2' } }));
  edit(f); await turn();
  const thinkingTrigger = f.root.querySelector('.thinking-picker-trigger');
  assert.match(thinkingTrigger.textContent, /跟随模型默认/);
  thinkingTrigger.click();
  const thinkingMenu = f.root.querySelector('.thinking-picker-menu');
  assert.equal(thinkingMenu.hidden, false);
  assert.deepEqual(
    thinkingMenu.querySelectorAll('.thinking-picker-option').map((opt) => [opt.getAttribute('data-value'), opt.textContent]),
    [['', '跟随模型默认'], ['deep-math', '深度推演'], ['high', '高'], ['low', '快速'], ['medium', '中']],
    'options follow provider thinkingLevelOrder and thinkingLevelLabels without inventing extra levels'
  );
  const esc = f.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(esc.defaultPrevented, true);
  assert.equal(thinkingMenu.hidden, true);
  assert.equal(f.document.activeElement, thinkingTrigger);
  assert.ok(f.root.querySelector('dialog'), 'Escape while thinking menu is open keeps dialog open');

  thinkingTrigger.click();
  thinkingMenu.querySelectorAll('.thinking-picker-option').find((opt) => opt.getAttribute('data-value') === 'deep-math').click();
  assert.match(thinkingTrigger.textContent, /深度推演/);
  assert.equal(f.control('SaveButton').props.disabled, false);

  // Save custom provider thinkingLevel
  f.control('SaveButton').props.onClick(); await turn();
  const post = f.calls.find(({ init }) => init.method === 'POST');
  assert.equal(JSON.parse(post.init.body).thinkingLevel, 'deep-math');
  assert.match(thinkingTrigger.textContent, /深度推演/);

  // Switching to a non-reasoning model resets thinkingLevel to null and disables picker
  selectModel(f, 'deepseek', 'model-b');
  assert.match(thinkingTrigger.textContent, /不支持思考/);
  assert.equal(thinkingTrigger.disabled, true);
  f.view.destroy();
});

test('panel mounts paperRoles group inside data-hana-app-ui before mounting Button, renders both groups and TeX section', async () => {
  const payload = {
    ...panel(),
    paperRoles: {
      state: 'ready',
      items: ['paper-editor', 'paper-writer', 'paper-referee', 'paper-citation', 'paper-reader'].map((id) => ({
        id, name: id, avatarUrl: '/fixtures/role.png', avatarSource: 'app-reference', agentId: null,
      })),
    },
    tex: texPanel(),
  };
  const f = await setup((path) => response({ ok: true, editor: editor(path.split('/').pop(), true) }), payload);
  const groups = f.root.querySelectorAll('.role-group');
  assert.equal(groups.length, 2, 'research and paper role groups both mounted');
  const [researchGroup, paperGroup] = groups;
  assert.equal(researchGroup.querySelector('.group-status').textContent, '');
  assert.equal(researchGroup.querySelectorAll('.avatar-button').length, 4);
  assert.ok(paperGroup.className.includes('paper-role-group'), 'second group is paper-role-group');
  assert.equal(paperGroup.querySelector('.group-status').textContent, '');
  assert.equal(paperGroup.querySelectorAll('.avatar-button').length, 5);
  assert.equal(f.root.querySelector('.tex-group').hidden, false);
  assert.equal(f.root.querySelector('.math-btn'), null, 'no error retry button rendered');
  f.control('Button', '编辑论文角色').node.click();
  await turn();
  assert.ok(f.calls.some(({ path }) => path === '/editor/role/paper-editor'));
  f.view.destroy();
});

test('switching projects A → B → A saves only the latest selection and excludes retired researchers', async t => {
  const { service, sdk, create } = await fixture(t, { privatePool: true, recoveryIdle: true,
    directorAccess: { withStaffingDirector: (_, run) => run({ agentId: 'director', revision: 1 }, async () => {}) } });
  const pool = createPrivatePool(sdk);
  const model = { provider: 'fixture-provider', id: 'fixture-model' };
  for (const romanName of ['Iris', 'Dawn']) await service.researcher('create', { romanName, model }, origin);
  const { projectId } = await create({ problem: 'A', researchers: ['Iris'], capacity: 2, startGoal: false });
  const { projectId: other } = await create({ problem: 'B', researchers: [], capacity: 2, startGoal: false });
  const read = () => service.privateProjectSettings('read', { projectId }, () => {});
  const roster = await read();
  const old = Promise.withResolvers(), late = Promise.withResolvers(), stale = Promise.withResolvers(), saving = Promise.withResolvers();
  const reads = [old.promise, late.promise, response({ ok: true, ...roster })];
  let writes = 0;
  const f = environment(async (_, { body }) => {
    if (!body) return response({ ok: true, ...await pool.settings(), projects: service.privateProjectList() });
    const { action, ...input } = JSON.parse(body);
    if (action === 'read') return input.projectId === projectId ? reads.shift() : stale.promise;
    writes++;
    await saving.promise;
    return response({ ok: true, ...await service.privateProjectSettings(action, input, () => {}) });
  });
  const { root } = f;
  const view = f.mount(root, { request: () => response(panel()) });
  t.after(() => view.destroy());
  await t.waitFor(() => assert.equal(root.querySelectorAll('.worker-member').length, 2));
  await service.researcher('retire', { romanName: 'Dawn', expectedRevision: 1 }, origin);
  root.querySelector('.worker-grants').click();
  await t.waitFor(() => assert.ok(root.querySelector('.worker-project')));
  const select = root.querySelector('.worker-project');
  for (const id of [projectId, other, projectId, other, projectId]) { select.value = id; select.emit('change'); }
  await turn();
  root.querySelector('.access-name').querySelector('input').checked = false;
  root.querySelector('.worker-capacity').querySelector('input').value = '5';
  old.resolve(response({ ok: true, ...roster })); await turn();
  const form = root.querySelector('form');
  form.emit('submit');
  late.resolve(response({ ok: true, ...roster }));
  stale.resolve(response({ ok: false, error: { code: 'POOL_CONFLICT' } }, false)); await turn();
  assert.equal(root.querySelector('.access-save').disabled, true);
  assert.doesNotMatch(root.querySelector('.editor-message').textContent, /重新读取/);
  saving.resolve();
  await t.waitFor(() => assert.ok(!root.querySelector('form')));
  assert.equal(writes, 1);
  const saved = await read();
  assert.deepEqual(saved.researchers, []);
  assert.equal(saved.capacity, 5);
  assert.equal(form.querySelectorAll('.worker-capacity').length, 1);
  assert.equal(form.querySelectorAll('.access-row').length, 1);
});

for (const code of ['POOL_CONFLICT', 'POOL_NAME_UNAVAILABLE', 'POOL_COMMIT_UNCONFIRMED']) test(`project authorization locks ${code} until refreshed and saves only the new identities`, async t => {
  const writes = [];
  let person = researcher, revision = 1, projects = [{ projectId: 'p', title: 'Alpha' }];
  const f = environment(async (_, { body }) => {
    if (!body) return response({ ok: true, people: [person], models: [], projects });
    const input = JSON.parse(body);
    if (input.action === 'read') return response({ ok: true, researchers: [person], revision, capacity: 3, remaining: 1 });
    writes.push(input);
    if (writes.length === 1) return response({ error: { code } }, false);
    if (writes.length === 2) return response({ error: { code: 'POOL_CAPACITY_IN_USE' } }, false);
    return response({ ok: true });
  });
  const { root } = f;
  const view = f.mount(root, { request: () => response(panel()) });
  t.after(() => view.destroy());
  await turn(); root.querySelector('.worker-grants').click(); await turn();
  const form = root.querySelector('form'), save = form.querySelector('.access-save');
  form.emit('submit'); await turn();
  assert.match(form.querySelector('.editor-message').textContent, /重新读取/);
  assert.equal(save.disabled, true);
  assert.equal(form.querySelector('.worker-roster').inert, true);
  assert.equal(form.querySelector('.worker-project').disabled, false);
  assert.equal(form.querySelector('.access-close').disabled, false);
  form.emit('submit'); await turn();
  assert.equal(writes.length, 1);
  person = { ...researcher, profileId: 'new', romanName: 'Dawn' };
  projects = [{ projectId: 'p', title: 'Alpha' }, { projectId: 'p2', title: 'Beta' }];
  revision = 2;
  form.querySelector('.access-refresh').click(); await turn();
  assert.equal(writes.length, 1);
  assert.equal(form.querySelector('.worker-project').querySelectorAll('option').length, 3);
  assert.match(form.querySelector('.access-name').textContent, /Dawn/);
  assert.equal(save.disabled, false);
  form.emit('submit'); await turn();
  assert.deepEqual(writes[1], { action: 'authorize', projectId: 'p', expectedRevision: 2,
    researchers: ['Dawn'], profileIds: ['new'], suspended: [], capacity: 3 });
  assert.equal(save.disabled, false);
  assert.equal(form.querySelector('.worker-roster').inert, false);
  form.querySelector('.worker-capacity').querySelector('input').value = '5';
  form.emit('submit'); await turn();
  assert.equal(writes[2].capacity, 5);
  assert.equal(root.querySelector('form'), null);
});

test('a disposed project dialog ignores late roster and save replies', async () => {
  for (const action of ['read', 'authorize']) {
    const pending = Promise.withResolvers();
    const roster = { ok: true, researchers: [researcher], revision: 1, capacity: 2, remaining: 1 };
    const f = environment(async (_, { body }) => {
      if (!body) return response({ ok: true, people: [researcher], models: [], projects: [{ projectId: 'p' }] });
      return JSON.parse(body).action === action ? pending.promise : response(roster);
    });
    const view = f.mount(f.root, { request: () => response(panel()) });
    await turn(); f.root.querySelector('.worker-grants').click(); await turn();
    const form = f.root.querySelector('form');
    if (action === 'authorize') form.emit('submit');
    const before = form.textContent;
    view.destroy();
    pending.resolve(action === 'read' ? response(roster) : response({ error: { code: 'POOL_CONFLICT' } }, false));
    await turn();
    assert.equal(form.textContent, before);
    assert.equal(form.querySelector('.access-save').disabled, true);
  }
});

test('researcher edits block stale versions, allow invalid input to be fixed and never replay writes', async t => {
  for (const code of ['POOL_CONFLICT', 'POOL_PROFILE_RETIRED', 'POOL_COMMIT_UNCONFIRMED', 'POOL_NAME_TAKEN', 'POOL_INVALID_INPUT', 'INVALID_MODEL', 'HORIZONS_INPUT_TOO_LARGE', 'MATH_BOOTSTRAP_PENDING']) {
    let calls = 0;
    const f = environment(async (_, { body }) => {
      if (!body) return response({ ok: true, people: [researcher], models: [], projects: [] });
      const { changes } = JSON.parse(body);
      assert.equal(Object.hasOwn(changes, 'model'), false);
      assert.equal(Object.hasOwn(changes, 'thinkingLevel'), false);
      const status = code === 'MATH_BOOTSTRAP_PENDING' ? 503 : code === 'HORIZONS_INPUT_TOO_LARGE' ? 413 : ['INVALID_MODEL', 'POOL_INVALID_INPUT'].includes(code) ? 400 : 409;
      if (++calls === 1) return Response.json({ error: { code } }, { status });
      return response({ ok: true, profile: { ...researcher, ...changes, revision: 2 } });
    });
    let retry = false;
    f.document.defaultView.setTimeout = () => { retry = true; };
    const view = f.mount(f.root, { request: () => response(panel()) });
    t.after(() => view.destroy());
    await turn(); f.root.querySelector('.worker-member').click(); await turn();
    assert.match(f.root.querySelector('.editor-message').textContent, /原模型暂不可用/);
    change(f, '显示名', '草稿');
    const save = f.control('SaveButton');
    save.props.onClick(); await turn();
    assert.equal(calls, 1);
    assert.equal(retry, false);
    const editable = ['POOL_NAME_TAKEN', 'POOL_INVALID_INPUT', 'INVALID_MODEL', 'HORIZONS_INPUT_TOO_LARGE'].includes(code);
    const blocked = !editable;
    assert.equal(save.props.disabled, blocked, code);
    const msg = f.root.querySelector('.editor-message').textContent;
    if (blocked) assert.match(msg, /重新读取/);
    else {
      assert.doesNotMatch(msg, /结果未确认/);
      if (code === 'INVALID_MODEL') assert.match(msg, /模型/);
      if (code === 'HORIZONS_INPUT_TOO_LARGE') assert.match(msg, /过大|2 MiB/);
    }
    change(f, '显示名', '修改稿');
    save.props.onClick(); await turn();
    assert.equal(calls, blocked ? 1 : 2, code);
  }
});

test('private settings preserve a missing model and grant only the displayed researcher identities', async t => {
  const person = researcher;
  const data = { people: [person], models: null, projects: [{ projectId: 'p' }] };
  const roster = { researchers: [{ ...person, suspended: true, locallySuspended: false }], revision: 4, capacity: 3, remaining: 2 };
  const writes = [];
  const f = environment(async (_, { body }) => {
    const input = body && JSON.parse(body);
    if (input && input.action !== 'read') writes.push(input);
    if (input?.action === 'profile') return response({ ok: true, profile: { ...person, ...input.changes, revision: 2 } });
    return response({ ok: true, ...(!input ? data : input.action === 'read' ? roster : {}) });
  });
  const { root } = f;
  const view = f.mount(root, { request: () => response(panel()) });
  t.after(() => view.destroy());
  await turn();
  root.querySelector('.worker-member').click(); await turn();
  assert.match(root.querySelector('.editor-message').textContent, /模型列表.*重新读取/);
  assert.doesNotMatch(root.querySelector('dialog').textContent, /原模型暂不可用|当前不可用/);
  change(f, '显示名', '新名字');
  f.control('SaveButton').node.click(); await turn();
  assert.equal(writes[0].profileId, 'original');
  assert.equal(writes[0].changes.displayName, '新名字');
  assert.equal(Object.hasOwn(writes[0].changes, 'model'), false);
  assert.equal(Object.hasOwn(writes[0].changes, 'thinkingLevel'), false);
  assert.deepEqual({ ...person, ...writes[0].changes }, { ...person, displayName: '新名字' });
  assert.equal(root.querySelector('.worker-member').textContent, '新名字');

  root.querySelector('.worker-grants').click(); await turn();
  root.querySelector('form').emit('submit'); await turn();
  assert.deepEqual(writes[1], { action: 'authorize', projectId: 'p', expectedRevision: 4,
    researchers: ['Iris'], profileIds: ['original'], suspended: [], capacity: 3 });
  roster.researchers[0].profileId = 'newcomer';
  root.querySelector('.worker-grants').click(); await turn();
  assert.equal(root.querySelector('.access-row'), null);
  assert.equal(root.querySelector('.access-save').disabled, true);
  assert.match(root.querySelector('.editor-message').textContent, /重新读取/);
});

test('project authorization keeps refresh disabled and notifies when the selected project disappears on refresh', async t => {
  let projects = [{ projectId: 'p1', title: 'Alpha' }, { projectId: 'p2', title: 'Beta' }];
  const f = environment(async (_, { body }) => {
    if (!body) return response({ ok: true, people: [researcher], models: [], projects });
    const input = JSON.parse(body);
    if (input.action === 'read') return response({ ok: true, researchers: [researcher], revision: 1, capacity: 3, remaining: 3 });
    return response({ ok: true });
  });
  const { root } = f;
  const view = f.mount(root, { request: () => response(panel()) });
  t.after(() => view.destroy());
  await turn();
  root.querySelector('.worker-grants').click(); await turn();
  const select = root.querySelector('.worker-project');
  const refresh = root.querySelector('.access-refresh');
  assert.equal(refresh.disabled, true);
  select.value = 'p1'; select.emit('change'); await turn();
  assert.equal(refresh.disabled, false);

  projects = [{ projectId: 'p2', title: 'Beta' }];
  refresh.click(); await turn();
  assert.equal(select.value, '');
  assert.equal(refresh.disabled, true);
  assert.match(root.querySelector('.editor-message').textContent, /不存在|重新选择/);
});
