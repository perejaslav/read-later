// @ts-check

import { STATUS, compareFolder, compareVersion, mergedFolder, normalizeFolder } from './item.js'
import { canonicalizeUrl, isCanonicalUrlError } from './url.js'

/**
 * Everything that reads a JSON export, validates it and merges it into the
 * current base. The module is pure: it never touches IndexedDB, never runs a
 * value from the file and never trusts the file's ids over its own checks.
 *
 * The report is the only thing the interface shows: how many records were
 * accepted, skipped as deleted, already present, or rejected with a place.
 */

export const EXPORT_SCHEMA_VERSION = 2

/** A larger file is refused before it is parsed. */
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024

/** How many records one file may carry. */
export const MAX_ITEMS = 20000

/** Field limits; a record that breaks one is reported rather than written. */
export const LIMITS = Object.freeze({
    title: 500,
    url: 4096,
    canonicalKey: 4096,
    folder: 64,
    text: 2000,
})

/** @typedef {import('./item.js').Item} Item */
/** @typedef {import('./item.js').Version} Version */
/** @typedef {{index: number, field: string, code: string}} ValidationError */
/** @typedef {{index: number, id?: string, url?: string, reason: string}} SkipDetail */
/** @typedef {{accepted: number, skipped: number, duplicates: number, errors: number,
 *            items: Item[], details: {skipped: SkipDetail[],
 *            duplicates: Array<{index: number, id?: string}>, errors: ValidationError[]}}} ImportReport */
/** @typedef {{id: string, generation: number, version?: Version, deletedAt?: number}} Tombstone */

const STATUSES = [STATUS.INBOX, STATUS.ARCHIVED, STATUS.TRASHED]
const ID_PATTERN = /^[a-f0-9]{64}$/i

/**
 * @param {string} code
 * @param {string} message
 * @param {number} [index]
 * @param {Record<string, string|number>} [params] values for the localized line
 * @returns {{ok: false, code: string, message: string, index?: number,
 *            params?: Record<string, string|number>}}
 */
