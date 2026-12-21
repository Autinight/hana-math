// Wave 3A (v1.1 P2): Sanitized, Low-Overhead Tool Call Quality Metrics.
//
// Privacy & Security Guarantees (enforced by strict allowlist construction):
//   - NEVER persists or retains mathematical text, proofs, statements, prompts, file paths,
//     session IDs, callTokens, raw arguments, error messages, or stack traces.
//   - Eight common scalar fields, plus fixed-enum transitions on Horizons receipts only.
//   - Non-blocking hot path: in-memory O(1) bounded ring buffer + coalesced async JSONL flush
//     under <dataDir>/telemetry/tool-metrics.jsonl (0o600, bounded size rotation, symlink-safe).
//   - Telemetry failures NEVER break or delay tool execution.
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export const ALLOWED_ERROR_CATEGORIES = Object.freeze([
  'invalid_input',
  'recoverable_state',
  'permission_denied',
  'user_decision_required',
  'internal_error',
]);

const ALLOWED_CATEGORY_SET = new Set(ALLOWED_ERROR_CATEGORIES);
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ACTION_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const ERROR_CODE_RE = /^(?:[A-Z0-9_]{1,96}|app_[a-z0-9_]{1,60})$/;
const DEFAULT_MAX_MEMORY_EVENTS = 2000;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LINE_BYTES = 512;

// Internal receipt annotation, never serialized in model-facing tool content.
export const horizonOutcome = Symbol('horizonOutcome');
const horizonStages = {
  acceptance: ['accepted', 'failed', 'unconfirmed'],
  requestDelivery: ['delivered', 'not_sent'],
  reply: ['replied'],
  settlement: ['completed', 'failed', 'canceled', 'aborted', 'unconfirmed'],
};
function horizonTransitions(tool, values) {
  if (!values || !['math_horizons_contact', 'math_horizons_dialogue'].includes(tool)) return {};
  const horizons = {};
  for (const [stage, allowed] of Object.entries(horizonStages)) {
    const status = values[stage];
    if (allowed.includes(status)) horizons[stage] = status;
  }
  return Object.keys(horizons).length ? { horizons: Object.freeze(horizons) } : {};
}

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function sanitizeTool(value) {
  return typeof value === 'string' && TOOL_NAME_RE.test(value) ? value : 'unknown';
}

function sanitizeAction(value) {
  return typeof value === 'string' && ACTION_NAME_RE.test(value) ? value : null;
}

function sanitizeCategory(value) {
  return typeof value === 'string' && ALLOWED_CATEGORY_SET.has(value) ? value : null;
}

function sanitizeErrorCode(value) {
  return typeof value === 'string' && ERROR_CODE_RE.test(value) ? value : null;
}

function sanitizeLatencyMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(86_400_000, Math.round(value));
}

function sanitizeTimestamp(value) {
  if (Number.isSafeInteger(value) && value > 0) return value;
  return Date.now();
}

/**
 * Project any raw telemetry record onto allowlisted fields.
 * Unknown properties, strings outside strict identifier regexes, math prose,
 * paths, tokens, and raw error messages are unconditionally dropped.
 */
export function sanitizeMetricEvent(raw = {}) {
  const ok = raw?.ok === true;
  const errorCategory = ok ? null : sanitizeCategory(raw?.errorCategory);
  const errorCode = ok ? null : sanitizeErrorCode(raw?.errorCode);
  return {
    ts: sanitizeTimestamp(raw?.ts),
    tool: sanitizeTool(raw?.tool),
    action: sanitizeAction(raw?.action),
    ok,
    errorCategory,
    errorCode,
    latencyMs: sanitizeLatencyMs(raw?.latencyMs),
    idempotentHit: raw?.idempotentHit === true,
    ...horizonTransitions(raw?.tool, raw?.horizons),
  };
}

function computePercentile(sortedNums, p) {
  if (sortedNums.length === 0) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.max(0, Math.ceil(sortedNums.length * p) - 1));
  return sortedNums[idx];
}

