export const kinds = {
  inspiration: { key: 'inspirationId', label: '灵感' },
  aspiration: { key: 'aspirationId', label: '野望' },
  nomination: { key: 'nominationId', label: '提名' },
  candidate: { key: 'candidateGoalId', label: '候选问题' },
};
export const limit = 30;

export function idOf(row) {
  return row?.[kinds[row?.kind]?.key];
}

function entry(row) {
  return Object.hasOwn(kinds, row?.kind) && typeof idOf(row) === 'string' && idOf(row) && typeof row.body === 'string';
}

function anchor(row) {
  return { kind: row.kind, id: idOf(row), top: 0, expanded: [] };
}

export function createReader(fetchApi, render, { selection, wide = () => false } = {}) {
  let location = selection ?? { kind: 'inspiration', query: '', offset: 0, path: [], listTop: 0 };
  let page = { items: [], total: 0 };
  let generation = 0;
  // A pick is a lookup key, never a cached summary or proof.
  const picks = new Map();

  function show(phase, detail = null, alertTotal = 0) {
    render({ ...location, ...page, phase, detail, alertTotal });
  }

  async function get(route, params) {
    const suffix = params ? `?${new URLSearchParams(params)}` : '';
    const res = await fetchApi(`/horizons/api/${route}${suffix}`, { method: 'GET', cache: 'no-store' });
    if (!res.ok) throw new Error('Archive unavailable', { cause: res.status });
    return res.json();
  }

  async function read({ kind, id }) {
    const detail = await get('get', { [kinds[kind].key]: id });
    if (!entry(detail) || detail.kind !== kind || idOf(detail) !== id
        || (detail.related != null && !detail.related.every(entry))) throw new Error('Invalid detail');
    return detail;
  }

  function fail(request, error, { resetAll = false } = {}) {
    if (request !== generation) return;
    ++generation;
    const denied = [401, 403].includes(error?.cause);
    if (denied || resetAll) {
      picks.clear();
      page = { items: [], total: 0 };
      location = { kind: location.kind, query: '', offset: 0, path: [], listTop: 0 };
    }
    show(denied ? 'denied' : 'unavailable');
  }

  async function load(search) {
    const request = ++generation;
    try {
      if (search) {
        page = { items: [], total: 0 };
        show('searching');
        const { kind, query, offset, nominationStatus, relatedTo } = location;
        const result = await get('search', { kind, query, offset, limit,
          ...(nominationStatus && { nominationStatus }), ...(relatedTo && { relatedTo }) });
        if (request !== generation) return;
        if (!Array.isArray(result.items) || !result.items.every(row => entry(row) && row.kind === kind)
            || !Number.isSafeInteger(result.total) || result.total < 0) throw new Error('Invalid results');
        page = { items: result.items, total: result.total };
        if (!page.items.length && !location.path.some(target => target.panel)) location.path = [];
        if (page.items.length && !location.path.length && wide()) location.path = [anchor(page.items[0])];
      }
      const target = location.path.at(-1);
      if (!target) return show('ready');
      show('reading');
      let detail;
      if (target.panel === 'compare') {
        detail = await Promise.all(Array.from(picks, ([id, kind]) => read({ id, kind })));
      } else if (target.panel === 'alerts') {
        const offset = target.offset ??= 0;
        const { items, total } = await get('alerts', offset ? { offset, limit } : undefined);
        if (request !== generation) return;
        if (!Array.isArray(items) || items.length > limit || !Number.isSafeInteger(total) || total < 0
            || (items.length && offset + items.length > total) || !items.every(item => Object.hasOwn(kinds, item?.kind)
            && typeof item.id === 'string' && item.id && typeof item.cause === 'string'
            && Number.isSafeInteger(item.version))) throw new Error('Invalid alerts');
        return show('ready', items, total);
      } else detail = await read(target);
      if (request === generation) show('ready', detail);
    } catch (error) {
      fail(request, error, { resetAll: Boolean(search) });
    }
  }

  function search(kind, query = '', offset = 0, { nominationStatus, relatedTo } = location) {
    location = { kind, query: query.trim(), offset, path: [], listTop: 0,
      ...(kind === 'nomination' && nominationStatus && { nominationStatus }), ...(relatedTo && { relatedTo }) };
    return load(true);
  }

  return {
    get selection() { return location; },
    refresh: () => load(true),
    search,
    get pickCount() { return picks.size; },
    picked: row => picks.has(idOf(row)),
    pick(row, checked) {
      if (checked) picks.set(idOf(row), row.kind);
      else picks.delete(idOf(row));
    },
    clearPicks() { picks.clear(); },
    panel(panel) {
      location.path.push({ panel, top: 0, expanded: [] });
      return load(false);
    },
    alertPage(delta) {
      const target = location.path.at(-1);
      if (target?.panel !== 'alerts') return;
      target.offset = Math.max(0, target.offset + delta * limit);
      target.top = 0;
      return load(false);
    },
    async exportMarkdown(download) {
      const target = location.path.at(-1);
      if (!['inspiration', 'aspiration'].includes(target?.kind)) return;
      const request = generation;
      try {
        const { filename, markdown } = await get('export', { [kinds[target.kind].key]: target.id });
        if (request !== generation) return;
        if (typeof filename !== 'string' || !/^[^./\\\x00-\x1f][^/\\\x00-\x1f]*\.md$/i.test(filename)
            || typeof markdown !== 'string') throw new Error('Invalid export');
        download(filename, markdown);
      } catch (error) {
        fail(request, error);
      }
    },
    page: delta => search(location.kind, location.query, Math.max(0, location.offset + delta * limit)),
    open(row) { location.path = [anchor(row)]; return load(false); },
    follow(row) { location.path.push(anchor(row)); return load(false); },
    back() { location.path.pop(); return load(false); },
    hide() {
      ++generation;
      page = { items: [], total: 0 };
      show('hidden');
    },
  };
}
