/* ============================================
   QuLISTA — server.js
   Node.js сервер для мережевого режиму:
   - Роздає статичні файли (HTML/JS/CSS)
   - REST API для спільних даних
   - CORS-проксі для cisu.inditex.com
   ============================================ */

const LOCAL_MODE = process.argv.includes('--local');
const NETWORK_ACCESS_KEY = String(process.env.QULISTA_ACCESS_KEY || '');
const MIN_ACCESS_KEY_LENGTH = 16;

// Reject an unsafe LAN start before loading SQLite or any application modules.
if (!LOCAL_MODE && NETWORK_ACCESS_KEY.length < MIN_ACCESS_KEY_LENGTH) {
  console.error(`[START] Network mode requires QULISTA_ACCESS_KEY with at least ${MIN_ACCESS_KEY_LENGTH} characters.`);
  process.exit(1);
}

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');
const LOCAL_SESSION_BOOTSTRAP_ENABLED = !LOCAL_MODE
  && process.env.QULISTA_LOCAL_SESSION_BOOTSTRAP !== '0';
const LOCAL_SESSION_ACCESS_TOKEN = LOCAL_SESSION_BOOTSTRAP_ENABLED
  ? crypto.randomBytes(32).toString('base64url')
  : '';
const { parseFskImport } = require('./assignment-fsk');
const { createHistoryStore, historyRecordSearchText, isHistoryStream } = require('./history-store');
const { deriveParkingLifecycleEvents, derivePtlLifecycleEvents } = require('./quadrant-lifecycle');
const { collectMissingSkuReport, SISU_SORTING_BASE_PATH } = require('./missing-skus');
const {
  DEFAULT_RUNNER_PAGE_SIZE,
  RUNNER_PARKINGS_HOST,
  RUNNER_PARKINGS_PATH,
  collectCompleteRunnerSnapshot,
  makeParkingStateHash,
  sha256,
} = require('./parking-data');
const {
  closeDisappearedBlockedEntries,
  normalizeBlockedEntry,
  normalizePtl,
  reconcileBlockedEntries,
} = require('./blocked-status');

