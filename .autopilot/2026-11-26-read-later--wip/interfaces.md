# Границы проекта

Читается каждым исполнителем и ревьюером первым. Здесь то, что нельзя придумать заново в отдельном таске: имена, формы данных, контракты сообщений, правила проекта.

## Правила проекта

- Идентификаторы, поля, типы сообщений и CSS-классы — **по-английски**; русский только в текстах интерфейса.
- CSS-классы компонентов: `rl-*` (`rl-row`, `rl-badge`, `rl-toolbar`). CSS-переменные: `--rl-*` в `modules/styles/theme.css`.
- Типы RPC-сообщений: `область:действие` (`item:save-url`, `list:query`). Ключи `chrome.storage`: `rl:*` (настройки `rl:settings`, миграционные флаги `rl:migration:*`). Ключи Chrome Sync: `i:<id>` (запись), `t:<id>` (маркер удаления), `d:<id>` (маркер снятия репликации).
- Никаких глобальных переменных, переживающих событие service worker. Состояние — только в IndexedDB, `chrome.storage` или сообщении.
- Никакого `eval`, `new Function`, внешних скриптов, `innerHTML` с данными пользователя (только `textContent` и `document.createElement`).
- Любой сетевой запрос запрещён, кроме навигации по ссылкам пользователя.
- Комментарии `// @ts-check` в начале JS-модулей; JSDoc-типы для публичных функций.
- Модуль не импортирует UI-модули; UI не открывает IndexedDB напрямую — только через RPC.
- Тесты: `bun test` для домена/хранилища; Playwright для страниц.

## Команды и стек

- Bun 1.4 (сборка, тесты, скрипты), Node-совместимые API; Chrome 120+ (проверено на 157), Windows 11.
- Без бандлера для расширения: нативные ES modules. `bun install` ставит зависимости.
- Одной командой всё: **`bun run check`** — `tsc --noEmit` (checkJs) + `eslint` + `bun test`. Один файл: `bun test modules/domain/url.test.js`.
- `bun run build` → `dist/`; `bun run zip` → `read-later-1.0.0.zip` + SHA-256; `bun run e2e` — Playwright на `dist/` с временным профилем.
- Не трогать: `Read_Later_TZ.md`, `LICENSE`, `.autopilot/` (кроме дописывания `interfaces.md`), чужие профили Chrome.
- Единственную команду `bun run check` создаёт таск 01; до него проверки нет.

## Границы, решённые в спецификации

