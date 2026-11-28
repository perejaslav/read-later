// @ts-check

import { describe, expect, test } from 'bun:test'
import {
    GROUPS,
    applyStatus,
    bumpGroup,
    newItem,
    touchProgress,
} from '../domain/item.js'
import { applyTombstone, mergeItem, recordVersion } from './merge.js'

const NOW = 1764000000000
const LATER = NOW + 60 * 1000

/**
 * @param {string} deviceId
 * @param {{title?: string, now?: number}} [options]
 */
async function makeItem (deviceId, { title = 'A', now = NOW } = {}) {
    return newItem({ url: 'https://example.com/a', title, now, deviceId })
}

describe('mergeItem', () => {
    test('takes a newer status and leaves it alone when the progress is newer', async () => {
        const local = await makeItem('dev-a')
        let remote = applyStatus(structuredClone(local), 'archived', { now: LATER, deviceId: 'dev-b' })
        remote = touchProgress(remote, {
            scroll: {
                scrollTop: 10,
                scrollHeight: 400,
                viewportHeight: 100,
                ratio: 0.25,
                anchor: null,
                capturedAt: LATER,
            },
            video: null,
            updatedAt: LATER,
        }, { now: LATER, deviceId: 'dev-b' })

        const merged = mergeItem(local, remote)

        expect(merged.status).toBe('archived')
        expect(merged.deletedAt).toBeNull()
        expect(merged.versions.status).toEqual({ c: 2, d: 'dev-b' })
        expect(merged.versions.progress).toEqual({ c: 2, d: 'dev-b' })
        expect(merged.progress.scroll?.ratio).toBe(0.25)
    })

    test('a progress-only message cannot bring a trashed record back', async () => {
        const base = await makeItem('dev-a')
        const trashed = applyStatus(base, 'trashed', { now: LATER, deviceId: 'dev-a' })
        let remote = structuredClone(base)
        remote = touchProgress(remote, {
            scroll: { scrollTop: 0, scrollHeight: 200, viewportHeight: 100, ratio: 0.5, anchor: null, capturedAt: LATER },
            video: null,
            updatedAt: LATER,
        }, { now: LATER, deviceId: 'dev-b' })
        remote.versions.progress = { c: 9, d: 'dev-b' }

        const merged = mergeItem(trashed, remote)

        expect(merged.status).toBe('trashed')
        expect(merged.versions.status).toEqual(trashed.versions.status)
        expect(merged.progress.scroll?.ratio).toBe(0.5)
    })

    test('breaks an equal counter by device id, in both directions', async () => {
        const local = await makeItem('dev-a')
        const remote = await makeItem('dev-b', { title: 'From B' })

        const localEdit = bumpGroup({ ...local, title: 'From A' }, GROUPS.METADATA, { now: LATER, deviceId: 'dev-a' })
        const remoteEdit = bumpGroup({ ...remote, title: 'From B' }, GROUPS.METADATA, { now: LATER, deviceId: 'dev-b' })

        const forward = mergeItem(localEdit, remoteEdit)
        const backward = mergeItem(remoteEdit, localEdit)

        expect(forward.title).toBe('From B')
        expect(backward.title).toBe('From B')
        expect(forward.versions.metadata).toEqual({ c: 2, d: 'dev-b' })
        expect(backward.versions.metadata).toEqual({ c: 2, d: 'dev-b' })
    })

    test('raises the local counter to the maximum and continues from there', async () => {
        const local = await makeItem('dev-a')
        const remote = await makeItem('dev-b', { title: 'From B' })
        remote.versions.metadata = { c: 7, d: 'dev-b' }
        remote.title = 'From B'

        const merged = mergeItem(local, remote)
        expect(merged.versions.metadata.c).toBe(7)

        const next = bumpGroup({ ...merged, title: 'Next' }, GROUPS.METADATA, { now: LATER, deviceId: 'dev-a' })
        expect(next.versions.metadata.c).toBe(8)
    })

    test('is idempotent: the same message twice changes nothing the second time', async () => {
        const local = await makeItem('dev-a')
        const remote = await makeItem('dev-b', { title: 'From B' })

        const once = mergeItem(local, remote)
        const twice = mergeItem(once, remote)

        expect(twice).toEqual(once)
        expect(recordVersion(twice)).toEqual(recordVersion(once))
    })

    test('a record of a newer generation replaces the stale one as a whole', async () => {
        const stale = await makeItem('dev-a')
        stale.versions.metadata = { c: 9, d: 'dev-a' }
        stale.title = 'Old'

        const fresh = await makeItem('dev-b', { title: 'New' })
        fresh.generation = stale.generation + 1

        const merged = mergeItem(stale, fresh)

        expect(merged.generation).toBe(fresh.generation)
        expect(merged.title).toBe('New')
        expect(merged.versions.metadata).toEqual(fresh.versions.metadata)
    })

    test('a newer remote metadata without a folder keeps the local folder', async () => {
        const local = { ...await makeItem('dev-a'), folder: 'Keep me' }
        const remote = structuredClone(local)
        delete remote.folder
        remote.title = 'From an old client'
        remote.versions.metadata = { c: 5, d: 'dev-b' }

        const merged = mergeItem(local, remote)

        expect(merged.title).toBe('From an old client')
        expect(merged.folder).toBe('Keep me')
        expect(merged.versions.metadata).toEqual({ c: 5, d: 'dev-b' })
    })

    test('an explicit empty folder from a newer remote clears the local folder', async () => {
        const local = { ...await makeItem('dev-a'), folder: 'Old' }
        const remote = { ...structuredClone(local), folder: '', versions: {
            ...local.versions,
            metadata: { c: 5, d: 'dev-b' },
        } }

        const merged = mergeItem(local, remote)
        expect(merged.folder).toBe('')
    })

    test('parallel title and folder edits follow the metadata group winner', async () => {
        const local = { ...await makeItem('dev-a'), folder: 'From A' }
        const remote = { ...await makeItem('dev-b'), folder: 'From B', title: 'Title from B' }
        local.title = 'Title from A'
        local.versions.metadata = { c: 3, d: 'dev-a' }
        remote.versions.metadata = { c: 3, d: 'dev-b' }

        const merged = mergeItem(local, remote)

        // The group is one unit: the device id breaks the tie, so both fields
        // come from the same winner. Folder has no separate version by design.
        expect(merged.versions.metadata).toEqual({ c: 3, d: 'dev-b' })
        expect(merged.title).toBe('Title from B')
        expect(merged.folder).toBe('From B')
    })

    test('never takes the local-only flags of the other device', async () => {
        const local = await makeItem('dev-a')
        const remote = { ...await makeItem('dev-b'), localOnly: true, syncState: /** @type {const} */ ('local') }

        const merged = mergeItem(local, remote)

        expect(merged.localOnly).toBe(false)
        expect(merged.syncState).toBe(local.syncState)
    })
})

describe('applyTombstone', () => {
    test('applies a marker of the same generation that is not older than the record', async () => {
        const local = await makeItem('dev-a')
        const marker = {
            id: local.id,
            generation: local.generation,
            version: recordVersion(local),
            deletedAt: LATER,
        }

        expect(applyTombstone(local, marker)).toBe(true)
    })

    test('does not apply to a re-created record of the next generation', async () => {
        const local = await makeItem('dev-a')
        local.generation = 2

        expect(applyTombstone(local, {
            id: local.id,
            generation: 1,
            version: recordVersion(local),
            deletedAt: LATER,
        })).toBe(false)
    })

    test('leaves a record that was changed after the marker', async () => {
        const local = await makeItem('dev-a')
        const edited = bumpGroup(local, GROUPS.METADATA, { now: LATER, deviceId: 'dev-a' })

        expect(applyTombstone(edited, {
            id: local.id,
            generation: local.generation,
            version: recordVersion(local),
            deletedAt: LATER,
        })).toBe(false)
    })
})
