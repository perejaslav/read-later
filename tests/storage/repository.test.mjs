// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, STORE, closeDb, openDb, withTx } = await import('../../modules/storage/db.js')
const repository = await import('../../modules/storage/repository.js')

const NOW = 1764000000000
const DAY = 24 * 60 * 60 * 1000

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
 * @param {string} sql
 * @returns {Promise<any[]>}
 */
async function dump (store) {
    return withTx([store], 'readonly', ctx => ctx.store(store).getAll())
}

/**
 * Make every write into the outbox fail once, the way a full disk or a closed
 * transaction would, in the middle of someone else's transaction.
 * @param {() => Promise<void>} body
 */
async function withBrokenOutbox (body) {
    const db = await openDb()
    const probe = db.transaction(STORE.OUTBOX, 'readonly').objectStore(STORE.OUTBOX)
    const proto = Object.getPrototypeOf(probe)
    const originalAdd = proto.add
    const originalPut = proto.put
    proto.add = function() { throw new Error('outbox write failed') }
    proto.put = function() { throw new Error('outbox write failed') }
    try {
        await body()
    } finally {
        proto.add = originalAdd
        proto.put = originalPut
    }
}

beforeEach(async () => {
    await resetDb()
})

describe('savePage', () => {
    test('commits the record and its outbox job in one transaction', async () => {
        const result = await repository.savePage({ url: 'https://example.com/a', title: 'A', now: NOW, deviceId: 'dev' })

        expect(result.ok).toBe(true)
        expect(result.created).toBe(true)
        expect(result.item.title).toBe('A')
        expect(result.item.status).toBe('inbox')

        const items = await dump(STORE.ITEMS)
        const jobs = await dump(STORE.OUTBOX)
        expect(items).toHaveLength(1)
        expect(jobs).toEqual([{ seq: 1, kind: 'upsert', id: result.item.id, attempts: 0, nextAt: NOW }])
    })

    test('leaves neither the record nor the job when the job cannot be written', async () => {
        /** @type {any} */
        let failure = null
        await withBrokenOutbox(async () => {
            failure = await repository.savePage({ url: 'https://example.com/atomic', now: NOW, deviceId: 'dev' })
        })

        expect(failure.ok).toBe(false)
        expect(typeof failure.code).toBe('string')

        expect(await dump(STORE.ITEMS)).toHaveLength(0)
        expect(await dump(STORE.OUTBOX)).toHaveLength(0)
    })

    test('updates one record and one job on a second save of the same page', async () => {
        const first = await repository.savePage({ url: 'https://example.com/a?utm_source=x', title: 'Old title', now: NOW, deviceId: 'dev' })
        const second = await repository.savePage({ url: 'https://example.com/a', title: 'New title', now: NOW + 1000, deviceId: 'dev' })

        expect(first.created).toBe(true)
        expect(second.created).toBe(false)
        expect(second.item.id).toBe(first.item.id)
        expect(second.item.title).toBe('New title')
        expect(second.item.createdAt).toBe(NOW)

        expect(await dump(STORE.ITEMS)).toHaveLength(1)
        expect(await dump(STORE.OUTBOX)).toHaveLength(1)
    })

    test('keeps the reading progress of an earlier save', async () => {
        await repository.savePage({ url: 'https://example.com/a', title: 'A', now: NOW, deviceId: 'dev' })
        const withProgress = await repository.savePage({
            url: 'https://example.com/a',
            now: NOW + 1000,
            deviceId: 'dev',
            progress: { scroll: { scrollTop: 50, scrollHeight: 200, viewportHeight: 100, ratio: 0.5, anchor: null, capturedAt: NOW + 1000 }, video: null, updatedAt: NOW + 1000 },
        })
        const again = await repository.savePage({ url: 'https://example.com/a', title: 'A again', now: NOW + 2000, deviceId: 'dev' })

        expect(withProgress.item.progress.scroll.ratio).toBe(0.5)
        expect(again.item.progress.scroll.ratio).toBe(0.5)
    })

    test('returns an archived record to the inbox', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/a', now: NOW, deviceId: 'dev' })
        await repository.setStatus(saved.item.id, 'archived', { now: NOW + 10, deviceId: 'dev' })

        const again = await repository.savePage({ url: 'https://example.com/a', now: NOW + 20, deviceId: 'dev' })

        expect(again.item.status).toBe('inbox')
        expect(again.item.deletedAt).toBeNull()
    })

    test('rejects a page that cannot be saved and writes nothing', async () => {
        const result = await repository.savePage({ url: 'chrome://settings', now: NOW, deviceId: 'dev' })

        expect(result.ok).toBe(false)
        expect(result.code).toBe('unsupported-scheme')
        expect(await dump(STORE.ITEMS)).toHaveLength(0)
        expect(await dump(STORE.OUTBOX)).toHaveLength(0)
    })
})