const app = express();
const PORT = process.env.PORT || 3000;
const BIND_HOST = LOCAL_MODE ? '127.0.0.1' : '0.0.0.0';
const DATA_DIR = process.env.QULISTA_DATA_DIR
  ? path.resolve(process.env.QULISTA_DATA_DIR)
  : path.join(__dirname, 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'qulista.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_PROXY_RESPONSE_BYTES = 5 * 1024 * 1024;
const ALLOWED_PROXY_DOMAINS = ['inditex.com', 'inviteks.com'];
const SISU_API_HOST = 'sisuapi.inditex.com';
const SISU_STATIONS_STATUS_PATH = '/sorting-ptl-api/v1/sorting/stations/status';
const DEFAULT_SISU_STATIONS_STATUS_URL = `https://sisuapi.inditex.com${SISU_STATIONS_STATUS_PATH}`;
const PARKING_CANDIDATE_MAX_AGE_MS = 15 * 60 * 1000;
const ASSIGNMENT_PTL_MAX_AGE_MS = 15 * 60 * 1000;
const RUNNER_TRANSITION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const RUNNER_REFRESH_MAX_DURATION_MS = 60 * 1000;
const TEST_ASSIGNMENT_RESET_ENABLED = process.env.QULISTA_TEST_ASSIGNMENT_RESET === '1';
const PROJECT_PROVENANCE = Object.freeze({
  product: 'QuLISTA',
  projectId: 'af16f48e-8f41-4526-8e22-5c5a318c0a6d',
  copyright: 'Copyright (c) 2026 Zerty99. All rights reserved.',
});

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
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]')
    .replace(/([?&#](?:code|token|access_token|id_token|refresh_token|session_state|authorization)=)[^&#\s"]+/gi, '$1[REDACTED]');
  for (const sensitiveValue of [NETWORK_ACCESS_KEY, LOCAL_SESSION_ACCESS_TOKEN]) {
    if (sensitiveValue) text = text.split(sensitiveValue).join('[REDACTED]');
  }
  return text;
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

let historyStore;
try {
  historyStore = createHistoryStore({
    dataDir: DATA_DIR,
    logger: logEvent,
    sensitiveValues: [NETWORK_ACCESS_KEY, LOCAL_SESSION_ACCESS_TOKEN],
  });
} catch (err) {
  logEvent('fatal', 'history_sqlite_start_failed', {
    message: err.message,
    database: 'qulista.db',
  });
  console.error('[STARTUP] Cannot initialize SQLite history:', err.message);
  process.exit(1);
}

const RUNTIME_ID = crypto.randomUUID();
let runtimeDashboard = {};
let runtimeDashboardMeta = {
  runtimeId: RUNTIME_ID,
  lastSuccessfulAt: null,
  refreshRunId: null,
};
let runtimeParking = {
  runtimeId: RUNTIME_ID,
  current: [],
  latestLiveSnapshot: null,
};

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

function localSessionTokenMatches(candidate) {
  if (!LOCAL_SESSION_ACCESS_TOKEN) return false;
  const provided = Buffer.from(String(candidate || ''), 'utf8');
  const expected = Buffer.from(LOCAL_SESSION_ACCESS_TOKEN, 'utf8');
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

function accessCredentialMatches(candidate) {
  return accessKeyMatches(candidate) || localSessionTokenMatches(candidate);
}

function requestHostname(req) {
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end >= 0 ? host.slice(1, end) : '';
  }
  return host.split(':', 1)[0];
}

function isDirectLoopbackRequest(req) {
  const address = String(req.socket && req.socket.remoteAddress || '').toLowerCase();
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function canIssueLocalSession(req) {
  if (!LOCAL_SESSION_BOOTSTRAP_ENABLED || !isDirectLoopbackRequest(req)) return false;
  return ['localhost', '127.0.0.1', '::1'].includes(requestHostname(req));
}

function localSessionRequestOriginIsAllowed(req) {
  const fetchSite = String(req.get('Sec-Fetch-Site') || '').toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;

  const origin = String(req.get('Origin') || '');
  if (!origin) return true;
  return origin === `${req.protocol}://${req.headers.host}`;
}

app.get('/api/auth/status', (req, res) => {
  const authenticated = LOCAL_MODE || accessCredentialMatches(req.get('X-QuLISTA-Access-Key'));
  res.setHeader('Cache-Control', 'no-store');
  const status = { required: !LOCAL_MODE, authenticated };
  if (!authenticated && canIssueLocalSession(req)) status.localSessionAvailable = true;
  res.json(status);
});

app.post('/api/auth/local-session', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!LOCAL_SESSION_BOOTSTRAP_ENABLED) {
    return res.status(404).json({ ok: false, error: 'Not found' });
  }
  if (
    !canIssueLocalSession(req)
    || req.get('X-QuLISTA-Local-Session') !== '1'
    || !localSessionRequestOriginIsAllowed(req)
  ) {
    return res.status(403).json({ ok: false, error: 'Local session denied' });
  }
  return res.json({ accessToken: LOCAL_SESSION_ACCESS_TOKEN, lifetime: 'server' });
});

app.use((req, res, next) => {
  if (LOCAL_MODE || (!req.path.startsWith('/api') && req.path !== '/proxy')) {
    return next();
  }

  const provided = req.get('X-QuLISTA-Access-Key');
  if (!provided) {
    return res.status(401).json({ ok: false, error: 'Network access key required' });
  }
  if (!accessCredentialMatches(provided)) {
    return res.status(403).json({ ok: false, error: 'Network access denied' });
  }
  next();
});

app.use(express.json({ limit: '10mb' }));
const captureTextParser = express.text({
  type: 'application/vnd.qulista.capture+json',
  limit: '32mb',
});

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

function readHistoryBatch(req, res, maxRecords = 500) {
  const incoming = Array.isArray(req.body) ? req.body : [req.body];
  if (incoming.length > maxRecords) {
    res.status(413).json({ ok: false, error: `History batch exceeds ${maxRecords} records` });
    return null;
  }
  if (!incoming.every(isPlainObject)) {
    res.status(400).json({ ok: false, error: 'History records must be JSON objects' });
    return null;
  }
  return incoming;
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
    if (isHistoryStream(key)) {
      return historyStore.readAll(key);
    }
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
    if (isHistoryStream(key)) {
      throw new Error(`History stream must be written through SQLite append: ${key}`);
    }
    const filePath = DATA_FILES[key];
    if (!filePath) {
      throw new Error(`Unknown data key: ${key}`);
    }
    const previousBytes = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    logEvent('info', 'data_write', {
      key,
      previousBytes,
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
  if (isHistoryStream(key)) {
    const incoming = Array.isArray(records) ? records : [records];
    const count = historyStore.append(key, incoming, maxRecords);
    logEvent('info', 'history_sqlite_append', {
      key,
      incoming: incoming.length,
      count,
    });
    return count;
  }
  const existing = readData(key, []);
  const incoming = Array.isArray(records) ? records : [records];
  const next = existing.concat(incoming);
  if (maxRecords && next.length > maxRecords) {
    next.splice(0, next.length - maxRecords);
  }
  writeData(key, next);
  return next.length;
}

function readRuntimeDashboard() {
  return runtimeDashboard;
}

function replaceRuntimeDashboard(dashboard, meta = {}) {
  runtimeDashboard = isPlainObject(dashboard) ? dashboard : {};
  runtimeDashboardMeta = {
    runtimeId: RUNTIME_ID,
    lastSuccessfulAt: meta.lastSuccessfulAt || new Date().toISOString(),
    refreshRunId: meta.refreshRunId || null,
  };
  return runtimeDashboard;
}

function syncTestParkingSeed() {
  if (process.env.QULISTA_TEST_SQLITE_PARKING_SEED !== '1') return;
  const current = historyStore.readParkingCurrent();
  const latest = historyStore.readLatestParkingSnapshot('live_runner');
  runtimeParking = {
    runtimeId: RUNTIME_ID,
    current,
    latestLiveSnapshot: latest,
  };
}

function readRuntimeParking() {
  syncTestParkingSeed();
  return runtimeParking;
}

function makeServerQuadrantEvent(eventType, entry, details = {}) {
  const observedAt = details.observedAt || new Date().toISOString();
  const payload = { ...(details.payload || {}) };
  const eventId = crypto.createHash('sha256').update(JSON.stringify({
    runtimeId: RUNTIME_ID,
    eventType,
    qu: entry?.qu || details.qu || '',
    id: entry?.id || details.sourceKey || '',
    observedAt,
    payload,
  })).digest('hex');
  return {
    eventId,
    qu: entry?.qu || details.qu,
    eventType,
    source: details.source || 'blocked',
    sourceKey: details.sourceKey || entry?.id || '',
    observedAt,
    occurredAt: details.occurredAt || null,
    intervalStartedAt: details.intervalStartedAt || null,
    timePrecision: details.timePrecision || 'manual',
    centerCode: details.centerCode || '',
    pk: details.pk || entry?.pc || '',
    ptl: details.ptl || entry?.physicalPtl || entry?.ptl || '',
    rfid: details.rfid || '',
    poz: details.poz || '',
    actors: details.actors || [],
    msd: details.msd || entry?.msd || null,
    payload,
  };
}

function makeDataId(prefix = 'rec') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function migrateLegacyBlockedState() {
  const migrationKey = 'blocked-json-v1';
  if (historyStore.hasOperationalMigration(migrationKey)) return;
  const sourcePath = DATA_FILES.blocked;
  let sourceHash = '';
  let entries = [];
  let backupDir = null;
  if (fs.existsSync(sourcePath)) {
    const raw = fs.readFileSync(sourcePath);
    sourceHash = crypto.createHash('sha256').update(raw).digest('hex');
    const parsed = JSON.parse(raw.toString('utf8'));
    if (!Array.isArray(parsed)) throw new Error('Legacy blocked.json must contain an array');
    entries = parsed
      .filter(entry => isPlainObject(entry))
      .map(entry => normalizeBlockedEntry({ ...entry, id: entry.id || makeDataId('blocked') }));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupDir = path.join(DATA_DIR, `blocked-json-backup-${stamp}`);
    fs.mkdirSync(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, 'blocked.json');
    fs.copyFileSync(sourcePath, backupPath);
    const backupHash = crypto.createHash('sha256').update(fs.readFileSync(backupPath)).digest('hex');
    if (backupHash !== sourceHash) throw new Error('Blocked JSON backup verification failed');
  }
  const result = historyStore.migrateBlockedEntries(entries, {
    migrationKey,
    sourceFile: fs.existsSync(sourcePath) ? 'blocked.json' : '',
    sourceHash,
    migratedAt: new Date().toISOString(),
  });
  logEvent('info', 'blocked_json_migration_complete', {
    sourceCount: entries.length,
    backupDir,
    ...result,
  });
}

try {
  migrateLegacyBlockedState();
} catch (error) {
  logEvent('fatal', 'blocked_json_migration_failed', { message: error.message });
  console.error('[STARTUP] Cannot migrate blocked quadrants:', error.message);
  process.exit(1);
}

function parseLimit(value, fallback = 200, max = 5000) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

function parseOffset(value, max = 100000) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(parsed, max);
}

function sliceHistoryPage(records, req, fallbackLimit = 200, maxLimit = 5000) {
  const limit = parseLimit(req.query.limit, fallbackLimit, maxLimit);
  const offset = parseOffset(req.query.offset);
  return records.slice(offset, offset + limit);
}

function readHistoryPage(stream, req, fallbackLimit = 200, maxLimit = 5000) {
  return historyStore.readPage(stream, {
    q: req.query.q || req.query.search || '',
    ptl: req.query.ptl || '',
    qu: req.query.qu || '',
    user: req.query.user || '',
    status: req.query.status || '',
    from: req.query.from || '',
    to: req.query.to || '',
    limit: parseLimit(req.query.limit, fallbackLimit, maxLimit),
    offset: parseOffset(req.query.offset),
  });
}

function sortNewestFirst(arr) {
  return arr.sort((a, b) => String(b.timestamp || b.createdAt || b.detectedAt || '').localeCompare(String(a.timestamp || a.createdAt || a.detectedAt || '')));
}

function textMatchesRecord(record, query) {
  if (!query) return true;
  const q = String(query).toUpperCase();
  return historyRecordSearchText(record).toUpperCase().includes(q);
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

function makeSessionHistoryFromTask(task, event, recordId = '') {
  return {
    id: recordId || makeDataId('session'),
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

const RUNNER_COMPLETED_TOMBSTONE_LIMIT = 500;

function isCompletedRunnerTask(task) {
  return String(task?.status || '').toLowerCase() === 'completed' || Boolean(task?.completedAt);
}

function makeRunnerTaskTombstone(task) {
  return {
    id: task.id,
    sourceKey: task.sourceKey || task.id,
    status: 'completed',
    completedAt: task.completedAt || null,
    ptl: task.ptl || null,
    qu: task.qu || null,
  };
}

function runnerCompletionHistoryId(task) {
  return `session_runner_completed_${sha256(`${task?.id || ''}|${task?.sourceKey || ''}`).slice(0, 32)}`;
}

function isPendingRunnerCompletion(task) {
  return isCompletedRunnerTask(task) && task?.historyPending === true;
}

function makePendingRunnerCompletion(task) {
  return {
    ...task,
    status: 'completed',
    historyPending: true,
    historyEventId: runnerCompletionHistoryId(task),
  };
}

function publicRunnerTask(task) {
  if (!task || typeof task !== 'object') return task;
  const { historyPending, historyEventId, ...publicTask } = task;
  return publicTask;
}

function compactRunnerTaskStorage(tasks) {
  const active = [];
  const pending = [];
  const completed = [];
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || typeof task !== 'object') continue;
    if (isPendingRunnerCompletion(task)) pending.push(task);
    else if (isCompletedRunnerTask(task)) completed.push(makeRunnerTaskTombstone(task));
    else active.push(task);
  }
  pending.sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')));
  completed.sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')));
  return active.concat(pending, completed.slice(0, RUNNER_COMPLETED_TOMBSTONE_LIMIT));
}

function readRunnerTaskStorage() {
  return compactRunnerTaskStorage(readData('runnerTasks', []));
}

function operationalRunnerTasks(tasks) {
  return (Array.isArray(tasks) ? tasks : []).filter(task => !isCompletedRunnerTask(task));
}

function activeRunnerTaskCount(tasks) {
  return operationalRunnerTasks(tasks).length;
}

function appendRunnerCompletionHistory(task) {
  return appendData(
    'history_sessions',
    makeSessionHistoryFromTask(task, 'runner_completed', task.historyEventId || runnerCompletionHistoryId(task)),
    50000,
  );
}

function finalizePendingRunnerCompletion(taskId) {
  try {
    const tasks = readRunnerTaskStorage();
    const taskIndex = tasks.findIndex(task => task.id === taskId && isPendingRunnerCompletion(task));
    if (taskIndex < 0) return false;
    tasks[taskIndex] = makeRunnerTaskTombstone(tasks[taskIndex]);
    writeData('runnerTasks', compactRunnerTaskStorage(tasks));
    logEvent('info', 'runner_task_completion_receipt_compacted', { id: taskId });
    return true;
  } catch (error) {
    logEvent('error', 'runner_task_completion_receipt_compaction_failed', {
      id: taskId,
      message: error.message,
    });
    return false;
  }
}

function compactRunnerCompletionAfterResponse(res, taskId) {
  res.once('finish', () => {
    setImmediate(() => finalizePendingRunnerCompletion(taskId));
  });
}

function recoverPendingRunnerCompletions() {
  const tasks = readRunnerTaskStorage();
  const recoveredIds = [];
  for (const task of tasks) {
    if (!isPendingRunnerCompletion(task)) continue;
    try {
      appendRunnerCompletionHistory(task);
      recoveredIds.push(task.id);
    } catch (error) {
      logEvent('error', 'runner_task_completion_history_recovery_failed', {
        id: task.id,
        message: error.message,
      });
    }
  }
  if (!recoveredIds.length) return;
  const recovered = new Set(recoveredIds);
  const next = tasks.map(task => recovered.has(task.id) ? makeRunnerTaskTombstone(task) : task);
  try {
    writeData('runnerTasks', compactRunnerTaskStorage(next));
    logEvent('info', 'runner_task_completion_history_recovered', { count: recoveredIds.length });
  } catch (error) {
    logEvent('error', 'runner_task_completion_recovery_compaction_failed', {
      count: recoveredIds.length,
      message: error.message,
    });
  }
}

recoverPendingRunnerCompletions();

function stableRunnerTaskSourceKey(ptl, previous) {
  return [
    ptl,
    previous?.qu || 'NO_QU',
    previous?.firstSeenAt || previous?.fetchedAt || previous?.lastActivity || 'NO_START',
    previous?.msd || 'NO_MSD',
    previous?.total ?? 'NO_TOTAL',
  ].join('|');
}

function isRecentDashboardTransitionSource(data, nowMs = Date.now()) {
  if (!data || data.stale || data.error
    || !['active', 'idle'].includes(normalizeString(data.status).toLowerCase())
    || !/^QU[A-Z0-9-]{4,61}$/.test(normalizeUpper(data.qu))) {
    return false;
  }
  const timestamp = data.fetchedAt || data.lastActivity || data.firstSeenAt;
  const time = new Date(timestamp || '').getTime();
  if (!Number.isFinite(time)) return false;
  const ageMs = nowMs - time;
  return ageMs >= -5 * 60 * 1000 && ageMs <= RUNNER_TRANSITION_MAX_AGE_MS;
}

function isFreshCheckedDashboardRecord(ptl, data, checkedPtls, nowMs = Date.now()) {
  if (!checkedPtls.has(ptl) || !data || data.stale || data.error) return false;
  const fetchedAt = new Date(data.fetchedAt || '').getTime();
  if (!Number.isFinite(fetchedAt)) return false;
  const ageMs = nowMs - fetchedAt;
  return ageMs >= -2 * 60 * 1000 && ageMs <= ASSIGNMENT_PTL_MAX_AGE_MS;
}

function makeRunnerTaskFromDashboardTransition(ptl, previous, current, refreshRunId, now) {
  return {
    id: makeDataId('runner'),
    sourceKey: stableRunnerTaskSourceKey(ptl, previous),
    status: 'open',
    createdAt: now,
    detectedAt: current?.fetchedAt || now,
    becameEmptyAt: current?.fetchedAt || now,
    sortingStartedAt: previous.firstSeenAt || previous.fetchedAt || previous.lastActivity || null,
    sortingLastSeenAt: previous.fetchedAt || previous.lastActivity || null,
    refreshRunId,
    reason: 'ptl_became_empty',
    ptl,
    qu: normalizeUpper(previous.qu) || null,
    msd: previous.msd || null,
    total: previous.total ?? null,
    sorted: previous.sorted ?? null,
    totalContainers: previous.totalContainers ?? null,
    sortedContainers: previous.sortedContainers ?? null,
    totalOrders: previous.totalOrders ?? null,
    assignedWalls: previous.assignedWalls ?? null,
    allContainersInSorting: previous.allContainersInSorting ?? null,
    packingDateStatus: previous.packingDateStatus || null,
    containerStatusCounts: previous.containerStatusCounts || null,
    parkingCode: previous.parkingCode || null,
    users: Array.isArray(previous.users) ? previous.users : [],
    rawUsers: previous.rawUsers || null,
    rawStatus: previous.rawStatus || null,
    packingRequestState: previous.packingRequestState || null,
  };
}

function createRunnerTasksFromDashboardTransitions(previousDashboard, dashboard, checkedPtlList, refreshRunId, now) {
  const checkedPtls = new Set(checkedPtlList);
  const nowMs = new Date(now).getTime();
  const candidates = [];

  for (const ptl of checkedPtls) {
    const previous = previousDashboard?.[ptl];
    const current = dashboard?.[ptl];
    if (!isRecentDashboardTransitionSource(previous, nowMs)) continue;
    if (!isFreshCheckedDashboardRecord(ptl, current, checkedPtls, nowMs)) continue;
    if (normalizeString(current.status).toLowerCase() !== 'empty') continue;
    const previousFetchedAt = new Date(previous.fetchedAt || previous.lastActivity || previous.firstSeenAt || '').getTime();
    const currentFetchedAt = new Date(current.fetchedAt || '').getTime();
    if (Number.isFinite(previousFetchedAt) && currentFetchedAt < previousFetchedAt) continue;

    const task = makeRunnerTaskFromDashboardTransition(ptl, previous, current, refreshRunId, now);
    candidates.push(task);
  }

  if (!candidates.length) return [];
  const tasks = readRunnerTaskStorage();
  const existingKeys = new Set(tasks.map(task => task.sourceKey).filter(Boolean));
  const created = [];
  for (const task of candidates) {
    if (existingKeys.has(task.sourceKey)) continue;
    existingKeys.add(task.sourceKey);
    tasks.unshift(task);
    created.push(task);
  }
  if (!created.length) return created;
  writeData('runnerTasks', compactRunnerTaskStorage(tasks));
  for (const task of created) {
    appendData('history_sessions', makeSessionHistoryFromTask(task, 'ready_for_runner'), 50000);
    logEvent('info', 'runner_task_created_from_dashboard', {
      id: task.id,
      ptl: task.ptl,
      qu: task.qu,
      sourceKey: task.sourceKey,
      refreshRunId,
    });
  }
  return created;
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
  const normalized = String(value || '').trim().replace(/\s+/g, '');
  return /^\d{4,32}$/.test(normalized) ? normalized : '';
}

function normalizePozLogin(value) {
  const compact = normalizeUpper(value).replace(/\s+/g, '');
  const normalized = /^\d{4}$/.test(compact) ? `POZ${compact}` : compact;
  return /^POZ\d{4}$/.test(normalized) ? normalized : '';
}

function maskRfid(value) {
  const normalized = normalizeAssignmentRefId(value);
  return normalized ? `***${normalized.slice(-4)}` : '';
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

function ptlNumber(value) {
  const match = normalizeUpper(value).match(/PTL0*(\d{1,3})A?/);
  return match ? Number(match[1]) : null;
}

function normalizePtlName(value) {
  const n = ptlNumber(value);
  return Number.isFinite(n) ? `PTL${String(n).padStart(3, '0')}A` : normalizeUpper(value);
}

function normalizeAssignmentSorter(sorter) {
  const refId = normalizeAssignmentRefId(sorter?.rfid || sorter?.refId);
  if (!refId) return null;
  const poz = normalizePozLogin(sorter?.poz || sorter?.prz || sorter?.login || '');
  return {
    id: sorter?.id || `sorter_${refId}`,
    refId,
    rfid: refId,
    prz: poz,
    poz,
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
  const sourceCenterCode = normalizeUpper(order?.sourceCenterCode || '');
  return {
    id: order?.id || makeDataId('assign_order'),
    source,
    sourceKey: order?.sourceKey || null,
    qu: normalizeUpper(order?.qu || ''),
    ptl: normalizeUpper(order?.ptl || ''),
    pc,
    homePtl: '',
    recommendedPtl: '',
    actualPtl: normalizeUpper(order?.actualPtl || ''),
    locationStage: normalizeString(order?.locationStage || ''),
    msd: order?.msd || null,
    qty: parseNumberOrNull(order?.qty),
    containersReady: parseNumberOrNull(order?.containersReady ?? order?.readyContainers),
    containersTotal: parseNumberOrNull(order?.containersTotal ?? order?.totalContainers),
    parkedContainers: normalizeStringArray(order?.parkedContainers),
    containersInTransit: parseNumberOrNull(order?.containersInTransit) ?? 0,
    containersInTransitIds: normalizeStringArray(order?.containersInTransitIds),
    containersInTransitEntries: Array.isArray(order?.containersInTransitEntries)
      ? order.containersInTransitEntries.map(item => ({
        id: normalizeUpper(item?.id || ''),
        pickedAtDateTime: item?.pickedAtDateTime || null,
      })).filter(item => item.id)
      : [],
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
    readyForQueue: order?.sourceActive === false ? false : Boolean(order?.readyForQueue),
    sourceParkingId: normalizeUpper(order?.sourceParkingId || ''),
    sourceUpdatedAt: order?.sourceUpdatedAt || null,
    sourceObservedAt: order?.sourceObservedAt || order?.observedAt || null,
    sourceSnapshotId: normalizeString(order?.sourceSnapshotId || ''),
    sourceStateHash: normalizeString(order?.sourceStateHash || ''),
    sourceCenterCode,
    sourceBrandName: normalizeUpper(order?.sourceBrandName || ''),
    sourceActive: order?.sourceActive !== false,
    liveCandidatePresent: order?.liveCandidatePresent == null ? null : Boolean(order.liveCandidatePresent),
    lastCandidateSyncAt: order?.lastCandidateSyncAt || null,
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
    handoffPtl: normalizePtlName(order?.handoffPtl || ''),
    handoffBaselineFetchedAt: order?.handoffBaselineFetchedAt || null,
    handoffBaselineActivity: order?.handoffBaselineActivity || null,
    handoffBaselineUsers: normalizeStringArray(order?.handoffBaselineUsers),
    sortingStartedAt: order?.sortingStartedAt || null,
    sortingStartedPtl: normalizePtlName(order?.sortingStartedPtl || ''),
    completionReason: normalizeString(order?.completionReason || ''),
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

function trimAssignmentEvents(events) {
  const source = Array.isArray(events) ? events : [];
  const keepIds = new Set(source.slice(-1000).map(event => event?.id).filter(Boolean));
  for (const event of source) {
    if (event?.quadrantLifecycle && event.quadrantLifecycleCommitted !== true && event.id) {
      keepIds.add(event.id);
    }
  }
  return source.filter(event => keepIds.has(event?.id));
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
  const events = trimAssignmentEvents(state.events);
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
  const state = normalizeAssignmentState(readData('assignment', emptyAssignmentState()));
  for (const sorter of state.sorters) {
    const existing = historyStore.readSorterMappingByRfid(sorter.refId);
    if (!existing && sorter.prz) {
      try {
        historyStore.confirmSorterMapping({
          rfid: sorter.refId,
          poz: sorter.prz,
          name: sorter.name,
          confirmedAt: sorter.updatedAt || sorter.createdAt || new Date().toISOString(),
          confirmedBy: 'legacy_assignment_migration',
          source: 'legacy_assignment_migration',
        });
      } catch (error) {
        logEvent('warn', 'assignment_sorter_mapping_migration_skipped', {
          rfidMasked: maskRfid(sorter.refId),
          message: error.message,
        });
      }
    }
  }
  const legacyByRfid = new Map(state.sorters.map(sorter => [sorter.refId, sorter]));
  state.sorters = historyStore.readSorterMappings().map(mapping => normalizeAssignmentSorter({
    ...(legacyByRfid.get(mapping.rfid) || {}),
    rfid: mapping.rfid,
    poz: mapping.poz,
    name: mapping.name || legacyByRfid.get(mapping.rfid)?.name || '',
    createdAt: mapping.createdAt,
    updatedAt: mapping.updatedAt,
  })).filter(Boolean);
  flushAssignmentLifecycleOutbox(state);
  return state;
}

function writeAssignmentState(state) {
  const next = normalizeAssignmentState({
    ...state,
    updatedAt: new Date().toISOString(),
  });
  writeData('assignment', next);
  flushAssignmentLifecycleOutbox(next);
  return next;
}

const committedAssignmentLifecycleEventIds = new Set();

function flushAssignmentLifecycleOutbox(state) {
  const records = (Array.isArray(state?.events) ? state.events : [])
    .filter(event => event?.quadrantLifecycle?.eventId && event.quadrantLifecycleCommitted !== true);
  let metadataChanged = false;
  const pendingRecords = [];
  for (const record of records) {
    if (committedAssignmentLifecycleEventIds.has(record.quadrantLifecycle.eventId)) {
      record.quadrantLifecycleCommitted = true;
      metadataChanged = true;
    } else {
      pendingRecords.push(record);
    }
  }
  if (!pendingRecords.length) {
    if (metadataChanged) {
      try {
        writeData('assignment', state);
      } catch (error) {
        logEvent('error', 'assignment_lifecycle_commit_marker_write_failed', { message: error.message });
      }
    }
    return;
  }
  const pending = pendingRecords.map(record => record.quadrantLifecycle);
  try {
    for (let index = 0; index < pending.length; index += 1000) {
      historyStore.appendQuadrantEvents(pending.slice(index, index + 1000));
    }
    pendingRecords.forEach(record => {
      committedAssignmentLifecycleEventIds.add(record.quadrantLifecycle.eventId);
      record.quadrantLifecycleCommitted = true;
    });
    writeData('assignment', state);
  } catch (error) {
    logEvent('error', 'assignment_lifecycle_outbox_flush_failed', {
      count: pending.length,
      message: error.message,
    });
  }
}

function appendAssignmentEvent(state, event, details = {}) {
  state.events = Array.isArray(state.events) ? state.events : [];
  const record = {
    id: makeDataId('assign_event'),
    timestamp: new Date().toISOString(),
    event,
    ...details,
  };
  state.events.push(record);
  const eventTypes = {
    assignment_candidate_queued: 'queue_added_manual',
    assignment_dashboard_handoff_queued: 'queue_added_manual',
    assignment_queue_enqueue: 'queue_added_manual',
    assignment_queue_dequeue: 'queue_removed_manual',
    assignment_queue_up: 'queue_moved_manual',
    assignment_queue_down: 'queue_moved_manual',
    assignment_queue_move: 'queue_moved_manual',
    assignment_order_issued: 'issued_to_sorter',
    assignment_order_released: 'assignment_released',
    assignment_returned_to_queue: 'assignment_released',
    assignment_order_completed: 'assignment_completed_manual',
    assignment_sorting_started_confirmed: 'sorting_started_confirmed',
  };
  const lifecycleType = eventTypes[event];
  if (lifecycleType && /^QU[A-Z0-9-]{4,61}$/.test(normalizeUpper(details.qu || ''))) {
    record.quadrantLifecycle = makeServerQuadrantEvent(lifecycleType, details, {
      source: 'assignment',
      sourceKey: details.orderId || record.id,
      observedAt: record.timestamp,
      timePrecision: 'manual',
      pk: details.pc,
      ptl: details.actualPtl || details.ptl || details.recommendedPtl,
      rfid: details.refId || details.completedByRefId || details.releasedByRefId,
      poz: details.prz || details.sorterPrz,
      payload: {
        queuePosition: details.queuePosition ?? null,
        estimateMinutes: details.estimateMinutes ?? null,
        homePtl: details.homePtl || null,
        recommendedPtl: details.recommendedPtl || null,
        actualPtl: details.actualPtl || details.ptl || null,
      },
    });
  }
  state.events = trimAssignmentEvents(state.events);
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
    && !order.assignedToPrz
    && !order.completedAt;
}

function isProtectedAssignmentWorkflowOrder(order) {
  const status = normalizeString(order?.status).toLowerCase();
  return ['queued', 'assigned', 'completed'].includes(status) || Boolean(order?.completedAt);
}

function reconcileAssignmentOrdersFromDashboard(dashboard, checkedPtlList, now, refreshRunId = null) {
  const checkedPtls = new Set(checkedPtlList);
  const nowMs = new Date(now).getTime();
  const state = readAssignmentState();
  const completed = [];
  const freshActiveByQu = new Map();

  for (const ptl of checkedPtls) {
    const data = dashboard?.[ptl];
    if (!isFreshCheckedDashboardRecord(ptl, data, checkedPtls, nowMs)) continue;
    if (!['active', 'idle'].includes(normalizeString(data.status).toLowerCase())) continue;
    const qu = normalizeUpper(data.qu);
    if (!qu) continue;
    const entries = freshActiveByQu.get(qu) || [];
    entries.push({ ptl, data });
    freshActiveByQu.set(qu, entries);
  }

  for (const order of state.orders) {
    const previousStatus = normalizeString(order.status).toLowerCase();
    if (!['queued', 'assigned'].includes(previousStatus) || order.completedAt) continue;
    const qu = normalizeUpper(order.qu);
    const poz = normalizePozLogin(order.assignedToPrz);
    const trackingStartedAt = previousStatus === 'assigned'
      ? order.assignedAt
      : (order.queuedAt || order.updatedAt || order.createdAt);
    const trackingStartedAtMs = new Date(trackingStartedAt || '').getTime();
    if (!qu || !Number.isFinite(trackingStartedAtMs)) continue;

    const requiredPtl = order.source === 'dashboard-handoff'
      ? normalizePtlName(order.handoffPtl || order.ptl || '')
      : '';
    if (requiredPtl && previousStatus === 'queued') continue;
    const proofs = [];
    const candidates = freshActiveByQu.get(qu) || [];
    for (const candidate of candidates) {
      const { ptl, data } = candidate;
      if (requiredPtl && ptl !== requiredPtl) continue;

      const fetchedAtMs = new Date(data.fetchedAt || '').getTime();
      if (fetchedAtMs <= trackingStartedAtMs) continue;

      if (requiredPtl) {
        const baselineFetchedAtMs = new Date(order.handoffBaselineFetchedAt || '').getTime();
        if (Number.isFinite(baselineFetchedAtMs) && fetchedAtMs <= baselineFetchedAtMs) continue;
        const users = normalizeStringArray(data.users);
        const baselineUsers = normalizeStringArray(order.handoffBaselineUsers);
        const newPozObserved = Boolean(poz) && users.includes(poz) && !baselineUsers.includes(poz);
        const baselineActivityMs = new Date(order.handoffBaselineActivity || '').getTime();
        const currentActivityMs = new Date(data.lastActivity || '').getTime();
        const activityAdvanced = Number.isFinite(currentActivityMs)
          && currentActivityMs > trackingStartedAtMs
          && (!Number.isFinite(baselineActivityMs) || currentActivityMs > baselineActivityMs);
        if (!activityAdvanced && !newPozObserved) continue;
      }
      proofs.push({ ptl, data });
    }
    if (!requiredPtl && proofs.length > 1) {
      logEvent('warn', 'assignment_sorting_started_ambiguous', {
        orderId: order.id,
        qu,
        poz: poz || null,
        ptls: proofs.map(item => item.ptl),
      });
      continue;
    }
    const proof = proofs[0] || null;
    if (!proof) continue;

    const observedAt = proof.data.fetchedAt || now;
    order.status = 'completed';
    order.queuePosition = null;
    order.queuedAt = null;
    order.actualPtl = proof.ptl;
    order.locationStage = 'ptl';
    order.sortingStartedAt = observedAt;
    order.sortingStartedPtl = proof.ptl;
    order.completionReason = previousStatus === 'queued'
      ? 'sorting_started_unissued'
      : 'sorting_started';
    order.completedAt = now;
    order.updatedAt = now;
    appendAssignmentEvent(state, 'assignment_sorting_started_confirmed', {
      orderId: order.id,
      sourceKey: order.sourceKey,
      qu: order.qu,
      pc: order.pc,
      ptl: proof.ptl,
      actualPtl: proof.ptl,
      prz: poz || null,
      previousStatus,
      completionReason: order.completionReason,
      sortingStartedAt: observedAt,
      refreshRunId,
    });
    completed.push(order);
  }

  if (!completed.length) return { assignment: state, completed };
  normalizeAssignmentQueuePositions(state.orders);
  const assignment = writeAssignmentState(state);
  for (const order of completed) {
    logEvent('info', 'assignment_sorting_started_confirmed', {
      orderId: order.id,
      qu: order.qu,
      ptl: order.sortingStartedPtl,
      poz: order.assignedToPrz || null,
      completionReason: order.completionReason,
      sortingStartedAt: order.sortingStartedAt,
    });
  }
  return { assignment, completed };
}

function isAssignmentOrderQueueable(order) {
  if (!order || order.assignedToRefId || order.completedAt) return false;
  return Boolean(order.readyForQueue) || ['ready', 'parked', 'waiting'].includes(String(order.status || '').toLowerCase());
}

function getLiveParkingCandidate(sourceKey) {
  return readRuntimeParking().current.find(record => record.sourceKey === sourceKey) || null;
}

const ASSIGNMENT_LIVE_CANDIDATE_FIELDS = Object.freeze([
  'sourceKey',
  'qu',
  'pc',
  'msd',
  'qty',
  'containersReady',
  'containersTotal',
  'parkedContainers',
  'containersInTransit',
  'containersInTransitIds',
  'containersInTransitEntries',
  'containersInWay',
  'containersInWayIds',
  'pickedItems',
  'skuInParkedContainers',
  'totalSku',
  'parkingPhase',
  'packingDateStatus',
  'consumable',
  'approximateQty',
  'isPtToSort',
  'readyForQueue',
  'sourceParkingId',
  'sourceUpdatedAt',
  'sourceObservedAt',
  'sourceSnapshotId',
  'sourceStateHash',
  'sourceCenterCode',
  'sourceBrandName',
]);
const ASSIGNMENT_VOLATILE_CANDIDATE_FIELDS = new Set([
  'sourceObservedAt',
  'sourceSnapshotId',
]);

function assignmentCandidateBusinessSnapshot(order) {
  return JSON.stringify({
    fields: ASSIGNMENT_LIVE_CANDIDATE_FIELDS
      .filter(field => !ASSIGNMENT_VOLATILE_CANDIDATE_FIELDS.has(field))
      .map(field => order[field]),
    sourceActive: order.sourceActive !== false,
    liveCandidatePresent: order.liveCandidatePresent == null ? null : Boolean(order.liveCandidatePresent),
  });
}

function syncAssignmentOrdersFromParking(records, observedAt) {
  const state = readAssignmentState();
  const candidates = Array.isArray(records) ? records : [];
  const bySourceKey = new Map(candidates.map(candidate => [candidate.sourceKey, candidate]).filter(([key]) => key));
  const byQu = new Map(candidates.map(candidate => [normalizeUpper(candidate.qu), candidate]).filter(([qu]) => qu));
  let changed = false;
  let updated = 0;
  let missing = 0;

  for (const order of state.orders) {
    if (order.completedAt || !['queued', 'assigned'].includes(normalizeString(order.status).toLowerCase())) continue;
    if (order.source === 'dashboard-handoff') continue;
    const candidate = bySourceKey.get(order.sourceKey) || byQu.get(normalizeUpper(order.qu)) || null;
    if (!candidate) {
      if (order.source === 'fsk-live' || String(order.sourceKey || '').startsWith('fsk:')) {
        const presenceChanged = order.liveCandidatePresent !== false;
        order.liveCandidatePresent = false;
        order.lastCandidateSyncAt = observedAt;
        if (presenceChanged) {
          order.updatedAt = observedAt;
          changed = true;
          missing++;
        }
      }
      continue;
    }

    const before = assignmentCandidateBusinessSnapshot(order);
    for (const field of ASSIGNMENT_LIVE_CANDIDATE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(candidate, field)) {
        order[field] = Array.isArray(candidate[field])
          ? structuredClone(candidate[field])
          : candidate[field];
      }
    }
    order.sourceActive = candidate.sourceActive !== false;
    order.liveCandidatePresent = true;
    order.lastCandidateSyncAt = observedAt;
    const after = assignmentCandidateBusinessSnapshot(order);
    if (before !== after) {
      order.updatedAt = observedAt;
      changed = true;
      updated++;
    }
  }

  if (!changed) return { assignment: state, changed: false, updated, missing };
  const assignment = writeAssignmentState(state);
  logEvent('info', 'assignment_live_candidates_synced', {
    observedAt,
    candidateCount: candidates.length,
    updated,
    missing,
  });
  return { assignment, changed: true, updated, missing };
}

function getLiveParkingCandidateError(candidate, expected = null) {
  if (!candidate) return 'candidate_not_found';
  if (expected?.sourceCenterCode && candidate.sourceCenterCode !== expected.sourceCenterCode) return 'candidate_changed';
  if (expected?.sourceBrandName && candidate.sourceBrandName !== expected.sourceBrandName) return 'candidate_changed';
  if (expected?.sourceStateHash && candidate.sourceStateHash !== expected.sourceStateHash) return 'candidate_changed';
  if (!candidate.sourceActive || !candidate.readyForQueue || candidate.status !== 'ready') return 'candidate_not_ready';
  const observedAt = new Date(candidate.observedAt || candidate.sourceObservedAt || '').getTime();
  if (!Number.isFinite(observedAt) || Date.now() - observedAt > PARKING_CANDIDATE_MAX_AGE_MS) return 'candidate_stale';
  return null;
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
    { refId: '000000001001', prz: 'POZ1001', name: 'Demo sorter 1', createdAt: now, updatedAt: now },
    { refId: '000000001002', prz: 'POZ1002', name: 'Demo sorter 2', createdAt: now, updatedAt: now },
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
    options.dashboard ?? readRuntimeDashboard(),
    options.assignment ?? { orders: readRuntimeParking().current },
    options.now,
  );
  const lifecycleEvents = Array.isArray(options.events) ? options.events.slice() : [];
  for (const transition of result.transitions) {
    const entry = result.entries.find(item => item.id === transition.id) || transition;
    lifecycleEvents.push(makeServerQuadrantEvent('blocked_ready_for_resort', entry, {
      source: 'blocked',
      observedAt: options.now || new Date().toISOString(),
      timePrecision: 'observed',
      payload: {
        trackingSource: transition.source || null,
        sourcePtl: transition.sourcePtl || null,
      },
    }));
    logEvent('info', 'blocked_ready_for_resort', {
      source: options.source || null,
      id: transition.id,
      ptl: transition.ptl,
      qu: transition.qu,
      trackingSource: transition.source,
      sourcePtl: transition.sourcePtl,
    });
  }
  if (options.forceWrite || normalizationChanged || result.changed || lifecycleEvents.length) {
    historyStore.replaceBlockedEntries(result.entries, lifecycleEvents);
  }
  return { ...result, lifecycleEvents };
}

function makeBlockedDiffEvents(beforeEntries, afterEntries, observedAt) {
  const before = new Map((beforeEntries || []).map(entry => [entry.id, entry]));
  const after = new Map((afterEntries || []).map(entry => [entry.id, entry]));
  const events = [];
  for (const [id, entry] of after) {
    const previous = before.get(id);
    if (!previous) {
      events.push(makeServerQuadrantEvent('blocked_added', entry, {
        source: 'blocked', observedAt, timePrecision: 'manual',
        payload: { reason: entry.reason || null, missingQty: entry.missingQty ?? null },
      }));
    } else if (JSON.stringify(previous) !== JSON.stringify(entry)) {
      events.push(makeServerQuadrantEvent('blocked_updated', entry, {
        source: 'blocked', observedAt, timePrecision: 'manual',
        payload: { reason: entry.reason || null, missingQty: entry.missingQty ?? null },
      }));
    }
  }
  for (const [id, entry] of before) {
    if (after.has(id)) continue;
    events.push(makeServerQuadrantEvent('blocked_closed_manual', entry, {
      source: 'blocked', observedAt, timePrecision: 'manual',
      payload: { reason: entry.reason || null },
    }));
  }
  return events;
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
function mergeBlockedClientState(incoming, existingEntries) {
  const existingById = new Map((existingEntries || []).map(entry => [String(entry.id || ''), normalizeBlockedEntry(entry)]));
  return (Array.isArray(incoming) ? incoming : []).map(rawEntry => {
    const normalized = normalizeBlockedEntry({
      ...rawEntry,
      readyForResort: false,
      readyAt: null,
      trackingStatus: null,
      containerTracking: null,
      lastContainerCheckAt: null,
    });
    const previous = existingById.get(normalized.id);
    const sameTrackedQuadrant = previous
      && previous.qu === normalized.qu
      && previous.reason === 'container_not_parked'
      && normalized.reason === 'container_not_parked';
    if (!sameTrackedQuadrant) return normalized;
    return {
      ...normalized,
      readyForResort: previous.readyForResort,
      readyAt: previous.readyAt,
      trackingStatus: previous.trackingStatus,
      containerTracking: previous.containerTracking,
      lastContainerCheckAt: previous.lastContainerCheckAt,
    };
  });
}

app.get('/api/blocked', (req, res) => {
  res.json(historyStore.readBlockedEntries());
});

app.put('/api/blocked', requireArrayBody, (req, res) => {
  const before = historyStore.readBlockedEntries();
  const sanitized = mergeBlockedClientState(req.body, before);
  const observedAt = new Date().toISOString();
  const events = makeBlockedDiffEvents(before, sanitized, observedAt);
  const result = persistReconciledBlocked(sanitized, { forceWrite: true, source: 'blocked_put', events, now: observedAt });
  res.json({ ok: true, blocked: result.entries, readyTransitions: result.transitions.length });
});

app.post('/api/blocked', requireObjectBody, (req, res) => {
  const blocked = historyStore.readBlockedEntries();
  const [entry] = mergeBlockedClientState([{ ...req.body, id: req.body.id || makeDataId('blocked') }], blocked);
  blocked.push(entry);
  const observedAt = new Date().toISOString();
  const event = makeServerQuadrantEvent('blocked_added', entry, {
    source: 'blocked', observedAt, timePrecision: 'manual',
    payload: { reason: entry.reason || null, missingQty: entry.missingQty ?? null },
  });
  const result = persistReconciledBlocked(blocked, { forceWrite: true, source: 'blocked_post', events: [event], now: observedAt });
  const added = result.entries[result.entries.length - 1];
  logEvent('info', 'blocked_add', { ptl: added?.ptl, qu: added?.qu, reason: added?.reason });
  res.json({ ok: true, count: result.entries.length, blocked: result.entries, entry: added });
});

app.delete('/api/blocked/:id', (req, res) => {
  let blocked = historyStore.readBlockedEntries();
  const removed = blocked.find(e => e.id === req.params.id);
  blocked = blocked.filter(e => e.id !== req.params.id);
  const events = removed ? [makeServerQuadrantEvent('blocked_closed_manual', removed, {
    source: 'blocked', timePrecision: 'manual', payload: { reason: removed.reason || null },
  })] : [];
  historyStore.replaceBlockedEntries(blocked, events);
  logEvent('info', 'blocked_delete', { id: req.params.id, ptl: removed?.ptl, qu: removed?.qu });
  res.json({ ok: true, count: blocked.length });
});

app.delete('/api/blocked', (req, res) => {
  const blocked = historyStore.readBlockedEntries();
  const observedAt = new Date().toISOString();
  historyStore.replaceBlockedEntries([], blocked.map(entry => makeServerQuadrantEvent('blocked_closed_manual', entry, {
    source: 'blocked', observedAt, timePrecision: 'manual', payload: { reason: 'clear_all' },
  })));
  logEvent('warn', 'blocked_clear_all');
  res.json({ ok: true });
});

// ============================================
// API Routes — Dashboard Data
// ============================================
app.get('/api/dashboard', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-QuLISTA-Runtime-Id', RUNTIME_ID);
  res.json(readRuntimeDashboard());
});

app.get('/api/dashboard/state', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ runtimeId: RUNTIME_ID, current: readRuntimeDashboard(), meta: runtimeDashboardMeta });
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
  const blockedResult = persistReconciledBlocked(historyStore.readBlockedEntries(), {
    dashboard: req.body,
    source: 'dashboard_put',
  });
  replaceRuntimeDashboard(req.body, { lastSuccessfulAt: new Date().toISOString(), refreshRunId: 'direct_put' });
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
  const previousDashboard = readRuntimeDashboard();
  const ptlEvents = derivePtlLifecycleEvents(previousDashboard, dashboard, {
    runtimeId: RUNTIME_ID,
    observedAt: now,
    checkedPtls: normalizedCheckedPtls,
    baseline: !runtimeDashboardMeta.lastSuccessfulAt,
  });
  const createdRunnerTasks = createRunnerTasksFromDashboardTransitions(
    previousDashboard,
    dashboard,
    normalizedCheckedPtls,
    refreshRunId,
    now,
  );
  const assignmentResult = reconcileAssignmentOrdersFromDashboard(
    dashboard,
    normalizedCheckedPtls,
    now,
    refreshRunId,
  );
  const blockedResult = reconcileBlockedEntries(
    historyStore.readBlockedEntries(),
    dashboard,
    { orders: readRuntimeParking().current },
    now,
  );
  const closureResult = closeDisappearedBlockedEntries(
    blockedResult.entries,
    dashboard,
    normalizedCheckedPtls,
    now,
  );
  const closedHistory = closureResult.closed.map(closure => (
    makeAutoClosedBlockedHistory(closure, refreshRunId, now)
  ));

  const blockedEvents = blockedResult.transitions.map(transition => {
    const entry = blockedResult.entries.find(item => item.id === transition.id) || transition;
    return makeServerQuadrantEvent('blocked_ready_for_resort', entry, {
      source: 'blocked', observedAt: now, timePrecision: 'observed',
      payload: { trackingSource: transition.source || null, sourcePtl: transition.sourcePtl || null },
    });
  });
  blockedEvents.push(...closureResult.closed.map(closure => makeServerQuadrantEvent('blocked_closed_auto', closure.entry, {
    source: 'blocked', observedAt: now, timePrecision: 'observed',
    ptl: closure.checkedPtl,
    payload: {
      closureReason: closure.reason,
      checkedPtl: closure.checkedPtl,
      observedStatus: closure.observedStatus,
      observedQu: closure.observedQu,
    },
  })));
  historyStore.replaceBlockedEntries(closureResult.entries, [...ptlEvents, ...blockedEvents]);
  replaceRuntimeDashboard(dashboard, { lastSuccessfulAt: now, refreshRunId });

  if (closureResult.changed) {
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
    createdRunnerTasks,
    sortingStarted: assignmentResult.completed.map(order => ({
      orderId: order.id,
      qu: order.qu,
      ptl: order.sortingStartedPtl,
      poz: order.assignedToPrz,
      sortingStartedAt: order.sortingStartedAt,
    })),
    assignment: assignmentResult.completed.length ? assignmentResult.assignment : undefined,
  });
});

// ============================================
// API Routes — Runner Tasks (ready PTL for NPK)
// ============================================
app.get('/api/runner-tasks', (req, res) => {
  const status = String(req.query.status || 'all').toLowerCase();
  const limit = parseLimit(req.query.limit, 1000, 5000);
  let tasks = operationalRunnerTasks(readRunnerTaskStorage());
  if (status !== 'all') {
    tasks = tasks.filter(task => String(task.status || 'open').toLowerCase() === status);
  }
  sortNewestFirst(tasks);
  res.json(tasks.slice(0, limit));
});

app.put('/api/runner-tasks', requireArrayBody, (req, res) => {
  const existing = readRunnerTaskStorage();
  const incoming = Array.isArray(req.body) ? req.body : [];
  const byKey = new Map();
  existing.forEach(task => {
    byKey.set(task.sourceKey || task.id || makeDataId('runner'), task);
  });
  incoming.forEach(task => {
    const key = task.sourceKey || task.id || makeDataId('runner');
    const current = byKey.get(key) || null;
    if (isCompletedRunnerTask(current) && !isCompletedRunnerTask(task)) return;
    byKey.set(key, { ...(current || {}), ...task, id: task.id || current?.id || makeDataId('runner') });
  });
  const tasks = compactRunnerTaskStorage(Array.from(byKey.values()));
  writeData('runnerTasks', tasks);
  const count = activeRunnerTaskCount(tasks);
  logEvent('info', 'runner_tasks_merge', { incoming: incoming.length, count, requestId: req.requestId || null });
  res.json({ ok: true, count });
});

app.post('/api/runner-tasks', requireObjectBody, (req, res) => {
  const tasks = readRunnerTaskStorage();
  const incoming = req.body || {};
  if (isCompletedRunnerTask(incoming)) {
    return res.status(400).json({ ok: false, error: 'Completed runner tasks belong in history' });
  }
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
    return res.json({
      ok: true,
      created: false,
      task: publicRunnerTask(existing),
      count: activeRunnerTaskCount(tasks),
    });
  }

  const task = {
    ...incoming,
    id: incoming.id || makeDataId('runner'),
    sourceKey,
    status: incoming.status || 'open',
    createdAt: incoming.createdAt || new Date().toISOString(),
  };
  tasks.unshift(task);
  const storedTasks = compactRunnerTaskStorage(tasks);
  writeData('runnerTasks', storedTasks);
  appendData('history_sessions', makeSessionHistoryFromTask(task, 'ready_for_runner'), 50000);
  logEvent('info', 'runner_task_created', {
    requestId: req.requestId || null,
    id: task.id,
    ptl: task.ptl,
    qu: task.qu,
    msd: task.msd,
    sourceKey,
  });
  res.json({ ok: true, created: true, task, count: activeRunnerTaskCount(storedTasks) });
});

app.patch('/api/runner-tasks/:id/complete', (req, res) => {
  const tasks = readRunnerTaskStorage();
  const taskIndex = tasks.findIndex(item => item.id === req.params.id);
  const task = taskIndex >= 0 ? tasks[taskIndex] : null;
  if (!task) return res.status(404).json({ ok: false, error: 'Runner task not found' });

  if (isCompletedRunnerTask(task)) {
    if (isPendingRunnerCompletion(task)) {
      appendRunnerCompletionHistory(task);
      compactRunnerCompletionAfterResponse(res, task.id);
      logEvent('info', 'runner_task_completion_history_retried', {
        requestId: req.requestId || null,
        id: task.id,
      });
    }
    logEvent('info', 'runner_task_complete_duplicate_ignored', {
      requestId: req.requestId || null,
      id: task.id,
      ptl: task.ptl,
      qu: task.qu,
      completedBy: task.completedBy,
    });
    return res.json({
      ok: true,
      duplicate: true,
      removed: true,
      task: publicRunnerTask(task),
      count: activeRunnerTaskCount(tasks),
    });
  }

  const completedTask = {
    ...task,
    status: 'completed',
    completedAt: req.body?.completedAt || new Date().toISOString(),
    completedBy: req.body?.completedBy || null,
    completedNote: req.body?.note || null,
  };
  delete completedTask.issueAt;
  delete completedTask.issueBy;
  delete completedTask.issueReason;
  const pendingCompletion = makePendingRunnerCompletion(completedTask);
  tasks[taskIndex] = pendingCompletion;
  const storedTasks = compactRunnerTaskStorage(tasks);
  writeData('runnerTasks', storedTasks);
  appendRunnerCompletionHistory(pendingCompletion);
  compactRunnerCompletionAfterResponse(res, completedTask.id);
  logEvent('info', 'runner_task_completed', {
    requestId: req.requestId || null,
    id: completedTask.id,
    ptl: completedTask.ptl,
    qu: completedTask.qu,
    completedBy: completedTask.completedBy,
  });
  res.json({
    ok: true,
    removed: true,
    task: completedTask,
    count: activeRunnerTaskCount(storedTasks),
  });
});

app.patch('/api/runner-tasks/:id/issue', (req, res) => {
  const tasks = readRunnerTaskStorage();
  const task = tasks.find(item => item.id === req.params.id);
  if (!task) return res.status(404).json({ ok: false, error: 'Runner task not found' });
  if (isCompletedRunnerTask(task)) {
    return res.status(409).json({ ok: false, error: 'Runner task is already completed' });
  }

  task.status = 'issue';
  task.issueAt = req.body?.issueAt || new Date().toISOString();
  task.issueBy = req.body?.issueBy || null;
  task.issueReason = req.body?.issueReason || req.body?.reason || null;
  const storedTasks = compactRunnerTaskStorage(tasks);
  writeData('runnerTasks', storedTasks);
  appendData('history_sessions', makeSessionHistoryFromTask(task, 'runner_issue'), 50000);
  logEvent('warn', 'runner_task_issue', {
    requestId: req.requestId || null,
    id: task.id,
    ptl: task.ptl,
    qu: task.qu,
    issueBy: task.issueBy,
    issueReason: task.issueReason,
  });
  res.json({ ok: true, task, count: activeRunnerTaskCount(storedTasks) });
});

app.patch('/api/runner-tasks/:id/reopen', (req, res) => {
  const tasks = readRunnerTaskStorage();
  const task = tasks.find(item => item.id === req.params.id);
  if (!task) return res.status(404).json({ ok: false, error: 'Runner task not found' });
  if (isCompletedRunnerTask(task)) {
    return res.status(409).json({ ok: false, error: 'Completed runner tasks are kept in history' });
  }

  task.status = 'open';
  task.reopenedAt = req.body?.reopenedAt || new Date().toISOString();
  task.reopenedBy = req.body?.reopenedBy || null;
  delete task.completedAt;
  delete task.completedBy;
  delete task.completedNote;
  delete task.issueAt;
  delete task.issueBy;
  delete task.issueReason;
  const storedTasks = compactRunnerTaskStorage(tasks);
  writeData('runnerTasks', storedTasks);
  appendData('history_sessions', makeSessionHistoryFromTask(task, 'runner_reopened'), 50000);
  logEvent('warn', 'runner_task_reopened', {
    requestId: req.requestId || null,
    id: task.id,
    ptl: task.ptl,
    qu: task.qu,
    reopenedBy: task.reopenedBy,
  });
  res.json({ ok: true, task, count: activeRunnerTaskCount(storedTasks) });
});

// ============================================
// API Routes — Assignment test desk
// ============================================
app.get('/api/assignment', (req, res) => {
  res.json(readAssignmentState());
});

app.put('/api/assignment', requireObjectBody, (req, res) => {
  const current = readAssignmentState();
  if (current.orders.some(isProtectedAssignmentWorkflowOrder)) {
    return res.status(409).json({
      ok: false,
      error: 'Active assignment workflow cannot be replaced; use queue, return, and PTL confirmation actions',
    });
  }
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
    blockedReadyTransitions: 0,
  });
});

