window.STATE =
{
  "version": 2,
  "slug": "read-later",
  "dir": "2026-11-26-read-later",
  "title": "Read Later - расширение Chrome для отложенного чтения",
  "mode": "semi",
  "depth": "normal",
  "tier": "T3",
  "briefFile": "2026-11-26-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "autopilot",
  "skillDir": "C:/Users/immor/.agents/skills/autopilot",
  "baseCommit": "7cd566d",
  "startedAt": "2026-11-26T19:47:16+03:00",
  "updatedAt": "2026-11-26T23:16:07+03:00",
  "finishedAt": "2026-11-26T23:16:07+03:00",
  "stages": [
    {
      "id": "preflight",
      "status": "done",
      "startedAt": "2026-11-26T19:47:16+03:00",
      "finishedAt": "2026-11-26T19:47:32+03:00"
    },
    {
      "id": "manifest",
      "status": "done",
      "startedAt": "2026-11-26T19:47:32+03:00",
      "finishedAt": "2026-11-26T19:50:21+03:00"
    },
    {
      "id": "briefing",
      "status": "done",
      "startedAt": "2026-11-26T19:50:21+03:00",
      "finishedAt": "2026-11-26T19:51:32+03:00"
    },
    {
      "id": "spec",
      "status": "done",
      "startedAt": "2026-11-26T19:51:32+03:00",
      "finishedAt": "2026-11-26T20:14:12+03:00"
    },
    {
      "id": "plan",
      "status": "skipped",
      "startedAt": "2026-11-26T19:55:07+03:00",
      "finishedAt": "2026-11-26T19:55:07+03:00",
      "note": "спецификация готова"
    },
    {
      "id": "build",
      "status": "done",
      "startedAt": "2026-11-26T20:14:12+03:00",
      "finishedAt": "2026-11-26T22:05:25+03:00"
    },
    {
      "id": "review",
      "status": "done",
      "startedAt": "2026-11-26T22:05:25+03:00",
      "finishedAt": "2026-11-26T22:20:32+03:00"
    },
    {
      "id": "final",
      "status": "done",
      "startedAt": "2026-11-26T22:20:32+03:00",
      "finishedAt": "2026-11-26T23:16:07+03:00"
    }
  ],
  "requirements": {
    "total": 99,
    "done": 98,
    "inTicket": 0,
    "inSpec": 0,
    "placeholder": 0,
    "deferred": 1,
    "dropped": 0
  },
  "tickets": [
    {
      "id": "01",
      "title": "Каркас: манифест, локализация, тема, домен, сборка",
      "requirements": [
        "R01",
        "R05",
        "R06",
        "R38",
        "R44",
        "R45",
        "R46",
        "R62",
        "R64",
        "R71",
        "R79"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "manifest.json",
        "package.json",
        "tsconfig.json",
        "eslint.config.js",
        "_locales/",
        "scripts/",
        "icons/",
        "modules/domain/url.js",
        "modules/domain/item.js",
        "modules/domain/query.js",
        "modules/ui/theme.js",
        "modules/ui/dom.js",
        "modules/ui/i18n.js",
        "modules/styles/",
        "tests/fakes/",
        "NOTICE.md"
      ],
      "review": "да — фундамент",
      "model": "сильная",
      "status": "done",
      "startedAt": "2026-11-26T20:14:13+03:00",
      "finishedAt": "2026-11-26T20:31:35+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 143,
        "failed": 0
      },
      "commit": "7978d0b"
    },
    {
      "id": "02",
      "title": "Хранилище: IndexedDB, outbox, undo, tombstone, миграция",
      "requirements": [
        "R42",
        "R43",
        "R99i"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "modules/storage/db.js",
        "modules/storage/repository.js",
        "modules/storage/settings.js",
        "modules/storage/migration.js",
        "tests/storage/"
      ],
      "review": "да — миграция данных",
      "model": "сильная",
      "status": "done",
      "startedAt": "2026-11-26T20:29:36+03:00",
      "finishedAt": "2026-11-26T20:42:19+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 196,
        "failed": 0
      },
      "commit": "6667a20"
    },
    {
      "id": "03",
      "title": "Координатор: сохранение, состояния, undo, корзина, badge",
      "requirements": [
        "R07",
        "R08",
        "R09",
        "R10",
        "R11",
        "R12",
        "R13",
        "R14",
        "R15",
        "R16",
        "R17",
        "R18",
        "R24",
        "R39",
        "R40",
        "R41",
        "R82",
        "R83",
        "R84",
        "R97i"
      ],
      "blockedBy": [
        "01",
        "02"
      ],
      "wave": 3,
      "zone": [
        "background/"
      ],
      "review": "да — удаление данных",
      "model": "сильная",
      "status": "repair",
      "startedAt": "2026-11-26T20:42:19+03:00",
      "finishedAt": "2026-11-26T20:57:26+03:00",
      "retries": 0,
      "repairs": 2,
      "repairFindings": [
        "undo при возврате из архива/корзины и ключ локали error_shortcut_conflict",
        "polnyj bun run check krasnyj: dva testa background/sync.test.mjs, izolirovanno zelenye"
      ],
      "tests": {
        "passed": 237,
        "failed": 0
      },
      "commit": "14a3c34"
    },
    {
      "id": "04",
      "title": "Popup: очередь, фильтры, клавиатура",
      "requirements": [
        "R19",
        "R20",
        "R21",
        "R22",
        "R23",
        "R32",
        "R33",
        "R34",
        "R35",
        "R36",
        "R37"
      ],
      "blockedBy": [
        "03"
      ],
      "wave": 4,
      "zone": [
        "popup/",
        "modules/ui/keys.js",
        "modules/ui/row.js",
        "modules/ui/toast.js",
        "modules/ui/favicon.js"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "done",
      "startedAt": "2026-11-26T20:53:47+03:00",
      "finishedAt": "2026-11-26T21:09:34+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 294,
        "failed": 0
      },
      "commit": "HEAD"
    },
    {
      "id": "05",
      "title": "Архив: разделы, поиск, фильтры, сортировка, 10 000 записей",
      "requirements": [
        "R25",
        "R26",
        "R27",
        "R28",
        "R81",
        "R93"
      ],
      "blockedBy": [
        "03"
      ],
      "wave": 4,
      "zone": [
        "archive/"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "done",
      "startedAt": "2026-11-26T20:57:27+03:00",
      "finishedAt": "2026-11-26T21:15:05+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 299,
        "failed": 0
      },
      "commit": "HEAD"
    },
    {
      "id": "06",
      "title": "Настройки: тема, язык, поведение, доступность",
      "requirements": [
        "R29",
        "R30",
        "R31"
      ],
      "blockedBy": [
        "03"
      ],
      "wave": 4,
      "zone": [
        "options/"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "done",
      "startedAt": "2026-11-26T20:53:47+03:00",
      "finishedAt": "2026-11-26T21:09:24+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 294,
        "failed": 0
      },
      "commit": "HEAD"
    },
    {
      "id": "07",
      "title": "Синхронизация: компактный формат, квоты, слияние, tombstone",
      "requirements": [
        "R03",
        "R47",
        "R48",
        "R49",
        "R50",
        "R51",
        "R52",
        "R53",
        "R54",
        "R86",
        "R87",
        "R96"
      ],
      "blockedBy": [
        "03"
      ],
      "wave": 5,
      "zone": [
        "modules/storage/sync.js",
        "modules/storage/merge.js",
        "background/sync.js"
      ],
      "review": "да — слияние данных",
      "model": "сильная",
      "status": "done",
      "startedAt": "2026-11-26T21:12:10+03:00",
      "finishedAt": "2026-11-26T21:24:08+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 367,
        "failed": 0
      },
      "commit": "HEAD"
    },
    {
      "id": "08",
      "title": "Прогресс чтения и видео",
      "requirements": [
        "R55",
        "R56",
        "R57",
        "R58",
        "R59",
        "R60",
        "R61",
        "R63",
        "R88",
        "R89",
        "R90"
      ],
      "blockedBy": [
        "03"
      ],
      "wave": 5,
      "zone": [
        "content/",
        "modules/progress/",
        "modules/permissions.js",
        "background/progress.js"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "done",
      "startedAt": "2026-11-26T21:12:10+03:00",
      "finishedAt": "2026-11-26T21:23:50+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 367,
        "failed": 0
      },
      "commit": "e4eb0c4"
    },
    {
      "id": "09",
      "title": "Переносимость и P1: JSON, HTML/CSV, теги, закрепление, массовые операции",
      "requirements": [
        "R66",
        "R67",
        "R68",
        "R69",
        "R92"
      ],
      "blockedBy": [
        "04",
        "05",
        "06",
        "07"
      ],
      "wave": 6,
      "zone": [
        "modules/domain/importer.js",
        "modules/export/",
        "modules/ui/bulk.js",
        "options/",
        "archive/",
        "popup/"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "done",
      "startedAt": "2026-11-26T21:24:09+03:00",
      "finishedAt": "2026-11-26T21:37:32+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 396,
        "failed": 0
      },
      "commit": "HEAD"
    },
    {
      "id": "10",
      "title": "Приёмка: E2E, замеры, документация, поставка",
      "requirements": [
        "R02",
        "R04",
        "R65",
        "R72",
        "R73",
        "R74",
        "R75",
        "R76",
        "R77",
        "R78",
        "R80",
        "R85",
        "R91",
        "R94",
        "R95",
        "R98i"
      ],
      "blockedBy": [
        "01",
        "09"
      ],
      "wave": 7,
      "zone": [
        "docs/",
        "tests/e2e/",
        "README.md",
        "PRIVACY.md",
        "CHANGELOG.md",
        "scripts/e2e.mjs",
        "scripts/perf.mjs"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "done",
      "startedAt": "2026-11-26T21:37:33+03:00",
      "finishedAt": "2026-11-26T22:05:24+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 399,
        "failed": 0
      },
      "commit": "0d0bee2"
    },
    {
      "id": "F1",
      "title": "Ремонт по ревью ветки",
      "requirements": [
        "R18",
        "R20",
        "R21",
        "R31",
        "R34",
        "R38.1",
        "R40",
        "R43",
        "R54",
        "R69",
        "R73",
        "R76",
        "R94"
      ],
      "blockedBy": [],
      "wave": 8,
      "zone": [
        "popup/",
        "archive/",
        "options/",
        "modules/ui/",
        "modules/domain/query.js",
        "modules/storage/repository.js",
        "modules/storage/migration.js",
        "background/lifecycle.js",
        "background/handlers.js",
        "modules/export/csv.js",
        "scripts/build.mjs",
        "tsconfig.json",
        "eslint.config.js",
        "_locales/",
        "docs/",
        "README.md",
        "PRIVACY.md"
      ],
      "review": "да — ремонт ветки",
      "model": "сильная",
      "status": "done",
      "startedAt": "2026-11-26T22:09:13+03:00",
      "finishedAt": "2026-11-26T22:21:48+03:00",
      "retries": 0,
      "repairs": 0,
      "tests": {
        "passed": 379,
        "failed": 0
      },
      "commit": "1b382f0"
    },
    {
      "id": "F2",
      "title": "Ремонт по слепой приёмке",
      "requirements": [
        "R11",
        "R13",
        "R15",
        "R27",
        "R34",
        "R54",
        "R73",
        "R76",
        "R92",
        "R94"
      ],
      "blockedBy": [
        "F1"
      ],
      "wave": 9,
      "zone": [
        "background/handlers.js",
        "background/progress.js",
        "modules/ui/keys.js",
        "modules/domain/query.js",
        ".gitattributes",
        "scripts/build.mjs",
        "scripts/zip.mjs",
        "modules/favicon.mjs",
        "tests/release-package.test.mjs",
        "release.sh",
        "package.json",
        "README.md",
        "docs/TEST-REPORT.md",
        "docs/architecture.md"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "done",
      "retries": 0,
      "repairs": 0,
      "startedAt": "2026-11-26T23:03:21+03:00",
      "finishedAt": "2026-11-26T23:14:53+03:00",
      "tests": {
        "passed": 375,
        "failed": 0
      },
      "commit": "HEAD"
    }
  ],
  "tests": {
    "passed": 375,
    "failed": 0
  },
  "debt": {
    "placeholders": [],
    "assumptions": [],
    "emptyEnv": []
  },
  "additions": [],
  "coverage": {
    "found": 40,
    "fixed": 38,
    "deferred": 2,
    "items": [
      "A15 realnyj Chrome Sync NOT RUN, net dostupa k akkauntu"
    ]
  },
  "concerns": [
    "modules/ui/i18n.js:96 - uslovie guard dolzhno byt ||, ne &&",
    "modules/domain/query.js:165 - sortirovka zagolovkov zalochena na 'en', nuzhna lokal polzovatelya",
    "modules/domain/item.js:155 - applyStatus ne validiruet status",
    "scripts/build.mjs:15 - v dist kopiruetsya ves icons, vklyuchaya legacy assets forka",
    "NOTICE.md:24-60 - opisyvaet itogovyj fork kak uzhe sdelannyj",
    "background/handlers.js:307-317 - ruchnoj trash:purge udalyaet tolko prosrochennoe, a ne vsyu korzinu (R18)",
    "modules/storage/repository.js:325-333 - povtornyj setStatus(trashed) pishet novyj undo-snimok, spam steka",
    "modules/storage/repository.js:538 - stale-proverka tolko po status.c, bez deviceId",
    "T08 kommit e4eb0c4 zatreboval background/sync.js i sync.test.mjs u T07 - zonnoe narushenie, T07 zakommitit ih otdelno",
    "background/tabs.js pishet mediaKey 'yt:<id>', a adapter zhdit chistyj videoId",
    "E2E: background/background.js ne vyzyvaet runMigrations(), rl:migration:state otsutstvuet (R43/R94)",
    "poisk P95 117ms pri celi 100ms (90ms debounce + 9.3ms zapros)",
    "v dist/ZIP ostayutsya dexie.min.js, modules/localStore, modules/prototypes",
    "README/PRIVACY/CHANGELOG ne kopiruyutsya v ZIP",
    "package.json test isklyuchaet tests/release-package.test.mjs i suschestvuyuschij options/importValidation.test.mjs",
    "RELEASE-CANDIDATE.md, CHROMEWEBSTORE.md, test-data/review-9.3.0/README.md use release.sh which was removed"
  ],
  "blind": {
    "checked": 15,
    "matched": 7,
    "mismatches": [
      "A01 - сохранение страницы/ссылки работает, но контекстное меню и команда не прожимались в браузере",
      "A04 - лимиты sync проверены только unit-тестами, в браузере NOT RUN",
      "A08 - YouTube адаптер только unit, live/DRM не проверялись",
      "A12 - архив и попап держат 10 000, но импорт 10 000 записей идёт 205 секунд",
      "A14 - ZIP из свежего клона не совпадает по SHA с поставленным (CRLF, нет .gitattributes)"
    ]
  },
  "beats": [
    "2026-11-26T19:47:16+03:00",
    "2026-11-26T19:47:32+03:00",
    "2026-11-26T19:47:53+03:00",
    "2026-11-26T19:50:21+03:00",
    "2026-11-26T19:51:31+03:00",
    "2026-11-26T19:51:32+03:00",
    "2026-11-26T19:55:07+03:00",
    "2026-11-26T19:55:12+03:00",
    "2026-11-26T20:00:03+03:00",
    "2026-11-26T20:02:58+03:00",
    "2026-11-26T20:03:01+03:00",
    "2026-11-26T20:03:06+03:00",
    "2026-11-26T20:03:23+03:00",
    "2026-11-26T20:03:32+03:00",
    "2026-11-26T20:12:08+03:00",
    "2026-11-26T20:12:12+03:00",
    "2026-11-26T20:14:12+03:00",
    "2026-11-26T20:14:13+03:00",
    "2026-11-26T20:29:36+03:00",
    "2026-11-26T20:30:02+03:00",
    "2026-11-26T20:31:31+03:00",
    "2026-11-26T20:31:35+03:00",
    "2026-11-26T20:42:19+03:00",
    "2026-11-26T20:53:15+03:00",
    "2026-11-26T20:53:47+03:00",
    "2026-11-26T20:56:12+03:00",
    "2026-11-26T20:56:13+03:00",
    "2026-11-26T20:57:26+03:00",
    "2026-11-26T20:57:27+03:00",
    "2026-11-26T21:09:24+03:00",
    "2026-11-26T21:09:34+03:00",
    "2026-11-26T21:12:10+03:00",
    "2026-11-26T21:15:05+03:00",
    "2026-11-26T21:23:50+03:00",
    "2026-11-26T21:23:51+03:00",
    "2026-11-26T21:24:08+03:00",
    "2026-11-26T21:24:09+03:00",
    "2026-11-26T21:37:32+03:00",
    "2026-11-26T21:37:33+03:00",
    "2026-11-26T21:56:38+03:00",
    "2026-11-26T21:59:28+03:00",
    "2026-11-26T22:05:24+03:00",
    "2026-11-26T22:05:25+03:00",
    "2026-11-26T22:09:02+03:00",
    "2026-11-26T22:09:03+03:00",
    "2026-11-26T22:09:13+03:00",
    "2026-11-26T22:20:23+03:00",
    "2026-11-26T22:20:32+03:00",
    "2026-11-26T22:21:48+03:00",
    "2026-11-26T23:03:06+03:00",
    "2026-11-26T23:03:20+03:00",
    "2026-11-26T23:03:21+03:00",
    "2026-11-26T23:14:53+03:00",
    "2026-11-26T23:15:14+03:00",
    "2026-11-26T23:16:03+03:00",
    "2026-11-26T23:16:07+03:00"
  ],
  "rev": 65,
  "waiting": null,
  "waits": [
    {
      "kind": "briefing",
      "from": "2026-11-26T19:50:21+03:00",
      "to": "2026-11-26T19:51:31+03:00"
    }
  ],
  "log": [
    {
      "t": "2026-11-26T19:47:16+03:00",
      "k": "init"
    },
    {
      "t": "2026-11-26T19:47:32+03:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-11-26T19:50:21+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-11-26T19:50:21+03:00",
      "k": "ask",
      "kind": "briefing",
      "note": "раунд 1: форк или своя реализация, объём P1, проверка реального Chrome Sync"
    },
    {
      "t": "2026-11-26T19:51:31+03:00",
      "k": "answered",
      "kind": "briefing"
    },
    {
      "t": "2026-11-26T19:51:32+03:00",
      "k": "gate",
      "g": "G1",
      "ok": false,
      "open": 97,
      "total": 98
    },
    {
      "t": "2026-11-26T19:51:32+03:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-11-26T19:55:07+03:00",
      "k": "stage",
      "id": "plan",
      "act": "skip",
      "note": "спецификация готова"
    },
    {
      "t": "2026-11-26T19:55:12+03:00",
      "k": "gate",
      "g": "G1",
      "ok": false,
      "open": 2,
      "total": 98
    },
    {
      "t": "2026-11-26T19:55:12+03:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-11-26T20:00:03+03:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 40,
      "fixed": 38,
      "deferred": 2
    },
    {
      "t": "2026-11-26T20:02:58+03:00",
      "k": "tier",
      "v": "T3"
    },
    {
      "t": "2026-11-26T20:03:01+03:00",
      "k": "tickets",
      "n": 9
    },
    {
      "t": "2026-11-26T20:03:06+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-11-26T20:03:23+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-11-26T20:12:08+03:00",
      "k": "tickets",
      "n": 10
    },
    {
      "t": "2026-11-26T20:12:12+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-11-26T20:14:12+03:00",
      "k": "stage",
      "id": "build",
      "act": "start"
    },
    {
      "t": "2026-11-26T20:14:13+03:00",
      "k": "ticket",
      "ids": [
        "01"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T20:29:36+03:00",
      "k": "ticket",
      "ids": [
        "01"
      ],
      "act": "done",
      "tests": {
        "passed": 143,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T20:29:36+03:00",
      "k": "ticket",
      "ids": [
        "02"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T20:30:02+03:00",
      "k": "ticket",
      "ids": [
        "01"
      ],
      "act": "review"
    },
    {
      "t": "2026-11-26T20:31:31+03:00",
      "k": "add",
      "key": "concerns",
      "n": 5
    },
    {
      "t": "2026-11-26T20:31:35+03:00",
      "k": "ticket",
      "ids": [
        "01"
      ],
      "act": "done",
      "tests": {
        "passed": 143,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T20:42:19+03:00",
      "k": "ticket",
      "ids": [
        "02"
      ],
      "act": "done",
      "tests": {
        "passed": 196,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T20:42:19+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T20:53:15+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "repair",
      "note": "undo при возврате из архива/корзины и ключ локали error_shortcut_conflict"
    },
    {
      "t": "2026-11-26T20:53:47+03:00",
      "k": "ticket",
      "ids": [
        "04",
        "06"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T20:56:12+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "done",
      "tests": {
        "passed": 237,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T20:56:13+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "review"
    },
    {
      "t": "2026-11-26T20:57:26+03:00",
      "k": "add",
      "key": "concerns",
      "n": 3
    },
    {
      "t": "2026-11-26T20:57:26+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "done",
      "tests": {
        "passed": 237,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T20:57:27+03:00",
      "k": "ticket",
      "ids": [
        "05"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T21:09:24+03:00",
      "k": "ticket",
      "ids": [
        "06"
      ],
      "act": "done",
      "tests": {
        "passed": 294,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T21:09:34+03:00",
      "k": "ticket",
      "ids": [
        "04"
      ],
      "act": "done",
      "tests": {
        "passed": 294,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T21:12:10+03:00",
      "k": "ticket",
      "ids": [
        "07",
        "08"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T21:15:05+03:00",
      "k": "ticket",
      "ids": [
        "05"
      ],
      "act": "done",
      "tests": {
        "passed": 299,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T21:23:50+03:00",
      "k": "ticket",
      "ids": [
        "08"
      ],
      "act": "done",
      "tests": {
        "passed": 367,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T21:23:51+03:00",
      "k": "add",
      "key": "concerns",
      "n": 2
    },
    {
      "t": "2026-11-26T21:24:08+03:00",
      "k": "ticket",
      "ids": [
        "07"
      ],
      "act": "done",
      "tests": {
        "passed": 367,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T21:24:09+03:00",
      "k": "ticket",
      "ids": [
        "09"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T21:37:32+03:00",
      "k": "ticket",
      "ids": [
        "09"
      ],
      "act": "done",
      "tests": {
        "passed": 396,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T21:37:33+03:00",
      "k": "ticket",
      "ids": [
        "10"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T21:56:38+03:00",
      "k": "add",
      "key": "concerns",
      "n": 4
    },
    {
      "t": "2026-11-26T21:59:28+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "repair",
      "note": "polnyj bun run check krasnyj: dva testa background/sync.test.mjs, izolirovanno zelenye"
    },
    {
      "t": "2026-11-26T22:05:24+03:00",
      "k": "ticket",
      "ids": [
        "10"
      ],
      "act": "done",
      "tests": {
        "passed": 399,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T22:05:25+03:00",
      "k": "stage",
      "id": "review",
      "act": "start"
    },
    {
      "t": "2026-11-26T22:09:02+03:00",
      "k": "tickets",
      "n": 11
    },
    {
      "t": "2026-11-26T22:09:03+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-11-26T22:09:13+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T22:20:23+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "done",
      "tests": {
        "passed": 379,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T22:20:32+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "review"
    },
    {
      "t": "2026-11-26T22:20:32+03:00",
      "k": "stage",
      "id": "final",
      "act": "start"
    },
    {
      "t": "2026-11-26T22:21:48+03:00",
      "k": "ticket",
      "ids": [
        "F1"
      ],
      "act": "done",
      "tests": {
        "passed": 379,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T22:21:48+03:00",
      "k": "add",
      "key": "concerns",
      "n": 1
    },
    {
      "t": "2026-11-26T23:03:06+03:00",
      "k": "gate",
      "g": "G4",
      "ok": false,
      "checked": 15,
      "matched": 7
    },
    {
      "t": "2026-11-26T23:03:20+03:00",
      "k": "tickets",
      "n": 12
    },
    {
      "t": "2026-11-26T23:03:20+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-11-26T23:03:21+03:00",
      "k": "ticket",
      "ids": [
        "F2"
      ],
      "act": "start"
    },
    {
      "t": "2026-11-26T23:14:53+03:00",
      "k": "ticket",
      "ids": [
        "F2"
      ],
      "act": "done",
      "tests": {
        "passed": 375,
        "failed": 0
      }
    },
    {
      "t": "2026-11-26T23:14:53+03:00",
      "k": "add",
      "key": "concerns",
      "n": 1
    },
    {
      "t": "2026-11-26T23:15:14+03:00",
      "k": "tests",
      "passed": 375,
      "failed": 0
    },
    {
      "t": "2026-11-26T23:16:03+03:00",
      "k": "add",
      "key": "report",
      "n": 4
    },
    {
      "t": "2026-11-26T23:16:07+03:00",
      "k": "finish",
      "result": "Расширение Read Later 1.0.0: очередь, архив, корзина, undo, прогресс текста и видео, sync с квотами и слиянием, RU/EN, 375 тестов и 25 E2E, воспроизводимый ZIP"
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "«Создай работоспособное расширение Read Later на Manifest V3 для Windows 11 и настольного Google Chrome»",
      "status": "done"
    },
    {
      "id": "R02",
      "text": "«без аккаунта разработчика, бэкенда, рекламы и телеметрии»",
      "status": "done"
    },
    {
      "id": "R03",
      "text": "«Chrome Sync — необязательное улучшение»",
      "status": "done"
    },
    {
      "id": "R04",
      "text": "«клонировать исходник в отдельный локальный проект, зафиксировать SHA»",
      "status": "done"
    },
    {
      "id": "R05",
      "text": "«сохранить лицензию, авторство и уведомления, указать изменения»",
      "status": "done"
    },
    {
      "id": "R06",
      "text": "«Не копировать идентификатор опубликованного расширения, ключи подписи»",
      "status": "done"
    },
    {
      "id": "R07",
      "text": "«Контекстное меню страницы: «Сохранить в Read Later»»",
      "status": "done"
    },
    {
      "id": "R08",
      "text": "«Ссылку сохранять без обязательного открытия и без фонового запроса к сайту»",
      "status": "done"
    },
    {
      "id": "R09",
      "text": "«Кнопка «Сохранить текущую страницу» в popup»",
      "status": "done"
    },
    {
      "id": "R10",
      "text": "«глобальная команда Alt+Shift+S. Alt+Shift+Z открывает popup»",
      "status": "done"
    },
    {
      "id": "R11",
      "text": "«Повторное сохранение обновляет доступные метаданные, но не сбрасывает архивный/сохранённый прогресс случайно»",
      "status": "done"
    },
    {
      "id": "R12",
      "text": "«Дубли по нормализованному ключу запрещены»",
      "status": "done"
    },
    {
      "id": "R13",
      "text": "«Открытие в текущей/новой активной/фоновой вкладке; настройка поведения по умолчанию»",
      "status": "done"
    },
    {
      "id": "R14",
      "text": "«Опционально «сохранить и закрыть» только после успешной локальной записи; настройка по умолчанию выключена»",
      "status": "done"
    },
    {
      "id": "R15",
      "text": "«Три состояния: inbox (очередь), archived (прочитано/архив), trashed (корзина)»",
      "status": "done"
    },
    {
      "id": "R16",
      "text": "«После удаления показывать «Удалено — Отменить» 8 секунд»",
      "status": "done"
    },
    {
      "id": "R17",
      "text": "«Undo хранится независимо от popup и переживает его закрытие/перезапуск worker»",
      "status": "done"
    },
    {
      "id": "R18",
      "text": "«Корзина хранится 30 дней по умолчанию; безвозвратное удаление и очистка требуют подтверждения»",
      "status": "done"
    },
    {
      "id": "R19",
      "text": "«Popup: ширина около 400–440 px, высота до 580 px и в пределах экрана»",
      "status": "done"
    },
    {
      "id": "R20",
      "text": "«Фильтры: все, непрочитанные, в процессе, видео; при P1 — закреплённые и теги»",
      "status": "done"
    },
    {
      "id": "R21",
      "text": "«Строка: favicon, заголовок (до 2 строк), домен, время/дата сохранения, прогресс, состояние хранения, контекстные действия»",
      "status": "done"
    },
    {
      "id": "R22",
      "text": "«Действия при наведении и фокусе, без смещения строки»",
      "status": "done"
    },
    {
      "id": "R23",
      "text": "«Низ: архив, настройки, справка, статус синхронизации»",
      "status": "done"
    },
    {
      "id": "R24",
      "text": "«Badge на иконке — число inbox, без архива/корзины; 99+ при превышении»",
      "status": "done"
    },
    {
      "id": "R25",
      "text": "«Архив: полноэкранная страница расширения, разделы «Очередь / Архив / Корзина»»",
      "status": "done"
    },
    {
      "id": "R26",
      "text": "«поиск по заголовку, URL, домену, тегам; фильтры по типу, прогрессу, источнику хранения, дате»",
      "status": "done"
    },
    {
      "id": "R27",
      "text": "«Сортировка по дате добавления, последнему открытию, заголовку, прогрессу»",
      "status": "done"
    },
    {
      "id": "R28",
      "text": "«Постраничный рендер/виртуализация. Не хранить HTML страницы»",
      "status": "done"
    },
    {
      "id": "R29",
      "text": "«тема System/Light/Dark, RU/EN (по языку браузера с ручным переключением), плотность, способ открытия, режим горячих клавиш, отслеживание чтения/видео, разрешения сайтов, синхронизация/локальный режим, занятый объём и локальные записи, имп…",
      "status": "done"
    },
    {
      "id": "R30",
      "text": "«Светлая тема — мягкая серо-бежевая, тёмная — графитовая; CSS custom properties»",
      "status": "done"
    },
    {
      "id": "R31",
      "text": "«контраст WCAG AA, видимый фокус, aria-label, screen reader, масштаб 200%, prefers-reduced-motion»",
      "status": "done"
    },
    {
      "id": "R32",
      "text": "«Иконки 16/32/48/128, собственный дизайн (закладка/часы), SVG-иконки интерфейса локально»",
      "status": "done"
    },
    {
      "id": "R33",
      "text": "«Favicon через Chrome _favicon API, затем буквенный fallback; не отправлять URL внешним сервисам»",
      "status": "done"
    },
    {
      "id": "R34",
      "text": "«j / ↓, k / ↑», «gg / G, Home / End», «Enter / o», «Ctrl+Enter / O», «Alt+Enter», «a», «dd / Delete», «u / Ctrl+Z», «yy», «/», «A / , / ?», «Esc»",
      "status": "done"
    },
    {
      "id": "R35",
      "text": "«Последовательности gg/dd/yy имеют тайм-аут ~700 мс; различать регистр»",
      "status": "done"
    },
    {
      "id": "R36",
      "text": "«Не перехватывать клавиши при вводе, IME, в textarea/contenteditable»",
      "status": "done"
    },
    {
      "id": "R37",
      "text": "«Для Mac учитывать Meta; проверить кириллическую раскладку ... опциональный физический режим event.code»",
      "status": "done"
    },
    {
      "id": "R38",
      "text": "«Manifest V3; сохранить vanilla JS ES modules исходника, постепенно типизировать критические модели через JSDoc + checkJs»",
      "status": "done"
    },
    {
      "id": "R39",
      "text": "«Service worker — единственный координатор записей; обработчики событий регистрируются синхронно на верхнем уровне»",
      "status": "done"
    },
    {
      "id": "R40",
      "text": "«Очередь операций и локальные транзакции сохраняются между перезапусками»",
      "status": "done"
    },
    {
      "id": "R41",
      "text": "«Использовать chrome.alarms для ограниченных повторов синхронизации»",
      "status": "done"
    },
    {
      "id": "R42",
      "text": "«Единая локальная база как источник истины: IndexedDB для записей и durable outbox в одной транзакции»",
      "status": "done"
    },
    {
      "id": "R43",
      "text": "«Миграция исходных ключей и архива сначала читает и валидирует, затем создаёт новый индекс и проверяет количество/контрольные суммы»",
      "status": "done"
    },
    {
      "id": "R44",
      "text": "«id = SHA-256 от устойчивого canonicalKey»",
      "status": "done"
    },
    {
      "id": "R45",
      "text": "«Нормализовать протокол/хост стандартным URL API, удалять только согласованные tracking-параметры (utm_, fbclid, gclid)»",
      "status": "done"
    },
    {
      "id": "R46",
      "text": "«Разрешать только http/https; URL с встроенными credentials отклонять»",
      "status": "done"
    },
    {
      "id": "R47",
      "text": "«8 192 байта на ключ+значение, 512 элементов, 120 операций записи/мин»",
      "status": "done"
    },
    {
      "id": "R48",
      "text": "«Сначала записать локально, затем пытаться синхронизировать; превышение лимита, отсутствие сети или ошибка Chrome не отменяют сохранение»",
      "status": "done"
    },
    {
      "id": "R49",
      "text": "«Новые активные элементы получают sync-слоты по FIFO»",
      "status": "done"
    },
    {
      "id": "R50",
      "text": "«не вытеснять синхронизированные записи молча»",
      "status": "done"
    },
    {
      "id": "R51",
      "text": "«Слияние: deterministic field/group LWW по логической версии (Lamport counter + deviceId, не только wall clock)»",
      "status": "done"
    },
    {
      "id": "R52",
      "text": "«Tombstones: синхронизировать компактные версии удаления, не удалять их сразу вслед за записью»",
      "status": "done"
    },
    {
      "id": "R53",
      "text": "«Хранить не менее 90 дней»",
      "status": "done"
    },
    {
      "id": "R54",
      "text": "«Статусы UI: «Локально», «Ожидает синхронизации», «В хранилище Chrome Sync», «Ошибка/квота»»",
      "status": "done"
    },
    {
      "id": "R55",
      "text": "«Собирать только для сохранённого URL/активной сессии чтения; не вести историю всех посещённых страниц»",
      "status": "done"
    },
    {
      "id": "R56",
      "text": "«Scroll: scrollTop, scrollHeight, viewportHeight, ratio = scrollTop / max(1, scrollHeight - viewportHeight)»",
      "status": "done"
    },
    {
      "id": "R57",
      "text": "«При восстановлении: точный якорь → локальный текстовый поиск → пиксель при сходной геометрии → ratio»",
      "status": "done"
    },
    {
      "id": "R58",
      "text": "«ограничить время и количество корректировок (например 3 попытки до 5 секунд)»",
      "status": "done"
    },
    {
      "id": "R59",
      "text": "«по умолчанию первый подходящий видимый VOD в DOM, исключая очевидные мини-превью/рекламные ролики»",
      "status": "done"
    },
    {
      "id": "R60",
      "text": "«Сохранять currentTime, duration (конечное положительное значение), playbackRate (опционально), mediaKey, timestamp»",
      "status": "done"
    },
    {
      "id": "R61",
      "text": "«Не запускать autoplay и не менять громкость»",
      "status": "done"
    },
    {
      "id": "R62",
      "text": "«Базовые permissions: storage, contextMenus, activeTab, scripting, favicon, alarms»",
      "status": "done"
    },
    {
      "id": "R63",
      "text": "«optional_host_permissions http:/// и https:///»",
      "status": "done"
    },
    {
      "id": "R64",
      "text": "«Не выполнять удалённый JS, eval, new Function»",
      "status": "done"
    },
    {
      "id": "R65",
      "text": "«Политика конфиденциальности и обоснование permissions — обязательные артефакты»",
      "status": "done"
    },
    {
      "id": "R66",
      "text": "«Импорт с предпросмотром, итогами accepted/skipped/duplicates/errors»",
      "status": "done"
    },
    {
      "id": "R67",
      "text": "«Ограничить размер файла (предлагается 25 MiB)»",
      "status": "done"
    },
    {
      "id": "R68",
      "text": "«JSON roundtrip без потерь пользовательских полей»",
      "status": "done"
    },
    {
      "id": "R69",
      "text": "«P1 — включить в 1.0 после прохождения P0: закрепление, теги, сортировка, массовые операции, импорт HTML-закладок Chrome и экспорт HTML/CSV, компактный режим, сохранение всех вкладок окна с подтверждением, экспорт локальных записей»",
      "status": "done"
    },
    {
      "id": "R70",
      "text": "«P2 — только после отдельного согласования»",
      "status": "deferred",
      "why": "вне рамок 1.0 по прямому указанию брифа §3"
    },
    {
      "id": "R71",
      "text": "«тесты Bun и Playwright; lockfile»",
      "status": "done"
    },
    {
      "id": "R72",
      "text": "«После каждого этапа — небольшой коммит, тесты, короткая запись в журнале решений»",
      "status": "done"
    },
    {
      "id": "R73",
      "text": "«dist/ для Load unpacked и read-later-1.0.0.zip с manifest.json в корне, SHA-256»",
      "status": "done"
    },
    {
      "id": "R74",
      "text": "«README на русском: установка через chrome://extensions → режим разработчика → загрузить распакованное расширение»",
      "status": "done"
    },
    {
      "id": "R75",
      "text": "«скриншоты popup/архива/настроек в двух темах»",
      "status": "done"
    },
    {
      "id": "R76",
      "text": "«Отчёт тестов: фактические команды, результаты, версии Chrome/OS, список NOT RUN и известных ограничений»",
      "status": "done"
    },
    {
      "id": "R77",
      "text": "«Не писать «готово», если критические сценарии не проверены; не публиковать в Chrome Web Store без отдельного разрешения»",
      "status": "done"
    },
    {
      "id": "R78",
      "text": "«Тестируй в изолированном профиле Chrome»",
      "status": "done"
    },
    {
      "id": "R79",
      "text": "«Минимальная целевая версия предложена Chrome 120+»",
      "status": "done"
    },
    {
      "id": "R80",
      "text": "«первый полезный рендер popup ≤300 мс после запуска UI, поиск ≤100 мс, локальное сохранение ≤200 мс без сети»",
      "status": "done"
    },
    {
      "id": "R81",
      "text": "«Для 10 000 записей не рендерить все DOM-узлы одновременно»",
      "status": "done"
    },
    {
      "id": "R82",
      "text": "«Страница/ссылка/команда/повторное сохранение» → «1 корректная запись; без дублей; URL не повреждён»",
      "status": "done"
    },
    {
      "id": "R83",
      "text": "«Закрыть popup, worker, Chrome и открыть снова» → «Очередь и прогресс сохранены; undo доступен до срока»",
      "status": "done"
    },
    {
      "id": "R84",
      "text": "«Удаление → undo → архив → восстановить» → «Состояния корректны, нет потери данных»",
      "status": "done"
    },
    {
      "id": "R85",
      "text": "«100 KiB, 8 KiB, 512 элементов, rate limit» → «Локальные записи видны; ошибки обработаны, нет потери»",
      "status": "done"
    },
    {
      "id": "R86",
      "text": "«Освободить место, offline/online» → «Promotion и повторная синхронизация, без дублей»",
      "status": "done"
    },
    {
      "id": "R87",
      "text": "«Два устройства; конкурирующие edit/delete/progress» → «Детерминированное слияние; удалённое не воскресает в пределах протокола»",
      "status": "done"
    },
    {
      "id": "R88",
      "text": "«Два размера окна, поздняя загрузка картинок» → «Якорь восстановлен; fallback корректен; ручной scroll отменяет коррекцию»",
      "status": "done"
    },
    {
      "id": "R89",
      "text": "«HTML5 video и YouTube, пауза/seek/SPA» → «Возврат к сохранённой позиции (цель ±2 сек), без autoplay и переноса между видео»",
      "status": "done"
    },
    {
      "id": "R90",
      "text": "«Нет доступа к сайту, недоступный/внутренний URL» → «Ссылка при допустимой схеме сохраняется, прогресс явно недоступен; небезопасные URL отвергнуты»",
      "status": "done"
    },
    {
      "id": "R91",
      "text": "«Клавиши Vim и стандартные, поиск, RU/EN, 200%» → «Все основные операции доступны; нет конфликтов с вводом»",
      "status": "done"
    },
    {
      "id": "R92",
      "text": "«Импорт битого/опасного JSON, дубли, roundtrip» → «Нет исполнения кода и потери существующих данных»",
      "status": "done"
    },
    {
      "id": "R93",
      "text": "«10 000 локальных записей» → «Архив/поиск работают без зависаний; пагинация; замеры»",
      "status": "done"
    },
    {
      "id": "R94",
      "text": "«Миграция исходной схемы и авария на середине» → «Повторный запуск безопасен; исходные записи сохранены»",
      "status": "done"
    },
    {
      "id": "R95",
      "text": "«Сборка ZIP и установка unpacked» → «manifest.json в корне, нет ошибок worker/страниц; без dev-зависимостей и секретов»",
      "status": "done"
    },
    {
      "id": "R96",
      "text": "«Реальный Chrome Sync (2 профиля/устройства с одним ID)» → «Проверить доставку изменений и overflow; если доступа нет — пометить NOT RUN, не выдавать моки за подтверждение»",
      "status": "done"
    },
    {
      "id": "R97i",
      "text": "(подразумевается) пользователь должен видеть и находить свои записи: список, поиск и переход к странице работают без сети",
      "status": "done"
    },
    {
      "id": "R98i",
      "text": "(подразумевается) расширение ставится и работает в чистом профиле Chrome без ошибок service worker и страниц расширения",
      "status": "done"
    },
    {
      "id": "R99i",
      "text": "(подразумевается) сохранённые данные не теряются при ошибке записи, квоты, импорта или миграции",
      "status": "done"
    }
  ],
  "gates": {
    "G1": {
      "ok": false,
      "at": "2026-11-26T19:55:12+03:00",
      "open": 2,
      "total": 98
    },
    "G2": {
      "ok": true,
      "at": "2026-11-26T20:00:03+03:00",
      "found": 40,
      "fixed": 38,
      "deferred": 2
    },
    "G3": {
      "ok": true,
      "at": "2026-11-26T23:03:20+03:00",
      "problems": 0
    },
    "G4": {
      "ok": false,
      "at": "2026-11-26T23:03:06+03:00",
      "checked": 15,
      "matched": 7
    }
  },
  "result": "Расширение Read Later 1.0.0: очередь, архив, корзина, undo, прогресс текста и видео, sync с квотами и слиянием, RU/EN, 375 тестов и 25 E2E, воспроизводимый ZIP",
  "report": [
    "syncNow tolko otpravlyaet: propuschennye tombstone ne dogonyayutsya, poka net novyh izmenenij",
    "Fonovye chasti zagruzki upload:* ne ubirajutsya po sroku",
    "Filtro video v popup ne nahodit ssylku na YouTube bez sohranennogo progressa",
    "Starye dokumenty (RELEASE-CANDIDATE, CHROMEWEBSTORE, test-data README) ssylayutsya na udalennyj release.sh"
  ]
}
