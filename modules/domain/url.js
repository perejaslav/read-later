// @ts-check

/**
 * URL canonicalization for saved records.
 *
 * Only the parameters named by the brief are dropped: every `utm_*` parameter,
 * `fbclid` and `gclid`. Everything else stays — the path, the significant query
 * parameters, the fragment (SPA routes) and the scheme: `http` and `https` are
 * never merged.
 */

/**
 * Parameters dropped from every saved URL. Any other `utm_*` parameter is
 * dropped too, by prefix.
 */
export const TRACKING_PARAMS = new Set([
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
    'utm_content',
    'utm_id',
    'utm_name',
    'utm_reader',
    'utm_referrer',
    'utm_social',
    'utm_brand',
    'fbclid',
    'gclid',
])

const UTM_PREFIX = 'utm_'
const SUPPORTED_PROTOCOLS = new Set(['http:', 'https:'])

/**
 * @typedef {{ok: true, url: string, canonicalKey: string, domain: string}} CanonicalUrl
 * @typedef {{ok: false, code: 'empty'|'invalid'|'unsupported-scheme'|'credentials', message: string}} CanonicalUrlError
 */

/**
 * @param {string} name
 * @returns {boolean}
 */
function isTrackingParam (name) {
    const lower = name.toLowerCase()
    return lower.startsWith(UTM_PREFIX) || TRACKING_PARAMS.has(lower)
}

/**
 * @param {unknown} raw
 * @returns {CanonicalUrlError|CanonicalUrl}
 */
export function canonicalizeUrl (raw) {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return { ok: false, code: 'empty', message: 'No address given' }
    }

    let parsed
    try {
        parsed = new URL(raw.trim())
    } catch {
        return { ok: false, code: 'invalid', message: 'This does not look like a page address' }
    }

    if (!SUPPORTED_PROTOCOLS.has(parsed.protocol)) {
        return {
            ok: false,
            code: 'unsupported-scheme',
            message: 'Only http and https addresses can be saved',
        }
    }

    if (parsed.username !== '' || parsed.password !== '') {
        return {
            ok: false,
            code: 'credentials',
            message: 'An address with a login or password cannot be saved',
        }
    }

    for (const name of [...parsed.searchParams.keys()]) {
        if (isTrackingParam(name)) parsed.searchParams.delete(name)
    }

    const url = parsed.href

    const canonical = new URL(url)
    canonical.searchParams.sort()

    const canonicalKey = canonical.origin + canonical.pathname + canonical.search + canonical.hash

    return { ok: true, url, canonicalKey, domain: canonical.hostname }
}

/**
 * @param {CanonicalUrl|CanonicalUrlError} result
 * @returns {result is CanonicalUrlError}
 */
export function isCanonicalUrlError (result) {
    return !result.ok
}

/**
 * The YouTube video id a URL points at, if any. The adapter only reads the id;
 * it never proves that two different YouTube URLs are the same page.
 * @param {string} raw
 * @returns {string|null}
 */
export function youtubeVideoId (raw) {
    let parsed
    try {
        parsed = new URL(raw)
    } catch {
        return null
    }

    const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '')

    if (host === 'youtu.be') {
        const id = parsed.pathname.split('/').filter(Boolean)[0]
        return id || null
    }

    if (host === 'youtube.com' || host === 'music.youtube.com') {
        const queryId = parsed.searchParams.get('v')
        if (queryId) return queryId
        const segments = parsed.pathname.split('/').filter(Boolean)
        if (segments.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(segments[0])) {
            return segments[1]
        }
    }

    return null
}
