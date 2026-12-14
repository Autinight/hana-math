// Zero-cost deterministic session title formatting for Hana Math.
// Pure string/metadata rules only: no I/O, no LLM calls, no extra tokens.

const MAX_SESSION_TITLE_CHARS = 96;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/g;
const LEADING_META_PREFIX = /^(?:problem(?:\s+statement)?|title|subject|topic|task|题目|问题|课题|任务)\s*[:：\-—]\s*/i;

function collapseLine(value) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
}

/** Truncate by Unicode code points so CJK / math symbols / astral planes never split surrogate pairs. */
export function truncateChars(value, maxChars = 32) {
  const clean = collapseLine(value);
  if (!clean) return '';
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : 32;
  const chars = Array.from(clean);
  if (chars.length <= limit) return clean;
  if (limit <= 1) return chars.slice(0, limit).join('');
  return `${chars.slice(0, limit - 1).join('').trimEnd()}…`;
}

/**
 * Deterministic short project anchor from projectId:
 *   project-8f3ca12b-... -> #8f3c
 *   project-demo         -> #demo
 */
export function shortProjectTag(projectId) {
  if (typeof projectId !== 'string') return '';
  const trimmed = projectId.trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(/^project-/i, '');
  const compact = stripped.replace(/[^A-Za-z0-9]/g, '');
  const head = (compact || stripped).slice(0, 4).toLowerCase();
  return head ? `#${head}` : '';
}

/**
 * Compact worker tag:
 *   worker-1 -> W1
 */
export function shortWorkerTag(workerId) {
  if (typeof workerId !== 'string') return '';
  const trimmed = workerId.trim();
  const m = /^worker-(\d+)$/i.exec(trimmed);
  if (m) return `W${m[1]}`;
  return collapseLine(trimmed).slice(0, 12);
}

/**
 * Extract a clean single-line snippet from arbitrary Markdown/plain text (problem, task, statement).
 * Pure string scanning, 0 LLM / I/O cost.
 */
export function extractSnippet(rawText, maxChars = 28) {
  if (typeof rawText !== 'string' || !rawText.trim()) return '';
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  let inFrontmatter = false;
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (i === 0 && trimmed === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---' || trimmed === '...') inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    if (/^[-=*_~]{3,}$/.test(trimmed)) continue;

    let candidate = trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>+\s*/, '')
      .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(LEADING_META_PREFIX, '');
    candidate = collapseLine(candidate);
    if (!candidate) continue;
    return truncateChars(candidate, maxChars);
  }
  return '';
}

/** Resolve a short human-readable project title from an explicit title or PROBLEM text. */
export function extractProjectTitle(problem, explicitTitle = null, maxChars = 28) {
  const explicit = truncateChars(explicitTitle, Math.max(maxChars, 36));
  if (explicit) return explicit;
  return extractSnippet(problem, maxChars) || '数学研究';
}

export function sanitizeSessionTitle(title, maxChars = MAX_SESSION_TITLE_CHARS) {
  const clean = truncateChars(title, maxChars);
  return clean || null;
}

function formatTagged(parts, body, fallbackBody = '') {
  const prefix = parts.map(collapseLine).filter(Boolean).join(' · ');
  const content = collapseLine(body) || collapseLine(fallbackBody);
  if (prefix && content) return sanitizeSessionTitle(`[${prefix}] ${content}`);
  if (prefix) return sanitizeSessionTitle(`[${prefix}]`);
  return sanitizeSessionTitle(content);
}

/** Main project session: [Main · #8f3c] <项目短名> */
export function formatMainSessionTitle({ projectId, title, problem } = {}) {
  const tag = shortProjectTag(projectId);
  const name = extractProjectTitle(problem, title, 28);
  return formatTagged(['Main', tag], name, '数学研究');
}

/** Subproject main session: [Sub · #8f3c/sg-03] <子目标标题> */
export function formatSubprojectMainTitle({ parentProjectId, projectId, subgoalId, subgoalTitle } = {}) {
  const parentTag = shortProjectTag(parentProjectId);
  const selfTag = shortProjectTag(projectId);
  const sg = collapseLine(subgoalId);
  const anchor = parentTag && sg
    ? `${parentTag}/${sg}`
    : (parentTag || (selfTag && sg ? `${selfTag}/${sg}` : (selfTag || sg)));
  const body = extractSnippet(subgoalTitle, 40) || sg || '子项目';
  return formatTagged(['Sub', anchor], body, '子项目');
}

