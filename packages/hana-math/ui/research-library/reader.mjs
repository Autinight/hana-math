import { renderMarkdownMath } from '../dashboard/app.js';

const states = {
  active: '进行中', paused: '已暂停', blocked: '受阻', completed: '已结题',
  stopped: '已停止', superseded: '已接替', idle: '未启动', unmanaged: '未启动',
};

export const rowId = row => row.artifactId || row.projectId;
const label = row => row.artifactId
  ? (row.artifactKind === 'goal_proof' ? '原题证明' : '独立成果')
  : states[row.state] || row.state;

export function filterDirectory(catalog, query) {
  const q = query.trim().toLowerCase();
  if (!q) return catalog;
  const matches = row => [row.title, row.projectId, row.artifactId, row.brief, row.sourceTitle, label(row)]
    .some(value => value?.toLowerCase().includes(q));
  const artifacts = catalog.artifacts.filter(matches);
  const sources = new Set(artifacts.map(row => row.projectId));
  return { projects: catalog.projects.filter(row => matches(row) || sources.has(row.projectId)), artifacts };
}

export function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function button(text, onclick, style = 'link') {
  const el = node('button', style, text);
  el.type = 'button';
  el.onclick = onclick;
  return el;
}

export function directoryItem(row, select) {
  const item = button('', select, 'directory-item');
  const project = row.projectId.replace(/^project-/, '').slice(0, 8);
  const ids = row.artifactId ? '成果 ' + row.artifactId + '  ·  来源项目 ' + project : '项目 ' + project;
  item.append(node('strong', '', row.title), node('small', row.state ? 'state-' + row.state : '', label(row)),
    node('small', 'ref', ids), node('small', 'brief', row.artifactId ? row.sourceTitle || '来源项目已归档' : row.brief));
  item.title = row.title + '\n' + rowId(row);
  return item;
}

function markdown(value) {
  const el = node('div');
  renderMarkdownMath(el, value);
  return el;
}

function section(heading, ...actions) {
  const el = node('section');
  const header = node('div', 'section-title');
  header.append(node('h3', '', heading), ...actions);
  el.append(header);
  return el;
}

function fold(title, content) {
  const el = node('details');
  el.append(node('summary', '', title), content);
  return el;
}

function roots(row, field) {
  const group = node('div');
  for (const [i, root] of row.roots.entries()) {
    const part = node('div', 'root');
    if (row.roots.length > 1) part.append(node('small', '', '结论 ' + (i + 1)));
    part.append(markdown(root[field]));
    group.append(part);
  }
  return group;
}

export function renderEntry(reader, row, { select, back, change, copy, open }) {
  const artifact = Boolean(row.artifactId);
  const edited = artifact ? row.description : row.original !== undefined;
  const actions = node('div', 'library-actions');
  const date = row.createdAt || row.updatedAt;
  const meta = node('span', 'meta');
  meta.append(node('span', row.state ? 'state-' + row.state : '', label(row)));
  if (date) meta.append(' · ' + new Date(date).toLocaleDateString('zh-CN') + (artifact ? ' 提取' : ' 更新'));
  const locate = row.sourceArchived ? '在归档看板定位' : '在看板定位';
  const archive = button(row.archived ? '移出归档' : artifact ? '归档成果' : '归档项目',
    () => change(row, row.archived ? 'restore' : 'archive'), 'secondary');
  if (!row.archived) archive.title = artifact ? '只归档这项成果，来源项目和其他成果不变' : '只归档项目，成果和研究状态不变';
  actions.append(meta, archive,
    button((artifact ? locate : '打开看板') + ' ↗', () => open(row), 'primary'));
  const ids = node('div', 'ids');
  function identifier(name, value) {
    const el = button(name + ' ' + value, () => copy(value, name + ' ID 已复制'), 'id-copy');
    el.title = '复制' + name + ' ID';
    ids.append(el);
  }
  if (artifact) identifier('成果', row.artifactId);
  identifier(artifact ? '来源项目' : '项目', row.projectId);
  reader.replaceChildren(button('‹ 返回目录', back), actions, node('h2', '', row.title), ids);
  reader.firstChild.id = 'return-list';
  if (artifact) {
    ids.append(button(row.sourceArchived ? '查阅归档项目 ›' : row.sourceTitle + ' ›',
      () => select({ projectId: row.projectId, archived: row.sourceArchived })));
    if (row.validity !== 'valid') {
      reader.append(node('div', 'warning', row.validity === 'invalid'
        ? '此证明已失效。下方保留提取时的原文。' : '暂时无法核对来源。下方保留提取时的原文。'));
    }
  }

  function director(topic) {
    const verb = topic === '研究档案' ? '整理' : '改写';
    const action = button('请 Director ' + verb, () => {
      const ref = [row.projectId, row.artifactId].filter(Boolean).join('，成果 ');
      const message = '请使用 research-library Skill 和 math_library，' +
        (row.archived ? '查阅已归档条目并' : '') + verb + topic + '。项目 ' + ref + '。';
      return copy(message, '整理请求已复制，请粘贴到 Director 会话');
    });
    action.title = '复制请求，粘贴到 Director 会话';
    return action;
  }
  const topic = artifact ? '成果描述' : '问题描述';
  const original = artifact ? row.roots.length + ' 条根 Fact 的陈述' : '立项原题';
  const description = section(topic, director(topic));
  description.querySelector('h3').append(node('small', '', edited ? '已整理' : original));
  if (edited) {
    const source = fold('查看' + original, artifact ? roots(row, 'statement') : markdown(row.original));
    source.append(button('恢复原文', () => change(row, 'reset_description')));
    description.append(markdown(row.description), source);
  } else description.append(artifact ? roots(row, 'statement') : markdown(row.description));
  reader.append(description);
  if (artifact) {
    const proof = fold('查看证明', roots(row, 'proof'));
    proof.id = 'library-proof';
    reader.append(proof);
  } else {
    const dossier = section('研究档案', director('研究档案'));
    dossier.append(row.dossier ? markdown(row.dossier) : node('p', 'empty', '尚未整理研究档案'));
    const results = section('源自此项目的成果');
    if (!row.artifacts.length) results.append(node('p', 'empty', '暂无证明成果'));
    for (const result of row.artifacts) {
      const link = button(result.title, () => select(result), 'related');
      link.append(node('small', 'ref', (result.archived ? '已归档 · ' : '') + result.artifactId + ' ›'));
      results.append(link);
    }
    reader.append(dossier, results);
  }
}
