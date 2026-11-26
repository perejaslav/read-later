// @ts-check

/**
 * What Chrome Sync does to the worker.
 *
 * Two things are registered at the top level, while the module runs: the change
 * listener and the task the retry alarm runs. A worker that was asleep is woken
 * by either of them and finds everything where it left it — the outbox and the
 * records live in IndexedDB, the counters in `chrome.storage.local`.
 */

import { handleRemoteChanges, syncNow } from '../modules/storage/sync.js'
import { setRetryHandler } from './alarms.js'
import { broadcastChanged } from './events.js'

setRetryHandler(() => syncNow())

const onChanged = globalThis.chrome?.storage?.onChanged
if (onChanged) {
    onChanged.addListener((changes, areaName) => {
        if (areaName !== 'sync' || !changes) return undefined
        return handleRemoteChanges(changes)
            .then(result => result.changed > 0 ? broadcastChanged('all') : undefined)
            .catch(error => {
                console.warn('Read Later: the remote change could not be applied', error)
            })
    })
}
