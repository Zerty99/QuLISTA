/* ============================================
   QuLISTA — server.js
   Node.js сервер для мережевого режиму:
   - Роздає статичні файли (HTML/JS/CSS)
   - REST API для спільних даних
   - CORS-проксі для cisu.inditex.com
   ============================================ */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');
const { parseFskImport } = require('./assignment-fsk');
const {
  closeDisappearedBlockedEntries,
  normalizeBlockedEntry,
  normalizePtl,
  reconcileBlockedEntries,
} = require('./blocked-status');

const app = express();
const PORT = process.env.PORT || 3000;
const LOCAL_MODE = process.argv.includes('--local');
const BIND_HOST = LOCAL_MODE ? '127.0.0.1' : '0.0.0.0';
const NETWORK_ACCESS_KEY = String(process.env.QULISTA_ACCESS_KEY || '');
const MIN_ACCESS_KEY_LENGTH = 16;
const DATA_DIR = process.env.QULISTA_DATA_DIR
  ? path.resolve(process.env.QULISTA_DATA_DIR)
  : path.join(__dirname, 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'qulista.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_PROXY_RESPONSE_BYTES = 5 * 1024 * 1024;
const ALLOWED_PROXY_DOMAINS = ['inditex.com', 'inviteks.com'];
const PROJECT_PROVENANCE = Object.freeze({
  product: 'QuLISTA',
  projectId: 'af16f48e-8f41-4526-8e22-5c5a318c0a6d',
  copyright: 'Copyright (c) 2026 Zerty99. All rights reserved.',
});

if (!LOCAL_MODE && NETWORK_ACCESS_KEY.length < MIN_ACCESS_KEY_LENGTH) {
  console.error(`[START] Network mode requires QULISTA_ACCESS_KEY with at least ${MIN_ACCESS_KEY_LENGTH} characters.`);
  process.exit(1);
}

// ============================================
// Ensure data directory exists
// ============================================
function ensureStartupDirectory(dirPath, label) {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  } catch (err) {
    console.error(`[STARTUP] Cannot create ${label} directory: ${dirPath}`);
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  }
}

ensureStartupDirectory(DATA_DIR, 'data');
ensureStartupDirectory(LOG_DIR, 'logs');

function sanitizeLogValue(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]')
    .replace(/([?&#](?:code|token|access_token|id_token|refresh_token|session_state|authorization)=)[^&#\s"]+/gi, '$1[REDACTED]');
}

function rotateLogIfNeeded() {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG_BYTES) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(LOG_FILE, path.join(LOG_DIR, `qulista-${stamp}.log`));
    }
  } catch (e) {
    console.warn('[LOG] rotate failed:', e.message);
  }
}

function logEvent(level, event, details = {}) {
  const record = {
    timestamp: new Date().toISOString(),
    level,
    event,
    details,
  };
  try {
    rotateLogIfNeeded();
    fs.appendFileSync(LOG_FILE, sanitizeLogValue(record) + os.EOL, 'utf8');
  } catch (e) {
    console.warn('[LOG] write failed:', e.message);
  }
}

process.on('uncaughtException', (err) => {
  logEvent('fatal', 'uncaught_exception', { message: err.message, stack: err.stack });
  console.error('[FATAL] uncaughtException:', err);
  process.exitCode = 1;
});

process.on('unhandledRejection', (reason) => {
  logEvent('error', 'unhandled_rejection', {
    message: reason && reason.message ? reason.message : String(reason),
    stack: reason && reason.stack ? reason.stack : null,
  });
  console.error('[ERROR] unhandledRejection:', reason);
});

function makeRequestId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function summarizeData(data) {
  if (Array.isArray(data)) {
    return { type: 'array', count: data.length };
  }
  if (!data || typeof data !== 'object') {
    return { type: typeof data, count: null };
  }

  const values = Object.values(data);
  const statuses = {};
  for (const item of values) {
    if (item && typeof item === 'object' && item.status) {
      statuses[item.status] = (statuses[item.status] || 0) + 1;
    }
  }

  return {
    type: 'object',
    count: Object.keys(data).length,
    statuses: Object.keys(statuses).length ? statuses : null,
  };
}

function describeAuthHeader(value) {
  if (!value) return { present: false };
  const text = String(value);
  const scheme = text.split(/\s+/, 1)[0] || null;
  return {
    present: true,
    scheme,
    looksJwt: /^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(text),
    length: text.length,
  };
}

function hostMatchesAllowedDomain(hostname, domain) {
  const host = String(hostname || '').toLowerCase();
  const allowed = String(domain || '').toLowerCase();
  return host === allowed || host.endsWith('.' + allowed);
}

function getProxyTargetError(url) {
  if (url.protocol !== 'https:') return 'Proxy requires HTTPS';
  if (url.username || url.password) return 'Proxy URL credentials are not allowed';
  if (url.port && url.port !== '443') return 'Proxy port is not allowed';
  if (!ALLOWED_PROXY_DOMAINS.some(domain => hostMatchesAllowedDomain(url.hostname, domain))) {
    return 'Proxy restricted to Inditex/SISU domains';
  }
  return '';
}

function sanitizeUrlForLog(urlValue) {
  try {
    const url = new URL(urlValue);
    return {
      hostname: url.hostname,
      path: url.pathname,
      protocol: url.protocol,
    };
  } catch {
    return { value: sanitizeLogValue(String(urlValue || '')) };
  }
}

// ============================================
// Middleware
// ============================================
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self' https://inditex.com https://*.inditex.com https://inviteks.com https://*.inviteks.com",
    "form-action 'self'",
  ].join('; '));
  next();
});

app.use((req, res, next) => {
  if (!req.path.startsWith('/api') && req.path !== '/proxy') {
    return next();
  }

  const startedAt = Date.now();
  req.requestId = makeRequestId();
  res.setHeader('X-QuLISTA-Request-Id', req.requestId);
  res.setHeader('X-QuLISTA-Project-Id', PROJECT_PROVENANCE.projectId);
  res.setHeader('X-QuLISTA-Copyright', PROJECT_PROVENANCE.copyright);

  res.on('finish', () => {
    logEvent(res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info', 'http_request', {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
      ip: req.ip,
      userAgent: req.headers['user-agent'] || null,
    });
  });

  next();
});

// Serve only the browser application. Data, logs, backups, and source metadata
// must never become reachable through the static file middleware.
const PUBLIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/blocked-status.js', 'blocked-status.js'],
  ['/style.css', 'style.css'],
  ['/js/JsBarcode.all.min.js', path.join('js', 'JsBarcode.all.min.js')],
]);

for (const [route, file] of PUBLIC_FILES) {
  app.get(route, (req, res) => res.sendFile(path.join(__dirname, file)));
}

function accessKeyMatches(candidate) {
  const provided = Buffer.from(String(candidate || ''), 'utf8');
  const expected = Buffer.from(NETWORK_ACCESS_KEY, 'utf8');
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

app.get('/api/auth/status', (req, res) => {
  const authenticated = LOCAL_MODE || accessKeyMatches(req.get('X-QuLISTA-Access-Key'));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ required: !LOCAL_MODE, authenticated });
});

app.use((req, res, next) => {
  if (LOCAL_MODE || (!req.path.startsWith('/api') && req.path !== '/proxy')) {
    return next();
  }

  const provided = req.get('X-QuLISTA-Access-Key');
  if (!provided) {
    return res.status(401).json({ ok: false, error: 'Network access key required' });
  }
  if (!accessKeyMatches(provided)) {
    return res.status(403).json({ ok: false, error: 'Network access denied' });
  }
  next();
});

app.use(express.json({ limit: '10mb' }));

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireArrayBody(req, res, next) {
  if (!Array.isArray(req.body)) {
    return res.status(400).json({ ok: false, error: 'Expected a JSON array' });
  }
  next();
}

function requireObjectBody(req, res, next) {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ ok: false, error: 'Expected a JSON object' });
  }
  next();
}

// ============================================
// Data Layer — JSON files on disk
// ============================================
const DATA_FILES = {
  blocked:         path.join(DATA_DIR, 'blocked.json'),
  dashboard:       path.join(DATA_DIR, 'dashboard.json'),
  runnerTasks:     path.join(DATA_DIR, 'runner_tasks.json'),
  assignment:      path.join(DATA_DIR, 'assignment.json'),
  ptlList:         path.join(DATA_DIR, 'ptl_list.json'),
  settings:        path.join(DATA_DIR, 'settings.json'),
  history_blocked: path.join(DATA_DIR, 'history_blocked.json'),
  history_ptl:     path.join(DATA_DIR, 'history_ptl.json'),
  history_checks:  path.join(DATA_DIR, 'history_checks.json'),
  history_sessions: path.join(DATA_DIR, 'history_sessions.json'),
  history_snapshots: path.join(DATA_DIR, 'history_snapshots.json'),
  history_notes:   path.join(DATA_DIR, 'history_notes.json'),
};

function readData(key, fallback) {
  try {
    const filePath = DATA_FILES[key];
    if (filePath && fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw);
    }
  } catch (e) {
    logEvent('error', 'data_read_failed', { key, message: e.message });
    console.warn(`[DATA] Error reading ${key}:`, e.message);
  }
  return fallback;
}

function writeData(key, data) {
  try {
    const filePath = DATA_FILES[key];
    if (!filePath) {
      throw new Error(`Unknown data key: ${key}`);
    }
    let previous = null;
    try {
      if (fs.existsSync(filePath)) {
        previous = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      }
    } catch (e) {
      logEvent('warn', 'data_previous_read_failed', { key, message: e.message });
    }
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    logEvent('info', 'data_write', {
      key,
      previous: summarizeData(previous),
      next: summarizeData(data),
    });
    return true;
  } catch (e) {
    logEvent('error', 'data_write_failed', { key, message: e.message });
    console.error(`[DATA] Error writing ${key}:`, e.message);
    throw e;
  }
}

function appendData(key, records, maxRecords) {
  const existing = readData(key, []);
  const incoming = Array.isArray(records) ? records : [records];
  const next = existing.concat(incoming);
  if (maxRecords && next.length > maxRecords) {
    next.splice(0, next.length - maxRecords);
  }
  writeData(key, next);
  return next.length;
}

function makeDataId(prefix = 'rec') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseLimit(value, fallback = 200, max = 5000) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

function sortNewestFirst(arr) {
  return arr.sort((a, b) => String(b.timestamp || b.createdAt || b.detectedAt || '').localeCompare(String(a.timestamp || a.createdAt || a.detectedAt || '')));
}