app.post('/api/assignment/demo', (req, res) => {
  const state = readAssignmentState();
  const replace = req.body?.replace !== false;
  if (replace && state.orders.some(isProtectedAssignmentWorkflowOrder)) {
    return res.status(409).json({
      ok: false,
      error: 'Demo data cannot replace an active assignment workflow',
    });
  }
  const demoOrders = makeAssignmentDemoOrders();
  const demoSorters = state.sorters.length === 0 ? makeAssignmentDemoSorters() : [];
  if (demoSorters.length) {
    demoSorters.forEach(sorter => historyStore.confirmSorterMapping({
      rfid: sorter.refId,
      poz: sorter.prz,
      name: sorter.name,
      confirmedAt: sorter.updatedAt,
      confirmedBy: 'demo_seed',
      source: 'demo_seed',
    }));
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
  if (!TEST_ASSIGNMENT_RESET_ENABLED) {
    logEvent('warn', 'assignment_reset_rejected', {
      requestId: req.requestId || null,
    });
    return res.status(405).json({
      ok: false,
      error: 'Assignment reset is disabled; queued and issued quadrants leave only after PTL confirmation',
    });
  }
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
    return res.status(400).json({ ok: false, error: 'RFID is required' });
  }
  if (!incoming.prz) {
    return res.status(400).json({ ok: false, error: 'POZ login is required' });
  }
  try {
    historyStore.confirmSorterMapping({
      rfid: incoming.refId,
      poz: incoming.prz,
      name: incoming.name,
      confirmedAt: new Date().toISOString(),
      confirmedBy: req.body.confirmedBy || 'dispatcher',
      source: 'assignment_registration',
    });
  } catch (error) {
    if (/mapping conflict/i.test(error.message)) {
      return res.status(409).json({ ok: false, error: 'sorter_mapping_conflict' });
    }
    throw error;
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
    rfidMasked: maskRfid(sorter.refId),
  });
  res.json({ ok: true, sorter, assignment: saved });
});

