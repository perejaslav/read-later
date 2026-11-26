// @ts-check

/**
 * YouTube specifics: the watch page plays one video whose id is in the address,
 * and a navigation inside the SPA replaces the player without a page load.
 *
 * Nothing here touches the player itself — `findVideo` only locates it. The
 * media key is the video id, so a new video is a new record and the old second
 * is never carried over.
 */

import { youtubeVideoId } from '../../domain/url.js'

const YOUTUBE_HOST = /(^|\.)youtube\.com$/i

/**
 * @param {string} raw
 * @returns {boolean}
 */
export function match (raw) {
    let parsed
    try {
        parsed = new URL(String(raw ?? ''))
    } catch {
        return false
    }

    const host = parsed.hostname.toLowerCase()
    const hostMatches = YOUTUBE_HOST.test(host) || host === 'youtu.be'
    if (!hostMatches) return false
    return youtubeVideoId(parsed.href) !== null
}

/**
 * @param {string} raw
 * @returns {string}
 */
export function mediaKey (raw) {
    return youtubeVideoId(String(raw ?? '')) ?? ''
}

/**
 * @param {any} doc
 * @returns {any|null}
 */
export function findVideo (doc) {
    if (!doc || typeof doc.querySelector !== 'function') return null
    return doc.querySelector('.html5-main-video') ?? doc.querySelector('video')
}

/**
 * Follow YouTube navigations. `yt-navigate-finish` is the precise signal; the
 * address check covers builds in which the event never fires. Returns an
 * unsubscribe function.
 * @param {(url: string) => void} callback
 * @param {{doc?: any, pollMs?: number, getUrl?: () => string}} [options]
 * @returns {() => void}
 */
export function onNavigate (callback, options = {}) {
    const doc = options.doc ?? globalThis.document
    const pollMs = Number.isFinite(options.pollMs) ? Number(options.pollMs) : 1000
    const getUrl = options.getUrl ?? (() => String(globalThis.location?.href ?? ''))

    let last = getUrl()
    /** @type {any} */
    let timer = null
    let stopped = false

    const report = force => {
        if (stopped) return
        const current = getUrl()
        if (!force && current === last) return
        last = current
        callback(current)
    }

    const onFinish = () => report(true)

    doc?.addEventListener?.('yt-navigate-finish', onFinish)

    const poll = () => {
        if (stopped) return
        report()
        timer = setTimeout(poll, pollMs)
    }
    if (pollMs > 0) timer = setTimeout(poll, pollMs)

    return () => {
        stopped = true
        if (timer) clearTimeout(timer)
        timer = null
        doc?.removeEventListener?.('yt-navigate-finish', onFinish)
    }
}
