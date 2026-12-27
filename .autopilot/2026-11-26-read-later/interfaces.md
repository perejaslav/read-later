# Границы проекта

Читается каждым исполнителем и ревьюером первым. Здесь то, что нельзя придумать заново в отдельном таске: имена, формы данных, контракты сообщений, правила проекта.

## Правила проекта

- Идентификаторы, поля, типы сообщений и CSS-классы — **по-английски**; русский только в текстах интерфейса.
- CSS-классы компонентов: `rl-*` (`rl-row`, `rl-badge`, `rl-toolbar`). CSS-переменные: `--rl-*` в `modules/styles/theme.css`.
- Типы RPC-сообщений: `область:действие` (`item:save-url`, `list:query`). Ключи `chrome.storage`: `rl:*` (`rl:settings`, `rl:migration:*`). Ключи Chrome Sync: `i:<id>` (запись), `t:<id>` (маркер удаления), `d:<id>` (маркер снятия репликации).
- Никаких глобальных переменных, переживающих событие service worker. Состояние — только в IndexedDB, `chrome.storage` или сообщении.
- Никакого `eval`, `new Function`, внешних скриптов, `innerHTML` с данными пользователя (только `textContent` и `document.createElement`).
- Любой сетевой запрос запрещён, кроме навигации по ссылкам пользователя.
- Комментарии `// @ts-check` в начале JS-модулей; JSDoc-типы для публичных функций.
- Модуль не импортирует UI-модули; UI не открывает IndexedDB напрямую — только через RPC.
- Тесты: `bun test` для домена/хранилища; Playwright для страниц.

## Общие файлы: кто и как дописывает

Файлы, которые нужны нескольким таскам, чтобы не строить второй проект:

| Файл | Владелец | Как дописывают остальные |
|---|---|---|
| `manifest.json` | 01 | 07 (sync) и 08 (progress) дописывают `web_accessible_resources`/`optional_permissions` **в своём коммите**, после 01; правка только в своей строке, форматирование не переставлять |
| `_locales/*/messages.json` | 01 | 01 засевает ключи **всех** экранов сразу (полный список из спецификации); остальные ключи не добавляют. Не хватило ключа — `BLOCKED` с именем ключа |
| `background/background.js` | 03 | 07 и 08 добавляют свою строку импорта и регистрацию слушателя **в своём коммите**; порядок волн гарантирует, что 03 уже сдан |
| `modules/ui/row.js` | 04 | 05 использует как есть; правки — только через 04 (`BLOCKED`) |
| `modules/domain/query.js` | 01 | 03, 05 используют как есть |
| `interfaces.md` | только оркестратор | исполнитель не правит, а возвращает `INTERFACES` |

## Команды и стек

- Bun 1.4 (сборка, тесты, скрипты); Chrome 120+ (на машине 157), Windows 11.
- Без бандлера для расширения: нативные ES modules. `bun install` ставит зависимости.
- Одной командой всё: **`bun run check`** — `tsc --noEmit` (checkJs) + `eslint` + `bun test`. Один файл: `bun test modules/domain/url.test.js`.
- `bun run build` → `dist/`; `bun run zip` → `read-later-1.0.0.zip` + SHA-256; `bun run e2e` — Playwright.
- **E2E только на Chromium из Playwright** (persistent context, `--disable-extensions-except`/`--load-extension`): установленный Chrome 157 может не принять `--load-extension`. Если и Chromium Playwright не грузит распакованное расширение — A14/E2E помечаются NOT RUN с выводом команды, а не выдаются за пройденные.
- Не трогать: `Read_Later_TZ.md`, `LICENSE`, `.autopilot/` (кроме дописывания `interfaces.md`), чужие профили Chrome.
- Единственную команду `bun run check` создаёт таск 01; до него проверки нет.

## Границы, решённые в спецификации