| Модуль | Владеет | Отдаёт наружу | Скрывает |
|---|---|---|---|
| `modules/domain/url.js` | разбор и канонизация URL, список трекинговых параметров, YouTube-ключ | `canonicalizeUrl(raw)`, `youtubeVideoId(url)`, `TRACKING_PARAMS` | сортировку параметров, правила удаления мусора |
| `modules/domain/item.js` | модель записи, версии групп, переходы состояний, поколения | `newItem()`, `itemId(canonicalKey)`, `applyStatus()`, `touchProgress()`, `bumpGroup()`, `compareVersion()`, `isTrashExpired()`, `undoEntryFor()`, `STATUS`, `GROUPS` | правила LWW, форму снимка undo |
| `modules/domain/query.js` | поиск, фильтры, сортировка, счётчики | `matchesQuery()`, `filterItems()`, `sortItems()`, `countItems()` | реализацию поиска |
| `modules/domain/importer.js` | разбор и валидация файла импорта, слияние | `parseExportFile(text)`, `validateExport(doc)`, `mergeImport(existing, incoming)`, `buildExport(items, settings)`, `EXPORT_SCHEMA_VERSION` | лимиты полей, формат отчёта |
| `modules/storage/db.js` | открытие IndexedDB, схема, транзакции | `openDb()`, `withTx(stores, mode, fn)`, `STORE` | версии схемы, обработку `onupgradeneeded` |
| `modules/storage/repository.js` | все операции над записями, undo, корзина, outbox-задание в той же транзакции | `getItem()`, `listItems()`, `savePage()`, `saveLink()`, `setStatus()`, `updateItem()`, `deleteForever()`, `undoLast()`, `listUndo()`, `purgeExpired()`, `replaceAll()`, `stats()` | транзакции, порядок outbox, формат снимка undo |
| `modules/storage/merge.js` | слияние локальной и удалённой записи | `mergeItem(local, remote)` → `{item, changed}` | тай-брейк версий |
| `modules/storage/sync.js` | формат компактной записи, квоты, outbox-проход, `chrome.storage.onChanged` | `packItem()`, `unpackItem()`, `syncNow()`, `handleRemoteChanges(changes)`, `syncStatus()` | расчёт байтов, backoff, FIFO слотов |
| `modules/storage/settings.js` | настройки по умолчанию, чтение/запись, подписка | `DEFAULTS`, `getSettings()`, `setSettings(patch)`, `onSettingsChanged(cb)` | ключи `chrome.storage.local` |
| `modules/storage/migration.js` | однократные миграции схемы и старых ключей | `runMigrations({now})`, `MIGRATION_LOG_KEY` | шаги, сверки, идемпотентность |
| `modules/progress/scroll.js` | снятие и восстановление позиции текста | `captureScroll(doc, win)`, `restoreScroll(doc, win, saved, {signal})` | лестницу якорь→текст→пиксель→ratio |
| `modules/progress/video.js` | выбор основного видео, снятие и восстановление позиции | `pickPrimaryVideo(doc)`, `captureVideo(video)`, `restoreVideo(video, saved)` | пороги «подходящего» ролика |
| `modules/progress/adapters/youtube.js` | YouTube-специфика | `match(url)`, `mediaKey(url)`, `findVideo(doc)`, `onNavigate(cb)` | селекторы плеера |
| `background/rpc.js` | конверт сообщений, валидация отправителя и payload, роутинг | `registerHandlers(map)`, `handleMessage(msg, sender)`, `RPC` (таблица типов) | лимиты размеров, проверку схемы |
| `background/*.js` | подписки Chrome: меню, команды, badge, alarms | регистрируются на верхнем уровне модуля | — |
| `modules/ui/*` | тема, i18n, DOM-хелперы, клавиши, favicon, компоненты | `applyTheme()`, `t()`, `el()`, `reduceKeys()`, `faviconUrl()`, `renderRow()` | разметку и стили компонентов |
| `popup/`, `archive/`, `options/` | страницы: разметка и связывание компонентов с RPC | — | — |
| `content/content.js` | сбор и восстановление прогресса только на разрешённых страницах | `init()` (IIFE, ничего не экспортирует) | все детали DOM |

## Схема записи (единственный источник формы)

```js
/**
 * @typedef {'inbox'|'archived'|'trashed'} Status
 * @typedef {'status'|'metadata'|'progress'} Group
 * @typedef {{c:number, d:string}} Version      // counter, deviceId
 * @typedef {{scroll: Object|null, video: Object|null, updatedAt: number}} Progress
 * @typedef {Object} Item
 * @property {string} id                // sha256 hex от canonicalKey
 * @property {string} url               // исходный URL, как сохранил пользователь
 * @property {string} canonicalKey      // нормализованный URL
 * @property {string} title
 * @property {string} domain
 * @property {number} createdAt
 * @property {number} updatedAt
 * @property {number} lastOpenedAt
 * @property {Status} status
 * @property {number} statusChangedAt
 * @property {boolean} pinned
 * @property {string[]} tags
 * @property {Progress} progress
 * @property {{status: Version, metadata: Version, progress: Version}} versions
 * @property {'local'|'sync'} origin
 * @property {'local'|'pending'|'synced'|'error'} syncState
 * @property {string|null} syncReason   // 'too-large'|'quota'|'offline'|'disabled'|null
 * @property {boolean} localOnly
 * @property {number} generation         // +1 при повторном добавлении после окончательного удаления
 * @property {number|null} deletedAt
 */
```

