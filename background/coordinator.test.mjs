// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = /** @type {typeof globalThis.IDBKeyRange} */ (/** @type {unknown} */ (IDBKeyRange))

const { DB_NAME, STORE, closeDb, withTx } = await import('../modules/storage/db.js')
const repository = await import('../modules/storage/repository.js')
const { getSettings, setSettings } = await import('../modules/storage/settings.js')
const { RPC, createRouter } = await import('./rpc.js')
const { createHandlers } = await import('./handlers.js')
const { ensureMenus } = await import('./menus.js')
const { TRASH_ALARM, handleAlarm } = await import('./alarms.js')

const NOW = 1764000000000
const DAY = 24 * 60 * 60 * 1000
const EXTENSION_ID = 'testid'
const PAGE = { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/popup/popup.html` }

const router = createRouter()
router.registerHandlers(createHandlers())

/**
 * @param {string} type
 * @param {any} [payload]
 */
async function call (type, payload) {
    return router.handleMessage({ type, payload }, PAGE)
}

/** @type {any} */
let env

/**
 * A stand-in for the parts of `chrome` the coordinator touches.
 */
function createChrome () {
    /** @type {Map<string, any>} */
    const storage = new Map()
    const calls = {
        badge: /** @type {string[]} */ ([]),
        removed: /** @type {number[]} */ ([]),
        countAtRemove: /** @type {number|null} */ (null),
        created: /** @type {any[]} */ ([]),
        updated: /** @type {any[]} */ ([]),
        menus: /** @type {any[]} */ ([]),
        messages: /** @type {any[]} */ ([]),
        executed: 0,
        fetched: 0,
    }

    const info = {
        url: 'https://example.com/a?utm_source=letter',
        title: 'Captured title',
        scroll: {
            scrollTop: 50,
            scrollHeight: 200,
            viewportHeight: 100,
            ratio: 0.25,
            anchor: null,
            capturedAt: NOW,
        },
        video: null,
    }

    const chrome = {
        runtime: {
            id: EXTENSION_ID,
            getURL: path => `chrome-extension://${EXTENSION_ID}/${path}`,
            sendMessage: async (/** @type {any} */ message) => {
                calls.messages.push(message)
            },
            onMessage: { addListener: () => {} },
        },
        i18n: { getUILanguage: () => 'en-US' },
        tabs: {
            query: async () => [{ id: 7, url: info.url, title: info.title }],
            get: async (/** @type {number} */ id) => ({ id, url: info.url, title: info.title }),
            create: async (/** @type {any} */ options) => {
                calls.created.push(options)
                return { id: 42 }
            },
            update: async (/** @type {number} */ id, /** @type {any} */ options) => {
                calls.updated.push({ id, options })
                return { id }
            },
            remove: async (/** @type {number} */ id) => {
                calls.removed.push(id)
                calls.countAtRemove = await withTx([STORE.ITEMS], 'readonly', async ctx =>
                    ctx.store(STORE.ITEMS).count())
            },
            onUpdated: { addListener: () => {}, removeListener: () => {} },
        },
        scripting: {
            executeScript: async () => {
                calls.executed += 1
                return [{ result: info }]
            },
        },
        action: {
            setBadgeText: async (/** @type {any} */ options) => {
                calls.badge.push(options.text)
            },
            setBadgeBackgroundColor: async () => {},
            setTitle: async () => {},
            setBadgeTextColor: async () => {},
        },
        storage: {
            local: {
                get: async (/** @type {string} */ key) => ({ [key]: storage.get(key) }),
                set: async (/** @type {Record<string, any>} */ values) => {
                    for (const [key, value] of Object.entries(values)) storage.set(key, value)
                },
            },
        },
        commands: {
            getAll: async () => [{ name: 'save-page', shortcut: 'Alt+Shift+S' }],
        },
        permissions: {
            getAll: async () => ({
                permissions: ['storage', 'alarms'],
                origins: [
                    'https://example.com/*',
                    'http://plain.test/*',
                    'chrome-extension://testid/*',
                    'ftp://files.test/*',
                ],
            }),
        },
        contextMenus: {
            create: (/** @type {any} */ properties, /** @type {any} */ callback) => {
                calls.menus.push(properties)
                if (callback) callback()
            },
            removeAll: async () => {},
        },
        alarms: {
            create: async () => {},
            onAlarm: { addListener: () => {} },
        },
    }

    return { chrome, calls, info }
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
 * @param {string} url
 * @param {{title?: string, now?: number}} [options]
 */
