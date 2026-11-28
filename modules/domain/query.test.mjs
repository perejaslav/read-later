import { describe, expect, test } from 'bun:test'
import { countFolders, countItems, filterItems, matchesQuery, sortItems } from './query.js'

const NOW = 1764000000000
const DAY = 24 * 60 * 60 * 1000

function makeItem (overrides = {}) {
    return {
        id: overrides.id || overrides.title || 'id',
        url: 'https://example.com/page',
        canonicalKey: 'https://example.com/page',
        title: 'Page',
        domain: 'example.com',
        createdAt: NOW,
        updatedAt: NOW,
        lastOpenedAt: 0,
        status: 'inbox',
        statusChangedAt: NOW,
        pinned: false,
        folder: '',
        progress: { scroll: null, video: null, updatedAt: NOW },
        versions: {
            status: { c: 1, d: 'dev' },
            metadata: { c: 1, d: 'dev' },
            progress: { c: 1, d: 'dev' },
        },
        syncState: 'local',
        syncReason: null,
        localOnly: false,
        generation: 1,
        deletedAt: null,
        ...overrides,
    }
}

function withScroll (ratio) {
    return {
        scroll: { scrollTop: 1, scrollHeight: 100, viewportHeight: 10, ratio, anchor: null, capturedAt: NOW },
        video: null,
        updatedAt: NOW,
    }
}

function withVideo (currentTime, duration) {
    return {
        scroll: null,
        video: { currentTime, duration, playbackRate: 1, mediaKey: 'v1', at: NOW },
        updatedAt: NOW,
    }
}

const items = [
    makeItem({
        id: 'a',
        title: 'Reading list design',
        url: 'https://blog.example.com/post',
        domain: 'blog.example.com',
        createdAt: NOW - 1 * DAY,
        lastOpenedAt: NOW - DAY,
        status: 'inbox',
        folder: 'Design',
        progress: withScroll(0.4),
    }),
    makeItem({
        id: 'b',
        title: 'Zebra video',
        url: 'https://video.example.org/watch',
        domain: 'video.example.org',
        createdAt: NOW - 10 * DAY,
        lastOpenedAt: NOW - 2 * DAY,
        status: 'archived',
        folder: 'Video',
        progress: withVideo(60, 120),
    }),
    makeItem({
        id: 'c',
        title: 'Homepage',
        url: 'https://example.com/',
        domain: 'example.com',
        createdAt: NOW - 40 * DAY,
        lastOpenedAt: 0,
        status: 'trashed',
        deletedAt: NOW - 40 * DAY,
        progress: { scroll: null, video: null, updatedAt: NOW },
        syncState: 'synced',
    }),
    makeItem({
        id: 'd',
        title: 'Pinned article',
        url: 'https://news.example.com/story',
        domain: 'news.example.com',
        createdAt: NOW - 2 * DAY,
        lastOpenedAt: NOW - 3 * DAY,
        status: 'inbox',
        pinned: true,
        folder: 'Design',
        syncState: 'pending',
        progress: withScroll(0.98),
    }),
]

describe('matchesQuery', () => {
    test('searches title, url, domain and folder, case-insensitively', () => {
        expect(matchesQuery(items[0], 'reading')).toBe(true)
        expect(matchesQuery(items[0], 'BLOG.EXAMPLE.COM')).toBe(true)
        expect(matchesQuery(items[0], '/post')).toBe(true)
        expect(matchesQuery(items[0], 'design')).toBe(true)
        expect(matchesQuery(items[0], 'zebra')).toBe(false)
    })

    test('an empty search matches everything', () => {
        expect(matchesQuery(items[0], '')).toBe(true)
        expect(matchesQuery(items[0], '   ')).toBe(true)
    })
})

