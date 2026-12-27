// @ts-check

import * as repository from '../modules/storage/repository.js'
import { getSettings } from '../modules/storage/settings.js'
import { purgeRemoteTombstones } from '../modules/storage/sync.js'
import { backupIfDue } from './backup.js'
import { refreshBadge } from './badge.js'
import { broadcastChanged } from './events.js'

/**
 * The two timers of the extension. Both are periodic `chrome.alarms` entries:
 * the worker is not kept alive waiting for them, and after a restart the alarm
 * fires again from the browser's own schedule.
 */

export const TRASH_ALARM = 'rl:trash-purge'
export const RETRY_ALARM = 'rl:sync-retry'

/** How often the trash is swept. */
export const TRASH_PERIOD_MINUTES = 24 * 60

/** How often pending sync work is retried; task 07 gives it backoff. */
export const RETRY_PERIOD_MINUTES = 1

/** @type {null|(() => Promise<unknown>)} */
let retryTask = null

/**
 * Register the work the retry alarm should run. Task 07 calls this from
 * `background.js`; without it the alarm has nothing to do.
 * @param {null|(() => Promise<unknown>)} task
 */
export function setRetryHandler (task) {
    retryTask = typeof task === 'function' ? task : null
}

/**
 * Create the alarms that do not exist yet. This runs on every wake-up, and
 * creating an existing alarm restarts its delay: the retry alarm wakes the
 * worker every minute, so the daily sweep would never fire.
 * @returns {Promise<void>}
 */
export async function ensureAlarms () {
    const alarms = globalThis.chrome?.alarms
    if (!alarms) return
    try {
        for (const [name, period] of /** @type {const} */ ([
            [TRASH_ALARM, TRASH_PERIOD_MINUTES],
            [RETRY_ALARM, RETRY_PERIOD_MINUTES],
        ])) {
            if (await alarms.get(name)) continue
            await alarms.create(name, { delayInMinutes: period, periodInMinutes: period })
        }
    } catch {
        // Alarms are a convenience; a failure must not stop the extension.
    }
}

/**
 * Drop the records the trash has kept longer than `trashDays` and the deletion
 * markers past their term, here and in Chrome Sync.
 * @returns {Promise<{ok: true, deleted: number}|{ok: false, code: string, message: string}>}
 */
export async function purgeTrash () {
    const settings = (await getSettings()).settings
    const result = await repository.purgeExpired({ trashDays: settings.trashDays })
    if (!result.ok) return result

    await purgeRemoteTombstones()
    if (result.deleted > 0) await broadcastChanged('trashed')
    await refreshBadge()
    return { ok: true, deleted: result.deleted }
}

/**
 * @returns {Promise<void>}
 */
async function runRetry () {
    if (!retryTask) return
    try {
        await retryTask()
    } catch {
        // The next alarm tries again with the backoff of the retry task.
    }
}

/**
 * Entry point for `chrome.alarms.onAlarm`. An unknown alarm is ignored so a
 * leftover from an older version does not throw.
 * @param {{name?: string}} alarm
 * @returns {Promise<void>}
 */
export async function handleAlarm (alarm) {
    if (alarm?.name === TRASH_ALARM) {
        await purgeTrash()
        await backupIfDue()
        return
    }
    if (alarm?.name === RETRY_ALARM) {
        await runRetry()
    }
}
