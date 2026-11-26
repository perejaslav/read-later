import { describe, expect, test } from 'bun:test'
import { canonicalizeUrl, youtubeVideoId, TRACKING_PARAMS } from './url.js'

describe('canonicalizeUrl', () => {
    test('rejects an empty value with the empty code', () => {
        expect(canonicalizeUrl('')).toEqual({
            ok: false,
            code: 'empty',
            message: expect.any(String),
        })
        expect(canonicalizeUrl('   ').code).toBe('empty')
        expect(canonicalizeUrl(null).code).toBe('empty')
    })

    test('rejects a value that is not an absolute URL', () => {
        expect(canonicalizeUrl('not a url').code).toBe('invalid')
        expect(canonicalizeUrl('/relative/path').code).toBe('invalid')
    })

    test('rejects dangerous and internal schemes', () => {
        for (const raw of ['javascript:alert(1)', 'file:///C:/secret.txt', 'chrome://extensions', 'about:blank']) {
            expect(canonicalizeUrl(raw)).toMatchObject({ ok: false, code: 'unsupported-scheme' })
        }
    })

    test('rejects URLs carrying credentials', () => {
        expect(canonicalizeUrl('https://user:pass@example.com/').code).toBe('credentials')
    })

    test('drops only utm_*, fbclid and gclid and sorts the rest', () => {
        const result = canonicalizeUrl('https://Example.com/Path?b=2&utm_source=mail&a=1&fbclid=xyz&gclid=abc&utm_medium=cpc#section-2')
        expect(result.ok).toBe(true)
        expect(result.canonicalKey).toBe('https://example.com/Path?a=1&b=2#section-2')
        expect(result.domain).toBe('example.com')
        expect(result.url).toBe('https://example.com/Path?b=2&a=1#section-2')
    })

    test('keeps significant query parameters and the hash', () => {
        const result = canonicalizeUrl('https://docs.example.org/page?id=42&page=3#install')
        expect(result.canonicalKey).toBe('https://docs.example.org/page?id=42&page=3#install')
    })

    test('does not merge http and https', () => {
        const http = canonicalizeUrl('http://example.com/a')
        const https = canonicalizeUrl('https://example.com/a')
        expect(http.canonicalKey).not.toBe(https.canonicalKey)
    })

    test('gives the same key for the same page with different tracking parameters', () => {
        const plain = canonicalizeUrl('https://example.com/article')
        const tracked = canonicalizeUrl('https://example.com/article?utm_source=newsletter&utm_campaign=x')
        expect(tracked.canonicalKey).toBe(plain.canonicalKey)
    })

    test('keeps a differing hash as a different route', () => {
        const one = canonicalizeUrl('https://example.com/app#/list')
        const two = canonicalizeUrl('https://example.com/app#/item/7')
        expect(one.canonicalKey).not.toBe(two.canonicalKey)
    })

    test('knows the tracking parameter list', () => {
        expect(TRACKING_PARAMS.has('utm_source')).toBe(true)
        expect(TRACKING_PARAMS.has('fbclid')).toBe(true)
        expect(TRACKING_PARAMS.has('gclid')).toBe(true)
        expect(TRACKING_PARAMS.has('id')).toBe(false)
    })
})

describe('youtubeVideoId', () => {
    test('reads the id from a watch URL', () => {
        expect(youtubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10')).toBe('dQw4w9WgXcQ')
    })

    test('reads the id from a short youtu.be URL', () => {
        expect(youtubeVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('dQw4w9WgXcQ')
    })

    test('reads the id from shorts and embed URLs', () => {
        expect(youtubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
        expect(youtubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    })

    test('returns null for other sites and broken values', () => {
        expect(youtubeVideoId('https://example.com/watch?v=dQw4w9WgXcQ')).toBeNull()
        expect(youtubeVideoId('https://www.youtube.com/feed/subscriptions')).toBeNull()
        expect(youtubeVideoId('nonsense')).toBeNull()
    })
})
