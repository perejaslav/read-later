// @ts-check

/**
 * Migration from the storage the fork used: records keyed by their own URL in
 * `chrome.storage.sync` and `chrome.storage.local`, plus `saved:<url>` overflows.
 *
 * The order is fixed and matters: read, validate, keep a raw dump in the
 * `backup` store, build the records, compare the count and the checksum, and
 * only then remove the source keys. A run that dies in the middle leaves the
 * source intact and the next run continues from the journal instead of starting
 * over.
 */

import { STATUS, applyStatus, newItem, touchProgress } from '../domain/item.js'
import { canonicalizeUrl, isCanonicalUrlError } from '../domain/url.js'
import { STORE, isStorageFailure, withTx } from './db.js'
import { mergeItem } from './merge.js'

export const MIGRATION_STATE_KEY = 'rl:migration:state'
export const MIGRATION_LOG_KEY = 'rl:migration:log'
export const MIGRATION_SCHEMA_VERSION = 1

const OVERFLOW_PREFIX = 'saved:'
const STEP_LIMIT = 50
const SKIPPED_SETTINGS = new Set(['options'])

/**
 * @typedef {import('../domain/item.js').Item} Item
 * @typedef {{ok: false, code: string, message: string}} Failure
 * @typedef {{local: Record<string, any>, sync: Record<string, any>}} Dump
 * @typedef {{key: string, area: 'local'|'sync', kind: 'page'|'archive'|'overflow',
 *            url: string, value: any, date: number, title: string}} LegacyRecord
 */

/**
 * @param {string} code
 * @param {string} message
 * @returns {Failure}
 */
function migrationFailure (code, message) {
    return { ok: false, code, message }
}

/**
 * @returns {chrome.storage.StorageArea}
 */
function localArea () {
    const area = typeof chrome !== 'undefined' ? chrome?.storage?.local : undefined
    if (!area) throw new Error('chrome.storage.local is not available')
    return area
}

/**
 * @returns {chrome.storage.StorageArea}
 */
function syncArea () {
    const area = typeof chrome !== 'undefined' ? chrome?.storage?.sync : undefined
    if (!area) throw new Error('chrome.storage.sync is not available')
    return area
}

/**
 * @param {unknown} error
 * @returns {Failure}
 */
function toMigrationFailure (error) {
    if (isStorageFailure(error)) return /** @type {Failure} */ (error)
    const message = /** @type {any} */ (error)?.message
    return migrationFailure('storage', message || 'The migration could not finish')
}

/**
 * @param {Dump} dump
 * @returns {Promise<string>}
 */
async function checksumOf (dump) {
    const pairs = [
        ...Object.entries(dump.local ?? {}).map(([key, value]) => ['local:' + key, value]),
        ...Object.entries(dump.sync ?? {}).map(([key, value]) => ['sync:' + key, value]),
    ].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)

    const bytes = new TextEncoder().encode(JSON.stringify(pairs))
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * @param {string} area
 * @param {string} key
 * @param {any} value
 * @returns {LegacyRecord|null}
 */
function readLegacyKey (area, key, value) {
    if (key.startsWith('rl:') || SKIPPED_SETTINGS.has(key)) return null

    let url = null
    let kind = area === 'local' ? 'archive' : 'page'
    if (key.startsWith(OVERFLOW_PREFIX)) {
        url = key.slice(OVERFLOW_PREFIX.length)
        kind = 'overflow'
    } else {
        url = key
    }

    const parsed = canonicalizeUrl(url)
    if (isCanonicalUrlError(parsed)) return null

    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const record = /** @type {any} */ (value)

    const date = Number.isFinite(record.date) ? Number(record.date) : 0
    const title = typeof record.title === 'string' ? record.title.trim() : ''

    return {
        key,
        area: /** @type {'local'|'sync'} */ (area),
        kind: /** @type {'page'|'archive'|'overflow'} */ (kind),
        url: parsed.url,
        value: record,
        date,
        title,
    }
}

/**
 * Split a dump into records we can migrate and keys we cannot read. A key we
 * cannot read is reported and kept: the migration never drops data silently.
 * @param {Dump} dump
 * @returns {{records: LegacyRecord[], skipped: {key: string, area: string, reason: string}[], foreign: Set<string>}}
 */
function collectRecords (dump) {
    /** @type {LegacyRecord[]} */
    const records = []
    /** @type {{key: string, area: string, reason: string}[]} */
    const skipped = []
    const foreign = new Set()

    for (const area of ['sync', 'local']) {
        for (const [key, value] of Object.entries(dump[area] ?? {})) {
            if (key.startsWith('rl:') || SKIPPED_SETTINGS.has(key)) continue

            const record = readLegacyKey(area, key, value)
            if (record) {
                records.push(record)
            } else if (key.startsWith(OVERFLOW_PREFIX) || canonicalizeUrl(key).ok) {
                skipped.push({ key, area, reason: 'not-a-record' })
            } else {
                foreign.add(key)
            }
        }
    }

    return { records, skipped, foreign }
}

