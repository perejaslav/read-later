// @ts-check

/**
 * The single door between the service worker and every page of the extension.
 *
 * A message is `{type, payload}`; the answer is always `{ok: true, data}` or
 * `{ok: false, code, message}`. Nothing here touches storage: the router only
 * validates who is talking and which size, then hands the payload to the
 * handler registered for the type.
 */

/** Any message above this size is refused before a handler sees it. */
export const MAX_MESSAGE_BYTES = 1024 * 1024

/** A bulk action may name at most this many records. */
export const MAX_IDS = 5000

/**
 * Every RPC type of the contract. Tasks 07 and 08 register handlers for the
 * sync and progress rows here; the shape of the envelope never changes.
 */
export const RPC = /** @type {const} */ ({
    SAVE_PAGE: 'item:save-page',
    SAVE_URL: 'item:save-url',
    SET_STATUS: 'item:set-status',
    UPDATE: 'item:update',
    DELETE_FOREVER: 'item:delete-forever',
    UNDO: 'item:undo',
    OPEN: 'item:open',
    LIST_QUERY: 'list:query',
    FOLDERS_LIST: 'folders:list',
    FOLDERS_RENAME: 'folders:rename',
    COUNTS_GET: 'counts:get',
    SETTINGS_GET: 'settings:get',
    SETTINGS_SET: 'settings:set',
    SYNC_STATUS: 'sync:status',
    SYNC_NOW: 'sync:now',
    TRASH_PURGE: 'trash:purge',
    PERMISSIONS_STATUS: 'permissions:status',
    PROGRESS_GET: 'progress:get',
    PROGRESS_UPDATE: 'progress:update',
    ITEMS_CHANGED: 'items:changed',
})

/**
 * @typedef {{ok: true, data?: any}} RpcSuccess
 * @typedef {{ok: false, code: string, message: string}} RpcFailure
 * @typedef {RpcSuccess|RpcFailure} RpcResult
 * @typedef {(payload: any, sender: any) => RpcResult|Promise<RpcResult>} RpcHandler
 * @typedef {{registerHandlers: (map: Record<string, RpcHandler>) => void,
 *            handleMessage: (message: any, sender: any) => Promise<RpcResult>,
 *            types: () => string[]}} Router
 */

/**
 * @param {string} code
 * @param {string} message
 * @returns {RpcFailure}
 */
function failure (code, message) {
    return { ok: false, code, message }
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isObject (value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @returns {string}
 */
function extensionId () {
    return globalThis.chrome?.runtime?.id ?? ''
}

/**
 * Serialized size, in bytes, of the whole envelope.
 * @param {unknown} message
 * @returns {number}
 */
function messageBytes (message) {
    try {
        const json = JSON.stringify(message)
        if (typeof json !== 'string') return Number.POSITIVE_INFINITY
        return new TextEncoder().encode(json).length
    } catch {
        return Number.POSITIVE_INFINITY
    }
}

/**
 * @param {unknown} url
 * @returns {boolean}
 */
function isHttpUrl (url) {
    if (typeof url !== 'string') return false
    try {
        const parsed = new URL(url)
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
        return false
    }
}

/**
 * A page of the extension may ask for anything. A content script is a guest on
 * a web page: it may only report progress (`progress:*`), and only from an
 * http(s) page inside a tab.
 * @param {string} type
 * @param {any} sender
 * @returns {boolean}
 */
function senderAllowed (type, sender) {
    const id = extensionId()
    if (!id || !isObject(sender) || sender.id !== id) return false

    const url = typeof sender.url === 'string' ? sender.url : ''
    if (url.startsWith(`chrome-extension://${id}/`)) return true

    return type.startsWith('progress:') && Boolean(sender.tab) && isHttpUrl(sender.url)
}

/**
 * @param {unknown} result
 * @returns {RpcResult}
 */
function normalizeResult (result) {
    if (!isObject(result)) {
        return failure('internal', 'The handler returned no answer')
    }
    if (result.ok === true) {
        return { ok: true, data: result.data }
    }
    if (result.ok === false && typeof result.code === 'string') {
        return {
            ok: false,
            code: result.code,
            message: typeof result.message === 'string' ? result.message : '',
        }
    }
    return failure('internal', 'The handler returned no answer')
}

/**
 * Build an isolated router. The module-level one below is what the worker uses;
 * a test (or another task) can take its own without touching the shared map.
 * @returns {Router}
 */
export function createRouter () {
    /** @type {Map<string, RpcHandler>} */
    const handlers = new Map()

    /** @param {Record<string, RpcHandler>} map */
    function registerHandlers (map) {
        if (!isObject(map)) return
        for (const [type, handler] of Object.entries(map)) {
            if (typeof type !== 'string' || type === '') continue
            if (typeof handler !== 'function') continue
            handlers.set(type, handler)
        }
    }

    /**
     * @param {any} message
     * @param {any} sender
     * @returns {Promise<RpcResult>}
     */
    async function handleMessage (message, sender) {
        if (!isObject(message) || typeof message.type !== 'string' || message.type === '') {
            return failure('invalid-message', 'The message has no type')
        }

        const type = message.type
        const payload = message.payload

        if (messageBytes(message) > MAX_MESSAGE_BYTES) {
            return failure('message-too-large', 'The message is larger than 1 MiB')
        }

        if (!senderAllowed(type, sender)) {
            return failure('forbidden-sender', 'The sender may not use this command')
        }

        const handler = handlers.get(type)
        if (!handler) {
            return failure('unknown-type', `Unknown message type: ${type}`)
        }

        const ids = isObject(payload) ? payload.ids : undefined
        if (Array.isArray(ids) && ids.length > MAX_IDS) {
            return failure('too-many-ids', `At most ${MAX_IDS} ids are allowed`)
        }

        try {
            return normalizeResult(await handler(payload, sender))
        } catch (error) {
            return failure('internal', /** @type {any} */ (error)?.message || 'The handler failed')
        }
    }

    return {
        registerHandlers,
        handleMessage,
        types: () => [...handlers.keys()],
    }
}

const defaultRouter = createRouter()

/** @type {(map: Record<string, RpcHandler>) => void} */
export const registerHandlers = defaultRouter.registerHandlers

/** @type {(message: any, sender: any) => Promise<RpcResult>} */
export const handleMessage = defaultRouter.handleMessage

export { failure }
