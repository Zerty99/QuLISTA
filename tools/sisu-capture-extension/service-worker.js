import {
  MAX_RESPONSE_BODY_BYTES,
  MAX_SESSION_BYTES,
  classifyCapture,
  estimateRecordBytes,
  isAllowedNetworkUrl,
  isCapturePageUrl,
  isCapturableResourceType,
  isTextResponse,
  sanitizeBodyText,
  sanitizeHeaders,
  sanitizePayload,
  sanitizeString,
  sanitizeUrl,
} from './capture-utils.mjs';

const DEBUGGER_VERSION = '1.3';
const STATE_KEY = 'captureState';
const RECORD_PREFIX = 'captureRecord:';
const CAPTURE_TYPES_WITH_BODY = new Set(['Fetch', 'XHR']);

const attachedTabs = new Set();
const pendingRequests = new Map();
const webSockets = new Map();
let storageQueue = Promise.resolve();
let controlQueue = Promise.resolve();

function makeDefaultState() {
  return {
    active: false,
    sessionId: null,
    startedAt: null,
    stoppedAt: null,
    attachedTabIds: [],
    recordCount: 0,
    byteCount: 0,
    errorCount: 0,
    pageCount: 0,
    sequence: 0,
    limitReached: false,
    statusMessage: 'Запись не запущена',
  };
}

function createSessionId() {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
  return `${stamp}-${crypto.randomUUID().slice(0, 8)}`;
}

function debuggerAttach(target) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach(target, DEBUGGER_VERSION, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

function debuggerDetach(target) {
  return new Promise(resolve => {
    chrome.debugger.detach(target, () => resolve());
  });
}

function debuggerCommand(target, method, params = {}) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand(target, method, params, result => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result);
    });
  });
}

function debuggerTargets() {
  return new Promise(resolve => {
    chrome.debugger.getTargets(targets => resolve(targets || []));
  });
}

function enqueueStorage(task) {
  const next = storageQueue.then(task, task);
  storageQueue = next.catch(() => {});
  return next;
}

function enqueueControl(task) {
  const next = controlQueue.then(task, task);
  controlQueue = next.catch(() => {});
  return next;
}

async function readState() {
  const stored = await chrome.storage.local.get(STATE_KEY);
  return { ...makeDefaultState(), ...(stored[STATE_KEY] || {}) };
}

async function updateState(mutator) {
  return enqueueStorage(async () => {
    const state = await readState();
    const next = await mutator(state) || state;
    await chrome.storage.local.set({ [STATE_KEY]: next });
    await updateBadge(next);
    return next;
  });
}

async function updateBadge(state) {
  if (state.active) {
    await chrome.action.setBadgeBackgroundColor({ color: '#b42318' });
    await chrome.action.setBadgeText({ text: 'REC' });
    return;
  }
  await chrome.action.setBadgeText({ text: '' });
}

async function appendRecord(record) {
  return enqueueStorage(async () => {
    const state = await readState();
    if (!state.active || !state.sessionId) return false;

    const sequence = state.sequence + 1;
    const complete = {
      ...record,
      sessionId: state.sessionId,
      sequence,
      capturedAt: record.capturedAt || new Date().toISOString(),
    };
    const bytes = estimateRecordBytes(complete);

    if (state.byteCount + bytes > MAX_SESSION_BYTES) {
      const limited = {
        ...state,
        active: false,
        limitReached: true,
        stoppedAt: new Date().toISOString(),
        statusMessage: 'Достигнут лимит 250 MB. Экспортируйте запись.',
      };
      await chrome.storage.local.set({ [STATE_KEY]: limited });
      await updateBadge(limited);
      void detachAllTabs();
      return false;
    }

    const key = `${RECORD_PREFIX}${state.sessionId}:${String(sequence).padStart(8, '0')}`;
    const isError = complete.kind === 'error'
      || (complete.response && Number(complete.response.status) >= 400);
    const next = {
      ...state,
      sequence,
      recordCount: state.recordCount + 1,
      byteCount: state.byteCount + bytes,
      errorCount: state.errorCount + (isError ? 1 : 0),
      pageCount: state.pageCount + (complete.kind === 'navigation' ? 1 : 0),
      statusMessage: attachedTabs.size
        ? `Запись активна: вкладок ${attachedTabs.size}`
        : 'Запись активна. Откройте рабочую страницу.',
    };
    await chrome.storage.local.set({ [key]: complete, [STATE_KEY]: next });
    await updateBadge(next);
    return true;
  });
}

