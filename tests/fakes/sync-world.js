// @ts-check

/**
 * Two virtual devices sharing one `chrome.storage.sync`, each with its own
 * `chrome.storage.local` and its own change listeners.
 *
 * A write from a device reaches every *other* device the way Chrome does: the
 * change event arrives asynchronously with `{oldValue, newValue}`. The writing
 * device does not hear its own change here, so a test can tell a remote arrival
 * from a local write. `world.settle()` waits until the listeners have run.
 */

/**
 * @typedef {{oldValue?: unknown, newValue?: unknown}} StorageChange
 * @typedef {{keys: Record<string, any>, listeners: Set<Function>, failures: Map<string, Error>}} AreaState
 */

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function clone (value) {
    if (value === undefined) return undefined
    return structuredClone(value)
}

/**
 * @param {Record<string, any>} keys
 * @param {string|string[]|Record<string, unknown>|null|undefined} wanted
 * @returns {Record<string, any>}
 */
function pick (keys, wanted) {
    if (wanted === null || wanted === undefined) return clone(keys) ?? {}
    if (typeof wanted === 'string') {
        const result = {}
        if (wanted in keys) result[wanted] = clone(keys[wanted])
        return result
    }
    if (Array.isArray(wanted)) {
        const result = {}
        for (const key of wanted) {
            if (key in keys) result[key] = clone(keys[key])
        }
        return result
    }
    const result = { ...wanted }
    for (const key of Object.keys(wanted)) {
        if (key in keys) result[key] = clone(keys[key])
    }
    return result
}

/**
 * @param {Record<string, any>} selected
 * @returns {number}
 */
function bytesOf (selected) {
    return new TextEncoder().encode(JSON.stringify(selected)).length
}

