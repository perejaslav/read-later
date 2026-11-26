// @ts-check

import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { createChromeStorage } from './fakes/chrome-storage.js'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, STORE, closeDb, withTx } = await import('../modules/storage/db.js')
const { MIGRATION_STATE_KEY } = await import('../modules/storage/migration.js')

const NOW = 1764000000000

async function resetDb () {
    await closeDb()
    await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(DB_NAME)
        request.onsuccess = () => resolve(undefined)
        request.onerror = () => resolve(undefined)
        request.onblocked = () => resolve(undefined)
    })
}

/** @param {Record<string, any>} fake */
function installChrome (fake) {
    const installed = []
    const startup = []
    // @ts-expect-error the test installs a stand-in for the browser API
    globalThis.chrome = {
        ...fake,
        runtime: {
            onInstalled: { addListener: fn => installed.push(fn) },
            onStartup: { addListener: fn => startup.push(fn) },
        },
    }
    return { installed, startup }
}

/**
 * The migration runs detached from `registerLifecycle`, so the test waits for
 * the journal instead of the promise.
 * @param {Record<string, any>} fake
 * @returns {Promise<Record<string, any>|undefined>}
 */
async function waitForMigration (fake) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        const state = fake.dump('local')[MIGRATION_STATE_KEY]
        if (state && (state.status === 'done' || state.status === 'failed')) return state
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    return undefined
}

beforeEach(async () => {
    await resetDb()
})

afterAll(async () => {
    await closeDb()
})

describe('worker wake-up', () => {
    test('registering the lifecycle finishes a pending migration without onInstalled or onStartup', async () => {
        const fake = createChromeStorage({
            sync: {
                'https://example.com/wake': {
                    url: 'https://example.com/wake',
                    title: 'Woken page',
                    date: NOW - 1000,
                },
            },
            local: {},
        })
        const listeners = installChrome(fake.chrome)

        const { registerLifecycle } = await import('../background/lifecycle.js?wake=1')
        registerLifecycle()

        const state = await waitForMigration(fake)
        expect(listeners.installed).toHaveLength(1)
        expect(listeners.startup).toHaveLength(1)
        expect(state?.status).toBe('done')

        const items = await withTx([STORE.ITEMS], 'readonly', ctx => ctx.store(STORE.ITEMS).getAll())
        expect(items.map(item => item.title)).toEqual(['Woken page'])
    })
})
