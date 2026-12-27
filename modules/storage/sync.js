// @ts-check

/**
 * Chrome Sync: a compact mirror of the records, never the source of truth.
 *
 * A record is written to IndexedDB first; the outbox job in the same
 * transaction is what eventually pushes it here. A quota error, an offline
 * network or a thrown Chrome exception leaves the record where it was and the
 * job in place — the next pass tries again. Chrome Sync only ever *tells* this
 * device about the other one: `storage.onChanged` brings the changes, and
 * `pullRemote` catches up with the missed ones. Both go through
 * `handleRemoteChanges`, which merges what arrives with the local copy.
 *
 * Keys, by the project contract: `i:<id>` is a record, `t:<id>` is a deletion
 * marker, `d:<id>` is "this record is local only from now on".
 */

import { DAY_MS, compareFolder, compareVersion, folderVersion, normalizeFolder } from '../domain/item.js'
import { STORE, withTx } from './db.js'
import { applyTombstone, mergeItem, recordVersion } from './merge.js'
import { TOMBSTONE_DAYS } from './repository.js'
import { getSettings } from './settings.js'

/**
 * @typedef {import('../domain/item.js').Item} Item
 * @typedef {import('../domain/item.js').Version} Version
 * @typedef {{id: string, generation: number, version: Version, deletedAt: number, syncState: string}} StoredTombstone
 * @typedef {{seq: number, kind: 'upsert'|'delete'|'demote', id: string, attempts: number, nextAt: number}} OutboxJob
 */

/** Chrome's total quota for `chrome.storage.sync`, in bytes. */
export const SYNC_QUOTA_BYTES = 102400

/** The most one key and its value may take, in bytes. */
export const SYNC_ITEM_BYTES = 8192

/** How many records Chrome Sync holds. */
export const SYNC_MAX_ITEMS = 512

/** Chrome refuses more writes than this within an hour. */
export const SYNC_MAX_WRITES_PER_HOUR = 1800

/** The share of the quota kept free for deletion and demotion markers. */
export const SYNC_RESERVE_RATIO = 0.15

/** How many keys one pass pushes; Chrome counts each of them. */
export const SYNC_BATCH_SIZE = 20

/** Where the sync bookkeeping lives: `chrome.storage.local`. */
export const SYNC_META_KEY = 'rl:sync'

const HOUR_MS = 60 * 60 * 1000
const BACKOFF_BASE_MS = 60 * 1000
const BACKOFF_MAX_MS = 60 * 60 * 1000

/**
 * @typedef {{lastAt: number|null, windowStart: number, writes: number, state: string}} SyncMeta
 * @typedef {{keys: Record<string, any>, bytes: number}} Usage
 * @typedef {{now: number, area: chrome.storage.StorageArea, usage: Usage}} PushContext
 * @typedef {{uploaded: boolean, stop?: boolean, reason?: string}} PushOutcome
 */

/** @returns {SyncMeta} */
function emptyMeta () {
    return { lastAt: null, windowStart: 0, writes: 0, state: 'local' }
}

/**
 * @returns {chrome.storage.StorageArea|null}
 */
function syncArea () {
    const area = globalThis.chrome?.storage?.sync
    return area ?? null
}

/**
 * @returns {chrome.storage.StorageArea|null}
 */