function textMatchesRecord(record, query) {
  if (!query) return true;
  const q = String(query).toUpperCase();
  const haystack = [
    record.ptl,
    record.qu,
    record.msd,
    record.status,
    record.result,
    record.event,
    record.reason,
    record.error,
    record.message,
    record.text,
    record.note,
    record.author,
    record.target,
    record.completedBy,
    record.issueBy,
    record.issueReason,
    ...(Array.isArray(record.users) ? record.users : []),
  ].filter(Boolean).join(' ').toUpperCase();
  return haystack.includes(q);
}

function filterHistoryRecords(records, req) {
  const q = req.query.q || req.query.search || '';
  const ptl = String(req.query.ptl || '').toUpperCase();
  const qu = String(req.query.qu || '').toUpperCase();
  const user = String(req.query.user || '').toUpperCase();
  const status = String(req.query.status || '').toUpperCase();
  const from = req.query.from ? new Date(req.query.from).getTime() : null;
  const to = req.query.to ? new Date(req.query.to).getTime() : null;

  return records.filter(record => {
    if (!textMatchesRecord(record, q)) return false;
    if (ptl && String(record.ptl || '').toUpperCase() !== ptl) return false;
    if (qu && String(record.qu || '').toUpperCase() !== qu) return false;
    if (status && String(record.status || record.result || record.event || '').toUpperCase() !== status) return false;
    if (user) {
      const users = Array.isArray(record.users) ? record.users : [];
      const completedBy = record.completedBy ? [record.completedBy] : [];
      const issueBy = record.issueBy ? [record.issueBy] : [];
      const author = record.author ? [record.author] : [];
      if (!users.concat(completedBy, issueBy, author).some(value => String(value || '').toUpperCase().includes(user))) return false;
    }
    if (from || to) {
      const ts = new Date(record.timestamp || record.createdAt || record.detectedAt || record.becameEmptyAt || 0).getTime();
      if (from && ts < from) return false;
      if (to && ts > to) return false;
    }
    return true;
  });
}

function makeSessionHistoryFromTask(task, event) {
  return {
    id: makeDataId('session'),
    timestamp: new Date().toISOString(),
    event,
    taskId: task.id || null,
    sourceKey: task.sourceKey || null,
    ptl: task.ptl || null,
    qu: task.qu || null,
    status: task.status || null,
    sortingStartedAt: task.sortingStartedAt || null,
    sortingLastSeenAt: task.sortingLastSeenAt || null,
    becameEmptyAt: task.becameEmptyAt || task.detectedAt || null,
    completedAt: task.completedAt || null,
    completedBy: task.completedBy || null,
    issueAt: task.issueAt || null,
    issueBy: task.issueBy || null,
    issueReason: task.issueReason || null,
    msd: task.msd || null,
    total: task.total ?? null,
    sorted: task.sorted ?? null,
    totalContainers: task.totalContainers ?? null,
    sortedContainers: task.sortedContainers ?? null,
    parkingCode: task.parkingCode || null,
    users: task.users || [],
    reason: task.reason || null,
    refreshRunId: task.refreshRunId || null,
  };
}

function pickAllowedFields(source, allowedFields) {
  const result = {};
  for (const field of allowedFields) {
    if (source && Object.prototype.hasOwnProperty.call(source, field)) {
      result[field] = source[field];
    }
  }
  return result;
}

function sanitizeCompactRaw(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const allowed = [
    'sortingStation',
    'sortingStationStatus',
    'quadrantCode',
    'quadrantLabel',
    'parkingCode',
    'parking',
    'parkingName',
    'maxPackingDate',
    'lastEntryStateUpdate',
    'sortedAku',
    'totalPharmaticAku',
    'totalPharmaticSku',
    'sortedSku',
    'sortedPharmaticSku',
    'totalSku',
    'sortedContainers',
    'totalContainers',
    'assignedSku',
    'packingRequestState',
    'code',
    'title',
    'detail',
    'status',
  ];
  return pickAllowedFields(raw, allowed);
}

function sanitizeHistoryCheckRecord(record) {
  const allowed = [
    'id',
    'timestamp',
    'refreshRunId',
    'ptl',
    'result',
    'status',
    'httpStatus',
    'durationMs',
    'startedAt',
    'finishedAt',
    'qu',
    'msd',
    'total',
    'sorted',
    'totalContainers',
    'sortedContainers',
    'parkingCode',
    'users',
    'apiMessage',
    'error',
    'auth',
    'previous',
    'current',
    'changedFields',
  ];
  const clean = pickAllowedFields(record || {}, allowed);
  clean.users = Array.isArray(clean.users) ? clean.users.slice(0, 20).map(String) : [];
  if (clean.previous) clean.previous = sanitizeHistorySummary(clean.previous);
  if (clean.current) clean.current = sanitizeHistorySummary(clean.current);
  clean.raw = sanitizeCompactRaw(record?.raw);
  return clean;
}

function sanitizeHistorySummary(record) {
  return pickAllowedFields(record || {}, [
    'ptl',
    'qu',
    'status',
    'rawStatus',
    'packingRequestState',
    'msd',
    'total',
    'sorted',
    'totalContainers',
    'sortedContainers',
    'parkingCode',
    'lastActivity',
    'fetchedAt',
    'firstSeenAt',
    'users',
  ]);
}

function sanitizeHistorySessionRecord(record) {
  return pickAllowedFields(record || {}, [
    'id',
    'timestamp',
    'event',
    'taskId',
    'sourceKey',
    'ptl',
    'qu',
    'status',
    'sortingStartedAt',
    'sortingLastSeenAt',
    'becameEmptyAt',
    'completedAt',
    'completedBy',
    'issueAt',
    'issueBy',
    'issueReason',
    'msd',
    'total',
    'sorted',
    'totalContainers',
    'sortedContainers',
    'parkingCode',
    'users',
    'reason',
    'refreshRunId',
  ]);
}

function sanitizeHistoryNoteRecord(record) {
  const clean = pickAllowedFields(record || {}, [
    'id',
    'timestamp',
    'author',
    'target',
    'text',
    'ptl',
    'qu',
    'priority',
  ]);
  clean.id = clean.id || makeDataId('note');
  clean.timestamp = clean.timestamp || new Date().toISOString();
  clean.author = String(clean.author || '').trim().slice(0, 80) || '—';
  clean.target = String(clean.target || '').trim().slice(0, 160);
  clean.text = String(clean.text || '').trim().slice(0, 2000);
  clean.ptl = clean.ptl ? String(clean.ptl).trim().toUpperCase().slice(0, 40) : null;
  clean.qu = clean.qu ? String(clean.qu).trim().toUpperCase().slice(0, 80) : null;
  clean.priority = ['normal', 'important'].includes(clean.priority) ? clean.priority : 'normal';
  return clean.text ? clean : null;
}

function sanitizeSnapshotRecord(record) {
  const clean = pickAllowedFields(record || {}, [
    'id',
    'timestamp',
    'refreshRunId',
    'ptl',
    'qu',
    'status',
    'total',
    'sorted',
    'totalContainers',
    'sortedContainers',
    'parkingCode',
    'msd',
    'lastActivity',
    'fetchedAt',
    'users',
    'rawUsers',
  ]);
  clean.raw = sanitizeCompactRaw(record?.raw);
  return clean;
}

function emptyAssignmentState() {
  return {
    sorters: [],
    orders: [],
    events: [],
    settings: {
      defaultReturnMinutes: 10,
      maxReturnMinutes: 25,
    },
    updatedAt: new Date().toISOString(),
  };
}

function normalizeString(value, fallback = '') {
  return String(value ?? fallback).trim();
}

function normalizeUpper(value, fallback = '') {
  return normalizeString(value, fallback).toUpperCase();
}

function parseNumberOrNull(value) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeAssignmentRefId(value) {
  return normalizeUpper(value).replace(/\s+/g, '');
}

function normalizeAssignmentSourceLocation(value) {
  const text = normalizeUpper(value);
  const match = text.match(/(?:PK|PC|ПК)?\s*0*(\d{1,3})A?\b/);
  if (!match) return '';
  return `PK${match[1].padStart(3, '0')}`;
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => normalizeUpper(item)).filter(Boolean);
}

function inferRecommendedPtlFromLocation(value) {
  const source = normalizeAssignmentSourceLocation(value);
  const match = source.match(/PK0*(\d{1,3})\b/);
  if (!match) return '';
  return `PTL${match[1].padStart(3, '0')}A`;
}

function ptlNumber(value) {
  const match = normalizeUpper(value).match(/PTL0*(\d{1,3})A?/);
  return match ? Number(match[1]) : null;
}

function normalizePtlName(value) {
  const n = ptlNumber(value);
  return Number.isFinite(n) ? `PTL${String(n).padStart(3, '0')}A` : normalizeUpper(value);
}

function getAssignmentPtlCandidates() {
  const list = readData('ptlList', []);
  const candidates = Array.isArray(list) && list.length
    ? list.map(normalizePtlName)
    : Array.from({ length: 130 }, (_, index) => `PTL${String(index + 1).padStart(3, '0')}A`);
  return Array.from(new Set(candidates.filter(Boolean)));
}

function isAssignmentPtlOccupied(ptl, dashboard) {
  const data = dashboard?.[ptl];
  if (!data) return false;
  const status = normalizeString(data.status || '').toLowerCase();
  if (['empty', 'error'].includes(status)) return false;
  if (['active', 'idle', 'sorting', 'assigned'].includes(status)) return true;
  const total = Number(data.total ?? data.totalContainers ?? 0);
  return Number.isFinite(total) && total > 0;
}

function recommendAssignmentPtl(sourceLocation, explicitRecommendedPtl = '', additionalOccupied = new Set()) {
  const homePtl = inferRecommendedPtlFromLocation(sourceLocation);
  const fallback = normalizePtlName(explicitRecommendedPtl);
  const preferred = fallback || homePtl;
  if (!preferred) return '';

  const dashboard = readData('dashboard', {});
  if (!additionalOccupied.has(preferred) && !isAssignmentPtlOccupied(preferred, dashboard)) return preferred;

  const preferredNumber = ptlNumber(preferred);
  const candidates = getAssignmentPtlCandidates()
    .filter(ptl => !additionalOccupied.has(ptl) && !isAssignmentPtlOccupied(ptl, dashboard))
    .map(ptl => ({ ptl, n: ptlNumber(ptl) }))
    .filter(item => Number.isFinite(item.n));

  if (!candidates.length || !Number.isFinite(preferredNumber)) return preferred;
  candidates.sort((a, b) => Math.abs(a.n - preferredNumber) - Math.abs(b.n - preferredNumber) || a.n - b.n);
  return candidates[0].ptl;
}

