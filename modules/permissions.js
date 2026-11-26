// @ts-check

/**
 * Which sites the reader allowed, and the content script that exists only for
 * them. A content script is registered dynamically per origin: without the
 * permission there is nothing to register, and revoking it removes the script
 * and tells the open tabs to stop collecting.
 *
 * `chrome.permissions.request` needs a click, so `requestHosts` is called from
 * a page of the extension, never from the service worker.
 */

import { canonicalizeUrl } from './domain/url.js'

/** Registration ids start with this, so foreign scripts are never touched. */
export const SCRIPT_PREFIX = 'rl-progress-'

/** The injected file; everything else is imported by it at runtime. */
export const CONTENT_SCRIPT = 'content/content.js'

/**
 * Chrome accepts a plain script id, so the origin is hashed rather than pasted
 * into it; the origin itself is read back from the registered `matches`.
 * @param {string} text
 * @returns {string}
 */
function shortHash (text) {
    let hash = 2166136261
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index)
        hash = Math.imul(hash, 16777619)
    }
    return (hash >>> 0).toString(16)
}

/**
 * @param {string} origin
 * @returns {string}
 */
export function scriptId (origin) {
    return `${SCRIPT_PREFIX}${shortHash(origin)}`
}

/**
 * @param {unknown} origin
 * @returns {string|null}
 */
export function normalizeOrigin (origin) {
    const raw = String(origin ?? '').trim()
    if (raw === '') return null

    try {
        const parsed = new URL(raw)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
        return parsed.origin
    } catch {
        return null
    }
}

/**
 * @param {string} origin
 * @returns {string}
 */
export function hostPattern (origin) {
    return `${origin}/*`
}

/**
 * @param {string} id
 * @returns {string|null}
 */
function originOfScript (id, matches) {
    if (typeof id !== 'string' || !id.startsWith(SCRIPT_PREFIX)) return null
    const match = Array.isArray(matches) ? matches[0] : null
    if (typeof match !== 'string') return null
    return normalizeOrigin(match.replace(/\/\*$/, ''))
}

/**
 * @param {string[]} origins
 * @returns {string[]}
 */
function uniqueOrigins (origins) {
    const seen = new Set()
    const list = []
    for (const origin of origins) {
        const normalized = normalizeOrigin(origin)
        if (!normalized || seen.has(normalized)) continue
        seen.add(normalized)
        list.push(normalized)
    }
    return list
}

/**
 * Is this page on an origin the reader allowed?
 * @param {string} url
 * @returns {Promise<boolean>}
 */
export async function hasHostAccess (url) {
    const canonical = canonicalizeUrl(String(url ?? ''))
    if (!canonical.ok) return false

    try {
        return Boolean(await globalThis.chrome?.permissions?.contains?.({
            origins: [hostPattern(normalizeOrigin(canonical.url) ?? '')],
        }))
    } catch {
        return false
    }
}

/**
 * Ask for these sites from the page the reader just clicked in.
 * @param {string[]} origins
 * @returns {Promise<{granted: boolean, origins: string[]}>}
 */
export async function requestHosts (origins) {
    const patterns = uniqueOrigins(origins ?? []).map(hostPattern)
    if (patterns.length === 0) return { granted: false, origins: [] }

    let granted = false
    try {
        granted = Boolean(await globalThis.chrome?.permissions?.request?.({ origins: patterns }))
    } catch {
        granted = false
    }

    if (granted) await syncRegistrations()
    return { granted, origins: patterns }
}

/**
 * Bring the registered content scripts in line with the granted origins: add a
 * script for every allowed site, remove one for every revoked site.
 * @returns {Promise<{registered: string[], removed: string[]}>}
 */
export async function syncRegistrations () {
    const permissions = globalThis.chrome?.permissions
    const scripting = globalThis.chrome?.scripting
    if (!permissions?.getAll || !scripting?.getRegisteredContentScripts) {
        return { registered: [], removed: [] }
    }

    /** @type {string[]} */
    let granted = []
    try {
        const all = await permissions.getAll()
        granted = uniqueOrigins(Array.isArray(all?.origins) ? all.origins : [])
            .filter(origin => origin.startsWith('http://') || origin.startsWith('https://'))
    } catch {
        granted = []
    }

    /** @type {Map<string, string|null>} */
    const current = new Map()
    try {
        const scripts = await scripting.getRegisteredContentScripts()
        for (const script of Array.isArray(scripts) ? scripts : []) {
            if (script?.id && script.id.startsWith(SCRIPT_PREFIX)) {
                current.set(script.id, originOfScript(script.id, script.matches))
            }
        }
    } catch {
        // Without the current list the sync does nothing rather than guessing.
    }

    const desired = new Map(granted.map(origin => [scriptId(origin), origin]))

    const toRegister = [...desired.keys()].filter(id => !current.has(id))
    const toRemove = [...current.keys()].filter(id => !desired.has(id))

    if (toRegister.length > 0) {
        /** @type {chrome.scripting.RegisteredContentScript[]} */
        const scripts = toRegister.map(id => ({
            id,
            matches: [hostPattern(desired.get(id) ?? '')],
            js: [CONTENT_SCRIPT],
            runAt: /** @type {const} */ ('document_idle'),
            allFrames: false,
            persistAcrossSessions: true,
        }))
        try {
            await scripting.registerContentScripts(scripts)
        } catch {
            // A duplicate or a permission that vanished mid-flight: the next
            // sync tries again rather than stopping the rest.
        }
    }

    const removed = []
    for (const id of toRemove) {
        const origin = current.get(id) ?? ''
        const stopped = await stopCollection(origin, id)
        if (stopped.stopped) removed.push(id)
    }

    return { registered: toRegister, removed }
}

/**
 * Drop one origin: unregister its content script and ask the open tabs of that
 * origin to stop collecting now.
 * @param {string} origin
 * @param {string} [id]
 * @returns {Promise<{stopped: boolean}>}
 */
export async function stopCollection (origin, id) {
    const normalized = normalizeOrigin(origin)
    const script = id ?? (normalized ? scriptId(normalized) : '')
    if (!script) return { stopped: false }

    let stopped = false
    try {
        await globalThis.chrome?.scripting?.unregisterContentScripts?.({ ids: [script] })
        stopped = true
    } catch {
        stopped = false
    }

    if (!normalized) return { stopped }

    const payload = { origin: normalized }
    try {
        const tabs = await globalThis.chrome?.tabs?.query?.({}) ?? []
        for (const tab of tabs) {
            if (!Number.isInteger(tab?.id)) continue
            try {
                await globalThis.chrome.tabs.sendMessage(tab.id, { type: 'progress:stop', payload })
            } catch {
                // No content script in that tab: nothing to stop.
            }
        }
    } catch {
        // Tabs may be unavailable during shutdown; the registration is gone.
    }

    return { stopped }
}