function localArea () {
    const area = globalThis.chrome?.storage?.local
    return area ?? null
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function byteLength (value) {
    try {
        return new TextEncoder().encode(JSON.stringify(value)).length
    } catch {
        return Number.POSITIVE_INFINITY
    }
}

/**
 * The size of one Chrome Sync entry: the key and the serialized value.
 * @param {string} key
 * @param {unknown} value
 * @returns {number}
 */
function entryBytes (key, value) {
    return new TextEncoder().encode(key).length + byteLength(value)
}

/**
 * @param {number} value
 * @param {number} places
 * @returns {number}
 */
function round (value, places) {
    if (!Number.isFinite(value)) return 0
    const factor = 10 ** places
    return Math.round(value * factor) / factor
}

/**
 * @param {Item} item
 * @returns {{s: any, v: any, u: number}}
 */
function packProgress (item) {
    const progress = item.progress ?? { scroll: null, video: null, updatedAt: item.updatedAt }
    const scroll = progress.scroll
    const video = progress.video

    return {
        s: scroll
            ? {
                // The text anchor is a hint for restoring the page, not the
                // record itself: two devices describe the same DOM differently.
                t: scroll.scrollTop,
                h: scroll.scrollHeight,
                v: scroll.viewportHeight,
                r: round(scroll.ratio, 4),
                c: scroll.capturedAt,
            }
            : null,
        v: video
            ? {
                t: round(video.currentTime, 3),
                d: round(video.duration, 3),
                r: video.playbackRate,
                k: video.mediaKey,
                a: video.at,
            }
            : null,
        u: progress.updatedAt,
    }
}

/**
 * @param {Version} version
 * @returns {[number, string]}
 */
function packVersion (version) {
    return [version.c, version.d]
}

/**
 * Shrink a record to what Chrome Sync can hold: short keys, no text anchor and
 * no scroll geometry opinions, versions as pairs.
 * @param {Item} item
 * @returns {{ok: true, key: string, value: any, bytes: number}|{ok: false, reason: 'too-large', bytes: number}}
 */
export function packItem (item) {
    const key = `i:${item.id}`
    const value = {
        v: 1,
        id: item.id,
        u: item.url,
        k: item.canonicalKey,
        dm: item.domain,
        t: item.title,
        cr: item.createdAt,
        up: item.updatedAt,
        lo: item.lastOpenedAt,
        st: item.status,
        sc: item.statusChangedAt,
        p: item.pinned ? 1 : 0,
        ...(item.titleEdited ? { te: 1 } : {}),
        ...(item.words ? { w: item.words } : {}),
        // Unknown legacy folder is omitted; explicit empty is a real value.
        ...(typeof item.folder === 'string' ? { fd: item.folder, fv: packVersion(folderVersion(item)) } : {}),
        pr: packProgress(item),
        vs: {
            st: packVersion(item.versions.status),
            md: packVersion(item.versions.metadata),
            pr: packVersion(item.versions.progress),
        },
        g: item.generation,
        da: item.deletedAt,
    }

    const bytes = entryBytes(key, value)
    if (bytes > SYNC_ITEM_BYTES) return { ok: false, reason: 'too-large', bytes }
    return { ok: true, key, value, bytes }
}

/**
 * @param {unknown} pair
 * @param {Version} fallback
 * @returns {Version}
 */
function unpackVersion (pair, fallback) {
    if (!Array.isArray(pair) || pair.length < 2) return fallback
    const [c, d] = pair
    if (typeof c !== 'number' || typeof d !== 'string') return fallback
    return { c, d }
}

/**
 * Read a record back from its Chrome Sync entry. Returns `null` for a value
 * that is not a record of this version: an unknown key is ignored, never
 * guessed.
 * @param {string} key
 * @param {unknown} value
 * @returns {Item|null}
 */
export function unpackItem (key, value) {
    if (typeof key !== 'string' || !key.startsWith('i:')) return null
    if (!value || typeof value !== 'object') return null
    const raw = /** @type {any} */ (value)
    if (raw.v !== 1 || typeof raw.id !== 'string' || raw.id !== key.slice(2)) return null
    if (typeof raw.u !== 'string' || typeof raw.k !== 'string') return null
    if (!['inbox', 'archived', 'trashed'].includes(raw.st)) return null

    /** @type {Version} */
    const none = { c: 0, d: '' }
    const versions = raw.vs ?? {}
    const scroll = raw.pr?.s
    const video = raw.pr?.v
    const folder = typeof raw.fd === 'string' ? normalizeFolder(raw.fd) : undefined

    return {
        ...(folder === undefined ? {} : { folder, folderVersion: unpackVersion(raw.fv, unpackVersion(versions.md, none)) }),
        id: raw.id,
        url: raw.u,
        canonicalKey: raw.k,
        title: typeof raw.t === 'string' ? raw.t : '',
        domain: typeof raw.dm === 'string' ? raw.dm : '',
        createdAt: Number.isFinite(raw.cr) ? raw.cr : 0,
        updatedAt: Number.isFinite(raw.up) ? raw.up : 0,
        lastOpenedAt: Number.isFinite(raw.lo) ? raw.lo : 0,
        status: raw.st,
        statusChangedAt: Number.isFinite(raw.sc) ? raw.sc : 0,
        pinned: raw.p === 1,
        ...(raw.te === 1 ? { titleEdited: true } : {}),
        ...(Number.isInteger(raw.w) && raw.w > 0 ? { words: raw.w } : {}),
        progress: {
            scroll: scroll
                ? {
                    scrollTop: Number(scroll.t) || 0,
                    scrollHeight: Number(scroll.h) || 0,
                    viewportHeight: Number(scroll.v) || 0,
                    ratio: Number(scroll.r) || 0,
                    anchor: null,
                    capturedAt: Number(scroll.c) || 0,
                }
                : null,
            video: video
                ? {
                    currentTime: Number(video.t) || 0,
                    duration: Number(video.d) || 0,
                    playbackRate: Number(video.r) || 1,
                    mediaKey: typeof video.k === 'string' ? video.k : '',
                    at: Number(video.a) || 0,
                }
                : null,
            updatedAt: Number.isFinite(raw.pr?.u) ? raw.pr.u : 0,
        },
        versions: {
            status: unpackVersion(versions.st, none),
            metadata: unpackVersion(versions.md, none),
            progress: unpackVersion(versions.pr, none),
        },
        syncState: 'synced',
        syncReason: null,
        localOnly: false,
        generation: Number.isFinite(raw.g) ? raw.g : 1,
        deletedAt: Number.isFinite(raw.da) ? raw.da : null,
    }
}

/**
 * The wire form of a local deletion marker. The local store keeps "the next
 * generation" (the one a re-save will get); Chrome Sync carries the generation
 * that was deleted, so the other device can tell whether its copy is that one.
 * @param {StoredTombstone} marker
 * @returns {{id: string, generation: number, version: Version, deletedAt: number}}
 */
export function tombstoneWire (marker) {
    return {
        id: marker.id,
        generation: marker.generation - 1,
        version: marker.version,
        deletedAt: marker.deletedAt,
    }
}

/**
 * @param {unknown} value
 * @returns {{id: string, generation: number, version: Version, deletedAt: number}|null}
 */
function readTombstoneWire (value) {
    if (!value || typeof value !== 'object') return null
    const raw = /** @type {any} */ (value)
    if (typeof raw.id !== 'string') return null
    if (!Number.isFinite(raw.generation)) return null
    if (!Number.isFinite(raw.deletedAt)) return null
    const version = unpackVersion(raw.version && [raw.version.c, raw.version.d], { c: 0, d: '' })
    return { id: raw.id, generation: raw.generation, version, deletedAt: raw.deletedAt }
}

/**
 * @param {unknown} value
 * @returns {{id: string, generation: number, version: Version, at: number}|null}
 */
function readDemotionWire (value) {
    if (!value || typeof value !== 'object') return null
    const raw = /** @type {any} */ (value)
    if (typeof raw.id !== 'string' || !Number.isFinite(raw.generation)) return null
    const version = unpackVersion(raw.version && [raw.version.c, raw.version.d], { c: 0, d: '' })
    return { id: raw.id, generation: raw.generation, version, at: Number(raw.at) || 0 }
}

/**
 * @returns {Promise<SyncMeta>}
 */
async function readMeta (now = Date.now()) {
    const area = localArea()
    /** @type {SyncMeta} */
    let meta = emptyMeta()
    try {
        const stored = await area?.get(SYNC_META_KEY)
        const raw = /** @type {any} */ (stored?.[SYNC_META_KEY])
        if (raw && typeof raw === 'object') {
            meta = {
                lastAt: Number.isFinite(raw.lastAt) ? raw.lastAt : null,
                windowStart: Number.isFinite(raw.windowStart) ? raw.windowStart : 0,
                writes: Number.isFinite(raw.writes) ? raw.writes : 0,
                state: typeof raw.state === 'string' ? raw.state : 'local',
            }
        }
    } catch {
        meta = emptyMeta()
    }

    if (now - meta.windowStart >= HOUR_MS) {
        meta.windowStart = now
        meta.writes = 0
    }
    return meta
}

/**
 * @param {SyncMeta} meta
 * @returns {Promise<void>}
 */
async function writeMeta (meta) {
    try {
        await localArea()?.set({ [SYNC_META_KEY]: meta })
    } catch {
        // The counter is an optimisation; losing it must not break a save.
    }
}

/**
 * @returns {Promise<number>}
 */
export async function countPending () {
    try {
        return await withTx([STORE.OUTBOX], 'readonly', ctx => ctx.store(STORE.OUTBOX).count())
    } catch {
        return 0
    }
}

/**
 * What the interface shows about Chrome Sync. A successful `set` is not proof
 * the other device has the record: `synced` means "written into Chrome".
 * @param {{now?: number}} [options]
 * @returns {Promise<{state: 'local'|'pending'|'synced'|'error'|'disabled',
 *                    pending: number, bytesInUse: number, lastAt: number|null}>}
 */
export async function syncStatus ({ now = Date.now() } = {}) {
    const settings = (await getSettings()).settings
    const pending = await countPending()
    const area = syncArea()
    const meta = await readMeta(now)

    let bytesInUse = 0
    if (area && settings.syncEnabled) {
        try {
            bytesInUse = Number(await area.getBytesInUse(null)) || 0
        } catch {
            bytesInUse = 0
        }
    }

    /** @type {'local'|'pending'|'synced'|'error'|'disabled'} */
    let state
    if (!settings.syncEnabled) state = 'disabled'
    else if (!area) state = 'local'
    else if (meta.state === 'error') state = 'error'
    else if (pending > 0) state = 'pending'
    else if (meta.lastAt) state = 'synced'
    else state = 'local'

    return { state, pending, bytesInUse, lastAt: meta.lastAt }
}

/**
 * @param {{status: Version, metadata: Version, progress: Version}} left
 * @param {{status: Version, metadata: Version, progress: Version}} right
 * @returns {boolean}
 */
function sameVersions (left, right) {
    return compareVersion(left.status, right.status) === 0 &&
        compareVersion(left.metadata, right.metadata) === 0 &&
        compareVersion(left.progress, right.progress) === 0
}

/**
 * @param {Item} left
 * @param {Item} right
 * @returns {boolean}
 */
function sameItem (left, right) {
    return JSON.stringify(left) === JSON.stringify(right)
}

/**
 * @param {string} id
 * @returns {Promise<Item|null>}
 */
async function readItem (id) {
    const result = await withTx([STORE.ITEMS], 'readonly', async ctx => {
        const item = await ctx.store(STORE.ITEMS).get(id)
        return item ?? null
    })
    return result
}

/**
 * @param {string} id
 * @returns {Promise<StoredTombstone|null>}
 */
async function readMarker (id) {
    const result = await withTx([STORE.TOMBSTONES], 'readonly', async ctx => {
        const marker = await ctx.store(STORE.TOMBSTONES).get(id)
        return marker ?? null
    })
    return result
}

/**
 * @returns {Promise<OutboxJob[]>}
 */
async function readJobs () {
    return withTx([STORE.OUTBOX], 'readonly', ctx => ctx.store(STORE.OUTBOX).getAll())
}

/**
 * Drop every pending job for one record. Used when a remote change made the
 * local intent obsolete.
 * @param {import('./db.js').TxContext} ctx
 * @param {string} id
 * @returns {Promise<number>}
 */
async function dropJobsOf (ctx, id) {
    const jobs = await ctx.store(STORE.OUTBOX).getAll()
    let dropped = 0
    for (const job of jobs) {
        if (job.id !== id) continue
        await ctx.store(STORE.OUTBOX).delete(job.seq)
        dropped += 1
    }
    return dropped
}

/**
 * @param {OutboxJob} job
 * @returns {Promise<void>}
 */
async function dropJob (job) {
    await withTx([STORE.OUTBOX], 'readwrite', async ctx => {
        await ctx.store(STORE.OUTBOX).delete(job.seq)
    })
}

/**
 * @param {unknown} error
 * @returns {'quota'|'offline'|'error'}
 */
function classifyError (error) {
    const text = String(/** @type {any} */ (error)?.message ?? error ?? '').toLowerCase()
    if (text.includes('quota') || text.includes('max_write') || text.includes('bytes')) return 'quota'
    if (text.includes('network') || text.includes('offline') || text.includes('internet') ||
        text.includes('net::') || text.includes('disconnected')) return 'offline'
    return 'error'
}

/**
 * Push a failure back in time with exponential backoff and jitter, so two
 * devices retrying at once do not keep colliding.
 * @param {number} attempts
 * @returns {number}
 */
export function backoffDelay (attempts) {
    const step = Math.max(1, Math.min(10, attempts))
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (step - 1))
    const jitter = 0.8 + Math.random() * 0.4
    return Math.round(base * jitter)
}