function requestKey(tabId, requestId) {
  return `${tabId}:${requestId}`;
}

async function attachTab(tab) {
  if (!tab || !Number.isInteger(tab.id) || !isCapturePageUrl(tab.url)) return false;
  const state = await readState();
  if (!state.active || attachedTabs.has(tab.id)) return false;

  const target = { tabId: tab.id };
  try {
    await debuggerAttach(target);
    await debuggerCommand(target, 'Network.enable', {
      maxTotalBufferSize: MAX_RESPONSE_BODY_BYTES * 2,
      maxResourceBufferSize: MAX_RESPONSE_BODY_BYTES,
      maxPostDataSize: MAX_RESPONSE_BODY_BYTES,
    });
    await debuggerCommand(target, 'Page.enable');
    await debuggerCommand(target, 'Runtime.enable');
    await debuggerCommand(target, 'Log.enable');
    attachedTabs.add(tab.id);
    await updateState(current => ({
      ...current,
      attachedTabIds: Array.from(attachedTabs),
      statusMessage: `Запись активна: вкладок ${attachedTabs.size}`,
    }));
    await appendRecord({
      kind: 'navigation',
      tabId: tab.id,
      category: 'page',
      page: {
        url: sanitizeUrl(tab.url),
        title: sanitizeString(tab.title || ''),
        transition: 'attached',
      },
    });
    return true;
  } catch (error) {
    await debuggerDetach(target);
    await updateState(current => ({
      ...current,
      errorCount: current.errorCount + 1,
      statusMessage: `Не удалось подключить вкладку: ${sanitizeString(error.message)}`,
    }));
    return false;
  }
}

async function attachExistingWorkTabs() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.filter(tab => isCapturePageUrl(tab.url)).map(tab => attachTab(tab)));
}

async function detachTab(tabId) {
  if (!attachedTabs.delete(tabId)) return;
  for (const key of Array.from(pendingRequests.keys())) {
    if (key.startsWith(`${tabId}:`)) pendingRequests.delete(key);
  }
  for (const key of Array.from(webSockets.keys())) {
    if (key.startsWith(`${tabId}:`)) webSockets.delete(key);
  }
  await debuggerDetach({ tabId });
  await updateState(state => ({ ...state, attachedTabIds: Array.from(attachedTabs) }));
}

async function detachAllTabs() {
  const tabIds = Array.from(attachedTabs);
  attachedTabs.clear();
  await Promise.all(tabIds.map(tabId => debuggerDetach({ tabId })));
  await updateState(state => ({ ...state, attachedTabIds: [] }));
}

async function startCapture() {
  return enqueueControl(async () => {
    const current = await readState();
    if (current.active) return current;
    const next = {
      ...makeDefaultState(),
      active: true,
      sessionId: createSessionId(),
      startedAt: new Date().toISOString(),
      statusMessage: 'Запись активна. Откройте SISU, FSK или PL Waystation.',
    };
    await chrome.storage.local.set({ [STATE_KEY]: next });
    await updateBadge(next);
    await attachExistingWorkTabs();
    return readState();
  });
}

async function stopCapture() {
  return enqueueControl(async () => {
    const stopped = await updateState(state => ({
      ...state,
      active: false,
      stoppedAt: new Date().toISOString(),
      attachedTabIds: [],
      statusMessage: 'Запись остановлена. Можно экспортировать JSON.',
    }));
    const tabIds = Array.from(attachedTabs);
    attachedTabs.clear();
    await Promise.all(tabIds.map(tabId => debuggerDetach({ tabId })));
    return stopped;
  });
}

async function clearCaptureData() {
  await stopCapture();
  return enqueueControl(async () => {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter(key => key.startsWith(RECORD_PREFIX));
    for (let index = 0; index < keys.length; index += 500) {
      await chrome.storage.local.remove(keys.slice(index, index + 500));
    }
    const state = makeDefaultState();
    await chrome.storage.local.set({ [STATE_KEY]: state });
    await updateBadge(state);
    return state;
  });
}

