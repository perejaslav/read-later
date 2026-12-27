// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB ??= new IDBFactory()
globalThis.IDBKeyRange ??= /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, closeDb } = await import('../../modules/storage/db.js')
const repository = await import('../../modules/storage/repository.js')
const { suggest } = await import('../../background/omnibox.js')
const { packItem, unpackItem } = await import('../../modules/storage/sync.js')

const URL = 'https://example.com/a'

beforeEach(async () => {
    await closeDb()
    await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(DB_NAME)
        request.onsuccess = request.onerror = request.onblocked = () => resolve(undefined)
    })
})

describe('address bar search', () => {
    test('suggests saved pages with escaped text and leaves out the trash', async () => {
        await repository.saveLink({ url: URL, title: 'Rust <& Go>' })
        const binned = /** @type {any} */ (await repository.saveLink({ url: URL + '/b', title: 'Rust binned' }))
        await repository.setStatus(binned.item.id, 'trashed')

        expect(await suggest('rust')).toEqual([
            { content: URL, description: 'Rust &#60;&#38; Go&#62; <dim>example.com</dim>' },
        ])
    })
})

describe('folders', () => {
    test('renaming onto an existing name merges, and an empty name removes it', async () => {
        for (const [path, folder] of [['/1', 'Old'], ['/2', 'Kept']]) {
            const saved = /** @type {any} */ (await repository.saveLink({ url: URL + path }))
            await repository.updateItem(saved.item.id, { folder })
        }

        expect(await repository.renameFolder('Old', 'Kept')).toEqual({ ok: true, moved: 1 })
        expect(await repository.listFolders()).toMatchObject({ folders: [{ name: 'Kept', count: 2 }] })
        await repository.renameFolder('Kept', '')
        expect(await repository.listFolders()).toMatchObject({ folders: [], unfiled: 2 })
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
