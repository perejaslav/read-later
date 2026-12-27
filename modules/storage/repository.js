// @ts-check

/**
 * Every operation on records goes through this module. Each one is a single
 * IndexedDB transaction: the record, its outbox job, the undo snapshot and the
 * deletion marker are committed or rolled back together.
 *
 * All functions resolve to a result object. Success carries `ok: true` and the
 * data; failure is `{ok: false, code, message}` and never an empty list, so the
 * interface can show an error instead of someone's vanished records.
 */

import {
    DEFAULT_TRASH_DAYS,
    DAY_MS,
    GROUPS,
    STATUS,
    UNDO_TTL_MS,
    applyStatus,
    bumpGroup,
    changeFolder,
    compareFolder,
    folderNameTooLong,
    itemFolder,
    compareVersion,
    isTrashExpired,
    newItem,
    normalizeFolder,
    touchProgress,
    undoEntryFor,
} from '../domain/item.js'
import { countFolders, countItems, filterItems, sortItems } from '../domain/query.js'
import { STORE, isStorageFailure, toStorageFailure, withTx } from './db.js'

/** How many undo snapshots the stack keeps; older ones are evicted. */
export const UNDO_LIMIT = 10

/** How long a deletion marker is kept locally. */
export const TOMBSTONE_DAYS = 90

/**
 * @typedef {import('../domain/item.js').Item} Item
 * @typedef {import('../domain/item.js').Status} Status
 * @typedef {import('../domain/item.js').Version} Version
 * @typedef {import('../domain/item.js').UndoEntry} UndoEntry
 * @typedef {{ok: false, code: string, message: string}} Failure
 * @typedef {{now?: number, deviceId?: string}} ClockOptions
 */

/**
 * @param {string} code
 * @param {string} message
 * @returns {Failure}
 */
export function failure (code, message) {
    return { ok: false, code, message }
}

/**
 * @param {unknown} value
 * @returns {value is Failure}
 */
export function isFailure (value) {
    if (!value || typeof value !== 'object') return false
    const candidate = /** @type {any} */ (value)
    return candidate.ok === false && typeof candidate.code === 'string'
}

/**
 * @param {unknown} error
 * @returns {Failure}
 */
function toFailure (error) {
    if (isFailure(error)) return error
    return toStorageFailure(error)
}

/**
 * Run a database call and turn everything it throws into a failure result.
 * @template T
 * @param {() => Promise<T>} body
 * @returns {Promise<T|Failure>}
 */
async function attempt (body) {
    try {
        return await body()
    } catch (error) {
        return toFailure(error)
    }
}

/**
 * @param {Status} status
 * @returns {boolean}
 */
function isStatus (status) {
    return status === STATUS.INBOX || status === STATUS.ARCHIVED || status === STATUS.TRASHED
}

/**
 * The newest group version of a record; a deletion marker carries it so a
 * remote copy can tell whether the marker is stale.
 * @param {Item} item
 * @returns {Version}
 */
function topVersion (item) {
    return [item.versions.status, item.versions.metadata, item.versions.progress]
        .reduce((top, version) => compareVersion(version, top) > 0 ? version : top)
}

/**
 * Drop expired snapshots and keep the stack at `UNDO_LIMIT` entries.
 * @param {import('./db.js').TxContext} ctx
 * @param {number} now
 */
async function trimUndo (ctx, now) {
    const undo = ctx.store(STORE.UNDO)
    const all = await undo.getAll()
    /** @type {any[]} */
    const alive = []
    for (const entry of all) {
        if (entry.consumed || (typeof entry.expiresAt === 'number' && entry.expiresAt <= now)) {
            await undo.delete(entry.key)
        } else {
            alive.push(entry)
        }
    }
    while (alive.length > UNDO_LIMIT) {
        const oldest = alive.shift()
        await undo.delete(oldest.key)
    }
}

/**
 * Queue one sync job per record: a newer intent replaces the pending one
 * instead of piling up.
 * @param {import('./db.js').TxContext} ctx
 * @param {{kind: 'upsert'|'delete'|'demote', id: string, now: number}} job
 */
