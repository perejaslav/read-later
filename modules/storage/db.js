// @ts-check

/**
 * The single local database of the extension.
 *
 * `read-later` v1 holds the records and, in the same database, everything a
 * record needs to stay consistent: the durable outbox, undo snapshots, deletion
 * markers and the raw dump taken before a migration. Settings and migration
 * flags live in `chrome.storage.local`, never here.
 *
 * A transaction is the only unit of work: `withTx` commits every write of the
 * callback or aborts all of them, so a record and its outbox job can never
 * disagree.
 */

export const DB_NAME = 'read-later'
export const DB_VERSION = 1

/** Store names, shared instead of string literals. */
export const STORE = /** @type {const} */ ({
    ITEMS: 'items',
    OUTBOX: 'outbox',
    UNDO: 'undo',
    TOMBSTONES: 'tombstones',
    BACKUP: 'backup',
})

/**
 * @typedef {'db-unavailable'|'quota'} StorageFailureCode
 * @typedef {{ok: false, code: StorageFailureCode, message: string}} StorageFailure
 * @typedef {{get: (key?: any) => Promise<any>, getAll: (query?: any) => Promise<any[]>,
 *            put: (value: any) => Promise<any>, add: (value: any) => Promise<any>,
 *            delete: (key: any) => Promise<void>, count: (query?: any) => Promise<number>,
 *            index: (name: string) => IndexHandle,
 *            raw: IDBObjectStore}} StoreHandle
 * @typedef {{get: (key?: any) => Promise<any>, getAll: (query?: any) => Promise<any[]>,
 *            count: (query?: any) => Promise<number>}} IndexHandle
 * @typedef {{tx: IDBTransaction, store: (name: string) => StoreHandle}} TxContext
 */

/**
 * @param {StorageFailureCode} code
 * @param {string} message
 * @returns {StorageFailure}
 */
export function storageFailure (code, message) {
    return { ok: false, code, message }
}

/**
 * @param {unknown} value
 * @returns {value is StorageFailure}
 */
export function isStorageFailure (value) {
    if (!value || typeof value !== 'object') return false
    const candidate = /** @type {any} */ (value)
    return candidate.ok === false && typeof candidate.code === 'string'
}

/**
 * Map anything thrown by IndexedDB to the failure shape the rest of the
 * extension understands.
 * @param {unknown} error
 * @returns {StorageFailure}
 */
export function toStorageFailure (error) {
    if (isStorageFailure(error)) return error
    const name = /** @type {any} */ (error)?.name
    const message = /** @type {any} */ (error)?.message
    if (name === 'QuotaExceededError') {
        return storageFailure('quota', 'The browser storage is full')
    }
    return storageFailure('db-unavailable', message || 'The local database is unavailable')
}

/**
 * The schema of v1. Running it twice on the same version is harmless: every
 * step is guarded by `objectStoreNames`.
 * @param {IDBDatabase} db
 */
function upgrade (db) {
    if (!db.objectStoreNames.contains(STORE.ITEMS)) {
        const items = db.createObjectStore(STORE.ITEMS, { keyPath: 'id' })
        items.createIndex('canonicalKey', 'canonicalKey', { unique: true })
        items.createIndex('status', 'status')
        items.createIndex('createdAt', 'createdAt')
        items.createIndex('updatedAt', 'updatedAt')
        items.createIndex('lastOpenedAt', 'lastOpenedAt')
        items.createIndex('domain', 'domain')
        items.createIndex('syncState', 'syncState')
    }

    if (!db.objectStoreNames.contains(STORE.OUTBOX)) {
        const outbox = db.createObjectStore(STORE.OUTBOX, { keyPath: 'seq', autoIncrement: true })
        outbox.createIndex('nextAt', 'nextAt')
    }

    if (!db.objectStoreNames.contains(STORE.UNDO)) {
        const undo = db.createObjectStore(STORE.UNDO, { keyPath: 'key', autoIncrement: true })
        undo.createIndex('expiresAt', 'expiresAt')
    }

    if (!db.objectStoreNames.contains(STORE.TOMBSTONES)) {
        const tombstones = db.createObjectStore(STORE.TOMBSTONES, { keyPath: 'id' })
        tombstones.createIndex('deletedAt', 'deletedAt')
    }

    if (!db.objectStoreNames.contains(STORE.BACKUP)) {
        db.createObjectStore(STORE.BACKUP, { keyPath: 'key' })
    }
}

