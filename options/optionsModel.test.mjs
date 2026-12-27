import { describe, expect, test } from 'bun:test'
import {
    CHOICES,
    TRASH_DAYS,
    controlState,
    validateSetting,
    formatBytes,
    normalizeHost,
    originPatternsFor,
    hostsFromOrigins,
    syncStatusKey,
    errorKeyFor,
    formatLastSync,
} from './optionsModel.js'

const FULL_SETTINGS = {
    theme: 'dark',
    lang: 'ru',
    density: 'compact',
    openMode: 'background',
    vimEnabled: false,
    physicalKeys: true,
    trackReading: false,
    trackVideo: false,
    autoArchive: true,
    autoArchiveThreshold: 80,
    saveAndClose: true,
    syncEnabled: false,
    trashDays: 90,
    autoBackup: true,
    allowedHosts: ['example.com'],
}

describe('controlState', () => {
    test('maps a complete settings object onto its controls unchanged', () => {
        expect(controlState(FULL_SETTINGS)).toEqual(FULL_SETTINGS)
    })

    test('an empty object falls back to the defaults from storage', () => {
        expect(controlState({})).toEqual({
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
    })

    test('an unknown value never reaches a control', () => {
        const state = controlState({ ...FULL_SETTINGS, theme: 'neon', trashDays: 0 })
        expect(state.theme).toBe('system')
        expect(state.trashDays).toBe(30)
    })
})

describe('validateSetting', () => {
    test('accepts every offered choice', () => {
        for (const theme of CHOICES.theme) {
            expect(validateSetting('theme', theme)).toEqual({ ok: true, value: theme })
        }
        expect(validateSetting('lang', 'ru')).toEqual({ ok: true, value: 'ru' })
        expect(validateSetting('density', 'compact')).toEqual({ ok: true, value: 'compact' })
        expect(validateSetting('openMode', 'background')).toEqual({ ok: true, value: 'background' })
    })

    test('rejects a choice that is not offered', () => {
        expect(validateSetting('theme', 'neon')).toEqual({ ok: false, code: 'invalid' })
        expect(validateSetting('lang', 'de')).toEqual({ ok: false, code: 'invalid' })
    })

    test('switches take booleans only', () => {
        expect(validateSetting('vimEnabled', false)).toEqual({ ok: true, value: false })
        expect(validateSetting('vimEnabled', 'yes')).toEqual({ ok: false, code: 'invalid' })
    })

    test('trash days stay inside the range storage accepts', () => {
        expect(validateSetting('trashDays', 30)).toEqual({ ok: true, value: 30 })
        expect(validateSetting('trashDays', 0)).toEqual({ ok: false, code: 'invalid' })
        expect(validateSetting('trashDays', 366)).toEqual({ ok: false, code: 'invalid' })
        expect(validateSetting('trashDays', 30.5)).toEqual({ ok: false, code: 'invalid' })
        for (const days of TRASH_DAYS) expect(validateSetting('trashDays', days).ok).toBe(true)
    })

    test('the auto archive threshold is a whole number from 50 to 100', () => {
        expect(validateSetting('autoArchiveThreshold', 95)).toEqual({ ok: true, value: 95 })
        expect(validateSetting('autoArchiveThreshold', 49).ok).toBe(false)
        expect(validateSetting('autoArchiveThreshold', 101).ok).toBe(false)
    })

    test('allowed hosts are a clean list of domains', () => {
        expect(validateSetting('allowedHosts', ['example.com'])).toEqual({ ok: true, value: ['example.com'] })
        expect(validateSetting('allowedHosts', ['not a host']).ok).toBe(false)
        expect(validateSetting('allowedHosts', 'example.com').ok).toBe(false)
    })

    test('an unknown field is reported as such', () => {
        expect(validateSetting('nope', 1)).toEqual({ ok: false, code: 'unknown-field' })
    })
})

describe('formatBytes', () => {
    test('uses binary units and drops a trailing .0', () => {
        expect(formatBytes(0)).toBe('0 B')
        expect(formatBytes(512)).toBe('512 B')
        expect(formatBytes(1024)).toBe('1 KB')
        expect(formatBytes(1536)).toBe('1.5 KB')
        expect(formatBytes(1048576)).toBe('1 MB')
        expect(formatBytes(1572864)).toBe('1.5 MB')
        expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB')
        expect(formatBytes(1073741824)).toBe('1 GB')
    })

    test('nonsense sizes read as zero', () => {
        expect(formatBytes(-5)).toBe('0 B')
        expect(formatBytes(Number.NaN)).toBe('0 B')
        expect(formatBytes(undefined)).toBe('0 B')
    })
})

describe('hosts', () => {
    test('a typed host loses its scheme, path and port', () => {
        expect(normalizeHost('Example.com')).toBe('example.com')
        expect(normalizeHost(' https://example.com/path?q=1 ')).toBe('example.com')
        expect(normalizeHost('example.com:8443')).toBe('example.com')
        expect(normalizeHost('localhost')).toBe('localhost')
    })

    test('a broken host is refused', () => {
        expect(normalizeHost('')).toBeNull()
        expect(normalizeHost('not a host')).toBeNull()
        expect(normalizeHost('example')).toBeNull()
    })

    test('both schemes are requested for one host', () => {
        expect(originPatternsFor('example.com')).toEqual(['http://example.com/*', 'https://example.com/*'])
    })

    test('granted origins are shown once per host', () => {
        expect(hostsFromOrigins([
            'https://example.com/*',
            'http://example.com/*',
            'https://*.news.example.org/*',
            'https://example.com:8443/*',
            '<all_urls>',
        ])).toEqual(['*', 'example.com', 'news.example.org'])
    })

    test('an empty or broken permission answer gives an empty list', () => {
        expect(hostsFromOrigins(null)).toEqual([])
        expect(hostsFromOrigins([null, '', 42])).toEqual([])
    })
})

describe('status texts', () => {
    test('every sync state has its own message', () => {
        expect(syncStatusKey('local')).toBe('status_local')
        expect(syncStatusKey('pending')).toBe('status_pending')
        expect(syncStatusKey('synced')).toBe('status_synced')
        expect(syncStatusKey('error')).toBe('status_error')
        expect(syncStatusKey('disabled')).toBe('status_disabled')
    })

    test('an unknown state reads as local, never as an empty label', () => {
        expect(syncStatusKey('weird')).toBe('status_local')
    })

    test('storage failures map to a readable reason', () => {
        expect(errorKeyFor('storage')).toBe('error_storage')
        expect(errorKeyFor('quota')).toBe('error_storage_quota')
        expect(errorKeyFor('permission-denied')).toBe('error_permission_denied')
        expect(errorKeyFor('internal')).toBe('error_generic')
    })

    test('the last sync time is either a string or nothing', () => {
        expect(formatLastSync(null)).toBeNull()
        expect(formatLastSync(0)).toBeNull()
        expect(typeof formatLastSync(1700000000000, 'en')).toBe('string')
    })
})
