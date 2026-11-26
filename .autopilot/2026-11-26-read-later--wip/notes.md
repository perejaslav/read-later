# Read Later 9.3.0 — разведка кодовой базы

Дата: 26.11.2026. Источник: рабочая копия в `D:\github\read-later` (форк weierz/chrome-read-later 9.3.0, MV3, SHA `472bb9fa8119dc29db920963c36a37698c5840ae`).

## 1. Карта репозитория

Корень: `manifest.json` (62 стр., MV3, SW `background/background.js` type module, action popup, options_page, content_scripts `content/content.js` на `<all_urls>` при `document_start`, web_accessible_resources `content/pagePosition.js`, commands `chrome-read-later.willbc.com`/`_execute_action`, permissions `tabs, storage, contextMenus, favicon`, version 9.3.0); `package.json` (единственный скрипт `bun test`; devDeps `@types/chrome@0.0.268`, `eslint@9.4.0`, `playwright-core@1.62.1`); `bun.lock`; `release.sh` (sh + zip); `.eslintrc.json` (legacy, eslint 9 требует `ESLINT_USE_FLAT_CONFIG=false`).

`background/`: `background.js` (52) — регистрация `commands.onCommand`, `runtime.onMessage` (`open`, `dele`), `onPopupDisconnect`, `onStartup`, `storage.onSyncChanged`, `contextMenus.onClicked`, `onInstalled/onInstall/onUpdate`; `action.js` (75) — `saveSelection`, `savePage`, `openPage`, `removeDeletePages`, `migrateStorage`; `pageInfo.js` (147) — классы `PageInfo`/`PositionInfo`/`SelectionInfo`, `createPageInfo`, `initPageInfo`, `completePageInfo`; `request.js` (13) — `getTitle(url)` через `fetch`; `pageInfo.test.mjs`.

`content/`: `content.js` (16) — `onMessage`, динамический `import(getURL('content/pagePosition.js'))`, `info === 'get position'|'set position'`; `pagePosition.js` (82) — `ScrollPosition`, `VideoPosition`, `getPosition()`, `setPosition()`.

`popup/`: `popup.js` (28) — top-level await, `window.options`, `window.port`, `readingList.setup()`, `statusBar.setup()`; `action.js` (206) — `open`, `dele`, `undo`, `moveTo`, `copyUrl`, `archive`, `options`, fade-анимации; `filter.js` (91) — `getKeyBinding`, `getKeyAction`, `getClickType`, `getClickAction`; `reading-list/readingList.js` (127), `reading-list/readingItemGenerator.js` (142, `renderLiFrom`, `escapeHtml`), `reading-list/reading-list.css`, `status-bar/statusBar.js` (41), `selectionIcon.mjs`.

`archive/`: `archive.html` (71), `archive.js` (555) — PAGE_SIZE 100, SITE_LIMIT 30, UNDO_DURATION 6000, группировка по сайтам, сайдбар, undo-toast в памяти; `archiveView.mjs` (150) — чистые `filterArchivePages`, `groupArchivePages`, `splitMatches`, `getArchiveProgress`, `getArchiveKeyBinding`; `archive.css`.

`options/`: `options.html` (216) — секции general/archive/storage/import/export; `options.js` (503) — `readOptions`, очередь сохранения, импорт/экспорт; `readingListFormat.mjs` (57) — `parseReadingList`, `serializeReadingList`, `parseReadingListUrl`; `importValidation.test.mjs`.

`modules/`: `chrome/storage.mjs` (521) — `SyncStorage`/`LocalStorage`/`LocalSavedStorage`/`SessionStorage`, `getOptions`, `setOptions`, `sortSavedByLatest`, `getSavedPosition`, `setSavedPage`, `cleanupArchive`, `isSyncNearQuota`, `isSyncFull`, `getSyncCapacity`, `rebalanceHybridStorage`, `onSyncChanged`; `chrome/{runtime,tabs,commands,contextMenus}.mjs`; `localStore/localStore.mjs` (Dexie `deletedUrls`, таблицы `deletedSyncUrls`/`deletedLocalUrls`, `++id, &url`); `libraries/dexie.min.js`; `favicon.mjs` (`getSiteFaviconUrl` → gstatic, `getChromeFaviconUrl`, `applySiteFavicon`, `getSiteFaviconFallbackUrl`, `applyFaviconFallback`); `tooltip.mjs` (`setupTooltips`, `calculateTooltipPosition`); `styles/{theme,tooltip,frame}.css`; `prototypes/Object.mjs`, `prototypes/String.mjs`.

