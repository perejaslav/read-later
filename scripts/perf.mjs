/**
 * Performance measurements for the acceptance report.
 *
 * The database is filled with 1000 records through the public RPC table, then
 * the popup is opened 20 times, 20 searches and 20 local saves are timed, and
 * a cold start is measured separately by closing the browser and launching it
 * again on the same profile. Numbers are printed raw; nothing is rounded down.
 *
 *   bun run perf
 */
import { chromium } from 'playwright'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const dist = join(root, 'dist')
const profileRoot = join(tmpdir(), `rl-perf-${process.pid}-${Date.now()}`)
const RECORDS = 1000
const REPEATS = 20

function chromiumPath () {
    try {
        const bundled = chromium.executablePath()
        if (existsSync(bundled)) return bundled
    } catch {
        // Fall through to installed builds.
    }
    const base = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright')
    if (!existsSync(base)) return undefined
    const builds = readdirSync(base)
        .filter(name => /^chromium-\d+$/.test(name))
        .sort((left, right) => Number(right.slice(9)) - Number(left.slice(9)))
    for (const build of builds) {
        const path = join(base, build, 'chrome-win64', 'chrome.exe')
        if (existsSync(path)) return path
    }
    return undefined
}

function p95 (values) {
    const sorted = [...values].sort((left, right) => left - right)
    return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]
}

function stats (values) {
    const sorted = [...values].sort((left, right) => left - right)
    const rounded = sorted.map(value => Math.round(value * 10) / 10)
    return {
        n: sorted.length,
        min: rounded[0],
        median: rounded[Math.floor(sorted.length / 2)],
        p95: Math.round(p95(sorted) * 10) / 10,
        max: rounded[rounded.length - 1],
        raw: rounded,
    }
}

const profile = join(profileRoot, 'profile')
mkdirSync(profile, { recursive: true })

function launch () {
    return chromium.launchPersistentContext(profile, {
        executablePath: chromiumPath(),
        headless: true,
        viewport: { width: 420, height: 600 },
        args: [
            `--disable-extensions-except=${dist}`,
            `--load-extension=${dist}`,
            '--no-first-run',
            '--no-default-browser-check',
        ],
    })
}

