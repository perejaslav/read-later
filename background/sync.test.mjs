// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { closeDb } = await import('../modules/storage/db.js')
const { newItem } = await import('../modules/domain/item.js')
const { recordVersion } = await import('../modules/storage/merge.js')
const repository = await import('../modules/storage/repository.js')
const { setSettings } = await import('../modules/storage/settings.js')
const sync = await import('../modules/storage/sync.js')
const { RETRY_ALARM, handleAlarm } = await import('./alarms.js')
const { reconcileOnce } = await import('./reconcile.js')
const { createHandlers } = await import('./handlers.js')
const { createSyncWorld } = await import('../tests/fakes/sync-world.js')

const NOW = 1764000000000

/** @type {any[]} */
const messages = []

const world = createSyncWorld()
const device = world.device('laptop')
device.chrome.runtime = /** @type {any} */ ({
    id: 'read-later-test',
    sendMessage: async (/** @type {any} */ message) => { messages.push(message) },
})
globalThis.chrome = /** @type {any} */ (device.chrome)

// The module under test registers its listeners while the worker starts.
await import('./sync.js')

/**
 * @param {string} url
 */
async function remoteItem (url) {
    const item = await newItem({ url, title: 'Remote page', now: NOW, deviceId: 'phone' })
    const packed = sync.packItem(item)
    if (!packed.ok) throw new Error('the sample record should fit')
    return { item, key: packed.key, value: packed.value }
}

beforeEach(async () => {
    await closeDb()
    globalThis.indexedDB = new IDBFactory()
    world.reset()
    messages.length = 0
})

describe('the worker and Chrome Sync', () => {
    test('a remote record arrives through storage.onChanged and the pages hear about it', async () => {
        const { item, key, value } = await remoteItem('https://example.com/from-phone')

        world.remoteSet({ [key]: value })
        await world.settle()

        const stored = await repository.getItem(item.id)
        expect(stored.ok).toBe(true)
        if (stored.ok) {
            expect(stored.item?.title).toBe('Remote page')
            expect(stored.item?.syncState).toBe('synced')
        }
        expect(messages).toContainEqual({
            type: 'items:changed',
            payload: { scope: 'all' },
        })
    })

    test('a remote deletion marker removes the record and tells the pages', async () => {
        const { item, key, value } = await remoteItem('https://example.com/remote-delete')
        world.remoteSet({ [key]: value })
        await world.settle()
        expect((await repository.listItems({ now: NOW })).total).toBe(1)
        messages.length = 0

        const marker = {
            id: item.id,
            generation: item.generation,
            version: recordVersion(item),
            deletedAt: NOW + 1000,
        }
        world.remoteSet({ [`t:${item.id}`]: marker })
        await world.settle()

        expect((await repository.listItems({ now: NOW })).total).toBe(0)
        expect(messages).toContainEqual({
            type: 'items:changed',
            payload: { scope: 'all' },
        })
    })

    test('the retry alarm pushes what the outbox holds', async () => {
        const saved = await repository.saveLink({ url: 'https://example.com/alarm', now: NOW, deviceId: 'laptop' })
        expect(saved.ok).toBe(true)

        await handleAlarm({ name: RETRY_ALARM })

        expect(Object.keys(world.dumpSync())).toEqual([`i:${saved.item?.id}`])
    })

    test('a useless change event changes nothing', async () => {
        await handleAlarm({ name: RETRY_ALARM })

        world.remoteSet({ 'x:unknown': { id: 'unknown' } })
        await world.settle()

        expect((await repository.listItems({ now: NOW })).total).toBe(0)
        expect(messages).toHaveLength(0)
    })

    test('a turned-off sync ignores remote changes and keeps the local work', async () => {
        const saved = await repository.saveLink({ url: 'https://example.com/off', now: NOW, deviceId: 'laptop' })
        expect(saved.ok).toBe(true)
        await setSettings({ syncEnabled: false })

        const { key, value } = await remoteItem('https://example.com/ignored')
        world.remoteSet({ [key]: value })
        await world.settle()

        expect((await repository.listItems({ now: NOW })).total).toBe(1)
        expect((await sync.syncStatus({ now: NOW })).state).toBe('disabled')
        expect(world.dumpSync()[`i:${saved.item?.id}`]).toBeUndefined()

        // Turning sync on takes what was ignored.
        await createHandlers()['settings:set']({ patch: { syncEnabled: true } })
        expect((await repository.listItems({ now: NOW })).total).toBe(2)
        expect(messages).toContainEqual({ type: 'items:changed', payload: { scope: 'all' } })
    })

    test('the worker catches up once per browser session, "sync now" does it always', async () => {
        /** @type {Record<string, any>} */
        const session = {}
        const storage = /** @type {any} */ (device.chrome.storage)
        storage.session = {
            get: async (/** @type {string} */ key) => ({ [key]: session[key] }),
            set: async (/** @type {any} */ values) => { Object.assign(session, values) },
        }
        // The other device writes without an event, as if this one were off.
        const add = async (/** @type {string} */ url) => {
            const { key, value } = await remoteItem(url)
            await device.chrome.storage.sync.set({ [key]: value })
        }
        const total = async () => (await repository.listItems({ now: NOW })).total

        await add('https://example.com/missed-1')
        await reconcileOnce()
        expect(await total()).toBe(1)

        await add('https://example.com/missed-2')
        await reconcileOnce()
        expect(await total()).toBe(1)
        await createHandlers()['sync:now']({})
        expect(await total()).toBe(2)
    })
})
