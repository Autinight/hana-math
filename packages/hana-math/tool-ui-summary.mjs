import { researchOperations } from './research-bindings.mjs';
import { teamBase } from './tool-contracts.mjs';

// Zero-token UI summary decoration for Hana Host tool rows.
// Only touches `result.details` (never `result.content`, never model schemas).
// Populates both `details.summary` (forward-compatible native field) and
// `details.locations` (rendered as plain muted text in Hana 1.6.x when
// `openable` is omitted).

const MAX_SUMMARY_CHARS = 128;

function isPlain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function own(obj, key) {
  if (!isPlain(obj)) return undefined;
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  return desc && Object.hasOwn(desc, 'value') ? desc.value : undefined;
}

function cleanText(value, max = 48) {
  if (typeof value !== 'string') return '';
  const single = value.replace(/\s+/g, ' ').trim();
  if (!single) return '';
  return single.length <= max ? single : `${single.slice(0, Math.max(1, max - 1))}…`;
}

function shortHex(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return /^[a-f0-9]{16}$/i.test(trimmed) ? trimmed.slice(0, 8) : cleanText(trimmed, 24);
}

function shortProject(value) {
  if (typeof value !== 'string') return '';
  const m = /^project-([a-z0-9]{4,8})/i.exec(value.trim());
  return m ? `#${m[1]}` : cleanText(value, 20);
}

function countArray(obj, key) {
  const arr = own(obj, key);
  return Array.isArray(arr) ? arr.length : null;
}

function countGmSearchResults(details) {
  const byKind = own(details, 'results_by_kind');
  if (!isPlain(byKind)) return null;
  let total = 0;
  for (const key of Object.keys(byKind)) {
    const rows = own(byKind, key);
    if (Array.isArray(rows)) total += rows.length;
  }
  return total;
}

function extractFactStatement(details) {
  const direct = cleanText(own(details, 'statement'), 44);
  if (direct) return direct;
  const fact = own(details, 'fact');
  const fromFact = cleanText(own(fact, 'statement'), 44);
  if (fromFact) return fromFact;
  const md = own(details, 'markdown') ?? own(fact, 'markdown');
  if (typeof md === 'string') {
    const body = md.replace(/^---[\s\S]*?---\s*/, '');
    const firstHeadingOrLine = body.split('\n').map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean);
    if (firstHeadingOrLine) return cleanText(firstHeadingOrLine, 44);
  }
  return '';
}

function formatErrorTag(details) {
  const err = own(details, 'error');
  const code = typeof err === 'string' ? err : own(err, 'code');
  return typeof code === 'string' && code.trim() ? cleanText(code, 36) : 'error';
}

