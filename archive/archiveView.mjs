// ---------------------------------------------------------------------------
// The archive page: sections, filters, sorting, paging and the render window.
//
// Everything below is pure. The page turns the filter state into a `list:query`
// payload and lets the service worker do the searching and sorting; the only
// thing the page computes itself is which slice of the result is on screen.
// ---------------------------------------------------------------------------

/** @typedef {'inbox'|'archived'|'trashed'} Section */
/** @typedef {'all'|'article'|'video'} TypeFilter */
/** @typedef {'all'|'unread'|'in-progress'|'finished'} ProgressFilter */
/** @typedef {'all'|'local'|'pending'|'synced'|'error'} SourceFilter */
/** @typedef {'all'|'today'|'week'|'month'|'year'} DateFilter */
/** @typedef {'createdAt'|'lastOpenedAt'|'title'|'progress'} SortField */
/** @typedef {'asc'|'desc'} SortDirection */
/** @typedef {(key: string, params?: Record<string, unknown>) => string} Translate */

import { storageLabel, storageState } from '../modules/ui/row.js'

/**
 * @typedef {Object} ViewState
 * @property {Section} section
 * @property {string} search
 * @property {TypeFilter} type
 * @property {ProgressFilter} progress
 * @property {SourceFilter} source
 * @property {DateFilter} date
 * @property {string} time
 * @property {string|null} folder  // null = any, '' = without a folder
 * @property {SortField} sort
 * @property {SortDirection} dir
 */

/** Tabs of the page, in the order the brief names them. */
export const SECTIONS = /** @type {const} */ (['inbox', 'archived', 'trashed'])

/** Select values for the folder filter; names are prefixed so `all` or an
 * empty string can never collide with a real folder. */
export const FOLDER_ALL = '__all__'
export const FOLDER_NONE = '__none__'
export const FOLDER_PREFIX = 'f:'

/**
 * @param {string|null} folder
 * @returns {string}
 */
export function folderSelectValue (folder) {
    if (folder === null) return FOLDER_ALL
    if (folder === '') return FOLDER_NONE
    return `${FOLDER_PREFIX}${folder}`
}

/**
 * @param {string} value
 * @returns {string|null}
 */
export function folderFromSelect (value) {
    if (value === FOLDER_ALL || typeof value !== 'string') return null
    if (value === FOLDER_NONE) return ''
    return value.startsWith(FOLDER_PREFIX) ? value.slice(FOLDER_PREFIX.length) : null
}

/** At most this many rows may live in the DOM at once. */
export const MAX_RENDER_ROWS = 200

/** How many records one `list:query` answer may carry. */
export const PAGE_SIZE = 200

/** @type {Record<Section, string>} */
const SECTION_LABELS = {
    inbox:    'archive_tab_inbox',
    archived: 'archive_tab_archived',
    trashed:  'archive_tab_trashed',
}

/** @type {Record<SortField, SortDirection>} */
const SORT_DIRECTIONS = {
    createdAt:    'desc',
    lastOpenedAt: 'desc',
    title:        'asc',
    progress:     'desc',
}

/**
 * @returns {ViewState}
 */
export function createState () {
    return {
        section:  'inbox',
        search:   '',
        type:     'all',
        progress: 'all',
        source:   'all',
        date:     'all',
        time:     'all',
        folder:   null,
        sort:     'createdAt',
        dir:      'desc',
    }
}

/**
 * A hash link such as `#archived` opens that section; anything unknown opens
 * the queue, so a broken link never leaves the page blank.
 * @param {string} [hash]
 * @returns {Section}
 */