/**
 * @param {OutboxJob} job
 * @param {number} now
 * @returns {Promise<void>}
 */
async function deferJob (job, now) {
    const attempts = (job.attempts ?? 0) + 1
    await withTx([STORE.OUTBOX], 'readwrite', async ctx => {
        await ctx.store(STORE.OUTBOX).put({
            ...job,
            attempts,
            nextAt: now + backoffDelay(attempts),
        })
    })
}

/**
 * @param {string} id
 * @param {{syncState: string, syncReason: string|null}} patch
 * @returns {Promise<void>}
 */
async function patchItemState (id, patch) {
    try {
        await withTx([STORE.ITEMS], 'readwrite', async ctx => {
            const items = ctx.store(STORE.ITEMS)
            const item = await items.get(id)
            if (!item) return
            await items.put({ ...item, ...patch })
        })
    } catch {
        // The record may have been deleted meanwhile; state is cosmetic.
    }
}

/**
 * @param {PushContext} context
 * @returns {number}
 */
function countStoredItems (context) {
    return Object.keys(context.usage.keys).filter(key => key.startsWith('i:')).length
}

/**
 * @returns {number}
 */
function itemBudget () {
    return Math.floor(SYNC_QUOTA_BYTES * (1 - SYNC_RESERVE_RATIO))
}

