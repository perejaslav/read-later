// @ts-check

/**
 * Site icons without a single network request.
 *
 * Chrome can hand out the favicon it already cached through its private
 * `_favicon` endpoint (the `favicon` permission). When that is unavailable —
 * a page opened from a file, a test, a page Chrome has never seen — the icon
 * becomes an inline SVG with the first letter of the host. Nothing here ever
 * asks an outside service.
 */

/**
 * Inline palette. Muted enough for both themes; the letter is white on top.
 * @type {readonly string[]}
 */
const LETTER_COLORS = ['#8a5a3b', '#4f6f52', '#4a5f86', '#7b4a6b', '#6b6234', '#3f6b6b']

/**
 * The letter to show when there is no favicon.
 * @param {string} pageUrl
 * @returns {string}
 */
export function letterFor (pageUrl) {
    if (typeof pageUrl !== 'string' || pageUrl.trim() === '') return '?'

    try {
        const host = new URL(pageUrl).hostname.replace(/^www\./i, '')
        const letter = Array.from(host)[0]
        return letter ? letter.toUpperCase() : '?'
    } catch {
        return '?'
    }
}

/**
 * @param {string} value
 * @returns {number}
 */
function hash (value) {
    let result = 0
    for (const character of value) result = (result * 31 + (character.codePointAt(0) ?? 0)) % 100000
    return result
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeXml (value) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;')
}

/**
 * A data URL with a rounded square and one letter — no request, no cache miss.
 * @param {string} pageUrl
 * @returns {string}
 */
export function letterUrl (pageUrl) {
    const letter = escapeXml(letterFor(pageUrl))
    const color = LETTER_COLORS[hash(letterFor(pageUrl)) % LETTER_COLORS.length]
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">' +
        `<rect width="32" height="32" rx="7" fill="${color}"/>` +
        '<text x="16" y="22" text-anchor="middle" font-family="system-ui, sans-serif" ' +
        `font-size="16" font-weight="600" fill="#ffffff">${letter}</text>` +
        '</svg>'

    return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/**
 * The Chrome-cached favicon of a page, or the letter fallback when the browser
 * cannot serve one.
 * @param {string} pageUrl
 * @param {number} [size]
 * @returns {string}
 */
export function faviconUrl (pageUrl, size = 16) {
    if (typeof pageUrl !== 'string' || pageUrl.trim() === '') return letterUrl('')

    const getUrl = globalThis.chrome?.runtime?.getURL
    if (typeof getUrl !== 'function') return letterUrl(pageUrl)

    try {
        return getUrl(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=${size}`)
    } catch {
        return letterUrl(pageUrl)
    }
}