async function enqueue (ctx, { kind, id, now }) {
    const outbox = ctx.store(STORE.OUTBOX)
    const jobs = await outbox.getAll()
    const pending = jobs.find(existing => existing.id === id)
    if (pending) {
        await outbox.put({ ...pending, kind, attempts: 0, nextAt: now })
    } else {
        await outbox.add({ kind, id, attempts: 0, nextAt: now })
    }
}

/**
 * @param {unknown} raw
 * @returns {import('../domain/item.js').Progress|null}
 */
function normalizeProgress (raw) {
    if (!raw || typeof raw !== 'object') return null
    const progress = /** @type {any} */ (raw)
    if (!progress.scroll && !progress.video) return null
    return {
        scroll: progress.scroll ?? null,
        video: progress.video ?? null,
        updatedAt: Number.isFinite(progress.updatedAt) ? progress.updatedAt : Date.now(),
    }
}

/**
 * Merge a repeated save into the stored record: metadata refreshes, progress
 * stays, a record from the archive or the trash returns to the inbox.
 * @param {Item} existing
 * @param {Item} fresh
 * @param {{now: number, deviceId: string, title?: string, progress: any, tombstone?: any}} options
 * @returns {Item}
 */
function mergeSave (existing, fresh, { now, deviceId, title, progress, tombstone }) {
    let item = existing
    const nextTitle = typeof title === 'string' ? title.trim() : ''
    // A title the reader typed outlives the one the page reports.
    if (nextTitle && nextTitle !== item.title && !item.titleEdited) {
        item = bumpGroup({ ...item, title: nextTitle }, GROUPS.METADATA, { now, deviceId })
    }
    if (item.status !== STATUS.INBOX) {
        item = applyStatus(item, STATUS.INBOX, { now, deviceId })
        item = { ...item, deletedAt: null }
    }
    if (progress) {
        item = touchProgress(item, progress, { now, deviceId })
    }
    if (tombstone && tombstone.generation >= item.generation) {
        item = { ...item, generation: tombstone.generation + 1 }
    }
    return item
}

/**
 * @param {{url: string, title?: string, words?: number, progress?: any, now?: number, deviceId?: string}} input
 * @param {{withProgress: boolean}} options
 * @returns {Promise<{ok: true, item: Item, created: boolean, undo?: StoredUndoEntry}|Failure>}
 */
async function saveRecord (input, { withProgress }) {
    const now = input.now ?? Date.now()
    const deviceId = input.deviceId ?? ''

    /** @type {Item} */
    let fresh
    try {
        fresh = await newItem({ url: input.url, title: input.title, now, deviceId })
    } catch (error) {
        const code = /** @type {any} */ (error)?.code
        const message = /** @type {any} */ (error)?.message
        return failure(typeof code === 'string' ? code : 'invalid', message || 'This page cannot be saved')
    }

    const progress = withProgress ? normalizeProgress(input.progress) : null

    return attempt(() => withTx([STORE.ITEMS, STORE.OUTBOX, STORE.TOMBSTONES, STORE.UNDO], 'readwrite', async ctx => {
        const items = ctx.store(STORE.ITEMS)
        const tombstones = ctx.store(STORE.TOMBSTONES)

        const existing = await items.index('canonicalKey').get(fresh.canonicalKey)
        const tombstone = await tombstones.get(fresh.id)

        /** @type {StoredUndoEntry|undefined} */
        let undo
        let item
        let created = false
        if (existing) {
            if (existing.status !== STATUS.INBOX) {
                const entry = undoEntryFor(existing, { now, ttlMs: UNDO_TTL_MS })
                const key = await ctx.store(STORE.UNDO).add(entry)
                undo = { ...entry, key }
            }
            item = mergeSave(existing, fresh, { now, deviceId, title: input.title, progress, tombstone })
        } else {
            item = fresh
            if (tombstone && tombstone.generation >= item.generation) {
                item = { ...item, generation: tombstone.generation + 1 }
            }
            if (progress) item = touchProgress(item, progress, { now, deviceId })
            created = true
        }

        if (undo) await trimUndo(ctx, now)
        if (Number.isInteger(input.words) && input.words > 0) item = { ...item, words: input.words }
        await items.put(item)
        await enqueue(ctx, { kind: 'upsert', id: item.id, now })
        return undo
            ? { ok: /** @type {const} */ (true), item, created, undo }
            : { ok: /** @type {const} */ (true), item, created }
    }))
}

