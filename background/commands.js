// @ts-check

import { t } from '../modules/ui/i18n.js'
import { flashFailure } from './badge.js'
import { savePageFromTab } from './handlers.js'
import { ensureI18n } from './messages.js'

/**
 * Keyboard shortcuts. `_execute_action` (Alt+Shift+Z) is opened by Chrome
 * itself; only `save-page` arrives here. When the suggested combination is
 * taken by another extension, saving still works through the menu and the
 * toolbar, and the icon says why the key does nothing.
 */

export const COMMAND_SAVE_PAGE = 'save-page'

/** A dictionary key that task 01 may provide; without it nothing is shown. */
const SHORTCUT_HINT_KEY = 'error_shortcut_conflict'

/**
 * @param {string} command
 * @returns {Promise<any>}
 */
export async function handleCommand (command) {
    if (command !== COMMAND_SAVE_PAGE) return null

    const result = await savePageFromTab({})
    if (!result.ok) await flashFailure(result.message)
    return result
}

/**
 * Report which shortcut Chrome actually assigned to saving. A missing shortcut
 * is not a save error: the command simply never fires, and the user is told
 * once through the icon title instead of being left without a reason.
 * @returns {Promise<string|null>}
 */
export async function reportShortcutAvailability () {
    const commands = globalThis.chrome?.commands
    if (!commands?.getAll) return null

    /** @type {chrome.commands.Command[]} */
    let all = []
    try {
        all = await commands.getAll()
    } catch {
        return null
    }

    const save = all.find(command => command.name === COMMAND_SAVE_PAGE)
    if (save?.shortcut) return save.shortcut

    await ensureI18n()
    const hint = t(SHORTCUT_HINT_KEY)
    if (hint !== SHORTCUT_HINT_KEY) {
        try {
            await globalThis.chrome?.action?.setTitle({ title: hint })
        } catch {
            // The toolbar may be unavailable; the menu still works.
        }
    }

    return null
}
