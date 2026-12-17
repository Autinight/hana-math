import { compressAvatar, thinkingLevelOptions } from './math-view.mjs';

const errors = {
  POOL_NAME_TAKEN: '这个罗马名已被使用。请另填一个，原记录没有改变。',
  POOL_NAME_UNAVAILABLE: '名单中有无法确认的罗马名，请重新读取项目授权。',
  POOL_CONFLICT: '配置或授权已更改。请重新读取后核对。',
  POOL_INVALID_ROMAN_NAME: '请填写唯一的罗马名，使用拉丁字母、空格、连字符或撇号，最多 32 个字符。',
  POOL_DESCRIPTION_REQUIRED: '请填写供同事查看的英文简介。',
  POOL_INVALID_COST: '每次运行的 Cost 须为正整数。',
  POOL_INVALID_CAPACITY: 'Capacity 须为正整数。',
  POOL_CAPACITY_IN_USE: '当前占用高于所填额度。请等任务结清或保留足够的点数。',
  POOL_PROFILE_TOO_LARGE: '配置太长。请精简文本或选择更小的头像。',
  POOL_PERSONA_TOO_LARGE: '身份或工作规范太长。请精简后保存。',
  INVALID_AVATAR: '头像不可用。请选择 PNG、JPEG 或 WebP 图片。',
  POOL_ACCESS_DENIED: '需要在本机的 Math 设置中管理人员。',
  MODEL_NOT_AVAILABLE: '所选模型暂不可用。请核对模型配置。',
  INVALID_THINKING_LEVEL: '当前模型不支持这个思考强度。',
  POOL_DUPLICATE_STANDARDS: '共用规范会自动添加。请在个人规范中只保留个人部分。',
};