describe('saveLink', () => {
    test('stores a link without a progress snapshot', async () => {
        const result = await repository.saveLink({ url: 'https://example.com/link', title: 'Link text', now: NOW, deviceId: 'dev' })

        expect(result.ok).toBe(true)
        expect(result.item.title).toBe('Link text')
        expect(result.item.progress.scroll).toBeNull()
        expect(result.item.progress.video).toBeNull()
        expect(await dump(STORE.OUTBOX)).toHaveLength(1)
    })
})

describe('getItem', () => {
    test('returns the stored record', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/a', now: NOW, deviceId: 'dev' })
        const result = await repository.getItem(saved.item.id)

        expect(result.ok).toBe(true)
        expect(result.item).toEqual(saved.item)
    })

    test('returns null for an unknown id', async () => {
        const result = await repository.getItem('nope')

        expect(result.ok).toBe(true)
        expect(result.item).toBeNull()
    })
})

describe('listItems', () => {
    test('filters by section, sorts and reports the overall counts', async () => {
        await repository.savePage({ url: 'https://example.com/inbox', title: 'Inbox', now: NOW, deviceId: 'dev' })
        const archived = await repository.savePage({ url: 'https://example.com/archived', title: 'Archived', now: NOW + 1, deviceId: 'dev' })
        await repository.setStatus(archived.item.id, 'archived', { now: NOW + 2, deviceId: 'dev' })

        const result = await repository.listItems({ section: 'archived', now: NOW + 10 })

        expect(result.ok).toBe(true)
        expect(result.items.map(item => item.id)).toEqual([archived.item.id])
        expect(result.total).toBe(1)
        expect(result.counts).toEqual({ inbox: 1, archived: 1, trashed: 0 })
    })

    test('filters by folder, including records without one', async () => {
        const first = await repository.savePage({ url: 'https://example.com/one', now: NOW, deviceId: 'dev' })
        const second = await repository.savePage({ url: 'https://example.com/two', now: NOW + 1, deviceId: 'dev' })
        await repository.updateItem(first.item.id, { folder: 'Work' }, { now: NOW + 2, deviceId: 'dev' })

        const work = await repository.listItems({ folder: 'Work', now: NOW + 10 })
        expect(work.items.map(item => item.id)).toEqual([first.item.id])

        const none = await repository.listItems({ folder: '', now: NOW + 10 })
        expect(none.items.map(item => item.id)).toEqual([second.item.id])

        const all = await repository.listItems({ folder: null, now: NOW + 10 })
        expect(all.total).toBe(2)
    })

    test('pages the sorted list without hiding the total', async () => {
        for (let index = 0; index < 5; index += 1) {
            await repository.savePage({ url: `https://example.com/p${index}`, title: `P${index}`, now: NOW + index, deviceId: 'dev' })
        }

        const result = await repository.listItems({ sort: 'createdAt', dir: 'desc', offset: 1, limit: 2, now: NOW })

        expect(result.items).toHaveLength(2)
        expect(result.total).toBe(5)
        expect(result.items.map(item => item.title)).toEqual(['P3', 'P2'])
    })

    test('reports an unavailable database instead of an empty list', async () => {
        const saved = globalThis.indexedDB
        await closeDb()
        // @ts-expect-error the test removes IndexedDB on purpose
        globalThis.indexedDB = undefined
        try {
            const result = await repository.listItems({})
            expect(result.ok).toBe(false)
            expect(result.code).toBe('db-unavailable')
            expect(result.items).toBeUndefined()
        } finally {
            globalThis.indexedDB = saved
        }
    })
})