function normalizeAssignmentSorter(sorter) {
  const refId = normalizeAssignmentRefId(sorter?.refId);
  if (!refId) return null;
  return {
    id: sorter?.id || `sorter_${refId}`,
    refId,
    prz: normalizeUpper(sorter?.prz || sorter?.login || ''),
    name: normalizeString(sorter?.name || ''),
    role: normalizeString(sorter?.role || 'sorter'),
    createdAt: sorter?.createdAt || new Date().toISOString(),
    updatedAt: sorter?.updatedAt || new Date().toISOString(),
    lastSeenAt: sorter?.lastSeenAt || null,
  };
}

function normalizeAssignmentOrder(order) {
  const source = normalizeString(order?.source || 'manual');
  const status = normalizeString(order?.status || 'ready').toLowerCase();
  const pc = normalizeAssignmentSourceLocation(order?.pc || order?.pk || order?.sourceLocation || '');
  const explicitRecommendedPtl = normalizeUpper(order?.recommendedPtl || order?.suggestedPtl || order?.ptlRecommendation || '');
  const homePtl = inferRecommendedPtlFromLocation(pc);
  const canRefreshRecommendation = ['ready', 'parked', 'waiting', 'queued', 'in_transit', 'picking'].includes(status)
    && !order?.assignedToRefId
    && !order?.completedAt;
  const recommendedPtl = canRefreshRecommendation
    ? recommendAssignmentPtl(pc, explicitRecommendedPtl)
    : (normalizePtlName(explicitRecommendedPtl) || homePtl);
  return {
    id: order?.id || makeDataId('assign_order'),
    source,
    sourceKey: order?.sourceKey || null,
    qu: normalizeUpper(order?.qu || ''),
    ptl: normalizeUpper(order?.ptl || ''),
    pc,
    homePtl,
    recommendedPtl,
    actualPtl: normalizeUpper(order?.actualPtl || ''),
    locationStage: normalizeString(order?.locationStage || ''),
    msd: order?.msd || null,
    qty: parseNumberOrNull(order?.qty),
    containersReady: parseNumberOrNull(order?.containersReady ?? order?.readyContainers),
    containersTotal: parseNumberOrNull(order?.containersTotal ?? order?.totalContainers),
    parkedContainers: normalizeStringArray(order?.parkedContainers),
    containersInTransit: parseNumberOrNull(order?.containersInTransit) ?? 0,
    containersInTransitIds: normalizeStringArray(order?.containersInTransitIds),
    containersInWay: parseNumberOrNull(order?.containersInWay) ?? 0,
    containersInWayIds: normalizeStringArray(order?.containersInWayIds),
    pickedItems: parseNumberOrNull(order?.pickedItems),
    skuInParkedContainers: parseNumberOrNull(order?.skuInParkedContainers),
    totalSku: parseNumberOrNull(order?.totalSku ?? order?.qty),
    parkingPhase: normalizeUpper(order?.parkingPhase || ''),
    packingDateStatus: normalizeUpper(order?.packingDateStatus || ''),
    consumable: normalizeString(order?.consumable || ''),
    approximateQty: Boolean(order?.approximateQty),
    isPtToSort: Boolean(order?.isPtToSort),
    readyForQueue: Boolean(order?.readyForQueue),
    sourceParkingId: normalizeUpper(order?.sourceParkingId || ''),
    sourceUpdatedAt: order?.sourceUpdatedAt || null,
    importedAt: order?.importedAt || null,
    maxExpeditionDateTime: order?.maxExpeditionDateTime || null,
    status,
    priority: parseNumberOrNull(order?.priority) ?? 0,
    queuePosition: status === 'queued' ? parseNumberOrNull(order?.queuePosition) : null,
    queuedAt: status === 'queued' ? (order?.queuedAt || new Date().toISOString()) : null,
    issuedQueuePosition: parseNumberOrNull(order?.issuedQueuePosition),
    note: normalizeString(order?.note || ''),
    createdAt: order?.createdAt || new Date().toISOString(),
    updatedAt: order?.updatedAt || new Date().toISOString(),
    assignedAt: order?.assignedAt || null,
    assignedToRefId: order?.assignedToRefId || null,
    assignedToPrz: order?.assignedToPrz || null,
    completedAt: order?.completedAt || null,
    completedByRefId: order?.completedByRefId || null,
    releasedAt: order?.releasedAt || null,
    releasedByRefId: order?.releasedByRefId || null,
  };
}

