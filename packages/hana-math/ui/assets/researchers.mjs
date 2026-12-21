const errors = {
  POOL_INVALID_INPUT: '填写内容无效。请检查各项格式后重试。',
  POOL_INVALID_ROSTER: '所选人员或停派名单无效。请重新核对后保存。',
  POOL_NAME_TAKEN: '这个罗马名已被使用。请另填一个，原记录没有改变。',
  POOL_PROFILE_RETIRED: '这位研究员已退役。请重新读取研究员名单。',
  POOL_NAME_UNAVAILABLE: '名单中有无法确认的罗马名，请重新读取项目授权。',
  POOL_CONFLICT: '配置或授权已更改。请重新读取后核对。',
  POOL_INVALID_ROMAN_NAME: '请填写唯一的罗马名，使用拉丁字母、空格、连字符或撇号，最多 32 个字符。',
  POOL_DESCRIPTION_REQUIRED: '请填写供同事查看的英文简介。',
  POOL_INVALID_COST: '每次运行点数须为正整数。',
  POOL_INVALID_CAPACITY: '并发点数上限须为正整数。',
  POOL_CAPACITY_IN_USE: '当前占用高于所填额度。请等任务结清或保留足够的点数。',
  POOL_PROFILE_TOO_LARGE: '配置太长。请精简文本或选择更小的头像。',
  POOL_PERSONA_TOO_LARGE: '身份或工作规范太长。请精简后保存。',
  HORIZONS_INPUT_TOO_LARGE: '请求内容过大（超过 2 MiB）。请精简文本或选择更小的头像。',
  INVALID_AVATAR: '头像不可用。请选择 PNG、JPEG 或 WebP 图片。',
  POOL_ACCESS_DENIED: '需要在本机的 Math 设置中管理人员。',
  INVALID_MODEL: '所选模型不可用或格式无效。请重新选择可用模型。',
  MODEL_NOT_AVAILABLE: '所选模型暂不可用。请核对模型配置。',
  INVALID_THINKING_LEVEL: '当前模型不支持这个思考强度。',
  POOL_DUPLICATE_STANDARDS: '共用规范会自动添加。请在个人规范中只保留个人部分。',
};

const editableGrantErrors = new Set(['POOL_CAPACITY_IN_USE', 'POOL_INVALID_CAPACITY', 'POOL_INVALID_ROSTER', 'HORIZONS_INPUT_TOO_LARGE']);
const editableProfileErrors = new Set([
  'POOL_INVALID_INPUT', 'POOL_INVALID_ROMAN_NAME', 'POOL_DESCRIPTION_REQUIRED', 'POOL_INVALID_COST',
  'POOL_NAME_TAKEN', 'POOL_PROFILE_TOO_LARGE', 'POOL_PERSONA_TOO_LARGE', 'POOL_DUPLICATE_STANDARDS',
  'HORIZONS_INPUT_TOO_LARGE', 'INVALID_AVATAR', 'INVALID_MODEL', 'MODEL_NOT_AVAILABLE', 'INVALID_THINKING_LEVEL',
]);
const defaultAvatar = './assets/avatars/role-worker.png';

function profileFields(draft, source) {
  const invalid = (text, code = 'POOL_INVALID_INPUT') => Object.assign(new Error(text), { code });
  const { name, latinName, cost, model, thinkingLevel, description, identity, agentsMd, avatarDataUrl } = draft;
  if (!name.trim()) throw invalid('请填写显示名。');
  if (!latinName.trim()) throw invalid('请填写团队使用的罗马名。', 'POOL_INVALID_ROMAN_NAME');
  const points = Number(cost);
  if (!Number.isSafeInteger(points) || points < 1) throw invalid(errors.POOL_INVALID_COST, 'POOL_INVALID_COST');
  if (![description, identity, agentsMd].every(text => text.trim())) throw invalid('请填写团队简介、身份简介和个人规范。');
  const changedModel = !source || model.provider !== source.model.provider || model.id !== source.model.id
    || thinkingLevel !== source.thinkingLevel;
  return {
    displayName: name, romanName: latinName, cost: points,
    description: description.replace(/[\r\n\t]+/g, ' '), identity, instructions: agentsMd,
    ...(changedModel && { model, thinkingLevel }), ...(avatarDataUrl && { avatarDataUrl }),
  };
}