/**
 * Save the page the user is reading, with the position they reached.
 * @param {{url: string, title?: string, words?: number, progress?: any, now?: number, deviceId?: string}} input
 * @returns {Promise<{ok: true, item: Item, created: boolean, undo?: StoredUndoEntry}|Failure>}
 */
export async function savePage (input) {
    return saveRecord(input, { withProgress: true })
}

/**
 * Save a link without opening it: the site is never fetched and no progress is
 * recorded.
 * @param {{url: string, title?: string, now?: number, deviceId?: string}} input
 * @returns {Promise<{ok: true, item: Item, created: boolean, undo?: StoredUndoEntry}|Failure>}
 */
export async function saveLink (input) {
    return saveRecord(input, { withProgress: false })
}

/**
 * @param {string} id
 * @returns {Promise<{ok: true, item: Item|null}|Failure>}
 */
export async function getItem (id) {
    return attempt(() => withTx([STORE.ITEMS], 'readonly', async ctx => {
        const item = await ctx.store(STORE.ITEMS).get(id)
        return { ok: /** @type {const} */ (true), item: item ?? null }
    }))
}

/**
 * @typedef {import('../domain/query.js').Query & {offset?: number, limit?: number, now?: number,
 *            sort?: import('../domain/query.js').SortField,
 *            dir?: import('../domain/query.js').SortDirection,
 *            locale?: string}} ListQuery
 * @typedef {import('../domain/item.js').UndoEntry & {key?: number}} StoredUndoEntry
 */

/**
 * Read the records the UI asks for. The database is read whole and filtered in
 * memory: one list of at most 10 000 records, no index cross-product.
 * @param {ListQuery} [query]
 * @returns {Promise<{ok: true, items: Item[], total: number, counts: {inbox: number, archived: number, trashed: number}}|Failure>}
 */
export async function listItems (query = {}) {
    const now = query.now ?? Date.now()
    return attempt(() => withTx([STORE.ITEMS], 'readonly', async ctx => {
        const all = await ctx.store(STORE.ITEMS).getAll()
        const filtered = sortItems(filterItems(all, { ...query, now }), query.sort, query.dir, query.locale)
        const offset = Number.isInteger(query.offset) && query.offset > 0 ? query.offset : 0
        const items = Number.isInteger(query.limit) && query.limit >= 0
            ? filtered.slice(offset, offset + query.limit)
            : filtered.slice(offset)

        return {
            ok: /** @type {const} */ (true),
            items,
            total: filtered.length,
            counts: countItems(all),
        }
    }))
}

/**
 * Folder names of one section, derived from the records. There is no folder
 * registry: a name exists while at least one record carries it.
 * @param {'all'|'inbox'|'archived'|'trashed'} [section]
 * @param {{locale?: string}} [options]
 * @returns {Promise<{ok: true, folders: Array<{name: string, count: number}>, unfiled: number}|Failure>}
 */
export async function listFolders (section = 'all', { locale = '' } = {}) {
    const known = section === 'inbox' || section === 'archived' || section === 'trashed' ? section : 'all'
    return attempt(() => withTx([STORE.ITEMS], 'readonly', async ctx => {
        const all = await ctx.store(STORE.ITEMS).getAll()
        return { ok: /** @type {const} */ (true), ...countFolders(all, { section: known, locale }) }
    }))
}

/**
 * Move a record between inbox, archive and trash. Trashing leaves an undo
 * snapshot in the same transaction.
 * @param {string} id
 * @param {Status} status
 * @param {ClockOptions} [options]
 * @returns {Promise<{ok: true, item: Item, undo?: StoredUndoEntry}|Failure>}
 */
