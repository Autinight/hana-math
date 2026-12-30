// Durable report tasks. Only the public methods accept a real creator context;
// scheduled execution uses the exact Host task receipt, never a saved token.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';
import { confirmResearchSessionStop, researchSessionDiagnostics } from './research-sessions.mjs';
import { buildPrompt, readWriterPrompt, leakFindings } from './human-summary.mjs';
import { REPORT_ID, reportKindSpec, resolveReportKind, validReportStart, validReportPayload, reportTaskFields, matchesReportTaskFields } from './project-report-kinds.mjs';

const APP = 'hana-math', HANDLER = 'math-project-report';
const TERMINAL = new Set(['completed', 'leak', 'failed', 'stopped', 'interrupted']);
const CONFIRMED_RECOVERY_STOPS = new Set(['aborted', 'idle-confirmed']);
const ACTIVE_WRITER_STATES = new Set(['preparing', 'running']);
const RECOVERY_STOP_OUTCOMES = new Set([...CONFIRMED_RECOVERY_STOPS, 'awaiting-send-receipt']);
const SUMMARY_HTML_INPUT_MAX_BYTES = 512 * 1024, SUMMARY_HTML_MAX_BYTES = 2 * 1024 * 1024;
const REPORT_WRITER_DEADLINE_MS = 90 * 60 * 1000;

const failure = code => Object.assign(new Error(code), { code });
const check = (ok, code) => { if (!ok) throw failure(code); };
const copy = value => structuredClone(value);
const code = error => typeof error?.code === 'string' && /^[A-Z0-9_]{1,96}$/.test(error.code) ? error.code : 'PROJECT_REPORT_FAILED';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);

async function bounded(promise, ms = 30000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(failure('PROJECT_REPORT_CONTROL_TIMEOUT')), ms); })]); }
  finally { clearTimeout(timer); }
}