export function formatToolUiSummary(name, rawInput, details, isError = false) {
  const toolName = typeof name === 'string' ? name.trim() : '';
  if (!toolName) return '';
  const input = isPlain(rawInput) ? rawInput : {};
  const d = isPlain(details) ? details : {};
  const action = cleanText(own(input, 'action'), 24);
  const parts = [toolName];

  const operation = own(researchOperations, toolName) ?? own(teamBase, toolName) ?? toolName;
  switch (operation) {
    case 'fact_submit': {
      if (isError) {
        parts.push(`提交失败 (${formatErrorTag(d)})`);
        break;
      }
      const stmt = cleanText(own(input, 'statement'), 48);
      if (own(d, 'pending') === true) {
        const subId = cleanText(own(d, 'submissionId') ?? own(d, 'submission_id'), 20);
        parts.push(subId ? `提交证明 → 待验证 (${subId})` : '提交证明 → 待验证');
      } else if (own(d, 'accepted') === true) {
        const fid = shortHex(own(d, 'fact_id'));
        parts.push(fid ? `证明通过 (${fid})` : '证明通过');
      } else {
        parts.push('提交证明');
      }
      if (stmt) parts.push(stmt);
      break;
    }
    case 'fact_get': {
      const fid = shortHex(own(input, 'fact_id'));
      parts.push(fid ? `读定理 ${fid}` : '读定理');
      const stmt = !isError ? extractFactStatement(d) : '';
      if (stmt) parts.push(stmt);
      break;
    }
    case 'fact_search': {
      const q = cleanText(own(input, 'query'), 36);
      const count = !isError ? countArray(d, 'results') : null;
      parts.push(q ? `搜定理 "${q}"` : '搜定理');
      if (count !== null) parts.push(`${count} 条`);
      break;
    }
    case 'fact_graph_map': {
      const counts = own(d, 'counts');
      const facts = own(counts, 'facts') ?? countArray(d, 'facts');
      const activeSg = own(counts, 'activeSubgoals') ?? countArray(d, 'activeSubgoals');
      if (!isError && Number.isInteger(facts) && Number.isInteger(activeSg)) {
        parts.push(`图谱总览 (${facts} 定理 · ${activeSg} 活跃子目标)`);
      } else {
        parts.push('图谱总览');
      }
      break;
    }
    case 'graph_neighbors': {
      const anchor = shortHex(own(input, 'anchorId'));
      const depth = own(input, 'depth');
      const counts = own(d, 'counts');
      const label = anchor ? `查邻域 ${anchor}` : '查邻域';
      parts.push(Number.isInteger(depth) ? `${label} (d=${depth})` : label);
      if (!isError && isPlain(counts)) {
        const f = own(counts, 'facts'), m = own(counts, 'memories'), sg = own(counts, 'subgoals');
        if (Number.isInteger(f) && Number.isInteger(m)) {
          parts.push(`${f} 定理 · ${sg ?? 0} 子目标 · ${m} 记忆`);
        }
      }
      break;
    }
    case 'fact_revoke': {
      const fid = shortHex(own(input, 'fact_id'));
      const reason = cleanText(own(input, 'reason'), 40);
      parts.push(fid ? `撤销定理 ${fid}` : '撤销定理');
      if (reason) parts.push(reason);
      break;
    }
    case 'fact_prune': {
      const n = !isError ? countArray(d, 'pruned') : countArray(input, 'fact_ids');
      const reason = cleanText(own(input, 'reason'), 36);
      parts.push(n !== null ? `剪枝折叠 ${n} 条定理` : '剪枝折叠定理');
      if (reason) parts.push(reason);
      break;
    }
    case 'fact_unprune': {
      const n = !isError ? countArray(d, 'unpruned') : countArray(input, 'fact_ids');
      parts.push(n !== null ? `恢复已剪枝定理 ${n} 条` : '恢复已剪枝定理');
      break;
    }
    case 'fact_closure': {
      const size = !isError ? own(d, 'size') : null;
      const depth = !isError ? own(d, 'depth') : null;
      parts.push(Number.isInteger(size) ? `查证明闭包 (${size} 定理 · 深度 ${depth ?? '?'})` : '查证明闭包');
      break;
    }
    case 'fact_diff': {
      const sh = !isError ? own(d, 'shared_count') : null;
      const lo = !isError ? own(d, 'left_only_count') : null;
      const ro = !isError ? own(d, 'right_only_count') : null;
      parts.push(Number.isInteger(sh) ? `比对路线 (共享 ${sh} · 左独有 ${lo ?? 0} · 右独有 ${ro ?? 0})` : '比对证明路线');
      break;
    }
    case 'fact_prune_preview': {
      const n = !isError ? own(d, 'count') : null;
      parts.push(Number.isInteger(n) ? `剪枝预览 (${n} 条可折叠)` : '剪枝预览');
      if (!isError) {
        const blocked = countArray(d, 'blocked_by_dependents'), seeds = countArray(d, 'blocked_seeds');
        if (blocked) parts.push(`${blocked} 条仍被引用`);
        if (seeds) parts.push(`${seeds} 条只读基座`);
        if (own(d, 'requires_batching') === true) parts.push('需分批');
        if (own(d, 'truncated') === true) parts.push('部分提示已省略');
      }
      break;
    }
    case 'fact_frontier': {
      const fc = !isError ? own(d, 'frontier_count') : null;
      parts.push(Number.isInteger(fc) ? `查研究前沿 (${fc} 条极大定理)` : '查研究前沿');
      break;
    }
    case 'fact_pruned_search': {
      const q = cleanText(own(input, 'query'), 32);
      const count = !isError ? countArray(d, 'results') : null;
      parts.push(q ? `搜已剪枝库 "${q}"` : '搜已剪枝库');
      if (count !== null) parts.push(`${count} 条`);
      break;
    }
    case 'gm_add': {
      const kind = cleanText(own(input, 'kind'), 20);
      const claim = cleanText(own(input, 'claim'), 54);
      parts.push(kind ? `记全局记忆 [${kind}]` : '记全局记忆');
      if (claim) parts.push(claim);
      break;
    }
    case 'gm_search': {
      const q = cleanText(own(input, 'query'), 36);
      const count = !isError ? countGmSearchResults(d) : null;
      parts.push(q ? `搜全局记忆 "${q}"` : '搜全局记忆');
      if (count !== null) parts.push(`${count} 条`);
      break;
    }
    case 'gm_recent': {
      const subgoal = cleanText(own(input, 'subgoal'), 24);
      const author = cleanText(own(input, 'author'), 16);
      const tags = [subgoal, author].filter(Boolean).join('/');
      parts.push(tags ? `最近全局记忆 (${tags})` : '最近全局记忆');
      const returned = !isError ? (own(d, 'returned') ?? countArray(d, 'entries')) : null;
      if (Number.isInteger(returned)) parts.push(`${returned} 条`);
      break;
    }
    case 'gm_get': {
      const id = shortHex(own(input, 'id'));
      parts.push(id ? `读全局记忆 ${id}` : '读全局记忆');
      const entry = !isError ? own(d, 'entry') : null;
      const claim = cleanText(own(entry, 'claim'), 44);
      if (claim) parts.push(claim);
      break;
    }
    case 'math_worker_context': {
      const section = cleanText(own(input, 'section'), 20);
      const symbol = cleanText(own(input, 'symbol'), 24);
      parts.push(section ? `读上下文 ${section}` : '读上下文');
      if (symbol) parts.push(symbol);
      break;
    }
    case 'math_local_memory': {
      const q = cleanText(own(input, 'query'), 32);
      const txt = cleanText(own(input, 'text'), 44);
      parts.push(action ? `私有笔记 ${action}` : '私有笔记');
      if (q) parts.push(`"${q}"`);
      else if (txt) parts.push(txt);
      else if (!isError && action === 'read') {
        const returned = own(d, 'returned') ?? countArray(d, 'entries');
        if (Number.isInteger(returned)) parts.push(`${returned} 条`);
      }
      break;
    }
    case 'math_subgoal_read':
    case 'math_subgoal': {
      const sgId = cleanText(own(input, 'subgoalId'), 32);
      const title = cleanText(own(input, 'title') ?? own(own(d, 'subgoal'), 'title'), 40);
      const status = cleanText(own(input, 'status'), 16);
      parts.push(action ? `子目标 ${action}` : '子目标');
      if (sgId) parts.push(sgId);
      else if (status) parts.push(`(${status})`);
      if (title) parts.push(title);
      else if (!isError && action === 'list') {
        const total = own(own(d, 'counts'), 'total') ?? countArray(d, 'subgoals');
        if (Number.isInteger(total)) parts.push(`${total} 个`);
      }
      break;
    }
    case 'math_assign': {
      const worker = cleanText(own(input, 'researcher') ?? own(input, 'workerId'), 32);
      const sgId = cleanText(own(input, 'subgoalId'), 28);
      const title = cleanText(own(input, 'displayTitle') ?? own(input, 'task'), 40);
      parts.push(worker ? `派活 ${worker}` : '派活');
      if (sgId) parts.push(`→ ${sgId}`);
      if (title) parts.push(title);
      break;
    }
    case 'math_explore': {
      const label = cleanText(own(input, 'label'), 36);
      const expId = cleanText(own(input, 'exploreId'), 24);
      parts.push(action ? `探索员 ${action}` : '探索员');
      if (label) parts.push(label);
      else if (expId) parts.push(expId);
      break;
    }
    case 'math_reference_read': {
      const q = cleanText(own(input, 'query'), 32);
      const fid = shortHex(own(input, 'factId') ?? own(input, 'anchorId') ?? own(input, 'id'));
      parts.push(action ? `参考项目 ${action}` : '参考项目');
      if (q) parts.push(`"${q}"`);
      else if (fid) parts.push(fid);
      break;
    }
    case 'search_arxiv_theorems': {
      const q = cleanText(own(input, 'query'), 40);
      const count = !isError ? (countArray(d, 'results') ?? countArray(d, 'theorems')) : null;
      parts.push(q ? `搜 arXiv "${q}"` : '搜 arXiv');
      if (count !== null) parts.push(`${count} 条`);
      break;
    }
    case 'math_worker_handoff': {
      const status = cleanText(own(input, 'status'), 16);
      const sg = cleanText(own(d, 'subgoalId'), 28);
      const summary = cleanText(own(input, 'summary'), 44);
      parts.push(status ? `交卷 [${status}]` : '交卷');
      if (sg) parts.push(sg);
      if (summary) parts.push(summary);
      break;
    }
    case 'math_verification_report': {
      const verdict = cleanText(own(input, 'verdict'), 16);
      const report = own(input, 'verification_report');
      const summary = cleanText(own(report, 'summary'), 48);
      parts.push(verdict ? `审查结论 ${verdict}` : '审查结论');
      if (summary) parts.push(summary);
      break;
    }
    case 'math_researcher':
    case 'math_staffing':
    case 'math_settings':
    case 'math_horizons':
    case 'math_horizons_write':
    case 'math_horizons_curate':
    case 'math_horizons_sources':
    case 'math_horizons_handoff':
    case 'math_horizons_dialogue':
      // Search text and mathematical content stay out of activity summaries.
      if (action) parts.push(action);
      break;
    case 'math_project':
    case 'math_legacy_workers':
    case 'math_project_main': {
      const worker = cleanText(own(input, 'researcher') ?? own(input, 'workerId'), 32);
      const title = cleanText(own(input, 'title'), 36);
      const proj = shortProject(own(input, 'projectId'));
      if (action === 'set_research_mode') {
        const mode = own(d, 'researchMode') ?? own(input, 'researchMode');
        parts.push(mode === 'focused' ? '设置研究模式：钻研攻坚' : mode === 'default' ? '设置研究模式：默认模式' : '设置研究模式');
        if (proj) parts.push(proj);
        break;
      }
      if (action === 'configure_workers') {
        const count = own(d, 'workerCount') ?? own(input, 'workers');
        parts.push(Number.isInteger(count) ? `配置 Worker (${count} 槽位)` : '配置 Worker');
        if (proj) parts.push(proj);
        break;
      }
      if (action) parts.push(action);
      if (worker) parts.push(worker);
      if (title) parts.push(title);
      else if (proj) parts.push(proj);
      break;
    }
    case 'math_goal':
    case 'math_goal_main': {
      const proj = shortProject(own(input, 'projectId'));
      if (action) parts.push(action);
      if (proj) parts.push(proj);
      const fids = own(input, 'factIds');
      if (Array.isArray(fids) && fids.length > 0) parts.push(`${fids.length} facts`);
      break;
    }
    case 'math_refiner':
    case 'math_team_refinement':
    case 'math_proof_refinement': {
      const proj = shortProject(own(input, 'projectId'));
      const branch = cleanText(own(input, 'branchId') ?? own(input, 'name'), 24);
      const task = cleanText(own(input, 'taskId'), 24);
      if (action) parts.push(action);
      if (branch) parts.push(branch);
      if (task) parts.push(task);
      if (proj) parts.push(proj);
      break;
    }
    default: {
      if (action) parts.push(action);
      const hint = cleanText(
        own(input, 'title') ?? own(input, 'label') ?? own(input, 'query')
        ?? own(input, 'paperId') ?? own(input, 'runId'),
        36,
      );
      if (hint) parts.push(hint);
      break;
    }
  }

  if (isError && operation !== 'fact_submit') {
    parts.push(`✗ ${formatErrorTag(d)}`);
  }

  return cleanText(parts.join(' · '), MAX_SUMMARY_CHARS);
}

export function attachToolUiSummary(name, rawInput, result) {
  try {
    if (!isPlain(result) || !isPlain(result.details)) return result;
    const summary = formatToolUiSummary(name, rawInput, result.details, result.isError === true);
    if (!summary) return result;
    const existingLocations = own(result.details, 'locations');
    const existingSummary = own(result.details, 'summary');
    const nextDetails = {
      ...result.details,
      ...(existingSummary === undefined ? { summary } : {}),
      ...(existingLocations === undefined ? { locations: [{ path: summary }] } : {}),
    };
    return { ...result, details: nextDetails };
  } catch {
    return result;
  }
}
