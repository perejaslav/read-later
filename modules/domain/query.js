// @ts-check

import { STATUS, DAY_MS, FINISHED_PERCENT, itemFolder, minutesLeft, progressPercent } from './item.js'

/**
 * Search, filtering, sorting and counters for the popup and the archive page.
 *
 * @typedef {'all'|'inbox'|'archived'|'trashed'} Section
 * @typedef {'all'|'unread'|'in-progress'|'finished'|'video'|'pinned'|'short'} Filter
 * @typedef {'all'|'video'|'article'} ItemType
 * @typedef {'all'|'local'|'pending'|'synced'|'error'} Source
 * @typedef {'all'|'today'|'week'|'month'|'year'} DateWindow
 * @typedef {import('./item.js').Item} Item
 * @typedef {Object} Query
 * @property {Section} [section]
 * @property {Filter} [filter]
 * @property {string} [search]
 * @property {ItemType} [type]
 * @property {'all'|'unread'|'in-progress'|'finished'} [progress]
 * @property {Source} [source]
 * @property {DateWindow} [date]
 * @property {'all'|'5'|'15'|'long'} [time]  // minutes left
 * @property {string|null} [folder]  // null/undefined = any, '' = no folder
 * @property {number} [now]
 * @typedef {'createdAt'|'lastOpenedAt'|'title'|'progress'} SortField
 * @typedef {'asc'|'desc'} SortDirection
 */

/**
 * `today` is a rolling window of the last 24 hours, not a calendar day, so the
 * filter behaves the same in every time zone.
 * @type {Record<Exclude<DateWindow, 'all'>, number>}
 */
const DATE_WINDOWS = {
    today: DAY_MS,
    week: 7 * DAY_MS,
    month: 30 * DAY_MS,
    year: 365 * DAY_MS,
}

/**
 * @param {Item} item
 * @returns {ItemType}
 */
function itemType (item) {
    return item.progress?.video ? 'video' : 'article'
}

/**
 * @param {Item} item
 * @returns {'unread'|'in-progress'|'finished'}
 */
function progressState (item) {
    const percent = progressPercent(item)
    if (percent === null || percent <= 0) return 'unread'
    if (percent >= FINISHED_PERCENT) return 'finished'
    return 'in-progress'
}

/**
 * @param {string} haystack
 * @param {string} needle
 * @returns {boolean}
 */
function includesText (haystack, needle) {
    return String(haystack ?? '').toLowerCase().includes(needle)
}

/**
 * @param {Item} item
 * @param {string} search
 * @returns {boolean}
 */
export function matchesQuery (item, search) {
    const needle = String(search ?? '').trim().toLowerCase()
    if (needle === '') return true

    if (includesText(item.title, needle)) return true
    if (includesText(item.url, needle)) return true
    if (includesText(item.domain, needle)) return true
    if (includesText(itemFolder(item), needle)) return true

    return false
}

/** An unknown length matches no time filter. @param {Item} item @param {string} time */
function matchesTime (item, time) {
    const minutes = minutesLeft(item)
    if (minutes === null) return false
    return time === 'long' ? minutes > 15 : minutes <= Number(time)
}

/**
 * @param {Item} item
 * @param {Query} query
 * @returns {boolean}
 */
function matchesFilters (item, query) {
    const { time = 'all', filter = 'all', type = 'all', progress = 'all', source = 'all', date = 'all', folder, now = Date.now() } = query

    if (typeof folder === 'string' && itemFolder(item) !== folder) return false
    if (filter === 'video' && itemType(item) !== 'video') return false
    if (filter === 'pinned' && !item.pinned) return false
    if (filter === 'short' && !matchesTime(item, '5')) return false
    if (time !== 'all' && !matchesTime(item, time)) return false
    if (filter === 'unread' && progressState(item) !== 'unread') return false
    if (filter === 'in-progress' && progressState(item) !== 'in-progress') return false
    if (filter === 'finished' && progressState(item) !== 'finished') return false

    if (type !== 'all' && itemType(item) !== type) return false
    if (progress !== 'all' && progressState(item) !== progress) return false
    if (source !== 'all' && item.syncState !== source) return false

    if (date !== 'all') {
        const windowSize = DATE_WINDOWS[date]
        if (windowSize !== undefined && item.createdAt < now - windowSize) return false
    }

    return true
}