app.get('/api/sorters/mappings', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, mappings: historyStore.readSorterMappings() });
});

app.post('/api/sorters/mappings', requireObjectBody, (req, res) => {
  try {
    const result = historyStore.confirmSorterMapping({
      rfid: req.body.rfid,
      poz: req.body.poz,
      name: req.body.name,
      confirmedAt: new Date().toISOString(),
      confirmedBy: req.body.confirmedBy || 'dispatcher',
      source: req.body.source || 'manual_confirmation',
    });
    return res.status(result.created ? 201 : 200).json({ ok: true, ...result });
  } catch (error) {
    const status = /mapping conflict/i.test(error.message) ? 409 : 400;
    return res.status(status).json({ ok: false, error: status === 409 ? 'sorter_mapping_conflict' : error.message });
  }
});

app.post('/api/operational-backup/import', requireObjectBody, (req, res) => {
  try {
    const result = historyStore.importOperationalBackup({
      quadrantEvents: req.body.quadrant_events,
      sorterMappings: req.body.sorter_mappings,
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    const status = /mapping conflict/i.test(error.message) ? 409 : 400;
    return res.status(status).json({
      ok: false,
      error: status === 409 ? 'sorter_mapping_conflict' : error.message,
    });
  }
});

app.post('/api/assignment/candidates/:sourceKey/queue', (req, res) => {
  const sourceKey = String(req.params.sourceKey || '').trim();
  if (!/^fsk:PK\d{3}:QU[A-Z0-9_-]{1,32}$/.test(sourceKey)) {
    return res.status(400).json({ ok: false, error: 'Invalid parking candidate key' });
  }
  const candidate = getLiveParkingCandidate(sourceKey);
  if (!candidate) {
    return res.status(409).json({ ok: false, error: 'candidate_not_found' });
  }

  const state = readAssignmentState();
  const existingIndex = state.orders.findIndex(order =>
    order.sourceKey === sourceKey || (candidate.qu && order.qu === candidate.qu && !order.completedAt)
  );
  if (existingIndex >= 0) {
    const existing = state.orders[existingIndex];
    if (existing.status === 'queued') {
      return res.json({ ok: true, created: false, order: existing, assignment: state });
    }
    if (existing.status === 'assigned') {
      return res.status(409).json({ ok: false, error: 'candidate_already_active' });
    }
    if (existing.completedAt) {
      return res.status(409).json({ ok: false, error: 'candidate_already_completed' });
    }
    state.orders.splice(existingIndex, 1);
  }

  const now = new Date().toISOString();
  const order = normalizeAssignmentOrder({
    ...candidate,
    id: makeDataId('assign_order'),
    source: 'fsk-live',
    status: 'queued',
    queuePosition: nextAssignmentQueuePosition(state),
    queuedAt: now,
    sourceObservedAt: candidate.observedAt,
    sourceSnapshotId: candidate.sourceSnapshotId,
    sourceStateHash: candidate.sourceStateHash,
    sourceCenterCode: candidate.sourceCenterCode,
    sourceBrandName: candidate.sourceBrandName,
    sourceActive: true,
    readyForQueue: Boolean(candidate.readyForQueue),
    createdAt: now,
    updatedAt: now,
  });
  state.orders.push(order);
  normalizeAssignmentQueuePositions(state.orders);
  appendAssignmentEvent(state, 'assignment_candidate_queued', {
    orderId: order.id,
    sourceKey: order.sourceKey,
    qu: order.qu,
    pc: order.pc,
    queuePosition: order.queuePosition,
    snapshotId: order.sourceSnapshotId,
  });
  const saved = writeAssignmentState(state);
  logEvent('info', 'assignment_candidate_queued', {
    requestId: req.requestId || null,
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    queuePosition: order.queuePosition,
  });
  return res.status(201).json({ ok: true, created: true, order, assignment: saved });
});

app.post('/api/assignment/ptl/:ptl/queue', (req, res) => {
  const ptl = normalizePtlName(req.params.ptl);
  if (!/^PTL\d{3}A$/.test(ptl)) {
    return res.status(400).json({ ok: false, error: 'Invalid PTL' });
  }
  const dashboard = readRuntimeDashboard();
  const data = dashboard[ptl];
  const status = normalizeString(data?.status || '').toLowerCase();
  const qu = normalizeUpper(data?.qu || '');
  const fetchedAtMs = new Date(data?.fetchedAt || '').getTime();
  const ageMs = Date.now() - fetchedAtMs;
  if (!data || data.stale || data.error || !['active', 'idle'].includes(status)
    || !/^QU[A-Z0-9-]{4,61}$/.test(qu)
    || !Number.isFinite(fetchedAtMs)
    || ageMs < -2 * 60 * 1000
    || ageMs > ASSIGNMENT_PTL_MAX_AGE_MS) {
    return res.status(409).json({ ok: false, error: 'ptl_not_queueable' });
  }

  const state = readAssignmentState();
  const existing = state.orders.find(order => order.qu === qu && !order.completedAt);
  if (existing) {
    return res.json({ ok: true, created: false, order: existing, assignment: state });
  }

  const now = new Date().toISOString();
  const baselineFetchedAt = data.fetchedAt || now;
  const baselineActivity = data.lastActivity || null;
  const sourceKey = `dashboard:${ptl}:${qu}:${data.firstSeenAt || baselineFetchedAt}`;
  const order = normalizeAssignmentOrder({
    id: makeDataId('assign_order'),
    source: 'dashboard-handoff',
    sourceKey,
    qu,
    ptl,
    handoffPtl: ptl,
    handoffBaselineFetchedAt: baselineFetchedAt,
    handoffBaselineActivity: baselineActivity,
    handoffBaselineUsers: normalizeStringArray(data.users),
    msd: data.msd || null,
    qty: parseNumberOrNull(data.total),
    pickedItems: parseNumberOrNull(data.sorted),
    totalSku: parseNumberOrNull(data.total),
    status: 'queued',
    queuePosition: nextAssignmentQueuePosition(state),
    queuedAt: now,
    readyForQueue: true,
    sourceObservedAt: baselineFetchedAt,
    sourceCenterCode: normalizeUpper(data.sourceCenterCode || ''),
    createdAt: now,
    updatedAt: now,
  });
  state.orders.push(order);
  normalizeAssignmentQueuePositions(state.orders);
  appendAssignmentEvent(state, 'assignment_dashboard_handoff_queued', {
    orderId: order.id,
    sourceKey: order.sourceKey,
    qu: order.qu,
    ptl,
    queuePosition: order.queuePosition,
  });
  const saved = writeAssignmentState(state);
  logEvent('info', 'assignment_dashboard_handoff_queued', {
    requestId: req.requestId || null,
    orderId: order.id,
    qu: order.qu,
    ptl,
    queuePosition: order.queuePosition,
  });
  return res.status(201).json({ ok: true, created: true, order, assignment: saved });
});

app.post('/api/assignment/orders', requireObjectBody, (req, res) => {
  const state = readAssignmentState();
  const order = normalizeAssignmentOrder(req.body || {});
  if (!order.qu && !order.ptl && !order.pc) {
    return res.status(400).json({ ok: false, error: 'qu, ptl or pc is required' });
  }
  if (isProtectedAssignmentWorkflowOrder(order)) {
    return res.status(400).json({
      ok: false,
      error: 'Create an order first, then use the dedicated queue and issue actions',
    });
  }
  const existingIndex = state.orders.findIndex(item =>
    (order.sourceKey && item.sourceKey === order.sourceKey) || item.id === order.id
  );
  order.updatedAt = new Date().toISOString();
  if (existingIndex >= 0) {
    if (isProtectedAssignmentWorkflowOrder(state.orders[existingIndex])) {
      return res.status(409).json({
        ok: false,
        error: 'Active assignment workflow fields are server-managed',
      });
    }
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
    if (order.completedAt) return res.status(409).json({ ok: false, error: 'Quadrant is already completed' });
    if (order.status === 'assigned') {
      return res.status(409).json({ ok: false, error: 'Use return-to-queue for an issued quadrant' });
    }
    if (order.status !== 'queued') {
      order.status = 'queued';
      order.queuedAt = new Date().toISOString();
      order.queuePosition = nextAssignmentQueuePosition(state);
      order.assignedAt = null;
      order.assignedToRefId = null;
      order.assignedToPrz = null;
    }
  } else if (action === 'dequeue') {
    return res.status(409).json({ ok: false, error: 'Queued quadrants leave only after exact PTL confirmation' });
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
  const poz = normalizePozLogin(req.body?.poz || req.body?.pozDigits || '');
  if (!poz) {
    return res.status(400).json({ ok: false, error: 'Four POZ digits are required' });
  }

  const currentOrder = state.orders.find(order => (
    order.status === 'assigned' && !order.completedAt && normalizePozLogin(order.assignedToPrz) === poz
  ));
  if (currentOrder) {
    appendAssignmentEvent(state, 'assignment_current_returned', {
      prz: poz,
      orderId: currentOrder.id,
      qu: currentOrder.qu,
      pc: currentOrder.pc,
      ptl: currentOrder.handoffPtl || currentOrder.ptl,
    });
    const saved = writeAssignmentState(state);
    return res.json({
      ok: true,
      action: 'current',
      poz,
      order: currentOrder,
      assignment: saved,
    });
  }

  const queued = normalizeAssignmentQueuePositions(state.orders);
  const selected = queued[0] || null;
  if (!selected) {
    appendAssignmentEvent(state, 'assignment_no_order', {
      prz: poz,
    });
    const saved = writeAssignmentState(state);
    logEvent('info', 'assignment_no_order', {
      requestId: req.requestId || null,
      poz,
    });
    return res.json({
      ok: true,
      action: 'help',
      poz,
      assignment: saved,
    });
  }

  selected.issuedQueuePosition = selected.queuePosition;
  selected.queuePosition = null;
  selected.queuedAt = null;
  selected.status = 'assigned';
  selected.assignedAt = new Date().toISOString();
  selected.assignedToRefId = null;
  selected.assignedToPrz = poz;
  selected.actualPtl = '';
  selected.locationStage = 'issued';
  selected.updatedAt = selected.assignedAt;
  normalizeAssignmentQueuePositions(state.orders);
  appendAssignmentEvent(state, 'assignment_order_issued', {
    prz: poz,
    orderId: selected.id,
    qu: selected.qu,
    ptl: selected.handoffPtl || selected.ptl,
    pc: selected.pc,
  });
  const saved = writeAssignmentState(state);
  logEvent('info', 'assignment_order_issued', {
    requestId: req.requestId || null,
    poz,
    orderId: selected.id,
    qu: selected.qu,
    ptl: selected.handoffPtl || selected.ptl,
    pc: selected.pc,
  });
  res.json({
    ok: true,
    action: 'assigned',
    poz,
    order: selected,
    assignment: saved,
  });
});

app.patch('/api/assignment/orders/:id/complete', (req, res) => {
  const state = readAssignmentState();
  const order = state.orders.find(item => item.id === req.params.id);
  if (!order) return res.status(404).json({ ok: false, error: 'Assignment order not found' });
  return res.status(409).json({
    ok: false,
    error: 'Assignment completion requires fresh exact QU confirmation from a checked PTL',
  });
});

function returnAssignmentOrderToQueue(req, res) {
  const state = readAssignmentState();
  const order = state.orders.find(item => item.id === req.params.id);
  if (!order) return res.status(404).json({ ok: false, error: 'Assignment order not found' });
  if (order.status !== 'assigned' || order.completedAt) {
    return res.status(409).json({ ok: false, error: 'Only an active issued quadrant can return to queue' });
  }
  const issuedPoz = normalizePozLogin(order.assignedToPrz || '');
  const sourcePtl = order.source === 'dashboard-handoff'
    ? normalizePtlName(order.handoffPtl || order.ptl || '')
    : '';
  order.status = 'queued';
  order.releasedAt = req.body?.releasedAt || new Date().toISOString();
  order.releasedByRefId = null;
  order.assignedAt = null;
  order.assignedToRefId = null;
  order.assignedToPrz = null;
  order.ptl = sourcePtl;
  order.actualPtl = '';
  order.locationStage = sourcePtl ? 'ptl' : 'pk';
  order.queuedAt = order.releasedAt;
  order.queuePosition = nextAssignmentQueuePosition(state);
  order.updatedAt = order.releasedAt;
  normalizeAssignmentQueuePositions(state.orders);
  appendAssignmentEvent(state, 'assignment_returned_to_queue', {
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    ptl: sourcePtl,
    prz: issuedPoz,
    queuePosition: order.queuePosition,
  });
  const saved = writeAssignmentState(state);
  logEvent('warn', 'assignment_returned_to_queue', {
    requestId: req.requestId || null,
    orderId: order.id,
    qu: order.qu,
    pc: order.pc,
    ptl: sourcePtl,
    poz: issuedPoz,
    queuePosition: order.queuePosition,
  });
  res.json({ ok: true, order, assignment: saved });
}

app.patch('/api/assignment/orders/:id/return-to-queue', returnAssignmentOrderToQueue);
app.patch('/api/assignment/orders/:id/release', returnAssignmentOrderToQueue);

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
function requestSisuJson(url, { method = 'POST', headers, body = null, timeoutMs = 15000, maxBytes = MAX_PROXY_RESPONSE_BYTES }) {
  return new Promise((resolve, reject) => {
    const requestBody = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    let settled = false;
    const finishReject = error => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const upstream = https.request(url, {
      method,
      headers: {
        ...headers,
        ...(requestBody ? { 'Content-Length': String(requestBody.length) } : {}),
      },
      timeout: timeoutMs,
    }, upstreamResponse => {
      const statusCode = Number(upstreamResponse.statusCode || 502);
      const contentLength = Number(upstreamResponse.headers['content-length'] || 0);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        upstreamResponse.resume();
        const error = new Error('SISU response too large');
        error.code = 'RESPONSE_TOO_LARGE';
        return finishReject(error);
      }
      const chunks = [];
      let totalBytes = 0;
      upstreamResponse.on('data', chunk => {
        if (settled) return;
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          upstreamResponse.destroy();
          const error = new Error('SISU response too large');
          error.code = 'RESPONSE_TOO_LARGE';
          finishReject(error);
          return;
        }
        chunks.push(chunk);
      });
      upstreamResponse.on('end', () => {
        if (settled) return;
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          const error = new Error('SISU returned invalid JSON');
          error.code = 'INVALID_UPSTREAM_JSON';
          return finishReject(error);
        }
        settled = true;
        resolve({ statusCode, body: parsed });
      });
    });
    upstream.on('error', finishReject);
    upstream.on('timeout', () => {
      const error = new Error('SISU request timed out');
      error.code = 'UPSTREAM_TIMEOUT';
      upstream.destroy(error);
    });
    upstream.end(requestBody || undefined);
  });
}

