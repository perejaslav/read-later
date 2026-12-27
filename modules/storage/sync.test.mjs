// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { STORE, closeDb, withTx } = await import('./db.js')
const repository = await import('./repository.js')
const sync = await import('./sync.js')
const { createSyncWorld } = await import('../../tests/fakes/sync-world.js')

const NOW = 1764000000000
const HOUR = 60 * 60 * 1000

let world = createSyncWorld()
/** @type {ReturnType<typeof world.device>} */
let device

/** Each virtual device gets its own IndexedDB, as a real one would. */
const factories = new Map()

/**
 * @param {string} name
 * @returns {IDBFactory}
 */
function factoryFor (name) {
    if (!factories.has(name)) factories.set(name, new IDBFactory())
    return /** @type {IDBFactory} */ (factories.get(name))
}

/**
 * @param {string} name
 */
async function useDevice (name) {
    await closeDb()
    globalThis.indexedDB = factoryFor(name)
    device = world.device(name)
    globalThis.chrome = /** @type {any} */ (device.chrome)
    return device
}

/**
 * @param {string} store
 * @returns {Promise<any[]>}
 */
async function dump (store) {
    return withTx([store], 'readonly', ctx => ctx.store(store).getAll())
}

/**
 * @param {string} url
 * @param {{title?: string, progress?: any, folder?: string}} [options]
 */
async function seed (url, { title = 'Page', progress, folder = '' } = {}) {
    const result = await repository.savePage({ url, title, progress, now: NOW, deviceId: 'laptop' })
    if (!result.ok) throw new Error(result.message)
    if (folder === '') return result.item

    const updated = await repository.updateItem(result.item.id, { folder }, { now: NOW, deviceId: 'laptop' })
    if (!updated.ok) throw new Error(updated.message)
    return updated.item
}

/**
 * Every key of the mirror as a change event, the way a freshly opened device
 * gets the state Chrome already holds.
 * @returns {Record<string, {newValue: unknown}>}
 */
function fullPull () {
    return Object.fromEntries(
        Object.entries(world.dumpSync()).map(([key, value]) => [key, { newValue: value }])
    )
}

beforeEach(async () => {
    await closeDb()
    factories.clear()
    world = createSyncWorld()
    await useDevice('laptop')
})

describe('packItem', () => {
    test('packs a record into a compact entry and drops the text anchor', async () => {
        const item = await seed('https://example.com/long', {
            title: 'A long read',
            folder: 'Reading',
            progress: {
                scroll: {
                    scrollTop: 420,
                    scrollHeight: 2000,
                    viewportHeight: 800,
                    ratio: 0.42,
                    anchor: { selector: '#chapter-2', id: 'chapter-2', textPrefix: 'второй абзац', offset: 12 },
                    capturedAt: NOW,
                },
                video: null,
                updatedAt: NOW,
            },
        })

        const packed = sync.packItem(item)
        expect(packed.ok).toBe(true)
        if (!packed.ok) return

        const bytes = new TextEncoder().encode(packed.key + JSON.stringify(packed.value)).length
        expect(packed.bytes).toBe(bytes)
        expect(bytes).toBeLessThanOrEqual(8192)
        expect(packed.key).toBe(`i:${item.id}`)
        expect(packed.value.fd).toBe('Reading')

        const back = sync.unpackItem(packed.key, packed.value)
        expect(back).not.toBeNull()
        if (!back) return
        expect(back.url).toBe(item.url)
        expect(back.title).toBe('A long read')
        expect(back.folder).toBe('Reading')
        expect(back.status).toBe('inbox')
        expect(back.versions).toEqual(item.versions)
        expect(back.progress.scroll?.ratio).toBe(0.42)
        expect(back.progress.scroll?.scrollTop).toBe(420)
        expect(back.progress.scroll?.anchor).toBeNull()
    })

    test('refuses a record larger than one key and says why', async () => {
        const item = await seed('https://example.com/huge')
        const packed = sync.packItem({ ...item, title: 'x'.repeat(9000) })

        expect(packed).toEqual({ ok: false, reason: 'too-large', bytes: expect.any(Number) })
    })

    test('an old entry without fd has no folder at all, not an empty one', () => {
        const base = {
            v: 1,
            id: 'a'.repeat(64),
            u: 'https://example.com/a',
            k: 'https://example.com/a',
            st: 'inbox',
            vs: { st: [1, 'd'], md: [1, 'd'], pr: [1, 'd'] },
        }

        const old = sync.unpackItem(`i:${base.id}`, base)
        expect(old).not.toBeNull()
        expect('folder' in old).toBe(false)

        const withFolder = sync.unpackItem(`i:${base.id}`, { ...base, fd: 'Work' })
        expect(withFolder.folder).toBe('Work')

        const empty = sync.unpackItem(`i:${base.id}`, { ...base, fd: '' })
        expect(empty.folder).toBe('')
    })

    test('ignores an entry that is not a record of this version', () => {
        expect(sync.unpackItem('i:abc', { v: 2, id: 'abc' })).toBeNull()
        expect(sync.unpackItem('x:abc', { v: 1, id: 'abc' })).toBeNull()
    })
})

