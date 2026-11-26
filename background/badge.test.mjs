// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, closeDb } = await import('../modules/storage/db.js')
const repository = await import('../modules/storage/repository.js')
const { BADGE_LIMIT, badgeText, refreshBadge } = await import('./badge.js')

const NOW = 1764000000000

/** @type {string[]} */
let badges = []

beforeEach(async () => {
    await closeDb()
    await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(DB_NAME)
        request.onsuccess = () => resolve(undefined)
        request.onerror = () => resolve(undefined)
        request.onblocked = () => resolve(undefined)
    })
    badges = []
    globalThis.chrome = /** @type {any} */ ({
        runtime: { id: 'testid', getURL: path => `chrome-extension://testid/${path}` },
        action: {
            setBadgeText: async (/** @type {any} */ options) => {
                badges.push(options.text)
            },
            setBadgeBackgroundColor: async () => {},
            setTitle: async () => {},
        },
    })
})

describe('badgeText', () => {
    test('shows the queue size and nothing when the queue is empty', () => {
        expect(badgeText(0)).toBe('')
        expect(badgeText(1)).toBe('1')
        expect(badgeText(BADGE_LIMIT)).toBe('99')
    })

    test('caps the number at 99+', () => {
        expect(badgeText(BADGE_LIMIT + 1)).toBe('99+')
        expect(badgeText(4321)).toBe('99+')
    })
})

describe('refreshBadge', () => {
    test('counts the inbox only, not the archive or the trash', async () => {
        const first = await repository.savePage({ url: 'https://example.com/a', now: NOW, deviceId: 'dev' })
        const second = await repository.savePage({ url: 'https://example.com/b', now: NOW + 1, deviceId: 'dev' })
        await repository.setStatus(second.item.id, 'archived', { now: NOW + 2, deviceId: 'dev' })
        const third = await repository.savePage({ url: 'https://example.com/c', now: NOW + 3, deviceId: 'dev' })
        await repository.setStatus(third.item.id, 'trashed', { now: NOW + 4, deviceId: 'dev' })
        expect(first.ok).toBe(true)

        const text = await refreshBadge()

        expect(text).toBe('1')
        expect(badges.at(-1)).toBe('1')
    })

    test('clears the badge when the queue is empty', async () => {
        const text = await refreshBadge()

        expect(text).toBe('')
        expect(badges.at(-1)).toBe('')
    })
})
