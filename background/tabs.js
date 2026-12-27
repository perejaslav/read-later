// @ts-check

/**
 * Reading the page the user asked to save, and opening a saved record.
 *
 * The page is read with `chrome.scripting.executeScript`: the title, the URL and
 * the position all come from the document itself. Nothing here fetches a site:
 * saving must work offline and must not announce the user to the site.
 */

/** Pages Chrome does not let an extension inspect or script. */
const RESTRICTED_SCHEME = /^(chrome|chrome-extension|chrome-untrusted|chrome-search|edge|about|devtools|view-source|moz-extension|file):/i

/**
 * @param {unknown} url
 * @returns {boolean}
 */
export function isRestrictedUrl (url) {
    return typeof url === 'string' && RESTRICTED_SCHEME.test(url)
}

/**
 * Runs inside the page. It must be self-contained: Chrome serializes the
 * function and has no access to this module.
 * @returns {any}
 */
function readPageInfo () {
    const doc = document
    const root = doc.scrollingElement || doc.documentElement
    const scrollHeight = Math.max(
        root ? root.scrollHeight : 0,
        doc.body ? doc.body.scrollHeight : 0
    )
    const viewportHeight = window.innerHeight
    const scrollTop = window.scrollY || (root ? root.scrollTop : 0)
    const span = Math.max(0, scrollHeight - viewportHeight)
    const ratio = span > 0 ? Math.min(1, Math.max(0, scrollTop / span)) : 0

    let mediaKey = ''
    try {
        const url = new URL(location.href)
        const videoId = url.searchParams.get('v')
        if (/(^|\.)youtube\.com$/i.test(url.hostname) && videoId) mediaKey = `yt:${videoId}`
    } catch {
        mediaKey = ''
    }

    const element = doc.querySelector('video')
    let video = null
    if (element && Number.isFinite(element.duration) && element.duration > 0) {
        video = {
            currentTime: element.currentTime,
            duration: element.duration,
            playbackRate: element.playbackRate,
            mediaKey,
            at: Date.now(),
        }
    }

    // The article if the page marks one up; menus and footers would pad the count.
    const text = /** @type {HTMLElement|null} */ (doc.querySelector('article, main') || doc.body)?.innerText || ''

    return {
        url: location.href,
        title: doc.title,
        words: text.split(/\s+/).filter(Boolean).length,
        scroll: {
            scrollTop,
            scrollHeight,
            viewportHeight,
            ratio,
            anchor: null,
            capturedAt: Date.now(),
        },
        video,
    }
}

/**
 * @param {number} [tabId]
 * @returns {Promise<any|null>}
 */
export async function resolveTab (tabId) {
    try {
        if (Number.isInteger(tabId)) return await chrome.tabs.get(/** @type {number} */ (tabId))
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
        return tabs?.[0] ?? null
    } catch {
        return null
    }
}

/**
 * Read the title, URL and position of a tab.
 * @param {number} tabId
 * @returns {Promise<{ok: true, info: any}|{ok: false, code: string, message: string}>}
 */
export async function capturePage (tabId) {
    try {
        const frames = await chrome.scripting.executeScript({
            target: { tabId },
            func: readPageInfo,
        })
        const info = frames?.[0]?.result
        if (!info || typeof info !== 'object' || typeof info.url !== 'string') {
            return { ok: false, code: 'restricted', message: '' }
        }
        return { ok: true, info }
    } catch (error) {
        return {
            ok: false,
            code: 'restricted',
            message: /** @type {any} */ (error)?.message || '',
        }
    }
}

/**
 * Tell a page that was open while it was being saved to start collecting
 * progress: its script looked for the record on load and found none.
 * @param {number|undefined} tabId
 * @returns {Promise<void>}
 */
export async function startCollection (tabId) {
    if (tabId === undefined) return
    try {
        await chrome.tabs.sendMessage(tabId, { type: 'progress:start' })
    } catch {
        // The site is not allowed, so there is no script in the tab.
    }
}

/**
 * @param {string} url
 * @param {string} mode
 * @returns {Promise<number|null>}
 */
export async function openUrl (url, mode) {
    if (mode === 'current') {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
        const tab = tabs?.[0]
        if (tab?.id !== undefined) {
            await chrome.tabs.update(tab.id, { url })
            return tab.id
        }
    }

    const created = await chrome.tabs.create({ url, active: mode !== 'background' })
    return created?.id ?? null
}