| Модуль | Владеет | Отдаёт наружу | Скрывает |
|---|---|---|---|
| `modules/domain/url.js` | разбор и канонизация URL, трекинговые параметры, YouTube-ключ | `canonicalizeUrl(raw)`, `youtubeVideoId(url)`, `TRACKING_PARAMS` | сортировку параметров |
| `modules/domain/item.js` | модель записи, версии групп, переходы состояний, поколения, прогресс-проценты | `newItem()`, `itemId(canonicalKey)`, `applyStatus()`, `touchProgress()`, `bumpGroup()`, `compareVersion()`, `isTrashExpired()`, `undoEntryFor()`, `progressPercent(item)`, `STATUS`, `GROUPS` | правила LWW, форму снимка undo |
| `modules/domain/query.js` | поиск, фильтры, сортировка, счётчики | `matchesQuery()`, `filterItems()`, `sortItems()`, `countItems()` | реализацию поиска |
| `modules/domain/importer.js` | разбор и валидация импорта, слияние | `parseExportFile(text)`, `validateExport(doc)`, `mergeImport(existing, incoming)`, `buildExport(items, settings)`, `EXPORT_SCHEMA_VERSION` | лимиты полей, формат отчёта |
| `modules/storage/db.js` | открытие IndexedDB, схема, транзакции | `openDb()`, `withTx(stores, mode, fn)`, `STORE` | версии схемы, `onupgradeneeded` |
| `modules/storage/repository.js` | операции над записями, undo, корзина, outbox, tombstone в той же транзакции | `getItem()`, `listItems()`, `savePage()`, `saveLink()`, `setStatus()`, `updateItem()`, `deleteForever()`, `undoLast()`, `purgeExpired()`, `replaceAll()`, `stats()` | транзакции, порядок outbox |
| `modules/storage/merge.js` | слияние локальной и удалённой записи, применение tombstone | `mergeItem(local, remote)`, `applyTombstone(local, tombstone)` | тай-брейк версий |
| `modules/storage/sync.js` | компактный формат, квоты, outbox-проход, `onChanged` | `packItem()`, `unpackItem()`, `syncNow()`, `handleRemoteChanges(changes)`, `syncStatus()` | расчёт байтов, backoff, FIFO |
| `modules/storage/settings.js` | настройки по умолчанию, чтение/запись, подписка | `DEFAULTS`, `getSettings()`, `setSettings(patch)`, `onSettingsChanged(cb)` | ключи `chrome.storage.local` |
| `modules/storage/migration.js` | миграции схемы и старых ключей, локальный бэкап | `runMigrations({now})`, `MIGRATION_LOG_KEY` | шаги, сверки, идемпотентность |
| `modules/progress/scroll.js` | снятие и восстановление позиции текста | `captureScroll(doc, win)`, `restoreScroll(doc, win, saved, {signal})` | лестницу якорь→текст→пиксель→ratio |
| `modules/progress/video.js` | выбор основного видео, снятие и восстановление позиции | `pickPrimaryVideo(doc)`, `captureVideo(video)`, `restoreVideo(video, saved)` | пороги «подходящего» ролика |
| `modules/progress/adapters/youtube.js` | YouTube-специфика | `match(url)`, `mediaKey(url)`, `findVideo(doc)`, `onNavigate(cb)` | селекторы плеера |
| `background/rpc.js` | конверт, валидация отправителя и payload, роутинг | `registerHandlers(map)`, `handleMessage(msg, sender)`, `RPC` | лимиты размеров |
| `background/*.js` | подписки Chrome: меню, команды, badge, alarms | регистрируются на верхнем уровне модуля | — |
| `modules/ui/*` | тема, i18n, DOM-хелперы, клавиши, favicon, компоненты | `applyTheme()`, `t()`, `el()`, `reduceKeys()`, `faviconUrl()`, `renderRow()` | разметку и стили |
| `popup/`, `archive/`, `options/` | страницы: разметка и связывание компонентов с RPC | — | — |
| `content/content.js` | сбор и восстановление прогресса только на разрешённых страницах | IIFE, ничего не экспортирует | все детали DOM |

## Схема записи