function normalizeAssignmentQueuePositions(orders) {
  const queued = orders
    .filter(order => order.status === 'queued' && !order.completedAt)
    .sort((a, b) => {
      const aPosition = Number.isFinite(a.queuePosition) ? a.queuePosition : Number.POSITIVE_INFINITY;
      const bPosition = Number.isFinite(b.queuePosition) ? b.queuePosition : Number.POSITIVE_INFINITY;
      if (aPosition !== bPosition) return aPosition - bPosition;
      const queuedAt = String(a.queuedAt || '').localeCompare(String(b.queuedAt || ''));
      if (queuedAt !== 0) return queuedAt;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
  queued.forEach((order, index) => { order.queuePosition = index + 1; });
  return queued;
}

function normalizeAssignmentState(raw) {
  const fallback = emptyAssignmentState();
  const state = raw && typeof raw === 'object' ? raw : fallback;
  const sorters = Array.isArray(state.sorters)
    ? state.sorters.map(normalizeAssignmentSorter).filter(Boolean)
    : [];
  const orders = Array.isArray(state.orders)
    ? state.orders.map(normalizeAssignmentOrder).filter(Boolean)
    : [];
  normalizeAssignmentQueuePositions(orders);
  const events = Array.isArray(state.events) ? state.events.slice(-1000) : [];
  return {
    sorters,
    orders,
    events,
    settings: {
      ...fallback.settings,
      ...(state.settings && typeof state.settings === 'object' ? state.settings : {}),
    },
    updatedAt: state.updatedAt || fallback.updatedAt,
  };
}

function readAssignmentState() {
  return normalizeAssignmentState(readData('assignment', emptyAssignmentState()));
}

function writeAssignmentState(state) {
  const next = normalizeAssignmentState({
    ...state,
    updatedAt: new Date().toISOString(),
  });
  next.events = next.events.slice(-1000);
  writeData('assignment', next);
  return next;
}

function appendAssignmentEvent(state, event, details = {}) {
  state.events = Array.isArray(state.events) ? state.events : [];
  state.events.push({
    id: makeDataId('assign_event'),
    timestamp: new Date().toISOString(),
    event,
    ...details,
  });
  state.events = state.events.slice(-1000);
}

function estimateAssignmentMinutes(order) {
  if (!order) return 10;
  const totalContainers = Number.isFinite(order.containersTotal) ? order.containersTotal : null;
  const readyContainers = Number.isFinite(order.containersReady) ? order.containersReady : null;
  const remainingContainers = totalContainers == null
    ? 3
    : Math.max(1, totalContainers - Math.max(0, readyContainers || 0));
  const qty = Number.isFinite(order.qty) ? order.qty : 180;
  const statusPenalty = {
    ready: 0,
    parked: 0,
    waiting: 2,
    in_transit: 8,
    picking: 12,
    assigned: 0,
  }[order.status] ?? 4;
  const estimate = 4 + remainingContainers * 2 + Math.ceil(qty / 180) + statusPenalty;
  return Math.max(4, Math.min(45, estimate));
}

function assignmentOrderDueTime(order) {
  const time = order?.msd ? new Date(order.msd).getTime() : Number.POSITIVE_INFINITY;
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

function isAssignmentOrderAvailable(order) {
  const status = String(order?.status || '').toLowerCase();
  return status === 'queued'
    && !order.assignedToRefId
    && !order.completedAt;
}

function isAssignmentOrderQueueable(order) {
  if (!order || order.assignedToRefId || order.completedAt) return false;
  return Boolean(order.readyForQueue) || ['ready', 'parked', 'waiting'].includes(String(order.status || '').toLowerCase());
}

function nextAssignmentQueuePosition(state) {
  const queued = normalizeAssignmentQueuePositions(state.orders || []);
  return queued.length + 1;
}

function getActiveAssignmentPtls(state, excludedOrderId = '') {
  return new Set((state.orders || [])
    .filter(order => order.id !== excludedOrderId && order.status === 'assigned' && !order.completedAt)
    .map(order => normalizePtlName(order.actualPtl || order.ptl || ''))
    .filter(Boolean));
}

function sortAssignmentOrdersForIssue(a, b) {
  const queuePosition = (Number(a.queuePosition) || Number.MAX_SAFE_INTEGER)
    - (Number(b.queuePosition) || Number.MAX_SAFE_INTEGER);
  if (queuePosition !== 0) return queuePosition;
  const due = assignmentOrderDueTime(a) - assignmentOrderDueTime(b);
  if (due !== 0) return due;
  const priority = (Number(b.priority) || 0) - (Number(a.priority) || 0);
  if (priority !== 0) return priority;
  const aReady = Number(a.containersReady) || 0;
  const bReady = Number(b.containersReady) || 0;
  if (bReady !== aReady) return bReady - aReady;
  return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
}

function findSorterByRefId(state, refId) {
  return state.sorters.find(sorter => sorter.refId === refId) || null;
}

function findCurrentAssignment(state, refId) {
  return state.orders.find(order =>
    order.assignedToRefId === refId
    && order.status === 'assigned'
    && !order.completedAt
  ) || null;
}

function calculateAssignmentReturnMinutes(state) {
  const waiting = state.orders.filter(order =>
    ['in_transit', 'picking'].includes(order.status)
    && !order.assignedToRefId
    && !order.completedAt
  );
  if (waiting.length > 0) {
    return Math.max(5, Math.min(25, Math.min(...waiting.map(estimateAssignmentMinutes))));
  }

  const active = state.orders.filter(order =>
    order.status === 'assigned'
    && order.assignedAt
    && !order.completedAt
  );
  if (active.length > 0) {
    const now = Date.now();
    const remaining = active.map(order => {
      const elapsed = Math.max(0, Math.round((now - new Date(order.assignedAt).getTime()) / 60000));
      return Math.max(3, estimateAssignmentMinutes(order) - elapsed);
    });
    return Math.max(5, Math.min(25, Math.min(...remaining)));
  }

  return 10;
}

function makeAssignmentDemoOrders() {
  const now = Date.now();

  const manual = [
    {
      id: 'demo_pk_014_qu9785101',
      source: 'pk',
      sourceKey: 'pk:PK014:QU0009785101',
      qu: 'QU0009785101',
      pc: 'PK014',
      recommendedPtl: 'PTL014A',
      msd: new Date(now + 75 * 60000).toISOString(),
      qty: 286,
      containersReady: 4,
      containersTotal: 5,
      status: 'parked',
      priority: 35,
      note: 'assignmentDemoNoteParked',
    },
    {
      id: 'demo_pk_022_qu9785188',
      source: 'pk',
      sourceKey: 'pk:PK022:QU0009785188',
      qu: 'QU0009785188',
      pc: 'PK022',
      recommendedPtl: 'PTL022A',
      msd: new Date(now + 140 * 60000).toISOString(),
      qty: 124,
      containersReady: 2,
      containersTotal: 3,
      status: 'ready',
      priority: 18,
      note: 'assignmentDemoNoteReady',
    },
    {
      id: 'demo_pk_031_qu9785304',
      source: 'pk',
      sourceKey: 'pk:PK031:QU0009785304',
      qu: 'QU0009785304',
      pc: 'PK031',
      recommendedPtl: 'PTL031A',
      msd: new Date(now + 210 * 60000).toISOString(),
      qty: 390,
      containersReady: 1,
      containersTotal: 6,
      status: 'in_transit',
      priority: 8,
      note: 'assignmentDemoNoteTransit',
    },
    {
      id: 'demo_pic_qu9785400',
      source: 'pic',
      sourceKey: 'pic:QU0009785400',
      qu: 'QU0009785400',
      pc: 'PK044',
      recommendedPtl: 'PTL044A',
      msd: new Date(now + 320 * 60000).toISOString(),
      qty: 510,
      containersReady: 0,
      containersTotal: 8,
      status: 'picking',
      priority: 3,
      note: 'assignmentDemoNotePicking',
    },
  ].map(normalizeAssignmentOrder);

  const byKey = new Map();
  manual.forEach(order => byKey.set(order.sourceKey || order.id, order));
  return Array.from(byKey.values());
}

function makeAssignmentDemoSorters() {
  const now = new Date().toISOString();
  return [
    { refId: 'REF1001', prz: 'PRZ001', name: 'Demo sorter 1', createdAt: now, updatedAt: now },
    { refId: 'REF1002', prz: 'PRZ002', name: 'Demo sorter 2', createdAt: now, updatedAt: now },
  ].map(normalizeAssignmentSorter).filter(Boolean);
}

function persistReconciledBlocked(entries, options = {}) {
  const inputIsArray = Array.isArray(entries);
  const sourceEntries = inputIsArray ? entries : [];
  const prepared = sourceEntries
    .filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry))
    .map(entry => normalizeBlockedEntry({
      ...entry,
      id: entry.id || makeDataId('blocked'),
    }));
  const normalizationChanged = !inputIsArray
    || JSON.stringify(sourceEntries) !== JSON.stringify(prepared);
  const result = reconcileBlockedEntries(
    prepared,
    options.dashboard ?? readData('dashboard', {}),
    options.assignment ?? readAssignmentState(),
    options.now,
  );
  if (options.forceWrite || normalizationChanged || result.changed) {
    writeData('blocked', result.entries);
  }
  for (const transition of result.transitions) {
    logEvent('info', 'blocked_ready_for_resort', {
      source: options.source || null,
      id: transition.id,
      ptl: transition.ptl,
      qu: transition.qu,
      trackingSource: transition.source,
      sourcePtl: transition.sourcePtl,
    });
  }
  return result;
}

function makeAutoClosedBlockedHistory(closure, refreshRunId, now) {
  const entry = closure.entry || {};
  const createdAt = entry.createdAt || null;
  const createdTime = Date.parse(createdAt || '');
  const closedTime = Date.parse(now);
  return {
    id: makeDataId('history_blocked'),
    timestamp: now,
    action: 'auto_closed',
    ptl: entry.ptl || closure.ptl || null,
    qu: entry.qu || closure.qu || null,
    msd: entry.msd || null,
    qty: entry.qty ?? null,
    missingQty: entry.missingQty ?? null,
    reason: entry.reason || null,
    physicalPtl: entry.physicalPtl || null,
    readyForResort: Boolean(entry.readyForResort),
    originalCreatedAt: createdAt,
    resolvedAfterMinutes: Number.isFinite(createdTime) && Number.isFinite(closedTime)
      ? Math.max(0, Math.round((closedTime - createdTime) / 60000))
      : null,
    closureReason: closure.reason,
    checkedPtl: closure.checkedPtl,
    observedStatus: closure.observedStatus,
    observedQu: closure.observedQu,
    refreshRunId: refreshRunId || null,
  };
}

// ============================================
// API Routes — Blocked Entries
// ============================================
app.get('/api/blocked', (req, res) => {
  const result = persistReconciledBlocked(readData('blocked', []), { source: 'blocked_get' });
  res.json(result.entries);
});

app.put('/api/blocked', requireArrayBody, (req, res) => {
  const result = persistReconciledBlocked(req.body, { forceWrite: true, source: 'blocked_put' });
  res.json({ ok: true, blocked: result.entries, readyTransitions: result.transitions.length });
});

app.post('/api/blocked', requireObjectBody, (req, res) => {
  const blocked = readData('blocked', []);
  blocked.push({ ...req.body, id: req.body.id || makeDataId('blocked') });
  const result = persistReconciledBlocked(blocked, { forceWrite: true, source: 'blocked_post' });
  const added = result.entries[result.entries.length - 1];
  logEvent('info', 'blocked_add', { ptl: added?.ptl, qu: added?.qu, reason: added?.reason });
  res.json({ ok: true, count: result.entries.length, blocked: result.entries, entry: added });
});

app.delete('/api/blocked/:id', (req, res) => {
  let blocked = readData('blocked', []);
  const removed = blocked.find(e => e.id === req.params.id);
  blocked = blocked.filter(e => e.id !== req.params.id);
  writeData('blocked', blocked);
  logEvent('info', 'blocked_delete', { id: req.params.id, ptl: removed?.ptl, qu: removed?.qu });
  res.json({ ok: true, count: blocked.length });
});

app.delete('/api/blocked', (req, res) => {
  writeData('blocked', []);
  logEvent('warn', 'blocked_clear_all');
  res.json({ ok: true });
});

// ============================================
// API Routes — Dashboard Data
// ============================================
app.get('/api/dashboard', (req, res) => {
  res.json(readData('dashboard', {}));
});

app.put('/api/dashboard', requireObjectBody, (req, res) => {
  const summary = summarizeData(req.body);
  if (summary.count > 0 && summary.statuses && summary.statuses.error === summary.count) {
    logEvent('error', 'dashboard_write_rejected_all_errors', {
      requestId: req.requestId || null,
      next: summary,
      ip: req.ip,
      userAgent: req.headers['user-agent'] || null,
    });
    return res.status(422).json({
      ok: false,
      error: 'Refusing to replace dashboard with only error statuses',
    });
  }
  writeData('dashboard', req.body);
  const blockedResult = persistReconciledBlocked(readData('blocked', []), {
    dashboard: req.body,
    source: 'dashboard_put',
  });
  res.json({ ok: true, blockedReadyTransitions: blockedResult.transitions.length });
});

app.put('/api/dashboard/refresh', requireObjectBody, (req, res) => {
  const dashboard = req.body.dashboard;
  const checkedPtls = req.body.checkedPtls;
  if (!isPlainObject(dashboard) || !Array.isArray(checkedPtls)) {
    return res.status(400).json({ ok: false, error: 'Expected dashboard object and checkedPtls array' });
  }
  if (checkedPtls.length > 500 || checkedPtls.some(ptl => typeof ptl !== 'string')) {
    return res.status(400).json({ ok: false, error: 'Invalid checkedPtls' });
  }
  const normalizedCheckedPtls = Array.from(new Set(checkedPtls.map(normalizePtl).filter(ptl => /^PTL\d{3}A$/.test(ptl))));
  if (normalizedCheckedPtls.length !== new Set(checkedPtls.map(normalizePtl).filter(Boolean)).size) {
    return res.status(400).json({ ok: false, error: 'Invalid checkedPtls' });
  }

  const summary = summarizeData(dashboard);
  if (summary.count > 0 && summary.statuses && summary.statuses.error === summary.count) {
    return res.status(422).json({ ok: false, error: 'Refusing to replace dashboard with only error statuses' });
  }

  const now = new Date().toISOString();
  const refreshRunId = String(req.body.refreshRunId || '').trim().slice(0, 128) || null;
  writeData('dashboard', dashboard);
  const blockedResult = persistReconciledBlocked(readData('blocked', []), {
    dashboard,
    now,
    source: 'dashboard_refresh',
  });
  const closureResult = closeDisappearedBlockedEntries(
    blockedResult.entries,
    dashboard,
    normalizedCheckedPtls,
    now,
  );
  const closedHistory = closureResult.closed.map(closure => (
    makeAutoClosedBlockedHistory(closure, refreshRunId, now)
  ));

  if (closureResult.changed) {
    writeData('blocked', closureResult.entries);
    appendData('history_blocked', closedHistory);
    for (const record of closedHistory) {
      logEvent('info', 'blocked_auto_closed', {
        id: record.id,
        ptl: record.ptl,
        qu: record.qu,
        checkedPtl: record.checkedPtl,
        observedStatus: record.observedStatus,
        observedQu: record.observedQu,
        refreshRunId,
      });
    }
  }

  res.json({
    ok: true,
    blocked: closureResult.entries,
    closedHistory,
    blockedReadyTransitions: blockedResult.transitions.length,
  });
});

// ============================================
// API Routes — Runner Tasks (ready PTL for NPK)
// ============================================
app.get('/api/runner-tasks', (req, res) => {
  const status = String(req.query.status || 'all').toLowerCase();
  const limit = parseLimit(req.query.limit, 1000, 5000);
  let tasks = readData('runnerTasks', []);
  if (status !== 'all') {
    tasks = tasks.filter(task => String(task.status || 'open').toLowerCase() === status);
  }
  sortNewestFirst(tasks);
  res.json(tasks.slice(0, limit));
});

app.put('/api/runner-tasks', requireArrayBody, (req, res) => {
  const existing = readData('runnerTasks', []);
  const incoming = Array.isArray(req.body) ? req.body : [];
  const byKey = new Map();
  existing.forEach(task => {
    byKey.set(task.sourceKey || task.id || makeDataId('runner'), task);
  });
  incoming.forEach(task => {
    const key = task.sourceKey || task.id || makeDataId('runner');
    byKey.set(key, { ...(byKey.get(key) || {}), ...task, id: task.id || byKey.get(key)?.id || makeDataId('runner') });
  });
  const tasks = Array.from(byKey.values());
  writeData('runnerTasks', tasks);
  logEvent('info', 'runner_tasks_merge', { incoming: incoming.length, count: tasks.length, requestId: req.requestId || null });
  res.json({ ok: true, count: tasks.length });
});

app.post('/api/runner-tasks', requireObjectBody, (req, res) => {
  const tasks = readData('runnerTasks', []);
  const incoming = req.body || {};
  const sourceKey = incoming.sourceKey || [
    incoming.ptl || '',
    incoming.qu || '',
    incoming.sortingStartedAt || incoming.sortingLastSeenAt || incoming.becameEmptyAt || '',
    incoming.msd || '',
  ].join('|');

  const existing = tasks.find(task => task.sourceKey && task.sourceKey === sourceKey);
  if (existing) {
    logEvent('info', 'runner_task_duplicate_ignored', {
      requestId: req.requestId || null,
      id: existing.id,
      sourceKey,
      ptl: existing.ptl,
      qu: existing.qu,
      status: existing.status,
    });
    return res.json({ ok: true, created: false, task: existing, count: tasks.length });
  }

  const task = {
    ...incoming,
    id: incoming.id || makeDataId('runner'),
    sourceKey,
    status: incoming.status || 'open',
    createdAt: incoming.createdAt || new Date().toISOString(),
  };
  tasks.unshift(task);
  writeData('runnerTasks', tasks);
  appendData('history_sessions', makeSessionHistoryFromTask(task, 'ready_for_runner'), 50000);
  logEvent('info', 'runner_task_created', {
    requestId: req.requestId || null,
    id: task.id,
    ptl: task.ptl,
    qu: task.qu,
    msd: task.msd,
    sourceKey,
  });
  res.json({ ok: true, created: true, task, count: tasks.length });
});

app.patch('/api/runner-tasks/:id/complete', (req, res) => {
  const tasks = readData('runnerTasks', []);
  const task = tasks.find(item => item.id === req.params.id);
  if (!task) return res.status(404).json({ ok: false, error: 'Runner task not found' });

  if (task.status === 'completed' && task.completedAt) {
    logEvent('info', 'runner_task_complete_duplicate_ignored', {
      requestId: req.requestId || null,
      id: task.id,
      ptl: task.ptl,
      qu: task.qu,
      completedBy: task.completedBy,
    });
    return res.json({ ok: true, duplicate: true, task, count: tasks.length });
  }

  task.status = 'completed';
  task.completedAt = req.body?.completedAt || new Date().toISOString();
  task.completedBy = req.body?.completedBy || null;
  task.completedNote = req.body?.note || null;
  delete task.issueAt;
  delete task.issueBy;
  delete task.issueReason;
  writeData('runnerTasks', tasks);
  appendData('history_sessions', makeSessionHistoryFromTask(task, 'runner_completed'), 50000);
  logEvent('info', 'runner_task_completed', {
    requestId: req.requestId || null,
    id: task.id,
    ptl: task.ptl,
    qu: task.qu,
    completedBy: task.completedBy,
  });
  res.json({ ok: true, task, count: tasks.length });
});

app.patch('/api/runner-tasks/:id/issue', (req, res) => {
  const tasks = readData('runnerTasks', []);
  const task = tasks.find(item => item.id === req.params.id);
  if (!task) return res.status(404).json({ ok: false, error: 'Runner task not found' });
  if (task.status === 'completed') {
    return res.status(409).json({ ok: false, error: 'Runner task is already completed' });
  }

  task.status = 'issue';
  task.issueAt = req.body?.issueAt || new Date().toISOString();
  task.issueBy = req.body?.issueBy || null;
  task.issueReason = req.body?.issueReason || req.body?.reason || null;
  writeData('runnerTasks', tasks);
  appendData('history_sessions', makeSessionHistoryFromTask(task, 'runner_issue'), 50000);
  logEvent('warn', 'runner_task_issue', {
    requestId: req.requestId || null,
    id: task.id,
    ptl: task.ptl,
    qu: task.qu,
    issueBy: task.issueBy,
    issueReason: task.issueReason,
  });
  res.json({ ok: true, task, count: tasks.length });
});

app.patch('/api/runner-tasks/:id/reopen', (req, res) => {
  const tasks = readData('runnerTasks', []);
  const task = tasks.find(item => item.id === req.params.id);
  if (!task) return res.status(404).json({ ok: false, error: 'Runner task not found' });

  task.status = 'open';
  task.reopenedAt = req.body?.reopenedAt || new Date().toISOString();
  task.reopenedBy = req.body?.reopenedBy || null;
  delete task.completedAt;
  delete task.completedBy;
  delete task.completedNote;
  delete task.issueAt;
  delete task.issueBy;
  delete task.issueReason;
  writeData('runnerTasks', tasks);
  appendData('history_sessions', makeSessionHistoryFromTask(task, 'runner_reopened'), 50000);
  logEvent('warn', 'runner_task_reopened', {
    requestId: req.requestId || null,
    id: task.id,
    ptl: task.ptl,
    qu: task.qu,
    reopenedBy: task.reopenedBy,
  });
  res.json({ ok: true, task, count: tasks.length });
});

// ============================================
// API Routes — Assignment test desk
// ============================================
app.get('/api/assignment', (req, res) => {
  res.json(readAssignmentState());
});

app.put('/api/assignment', requireObjectBody, (req, res) => {
  const state = writeAssignmentState(req.body || emptyAssignmentState());
  logEvent('info', 'assignment_state_replaced', {
    requestId: req.requestId || null,
    sorters: state.sorters.length,
    orders: state.orders.length,
    events: state.events.length,
  });
  res.json({ ok: true, assignment: state });
});

app.post('/api/assignment/import', requireObjectBody, (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim()) {
    return res.status(400).json({ ok: false, error: 'Import text is required' });
  }

  let parsed;
  try {
    parsed = parseFskImport(text);
  } catch (error) {
    const status = error.code === 'IMPORT_TOO_LARGE' ? 413 : 400;
    return res.status(status).json({ ok: false, error: error.message || 'Invalid FSK import' });
  }
  if (!parsed.orders.length) {
    return res.status(400).json({ ok: false, error: 'No FSK parking rows found' });
  }

  const state = readAssignmentState();
  let added = 0;
  let updated = 0;
  for (const importedRaw of parsed.orders) {
    const imported = normalizeAssignmentOrder(importedRaw);
    const existingIndex = state.orders.findIndex(order =>
      (imported.sourceKey && order.sourceKey === imported.sourceKey)
      || (imported.qu && order.qu === imported.qu)
    );
    if (existingIndex < 0) {
      state.orders.unshift(imported);
      added++;
      continue;
    }

    const existing = state.orders[existingIndex];
    const preserveWorkflow = ['queued', 'assigned', 'completed'].includes(existing.status);
    const merged = normalizeAssignmentOrder({
      ...existing,
      ...imported,
      id: existing.id,
      createdAt: existing.createdAt,
      status: preserveWorkflow ? existing.status : imported.status,
      queuePosition: preserveWorkflow ? existing.queuePosition : null,
      queuedAt: preserveWorkflow ? existing.queuedAt : null,
      issuedQueuePosition: existing.issuedQueuePosition,
      assignedAt: existing.assignedAt,
      assignedToRefId: existing.assignedToRefId,
      assignedToPrz: existing.assignedToPrz,
      actualPtl: existing.actualPtl,
      ptl: existing.ptl,
      locationStage: existing.locationStage,
      completedAt: existing.completedAt,
      completedByRefId: existing.completedByRefId,
      releasedAt: existing.releasedAt,
      releasedByRefId: existing.releasedByRefId,
      updatedAt: new Date().toISOString(),
    });
    state.orders[existingIndex] = merged;
    updated++;
  }

  const importFileName = normalizeString(path.basename(
    typeof req.body?.fileName === 'string' ? req.body.fileName : 'capture',
  )).slice(0, 160) || 'capture';
  appendAssignmentEvent(state, 'assignment_fsk_imported', {
    fileName: importFileName,
    imported: parsed.summary.imported,
    added,
    updated,
    ready: parsed.summary.ready,
    picking: parsed.summary.picking,
    duplicates: parsed.summary.duplicates,
  });
  const saved = writeAssignmentState(state);
  const blockedResult = persistReconciledBlocked(readData('blocked', []), {
    assignment: saved,
    source: 'assignment_import',
  });
  const summary = { ...parsed.summary, added, updated };
  logEvent('info', 'assignment_fsk_imported', {
    requestId: req.requestId || null,
    fileName: importFileName,
    ...summary,
  });
  res.json({
    ok: true,
    summary,
    assignment: saved,
    blockedReadyTransitions: blockedResult.transitions.length,
  });
});

