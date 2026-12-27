// @ts-check

/**
 * `rl` + space in the address bar searches the saved pages (inbox and archive)
 * and opens one without going through the popup.
 */

import * as repository from '../modules/storage/repository.js'
import { openItem } from './handlers.js'
import { localizedText } from './messages.js'

const LIMIT = 6
const MODES = /** @type {const} */ ({
    currentTab: 'current',
    newForegroundTab: 'new-active',
    newBackgroundTab: 'background',
})

/** Suggestion descriptions are XML. @param {string} value */
function escapeXml (value) {
    return String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)
}

/** @param {string} text */
async function search (text) {
    const found = await repository.listItems({ section: 'all', search: text })
    return found.ok ? found.items.filter(item => item.status !== 'trashed') : []
}

/** @param {string} text @returns {Promise<Array<{content: string, description: string}>>} */
export async function suggest (text) {
    return (await search(text)).slice(0, LIMIT).map(item => ({
        content: item.url,
        description: `${escapeXml(item.title)} <dim>${escapeXml(item.domain)}</dim>`,
    }))
}

/**
 * A picked suggestion arrives as its URL, a bare Enter as the typed words: the
 * first match then. Nothing found opens the full list.
 * @param {string} text
 * @param {keyof typeof MODES} disposition
 */
export async function enter (text, disposition) {
    const all = await search('')
    const item = all.find(entry => entry.url === text) ?? (await search(text))[0]
    if (item) await openItem({ id: item.id, mode: MODES[disposition] })
    else await chrome.tabs.create({ url: chrome.runtime.getURL('archive/archive.html') })
}

export function registerOmnibox () {
    const omnibox = chrome.omnibox
    if (!omnibox) return
    omnibox.onInputStarted.addListener(async () => {
        omnibox.setDefaultSuggestion({ description: escapeXml(await localizedText('omnibox_hint')) })
    })
    omnibox.onInputChanged.addListener(async (text, respond) => {
        respond(await suggest(text))
    })
    omnibox.onInputEntered.addListener((text, disposition) => {
        void enter(text, disposition)
    })
}