`icons/`: `logo-orange{16,32,48,128}.png`, `archive.svg`, `delete-black.svg`, `options.svg`, `question.svg`.

`tests/`: `release-package.test.mjs`; ручные страницы `archive-preview.html`, `options-save.html`, `popup-favicons.html`, `tooltip-controls.html`, `product-preview.html`. `scripts/`: `build-landing.mjs`, `generate-sync-full-fixture.mjs`, `deploy-landing.sh`.

## 2. Конвенции

- Нативные ES modules без бандлера; SW `"type": "module"`; страницы — `<script type="module">`; content — динамический `import()`.
- `.mjs` — переиспользуемые модули и все тесты (`*.test.mjs`); `.js` — page/background-скрипты.
- Импорты всегда с расширением, относительные.
- Стиль: 4 пробела, LF, одинарные кавычки, **без точек с запятой**, `key-spacing` с выравниванием, пробел перед скобками (`function setup ()`), классы PascalCase, константы UPPER_SNAKE.
- Состояние интерфейса — свойства `window` (`options`, `localOverflowUrls`, `lastKey`, `port`), не модули.
- Стили: `theme.css` (переменные `--accent`, `--surface`, `--border`, `--text`, `--muted`, `--success`, `--warning`, `--error`, `--video`, `--focus-ring`, dark через `prefers-color-scheme`) + `tooltip.css` + `frame.css` (`.settings-app`, `.sidebar`, `.option-list`, `.option-row`, `.segmented`, `.card`).
- **i18n отсутствует** — нет `_locales`, нет `chrome.i18n`, все строки английские.
- Тесты — `bun:test`, мок `globalThis.chrome`, `node:vm` для импорта.
- Playwright в devDeps, но E2E-тестов нет.

## 3. Сущности, которых коснётся работа

### 3.1 Модель записи (фактическая)

`background/pageInfo.js:initPageInfo()` собирает:
```js
{ url, title, favIconUrl, date, scroll: {top,bottom,height,percent}, video: {currentTime,duration,playbackRate,percent} }
```
`hasTitle` — временное; `completePageInfo()` при `!hasTitle` делает `fetch(url)` (`request.getTitle`). Для ссылки `SelectionInfo`: `url = selection.linkUrl`, `title = selection.selectionText || url`. Ключ записи = сам `page.url` (у overflow — префикс `saved:`).
Нет `id`, `canonicalKey`, `createdAt/updatedAt/lastOpenedAt`, `status`, `pinned`, `tags`, `versions`, `deletedAt`, `syncState`.

### 3.2 storage.mjs — публичный API

Константы `ARCHIVE_ITEM_LIMIT = 10000`, `ARCHIVE_TRIM_HEADROOM = 100`, `LOCAL_SAVED_PREFIX = 'saved:'`, `SYNC_RETRY_DELAY = 60000`. Инстансы `sync`, `local`, `localSaved`, `session`. База `Storage`: `get`, `set`, `remove`, `clear`, `getKeys`, `getBytesInUse`, `sortByLatest`, `getPosition` (без guard — падает на записи без `scroll`/`video`). `LocalStorage.count()`, `SessionStorage.{getArray,setArray,popArray,initSessionKeys}`.
Функции: `getOptions`, `setOptions` (local + `syncPending`, затем sync без device-only ключей), `sortSavedByLatest`, `getSavedPosition`, `setSavedPage` → `{syncSaved}|{syncSaved:false,deferred}|{syncSaved:false,error}`, `cleanupArchive`, `isSyncNearQuota` (≥90%), `isSyncFull` (≥99% или MAX_ITEMS), `getSyncCapacity`, `getLocalOverflowCount/Urls`, `removeHybridSavedPage`, `rebalanceHybridStorage`, `onSyncChanged`.

### 3.3 Ключи chrome.storage

sync: `<url>` (активная запись), `options`. local: `<url>` (архивная копия), `options`, `saved:<url>` (overflow). session: `deletedSyncUrls`, `archiveCleanedAt`.

### 3.4 IndexedDB/Dexie

`modules/localStore/localStore.mjs`: `new Dexie('deletedUrls')` v1→4, таблицы `deletedSyncUrls`, `deletedLocalUrls`, схема `++id, &url`; методы `pushToArray`, `getArray`, `popArray`, `clear`. Единой БД записей нет — только очередь удалений.

### 3.5 RPC