describe('syncNow', () => {
    test('writes the record, marks it synced and reports the status', async () => {
        const item = await seed('https://example.com/one')
        expect((await sync.syncStatus({ now: NOW })).state).toBe('pending')

        const pass = await sync.syncNow({ now: NOW })

        expect(pass.started).toBe(true)
        expect(Object.keys(world.dumpSync())).toEqual([`i:${item.id}`])

        const status = await sync.syncStatus({ now: NOW })
        expect(status.state).toBe('synced')
        expect(status.pending).toBe(0)
        expect(status.lastAt).toBe(NOW)
        expect(status.bytesInUse).toBeGreaterThan(0)

        const stored = await repository.getItem(item.id)
        expect(stored.ok).toBe(true)
        if (stored.ok && stored.item) expect(stored.item.syncState).toBe('synced')
    })

    test('pushes at most 20 keys per pass and keeps the rest in order', async () => {
        for (let index = 0; index < 25; index += 1) {
            await seed(`https://example.com/page-${index}`)
        }

        const first = await sync.syncNow({ now: NOW })
        expect(Object.keys(world.dumpSync())).toHaveLength(20)
        expect(first.pending).toBe(5)

        const second = await sync.syncNow({ now: NOW })
        expect(second.pending).toBe(0)
        expect(Object.keys(world.dumpSync())).toHaveLength(25)
    })

    test('keeps the record waiting when the network is gone', async () => {
        const item = await seed('https://example.com/offline')
        device.failSync('set', new Error('network error: offline'))

        const pass = await sync.syncNow({ now: NOW })
        expect(pass.pending).toBe(1)

        const kept = await repository.getItem(item.id)
        expect(kept.ok).toBe(true)
        if (kept.ok && kept.item) {
            expect(kept.item.syncState).toBe('pending')
            expect(kept.item.syncReason).toBe('offline')
        }

        const status = await sync.syncStatus({ now: NOW })
        expect(status.state).toBe('pending')
        expect(status.pending).toBe(1)

        const retry = await sync.syncNow({ now: NOW + 10 * 60 * 1000 })
        expect(retry.pending).toBe(0)
        expect(world.dumpSync()[`i:${item.id}`]).toBeDefined()
    })

    test('a quota error leaves the record and reports the state of the store', async () => {
        const item = await seed('https://example.com/quota')
        device.failSync('set', new Error('QUOTA_BYTES quota exceeded'))

        await sync.syncNow({ now: NOW })

        const kept = await repository.getItem(item.id)
        expect(kept.ok).toBe(true)
        if (kept.ok && kept.item) {
            expect(kept.item.syncState).toBe('pending')
            expect(kept.item.syncReason).toBe('quota')
        }
        expect((await sync.syncStatus({ now: NOW })).state).toBe('error')

        world.remoteSet({ 'i:note': { hello: 'world' } })
        const expected = new TextEncoder().encode(JSON.stringify({ 'i:note': { hello: 'world' } })).length
        expect((await sync.syncStatus({ now: NOW })).bytesInUse).toBe(expected)
    })

    test('keeps a part of the quota for markers instead of filling the store with records', async () => {
        const filler = 'x'.repeat(86800)
        world.remoteSet({ 'i:filler': { blob: filler } })
        const fillerBytes = new TextEncoder().encode(JSON.stringify({ 'i:filler': { blob: filler } })).length
        expect(fillerBytes).toBeLessThan(sync.SYNC_QUOTA_BYTES * (1 - sync.SYNC_RESERVE_RATIO))

        const item = await seed('https://example.com/nearly-full')
        const pass = await sync.syncNow({ now: NOW })

        expect(pass.pending).toBe(1)
        expect(world.dumpSync()[`i:${item.id}`]).toBeUndefined()
        expect((await sync.syncStatus({ now: NOW })).state).toBe('error')
    })

    test('a full store still takes updates and deletions, which free space for the waiting records', async () => {
        const renamed = await seed('https://example.com/renamed')
        const removed = await seed('https://example.com/removed')
        await sync.syncNow({ now: NOW })
        const used = JSON.stringify(world.dumpSync()).length
        world.remoteSet({ 'i:filler': { blob: 'x'.repeat(87000 - used) } })

        // More waiting records than one pass handles, all older than the rest.
        const waiting = []
        for (let index = 0; index <= sync.SYNC_BATCH_SIZE; index += 1) {
            waiting.push(await seed(`https://example.com/waiting-${index}`))
        }
        await repository.updateItem(renamed.id, { title: 'Renamed' }, { now: NOW, deviceId: 'laptop' })
        await repository.deleteForever([removed.id], { now: NOW })

        await sync.syncNow({ now: NOW })
        expect(world.dumpSync()[`i:${renamed.id}`].t).toBe('Renamed')
        expect(world.dumpSync()[`t:${removed.id}`]).toBeDefined()
        expect(world.dumpSync()[`i:${removed.id}`]).toBeUndefined()
        expect(world.dumpSync()[`i:${waiting[0].id}`]).toBeUndefined()
        expect((await sync.syncStatus({ now: NOW })).state).toBe('error')

        world.remoteRemove('i:filler')
        await sync.syncNow({ now: NOW })
        expect((await sync.syncNow({ now: NOW })).pending).toBe(0)
        expect(world.dumpSync()[`i:${waiting[0].id}`]).toBeDefined()
    })

    test('keeps a record that does not fit the key locally, with its URL', async () => {
        const item = await seed('https://example.com/too-large-title', {
            title: 'x'.repeat(9000),
        })

        const pass = await sync.syncNow({ now: NOW })

        expect(pass.pending).toBe(0)
        expect(world.dumpSync()[`i:${item.id}`]).toBeUndefined()

        const kept = await repository.getItem(item.id)
        expect(kept.ok).toBe(true)
        if (kept.ok && kept.item) {
            expect(kept.item.url).toBe('https://example.com/too-large-title')
            expect(kept.item.syncState).toBe('local')
            expect(kept.item.syncReason).toBe('too-large')
        }
    })

    test('stops at 512 records and moves the waiting one when a slot frees', async () => {
        /** @type {Record<string, unknown>} */
        const filler = {}
        for (let index = 0; index < sync.SYNC_MAX_ITEMS; index += 1) {
            filler[`i:${String(index).padStart(3, '0')}`] = { v: 1, id: String(index).padStart(3, '0') }
        }
        world.remoteSet(filler)

        const item = await seed('https://example.com/too-many')
        const pass = await sync.syncNow({ now: NOW })
        expect(pass.pending).toBe(1)
        expect(world.dumpSync()[`i:${item.id}`]).toBeUndefined()

        world.remoteRemove('i:000')
        const retry = await sync.syncNow({ now: NOW + 60 * 1000 })
        expect(retry.pending).toBe(0)
        expect(world.dumpSync()[`i:${item.id}`]).toBeDefined()
    })

    test('counts the writes of the hour and stops at the Chrome limit', async () => {
        device.local.keys[sync.SYNC_META_KEY] = {
            lastAt: null,
            windowStart: NOW,
            writes: sync.SYNC_MAX_WRITES_PER_HOUR - 1,
            state: 'pending',
        }
        await seed('https://example.com/hour-1')
        await seed('https://example.com/hour-2')
        await seed('https://example.com/hour-3')

        const pass = await sync.syncNow({ now: NOW })

        expect(pass.pending).toBe(2)
        expect(Object.keys(world.dumpSync()).filter(key => key.startsWith('i:'))).toHaveLength(1)
    })

    test('a restarted worker finds the outbox in the database', async () => {
        const item = await seed('https://example.com/restart')
        const restarted = await import(`./sync.js?after-restart=${NOW}`)

        const pass = await restarted.syncNow({ now: NOW })

        expect(pass.pending).toBe(0)
        expect(world.dumpSync()[`i:${item.id}`]).toBeDefined()
    })
})

