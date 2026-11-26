import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { initI18n, resolveLang, t } from './i18n.js'

function readDictionary (lang) {
    return JSON.parse(readFileSync(new URL(`../../_locales/${lang}/messages.json`, import.meta.url), 'utf8'))
}

const en = readDictionary('en')
const ru = readDictionary('ru')

function fakeFetch (dictionaries) {
    return async url => {
        const match = String(url).match(/_locales\/([a-z]{2})\/messages\.json$/)
        const dictionary = match && dictionaries[match[1]]
        if (!dictionary) return { ok: false, status: 404, json: async () => ({}) }
        return { ok: true, status: 200, json: async () => dictionary }
    }
}

const remote = dictionaries => ({
    fetchImpl: fakeFetch(dictionaries),
    getUrl: path => `chrome-extension://test/${path}`,
})

describe('dictionaries', () => {
    test('both languages carry exactly the same keys', () => {
        expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort())
    })

    test('every message is a non-empty string', () => {
        for (const [key, value] of [...Object.entries(en), ...Object.entries(ru)]) {
            expect(typeof value.message, key).toBe('string')
            expect(value.message.trim().length, key).toBeGreaterThan(0)
        }
    })

    test('names and descriptions for the manifest are localized', () => {
        expect(en.ext_name.message).toBe('Read Later')
        expect(en.ext_description.message.length).toBeGreaterThan(10)
        expect(ru.ext_description.message).not.toBe(en.ext_description.message)
    })

    test('covers every screen named by the specification', () => {
        const prefixes = [
            'popup_', 'archive_', 'options_', 'error_', 'state_', 'help_key_',
            'status_', 'common_', 'time_', 'sync_',
        ]
        for (const prefix of prefixes) {
            const inEn = Object.keys(en).filter(key => key.startsWith(prefix))
            const inRu = Object.keys(ru).filter(key => key.startsWith(prefix))
            expect(inEn.length, prefix).toBeGreaterThan(0)
            expect(inRu).toEqual(inEn)
        }
    })
})

describe('resolveLang', () => {
    test('honours an explicit setting', () => {
        expect(resolveLang('ru', 'en-US')).toBe('ru')
        expect(resolveLang('en', 'ru-RU')).toBe('en')
    })

    test('auto follows the browser and falls back to English', () => {
        expect(resolveLang('auto', 'ru-RU')).toBe('ru')
        expect(resolveLang('auto', 'ru')).toBe('ru')
        expect(resolveLang('auto', 'de-DE')).toBe('en')
        expect(resolveLang(undefined, '')).toBe('en')
    })
})

describe('t', () => {
    test('loads the chosen language and translates a key', async () => {
        await initI18n({ lang: 'ru', ...remote({ en, ru }) })
        expect(t('ext_name')).toBe('Read Later')
        expect(t('popup_filter_unread')).toBe('Непрочитанные')
        expect(t('error_credentials')).toContain('логин')
    })

    test('interpolates named parameters', async () => {
        await initI18n({ lang: 'ru', ...remote({ en, ru }) })
        expect(t('popup_counter', { n: 5 })).toBe('Очередь: 5')
        expect(t('archive_total', { n: 1200 })).toBe('Всего: 1200')
        expect(t('options_data_import_report', { accepted: 2, skipped: 1, duplicates: 3, errors: 0 }))
            .toBe('Принято: 2, пропущено: 1, дубликатов: 3, ошибок: 0')
    })

    test('resolves auto from the browser language', async () => {
        await initI18n({ lang: 'auto', browserLang: 'ru-RU', ...remote({ en, ru }) })
        expect(t('popup_filter_all')).toBe('Все')
        await initI18n({ lang: 'auto', browserLang: 'fr-FR', ...remote({ en, ru }) })
        expect(t('popup_filter_all')).toBe('All')
    })

    test('falls back to English for a key missing in Russian', async () => {
        const partialRu = { ext_name: { message: 'Read Later RU' } }
        await initI18n({ lang: 'ru', ...remote({ en, ru: partialRu }) })
        expect(t('ext_name')).toBe('Read Later RU')
        expect(t('popup_filter_all')).toBe('All')
    })

    test('returns the key itself when nothing has it', async () => {
        await initI18n({ lang: 'en', ...remote({ en, ru }) })
        expect(t('no_such_key')).toBe('no_such_key')
    })

    test('keeps unknown placeholders untouched', async () => {
        await initI18n({ lang: 'en', ...remote({ en, ru }) })
        expect(t('popup_counter', {})).toBe('Queue: {n}')
    })
})
