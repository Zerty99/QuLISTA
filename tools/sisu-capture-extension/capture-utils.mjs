export const REDACTED = '[REDACTED]';
export const MAX_RESPONSE_BODY_BYTES = 20 * 1024 * 1024;
export const MAX_SESSION_BYTES = 250 * 1024 * 1024;

const ALLOWED_ROOT_DOMAINS = ['inditex.com', 'inviteks.com'];
const CAPTURABLE_RESOURCE_TYPES = new Set(['Fetch', 'XHR', 'WebSocket', 'EventSource']);
const SENSITIVE_HEADER_RE = /authorization|proxy-authorization|cookie|set-cookie|token|jwt|session|secret|password|credential|api[-_]?key|csrf|xsrf/i;
const SENSITIVE_KEY_RE = /token|jwt|authorization|cookie|password|secret|credential|api[-_]?key|session[_-]?state|csrf|xsrf|assertion|saml/i;
const SENSITIVE_QUERY_RE = /^(?:access_token|id_token|refresh_token|authorization|auth|token|jwt|session|session_id|session_state|api_key|client_secret|password|code_verifier|code_challenge)$/i;
const AUTH_HOST_RE = /^(?:login|auth|oauth|sso|identity|iam|account|accounts|idp|adfs|okta)(?:\.|-)/i;
const AUTH_PATH_RE = /\/(?:auth(?:entication|orize)?|oauth2?|login|logout|sso|openid|identity|token)(?:\/|$)/i;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+\/-]+={0,2}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;

function parseUrl(value) {
  try {
    return new URL(String(value || ''));
  } catch {
    return null;
  }
}

export function hostMatchesAllowedDomain(hostname, domain) {
  const host = String(hostname || '').toLowerCase();
  const allowed = String(domain || '').toLowerCase();
  return host === allowed || host.endsWith('.' + allowed);
}

export function isAllowedDomain(hostname) {
  return ALLOWED_ROOT_DOMAINS.some(domain => hostMatchesAllowedDomain(hostname, domain));
}

export function isAuthEndpoint(value) {
  const url = parseUrl(value);
  if (!url) return true;
  return AUTH_HOST_RE.test(url.hostname) || AUTH_PATH_RE.test(url.pathname);
}

export function isSisuPageUrl(value) {
  const url = parseUrl(value);
  if (!isCapturePageUrl(value) || !url) return false;
  const labels = url.hostname.toLowerCase().split('.');
  return labels.some(label => label === 'sisu' || label.startsWith('sisu-'));
}

export function isCapturePageUrl(value) {
  const url = parseUrl(value);
  return Boolean(
    url
    && url.protocol === 'https:'
    && isAllowedDomain(url.hostname)
    && !isAuthEndpoint(url.href)
  );
}

export function isAllowedNetworkUrl(value) {
  const url = parseUrl(value);
  return Boolean(
    url
    && ['https:', 'wss:'].includes(url.protocol)
    && isAllowedDomain(url.hostname)
    && !isAuthEndpoint(url.href)
  );
}

export function isCapturableResourceType(type) {
  return CAPTURABLE_RESOURCE_TYPES.has(String(type || ''));
}

export function sanitizeString(value) {
  return String(value == null ? '' : value)
    .replace(BEARER_RE, 'Bearer ' + REDACTED)
    .replace(JWT_RE, REDACTED);
}

export function sanitizeUrl(value) {
  const url = parseUrl(value);
  if (!url) return sanitizeString(value);
  if (url.username) url.username = REDACTED;
  if (url.password) url.password = REDACTED;
  for (const name of Array.from(url.searchParams.keys())) {
    if (SENSITIVE_QUERY_RE.test(name)) {
      url.searchParams.set(name, REDACTED);
    }
  }
  url.hash = '';
  return sanitizeString(url.href);
}

export function sanitizeHeaders(headers) {
  const result = {};
  for (const [rawName, rawValue] of Object.entries(headers || {})) {
    const name = String(rawName);
    result[name] = SENSITIVE_HEADER_RE.test(name)
      ? REDACTED
      : sanitizeString(rawValue).slice(0, 4096);
  }
  return result;
}

export function sanitizePayload(value, depth = 0, seen = new WeakSet()) {
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value !== 'object') return sanitizeString(value);
  if (depth > 40) return '[MAX_DEPTH]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map(item => sanitizePayload(item, depth + 1, seen));
  }

  const result = {};
  for (const [key, child] of Object.entries(value)) {
    result[key] = SENSITIVE_KEY_RE.test(key)
      ? REDACTED
      : sanitizePayload(child, depth + 1, seen);
  }
  return result;
}

export function sanitizeBodyText(body, contentType = '') {
  if (body == null || body === '') return null;
  const text = String(body);
  try {
    return {
      format: 'json',
      value: sanitizePayload(JSON.parse(text)),
    };
  } catch {
    if (/application\/x-www-form-urlencoded/i.test(contentType)) {
      const params = new URLSearchParams(text);
      for (const name of Array.from(params.keys())) {
        if (SENSITIVE_QUERY_RE.test(name) || SENSITIVE_KEY_RE.test(name)) {
          params.set(name, REDACTED);
        }
      }
      return { format: 'form', value: sanitizeString(params.toString()) };
    }
    return { format: 'text', value: sanitizeString(text) };
  }
}

export function isTextResponse(mimeType) {
  const value = String(mimeType || '').toLowerCase();
  return value.startsWith('text/')
    || value.includes('json')
    || value.includes('xml')
    || value.includes('graphql');
}

export function classifyCapture(requestUrl, pageUrl = '') {
  const request = String(requestUrl || '').toLowerCase();
  const page = String(pageUrl || '').toLowerCase();
  const combined = request + ' ' + page;
  if (/show-stations|station-status|stations\/status/.test(combined)) return 'ptl-list';
  if (/station-details|sorting\/detail\/ptl|sorting\/detail\/ptl\d|sorting\/detail\/ptl[a-z0-9]/.test(combined)) return 'ptl-detail';
  if (/parking-admin\/home|parking.?2|pk2|npk.?2/.test(combined)) return 'pk2';
  if (/pl[-_.\/ ]?waystation|way[-_.\/ ]?station/.test(combined)) return 'pl-waystation';
  if (/(?:^|[.\/_-])fsk(?:[.\/_-]|$)/.test(combined)) return 'fsk';
  if (/parking-administration|parking|parked/.test(combined)) return 'parking';
  return /sisu/.test(combined) ? 'sisu-api' : 'inditex-api';
}

export function estimateRecordBytes(record) {
  return new TextEncoder().encode(JSON.stringify(record)).byteLength;
}

export function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
