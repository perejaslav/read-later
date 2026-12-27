// @ts-check

/**
 * The weekly copy: the same JSON as the manual export, dropped into the
 * downloads folder. `chrome.downloads` exists only while the optional
 * permission is granted.
 */

import { DAY_MS } from '../modules/domain/item.js'
import { buildExport } from '../modules/domain/importer.js'
import * as repository from '../modules/storage/repository.js'
import { getSettings } from '../modules/storage/settings.js'

export const LAST_BACKUP_KEY = 'rl:last-backup'
export const BACKUP_PERIOD_MS = 7 * DAY_MS

/**
 * @param {{now?: number, force?: boolean}} [options]
 * @returns {Promise<boolean>} whether a file was handed to the browser
 */
export async function backupIfDue ({ now = Date.now(), force = false } = {}) {
    const settings = (await getSettings()).settings
    const downloads = globalThis.chrome?.downloads
    if (!settings.autoBackup || !downloads) return false

    const last = (await chrome.storage.local.get(LAST_BACKUP_KEY))[LAST_BACKUP_KEY]
    if (!force && typeof last === 'number' && now - last < BACKUP_PERIOD_MS) return false

    const list = await repository.listItems({ section: 'all' })
    if (!list.ok || list.items.length === 0) return false

    const json = JSON.stringify(buildExport(list.items, settings))
    try {
        await downloads.download({
            url: `data:application/json;charset=utf-8,${encodeURIComponent(json)}`,
            filename: `Read Later/read-later-backup-${new Date(now).toISOString().slice(0, 10)}.json`,
            conflictAction: 'overwrite',
            saveAs: false,
        })
    } catch {
        return false // The next daily alarm tries again.
    }
    await chrome.storage.local.set({ [LAST_BACKUP_KEY]: now })
    return true
}
