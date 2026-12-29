import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { resetManagedDashboardSlot } from '../runtime/research-runtime.mjs';
import { normalizeProjectLineage } from '../data-compat.mjs';
import { readSeedReviewAlerts } from '../seed-provenance.mjs';
import { workspaceIpcCapacityRefusal, workspaceProjectBusy } from '../dashboard-monitor-transport.mjs';
import {
  PAUSED_DASHBOARD_STATES,
  buildDashboardCatalog,
  isHistoricalOrDerivedCandidateViewable,
  isIdleForkedDashboardItem,
  selectDefaultFallbackRootId,
} from './dashboard-catalog.mjs';
import { BASE, check, fields, isProjectSuperseded, isHiddenFromPrimaryDashboard, setupTaskSettled } from './primitives.mjs';
import { dashboardAgentAvailable } from './dashboard-authority.mjs';

export function createDashboardSelection({
  library,
  store, isClosing, isDisposed, projects, ownSessions, listAgents, projectIsLive, getGoalDashboard,
  dashboardProjectReliable, dashboardFollowPermits, getFollowStamp, publicationPending,
  currentAfterPreparation, savedProjectId, ensureProjectDetails, makeDashboardViewReader, createCore,
  readPublished, readLineage, getArtifact, dataDir,
}) {
  const { isArchived } = library;
  const hidden = meta => isHiddenFromPrimaryDashboard(meta) || isArchived(meta.projectId);
  const dashboardSurfaceSelections = new Map();
  const dashboardSurfaceReaders = new Map();
  function forgetSurfaceReaders(projectId) {
    for (const [key, reader] of dashboardSurfaceReaders) {
      if (reader.projectId === projectId) dashboardSurfaceReaders.delete(key);
    }
  }
  const DASHBOARD_AVAILABILITY_TTL_MS = 10000;
  const dashboardDiskAvailability = new Map();
  let dashboardHostSnapshot = null;
  let dashboardHostSnapshotInflight = null;

  function invalidateDashboardProjectAvailability(projectId = null) {
    if (projectId) dashboardDiskAvailability.delete(projectId);
    else dashboardDiskAvailability.clear();
    dashboardHostSnapshot = null;
    dashboardHostSnapshotInflight = null;
  }
  function isDashboardHostSnapshotFresh() {
    return !!dashboardHostSnapshot && (Date.now() - dashboardHostSnapshot.at) < DASHBOARD_AVAILABILITY_TTL_MS;
  }
  function isDashboardProjectPresentOnDisk(p, { force = false } = {}) {
    const projectId = p?.meta?.projectId;
    if (!projectId) return false;
    const now = Date.now();
    const cached = !force ? dashboardDiskAvailability.get(projectId) : null;
    if (cached && (now - cached.at) < DASHBOARD_AVAILABILITY_TTL_MS) return cached.ok;
    let ok = true, cacheable = true;
    try {
      const metaStat = lstatSync(store.absolute(`${BASE}/${projectId}/project.json`));
      const sharedStat = lstatSync(store.absolute(`context/projects/${projectId}/shared`));
      ok = metaStat.isFile() && sharedStat.isDirectory();
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') ok = false;
      else cacheable = false;
    }
    if (cacheable) dashboardDiskAvailability.set(projectId, { at: now, ok });
    return ok;
  }
  async function refreshDashboardHostSnapshot({ force = false } = {}) {
    if (isClosing() || isDisposed()) return dashboardHostSnapshot;
    if (!force && isDashboardHostSnapshotFresh()) return dashboardHostSnapshot;
    if (!force && dashboardHostSnapshotInflight) return dashboardHostSnapshotInflight;
    const job = (async () => {
      const mainAgents = new Set([...projects.values()].map(p => p.meta.main?.agentId).filter(Boolean));
      const [sessionsResult, agentsResult] = await Promise.all([
        Promise.all([...mainAgents].map(agentId => ownSessions(agentId))).catch(() => null),
        listAgents().catch(() => null),
      ]);
      const sessionsOk = Boolean(sessionsResult);
      const agentsOk = agentsResult?.ok !== false && !agentsResult?.error && Array.isArray(agentsResult?.agents);
      const sessions = sessionsOk
        ? new Map(sessionsResult.flat().map(row => [row.sessionId, row.lifecycle]))
        : dashboardHostSnapshot?.sessions;
      const agents = agentsOk
        ? new Map(agentsResult.agents.filter(a => dashboardAgentAvailable(a, true)).map(a => [a.id, a.state]))
        : dashboardHostSnapshot?.agents;
      const at = sessionsOk && agentsOk ? Date.now() : (dashboardHostSnapshot?.at ?? 0);
      if (dashboardHostSnapshotInflight === job) dashboardHostSnapshot = { at, sessions, agents };
      return dashboardHostSnapshot;
    })();
    dashboardHostSnapshotInflight = job;
    job.finally(() => { if (dashboardHostSnapshotInflight === job) dashboardHostSnapshotInflight = null; }).catch(() => {});
    return job;
  }
  function isDashboardProjectAvailable(p, { forceDisk = false, live } = {}) {
    if (!p || !isDashboardProjectPresentOnDisk(p, { force: forceDisk })) return false;
    const main = p.meta.main;
    const { sessions, agents } = dashboardHostSnapshot ?? {};
    if (sessions && main?.sessionId && !sessions.has(main.sessionId)) return false;
    if (agents && main?.agentId && !agents.has(main.agentId)) return false;
    if (sessions?.get(main?.sessionId) === 'archived' || agents?.get(main?.agentId) === 'retired') {
      return !(live ?? projectIsLive(p));
    }
    return true;
  }
  function dashboardCatalogDescriptor(p, { checkAvailable = true, forceDisk = false } = {}) {
    const goals = getGoalDashboard();
    const m = p.meta;
    const hiddenFromPrimary = hidden(m);
    const superseded = isProjectSuperseded(m);
    const staging = m?.lifecycle === 'staging';
    const reliable = !hiddenFromPrimary && dashboardProjectReliable(p);
    const live = reliable && projectIsLive(p);
    const rootEligible = reliable && (!checkAvailable || isDashboardProjectAvailable(p, { forceDisk, live })) && dashboardFollowPermits(p);
    const g = goals?.peekState(m.projectId);
    const liveProject = live && rootEligible;
    const lifecycle = liveProject ? goals?.monitorLifecycle(m.projectId) : null;
    return {
      projectId: m.projectId,
      title: m.title ?? null,
      hiddenFromPrimary,
      superseded,
      staging,
      rootEligible,
      live: liveProject,
      goalState: g?.state ?? null,
      goalActivationOrder: Number.isSafeInteger(lifecycle?.activation?.order) ? lifecycle.activation.order : 0,
      goalUpdatedAt: g?.updatedAt ?? null,
      goalCompletedAt: g?.completion?.at ?? null,
      updatedAt: m.updatedAt ?? null,
      createdAt: m.createdAt ?? null,
      isForkedOrNextGen: Boolean(m.derivedFrom) || (Number.isInteger(m.workspaceGeneration) && m.workspaceGeneration >= 2),
    };
  }
  function dashboardCatalogDescriptors() {
    const map = new Map();
    for (const p of projects.values()) map.set(p.meta.projectId, dashboardCatalogDescriptor(p));
    return map;
  }
  async function prepareDeferredGoalsForCatalog() {
    const goals = getGoalDashboard();
    if (isClosing() || isDisposed()) return;
    for (const p of projects.values()) {
      if (hidden(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectPresentOnDisk(p)) continue;
      if (goals?.peekState(p.meta.projectId)?.historicalDeferred === true) {
        await goals.prepareProject(p.meta.projectId).catch(() => {});
      }
    }
  }
  function isIdleForkedDashboardCandidate(p) {
    if (!p) return false;
    return isIdleForkedDashboardItem(dashboardCatalogDescriptor(p, { checkAvailable: false }));
  }
  function dashboardCatalogResultFor(primaryRootId, selectedProjectId = null, descriptors = dashboardCatalogDescriptors()) {
    const result = buildDashboardCatalog(descriptors, primaryRootId, selectedProjectId);
    const catalog = result.projectIds.map(id => projects.get(id)).filter(Boolean);
    return { ...result, catalog };
  }
  function dashboardCatalogFor(primaryRootId, selectedProjectId = null) {
    return dashboardCatalogResultFor(primaryRootId, selectedProjectId).catalog;
  }

  function hasCatalogFallbackCandidates() {
    const goals = getGoalDashboard();
    if (isClosing() || isDisposed()) return false;
    for (const p of projects.values()) {
      if (hidden(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectPresentOnDisk(p)) continue;
      const g = goals?.peekState(p.meta.projectId);
      if (g?.historicalDeferred === true
        || g?.state === 'completed'
        || PAUSED_DASHBOARD_STATES.has(g?.state)
        || isIdleForkedDashboardCandidate(p)) {
        return true;
      }
    }
    return false;
  }
  function lineageCandidateDescriptor(p, historyEligible = false) {
    const norm = normalizeProjectLineage(p.meta, { projectId: p.meta.projectId });
    return {
      projectId: p.meta.projectId,
      staging: p.meta?.lifecycle === 'staging',
      historyEligible,
      goalLineageId: norm?.goalLineageId ?? null,
      derivedSourceProjectId: norm?.derivedFrom?.sourceProjectId ?? null,
    };
  }
  function isHistoricalOrDerivedViewable(candidate, catalog, selectedProjectId = null) {
    if (!candidate || candidate.meta?.lifecycle === 'staging' || isArchived(candidate.meta.projectId)) return false;
    if (!dashboardProjectReliable(candidate) || !dashboardFollowPermits(candidate) || !isDashboardProjectAvailable(candidate, { forceDisk: true })) {
      return false;
    }
    const selProj = selectedProjectId ? projects.get(selectedProjectId) : null;
    return isHistoricalOrDerivedCandidateViewable(
      lineageCandidateDescriptor(candidate, true),
      catalog.map(item => lineageCandidateDescriptor(item)),
      selProj ? lineageCandidateDescriptor(selProj) : null,
    );
  }

  function catalogAccess(base) {
    const readable = ['active', 'snapshot', 'saved'].includes(base?.state);
    const project = readable && projects.get(base.projectId);
    const unavailable = base?.state === 'unavailable';
    const pending = unavailable && publicationPending();
    const catalogRecoverable = unavailable && hasCatalogFallbackCandidates();
    return {
      baseReadable: readable && (!project || !hidden(project.meta)),
      canSelect: readable || base?.state === 'idle' || pending || catalogRecoverable,
      catalogRecoverable,
    };
  }

  async function withSelection(guard, surfaceKey, action) {
    if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
    const cur = await workspaceDashboard.current(guard, surfaceKey);
    const project = projects.get(cur?.projectId);
    if (!project || !['active', 'saved', 'snapshot'].includes(cur.state)) return { state: 'unavailable' };
    const main = project.meta.main, stamp = getFollowStamp(project), choice = dashboardSurfaceSelections.get(surfaceKey);
    const current = () => guard() === true && !isClosing() && !isDisposed() && projects.get(cur.projectId) === project
      && dashboardSurfaceSelections.get(surfaceKey) === choice && project.meta.main === main
      && (choice?.fromLibrary || !isArchived(cur.projectId))
      && getFollowStamp(project) === stamp && dashboardFollowPermits(project);
    if (!current()) return { state: 'unavailable' };
    const value = await action(cur.projectId, current, choice?.openedFamily);
    return current() ? value : { state: 'unavailable' };
  }

  async function scopedCurrent(target, guard, surfaceKey, projectList) {
    const goals = getGoalDashboard();
    if (target.detailsDeferred) await ensureProjectDetails(target).catch(() => {});
    if (goals?.peekState(target.meta.projectId)?.historicalDeferred === true) {
      await goals.prepareProject(target.meta.projectId).catch(() => {});
    }
    if (guard() !== true) return { state: 'unavailable' };
    if (!dashboardProjectReliable(target) || !dashboardFollowPermits(target)) return { state: 'unavailable' };
    const liveTarget = projectIsLive(target);
    let scoped = dashboardSurfaceReaders.get(surfaceKey);
    if (!scoped || scoped.projectId !== target.meta.projectId || scoped.live !== liveTarget) {
      scoped = {
        projectId: target.meta.projectId,
        live: liveTarget,
        generation: randomUUID(),
        asOf: Date.now(),
        read: makeDashboardViewReader(target, 'active', undefined, null),
      };
      dashboardSurfaceReaders.set(surfaceKey, scoped);
    }
    return Object.freeze({
      state: liveTarget ? 'active' : 'saved',
      projectId: target.meta.projectId,
      generation: scoped.generation,
      ...(liveTarget ? {} : { asOf: scoped.asOf }),
      ...(projectList ? { projects: projectList } : {}),
    });
  }

  // The library can open any authorized entry, including one outside the
  // switcher's window. Its selection belongs only to this local App surface.
  async function libraryRequest(input, guard, surfaceKey) {
    const { action, projectId } = input;
    check(['list', 'read', 'archive', 'restore', 'reset_description', 'open', 'close'].includes(action), 'PROJECT_INVALID_INPUT');
    if (action === 'close') {
      dashboardSurfaceSelections.delete(surfaceKey);
      dashboardSurfaceReaders.delete(surfaceKey);
      return { state: 'idle' };
    }
    // Library entries belong to the project and outlive its Main sessions.
    function allow(p) {
      if (!setupTaskSettled(p.meta) || p.meta.taskError || !dashboardFollowPermits(p)) return null;
      const stamp = getFollowStamp(p);
      return () => check(guard() && !isClosing() && projects.get(p.meta.projectId) === p && !p.meta.creatorRejected
        && getFollowStamp(p) === stamp && dashboardFollowPermits(p), 'PROJECT_DASHBOARD_VIEW_DENIED');
    }
    if (action !== 'open') return library.request(input, allow);
    fields(input, ['action', 'projectId', 'artifactId', 'archived'], ['action', 'projectId']);
    const p = projects.get(projectId);
    check(p && p.meta.lifecycle !== 'staging', 'PROJECT_NOT_FOUND');
    const current = allow(p);
    check(current, 'PROJECT_OWNER_DENIED');
    const entry = await library.selected(p, input);
    current();
    dashboardSurfaceSelections.set(surfaceKey, { projectId, fromLibrary: true, openedFamily: entry?.artifactFamilyId });
    dashboardSurfaceReaders.delete(surfaceKey);
    return scopedCurrent(p, guard, surfaceKey);
  }

  const workspaceDashboard = Object.freeze({
    libraryRequest,
    async current(guard, surfaceKey = 'default') {
      const selected = dashboardSurfaceSelections.get(surfaceKey);
      if (selected?.fromLibrary) {
        const target = projects.get(selected.projectId);
        if (!isDashboardProjectPresentOnDisk(target)) return { state: 'unavailable' };
        return scopedCurrent(target, guard, surfaceKey);
      }
      const goals = getGoalDashboard();
      const baseCurrent = await currentAfterPreparation(guard);
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const { baseReadable, canSelect, catalogRecoverable } = catalogAccess(baseCurrent);
      const reset = () => {
        dashboardSurfaceSelections.delete(surfaceKey);
        dashboardSurfaceReaders.delete(surfaceKey);
        return baseCurrent?.projectId && isArchived(baseCurrent.projectId) ? { state: 'idle' } : baseCurrent;
      };
      if (!canSelect) return reset();
      const hasDeferredGoal = [...projects.values()].some(
        p => !hidden(p.meta) && dashboardProjectReliable(p) && dashboardFollowPermits(p)
          && isDashboardProjectPresentOnDisk(p) && goals?.peekState(p.meta.projectId)?.historicalDeferred === true,
      );
      if (!hasDeferredGoal && !baseReadable && selectDefaultFallbackRootId(dashboardCatalogDescriptors()) === null) return reset();
      // Only preparation and Host refresh depend on cache freshness. Choose the surface once.
      if (hasDeferredGoal || !baseReadable || projects.size > 1 && !isDashboardHostSnapshotFresh()) {
        if (hasDeferredGoal) {
          await prepareDeferredGoalsForCatalog();
          if (guard() !== true) return { state: 'unavailable' };
        }
        const hasAnyViewableRoot = baseReadable
          || [...projects.values()].some(p => !hidden(p.meta) && dashboardProjectReliable(p) && dashboardFollowPermits(p)
            && isDashboardProjectPresentOnDisk(p)
            && (goals?.peekState(p.meta.projectId)?.state === 'completed'
              || PAUSED_DASHBOARD_STATES.has(goals?.peekState(p.meta.projectId)?.state)
              || isIdleForkedDashboardCandidate(p)));
        if (hasAnyViewableRoot && projects.size > 0) {
          // A failed archive authorization supersedes any cached catalog candidate.
          await refreshDashboardHostSnapshot({ force: catalogRecoverable });
          if (guard() !== true) return { state: 'unavailable' };
        }
      }
      const descriptors = dashboardCatalogDescriptors();
      const defaultRootId = baseReadable ? baseCurrent.projectId
        : selectDefaultFallbackRootId(descriptors, savedProjectId());
      if (!defaultRootId) return reset();
      const { catalog, entries: projectList } = dashboardCatalogResultFor(defaultRootId, selected?.projectId ?? null, descriptors);
      let chosen = null;
      if (selected?.projectId) {
        const candidate = projects.get(selected.projectId);
        if (candidate && (catalog.includes(candidate) || isHistoricalOrDerivedViewable(candidate, catalog))) chosen = candidate;
      }
      if (baseReadable && (!chosen || chosen.meta.projectId === baseCurrent.projectId)) {
        if (selected && !chosen) dashboardSurfaceSelections.delete(surfaceKey);
        dashboardSurfaceReaders.delete(surfaceKey);
        return projectList ? Object.freeze({ ...baseCurrent, projects: projectList }) : baseCurrent;
      }
      const target = chosen || projects.get(defaultRootId);
      if (!target || !dashboardProjectReliable(target) || !dashboardFollowPermits(target) || !isDashboardProjectAvailable(target)) return reset();
      return scopedCurrent(target, guard, surfaceKey, projectList);
    },
    async select(targetProjectId, guard, surfaceKey = 'default') {
      const goals = getGoalDashboard();
      if (guard() !== true || isClosing() || isDisposed()) return { state: 'unavailable' };
      const baseCurrent = await currentAfterPreparation(guard);
      const { baseReadable, canSelect } = catalogAccess(baseCurrent);
      if (guard() !== true || !canSelect) {
        return { state: 'unavailable' };
      }
      await prepareDeferredGoalsForCatalog();
      await refreshDashboardHostSnapshot({ force: true });
      if (guard() !== true) return { state: 'unavailable' };
      const descriptors = dashboardCatalogDescriptors();
      const defaultRootId = baseReadable
        ? baseCurrent.projectId
        : selectDefaultFallbackRootId(descriptors);
      const selected = dashboardSurfaceSelections.get(surfaceKey);
      const { catalog } = dashboardCatalogResultFor(defaultRootId, selected?.projectId ?? null, descriptors);
      let target = catalog.find(p => p.meta.projectId === targetProjectId) || null;
      if (!target) {
        const candidate = projects.get(targetProjectId);
        if (isHistoricalOrDerivedViewable(candidate, catalog, selected?.projectId ?? null)) {
          target = candidate;
        }
      }
      if (!target) {
        // If target existed in projects but was cleared on disk or in Host, return unavailable (409)
        // without corrupting the current surface selection.
        const known = projects.get(targetProjectId);
        if (known && !isDashboardProjectAvailable(known, { forceDisk: true })) return { state: 'unavailable' };
        return { state: 'forbidden' };
      }
      if (!isDashboardProjectAvailable(target, { forceDisk: true })) {
        invalidateDashboardProjectAvailability(target.meta.projectId);
        return { state: 'unavailable' };
      }
      if (baseReadable && target.meta.projectId === baseCurrent.projectId) {
        dashboardSurfaceSelections.delete(surfaceKey);
        dashboardSurfaceReaders.delete(surfaceKey);
      } else {
        if (target.detailsDeferred) await ensureProjectDetails(target).catch(() => {});
        await goals.prepareProject(target.meta.projectId).catch(() => {});
        if (guard() !== true) return { state: 'unavailable' };
        if (!dashboardProjectReliable(target) || !dashboardFollowPermits(target)) return { state: 'unavailable' };
        dashboardSurfaceSelections.set(surfaceKey, { projectId: target.meta.projectId });
        dashboardSurfaceReaders.delete(surfaceKey);
      }
      resetManagedDashboardSlot(createCore, target.meta.projectId);
      return workspaceDashboard.current(guard, surfaceKey);
    },
    async read(selection, generation, guard, surfaceKey = 'default') {
      const scoped = dashboardSurfaceReaders.get(surfaceKey);
      if (scoped && scoped.generation === generation) {
        const available = dashboardSurfaceSelections.get(surfaceKey)?.fromLibrary
          ? isDashboardProjectPresentOnDisk : isDashboardProjectAvailable;
        const current = () => !isClosing() && !isDisposed() && guard() === true && dashboardSurfaceReaders.get(surfaceKey) === scoped
          && (dashboardSurfaceSelections.get(surfaceKey)?.fromLibrary || !isArchived(scoped.projectId));
        try {
          if (!current()) return { state: 'unavailable' };
          const target = projects.get(scoped.projectId);
          if (!target || !dashboardProjectReliable(target) || !dashboardFollowPermits(target)
            || !available(target) || projectIsLive(target) !== scoped.live) {
            dashboardSurfaceReaders.delete(surfaceKey);
            return { state: 'unavailable' };
          }
          const value = await scoped.read(selection, current);
          return current() ? value : { state: 'unavailable' };
        } catch (error) {
          if (!current()) return { state: 'unavailable' };
          if (error === workspaceProjectBusy) return workspaceProjectBusy;
          const capacity = workspaceIpcCapacityRefusal(error);
          if (capacity) {
            const target = projects.get(scoped.projectId);
            if (target && dashboardProjectReliable(target) && dashboardFollowPermits(target)
              && available(target) && projectIsLive(target) === scoped.live) return capacity;
          }
          const errCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
          if (errCode !== 'WORKSPACE_MONITOR_UNAVAILABLE' && errCode !== 'PROJECT_DASHBOARD_VIEW_DENIED') {
            console.warn(`[hana-math:dashboard] scoped read unavailable (${scoped.projectId}): ${errCode}`);
          }
          const target = projects.get(scoped.projectId);
          if (!target || !isDashboardProjectPresentOnDisk(target, { force: true })
            || errCode === 'PROJECT_MAIN_DENIED' || errCode === 'PROJECT_OWNER_DENIED') {
            invalidateDashboardProjectAvailability(scoped.projectId);
            dashboardSurfaceSelections.delete(surfaceKey);
            dashboardSurfaceReaders.delete(surfaceKey);
          }
          return { state: 'unavailable' };
        }
      }
      // A business request never loads absent historical scope.
      return readPublished(selection, generation, guard);
    },

    getProjectLineage(guard, surfaceKey = 'default') {
      return withSelection(guard, surfaceKey, readProjectLineage);
    },
  });

  async function readProjectLineage(projectId, guard) {
    const p = projects.get(projectId);
    const norm = normalizeProjectLineage(p.meta, { projectId: p.meta.projectId });
    const catalog = dashboardCatalogFor(projectId, projectId);
    let activeProjectId = p.meta.projectId;
    let activeWorkspaceGeneration = norm.workspaceGeneration ?? 1;
    const historicalGenerations = [];
    if (norm.projectKind === 'primary' && norm.goalLineageId) {
      const rec = await readLineage(norm.goalLineageId);
      if (guard() !== true) return { state: 'unavailable' };
      if (rec) {
        activeProjectId = rec.activeProjectId || activeProjectId;
        activeWorkspaceGeneration = Number.isInteger(rec.activeWorkspaceGeneration)
          ? rec.activeWorkspaceGeneration
          : activeWorkspaceGeneration;
        for (const g of rec.generations || []) {
          if (!g || g.projectId === activeProjectId || isArchived(g.projectId)) continue;
          const hist = projects.get(g.projectId);
          const selectable = Boolean(hist && isHistoricalOrDerivedViewable(hist, catalog));
          historicalGenerations.push({
            projectId: g.projectId,
            workspaceGeneration: g.workspaceGeneration,
            title: typeof hist?.meta?.title === 'string' && hist.meta.title.trim() ? hist.meta.title.trim() : null,
            lifecycle: hist?.meta?.lifecycle || g.status || 'superseded',
            status: g.status || 'superseded',
            sourceArtifactId: g.sourceArtifactId ?? null,
            selectable,
          });
        }
        historicalGenerations.sort((a, b) => (b.workspaceGeneration - a.workspaceGeneration));
      }
    }
    let derivedFrom = null;
    if (norm.derivedFrom && typeof norm.derivedFrom.sourceProjectId === 'string' && !isArchived(norm.derivedFrom.sourceProjectId)) {
      const srcProj = projects.get(norm.derivedFrom.sourceProjectId);
      let sourceArtifactTitle = null;
      let sourceArtifactDisplayVersion = null;
      if (norm.derivedFrom.sourceArtifactId) {
        try {
          const art = await getArtifact({
            projectId: norm.derivedFrom.sourceProjectId,
            artifactId: norm.derivedFrom.sourceArtifactId,
            refreshValidity: false,
          });
          if (art?.artifact && !isArchived(srcProj?.meta.projectId, art.artifact.artifactFamilyId)) {
            sourceArtifactTitle = typeof art?.artifact?.title === 'string' ? art.artifact.title : null;
            sourceArtifactDisplayVersion = typeof art.artifact.displayVersion === 'string' ? art.artifact.displayVersion : null;
          }
        } catch { /* optional display enrichment */ }
      }
      if (guard() !== true) return { state: 'unavailable' };
      const sourceSelectable = Boolean(
        srcProj && (
          catalog.some(item => item.meta.projectId === srcProj.meta.projectId)
          || isHistoricalOrDerivedViewable(srcProj, catalog)
        ),
      );
      derivedFrom = {
        sourceProjectId: norm.derivedFrom.sourceProjectId,
        sourceProjectTitle: typeof srcProj?.meta?.title === 'string' && srcProj.meta.title.trim() ? srcProj.meta.title.trim() : null,
        sourceArtifactId: norm.derivedFrom.sourceArtifactId ?? null,
        sourceArtifactTitle,
        sourceArtifactDisplayVersion,
        mode: norm.derivedFrom.mode ?? null,
        sourceSelectable,
      };
    }
    const seedReviewAlerts = await readSeedReviewAlerts(dataDir, p.meta.projectId);
    if (guard() !== true) return { state: 'unavailable' };
    return {
      projectId: p.meta.projectId,
      title: typeof p.meta.title === 'string' && p.meta.title.trim() ? p.meta.title.trim() : null,
      projectKind: norm.projectKind,
      lifecycle: norm.lifecycle,
      isSuperseded: isProjectSuperseded(p.meta),
      goalLineageId: norm.goalLineageId ?? null,
      workspaceGeneration: norm.workspaceGeneration ?? null,
      activeProjectId,
      activeWorkspaceGeneration,
      historicalGenerations,
      derivedFrom,
      seedReviewAlerts: {
        count: seedReviewAlerts.count,
        pendingCount: seedReviewAlerts.pendingCount,
        alerts: seedReviewAlerts.alerts.filter(a => a.reviewStatus === 'pending_review').slice(-20).map((a) => ({
          alertId: a.alertId,
          sourceFactId: a.sourceFactId,
          reporterProjectId: a.reporterProjectId,
          reporterProjectTitle: a.reporterProjectTitle ?? null,
          reason: a.reason,
          evidenceSummary: a.evidenceSummary ?? null,
          sourceFactStatus: a.sourceFactStatus,
          reviewStatus: a.reviewStatus,
          createdAt: a.createdAt,
        })),
      },
    };
  }
  return { workspaceDashboard, withSelection, invalidateDashboardProjectAvailability, forgetSurfaceReaders };
}