export async function setStatus (id, status, { now = Date.now(), deviceId = '' } = {}) {
    if (!isStatus(status)) return failure('invalid', `Unknown status: ${String(status)}`)

    return attempt(() => withTx([STORE.ITEMS, STORE.OUTBOX, STORE.UNDO], 'readwrite', async ctx => {
        const items = ctx.store(STORE.ITEMS)
        const item = await items.get(id)
        if (!item) return failure('not-found', `No record ${id}`)

        if (item.status === status) {
            return { ok: /** @type {const} */ (true), item }
        }

        /** @type {StoredUndoEntry|undefined} */
        let undo
        if (status === STATUS.TRASHED) {
            const entry = undoEntryFor(item, { now, ttlMs: UNDO_TTL_MS })
            const key = await ctx.store(STORE.UNDO).add(entry)
            undo = { ...entry, key }
            await trimUndo(ctx, now)
        }

        const next = applyStatus(item, status, { now, deviceId })
        await items.put(next)
        await enqueue(ctx, { kind: 'upsert', id, now })
        return { ok: /** @type {const} */ (true), item: next, undo }
    }))
}

/**
 * @param {object} patch
 * @returns {Record<string, unknown>}
 */
function cleanPatch (patch) {
    /** @type {Record<string, unknown>} */
    const clean = {}
    const raw = /** @type {any} */ (patch ?? {})

    if (raw.title !== undefined) {
        if (typeof raw.title !== 'string') throw new TypeError('title must be a string')
        const title = [...raw.title.trim()].slice(0, 500).join('')
        if (title) Object.assign(clean, { title, titleEdited: true })
    }

    if (raw.folder !== undefined) {
        if (typeof raw.folder !== 'string') throw new TypeError('folder must be a string')
        if (folderNameTooLong(raw.folder)) throw new TypeError('Folder name exceeds 64 Unicode characters')
        clean.folder = normalizeFolder(raw.folder)
    }

    for (const key of ['pinned', 'localOnly']) {
        if (raw[key] === undefined) continue
        if (typeof raw[key] !== 'boolean') throw new TypeError(`${key} must be a boolean`)
        clean[key] = raw[key]
    }

    return clean
}

/**
 * Rename a folder in every section. A name already in use merges the two; an
 * empty one leaves the records without a folder.
 * @param {string} from
 * @param {string} to
 * @param {ClockOptions} [options]
 * @returns {Promise<{ok: true, moved: number}|Failure>}
 */
export async function renameFolder (from, to, { now = Date.now(), deviceId = '' } = {}) {
    if (!from || folderNameTooLong(to)) return failure('invalid', 'Invalid folder name')

    return attempt(() => withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
        const items = ctx.store(STORE.ITEMS)
        let moved = 0
        for (const item of await items.getAll()) {
            if (itemFolder(item) !== from) continue
            const next = changeFolder(item, to, { now, deviceId })
            await items.put(next.localOnly ? next : { ...next, syncState: 'pending', syncReason: null })
            await enqueue(ctx, { kind: 'upsert', id: item.id, now })
            moved += 1
        }
        return { ok: /** @type {const} */ (true), moved }
    }))
}

/**
 * Change the editable fields of a record. Turning `localOnly` on demotes the
 * record from Chrome Sync instead of deleting the cloud copy.
 * @param {string} id
 * @param {{title?: string, folder?: string, pinned?: boolean, localOnly?: boolean}} patch
 * @param {ClockOptions} [options]
 * @returns {Promise<{ok: true, item: Item}|Failure>}
 */
export async function updateItem (id, patch, { now = Date.now(), deviceId = '' } = {}) {
    /** @type {Record<string, unknown>} */
    let clean
    try {
        clean = cleanPatch(patch)
    } catch (error) {
        return failure('invalid', /** @type {any} */ (error).message)
    }

    return attempt(() => withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
        const items = ctx.store(STORE.ITEMS)
        const item = await items.get(id)
        if (!item) return failure('not-found', `No record ${id}`)

        const { folder, ...metadata } = clean
        let next = Object.keys(metadata).length > 0
            ? bumpGroup({ ...item, ...metadata }, GROUPS.METADATA, { now, deviceId }) : item
        if (typeof folder === 'string') next = changeFolder(next, folder, { now, deviceId })
        if (clean.localOnly === true) {
            next = { ...next, syncState: 'local', syncReason: null }
        } else if (!next.localOnly) {
            next = { ...next, syncState: 'pending', syncReason: null }
        }

        await items.put(next)
        const kind = clean.localOnly === true ? 'demote' : 'upsert'
        await enqueue(ctx, { kind, id, now })
        return { ok: /** @type {const} */ (true), item: next }
    }))
}

