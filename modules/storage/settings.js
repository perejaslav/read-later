// @ts-check

/**
 * The small settings object that lives in `chrome.storage.local` under one key.
 *
 * Records never live here: they are in IndexedDB. A broken value falls back to
 * its default instead of breaking the interface, and a failed write is reported
 * rather than swallowed.
 */

export const SETTINGS_KEY = 'rl:settings'

const THEMES = ['system', 'light', 'dark']
const LANGS = ['auto', 'ru', 'en']
const DENSITIES = ['comfortable', 'compact']
const OPEN_MODES = ['current', 'new-active', 'background']

/**
 * @typedef {'system'|'light'|'dark'} Theme
 * @typedef {'auto'|'ru'|'en'} Lang
 * @typedef {'comfortable'|'compact'} Density
 * @typedef {'current'|'new-active'|'background'} OpenMode
 * @typedef {Object} Settings
 * @property {Theme} theme
 * @property {Lang} lang
 * @property {Density} density
 * @property {OpenMode} openMode
 * @property {boolean} vimEnabled
 * @property {boolean} physicalKeys
 * @property {boolean} trackReading
 * @property {boolean} trackVideo
 * @property {boolean} autoArchive
 * @property {number} autoArchiveThreshold
 * @property {boolean} saveAndClose
 * @property {boolean} syncEnabled
 * @property {number} trashDays
 * @property {boolean} autoBackup
 * @property {string[]} allowedHosts
 */

/** @type {Readonly<Settings>} */
export const DEFAULTS = /** @type {Readonly<Settings>} */ (Object.freeze({
    theme: 'system',
    lang: 'auto',
    density: 'comfortable',
    openMode: 'new-active',
    vimEnabled: true,
    physicalKeys: false,
    trackReading: true,
    trackVideo: true,
    autoArchive: false,
    autoArchiveThreshold: 95,
    saveAndClose: false,
    syncEnabled: true,
    trashDays: 30,
    autoBackup: false,
    allowedHosts: [],
}))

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
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function integer (value, fallback, min, max) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
    const rounded = Math.round(value)
    if (rounded < min || rounded > max) return fallback
    return rounded
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function hosts (value) {
    if (!Array.isArray(value)) return []
    const result = []
    for (const host of value) {
        if (typeof host !== 'string') continue
        const clean = host.trim()
        if (clean && !result.includes(clean)) result.push(clean)
    }
    return result
}

/**
 * Turn whatever is stored into a complete, valid settings object.
 * @param {unknown} raw
 * @returns {Settings}
 */
export function normalizeSettings (raw) {
    const source = /** @type {Record<string, unknown>} */ (
        raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    )

    return {
        theme: /** @type {Theme} */ (oneOf(source.theme, THEMES, DEFAULTS.theme)),
        lang: /** @type {Lang} */ (oneOf(source.lang, LANGS, DEFAULTS.lang)),
        density: /** @type {Density} */ (oneOf(source.density, DENSITIES, DEFAULTS.density)),
        openMode: /** @type {OpenMode} */ (oneOf(source.openMode, OPEN_MODES, DEFAULTS.openMode)),
        vimEnabled: flag(source.vimEnabled, DEFAULTS.vimEnabled),
        physicalKeys: flag(source.physicalKeys, DEFAULTS.physicalKeys),
        trackReading: flag(source.trackReading, DEFAULTS.trackReading),
        trackVideo: flag(source.trackVideo, DEFAULTS.trackVideo),
        autoArchive: flag(source.autoArchive, DEFAULTS.autoArchive),
        autoArchiveThreshold: integer(source.autoArchiveThreshold, DEFAULTS.autoArchiveThreshold, 50, 100),
        saveAndClose: flag(source.saveAndClose, DEFAULTS.saveAndClose),
        syncEnabled: flag(source.syncEnabled, DEFAULTS.syncEnabled),
        trashDays: integer(source.trashDays, DEFAULTS.trashDays, 1, 365),
        autoBackup: flag(source.autoBackup, DEFAULTS.autoBackup),
        allowedHosts: hosts(source.allowedHosts),
    }
}

/**
 * @returns {chrome.storage.StorageArea}
 */
function localArea () {
    const area = typeof chrome !== 'undefined' ? chrome?.storage?.local : undefined
    if (!area) throw new Error('chrome.storage.local is not available')
    return area
}

/** A random profile-local tie-breaker; never used for analytics or network requests. */
export const DEVICE_KEY = 'rl:device'
/** @type {WeakMap<chrome.storage.StorageArea, Promise<string>>} */
const deviceIds = new WeakMap()
const fallbackDeviceId = crypto.randomUUID()

/** @returns {Promise<string>} */
export async function getDeviceId () {
    let area
    try { area = localArea() } catch { return fallbackDeviceId }
    const cached = deviceIds.get(area)
    if (cached) return cached
    const loading = (async () => {
        try {
            const saved = (await area.get(DEVICE_KEY))[DEVICE_KEY]
            if (typeof saved === 'string' && saved.length > 0) return saved
            const id = crypto.randomUUID()
            await area.set({ [DEVICE_KEY]: id })
            return id
        } catch {
            // Storage failure must not block local reading-list writes.
            return fallbackDeviceId
        }
    })()
    deviceIds.set(area, loading)
    return loading
}

/**
 * @param {unknown} error
 * @returns {{ok: false, code: 'storage', message: string}}
 */
function storageFailure (error) {
    return {
        ok: false,
        code: 'storage',
        message: /** @type {any} */ (error)?.message || 'The settings could not be read or written',
    }
}

/**
 * @returns {Promise<{ok: true, settings: Settings}|{ok: false, code: 'storage', message: string, settings: Settings}>}
 */
export async function getSettings () {
    try {
        const stored = await localArea().get(SETTINGS_KEY)
        return { ok: true, settings: normalizeSettings(stored?.[SETTINGS_KEY]) }
    } catch (error) {
        return { ...storageFailure(error), settings: normalizeSettings(DEFAULTS) }
    }
}

/**
 * Merge and validate a patch, then write the whole settings object.
 * @param {Partial<Settings>} patch
 * @returns {Promise<{ok: true, settings: Settings}|{ok: false, code: 'storage', message: string, settings: Settings}>}
 */
export async function setSettings (patch) {
    const current = await getSettings()
    const raw = current.settings ?? normalizeSettings(DEFAULTS)
    const merged = normalizeSettings({
        ...raw,
        ...(patch && typeof patch === 'object' ? patch : {}),
    })

    try {
        await localArea().set({ [SETTINGS_KEY]: merged })
        return { ok: true, settings: merged }
    } catch (error) {
        return { ...storageFailure(error), settings: merged }
    }
}

/**
 * Subscribe to settings changes from any page of the extension.
 * @param {(settings: Settings) => void} callback
 * @returns {() => void} unsubscribe
 */
export function onSettingsChanged (callback) {
    const onChanged = typeof chrome !== 'undefined' ? chrome?.storage?.onChanged : undefined
    if (!onChanged) return () => {}

    /** @param {Record<string, chrome.storage.StorageChange>} changes @param {string} areaName */
    const listener = (changes, areaName) => {
        if (areaName !== 'local' || !changes || !changes[SETTINGS_KEY]) return
        try {
            callback(normalizeSettings(changes[SETTINGS_KEY].newValue))
        } catch {
            // A broken listener must not break the ones after it.
        }
    }

    onChanged.addListener(listener)
    return () => onChanged.removeListener(listener)
}