/**
 * Remember that the record is in Chrome; keep the job if the user edited the
 * record while the write was in flight, so the newer version is not lost.
 * @param {OutboxJob} job
 * @param {Item} pushed
 * @param {number} now
 * @returns {Promise<void>}
 */
async function finishUpsert (job, pushed, now) {
    await withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
        const items = ctx.store(STORE.ITEMS)
        const outbox = ctx.store(STORE.OUTBOX)
        const current = await items.get(job.id)

        if (!current) {
            await outbox.delete(job.seq)
            return
        }

        if (!current.localOnly && current.generation === pushed.generation && sameVersions(current.versions, pushed.versions) && compareFolder(current, pushed) === 0) {
            await items.put({ ...current, syncState: 'synced', syncReason: null })
            await outbox.delete(job.seq)
            return
        }

        await outbox.put({ ...job, kind: 'upsert', attempts: 0, nextAt: now })
    })
}

/**
 * @param {OutboxJob} job
 * @returns {Promise<void>}
 */
async function finishMarker (job) {
    await withTx([STORE.TOMBSTONES, STORE.OUTBOX], 'readwrite', async ctx => {
        const tombstones = ctx.store(STORE.TOMBSTONES)
        const outbox = ctx.store(STORE.OUTBOX)
        const current = await tombstones.get(job.id)
        if (current) await tombstones.put({ ...current, syncState: 'synced' })
        await outbox.delete(job.seq)
    })
}

