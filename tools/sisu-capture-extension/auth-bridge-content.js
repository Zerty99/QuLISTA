(function startQuListaAuthBridge() {
  'use strict';

  if (window.top !== window || window.location.origin !== 'https://sisu.inditex.com') return;
  const utils = globalThis.QuListaAuthBridgeUtils;
  const config = utils?.parseBridgeWindowName(window.name);
  if (!utils || !config || !window.opener || window.opener.closed) return;

  function makeNonce() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode(...bytes))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
  }

  function readStorageEntries() {
    const entries = [];
    for (const [storeName, store] of [['sessionStorage', sessionStorage], ['localStorage', localStorage]]) {
      try {
        const limit = Math.min(store.length, utils.MAX_STORAGE_ENTRIES - entries.length);
        for (let index = 0; index < limit; index++) {
          const key = store.key(index);
          if (!key) continue;
          entries.push({ key: `${storeName}.${key}`, value: store.getItem(key) || '' });
        }
      } catch {}
    }
    return entries;
  }

  const documentNonce = makeNonce();
  const challengeGuard = utils.createChallengeGuard();
  const extensionVersion = chrome.runtime.getManifest().version;
  let lastAvailabilityKey = '';
  let lastStatus = '';
  let lastBridgeKey = '';
  let networkBridgeReady = false;
  let networkBridgeReason = 'unknown';
  let pollTimer = null;
  let disposed = false;

  function post(payload) {
    if (disposed || !window.opener || window.opener.closed) return;
    try {
      window.opener.postMessage({
        version: 1,
        sessionNonce: config.sessionNonce,
        documentNonce,
        ...payload,
      }, config.appOrigin);
    } catch {}
  }

  function extensionMessage(action) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage({ action, bridgeId: documentNonce }, response => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: 'extension_unavailable' });
            return;
          }
          resolve(response || { ok: false, error: 'empty_extension_response' });
        });
      } catch {
        resolve({ ok: false, error: 'extension_unavailable' });
      }
    });
  }

  function safeAuthInfo(info, fallbackSource = '') {
    const exp = Number(info?.exp);
    const expiresInSec = Number(info?.expiresInSec);
    const tokenLength = Number(info?.tokenLength);
    const revision = Number(info?.revision);
    return {
      source: String(info?.source || fallbackSource || 'unknown'),
      exp: Number.isFinite(exp) ? exp : null,
      expiresInSec: Number.isFinite(expiresInSec) ? Math.floor(expiresInSec) : null,
      tokenLength: Number.isFinite(tokenLength) ? tokenLength : null,
      revision: Number.isFinite(revision) ? revision : null,
    };
  }

  function bridgeErrorCode(value) {
    const text = String(value || '');
    if (text.startsWith('debugger_attach_failed:')) return 'debugger_attach_failed';
    if (text.startsWith('network_enable_failed:')) return 'network_enable_failed';
    return text || 'unknown';
  }

  function storageCandidate(minTtlSec) {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = utils.chooseFreshAccessToken(readStorageEntries(), nowSeconds, minTtlSec);
    const claims = utils.parseJwtClaims(token);
    const exp = Number(claims?.exp);
    if (!token || !Number.isFinite(exp)) return null;
    return {
      token: `Bearer ${token}`,
      info: {
        source: 'storage',
        exp,
        expiresInSec: Math.floor(exp - nowSeconds),
        tokenLength: token.length,
        revision: null,
      },
    };
  }

  async function ensureNetworkBridge() {
    const response = await extensionMessage('auth:bridge-open');
    networkBridgeReady = Boolean(response.ok);
    networkBridgeReason = response.ok ? '' : bridgeErrorCode(response.error);
    const key = response.ok
      ? `ready:${response.bridge?.mode || 'unknown'}`
      : `error:${bridgeErrorCode(response.error)}`;
    if (key !== lastBridgeKey) {
      lastBridgeKey = key;
      post({
        type: 'qulista-auth-diagnostic',
        stage: 'network_bridge',
        status: response.ok ? 'ready' : 'error',
        mode: response.bridge?.mode || null,
        reason: response.ok ? null : bridgeErrorCode(response.error),
      });
    }
    return response;
  }

  async function networkCandidate(includeToken) {
    const response = await extensionMessage(includeToken ? 'auth:get-token' : 'auth:status');
    if (!response.ok || (!includeToken && !response.available)) return null;
    const info = safeAuthInfo(response.info, 'network');
    if (!Number.isFinite(info.exp)) return null;
    if (!includeToken) return { token: null, info };
    const token = String(response.token || '').trim();
    const claims = utils.parseJwtClaims(token);
    if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(token)
        || Number(claims?.exp) !== info.exp) return null;
    return { token, info };
  }

  async function bestCandidate(minTtlSec, includeToken) {
    const candidates = [];
    const stored = storageCandidate(minTtlSec);
    if (stored) candidates.push(stored);
    const network = await networkCandidate(includeToken);
    if (network && Number(network.info.expiresInSec) > minTtlSec) candidates.push(network);
    return candidates.sort((a, b) => Number(b.info.exp || 0) - Number(a.info.exp || 0))[0] || null;
  }

  async function announceAvailability() {
    if (disposed) return;
    await ensureNetworkBridge();
    const candidate = await bestCandidate(utils.MIN_ACCESS_TOKEN_TTL_SECONDS, false);
    if (candidate) {
      const info = safeAuthInfo(candidate.info);
      const key = `${info.source}:${info.exp}:${info.revision || 0}:${info.tokenLength || 0}`;
      lastStatus = 'available';
      if (key !== lastAvailabilityKey) {
        lastAvailabilityKey = key;
        post({ type: 'qulista-auth-token-available', source: info.source, auth: info });
      }
      return;
    }

    lastAvailabilityKey = '';
    const shortCandidate = await bestCandidate(30, false);
    const status = shortCandidate
      ? 'token_expiring'
      : networkBridgeReady ? 'login_required' : 'bridge_unavailable';
    if (lastStatus !== status) {
      lastStatus = status;
      post({
        type: 'qulista-auth-status',
        status,
        source: shortCandidate?.info?.source || null,
        reason: status === 'bridge_unavailable' ? networkBridgeReason : null,
      });
    }
  }

  async function closeBridge() {
    if (disposed) return;
    disposed = true;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    await extensionMessage('auth:bridge-close');
  }

  window.addEventListener('message', event => {
    if (event.source !== window.opener || event.origin !== config.appOrigin) return;
    const data = event.data || {};
    if (data.version !== 1
        || data.sessionNonce !== config.sessionNonce
        || data.documentNonce !== documentNonce) return;

    if (data.type === 'qulista-auth-disconnect') {
      void closeBridge();
      return;
    }
    if (data.type !== 'qulista-auth-challenge'
        || !challengeGuard.consume(data.challenge, data.expiresAt)) return;

    void bestCandidate(utils.MIN_ACCESS_TOKEN_TTL_SECONDS, true).then(candidate => {
      if (!candidate) {
        lastStatus = '';
        void announceAvailability();
        return;
      }
      const info = safeAuthInfo(candidate.info);
      lastStatus = 'available';
      post({
        type: 'qulista-auth-token',
        challenge: data.challenge,
        token: candidate.token,
        source: info.source,
        auth: info,
      });
    });
  });

  chrome.runtime.onMessage.addListener(message => {
    if (message?.action === 'auth:token-available') {
      void announceAvailability();
    } else if (message?.action === 'auth:bridge-detached') {
      lastBridgeKey = '';
      post({
        type: 'qulista-auth-diagnostic',
        stage: 'network_bridge',
        status: 'detached',
        reason: String(message.reason || 'unknown'),
      });
    }
  });

  window.addEventListener('storage', () => void announceAvailability());
  window.addEventListener('pagehide', () => void closeBridge(), { once: true });

  void ensureNetworkBridge().then(response => {
    post({
      type: 'qulista-auth-ready',
      extensionVersion,
      capabilities: { network: Boolean(response.ok), storage: true },
      networkMode: response.bridge?.mode || null,
      reason: response.ok ? null : bridgeErrorCode(response.error),
    });
    lastBridgeKey = '';
    void announceAvailability();
  });

  pollTimer = setInterval(() => {
    if (!window.opener || window.opener.closed) {
      void closeBridge();
      return;
    }
    void announceAvailability();
  }, 15000);
})();
