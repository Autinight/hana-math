export function mountHorizonSettings(root, request) {
  const node = (tag, text = '', className = '') => {
    const element = root.ownerDocument.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const section = node('section', '', 'member-group tex-group horizons-settings');
  const director = node('select');
  const projects = node('textarea');
  const save = node('button', '保存授权');
  const reload = node('button', '重新读取');
  const status = node('p', '', 'tex-status');
  const directorLabel = node('label', 'Director · 原生助手');
  const projectLabel = node('label', '授权来源项目 ID');
  const actions = node('div', '', 'tex-actions');
  save.type = reload.type = 'button';
  projects.rows = 3;
  projects.placeholder = 'project-example';
  projects.spellcheck = false;
  status.setAttribute('role', 'status');
  directorLabel.append(director);
  projectLabel.append(projects);
  actions.append(save, reload);
  section.append(node('h2', '研究视野', 'group-heading'),
    node('p', '换任或解绑后，原助手的专属权限随保存失效。不会更改 Hana 的自主活动设置。', 'tex-desc'),
    directorLabel, projectLabel,
    node('p', '每行一个项目 ID，也可用逗号分隔。留空不授权任何项目。', 'tex-desc'), actions, status);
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
  section.append(handoffSettings(node, send, signal), backupSettings(node, send, signal));
  let settings = null;
  const selectable = () => settings?.agents.some(agent => agent.id === director.value);
  function controls(busy) {
    reload.disabled = busy;
    director.disabled = busy || !settings;
    projects.disabled = director.disabled || !selectable();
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
    projects.value = data.projectIds.join('\n');
    settings = data;
  }
  async function update(saving) {
    controls(true);
    status.textContent = saving ? '正在保存…' : '正在读取…';
    try {
      const init = saving ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: director.value || null, expectedRevision: settings.revision,
          projectIds: director.value ? projects.value.split(/[\s,，]+/).filter(Boolean) : [] }),
      } : { method: 'GET' };
      const response = await request('/settings/horizons', { ...init, signal });
      const data = await response.json();
      if (signal.aborted) return;
      if (!response.ok || !data.ok) {
        if (response.status === 409) {
          settings = null;
          status.textContent = '授权已更改，请重新读取后再编辑。';
          return;
        }
        if (response.status === 400 || response.status === 413) {
          status.textContent = '请检查项目 ID 的格式与数量，最多可填 200 项。';
          return;
        }
        throw new Error();
      }
      display(data);
      status.textContent = data.cleanupPending ? '授权变更已保存。部分旧任务未确认结清，旧助手不能再读取回信。'
        : saving ? (data.agentId ? '授权已保存。' : '已解除绑定。')
        : data.agents.length ? '' : '助手列表暂不可用或没有公开助手。';
    } catch {
      if (signal.aborted) return;
      settings = null;
      status.textContent = saving ? '无法确认保存结果，请重新读取。' : '暂时无法读取研究视野设置。';
    } finally {
      if (!signal.aborted) controls(false);
    }
  }
  director.addEventListener('change', () => {
    projects.value = director.value === settings.agentId ? settings.projectIds.join('\n') : '';
    status.textContent = '尚未保存。';
    controls(false);
  });
  projects.addEventListener('input', () => { status.textContent = '尚未保存。'; });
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

