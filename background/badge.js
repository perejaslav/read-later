// @ts-check

import * as repository from '../modules/storage/repository.js'
import { t } from '../modules/ui/i18n.js'

/**
 * The toolbar badge shows the size of the queue: archived and trashed records
 * are not work waiting to be read, so they are not counted.
 */

export const BADGE_LIMIT = 99

/** How long the failure mark stays before the queue count returns. */
const FAILURE_BADGE_MS = 6000

const FAILURE_COLOR = '#b3261e'

/**
 * @param {number} count
 * @returns {string}
 */
export function badgeText (count) {
    const total = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
    if (total === 0) return ''
    return total > BADGE_LIMIT ? `${BADGE_LIMIT}+` : String(total)
}

/**
 * Re-read the counts and put the queue size on the icon.
 * @returns {Promise<string>}
 */
export async function refreshBadge () {
    const action = globalThis.chrome?.action
    if (!action?.setBadgeText) return ''

    let text = ''
    const result = await repository.stats()
    if (result.ok) text = badgeText(result.counts.inbox)

    try {
        await action.setBadgeText({ text })
    } catch {
        // The toolbar may be unavailable while the worker is waking up.
    }
    return text
}

/**
 * @returns {Promise<void>}
 */
async function restoreTitle () {
    const action = globalThis.chrome?.action
    if (!action?.setTitle) return
    try {
        await action.setTitle({ title: t('ext_name') })
    } catch {
        // Nothing to restore if the toolbar is gone.
    }
}

/**
 * Show a short mark on the icon when an action that has no window of its own
 * (context menu, keyboard command) fails, so the user is not left guessing.
 * @param {string} message
 * @returns {Promise<void>}
 */
export async function flashFailure (message) {
    const action = globalThis.chrome?.action
    if (!action) return

    try {
        await action.setBadgeText({ text: '!' })
        await action.setBadgeBackgroundColor?.({ color: FAILURE_COLOR })
        await action.setTitle({ title: message || t('error_generic') })
    } catch {
        // A missing toolbar must not turn a save failure into a crash.
    }

    setTimeout(() => {
        refreshBadge().catch(() => {})
        restoreTitle().catch(() => {})
    }, FAILURE_BADGE_MS)
}
