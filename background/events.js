// @ts-check

import { RPC } from './rpc.js'

/**
 * Tell the open pages that the base changed. A page that is not open is not an
 * error: the worker simply has nobody to tell.
 * @param {'inbox'|'archived'|'trashed'|'metadata'|'opened'|'all'} scope
 * @returns {Promise<void>}
 */
export async function broadcastChanged (scope) {
    const runtime = globalThis.chrome?.runtime
    if (!runtime?.sendMessage) return

    try {
        await runtime.sendMessage({ type: RPC.ITEMS_CHANGED, payload: { scope } })
    } catch {
        // No page is listening; the next one reads the state when it opens.
    }
}
