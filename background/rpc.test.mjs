// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'

const {
    MAX_IDS,
    MAX_MESSAGE_BYTES,
    createRouter,
    handleMessage,
    registerHandlers,
} = await import('./rpc.js')

const EXTENSION_ID = 'testid'

const pageSender = {
    id: EXTENSION_ID,
    url: `chrome-extension://${EXTENSION_ID}/popup/popup.html`,
}

const contentSender = {
    id: EXTENSION_ID,
    url: 'https://example.com/article',
    tab: { id: 7, url: 'https://example.com/article' },
}

beforeEach(() => {
    globalThis.chrome = /** @type {any} */ ({
        runtime: {
            id: EXTENSION_ID,
            getURL: path => `chrome-extension://${EXTENSION_ID}/${path}`,
        },
    })
})

describe('handleMessage envelope', () => {
    test('answers an unknown type without throwing', async () => {
        const response = await handleMessage({ type: 'nope:at-all' }, pageSender)

        expect(response).toEqual({
            ok: false,
            code: 'unknown-type',
            message: expect.any(String),
        })
    })

    test('rejects a message without a string type', async () => {
        const router = createRouter()

        expect(await router.handleMessage(/** @type {any} */ ({}), pageSender)).toEqual({
            ok: false,
            code: 'invalid-message',
            message: expect.any(String),
        })
        expect(await router.handleMessage(/** @type {any} */ (null), pageSender)).toEqual({
            ok: false,
            code: 'invalid-message',
            message: expect.any(String),
        })
    })

    test('refuses a sender from another extension', async () => {
        const router = createRouter()
        router.registerHandlers({ 'list:query': async () => ({ ok: true, data: {} }) })

        const response = await router.handleMessage(
            { type: 'list:query' },
            { id: 'someone-else', url: 'chrome-extension://someone-else/popup.html' }
        )

        expect(response.ok).toBe(false)
        expect(response.code).toBe('forbidden-sender')
    })

    test('refuses an extension page whose URL is outside the extension', async () => {
        const router = createRouter()
        router.registerHandlers({ 'list:query': async () => ({ ok: true, data: {} }) })

        const response = await router.handleMessage(
            { type: 'list:query' },
            { id: EXTENSION_ID, url: 'https://evil.example/popup.html' }
        )

        expect(response.ok).toBe(false)
        expect(response.code).toBe('forbidden-sender')
    })

    test('lets a content script send only progress types', async () => {
        const router = createRouter()
        router.registerHandlers({
            'progress:update': async () => ({ ok: true, data: { saved: true } }),
            'item:save-url': async () => ({ ok: true, data: {} }),
        })

        const allowed = await router.handleMessage({ type: 'progress:update' }, contentSender)
        expect(allowed).toEqual({ ok: true, data: { saved: true } })

        const refused = await router.handleMessage(
            { type: 'item:save-url', payload: { url: 'https://example.com' } },
            contentSender
        )
        expect(refused.ok).toBe(false)
        expect(refused.code).toBe('forbidden-sender')
    })

    test('refuses a content script without an http origin', async () => {
        const router = createRouter()
        router.registerHandlers({ 'progress:update': async () => ({ ok: true, data: {} }) })

        const response = await router.handleMessage(
            { type: 'progress:update' },
            { id: EXTENSION_ID, url: 'chrome://settings', tab: { id: 3 } }
        )

        expect(response.ok).toBe(false)
        expect(response.code).toBe('forbidden-sender')
    })
})

describe('handleMessage limits', () => {
    test('refuses a payload larger than one mebibyte', async () => {
        const router = createRouter()
        router.registerHandlers({ 'import:apply': async () => ({ ok: true, data: {} }) })

        const padding = 'x'.repeat(MAX_MESSAGE_BYTES + 10)
        const response = await router.handleMessage(
            { type: 'import:apply', payload: { text: padding } },
            pageSender
        )

        expect(response.ok).toBe(false)
        expect(response.code).toBe('message-too-large')
    })

    test('accepts a message just below the limit', async () => {
        const router = createRouter()
        router.registerHandlers({ 'import:apply': async () => ({ ok: true, data: { report: 'ok' } }) })

        const padding = 'x'.repeat(MAX_MESSAGE_BYTES - 200)
        const response = await router.handleMessage(
            { type: 'import:apply', payload: { text: padding } },
            pageSender
        )

        expect(response).toEqual({ ok: true, data: { report: 'ok' } })
    })

    test('refuses more than five thousand ids', async () => {
        const router = createRouter()
        router.registerHandlers({ 'item:delete-forever': async () => ({ ok: true, data: { deleted: 0 } }) })

        const ids = Array.from({ length: MAX_IDS + 1 }, (_, index) => `id-${index}`)
        const response = await router.handleMessage(
            { type: 'item:delete-forever', payload: { ids } },
            pageSender
        )

        expect(response.ok).toBe(false)
        expect(response.code).toBe('too-many-ids')
    })
})

describe('handleMessage handlers', () => {
    test('passes the payload to the handler and returns its data', async () => {
        const router = createRouter()
        /** @type {any} */
        let received = null
        router.registerHandlers({
            'list:query': async (payload, sender) => {
                received = { payload, sender }
                return { ok: true, data: { items: [], total: 0 } }
            },
        })

        const response = await router.handleMessage(
            { type: 'list:query', payload: { section: 'inbox' } },
            pageSender
        )

        expect(response).toEqual({ ok: true, data: { items: [], total: 0 } })
        expect(received.payload).toEqual({ section: 'inbox' })
        expect(received.sender).toBe(pageSender)
    })

    test('turns a thrown handler into a failure instead of crashing', async () => {
        const router = createRouter()
        router.registerHandlers({
            'list:query': async () => {
                throw new Error('database exploded')
            },
        })

        const response = await router.handleMessage({ type: 'list:query' }, pageSender)

        expect(response.ok).toBe(false)
        expect(response.code).toBe('internal')
        expect(response.message).toContain('database exploded')
    })

    test('passes a handler failure through unchanged', async () => {
        const router = createRouter()
        router.registerHandlers({
            'item:undo': async () => ({ ok: false, code: 'confirm-required', message: 'Ask first' }),
        })

        const response = await router.handleMessage({ type: 'item:undo' }, pageSender)

        expect(response).toEqual({ ok: false, code: 'confirm-required', message: 'Ask first' })
    })

    test('registerHandlers adds a handler without dropping the earlier ones', async () => {
        const router = createRouter()
        router.registerHandlers({ 'counts:get': async () => ({ ok: true, data: { inbox: 1 } }) })
        router.registerHandlers({ 'settings:get': async () => ({ ok: true, data: {} }) })

        expect(await router.handleMessage({ type: 'counts:get' }, pageSender)).toEqual({
            ok: true,
            data: { inbox: 1 },
        })
        expect(await router.handleMessage({ type: 'settings:get' }, pageSender)).toEqual({
            ok: true,
            data: {},
        })
    })

    test('the module registry serves registered handlers', async () => {
        registerHandlers({ 'counts:get': async () => ({ ok: true, data: { inbox: 0 } }) })

        expect(await handleMessage({ type: 'counts:get' }, pageSender)).toEqual({
            ok: true,
            data: { inbox: 0 },
        })
    })
})
