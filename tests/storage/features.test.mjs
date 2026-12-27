// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB ??= new IDBFactory()
globalThis.IDBKeyRange ??= /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, closeDb } = await import('../../modules/storage/db.js')
const repository = await import('../../modules/storage/repository.js')
const { backupIfDue } = await import('../../background/backup.js')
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

describe('weekly backup', () => {
    test('writes a file when a week has passed, and not sooner', async () => {
        const real = globalThis.chrome
        const stored = { 'rl:settings': { autoBackup: true } }
        const files = /** @type {any[]} */ ([])
        globalThis.chrome = /** @type {any} */ ({
            storage: { local: {
                get: async key => ({ [key]: stored[key] }),
                set: async values => Object.assign(stored, values),
            } },
            downloads: { download: async file => files.push(file) },
        })
        try {
            await repository.saveLink({ url: URL, title: 'Kept' })
            const day = 24 * 60 * 60 * 1000

            expect(await backupIfDue({ now: 100 * day })).toBe(true)
            expect(await backupIfDue({ now: 106 * day })).toBe(false)
            expect(await backupIfDue({ now: 107 * day })).toBe(true)
            expect(decodeURIComponent(files[0].url)).toContain('"title":"Kept"')
        } finally {
            globalThis.chrome = real
        }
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

describe('reading time', () => {
    test('filters by minutes left; a record of unknown length never matches', async () => {
        await repository.savePage({ url: URL + '/short', words: 900 })
        await repository.savePage({ url: URL + '/long', words: 4000 })
        await repository.saveLink({ url: URL + '/unknown' })
        const urls = async query => (/** @type {any} */ (await repository.listItems(query))).items.map(item => item.url)

        expect(await urls({ filter: 'short' })).toEqual([URL + '/short'])
        expect(await urls({ time: 'long' })).toEqual([URL + '/long'])
    })
})
