(function () {
  'use strict';

  const ACCESS_KEY = 'qulista_v2_access_key';
  const LANGUAGE_KEY = 'qulista_v2_language';
  const SISU_BEARER_KEY = 'qulista_v2_sisu_bearer';
  const SISU_CENTER_KEY = 'qulista_v2_sisu_center';
  const SISU_BRAND_KEY = 'qulista_v2_sisu_brand';
  const messages = {
    uk: {
      overview: 'Огляд', blocked: 'Заблоковані', queue: 'Черга', history: 'Історія', settings: 'Налаштування',
      liveWorkspace: 'Жива робоча область', overviewTitle: 'Стан сортування', reload: 'Оновити вигляд', refreshSisu: 'Оновити SISU', stations: 'PTL станції',
      candidates: 'Кандидати', freshRunner: 'свіжий Runner', manualOnly: 'лише вручну', activeAssignments: 'Активні видачі',
      reservedPtl: 'PTL зарезервовано', ptlBoard: 'PTL дошка', ptlBoardHint: 'Один узгоджений знімок', readyCandidates: 'Готові кандидати',
      queueExplicit: 'Додайте до черги явно', exceptionDesk: 'Контроль винятків', blockedTitle: 'Заблоковані квадранти', reason: 'Причина',
      containerNotParked: 'Контейнер не припарковано', missingItems: 'Бракує товару', containerDisappeared: 'Контейнер зник', missingQty: 'Бракує',
      addBlock: 'Додати блок', handoffDesk: 'Видача роботи', queueTitle: 'Черга та сортувальники', confirmSorter: 'Підтвердити RFID → POZ',
      name: 'Імʼя', saveMapping: 'Зберегти', issueWork: 'Видати наступний QU', issue: 'Видати', manualQueue: 'Ручна черга', assignments: 'Видачі',
      auditTrail: 'Аудит переходів', historyTitle: 'Історія v2', settingsTitle: 'Система', refreshStatus: 'Статус оновлення', storage: 'Сховище',
      accessTitle: 'Доступ до QuLISTA v2', accessHint: 'Введіть мережевий ключ для цієї вкладки.', accessKey: 'Ключ доступу', enter: 'Увійти',
      connected: 'Робочий знімок актуальний', idle: 'Очікування першого оновлення', error: 'Джерело недоступне', empty: 'Немає записів',
      addQueue: 'До черги', remove: 'Видалити', ready: 'Готово до досортування', blockedStatus: 'Заблоковано', complete: 'Завершити', release: 'Повернути',
      saved: 'Збережено', issued: 'Роботу видано', conflict: 'Стан змінився — дані оновлено', accessDenied: 'Невірний ключ доступу',
      active: 'Активна', stationEmpty: 'Вільна', stationError: 'Помилка', queued: 'У черзі', completed: 'Завершено', released: 'Повернено',
      migration: 'Міграція', importV1: 'Імпорт експорту QuLISTA v1', importV1Hint: 'Працює лише для порожньої бази v2. Історія перевірок і raw-дані не переносяться.',
      exportFile: 'JSON export v1', import: 'Імпортувати', imported: 'Дані v1 імпортовано', fileTooLarge: 'Файл завеликий (максимум 12 MB)',
      liveSources: 'Живі джерела', sisuConnection: 'SISU та Runner', sisuHint: 'Bearer зберігається лише в цій вкладці. Один refresh перевіряє повний PTL snapshot і двічі читає Runner.',
      disconnect: 'Відключити', sisuRefreshed: 'SISU та Runner оновлено', sisuTokenRequired: 'Вставте дійсний SISU Bearer', sisuDisconnected: 'SISU відключено для цієї вкладки',
    },
    pl: {
      overview: 'Przegląd', blocked: 'Zablokowane', queue: 'Kolejka', history: 'Historia', settings: 'Ustawienia',
      liveWorkspace: 'Aktywny obszar pracy', overviewTitle: 'Stan sortowania', reload: 'Odśwież widok', refreshSisu: 'Odśwież SISU', stations: 'Stacje PTL', candidates: 'Kandydaci',
      freshRunner: 'świeży Runner', manualOnly: 'tylko ręcznie', activeAssignments: 'Aktywne wydania', reservedPtl: 'PTL zarezerwowane', ptlBoard: 'Tablica PTL',
      ptlBoardHint: 'Jeden spójny snapshot', readyCandidates: 'Gotowi kandydaci', queueExplicit: 'Dodaj jawnie do kolejki', exceptionDesk: 'Obsługa wyjątków',
      blockedTitle: 'Zablokowane kwadranty', reason: 'Powód', containerNotParked: 'Kontener nie zaparkował', missingItems: 'Brak towaru',
      containerDisappeared: 'Kontener zniknął', missingQty: 'Brakuje', addBlock: 'Dodaj blokadę', handoffDesk: 'Wydawanie pracy', queueTitle: 'Kolejka i sorterzy',
      confirmSorter: 'Potwierdź RFID → POZ', name: 'Imię', saveMapping: 'Zapisz', issueWork: 'Wydaj następne QU', issue: 'Wydaj', manualQueue: 'Kolejka ręczna',
      assignments: 'Wydania', auditTrail: 'Audyt przejść', historyTitle: 'Historia v2', settingsTitle: 'System', refreshStatus: 'Status odświeżenia', storage: 'Magazyn',
      accessTitle: 'Dostęp do QuLISTA v2', accessHint: 'Wpisz klucz sieciowy dla tej karty.', accessKey: 'Klucz dostępu', enter: 'Wejdź', connected: 'Snapshot jest aktualny',
      idle: 'Oczekiwanie na pierwsze odświeżenie', error: 'Źródło niedostępne', empty: 'Brak wpisów', addQueue: 'Do kolejki', remove: 'Usuń',
      ready: 'Gotowy do dosortowania', blockedStatus: 'Zablokowany', complete: 'Zakończ', release: 'Zwróć', saved: 'Zapisano', issued: 'Wydano pracę',
      conflict: 'Stan się zmienił — dane odświeżono', accessDenied: 'Nieprawidłowy klucz', active: 'Aktywna', stationEmpty: 'Wolna', stationError: 'Błąd',
      queued: 'W kolejce', completed: 'Zakończone', released: 'Zwrócone',
      migration: 'Migracja', importV1: 'Import eksportu QuLISTA v1', importV1Hint: 'Działa tylko dla pustej bazy v2. Historia kontroli i raw dane nie są przenoszone.',
      exportFile: 'JSON export v1', import: 'Importuj', imported: 'Dane v1 zaimportowane', fileTooLarge: 'Plik jest za duży (maksymalnie 12 MB)',
      liveSources: 'Źródła live', sisuConnection: 'SISU i Runner', sisuHint: 'Bearer jest przechowywany tylko w tej karcie. Jeden refresh sprawdza pełny snapshot PTL i dwa razy czyta Runner.',
      disconnect: 'Rozłącz', sisuRefreshed: 'SISU i Runner odświeżone', sisuTokenRequired: 'Wklej prawidłowy SISU Bearer', sisuDisconnected: 'SISU odłączone w tej karcie',
    },
    ru: {
      overview: 'Обзор', blocked: 'Заблокированные', queue: 'Очередь', history: 'История', settings: 'Настройки',
      liveWorkspace: 'Живая рабочая область', overviewTitle: 'Состояние сортировки', reload: 'Обновить вид', refreshSisu: 'Обновить SISU', stations: 'Станции PTL', candidates: 'Кандидаты',
      freshRunner: 'свежий Runner', manualOnly: 'только вручную', activeAssignments: 'Активные выдачи', reservedPtl: 'PTL зарезервирован', ptlBoard: 'Доска PTL',
      ptlBoardHint: 'Один согласованный снимок', readyCandidates: 'Готовые кандидаты', queueExplicit: 'Добавьте в очередь явно', exceptionDesk: 'Контроль исключений',
      blockedTitle: 'Заблокированные квадранты', reason: 'Причина', containerNotParked: 'Контейнер не припаркован', missingItems: 'Не хватает товара',
      containerDisappeared: 'Контейнер исчез', missingQty: 'Не хватает', addBlock: 'Добавить блок', handoffDesk: 'Выдача работы', queueTitle: 'Очередь и сортировщики',
      confirmSorter: 'Подтвердить RFID → POZ', name: 'Имя', saveMapping: 'Сохранить', issueWork: 'Выдать следующий QU', issue: 'Выдать', manualQueue: 'Ручная очередь',
      assignments: 'Выдачи', auditTrail: 'Аудит переходов', historyTitle: 'История v2', settingsTitle: 'Система', refreshStatus: 'Статус обновления', storage: 'Хранилище',
      accessTitle: 'Доступ к QuLISTA v2', accessHint: 'Введите сетевой ключ для этой вкладки.', accessKey: 'Ключ доступа', enter: 'Войти', connected: 'Рабочий снимок актуален',
      idle: 'Ожидание первого обновления', error: 'Источник недоступен', empty: 'Нет записей', addQueue: 'В очередь', remove: 'Удалить',
      ready: 'Готово к досортировке', blockedStatus: 'Заблокировано', complete: 'Завершить', release: 'Вернуть', saved: 'Сохранено', issued: 'Работа выдана',
      conflict: 'Состояние изменилось — данные обновлены', accessDenied: 'Неверный ключ доступа', active: 'Активна', stationEmpty: 'Свободна', stationError: 'Ошибка',
      queued: 'В очереди', completed: 'Завершено', released: 'Возвращено',
      migration: 'Миграция', importV1: 'Импорт экспорта QuLISTA v1', importV1Hint: 'Работает только для пустой базы v2. История проверок и raw-данные не переносятся.',
      exportFile: 'JSON export v1', import: 'Импортировать', imported: 'Данные v1 импортированы', fileTooLarge: 'Файл слишком большой (максимум 12 MB)',
      liveSources: 'Живые источники', sisuConnection: 'SISU и Runner', sisuHint: 'Bearer хранится только в этой вкладке. Один refresh проверяет полный снимок PTL и дважды читает Runner.',
      disconnect: 'Отключить', sisuRefreshed: 'SISU и Runner обновлены', sisuTokenRequired: 'Вставьте корректный SISU Bearer', sisuDisconnected: 'SISU отключён для этой вкладки',
    },
  };

  let language = localStorage.getItem(LANGUAGE_KEY) || 'uk';
  if (!messages[language]) language = 'uk';
  let snapshot = null;
  let historyLoaded = false;
  let toastTimer = null;

  const $ = selector => document.querySelector(selector);
  const t = key => messages[language][key] || messages.uk[key] || key;
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  };

  function showToast(message, isError = false) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.toggle('is-error', isError);
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2800);
  }

  function accessKey() {
    try { return sessionStorage.getItem(ACCESS_KEY) || ''; } catch { return ''; }
  }

  async function api(path, options = {}) {
    const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
    if (accessKey()) headers['X-QuLISTA-Access-Key'] = accessKey();
    const response = await fetch(path, { ...options, headers, cache: 'no-store' });
    const body = await response.json().catch(() => ({ ok: false, error: { code: 'invalid_response' } }));
    if (response.status === 401) {
      $('#accessLayer').hidden = false;
      $('#accessKey').focus();
      throw new Error('access_required');
    }
    if (!response.ok) {
      const error = new Error(body.error?.code || 'request_failed');
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  async function loadState() {
    try {
      snapshot = await api('/api/v2/state');
      render();
      $('#accessLayer').hidden = true;
      document.body.dataset.ready = 'true';
    } catch (error) {
      if (error.message !== 'access_required') showToast(error.message, true);
    }
  }

  async function command(type, payload) {
    if (!snapshot) return;
    try {
      snapshot = await api('/api/v2/commands', {
        method: 'POST',
        body: JSON.stringify({ type, expectedRevision: snapshot.revision, payload }),
      });
      render();
    } catch (error) {
      if (error.status === 409 && error.body?.error?.code === 'revision_conflict') {
        await loadState();
        showToast(t('conflict'), true);
      } else if (error.message !== 'access_required') {
        showToast(error.message, true);
      }
      throw error;
    }
  }

  function readSessionValue(key) {
    try { return sessionStorage.getItem(key) || ''; } catch { return ''; }
  }

  function writeSessionValue(key, value) {
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch {}
  }

  async function refreshSisu() {
    const authorization = $('#sisuBearer').value.trim();
    const ffmCenterCode = $('#sisuCenter').value.trim().toUpperCase();
    const brandName = $('#sisuBrand').value.trim().toUpperCase();
    if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) {
      showToast(t('sisuTokenRequired'), true);
      $('#sisuBearer').focus();
      return false;
    }
    writeSessionValue(SISU_BEARER_KEY, authorization);
    localStorage.setItem(SISU_CENTER_KEY, ffmCenterCode);
    localStorage.setItem(SISU_BRAND_KEY, brandName);
    try {
      snapshot = await api('/api/v2/refresh', {
        method: 'POST',
        headers: { 'X-QuLISTA-SISU-Authorization': authorization },
        body: JSON.stringify({ ffmCenterCode, brandName }),
      });
      render();
      showToast(t('sisuRefreshed'));
      return true;
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        writeSessionValue(SISU_BEARER_KEY, '');
        $('#sisuBearer').value = '';
      }
      if (error.message !== 'access_required') showToast(error.message, true);
      return false;
    }
  }

  function applyLanguage() {
    document.documentElement.lang = language;
    document.querySelectorAll('[data-i18n]').forEach(element => { element.textContent = t(element.dataset.i18n); });
    $('#languageSelect').value = language;
  }

  function emptyState() {
    return node('div', 'empty-state', t('empty'));
  }

  function renderMetrics() {
    const work = snapshot.work;
    const activeStations = work.dashboard.filter(item => item.status === 'active').length;
    const activeAssignments = work.assignments.filter(item => item.status === 'assigned').length;
    $('#metricStations').textContent = work.dashboard.length;
    $('#metricStationsMeta').textContent = `${activeStations} ${t('active').toLowerCase()}`;
    $('#metricCandidates').textContent = work.parking.filter(item => item.readyForQueue).length;
    $('#metricBlocked').textContent = work.blocked.length;
    $('#metricReadyBlocked').textContent = `${work.blocked.filter(item => item.readyForResort).length} ready`;
    $('#metricQueue').textContent = work.queue.length;
    $('#metricAssignments').textContent = activeAssignments;
    $('#blockedNavCount').textContent = work.blocked.length;
    $('#queueNavCount').textContent = work.queue.length;
  }

  function stationStatus(item) {
    if (item.status === 'active') return t('active');
    if (item.status === 'empty') return t('stationEmpty');
    return t('stationError');
  }

  function renderStations() {
    const list = $('#stationList');
    const query = $('#stationSearch').value.trim().toUpperCase();
    const items = snapshot.work.dashboard.filter(item => !query || [item.ptl, item.qu, ...(item.users || [])].some(value => String(value || '').toUpperCase().includes(query)));
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const row = node('article', 'station-row');
      row.dataset.status = item.status;
      row.append(node('i', 'status-rail'));
      row.append(node('strong', 'station-code', item.ptl));
      const progress = node('div', 'station-progress');
      progress.append(node('span', 'station-state', `${stationStatus(item)}${item.qu ? ` · ${item.qu}` : ''}`));
      const track = node('span', 'progress-track');
      const fill = node('i');
      const total = Number(item.total) || 0;
      fill.style.width = `${total > 0 ? Math.min(100, Math.round((Number(item.sorted) || 0) / total * 100)) : 0}%`;
      track.append(fill); progress.append(track); row.append(progress);
      row.append(node('span', 'station-users', (item.users || []).join(', ') || '—'));
      row.append(node('span', 'freshness', item.observedAt ? new Date(item.observedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'));
      fragment.append(row);
    }
    list.replaceChildren(items.length ? fragment : emptyState());
  }

  function renderCandidates() {
    const list = $('#candidateList');
    const queued = new Set(snapshot.work.queue.map(item => item.qu));
    const candidates = snapshot.work.parking.filter(item => item.readyForQueue);
    const fragment = document.createDocumentFragment();
    for (const item of candidates) {
      const card = node('article', 'candidate-card');
      const body = node('div'); body.append(node('strong', 'mono', item.qu));
      body.append(node('p', '', `${item.parkedContainers}/${item.containersTotal} · ${item.parkingPhase}`));
      const button = node('button', 'button button--primary button--small', queued.has(item.qu) ? t('queued') : t('addQueue'));
      button.type = 'button'; button.dataset.action = 'queue-add'; button.disabled = queued.has(item.qu);
      button.addEventListener('click', () => command('queue.add', { qu: item.qu }).catch(() => {}));
      card.append(body, button); fragment.append(card);
    }
    list.replaceChildren(candidates.length ? fragment : emptyState());
  }

  function renderBlocked() {
    const list = $('#blockedList');
    const fragment = document.createDocumentFragment();
    for (const item of snapshot.work.blocked) {
      const row = node('article', 'record-row');
      const code = node('div'); code.append(node('strong', 'mono', item.qu)); code.append(node('p', '', item.ptl));
      const reason = node('div'); reason.append(node('strong', '', t(item.reason === 'container_not_parked' ? 'containerNotParked' : item.reason === 'missing_items' ? 'missingItems' : 'containerDisappeared'))); reason.append(node('p', '', item.physicalPtl || item.ptl));
      row.append(code, reason, node('span', `record-row__status ${item.readyForResort ? '' : 'is-warning'}`, item.readyForResort ? t('ready') : t('blockedStatus')));
      const actions = node('div', 'record-actions'); const remove = node('button', 'button button--danger button--small', t('remove')); remove.type = 'button';
      remove.addEventListener('click', () => command('blocked.remove', { id: item.id }).catch(() => {})); actions.append(remove); row.append(actions); fragment.append(row);
    }
    list.replaceChildren(snapshot.work.blocked.length ? fragment : emptyState());
  }

  function renderQueue() {
    const queueList = $('#queueList');
    const queueFragment = document.createDocumentFragment();
    snapshot.work.queue.forEach((item, index) => {
      const row = node('article', 'record-row');
      const code = node('div'); code.append(node('strong', 'mono', item.qu)); code.append(node('p', '', `#${item.queuePosition}`));
      row.append(code, node('span', 'record-row__status', t('queued')), node('span', '', item.createdAt ? new Date(item.createdAt).toLocaleString() : '—'));
      const actions = node('div', 'record-actions');
      for (const [label, position] of [['↑', index], ['↓', index + 2]]) {
        const move = node('button', 'button button--small', label); move.type = 'button'; move.disabled = position < 1 || position > snapshot.work.queue.length;
        move.setAttribute('aria-label', label === '↑' ? 'Move up' : 'Move down'); move.addEventListener('click', () => command('queue.move', { id: item.id, position }).catch(() => {})); actions.append(move);
      }
      row.append(actions); queueFragment.append(row);
    });
    queueList.replaceChildren(snapshot.work.queue.length ? queueFragment : emptyState());

    const assignmentList = $('#assignmentList');
    const assignmentFragment = document.createDocumentFragment();
    for (const item of snapshot.work.assignments) {
      const row = node('article', 'record-row');
      const code = node('div'); code.append(node('strong', 'mono', item.qu)); code.append(node('p', '', item.actualPtl));
      const sorter = node('div'); sorter.append(node('strong', '', item.assignedToPoz)); sorter.append(node('p', '', item.assignedToRfid ? `RFID ••••${item.assignedToRfid.slice(-4)}` : '—'));
      row.append(code, sorter, node('span', `record-row__status ${item.status === 'assigned' ? '' : 'is-warning'}`, t(item.status)));
      const actions = node('div', 'record-actions');
      if (item.status === 'assigned') {
        const complete = node('button', 'button button--primary button--small', t('complete')); complete.type = 'button'; complete.addEventListener('click', () => command('assignment.complete', { id: item.id }).catch(() => {}));
        const release = node('button', 'button button--quiet button--small', t('release')); release.type = 'button'; release.addEventListener('click', () => command('assignment.release', { id: item.id }).catch(() => {})); actions.append(complete, release);
      }
      row.append(actions); assignmentFragment.append(row);
    }
    assignmentList.replaceChildren(snapshot.work.assignments.length ? assignmentFragment : emptyState());
  }

  function renderRuntime() {
    const status = snapshot.refresh?.status || 'idle';
    $('#runtimeSignal').dataset.state = status;
    $('#runtimeLabel').textContent = t(status === 'ok' ? 'connected' : status === 'idle' ? 'idle' : 'error');
    $('#revisionLabel').textContent = `R${snapshot.revision}`;
    $('#settingsRuntime').textContent = snapshot.runtimeId || '—';
    $('#settingsRevision').textContent = String(snapshot.revision);
    $('#settingsRefresh').textContent = status;
  }

  function render() {
    if (!snapshot) return;
    applyLanguage(); renderRuntime(); renderMetrics(); renderStations(); renderCandidates(); renderBlocked(); renderQueue();
  }

  async function loadHistory() {
    try {
      const data = await api('/api/v2/history?limit=100');
      const list = $('#historyList'); const fragment = document.createDocumentFragment();
      for (const item of data.records) {
        const row = node('article', 'record-row');
        row.append(node('strong', 'mono', `R${item.revision}`), node('strong', '', item.type), node('span', '', JSON.stringify(item.payload)), node('time', '', new Date(item.createdAt).toLocaleString())); fragment.append(row);
      }
      list.replaceChildren(data.records.length ? fragment : emptyState()); historyLoaded = true;
    } catch (error) { if (error.message !== 'access_required') showToast(error.message, true); }
  }

  function activateTab(name) {
    document.querySelectorAll('[role="tab"]').forEach(tab => {
      const active = tab.dataset.tab === name; tab.classList.toggle('is-active', active); tab.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[role="tabpanel"]').forEach(panel => { panel.hidden = panel.id !== `panel-${name}`; });
    if (name === 'history' && !historyLoaded) loadHistory();
  }

  document.querySelectorAll('[role="tab"]').forEach(tab => tab.addEventListener('click', () => activateTab(tab.dataset.tab)));
  $('#stationSearch').addEventListener('input', renderStations);
  $('#btnReloadState').addEventListener('click', loadState);
  $('#btnRefreshSisuTop').addEventListener('click', async () => {
    if (!readSessionValue(SISU_BEARER_KEY)) {
      activateTab('settings');
      $('#sisuBearer').focus();
      return;
    }
    $('#sisuBearer').value = readSessionValue(SISU_BEARER_KEY);
    await refreshSisu();
  });
  $('#btnLoadHistory').addEventListener('click', loadHistory);
  $('#languageSelect').addEventListener('change', event => { language = event.target.value; localStorage.setItem(LANGUAGE_KEY, language); render(); if (historyLoaded) loadHistory(); });
  $('#blockedForm').addEventListener('submit', async event => {
    event.preventDefault();
    try { await command('blocked.add', { qu: $('#blockedQu').value, ptl: $('#blockedPtl').value, reason: $('#blockedReason').value, missingQty: Number($('#blockedMissingQty').value || 0) }); event.target.reset(); $('#blockedMissingQty').value = '0'; showToast(t('saved')); } catch {}
  });
  $('#sorterForm').addEventListener('submit', async event => {
    event.preventDefault();
    try { await command('sorter.confirm', { rfid: $('#sorterRfid').value, poz: $('#sorterPoz').value, name: $('#sorterName').value }); $('#issueRfid').value = $('#sorterRfid').value; showToast(t('saved')); } catch {}
  });
  $('#issueForm').addEventListener('submit', async event => {
    event.preventDefault();
    try { await command('assignment.issue', { rfid: $('#issueRfid').value, now: new Date().toISOString() }); showToast(t('issued')); } catch {}
  });
  $('#accessForm').addEventListener('submit', async event => {
    event.preventDefault();
    try { sessionStorage.setItem(ACCESS_KEY, $('#accessKey').value); $('#accessError').textContent = ''; await loadState(); }
    catch { $('#accessError').textContent = t('accessDenied'); }
  });
  $('#sisuRefreshForm').addEventListener('submit', async event => {
    event.preventDefault();
    await refreshSisu();
  });
  $('#btnDisconnectSisu').addEventListener('click', () => {
    writeSessionValue(SISU_BEARER_KEY, '');
    $('#sisuBearer').value = '';
    showToast(t('sisuDisconnected'));
  });
  $('#v1ImportForm').addEventListener('submit', async event => {
    event.preventDefault();
    const file = $('#v1ImportFile').files[0];
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) return showToast(t('fileTooLarge'), true);
    try {
      const backup = JSON.parse(await file.text());
      snapshot = await api('/api/v2/import/v1', {
        method: 'POST',
        body: JSON.stringify({ expectedRevision: snapshot.revision, backup }),
      });
      render();
      event.target.reset();
      showToast(t('imported'));
    } catch (error) {
      if (error.message !== 'access_required') showToast(error.message, true);
    }
  });

  $('#sisuBearer').value = readSessionValue(SISU_BEARER_KEY);
  $('#sisuCenter').value = localStorage.getItem(SISU_CENTER_KEY) || 'ZARAPOL';
  $('#sisuBrand').value = localStorage.getItem(SISU_BRAND_KEY) || 'ZARA';
  applyLanguage();
  loadState();
})();
