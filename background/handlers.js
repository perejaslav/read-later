// @ts-check

import * as repository from '../modules/storage/repository.js'
import { getDeviceId, getSettings, setSettings } from '../modules/storage/settings.js'
import { syncNow, syncStatus } from '../modules/storage/sync.js'
import { STORE, withTx } from '../modules/storage/db.js'
import { GROUPS, bumpGroup, newItem, normalizeFolder } from '../modules/domain/item.js'
import {
    buildExport,
    importRecords,
    mergeImport,
    parseExportFile,
    withRuntimeFields,
} from '../modules/domain/importer.js'
import { buildCsv, csvFilename } from '../modules/export/csv.js'
import { buildBookmarksHtml, htmlFilename, parseBookmarksHtml } from '../modules/export/html.js'
import { backupIfDue } from './backup.js'
import { refreshBadge } from './badge.js'
import { broadcastChanged } from './events.js'
import { describeFailure, localizedText } from './messages.js'
import { RPC } from './rpc.js'
import { reconcile } from './reconcile.js'
import { capturePage, isRestrictedUrl, openUrl, resolveTab, startCollection } from './tabs.js'

/**
 * The handlers behind the RPC table. Every write goes through the repository,
 * so a record, its outbox job and its undo snapshot are committed together;
 * after a confirmed write the badge and the open pages are told about it.
 */

const OPEN_MODES = ['current', 'new-active', 'background']
const STATUSES = ['inbox', 'archived', 'trashed']

/**
 * @param {string} code
 * @param {string} message
 * @returns {{ok: false, code: string, message: string}}
 */
