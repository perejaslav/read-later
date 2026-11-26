// @ts-check

import { describe, expect, test } from 'bun:test'
import { addScrollable, createDocument, createElement, createWindow } from './fake-dom.mjs'

const { captureScroll, restoreScroll } = await import('../../modules/progress/scroll.js')

/**
 * @param {object} props
 * @returns {any}
 */
function rootPage ({ scrollHeight, viewportHeight = 1000, scrollTop = 0 }) {
    const doc = createDocument({ scrollHeight, viewportHeight })
    doc.documentElement.scrollTop = scrollTop
    doc.documentElement.rect = { top: 0, left: 0, width: 800, height: viewportHeight }
    const win = createWindow({ innerHeight: viewportHeight, innerWidth: 800 })
    return { doc, win }
}

describe('captureScroll', () => {
    test('records the ratio, sizes and a stable anchor', () => {
        const { doc, win } = rootPage({ scrollHeight: 3000, scrollTop: 1000 })
        doc.body.append(createElement('section', {
            id: 'sec-2',
            text: 'Начало второй секции',
            rect: { top: 0, left: 0, width: 800, height: 60 },
        }))

        const snapshot = captureScroll(doc, win)

        expect(snapshot.scrollTop).toBe(1000)
        expect(snapshot.scrollHeight).toBe(3000)
        expect(snapshot.viewportHeight).toBe(1000)
        expect(snapshot.ratio).toBe(0.5)
        expect(snapshot.anchor.id).toBe('sec-2')
        expect(snapshot.anchor.selector).toBe('#sec-2')
        expect(snapshot.anchor.offset).toBe(0)
        expect(snapshot.anchor.textPrefix.startsWith('Начало второй')).toBe(true)
    })

    test('a short page without scrolling has no position at all', () => {
        const { doc, win } = rootPage({ scrollHeight: 900, viewportHeight: 1000 })
        expect(captureScroll(doc, win)).toBeNull()
    })

    test('finds the scrolling container of a SPA instead of the window', () => {
        const doc = createDocument({ scrollHeight: 600, viewportHeight: 600 })
        doc.documentElement.rect = { top: 0, left: 0, width: 800, height: 600 }
        const win = createWindow({ innerHeight: 600, innerWidth: 800 })
        const scroller = addScrollable(doc, {
            scrollHeight: 4000,
            clientHeight: 600,
            rect: { top: 0, left: 0, width: 800, height: 600 },
        })
        scroller.scrollTop = 800
        doc.body.append(createElement('article', { text: 'Текст статьи в контейнере' }))

        const snapshot = captureScroll(doc, win)

        expect(snapshot.scrollTop).toBe(800)
        expect(snapshot.scrollHeight).toBe(4000)
        expect(snapshot.ratio).toBeCloseTo(800 / 3400, 5)
    })
})

describe('restoreScroll', () => {
    test('the anchor wins over the ratio', async () => {
        const { doc, win } = rootPage({ scrollHeight: 3000 })
        doc.body.append(createElement('section', {
            id: 'sec-2',
            text: 'Начало второй секции',
            rect: { top: 420, left: 0, width: 800, height: 60 },
        }))
        const saved = {
            scrollTop: 500,
            scrollHeight: 3000,
            viewportHeight: 1000,
            ratio: 0.5,
            anchor: { selector: '#sec-2', id: 'sec-2', textPrefix: 'Начало второй секции', offset: 10 },
            capturedAt: 1,
        }

        const result = await restoreScroll(doc, win, saved, { retryDelayMs: 0 })

        expect(result.restored).toBe(true)
        expect(result.step).toBe('anchor')
        expect(doc.documentElement.scrollTop).toBe(410)
    })

    test('falls back to a text fragment when the selector is gone', async () => {
        const { doc, win } = rootPage({ scrollHeight: 3000 })
        doc.body.append(createElement('p', {
            text: 'Уникальный фрагмент статьи',
            rect: { top: 900, left: 0, width: 800, height: 40 },
        }))
        const saved = {
            scrollTop: 500,
            scrollHeight: 3000,
            viewportHeight: 1000,
            ratio: 0.5,
            anchor: { selector: '#gone', id: null, textPrefix: 'Уникальный фрагмент', offset: 0 },
            capturedAt: 1,
        }

        const result = await restoreScroll(doc, win, saved, { retryDelayMs: 0 })

        expect(result.restored).toBe(true)
        expect(result.step).toBe('text')
        expect(doc.documentElement.scrollTop).toBe(900)
    })

    test('uses the saved pixel when the geometry still matches', async () => {
        const { doc, win } = rootPage({ scrollHeight: 3000 })
        const saved = {
            scrollTop: 750,
            scrollHeight: 3000,
            viewportHeight: 1000,
            ratio: 0.5,
            anchor: null,
            capturedAt: 1,
        }

        const result = await restoreScroll(doc, win, saved, { retryDelayMs: 0 })

        expect(result.restored).toBe(true)
        expect(result.step).toBe('pixel')
        expect(doc.documentElement.scrollTop).toBe(750)
    })

    test('falls back to the ratio when the page grew', async () => {
        const { doc, win } = rootPage({ scrollHeight: 9000 })
        const saved = {
            scrollTop: 500,
            scrollHeight: 3000,
            viewportHeight: 1000,
            ratio: 0.5,
            anchor: null,
            capturedAt: 1,
        }

        const result = await restoreScroll(doc, win, saved, { retryDelayMs: 0 })

        expect(result.restored).toBe(true)
        expect(result.step).toBe('ratio')
        expect(doc.documentElement.scrollTop).toBe(4000)
    })

    test('a wheel turn stops the correction at once', async () => {
        const { doc, win } = rootPage({ scrollHeight: 9000 })
        const saved = {
            scrollTop: 500,
            scrollHeight: 3000,
            viewportHeight: 1000,
            ratio: 0.5,
            anchor: null,
            capturedAt: 1,
        }

        const pending = restoreScroll(doc, win, saved, { retryDelayMs: 50 })
        win.dispatch('wheel')
        const result = await pending

        expect(result.restored).toBe(false)
        expect(result.reason).toBe('cancelled')
        expect(doc.documentElement.scrollTop).toBe(0)
    })

    test('gives up after three attempts and leaves the top of the page', async () => {
        const { doc, win } = rootPage({ scrollHeight: 9000 })
        Object.defineProperty(doc.documentElement, 'scrollTop', {
            get: () => 0,
            set: () => {},
            configurable: true,
        })
        const saved = {
            scrollTop: 500,
            scrollHeight: 3000,
            viewportHeight: 1000,
            ratio: 0.5,
            anchor: null,
            capturedAt: 1,
        }

        const result = await restoreScroll(doc, win, saved, { retryDelayMs: 0 })

        expect(result.restored).toBe(false)
        expect(result.reason).toBe('failed')
        expect(result.attempts).toBe(3)
        expect(doc.documentElement.scrollTop).toBe(0)
    })
})