/** @type {Promise<IDBDatabase>|null} */
let connection = null

/**
 * Open — or reuse — the database. A failed open is not cached, so the next
 * call tries again.
 * @returns {Promise<IDBDatabase>}
 */
export function openDb () {
    if (connection) return connection

    connection = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined' || !indexedDB) {
            reject(storageFailure('db-unavailable', 'IndexedDB is not available in this browser'))
            return
        }

        /** @type {IDBOpenDBRequest} */
        let request
        try {
            request = indexedDB.open(DB_NAME, DB_VERSION)
        } catch (error) {
            reject(toStorageFailure(error))
            return
        }

        request.onupgradeneeded = () => upgrade(request.result)
        request.onsuccess = () => {
            const db = request.result
            db.onversionchange = () => {
                db.close()
                connection = null
            }
            resolve(db)
        }
        request.onerror = () => reject(toStorageFailure(request.error))
        request.onblocked = () => reject(storageFailure('db-unavailable', 'Another tab is blocking the database'))
    })

    connection.catch(() => {
        connection = null
    })

    return connection
}

/**
 * Close the connection. Used by tests and before a schema upgrade.
 * @returns {Promise<void>}
 */
export function closeDb () {
    if (!connection) return Promise.resolve()
    const pending = connection
    connection = null
    return pending.then(db => db.close(), () => undefined)
}

/**
 * @param {IDBRequest} request
 * @returns {Promise<any>}
 */
function requestResult (request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
}

/**
 * @param {IDBObjectStore} store
 * @param {string} name
 * @returns {IndexHandle}
 */
function indexHandle (store, name) {
    const index = () => store.index(name)
    return {
        get: key => requestResult(index().get(key)),
        getAll: query => requestResult(index().getAll(query)),
        count: query => requestResult(index().count(query)),
    }
}

/**
 * @param {IDBTransaction} tx
 * @param {string} name
 * @returns {StoreHandle}
 */
function storeHandle (tx, name) {
    const store = tx.objectStore(name)
    return {
        raw: store,
        get: key => requestResult(store.get(key)),
        getAll: query => requestResult(store.getAll(query)),
        put: value => requestResult(store.put(value)),
        add: value => requestResult(store.add(value)),
        delete: key => requestResult(store.delete(key)),
        count: query => requestResult(store.count(query)),
        index: indexName => indexHandle(store, indexName),
    }
}

/**
 * Run `fn` inside one IndexedDB transaction over `stores`.
 *
 * The callback must not await anything but IndexedDB requests: a real browser
 * commits the transaction as soon as the microtask queue drains.
 * @template T
 * @param {string[]} stores
 * @param {IDBTransactionMode} mode
 * @param {(ctx: TxContext) => T|Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTx (stores, mode, fn) {
    const db = await openDb()
    let tx
    try {
        tx = db.transaction(stores, mode)
    } catch (error) {
        throw toStorageFailure(error)
    }

    const settled = new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve(undefined)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error || storageFailure('db-unavailable', 'The transaction was aborted'))
    })

    let result
    try {
        result = await fn({ tx, store: name => storeHandle(tx, name) })
    } catch (error) {
        try {
            tx.abort()
        } catch {
            // The transaction already finished; nothing left to abort.
        }
        settled.catch(() => {})
        throw toStorageFailure(error)
    }

    try {
        await settled
    } catch (error) {
        throw toStorageFailure(error)
    }

    return result
}
