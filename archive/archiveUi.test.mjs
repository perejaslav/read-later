// @ts-check

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { archiveRoute, archiveStorageBadge, checkboxLabel } from './archiveView.mjs'

function readFile (relative) {
    return readFileSync(new URL(relative, import.meta.url), 'utf8')
}

function readDictionary (lang) {
    return JSON.parse(readFileSync(new URL(`../_locales/${lang}/messages.json`, import.meta.url), 'utf8'))
}

const en = readDictionary('en')
const ru = readDictionary('ru')

/**
 * @param {Record<string, string|{message: string}>} strings
 * @returns {(key: string, params?: Record<string, unknown>) => string}
 */
function translateFrom (strings) {
    return (key, params = {}) => {
        const entry = strings[key]
        const template = typeof entry === 'string' ? entry : (entry?.message ?? key)
        return template.replace(/\{(\w+)\}/g, (_match, name) => String(params[name] ?? `{${name}}`))
    }
}

describe('archive row labels', () => {
    test('the checkbox of a row names the record, not the select-all button', () => {
        const translate = translateFrom({ ...en, ...ru })
        const label = checkboxLabel({ title: 'Полезная статья' }, translate)

        expect(label).toContain('Полезная статья')
        expect(label).not.toContain(en.archive_select_all.message)
    })

    test('an untitled record still gets a meaningful checkbox name', () => {
        const translate = translateFrom({ ...en, state_untitled: { message: 'Untitled' } })
        expect(checkboxLabel({ title: '   ' }, translate)).toContain('Untitled')
    })

    test('an unknown storage state is shown as Local, never as a raw key', () => {
        const translate = translateFrom({
            status_local: { message: 'Local' },
            status_pending: { message: 'Waiting to sync' },
            status_synced: { message: 'In Chrome Sync storage' },
            status_error: { message: 'Sync error' },
        })
        const badge = archiveStorageBadge({ syncState: undefined }, translate)

        expect(badge.state).toBe('local')
        expect(badge.text).toBe('Local')
        expect(badge.text).not.toContain('status_')
    })
})

describe('archive keyboard routes', () => {
    test('help opens the help section and A opens the queue', () => {
        expect(archiveRoute('help')).toBe('../options/options.html#help')
        expect(archiveRoute('open-archive')).toBe('archive.html#inbox')
        expect(archiveRoute('archive')).toBeNull()
    })
})

describe('archive markup', () => {
    const html = readFile('./archive.html')
    const popup = readFile('../popup/popup.html')

    test('the bulk bar has a label key present in both dictionaries', () => {
        expect(html).toContain('data-i18n-aria-label="archive_bulk_actions"')
        expect(en.archive_bulk_actions?.message).toBeTruthy()
        expect(ru.archive_bulk_actions?.message).toBeTruthy()
    })

    test('the archive has an empty-the-trash button with the dictionary key', () => {
        expect(html).toContain('id="clearTrash"')
        expect(html).toContain('data-i18n="archive_clear_trash"')
    })

    test('the popup offers the Pinned filter', () => {
        expect(popup).toContain('data-filter="pinned"')
        expect(popup).toContain('data-i18n="popup_filter_pinned"')
        expect(en.popup_filter_pinned?.message).toBeTruthy()
        expect(ru.popup_filter_pinned?.message).toBeTruthy()
    })
})
