// @ts-check

/**
 * A stand-in for `chrome.storage` used by the storage tests: local, sync and
 * session areas with promise-style get/set/remove/clear, change events and a
 * one-shot failure switch.
 */

/**
 * @typedef {'local'|'sync'|'session'} AreaName
 * @typedef {{local?: Record<string, unknown>, sync?: Record<string, unknown>, session?: Record<string, unknown>}} InitialData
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
 * @typedef {Object} FakeStorage
 * @property {{storage: {local: any, sync: any, session: any, onChanged: {addListener: Function, removeListener: Function, hasListener: Function}}}} chrome
 * @property {(area: AreaName, method: string, error?: Error) => void} failNext
 * @property {(area: AreaName) => Record<string, unknown>} dump
 * @property {(area: AreaName, changes: Record<string, {oldValue?: unknown, newValue?: unknown}>) => void} emitChange
 */

/**
 * @param {InitialData} [initial]
 * @returns {FakeStorage}
 */
export function createChromeStorage (initial = {}) {
    /** @type {Record<AreaName, Record<string, unknown>>} */
    const areas = {
        local: clone(initial.local ?? {}),
        sync: clone(initial.sync ?? {}),
        session: clone(initial.session ?? {}),
    }

    /** @type {Set<Function>} */
    const listeners = new Set()
    /** @type {Map<string, Error>} */
    const failures = new Map()

    /**
     * @param {AreaName} area
     * @param {Record<string, {oldValue?: unknown, newValue?: unknown}>} changes
     */
    function emitChange (area, changes) {
        if (Object.keys(changes).length === 0) return
        for (const listener of [...listeners]) listener(clone(changes), area)
    }

    /**
     * @param {AreaName} area
     * @param {string} method
     */
    function checkFailure (area, method) {
        const key = `${area}.${method}`
        const error = failures.get(key)
        if (error) {
            failures.delete(key)
            throw error
        }
    }

    /**
     * @param {AreaName} area
     * @returns {Record<string, unknown>}
     */
    function readAll (area) {
        return clone(areas[area]) ?? {}
    }

    /**
     * @param {AreaName} area
     * @param {string|string[]|Record<string, unknown>|null|undefined} keys
     * @returns {Record<string, unknown>}
     */
    function readKeys (area, keys) {
        const all = readAll(area)
        if (keys === null || keys === undefined) return all
        if (typeof keys === 'string') {
            const result = {}
            if (keys in all) result[keys] = all[keys]
            return result
        }
        if (Array.isArray(keys)) {
            const result = {}
            for (const key of keys) {
                if (key in all) result[key] = all[key]
            }
            return result
        }
        const result = { ...keys }
        for (const key of Object.keys(keys)) {
            if (key in all) result[key] = all[key]
        }
        return result
    }

    /**
     * @param {AreaName} area
     * @returns {any}
     */
    function areaApi (area) {
        return {
            /**
             * @param {string|string[]|Record<string, unknown>|null} [keys]
             */
            async get (keys) {
                checkFailure(area, 'get')
                return readKeys(area, keys)
            },
            /** @param {Record<string, unknown>} items */
            async set (items) {
                checkFailure(area, 'set')
                /** @type {Record<string, {oldValue?: unknown, newValue?: unknown}>} */
                const changes = {}
                for (const [key, value] of Object.entries(items)) {
                    changes[key] = { oldValue: clone(areas[area][key]), newValue: clone(value) }
                    areas[area][key] = clone(value)
                }
                emitChange(area, changes)
            },
            /** @param {string|string[]} keys */
            async remove (keys) {
                checkFailure(area, 'remove')
                const list = Array.isArray(keys) ? keys : [keys]
                /** @type {Record<string, {oldValue?: unknown, newValue?: unknown}>} */
                const changes = {}
                for (const key of list) {
                    if (!(key in areas[area])) continue
                    changes[key] = { oldValue: clone(areas[area][key]), newValue: undefined }
                    delete areas[area][key]
                }
                emitChange(area, changes)
            },
            async clear () {
                checkFailure(area, 'clear')
                /** @type {Record<string, {oldValue?: unknown, newValue?: unknown}>} */
                const changes = {}
                for (const [key, value] of Object.entries(areas[area])) {
                    changes[key] = { oldValue: clone(value), newValue: undefined }
                }
                areas[area] = {}
                emitChange(area, changes)
            },
            /** @param {string|string[]|null} [keys] */
            async getBytesInUse (keys) {
                return new TextEncoder().encode(JSON.stringify(readKeys(area, keys))).length
            },
        }
    }

    return {
        chrome: {
            storage: {
                local: areaApi('local'),
                sync: areaApi('sync'),
                session: areaApi('session'),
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
        failNext (area, method, error = new Error(`chrome.storage.${area}.${method} failed`)) {
            failures.set(`${area}.${method}`, error)
        },
        dump (area) {
            return readAll(area)
        },
        emitChange,
    }
}
