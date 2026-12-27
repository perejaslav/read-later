// @ts-check

/**
 * Progress messages from the injected script: `progress:update` writes the
 * snapshot of a saved page, `progress:get` tells the script where the reader
 * stopped and whether the page is saved at all.
 *
 * A content script is a guest on a web page. It may report progress only from
 * an http(s) tab, only for its own canonical key, and writes never create a
 * record: collection exists for saved pages and for nothing else.
 */

import { canonicalizeUrl } from '../modules/domain/url.js'
import { STATUS, applyStatus, touchProgress } from '../modules/domain/item.js'
import { STORE, withTx } from '../modules/storage/db.js'
import { getDeviceId, getSettings } from '../modules/storage/settings.js'
import { normalizeOrigin, stopCollection, syncRegistrations } from '../modules/permissions.js'
import { RPC } from './rpc.js'

/** A second update for the same record inside this window is ignored. */
export const MIN_UPDATE_INTERVAL_MS = 1000

/** Bounds on what a page may store, so one page cannot flood the record. */
export const MAX_ANCHOR_TEXT = 200
export const MAX_ANCHOR_SELECTOR = 400

/** @type {Map<string, number>} */
const lastWriteAt = new Map()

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
 * @param {unknown} url
 * @returns {boolean}
 */
function isHttpUrl (url) {
    if (typeof url !== 'string') return false
    try {
        const parsed = new URL(url)
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
        return false
    }
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function finite (value, fallback) {
    const number = Number(value)
    return Number.isFinite(number) ? number : fallback
}

/**
 * @param {unknown} value
 * @param {number} max
 * @returns {string|null}
 */
function shortString (value, max) {
    return typeof value === 'string' ? value.slice(0, max) : null
}

/**
 * @param {any} raw
 * @returns {any|null}
 */
function cleanScroll (raw) {
    if (!isObject(raw)) return null
    const scrollHeight = finite(raw.scrollHeight, 0)
    const viewportHeight = finite(raw.viewportHeight, 0)
    if (scrollHeight <= 0 || viewportHeight <= 0) return null

    const span = Math.max(1, scrollHeight - viewportHeight)
    const scrollTop = Math.min(Math.max(0, finite(raw.scrollTop, 0)), span)
    const ratio = Math.min(1, Math.max(0, finite(raw.ratio, scrollTop / span)))

    let anchor = null
    if (isObject(raw.anchor)) {
        anchor = {
            selector: shortString(raw.anchor.selector, MAX_ANCHOR_SELECTOR),
            id: shortString(raw.anchor.id, MAX_ANCHOR_SELECTOR),
            textPrefix: shortString(raw.anchor.textPrefix, MAX_ANCHOR_TEXT) ?? '',
            offset: finite(raw.anchor.offset, 0),
        }
    }

    return {
        scrollTop,
        scrollHeight,
        viewportHeight,
        ratio,
        anchor,
        capturedAt: finite(raw.capturedAt, Date.now()),
    }
}

/**
 * @param {any} raw
 * @returns {any|null}
 */
function cleanVideo (raw) {
    if (!isObject(raw)) return null
    const duration = finite(raw.duration, 0)
    const currentTime = finite(raw.currentTime, -1)
    if (duration <= 0 || currentTime < 0) return null

    const rate = finite(raw.playbackRate, 1)
    return {
        currentTime: Math.min(currentTime, duration),
        duration,
        playbackRate: rate > 0 ? rate : 1,
        mediaKey: shortString(raw.mediaKey, MAX_ANCHOR_SELECTOR) ?? '',
        at: finite(raw.at, Date.now()),
    }
}

/**
 * @param {any} payload
 * @param {any} sender
 * @returns {{ok: false, code: string, message: string}|null}
 */
function senderProblem (payload, sender) {
    if (!isObject(sender) || sender.id !== globalThis.chrome?.runtime?.id) {
        return failure('forbidden-sender', 'The sender is not this extension')
    }
    if (!sender.tab || !isHttpUrl(sender.url)) {
        return failure('forbidden-sender', 'Progress comes only from a web page in a tab')
    }

    const canonical = canonicalizeUrl(sender.url)
    if (!canonical.ok) return failure('forbidden-sender', 'The page address is not supported')

    const claimed = typeof payload?.canonicalKey === 'string' ? payload.canonicalKey : ''
    if (claimed !== '' && claimed !== canonical.canonicalKey) {
        return failure('foreign-origin', 'The reported key belongs to another page')
    }

    return null
}

/**
 * @param {any} ctx
 * @param {string} id
 * @param {number} now
 */
async function enqueueUpsert (ctx, id, now) {
    const outbox = ctx.store(STORE.OUTBOX)
    const jobs = await outbox.getAll()
    const pending = jobs.find(job => job.id === id)
    if (pending) {
        await outbox.put({ ...pending, kind: 'upsert', attempts: 0, nextAt: now })
    } else {
        await outbox.add({ kind: 'upsert', id, attempts: 0, nextAt: now })
    }
}

/**
 * Auto-archive is off by default, and it is about reading, not watching: an
 * inbox record moves to the archive once its scroll position reaches the
 * threshold. Video progress never triggers it.
 * @param {any} item
 * @param {import('../modules/storage/settings.js').Settings} settings
 * @returns {boolean}
 */
export function shouldAutoArchive (item, settings) {
    if (settings?.autoArchive !== true) return false
    if (item?.status !== STATUS.INBOX) return false

    const ratio = item?.progress?.scroll?.ratio
    if (!Number.isFinite(ratio)) return false

    const threshold = Number(settings?.autoArchiveThreshold)
    if (!Number.isFinite(threshold)) return false

    return ratio * 100 >= threshold
}

/**
 * Write a snapshot into the record behind the page. Only the `progress` group
 * changes; the status and the metadata stay as they were unless auto-archive
 * is on and the reading position crossed its threshold.
 * @param {any} payload
 * @param {any} sender
 * @returns {Promise<any>}
 */
export async function updateProgress (payload, sender) {
    const problem = senderProblem(payload, sender)
    if (problem) return problem

    const payloadObject = isObject(payload) ? payload : {}
    const settings = (await getSettings()).settings
    const rawProgress = isObject(payloadObject.progress) ? payloadObject.progress : {}
    const scroll = settings.trackReading ? cleanScroll(rawProgress.scroll) : null
    const video = settings.trackVideo ? cleanVideo(rawProgress.video) : null
    if (!scroll && !video) {
        return { ok: true, data: { saved: false, reason: 'empty' } }
    }

    const canonical = canonicalizeUrl(sender.url)
    if (!canonical.ok) return failure('invalid', 'The page address is not supported')

    const now = Date.now()
    const previous = lastWriteAt.get(canonical.canonicalKey) ?? 0
    if (now - previous < MIN_UPDATE_INTERVAL_MS) {
        return { ok: true, data: { saved: false, reason: 'throttled' } }
    }

    const progress = { scroll, video, updatedAt: finite(rawProgress.updatedAt, now) }

    try {
        const deviceId = await getDeviceId()
        const result = await withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
            const items = ctx.store(STORE.ITEMS)
            const existing = await items.index('canonicalKey').get(canonical.canonicalKey)
            if (!existing || existing.status === 'trashed') {
                return { ok: /** @type {const} */ (true), saved: false, reason: 'not-saved' }
            }

            const next = touchProgress(existing, progress, { now, deviceId })
            // Only a fresh reading position archives; a kept old one does not.
            const archived = scroll !== null && shouldAutoArchive(next, settings)
            const written = archived
                ? applyStatus(next, STATUS.ARCHIVED, { now, deviceId })
                : next
            await items.put(written)
            await enqueueUpsert(ctx, next.id, now)
            return { ok: /** @type {const} */ (true), saved: true, archived, item: written }
        })

        if (result.saved) {
            lastWriteAt.set(canonical.canonicalKey, now)
            if (lastWriteAt.size > 500) {
                const oldest = lastWriteAt.keys().next()
                if (!oldest.done) lastWriteAt.delete(oldest.value)
            }
        }

        return {
            ok: true,
            data: result.saved
                ? { saved: true, archived: result.archived === true }
                : { saved: false, reason: result.reason },
        }
    } catch (error) {
        return failure('storage', /** @type {any} */ (error)?.message || 'The progress could not be stored')
    }
}

