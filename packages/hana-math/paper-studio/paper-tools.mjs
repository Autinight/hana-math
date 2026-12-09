// Paper Studio internal tools (paper_source_graph, paper_source_memory, paper_file,
// paper_dispatch, paper_compile, paper_review_submit, paper_ledger_update, paper_deliver)
// and external entry tool (math_paper).
// Authority comes strictly from Host-injected ctx.sessionPath matched against backend
// paper bindings; model arguments never select role, paperId (for internal tools), or paths outside sandbox.
import path from 'node:path';
import {
  PAPER_ROLE_APP_TOOLS,
  isPaperRole,
  checkPaperFileAccess,
} from './paper-roles.mjs';
import {
  NON_CANONICAL_MEMORY_AUTHORITY,
} from './project-read-query.mjs';
import {
  normalizeRelativePaperPath,
  validatePaperId,
  validateVersion,
} from './paper-store.mjs';
import {
  REVIEW_VERDICTS,
  REVIEW_SEVERITIES,
  REVIEW_CATEGORIES,
  LEDGER_STATUSES,
  validateReviewSubmission,
  renderReviewMarkdown,
  computeOpenMustFixIssues,
  scanManuscriptTex,
  applyLedgerUpdates,
} from './paper-review-schema.mjs';

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function check(ok, code, message) {
  if (!ok) throw fail(code, message);
}

function reply(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    details: payload,
    ...(isError ? { isError: true } : {}),
  };
}

function errorReply(error, fallbackCode = 'PAPER_TOOL_FAILED') {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,96}$/.test(error.code)
    ? error.code
    : fallbackCode;
  const message = typeof error?.message === 'string' && error.message
    ? error.message.slice(0, 512)
    : code;
  return reply({ ok: false, error: { code, message } }, true);
}

/**
 * Unpack a Hana App v2 tool invocation.
 * Hana Host invokes `execute({ ...modelArgs, context: hostContext })` as a single object,
 * while unit tests may invoke `execute(args, ctx)` directly. Support both cleanly without
 * letting `context` leak into model arguments.
 */
function unpackInvocation(rawArgs, explicitCtx) {
  if (explicitCtx !== undefined) {
    if (isPlainObject(rawArgs) && Object.hasOwn(rawArgs, 'context')) {
      const { context: _ignored, ...input } = rawArgs;
      return { input, ctx: explicitCtx };
    }
    return { input: rawArgs || {}, ctx: explicitCtx };
  }
  if (isPlainObject(rawArgs) && Object.hasOwn(rawArgs, 'context')) {
    const { context, ...input } = rawArgs;
    return { input, ctx: context ?? null };
  }
  return { input: rawArgs || {}, ctx: null };
}

/**
 * Backend-owned Paper Studio session binding registry.
 * Maps active sessionPath -> { paperId, roleId, activeVersion, sessionId, runId, round, pipeline }.
 * Also supports resolving persisted paper-editor sessions on demand via optional lookupEditorSession(sessionPath).
 */
