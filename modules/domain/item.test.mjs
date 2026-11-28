import { describe, expect, test } from 'bun:test'
import {
    GROUPS,
    STATUS,
    applyStatus,
    bumpGroup,
    compareVersion,
    changeFolder,
    folderNameTooLong,
    isTrashExpired,
    itemFolder,
    normalizeFolder,
    itemId,
    newItem,
    progressPercent,
    touchProgress,
    undoEntryFor,
} from './item.js'

const NOW = 1764000000000
const DAY = 24 * 60 * 60 * 1000
const DEVICE = 'device-a'

async function makeItem (overrides = {}) {
    return newItem({
        url: 'https://example.com/article',
        title: 'Example article',
        now: NOW,
        deviceId: DEVICE,
        ...overrides,
    })
}

describe('itemId', () => {
    test('is the sha256 hex of the canonical key', async () => {
        expect(await itemId('https://example.com/article')).toBe(
            '632538290468e7a39c06323c9e3ae98f31072d641cbb37ea37917f56bbeb5539'
        )
    })

    test('is stable for equal keys', async () => {
        expect(await itemId('https://example.com/a')).toBe(await itemId('https://example.com/a'))
    })
})

describe('newItem', () => {
    test('fills every field of the record model', async () => {
        const item = await makeItem()
        expect(item).toEqual({
            id: '632538290468e7a39c06323c9e3ae98f31072d641cbb37ea37917f56bbeb5539',
            url: 'https://example.com/article',
            canonicalKey: 'https://example.com/article',
            title: 'Example article',
            domain: 'example.com',
            createdAt: NOW,
            updatedAt: NOW,
            lastOpenedAt: 0,
            status: STATUS.INBOX,
            statusChangedAt: NOW,
            pinned: false,
            folder: '',
            progress: { scroll: null, video: null, updatedAt: NOW },
            versions: {
                status: { c: 1, d: DEVICE },
                metadata: { c: 1, d: DEVICE },
                progress: { c: 1, d: DEVICE },
            },
            syncState: 'local',
            syncReason: null,
            localOnly: false,
            generation: 1,
            deletedAt: null,
        })
    })

    test('falls back to the domain as title', async () => {
        const item = await makeItem({ title: '   ' })
        expect(item.title).toBe('example.com')
    })

    test('refuses a URL it cannot save', async () => {
        expect.assertions(1)
        try {
            await newItem({ url: 'javascript:alert(1)', now: NOW })
        } catch (error) {
            expect(error.code).toBe('unsupported-scheme')
        }
    })

    test('has no origin field', async () => {
        const item = await makeItem()
        expect('origin' in item).toBe(false)
    })
})

describe('folder helpers', () => {
    test('rejects more than 64 Unicode code points without rejecting 64 emoji', () => {
        expect(folderNameTooLong('😀'.repeat(64))).toBe(false)
        expect(folderNameTooLong('😀'.repeat(65))).toBe(true)
        expect(folderNameTooLong('   ' + 'x'.repeat(64) + '  ')).toBe(false)
    })

    test('folder edits advance only their own clock; metadata edits freeze legacy folder clock', async () => {
        const base = await makeItem()
        const filed = changeFolder(base, 'Work', { now: NOW + 1, deviceId: 'A' })
        expect(filed.versions).toEqual(base.versions)
        expect(filed.folderVersion).toEqual({ c: 2, d: 'A' })
        const renamed = bumpGroup({ ...filed, title: 'Edited' }, GROUPS.METADATA, { now: NOW + 2, deviceId: 'B' })
        expect(renamed.folderVersion).toEqual(filed.folderVersion)
        expect(renamed.versions.metadata).toEqual({ c: 2, d: 'B' })
    })
    test('normalizeFolder keeps one line and at most 64 code points', () => {
        expect(normalizeFolder('  Work  ')).toBe('Work')
        expect(normalizeFolder('Work\n\tReading')).toBe('Work Reading')
        expect(normalizeFolder('x'.repeat(100))).toHaveLength(64)
        expect(normalizeFolder('и\u0306')).toBe('й')
        expect(normalizeFolder('  <&>  ')).toBe('<&>')
        expect(normalizeFolder('😀'.repeat(80))).toHaveLength(64 * 2)
        expect([...normalizeFolder('😀'.repeat(80))]).toHaveLength(64)
        expect(normalizeFolder(null)).toBe('')
    })

    test('itemFolder treats a missing field as no folder', () => {
        expect(itemFolder({})).toBe('')
        expect(itemFolder({ folder: '' })).toBe('')
        expect(itemFolder({ folder: 'Work' })).toBe('Work')
    })
})

describe('applyStatus', () => {
    test('moves the record and bumps only the status group', async () => {
        const item = await makeItem()
        const archived = applyStatus(item, STATUS.ARCHIVED, { now: NOW + 1000, deviceId: 'device-b' })
        expect(archived.status).toBe(STATUS.ARCHIVED)
        expect(archived.statusChangedAt).toBe(NOW + 1000)
        expect(archived.updatedAt).toBe(NOW + 1000)
        expect(archived.deletedAt).toBeNull()
        expect(archived.versions.status).toEqual({ c: 2, d: 'device-b' })
        expect(archived.versions.metadata).toEqual(item.versions.metadata)
        expect(archived.versions.progress).toEqual(item.versions.progress)
    })

    test('stamps deletedAt in the trash and clears it on restore', async () => {
        const item = await makeItem()
        const trashed = applyStatus(item, STATUS.TRASHED, { now: NOW + 500, deviceId: DEVICE })
        expect(trashed.deletedAt).toBe(NOW + 500)
        const restored = applyStatus(trashed, STATUS.INBOX, { now: NOW + 900, deviceId: DEVICE })
        expect(restored.deletedAt).toBeNull()
        expect(restored.status).toBe(STATUS.INBOX)
    })

    test('does not mutate the source record', async () => {
        const item = await makeItem()
        applyStatus(item, STATUS.TRASHED, { now: NOW, deviceId: DEVICE })
        expect(item.status).toBe(STATUS.INBOX)
    })
})