function failure (code, message) {
    return { ok: false, code, message }
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isObject (value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Turn a repository failure into a reply with a text the user can read.
 * @param {any} result
 * @returns {Promise<{ok: false, code: string, message: string}>}
 */
async function fromFailure (result) {
    return {
        ok: false,
        code: result.code,
        message: await describeFailure(result.code, result.message),
    }
}

/**
 * @param {'inbox'|'archived'|'trashed'|'metadata'|'opened'|'all'} scope
 */
async function afterWrite (scope) {
    await refreshBadge()
    await broadcastChanged(scope)
}

/**
 * Turn what the injected script read into the progress snapshot of the record.
 * Tracking that the user turned off is not recorded at all.
 * @param {any} info
 * @param {import('../modules/storage/settings.js').Settings} settings
 * @returns {any}
 */
function buildProgress (info, settings) {
    const scroll = settings.trackReading && info.scroll ? info.scroll : null
    const video = settings.trackVideo && info.video ? info.video : null
    if (!scroll && !video) return null
    return { scroll, video, updatedAt: Date.now() }
}

/**
 * Save the page the user is looking at. The title, URL and position are read
 * from the page itself; internal pages answer with a reason, not silence.
 * @param {{tabId?: number}} [payload]
 * @returns {Promise<any>}
 */
export async function savePageFromTab ({ tabId } = {}) {
    const tab = await resolveTab(tabId)
    if (tab?.id === undefined) {
        return failure('restricted', await describeFailure('restricted'))
    }

    if (isRestrictedUrl(tab.url)) {
        return failure('restricted', await describeFailure('restricted'))
    }

    const captured = await capturePage(tab.id)
    if (captured.ok !== true) {
        const info = /** @type {{code: string, message: string}} */ (/** @type {unknown} */ (captured))
        return failure(info.code, await describeFailure(info.code, info.message))
    }

    const settings = (await getSettings()).settings
    const progress = buildProgress(captured.info, settings)

    const result = await repository.savePage({
        url: captured.info.url,
        title: captured.info.title,
        words: captured.info.words,
        progress,
        deviceId: await getDeviceId(),
    })
    if (!result.ok) return fromFailure(result)

    await afterWrite('inbox')
    if (settings.saveAndClose) {
        try {
            await chrome.tabs.remove(tab.id)
        } catch {
            // The tab was closed by the user while the record was being written.
        }
    } else {
        await startCollection(tab.id)
    }
    return {
        ok: true,
        data: result.undo
            ? { item: result.item, created: result.created, undo: result.undo }
            : { item: result.item, created: result.created },
    }
}

/**
 * Save a link without opening it: no tab, no request, only the URL and the text
 * the user selected.
 * @param {{url?: string, title?: string}} [payload]
 * @returns {Promise<any>}
 */
export async function saveUrl ({ url, title } = {}) {
    if (typeof url !== 'string' || url.trim() === '') {
        return failure('invalid', await describeFailure('empty'))
    }

    const result = await repository.saveLink({
        url,
        title: typeof title === 'string' ? title : '',
        deviceId: await getDeviceId(),
    })
    if (!result.ok) return fromFailure(result)

    await afterWrite('inbox')
    return {
        ok: true,
        data: result.undo
            ? { item: result.item, created: result.created, undo: result.undo }
            : { item: result.item, created: result.created },
    }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function setStatus (payload) {
    if (!isObject(payload) || typeof payload.id !== 'string' || payload.id === '') {
        return failure('invalid', await describeFailure('invalid'))
    }
    if (!STATUSES.includes(payload.status)) {
        return failure('invalid', await describeFailure('invalid'))
    }

    const result = await repository.setStatus(payload.id, payload.status, { deviceId: await getDeviceId() })
    if (!result.ok) return fromFailure(result)

    await afterWrite(payload.status)
    return { ok: true, data: { item: result.item, undo: result.undo } }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function updateItem (payload) {
    if (!isObject(payload) || typeof payload.id !== 'string' || !isObject(payload.patch)) {
        return failure('invalid', await describeFailure('invalid'))
    }

    const result = await repository.updateItem(payload.id, payload.patch, { deviceId: await getDeviceId() })
    if (!result.ok) return fromFailure(result)

    await afterWrite('metadata')
    return { ok: true, data: { item: result.item } }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function renameFolder (payload) {
    if (!isObject(payload) || typeof payload.from !== 'string' || typeof payload.to !== 'string') {
        return failure('invalid', await describeFailure('invalid'))
    }

    const result = await repository.renameFolder(payload.from, payload.to, { deviceId: await getDeviceId() })
    if (!result.ok) return fromFailure(result)

    await afterWrite('metadata')
    return { ok: true, data: { moved: result.moved } }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function deleteForever (payload) {
    if (!isObject(payload) || payload.confirm !== true) {
        return failure('confirm-required', await localizedText('archive_delete_forever_confirm'))
    }
    const ids = isObject(payload) && Array.isArray(payload.ids) ? payload.ids : []

    const result = await repository.deleteForever(ids)
    if (!result.ok) return fromFailure(result)

    await afterWrite('trashed')
    return { ok: true, data: { deleted: result.deleted } }
}

/**
 * Undo the last destructive step. The snapshot is read from the database, so
 * the popup may have closed and the worker may have restarted.
 * @returns {Promise<any>}
 */
async function undoLast () {
    const result = await repository.undoLast({ deviceId: await getDeviceId() })
    if (!result.ok) return fromFailure(result)

    if (result.undone) await afterWrite('all')
    return {
        ok: true,
        data: { undone: result.undone, item: result.item, reason: result.reason },
    }
}

/**
 * Remember that the user opened a record. `lastOpenedAt` and `updatedAt` are
 * metadata, so the "last opened" sort has data and the status and progress
 * versions stay where they were.
 * @param {string} id
 * @param {number} now
 * @returns {Promise<void>}
 */
async function markOpened (id, now) {
    const deviceId = await getDeviceId()
    await withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
        const items = ctx.store(STORE.ITEMS)
        const item = await items.get(id)
        if (!item) return

        await items.put(bumpGroup({ ...item, lastOpenedAt: now }, GROUPS.METADATA, { now, deviceId }))

        const outbox = ctx.store(STORE.OUTBOX)
        const jobs = await outbox.getAll()
        const pending = jobs.find(job => job.id === id)
        if (pending) await outbox.put({ ...pending, kind: 'upsert', attempts: 0, nextAt: now })
        else await outbox.add({ kind: 'upsert', id, attempts: 0, nextAt: now })
    })
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
export async function openItem (payload) {
    if (!isObject(payload) || typeof payload.id !== 'string') {
        return failure('invalid', await describeFailure('invalid'))
    }

    const found = await repository.getItem(payload.id)
    if (!found.ok) return fromFailure(found)
    if (!found.item) return failure('not-found', await describeFailure('not-found'))

    const settings = (await getSettings()).settings
    const mode = OPEN_MODES.includes(payload.mode) ? payload.mode : settings.openMode

    try {
        await openUrl(found.item.url, mode)
    } catch (error) {
        return failure('open-failed', await describeFailure('internal', /** @type {any} */ (error)?.message))
    }

    await markOpened(found.item.id, Date.now())
    await broadcastChanged('opened')
    return { ok: true, data: {} }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function listQuery (payload) {
    const query = isObject(payload) ? payload : {}
    const result = await repository.listItems({
        section: query.section,
        filter: query.filter,
        search: typeof query.query === 'string' ? query.query : '',
        type: query.type,
        progress: query.progress,
        source: query.source,
        date: query.date,
        time: query.time,
        folder: typeof query.folder === 'string' ? query.folder : undefined,
        sort: query.sort,
        dir: query.dir,
        locale: typeof query.locale === 'string' ? query.locale : '',
        offset: Number.isInteger(query.offset) ? query.offset : 0,
        limit: Number.isInteger(query.limit) ? query.limit : undefined,
        now: Date.now(),
    })
    if (!result.ok) return fromFailure(result)

    return {
        ok: true,
        data: { items: result.items, total: result.total, counts: result.counts },
    }
}

/**
 * Folder names of the section the caller is looking at. No section means
 * every status, so the popup can ask for the inbox and the archive for the
 * tab it shows. The list is derived from records, not stored separately.
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function listFolders (payload) {
    const query = isObject(payload) ? payload : {}
    const section = query.section === 'inbox' || query.section === 'archived' || query.section === 'trashed'
        ? query.section
        : 'all'
    const result = await repository.listFolders(section, {
        locale: typeof query.locale === 'string' ? query.locale : '',
    })
    if (!result.ok) return fromFailure(result)
    return { ok: true, data: { folders: result.folders, unfiled: result.unfiled } }
}

/**
 * @returns {Promise<any>}
 */
async function counts () {
    const result = await repository.stats()
    if (!result.ok) return fromFailure(result)
    return { ok: true, data: result.counts }
}

/**
 * The shape of the answer is fixed by the RPC table; the module decides what
 * "local", "pending" and "synced" mean.
 * @returns {Promise<any>}
 */
async function readSyncStatus () {
    return { ok: true, data: await syncStatus() }
}

/**
 * "Sync now": take what this device missed, then push without waiting for the
 * backoff of the failed jobs.
 * @returns {Promise<any>}
 */
async function syncNowHandler () {
    await reconcile()
    const result = await syncNow({ force: true })
    return { ok: true, data: { started: result.started, pending: result.pending } }
}

/**
 * Which site origins the user has granted for progress collection. The request
 * itself stays in the settings page: `chrome.permissions.request` needs a user
 * gesture and would fail from the worker.
 * @returns {Promise<any>}
 */
async function permissionsStatus () {
    let origins = []
    try {
        const all = await globalThis.chrome?.permissions?.getAll?.()
        if (all && Array.isArray(all.origins)) origins = all.origins
    } catch {
        origins = []
    }

    const granted = origins.filter(origin =>
        typeof origin === 'string' &&
        (origin.startsWith('http://') || origin.startsWith('https://')))

    return { ok: true, data: { granted } }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function purgeTrash (payload) {
    if (!isObject(payload) || payload.confirm !== true) {
        return failure('confirm-required', await localizedText('archive_clear_trash_confirm'))
    }
    const result = await repository.emptyTrash()
    if (!result.ok) return fromFailure(result)

    await afterWrite('trashed')
    return { ok: true, data: { deleted: result.deleted } }
}

/**
 * @returns {Promise<any>}
 */
async function readSettings () {
    const result = await getSettings()
    if (!result.ok) return fromFailure(result)
    return { ok: true, data: { settings: result.settings } }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function writeSettings (payload) {
    if (!isObject(payload) || !isObject(payload.patch)) {
        return failure('invalid', await describeFailure('invalid'))
    }

    const result = await setSettings(payload.patch)
    // Whatever arrived while sync was off was ignored; take it now.
    if (payload.patch.syncEnabled === true) await reconcile()
    if (!result.ok) return fromFailure(result)
    // Turning the weekly copy on makes the first one right away.
    if (payload.patch.autoBackup === true) await backupIfDue({ force: true })
    return { ok: true, data: { settings: result.settings } }
}

/**
 * RPC types of the portability task. They are not in `RPC` because that object
 * belongs to the coordinator; the strings are the contract from the table.
 */
export const PORTABILITY_RPC = /** @type {const} */ ({
    IMPORT_PREVIEW: 'import:preview',
    IMPORT_APPLY: 'import:apply',
    EXPORT_JSON: 'export:json',
    EXPORT_HTML: 'export:html',
    EXPORT_CSV: 'export:csv',
    BOOKMARKS_IMPORT_HTML: 'bookmarks:import-html',
    TABS_SAVE_WINDOW: 'tabs:save-window',
    BACKUP_EXPORT: 'backup:export',
    IMPORT_UPLOAD: 'import:upload',
})

/** Import failures that have a dictionary line of their own. */
const IMPORT_ERROR_KEYS = {
    'too-large': 'error_import_too_large',
    version: 'error_import_version',
    'invalid-json': 'error_import_invalid',
    invalid: 'error_import_invalid',
    'too-many-items': 'error_import_invalid',
}

/**
 * @param {{code: string, message: string, params?: Record<string, string|number>}} failureResult
 * @returns {Promise<{ok: false, code: string, message: string}>}
 */
async function fromImportFailure (failureResult) {
    const key = IMPORT_ERROR_KEYS[failureResult.code]
    const text = key ? await localizedText(key, failureResult.message, failureResult.params) : failureResult.message
    return failure(failureResult.code, text)
}

/**
 * @param {string} extension
 * @returns {string}
 */
function datedFilename (extension) {
    return `read-later-${new Date().toISOString().slice(0, 10)}.${extension}`
}

/**
 * @param {any} report
 * @returns {{accepted: number, skipped: number, duplicates: number, errors: number, details: any}}
 */
function publicReport (report) {
    return {
        accepted: Number(report?.accepted) || 0,
        skipped: Number(report?.skipped) || 0,
        duplicates: Number(report?.duplicates) || 0,
        errors: Number(report?.errors) || 0,
        details: report?.details ?? { skipped: [], duplicates: [], errors: [] },
    }
}

/**
 * @returns {Promise<any[]>}
 */
async function allTombstones () {
    try {
        return await withTx([STORE.TOMBSTONES], 'readonly', ctx => ctx.store(STORE.TOMBSTONES).getAll())
    } catch {
        return []
    }
}

/**
 * @returns {Promise<{ok: true, items: any[]}|{ok: false, code: string, message: string}>}
 */
async function allItems () {
    const result = await repository.listItems()
    if (!result.ok) return result
    return { ok: true, items: result.items }
}

/**
 * @param {any} payload
 * @returns {string[]|null}
 */
function idFilter (payload) {
    if (!isObject(payload) || !Array.isArray(payload.ids)) return null
    return [...new Set(payload.ids.filter(id => typeof id === 'string' && id !== ''))]
}

/**
 * A file above the 1 MiB message envelope is uploaded in chunks first. The
 * parts wait in the `backup` store, which is the only free scratch space; a
 * preview reads them without consuming, apply deletes them.
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function uploadImportChunk (payload) {
    if (!isObject(payload) || typeof payload.uploadId !== 'string' || !/^[\w-]{1,64}$/.test(payload.uploadId)) {
        return failure('invalid', await describeFailure('invalid'))
    }
    if (typeof payload.chunk !== 'string' || payload.chunk === '') {
        return failure('invalid', await describeFailure('invalid'))
    }

    const key = `upload:${payload.uploadId}`
    try {
        if (payload.discard === true) {
            await withTx([STORE.BACKUP], 'readwrite', ctx => ctx.store(STORE.BACKUP).delete(key))
            return { ok: true, data: { discarded: true } }
        }
        const count = await withTx([STORE.BACKUP], 'readwrite', async ctx => {
            const store = ctx.store(STORE.BACKUP)
            const existing = await store.get(key)
            const parts = Array.isArray(existing?.payload?.parts) ? existing.payload.parts : []
            if (parts.length >= 100) return -1
            parts.push(payload.chunk)
            await store.put({ key, payload: { parts }, createdAt: Date.now() })
            return parts.length
        })
        if (count < 0) return failure('too-large', await localizedText('error_import_too_large'))
        return { ok: true, data: { parts: count } }
    } catch (error) {
        return failure('storage', await describeFailure('storage', /** @type {any} */ (error)?.message))
    }
}

/**
 * @param {any} payload
 * @param {{consume?: boolean}} [options]
 * @returns {Promise<{ok: true, text: string}|{ok: false, code: string, message: string}>}
 */
async function readImportText (payload, { consume = false } = {}) {
    if (isObject(payload) && typeof payload.text === 'string') {
        return { ok: true, text: payload.text }
    }
    if (!isObject(payload) || typeof payload.uploadId !== 'string') {
        return { ok: false, code: 'invalid', message: 'No file was sent' }
    }

    const key = `upload:${payload.uploadId}`
    try {
        const entry = await withTx([STORE.BACKUP], 'readwrite', async ctx => {
            const store = ctx.store(STORE.BACKUP)
            const found = await store.get(key)
            if (consume && found) await store.delete(key)
            return found
        })
        const parts = Array.isArray(entry?.payload?.parts) ? entry.payload.parts : []
        if (parts.length === 0) return { ok: false, code: 'invalid', message: 'The upload was not found' }
        return { ok: true, text: parts.join('') }
    } catch (error) {
        return {
            ok: false,
            code: 'storage',
            message: /** @type {any} */ (error)?.message || 'The uploaded file could not be read',
        }
    }
}

/**
 * Parse the file and report what would change. Nothing is written here, so a
 * broken file cannot harm the base.
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function previewImport (payload) {
    if (!isObject(payload)) {
        return failure('invalid', await describeFailure('invalid'))
    }

    const source = await readImportText(payload)
    if (!source.ok) return source

    const parsed = await parseExportFile(source.text)
    if (parsed.ok !== true) return fromImportFailure(/** @type {{code: string, message: string, params?: Record<string, string|number>}} */ (/** @type {unknown} */ (parsed)))

    const items = await allItems()
    if (!items.ok) return fromFailure(items)

    const mode = payload.mode === 'replace' ? 'replace' : 'merge'
    const report = importRecords(items.items, parsed.items, {
        mode,
        tombstones: await allTombstones(),
        errors: parsed.errors,
    })

    return { ok: true, data: { report: publicReport(report), mode } }
}

/**
 * Apply a previewed file in one transaction. Replacing the base also writes a
 * recovery copy to the `backup` store before a single record is touched.
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function applyImport (payload) {
    if (!isObject(payload)) {
        return failure('invalid', await describeFailure('invalid'))
    }

    const mode = payload.mode === 'replace' ? 'replace' : 'merge'
    if (mode === 'replace' && payload.confirm !== true) {
        return failure('confirm-required', await localizedText('options_data_import_replace_confirm'))
    }

    const source = await readImportText(payload, { consume: true })
    if (!source.ok) return source

    const parsed = await parseExportFile(source.text)
    if (parsed.ok !== true) return fromImportFailure(/** @type {{code: string, message: string, params?: Record<string, string|number>}} */ (/** @type {unknown} */ (parsed)))

    const items = await allItems()
    if (!items.ok) return fromFailure(items)

    const report = importRecords(items.items, parsed.items, {
        mode,
        tombstones: await allTombstones(),
        errors: parsed.errors,
    })

    const now = Date.now()
    if (mode === 'replace') {
        try {
            await withTx([STORE.BACKUP], 'readwrite', ctx => ctx.store(STORE.BACKUP).put({
                key: `pre-import-${now}`,
                payload: { items: items.items },
                createdAt: now,
            }))
        } catch (error) {
            return failure('storage', await describeFailure('storage', /** @type {any} */ (error)?.message))
        }
    }

    const next = report.items.map(item => item.syncState ? item : withRuntimeFields(item))
    const written = await repository.replaceAll(next, { confirm: true })
    if (!written.ok) return fromFailure(written)

    await afterWrite('all')
    return { ok: true, data: { report: publicReport(report), mode } }
}

