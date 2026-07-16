(function initBlockedStatus(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.QuListaBlockedStatus = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createBlockedStatus() {
  'use strict';

  const BLOCK_REASONS = Object.freeze([
    'missing_items',
    'container_not_parked',
    'container_missing',
  ]);
  const READY_CONTAINER_STATUSES = new Set([
    'PARKED',
    'AT_SORTING_STATION',
    'IN_SORTING_STATION',
    'IN_SORTING',
    'SORTING',
    'SORTED',
    'CLASSIFIED',
    'RECEIVED',
    'AVAILABLE',
  ]);
  const PENDING_CONTAINER_STATUSES = new Set([
    'IN_TRANSIT',
    'TRANSIT',
    'IN_WAY',
    'ON_WAY',
    'ON_THE_WAY',
    'CREATED',
    'PICKING',
  ]);
  const DEFAULT_SOURCE_MAX_AGE_MS = 15 * 60 * 1000;
  const MAX_FUTURE_SKEW_MS = 2 * 60 * 1000;

  function normalizePtl(value) {
    const text = String(value || '').trim().toUpperCase();
    if (!text) return '';
    const match = text.match(/(?:PTL)?\s*0*(\d{1,3})A?\b/);
    return match ? `PTL${match[1].padStart(3, '0')}A` : text;
  }

  function normalizeQu(value) {
    return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
  }

  function numberOrNull(value) {
    if (value == null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : null;
  }

  function normalizeReason(value) {
    const reason = String(value || '').trim().toLowerCase();
    return BLOCK_REASONS.includes(reason) ? reason : 'unspecified';
  }

  function normalizeContainerTracking(value) {
    if (!value || typeof value !== 'object') return null;
    return {
      source: ['dashboard', 'fsk'].includes(value.source) ? value.source : 'unknown',
      sourcePtl: normalizePtl(value.sourcePtl),
      parked: numberOrNull(value.parked),
      total: numberOrNull(value.total),
      inTransit: numberOrNull(value.inTransit) ?? 0,
      inWay: numberOrNull(value.inWay) ?? 0,
      sourceUpdatedAt: value.sourceUpdatedAt || null,
    };
  }

  function normalizeBlockedEntry(value) {
    const input = value && typeof value === 'object' ? value : {};
    const ptl = normalizePtl(input.ptl);
    const physicalPtl = normalizePtl(input.physicalPtl);
    const reason = normalizeReason(input.reason || input.blockReason);
    const physicalPtlDifferent = Boolean(
      physicalPtl
      && physicalPtl !== ptl
      && (input.physicalPtlDifferent || input.isPhysicalPtlDifferent || input.physicalPtl)
    );
    const tracksContainers = reason === 'container_not_parked';

    return {
      ...input,
      id: String(input.id || '').trim(),
      ptl,
      qu: normalizeQu(input.qu),
      qty: numberOrNull(input.qty),
      missingQty: numberOrNull(input.missingQty),
      reason,
      physicalPtlDifferent,
      physicalPtl: physicalPtlDifferent ? physicalPtl : '',
      readyForResort: tracksContainers && Boolean(input.readyForResort),
      readyAt: tracksContainers && input.readyForResort ? (input.readyAt || null) : null,
      trackingStatus: tracksContainers ? (input.trackingStatus || null) : null,
      containerTracking: tracksContainers ? normalizeContainerTracking(input.containerTracking) : null,
      lastContainerCheckAt: tracksContainers ? (input.lastContainerCheckAt || null) : null,
    };
  }

  function sourceTimestamp(value) {
    const timestamp = Date.parse(value || '');
    return Number.isFinite(timestamp) ? timestamp : 0;
  }

  function isFreshSourceTime(value, nowMs, maxAgeMs = DEFAULT_SOURCE_MAX_AGE_MS) {
    const timestamp = sourceTimestamp(value);
    if (!timestamp || !Number.isFinite(nowMs)) return false;
    const age = nowMs - timestamp;
    return age >= -MAX_FUTURE_SKEW_MS && age <= maxAgeMs;
  }

  function normalizeContainerStatus(value) {
    return String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  }

  function makeFskCandidate(entry, assignmentState, nowMs, maxAgeMs) {
    const orders = Array.isArray(assignmentState?.orders) ? assignmentState.orders : [];
    const candidates = orders
      .filter(order => normalizeQu(order?.qu) === entry.qu && !order?.completedAt && order?.sourceActive !== false)
      .map(order => {
        const total = numberOrNull(order.containersTotal);
        const parked = numberOrNull(order.containersReady)
          ?? (Array.isArray(order.parkedContainers) ? order.parkedContainers.length : null);
        const inTransit = numberOrNull(order.containersInTransit)
          ?? (Array.isArray(order.containersInTransitIds) ? order.containersInTransitIds.length : 0);
        const inWay = numberOrNull(order.containersInWay)
          ?? (Array.isArray(order.containersInWayIds) ? order.containersInWayIds.length : 0);
        const hasSignal = total != null || parked != null || inTransit > 0 || inWay > 0 || order.readyForQueue === true;
        if (!hasSignal) return null;
        const ready = order.readyForQueue === true || Boolean(
          total != null
          && total > 0
          && parked != null
          && parked >= total
          && inTransit === 0
          && inWay === 0
        );
        const observedAt = order.sourceObservedAt || order.observedAt || order.sourceUpdatedAt || order.updatedAt || null;
        if (!isFreshSourceTime(observedAt, nowMs, maxAgeMs)) return null;
        return {
          ready,
          timestamp: sourceTimestamp(observedAt),
          tracking: {
            source: 'fsk',
            sourcePtl: normalizePtl(order.actualPtl || order.ptl || order.pc),
            parked,
            total,
            inTransit,
            inWay,
            sourceUpdatedAt: observedAt,
          },
        };
      })
      .filter(Boolean)
      .sort((left, right) => right.timestamp - left.timestamp);
    return candidates[0] || null;
  }

  function dashboardContainers(data) {
    const direct = Array.isArray(data?.containers) ? data.containers : null;
    const raw = Array.isArray(data?.raw?.containerInfo) ? data.raw.containerInfo : null;
    return direct || raw || [];
  }

  function makeDashboardCandidate(entry, dashboardData, nowMs, maxAgeMs) {
    const dashboard = dashboardData && typeof dashboardData === 'object' ? dashboardData : {};
    const matches = Object.entries(dashboard)
      .filter(([, data]) => {
        const status = String(data?.status || '').trim().toLowerCase();
        const observedAt = data?.fetchedAt || data?.lastActivity || data?.updatedAt;
        return normalizeQu(data?.qu) === entry.qu
          && !data?.stale
          && !data?.error
          && status !== 'error'
          && isFreshSourceTime(observedAt, nowMs, maxAgeMs);
      })
      .sort(([leftPtl, leftData], [rightPtl, rightData]) => {
        const leftPhysical = entry.physicalPtlDifferent
          && normalizePtl(leftData?.ptl || leftPtl) === entry.physicalPtl ? 1 : 0;
        const rightPhysical = entry.physicalPtlDifferent
          && normalizePtl(rightData?.ptl || rightPtl) === entry.physicalPtl ? 1 : 0;
        if (leftPhysical !== rightPhysical) return rightPhysical - leftPhysical;
        const leftUpdated = sourceTimestamp(leftData?.fetchedAt || leftData?.lastActivity || leftData?.updatedAt);
        const rightUpdated = sourceTimestamp(rightData?.fetchedAt || rightData?.lastActivity || rightData?.updatedAt);
        return rightUpdated - leftUpdated;
      });
    const match = matches[0];
    if (!match) return null;

    const [rawPtl, data] = match;
    const containers = dashboardContainers(data);
    const total = numberOrNull(data?.totalContainers ?? data?.raw?.totalContainers)
      ?? (containers.length ? containers.length : null);
    const explicitAll = typeof data?.allContainersInSorting === 'boolean'
      ? data.allContainersInSorting
      : (typeof data?.raw?.allContainersInSorting === 'boolean' ? data.raw.allContainersInSorting : null);
    let parked = 0;
    let pending = 0;
    let unknown = 0;

    for (const container of containers) {
      const status = normalizeContainerStatus(container?.status);
      if (container?.inSortingStation === true || READY_CONTAINER_STATUSES.has(status)) parked++;
      else if (container?.inSortingStation === false || PENDING_CONTAINER_STATUSES.has(status)) pending++;
      else unknown++;
    }

    let ready = null;
    if (explicitAll != null) ready = explicitAll;
    else if (pending > 0) ready = false;
    else if (containers.length && unknown === 0 && parked >= (total ?? containers.length)) ready = true;
    if (ready == null) return null;

    const updatedAt = data?.fetchedAt || data?.lastActivity || data?.updatedAt || null;
    return {
      ready,
      timestamp: sourceTimestamp(updatedAt),
      tracking: {
        source: 'dashboard',
        sourcePtl: normalizePtl(data?.ptl || rawPtl),
        parked,
        total,
        inTransit: pending,
        inWay: 0,
        sourceUpdatedAt: updatedAt,
      },
    };
  }

  function evaluateContainerReadiness(entry, dashboardData, assignmentState, nowMs = Date.now(), maxAgeMs = DEFAULT_SOURCE_MAX_AGE_MS) {
    if (entry.reason !== 'container_not_parked' || !entry.qu) return null;
    const dashboard = makeDashboardCandidate(entry, dashboardData, nowMs, maxAgeMs);
    const fsk = makeFskCandidate(entry, assignmentState, nowMs, maxAgeMs);
    if (dashboard && fsk) return dashboard.timestamp >= fsk.timestamp ? dashboard : fsk;
    return dashboard || fsk || null;
  }

  function reconcileBlockedEntries(entries, dashboardData, assignmentState, nowValue, options = {}) {
    const now = nowValue || new Date().toISOString();
    const nowMs = sourceTimestamp(now) || Date.now();
    const maxAgeMs = Number(options.maxSourceAgeMs) > 0
      ? Number(options.maxSourceAgeMs)
      : DEFAULT_SOURCE_MAX_AGE_MS;
    const transitions = [];
    const normalized = (Array.isArray(entries) ? entries : []).map(rawEntry => {
      const entry = normalizeBlockedEntry(rawEntry);
      const evaluation = evaluateContainerReadiness(entry, dashboardData, assignmentState, nowMs, maxAgeMs);
      if (!evaluation) return entry;

      const tracking = normalizeContainerTracking(evaluation.tracking);
      const nextReady = evaluation.ready === true;
      const trackingChanged = JSON.stringify(entry.containerTracking) !== JSON.stringify(tracking);
      const readinessChanged = entry.readyForResort !== nextReady;
      if (!trackingChanged && !readinessChanged) return entry;

      const next = {
        ...entry,
        readyForResort: nextReady,
        readyAt: nextReady ? (entry.readyAt || now) : null,
        trackingStatus: nextReady ? 'ready_for_resort' : 'waiting_containers',
        containerTracking: tracking,
        lastContainerCheckAt: now,
        updatedAt: now,
      };
      if (!entry.readyForResort && nextReady) {
        transitions.push({
          id: entry.id,
          ptl: entry.ptl,
          qu: entry.qu,
          from: 'waiting_containers',
          to: 'ready_for_resort',
          source: tracking?.source || null,
          sourcePtl: tracking?.sourcePtl || null,
          timestamp: now,
        });
      }
      return next;
    });

    return {
      entries: normalized,
      transitions,
      changed: JSON.stringify(Array.isArray(entries) ? entries : []) !== JSON.stringify(normalized),
    };
  }

  function closeDisappearedBlockedEntries(entries, dashboardData, checkedPtls, nowValue, options = {}) {
    const sourceEntries = Array.isArray(entries) ? entries : [];
    const dashboard = dashboardData && typeof dashboardData === 'object' ? dashboardData : {};
    const checkedValues = checkedPtls instanceof Set
      ? Array.from(checkedPtls)
      : (Array.isArray(checkedPtls) ? checkedPtls : []);
    const checked = new Set(checkedValues.map(normalizePtl).filter(Boolean));
    const checkedData = new Map();
    const now = nowValue || new Date().toISOString();
    const nowMs = sourceTimestamp(now) || Date.now();
    const maxAgeMs = Number(options.maxSourceAgeMs) > 0
      ? Number(options.maxSourceAgeMs)
      : DEFAULT_SOURCE_MAX_AGE_MS;

    for (const [rawPtl, data] of Object.entries(dashboard)) {
      const ptl = normalizePtl(data?.ptl || rawPtl);
      const status = String(data?.status || '').trim().toLowerCase();
      const observedAt = data?.fetchedAt || data?.lastActivity || data?.updatedAt;
      if (!checked.has(ptl) || !data || typeof data !== 'object' || data.stale || data.error || status === 'error'
        || !isFreshSourceTime(observedAt, nowMs, maxAgeMs)) continue;
      const previous = checkedData.get(ptl);
      const previousTime = sourceTimestamp(previous?.fetchedAt || previous?.lastActivity || previous?.updatedAt);
      const currentTime = sourceTimestamp(data.fetchedAt || data.lastActivity || data.updatedAt);
      if (!previous || currentTime >= previousTime) checkedData.set(ptl, data);
    }

    const visibleQus = new Set();
    for (const data of checkedData.values()) {
      const qu = normalizeQu(data?.qu);
      if (qu) visibleQus.add(qu);
    }

    const remaining = [];
    const closed = [];
    for (const rawEntry of sourceEntries) {
      const entry = normalizeBlockedEntry(rawEntry);
      const checkedPtl = entry.physicalPtlDifferent && entry.physicalPtl
        ? entry.physicalPtl
        : entry.ptl;
      const data = checkedData.get(checkedPtl);
      const observedStatus = String(data?.status || '').trim().toLowerCase();
      const observedQu = normalizeQu(data?.qu);
      const disappeared = observedStatus === 'empty'
        || Boolean(observedQu && observedQu !== entry.qu);

      if (!entry.qu || !data || !disappeared || visibleQus.has(entry.qu)) {
        remaining.push(rawEntry);
        continue;
      }

      closed.push({
        entry,
        id: entry.id,
        ptl: entry.ptl,
        qu: entry.qu,
        checkedPtl,
        observedStatus: observedStatus || null,
        observedQu: observedQu || null,
        reason: 'quadrant_disappeared',
        closedAt: now,
      });
    }

    return {
      entries: remaining,
      closed,
      changed: closed.length > 0,
    };
  }

  return {
    BLOCK_REASONS,
    DEFAULT_SOURCE_MAX_AGE_MS,
    closeDisappearedBlockedEntries,
    evaluateContainerReadiness,
    normalizeBlockedEntry,
    normalizePtl,
    normalizeQu,
    reconcileBlockedEntries,
  };
});
