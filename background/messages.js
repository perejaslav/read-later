// @ts-check

import { getSettings } from '../modules/storage/settings.js'
import { initI18n, t } from '../modules/ui/i18n.js'

/**
 * Texts for the failures the worker reports back to a page or shows on the
 * icon. Pages translate their own strings; the worker loads the same
 * dictionaries once, so an error that happens before page code runs still
 * speaks the user's language.
 */

/** How a storage or command failure code maps to a message key. */
const ERROR_KEYS = {
    empty: 'error_empty_url',
    invalid: 'error_invalid_url',
    'unsupported-scheme': 'error_unsupported_scheme',
    credentials: 'error_credentials',
    quota: 'error_storage_quota',
    'db-unavailable': 'error_storage',
    storage: 'error_storage',
    restricted: 'error_page_not_savable',
    'permission-denied': 'error_permission_denied',
    offline: 'error_offline',
    internal: 'error_generic',
}

/** @type {Promise<void>|null} */
let loading = null

/**
 * Load the dictionaries once per worker life. The promise is rebuilt after
 * every restart; nothing depends on it surviving an event.
 * @returns {Promise<void>}
 */
export function ensureI18n () {
    if (loading) return loading

    loading = (async () => {
        try {
            const result = await getSettings()
            const chromeApi = globalThis.chrome
            await initI18n({
                lang: result.settings?.lang ?? 'auto',
                browserLang: chromeApi?.i18n?.getUILanguage?.(),
                getUrl: path => chromeApi.runtime.getURL(path),
                fetchImpl: url => fetch(url),
            })
        } catch {
            // Without dictionaries the keys still render; the action must not fail.
        }
    })()

    return loading
}

/**
 * Chrome's own lookup of the same `_locales` dictionaries. Used when the JSON
 * files could not be read, which happens if the worker wakes before any page
 * has loaded them.
 * @param {string} key
 * @returns {string}
 */
function browserMessage (key) {
    try {
        return globalThis.chrome?.i18n?.getMessage?.(key) || ''
    } catch {
        return ''
    }
}

/**
 * @param {string} code
 * @param {string} [fallback]
 * @returns {Promise<string>}
 */
export async function describeFailure (code, fallback = '') {
    await ensureI18n()

    const key = ERROR_KEYS[code]
    let text = key ? t(key) : ''
    if (!text || text === key) text = key ? browserMessage(key) : ''
    if (text) return text

    return fallback || t('error_generic')
}

/**
 * A dictionary line the worker needs verbatim, such as a confirmation
 * question. A missing key falls back to the provided text, never to the key.
 * @param {string} key
 * @param {string} [fallback]
 * @param {Record<string, string|number>} [params] values for `{name}` slots
 * @returns {Promise<string>}
 */
export async function localizedText (key, fallback = '', params = {}) {
    await ensureI18n()
    const text = t(key, params)
    if (text && text !== key) return text
    return browserMessage(key) || fallback
}
