// @ts-check

import { afterEach, describe, expect, test } from 'bun:test'
import { createDocument, createVideo } from './fake-dom.mjs'

const { findVideo, match, mediaKey, onNavigate } = await import('../../modules/progress/adapters/youtube.js')

afterEach(() => {
    delete /** @type {any} */ (globalThis).location
})

/**
 * @param {string} href
 */
function setLocation (href) {
    Object.defineProperty(globalThis, 'location', {
        value: { href },
        writable: true,
        configurable: true,
    })
}

describe('YouTube adapter', () => {
    test('matches watch, shorts and short-link URLs only on YouTube', () => {
        expect(match('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true)
        expect(match('https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true)
        expect(match('https://youtube.com/shorts/abc123')).toBe(true)
        expect(match('https://youtu.be/abc123')).toBe(true)
        expect(match('https://example.com/watch?v=dQw4w9WgXcQ')).toBe(false)
        expect(match('https://www.youtube.com/feed/subscriptions')).toBe(false)
    })

    test('the media key is the video id', () => {
        expect(mediaKey('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30')).toBe('dQw4w9WgXcQ')
        expect(mediaKey('https://youtu.be/abc123?t=10')).toBe('abc123')
        expect(mediaKey('https://example.com/watch?v=abc')).toBe('')
    })

    test('prefers the main HTML5 player', () => {
        const doc = createDocument({ scrollHeight: 1000, viewportHeight: 800 })
        const first = createVideo({ id: 'preview', rect: { top: 0, left: 0, width: 320, height: 180 } })
        const main = createVideo({ className: 'html5-main-video', rect: { top: 0, left: 0, width: 640, height: 360 } })
        doc.body.append(first, main)

        expect(findVideo(doc)).toBe(main)
    })

    test('fires on navigation and through the location fallback', async () => {
        setLocation('https://www.youtube.com/watch?v=aaa')
        const doc = createDocument({ scrollHeight: 2000, viewportHeight: 800 })
        /** @type {string[]} */
        const seen = []
        const stop = onNavigate(url => seen.push(url), { doc, pollMs: 5 })

        doc.dispatch('yt-navigate-finish')
        setLocation('https://www.youtube.com/watch?v=bbb')
        await new Promise(resolve => setTimeout(resolve, 25))
        stop()
        setLocation('https://www.youtube.com/watch?v=ccc')
        await new Promise(resolve => setTimeout(resolve, 15))

        expect(seen.includes('https://www.youtube.com/watch?v=aaa')).toBe(true)
        expect(seen.includes('https://www.youtube.com/watch?v=bbb')).toBe(true)
        expect(seen.includes('https://www.youtube.com/watch?v=ccc')).toBe(false)
    })
})
