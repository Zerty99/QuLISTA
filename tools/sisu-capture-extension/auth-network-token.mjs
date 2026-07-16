const SISU_API_ORIGIN = 'https://sisuapi.inditex.com';
const BEARER_RE = /^Bearer\s+(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

function decodeBase64Url(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  if (typeof atob === 'function') return atob(padded);
  return Buffer.from(padded, 'base64').toString('utf8');
}
function parseClaims(token) {
  const jwt = String(token || '').replace(/^Bearer\s+/i, '');
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const claims = JSON.parse(decodeBase64Url(parts[1]));
    return claims && typeof claims === 'object' ? claims : null;
  } catch {
    return null;
  }
}

function readHeader(headers, name) {
  const expected = String(name || '').toLowerCase();
  if (Array.isArray(headers)) {
    return headers.find(header => String(header?.name || '').toLowerCase() === expected)?.value || '';
  }
  if (!headers || typeof headers !== 'object') return '';
  const key = Object.keys(headers).find(header => header.toLowerCase() === expected);
  return key ? headers[key] : '';
}

function isSisuApiUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.origin === SISU_API_ORIGIN && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function readFreshNetworkBearer(request, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!isSisuApiUrl(request?.url)) return null;
  const match = String(readHeader(request?.headers, 'authorization') || '').trim().match(BEARER_RE);
  if (!match) return null;

  const claims = parseClaims(match[1]);
  const exp = Number(claims?.exp);
  const nbf = Number(claims?.nbf || 0);
  const now = Number(nowSeconds);
  if (!Number.isFinite(now)
      || !Number.isFinite(exp)
      || exp <= now + 30
      || (Number.isFinite(nbf) && nbf > now + 30)) return null;

  return {
    token: `Bearer ${match[1]}`,
    info: {
      source: 'network',
      exp,
      expiresInSec: Math.floor(exp - now),
      tokenLength: match[1].length,
    },
  };
}