app.post('/api/assignment/demo', (req, res) => {
  const state = readAssignmentState();
  const replace = req.body?.replace !== false;
  const demoOrders = makeAssignmentDemoOrders();
  const demoSorters = state.sorters.length === 0 ? makeAssignmentDemoSorters() : [];
  if (demoSorters.length) {
    state.sorters = demoSorters;
  }
  if (replace) {
    state.orders = demoOrders;
  } else {
    const byKey = new Map(state.orders.map(order => [order.sourceKey || order.id, order]));
    demoOrders.forEach(order => byKey.set(order.sourceKey || order.id, order));
    state.orders = Array.from(byKey.values());
  }
  appendAssignmentEvent(state, 'assignment_demo_seeded', {
    replace,
    orderCount: demoOrders.length,
    sorterCount: demoSorters.length,
  });
  const saved = writeAssignmentState(state);
  logEvent('info', 'assignment_demo_seeded', {
    requestId: req.requestId || null,
    replace,
    orderCount: saved.orders.length,
    sorterCount: saved.sorters.length,
  });
  res.json({ ok: true, assignment: saved });
});

app.delete('/api/assignment', (req, res) => {
  const keepSorters = req.query.keepSorters !== 'false';
  const previous = readAssignmentState();
  const state = emptyAssignmentState();
  state.sorters = keepSorters ? previous.sorters : [];
  appendAssignmentEvent(state, 'assignment_reset', { keepSorters });
  const saved = writeAssignmentState(state);
  logEvent('warn', 'assignment_reset', {
    requestId: req.requestId || null,
    keepSorters,
  });
  res.json({ ok: true, assignment: saved });
});

