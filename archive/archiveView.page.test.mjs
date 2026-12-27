import { describe, expect, test } from 'bun:test'
import {
    chunkRanges,
    computeWindow,
    createState,
    describeEmpty,
    isFiltered,
    normalizeSection,
    resetFilters,
    sectionTabs,
    splitMatches,
    toQuery,
    withSort,
} from './archiveView.mjs'

describe('archive page state', () => {
    test('starts on the queue with default filters and sort', () => {
        const state = createState()

        expect(state).toEqual({
            section:   'inbox',
            search:    '',
            type:      'all',
            progress:  'all',
            source:    'all',
            date:      'all',
            time:      'all',
            folder:    null,
            sort:      'createdAt',
            dir:       'desc',
        })
        expect(isFiltered(state)).toBe(false)
    })

    test('maps a hash link to a section and falls back to the queue', () => {
        expect(normalizeSection('#archived')).toBe('archived')
        expect(normalizeSection('#trashed')).toBe('trashed')
        expect(normalizeSection('#inbox')).toBe('inbox')
        expect(normalizeSection('')).toBe('inbox')
        expect(normalizeSection('#')).toBe('inbox')
        expect(normalizeSection('#nowhere')).toBe('inbox')
    })

    test('reset keeps the section and sort but clears search and filters', () => {
        const state = {
            ...createState(),
            section:  'trashed',
            sort:     'title',
            dir:      'asc',
            search:   'rust',
            type:     'video',
            progress: 'finished',
            source:   'synced',
            date:     'week',
            folder:   'Work',
        }

        expect(resetFilters(state)).toEqual({
            section:  'trashed',
            search:   '',
            type:     'all',
            progress: 'all',
            source:   'all',
            date:     'all',
            time:     'all',
            folder:   null,
            sort:     'title',
            dir:      'asc',
        })
        expect(isFiltered(resetFilters(state))).toBe(false)
    })

    test('a non-default filter makes the state filtered', () => {
        expect(isFiltered({ ...createState(), search: '  rust ' })).toBe(true)
        expect(isFiltered({ ...createState(), source: 'local' })).toBe(true)
        expect(isFiltered({ ...createState(), date: 'today' })).toBe(true)
        expect(isFiltered({ ...createState(), search: '   ' })).toBe(false)
    })

    test('turns the state into the list:query payload', () => {
        const state = {
            ...createState(),
            section:  'archived',
            search:   '  Rust ',
            type:     'video',
            progress: 'in-progress',
            source:   'synced',
            date:     'month',
            time:     'all',
            folder:   'Work',
            sort:     'progress',
            dir:      'asc',
        }

        expect(toQuery(state, { offset: 400, limit: 200 })).toEqual({
            section:  'archived',
            query:    'Rust',
            type:     'video',
            progress: 'in-progress',
            source:   'synced',
            date:     'month',
            time:     'all',
            folder:   'Work',
            sort:     'progress',
            dir:      'asc',
            offset:   400,
            limit:    200,
        })
        expect(toQuery(state).query).toBe('Rust')
        expect(toQuery(createState(), { offset: 0, limit: 200 })).toEqual({
            section:  'inbox',
            query:    '',
            type:     'all',
            progress: 'all',
            source:   'all',
            date:     'all',
            time:     'all',
            folder:   null,
            sort:     'createdAt',
            dir:      'desc',
            offset:   0,
            limit:    200,
        })
    })

    test('choosing the same sort flips the direction, a new sort resets it', () => {
        const state = createState()

        expect(withSort(state, 'createdAt')).toEqual({
            ...state, sort: 'createdAt', dir: 'asc',
        })
        expect(withSort({ ...state, sort: 'createdAt', dir: 'asc' }, 'createdAt')
            .dir).toBe('desc')
        expect(withSort(state, 'title')).toEqual({
            ...state, sort: 'title', dir: 'asc',
        })
        expect(withSort(state, 'lastOpenedAt')).toEqual({
            ...state, sort: 'lastOpenedAt', dir: 'desc',
        })
        expect(withSort(state, 'progress')).toEqual({
            ...state, sort: 'progress', dir: 'desc',
        })
    })
})

describe('archive sections', () => {
    test('builds three tabs with counts, links and the active one marked', () => {
        const tabs = sectionTabs(
            { inbox: 3, archived: 12000, trashed: 0 },
            'archived'
        )

        expect(tabs.map(tab => [tab.id, tab.count, tab.href, tab.active]))
            .toEqual([
                ['inbox', 3, '#inbox', false],
                ['archived', 12000, '#archived', true],
                ['trashed', 0, '#trashed', false],
            ])
        expect(tabs.map(tab => tab.labelKey)).toEqual([
            'archive_tab_inbox',
            'archive_tab_archived',
            'archive_tab_trashed',
        ])
    })

    test('missing counters read as zero', () => {
        expect(sectionTabs({}, 'inbox').map(tab => tab.count)).toEqual([0, 0, 0])
    })
})

