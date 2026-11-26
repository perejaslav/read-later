# 01 — Каркас: манифест, локализация, тема, домен, сборка

**Требования:** R01, R05, R06, R38, R44, R45, R46, R62, R64, R71, R79
**Зависит от:** —
**Зона:** `manifest.json` · `package.json` · `tsconfig.json` · `eslint.config.js` · `_locales/` · `scripts/` · `icons/` · `modules/domain/url.js` · `modules/domain/item.js` · `modules/domain/query.js` · `modules/ui/theme.js` · `modules/ui/dom.js` · `modules/ui/i18n.js` · `modules/styles/` · `tests/fakes/` · `NOTICE.md`
**Волна:** 1
**Ревью:** да — фундамент
**Модель:** сильная

## Что должно заработать

Расширение собирается и устанавливается распакованным, но пока без интерфейса: правильный `manifest.json` со своим идентификатором и правами, локализация RU/EN с полным набором ключей, тема на CSS-переменных, домен с нормализацией URL и моделью записи, воспроизводимая сборка `dist/` и ZIP. Всё проверяется тестами без Chrome.

## Из брифа, дословно

> «Создай работоспособное расширение Read Later на Manifest V3 для Windows 11 и настольного Google Chrome»
> «сохранить лицензию, авторство и уведомления, указать изменения»
> «Не копировать идентификатор опубликованного расширения, ключи подписи»
> «Базовые permissions: storage, contextMenus, activeTab, scripting, favicon, alarms»
> «Минимальная целевая версия предложена Chrome 120+»

## Разделы спецификации

Истории 1, 4, 5, 38, 44, 45, 46, 62, 64, 71, 79; «Решения по реализации» — форк, модель записи, канонизация URL, сборка; `interfaces.md` — правила, общие файлы, схема записи.

## Критерии приёмки

- [ ] `manifest.json` — MV3, `1.0.0`, `minimum_chrome_version: "120"`, `default_locale: "en"`, permissions `storage, contextMenus, activeTab, scripting, favicon, alarms`, `optional_host_permissions` для http/https, `optional_permissions: ["tabs"]`, свой публичный `key`, четыре своих размера иконок; ни одного идентификатора, имени команды или ссылки исходного расширения
- [ ] `bun run check` — одна команда (`tsc --noEmit` + eslint 9 flat config + `bun test`) — существует и зелёная
- [ ] `canonicalizeUrl` убирает только `utm_*`, `fbclid`, `gclid`, сохраняет hash и значимые параметры, не сливает `http`/`https`, отклоняет `javascript:`, `file:`, `chrome:` и URL с логином/паролем, возвращая код ошибки
- [ ] `itemId(canonicalKey)` — sha256 hex, детерминированный; две одинаковые страницы с разными utm дают один id
- [ ] `newItem()`, `applyStatus()`, `bumpGroup()`, `compareVersion()`, `progressPercent()`, `isTrashExpired()` покрыты тестами: LWW по `(c, d)`, процент `null` при отсутствии данных, 100% не выводится из «дочитано»
- [ ] `query.filterItems/matchesQuery/sortItems/countItems` фильтруют по разделу, типу, прогрессу, источнику, дате и сортируют по четырём полям в обе стороны
- [ ] `_locales/en` и `_locales/ru` содержат ключи **всех** экранов из спецификации; `t('key')` переключается настройкой, фолбэк на английский; ни одной строки интерфейса вне словарей
- [ ] `modules/styles/theme.css` — переменные `--rl-*`, темы light/dark/system через `data-theme`, мягкая серо-бежевая и графитовая палитры, `prefers-reduced-motion`
- [ ] `bun run build` собирает `dist/`, `bun run zip` даёт `read-later-1.0.0.zip` с `manifest.json` в корне; два прогона дают одинаковый SHA-256
- [ ] `LICENSE` — AGPL-3.0 без изменений; `NOTICE.md` с автором исходника, SHA `472bb9fa8119dc29db920963c36a37698c5840ae` и перечнем изменений
- [ ] `bun test` включает унаследованные тесты форка, которые ещё актуальны, и новые тесты домена