describe('listFolders', () => {
    test('lists derived folders and the unfiled count for a section', async () => {
        const first = await repository.savePage({ url: 'https://example.com/f1', now: NOW, deviceId: 'dev' })
        const second = await repository.savePage({ url: 'https://example.com/f2', now: NOW + 1, deviceId: 'dev' })
        const third = await repository.savePage({ url: 'https://example.com/f3', now: NOW + 2, deviceId: 'dev' })
        await repository.updateItem(first.item.id, { folder: '  Work  ' }, { now: NOW + 3, deviceId: 'dev' })
        await repository.updateItem(second.item.id, { folder: 'Work' }, { now: NOW + 4, deviceId: 'dev' })
        await repository.setStatus(third.item.id, 'archived', { now: NOW + 5, deviceId: 'dev' })

        const inbox = await repository.listFolders('inbox')
        expect(inbox).toEqual({
            ok: true,
            folders: [{ name: 'Work', count: 2 }],
            unfiled: 0,
        })

        const archived = await repository.listFolders('archived')
        expect(archived).toEqual({ ok: true, folders: [], unfiled: 1 })

        const all = await repository.listFolders('unknown')
        expect(all.folders).toEqual([{ name: 'Work', count: 2 }])
        expect(all.unfiled).toBe(1)
    })
})

describe('setStatus', () => {
    test('moves a record between statuses and reports an unknown id', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/a', now: NOW, deviceId: 'dev' })

        const archived = await repository.setStatus(saved.item.id, 'archived', { now: NOW + 10, deviceId: 'dev' })
        expect(archived.item.status).toBe('archived')

        const missing = await repository.setStatus('missing', 'archived', { now: NOW + 10, deviceId: 'dev' })
        expect(missing).toEqual({ ok: false, code: 'not-found', message: 'No record missing' })
    })

    test('trashing an already trashed record adds no second undo snapshot', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/repeat', now: NOW, deviceId: 'dev' })
        await repository.setStatus(saved.item.id, 'trashed', { now: NOW + 10, deviceId: 'dev' })
        const first = await dump(STORE.UNDO)

        const again = await repository.setStatus(saved.item.id, 'trashed', { now: NOW + 20, deviceId: 'dev' })

        expect(again.ok).toBe(true)
        expect(again.undo).toBeUndefined()
        const second = await dump(STORE.UNDO)
        expect(second).toHaveLength(first.length)
        expect(second[0].at).toBe(NOW + 10)
    })
})

describe('stats', () => {
    test('counts the records by status and the records held only locally', async () => {
        const one = await repository.savePage({ url: 'https://example.com/one', now: NOW, deviceId: 'dev' })
        const two = await repository.savePage({ url: 'https://example.com/two', now: NOW, deviceId: 'dev' })
        await repository.savePage({ url: 'https://example.com/three', now: NOW, deviceId: 'dev' })
        await repository.setStatus(one.item.id, 'archived', { now: NOW + 1, deviceId: 'dev' })
        await repository.setStatus(two.item.id, 'trashed', { now: NOW + 1, deviceId: 'dev' })

        const result = await repository.stats()

        expect(result.ok).toBe(true)
        expect(result.counts).toEqual({ inbox: 1, archived: 1, trashed: 1 })
        expect(result.total).toBe(3)
        expect(result.local).toBe(3)
    })
})

describe('deleteForever', () => {
    test('removes the record, writes a marker with the next generation and queues the deletion', async () => {        const saved = await repository.savePage({ url: 'https://example.com/gone', now: NOW, deviceId: 'dev' })
        const result = await repository.deleteForever([saved.item.id], { now: NOW + 100, deviceId: 'dev' })

        expect(result).toEqual({ ok: true, deleted: 1 })
        expect(await dump(STORE.ITEMS)).toHaveLength(0)

        const markers = await dump(STORE.TOMBSTONES)
        expect(markers).toHaveLength(1)
        expect(markers[0].id).toBe(saved.item.id)
        expect(markers[0].generation).toBe(saved.item.generation + 1)
        expect(markers[0].deletedAt).toBe(NOW + 100)

        const jobs = await dump(STORE.OUTBOX)
        expect(jobs).toHaveLength(1)
        expect(jobs[0].kind).toBe('delete')
    })

    test('gives a re-saved page a new generation that the old marker cannot suppress', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/gone', now: NOW, deviceId: 'dev' })
        await repository.deleteForever([saved.item.id], { now: NOW + 100, deviceId: 'dev' })
        const markers = await dump(STORE.TOMBSTONES)

        const again = await repository.savePage({ url: 'https://example.com/gone', now: NOW + 200, deviceId: 'dev' })

        expect(again.ok).toBe(true)
        expect(again.item.generation).toBeGreaterThan(markers[0].generation)
        expect(again.item.id).toBe(saved.item.id)
    })
})