/**
 * @param {any} payload
 * @returns {Promise<{ok: true, items: any[]}|{ok: false, code: string, message: string}>}
 */
async function selectedItems (payload) {
    const items = await allItems()
    if (!items.ok) return items

    const ids = idFilter(payload)
    if (!ids) return items

    const wanted = new Set(ids)
    return { ok: true, items: items.items.filter(item => wanted.has(item.id)) }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function exportJson (payload) {
    const selected = await selectedItems(payload)
    if (!selected.ok) return fromFailure(selected)

    const settings = (await getSettings()).settings
    return {
        ok: true,
        data: {
            json: JSON.stringify(buildExport(selected.items, settings)),
            filename: datedFilename('json'),
        },
    }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function exportHtml (payload) {
    const selected = await selectedItems(payload)
    if (!selected.ok) return fromFailure(selected)

    return {
        ok: true,
        data: {
            text: buildBookmarksHtml(selected.items),
            filename: htmlFilename(),
        },
    }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function exportCsv (payload) {
    const selected = await selectedItems(payload)
    if (!selected.ok) return fromFailure(selected)

    return {
        ok: true,
        data: {
            text: buildCsv(selected.items),
            filename: csvFilename(),
        },
    }
}

/**
 * Import the links of a Chrome bookmarks file. Each link becomes a normal
 * record through `newItem`, so the canonical key and the progress fields are
 * built by the same rules as a manual save.
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function importBookmarks (payload) {
    if (!isObject(payload) || (typeof payload.text !== 'string' && typeof payload.uploadId !== 'string')) {
        return failure('invalid', await describeFailure('invalid'))
    }

    const source = await readImportText(payload, { consume: true })
    if (!source.ok) return source

    const parsed = parseBookmarksHtml(source.text)
    if (parsed.ok !== true) {
        const bad = /** @type {{code: string, message: string}} */ (/** @type {unknown} */ (parsed))
        return failure(bad.code, bad.code === 'too-large'
            ? await localizedText('error_import_too_large', bad.message)
            : await localizedText('error_import_invalid', bad.message))
    }

    const now = Date.now()
    /** @type {any[]} */
    const incoming = []
    let errors = 0
    for (const link of parsed.links) {
        try {
            const item = await newItem({ url: link.url, title: link.title, now, deviceId: await getDeviceId() })
            item.folder = normalizeFolder(link.folder)
            incoming.push(item)
        } catch {
            errors += 1
        }
    }

    const items = await allItems()
    if (!items.ok) return fromFailure(items)

    const report = mergeImport(items.items, incoming, {
        tombstones: await allTombstones(),
        errors: errors > 0 ? [{ index: 0, field: 'url', code: 'skipped-links' }] : [],
    })

    const next = report.items.map(item => item.syncState ? item : withRuntimeFields(item))
    const written = await repository.replaceAll(next, { confirm: true })
    if (!written.ok) return fromFailure(written)

    await afterWrite('inbox')
    return {
        ok: true,
        data: {
            report: {
                ...publicReport(report),
                folders: parsed.folders,
                skippedPages: parsed.skipped,
            },
        },
    }
}

/**
 * Save every http(s) tab of one window. The `tabs` permission is requested by
 * the page before this call; without it Chrome hides `url` and the answer says
 * so instead of reporting an empty window.
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function saveWindow (payload) {
    if (!isObject(payload) || payload.confirm !== true) {
        return failure('confirm-required', await localizedText('options_save_all_tabs_confirm'))
    }

    let tabs = []
    try {
        const query = Number.isInteger(payload.windowId)
            ? { windowId: payload.windowId }
            : { currentWindow: true }
        tabs = await chrome.tabs.query(query)
    } catch (error) {
        return failure('internal', await describeFailure('internal', /** @type {any} */ (error)?.message))
    }

    if (tabs.some(tab => typeof tab.url !== 'string')) {
        return failure('permission-required', await localizedText('error_permission_denied'))
    }

    let saved = 0
    let skipped = 0
    for (const tab of tabs) {
        const url = tab.url ?? ''
        if (!/^https?:/i.test(url) || isRestrictedUrl(url)) {
            skipped += 1
            continue
        }
        const result = await repository.saveLink({ url, title: tab.title ?? '' })
        if (result.ok) {
            saved += 1
            await startCollection(tab.id)
        } else {
            skipped += 1
        }
    }

    if (saved > 0) await afterWrite('inbox')
    return { ok: true, data: { saved, skipped } }
}