async function captureHttpResponse(tabId, requestId) {
  const key = requestKey(tabId, requestId);
  const pending = pendingRequests.get(key);
  pendingRequests.delete(key);
  if (!pending || !pending.response || !isAllowedNetworkUrl(pending.url)) return;

  let responseBody = null;
  let bodyOmitted = null;
  if (CAPTURE_TYPES_WITH_BODY.has(pending.type) && isTextResponse(pending.response.mimeType)) {
    try {
      const result = await debuggerCommand({ tabId }, 'Network.getResponseBody', { requestId });
      if (result.base64Encoded) {
        bodyOmitted = 'base64/binary response';
      } else if (new TextEncoder().encode(result.body || '').byteLength > MAX_RESPONSE_BODY_BYTES) {
        bodyOmitted = 'response exceeds 20 MB';
      } else {
        responseBody = sanitizeBodyText(result.body, pending.response.mimeType);
      }
    } catch (error) {
      bodyOmitted = sanitizeString(error.message);
    }
  }

  await appendRecord({
    kind: 'http',
    tabId,
    category: classifyCapture(pending.url, pending.documentUrl),
    pageUrl: sanitizeUrl(pending.documentUrl),
    request: {
      url: sanitizeUrl(pending.url),
      method: pending.method,
      resourceType: pending.type,
      headers: sanitizeHeaders(pending.requestHeaders),
      body: sanitizeBodyText(pending.postData, pending.requestContentType),
    },
    response: {
      status: pending.response.status,
      statusText: sanitizeString(pending.response.statusText || ''),
      mimeType: pending.response.mimeType || '',
      headers: sanitizeHeaders(pending.response.headers),
      body: responseBody,
      bodyOmitted,
    },
  });
}

async function handleDebuggerEvent(source, method, params) {
  const tabId = source.tabId;
  if (!Number.isInteger(tabId)) return;

  if (method === 'Network.requestWillBeSent') {
    const type = params.type || '';
    const url = params.request && params.request.url;
    if (!isCapturableResourceType(type) || !isAllowedNetworkUrl(url)) return;
    pendingRequests.set(requestKey(tabId, params.requestId), {
      url,
      method: params.request.method,
      type,
      documentUrl: params.documentURL || '',
      postData: params.request.postData || null,
      requestHeaders: params.request.headers || {},
      requestContentType: params.request.headers && (params.request.headers['content-type'] || params.request.headers['Content-Type']) || '',
      response: null,
    });
    return;
  }

  if (method === 'Network.responseReceived') {
    const key = requestKey(tabId, params.requestId);
    const pending = pendingRequests.get(key);
    if (!pending) return;
    pending.type = params.type || pending.type;
    pending.response = {
      status: params.response.status,
      statusText: params.response.statusText,
      mimeType: params.response.mimeType,
      headers: params.response.headers || {},
    };
    return;
  }

  if (method === 'Network.loadingFinished') {
    await captureHttpResponse(tabId, params.requestId);
    return;
  }

  if (method === 'Network.loadingFailed') {
    const key = requestKey(tabId, params.requestId);
    const pending = pendingRequests.get(key);
    pendingRequests.delete(key);
    if (!pending) return;
    await appendRecord({
      kind: 'error',
      tabId,
      category: classifyCapture(pending.url, pending.documentUrl),
      pageUrl: sanitizeUrl(pending.documentUrl),
      request: {
        url: sanitizeUrl(pending.url),
        method: pending.method,
        resourceType: pending.type,
      },
      error: {
        text: sanitizeString(params.errorText || 'Network request failed'),
        canceled: Boolean(params.canceled),
        blockedReason: sanitizeString(params.blockedReason || ''),
      },
    });
    return;
  }

  if (method === 'Network.webSocketCreated') {
    if (isAllowedNetworkUrl(params.url)) {
      webSockets.set(requestKey(tabId, params.requestId), params.url);
    }
    return;
  }

  if (method === 'Network.webSocketFrameSent' || method === 'Network.webSocketFrameReceived') {
    const url = webSockets.get(requestKey(tabId, params.requestId));
    const frame = params.response || {};
    if (!url || frame.opcode !== 1) return;
    const payloadBytes = new TextEncoder().encode(frame.payloadData || '').byteLength;
    await appendRecord({
      kind: 'websocket',
      tabId,
      category: classifyCapture(url),
      direction: method.endsWith('Sent') ? 'sent' : 'received',
      url: sanitizeUrl(url),
      payload: payloadBytes <= MAX_RESPONSE_BODY_BYTES
        ? sanitizeBodyText(frame.payloadData, 'application/json')
        : null,
      payloadOmitted: payloadBytes > MAX_RESPONSE_BODY_BYTES ? 'message exceeds 20 MB' : null,
    });
    return;
  }

  if (method === 'Network.webSocketClosed') {
    webSockets.delete(requestKey(tabId, params.requestId));
    return;
  }

  if (method === 'Network.eventSourceMessageReceived') {
    const pending = pendingRequests.get(requestKey(tabId, params.requestId));
    if (!pending) return;
    await appendRecord({
      kind: 'event-source',
      tabId,
      category: classifyCapture(pending.url, pending.documentUrl),
      url: sanitizeUrl(pending.url),
      eventName: sanitizeString(params.eventName || ''),
      eventId: sanitizeString(params.eventId || ''),
      data: sanitizeBodyText(params.data, 'application/json'),
    });
    return;
  }

  if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId && isCapturePageUrl(params.frame.url)) {
    await appendRecord({
      kind: 'navigation',
      tabId,
      category: 'page',
      page: {
        url: sanitizeUrl(params.frame.url),
        transition: 'document',
      },
    });
    return;
  }

  if (method === 'Page.navigatedWithinDocument' && isCapturePageUrl(params.url)) {
    await appendRecord({
      kind: 'navigation',
      tabId,
      category: 'page',
      page: {
        url: sanitizeUrl(params.url),
        transition: 'spa',
      },
    });
    return;
  }

  if (method === 'Runtime.exceptionThrown') {
    const details = params.exceptionDetails || {};
    await appendRecord({
      kind: 'error',
      tabId,
      category: 'browser-runtime',
      error: {
        text: sanitizeString(details.text || details.exception?.description || 'JavaScript exception'),
        url: sanitizeUrl(details.url || ''),
        lineNumber: details.lineNumber,
        columnNumber: details.columnNumber,
      },
    });
    return;
  }

  if (method === 'Log.entryAdded' && params.entry && ['error', 'warning'].includes(params.entry.level)) {
    await appendRecord({
      kind: 'error',
      tabId,
      category: 'browser-log',
      error: {
        level: params.entry.level,
        text: sanitizeString(params.entry.text || ''),
        url: sanitizeUrl(params.entry.url || ''),
      },
    });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = message && message.action;
  const operation = action === 'capture:start'
    ? startCapture()
    : action === 'capture:stop'
      ? stopCapture()
      : action === 'capture:clear'
        ? clearCaptureData()
        : action === 'capture:state'
          ? readState()
          : Promise.resolve({ ok: false, error: 'Unknown action' });

  operation
    .then(state => sendResponse({ ok: true, state }))
    .catch(error => sendResponse({ ok: false, error: sanitizeString(error.message) }));
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url) return;
  void enqueueControl(() => isCapturePageUrl(changeInfo.url) ? attachTab(tab) : detachTab(tabId));
});

