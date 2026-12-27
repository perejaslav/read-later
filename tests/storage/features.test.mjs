// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB ??= new IDBFactory()
globalThis.IDBKeyRange ??= /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, closeDb } = await import('../../modules/storage/db.js')
const repository = await import('../../modules/storage/repository.js')
const { packItem, unpackItem } = await import('../../modules/storage/sync.js')

const URL = 'https://example.com/a'

beforeEach(async () => {
    await closeDb()
    await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(DB_NAME)
        request.onsuccess = request.onerror = request.onblocked = () => resolve(undefined)
    })
})

describe('rename', () => {
    test('a typed title survives saving the page again and travels through Sync', async () => {
        const saved = /** @type {any} */ (await repository.saveLink({ url: URL, title: 'Page title' }))
        await repository.updateItem(saved.item.id, { title: '  Mine  ' })

        const again = /** @type {any} */ (await repository.saveLink({ url: URL, title: 'Page title v2' }))

        expect(again.item.title).toBe('Mine')
        const packed = /** @type {any} */ (packItem(again.item))
        expect(unpackItem(packed.key, packed.value)).toMatchObject({ title: 'Mine', titleEdited: true })
    })
})
