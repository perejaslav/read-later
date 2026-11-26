// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, STORE, closeDb, openDb, withTx } = await import('../../modules/storage/db.js')

const STORE_INDEXES = {
    items: ['canonicalKey', 'status', 'createdAt', 'updatedAt', 'lastOpenedAt', 'domain', 'syncState'],
    outbox: ['nextAt'],
    undo: ['expiresAt'],
    tombstones: ['deletedAt'],
    backup: [],
}

async function resetDb () {
    await closeDb()
    await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(DB_NAME)
        request.onsuccess = () => resolve(undefined)
        request.onerror = () => resolve(undefined)
        request.onblocked = () => resolve(undefined)
    })
}

beforeEach(async () => {
    await resetDb()
})

describe('openDb', () => {
    test('creates the read-later database with every store and index of v1', async () => {
        const db = await openDb()

        expect(db.name).toBe('read-later')
        expect(db.version).toBe(1)
        expect([...db.objectStoreNames].sort()).toEqual(['backup', 'items', 'outbox', 'tombstones', 'undo'])

        for (const [name, expected] of Object.entries(STORE_INDEXES)) {
            const tx = db.transaction(name, 'readonly')
            const indexes = [...tx.objectStore(name).indexNames].sort()
            expect({ name, indexes }).toEqual({ name, indexes: [...expected].sort() })
        }

        const items = db.transaction('items', 'readonly').objectStore('items')
        expect(items.keyPath).toBe('id')
        expect(items.index('canonicalKey').unique).toBe(true)

        const outbox = db.transaction('outbox', 'readonly').objectStore('outbox')
        expect(outbox.keyPath).toBe('seq')
        expect(outbox.autoIncrement).toBe(true)
    })

    test('reuses one connection', async () => {
        const first = await openDb()
        const second = await openDb()
        expect(second).toBe(first)
    })

    test('reports an unavailable database as a typed failure', async () => {
        const saved = globalThis.indexedDB
        await closeDb()
        // @ts-expect-error the test removes IndexedDB on purpose
        globalThis.indexedDB = undefined
        try {
            const failure = await openDb().then(() => null, error => error)
            expect(failure.ok).toBe(false)
            expect(failure.code).toBe('db-unavailable')
            expect(typeof failure.message).toBe('string')
        } finally {
            globalThis.indexedDB = saved
        }
    })
})

describe('withTx', () => {
    test('commits every write of one transaction and returns the callback value', async () => {
        const result = await withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
            await ctx.store(STORE.ITEMS).put({ id: 'a', canonicalKey: 'https://a.test/' })
            await ctx.store(STORE.OUTBOX).add({ kind: 'upsert', id: 'a', attempts: 0, nextAt: 1 })
            return 'done'
        })

        expect(result).toBe('done')

        const read = await withTx([STORE.ITEMS, STORE.OUTBOX], 'readonly', async ctx => ({
            item: await ctx.store(STORE.ITEMS).get('a'),
            jobs: await ctx.store(STORE.OUTBOX).getAll(),
        }))

        expect(read.item).toEqual({ id: 'a', canonicalKey: 'https://a.test/' })
        expect(read.jobs).toHaveLength(1)
        expect(read.jobs[0].seq).toBe(1)
    })

    test('aborts the whole transaction when the callback throws', async () => {
        const failure = await withTx([STORE.ITEMS, STORE.OUTBOX], 'readwrite', async ctx => {
            await ctx.store(STORE.ITEMS).put({ id: 'b' })
            throw new Error('second step failed')
        }).then(() => null, error => error)

        expect(failure).toBeTruthy()

        const counted = await withTx([STORE.ITEMS, STORE.OUTBOX], 'readonly', async ctx => ({
            items: await ctx.store(STORE.ITEMS).count(),
            jobs: await ctx.store(STORE.OUTBOX).count(),
        }))

        expect(counted).toEqual({ items: 0, jobs: 0 })
    })

    test('reads through an index', async () => {
        await withTx([STORE.ITEMS], 'readwrite', async ctx => {
            await ctx.store(STORE.ITEMS).put({ id: 'x', canonicalKey: 'https://x.test/' })
            await ctx.store(STORE.ITEMS).put({ id: 'y', canonicalKey: 'https://y.test/' })
        })

        const found = await withTx([STORE.ITEMS], 'readonly', async ctx =>
            ctx.store(STORE.ITEMS).index('canonicalKey').get('https://y.test/'))

        expect(found.id).toBe('y')
    })
})
