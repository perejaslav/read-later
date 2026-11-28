# NOTICE

Read Later 1.1.2 is a fork of **chrome-read-later** by **Will B Chang**
(`willbchang`).

- Original project: <https://github.com/willbchang/chrome-read-later>
- Upstream version used: 9.3.0
- Upstream commit: `472bb9fa8119dc29db920963c36a37698c5840ae`
- License of the original and of this fork: **GNU Affero General Public License
  v3.0** — see [`LICENSE`](LICENSE), kept unchanged.
- This fork is not affiliated with the original author and is not the
  extension published on the Chrome Web Store. It uses its own manifest key,
  its own extension id and its own icons.

## What changed in this fork

1. **Manifest.** New Manifest V3 manifest: own public `key` and derived
   extension id, own 16/32/48/128 icons generated from code by
   `scripts/icons.mjs`, `minimum_chrome_version` 120, `default_locale` `en`,
   permissions limited to `storage`, `contextMenus`, `activeTab`, `scripting`,
   `favicon`, `alarms`, optional host access for `http`/`https` and `tabs` only
   as an optional permission. No identifiers, command names or links of the
   upstream extension are kept.
2. **Record model.** A single IndexedDB database (`read-later`) replaces the
   three `chrome.storage` areas and the separate Dexie queue: records carry an
   id (SHA-256 of the canonical URL), status (`inbox`/`archived`/`trashed`),
   group versions for last-writer-wins merging, progress, tombstones and an
   outbox for Chrome Sync. Duplicate saves of one page no longer reset
   progress.
3. **URL handling.** A new canonicalization layer drops only tracking
   parameters (`utm_*`, `fbclid`, `gclid`), keeps significant query parameters
   and fragments, never merges `http` with `https`, and rejects
   `javascript:`, `file:`, `chrome:` and URLs with credentials.
4. **Saving.** Context-menu items for a page and for a link, a popup button and
   the `Alt+Shift+S` command; the tab is closed only after the record is
   committed. Titles are no longer fetched from the network.
5. **Interface.** A rewritten popup, archive page and settings page on shared
   components (`modules/ui/`, `modules/styles/theme.css`), with light
   grey-beige and dark graphite palettes, keyboard navigation with timed
   sequences, visible focus, compact density and Russian/English interface
   strings from `_locales/`.
6. **Progress.** Text and video progress is collected only on sites the user
   allowed, via a dynamically registered content script; a YouTube adapter
   tracks the video id; restoration goes anchor → text → pixel → ratio and
   never fights the reader.
7. **Sync.** Chrome Sync becomes an optional layer over local data, with
   compact records, tombstones, a demotion marker and alarms instead of a
   permanently running service worker.
8. **Privacy.** The external favicon service (`t0.gstatic.com`) is gone;
   favicons come from Chrome's `_favicon` API with a letter fallback. No
   network requests, no telemetry, no remote scripts and no `eval`.
9. **Build.** Reproducible `dist/` and ZIP by `scripts/build.mjs` and
   `scripts/zip.mjs`: fixed archive timestamps, sorted entries, `manifest.json`
   at the archive root and a SHA-256 of the result. The private signing key is
   never stored in the repository or in the archive.
10. **Data migration.** Existing data from the upstream version is migrated
    into the new database with validation, a backup and a checksum comparison
    before the old keys are removed.
11. **Documentation.** Russian setup and usage guide, privacy policy,
    changelog, architecture notes and a test report.
12. **Folders.** Flat folders replace tags; folder changes have independent
    versions for Sync. The popup provides a folder filter, explicit per-record
    move actions and bulk selection. See the changelog for migration details.

Upstream files that are no longer used are removed in the commits that replace
them. Files that remain unchanged keep their original copyright and are
distributed under the same AGPL-3.0 license.

## Third-party components

- The upstream copy of Dexie (`modules/libraries/dexie.min.js`) was not used by
  the new storage layer and has been removed from the repository; it is not part
  of the 1.1.2 package.
- Development dependencies (TypeScript, ESLint, fake-indexeddb, Playwright) are
  not part of the shipped extension.
