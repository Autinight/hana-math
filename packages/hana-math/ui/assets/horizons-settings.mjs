export function mountHorizonSettings(root, request) {
  const node = (tag, text = '', className = '') => {
    const element = root.ownerDocument.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const section = node('section', '', 'member-group tex-group horizons-settings');
  const director = node('select');
  const save = node('button', '保存绑定');
  const reload = node('button', '重新读取');
  const status = node('p', '', 'tex-status');
  const directorLabel = node('label', 'Director · 原生助手');
  const actions = node('div', '', 'tex-actions');
  save.type = reload.type = 'button';
  status.setAttribute('role', 'status');
  directorLabel.append(director);
  actions.append(save, reload);
  section.append(node('h2', '研究视野', 'group-heading'),
    node('p', '无需绑定 Director，普通助手也能整理档案、联系 Main 和立项。在本页确认的 Director 可按你的指示管理私有项目名单。通过助手换绑的 Director 需要在本页保存一次才能管理名单。项目分工和自主活动在 Hana 中安排。', 'tex-desc'),
    directorLabel, actions, status);
  root.append(section);

  const controller = new AbortController();
  const { signal } = controller;
  async function send(action, body) {
    signal.throwIfAborted();
    const init = body === undefined ? { method: 'GET', cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body };
    const response = await request(`/settings/horizons/${action}`, { ...init, signal });
    if (!response.ok) throw Object.assign(new Error(), { status: response.status });
    const result = await response.json();
    signal.throwIfAborted();
    if (body !== undefined && result.ok !== true) throw new Error();
    return result;
  }
  section.append(backupSettings(node, send, signal));
  let settings = null;
  const selectable = () => settings?.agents.some(agent => agent.id === director.value);
  function controls(busy) {
    reload.disabled = busy;
    director.disabled = busy || !settings;
    save.disabled = director.disabled || (director.value ? !selectable() : !settings.agentId);
  }
  function option(id, name) {
    const item = node('option', name);
    item.value = id;
    return item;
  }
  function display(data) {
    const options = data.agents.map(({ id, name }) => option(id, name === id ? id : `${name} · ${id}`));
    if (data.agentId && !data.agents.some(agent => agent.id === data.agentId)) {
      const missing = option(data.agentId, `${data.agentId} · 暂不可用，可解除绑定`);
      missing.disabled = true;
      options.push(missing);
    }
    director.replaceChildren(option('', data.agentId ? '解除绑定' : '未绑定'), ...options);
    director.value = data.agentId ?? '';
    settings = data;
  }
  async function update(saving) {
    controls(true);
    status.textContent = saving ? '正在保存…' : '正在读取…';
    try {
      const init = saving ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: director.value || null, expectedRevision: settings.revision }),
      } : { method: 'GET', cache: 'no-store' };
      const response = await request('/settings/horizons', { ...init, signal });
      if (!response.ok) throw Object.assign(new Error(), { status: response.status });
      const data = await response.json();
      if (signal.aborted) return;
      if (data?.ok !== true || !Number.isSafeInteger(data.revision) || !Array.isArray(data.agents)) throw new Error();
      display(data);
      status.textContent = data.cleanupPending ? '绑定变更已保存。部分旧任务未确认结清，旧助手不能再读取回信。'
        : saving ? (data.agentId ? '绑定已保存。' : '已解除绑定。')
        : data.agents.length ? '' : '助手列表暂不可用或没有公开助手。';
    } catch (error) {
      if (signal.aborted) return;
      settings = null;
      if (error?.status === 409) status.textContent = '绑定已更改，请重新读取后再编辑。';
      else if ([401, 403].includes(error?.status)) status.textContent = saving && director.value
        ? '保存请求被拒绝。请确认所选原生助手仍公开且已启用，再从本机 Hana 设置页重新读取。'
        : '访问被拒绝。请在本机 Hana 中重新打开设置页，再重新读取。';
      else if (error?.status === 503) status.textContent = '研究视野设置暂不可用。请检查助手列表和应用存储，稍后重新读取再试。';
      else if (error?.status === 400) status.textContent = '绑定信息无效，请重新读取后再选择助手。';
      else status.textContent = saving ? '无法确认保存结果，请先重新读取并核对绑定，不要重复提交。'
        : '无法读取研究视野设置，请检查连接后重新读取。';
    } finally {
      if (!signal.aborted) controls(false);
    }
  }
  director.addEventListener('change', () => {
    status.textContent = '尚未保存。';
    controls(false);
  });
  save.addEventListener('click', () => void update(true));
  reload.addEventListener('click', () => void update(false));
  void update(false);
  return { destroy() { controller.abort(); section.remove(); } };
}