async function seed (url, { title, now = NOW } = {}) {
    const result = await repository.savePage({ url, title, now, deviceId: 'dev' })
    if (!result.ok) throw new Error(`seed failed: ${result.code}`)
    return result.item
}

beforeEach(async () => {
    await resetDb()
    env = createChrome()
    globalThis.chrome = /** @type {any} */ (env.chrome)
    globalThis.fetch = /** @type {any} */ (async url => {
        env.calls.fetched += 1
        if (String(url).startsWith('chrome-extension://')) {
            return { ok: false, json: async () => ({}) }
        }
        throw new Error('network access is forbidden')
    })
})

describe('item:save-page', () => {
    test('takes the title, URL and position from the active tab and saves one record', async () => {
        const response = await call(RPC.SAVE_PAGE, {})

        expect(response.ok).toBe(true)
        expect(response.data.created).toBe(true)
        expect(response.data.item.title).toBe('Captured title')
        expect(response.data.item.progress.scroll.ratio).toBe(0.25)
        expect(env.calls.executed).toBe(1)
        expect(env.calls.fetched).toBe(0)
        expect(env.calls.badge.at(-1)).toBe('1')
        expect(env.calls.messages.at(-1)).toEqual({
            type: RPC.ITEMS_CHANGED,
            payload: { scope: 'inbox' },
        })
    })

    test('saves the same page twice without a duplicate and keeps the progress', async () => {
        const first = await call(RPC.SAVE_PAGE, {})
        await setSettings({ trackReading: false, trackVideo: false })
        env.info.title = 'A better title'

        const second = await call(RPC.SAVE_PAGE, {})

        expect(first.ok).toBe(true)
        expect(second.ok).toBe(true)
        expect(second.data.created).toBe(false)
        expect(second.data.item.id).toBe(first.data.item.id)
        expect(second.data.item.title).toBe('A better title')
        expect(second.data.item.progress.scroll.ratio).toBe(0.25)
        expect(second.data.undo).toBeUndefined()

        const list = await call(RPC.LIST_QUERY, {})
        expect(list.data.items).toHaveLength(1)
        expect(list.data.counts.inbox).toBe(1)
    })

    test('explains why an internal page cannot be saved and writes nothing', async () => {
        env.chrome.tabs.query = async () => [{ id: 9, url: 'chrome://settings', title: 'Settings' }]

        const response = await call(RPC.SAVE_PAGE, {})

        expect(response.ok).toBe(false)
        expect(response.code).toBe('restricted')
        expect(response.message.length).toBeGreaterThan(0)
        expect(env.calls.executed).toBe(0)
        const list = await call(RPC.LIST_QUERY, {})
        expect(list.data.items).toHaveLength(0)
    })

    test('does not fetch the site when the injected script cannot read it', async () => {
        env.chrome.scripting.executeScript = async () => {
            throw new Error('Cannot access contents of the page')
        }

        const response = await call(RPC.SAVE_PAGE, {})

        expect(response.ok).toBe(false)
        expect(response.code).toBe('restricted')
        expect(env.calls.fetched).toBe(0)
    })
})

describe('bookmarks:import-html', () => {
    test('imports a file above the message limit that was uploaded in parts', async () => {
        const link = `<DT><A HREF="https://example.com/bookmark" ICON="data:${'x'.repeat(1100000)}">Bookmark</A>`
        for (let offset = 0; offset < link.length; offset += 300000) {
            await call('import:upload', { uploadId: 'marks', chunk: link.slice(offset, offset + 300000) })
        }

        const response = await call('bookmarks:import-html', { uploadId: 'marks' })

        expect(response.ok).toBe(true)
        expect(response.data.report.accepted).toBe(1)
        const left = await withTx([STORE.BACKUP], 'readonly', ctx => ctx.store(STORE.BACKUP).count())
        expect(left).toBe(0)
    })
})