describe('filterItems', () => {
    test('filters by section', () => {
        expect(filterItems(items, { section: 'inbox' }).map(item => item.id)).toEqual(['a', 'd'])
        expect(filterItems(items, { section: 'archived' }).map(item => item.id)).toEqual(['b'])
        expect(filterItems(items, { section: 'trashed' }).map(item => item.id)).toEqual(['c'])
        expect(filterItems(items, {}).length).toBe(4)
    })

    test('combines search with the section', () => {
        expect(filterItems(items, { section: 'inbox', search: 'zebra' })).toEqual([])
        expect(filterItems(items, { search: 'zebra' }).map(item => item.id)).toEqual(['b'])
    })

    test('filters by type', () => {
        expect(filterItems(items, { type: 'video' }).map(item => item.id)).toEqual(['b'])
        expect(filterItems(items, { type: 'article' }).map(item => item.id)).toEqual(['a', 'c', 'd'])
    })

    test('filters by progress', () => {
        expect(filterItems(items, { progress: 'unread' }).map(item => item.id)).toEqual(['c'])
        expect(filterItems(items, { progress: 'in-progress' }).map(item => item.id)).toEqual(['a', 'b'])
        expect(filterItems(items, { progress: 'finished' }).map(item => item.id)).toEqual(['d'])
    })

    test('uses the popup filter shortcuts', () => {
        expect(filterItems(items, { filter: 'video' }).map(item => item.id)).toEqual(['b'])
        expect(filterItems(items, { filter: 'pinned' }).map(item => item.id)).toEqual(['d'])
        expect(filterItems(items, { filter: 'unread' }).map(item => item.id)).toEqual(['c'])
    })

    test('filters by folder, including records without one', () => {
        expect(filterItems(items, { folder: 'Design' }).map(item => item.id)).toEqual(['a', 'd'])
        expect(filterItems(items, { folder: 'Video' }).map(item => item.id)).toEqual(['b'])
        expect(filterItems(items, { folder: '' }).map(item => item.id)).toEqual(['c'])
        expect(filterItems(items, { folder: null }).map(item => item.id)).toEqual(['a', 'b', 'c', 'd'])
        expect(filterItems(items, {}).map(item => item.id)).toEqual(['a', 'b', 'c', 'd'])
    })

    test('filters by storage source', () => {
        expect(filterItems(items, { source: 'synced' }).map(item => item.id)).toEqual(['c'])
        expect(filterItems(items, { source: 'pending' }).map(item => item.id)).toEqual(['d'])
        expect(filterItems(items, { source: 'local' }).map(item => item.id)).toEqual(['a', 'b'])
    })

    test('filters by date of addition as a rolling window', () => {
        expect(filterItems(items, { date: 'today', now: NOW }).map(item => item.id)).toEqual(['a'])
        expect(filterItems(items, { date: 'week', now: NOW }).map(item => item.id)).toEqual(['a', 'd'])
        expect(filterItems(items, { date: 'month', now: NOW }).map(item => item.id)).toEqual(['a', 'b', 'd'])
        expect(filterItems(items, { date: 'year', now: NOW }).length).toBe(4)
    })
})

describe('sortItems', () => {
    const byId = list => list.map(item => item.id)

    test('sorts by creation date in both directions', () => {
        expect(byId(sortItems(items, 'createdAt', 'asc'))).toEqual(['c', 'b', 'd', 'a'])
        expect(byId(sortItems(items, 'createdAt', 'desc'))).toEqual(['a', 'd', 'b', 'c'])
    })

    test('sorts by last opened, unopened records last in descending order', () => {
        expect(byId(sortItems(items, 'lastOpenedAt', 'desc'))).toEqual(['a', 'b', 'd', 'c'])
        expect(byId(sortItems(items, 'lastOpenedAt', 'asc'))).toEqual(['c', 'd', 'b', 'a'])
    })

    test('sorts by title in both directions', () => {
        expect(byId(sortItems(items, 'title', 'asc'))).toEqual(['c', 'd', 'a', 'b'])
        expect(byId(sortItems(items, 'title', 'desc'))).toEqual(['b', 'a', 'd', 'c'])
    })

    test('sorts by progress with unknown values last', () => {
        expect(byId(sortItems(items, 'progress', 'desc'))).toEqual(['d', 'b', 'a', 'c'])
        expect(byId(sortItems(items, 'progress', 'asc'))).toEqual(['a', 'b', 'd', 'c'])
    })

    test('sorts titles with the locale the caller names', () => {
        const words = [
            makeItem({ id: 'z', title: 'Zebra' }),
            makeItem({ id: 'a', title: 'Äpfel' }),
        ]

        // German treats Ä as a variant of A; Swedish puts it after Z.
        expect(byId(sortItems(words, 'title', 'asc', 'de'))).toEqual(['a', 'z'])
        expect(byId(sortItems(words, 'title', 'asc', 'sv'))).toEqual(['z', 'a'])
    })

    test('does not mutate the input array', () => {
        const source = [...items]
        sortItems(source, 'title', 'asc')
        expect(source.map(item => item.id)).toEqual(['a', 'b', 'c', 'd'])
    })
})

describe('countFolders', () => {
    test('counts folder names and records without one', () => {
        expect(countFolders(items)).toEqual({
            folders: [{ name: 'Design', count: 2 }, { name: 'Video', count: 1 }],
            unfiled: 1,
        })
    })

    test('counts only the requested section', () => {
        expect(countFolders(items, { section: 'inbox' })).toEqual({
            folders: [{ name: 'Design', count: 2 }],
            unfiled: 0,
        })
        expect(countFolders(items, { section: 'archived' })).toEqual({
            folders: [{ name: 'Video', count: 1 }],
            unfiled: 0,
        })
        expect(countFolders(items, { section: 'trashed' })).toEqual({ folders: [], unfiled: 1 })
    })
})

describe('countItems', () => {
    test('counts each status', () => {
        expect(countItems(items)).toEqual({ inbox: 2, archived: 1, trashed: 1 })
        expect(countItems([])).toEqual({ inbox: 0, archived: 0, trashed: 0 })
    })
})
