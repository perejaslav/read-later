// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { createChromeStorage } from '../fakes/chrome-storage.js'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const storage = createChromeStorage()
globalThis.chrome = /** @type {any} */ ({
    runtime: { id: 'ext-id' },
    permissions: {},
    storage: storage.chrome.storage,
})

const { DB_NAME, closeDb, withTx } = await import('../../modules/storage/db.js')
const { STORE } = await import('../../modules/storage/db.js')
const repository = await import('../../modules/storage/repository.js')
const { progressHandlers } = await import('../../background/progress.js')

const NOW = 1764000000000
const handlers = progressHandlers()

/**
 * @param {string} url
 * @returns {any}
 */
function senderFor (url) {
    return { id: 'ext-id', tab: { id: 7 }, url }
}

/**
 * @param {string} key
 * @returns {Promise<any>}
 */
async function readByKey (key) {
    return withTx([STORE.ITEMS], 'readonly', ctx => ctx.store(STORE.ITEMS).index('canonicalKey').get(key))
}

beforeEach(async () => {
    await closeDb()
    await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(DB_NAME)
        request.onsuccess = () => resolve(undefined)
        request.onerror = () => resolve(undefined)
        request.onblocked = () => resolve(undefined)
    })
})

describe('progress:update sender', () => {
    test('refuses a key that belongs to another origin', async () => {
        const result = await handlers['progress:update']({
            url: 'https://other.example/page',
            canonicalKey: 'https://other.example/page',
            progress: { scroll: { ratio: 0.4 }, video: null },
        }, senderFor('https://example.com/page'))

        expect(result.ok).toBe(false)
        expect(result.code).toBe('foreign-origin')
    })

    test('refuses a sender without a tab', async () => {
        const result = await handlers['progress:update']({
            url: 'https://example.com/page',
            progress: {},
        }, { id: 'ext-id', url: 'https://example.com/page' })

        expect(result.ok).toBe(false)
        expect(result.code).toBe('forbidden-sender')
    })
})

describe('progress:update write', () => {
    test('saves only the progress group of an archived record', async () => {
        const saved = await repository.savePage({
            url: 'https://example.com/article',
            title: 'Article',
            now: NOW,
            deviceId: 'dev',
        })
        await repository.setStatus(saved.item.id, 'archived', { now: NOW, deviceId: 'dev' })
        const before = await readByKey('https://example.com/article')

        const result = await handlers['progress:update']({
            url: 'https://example.com/article',
            canonicalKey: 'https://example.com/article',
            progress: {
                scroll: {
                    scrollTop: 400,
                    scrollHeight: 2000,
                    viewportHeight: 1000,
                    ratio: 0.4,
                    anchor: null,
                    capturedAt: NOW,
                },
                video: null,
                updatedAt: NOW,
            },
        }, senderFor('https://example.com/article?utm_source=feed'))

        expect(result.ok).toBe(true)
        expect(result.data.saved).toBe(true)

        const after = await readByKey('https://example.com/article')
        expect(after.status).toBe('archived')
        expect(after.versions.status).toEqual(before.versions.status)
        expect(after.progress.scroll.ratio).toBe(0.4)
        expect(after.versions.progress.c).toBe(before.versions.progress.c + 1)
    })

    test('a report without a video keeps the saved second', async () => {
        const url = 'https://video.example/watch'
        const video = { currentTime: 1800, duration: 3600, playbackRate: 1, mediaKey: '', at: NOW }
        await repository.savePage({ url, now: NOW, deviceId: 'dev', progress: { scroll: null, video, updatedAt: NOW } })

        await handlers['progress:update']({
            url,
            progress: { scroll: { scrollTop: 10, scrollHeight: 2000, viewportHeight: 1000, ratio: 0.01 }, video: null },
        }, senderFor(url))

        const item = await readByKey(url)
        expect(item.progress.video.currentTime).toBe(1800)
        expect(item.progress.scroll.ratio).toBe(0.01)
    })

    test('does not create a record for a page that was never saved', async () => {
        const result = await handlers['progress:update']({
            url: 'https://unknown.example/page',
            canonicalKey: 'https://unknown.example/page',
            progress: {
                scroll: {
                    scrollTop: 100,
                    scrollHeight: 2000,
                    viewportHeight: 1000,
                    ratio: 0.1,
                    anchor: null,
                    capturedAt: NOW,
                },
                video: null,
            },
        }, senderFor('https://unknown.example/page'))

        expect(result.ok).toBe(true)
        expect(result.data.saved).toBe(false)
        expect(await readByKey('https://unknown.example/page')).toBeUndefined()
    })

    test('writes at most once every few seconds', async () => {
        await repository.savePage({ url: 'https://rate.example/a', title: 'A', now: NOW, deviceId: 'dev' })

        const first = await handlers['progress:update']({
            url: 'https://rate.example/a',
            canonicalKey: 'https://rate.example/a',
            progress: { scroll: { scrollTop: 10, scrollHeight: 2000, viewportHeight: 1000, ratio: 0.01, anchor: null, capturedAt: NOW }, video: null },
        }, senderFor('https://rate.example/a'))

        const second = await handlers['progress:update']({
            url: 'https://rate.example/a',
            canonicalKey: 'https://rate.example/a',
            progress: { scroll: { scrollTop: 900, scrollHeight: 2000, viewportHeight: 1000, ratio: 0.9, anchor: null, capturedAt: NOW }, video: null },
        }, senderFor('https://rate.example/a'))

        expect(first.data.saved).toBe(true)
        expect(second.data.saved).toBe(false)
        expect(second.data.reason).toBe('throttled')
        const item = await readByKey('https://rate.example/a')
        expect(item.progress.scroll.ratio).toBe(0.01)
    })
})