/**
 * @param {any} scroll
 * @returns {import('../domain/item.js').ScrollProgress|null}
 */
function mapScroll (scroll) {
    if (!scroll || typeof scroll !== 'object') return null
    const top = Number(scroll.top)
    const bottom = Number(scroll.bottom)
    const height = Number(scroll.height)
    const percent = Number(scroll.percent)
    if (![top, bottom, height].every(Number.isFinite)) return null

    return {
        scrollTop: top,
        scrollHeight: height,
        viewportHeight: Number.isFinite(bottom) ? Math.max(0, bottom - top) : 0,
        ratio: Number.isFinite(percent) ? Math.min(1, Math.max(0, percent / 100)) : 0,
        anchor: null,
        capturedAt: 0,
    }
}

/**
 * @param {any} video
 * @returns {import('../domain/item.js').VideoProgress|null}
 */
function mapVideo (video) {
    if (!video || typeof video !== 'object') return null
    const currentTime = Number(video.currentTime)
    const duration = Number(video.duration)
    if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return null

    return {
        currentTime,
        duration,
        playbackRate: Number.isFinite(Number(video.playbackRate)) ? Number(video.playbackRate) : 1,
        mediaKey: '',
        at: 0,
    }
}

/**
 * Build one record per canonical key. The newest copy wins the metadata; a page
 * found in both areas keeps its progress.
 * @param {LegacyRecord[]} records
 * @param {{now: number, deviceId: string}} options
 * @returns {Promise<Item[]>}
 */
async function buildItems (records, { now, deviceId }) {
    /** @type {Map<string, LegacyRecord[]>} */
    const groups = new Map()
    for (const record of records) {
        const parsed = canonicalizeUrl(record.url)
        if (isCanonicalUrlError(parsed)) continue
        const list = groups.get(parsed.canonicalKey) ?? []
        list.push(record)
        groups.set(parsed.canonicalKey, list)
    }

    /** @type {Item[]} */
    const items = []
    for (const [, list] of [...groups.entries()].sort(([left], [right]) => left < right ? -1 : 1)) {
        list.sort((left, right) => (right.date - left.date) || (left.key < right.key ? -1 : 1))
        const primary = list[0]
        const createdAt = primary.date > 0 ? primary.date : now

        const base = await newItem({ url: primary.url, title: primary.title, now: createdAt, deviceId })
        /** @type {Item} */
        let item = {
            ...base,
            createdAt,
            updatedAt: createdAt,
            statusChangedAt: createdAt,
            syncState: /** @type {'pending'|'local'} */ (primary.area === 'sync' ? 'pending' : 'local'),
        }

        if (primary.kind === 'archive') {
            item = applyStatus(item, STATUS.ARCHIVED, { now: createdAt, deviceId })
            item = { ...item, createdAt, updatedAt: createdAt }
        }

        /** @type {import('../domain/item.js').Progress|null} */
        let progress = null
        for (const record of list) {
            const scroll = mapScroll(record.value.scroll)
            const video = mapVideo(record.value.video)
            if (!scroll && !video) continue
            progress = {
                scroll: scroll ? { ...scroll, capturedAt: record.date || createdAt } : null,
                video: video ? { ...video, at: record.date || createdAt } : null,
                updatedAt: record.date || createdAt,
            }
            break
        }
        if (progress) item = touchProgress(item, progress, { now: createdAt, deviceId })

        items.push(item)
    }

    return items
}

/**
 * @param {number} now
 * @param {string} step
 * @param {any} [detail]
 * @returns {Promise<void>}
 */
async function appendStep (now, step, detail) {
    const local = localArea()
    const stored = await local.get(MIGRATION_LOG_KEY)
    const log = Array.isArray(stored?.[MIGRATION_LOG_KEY]) ? stored[MIGRATION_LOG_KEY] : []
    log.push({ step, at: now, ...(detail ? { detail } : {}) })
    await local.set({ [MIGRATION_LOG_KEY]: log.slice(-STEP_LIMIT) })
}

/**
 * @param {Record<string, any>} patch
 * @returns {Promise<void>}
 */
async function patchState (patch) {
    const local = localArea()
    const stored = await local.get(MIGRATION_STATE_KEY)
    const state = stored?.[MIGRATION_STATE_KEY] ?? {}
    await local.set({ [MIGRATION_STATE_KEY]: { ...state, ...patch, schemaVersion: MIGRATION_SCHEMA_VERSION } })
}

/**
 * Add or refresh one sync job per record, keyed by the jobs already queued.
 * @param {import('./db.js').TxContext} ctx
 * @param {Map<string, any>} jobsById
 * @param {string} id
 * @param {number} now
 * @returns {Promise<void>}
 */
async function enqueue (ctx, jobsById, id, now) {
    const outbox = ctx.store(STORE.OUTBOX)
    const pending = jobsById.get(id)
    if (pending) {
        await outbox.put({ ...pending, kind: 'upsert', attempts: 0, nextAt: now })
        return
    }
    const seq = await outbox.add({ kind: 'upsert', id, attempts: 0, nextAt: now })
    jobsById.set(id, { seq, kind: 'upsert', id, attempts: 0, nextAt: now })
}

