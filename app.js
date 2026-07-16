/* ============================================
   QuLISTA — app.js
   Логика приложения: таблица, дашборд, настройки
   ============================================ */

(function () {
  'use strict';

  // ============================================
  // Storage Keys
  // ============================================
  const STORAGE = {
    BLOCKED: 'qulista_blocked',
    LINK_TEMPLATE: 'qulista_link_template',
    REFRESH_INTERVAL: 'qulista_refresh_interval',
    PTL_LIST: 'qulista_ptl_list',
    DASHBOARD_DATA: 'qulista_dashboard_data',
    RUNNER_TASKS: 'qulista_runner_tasks',
    ASSIGNMENT: 'qulista_assignment',
    HISTORY_NOTE_AUTHOR: 'qulista_history_note_author',
    GRID_COLUMNS: 'qulista_grid_columns',
    AUTO_REFRESH: 'qulista_auto_refresh',
    LANG: 'qulista_lang',
    AUTH_TOKEN: 'qulista_auth_token',
    FFM_CENTER: 'qulista_ffm_center',
    API_TEMPLATE: 'qulista_api_template',
    PTL_STATUS_API: 'qulista_ptl_status_api',
  };

  const DEFAULT_LINK_TEMPLATE = 'https://sisu.inditex.com/pda-sorting/station-details/ptl/{PTL}';
  const DEFAULT_API_TEMPLATE = 'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/detail/{PTL}';
  const LEGACY_PTL_STATUS_API = 'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/status';
  const DEFAULT_PTL_STATUS_API = 'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/stations/status';
  const DEFAULT_REFRESH_INTERVAL = 5; // minutes
  const DASHBOARD_MIN_TOKEN_TTL_SEC = 10 * 60;
  const PARKING_MIN_TOKEN_TTL_SEC = DASHBOARD_MIN_TOKEN_TTL_SEC;
  const PARKING_FRESHNESS_MS = 15 * 60 * 1000;
  const PARKING_AUTO_REFRESH_MS = 60 * 1000;
  const API_TEST_MIN_TOKEN_TTL_SEC = DASHBOARD_MIN_TOKEN_TTL_SEC;
  const DASHBOARD_REFRESH_CONCURRENCY = 6;
  const RUNNER_TRANSITION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
  const SERVER_ACCESS_KEY_STORAGE = 'qulista_server_access_key';
  const SISU_AUTH_ORIGIN = 'https://sisu.inditex.com';
  const SISU_AUTH_URL = `${SISU_AUTH_ORIGIN}/pda-sorting/station-details/ptl/PTL001A`;
  const AUTH_BRIDGE_VERSION = 1;
  const AUTH_BRIDGE_CHALLENGE_TTL_MS = 12 * 1000;
  const AUTH_BRIDGE_READY_TIMEOUT_MS = 12 * 1000;
  const nativeFetch = window.fetch.bind(window);
  const BLOCKED_STATUS = window.QuListaBlockedStatus || null;

  let authBridgeWindow = null;
  let authBridgeSessionNonce = '';
  let authBridgeDocumentNonce = '';
  let authBridgeChallenge = null;
  let authBridgeReadyTimer = null;
  let authBridgeWindowMonitor = null;
  const missingSkuPanels = new Map();
  let barcodeReturnFocus = null;

  function getServerAccessKey() {
    try {
      return sessionStorage.getItem(SERVER_ACCESS_KEY_STORAGE) || '';
    } catch {
      return '';
    }
  }

  function setServerAccessKey(value) {
    try {
      if (value) sessionStorage.setItem(SERVER_ACCESS_KEY_STORAGE, value);
      else sessionStorage.removeItem(SERVER_ACCESS_KEY_STORAGE);
    } catch {
      // Session storage may be unavailable in locked-down browser profiles.
    }
  }

  function isProtectedServerRequest(input) {
    try {
      const rawUrl = input instanceof Request ? input.url : String(input);
      const url = new URL(rawUrl, window.location.href);
      return url.origin === window.location.origin && (
        url.pathname.startsWith('/api/') || url.pathname === '/proxy'
      );
    } catch {
      return false;
    }
  }

  window.fetch = function qulistaFetch(input, options = {}) {
    const accessKey = getServerAccessKey();
    if (!accessKey || !isProtectedServerRequest(input)) {
      return nativeFetch(input, options);
    }

    const inheritedHeaders = input instanceof Request ? input.headers : undefined;
    const headers = new Headers(inheritedHeaders || {});
    new Headers(options.headers || {}).forEach((value, key) => headers.set(key, value));
    headers.set('X-QuLISTA-Access-Key', accessKey);
    return nativeFetch(input, { ...options, headers });
  };

  // ============================================
  // Translations (UA & PL)
  // ============================================
  const TRANSLATIONS = {
    uk: {
      headerTitle: 'QuLISTA — Перевірка квадрантів',
      btnAddEntry: '＋ Додати',
      btnSettingsLink: '⚙ Link',
      tabBlocked: 'Заблоковані',
      tabDashboard: 'Дашборд PTL',
      tabRunner: 'Вивіз NPK',
      tabAssignment: 'Видача',
      tabScanner: 'Сканер',
      tabSettings: 'Налаштування',
      tabHistory: 'Історія',
      panelTitleBlocked: 'Заблоковані квадранти',
      btnClearAll: '🗑 Очистити',
      tablePtl: 'N PTL',
      tableQu: 'N QU',
      tableMsd: 'MSD',
      tableQty: 'Кількість зб.',
      tableBlockInfo: 'Причина / статус',
      tableCheck: 'Перевір',
      emptyBlocked: 'Немає заблокованих квадрантів',
      emptyBlockedHint: 'Натисніть "Додати" щоб додати запис',
      panelTitleDashboard: 'Дашборд PTL',
      btnRefreshAll: '🔄 Оновити все',
      gridScale: 'Масштаб сітки:',
      gridColumnsSuffix: 'кол.',
      dashboardSearchPlaceholder: '🔍 Логін (POZ...)',
      dashboardSortDefault: 'Сортування: За номером',
      dashboardSortMsd: 'Сортування: MSD (найближчі)',
      dashboardSortQty: 'Сортування: Кількість',
      dashboardSortLastActive: 'Сортування: Останній рух',
      autoRefresh: 'Автооновлення:',
      emptyDashboard: 'Дашборд порожній',
      emptyDashboardHint: 'Налаштуйте список PTL у вкладці "Налаштування"',
      scannerTitle: 'Сканер (в розробці)',
      scannerText: 'Цей розділ буде містити інтерфейс сканера для сортировки заблокованих замовлень і списання відсутніх SKU. Функціональність буде додана пізніше.',
      settingsTitle: 'Налаштування',
      settingsLinkTitle: '🔗 Шаблон посилання',
      settingsLinkDesc: 'Використовуйте {PTL} як плейсхолдер для номера PTL.<br>Приклад: https://cisu.inditex.com/sort/{PTL}',
      settingsLinkLabel: 'URL-шаблон',
      btnSave: 'Зберегти',
      settingsRefreshTitle: '⏱ Таймер автооновлення',
      settingsRefreshDesc: 'Інтервал автоматичного оновлення дашборду PTL (у хвилинах).',
      settingsRefreshLabel: 'Інтервал (хвилин)',
      settingsPtlTitle: '📋 Список PTL для моніторингу',
      settingsPtlDesc: 'PTL-и, які будуть відображатися на дашборді. Формат: PTL001A до PTL130A.',
      settingsPtlFrom: 'Від (номер)',
      settingsPtlTo: 'До (номер)',
      btnGenerateList: 'Згенерувати список',
      settingsAuthTitle: '🔑 Авторизація API',
      settingsAuthDesc: 'Натисніть «Підключити SISU» і завершіть офіційний вхід зі скануванням штрихкоду. Новий Bearer автоматично потрапить лише в поточну вкладку QuLISTA.',
      settingsAuthTokenLabel: 'Ручний Bearer (резервний спосіб)',
      settingsFFMCenterLabel: 'FFM Center Code',
      settingsApiTemplateLabel: 'API URL template',
      btnSaveAPI: 'Зберегти API',
      btnTestAPI: 'Тест API',
      btnAuthCode: 'Підключити SISU',
      btnAuthDisconnect: 'Відключити',
      settingsDataTitle: '💾 Управління даними',
      settingsDataDesc: 'Експорт і імпорт всіх даних додатку.',
      btnExport: '📤 Експорт',
      btnLogs: 'Логи',
      btnDiagnostics: 'Діагностика',
      btnImport: '📥 Імпорт',
      historyTitle: 'Історія',
      historyFilterAll: 'Все',
      historyFilterBlocked: 'Заблоковані',
      historyFilterPtl: 'Активність PTL',
      historyFilterChecks: 'Перевірки API',
      historyFilterSessions: 'Сесії',
      historyFilterAssignment: 'Видача',
      historyFilterNotes: 'Нотатки',
      historySearchPlaceholder: 'Пошук по PTL / QU / POZ / MSD...',
      historySubtabAll: 'Все',
      historySubtabNotes: 'Нотатки',
      historySubtabAssignment: 'Видача',
      historySectionBlocked: '📦 Заблоковані квадранти — журнал',
      historySectionPtl: '📊 Активність PTL — журнал парсингу',
      historySectionChecks: '🔎 Перевірки PTL — зміни та помилки',
      historySectionSessions: '🚚 Сесії сортування і вивозу',
      historySectionNotes: '📝 Нотатки зміни — для всіх користувачів',
      historySectionAssignment: '🎛 Видача — журнал рішень',
      historyTableTime: 'Час',
      historyTableAction: 'Дія',
      historyTablePtl: 'PTL',
      historyTableQu: 'Квадрант',
      historyTableQty: 'К-сть',
      historyTableMsd: 'MSD',
      historyTableEvent: 'Подія',
      historyTableResult: 'Результат',
      historyTableStatus: 'Статус',
      historyTableSorted: 'Сорт./Всього',
      historyTableUser: 'POZ',
      historyTableStart: 'Початок',
      historyTableEnd: 'Кінець',
      historyTableDuration: 'Час',
      historyTableDetails: 'Деталі',
      historyTableAssignmentOrder: 'Замовлення',
      historyNoteAuthorPlaceholder: 'Ваш логін / POZ',
      historyNoteTargetPlaceholder: 'PTL / QU / тема',
      historyNoteTextPlaceholder: 'Напишіть нотатку для інших користувачів...',
      historyNotePriorityNormal: 'Звичайна',
      historyNotePriorityImportant: 'Важлива',
      historyNoteAdd: 'Записати',
      historyNoteSaved: 'Нотатку записано',
      historyNoteTextRequired: 'Напишіть текст нотатки',
      historyNoNotes: 'Нотаток ще немає',
      historyNoAssignment: 'Історії видачі ще немає',
      historyRefresh: '↻ Оновити',
      historyPrevious: '← Назад',
      historyNext: 'Далі →',
      historyPage: 'Сторінка',
      historyPagination: 'Сторінки історії',
      historyLoading: 'Завантаження...',
      quadrantCardTitle: 'Картка квадранта',
      quadrantCardDescription: 'PK, PTL, контейнери, блокування та сортери в одній хронології.',
      quadrantCardOpen: 'Відкрити картку',
      quadrantCardLoading: 'Завантаження картки...',
      quadrantCardNoResults: 'Квадрант не знайдено в записаній історії.',
      quadrantCardResults: 'Знайдено: {count}',
      quadrantCardLive: 'Живий стан поточного запуску',
      quadrantCardHistorical: 'Поточний стан невідомий · показано останній запис',
      quadrantCardLastStage: 'Останній етап',
      quadrantCardContainers: 'Контейнери',
      quadrantCardSorters: 'Сортери RFID ↔ POZ',
      quadrantCardBlocked: 'Активне блокування',
      quadrantCardTimeline: 'Хронологія руху',
      quadrantCardNoTimeline: 'Значущих змін ще не записано.',
      quadrantLookupLabel: 'Номер квадранта',
      quadrantCardTransit: 'у транзиті',
      quadrantCardWay: 'у дорозі',
      quadrantCardMissing: 'не вистачає',
      quadrantCardSourceTime: 'час джерела',
      quadrantCardUsers: 'Логіни SISU',
      quadrantCardRuntimeChanged: 'Сервер перезапущено. Відкрийте картку ще раз після свіжого оновлення.',
      btnLoadMore: 'Завантажити більше...',
      emptyHistory: 'Історія порожня',
      emptyHistoryHint: 'Записи зʼявляться після перевірок PTL і дій користувачів',
      modalAddTitle: 'Додати заблокований квадрант',
      modalAddPtl: 'N PTL',
      modalAddQu: 'N QU',
      modalAddMsd: 'MSD (дата і час)',
      modalAddQty: 'Кількість зб.',
      modalAddMissingQty: 'Скільки речей не вистачає',
      modalAddReason: 'Причина блокування',
      blockReasonMissingItems: 'Немає речей',
      blockReasonContainerNotParked: 'Контейнер не запаркований',
      blockReasonContainerMissing: 'Контейнер зник',
      blockReasonUnspecified: 'Причина не вказана',
      physicalPtlDifferent: 'Квадрант фізично стоїть на іншому PTL',
      physicalPtlLabel: 'Фізичне місце (PTL)',
      physicalPtlHint: 'Основний PTL залишається приписаним у SISU; тут вкажіть, де квадрант стоїть фактично.',
      blockedPhysicalLocation: 'Фізично',
      blockedMissingQty: 'Не вистачає',
      blockedReadyForResort: 'Готовий до досортування',
      blockedWaitingContainers: 'Очікує контейнери',
      blockedTrackingNoData: 'Немає свіжих даних про контейнери',
      blockedContainersProgress: 'Контейнери',
      blockedTransitProgress: 'У дорозі / в шляху',
      blockedMissingSkuShow: 'Показати відсутні SKU',
      blockedMissingSkuHide: 'Сховати відсутні SKU',
      blockedMissingSkuLoading: 'Завантажую стіни, замовлення та SKU з SISU…',
      blockedMissingSkuRetry: 'Повторити',
      blockedMissingSkuEmpty: 'SISU не повернув відсутніх SKU для цього квадранта.',
      blockedMissingSkuServerOnly: 'Список SKU доступний тільки у серверному режимі QuLISTA.',
      blockedMissingSkuFailed: 'Не вдалося отримати список відсутніх SKU.',
      blockedMissingSkuWalls: 'Стін з інцидентами',
      blockedMissingSkuOrders: 'Замовлень',
      blockedMissingSkuUnique: 'Унікальних SKU',
      blockedMissingSkuUnits: 'Відсутніх речей',
      blockedMissingSkuWall: 'Стіна',
      blockedMissingSkuCell: 'Комірка',
      blockedMissingSkuOrder: 'Замовлення',
      blockedMissingSkuExpected: 'Мало бути',
      blockedMissingSkuScanned: 'Пересортовано',
      blockedMissingSkuMissing: 'Не вистачає',
      blockedMissingSkuWallBarcode: 'Штрихкод стіни',
      toastFillMissingQty: 'Вкажіть, скільки речей не вистачає',
      toastFillPhysicalPtl: 'Вкажіть фізичне PTL',
      toastBlockedReady: 'Квадрант готовий до досортування',
      toastBlockedAutoClosed: 'Автоматично закрито заблокованих квадрантів',
      blockedAutoClosedReason: 'QU зник після успішної перевірки',
      blockedAutoClosedCheckedPtl: 'Перевірено PTL',
      blockedAutoClosedObservedQu: 'Новий QU',
      btnCancel: 'Скасувати',
      btnClose: 'Закрити',
      btnSubmitAdd: 'Додати',
      modalLinkTitle: 'Налаштування посилання',
      modalLinkInput: 'URL-шаблон (підставте {PTL})',
      modalLinkPreview: 'Приклад: для PTL023A →',
      authTokenSaved: 'Bearer Token збережено.',
      authTokenSavedBridge: 'SISU підключено. Новий Bearer збережено лише для цієї вкладки.',
      authTokenInvalid: 'Це не схоже на Bearer Token. Потрібен рядок формату: Bearer eyJ...',
      authTokenReceivedAuto: 'Bearer Token отримано автоматично ✓',
      authBridgeOpeningStatus: 'Відкриваю SISU…',
      authBridgeWaitingStatus: 'SISU відкрито. Завершіть вхід зі скануванням штрихкоду; QuLISTA отримає Bearer автоматично.',
      authBridgeLoginRequiredStatus: 'Завершіть офіційний вхід у відкритому вікні SISU.',
      authBridgeTokenTooOldStatus: 'SISU передав Bearer, якому залишилося менше 10 хвилин. Дочекайтеся оновлення або повторіть вхід.',
      authBridgeTokenRejectedStatus: 'Bearer відхилено SISU. Чекаю оновлений токен із відкритого вікна SISU.',
      authBridgeConnectedUntilStatus: 'SISU підключено до {time}. Не закривайте вікно SISU — оновлений Bearer буде прийнято автоматично.',
      authBridgeWindowClosedStatus: 'Вікно SISU закрито. Поточний Bearer діє до {time}, але автооновлення зупинено — підключіть SISU знову.',
      authBridgeReconnectStatus: 'Bearer діє до {time}, але після перезавантаження автооновлення відключено. Натисніть «Підключити SISU» знову.',
      authBridgeExtensionMissingStatus: 'Міст авторизації не відповів. Оновіть розширення QuLISTA Work Capture і перезавантажте SISU.',
      authBridgeNetworkUnavailableStatus: 'Розширення не може прочитати запити SISU. Закрийте DevTools у вікні SISU, оновіть розширення до 0.4.0 та підключіть SISU знову.',
      authBridgePopupBlockedStatus: 'Браузер заблокував вікно SISU. Дозвольте спливаючі вікна та повторіть.',
      authBridgeLocalOnlyStatus: 'Автоматичне підключення доступне на цьому ПК через http://localhost:3000. Тут можна використати ручний Bearer.',
      authBridgeDisconnectedStatus: 'SISU відключено від цієї вкладки QuLISTA.',
      authBridgeDisconnectedToast: 'SISU відключено',
      apiSettingsSaved: 'API налаштування збережено ✓',
      apiNoBearerStatus: 'Немає Bearer Token. Підключіть SISU або вставте Bearer вручну.',
      apiNoBearerToast: 'Немає Bearer Token',
      authTokenExpiredStatus: 'Bearer Token закінчився. Підключіть SISU та за потреби повторіть вхід зі штрихкодом.',
      authTokenExpiringStatus: 'Bearer Token скоро закінчиться. Залиште SISU відкритим для автоматичного оновлення або підключіть його знову.',
      authTokenExpiredToast: 'Bearer Token закінчився',
      authTokenExpiringToast: 'Bearer Token скоро закінчиться',
      apiTesting: 'Тестую',
      apiSuccessToast: 'API працює ✓',
      apiErrorPrefix: 'API помилка: ',
      dashboardRefreshBusy: 'Оновлення вже виконується',
      dashboardChecked: 'Перевірено',
      dashboardErrors: 'помилок',
      dashboardProgressTitle: 'Перевірка PTL',
      progressPending: 'Очікує',
      progressChecking: 'Йде',
      progressOk: 'OK',
      progressBlocked: 'Заблок.',
      progressEmpty: 'Пустий',
      progressError: 'Помилка',
      minutesShort: 'хв',
      autoRefreshEvery: '(кожні {minutes} хв)',
      dashboardAllFailedPreserved: 'API не повернув жодного PTL. Старі дані не перезаписано.',
      runnerTitle: 'Вивіз у NPK-2',
      runnerSubtitleEmpty: '0 завдань',
      runnerFilterOpen: 'До вивозу',
      runnerFilterCompleted: 'Запарковані',
      runnerFilterIssue: 'Проблеми',
      runnerFilterAll: 'Усі',
      runnerSearchPlaceholder: 'Пошук PTL / QU / POZ...',
      runnerRefresh: 'Оновити',
      runnerReady: 'Готово до вивозу',
      runnerDone: 'Запарковано',
      runnerIssue: 'Не запарковано',
      runnerIssueAction: 'Не знайдено',
      runnerReopen: 'Повернути',
      runnerEmpty: 'Немає готових PTL',
      runnerEmptyHint: 'Завдання зʼявляться, коли активний PTL стане пустим після перевірки',
      runnerRoute: 'Parking 2 -> NPK-2',
      runnerCreated: 'Додано',
      runnerFinished: 'Закінчено',
      runnerStarted: 'Почато',
      runnerSortedBy: 'Сортував',
      runnerCompletedBy: 'Виконав',
      runnerIssueBy: 'Позначив',
      runnerIssueReason: 'Причина',
      runnerOpenCount: 'до вивозу',
      runnerIssueCount: 'проблем',
      runnerCompletedToday: 'сьогодні виконано',
      runnerIssuePrompt: 'Причина: немає валів, вже забрали, не знайдено...',
      runnerTaskCreatedToast: 'PTL додано до вивозу',
      runnerTaskDoneToast: 'Завдання закрито',
      runnerTaskIssueToast: 'Завдання позначено як проблему',
      runnerTaskReopenToast: 'Завдання повернуто',
      assignmentTitle: 'Видача квадрантів',
      assignmentSubtitle: '{orders} оперативних квадрантів',
      assignmentImport: 'Імпорт FSK',
      assignmentImportTitle: 'Дані FSK / парковки',
      assignmentImportText: 'Історичні Capture не завантажуються в робочий стан. Кандидати зʼявляються лише після свіжого live-оновлення PK.',
      assignmentCaptureImportDisabled: 'Capture не імпортовано: виконайте свіже live-оновлення PK.',
      assignmentImportEmpty: 'Файл ще не імпортовано',
      assignmentImportReading: 'Читаю та обробляю файл...',
      assignmentImportDone: 'Імпортовано: {count} · готові: {ready} · пікуються: {picking}',
      assignmentImportFailed: 'Не вдалося імпортувати файл',
      assignmentManualSummary: 'Ручне додавання і демо',
      assignmentDemo: 'Демо-дані',
      assignmentRefresh: 'Оновити',
      assignmentReset: 'Скинути',
      assignmentRefLabel: '4 цифри POZ',
      assignmentRefPlaceholder: '4946',
      assignmentIssue: 'Видати',
      assignmentRegisterTitle: 'Новий сортер',
      assignmentPrzPlaceholder: 'POZ, наприклад POZ4946',
      assignmentPozLabel: 'Логін POZ',
      assignmentNameLabel: 'Імʼя сортера (необовʼязково)',
      assignmentNamePlaceholder: 'Імʼя (необовʼязково)',
      assignmentSaveSorter: 'Записати',
      assignmentWaitingEyebrow: 'Очікує POZ',
      assignmentWaitingTitle: 'Введіть 4 цифри',
      assignmentWaitingText: 'Система видасть перший квадрант із ручної черги.',
      assignmentAddOrderTitle: 'Додати тестове замовлення',
      assignmentAddOrder: 'Додати',
      assignmentSourceLocation: 'PK',
      assignmentHomePtl: 'Базовий PTL',
      assignmentRecommendedPtl: 'Рекоменд. PTL',
      assignmentActualPtl: 'Факт PTL',
      assignmentAssignedPtl: 'Призначено PTL',
      assignmentOnPtl: 'На PTL',
      assignmentPkPlaceholder: 'PK014',
      assignmentRecommendedPtlPlaceholder: 'авто з PK',
      assignmentOrderQuPlaceholder: 'QU000...',
      assignmentOrderQtyPlaceholder: 'К-сть',
      assignmentOrderReadyPlaceholder: 'Гот. конт.',
      assignmentOrderTotalPlaceholder: 'Всього конт.',
      assignmentDemoNoteReady: 'Готово до переписування на PTL',
      assignmentDemoNoteParked: 'Контейнери вже на PK',
      assignmentDemoNoteTransit: 'Частина контейнерів ще їде',
      assignmentDemoNotePicking: 'Квадрант ще пікується',
      assignmentParkedTitle: 'Усі контейнери запарковані',
      assignmentPickedTitle: 'Усе спіковано, контейнери їдуть',
      assignmentPickingTitle: 'Ще пікуються',
      assignmentReadyTitle: 'Готові',
      assignmentActiveTitle: 'Видані',
      assignmentQueueTitle: 'Черга',
      assignmentSortersTitle: 'Сортери',
      assignmentUnknownTitle: 'Сортера немає в базі',
      assignmentUnknownText: 'Вкажіть POZ і підтвердьте привʼязку до RFID.',
      assignmentAssignedTitle: 'Видано замовлення',
      assignmentCurrentTitle: 'Поточне замовлення',
      assignmentHelpTitle: 'Іди допомагай',
      assignmentHelpText: 'Підходящих замовлень зараз немає.',
      assignmentReturnIn: 'Підійди приблизно через',
      assignmentMinutes: 'хв',
      assignmentComplete: 'Завершити',
      assignmentRelease: 'Повернути в чергу',
      assignmentReady: 'Готовий',
      assignmentParked: 'Запаркований',
      assignmentPicked: 'Усе спіковано',
      assignmentTransit: 'В дорозі',
      assignmentPicking: 'Пікується',
      assignmentQueued: 'У черзі',
      assignmentAssigned: 'Видано',
      assignmentCompleted: 'Готово',
      assignmentAvailableCount: 'до видачі',
      assignmentActiveCount: 'видано',
      assignmentWaitingCount: 'очікують',
      assignmentSorterCount: 'сортерів',
      assignmentSorterIdle: 'Вільний',
      assignmentEmptyActive: 'Активних видач немає',
      assignmentEmptyParked: 'Немає повністю запаркованих квадрантів',
      assignmentEmptyPicked: 'Немає повністю спікованих квадрантів у дорозі',
      assignmentEmptyPicking: 'Немає квадрантів у пікуванні',
      assignmentEmptyReady: 'Немає готових квадрантів',
      assignmentEmptyQueue: 'Черга порожня',
      assignmentEmptySorters: 'Сортерів ще немає',
      assignmentSorterSaved: 'Сортера записано',
      assignmentOrderAdded: 'Замовлення додано',
      assignmentQueueAdd: 'У чергу',
      assignmentQueueRemove: 'Прибрати',
      assignmentQueueUp: 'Вище',
      assignmentQueueDown: 'Нижче',
      assignmentPrint: 'Друк',
      assignmentDemoLoaded: 'Демо-дані завантажено',
      assignmentResetDone: 'Видачу скинуто',
      assignmentRefRequired: 'Введіть рівно 4 цифри POZ',
      assignmentPrzRequired: 'Введіть логін POZ',
      assignmentConfirmReset: 'Скинути видачу та чергу? Сортери залишаться в базі.',
      assignmentParkingRefresh: 'Оновити PK',
      assignmentParkingRefreshing: 'Оновлюю всі сторінки PK...',
      assignmentParkingFresh: 'PK оновлено',
      assignmentParkingStale: 'Дані PK застаріли',
      assignmentParkingNever: 'Живі дані PK ще не отримані',
      assignmentHistoryImportDone: 'Історію Capture додано: {snapshots} знімків · {events} змін. Чергу не змінено.',
      assignmentCandidateChanged: 'Кандидат змінився. Оновіть PK і перевірте його ще раз.',
      assignmentCandidateStale: 'Кандидат застарів. Спочатку оновіть PK.',
      assignmentCandidateNotReady: 'Кандидат більше не готовий до черги.',
      assignmentPkStatus: 'Поточний статус PK',
      assignmentCandidateNotInLatest: 'Немає в останньому оновленні PK',
      assignmentReviewTitle: 'Потрібна перевірка черги',
      assignmentReviewText: 'Перший елемент черги зараз не можна видати: оновіть PK/PTL або змініть чергу вручну.',
      assignmentPickedPercent: 'Спіковано',
      assignmentFlowPicking: 'Ще пікується',
      assignmentFlowPicked: 'Усе спіковано',
      assignmentFlowMoving: 'Контейнери їдуть',
      assignmentFlowParked: 'Запарковано',
      assignmentFlowReady: 'Готово',
      assignmentFlowQueued: 'Черга',
      assignmentFlowIssued: 'Видано',
      assignmentFlowPtl: 'На PTL',
      assignmentFlowSorted: 'Історія',
      autoRefreshOn: 'Автооновлення увімкнено',
      autoRefreshOff: 'Автооновлення вимкнено',
      ptlActionOpenSisu: 'Відкрити в SISU',
      ptlActionQueueQu: 'Додати QU в чергу',
      ptlActionBlockQu: 'Заблокувати квадрант',
      ptlActionTitle: 'Дії з {PTL}',
      lastMove: 'Останній рух',
      staleData: 'Старі дані',
      authDeniedShort: 'HTTP 403: авторизація',
      containersShort: 'конт.',
      logsOnlyServer: 'Логи доступні тільки при запуску через сервер',
      diagnosticsOnlyServer: 'Діагностика доступна тільки при запуску через сервер',
      diagnosticsExported: 'Діагностику експортовано',
      diagnosticsErrorPrefix: 'Помилка діагностики: ',
      toastSavedLink: 'Шаблон посилання збережено',
      toastSavedInterval: 'Інтервал оновлення:',
      toastGeneratedPtl: 'Список PTL оновлено:',
      toastExportedData: 'Дані експортовано',
      toastImportedData: 'Дані імпортовано',
      toastImportError: 'Помилка імпорту: невірний формат',
      toastRemoved: 'Запис видалено',
      toastAdded: 'Додано',
      toastFillPtlQu: 'Заповніть N PTL та N QU',
      toastHistoryExported: 'Історію експортовано',
      serverNetworkMode: 'Мережевий режим',
      serverNetworkDesc: 'Посилання для інших:',
      serverNetworkHint: 'Інші комп\'ютери у мережі можуть зайти за цим посиланням у будь-якому браузері',
      serverLocalMode: 'Локальний режим',
      serverLocalDesc: 'Адреса цього комп\'ютера:',
      serverLocalHint: 'Діагностичний/локальний запуск доступний тільки на цьому комп\'ютері',
      serverConnectedUsers: 'Підключені користувачі',
      btnCopy: '📋 Копіювати',
      btnCopied: '✓ Скопійовано',
      hoursOverdue: 'Прострочено!',
      hoursMin: 'хв',
      hoursHr: 'год',
      hoursDay: 'дн',
      statusSorting: 'Сорт.',
      statusBlocked: 'Заблок.',
      statusStop: 'Стоп',
      statusEmpty: 'Пустий',
      statusWaiting: 'Очік.',
      dashboardActive: 'активних',
      dashboardLastAttempt: 'Спроба',
      dashboardLastSuccess: 'Успішно',
      dashboardNeverUpdated: 'Ще немає успішного оновлення',
      dashboardDataStale: 'дані застаріли',
      dashboardWaitingSetup: 'Очікує налаштування',
      actionAdded: 'Додано',
      actionResolved: 'Знято',
      actionAutoClosed: 'Закрито авто',
      actionCleared: 'Очищ.',
      eventAppeared: 'Появ.',
      eventDisappeared: 'Зник',
      eventChanged: 'Зміна',
      previousStatus: 'Було:',
      blockedDuration: 'Заблок.',
      confirmClearAll: 'Видалити всі записи?',
      recordsCount: 'записів',
    },
    pl: {
      headerTitle: 'QuLISTA — Weryfikacja kwadrantów',
      btnAddEntry: '＋ Dodaj',
      btnSettingsLink: '⚙ Link',
      tabBlocked: 'Zablokowane',
      tabDashboard: 'Dashboard PTL',
      tabRunner: 'Wywóz NPK',
      tabAssignment: 'Wydawanie',
      tabScanner: 'Skaner',
      tabSettings: 'Ustawienia',
      tabHistory: 'Historia',
      panelTitleBlocked: 'Zablokowane kwadranty',
      btnClearAll: '🗑 Wyczyść',
      tablePtl: 'N PTL',
      tableQu: 'N QU',
      tableMsd: 'MSD',
      tableQty: 'Ilość zabl.',
      tableBlockInfo: 'Powód / status',
      tableCheck: 'Sprawdź',
      emptyBlocked: 'Brak zablokowanych kwadrantów',
      emptyBlockedHint: 'Naciśnij "Dodaj", aby dodać wpis',
      panelTitleDashboard: 'Dashboard PTL',
      btnRefreshAll: '🔄 Odśwież wszystko',
      gridScale: 'Skala siatki:',
      gridColumnsSuffix: 'kol.',
      dashboardSearchPlaceholder: '🔍 Login (POZ...)',
      dashboardSortDefault: 'Sortowanie: według numeru',
      dashboardSortMsd: 'Sortowanie: MSD (najbliższe)',
      dashboardSortQty: 'Sortowanie: ilość',
      dashboardSortLastActive: 'Sortowanie: ostatni ruch',
      autoRefresh: 'Autoodświeżanie:',
      emptyDashboard: 'Dashboard jest pusty',
      emptyDashboardHint: 'Skonfiguruj listę PTL w zakładce "Ustawienia"',
      scannerTitle: 'Skaner (w budowie)',
      scannerText: 'Ta sekcja będzie zawierać interfejs skanera do sortowania zablokowanych zamówień i spisywania brakujących SKU. Funkcjonalność zostanie dodana później.',
      settingsTitle: 'Ustawienia',
      settingsLinkTitle: '🔗 Szablon linku',
      settingsLinkDesc: 'Użyj {PTL} jako symbolu zastępczego dla numeru PTL.<br>Przykład: https://cisu.inditex.com/sort/{PTL}',
      settingsLinkLabel: 'Szablon URL',
      btnSave: 'Zapisz',
      settingsRefreshTitle: '⏱ Timer autoodświeżania',
      settingsRefreshDesc: 'Interwał automatycznego odświeżania dashboardu PTL (w minutach).',
      settingsRefreshLabel: 'Interwał (minut)',
      settingsPtlTitle: '📋 Lista PTL do monitorowania',
      settingsPtlDesc: 'PTL-e, które będą wyświetlane na dashboardzie. Format: PTL001A do PTL130A.',
      settingsPtlFrom: 'Od (numer)',
      settingsPtlTo: 'Do (numer)',
      btnGenerateList: 'Generuj listę',
      settingsAuthTitle: '🔑 Autoryzacja API',
      settingsAuthDesc: 'Naciśnij „Połącz SISU” i dokończ oficjalne logowanie przez skanowanie kodu. Nowy Bearer trafi automatycznie tylko do bieżącej karty QuLISTA.',
      settingsAuthTokenLabel: 'Ręczny Bearer (sposób awaryjny)',
      settingsFFMCenterLabel: 'FFM Center Code',
      settingsApiTemplateLabel: 'Szablon URL API',
      btnSaveAPI: 'Zapisz API',
      btnTestAPI: 'Test API',
      btnAuthCode: 'Połącz SISU',
      btnAuthDisconnect: 'Odłącz',
      settingsDataTitle: '💾 Zarządzanie danymi',
      settingsDataDesc: 'Eksport i import wszystkich danych aplikacji.',
      btnExport: '📤 Eksport',
      btnLogs: 'Logi',
      btnDiagnostics: 'Diagnostyka',
      btnImport: '📥 Import',
      historyTitle: 'Historia',
      historyFilterAll: 'Wszystko',
      historyFilterBlocked: 'Zablokowane',
      historyFilterPtl: 'Aktywność PTL',
      historyFilterChecks: 'Kontrole API',
      historyFilterSessions: 'Sesje',
      historyFilterAssignment: 'Wydawanie',
      historyFilterNotes: 'Notatki',
      historySearchPlaceholder: 'Szukaj po PTL / QU / POZ / MSD...',
      historySubtabAll: 'Wszystko',
      historySubtabNotes: 'Notatki',
      historySubtabAssignment: 'Wydawanie',
      historySectionBlocked: '📦 Zablokowane kwadranty — dziennik',
      historySectionPtl: '📊 Aktywność PTL — dziennik parsowania',
      historySectionChecks: '🔎 Kontrole PTL — zmiany i błędy',
      historySectionSessions: '🚚 Sesje sortowania i wywozu',
      historySectionNotes: '📝 Notatki zmiany — dla wszystkich użytkowników',
      historySectionAssignment: '🎛 Wydawanie — dziennik decyzji',
      historyTableTime: 'Czas',
      historyTableAction: 'Akcja',
      historyTablePtl: 'PTL',
      historyTableQu: 'Kwadrant',
      historyTableQty: 'Ilość',
      historyTableMsd: 'MSD',
      historyTableEvent: 'Zdarzenie',
      historyTableResult: 'Wynik',
      historyTableStatus: 'Status',
      historyTableSorted: 'Sort./Wszystko',
      historyTableUser: 'POZ',
      historyTableStart: 'Start',
      historyTableEnd: 'Koniec',
      historyTableDuration: 'Czas',
      historyTableDetails: 'Szczegóły',
      historyTableAssignmentOrder: 'Zamówienie',
      historyNoteAuthorPlaceholder: 'Twój login / POZ',
      historyNoteTargetPlaceholder: 'PTL / QU / temat',
      historyNoteTextPlaceholder: 'Napisz notatkę dla innych użytkowników...',
      historyNotePriorityNormal: 'Zwykła',
      historyNotePriorityImportant: 'Ważna',
      historyNoteAdd: 'Zapisz',
      historyNoteSaved: 'Notatka zapisana',
      historyNoteTextRequired: 'Wpisz treść notatki',
      historyNoNotes: 'Brak notatek',
      historyNoAssignment: 'Brak historii wydawania',
      historyRefresh: '↻ Odśwież',
      historyPrevious: '← Wstecz',
      historyNext: 'Dalej →',
      historyPage: 'Strona',
      historyPagination: 'Strony historii',
      historyLoading: 'Ładowanie...',
      quadrantCardTitle: 'Karta kwadrantu',
      quadrantCardDescription: 'PK, PTL, kontenery, blokady i sorterzy w jednej osi czasu.',
      quadrantCardOpen: 'Otwórz kartę',
      quadrantCardLoading: 'Ładowanie karty...',
      quadrantCardNoResults: 'Nie znaleziono kwadrantu w zapisanej historii.',
      quadrantCardResults: 'Znaleziono: {count}',
      quadrantCardLive: 'Stan live bieżącego uruchomienia',
      quadrantCardHistorical: 'Stan bieżący nieznany · pokazano ostatni zapis',
      quadrantCardLastStage: 'Ostatni etap',
      quadrantCardContainers: 'Kontenery',
      quadrantCardSorters: 'Sorterzy RFID ↔ POZ',
      quadrantCardBlocked: 'Aktywna blokada',
      quadrantCardTimeline: 'Oś ruchu',
      quadrantCardNoTimeline: 'Nie zapisano jeszcze istotnych zmian.',
      quadrantLookupLabel: 'Numer kwadrantu',
      quadrantCardTransit: 'w tranzycie',
      quadrantCardWay: 'w drodze',
      quadrantCardMissing: 'brakuje',
      quadrantCardSourceTime: 'czas źródłowy',
      quadrantCardUsers: 'Loginy SISU',
      quadrantCardRuntimeChanged: 'Serwer uruchomiono ponownie. Otwórz kartę ponownie po świeżym odświeżeniu.',
      btnLoadMore: 'Załaduj więcej...',
      emptyHistory: 'Historia jest pusta',
      emptyHistoryHint: 'Wpisy pojawią się po kontrolach PTL i akcjach użytkowników',
      modalAddTitle: 'Dodaj zablokowany kwadrant',
      modalAddPtl: 'N PTL',
      modalAddQu: 'N QU',
      modalAddMsd: 'MSD (data i czas)',
      modalAddQty: 'Ilość zabl.',
      modalAddMissingQty: 'Ile sztuk brakuje',
      modalAddReason: 'Powód blokady',
      blockReasonMissingItems: 'Brak sztuk',
      blockReasonContainerNotParked: 'Kontener nie jest zaparkowany',
      blockReasonContainerMissing: 'Kontener zaginął',
      blockReasonUnspecified: 'Nie podano powodu',
      physicalPtlDifferent: 'Kwadrant fizycznie stoi na innym PTL',
      physicalPtlLabel: 'Fizyczne miejsce (PTL)',
      physicalPtlHint: 'Główny PTL pozostaje przypisany w SISU; tutaj wpisz faktyczne miejsce kwadrantu.',
      blockedPhysicalLocation: 'Fizycznie',
      blockedMissingQty: 'Brakuje',
      blockedReadyForResort: 'Gotowy do dosortowania',
      blockedWaitingContainers: 'Czeka na kontenery',
      blockedTrackingNoData: 'Brak świeżych danych o kontenerach',
      blockedContainersProgress: 'Kontenery',
      blockedTransitProgress: 'W tranzycie / w drodze',
      blockedMissingSkuShow: 'Pokaż brakujące SKU',
      blockedMissingSkuHide: 'Ukryj brakujące SKU',
      blockedMissingSkuLoading: 'Pobieram ściany, zamówienia i SKU z SISU…',
      blockedMissingSkuRetry: 'Spróbuj ponownie',
      blockedMissingSkuEmpty: 'SISU nie zwróciło brakujących SKU dla tego kwadrantu.',
      blockedMissingSkuServerOnly: 'Lista SKU jest dostępna tylko w trybie serwerowym QuLISTA.',
      blockedMissingSkuFailed: 'Nie udało się pobrać listy brakujących SKU.',
      blockedMissingSkuWalls: 'Ściany z incydentami',
      blockedMissingSkuOrders: 'Zamówienia',
      blockedMissingSkuUnique: 'Unikalne SKU',
      blockedMissingSkuUnits: 'Brakujące sztuki',
      blockedMissingSkuWall: 'Ściana',
      blockedMissingSkuCell: 'Komórka',
      blockedMissingSkuOrder: 'Zamówienie',
      blockedMissingSkuExpected: 'Oczekiwano',
      blockedMissingSkuScanned: 'Przesortowano',
      blockedMissingSkuMissing: 'Brakuje',
      blockedMissingSkuWallBarcode: 'Kod kreskowy ściany',
      toastFillMissingQty: 'Wpisz liczbę brakujących sztuk',
      toastFillPhysicalPtl: 'Wpisz fizyczny PTL',
      toastBlockedReady: 'Kwadrant jest gotowy do dosortowania',
      toastBlockedAutoClosed: 'Automatycznie zamknięto zablokowane kwadranty',
      blockedAutoClosedReason: 'QU zniknął po udanej kontroli',
      blockedAutoClosedCheckedPtl: 'Sprawdzony PTL',
      blockedAutoClosedObservedQu: 'Nowy QU',
      btnCancel: 'Anuluj',
      btnClose: 'Zamknij',
      btnSubmitAdd: 'Dodaj',
      modalLinkTitle: 'Ustawienia linku',
      modalLinkInput: 'Szablon URL (wstaw {PTL})',
      modalLinkPreview: 'Przykład: dla PTL023A →',
      authTokenSaved: 'Bearer Token zapisany.',
      authTokenSavedBridge: 'SISU połączone. Nowy Bearer zapisano tylko dla tej karty.',
      authTokenInvalid: 'To nie wygląda jak Bearer Token. Potrzebny jest format: Bearer eyJ...',
      authTokenReceivedAuto: 'Bearer Token odebrany automatycznie ✓',
      authBridgeOpeningStatus: 'Otwieram SISU…',
      authBridgeWaitingStatus: 'SISU otwarte. Dokończ logowanie przez skanowanie kodu; QuLISTA odbierze Bearer automatycznie.',
      authBridgeLoginRequiredStatus: 'Dokończ oficjalne logowanie w otwartym oknie SISU.',
      authBridgeTokenTooOldStatus: 'SISU przekazało Bearer ważny krócej niż 10 minut. Poczekaj na odnowienie albo zaloguj się ponownie.',
      authBridgeTokenRejectedStatus: 'Bearer został odrzucony przez SISU. Czekam na odnowiony token z otwartego okna SISU.',
      authBridgeConnectedUntilStatus: 'SISU połączone do {time}. Nie zamykaj okna SISU — odnowiony Bearer zostanie odebrany automatycznie.',
      authBridgeWindowClosedStatus: 'Okno SISU zostało zamknięte. Bieżący Bearer działa do {time}, ale autoodnowienie jest zatrzymane — połącz SISU ponownie.',
      authBridgeReconnectStatus: 'Bearer działa do {time}, ale po przeładowaniu autoodnowienie jest wyłączone. Naciśnij ponownie „Połącz SISU”.',
      authBridgeExtensionMissingStatus: 'Most autoryzacji nie odpowiedział. Zaktualizuj rozszerzenie QuLISTA Work Capture i przeładuj SISU.',
      authBridgeNetworkUnavailableStatus: 'Rozszerzenie nie może odczytać żądań SISU. Zamknij DevTools w oknie SISU, zaktualizuj rozszerzenie do 0.4.0 i połącz SISU ponownie.',
      authBridgePopupBlockedStatus: 'Przeglądarka zablokowała okno SISU. Zezwól na wyskakujące okna i spróbuj ponownie.',
      authBridgeLocalOnlyStatus: 'Automatyczne połączenie działa na tym komputerze przez http://localhost:3000. Tutaj możesz użyć ręcznego Bearer.',
      authBridgeDisconnectedStatus: 'SISU odłączone od tej karty QuLISTA.',
      authBridgeDisconnectedToast: 'SISU odłączone',
      apiSettingsSaved: 'Ustawienia API zapisane ✓',
      apiNoBearerStatus: 'Brak Bearer Token. Połącz SISU albo wklej Bearer ręcznie.',
      apiNoBearerToast: 'Brak Bearer Token',
      authTokenExpiredStatus: 'Bearer Token wygasł. Połącz SISU i w razie potrzeby zaloguj się ponownie kodem.',
      authTokenExpiringStatus: 'Bearer Token zaraz wygaśnie. Zostaw SISU otwarte dla automatycznego odnowienia albo połącz je ponownie.',
      authTokenExpiredToast: 'Bearer Token wygasł',
      authTokenExpiringToast: 'Bearer Token zaraz wygaśnie',
      apiTesting: 'Testuję',
      apiSuccessToast: 'API działa ✓',
      apiErrorPrefix: 'Błąd API: ',
      dashboardRefreshBusy: 'Odświeżanie już trwa',
      dashboardChecked: 'Sprawdzono',
      dashboardErrors: 'błędów',
      dashboardProgressTitle: 'Sprawdzanie PTL',
      progressPending: 'Czeka',
      progressChecking: 'Trwa',
      progressOk: 'OK',
      progressBlocked: 'Zablok.',
      progressEmpty: 'Pusty',
      progressError: 'Błąd',
      minutesShort: 'min',
      autoRefreshEvery: '(co {minutes} min)',
      dashboardAllFailedPreserved: 'API nie zwróciło żadnego PTL. Stare dane nie zostały nadpisane.',
      runnerTitle: 'Wywóz do NPK-2',
      runnerSubtitleEmpty: '0 zadań',
      runnerFilterOpen: 'Do wywozu',
      runnerFilterCompleted: 'Zaparkowane',
      runnerFilterIssue: 'Problemy',
      runnerFilterAll: 'Wszystkie',
      runnerSearchPlaceholder: 'Szukaj PTL / QU / POZ...',
      runnerRefresh: 'Odśwież',
      runnerReady: 'Gotowe do wywozu',
      runnerDone: 'Zaparkowane',
      runnerIssue: 'Nie zaparkowano',
      runnerIssueAction: 'Nie znaleziono',
      runnerReopen: 'Przywróć',
      runnerEmpty: 'Brak gotowych PTL',
      runnerEmptyHint: 'Zadania pojawią się, gdy aktywny PTL stanie się pusty po kontroli',
      runnerRoute: 'Parking 2 -> NPK-2',
      runnerCreated: 'Dodano',
      runnerFinished: 'Zakończono',
      runnerStarted: 'Start',
      runnerSortedBy: 'Sortował',
      runnerCompletedBy: 'Wykonał',
      runnerIssueBy: 'Oznaczył',
      runnerIssueReason: 'Powód',
      runnerOpenCount: 'do wywozu',
      runnerIssueCount: 'problemów',
      runnerCompletedToday: 'wykonano dziś',
      runnerIssuePrompt: 'Powód: brak wózków, już zabrane, nie znaleziono...',
      runnerTaskCreatedToast: 'PTL dodany do wywozu',
      runnerTaskDoneToast: 'Zadanie zamknięte',
      runnerTaskIssueToast: 'Zadanie oznaczone jako problem',
      runnerTaskReopenToast: 'Zadanie przywrócone',
      assignmentTitle: 'Wydawanie kwadrantów',
      assignmentSubtitle: '{orders} aktywnych kwadrantów',
      assignmentImport: 'Import FSK',
      assignmentImportTitle: 'Dane FSK / parkingu',
      assignmentImportText: 'Historyczne Capture nie zasilają stanu roboczego. Kandydaci pojawiają się dopiero po świeżym odświeżeniu PK.',
      assignmentCaptureImportDisabled: 'Capture nie został zaimportowany: wykonaj świeże odświeżenie PK.',
      assignmentImportEmpty: 'Nie zaimportowano jeszcze pliku',
      assignmentImportReading: 'Odczytuję i przetwarzam plik...',
      assignmentImportDone: 'Zaimportowano: {count} · gotowe: {ready} · pickowane: {picking}',
      assignmentImportFailed: 'Nie udało się zaimportować pliku',
      assignmentManualSummary: 'Dodawanie ręczne i demo',
      assignmentDemo: 'Dane demo',
      assignmentRefresh: 'Odśwież',
      assignmentReset: 'Reset',
      assignmentRefLabel: '4 cyfry POZ',
      assignmentRefPlaceholder: '4946',
      assignmentIssue: 'Wydaj',
      assignmentRegisterTitle: 'Nowy sorter',
      assignmentPrzPlaceholder: 'POZ, na przykład POZ4946',
      assignmentPozLabel: 'Login POZ',
      assignmentNameLabel: 'Imię sortera (opcjonalnie)',
      assignmentNamePlaceholder: 'Imię (opcjonalnie)',
      assignmentSaveSorter: 'Zapisz',
      assignmentWaitingEyebrow: 'Oczekuje na POZ',
      assignmentWaitingTitle: 'Wpisz 4 cyfry',
      assignmentWaitingText: 'System wyda pierwszy kwadrant z ręcznej kolejki.',
      assignmentAddOrderTitle: 'Dodaj zamówienie testowe',
      assignmentAddOrder: 'Dodaj',
      assignmentSourceLocation: 'PK',
      assignmentHomePtl: 'Bazowy PTL',
      assignmentRecommendedPtl: 'Rekom. PTL',
      assignmentActualPtl: 'Faktyczny PTL',
      assignmentAssignedPtl: 'Przydzielony PTL',
      assignmentOnPtl: 'Na PTL',
      assignmentPkPlaceholder: 'PK014',
      assignmentRecommendedPtlPlaceholder: 'auto z PK',
      assignmentOrderQuPlaceholder: 'QU000...',
      assignmentOrderQtyPlaceholder: 'Ilość',
      assignmentOrderReadyPlaceholder: 'Got. kont.',
      assignmentOrderTotalPlaceholder: 'Wszystkie kont.',
      assignmentDemoNoteReady: 'Gotowe do przepisania na PTL',
      assignmentDemoNoteParked: 'Kontenery są już na PK',
      assignmentDemoNoteTransit: 'Część kontenerów jeszcze jedzie',
      assignmentDemoNotePicking: 'Kwadrant jest jeszcze pickowany',
      assignmentParkedTitle: 'Wszystkie kontenery zaparkowane',
      assignmentPickedTitle: 'Wszystko spickowane, kontenery jadą',
      assignmentPickingTitle: 'Jeszcze pickowane',
      assignmentReadyTitle: 'Gotowe',
      assignmentActiveTitle: 'Wydane',
      assignmentQueueTitle: 'Kolejka',
      assignmentSortersTitle: 'Sorterzy',
      assignmentUnknownTitle: 'Sortera nie ma w bazie',
      assignmentUnknownText: 'Wpisz POZ i potwierdź powiązanie z RFID.',
      assignmentAssignedTitle: 'Wydano zamówienie',
      assignmentCurrentTitle: 'Bieżące zamówienie',
      assignmentHelpTitle: 'Idź pomagać',
      assignmentHelpText: 'Nie ma teraz pasujących zamówień.',
      assignmentReturnIn: 'Podejdź za około',
      assignmentMinutes: 'min',
      assignmentComplete: 'Zakończ',
      assignmentRelease: 'Wróć do kolejki',
      assignmentReady: 'Gotowe',
      assignmentParked: 'Zaparkowane',
      assignmentPicked: 'Wszystko spickowane',
      assignmentTransit: 'W drodze',
      assignmentPicking: 'Pickowane',
      assignmentQueued: 'W kolejce',
      assignmentAssigned: 'Wydane',
      assignmentCompleted: 'Gotowe',
      assignmentAvailableCount: 'do wydania',
      assignmentActiveCount: 'wydane',
      assignmentWaitingCount: 'czekają',
      assignmentSorterCount: 'sorterów',
      assignmentSorterIdle: 'Wolny',
      assignmentEmptyActive: 'Brak aktywnych wydań',
      assignmentEmptyParked: 'Brak w pełni zaparkowanych kwadrantów',
      assignmentEmptyPicked: 'Brak spickowanych kwadrantów w drodze',
      assignmentEmptyPicking: 'Brak pickowanych kwadrantów',
      assignmentEmptyReady: 'Brak gotowych kwadrantów',
      assignmentEmptyQueue: 'Kolejka pusta',
      assignmentEmptySorters: 'Brak sorterów',
      assignmentSorterSaved: 'Sorter zapisany',
      assignmentOrderAdded: 'Zamówienie dodane',
      assignmentQueueAdd: 'Do kolejki',
      assignmentQueueRemove: 'Usuń',
      assignmentQueueUp: 'Wyżej',
      assignmentQueueDown: 'Niżej',
      assignmentPrint: 'Drukuj',
      assignmentDemoLoaded: 'Dane demo załadowane',
      assignmentResetDone: 'Wydawanie zresetowane',
      assignmentRefRequired: 'Wpisz dokładnie 4 cyfry POZ',
      assignmentPrzRequired: 'Wpisz login POZ',
      assignmentConfirmReset: 'Zresetować wydawanie i kolejkę? Sorterzy zostaną w bazie.',
      assignmentParkingRefresh: 'Odśwież PK',
      assignmentParkingRefreshing: 'Odświeżam wszystkie strony PK...',
      assignmentParkingFresh: 'PK odświeżone',
      assignmentParkingStale: 'Dane PK są nieaktualne',
      assignmentParkingNever: 'Nie pobrano jeszcze danych PK na żywo',
      assignmentHistoryImportDone: 'Dodano historię Capture: {snapshots} migawek · {events} zmian. Kolejka bez zmian.',
      assignmentCandidateChanged: 'Kandydat się zmienił. Odśwież PK i sprawdź go ponownie.',
      assignmentCandidateStale: 'Kandydat jest nieaktualny. Najpierw odśwież PK.',
      assignmentCandidateNotReady: 'Kandydat nie jest już gotowy do kolejki.',
      assignmentPkStatus: 'Aktualny status PK',
      assignmentCandidateNotInLatest: 'Brak w ostatnim odświeżeniu PK',
      assignmentReviewTitle: 'Kolejka wymaga sprawdzenia',
      assignmentReviewText: 'Pierwszego elementu kolejki nie można teraz wydać: odśwież PK/PTL albo zmień kolejkę ręcznie.',
      assignmentPickedPercent: 'Spickowano',
      assignmentFlowPicking: 'Jeszcze pickowane',
      assignmentFlowPicked: 'Wszystko spickowane',
      assignmentFlowMoving: 'Kontenery jadą',
      assignmentFlowParked: 'Zaparkowane',
      assignmentFlowReady: 'Gotowe',
      assignmentFlowQueued: 'Kolejka',
      assignmentFlowIssued: 'Wydane',
      assignmentFlowPtl: 'Na PTL',
      assignmentFlowSorted: 'Historia',
      autoRefreshOn: 'Autoodświeżanie włączone',
      autoRefreshOff: 'Autoodświeżanie wyłączone',
      ptlActionOpenSisu: 'Otwórz w SISU',
      ptlActionQueueQu: 'Dodaj QU do kolejki',
      ptlActionBlockQu: 'Zablokuj kwadrant',
      ptlActionTitle: 'Akcje dla {PTL}',
      lastMove: 'Ostatni ruch',
      staleData: 'Stare dane',
      authDeniedShort: 'HTTP 403: autoryzacja',
      containersShort: 'kont.',
      logsOnlyServer: 'Logi są dostępne tylko po uruchomieniu przez serwer',
      diagnosticsOnlyServer: 'Diagnostyka jest dostępna tylko po uruchomieniu przez serwer',
      diagnosticsExported: 'Diagnostyka wyeksportowana',
      diagnosticsErrorPrefix: 'Błąd diagnostyki: ',
      toastSavedLink: 'Szablon linku został zapisany',
      toastSavedInterval: 'Interwał odświeżania:',
      toastGeneratedPtl: 'Lista PTL zaktualizowana:',
      toastExportedData: 'Dane wyeksportowane',
      toastImportedData: 'Dane zaimportowane',
      toastImportError: 'Błąd importu: nieprawidłowy format',
      toastRemoved: 'Wpis usunięty',
      toastAdded: 'Dodano',
      toastFillPtlQu: 'Wypełnij N PTL oraz N QU',
      toastHistoryExported: 'Historia została wyeksportowana',
      serverNetworkMode: 'Tryb sieciowy',
      serverNetworkDesc: 'Link dla innych:',
      serverNetworkHint: 'Inne komputery w sieci mogą wejść pod ten link w dowolnej przeglądarce',
      serverLocalMode: 'Tryb lokalny',
      serverLocalDesc: 'Adres tego komputera:',
      serverLocalHint: 'Uruchomienie diagnostyczne/lokalne działa tylko na tym komputerze',
      serverConnectedUsers: 'Połączeni użytkownicy',
      btnCopy: '📋 Kopiuj',
      btnCopied: '✓ Skopiowano',
      hoursOverdue: 'Przeterminowane!',
      hoursMin: 'min',
      hoursHr: 'godz',
      hoursDay: 'dni',
      statusSorting: 'Sort.',
      statusBlocked: 'Zablok.',
      statusStop: 'Stop',
      statusEmpty: 'Pusty',
      statusWaiting: 'Oczek.',
      dashboardActive: 'aktywnych',
      dashboardLastAttempt: 'Próba',
      dashboardLastSuccess: 'Sukces',
      dashboardNeverUpdated: 'Brak udanego odświeżenia',
      dashboardDataStale: 'dane są nieaktualne',
      dashboardWaitingSetup: 'Oczekiwanie na konfigurację',
      actionAdded: 'Dodano',
      actionResolved: 'Usunięto',
      actionAutoClosed: 'Zamknięto auto',
      actionCleared: 'Wyczysz.',
      eventAppeared: 'Pojaw.',
      eventDisappeared: 'Znik.',
      eventChanged: 'Zmiana',
      previousStatus: 'Było:',
      blockedDuration: 'Zablok.',
      confirmClearAll: 'Usunąć wszystkie wpisy?',
      recordsCount: 'wpisów',
    }
  };

  // ============================================
  // State
  // ============================================
  const migratedAuthToken = sessionStorage.getItem(STORAGE.AUTH_TOKEN) || '';
  safeRemoveLocalStorage(STORAGE.AUTH_TOKEN);

  let state = {
    blocked: normalizeBlockedEntriesClient(loadJSON(STORAGE.BLOCKED, [])),
    linkTemplate: localStorage.getItem(STORAGE.LINK_TEMPLATE) || DEFAULT_LINK_TEMPLATE,
    refreshInterval: parseInt(localStorage.getItem(STORAGE.REFRESH_INTERVAL)) || DEFAULT_REFRESH_INTERVAL,
    ptlList: loadJSON(STORAGE.PTL_LIST, []),
    dashboardData: {},
    runnerTasks: loadJSON(STORAGE.RUNNER_TASKS, []),
    assignment: loadJSON(STORAGE.ASSIGNMENT, { sorters: [], orders: [], events: [], settings: {} }),
    parking: { current: [], events: [], snapshots: [], latestLiveSnapshot: null, stats: {} },
    quadrantCardData: null,
    serverRuntimeId: null,
    gridColumns: parseInt(localStorage.getItem(STORAGE.GRID_COLUMNS)) || 4,
    autoRefresh: localStorage.getItem(STORAGE.AUTO_REFRESH) === 'true',
    lang: localStorage.getItem(STORAGE.LANG) || 'uk',
    authToken: migratedAuthToken,
    ffmCenter: localStorage.getItem(STORAGE.FFM_CENTER) || 'ZARAPOL',
    apiTemplate: localStorage.getItem(STORAGE.API_TEMPLATE) || DEFAULT_API_TEMPLATE,
    ptlStatusApi: normalizePTLStatusApi(localStorage.getItem(STORAGE.PTL_STATUS_API)),
  };
  const pendingRunnerCompletionIds = new Set();
  const pendingCheckHistoryRecords = [];
  let pendingCheckHistoryFlushPromise = null;
  let pendingCheckHistoryRetryTimer = null;
  const CHECK_HISTORY_BATCH_SIZE = 500;
  const CHECK_HISTORY_RETRY_DELAY_MS = 5_000;

  function filterPendingRunnerCompletions(tasks) {
    return (Array.isArray(tasks) ? tasks : [])
      .filter(task => !pendingRunnerCompletionIds.has(task?.id));
  }

  // Migration: if the saved link template points to the API or is missing the {PTL} placeholder, revert it.
  if (state.linkTemplate.includes('sisuapi.inditex.com') || !state.linkTemplate.includes('{PTL}')) {
    state.linkTemplate = DEFAULT_LINK_TEMPLATE;
    safeSetLocalStorage(STORAGE.LINK_TEMPLATE, state.linkTemplate);
  }
  if (!state.apiTemplate.includes('{PTL}')) {
    state.apiTemplate = DEFAULT_API_TEMPLATE;
    safeSetLocalStorage(STORAGE.API_TEMPLATE, state.apiTemplate);
  }
  if (!state.ptlStatusApi || localStorage.getItem(STORAGE.PTL_STATUS_API) === LEGACY_PTL_STATUS_API) {
    state.ptlStatusApi = normalizePTLStatusApi(state.ptlStatusApi);
    safeSetLocalStorage(STORAGE.PTL_STATUS_API, state.ptlStatusApi);
  }
  const normalizedStoredAuthToken = normalizeAuthToken(state.authToken);
  if (state.authToken && !normalizedStoredAuthToken) {
    state.authToken = '';
    sessionStorage.removeItem(STORAGE.AUTH_TOKEN);
    safeRemoveLocalStorage(STORAGE.AUTH_TOKEN);
  } else {
    state.authToken = normalizedStoredAuthToken || '';
    if (state.authToken) sessionStorage.setItem(STORAGE.AUTH_TOKEN, state.authToken);
  }

  initClientDiagnostics();

  function maskSensitive(value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]');
  }

  function getSafeCurrentUrl() {
    const sensitiveKeys = ['qulistaAuthToken', 'authorization', 'token', 'access_token', 'id_token'];
    try {
      const url = new URL(window.location.href);
      sensitiveKeys.forEach(key => url.searchParams.delete(key));

      if (url.hash) {
        const hashText = url.hash.replace(/^#/, '');
        const hashParams = new URLSearchParams(hashText);
        let changed = false;
        sensitiveKeys.forEach(key => {
          if (hashParams.has(key)) {
            hashParams.delete(key);
            changed = true;
          }
        });
        if (changed) {
          const nextHash = hashParams.toString();
          url.hash = nextHash ? `#${nextHash}` : '';
        }
      }
      return maskSensitive(url.href);
    } catch {
      return maskSensitive(window.location.href)
        .replace(/([?#&](?:qulistaAuthToken|authorization|token|access_token|id_token)=)[^&#]+/gi, '$1[REDACTED]');
    }
  }

  function getAuthTokenInfo(token) {
    const normalized = normalizeAuthToken(token);
    if (!normalized) {
      return { present: Boolean(token), validFormat: false };
    }

    const jwt = normalized.replace(/^Bearer\s+/i, '');
    const parts = jwt.split('.');
    const info = {
      present: true,
      validFormat: true,
      tokenLength: jwt.length,
      exp: null,
      expiresInSec: null,
      isExpired: null,
      iat: null,
      nbf: null,
    };

    try {
      const payload = parts[1]
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .padEnd(Math.ceil(parts[1].length / 4) * 4, '=');
      const parsed = JSON.parse(atob(payload));
      if (typeof parsed.exp === 'number') {
        info.exp = parsed.exp;
        info.expiresInSec = parsed.exp - Math.floor(Date.now() / 1000);
        info.isExpired = info.expiresInSec <= 0;
      }
      if (typeof parsed.iat === 'number') info.iat = parsed.iat;
      if (typeof parsed.nbf === 'number') info.nbf = parsed.nbf;
    } catch {
      info.payloadReadable = false;
    }

    return info;
  }

  function getAuthTokenBlock(minTtlSec = 0) {
    const info = getAuthTokenInfo(state.authToken);
    if (!info.present || !info.validFormat) {
      return {
        blocked: true,
        reason: 'missing_or_invalid_token',
        info,
        status: t('apiNoBearerStatus'),
        toast: t('apiNoBearerToast'),
      };
    }

    if (info.isExpired) {
      return {
        blocked: true,
        reason: 'expired_token',
        info,
        status: t('authTokenExpiredStatus'),
        toast: t('authTokenExpiredToast'),
      };
    }

    if (typeof info.expiresInSec === 'number' && info.expiresInSec <= minTtlSec) {
      return {
        blocked: true,
        reason: 'token_expires_soon',
        info,
        status: t('authTokenExpiringStatus'),
        toast: t('authTokenExpiringToast'),
      };
    }

    return { blocked: false, reason: null, info };
  }

  function clientLog(level, event, extra) {
    if (!isServerMode()) return;
    let safeExtra = null;
    if (extra) {
      try {
        safeExtra = JSON.parse(maskSensitive(extra));
      } catch {
        safeExtra = { message: maskSensitive(String(extra)) };
      }
    }
    const payload = {
      level,
      event,
      message: extra?.message || null,
      stack: extra?.stack || null,
      url: getSafeCurrentUrl(),
      extra: safeExtra,
    };
    fetch('/api/log/client', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }

  function normalizeAuthToken(value) {
    const token = String(value || '').trim();
    if (!token) return '';
    if (/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(token)) {
      return token.replace(/^Bearer\s+/i, 'Bearer ');
    }
    if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
      return 'Bearer ' + token;
    }
    return null;
  }

  function saveAuthToken(token, source = 'manual') {
    const normalized = normalizeAuthToken(token);
    if (!normalized) return false;

    const changed = state.authToken !== normalized;
    state.authToken = normalized;
    sessionStorage.setItem(STORAGE.AUTH_TOKEN, normalized);
    safeRemoveLocalStorage(STORAGE.AUTH_TOKEN);

    const settingsAuth = $('#settingsAuthToken');
    if (settingsAuth) settingsAuth.value = '';

    const statusEl = $('#apiTestStatus');
    if (statusEl) {
      statusEl.textContent = source === 'bridge'
        ? t('authTokenSavedBridge')
        : t('authTokenSaved');
    }
    clientLog('info', 'auth_token_saved', { source, auth: getAuthTokenInfo(normalized) });
    if (changed) {
      queueMicrotask(() => {
        requestDashboardRefresh('auth_token_changed');
        requestParkingRefresh('auth_token_changed');
      });
    }
    return true;
  }

  function clearAuthToken(statusKey = '') {
    state.authToken = '';
    sessionStorage.removeItem(STORAGE.AUTH_TOKEN);
    safeRemoveLocalStorage(STORAGE.AUTH_TOKEN);
    const settingsAuth = $('#settingsAuthToken');
    if (settingsAuth) settingsAuth.value = '';
    if (statusKey) {
      const statusEl = $('#apiTestStatus');
      if (statusEl) statusEl.textContent = t(statusKey);
    }
  }

  function warnInvalidAuthToken(statusEl) {
    const message = t('authTokenInvalid');
    if (statusEl) statusEl.textContent = message;
    showToast(message, 'error');
    clientLog('warn', 'auth_token_invalid_format');
  }

  function isTrustedQuListaAuthOrigin(origin) {
    try {
      const parsed = new URL(origin);
      return parsed.origin === origin
        && parsed.protocol === 'http:'
        && ['localhost', '127.0.0.1'].includes(parsed.hostname)
        && ['3000', '3100'].includes(parsed.port);
    } catch {
      return false;
    }
  }

  function createSecureNonce() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode(...bytes))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
  }

  function encodeAuthBridgeWindowName(appOrigin, sessionNonce) {
    const payload = btoa(JSON.stringify({
      version: AUTH_BRIDGE_VERSION,
      appOrigin,
      sessionNonce,
    })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    return `qulista-auth:${payload}`;
  }

  function setAuthBridgeStatus(message) {
    const statusEl = $('#apiTestStatus');
    if (statusEl) statusEl.textContent = message;
  }

  function safeAuthBridgeCode(value, fallback = 'unknown') {
    const text = String(value || '').trim().toLowerCase();
    return /^[a-z0-9_-]{1,64}$/.test(text) ? text : fallback;
  }

  function safeAuthBridgeInfo(value) {
    const exp = Number(value?.exp);
    const expiresInSec = Number(value?.expiresInSec);
    const tokenLength = Number(value?.tokenLength);
    const revision = Number(value?.revision);
    return {
      source: safeAuthBridgeCode(value?.source),
      exp: Number.isFinite(exp) ? exp : null,
      expiresInSec: Number.isFinite(expiresInSec) ? Math.floor(expiresInSec) : null,
      tokenLength: Number.isFinite(tokenLength) ? tokenLength : null,
      revision: Number.isFinite(revision) ? revision : null,
    };
  }

  function resetAuthBridgeSession() {
    if (authBridgeReadyTimer) clearTimeout(authBridgeReadyTimer);
    if (authBridgeWindowMonitor) clearInterval(authBridgeWindowMonitor);
    authBridgeReadyTimer = null;
    authBridgeWindowMonitor = null;
    authBridgeChallenge = null;
    authBridgeDocumentNonce = '';
    authBridgeSessionNonce = '';
    authBridgeWindow = null;
  }

  function signalAuthBridgeDisconnect() {
    if (!authBridgeWindow || !authBridgeSessionNonce || !authBridgeDocumentNonce) return;
    try {
      authBridgeWindow.postMessage({
        type: 'qulista-auth-disconnect',
        version: AUTH_BRIDGE_VERSION,
        sessionNonce: authBridgeSessionNonce,
        documentNonce: authBridgeDocumentNonce,
      }, SISU_AUTH_ORIGIN);
    } catch {}
  }

  function requestAuthBridgeToken() {
    if (!authBridgeWindow || !authBridgeSessionNonce || !authBridgeDocumentNonce) return false;
    if (authBridgeChallenge && authBridgeChallenge.expiresAt >= Date.now()) return true;
    const challenge = createSecureNonce();
    const expiresAt = Date.now() + AUTH_BRIDGE_CHALLENGE_TTL_MS;
    authBridgeChallenge = { challenge, expiresAt, documentNonce: authBridgeDocumentNonce };
    try {
      authBridgeWindow.postMessage({
        type: 'qulista-auth-challenge',
        version: AUTH_BRIDGE_VERSION,
        sessionNonce: authBridgeSessionNonce,
        documentNonce: authBridgeDocumentNonce,
        challenge,
        expiresAt,
      }, SISU_AUTH_ORIGIN);
      return true;
    } catch {
      authBridgeChallenge = null;
      return false;
    }
  }

  function receiveAuthTokenFromBridge(token, source = 'unknown') {
    const normalized = normalizeAuthToken(token);
    const info = getAuthTokenInfo(normalized);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!normalized || !Number.isFinite(Number(info.exp))) {
      warnInvalidAuthToken($('#apiTestStatus'));
      return false;
    }
    if (Number(info.expiresInSec) <= PARKING_MIN_TOKEN_TTL_SEC
        || (Number.isFinite(Number(info.nbf)) && Number(info.nbf) > nowSeconds + 30)) {
      setAuthBridgeStatus(t('authBridgeTokenTooOldStatus'));
      clientLog('warn', 'auth_bridge_token_rejected_ttl', {
        source: safeAuthBridgeCode(source),
        auth: info,
      });
      return false;
    }
    if (!saveAuthToken(normalized, 'bridge')) return false;
    const time = new Date(Number(info.exp) * 1000).toLocaleTimeString(state.lang === 'pl' ? 'pl-PL' : 'uk-UA', {
      hour: '2-digit',
      minute: '2-digit',
    });
    setAuthBridgeStatus(t('authBridgeConnectedUntilStatus').replace('{time}', time));
    clientLog('info', 'auth_bridge_token_accepted', {
      source: safeAuthBridgeCode(source),
      auth: info,
    });
    showToast(t('authTokenReceivedAuto'), 'success');
    return true;
  }

  function handleAuthBridgeMessage(event) {
    if (!authBridgeWindow
        || event.source !== authBridgeWindow
        || event.origin !== SISU_AUTH_ORIGIN) return;
    const data = event.data || {};
    if (data.version !== AUTH_BRIDGE_VERSION
        || data.sessionNonce !== authBridgeSessionNonce) return;

    if (data.type === 'qulista-auth-ready') {
      if (!/^[A-Za-z0-9_-]{32,64}$/.test(String(data.documentNonce || ''))) return;
      authBridgeDocumentNonce = data.documentNonce;
      authBridgeChallenge = null;
      if (authBridgeReadyTimer) clearTimeout(authBridgeReadyTimer);
      authBridgeReadyTimer = null;
      setAuthBridgeStatus(!data.capabilities?.network && data.reason
        ? t('authBridgeNetworkUnavailableStatus')
        : t('authBridgeWaitingStatus'));
      clientLog('info', 'auth_bridge_ready', {
        extensionVersion: /^\d+\.\d+\.\d+$/.test(String(data.extensionVersion || ''))
          ? data.extensionVersion
          : null,
        network: Boolean(data.capabilities?.network),
        storage: Boolean(data.capabilities?.storage),
        networkMode: safeAuthBridgeCode(data.networkMode, 'none'),
        reason: data.reason ? safeAuthBridgeCode(data.reason) : null,
      });
      requestAuthBridgeToken();
      return;
    }

    if (data.documentNonce !== authBridgeDocumentNonce || !authBridgeDocumentNonce) return;
    if (data.type === 'qulista-auth-diagnostic') {
      if (data.stage === 'network_bridge' && ['error', 'detached'].includes(data.status)) {
        setAuthBridgeStatus(t('authBridgeNetworkUnavailableStatus'));
      } else if (data.stage === 'network_bridge' && data.status === 'ready') {
        const info = getAuthTokenInfo(state.authToken);
        if (Number.isFinite(Number(info.exp)) && Number(info.exp) > Date.now() / 1000) {
          const time = new Date(Number(info.exp) * 1000).toLocaleTimeString(state.lang === 'pl' ? 'pl-PL' : 'uk-UA', {
            hour: '2-digit',
            minute: '2-digit',
          });
          setAuthBridgeStatus(t('authBridgeConnectedUntilStatus').replace('{time}', time));
        } else {
          setAuthBridgeStatus(t('authBridgeWaitingStatus'));
        }
      }
      clientLog(['error', 'detached'].includes(data.status) ? 'warn' : 'info', 'auth_bridge_diagnostic', {
        stage: safeAuthBridgeCode(data.stage),
        status: safeAuthBridgeCode(data.status),
        mode: data.mode ? safeAuthBridgeCode(data.mode) : null,
        reason: data.reason ? safeAuthBridgeCode(data.reason) : null,
      });
      return;
    }
    if (data.type === 'qulista-auth-token-available') {
      clientLog('info', 'auth_bridge_token_available', {
        source: safeAuthBridgeCode(data.source),
        auth: safeAuthBridgeInfo(data.auth),
      });
      requestAuthBridgeToken();
      return;
    }
    if (data.type === 'qulista-auth-status' && data.status === 'login_required') {
      authBridgeChallenge = null;
      setAuthBridgeStatus(t('authBridgeLoginRequiredStatus'));
      clientLog('info', 'auth_bridge_status', {
        status: 'login_required',
        source: data.source ? safeAuthBridgeCode(data.source) : null,
      });
      return;
    }
    if (data.type === 'qulista-auth-status' && data.status === 'token_expiring') {
      authBridgeChallenge = null;
      setAuthBridgeStatus(t('authBridgeTokenTooOldStatus'));
      clientLog('warn', 'auth_bridge_status', {
        status: 'token_expiring',
        source: data.source ? safeAuthBridgeCode(data.source) : null,
      });
      return;
    }
    if (data.type === 'qulista-auth-status' && data.status === 'bridge_unavailable') {
      authBridgeChallenge = null;
      setAuthBridgeStatus(t('authBridgeNetworkUnavailableStatus'));
      clientLog('warn', 'auth_bridge_status', {
        status: 'bridge_unavailable',
        reason: data.reason ? safeAuthBridgeCode(data.reason) : null,
      });
      return;
    }
    if (data.type !== 'qulista-auth-token') return;

    const pending = authBridgeChallenge;
    if (!pending
        || pending.expiresAt < Date.now()
        || pending.documentNonce !== data.documentNonce
        || pending.challenge !== data.challenge) return;
    authBridgeChallenge = null;
    clientLog('info', 'auth_bridge_token_received', {
      source: safeAuthBridgeCode(data.source),
      auth: safeAuthBridgeInfo(data.auth),
    });
    receiveAuthTokenFromBridge(data.token, data.source);
  }

  function startSisuAuthBridge() {
    signalAuthBridgeDisconnect();
    resetAuthBridgeSession();
    if (!isTrustedQuListaAuthOrigin(window.location.origin)) {
      setAuthBridgeStatus(t('authBridgeLocalOnlyStatus'));
      showToast(t('authBridgeLocalOnlyStatus'), 'error');
      return false;
    }

    const sessionNonce = createSecureNonce();
    const windowName = encodeAuthBridgeWindowName(window.location.origin, sessionNonce);
    setAuthBridgeStatus(t('authBridgeOpeningStatus'));
    const opened = window.open(SISU_AUTH_URL, windowName);
    if (!opened) {
      setAuthBridgeStatus(t('authBridgePopupBlockedStatus'));
      showToast(t('authBridgePopupBlockedStatus'), 'error');
      return false;
    }

    authBridgeWindow = opened;
    authBridgeSessionNonce = sessionNonce;
    setAuthBridgeStatus(t('authBridgeWaitingStatus'));
    authBridgeWindowMonitor = setInterval(() => {
      if (!authBridgeWindow?.closed) return;
      const info = getAuthTokenInfo(state.authToken);
      clientLog('warn', 'auth_bridge_window_closed', { auth: info });
      resetAuthBridgeSession();
      if (Number.isFinite(Number(info.exp)) && Number(info.exp) > Date.now() / 1000) {
        const time = new Date(Number(info.exp) * 1000).toLocaleTimeString(state.lang === 'pl' ? 'pl-PL' : 'uk-UA', {
          hour: '2-digit',
          minute: '2-digit',
        });
        setAuthBridgeStatus(t('authBridgeWindowClosedStatus').replace('{time}', time));
      } else {
        setAuthBridgeStatus(t('authBridgeDisconnectedStatus'));
      }
    }, 2000);
    authBridgeReadyTimer = setTimeout(() => {
      if (authBridgeSessionNonce === sessionNonce && !authBridgeDocumentNonce) {
        setAuthBridgeStatus(t('authBridgeExtensionMissingStatus'));
        clientLog('warn', 'auth_bridge_ready_timeout', {
          timeoutMs: AUTH_BRIDGE_READY_TIMEOUT_MS,
        });
      }
    }, AUTH_BRIDGE_READY_TIMEOUT_MS);
    clientLog('info', 'auth_bridge_started', { appOrigin: window.location.origin });
    return true;
  }

  function disconnectSisuAuth() {
    signalAuthBridgeDisconnect();
    resetAuthBridgeSession();
    clearAuthToken('authBridgeDisconnectedStatus');
    showToast(t('authBridgeDisconnectedToast'), 'info');
    clientLog('info', 'auth_bridge_disconnected');
  }

  function initAuthBridge() {
    window.addEventListener('message', handleAuthBridgeMessage);
    window.addEventListener('pagehide', signalAuthBridgeDisconnect);
  }

  function initClientDiagnostics() {
    window.addEventListener('error', (event) => {
      clientLog('error', 'browser_error', {
        message: event.message,
        source: event.filename,
        line: event.lineno,
        column: event.colno,
        stack: event.error?.stack || null,
      });
    });

    window.addEventListener('unhandledrejection', (event) => {
      const reason = event.reason || {};
      clientLog('error', 'browser_unhandled_rejection', {
        message: reason.message || String(reason),
        stack: reason.stack || null,
      });
    });

    window.addEventListener('beforeunload', () => {
      if (!dashboardRefreshInFlight || !dashboardRefreshState || !isServerMode()) return;
      const payload = {
        level: 'warn',
        event: 'dashboard_refresh_interrupted',
        url: getSafeCurrentUrl(),
        extra: {
          ...dashboardRefreshState,
          reason: 'browser_unload',
          interruptedAt: new Date().toISOString(),
        },
      };
      try {
        fetch('/api/log/client', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          keepalive: true,
        }).catch(() => {});
      } catch {
        // The page is closing; best-effort logging only.
      }
    });
  }

  function getStaleDashboardReason(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
    const entries = Object.values(data).filter(Boolean);
    if (!entries.length) return '';

    const errorEntries = entries.filter(item => item && item.status === 'error');
    if (errorEntries.length !== entries.length) return '';

    const messages = errorEntries.map(item => [
      item.error,
      item.lastError,
      item.apiMessage,
      item.raw ? JSON.stringify(item.raw) : '',
    ].filter(Boolean).join(' '));

    const allAuthDenied = messages.length > 0 && messages.every(message =>
      /403|explicit deny|not authorized|unauthori[sz]ed|forbidden/i.test(message)
    );

    if (allAuthDenied) return 'all_auth_denied_errors';
    if (entries.length >= 3) return 'all_error_dashboard';
    return '';
  }

  function clearDashboardData(reason) {
    state.dashboardData = {};
    dashboardCheckProgress = {};
    if (isServerMode()) safeRemoveLocalStorage(STORAGE.DASHBOARD_DATA);
    else safeSetLocalJSON(STORAGE.DASHBOARD_DATA, {});
    clientLog('warn', 'dashboard_stale_errors_cleared', { reason });
  }

  /** Translate a key to currently selected language */
  function t(key) {
    const dict = TRANSLATIONS[state.lang] || TRANSLATIONS.uk;
    return dict[key] || key;
  }

  /** Translate all static UI elements in DOM */
  function translateUI() {
    document.documentElement.lang = state.lang === 'pl' ? 'pl' : 'uk';
    document.title = t('headerTitle');

    // Header
    const headerTitle = $('#headerTitle');
    if (headerTitle) headerTitle.textContent = t('headerTitle');
    const btnAddEntry = $('#btnAddEntry');
    if (btnAddEntry) {
      btnAddEntry.textContent = t('btnAddEntry');
      btnAddEntry.title = t('modalAddTitle');
    }
    const btnSettingsLink = $('#btnSettingsLink');
    if (btnSettingsLink) {
      btnSettingsLink.textContent = t('btnSettingsLink');
      btnSettingsLink.title = t('modalLinkTitle');
    }

    // Tabs
    const tabBlocked = document.querySelector('[data-tab="blocked"]');
    if (tabBlocked) tabBlocked.textContent = t('tabBlocked');
    const tabDashboard = document.querySelector('[data-tab="dashboard"]');
    if (tabDashboard) tabDashboard.textContent = t('tabDashboard');
    const tabRunner = document.querySelector('[data-tab="runner"]');
    if (tabRunner) tabRunner.textContent = t('tabRunner');
    const tabAssignment = document.querySelector('[data-tab="assignment"]');
    if (tabAssignment) tabAssignment.textContent = t('tabAssignment');
    const tabScanner = document.querySelector('[data-tab="scanner"]');
    if (tabScanner) tabScanner.textContent = t('tabScanner');
    const tabSettings = document.querySelector('[data-tab="settings"]');
    if (tabSettings) tabSettings.textContent = t('tabSettings');
    const tabHistory = document.querySelector('[data-tab="history"]');
    if (tabHistory) tabHistory.textContent = t('tabHistory');

    // Tab Blocked
    const pTitleBlocked = document.querySelector('#tab-blocked .panel__title');
    if (pTitleBlocked) pTitleBlocked.textContent = t('panelTitleBlocked');
    const btnClearAll = $('#btnClearAll');
    if (btnClearAll) {
      btnClearAll.textContent = t('btnClearAll');
      btnClearAll.title = t('btnClearAll');
    }
    
    // Table Headers
    const bTableHeaders = document.querySelectorAll('#blockedTable th');
    if (bTableHeaders.length >= 7) {
      bTableHeaders[0].textContent = t('tablePtl');
      bTableHeaders[1].textContent = t('tableQu');
      bTableHeaders[2].textContent = t('tableMsd');
      bTableHeaders[3].textContent = t('tableQty');
      bTableHeaders[4].textContent = t('tableBlockInfo');
      bTableHeaders[5].textContent = t('tableCheck');
    }
    const emptyStateText = document.querySelector('#emptyState .empty-state__text');
    if (emptyStateText) emptyStateText.textContent = t('emptyBlocked');
    const emptyStateHint = document.querySelector('#emptyState .empty-state__hint');
    if (emptyStateHint) emptyStateHint.textContent = t('emptyBlockedHint');

    // Tab Dashboard
    const pTitleDashboard = document.querySelector('#tab-dashboard .panel__title');
    if (pTitleDashboard) pTitleDashboard.textContent = t('panelTitleDashboard');
    const btnRefreshAll = $('#btnRefreshAll');
    if (btnRefreshAll) btnRefreshAll.textContent = t('btnRefreshAll');
    const gridScaleLabel = document.querySelector('.dashboard-controls__label');
    if (gridScaleLabel) gridScaleLabel.textContent = t('gridScale');
    const gridScaleValue = $('#gridScaleLabel');
    if (gridScaleValue) gridScaleValue.textContent = `${state.gridColumns} ${t('gridColumnsSuffix')}`;
    const dashboardSearch = $('#dashboardSearchLogin');
    if (dashboardSearch) dashboardSearch.placeholder = t('dashboardSearchPlaceholder');
    const dashboardSort = $('#dashboardSort');
    if (dashboardSort && dashboardSort.options.length >= 4) {
      dashboardSort.options[0].textContent = t('dashboardSortDefault');
      dashboardSort.options[1].textContent = t('dashboardSortMsd');
      dashboardSort.options[2].textContent = t('dashboardSortQty');
      dashboardSort.options[3].textContent = t('dashboardSortLastActive');
    }
    const autoRefreshLabel = document.querySelector('.auto-refresh label[for="autoRefreshToggle"]');
    if (autoRefreshLabel) autoRefreshLabel.textContent = t('autoRefresh');
    const emptyDashboardText = document.querySelector('#dashboardEmpty .empty-state__text');
    if (emptyDashboardText) emptyDashboardText.textContent = t('emptyDashboard');
    const emptyDashboardHint = document.querySelector('#dashboardEmpty .empty-state__hint');
    if (emptyDashboardHint) emptyDashboardHint.textContent = t('emptyDashboardHint');

    // Tab Runner
    const pTitleRunner = document.querySelector('#tab-runner .panel__title');
    if (pTitleRunner) pTitleRunner.textContent = t('runnerTitle');
    const runnerFilter = $('#runnerStatusFilter');
    if (runnerFilter && runnerFilter.options.length >= 4) {
      runnerFilter.options[0].textContent = t('runnerFilterOpen');
      runnerFilter.options[1].textContent = t('runnerFilterCompleted');
      runnerFilter.options[2].textContent = t('runnerFilterIssue');
      runnerFilter.options[3].textContent = t('runnerFilterAll');
    }
    const runnerSearch = $('#runnerSearch');
    if (runnerSearch) runnerSearch.placeholder = t('runnerSearchPlaceholder');
    const btnRefreshRunner = $('#btnRefreshRunner');
    if (btnRefreshRunner) btnRefreshRunner.textContent = t('runnerRefresh');
    const emptyRunnerText = document.querySelector('#runnerEmpty .empty-state__text');
    if (emptyRunnerText) emptyRunnerText.textContent = t('runnerEmpty');
    const emptyRunnerHint = document.querySelector('#runnerEmpty .empty-state__hint');
    if (emptyRunnerHint) emptyRunnerHint.textContent = t('runnerEmptyHint');

    // Tab Assignment
    const pTitleAssignment = document.querySelector('#tab-assignment .panel__title');
    if (pTitleAssignment) pTitleAssignment.textContent = t('assignmentTitle');
    const btnAssignmentImport = $('#btnAssignmentImport');
    if (btnAssignmentImport) btnAssignmentImport.textContent = t('assignmentImport');
    const btnAssignmentDemo = $('#btnAssignmentDemo');
    if (btnAssignmentDemo) btnAssignmentDemo.textContent = t('assignmentDemo');
    const btnAssignmentRefresh = $('#btnAssignmentRefresh');
    if (btnAssignmentRefresh) btnAssignmentRefresh.textContent = t('assignmentParkingRefresh');
    const assignmentRefLabel = document.querySelector('label[for="assignmentRefInput"]');
    if (assignmentRefLabel) assignmentRefLabel.textContent = t('assignmentRefLabel');
    const assignmentRefInput = $('#assignmentRefInput');
    if (assignmentRefInput) assignmentRefInput.placeholder = t('assignmentRefPlaceholder');
    const assignmentPozHint = $('#assignmentPozHint');
    if (assignmentPozHint) {
      assignmentPozHint.textContent = state.lang === 'pl'
        ? 'Wpisz tylko cztery cyfry — prefiks POZ zostanie dodany automatycznie.'
        : 'Введіть лише чотири цифри — префікс POZ додасться автоматично.';
    }
    const btnAssignmentIssue = $('#btnAssignmentIssue');
    if (btnAssignmentIssue) btnAssignmentIssue.textContent = t('assignmentIssue');
    const assignmentRegisterTitle = document.querySelector('#assignmentRegister .assignment-register__title');
    if (assignmentRegisterTitle) assignmentRegisterTitle.textContent = t('assignmentRegisterTitle');
    const assignmentPrzInput = $('#assignmentPrzInput');
    if (assignmentPrzInput) assignmentPrzInput.placeholder = t('assignmentPrzPlaceholder');
    const assignmentPozLabel = $('#assignmentPozLabel');
    if (assignmentPozLabel) assignmentPozLabel.textContent = t('assignmentPozLabel');
    const assignmentNameInput = $('#assignmentNameInput');
    if (assignmentNameInput) assignmentNameInput.placeholder = t('assignmentNamePlaceholder');
    const assignmentNameLabel = $('#assignmentNameLabel');
    if (assignmentNameLabel) assignmentNameLabel.textContent = t('assignmentNameLabel');
    const btnAssignmentSaveSorter = $('#btnAssignmentSaveSorter');
    if (btnAssignmentSaveSorter) btnAssignmentSaveSorter.textContent = t('assignmentSaveSorter');
    const assignmentResult = $('#assignmentResult');
    if (assignmentResult && !assignmentResult.dataset.resultType) {
      assignmentResult.innerHTML = `
        <div class="assignment-result__eyebrow">${t('assignmentWaitingEyebrow')}</div>
        <div class="assignment-result__title">${t('assignmentWaitingTitle')}</div>
        <div class="assignment-result__text">${t('assignmentWaitingText')}</div>
      `;
    }
    const assignmentImportTitle = $('#assignmentImportTitle');
    if (assignmentImportTitle) assignmentImportTitle.textContent = t('assignmentImportTitle');
    const assignmentImportText = $('#assignmentImportText');
    if (assignmentImportText) assignmentImportText.textContent = t('assignmentImportText');
    const assignmentImportStatus = $('#assignmentImportStatus');
    if (assignmentImportStatus && !assignmentImportStatus.dataset.hasResult) {
      assignmentImportStatus.textContent = t('assignmentImportEmpty');
    }
    const assignmentManualSummary = $('#assignmentManualSummary');
    if (assignmentManualSummary) assignmentManualSummary.textContent = t('assignmentManualSummary');
    const assignmentAddTitle = document.querySelector('.assignment-add .assignment-section-title');
    if (assignmentAddTitle) assignmentAddTitle.textContent = t('assignmentAddOrderTitle');
    const assignmentOrderLocation = $('#assignmentOrderLocation');
    if (assignmentOrderLocation) assignmentOrderLocation.placeholder = t('assignmentPkPlaceholder');
    const assignmentOrderQu = $('#assignmentOrderQu');
    if (assignmentOrderQu) assignmentOrderQu.placeholder = t('assignmentOrderQuPlaceholder');
    const assignmentOrderQty = $('#assignmentOrderQty');
    if (assignmentOrderQty) assignmentOrderQty.placeholder = t('assignmentOrderQtyPlaceholder');
    const assignmentOrderReady = $('#assignmentOrderReady');
    if (assignmentOrderReady) assignmentOrderReady.placeholder = t('assignmentOrderReadyPlaceholder');
    const assignmentOrderTotal = $('#assignmentOrderTotal');
    if (assignmentOrderTotal) assignmentOrderTotal.placeholder = t('assignmentOrderTotalPlaceholder');
    const btnAssignmentAddOrder = $('#btnAssignmentAddOrder');
    if (btnAssignmentAddOrder) btnAssignmentAddOrder.textContent = t('assignmentAddOrder');
    const assignmentStatusSelect = $('#assignmentOrderStatus');
    if (assignmentStatusSelect && assignmentStatusSelect.options.length >= 4) {
      assignmentStatusSelect.options[0].textContent = t('assignmentReady');
      assignmentStatusSelect.options[1].textContent = t('assignmentParked');
      assignmentStatusSelect.options[2].textContent = t('assignmentTransit');
      assignmentStatusSelect.options[3].textContent = t('assignmentPicking');
    }
    const assignmentPickingTitle = $('#assignmentPickingTitle');
    if (assignmentPickingTitle) assignmentPickingTitle.textContent = t('assignmentPickingTitle');
    const assignmentParkedTitle = $('#assignmentParkedTitle');
    if (assignmentParkedTitle) assignmentParkedTitle.textContent = t('assignmentParkedTitle');
    const assignmentPickedTitle = $('#assignmentPickedTitle');
    if (assignmentPickedTitle) assignmentPickedTitle.textContent = t('assignmentPickedTitle');
    const assignmentQueueTitle = $('#assignmentQueueTitle');
    if (assignmentQueueTitle) assignmentQueueTitle.textContent = t('assignmentQueueTitle');
    const assignmentActiveTitle = $('#assignmentActiveTitle');
    if (assignmentActiveTitle) assignmentActiveTitle.textContent = t('assignmentActiveTitle');
    const assignmentSortersTitle = $('#assignmentSortersTitle');
    if (assignmentSortersTitle) assignmentSortersTitle.textContent = t('assignmentSortersTitle');

    // Tab Scanner
    const scannerTitle = document.querySelector('.scanner-placeholder__title');
    if (scannerTitle) scannerTitle.textContent = t('scannerTitle');
    const scannerText = document.querySelector('.scanner-placeholder__text');
    if (scannerText) scannerText.textContent = t('scannerText');

    // Tab Settings
    const pTitleSettings = document.querySelector('#tab-settings .panel__title');
    if (pTitleSettings) pTitleSettings.textContent = t('settingsTitle');
    
    // Шукаємо секції налаштувань по ID кнопок — стійко до зміни порядку секцій
    const sectionLink = $('#btnSaveLinkTemplate')?.closest('.settings-section');
    const sectionRefresh = $('#btnSaveRefreshInterval')?.closest('.settings-section');
    const sectionPtl = $('#btnGeneratePTLList')?.closest('.settings-section');
    const sectionAuth = $('#btnSaveAPIAuth')?.closest('.settings-section');
    const sectionData = $('#btnExportData')?.closest('.settings-section');

    if (sectionLink) {
      const t1 = sectionLink.querySelector('.settings-section__title');
      const d1 = sectionLink.querySelector('.settings-section__desc');
      const l1 = sectionLink.querySelector('label');
      const b1 = sectionLink.querySelector('button');
      if (t1) t1.textContent = t('settingsLinkTitle');
      if (d1) d1.innerHTML = t('settingsLinkDesc');
      if (l1) l1.textContent = t('settingsLinkLabel');
      if (b1) b1.textContent = t('btnSave');
    }
    if (sectionRefresh) {
      const t2 = sectionRefresh.querySelector('.settings-section__title');
      const d2 = sectionRefresh.querySelector('.settings-section__desc');
      const l2 = sectionRefresh.querySelector('label');
      const b2 = sectionRefresh.querySelector('button');
      if (t2) t2.textContent = t('settingsRefreshTitle');
      if (d2) d2.textContent = t('settingsRefreshDesc');
      if (l2) l2.textContent = t('settingsRefreshLabel');
      if (b2) b2.textContent = t('btnSave');
    }
    if (sectionPtl) {
      const t3 = sectionPtl.querySelector('.settings-section__title');
      const d3 = sectionPtl.querySelector('.settings-section__desc');
      if (t3) t3.textContent = t('settingsPtlTitle');
      if (d3) d3.textContent = t('settingsPtlDesc');
      const ptlLabels = sectionPtl.querySelectorAll('label');
      if (ptlLabels.length >= 2) {
        ptlLabels[0].textContent = t('settingsPtlFrom');
        ptlLabels[1].textContent = t('settingsPtlTo');
      }
      const b3 = sectionPtl.querySelector('button');
      if (b3) b3.textContent = t('btnGenerateList');
    }
    if (sectionData) {
      const t4 = sectionData.querySelector('.settings-section__title');
      const d4 = sectionData.querySelector('.settings-section__desc');
      const btnExp = sectionData.querySelector('#btnExportData');
      const btnLogs = sectionData.querySelector('#btnExportLogs');
      const btnDiag = sectionData.querySelector('#btnDiagnostics');
      const btnImp = sectionData.querySelector('#btnImportData');
      if (t4) t4.textContent = t('settingsDataTitle');
      if (d4) d4.textContent = t('settingsDataDesc');
      if (btnExp) btnExp.textContent = t('btnExport');
      if (btnLogs) btnLogs.textContent = t('btnLogs');
      if (btnDiag) btnDiag.textContent = t('btnDiagnostics');
      if (btnImp) btnImp.textContent = t('btnImport');
    }
    if (sectionAuth) {
      const title = $('#settingsAuthTitle');
      const desc = $('#settingsAuthDesc');
      const tokenLabel = sectionAuth.querySelector('label[for="settingsAuthToken"]');
      const ffmLabel = $('#lblSettingsFFMCenter');
      const apiLabel = sectionAuth.querySelector('label[for="settingsApiTemplate"]');
      const btnSaveApi = $('#btnSaveAPIAuth');
      const btnTestApi = $('#btnTestAPI');
      const btnAuthCode = $('#btnAutoGetToken');
      const btnDisconnectSisu = $('#btnDisconnectSisu');
      if (title) title.textContent = t('settingsAuthTitle');
      if (desc) desc.textContent = t('settingsAuthDesc');
      if (tokenLabel) tokenLabel.textContent = t('settingsAuthTokenLabel');
      if (ffmLabel) ffmLabel.textContent = t('settingsFFMCenterLabel');
      if (apiLabel) apiLabel.textContent = t('settingsApiTemplateLabel');
      if (btnSaveApi) btnSaveApi.textContent = t('btnSaveAPI');
      if (btnTestApi) btnTestApi.textContent = t('btnTestAPI');
      if (btnAuthCode) btnAuthCode.textContent = t('btnAuthCode');
      if (btnDisconnectSisu) btnDisconnectSisu.textContent = t('btnAuthDisconnect');
    }

    // Tab History
    const pTitleHistory = document.querySelector('#tab-history .panel__title');
    if (pTitleHistory) pTitleHistory.textContent = t('historyTitle');
    const historyFilters = document.querySelectorAll('#historyTypeFilter option');
    if (historyFilters.length >= 7) {
      historyFilters[0].textContent = t('historyFilterAll');
      historyFilters[1].textContent = t('historyFilterBlocked');
      historyFilters[2].textContent = t('historyFilterPtl');
      historyFilters[3].textContent = t('historyFilterChecks');
      historyFilters[4].textContent = t('historyFilterSessions');
      historyFilters[5].textContent = t('historyFilterAssignment');
      historyFilters[6].textContent = t('historyFilterNotes');
    }
    const historySearch = $('#historySearch');
    if (historySearch) historySearch.placeholder = t('historySearchPlaceholder');
    const quadrantLookupTitle = $('#quadrantLookupTitle');
    if (quadrantLookupTitle) quadrantLookupTitle.textContent = t('quadrantCardTitle');
    const quadrantLookupDescription = quadrantLookupTitle?.nextElementSibling;
    if (quadrantLookupDescription) quadrantLookupDescription.textContent = t('quadrantCardDescription');
    const btnQuadrantLookup = $('#btnQuadrantLookup');
    if (btnQuadrantLookup) btnQuadrantLookup.textContent = t('quadrantCardOpen');
    const quadrantLookupLabel = document.querySelector('label[for="quadrantLookupInput"]');
    if (quadrantLookupLabel) quadrantLookupLabel.textContent = t('quadrantLookupLabel');
    const btnExportHistory = $('#btnExportHistory');
    if (btnExportHistory) btnExportHistory.textContent = t('btnExport');
    const btnRefreshHistory = $('#btnRefreshHistory');
    if (btnRefreshHistory) btnRefreshHistory.textContent = t('historyRefresh');
    const btnHistoryPrev = $('#btnHistoryPrev');
    if (btnHistoryPrev) btnHistoryPrev.textContent = t('historyPrevious');
    const btnHistoryNext = $('#btnHistoryNext');
    if (btnHistoryNext) btnHistoryNext.textContent = t('historyNext');
    const historyPagination = document.querySelector('.history-pagination');
    if (historyPagination) historyPagination.setAttribute('aria-label', t('historyPagination'));
    updateHistoryPaginationControls();

    document.querySelectorAll('.history-subtab').forEach(btn => {
      const type = btn.dataset.historyFilter;
      const key = {
        all: 'historySubtabAll',
        notes: 'historySubtabNotes',
        assignment: 'historySubtabAssignment',
        blocked: 'historyFilterBlocked',
        ptl: 'historyFilterPtl',
        checks: 'historyFilterChecks',
        sessions: 'historyFilterSessions',
      }[type];
      if (key) btn.textContent = t(key);
    });

    const noteAuthor = $('#historyNoteAuthor');
    if (noteAuthor) noteAuthor.placeholder = t('historyNoteAuthorPlaceholder');
    const noteTarget = $('#historyNoteTarget');
    if (noteTarget) noteTarget.placeholder = t('historyNoteTargetPlaceholder');
    const noteText = $('#historyNoteText');
    if (noteText) noteText.placeholder = t('historyNoteTextPlaceholder');
    const notePriority = $('#historyNotePriority');
    if (notePriority && notePriority.options.length >= 2) {
      notePriority.options[0].textContent = t('historyNotePriorityNormal');
      notePriority.options[1].textContent = t('historyNotePriorityImportant');
    }
    const btnAddHistoryNote = $('#btnAddHistoryNote');
    if (btnAddHistoryNote) btnAddHistoryNote.textContent = t('historyNoteAdd');

    const historySectionTitles = document.querySelectorAll('.history-section__title');
    if (historySectionTitles.length >= 6) {
      historySectionTitles[0].textContent = t('historySectionNotes');
      historySectionTitles[1].textContent = t('historySectionBlocked');
      historySectionTitles[2].textContent = t('historySectionPtl');
      historySectionTitles[3].textContent = t('historySectionChecks');
      historySectionTitles[4].textContent = t('historySectionSessions');
      historySectionTitles[5].textContent = t('historySectionAssignment');
    }

    const historyBlockedHeaders = document.querySelectorAll('#historyBlockedSection th');
    if (historyBlockedHeaders.length >= 7) {
      historyBlockedHeaders[0].textContent = t('historyTableTime');
      historyBlockedHeaders[1].textContent = t('historyTableAction');
      historyBlockedHeaders[2].textContent = t('historyTablePtl');
      historyBlockedHeaders[3].textContent = t('historyTableQu');
      historyBlockedHeaders[4].textContent = t('historyTableQty');
      historyBlockedHeaders[5].textContent = t('historyTableMsd');
      historyBlockedHeaders[6].textContent = t('historyTableDetails');
    }

    const historyPtlHeaders = document.querySelectorAll('#historyPtlSection th');
    if (historyPtlHeaders.length >= 7) {
      historyPtlHeaders[0].textContent = t('historyTableTime');
      historyPtlHeaders[1].textContent = t('historyTableEvent');
      historyPtlHeaders[2].textContent = t('historyTablePtl');
      historyPtlHeaders[3].textContent = t('historyTableQu');
      historyPtlHeaders[4].textContent = t('historyTableStatus');
      historyPtlHeaders[5].textContent = t('historyTableSorted');
      historyPtlHeaders[6].textContent = t('historyTableDetails');
    }

    const historyCheckHeaders = document.querySelectorAll('#historyChecksSection th');
    if (historyCheckHeaders.length >= 8) {
      historyCheckHeaders[0].textContent = t('historyTableTime');
      historyCheckHeaders[1].textContent = t('historyTableResult');
      historyCheckHeaders[2].textContent = t('historyTablePtl');
      historyCheckHeaders[3].textContent = t('historyTableQu');
      historyCheckHeaders[4].textContent = t('historyTableStatus');
      historyCheckHeaders[5].textContent = t('historyTableSorted');
      historyCheckHeaders[6].textContent = t('historyTableUser');
      historyCheckHeaders[7].textContent = t('historyTableDetails');
    }

    const historySessionHeaders = document.querySelectorAll('#historySessionsSection th');
    if (historySessionHeaders.length >= 8) {
      historySessionHeaders[0].textContent = t('historyTableStart');
      historySessionHeaders[1].textContent = t('historyTableEnd');
      historySessionHeaders[2].textContent = t('historyTablePtl');
      historySessionHeaders[3].textContent = t('historyTableQu');
      historySessionHeaders[4].textContent = t('historyTableSorted');
      historySessionHeaders[5].textContent = t('historyTableUser');
      historySessionHeaders[6].textContent = t('historyTableEvent');
      historySessionHeaders[7].textContent = t('historyTableDetails');
    }

    const historyAssignmentHeaders = document.querySelectorAll('#historyAssignmentSection th');
    if (historyAssignmentHeaders.length >= 5) {
      historyAssignmentHeaders[0].textContent = t('historyTableTime');
      historyAssignmentHeaders[1].textContent = t('historyTableEvent');
      historyAssignmentHeaders[2].textContent = 'RFID / POZ';
      historyAssignmentHeaders[3].textContent = t('historyTableAssignmentOrder');
      historyAssignmentHeaders[4].textContent = t('historyTableDetails');
    }

    const emptyHistoryText = document.querySelector('#historyEmpty .empty-state__text');
    if (emptyHistoryText) emptyHistoryText.textContent = t('emptyHistory');
    const emptyHistoryHint = document.querySelector('#historyEmpty .empty-state__hint');
    if (emptyHistoryHint) emptyHistoryHint.textContent = t('emptyHistoryHint');

    // Add Entry Modal
    const modalAddTitle = document.querySelector('#modalAdd .modal__title');
    if (modalAddTitle) modalAddTitle.textContent = t('modalAddTitle');
    const blockedModalText = {
      labelInputPTL: 'modalAddPtl',
      labelInputQU: 'modalAddQu',
      labelInputMSD: 'modalAddMsd',
      labelInputQty: 'modalAddQty',
      labelInputMissingQty: 'modalAddMissingQty',
      labelInputBlockReason: 'modalAddReason',
      labelPhysicalPtlDifferent: 'physicalPtlDifferent',
      labelInputPhysicalPtl: 'physicalPtlLabel',
      physicalPtlHint: 'physicalPtlHint',
    };
    Object.entries(blockedModalText).forEach(([id, key]) => {
      const element = $('#' + id);
      if (element) element.textContent = t(key);
    });
    const reasonSelect = $('#inputBlockReason');
    if (reasonSelect?.options.length >= 3) {
      reasonSelect.options[0].textContent = t('blockReasonMissingItems');
      reasonSelect.options[1].textContent = t('blockReasonContainerNotParked');
      reasonSelect.options[2].textContent = t('blockReasonContainerMissing');
    }
    const btnCancelAdd = $('#btnCancelAdd');
    if (btnCancelAdd) btnCancelAdd.textContent = t('btnCancel');
    const btnSubmitAdd = document.querySelector('#formAddEntry button[type="submit"]');
    if (btnSubmitAdd) btnSubmitAdd.textContent = t('btnSubmitAdd');

    // Link Template Modal
    const modalLinkTitle = document.querySelector('#modalLink .modal__title');
    if (modalLinkTitle) modalLinkTitle.textContent = t('modalLinkTitle');
    const modalLinkLabel = document.querySelector('#modalLink label[for="modalLinkInput"]');
    if (modalLinkLabel) modalLinkLabel.textContent = t('modalLinkInput');
    const modalFFMLabel = document.querySelector('#modalLink label[for="modalFFMCenterInput"]');
    if (modalFFMLabel) modalFFMLabel.textContent = t('settingsFFMCenterLabel');
    const modalLinkPreview = document.querySelector('#modalLink .text-sm.text-muted');
    const modalLinkPreviewValue = $('#linkPreview');
    if (modalLinkPreview && modalLinkPreviewValue) {
      const previewText = `${t('modalLinkPreview')} `;
      if (modalLinkPreview.firstChild && modalLinkPreview.firstChild.nodeType === Node.TEXT_NODE) {
        modalLinkPreview.firstChild.textContent = previewText;
      } else {
        modalLinkPreview.insertBefore(document.createTextNode(previewText), modalLinkPreviewValue);
      }
    }
    const btnCancelLink = $('#btnCancelLink');
    if (btnCancelLink) btnCancelLink.textContent = t('btnCancel');
    const btnSaveLink = $('#btnSaveLink');
    if (btnSaveLink) btnSaveLink.textContent = t('btnSave');
    const btnCloseBarcode = $('#btnCloseBarcode');
    if (btnCloseBarcode) btnCloseBarcode.textContent = t('btnClose');
    const btnActionOpenSisu = $('#btnActionOpenSisu');
    if (btnActionOpenSisu) btnActionOpenSisu.textContent = t('ptlActionOpenSisu');
    const btnActionBlockQu = $('#btnActionBlockQu');
    if (btnActionBlockQu) btnActionBlockQu.textContent = t('ptlActionBlockQu');
    const btnActionQueueQu = $('#btnActionQueueQu');
    if (btnActionQueueQu) btnActionQueueQu.textContent = t('ptlActionQueueQu');
    const btnCancelPtlAction = $('#btnCancelPtlAction');
    if (btnCancelPtlAction) btnCancelPtlAction.textContent = t('btnCancel');

    // Re-render components with translated dynamic data
    renderBlockedTable();
    renderDashboard();
    renderRunnerTasks();
    renderAssignment();
    refreshAssignmentResultLanguage();
    if (isHistoryTabActive()) renderHistory();
    if (state.quadrantCardData) renderQuadrantCard(state.quadrantCardData, { focus: false });
    initServerConnectionSettings();

    // Init Barcode Modal
    if ($('#btnCloseBarcode') && !$('#btnCloseBarcode').dataset.bound) {
      $('#btnCloseBarcode').dataset.bound = 'true';
      $('#btnCloseBarcode').addEventListener('click', closeBarcodeModal);
      $('#modalBarcode').addEventListener('click', event => {
        if (event.target === $('#modalBarcode')) closeBarcodeModal();
      });
      $('#modalBarcode').addEventListener('keydown', event => {
        if (event.key === 'Escape') closeBarcodeModal();
      });
    }

    // Init PTL Action Modal
    if ($('#btnCancelPtlAction') && !$('#btnCancelPtlAction').dataset.bound) {
      $('#btnCancelPtlAction').dataset.bound = 'true';
      $('#btnCancelPtlAction').addEventListener('click', () => {
        $('#modalPtlAction').classList.remove('open');
        window.selectedActionPtl = null;
      });
      $('#btnActionOpenSisu').addEventListener('click', () => {
        if (window.selectedActionPtl) {
          window.open(buildURL(window.selectedActionPtl), '_blank');
          $('#modalPtlAction').classList.remove('open');
        }
      });
      $('#btnActionBlockQu').addEventListener('click', () => {
        if (window.selectedActionPtl) {
          $('#modalPtlAction').classList.remove('open');
          fillBlockedFormFromDashboard(window.selectedActionPtl);
          $('#modalAdd').classList.add('open');
        }
      });
      $('#btnActionQueueQu')?.addEventListener('click', async event => {
        const ptl = window.selectedActionPtl;
        if (!ptl) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const result = await assignmentApi(`/api/assignment/ptl/${encodeURIComponent(ptl)}/queue`, {
            method: 'POST',
            body: '{}',
          });
          if (result.assignment) {
            state.assignment = normalizeAssignmentStateClient(result.assignment);
            saveAssignmentLocal();
            renderAssignment();
          }
          $('#modalPtlAction').classList.remove('open');
          window.selectedActionPtl = null;
          showToast(t('assignmentQueueAdd'), 'success');
        } catch (error) {
          showToast(error.message, 'error');
        } finally {
          button.disabled = false;
        }
      });
    }

    // Init Dashboard controls
    if ($('#dashboardSearchLogin') && !$('#dashboardSearchLogin').dataset.bound) {
      $('#dashboardSearchLogin').dataset.bound = 'true';
      $('#dashboardSearchLogin').addEventListener('input', () => renderDashboard());
      $('#dashboardSort').addEventListener('change', () => renderDashboard());
    }
  }

  let autoRefreshTimerId = null;
  let parkingAutoRefreshTimerId = null;
  let dashboardRefreshInFlight = false;
  let dashboardCheckProgress = {};
  let dashboardRefreshState = null;
  let appReady = false;
  let dashboardRefreshRequestRunning = false;
  let dashboardRefreshRequestPromise = null;
  let dashboardRefreshRequested = false;
  let dashboardRefreshRequestedReason = null;
  let parkingRefreshRequestRunning = false;
  let parkingRefreshRequested = false;
  let parkingRefreshRequestedReason = null;
  let quadrantCardRequestVersion = 0;
  const dashboardRefreshMeta = {
    lastAttemptAt: null,
    lastSuccessAt: null,
    outcome: 'idle',
    reason: null,
  };

  // ============================================
  // Server Mode Detection & API Sync
  // ============================================
  function isServerMode() {
    return window.location.protocol === 'http:' || window.location.protocol === 'https:';
  }

  async function fetchServerAccessStatus() {
    const response = await fetch('/api/auth/status', { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Access status HTTP ${response.status}`);
    }
    return response.json();
  }

  async function requestLocalServerSession() {
    const response = await nativeFetch('/api/auth/local-session', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'X-QuLISTA-Local-Session': '1' },
    });
    if (!response.ok) return false;

    const payload = await response.json();
    const accessToken = typeof payload.accessToken === 'string' ? payload.accessToken : '';
    if (payload.lifetime !== 'server' || !/^[A-Za-z0-9_-]{32,}$/.test(accessToken)) {
      return false;
    }
    setServerAccessKey(accessToken);
    return true;
  }

  async function ensureServerAccess() {
    let accessStatus;
    try {
      accessStatus = await fetchServerAccessStatus();
    } catch (err) {
      console.error('[ACCESS] Cannot check server access:', err.message);
      return false;
    }
    if (!accessStatus.required || accessStatus.authenticated) return true;

    if (accessStatus.localSessionAvailable) {
      try {
        const issued = await requestLocalServerSession();
        if (issued) {
          accessStatus = await fetchServerAccessStatus();
          if (accessStatus.authenticated) return true;
          setServerAccessKey('');
        }
      } catch (err) {
        setServerAccessKey('');
        console.warn('[ACCESS] Local session unavailable:', err.message);
      }
    }

    const modal = $('#modalNetworkAccess');
    const form = $('#formNetworkAccess');
    const input = $('#networkAccessKey');
    const status = $('#networkAccessStatus');
    if (!modal || !form || !input || !status) return false;

    modal.classList.add('open');
    input.value = '';
    status.textContent = '';
    setTimeout(() => input.focus(), 0);

    return new Promise(resolve => {
      form.onsubmit = async event => {
        event.preventDefault();
        const candidate = input.value.trim();
        if (candidate.length < 16) {
          status.textContent = 'Ключ має містити щонайменше 16 символів.';
          return;
        }

        const submitButton = form.querySelector('button[type="submit"]');
        if (submitButton) submitButton.disabled = true;
        status.textContent = 'Перевірка доступу...';
        setServerAccessKey(candidate);

        try {
          const result = await fetchServerAccessStatus();
          if (result.authenticated) {
            modal.classList.remove('open');
            form.onsubmit = null;
            resolve(true);
            return;
          }
          setServerAccessKey('');
          status.textContent = 'Невірний ключ доступу.';
          input.select();
        } catch (err) {
          setServerAccessKey('');
          status.textContent = `Сервер недоступний: ${err.message}`;
        } finally {
          if (submitButton) submitButton.disabled = false;
        }
      };
    });
  }

  const API_ENDPOINTS = {
    qulista_blocked: '/api/blocked',
    qulista_dashboard_data: '/api/dashboard',
    qulista_runner_tasks: '/api/runner-tasks',
    qulista_ptl_list: '/api/ptl-list',
    qulista_assignment: '/api/assignment',
  };

  /** Push data to server (fire-and-forget) */
  function syncToServer(key, value) {
    const endpoint = API_ENDPOINTS[key];
    if (!endpoint) return;
    fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    }).catch(err => {
      console.warn('[SYNC] Server push failed:', err.message);
      clientLog('error', 'sync_to_server_failed', { key, endpoint, message: err.message });
    });
  }

  async function putServerData(key, value) {
    const endpoint = API_ENDPOINTS[key];
    if (!endpoint || !isServerMode()) return;
    const response = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`${endpoint} ${response.status}: ${text || response.statusText}`);
    }
  }

  async function putDashboardRefresh(dashboard, checkedPtls, refreshRunId) {
    const response = await fetch('/api/dashboard/refresh', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dashboard, checkedPtls, refreshRunId }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`/api/dashboard/refresh ${response.status}: ${text || response.statusText}`);
    }
    return response.json();
  }

  function acceptServerRuntime(runtimeId) {
    const normalized = String(runtimeId || '').trim();
    if (!normalized) return false;
    const changed = Boolean(state.serverRuntimeId && state.serverRuntimeId !== normalized);
    if (changed) {
      state.dashboardData = {};
      state.parking = { current: [], events: [], snapshots: [], latestLiveSnapshot: null, stats: {} };
      dashboardRefreshMeta.lastAttemptAt = null;
      dashboardRefreshMeta.lastSuccessAt = null;
      dashboardRefreshMeta.outcome = 'idle';
      dashboardRefreshMeta.reason = null;
      clearQuadrantCardDisplay(t('quadrantCardRuntimeChanged'));
      renderDashboard();
      renderAssignment();
      clientLog('info', 'server_runtime_changed_current_cleared');
    }
    state.serverRuntimeId = normalized;
    return changed;
  }

  /** Load all shared data from server */
  async function loadFromServer() {
    try {
      const [blocked, dashboardState, ptlList, runnerTasks, assignment] = await Promise.all([
        fetch('/api/blocked', { cache: 'no-store' }).then(r => r.json()),
        fetch('/api/dashboard/state', { cache: 'no-store' }).then(r => r.json()),
        fetch('/api/ptl-list', { cache: 'no-store' }).then(r => r.json()),
        fetch('/api/runner-tasks?limit=2000', { cache: 'no-store' }).then(r => r.json()),
        fetch('/api/assignment', { cache: 'no-store' }).then(r => r.json()),
      ]);

      // --- Blocked ---
      if (Array.isArray(blocked)) {
        state.blocked = normalizeBlockedEntriesClient(blocked);
      }

      // --- Dashboard ---
      if (dashboardState && typeof dashboardState === 'object') {
        acceptServerRuntime(dashboardState.runtimeId);
        const dashboard = dashboardState.current && typeof dashboardState.current === 'object'
          ? dashboardState.current
          : {};
        const serverStaleDashboardReason = getStaleDashboardReason(dashboard);

        if (serverStaleDashboardReason) {
          console.warn('[SYNC] Server dashboard contains only stale errors; clearing it:', serverStaleDashboardReason);
          clearDashboardData('server_' + serverStaleDashboardReason);
        } else {
          state.dashboardData = dashboard;
          safeRemoveLocalStorage(STORAGE.DASHBOARD_DATA);
        }
      }

      // --- PTL List ---
      if (Array.isArray(ptlList)) {
        if (ptlList.length > 0) {
          state.ptlList = ptlList;
        } else if (state.ptlList.length > 0) {
          console.log('[SYNC] Сервер порожній (ptlList) — відправляємо локальні дані на сервер');
          syncToServer(STORAGE.PTL_LIST, state.ptlList);
        }
      }

      if (Array.isArray(runnerTasks)) {
        state.runnerTasks = filterPendingRunnerCompletions(runnerTasks);
      }

      if (assignment && typeof assignment === 'object') {
        state.assignment = normalizeAssignmentStateClient(assignment);
      }

      reconcileBlockedReadinessClient({ persist: true, notify: false });

      console.log(`[SYNC] Синхронізація завершена ✓ — blocked: ${state.blocked.length}, ptlList: ${state.ptlList.length}, dashboard: ${Object.keys(state.dashboardData).length} keys, runnerTasks: ${state.runnerTasks.length}, assignmentOrders: ${state.assignment.orders.length}`);
      return true;
    } catch (err) {
      console.warn('[SYNC] Сервер недоступний, використовуємо localStorage:', err.message);
      clientLog('error', 'load_from_server_failed', { message: err.message });
      return false;
    }
  }

  /** Periodically pull changes from server (multi-user sync) */
  function startServerSync() {
    if (!isServerMode()) return;
    setInterval(async () => {
      try {
        const blocked = await fetch('/api/blocked', { cache: 'no-store' }).then(r => r.json());
        const normalizedBlocked = normalizeBlockedEntriesClient(blocked);
        if (Array.isArray(blocked) && JSON.stringify(normalizedBlocked) !== JSON.stringify(state.blocked)) {
          state.blocked = normalizedBlocked;
          renderBlockedTable();
          console.log('[SYNC] Blocked list updated from server');
        }
        const dashboardState = await fetch('/api/dashboard/state', { cache: 'no-store' }).then(r => r.json());
        if (dashboardState && typeof dashboardState === 'object') {
          acceptServerRuntime(dashboardState.runtimeId);
          const currentDashboard = dashboardState.current && typeof dashboardState.current === 'object'
            ? dashboardState.current
            : {};
          if (JSON.stringify(currentDashboard) !== JSON.stringify(state.dashboardData)) {
            state.dashboardData = currentDashboard;
            renderDashboard();
          }
        }
        const runnerTasks = await fetch('/api/runner-tasks?limit=2000', { cache: 'no-store' }).then(r => r.json());
        const visibleRunnerTasks = filterPendingRunnerCompletions(runnerTasks);
        if (Array.isArray(runnerTasks) && JSON.stringify(visibleRunnerTasks) !== JSON.stringify(state.runnerTasks)) {
          state.runnerTasks = visibleRunnerTasks;
          renderRunnerTasks();
          console.log('[SYNC] Runner tasks updated from server');
        }
        const assignment = await fetch('/api/assignment', { cache: 'no-store' }).then(r => r.json());
        if (assignment && typeof assignment === 'object') {
          const normalizedAssignment = normalizeAssignmentStateClient(assignment);
          if (JSON.stringify(normalizedAssignment) !== JSON.stringify(state.assignment)) {
            state.assignment = normalizedAssignment;
            const blockedResult = reconcileBlockedReadinessClient({ persist: true, notify: true });
            if (blockedResult.changed) renderBlockedTable();
            renderAssignment();
            console.log('[SYNC] Assignment data updated from server');
          }
        }
        const parking = await fetch('/api/parking/state?events=1&snapshots=5', { cache: 'no-store' }).then(r => r.json());
        if (parking && typeof parking === 'object') {
          acceptServerRuntime(parking.runtimeId);
          const normalizedParking = normalizeParkingStateClient(parking);
          const before = JSON.stringify({ current: state.parking.current, latest: state.parking.latestLiveSnapshot });
          const after = JSON.stringify({ current: normalizedParking.current, latest: normalizedParking.latestLiveSnapshot });
          if (before !== after) {
            state.parking = normalizedParking;
            renderAssignment();
          }
        }
      } catch (err) { /* silent — server might be temporarily unavailable */ }
    }, 10000); // every 10 seconds
  }

  // ============================================
  // History Logging
  // ============================================
  function storeBlockedHistoryRecord(record, { pushToServer = true } = {}) {
    if (isServerMode()) {
      if (pushToServer) postHistoryRecord('/api/history/blocked', record, 'blocked');
      return;
    }
    const history = loadJSON('qulista_history_blocked', []);
    if (!history.some(item => item.id === record.id)) history.push(record);
    if (history.length > 500) history.splice(0, history.length - 500);
    safeSetLocalJSON('qulista_history_blocked', history);
  }

  /** Log a blocked quadrant action to history */
  function logBlockedHistory(entry, action, extra = {}) {
    const record = {
      id: generateId(),
      timestamp: new Date().toISOString(),
      action: action,
      ptl: entry.ptl,
      qu: entry.qu,
      msd: entry.msd || null,
      qty: entry.qty || null,
      missingQty: entry.missingQty ?? null,
      reason: entry.reason || null,
      physicalPtl: entry.physicalPtl || null,
      readyForResort: Boolean(entry.readyForResort),
      originalCreatedAt: entry.createdAt || null,
      ...extra,
    };
    if (['resolved', 'auto_closed'].includes(action) && entry.createdAt && record.resolvedAfterMinutes == null) {
      const created = new Date(entry.createdAt);
      record.resolvedAfterMinutes = Math.round((Date.now() - created.getTime()) / 60000);
    }
    storeBlockedHistoryRecord(record);
    return record;
  }

  /** Log a PTL activity event to history */
  function logPTLHistory(event, ptl, data, extra) {
    const record = {
      id: generateId(),
      timestamp: new Date().toISOString(),
      event: event, // 'appeared' | 'disappeared' | 'status_changed'
      ptl: ptl,
      qu: data?.qu || extra?.previousQu || null,
      status: data?.status || null,
      total: data?.total || null,
      sorted: data?.sorted || null,
      totalContainers: data?.totalContainers ?? null,
      sortedContainers: data?.sortedContainers ?? null,
      totalOrders: data?.totalOrders ?? null,
      assignedWalls: data?.assignedWalls ?? null,
      allContainersInSorting: data?.allContainersInSorting ?? null,
      packingDateStatus: data?.packingDateStatus || null,
      containerStatusCounts: data?.containerStatusCounts || null,
      msd: data?.msd || null,
      lastActivity: data?.lastActivity || null,
      users: data?.users || extra?.previousUsers || [],
      ...(extra || {}),
    };
    if (isServerMode()) {
      postHistoryRecord('/api/history/ptl', record, 'ptl');
      return;
    }
    const history = loadJSON('qulista_history_ptl', []);
    history.push(record);
    if (history.length > 500) history.splice(0, history.length - 500);
    safeSetLocalJSON('qulista_history_ptl', history);
  }

  /** Detect PTL changes between old and new dashboard data */
  function detectPTLChanges(oldData, newData) {
    for (const ptl of Object.keys(newData)) {
      const oldEntry = oldData[ptl];
      const newEntry = newData[ptl];
      if (!newEntry) continue;

      // Appeared: was empty/missing, now active
      if ((!oldEntry || oldEntry.status === 'empty') && newEntry.status === 'active') {
        logPTLHistory('appeared', ptl, newEntry);
      }
      // Disappeared: had work assigned, now empty
      else if (oldEntry && ['active', 'idle'].includes(oldEntry.status) && newEntry.status === 'empty') {
        logPTLHistory('disappeared', ptl, newEntry, {
          previousStatus: oldEntry.status,
          previousQu: oldEntry.qu || null,
          previousMsd: oldEntry.msd || null,
          previousTotal: oldEntry.total,
          previousSorted: oldEntry.sorted,
          previousTotalContainers: oldEntry.totalContainers ?? null,
          previousSortedContainers: oldEntry.sortedContainers ?? null,
          previousTotalOrders: oldEntry.totalOrders ?? null,
          previousAssignedWalls: oldEntry.assignedWalls ?? null,
          previousPackingDateStatus: oldEntry.packingDateStatus || null,
          previousContainerStatusCounts: oldEntry.containerStatusCounts || null,
          previousUsers: oldEntry.users || [],
        });
      }
      // Status changed
      else if (oldEntry && oldEntry.status && newEntry.status && oldEntry.status !== newEntry.status) {
        logPTLHistory('status_changed', ptl, newEntry, {
          previousStatus: oldEntry.status,
          previousQu: oldEntry.qu || null,
        });
      }
    }
  }

  function summarizePTLForHistory(data) {
    if (!data) return null;
    return {
      ptl: data.ptl || null,
      qu: data.qu || null,
      status: data.status || null,
      rawStatus: data.rawStatus || null,
      packingRequestState: data.packingRequestState || null,
      msd: data.msd || null,
      total: data.total ?? null,
      sorted: data.sorted ?? null,
      totalContainers: data.totalContainers ?? null,
      sortedContainers: data.sortedContainers ?? null,
      totalOrders: data.totalOrders ?? null,
      assignedWalls: data.assignedWalls ?? null,
      allContainersInSorting: data.allContainersInSorting ?? null,
      packingDateStatus: data.packingDateStatus || null,
      containerStatusCounts: data.containerStatusCounts || null,
      parkingCode: data.parkingCode || null,
      lastActivity: data.lastActivity || null,
      fetchedAt: data.fetchedAt || null,
      firstSeenAt: data.firstSeenAt || null,
      users: data.users || [],
    };
  }

  function getPTLChangedFields(previous, current) {
    if (!previous || !current) return {};
    const fields = ['status', 'qu', 'msd', 'total', 'sorted', 'totalContainers', 'sortedContainers', 'totalOrders', 'assignedWalls', 'parkingCode', 'rawStatus', 'packingRequestState', 'packingDateStatus'];
    const changes = {};
    fields.forEach(field => {
      const before = previous[field] ?? null;
      const after = current[field] ?? null;
      if (String(before) !== String(after)) {
        changes[field] = { from: before, to: after };
      }
    });

    const beforeUsers = (previous.users || []).join(',');
    const afterUsers = (current.users || []).join(',');
    if (beforeUsers !== afterUsers) {
      changes.users = { from: previous.users || [], to: current.users || [] };
    }
    return changes;
  }

  function enrichPTLDataWithContinuity(previous, current) {
    if (!current || !['active', 'idle'].includes(current.status)) return current;
    const sameSession = previous
      && ['active', 'idle'].includes(previous.status)
      && previous.qu
      && current.qu
      && previous.qu === current.qu;
    return {
      ...current,
      firstSeenAt: sameSession
        ? (previous.firstSeenAt || previous.fetchedAt || current.fetchedAt)
        : (current.fetchedAt || new Date().toISOString()),
    };
  }

  function makeShowStationsMissingPTLEmpty(ptl, previous, statusInfo, refreshRunId) {
    const now = new Date().toISOString();
    return {
      ptl,
      status: 'empty',
      qu: null,
      msd: null,
      total: 0,
      sorted: 0,
      totalContainers: 0,
      sortedContainers: 0,
      totalOrders: null,
      assignedWalls: null,
      allContainersInSorting: null,
      packingDateStatus: null,
      containerStatusCounts: null,
      parkingCode: null,
      lastActivity: null,
      fetchedAt: now,
      apiHttpStatus: statusInfo ? 200 : null,
      apiMessage: 'PTL not present in Show Stations active list',
      rawStatus: 'NOT_IN_SHOW_STATIONS',
      users: [],
      rawUsers: null,
      raw: {
        source: 'show_stations',
        reason: 'missing_from_active_station_list',
        refreshRunId,
        previous: summarizePTLForHistory(previous),
        statusInfo: statusInfo ? {
          ptl: statusInfo.ptl,
          statuses: statusInfo.statuses || [],
          active: Boolean(statusInfo.active),
          inactive: Boolean(statusInfo.inactive),
          paths: statusInfo.paths || [],
        } : null,
      },
    };
  }

  function makePTLCheckRecord({ refreshRunId, ptl, previous, current, error, startedAt, finishedAt, durationMs }) {
    const currentSummary = summarizePTLForHistory(current);
    const previousSummary = summarizePTLForHistory(previous);
    const result = error ? 'error' : (current?.status === 'empty' ? 'empty' : 'ok');
    const changes = current ? getPTLChangedFields(previous, current) : {};

    return {
      id: generateId(),
      timestamp: finishedAt || new Date().toISOString(),
      refreshRunId,
      ptl,
      result,
      status: error ? 'error' : (current?.status || null),
      httpStatus: error?.httpStatus || current?.apiHttpStatus || null,
      durationMs: durationMs ?? null,
      startedAt: startedAt || null,
      finishedAt: finishedAt || null,
      qu: current?.qu || previous?.qu || null,
      msd: current?.msd || previous?.msd || null,
      total: current?.total ?? null,
      sorted: current?.sorted ?? null,
      totalContainers: current?.totalContainers ?? null,
      sortedContainers: current?.sortedContainers ?? null,
      totalOrders: current?.totalOrders ?? null,
      assignedWalls: current?.assignedWalls ?? null,
      allContainersInSorting: current?.allContainersInSorting ?? null,
      packingDateStatus: current?.packingDateStatus || null,
      containerStatusCounts: current?.containerStatusCounts || null,
      parkingCode: current?.parkingCode || previous?.parkingCode || null,
      users: current?.users || previous?.users || [],
      apiMessage: current?.apiMessage || null,
      error: error?.message || null,
      auth: getAuthTokenInfo(state.authToken),
      previous: previousSummary,
      current: currentSummary,
      changedFields: changes,
      raw: current?.raw || null,
    };
  }

  function logPTLCheckHistory(record, serverBatch = null) {
    const changed = record?.changedFields && Object.keys(record.changedFields).length > 0;
    const firstActiveObservation = !record?.previous
      && record?.current
      && ['active', 'idle'].includes(record.current.status);
    if (!record?.error && record?.result !== 'error' && !changed && !firstActiveObservation) return;
    if (isServerMode()) {
      if (Array.isArray(serverBatch)) {
        serverBatch.push(record);
        return;
      }
      postHistoryRecord('/api/history/checks', record, 'check', { ptl: record.ptl });
      return;
    }
    const history = loadJSON('qulista_history_checks', []);
    history.push({
      id: record.id,
      timestamp: record.timestamp,
      refreshRunId: record.refreshRunId,
      ptl: record.ptl,
      qu: record.qu,
      result: record.result,
      status: record.status,
      httpStatus: record.httpStatus,
      durationMs: record.durationMs,
      error: record.error,
    });
    if (history.length > 500) history.splice(0, history.length - 500);
    safeSetLocalJSON('qulista_history_checks', history);
  }

  function stableRunnerTaskSourceKey(ptl, previous) {
    return [
      ptl,
      previous?.qu || 'NO_QU',
      previous?.firstSeenAt || previous?.fetchedAt || previous?.lastActivity || 'NO_START',
      previous?.msd || 'NO_MSD',
      previous?.total ?? 'NO_TOTAL',
    ].join('|');
  }

  function isRecentPTLTransitionSource(data) {
    if (!data || !['active', 'idle'].includes(data.status) || !data.qu) return false;
    const timestamp = firstDefined(data.fetchedAt, data.lastActivity, data.firstSeenAt);
    if (!timestamp) return false;
    const time = new Date(timestamp).getTime();
    if (!Number.isFinite(time)) return false;
    const ageMs = Date.now() - time;
    return ageMs >= -5 * 60 * 1000 && ageMs <= RUNNER_TRANSITION_MAX_AGE_MS;
  }

  function shouldCreateRunnerTask(previous, current) {
    return Boolean(
      previous
      && ['active', 'idle'].includes(previous.status)
      && previous.qu
      && isRecentPTLTransitionSource(previous)
      && current
      && current.status === 'empty'
    );
  }

  function makeRunnerTaskFromTransition(ptl, previous, current, refreshRunId) {
    const now = new Date().toISOString();
    return {
      id: generateId(),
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
      qu: previous.qu || null,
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
      users: previous.users || [],
      rawUsers: previous.rawUsers || null,
      rawStatus: previous.rawStatus || null,
      packingRequestState: previous.packingRequestState || null,
    };
  }

  function upsertRunnerTaskLocal(task, announce = false) {
    if (!task) return false;
    const existingIndex = state.runnerTasks.findIndex(item =>
      (task.sourceKey && item.sourceKey === task.sourceKey) || item.id === task.id
    );
    if (existingIndex >= 0) {
      state.runnerTasks[existingIndex] = { ...state.runnerTasks[existingIndex], ...task };
      if (!isServerMode()) safeSetLocalJSON(STORAGE.RUNNER_TASKS, state.runnerTasks);
      renderRunnerTasks();
      return false;
    }

    state.runnerTasks.unshift(task);
    if (!isServerMode()) safeSetLocalJSON(STORAGE.RUNNER_TASKS, state.runnerTasks);
    renderRunnerTasks();
    if (announce) showToast(`${t('runnerTaskCreatedToast')}: ${task.ptl}`, 'success');
    return true;
  }

  function makeLocalSessionRecordFromTask(task, event) {
    return {
      id: generateId(),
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
      totalOrders: task.totalOrders ?? null,
      assignedWalls: task.assignedWalls ?? null,
      allContainersInSorting: task.allContainersInSorting ?? null,
      packingDateStatus: task.packingDateStatus || null,
      containerStatusCounts: task.containerStatusCounts || null,
      parkingCode: task.parkingCode || null,
      users: task.users || [],
      reason: task.reason || null,
      refreshRunId: task.refreshRunId || null,
    };
  }

  function logLocalSessionHistory(task, event) {
    if (isServerMode()) return;
    const record = makeLocalSessionRecordFromTask(task, event);
    const history = loadJSON('qulista_history_sessions', []);
    const duplicate = history.some(item =>
      item.event === record.event
      && item.sourceKey === record.sourceKey
      && item.ptl === record.ptl
      && item.qu === record.qu
    );
    if (!duplicate) {
      history.push(record);
      if (history.length > 500) history.splice(0, history.length - 500);
      safeSetLocalJSON('qulista_history_sessions', history);
    }
  }

  function createRunnerTaskFromTransition(ptl, previous, current, refreshRunId) {
    if (!shouldCreateRunnerTask(previous, current)) return;
    const task = makeRunnerTaskFromTransition(ptl, previous, current, refreshRunId);
    const createdLocal = upsertRunnerTaskLocal(task, true);
    if (createdLocal) logLocalSessionHistory(task, 'ready_for_runner');
    clientLog('info', 'runner_task_detected', {
      refreshRunId,
      ptl: task.ptl,
      qu: task.qu,
      sourceKey: task.sourceKey,
      createdLocal,
    });

    if (isServerMode()) {
      fetch('/api/runner-tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(task),
      })
        .then(r => r.json())
        .then(result => {
          if (result?.task) upsertRunnerTaskLocal(result.task, false);
          clientLog('info', 'runner_task_server_saved', {
            ptl: task.ptl,
            qu: task.qu,
            created: Boolean(result?.created),
            sourceKey: task.sourceKey,
          });
        })
        .catch(err => {
          clientLog('error', 'runner_task_server_save_failed', { ptl: task.ptl, qu: task.qu, message: err.message });
        });
    }
  }

  // ============================================
  // Helpers
  // ============================================
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function safeSetLocalStorage(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (error) {
      clientLog('error', 'local_storage_write_failed', {
        key,
        errorName: error?.name || null,
        message: error?.message || String(error),
        valueChars: String(value || '').length,
      });
      return false;
    }
  }

  function safeSetLocalJSON(key, value) {
    try {
      return safeSetLocalStorage(key, JSON.stringify(value));
    } catch (error) {
      clientLog('error', 'local_storage_serialize_failed', {
        key,
        errorName: error?.name || null,
        message: error?.message || String(error),
      });
      return false;
    }
  }

  function safeRemoveLocalStorage(key) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch (error) {
      clientLog('error', 'local_storage_remove_failed', {
        key,
        errorName: error?.name || null,
      });
      return false;
    }
  }

  function postHistoryRecord(endpoint, record, kind, extra = {}) {
    try {
      fetchJSONOrThrow(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record),
      }).then(() => {
        invalidateHistoryCache();
      }).catch(error => {
        clientLog('error', 'history_server_write_failed', {
          kind,
          message: error.message,
          ...extra,
        });
      });
    } catch (error) {
      clientLog('error', 'history_server_write_failed', {
        kind,
        message: error.message,
        ...extra,
      });
    }
  }

  async function postHistoryBatchAwaited(endpoint, records, kind, extra = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      await fetchJSONOrThrow(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(records),
        signal: controller.signal,
      });
      invalidateHistoryCache();
      return true;
    } catch (error) {
      clientLog('error', 'history_server_write_failed', {
        kind,
        message: error.message,
        ...extra,
      });
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  function schedulePendingCheckHistoryRetry() {
    if (!isServerMode() || !pendingCheckHistoryRecords.length || pendingCheckHistoryRetryTimer) return;
    pendingCheckHistoryRetryTimer = setTimeout(() => {
      pendingCheckHistoryRetryTimer = null;
      void flushPendingCheckHistoryRecords({ retry: true });
    }, CHECK_HISTORY_RETRY_DELAY_MS);
  }

  async function flushPendingCheckHistoryRecords(extra = {}) {
    if (!isServerMode() || !pendingCheckHistoryRecords.length) return true;
    if (pendingCheckHistoryFlushPromise) return pendingCheckHistoryFlushPromise;

    const run = (async () => {
      while (pendingCheckHistoryRecords.length) {
        const records = pendingCheckHistoryRecords.splice(0, CHECK_HISTORY_BATCH_SIZE);
        const stored = await postHistoryBatchAwaited('/api/history/checks', records, 'check_batch', {
          count: records.length,
          refreshRunId: extra.refreshRunId || records[0]?.refreshRunId || null,
          retry: Boolean(extra.retry),
        });
        if (!stored) {
          pendingCheckHistoryRecords.unshift(...records);
          schedulePendingCheckHistoryRetry();
          return false;
        }
      }
      if (pendingCheckHistoryRetryTimer) {
        clearTimeout(pendingCheckHistoryRetryTimer);
        pendingCheckHistoryRetryTimer = null;
      }
      return true;
    })().finally(() => {
      if (pendingCheckHistoryFlushPromise === run) pendingCheckHistoryFlushPromise = null;
    });

    pendingCheckHistoryFlushPromise = run;
    return run;
  }

  async function migrateLegacyBrowserHistory() {
    if (!isServerMode()) return;
    const migrations = [
      ['qulista_history_blocked', '/api/history/blocked'],
      ['qulista_history_ptl', '/api/history/ptl'],
      ['qulista_history_checks', '/api/history/checks'],
      ['qulista_history_sessions', '/api/history/sessions'],
      ['qulista_history_notes', '/api/history/notes'],
    ];
    const batchSize = 100;

    for (const [key, endpoint] of migrations) {
      const records = loadJSON(key, []);
      if (!Array.isArray(records) || records.length === 0) {
        safeRemoveLocalStorage(key);
        continue;
      }
      try {
        for (let index = 0; index < records.length; index += batchSize) {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 10_000);
          try {
            await fetchJSONOrThrow(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(records.slice(index, index + batchSize)),
              signal: controller.signal,
            });
          } finally {
            clearTimeout(timeout);
          }
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        safeRemoveLocalStorage(key);
        clientLog('info', 'browser_history_sqlite_migrated', {
          key,
          count: records.length,
        });
      } catch (error) {
        clientLog('error', 'browser_history_sqlite_migration_failed', {
          key,
          count: records.length,
          message: error.message,
        });
      }
    }
  }

  function scheduleLegacyBrowserHistoryMigration() {
    const run = () => {
      migrateLegacyBrowserHistory().catch(error => {
        clientLog('error', 'browser_history_sqlite_migration_failed', {
          key: 'all',
          count: null,
          message: error.message,
        });
      });
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 2000 });
    } else {
      setTimeout(run, 250);
    }
  }

  function saveJSON(key, value) {
    if (isServerMode()) syncToServer(key, value);
    else safeSetLocalJSON(key, value);
  }

  function $(selector) {
    return document.querySelector(selector);
  }

  function $$(selector) {
    return document.querySelectorAll(selector);
  }

  function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
  }

  /** Format PTL number: ensure it has PTL prefix, 3 digits, and 'A' suffix */
  function formatPTL(raw) {
    let cleaned = raw.trim().toUpperCase();
    // Extract only digits
    let digits = cleaned.replace(/[^0-9]/g, '');
    if (digits) {
      // Pad digits to exactly 3 characters (e.g. 15 -> 015)
      digits = digits.padStart(3, '0');
      return `PTL${digits}A`;
    }
    // Fallback if no digits found
    if (!cleaned.startsWith('PTL')) cleaned = 'PTL' + cleaned;
    if (!cleaned.endsWith('A')) cleaned = cleaned + 'A';
    return cleaned;
  }

  /** Format quadrant number: auto-suggest/autocomplete from previous entry */
  function formatQuadrant(rawInput) {
    let val = rawInput.trim().toUpperCase();
    if (!val) return '';
    
    // Default template if no previous entry exists
    const DEFAULT_BASE_QU = 'QU0003643583';
    
    // Find previous quadrant number from blocked list (most recent one)
    let baseQU = DEFAULT_BASE_QU;
    if (state.blocked && state.blocked.length > 0) {
      // Sort by creation date descending to get the latest
      const sortedByCreated = [...state.blocked].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      if (sortedByCreated.length > 0 && sortedByCreated[0].qu) {
        baseQU = sortedByCreated[0].qu;
      }
    }
    
    // If user typed a full/long code (starts with QU or length > 8), use it directly
    if (val.startsWith('QU') || val.length >= 8) {
      if (!val.startsWith('QU') && /^\d+$/.test(val)) {
        val = 'QU' + val;
      }
      return val;
    }
    
    // Otherwise, if they typed digits (like 4 or 5 digits), replace the suffix of the base QU
    if (/^\d+$/.test(val)) {
      const len = val.length;
      if (baseQU.length >= len) {
        const prefix = baseQU.substring(0, baseQU.length - len);
        return prefix + val;
      }
    }
    
    return val;
  }

  /** Calculate hours remaining until MSD */
  function hoursUntilMSD(msdString) {
    if (!msdString) return Infinity;
    const msd = new Date(msdString);
    const now = new Date();
    return (msd - now) / (1000 * 60 * 60);
  }

  /** Get MSD tier class name */
  function getMSDClass(hoursLeft) {
    if (hoursLeft <= 0) return 'msd-red';
    if (hoursLeft < 2) return 'msd-red';
    if (hoursLeft < 4) return 'msd-blue';
    if (hoursLeft < 12) return 'msd-green';
    return 'msd-neutral';
  }

  /** Format datetime for display */
  function formatDateTime(isoString) {
    if (!isoString) return '—';
    const d = new Date(isoString);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${day}.${month} ${hours}:${minutes}`;
  }

  /** Format remaining time in human readable */
  function formatTimeRemaining(hoursLeft) {
    if (hoursLeft <= 0) return t('hoursOverdue');
    if (hoursLeft < 1) return `${Math.round(hoursLeft * 60)} ${t('hoursMin')}`;
    if (hoursLeft < 24) return `${hoursLeft.toFixed(1)} ${t('hoursHr')}`;
    return `${Math.floor(hoursLeft / 24)} ${t('hoursDay')} ${Math.round(hoursLeft % 24)} ${t('hoursHr')}`;
  }

  /** Build URL from template and PTL number (keeps uppercase, e.g. PTL063A) */
  function buildURL(ptlNumber) {
    return state.linkTemplate.replace(/\{PTL\}/gi, ptlNumber);
  }

  /** Build API URL from template and PTL number. */
  function buildAPIURL(ptlNumber) {
    const tpl = state.apiTemplate || DEFAULT_API_TEMPLATE;
    return tpl.replace(/\{PTL\}/gi, ptlNumber);
  }

  function normalizePTLStatusApi(value) {
    const url = String(value || '').trim();
    if (!url || url === LEGACY_PTL_STATUS_API) return DEFAULT_PTL_STATUS_API;
    return url;
  }

  function buildPTLStatusURL() {
    return normalizePTLStatusApi(state.ptlStatusApi);
  }

  function buildSisuProxyHeaders(authToken = state.authToken, ffmCenter = state.ffmCenter) {
    const headers = {};
    if (authToken) {
      const token = String(authToken).trim();
      headers['x-forward-auth'] = token.startsWith('Bearer ') ? token : 'Bearer ' + token;
    }
    if (ffmCenter) {
      headers['x-forward-ffmcentercode'] = String(ffmCenter).trim();
    }
    return headers;
  }

  function buildSisuDirectFetchOptions(authToken = state.authToken, ffmCenter = state.ffmCenter) {
    const options = {
      credentials: 'include',
      mode: 'cors',
    };
    const headers = {};
    if (authToken) {
      const token = String(authToken).trim();
      headers.Authorization = token.startsWith('Bearer ') ? token : 'Bearer ' + token;
    }
    if (ffmCenter) {
      headers.ffmcentercode = String(ffmCenter).trim();
    }
    if (Object.keys(headers).length) options.headers = headers;
    return options;
  }

  function getStatusTextFromPath(path) {
    const ignoredFieldNames = /^(?:\d+|sortingStation|sortingStationName|sortingStationCode|station|stationName|stationCode|ptl|ptlName|ptlCode|name|code)$/i;
    const text = (path || [])
      .filter(part => !ignoredFieldNames.test(String(part || '')))
      .join(' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toUpperCase();
    if (/IN\s*PROGRESS|PROGRESS|SORTING|ACTIVE|RUNNING|WORKING/.test(text)) return 'IN_PROGRESS';
    if (/FINAL|FINISH|COMPLETE|SORTED/.test(text)) return 'FINALIZED';
    if (/PENDING|WAIT/.test(text)) return 'PENDING';
    if (/EMPTY|FREE/.test(text)) return 'EMPTY';
    return '';
  }

  function normalizeShowStationPTL(value) {
    const text = String(value || '').trim().toUpperCase();
    if (!text) return '';
    const match = text.match(/\bPTL\s*0*(\d{1,3})A?\b/);
    if (match) return `PTL${match[1].padStart(3, '0')}A`;
    return '';
  }

  function normalizeStatusText(value) {
    return String(value || '').trim().replace(/[_-]+/g, ' ').toUpperCase();
  }

  function isShowStationActiveStatus(value) {
    const text = normalizeStatusText(value);
    return /IN\s*PROGRESS|SORTING|ACTIVE|RUNNING|WORKING/.test(text);
  }

  function isShowStationInactiveStatus(value) {
    const text = normalizeStatusText(value);
    return /FINAL|FINISH|COMPLETE|SORTED|PENDING|WAIT|EMPTY|FREE|CLOSED|CANCEL/.test(text);
  }

  function parseStationsStatusContract(payload) {
    if (!payload || typeof payload !== 'object' || !payload.content || typeof payload.content !== 'object') {
      return null;
    }

    const categoryConfig = [
      ['createdPtls', true, false],
      ['sortingPtls', true, false],
      ['sortedPtls', false, true],
    ];
    const hasContractFields = categoryConfig.some(([key]) => Object.prototype.hasOwnProperty.call(payload.content, key));
    if (!hasContractFields) return null;

    const arraysValid = categoryConfig.every(([key]) => Array.isArray(payload.content[key]));
    const rawCount = arraysValid
      ? categoryConfig.reduce((count, [key]) => count + payload.content[key].length, 0)
      : 0;
    const paginationComplete = Number(payload.page) === 0
      && Number(payload.totalPages) === 1
      && Number(payload.totalElements) === rawCount;
    const candidates = new Map();
    let invalidPtlCount = 0;

    if (arraysValid) {
      categoryConfig.forEach(([category, active, inactive]) => {
        payload.content[category].forEach(item => {
          const ptl = normalizeShowStationPTL(item?.parkingId);
          if (!ptl) {
            invalidPtlCount++;
            return;
          }
          const existing = candidates.get(ptl) || {
            ptl,
            statuses: [],
            paths: [],
            categories: [],
            active: false,
            inactive: false,
            quadrantCode: null,
          };
          const statusValues = [category, item?.sortingStationStatus, item?.sortingOperationStatus]
            .map(normalizeStatusText)
            .filter(Boolean);
          statusValues.forEach(status => {
            if (!existing.statuses.includes(status)) existing.statuses.push(status);
          });
          if (!existing.categories.includes(category)) existing.categories.push(category);
          existing.paths.push(`content.${category}.parkingId`);
          existing.active = existing.active || active;
          existing.inactive = existing.inactive || inactive;
          existing.quadrantCode = existing.quadrantCode || String(item?.quadrantCode || '') || null;
          candidates.set(ptl, existing);
        });
      });
    }

    const candidateList = Array.from(candidates.values()).sort((a, b) => a.ptl.localeCompare(b.ptl));
    const activeCandidates = candidateList.filter(item => item.active);
    const categoryCounts = Object.fromEntries(
      categoryConfig.map(([key]) => [key, Array.isArray(payload.content[key]) ? payload.content[key].length : null])
    );

    return {
      ptls: activeCandidates.map(item => item.ptl),
      candidates: candidateList,
      statusCounts: {
        active: activeCandidates.length,
        inactive: candidateList.filter(item => !item.active && item.inactive).length,
        invalid: invalidPtlCount,
        ...categoryCounts,
      },
      usedUnknownStatusFallback: false,
      contract: 'stations_status_v1',
      complete: arraysValid && paginationComplete && invalidPtlCount === 0,
      contractInfo: {
        page: Number(payload.page),
        totalPages: Number(payload.totalPages),
        totalElements: Number(payload.totalElements),
        rawCount,
        invalidPtlCount,
        arraysValid,
      },
    };
  }

  function parseShowStationsPTLs(payload) {
    const contractResult = parseStationsStatusContract(payload);
    if (contractResult) return contractResult;

    const ptlFields = [
      'sortingStation',
      'sortingStationName',
      'sortingStationCode',
      'station',
      'stationName',
      'stationCode',
      'ptl',
      'ptlName',
      'ptlCode',
      'name',
      'code',
    ];
    const statusFields = [
      'sortingStationStatus',
      'stationStatus',
      'sortingStatus',
      'ptlStatus',
      'status',
      'state',
      'phase',
    ];
    const candidates = new Map();

    const addCandidate = (ptl, status, path, source) => {
      if (!ptl) return;
      const statusText = normalizeStatusText(status || getStatusTextFromPath(path));
      const existing = candidates.get(ptl) || {
        ptl,
        statuses: [],
        paths: [],
        active: false,
        inactive: false,
      };
      if (statusText && !existing.statuses.includes(statusText)) existing.statuses.push(statusText);
      if (path?.length) existing.paths.push(path.join('.'));
      existing.active = existing.active || isShowStationActiveStatus(statusText);
      existing.inactive = existing.inactive || isShowStationInactiveStatus(statusText);
      if (source && !existing.source) existing.source = source;
      candidates.set(ptl, existing);
    };

    const walk = (node, path = []) => {
      if (node == null) return;
      if (Array.isArray(node)) {
        node.forEach((item, index) => walk(item, path.concat(String(index))));
        return;
      }

      if (typeof node === 'string' || typeof node === 'number') {
        addCandidate(normalizeShowStationPTL(node), getStatusTextFromPath(path), path, node);
        return;
      }

      if (typeof node !== 'object') return;

      const objectStatus = firstDefined(
        ...statusFields.map(field => node[field]),
        getStatusTextFromPath(path)
      );
      ptlFields.forEach(field => {
        if (node[field] !== undefined) {
          addCandidate(normalizeShowStationPTL(node[field]), objectStatus, path.concat(field), node);
        }
      });

      Object.entries(node).forEach(([key, value]) => {
        const keyPtl = normalizeShowStationPTL(key);
        if (keyPtl) addCandidate(keyPtl, objectStatus || getStatusTextFromPath(path.concat(key)), path.concat(key), value);
        walk(value, path.concat(key));
      });
    };

    walk(payload);

    const candidateList = Array.from(candidates.values()).sort((a, b) => a.ptl.localeCompare(b.ptl));
    const recognizedCount = candidateList.filter(item => item.active || item.inactive).length;
    let activeCandidates = candidateList.filter(item => item.active);
    let usedUnknownStatusFallback = false;
    if (!activeCandidates.length && candidateList.length && recognizedCount === 0) {
      activeCandidates = candidateList;
      usedUnknownStatusFallback = true;
    }

    const statusCounts = candidateList.reduce((acc, item) => {
      const key = item.active ? 'active' : (item.inactive ? 'inactive' : 'unknown');
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});

    return {
      ptls: activeCandidates.map(item => item.ptl),
      candidates: candidateList,
      statusCounts,
      usedUnknownStatusFallback,
    };
  }

  async function fetchShowStationsStatusIndex(context = {}) {
    const url = buildPTLStatusURL();
    const ffmCenterCode = String(context.ffmCenterCode || state.ffmCenter || '').trim().toUpperCase();
    const authToken = context.authToken || state.authToken;
    let response;
    if (isServerMode()) {
      response = await fetch('/api/sisu/stations/status', {
        method: 'POST',
        headers: {
          ...buildSisuProxyHeaders(authToken, ffmCenterCode),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url,
          ffmCenterCode,
        }),
      });
    } else {
      const options = buildSisuDirectFetchOptions(authToken, ffmCenterCode);
      response = await fetch(url, {
        ...options,
        method: 'POST',
        headers: {
          ...(options.headers || {}),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ffmCenterCode,
        }),
      });
    }

    const bodyText = await response.text();

    if (!response.ok) {
      const details = bodyText.slice(0, 180).replace(/\s+/g, ' ').trim();
      const err = new Error(`HTTP ${response.status}${details ? ': ' + details : ''}`);
      err.httpStatus = response.status;
      err.details = details;
      throw err;
    }

    let payload;
    try {
      payload = JSON.parse(bodyText);
    } catch {
      payload = bodyText;
    }

    const parsed = parseShowStationsPTLs(payload);
    if (parsed.contract && !parsed.complete) {
      const err = new Error('Show Stations status response is incomplete');
      err.details = parsed.contractInfo;
      throw err;
    }
    return {
      ...parsed,
      url,
      httpStatus: response.status,
      fetchedAt: new Date().toISOString(),
    };
  }

  /** Calculate minutes since a timestamp */
  function minutesSince(isoString) {
    if (!isoString) return Infinity;
    return (Date.now() - new Date(isoString).getTime()) / (1000 * 60);
  }

  function formatShortErrorMessage(message) {
    const text = String(message || '').replace(/\s+/g, ' ').trim();
    if (!text) return 'API error';
    if (/403|explicit deny|not authorized|forbidden/i.test(text)) {
      return t('authDeniedShort');
    }
    return text.length > 90 ? text.slice(0, 87) + '...' : text;
  }

  function isSisuAuthorizationError(error) {
    return [401, 403].includes(Number(error?.httpStatus));
  }

  // ============================================
  // Toast Notifications
  // ============================================
  function showToast(message, type = 'info') {
    const container = $('#toastContainer');
    if (!container) {
      console.warn('[TOAST]', type, message);
      return;
    }
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
  }

  // ============================================
  // Clock
  // ============================================
  function updateClock() {
    const now = new Date();
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    const s = String(now.getSeconds()).padStart(2, '0');
    $('#clock').textContent = `${h}:${m}:${s}`;
  }

  // ============================================
  // Tabs
  // ============================================
  function initTabs() {
    const nav = $('#tabsNav');
    const buttons = nav.querySelectorAll('.tabs__btn');
    const indicator = $('#tabIndicator');

    function updateTabIndicator(btn) {
      const rect = btn.getBoundingClientRect();
      const navRect = nav.getBoundingClientRect();
      indicator.style.width = rect.width + 'px';
      indicator.style.left = (rect.left - navRect.left + nav.scrollLeft) + 'px';
    }

    function activateTab(btn, { focus = false, updateHash = true } = {}) {
      buttons.forEach(button => {
        const isActive = button === btn;
        button.classList.toggle('active', isActive);
        button.setAttribute('aria-selected', String(isActive));
        button.tabIndex = isActive ? 0 : -1;
      });
      $$('.tab-content').forEach(panel => {
        const isActive = panel.id === `tab-${btn.dataset.tab}`;
        panel.classList.toggle('active', isActive);
        panel.hidden = !isActive;
      });

      const tabId = btn.dataset.tab;
      if (updateHash && window.history?.replaceState) {
        window.history.replaceState(null, document.title, `${window.location.pathname}${window.location.search}#${tabId}`);
      }
      clientLog('info', 'tab_activated', { tabId });

      if (tabId === 'history') setTimeout(() => renderHistory(), 0);

      updateTabIndicator(btn);
      btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      if (focus) btn.focus();
    }

    buttons.forEach(btn => {
      btn.addEventListener('click', () => activateTab(btn));
    });

    nav.addEventListener('keydown', event => {
      const currentIndex = Array.from(buttons).indexOf(document.activeElement);
      if (currentIndex < 0) return;
      let nextIndex = currentIndex;
      if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % buttons.length;
      else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = buttons.length - 1;
      else return;
      event.preventDefault();
      activateTab(buttons[nextIndex], { focus: true });
    });

    // Initialize indicator position
    const requestedTab = String(window.location.hash || '').replace(/^#/, '').replace(/[^a-z-]/gi, '');
    const initialButton = Array.from(buttons).find(btn => btn.dataset.tab === requestedTab) || buttons[0];
    activateTab(initialButton);

    // Recalculate on resize
    window.addEventListener('resize', () => {
      const active = nav.querySelector('.tabs__btn.active');
      if (active) updateTabIndicator(active);
    });
  }

  // ============================================
  // Blocked Table
  // ============================================
  function normalizeBlockedEntriesClient(entries) {
    const list = Array.isArray(entries) ? entries : [];
    return BLOCKED_STATUS
      ? list.map(entry => BLOCKED_STATUS.normalizeBlockedEntry(entry))
      : list;
  }

  function reconcileBlockedReadinessClient({ persist = true, notify = false } = {}) {
    if (!BLOCKED_STATUS) return { entries: state.blocked, transitions: [], changed: false };
    const result = BLOCKED_STATUS.reconcileBlockedEntries(
      state.blocked,
      state.dashboardData,
      { orders: Array.isArray(state.parking?.current) ? state.parking.current : [] },
    );
    if (!result.changed) return result;

    state.blocked = result.entries;
    if (persist) saveJSON(STORAGE.BLOCKED, state.blocked);
    else if (!isServerMode()) safeSetLocalJSON(STORAGE.BLOCKED, state.blocked);
    result.transitions.forEach(transition => {
      clientLog('info', 'blocked_ready_for_resort', transition);
    });
    if (notify && result.transitions.length) {
      const transition = result.transitions[0];
      showToast(`${t('toastBlockedReady')}: ${transition.qu || transition.ptl}`, 'success');
    }
    return result;
  }

  function blockedMonitoringPtl(entry) {
    const rawPtl = entry?.physicalPtlDifferent && entry?.physicalPtl
      ? entry.physicalPtl
      : entry?.ptl;
    return BLOCKED_STATUS ? BLOCKED_STATUS.normalizePtl(rawPtl) : formatPTL(String(rawPtl || ''));
  }

  function getBlockedMonitoringPtls() {
    return Array.from(new Set(state.blocked
      .map(blockedMonitoringPtl)
      .filter(ptl => /^PTL\d{3}A$/.test(ptl))));
  }

  function closeBlockedAfterDashboardChecks(checkedPtls, refreshRunId) {
    if (!BLOCKED_STATUS?.closeDisappearedBlockedEntries) {
      return { entries: state.blocked, closed: [], changed: false };
    }
    const result = BLOCKED_STATUS.closeDisappearedBlockedEntries(
      state.blocked,
      state.dashboardData,
      checkedPtls,
    );
    if (!result.changed) return result;

    state.blocked = result.entries;
    if (isServerMode()) syncToServer(STORAGE.BLOCKED, state.blocked);
    else safeSetLocalJSON(STORAGE.BLOCKED, state.blocked);
    result.closed.forEach(closure => {
      logBlockedHistory(closure.entry, 'auto_closed', {
        closureReason: closure.reason,
        checkedPtl: closure.checkedPtl,
        observedStatus: closure.observedStatus,
        observedQu: closure.observedQu,
        refreshRunId: refreshRunId || null,
      });
      clientLog('info', 'blocked_auto_closed', {
        ptl: closure.ptl,
        qu: closure.qu,
        checkedPtl: closure.checkedPtl,
        observedStatus: closure.observedStatus,
        observedQu: closure.observedQu,
        refreshRunId: refreshRunId || null,
      });
    });
    return result;
  }

  function applyServerDashboardRefreshResult(result) {
    if (Array.isArray(result?.blocked)) {
      state.blocked = normalizeBlockedEntriesClient(result.blocked);
      if (!isServerMode()) safeSetLocalJSON(STORAGE.BLOCKED, state.blocked);
    }
    const records = Array.isArray(result?.closedHistory) ? result.closedHistory : [];
    records.forEach(record => {
      storeBlockedHistoryRecord(record, { pushToServer: false });
      clientLog('info', 'blocked_auto_closed', {
        ptl: record.ptl,
        qu: record.qu,
        checkedPtl: record.checkedPtl,
        observedStatus: record.observedStatus,
        observedQu: record.observedQu,
        refreshRunId: record.refreshRunId || null,
      });
    });
    const createdRunnerTasks = Array.isArray(result?.createdRunnerTasks) ? result.createdRunnerTasks : [];
    createdRunnerTasks.forEach(task => upsertRunnerTaskLocal(task, true));
    if (result?.assignment) {
      state.assignment = normalizeAssignmentStateClient(result.assignment);
      saveAssignmentLocal();
      renderAssignment();
    }
    return records.length;
  }

  function blockedReasonLabel(reason) {
    return {
      missing_items: t('blockReasonMissingItems'),
      container_not_parked: t('blockReasonContainerNotParked'),
      container_missing: t('blockReasonContainerMissing'),
    }[reason] || t('blockReasonUnspecified');
  }

  function renderBlockedInfo(entry) {
    const reason = entry.reason || 'unspecified';
    const tracking = entry.containerTracking;
    const details = [];
    if (entry.missingQty != null) {
      details.push(`<div class="blocked-info__line">${t('blockedMissingQty')}: <strong>${escapeHtml(String(entry.missingQty))}</strong></div>`);
    }
    if (reason === 'container_not_parked') {
      if (entry.readyForResort) {
        details.push(`<span class="blocked-ready-badge">${t('blockedReadyForResort')}</span>`);
      } else {
        details.push(`<div class="blocked-info__line">${t('blockedWaitingContainers')}</div>`);
      }
      if (tracking && (tracking.parked != null || tracking.total != null)) {
        details.push(`<div class="blocked-info__line">${t('blockedContainersProgress')}: ${escapeHtml(String(tracking.parked ?? '—'))}/${escapeHtml(String(tracking.total ?? '—'))}</div>`);
        if ((tracking.inTransit || 0) > 0 || (tracking.inWay || 0) > 0) {
          details.push(`<div class="blocked-info__line">${t('blockedTransitProgress')}: ${escapeHtml(String(tracking.inTransit || 0))}/${escapeHtml(String(tracking.inWay || 0))}</div>`);
        }
      } else if (!entry.readyForResort) {
        details.push(`<div class="blocked-info__line">${t('blockedTrackingNoData')}</div>`);
      }
    }
    return `<div class="blocked-info">
      <span class="blocked-reason blocked-reason--${escapeHtml(reason)}">${escapeHtml(blockedReasonLabel(reason))}</span>
      ${details.join('')}
    </div>`;
  }

  function getMissingSkuPanel(entryId) {
    const key = String(entryId || '');
    if (!missingSkuPanels.has(key)) {
      missingSkuPanels.set(key, { expanded: false, loading: false, data: null, error: '' });
    }
    return missingSkuPanels.get(key);
  }

  function renderMissingSkuPanel(entry, panel) {
    if (panel.loading) {
      return `<div class="blocked-missing-panel__status" role="status" aria-live="polite">
        <span class="blocked-missing-panel__spinner" aria-hidden="true"></span>
        ${escapeHtml(t('blockedMissingSkuLoading'))}
      </div>`;
    }
    if (panel.error) {
      return `<div class="blocked-missing-panel__error" role="alert">
        <span>${escapeHtml(panel.error)}</span>
        <button type="button" class="btn btn--secondary btn--sm btn-missing-sku-retry" data-id="${escapeHtml(entry.id)}">${escapeHtml(t('blockedMissingSkuRetry'))}</button>
      </div>`;
    }
    const report = panel.data;
    const walls = Array.isArray(report?.walls) ? report.walls : [];
    if (!walls.length) {
      return `<div class="blocked-missing-panel__status" role="status">${escapeHtml(t('blockedMissingSkuEmpty'))}</div>`;
    }
    const summary = report.summary || {};
    const summaryItems = [
      [summary.wallsWithIncidences, t('blockedMissingSkuWalls')],
      [summary.ordersWithIncidences, t('blockedMissingSkuOrders')],
      [summary.uniqueSkus, t('blockedMissingSkuUnique')],
      [summary.missingUnits, t('blockedMissingSkuUnits')],
    ];
    const wallHtml = walls.map(wall => {
      const wallCode = String(wall?.code || '');
      const items = Array.isArray(wall?.items) ? wall.items : [];
      return `<section class="blocked-missing-wall" aria-labelledby="missing-wall-${escapeHtml(entry.id)}-${escapeHtml(wallCode)}">
        <div class="blocked-missing-wall__header">
          <div>
            <span class="blocked-missing-wall__label">${escapeHtml(t('blockedMissingSkuWall'))}</span>
            <strong class="blocked-missing-wall__code font-mono" id="missing-wall-${escapeHtml(entry.id)}-${escapeHtml(wallCode)}">${escapeHtml(wallCode)}</strong>
            <span class="blocked-missing-wall__count">${escapeHtml(String(wall.missingUnits ?? 0))} ${escapeHtml(t('blockedMissingSkuMissing').toLowerCase())}</span>
          </div>
          <button type="button" class="btn btn--secondary btn--sm btn-wall-barcode" data-wall-code="${escapeHtml(wallCode)}">🎫 ${escapeHtml(t('blockedMissingSkuWallBarcode'))}</button>
        </div>
        <div class="blocked-missing-table-wrap">
          <table class="blocked-missing-table">
            <thead><tr>
              <th>${escapeHtml(t('blockedMissingSkuCell'))}</th>
              <th>${escapeHtml(t('blockedMissingSkuOrder'))}</th>
              <th>SKU</th>
              <th>${escapeHtml(t('blockedMissingSkuExpected'))}</th>
              <th>${escapeHtml(t('blockedMissingSkuScanned'))}</th>
              <th>${escapeHtml(t('blockedMissingSkuMissing'))}</th>
            </tr></thead>
            <tbody>${items.map(item => `<tr>
              <td class="font-mono">${escapeHtml(String(item?.cellPosition || '—'))}</td>
              <td class="font-mono">${escapeHtml(String(item?.orderId || '—'))}</td>
              <td class="font-mono blocked-missing-table__sku">${escapeHtml(String(item?.sku || '—'))}</td>
              <td>${escapeHtml(String(item?.expectedQuantity ?? '—'))}</td>
              <td>${escapeHtml(String(item?.scannedQuantity ?? '—'))}</td>
              <td><strong class="blocked-missing-table__missing">${escapeHtml(String(item?.missingQuantity ?? '—'))}</strong></td>
            </tr>`).join('')}</tbody>
          </table>
        </div>
      </section>`;
    }).join('');
    return `<div class="blocked-missing-panel__summary">
      ${summaryItems.map(([value, label]) => `<div class="blocked-missing-stat"><strong>${escapeHtml(String(value ?? 0))}</strong><span>${escapeHtml(label)}</span></div>`).join('')}
    </div>${wallHtml}`;
  }

  async function loadMissingSkuPanel(entry) {
    const panel = getMissingSkuPanel(entry.id);
    panel.expanded = true;
    panel.loading = true;
    panel.error = '';
    renderBlockedTable();

    if (!isServerMode()) {
      panel.loading = false;
      panel.error = t('blockedMissingSkuServerOnly');
      renderBlockedTable();
      return;
    }
    const authBlock = getAuthTokenBlock(DASHBOARD_MIN_TOKEN_TTL_SEC);
    if (authBlock.blocked) {
      panel.loading = false;
      panel.error = authBlock.status;
      showToast(authBlock.toast, 'error');
      renderBlockedTable();
      return;
    }

    try {
      const response = await fetch('/api/sisu/missing-skus', {
        method: 'POST',
        headers: {
          ...buildSisuProxyHeaders(state.authToken, state.ffmCenter),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          blockedId: entry.id,
          ffmCenterCode: String(state.ffmCenter || '').trim().toUpperCase(),
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok || !payload.report) {
        const error = new Error(payload?.error || `${t('blockedMissingSkuFailed')} HTTP ${response.status}`);
        error.httpStatus = response.status;
        throw error;
      }
      if (payload.report.ptl !== entry.ptl || payload.report.qu !== entry.qu) {
        throw new Error(t('blockedMissingSkuFailed'));
      }
      panel.data = payload.report;
      panel.error = '';
      clientLog('info', 'blocked_missing_skus_loaded', {
        blockedId: entry.id,
        ptl: entry.ptl,
        qu: entry.qu,
        wallCount: payload.report.summary?.wallsWithIncidences || 0,
        missingUnits: payload.report.summary?.missingUnits || 0,
      });
    } catch (error) {
      if (Number(error.httpStatus) === 401) clearAuthToken('authBridgeTokenRejectedStatus');
      panel.data = null;
      panel.error = isSisuAuthorizationError(error) ? t('authDeniedShort') : (error.message || t('blockedMissingSkuFailed'));
      clientLog('error', 'blocked_missing_skus_failed', {
        blockedId: entry.id,
        ptl: entry.ptl,
        qu: entry.qu,
        httpStatus: error.httpStatus || null,
        message: error.message,
      });
    } finally {
      panel.loading = false;
      renderBlockedTable();
    }
  }

  function toggleMissingSkuPanel(entry) {
    const panel = getMissingSkuPanel(entry.id);
    if (panel.expanded) {
      panel.expanded = false;
      renderBlockedTable();
      return;
    }
    panel.expanded = true;
    if (panel.data && !panel.error) renderBlockedTable();
    else loadMissingSkuPanel(entry);
  }

  function showBarcode(value, label) {
    const code = String(value || '').trim().toUpperCase();
    if (!code) return;
    barcodeReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    $('#barcodeTitle').textContent = `${label}: ${code}`;
    if (!window.JsBarcode) {
      showToast('Бібліотека штрихкодів не завантажена', 'error');
      return;
    }
    JsBarcode('#barcodeSvg', code, {
      format: 'CODE128',
      width: 2,
      height: 80,
      displayValue: true,
      fontSize: 18,
      margin: 10,
    });
    const modal = $('#modalBarcode');
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    setTimeout(() => $('#btnCloseBarcode')?.focus(), 0);
  }

  function closeBarcodeModal() {
    const modal = $('#modalBarcode');
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    let focusTarget = barcodeReturnFocus;
    if (focusTarget && !focusTarget.isConnected && focusTarget.dataset?.wallCode) {
      focusTarget = Array.from(document.querySelectorAll('[data-wall-code]'))
        .find(element => element.dataset.wallCode === barcodeReturnFocus.dataset.wallCode) || null;
    }
    focusTarget?.focus?.();
    barcodeReturnFocus = null;
  }

  function renderBlockedTable() {
    const tbody = $('#blockedTableBody');
    const emptyState = $('#emptyState');
    const countLabel = $('#blockedCount');

    state.blocked = normalizeBlockedEntriesClient(state.blocked);

    if (state.blocked.length === 0) {
      tbody.innerHTML = '';
      emptyState.style.display = 'flex';
      countLabel.textContent = `0 ${t('recordsCount')}`;
      return;
    }

    emptyState.style.display = 'none';
    countLabel.textContent = `${state.blocked.length} ${t('recordsCount')}`;

    // Sort by MSD urgency (most urgent first)
    const sorted = [...state.blocked].sort((a, b) => {
      const ha = hoursUntilMSD(a.msd);
      const hb = hoursUntilMSD(b.msd);
      return ha - hb;
    });

    tbody.innerHTML = sorted.map(entry => {
      const h = hoursUntilMSD(entry.msd);
      const msdClass = getMSDClass(h);
      const timeLeft = formatTimeRemaining(h);
      const url = buildURL(entry.ptl);
      const readyClass = entry.readyForResort ? 'blocked-row--ready' : '';
      const canLoadMissingSkus = entry.reason === 'missing_items';
      const missingPanel = canLoadMissingSkus ? getMissingSkuPanel(entry.id) : null;
      const panelId = `blocked-missing-${entry.id}`;
      const physicalLocation = entry.physicalPtlDifferent && entry.physicalPtl
        ? `<div class="blocked-ptl-location">${t('blockedPhysicalLocation')}: <span class="font-mono">${escapeHtml(entry.physicalPtl)}</span></div>`
        : '';
      const quadrantCell = canLoadMissingSkus
        ? `<button type="button" class="blocked-missing-toggle btn-toggle-missing-skus" data-id="${escapeHtml(entry.id)}" aria-expanded="${missingPanel.expanded ? 'true' : 'false'}" aria-controls="${escapeHtml(panelId)}" aria-label="${escapeHtml(missingPanel.expanded ? t('blockedMissingSkuHide') : t('blockedMissingSkuShow'))}: ${escapeHtml(entry.qu)}">
            <span class="font-mono">${escapeHtml(entry.qu)}</span>
            <span class="blocked-missing-toggle__icon" aria-hidden="true">⌄</span>
          </button>`
        : `<span class="font-mono">${escapeHtml(entry.qu)}</span>`;

      const mainRow = `<tr class="${msdClass} ${readyClass} ${canLoadMissingSkus ? 'blocked-row--missing-expandable' : ''}" data-id="${entry.id}" data-ready-for-resort="${entry.readyForResort ? 'true' : 'false'}">
        <td><span class="font-mono" style="font-weight:600;">${escapeHtml(entry.ptl)}</span>${physicalLocation}</td>
        <td>${quadrantCell}</td>
        <td class="msd-cell">
          <div>${formatDateTime(entry.msd)}</div>
          <div class="text-sm" style="opacity:0.7;">${timeLeft}</div>
        </td>
        <td style="text-align:center; font-weight:600;">${entry.qty ?? '—'}</td>
        <td>${renderBlockedInfo(entry)}</td>
        <td style="display: flex; gap: 4px; align-items: center; justify-content: center; height: 100%;">
          <a href="${escapeHtml(url)}" target="_blank" rel="noopener" class="btn btn--link btn--sm" style="padding: 4px;">SISU</a>
          <button class="btn btn--ghost btn--sm btn-barcode" data-ptl="${escapeHtml(entry.ptl)}" style="padding: 0 6px;" title="Штрихкод">🎫</button>
        </td>
        <td>
          <button class="btn btn--ghost btn--icon btn-delete-entry" data-id="${entry.id}" title="Видалити">✕</button>
        </td>
      </tr>`;
      const detailRow = canLoadMissingSkus && missingPanel.expanded
        ? `<tr class="blocked-missing-detail-row"><td colspan="7">
            <section class="blocked-missing-panel" id="${escapeHtml(panelId)}" aria-label="${escapeHtml(t('blockedMissingSkuShow'))}: ${escapeHtml(entry.qu)}">
              ${renderMissingSkuPanel(entry, missingPanel)}
            </section>
          </td></tr>`
        : '';
      return mainRow + detailRow;
    }).join('');

    tbody.querySelectorAll('.btn-toggle-missing-skus').forEach(btn => {
      btn.addEventListener('click', () => {
        const entry = state.blocked.find(item => item.id === btn.dataset.id);
        if (entry?.reason === 'missing_items') toggleMissingSkuPanel(entry);
      });
    });

    tbody.querySelectorAll('.blocked-row--missing-expandable').forEach(row => {
      row.addEventListener('click', event => {
        if (event.target.closest('a, button, input, select, textarea, label')) return;
        row.querySelector('.btn-toggle-missing-skus')?.click();
      });
    });

    tbody.querySelectorAll('.btn-missing-sku-retry').forEach(btn => {
      btn.addEventListener('click', () => {
        const entry = state.blocked.find(item => item.id === btn.dataset.id);
        if (entry?.reason === 'missing_items') loadMissingSkuPanel(entry);
      });
    });

    tbody.querySelectorAll('.btn-wall-barcode').forEach(btn => {
      btn.addEventListener('click', () => showBarcode(btn.dataset.wallCode, t('blockedMissingSkuWall')));
    });

    // Attach delete listeners
    tbody.querySelectorAll('.btn-delete-entry').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        const removed = state.blocked.find(e => e.id === id);
        state.blocked = state.blocked.filter(e => e.id !== id);
        missingSkuPanels.delete(id);
        saveJSON(STORAGE.BLOCKED, state.blocked);
        if (removed) logBlockedHistory(removed, 'resolved');
        renderBlockedTable();
        showToast(t('toastRemoved'), 'success');
      });
    });

    // Attach barcode listeners
    tbody.querySelectorAll('.btn-barcode').forEach(btn => {
      btn.addEventListener('click', () => {
        showBarcode(btn.dataset.ptl, 'PTL');
      });
    });
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.appendChild(document.createTextNode(str || ''));
    return div.innerHTML;
  }

  // ============================================
  // Add Entry Modal
  // ============================================
  function initAddEntryModal() {
    const modal = $('#modalAdd');
    const form = $('#formAddEntry');
    const inputPTL = $('#inputPTL');
    const inputQU = $('#inputQU');
    const inputMissingQty = $('#inputMissingQty');
    const inputBlockReason = $('#inputBlockReason');
    const physicalPtlDifferent = $('#inputPhysicalPtlDifferent');
    const inputPhysicalPtl = $('#inputPhysicalPtl');
    const physicalPtlGroup = $('#physicalPtlGroup');

    const syncPhysicalPtlControl = () => {
      const enabled = Boolean(physicalPtlDifferent?.checked);
      if (physicalPtlGroup) physicalPtlGroup.hidden = !enabled;
      if (inputPhysicalPtl) {
        inputPhysicalPtl.disabled = !enabled;
        inputPhysicalPtl.required = enabled;
        if (!enabled) inputPhysicalPtl.value = '';
      }
    };

    inputPTL.addEventListener('blur', () => {
      const val = inputPTL.value.trim();
      if (val) {
        inputPTL.value = formatPTL(val);
        fillBlockedFormFromDashboard(inputPTL.value);
      }
    });

    // Autocomplete quadrant on blur
    inputQU.addEventListener('blur', () => {
      const val = inputQU.value.trim();
      if (val) {
        inputQU.value = formatQuadrant(val);
      }
    });
    inputPhysicalPtl?.addEventListener('blur', () => {
      const value = inputPhysicalPtl.value.trim();
      if (value) inputPhysicalPtl.value = formatPTL(value);
    });
    physicalPtlDifferent?.addEventListener('change', () => {
      syncPhysicalPtlControl();
      if (physicalPtlDifferent.checked) inputPhysicalPtl?.focus();
    });

    // Open modal
    $('#btnAddEntry').addEventListener('click', () => {
      modal.classList.add('open');
      // Pre-fill MSD with current time + 6 hours
      const def = new Date(Date.now() + 6 * 3600000);
      const isoLocal = new Date(def.getTime() - def.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      $('#inputMSD').value = isoLocal;
      $('#inputPTL').value = '';
      $('#inputQU').value = '';
      $('#inputQty').value = '';
      if (inputMissingQty) inputMissingQty.value = '';
      if (inputBlockReason) inputBlockReason.value = 'missing_items';
      if (physicalPtlDifferent) physicalPtlDifferent.checked = false;
      syncPhysicalPtlControl();
      setTimeout(() => $('#inputPTL').focus(), 100);
    });

    // Close modal
    $('#btnCancelAdd').addEventListener('click', () => modal.classList.remove('open'));
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.remove('open');
    });

    // Submit form
    form.addEventListener('submit', (e) => {
      e.preventDefault();

      const rawPtl = $('#inputPTL').value.trim();
      const ptl = rawPtl ? formatPTL(rawPtl) : '';
      const qu = formatQuadrant($('#inputQU').value);
      const msd = $('#inputMSD').value;
      const qty = $('#inputQty').value.trim();
      const missingQty = inputMissingQty?.value.trim() || '';
      const reason = inputBlockReason?.value || 'missing_items';
      const hasDifferentPhysicalPtl = Boolean(physicalPtlDifferent?.checked);
      const physicalPtlRaw = inputPhysicalPtl?.value.trim() || '';

      if (!ptl || !qu) {
        showToast(t('toastFillPtlQu'), 'error');
        return;
      }
      if (!missingQty || Number(missingQty) < 1) {
        showToast(t('toastFillMissingQty'), 'error');
        inputMissingQty?.focus();
        return;
      }
      if (hasDifferentPhysicalPtl && !physicalPtlRaw) {
        showToast(t('toastFillPhysicalPtl'), 'error');
        inputPhysicalPtl?.focus();
        return;
      }

      const entryData = {
        id: generateId(),
        ptl,
        qu,
        msd: msd || null,
        qty: qty ? parseInt(qty) : null,
        missingQty: parseInt(missingQty),
        reason,
        physicalPtlDifferent: hasDifferentPhysicalPtl,
        physicalPtl: hasDifferentPhysicalPtl ? formatPTL(physicalPtlRaw) : '',
        readyForResort: false,
        createdAt: new Date().toISOString(),
      };
      const entry = BLOCKED_STATUS ? BLOCKED_STATUS.normalizeBlockedEntry(entryData) : entryData;

      state.blocked.push(entry);
      reconcileBlockedReadinessClient({ persist: false, notify: true });
      saveJSON(STORAGE.BLOCKED, state.blocked);
      logBlockedHistory(entry, 'added');
      renderBlockedTable();
      modal.classList.remove('open');
      showToast(`${t('toastAdded')} ${ptl}`, 'success');
    });
  }

  // ============================================
  // Link Template Modal
  // ============================================
  function initLinkModal() {
    const modal = $('#modalLink');
    const input = $('#modalLinkInput');
    const preview = $('#linkPreview');
    const ffmCenterInput = $('#modalFFMCenterInput');

    function updatePreview() {
      const tpl = input.value || DEFAULT_LINK_TEMPLATE;
      preview.textContent = tpl.replace(/\{PTL\}/gi, 'PTL023A');
    }

    // Open
    $('#btnSettingsLink').addEventListener('click', () => {
      modal.classList.add('open');
      input.value = state.linkTemplate;
      if (ffmCenterInput) ffmCenterInput.value = state.ffmCenter;
      updatePreview();
      setTimeout(() => input.focus(), 100);
    });

    input.addEventListener('input', updatePreview);

    // Close
    $('#btnCancelLink').addEventListener('click', () => modal.classList.remove('open'));
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.remove('open');
    });

    // Save
    $('#btnSaveLink').addEventListener('click', () => {
      state.linkTemplate = input.value.trim() || DEFAULT_LINK_TEMPLATE;
      // Migration: if the saved link template points to the API or is missing the {PTL} placeholder, revert it.
      if (state.linkTemplate.includes('sisuapi.inditex.com') || !state.linkTemplate.includes('{PTL}')) {
        state.linkTemplate = DEFAULT_LINK_TEMPLATE;
      }
      safeSetLocalStorage(STORAGE.LINK_TEMPLATE, state.linkTemplate);

      // Save FFM Center
      if (ffmCenterInput) {
        state.ffmCenter = ffmCenterInput.value.trim() || 'ZARAPOL';
        safeSetLocalStorage(STORAGE.FFM_CENTER, state.ffmCenter);
      }

      // Sync settings tab fields
      const settingsFFM = $('#settingsFFMCenter');
      if (settingsFFM) settingsFFM.value = state.ffmCenter;

      modal.classList.remove('open');
      renderBlockedTable();
      showToast(t('toastSavedLink'), 'success');
    });
  }

  // ============================================
  // Clear All
  // ============================================
  function initClearAll() {
    $('#btnClearAll').addEventListener('click', () => {
      if (state.blocked.length === 0) return;
      if (!confirm(t('confirmClearAll'))) return;
      // Log all entries as cleared before removing
      state.blocked.forEach(entry => logBlockedHistory(entry, 'cleared'));
      state.blocked = [];
      saveJSON(STORAGE.BLOCKED, state.blocked);
      renderBlockedTable();
      showToast(t('toastRemoved'), 'info');
    });
  }

  // ============================================
  // Settings
  // ============================================
  function initSettings() {
    // Link template (in settings tab)
    const settingsLinkInput = $('#settingsLinkTemplate');
    settingsLinkInput.value = state.linkTemplate;
    $('#btnSaveLinkTemplate').addEventListener('click', () => {
      state.linkTemplate = settingsLinkInput.value.trim() || DEFAULT_LINK_TEMPLATE;
      safeSetLocalStorage(STORAGE.LINK_TEMPLATE, state.linkTemplate);
      renderBlockedTable();
      showToast(t('toastSavedLink'), 'success');
    });

    // Refresh interval
    const intervalInput = $('#settingsRefreshInterval');
    intervalInput.value = state.refreshInterval;
    $('#btnSaveRefreshInterval').addEventListener('click', () => {
      state.refreshInterval = parseInt(intervalInput.value) || DEFAULT_REFRESH_INTERVAL;
      safeSetLocalStorage(STORAGE.REFRESH_INTERVAL, state.refreshInterval);
      if (state.autoRefresh) {
        stopAutoRefresh();
        startAutoRefresh();
      }
      showToast(`${t('toastSavedInterval')} ${state.refreshInterval} ${t('hoursMin')}`, 'success');
    });

    // Generate PTL list
    $('#btnGeneratePTLList').addEventListener('click', () => {
      const from = parseInt($('#ptlRangeFrom').value) || 1;
      const to = parseInt($('#ptlRangeTo').value) || 130;
      const list = [];
      for (let i = from; i <= to; i++) {
        list.push('PTL' + String(i).padStart(3, '0') + 'A');
      }
      state.ptlList = list;
      saveJSON(STORAGE.PTL_LIST, state.ptlList);
      $('#ptlListInfo').textContent = `${t('toastGeneratedPtl')} ${list.length} PTL: ${list[0]} — ${list[list.length - 1]}`;
      renderDashboard();
      showToast(`${t('toastGeneratedPtl')} ${list.length} ${t('recordsCount')}`, 'success');
    });

    // Export data
    $('#btnExportData').addEventListener('click', async () => {
      let data;
      if (isServerMode()) {
        try {
          data = await fetch('/api/export', { cache: 'no-store' }).then(r => r.json());
          data.clientSettings = {
            linkTemplate: state.linkTemplate,
            apiTemplate: state.apiTemplate,
            ptlStatusApi: state.ptlStatusApi,
            refreshInterval: state.refreshInterval,
            ffmCenter: state.ffmCenter,
          };
        } catch (err) {
          clientLog('error', 'data_export_failed', { message: err.message });
          showToast('Серверний експорт недоступний, експортую локальні дані', 'error');
        }
      }
      if (!data) {
        data = {
          blocked: state.blocked,
          linkTemplate: state.linkTemplate,
          apiTemplate: state.apiTemplate,
          ptlStatusApi: state.ptlStatusApi,
          refreshInterval: state.refreshInterval,
          ptlList: state.ptlList,
          dashboardData: state.dashboardData,
          runnerTasks: state.runnerTasks,
          history_blocked: loadJSON('qulista_history_blocked', []),
          history_ptl: loadJSON('qulista_history_ptl', []),
          history_checks: loadJSON('qulista_history_checks', []),
          history_sessions: loadJSON('qulista_history_sessions', []),
          exportedAt: new Date().toISOString(),
        };
      }
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `qulista_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      clientLog('info', 'data_export_done', { serverMode: isServerMode(), hasServerExport: Boolean(data.history_snapshots) });
      showToast(t('toastExportedData'), 'success');
    });

    const btnExportLogs = $('#btnExportLogs');
    if (btnExportLogs) {
      btnExportLogs.addEventListener('click', () => {
        if (!isServerMode()) {
          showToast(t('logsOnlyServer'), 'error');
          return;
        }
        clientLog('info', 'logs_download_requested');
        window.open('/api/logs/download', '_blank', 'noopener');
      });
    }

    const btnDiagnostics = $('#btnDiagnostics');
    if (btnDiagnostics) {
      btnDiagnostics.addEventListener('click', async () => {
        if (!isServerMode()) {
          showToast(t('diagnosticsOnlyServer'), 'error');
          return;
        }
        try {
          const diagnostics = await fetch('/api/diagnostics', { cache: 'no-store' }).then(r => r.json());
          const blob = new Blob([JSON.stringify(diagnostics, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `qulista_diagnostics_${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          URL.revokeObjectURL(url);
          clientLog('info', 'diagnostics_export_done');
          showToast(t('diagnosticsExported'), 'success');
        } catch (err) {
          clientLog('error', 'diagnostics_export_failed', { message: err.message });
          showToast(t('diagnosticsErrorPrefix') + err.message, 'error');
        }
      });
    }

    // Import data
    const fileInput = $('#importFileInput');
    $('#btnImportData').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (ev) => {
        try {
          const data = JSON.parse(ev.target.result);
          const importedBlocked = Array.isArray(data.blocked) ? data.blocked : null;
          const importedPtlList = Array.isArray(data.ptlList) ? data.ptlList : null;
          const importedRunnerTasks = Array.isArray(data.runnerTasks) ? data.runnerTasks : null;
          const importedAssignment = data.assignment && typeof data.assignment === 'object' ? normalizeAssignmentStateClient(data.assignment) : null;
          const importedQuadrantEvents = Array.isArray(data.quadrant_events) ? data.quadrant_events : null;
          const importedSorterMappings = Array.isArray(data.sorter_mappings) ? data.sorter_mappings : null;

          if (importedQuadrantEvents || importedSorterMappings) {
            if (!isServerMode()) throw new Error('Operational history restore requires the QuLISTA server');
            await restoreOperationalBackup(importedQuadrantEvents || [], importedSorterMappings || []);
          }

          if (importedBlocked) {
            state.blocked = normalizeBlockedEntriesClient(importedBlocked);
            saveJSON(STORAGE.BLOCKED, state.blocked);
            await putServerData(STORAGE.BLOCKED, state.blocked);
          }
          if (data.linkTemplate) { state.linkTemplate = data.linkTemplate; safeSetLocalStorage(STORAGE.LINK_TEMPLATE, state.linkTemplate); }
          if (data.apiTemplate) { state.apiTemplate = data.apiTemplate; safeSetLocalStorage(STORAGE.API_TEMPLATE, state.apiTemplate); }
          if (data.ptlStatusApi) { state.ptlStatusApi = normalizePTLStatusApi(data.ptlStatusApi); safeSetLocalStorage(STORAGE.PTL_STATUS_API, state.ptlStatusApi); }
          if (data.refreshInterval) { state.refreshInterval = data.refreshInterval; safeSetLocalStorage(STORAGE.REFRESH_INTERVAL, state.refreshInterval); }
          if (data.clientSettings) {
            if (data.clientSettings.linkTemplate) state.linkTemplate = data.clientSettings.linkTemplate;
            if (data.clientSettings.apiTemplate) state.apiTemplate = data.clientSettings.apiTemplate;
            if (data.clientSettings.ptlStatusApi) state.ptlStatusApi = normalizePTLStatusApi(data.clientSettings.ptlStatusApi);
            if (data.clientSettings.refreshInterval) state.refreshInterval = data.clientSettings.refreshInterval;
            if (data.clientSettings.ffmCenter) state.ffmCenter = data.clientSettings.ffmCenter;
            safeSetLocalStorage(STORAGE.LINK_TEMPLATE, state.linkTemplate);
            safeSetLocalStorage(STORAGE.API_TEMPLATE, state.apiTemplate);
            safeSetLocalStorage(STORAGE.PTL_STATUS_API, state.ptlStatusApi);
            safeSetLocalStorage(STORAGE.REFRESH_INTERVAL, state.refreshInterval);
            safeSetLocalStorage(STORAGE.FFM_CENTER, state.ffmCenter);
          }
          if (importedPtlList) {
            state.ptlList = importedPtlList;
            saveJSON(STORAGE.PTL_LIST, state.ptlList);
            await putServerData(STORAGE.PTL_LIST, state.ptlList);
          }
          if (importedRunnerTasks) {
            state.runnerTasks = importedRunnerTasks;
            saveJSON(STORAGE.RUNNER_TASKS, state.runnerTasks);
            await putServerData(STORAGE.RUNNER_TASKS, state.runnerTasks);
          }
          if (importedAssignment) {
            state.assignment = importedAssignment;
            safeSetLocalJSON(STORAGE.ASSIGNMENT, state.assignment);
            await putServerData(STORAGE.ASSIGNMENT, state.assignment);
          }
          reconcileBlockedReadinessClient({ persist: true, notify: false });
          renderBlockedTable();
          renderDashboard();
          renderRunnerTasks();
          renderAssignment();
          settingsLinkInput.value = state.linkTemplate;
          const settingsApiTemplate = $('#settingsApiTemplate');
          if (settingsApiTemplate) settingsApiTemplate.value = state.apiTemplate;
          intervalInput.value = state.refreshInterval;
          clientLog('info', 'data_import_done', {
            blocked: importedBlocked ? importedBlocked.length : null,
            ptlList: importedPtlList ? importedPtlList.length : null,
            dashboard: 'ignored_runtime_only',
            assignmentOrders: importedAssignment ? importedAssignment.orders.length : null,
            quadrantEvents: importedQuadrantEvents ? importedQuadrantEvents.length : null,
            sorterMappings: importedSorterMappings ? importedSorterMappings.length : null,
          });
          showToast(t('toastImportedData'), 'success');
        } catch (err) {
          clientLog('error', 'data_import_failed', { message: err.message });
          showToast(t('toastImportError'), 'error');
        }
      };
      reader.readAsText(file);
      fileInput.value = '';
    });

    // Update PTL list info on load
    if (state.ptlList.length > 0) {
      $('#ptlListInfo').textContent = `${t('settingsPtlTitle')}: ${state.ptlList.length} PTL (${state.ptlList[0]} — ${state.ptlList[state.ptlList.length - 1]})`;
    }

    // API Auth settings
    const settingsAuthTokenInput = $('#settingsAuthToken');
    const settingsFFMCenterInput = $('#settingsFFMCenter');
    const settingsApiTemplateInput = $('#settingsApiTemplate');
    if (settingsAuthTokenInput) settingsAuthTokenInput.value = '';
    if (settingsFFMCenterInput) settingsFFMCenterInput.value = state.ffmCenter;
    if (settingsApiTemplateInput) settingsApiTemplateInput.value = state.apiTemplate;
    if (state.authToken && !authBridgeWindow) {
      const info = getAuthTokenInfo(state.authToken);
      if (Number.isFinite(Number(info.exp)) && Number(info.exp) > Date.now() / 1000) {
        const time = new Date(Number(info.exp) * 1000).toLocaleTimeString(state.lang === 'pl' ? 'pl-PL' : 'uk-UA', {
          hour: '2-digit',
          minute: '2-digit',
        });
        setAuthBridgeStatus(t('authBridgeReconnectStatus').replace('{time}', time));
      }
    }

    const btnSaveAPIAuth = $('#btnSaveAPIAuth');
    if (btnSaveAPIAuth) {
      btnSaveAPIAuth.addEventListener('click', () => {
        if (settingsAuthTokenInput) {
          const typedToken = settingsAuthTokenInput.value.trim();
          if (typedToken && !saveAuthToken(typedToken, 'manual')) {
            warnInvalidAuthToken($('#apiTestStatus'));
            return;
          }
        }
        if (settingsFFMCenterInput) {
          state.ffmCenter = settingsFFMCenterInput.value.trim() || 'ZARAPOL';
          safeSetLocalStorage(STORAGE.FFM_CENTER, state.ffmCenter);
        }
        if (settingsApiTemplateInput) {
          state.apiTemplate = settingsApiTemplateInput.value.trim() || DEFAULT_API_TEMPLATE;
          if (!state.apiTemplate.includes('{PTL}')) state.apiTemplate = DEFAULT_API_TEMPLATE;
          safeSetLocalStorage(STORAGE.API_TEMPLATE, state.apiTemplate);
          settingsApiTemplateInput.value = state.apiTemplate;
        }
        const modalFFM = $('#modalFFMCenterInput');
        if (modalFFM) modalFFM.value = state.ffmCenter;

        clientLog('info', 'api_settings_saved', {
          hasAuthToken: Boolean(state.authToken),
          tokenLooksValid: Boolean(normalizeAuthToken(state.authToken)),
          auth: getAuthTokenInfo(state.authToken),
          ffmCenter: state.ffmCenter,
          apiTemplate: state.apiTemplate,
          statusApi: state.ptlStatusApi,
        });
        showToast(t('apiSettingsSaved'), 'success');
      });
    }

    const btnTestAPI = $('#btnTestAPI');
    if (btnTestAPI) {
      btnTestAPI.addEventListener('click', testAPIConnection);
    }

    const btnAutoGetToken = $('#btnAutoGetToken');
    if (btnAutoGetToken) {
      btnAutoGetToken.addEventListener('click', startSisuAuthBridge);
    }

    const btnDisconnectSisu = $('#btnDisconnectSisu');
    if (btnDisconnectSisu) {
      btnDisconnectSisu.addEventListener('click', disconnectSisuAuth);
    }
  }

  // ============================================
  // Dashboard
  // ============================================
  function normalizeDashboardPtl(value) {
    const text = String(value || '').trim().toUpperCase();
    if (!text) return '';
    const match = text.match(/(?:PTL)?0*(\d{1,3})A?/);
    return match ? `PTL${match[1].padStart(3, '0')}A` : text;
  }

  function normalizeDashboardQu(value) {
    return String(value || '').trim().toUpperCase();
  }

  function findBlockedEntryForPTL(ptl, data = null) {
    const normalizedPtl = normalizeDashboardPtl(ptl);
    const normalizedQu = normalizeDashboardQu(data?.qu);
    return state.blocked.find(entry => {
      const entryPtl = normalizeDashboardPtl(entry.ptl);
      const entryQu = normalizeDashboardQu(entry.qu);
      return (normalizedPtl && entryPtl === normalizedPtl)
        || (normalizedQu && entryQu === normalizedQu);
    }) || null;
  }

  function getDashboardOrderQty(data) {
    if (!data || data.status === 'error') return null;
    if (data.total === null || data.total === undefined || data.total === '') return null;
    const total = Number(data.total);
    if (Number.isFinite(total)) return total;
    return null;
  }

  function fillBlockedFormFromDashboard(ptl) {
    const normalizedPtl = normalizeDashboardPtl(ptl);
    const data = state.dashboardData[normalizedPtl] || null;
    if (normalizedPtl) $('#inputPTL').value = normalizedPtl;
    if (data) {
      $('#inputQU').value = data.qu || '';
      const qty = getDashboardOrderQty(data);
      $('#inputQty').value = qty != null ? String(qty) : '';

      if (data.msd) {
        const def = new Date(data.msd);
        if (!isNaN(def.getTime())) {
          $('#inputMSD').value = new Date(def.getTime() - def.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
          return;
        }
      }
    }

    if (!$('#inputMSD').value) {
      const def = new Date(Date.now() + 6 * 3600000);
      $('#inputMSD').value = new Date(def.getTime() - def.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
  }

  function getProgressStatusForPTL(ptl) {
    const progress = dashboardCheckProgress[ptl];
    if (progress?.status === 'checking') return progress.status;

    const data = state.dashboardData[ptl];
    const blockedEntry = findBlockedEntryForPTL(ptl, data);
    if (blockedEntry) return blockedEntry.readyForResort ? 'ok' : 'blocked';
    if (progress) return progress.status;
    if (!data) return 'pending';
    if (data.status === 'error') return 'error';
    if (data.status === 'empty') return 'empty';
    return 'ok';
  }

  function renderDashboardCheckMap() {
    const map = $('#ptlCheckMap');
    if (!map) return;

    if (!state.ptlList.length) {
      map.classList.remove('is-visible');
      map.innerHTML = '';
      return;
    }

    map.classList.add('is-visible');
    const counts = state.ptlList.reduce((acc, ptl) => {
      const status = getProgressStatusForPTL(ptl);
      acc[status] = (acc[status] || 0) + 1;
      return acc;
    }, {});

    const legend = [
      ['pending', t('progressPending')],
      ['checking', t('progressChecking')],
      ['ok', t('progressOk')],
      ['blocked', t('progressBlocked')],
      ['empty', t('progressEmpty')],
      ['error', t('progressError')],
    ];

    map.innerHTML = `
      <div class="ptl-check-map__header">
        <div class="ptl-check-map__title">${t('dashboardProgressTitle')}</div>
        <div class="ptl-check-map__legend">
          ${legend.map(([key, label]) => `
            <span class="ptl-check-map__legend-item">
              <span class="ptl-check-map__dot ptl-check-map__dot--${key}"></span>
              ${label} ${counts[key] || 0}
            </span>
          `).join('')}
        </div>
      </div>
      <div class="ptl-check-map__grid">
        ${state.ptlList.map(ptl => {
          const status = getProgressStatusForPTL(ptl);
          const progress = dashboardCheckProgress[ptl];
          const label = ptl.replace(/^PTL0*/, '').replace(/A$/, '') || ptl;
          const title = progress?.message
            ? `${ptl}: ${progress.message}`
            : `${ptl}: ${t('progress' + status.charAt(0).toUpperCase() + status.slice(1))}`;
          return `<button type="button" class="ptl-check-tile ptl-check-tile--${status}" data-ptl="${ptl}" title="${escapeHtml(title)}">${escapeHtml(label)}</button>`;
        }).join('')}
      </div>
    `;

    map.querySelectorAll('.ptl-check-tile').forEach(tile => {
      tile.addEventListener('click', () => {
        const card = document.querySelector(`.ptl-card[data-ptl="${tile.dataset.ptl}"]`);
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }

  function deriveDashboardLastSuccessAt() {
    const timestamps = Object.values(state.dashboardData || {})
      .filter(item => item && item.status !== 'error' && !item.stale && item.fetchedAt)
      .map(item => new Date(item.fetchedAt).getTime())
      .filter(Number.isFinite);
    if (!timestamps.length) return null;
    return new Date(Math.max(...timestamps)).toISOString();
  }

  function formatDashboardRefreshTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '—';
    return date.toLocaleTimeString(state.lang === 'pl' ? 'pl-PL' : 'uk-UA', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function renderDashboardFreshness() {
    const element = $('#dashboardFreshness');
    if (!element) return;
    if (
      !dashboardRefreshMeta.lastSuccessAt
      && !dashboardRefreshMeta.lastAttemptAt
      && dashboardRefreshMeta.outcome === 'idle'
    ) {
      dashboardRefreshMeta.lastSuccessAt = deriveDashboardLastSuccessAt();
    }

    const staleAfterMs = Math.max(Number(state.refreshInterval || DEFAULT_REFRESH_INTERVAL) * 2 * 60 * 1000, 10 * 60 * 1000);
    const successAge = dashboardRefreshMeta.lastSuccessAt
      ? Date.now() - new Date(dashboardRefreshMeta.lastSuccessAt).getTime()
      : Infinity;
    const stale = ['failed', 'auth', 'partial'].includes(dashboardRefreshMeta.outcome)
      || (dashboardRefreshMeta.lastSuccessAt && successAge > staleAfterMs);
    const parts = [];
    if (dashboardRefreshMeta.lastAttemptAt) {
      parts.push(`${t('dashboardLastAttempt')}: ${formatDashboardRefreshTime(dashboardRefreshMeta.lastAttemptAt)}`);
    }
    if (dashboardRefreshMeta.lastSuccessAt) {
      parts.push(`${t('dashboardLastSuccess')}: ${formatDashboardRefreshTime(dashboardRefreshMeta.lastSuccessAt)}`);
    } else {
      parts.push(t('dashboardNeverUpdated'));
    }
    if (stale) parts.push(`⚠ ${t('dashboardDataStale')}`);

    element.textContent = parts.join(' · ');
    element.classList.toggle('dashboard-freshness--stale', Boolean(stale));
    element.dataset.state = stale ? 'stale' : dashboardRefreshMeta.outcome;
    element.dataset.lastAttempt = dashboardRefreshMeta.lastAttemptAt || '';
    element.dataset.lastSuccess = dashboardRefreshMeta.lastSuccessAt || '';
  }

  function setDashboardRefreshOutcome(outcome, reason = null, { successful = false } = {}) {
    dashboardRefreshMeta.outcome = outcome;
    dashboardRefreshMeta.reason = reason;
    if (successful) dashboardRefreshMeta.lastSuccessAt = new Date().toISOString();
    renderDashboardFreshness();
  }

  function renderDashboard() {
    const grid = $('#ptlGrid');
    const empty = $('#dashboardEmpty');
    const statusLabel = $('#dashboardStatus');

    if (state.ptlList.length === 0) {
      grid.innerHTML = '';
      grid.style.display = 'none';
      empty.style.display = 'flex';
      statusLabel.textContent = t('dashboardWaitingSetup');
      renderDashboardFreshness();
      renderDashboardCheckMap();
      return;
    }

    empty.style.display = 'none';
    grid.style.display = 'grid';

    // Update grid columns
    grid.style.setProperty('--dashboard-columns', state.gridColumns);

    const activeCount = Object.values(state.dashboardData).filter(d => d && d.status === 'active').length;
    statusLabel.textContent = `${state.ptlList.length} PTL · ${activeCount} ${t('dashboardActive')}`;
    renderDashboardFreshness();

    let items = state.ptlList.map(ptl => {
      return { ptl, data: state.dashboardData[ptl] || null };
    });

    const searchStr = ($('#dashboardSearchLogin')?.value || '').toLowerCase().trim();
    if (searchStr) {
      items = items.filter(item => {
        if (!item.data || !item.data.users) return false;
        return item.data.users.some(u => u.toLowerCase().includes(searchStr));
      });
    }

    const sortOpt = $('#dashboardSort')?.value || 'default';
    if (sortOpt === 'msd') {
      items.sort((a, b) => {
        if (!a.data?.msd) return 1;
        if (!b.data?.msd) return -1;
        return new Date(a.data.msd) - new Date(b.data.msd);
      });
    } else if (sortOpt === 'qty') {
      items.sort((a, b) => {
        const qa = a.data?.total || 0;
        const qb = b.data?.total || 0;
        return qb - qa; // Descending
      });
    } else if (sortOpt === 'last_active') {
      items.sort((a, b) => {
        if (!a.data?.lastActivity) return 1;
        if (!b.data?.lastActivity) return -1;
        return new Date(b.data.lastActivity) - new Date(a.data.lastActivity); // Descending (newest first)
      });
    }

    grid.innerHTML = items.map(item => renderPTLCard(item.ptl, item.data)).join('');

    // Attach card click handlers (open action modal)
    grid.querySelectorAll('.ptl-card').forEach(card => {
      card.addEventListener('click', () => {
        const ptl = card.dataset.ptl;
        window.selectedActionPtl = ptl;
        $('#ptlActionTitle').textContent = t('ptlActionTitle').replace('{PTL}', ptl);
        const queueButton = $('#btnActionQueueQu');
        const data = getDashboardPtlData(ptl);
        const status = String(data?.status || '').toLowerCase();
        const fetchedAt = new Date(data?.fetchedAt || '').getTime();
        const queueable = Boolean(data)
          && !data.stale
          && !data.error
          && ['active', 'idle'].includes(status)
          && /^QU[A-Z0-9-]{4,61}$/.test(String(data.qu || '').trim().toUpperCase())
          && Number.isFinite(fetchedAt)
          && Date.now() - fetchedAt >= -2 * 60 * 1000
          && Date.now() - fetchedAt <= PARKING_FRESHNESS_MS;
        if (queueButton) queueButton.disabled = !queueable;
        $('#modalPtlAction').classList.add('open');
      });
      card.style.cursor = 'pointer';
    });
    renderDashboardCheckMap();
  }

  function renderPTLCard(ptlName, data) {
    const blockedEntry = findBlockedEntryForPTL(ptlName, data);
    const blockedClass = blockedEntry ? 'ptl-card--blocked' : '';

    if (!data) {
      // No data yet — show empty card
      return `<div class="ptl-card msd-neutral ${blockedClass}" data-ptl="${ptlName}">
        <div class="ptl-card__header">
        <div style="display:flex; flex-direction:column;">
          <span class="ptl-card__name">${ptlName}</span>
        </div>
        <span class="ptl-card__status ${blockedEntry ? 'ptl-card__status--blocked' : 'ptl-card__status--empty'}">${blockedEntry ? t('statusBlocked') : t('statusWaiting')}</span>
      </div>
        <div class="ptl-card__info">
          <div class="ptl-card__info-item">
            <span class="ptl-card__info-label">QU</span>
            <span class="ptl-card__info-value">—</span>
          </div>
          <div class="ptl-card__info-item">
            <span class="ptl-card__info-label">${t('tableMsd')}</span>
            <span class="ptl-card__info-value">—</span>
          </div>
          <div class="ptl-card__info-item">
            <span class="ptl-card__info-label">${t('historyTableQty')}</span>
            <span class="ptl-card__info-value">—</span>
          </div>
          <div class="ptl-card__info-item">
            <span class="ptl-card__info-label">${t('lastMove')}</span>
            <span class="ptl-card__info-value">—</span>
          </div>
          <div class="ptl-card__info-item ptl-card__info-item--wide">
            <span class="ptl-card__info-label">POZ</span>
            <span class="ptl-card__info-value">—</span>
          </div>
        </div>
      </div>`;
    }

    const isError = data.status === 'error';
    const isStale = Boolean(data.stale && data.lastError);

    // Determine MSD class
    const msdHours = isError ? null : hoursUntilMSD(data.msd);
    const msdClass = isError ? 'msd-neutral' : getMSDClass(msdHours);

    // Determine inactivity class
    const minsSinceActivity = minutesSince(data.lastActivity);
    let inactivityClass = '';
    if (data.status === 'active') {
      if (minsSinceActivity > 30) inactivityClass = 'inactivity-critical';
      else if (minsSinceActivity > 5) inactivityClass = 'inactivity-warning';
    }

    // Status badge
    let statusClass, statusText;
    if (blockedEntry) {
      statusClass = 'ptl-card__status--blocked';
      statusText = t('statusBlocked');
    } else if (data.status === 'active') {
      statusClass = 'ptl-card__status--active';
      statusText = t('statusSorting') + (isStale ? '*' : '');
    } else if (isError) {
      statusClass = 'ptl-card__status--error';
      statusText = 'ERR';
    } else if (data.status === 'empty') {
      statusClass = 'ptl-card__status--empty';
      statusText = t('statusEmpty') + (isStale ? '*' : '');
    } else {
      statusClass = 'ptl-card__status--idle';
      statusText = t('statusStop') + (isStale ? '*' : '');
    }

    const lastActivityStr = data.status !== 'empty' && data.lastActivity
      ? formatDateTime(data.lastActivity) + ` (${Math.round(minsSinceActivity)} ${t('minutesShort')})` 
      : '—';
    const detailsText = isError
      ? formatShortErrorMessage(data.error || 'API error')
      : isStale
        ? `${t('staleData')}: ${formatShortErrorMessage(data.lastError)}`
      : lastActivityStr;
    const usersText = data.users && data.users.length ? data.users.join(', ') : '—';
    const orderQty = getDashboardOrderQty(data);
    const qtyText = orderQty != null ? String(orderQty) : '—';
    const quText = isError ? '—' : (data.qu || '—');
    const msdText = isError ? '—' : formatDateTime(data.msd);
    const qtyDisplayText = isError ? '—' : qtyText;
    const usersDisplayText = isError ? '—' : usersText;

    const errorClass = isError && !blockedEntry ? 'ptl-card--error' : '';

    return `<div class="ptl-card ${msdClass} ${inactivityClass} ${blockedClass} ${errorClass}" data-ptl="${ptlName}">
      <div class="ptl-card__header">
        <div style="display:flex; flex-direction:column;">
          <span class="ptl-card__name">${ptlName}</span>
          ${!isError && data.qu ? `<span class="ptl-card__qu">${escapeHtml(data.qu)}</span>` : ''}
        </div>
        <span class="ptl-card__status ${statusClass}">${statusText}</span>
      </div>
      <div class="ptl-card__info">
        <div class="ptl-card__info-item">
          <span class="ptl-card__info-label">QU</span>
          <span class="ptl-card__info-value font-mono">${escapeHtml(quText)}</span>
        </div>
        <div class="ptl-card__info-item">
          <span class="ptl-card__info-label">${t('tableMsd')}</span>
          <span class="ptl-card__info-value">${escapeHtml(msdText)}</span>
        </div>
        <div class="ptl-card__info-item">
          <span class="ptl-card__info-label">${t('historyTableQty')}</span>
          <span class="ptl-card__info-value">${escapeHtml(qtyDisplayText)}</span>
        </div>
        <div class="ptl-card__info-item">
          <span class="ptl-card__info-label">${t('lastMove')}</span>
          <span class="ptl-card__info-value last-activity">${escapeHtml(detailsText)}</span>
        </div>
        <div class="ptl-card__info-item ptl-card__info-item--wide">
          <span class="ptl-card__info-label">POZ</span>
          <span class="ptl-card__info-value font-mono">${escapeHtml(usersDisplayText)}</span>
        </div>
      </div>
    </div>`;
  }

  // ============================================
  // Runner Tasks — ready PTL for NPK-2
  // ============================================
  function getRunnerTaskTimestamp(task) {
    return task.becameEmptyAt || task.detectedAt || task.createdAt || task.timestamp || '';
  }

  function getRunnerTaskSearchText(task) {
    return [
      task.ptl,
      task.qu,
      task.msd,
      task.parkingCode,
      task.status,
      task.completedBy,
      task.issueBy,
      task.issueReason,
      ...(Array.isArray(task.users) ? task.users : []),
    ].filter(Boolean).join(' ').toUpperCase();
  }

  function formatShortDuration(startIso, endIso) {
    if (!startIso || !endIso) return '—';
    const minutes = Math.max(0, Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 60000));
    if (!Number.isFinite(minutes)) return '—';
    if (minutes < 60) return `${minutes} ${t('hoursMin')}`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours}${t('hoursHr')} ${rest}${t('hoursMin')}` : `${hours} ${t('hoursHr')}`;
  }

  function sortRunnerTasks(tasks) {
    const rank = task => {
      const status = task.status || 'open';
      if (status === 'open') return 0;
      if (status === 'issue') return 1;
      return 2;
    };
    return [...tasks].sort((a, b) => {
      const aRank = rank(a);
      const bRank = rank(b);
      if (aRank !== bRank) return aRank - bRank;
      if (aRank < 2) {
        const aMsd = a.msd ? new Date(a.msd).getTime() : Infinity;
        const bMsd = b.msd ? new Date(b.msd).getTime() : Infinity;
        if (aMsd !== bMsd) return aMsd - bMsd;
        return String(getRunnerTaskTimestamp(a)).localeCompare(String(getRunnerTaskTimestamp(b)));
      }
      return String(getRunnerTaskTimestamp(b)).localeCompare(String(getRunnerTaskTimestamp(a)));
    });
  }

  function getRunnerStats(tasks) {
    return {
      open: tasks.filter(task => (task.status || 'open') === 'open').length,
      issue: tasks.filter(task => task.status === 'issue').length,
    };
  }

  function runnerTaskMatchesFilter(task, filter, search) {
    const status = task.status || 'open';
    if (filter !== 'all' && status !== filter) return false;
    if (!search) return true;
    return getRunnerTaskSearchText(task).includes(search.toUpperCase());
  }

  function renderRunnerTasks() {
    const list = $('#runnerTaskList');
    const empty = $('#runnerEmpty');
    const subtitle = $('#runnerStatus');
    if (!list) return;

    const filter = $('#runnerStatusFilter')?.value || 'open';
    const search = ($('#runnerSearch')?.value || '').trim();
    const filtered = sortRunnerTasks(state.runnerTasks.filter(task => runnerTaskMatchesFilter(task, filter, search)));
    const stats = getRunnerStats(state.runnerTasks);

    if (subtitle) {
      subtitle.textContent = `${stats.open} ${t('runnerOpenCount')} · ${stats.issue} ${t('runnerIssueCount')}`;
    }

    if (!filtered.length) {
      list.innerHTML = '';
      if (empty) empty.style.display = 'flex';
      return;
    }

    if (empty) empty.style.display = 'none';
    list.innerHTML = filtered.map(task => renderRunnerTaskCard(task)).join('');

    list.querySelectorAll('.btn-runner-complete').forEach(btn => {
      btn.addEventListener('click', () => completeRunnerTask(btn.dataset.id, btn));
    });
    list.querySelectorAll('.btn-runner-issue').forEach(btn => {
      btn.addEventListener('click', () => markRunnerTaskIssue(btn.dataset.id, btn));
    });
    list.querySelectorAll('.btn-runner-reopen').forEach(btn => {
      btn.addEventListener('click', () => reopenRunnerTask(btn.dataset.id));
    });
  }

  function renderRunnerTaskCard(task) {
    const isCompleted = task.status === 'completed';
    const isIssue = task.status === 'issue';
    const h = hoursUntilMSD(task.msd);
    const msdClass = getMSDClass(h);
    const users = task.users && task.users.length ? task.users.join(', ') : '—';
    const qty = task.sortedContainers != null || task.totalContainers != null
      ? `${task.sorted ?? '—'} / ${task.total ?? '—'} (${task.sortedContainers ?? '—'}/${task.totalContainers ?? '—'} ${t('containersShort')})`
      : `${task.sorted ?? '—'} / ${task.total ?? '—'}`;
    const finishedAt = task.completedAt || task.becameEmptyAt || task.detectedAt || task.createdAt;
    const sortingDuration = formatShortDuration(task.sortingStartedAt, task.becameEmptyAt || task.detectedAt);
    const url = buildURL(task.ptl || '');
    const statusText = isCompleted ? t('runnerDone') : isIssue ? t('runnerIssue') : t('runnerReady');
    const actionButton = isCompleted
      ? `<button class="btn btn--ghost btn--sm btn-runner-reopen" data-id="${escapeHtml(task.id)}">${t('runnerReopen')}</button>`
      : isIssue
        ? `<button class="btn btn--primary btn--sm btn-runner-complete" data-id="${escapeHtml(task.id)}">${t('runnerDone')}</button>
           <button class="btn btn--ghost btn--sm btn-runner-reopen" data-id="${escapeHtml(task.id)}">${t('runnerReopen')}</button>`
        : `<button class="btn btn--primary btn--sm btn-runner-complete" data-id="${escapeHtml(task.id)}">${t('runnerDone')}</button>
           <button class="btn btn--secondary btn--sm btn-runner-issue" data-id="${escapeHtml(task.id)}">${t('runnerIssueAction')}</button>`;

    return `<article class="runner-card ${msdClass} ${isCompleted ? 'runner-card--completed' : ''} ${isIssue ? 'runner-card--issue' : ''}">
      <div class="runner-card__main">
        <div class="runner-card__header">
          <div>
            <div class="runner-card__ptl">${escapeHtml(task.ptl || '—')}</div>
            <div class="runner-card__qu">${escapeHtml(task.qu || '—')}</div>
          </div>
          <span class="runner-card__status">${statusText}</span>
        </div>
        <div class="runner-card__meta">
          <div><span>MSD</span><strong>${task.msd ? formatDateTime(task.msd) : '—'}</strong></div>
          <div><span>${t('historyTableQty')}</span><strong>${escapeHtml(qty)}</strong></div>
          <div><span>${t('runnerSortedBy')}</span><strong>${escapeHtml(users)}</strong></div>
          <div><span>${t('runnerStarted')}</span><strong>${task.sortingStartedAt ? formatDateTime(task.sortingStartedAt) : '—'}</strong></div>
          <div><span>${t('runnerFinished')}</span><strong>${finishedAt ? formatDateTime(finishedAt) : '—'}</strong></div>
          <div><span>${t('historyTableDuration')}</span><strong>${escapeHtml(sortingDuration)}</strong></div>
        </div>
        ${isCompleted ? `<div class="runner-card__completed">${task.completedBy ? `${t('runnerCompletedBy')}: ${escapeHtml(task.completedBy)} · ` : ''}${formatDateTime(task.completedAt)}</div>` : ''}
        ${isIssue ? `<div class="runner-card__issue">${task.issueBy ? `${t('runnerIssueBy')}: ${escapeHtml(task.issueBy)} · ` : ''}${formatDateTime(task.issueAt)}${task.issueReason ? ` · ${t('runnerIssueReason')}: ${escapeHtml(task.issueReason)}` : ''}</div>` : ''}
      </div>
      <div class="runner-card__actions">
        <div class="runner-card__route">${t('runnerRoute')}</div>
        <a href="${escapeHtml(url)}" target="_blank" rel="noopener" class="btn btn--link btn--sm">SISU</a>
        ${actionButton}
      </div>
    </article>`;
  }

  async function loadRunnerTasks() {
    if (isServerMode()) {
      try {
        const tasks = await fetch('/api/runner-tasks?limit=2000', { cache: 'no-store' }).then(r => r.json());
        if (Array.isArray(tasks)) {
          state.runnerTasks = filterPendingRunnerCompletions(tasks);
          if (!isServerMode()) safeSetLocalJSON(STORAGE.RUNNER_TASKS, tasks);
        }
      } catch (err) {
        clientLog('error', 'runner_tasks_load_failed', { message: err.message });
      }
    } else {
      state.runnerTasks = loadJSON(STORAGE.RUNNER_TASKS, state.runnerTasks);
    }
    renderRunnerTasks();
  }

  async function fetchJSONOrThrow(url, options) {
    const response = await fetch(url, options);
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok || payload?.ok === false) {
      const error = new Error(payload?.error || `HTTP ${response.status}`);
      error.httpStatus = response.status;
      throw error;
    }
    return payload;
  }

  function chunkBackupRecords(records, maxChars = 2_000_000, maxItems = 500) {
    const chunks = [];
    let chunk = [];
    let size = 0;
    for (const record of Array.isArray(records) ? records : []) {
      const recordSize = JSON.stringify(record).length + 1;
      if (chunk.length && (chunk.length >= maxItems || size + recordSize > maxChars)) {
        chunks.push(chunk);
        chunk = [];
        size = 0;
      }
      chunk.push(record);
      size += recordSize;
    }
    if (chunk.length) chunks.push(chunk);
    return chunks;
  }

  async function restoreOperationalBackup(quadrantEvents, sorterMappings) {
    for (const mappings of chunkBackupRecords(sorterMappings, 1_000_000, 1000)) {
      await fetchJSONOrThrow('/api/operational-backup/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quadrant_events: [], sorter_mappings: mappings }),
      });
    }
    for (const events of chunkBackupRecords(quadrantEvents)) {
      await fetchJSONOrThrow('/api/operational-backup/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quadrant_events: events, sorter_mappings: [] }),
      });
    }
  }

  async function completeRunnerTask(id, button = null) {
    const taskIndex = state.runnerTasks.findIndex(item => item.id === id);
    const task = taskIndex >= 0 ? state.runnerTasks[taskIndex] : null;
    if (!task) return;
    if (task.status === 'completed') return;
    const previousTask = { ...task };
    const payload = {
      completedAt: new Date().toISOString(),
    };
    const completedTask = { ...task, status: 'completed', ...payload, completedBy: null };
    delete completedTask.completedNote;
    delete completedTask.issueAt;
    delete completedTask.issueBy;
    delete completedTask.issueReason;

    if (button) button.disabled = true;
    pendingRunnerCompletionIds.add(id);
    state.runnerTasks.splice(taskIndex, 1);
    renderRunnerTasks();

    if (isServerMode()) {
      try {
        const result = await fetchJSONOrThrow(`/api/runner-tasks/${encodeURIComponent(id)}/complete`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!result?.removed && result?.task) {
          upsertRunnerTaskLocal(result.task, false);
        } else {
          state.runnerTasks = state.runnerTasks.filter(item => item.id !== id);
          renderRunnerTasks();
        }
        pendingRunnerCompletionIds.delete(id);
      } catch (err) {
        pendingRunnerCompletionIds.delete(id);
        if (!state.runnerTasks.some(item => item.id === id)) {
          state.runnerTasks.splice(Math.min(taskIndex, state.runnerTasks.length), 0, previousTask);
        }
        renderRunnerTasks();
        clientLog('error', 'runner_task_complete_failed', { id, message: err.message });
        showToast(err.message, 'error');
        return;
      }
    } else {
      pendingRunnerCompletionIds.delete(id);
      logLocalSessionHistory(completedTask, 'runner_completed');
      safeSetLocalJSON(STORAGE.RUNNER_TASKS, state.runnerTasks);
    }

    clientLog('info', 'runner_task_completed_client', { id, ptl: completedTask.ptl, qu: completedTask.qu });
    showToast(`${t('runnerTaskDoneToast')}: ${completedTask.ptl}`, 'success');
  }

  async function markRunnerTaskIssue(id, button = null) {
    const task = state.runnerTasks.find(item => item.id === id);
    if (!task || task.status === 'completed') return;
    const issueReason = (window.prompt(t('runnerIssuePrompt')) || '').trim();
    const payload = {
      issueAt: new Date().toISOString(),
      issueReason: issueReason || null,
    };

    if (button) button.disabled = true;
    if (isServerMode()) {
      try {
        const result = await fetchJSONOrThrow(`/api/runner-tasks/${encodeURIComponent(id)}/issue`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (result?.task) {
          upsertRunnerTaskLocal(result.task, false);
        } else {
          await loadRunnerTasks();
        }
      } catch (err) {
        if (button) button.disabled = false;
        clientLog('error', 'runner_task_issue_failed', { id, message: err.message });
        showToast(err.message, 'error');
        return;
      }
    } else {
      Object.assign(task, { status: 'issue', ...payload });
      if (!isServerMode()) safeSetLocalJSON(STORAGE.RUNNER_TASKS, state.runnerTasks);
      logLocalSessionHistory(task, 'runner_issue');
      renderRunnerTasks();
    }

    clientLog('warn', 'runner_task_issue_client', {
      id,
      ptl: task.ptl,
      qu: task.qu,
      issueReason: issueReason || null,
    });
    showToast(`${t('runnerTaskIssueToast')}: ${task.ptl}`, 'info');
  }

  async function reopenRunnerTask(id) {
    const task = state.runnerTasks.find(item => item.id === id);
    if (!task) return;
    const reopenedAt = new Date().toISOString();

    if (isServerMode()) {
      try {
        const result = await fetchJSONOrThrow(`/api/runner-tasks/${encodeURIComponent(id)}/reopen`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reopenedAt }),
        });
        if (result?.task) {
          upsertRunnerTaskLocal(result.task, false);
        } else {
          await loadRunnerTasks();
        }
      } catch (err) {
        clientLog('error', 'runner_task_reopen_failed', { id, message: err.message });
        showToast(err.message, 'error');
        return;
      }
    } else {
      task.status = 'open';
      task.reopenedAt = reopenedAt;
      task.reopenedBy = null;
      delete task.completedAt;
      delete task.completedBy;
      delete task.issueAt;
      delete task.issueBy;
      delete task.issueReason;
      if (!isServerMode()) safeSetLocalJSON(STORAGE.RUNNER_TASKS, state.runnerTasks);
      renderRunnerTasks();
    }

    clientLog('warn', 'runner_task_reopened_client', { id, ptl: task.ptl, qu: task.qu });
    showToast(`${t('runnerTaskReopenToast')}: ${task.ptl}`, 'info');
  }

  function initRunnerTab() {
    const filter = $('#runnerStatusFilter');
    if (!filter) return;
    const search = $('#runnerSearch');
    const refreshBtn = $('#btnRefreshRunner');

    filter.addEventListener('change', renderRunnerTasks);
    search?.addEventListener('input', renderRunnerTasks);
    refreshBtn?.addEventListener('click', () => {
      clientLog('info', 'runner_tasks_refresh_clicked');
      loadRunnerTasks();
    });

    const runnerTabBtn = document.querySelector('[data-tab="runner"]');
    runnerTabBtn?.addEventListener('click', () => {
      setTimeout(loadRunnerTasks, 50);
    });
  }

  // ============================================
  // Assignment Test Tab
  // ============================================
  function emptyAssignmentState() {
    return {
      sorters: [],
      orders: [],
      events: [],
      settings: { defaultReturnMinutes: 10, maxReturnMinutes: 25 },
    };
  }

  function normalizeAssignmentNumber(value) {
    if (value == null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function normalizeAssignmentStateClient(data) {
    const fallback = emptyAssignmentState();
    const input = data && typeof data === 'object' ? data : fallback;
    return {
      sorters: Array.isArray(input.sorters) ? input.sorters.map(sorter => ({
        ...sorter,
        refId: normalizeAssignmentRefId(sorter.rfid || sorter.refId),
        rfid: normalizeAssignmentRefId(sorter.rfid || sorter.refId),
        prz: normalizePozLogin(sorter.poz || sorter.prz || ''),
        poz: normalizePozLogin(sorter.poz || sorter.prz || ''),
      })).filter(sorter => sorter.refId && sorter.prz) : [],
      orders: normalizeAssignmentQueueClient(Array.isArray(input.orders) ? input.orders.map(order => {
        const status = String(order.status || 'ready').trim().toLowerCase();
        const pc = normalizeAssignmentSourceLocation(order.pc || order.pk || order.sourceLocation || '');
        const sourceCenterCode = String(order.sourceCenterCode || '').trim().toUpperCase();
        return {
          ...order,
          id: String(order.id || generateId()),
          ptl: String(order.ptl || '').trim().toUpperCase(),
          pc,
          homePtl: '',
          recommendedPtl: '',
          actualPtl: String(order.actualPtl || '').trim().toUpperCase(),
          locationStage: String(order.locationStage || '').trim().toLowerCase(),
          status,
          priority: Number(order.priority || 0),
          qty: normalizeAssignmentNumber(order.qty),
          containersReady: normalizeAssignmentNumber(order.containersReady),
          containersTotal: normalizeAssignmentNumber(order.containersTotal),
          parkedContainers: Array.isArray(order.parkedContainers) ? order.parkedContainers.map(String) : [],
          containersInTransit: Number.isFinite(Number(order.containersInTransit)) ? Number(order.containersInTransit) : 0,
          containersInTransitIds: Array.isArray(order.containersInTransitIds) ? order.containersInTransitIds.map(String) : [],
          containersInTransitEntries: Array.isArray(order.containersInTransitEntries)
            ? order.containersInTransitEntries.map(item => ({
              id: String(item?.id || '').trim().toUpperCase(),
              pickedAtDateTime: item?.pickedAtDateTime || null,
            })).filter(item => item.id)
            : [],
          containersInWay: Number.isFinite(Number(order.containersInWay)) ? Number(order.containersInWay) : 0,
          containersInWayIds: Array.isArray(order.containersInWayIds) ? order.containersInWayIds.map(String) : [],
          pickedItems: normalizeAssignmentNumber(order.pickedItems),
          totalSku: normalizeAssignmentNumber(order.totalSku ?? order.qty),
          readyForQueue: order.sourceActive === false ? false : Boolean(order.readyForQueue),
          sourceActive: order.sourceActive !== false,
          sourceObservedAt: order.sourceObservedAt || order.observedAt || null,
          sourceSnapshotId: String(order.sourceSnapshotId || ''),
          sourceStateHash: String(order.sourceStateHash || ''),
          sourceCenterCode,
          sourceBrandName: String(order.sourceBrandName || '').trim().toUpperCase(),
          liveCandidatePresent: order.liveCandidatePresent == null ? null : Boolean(order.liveCandidatePresent),
          lastCandidateSyncAt: order.lastCandidateSyncAt || null,
          assignedToPrz: normalizePozLogin(order.assignedToPrz || ''),
          handoffPtl: normalizePtlName(order.handoffPtl || ''),
          handoffBaselineUsers: Array.isArray(order.handoffBaselineUsers)
            ? order.handoffBaselineUsers.map(value => String(value || '').trim().toUpperCase()).filter(Boolean)
            : [],
          queuePosition: status === 'queued' && Number.isFinite(Number(order.queuePosition)) ? Number(order.queuePosition) : null,
        };
      }) : []),
      events: Array.isArray(input.events) ? input.events : [],
      settings: { ...fallback.settings, ...(input.settings || {}) },
      updatedAt: input.updatedAt || null,
    };
  }

  function normalizeAssignmentQueueClient(orders) {
    const queued = orders
      .filter(order => order.status === 'queued' && !order.completedAt)
      .sort((a, b) => (Number(a.queuePosition) || Number.MAX_SAFE_INTEGER) - (Number(b.queuePosition) || Number.MAX_SAFE_INTEGER)
        || String(a.queuedAt || '').localeCompare(String(b.queuedAt || '')));
    queued.forEach((order, index) => { order.queuePosition = index + 1; });
    return orders;
  }

  function saveAssignmentLocal() {
    state.assignment = normalizeAssignmentStateClient(state.assignment);
    if (!isServerMode()) safeSetLocalJSON(STORAGE.ASSIGNMENT, state.assignment);
  }

  function normalizeAssignmentRefId(value) {
    const normalized = String(value || '').trim().replace(/\s+/g, '');
    return /^\d{4,32}$/.test(normalized) ? normalized : '';
  }

  function normalizePozLogin(value) {
    const compact = String(value || '').trim().toUpperCase().replace(/\s+/g, '');
    const normalized = /^\d{4}$/.test(compact) ? `POZ${compact}` : compact;
    return /^POZ\d{4}$/.test(normalized) ? normalized : '';
  }

  function setAssignmentFieldInvalid(field, invalid) {
    if (!field) return;
    if (invalid) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  }

  function normalizeAssignmentSourceLocation(value) {
    const text = String(value || '').trim().toUpperCase();
    const match = text.match(/(?:PK|PC|ПК)?\s*0*(\d{1,3})A?\b/);
    if (!match) return '';
    return `PK${match[1].padStart(3, '0')}`;
  }

  function ptlNumberFromName(value) {
    const match = String(value || '').trim().toUpperCase().match(/PTL0*(\d{1,3})A?/);
    return match ? Number(match[1]) : null;
  }

  function normalizePtlName(value) {
    const n = ptlNumberFromName(value);
    return Number.isFinite(n) ? `PTL${String(n).padStart(3, '0')}A` : String(value || '').trim().toUpperCase();
  }

  function getDashboardPtlData(ptl) {
    const normalized = normalizePtlName(ptl);
    if (!normalized) return null;
    const dashboard = state.dashboardData || {};
    if (dashboard[normalized]) return dashboard[normalized];
    const match = Object.entries(dashboard).find(([key]) => normalizePtlName(key) === normalized);
    return match ? match[1] : null;
  }

  function assignmentStatusLabel(status) {
    const key = {
      ready: 'assignmentReady',
      parked: 'assignmentParked',
      picked: 'assignmentPicked',
      waiting: 'statusWaiting',
      in_transit: 'assignmentTransit',
      moving: 'assignmentTransit',
      picking: 'assignmentPicking',
      queued: 'assignmentQueued',
      assigned: 'assignmentAssigned',
      completed: 'assignmentCompleted',
    }[String(status || '').toLowerCase()];
    return key ? t(key) : String(status || '—');
  }

  function assignmentOrderDueValue(order) {
    if (!order?.msd) return Number.MAX_SAFE_INTEGER;
    const value = new Date(order.msd).getTime();
    return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
  }

  function isAssignmentOrderAvailableClient(order) {
    const status = String(order?.status || '').toLowerCase();
    return status === 'queued'
      && !order.assignedToRefId
      && !order.assignedToPrz
      && !order.completedAt;
  }

  function sortAssignmentOrdersClient(orders) {
    return [...orders].sort((a, b) => {
      if (a.status === 'queued' && b.status === 'queued') {
        const queuePosition = (Number(a.queuePosition) || Number.MAX_SAFE_INTEGER)
          - (Number(b.queuePosition) || Number.MAX_SAFE_INTEGER);
        if (queuePosition !== 0) return queuePosition;
      }
      const aAvailable = isAssignmentOrderAvailableClient(a) ? 0 : 1;
      const bAvailable = isAssignmentOrderAvailableClient(b) ? 0 : 1;
      if (aAvailable !== bAvailable) return aAvailable - bAvailable;

      const due = assignmentOrderDueValue(a) - assignmentOrderDueValue(b);
      if (due !== 0) return due;

      const priority = (Number(b.priority) || 0) - (Number(a.priority) || 0);
      if (priority !== 0) return priority;

      const ready = (Number(b.containersReady) || 0) - (Number(a.containersReady) || 0);
      if (ready !== 0) return ready;

      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
  }

  function estimateAssignmentMinutesClient(order) {
    const total = Number(order?.containersTotal || 0);
    const ready = Number(order?.containersReady || 0);
    const qty = Number(order?.qty || 0);
    const remainingContainers = Math.max(total - ready, 0);
    const byContainers = remainingContainers > 0 ? remainingContainers * 4 : 6;
    const byQty = qty > 0 ? Math.ceil(qty / 80) : 0;
    const statusPenalty = ['waiting', 'in_transit', 'picking'].includes(String(order?.status || '').toLowerCase()) ? 8 : 0;
    return Math.max(5, Math.min(35, byContainers + byQty + statusPenalty));
  }

  function getAssignmentReturnMinutesClient() {
    const assignment = normalizeAssignmentStateClient(state.assignment);
    const waitingOrders = assignment.orders.filter(order =>
      ['waiting', 'in_transit', 'picking'].includes(String(order.status || '').toLowerCase()) && !order.completedAt
    );
    const activeOrders = assignment.orders.filter(order => order.status === 'assigned' && !order.completedAt);
    if (waitingOrders.length) {
      const shortest = Math.min(...waitingOrders.map(estimateAssignmentMinutesClient));
      return Math.max(5, Math.min(25, shortest));
    }
    if (activeOrders.length) {
      const shortest = Math.min(...activeOrders.map(estimateAssignmentMinutesClient));
      return Math.max(5, Math.min(20, Math.ceil(shortest / 2)));
    }
    return Number(assignment.settings.defaultReturnMinutes || 10);
  }

  function formatAssignmentSubtitle(assignment) {
    const operationalCount = assignment.orders.filter(order => !order.completedAt).length;
    return t('assignmentSubtitle').replace('{orders}', operationalCount);
  }

  function findDashboardMatchByQu(qu) {
    const normalizedQu = String(qu || '').trim().toUpperCase();
    if (!normalizedQu) return null;
    for (const [ptl, data] of Object.entries(state.dashboardData || {})) {
      if (!data || String(data.qu || '').trim().toUpperCase() !== normalizedQu) continue;
      if (['empty', 'error'].includes(String(data.status || '').toLowerCase())) continue;
      if (data.stale || data.error) continue;
      if (String(data.sourceCenterCode || '').trim().toUpperCase() !== String(state.ffmCenter || '').trim().toUpperCase()) continue;
      const fetchedAt = new Date(data.fetchedAt || '').getTime();
      if (!Number.isFinite(fetchedAt) || Date.now() - fetchedAt > PARKING_FRESHNESS_MS) continue;
      return { ptl, data };
    }
    return null;
  }

  function normalizeParkingStateClient(data) {
    const input = data && typeof data === 'object' ? data : {};
    const current = normalizeAssignmentStateClient({
      orders: Array.isArray(input.current) ? input.current : [],
    }).orders.map(order => ({
      ...order,
      id: `candidate:${order.sourceKey || order.id}`,
      isParkingCandidate: true,
    }));
    return {
      current,
      events: Array.isArray(input.events) ? input.events : [],
      snapshots: Array.isArray(input.snapshots) ? input.snapshots : [],
      latestLiveSnapshot: input.latestLiveSnapshot || null,
      stats: input.stats && typeof input.stats === 'object' ? input.stats : {},
    };
  }

  function isParkingSnapshotFresh(candidate = null) {
    const snapshot = state.parking?.latestLiveSnapshot;
    const observedAt = snapshot?.observedAt;
    const timestamp = observedAt ? new Date(observedAt).getTime() : NaN;
    const configuredCenter = String(state.ffmCenter || '').trim().toUpperCase();
    const snapshotCenter = String(snapshot?.filter?.ffmCenterCode || '').trim().toUpperCase();
    const candidateCenter = String(candidate?.sourceCenterCode || snapshotCenter).trim().toUpperCase();
    return Boolean(configuredCenter)
      && snapshotCenter === configuredCenter
      && candidateCenter === configuredCenter
      && Number.isFinite(timestamp)
      && Date.now() - timestamp <= PARKING_FRESHNESS_MS;
  }

  function parkingPickedPercent(order) {
    const total = Number(order?.totalSku ?? order?.qty ?? 0);
    const picked = Number(order?.pickedItems ?? 0);
    if (!(total > 0)) return 0;
    return Math.max(0, Math.min(100, picked / total * 100));
  }

  function parkingCandidateStage(order) {
    const totalContainers = Number(order?.containersTotal || 0);
    const readyContainers = Number(order?.containersReady || 0);
    const parkedCount = Array.isArray(order?.parkedContainers) ? order.parkedContainers.length : 0;
    const allContainersParked = totalContainers > 0
      && readyContainers === totalContainers
      && parkedCount === readyContainers
      && Number(order?.containersInTransit || 0) === 0
      && Number(order?.containersInWay || 0) === 0;
    if (allContainersParked) return 'parked';
    const totalItems = Number(order?.totalSku ?? order?.qty ?? 0);
    const pickedItems = Number(order?.pickedItems ?? 0);
    if (totalItems > 0 && pickedItems >= totalItems) return 'picked';
    return 'picking';
  }

  function sortParkingCandidates(orders, stage) {
    return [...orders].sort((a, b) => {
      const due = assignmentOrderDueValue(a) - assignmentOrderDueValue(b);
      if (due !== 0) return due;
      if (stage === 'picking') {
        const progress = parkingPickedPercent(b) - parkingPickedPercent(a);
        if (progress !== 0) return progress;
      }
      return String(a.qu || a.sourceKey || '').localeCompare(String(b.qu || b.sourceKey || ''));
    });
  }

  function getVisibleParkingCandidates(assignment) {
    const materialized = new Set((assignment.orders || [])
      .filter(order => order.sourceKey && ['queued', 'assigned', 'completed'].includes(order.status))
      .map(order => order.sourceKey));
    return (state.parking?.current || [])
      .filter(order => order.sourceActive !== false && order.sourceKey && !materialized.has(order.sourceKey))
      .map(order => ({
        ...order,
        candidateStage: parkingCandidateStage(order),
        pickedPercent: parkingPickedPercent(order),
      }));
  }

  function isLegacyFskSuperseded(order) {
    if (order?.source !== 'fsk' || !order.sourceKey) return false;
    return (state.parking?.current || []).some(candidate => candidate.sourceKey === order.sourceKey);
  }

  function renderAssignmentFreshness() {
    const element = $('#assignmentFreshness');
    if (!element) return;
    const snapshot = state.parking?.latestLiveSnapshot;
    if (!snapshot?.observedAt) {
      element.textContent = t('assignmentParkingNever');
      element.dataset.state = 'idle';
      return;
    }
    const fresh = isParkingSnapshotFresh();
    element.textContent = `${fresh ? t('assignmentParkingFresh') : `⚠ ${t('assignmentParkingStale')}`} · ${formatDateTime(snapshot.observedAt)} · ${snapshot.recordCount ?? state.parking.current.length} PK`;
    element.dataset.state = fresh ? 'fresh' : 'stale';
  }

  function renderAssignmentFlow(assignment, candidates) {
    const flow = $('#assignmentFlow');
    if (!flow) return;
    const activeOrders = assignment.orders.filter(order => order.status === 'assigned' && !order.completedAt);
    const stages = [
      ['parked', t('assignmentFlowParked'), candidates.filter(order => order.candidateStage === 'parked').length],
      ['picked', t('assignmentFlowPicked'), candidates.filter(order => order.candidateStage === 'picked').length],
      ['picking', t('assignmentFlowPicking'), candidates.filter(order => order.candidateStage === 'picking').length],
      ['queued', t('assignmentFlowQueued'), assignment.orders.filter(order => order.status === 'queued' && !order.completedAt).length],
      ['issued', t('assignmentFlowIssued'), activeOrders.length],
      ['sorted', t('assignmentFlowSorted'), assignment.orders.filter(order => order.completedAt).length],
    ];
    flow.innerHTML = stages.map(([stage, label, count], index) => `
      <li class="assignment-flow__step assignment-flow__step--${stage}">
        <span>${escapeHtml(label)}</span><strong>${count}</strong>
        ${index < stages.length - 1 ? '<i aria-hidden="true">→</i>' : ''}
      </li>
    `).join('');
  }

  function getAssignmentLocationInfo(order) {
    const dashboardMatch = findDashboardMatchByQu(order?.qu);
    const rawSourceLocation = order?.pc || order?.pk || (
      order?.location && !String(order.location).toUpperCase().startsWith('PTL') ? String(order.location).toUpperCase() : ''
    );
    const sourceLocation = normalizeAssignmentSourceLocation(rawSourceLocation);
    const assignedPtl = normalizePtlName(order?.actualPtl || order?.ptl || '');
    const matchedPtl = normalizePtlName(dashboardMatch?.ptl || '');
    const actualPtl = matchedPtl && (!assignedPtl || matchedPtl === assignedPtl) ? matchedPtl : '';
    return {
      sourceLocation: sourceLocation || 'PK —',
      homePtl: '',
      recommendedPtl: '',
      assignedPtl: assignedPtl || '',
      actualPtl: actualPtl || '',
      primary: actualPtl || assignedPtl || sourceLocation || 'PK —',
      stage: actualPtl ? 'ptl' : (assignedPtl ? 'issued' : 'pk'),
      recommendationChanged: false,
      dashboardStatus: dashboardMatch?.data?.status || null,
    };
  }

  function renderAssignmentStats(assignment, candidates = []) {
    const stats = $('#assignmentStats');
    if (!stats) return;
    const parked = candidates.filter(order => order.candidateStage === 'parked').length;
    const picked = candidates.filter(order => order.candidateStage === 'picked').length;
    const picking = candidates.filter(order => order.candidateStage === 'picking').length;
    const queued = assignment.orders.filter(order => order.status === 'queued' && !order.completedAt).length;
    const active = assignment.orders.filter(order => order.status === 'assigned' && !order.completedAt).length;

    stats.innerHTML = [
      [parked, t('assignmentParkedTitle')],
      [picked, t('assignmentPickedTitle')],
      [picking, t('assignmentPickingTitle')],
      [queued, t('assignmentQueueTitle')],
      [active, t('assignmentActiveTitle')],
    ].map(([value, label]) => `
      <div class="assignment-stat">
        <strong>${escapeHtml(String(value))}</strong>
        <span>${escapeHtml(label)}</span>
      </div>
    `).join('');
  }

  function renderAssignment() {
    const status = $('#assignmentStatus');
    const parkedList = $('#assignmentParkedList');
    const pickedList = $('#assignmentPickedList');
    const pickingList = $('#assignmentPickingList');
    const activeList = $('#assignmentActiveList');
    const queueList = $('#assignmentQueueList');
    if (!status || !parkedList || !pickedList || !pickingList || !activeList || !queueList) return;

    state.assignment = normalizeAssignmentStateClient(state.assignment);
    const assignment = state.assignment;
    const parkingCandidates = getVisibleParkingCandidates(assignment);
    const manualCandidates = assignment.orders
      .filter(order => !['queued', 'assigned', 'completed'].includes(order.status) && !order.completedAt
        && order.source !== 'fsk-live' && !isLegacyFskSuperseded(order))
      .map(order => ({
        ...order,
        candidateStage: ['ready', 'parked'].includes(order.status) ? 'parked' : parkingCandidateStage(order),
        pickedPercent: parkingPickedPercent(order),
      }));
    const candidates = [...parkingCandidates, ...manualCandidates];
    status.textContent = formatAssignmentSubtitle(assignment);
    renderAssignmentStats(assignment, candidates);
    renderAssignmentFreshness();
    renderAssignmentFlow(assignment, candidates);

    const parkedOrders = sortParkingCandidates(candidates.filter(order => order.candidateStage === 'parked'), 'parked');
    parkedList.innerHTML = parkedOrders.length
      ? parkedOrders.map(order => safeRenderAssignmentOrderCard(order, order.isParkingCandidate ? 'candidate' : 'ready')).join('')
      : `<div class="assignment-empty">${t('assignmentEmptyParked')}</div>`;

    const pickedOrders = sortParkingCandidates(candidates.filter(order => order.candidateStage === 'picked'), 'picked');
    pickedList.innerHTML = pickedOrders.length
      ? pickedOrders.map(order => safeRenderAssignmentOrderCard(order, order.isParkingCandidate ? 'candidate' : 'ready')).join('')
      : `<div class="assignment-empty">${t('assignmentEmptyPicked')}</div>`;

    const pickingOrders = sortParkingCandidates(candidates.filter(order => order.candidateStage === 'picking'), 'picking');
    pickingList.innerHTML = pickingOrders.length
      ? pickingOrders.map(order => safeRenderAssignmentOrderCard(order, order.isParkingCandidate ? 'candidate' : 'ready')).join('')
      : `<div class="assignment-empty">${t('assignmentEmptyPicking')}</div>`;

    const queueOrders = sortAssignmentOrdersClient(assignment.orders.filter(order =>
      order.status === 'queued' && !order.completedAt
    ));
    queueList.innerHTML = queueOrders.length
      ? queueOrders.map((order, index) => safeRenderAssignmentOrderCard({
        ...order,
        clientQueueIndex: index,
        clientQueueLength: queueOrders.length,
      }, 'queued')).join('')
      : `<div class="assignment-empty">${t('assignmentEmptyQueue')}</div>`;

    const activeOrders = assignment.orders
      .filter(order => order.status === 'assigned' && !order.completedAt)
      .sort((a, b) => assignmentOrderDueValue(a) - assignmentOrderDueValue(b));
    activeList.innerHTML = activeOrders.length
      ? activeOrders.map(order => safeRenderAssignmentOrderCard(order, 'assigned')).join('')
      : `<div class="assignment-empty">${t('assignmentEmptyActive')}</div>`;

    const counts = {
      assignmentParkedCount: parkedOrders.length,
      assignmentPickedCount: pickedOrders.length,
      assignmentPickingCount: pickingOrders.length,
      assignmentQueueCount: queueOrders.length,
      assignmentActiveCount: activeOrders.length,
    };
    Object.entries(counts).forEach(([id, value]) => {
      const element = $('#' + id);
      if (element) element.textContent = String(value);
    });
  }

  function safeRenderAssignmentOrderCard(order, column) {
    try {
      return renderAssignmentOrderCard(order, column);
    } catch (err) {
      clientLog('error', 'assignment_order_render_failed', {
        orderId: order?.id || null,
        pc: order?.pc || null,
        qu: order?.qu || null,
        message: err.message,
      });
      return `<article class="assignment-order-card assignment-order-card--error">
        <div class="assignment-order-card__header">
          <div>
            <div class="assignment-order-card__location">${escapeHtml(order?.pc || order?.ptl || '—')}</div>
            <div class="assignment-order-card__qu">${escapeHtml(order?.qu || '—')}</div>
          </div>
          <span class="assignment-order-card__status">ERR</span>
        </div>
        <div class="assignment-order-card__note">${escapeHtml(err.message)}</div>
      </article>`;
    }
  }

  function safeRenderAssignmentSorterCard(sorter, orders) {
    try {
      return renderAssignmentSorterCard(sorter, orders);
    } catch (err) {
      clientLog('error', 'assignment_sorter_render_failed', {
        refId: sorter?.refId || null,
        prz: sorter?.prz || null,
        message: err.message,
      });
      return `<article class="assignment-sorter-card">
        <div>
          <strong>${escapeHtml(sorter?.prz || '—')}</strong>
          <span>${escapeHtml(sorter?.refId || '—')}</span>
        </div>
        <em>ERR</em>
      </article>`;
    }
  }

  function renderAssignmentOrderCard(order, column) {
    const containers = order.containersTotal != null
      ? `${order.containersReady ?? 0}/${order.containersTotal}`
      : '—';
    const itemProgress = order.totalSku != null || order.qty != null
      ? `${order.pickedItems ?? order.skuInParkedContainers ?? 0}/${order.totalSku ?? order.qty ?? 0}`
      : '—';
    const msdClass = getMSDClass(hoursUntilMSD(order.msd));
    const assignedText = order.assignedToPrz || '—';
    const sourceLocation = order.handoffPtl || order.pc || order.ptl || '—';
    const pickedPercent = Math.round(Number(order.pickedPercent ?? parkingPickedPercent(order)) || 0);
    const candidateQueueButton = `<button class="btn btn--primary btn--sm" data-assignment-action="enqueue-candidate" data-source-key="${escapeHtml(order.sourceKey || '')}">${t('assignmentQueueAdd')}</button>`;
    const queueUpDisabled = Number(order.clientQueueIndex) <= 0 ? ' disabled' : '';
    const queueDownDisabled = Number(order.clientQueueIndex) >= Number(order.clientQueueLength) - 1 ? ' disabled' : '';
    const actionButtons = {
      ready: `
        <button class="btn btn--primary btn--sm" data-assignment-action="enqueue" data-id="${escapeHtml(order.id)}">${t('assignmentQueueAdd')}</button>
      `,
      candidate: candidateQueueButton,
      queued: `
        <button class="btn btn--ghost btn--sm" data-assignment-action="queue-up" data-id="${escapeHtml(order.id)}" aria-label="${t('assignmentQueueUp')}"${queueUpDisabled}>↑</button>
        <button class="btn btn--ghost btn--sm" data-assignment-action="queue-down" data-id="${escapeHtml(order.id)}" aria-label="${t('assignmentQueueDown')}"${queueDownDisabled}>↓</button>
      `,
      assigned: `
        <button class="btn btn--ghost btn--sm" data-assignment-action="release" data-id="${escapeHtml(order.id)}">${t('assignmentRelease')}</button>
      `,
    }[column] || '';
    const actions = actionButtons ? `<div class="assignment-order-card__actions">${actionButtons}</div>` : '';
    const queueBadge = column === 'queued'
      ? `<span class="assignment-order-card__queue-position">#${escapeHtml(String(order.queuePosition || '—'))}</span>`
      : '';
    const parkedContainers = Array.isArray(order.parkedContainers) ? order.parkedContainers : [];
    const displayStatus = order.candidateStage || order.status;
    const hasLiveCandidateSource = order.source === 'fsk-live' || String(order.sourceKey || '').startsWith('fsk:');
    const liveCandidateStage = hasLiveCandidateSource ? parkingCandidateStage(order) : null;
    const liveCandidateStatus = hasLiveCandidateSource && ['queued', 'assigned'].includes(column)
      ? `<div><span>${t('assignmentPkStatus')}</span><strong>${escapeHtml(order.liveCandidatePresent === false
        ? t('assignmentCandidateNotInLatest')
        : assignmentStatusLabel(liveCandidateStage))}</strong></div>`
      : '';
    const livePickingProgress = hasLiveCandidateSource
      && ['queued', 'assigned'].includes(column)
      && order.liveCandidatePresent !== false
      && liveCandidateStage === 'picking'
      ? `<div><span>${t('assignmentPickedPercent')}</span><strong>${pickedPercent}%</strong></div>`
      : '';

    return `<article class="assignment-order-card assignment-order-card--${escapeHtml(displayStatus)} ${msdClass}" data-assignment-order-id="${escapeHtml(order.id)}" data-assignment-source-key="${escapeHtml(order.sourceKey || '')}" data-assignment-column="${escapeHtml(column)}">
      <div class="assignment-order-card__header">
        <div>
          <div class="assignment-order-card__location">${escapeHtml(sourceLocation)}</div>
          <div class="assignment-order-card__qu">${escapeHtml(order.qu || '—')}</div>
        </div>
        <div class="assignment-order-card__badges">
          ${queueBadge}
          <span class="assignment-order-card__status">${escapeHtml(assignmentStatusLabel(displayStatus))}</span>
        </div>
      </div>
      <div class="assignment-order-card__meta">
        <div><span>${t('assignmentSourceLocation')}</span><strong>${escapeHtml(sourceLocation)}</strong></div>
        <div><span>MSD</span><strong>${order.msd ? formatDateTime(order.msd) : '—'}</strong></div>
        <div><span>${t('historyTableQty')}</span><strong>${escapeHtml(String(order.qty ?? '—'))}</strong></div>
        <div><span>${t('containersShort')}</span><strong>${escapeHtml(containers)}</strong></div>
        <div><span>Picked / total</span><strong>${escapeHtml(itemProgress)}</strong></div>
        ${displayStatus === 'picking' ? `<div><span>${t('assignmentPickedPercent')}</span><strong>${pickedPercent}%</strong></div>` : ''}
        ${liveCandidateStatus}
        ${livePickingProgress}
        <div><span>FSK</span><strong>${escapeHtml(order.parkingPhase || order.source || '—')}</strong></div>
        ${(order.containersInTransit || order.containersInWay) ? `<div><span>Transit / way</span><strong>${escapeHtml(`${order.containersInTransit || 0}/${order.containersInWay || 0}`)}</strong></div>` : ''}
        ${order.consumable ? `<div><span>Consumable</span><strong>${escapeHtml(order.consumable)}</strong></div>` : ''}
        ${column === 'assigned' ? `<div><span>POZ</span><strong>${escapeHtml(assignedText)}</strong></div>` : ''}
      </div>
      ${parkedContainers.length ? `<details class="assignment-order-card__containers"><summary>${t('containersShort')}: ${parkedContainers.length}</summary><div>${parkedContainers.map(escapeHtml).join(' · ')}</div></details>` : ''}
      ${order.note ? `<div class="assignment-order-card__note">${escapeHtml(formatAssignmentNote(order.note))}</div>` : ''}
      ${actions}
    </article>`;
  }

  function formatAssignmentNote(note) {
    const key = String(note || '').trim();
    return TRANSLATIONS[state.lang]?.[key] || key;
  }

  function renderAssignmentSorterCard(sorter, orders) {
    const current = orders.find(order => order.assignedToRefId === sorter.refId && order.status === 'assigned' && !order.completedAt);
    const location = current ? getAssignmentLocationInfo(current) : null;
    return `<article class="assignment-sorter-card">
      <div>
        <strong>${escapeHtml(sorter.prz || '—')}</strong>
        <span>${escapeHtml(sorter.name || sorter.refId || '—')}</span>
      </div>
      <em>${current ? escapeHtml(location.actualPtl || location.assignedPtl || location.sourceLocation || current.qu || '—') : t('assignmentSorterIdle')}</em>
    </article>`;
  }

  function setAssignmentResult(type, html, context = {}) {
    const result = $('#assignmentResult');
    if (!result) return;
    result.dataset.resultType = type || '';
    result.dataset.orderId = context.orderId || '';
    result.className = `assignment-result${type ? ` assignment-result--${type}` : ''}`;
    result.innerHTML = html;
  }

  function setAssignmentWaitingResult() {
    setAssignmentResult('', `
      <div class="assignment-result__eyebrow">${t('assignmentWaitingEyebrow')}</div>
      <div class="assignment-result__title">${t('assignmentWaitingTitle')}</div>
      <div class="assignment-result__text">${t('assignmentWaitingText')}</div>
    `);
  }

  function refreshAssignmentResultLanguage() {
    const result = $('#assignmentResult');
    if (!result?.dataset.resultType) return;
    const assignment = normalizeAssignmentStateClient(state.assignment);
    const activeOrder = assignment.orders.find(order =>
      order.id === result.dataset.orderId
      && order.status === 'assigned'
      && !order.completedAt
    );
    if (['assigned', 'current'].includes(result.dataset.resultType) && activeOrder) {
      const title = result.dataset.resultType === 'current' ? t('assignmentCurrentTitle') : t('assignmentAssignedTitle');
      setAssignmentResult(result.dataset.resultType, `
        <div class="assignment-result__eyebrow">${escapeHtml(activeOrder.assignedToPrz || '')}</div>
        <div class="assignment-result__title">${title}</div>
        ${renderAssignmentOrderSummary(activeOrder)}
      `, { orderId: activeOrder.id });
    }
  }

  function renderAssignmentOrderSummary(order) {
    const sourceLocation = order?.handoffPtl || order?.pc || order?.ptl || '—';
    const containers = order?.containersTotal != null
      ? `${order.containersReady ?? 0}/${order.containersTotal}`
      : '—';
    return `
      <div class="assignment-result__order">
        <strong>${escapeHtml(sourceLocation)}</strong>
        <span>${escapeHtml(order?.qu || '—')}</span>
        <span>${t('assignmentSourceLocation')}: ${escapeHtml(sourceLocation)}</span>
        <span>MSD ${order?.msd ? formatDateTime(order.msd) : '—'}</span>
        <span>${t('historyTableQty')}: ${escapeHtml(String(order?.qty ?? '—'))}</span>
        <span>${t('containersShort')}: ${escapeHtml(containers)}</span>
      </div>
    `;
  }

  function showAssignmentRegistration(refId) {
    const register = $('#assignmentRegister');
    if (!register) return;
    register.hidden = false;
    register.dataset.refId = normalizeAssignmentRefId(refId);
    $('#assignmentPrzInput')?.focus();
  }

  function hideAssignmentRegistration() {
    const register = $('#assignmentRegister');
    if (!register) return;
    register.hidden = true;
    register.dataset.refId = '';
    const przInput = $('#assignmentPrzInput');
    const nameInput = $('#assignmentNameInput');
    if (przInput) przInput.value = '';
    if (nameInput) nameInput.value = '';
  }

  function showAssignmentResponse(result) {
    if (result?.assignment) {
      state.assignment = normalizeAssignmentStateClient(result.assignment);
      saveAssignmentLocal();
      const blockedResult = reconcileBlockedReadinessClient({ persist: true, notify: true });
      if (blockedResult.changed) renderBlockedTable();
      renderAssignment();
    }

    if (result?.action === 'register') {
      const refId = normalizeAssignmentRefId(result.refId);
      showAssignmentRegistration(refId);
      setAssignmentResult('register', `
        <div class="assignment-result__eyebrow">${escapeHtml(refId)}</div>
        <div class="assignment-result__title">${t('assignmentUnknownTitle')}</div>
        <div class="assignment-result__text">${t('assignmentUnknownText')}</div>
      `);
      return;
    }

    hideAssignmentRegistration();
    if (result?.action === 'assigned' || result?.action === 'current') {
      const title = result.action === 'current' ? t('assignmentCurrentTitle') : t('assignmentAssignedTitle');
      setAssignmentResult(result.action, `
        <div class="assignment-result__eyebrow">${escapeHtml(result.poz || result.order?.assignedToPrz || '')}</div>
        <div class="assignment-result__title">${title}</div>
        ${renderAssignmentOrderSummary(result.order)}
      `, { orderId: result.order?.id || '' });
      return;
    }

    if (result?.action === 'help') {
      setAssignmentResult('help', `
        <div class="assignment-result__eyebrow">${escapeHtml(result.poz || '')}</div>
        <div class="assignment-result__title">${t('assignmentHelpTitle')}</div>
        <div class="assignment-result__text">${t('assignmentHelpText')}</div>
      `);
      return;
    }

    if (result?.action === 'review') {
      setAssignmentResult('review', `
        <div class="assignment-result__eyebrow">${escapeHtml(result.sorter?.prz || result.sorter?.refId || '')}</div>
        <div class="assignment-result__title">${t('assignmentReviewTitle')}</div>
        <div class="assignment-result__text">${t('assignmentReviewText')}</div>
      `);
      return;
    }

    setAssignmentWaitingResult();
  }

  async function assignmentApi(url, options = {}) {
    return fetchJSONOrThrow(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
  }

  function setAssignmentImportStatus(message, type = '') {
    const status = $('#assignmentImportStatus');
    if (!status) return;
    status.dataset.hasResult = 'true';
    status.dataset.status = type;
    status.textContent = message;
  }

  function sanitizeAssignmentImportText(text) {
    return String(text || '')
      .replace(/(authorization\s*(?::|\r?\n)\s*)([^\r\n]+)/gi, '$1[REDACTED]')
      .replace(/(cookie\s*(?::|\r?\n)\s*)([^\r\n]+)/gi, '$1[REDACTED]')
      .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+={0,2}/gi, 'Bearer [REDACTED]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]');
  }

  async function importAssignmentFile(file, button = null) {
    if (!file) return;
    if (!isServerMode()) {
      showToast(t('assignmentImportFailed'), 'error');
      return;
    }

    if (button) button.disabled = true;
    setAssignmentImportStatus(t('assignmentImportReading'), 'loading');
    try {
      const text = await file.text();
      const isWorkCapture = /^qulista-work-capture-/i.test(file.name)
        || /"format"\s*:\s*"qulista-work-capture\/v2"/.test(text.slice(0, 4096));
      if (isWorkCapture) {
        const message = t('assignmentCaptureImportDisabled');
        setAssignmentImportStatus(message, 'info');
        clientLog('info', 'parking_capture_import_ignored', { fileName: file.name });
        showToast(message, 'info');
        return;
      }
      if (file.size > 8 * 1024 * 1024) throw new Error('FSK snapshot exceeds 8 MB');
      const safeText = sanitizeAssignmentImportText(text);
      const result = await assignmentApi('/api/assignment/import', {
        method: 'POST',
        body: JSON.stringify({ fileName: file.name, text: safeText }),
      });
      state.assignment = normalizeAssignmentStateClient(result.assignment);
      saveAssignmentLocal();
      renderAssignment();
      const message = t('assignmentImportDone')
        .replace('{count}', result.summary?.imported ?? 0)
        .replace('{ready}', result.summary?.ready ?? 0)
        .replace('{picking}', result.summary?.picking ?? 0);
      setAssignmentImportStatus(message, 'success');
      clientLog('info', 'assignment_fsk_import_client', {
        fileName: file.name,
        imported: result.summary?.imported ?? 0,
        ready: result.summary?.ready ?? 0,
        picking: result.summary?.picking ?? 0,
      });
      showToast(message, 'success');
    } catch (error) {
      if (Number(error.httpStatus) === 401) clearAuthToken('authBridgeTokenRejectedStatus');
      setAssignmentImportStatus(`${t('assignmentImportFailed')}: ${error.message}`, 'error');
      clientLog('error', 'assignment_fsk_import_failed', { fileName: file.name, message: error.message });
      showToast(error.message, 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  function applyAssignmentQueueActionLocal(id, action, position = null) {
    const assignment = normalizeAssignmentStateClient(state.assignment);
    const order = assignment.orders.find(item => item.id === id);
    if (!order) throw new Error('Assignment order not found');

    if (action === 'enqueue') {
      if (order.completedAt) throw new Error('Quadrant is already completed');
      if (order.status === 'assigned') throw new Error('Use return-to-queue for an issued quadrant');
      order.status = 'queued';
      order.queuedAt = new Date().toISOString();
      order.queuePosition = assignment.orders.filter(item => item.status === 'queued').length;
    } else if (action === 'move') {
      const queued = assignment.orders.filter(item => item.status === 'queued')
        .sort((a, b) => Number(a.queuePosition) - Number(b.queuePosition));
      const currentIndex = queued.findIndex(item => item.id === id);
      if (currentIndex < 0) throw new Error('Quadrant is not queued');
      const targetIndex = Math.max(0, Math.min(queued.length - 1, Number(position) - 1));
      queued.splice(currentIndex, 1);
      queued.splice(targetIndex, 0, order);
      queued.forEach((item, index) => { item.queuePosition = index + 1; });
    } else {
      throw new Error('Unknown queue action');
    }

    state.assignment = normalizeAssignmentStateClient(assignment);
    saveAssignmentLocal();
    return state.assignment;
  }

  async function updateAssignmentQueue(id, action, position = null, button = null) {
    if (button) button.disabled = true;
    try {
      if (isServerMode()) {
        const result = await assignmentApi(`/api/assignment/orders/${encodeURIComponent(id)}/queue`, {
          method: 'PATCH',
          body: JSON.stringify({ action, position }),
        });
        state.assignment = normalizeAssignmentStateClient(result.assignment);
      } else {
        applyAssignmentQueueActionLocal(id, action, position);
      }
      saveAssignmentLocal();
      renderAssignment();
      return true;
    } catch (error) {
      clientLog('error', 'assignment_queue_action_failed', { id, action, position, message: error.message });
      showToast(error.message, 'error');
      return false;
    } finally {
      if (button) button.disabled = false;
    }
  }

  function parkingCandidateErrorMessage(code) {
    return {
      candidate_changed: t('assignmentCandidateChanged'),
      candidate_stale: t('assignmentCandidateStale'),
      candidate_not_ready: t('assignmentCandidateNotReady'),
      candidate_not_found: t('assignmentCandidateChanged'),
    }[String(code || '')] || String(code || 'Unknown candidate error');
  }

  async function enqueueParkingCandidate(sourceKey, button = null) {
    if (!sourceKey || !isServerMode()) return false;
    if (button) button.disabled = true;
    try {
      const result = await assignmentApi(`/api/assignment/candidates/${encodeURIComponent(sourceKey)}/queue`, {
        method: 'POST',
        body: '{}',
      });
      state.assignment = normalizeAssignmentStateClient(result.assignment);
      saveAssignmentLocal();
      renderAssignment();
      return true;
    } catch (error) {
      const message = parkingCandidateErrorMessage(error.message);
      clientLog('error', 'assignment_candidate_queue_failed', { sourceKey, message: error.message });
      showToast(message, 'error');
      return false;
    } finally {
      if (button) button.disabled = false;
    }
  }

  function printAssignmentOrder(id) {
    const assignment = normalizeAssignmentStateClient(state.assignment);
    const order = assignment.orders.find(item => item.id === id);
    if (!order) return;
    const sorter = assignment.sorters.find(item => item.refId === order.assignedToRefId) || null;
    const ptl = order.actualPtl || order.ptl || order.recommendedPtl || '—';
    const ticket = $('#assignmentPrintTicket');
    if (!ticket) return;
    ticket.innerHTML = `
      <div class="assignment-print-ticket__label">QuLISTA · ${escapeHtml(formatDateTime(new Date().toISOString()))}</div>
      <div class="assignment-print-ticket__ptl">${escapeHtml(ptl)}</div>
      <div class="assignment-print-ticket__qu">${escapeHtml(order.qu || '—')}</div>
      <div class="assignment-print-ticket__meta">
        <span>PK: ${escapeHtml(order.pc || '—')}</span>
        <span>POZ: ${escapeHtml(order.assignedToPrz || sorter?.prz || '—')}</span>
        <span>RFID: ${escapeHtml(order.assignedToRefId || sorter?.refId || '—')}</span>
      </div>
    `;
    document.body.classList.add('assignment-printing');
    window.print();
    setTimeout(() => document.body.classList.remove('assignment-printing'), 250);
  }

  function getActiveAssignmentPtlsClient(assignment, excludedOrderId = '') {
    return new Set(assignment.orders
      .filter(order => order.id !== excludedOrderId && order.status === 'assigned' && !order.completedAt)
      .map(order => normalizePtlName(order.actualPtl || order.ptl || ''))
      .filter(Boolean));
  }

  function issueAssignmentLocal(pozDigits) {
    const assignment = normalizeAssignmentStateClient(state.assignment);
    const poz = normalizePozLogin(pozDigits);

    const current = assignment.orders.find(order => order.assignedToPrz === poz && order.status === 'assigned' && !order.completedAt);
    if (current) return { ok: true, action: 'current', poz, order: current, assignment };

    const order = sortAssignmentOrdersClient(assignment.orders).find(isAssignmentOrderAvailableClient);
    if (!order) return { ok: true, action: 'help', poz, assignment };

    Object.assign(order, {
      status: 'assigned',
      assignedAt: new Date().toISOString(),
      assignedToRefId: null,
      assignedToPrz: poz,
      issuedQueuePosition: order.queuePosition,
      queuePosition: null,
      queuedAt: null,
      actualPtl: '',
      locationStage: 'issued',
    });
    assignment.updatedAt = new Date().toISOString();
    state.assignment = assignment;
    saveAssignmentLocal();
    return { ok: true, action: 'assigned', poz, order, assignment };
  }

  async function issueAssignment(button = null) {
    const input = $('#assignmentRefInput');
    const pozDigits = String(input?.value || '').trim();
    if (!/^\d{4}$/.test(pozDigits)) {
      setAssignmentFieldInvalid(input, true);
      showToast(t('assignmentRefRequired'), 'error');
      input?.focus();
      return;
    }
    setAssignmentFieldInvalid(input, false);

    if (button) button.disabled = true;
    try {
      const result = isServerMode()
        ? await assignmentApi('/api/assignment/issue', {
          method: 'POST',
          body: JSON.stringify({ pozDigits }),
        })
        : issueAssignmentLocal(pozDigits);
      showAssignmentResponse(result);
      clientLog('info', 'assignment_issue_client', { poz: normalizePozLogin(pozDigits), action: result.action });
    } catch (err) {
      clientLog('error', 'assignment_issue_failed', { poz: normalizePozLogin(pozDigits), message: err.message });
      showToast(err.message, 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function saveAssignmentSorter(button = null) {
    const register = $('#assignmentRegister');
    const refInput = $('#assignmentRefInput');
    const refId = normalizeAssignmentRefId(register?.dataset.refId || refInput?.value);
    const prz = normalizePozLogin($('#assignmentPrzInput')?.value);
    const name = String($('#assignmentNameInput')?.value || '').trim();
    if (!refId) {
      setAssignmentFieldInvalid(refInput, true);
      showToast(t('assignmentRefRequired'), 'error');
      return;
    }
    if (!prz) {
      setAssignmentFieldInvalid($('#assignmentPrzInput'), true);
      showToast(t('assignmentPrzRequired'), 'error');
      $('#assignmentPrzInput')?.focus();
      return;
    }
    setAssignmentFieldInvalid(refInput, false);
    setAssignmentFieldInvalid($('#assignmentPrzInput'), false);

    if (button) button.disabled = true;
    try {
      if (isServerMode()) {
        const result = await assignmentApi('/api/assignment/sorters', {
          method: 'POST',
          body: JSON.stringify({ rfid: refId, poz: prz, name }),
        });
        if (result.assignment) {
          state.assignment = normalizeAssignmentStateClient(result.assignment);
          saveAssignmentLocal();
        }
      } else {
        const assignment = normalizeAssignmentStateClient(state.assignment);
        const existing = assignment.sorters.find(sorter => sorter.refId === refId);
        const now = new Date().toISOString();
        if (existing) Object.assign(existing, { prz, name, updatedAt: now });
        else assignment.sorters.push({ id: generateId(), refId, prz, name, createdAt: now, updatedAt: now });
        state.assignment = assignment;
        saveAssignmentLocal();
      }
      showToast(t('assignmentSorterSaved'), 'success');
      if (refInput) refInput.value = refId;
      await issueAssignment();
    } catch (err) {
      clientLog('error', 'assignment_sorter_save_failed', { refId, prz, message: err.message });
      if (/mapping_conflict|mapping conflict/i.test(err.message)) {
        setAssignmentFieldInvalid(refInput, true);
        setAssignmentFieldInvalid($('#assignmentPrzInput'), true);
      }
      showToast(err.message, 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  function makeAssignmentDemoOrdersClient(replace = true) {
    const now = Date.now();
    const existingSorters = normalizeAssignmentStateClient(state.assignment).sorters;
    const manualOrders = [
      ['PK014', 'PTL014A', 'QU0003643583', 118, 3, 5, 'ready', 8, 'assignmentDemoNoteReady'],
      ['PK022', 'PTL022A', 'QU0003643650', 74, 1, 4, 'parked', 6, 'assignmentDemoNoteParked'],
      ['PK031', 'PTL031A', 'QU0003643701', 42, 0, 6, 'in_transit', 3, 'assignmentDemoNoteTransit'],
      ['PK044', 'PTL044A', 'QU0003643810', 96, 2, 5, 'waiting', 5, 'assignmentDemoNotePicking'],
    ].map(([location, recommendedPtl, qu, qty, ready, total, status, priority, noteKey], index) => ({
      id: `demo-${index + 1}`,
      source: 'demo',
      sourceKey: `${location}-${qu}`,
      qu,
      pc: location,
      recommendedPtl,
      msd: new Date(now + (index + 1) * 5400000).toISOString(),
      qty,
      containersReady: ready,
      containersTotal: total,
      status,
      priority,
      note: t(noteKey),
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    }));
    return normalizeAssignmentStateClient({
      ...emptyAssignmentState(),
      sorters: existingSorters.length ? existingSorters : [
        { id: 'sorter-demo-1', refId: '000000001001', prz: 'POZ1001', name: 'Demo 1', createdAt: new Date(now).toISOString() },
        { id: 'sorter-demo-2', refId: '000000001002', prz: 'POZ1002', name: 'Demo 2', createdAt: new Date(now).toISOString() },
      ],
      orders: replace ? manualOrders : [...normalizeAssignmentStateClient(state.assignment).orders, ...manualOrders],
      updatedAt: new Date(now).toISOString(),
    });
  }

  async function seedAssignmentDemo(button = null) {
    if (button) button.disabled = true;
    try {
      if (isServerMode()) {
        const result = await assignmentApi('/api/assignment/demo', {
          method: 'POST',
          body: JSON.stringify({ replace: true }),
        });
        state.assignment = normalizeAssignmentStateClient(result.assignment);
      } else {
        state.assignment = makeAssignmentDemoOrdersClient(true);
      }
      saveAssignmentLocal();
      renderAssignment();
      setAssignmentWaitingResult();
      showToast(t('assignmentDemoLoaded'), 'success');
    } catch (err) {
      clientLog('error', 'assignment_demo_failed', { message: err.message });
      showToast(err.message, 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function loadParkingState() {
    if (!isServerMode()) {
      renderAssignmentFreshness();
      return state.parking;
    }
    try {
      const parking = await fetch('/api/parking/state?events=300&snapshots=50', { cache: 'no-store' }).then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      });
      acceptServerRuntime(parking.runtimeId);
      state.parking = normalizeParkingStateClient(parking);
      renderAssignment();
      void refreshOpenQuadrantCard();
      return state.parking;
    } catch (error) {
      clientLog('error', 'parking_state_load_failed', { message: error.message });
      renderAssignmentFreshness();
      return state.parking;
    }
  }

  async function refreshParkingData(reason = 'unknown') {
    const authBlock = getAuthTokenBlock(PARKING_MIN_TOKEN_TTL_SEC);
    if (authBlock.blocked) {
      clientLog('warn', 'parking_refresh_skipped_auth', { reason: authBlock.reason, auth: authBlock.info });
      renderAssignmentFreshness();
      return false;
    }
    setAssignmentImportStatus(t('assignmentParkingRefreshing'), 'loading');
    try {
      const result = await fetchJSONOrThrow('/api/sisu/runner/parkings/refresh', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...buildSisuProxyHeaders(),
        },
        body: JSON.stringify({ ffmCenterCode: state.ffmCenter, brandName: 'ZARA' }),
      });
      acceptServerRuntime(result.snapshot?.runtimeId);
      state.parking = normalizeParkingStateClient({
        ...state.parking,
        runtimeId: result.snapshot?.runtimeId,
        current: result.current,
        stats: result.stats,
        latestLiveSnapshot: result.snapshot,
      });
      if (result.assignment) {
        state.assignment = normalizeAssignmentStateClient(result.assignment);
        saveAssignmentLocal();
      }
      renderAssignment();
      void refreshOpenQuadrantCard();
      const message = `${t('assignmentParkingFresh')}: ${result.snapshot?.recordCount ?? result.current?.length ?? 0}`;
      setAssignmentImportStatus(message, 'success');
      clientLog('info', 'parking_refresh_complete', {
        reason,
        pageCount: result.snapshot?.pageCount ?? 0,
        recordCount: result.snapshot?.recordCount ?? 0,
        readyCount: result.stats?.ready ?? 0,
      });
      return true;
    } catch (error) {
      setAssignmentImportStatus(`${t('assignmentImportFailed')}: ${error.message}`, 'error');
      clientLog('error', 'parking_refresh_failed', { reason, message: error.message });
      renderAssignmentFreshness();
      return false;
    }
  }

  async function requestParkingRefresh(reason = 'unknown', button = null) {
    parkingRefreshRequested = true;
    parkingRefreshRequestedReason = reason;
    if (!appReady || parkingRefreshRequestRunning) return false;
    parkingRefreshRequestRunning = true;
    if (button) button.disabled = true;
    try {
      let result = false;
      while (parkingRefreshRequested) {
        const requestedReason = parkingRefreshRequestedReason || 'unknown';
        parkingRefreshRequested = false;
        parkingRefreshRequestedReason = null;
        result = await refreshParkingData(requestedReason);
      }
      return result;
    } finally {
      parkingRefreshRequestRunning = false;
      if (button) button.disabled = false;
    }
  }

  async function loadAssignment() {
    if (isServerMode()) {
      try {
        const assignment = await fetch('/api/assignment', { cache: 'no-store' }).then(r => r.json());
        state.assignment = normalizeAssignmentStateClient(assignment);
        saveAssignmentLocal();
      } catch (err) {
        clientLog('error', 'assignment_load_failed', { message: err.message });
      }
    } else {
      state.assignment = normalizeAssignmentStateClient(loadJSON(STORAGE.ASSIGNMENT, state.assignment));
    }
    renderAssignment();
  }

  async function addAssignmentOrder(button = null) {
    const qu = String($('#assignmentOrderQu')?.value || `QU-DEMO-${Date.now().toString().slice(-5)}`).trim().toUpperCase();
    const location = normalizeAssignmentSourceLocation($('#assignmentOrderLocation')?.value || 'PK001');
    const msdValue = $('#assignmentOrderMsd')?.value || '';
    const msd = msdValue ? new Date(msdValue).toISOString() : new Date(Date.now() + 4 * 3600000).toISOString();
    const qty = Number($('#assignmentOrderQty')?.value || 0);
    const containersReady = Number($('#assignmentOrderReady')?.value || 0);
    const containersTotal = Number($('#assignmentOrderTotal')?.value || Math.max(containersReady, 1));
    const status = String($('#assignmentOrderStatus')?.value || 'ready');
    const payload = {
      qu,
      pc: location,
      msd,
      qty,
      containersReady,
      containersTotal,
      status,
      source: 'manual',
      note: 'Manual test order',
    };

    if (button) button.disabled = true;
    try {
      if (isServerMode()) {
        const result = await assignmentApi('/api/assignment/orders', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.assignment = normalizeAssignmentStateClient(result.assignment);
      } else {
        const assignment = normalizeAssignmentStateClient(state.assignment);
        assignment.orders.push({ ...payload, id: generateId(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        state.assignment = assignment;
      }
      saveAssignmentLocal();
      renderAssignment();
      ['assignmentOrderQu', 'assignmentOrderLocation', 'assignmentOrderQty', 'assignmentOrderReady', 'assignmentOrderTotal'].forEach(id => {
        const el = $('#' + id);
        if (el) el.value = '';
      });
      showToast(t('assignmentOrderAdded'), 'success');
    } catch (err) {
      clientLog('error', 'assignment_order_add_failed', { message: err.message });
      showToast(err.message, 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function releaseAssignmentOrder(id, button = null) {
    if (button) button.disabled = true;
    try {
      if (isServerMode()) {
        const result = await assignmentApi(`/api/assignment/orders/${encodeURIComponent(id)}/return-to-queue`, { method: 'PATCH' });
        state.assignment = normalizeAssignmentStateClient(result.assignment);
      } else {
        const assignment = normalizeAssignmentStateClient(state.assignment);
        const order = assignment.orders.find(item => item.id === id);
        if (order) {
          const releasedAt = new Date().toISOString();
          const sourcePtl = order.source === 'dashboard-handoff' ? (order.handoffPtl || order.ptl || '') : '';
          Object.assign(order, {
            status: 'queued',
            releasedAt,
            assignedAt: null,
            assignedToRefId: null,
            assignedToPrz: null,
            ptl: sourcePtl,
            actualPtl: '',
            locationStage: sourcePtl ? 'ptl' : 'pk',
            queuedAt: releasedAt,
            queuePosition: assignment.orders.filter(item => item.status === 'queued').length + 1,
          });
        }
        state.assignment = normalizeAssignmentStateClient(assignment);
      }
      saveAssignmentLocal();
      renderAssignment();
      setAssignmentWaitingResult();
    } catch (err) {
      clientLog('error', 'assignment_order_release_failed', { id, message: err.message });
      showToast(err.message, 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  function initAssignmentTab() {
    const issueBtn = $('#btnAssignmentIssue');
    if (!issueBtn) return;
    const refInput = $('#assignmentRefInput');
    const importButton = $('#btnAssignmentImport');
    const importInput = $('#assignmentImportFile');
    const assignmentTab = $('#tab-assignment');
    issueBtn.addEventListener('click', () => issueAssignment(issueBtn));
    refInput?.addEventListener('input', () => setAssignmentFieldInvalid(refInput, false));
    refInput?.addEventListener('keydown', event => {
      if (event.key === 'Enter') issueAssignment(issueBtn);
    });
    $('#btnAssignmentDemo')?.addEventListener('click', event => seedAssignmentDemo(event.currentTarget));
    $('#btnAssignmentRefresh')?.addEventListener('click', event => requestParkingRefresh('assignment_button', event.currentTarget));
    $('#btnAssignmentAddOrder')?.addEventListener('click', event => addAssignmentOrder(event.currentTarget));
    importButton?.addEventListener('click', () => importInput?.click());
    importInput?.addEventListener('change', async () => {
      const file = importInput.files?.[0] || null;
      await importAssignmentFile(file, importButton);
      importInput.value = '';
    });

    assignmentTab?.addEventListener('click', event => {
      const target = event.target.closest('[data-assignment-action]');
      if (!target) return;
      if (target.dataset.assignmentAction === 'enqueue-candidate') {
        enqueueParkingCandidate(target.dataset.sourceKey, target);
        return;
      }
      const id = target.dataset.id;
      if (!id) return;
      if (target.dataset.assignmentAction === 'release') releaseAssignmentOrder(id, target);
      if (target.dataset.assignmentAction === 'enqueue') updateAssignmentQueue(id, 'enqueue', null, target);
      if (target.dataset.assignmentAction === 'queue-up' || target.dataset.assignmentAction === 'queue-down') {
        const order = state.assignment.orders.find(item => item.id === id);
        if (!order) return;
        const delta = target.dataset.assignmentAction === 'queue-up' ? -1 : 1;
        updateAssignmentQueue(id, 'move', Math.max(1, Number(order.queuePosition || 1) + delta), target);
      }
    });

    const assignmentTabBtn = document.querySelector('[data-tab="assignment"]');
    assignmentTabBtn?.addEventListener('click', () => {
      setTimeout(() => Promise.allSettled([loadAssignment(), loadParkingState()]), 50);
    });
  }

  // ============================================
  // Dashboard: Grid Scale
  // ============================================
  function initGridScale() {
    const slider = $('#gridScale');
    const label = $('#gridScaleLabel');

    slider.value = state.gridColumns;
    label.textContent = `${state.gridColumns} ${t('gridColumnsSuffix')}`;

    slider.addEventListener('input', () => {
      state.gridColumns = parseInt(slider.value);
      label.textContent = `${state.gridColumns} ${t('gridColumnsSuffix')}`;
      safeSetLocalStorage(STORAGE.GRID_COLUMNS, state.gridColumns);
      const grid = $('#ptlGrid');
      if (grid) grid.style.setProperty('--dashboard-columns', state.gridColumns);
    });
  }

  // ============================================
  // Dashboard: Auto-Refresh
  // ============================================
  function initAutoRefresh() {
    const toggle = $('#autoRefreshToggle');
    toggle.checked = state.autoRefresh;

    toggle.addEventListener('change', () => {
      state.autoRefresh = toggle.checked;
      safeSetLocalStorage(STORAGE.AUTO_REFRESH, state.autoRefresh);
      if (state.autoRefresh) {
        startAutoRefresh();
        clientLog('info', 'auto_refresh_enabled', { intervalMinutes: state.refreshInterval });
        showToast(`${t('autoRefreshOn')}: ${state.refreshInterval} ${t('hoursMin')}`, 'info');
      } else {
        stopAutoRefresh();
        clientLog('info', 'auto_refresh_disabled');
        showToast(t('autoRefreshOff'), 'info');
      }
    });

    if (state.autoRefresh) startAutoRefresh();
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    const intervalMs = state.refreshInterval * 60 * 1000;
    autoRefreshTimerId = setInterval(() => {
      requestDashboardRefresh('auto_timer');
    }, intervalMs);
    updateAutoRefreshTimerDisplay();
  }

  function startParkingAutoRefresh() {
    if (parkingAutoRefreshTimerId) clearInterval(parkingAutoRefreshTimerId);
    parkingAutoRefreshTimerId = setInterval(() => {
      if (!appReady || !isServerMode() || !state.authToken) return;
      requestParkingRefresh('parking_minute_timer');
    }, PARKING_AUTO_REFRESH_MS);
  }

  function stopAutoRefresh() {
    if (autoRefreshTimerId) {
      clearInterval(autoRefreshTimerId);
      autoRefreshTimerId = null;
    }
    $('#autoRefreshTimer').textContent = '';
  }

  function updateAutoRefreshTimerDisplay() {
    const label = $('#autoRefreshTimer');
    if (state.autoRefresh) {
      label.textContent = t('autoRefreshEvery').replace('{minutes}', state.refreshInterval);
    } else {
      label.textContent = '';
    }
  }

  // ============================================
  // Dashboard: Refresh Data (Mock + Real)
  // ============================================
  function requestDashboardRefresh(reason = 'unknown') {
    dashboardRefreshRequested = true;
    if (dashboardRefreshRequestedReason !== 'assignment_issue') {
      dashboardRefreshRequestedReason = reason;
    }
    if (!appReady) return Promise.resolve(false);
    if (dashboardRefreshRequestPromise) return dashboardRefreshRequestPromise;

    dashboardRefreshRequestRunning = true;
    const run = (async () => {
      try {
        while (dashboardRefreshRequested) {
          const requestedReason = dashboardRefreshRequestedReason || 'unknown';
          dashboardRefreshRequested = false;
          dashboardRefreshRequestedReason = null;
          await refreshDashboardData(requestedReason);
        }
        return true;
      } finally {
        dashboardRefreshRequestRunning = false;
        if (dashboardRefreshRequestPromise === run) dashboardRefreshRequestPromise = null;
      }
    })();
    dashboardRefreshRequestPromise = run;
    return run;
  }

  async function refreshDashboardData(triggerReason = 'unknown') {
    const statusLabel = $('#dashboardStatus');
    if (dashboardRefreshInFlight) {
      clientLog('warn', 'dashboard_refresh_skipped_busy', { ptlCount: state.ptlList.length });
      showToast(t('dashboardRefreshBusy'), 'info');
      return;
    }

    dashboardRefreshMeta.lastAttemptAt = new Date().toISOString();
    setDashboardRefreshOutcome('running', triggerReason);

    const configuredPtlList = state.ptlList.slice();
    const blockedPtlTargets = getBlockedMonitoringPtls();
    const monitoredPtlList = Array.from(new Set([...configuredPtlList, ...blockedPtlTargets]));
    let ptlListSnapshot = monitoredPtlList.slice();

    if (!ptlListSnapshot.length) {
      clientLog('warn', 'dashboard_refresh_skipped_empty_ptl_list');
      if (statusLabel) statusLabel.textContent = t('emptyDashboardHint');
      showToast(t('emptyDashboardHint'), 'error');
      setDashboardRefreshOutcome('failed', 'empty_ptl_list');
      return;
    }

    const authBlock = getAuthTokenBlock(DASHBOARD_MIN_TOKEN_TTL_SEC);
    if (authBlock.blocked) {
      clientLog('warn', 'dashboard_refresh_skipped_auth', {
        ptlCount: ptlListSnapshot.length,
        reason: authBlock.reason,
        auth: authBlock.info,
        triggerReason,
      });
      if (statusLabel) statusLabel.textContent = authBlock.status;
      showToast(authBlock.toast, 'error');
      setDashboardRefreshOutcome('auth', authBlock.reason);
      return;
    }
    const refreshContext = {
      ffmCenterCode: String(state.ffmCenter || '').trim().toUpperCase(),
      authToken: state.authToken,
    };

    dashboardRefreshInFlight = true;
    if (statusLabel) statusLabel.textContent = '...';
    const startedAt = Date.now();
    const refreshRunId = `${startedAt}-${Math.random().toString(36).slice(2, 8)}`;
    const oldData = JSON.parse(JSON.stringify(state.dashboardData));
    const nextData = {};
    let sourceMode = 'full_scan';
    let statusIndex = null;
    let statusIndexError = null;
    let activeFromShowStations = [];
    let inferredEmptyFromShowStations = [];
    let showStationsInfoByPTL = new Map();

    try {
      statusIndex = await fetchShowStationsStatusIndex(refreshContext);
      if (!statusIndex.candidates.length) {
        throw new Error('Show Stations returned no PTL candidates');
      }

      const monitoredSet = new Set(monitoredPtlList);
      activeFromShowStations = statusIndex.ptls.filter(ptl => monitoredSet.has(ptl));
      const activeSet = new Set(activeFromShowStations);
      showStationsInfoByPTL = new Map(statusIndex.candidates.map(item => [item.ptl, item]));
      inferredEmptyFromShowStations = monitoredPtlList.filter(ptl => {
        return !activeSet.has(ptl);
      });
      ptlListSnapshot = Array.from(new Set([
        ...inferredEmptyFromShowStations,
        ...activeFromShowStations,
        ...blockedPtlTargets,
      ]));
      sourceMode = 'show_stations';
      clientLog('info', 'show_stations_discovery_success', {
        refreshRunId,
        statusUrl: statusIndex.url,
        httpStatus: statusIndex.httpStatus,
        candidates: statusIndex.candidates.length,
        activeCount: activeFromShowStations.length,
        inferredEmptyCount: inferredEmptyFromShowStations.length,
        blockedPtlCount: blockedPtlTargets.length,
        checkCount: ptlListSnapshot.length,
        statusCounts: statusIndex.statusCounts,
        usedUnknownStatusFallback: statusIndex.usedUnknownStatusFallback,
      });
    } catch (err) {
      statusIndexError = err;
      if (isSisuAuthorizationError(err)) {
        if (Number(err.httpStatus) === 401) clearAuthToken('authBridgeTokenRejectedStatus');
        clientLog('warn', 'dashboard_refresh_stopped_auth', {
          refreshRunId,
          phase: 'show_stations',
          httpStatus: err.httpStatus,
          message: err.message,
        });
        if (statusLabel) statusLabel.textContent = t('authDeniedShort');
        showToast(t('authDeniedShort'), 'error');
        setDashboardRefreshOutcome('auth', `show_stations_${err.httpStatus || 'denied'}`);
        dashboardRefreshInFlight = false;
        dashboardRefreshState = null;
        return;
      }
      sourceMode = 'full_scan';
      ptlListSnapshot = monitoredPtlList.slice();
      clientLog('warn', 'show_stations_discovery_failed', {
        refreshRunId,
        statusUrl: buildPTLStatusURL(),
        message: err.message,
        httpStatus: err.httpStatus || null,
        details: err.details || null,
        fallbackPtlCount: ptlListSnapshot.length,
        blockedPtlCount: blockedPtlTargets.length,
      });
    }

    dashboardCheckProgress = {};
    ptlListSnapshot.forEach(ptl => {
      dashboardCheckProgress[ptl] = { status: 'pending' };
    });
    renderDashboardCheckMap();
    let successCount = 0;
    let errorCount = 0;
    const refreshConcurrency = Math.min(DASHBOARD_REFRESH_CONCURRENCY, ptlListSnapshot.length);
    dashboardRefreshState = {
      refreshRunId,
      ptlCount: ptlListSnapshot.length,
      configuredPtlCount: configuredPtlList.length,
      concurrency: refreshConcurrency,
      sourceMode,
      processedCount: 0,
      successCount: 0,
      errorCount: 0,
      startedAt: new Date(startedAt).toISOString(),
      lastPtl: null,
    };
    clientLog('info', 'dashboard_refresh_start', {
      refreshRunId,
      ptlCount: ptlListSnapshot.length,
      configuredPtlCount: configuredPtlList.length,
      concurrency: refreshConcurrency,
      sourceMode,
      statusIndexCount: statusIndex?.candidates?.length || 0,
      statusIndexActiveCount: activeFromShowStations.length,
      inferredEmptyCount: inferredEmptyFromShowStations.length,
      blockedPtlCount: blockedPtlTargets.length,
      statusIndexError: statusIndexError?.message || null,
      ptlFirst: ptlListSnapshot[0] || null,
      ptlLast: ptlListSnapshot[ptlListSnapshot.length - 1] || null,
      apiTemplate: state.apiTemplate,
      statusApi: buildPTLStatusURL(),
      ffmCenter: state.ffmCenter,
      hasAuthToken: Boolean(state.authToken),
      tokenLooksValid: Boolean(normalizeAuthToken(state.authToken)),
      auth: getAuthTokenInfo(state.authToken),
      serverMode: isServerMode(),
      triggerReason,
    });

    const errorSamples = [];
    let processedCount = 0;
    let lastServerPersistAt = 0;
    let firstSuccessPersisted = false;
    let fatalAuthError = null;
    const inferredEmptySet = new Set(inferredEmptyFromShowStations);
    const successfulPtls = new Set();

    const updateRefreshState = (lastPtl = null) => {
      dashboardRefreshState = {
        refreshRunId,
        ptlCount: ptlListSnapshot.length,
        configuredPtlCount: configuredPtlList.length,
        concurrency: refreshConcurrency,
        sourceMode,
        processedCount,
        successCount,
        errorCount,
        startedAt: new Date(startedAt).toISOString(),
        durationMs: Date.now() - startedAt,
        lastPtl: lastPtl || dashboardRefreshState?.lastPtl || null,
      };
    };

    const updateProgressLabel = () => {
      if (statusLabel) {
        statusLabel.textContent = `${t('dashboardChecked')} ${processedCount}/${ptlListSnapshot.length} · ${successCount} OK · ${errorCount} ${t('dashboardErrors')}`;
      }
    };

    const persistProgress = (forceServer = false, lastPtl = null) => {
      if (successCount === 0) {
        updateProgressLabel();
        return;
      }

      state.dashboardData = JSON.parse(JSON.stringify(nextData));
      if (!isServerMode()) safeSetLocalJSON(STORAGE.DASHBOARD_DATA, state.dashboardData);
      const blockedResult = reconcileBlockedReadinessClient({ persist: false, notify: true });
      if (blockedResult.changed) renderBlockedTable();
      renderDashboard();
      updateProgressLabel();

      if (isServerMode() && (forceServer || processedCount - lastServerPersistAt >= 10)) {
        lastServerPersistAt = processedCount;
        clientLog('info', 'dashboard_refresh_progress', {
          refreshRunId,
          processedCount,
          ptlCount: ptlListSnapshot.length,
          configuredPtlCount: configuredPtlList.length,
          concurrency: refreshConcurrency,
          sourceMode,
          successCount,
          errorCount,
          lastPtl: lastPtl || null,
        });
      }
    };

    try {
      const processPTL = async (ptl) => {
        if (fatalAuthError) return;
        const previousBeforeCheck = oldData[ptl] ? JSON.parse(JSON.stringify(oldData[ptl])) : null;
        const checkStartedAt = new Date().toISOString();
        const checkStartedMs = Date.now();
        dashboardCheckProgress[ptl] = {
          status: 'checking',
          startedAt: checkStartedAt,
        };
        renderDashboardCheckMap();
        updateProgressLabel();

        try {
          const rawData = inferredEmptySet.has(ptl)
            ? makeShowStationsMissingPTLEmpty(ptl, previousBeforeCheck, showStationsInfoByPTL.get(ptl), refreshRunId)
            : await fetchPTLData(ptl, refreshContext);
          const data = {
            ...enrichPTLDataWithContinuity(previousBeforeCheck, rawData),
            sourceCenterCode: refreshContext.ffmCenterCode,
          };
          nextData[ptl] = data;
          successfulPtls.add(ptl);
          successCount++;
          dashboardCheckProgress[ptl] = {
            status: data.status === 'empty' ? 'empty' : 'ok',
            message: data.status === 'empty' ? (data.apiMessage || t('statusEmpty')) : t('progressOk'),
            finishedAt: new Date().toISOString(),
          };
          const checkFinishedAt = dashboardCheckProgress[ptl].finishedAt;
          const checkRecord = makePTLCheckRecord({
            refreshRunId,
            ptl,
            previous: previousBeforeCheck,
            current: data,
            startedAt: checkStartedAt,
            finishedAt: checkFinishedAt,
            durationMs: Date.now() - checkStartedMs,
          });
          logPTLCheckHistory(checkRecord, pendingCheckHistoryRecords);
          if (!isServerMode()) createRunnerTaskFromTransition(ptl, previousBeforeCheck, data, refreshRunId);
        } catch (err) {
          const message = err.message || 'Fetch failed';
          const isAuthError = isSisuAuthorizationError(err);
          if (isAuthError) fatalAuthError = err;
          errorCount++;
          if (errorSamples.length < 5) errorSamples.push({ ptl, message });
          clientLog(isAuthError ? 'warn' : 'error', isAuthError ? 'dashboard_refresh_stopped_auth' : 'ptl_fetch_failed', {
            refreshRunId,
            phase: 'ptl_detail',
            ptl,
            message,
            httpStatus: err.httpStatus || null,
          });
          dashboardCheckProgress[ptl] = {
            status: 'error',
            message,
            finishedAt: new Date().toISOString(),
          };
          const failedAt = new Date().toISOString();
          const previous = previousBeforeCheck;
          if (previous && previous.status !== 'error') {
            nextData[ptl] = {
              ...previous,
              stale: true,
              lastError: message,
              lastErrorAt: failedAt,
            };
          } else {
            nextData[ptl] = {
              ptl,
              status: 'error',
              error: message,
              fetchedAt: failedAt,
            };
          }
          const checkRecord = makePTLCheckRecord({
            refreshRunId,
            ptl,
            previous: previousBeforeCheck,
            current: nextData[ptl],
            error: err,
            startedAt: checkStartedAt,
            finishedAt: failedAt,
            durationMs: Date.now() - checkStartedMs,
          });
          logPTLCheckHistory(checkRecord, pendingCheckHistoryRecords);
        }

        processedCount++;
        updateRefreshState(ptl);
        if (successCount > 0) {
          const forceServerPersist = !firstSuccessPersisted || processedCount % 10 === 0;
          persistProgress(forceServerPersist, ptl);
          firstSuccessPersisted = true;
        } else {
          updateProgressLabel();
          renderDashboardCheckMap();
        }
      };

      let nextIndex = 0;
      const workers = Array.from({ length: refreshConcurrency }, async () => {
        while (!fatalAuthError && nextIndex < ptlListSnapshot.length) {
          const ptl = ptlListSnapshot[nextIndex++];
          await processPTL(ptl);
        }
      });
      const workerResults = await Promise.allSettled(workers);
      const rejectedWorker = workerResults.find(result => result.status === 'rejected');
      if (rejectedWorker) {
        throw rejectedWorker.reason instanceof Error
          ? rejectedWorker.reason
          : new Error(String(rejectedWorker.reason || 'Dashboard worker failed'));
      }
      await flushPendingCheckHistoryRecords({ refreshRunId });

      if (fatalAuthError) {
        if (Number(fatalAuthError.httpStatus) === 401) clearAuthToken('authBridgeTokenRejectedStatus');
        state.dashboardData = oldData;
        renderDashboardCheckMap();
        renderDashboard();
        if (statusLabel) statusLabel.textContent = t('authDeniedShort');
        showToast(t('authDeniedShort'), 'error');
        setDashboardRefreshOutcome('auth', `ptl_detail_${fatalAuthError.httpStatus || 'denied'}`);
        return;
      }

      if (successCount === 0 && errorCount > 0) {
        renderDashboard();
        if (statusLabel) statusLabel.textContent = `${ptlListSnapshot.length} PTL · 0 OK · ${errorCount} ${t('dashboardErrors')}`;
        clientLog('error', 'dashboard_refresh_all_failed_preserved', {
          refreshRunId,
          ptlCount: ptlListSnapshot.length,
          configuredPtlCount: configuredPtlList.length,
          concurrency: refreshConcurrency,
          sourceMode,
          errorCount,
          durationMs: Date.now() - startedAt,
          samples: errorSamples,
        });
        showToast(t('dashboardAllFailedPreserved'), 'error');
        setDashboardRefreshOutcome('failed', 'all_ptl_checks_failed');
        return;
      }

      state.dashboardData = nextData;

      // Detect and log PTL changes
      detectPTLChanges(oldData, state.dashboardData);

      if (!isServerMode()) safeSetLocalJSON(STORAGE.DASHBOARD_DATA, state.dashboardData);
      reconcileBlockedReadinessClient({ persist: false, notify: true });
      let autoClosedCount = 0;
      if (isServerMode()) {
        try {
          const refreshResult = await putDashboardRefresh(
            state.dashboardData,
            Array.from(successfulPtls),
            refreshRunId,
          );
          autoClosedCount = applyServerDashboardRefreshResult(refreshResult);
        } catch (err) {
          clientLog('error', 'dashboard_refresh_server_finalize_failed', {
            refreshRunId,
            message: err.message,
          });
          state.dashboardData = oldData;
          renderDashboard();
          showToast(t('dashboardAllFailedPreserved'), 'error');
          setDashboardRefreshOutcome('failed', 'server_finalize_failed');
          return;
        }
      } else {
        autoClosedCount = closeBlockedAfterDashboardChecks(successfulPtls, refreshRunId).closed.length;
      }
      renderBlockedTable();
      renderDashboard();
      const autoClosedStatus = autoClosedCount ? ` · ${t('actionAutoClosed')}: ${autoClosedCount}` : '';
      if (statusLabel) statusLabel.textContent = `${ptlListSnapshot.length} PTL · ${successCount} OK · ${errorCount} ${t('dashboardErrors')}${autoClosedStatus}`;
      clientLog(errorCount ? 'warn' : 'info', 'dashboard_refresh_done', {
        refreshRunId,
        ptlCount: ptlListSnapshot.length,
        configuredPtlCount: configuredPtlList.length,
        concurrency: refreshConcurrency,
        sourceMode,
        statusIndexCount: statusIndex?.candidates?.length || 0,
        statusIndexActiveCount: activeFromShowStations.length,
        inferredEmptyCount: inferredEmptyFromShowStations.length,
        blockedPtlCount: blockedPtlTargets.length,
        successCount,
        errorCount,
        autoClosedCount,
        durationMs: Date.now() - startedAt,
        samples: errorSamples,
      });
      const refreshMessage = errorCount ? `Оновлено ${successCount}, помилок ${errorCount}` : `Оновлено ${successCount} PTL`;
      const closedMessage = autoClosedCount ? ` · ${t('toastBlockedAutoClosed')}: ${autoClosedCount}` : '';
      showToast(`${refreshMessage}${closedMessage}`, errorCount ? 'error' : 'success');
      setDashboardRefreshOutcome(
        errorCount ? 'partial' : 'success',
        errorCount ? 'partial_errors' : null,
        { successful: errorCount === 0 }
      );
      void refreshOpenQuadrantCard();
    } catch (err) {
      const message = err?.message || String(err);
      clientLog('error', 'dashboard_refresh_crashed', {
        refreshRunId,
        message,
        processedCount,
        successCount,
        errorCount,
        durationMs: Date.now() - startedAt,
      });
      if (statusLabel) statusLabel.textContent = `${t('dashboardErrors')}: ${formatShortErrorMessage(message)}`;
      showToast(formatShortErrorMessage(message), 'error');
      setDashboardRefreshOutcome('failed', 'unexpected_refresh_error');
    } finally {
      await flushPendingCheckHistoryRecords({ refreshRunId });
      dashboardRefreshInFlight = false;
      dashboardRefreshState = null;
      renderDashboardFreshness();
    }
  }

  function parseEmptyStationResponse(status, bodyText, ptlName) {
    if (![404, 409].includes(status) || !bodyText) return null;
    try {
      const body = JSON.parse(bodyText);
      const title = String(body.title || '');
      const detail = String(body.detail || '');
      const isEmptyStation = body.code === 40111
        || title === 'ParkingEmptyException'
        || title === 'SortingOperationNotFoundException'
        || body.code === 40401
        || /station\s+.+\s+is\s+empty/i.test(detail);

      if (!isEmptyStation) return null;

      return {
        ptl: ptlName,
        status: 'empty',
        qu: null,
        total: 0,
        sorted: 0,
        totalContainers: 0,
        sortedContainers: 0,
        parkingCode: null,
        msd: null,
        lastActivity: null,
        fetchedAt: new Date().toISOString(),
        apiHttpStatus: status,
        users: [],
        rawUsers: null,
        raw: body,
        apiMessage: detail || title,
      };
    } catch {
      return null;
    }
  }

  /** Attempt real fetch — uses CORS proxy in server mode */
  async function fetchPTLData(ptlName, context = {}) {
    const url = buildAPIURL(ptlName);
    const ffmCenterCode = String(context.ffmCenterCode || state.ffmCenter || '').trim().toUpperCase();
    const authToken = context.authToken || state.authToken;
    let response;

    if (isServerMode()) {
      response = await fetch('/proxy?url=' + encodeURIComponent(url), {
        headers: buildSisuProxyHeaders(authToken, ffmCenterCode)
      });
    } else {
      response = await fetch(url, buildSisuDirectFetchOptions(authToken, ffmCenterCode));
    }

    if (!response.ok) {
      let bodyText = '';
      let details = '';
      try {
        bodyText = await response.text();
        details = bodyText.slice(0, 160).replace(/\s+/g, ' ').trim();
      } catch {
        details = '';
      }

      const emptyStationData = parseEmptyStationResponse(response.status, bodyText, ptlName);
      if (emptyStationData) {
        clientLog('info', 'ptl_api_empty_station', {
          ptl: ptlName,
          status: response.status,
          details: emptyStationData.apiMessage,
        });
        return emptyStationData;
      }

      const message = `HTTP ${response.status}${details ? ': ' + details : ''}`;
      clientLog('warn', 'ptl_api_http_error', { ptl: ptlName, status: response.status, details });
      const err = new Error(message);
      err.httpStatus = response.status;
      err.details = details;
      throw err;
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = await response.json();
      const parsed = parsePTLPage(json, ptlName);
      parsed.apiHttpStatus = response.status;
      return parsed;
    } else {
      const html = await response.text();
      const parsed = parsePTLPage(html, ptlName);
      parsed.apiHttpStatus = response.status;
      return parsed;
    }
  }

  async function testAPIConnection() {
    const statusEl = $('#apiTestStatus');
    const btn = $('#btnTestAPI');
    const authInput = $('#settingsAuthToken');
    const ffmInput = $('#settingsFFMCenter');
    const apiInput = $('#settingsApiTemplate');

    if (authInput) {
      const typedToken = authInput.value.trim();
      if (typedToken && !saveAuthToken(typedToken, 'manual')) {
        warnInvalidAuthToken(statusEl);
        return;
      }
    }
    if (ffmInput) {
      state.ffmCenter = ffmInput.value.trim() || 'ZARAPOL';
      safeSetLocalStorage(STORAGE.FFM_CENTER, state.ffmCenter);
    }
    if (apiInput) {
      state.apiTemplate = apiInput.value.trim() || DEFAULT_API_TEMPLATE;
      if (!state.apiTemplate.includes('{PTL}')) state.apiTemplate = DEFAULT_API_TEMPLATE;
      safeSetLocalStorage(STORAGE.API_TEMPLATE, state.apiTemplate);
      apiInput.value = state.apiTemplate;
    }

    if (!state.authToken) {
      if (statusEl) statusEl.textContent = t('apiNoBearerStatus');
      clientLog('warn', 'api_test_skipped_no_token', { serverMode: isServerMode() });
      showToast(t('apiNoBearerToast'), 'error');
      return;
    }
    const authBlock = getAuthTokenBlock(API_TEST_MIN_TOKEN_TTL_SEC);
    if (authBlock.blocked) {
      if (statusEl) statusEl.textContent = authBlock.status;
      clientLog('warn', 'api_test_skipped_auth', {
        reason: authBlock.reason,
        auth: authBlock.info,
        serverMode: isServerMode(),
      });
      showToast(authBlock.toast, 'error');
      return;
    }

    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = `${t('apiTesting')} PTL...`;
    clientLog('info', 'api_test_start', {
      statusApi: buildPTLStatusURL(),
      ffmCenter: state.ffmCenter,
      hasAuthToken: Boolean(state.authToken),
      tokenLooksValid: Boolean(normalizeAuthToken(state.authToken)),
      auth: getAuthTokenInfo(state.authToken),
      serverMode: isServerMode(),
    });
    try {
      const data = await fetchShowStationsStatusIndex();
      if (statusEl) {
        statusEl.textContent = `OK: ${data.ptls.length} active PTL · ${data.candidates.length} total`;
      }
      clientLog('info', 'api_test_success', {
        activeCount: data.ptls.length,
        candidateCount: data.candidates.length,
        statusCounts: data.statusCounts,
        contract: data.contract || 'generic',
      });
      showToast(t('apiSuccessToast'), 'success');
    } catch (err) {
      const msg = err.message || 'Unknown API error';
      if (statusEl) statusEl.textContent = `${t('apiErrorPrefix')}${msg}`;
      clientLog('error', 'api_test_failed', { message: msg, statusApi: buildPTLStatusURL(), ffmCenter: state.ffmCenter });
      showToast(t('apiErrorPrefix') + msg, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /** Parse HTML or JSON from the PTL page and extract data. */
  function parsePTLPage(data, ptlName) {
    if (data && typeof data === 'object') {
      const ptl = firstDefined(data.sortingStation, data.ptl, data.station, ptlName);
      const qu = firstDefined(data.quadrantCode, data.quadrantLabel, data.quadrant, data.qu);
      const total = firstDefined(data.totalPharmaticSku, data.totalPharmaticAku, data.totalTheoreticSku, data.totalSku, data.totalSkuInSortingOperation, data.totalItems, data.totalProducts, data.totalOrderItems, data.total);
      const sorted = firstDefined(data.sortedSku, data.sortedPharmaticSku, data.sortedAku, data.totalUsersClassifiedSku, data.sortedItems, data.sortedProducts, data.sortedOrderItems, data.sorted, 0);
      const totalContainers = firstDefined(data.totalContainers, data.totalContainer, data.containersTotal);
      const sortedContainers = firstDefined(data.sortedContainers, data.sortedContainer, data.sortingContainer, data.containersSorted);
      const totalOrders = firstDefined(data.totalOrder, data.totalOrders, data.orderCount, data.ordersCount);
      const assignedWalls = firstDefined(data.assignedWall, data.assignedWalls, data.wallCount);
      const parkingCode = firstDefined(data.parkingCode, data.parking, data.parkingName, data.parkingStation, data.pk);
      const containers = normalizePTLContainers(data.containerInfo);
      
      const msdRaw = firstDefined(data.maxPackingDate, data.maximumPackingDate, data.msd, data.deadline);
      const msd = normalizeDate(msdRaw);
      
      const lastActivityRaw = firstDefined(data.lastEntryStateUpdate, data.lastMovementDate, data.lastUpdateDate, data.lastUserUpdateDate, data.updatedAt);
      const lastActivity = normalizeDate(lastActivityRaw);

      let status = 'empty';
      const apiStatus = (data.sortingStationStatus || '').toUpperCase();
      
      if (apiStatus === 'SORTING' || apiStatus === 'SORTED') {
        status = 'active';
      } else if (apiStatus === 'EMPTY') {
        status = 'empty';
      } else if (apiStatus === 'STOP' || apiStatus === 'PAUSE' || apiStatus === 'IDLE') {
        status = 'idle';
      } else if (total && total > 0) {
        status = 'active';
      }

      const users = extractUsers(data);

      return {
        ptl: ptl,
        qu: qu,
        msd: msd,
        total: total,
        sorted: sorted,
        totalContainers: totalContainers,
        sortedContainers: sortedContainers,
        totalOrders: totalOrders,
        assignedWalls: assignedWalls,
        parkingCode: parkingCode,
        rawStatus: apiStatus || null,
        packingRequestState: data.packingRequestState || null,
        packingDateStatus: data.packingDateStatus || null,
        allContainersInSorting: data.allContainersInSorting ?? null,
        totalUsersClassifiedSku: data.totalUsersClassifiedSku ?? null,
        assignedSku: data.assignedSku ?? null,
        containers,
        containerStatusCounts: countPTLContainerStatuses(containers),
        status: status,
        lastActivity: status === 'empty' ? null : lastActivity,
        fetchedAt: new Date().toISOString(),
        users: users,
        rawUsers: data.users || data.sorters || data.operators || null,
        raw: compactRawPTLData(data),
      };
    }

    // Fallback: Parse HTML
    const parser = new DOMParser();
    const doc = parser.parseFromString(data, 'text/html');

    const msdEl = doc.querySelector('[data-field="msd"], .msd-value, .shipping-date');
    const totalEl = doc.querySelector('[data-field="total"], .total-items, .item-count');
    const sortedEl = doc.querySelector('[data-field="sorted"], .sorted-items, .sorted-count');
    const statusEl = doc.querySelector('[data-field="status"], .sort-status');
    const quEl = doc.querySelector('[data-field="qu"], .quadrant-code, .qu-value');

    const msdText = msdEl?.textContent?.trim();
    const total = parseInt(totalEl?.textContent?.trim()) || null;
    const quText = quEl?.textContent?.trim() || null;
    const sorted = parseInt(sortedEl?.textContent?.trim()) || null;

    let status = 'empty';
    if (statusEl) {
      const raw = statusEl.textContent.trim().toLowerCase();
      if (raw.includes('sort') || raw.includes('сорт') || raw.includes('activ')) {
        status = 'active';
      } else if (raw.includes('stop') || raw.includes('стоп') || raw.includes('pause')) {
        status = 'idle';
      }
    } else if (total && total > 0) {
      status = 'active';
    }

    return {
      ptl: ptlName,
      qu: quText,
      msd: msdText ? new Date(msdText).toISOString() : null,
      total: total,
      sorted: sorted,
      status: status,
      lastActivity: null,
      fetchedAt: new Date().toISOString(),
    };
  }

  function extractUsers(data) {
    const candidates = [
      data.users,
      data.sorters,
      data.operators,
      data.operatorUsers,
      data.assignedUsers,
      data.currentUsers,
      data.sortingUsers,
      data.userLogins,
    ];
    const result = [];

    function add(value) {
      if (!value) return;
      if (Array.isArray(value)) {
        value.forEach(add);
        return;
      }
      if (typeof value === 'object') {
        add(value.login || value.user || value.username || value.userName || value.operator || value.operatorLogin || value.code);
        return;
      }
      const text = String(value).trim();
      if (text && !result.includes(text)) result.push(text);
    }

    candidates.forEach(add);
    return result;
  }

  function normalizePTLContainers(value) {
    if (!Array.isArray(value)) return [];
    return value.map(item => {
      if (!item || typeof item !== 'object') {
        const id = String(item || '').trim();
        return id ? { id, status: null, inSortingStation: null } : null;
      }
      const id = firstDefined(item.id, item.containerId, item.containerCode, item.code, item.label, item.name);
      const normalizedId = id == null ? '' : String(id).trim();
      if (!normalizedId) return null;
      return {
        id: normalizedId,
        status: item.status || null,
        inSortingStation: item.inSortingStation ?? null,
      };
    }).filter(Boolean);
  }

  function countPTLContainerStatuses(containers) {
    if (!Array.isArray(containers) || !containers.length) return null;
    return containers.reduce((acc, container) => {
      const key = String(container.status || 'unknown').toLowerCase();
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});
  }

  function compactRawPTLData(data) {
    return {
      sortingStation: data.sortingStation,
      sortingStationStatus: data.sortingStationStatus,
      quadrantCode: data.quadrantCode,
      quadrantLabel: data.quadrantLabel,
      parkingCode: data.parkingCode || data.parking || data.parkingName || data.pk,
      maxPackingDate: data.maxPackingDate,
      lastEntryStateUpdate: data.lastEntryStateUpdate,
      lastUserUpdateDate: data.lastUserUpdateDate,
      sortedAku: data.sortedAku,
      totalPharmaticAku: data.totalPharmaticAku,
      totalPharmaticSku: data.totalPharmaticSku,
      sortedSku: data.sortedSku,
      sortedPharmaticSku: data.sortedPharmaticSku,
      totalTheoreticSku: data.totalTheoreticSku,
      totalSku: data.totalSku,
      totalUsersClassifiedSku: data.totalUsersClassifiedSku,
      sortedContainers: data.sortedContainers,
      sortingContainer: data.sortingContainer,
      totalContainers: data.totalContainers,
      totalContainer: data.totalContainer,
      totalOrder: data.totalOrder,
      assignedWall: data.assignedWall,
      allContainersInSorting: data.allContainersInSorting,
      packingDateStatus: data.packingDateStatus,
      assignedSku: data.assignedSku,
      packingRequestState: data.packingRequestState,
      containerInfo: normalizePTLContainers(data.containerInfo),
      users: data.users,
      sorters: data.sorters,
      operators: data.operators,
    };
  }

  function firstDefined(...values) {
    return values.find(value => value !== undefined && value !== null);
  }

  function normalizeDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return isNaN(date.getTime()) ? null : date.toISOString();
  }

  /** Generate realistic mock data for demo purposes, respecting blocked items */
  function generateMockData(ptlName) {
    // If this PTL is currently in our blocked list, sync its data!
    const blockedMatch = state.blocked.find(b => b.ptl === ptlName);
    if (blockedMatch) {
      const total = (blockedMatch.qty || 100) + Math.floor(Math.random() * 150) + 50;
      const sorted = Math.floor(total * 0.4); // e.g. 40% sorted
      const activityAgo = Math.random() * 8 * 60000; // last active < 8 mins ago
      const lastActivity = new Date(Date.now() - activityAgo);
      return {
        ptl: ptlName,
        qu: blockedMatch.qu || `QU000${Math.floor(10000 + Math.random() * 90000)}`,
        msd: blockedMatch.msd,
        total: total,
        sorted: sorted,
        status: 'active',
        lastActivity: lastActivity.toISOString(),
        fetchedAt: new Date().toISOString(),
      };
    }

    const rand = Math.random();

    // ~20% chance PTL is empty
    if (rand < 0.2) {
      return {
        ptl: ptlName,
        qu: null,
        msd: null,
        total: null,
        sorted: null,
        status: 'empty',
        lastActivity: null,
        fetchedAt: new Date().toISOString(),
      };
    }

    // Generate random MSD (between -1 hour and +18 hours from now)
    const msdOffset = (Math.random() * 19 - 1) * 3600 * 1000; // -1h to +18h
    const msd = new Date(Date.now() + msdOffset);

    // Random totals
    const total = Math.floor(Math.random() * 800) + 100;
    const sorted = Math.floor(Math.random() * total);

    // Random last activity (between 0 and 60 minutes ago)
    const activityAgo = Math.random() * 60 * 60 * 1000; // 0 to 60 min ago
    const lastActivity = new Date(Date.now() - activityAgo);

    // Status based on activity
    let status = 'active';
    if (activityAgo > 30 * 60 * 1000) status = 'idle'; // 30+ min idle

    return {
      ptl: ptlName,
      qu: `QU000${Math.floor(10000 + Math.random() * 90000)}`,
      msd: msd.toISOString(),
      total: total,
      sorted: sorted,
      status: status,
      lastActivity: lastActivity.toISOString(),
      fetchedAt: new Date().toISOString(),
    };
  }

  // ============================================
  // Periodic MSD re-coloring (every 30s)
  // ============================================
  function startMSDUpdater() {
    setInterval(() => {
      renderBlockedTable();
      renderDashboardFreshness();
      // Also re-render dashboard cards for MSD color updates
      if (state.ptlList.length > 0 && Object.keys(state.dashboardData).length > 0) {
        renderDashboard();
      }
    }, 30000); // every 30 seconds
  }

  // ============================================
  // Keyboard Shortcuts
  // ============================================
  function initKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      // Escape closes modals
      if (e.key === 'Escape') {
        $$('.modal-overlay.open').forEach(m => m.classList.remove('open'));
      }
      // Ctrl+N opens add modal
      if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
        e.preventDefault();
        $('#btnAddEntry').click();
      }
    });
  }

  // ============================================
  // Smart Prepopulate Logic
  // ============================================
  function checkFirstLoadAndPrepopulate() {
    const prepopulated = localStorage.getItem('qulista_prepopulated') === 'true';
    if (prepopulated) return;

    // 1. Generate PTL List (PTL001A to PTL130A)
    const ptlList = [];
    for (let i = 1; i <= 130; i++) {
      ptlList.push('PTL' + String(i).padStart(3, '0') + 'A');
    }
    state.ptlList = ptlList;
    saveJSON(STORAGE.PTL_LIST, ptlList);

    // Operational current state must come only from the first live run.
    state.dashboardData = {};
    safeRemoveLocalStorage(STORAGE.DASHBOARD_DATA);
    safeSetLocalStorage('qulista_prepopulated', 'true');
  }

  // ============================================
  // Init
  // ============================================
  async function init() {
    initAuthBridge();
    // В серверному режимі — завантажуємо спільні дані з сервера
    if (isServerMode()) {
      const hasServerAccess = await ensureServerAccess();
      if (!hasServerAccess) return;
      await loadFromServer();
      await loadParkingState();
      safeRemoveLocalStorage(STORAGE.DASHBOARD_DATA);
      // state вже оновлено з сервера — не читаємо знову з localStorage
    } else {
      // Локальний режим (file://) — читаємо з localStorage
      state.blocked = normalizeBlockedEntriesClient(loadJSON(STORAGE.BLOCKED, state.blocked));
      state.ptlList = loadJSON(STORAGE.PTL_LIST, state.ptlList);
      state.dashboardData = {};
      safeRemoveLocalStorage(STORAGE.DASHBOARD_DATA);
      state.runnerTasks = loadJSON(STORAGE.RUNNER_TASKS, state.runnerTasks);
      state.assignment = normalizeAssignmentStateClient(loadJSON(STORAGE.ASSIGNMENT, state.assignment));
      const staleDashboardReason = getStaleDashboardReason(state.dashboardData);
      if (staleDashboardReason) {
        clearDashboardData('file_' + staleDashboardReason);
      }
      reconcileBlockedReadinessClient({ persist: true, notify: false });
    }
    // Prepopulate тільки якщо немає жодних даних (ні на сервері, ні в localStorage)
    const hasData = state.blocked.length > 0 || state.ptlList.length > 0;
    if (!hasData) {
      checkFirstLoadAndPrepopulate();
    }

    initTabs();
    initAddEntryModal();
    initLinkModal();
    initClearAll();
    initSettings();
    initGridScale();
    initRunnerTab();
    initAssignmentTab();
    initAutoRefresh();
    initKeyboardShortcuts();

    // Bind language switcher
    const langSelect = $('#langSelect');
    if (langSelect) {
      langSelect.value = state.lang;
      langSelect.addEventListener('change', () => {
        state.lang = langSelect.value;
        safeSetLocalStorage(STORAGE.LANG, state.lang);
        translateUI();
        updateAutoRefreshTimerDisplay();
        renderDashboardFreshness();
      });
    }

    // Run initial UI translation
    translateUI();

    // Bind refresh button
    const refreshAllButton = $('#btnRefreshAll');
    if (refreshAllButton) {
      refreshAllButton.addEventListener('click', () => {
        clientLog('info', 'dashboard_refresh_button_clicked');
        requestDashboardRefresh('manual_button');
        requestParkingRefresh('manual_button');
      });
    }

    // Render initial data
    renderBlockedTable();
    renderDashboard();
    renderRunnerTasks();
    renderAssignment();

    // Start clock
    updateClock();
    setInterval(updateClock, 1000);

    // Start MSD color updater
    startMSDUpdater();

    // Start periodic server sync for multi-user updates
    startServerSync();

    // Show the server address inside Settings when running through the server
    initServerConnectionSettings();

    // Init history tab
    initHistoryTab();

    appReady = true;
    startParkingAutoRefresh();

    // Автооновлення дашборду при запуску — якщо є токен і список PTL
    if (isServerMode() && state.authToken) {
      if (state.ptlList.length > 0) {
        setTimeout(() => requestDashboardRefresh('startup'), 500);
      }
      setTimeout(() => requestParkingRefresh('startup'), 700);
    } else if (dashboardRefreshRequested) {
      setTimeout(() => requestDashboardRefresh(dashboardRefreshRequestedReason || 'queued'), 0);
    }
    if (parkingRefreshRequested && !state.authToken) {
      parkingRefreshRequested = false;
      parkingRefreshRequestedReason = null;
    }

    console.log('QuLISTA initialized ✓');
    if (isServerMode()) {
      console.log('🌐 Server mode — shared data enabled');
    }
    document.documentElement.dataset.qulistaReady = 'true';
    if (isServerMode()) scheduleLegacyBrowserHistoryMigration();
  }

  // ============================================
  // History Tab
  // ============================================
  const HISTORY_PAGE_SIZE = 50;
  const HISTORY_STREAMS = {
    notes: { endpoint: '/api/history/notes', storageKey: 'qulista_history_notes' },
    blocked: { endpoint: '/api/history/blocked', storageKey: 'qulista_history_blocked' },
    ptl: { endpoint: '/api/history/ptl', storageKey: 'qulista_history_ptl' },
    checks: { endpoint: '/api/history/checks', storageKey: 'qulista_history_checks' },
    sessions: { endpoint: '/api/history/sessions', storageKey: 'qulista_history_sessions' },
    assignment: { endpoint: '/api/history/assignment', storageKey: null },
  };
  let historyPageIndex = 0;
  let historyHasNextPage = false;
  let historyRenderVersion = 0;
  let historyLoadKey = null;
  let historyLoadPromise = null;
  let historyAbortController = null;
  let historySearchTimer = null;
  let historyCacheGeneration = 0;
  const historyPageCache = new Map();

  function isHistoryTabActive() {
    const panel = $('#tab-history');
    return Boolean(panel && !panel.hidden && panel.classList.contains('active'));
  }

  function updateHistoryPaginationControls() {
    const previous = $('#btnHistoryPrev');
    const next = $('#btnHistoryNext');
    const label = $('#historyPageLabel');
    if (previous) previous.disabled = historyPageIndex <= 0;
    if (next) next.disabled = !historyHasNextPage;
    if (label) label.textContent = `${t('historyPage')} ${historyPageIndex + 1}`;
  }

  function invalidateHistoryCache({ abortActive = false } = {}) {
    historyPageCache.clear();
    historyCacheGeneration++;
    if (!abortActive) return;
    historyAbortController?.abort();
    historyAbortController = null;
    historyLoadKey = null;
    historyLoadPromise = null;
  }

  function historyStreamsForFilter(filterType) {
    return filterType === 'all'
      ? Object.keys(HISTORY_STREAMS)
      : (HISTORY_STREAMS[filterType] ? [filterType] : Object.keys(HISTORY_STREAMS));
  }

  function emptyHistoryData() {
    return Object.fromEntries(Object.keys(HISTORY_STREAMS).map(stream => [stream, []]));
  }

  function historyRecordMatchesSearch(record, searchQuery) {
    if (!searchQuery) return true;
    const text = [
      record.ptl,
      record.qu,
      record.msd,
      record.status,
      record.result,
      record.event,
      record.error,
      record.message,
      record.apiMessage,
      record.author,
      record.target,
      record.text,
      record.note,
      record.refId,
      record.sorterPrz,
      record.orderId,
      record.action,
      record.reason,
      record.physicalPtl,
      record.missingQty,
      record.completedBy,
      record.issueBy,
      record.issueReason,
      record.previousQu,
      ...(Array.isArray(record.users) ? record.users : []),
      ...(Array.isArray(record.previousUsers) ? record.previousUsers : []),
    ].filter(Boolean).join(' ').toUpperCase();
    return text.includes(searchQuery);
  }

  function localHistoryRecords(stream) {
    if (stream === 'assignment') {
      return normalizeAssignmentStateClient(loadJSON(STORAGE.ASSIGNMENT, state.assignment)).events || [];
    }
    return loadJSON(HISTORY_STREAMS[stream].storageKey, []);
  }

  function loadLocalHistoryPage(streams, searchQuery, offset) {
    const data = emptyHistoryData();
    let hasNext = false;
    for (const stream of streams) {
      const records = localHistoryRecords(stream)
        .filter(record => historyRecordMatchesSearch(record, searchQuery))
        .sort((a, b) => new Date(b.timestamp || b.createdAt || 0) - new Date(a.timestamp || a.createdAt || 0));
      const page = records.slice(offset, offset + HISTORY_PAGE_SIZE + 1);
      if (page.length > HISTORY_PAGE_SIZE) hasNext = true;
      data[stream] = page.slice(0, HISTORY_PAGE_SIZE);
    }
    return { data, hasNext };
  }

  async function loadHistoryPage(filterType, searchQuery, { refresh = false } = {}) {
    const streams = historyStreamsForFilter(filterType);
    const offset = historyPageIndex * HISTORY_PAGE_SIZE;
    const mode = isServerMode() ? 'server' : 'local';
    const cacheKey = [mode, filterType, historyPageIndex, searchQuery].join('|');

    if (historyLoadPromise && historyLoadKey === cacheKey) return historyLoadPromise;
    if (!refresh && historyPageCache.has(cacheKey)) return historyPageCache.get(cacheKey);

    if (historyLoadPromise && historyLoadKey !== cacheKey) historyAbortController?.abort();
    const controller = new AbortController();
    const cacheGeneration = historyCacheGeneration;
    historyAbortController = controller;
    historyLoadKey = cacheKey;

    const promise = (async () => {
      let page;
      let cacheable = true;
      if (!isServerMode()) {
        page = loadLocalHistoryPage(streams, searchQuery, offset);
      } else {
        try {
          const entries = await Promise.all(streams.map(async stream => {
            const params = new URLSearchParams({
              limit: String(HISTORY_PAGE_SIZE + 1),
              offset: String(offset),
            });
            if (searchQuery) params.set('q', searchQuery);
            const response = await fetch(`${HISTORY_STREAMS[stream].endpoint}?${params}`, {
              cache: 'no-store',
              signal: controller.signal,
            });
            if (!response.ok) throw new Error(`${HISTORY_STREAMS[stream].endpoint} ${response.status}`);
            const records = await response.json();
            if (!Array.isArray(records)) throw new Error(`${HISTORY_STREAMS[stream].endpoint} returned invalid history`);
            return [stream, records];
          }));
          const data = emptyHistoryData();
          let hasNext = false;
          for (const [stream, records] of entries) {
            if (records.length > HISTORY_PAGE_SIZE) hasNext = true;
            data[stream] = records.slice(0, HISTORY_PAGE_SIZE);
          }
          page = { data, hasNext };
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          clientLog('error', 'history_page_load_failed', { message: error.message, filterType, page: historyPageIndex + 1 });
          page = loadLocalHistoryPage(streams, searchQuery, offset);
          cacheable = false;
        }
      }

      if (cacheable && cacheGeneration === historyCacheGeneration) {
        historyPageCache.set(cacheKey, page);
        if (historyPageCache.size > 12) historyPageCache.delete(historyPageCache.keys().next().value);
      }
      return page;
    })();

    historyLoadPromise = promise;
    try {
      return await promise;
    } finally {
      if (historyLoadPromise === promise) {
        historyLoadPromise = null;
        historyLoadKey = null;
        historyAbortController = null;
      }
    }
  }

  function initHistoryTab() {
    const filterEl = $('#historyTypeFilter');
    const searchEl = $('#historySearch');
    const exportBtn = $('#btnExportHistory');
    const refreshBtn = $('#btnRefreshHistory');
    const previousBtn = $('#btnHistoryPrev');
    const nextBtn = $('#btnHistoryNext');
    const noteAuthor = $('#historyNoteAuthor');
    const noteText = $('#historyNoteText');
    const addNoteBtn = $('#btnAddHistoryNote');
    const quadrantLookupForm = $('#quadrantLookupForm');
    if (!filterEl) return;

    filterEl.addEventListener('change', () => {
      historyPageIndex = 0;
      historyHasNextPage = false;
      syncHistorySubtabs(filterEl.value);
      renderHistory({ refresh: true });
    });
    searchEl?.addEventListener('input', () => {
      clearTimeout(historySearchTimer);
      historyPageIndex = 0;
      historyHasNextPage = false;
      historySearchTimer = setTimeout(() => renderHistory({ refresh: true }), 250);
    });
    exportBtn?.addEventListener('click', exportHistory);
    refreshBtn?.addEventListener('click', () => {
      invalidateHistoryCache({ abortActive: true });
      renderHistory({ refresh: true });
    });
    previousBtn?.addEventListener('click', () => {
      if (historyPageIndex <= 0) return;
      historyPageIndex -= 1;
      historyHasNextPage = false;
      renderHistory();
    });
    nextBtn?.addEventListener('click', () => {
      if (!historyHasNextPage) return;
      historyPageIndex += 1;
      historyHasNextPage = false;
      renderHistory();
    });
    document.querySelectorAll('.history-subtab').forEach(btn => {
      btn.addEventListener('click', () => setHistoryFilter(btn.dataset.historyFilter || 'all'));
    });
    if (noteAuthor) {
      noteAuthor.value = localStorage.getItem(STORAGE.HISTORY_NOTE_AUTHOR) || '';
      noteAuthor.addEventListener('input', () => {
        safeSetLocalStorage(STORAGE.HISTORY_NOTE_AUTHOR, noteAuthor.value.trim());
      });
    }
    addNoteBtn?.addEventListener('click', addHistoryNote);
    noteText?.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') addHistoryNote();
    });
    quadrantLookupForm?.addEventListener('submit', event => {
      event.preventDefault();
      searchQuadrantCard();
    });

    updateHistoryPaginationControls();
  }

  function quadrantStageLabel(stage) {
    const labels = state.lang === 'pl' ? {
      picking: 'Pickowanie', moving: 'Kontenery w drodze', parked: 'Zaparkowano', ready: 'Gotowy',
      queued: 'W kolejce ręcznej', issued: 'Wydano sorterowi', sorting: 'Sortowanie na PTL',
      blocked: 'Zablokowany', ready_for_resort: 'Gotowy do ponownego sortowania',
      finished: 'Zakończono obserwacyjnie', completed_manual: 'Zakończono ręcznie', unknown: 'Nieznany',
    } : {
      picking: 'Пікується', moving: 'Контейнери їдуть', parked: 'Запарковано', ready: 'Готовий',
      queued: 'У ручній черзі', issued: 'Видано сортеру', sorting: 'Сортується на PTL',
      blocked: 'Заблоковано', ready_for_resort: 'Готовий до досортування',
      finished: 'Завершено за спостереженням', completed_manual: 'Завершено вручну', unknown: 'Невідомо',
    };
    return labels[stage] || stage || labels.unknown;
  }

  function quadrantEventLabel(type) {
    const labels = state.lang === 'pl' ? {
      pk_baseline_observed: 'Pierwsza obserwacja PK po uruchomieniu',
      pk_first_observed: 'Kwadrant pojawił się na PK',
      pk_changed: 'Kwadrant zmienił PK',
      container_picked: 'Kontener pobrany',
      parked_containers_added: 'Nowe zaparkowane kontenery',
      parking_phase_changed: 'Zmiana fazy PK',
      picking_progress_changed: 'Zmiana postępu pickowania',
      container_flow_changed: 'Zmiana drogi kontenerów',
      candidate_ready: 'Kandydat gotowy', pk_left_runner: 'Kwadrant zniknął z Runnera',
      queue_added_manual: 'Dodano ręcznie do kolejki', queue_moved_manual: 'Zmieniono pozycję kolejki',
      queue_removed_manual: 'Usunięto z kolejki', issued_to_sorter: 'Wydano sorterowi',
      assignment_released: 'Zwolniono wydanie', assignment_completed_manual: 'Zakończono ręcznie',
      ptl_baseline_observed: 'Pierwsza obserwacja PTL po uruchomieniu',
      ptl_first_observed: 'Sortowanie zauważone na PTL', sorting_progress_changed: 'Zmiana postępu sortowania',
      sorting_users_changed: 'Zmiana sorterów na PTL', sorting_finished_observed: 'Zakończenie zaobserwowane',
      msd_changed: 'Zmiana MSD', blocked_added: 'Dodano blokadę', blocked_updated: 'Zmieniono blokadę',
      blocked_ready_for_resort: 'Kontenery dojechały', blocked_closed_auto: 'Blokada zamknięta automatycznie',
      blocked_closed_manual: 'Blokada zamknięta ręcznie',
    } : {
      pk_baseline_observed: 'Перше спостереження PK після запуску',
      pk_first_observed: 'Квадрант зʼявився на PK',
      pk_changed: 'Квадрант змінив PK',
      container_picked: 'Контейнер підібрано',
      parked_containers_added: 'Додались запарковані контейнери',
      parking_phase_changed: 'Змінилась фаза PK',
      picking_progress_changed: 'Змінився прогрес пікування',
      container_flow_changed: 'Змінився рух контейнерів',
      candidate_ready: 'Кандидат готовий', pk_left_runner: 'Квадрант зник з Runner',
      queue_added_manual: 'Додано вручну до черги', queue_moved_manual: 'Змінено місце в черзі',
      queue_removed_manual: 'Прибрано з черги', issued_to_sorter: 'Видано сортеру',
      assignment_released: 'Видачу звільнено', assignment_completed_manual: 'Завершено вручну',
      ptl_baseline_observed: 'Перше спостереження PTL після запуску',
      ptl_first_observed: 'Сортування помічено на PTL', sorting_progress_changed: 'Змінився прогрес сортування',
      sorting_users_changed: 'Змінились сортери на PTL', sorting_finished_observed: 'Завершення зафіксовано',
      msd_changed: 'Змінився MSD', blocked_added: 'Квадрант заблоковано', blocked_updated: 'Блокування змінено',
      blocked_ready_for_resort: 'Контейнери доїхали', blocked_closed_auto: 'Блокування закрито автоматично',
      blocked_closed_manual: 'Блокування закрито вручну',
    };
    return labels[type] || type || '—';
  }

  function quadrantEventDetails(event) {
    const payload = event?.payload && typeof event.payload === 'object' ? event.payload : {};
    const parts = [];
    if (Array.isArray(payload.addedContainers) && payload.addedContainers.length) {
      parts.push(`${t('quadrantCardContainers')}: ${payload.addedContainers.join(', ')}`);
    }
    if (payload.containerId) parts.push(String(payload.containerId));
    if (payload.beforeCount != null || payload.afterCount != null) {
      parts.push(`${payload.beforeCount ?? '—'} → ${payload.afterCount ?? '—'} / ${payload.totalContainers ?? '—'}`);
    }
    if (payload.from != null || payload.to != null) parts.push(`${payload.from ?? '—'} → ${payload.to ?? '—'}`);
    if (payload.before && payload.after) {
      const before = payload.before.sorted ?? payload.before.transit?.length ?? '—';
      const after = payload.after.sorted ?? payload.after.transit?.length ?? '—';
      parts.push(`${before} → ${after}`);
    }
    const detailLabels = state.lang === 'pl' ? {
      fresh_checked_empty: 'świeża kontrola potwierdziła pusty PTL',
      ptl_replaced_by_another_quadrant: 'PTL zajęty przez inny kwadrant',
      clear_all: 'ręczne wyczyszczenie listy',
    } : {
      fresh_checked_empty: 'свіжа перевірка підтвердила порожній PTL',
      ptl_replaced_by_another_quadrant: 'PTL зайняв інший квадрант',
      clear_all: 'список очищено вручну',
    };
    if (payload.finishEvidence) parts.push(detailLabels[payload.finishEvidence] || String(payload.finishEvidence));
    if (payload.reason) {
      parts.push(detailLabels[payload.reason]
        || (['missing_items', 'container_not_parked', 'container_missing'].includes(payload.reason)
          ? blockedReasonLabel(payload.reason)
          : String(payload.reason)));
    }
    if (payload.missingQty != null) parts.push(`${t('quadrantCardMissing')}: ${payload.missingQty}`);
    if (event.timePrecision === 'interval' && event.intervalStartedAt) {
      parts.push(`${formatDateTime(event.intervalStartedAt)} — ${formatDateTime(event.observedAt)}`);
    } else if (event.occurredAt) {
      const marker = event.timePrecision === 'source' ? t('quadrantCardSourceTime') : '≈';
      parts.push(`${marker} ${formatDateTime(event.occurredAt)}`);
    }
    return parts.join(' · ');
  }

  function clearQuadrantCardDisplay(message = '', options = {}) {
    const card = $('#quadrantCard');
    const results = $('#quadrantLookupResults');
    const status = $('#quadrantLookupStatus');
    if (options.cancelPending !== false) quadrantCardRequestVersion++;
    state.quadrantCardData = null;
    if (card) {
      card.hidden = true;
      card.innerHTML = '';
    }
    if (results) results.innerHTML = '';
    if (status) status.textContent = message;
  }

  function acceptQuadrantResponseRuntime(runtimeId, runtimeAtStart) {
    const responseRuntimeId = String(runtimeId || '').trim();
    if (!responseRuntimeId) return false;
    if (runtimeAtStart && state.serverRuntimeId !== runtimeAtStart && responseRuntimeId !== state.serverRuntimeId) {
      return false;
    }
    acceptServerRuntime(responseRuntimeId);
    return state.serverRuntimeId === responseRuntimeId;
  }

  function renderQuadrantCard(data, options = {}) {
    const card = $('#quadrantCard');
    const status = $('#quadrantLookupStatus');
    const results = $('#quadrantLookupResults');
    if (!card) return;
    const live = data?.live || {};
    const parking = (live.parkingFresh ?? (live.fresh && Boolean(live.parking))) ? (live.parking || null) : null;
    const ptl = (live.ptlFresh ?? (live.fresh && Boolean(live.ptl))) ? (live.ptl || null) : null;
    const summary = data?.summary || {};
    const containers = parking
      ? `${parking.containersReady ?? 0}/${parking.containersTotal ?? '—'} · ${t('quadrantCardTransit')} ${parking.containersInTransit ?? 0} · ${t('quadrantCardWay')} ${parking.containersInWay ?? 0}`
      : '—';
    const sorters = Array.isArray(data?.sorters) ? data.sorters : [];
    const sorterText = sorters.length
      ? sorters.map(sorter => {
        const login = sorter.poz || sorter.login || '—';
        return sorter.rfid ? `${login} ↔ ${sorter.rfid}` : login;
      }).join(' · ')
      : '—';
    const blocked = data?.blocked;
    const timeline = Array.isArray(data?.timeline) ? data.timeline : [];
    const durableBlockedStage = blocked ? (blocked.readyForResort ? 'ready_for_resort' : 'blocked') : null;
    const stage = durableBlockedStage || (live.fresh ? live.stage : null) || summary.lastRecordedStage || 'unknown';
    const displayPk = live.fresh ? (parking?.pc || '—') : (summary.pk || '—');
    const displayPtl = live.fresh ? (ptl?.ptl || '—') : (summary.ptl || '—');
    const displayMsd = live.fresh
      ? (parking?.msd || ptl?.msd || null)
      : (summary.msd || null);
    state.quadrantCardData = data;
    card.innerHTML = `
      <div class="quadrant-card__header">
        <div>
          <h3 class="quadrant-card__title" id="quadrantCardTitle" tabindex="-1">${escapeHtml(data.qu || '')}</h3>
          <div class="quadrant-card__freshness">${escapeHtml(live.fresh ? t('quadrantCardLive') : t('quadrantCardHistorical'))}</div>
        </div>
        <span class="history-badge ${live.fresh ? 'history-badge--ok' : 'history-badge--status'}">${escapeHtml(quadrantStageLabel(stage))}</span>
      </div>
      <div class="quadrant-card__summary">
        <div class="quadrant-card__fact"><span>${escapeHtml(t('quadrantCardLastStage'))}</span><strong>${escapeHtml(quadrantStageLabel(stage))}</strong></div>
        <div class="quadrant-card__fact"><span>PK</span><strong>${escapeHtml(displayPk)}</strong></div>
        <div class="quadrant-card__fact"><span>PTL</span><strong>${escapeHtml(displayPtl)}</strong></div>
        <div class="quadrant-card__fact"><span>MSD</span><strong>${escapeHtml(displayMsd ? formatDateTime(displayMsd) : '—')}</strong></div>
        <div class="quadrant-card__fact"><span>${escapeHtml(t('quadrantCardContainers'))}</span><strong>${escapeHtml(containers)}</strong></div>
      </div>
      <div class="quadrant-card__people"><strong>${escapeHtml(t('quadrantCardSorters'))}:</strong> ${escapeHtml(sorterText)}</div>
      ${blocked ? `<div class="quadrant-card__blocked"><strong>${escapeHtml(t('quadrantCardBlocked'))}:</strong> ${escapeHtml(blockedReasonLabel(blocked.reason))} · ${escapeHtml(blocked.physicalPtl || blocked.ptl || '—')}${blocked.readyForResort ? ` · ${escapeHtml(t('blockedReadyForResort'))}` : ''}</div>` : ''}
      <h4>${escapeHtml(t('quadrantCardTimeline'))}</h4>
      ${timeline.length ? `<ol class="quadrant-timeline">${timeline.map(event => {
        const locations = [event.pk, event.ptl].filter(Boolean).join(' → ');
        const actors = Array.from(new Set([event.poz, ...(event.actors || [])].filter(Boolean))).join(', ');
        const details = quadrantEventDetails(event);
        return `<li class="quadrant-timeline__item">
          <div class="quadrant-timeline__meta">${escapeHtml(formatDateTime(event.observedAt))}${locations ? ` · ${escapeHtml(locations)}` : ''}</div>
          <div class="quadrant-timeline__event">${escapeHtml(quadrantEventLabel(event.eventType))}</div>
          <div class="quadrant-timeline__details">${actors ? `${escapeHtml(t('quadrantCardUsers'))}: ${escapeHtml(actors)}${details ? ' · ' : ''}` : ''}${escapeHtml(details)}</div>
        </li>`;
      }).join('')}</ol>` : `<div class="assignment-empty">${escapeHtml(t('quadrantCardNoTimeline'))}</div>`}
    `;
    card.hidden = false;
    if (results) results.innerHTML = '';
    if (status) status.textContent = '';
    if (options.focus !== false) $('#quadrantCardTitle')?.focus();
  }

  async function openQuadrantCard(qu, options = {}) {
    const normalized = String(qu || '').trim().toUpperCase().replace(/\s+/g, '');
    const status = $('#quadrantLookupStatus');
    const requestVersion = ++quadrantCardRequestVersion;
    const runtimeAtStart = state.serverRuntimeId;
    clearQuadrantCardDisplay(t('quadrantCardLoading'), { cancelPending: false });
    if (status) status.textContent = t('quadrantCardLoading');
    try {
      const data = await fetchJSONOrThrow(`/api/quadrants/${encodeURIComponent(normalized)}`);
      if (requestVersion !== quadrantCardRequestVersion
        || !acceptQuadrantResponseRuntime(data.runtimeId, runtimeAtStart)) return;
      renderQuadrantCard(data, options);
    } catch (error) {
      if (requestVersion !== quadrantCardRequestVersion) return;
      clearQuadrantCardDisplay(error.httpStatus === 404 ? t('quadrantCardNoResults') : error.message);
      clientLog('error', 'quadrant_card_load_failed', { message: error.message });
    }
  }

  async function refreshOpenQuadrantCard() {
    const qu = state.quadrantCardData?.qu;
    if (!qu) return;
    const requestVersion = ++quadrantCardRequestVersion;
    const runtimeAtStart = state.serverRuntimeId;
    try {
      const data = await fetchJSONOrThrow(`/api/quadrants/${encodeURIComponent(qu)}`);
      if (requestVersion !== quadrantCardRequestVersion
        || !acceptQuadrantResponseRuntime(data.runtimeId, runtimeAtStart)) return;
      renderQuadrantCard(data, { focus: false });
    } catch (error) {
      if (requestVersion !== quadrantCardRequestVersion) return;
      clearQuadrantCardDisplay(error.httpStatus === 404 ? t('quadrantCardNoResults') : error.message);
    }
  }

  async function searchQuadrantCard() {
    const input = $('#quadrantLookupInput');
    const results = $('#quadrantLookupResults');
    const status = $('#quadrantLookupStatus');
    const query = String(input?.value || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!query) {
      input?.focus();
      return;
    }
    const requestVersion = ++quadrantCardRequestVersion;
    const runtimeAtStart = state.serverRuntimeId;
    clearQuadrantCardDisplay(t('quadrantCardLoading'), { cancelPending: false });
    if (/^QU\d{10}$/.test(query)) {
      try {
        const data = await fetchJSONOrThrow(`/api/quadrants/search?q=${encodeURIComponent(query)}&limit=5`);
        if (requestVersion !== quadrantCardRequestVersion
          || !acceptQuadrantResponseRuntime(data.runtimeId, runtimeAtStart)) return;
        const exact = (Array.isArray(data.items) ? data.items : []).find(item => item.qu === query);
        if (exact) await openQuadrantCard(exact.qu);
        else clearQuadrantCardDisplay(t('quadrantCardNoResults'));
      } catch (error) {
        if (requestVersion !== quadrantCardRequestVersion) return;
        clearQuadrantCardDisplay(error.message);
        clientLog('error', 'quadrant_search_failed', { message: error.message });
      }
      return;
    }
    if (status) status.textContent = t('quadrantCardLoading');
    try {
      const data = await fetchJSONOrThrow(`/api/quadrants/search?q=${encodeURIComponent(query)}&limit=20`);
      if (requestVersion !== quadrantCardRequestVersion
        || !acceptQuadrantResponseRuntime(data.runtimeId, runtimeAtStart)) return;
      const items = Array.isArray(data.items) ? data.items : [];
      if (status) status.textContent = items.length
        ? t('quadrantCardResults').replace('{count}', items.length)
        : t('quadrantCardNoResults');
      if (results) {
        results.innerHTML = items.map(item => `<button type="button" class="btn btn--secondary quadrant-lookup__result" data-quadrant-result="${escapeHtml(item.qu)}">${escapeHtml(item.qu)}</button>`).join('');
        results.querySelectorAll('[data-quadrant-result]').forEach(button => {
          button.addEventListener('click', () => openQuadrantCard(button.dataset.quadrantResult));
        });
      }
    } catch (error) {
      if (requestVersion !== quadrantCardRequestVersion) return;
      if (status) status.textContent = error.message;
      clientLog('error', 'quadrant_search_failed', { message: error.message });
    }
  }

  function setHistoryFilter(type, { refresh = false } = {}) {
    const filter = $('#historyTypeFilter');
    const nextType = type || 'all';
    if (filter) filter.value = nextType;
    historyPageIndex = 0;
    historyHasNextPage = false;
    syncHistorySubtabs(nextType);
    renderHistory({ refresh });
  }

  function syncHistorySubtabs(type) {
    document.querySelectorAll('.history-subtab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.historyFilter === type);
    });
  }

  async function addHistoryNote() {
    const authorEl = $('#historyNoteAuthor');
    const targetEl = $('#historyNoteTarget');
    const textEl = $('#historyNoteText');
    const priorityEl = $('#historyNotePriority');
    const text = String(textEl?.value || '').trim();
    if (!text) {
      showToast(t('historyNoteTextRequired'), 'error');
      textEl?.focus();
      return;
    }

    const target = String(targetEl?.value || '').trim();
    const payload = {
      id: generateId(),
      timestamp: new Date().toISOString(),
      author: String(authorEl?.value || '').trim() || '—',
      target,
      text,
      priority: String(priorityEl?.value || 'normal'),
      ptl: target.toUpperCase().startsWith('PTL') ? target.toUpperCase() : null,
      qu: target.toUpperCase().startsWith('QU') ? target.toUpperCase() : null,
    };
    safeSetLocalStorage(STORAGE.HISTORY_NOTE_AUTHOR, payload.author);

    try {
      if (isServerMode()) {
        await fetchJSONOrThrow('/api/history/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        const notes = loadJSON('qulista_history_notes', []);
        notes.push(payload);
        safeSetLocalJSON('qulista_history_notes', notes.slice(-500));
      }
      if (textEl) textEl.value = '';
      if (targetEl) targetEl.value = '';
      showToast(t('historyNoteSaved'), 'success');
      invalidateHistoryCache({ abortActive: true });
      setHistoryFilter('notes', { refresh: true });
    } catch (err) {
      clientLog('error', 'history_note_save_failed', { message: err.message });
      showToast(err.message, 'error');
    }
  }

  async function renderHistory({ refresh = false } = {}) {
    if (!isHistoryTabActive()) return;
    const filterType = $('#historyTypeFilter')?.value || 'all';
    syncHistorySubtabs(filterType);
    const searchQuery = ($('#historySearch')?.value || '').trim().toUpperCase();
    const countLabel = $('#historyCount');
    const notesSection = $('#historyNotesSection');
    const blockedSection = $('#historyBlockedSection');
    const ptlSection = $('#historyPtlSection');
    const checksSection = $('#historyChecksSection');
    const sessionsSection = $('#historySessionsSection');
    const assignmentSection = $('#historyAssignmentSection');
    const emptyState = $('#historyEmpty');

    const renderVersion = ++historyRenderVersion;
    if (countLabel) countLabel.textContent = t('historyLoading');
    updateHistoryPaginationControls();

    let page;
    try {
      page = await loadHistoryPage(filterType, searchQuery, { refresh });
    } catch (error) {
      if (error?.name === 'AbortError') return;
      clientLog('error', 'history_render_failed', { message: error.message });
      if (countLabel) countLabel.textContent = error.message;
      return;
    }
    if (renderVersion !== historyRenderVersion || !isHistoryTabActive()) return;

    historyHasNextPage = page.hasNext;
    updateHistoryPaginationControls();
    let {
      notes: notesHistory,
      blocked: blockedHistory,
      ptl: ptlHistory,
      checks: checksHistory,
      sessions: sessionsHistory,
      assignment: assignmentHistory,
    } = page.data;

    // Sort newest first
    notesHistory.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    blockedHistory.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    ptlHistory.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    checksHistory.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    sessionsHistory.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    assignmentHistory.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    // Apply type filter for section visibility
    const showNotes = filterType === 'all' || filterType === 'notes';
    const showBlocked = filterType === 'all' || filterType === 'blocked';
    const showPtl = filterType === 'all' || filterType === 'ptl';
    const showChecks = filterType === 'all' || filterType === 'checks';
    const showSessions = filterType === 'all' || filterType === 'sessions';
    const showAssignment = filterType === 'all' || filterType === 'assignment';

    if (notesSection) notesSection.style.display = showNotes ? '' : 'none';
    if (blockedSection) blockedSection.style.display = showBlocked ? '' : 'none';
    if (ptlSection) ptlSection.style.display = showPtl ? '' : 'none';
    if (checksSection) checksSection.style.display = showChecks ? '' : 'none';
    if (sessionsSection) sessionsSection.style.display = showSessions ? '' : 'none';
    if (assignmentSection) assignmentSection.style.display = showAssignment ? '' : 'none';

    const totalCount = (showNotes ? notesHistory.length : 0)
      + (showBlocked ? blockedHistory.length : 0)
      + (showPtl ? ptlHistory.length : 0)
      + (showChecks ? checksHistory.length : 0)
      + (showSessions ? sessionsHistory.length : 0)
      + (showAssignment ? assignmentHistory.length : 0);
    if (countLabel) countLabel.textContent = `${t('historyPage')} ${historyPageIndex + 1} · ${totalCount} ${t('recordsCount')}`;

    if (totalCount === 0 && emptyState) {
      emptyState.style.display = 'flex';
    } else if (emptyState) {
      emptyState.style.display = 'none';
    }

    // Render shared notes
    if (showNotes) {
      const list = $('#historyNotesList');
      if (list) {
        list.innerHTML = notesHistory.length
          ? notesHistory.slice(0, 200).map(note => {
            const priorityClass = note.priority === 'important' ? 'history-note--important' : '';
            const target = note.target || note.ptl || note.qu || '';
            return `<article class="history-note ${priorityClass}">
              <div class="history-note__meta">
                <strong>${escapeHtml(note.author || '—')}</strong>
                <span>${formatDateTime(note.timestamp)}</span>
                ${target ? `<em>${escapeHtml(target)}</em>` : ''}
              </div>
              <div class="history-note__text">${escapeHtml(note.text || '')}</div>
            </article>`;
          }).join('')
          : `<div class="assignment-empty">${t('historyNoNotes')}</div>`;
      }
    }

    // Render blocked history table
    if (showBlocked) {
      const tbody = $('#historyBlockedBody');
      if (tbody) {
        tbody.innerHTML = blockedHistory.slice(0, 200).map(e => {
          const badgeClass = e.action === 'added' ? 'history-badge--added'
            : ['resolved', 'auto_closed'].includes(e.action) ? 'history-badge--resolved'
            : 'history-badge--cleared';
          const actionText = e.action === 'added' ? t('actionAdded')
            : e.action === 'resolved' ? t('actionResolved')
            : e.action === 'auto_closed' ? t('actionAutoClosed')
            : t('actionCleared');
          let details = '';
          if (e.action === 'auto_closed') {
            const parts = [t('blockedAutoClosedReason')];
            if (e.checkedPtl) parts.push(`${t('blockedAutoClosedCheckedPtl')}: ${e.checkedPtl}`);
            if (e.observedQu) parts.push(`${t('blockedAutoClosedObservedQu')}: ${e.observedQu}`);
            if (e.resolvedAfterMinutes != null) {
              const hrs = Math.floor(e.resolvedAfterMinutes / 60);
              const mins = e.resolvedAfterMinutes % 60;
              parts.push(hrs > 0 ? `${t('blockedDuration')} ${hrs}${t('hoursHr')} ${mins}${t('hoursMin')}` : `${t('blockedDuration')} ${mins}${t('hoursMin')}`);
            }
            details = parts.join(' · ');
          } else if (e.action === 'resolved' && e.resolvedAfterMinutes != null) {
            const hrs = Math.floor(e.resolvedAfterMinutes / 60);
            const mins = e.resolvedAfterMinutes % 60;
            details = hrs > 0 ? `${t('blockedDuration')} ${hrs}${t('hoursHr')} ${mins}${t('hoursMin')}` : `${t('blockedDuration')} ${mins}${t('hoursMin')}`;
          } else if (e.action === 'added') {
            const parts = [blockedReasonLabel(e.reason)];
            if (e.missingQty != null) parts.push(`${t('blockedMissingQty')}: ${e.missingQty}`);
            if (e.physicalPtl) parts.push(`${t('blockedPhysicalLocation')}: ${e.physicalPtl}`);
            details = parts.join(' · ');
          }
          return `<tr>
            <td class="font-mono text-sm">${formatDateTime(e.timestamp)}</td>
            <td><span class="history-badge ${badgeClass}">${actionText}</span></td>
            <td class="font-mono" style="font-weight:600;">${escapeHtml(e.ptl)}</td>
            <td class="font-mono text-sm">${escapeHtml(e.qu || '—')}</td>
            <td style="text-align:center;">${e.qty || '—'}</td>
            <td class="text-sm">${e.msd ? formatDateTime(e.msd) : '—'}</td>
            <td class="history-details">${escapeHtml(details)}</td>
          </tr>`;
        }).join('');
      }
    }

    // Render PTL history table
    if (showPtl) {
      const tbody = $('#historyPtlBody');
      if (tbody) {
        tbody.innerHTML = ptlHistory.slice(0, 200).map(e => {
          const badgeClass = e.event === 'appeared' ? 'history-badge--appeared'
            : e.event === 'disappeared' ? 'history-badge--disappeared'
            : 'history-badge--status';
          const eventText = e.event === 'appeared' ? t('eventAppeared')
            : e.event === 'disappeared' ? t('eventDisappeared')
            : t('eventChanged');
          const statusText = e.status === 'active' ? t('statusSorting')
            : e.status === 'idle' ? t('statusStop')
            : e.status === 'empty' ? t('statusEmpty')
            : '—';
          const sortedTotal = (e.sorted != null && e.total != null)
            ? `${e.sorted}/${e.total}` : '—';
          let details = '';
          if (e.previousStatus) details = `${t('previousStatus')} ${e.previousStatus}`;
          if (e.previousTotal) details += ` (${e.previousSorted || 0}/${e.previousTotal})`;
          if (e.previousQu && !e.qu) details += ` QU ${e.previousQu}`;
          return `<tr>
            <td class="font-mono text-sm">${formatDateTime(e.timestamp)}</td>
            <td><span class="history-badge ${badgeClass}">${eventText}</span></td>
            <td class="font-mono" style="font-weight:600;">${escapeHtml(e.ptl)}</td>
            <td class="font-mono text-sm">${escapeHtml(e.qu || e.previousQu || '—')}</td>
            <td>${statusText}</td>
            <td style="text-align:center;">${sortedTotal}</td>
            <td class="history-details">${details}</td>
          </tr>`;
        }).join('');
      }
    }

    // Render full PTL checks table
    if (showChecks) {
      const tbody = $('#historyChecksBody');
      if (tbody) {
        tbody.innerHTML = checksHistory.slice(0, 200).map(e => {
          const result = e.result || '—';
          const badgeClass = result === 'ok' ? 'history-badge--ok'
            : result === 'empty' ? 'history-badge--empty'
            : 'history-badge--error';
          const statusText = e.status === 'active' ? t('statusSorting')
            : e.status === 'idle' ? t('statusStop')
            : e.status === 'empty' ? t('statusEmpty')
            : e.status === 'error' ? 'ERR'
            : '—';
          const sortedTotal = (e.sorted != null && e.total != null)
            ? `${e.sorted}/${e.total}` : '—';
          const users = e.users && e.users.length ? e.users.join(', ') : '—';
          const changedFields = e.changedFields ? Object.keys(e.changedFields).join(', ') : '';
          const details = e.error || e.apiMessage || changedFields || (e.durationMs != null ? `${e.durationMs} ms` : '');
          return `<tr>
            <td class="font-mono text-sm">${formatDateTime(e.timestamp)}</td>
            <td><span class="history-badge ${badgeClass}">${escapeHtml(result)}</span></td>
            <td class="font-mono" style="font-weight:600;">${escapeHtml(e.ptl)}</td>
            <td class="font-mono text-sm">${escapeHtml(e.qu || '—')}</td>
            <td>${statusText}</td>
            <td style="text-align:center;">${sortedTotal}</td>
            <td class="font-mono text-sm">${escapeHtml(users)}</td>
            <td class="history-details">${escapeHtml(details)}</td>
          </tr>`;
        }).join('');
      }
    }

    // Render sorting sessions / runner tasks table
    if (showSessions) {
      const tbody = $('#historySessionsBody');
      if (tbody) {
        tbody.innerHTML = sessionsHistory.slice(0, 200).map(e => {
          const eventText = e.event === 'ready_for_runner' ? t('runnerReady')
            : e.event === 'runner_completed' ? t('runnerDone')
            : e.event === 'runner_issue' ? t('runnerIssue')
            : e.event === 'runner_reopened' ? t('runnerReopen')
            : (e.event || '—');
          const badgeClass = e.event === 'ready_for_runner' ? 'history-badge--appeared'
            : e.event === 'runner_completed' ? 'history-badge--resolved'
            : e.event === 'runner_issue' ? 'history-badge--error'
            : 'history-badge--status';
          const sortedTotal = (e.sorted != null && e.total != null)
            ? `${e.sorted}/${e.total}` : '—';
          const users = e.users && e.users.length ? e.users.join(', ') : '—';
          const endTime = e.completedAt || e.becameEmptyAt || e.sortingLastSeenAt || e.timestamp;
          const details = [
            e.completedBy ? `${t('runnerCompletedBy')}: ${e.completedBy}` : '',
            e.issueBy ? `${t('runnerIssueBy')}: ${e.issueBy}` : '',
            e.issueReason ? `${t('runnerIssueReason')}: ${e.issueReason}` : '',
            e.msd ? `MSD ${formatDateTime(e.msd)}` : '',
            formatShortDuration(e.sortingStartedAt, endTime),
          ].filter(Boolean).join(' · ');
          return `<tr>
            <td class="font-mono text-sm">${formatDateTime(e.sortingStartedAt || e.timestamp)}</td>
            <td class="font-mono text-sm">${formatDateTime(endTime)}</td>
            <td class="font-mono" style="font-weight:600;">${escapeHtml(e.ptl)}</td>
            <td class="font-mono text-sm">${escapeHtml(e.qu || '—')}</td>
            <td style="text-align:center;">${sortedTotal}</td>
            <td class="font-mono text-sm">${escapeHtml(users)}</td>
            <td><span class="history-badge ${badgeClass}">${escapeHtml(eventText)}</span></td>
            <td class="history-details">${escapeHtml(details)}</td>
          </tr>`;
        }).join('');
      }
    }

    // Render assignment decisions table
    if (showAssignment) {
      const tbody = $('#historyAssignmentBody');
      if (tbody) {
        tbody.innerHTML = assignmentHistory.length
          ? assignmentHistory.slice(0, 300).map(e => {
            const eventText = formatAssignmentEventName(e.event);
            const badgeClass = /completed|issued|registered/i.test(e.event || '') ? 'history-badge--resolved'
              : /unknown|released|reset|no_order/i.test(e.event || '') ? 'history-badge--error'
              : 'history-badge--status';
            const actor = e.sorterPrz || e.prz || e.refId || e.completedByRefId || e.releasedByRefId || '—';
            const order = e.orderId || [e.actualPtl || e.ptl || e.recommendedPtl || e.pc, e.qu].filter(Boolean).join(' / ') || '—';
            const details = formatAssignmentEventDetails(e);
            return `<tr>
              <td class="font-mono text-sm">${formatDateTime(e.timestamp)}</td>
              <td><span class="history-badge ${badgeClass}">${escapeHtml(eventText)}</span></td>
              <td class="font-mono text-sm">${escapeHtml(actor)}</td>
              <td class="font-mono text-sm">${escapeHtml(order)}</td>
              <td class="history-details">${escapeHtml(details)}</td>
            </tr>`;
          }).join('')
          : `<tr><td colspan="5" class="text-muted" style="text-align:center; padding:16px;">${t('historyNoAssignment')}</td></tr>`;
      }
    }
  }

  function formatAssignmentEventName(event) {
    const names = {
      assignment_demo_seeded: t('assignmentDemoLoaded'),
      assignment_reset: t('assignmentResetDone'),
      assignment_sorter_registered: t('assignmentSorterSaved'),
      assignment_sorter_updated: t('assignmentSorterSaved'),
      assignment_unknown_ref: t('assignmentUnknownTitle'),
      assignment_current_returned: t('assignmentCurrentTitle'),
      assignment_no_order: t('assignmentHelpTitle'),
      assignment_order_issued: t('assignmentAssignedTitle'),
      assignment_order_completed: t('assignmentCompleted'),
      assignment_order_released: t('assignmentRelease'),
      assignment_order_created: t('assignmentOrderAdded'),
      assignment_order_updated: t('assignmentOrderAdded'),
    };
    return names[event] || event || '—';
  }

  function formatAssignmentEventDetails(event) {
    const parts = [];
    if (event.replace != null) parts.push(`replace=${event.replace}`);
    if (event.orderCount != null) parts.push(`orders=${event.orderCount}`);
    if (event.sorterCount != null) parts.push(`sorters=${event.sorterCount}`);
    if (event.waitMinutes != null) parts.push(`${t('assignmentReturnIn')} ${event.waitMinutes} ${t('assignmentMinutes')}`);
    if (event.estimateMinutes != null) parts.push(`${event.estimateMinutes} ${t('assignmentMinutes')}`);
    if (event.keepSorters != null) parts.push(`keepSorters=${event.keepSorters}`);
    if (event.ptl) parts.push(event.ptl);
    if (event.pc) parts.push(normalizeAssignmentSourceLocation(event.pc) || event.pc);
    if (event.homePtl) parts.push(`${t('assignmentHomePtl')}: ${event.homePtl}`);
    if (event.recommendedPtl) parts.push(`${t('assignmentRecommendedPtl')}: ${event.recommendedPtl}`);
    if (event.actualPtl) parts.push(`${t('assignmentActualPtl')}: ${event.actualPtl}`);
    if (event.qu) parts.push(event.qu);
    return parts.join(' · ');
  }

  async function exportHistory() {
    let data = null;
    if (isServerMode()) {
      try {
        data = await fetch('/api/export', { cache: 'no-store' }).then(r => r.json());
      } catch (err) {
        clientLog('error', 'history_export_server_failed', { message: err.message });
      }
    }
    if (!data) {
      data = {
        blocked_history: loadJSON('qulista_history_blocked', []),
        ptl_history: loadJSON('qulista_history_ptl', []),
        checks_history: loadJSON('qulista_history_checks', []),
        sessions_history: loadJSON('qulista_history_sessions', []),
        notes_history: loadJSON('qulista_history_notes', []),
        assignment_history: normalizeAssignmentStateClient(loadJSON(STORAGE.ASSIGNMENT, state.assignment)).events || [],
        runner_tasks: loadJSON(STORAGE.RUNNER_TASKS, []),
        exportedAt: new Date().toISOString(),
      };
    }
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qulista_history_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(t('toastHistoryExported'), 'success');
  }

  // ============================================
  // Server connection address in Settings
  // ============================================
  async function initServerConnectionSettings() {
    const section = $('#serverConnectionSettings');
    if (!section) return;

    if (!isServerMode()) {
      section.hidden = true;
      return;
    }

    let serverURL = window.location.origin;
    let isLocalServer = false;
    
    try {
      const health = await fetch('/api/health').then(r => r.json());
      isLocalServer = Boolean(health.localMode);
      if (health.ip && !isLocalServer) {
        serverURL = `http://${health.ip}:${health.port || 3000}`;
      } else if (health.port) {
        serverURL = `${window.location.protocol}//${window.location.hostname}:${health.port}`;
      }
    } catch (err) {
      console.warn('[SETTINGS] Failed to fetch server IP, falling back to window.location:', err.message);
    }

    const titleEl = $('#serverConnectionTitle');
    if (titleEl) titleEl.textContent = `🌐 ${isLocalServer ? t('serverLocalMode') : t('serverNetworkMode')}`;
    const labelEl = $('#serverConnectionLabel');
    if (labelEl) labelEl.textContent = isLocalServer ? t('serverLocalDesc') : t('serverNetworkDesc');
    const urlEl = $('#serverURL');
    if (urlEl) urlEl.textContent = serverURL;
    section.dataset.serverUrl = serverURL;

    section.hidden = false;

    const hint = $('#serverConnectedUsers');
    if (hint) hint.textContent = isLocalServer ? t('serverLocalHint') : t('serverNetworkHint');

    const copyBtn = $('#btnCopyURL');
    if (copyBtn && !copyBtn.classList.contains('copied')) copyBtn.textContent = t('btnCopy');
    if (copyBtn && copyBtn.dataset.bound !== 'true') {
      copyBtn.dataset.bound = 'true';
      copyBtn.addEventListener('click', () => {
        const currentServerURL = section.dataset.serverUrl || window.location.origin;
        navigator.clipboard.writeText(currentServerURL).then(() => {
          copyBtn.textContent = t('btnCopied');
          copyBtn.classList.add('copied');
          showToast(t('btnCopied') + ': ' + currentServerURL, 'success');
          setTimeout(() => {
            copyBtn.textContent = t('btnCopy');
            copyBtn.classList.remove('copied');
          }, 2000);
        }).catch(() => {
          // Fallback for older browsers
          const ta = document.createElement('textarea');
          ta.value = currentServerURL;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          copyBtn.textContent = t('btnCopied');
          copyBtn.classList.add('copied');
          showToast(t('btnCopied') + ': ' + currentServerURL, 'success');
          setTimeout(() => {
            copyBtn.textContent = t('btnCopy');
            copyBtn.classList.remove('copied');
          }, 2000);
        });
      });
    }
  }

  // Run when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => init());
  } else {
    init();
  }

})();
