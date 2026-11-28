// @ts-check

/**
 * Bringing a remote record and a local one together.
 *
 * The record is versioned in three independent groups — `status`, `metadata`
 * and `progress` — so a progress report from another device can never touch the
 * status, and a status change can never throw away a reading position. Within a
 * group the higher Lamport counter wins; equal counters are broken by the
 * device id, which is a stable string, so both devices pick the same winner.
 *
 * Local flags of a record — `localOnly`, `syncState`, `syncReason` — belong to
 * this device and are never taken from a remote copy.
 */

import { GROUPS, compareVersion } from '../domain/item.js'

/**
 * @typedef {import('../domain/item.js').Item} Item
 * @typedef {import('../domain/item.js').Group} Group
 * @typedef {import('../domain/item.js').Version} Version
 * @typedef {{id: string, generation: number, version: Version, deletedAt: number}} Tombstone
 */

/** Which fields of a record each group owns. */
const GROUP_FIELDS = /** @type {const} */ ({
    status: ['status', 'statusChangedAt', 'deletedAt'],
    metadata: ['title', 'folder', 'pinned'],
    progress: ['progress'],
})

/**
 * The newest group version of a record: a deletion marker carries it, so a
 * remote copy can tell whether the marker is older than its own content.
 * @param {Item} item
 * @returns {Version}
 */
export function recordVersion (item) {
    return [item.versions.status, item.versions.metadata, item.versions.progress]
        .reduce((top, version) => compareVersion(version, top) > 0 ? version : top)
}

const GROUPS_ORDER = [GROUPS.STATUS, GROUPS.METADATA, GROUPS.PROGRESS]

/**
 * Merge a remote record into the local one.
 *
 * Versions are never lowered: the resulting version of every group is the
 * higher of the two, which is also `max` for the local counter, so the next
 * local edit starts above anything either device has seen.
 * @param {Item} local
 * @param {Item} remote
 * @returns {Item}
 */
export function mergeItem (local, remote) {
    if (!remote) return local
    if (!local) return remote

    if (remote.generation > local.generation) {
        return {
            ...remote,
            localOnly: local.localOnly,
            syncState: local.syncState,
            syncReason: local.syncReason,
        }
    }
    if (local.generation > remote.generation) return local

    /** @type {Item} */
    const merged = { ...local }
    /** @type {{status: Version, metadata: Version, progress: Version}} */
    const versions = { ...local.versions }
    let remoteWon = false

    for (const group of GROUPS_ORDER) {
        const ours = local.versions[group]
        const theirs = remote.versions[group]
        const order = compareVersion(theirs, ours)

        if (order <= 0) {
            versions[group] = ours
            continue
        }

        versions[group] = theirs
        remoteWon = true
        for (const field of GROUP_FIELDS[group]) {
            // A 1.0.0 entry has no folder at all. Its newer title must win, but
            // its silence about the folder must not erase the local one.
            if (field === 'folder' && typeof remote.folder !== 'string') continue
            /** @type {any} */ (merged)[field] = structuredClone(/** @type {any} */ (remote)[field])
        }
    }

    merged.versions = versions
    if (remoteWon) merged.updatedAt = Math.max(local.updatedAt, remote.updatedAt)
    return merged
}

/**
 * Whether a deletion marker of another device ends this record.
 *
 * The marker only concerns the generation it was written for: a record saved
 * again after the deletion is a new one and is left alone. An older marker than
 * the record itself is stale — this happens when an undo restored the record
 * after the deletion was already on its way to the other device.
 * @param {Item} local
 * @param {Tombstone} tombstone
 * @returns {boolean}
 */
export function applyTombstone (local, tombstone) {
    if (!local || !tombstone) return false
    if (typeof tombstone.generation !== 'number') return false
    if (local.generation !== tombstone.generation) return false
    return compareVersion(tombstone.version, recordVersion(local)) >= 0
}

export { GROUP_FIELDS }
