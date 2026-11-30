import { describe, expect, test } from 'bun:test'
import { changeFolder, newItem } from './item.js'
import {
    EXPORT_SCHEMA_VERSION,
    MAX_IMPORT_BYTES,
    buildExport,
    importRecords,
    mergeImport,
    parseExportFile,
    validateExport,
} from './importer.js'

const NOW = 1764000000000
const DEVICE = 'device-a'

async function makeItem (overrides = {}) {
    return newItem({
        url: 'https://example.com/article',
        title: 'Example article',
        now: NOW,
        deviceId: DEVICE,
        ...overrides,
    })
}

function withProgress (item, ratio) {
    return {
        ...item,
        progress: {
            scroll: {
                scrollTop: 120,
                scrollHeight: 1200,
                viewportHeight: 600,
                ratio,
                anchor: { selector: '#start', id: null, textPrefix: 'Intro', offset: 3 },
                capturedAt: NOW,
            },
            video: null,
            updatedAt: NOW,
        },
    }
}

describe('buildExport', () => {
    test('writes the schema, the export time and every user field', async () => {
        const inbox = await makeItem()
        const archived = {
            ...await makeItem({ url: 'https://example.com/done' }),
            status: 'archived',
            folder: 'Longread',
            pinned: true,
        }
        const doc = buildExport([withProgress(inbox, 0.4), archived])

        expect(doc.schemaVersion).toBe(EXPORT_SCHEMA_VERSION)
        expect(typeof doc.exportedAt).toBe('number')
        expect(doc.items).toHaveLength(2)
        expect(doc.items[0].progress.scroll.ratio).toBe(0.4)
        expect(doc.items[1].folder).toBe('Longread')
        expect(doc.items[1].pinned).toBe(true)
        expect(doc.settings).toBeUndefined()
    })

    test('keeps no sync bookkeeping and no device id', async () => {
        const item = await makeItem()
        const text = JSON.stringify(buildExport([{ ...item, syncState: 'synced', syncReason: 'quota' }]))
        expect(text).not.toContain('syncState')
        expect(text).not.toContain('syncReason')
        expect(text).not.toContain('deviceId')
    })

    test('includes settings only when they are given', async () => {
        const item = await makeItem()
        const doc = buildExport([item], { density: 'compact' })
        expect(doc.settings).toEqual({ density: 'compact' })
    })
})

describe('parseExportFile', () => {
    test('rejects a file above 25 MiB before parsing it', async () => {
        const text = 'x'.repeat(MAX_IMPORT_BYTES + 1)
        const result = await parseExportFile(text)
        expect(result.ok).toBe(false)
        expect(result.code).toBe('too-large')
    })

    test('rejects broken JSON', async () => {
        const result = await parseExportFile('{"schemaVersion": 1, "items": [}')
        expect(result.ok).toBe(false)
        expect(result.code).toBe('invalid-json')
    })

    test('rejects a newer schema version with an explanation', async () => {
        const item = await makeItem()
        const doc = { ...buildExport([item]), schemaVersion: EXPORT_SCHEMA_VERSION + 1 }
        const result = await parseExportFile(JSON.stringify(doc))
        expect(result.ok).toBe(false)
        expect(result.code).toBe('version')
        expect(result.params).toEqual({ file: EXPORT_SCHEMA_VERSION + 1, supported: EXPORT_SCHEMA_VERSION })
    })

    test('accepts its own export', async () => {
        const item = withProgress(await makeItem(), 0.25)
        const result = await parseExportFile(JSON.stringify(buildExport([item])))
        expect(result.ok).toBe(true)
        expect(result.doc.items).toHaveLength(1)
    })

    test('still accepts a v1 file and keeps its missing folder missing', async () => {
        const item = await makeItem()
        const doc = { schemaVersion: 1, exportedAt: NOW, items: [{ ...item }] }
        delete doc.items[0].folder

        const result = await parseExportFile(JSON.stringify(doc))
        expect(result.ok).toBe(true)
        expect('folder' in result.doc.items[0]).toBe(false)
    })
})

describe('validateExport', () => {
    test('rejects an over-long title and names the item', async () => {
        const item = await makeItem()
        const doc = buildExport([{ ...item, title: 'x'.repeat(5000) }])
        const result = validateExport(doc)
        expect(result.ok).toBe(true)
        expect(result.errors).toHaveLength(1)
        expect(result.errors[0].index).toBe(0)
        expect(result.errors[0].field).toBe('title')
    })

    test('rejects records that are not http(s)', async () => {
        const item = await makeItem()
        const doc = buildExport([{ ...item, url: 'javascript:alert(1)' }])
        const result = validateExport(doc)
        expect(result.ok).toBe(true)
        expect(result.errors[0].field).toBe('url')
        expect(result.items).toHaveLength(0)
    })

    test('trims and shortens a long or non-ASCII folder to the limit', async () => {
        const item = await makeItem()
        const doc = buildExport([item])
        doc.items[0].folder = `  ${'😀'.repeat(80)}  `
        const result = validateExport(doc)
        expect(result.ok).toBe(true)
        expect([...result.items[0].folder]).toHaveLength(64)
    })

    test('rejects a folder that is not a string', async () => {
        const item = await makeItem()
        const doc = buildExport([item])
        doc.items[0].folder = 42
        const result = validateExport(doc)
        expect(result.errors[0].field).toBe('folder')
        expect(result.items).toHaveLength(0)
    })

    test('rejects too many records with an explanation', async () => {
        const item = await makeItem()
        const doc = buildExport(Array.from({ length: 20001 }, () => item))
        const result = validateExport(doc)
        expect(result.ok).toBe(false)
        expect(result.code).toBe('too-many-items')
    })
})

