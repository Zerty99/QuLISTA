- [x] 1. Завантаження бібліотеки `JsBarcode.all.min.js`
  - `[x]` Створити папку `js/`
  - `[x]` Завантажити скрипт
  - `[x]` Оновити `build-portable.bat` для копіювання `js/`

- [x] 2. Інтерфейс (index.html & style.css)
  - `[x]` Підключити `<script src="js/JsBarcode.all.min.js"></script>` в `index.html`
  - `[x]` Додати кнопку штрихкоду в таблицю "Заблоковані"
  - `[x]` Додати `modalBarcode`
  - `[x]` Додати панель Controls (сортування, пошук логіну) в Дашборд
  - `[x]` Додати `modalPtlAction` (вибір дії: SISU / Заблокувати)
  - `[x]` Оновити CSS стилі для нових елементів

- [x] 3. Логіка JavaScript (app.js)
  - `[x]` Реалізувати `showBarcode()` і обробники кнопок в `renderBlockedTable()`
  - `[x]` Додати фільтрацію і сортування в `renderDashboard()`
  - `[x]` Замінити клік по картці на виклик `modalPtlAction`
  - `[x]` Реалізувати логіку кнопок в `modalPtlAction` (перехід / блокування)