export function createPaperBindings({ lookupEditorSession = null } = {}) {
  const bySessionPath = new Map();
  const bySessionId = new Map();

  function register({ sessionPath, sessionId = null, paperId, roleId, activeVersion = null, runId = null, round = null, pipeline = 'draft' }) {
    check(typeof sessionPath === 'string' && sessionPath.length > 0, 'PAPER_BINDING_INVALID', 'sessionPath required');
    check(isPaperRole(roleId), 'PAPER_BINDING_INVALID', `invalid paper role: ${roleId}`);
    const pid = validatePaperId(paperId);
    const ver = activeVersion ? validateVersion(activeVersion) : null;
    const record = {
      sessionPath,
      sessionId,
      paperId: pid,
      roleId,
      activeVersion: ver,
      runId,
      round,
      pipeline,
      active: true,
    };
    bySessionPath.set(sessionPath, record);
    if (sessionId) bySessionId.set(sessionId, record);
    return { ...record };
  }

  function updateVersion(sessionPath, activeVersion, pipeline = null) {
    const rec = bySessionPath.get(sessionPath);
    if (!rec) return null;
    rec.activeVersion = validateVersion(activeVersion);
    if (pipeline === 'draft' || pipeline === 'polish') rec.pipeline = pipeline;
    return { ...rec };
  }

  function unregister(sessionPath) {
    const rec = bySessionPath.get(sessionPath);
    if (!rec) return;
    rec.active = false;
    bySessionPath.delete(sessionPath);
    if (rec.sessionId) bySessionId.delete(rec.sessionId);
  }

  async function resolve(ctx) {
    check(isPlainObject(ctx) && typeof ctx.sessionPath === 'string' && ctx.sessionPath.length > 0,
      'PAPER_CALLER_UNBOUND', 'Tool requires a host-bound Paper Studio session context');
    const live = bySessionPath.get(ctx.sessionPath);
    if (live && live.active) return { ...live };
    if (typeof lookupEditorSession === 'function') {
      const persisted = await lookupEditorSession(ctx.sessionPath);
      if (persisted && isPaperRole(persisted.roleId)) {
        return { ...persisted, active: true };
      }
    }
    throw fail('PAPER_CALLER_UNBOUND', 'Caller session is not bound to an active Paper Studio role');
  }

  async function authorize(toolName, ctx) {
    const binding = await resolve(ctx);
    const allowed = PAPER_ROLE_APP_TOOLS[binding.roleId] || [];
    check(allowed.includes(toolName), 'PAPER_TOOL_FORBIDDEN',
      `Role ${binding.roleId} is not permitted to call ${toolName}`);
    return binding;
  }

  function snapshot() {
    return [...bySessionPath.values()].map(v => ({ ...v }));
  }

  return Object.freeze({ register, updateVersion, unregister, resolve, authorize, snapshot });
}

/** Format UTF-8 file text with optional 1-based line slicing and line numbers. */
function sliceLines(text, startLine, endLine, withLineNumbers = false) {
  const lines = text.split(/\r?\n/);
  const totalLines = lines.length;
  const start = Number.isInteger(startLine) && startLine >= 1 ? startLine : 1;
  const end = Number.isInteger(endLine) && endLine >= start ? Math.min(endLine, totalLines) : totalLines;
  const slice = lines.slice(start - 1, end);
  const content = withLineNumbers
    ? slice.map((l, idx) => `${start + idx}: ${l}`).join('\n')
    : slice.join('\n');
  return { content, startLine: start, endLine: Math.min(end, totalLines), totalLines };
}

/** Load all review JSONs for a role prefix ('audit' | 'referee') in a version directory. */
export async function loadVersionReviews(paperStore, paperId, version, prefix) {
  const files = await paperStore.listFiles(paperId, `versions/${version}/reviews`);
  const re = new RegExp(`^versions/${version}/reviews/${prefix}-round-(\\d+)\\.json$`);
  const items = [];
  for (const file of files) {
    if (!re.test(file)) continue;
    try {
      items.push(await paperStore.readJson(paperId, file));
    } catch {
      // Skip unreadable review file
    }
  }
  items.sort((a, b) => (a.round || 0) - (b.round || 0));
  return items;
}

/** Read all .tex files under versions/<version>/manuscript/ for scanning. */
export async function readManuscriptTexFiles(paperStore, paperId, version) {
  const dir = `versions/${version}/manuscript`;
  const files = await paperStore.listFiles(paperId, dir);
  const out = [];
  for (const file of files) {
    if (!file.endsWith('.tex')) continue;
    const text = await paperStore.readText(paperId, file);
    out.push({ path: file.slice(`${dir}/`.length), fullRelPath: file, text });
  }
  return out;
}

/**
 * Create executable handlers for all 8 Paper Studio internal tools.
 * Dependencies are injected cleanly so both the live service and unit tests share identical logic.
 */