let runnerRefreshInFlight = false;
app.post('/api/sisu/runner/parkings/refresh', requireObjectBody, async (req, res) => {
  const ffmCenterCode = String(req.body.ffmCenterCode || '').trim().toUpperCase();
  const brandName = String(req.body.brandName || 'ZARA').trim().toUpperCase();
  const authorization = String(req.headers['x-forward-auth'] || '').trim();
  if (!/^[A-Z0-9_-]{1,32}$/.test(ffmCenterCode)) {
    return res.status(400).json({ ok: false, error: 'Invalid FFM center code' });
  }
  if (!/^[A-Z0-9_-]{1,24}$/.test(brandName)) {
    return res.status(400).json({ ok: false, error: 'Invalid brand name' });
  }
  if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) {
    return res.status(400).json({ ok: false, error: 'Valid SISU Bearer token required' });
  }
  if (runnerRefreshInFlight) {
    return res.status(409).json({ ok: false, error: 'Runner refresh already in progress' });
  }

  runnerRefreshInFlight = true;
  const startedAt = Date.now();
  const observedAt = new Date().toISOString();
  try {
    const collected = await collectCompleteRunnerSnapshot(async ({ page, size }) => {
      if (Date.now() - startedAt > RUNNER_REFRESH_MAX_DURATION_MS) {
        throw new Error('Runner refresh exceeded the time limit');
      }
      const target = new URL(`https://${RUNNER_PARKINGS_HOST}${RUNNER_PARKINGS_PATH}`);
      target.searchParams.set('page', String(page));
      target.searchParams.set('size', String(size));
      const upstream = await requestSisuJson(target, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Authorization': authorization,
          'ffmcentercode': ffmCenterCode,
        },
        body: { brandName, ffmCenterCode },
      });
      logEvent(upstream.statusCode >= 400 ? 'warn' : 'info', 'sisu_runner_page_response', {
        requestId: req.requestId || null,
        page,
        size,
        statusCode: upstream.statusCode,
      });
      if (upstream.statusCode < 200 || upstream.statusCode >= 300) {
        const error = new Error('SISU Runner request failed');
        error.httpStatus = upstream.statusCode;
        throw error;
      }
      return upstream.body;
    }, {
      observedAt,
      pageSize: DEFAULT_RUNNER_PAGE_SIZE,
      verifyStable: false,
    });

    const records = collected.records.map(record => {
      const sourceContext = { sourceCenterCode: ffmCenterCode, sourceBrandName: brandName };
      return {
        ...record,
        ...sourceContext,
        sourceStateHash: makeParkingStateHash(record, sourceContext),
      };
    });
    const identity = JSON.stringify({
      observedAt,
      ffmCenterCode,
      brandName,
      sourceKeys: records.map(record => record.sourceKey).sort(),
      sourceUpdates: records.map(record => record.sourceUpdatedAt || '').sort(),
    });
    const snapshotId = `parking_live_${sha256(identity).slice(0, 32)}`;
    records.forEach(record => {
      record.sourceSnapshotId = snapshotId;
      record.sourceObservedAt = observedAt;
    });
    const snapshot = {
      ...collected,
      records,
      snapshotId,
      source: 'live_runner',
      startedAt: new Date(startedAt).toISOString(),
      filter: { brandName, ffmCenterCode },
    };
    const previousParking = readRuntimeParking();
    const parkingEvents = deriveParkingLifecycleEvents(previousParking.current, records, {
      runtimeId: RUNTIME_ID,
      observedAt: snapshot.observedAt,
      previousObservedAt: previousParking.latestLiveSnapshot?.observedAt || null,
      centerCode: ffmCenterCode,
      baseline: !previousParking.latestLiveSnapshot,
    });
    const blockedResult = reconcileBlockedEntries(
      historyStore.readBlockedEntries(),
      readRuntimeDashboard(),
      { orders: records },
      snapshot.observedAt,
    );
    const blockedEvents = blockedResult.transitions.map(transition => {
      const entry = blockedResult.entries.find(item => item.id === transition.id) || transition;
      return makeServerQuadrantEvent('blocked_ready_for_resort', entry, {
        source: 'blocked', observedAt: snapshot.observedAt, timePrecision: 'observed',
        pk: records.find(record => record.qu === entry.qu)?.pc || '',
        payload: { trackingSource: transition.source || 'fsk', sourcePtl: transition.sourcePtl || null },
      });
    });
    const storedEvents = historyStore.replaceBlockedEntries(blockedResult.entries, [...parkingEvents, ...blockedEvents]);
    const current = records;
    const assignmentSync = syncAssignmentOrdersFromParking(current, snapshot.observedAt);
    runtimeParking = {
      runtimeId: RUNTIME_ID,
      current,
      latestLiveSnapshot: {
        snapshotId: snapshot.snapshotId,
        observedAt: snapshot.observedAt,
        complete: true,
        pageCount: snapshot.pageCount,
        recordCount: current.length,
        filter: snapshot.filter,
        runtimeId: RUNTIME_ID,
      },
    };
    const stats = {
      current: current.length,
      ready: current.filter(record => record.readyForQueue).length,
      events: storedEvents.eventCount,
      snapshots: 0,
      imports: 0,
    };
    logEvent('info', 'sisu_runner_snapshot_complete', {
      requestId: req.requestId || null,
      snapshotId: snapshot.snapshotId,
      pageCount: snapshot.pageCount,
      recordCount: current.length,
      readyCount: current.filter(record => record.readyForQueue).length,
      eventCount: storedEvents.eventCount,
      durationMs: Date.now() - startedAt,
      authorization: describeAuthHeader(authorization),
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      ok: true,
      snapshot: {
        snapshotId: snapshot.snapshotId,
        observedAt: snapshot.observedAt,
        complete: true,
        pageCount: snapshot.pageCount,
        recordCount: current.length,
        filter: snapshot.filter,
        runtimeId: RUNTIME_ID,
      },
      current,
      stats,
      assignment: assignmentSync.assignment,
    });
  } catch (error) {
    const status = [401, 403].includes(error.httpStatus) ? error.httpStatus
      : error.code === 'UPSTREAM_TIMEOUT' ? 504
        : 502;
    logEvent('error', 'sisu_runner_refresh_failed', {
      requestId: req.requestId || null,
      status,
      message: error.message,
      durationMs: Date.now() - startedAt,
      authorization: describeAuthHeader(authorization),
    });
    return res.status(status).json({ ok: false, error: status === 401 || status === 403 ? 'SISU authorization failed' : 'Runner refresh failed' });
  } finally {
    runnerRefreshInFlight = false;
  }
});