/**
 * @param {OutboxJob} job
 * @param {PushContext} context
 * @returns {Promise<PushOutcome>}
 */
async function pushUpsert (job, context) {
    const item = await readItem(job.id)
    if (!item) {
        await dropJob(job)
        return { uploaded: false }
    }
    if (item.localOnly) return pushDemotion(job, context)

    const packed = packItem(item)
    if (!packed.ok) {
        await patchItemState(item.id, { syncState: 'local', syncReason: 'too-large' })
        await dropJob(job)
        return { uploaded: false, reason: 'too-large' }
    }

    const exists = packed.key in context.usage.keys
    if (!exists && countStoredItems(context) >= SYNC_MAX_ITEMS) {
        return { uploaded: false, stop: true, reason: 'items' }
    }
    if (!exists && context.usage.bytes + packed.bytes > itemBudget()) {
        return { uploaded: false, stop: true, reason: 'quota' }
    }

    await context.area.set({ [packed.key]: packed.value })
    context.usage.keys[packed.key] = packed.value
    if (!exists) context.usage.bytes += packed.bytes

    // The record is shared again: a leftover "local only" marker would detach it.
    const demotionKey = `d:${item.id}`
    if (demotionKey in context.usage.keys) {
        await context.area.remove(demotionKey)
        delete context.usage.keys[demotionKey]
    }

    await finishUpsert(job, item, context.now)
    return { uploaded: true }
}

