// @ts-check

import { pullRemote } from '../modules/storage/sync.js'
import { refreshBadge } from './badge.js'
import { broadcastChanged } from './events.js'

/** Session storage is emptied when the browser starts or the extension reloads. */
const PULLED_KEY = 'rl:sync-pulled'

/**
 * Catch up with everything Chrome Sync holds and show the result.
 * @returns {Promise<boolean>} whether the mirror was read
 */
export async function reconcile () {
    const result = await pullRemote()
    if (result.changed > 0) {
        await refreshBadge()
        await broadcastChanged('all')
    }
    return result.ok
}

/**
 * The same, once per browser session: the worker wakes up every minute, while
 * changes are only missed when the extension was not running at all.
 * @returns {Promise<void>}
 */
export async function reconcileOnce () {
    const session = globalThis.chrome?.storage?.session
    if (!session || (await session.get(PULLED_KEY))[PULLED_KEY]) return
    if (await reconcile()) await session.set({ [PULLED_KEY]: true })
}