/**
 * Delete the given records inside an open transaction, each with an undo
 * snapshot and a deletion marker. Returns how many existed.
 * @param {import('./db.js').TxContext} ctx
 * @param {string[]} ids
 * @param {number} now
 * @returns {Promise<number>}
 */
async function deleteRecords (ctx, ids, now) {
    const items = ctx.store(STORE.ITEMS)
    const tombstones = ctx.store(STORE.TOMBSTONES)
    const undo = ctx.store(STORE.UNDO)

    let deleted = 0
    for (const id of ids) {
        const item = await items.get(id)
        if (!item) continue

        await undo.add(undoEntryFor(item, { now, ttlMs: UNDO_TTL_MS }))
        await tombstones.put({
            id,
            generation: item.generation + 1,
            version: topVersion(item),
            deletedAt: now,
            syncState: 'pending',
        })
        await items.delete(id)
        await enqueue(ctx, { kind: 'delete', id, now })
        deleted += 1
    }

    await trimUndo(ctx, now)
    return deleted
}

/**
 * Delete records for good: the marker remembers the deletion with the next
 * generation, so a later save of the same page is a new record.
 * @param {string[]} ids
 * @param {ClockOptions} [options]
 * @returns {Promise<{ok: true, deleted: number}|Failure>}
 */
export async function deleteForever (ids, { now = Date.now() } = {}) {
    const unique = [...new Set((ids ?? []).filter(id => typeof id === 'string' && id !== ''))]
    if (unique.length === 0) return { ok: true, deleted: 0 }

    return attempt(() => withTx(
        [STORE.ITEMS, STORE.OUTBOX, STORE.UNDO, STORE.TOMBSTONES],
        'readwrite',
        async ctx => {
            const deleted = await deleteRecords(ctx, unique, now)
            return { ok: /** @type {const} */ (true), deleted }
        }
    ))
}

/**
 * Delete everything in the trash, regardless of age. The user asks for this
 * from the archive; the daily sweep still goes through `purgeExpired`.
 * @param {{now?: number}} [options]
 * @returns {Promise<{ok: true, deleted: number}|Failure>}
 */
export async function emptyTrash ({ now = Date.now() } = {}) {
    return attempt(() => withTx(
        [STORE.ITEMS, STORE.OUTBOX, STORE.UNDO, STORE.TOMBSTONES],
        'readwrite',
        async ctx => {
            const trashed = await ctx.store(STORE.ITEMS).index('status').getAll(STATUS.TRASHED)
            const deleted = await deleteRecords(ctx, trashed.map(item => item.id), now)
            return { ok: /** @type {const} */ (true), deleted }
        }
    ))
}

/**
 * Drop the records the trash has held longer than `trashDays` and the markers
 * older than 90 days. The alarm calls this; it is not undoable.
 * @param {{now?: number, trashDays?: number}} [options]
 * @returns {Promise<{ok: true, deleted: number, tombstones: number}|Failure>}
 */
export async function purgeExpired ({ now = Date.now(), trashDays = DEFAULT_TRASH_DAYS } = {}) {
    return attempt(() => withTx([STORE.ITEMS, STORE.OUTBOX, STORE.TOMBSTONES], 'readwrite', async ctx => {
        const items = ctx.store(STORE.ITEMS)
        const tombstones = ctx.store(STORE.TOMBSTONES)

        let deleted = 0
        const trashed = await items.index('status').getAll(STATUS.TRASHED)
        for (const item of trashed) {
            if (!isTrashExpired(item, { now, trashDays })) continue
            await tombstones.put({
                id: item.id,
                generation: item.generation + 1,
                version: topVersion(item),
                deletedAt: now,
                syncState: 'pending',
            })
            await items.delete(item.id)
            await enqueue(ctx, { kind: 'delete', id: item.id, now })
            deleted += 1
        }

        let removed = 0
        const markers = await tombstones.getAll()
        for (const marker of markers) {
            if (now - marker.deletedAt < TOMBSTONE_DAYS * DAY_MS) continue
            await tombstones.delete(marker.id)
            removed += 1
        }

        return { ok: /** @type {const} */ (true), deleted, tombstones: removed }
    }))
}