```js
/**
 * @typedef {'inbox'|'archived'|'trashed'} Status
 * @typedef {'status'|'metadata'|'progress'} Group
 * @typedef {{c:number, d:string}} Version
 * @typedef {{scrollTop:number, scrollHeight:number, viewportHeight:number, ratio:number,
 *            anchor:{selector:string|null, id:string|null, textPrefix:string, offset:number}|null,
 *            capturedAt:number}} ScrollProgress
 * @typedef {{currentTime:number, duration:number, playbackRate:number, mediaKey:string, at:number}} VideoProgress
 * @typedef {{scroll: ScrollProgress|null, video: VideoProgress|null, updatedAt:number}} Progress
 * @typedef {Object} Item
 * @property {string} id
 * @property {string} url
 * @property {string} canonicalKey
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
 * @property {'local'|'pending'|'synced'|'error'} syncState
 * @property {string|null} syncReason   // 'too-large'|'quota'|'offline'|'disabled'|null
 * @property {boolean} localOnly
 * @property {number} generation
 * @property {number|null} deletedAt
 */
```

Поля `origin` нет: источник хранения выражается `syncState` + `localOnly`. `progressPercent(item)` — единственная функция, которой UI считает процент: у видео `currentTime/duration`, иначе `ratio`; при отсутствии данных возвращает `null`, и UI пишет «—», а не 0%.

### Сторы IndexedDB `read-later` v1

| Стор | keyPath | Индексы | Что лежит |
|---|---|---|---|
| `items` | `id` | `canonicalKey` (unique), `status`, `createdAt`, `updatedAt`, `lastOpenedAt`, `domain`, `syncState` | записи |
| `outbox` | `seq` (autoIncrement) | `nextAt` | задания sync `{seq, kind:'upsert'|'delete'|'demote', id, attempts, nextAt}` |
| `undo` | `key` (autoIncrement) | `expiresAt` | снимки отмены `{key, id, before, at, expiresAt, consumed}` |
| `tombstones` | `id` | `deletedAt` | локальная память об удалении `{id, generation, version, deletedAt, syncState}` |
| `backup` | `key` | — | дамп старых данных перед миграцией `{key, payload, createdAt}` |

Настройки, метаданные и миграционные флаги — в `chrome.storage.local`: `rl:settings`, `rl:meta`, `rl:migration:*`.

### Undo

- `setStatus(..., 'trashed')`, `deleteForever` и `replaceAll` пишут снимок в `undo` **в той же транзакции**.
- Снимок одноразовый: `undoLast()` берёт последний неиспользованный, ставит `consumed=true` и применяет `before`, только если версия группы не изменилась с момента снимка; иначе возвращает `{undone:false, reason:'stale'}`.
- TTL 8 секунд для баннера не удаляет снимок: запись живёт 10 минут, стек ограничен 10 снимками (старые вытесняются).
- Undo читается из базы, а не из памяти: после перезапуска worker `u`/`Ctrl+Z` работает.

### Корзина, удаление, tombstone

- «В корзину» — обычный upsert `i:<id>` с `status:'trashed'`; корзина синхронизируется как статус.
- `t:<id>` пишется **только** при `deleteForever` и при очистке корзины; значение `{id, generation, version, deletedAt}`.
- `deleteForever` увеличивает `generation` и оставляет строку в `tombstones` на 90 дней; повторное сохранение того же URL получает `generation+1` и не убивается старым маркером.
- `applyTombstone(local, tombstone)`: маркер применяется, только если `local.generation === tombstone.generation` и версия маркера не старше; иначе запись остаётся.
- Маркер не удаляется при переполнении квоты: он остаётся локально, а `syncStatus()` сообщает о состоянии хранилища.

### Бэкап перед миграцией

`downloads` не запрашивается (R62). Поэтому миграция сначала складывает сырые старые данные в стор `backup` и только после успешной сверки удаляет исходные ключи; страница настроек (таск 09) даёт выгрузить бэкап в файл через `showSaveFilePicker`/Blob-ссылку.

## Таблица RPC

Конверт: `{ type: string, payload?: object }`; ответ `{ ok: true, data } | { ok: false, code, message }`.