/**
 * @param {Item[]} items
 * @param {Query} [query]
 * @returns {Item[]}
 */
export function filterItems (items, query = {}) {
    const { section = 'all', search = '' } = query
    return items.filter(item => {
        if (section !== 'all' && item.status !== section) return false
        if (!matchesQuery(item, search)) return false
        return matchesFilters(item, query)
    })
}

/**
 * @param {Item} item
 * @param {SortField} sort
 * @returns {number|null|string}
 */
function sortValue (item, sort) {
    switch (sort) {
        case 'title':
            return item.title
        case 'lastOpenedAt':
            return item.lastOpenedAt ?? 0
        case 'progress':
            return progressPercent(item)
        case 'createdAt':
        default:
            return item.createdAt
    }
}

/**
 * Sort by `createdAt`, `lastOpenedAt`, `title` or `progress`, in either
 * direction. Records with no progress are always last. Titles are compared
 * with the user's collation when `locale` is given, otherwise with the
 * runtime's own locale.
 * @param {Item[]} items
 * @param {SortField} [sort]
 * @param {SortDirection} [dir]
 * @param {string} [locale]
 * @returns {Item[]}
 */
export function sortItems (items, sort = 'createdAt', dir = 'desc', locale = '') {
    const sign = dir === 'asc' ? 1 : -1
    const collator = sort === 'title'
        ? new Intl.Collator(locale || undefined, { sensitivity: 'base' })
        : null

    return [...items].sort((a, b) => {
        const left = sortValue(a, sort)
        const right = sortValue(b, sort)

        if (sort === 'progress') {
            if (left === null && right === null) return 0
            if (left === null) return 1
            if (right === null) return -1
        }

        if (sort === 'title') {
            return /** @type {Intl.Collator} */ (collator).compare(String(left), String(right)) * sign
        }

        const order = Number(left) - Number(right)
        return order * sign
    })
}

/**
 * Folder names of one section with their record counts, plus how many records
 * have no folder. The list is derived from the records: there is no folder
 * registry, so empty folders do not exist.
 * @param {Item[]} items
 * @param {{section?: Section, locale?: string}} [options]
 * @returns {{folders: Array<{name: string, count: number}>, unfiled: number}}
 */
export function countFolders (items, { section = 'all', locale = '' } = {}) {
    /** @type {Map<string, number>} */
    const counts = new Map()
    let unfiled = 0

    for (const item of Array.isArray(items) ? items : []) {
        if (section !== 'all' && item.status !== section) continue
        const name = itemFolder(item)
        if (name === '') {
            unfiled += 1
            continue
        }
        counts.set(name, (counts.get(name) ?? 0) + 1)
    }

    const collator = new Intl.Collator(locale || undefined, { sensitivity: 'base' })
    const folders = [...counts]
        .map(([name, count]) => ({ name, count }))
        .sort((left, right) => collator.compare(left.name, right.name) || (left.name < right.name ? -1 : 1))

    return { folders, unfiled }
}

/**
 * @param {Item[]} items
 * @returns {{inbox: number, archived: number, trashed: number}}
 */
export function countItems (items) {
    const counts = { inbox: 0, archived: 0, trashed: 0 }
    for (const item of items) {
        if (item.status === STATUS.INBOX) counts.inbox += 1
        else if (item.status === STATUS.ARCHIVED) counts.archived += 1
        else if (item.status === STATUS.TRASHED) counts.trashed += 1
    }
    return counts
}
