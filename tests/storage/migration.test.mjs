// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { createChromeStorage } from '../fakes/chrome-storage.js'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, STORE, closeDb, openDb, withTx } = await import('../../modules/storage/db.js')
const repository = await import('../../modules/storage/repository.js')
const { runMigrations, MIGRATION_LOG_KEY, MIGRATION_STATE_KEY } = await import('../../modules/storage/migration.js')

const NOW = 1764000000000

/** @type {Record<string, any>} */
const LEGACY_SYNC = {
    'https://example.com/active': {
        url: 'https://example.com/active',
        title: 'Active page',
        favIconUrl: 'https://example.com/favicon.ico',
        date: NOW - 5000,
        scroll: { top: 100, bottom: 700, height: 2000, percent: 50 },
    },
    'https://example.com/video': {
        url: 'https://example.com/video',
        title: 'Video page',
        date: NOW - 4000,
        video: { currentTime: 30, duration: 300, playbackRate: 1, percent: 10 },
    },
}

/** @type {Record<string, any>} */
const LEGACY_LOCAL = {
    'https://example.com/archived': {
        url: 'https://example.com/archived',
        title: 'Archived page',
        date: NOW - 3000,
        scroll: { top: 10, bottom: 110, height: 1000, percent: 10 },
    },
    'saved:https://example.com/overflow': {
        url: 'https://example.com/overflow',
        title: 'Overflow page',
        date: NOW - 2000,
    },
    options: { itemNewTab: false, archiveRetentionDays: 30 },
}

/** @type {ReturnType<typeof createChromeStorage>} */
let fake

async function resetDb () {
    await closeDb()
    await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(DB_NAME)
        request.onsuccess = () => resolve(undefined)
        request.onerror = () => resolve(undefined)
        request.onblocked = () => resolve(undefined)
    })
}

/**
 * @param {string} store
 * @returns {Promise<any[]>}
 */
async function dump (store) {
    return withTx([store], 'readonly', ctx => ctx.store(store).getAll())
}

/**
 * The documented recipe: sha256 over the sorted legacy keys and their values.
 * @param {{local: Record<string, any>, sync: Record<string, any>}} dumpData
 * @returns {Promise<string>}
 */