export function mountResearchers(root, { node, call, openEditor, editRole }) {
  function button(className, text, onClick) {
    const b = node('button', className, text);
    b.type = 'button'; b.addEventListener('click', onClick);
    return b;
  }
  function avatar(person) {
    const img = node('img', 'avatar-image');
    img.alt = ''; img.draggable = false;
    img.src = person.avatarDataUrl || defaultAvatar;
    return img;
  }
  async function send(body, session) {
    try {
      const result = await call('/settings/researchers', body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : { method: 'GET', cache: 'no-store' }, session);
      if (result?.ok !== true) throw new Error();
      return result;
    } catch (error) {
      const failure = !body || body.action === 'read' ? '无法读取人员和授权，请刷新研究员名单。' : '结果未确认，请重新读取后核对。';
      const code = error.detail?.code;
      throw Object.assign(new Error(errors[code] || failure), { code });
    }
  }

  const section = node('fieldset', 'member-group worker-pool');
  const label = '研究员 Worker';
  section.setAttribute('aria-label', label);
  const gallery = node('div', 'worker-gallery');
  const actions = node('div', 'worker-actions');
  const status = node('p', 'group-status', '正在读取…');
  status.setAttribute('role', 'status');
  const legacy = button('worker-legacy', '限时研究', () => editRole(preset, () => legacy));
  legacy.title = '编辑限时研究使用的 Worker 角色';
  const grants = button('worker-grants', '项目授权', showProjects);
  const reload = button('worker-reload', '↻', load);
  reload.title = '重新读取研究员和项目';
  reload.setAttribute('aria-label', reload.title);
  legacy.hidden = grants.hidden = true;
  actions.append(grants, legacy, reload);
  section.append(node('legend', 'group-heading', label), actions, gallery, status);
  root.appendChild(section);

  let preset, data, activeDialog = null, disposed = false;
  const report = (text, failed = false) => {
    status.textContent = data?.suspended ? '已暂停新派工。' + text : text;
    status.classList.toggle('is-error', failed);
  };
  function edit(person, copy = false) {
    const saved = person ?? data.template;
    const current = copy ? null : person;
    const { models } = data;
    const available = models?.some(m => m.id === saved.model?.id && m.provider === saved.model?.provider);
    let notice = '';
    if (!models) notice = '模型列表读取失败，请关闭后重新读取。';
    else if (current && !available) notice = '原模型暂不可用，可保留设置并修改其他资料。';
    else if (!models.length) notice = '暂无可用模型，请先在 Hana 中配置模型。';
    let focusId = person?.profileId;
    openEditor({
      notice,
      editableErrors: editableProfileErrors,
      title: copy ? '复制研究员' : person ? person.displayName : '新建研究员',
      caption: current ? person.romanName : 'Worker',
      focus: () => [...gallery.querySelectorAll('.worker-member')].find(b => b.dataset.profileId === focusId)
        ?? gallery.querySelector('.worker-add'),
      copy: current && models?.length ? () => edit(person, true) : null,
      read: () => ({
        kind: 'researcher', models, name: saved.displayName ?? '', latinName: current?.romanName ?? '',
        cost: String(saved.cost), description: saved.description, identity: saved.identity, agentsMd: saved.instructions,
        avatarUrl: saved.avatarDataUrl || defaultAvatar, writing: data.writing, standards: data.standards,
        model: current || available ? saved.model : null, thinkingLevel: current || available ? saved.thinkingLevel : null,
      }),
      async save(draft, _snapshot, session) {
        const changes = profileFields(draft, current);
        const { profile } = await send({ action: 'profile', changes, expectedRevision: person?.revision ?? 0,
          ...(person && { [copy ? 'copyFrom' : 'profileId']: person.profileId }) }, session);
        if (disposed) return;
        if (!profile?.profileId) throw new Error('未收到保存结果，请重新读取后核对。');
        if (current) Object.assign(current, profile);
        else data.people.push(profile);
        focusId = profile.profileId;
        render();
        report(current ? '设置已保存，在途任务沿用原设置。' : '研究员已保存，尚未授权项目。');
      },
    });
  }

  function render() {
    gallery.replaceChildren();
    const counts = new Map();
    for (const { displayName } of data.people) counts.set(displayName, (counts.get(displayName) ?? 0) + 1);
    for (const person of data.people) {
      const member = button('worker-member', '', () => edit(person));
      member.dataset.profileId = person.profileId;
      member.title = `${person.displayName} · ${person.romanName} · ${person.cost} 点`;
      member.setAttribute('aria-label', `编辑研究员 ${person.displayName}（${person.romanName}）`);
      const face = node('span', 'worker-face');
      face.appendChild(avatar(person));
      member.append(face, node('span', 'worker-name', person.displayName));
      if (counts.get(person.displayName) > 1) member.appendChild(node('small', 'worker-name', person.romanName));
      gallery.appendChild(member);
    }
    const add = button('worker-add', '', () => edit());
    add.title = '新建研究员';
    add.setAttribute('aria-label', add.title);
    gallery.appendChild(add);
    grants.hidden = !data.projects.length;
    report('');
  }

  async function load() {
    if (disposed) return;
    reload.disabled = grants.disabled = gallery.inert = true;
    report('正在读取…');
    try {
      const settings = await send();
      if (disposed) return;
      data = settings;
      render();
      return true;
    } catch (error) {
      if (!disposed) report(error.message, true);
    } finally { if (!disposed) reload.disabled = grants.disabled = gallery.inert = false; }
  }

  async function showProjects() {
    if (!await load() || disposed || grants.hidden) return;
    const dialog = node('dialog', 'math-editor worker-access');
    dialog.setAttribute('aria-label', '项目授权');
    const header = node('header', 'editor-header');
    header.appendChild(node('h2', '', '项目授权'));
    const form = node('form');
    const body = node('div', 'editor-body');
    const select = node('select', 'worker-project');
    select.setAttribute('aria-label', '选择项目');
    const option = (text, value) => Object.assign(node('option', '', text), { value });
    const syncProjects = (currentId = select.value) => {
      select.replaceChildren(option('选择项目', ''));
      for (const p of data.projects) select.appendChild(option(`${p.title || '未命名'} · ${p.projectId}`, p.projectId));
      select.value = data.projects.some(p => p.projectId === currentId) ? currentId : '';
    };
    syncProjects('');
    const area = node('div', 'worker-roster');
    const message = node('p', 'editor-message');
    message.setAttribute('role', 'status');
    const footer = node('footer', 'editor-footer');
    const save = node('button', 'access-save', '保存授权');
    save.type = 'submit'; save.disabled = true;
    const refresh = button('access-refresh', '刷新人员和授权', () => read(true));
    refresh.disabled = true;
    const close = button('access-close', '关闭', () => dialog.close());
    footer.append(refresh, save, close);
    body.append(select, message, area);
    form.append(body, footer);
    dialog.append(header, form);
    root.appendChild(dialog);
    activeDialog = dialog;
    dialog.addEventListener('close', () => {
      if (activeDialog === dialog) activeDialog = null;
      dialog.remove();
      if (!disposed) grants.focus();
    });
    dialog.addEventListener('cancel', event => { if (close.disabled) event.preventDefault(); });
    dialog.showModal();
    let selected, version = 0;

    async function read(refreshPeople = false) {
      if (disposed || !dialog.open || select.disabled) return;
      const request = ++version;
      const current = () => !disposed && dialog.open && request === version;
      selected = null;
      save.disabled = true;
      area.inert = false;
      area.replaceChildren();
      message.classList.toggle('is-error', false);
      const projectId = select.value;
      message.textContent = projectId ? '正在读取…' : '';
      refresh.disabled = true;
      if (!projectId) return;
      try {
        if (refreshPeople) {
          const settings = await send();
          if (!current()) return;
          data = settings;
          render();
          syncProjects(projectId);
          if (!select.value) {
            message.textContent = data.projects.length ? '原项目已不存在，请重新选择项目。' : '原项目已不存在，当前暂无可授权的项目。';
            return;
          }
        }
        const roster = await send({ action: 'read', projectId });
        if (!current()) return;
        const members = new Map(roster.researchers.map(r => [r.profileId, r]));
        const names = new Map(data.people.map(p => [p.profileId, p.romanName]));
        if (roster.researchers.some(r => names.get(r.profileId) !== r.romanName)) throw new Error(errors.POOL_CONFLICT);
        message.textContent = roster.authorized === false ? '尚未授权' : `可用点数 ${roster.remaining} / ${roster.capacity}`;
        const capacity = node('label', 'worker-capacity', roster.shared ? '共用父项目额度' : '并发点数上限');
        const cap = node('input');
        cap.type = 'number'; cap.min = '1'; cap.step = '1'; cap.required = true;
        cap.value = roster.capacity ?? ''; cap.disabled = roster.shared;
        capacity.appendChild(cap);
        area.appendChild(capacity);
        const choices = [];
        for (const person of data.people) {
          const member = members.get(person.profileId);
          if (!member && roster.eligible && !roster.eligible.includes(person.romanName)) continue;
          const row = node('div', 'access-row');
          const name = node('label', 'access-name');
          const enable = node('input');
          enable.type = 'checkbox'; enable.checked = Boolean(member);
          const text = node('span');
          text.append(node('strong', '', person.displayName), node('small', '', `${person.romanName} · ${person.cost} 点`));
          if (member?.suspended && !member.locallySuspended) text.appendChild(node('small', '', '上级已暂停接单'));
          name.append(enable, avatar(person), text);
          const pause = node('input');
          pause.type = 'checkbox'; pause.checked = Boolean(member?.locallySuspended); pause.disabled = !enable.checked;
          const pauseLabel = node('label', 'access-pause');
          pauseLabel.append(pause, node('span', '', '暂停接单'));
          enable.addEventListener('change', () => { pause.disabled = !enable.checked; });
          choices.push({ person, enable, pause });
          row.append(name, pauseLabel);
          area.appendChild(row);
        }
        if (!choices.length) area.appendChild(node('p', 'tex-desc', '暂无可授权的研究员。'));
        area.appendChild(node('p', 'tex-desc', '研究员待机或等待核验时仍占用点数，结清后释放。暂停接单不影响在途工作。全部取消即保存空名单。'));
        selected = () => {
          const active = choices.filter(c => c.enable.checked);
          return { action: 'authorize', projectId, expectedRevision: roster.revision,
            researchers: active.map(c => c.person.romanName), profileIds: active.map(c => c.person.profileId),
            suspended: active.filter(c => c.pause.checked).map(c => c.person.romanName),
            ...(!roster.shared && { capacity: cap.valueAsNumber }) };
        };
        save.disabled = false;
      } catch (error) {
        if (!current()) return;
        message.textContent = error.message;
        message.classList.toggle('is-error', true);
      } finally {
        if (current()) refresh.disabled = !select.value;
      }
    }
    select.addEventListener('change', () => read());
    if (data.projects.length === 1) { select.value = data.projects[0].projectId; void read(); }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (disposed || !dialog.open || !selected || save.disabled) return;
      save.disabled = refresh.disabled = close.disabled = select.disabled = true;
      area.inert = true;
      try {
        await send(selected());
        if (disposed || !dialog.open) return;
        dialog.close();
        report('项目授权已保存。');
      } catch (error) {
        if (disposed || !dialog.open) return;
        message.textContent = error.message;
        message.classList.toggle('is-error', true);
        refresh.disabled = close.disabled = select.disabled = false;
        if (!editableGrantErrors.has(error.code)) selected = null;
        save.disabled = area.inert = !selected;
      }
    });
  }

  void load();
  return {
    setPreset(item) { preset = item; legacy.hidden = !preset; },
    destroy() { disposed = true; if (activeDialog?.open) activeDialog.close(); },
  };
}