/**
 * @param {OutboxJob} job
 * @param {PushContext} context
 * @returns {Promise<PushOutcome>}
 */
async function pushDelete (job, context) {
    const marker = await readMarker(job.id)
    if (!marker) {
        await dropJob(job)
        return { uploaded: false }
    }

    const key = `t:${marker.id}`
    const value = tombstoneWire(marker)
    const bytes = entryBytes(key, value)
    if (context.usage.bytes + bytes > SYNC_QUOTA_BYTES) {
        return { uploaded: false, stop: true, reason: 'quota' }
    }

    await context.area.set({ [key]: value })
    context.usage.keys[key] = value
    context.usage.bytes += bytes

    const recordKey = `i:${marker.id}`
    if (recordKey in context.usage.keys) {
        await context.area.remove(recordKey)
        delete context.usage.keys[recordKey]
    }

    await finishMarker(job)
    return { uploaded: true }
}

/**
 * "Only on this device": leave a marker for the other device and free the slot
 * without erasing anyone else's copy.
 * @param {OutboxJob} job
 * @param {PushContext} context
 * @returns {Promise<PushOutcome>}
 */
async function pushDemotion (job, context) {
    const item = await readItem(job.id)
    if (!item) {
        await dropJob(job)
        return { uploaded: false }
    }

    const key = `d:${item.id}`
    const value = {
        id: item.id,
        generation: item.generation,
        version: recordVersion(item),
        at: context.now,
    }
    const bytes = entryBytes(key, value)
    if (context.usage.bytes + bytes > SYNC_QUOTA_BYTES) {
        return { uploaded: false, stop: true, reason: 'quota' }
    }

    await context.area.set({ [key]: value })
    context.usage.keys[key] = value
    context.usage.bytes += bytes

    const recordKey = `i:${item.id}`
    if (recordKey in context.usage.keys) {
        await context.area.remove(recordKey)
        delete context.usage.keys[recordKey]
    }

    await withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
        const items = ctx.store(STORE.ITEMS)
        const current = await items.get(job.id)
        if (current) {
            await items.put({ ...current, localOnly: true, syncState: 'local', syncReason: null })
        }
        await ctx.store(STORE.OUTBOX).delete(job.seq)
    })
    return { uploaded: true }
}

/**
 * One pass over the outbox, oldest job first. When a new record does not fit,
 * the other new records wait behind it, so slots stay FIFO; deletions and
 * updates of records already in Chrome go on, because they free the space.
 * @param {{now?: number, force?: boolean}} [options]
 * @returns {Promise<{started: boolean, pending: number, reason?: string}>}
 */
