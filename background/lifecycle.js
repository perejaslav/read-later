// @ts-check

import { runMigrations } from '../modules/storage/migration.js'
import { getDeviceId } from '../modules/storage/settings.js'
import { ensureAlarms } from './alarms.js'
import { backupIfDue } from './backup.js'
import { refreshBadge } from './badge.js'
import { reportShortcutAvailability } from './commands.js'
import { broadcastChanged } from './events.js'
import { ensureMenus } from './menus.js'
import { reconcileOnce } from './reconcile.js'

/**
 * What the worker does when it starts or the extension is installed: migrate
 * the old storage, then put the pieces in place. Kept apart from the file that
 * registers listeners so the order can be tested without waking the whole
 * worker, including its module singletons.
 */

/**
 * Move the fork's old storage into the database. The migration is idempotent,
 * so running it on every start is safe; a failure is reported and the rest of
 * the startup steps still run.
 * @returns {Promise<void>}
 */
async function migrate () {
    try {
        const result = await runMigrations({ deviceId: await getDeviceId() })
        if (!result.ok) {
            const failed = /** @type {{code: string, message: string}} */ (/** @type {unknown} */ (result))
            console.warn('Read Later: migration failed', failed.code, failed.message)
            await broadcastChanged('all')
            return
        }
        if (!result.report.alreadyDone) await broadcastChanged('all')
    } catch (error) {
        console.warn('Read Later: migration failed', error)
        await broadcastChanged('all')
    }
}

/**
 * Migration, menus, alarms, the badge, the shortcut report and missed changes. Each step is
 * independent: a missing toolbar or a taken shortcut must not stop the rest.
 * @returns {Promise<void>}
 */
export async function start () {
    const steps = [
        migrate,
        ensureMenus,
        ensureAlarms,
        reportShortcutAvailability,
        refreshBadge,
        reconcileOnce,
        backupIfDue,
    ]

    for (const step of steps) {
        try {
            await step()
        } catch (error) {
            console.warn('Read Later: startup step failed', error)
        }
    }
}

/**
 * Register the two events that start the worker's work and run the same steps
 * for the current wake-up. Called at the top level of `background.js`, so a
 * worker killed in the middle of a migration finishes it the next time any
 * event wakes it, not only after a browser restart.
 * @returns {void}
 */
export function registerLifecycle () {
    chrome.runtime.onInstalled.addListener(() => {
        start()
    })

    chrome.runtime.onStartup.addListener(() => {
        start()
    })

    start()
}