describe('purgeRemoteTombstones', () => {
    test('removes only the markers past 90 days', async () => {
        const DAY = 24 * HOUR
        const marker = (id, age) => ({ id, generation: 1, version: { c: 1, d: 'x' }, deletedAt: NOW - age * DAY })
        world.remoteSet({ 't:old': marker('old', 91), 't:fresh': marker('fresh', 89), 'i:record': { v: 1 } })

        expect(await sync.purgeRemoteTombstones({ now: NOW })).toBe(1)
        expect(Object.keys(world.dumpSync()).sort()).toEqual(['i:record', 't:fresh'])
    })
})

describe('pullRemote', () => {
    test('takes the records and deletions missed while the device was away, once', async () => {
        const kept = await seed('https://example.com/kept')
        const removed = await seed('https://example.com/removed')
        await sync.syncNow({ now: NOW })
        await useDevice('phone')
        expect((await sync.pullRemote({ now: NOW })).changed).toBe(2)
        expect((await sync.syncStatus({ now: NOW })).state).toBe('synced')

        await useDevice('laptop')
        await repository.deleteForever([removed.id], { now: NOW + 1 })
        await repository.setStatus(kept.id, 'archived', { now: NOW + 1, deviceId: 'laptop' })
        await sync.syncNow({ now: NOW + 1 })

        await useDevice('phone')
        const own = await seed('https://example.com/phone-only')
        expect(await sync.pullRemote({ now: NOW + 2 })).toEqual({ ok: true, changed: 2, deleted: 1 })
        expect((await repository.getItem(kept.id)).item?.status).toBe('archived')
        expect((await repository.getItem(removed.id)).item).toBeNull()
        // A record the cloud does not have yet is waiting, not deleted.
        expect((await repository.getItem(own.id)).item).not.toBeNull()
        expect(await dump(STORE.OUTBOX)).toHaveLength(1)
        expect((await sync.pullRemote({ now: NOW + 3 })).changed).toBe(0)
    })

    test('does not bring back a deletion or an edit that is still waiting here', async () => {
        const removed = await seed('https://example.com/waiting-delete')
        const edited = await seed('https://example.com/waiting-edit')
        await sync.syncNow({ now: NOW })
        await repository.deleteForever([removed.id], { now: NOW + 1 })
        await repository.updateItem(edited.id, { title: 'Mine' }, { now: NOW + 1, deviceId: 'laptop' })

        await sync.pullRemote({ now: NOW + 2 })
        expect((await repository.getItem(removed.id)).item).toBeNull()
        expect((await repository.getItem(edited.id)).item?.title).toBe('Mine')
        expect((await sync.syncNow({ now: NOW + 2 })).pending).toBe(0)
        expect(world.dumpSync()[`i:${removed.id}`]).toBeUndefined()
        expect(world.dumpSync()[`i:${edited.id}`].t).toBe('Mine')
    })

    test('an old "only local" marker does not detach a record shared again', async () => {
        const item = await seed('https://example.com/shared-again')
        await repository.updateItem(item.id, { localOnly: true }, { now: NOW, deviceId: 'laptop' })
        await sync.syncNow({ now: NOW })
        const marker = world.dumpSync()[`d:${item.id}`]
        await repository.updateItem(item.id, { localOnly: false }, { now: NOW + 1, deviceId: 'laptop' })

        await sync.pullRemote({ now: NOW + 1 })
        expect((await repository.getItem(item.id)).item?.localOnly).toBe(false)
        await sync.syncNow({ now: NOW + 1 })
        expect(world.dumpSync()[`i:${item.id}`]).toBeDefined()
        expect(world.dumpSync()[`d:${item.id}`]).toBeUndefined()

        // Older versions left the marker next to the record.
        world.remoteSet({ [`d:${item.id}`]: marker })
        await sync.pullRemote({ now: NOW + 2 })
        expect((await repository.getItem(item.id)).item?.localOnly).toBe(false)
    })

    test('a storage error is reported and not taken for a finished pass', async () => {
        device.failSync('get')
        expect((await sync.pullRemote({ now: NOW })).ok).toBe(false)
        expect((await sync.syncStatus({ now: NOW })).lastAt).toBeNull()
    })
})

