'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { Workspace, CommandError } = require('../application/workspace');
const { V2Store } = require('../infrastructure/store');
const { createSisuClient, SisuUpstreamError } = require('../infrastructure/sisu-client');

const PUBLIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/style.css', 'style.css'],
]);

function secretMatches(provided, expected) {
  const left = Buffer.from(String(provided || ''), 'utf8');
  const right = Buffer.from(String(expected || ''), 'utf8');
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function createRateLimit({ windowMs = 60_000, max = 120 } = {}) {
  const clients = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    const previous = clients.get(key);
    const current = !previous || previous.resetAt <= now
      ? { count: 1, resetAt: now + windowMs }
      : { count: previous.count + 1, resetAt: previous.resetAt };
    clients.set(key, current);
    if (clients.size > 1000) {
      for (const [client, value] of clients) if (value.resetAt <= now) clients.delete(client);
    }
    if (current.count > max) return res.status(429).json({ ok: false, error: { code: 'rate_limited' } });
    return next();
  };
}

function createV2App(options = {}) {
  const localMode = options.localMode !== false;
  const accessKey = String(options.accessKey || '');
  if (!localMode && accessKey.length < 16) throw new Error('network_access_key_too_short');
  const store = options.store || new V2Store({ dataDir: options.dataDir });
  const workspace = options.workspace || new Workspace({ store, clock: options.clock });
  const sisuClient = options.sisuClient || createSisuClient(options.sisuClientOptions);
  let refreshInFlight = false;
  const missingSkuLookups = new Set();
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', req.path.startsWith('/api/') ? 'no-store' : 'no-cache');
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'");
    next();
  });

  for (const [route, file] of PUBLIC_FILES) {
    app.get(route, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', file)));
  }

  app.use('/api/v2', (req, res, next) => {
    if (localMode || secretMatches(req.headers['x-qulista-access-key'], accessKey)) return next();
    return res.status(401).json({ ok: false, error: { code: 'access_required' } });
  });

  app.use('/api/v2', createRateLimit({ max: options.rateLimit || 240 }));
  app.post('/api/v2/import/v1', express.json({ limit: '12mb', strict: true }), (req, res, next) => {
    try {
      res.json(workspace.importV1Backup(req.body));
    } catch (error) {
      next(error);
    }
  });
  app.use('/api/v2', express.json({ limit: '256kb', strict: true }));

  app.get('/api/v2/state', (req, res) => res.json(workspace.snapshot()));
  app.get('/api/v2/history', (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    res.json({ ok: true, records: store.readEvents({ limit, offset }) });
  });
  app.post('/api/v2/refresh', async (req, res, next) => {
    const authorization = String(req.headers['x-qulista-sisu-authorization'] || '').trim();
    if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) {
      return res.status(400).json({ ok: false, error: { code: 'sisu_authorization_required' } });
    }
    if (refreshInFlight) return res.status(409).json({ ok: false, error: { code: 'refresh_in_progress' } });
    refreshInFlight = true;
    try {
      const snapshot = await workspace.refreshFromSisu({
        authorization,
        ffmCenterCode: req.body?.ffmCenterCode,
        brandName: req.body?.brandName,
        ptlList: req.body?.ptlList,
      }, sisuClient);
      return res.json(snapshot);
    } catch (error) {
      if (error instanceof SisuUpstreamError) {
        const status = error.status === 401 || error.status === 403 ? error.status
          : error.status === 400 ? 400
            : error.status === 409 ? 409 : 502;
        workspace.noteRefreshFailure(status);
        return res.status(status).json({
          ok: false,
          error: { code: status === 401 || status === 403 ? 'sisu_authorization_failed' : error.code },
        });
      }
      return next(error);
    } finally {
      refreshInFlight = false;
    }
  });
  app.post('/api/v2/missing-skus', async (req, res, next) => {
    const authorization = String(req.headers['x-qulista-sisu-authorization'] || '').trim();
    const blockedId = String(req.body?.blockedId || '').trim();
    if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) {
      return res.status(400).json({ ok: false, error: { code: 'sisu_authorization_required' } });
    }
    if (missingSkuLookups.has(blockedId)) {
      return res.status(409).json({ ok: false, error: { code: 'missing_sku_lookup_in_progress' } });
    }
    missingSkuLookups.add(blockedId);
    try {
      const report = await workspace.lookupMissingSkus({
        authorization,
        blockedId,
        ffmCenterCode: req.body?.ffmCenterCode,
      }, sisuClient);
      return res.json({ ok: true, report });
    } catch (error) {
      if (error instanceof SisuUpstreamError || Number(error?.status) >= 400) {
        const upstreamStatus = Number(error.status);
        const status = upstreamStatus === 401 || upstreamStatus === 403 ? upstreamStatus
          : upstreamStatus === 409 ? 409
            : upstreamStatus === 400 ? 400 : 502;
        return res.status(status).json({
          ok: false,
          error: { code: status === 401 || status === 403 ? 'sisu_authorization_failed' : String(error.code || 'missing_sku_lookup_failed') },
        });
      }
      return next(error);
    } finally {
      missingSkuLookups.delete(blockedId);
    }
  });
  app.post('/api/v2/commands', (req, res, next) => {
    try {
      const snapshot = workspace.execute(req.body);
      res.json(snapshot);
    } catch (error) {
      next(error);
    }
  });

  app.use('/api/v2', (req, res) => res.status(404).json({ ok: false, error: { code: 'not_found' } }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof SyntaxError && 'body' in error) {
      return res.status(400).json({ ok: false, error: { code: 'invalid_json' } });
    }
    if (error instanceof CommandError) {
      const body = { ok: false, error: { code: error.code } };
      if (error.details?.revision !== undefined) body.revision = error.details.revision;
      return res.status(error.status).json(body);
    }
    return res.status(500).json({ ok: false, error: { code: 'internal_error' } });
  });

  return {
    app,
    workspace,
    store,
    close() {
      if (!options.store) store.close();
    },
  };
}

module.exports = { createV2App };