`runtime.onMessage({message,data})`: `'open'` → `openPage({url,currentTab,active,isArchive?})`; `'dele'` → `pushToArray('deletedSyncUrls', url)`. Отдельный порт `runtime.connect()` — детект закрытия popup → `removeDeletePages`.
`tabs.sendMessage(tabId, {info:'get position'})` → `{scroll:{top,bottom,height}, video:{currentTime,duration,playbackRate}}`; `{...position, info:'set position'}` — восстановление.
`openPage`: `tabs.create/update` → ждёт `status === 'complete'` → шлёт `set position`.
`savePage`: получает позицию → `getOptions()` → если не `keepSavedTab` — **закрывает вкладку** → только потом `updateStorage` (порядок обратный требуемому).

### 3.6 content/pagePosition.js

`getPosition`: `ScrollPosition` — `top = pageYOffset`, `bottom = scrollY + innerHeight`, `height = max(body/documentElement.scrollHeight|offsetHeight|clientHeight)`; `VideoPosition` — `document.getElementsByTagName('video')[0]`, `duration || 1`, `playbackRate || 1`.
`setPosition`: scroll — `top / height * height` с `behavior:'smooth'`; video — `currentTime` сразу, без ожидания metadata.
Слушателей `scroll`/`timeupdate`/`pause`/`seeked`/`visibilitychange`/`pagehide` нет: позиция снимается только при сохранении.

### 3.7 popup

`readingList.setup()`: `initDomFromStorage` (весь список сразу, `sortSavedByLatest`), `loadSiteFavicons`, `setupItemHoverBehavior`, `observeClippedRows` (IntersectionObserver), `activeFirstLi`, `updateStateOnMouseMove`, `doActionOnMouseClick`, `doActionOnBodyKeyDown`.
`renderLiFrom` — шаблон `li#date > img + a.url-only|scroll-title|mixed-hover + span.percent`, вставка через `insertAdjacentHTML`.
Клавиши `filter.js`: Enter, Meta+Enter, Alt+Enter, Backspace, Meta+z, Meta+Arrow, j/k/Arrow, o/O, gg/G, dd, u, yy, A/H, `,`, `?`; `gg/dd/yy` по `window.lastKey` **без тайм-аута**; нет Home/End, `a`, `p`, `Esc`, нет режима выключения Vim, нет `isComposing`/contenteditable.
`action.dele()`: fadeOut + `'dele'`, фактическое удаление — на `onPopupDisconnect`. Undo — `popArray` + fadeIn, только пока строка в DOM.

### 3.8 archive.js

PAGE_SIZE 100, SITE_LIMIT 30, UNDO_DURATION 6000. `init()` → `storage.local.sortByLatest()` + `getOptions()` → `applyFilter()` → `render()` (группы по сайтам, `replaceChildren`), `renderSites()`. `createItem` — `li.archive-item[data-url]`, favicon, `.item-title` с tooltip, `.item-url`, `<mark>` через `splitMatches`, `.percent`. Клавиши: Enter/o, Meta+Enter/O, j/k/Arrow, gg/G, Meta+Arrow, dd/Backspace/Delete, u/Meta+z, yy, `/`, `,`, `?`, Escape. `removeItem` удаляет только локальную копию; undo — в памяти.

### 3.9 options.js

`readOptions()` → 7 ключей (`itemNewTab`, `keepSavedTab`, `itemHoverMode`, `selectedItemIconMode`, `countFormat`, `archiveMode`, `archiveRetentionDays`). `saveOptions()` — очередь + `optionsChangeId` против гонок, откат формы при ошибке. Импорт: `parseReadingList` → `parseReadingListUrl` → `setSavedPage`, счётчики `{success, failed, skipped, usedLocalFallback}`. Экспорт: `simplifyPage` → `{timestamp,title,url,scroll?,video?}`, `serializeReadingList`, файл `reading-list-YYYY-MM-DD.json|jsonl`.

### 3.10 favicon / tooltip / theme

`getSiteFaviconUrl` — внешний `https://t0.gstatic.com/faviconV2` (нарушает R33); `getChromeFaviconUrl` → `chrome-extension://<id>/_favicon/?pageUrl=…&size=32`; fallback — inline SVG с первой буквой хоста.
`tooltip.mjs` — `div#project-tooltip[role=tooltip]`, атрибуты `data-tooltip`, `data-tooltip-detail`, `data-tooltip-delay`, `calculateTooltipPosition` (top/bottom, отступ 8).
`theme.css` — переменные перечислены выше, отдельного переключателя темы нет.

## 4. Команды