export function createPaperToolHandlers({
  paperStore,
  readQuery,
  sourceReader,
  texCompiler,
  bindings,
  onDispatch = null,
  onDeliver = null,
} = {}) {
  async function scopedQueryFor(paperId) {
    const meta = await paperStore.readPaperMeta(paperId);
    const projectIds = meta.sources.map(s => s.projectId);
    return {
      meta,
      query: readQuery.scope({ projectIds }),
    };
  }

  async function resolveActiveVersion(binding) {
    if (binding.activeVersion) return binding.activeVersion;
    const meta = await paperStore.readPaperMeta(binding.paperId);
    return meta.latestVersion || 'v1';
  }

  async function handleSourceGraph(args, ctx) {
    const binding = await bindings.authorize('paper_source_graph', ctx);
    check(isPlainObject(args) && typeof args.action === 'string', 'PAPER_TOOL_INVALID_INPUT', 'action is required');
    const { meta, query } = await scopedQueryFor(binding.paperId);

    if (args.action === 'skeleton') {
      const closure = await sourceReader.computeClosure(meta.sources);
      return { ok: true, skeleton: sourceReader.buildSkeleton(closure) };
    }
    if (args.action === 'map') {
      const res = await query.factGraphMap({
        projectId: args.projectId,
        includeSolvedSubgoals: Boolean(args.includeSolvedSubgoals),
      });
      return { ok: true, ...res };
    }
    if (args.action === 'get') {
      const res = await query.factGet({
        projectId: args.projectId,
        factId: args.factId,
        expandEncapsulated: Boolean(args.expandEncapsulated),
      });
      return { ok: true, ...res };
    }
    if (args.action === 'batch_get') {
      const res = await query.factBatchGet({
        projectId: args.projectId,
        factIds: args.factIds,
        expandEncapsulated: Boolean(args.expandEncapsulated),
      });
      return { ok: true, ...res };
    }
    if (args.action === 'search') {
      const res = await query.factSearch({
        projectId: args.projectId,
        query: args.query,
        limit: args.limit,
      });
      return { ok: true, ...res };
    }
    if (args.action === 'neighbors') {
      const res = await query.graphNeighbors({
        projectId: args.projectId,
        anchorId: args.anchorId,
        depth: args.depth,
        includeFolded: Boolean(args.includeFolded),
        includeVerified: Boolean(args.includeVerified),
      });
      return { ok: true, ...res };
    }
    throw fail('PAPER_TOOL_INVALID_INPUT', `Unsupported paper_source_graph action: ${args.action}`);
  }

  async function handleSourceMemory(args, ctx) {
    const binding = await bindings.authorize('paper_source_memory', ctx);
    check(isPlainObject(args) && typeof args.action === 'string', 'PAPER_TOOL_INVALID_INPUT', 'action is required');
    const { query } = await scopedQueryFor(binding.paperId);

    let result;
    if (args.action === 'gm_recent') {
      result = await query.gmRecent({
        projectId: args.projectId,
        limit: args.limit,
        kinds: args.kinds,
        author: args.author,
        subgoal: args.subgoal,
        beforeId: args.beforeId,
        includeVerified: Boolean(args.includeVerified),
        includeFolded: Boolean(args.includeFolded),
      });
    } else if (args.action === 'gm_search') {
      result = await query.gmSearch({
        projectId: args.projectId,
        query: args.query,
        kinds: args.kinds,
        limitPerKind: args.limitPerKind,
        includeVerified: Boolean(args.includeVerified),
        includeFolded: Boolean(args.includeFolded),
      });
    } else if (args.action === 'gm_get') {
      result = await query.gmGet({ projectId: args.projectId, id: args.id });
    } else if (args.action === 'glossary') {
      result = await query.glossary({ projectId: args.projectId });
    } else if (args.action === 'subgoals') {
      result = await query.subgoals({ projectId: args.projectId, status: args.status, subgoalId: args.subgoalId });
    } else if (args.action === 'project_docs') {
      result = await query.projectDocs({ projectId: args.projectId });
    } else {
      throw fail('PAPER_TOOL_INVALID_INPUT', `Unsupported paper_source_memory action: ${args.action}`);
    }
    // Always enforce explicit non-canonical-memory authority tag on every response
    return { ok: true, ...result, authority: NON_CANONICAL_MEMORY_AUTHORITY };
  }

  async function handlePaperFile(args, ctx) {
    const binding = await bindings.authorize('paper_file', ctx);
    check(isPlainObject(args) && typeof args.action === 'string', 'PAPER_TOOL_INVALID_INPUT', 'action is required');
    const activeVersion = await resolveActiveVersion(binding);
    const { paperId, roleId } = binding;

    if (args.action === 'list') {
      const dir = typeof args.dir === 'string' && args.dir.trim()
        ? normalizeRelativePaperPath(args.dir.trim(), { allowEmpty: true })
        : '';
      const all = await paperStore.listFiles(paperId, dir);
      const visible = all.filter(relPath => checkPaperFileAccess(roleId, 'read', relPath, activeVersion).ok);
      return { ok: true, paperId, activeVersion, files: visible };
    }

    check(typeof args.path === 'string' && args.path.trim().length > 0, 'PAPER_TOOL_INVALID_INPUT', 'path is required');
    const relPath = normalizeRelativePaperPath(args.path.trim());
    const perm = checkPaperFileAccess(roleId, args.action, relPath, activeVersion);
    check(perm.ok, 'PAPER_FILE_FORBIDDEN', perm.reason);

    if (args.action === 'read') {
      let text;
      try {
        text = await paperStore.readText(paperId, relPath);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          throw fail('PAPER_FILE_NOT_FOUND', `File not found in paper workspace: ${relPath}. Call paper_file({action:"list"}) to see available files.`);
        }
        throw err;
      }
      const sliced = sliceLines(text, args.startLine, args.endLine, Boolean(args.lineNumbers));
      return { ok: true, path: relPath, ...sliced };
    }
    if (args.action === 'write') {
      check(typeof args.content === 'string', 'PAPER_TOOL_INVALID_INPUT', 'content string is required');
      const written = await paperStore.writeText(paperId, relPath, args.content);
      return { ok: true, ...written };
    }
    if (args.action === 'patch') {
      let patched;
      try {
        patched = await paperStore.patchText(paperId, relPath, args.oldText, args.newText);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          throw fail('PAPER_FILE_NOT_FOUND', `File not found in paper workspace: ${relPath}. Call paper_file({action:"list"}) to see available files.`);
        }
        throw err;
      }
      return { ok: true, ...patched };
    }
    throw fail('PAPER_TOOL_INVALID_INPUT', `Unsupported paper_file action: ${args.action}`);
  }

  async function handlePaperCompile(args, ctx) {
    const binding = await bindings.authorize('paper_compile', ctx);
    const activeVersion = args?.version ? validateVersion(args.version) : await resolveActiveVersion(binding);
    const { paperId } = binding;
    const manuscriptDir = paperStore.absolutePath(paperId, `versions/${activeVersion}/manuscript`);
    const buildDir = paperStore.absolutePath(paperId, `versions/${activeVersion}/builds/latest`);
    const digestInfo = await paperStore.computeManuscriptDigest(paperId, activeVersion);
    const result = await texCompiler.compileDirectory({
      manuscriptDir,
      buildDir,
      manuscriptDigest: digestInfo.digest,
    });
    return {
      ok: result.ok,
      paperId,
      version: activeVersion,
      summary: result.summary,
      logExcerpt: result.logExcerpt,
    };
  }

  async function handleReviewSubmit(args, ctx) {
    const binding = await bindings.authorize('paper_review_submit', ctx);
    const activeVersion = await resolveActiveVersion(binding);
    const { paperId, roleId } = binding;
    const prefix = roleId === 'paper-auditor' ? 'audit' : 'referee';

    const existingReviews = await loadVersionReviews(paperStore, paperId, activeVersion, prefix);
    const priorReviews = existingReviews.filter(r => r.round < (args?.round || 1));
    const priorOpenIssueIds = computeOpenMustFixIssues(priorReviews).map(i => i.id);

    const validated = validateReviewSubmission(roleId, args, { priorOpenIssueIds });
    const digestInfo = await paperStore.computeManuscriptDigest(paperId, activeVersion);

    const record = {
      schemaVersion: 1,
      paperId,
      version: activeVersion,
      manuscriptDigest: digestInfo.digest,
      submittedAt: Date.now(),
      ...validated,
    };

    const jsonPath = `versions/${activeVersion}/reviews/${prefix}-round-${record.round}.json`;
    const mdPath = `versions/${activeVersion}/reviews/${prefix}-round-${record.round}.md`;
    await paperStore.writeJson(paperId, jsonPath, record, { allowReviewArchive: true });
    await paperStore.writeText(paperId, mdPath, renderReviewMarkdown(record), { allowReviewArchive: true });

    const allNow = [...existingReviews.filter(r => r.round !== record.round), record];
    const openMustFix = computeOpenMustFixIssues(allNow);
    const sourceGraphGaps = record.issues.filter(i => i.isSourceGraphGap === true);

    return {
      ok: true,
      paperId,
      version: activeVersion,
      role: roleId,
      round: record.round,
      verdict: record.verdict,
      manuscriptDigest: digestInfo.digest,
      mustFixCount: openMustFix.length,
      openMustFixIds: openMustFix.map(i => i.id),
      sourceGraphGapDetected: sourceGraphGaps.length > 0,
      sourceGraphGapIds: sourceGraphGaps.map(i => i.id),
      jsonPath,
      mdPath,
    };
  }

  async function handleLedgerUpdate(args, ctx) {
    const binding = await bindings.authorize('paper_ledger_update', ctx);
    check(isPlainObject(args), 'PAPER_TOOL_INVALID_INPUT', 'arguments must be an object');
    const activeVersion = await resolveActiveVersion(binding);
    const { paperId, roleId } = binding;

    const currentLedger = await paperStore.readJson(paperId, 'REFERENCE_LEDGER.json').catch(() => ({ schemaVersion: 1, entries: [] }));
    const { ledger, countsByStatus } = applyLedgerUpdates(currentLedger, args.entries, { roleId });
    await paperStore.writeJson(paperId, 'REFERENCE_LEDGER.json', ledger);

    const texFiles = await readManuscriptTexFiles(paperStore, paperId, activeVersion);
    const scan = scanManuscriptTex(texFiles);
    const ledgerKeys = new Set(ledger.entries.map(e => e.key));
    const missingFromLedgerKeys = scan.citeKeys.filter(k => !ledgerKeys.has(k));

    let roundPath = null;
    if (Number.isInteger(args.round) && args.round >= 1 && args.round <= 20) {
      roundPath = `versions/${activeVersion}/reviews/citation-round-${args.round}.json`;
      await paperStore.writeJson(paperId, roundPath, {
        schemaVersion: 1,
        paperId,
        version: activeVersion,
        round: args.round,
        updatedAt: ledger.updatedAt,
        countsByStatus,
        citedKeys: scan.citeKeys,
        missingFromLedgerKeys,
        entries: ledger.entries,
      }, { allowReviewArchive: true });
    }

    return {
      ok: true,
      paperId,
      version: activeVersion,
      totalEntries: ledger.entries.length,
      countsByStatus,
      citedKeyCount: scan.citeKeys.length,
      missingFromLedgerKeys,
      ...(roundPath ? { roundPath } : {}),
    };
  }

  async function handleDispatch(args, ctx) {
    const binding = await bindings.authorize('paper_dispatch', ctx);
    check(typeof onDispatch === 'function', 'PAPER_DISPATCH_UNAVAILABLE', 'Paper dispatch service is not configured');
    return onDispatch(binding, args, ctx);
  }

  async function handleDeliver(args, ctx) {
    const binding = await bindings.authorize('paper_deliver', ctx);
    check(typeof onDeliver === 'function', 'PAPER_DELIVER_UNAVAILABLE', 'Paper delivery service is not configured');
    const version = args?.version ? validateVersion(args.version) : await resolveActiveVersion(binding);
    return onDeliver({
      paperId: binding.paperId,
      version,
      waiveIssues: args?.waiveIssues,
      confirmMicroEdit: Boolean(args?.confirmMicroEdit),
      staleDiffSummary: typeof args?.staleDiffSummary === 'string' ? args.staleDiffSummary : null,
      ctx,
    });
  }

  return Object.freeze({
    paper_source_graph: handleSourceGraph,
    paper_source_memory: handleSourceMemory,
    paper_file: handlePaperFile,
    paper_compile: handlePaperCompile,
    paper_review_submit: handleReviewSubmit,
    paper_ledger_update: handleLedgerUpdate,
    paper_dispatch: handleDispatch,
    paper_deliver: handleDeliver,
  });
}