export function createSyncWorld ({ initial = {} } = {}) {
    /** @type {Record<string, any>} */
    const shared = clone(initial) ?? {}
    /** @type {Map<string, {local: AreaState, listeners: Set<Function>}>} */
    const devices = new Map()

    /** @type {Promise<unknown>[]} */
    const pending = []

    /**
     * Listeners of every device except the writer run; their promises are kept
     * so `settle()` can wait for the handler that `storage.onChanged` started.
     * @param {AreaState} area
     * @param {Record<string, StorageChange>} changes
     * @param {string} areaName
     * @param {string|null} origin
     */
    function emit (area, changes, areaName, origin) {
        if (Object.keys(changes).length === 0) return
        for (const [name, device] of devices) {
            if (name === origin) continue
            for (const listener of [...device.listeners]) {
                try {
                    const result = listener(clone(changes), areaName)
                    if (result && typeof result.then === 'function') pending.push(result)
                } catch {
                    // A throwing listener is the listener's problem.
                }
            }
        }
    }

    /**
     * @param {string|null} origin
     * @returns {chrome.storage.StorageArea}
     */
    function sharedSyncArea (origin) {
        /** @type {Map<string, Error>} */
        const failures = new Map()
        const owner = origin === null ? null : devices.get(origin)
        const record = owner?.local ?? { keys: {}, listeners: new Set(), failures }

        return /** @type {any} */ ({
            async get (wanted) {
                const error = record.failures.get('sync.get')
                if (error) { record.failures.delete('sync.get'); throw error }
                return pick(shared, wanted)
            },
            async set (items) {
                const error = record.failures.get('sync.set')
                if (error) { record.failures.delete('sync.set'); throw error }
                /** @type {Record<string, StorageChange>} */
                const changes = {}
                for (const [key, value] of Object.entries(items)) {
                    changes[key] = { oldValue: clone(shared[key]), newValue: clone(value) }
                    shared[key] = clone(value)
                }
                emit({ keys: shared, listeners: new Set(), failures }, changes, 'sync', origin)
            },
            async remove (wanted) {
                const error = record.failures.get('sync.remove')
                if (error) { record.failures.delete('sync.remove'); throw error }
                const list = Array.isArray(wanted) ? wanted : [wanted]
                /** @type {Record<string, StorageChange>} */
                const changes = {}
                for (const key of list) {
                    if (!(key in shared)) continue
                    changes[key] = { oldValue: clone(shared[key]), newValue: undefined }
                    delete shared[key]
                }
                emit({ keys: shared, listeners: new Set(), failures }, changes, 'sync', origin)
            },
            async clear () {
                const changes = Object.fromEntries(
                    Object.keys(shared).map(key => [key, { oldValue: clone(shared[key]), newValue: undefined }])
                )
                for (const key of Object.keys(shared)) delete shared[key]
                emit({ keys: shared, listeners: new Set(), failures }, changes, 'sync', origin)
            },
            async getBytesInUse (wanted) {
                return bytesOf(pick(shared, wanted))
            },
        })
    }

    /**
     * @param {string} name
     */
    function createDevice (name) {
        /** @type {AreaState} */
        const local = { keys: {}, listeners: new Set(), failures: new Map() }
        const listeners = new Set()
        devices.set(name, { local, listeners })

        const localArea = /** @type {any} */ ({
            async get (wanted) {
                const error = local.failures.get('local.get')
                if (error) { local.failures.delete('local.get'); throw error }
                return pick(local.keys, wanted)
            },
            async set (items) {
                const error = local.failures.get('local.set')
                if (error) { local.failures.delete('local.set'); throw error }
                /** @type {Record<string, StorageChange>} */
                const changes = {}
                for (const [key, value] of Object.entries(items)) {
                    changes[key] = { oldValue: clone(local.keys[key]), newValue: clone(value) }
                    local.keys[key] = clone(value)
                }
                emit(local, changes, 'local', null)
            },
            async remove (wanted) {
                const list = Array.isArray(wanted) ? wanted : [wanted]
                /** @type {Record<string, StorageChange>} */
                const changes = {}
                for (const key of list) {
                    if (!(key in local.keys)) continue
                    changes[key] = { oldValue: clone(local.keys[key]), newValue: undefined }
                    delete local.keys[key]
                }
                emit(local, changes, 'local', null)
            },
            async clear () {
                local.keys = {}
            },
            async getBytesInUse (wanted) {
                return bytesOf(pick(local.keys, wanted))
            },
        })

        const device = {
            name,
            local,
            chrome: {
                storage: {
                    local: localArea,
                    sync: sharedSyncArea(name),
                    onChanged: {
                        /** @param {Function} listener */
                        addListener (listener) { listeners.add(listener) },
                        /** @param {Function} listener */
                        removeListener (listener) { listeners.delete(listener) },
                        /** @param {Function} listener */
                        hasListener (listener) { return listeners.has(listener) },
                    },
                },
            },
            /**
             * Make the next call of `area.method` fail the way Chrome fails
             * when the quota is spent or the network is gone.
             * @param {string} method
             * @param {Error} [error]
             */
            failSync (method, error = new Error(`chrome.storage.sync.${method} failed`)) {
                local.failures.set(`sync.${method}`, error)
            },
        }

        return device
    }

    return {
        device: createDevice,
        /** @returns {Record<string, any>} */
        dumpSync () {
            return clone(shared) ?? {}
        },
        /**
         * A write from another device the world has not seen yet.
         * @param {Record<string, unknown>} items
         */
        remoteSet (items) {
            const changes = {}
            for (const [key, value] of Object.entries(items)) {
                changes[key] = { oldValue: clone(shared[key]), newValue: clone(value) }
            }
            for (const key of Object.keys(items)) shared[key] = clone(items[key])
            emit({ keys: shared, listeners: new Set(), failures: new Map() }, changes, 'sync', null)
        },
        /** @param {string|string[]} keys */
        remoteRemove (keys) {
            const list = Array.isArray(keys) ? keys : [keys]
            const changes = {}
            for (const key of list) {
                if (!(key in shared)) continue
                changes[key] = { oldValue: clone(shared[key]), newValue: undefined }
                delete shared[key]
            }
            emit({ keys: shared, listeners: new Set(), failures: new Map() }, changes, 'sync', null)
        },
        /**
         * Emptiness of a freshly installed profile: keys go without events.
         */
        reset () {
            for (const key of Object.keys(shared)) delete shared[key]
            for (const [, device] of devices) {
                device.local.keys = {}
                device.local.failures.clear()
            }
            pending.length = 0
        },
        /**
         * Wait until every listener that a change started has finished.
         * @returns {Promise<void>}
         */
        async settle () {
            for (let round = 0; round < 4; round += 1) {
                const batch = pending.splice(0)
                await Promise.allSettled(batch)
                await new Promise(resolve => setTimeout(resolve, 0))
            }
        },
    }
}