async function ensureSafeTelemetryDir(dataDir) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) return null;
  const stRoot = await fs.lstat(dataDir);
  if (stRoot.isSymbolicLink() || !stRoot.isDirectory()) return null;
  const telemetryDir = path.join(dataDir, 'telemetry');
  try {
    const st = await fs.lstat(telemetryDir);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
  } catch (err) {
    if (err?.code !== 'ENOENT') return null;
    await fs.mkdir(telemetryDir, { mode: 0o700 });
  }
  return telemetryDir;
}

async function appendChunk(filePath, text) {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW || 0);
  const handle = await fs.open(filePath, flags, 0o600);
  try {
    await handle.writeFile(text, 'utf8');
  } finally {
    await handle.close();
  }
}

async function rotateMetricsFile(filePath, backupPath) {
  await fs.unlink(backupPath).catch(() => {});
  await fs.rename(filePath, backupPath);
}

/**
 * Append complete JSONL lines while enforcing `maxFileBytes` even within a single large batch.
 * Never truncates a line; rotates mid-batch whenever appending the next line would exceed the cap.
 */
async function safeAppendMetricsLines(dataDir, lines, maxFileBytes) {
  if (!Array.isArray(lines) || lines.length === 0) return;
  const dir = await ensureSafeTelemetryDir(dataDir);
  if (!dir) return;
  const filePath = path.join(dir, 'tool-metrics.jsonl');
  const backupPath = path.join(dir, 'tool-metrics.1.jsonl');

  let currentSize = 0;
  try {
    const st = await fs.lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return;
    currentSize = st.size;
  } catch (err) {
    if (err?.code !== 'ENOENT') return;
  }

  let chunk = [];
  let chunkBytes = 0;

  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, 'utf8');
    if (currentSize + chunkBytes + lineBytes > maxFileBytes && (currentSize > 0 || chunkBytes > 0)) {
      if (chunk.length > 0) {
        await appendChunk(filePath, chunk.join(''));
        currentSize += chunkBytes;
        chunk = [];
        chunkBytes = 0;
      }
      if (currentSize > 0) {
        await rotateMetricsFile(filePath, backupPath);
        currentSize = 0;
      }
    }
    chunk.push(line);
    chunkBytes += lineBytes;
  }

  if (chunk.length > 0) {
    await appendChunk(filePath, chunk.join(''));
  }
}

/**
 * Create a bounded, sanitized, low-overhead tool call quality telemetry collector.
 */