chrome.tabs.onRemoved.addListener(tabId => {
  attachedTabs.delete(tabId);
  for (const key of Array.from(pendingRequests.keys())) {
    if (key.startsWith(`${tabId}:`)) pendingRequests.delete(key);
  }
  for (const key of Array.from(webSockets.keys())) {
    if (key.startsWith(`${tabId}:`)) webSockets.delete(key);
  }
  void updateState(state => ({ ...state, attachedTabIds: Array.from(attachedTabs) }));
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  void handleDebuggerEvent(source, method, params).catch(error => {
    void appendRecord({
      kind: 'error',
      tabId: source.tabId,
      category: 'capture-extension',
      error: { text: sanitizeString(error.message), method },
    });
  });
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (!Number.isInteger(source.tabId)) return;
  attachedTabs.delete(source.tabId);
  void updateState(state => ({
    ...state,
    attachedTabIds: Array.from(attachedTabs),
    statusMessage: state.active
      ? `Вкладка отключена (${sanitizeString(reason)}). Не открывайте DevTools во время записи.`
      : state.statusMessage,
  }));
});

chrome.runtime.onInstalled.addListener(() => {
  void readState().then(updateBadge);
});

void readState().then(async state => {
  await updateBadge(state);
  if (state.active) {
    const targets = await debuggerTargets();
    const expected = new Set(state.attachedTabIds || []);
    for (const target of targets) {
      if (target.attached && Number.isInteger(target.tabId) && expected.has(target.tabId)) {
        attachedTabs.add(target.tabId);
      }
    }
    await attachExistingWorkTabs();
  }
});