app.post('/api/assignment/sorters', requireObjectBody, (req, res) => {
  const state = readAssignmentState();
  const incoming = normalizeAssignmentSorter(req.body || {});
  if (!incoming) {
    return res.status(400).json({ ok: false, error: 'refId is required' });
  }
  if (!incoming.prz) {
    return res.status(400).json({ ok: false, error: 'prz is required' });
  }

  const existingIndex = state.sorters.findIndex(sorter => sorter.refId === incoming.refId);
  const sorter = {
    ...(existingIndex >= 0 ? state.sorters[existingIndex] : {}),
    ...incoming,
    updatedAt: new Date().toISOString(),
  };
  if (existingIndex >= 0) {
    state.sorters[existingIndex] = sorter;
  } else {
    state.sorters.unshift(sorter);
  }
  appendAssignmentEvent(state, existingIndex >= 0 ? 'sorter_updated' : 'sorter_registered', {
    refId: sorter.refId,
    prz: sorter.prz,
  });
  const saved = writeAssignmentState(state);
  logEvent('info', existingIndex >= 0 ? 'assignment_sorter_updated' : 'assignment_sorter_registered', {
    requestId: req.requestId || null,
    refId: sorter.refId,
    prz: sorter.prz,
  });
  res.json({ ok: true, sorter, assignment: saved });
});

app.post('/api/assignment/orders', requireObjectBody, (req, res) => {
  const state = readAssignmentState();
  const order = normalizeAssignmentOrder(req.body || {});
  if (!order.qu && !order.ptl && !order.pc) {
    return res.status(400).json({ ok: false, error: 'qu, ptl or pc is required' });
  }
  const existingIndex = state.orders.findIndex(item =>
    (order.sourceKey && item.sourceKey === order.sourceKey) || item.id === order.id
  );
  order.updatedAt = new Date().toISOString();
  if (existingIndex >= 0) {
    state.orders[existingIndex] = { ...state.orders[existingIndex], ...order };
  } else {
    state.orders.unshift(order);
  }
  appendAssignmentEvent(state, existingIndex >= 0 ? 'assignment_order_updated' : 'assignment_order_created', {
    orderId: order.id,
    qu: order.qu,
    ptl: order.ptl,
    pc: order.pc,
    homePtl: order.homePtl,
    recommendedPtl: order.recommendedPtl,
    actualPtl: order.actualPtl,
    status: order.status,
  });
  const saved = writeAssignmentState(state);
  logEvent('info', existingIndex >= 0 ? 'assignment_order_updated' : 'assignment_order_created', {
    requestId: req.requestId || null,
    orderId: order.id,
    qu: order.qu,
    ptl: order.ptl,
    pc: order.pc,
    homePtl: order.homePtl,
    recommendedPtl: order.recommendedPtl,
    actualPtl: order.actualPtl,
    status: order.status,
  });
  res.json({ ok: true, order, assignment: saved });
});

app.patch('/api/assignment/orders/:id/queue', requireObjectBody, (req, res) => {
  const state = readAssignmentState();
  const order = state.orders.find(item => item.id === req.params.id);
  if (!order) return res.status(404).json({ ok: false, error: 'Assignment order not found' });

  const action = normalizeString(req.body?.action || 'enqueue').toLowerCase();
  if (action === 'enqueue') {
    if (!isAssignmentOrderQueueable(order) && order.status !== 'queued') {
      return res.status(409).json({ ok: false, error: 'Quadrant is not ready for queue' });
    }
    if (order.status !== 'queued') {
      order.status = 'queued';
      order.queuedAt = new Date().toISOString();
      order.queuePosition = nextAssignmentQueuePosition(state);
    }
  } else if (action === 'dequeue') {
    if (order.status !== 'queued') {
      return res.status(409).json({ ok: false, error: 'Quadrant is not queued' });
    }
    order.status = order.readyForQueue ? 'ready' : 'picking';
    order.queuePosition = null;
    order.queuedAt = null;
  } else if (action === 'move') {
    if (order.status !== 'queued') {
      return res.status(409).json({ ok: false, error: 'Quadrant is not queued' });
    }
    const queued = normalizeAssignmentQueuePositions(state.orders);
    const currentIndex = queued.findIndex(item => item.id === order.id);
    const requestedPosition = Math.trunc(Number(req.body?.position));
    if (!Number.isFinite(requestedPosition)) {
      return res.status(400).json({ ok: false, error: 'Queue position is required' });
    }
    const targetIndex = Math.max(0, Math.min(queued.length - 1, requestedPosition - 1));
    queued.splice(currentIndex, 1);
    queued.splice(targetIndex, 0, order);
    queued.forEach((item, index) => { item.queuePosition = index + 1; });
  } else {
    return res.status(400).json({ ok: false, error: 'Unknown queue action' });
  }

  order.updatedAt = new Date().toISOString();
  normalizeAssignmentQueuePositions(state.orders);
  appendAssignmentEvent(state, `assignment_queue_${action}`, {
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    queuePosition: order.queuePosition,
  });
  const saved = writeAssignmentState(state);
  logEvent('info', `assignment_queue_${action}`, {
    requestId: req.requestId || null,
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    queuePosition: order.queuePosition,
  });
  res.json({ ok: true, order, assignment: saved });
});

app.post('/api/assignment/issue', requireObjectBody, (req, res) => {
  const state = readAssignmentState();
  const refId = normalizeAssignmentRefId(req.body?.refId);
  if (!refId) {
    return res.status(400).json({ ok: false, error: 'refId is required' });
  }

  const sorter = findSorterByRefId(state, refId);
  if (!sorter) {
    appendAssignmentEvent(state, 'assignment_unknown_ref', { refId });
    const saved = writeAssignmentState(state);
    logEvent('warn', 'assignment_unknown_ref', {
      requestId: req.requestId || null,
      refId,
    });
    return res.json({
      ok: true,
      action: 'register',
      refId,
      assignment: saved,
    });
  }

  sorter.lastSeenAt = new Date().toISOString();
  const currentOrder = findCurrentAssignment(state, refId);
  if (currentOrder) {
    appendAssignmentEvent(state, 'assignment_current_returned', {
      refId,
      prz: sorter.prz,
      orderId: currentOrder.id,
      qu: currentOrder.qu,
      pc: currentOrder.pc,
      homePtl: currentOrder.homePtl,
      recommendedPtl: currentOrder.recommendedPtl,
      actualPtl: currentOrder.actualPtl || currentOrder.ptl,
    });
    const saved = writeAssignmentState(state);
    return res.json({
      ok: true,
      action: 'current',
      sorter,
      order: currentOrder,
      estimateMinutes: estimateAssignmentMinutes(currentOrder),
      assignment: saved,
    });
  }

  const available = state.orders.filter(isAssignmentOrderAvailable).sort(sortAssignmentOrdersForIssue);
  const selected = available[0] || null;
  if (!selected) {
    const waitMinutes = calculateAssignmentReturnMinutes(state);
    appendAssignmentEvent(state, 'assignment_no_order', {
      refId,
      prz: sorter.prz,
      waitMinutes,
    });
    const saved = writeAssignmentState(state);
    logEvent('info', 'assignment_no_order', {
      requestId: req.requestId || null,
      refId,
      prz: sorter.prz,
      waitMinutes,
    });
    return res.json({
      ok: true,
      action: 'help',
      sorter,
      waitMinutes,
      assignment: saved,
    });
  }

  const occupiedPtls = getActiveAssignmentPtls(state, selected.id);
  const actualPtl = recommendAssignmentPtl(selected.pc, selected.recommendedPtl || selected.homePtl, occupiedPtls);
  selected.issuedQueuePosition = selected.queuePosition;
  selected.queuePosition = null;
  selected.queuedAt = null;
  selected.status = 'assigned';
  selected.assignedAt = new Date().toISOString();
  selected.assignedToRefId = sorter.refId;
  selected.assignedToPrz = sorter.prz;
  selected.actualPtl = actualPtl;
  selected.ptl = actualPtl;
  selected.locationStage = actualPtl ? 'ptl' : selected.locationStage;
  selected.recommendedPtl = actualPtl || selected.recommendedPtl;
  selected.updatedAt = selected.assignedAt;
  normalizeAssignmentQueuePositions(state.orders);
  appendAssignmentEvent(state, 'assignment_order_issued', {
    refId,
    prz: sorter.prz,
    orderId: selected.id,
    qu: selected.qu,
    ptl: selected.ptl,
    pc: selected.pc,
    homePtl: selected.homePtl,
    recommendedPtl: selected.recommendedPtl,
    actualPtl: selected.actualPtl,
    estimateMinutes: estimateAssignmentMinutes(selected),
  });
  const saved = writeAssignmentState(state);
  logEvent('info', 'assignment_order_issued', {
    requestId: req.requestId || null,
    refId,
    prz: sorter.prz,
    orderId: selected.id,
    qu: selected.qu,
    ptl: selected.ptl,
    pc: selected.pc,
    homePtl: selected.homePtl,
    recommendedPtl: selected.recommendedPtl,
    actualPtl: selected.actualPtl,
  });
  res.json({
    ok: true,
    action: 'assigned',
    sorter,
    order: selected,
    estimateMinutes: estimateAssignmentMinutes(selected),
    assignment: saved,
  });
});

app.patch('/api/assignment/orders/:id/complete', (req, res) => {
  const state = readAssignmentState();
  const order = state.orders.find(item => item.id === req.params.id);
  if (!order) return res.status(404).json({ ok: false, error: 'Assignment order not found' });
  const refId = normalizeAssignmentRefId(req.body?.refId || order.assignedToRefId || '');
  order.status = 'completed';
  order.queuePosition = null;
  order.queuedAt = null;
  order.completedAt = req.body?.completedAt || new Date().toISOString();
  order.completedByRefId = refId || null;
  order.updatedAt = order.completedAt;
  appendAssignmentEvent(state, 'assignment_order_completed', {
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    homePtl: order.homePtl,
    recommendedPtl: order.recommendedPtl,
    actualPtl: order.actualPtl || order.ptl,
    refId,
    prz: order.assignedToPrz || null,
  });
  const saved = writeAssignmentState(state);
  logEvent('info', 'assignment_order_completed', {
    requestId: req.requestId || null,
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    homePtl: order.homePtl,
    recommendedPtl: order.recommendedPtl,
    actualPtl: order.actualPtl || order.ptl,
    refId,
  });
  res.json({ ok: true, order, assignment: saved });
});

