// @ts-check

/**
 * Pure page model for the settings screen: settings → controls, value
 * validation, size and status formatting, host parsing. No DOM and no Chrome
 * API here, so every rule is checked by `bun test`.
 */

import { DEFAULTS } from '../modules/storage/settings.js'

export const CHOICES = /** @type {const} */ ({
    theme: ['system', 'light', 'dark'],
    lang: ['auto', 'en', 'ru'],
    density: ['comfortable', 'compact'],
    openMode: ['current', 'new-active', 'background'],
})

/** The trash lifetimes the page offers. Storage accepts any value from 1 to 365. */
export const TRASH_DAYS = [7, 30, 90, 180, 365]

export const AUTO_ARCHIVE_MIN = 50
export const AUTO_ARCHIVE_MAX = 100

/** Fields the page can write, with the kind of value each one takes. */
const FIELD_KINDS = {
    theme: 'choice',
    lang: 'choice',
    density: 'choice',
    openMode: 'choice',
    vimEnabled: 'boolean',
    physicalKeys: 'boolean',
    trackReading: 'boolean',
    trackVideo: 'boolean',
    autoArchive: 'boolean',
    autoArchiveThreshold: 'integer',
    saveAndClose: 'boolean',
    syncEnabled: 'boolean',
    trashDays: 'integer',
    autoBackup: 'boolean',
    allowedHosts: 'hosts',
}

/** Range of the integer fields. */
const INTEGER_RANGES = {
    autoArchiveThreshold: [AUTO_ARCHIVE_MIN, AUTO_ARCHIVE_MAX],
    trashDays: [1, 365],
}

const SYNC_STATE_KEYS = {
    local: 'status_local',
    pending: 'status_pending',
    synced: 'status_synced',
    error: 'status_error',
    disabled: 'status_disabled',
}

const ERROR_KEYS = {
    storage: 'error_storage',
    quota: 'error_storage_quota',
    'permission-denied': 'error_permission_denied',
}

/** @typedef {Record<string, any>} SettingsLike */

/**
 * @param {unknown} value
 * @param {readonly string[]} allowed
 * @param {string} fallback
 * @returns {string}
 */
function oneOf (value, allowed, fallback) {
    return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

/**
 * @param {unknown} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
function flag (value, fallback) {
    return typeof value === 'boolean' ? value : fallback
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number[]} range
 * @returns {number}
 */
function whole (value, fallback, range) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
    const rounded = Math.round(value)
    return rounded < range[0] || rounded > range[1] ? fallback : rounded
}

/**
 * The value each control shows for this settings object. Unknown values fall
 * back to the stored default rather than leaving a control blank.
 * @param {SettingsLike} [settings]
 * @returns {{theme: string, lang: string, density: string, openMode: string,
 *            vimEnabled: boolean, physicalKeys: boolean, trackReading: boolean,
 *            trackVideo: boolean, autoArchive: boolean, autoArchiveThreshold: number,
 *            saveAndClose: boolean, syncEnabled: boolean, trashDays: number,
 *            autoBackup: boolean, allowedHosts: string[]}}
 */
export function controlState (settings = {}) {
    const source = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {}

    return {
        theme: oneOf(source.theme, CHOICES.theme, DEFAULTS.theme),
        lang: oneOf(source.lang, CHOICES.lang, DEFAULTS.lang),
        density: oneOf(source.density, CHOICES.density, DEFAULTS.density),
        openMode: oneOf(source.openMode, CHOICES.openMode, DEFAULTS.openMode),
        vimEnabled: flag(source.vimEnabled, DEFAULTS.vimEnabled),
        physicalKeys: flag(source.physicalKeys, DEFAULTS.physicalKeys),
        trackReading: flag(source.trackReading, DEFAULTS.trackReading),
        trackVideo: flag(source.trackVideo, DEFAULTS.trackVideo),
        autoArchive: flag(source.autoArchive, DEFAULTS.autoArchive),
        autoArchiveThreshold: whole(source.autoArchiveThreshold, DEFAULTS.autoArchiveThreshold, INTEGER_RANGES.autoArchiveThreshold),
        saveAndClose: flag(source.saveAndClose, DEFAULTS.saveAndClose),
        syncEnabled: flag(source.syncEnabled, DEFAULTS.syncEnabled),
        trashDays: whole(source.trashDays, DEFAULTS.trashDays, INTEGER_RANGES.trashDays),
        autoBackup: flag(source.autoBackup, DEFAULTS.autoBackup),
        allowedHosts: Array.isArray(source.allowedHosts)
            ? source.allowedHosts.filter(host => typeof host === 'string')
            : [],
    }
}

/**
 * Check one field before it is written. Returns the value to store, so the
 * page never writes a string where a number belongs.
 * @param {string} field
 * @param {unknown} raw
 * @returns {{ok: true, value: any}|{ok: false, code: 'invalid'|'unknown-field'}}
 */