/**
 * The script asks where this page stands. `found` separates «saved, no
 * progress yet» from «not saved at all», so the script stays silent on pages
 * the reader never kept. The pages of the extension may ask too.
 * @param {any} payload
 * @param {any} sender
 * @returns {Promise<any>}
 */
export async function readProgress (payload, sender) {
    if (!isObject(sender) || sender.id !== globalThis.chrome?.runtime?.id) {
        return failure('forbidden-sender', 'The sender is not this extension')
    }
    const extensionPage = typeof sender.url === 'string' &&
        sender.url.startsWith(`chrome-extension://${globalThis.chrome?.runtime?.id}/`)
    if (!extensionPage && (!sender.tab || !isHttpUrl(sender.url))) {
        return failure('forbidden-sender', 'Progress comes only from a web page in a tab')
    }

    const raw = isObject(payload) && typeof payload.url === 'string' ? payload.url : sender.url
    const canonical = canonicalizeUrl(raw)
    if (!canonical.ok) return failure('invalid', 'The page address is not supported')

    try {
        const item = await withTx([STORE.ITEMS], 'readonly', ctx =>
            ctx.store(STORE.ITEMS).index('canonicalKey').get(canonical.canonicalKey))
        const found = Boolean(item) && item.status !== 'trashed'
        return { ok: true, data: { progress: found ? item.progress : null, found } }
    } catch (error) {
        return failure('storage', /** @type {any} */ (error)?.message || 'The progress could not be read')
    }
}

/**
 * The rows this task adds to the worker's router.
 * @returns {Record<string, import('./rpc.js').RpcHandler>}
 */
export function progressHandlers () {
    return {
        [RPC.PROGRESS_UPDATE]: (payload, sender) => updateProgress(payload, sender),
        [RPC.PROGRESS_GET]: (payload, sender) => readProgress(payload, sender),
    }
}

/**
 * A permission that was revoked must remove the script and stop the tabs.
 * @param {{origins?: string[]}} removed
 */
async function handlePermissionsRemoved (removed) {
    const origins = Array.isArray(removed?.origins) ? removed.origins : []
    for (const origin of origins) {
        const normalized = normalizeOrigin(origin)
        if (normalized) await stopCollection(normalized)
    }
}

if (globalThis.chrome?.permissions?.onRemoved) {
    chrome.permissions.onRemoved.addListener(removed => {
        handlePermissionsRemoved(removed)
    })
}

if (globalThis.chrome?.permissions?.onAdded) {
    chrome.permissions.onAdded.addListener(() => {
        syncRegistrations()
    })
}

// The worker starts after a restart or an update with no memory of the last
// run: bring the registrations back in line with the permissions Chrome kept.
syncRegistrations().catch(() => {
    // Without the scripting API there is nothing to register; collection stays off.
})