describe('auto archive', () => {
    /**
     * @param {string} url
     * @param {number} ratio
     * @returns {Promise<any>}
     */
    async function reportReading (url, ratio) {
        return handlers['progress:update']({
            url,
            canonicalKey: url,
            progress: {
                scroll: {
                    scrollTop: Math.round(ratio * 1000),
                    scrollHeight: 2000,
                    viewportHeight: 1000,
                    ratio,
                    anchor: null,
                    capturedAt: NOW,
                },
                video: null,
            },
        }, senderFor(url))
    }

    test('keeps the record in the inbox by default even at 97%', async () => {
        await chrome.storage.local.set({ 'rl:settings': { autoArchive: false } })
        await repository.savePage({ url: 'https://auto.example/off', title: 'Off', now: NOW, deviceId: 'dev' })

        await reportReading('https://auto.example/off', 0.97)

        const item = await readByKey('https://auto.example/off')
        expect(item.status).toBe('inbox')
        expect(item.progress.scroll.ratio).toBe(0.97)
        expect(item.statusChangedAt).toBe(item.createdAt)
    })

    test('archives a reading record that reaches the threshold', async () => {
        await chrome.storage.local.set({ 'rl:settings': { autoArchive: true, autoArchiveThreshold: 95 } })
        await repository.savePage({ url: 'https://auto.example/on', title: 'On', now: NOW, deviceId: 'dev' })
        const before = await readByKey('https://auto.example/on')

        const result = await reportReading('https://auto.example/on', 0.96)

        expect(result.data.archived).toBe(true)
        const item = await readByKey('https://auto.example/on')
        expect(item.status).toBe('archived')
        expect(item.progress.scroll.ratio).toBe(0.96)
        expect(item.versions.status.c).toBe(before.versions.status.c + 1)
        expect(item.versions.metadata).toEqual(before.versions.metadata)
    })

    test('a video-only report does not archive by the old reading position', async () => {
        const url = 'https://auto.example/video'
        const scroll = { scrollTop: 970, scrollHeight: 2000, viewportHeight: 1000, ratio: 0.97, anchor: null, capturedAt: NOW }
        await chrome.storage.local.set({ 'rl:settings': { autoArchive: true, autoArchiveThreshold: 95 } })
        await repository.savePage({ url, now: NOW, deviceId: 'dev', progress: { scroll, video: null, updatedAt: NOW } })

        const result = await handlers['progress:update']({
            url, progress: { scroll: null, video: { currentTime: 5, duration: 100 } },
        }, senderFor(url))

        expect(result.data).toEqual({ saved: true, archived: false })
    })

    test('leaves a reading record below the threshold in the inbox', async () => {
        await chrome.storage.local.set({ 'rl:settings': { autoArchive: true, autoArchiveThreshold: 95 } })
        await repository.savePage({ url: 'https://auto.example/below', title: 'Below', now: NOW, deviceId: 'dev' })

        const result = await reportReading('https://auto.example/below', 0.94)

        expect(result.data.archived).toBe(false)
        const item = await readByKey('https://auto.example/below')
        expect(item.status).toBe('inbox')
        expect(item.progress.scroll.ratio).toBe(0.94)
    })
})

describe('progress:get', () => {
    test('returns the stored snapshot and whether the record exists', async () => {
        await repository.savePage({
            url: 'https://read.example/x',
            title: 'X',
            now: NOW,
            deviceId: 'dev',
            progress: {
                scroll: { scrollTop: 0, scrollHeight: 10, viewportHeight: 10, ratio: 0, anchor: null, capturedAt: NOW },
                video: null,
                updatedAt: NOW,
            },
        })

        const found = await handlers['progress:get']({ url: 'https://read.example/x?utm_campaign=1' }, senderFor('https://read.example/x'))
        const missing = await handlers['progress:get']({ url: 'https://read.example/none' }, senderFor('https://read.example/none'))

        expect(found.ok).toBe(true)
        expect(found.data.found).toBe(true)
        expect(found.data.progress.scroll).not.toBeNull()
        expect(missing.data.found).toBe(false)
        expect(missing.data.progress).toBeNull()
    })
})
