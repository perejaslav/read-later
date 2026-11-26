// For chrome.storage functions:
// https://developer.chrome.com/extensions/storage

const LOCAL_SAVED_PREFIX = 'saved:'
export const ARCHIVE_ITEM_LIMIT = 10000
// Once the Archive is full, saving removes this many more of the oldest
// pages, so the saves that follow don't each read every archived page.
export const ARCHIVE_TRIM_HEADROOM = 100
const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000
// Time ranges are whole days, so saving applies them at most hourly.
const ARCHIVE_RETENTION_INTERVAL = 60 * 60 * 1000
const SYNC_RETRY_DELAY = 60000
let rebalancePromise
let syncRetryAfter = 0

const isSyncLimitError = error =>
    /quota|MAX_WRITE_OPERATIONS/i.test(error?.message)

const isSyncItemLimitError = error =>
    /QUOTA_BYTES_PER_ITEM/i.test(error?.message)

function deferSyncRetry (error) {
    if (isSyncLimitError(error) && !isSyncItemLimitError(error)) {
        syncRetryAfter = Date.now() + SYNC_RETRY_DELAY
    }
}

const canRetrySync = () => Date.now() >= syncRetryAfter

class Storage {
    constructor (where) {
        this.storage = chrome.storage[where]
    }

    get (key) {
        return new Promise((resolve, reject) => {
            this.storage.get(key, data => {
                const error = chrome.runtime.lastError
                error ? reject(new Error(error.message)) : resolve(data)
            })
        })
    }

    set (page) {
        return new Promise((resolve, reject) => {
            const data = page.url ? { [page.url]: page } : page
            this.storage.set(data, () => {
                const error = chrome.runtime.lastError
                error ? reject(new Error(error.message)) : resolve()
            })
        })
    }

    remove (key) {
        return new Promise((resolve, reject) => {
            this.storage.remove(key, () => {
                const error = chrome.runtime.lastError
                error ? reject(new Error(error.message)) : resolve()
            })
        })
    }

    clear () {
        return new Promise((resolve, reject) => {
            this.storage.clear(() => {
                const error = chrome.runtime.lastError
                error ? reject(new Error(error.message)) : resolve()
            })
        })
    }

    getKeys () {
        return new Promise((resolve, reject) => {
            this.storage.getKeys(keys => {
                const error = chrome.runtime.lastError
                error ? reject(new Error(error.message)) : resolve(keys)
            })
        })
    }

    getBytesInUse (key) {
        return new Promise((resolve, reject) => {
            this.storage.getBytesInUse(key, bytes => {
                const error = chrome.runtime.lastError
                error ? reject(new Error(error.message)) : resolve(bytes)
            })
        })
    }

    // NOTICE: This returns an Array of objects.
    async sortByLatest () {
        const pages = await this.get()
        return Object.values(pages).
            filter(page => !page.isOptions).
            sort((a, b) => b.date - a.date)
    }

    async getPosition (url) {
        const pages = await this.get()
        const page = pages[url]
        return {
            scroll: {
                top:    page.scroll.top,
                height: page.scroll.height,
            },
            video:  {
                currentTime:  page.video.currentTime,
                playbackRate: page.video.playbackRate,
            },
        }
    }
}

class SyncStorage extends Storage {
    constructor () {
        super('sync')
    }

    async set (page) {
        await super.set(page)
        syncRetryAfter = 0
    }
}

class LocalStorage extends Storage {
    constructor () {
        super('local')
    }

    // Counts archived pages from their keys, without reading the pages.
    // Undefined where Chrome can't list keys (before Chrome 130).
    async count () {
        if (!this.storage.getKeys) return undefined
        const keys = await this.getKeys()
        return keys.filter(key =>
            key !== 'options' && !key.startsWith(LOCAL_SAVED_PREFIX)).length
    }

    async get (key) {
        const data = await super.get(key)
        if (key) return data

        return Object.fromEntries(
            Object.entries(data)
                .filter(([storedKey]) => !storedKey.startsWith(LOCAL_SAVED_PREFIX))
        )
    }
}

class LocalSavedStorage extends Storage {
    constructor () {
        super('local')
        this.prefix = LOCAL_SAVED_PREFIX
    }

    async get (key) {
        if (key) {
            const prefixedKey = this.prefix + key
            const data = await super.get(prefixedKey)
            return data[prefixedKey] ? { [key]: data[prefixedKey] } : {}
        }

        // The Archive shares local storage, up to 10,000 pages. Where Chrome
        // can list keys (Chrome 130+), read only the saved pages' values.
        const keys = this.storage.getKeys
            ? (await this.getKeys()).filter(storedKey => storedKey.startsWith(this.prefix))
            : null
        const data = await super.get(keys)
        return Object.fromEntries(
            Object.entries(data)
                .filter(([storedKey]) => storedKey.startsWith(this.prefix))
                .map(([storedKey, page]) => [storedKey.slice(this.prefix.length), page])
        )
    }

    set (page) {
        const data = page.url
            ? { [this.prefix + page.url]: page }
            : Object.fromEntries(
                Object.entries(page)
                    .map(([key, value]) => [this.prefix + key, value])
            )
        return super.set(data)
    }

