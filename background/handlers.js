// @ts-check

import { STORE, withTx } from '../modules/storage/db.js'
import * as repository from '../modules/storage/repository.js'
import { getSettings, setSettings } from '../modules/storage/settings.js'
import { refreshBadge } from './badge.js'
import { broadcastChanged } from './events.js'
import { describeFailure, localizedText } from './messages.js'
import { RPC } from './rpc.js'
import { capturePage, isRestrictedUrl, openUrl, resolveTab } from './tabs.js'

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
        progress,
    })
    if (!result.ok) return fromFailure(result)

    await afterWrite('inbox')
    if (settings.saveAndClose) {
        try {
            await chrome.tabs.remove(tab.id)
        } catch {
            // The tab was closed by the user while the record was being written.
        }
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

    const result = await repository.setStatus(payload.id, payload.status)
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

    const result = await repository.updateItem(payload.id, payload.patch)
    if (!result.ok) return fromFailure(result)

    await afterWrite('metadata')
    return { ok: true, data: { item: result.item } }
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
    const result = await repository.undoLast()
    if (!result.ok) return fromFailure(result)

    if (result.undone) await afterWrite('all')
    return {
        ok: true,
        data: { undone: result.undone, item: result.item, reason: result.reason },
    }
}

/**
 * @param {any} payload
 * @returns {Promise<any>}
 */
async function openItem (payload) {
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
        sort: query.sort,
        dir: query.dir,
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
 * @returns {Promise<any>}
 */
async function counts () {
    const result = await repository.stats()
    if (!result.ok) return fromFailure(result)
    return { ok: true, data: result.counts }
}

/**
 * Until task 07 brings Chrome Sync, the state is local (or off). The shape of
 * the answer does not change when the real sync arrives.
 * @returns {Promise<any>}
 */
async function syncStatus () {
    const settings = (await getSettings()).settings
    let pending = 0
    try {
        pending = await withTx([STORE.OUTBOX], 'readonly', ctx => ctx.store(STORE.OUTBOX).count())
    } catch {
        pending = 0
    }

    return {
        ok: true,
        data: {
            state: settings.syncEnabled ? 'local' : 'disabled',
            pending,
            bytesInUse: 0,
            lastAt: null,
        },
    }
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
    const settings = (await getSettings()).settings
    const result = await repository.purgeExpired({ trashDays: settings.trashDays })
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
    if (!result.ok) return fromFailure(result)
    return { ok: true, data: { settings: result.settings } }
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
        [RPC.COUNTS_GET]: counts,
        [RPC.SETTINGS_GET]: readSettings,
        [RPC.SETTINGS_SET]: writeSettings,
        [RPC.SYNC_STATUS]: syncStatus,
        [RPC.PERMISSIONS_STATUS]: permissionsStatus,
        [RPC.TRASH_PURGE]: purgeTrash,
    }
}
