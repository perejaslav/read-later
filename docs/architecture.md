# Архитектура Read Later 1.1.2

Документ описывает то, что реально лежит в коде: схему базы, формат записи, протокол
Chrome Sync, миграции и путь прогресса чтения. Имена модулей и функций совпадают с
`interfaces.md` сборки.

## 1. Слои

```
popup/  archive/  options/          страницы: разметка и связывание
        │  chrome.runtime.sendMessage({type, payload})
        ▼
background/background.js            единственный координатор и писатель
  rpc.js          конверт, проверка отправителя и размера, роутинг
  handlers.js     записи, статусы, undo, импорт/экспорт, настройки
  progress.js     progress:get / progress:update от content script
  menus/commands/badge/alarms/events  события Chrome
        │
        ▼
modules/storage/  db.js · repository.js · merge.js · sync.js · settings.js · migration.js
        │
        ▼
IndexedDB `read-later`             chrome.storage.local (`rl:*`)
```

Правила: UI не открывает IndexedDB — только RPC; content script не видит базу и
список записей; модули домена не импортируют UI; состояние не живёт в глобальных
переменных service worker.

## 2. Схема данных

### Запись (`items`)

| Поле | Тип | Смысл |
|---|---|---|
| `id` | string | `sha256Hex(canonicalKey)`; одинаковый URL → одинаковый id на любом устройстве |
| `url` | string | адрес, по которому сохранили (с трекингом, если он был) |
| `canonicalKey` | string | нормализованный URL: без `utm_*`, `fbclid`, `gclid`; параметры отсортированы; hash сохранён |
| `title` | string | заголовок страницы или текст ссылки |
| `domain` | string | хост для группировки и favicon |
| `createdAt`, `updatedAt`, `lastOpenedAt` | number | миллисекунды; `lastOpenedAt` пишется при успешном `item:open` и меняет только группу `metadata` |
| `status` | `inbox` \| `archived` \| `trashed` | состояние |
| `statusChangedAt` | number | когда статус сменился |
| `pinned` | boolean | закрепление |
| `folder` | string (optional) | одна плоская папка; `''` — без папки, отсутствие поля — старая запись 1.0.0 |
| `folderVersion` | `{c, d}` (optional) | независимая версия папки; для 1.1.0 используется версия metadata |
| `progress.scroll` | object \| null | `scrollTop`, `scrollHeight`, `viewportHeight`, `ratio`, `anchor`, `capturedAt` |
| `progress.video` | object \| null | `currentTime`, `duration`, `playbackRate`, `mediaKey`, `at` |
| `versions` | `{status, metadata, progress}` | у каждой группы `{c: number, d: string}` — счётчик и id устройства |
| `syncState` | `local` \| `pending` \| `synced` \| `error` | состояние репликации |
| `syncReason` | `too-large` \| `quota` \| `offline` \| `disabled` \| null | причина |
| `localOnly` | boolean | «только локально» |
| `generation` | number | поколение записи; растёт при безвозвратном удалении |
| `deletedAt` | number \| null | время удаления |

`progress.anchor` — устойчивый селектор или id, до 120 символов текста и смещение от
верхнего края. Якорь остаётся только локально: в Chrome Sync он не уезжает.

### Сторы IndexedDB `read-later` v1

| Стор | keyPath | Индексы | Содержимое |
|---|---|---|---|
| `items` | `id` | `canonicalKey` (unique), `status`, `createdAt`, `updatedAt`, `lastOpenedAt`, `domain`, `syncState` | записи |
| `outbox` | `seq` (autoIncrement) | `nextAt` | `{kind: 'upsert'\|'delete'\|'demote', id, attempts, nextAt}` |
| `undo` | `key` (autoIncrement) | `expiresAt` | снимки `{before, at, expiresAt, consumed}` |
| `tombstones` | `id` | `deletedAt` | `{generation, version, deletedAt, syncState}` |
| `backup` | `key` | — | сырой дамп старых данных перед миграцией |