    remove (key) {
        const prefixedKey = Array.isArray(key)
            ? key.map(value => this.prefix + value)
            : this.prefix + key
        return super.remove(prefixedKey)
    }

    async clear () {
        const pages = await this.get()
        const keys = Object.keys(pages)
        if (keys.length) await this.remove(keys)
    }
}

class SessionStorage extends Storage {
    constructor () {
        super('session')
    }

    async getArray (key) {
        const data = await this.get(key)
        return data[key]
    }

    async setArray (key, value) {
        const data = await this.getArray(key)
        data.push(value)
        await this.set({ [key]: data })
    }

    async popArray (key) {
        const data = await this.getArray(key)
        const result = data.pop()
        await this.storage.set({ [key]: data })
        return result
    }

    async initSessionKeys () {
        await this.set({ deletedSyncUrls: [] })
    }
}

export const sync = new SyncStorage()
export const local = new LocalStorage()
export const localSaved = new LocalSavedStorage()
export const session = new SessionStorage()

export async function getOptions () {
    const { options: localOptions } = await local.get('options')
    const { options: syncOptions } = await sync.get('options')
    const legacyItemPopover = localOptions?.itemPopover
        ?? syncOptions?.itemPopover
    const legacyHistoryMode = localOptions?.historyMode
        ?? syncOptions?.historyMode
    const legacyHistoryRetentionDays = localOptions?.historyRetentionDays
        ?? syncOptions?.historyRetentionDays
    const options = {
        ...localOptions,
        ...syncOptions,
        // Failed sync writes must still take effect on this computer.
        ...(localOptions?.syncPending ? localOptions : {}),
        itemHoverMode: localOptions?.itemHoverMode
            ?? syncOptions?.itemHoverMode
            ?? (legacyItemPopover === false ? 'never' : 'details'),
        selectedItemIconMode: localOptions?.selectedItemIconMode
            ?? syncOptions?.selectedItemIconMode
            ?? 'always',
        countFormat: localOptions?.countFormat
            ?? syncOptions?.countFormat
            ?? 'slash',
        archiveMode: localOptions?.archiveMode
            ?? syncOptions?.archiveMode
            ?? legacyHistoryMode ?? true,
        archiveRetentionDays: localOptions?.archiveRetentionDays
            ?? syncOptions?.archiveRetentionDays
            ?? legacyHistoryRetentionDays ?? 0,
    }
    delete options.hybrid
    delete options.localOnly
    delete options.itemPopover
    delete options.historyMode
    delete options.historyRetentionDays
    delete options.fontFamily
    delete options.syncPending
    return options
}

export async function setOptions (options) {
    const previousOptions = await getOptions()
    const nextOptions = { ...previousOptions, ...options }
    nextOptions.archiveRetentionDays = Math.max(
        0,
        Number(nextOptions.archiveRetentionDays) || 0
    )

    const savedOptions = { ...nextOptions, isOptions: true }
    delete savedOptions.hybrid
    delete savedOptions.localOnly
    delete savedOptions.itemPopover
    delete savedOptions.historyMode
    delete savedOptions.historyRetentionDays
    delete savedOptions.fontFamily
    delete savedOptions.syncPending
    await local.set({ options: { ...savedOptions, syncPending: true } })

    const syncOptions = { ...savedOptions }
    delete syncOptions.itemHoverMode
    delete syncOptions.selectedItemIconMode
    delete syncOptions.countFormat
    delete syncOptions.archiveMode
    delete syncOptions.archiveRetentionDays
    let syncError

    try {
        await sync.set({ options: syncOptions })
    } catch (error) {
        syncError = error
        console.warn('Read Later: options saved locally only.', error)
    }

    if (!syncError) await local.set({ options: savedOptions })

    if (savedOptions.archiveMode) {
        await cleanupArchive({
            retentionDays: savedOptions.archiveRetentionDays,
        })
    }

    return {
        options: savedOptions,
        syncError,
        error:   syncError,
    }
}

export async function sortSavedByLatest () {
    const [syncPages, overflowPages] = await Promise.all([
        sync.sortByLatest(),
        localSaved.sortByLatest(),
    ])
    const pagesByUrl = new Map(syncPages.map(page => [page.url, page]))
    overflowPages.forEach(page => pagesByUrl.set(page.url, page))
    return [...pagesByUrl.values()].sort((a, b) => b.date - a.date)
}

export async function getSavedPosition (url) {
    const overflowPage = await localSaved.get(url)
    if (overflowPage[url]) return localSaved.getPosition(url)
    return sync.getPosition(url)
}

export async function setSavedPage (page) {
    const options = await getOptions()
    if (options.archiveMode) {
        await setArchivePage(page, options.archiveRetentionDays)
    }

    if (!canRetrySync()) {
        await localSaved.set(page)
        return { syncSaved: false, deferred: true }
    }

    try {
        await sync.set(page)
        syncRetryAfter = 0
        await localSaved.remove(page.url)
        await rebalanceHybridStorage()
        return { syncSaved: true }
    } catch (error) {
        deferSyncRetry(error)
        await localSaved.set(page)
        try {
            await sync.remove(page.url)
        } catch (removeError) {
            console.warn(
                'Read Later: unable to remove stale synced page.',
                removeError
            )
        }
        if (!isSyncLimitError(error)) {
            console.warn('Read Later: page saved as local overflow.', error)
        }
        return { syncSaved: false, error }
    }
}