describe('bumpGroup and touchProgress', () => {
    test('bumpGroup raises the counter of one group', async () => {
        const item = await makeItem()
        const next = bumpGroup(item, GROUPS.METADATA, { now: NOW + 10, deviceId: 'device-b' })
        expect(next.versions.metadata).toEqual({ c: 2, d: 'device-b' })
        expect(next.versions.status).toEqual({ c: 1, d: DEVICE })
        expect(next.updatedAt).toBe(NOW + 10)
    })

    test('touchProgress writes progress and only its own version', async () => {
        const item = await makeItem()
        const progress = {
            scroll: { scrollTop: 120, scrollHeight: 2000, viewportHeight: 800, ratio: 0.06, anchor: null, capturedAt: NOW + 20 },
            video: null,
            updatedAt: NOW + 20,
        }
        const next = touchProgress(item, progress, { now: NOW + 20, deviceId: 'device-b' })
        expect(next.progress).toEqual(progress)
        expect(next.versions.progress).toEqual({ c: 2, d: 'device-b' })
        expect(next.versions.status).toEqual({ c: 1, d: DEVICE })
        expect(item.progress.video).toBeNull()
    })
})

describe('compareVersion', () => {
    test('higher counter wins whatever the device', () => {
        expect(compareVersion({ c: 2, d: 'a' }, { c: 1, d: 'z' })).toBeGreaterThan(0)
        expect(compareVersion({ c: 1, d: 'z' }, { c: 2, d: 'a' })).toBeLessThan(0)
    })

    test('equal counters break the tie by device id', () => {
        expect(compareVersion({ c: 3, d: 'b' }, { c: 3, d: 'a' })).toBeGreaterThan(0)
        expect(compareVersion({ c: 3, d: 'a' }, { c: 3, d: 'b' })).toBeLessThan(0)
        expect(compareVersion({ c: 3, d: 'a' }, { c: 3, d: 'a' })).toBe(0)
    })
})

describe('progressPercent', () => {
    test('prefers the video position when a video is tracked', async () => {
        const item = await makeItem()
        const withVideo = touchProgress(item, {
            scroll: { scrollTop: 0, scrollHeight: 100, viewportHeight: 100, ratio: 1, anchor: null, capturedAt: NOW },
            video: { currentTime: 30, duration: 120, playbackRate: 1, mediaKey: 'abc', at: NOW },
            updatedAt: NOW,
        }, { now: NOW, deviceId: DEVICE })
        expect(progressPercent(withVideo)).toBe(25)
    })

    test('uses the scroll ratio for text', async () => {
        const item = await makeItem()
        const withScroll = touchProgress(item, {
            scroll: { scrollTop: 420, scrollHeight: 2000, viewportHeight: 200, ratio: 0.21, anchor: null, capturedAt: NOW },
            video: null,
            updatedAt: NOW,
        }, { now: NOW, deviceId: DEVICE })
        expect(progressPercent(withScroll)).toBe(21)
    })

    test('is null without data and for a video of unknown duration', async () => {
        const item = await makeItem()
        expect(progressPercent(item)).toBeNull()
        const noDuration = touchProgress(item, {
            scroll: null,
            video: { currentTime: 10, duration: 0, playbackRate: 1, mediaKey: 'abc', at: NOW },
            updatedAt: NOW,
        }, { now: NOW, deviceId: DEVICE })
        expect(progressPercent(noDuration)).toBeNull()
    })

    test('never turns an archived status into 100 percent', async () => {
        const item = await makeItem()
        const archived = applyStatus(item, STATUS.ARCHIVED, { now: NOW, deviceId: DEVICE })
        expect(progressPercent(archived)).toBeNull()
    })
})

describe('trash lifetime and undo snapshots', () => {
    test('isTrashExpired follows trashDays from deletedAt', async () => {
        const item = await makeItem()
        const trashed = applyStatus(item, STATUS.TRASHED, { now: NOW, deviceId: DEVICE })
        expect(isTrashExpired(trashed, { now: NOW + 29 * DAY })).toBe(false)
        expect(isTrashExpired(trashed, { now: NOW + 30 * DAY })).toBe(true)
        expect(isTrashExpired(trashed, { now: NOW + 31 * DAY, trashDays: 60 })).toBe(false)
        expect(isTrashExpired(item, { now: NOW + 365 * DAY })).toBe(false)
    })

    test('undoEntryFor keeps a deep copy of the old record', async () => {
        const item = await makeItem()
        const entry = undoEntryFor(item, { now: NOW })
        expect(entry.id).toBe(item.id)
        expect(entry.before).toEqual(item)
        expect(entry.at).toBe(NOW)
        expect(entry.expiresAt).toBe(NOW + 10 * 60 * 1000)
        expect(entry.consumed).toBe(false)
        item.title = 'changed later'
        expect(entry.before.title).toBe('Example article')
    })
})
