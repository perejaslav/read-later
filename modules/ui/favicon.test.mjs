import { describe, expect, test } from 'bun:test'
import { faviconUrl, letterFor, letterUrl } from './favicon.js'

describe('letterFor', () => {
    test('uses the first letter of the host', () => {
        expect(letterFor('https://example.com/article')).toBe('E')
        expect(letterFor('https://www.wikipedia.org/')).toBe('W')
        expect(letterFor('http://sub.example.org:8080/x')).toBe('S')
    })

    test('skips the www prefix so two sites with one letter differ', () => {
        expect(letterFor('https://www.example.com/')).toBe('E')
    })

    test('falls back to a question mark for a URL without a host', () => {
        expect(letterFor('not a url')).toBe('?')
        expect(letterFor('')).toBe('?')
    })
})

describe('faviconUrl', () => {
    test('asks Chrome for the cached favicon and encodes the page URL', () => {
        const calls = []
        globalThis.chrome = /** @type {any} */ ({
            runtime: {
                getURL: path => {
                    calls.push(path)
                    return `chrome-extension://test${path}`
                },
            },
        })

        const url = faviconUrl('https://example.com/a?b=1&c=2', 32)

        expect(calls).toHaveLength(1)
        expect(calls[0].startsWith('/_favicon/?')).toBe(true)
        expect(calls[0]).toContain('pageUrl=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1%26c%3D2')
        expect(calls[0]).toContain('size=32')
        expect(url.startsWith('chrome-extension://test/_favicon/?')).toBe(true)
    })

    test('never leaves the extension for an icon', () => {
        delete globalThis.chrome
        const url = faviconUrl('https://example.com/', 16)
        expect(url.startsWith('data:image/svg+xml')).toBe(true)
        expect(url).not.toContain('gstatic')
        expect(url).not.toContain('google')
    })
})

describe('letterUrl', () => {
    test('is an inline SVG with the first letter, not a request', () => {
        const url = letterUrl('https://example.com/')

        expect(url.startsWith('data:image/svg+xml,')).toBe(true)
        expect(decodeURIComponent(url)).toContain('>E<')
        expect(url).not.toContain('gstatic')
    })
})
