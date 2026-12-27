// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { createChromeStorage } from '../fakes/chrome-storage.js'

/** @type {ReturnType<typeof createChromeStorage>} */
let fake

beforeEach(() => {
    fake = createChromeStorage()
    // @ts-expect-error the test installs a stand-in for the browser API
    globalThis.chrome = fake.chrome
})

const { DEFAULTS, DEVICE_KEY, getDeviceId, getSettings, onSettingsChanged, setSettings } = await import('../../modules/storage/settings.js')

test('profile-local clock id is stable even for concurrent requests and differs between profiles', async () => {
    const [first, second] = await Promise.all([getDeviceId(), getDeviceId()])
    expect(first).toBe(second)
    expect(fake.dump('local')[DEVICE_KEY]).toBe(first)
    const another = createChromeStorage()
    // @ts-expect-error test stand-in
    globalThis.chrome = another.chrome
    expect(await getDeviceId()).not.toBe(first)
    const restarted = createChromeStorage()
    await restarted.chrome.storage.local.set({ [DEVICE_KEY]: first })
    // @ts-expect-error test stand-in
    globalThis.chrome = restarted.chrome
    expect(await getDeviceId()).toBe(first)
})

describe('DEFAULTS', () => {
    test('match the settings contract and have no separate compact switch', () => {
        expect(DEFAULTS).toEqual({
            theme: 'system',
            lang: 'auto',
            density: 'comfortable',
            openMode: 'new-active',
            vimEnabled: true,
            physicalKeys: false,
            trackReading: true,
            trackVideo: true,
            autoArchive: false,
            autoArchiveThreshold: 95,
            saveAndClose: false,
            syncEnabled: true,
            trashDays: 30,
            autoBackup: false,
            allowedHosts: [],
        })
        expect('compactMode' in DEFAULTS).toBe(false)
    })
})

describe('getSettings', () => {
    test('returns the defaults for an empty storage', async () => {
        const result = await getSettings()

        expect(result).toEqual({ ok: true, settings: DEFAULTS })
    })

    test('merges the stored values over the defaults', async () => {
        await fake.chrome.storage.local.set({ 'rl:settings': { theme: 'dark', density: 'compact' } })

        const result = await getSettings()

        expect(result.settings.theme).toBe('dark')
        expect(result.settings.density).toBe('compact')
        expect(result.settings.openMode).toBe('new-active')
    })
})

describe('setSettings', () => {
    test('writes the merged settings under one key and reads them back', async () => {
        const written = await setSettings({ theme: 'light', trashDays: 7 })

        expect(written.ok).toBe(true)
        expect(written.settings.theme).toBe('light')
        expect(written.settings.trashDays).toBe(7)
        expect(fake.dump('local')['rl:settings']).toEqual({ ...DEFAULTS, theme: 'light', trashDays: 7 })

        const read = await getSettings()
        expect(read.settings).toEqual({ ...DEFAULTS, theme: 'light', trashDays: 7 })
    })

    test('drops an unknown value instead of storing it', async () => {
        const result = await setSettings({ theme: 'neon', density: 'huge', openMode: 'sideways', trashDays: 0 })

        expect(result.settings.theme).toBe('system')
        expect(result.settings.density).toBe('comfortable')
        expect(result.settings.openMode).toBe('new-active')
        expect(result.settings.trashDays).toBe(30)
    })

    test('ignores unknown keys and a second compact switch', async () => {
        const result = await setSettings({ compactMode: true, zoom: 2 })

        expect('compactMode' in result.settings).toBe(false)
        expect('zoom' in result.settings).toBe(false)
        expect(result.settings.density).toBe('comfortable')
    })

    test('normalizes the allowed hosts list', async () => {
        const result = await setSettings({ allowedHosts: ['example.com', ' example.com ', '', 'news.test'] })

        expect(result.settings.allowedHosts).toEqual(['example.com', 'news.test'])
    })

    test('reports a storage failure without pretending the write succeeded', async () => {
        fake.failNext('local', 'set', new Error('quota'))

        const result = await setSettings({ theme: 'dark' })

        expect(result.ok).toBe(false)
        expect(result.code).toBe('storage')
        expect(result.settings.theme).toBe('dark')
        expect(fake.dump('local')['rl:settings']).toBeUndefined()
    })

    test('reads the defaults with a failure when storage is unavailable', async () => {
        fake.failNext('local', 'get', new Error('unavailable'))

        const result = await getSettings()

        expect(result.ok).toBe(false)
        expect(result.code).toBe('storage')
        expect(result.settings).toEqual(DEFAULTS)
    })
})

describe('onSettingsChanged', () => {
    test('delivers the normalized settings and stops after unsubscribe', async () => {
        /** @type {any[]} */
        const seen = []
        const stop = onSettingsChanged(settings => seen.push(settings))

        await setSettings({ theme: 'dark', density: 'compact' })
        expect(seen).toHaveLength(1)
        expect(seen[0].theme).toBe('dark')
        expect(seen[0].density).toBe('compact')

        stop()
        await setSettings({ theme: 'light' })
        expect(seen).toHaveLength(1)
    })

    test('ignores changes of other keys and of other storage areas', async () => {
        /** @type {any[]} */
        const seen = []
        const stop = onSettingsChanged(settings => seen.push(settings))

        fake.emitChange('local', { 'rl:meta': { oldValue: undefined, newValue: 1 } })
        fake.emitChange('sync', { 'rl:settings': { oldValue: undefined, newValue: { theme: 'dark' } } })
        fake.emitChange('local', { 'rl:settings': { oldValue: undefined, newValue: { theme: 'dark' } } })

        expect(seen).toHaveLength(1)
        expect(seen[0].theme).toBe('dark')
        stop()
    })
})
