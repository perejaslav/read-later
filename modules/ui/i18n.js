// @ts-check

/**
 * Localization for every page of the extension.
 *
 * Dictionaries live in `_locales/<lang>/messages.json` in Chrome's message
 * format. They are loaded through `chrome.runtime.getURL`, never through a
 * network request; tests pass their own `fetchImpl` and `getUrl`.
 *
 * Interface code asks for text only through `t()`.
 */

export const DEFAULT_LANG = 'en'
export const SUPPORTED_LANGS = /** @type {const} */ (['en', 'ru'])

/** @typedef {'en'|'ru'} Lang */
/** @typedef {{message: string, description?: string}} MessageEntry */
/** @typedef {Record<string, MessageEntry>} Dictionary */

/** @type {Record<string, Dictionary>} */
const dictionaries = { en: {}, ru: {} }

/** @type {Lang} */
let activeLang = DEFAULT_LANG

/**
 * @param {unknown} value
 * @returns {value is Lang}
 */
function isSupportedLang (value) {
    return typeof value === 'string' && SUPPORTED_LANGS.includes(/** @type {Lang} */ (value))
}

/**
 * Resolve the language to use: an explicit setting wins, `auto` follows the
 * browser, and anything unknown falls back to English.
 * @param {string} [preference]
 * @param {string} [browserLang]
 * @returns {Lang}
 */
export function resolveLang (preference, browserLang = '') {
    if (isSupportedLang(preference)) return preference

    const base = String(browserLang || '').toLowerCase().split('-')[0]
    return isSupportedLang(base) ? base : DEFAULT_LANG
}

/**
 * @param {string} lang
 * @returns {string}
 */
function dictionaryUrl (lang) {
    return `_locales/${lang}/messages.json`
}

/**
 * @param {Dictionary} dictionary
 * @param {string|undefined} key
 * @param {Record<string, unknown>} params
 * @returns {string|null}
 */
function pick (dictionary, key, params) {
    if (!key) return null
    const entry = dictionary[key]
    if (!entry || typeof entry.message !== 'string') return null
    return entry.message.replace(/\{(\w+)\}/g, (placeholder, name) => {
        const value = params[name]
        return value === undefined || value === null ? placeholder : String(value)
    })
}

/**
 * Load the dictionaries and switch the active language.
 * @param {{lang?: string, browserLang?: string, fetchImpl?: typeof fetch, getUrl?: (path: string) => string}} [options]
 * @returns {Promise<Lang>}
 */
export async function initI18n ({ lang = 'auto', browserLang, fetchImpl, getUrl } = {}) {
    const browser = browserLang ??
        globalThis.chrome?.i18n?.getUILanguage?.() ??
        globalThis.navigator?.language ??
        ''

    const target = resolveLang(lang, browser)

    const doFetch = fetchImpl ?? globalThis.fetch?.bind(globalThis)
    const resolveUrl = getUrl ?? (path => globalThis.chrome.runtime.getURL(path))

    /**
     * @param {string} code
     * @returns {Promise<Dictionary>}
     */
    async function load (code) {
        if (!doFetch) return {}
        try {
            const response = await doFetch(resolveUrl(dictionaryUrl(code)))
            if (!response.ok && typeof response.json !== 'function') return {}
            const data = await response.json()
            return data && typeof data === 'object' ? /** @type {Dictionary} */ (data) : {}
        } catch {
            return {}
        }
    }

    dictionaries.en = await load('en')
    dictionaries[target] = target === 'en' ? dictionaries.en : await load(target)

    activeLang = target
    return activeLang
}

/**
 * The active language code.
 * @returns {Lang}
 */
export function currentLang () {
    return activeLang
}

/**
 * Translate a key, interpolating `{name}` placeholders. Missing keys fall back
 * to English and then to the key itself, so a page never shows `undefined`.
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
export function t (key, params = {}) {
    return pick(dictionaries[activeLang], key, params) ??
        pick(dictionaries[DEFAULT_LANG], key, params) ??
        key
}

/**
 * Fill static markup carrying `data-i18n*` attributes. Used by the pages so
 * that no interface string lives outside the dictionaries.
 * @param {ParentNode} [root]
 * @returns {number} how many nodes were touched
 */
export function applyI18n (root = globalThis.document) {
    if (!root || typeof root.querySelectorAll !== 'function') return 0

    const attributeMap = {
        'data-i18n': 'textContent',
        'data-i18n-title': 'title',
        'data-i18n-aria-label': 'aria-label',
        'data-i18n-placeholder': 'placeholder',
    }

    let touched = 0
    for (const [attribute, property] of Object.entries(attributeMap)) {
        for (const node of root.querySelectorAll(`[${attribute}]`)) {
            const key = node.getAttribute(attribute)
            if (!key) continue
            const text = t(key)
            if (property === 'textContent') node.textContent = text
            else node.setAttribute(property, text)
            touched += 1
        }
    }

    const documentElement = /** @type {Document|undefined} */ (globalThis.document)?.documentElement
    if (documentElement) documentElement.lang = activeLang

    return touched
}
