(function initQuListaAuthBridgeUtils(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QuListaAuthBridgeUtils = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function makeAuthBridgeUtils() {
  'use strict';

  const WINDOW_NAME_PREFIX = 'qulista-auth:';
  const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
  const NONCE_RE = /^[A-Za-z0-9_-]{32,64}$/;
  const MAX_STORAGE_ENTRIES = 80;
  const MAX_STORAGE_VALUE_LENGTH = 65536;
  const MAX_CANDIDATES = 100;
  const MIN_ACCESS_TOKEN_TTL_SECONDS = 10 * 60;

  function decodeBase64Url(value) {
    const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    if (typeof atob === 'function') return atob(padded);
    return Buffer.from(padded, 'base64').toString('utf8');
  }

  function encodeBase64Url(value) {
    const text = String(value || '');
    const encoded = typeof btoa === 'function'
      ? btoa(text)
      : Buffer.from(text, 'utf8').toString('base64');
    return encoded.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  }

  function isValidNonce(value) {
    return NONCE_RE.test(String(value || ''));
  }

  function createChallengeGuard(now = () => Date.now()) {
    const handled = new Set();
    return {
      consume(challenge, expiresAt) {
        const current = Number(now());
        const expiry = Number(expiresAt);
        if (!isValidNonce(challenge)
            || !Number.isFinite(current)
            || !Number.isFinite(expiry)
            || expiry < current
            || expiry > current + 20000
            || handled.has(challenge)) return false;
        handled.add(challenge);
        if (handled.size > 20) handled.delete(handled.values().next().value);
        return true;
      },
    };
  }

  function isTrustedQuListaOrigin(value) {
    try {
      const text = String(value || '');
      const url = new URL(text);
      if (url.protocol !== 'http:' || !['3000', '3100', '3200'].includes(url.port || '80')) return false;
      return url.origin === text
        && !url.username
        && !url.password
        && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    } catch {
      return false;
    }
  }

  function encodeBridgeWindowName(config) {
    if (!isTrustedQuListaOrigin(config?.appOrigin) || !isValidNonce(config?.sessionNonce)) {
      throw new Error('Invalid QuLISTA bridge configuration');
    }
    return WINDOW_NAME_PREFIX + encodeBase64Url(JSON.stringify({
      version: 1,
      appOrigin: config.appOrigin,
      sessionNonce: config.sessionNonce,
    }));
  }

  function parseBridgeWindowName(value) {
    const text = String(value || '');
    if (!text.startsWith(WINDOW_NAME_PREFIX)) return null;
    try {
      const config = JSON.parse(decodeBase64Url(text.slice(WINDOW_NAME_PREFIX.length)));
      if (config?.version !== 1
          || !isTrustedQuListaOrigin(config.appOrigin)
          || !isValidNonce(config.sessionNonce)) return null;
      return config;
    } catch {
      return null;
    }
  }

  function parseJwtClaims(token) {
    const text = String(token || '').replace(/^Bearer\s+/i, '');
    const parts = text.split('.');
    if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) return null;
    try {
      const claims = JSON.parse(decodeBase64Url(parts[1]));
      return claims && typeof claims === 'object' ? claims : null;
    } catch {
      return null;
    }
  }

  function candidatePriority(path) {
    const value = String(path || '').toLowerCase();
    if (/refresh[_-]?token|id[_-]?token/.test(value)) return -1;
    if (/access[_-]?token|authorization|bearer/.test(value)) return 3;
    if (/token/.test(value)) return 1;
    return 0;
  }

  function collectBoundedJwtCandidates(entries) {
    const candidates = new Map();
    let inspected = 0;

    function addText(value, path) {
      if (candidates.size >= MAX_CANDIDATES) return;
      const text = String(value || '').slice(0, MAX_STORAGE_VALUE_LENGTH);
      const matches = text.match(JWT_RE) || [];
      for (const token of matches) {
        const priority = candidatePriority(path);
        if (priority < 0) continue;
        const previous = candidates.get(token);
        if (!previous || priority > previous.priority) candidates.set(token, { token, priority, path });
      }
    }

    function visit(value, path, depth, seen) {
      if (depth > 8 || candidates.size >= MAX_CANDIDATES || value == null) return;
      if (typeof value === 'string') {
        if (value.length <= MAX_STORAGE_VALUE_LENGTH && /^[\s]*[\[{]/.test(value)) {
          try {
            visit(JSON.parse(value), path, depth + 1, seen);
            return;
          } catch {}
        }
        addText(value, path);
        return;
      }
      if (typeof value !== 'object' || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        value.slice(0, 100).forEach((child, index) => visit(child, `${path}[${index}]`, depth + 1, seen));
        return;
      }
      Object.entries(value).slice(0, 100).forEach(([key, child]) => visit(child, `${path}.${key}`, depth + 1, seen));
    }

    for (const entry of Array.isArray(entries) ? entries : []) {
      if (inspected++ >= MAX_STORAGE_ENTRIES) break;
      const key = String(entry?.key || '').slice(0, 256);
      const value = String(entry?.value || '').slice(0, MAX_STORAGE_VALUE_LENGTH);
      visit(value, key, 0, new WeakSet());
    }
    return Array.from(candidates.values());
  }

  function chooseFreshAccessToken(entries, nowSeconds = Math.floor(Date.now() / 1000), minTtlSeconds = MIN_ACCESS_TOKEN_TTL_SECONDS) {
    return collectBoundedJwtCandidates(entries)
      .map(candidate => ({ ...candidate, claims: parseJwtClaims(candidate.token) }))
      .filter(candidate => {
        const exp = Number(candidate.claims?.exp);
        const nbf = Number(candidate.claims?.nbf || 0);
        return candidate.priority > 0
          && Number.isFinite(exp)
          && exp > nowSeconds + Math.max(30, Number(minTtlSeconds) || 0)
          && (!Number.isFinite(nbf) || nbf <= nowSeconds + 30);
      })
      .sort((a, b) => b.priority - a.priority
        || Number(b.claims.exp || 0) - Number(a.claims.exp || 0)
        || b.token.length - a.token.length)[0]?.token || null;
  }

  return {
    MAX_STORAGE_ENTRIES,
    MAX_STORAGE_VALUE_LENGTH,
    MIN_ACCESS_TOKEN_TTL_SECONDS,
    WINDOW_NAME_PREFIX,
    chooseFreshAccessToken,
    collectBoundedJwtCandidates,
    createChallengeGuard,
    encodeBridgeWindowName,
    isTrustedQuListaOrigin,
    isValidNonce,
    parseBridgeWindowName,
    parseJwtClaims,
  };
});