describe('two devices', () => {
    test('a deletion reaches the other device and its marker stays', async () => {
        const item = await seed('https://example.com/deleted')
        await sync.syncNow({ now: NOW })
        const mirror = world.dumpSync()

        await useDevice('phone')
        await sync.handleRemoteChanges(fullPull())
        expect((await repository.listItems({ now: NOW })).total).toBe(1)

        await useDevice('laptop')
        await repository.deleteForever([item.id], { now: NOW + 1000 })
        await sync.syncNow({ now: NOW + 1000 })

        const marker = world.dumpSync()[`t:${item.id}`]
        expect(marker).toBeDefined()
        expect(marker.generation).toBe(item.generation)
        expect(world.dumpSync()[`i:${item.id}`]).toBeUndefined()

        await useDevice('phone')
        await sync.handleRemoteChanges({ [`t:${item.id}`]: { newValue: marker } })
        expect((await repository.listItems({ now: NOW })).total).toBe(0)
        expect(await dump(STORE.TOMBSTONES)).toHaveLength(1)

        // An old record of the same generation must not bring it back.
        await sync.handleRemoteChanges({ [`i:${item.id}`]: { newValue: mirror[`i:${item.id}`] } })
        expect((await repository.listItems({ now: NOW })).total).toBe(0)
    })

    test('the same message twice changes nothing the second time', async () => {
        const item = await seed('https://example.com/repeat')
        await sync.syncNow({ now: NOW })
        const changes = fullPull()

        await useDevice('phone')
        const first = await sync.handleRemoteChanges(changes)
        expect(first.changed).toBe(1)
        const once = (await repository.listItems({ now: NOW })).items

        const second = await sync.handleRemoteChanges(changes)
        expect(second.changed).toBe(0)
        const twice = (await repository.listItems({ now: NOW })).items
        expect(twice).toEqual(once)
        expect(twice[0].id).toBe(item.id)
    })

    test('an old 1.0.0 client rewriting the record without fd does not erase the folder', async () => {
        const item = await seed('https://example.com/old-client', { folder: 'Keep me' })
        await sync.syncNow({ now: NOW })

        const key = `i:${item.id}`
        const mirror = structuredClone(world.dumpSync()[key])
        delete mirror.fd
        delete mirror.fv
        mirror.t = 'Title from the old client'
        mirror.vs.md = [mirror.vs.md[0] + 1, 'old-client']
        world.remoteSet({ [key]: mirror })

        await sync.handleRemoteChanges({ [key]: { newValue: mirror } })

        const local = await repository.getItem(item.id)
        expect(local.ok).toBe(true)
        if (!local.ok || !local.item) return
        expect(local.item.title).toBe('Title from the old client')
        expect(local.item.folder).toBe('Keep me')
        expect(local.item.syncState).toBe('pending')
        expect(await dump(STORE.OUTBOX)).toHaveLength(1)

        // A third, clean device sees the legacy overwrite before it is repaired.
        await useDevice('third')
        await sync.handleRemoteChanges(fullPull())
        expect((await repository.getItem(item.id)).item?.folder).toBeUndefined()

        await useDevice('laptop')
        await sync.handleRemoteChanges({ [key]: { newValue: mirror } })
        expect(await dump(STORE.OUTBOX)).toHaveLength(1)
        device.failSync('set', new Error('network error: offline'))
        expect((await sync.syncNow({ now: NOW })).pending).toBe(1)
        expect((await sync.syncNow({ now: NOW + HOUR })).pending).toBe(0)
        expect(world.dumpSync()[key].fd).toBe('Keep me')
        expect(world.dumpSync()[key].t).toBe('Title from the old client')

        await useDevice('third')
        await sync.handleRemoteChanges(fullPull())
        expect((await repository.getItem(item.id)).item?.folder).toBe('Keep me')
        expect(await dump(STORE.OUTBOX)).toHaveLength(0)
        expect((await sync.handleRemoteChanges(fullPull())).changed).toBe(0)
        expect((await sync.syncNow({ now: NOW + HOUR })).started).toBe(false)
    })

    test('parallel folder and title updates converge without a repair loop', async () => {
        const item = await seed('https://example.com/parallel', { folder: 'Initial' })
        const key = `i:${item.id}`
        await sync.syncNow({ now: NOW })
        await useDevice('phone')
        await sync.handleRemoteChanges(fullPull())
        await repository.updateItem(item.id, { title: 'New title' }, { now: NOW + 1, deviceId: 'phone' })
        await useDevice('laptop')
        await repository.updateItem(item.id, { folder: 'New folder' }, { now: NOW + 1, deviceId: 'laptop' })
        await sync.syncNow({ now: NOW + 1 })
        await useDevice('phone')
        // Deliberately send a title edit without consuming the folder event first.
        await sync.syncNow({ now: NOW + 1 })
        await useDevice('laptop')
        await sync.handleRemoteChanges(fullPull())
        expect((await sync.syncNow({ now: NOW + HOUR })).pending).toBe(0)
        expect(world.dumpSync()[key].fd).toBe('New folder')
        expect(world.dumpSync()[key].t).toBe('New title')
        await useDevice('phone')
        await sync.handleRemoteChanges(fullPull())
        expect((await repository.getItem(item.id)).item?.folder).toBe('New folder')
        expect((await repository.getItem(item.id)).item?.title).toBe('New title')
        expect((await sync.handleRemoteChanges(fullPull())).changed).toBe(0)
        expect(await dump(STORE.OUTBOX)).toHaveLength(0)
    })

    test('explicit folder removal survives a stale cloud overwrite', async () => {
        const item = await seed('https://example.com/remove-folder', { folder: 'Work' })
        const key = `i:${item.id}`
        await sync.syncNow({ now: NOW })
        const stale = world.dumpSync()[key]
        await repository.updateItem(item.id, { folder: '' }, { now: NOW + 1, deviceId: 'laptop' })
        await sync.syncNow({ now: NOW + 1 })
        world.remoteSet({ [key]: stale })
        await sync.handleRemoteChanges(fullPull())
        await sync.syncNow({ now: NOW + HOUR })
        expect(world.dumpSync()[key].fd).toBe('')
        await useDevice('third')
        await sync.handleRemoteChanges(fullPull())
        expect((await repository.getItem(item.id)).item?.folder).toBe('')
    })

    test('an offline deletion uploads its marker once the network returns', async () => {
        const item = await seed('https://example.com/offline-delete')
        await sync.syncNow({ now: NOW })

        device.failSync('set', new Error('network error: offline'))
        await repository.deleteForever([item.id], { now: NOW + 1000 })
        const blocked = await sync.syncNow({ now: NOW + 1000 })
        expect(blocked.pending).toBe(1)

        const kept = await dump(STORE.TOMBSTONES)
        expect(kept).toHaveLength(1)

        const later = await sync.syncNow({ now: NOW + HOUR })
        expect(later.pending).toBe(0)
        expect(world.dumpSync()[`t:${item.id}`]).toBeDefined()
    })

    test('a deletion at full quota keeps the marker locally and says so', async () => {
        const item = await seed('https://example.com/quota-delete')
        await sync.syncNow({ now: NOW })

        device.failSync('set', new Error('QUOTA_BYTES quota exceeded'))
        await repository.deleteForever([item.id], { now: NOW + 1000 })
        await sync.syncNow({ now: NOW + 1000 })

        const markers = await dump(STORE.TOMBSTONES)
        expect(markers).toHaveLength(1)
        expect(markers[0].syncState).toBe('pending')
        expect((await sync.syncStatus({ now: NOW + 1000 })).state).toBe('error')

        const later = await sync.syncNow({ now: NOW + HOUR })
        expect(later.pending).toBe(0)
        expect(world.dumpSync()[`t:${item.id}`]).toBeDefined()
    })

    test('an undo after a failed deletion restores the record instead of deleting it', async () => {
        const item = await seed('https://example.com/quota-undo')
        await sync.syncNow({ now: NOW })

        device.failSync('set', new Error('QUOTA_BYTES quota exceeded'))
        await repository.deleteForever([item.id], { now: NOW + 1000 })
        await sync.syncNow({ now: NOW + 1000 })
        expect(world.dumpSync()[`t:${item.id}`]).toBeUndefined()

        const undone = await repository.undoLast({ now: NOW + 2000, deviceId: 'laptop' })
        expect(undone.ok).toBe(true)
        if (undone.ok) expect(undone.undone).toBe(true)

        const pass = await sync.syncNow({ now: NOW + 2000 })
        expect(pass.pending).toBe(0)
        expect(world.dumpSync()[`t:${item.id}`]).toBeUndefined()
        expect(world.dumpSync()[`i:${item.id}`]).toBeDefined()

        const restored = await repository.getItem(item.id)
        expect(restored.ok).toBe(true)
        if (restored.ok && restored.item) expect(restored.item.generation).toBeGreaterThan(item.generation)
    })

    test('a deletion does not kill a newer deliberate promotion made elsewhere', async () => {
        const item = await seed('https://example.com/promotion')
        await sync.syncNow({ now: NOW })
        const mirror = fullPull()

        await useDevice('phone')
        await sync.handleRemoteChanges(mirror)
        await repository.setStatus(item.id, 'archived', { now: NOW + 1000, deviceId: 'phone' })

        await useDevice('laptop')
        await repository.deleteForever([item.id], { now: NOW + 2000 })
        await sync.syncNow({ now: NOW + 2000 })
        const marker = world.dumpSync()[`t:${item.id}`]

        await useDevice('phone')
        const result = await sync.handleRemoteChanges({ [`t:${item.id}`]: { newValue: marker } })

        expect(result.deleted).toBe(0)
        const kept = await repository.listItems({ now: NOW })
        expect(kept.total).toBe(1)
        expect(kept.items[0].status).toBe('archived')
    })

    test('"only local" frees the slot without deleting the copy of the other device', async () => {
        const item = await seed('https://example.com/local-only')
        await sync.syncNow({ now: NOW })

        await useDevice('phone')
        await sync.handleRemoteChanges(fullPull())
        expect((await repository.listItems({ now: NOW })).total).toBe(1)

        await useDevice('laptop')
        await repository.updateItem(item.id, { localOnly: true }, { now: NOW + 1000, deviceId: 'laptop' })
        await sync.syncNow({ now: NOW + 1000 })

        expect(world.dumpSync()[`d:${item.id}`]).toBeDefined()
        expect(world.dumpSync()[`i:${item.id}`]).toBeUndefined()

        const mine = await repository.getItem(item.id)
        expect(mine.ok).toBe(true)
        if (mine.ok && mine.item) expect(mine.item.localOnly).toBe(true)

        const demotion = world.dumpSync()[`d:${item.id}`]
        await useDevice('phone')
        await sync.handleRemoteChanges({ [`d:${item.id}`]: { newValue: demotion } })

        const kept = await repository.listItems({ now: NOW })
        expect(kept.total).toBe(1)
        expect(kept.items[0].localOnly).toBe(true)
    })
})