app.patch('/api/assignment/orders/:id/release', (req, res) => {
  const state = readAssignmentState();
  const order = state.orders.find(item => item.id === req.params.id);
  if (!order) return res.status(404).json({ ok: false, error: 'Assignment order not found' });
  const refId = normalizeAssignmentRefId(req.body?.refId || order.assignedToRefId || '');
  const releasedActualPtl = order.actualPtl || order.ptl || '';
  order.status = req.body?.status || 'queued';
  order.releasedAt = req.body?.releasedAt || new Date().toISOString();
  order.releasedByRefId = refId || null;
  order.assignedAt = null;
  order.assignedToRefId = null;
  order.assignedToPrz = null;
  order.ptl = '';
  order.actualPtl = '';
  order.locationStage = '';
  if (order.status === 'queued') {
    order.queuedAt = order.releasedAt;
    order.queuePosition = nextAssignmentQueuePosition(state);
  } else {
    order.queuedAt = null;
    order.queuePosition = null;
  }
  order.updatedAt = order.releasedAt;
  normalizeAssignmentQueuePositions(state.orders);
  appendAssignmentEvent(state, 'assignment_order_released', {
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    homePtl: order.homePtl,
    recommendedPtl: order.recommendedPtl,
    actualPtl: releasedActualPtl,
    refId,
    status: order.status,
  });
  const saved = writeAssignmentState(state);
  logEvent('warn', 'assignment_order_released', {
    requestId: req.requestId || null,
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    homePtl: order.homePtl,
    recommendedPtl: order.recommendedPtl,
    actualPtl: releasedActualPtl,
    refId,
    status: order.status,
  });
  res.json({ ok: true, order, assignment: saved });
});

// ============================================
// API Routes — PTL List
// ============================================
app.get('/api/ptl-list', (req, res) => {
  res.json(readData('ptlList', []));
});

app.put('/api/ptl-list', requireArrayBody, (req, res) => {
  writeData('ptlList', req.body);
  res.json({ ok: true });
});

// ============================================
// API Routes — Settings (shared)
// ============================================
app.get('/api/settings', (req, res) => {
  res.json(readData('settings', {}));
});

app.put('/api/settings', requireObjectBody, (req, res) => {
  writeData('settings', req.body);
  res.json({ ok: true });
});

// ============================================
// CORS Proxy — for *.inditex.com (supports cookies forwarding for auth)
// ============================================
app.get('/proxy', (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl) {
    logEvent('warn', 'proxy_missing_url');
    return res.status(400).json({ error: 'Missing ?url= parameter' });
  }

  // Security: only allow proxying to inditex.com domains
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    logEvent('warn', 'proxy_invalid_url', { targetUrl });
    return res.status(400).json({ error: 'Invalid URL' });
  }

  const targetError = getProxyTargetError(parsed);
  if (targetError) {
    logEvent('warn', 'proxy_forbidden_target', {
      hostname: parsed.hostname,
      protocol: parsed.protocol,
      port: parsed.port || null,
      reason: targetError,
    });
    return res.status(403).json({ error: targetError });
  }

  // Build headers — forward cookies if provided
  const proxyHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  };

  // Forward cookies from client (sent via X-Forward-Cookie header)
  if (req.headers['x-forward-cookie']) {
    proxyHeaders['Cookie'] = req.headers['x-forward-cookie'];
  }

  // Forward Authorization header if present
  if (req.headers['x-forward-auth']) {
    proxyHeaders['Authorization'] = req.headers['x-forward-auth'];
  }

  // Forward ffmcentercode header if present
  if (req.headers['x-forward-ffmcentercode']) {
    proxyHeaders['ffmcentercode'] = req.headers['x-forward-ffmcentercode'];
  }

  logEvent('info', 'proxy_request', {
    requestId: req.requestId || null,
    hostname: parsed.hostname,
    path: parsed.pathname,
    protocol: parsed.protocol,
    hasForwardCookie: Boolean(req.headers['x-forward-cookie']),
    authorization: describeAuthHeader(req.headers['x-forward-auth']),
    hasFFMCenterCode: Boolean(req.headers['x-forward-ffmcentercode']),
  });

  let responseFinished = false;
  const sendProxyError = (status, message) => {
    if (responseFinished || res.headersSent) return;
    responseFinished = true;
    res.status(status).json({ error: message });
  };

  const proxyReq = https.get(targetUrl, {
    headers: proxyHeaders,
    timeout: 15000,
  }, (proxyRes) => {
    const isExpectedEmptyResponse = proxyRes.statusCode === 409;
    logEvent(proxyRes.statusCode >= 400 && !isExpectedEmptyResponse ? 'warn' : 'info', 'proxy_response', {
      requestId: req.requestId || null,
      hostname: parsed.hostname,
      path: parsed.pathname,
      statusCode: proxyRes.statusCode,
      contentType: proxyRes.headers['content-type'] || null,
    });
    if ([301, 302, 303, 307, 308].includes(proxyRes.statusCode) && proxyRes.headers.location) {
      const redirectUrl = new URL(proxyRes.headers.location, targetUrl).href;
      const redirectTarget = new URL(redirectUrl);
      const redirectError = getProxyTargetError(redirectTarget);
      logEvent('info', 'proxy_redirect', {
        requestId: req.requestId || null,
        from: parsed.hostname + parsed.pathname,
        to: sanitizeUrlForLog(redirectUrl),
        allowed: !redirectError,
      });
      proxyRes.resume();
      if (redirectError) {
        return sendProxyError(502, 'Proxy redirect target rejected');
      }
      responseFinished = true;
      return res.redirect(307, '/proxy?url=' + encodeURIComponent(redirectUrl));
    }

    const contentLength = Number(proxyRes.headers['content-length'] || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_PROXY_RESPONSE_BYTES) {
      proxyRes.resume();
      return sendProxyError(502, 'Proxy response too large');
    }

    const chunks = [];
    let totalBytes = 0;
    proxyRes.on('data', chunk => {
      if (responseFinished) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_PROXY_RESPONSE_BYTES) {
        proxyRes.destroy();
        sendProxyError(502, 'Proxy response too large');
        return;
      }
      chunks.push(chunk);
    });
    proxyRes.on('end', () => {
      if (responseFinished) return;
      responseFinished = true;
      const body = Buffer.concat(chunks);
      if (proxyRes.statusCode >= 400 && !isExpectedEmptyResponse) {
        logEvent('warn', 'proxy_response_error_body', {
          requestId: req.requestId || null,
          hostname: parsed.hostname,
          path: parsed.pathname,
          statusCode: proxyRes.statusCode,
          contentType: proxyRes.headers['content-type'] || null,
          snippet: body.toString('utf8', 0, Math.min(body.length, 800)),
        });
      }
      res.set('Content-Type', proxyRes.headers['content-type'] || 'text/html; charset=utf-8');
      res.set('Access-Control-Allow-Origin', '*');
      res.status(proxyRes.statusCode || 200).send(body);
    });
  });

  proxyReq.on('error', (err) => {
    logEvent('error', 'proxy_error', { requestId: req.requestId || null, hostname: parsed.hostname, path: parsed.pathname, message: err.message });
    console.error('[PROXY] Error:', err.message);
    sendProxyError(502, 'Proxy request failed');
  });

  proxyReq.on('timeout', () => {
    logEvent('error', 'proxy_timeout', { requestId: req.requestId || null, hostname: parsed.hostname, path: parsed.pathname });
    sendProxyError(504, 'Proxy timeout');
    proxyReq.destroy();
  });
});

// ============================================
// API Routes — History (blocked & PTL)
// ============================================
app.get('/api/history/blocked', (req, res) => {
  const limit = parseLimit(req.query.limit, 200);
  const arr = sortNewestFirst(readData('history_blocked', []));
  res.json(arr.slice(0, limit));
});

app.post('/api/history/blocked', (req, res) => {
  const count = appendData('history_blocked', req.body);
  res.json({ ok: true, count });
});

app.get('/api/history/ptl', (req, res) => {
  const limit = parseLimit(req.query.limit, 200);
  const arr = sortNewestFirst(readData('history_ptl', []));
  res.json(arr.slice(0, limit));
});

app.post('/api/history/ptl', (req, res) => {
  const count = appendData('history_ptl', req.body);
  res.json({ ok: true, count });
});

app.get('/api/history/checks', (req, res) => {
  const limit = parseLimit(req.query.limit, 1000, 10000);
  const arr = sortNewestFirst(filterHistoryRecords(readData('history_checks', []), req));
  res.json(arr.slice(0, limit));
});

app.post('/api/history/checks', (req, res) => {
  const incoming = Array.isArray(req.body) ? req.body : [req.body];
  const sanitized = incoming.map(sanitizeHistoryCheckRecord);
  const count = appendData('history_checks', sanitized, 100000);
  logEvent('info', 'history_checks_append', {
    requestId: req.requestId || null,
    count: sanitized.length,
    total: count,
    samplePtl: sanitized[0]?.ptl || null,
    sampleResult: sanitized[0]?.result || null,
  });
  res.json({ ok: true, count });
});

app.get('/api/history/sessions', (req, res) => {
  const limit = parseLimit(req.query.limit, 1000, 10000);
  const arr = sortNewestFirst(filterHistoryRecords(readData('history_sessions', []), req));
  res.json(arr.slice(0, limit));
});

app.post('/api/history/sessions', (req, res) => {
  const incoming = Array.isArray(req.body) ? req.body : [req.body];
  const count = appendData('history_sessions', incoming.map(sanitizeHistorySessionRecord), 50000);
  res.json({ ok: true, count });
});

app.get('/api/history/snapshots', (req, res) => {
  const limit = parseLimit(req.query.limit, 1000, 10000);
  const arr = sortNewestFirst(filterHistoryRecords(readData('history_snapshots', []), req));
  res.json(arr.slice(0, limit));
});

app.post('/api/history/snapshots', (req, res) => {
  const incoming = Array.isArray(req.body) ? req.body : [req.body];
  const count = appendData('history_snapshots', incoming.map(sanitizeSnapshotRecord), 100000);
  res.json({ ok: true, count });
});

