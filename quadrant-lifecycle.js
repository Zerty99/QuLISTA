'use strict';

const crypto = require('node:crypto');

function upper(value) {
  return String(value || '').trim().toUpperCase();
}

function iso(value) {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function strings(value) {
  return Array.from(new Set((Array.isArray(value) ? value : [])
    .map(item => upper(typeof item === 'object' ? item?.id : item))
    .filter(Boolean)))
    .sort();
}

function same(a, b) {
  return stableStringify(a) === stableStringify(b);
}

function makeEvent(eventType, record, meta, payload = {}, options = {}) {
  const qu = upper(options.qu || record?.qu);
  const observedAt = iso(options.observedAt || meta.observedAt || record?.observedAt || record?.fetchedAt) || new Date().toISOString();
  const source = options.source || 'runner_pk';
  const pk = upper(options.pk || record?.pc);
  const ptl = upper(options.ptl || record?.ptl);
  const sourceKey = String(options.sourceKey || record?.sourceKey || [source, pk || ptl, qu].filter(Boolean).join(':')).slice(0, 160);
  const actors = strings(options.actors || record?.users);
  const occurredAt = iso(options.occurredAt);
  const intervalStartedAt = iso(options.intervalStartedAt);
  const eventId = crypto.createHash('sha256').update(stableStringify({
    runtimeId: String(meta.runtimeId || ''),
    eventType,
    qu,
    sourceKey,
    observedAt,
    payload,
  })).digest('hex');
  return {
    eventId,
    qu,
    sourceKey,
    eventType,
    source,
    observedAt,
    occurredAt,
    intervalStartedAt,
    timePrecision: options.timePrecision || (occurredAt ? 'inferred' : 'observed'),
    centerCode: upper(options.centerCode || record?.sourceCenterCode || meta.centerCode),
    pk: pk || null,
    ptl: ptl || null,
    rfid: upper(options.rfid),
    poz: upper(options.poz),
    actors,
    msd: iso(options.msd || record?.msd),
    payload,
  };
}

function parkingSummary(record) {
  return {
    phase: upper(record?.parkingPhase),
    status: String(record?.status || ''),
    readyForQueue: Boolean(record?.readyForQueue),
    pickedItems: Number.isFinite(Number(record?.pickedItems)) ? Number(record.pickedItems) : null,
    skuInParkedContainers: Number.isFinite(Number(record?.skuInParkedContainers)) ? Number(record.skuInParkedContainers) : null,
    containersReady: Number.isFinite(Number(record?.containersReady)) ? Number(record.containersReady) : null,
    containersTotal: Number.isFinite(Number(record?.containersTotal)) ? Number(record.containersTotal) : null,
    parkedContainers: strings(record?.parkedContainers),
    transitContainers: strings(record?.containersInTransitIds),
    wayContainers: strings(record?.containersInWayIds),
    consumable: String(record?.consumable || '').slice(0, 160),
  };
}

function parkingKey(record) {
  return upper(record?.qu) || String(record?.sourceKey || '');
}

function deriveParkingLifecycleEvents(previousRecords, nextRecords, meta = {}) {
  const previous = new Map((Array.isArray(previousRecords) ? previousRecords : []).map(record => [parkingKey(record), record]));
  const next = new Map((Array.isArray(nextRecords) ? nextRecords : []).map(record => [parkingKey(record), record]));
  const events = [];
  const baseline = Boolean(meta.baseline);
  const observedAt = iso(meta.observedAt) || new Date().toISOString();

  for (const [key, current] of Array.from(next.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const before = previous.get(key) || null;
    if (baseline || !before) {
      events.push(makeEvent(baseline ? 'pk_baseline_observed' : 'pk_first_observed', current, meta, parkingSummary(current), {
        observedAt,
        source: 'runner_pk',
      }));
      continue;
    }

    if (upper(before.pc) !== upper(current.pc)) {
      events.push(makeEvent('pk_changed', current, meta, {
        from: upper(before.pc),
        to: upper(current.pc),
      }, {
        observedAt,
        source: 'runner_pk',
      }));
    }

    const beforeParked = strings(before.parkedContainers);
    const afterParked = strings(current.parkedContainers);
    const addedParked = afterParked.filter(id => !beforeParked.includes(id));
    if (addedParked.length) {
      events.push(makeEvent('parked_containers_added', current, meta, {
        addedContainers: addedParked,
        beforeCount: beforeParked.length,
        afterCount: afterParked.length,
        totalContainers: parkingSummary(current).containersTotal,
      }, {
        observedAt,
        occurredAt: current.sourceUpdatedAt,
        intervalStartedAt: before.observedAt || meta.previousObservedAt,
        timePrecision: 'interval',
      }));
    }

    const beforeTransit = new Set(strings(before.containersInTransitIds));
    const transitEntries = Array.isArray(current.containersInTransitEntries) ? current.containersInTransitEntries : [];
    for (const entry of transitEntries) {
      const id = upper(entry?.id);
      if (!id || beforeTransit.has(id)) continue;
      const pickedAt = iso(entry?.pickedAtDateTime);
      events.push(makeEvent('container_picked', current, meta, { containerId: id }, {
        observedAt,
        occurredAt: pickedAt,
        timePrecision: pickedAt ? 'source' : 'observed',
      }));
    }

    if (upper(before.parkingPhase) !== upper(current.parkingPhase)) {
      events.push(makeEvent('parking_phase_changed', current, meta, {
        from: upper(before.parkingPhase),
        to: upper(current.parkingPhase),
      }, {
        observedAt,
        occurredAt: current.sourceUpdatedAt,
        timePrecision: current.sourceUpdatedAt ? 'inferred' : 'observed',
      }));
    }

    const beforePicked = Number.isFinite(Number(before.pickedItems)) ? Number(before.pickedItems) : null;
    const afterPicked = Number.isFinite(Number(current.pickedItems)) ? Number(current.pickedItems) : null;
    if (beforePicked !== afterPicked) {
      events.push(makeEvent('picking_progress_changed', current, meta, {
        from: beforePicked,
        to: afterPicked,
        totalSku: Number.isFinite(Number(current.qty)) ? Number(current.qty) : null,
      }, {
        observedAt,
        occurredAt: current.sourceUpdatedAt,
        timePrecision: current.sourceUpdatedAt ? 'inferred' : 'observed',
      }));
    }

    const beforeFlow = {
      transit: strings(before.containersInTransitIds),
      way: strings(before.containersInWayIds),
    };
    const afterFlow = {
      transit: strings(current.containersInTransitIds),
      way: strings(current.containersInWayIds),
    };
    if (!same(beforeFlow, afterFlow)) {
      events.push(makeEvent('container_flow_changed', current, meta, { before: beforeFlow, after: afterFlow }, {
        observedAt,
        occurredAt: current.sourceUpdatedAt,
        timePrecision: current.sourceUpdatedAt ? 'inferred' : 'observed',
      }));
    }

    if (!before.readyForQueue && current.readyForQueue) {
      events.push(makeEvent('candidate_ready', current, meta, parkingSummary(current), {
        observedAt,
        occurredAt: current.sourceUpdatedAt,
        intervalStartedAt: before.observedAt || meta.previousObservedAt,
        timePrecision: 'interval',
      }));
    }

    if (iso(before.msd) !== iso(current.msd)) {
      events.push(makeEvent('msd_changed', current, meta, { from: iso(before.msd), to: iso(current.msd) }, {
        observedAt,
      }));
    }
  }

  if (!baseline) {
    for (const [key, before] of previous) {
      if (next.has(key)) continue;
      events.push(makeEvent('pk_left_runner', before, meta, parkingSummary(before), {
        observedAt,
        source: 'runner_pk',
      }));
    }
  }
  return events;
}

function isActivePtl(record) {
  return Boolean(record && ['active', 'idle'].includes(String(record.status || '').toLowerCase()) && upper(record.qu));
}

function ptlProgress(record) {
  return {
    status: String(record?.status || ''),
    sorted: Number.isFinite(Number(record?.sorted)) ? Number(record.sorted) : null,
    total: Number.isFinite(Number(record?.total)) ? Number(record.total) : null,
    sortedContainers: Number.isFinite(Number(record?.sortedContainers)) ? Number(record.sortedContainers) : null,
    totalContainers: Number.isFinite(Number(record?.totalContainers)) ? Number(record.totalContainers) : null,
    totalOrders: Number.isFinite(Number(record?.totalOrders)) ? Number(record.totalOrders) : null,
    assignedWalls: Number.isFinite(Number(record?.assignedWalls)) ? Number(record.assignedWalls) : null,
    containerStatusCounts: record?.containerStatusCounts && typeof record.containerStatusCounts === 'object'
      ? record.containerStatusCounts
      : null,
  };
}

function makePtlEvent(type, record, meta, payload, options = {}) {
  const hasOccurredAt = Object.prototype.hasOwnProperty.call(options, 'occurredAt');
  return makeEvent(type, record, meta, payload, {
    source: 'ptl_dashboard',
    ptl: record?.ptl,
    actors: record?.users,
    observedAt: options.observedAt || record?.fetchedAt || meta.observedAt,
    occurredAt: hasOccurredAt ? options.occurredAt : record?.lastActivity,
    timePrecision: options.timePrecision || (record?.lastActivity ? 'inferred' : 'observed'),
    qu: options.qu,
    msd: options.msd,
  });
}

function derivePtlLifecycleEvents(previousDashboard, nextDashboard, meta = {}) {
  const previous = previousDashboard && typeof previousDashboard === 'object' ? previousDashboard : {};
  const next = nextDashboard && typeof nextDashboard === 'object' ? nextDashboard : {};
  const checked = new Set(strings(meta.checkedPtls));
  const baseline = Boolean(meta.baseline);
  const events = [];

  for (const ptl of Object.keys(next).sort()) {
    const current = next[ptl];
    const before = previous[ptl] || null;
    if (!isActivePtl(current)) {
      if (!baseline && isActivePtl(before) && checked.has(upper(ptl)) && String(current?.status || '').toLowerCase() === 'empty') {
        events.push(makePtlEvent('sorting_finished_observed', before, meta, {
          lastProgress: ptlProgress(before),
          finishEvidence: 'fresh_checked_empty',
        }, {
          qu: before.qu,
          observedAt: current?.fetchedAt || meta.observedAt,
          occurredAt: null,
          timePrecision: 'observed',
          msd: before.msd,
        }));
      }
      continue;
    }

    if (baseline || !isActivePtl(before) || upper(before.qu) !== upper(current.qu)) {
      if (!baseline && isActivePtl(before) && upper(before.qu) !== upper(current.qu) && checked.has(upper(ptl))) {
        events.push(makePtlEvent('sorting_finished_observed', before, meta, {
          lastProgress: ptlProgress(before),
          finishEvidence: 'ptl_replaced_by_another_quadrant',
        }, {
          qu: before.qu,
          observedAt: current.fetchedAt || meta.observedAt,
          occurredAt: null,
          timePrecision: 'observed',
          msd: before.msd,
        }));
      }
      events.push(makePtlEvent(baseline ? 'ptl_baseline_observed' : 'ptl_first_observed', current, meta, {
        progress: ptlProgress(current),
        users: strings(current.users),
      }, {
        timePrecision: 'observed',
        occurredAt: null,
      }));
      continue;
    }

    const beforeProgress = ptlProgress(before);
    const afterProgress = ptlProgress(current);
    if (!same(beforeProgress, afterProgress)) {
      events.push(makePtlEvent('sorting_progress_changed', current, meta, {
        before: beforeProgress,
        after: afterProgress,
      }));
    }

    const beforeUsers = strings(before.users);
    const afterUsers = strings(current.users);
    if (!same(beforeUsers, afterUsers)) {
      events.push(makePtlEvent('sorting_users_changed', current, meta, {
        before: beforeUsers,
        after: afterUsers,
      }));
    }

    if (iso(before.msd) !== iso(current.msd)) {
      events.push(makePtlEvent('msd_changed', current, meta, {
        from: iso(before.msd),
        to: iso(current.msd),
      }, { occurredAt: null, timePrecision: 'observed' }));
    }
  }
  return events;
}

module.exports = {
  deriveParkingLifecycleEvents,
  derivePtlLifecycleEvents,
  stableStringify,
};