export function createToolMetrics({
  dataDir = null,
  persist = true,
  maxMemoryEvents = DEFAULT_MAX_MEMORY_EVENTS,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
} = {}) {
  const cap = Number.isInteger(maxMemoryEvents) && maxMemoryEvents >= 16 && maxMemoryEvents <= 50_000
    ? maxMemoryEvents
    : DEFAULT_MAX_MEMORY_EVENTS;
  const fileLimit = Number.isInteger(maxFileBytes) && maxFileBytes >= 4096
    ? maxFileBytes
    : DEFAULT_MAX_FILE_BYTES;
  const persistenceEnabled = Boolean(persist && typeof dataDir === 'string' && path.isAbsolute(dataDir));

  // Fixed-capacity circular ring buffer for O(1) memory-bounded recording.
  const ring = new Array(cap);
  let head = 0;
  let size = 0;
  let disposed = false;

  // Coalesced non-blocking async JSONL write buffer.
  let pendingLines = [];
  let flushScheduled = false;
  let writeChain = Promise.resolve();

  function pushToRing(event) {
    ring[head] = event;
    head = (head + 1) % cap;
    if (size < cap) size += 1;
  }

  function snapshotEvents() {
    if (size === 0) return [];
    const out = new Array(size);
    const start = size === cap ? head : 0;
    for (let i = 0; i < size; i += 1) {
      out[i] = ring[(start + i) % cap];
    }
    return out;
  }

  function scheduleFlush() {
    if (!persistenceEnabled || flushScheduled || pendingLines.length === 0) return;
    flushScheduled = true;
    setImmediate(() => {
      flushScheduled = false;
      if (pendingLines.length === 0) return;
      const batch = pendingLines;
      pendingLines = [];
      writeChain = writeChain
        .then(() => safeAppendMetricsLines(dataDir, batch, fileLimit))
        .catch(() => { /* telemetry persistence is best-effort and never throws into business paths */ });
    });
  }

  /** Record one sanitized metric event in O(1) time without blocking on disk I/O. */
  function record(rawEvent) {
    if (disposed) return null;
    const event = sanitizeMetricEvent(rawEvent);
    pushToRing(event);
    if (persistenceEnabled) {
      pendingLines.push(`${JSON.stringify(event)}\n`);
      scheduleFlush();
    }
    return event;
  }

  /** Await any queued async disk persistence writes (used by tests and dispose). */
  async function flush() {
    if (!persistenceEnabled) return;
    if (pendingLines.length > 0) {
      const batch = pendingLines;
      pendingLines = [];
      flushScheduled = false;
      writeChain = writeChain
        .then(() => safeAppendMetricsLines(dataDir, batch, fileLimit))
        .catch(() => {});
    }
    await writeChain;
  }

  /**
   * Hydrate up to `cap` valid sanitized recent events from persisted JSONL (newest-first across
   * active log + rotated backup if needed) so trailing newlines and corrupt lines NEVER consume
   * capacity slots, preserving exact chronological order.
   */
  async function hydrateFromDisk() {
    if (!persistenceEnabled || disposed) return 0;
    try {
      const dir = await ensureSafeTelemetryDir(dataDir);
      if (!dir) return 0;
      const filesNewestFirst = [
        path.join(dir, 'tool-metrics.jsonl'),
        path.join(dir, 'tool-metrics.1.jsonl'),
      ];
      const collectedNewestFirst = [];
      for (const filePath of filesNewestFirst) {
        if (collectedNewestFirst.length >= cap) break;
        let st;
        try {
          st = await fs.lstat(filePath);
        } catch {
          continue;
        }
        if (st.isSymbolicLink() || !st.isFile() || st.size === 0) continue;
        const rawText = await fs.readFile(filePath, 'utf8');
        const lines = rawText.split('\n');
        for (let i = lines.length - 1; i >= 0 && collectedNewestFirst.length < cap; i -= 1) {
          const line = lines[i];
          if (!line || Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) continue;
          try {
            const parsed = JSON.parse(line);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
            collectedNewestFirst.push(sanitizeMetricEvent(parsed));
          } catch {
            // Skip malformed lines without consuming capacity slots
          }
        }
      }
      collectedNewestFirst.reverse();
      for (const ev of collectedNewestFirst) {
        pushToRing(ev);
      }
      return collectedNewestFirst.length;
    } catch {
      return 0;
    }
  }

  /**
   * Read-only diagnostic query over sanitized tool metrics.
   * Highlights highest error-rate (tool, action) pairs to drive continuous convergence.
   */
  function query({
    tool = null,
    action = null,
    errorCategory = null,
    errorCode = null,
    sinceMs = null,
    limit = 20,
    minCalls = 1,
  } = {}) {
    if (tool !== null && tool !== undefined && tool !== '') {
      if (typeof tool !== 'string' || !TOOL_NAME_RE.test(tool)) {
        throw fail('TOOL_METRICS_INVALID_INPUT', 'Invalid tool filter.');
      }
    }
    if (action !== null && action !== undefined && action !== '') {
      if (typeof action !== 'string' || !ACTION_NAME_RE.test(action)) {
        throw fail('TOOL_METRICS_INVALID_INPUT', 'Invalid action filter.');
      }
    }
    if (errorCategory !== null && errorCategory !== undefined && errorCategory !== '') {
      if (typeof errorCategory !== 'string' || !ALLOWED_CATEGORY_SET.has(errorCategory)) {
        throw fail('TOOL_METRICS_INVALID_INPUT', 'Invalid errorCategory filter.');
      }
    }
    if (errorCode !== null && errorCode !== undefined && errorCode !== '') {
      if (typeof errorCode !== 'string' || !ERROR_CODE_RE.test(errorCode)) {
        throw fail('TOOL_METRICS_INVALID_INPUT', 'Invalid errorCode filter.');
      }
    }
    if (sinceMs !== null && sinceMs !== undefined) {
      if (!Number.isSafeInteger(sinceMs) || sinceMs < 0) {
        throw fail('TOOL_METRICS_INVALID_INPUT', 'sinceMs must be a non-negative integer.');
      }
    }
    const maxRecent = limit === null || limit === undefined ? 20 : limit;
    if (!Number.isInteger(maxRecent) || maxRecent < 1 || maxRecent > 100) {
      throw fail('TOOL_METRICS_INVALID_INPUT', 'limit must be an integer between 1 and 100.');
    }
    const minBucketCalls = minCalls === null || minCalls === undefined ? 1 : minCalls;
    if (!Number.isInteger(minBucketCalls) || minBucketCalls < 1 || minBucketCalls > 10_000) {
      throw fail('TOOL_METRICS_INVALID_INPUT', 'minCalls must be an integer >= 1.');
    }

    const cutoffTs = sinceMs ? (Date.now() - sinceMs) : 0;
    const allEvents = snapshotEvents();
    const filtered = allEvents.filter((ev) => {
      if (cutoffTs && ev.ts < cutoffTs) return false;
      if (tool && ev.tool !== tool) return false;
      if (action && ev.action !== action) return false;
      if (errorCategory && ev.errorCategory !== errorCategory) return false;
      if (errorCode && ev.errorCode !== errorCode) return false;
      return true;
    });

    const byErrorCategory = Object.fromEntries(ALLOWED_ERROR_CATEGORIES.map((c) => [c, 0]));
    const latencies = [];
    let successCount = 0;
    let errorCount = 0;
    let idempotentHitCount = 0;
    let latencySum = 0;
    let windowStartTs = null;
    let windowEndTs = null;

    const buckets = new Map();
    const horizons = Object.fromEntries(Object.keys(horizonStages).map(stage => [stage, {}]));
    const errorsOnly = [];

    for (const ev of filtered) {
      if (windowStartTs === null || ev.ts < windowStartTs) windowStartTs = ev.ts;
      if (windowEndTs === null || ev.ts > windowEndTs) windowEndTs = ev.ts;
      latencies.push(ev.latencyMs);
      latencySum += ev.latencyMs;
      if (ev.idempotentHit) idempotentHitCount += 1;
      if (ev.horizons) for (const [stage, status] of Object.entries(ev.horizons)) {
        horizons[stage][status] = (horizons[stage][status] ?? 0) + 1;
      }
      if (ev.ok) {
        successCount += 1;
      } else {
        errorCount += 1;
        if (ev.errorCategory && Object.hasOwn(byErrorCategory, ev.errorCategory)) {
          byErrorCategory[ev.errorCategory] += 1;
        }
        errorsOnly.push(ev);
      }

      const key = `${ev.tool}\0${ev.action ?? ''}`;
      let b = buckets.get(key);
      if (!b) {
        b = {
          tool: ev.tool,
          action: ev.action,
          calls: 0,
          errors: 0,
          idempotentHits: 0,
          latencySum: 0,
          latencies: [],
          errorCounts: new Map(),
        };
        buckets.set(key, b);
      }
      b.calls += 1;
      b.latencySum += ev.latencyMs;
      b.latencies.push(ev.latencyMs);
      if (ev.idempotentHit) b.idempotentHits += 1;
      if (!ev.ok) {
        b.errors += 1;
        const eKey = `${ev.errorCode || 'UNKNOWN'}\0${ev.errorCategory || 'internal_error'}`;
        b.errorCounts.set(eKey, (b.errorCounts.get(eKey) || 0) + 1);
      }
    }

    latencies.sort((a, b) => a - b);
    const totalCalls = filtered.length;
    const byToolAction = [...buckets.values()]
      .filter((b) => b.calls >= minBucketCalls)
      .map((b) => {
        b.latencies.sort((a, c) => a - c);
        const topErrors = [...b.errorCounts.entries()]
          .map(([k, count]) => {
            const [code, category] = k.split('\0');
            return { code, category, count };
          })
          .sort((a, c) => c.count - a.count || a.code.localeCompare(c.code))
          .slice(0, 5);
        return {
          tool: b.tool,
          action: b.action,
          calls: b.calls,
          errors: b.errors,
          errorRate: b.calls > 0 ? Number((b.errors / b.calls).toFixed(4)) : 0,
          idempotentHits: b.idempotentHits,
          avgLatencyMs: b.calls > 0 ? Math.round(b.latencySum / b.calls) : 0,
          p95LatencyMs: computePercentile(b.latencies, 0.95),
          topErrors,
        };
      })
      .sort((a, b) => b.errorRate - a.errorRate || b.errors - a.errors || b.calls - a.calls || a.tool.localeCompare(b.tool));

    const recentErrors = errorsOnly.slice(-maxRecent).reverse().map((ev) => ({ ...ev }));

    return {
      ok: true,
      summary: {
        totalCalls,
        successCount,
        errorCount,
        errorRate: totalCalls > 0 ? Number((errorCount / totalCalls).toFixed(4)) : 0,
        idempotentHitCount,
        avgLatencyMs: totalCalls > 0 ? Math.round(latencySum / totalCalls) : 0,
        p95LatencyMs: computePercentile(latencies, 0.95),
        windowStartTs,
        windowEndTs,
        bufferSize: size,
        maxMemoryEvents: cap,
      },
      byToolAction,
      horizons,
      byErrorCategory,
      recentErrors,
    };
  }

  /**
   * Wrap a single tool definition at the execution boundary to capture sanitized metrics.
   * Never mutates tool description, parameters, or return/throw semantics.
   */
  function wrapTool(def) {
    if (!def || typeof def.execute !== 'function') return def;
    const originalExecute = def.execute;
    const toolName = sanitizeTool(def.name);
    return {
      ...def,
      async execute(rawArgs, ...rest) {
        const start = performance.now();
        const rawAction = (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs))
          ? rawArgs.action
          : null;
        try {
          const result = await originalExecute(rawArgs, ...rest);
          const latencyMs = performance.now() - start;
          const isError = result?.isError === true;
          const details = result?.details;
          const errObj = details?.error;
          const idempotentHit = Boolean(details?.idempotentReplay === true || details?.recoveredFromCrash === true);
          record({
            tool: toolName,
            action: rawAction,
            ok: !isError,
            errorCategory: isError ? errObj?.category : null,
            errorCode: isError ? errObj?.code : null,
            latencyMs,
            idempotentHit,
            horizons: details?.[horizonOutcome],
          });
          // Stage transitions are private to this wrapper, not part of the tool receipt.
          if (details && Object.hasOwn(details, horizonOutcome)) {
            const { [horizonOutcome]: _, ...receipt } = details;
            return { ...result, details: receipt };
          }
          return result;
        } catch (err) {
          const latencyMs = performance.now() - start;
          record({
            tool: toolName,
            action: rawAction,
            ok: false,
            errorCategory: err?.category || 'internal_error',
            errorCode: typeof err?.code === 'string' ? err.code : 'UNHANDLED_TOOL_EXCEPTION',
            latencyMs,
            idempotentHit: false,
          });
          throw err;
        }
      },
    };
  }

  /**
   * Return a lightweight SDK proxy whose `tools.register(def)` automatically wraps each tool
   * with sanitized metrics collection without altering any other SDK capability.
   */
  function wrapSdk(sdk) {
    if (!sdk || !sdk.tools || typeof sdk.tools.register !== 'function') return sdk;
    return {
      ...sdk,
      tools: {
        ...sdk.tools,
        register: (def, ...rest) => sdk.tools.register(wrapTool(def), ...rest),
      },
    };
  }

  async function dispose() {
    await flush();
    disposed = true;
  }

  return Object.freeze({
    record,
    query,
    wrapTool,
    wrapSdk,
    flush,
    hydrateFromDisk,
    dispose,
  });
}