function failure (code, message, index, params) {
    /** @type {{ok: false, code: string, message: string, index?: number,
     *         params?: Record<string, string|number>}} */
    const result = { ok: false, code, message }
    if (index !== undefined) result.index = index
    if (params !== undefined) result.params = params
    return result
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isObject (value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @param {unknown} value
 * @param {number} limit
 * @returns {boolean}
 */
function tooLong (value, limit) {
    return typeof value === 'string' && value.length > limit
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function finite (value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * @param {unknown} raw
 * @param {Version} fallback
 * @returns {Version}
 */
function version (raw, fallback) {
    if (!isObject(raw)) return fallback
    return {
        c: typeof raw.c === 'number' && Number.isFinite(raw.c) ? raw.c : fallback.c,
        d: typeof raw.d === 'string' ? raw.d : fallback.d,
    }
}

/**
 * @param {unknown} raw
 * @returns {import('./item.js').Progress}
 */
function progress (raw) {
    if (!isObject(raw)) return { scroll: null, video: null, updatedAt: 0 }

    const scroll = isObject(raw.scroll)
        ? {
            scrollTop: finite(raw.scroll.scrollTop),
            scrollHeight: finite(raw.scroll.scrollHeight),
            viewportHeight: finite(raw.scroll.viewportHeight),
            ratio: Math.min(1, Math.max(0, finite(raw.scroll.ratio))),
            anchor: isObject(raw.scroll.anchor)
                ? {
                    selector: typeof raw.scroll.anchor.selector === 'string' ? raw.scroll.anchor.selector.slice(0, LIMITS.text) : null,
                    id: typeof raw.scroll.anchor.id === 'string' ? raw.scroll.anchor.id.slice(0, LIMITS.text) : null,
                    textPrefix: typeof raw.scroll.anchor.textPrefix === 'string'
                        ? raw.scroll.anchor.textPrefix.slice(0, LIMITS.text)
                        : '',
                    offset: finite(raw.scroll.anchor.offset),
                }
                : null,
            capturedAt: finite(raw.scroll.capturedAt),
        }
        : null

    const video = isObject(raw.video) && finite(raw.video.duration) > 0
        ? {
            currentTime: Math.max(0, finite(raw.video.currentTime)),
            duration: finite(raw.video.duration),
            playbackRate: finite(raw.video.playbackRate) || 1,
            mediaKey: typeof raw.video.mediaKey === 'string' ? raw.video.mediaKey.slice(0, LIMITS.text) : '',
            at: finite(raw.video.at),
        }
        : null

    return {
        scroll: scroll && (scroll.scrollHeight > 0 || scroll.ratio > 0) ? scroll : null,
        video,
        updatedAt: finite(raw.updatedAt),
    }
}

/**
 * Copy a record down to the fields an export carries. Both `buildExport` and
 * `validateExport` go through here, so a roundtrip compares equal by design.
 * @param {Item} item
 * @returns {Item}
 */
export function exportableItem (item) {
    const versions = isObject(item.versions) ? item.versions : {}
    return {
        id: String(item.id ?? ''),
        url: String(item.url ?? ''),
        canonicalKey: String(item.canonicalKey ?? ''),
        title: String(item.title ?? ''),
        domain: String(item.domain ?? ''),
        createdAt: finite(item.createdAt),
        updatedAt: finite(item.updatedAt),
        lastOpenedAt: finite(item.lastOpenedAt),
        status: /** @type {import('./item.js').Status} */ (item.status ?? STATUS.INBOX),
        statusChangedAt: finite(item.statusChangedAt),
        pinned: item.pinned === true,
        ...(item.titleEdited === true ? { titleEdited: true } : {}),
        ...(finite(item.words) > 0 ? { words: Math.round(finite(item.words)) } : {}),
        // Omitted when the source has no folder at all: an old v1 file must not
        // turn "unknown" into "no folder" during a merge.
        ...(typeof item.folder === 'string' ? { folder: normalizeFolder(item.folder) } : {}),
        ...(typeof item.folder === 'string' && item.folderVersion ? { folderVersion: version(item.folderVersion, version(versions.metadata, { c: 1, d: '' })) } : {}),
        progress: progress(item.progress),
        versions: {
            status: version(versions.status, { c: 1, d: '' }),
            metadata: version(versions.metadata, { c: 1, d: '' }),
            progress: version(versions.progress, { c: 1, d: '' }),
        },
        syncState: item.localOnly === true ? 'local' : 'pending',
        syncReason: null,
        localOnly: item.localOnly === true,
        generation: Math.max(1, finite(item.generation) || 1),
        deletedAt: item.status === STATUS.TRASHED ? finite(item.deletedAt) : null,
    }
}

/**
 * The JSON document the user downloads. `settings` is optional and copied as
 * given; the record fields are the same ones `validateExport` accepts.
 * @param {Item[]} items
 * @param {Record<string, any>} [settings]
 * @returns {{schemaVersion: number, exportedAt: number, items: Item[], settings?: Record<string, any>}}
 */
export function buildExport (items, settings) {
    const doc = {
        schemaVersion: EXPORT_SCHEMA_VERSION,
        exportedAt: Date.now(),
        items: Array.isArray(items) ? items.map(item => withoutSyncFields(exportableItem(item))) : [],
    }
    if (isObject(settings)) doc.settings = settings
    return doc
}

/**
 * One record without the fields that describe this device's sync state. The
 * export carries user data only.
 * @param {Item} item
 * @returns {Item}
 */
function withoutSyncFields (item) {
    const copy = /** @type {any} */ ({ ...item })
    delete copy.syncState
    delete copy.syncReason
    return /** @type {Item} */ (copy)
}

/**
 * @param {unknown} raw
 * @param {number} index
 * @param {ValidationError[]} errors
 * @returns {Item|null}
 */
function readItem (raw, index, errors) {
    if (!isObject(raw)) {
        errors.push({ index, field: 'item', code: 'not-an-object' })
        return null
    }

    const push = (field, code) => errors.push({ index, field, code })
    let bad = false

    if (typeof raw.url !== 'string' || raw.url.trim() === '') {
        push('url', 'required')
        return null
    }
    if (tooLong(raw.url, LIMITS.url)) {
        push('url', 'too-long')
        bad = true
    }

    const parsed = canonicalizeUrl(raw.url)
    if (isCanonicalUrlError(parsed)) {
        push('url', parsed.code)
        return null
    }

    const status = /** @type {import('./item.js').Status} */ (raw.status ?? STATUS.INBOX)
    if (!STATUSES.includes(status)) {
        push('status', 'unknown')
        bad = true
    }

    if (raw.title !== undefined && typeof raw.title !== 'string') {
        push('title', 'not-a-string')
        bad = true
    } else if (tooLong(raw.title, LIMITS.title)) {
        push('title', 'too-long')
        bad = true
    }

    if (raw.id !== undefined && (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id))) {
        push('id', 'invalid')
        bad = true
    }

    let folder
    if (raw.folder !== undefined) {
        if (typeof raw.folder !== 'string') {
            push('folder', 'not-a-string')
            bad = true
        } else {
            folder = normalizeFolder(raw.folder)
        }
    }

    for (const field of ['createdAt', 'updatedAt', 'lastOpenedAt', 'statusChangedAt', 'generation']) {
        if (raw[field] !== undefined && !Number.isFinite(raw[field])) {
            push(field, 'not-a-number')
            bad = true
        }
    }

    if (raw.localOnly !== undefined && typeof raw.localOnly !== 'boolean') {
        push('localOnly', 'not-a-boolean')
        bad = true
    }
    if (raw.pinned !== undefined && typeof raw.pinned !== 'boolean') {
        push('pinned', 'not-a-boolean')
        bad = true
    }

    if (bad) return null

    const item = exportableItem(/** @type {Item} */ ({
        ...raw,
        url: parsed.url,
        canonicalKey: parsed.canonicalKey,
        domain: parsed.domain,
        title: typeof raw.title === 'string' ? raw.title : parsed.domain,
        status,
        ...(folder === undefined ? {} : { folder }),
    }))

    if (item.id === '') {
        errors.push({ index, field: 'id', code: 'required' })
        return null
    }

    return withoutSyncFields(item)
}

/**
 * Check the document itself and every record. A bad record is not a reason to
 * reject the whole file: it is reported with its index and skipped.
 * @param {unknown} doc
 * @returns {{ok: true, doc: {schemaVersion: number, exportedAt: number,
 *            items: Item[], settings?: Record<string, any>}, items: Item[], errors: ValidationError[]}
 *          | {ok: false, code: string, message: string, index?: number,
 *             params?: Record<string, string|number>}}
 */
export function validateExport (doc) {
    if (!isObject(doc)) return failure('invalid', 'The file is not a Read Later export')

    const schemaVersion = doc.schemaVersion
    if (typeof schemaVersion !== 'number' || !Number.isFinite(schemaVersion) || schemaVersion < 1) {
        return failure('invalid', 'The file has no supported schema version')
    }
    if (schemaVersion > EXPORT_SCHEMA_VERSION) {
        return failure(
            'version',
            `The file was made by a newer version (${schemaVersion}); this extension supports ${EXPORT_SCHEMA_VERSION}`,
            undefined,
            { file: schemaVersion, supported: EXPORT_SCHEMA_VERSION }
        )
    }
    if (!Array.isArray(doc.items)) return failure('invalid', 'The file has no list of records')
    if (doc.items.length > MAX_ITEMS) {
        return failure('too-many-items', `The file has more than ${MAX_ITEMS} records`, MAX_ITEMS)
    }

    /** @type {ValidationError[]} */
    const errors = []
    /** @type {Item[]} */
    const items = []
    doc.items.forEach((raw, index) => {
        const item = readItem(raw, index, errors)
        if (item) items.push(item)
    })

    const result = {
        ok: /** @type {const} */ (true),
        doc: {
            schemaVersion,
            exportedAt: Number.isFinite(doc.exportedAt) ? doc.exportedAt : 0,
            items,
            ...(isObject(doc.settings) ? { settings: doc.settings } : {}),
        },
        items,
        errors,
    }
    return result
}

/**
 * Read a file the user picked. The size is checked first, then the JSON, then
 * the shape; nothing from the file is executed.
 * @param {string} text
 * @returns {Promise<{ok: true, doc: {schemaVersion: number, exportedAt: number,
 *            items: Item[], settings?: Record<string, any>}, items: Item[], errors: ValidationError[]}
 *          | {ok: false, code: string, message: string, index?: number,
 *             params?: Record<string, string|number>}>}
 */
export async function parseExportFile (text) {
    if (typeof text !== 'string') return failure('invalid', 'The file is not text')
    const bytes = new TextEncoder().encode(text).length
    if (bytes > MAX_IMPORT_BYTES) {
        return failure('too-large', `The file is larger than ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MiB`)
    }

    let doc
    try {
        doc = JSON.parse(text)
    } catch {
        return failure('invalid-json', 'The file is not valid JSON')
    }

    return validateExport(doc)
}

/**
 * Take the newer value of each group. A newer progress never overwrites a
 * status, and a newer title never overwrites a deletion.
 * @param {Item} local
 * @param {Item} incoming
 * @returns {Item}
 */
export function mergeRecords (local, incoming) {
    const statusNewer = compareVersion(incoming.versions.status, local.versions.status) > 0
    const metadataNewer = compareVersion(incoming.versions.metadata, local.versions.metadata) > 0
    const progressNewer = compareVersion(incoming.versions.progress, local.versions.progress) > 0

    const status = statusNewer ? incoming.status : local.status
    const merged = {
        ...local,
        url: metadataNewer ? incoming.url : local.url,
        title: metadataNewer ? incoming.title : local.title,
        titleEdited: metadataNewer ? incoming.titleEdited : local.titleEdited,
        words: local.words ?? incoming.words,
        domain: metadataNewer ? incoming.domain : local.domain,
        pinned: metadataNewer ? incoming.pinned : local.pinned,
        localOnly: metadataNewer ? incoming.localOnly : local.localOnly,
        status,
        statusChangedAt: statusNewer ? incoming.statusChangedAt : local.statusChangedAt,
        deletedAt: status === STATUS.TRASHED
            ? finite(statusNewer ? incoming.deletedAt : local.deletedAt) || null
            : null,
        progress: progressNewer ? incoming.progress : local.progress,
        createdAt: local.createdAt > 0 && incoming.createdAt > 0
            ? Math.min(local.createdAt, incoming.createdAt)
            : Math.max(local.createdAt, incoming.createdAt),
        updatedAt: Math.max(local.updatedAt, incoming.updatedAt),
        lastOpenedAt: Math.max(local.lastOpenedAt, incoming.lastOpenedAt),
        versions: {
            status: statusNewer ? incoming.versions.status : local.versions.status,
            metadata: metadataNewer ? incoming.versions.metadata : local.versions.metadata,
            progress: progressNewer ? incoming.versions.progress : local.versions.progress,
        },
        generation: Math.max(local.generation, incoming.generation),
    }
    return { ...merged, ...mergedFolder(local, incoming) }
}

/**
 * Add the storage-only fields an imported record needs before it is written.
 * They are never part of an export.
 * @param {Item} item
 * @returns {Item}
 */
export function withRuntimeFields (item) {
    return {
        ...item,
        syncState: item.localOnly ? 'local' : 'pending',
        syncReason: null,
    }
}

/**
 * Merge an imported list into the records already stored. Records are matched
 * by canonical key, the newer group version wins, and a deletion marker stops
 * an older copy from coming back unless the caller explicitly allows it.
 * @param {Item[]} existing
 * @param {Item[]} incoming
 * @param {{tombstones?: Tombstone[], errors?: ValidationError[], now?: number}} [options]
 * @returns {ImportReport}
 */
export function mergeImport (existing, incoming, { tombstones = [], errors = [] } = {}) {
    /** @type {Map<string, number>} */
    const indexByKey = new Map()
    const merged = Array.isArray(existing) ? existing.map(item => item) : []

    merged.forEach((item, index) => {
        if (item && typeof item.canonicalKey === 'string') indexByKey.set(item.canonicalKey, index)
    })

    /** @type {Map<string, Tombstone>} */
    const markers = new Map()
    for (const tombstone of tombstones) {
        if (tombstone && typeof tombstone.id === 'string') markers.set(tombstone.id, tombstone)
    }

    /** @type {ImportReport['details']} */
    const details = { skipped: [], duplicates: [], errors: [...errors] }

    let accepted = 0
    let skipped = 0
    let duplicates = 0

    ;(Array.isArray(incoming) ? incoming : []).forEach((item, index) => {
        if (!item || typeof item.canonicalKey !== 'string' || item.canonicalKey === '') {
            details.errors.push({ index, field: 'item', code: 'no-canonical-key' })
            return
        }

        const marker = markers.get(item.id)
        if (marker && marker.generation >= item.generation) {
            skipped += 1
            details.skipped.push({ index, id: item.id, url: item.url, reason: 'tombstone' })
            return
        }

        const position = indexByKey.get(item.canonicalKey)
        if (position === undefined) {
            indexByKey.set(item.canonicalKey, merged.length)
            merged.push(item)
            accepted += 1
            return
        }

        const local = merged[position]
        const newer = compareVersion(item.versions.status, local.versions.status) > 0 ||
            compareVersion(item.versions.metadata, local.versions.metadata) > 0 ||
            compareVersion(item.versions.progress, local.versions.progress) > 0 ||
            compareFolder(item, local) > 0

        if (!newer) {
            duplicates += 1
            details.duplicates.push({ index, id: item.id })
            return
        }

        merged[position] = mergeRecords(local, item)
        accepted += 1
    })

    return {
        accepted,
        skipped,
        duplicates,
        errors: details.errors.length,
        items: merged,
        details,
    }
}

/**
 * The list to store for an import: replacing keeps only the file's records,
 * merging keeps everything already there and applies the newer versions.
 * @param {Item[]} existing
 * @param {Item[]} incoming
 * @param {{mode?: 'merge'|'replace', tombstones?: Tombstone[],
 *          errors?: ValidationError[]}} [options]
 * @returns {ImportReport}
 */
export function importRecords (existing, incoming, { mode = 'merge', tombstones = [], errors = [] } = {}) {
    if (mode === 'replace') {
        // Replacing is the explicit confirmation that allows records the trash
        // has forgotten to come back; the caller writes a backup first.
        return {
            accepted: incoming.length,
            skipped: 0,
            duplicates: 0,
            errors: errors.length,
            items: [...incoming],
            details: { skipped: [], duplicates: [], errors: [...errors] },
        }
    }

    return mergeImport(existing, incoming, { tombstones, errors })
}
