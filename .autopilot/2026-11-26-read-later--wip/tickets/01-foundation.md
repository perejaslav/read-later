# 01 — Фундамент: манифест, домен, база, локализация, сборка

**Требования:** R01, R05, R06, R38, R42, R43, R44, R45, R46, R62, R64, R71, R79
**Зависит от:** —
**Зона:** `manifest.json` · `package.json` · `tsconfig.json` · `eslint.config.js` · `_locales/` · `modules/domain/` · `modules/storage/db.js` · `modules/storage/repository.js` · `modules/storage/settings.js` · `modules/storage/migration.js` · `modules/ui/theme.js` · `modules/ui/dom.js` · `modules/ui/i18n.js` · `modules/styles/` · `icons/` · `scripts/` · `tests/fakes/` · `NOTICE.md`
**Волна:** 1
**Ревью:** да — фундамент
**Модель:** сильная

## Что должно заработать

Расширение собирается и устанавливается распакованным, но пока без единого интерфейса: есть правильный `manifest.json`, свой идентификатор, локализация RU/EN, тема, домен с нормализацией URL, единая база IndexedDB с атомарной записью и outbox, миграция старого формата и воспроизводимая сборка `dist/` и ZIP. Всё это проверяется тестами без Chrome.

## Из брифа, дословно

> «Создай работоспособное расширение Read Later на Manifest V3 для Windows 11 и настольного Google Chrome»
> «сохранить лицензию, авторство и уведомления, указать изменения»
> «Единая локальная база как источник истины: IndexedDB для записей и durable outbox в одной транзакции»
> «Миграция исходных ключей и архива сначала читает и валидирует, затем создаёт новый индекс и проверяет количество/контрольные суммы»
> «Базовые permissions: storage, contextMenus, activeTab, scripting, favicon, alarms»
> «тесты Bun и Playwright; lockfile»

## Разделы спецификации

Истории 1, 4, 5, 38, 42, 43, 44, 45, 46, 62, 64, 71, 79; «Решения по реализации» — форк, схема БД, модель записи, канонизация URL, сборка; `interfaces.md` — схема записи, настройки, правила проекта.

## Критерии приёмки

- [ ] `manifest.json` — MV3, версия `1.0.0`, `minimum_chrome_version: "120"`, `default_locale: "en"`, permissions `storage, contextMenus, activeTab, scripting, favicon, alarms`, `optional_host_permissions` для http/https, `optional_permissions: ["tabs"]`, свой публичный `key`, свои иконки 16/32/48/128, ни одного идентификатора или ссылки исходного расширения
- [ ] `bun run check` — одна команда, прогоняющая `tsc --noEmit` (checkJs) + eslint 9 (flat config) + `bun test` — существует и зелёная
- [ ] `canonicalizeUrl` убирает только `utm_*`, `fbclid`, `gclid`, сохраняет hash и значимые параметры, не сливает `http`/`https`, отклоняет `javascript:`, `file:`, `chrome:`, URL с логином/паролем — с кодами ошибок
- [ ] `itemId(canonicalKey)` — sha256 hex, детерминированный; две одинаковые страницы с разными utm дают один id
- [ ] IndexedDB `read-later` v1 с `items` и `outbox`; сохранение записи и задание outbox коммитятся одной транзакцией (тест на `fake-indexeddb`)
- [ ] `repository.savePage/saveLink/setStatus/getItem/listItems/undoLast/deleteForever/purgeExpired` работают на тестах; undo и корзина читаются из базы после «перезапуска» (новый инстанс)
- [ ] `migration.runMigrations()` переносит записи старого формата из `chrome.storage` (ключи-URL, `saved:`-префикс), проверяет количество и контрольную сумму, только потом удаляет исходное; прерванный прогон повторяется идемпотентно
- [ ] `_locales/en` и `_locales/ru` с `messages.json`; `t('key')` переключается настройкой `lang`, фолбэк на английский; ни одной строки интерфейса вне словарей
- [ ] `modules/styles/theme.css` — переменные `--rl-*`, темы light/dark/system через `data-theme`, мягкая серо-бежевая и графитовая палитры
- [ ] `bun run build` собирает `dist/`, `bun run zip` даёт `read-later-1.0.0.zip` с `manifest.json` в корне; два прогона дают одинаковый SHA-256
- [ ] `LICENSE` — AGPL-3.0 без изменений, `NOTICE.md` с автором исходника, SHA `472bb9fa8119dc29db920963c36a37698c5840ae` и перечнем изменений
- [ ] `bun test` включает унаследованные тесты форка, которые ещё актуальны, и новые тесты домена/хранилища/миграции
