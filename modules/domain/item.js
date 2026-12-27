// @ts-check

import { canonicalizeUrl, isCanonicalUrlError } from './url.js'

/**
 * The record model, its groups, versions and state transitions.
 *
 * @typedef {'inbox'|'archived'|'trashed'} Status
 * @typedef {'status'|'metadata'|'progress'} Group
 * @typedef {{c: number, d: string}} Version
 * @typedef {{scrollTop: number, scrollHeight: number, viewportHeight: number, ratio: number,
 *            anchor: {selector: string|null, id: string|null, textPrefix: string, offset: number}|null,
 *            capturedAt: number}} ScrollProgress
 * @typedef {{currentTime: number, duration: number, playbackRate: number, mediaKey: string, at: number}} VideoProgress
 * @typedef {{scroll: ScrollProgress|null, video: VideoProgress|null, updatedAt: number}} Progress
 * @typedef {Object} Item
 * @property {string} id
 * @property {string} url
 * @property {string} canonicalKey
 * @property {string} title
 * @property {boolean} [titleEdited]  // typed by the reader, not reported by the page
 * @property {string} domain
 * @property {number} createdAt
 * @property {number} updatedAt
 * @property {number} lastOpenedAt
 * @property {Status} status
 * @property {number} statusChangedAt
 * @property {boolean} pinned
 * @property {string} [folder]  // absent on legacy records; '' means no folder
 * @property {Version} [folderVersion] // independent of title/pin; absent in 1.1.0
 * @property {Progress} progress
 * @property {number} [words]  // counted when the page was saved from its tab
 * @property {{status: Version, metadata: Version, progress: Version}} versions
 * @property {'local'|'pending'|'synced'|'error'} syncState
 * @property {string|null} syncReason
 * @property {boolean} localOnly
 * @property {number} generation
 * @property {number|null} deletedAt
 */

/** @typedef {{now?: number, deviceId?: string}} ClockOptions */
/** @typedef {{now?: number, trashDays?: number}} TrashOptions */

export const STATUS = /** @type {const} */ ({
    INBOX: 'inbox',
    ARCHIVED: 'archived',
    TRASHED: 'trashed',
})

export const GROUPS = /** @type {const} */ ({
    STATUS: 'status',
    METADATA: 'metadata',
    PROGRESS: 'progress',
})

export const DAY_MS = 24 * 60 * 60 * 1000
export const DEFAULT_TRASH_DAYS = 30
export const UNDO_TTL_MS = 10 * 60 * 1000
export const FINISHED_PERCENT = 98

/** The longest folder name the interface accepts. */
export const FOLDER_MAX = 64