describe('empty result explanation', () => {
    test('an empty search names the search and offers to reset', () => {
        expect(describeEmpty({ ...createState(), search: 'zzz' }, 0)).toEqual({
            titleKey:   'archive_empty_search',
            messageKey: 'popup_empty_search_hint',
            canReset:   true,
        })
    })

    test('an empty filter offers to reset even without a search', () => {
        expect(describeEmpty({ ...createState(), type: 'video' }, 0)).toEqual({
            titleKey:   'archive_empty_search',
            messageKey: 'popup_empty_search_hint',
            canReset:   true,
        })
    })

    test('an untouched empty section only explains that nothing is there', () => {
        expect(describeEmpty(createState(), 0)).toEqual({
            titleKey:   'archive_empty',
            messageKey: null,
            canReset:   false,
        })
    })
})

describe('render window for 10 000 records', () => {
    const total = 10000
    const rowHeight = 64

    test('starts at the top with the visible rows inside the first 200', () => {
        const window = computeWindow({
            total, scrollTop: 0, viewportHeight: 800, rowHeight, overscan: 5,
        })

        expect(window.start).toBe(0)
        expect(window.count).toBeLessThanOrEqual(200)
        expect(window.end).toBeGreaterThanOrEqual(Math.ceil(800 / rowHeight))
        expect(window.totalHeight).toBe(total * rowHeight)
        expect(window.offsetY).toBe(window.start * rowHeight)
    })

    test('keeps the visible rows covered in the middle of the list', () => {
        const scrollTop = 300000
        const viewportHeight = 800
        const window = computeWindow({
            total, scrollTop, viewportHeight, rowHeight, overscan: 10,
        })

        expect(window.start).toBeLessThanOrEqual(Math.floor(scrollTop / rowHeight))
        expect(window.end).toBeGreaterThanOrEqual(
            Math.ceil((scrollTop + viewportHeight) / rowHeight)
        )
        expect(window.count).toBeLessThanOrEqual(200)
        expect(window.offsetY).toBe(window.start * rowHeight)
    })

    test('reaches the last record without leaving the 200 row cap', () => {
        const scrollTop = total * rowHeight - 800
        const window = computeWindow({
            total, scrollTop, viewportHeight: 800, rowHeight, overscan: 10,
        })

        expect(window.end).toBe(total)
        expect(window.count).toBeLessThanOrEqual(200)
        expect(window.start).toBeGreaterThan(total - 200)
    })

    test('never exceeds 200 rows even with an enormous viewport', () => {
        const window = computeWindow({
            total, scrollTop: 0, viewportHeight: 100000, rowHeight, overscan: 40,
        })

        expect(window.count).toBe(200)
        expect(window.end - window.start).toBe(200)
    })

    test('an empty list has an empty window', () => {
        expect(computeWindow({
            total: 0, scrollTop: 0, viewportHeight: 800, rowHeight, overscan: 10,
        })).toEqual({
            start: 0, end: 0, count: 0, offsetY: 0, totalHeight: 0,
        })
    })

    test('chunk fetching covers the window with requests of at most 200', () => {
        const window = computeWindow({
            total, scrollTop: 300000, viewportHeight: 800, rowHeight, overscan: 10,
        })
        const ranges = chunkRanges(window.start, window.end, 200)

        expect(ranges.length).toBeGreaterThan(0)
        for (const range of ranges) expect(range.limit).toBeLessThanOrEqual(200)
        expect(ranges[0].offset).toBeLessThanOrEqual(window.start)
        expect(ranges.at(-1).offset + ranges.at(-1).limit)
            .toBeGreaterThanOrEqual(window.end)
        for (let index = 1; index < ranges.length; index += 1) {
            expect(ranges[index].offset)
                .toBe(ranges[index - 1].offset + ranges[index - 1].limit)
        }
    })

    test('an empty range asks for nothing', () => {
        expect(chunkRanges(10, 10, 200)).toEqual([])
        expect(chunkRanges(0, 0, 200)).toEqual([])
    })
})

describe('highlighting', () => {
    test('highlights a domain and a folder fragment case-insensitively', () => {
        expect(splitMatches('example.com', 'EXAMPLE'))
            .toEqual([{ text: 'example', match: true }, { text: '.com', match: false }])
        expect(splitMatches('read-later', 'Later'))
            .toEqual([{ text: 'read-', match: false }, { text: 'later', match: true }])
    })
})