/**
 * The raw dump the migration kept, as a downloadable file. The settings page
 * offers it only after a migration actually left one.
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function exportBackup (payload) {
    let entries = []
    try {
        entries = await withTx([STORE.BACKUP], 'readonly', ctx => ctx.store(STORE.BACKUP).getAll())
    } catch (error) {
        return failure('storage', await describeFailure('storage', /** @type {any} */ (error)?.message))
    }

    const key = isObject(payload) && typeof payload.key === 'string' ? payload.key : ''
    const stored = entries.filter(entry => !String(entry.key).startsWith('upload:'))
    const entry = key
        ? stored.find(candidate => candidate.key === key)
        : [...stored].sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))[0]

    if (!entry) return failure('not-found', await localizedText('options_data_backup_none'))

    return {
        ok: true,
        data: {
            json: JSON.stringify({
                schemaVersion: 1,
                exportedAt: Date.now(),
                key: entry.key,
                createdAt: entry.createdAt ?? null,
                payload: entry.payload,
            }),
            filename: `read-later-backup-${String(entry.key).replace(/[^\w.-]+/g, '_')}.json`,
        },
    }
}

/**
 * The map handed to `registerHandlers`. Tasks 07 and 08 add their own rows.
 * @returns {Record<string, import('./rpc.js').RpcHandler>}
 */
