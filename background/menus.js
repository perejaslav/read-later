// @ts-check

import { t } from '../modules/ui/i18n.js'
import { flashFailure } from './badge.js'
import { savePageFromTab, saveUrl } from './handlers.js'
import { ensureI18n } from './messages.js'

/**
 * The two context menu entries: one for the page, one for a link the user
 * right-clicks. Titles come from the same dictionaries as the rest of the
 * interface.
 */

export const MENU_SAVE_PAGE = 'rl-save-page'
export const MENU_SAVE_LINK = 'rl-save-link'

/**
 * @param {any} properties
 * @returns {Promise<void>}
 */
function createMenu (properties) {
    return new Promise(resolve => {
        try {
            chrome.contextMenus.create(properties, () => {
                // A duplicate id is reported through lastError; reading it keeps
                // Chrome from logging an unchecked error.
                if (chrome.runtime.lastError) { /* already there */ }
                resolve(undefined)
            })
        } catch {
            resolve(undefined)
        }
    })
}

/**
 * (Re)create both entries. Called on install and on every worker start, so an
 * entry removed by the user or a changed title comes back.
 * @returns {Promise<void>}
 */
export async function ensureMenus () {
    await ensureI18n()

    const menus = globalThis.chrome?.contextMenus
    if (!menus?.create) return

    try {
        await menus.removeAll()
    } catch {
        // Nothing to remove on a first install.
    }

    await createMenu({
        id: MENU_SAVE_PAGE,
        title: t('menu_save_page'),
        contexts: ['page'],
    })
    await createMenu({
        id: MENU_SAVE_LINK,
        title: t('menu_save_link'),
        contexts: ['link'],
    })
}

/**
 * @param {any} info
 * @param {any} [tab]
 * @returns {Promise<any>}
 */
export async function handleMenuClick (info, tab) {
    const result = info?.menuItemId === MENU_SAVE_LINK && typeof info.linkUrl === 'string'
        ? await saveUrl({
            url: info.linkUrl,
            title: typeof info.selectionText === 'string' ? info.selectionText : '',
        })
        : await savePageFromTab(tab?.id !== undefined ? { tabId: tab.id } : {})

    if (!result.ok) await flashFailure(result.message)
    return result
}