- `bun test` — 10 файлов тестов: `modules/chrome/storage.test.mjs`, `modules/favicon.test.mjs`, `modules/tooltip.test.mjs`, `background/pageInfo.test.mjs`, `popup/selectionIcon.test.mjs`, `popup/reading-list/readingItemGenerator.test.mjs`, `archive/archiveView.test.mjs`, `options/readingListFormat.test.mjs`, `options/importValidation.test.mjs`, `tests/release-package.test.mjs`.
- Не покрыто: `popup/filter.js`, `popup/action.js`, `background/action.js`, `content/*`, DOM-логика archive/options, `scripts/*`, реальный Chrome.
- Линт: `npx eslint .` (legacy-конфиг).
- Релиз: `sh release.sh` → `chrome-read-later.zip` (нужны `sh`, `zip`, `unzip`).

## 5. Пробелы относительно ТЗ (факты по коду)

**Состояния/удаление:** нет inbox/archived/trashed и корзины; удаление отложено до `onPopupDisconnect` и теряется при падении worker; нет toast «Удалено — Отменить» 8 с; undo живёт в памяти страницы; удаление в архиве убирает только локальную копию.
**Popup:** нет кнопки сохранения, поиска, фильтров, badge inbox; рендер всех строк сразу; ширина 400px фиксирована; в строке нет домена, даты, статуса хранения, действий.
**Клавиатура:** `gg/dd/yy` без тайм-аута; нет Home/End, `a`, `p`, `Esc`, режима выключения Vim, учёта IME/раскладки/`event.code`.
**Архив:** плоская лента без разделов, фильтров по типу/прогрессу/источнику/дате и сортировки; поиск только по title+url; пагинация по 100 есть.
**Сохранение:** вкладка закрывается до записи; `completePageInfo` делает `fetch(url)` даже для ссылки из контекстного меню; нет нормализации URL (utm/trailing slash/youtu.be), принимаются `file:`, `chrome:`, `about:`; повторное сохранение перезаписывает прогресс.
**Чтение:** `percent` считается иначе; восстановление только пропорциональное, `smooth`, без якорей/повторов/отмены; нет сбора во время чтения; content script статически на `<all_urls>`.
**Видео:** первый `<video>` без проверки видимости/VOD; нет YouTube-адаптера, `mediaKey`, SPA-переключения; `duration || 1`; восстановление без ожидания metadata.
**Данные/sync:** три хранилища + Dexie-очередь вместо единой IndexedDB; нет tombstones, Lamport/deviceId, LWW, `onChanged`-реконсиляции; нет `chrome.alarms`; нет статусов хранения в UI; `getPosition` падает на записях без `scroll`/`video`.
**Настройки/i18n/темы:** нет RU/EN, темы (только системная), плотности, режима клавиш, разрешений сайтов, режима sync/local, срока корзины, справки/версии/лицензии.
**Разрешения/идентификаторы:** `tabs, storage, contextMenus, favicon`; нет `activeTab`, `scripting`, `alarms`, `optional_host_permissions`; остались чужие идентификаторы команд и ссылки на исходный репозиторий.
**Импорт/экспорт:** нет `schemaVersion`/`exportedAt`/`items`/`settings`, нет лимитов размера, предпросмотра, «заменить всё», транзакционности.

## 6. Переиспользуемо / переписывать

**Как есть:** `modules/tooltip.mjs` + `tooltip.css`; `modules/styles/theme.css` и `frame.css` (дополнить переключателем темы); `archive/archiveView.mjs` (расширяемо); `popup/reading-list/readingItemGenerator.js` (`escapeHtml`, title-scroll); `selectionIcon.mjs`; `modules/chrome/{tabs,runtime,commands,contextMenus}.mjs`; `options/readingListFormat.mjs`; `background/pageInfo.js` (классы и структура, с новыми полями); `content/content.js` (схема динамического импорта); `getChromeFaviconUrl`/`applyFaviconFallback`/`getSiteFaviconFallbackUrl`.

**Переписывать:** `content/pagePosition.js` целиком; `modules/chrome/storage.mjs` и `modules/localStore/localStore.mjs` (единая IndexedDB, outbox, tombstones, версии, alarms); `background/action.js` (порядок «записать → закрыть», без `fetch`, guard позиции); `background/background.js` (RPC-таблица, badge, alarms, onChanged); popup UI и `filter.js`/`action.js`; `archive/archive.js` (разделы, фильтры, сортировка, корзина); `options/*`; i18n с нуля; `manifest.json`; `completePageInfo` и favicon-логику.