describe('emptyTrash', () => {
    test('deletes every trashed record regardless of age and keeps the rest', async () => {
        const old = await repository.savePage({ url: 'https://example.com/old', now: NOW, deviceId: 'dev' })
        const fresh = await repository.savePage({ url: 'https://example.com/fresh', now: NOW, deviceId: 'dev' })
        const archived = await repository.savePage({ url: 'https://example.com/kept', now: NOW, deviceId: 'dev' })
        await repository.setStatus(old.item.id, 'trashed', { now: NOW + 10, deviceId: 'dev' })
        await repository.setStatus(fresh.item.id, 'trashed', { now: NOW + DAY * 29, deviceId: 'dev' })
        await repository.setStatus(archived.item.id, 'archived', { now: NOW + 10, deviceId: 'dev' })

        const result = await repository.emptyTrash({ now: NOW + DAY * 30 })

        expect(result).toEqual({ ok: true, deleted: 2 })
        const left = await dump(STORE.ITEMS)
        expect(left.map(item => item.url)).toEqual(['https://example.com/kept'])
        const markers = await dump(STORE.TOMBSTONES)
        expect(markers.map(marker => marker.id).sort()).toEqual([old.item.id, fresh.item.id].sort())
        expect((await dump(STORE.OUTBOX)).filter(job => job.kind === 'delete')).toHaveLength(2)
    })
})

describe('undoLast', () => {
    test('restores a trashed record once and then reports an empty stack', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/undo', now: NOW, deviceId: 'dev' })
        await repository.setStatus(saved.item.id, 'trashed', { now: NOW + 10, deviceId: 'dev' })

        const undone = await repository.undoLast({ now: NOW + 20, deviceId: 'dev' })
        expect(undone.ok).toBe(true)
        expect(undone.undone).toBe(true)
        expect(undone.item.status).toBe('inbox')
        expect(undone.item.deletedAt).toBeNull()

        const stored = await repository.getItem(saved.item.id)
        expect(stored.item.status).toBe('inbox')
        expect(stored.item.statusChangedAt).toBe(NOW + 20)

        const second = await repository.undoLast({ now: NOW + 30, deviceId: 'dev' })
        expect(second).toEqual({ ok: true, undone: false, reason: 'empty' })
    })

    test('works after a worker restart because the snapshot lives in the database', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/restart', now: NOW, deviceId: 'dev' })
        await repository.setStatus(saved.item.id, 'trashed', { now: NOW + 10, deviceId: 'dev' })

        await closeDb()
        const restarted = await import(`../../modules/storage/repository.js?restart=${NOW}`)
        const undone = await restarted.undoLast({ now: NOW + 20, deviceId: 'dev' })

        expect(undone.undone).toBe(true)
        expect(undone.item.status).toBe('inbox')
    })

    test('refuses with reason stale when the record changed after the snapshot', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/stale', now: NOW, deviceId: 'dev' })
        await repository.setStatus(saved.item.id, 'trashed', { now: NOW + 10, deviceId: 'dev' })
        await repository.setStatus(saved.item.id, 'inbox', { now: NOW + 20, deviceId: 'dev' })
        await repository.updateItem(saved.item.id, { title: 'Changed after the snapshot' }, { now: NOW + 30, deviceId: 'dev' })

        const undone = await repository.undoLast({ now: NOW + 40, deviceId: 'dev' })

        expect(undone.ok).toBe(true)
        expect(undone.undone).toBe(false)
        expect(undone.reason).toBe('stale')

        const stored = await repository.getItem(saved.item.id)
        expect(stored.item.status).toBe('inbox')
        expect(stored.item.title).toBe('Changed after the snapshot')
    })

    test('keeps at most ten snapshots and evicts the oldest', async () => {
        for (let index = 0; index < 12; index += 1) {
            const saved = await repository.savePage({ url: `https://example.com/t${index}`, now: NOW + index, deviceId: 'dev' })
            await repository.setStatus(saved.item.id, 'trashed', { now: NOW + 100 + index, deviceId: 'dev' })
        }

        expect(await dump(STORE.UNDO)).toHaveLength(10)

        const restored = []
        for (let index = 0; index < 10; index += 1) {
            const undone = await repository.undoLast({ now: NOW + 200 + index, deviceId: 'dev' })
            if (undone.undone) restored.push(undone.item.url)
        }

        expect(restored).toHaveLength(10)
        expect(restored[0]).toBe('https://example.com/t11')
        expect(restored).not.toContain('https://example.com/t0')
        expect(restored).not.toContain('https://example.com/t1')

        const empty = await repository.undoLast({ now: NOW + 300, deviceId: 'dev' })
        expect(empty).toEqual({ ok: true, undone: false, reason: 'empty' })
    })

    test('refuses an expired snapshot', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/expired', now: NOW, deviceId: 'dev' })
        await repository.setStatus(saved.item.id, 'trashed', { now: NOW + 10, deviceId: 'dev' })

        const late = await repository.undoLast({ now: NOW + 10 + 11 * 60 * 1000, deviceId: 'dev' })

        expect(late).toEqual({ ok: true, undone: false, reason: 'expired' })
        const stored = await repository.getItem(saved.item.id)
        expect(stored.item.status).toBe('trashed')
    })

    test('brings back a permanently deleted record and removes its old marker', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/forever', now: NOW, deviceId: 'dev' })
        await repository.deleteForever([saved.item.id], { now: NOW + 10, deviceId: 'dev' })

        const undone = await repository.undoLast({ now: NOW + 20, deviceId: 'dev' })

        expect(undone.undone).toBe(true)
        expect(undone.item.id).toBe(saved.item.id)
        expect(undone.item.generation).toBe(saved.item.generation + 2)
        expect(await dump(STORE.TOMBSTONES)).toHaveLength(0)
        expect((await dump(STORE.OUTBOX)).map(job => job.kind)).toEqual(['upsert'])
    })
})