/**
 * A folder name as the interface stores it: one line, trimmed, at most
 * `FOLDER_MAX` code points. Code points, not UTF-16 units, so an emoji at the
 * boundary is never cut in half.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeFolder (value) {
    return [...cleanFolderName(value)].slice(0, FOLDER_MAX).join('')
}

/** @param {unknown} value @returns {string} */
function cleanFolderName (value) {
    if (typeof value !== 'string') return ''
    return value.normalize('NFC')
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

/** @param {unknown} value @returns {boolean} */
export function folderNameTooLong (value) {
    return [...cleanFolderName(value)].length > FOLDER_MAX
}

/**
 * The folder a record belongs to. Legacy records and old sync entries have no
 * folder field at all; for them this is the same as "no folder".
 * @param {{folder?: unknown}|null|undefined} item
 * @returns {string}
 */
export function itemFolder (item) {
    return typeof item?.folder === 'string' ? item.folder : ''
}

/**
 * @param {string} text
 * @returns {Promise<string>}
 */
async function sha256Hex (text) {
    const bytes = new TextEncoder().encode(text)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return [...new Uint8Array(digest)]
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('')
}

/**
 * The record id: SHA-256 hex of the canonical key, identical on every device.
 * @param {string} canonicalKey
 * @returns {Promise<string>}
 */
export async function itemId (canonicalKey) {
    return sha256Hex(canonicalKey)
}

/**
 * @param {Version} version
 * @param {string} deviceId
 * @returns {Version}
 */
function nextVersion (version, deviceId) {
    return { c: (version?.c ?? 0) + 1, d: deviceId }
}

/**
 * @param {string} deviceId
 * @returns {Version}
 */
function initialVersion (deviceId) {
    return { c: 1, d: deviceId }
}

/**
 * @param {number} value
 * @returns {number|null}
 */
function clampPercent (value) {
    if (!Number.isFinite(value)) return null
    return Math.min(100, Math.max(0, Math.round(value)))
}

/**
 * Build a new record from a URL. Rejects what cannot be saved by throwing an
 * Error with a `code` matching the canonicalization failure.
 * @param {{url: string, title?: string, now?: number, deviceId?: string}} input
 * @returns {Promise<Item>}
 */
export async function newItem ({ url, title, now = Date.now(), deviceId = '' }) {
    const parsed = canonicalizeUrl(url)
    if (isCanonicalUrlError(parsed)) {
        const error = /** @type {Error & {code?: string}} */ (new Error(parsed.message))
        error.code = parsed.code
        throw error
    }

    const cleanTitle = typeof title === 'string' ? title.trim() : ''
    const id = await itemId(parsed.canonicalKey)

    return {
        id,
        url: parsed.url,
        canonicalKey: parsed.canonicalKey,
        title: cleanTitle || parsed.domain,
        domain: parsed.domain,
        createdAt: now,
        updatedAt: now,
        lastOpenedAt: 0,
        status: STATUS.INBOX,
        statusChangedAt: now,
        pinned: false,
        folder: '',
        progress: { scroll: null, video: null, updatedAt: now },
        versions: {
            status: initialVersion(deviceId),
            metadata: initialVersion(deviceId),
            progress: initialVersion(deviceId),
        },
        syncState: 'local',
        syncReason: null,
        localOnly: false,
        generation: 1,
        deletedAt: null,
    }
}

/**
 * @param {Item} item
 * @param {Status} status
 * @param {ClockOptions} [options]
 * @returns {Item}
 */
export function applyStatus (item, status, { now = Date.now(), deviceId = '' } = {}) {
    return {
        ...item,
        status,
        statusChangedAt: now,
        updatedAt: now,
        deletedAt: status === STATUS.TRASHED ? now : null,
        versions: {
            ...item.versions,
            status: nextVersion(item.versions.status, deviceId),
        },
    }
}

/**
 * @param {Item} item
 * @param {Group} group
 * @param {ClockOptions} [options]
 * @returns {Item}
 */
export function bumpGroup (item, group, { now = Date.now(), deviceId = '' } = {}) {
    return {
        ...item,
        ...(group === GROUPS.METADATA && typeof item.folder === 'string' ? { folderVersion: folderVersion(item) } : {}),
        updatedAt: now,
        versions: {
            ...item.versions,
            [group]: nextVersion(item.versions[group], deviceId),
        },
    }
}

/**
 * Write a progress snapshot. Only the `progress` group version is raised. A
 * missing part means "not measured", not "gone": a player that has not loaded
 * yet must not erase the saved second.
 * @param {Item} item
 * @param {Progress} progress
 * @param {ClockOptions} [options]
 * @returns {Item}
 */
export function touchProgress (item, progress, { now = Date.now(), deviceId = '' } = {}) {
    return {
        ...item,
        updatedAt: now,
        progress: {
            scroll: progress.scroll ?? item.progress?.scroll ?? null,
            video: progress.video ?? item.progress?.video ?? null,
            updatedAt: progress.updatedAt ?? now,
        },
        versions: {
            ...item.versions,
            progress: nextVersion(item.versions.progress, deviceId),
        },
    }
}

/**
 * Last-writer-wins comparison of two group versions: higher counter wins,
 * equal counters are broken by the device id.
 * @param {Version} a
 * @param {Version} b
 * @returns {number}
 */
export function compareVersion (a, b) {
    if (a.c !== b.c) return a.c - b.c
    if (a.d === b.d) return 0
    return a.d < b.d ? -1 : 1
}

/** @param {Item} item @returns {Version} */
export function folderVersion (item) {
    return typeof item.folder === 'string'
        ? item.folderVersion ?? item.versions.metadata
        : { c: 0, d: '' }
}

/** @param {Item} item @param {string} folder @param {ClockOptions} [options] @returns {Item} */
export function changeFolder (item, folder, { now = Date.now(), deviceId = '' } = {}) {
    return { ...item, folder: normalizeFolder(folder), updatedAt: now,
        folderVersion: nextVersion(typeof item.folder === 'string' ? folderVersion(item) : item.versions.metadata, deviceId) }
}

/** Compare known folder values, including explicit empty. A missing legacy value never wins.
 * @param {Item} a @param {Item} b @returns {number}
 */
export function compareFolder (a, b) {
    if (typeof a.folder !== 'string') return typeof b.folder === 'string' ? -1 : 0
    if (typeof b.folder !== 'string') return 1
    const order = compareVersion(folderVersion(a), folderVersion(b))
    if (order !== 0) return order
    // Equal clocks can occur after a legacy roundtrip. Break a conflicting tie deterministically.
    return a.folder === b.folder ? 0 : a.folder < b.folder ? -1 : 1
}

/** @param {Item} local @param {Item} remote @returns {Partial<Item>} */
export function mergedFolder (local, remote) {
    const winner = compareFolder(remote, local) > 0 ? remote : local
    return typeof winner.folder === 'string'
        ? { folder: winner.folder, folderVersion: folderVersion(winner) } : {}
}

/**
 * The single percentage the UI shows for a record: the video position when a
 * video is tracked, the scroll ratio otherwise, and null when there is no data.
 * @param {Item} item
 * @returns {number|null}
 */
export function progressPercent (item) {
    const progress = item?.progress
    if (!progress) return null

    const video = progress.video
    if (video && Number.isFinite(video.duration) && video.duration > 0 && Number.isFinite(video.currentTime)) {
        return clampPercent(video.currentTime / video.duration * 100)
    }

    const scroll = progress.scroll
    if (scroll && Number.isFinite(scroll.ratio) && scroll.ratio > 0) {
        return clampPercent(scroll.ratio * 100)
    }

    return null
}

export const WORDS_PER_MINUTE = 200

/**
 * Minutes still to read or watch; null when neither a video length nor a word
 * count is known.
 * @param {Item} item
 * @returns {number|null}
 */
export function minutesLeft (item) {
    const video = item?.progress?.video
    let minutes
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
        minutes = (video.duration - (Number(video.currentTime) || 0)) / 60
    } else if (Number(item?.words) > 0) {
        minutes = Number(item.words) * (1 - (progressPercent(item) ?? 0) / 100) / WORDS_PER_MINUTE
    } else {
        return null
    }
    return Math.max(1, Math.ceil(minutes))
}

/**
 * @param {Item} item
 * @param {TrashOptions} [options]
 * @returns {boolean}
 */
export function isTrashExpired (item, { now = Date.now(), trashDays = DEFAULT_TRASH_DAYS } = {}) {
    return item.status === STATUS.TRASHED &&
        typeof item.deletedAt === 'number' &&
        now - item.deletedAt >= trashDays * DAY_MS
}

/**
 * A single-use undo snapshot of the record as it was before a destructive
 * operation. The store assigns the auto-incremented `key`.
 * @typedef {{id: string, before: Item, at: number, expiresAt: number, consumed: boolean}} UndoEntry
 * @param {Item} item
 * @param {{now?: number, ttlMs?: number}} [options]
 * @returns {UndoEntry}
 */
export function undoEntryFor (item, { now = Date.now(), ttlMs = UNDO_TTL_MS } = {}) {
    return {
        id: item.id,
        before: structuredClone(item),
        at: now,
        expiresAt: now + ttlMs,
        consumed: false,
    }
}