В `chrome.storage.local`: `rl:settings`, `rl:meta`, `rl:migration:state`,
`rl:migration:log`, `rl:sync` (счётчики записей за час, backoff). В
`chrome.storage.session`: `rl:popup:view`, `rl:archive:view`.

### Транзакции

Запись и её задание синхронизации коммитятся одной транзакцией
`withTx([items, outbox], 'readwrite')`. Снимок undo для «в корзину»,
`deleteForever` и `replaceAll` пишется в той же транзакции. Поэтому падение worker
не оставляет запись без задания и наоборот.

### Undo, корзина, tombstone

- Снимок undo одноразовый: применяется, только если версия группы не изменилась,
  иначе `{undone: false, reason: 'stale'}`. Стек — 10 снимков, живут 10 минут.
- `setStatus(..., 'trashed')` — обычный upsert `i:<id>`, корзина синхронизируется
  как статус.
- `t:<id>` пишется только при безвозвратном удалении и очистке корзины; маркер живёт
  90 дней, а `generation` защищает новую запись того же URL от старого маркера.
- Маркер не удаляется при переполнении квоты: он остаётся локально, а `syncStatus()`
  сообщает о состоянии хранилища.

## 3. Протокол Chrome Sync

Ключи: `i:<id>` — запись, `t:<id>` — удаление, `d:<id>` — снятие репликации.
Настройки — отдельный ключ. Формат записи — короткие имена полей (`u`, `k`, `t`,
`st`, `fd`, `pr`, `vs`…), версия схемы `v: 1`. Якорь и геометрия прокрутки в облако
не уходят; остаются доля, `scrollTop`, высоты и время. `fd` — папка; запись 1.0.0
поля не имеет, и слияние не стирает из-за этого локальную папку.

Ограничения и как они соблюдаются:

- 102 400 байт всего — расчёт через `getBytesInUse`, резерв 15 % (то есть полезная
  ёмкость ≈ 87 КиБ), отдельный запас под `t:`/`d:` и настройки;
- 8 192 байта на ключ+значение — `packItem` считает фактический размер; запись
  больше лимита не отправляется, остаётся `local` с причиной `too-large`;
- 512 элементов — новая запись не вытесняет старую, а ждёт в outbox (FIFO); удаления и
  обновления уже отправленных записей идут мимо неё, иначе место не освободится;
- 120 записей/мин и 1 800/час — счётчики в `rl:sync`, пакет ≤ 20 ключей за проход;
- повторы — `chrome.alarms` с экспоненциальным backoff 1 мин → 1 час и дрожанием
  ±20 %, а не вечно живой worker.

Слияние — по группам `status`, `metadata`, `progress` и отдельно по `folderVersion`. Поля Sync: `fd` — папка, `fv` — её версия. Отсутствие `fd` не равно пустой папке. При расхождении с облаком ставится одна долговечная задача повторной отправки. Внутри группы действует LWW
по `(c, d)`: больше счётчик, при равенстве — лексикографически больше id устройства.
Входящая версия поднимает локальный счётчик до `max`. Прогресс не переписывает
статус и метаданные, кроме включённого автоархива: тогда запись из очереди
переходит в архив, когда доля прочитанного текста достигает порога.

Удаление: `t:<id>` применяется, только если `generation` совпадает и версия маркера
не старше локальной. Иначе запись остаётся — старый tombstone не убивает новое
поколение.

Снятие репликации: `d:<id>` пишется, затем удаляется `i:<id>`. Второе устройство,
получив `d:<id>`, оставляет запись и ставит `localOnly`, но не удаляет её.

Единственный вход удалённых изменений — `chrome.storage.onChanged` в worker
(`handleRemoteChanges`); `sync:status` и `sync:now` — публичные RPC.

## 4. Прогресс

