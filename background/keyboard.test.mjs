// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'

const { initI18n } = await import('../modules/ui/i18n.js')
const { reportShortcutAvailability } = await import('./commands.js')

const titles = []
let shortcuts = []

/**
 * @param {string} lang
 * @returns {Promise<any>}
 */
async function dictionary (lang) {
    const text = await readFile(new URL(`../_locales/${lang}/messages.json`, import.meta.url), 'utf8')
    return JSON.parse(text)
}

beforeEach(async () => {
    titles.length = 0
    shortcuts = []

    globalThis.fetch = /** @type {any} */ (async url => {
        const lang = String(url).includes('/ru/') ? 'ru' : 'en'
        const data = await dictionary(lang)
        return { ok: true, json: async () => data }
    })

    globalThis.chrome = /** @type {any} */ ({
        runtime: {
            id: 'testid',
            getURL: path => `chrome-extension://testid/${path}`,
            lastError: undefined,
        },
        i18n: {
            getUILanguage: () => 'en-US',
            getMessage: () => '',
        },
        storage: {
            local: {
                get: async () => ({}),
                set: async () => {},
            },
        },
        action: {
            setTitle: async (/** @type {any} */ options) => {
                titles.push(options.title)
            },
            setBadgeText: async () => {},
        },
        commands: {
            getAll: async () => shortcuts,
        },
    })

    await initI18n({
        lang: 'en',
        browserLang: 'en-US',
        getUrl: path => `chrome-extension://testid/${path}`,
        fetchImpl: url => fetch(url),
    })
})

describe('the shortcut hint', () => {
    test('exists in both dictionaries and is not the key itself', async () => {
        const en = await dictionary('en')
        const ru = await dictionary('ru')

        expect(typeof en.error_shortcut_conflict?.message).toBe('string')
        expect(typeof ru.error_shortcut_conflict?.message).toBe('string')
        expect(en.error_shortcut_conflict.message).not.toBe('')
        expect(ru.error_shortcut_conflict.message).not.toBe('')
        expect(en.error_shortcut_conflict.message).not.toBe(ru.error_shortcut_conflict.message)
    })

    test('a taken shortcut explains itself through the icon title', async () => {
        shortcuts = [{ name: 'save-page' }]
        const expected = (await dictionary('en')).error_shortcut_conflict.message

        const shortcut = await reportShortcutAvailability()

        expect(shortcut).toBeNull()
        expect(titles.at(-1)).toBe(expected)
    })

    test('an assigned shortcut is reported and the title is left alone', async () => {
        shortcuts = [{ name: 'save-page', shortcut: 'Alt+Shift+S' }]

        const shortcut = await reportShortcutAvailability()

        expect(shortcut).toBe('Alt+Shift+S')
        expect(titles).toHaveLength(0)
    })
})