export async function syncNow ({ now = Date.now(), force = false } = {}) {
    const settings = (await getSettings()).settings
    const pending = await countPending()
    if (!settings.syncEnabled) return { started: false, pending, reason: 'disabled' }

    const area = syncArea()
    if (!area) return { started: false, pending, reason: 'unavailable' }

    const meta = await readMeta(now)
    if (meta.writes >= SYNC_MAX_WRITES_PER_HOUR) {
        return { started: false, pending, reason: 'limit' }
    }

    let jobs
    try {
        jobs = await readJobs()
    } catch {
        return { started: false, pending, reason: 'db' }
    }

    const ready = jobs
        .filter(job => force || !Number.isFinite(job.nextAt) || job.nextAt <= now)
        .sort((left, right) => left.seq - right.seq)

    if (ready.length === 0) return { started: false, pending }

    /** @type {Usage} */
    const usage = { keys: {}, bytes: 0 }
    try {
        usage.keys = /** @type {Record<string, any>} */ (/** @type {unknown} */ (await area.get(null))) ?? {}
        usage.bytes = typeof area.getBytesInUse === 'function'
            ? Number(await area.getBytesInUse(null)) || 0
            : 0
    } catch {
        return { started: false, pending, reason: 'storage' }
    }

    const context = { now, area, usage }
    let failure = null
    let blockedByQuota = false
    let full = false
    let handled = 0

    for (const job of ready) {
        if (meta.writes >= SYNC_MAX_WRITES_PER_HOUR || handled >= SYNC_BATCH_SIZE) break
        if (full && job.kind === 'upsert' && !(`i:${job.id}` in usage.keys)) continue
        handled += 1
        if (job.kind === 'upsert') {
            await patchItemState(job.id, { syncState: 'pending', syncReason: null })
        }

        let outcome
        try {
            if (job.kind === 'delete') outcome = await pushDelete(job, context)
            else if (job.kind === 'demote') outcome = await pushDemotion(job, context)
            else outcome = await pushUpsert(job, context)
        } catch (error) {
            failure = classifyError(error)
            try {
                await deferJob(job, now)
            } catch {
                // The job stays as it was; the alarm tries again.
            }
            if (job.kind === 'upsert') {
                await patchItemState(job.id, failure === 'offline'
                    ? { syncState: 'pending', syncReason: 'offline' }
                    : failure === 'quota'
                        ? { syncState: 'pending', syncReason: 'quota' }
                        : { syncState: 'pending', syncReason: null })
            }
            break
        }

        if (outcome.uploaded) meta.writes += 1
        if (outcome.stop) {
            if (outcome.reason === 'quota') {
                blockedByQuota = true
                meta.state = 'error'
                if (job.kind === 'upsert') {
                    await patchItemState(job.id, { syncState: 'pending', syncReason: 'quota' })
                }
            }
            if (job.kind !== 'upsert') break
            full = true
        }
    }

    if (failure === 'quota' || blockedByQuota) meta.state = 'error'
    else if (failure) meta.state = 'pending'
    else meta.state = 'synced'

    if (meta.writes > 0 && !failure) meta.lastAt = now
    await writeMeta(meta)

    return { started: true, pending: await countPending() }
}

/**
 * Remove the deletion markers Chrome Sync has held past their term; otherwise
 * they take the quota forever. Another device ignores a marker's removal.
 * @param {{now?: number}} [options]
 * @returns {Promise<number>}
 */
export async function purgeRemoteTombstones ({ now = Date.now() } = {}) {
    const area = syncArea()
    if (!area || !(await getSettings()).settings.syncEnabled) return 0

    try {
        const stored = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (await area.get(null)))
        const expired = Object.entries(stored)
            .filter(([key, value]) => {
                const marker = key.startsWith('t:') ? readTombstoneWire(value) : null
                return marker !== null && now - marker.deletedAt >= TOMBSTONE_DAYS * DAY_MS
            })
            .map(([key]) => key)
        if (expired.length > 0) await area.remove(expired)
        return expired.length
    } catch {
        // The daily alarm tries again.
        return 0
    }
}

/**
 * Read the whole mirror and apply what this device missed: changes that came
 * while sync was off or the extension was not running. A key that is absent
 * means nothing; only a deletion marker deletes.
 * @param {{now?: number}} [options]
 * @returns {Promise<{ok: boolean, changed: number, deleted: number}>}
 */
export async function pullRemote ({ now = Date.now() } = {}) {
    const area = syncArea()
    if (!area || !(await getSettings()).settings.syncEnabled) return { ok: false, changed: 0, deleted: 0 }

    try {
        const stored = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (await area.get(null)))
        // A demotion marker stays after the record is shared again, so an old
        // one must not detach a record that is uploaded or about to be.
        const shared = new Set((await readJobs()).filter(job => job.kind === 'upsert').map(job => job.id))
        const changes = Object.fromEntries(Object.entries(stored)
            .filter(([key]) => !key.startsWith('d:') || !(`i:${key.slice(2)}` in stored || shared.has(key.slice(2))))
            .map(([key, value]) => [key, { newValue: value }]))

        const result = await handleRemoteChanges(changes)
        await writeMeta({ ...await readMeta(now), lastAt: now })
        return result
    } catch (error) {
        console.warn('Read Later: Chrome Sync could not be read', error)
        return { ok: false, changed: 0, deleted: 0 }
    }
}