function confirmation(node, message, action) {
  const label = node('label');
  const check = node('input');
  check.type = 'checkbox';
  label.append(check, message);
  const button = node('button', action);
  button.type = 'button';
  button.disabled = true;
  check.addEventListener('change', () => { button.disabled = !check.checked; });
  return { label, check, button };
}

function backupSettings(node, send, signal) {
  const details = node('details');
  const download = node('button', '下载 JSON 备份');
  download.type = 'button';
  const fileLabel = node('label', '选择备份（JSON，最大 16 MiB）');
  const file = node('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  fileLabel.append(file);
  const status = node('p', '', 'tex-status');
  status.setAttribute('role', 'status');
  const { label, check, button } = confirmation(node, '我已核对备份，确认恢复到空档案', '确认恢复');
  const confirm = node('div');
  const checksum = node('p', '', 'tex-status');
  confirm.append(checksum, label, button);
  confirm.hidden = true;
  details.append(node('summary', '备份与隔离恢复'),
    node('p', '备份含研究内容，请妥善保管。仅可恢复到空档案，不会覆盖已有内容。恢复不更改 Director 绑定或自主活动设置。', 'tex-desc'),
    download, fileLabel, status, confirm);

  function validate(data) {
    if (data?.format !== 'hana-math-horizons' || data.schemaVersion !== 1 || !data.state
        || typeof data.state !== 'object' || typeof data.checksum !== 'string' || !data.checksum.trim()) throw new Error();
  }
  let raw = null;
  async function run(action) {
    if (signal.aborted || file.disabled || (action === 'restore' && (!raw || !check.checked))) return;
    file.disabled = download.disabled = check.disabled = button.disabled = true;
    check.checked = false;
    confirm.hidden = true;
    try {
      if (action === 'select') {
        raw = null;
        const selected = file.files[0];
        if (!selected || !/\.json$/i.test(selected.name) || selected.size > 16 * 1024 * 1024) {
          status.textContent = '请选择不超过 16 MiB 的 JSON 文件。';
          return;
        }
        status.textContent = '正在读取备份…';
        const text = await selected.text();
        if (signal.aborted) return;
        const data = JSON.parse(text);
        validate(data);
        raw = text;
        status.textContent = '';
        checksum.textContent = `备份校验值：${data.checksum}`;
      } else if (action === 'backup') {
        status.textContent = '正在准备下载…';
        const data = await send('backup');
        if (signal.aborted) return;
        validate(data);
        const link = node('a');
        const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
        try {
          link.href = url;
          link.download = 'hana-math-horizons.json';
          details.append(link);
          link.click();
          status.textContent = '已请求下载备份。';
        } finally {
          link.remove();
          const timer = setTimeout(revoke, 5000);
          function revoke() {
            clearTimeout(timer);
            signal.removeEventListener('abort', revoke);
            URL.revokeObjectURL(url);
          }
          signal.addEventListener('abort', revoke, { once: true });
        }
      } else {
        status.textContent = '正在恢复…';
        const result = await send('restore', raw);
        if (signal.aborted) return;
        if (![result.restored, result.needsReview].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error();
        status.textContent = `已恢复 ${result.restored} 条记录，需复核 ${result.needsReview} 项主张。`;
      }
    } catch (error) {
      if (signal.aborted) return;
      if (action === 'select') status.textContent = '无法读取，请选择有效的研究视野 JSON 备份。';
      else if ([401, 403].includes(error?.status)) status.textContent = '请求被拒绝，请在本机 Hana 中重新打开设置页。';
      else if (error?.status === 503) status.textContent = action === 'restore'
        ? '恢复服务暂不可用，请先核对档案，不要重复提交。' : '备份服务暂不可用，请检查应用存储后重试。';
      else if (action === 'backup') status.textContent = error.status === 413 ? '备份超过 16 MiB，无法下载。' : '暂时无法下载备份，请稍后重试。';
      else status.textContent = error.status === 409 ? '恢复冲突：请确认档案为空。'
        : [400, 413, 422].includes(error.status) ? '备份未通过校验，请检查文件及大小。' : '无法确认恢复结果，请先核对档案，不要重复提交。';
    } finally {
      if (!signal.aborted) {
        if (action === 'restore') raw = null;
        if (!raw) file.value = '';
        confirm.hidden = !raw;
        file.disabled = download.disabled = check.disabled = false;
      }
    }
  }
  download.addEventListener('click', () => void run('backup'));
  file.addEventListener('change', () => void run('select'));
  button.addEventListener('click', () => void run('restore'));
  return details;
}