Индексы `items`: `canonicalKey` (unique), `status`, `createdAt`, `updatedAt`, `lastOpenedAt`, `domain`, `syncState`. Хранилища IndexedDB: `items`, `outbox` (`seq` autoIncrement). Версия БД: `1`. Настройки, метаданные и миграционные флаги — в `chrome.storage.local`: `rl:settings`, `rl:meta`, `rl:migration:*` (как требует §8 брифа; второй базы записей нет).

## Таблица RPC

Конверт: `{ type: string, payload?: object }`; ответ `{ ok: true, data } | { ok: false, code, message }`.

| type | payload | ответ |
|---|---|---|
| `item:save-page` | `{ tabId?: number }` | `{ item, created: boolean }` |
| `item:save-url` | `{ url, title? }` | `{ item, created: boolean }` |
| `item:set-status` | `{ id, status }` | `{ item, undo?: UndoEntry }` |
| `item:update` | `{ id, patch: {title?, tags?, pinned?, localOnly?} }` | `{ item }` |
| `item:delete-forever` | `{ ids: string[] }` | `{ deleted: number }` |
| `item:undo` | `{}` | `{ item, undone }` |
| `item:open` | `{ id, mode: 'current'|'new-active'|'background' }` | `{}` |
| `list:query` | `{ section?, filter?, query?, sort?, dir?, offset?, limit? }` | `{ items, total, counts }` |
| `counts:get` | `{}` | `{ inbox, archived, trashed }` |
| `settings:get` / `settings:set` | `{}` / `{ patch }` | `{ settings }` |
| `sync:status` / `sync:now` | `{}` | `{ state, pending, bytesInUse, lastAt }` |
| `trash:purge` | `{ confirm: true }` | `{ deleted }` |
| `import:preview` / `import:apply` | `{ text, mode: 'merge'|'replace', confirm? }` | `{ report }` |
| `export:json` | `{}` | `{ json, filename }` |
| `progress:update` | `{ url, canonicalKey, progress }` | `{ saved: boolean }` |
| `progress:get` | `{ url }` | `{ progress }` |
| `permissions:status` / `permissions:request` | `{}` / `{ origins }` | `{ granted, origins }` |
| `tabs:save-window` | `{ windowId, confirm: true }` | `{ saved, skipped }` |
| `bookmarks:import-html` | `{ text }` | `{ report }` |
| `export:html` / `export:csv` | `{ ids? }` | `{ text, filename }` |
| `items:changed` (событие в страницы) | `{ scope }` | — |

Отправитель проверяется: `sender.id === chrome.runtime.id`, `sender.url` начинается с `chrome-extension://<id>/` либо `sender.tab` с разрешённым origin (только `progress:*`). Размер любого сообщения ≤ 1 МиБ, массив `ids` ≤ 5 000.

## Настройки (ключи и значения по умолчанию)

`theme: 'system'`, `lang: 'auto'`, `density: 'comfortable'`, `openMode: 'new-active'`, `vimEnabled: true`, `physicalKeys: false`, `trackReading: true`, `trackVideo: true`, `autoArchive: false`, `autoArchiveThreshold: 95`, `saveAndClose: false`, `syncEnabled: true`, `trashDays: 30`, `compactMode: false`, `allowedHosts: string[]`.

## Тестовые швы

1. **Чистый домен** (`url`, `item`, `query`, `importer`) + `modules/ui/keys.js` — `bun test`, без Chrome и DOM.
2. **Хранилище** (`db`, `repository`, `merge`, `sync`) — `bun test` с `fake-indexeddb` и подставным `chrome.storage` (`tests/fakes/chrome-storage.js`).
3. **Страницы** — Playwright: собранный `dist/` как распакованное расширение, временный профиль, клики и клавиши как у пользователя.

## Что построили таски

(заполняется по ходу сборки — здесь только то, что нужно знать следующему таску)
