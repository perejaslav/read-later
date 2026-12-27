// @ts-check

import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, closeDb } = await import('../modules/storage/db.js')
const repository = await import('../modules/storage/repository.js')
const { MIGRATION_STATE_KEY } = await import('../modules/storage/migration.js')
const { registerLifecycle } = await import('./lifecycle.js')
const { RETRY_ALARM, TRASH_ALARM, ensureAlarms } = await import('./alarms.js')

const NOW = 1764000000000
const LEGACY_KEY = 'https://example.com/legacy'

/** @type {Record<string, Function[]>} */
const listeners = { message: [], installed: [], startup: [], menu: [], command: [], alarm: [] }

/**
 * @param {Record<string, any>} [initial]
 */
function createArea (initial = {}) {
    const data = new Map(Object.entries(initial))
    return {
        data,
        get: async (/** @type {any} */ key) => {
            if (key === null || key === undefined) return Object.fromEntries(data)
            if (typeof key === 'string') return data.has(key) ? { [key]: data.get(key) } : {}
            if (Array.isArray(key)) {
                return Object.fromEntries(key.filter(name => data.has(name)).map(name => [name, data.get(name)]))
            }
            return {}
        },
        set: async (/** @type {Record<string, any>} */ values) => {
            for (const [key, value] of Object.entries(values)) data.set(key, value)
        },
        remove: async (/** @type {any} */ keys) => {
            for (const key of [].concat(keys)) data.delete(key)
        },
        clear: async () => data.clear(),
    }
}