export function normalizeSection (hash = '') {
    const name = String(hash).replace(/^#/, '')
    return SECTIONS.includes(/** @type {Section} */ (name))
        ? /** @type {Section} */ (name)
        : 'inbox'
}

/**
 * Where the archive sends the user for the two actions that leave the list.
 * @param {string} action
 * @returns {string|null}
 */
export function archiveRoute (action) {
    if (action === 'open-archive') return 'archive.html#inbox'
    if (action === 'help') return '../options/options.html#help'
    return null
}

/**
 * The accessible name of a row's checkbox: the record's title, not the label
 * of the "select all" button.
 * @param {any} item
 * @param {Translate} translate
 * @returns {string}
 */
export function checkboxLabel (item, translate) {
    const title = String(item?.title ?? '').trim() || translate('state_untitled')
    return translate('archive_select_row', { title })
}

/**
 * The storage badge of an archive row, worded exactly as in the popup row.
 * An unknown state reads as "Local", never as a raw dictionary key.
 * @param {any} item
 * @param {Translate} translate
 * @returns {{state: 'local'|'pending'|'synced'|'error', text: string}}
 */
export function archiveStorageBadge (item, translate) {
    return { state: storageState(item), text: storageLabel(item, translate) }
}

/**
 * True when the user narrowed the list in any way; the empty state uses it to
 * offer a way out instead of just saying there is nothing.
 * @param {ViewState} state
 * @returns {boolean}
 */
export function isFiltered (state) {
    if (String(state.search ?? '').trim() !== '') return true
    return state.type !== 'all' ||
        state.progress !== 'all' ||
        state.source !== 'all' ||
        state.date !== 'all' ||
        state.time !== 'all' ||
        state.folder !== null
}

/**
 * Clear the search and every filter, keeping the section and the chosen order.
 * @param {ViewState} state
 * @returns {ViewState}
 */
export function resetFilters (state) {
    return {
        ...state,
        search:   '',
        type:     'all',
        progress: 'all',
        source:   'all',
        date:     'all',
        time:     'all',
        folder:   null,
    }
}

/**
 * Choosing the field that is already active flips the direction; choosing a
 * new one starts from that field's natural direction (A→Z for titles, newest
 * or furthest first for the numeric fields).
 * @param {ViewState} state
 * @param {SortField} field
 * @returns {ViewState}
 */
export function withSort (state, field) {
    if (state.sort === field) {
        return { ...state, dir: state.dir === 'asc' ? 'desc' : 'asc' }
    }
    return { ...state, sort: field, dir: SORT_DIRECTIONS[field] ?? 'desc' }
}

/**
 * The `list:query` payload for one page of the current view.
 * @param {ViewState} state
 * @param {{offset?: number, limit?: number}} [page]
 * @returns {{section: Section, query: string, type: TypeFilter,
 *            progress: ProgressFilter, source: SourceFilter, date: DateFilter, time: string,
 *            folder: string|null, sort: SortField, dir: SortDirection,
 *            offset: number, limit: number}}
 */
export function toQuery (state, { offset = 0, limit = PAGE_SIZE } = {}) {
    return {
        section:  state.section,
        query:    String(state.search ?? '').trim(),
        type:     state.type,
        progress: state.progress,
        source:   state.source,
        date:     state.date,
        time:     state.time,
        folder:   state.folder,
        sort:     state.sort,
        dir:      state.dir,
        offset,
        limit,
    }
}

/**
 * Tabs with their counters. `counts` is the `counts` field of `list:query`,
 * which covers the whole base, not only the current filter.
 * @param {{inbox?: number, archived?: number, trashed?: number}} [counts]
 * @param {Section} [active]
 * @returns {Array<{id: Section, labelKey: string, count: number, href: string,
 *                  active: boolean}>}
 */
export function sectionTabs (counts = {}, active = 'inbox') {
    return SECTIONS.map(id => ({
        id,
        labelKey: SECTION_LABELS[id],
        count:    Number(counts[id]) || 0,
        href:     `#${id}`,
        active:   id === active,
    }))
}

/**
 * The message for a bulk folder move, or null when every record moved.
 * @param {number} total
 * @param {number} failed
 * @returns {{key: string, params: {failed: number, total: number}}|null}
 */
export function folderMoveSummary (total, failed) {
    const failures = Math.max(0, Math.floor(Number(failed) || 0))
    if (failures === 0) return null
    return {
        key: 'archive_folder_partial',
        params: { failed: failures, total: Math.max(0, Math.floor(Number(total) || 0)) },
    }
}

/**
 * Why the list is empty and what the user can do about it.
 * @param {ViewState} state
 * @param {number} total
 * @returns {{titleKey: string, messageKey: string|null, canReset: boolean}|null}
 */
export function describeEmpty (state, total) {
    if (total > 0) return null

    if (isFiltered(state)) {
        return {
            titleKey:   'archive_empty_search',
            messageKey: 'popup_empty_search_hint',
            canReset:   true,
        }
    }

    return { titleKey: 'archive_empty', messageKey: null, canReset: false }
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp (value, min, max) {
    return Math.min(max, Math.max(min, value))
}

/**
 * The slice of a long list that should be in the DOM for a given scroll
 * position. Rows are laid out on a fixed grid of `rowHeight` pixels, so the
 * window is contiguous and never wider than `MAX_RENDER_ROWS`.
 * @param {{total: number, scrollTop: number, viewportHeight: number,
 *          rowHeight: number, overscan?: number}} input
 * @returns {{start: number, end: number, count: number, offsetY: number,
 *            totalHeight: number}}
 */
export function computeWindow ({
    total,
    scrollTop,
    viewportHeight,
    rowHeight,
    overscan = 10,
}) {
    const count = Math.max(0, Math.floor(Number(total) || 0))
    const row = Number(rowHeight) > 0 ? Number(rowHeight) : 64
    const totalHeight = count * row

    if (count === 0) {
        return { start: 0, end: 0, count: 0, offsetY: 0, totalHeight: 0 }
    }

    const top = clamp(Number(scrollTop) || 0, 0, Math.max(0, totalHeight - 1))
    const visibleStart = Math.floor(top / row)
    const viewport = Math.max(0, Number(viewportHeight) || 0)
    const visibleEnd = Math.ceil((top + viewport) / row)
    const start = clamp(visibleStart - Math.max(0, Math.floor(overscan)), 0, count - 1)
    const end = Math.min(
        count,
        start + MAX_RENDER_ROWS,
        Math.max(start + 1, visibleEnd + Math.max(0, Math.floor(overscan)))
    )

    return {
        start,
        end,
        count: end - start,
        offsetY: start * row,
        totalHeight,
    }
}

/**
 * Split `[start, end)` into aligned requests of at most `size` records. Every
 * request is answered by one `list:query` page, so a window never asks for
 * more than the message contract allows.
 * @param {number} start
 * @param {number} end
 * @param {number} [size]
 * @returns {Array<{offset: number, limit: number}>}
 */
export function chunkRanges (start, end, size = PAGE_SIZE) {
    const first = Math.max(0, Math.floor(Number(start) || 0))
    const last = Math.max(first, Math.floor(Number(end) || 0))
    const step = Math.max(1, Math.floor(Number(size) || PAGE_SIZE))
    if (last <= first) return []

    const ranges = []
    const alignedStart = Math.floor(first / step) * step

    for (let offset = alignedStart; offset < last; offset += step) {
        ranges.push({ offset, limit: Math.min(step, last - offset) })
    }

    return ranges
}

// ---------------------------------------------------------------------------
// Legacy helpers of the upstream archive: site grouping, display URL, progress
// and key bindings. The new page uses the state layer above, but the fork keeps
// these exported (and tested) for the modules that still read them.
// ---------------------------------------------------------------------------

export function filterArchivePages (pages, query, site = '') {
    const normalizedQuery = query.trim().toLocaleLowerCase()

    return pages.filter(page => {
        if (site && getSiteName(page.url) !== site) return false
        if (!normalizedQuery) return true

        const searchableText = `${page.title || ''}\n${page.url || ''}`
            .toLocaleLowerCase()
        return searchableText.includes(normalizedQuery)
    })
}

export function getDisplayUrl (pageUrl) {
    try {
        const url = new URL(pageUrl)
        return `${url.hostname}${url.pathname === '/' ? '' : url.pathname}`
    } catch {
        return pageUrl
    }
}

export function getSiteName (pageUrl) {
    try {
        return new URL(pageUrl).hostname.replace(/^www\./, '') || pageUrl
    } catch {
        return pageUrl || ''
    }
}

// Sites ordered by how many pages they hold, then alphabetically.
export function countSites (pages) {
    const counts = new Map()
    for (const page of pages) {
        const site = getSiteName(page.url)
        counts.set(site, (counts.get(site) || 0) + 1)
    }

    return [...counts]
        .map(([site, count]) => ({ site, count }))
        .sort((a, b) => b.count - a.count || a.site.localeCompare(b.site))
}

const startOfDay = (date, offset = 0) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset)
        .getTime()

// Recent pages are grouped by day; anything older than a week by month.
// Pages are expected newest first.
export function groupArchivePages (pages, now = new Date(), locale) {
    const today = startOfDay(now)
    const yesterday = startOfDay(now, -1)
    const weekAgo = startOfDay(now, -6)
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' })
    const month = new Intl.DateTimeFormat(locale, { month: 'long' })
    const monthYear = new Intl.DateTimeFormat(locale, {
        month: 'long', year: 'numeric',
    })
    const groups = []

    for (const page of pages) {
        const date = new Date(page.date)
        const time = date.getTime()
        let key, label, kind = 'day'

        if (time >= today) {
            key = 'today'
            label = 'Today'
        } else if (time >= yesterday) {
            key = 'yesterday'
            label = 'Yesterday'
        } else if (time >= weekAgo) {
            key = `day-${startOfDay(date)}`
            label = weekday.format(date)
        } else {
            kind = 'month'
            key = `month-${date.getFullYear()}-${date.getMonth()}`
            label = date.getFullYear() === now.getFullYear()
                ? month.format(date)
                : monthYear.format(date)
        }

        const last = groups.at(-1)
        if (last?.key === key) {
            last.pages.push(page)
        } else {
            groups.push({ key, label, kind, pages: [page] })
        }
    }

    return groups
}

// Splits text into plain and matching segments for highlighting.
export function splitMatches (text, query) {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle || !text) return [{ text, match: false }]

    const haystack = text.toLocaleLowerCase()
    const segments = []
    let index = 0

    while (index < text.length) {
        const found = haystack.indexOf(needle, index)
        if (found === -1) break
        if (found > index) {
            segments.push({ text: text.slice(index, found), match: false })
        }
        segments.push({
            text:  text.slice(found, found + needle.length),
            match: true,
        })
        index = found + needle.length
    }

    if (index < text.length) {
        segments.push({ text: text.slice(index), match: false })
    }
    return segments
}

