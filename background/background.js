// @ts-check

/**
 * The service worker: the only writer of the base and the only place that
 * listens to browser events.
 *
 * Every listener is registered at the top level while the module runs, so an
 * event that wakes the worker after minutes of sleep finds a listener already
 * in place. Nothing is remembered between events: the state lives in IndexedDB
 * and `chrome.storage`, and every handler reads it again.
 */

import { ensureAlarms, handleAlarm } from './alarms.js'
import { refreshBadge } from './badge.js'
import { handleCommand, reportShortcutAvailability } from './commands.js'
import { createHandlers } from './handlers.js'
import { ensureMenus, handleMenuClick } from './menus.js'
import { progressHandlers } from './progress.js'
import { handleMessage, registerHandlers } from './rpc.js'
import './sync.js'

registerHandlers(createHandlers())
registerHandlers(progressHandlers())

/**
 * Menus, alarms, the badge and the shortcut report. Each step is independent:
 * a missing toolbar or a taken shortcut must not stop the rest.
 * @returns {Promise<void>}
 */
async function start () {
    const steps = [
        ensureMenus,
        ensureAlarms,
        reportShortcutAvailability,
        refreshBadge,
    ]

    for (const step of steps) {
        try {
            await step()
        } catch (error) {
            console.warn('Read Later: startup step failed', error)
        }
    }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
        return false
    }

    handleMessage(message, sender).then(
        response => sendResponse(response),
        error => sendResponse({
            ok: false,
            code: 'internal',
            message: String(/** @type {any} */ (error)?.message ?? error),
        })
    )

    return true
})

chrome.runtime.onInstalled.addListener(() => {
    start()
})

chrome.runtime.onStartup.addListener(() => {
    start()
})

chrome.contextMenus.onClicked.addListener((info, tab) => {
    handleMenuClick(info, tab)
})

chrome.commands.onCommand.addListener(command => {
    handleCommand(command)
})

chrome.alarms.onAlarm.addListener(alarm => {
    handleAlarm(alarm)
})
