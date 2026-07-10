const STATE_KEY = 'captureState';
const RECORD_PREFIX = 'captureRecord:';
let hasStoredRecords = false;

const elements = {
  statusDot: document.querySelector('#statusDot'),
  statusTitle: document.querySelector('#statusTitle'),
  statusMessage: document.querySelector('#statusMessage'),
  recordCount: document.querySelector('#recordCount'),
  pageCount: document.querySelector('#pageCount'),
  errorCount: document.querySelector('#errorCount'),
  byteCount: document.querySelector('#byteCount'),
  startButton: document.querySelector('#startButton'),
  stopButton: document.querySelector('#stopButton'),
  exportButton: document.querySelector('#exportButton'),
  clearButton: document.querySelector('#clearButton'),
  operationMessage: document.querySelector('#operationMessage'),
};

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function renderState(state = {}) {
  const active = Boolean(state.active);
  elements.statusDot.classList.toggle('active', active);
  elements.statusTitle.textContent = active ? 'Идёт запись' : 'Запись остановлена';
  elements.statusMessage.textContent = state.statusMessage || 'Откройте SISU, FSK или PL Waystation и нажмите «Начать».';
  elements.recordCount.textContent = state.recordCount || 0;
  elements.pageCount.textContent = state.pageCount || 0;
  elements.errorCount.textContent = state.errorCount || 0;
  elements.byteCount.textContent = formatBytes(state.byteCount);
  elements.startButton.disabled = active;
  elements.stopButton.disabled = !active;
  elements.exportButton.disabled = !hasStoredRecords;
  elements.clearButton.disabled = active;
}

function sendMessage(action) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action }, response => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else if (!response || !response.ok) reject(new Error(response?.error || 'Нет ответа от расширения'));
      else resolve(response.state);
    });
  });
}

async function runAction(action, pendingMessage) {
  elements.operationMessage.textContent = pendingMessage;
  try {
    const state = await sendMessage(action);
    if (action === 'capture:clear') hasStoredRecords = false;
    renderState(state);
    elements.operationMessage.textContent = '';
  } catch (error) {
    elements.operationMessage.textContent = error.message;
  }
}

async function exportCapture() {
  elements.operationMessage.textContent = 'Формирую JSON…';
  try {
    const all = await chrome.storage.local.get(null);
    const records = Object.entries(all)
      .filter(([key]) => key.startsWith(RECORD_PREFIX))
      .map(([, value]) => value)
      .sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)) || a.sequence - b.sequence);
    if (!records.length) throw new Error('Нет записанных данных');

    const state = all[STATE_KEY] || {};
    const payload = {
      format: 'qulista-work-capture/v2',
      exportedAt: new Date().toISOString(),
      safety: {
        authenticationTrafficExcluded: true,
        authorizationHeadersRedacted: true,
        cookiesRedacted: true,
        jwtRedacted: true,
        binaryAndStaticAssetsExcluded: true,
      },
      currentSession: state,
      records,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const objectUrl = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await chrome.downloads.download({
      url: objectUrl,
      filename: `qulista-work-capture-${stamp}.json`,
      saveAs: true,
    });
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    elements.operationMessage.textContent = `Экспортировано записей: ${records.length}`;
  } catch (error) {
    elements.operationMessage.textContent = error.message;
  }
}

elements.startButton.addEventListener('click', () => runAction('capture:start', 'Запускаю запись…'));
elements.stopButton.addEventListener('click', () => runAction('capture:stop', 'Останавливаю запись…'));
elements.exportButton.addEventListener('click', exportCapture);
elements.clearButton.addEventListener('click', async () => {
  if (!confirm('Удалить все накопленные записи после экспорта?')) return;
  await runAction('capture:clear', 'Очищаю записи…');
});

chrome.storage.onChanged.addListener(changes => {
  if (Object.keys(changes).some(key => key.startsWith(RECORD_PREFIX) && changes[key].newValue)) {
    hasStoredRecords = true;
  }
  if (changes[STATE_KEY]) renderState(changes[STATE_KEY].newValue);
});

void chrome.storage.local.get(null).then(result => {
  hasStoredRecords = Object.keys(result).some(key => key.startsWith(RECORD_PREFIX));
  renderState(result[STATE_KEY]);
});