describe('replaceAll', () => {
    /**
     * @param {string} url
     * @param {number} now
     */
    async function makeItem (url, now) {
        const saved = await repository.savePage({ url, title: url, now, deviceId: 'dev' })
        return saved.item
    }

    test('refuses without confirmation and touches nothing', async () => {
        const kept = await makeItem('https://example.com/kept', NOW)

        const result = await repository.replaceAll([{ ...kept, title: 'Replaced' }], { now: NOW + 10 })

        expect(result).toEqual({
            ok: false,
            code: 'confirm-required',
            message: 'Replacing every record needs confirmation',
        })
        const stored = await repository.getItem(kept.id)
        expect(stored.item.title).toBe('https://example.com/kept')
    })

    test('replaces the base, marks the removed records and can be undone as one step', async () => {
        const first = await makeItem('https://example.com/first', NOW)
        await makeItem('https://example.com/second', NOW + 1)
        const replacement = { ...first, title: 'From the import', status: 'archived' }

        const result = await repository.replaceAll([replacement], { confirm: true, now: NOW + 50, deviceId: 'dev' })

        expect(result.ok).toBe(true)
        expect(result.replaced).toBe(1)
        expect(result.removed).toBe(1)
        expect((await dump(STORE.ITEMS)).map(item => item.id)).toEqual([first.id])
        expect((await dump(STORE.TOMBSTONES)).map(marker => marker.id)).toHaveLength(1)
        expect(await dump(STORE.UNDO)).toHaveLength(1)

        const undone = await repository.undoLast({ now: NOW + 60, deviceId: 'dev' })
        expect(undone.undone).toBe(true)
        const restored = await dump(STORE.ITEMS)
        expect(restored.map(item => item.url).sort()).toEqual([
            'https://example.com/first',
            'https://example.com/second',
        ])
        expect(await dump(STORE.TOMBSTONES)).toHaveLength(0)
    })

    test('refuses the undo when a record changed after the replacement', async () => {
        const first = await makeItem('https://example.com/first', NOW)
        await repository.replaceAll([{ ...first, title: 'Imported' }], { confirm: true, now: NOW + 50, deviceId: 'dev' })
        await repository.setStatus(first.id, 'archived', { now: NOW + 60, deviceId: 'dev' })

        const undone = await repository.undoLast({ now: NOW + 70, deviceId: 'dev' })

        expect(undone.undone).toBe(false)
        expect(undone.reason).toBe('stale')
    })
})