describe('item:save-url', () => {
    test('saves the link text and URL without opening a tab or a request', async () => {
        const response = await call(RPC.SAVE_URL, {
            url: 'https://example.com/read?utm_campaign=digest',
            title: 'Link text',
        })

        expect(response.ok).toBe(true)
        expect(response.data.item.title).toBe('Link text')
        expect(env.calls.created).toHaveLength(0)
        expect(env.calls.fetched).toBe(0)
        expect(env.calls.executed).toBe(0)
    })

    test('rejects an empty URL', async () => {
        const response = await call(RPC.SAVE_URL, { url: '' })

        expect(response.ok).toBe(false)
        expect(response.code).toBe('invalid')
    })
})

describe('save and close', () => {
    test('closes the tab only after the record is committed', async () => {
        await setSettings({ saveAndClose: true })

        const response = await call(RPC.SAVE_PAGE, {})

        expect(response.ok).toBe(true)
        expect(env.calls.removed).toEqual([7])
        expect(env.calls.countAtRemove).toBe(1)
    })

    test('keeps the tab open when the write failed', async () => {
        await setSettings({ saveAndClose: true })
        const db = await import('../modules/storage/db.js').then(module => module.openDb())
        const proto = Object.getPrototypeOf(db.transaction(STORE.ITEMS, 'readonly').objectStore(STORE.ITEMS))
        const originalPut = proto.put
        proto.put = function() {
            throw new DOMException('The quota has been exceeded', 'QuotaExceededError')
        }

        /** @type {any} */
        let response
        try {
            response = await call(RPC.SAVE_PAGE, {})
        } finally {
            proto.put = originalPut
        }

        expect(response.ok).toBe(false)
        expect(response.code).toBe('quota')
        expect(env.calls.removed).toHaveLength(0)
    })
})

describe('saving a record back into the queue', () => {
    test('returns an archived record to the queue and hands out undo', async () => {
        const saved = await call(RPC.SAVE_URL, { url: 'https://example.com/comeback' })
        const id = saved.data.item.id
        await call(RPC.SET_STATUS, { id, status: 'archived' })

        const again = await call(RPC.SAVE_URL, { url: 'https://example.com/comeback', title: 'Back' })

        expect(again.ok).toBe(true)
        expect(again.data.created).toBe(false)
        expect(again.data.item.status).toBe('inbox')
        expect(again.data.undo.before.status).toBe('archived')

        const undone = await call(RPC.UNDO, {})
        expect(undone.data.undone).toBe(true)
        expect(undone.data.item.status).toBe('archived')
    })

    test('restores a trashed record and hands out undo', async () => {
        const saved = await call(RPC.SAVE_URL, { url: 'https://example.com/restored' })
        const id = saved.data.item.id
        await call(RPC.SET_STATUS, { id, status: 'trashed' })

        const again = await call(RPC.SAVE_URL, { url: 'https://example.com/restored' })

        expect(again.data.item.status).toBe('inbox')
        expect(again.data.undo.before.status).toBe('trashed')

        const undone = await call(RPC.UNDO, {})
        expect(undone.data.undone).toBe(true)
        expect(undone.data.item.status).toBe('trashed')
    })
})

describe('deletion needs confirmation', () => {
    test('refuses a permanent delete without confirm and keeps the record', async () => {
        const saved = await call(RPC.SAVE_URL, { url: 'https://example.com/gone' })
        const id = saved.data.item.id

        const refused = await call(RPC.DELETE_FOREVER, { ids: [id] })

        expect(refused).toEqual({
            ok: false,
            code: 'confirm-required',
            message: expect.any(String),
        })
        const stored = await repository.getItem(id)
        expect(stored.item).not.toBeNull()
    })

    test('deletes with confirm', async () => {
        const saved = await call(RPC.SAVE_URL, { url: 'https://example.com/gone' })

        const response = await call(RPC.DELETE_FOREVER, { ids: [saved.data.item.id], confirm: true })

        expect(response).toEqual({ ok: true, data: { deleted: 1 } })
        const stored = await repository.getItem(saved.data.item.id)
        expect(stored.item).toBeNull()
    })

    test('refuses to purge the trash without confirm', async () => {
        const refused = await call(RPC.TRASH_PURGE, {})

        expect(refused.ok).toBe(false)
        expect(refused.code).toBe('confirm-required')

        const allowed = await call(RPC.TRASH_PURGE, { confirm: true })
        expect(allowed.ok).toBe(true)
        expect(typeof allowed.data.deleted).toBe('number')
    })
})