/**
 * Apply what `chrome.storage.onChanged` reports for the sync area.
 *
 * Idempotent: the same message twice changes nothing the second time. A
 * deletion marker only ends the generation it was written for; an old progress
 * message for a deleted record is dropped instead of resurrecting it.
 * @param {Record<string, {oldValue?: unknown, newValue?: unknown}>} changes
 * @returns {Promise<{ok: true, changed: number, deleted: number}>}
 */
export async function handleRemoteChanges (changes) {
    if (!changes || typeof changes !== 'object') return { ok: true, changed: 0, deleted: 0 }

    const settings = (await getSettings()).settings
    if (!settings.syncEnabled) return { ok: true, changed: 0, deleted: 0 }

    const keys = Object.keys(changes)
    const order = (key) => key.startsWith('t:') ? 0 : key.startsWith('d:') ? 1 : 2
    keys.sort((left, right) => order(left) - order(right) || left.localeCompare(right))

    return withTx(
        [STORE.ITEMS, STORE.OUTBOX, STORE.TOMBSTONES],
        'readwrite',
        async ctx => {
            const items = ctx.store(STORE.ITEMS)
            const tombstones = ctx.store(STORE.TOMBSTONES)
            // Read once: a full pull walks hundreds of records.
            const queued = new Set((await ctx.store(STORE.OUTBOX).getAll()).map(job => job.id))
            let changed = 0
            let deleted = 0

            for (const key of keys) {
                const change = changes[key]
                if (!change) continue
                const value = change.newValue

                if (key.startsWith('t:')) {
                    const wire = readTombstoneWire(value)
                    if (!wire) continue

                    const stored = await tombstones.get(wire.id)
                    if (!stored || stored.generation < wire.generation + 1) {
                        await tombstones.put({
                            id: wire.id,
                            generation: wire.generation + 1,
                            version: wire.version,
                            deletedAt: wire.deletedAt,
                            syncState: 'synced',
                        })
                    }

                    const local = await items.get(wire.id)
                    if (!local) continue
                    if (!applyTombstone(local, wire)) continue

                    await items.delete(wire.id)
                    if (queued.has(wire.id)) await dropJobsOf(ctx, wire.id)
                    changed += 1
                    deleted += 1
                    continue
                }

                if (key.startsWith('d:')) {
                    const wire = readDemotionWire(value)
                    if (!wire) continue
                    const local = await items.get(wire.id)
                    if (!local || local.localOnly || local.generation !== wire.generation) continue
                    await items.put({ ...local, localOnly: true, syncState: 'local', syncReason: null })
                    if (queued.has(wire.id)) await dropJobsOf(ctx, wire.id)
                    changed += 1
                    continue
                }

                if (!key.startsWith('i:')) continue

                const remote = unpackItem(key, value)
                if (!remote) continue

                const marker = await tombstones.get(remote.id)
                if (marker && marker.generation > remote.generation) continue

                const local = await items.get(remote.id)
                if (!local) {
                    await items.put({ ...remote, syncState: 'synced' })
                    if (queued.has(remote.id)) await dropJobsOf(ctx, remote.id)
                    changed += 1
                    continue
                }

                const merged = mergeItem(local, remote)
                const repair = merged.generation === remote.generation && (compareFolder(merged, remote) > 0 || !sameVersions(merged.versions, remote.versions))
                const tookRemote = merged.generation === remote.generation && !repair
                if (repair && !merged.localOnly) {
                    // Preserve a single durable repair job; repeated legacy events do not reset backoff.
                    if (!queued.has(merged.id)) {
                        await ctx.store(STORE.OUTBOX).add({ kind: 'upsert', id: merged.id, attempts: 0, nextAt: 0 })
                    }
                    merged.syncState = 'pending'
                    merged.syncReason = null
                }
                if (tookRemote) {
                    if (queued.has(remote.id)) await dropJobsOf(ctx, remote.id)
                    merged.syncState = merged.localOnly ? 'local' : 'synced'
                    merged.syncReason = null
                }

                if (!sameItem(merged, local)) {
                    await items.put(merged)
                    changed += 1
                }
            }

            return { ok: /** @type {const} */ (true), changed, deleted }
        }
    )
}