function handoffSettings(node, send, signal) {
  const details = node('details');
  const read = node('button', '读取待授权项');
  read.type = 'button';
  const status = node('p', '', 'tex-status');
  status.setAttribute('role', 'status');
  const list = node('fieldset');
  details.append(node('summary', '项目交接 · 单次授权'),
    node('p', '这里只记录决定，不会建项或启动。请在原生助手对话中执行；批准建项后，启动仍须另行授权。', 'tex-desc'),
    read, status, list);

  function item(row) {
    const { handoffId, stage, digest, agentId, candidateGoalId, version, problem, mode, workers } = row;
    const derived = mode === 'derive_new_goal';
    if (!['create', 'start'].includes(stage) || (!derived && mode !== 'create')
        || ![handoffId, digest, agentId, candidateGoalId, problem].every(value => typeof value === 'string' && value.trim())
        || !Number.isInteger(version) || !Number.isInteger(workers) || (stage === 'start' && !row.projectId)
        || (derived && !(row.sourceProjectId && row.sourceArtifactId && row.contentHash))) throw new Error();
    const stageName = stage === 'create' ? '建项' : '启动';
    const card = node('article');
    const sources = (row.sources ?? []).map(source => {
      const claims = source.claims.map(claim => `#${claim.index} ${claim.status}`).join('、');
      return `${source.kind} · ${source.id} · v${source.version}${claims ? ` · 主张 ${claims}` : ''}`;
    });
    const scope = [
      `交接：${handoffId}`,
      `助手：${agentId}`,
      `建项方式：${derived ? '证明派生' : '普通建项'}（${mode}） · Worker 数：${workers}`,
      `参考项目（只读）：${row.referenceProjectIds?.join('、') || '无'}`,
      `问题来源：${sources.join('\n') || '无'}`,
    ];
    if (row.projectId) scope.push(`目标项目：${row.projectId}`);
    if (derived) scope.push(`基座项目：${row.sourceProjectId}`, `固定证明：${row.sourceArtifactId}`, `内容哈希：${row.contentHash}`);
    scope.push(`授权指纹：${digest}`);
    const { label, check, button } = confirmation(node, `我已核对问题版本、来源与资源，仅授权本次${stageName}`, `批准${stageName}`);
    const reject = node('button', '拒绝');
    reject.type = 'button';
    const actions = node('div', '', 'tex-actions');
    actions.append(button, reject);
    card.append(node('strong', `待授权：${stageName} · ${candidateGoalId} · v${version}`),
      node('p', problem, 'handoff-problem'), node('p', scope.join('\n'), 'tex-status'), label, actions);
    function decide(decision) {
      if (!list.contains(card) || (decision === 'approve' && !check.checked)) return;
      void update({ handoffId, stage, digest, decision }, card);
    }
    button.addEventListener('click', () => decide('approve'));
    reject.addEventListener('click', () => decide('reject'));
    return card;
  }

  async function update(decision, card) {
    if (signal.aborted || read.disabled) return;
    read.disabled = list.disabled = true;
    if (!decision) list.replaceChildren();
    status.textContent = decision ? '正在记录决定…' : '正在读取…';
    try {
      const data = decision ? await send('handoffs', JSON.stringify(decision)) : await send('handoffs');
      if (signal.aborted) return;
      if (decision) {
        card.remove();
        status.textContent = decision.decision === 'approve' ? '已记录单次授权，请回到原生助手对话中执行。' : '已拒绝本次请求。';
      } else {
        list.replaceChildren(...data.items.map(item));
        status.textContent = data.items.length ? '' : '没有待授权的交接。';
      }
    } catch (error) {
      if (signal.aborted) return;
      list.replaceChildren();
      status.textContent = error.status === 409 ? '交接或来源已更改，请重新读取后核对。'
        : error.status === 403 ? '无法访问交接，请核对 Director 绑定和来源授权后重新读取。'
        : decision ? '无法确认决定是否已记录，请重新读取后核对。' : '暂时无法读取交接，请稍后重试。';
    } finally {
      if (!signal.aborted) read.disabled = list.disabled = false;
    }
  }
  read.addEventListener('click', () => void update());
  return details;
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
  details.append(node('summary', '备份与隔离恢复 · 仅用户'),
    node('p', '备份含研究内容，请妥善保管。仅可恢复到空档案，且须先解除 Director 绑定。不会覆盖已有内容，不恢复授权或自主活动。', 'tex-desc'),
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
      else if (action === 'backup') status.textContent = error.status === 413 ? '备份超过 16 MiB，无法下载。' : '暂时无法下载备份，请稍后重试。';
      else status.textContent = error.status === 409 ? '恢复冲突：请确认档案为空且已解除 Director 绑定。'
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
