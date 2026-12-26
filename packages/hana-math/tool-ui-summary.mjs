import { researchOperations } from './research-bindings.mjs';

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

  const operation = own(researchOperations, toolName) ?? toolName;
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
    case 'fact_get':
    case 'verifier_fact_get': {
      const fid = shortHex(own(input, 'factId') ?? own(input, 'fact_id'));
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
    case 'main_fact_graph':
    case 'worker_fact_graph':
    case 'refiner_fact_graph': {
      if (action) parts.push(action);
      const fact = shortHex(own(input, 'factId'));
      if (fact) parts.push(fact);
      break;
    }
    case 'fact_revoke': {
      const fid = shortHex(own(input, 'factId'));
      const reason = cleanText(own(input, 'reason'), 40);
      const label = action === 'preview' ? '预览撤销' : action === 'revoke_proof' ? '撤销证明' : '撤销定理';
      parts.push(fid ? `${label} ${fid}` : label);
      if (reason) parts.push(reason);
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
      // Search text and mathematical content stay out of activity summaries.
      if (action) parts.push(action);
      break;
    case 'math_project': {
      const worker = cleanText(own(input, 'researcher'), 32);
      const title = cleanText(own(input, 'title'), 36);
      const proj = shortProject(own(input, 'projectId'));
      if (action === 'set_research_mode') {
        const mode = own(d, 'researchMode') ?? own(input, 'researchMode');
        parts.push(mode === 'focused' ? '设置研究模式：钻研攻坚' : mode === 'default' ? '设置研究模式：默认模式' : '设置研究模式');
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
    case 'goal': {
      const proj = shortProject(own(input, 'projectId'));
      if (action) parts.push(action);
      if (proj) parts.push(proj);
      const fids = own(input, 'factIds');
      if (Array.isArray(fids) && fids.length > 0) parts.push(`${fids.length} facts`);
      break;
    }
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