async function setArchivePage (page, retentionDays) {
    const existingPage = await local.get(page.url)
    const limitBeforeSave = ARCHIVE_ITEM_LIMIT - (existingPage[page.url] ? 0 : 1)
    const now = Date.now()
    const { archiveCleanedAt = 0 } = await session.get('archiveCleanedAt')
    const isRetentionDue = now - archiveCleanedAt >= ARCHIVE_RETENTION_INTERVAL
    await cleanupArchive({
        limit:         limitBeforeSave,
        headroom:      ARCHIVE_TRIM_HEADROOM,
        retentionDays: isRetentionDue ? retentionDays : 0,
        now,
    })
    await local.set(page)
}

export async function cleanupArchive ({
    limit = ARCHIVE_ITEM_LIMIT,
    // Extra pages to remove when over the limit.
    headroom = 0,
    retentionDays,
    now = Date.now(),
} = {}) {
    if (retentionDays === undefined) {
        retentionDays = (await getOptions()).archiveRetentionDays
    }

    // Reading every archived page is slow, so skip it when there's no time
    // range and the Archive is known to be within its limit.
    const count = await local.count()
    if (!(retentionDays > 0) && count <= limit) return 0

    const cutoff = retentionDays > 0
        ? now - retentionDays * DAY_IN_MILLISECONDS
        : 0
    const pages = await local.sortByLatest()
    const keep = pages.length > limit ? limit - headroom : limit
    const oldestUrls = pages
        .filter((page, index) => index >= keep || cutoff && page.date < cutoff)
        .map(page => page.url)
    if (oldestUrls.length) await local.remove(oldestUrls)
    if (cutoff) await session.set({ archiveCleanedAt: now })
    return oldestUrls.length
}

export async function isSyncNearQuota () {
    const bytes = await sync.getBytesInUse(null)
    return bytes >= chrome.storage.sync.QUOTA_BYTES * 0.9
}

export async function isSyncFull () {
    const bytes = await sync.getBytesInUse(null)
    const items = await sync.get()
    return bytes >= chrome.storage.sync.QUOTA_BYTES * 0.99
        || Object.keys(items).length >= chrome.storage.sync.MAX_ITEMS
}

export async function getSyncCapacity () {
    const items = await sync.get()
    const keys = Object.keys(items)
    const pageKeys = keys.filter(key => items[key]?.url)
    const bytesUsed = await sync.getBytesInUse(null)
    const pageBytes = pageKeys.length
        ? await sync.getBytesInUse(pageKeys)
        : 0
    const averagePageBytes = pageKeys.length
        ? pageBytes / pageKeys.length
        : 0
    const remainingBytes = Math.max(
        0,
        chrome.storage.sync.QUOTA_BYTES - bytesUsed
    )
    const remainingByBytes = averagePageBytes
        ? Math.floor(remainingBytes / averagePageBytes)
        : Infinity
    const remainingByCount = Math.max(
        0,
        chrome.storage.sync.MAX_ITEMS - keys.length
    )
    const remainingItems = Math.max(
        0,
        Math.min(remainingByBytes, remainingByCount)
    )

    return {
        isNearQuota: bytesUsed >= chrome.storage.sync.QUOTA_BYTES * 0.9
            || remainingItems <= 20,
        remainingItems,
    }
}

export async function getLocalOverflowCount () {
    return (await getLocalOverflowUrls()).length
}

export async function getLocalOverflowUrls () {
    const localPages = await localSaved.sortByLatest()
    const syncPages = await sync.sortByLatest()
    const syncUrls = new Set(syncPages.map(page => page.url))
    return localPages
        .filter(page => !syncUrls.has(page.url))
        .map(page => page.url)
}

export async function removeHybridSavedPage (url) {
    await Promise.all([
        localSaved.remove(url),
        sync.remove(url),
    ])
}

export async function rebalanceHybridStorage () {
    if (rebalancePromise) return rebalancePromise

    rebalancePromise = promoteLocalOverflow()
    try {
        return await rebalancePromise
    } finally {
        rebalancePromise = undefined
    }
}

async function promoteLocalOverflow () {
    if (!canRetrySync()) return

    const pages = (await localSaved.sortByLatest()).reverse()
    for (const page of pages) {
        try {
            await sync.set(page)
            syncRetryAfter = 0
            await localSaved.remove(page.url)
        } catch (error) {
            // An oversized item cannot fit, but later items still might.
            if (isSyncItemLimitError(error)) continue
            deferSyncRetry(error)
            if (!isSyncLimitError(error)) {
                console.warn('Read Later: local overflow sync failed.', error)
            }
            break
        }
    }
}

export function onSyncChanged (callback) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'sync') {
            syncRetryAfter = 0
            callback(changes)
        }
    })
}