/** Worker (or legacy research main) session: [W1 · <label?> · #8f3c · sg-02] <displayTitle 或 任务首句> */
export function formatWorkerSessionTitle({ projectId, workerId, workerLabel, subgoalId, displayTitle, task, role = 'worker', phase = null } = {}) {
  const tag = shortProjectTag(projectId);
  if (role === 'main') {
    const phaseLabel = phase === 'planning' ? '规划任务' : phase === 'summarizing' ? '汇总结果' : '研究主控';
    return formatTagged(['Main', tag], phaseLabel);
  }
  const wTag = shortWorkerTag(workerId) || 'Worker';
  const wLabel = truncateChars(workerLabel, 18);
  const sg = collapseLine(subgoalId);
  const body = truncateChars(displayTitle, 32) || extractSnippet(task, 32) || '证明任务';
  return formatTagged([wTag, wLabel, tag, sg], body, '证明任务');
}

/** Verifier session: [Verify · #8f3c · W1] <待审命题首句> */
export function formatVerifierSessionTitle({ projectId, workerId, statement, submissionId } = {}) {
  const tag = shortProjectTag(projectId);
  const wTag = shortWorkerTag(workerId);
  const fallback = typeof submissionId === 'string' && submissionId.trim()
    ? submissionId.trim().slice(0, 14)
    : '候选验证';
  const body = extractSnippet(statement, 36) || fallback;
  return formatTagged(['Verify', tag, wTag], body, '候选验证');
}

/** Explorer session: [Explore · #8f3c · sg-02] <label 或 探索首句> */
export function formatExplorerSessionTitle({ projectId, subgoalId, label, task, exploreId } = {}) {
  const tag = shortProjectTag(projectId);
  const sg = collapseLine(subgoalId);
  const body = truncateChars(label, 36) || extractSnippet(task, 36) || collapseLine(exploreId) || '探索调研';
  return formatTagged(['Explore', tag, sg], body, '探索调研');
}

/** Report writer session: [Report · #8f3c] 证明总结 */
export function formatReportSessionTitle({ projectId, reportKind } = {}) {
  const tag = shortProjectTag(projectId);
  const body = !reportKind || reportKind === 'summary' ? '证明总结' : truncateChars(reportKind, 28);
  return formatTagged(['Report', tag], body, '证明总结');
}

/** Paper Studio editor session: [Paper · #8f3c] <论文标题> */
export function formatPaperEditorTitle({ paperId, title, sourceProjectId } = {}) {
  const tag = shortProjectTag(sourceProjectId);
  const body = truncateChars(title, 60) || collapseLine(paperId) || '论文写作';
  return formatTagged(['Paper', tag], body, '论文写作');
}

/** Proof Refiner session: [Refine · #8f3c] <精炼分支名或目标> */
export function formatRefinerSessionTitle({ projectId, branchName, objective } = {}) {
  const tag = shortProjectTag(projectId);
  const body = truncateChars(branchName, 40) || extractSnippet(objective, 40) || '证明精炼';
  return formatTagged(['Refine', tag], body, '证明精炼');
}

/** Paper Studio subagent session: [Paper:referee · #8f3c] Sec 3 · r2 */
export function formatPaperSubagentTitle({ shortRole, roleId, paperId, section, round, sourceProjectId } = {}) {
  const roleLabel = collapseLine(shortRole) || collapseLine(roleId).replace(/^paper-/i, '') || 'agent';
  const tag = shortProjectTag(sourceProjectId);
  const detailParts = [];
  const cleanSection = truncateChars(section, 28);
  if (cleanSection) detailParts.push(cleanSection);
  if (Number.isInteger(round) && round > 0) detailParts.push(`r${round}`);
  const detail = detailParts.join(' · ') || collapseLine(paperId) || '论文任务';
  return formatTagged([`Paper:${roleLabel}`, tag], detail, '论文任务');
}

const titleUpdateQueues = new Map();

/**
 * Serialize session title updates per agentId so concurrent sessions sharing
 * one agent (e.g. worker-1..N) never race on the Host's unlocked
 * agents/<agentId>/sessions/session-titles.json read-modify-write.
 */
export function enqueueSessionTitleUpdate(agentId, task) {
  const key = typeof agentId === 'string' && agentId.trim() ? agentId.trim() : '__default__';
  const prev = titleUpdateQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => null).then(task);
  const tail = next.catch(() => null).finally(() => {
    if (titleUpdateQueues.get(key) === tail) titleUpdateQueues.delete(key);
  });
  titleUpdateQueues.set(key, tail);
  return next;
}