app.get('/api/parking/state', (req, res) => {
  const parking = readRuntimeParking();
  const current = parking.current;
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    runtimeId: RUNTIME_ID,
    current,
    events: [],
    snapshots: [],
    latestLiveSnapshot: parking.latestLiveSnapshot,
    stats: {
      current: current.length,
      ready: current.filter(record => record.readyForQueue).length,
      events: 0,
      snapshots: 0,
      imports: 0,
    },
  });
});

app.post('/api/parking/import-capture', captureTextParser, (req, res) => {
  logEvent('info', 'parking_capture_import_disabled', { requestId: req.requestId || null });
  return res.status(410).json({
    ok: false,
    error: 'Historical capture import is disabled; use the first live Runner refresh',
  });
});

const missingSkuLookupsInFlight = new Set();
app.post('/api/sisu/missing-skus', requireObjectBody, async (req, res) => {
  const blockedId = String(req.body.blockedId || '').trim();
  const ffmCenterCode = String(req.body.ffmCenterCode || '').trim().toUpperCase();
  const authorization = String(req.headers['x-forward-auth'] || '').trim();
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(blockedId)) {
    return res.status(400).json({ ok: false, error: 'Invalid blocked entry ID' });
  }
  if (!/^[A-Z0-9_-]{1,32}$/.test(ffmCenterCode)) {
    return res.status(400).json({ ok: false, error: 'Invalid FFM center code' });
  }
  if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) {
    return res.status(400).json({ ok: false, error: 'Valid SISU Bearer token required' });
  }

  const blockedEntry = historyStore.readBlockedEntries().find(entry => String(entry.id || '') === blockedId);
  if (!blockedEntry) return res.status(404).json({ ok: false, error: 'Blocked entry not found' });
  if (blockedEntry.reason !== 'missing_items') {
    return res.status(409).json({ ok: false, error: 'Missing SKU lookup is available only for missing-item blocks' });
  }
  const ptl = normalizePtl(blockedEntry.ptl);
  const qu = String(blockedEntry.qu || '').trim().toUpperCase();
  if (!/^PTL\d{3}A$/.test(ptl) || !/^QU[A-Z0-9_-]{4,78}$/.test(qu)) {
    return res.status(422).json({ ok: false, error: 'Blocked entry has invalid PTL or QU data' });
  }
  if (missingSkuLookupsInFlight.has(blockedId)) {
    return res.status(409).json({ ok: false, error: 'Missing SKU lookup is already in progress' });
  }

  const allowedPostPaths = new Set([
    `${SISU_SORTING_BASE_PATH}/walls/summary`,
    `${SISU_SORTING_BASE_PATH}/walls/detail`,
    `${SISU_SORTING_BASE_PATH}/cells/detail`,
  ]);
  const commonHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'Authorization': authorization,
    'ffmcentercode': ffmCenterCode,
  };

  missingSkuLookupsInFlight.add(blockedId);
  try {
    const report = await collectMissingSkuReport({
      ptl,
      qu,
      ffmCenterCode,
      request: async ({ method, path: requestPath, body }) => {
        const expectedGetPath = `${SISU_SORTING_BASE_PATH}/${ptl}`;
        const allowed = (method === 'GET' && requestPath === expectedGetPath)
          || (method === 'POST' && allowedPostPaths.has(requestPath));
        if (!allowed) {
          const error = new Error('Unexpected SISU missing-SKU path');
          error.code = 'UNEXPECTED_SISU_PATH';
          throw error;
        }
        const target = new URL(`https://${SISU_API_HOST}${requestPath}`);
        const upstream = await requestSisuJson(target, {
          method,
          headers: commonHeaders,
          body,
        });
        logEvent(upstream.statusCode >= 400 ? 'warn' : 'info', 'sisu_missing_skus_step', {
          requestId: req.requestId || null,
          method,
          path: requestPath,
          statusCode: upstream.statusCode,
        });
        if (upstream.statusCode < 200 || upstream.statusCode >= 300) {
          const error = new Error('SISU missing-SKU request failed');
          error.httpStatus = upstream.statusCode;
          throw error;
        }
        return upstream.body;
      },
    });
    logEvent('info', 'sisu_missing_skus_complete', {
      requestId: req.requestId || null,
      blockedId,
      ptl,
      qu,
      wallCount: report.summary.wallsWithIncidences,
      orderCount: report.summary.ordersWithIncidences,
      skuCount: report.summary.uniqueSkus,
      missingUnits: report.summary.missingUnits,
      authorization: describeAuthHeader(authorization),
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, report });
  } catch (error) {
    const status = [401, 403].includes(Number(error.httpStatus)) ? Number(error.httpStatus)
      : error.code === 'UPSTREAM_TIMEOUT' ? 504
        : ['NO_SORTING_OPERATION', 'SORTING_OPERATION_MISMATCH'].includes(error.code) ? 409
          : 502;
    logEvent('error', 'sisu_missing_skus_failed', {
      requestId: req.requestId || null,
      blockedId,
      ptl,
      qu,
      status,
      code: error.code || null,
      message: error.message,
      authorization: describeAuthHeader(authorization),
    });
    return res.status(status).json({
      ok: false,
      error: status === 401 || status === 403
        ? 'SISU authorization failed'
        : status === 409
          ? 'The active SISU sorting operation does not match this blocked quadrant'
          : status === 504
            ? 'SISU missing-SKU request timed out'
            : 'Missing SKU lookup failed',
    });
  } finally {
    missingSkuLookupsInFlight.delete(blockedId);
  }
});