| type | payload | ответ |
|---|---|---|
| `item:save-page` | `{ tabId?: number }` | `{ item, created }` |
| `item:save-url` | `{ url, title? }` | `{ item, created }` |
| `item:set-status` | `{ id, status }` | `{ item, undo?: UndoEntry }` |
| `item:update` | `{ id, patch: {title?, tags?, pinned?, localOnly?} }` | `{ item }` |
| `item:delete-forever` | `{ ids: string[], confirm: true }` | `{ deleted }` |
| `item:undo` | `{}` | `{ undone, item?, reason? }` |
| `item:open` | `{ id, mode: 'current'|'new-active'|'background' }` | `{}` |
| `list:query` | `{ section?, filter?, query?, sort?, dir?, offset?, limit? }` | `{ items, total, counts }` |
| `counts:get` | `{}` | `{ inbox, archived, trashed }` |
| `settings:get` / `settings:set` | `{}` / `{ patch }` | `{ settings }` |
| `sync:status` | `{}` | `{ state:'local'|'pending'|'synced'|'error'|'disabled', pending:number, bytesInUse:number, lastAt:number|null }` |
| `sync:now` | `{}` | `{ started, pending }` |
| `trash:purge` | `{ confirm: true }` | `{ deleted }` |
| `import:preview` / `import:apply` | `{ text, mode: 'merge'|'replace', confirm?, backup? }` | `{ report }` |
| `import:upload` | `{ chunk, index, total }` (файлы >1 МиБ; части в `upload:*` стора `backup`) | `{ uploadId, received }` |
| `export:json` | `{ ids?: string[] }` | `{ json, filename }` |
| `backup:export` | `{}` | `{ json, filename }` |
| `progress:restore` (в content) | `{ url, progress }` | `{}` |
| `progress:start` (в content) | — (страницу сохранили, пока она открыта) | `{}` |
| `progress:update` | `{ url, canonicalKey, progress }` | `{ saved }` |
| `progress:get` | `{ url }` | `{ progress }` |
| `permissions:status` | `{}` | `{ granted: string[] }` |
| `tabs:save-window` | `{ windowId, confirm: true }` | `{ saved, skipped }` |
| `bookmarks:import-html` | `{ text }` или `{ uploadId }` | `{ report }` |
| `export:html` / `export:csv` | `{ ids? }` | `{ text, filename }` |
| `items:changed` (событие в страницы) | `{ scope }` | — |

- `sync:status` в таске 03 возвращает локальное состояние (`state:'local'|'disabled'`); реализацию заменяет таск 07, сигнатура не меняется.
- Запрос `chrome.permissions.request` живёт **в странице** (нужен жест пользователя), не в worker'е; worker только отдаёт `permissions:status`.
- Отправитель проверяется: `sender.id === chrome.runtime.id`, `sender.url` начинается с `chrome-extension://<id>/` либо `sender.tab` с разрешённым origin (только `progress:*`). Размер любого сообщения ≤ 1 МиБ, массив `ids` ≤ 5 000.

## Настройки

`theme: 'system'`, `lang: 'auto'`, `density: 'comfortable'|'compact'` (это и есть P1 «компактный режим»), `openMode: 'new-active'`, `vimEnabled: true`, `physicalKeys: false`, `trackReading: true`, `trackVideo: true`, `autoArchive: false`, `autoArchiveThreshold: 95`, `saveAndClose: false`, `syncEnabled: true`, `trashDays: 30`, `allowedHosts: string[]`.

## Тестовые швы

1. **Чистый домен** (`url`, `item`, `query`, `importer`) + `modules/ui/keys.js` — `bun test`.
2. **Хранилище** (`db`, `repository`, `merge`, `sync`, `migration`) — `bun test` с `fake-indexeddb` и подставным `chrome.storage` (`tests/fakes/chrome-storage.js`).
3. **Страницы** — Playwright на Chromium из Playwright, `dist/` как распакованное расширение, временный профиль.

## Что построили таски

### T01 — каркас