describe('item:undo', () => {
    test('works after the worker restarted and the popup closed', async () => {
        const saved = await call(RPC.SAVE_URL, { url: 'https://example.com/undo' })
        const id = saved.data.item.id
        const trashed = await call(RPC.SET_STATUS, { id, status: 'trashed' })
        expect(trashed.ok).toBe(true)
        expect(trashed.data.undo.id).toBe(id)

        await closeDb()
        globalThis.chrome = /** @type {any} */ (env.chrome)

        const undone = await call(RPC.UNDO, {})

        expect(undone.ok).toBe(true)
        expect(undone.data.undone).toBe(true)
        expect(undone.data.item.status).toBe('inbox')
        const stored = await repository.getItem(id)
        expect(stored.item.status).toBe('inbox')

        const again = await call(RPC.UNDO, {})
        expect(again.data.undone).toBe(false)
        expect(again.data.reason).toBe('empty')
    })

    test('refuses with reason stale when the record changed later', async () => {
        const saved = await call(RPC.SAVE_URL, { url: 'https://example.com/stale' })
        const id = saved.data.item.id
        await call(RPC.SET_STATUS, { id, status: 'trashed' })
        await repository.setStatus(id, 'inbox', { now: Date.now() + 1, deviceId: 'dev' })
        await repository.updateItem(id, { title: 'Changed' }, { now: Date.now() + 2, deviceId: 'dev' })

        const undone = await call(RPC.UNDO, {})

        expect(undone.data.undone).toBe(false)
        expect(undone.data.reason).toBe('stale')
    })
})

describe('reading and settings over RPC', () => {
    test('serves the list, the counters and the search', async () => {
        await call(RPC.SAVE_URL, { url: 'https://example.com/one', title: 'One' })
        await call(RPC.SAVE_URL, { url: 'https://example.com/two', title: 'Two' })

        const list = await call(RPC.LIST_QUERY, { section: 'inbox', query: 'two', limit: 10 })

        expect(list.ok).toBe(true)
        expect(list.data.items.map(/** @type {any} */ item => item.title)).toEqual(['Two'])
        expect(list.data.total).toBe(1)
        expect(list.data.counts).toEqual({ inbox: 2, archived: 0, trashed: 0 })

        const counts = await call(RPC.COUNTS_GET, {})
        expect(counts.data).toEqual({ inbox: 2, archived: 0, trashed: 0 })
    })

    test('reads and writes the settings', async () => {
        const before = await call(RPC.SETTINGS_GET, {})
        expect(before.data.settings.openMode).toBe('new-active')

        const written = await call(RPC.SETTINGS_SET, { patch: { openMode: 'background' } })
        expect(written.data.settings.openMode).toBe('background')

        const after = await getSettings()
        expect(after.settings.openMode).toBe('background')
    })

    test('answers the local sync status and follows the sync switch', async () => {
        await call(RPC.SAVE_URL, { url: 'https://example.com/sync' })

        const local = await call(RPC.SYNC_STATUS, {})
        expect(local.ok).toBe(true)
        expect(local.data.state).toBe('local')
        expect(local.data.pending).toBeGreaterThan(0)
        expect(local.data.bytesInUse).toBe(0)
        expect(local.data.lastAt).toBeNull()

        await setSettings({ syncEnabled: false })
        const disabled = await call(RPC.SYNC_STATUS, {})
        expect(disabled.data.state).toBe('disabled')
    })

    test('reports the granted site origins and nothing else', async () => {
        const response = await call(RPC.PERMISSIONS_STATUS, {})

        expect(response).toEqual({
            ok: true,
            data: { granted: ['https://example.com/*', 'http://plain.test/*'] },
        })
    })

    test('answers an empty list when the permissions API is unavailable', async () => {
        delete env.chrome.permissions

        const response = await call(RPC.PERMISSIONS_STATUS, {})

        expect(response).toEqual({ ok: true, data: { granted: [] } })
    })
})