/**
 * Undo the last destructive step: a move to the trash, a permanent deletion or
 * a whole-base replacement. The snapshot is read from the database, so this
 * works after the worker restarted. A record that changed after the snapshot is
 * not touched and the answer is `reason: 'stale'`.
 * @param {{now?: number, deviceId?: string}} [options]
 * @returns {Promise<{ok: true, undone: boolean, item?: Item, reason?: string}|Failure>}
 */
export async function undoLast ({ now = Date.now(), deviceId = '' } = {}) {
    return attempt(() => withTx(
        [STORE.ITEMS, STORE.OUTBOX, STORE.UNDO, STORE.TOMBSTONES],
        'readwrite',
        async ctx => {
            const undo = ctx.store(STORE.UNDO)
            const items = ctx.store(STORE.ITEMS)
            const tombstones = ctx.store(STORE.TOMBSTONES)

            const entries = await undo.getAll()
            const usable = entries.filter(entry => !entry.consumed && entry.expiresAt > now)
            const entry = usable[usable.length - 1]

            for (const stale of entries) {
                if (stale.consumed || stale.expiresAt <= now) await undo.delete(stale.key)
            }

            if (!entry) {
                const expired = entries.some(item => !item.consumed && item.expiresAt <= now)
                return { ok: /** @type {const} */ (true), undone: false, reason: expired ? 'expired' : 'empty' }
            }

            await undo.put({ ...entry, consumed: true })

            if (entry.kind === 'replace-all') {
                return restoreSnapshot(ctx, entry, { now })
            }

            /** @type {Item} */
            const before = entry.before
            const current = await items.get(entry.id)
            const marker = await tombstones.get(entry.id)

            if (current) {
                if (current.versions.status.c - before.versions.status.c > 1) {
                    return { ok: /** @type {const} */ (true), undone: false, reason: 'stale' }
                }
            } else if (marker && marker.deletedAt > entry.at) {
                return { ok: /** @type {const} */ (true), undone: false, reason: 'stale' }
            }

            let restored
            if (current) {
                restored = applyStatus(current, before.status, { now, deviceId })
            } else {
                const generation = marker && marker.generation >= before.generation
                    ? marker.generation + 1
                    : before.generation
                restored = { ...applyStatus(before, before.status, { now, deviceId }), generation }
                await tombstones.delete(entry.id)
            }

            await items.put(restored)
            await enqueue(ctx, { kind: 'upsert', id: restored.id, now })
            return { ok: /** @type {const} */ (true), undone: true, item: restored }
        }
    ))
}

/**
 * @param {Item} left
 * @param {Item} right
 * @returns {boolean}
 */
function sameVersions (left, right) {
    return compareVersion(left.versions.status, right.versions.status) === 0 &&
        compareVersion(left.versions.metadata, right.versions.metadata) === 0 &&
        compareVersion(left.versions.progress, right.versions.progress) === 0 && compareFolder(left, right) === 0
}

/**
 * Put the base that `replaceAll` replaced back, drop what the replacement
 * added, and clear the markers of the returned records. Any record edited since
 * the replacement makes the whole step stale, because a partial restore would
 * silently lose that edit.
 * @param {import('./db.js').TxContext} ctx
 * @param {any} entry
 * @param {{now: number}} options
 * @returns {Promise<{ok: true, undone: boolean, reason?: string}|Failure>}
 */
