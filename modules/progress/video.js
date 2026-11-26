// @ts-check

/**
 * The one video of the page and the second the reader stopped at.
 *
 * A page may hold previews, ads and several players. `pickPrimaryVideo` takes
 * the single large, visible VOD player and says `null` when the choice is not
 * obvious — a guessed video would write progress into the wrong record.
 * Restoring never plays the video and never touches its volume.
 */

/** A player smaller than this is a preview, not the main video. */
export const MIN_VIDEO_AREA = 48000

/** A preview is also narrow; the main player is not. */
export const MIN_VIDEO_WIDTH = 240

/** How long to wait for metadata and a seekable range. */
export const VIDEO_WAIT_MS = 5000

/** Accepted difference between the requested and the actual second. */
export const VIDEO_TOLERANCE_SEC = 2

const AD_TOKENS = new Set(['ad', 'ads', 'advert', 'adverts', 'advertisement', 'advertising', 'sponsor', 'sponsored', 'promo', 'promoted'])
const PREVIEW_TOKENS = new Set(['preview', 'thumbnail', 'teaser'])

/**
 * @param {any} element
 * @returns {string[]}
 */
function classTokens (element) {
    return String(element?.className ?? '')
        .split(/[\s_-]+/)
        .map(token => token.toLowerCase())
        .filter(Boolean)
}

/**
 * @param {any} element
 * @returns {boolean}
 */
function isAdvertising (element) {
    let node = element
    while (node) {
        const tokens = classTokens(node)
        if (tokens.some(token => AD_TOKENS.has(token) || PREVIEW_TOKENS.has(token))) return true
        for (const name of ['data-ad', 'data-ad-slot', 'data-advertisement']) {
            if (node.getAttribute?.(name) !== null && node.getAttribute?.(name) !== undefined) return true
        }
        node = node.parentElement
    }
    return false
}

/**
 * @param {any} video
 * @returns {boolean}
 */
function isVisible (video) {
    const rect = video?.getBoundingClientRect?.()
    if (!rect) return false
    if (!(rect.width >= MIN_VIDEO_WIDTH) || !(rect.height > 0)) return false
    if (rect.width * rect.height < MIN_VIDEO_AREA) return false
    const style = video.style ?? {}
    if (style.display === 'none' || style.visibility === 'hidden') return false
    return true
}

/**
 * The main VOD player: large, visible, with a finite duration and outside an
 * ad or preview block. More than one such player is ambiguous.
 * @param {any} doc
 * @returns {any|null}
 */
export function pickPrimaryVideo (doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null

    /** @type {any[]} */
    const suitable = []
    for (const video of doc.querySelectorAll('video')) {
        if (!video || isAdvertising(video) || !isVisible(video)) continue
        const duration = Number(video.duration)
        if (!Number.isFinite(duration) || duration <= 0) continue
        suitable.push(video)
    }

    return suitable.length === 1 ? suitable[0] : null
}

/**
 * @typedef {{currentTime: number, duration: number, playbackRate: number, mediaKey: string, at: number}} VideoProgress
 */

/**
 * @param {any} video
 * @param {string} [mediaKey]
 * @returns {VideoProgress|null}
 */
export function captureVideo (video, mediaKey = '') {
    if (!video) return null
    const duration = Number(video.duration)
    const currentTime = Number(video.currentTime)
    if (!Number.isFinite(duration) || duration <= 0) return null
    if (!Number.isFinite(currentTime) || currentTime < 0) return null

    const rate = Number(video.playbackRate)
    return {
        currentTime: Math.min(currentTime, duration),
        duration,
        playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
        mediaKey: typeof mediaKey === 'string' ? mediaKey : '',
        at: Date.now(),
    }
}

/**
 * @param {any} video
 * @returns {{start: number, end: number}|null}
 */
function seekableRange (video) {
    const seekable = video?.seekable
    if (!seekable || !(seekable.length > 0)) return null
    try {
        const start = Number(seekable.start(0))
        const end = Number(seekable.end(seekable.length - 1))
        if (!Number.isFinite(start) || !Number.isFinite(end)) return null
        return { start, end }
    } catch {
        return null
    }
}

/**
 * Wait until the player has metadata, a finite duration and a range covering
 * the target second. A live stream announces itself with `Infinity`.
 * @param {any} video
 * @param {number} target
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
function waitUntilSeekable (video, target, timeoutMs) {
    return new Promise(resolve => {
        const startedAt = Date.now()
        let finished = false
        /** @type {any} */
        let poll = null

        /** @returns {boolean|null} */
        const inspect = () => {
            const duration = Number(video.duration)
            if (Number.isFinite(duration) && duration > 0) {
                const range = seekableRange(video)
                if (video.readyState >= 1 && range) return true
            }
            if (duration === Number.POSITIVE_INFINITY) return false
            return null
        }

        const finish = ok => {
            if (finished) return
            finished = true
            if (poll) clearTimeout(poll)
            for (const type of ['loadedmetadata', 'canplay', 'durationchange', 'progress']) {
                video.removeEventListener?.(type, check)
            }
            resolve(ok)
        }

        function check () {
            const state = inspect()
            if (state !== null) finish(state)
        }

        /** @returns {void} */
        function tick () {
            if (finished) return
            const state = inspect()
            if (state !== null) return finish(state)
            if (Date.now() - startedAt >= timeoutMs) return finish(false)
            poll = setTimeout(tick, 50)
        }

        for (const type of ['loadedmetadata', 'canplay', 'durationchange', 'progress']) {
            video.addEventListener?.(type, check)
        }
        check()
        if (!finished) tick()
    })
}

/**
 * Put the video back to the saved second. The metadata is awaited, the seek is
 * checked, and up to three attempts are made. Playback is never started and the
 * volume is never changed.
 * @param {any} video
 * @param {{currentTime?: number, duration?: number}} saved
 * @param {{attempts?: number, timeoutMs?: number, retryDelayMs?: number}} [options]
 * @returns {Promise<{restored: boolean, attempts?: number, reason?: 'unavailable'|'failed'|'empty'}>}
 */
export async function restoreVideo (video, saved, options = {}) {
    if (!video || !saved || !Number.isFinite(Number(saved.currentTime))) {
        return { restored: false, reason: 'empty' }
    }

    const attempts = Number.isInteger(options.attempts) ? Number(options.attempts) : 3
    const timeoutMs = Number.isFinite(options.timeoutMs) ? Number(options.timeoutMs) : VIDEO_WAIT_MS
    const retryDelayMs = Number.isFinite(options.retryDelayMs) ? Number(options.retryDelayMs) : 150

    const duration = Number(video.duration)
    if (duration === Number.POSITIVE_INFINITY) return { restored: false, reason: 'unavailable' }

    const ready = await waitUntilSeekable(video, Number(saved.currentTime), timeoutMs)
    if (!ready) return { restored: false, reason: 'unavailable' }

    const range = seekableRange(video)
    const wanted = Number(saved.currentTime)
    const target = range ? Math.min(range.end, Math.max(range.start, wanted)) : wanted

    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            video.currentTime = target
        } catch {
            // A player that refuses the seek gets another attempt.
        }
        await new Promise(resolve => setTimeout(resolve, retryDelayMs))

        if (Math.abs(Number(video.currentTime) - target) <= VIDEO_TOLERANCE_SEC) {
            return { restored: true, attempts: attempt }
        }
    }

    return { restored: false, reason: 'failed', attempts }
}