`content/content.js` регистрируется динамически только для доменов, на которые
выдано разрешение (`modules/permissions.js`, id `rl-progress-<hash>`). На странице
он спрашивает `progress:get`: если записи нет — молчит. Если есть — восстанавливает
позицию и затем слушает `scroll`, `visibilitychange`, `pagehide`, `timeupdate`,
`pause`, `seeked`, `ended`.

- Снимок — не чаще раза в 4 секунды, плюс на паузе и скрытии вкладки.
- Восстановление: якорь → текстовый фрагмент → пиксель (если высоты совпали) →
  доля. Не больше 3 попыток за 5 секунд; `wheel`, `touchmove` и клавиши прокрутки
  немедленно отменяют коррекцию.
- Видео: первый подходящий видимый VOD; для YouTube — отдельный адаптер по `videoId`.
  Восстановление после `loadedmetadata`/`canplay`, без autoplay и без изменения
  громкости; при смене `mediaKey` слушатели пересоздаются, старая секунда не
  переносится.
- Короткая страница без прокрутки прогресс не пишет: в интерфейсе «—», а не 100 %.
- Автоархив (`autoArchive`, по умолчанию выключен) срабатывает на `progress:update`,
  когда доля прочитанного текста ≥ `autoArchiveThreshold` (по умолчанию 95 %), и
  только для записи из очереди. Прогресс видео автоархив не включает. Смена
  статуса и прогресс коммитятся одной транзакцией с заданием outbox.

## 5. Миграции

`modules/storage/migration.js` переносит данные исходного форка: ключи-URL в
`chrome.storage.sync`/`local`, префикс `saved:` для переполнения, ключ `options`.

Порядок фиксирован: прочитать → проверить каждую запись → сложить сырой дамп в стор
`backup` → построить записи → сверить количество и контрольную сумму → только потом
удалить исходные ключи. Журнал шагов лежит в `rl:migration:state`; прерванный запуск
продолжается с журнала, а не начинается заново. Повторный запуск идемпотентен: если
бэкап старше правки пользователя, запись сливается по версиям групп, а не
перезаписывается дампом.

Запуск: `background/lifecycle.js` вызывает `runMigrations()` первым шагом `start()`
на `onInstalled`, `onStartup` и при каждом пробуждении worker'а — событие, разбудившее
worker, доводит прерванную миграцию до конца. Сбой миграции не останавливает меню,
alarms и badge,
но виден в журнале и в консоли worker. Модуль и его сценарии (включая аварию
посередине и повторный запуск) покрыты `tests/storage/migration.test.mjs`; факт
запуска в браузере проверяет `scripts/e2e.mjs` по `rl:migration:state`.

## 6. Сборка и поставка

- `scripts/build.mjs` копирует только нужные каталоги в `dist/`, проверяет manifest,
  версии, обязательные и запрещённые разрешения, наличие файлов и приводит переводы
  строк текстовых файлов к LF. Поэтому `core.autocrlf` не меняет байты поставки.
- `.gitattributes` фиксирует `text=auto eol=lf` для текста и `binary` для
  `png`/`ico`/`webp`/`zip`; свежий клон, `bun run build` и `bun run zip` в нём
  дают тот же SHA-256, что и рабочее дерево.
- `scripts/zip.mjs` собирает детерминированный ZIP: фиксированные даты 1980-01-01,
  сортировка, `deflate`, `manifest.json` в корне.
- `scripts/e2e.mjs` — Playwright: Chromium, временный профиль,
  `--disable-extensions-except`/`--load-extension`, локальный HTTP-сервер на Bun.
- `scripts/perf.mjs` — 1 000 записей, P95 из 20 повторов и отдельный холодный старт.

Каталог `dist/` не содержит тестов, карт и `node_modules`. Легаси-модули
(`modules/libraries/dexie.min.js`, `modules/localStore/`, `modules/prototypes/`,
`modules/chrome/`) удалены из репозитория, поэтому в `dist/` и ZIP их нет; сборка
копирует `modules/` целиком, но в нём остаются только используемые модули.
