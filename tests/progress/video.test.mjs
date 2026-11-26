// @ts-check

import { describe, expect, test } from 'bun:test'
import { createDocument, createElement, createVideo } from './fake-dom.mjs'

const { captureVideo, pickPrimaryVideo, restoreVideo } = await import('../../modules/progress/video.js')

/**
 * @param {any[]} videos
 * @returns {any}
 */
function pageWith (...videos) {
    const doc = createDocument({ scrollHeight: 2000, viewportHeight: 900 })
    for (const video of videos) doc.body.append(video)
    return doc
}

describe('pickPrimaryVideo', () => {
    test('takes the large visible player and skips a thumbnail', () => {
        const preview = createVideo({ rect: { top: 0, left: 0, width: 160, height: 90 }, duration: 30 })
        const main = createVideo({ rect: { top: 100, left: 0, width: 640, height: 360 }, duration: 600 })

        expect(pickPrimaryVideo(pageWith(preview, main))).toBe(main)
    })

    test('ignores a player inside an advertising block', () => {
        const doc = createDocument({ scrollHeight: 2000, viewportHeight: 900 })
        const ad = createElement('div', { className: 'ad-container' })
        const video = createVideo({ rect: { top: 100, left: 0, width: 640, height: 360 }, duration: 20 })
        ad.append(video)
        doc.body.append(ad)

        expect(pickPrimaryVideo(doc)).toBeNull()
    })

    test('a live stream is not a VOD', () => {
        const live = createVideo({ duration: Number.POSITIVE_INFINITY, rect: { top: 0, left: 0, width: 640, height: 360 } })
        expect(pickPrimaryVideo(pageWith(live))).toBeNull()
    })

    test('a player scrolled above the viewport is still the main one', () => {
        const video = createVideo({ rect: { top: -800, left: 0, width: 640, height: 360 }, duration: 600 })
        expect(pickPrimaryVideo(pageWith(video))).toBe(video)
    })

    test('two comparable players are ambiguous', () => {
        const first = createVideo({ rect: { top: 0, left: 0, width: 640, height: 360 }, duration: 60 })
        const second = createVideo({ rect: { top: 400, left: 0, width: 640, height: 360 }, duration: 90 })
        expect(pickPrimaryVideo(pageWith(first, second))).toBeNull()
    })
})

describe('captureVideo', () => {
    test('stores time, duration, rate and media key', () => {
        const video = createVideo({ currentTime: 30, duration: 120, playbackRate: 1.25 })
        const snapshot = captureVideo(video, 'yt:abc')

        expect(snapshot.currentTime).toBe(30)
        expect(snapshot.duration).toBe(120)
        expect(snapshot.playbackRate).toBe(1.25)
        expect(snapshot.mediaKey).toBe('yt:abc')
        expect(typeof snapshot.at).toBe('number')
    })

    test('an unknown duration gives no snapshot', () => {
        expect(captureVideo(createVideo({ duration: Number.NaN }), '')).toBeNull()
    })
})

describe('restoreVideo', () => {
    test('waits for metadata and a seekable range before seeking', async () => {
        const video = createVideo({
            duration: 120,
            currentTime: 0,
            readyState: 0,
            seekable: { length: 0, start: () => 0, end: () => 0 },
        })

        const pending = restoreVideo(video, { currentTime: 42, duration: 120 }, { retryDelayMs: 0 })

        setTimeout(() => {
            video.readyState = 2
            video.seekable = { length: 1, start: () => 0, end: () => 120 }
            video.dispatch('loadedmetadata')
        }, 5)

        const result = await pending

        expect(result.restored).toBe(true)
        expect(video.currentTime).toBe(42)
        expect(video.volume).toBe(0.7)
        expect(video.pausedByExtension).toBe(false)
    })

    test('a live or unknown duration is unavailable, not a guess', async () => {
        const video = createVideo({ duration: Number.POSITIVE_INFINITY, currentTime: 12 })
        const result = await restoreVideo(video, { currentTime: 40, duration: 0 }, { retryDelayMs: 0 })

        expect(result.restored).toBe(false)
        expect(result.reason).toBe('unavailable')
        expect(video.currentTime).toBe(12)
        expect(video.pausedByExtension).toBe(false)
    })

    test('checks the result and retries at most three times', async () => {
        let calls = 0
        const video = createVideo({
            duration: 120,
            currentTime: 0,
            readyState: 2,
            onSetTime: () => {
                calls += 1
                return calls >= 3
            },
        })

        const result = await restoreVideo(video, { currentTime: 42, duration: 120 }, { retryDelayMs: 0 })

        expect(result.restored).toBe(true)
        expect(result.attempts).toBe(3)
        expect(video.currentTime).toBe(42)
        expect(calls).toBe(3)
    })
})