app.post('/api/sisu/stations/status', requireObjectBody, (req, res) => {
  const ffmCenterCode = String(req.body.ffmCenterCode || '').trim().toUpperCase();
  const targetUrl = String(req.body.url || DEFAULT_SISU_STATIONS_STATUS_URL).trim();
  const authorization = String(req.headers['x-forward-auth'] || '').trim();

  if (!/^[A-Z0-9_-]{1,32}$/.test(ffmCenterCode)) {
    return res.status(400).json({ ok: false, error: 'Invalid FFM center code' });
  }
  if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) {
    return res.status(400).json({ ok: false, error: 'Valid SISU Bearer token required' });
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return res.status(400).json({ ok: false, error: 'Invalid SISU status URL' });
  }
  const targetError = getProxyTargetError(parsed);
  if (targetError
      || parsed.hostname.toLowerCase() !== SISU_API_HOST
      || parsed.pathname !== SISU_STATIONS_STATUS_PATH
      || parsed.search
      || parsed.hash) {
    logEvent('warn', 'sisu_status_target_rejected', {
      target: sanitizeUrlForLog(targetUrl),
      reason: targetError || 'Unexpected SISU status path or query',
    });
    return res.status(403).json({ ok: false, error: 'SISU status target rejected' });
  }

  const requestBody = Buffer.from(JSON.stringify({ ffmCenterCode }), 'utf8');
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'Content-Length': String(requestBody.length),
    'Authorization': authorization,
    'ffmcentercode': ffmCenterCode,
  };

  logEvent('info', 'sisu_status_request', {
    requestId: req.requestId || null,
    hostname: parsed.hostname,
    path: parsed.pathname,
    authorization: describeAuthHeader(authorization),
    hasFFMCenterCode: true,
  });

  let responseFinished = false;
  const sendError = (status, message) => {
    if (responseFinished || res.headersSent) return;
    responseFinished = true;
    res.status(status).json({ ok: false, error: message });
  };

  const upstream = https.request(parsed, {
    method: 'POST',
    headers,
    timeout: 15000,
  }, (upstreamResponse) => {
    logEvent(upstreamResponse.statusCode >= 400 ? 'warn' : 'info', 'sisu_status_response', {
      requestId: req.requestId || null,
      hostname: parsed.hostname,
      path: parsed.pathname,
      statusCode: upstreamResponse.statusCode,
      contentType: upstreamResponse.headers['content-type'] || null,
    });

    const contentLength = Number(upstreamResponse.headers['content-length'] || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_PROXY_RESPONSE_BYTES) {
      upstreamResponse.resume();
      return sendError(502, 'SISU status response too large');
    }

    const chunks = [];
    let totalBytes = 0;
    upstreamResponse.on('data', chunk => {
      if (responseFinished) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_PROXY_RESPONSE_BYTES) {
        upstreamResponse.destroy();
        sendError(502, 'SISU status response too large');
        return;
      }
      chunks.push(chunk);
    });
    upstreamResponse.on('end', () => {
      if (responseFinished) return;
      responseFinished = true;
      const body = Buffer.concat(chunks);
      res.set('Content-Type', upstreamResponse.headers['content-type'] || 'application/json; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.status(upstreamResponse.statusCode || 200).send(body);
    });
  });

  upstream.on('error', (err) => {
    logEvent('error', 'sisu_status_error', {
      requestId: req.requestId || null,
      hostname: parsed.hostname,
      path: parsed.pathname,
      message: err.message,
    });
    sendError(502, 'SISU status request failed');
  });
  upstream.on('timeout', () => {
    logEvent('error', 'sisu_status_timeout', {
      requestId: req.requestId || null,
      hostname: parsed.hostname,
      path: parsed.pathname,
    });
    sendError(504, 'SISU status request timed out');
    upstream.destroy();
  });
  upstream.end(requestBody);
});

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
  res.json(readHistoryPage('history_blocked', req, 200));
});

app.post('/api/history/blocked', (req, res) => {
  const incoming = readHistoryBatch(req, res);
  if (!incoming) return;
  const count = appendData('history_blocked', incoming);
  res.json({ ok: true, count });
});

app.get('/api/history/ptl', (req, res) => {
  res.json(readHistoryPage('history_ptl', req, 200));
});

app.post('/api/history/ptl', (req, res) => {
  const incoming = readHistoryBatch(req, res);
  if (!incoming) return;
  const count = appendData('history_ptl', incoming);
  res.json({ ok: true, count });
});

app.get('/api/history/checks', (req, res) => {
  res.json(readHistoryPage('history_checks', req, 1000, 10000));
});

app.post('/api/history/checks', (req, res) => {
  const incoming = readHistoryBatch(req, res);
  if (!incoming) return;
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
  res.json(readHistoryPage('history_sessions', req, 1000, 10000));
});

app.post('/api/history/sessions', (req, res) => {
  const incoming = readHistoryBatch(req, res);
  if (!incoming) return;
  const count = appendData('history_sessions', incoming.map(sanitizeHistorySessionRecord), 50000);
  res.json({ ok: true, count });
});

app.get('/api/history/snapshots', (req, res) => {
  res.json(readHistoryPage('history_snapshots', req, 1000, 10000));
});