export function mountResearchers(root, request) {
  const document = root.ownerDocument;
  const controller = new AbortController();
  const { signal } = controller;
  const node = (tag, text = '', className = '') => {
    const el = document.createElement(tag);
    el.className = className; el.textContent = text;
    return el;
  };
  const button = (title, run) => {
    const b = node('button', title);
    b.type = 'button'; b.addEventListener('click', run);
    return b;
  };
  const option = (label, value) => Object.assign(node('option', label), { value });
  const section = node('section', '', 'tex-group researchers');
  const status = node('p', '', 'tex-status');
  status.setAttribute('role', 'status');
  const content = node('div');
  const title = node('div', '', 'pool-heading');
  title.append(node('h2', '私有研究员', 'group-heading'), button('重新读取', () => load()));
  section.append(title, node('p', '配置研究员后，再逐项目授权。显示名仅在界面中使用，团队用罗马名联系。', 'tex-desc'), status, content);
  root.insertBefore(section, root.querySelector('.tex-group'));
  let epoch = 0;
  const report = (text, failed = false) => {
    status.textContent = text;
    status.classList.toggle('is-error', failed);
  };
  async function send(body) {
    const init = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { method: 'GET', cache: 'no-store' };
    const reply = await request('/settings/researchers', { ...init, signal });
    const result = await reply.json();
    signal.throwIfAborted();
    if (!reply.ok || result?.ok !== true) throw new Error(errors[result?.error?.code] || '结果未确认，请先重新读取并核对。');
    return result;
  }
  const field = (parent, label, value, kind = 'text') => {
    const wrapper = node('label', label);
    const input = node(['textarea', 'select'].includes(kind) ? kind : 'input');
    if (input.localName === 'input') input.type = kind;
    if (kind === 'number') { input.step = '1'; input.min = '1'; }
    if (value != null) input.value = value;
    input.required = !['file', 'select'].includes(kind);
    wrapper.append(input); parent.append(wrapper);
    return input;
  };

  function editor(data, person, copy = false) {
    ++epoch;
    const saved = person ?? data.template;
    const form = node('form');
    const head = node('div', '', 'pool-heading');
    head.append(node('h3', copy ? '复制配置' : person ? '编辑研究员' : '从 Worker 模板新建'), button('返回名单', () => show(data)));
    const grid = node('div', '', 'pool-grid');
    const displayName = field(grid, '显示名', saved.displayName);
    const romanName = field(grid, '罗马名', copy ? '' : saved.romanName);
    const cost = field(grid, '每次运行点数 · Cost', saved.cost, 'number');
    const avatar = field(grid, '头像', null, 'file');
    avatar.accept = 'image/png,image/jpeg,image/webp';
    const model = field(grid, '供应商与模型', null, 'select');
    model.required = true;
    const thinking = field(grid, '思考强度', null, 'select');
    const models = data.models ?? [];
    model.append(option('请选择可用模型', ''));
    for (const [i, m] of models.entries()) {
      model.append(option(`${m.provider} · ${m.name} (${m.id})`, String(i)));
      if (m.provider === saved.model?.provider && m.id === saved.model?.id) model.value = String(i);
    }
    if (person && !copy && !model.value) {
      const availability = data.models ? '当前不可用' : '目录未确认';
      model.append(option(`${saved.model.provider} · ${saved.model.id}（${availability}，保留原设置）`, 'keep'));
      model.value = 'keep';
    }
    const levels = value => {
      const choices = thinkingLevelOptions(models, models[model.value], value);
      thinking.replaceChildren(...choices.map(c => Object.assign(option(c.label, c.value), { disabled: !!c.disabled })));
      thinking.value = value || '';
      thinking.disabled = !models[model.value];
    };
    model.addEventListener('change', () => levels(null)); levels(saved.thinkingLevel);
    form.append(head, grid);
    const description = field(form, '英文简介 · 仅供获准团队选人', saved.description);
    const identity = field(form, '身份 · 英文', saved.identity, 'textarea');
    const shared = node('details');
    shared.append(node('summary', '共用规范 · 自动附上'), node('p', data.writing), node('p', data.standards));
    form.append(shared);
    const instructions = field(form, '个人规范 · 英文', saved.instructions, 'textarea');
    instructions.rows = 6;
    const save = node('button', '保存配置', 'pool-primary');
    form.append(save);
    const editing = epoch;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (save.disabled || editing !== epoch) return;
      save.disabled = true;
      try {
        const selected = models[model.value];
        const changes = { displayName: displayName.value, romanName: romanName.value, cost: cost.valueAsNumber,
          description: description.value, identity: identity.value, instructions: instructions.value,
          ...(selected && { model: { provider: selected.provider, id: selected.id }, thinkingLevel: thinking.value || null }) };
        if (avatar.files?.length) changes.avatarDataUrl = await compressAvatar(avatar.files[0], document, signal);
        if (editing !== epoch) return;
        await send({ action: 'profile', ...(person ? { [copy ? 'copyFrom' : 'profileId']: person.profileId } : {}),
          expectedRevision: person?.revision ?? 0, changes });
        if (editing === epoch) await load(person && !copy ? '配置已保存。在途研究沿用启动时的设置。' : '研究员已保存，尚未授权任何项目。');
      } catch (error) {
        if (!signal.aborted && editing === epoch) { report(error.message, true); save.disabled = false; }
      }
    });
    content.replaceChildren(form);
    report(''); (copy ? romanName : displayName).focus();
  }

  async function permissions(data, projectId, area) {
    const loading = ++epoch;
    area.replaceChildren();
    report('');
    if (!projectId) return;
    try {
      const roster = await send({ action: 'read', projectId });
      if (loading !== epoch) return;
      const people = new Map(data.people.map(person => [person.profileId, person]));
      const members = new Map(roster.researchers.map(r => [r.profileId, r]));
      if (roster.researchers.some(r => people.get(r.profileId)?.romanName !== r.romanName)) {
        throw new Error(errors.POOL_CONFLICT);
      }
      const form = node('form');
      if (roster.authorized === false) form.append(node('p', '尚未授权。'));
      else form.append(node('p', `可用点数 ${roster.remaining} / ${roster.capacity}`));
      form.append(node('p', '勾选该项目可用的人。全部不选即保存空名单。撤权会同步到子项目，暂停接单保留在途工作。', 'tex-desc'));
      const cap = field(form, roster.shared ? '共用父项目额度' : '并发点数上限 · Capacity', roster.capacity, 'number');
      cap.disabled = roster.shared;
      const choices = [];
      for (const person of data.people) {
        const member = members.get(person.profileId);
        if (!member && roster.eligible && !roster.eligible.includes(person.romanName)) continue;
        const row = node('div', '', 'pool-row');
        const check = (text, checked) => {
          const container = node('label');
          const box = node('input'); box.type = 'checkbox'; box.checked = checked;
          container.append(box, node('span', text)); row.append(container);
          return box;
        };
        const enable = check(`${person.displayName} · ${person.romanName} · ${person.cost} 点`, Boolean(member));
        const pause = check('暂停接单', Boolean(member?.locallySuspended));
        if (member?.suspended && !member.locallySuspended) row.append(node('small', '上级已暂停接单'));
        pause.disabled = !enable.checked;
        enable.addEventListener('change', () => { pause.disabled = !enable.checked; });
        choices.push({ name: person.romanName, id: person.profileId, enable, pause });
        form.append(row);
      }
      const submit = node('button', '保存项目授权', 'pool-primary');
      form.append(submit);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (loading !== epoch || submit.disabled) return;
        submit.disabled = true;
        const selected = choices.filter(c => c.enable.checked);
        try {
          await send({ action: 'authorize', projectId, expectedRevision: roster.revision,
            researchers: selected.map(c => c.name), profileIds: selected.map(c => c.id),
            suspended: selected.filter(c => c.pause.checked).map(c => c.name),
            ...(!roster.shared ? { capacity: cap.valueAsNumber } : {}) });
          if (loading === epoch) await load('已保存项目授权。没有启动研究任务。');
        } catch (error) {
          if (!signal.aborted && loading === epoch) { report(error.message, true); submit.disabled = false; }
        }
      });
      area.replaceChildren(form);
    } catch (error) { if (!signal.aborted && loading === epoch) report(error.message, true); }
  }

  function show(data) {
    ++epoch;
    content.replaceChildren();
    const canCreate = data.models?.length > 0;
    if (!canCreate) content.append(node('p', data.models ? '目前没有可用模型。' : '模型目录暂不可读。可保留原模型，继续编辑和授权。', 'tex-desc'));
    if (!data.people.length) content.append(node('p', '尚无私有研究员。', 'tex-desc'));
    for (const p of data.people) {
      const row = node('div', '', 'pool-row');
      const image = node('img', '', 'avatar-image');
      image.src = p.avatarDataUrl ?? './assets/avatars/role-worker.png'; image.alt = '';
      const summary = node('div', '', 'pool-person');
      summary.append(node('strong', p.displayName), node('small', `${p.romanName} · ${p.cost} 点`));
      row.append(image, summary, button('编辑', () => editor(data, p)));
      if (canCreate) row.append(button('复制', () => editor(data, p, true)));
      content.append(row);
    }
    if (canCreate) content.append(button('新建研究员', () => editor(data)));
    if (data.projects.length) {
      const select = field(content, '项目授权', null, 'select');
      const area = node('div');
      select.append(option('选择一个项目', ''));
      for (const p of data.projects) select.append(option(`${p.title ?? '未命名'} · ${p.projectId}`, p.projectId));
      select.addEventListener('change', () => permissions(data, select.value, area));
      content.append(area);
    }
  }
  async function load(success) {
    const loading = ++epoch;
    report('正在读取…');
    try {
      const data = await send();
      if (loading !== epoch) return;
      show(data);
      report(success ?? (data.suspended ? '新派工已暂停。' : ''));
    } catch (error) {
      if (!signal.aborted && loading === epoch) report(error.message, true);
    }
  }
  void load();
  return { destroy() { controller.abort(); ++epoch; section.remove(); } };
}
