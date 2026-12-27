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

import { handleAlarm } from './alarms.js'
import { handleCommand } from './commands.js'
import { createHandlers } from './handlers.js'
import { registerLifecycle } from './lifecycle.js'
import { handleMenuClick } from './menus.js'
import { registerOmnibox } from './omnibox.js'
import { progressHandlers } from './progress.js'
import { handleMessage, registerHandlers } from './rpc.js'
import './sync.js'

registerHandlers(createHandlers())
registerHandlers(progressHandlers())
registerLifecycle()
registerOmnibox()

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

chrome.contextMenus.onClicked.addListener((info, tab) => {
    handleMenuClick(info, tab)
})

chrome.commands.onCommand.addListener(command => {
    handleCommand(command)
})

chrome.alarms.onAlarm.addListener(alarm => {
    handleAlarm(alarm)
})