app.post('/api/history/snapshots', (req, res) => {
  const incoming = readHistoryBatch(req, res);
  if (!incoming) return;
  const count = appendData('history_snapshots', incoming.map(sanitizeSnapshotRecord), 100000);
  res.json({ ok: true, count });
});

app.get('/api/history/notes', (req, res) => {
  res.json(readHistoryPage('history_notes', req, 500, 5000));
});

app.post('/api/history/notes', (req, res) => {
  const incoming = readHistoryBatch(req, res);
  if (!incoming) return;
  const sanitized = incoming.map(sanitizeHistoryNoteRecord).filter(Boolean);
  const count = sanitized.length ? appendData('history_notes', sanitized, 50000) : historyStore.count('history_notes');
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
  const state = readAssignmentState();
  const arr = sortNewestFirst(filterHistoryRecords(state.events || [], req));
  res.json(sliceHistoryPage(arr, req, 1000, 10000));
});

function lifecycleStage(event) {
  const eventType = typeof event === 'string' ? event : event?.eventType;
  if (['pk_baseline_observed', 'pk_first_observed'].includes(eventType)) {
    const payload = typeof event === 'object' && event?.payload ? event.payload : {};
    if (payload.readyForQueue) return 'ready';
    const transitCount = Array.isArray(payload.transitContainers) ? payload.transitContainers.length : 0;
    const wayCount = Array.isArray(payload.wayContainers) ? payload.wayContainers.length : 0;
    if (transitCount > 0 || wayCount > 0) return 'moving';
    const ready = Number(payload.containersReady || 0);
    const total = Number(payload.containersTotal || 0);
    if (total > 0 && ready >= total) return 'parked';
    return 'picking';
  }
  if (eventType === 'parked_containers_added') {
    const afterCount = Number(event?.payload?.afterCount || 0);
    const total = Number(event?.payload?.totalContainers || 0);
    return total > 0 && afterCount >= total ? 'parked' : 'moving';
  }
  if (eventType === 'container_flow_changed') {
    const after = event?.payload?.after || {};
    const hasFlow = (Array.isArray(after.transit) && after.transit.length > 0)
      || (Array.isArray(after.way) && after.way.length > 0);
    return hasFlow ? 'moving' : null;
  }
  const stages = {
    pk_changed: 'picking',
    container_picked: 'moving',
    parking_phase_changed: 'picking',
    picking_progress_changed: 'picking',
    candidate_ready: 'ready',
    pk_left_runner: 'unknown',
    queue_added_manual: 'queued',
    queue_moved_manual: 'queued',
    queue_removed_manual: 'ready',
    issued_to_sorter: 'issued',
    assignment_released: 'queued',
    ptl_baseline_observed: 'sorting',
    ptl_first_observed: 'sorting',
    sorting_progress_changed: 'sorting',
    sorting_users_changed: 'sorting',
    sorting_finished_observed: 'finished',
    assignment_completed_manual: 'completed_manual',
    blocked_added: 'blocked',
    blocked_updated: 'blocked',
    blocked_ready_for_resort: 'ready_for_resort',
    blocked_closed_auto: 'finished',
    blocked_closed_manual: 'unknown',
  };
  return stages[eventType] || null;
}

function normalizeQuadrantCode(value) {
  const qu = String(value || '').trim().toUpperCase().replace(/\s+/g, '');
  return /^QU[A-Z0-9-]{4,61}$/.test(qu) ? qu : '';
}

app.get('/api/quadrants/search', (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) return res.json({ ok: true, runtimeId: RUNTIME_ID, count: 0, items: [] });
  const limit = parseLimit(req.query.limit, 20, 100);
  const normalizedQuery = normalizeUpper(query).replace(/[^A-Z0-9-]/g, '');
  const byQu = new Map(historyStore.searchQuadrants(query, limit).map(item => [item.qu, item]));
  const liveRecords = [
    ...readRuntimeParking().current,
    ...Object.values(readRuntimeDashboard()),
    ...historyStore.readBlockedEntries(),
  ];
  for (const record of liveRecords) {
    const qu = normalizeQuadrantCode(record?.qu);
    if (!qu || !qu.includes(normalizedQuery)) continue;
    const observedAt = record?.sourceObservedAt || record?.fetchedAt || record?.updatedAt || record?.createdAt || null;
    const previous = byQu.get(qu);
    if (!previous || String(observedAt || '') > String(previous.lastObservedAt || '')) {
      byQu.set(qu, { qu, lastObservedAt: observedAt });
    }
  }
  const items = Array.from(byQu.values())
    .sort((a, b) => String(b.lastObservedAt || '').localeCompare(String(a.lastObservedAt || '')) || a.qu.localeCompare(b.qu))
    .slice(0, limit);
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ ok: true, runtimeId: RUNTIME_ID, count: items.length, items });
});

function isFreshRuntimeRecord(record, observedAt, maxAgeMs = 15 * 60 * 1000) {
  if (!record || record.stale || record.error || String(record.status || '').toLowerCase() === 'error') return false;
  const timestamp = Date.parse(String(observedAt || ''));
  if (!Number.isFinite(timestamp)) return false;
  const age = Date.now() - timestamp;
  return age >= -2 * 60 * 1000 && age <= maxAgeMs;
}

function liveParkingStage(parking) {
  if (!parking) return null;
  if (parking.readyForQueue) return 'ready';
  const ready = Number(parking.containersReady || 0);
  const total = Number(parking.containersTotal || 0);
  const transit = Number(parking.containersInTransit || 0);
  const way = Number(parking.containersInWay || 0);
  if (transit > 0 || way > 0) return 'moving';
  if (total > 0 && ready >= total) return 'parked';
  return 'picking';
}

app.get('/api/quadrants/:qu', (req, res) => {
  const qu = normalizeQuadrantCode(req.params.qu);
  if (!qu) return res.status(400).json({ ok: false, error: 'Invalid quadrant code' });
  const events = historyStore.readQuadrantEvents(qu, parseLimit(req.query.limit, 1000, 5000));
  const parking = readRuntimeParking().current.find(record => normalizeUpper(record.qu) === qu) || null;
  const ptl = Object.values(readRuntimeDashboard()).find(record => normalizeUpper(record?.qu) === qu) || null;
  const blocked = historyStore.readBlockedEntries().find(entry => normalizeUpper(entry.qu) === qu) || null;
  if (!events.length && !parking && !ptl && !blocked) {
    return res.status(404).json({ ok: false, error: 'Quadrant not found' });
  }
  const mappings = historyStore.readSorterMappings();
  const mappingByPoz = new Map(mappings.map(mapping => [normalizeUpper(mapping.poz), mapping]));
  const mappingByRfid = new Map(mappings.map(mapping => [String(mapping.rfid), mapping]));
  const actorCodes = Array.from(new Set([
    ...(Array.isArray(ptl?.users) ? ptl.users : []),
    ...events.flatMap(event => [event.poz, ...(event.actors || [])]),
  ].map(normalizeUpper).filter(Boolean)));
  const eventRfids = Array.from(new Set(events.map(event => String(event.rfid || '')).filter(Boolean)));
  const sorterMap = new Map();
  for (const actor of actorCodes) {
    const mapping = mappingByPoz.get(actor);
    const key = mapping?.rfid || `login:${actor}`;
    sorterMap.set(key, {
      poz: /^POZ\d{4}$/.test(actor) ? actor : (mapping?.poz || null),
      ...(/^POZ\d{4}$/.test(actor) ? {} : { login: actor }),
      rfid: mapping?.rfid || null,
      confirmed: Boolean(mapping),
    });
  }
  for (const rfid of eventRfids) {
    const mapping = mappingByRfid.get(rfid);
    sorterMap.set(rfid, {
      poz: mapping?.poz || null,
      rfid,
      confirmed: Boolean(mapping),
    });
  }
  const sorters = Array.from(sorterMap.values());
  const latestStageEvent = events.find(event => lifecycleStage(event)) || null;
  const latestWithPk = events.find(event => event.pk) || null;
  const latestWithPtl = events.find(event => event.ptl) || null;
  const latestWithMsd = events.find(event => event.msd) || null;
  const parkingObservedAt = parking?.sourceObservedAt || parking?.observedAt || readRuntimeParking().latestLiveSnapshot?.observedAt || null;
  const ptlObservedAt = ptl?.fetchedAt || null;
  const parkingFresh = isFreshRuntimeRecord(parking, parkingObservedAt);
  const ptlFresh = isFreshRuntimeRecord(ptl, ptlObservedAt);
  const liveFresh = Boolean(parkingFresh || ptlFresh);
  const liveStage = blocked?.readyForResort ? 'ready_for_resort'
    : blocked ? 'blocked'
      : ptlFresh ? 'sorting'
        : parkingFresh ? liveParkingStage(parking)
            : null;
  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    ok: true,
    runtimeId: RUNTIME_ID,
    qu,
    live: {
      stage: liveFresh || blocked ? liveStage : null,
      parking,
      ptl,
      parkingFresh,
      ptlFresh,
      fresh: liveFresh,
      stale: Boolean((parking || ptl) && !liveFresh),
      observedAt: [parkingObservedAt, ptlObservedAt].filter(Boolean).sort().at(-1) || null,
    },
    blocked,
    sorters,
    summary: {
      lastRecordedStage: latestStageEvent ? lifecycleStage(latestStageEvent) : 'unknown',
      lastRecordedAt: latestStageEvent?.observedAt || null,
      pk: (parkingFresh ? parking?.pc : null) || latestWithPk?.pk || null,
      ptl: (ptlFresh ? ptl?.ptl : null) || latestWithPtl?.ptl || null,
      msd: (parkingFresh ? parking?.msd : null) || (ptlFresh ? ptl?.msd : null) || latestWithMsd?.msd || null,
    },
    timeline: events.slice().reverse(),
  });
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
  const lifecycle = historyStore.readQuadrantEvents(qu, 2000).reverse();
  res.json({ qu, snapshots, blocked, checks, sessions, notes, lifecycle });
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
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    blocked: historyStore.readBlockedEntries(),
    dashboard: readRuntimeDashboard(),
    runnerTasks: operationalRunnerTasks(readRunnerTaskStorage()),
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
    quadrant_events: historyStore.readAllQuadrantEvents(),
    sorter_mappings: historyStore.readSorterMappings(),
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
  const historyStats = historyStore.stats();
  res.json({
    ...historyStats,
    history_assignment: readAssignmentState().events.length,
    runner_tasks: activeRunnerTaskCount(readRunnerTaskStorage()),
    assignment_orders: readAssignmentState().orders.length,
    assignment_sorters: readAssignmentState().sorters.length,
    parking: historyStore.parkingStats(),
  });
});

// ============================================
// Health check
// ============================================
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    runtimeId: RUNTIME_ID,
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    ip: getLocalIP(),
    port: PORT,
    localMode: LOCAL_MODE,
    bindHost: BIND_HOST,
    dataDir: DATA_DIR,
    logFile: LOG_FILE,
    historyDatabase: historyStore.databasePath,
    parking: {
      current: readRuntimeParking().current.length,
      ready: readRuntimeParking().current.filter(record => record.readyForQueue).length,
      latestLiveAt: readRuntimeParking().latestLiveSnapshot?.observedAt || null,
    },
    dashboard: {
      current: Object.keys(readRuntimeDashboard()).length,
      lastSuccessfulAt: runtimeDashboardMeta.lastSuccessfulAt,
    },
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
  files.historyDatabase = fs.existsSync(historyStore.databasePath)
    ? { exists: true, bytes: fs.statSync(historyStore.databasePath).size, path: historyStore.databasePath }
    : { exists: false, bytes: 0, path: historyStore.databasePath };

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
    historyDatabase: historyStore.databasePath,
    historyCounts: historyStore.stats(),
    parkingStats: historyStore.parkingStats(),
    historyMigration: historyStore.migration,
    files,
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  const isInvalidJson = err && err.type === 'entity.parse.failed';
  const isTooLarge = err && err.type === 'entity.too.large';
  const isInvalidHistoryRecord = err && err.code === 'ERR_INVALID_HISTORY_RECORD';
  const isClientBodyError = isInvalidJson || isTooLarge || isInvalidHistoryRecord;
  logEvent(isClientBodyError ? 'warn' : 'error', isInvalidJson ? 'invalid_json_body' : isTooLarge ? 'request_body_too_large' : isInvalidHistoryRecord ? 'invalid_history_record' : 'request_failed', {
    requestId: req.requestId || null,
    method: req.method,
    path: req.path,
    message: err && err.message ? err.message : String(err),
  });
  res.status(isInvalidJson || isInvalidHistoryRecord ? 400 : isTooLarge ? 413 : 500).json({
    ok: false,
    error: isInvalidJson ? 'Invalid JSON body' : isTooLarge ? 'Request body too large' : isInvalidHistoryRecord ? 'Invalid history record' : 'Internal server error',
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
    if (process.env.QULISTA_NO_OPEN !== '1') {
      const { exec } = require('child_process');
      exec(`start http://localhost:${PORT}`);
    }
  }
  console.log('');
});

let shutdownStarted = false;
function shutdown(signal) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  logEvent('info', 'server_shutdown', { signal });
  server.close(() => {
    try {
      historyStore.close();
    } catch (err) {
      logEvent('error', 'history_sqlite_close_failed', { message: err.message });
    }
    process.exit(0);
  });
  setTimeout(() => {
    try {
      historyStore.close();
    } catch {}
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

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