- `modules/domain/url.js`: `canonicalizeUrl(raw) → {ok:true,url,canonicalKey,domain} | {ok:false,code,message}` (коды `empty`, `invalid`, `unsupported-scheme`, `credentials`), `isCanonicalUrlError(r)`, `youtubeVideoId(url)`, `TRACKING_PARAMS`.
- `modules/domain/item.js`: `newItem({url,title,now,deviceId}) → Promise<Item>`, `itemId(key)`, `applyStatus(item,status,{now,deviceId})`, `bumpGroup`, `touchProgress(item,progress,{now,deviceId})`, `compareVersion(a,b)`, `progressPercent(item)` (≈ `null` без данных, `FINISHED_PERCENT = 98`), `isTrashExpired(item,{now,trashDays})`, `undoEntryFor(item,{now,ttlMs})`, `STATUS`, `GROUPS`, `DAY_MS`, `UNDO_TTL_MS`, `DEFAULT_TRASH_DAYS`.
- `modules/domain/query.js`: `matchesQuery(item,search)`, `filterItems(items,{section,filter,search,type,progress,source,date,now})`, `sortItems(items,sort,dir)`, `countItems(items)`.
- `modules/ui/i18n.js`: `initI18n({lang,browserLang,fetchImpl,getUrl})`, `t(key,params)`, `resolveLang(pref,browserLang)`, `currentLang()`, `applyI18n(root)`.
- `modules/ui/theme.js`: `applyTheme(pref,{root,media})`, `resolveTheme(pref,prefersDark)`, `watchTheme(pref,cb,opts)`, `applyDensity(density,root)`.
- `modules/ui/dom.js`: `el(tag,props,children)`, `clear(node)`, `fragment(children)`.
- Команды: `bun run key|icons|build|zip`; `bun run check` = typecheck + lint + test; тест исключает `options/importValidation.test.mjs` и `tests/release-package.test.mjs` (устаревшие, проверяют снятое поведение и заменённый `release.sh`).
- Manifest: команда сохранения называется `save-page`, `key` свой (id `jabgdibmangjmedpglfgfdhfchfbgiml`), приватный ключ вне репозитория.
- tsconfig пока исключает `background/`, `modules/chrome/`, `modules/localStore/`, `content/pagePosition.js` — их перепишут T03/T07/T08; после этого исключения снять.

### T02 — хранилище

- `modules/storage/db.js`: `STORE{ITEMS,OUTBOX,UNDO,TOMBSTONES,BACKUP}`, `openDb()`, `closeDb()`, `withTx(stores,mode,ctx=>…)` с `ctx.store(name) → {get,getAll,put,add,delete,count,index(name).{get,getAll,count}}`; `storageFailure`, `isStorageFailure`, `toStorageFailure`.
- `modules/storage/repository.js` (всё возвращает `{ok:true,…}` / `{ok:false,code,message}`): `getItem`, `listItems(query)`, `savePage/saveLink({url,title?,progress?,now?,deviceId?}) → {item,created}`, `setStatus(id,status,{…}) → {item,undo?}`, `updateItem(id,{title?,tags?,pinned?,localOnly?})`, `deleteForever(ids)`, `undoLast({…}) → {undone,item?,reason?:'empty'|'expired'|'stale'}`, `purgeExpired({now?,trashDays?})`, `replaceAll(items,{confirm:true})`, `stats() → {counts,total,local}`.
- `modules/storage/settings.js`: `SETTINGS_KEY='rl:settings'`, `DEFAULTS`, `normalizeSettings`, `getSettings/setSettings`, `onSettingsChanged`.
- `modules/storage/migration.js`: `runMigrations({now?,deviceId?}) → {ok:true,report:{alreadyDone?,migrated,skipped,backupKey,checksum}}`, `MIGRATION_STATE_KEY`, `MIGRATION_LOG_KEY`, `MIGRATION_SCHEMA_VERSION=1`.
- Отклонение от документа: снимок undo для `replaceAll` — одна запись `{id:'*',kind:'replace-all',before:Item[]}`; `purgeExpired` намеренно без undo.