async function expectedChecksum (dumpData) {
    const pairs = [
        ...Object.entries(dumpData.local).map(([key, value]) => ['local:' + key, value]),
        ...Object.entries(dumpData.sync).map(([key, value]) => ['sync:' + key, value]),
    ].sort(([left], [right]) => left < right ? -1 : 1)
    const bytes = new TextEncoder().encode(JSON.stringify(pairs))
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

beforeEach(async () => {
    fake = createChromeStorage({ sync: LEGACY_SYNC, local: LEGACY_LOCAL })
    // @ts-expect-error the test installs a stand-in for the browser API
    globalThis.chrome = fake.chrome
    await resetDb()
})

describe('runMigrations', () => {
    test('moves legacy URL keys and saved: overflows into records and keeps a raw backup', async () => {
        const result = await runMigrations({ now: NOW, deviceId: 'dev' })

        expect(result.ok).toBe(true)
        expect(result.report.migrated).toBe(4)
        expect(result.report.skipped).toEqual([])

        const items = await dump(STORE.ITEMS)
        const byUrl = new Map(items.map(item => [item.url, item]))

        const active = byUrl.get('https://example.com/active')
        expect(active.status).toBe('inbox')
        expect(active.title).toBe('Active page')
        expect(active.createdAt).toBe(NOW - 5000)
        expect(active.progress.scroll.ratio).toBeCloseTo(0.5)
        expect(active.progress.scroll.scrollHeight).toBe(2000)

        const video = byUrl.get('https://example.com/video')
        expect(video.progress.video.currentTime).toBe(30)
        expect(video.progress.video.duration).toBe(300)

        expect(byUrl.get('https://example.com/archived').status).toBe('archived')
        const overflow = byUrl.get('https://example.com/overflow')
        expect(overflow.status).toBe('inbox')
        expect(overflow.syncState).toBe('local')

        const backups = await dump(STORE.BACKUP)
        expect(backups).toHaveLength(1)
        expect(backups[0].key).toBe(result.report.backupKey)
        expect(backups[0].payload.sync['https://example.com/active'].title).toBe('Active page')
        expect(backups[0].payload.local['saved:https://example.com/overflow'].title).toBe('Overflow page')

        const state = fake.dump('local')['rl:migration:state']
        expect(state.status).toBe('done')
        expect(state.checksum).toBe(await expectedChecksum({ local: LEGACY_LOCAL, sync: LEGACY_SYNC }))
        expect(state.count).toBe(4)
        expect(Array.isArray(fake.dump('local')[MIGRATION_LOG_KEY])).toBe(true)
    })

    test('deletes the source keys only after the records were verified', async () => {
        await runMigrations({ now: NOW, deviceId: 'dev' })

        const local = fake.dump('local')
        const sync = fake.dump('sync')

        expect(Object.keys(sync)).toEqual([])
        expect(Object.keys(local).filter(key => key.startsWith('http'))).toEqual([])
        expect(Object.keys(local).filter(key => key.startsWith('saved:'))).toEqual([])
        expect(local.options).toEqual({ itemNewTab: false, archiveRetentionDays: 30 })
    })

    test('is idempotent: a second run does nothing', async () => {
        await runMigrations({ now: NOW, deviceId: 'dev' })
        const second = await runMigrations({ now: NOW + 1000, deviceId: 'dev' })

        expect(second.ok).toBe(true)
        expect(second.report.alreadyDone).toBe(true)
        expect(second.report.migrated).toBe(0)
        expect(await dump(STORE.ITEMS)).toHaveLength(4)
        expect(await dump(STORE.BACKUP)).toHaveLength(1)
    })

    test('reports a record it cannot read and keeps its source key', async () => {
        fake.chrome.storage.sync.set({ 'https://example.com/broken': 42 })

        const result = await runMigrations({ now: NOW, deviceId: 'dev' })

        expect(result.ok).toBe(true)
        expect(result.report.migrated).toBe(4)
        expect(result.report.skipped).toHaveLength(1)
        expect(result.report.skipped[0].key).toBe('https://example.com/broken')
        expect(fake.dump('sync')['https://example.com/broken']).toBe(42)
    })

    test('survives a failure in the middle and finishes on the next run', async () => {
        const db = await openDb()
        const proto = Object.getPrototypeOf(db.transaction(STORE.ITEMS, 'readonly').objectStore(STORE.ITEMS))
        const originalPut = proto.put
        proto.put = function() { throw new Error('the database went away') }

        /** @type {any} */
        let failed
        try {
            failed = await runMigrations({ now: NOW, deviceId: 'dev' })
        } finally {
            proto.put = originalPut
        }

        expect(failed.ok).toBe(false)
        expect(typeof failed.code).toBe('string')
        const journal = fake.dump('local')['rl:migration:state']
        expect(journal.status).toBe('failed')
        expect(fake.dump('sync')['https://example.com/active']).toBeTruthy()
        expect(fake.dump('local')['saved:https://example.com/overflow']).toBeTruthy()
        expect(await dump(STORE.ITEMS)).toHaveLength(0)

        const completed = await runMigrations({ now: NOW + 1000, deviceId: 'dev' })

        expect(completed.ok).toBe(true)
        expect(completed.report.migrated).toBe(4)
        expect(await dump(STORE.ITEMS)).toHaveLength(4)
        expect(await dump(STORE.BACKUP)).toHaveLength(1)
        expect(fake.dump('sync')).toEqual({})
        expect(fake.dump('local')['saved:https://example.com/overflow']).toBeUndefined()
        expect(fake.dump('local')['rl:migration:state'].status).toBe('done')
    })

    test('a resumed run does not overwrite a record the user edited in between', async () => {
        await runMigrations({ now: NOW, deviceId: 'dev' })
        const item = (await dump(STORE.ITEMS)).find(entry => entry.url === 'https://example.com/active')
        await repository.updateItem(item.id, { title: 'Edited by the user', pinned: true }, { now: NOW + 1000, deviceId: 'dev' })

        // The worker died after writing records: the journal says failed and
        // still points at the backup taken before the edit.
        const state = fake.dump('local')[MIGRATION_STATE_KEY]
        await fake.chrome.storage.local.set({
            [MIGRATION_STATE_KEY]: { ...state, status: 'failed' },
        })

        const again = await runMigrations({ now: NOW + 2000, deviceId: 'dev' })

        expect(again.ok).toBe(true)
        expect(again.report.alreadyDone).toBe(false)
        const stored = await repository.getItem(item.id)
        expect(stored.item.title).toBe('Edited by the user')
        expect(stored.item.pinned).toBe(true)
        expect((await dump(STORE.ITEMS))).toHaveLength(4)
    })

    test('does nothing when there is no legacy data and still marks itself done', async () => {
        const empty = createChromeStorage()
        // @ts-expect-error the test installs a stand-in for the browser API
        globalThis.chrome = empty.chrome

        const result = await runMigrations({ now: NOW, deviceId: 'dev' })

        expect(result.ok).toBe(true)
        expect(result.report.migrated).toBe(0)
        expect(empty.dump('local')['rl:migration:state'].status).toBe('done')
    })
})