export async function createProjectReportService({ sdk, store, summaryWriter, authorizeCreator, projects, getProject,
  assertLive, gatherFacts, withReportPublication, readInput, track, projectLocation, objectiveSnapshot,
  isFreshProject = () => false }) {
  const records = new Map(), active = new Map(), damaged = new Set(), damagedReports = new Set(), admitting = new Set();
  const deferredByProject = new Map(), historyPreparation = new WeakMap();
  let disposed = false, registration;
  const directory = (p, id) => `${projectLocation(p)}/reports/${id}`;
  const statePath = (p, id) => `${directory(p, id)}/metadata.json`;
  const key = (p, id) => `${p.meta.projectId}/${id}`;

  function slotFor(m) {
    return m.kind === 'evaluation'
      ? JSON.stringify([m.projectId, m.startSeq, m.endSeq, m.model.provider, m.model.id, m.thinkingLevel, m.scoringVersion])
      : m.projectId;
  }

  function wrap(meta) {
    return { meta, slot: slotFor(meta), writes: Promise.resolve(), control: Promise.resolve(), failedSave: false, handle: null, job: null, jobSettled: false, schedulePromise: null, settlementPromise: null };
  }

  async function prepareHistory(p, ctx) {
    const projectId = p.meta.projectId;
    const assertProject = () => check(!disposed && p.meta.projectId === projectId && getProject(projectId) === p, 'PROJECT_DISPOSED');
    assertProject();
    let preparation = historyPreparation.get(p);
    if (preparation?.ready) return;
    if (!preparation) {
      preparation = { ready: false };
      historyPreparation.set(p, preparation);
      preparation.job = (async () => {
        let names = [];
        try { names = await store.list(`${projectLocation(p)}/reports`); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        const loaded = [], blockers = new Set();
        for (const id of names.filter(name => REPORT_ID.test(name))) {
          assertProject();
          try {
            const meta = await store.readJson(statePath(p, id)); checkRecord(p, meta, id);
            const r = wrap(meta);
            r.historical = true;
            loaded.push(r);
            if (reportNeedsRecovery(meta)) blockers.add(r);
          } catch (error) {
            // A bad record is isolated. An I/O failure could hide an unsettled writer, so retry the inventory on the next call.
            if (!(error instanceof SyntaxError) && !['PROJECT_REPORT_RECORD_INVALID', 'ENOENT', 'ENOTDIR', 'INVALID_FILE', 'UNSAFE_PATH', 'SYMLINK_REFUSED'].includes(error.code)) throw error;
            damagedReports.add(key(p, id));
          }
        }
        assertProject();
        // Publish admission and lineage together. Individual corrupt or retired legacy reports are isolated per reportId.
        for (const r of loaded) records.set(key(p, r.meta.reportId), r);
        if (blockers.size) deferredByProject.set(projectId, blockers);
        damaged.delete(projectId);
        preparation.ready = true;
      })().catch(error => {
        damaged.add(projectId);
        historyPreparation.delete(p);
        throw error;
      });
    }
    await preparation.job;
    // Each caller supplies its own authority after the shared disk wait.
    await authorizeCreator(p, ctx);
    assertProject();
  }

  function exclusive(r, action) {
    const job = r.control.catch(() => {}).then(action);
    r.control = job;
    job.catch(() => {});
    return job;
  }

  async function save(p, r) {
    const bytes = JSON.stringify(r.meta) + '\n';
    const writing = r.writes.catch(() => {}).then(() => store.write(statePath(p, r.meta.reportId), bytes, true));
    r.writes = writing;
    try { await writing; r.failedSave = false; } catch (error) { r.failedSave = true; throw error; }
  }

  function checkRecord(p, meta, id) {
    check(validReportPayload(meta, p.meta.projectId), 'PROJECT_REPORT_RECORD_INVALID');
    check(meta?.schemaVersion === 1 && meta.projectId === p.meta.projectId && meta.reportId === id && REPORT_ID.test(id)
      && ['queued', 'running', ...TERMINAL].includes(meta.state) && typeof meta.cleanupPending === 'boolean'
      && typeof meta.stopRequested === 'boolean' && typeof meta.taskCreating === 'boolean' && typeof meta.scheduleCreating === 'boolean'
      && typeof meta.writerStarting === 'boolean' && (meta.kind === 'evaluation' || typeof meta.language === 'string')
      && (!Object.hasOwn(meta, 'recoveryStop') || RECOVERY_STOP_OUTCOMES.has(meta.recoveryStop))
      && (!Object.hasOwn(meta, 'recoveryError') || typeof meta.recoveryError === 'string' && /^[A-Z0-9_]{1,96}$/.test(meta.recoveryError))
      && typeof meta.creator?.sessionPath === 'string' && meta.creator.sessionPath.length > 0
      && (meta.creator.sessionId === null || typeof meta.creator.sessionId === 'string' && meta.creator.sessionId.length > 0),
    'PROJECT_REPORT_RECORD_INVALID');
  }

  function current(p, r) {
    assertLive(p); check(!disposed, 'PROJECT_DISPOSED');
    check(records.get(key(p, r.meta.reportId)) === r && getProject(r.meta.projectId) === p && !r.failedSave, 'PROJECT_REPORT_RECORD_INVALID');
    check(!r.meta.stopRequested && r.meta.state === 'running', 'PROJECT_SUMMARY_STOPPED');
  }

  async function taskReceipt(p, r) {
    const meta = r.meta;
    check(typeof meta.taskId === 'string', 'PROJECT_REPORT_TASK_UNCONFIRMED');
    const task = await bounded(sdk.tasks.get(meta.taskId));
    check(task?.taskId === meta.taskId && task.pluginId === APP && task.scope === 'session' && task.handlerKey === HANDLER
      && task.delivery === 'next-step' && matchesReportTaskFields(meta, task.metadata)
      && typeof meta.creator?.sessionId === 'string' && meta.creator.sessionId.length > 0
      && task.parentSessionId === meta.creator.sessionId && task.parentSessionPath === meta.creator.sessionPath,
    'PROJECT_REPORT_TASK_UNCONFIRMED');
    return task;
  }

  function matchesCreatedReportTask(p, m, task) {
    return object(task) && typeof task.taskId === 'string' && task.taskId.length > 0
      && task.pluginId === APP && task.scope === 'session' && task.handlerKey === HANDLER
      && task.delivery === 'next-step' && matchesReportTaskFields(m, task.metadata)
      && typeof task.parentSessionId === 'string' && task.parentSessionId.length > 0
      && (m.creator?.sessionId === null || task.parentSessionId === m.creator?.sessionId)
      && task.parentSessionPath === m.creator?.sessionPath;
  }

  async function reconcileTaskCreation(p, r) {
    const m = r.meta;
    if (!m.taskCreating) return true;
    // Wait for any in-flight same-process create call before trusting a zero-match listing.
    if (r.taskCreatePending && r.taskCreatePromise) {
      try { await bounded(r.taskCreatePromise); } catch { /* settled or timed out */ }
      if (r.taskCreatePending) return false;
    }
    if (!m.taskCreating) return true;
    if (typeof sdk.tasks?.list !== 'function') return false;
    let listed;
    try { listed = await bounded(sdk.tasks.list()); }
    catch { return false; }
    if (!Array.isArray(listed)) return false;
    const sameReport = listed.filter(t => object(t) && t.pluginId === APP
      && t.metadata?.projectId === m.projectId && t.metadata?.reportId === m.reportId);
    const matching = sameReport.filter(t => matchesCreatedReportTask(p, m, t));
    if (sameReport.length !== matching.length || matching.length > 1) return false;
    if (matching.length === 1) {
      const found = matching[0];
      if (m.taskId && m.taskId !== found.taskId) return false;
      m.taskId = found.taskId;
      if (m.creator && m.creator.sessionId === null) m.creator.sessionId = found.parentSessionId;
      m.taskCreating = false;
      return true;
    }
    if (m.taskId) return false;
    m.taskCreating = false;
    return true;
  }

  async function reconcileScheduleCreation(p, r) {
    const m = r.meta;
    if (!m.scheduleCreating) return true;
    if (r.scheduleCreatePending && r.scheduleCreatePromise) {
      try { await bounded(r.scheduleCreatePromise); } catch { /* settled or timed out */ }
      if (r.scheduleCreatePending) return false;
    }
    if (!m.scheduleCreating) return true;
    if (typeof sdk.tasks?.listSchedules !== 'function') return false;
    let listed;
    try { listed = await bounded(sdk.tasks.listSchedules()); }
    catch { return false; }
    if (!Array.isArray(listed)) return false;
    const sameReport = listed.filter(s => object(s) && s.pluginId === APP && s.scope === 'app' && s.handlerKey === HANDLER
      && s.payload?.projectId === m.projectId && s.payload?.reportId === m.reportId);
    const matching = sameReport.filter(s => typeof s.scheduleId === 'string' && s.scheduleId.length > 0 && s.payload?.nonce === m.nonce);
    if (sameReport.length !== matching.length || matching.length > 1) return false;
    if (matching.length === 1) {
      const found = matching[0];
      if (m.scheduleId && m.scheduleId !== found.scheduleId) return false;
      m.scheduleId = found.scheduleId;
      m.scheduleCreating = false;
      return true;
    }
    if (!m.scheduleId) m.scheduleCleaned = true;
    m.scheduleCreating = false;
    return true;
  }

  async function readGuard(p, r) {
    current(p, r); const task = await taskReceipt(p, r); current(p, r);
    check(['pending', 'running'].includes(task.status), 'PROJECT_REPORT_TASK_INACTIVE');
  }

  function writerCleanupPending(m) {
    return m.writer?.sendPending === true || ['pending', 'unconfirmed'].includes(m.writer?.sendState)
      || m.recoveryStop === 'awaiting-send-receipt' || (!CONFIRMED_RECOVERY_STOPS.has(m.recoveryStop)
        && (m.writer?.cleanupPending === true || ACTIVE_WRITER_STATES.has(m.writer?.state)));
  }

  function summaryCleanupPending(m) {
    return m.cleanupPending || m.taskCreating || m.scheduleCreating || m.writerStarting || Boolean(m.scheduleId)
      || m.writer?.cleanupPending === true || ACTIVE_WRITER_STATES.has(m.writer?.state) || m.writer?.sendPending === true
      || ['pending', 'unconfirmed'].includes(m.writer?.sendState) || m.recoveryStop === 'awaiting-send-receipt';
  }

  function reportNeedsRecovery(m) {
    return !TERMINAL.has(m.state) || m.taskSettlement !== 'confirmed' || m.cleanupPending || m.taskCreating
      || m.scheduleCreating || m.writerStarting || Boolean(m.scheduleId) || writerCleanupPending(m);
  }

  function view(r) {
    const m = r.meta;
    if (m.kind === 'evaluation') return copy({
      ...reportTaskFields(m), taskId: m.taskId, state: r.historical && !TERMINAL.has(m.state) ? 'interrupted' : m.state,
      createdAt: m.createdAt, completedAt: m.completedAt ?? null, error: m.error ?? null,
      model: m.model, thinkingLevel: m.thinkingLevel, ghi: m.ghi, scoringVersion: m.scoringVersion,
      submitted: Boolean(m.artifact),
    });
    return copy({
      projectId: m.projectId, reportId: m.reportId, taskId: m.taskId, state: m.state, language: m.language,
      createdAt: m.createdAt, completedAt: m.completedAt ?? null, snapshotCapturedAt: m.snapshotCapturedAt ?? null,
      asOf: m.asOf ?? null, bytes: m.bytes ?? null,
      sha256: m.sha256 ?? null, error: m.error ?? null, cleanupPending: m.cleanupPending || r.failedSave,
      ...(r.historical && reportNeedsRecovery(m) ? { recoveryPending: true } : {}),
      stopRequested: m.stopRequested, taskSettlement: m.taskSettlement, delivery: m.delivery,
      snapshotAdvancedDuringWriting: m.snapshotAdvancedDuringWriting === true,
      sessionStop: m.recoveryStop || m.recoveryError ? {
        outcome: m.recoveryStop ?? null,
        confirmed: CONFIRMED_RECOVERY_STOPS.has(m.recoveryStop), error: m.recoveryError ?? null,
      } : null,
      leakFindings: m.leakFindings ?? [],
      writer: m.writer && !m.objective ? {
        sessionId: m.writer.sessionId, agentId: m.writer.agentId,
        state: CONFIRMED_RECOVERY_STOPS.has(m.recoveryStop) && ACTIVE_WRITER_STATES.has(m.writer.state) ? 'stopped' : m.writer.state,
        ...researchSessionDiagnostics(m.writer),
        ...(m.recoveryStop && RECOVERY_STOP_OUTCOMES.has(m.recoveryStop) ? { stopEvidence: m.recoveryStop } : {}),
        toolSelection: m.writer.toolSelection ?? null, model: m.writer.model ?? null,
        cleanupPending: CONFIRMED_RECOVERY_STOPS.has(m.recoveryStop) && ACTIVE_WRITER_STATES.has(m.writer.state) ? false : m.writer.cleanupPending,
      } : null,
    });
  }

  async function settle(p, r) {
    if (!r.meta.taskId || r.meta.taskCreating) return;
    if (!r.settlementPromise) {
      const job = (async () => {
        const m = r.meta;
        try {
          let task;
          try { task = await taskReceipt(p, r); }
          catch (err) {
            if (err?.code === 'NOT_FOUND' || err?.code === 'TASK_NOT_FOUND') {
              m.taskSettlement = 'confirmed'; m.taskError = null; await save(p, r); return;
            }
            throw err;
          }
          const good = ['completed', 'leak'].includes(m.state);
          const stopped = m.state === 'stopped' && (!m.error || m.error === 'PROJECT_REPORT_STOPPED') && typeof sdk.tasks.cancel === 'function';
          let terminal = task;
          if (['pending', 'running'].includes(task.status)) {
            const payload = {
              ...reportTaskFields(m), status: m.state,
              sha256: m.sha256 ?? null, bytes: m.bytes ?? null, cleanupPending: m.cleanupPending,
              asOf: m.asOf ?? null, snapshotCapturedAt: m.snapshotCapturedAt ?? null,
              snapshotAdvancedDuringWriting: m.snapshotAdvancedDuringWriting === true,
            };
            terminal = good
              ? await bounded(sdk.tasks.complete(m.taskId, payload))
              : stopped
                ? await bounded(sdk.tasks.cancel(m.taskId, m.error ?? 'PROJECT_REPORT_STOPPED'))
                : await bounded(sdk.tasks.fail(m.taskId, m.error ?? 'PROJECT_REPORT_STOPPED'));
          }
          check(terminal?.taskId === task.taskId && ['completed', 'failed', 'canceled', 'aborted'].includes(terminal.status), 'PROJECT_REPORT_TASK_UNCONFIRMED');
          m.taskSettlement = 'confirmed'; m.taskError = null; await save(p, r);
        } catch (error) {
          m.taskSettlement = 'unknown'; m.taskError = code(error);
          await save(p, r);
          return;
        }
        try {
          const delivery = await bounded(sdk.tasks.getDelivery(m.taskId));
          m.delivery = { state: delivery?.state ?? 'unknown', delivered: delivery?.delivered === true };
          m.deliveryError = null;
        } catch (error) {
          m.delivery = { state: 'unknown', delivered: false };
          m.deliveryError = code(error);
        }
        await save(p, r);
      })();
      r.settlementPromise = job;
      job.finally(() => { if (r.settlementPromise === job) r.settlementPromise = null; }).catch(() => {});
    }
    return r.settlementPromise;
  }

  async function unschedule(p, r) {
    if (!r.meta.scheduleId) return;
    if (!r.schedulePromise) {
      const job = (async () => {
        const id = r.meta.scheduleId;
        let receipt;
        try { receipt = await bounded(sdk.tasks.unschedule(id)); }
        catch (err) {
          if (['NOT_FOUND', 'SCHEDULE_NOT_FOUND'].includes(err?.code)) receipt = { ok: true };
          else throw err;
        }
        if (!receipt?.ok && ['NOT_FOUND', 'SCHEDULE_NOT_FOUND'].includes(receipt?.error?.code)) receipt = { ok: true };
        check(receipt?.ok === true, 'PROJECT_REPORT_SCHEDULE_UNCONFIRMED');
        r.meta.scheduleId = null; r.meta.scheduleCleaned = true; await save(p, r);
      })();
      r.schedulePromise = job;
      job.catch(() => { if (r.schedulePromise === job) r.schedulePromise = null; });
    }
    return r.schedulePromise;
  }

  function get(p, id) {
    check(typeof id === 'string' && REPORT_ID.test(id), 'PROJECT_INVALID_INPUT');
    const k = key(p, id), r = records.get(k);
    if (!r) throw failure(damagedReports.has(k) ? 'PROJECT_REPORT_RECORD_INVALID' : 'PROJECT_REPORT_NOT_FOUND');
    return r;
  }

  async function preserveAlternate(p, r, alternate) {
    const old = `${projectLocation(p)}/report/${alternate}`;
    let bytes;
    try { bytes = await store.read(old); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    await store.write(`${directory(p, r.meta.reportId)}/previous-${alternate}`, bytes);
    await store.remove(old);
  }

  async function prepareSummary(p, r, { guard, assertActive }) {
    let gathered;
    for (let attempt = 0; ; attempt++) {
      try { gathered = await gatherFacts(p.meta.projectId, { guard, assertActive }); break; }
      catch (error) { if (error.code !== 'PROJECT_SUMMARY_GRAPH_CHANGED' || attempt >= 1) throw error; }
    }
    let snapshot = null;
    const interruptions = [];
    if (objectiveSnapshot) {
      await guard();
      snapshot = await objectiveSnapshot(p.meta.projectId);
      await guard();
      if (snapshot !== null) {
        check(object(snapshot), 'OBJECTIVE_RECORD_INVALID');
        r.meta.objective = true;
        if (p.unconfirmedResults) interruptions.push('Delivery of some updates is unconfirmed.');
        if (p.coreBlocked) interruptions.push('Access to results is blocked.');
        if (p.persistenceFailed) interruptions.push('Changes could not be saved.');
      }
    }
    current(p, r); r.meta.asOf = gathered.asOf; r.meta.snapshotCapturedAt = Date.now(); await save(p, r);
    const input = await readInput(p);
    check(typeof input?.problem === 'string', 'PROJECT_RECORD_INVALID');
    const prompt = buildPrompt({ writerPrompt: await readWriterPrompt(), problem: input.problem,
      facts: gathered.facts, language: r.meta.language, snapshot, interruptions });
    check(Buffer.byteLength(prompt) <= 512 * 1024, 'PROJECT_SUMMARY_INPUT_TOO_LARGE');
    return { prompt, gathered };
  }

  async function publishSummary(p, r, { guard, assertActive }, terminal, gathered) {
    check(terminal?.state === 'completed' && terminal.modelStopReason === 'stop' && terminal.cleanupPending === false
      && typeof terminal.finalText === 'string' && terminal.finalText.trim(), 'PROJECT_SUMMARY_WRITER_FAILED');
    const bytes = Buffer.from(terminal.finalText, 'utf8'), leaks = leakFindings(terminal.finalText);
    const basename = leaks.length ? 'report.leaky.md' : 'report.md';
    // Every produced text survives even if the graph changed or publication
    // later fails. The unique artifact is never overwritten on retry.
    const artifact = `${directory(p, r.meta.reportId)}/${basename}`;
    await store.write(artifact, bytes);
    r.meta.artifact = artifact; r.meta.sha256 = hash(bytes); r.meta.bytes = bytes.length; r.meta.leakFindings = leaks;
    await save(p, r); current(p, r);
    r.meta.snapshotCheckedAt = Date.now();
    await withReportPublication(p.meta.projectId, { guard, assertActive, reportId: r.meta.reportId }, async latest => {
      const latestById = new Map(latest.facts.map(fact => [fact.fact_id, fact]));
      const changed = gathered.facts.some(fact => {
        const currentFact = latestById.get(fact.fact_id);
        return !currentFact || currentFact.markdown !== fact.markdown
          || JSON.stringify(currentFact.predecessors) !== JSON.stringify(fact.predecessors);
      });
      check(!changed, 'PROJECT_SUMMARY_FACT_REVOKED');
      r.meta.snapshotAdvancedDuringWriting = latest.asOf !== gathered.asOf;
      current(p, r);
      await exclusive(r, async () => {
        current(p, r);
        r.meta.publishedArtifact = artifact;
        r.meta.publishedSha256 = hash(bytes); r.meta.publishedBytes = bytes.length;
        await save(p, r);
        const alternate = leaks.length ? 'report.md' : 'report.leaky.md';
        await preserveAlternate(p, r, alternate); current(p, r);
        await store.write(`${projectLocation(p)}/report/${basename}`, bytes, true); current(p, r);
        r.meta.state = leaks.length ? 'leak' : 'completed'; r.meta.completedAt = Date.now();
        r.meta.cleanupPending = false; await save(p, r);
      });
    });
  }

  function submitEvaluation(p, r, assessment) {
    return exclusive(r, async () => {
      const m = r.meta;
      await readGuard(p, r);
      check(!m.artifact, 'EVALUATION_ALREADY_SUBMITTED');
      check((assessment.ghi !== null) === (m.scoringVersion !== null), 'EVALUATION_SCORE_INVALID');
      const artifact = `${directory(p, m.reportId)}/evaluation.json`;
      const bytes = Buffer.from(JSON.stringify({ ...reportTaskFields(m), model: m.model, thinkingLevel: m.thinkingLevel,
        scoringVersion: m.scoringVersion, ...assessment }) + '\n');
      await store.write(artifact, bytes); current(p, r);
      m.ghi = assessment.ghi;
      m.artifact = artifact; m.sha256 = hash(bytes); m.bytes = bytes.length;
      await save(p, r);
      return { submitted: true, reportId: m.reportId };
    });
  }

  async function run(p, r) {
    let terminal;
    try {
      await readGuard(p, r);
      try { await unschedule(p, r); } catch (error) { r.meta.cleanupPending = true; throw error; }
      current(p, r);
      const guard = () => readGuard(p, r), assertActive = () => current(p, r);
      const authority = { guard, assertActive };
      const { prompt, gathered } = r.evaluator ?? await prepareSummary(p, r, authority);
      const cwd = await store.mkdir(directory(p, r.meta.reportId)); current(p, r);
      r.meta.writerStarting = true; r.meta.cleanupPending = true; await save(p, r);
      const handle = await summaryWriter.start({
        projectId: r.meta.projectId, reportId: r.meta.reportId, prompt, cwd,
        ...(r.evaluator && { kind: 'evaluation', selection: r.evaluator.selection, allowEmptyTurn: () => Boolean(r.meta.artifact),
          startSeq: r.meta.startSeq, endSeq: r.meta.endSeq }),
        deadlineAt: Date.now() + REPORT_WRITER_DEADLINE_MS, assertActive,
        onBound: async binding => {
          // Preserve a late real identity even after stop; it is cleanup evidence,
          // never permission to start or publish a cancelled report.
          r.meta.writer = { ...(r.meta.writer ?? {}), ...copy(binding), state: 'preparing', cleanupPending: true };
          await save(p, r); current(p, r);
          r.evaluator?.bind(binding, authority, assessment => submitEvaluation(p, r, assessment));
          return { ok: true };
        },
        onUpdate: async snapshot => {
          r.meta.writer = copy(snapshot); await save(p, r); return { ok: true };
        },
      });
      r.handle = handle; r.meta.writerStarting = false; await save(p, r);
      terminal = await handle.done;
      r.meta.writer = copy(terminal); r.meta.cleanupPending = terminal?.cleanupPending !== false; await save(p, r);
      current(p, r);
      if (r.evaluator) {
        check(r.meta.artifact, terminal?.error?.code ?? 'EVALUATION_NOT_SUBMITTED');
        r.meta.state = 'completed'; r.meta.completedAt = Date.now(); await save(p, r);
      } else await publishSummary(p, r, authority, terminal, gathered);
    } catch (error) {
      r.meta.state = r.meta.stopRequested || disposed ? 'stopped' : 'failed';
      r.meta.error = code(error);
      if (r.handle) {
        try {
          terminal = await r.handle.stop(); r.meta.writer = copy(terminal);
          r.meta.cleanupPending = terminal?.cleanupPending !== false;
        } catch { r.meta.cleanupPending = true; }
      } else {
        r.meta.writerStarting = false;
        r.meta.cleanupPending = Boolean(r.meta.writer?.sessionId) || Boolean(r.meta.scheduleId) || r.meta.scheduleCreating;
      }
      await save(p, r).catch(() => {});
    } finally {
      r.evaluator?.close();
      r.evaluator = null;
      await settle(p, r).catch(() => {});
    }
    return view(r);
  }

  async function start(p, args, ctx) {
    check(!isProxy(args), 'PROJECT_INVALID_INPUT');
    await authorizeCreator(p, ctx);
    assertLive(p); check(!disposed, 'PROJECT_DISPOSED');
    check(typeof summaryWriter?.start === 'function', 'PROJECT_SUMMARY_UNAVAILABLE');
    check(validReportStart(args, p.meta.projectId), 'PROJECT_INVALID_INPUT');
    await prepareHistory(p, ctx);
    assertLive(p); check(!disposed, 'PROJECT_DISPOSED');
    const spec = reportKindSpec(args.kind);
    const extra = spec.recordFields(args);
    const slot = slotFor({ projectId: p.meta.projectId, ...extra });
    const deferred = [...(deferredByProject.get(p.meta.projectId) ?? [])].find(r => r.slot === slot);
    if (args.kind === 'evaluation') {
      const existing = active.get(slot) ?? [...records.values()].find(r => r.slot === slot && r.meta.state === 'completed' && !r.failedSave);
      if (existing && !existing.meta.stopRequested && ['queued', 'running', 'completed'].includes(existing.meta.state)) {
        return { ...view(existing), reused: true };
      }
      if (deferred) await stopHistorical(p, deferred);
    }
    const blocker = active.get(slot) ?? (args.kind !== 'evaluation' && deferred);
    check(!damaged.has(p.meta.projectId) && !admitting.has(slot), 'PROJECT_SUMMARY_BUSY');
    if (blocker) throw Object.assign(failure('PROJECT_SUMMARY_BUSY'), { reportId: blocker.meta.reportId, projectId: p.meta.projectId });
    const reportId = `report-${randomUUID()}`;
    const initialCreatorSessionId = typeof ctx?.sessionId === 'string' && ctx.sessionId
      ? ctx.sessionId
      : (ctx?.sessionPath === p.meta.creator?.sessionPath ? p.meta.creator.sessionId : null);
    const r = wrap({
      schemaVersion: 1, projectId: p.meta.projectId, reportId, state: 'queued',
      ...extra,
      language: args.language, creator: { sessionId: initialCreatorSessionId, sessionPath: ctx.sessionPath }, createdAt: Date.now(), taskId: null, taskCreating: false,
      scheduleId: null, scheduleCreating: false, scheduleCleaned: false, nonce: randomBytes(24).toString('hex'),
      writerStarting: false, writer: null, cleanupPending: false, stopRequested: false, taskSettlement: 'pending', delivery: null,
    });
    if (args.kind === 'evaluation') r.evaluator = args.evaluator;
    admitting.add(slot); records.set(key(p, reportId), r); active.set(slot, r);
    const assertNotStopped = () => {
      check(!disposed, 'PROJECT_DISPOSED'); check(!r.meta.stopRequested, 'PROJECT_SUMMARY_STOPPED');
    };
    const beforeCreate = marker => {
      // A stop during the marker write can still prevent the Host call entirely.
      if (disposed || r.meta.stopRequested) r.meta[marker] = false;
      assertNotStopped();
    };
    try {
      await store.mkdir(directory(p, reportId), true); await save(p, r);
      assertNotStopped();
      r.awaitingCreationReceipt = r.meta.taskCreating = true; await save(p, r);
      r.taskCreatePending = true;
      const taskCreatePromise = Promise.resolve().then(() => {
        beforeCreate('taskCreating');
        return sdk.tasks.create({
          scope: 'session', callToken: ctx.callToken, delivery: 'next-step', handlerKey: HANDLER,
          label: spec.label, metadata: reportTaskFields(r.meta),
        });
      });
      r.taskCreatePromise = taskCreatePromise;
      taskCreatePromise.finally(() => { r.taskCreatePending = false; }).catch(() => {});
      const task = await bounded(taskCreatePromise);
      check(task?.pluginId === APP && task.scope === 'session' && task.handlerKey === HANDLER && task.delivery === 'next-step'
        && typeof task.parentSessionId === 'string' && task.parentSessionId.length > 0
        && (r.meta.creator.sessionId === null || task.parentSessionId === r.meta.creator.sessionId)
        && task.parentSessionPath === ctx.sessionPath
        && matchesReportTaskFields(r.meta, task.metadata) && typeof task.taskId === 'string', 'PROJECT_REPORT_TASK_UNCONFIRMED');
      r.meta.creator.sessionId = task.parentSessionId;
      r.meta.taskId = task.taskId; r.awaitingCreationReceipt = r.meta.taskCreating = false; await save(p, r);
      assertNotStopped();
      r.awaitingCreationReceipt = r.meta.scheduleCreating = true; await save(p, r);
      r.scheduleCreatePending = true;
      const scheduleCreatePromise = Promise.resolve().then(() => {
        beforeCreate('scheduleCreating');
        return sdk.tasks.schedule({
          scope: 'app', handlerKey: HANDLER, runAt: Date.now(), label: 'Write Math report once',
          payload: { projectId: p.meta.projectId, reportId, nonce: r.meta.nonce },
        });
      });
      r.scheduleCreatePromise = scheduleCreatePromise;
      scheduleCreatePromise.finally(() => { r.scheduleCreatePending = false; }).catch(() => {});
      const schedule = await bounded(scheduleCreatePromise);
      check(schedule?.pluginId === APP && schedule.scope === 'app' && schedule.handlerKey === HANDLER && typeof schedule.scheduleId === 'string', 'PROJECT_REPORT_SCHEDULE_UNCONFIRMED');
      // An immediate handler can run before the schedule receipt. Never restore
      // a schedule that the handler already confirmed removed.
      if (!r.meta.scheduleCleaned) r.meta.scheduleId = schedule.scheduleId;
      r.awaitingCreationReceipt = r.meta.scheduleCreating = false; await save(p, r);
      assertNotStopped();
      if (args.kind === 'evaluation') return { ...view(r), reused: false };
      return { state: 'queued', projectId: p.meta.projectId, reportId, taskId: r.meta.taskId };
    } catch (error) {
      r.awaitingCreationReceipt = false;
      r.meta.error = code(error);
      r.meta.state = r.meta.stopRequested || disposed ? 'stopped' : 'failed';
      let scheduleUnconfirmed = false;
      try { await unschedule(p, r); } catch { scheduleUnconfirmed = true; }
      r.meta.cleanupPending = r.meta.taskCreating || r.meta.scheduleCreating || r.meta.writerStarting
        || r.meta.writer?.cleanupPending === true || r.failedSave || scheduleUnconfirmed;
      await save(p, r).catch(() => {});
      if (!r.meta.cleanupPending) {
        if (!r.meta.taskId && !r.meta.taskCreating) r.meta.taskSettlement = 'confirmed';
        else await settle(p, r).catch(() => {});
        if (r.meta.taskSettlement !== 'confirmed' && active.get(r.slot) === r) r.meta.error = 'PROJECT_SUMMARY_BUSY';
        if (r.meta.taskSettlement === 'confirmed' && active.get(r.slot) === r) active.delete(r.slot);
      }
      throw Object.assign(error, { reportId, projectId: p.meta.projectId });
    } finally { admitting.delete(slot); }
  }

  async function handle(event) {
    if (disposed || event?.kind !== 'schedule') return { status: 'ignored' };
    let p;
    try { p = getProject(event.input?.projectId); } catch { return { status: 'ignored' }; }
    const r = records.get(key(p, event.input?.reportId));
    if (!r || r.historical || active.get(r.slot) !== r || r.meta.state !== 'queued'
      || r.meta.nonce !== event.input?.nonce || r.meta.stopRequested) return { status: 'ignored' };
    r.meta.state = 'running'; // one dispatch owner, before the first await
    if (event.scheduleId) { r.meta.scheduleId = event.scheduleId; r.meta.scheduleCleaned = true; }
    r.job = track(p, (async () => { await save(p, r); return run(p, r); })());
    const result = await r.job;
    r.jobSettled = true;
    if (!r.meta.cleanupPending && r.meta.taskSettlement === 'confirmed' && !r.failedSave
      && active.get(r.slot) === r) active.delete(r.slot);
    return result;
  }

  function reportOperation(action) {
    return async (p, args, ctx, options) => {
      await authorizeCreator(p, ctx);
      await prepareHistory(p, ctx);
      const id = args.reportId, expected = resolveReportKind(options?.kind);
      const r = get(p, id);
      check((r.meta.kind ?? 'summary') === expected, 'PROJECT_REPORT_KIND_MISMATCH');
      return action(p, r, ctx);
    };
  }

  async function stageSummaryHtml(p, r, ctx, creator, artifact, input, inputSha256) {
    const m = r.meta, dir = directory(p, m.reportId);
    const unavailable = reason => ({ status: 'not-staged', reason });
    function clean() {
      try { assertLive(p); } catch { return false; }
      return !disposed && !r.failedSave && records.get(key(p, m.reportId)) === r
        && (m.kind ?? 'summary') === 'summary' && m.state === 'completed' && m.taskSettlement === 'confirmed'
        && !m.stopRequested && !summaryCleanupPending(m) && (!r.job || r.jobSettled)
        && !m.error && !m.archiveError && !m.taskError && !m.recoveryError
        && !m.flagged && !['flagged', 'invalid'].includes(m.sourceStatus)
        && Object.hasOwn(m, 'leakFindings') && Array.isArray(m.leakFindings) && m.leakFindings.length === 0
        && typeof creator.sessionId === 'string' && creator.sessionId && typeof creator.sessionPath === 'string'
        && creator.sessionPath === ctx.sessionPath
        && artifact === `${dir}/report.md` && artifact === (m.publishedArtifact ?? m.artifact)
        && inputSha256 === (m.publishedArtifact ? m.publishedSha256 : m.sha256)
        && input.length === (m.publishedArtifact ? m.publishedBytes : m.bytes);
    }
    if (!clean()) return unavailable('SUMMARY_HTML_NOT_CLEAN');
    if (input.length > SUMMARY_HTML_INPUT_MAX_BYTES) return unavailable('SUMMARY_HTML_SIZE_LIMIT');
    let markdown;
    try { markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input); }
    catch { return unavailable('SUMMARY_HTML_NOT_CLEAN'); }
    if (!markdown.trim() || leakFindings(markdown).length) return unavailable('SUMMARY_HTML_NOT_CLEAN');

    let output;
    try {
      const { renderSummaryHtml } = await import('./summary-render.mjs');
      const rendered = await renderSummaryHtml(markdown);
      if (Buffer.byteLength(rendered, 'utf8') > SUMMARY_HTML_MAX_BYTES) return unavailable('SUMMARY_HTML_SIZE_LIMIT');
      output = Buffer.from(rendered, 'utf8');
    } catch (error) {
      return unavailable(error?.code === 'SUMMARY_HTML_NOT_SELF_CONTAINED' ? error.code : 'SUMMARY_HTML_RENDER_FAILED');
    }

    // Serialize only local derivative storage. The original Markdown and its
    // delivery metadata remain authoritative; no HTML receipt is cached there.
    const name = `${dir}/report.html`;
    let witness;
    try {
      witness = await exclusive(r, async () => {
        if (!clean()) return null;
        let saved;
        try { saved = await store.readWitness(name); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
        if (!saved?.bytes.equals(output)) {
          if (!clean()) return null;
          await store.write(name, output, true);
          saved = await store.readWitness(name);
          check(saved.bytes.equals(output), 'SUMMARY_HTML_STORAGE_FAILED');
        }
        return saved.identity;
      });
    } catch { return unavailable('SUMMARY_HTML_STORAGE_FAILED'); }
    if (witness === null || !clean()) return unavailable('SUMMARY_HTML_NOT_CLEAN');

    try { await authorizeCreator(p, ctx); } catch { return unavailable('SUMMARY_HTML_CREATOR_DENIED'); }
    try {
      if (await store.fileIdentity(name) !== witness) return unavailable('SUMMARY_HTML_STORAGE_FAILED');
    } catch { return unavailable('SUMMARY_HTML_STORAGE_FAILED'); }
    if (!clean()) return unavailable('SUMMARY_HTML_NOT_CLEAN');
    let receipt;
    try {
      receipt = await bounded(sdk.resources.stage({ path: store.absolute(name), name: 'math-progress-report.html', mime: 'text/html', deliverAs: 'attachment' }));
    } catch { return unavailable('SUMMARY_HTML_STAGE_FAILED'); }
    if (receipt?.ok === false || receipt?.error) return unavailable('SUMMARY_HTML_STAGE_FAILED');
    const resource = receipt?.resource;
    if (resource?.kind !== 'session-file' || typeof resource.fileId !== 'string' || !resource.fileId
      || resource.sessionId !== creator.sessionId) return unavailable('SUMMARY_HTML_STAGE_INVALID');
    if (!clean()) return unavailable('SUMMARY_HTML_NOT_CLEAN');
    return {
      status: 'staged',
      resource: { kind: 'session-file', fileId: resource.fileId, sessionId: resource.sessionId },
      sha256: hash(output), bytes: output.length,
    };
  }

  async function listEvaluations(p, ctx) {
    await authorizeCreator(p, ctx);
    await prepareHistory(p, ctx);
    return [...records.values()].filter(r => r.meta.projectId === p.meta.projectId && r.meta.kind === 'evaluation')
      .map(view).sort((a, b) => b.createdAt - a.createdAt);
  }

  async function result(p, r, ctx) {
    const m = r.meta;
    if (m.kind === 'evaluation') {
      check(m.state === 'completed' && !r.failedSave, 'PROJECT_REPORT_NOT_READY');
      const bytes = await store.read(`${directory(p, m.reportId)}/evaluation.json`);
      check(bytes.length === m.bytes && hash(bytes) === m.sha256, 'PROJECT_REPORT_ARTIFACT_INVALID');
      return JSON.parse(bytes);
    }
    check(['completed', 'leak'].includes(m.state) && !m.cleanupPending && !r.failedSave, 'PROJECT_REPORT_NOT_READY');
    if (m.state === 'leak') return { ...view(r), saved: true, status: 'leak' };
    const expectedSessionId = typeof ctx?.sessionId === 'string' && ctx.sessionId
      ? ctx.sessionId
      : (ctx?.sessionPath === m.creator?.sessionPath && typeof m.creator?.sessionId === 'string' && m.creator.sessionId
        ? m.creator.sessionId
        : (ctx?.sessionPath === p.meta.creator?.sessionPath && typeof p.meta.creator?.sessionId === 'string' && p.meta.creator.sessionId
          ? p.meta.creator.sessionId : null));
    const artifact = m.publishedArtifact ?? m.artifact;
    check(artifact === `${directory(p, m.reportId)}/report.md`, 'PROJECT_REPORT_ARTIFACT_INVALID');
    const expectedBytes = m.publishedArtifact ? m.publishedBytes : m.bytes;
    const expectedHash = m.publishedArtifact ? m.publishedSha256 : m.sha256;
    const bytes = await store.read(artifact);
    check(bytes.length === expectedBytes && hash(bytes) === expectedHash, 'PROJECT_REPORT_ARTIFACT_INVALID');
    let markdownResult, stagedSessionId;
    try {
      const receipt = await sdk.resources.stage({ path: store.absolute(artifact), name: 'math-progress-report.md', mime: 'text/markdown', deliverAs: 'attachment' });
      const resource = receipt?.resource;
      check(receipt?.ok !== false && !receipt?.error && resource?.kind === 'session-file'
        && typeof resource.fileId === 'string' && resource.fileId
        && typeof resource.sessionId === 'string' && resource.sessionId
        && (expectedSessionId === null || resource.sessionId === expectedSessionId),
      'PROJECT_REPORT_STAGE_INVALID');
      stagedSessionId = resource.sessionId;
      m.delivery = { state: 'staged', delivered: false, fileId: resource.fileId }; await save(p, r);
      markdownResult = {
        ...view(r), saved: true, status: 'ok', fileId: resource.fileId,
        resource: { kind: 'session-file', fileId: resource.fileId, sessionId: resource.sessionId },
        fullTextInFile: true, ...(bytes.length <= 16384 ? { report: bytes.toString('utf8') } : {}),
      };
    } catch (error) {
      m.delivery = { state: 'failed', delivered: false, error: code(error) }; await save(p, r);
      return { ...view(r), saved: true, status: 'delivery-failed', error: { code: 'PROJECT_REPORT_EXPORT_FAILED', cause: code(error) } };
    }
    return { ...markdownResult, html: await stageSummaryHtml(p, r, ctx, { sessionId: stagedSessionId, sessionPath: ctx.sessionPath }, artifact, bytes, expectedHash) };
  }

  async function stopInternal(p, r) {
    return exclusive(r, async () => {
      const receiptOwned = r.awaitingCreationReceipt === true;
      if (!receiptOwned && TERMINAL.has(r.meta.state) && !r.meta.cleanupPending && r.meta.taskSettlement === 'confirmed') return view(r);
      // Admission will validate its own receipt. Waiting here can deadlock the
      // Host callback, and listing cannot prove what is still being created.
      const taskCreatingReconciled = !receiptOwned && r.meta.taskCreating ? await reconcileTaskCreation(p, r) : false;
      const scheduleCreatingReconciled = !receiptOwned && r.meta.scheduleCreating ? await reconcileScheduleCreation(p, r) : false;
      const terminalState = r.meta.state;
      r.meta.stopRequested = true; if (!TERMINAL.has(terminalState)) r.meta.state = 'stopped';
      r.meta.cleanupPending ||= r.meta.taskCreating || r.meta.scheduleCreating || r.meta.writerStarting;
      await save(p, r);
      if (receiptOwned && !r.job) return view(r);
      let unscheduleFailed = false;
      try { await unschedule(p, r); } catch { unscheduleFailed = true; r.meta.cleanupPending = true; }
      if (r.handle) {
        delete r.meta.recoveryStop; delete r.meta.recoveryError;
        try { const stopped = await r.handle.stop(); r.meta.writer = copy(stopped); r.meta.cleanupPending = stopped?.cleanupPending !== false; }
        catch { r.meta.cleanupPending = true; }
      } else if (r.meta.writer?.sessionId) {
        delete r.meta.recoveryStop; delete r.meta.recoveryError;
        try {
          const stopped = await confirmResearchSessionStop(sdk, r.meta.writer, { allowMissingSession: true, allowUnconfirmedSend: true, trustAbortFalse: TERMINAL.has(terminalState) });
          r.meta.recoveryStop = stopped.abortOutcome;
          r.meta.cleanupPending = !CONFIRMED_RECOVERY_STOPS.has(stopped.abortOutcome);
        } catch (error) { r.meta.recoveryError = code(error); r.meta.cleanupPending = true; }
      } else if (r.meta.writerStarting) {
        // If no live handle or session exists during an explicit stop, clear stale writerStarting so the project isn't bricked.
        if (!r.job || r.jobSettled) { r.meta.writerStarting = false; r.meta.cleanupPending = false; }
        else r.meta.cleanupPending = true;
      } else if ((taskCreatingReconciled || scheduleCreatingReconciled) && !unscheduleFailed && !r.failedSave
        && !r.meta.taskCreating && !r.meta.scheduleCreating && !r.meta.scheduleId) {
        r.meta.cleanupPending = false;
        if (!r.meta.taskId) r.meta.taskSettlement = 'confirmed';
      }
      if (receiptOwned) r.meta.cleanupPending ||= r.meta.taskCreating || r.meta.scheduleCreating
        || r.meta.writerStarting || Boolean(r.meta.scheduleId) || r.failedSave;
      await save(p, r); await settle(p, r);
      if (!r.meta.cleanupPending && r.meta.taskSettlement === 'confirmed' && (!r.job || r.jobSettled)
        && active.get(r.slot) === r) active.delete(r.slot);
      return view(r);
    });
  }

  async function stopHistorical(p, r) {
    return exclusive(r, async () => {
      assertLive(p); check(!disposed, 'PROJECT_DISPOSED');
      const m = r.meta;
      if (!reportNeedsRecovery(m)) return view(r);
      const unfinished = !TERMINAL.has(m.state);
      if (m.taskCreating) await reconcileTaskCreation(p, r);
      if (m.scheduleCreating) await reconcileScheduleCreation(p, r);
      // Historical reports have no live in-process writer start; clear stale writerStarting once reconciled.
      if (m.writerStarting && !m.writer?.sessionId) m.writerStarting = false;
      let pending = m.taskCreating || m.scheduleCreating || r.failedSave;
      if (unfinished) m.stopRequested = true;
      // Make the unresolved stop durable before Host side effects. Keep the recorded
      // state until cleanup and task settlement actually succeed.
      const stopWriter = !CONFIRMED_RECOVERY_STOPS.has(m.recoveryStop)
        && (unfinished || m.cleanupPending || writerCleanupPending(m));
      m.cleanupPending = true;
      await save(p, r);
      if (m.scheduleId) {
        try {
          const id = m.scheduleId, schedule = await bounded(sdk.tasks.getSchedule(id));
          if (schedule === null) {
            m.scheduleId = null; m.scheduleCleaned = true;
          } else {
            check(schedule?.scheduleId === id && schedule.pluginId === APP && schedule.scope === 'app' && schedule.handlerKey === HANDLER
              && schedule.payload?.projectId === m.projectId && schedule.payload.reportId === m.reportId
              && schedule.payload.nonce === m.nonce, 'PROJECT_REPORT_SCHEDULE_UNCONFIRMED');
            await unschedule(p, r);
          }
        } catch { pending = true; }
      }
      if (stopWriter && m.writer?.sessionId) {
        delete m.recoveryStop; delete m.recoveryError;
        try {
          check(m.writer.kind === `math-${m.kind ?? 'summary'}:${m.projectId}:${m.reportId}`
            && m.writer.cwd === store.absolute(directory(p, m.reportId)), 'PROJECT_REPORT_WRITER_UNCONFIRMED');
          const stopped = await confirmResearchSessionStop(sdk, m.writer, { allowMissingSession: true, allowUnconfirmedSend: true, trustAbortFalse: !unfinished });
          m.recoveryStop = stopped.abortOutcome;
          if (CONFIRMED_RECOVERY_STOPS.has(stopped.abortOutcome)) m.writerStarting = false;
        } catch (error) { pending = true; m.recoveryError = code(error); }
      }
      m.cleanupPending = pending || writerCleanupPending(m);
      if (!m.cleanupPending && m.taskSettlement !== 'confirmed') {
        if (!m.taskId && !m.taskCreating) m.taskSettlement = 'confirmed';
        else await settle(p, r);
      }
      if (unfinished && !m.cleanupPending && m.taskSettlement === 'confirmed') {
        m.state = 'stopped'; m.error = 'PROJECT_REPORT_STOPPED';
      }
      await save(p, r);
      if (!reportNeedsRecovery(m)) {
        const blockers = deferredByProject.get(m.projectId);
        blockers?.delete(r);
        if (!blockers?.size) deferredByProject.delete(m.projectId);
      }
      return view(r);
    });
  }

  if (sdk.tasks?.registerHandler) {
    registration = await bounded(sdk.tasks.registerHandler(HANDLER, {
      run: handle,
      abort: async taskId => {
        if (disposed) return { status: 'ignored' };
        for (const r of records.values()) if (!r.historical && r.meta.taskId === taskId) return stopInternal(getProject(r.meta.projectId), r);
        return { status: 'ignored' };
      },
    }));
    if (registration?.ready) await bounded(registration.ready);
  }

  async function dispose() {
    disposed = true;
    const errors = [];
    for (const r of active.values()) {
      try { await stopInternal(getProject(r.meta.projectId), r); } catch (error) { errors.push({ code: code(error) }); }
    }
    let writer = { cleanupPending: false, errors: [] };
    if (summaryWriter?.dispose) { try { writer = await summaryWriter.dispose(); } catch (error) { writer = { cleanupPending: true, errors: [{ code: code(error) }] }; } }
    if (registration?.disposeAsync) await registration.disposeAsync(); else if (typeof registration === 'function') registration();
    return {
      cleanupPending: damaged.size > 0 || active.size > 0 || deferredByProject.size > 0 || hasUnopenedHistory()
        || writer?.cleanupPending !== false || errors.length > 0,
      errors: [...errors, ...(writer?.errors ?? [])],
    };
  }

  function hasUnopenedHistory() {
    // Only this process's exclusive Project creation rules out prior reports.
    // Do not list or load old metadata to make a shutdown claim.
    for (const p of projects()) {
      if (!historyPreparation.get(p)?.ready && isFreshProject(p) !== true) return true;
    }
    return false;
  }

  function dashboardShutdownIdle() {
    return !disposed && active.size === 0 && deferredByProject.size === 0 && damaged.size === 0 && !hasUnopenedHistory();
  }

  return Object.freeze({
    start, listEvaluations,
    status: reportOperation((_p, r) => view(r)),
    result: reportOperation(result),
    stop: reportOperation((p, r) => r.historical ? stopHistorical(p, r) : stopInternal(p, r)),
    dispose, dashboardShutdownIdle,
  });
}