describe('updateItem', () => {
    test('updates the editable fields and moves the metadata version', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/meta', now: NOW, deviceId: 'dev' })
        const result = await repository.updateItem(
            saved.item.id,
            { title: '  New title  ', folder: '  Work  ', pinned: true },
            { now: NOW + 10, deviceId: 'dev' }
        )

        expect(result.ok).toBe(true)
        expect(result.item.title).toBe('New title')
        expect(result.item.folder).toBe('Work')
        expect(result.item.pinned).toBe(true)
        expect(result.item.versions.metadata).toEqual({ c: 2, d: 'dev' })
        expect(result.item.versions.status).toEqual(saved.item.versions.status)
    })

    test('rejects a bad patch and a missing record', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/meta', now: NOW, deviceId: 'dev' })

        const bad = await repository.updateItem(saved.item.id, { folder: 42 }, { now: NOW, deviceId: 'dev' })
        expect(bad.ok).toBe(false)
        expect(bad.code).toBe('invalid')

        const missing = await repository.updateItem('missing', { pinned: true }, { now: NOW, deviceId: 'dev' })
        expect(missing).toEqual({ ok: false, code: 'not-found', message: 'No record missing' })
    })

    test('demotes the record from sync instead of deleting the cloud copy', async () => {
        const saved = await repository.savePage({ url: 'https://example.com/local', now: NOW, deviceId: 'dev' })
        const result = await repository.updateItem(saved.item.id, { localOnly: true }, { now: NOW + 10, deviceId: 'dev' })

        expect(result.item.localOnly).toBe(true)
        expect(result.item.syncState).toBe('local')
        const jobs = await dump(STORE.OUTBOX)
        expect(jobs.map(job => job.kind)).toEqual(['demote'])
    })
})

describe('storage failures', () => {
    test('reports a full quota as a quota failure and rolls the transaction back', async () => {
        const db = await openDb()
        const proto = Object.getPrototypeOf(db.transaction(STORE.ITEMS, 'readonly').objectStore(STORE.ITEMS))
        const originalPut = proto.put
        proto.put = function() {
            throw new DOMException('The quota has been exceeded', 'QuotaExceededError')
        }

        let result
        try {
            result = await repository.savePage({ url: 'https://example.com/full', now: NOW, deviceId: 'dev' })
        } finally {
            proto.put = originalPut
        }

        expect(result.ok).toBe(false)
        expect(result.code).toBe('quota')
        expect(typeof result.message).toBe('string')
        expect(await dump(STORE.ITEMS)).toHaveLength(0)
        expect(await dump(STORE.OUTBOX)).toHaveLength(0)
    })
})

describe('purgeExpired', () => {
    test('removes only the trashed records older than trashDays and the markers older than 90 days', async () => {
        const old = await repository.savePage({ url: 'https://example.com/old', now: NOW - 60 * DAY, deviceId: 'dev' })
        const recent = await repository.savePage({ url: 'https://example.com/recent', now: NOW - 2 * DAY, deviceId: 'dev' })
        const deleted = await repository.savePage({ url: 'https://example.com/deleted', now: NOW - 200 * DAY, deviceId: 'dev' })

        await repository.setStatus(old.item.id, 'trashed', { now: NOW - 40 * DAY, deviceId: 'dev' })
        await repository.setStatus(recent.item.id, 'trashed', { now: NOW - DAY, deviceId: 'dev' })
        await repository.deleteForever([deleted.item.id], { now: NOW - 100 * DAY, deviceId: 'dev' })

        const result = await repository.purgeExpired({ now: NOW, trashDays: 30 })

        expect(result.ok).toBe(true)
        expect(result.deleted).toBe(1)
        expect(result.tombstones).toBe(1)
        expect((await dump(STORE.ITEMS)).map(item => item.id)).toEqual([recent.item.id])
        const markers = await dump(STORE.TOMBSTONES)
        expect(markers.map(marker => marker.id)).toEqual([old.item.id])
        expect(markers[0].deletedAt).toBe(NOW)
    })
})