/**
 * Migrate the fork's storage into the new database. Safe to call on every
 * start: after a finished run it does nothing.
 * @param {{now?: number, deviceId?: string}} [options]
 * @returns {Promise<{ok: true, report: {alreadyDone?: boolean, migrated: number,
 *            skipped: {key: string, area: string, reason: string}[], backupKey: string|null,
 *            checksum: string|null}}|Failure>}
 */
export async function runMigrations ({ now = Date.now(), deviceId = '' } = {}) {
    try {
        const local = localArea()
        const sync = syncArea()
        const stored = await local.get(MIGRATION_STATE_KEY)
        const state = stored?.[MIGRATION_STATE_KEY]

        if (state?.status === 'done' && state.schemaVersion === MIGRATION_SCHEMA_VERSION) {
            return {
                ok: true,
                report: {
                    alreadyDone: true,
                    migrated: 0,
                    skipped: [],
                    backupKey: state.backupKey ?? null,
                    checksum: state.checksum ?? null,
                },
            }
        }

        /** @type {string} */
        let backupKey = state?.backupKey ?? `legacy-${now}`
        /** @type {Dump|null} */
        let source = null

        if (state?.backupKey) {
            const reused = await withTx([STORE.BACKUP], 'readonly', ctx => ctx.store(STORE.BACKUP).get(backupKey))
            if (reused?.payload?.local && reused?.payload?.sync) source = reused.payload
        }

        if (!source) {
            // Read the old storage before anything of ours is written into it, so
            // the backup and its checksum hold exactly what the fork left behind.
            source = {
                local: /** @type {Record<string, any>} */ (await local.get(null) ?? {}),
                sync: /** @type {Record<string, any>} */ (await sync.get(null) ?? {}),
            }
        }

        await patchState({ status: 'running', startedAt: state?.startedAt ?? now, updatedAt: now })

        if (!state?.backupKey || !source) {
            backupKey = `legacy-${now}`
            await withTx([STORE.BACKUP], 'readwrite', ctx =>
                ctx.store(STORE.BACKUP).put({ key: backupKey, payload: source, createdAt: now }))
        }

        await appendStep(now, 'start', { resumed: Boolean(state?.backupKey) })

        await patchState({ backupKey, updatedAt: now })
        await appendStep(now, 'backup-written', { backupKey })

        const expected = await checksumOf(source)
        const restored = await withTx([STORE.BACKUP], 'readonly', ctx => ctx.store(STORE.BACKUP).get(backupKey))
        const actual = await checksumOf(restored?.payload ?? { local: {}, sync: {} })
        if (expected !== actual) {
            throw new Error('The raw backup does not match what was read from the old storage')
        }
        await appendStep(now, 'backup-verified')

        const { records, skipped } = collectRecords(source)
        const items = await buildItems(records, { now, deviceId })

        await withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
            const jobs = await ctx.store(STORE.OUTBOX).getAll()
            const byId = new Map(jobs.map(job => [job.id, job]))
            for (const item of items) {
                // A resumed run may reuse a backup taken before the user edited
                // a record. Merging keeps the newer local copy instead of
                // writing the stale dump over it.
                const existing = await ctx.store(STORE.ITEMS).get(item.id)
                await ctx.store(STORE.ITEMS).put(existing ? mergeItem(existing, item) : item)
                await enqueue(ctx, byId, item.id, now)
            }
        })
        await appendStep(now, 'records-written', { count: items.length })

        const verified = await withTx([STORE.ITEMS], 'readonly', async ctx => {
            const store = ctx.store(STORE.ITEMS)
            for (const item of items) {
                const storedItem = await store.get(item.id)
                if (!storedItem || storedItem.canonicalKey !== item.canonicalKey) return false
            }
            return true
        })
        if (!verified) throw new Error('The migrated records did not survive the verification')
        await appendStep(now, 'records-verified', { count: items.length })

        const localKeys = records.filter(record => record.area === 'local').map(record => record.key)
        const syncKeys = records.filter(record => record.area === 'sync').map(record => record.key)
        if (syncKeys.length > 0) await sync.remove(syncKeys)
        if (localKeys.length > 0) await local.remove(localKeys)
        await appendStep(now, 'sources-removed', { local: localKeys.length, sync: syncKeys.length })

        await patchState({
            status: 'done',
            updatedAt: now,
            finishedAt: now,
            checksum: expected,
            count: items.length,
            skipped: skipped.length,
            backupKey,
        })
        await appendStep(now, 'done')

        return {
            ok: true,
            report: {
                alreadyDone: false,
                migrated: items.length,
                skipped,
                backupKey,
                checksum: expected,
            },
        }
    } catch (error) {
        const failure = toMigrationFailure(error)
        try {
            await patchState({ status: 'failed', updatedAt: now, error: failure.message })
            await appendStep(now, 'failed', { code: failure.code })
        } catch {
            // The journal itself is unavailable; the source data is untouched.
        }
        return failure
    }
}
