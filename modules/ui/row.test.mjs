import { describe, expect, test } from 'bun:test'
import { formatProgress, relativeTime, rowModel, storageLabel } from './row.js'

const strings = {
    'time_just_now': 'just now',
    'time_minutes_ago': '{n} min ago',
    'time_hours_ago': '{n} h ago',
    'time_days_ago': '{n} d ago',
    'row_saved_at': 'Saved {when}',
    'row_domain_unknown': 'No domain',
    'state_untitled': 'Untitled',
    'status_local': 'Local',
    'status_pending': 'Waiting to sync',
    'status_synced': 'In Chrome Sync storage',
    'status_error': 'Sync error',
    'status_disabled': 'Sync is off',
    'popup_progress_unavailable': 'Progress unavailable',
}

/**
 * The real `t()` replaced by a dictionary so the test does not depend on the
 * loaded language.
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 */
function translate (key, params = {}) {
    return String(strings[key] ?? key).replace(/\{(\w+)\}/g, (placeholder, name) => {
        return params[name] === undefined ? placeholder : String(params[name])
    })
}

const NOW = Date.UTC(2026, 10, 26, 12, 0, 0)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe('formatProgress', () => {
    test('no data is a dash, not zero percent', () => {
        expect(formatProgress(null)).toBe('—')
        expect(formatProgress(undefined)).toBe('—')
        expect(formatProgress(Number.NaN)).toBe('—')
    })

    test('rounds and clamps real values', () => {
        expect(formatProgress(0)).toBe('0%')
        expect(formatProgress(42.4)).toBe('42%')
        expect(formatProgress(99.6)).toBe('100%')
        expect(formatProgress(140)).toBe('100%')
        expect(formatProgress(-5)).toBe('0%')
    })
})

describe('relativeTime', () => {
    test('picks the unit from the age', () => {
        expect(relativeTime(NOW - 59 * 1000, NOW, translate)).toBe('just now')
        expect(relativeTime(NOW - MINUTE, NOW, translate)).toBe('1 min ago')
        expect(relativeTime(NOW - 59 * MINUTE, NOW, translate)).toBe('59 min ago')
        expect(relativeTime(NOW - HOUR, NOW, translate)).toBe('1 h ago')
        expect(relativeTime(NOW - 23 * HOUR, NOW, translate)).toBe('23 h ago')
        expect(relativeTime(NOW - DAY, NOW, translate)).toBe('1 d ago')
        expect(relativeTime(NOW - 12 * DAY, NOW, translate)).toBe('12 d ago')
    })

    test('a timestamp in the future is still just now', () => {
        expect(relativeTime(NOW + 5000, NOW, translate)).toBe('just now')
    })
})

describe('storageLabel', () => {
    test('maps sync state to the four names from the brief', () => {
        expect(storageLabel({ syncState: 'local' }, translate)).toBe('Local')
        expect(storageLabel({ syncState: 'pending' }, translate)).toBe('Waiting to sync')
        expect(storageLabel({ syncState: 'synced' }, translate)).toBe('In Chrome Sync storage')
        expect(storageLabel({ syncState: 'error' }, translate)).toBe('Sync error')
    })

    test('a local-only record never claims the cloud', () => {
        expect(storageLabel({ syncState: 'synced', localOnly: true }, translate)).toBe('Local')
    })
})

describe('rowModel', () => {
    test('carries every element the row shows', () => {
        const item = {
            id: 'a'.repeat(64),
            url: 'https://example.com/article',
            title: 'A long article',
            domain: 'example.com',
            folder: 'Work',
            createdAt: NOW - 2 * HOUR,
            pinned: false,
            progress: { scroll: { ratio: 0.42 }, video: null },
            syncState: 'synced',
            localOnly: false,
        }

        const model = rowModel(item, { now: NOW, translate })

        expect(model.title).toBe('A long article')
        expect(model.domain).toBe('example.com')
        expect(model.folder).toBe('Work')
        expect(model.savedText).toBe('2 h ago')
        expect(model.savedExact).not.toBe('')
        expect(model.progressText).toBe('42%')
        expect(model.progressValue).toBe(42)
        expect(model.progressLabel).toBe('42%')
        expect(model.storageText).toBe('In Chrome Sync storage')
        expect(model.faviconUrl.length).toBeGreaterThan(0)
    })

    test('a record without progress shows a dash and says why', () => {
        const model = rowModel({
            id: 'b'.repeat(64),
            url: 'https://example.com/',
            title: 'Short',
            domain: 'example.com',
            createdAt: NOW,
            progress: null,
            syncState: 'local',
        }, { now: NOW, translate })

        expect(model.progressText).toBe('—')
        expect(model.progressValue).toBeNull()
        expect(model.progressLabel).toBe('Progress unavailable')
    })

    test('video progress comes from the video, not the scroll', () => {
        const model = rowModel({
            id: 'c'.repeat(64),
            url: 'https://youtu.be/x',
            title: 'Clip',
            domain: 'youtu.be',
            createdAt: NOW,
            progress: {
                scroll: { ratio: 0.1 },
                video: { currentTime: 90, duration: 180, playbackRate: 1, mediaKey: 'x', at: NOW },
            },
            syncState: 'pending',
        }, { now: NOW, translate })

        expect(model.progressText).toBe('50%')
    })

    test('an untitled record and an unknown domain get words, not blanks', () => {
        const model = rowModel({
            id: 'd'.repeat(64),
            url: 'https://example.com/',
            title: '',
            domain: '',
            createdAt: NOW,
            progress: null,
            syncState: 'local',
        }, { now: NOW, translate })

        expect(model.title).toBe('Untitled')
        expect(model.domain).toBe('No domain')
        expect(model.folder).toBe('')
    })
})