let context
try {
    if (!existsSync(join(dist, 'manifest.json'))) throw new Error('dist/manifest.json is missing — run `bun run build` first')

    context = await launch()
    let worker = context.serviceWorkers()[0]
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 20000 })
    const id = new URL(worker.url()).host

    const setup = await context.newPage()
    await setup.goto(`chrome-extension://${id}/popup/popup.html`)

    const seedStart = Date.now()
    await setup.evaluate(async count => {
        for (let index = 0; index < count; index += 1) {
            const reply = await chrome.runtime.sendMessage({
                type: 'item:save-url',
                payload: {
                    url: `https://performance.invalid/record/${index}`,
                    title: `Performance record ${index} token-${String(index).padStart(4, '0')}`,
                },
            })
            if (!reply?.ok) throw new Error(`seed failed at ${index}: ${JSON.stringify(reply)}`)
        }
    }, RECORDS)
    const seedMs = Date.now() - seedStart
    const total = await setup.evaluate(async () => {
        const reply = await chrome.runtime.sendMessage({ type: 'list:query', payload: { section: 'all', limit: 1 } })
        return reply?.data?.total ?? 0
    })
    console.log(`seeded ${total} records in ${seedMs} ms`)

    // First useful render of the popup.
    const renderTimes = []
    const renderWall = []
    for (let run = 0; run < REPEATS; run += 1) {
        const page = await context.newPage()
        await page.addInitScript(() => {
            window.__rlFirstRow = null
            const started = performance.now()
            const observer = new MutationObserver(() => {
                if (window.__rlFirstRow === null && document.querySelector('#list .rl-row')) {
                    window.__rlFirstRow = performance.now()
                    observer.disconnect()
                }
            })
            observer.observe(document, { childList: true, subtree: true })
            window.__rlStarted = started
        })
        const wallStart = Date.now()
        await page.goto(`chrome-extension://${id}/popup/popup.html`)
        await page.waitForSelector('#list .rl-row', { timeout: 20000 })
        renderWall.push(Date.now() - wallStart)
        const inPage = await page.evaluate(() => window.__rlFirstRow)
        renderTimes.push(typeof inPage === 'number' ? inPage : NaN)
        await page.close()
    }

    // Search over 1000 records from the loaded popup.
    const searchPage = await context.newPage()
    await searchPage.goto(`chrome-extension://${id}/popup/popup.html`)
    await searchPage.waitForSelector('#list .rl-row')
    const searchTimes = []
    for (let run = 0; run < REPEATS; run += 1) {
        const query = `token-${String(run * 7 + 1).padStart(4, '0')}`
        const started = Date.now()
        await searchPage.fill('#search', query)
        await searchPage.waitForFunction(() =>
            document.querySelectorAll('#list .rl-row').length === 1, null, { timeout: 5000 })
        searchTimes.push(Date.now() - started)
        await searchPage.fill('#search', '')
        await searchPage.waitForFunction(() =>
            document.querySelectorAll('#list .rl-row').length > 1, null, { timeout: 5000 })
    }

    // Search RPC alone, without the popup debounce and DOM work.
    const searchRpcTimes = []
    for (let run = 0; run < REPEATS; run += 1) {
        const measured = await searchPage.evaluate(async query => {
            const started = performance.now()
            const reply = await chrome.runtime.sendMessage({
                type: 'list:query',
                payload: { section: 'inbox', query, limit: 100 },
            })
            return { ms: performance.now() - started, ok: reply?.ok === true }
        }, `token-${String(run * 7 + 1).padStart(4, '0')}`)
        if (!measured.ok) throw new Error(`search RPC ${run} failed`)
        searchRpcTimes.push(measured.ms)
    }

    // Local save: one RPC round trip through the worker into IndexedDB.
    const saveTimes = []
    for (let run = 0; run < REPEATS; run += 1) {
        const measured = await searchPage.evaluate(async index => {
            const started = performance.now()
            const reply = await chrome.runtime.sendMessage({
                type: 'item:save-url',
                payload: { url: `https://performance.invalid/save/${index}`, title: `Save ${index}` },
            })
            return { ms: performance.now() - started, ok: reply?.ok === true }
        }, run)
        if (!measured.ok) throw new Error(`save measurement ${run} failed`)
        saveTimes.push(measured.ms)
    }

    await context.close()
    context = null

    // Cold start: a new browser process on the same 1000-record profile.
    const coldStarts = []
    for (let run = 0; run < 3; run += 1) {
        const started = Date.now()
        context = await launch()
        let coldWorker = context.serviceWorkers()[0]
        if (!coldWorker) coldWorker = await context.waitForEvent('serviceworker', { timeout: 30000 })
        const page = await context.newPage()
        await page.goto(`chrome-extension://${id}/popup/popup.html`)
        await page.waitForSelector('#list .rl-row', { timeout: 30000 })
        coldStarts.push(Date.now() - started)
        await context.close()
        context = null
        await new Promise(done => setTimeout(done, 500))
    }

    const report = {
        records: total,
        repeats: REPEATS,
        seedMs,
        popupFirstRenderMs: stats(renderTimes),
        popupFirstRenderWallMs: stats(renderWall),
        searchMs: stats(searchTimes),
        searchRpcMs: stats(searchRpcTimes),
        localSaveMs: stats(saveTimes),
        coldStartMs: stats(coldStarts),
        notes: {
            popupFirstRenderMs: 'performance.now() from navigation start to the first .rl-row in the DOM',
            popupFirstRenderWallMs: 'wall clock from newPage() to the first row, includes driver overhead',
            searchMs: 'fill() until the list shows the only match; includes the 90 ms popup debounce and driver overhead',
            searchRpcMs: 'list:query round trip inside the page, no debounce, no DOM',
            localSaveMs: 'chrome.runtime.sendMessage(item:save-url) round trip inside the page, no network',
            coldStartMs: 'new browser process on the same profile until the popup shows its first row',
        },
    }
    console.log(JSON.stringify(report, null, 2))
} catch (error) {
    console.error('perf failed:', error?.stack ?? error)
    process.exitCode = 1
} finally {
    try { await context?.close() } catch { /* already closed */ }
    rmSync(profileRoot, { recursive: true, force: true })
}
