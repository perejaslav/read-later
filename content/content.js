// @ts-check

/**
 * The page side of progress tracking.
 *
 * The script is registered by the worker only for origins the reader allowed,
 * and it still does nothing until `progress:get` says the page is saved. Then
 * it snapshots the reading position no more often than every four seconds, on
 * every pause and when the tab is hidden or closed, and restores the position
 * once per video page. A navigation inside a SPA tears everything down and
 * starts again for the new address: the old second is never carried over.
 *
 * The script never touches IndexedDB and never sees the list of records.
 */

;(() => {
    const UPDATE_INTERVAL_MS = 4000
    const LOCATION_POLL_MS = 1000
    const RPC_GET = 'progress:get'
    const RPC_UPDATE = 'progress:update'

    /** @type {{abort: (() => void)|null, cleanups: (() => void)[], timer: any, lastSentAt: number,
     *         active: boolean, href: string, recordFound: boolean,
     *         generation: number, revoked: boolean}} */
    const state = {
        abort: null,
        cleanups: [],
        timer: null,
        lastSentAt: 0,
        active: false,
        href: '',
        recordFound: false,
        generation: 0,
        revoked: false,
    }

    /** @type {any} */
    let scrollModule = null
    /** @type {any} */
    let videoModule = null
    /** @type {any} */
    let youtube = null
    /** @type {any} */
    let urlModule = null
    /** @type {any} */
    let videoElement = null
    /** @type {string} */
    let mediaKey = ''

    /**
     * @param {string} path
     * @returns {Promise<any>}
     */
    function load (path) {
        return import(chrome.runtime.getURL(path))
    }

    /**
     * @param {string} type
     * @param {any} payload
     * @returns {Promise<any>}
     */
    async function rpc (type, payload) {
        try {
            return await /** @type {any} */ (chrome.runtime.sendMessage)({ type, payload })
        } catch {
            return null
        }
    }

    /**
     * @returns {string}
     */
    function canonicalKeyOf () {
        if (!urlModule) return ''
        const result = urlModule.canonicalizeUrl(location.href)
        return result.ok ? result.canonicalKey : ''
    }

    /**
     * @returns {string}
     */
    function mediaKeyOf () {
        if (youtube && youtube.match(location.href)) return youtube.mediaKey(location.href)
        return ''
    }

    /**
     * @returns {any}
     */
    function pickVideo () {
        if (youtube && youtube.match(location.href)) {
            const found = youtube.findVideo(document)
            if (found) return found
        }
        return videoModule ? videoModule.pickPrimaryVideo(document) : null
    }

    /**
     * @returns {void}
     */
    function send () {
        state.timer = null
        if (!state.active || !state.recordFound) return

        const now = Date.now()
        if (now - state.lastSentAt < UPDATE_INTERVAL_MS) {
            state.timer = setTimeout(send, UPDATE_INTERVAL_MS - (now - state.lastSentAt))
            return
        }

        bindVideo()
        const scroll = scrollModule ? scrollModule.captureScroll(document, window) : null
        const video = videoModule && videoElement ? videoModule.captureVideo(videoElement, mediaKey) : null
        if (!scroll && !video) return

        state.lastSentAt = now
        rpc(RPC_UPDATE, {
            url: location.href,
            canonicalKey: canonicalKeyOf(),
            progress: { scroll, video, updatedAt: now },
        }).then(response => {
            if (response?.ok && response.data?.saved === false && response.data?.reason === 'not-saved') {
                // The record was deleted in another tab; there is nothing to feed.
                stop()
            }
        })
    }

    /**
     * @returns {void}
     */
    function schedule () {
        if (!state.active || state.timer) return
        const elapsed = Date.now() - state.lastSentAt
        const delay = elapsed >= UPDATE_INTERVAL_MS ? 0 : UPDATE_INTERVAL_MS - elapsed
        state.timer = setTimeout(send, delay)
    }

    /**
     * @returns {void}
     */
    function flush () {
        if (!state.active) return
        if (state.timer) {
            clearTimeout(state.timer)
            state.timer = null
        }
        state.lastSentAt = 0
        send()
    }

    /**
     * @returns {void}
     */
    function unbindVideo () {
        if (!videoElement) return
        for (const type of ['timeupdate', 'pause', 'seeked', 'ended']) {
            videoElement.removeEventListener?.(type, onVideoEvent)
        }
        videoElement = null
    }

    /**
     * @param {any} event
     */
    function onVideoEvent (event) {
        if (event?.type === 'timeupdate') schedule()
        else flush()
    }

    /**
     * @returns {void}
     */
    function bindVideo () {
        const next = pickVideo()
        if (next === videoElement) return
        unbindVideo()
        videoElement = next
        if (!videoElement) return
        for (const type of ['timeupdate', 'pause', 'seeked', 'ended']) {
            videoElement.addEventListener?.(type, onVideoEvent)
        }
    }

    /**
     * @param {any} saved
     * @param {AbortSignal} signal
     * @returns {Promise<void>}
     */
    async function restore (saved, signal) {
        if (!saved) return

        if (scrollModule && saved.scroll) {
            try {
                await scrollModule.restoreScroll(document, window, saved.scroll, { signal })
            } catch {
                // A page that cannot be scrolled is not an error worth reporting.
            }
        }

        if (videoModule && saved.video) {
            bindVideo()
            if (!videoElement) return
            const savedKey = typeof saved.video.mediaKey === 'string'
                ? saved.video.mediaKey.replace(/^yt:/, '')
                : ''
            if (savedKey !== '' && mediaKey !== '' && savedKey !== mediaKey) return
            try {
                await videoModule.restoreVideo(videoElement, saved.video)
            } catch {
                // The player refused; the record keeps the last known second.
            }
        }
    }

    /**
     * @param {{revoked?: boolean}} [options]
     * @returns {void}
     */
    function stop (options = {}) {
        state.generation += 1
        state.active = false
        state.recordFound = false
        if (options.revoked) state.revoked = true
        if (state.timer) {
            clearTimeout(state.timer)
            state.timer = null
        }
        if (state.abort) {
            state.abort()
            state.abort = null
        }
        for (const cleanup of state.cleanups) {
            try {
                cleanup()
            } catch {
                // A listener that is already gone needs no second removal.
            }
        }
        state.cleanups = []
        unbindVideo()
    }

    /**
     * Start watching the current address. The listeners appear only after the
     * saved position has been restored: a snapshot taken at the top of the page
     * before the correction would wipe the very progress being restored.
     * @param {{restorePosition?: boolean}} [options] false when the page was
     *        saved just now: the reader is already where the record says
     * @returns {Promise<void>}
     */
    async function start ({ restorePosition = true } = {}) {
        const generation = ++state.generation
        state.href = location.href
        if (state.revoked) return

        const answer = await rpc(RPC_GET, { url: location.href })
        if (generation !== state.generation) return
        if (!answer?.ok || !answer.data?.found) {
            state.recordFound = false
            return
        }

        state.recordFound = true
        state.active = true
        state.lastSentAt = 0

        const controller = /** @type {any} */ ({ signal: { aborted: false } })
        state.abort = () => { controller.signal.aborted = true }

        bindVideo()
        if (restorePosition) await restore(answer.data.progress ?? null, controller.signal)
        if (generation !== state.generation || !state.active || state.revoked) return

        const onScroll = () => schedule()
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') flush()
        }
        const onHide = () => flush()

        window.addEventListener('scroll', onScroll, { passive: true, capture: true })
        document.addEventListener('visibilitychange', onVisibility)
        window.addEventListener('pagehide', onHide)
        document.addEventListener('loadedmetadata', bindVideo, true)
        document.addEventListener('durationchange', bindVideo, true)

        state.cleanups.push(
            () => window.removeEventListener('scroll', onScroll, { capture: true }),
            () => document.removeEventListener('visibilitychange', onVisibility),
            () => window.removeEventListener('pagehide', onHide),
            () => document.removeEventListener('loadedmetadata', bindVideo, true),
            () => document.removeEventListener('durationchange', bindVideo, true),
        )

        state.lastSentAt = Date.now()
    }

    /**
     * A SPA replaces the address without a reload. Every address is a different
     * record, so the old listeners, the old video and the old position go away.
     * @returns {Promise<void>}
     */
    async function onLocationChange () {
        if (state.revoked) return
        if (location.href === state.href) return
        stop()
        mediaKey = mediaKeyOf()
        await start()
    }

    /**
     * @returns {Promise<void>}
     */
    async function boot () {
        if (!/^https?:$/i.test(location.protocol)) return

        ;[urlModule, scrollModule, videoModule, youtube] = await Promise.all([
            load('modules/domain/url.js'),
            load('modules/progress/scroll.js'),
            load('modules/progress/video.js'),
            load('modules/progress/adapters/youtube.js'),
        ])

        mediaKey = mediaKeyOf()
        // A new video id means a new record: nothing of the previous one is kept.
        if (youtube && youtube.match(location.href)) {
            youtube.onNavigate(() => {
                onLocationChange()
            })
        }
        setInterval(() => {
            if (location.href !== state.href) onLocationChange()
        }, LOCATION_POLL_MS)

        await start()
    }

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || typeof message !== 'object') return false

        if (message.type === 'progress:stop') {
            const origin = message.payload?.origin
            if (typeof origin !== 'string' || origin === location.origin) stop({ revoked: true })
            sendResponse({ ok: true })
            return false
        }

        if (message.type === 'progress:start') {
            // Before the modules are loaded there is nothing to do: boot() is
            // about to call start() itself and will find the record.
            if (urlModule && !state.active) void start({ restorePosition: false })
            sendResponse({ ok: true })
            return false
        }

        if (message.type === 'progress:restore' && state.active) {
            rpc(RPC_GET, { url: location.href }).then(answer => {
                if (answer?.ok && answer.data?.progress) {
                    const controller = /** @type {any} */ ({ signal: { aborted: false } })
                    state.abort = () => { controller.signal.aborted = true }
                    restore(answer.data.progress, controller.signal).then(() => sendResponse({ ok: true }))
                } else {
                    sendResponse({ ok: false })
                }
            })
            return true
        }

        return false
    })

    boot()
})()