async function restoreSnapshot (ctx, entry, { now }) {
    const items = ctx.store(STORE.ITEMS)
    const tombstones = ctx.store(STORE.TOMBSTONES)

    /** @type {Item[]} */
    const beforeList = Array.isArray(entry.before) ? entry.before : []
    const beforeById = new Map(beforeList.map(item => [item.id, item]))
    const current = await items.getAll()
    const currentById = new Map(current.map(item => [item.id, item]))

    for (const snapshot of beforeList) {
        const live = currentById.get(snapshot.id)
        if (live && !sameVersions(live, snapshot)) {
            return { ok: /** @type {const} */ (true), undone: false, reason: 'stale' }
        }
        if (!live) {
            const marker = await tombstones.get(snapshot.id)
            if (marker && marker.deletedAt > entry.at) {
                return { ok: /** @type {const} */ (true), undone: false, reason: 'stale' }
            }
        }
    }

    for (const live of current) {
        if (beforeById.has(live.id)) continue
        await tombstones.put({
            id: live.id,
            generation: live.generation + 1,
            version: topVersion(live),
            deletedAt: now,
            syncState: 'pending',
        })
        await items.delete(live.id)
        await enqueue(ctx, { kind: 'delete', id: live.id, now })
    }

    for (const snapshot of beforeList) {
        await items.put(snapshot)
        await tombstones.delete(snapshot.id)
        await enqueue(ctx, { kind: 'upsert', id: snapshot.id, now })
    }

    return { ok: /** @type {const} */ (true), undone: true }
}

/**
 * Replace the whole base with records built elsewhere (an import). The previous
 * base is kept as one undo snapshot in the same transaction, and confirmation is
 * required because the sync copies of the removed records are dropped too.
 * @param {Item[]} nextItems
 * @param {{confirm?: boolean, now?: number, deviceId?: string}} [options]
 * @returns {Promise<{ok: true, replaced: number, removed: number}|Failure>}
 */
export async function replaceAll (nextItems, { confirm = false, now = Date.now() } = {}) {
    if (confirm !== true) {
        return failure('confirm-required', 'Replacing every record needs confirmation')
    }
    if (!Array.isArray(nextItems)) return failure('invalid', 'Records must be an array')

    const next = []
    const seen = new Set()
    for (const entry of nextItems) {
        const item = /** @type {any} */ (entry)
        if (!item || typeof item !== 'object' ||
            typeof item.id !== 'string' || item.id === '' ||
            typeof item.canonicalKey !== 'string' ||
            !isStatus(item.status)) {
            return failure('invalid', 'Every record needs an id, a canonical key and a known status')
        }
        if (seen.has(item.id)) continue
        seen.add(item.id)
        next.push(/** @type {Item} */ (item))
    }

    return attempt(() => withTx(
        [STORE.ITEMS, STORE.OUTBOX, STORE.UNDO, STORE.TOMBSTONES],
        'readwrite',
        async ctx => {
            const items = ctx.store(STORE.ITEMS)
            const tombstones = ctx.store(STORE.TOMBSTONES)

            const existing = await items.getAll()
            if (existing.length > 0) {
                await ctx.store(STORE.UNDO).add({
                    id: '*',
                    kind: 'replace-all',
                    before: existing,
                    at: now,
                    expiresAt: now + UNDO_TTL_MS,
                    consumed: false,
                })
                await trimUndo(ctx, now)
            }

            const keep = new Set(next.map(item => item.id))
            let removed = 0
            for (const old of existing) {
                if (keep.has(old.id)) continue
                await tombstones.put({
                    id: old.id,
                    generation: old.generation + 1,
                    version: topVersion(old),
                    deletedAt: now,
                    syncState: 'pending',
                })
                await items.delete(old.id)
                await enqueue(ctx, { kind: 'delete', id: old.id, now })
                removed += 1
            }

            for (const item of next) {
                await items.put(item)
                await tombstones.delete(item.id)
                await enqueue(ctx, { kind: 'upsert', id: item.id, now })
            }

            return { ok: /** @type {const} */ (true), replaced: next.length, removed }
        }
    ))
}

/**
 * Counts for the badge and the settings page.
 * @returns {Promise<{ok: true, counts: {inbox: number, archived: number, trashed: number},
 *                     total: number, local: number}|Failure>}
 */
export async function stats () {
    return attempt(() => withTx([STORE.ITEMS], 'readonly', async ctx => {
        const all = await ctx.store(STORE.ITEMS).getAll()
        return {
            ok: /** @type {const} */ (true),
            counts: countItems(all),
            total: all.length,
            local: all.filter(item => item.localOnly || item.syncState !== 'synced').length,
        }
    }))
}

export { isStorageFailure }
