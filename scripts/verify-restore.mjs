/**
 * Verify a real profile backup without touching any live browser profile.
 * bun scripts/verify-restore.mjs <backup-root> [old-zip]
 * Copies only extension data into disposable, unsigned-in Chromium profiles.
 * Logs counts and pass/fail, never URLs, titles, or the contents of records.
 */
import { chromium } from 'playwright'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

const root = resolve(import.meta.dir, '..')
const backup = process.argv[2] && resolve(process.argv[2])
const oldZip = resolve(process.argv[3] ?? join(root, 'read-later-1.0.0.zip'))
const dist = join(root, 'dist')
if (!backup || !existsSync(backup) || !existsSync(oldZip) || !existsSync(join(dist, 'manifest.json'))) {
    throw new Error('Backup directory, baseline ZIP and fresh dist are required')
}
const temporary = mkdtempSync(join(tmpdir(), 'rl-restore-'))
const baseline = join(temporary, 'baseline')
const profiles = ['Edge', 'Yandex']
const areas = ['IndexedDB', 'Local Extension Settings', 'Sync Extension Settings']
const manifest = directory => JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))

function ensure (condition, message) {
    if (!condition) throw new Error(message)
}

function copyProfile (name, target) {
    const destination = join(target, 'Default')
    mkdirSync(destination, { recursive: true })
    for (const area of areas) {
        const source = join(backup, name, area)
        ensure(existsSync(source), `${name}: backup area missing: ${area}`)
        cpSync(source, join(destination, area), { recursive: true, errorOnExist: true, force: false })
    }
}

async function withBrowser (profile, extension, body) {
    const bundled = chromium.executablePath()
    const cache = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright')
    const installed = existsSync(cache) ? readdirSync(cache)
        .filter(name => /^chromium-\d+$/.test(name))
        .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
        .map(name => join(cache, name, 'chrome-win64', 'chrome.exe')).find(existsSync) : undefined
    const executablePath = existsSync(bundled) ? bundled : installed
    ensure(executablePath, 'No existing Playwright Chromium executable found')
    const context = await chromium.launchPersistentContext(profile, {
        executablePath,
        headless: true,
        offline: true,
        args: [
            `--disable-extensions-except=${extension}`,
            `--load-extension=${extension}`,
            '--disable-sync', '--disable-background-networking', '--no-first-run',
            '--host-resolver-rules=MAP * ~NOTFOUND',
        ],
    })
    try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20000 })
        const page = await context.newPage()
        await page.goto(`chrome-extension://${new URL(worker.url()).host}/options/options.html`)
        return await body(page)
    } finally {
        await context.close()
    }
}

async function snapshot (page) {
    return page.evaluate(async () => {
        const { STORE, withTx } = await import('/modules/storage/db.js')
        const items = await withTx([STORE.ITEMS], 'readonly', ctx => ctx.store(STORE.ITEMS).getAll())
        const { 'rl:settings': settings } = await chrome.storage.local.get('rl:settings')
        return { id: chrome.runtime.id, version: chrome.runtime.getManifest().version, items, settings }
    })
}

function stable (value) {
    if (Array.isArray(value)) return value.map(stable)
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
    return value
}

function fingerprint (items) {
    // Exclude sync bookkeeping and new optional schema fields; retain all user data.
    const projected = items.map(({ id, url, canonicalKey, title, domain, createdAt, updatedAt,
        lastOpenedAt, status, statusChangedAt, pinned, progress, localOnly, generation, deletedAt }) =>
        ({ id, url, canonicalKey, title, domain, createdAt, updatedAt, lastOpenedAt, status,
            statusChangedAt, pinned, progress, localOnly, generation, deletedAt }))
    projected.sort((a, b) => a.id.localeCompare(b.id))
    return createHash('sha256').update(JSON.stringify(stable(projected))).digest('hex')
}

try {
    mkdirSync(baseline)
    execFileSync('tar', ['-xf', oldZip, '-C', baseline])
    ensure(manifest(baseline).version === '1.0.0', 'Wrong baseline version')
    ensure(manifest(baseline).key === manifest(dist).key, 'Extension key changed')
    for (const name of profiles) {
        const testProfile = join(temporary, `${name}-upgrade`)
        const restoreProfile = join(temporary, `${name}-rollback`)
        copyProfile(name, testProfile)
        const before = await withBrowser(testProfile, baseline, async worker => {
            const data = await snapshot(worker)
            await worker.evaluate(async () => {
                const { setSettings } = await import('/modules/storage/settings.js')
                await setSettings({ syncEnabled: false })
            })
            return data
        })
        const selected = before.items.find(item => item.status !== 'trashed') ?? before.items[0]
        let selectedId = selected?.id
        const expectedCount = before.items.length || 1
        await withBrowser(testProfile, dist, async worker => {
            const after = await snapshot(worker)
            ensure(after.id === before.id && after.version === manifest(dist).version, `${name}: wrong extension identity`)
            ensure(fingerprint(after.items) === fingerprint(before.items), `${name}: user data changed during upgrade`)
            if (!selectedId) {
                const seeded = await worker.evaluate(async () => {
                    const { savePage } = await import('/modules/storage/repository.js')
                    return savePage({ url: 'https://example.invalid/restore-verification', title: 'Synthetic verification record' })
                })
                ensure(seeded.ok, `${name}: synthetic write failed`)
                selectedId = seeded.item.id
            }
            const written = await worker.evaluate(async id => {
                const { updateItem } = await import('/modules/storage/repository.js')
                return updateItem(id, { folder: 'Restore verification' }, { deviceId: 'restore-test' })
            }, selectedId)
            ensure(written.ok, `${name}: folder write failed`)
        })
        await withBrowser(testProfile, dist, async worker => {
            const after = await snapshot(worker)
            const item = after.items.find(entry => entry.id === selectedId)
            ensure(after.items.length === expectedCount && item?.folder === 'Restore verification' && item.folderVersion,
                `${name}: folder did not survive restart`)
        })
        // Restore the original baseline backup into a second, clean profile.
        // Never downgrade or overwrite the live/new profile's data in place.
        copyProfile(name, restoreProfile)
        await withBrowser(restoreProfile, baseline, async worker => {
            const restored = await snapshot(worker)
            ensure(restored.id === before.id && restored.version === '1.0.0' &&
                fingerprint(restored.items) === fingerprint(before.items) &&
                JSON.stringify(stable(restored.settings)) === JSON.stringify(stable(before.settings)),
            `${name}: baseline restoration did not match original data/settings`)
        })
        console.log(`[PASS] ${name}: ${before.items.length} records; 1.0.0 → ${manifest(dist).version}; restart; isolated backup restoration`)
    }
} finally {
    rmSync(temporary, { recursive: true, force: true })
}