function createChrome () {
    const calls = { badges: /** @type {string[]} */ ([]), titles: /** @type {string[]} */ ([]) }
    const alarms = new Map()
    const local = createArea({ 'rl:settings': { lang: 'en' } })
    const sync = createArea({
        [LEGACY_KEY]: { url: LEGACY_KEY, title: 'Legacy page', date: NOW - 1000 },
    })

    const chrome = {
        runtime: {
            id: 'testid',
            getURL: path => `chrome-extension://testid/${path}`,
            lastError: undefined,
            sendMessage: async () => {},
            onMessage: { addListener: (/** @type {Function} */ fn) => listeners.message.push(fn) },
            onInstalled: { addListener: (/** @type {Function} */ fn) => listeners.installed.push(fn) },
            onStartup: { addListener: (/** @type {Function} */ fn) => listeners.startup.push(fn) },
        },
        i18n: { getUILanguage: () => 'en-US', getMessage: () => '' },
        storage: { local, sync },
        tabs: {
            query: async () => [],
            get: async () => null,
            create: async () => ({ id: 1 }),
            update: async () => ({ id: 1 }),
            remove: async () => {},
        },
        scripting: { executeScript: async () => [] },
        action: {
            setBadgeText: async (/** @type {any} */ options) => { calls.badges.push(options.text) },
            setBadgeBackgroundColor: async () => {},
            setTitle: async (/** @type {any} */ options) => { calls.titles.push(options.title) },
        },
        contextMenus: {
            onClicked: { addListener: (/** @type {Function} */ fn) => listeners.menu.push(fn) },
            create: (/** @type {any} */ properties, /** @type {any} */ callback) => {
                if (callback) callback()
            },
            removeAll: async () => {},
        },
        commands: {
            onCommand: { addListener: (/** @type {Function} */ fn) => listeners.command.push(fn) },
            getAll: async () => [{ name: 'save-page', shortcut: 'Alt+Shift+S' }],
        },
        alarms: {
            onAlarm: { addListener: (/** @type {Function} */ fn) => listeners.alarm.push(fn) },
            get: async (/** @type {string} */ name) => alarms.get(name),
            create: async (/** @type {string} */ name, /** @type {any} */ options) => { alarms.set(name, options) },
        },
        permissions: { getAll: async () => ({ permissions: [], origins: [] }) },
    }

    return { chrome, calls, local, sync, alarms }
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

/**
 * @returns {Promise<any>}
 */
async function migrationState () {
    const stored = await env.local.get(MIGRATION_STATE_KEY)
    return stored?.[MIGRATION_STATE_KEY]
}

/**
 * Dispatch the event and wait until the migration journal says it finished.
 * @param {Function} listener
 * @returns {Promise<any>}
 */
async function dispatchAndWait (listener) {
    await listener({ reason: 'install' })
    const deadline = Date.now() + 2000
    for (;;) {
        const state = await migrationState()
        if (state?.status === 'done' || state?.status === 'failed') return state
        if (Date.now() > deadline) return state
        await new Promise(resolve => setTimeout(resolve, 10))
    }
}

beforeEach(async () => {
    await resetDb()
    env.local.data.clear()
    env.local.data.set('rl:settings', { lang: 'en' })
    env.sync.data.clear()
    env.sync.data.set(LEGACY_KEY, { url: LEGACY_KEY, title: 'Legacy page', date: NOW - 1000 })
    env.calls.badges.length = 0
    env.calls.titles.length = 0
    globalThis.chrome = /** @type {any} */ (env.chrome)
})

const env = createChrome()
const previousChrome = /** @type {any} */ (globalThis).chrome
const previousFetch = globalThis.fetch
globalThis.chrome = /** @type {any} */ (env.chrome)
globalThis.fetch = /** @type {any} */ (async () => {
    throw new Error('network access is forbidden')
})
registerLifecycle()

afterAll(async () => {
    await closeDb()
    // Leave the process-wide globals as they were: the other test files run in
    // the same process and bring their own chrome and IndexedDB.
    Object.assign(globalThis, { chrome: previousChrome, fetch: previousFetch })
})

describe('alarms on wake-up', () => {
    test('a wake-up creates missing alarms and never restarts a running one', async () => {
        env.alarms.clear()
        await ensureAlarms()
        expect([...env.alarms.keys()].sort()).toEqual([RETRY_ALARM, TRASH_ALARM].sort())

        const running = env.alarms.get(TRASH_ALARM)
        env.alarms.delete(RETRY_ALARM)
        await ensureAlarms()
        expect(env.alarms.get(TRASH_ALARM)).toBe(running)
        expect(env.alarms.has(RETRY_ALARM)).toBe(true)
    })
})

describe('migration on startup', () => {
    test('onInstalled migrates the legacy storage and writes the state key', async () => {
        const state = await dispatchAndWait(listeners.installed[0])

        expect(state).toBeDefined()
        expect(state.status).toBe('done')

        const items = await repository.listItems({})
        expect(items.items).toHaveLength(1)
        expect(items.items[0].title).toBe('Legacy page')
        expect(items.items[0].url).toBe(LEGACY_KEY)
        expect(env.sync.data.has(LEGACY_KEY)).toBe(false)
    })

    test('a second run does nothing and adds no duplicates', async () => {
        await dispatchAndWait(listeners.installed[0])
        const first = await migrationState()
        const before = await repository.listItems({})

        const again = await dispatchAndWait(listeners.startup[0])

        expect(again?.status).toBe('done')
        expect(again?.finishedAt).toBe(first.finishedAt)
        expect(again?.checksum).toBe(first.checksum)
        const after = await repository.listItems({})
        expect(after.items).toHaveLength(before.items.length)
        expect(after.items.map(/** @type {any} */ item => item.id)).toEqual(
            before.items.map(/** @type {any} */ item => item.id)
        )
    })

    test('a failed migration is logged and does not stop the other startup steps', async () => {
        env.chrome.storage.sync.get = async () => {
            throw new Error('sync storage is unavailable')
        }

        const state = await dispatchAndWait(listeners.installed[0])

        expect(state.status).toBe('failed')
        expect(typeof state.error).toBe('string')

        const deadline = Date.now() + 1000
        while (env.calls.badges.length === 0 && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 10))
        }
        expect(env.calls.badges.length).toBeGreaterThan(0)
    })
})