// Same rules as the popup: unfinished video first, then reading position.
export function getArchiveProgress (page) {
    const videoPercent = page.video?.percent
    if (videoPercent && !['0%', '100%'].includes(videoPercent)) {
        return { label: videoPercent, type: 'video' }
    }

    const scrollPercent = page.scroll?.percent
    if (page.scroll?.top && scrollPercent) {
        return { label: scrollPercent, type: 'scroll' }
    }
}

// Keys follow the popup's bindings; d, g and y act when pressed twice.
export function getArchiveKeyBinding (event, lastKey) {
    const { key, metaKey, ctrlKey, altKey } = event
    const modifier = metaKey || ctrlKey

    if (key === 'Enter') return modifier ? 'Meta + Enter' : 'Enter'
    if (key === 'ArrowUp') return modifier ? 'Meta + ArrowUp' : 'ArrowUp'
    if (key === 'ArrowDown') return modifier ? 'Meta + ArrowDown' : 'ArrowDown'
    if (key === 'z' && modifier) return 'Meta + z'
    if (modifier || altKey) return 'none'
    if (['d', 'g', 'y'].includes(key)) {
        return lastKey === key ? key + key : key
    }
    return ['Backspace', 'Delete', 'j', 'k', 'o', 'O', 'G', 'u', '/', ',', '?']
        .includes(key) ? key : 'none'
}