describe('item:open', () => {
    test('opens in a background tab and keeps the status', async () => {
        const saved = await call(RPC.SAVE_URL, { url: 'https://example.com/open' })

        const response = await call(RPC.OPEN, { id: saved.data.item.id, mode: 'background' })

        expect(response.ok).toBe(true)
        expect(env.calls.created.at(-1)).toEqual({ url: 'https://example.com/open', active: false })
        const stored = await repository.getItem(saved.data.item.id)
        expect(stored.item.status).toBe('inbox')
    })

    test('opens in the current tab without deleting or archiving', async () => {
        const saved = await call(RPC.SAVE_URL, { url: 'https://example.com/current' })

        const response = await call(RPC.OPEN, { id: saved.data.item.id, mode: 'current' })

        expect(response.ok).toBe(true)
        expect(env.calls.updated.at(-1)).toEqual({
            id: 7,
            options: { url: 'https://example.com/current' },
        })
        const stored = await repository.getItem(saved.data.item.id)
        expect(stored.item.status).toBe('inbox')
        expect(env.calls.removed).toHaveLength(0)
    })

    test('records lastOpenedAt as metadata and revives the "last opened" sort', async () => {
        const first = await call(RPC.SAVE_URL, { url: 'https://example.com/opened-first' })
        const second = await call(RPC.SAVE_URL, { url: 'https://example.com/opened-second' })
        await call(RPC.SET_STATUS, { id: first.data.item.id, status: 'archived' })
        await call(RPC.SET_STATUS, { id: second.data.item.id, status: 'archived' })

        const before = (await repository.getItem(second.data.item.id)).item
        expect(before.lastOpenedAt).toBe(0)

        const response = await call(RPC.OPEN, { id: second.data.item.id, mode: 'background' })
        expect(response.ok).toBe(true)

        const after = (await repository.getItem(second.data.item.id)).item
        expect(after.lastOpenedAt).toBeGreaterThan(0)
        expect(after.updatedAt).toBe(after.lastOpenedAt)
        expect(after.versions.metadata.c).toBe(before.versions.metadata.c + 1)
        expect(after.versions.status).toEqual(before.versions.status)
        expect(after.versions.progress).toEqual(before.versions.progress)
        expect(after.status).toBe('archived')

        const list = await call(RPC.LIST_QUERY, { section: 'archived', sort: 'lastOpenedAt', dir: 'desc' })
        expect(list.data.items[0].id).toBe(second.data.item.id)
        expect(list.data.items[0].lastOpenedAt).toBeGreaterThan(list.data.items[1].lastOpenedAt)
    })
})

describe('alarms and menus', () => {
    test('the trash alarm removes a record older than trashDays', async () => {
        const now = Date.now()
        const old = await seed('https://example.com/old', { now: now - 60 * DAY })
        await repository.setStatus(old.id, 'trashed', { now: now - 40 * DAY, deviceId: 'dev' })
        const recent = await seed('https://example.com/recent', { now: now - 2 * DAY })
        await repository.setStatus(recent.id, 'trashed', { now: now - DAY, deviceId: 'dev' })

        await handleAlarm({ name: TRASH_ALARM })

        expect((await repository.getItem(old.id)).item).toBeNull()
        expect((await repository.getItem(recent.id)).item).not.toBeNull()
    })

    test('creates exactly two context menu items: a page and a link', async () => {
        await ensureMenus()

        expect(env.calls.menus).toHaveLength(2)
        expect(env.calls.menus[0].contexts).toEqual(['page'])
        expect(env.calls.menus[1].contexts).toEqual(['link'])
        expect(env.calls.menus[0].id).not.toBe(env.calls.menus[1].id)
    })
})