/** Build JSON schemas for all 8 internal Paper Studio tools + external math_paper tool. */
export function buildPaperToolDefinitions({ handlers, paperService }) {
  const internalDefs = [
    {
      name: 'paper_source_graph',
      description: 'Read-only access to mounted source project Fact Graphs (canonical mathematical truth). Granted to paper-editor, paper-writer, paper-auditor, and paper-citation only (never paper-referee or paper-reader). Actions: skeleton, map, get, batch_get, search, neighbors.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['skeleton', 'map', 'get', 'batch_get', 'search', 'neighbors'] },
          projectId: { type: 'string' },
          factId: { type: 'string' },
          factIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 64 },
          query: { type: 'string' },
          anchorId: { type: 'string' },
          depth: { type: 'integer', minimum: 1, maximum: 2 },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
          includeSolvedSubgoals: { type: 'boolean' },
          includeFolded: { type: 'boolean' },
          includeVerified: { type: 'boolean' },
          expandEncapsulated: { type: 'boolean' },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_source_graph(input, ctx)); }
        catch (err) { return errorReply(err); }
      },
    },
    {
      name: 'paper_source_memory',
      description: 'Read-only access to mounted source project Global Memory, glossary, subgoals, and project docs. Every response is tagged authority="non-canonical-memory" — use ONLY for motivation, technical contrast, remarks, and notation seeding, never as proved theorems. Denied to paper-referee and paper-reader.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['gm_recent', 'gm_search', 'gm_get', 'glossary', 'subgoals', 'project_docs'] },
          projectId: { type: 'string' },
          query: { type: 'string' },
          id: { type: 'string' },
          kinds: { type: 'array', items: { type: 'string' } },
          author: { type: 'string' },
          subgoal: { type: 'string' },
          subgoalId: { type: 'string' },
          status: { type: 'string' },
          beforeId: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
          limitPerKind: { type: 'integer', minimum: 1, maximum: 25 },
          includeVerified: { type: 'boolean' },
          includeFolded: { type: 'boolean' },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_source_memory(input, ctx)); }
        catch (err) { return errorReply(err); }
      },
    },
    {
      name: 'paper_file',
      description: 'Sandboxed file access inside the current Paper Studio workspace (papers/<paperId>/). Role and immutable READY version write boundaries are enforced mechanically. Actions: list, read, write, patch.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['list', 'read', 'write', 'patch'] },
          dir: { type: 'string' },
          path: { type: 'string' },
          content: { type: 'string' },
          oldText: { type: 'string' },
          newText: { type: 'string' },
          startLine: { type: 'integer', minimum: 1 },
          endLine: { type: 'integer', minimum: 1 },
          lineNumbers: { type: 'boolean' },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_file(input, ctx)); }
        catch (err) { return errorReply(err); }
      },
    },
    {
      name: 'paper_compile',
      description: 'Compile the active version multi-file LaTeX manuscript (pdflatex -> bibtex -> pdflatex x2) in a hardened isolated sandbox (-no-shell-escape, openin_any=p, -recorder) and return structured errors, warnings, page count, and buildDigest. Granted to paper-editor and paper-writer.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          version: { type: 'string', pattern: '^v[1-9][0-9]*$' },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_compile(input, ctx)); }
        catch (err) { return errorReply(err); }
      },
    },
    {
      name: 'paper_review_submit',
      description: 'Submit a schema-validated structured review (AUD-* for paper-auditor, REF-* for paper-referee). Persists JSON and auto-renders a human-readable Markdown review sheet. Round >= 2 must account for every open issue from the prior round in resolutions.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['round', 'verdict', 'summary', 'issues'],
        properties: {
          round: { type: 'integer', minimum: 1, maximum: 20 },
          verdict: { type: 'string', enum: REVIEW_VERDICTS },
          summary: { type: 'string' },
          issues: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'severity', 'category', 'location', 'problem', 'suggestion'],
              properties: {
                id: { type: 'string' },
                severity: { type: 'string', enum: REVIEW_SEVERITIES },
                category: { type: 'string', enum: REVIEW_CATEGORIES },
                location: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['file', 'quote'],
                  properties: {
                    file: { type: 'string' },
                    startLine: { type: 'integer', minimum: 1 },
                    endLine: { type: 'integer', minimum: 1 },
                    label: { type: 'string' },
                    quote: { type: 'string' },
                    factIds: { type: 'array', items: { type: 'string' } },
                  },
                },
                problem: { type: 'string' },
                suggestion: { type: 'string' },
                isSourceGraphGap: { type: 'boolean' },
              },
            },
          },
          resolutions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['issueId', 'status', 'note'],
              properties: {
                issueId: { type: 'string' },
                status: { type: 'string', enum: ['resolved', 'still-open'] },
                note: { type: 'string' },
              },
            },
          },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_review_submit(input, ctx)); }
        catch (err) { return errorReply(err); }
      },
    },
    {
      name: 'paper_ledger_update',
      description: 'Update REFERENCE_LEDGER.json citation verification verdicts (verified / mismatch / unverified / hallucinated; user_accepted for print-only monographs by editor) and scan manuscript \\cite{} coverage.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['entries'],
        properties: {
          round: { type: 'integer', minimum: 1, maximum: 20 },
          entries: {
            type: 'array',
            minItems: 1,
            maxItems: 200,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['key', 'status'],
              properties: {
                key: { type: 'string' },
                status: { type: 'string', enum: LEDGER_STATUSES },
                title: { type: 'string' },
                authors: { type: 'array', items: { type: 'string' } },
                year: { type: 'string' },
                venue: { type: 'string' },
                arxiv: { type: 'string' },
                doi: { type: 'string' },
                verificationNote: { type: 'string' },
                sourceUrl: { type: 'string' },
                correctedBibtex: { type: 'string' },
              },
            },
          },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_ledger_update(input, ctx)); }
        catch (err) { return errorReply(err); }
      },
    },
    {
      name: 'paper_dispatch',
      description: 'Paper Editor only: non-blocking background dispatcher for specialized Paper Studio subagents (writer, auditor, referee, citation, reader) AND self-service polish version forking. Supply {role, task, ...} for a single dispatch or {items: [{role, task, ...}, ...]} for a parallel batch — returns immediately with runId and Host taskId(s) so you never hit tool RPC timeouts. Wait for background completion using the native task tool (results also deliver automatically on completion), or inspect/retrieve/stop via action:"status"|"result"|"stop" with runId. To start a new polishing branch (v2, v3...) directly from a frozen READY currentVersion without leaving this session, call action:"start_polish" with optional theme ("structure"|"prose"|"custom") and instructions.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['dispatch', 'status', 'result', 'stop', 'start_polish'] },
          runId: { type: 'string' },
          theme: { type: 'string', enum: ['structure', 'prose', 'custom'] },
          instructions: { type: 'string' },
          role: { type: 'string', enum: ['writer', 'auditor', 'referee', 'citation', 'reader'] },
          task: { type: 'string' },
          version: { type: 'string', pattern: '^v[1-9][0-9]*$' },
          section: { type: 'string' },
          factIds: { type: 'array', items: { type: 'string' } },
          files: { type: 'array', items: { type: 'string' } },
          round: { type: 'integer', minimum: 1, maximum: 20 },
          authorResponse: { type: 'string' },
          parallelGroup: { type: 'string' },
          items: {
            type: 'array',
            description: 'Optional batch of parallel subagent dispatches in the same turn.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['role', 'task'],
              properties: {
                role: { type: 'string', enum: ['writer', 'auditor', 'referee', 'citation', 'reader'] },
                task: { type: 'string' },
                section: { type: 'string' },
                factIds: { type: 'array', items: { type: 'string' } },
                files: { type: 'array', items: { type: 'string' } },
                round: { type: 'integer', minimum: 1, maximum: 20 },
                authorResponse: { type: 'string' },
              },
            },
          },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_dispatch(input, ctx)); }
        catch (err) { return errorReply(err); }
      },
    },
    {
      name: 'paper_deliver',
      description: 'Paper Editor only: mechanically evaluate all release gates against the latest manuscriptDigest, stamp READY (freezing & promoting currentVersion) or DRAFT-vN, package main.pdf + arxiv-source.zip (with .bbl) + DELIVERY_MANIFEST.md, and stage attachments.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          version: { type: 'string', pattern: '^v[1-9][0-9]*$' },
          waiveIssues: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['issueId', 'reason'],
              properties: {
                issueId: { type: 'string' },
                reason: { type: 'string' },
              },
            },
          },
          confirmMicroEdit: { type: 'boolean' },
          staleDiffSummary: { type: 'string' },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_deliver(input, ctx)); }
        catch (err) { return errorReply(err); }
      },
    },
  ];

  const externalDef = {
    name: 'math_paper',
    description: 'Paper Studio external entry tool — OPEN TO ANY HANA ASSISTANT (never restricted to a source research project’s original creator session). Use math_paper for all new paper drafting and polishing; DO NOT call legacy math_project actions (status, finalize, paper, paper_plan, paper_section) when starting a paper — those belong to the legacy creator-locked research flow and will fail with PROJECT_OWNER_DENIED in other chats. Recommended assistant startup workflow: (1) Call math_paper({action:"role_status"}) to verify the 6 Paper Studio roles (paper-editor, paper-writer, paper-auditor, paper-referee, paper-citation, paper-reader) have saved models in Math Settings; if any are unconfigured, ask the user to configure them under Math Settings -> 论文角色. (2) Call math_paper({action:"list_sources"}) to list all readable research projects, then math_paper({action:"inspect_source", projectId}) to inspect problem summary, goalState, completionFactIds, and candidate terminalFacts (strictly read-only, open to any assistant). (3) Call math_paper({action:"create", sources:[{projectId, label?, headlineFactIds?}], title?, brief?}) — title and brief are optional, and completed projects auto-inherit completionFactIds when headlineFactIds is omitted (for uncompleted projects, pass headlineFactIds picked from inspect_source). create mounts 1..N source projects read-only, auto-seeds the independent paper workspace, opens a user-visible home paper-editor session, and kicks off autonomous V1 drafting through compilation, audit/citation/referee review, and READY delivery; do NOT call internal paper_* tools from ordinary chats. (4) Use list/status to inspect progress, resume (paperId, optional instructions) to start a missing editor session or resume an existing workspace, polish (theme:"structure"|"prose"|"custom", instructions) to fork a frozen READY currentVersion into v2+ for readability/structural polishing, deliver to stage main.pdf + arxiv-source.zip + DELIVERY_MANIFEST.md, and archive to archive/unarchive.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list_sources', 'inspect_source', 'role_status', 'create', 'resume', 'polish', 'list', 'status', 'deliver', 'archive'] },
        projectId: { type: 'string' },
        includeSubprojects: { type: 'boolean' },
        paperId: { type: 'string' },
        title: { type: 'string' },
        brief: { type: 'string' },
        autoDraft: { type: 'boolean' },
        sources: {
          type: 'array',
          minItems: 1,
          maxItems: 16,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['projectId'],
            properties: {
              projectId: { type: 'string' },
              label: { type: 'string' },
              headlineFactIds: { type: 'array', items: { type: 'string' }, maxItems: 64 },
            },
          },
        },
        theme: { type: 'string', enum: ['structure', 'prose', 'custom'] },
        instructions: { type: 'string' },
        version: { type: 'string', pattern: '^v[1-9][0-9]*$' },
        includeArchived: { type: 'boolean' },
        archived: { type: 'boolean' },
        waiveIssues: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['issueId', 'reason'],
            properties: {
              issueId: { type: 'string' },
              reason: { type: 'string' },
            },
          },
        },
        confirmMicroEdit: { type: 'boolean' },
      },
    },
    execute: async (rawArgs, explicitCtx) => {
      const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
      try {
        check(paperService && typeof paperService.invoke === 'function', 'PAPER_SERVICE_UNAVAILABLE', 'Paper Studio service is not available');
        return reply(await paperService.invoke(input, ctx));
      } catch (err) {
        return errorReply(err);
      }
    },
  };

  return [externalDef, ...internalDefs];
}

/** Register math_paper and all 8 internal paper_* tools on sdk.tools, returning an async disposer. */
export async function registerPaperStudioTools(sdk, { handlers, paperService }) {
  const defs = buildPaperToolDefinitions({ handlers, paperService });
  const receipts = [];
  try {
    for (const def of defs) {
      receipts.push(await sdk.tools.register(def));
    }
  } catch (error) {
    for (const r of receipts.reverse()) {
      await Promise.resolve().then(() => (typeof r?.disposeAsync === 'function' ? r.disposeAsync() : r?.())).catch(() => {});
    }
    throw error;
  }
  return async function dispose() {
    for (const r of receipts.splice(0).reverse()) {
      await Promise.resolve().then(() => (typeof r?.disposeAsync === 'function' ? r.disposeAsync() : r?.())).catch(() => {});
    }
  };
}