app.get('/api/history/notes', (req, res) => {
  const limit = parseLimit(req.query.limit, 500, 5000);
  const arr = sortNewestFirst(filterHistoryRecords(readData('history_notes', []), req));
  res.json(arr.slice(0, limit));
});

app.post('/api/history/notes', (req, res) => {
  const incoming = Array.isArray(req.body) ? req.body : [req.body];
  const sanitized = incoming.map(sanitizeHistoryNoteRecord).filter(Boolean);
  const count = sanitized.length ? appendData('history_notes', sanitized, 50000) : readData('history_notes', []).length;
  if (sanitized.length) {
    logEvent('info', 'history_notes_append', {
      requestId: req.requestId || null,
      count: sanitized.length,
      author: sanitized[0]?.author || null,
      target: sanitized[0]?.target || null,
    });
  }
  res.json({ ok: true, count, notes: sanitized });
});

app.get('/api/history/assignment', (req, res) => {
  const limit = parseLimit(req.query.limit, 1000, 10000);
  const state = readAssignmentState();
  const arr = sortNewestFirst(filterHistoryRecords(state.events || [], req));
  res.json(arr.slice(0, limit));
});

app.get('/api/history/quadrant/:qu', (req, res) => {
  const qu = String(req.params.qu || '').toUpperCase();
  const snapshots = readData('history_snapshots', []).filter(e => String(e.qu || '').toUpperCase() === qu);
  const blocked = readData('history_blocked', []).filter(e => String(e.qu || '').toUpperCase() === qu);
  const checks = readData('history_checks', []).filter(e => String(e.qu || e.current?.qu || e.previous?.qu || '').toUpperCase() === qu);
  const sessions = readData('history_sessions', []).filter(e => String(e.qu || '').toUpperCase() === qu);
  const notes = readData('history_notes', []).filter(e => String(e.qu || e.target || '').toUpperCase().includes(qu));
  snapshots.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  blocked.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  checks.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  sessions.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  notes.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  res.json({ qu, snapshots, blocked, checks, sessions, notes });
});

app.get('/api/history/search', (req, res) => {
  const type = String(req.query.type || 'all').toLowerCase();
  const limit = parseLimit(req.query.limit, 1000, 10000);
  const sources = {
    blocked: readData('history_blocked', []),
    ptl: readData('history_ptl', []),
    checks: readData('history_checks', []),
    sessions: readData('history_sessions', []),
    snapshots: readData('history_snapshots', []),
    notes: readData('history_notes', []),
    assignment: readAssignmentState().events || [],
  };
  const selected = type === 'all'
    ? Object.entries(sources).flatMap(([source, records]) => records.map(record => ({ ...record, source })))
    : (sources[type] || []).map(record => ({ ...record, source: type }));
  const items = sortNewestFirst(filterHistoryRecords(selected, req)).slice(0, limit);
  res.json({ ok: true, count: items.length, items });
});

app.get('/api/export', (req, res) => {
  res.json({
    exportedAt: new Date().toISOString(),
    blocked: readData('blocked', []),
    dashboard: readData('dashboard', {}),
    runnerTasks: readData('runnerTasks', []),
    assignment: readData('assignment', emptyAssignmentState()),
    ptlList: readData('ptlList', []),
    settings: readData('settings', {}),
    history_blocked: readData('history_blocked', []),
    history_ptl: readData('history_ptl', []),
    history_checks: readData('history_checks', []),
    history_sessions: readData('history_sessions', []),
    history_snapshots: readData('history_snapshots', []),
    history_notes: readData('history_notes', []),
    history_assignment: readAssignmentState().events || [],
  });
});

app.post('/api/log/client', (req, res) => {
  const body = req.body || {};
  logEvent(body.level || 'info', body.event || 'client_event', {
    source: 'browser',
    message: body.message || null,
    url: body.url || null,
    stack: body.stack || null,
    extra: body.extra || null,
    userAgent: req.headers['user-agent'] || null,
  });
  res.json({ ok: true });
});

app.get('/api/logs', (req, res) => {
  const limit = Math.max(1, parseInt(req.query.limit, 10) || 300);
  const lines = fs.existsSync(LOG_FILE)
    ? fs.readFileSync(LOG_FILE, 'utf8').trim().split(/\r?\n/).filter(Boolean)
    : [];
  res.type('text/plain').send(lines.slice(-limit).join(os.EOL));
});

app.get('/api/logs/download', (req, res) => {
  if (!fs.existsSync(LOG_FILE)) {
    return res.status(404).type('text/plain').send('No log file yet');
  }
  res.download(LOG_FILE, `qulista-log-${new Date().toISOString().slice(0, 10)}.log`);
});

app.get('/api/history/stats', (req, res) => {
  const blocked = readData('history_blocked', []);
  const ptl = readData('history_ptl', []);
  res.json({
    history_blocked: blocked.length,
    history_ptl: ptl.length,
    history_checks: readData('history_checks', []).length,
    history_sessions: readData('history_sessions', []).length,
    history_snapshots: readData('history_snapshots', []).length,
    history_notes: readData('history_notes', []).length,
    history_assignment: readAssignmentState().events.length,
    runner_tasks: readData('runnerTasks', []).length,
    assignment_orders: readAssignmentState().orders.length,
    assignment_sorters: readAssignmentState().sorters.length,
  });
});

// ============================================
// Health check
// ============================================
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    ip: getLocalIP(),
    port: PORT,
    localMode: LOCAL_MODE,
    bindHost: BIND_HOST,
    dataDir: DATA_DIR,
    logFile: LOG_FILE,
  });
});

app.get('/api/diagnostics', (req, res) => {
  const files = {};
  for (const [key, filePath] of Object.entries(DATA_FILES)) {
    files[key] = fs.existsSync(filePath)
      ? { exists: true, bytes: fs.statSync(filePath).size, path: filePath }
      : { exists: false, bytes: 0, path: filePath };
  }
  files.log = fs.existsSync(LOG_FILE)
    ? { exists: true, bytes: fs.statSync(LOG_FILE).size, path: LOG_FILE }
    : { exists: false, bytes: 0, path: LOG_FILE };

  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    port: PORT,
    localMode: LOCAL_MODE,
    bindHost: BIND_HOST,
    ip: getLocalIP(),
    pid: process.pid,
    nodeVersion: process.version,
    cwd: process.cwd(),
    appDir: __dirname,
    dataDir: DATA_DIR,
    logFile: LOG_FILE,
    files,
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  const isInvalidJson = err && err.type === 'entity.parse.failed';
  logEvent(isInvalidJson ? 'warn' : 'error', isInvalidJson ? 'invalid_json_body' : 'request_failed', {
    requestId: req.requestId || null,
    method: req.method,
    path: req.path,
    message: err && err.message ? err.message : String(err),
  });
  res.status(isInvalidJson ? 400 : 500).json({
    ok: false,
    error: isInvalidJson ? 'Invalid JSON body' : 'Internal server error',
    requestId: req.requestId || null,
  });
});

// ============================================
// Get local network IP
// ============================================
function getLocalIPDetails() {
  const interfaces = os.networkInterfaces();
  const details = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const iface of entries || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        details.push({
          name,
          address: iface.address,
          netmask: iface.netmask || null,
          mac: iface.mac || null,
        });
      }
    }
  }
  return details;
}

function getLocalIP() {
  return getLocalIPDetails()[0]?.address || '127.0.0.1';
}

// ============================================
// Start server
// ============================================
const server = app.listen(PORT, BIND_HOST, () => {
  const networkInterfaces = getLocalIPDetails();
  const ip = networkInterfaces[0]?.address || '127.0.0.1';
  logEvent('info', 'server_started', {
    port: PORT,
    bindHost: BIND_HOST,
    localMode: LOCAL_MODE,
    ip,
    networkInterfaces,
    pid: process.pid,
    nodeVersion: process.version,
    cwd: process.cwd(),
    appDir: __dirname,
    dataDir: DATA_DIR,
    logFile: LOG_FILE,
  });
  console.log('');
  if (LOCAL_MODE) {
    console.log('  ╔════════════════════════════════════════════╗');
    console.log('  ║     QuLISTA Server — Локальний режим       ║');
    console.log('  ╠════════════════════════════════════════════╣');
    console.log('  ║                                            ║');
    console.log(`  ║  Адреса:  http://localhost:${PORT}              ║`);
    console.log('  ║                                            ║');
    console.log('  ║  ⚠ Якщо з\'явиться вікно брандмауера —     ║');
    console.log('  ║    натисни СКАСУВАТИ — все одно працює!   ║');
    console.log('  ║                                            ║');
    console.log('  ║  Дані зберігаються в папці ./data/         ║');
    console.log('  ║  Ctrl+C — зупинити сервер                  ║');
    console.log('  ║                                            ║');
    console.log('  ╚════════════════════════════════════════════╝');
    if (process.env.QULISTA_NO_OPEN !== '1') {
      const { exec } = require('child_process');
      exec(`start http://localhost:${PORT}`);
    }
  } else {
    console.log('  ╔════════════════════════════════════════════╗');
    console.log('  ║     QuLISTA Server — Мережевий режим       ║');
    console.log('  ╠════════════════════════════════════════════╣');
    console.log('  ║                                            ║');
    console.log(`  ║  Локально:  http://localhost:${PORT}           ║`);
    console.log(`  ║  Мережа:    http://${ip}:${PORT}       ║`);
    console.log('  ║                                            ║');
    console.log('  ║  Інші комп\'ютери в мережі можуть зайти     ║');
    console.log(`  ║  за адресою: http://${ip}:${PORT}      ║`);
    console.log('  ║                                            ║');
    console.log('  ║  Дані зберігаються в папці ./data/          ║');
    console.log('  ║  Ctrl+C — зупинити сервер                  ║');
    console.log('  ║                                            ║');
    console.log('  ╚════════════════════════════════════════════╝');
  }
  console.log('');
});

server.on('error', (err) => {
  logEvent('fatal', 'server_start_failed', {
    port: PORT,
    bindHost: BIND_HOST,
    localMode: LOCAL_MODE,
    code: err.code || null,
    message: err.message,
    cwd: process.cwd(),
    appDir: __dirname,
    dataDir: DATA_DIR,
    logFile: LOG_FILE,
  });
  if (err.code === 'EADDRINUSE') {
    console.error(`[START] Port ${PORT} is already in use. Close the old QuLISTA window or run STOP.bat, then start again.`);
  } else {
    console.error('[START] Server failed:', err.message);
  }
  process.exit(1);
});