describe('mergeImport', () => {
    test('merges a folder-only edit and roundtrips its independent clock', async () => {
        const local = await makeItem()
        const incoming = changeFolder(local, 'Folder only', { now: NOW + 1, deviceId: 'B' })
        const parsed = await parseExportFile(JSON.stringify(buildExport([incoming])))
        expect(parsed.ok).toBe(true)
        const report = mergeImport([local], parsed.items)
        expect(report.accepted).toBe(1)
        expect(report.items[0].folder).toBe('Folder only')
        expect(report.items[0].folderVersion).toEqual(incoming.folderVersion)
        expect(report.items[0].versions).toEqual(local.versions)
    })
    test('roundtrip keeps every user field', async () => {
        const item = withProgress(await makeItem(), 0.55)
        item.folder = 'Longread'
        item.pinned = true
        item.status = 'archived'

        const doc = buildExport([item])
        const parsed = validateExport(doc)
        const report = mergeImport([], parsed.items)

        expect(report.accepted).toBe(1)
        expect(report.items).toHaveLength(1)
        expect(report.items[0]).toEqual(buildExport([item]).items[0])
    })

    test('a v1 import without a folder does not erase the local folder', async () => {
        const local = { ...await makeItem(), folder: 'Keep me' }
        const incoming = structuredClone(local)
        delete incoming.folder
        incoming.title = 'New title'
        incoming.versions = {
            ...incoming.versions,
            metadata: { c: local.versions.metadata.c + 1, d: DEVICE },
        }

        const report = mergeImport([local], [incoming])
        expect(report.items[0].title).toBe('New title')
        expect(report.items[0].folder).toBe('Keep me')
    })

    test('an explicit empty folder clears the local one', async () => {
        const local = { ...await makeItem(), folder: 'Old' }
        const incoming = structuredClone(local)
        incoming.folder = ''
        incoming.versions = {
            ...incoming.versions,
            metadata: { c: local.versions.metadata.c + 1, d: DEVICE },
        }

        const report = mergeImport([local], [incoming])
        expect(report.items[0].folder).toBe('')
    })

    test('a newer version wins and older progress does not overwrite status', async () => {
        const existing = await makeItem()
        const newerMetadata = {
            ...existing,
            title: 'New title',
            versions: {
                ...existing.versions,
                metadata: { c: existing.versions.metadata.c + 1, d: DEVICE },
            },
        }
        const olderStatus = {
            ...existing,
            status: 'archived',
            versions: {
                ...existing.versions,
                status: { c: Math.max(1, existing.versions.status.c - 1), d: DEVICE },
            },
        }

        const report = mergeImport([existing], [newerMetadata, olderStatus])
        expect(report.items).toHaveLength(1)
        expect(report.items[0].title).toBe('New title')
        expect(report.items[0].status).toBe('inbox')
        expect(report.accepted).toBe(1)
        expect(report.duplicates).toBe(1)
    })

    test('a tombstone stops an older import from resurrecting the record', async () => {
        const existing = await makeItem()
        const incoming = structuredClone(existing)
        const report = mergeImport([], [incoming], {
            tombstones: [{
                id: existing.id,
                generation: existing.generation,
                version: existing.versions.status,
                deletedAt: NOW,
            }],
        })

        expect(report.skipped).toBe(1)
        expect(report.items).toHaveLength(0)
        expect(report.details.skipped[0].reason).toBe('tombstone')
    })

    test('replace mode allows a confirmed resurrection', async () => {
        const item = await makeItem()
        const report = importRecords([], [item], {
            mode: 'replace',
            tombstones: [{ id: item.id, generation: item.generation, version: item.versions.status, deletedAt: NOW }],
        })
        expect(report.accepted).toBe(1)
        expect(report.items).toHaveLength(1)
    })

    test('reports accepted, skipped, duplicates and errors with item indexes', () => {
        const report = mergeImport([], [], { errors: [{ index: 3, field: 'title', code: 'too-long' }] })
        expect(report).toMatchObject({ accepted: 0, skipped: 0, duplicates: 0, errors: 1 })
        expect(report.details.errors[0]).toEqual({ index: 3, field: 'title', code: 'too-long' })
    })
})