export function validateSetting (field, raw) {
    const kind = FIELD_KINDS[field]
    if (!kind) return { ok: false, code: 'unknown-field' }

    if (kind === 'choice') {
        const allowed = CHOICES[field]
        if (typeof raw !== 'string' || !allowed.includes(raw)) return { ok: false, code: 'invalid' }
        return { ok: true, value: raw }
    }

    if (kind === 'boolean') {
        return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, code: 'invalid' }
    }

    if (kind === 'integer') {
        const range = INTEGER_RANGES[field]
        if (typeof raw !== 'number' || !Number.isInteger(raw)) return { ok: false, code: 'invalid' }
        if (range && (raw < range[0] || raw > range[1])) return { ok: false, code: 'invalid' }
        return { ok: true, value: raw }
    }

    if (kind === 'hosts') {
        if (!Array.isArray(raw)) return { ok: false, code: 'invalid' }
        const hosts = []
        for (const value of raw) {
            const host = normalizeHost(value)
            if (!host) return { ok: false, code: 'invalid' }
            if (!hosts.includes(host)) hosts.push(host)
        }
        return { ok: true, value: hosts }
    }

    return { ok: false, code: 'invalid' }
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB']

/**
 * Human size of a byte count, e.g. `1.5 KB`. Sizes come from Chrome and are
 * never negative, but nonsense still reads as `0 B`.
 * @param {unknown} bytes
 * @returns {string}
 */
export function formatBytes (bytes) {
    const value = Number(bytes)
    if (!Number.isFinite(value) || value <= 0) return '0 B'

    let size = value
    let unit = 0
    while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
        size /= 1024
        unit += 1
    }

    const rounded = Math.round(size * 10) / 10
    const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
    return `${text} ${BYTE_UNITS[unit]}`
}

/**
 * Turn what the user typed into a bare host name, or `null` when it cannot be
 * a site. Only the host is kept: scheme, path, port and a wildcard prefix go.
 * @param {unknown} raw
 * @returns {string|null}
 */
export function normalizeHost (raw) {
    if (typeof raw !== 'string') return null

    let text = raw.trim().toLowerCase()
    if (text === '') return null

    text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    text = text.replace(/\/.*$/, '')
    text = text.replace(/^\*\./, '')
    text = text.replace(/:\d+$/, '')
    if (text === '') return null

    if (text === 'localhost') return text
    if (text.length > 253) return null

    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) {
        const parts = text.split('.').map(Number)
        return parts.every(part => part <= 255) ? text : null
    }

    const domain = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
    return domain.test(text) ? text : null
}

/**
 * The permissions a single host needs. Both schemes are asked for together,
 * which is what the manifest declares as optional.
 * @param {string} host
 * @returns {string[]}
 */
export function originPatternsFor (host) {
    return [`http://${host}/*`, `https://${host}/*`]
}

/**
 * Host names out of Chrome match patterns, one entry per host, sorted.
 * @param {unknown} origins
 * @returns {string[]}
 */
export function hostsFromOrigins (origins) {
    if (!Array.isArray(origins)) return []

    const hosts = []
    for (const origin of origins) {
        if (typeof origin !== 'string') continue
        const text = origin.trim()
        if (text === '') continue

        if (text === '<all_urls>' || text === '*://*/*') {
            if (!hosts.includes('*')) hosts.push('*')
            continue
        }

        const match = text.match(/^(?:\*|[a-z][a-z0-9+.-]*):\/\/([^/]+)/i)
        if (!match) continue

        const host = match[1]
            .toLowerCase()
            .replace(/^\*\./, '')
            .replace(/:\d+$/, '')
        if (host && !hosts.includes(host)) hosts.push(host)
    }

    return hosts.sort((a, b) => a.localeCompare(b, 'en'))
}

/**
 * Message key for the sync state reported by `sync:status`.
 * @param {unknown} state
 * @returns {string}
 */
export function syncStatusKey (state) {
    return SYNC_STATE_KEYS[/** @type {keyof typeof SYNC_STATE_KEYS} */ (state)] ?? SYNC_STATE_KEYS.local
}

/**
 * Message key for a failed settings read or write.
 * @param {unknown} code
 * @returns {string}
 */
export function errorKeyFor (code) {
    return ERROR_KEYS[/** @type {keyof typeof ERROR_KEYS} */ (code)] ?? 'error_generic'
}

/**
 * Localized date of the last sync, or `null` when sync has never run.
 * @param {unknown} lastAt
 * @param {string} [locale]
 * @returns {string|null}
 */
export function formatLastSync (lastAt, locale) {
    if (typeof lastAt !== 'number' || !Number.isFinite(lastAt) || lastAt <= 0) return null
    try {
        return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
            .format(new Date(lastAt))
    } catch {
        return null
    }
}