export function createHandlers () {
    return {
        [RPC.SAVE_PAGE]: payload => savePageFromTab(payload ?? {}),
        [RPC.SAVE_URL]: payload => saveUrl(payload ?? {}),
        [RPC.SET_STATUS]: setStatus,
        [RPC.UPDATE]: updateItem,
        [RPC.DELETE_FOREVER]: deleteForever,
        [RPC.UNDO]: undoLast,
        [RPC.OPEN]: openItem,
        [RPC.LIST_QUERY]: listQuery,
        [RPC.FOLDERS_LIST]: listFolders,
        [RPC.FOLDERS_RENAME]: renameFolder,
        [RPC.COUNTS_GET]: counts,
        [RPC.SETTINGS_GET]: readSettings,
        [RPC.SETTINGS_SET]: writeSettings,
        [RPC.SYNC_STATUS]: readSyncStatus,
        [RPC.SYNC_NOW]: syncNowHandler,
        [RPC.PERMISSIONS_STATUS]: permissionsStatus,
        [RPC.TRASH_PURGE]: purgeTrash,
        [PORTABILITY_RPC.IMPORT_PREVIEW]: previewImport,
        [PORTABILITY_RPC.IMPORT_APPLY]: applyImport,
        [PORTABILITY_RPC.EXPORT_JSON]: exportJson,
        [PORTABILITY_RPC.EXPORT_HTML]: exportHtml,
        [PORTABILITY_RPC.EXPORT_CSV]: exportCsv,
        [PORTABILITY_RPC.BOOKMARKS_IMPORT_HTML]: importBookmarks,
        [PORTABILITY_RPC.TABS_SAVE_WINDOW]: saveWindow,
        [PORTABILITY_RPC.BACKUP_EXPORT]: exportBackup,
        [PORTABILITY_RPC.IMPORT_UPLOAD]: uploadImportChunk,
    }
}
