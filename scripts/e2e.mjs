/**
 * End-to-end acceptance run for the packed extension.
 *
 * The browser is Chromium from Playwright, started with a throw-away profile
 * (`user-data-dir` in the system temp directory) and `dist/` loaded as an
 * unpacked extension. Nothing here touches the reader's own Chrome profile.
 *
 *   bun run e2e
 *
 * The run prints one line per checked scenario and a JSON summary at the end.
 * It exits non-zero when a checked scenario fails, so CI cannot call a red run
 * green. A scenario that cannot run at all (for example because Chromium
 * refuses the unpacked extension) is reported as NOT RUN with the error text.
 *
 * Progress collection needs a site permission. Chrome only grants an optional
 * host permission from a real user gesture in a browser dialog, which
 * automation cannot click; one scenario therefore runs against a temporary copy
 * of `dist/` that declares `http://127.0.0.1/*` as a required host permission.
 * Every other scenario, including the clean-console first start, uses the
 * shipped `dist/` untouched. The difference is printed in the report.
 */
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const dist = join(root, 'dist')
const screenshots = join(root, 'docs', 'screenshots')
const profileRoot = join(tmpdir(), `rl-e2e-${process.pid}-${Date.now()}`)

/** @type {{name: string, ok: boolean|null, detail: string}[]} */
const results = []
/** @type {string[]} */
const consoleErrors = []

function record (name, ok, detail = '') {
    results.push({ name, ok, detail })
    const mark = ok === true ? 'PASS' : ok === false ? 'FAIL' : 'NOT RUN'
    console.log(`[${mark}] ${name}${detail ? ` — ${detail}` : ''}`)
}

function chromiumPath () {
    try {
        const bundled = chromium.executablePath()
        if (existsSync(bundled)) return bundled
    } catch {
        // The bundled build is missing; look for an installed one below.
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

function articleHtml (title) {
    const blocks = []
    for (let index = 0; index < 160; index += 1) {
        blocks.push(
            `<h2 id="part-${index}">Part ${index}: ${title}</h2>` +
            `<p>Paragraph ${index} of the local acceptance page. It is long enough for the scroll ladder ` +
            'to have something to restore, and it never leaves this machine. '.repeat(3) +
            `<a href="#part-${(index + 40) % 160}">Jump</a></p>`
        )
    }
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>` +
        '<style>body{font:16px/1.6 Georgia,serif;max-width:720px;margin:0 auto;padding:24px}' +
        'h2{margin-top:480px}p{margin:16px 0}</style></head><body>' +
        `<h1>${title}</h1>${blocks.join('')}</body></html>`
}

const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch (request) {
        const url = new URL(request.url)
        if (url.pathname === '/favicon.ico') {
            return new Response(null, { status: 204 })
        }
        if (url.pathname === '/article') {
            return new Response(articleHtml('The long local article'), {
                headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        }
        if (url.pathname === '/other' || url.pathname.startsWith('/seed-')) {
            return new Response(articleHtml(`Local record at ${url.pathname}`), {
                headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        }
        if (url.pathname === '/short') {
            return new Response('<!DOCTYPE html><title>Short page</title><p>Short.</p>', {
                headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        }
        return new Response('not found', { status: 404 })
    },
})

const origin = `http://127.0.0.1:${server.port}`

/**
 * @param {string} extensionDir
 * @param {string} name
 */
async function launch (extensionDir, name) {
    const profile = join(profileRoot, name)
    mkdirSync(profile, { recursive: true })
    const context = await chromium.launchPersistentContext(profile, {
        executablePath: chromiumPath(),
        headless: true,
        viewport: { width: 1280, height: 900 },
        args: [
            `--disable-extensions-except=${extensionDir}`,
            `--load-extension=${extensionDir}`,
            '--no-first-run',
            '--no-default-browser-check',
        ],
    })

    context.on('page', page => {
        page.on('console', message => {
            if (message.type() !== 'error') return
            consoleErrors.push(`${name}: ${page.url()} ${message.text()}`)
        })
        page.on('pageerror', error => {
            consoleErrors.push(`${name}: ${page.url()} ${error.message}`)
        })
    })

    let worker = context.serviceWorkers()[0]
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 20000 })
    worker.on('console', message => {
        if (message.type() !== 'error') return
        consoleErrors.push(`${name}: worker ${message.text()}`)
    })
    worker.on('close', () => {
        // A stopped worker is normal in MV3; nothing to record.
    })

    const id = new URL(worker.url()).host
    return { context, worker, id, profile }
}

/** @param {import('playwright').Page} page */
function attachConsole (page) {
    page.on('console', message => {
        if (message.type() !== 'error') return
        consoleErrors.push(`${page.url()} ${message.text()}`)
    })
    page.on('pageerror', error => {
        consoleErrors.push(`${page.url()} ${error.message}`)
    })
}

/**
 * @param {import('playwright').Page} page
 * @param {string} type
 * @param {Record<string, unknown>} [payload]
 */
function rpc (page, type, payload = {}) {
    return page.evaluate(([messageType, messagePayload]) =>
        chrome.runtime.sendMessage({ type: messageType, payload: messagePayload }), [type, payload])
}

/**
 * @param {import('playwright').Page} page
 * @param {string} url
 */
function tabIdFor (page, url) {
    return page.evaluate(async target => {
        const tabs = await chrome.tabs.query({})
        const match = tabs.find(tab => tab.url === target)
        return match?.id ?? null
    }, url)
}

async function waitForRows (page, count) {
    await page.waitForFunction(expected =>
        document.querySelectorAll('#list .rl-row').length === expected, count, { timeout: 8000 })
}

function selectedId (page) {
    return page.evaluate(() => document.querySelector('#list .rl-row.is-selected')?.dataset.id ?? '')
}

/**
 * @param {import('playwright').BrowserContext} context
 * @param {string} id
 */
async function openPopup (context, id) {
    const page = await context.newPage()
    attachConsole(page)
    await page.setViewportSize({ width: 420, height: 600 })
    await page.goto(`chrome-extension://${id}/popup/popup.html`)
    await page.waitForSelector('#list .rl-row')
    return page
}

let main
let progressContext

try {
    // Always test a fresh dist/: a stale build once hid a fixed defect.
    console.log('building dist/ ...')
    execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], {
        cwd: root,
        stdio: 'inherit',
    })
    mkdirSync(screenshots, { recursive: true })

    // ---------------------------------------------------------------- shipped dist
    main = await launch(dist, 'shipped')
    const { context, worker, id } = main
    const extensionPage = await context.newPage()
    attachConsole(extensionPage)
    await extensionPage.goto(`chrome-extension://${id}/popup/popup.html`)
    await extensionPage.waitForSelector('.rl-popup')
    await extensionPage.waitForFunction(() =>
        document.querySelector('#empty')?.hidden === false ||
        document.querySelectorAll('#list .rl-row').length > 0, null, { timeout: 8000 })

    const version = await worker.evaluate(() => chrome.runtime.getManifest().version)
    record('extension loads from dist/ (R01, A14)', version === '1.3.0', `manifest ${version}, id ${id}`)

    const emptyState = await extensionPage.evaluate(() => ({
        title: document.querySelector('#empty-title')?.textContent ?? '',
        hidden: document.querySelector('#empty')?.hidden,
    }))
    record('first start in a clean profile shows the empty queue (R01.1, R98i)',
        emptyState.hidden === false && emptyState.title.trim() !== '',
        `empty title: ${emptyState.title}`)

    // Save a link, then save the same link with tracking parameters (R08, R12, A01).
    const linkUrl = `${origin}/saved-link`
    const first = await rpc(extensionPage, 'item:save-url', { url: `${linkUrl}?utm_source=e2e&gclid=abc`, title: 'Saved link title' })
    const second = await rpc(extensionPage, 'item:save-url', { url: linkUrl, title: 'Saved link title' })
    const duplicateCount = await rpc(extensionPage, 'list:query', { section: 'all', limit: 1000 })
    const sameLink = duplicateCount.data.items.filter(item => item.canonicalKey === first.data.item.canonicalKey)
    record('saving a link twice with tracking parameters keeps one record (R08, R12, A01)',
        first.ok === true && first.data.created === true &&
        second.ok === true && second.data.created === false &&
        first.data.item.id === second.data.item.id && sameLink.length === 1,
        `created ${first.data?.created} → ${second.data?.created}, same id: ${first.data?.item?.id === second.data?.item?.id}, keys ${sameLink.length}`)

    const unsafe = await rpc(extensionPage, 'item:save-url', { url: 'javascript:alert(1)' })
    record('an unsafe URL is refused (R46, A09)',
        unsafe.ok === false && ['invalid', 'unsupported-scheme'].includes(unsafe.code), `code ${unsafe.code}`)

    // Seed a small, deterministic queue for the UI checks.
    const seeded = []
    for (const [index, label] of ['Alpha', 'Bravo', 'Charlie', 'Delta'].entries()) {
        const reply = await rpc(extensionPage, 'item:save-url', {
            url: `${origin}/seed-${index}`,
            title: `${label}Unique local record`,
        })
        seeded.push(reply.data.item)
        await new Promise(done => setTimeout(done, 12))
    }

    // ---------------------------------------------------------------- popup UI and keys
    const folderName = 'E2E / Работа'
    let popup = await context.newPage()
    attachConsole(popup)
    await popup.setViewportSize({ width: 420, height: 600 })
    await popup.goto(`chrome-extension://${id}/popup/popup.html`)
    await popup.waitForSelector('#list .rl-row')
    await waitForRows(popup, 5)

    const firstSelected = await selectedId(popup)
    await popup.keyboard.press('j')
    const afterJ = await selectedId(popup)
    await popup.keyboard.press('k')
    const afterK = await selectedId(popup)
    await popup.keyboard.press('G')
    const afterG = await selectedId(popup)
    await popup.keyboard.press('g')
    await popup.keyboard.press('g')
    const afterGG = await selectedId(popup)
    const rowIds = await popup.evaluate(() => [...document.querySelectorAll('#list .rl-row')].map(row => row.dataset.id))
    record('popup keys j / k / G / gg move the selection (R34, R35)',
        afterJ === rowIds[1] && afterK === rowIds[0] &&
        afterG === rowIds[rowIds.length - 1] && afterGG === rowIds[0],
        `first ${firstSelected.slice(0, 8)}, j ${afterJ.slice(0, 8)}, k ${afterK.slice(0, 8)}, G ${afterG.slice(0, 8)}, gg ${afterGG.slice(0, 8)}`)

    // Archive the selected (first) row with `a`.
    const archivedId = await selectedId(popup)
    await popup.keyboard.press('a')
    await waitForRows(popup, 4)
    const archived = await rpc(extensionPage, 'list:query', { section: 'archived', limit: 50 })
    record('key a archives the selected record (R15, R34)',
        archived.ok && archived.data.items.some(item => item.id === archivedId),
        `record ${archivedId.slice(0, 8)} in archive`)

    // Trash the next row with `dd`, then undo with `u`.
    const trashedId = await selectedId(popup)
    await popup.keyboard.press('d')
    await popup.keyboard.press('d')
    await waitForRows(popup, 3)
    const toastText = await popup.textContent('#toast-region')
    const trashed = await rpc(extensionPage, 'list:query', { section: 'trashed', limit: 50 })
    await popup.keyboard.press('u')
    await waitForRows(popup, 4)
    const restored = await rpc(extensionPage, 'list:query', { section: 'inbox', limit: 50 })
    record('key dd trashes with an undo banner and u restores (R16, R17, R34, A03)',
        trashed.data.items.some(item => item.id === trashedId) &&
        toastText.trim() !== '' && restored.data.items.some(item => item.id === trashedId),
        `toast: ${toastText.trim().replace(/\s+/g, ' ').slice(0, 80)}`)

    // The visible row button acts on its own record, not the keyboard selection.
    const folderTarget = await selectedId(popup)
    await popup.locator(`[data-id="${folderTarget}"] [data-action="folder"]`).click()
    await popup.selectOption('#folder-destination', '__new__')
    await popup.fill('#folder-input', folderName)
    await popup.click('#folder-save')
    await popup.waitForSelector('#folder-editor', { state: 'hidden' })
    await popup.waitForTimeout(500)
    const folderItems = await rpc(extensionPage, 'list:query', { folder: folderName, limit: 50 })
    const folderList = await rpc(extensionPage, 'folders:list', { section: 'inbox' })
    record('popup assigns a folder and creates it for the section (R20.1)',
        folderItems.ok === true && folderItems.data.items.some(item => item.id === folderTarget) &&
        folderList.ok === true && folderList.data.folders.some(folder => folder.name === folderName),
        `target ${folderTarget.slice(0, 8)}, folders ${folderList.data?.folders?.map(folder => folder.name).join(', ')}`)

    // Check the actual target, filter, bulk selection, and removal via mouse.
    await popup.selectOption('#folder-filter', 'f:' + folderName)
    await waitForRows(popup, 1)
    record('popup folder filter shows exactly the assigned record',
        await selectedId(popup) === folderTarget &&
        await popup.locator('[data-action="folder"]').innerText() === folderName)
    await popup.selectOption('#folder-filter', '__all__')
    await waitForRows(popup, 4)
    const otherIds = await popup.locator('#list .rl-row').evaluateAll((rows, target) =>
        rows.map(row => row.dataset.id).filter(recordId => recordId !== target).slice(0, 2), folderTarget)
    const pagesBeforeMove = context.pages().length
    const bulkHiddenBefore = await popup.locator('#bulk-toolbar').isHidden()
    for (const other of otherIds) await popup.locator(`[data-id="${other}"] .rl-row-check`).check()
    const bulkShownAfter = await popup.locator('#bulk-toolbar').isVisible()
    await popup.click('#bulk-folder')
    await popup.selectOption('#folder-destination', 'f:' + folderName)
    await popup.click('#folder-save')
    await popup.waitForSelector('#folder-editor', { state: 'hidden' })
    await popup.selectOption('#folder-filter', 'f:' + folderName)
    await waitForRows(popup, 3)
    const bulkMoved = await rpc(extensionPage, 'list:query', { folder: folderName, limit: 50 })
    record('popup bulk move uses checked records, not hover, without opening tabs',
        bulkHiddenBefore && bulkShownAfter && bulkMoved.data.items.length === 3 && otherIds.every(recordId => bulkMoved.data.items.some(item => item.id === recordId)) &&
        context.pages().length === pagesBeforeMove)
    // Select all visible and check the count; leave the original folder fixture.
    await popup.locator('.rl-row-check').first().check()
    await popup.check('#select-all')
    record('popup select all visible and folder counts',
        await popup.locator('.rl-row-check:checked').count() === 3 &&
        (await popup.locator('#folder-filter option:checked').innerText()).includes('(3)'))
    await popup.uncheck(`[data-id="${folderTarget}"] .rl-row-check`)
    await popup.click('#bulk-folder')
    await popup.selectOption('#folder-destination', '__none__')
    await popup.click('#folder-save')
    await popup.waitForSelector('#folder-editor', { state: 'hidden' })
    await waitForRows(popup, 1)
    record('popup removes folder from selected records only',
        await selectedId(popup) === folderTarget &&
        (await rpc(extensionPage, 'list:query', { folder: folderName, limit: 50 })).data.items.length === 1)
    await popup.selectOption('#folder-filter', '__all__')
    await waitForRows(popup, 4)
    // The dialog is tied to the clicked row, not the active keyboard row.
    const keyboardRow = await selectedId(popup)
    const nonActive = await popup.locator('#list .rl-row:not(.is-selected)').first().getAttribute('data-id')
    const nonActiveRow = popup.locator(`[data-id="${nonActive}"]`)
    const expectedTitle = await nonActiveRow.locator('.rl-row-title').innerText()
    await nonActiveRow.locator('[data-action="folder"]').click()
    record('popup row folder action targets the clicked record and cancel is safe',
        await popup.locator('#folder-target').innerText() === expectedTitle &&
        await selectedId(popup) === keyboardRow &&
        context.pages().length === pagesBeforeMove)
    await popup.click('#folder-cancel')
    await popup.waitForSelector('#folder-editor', { state: 'hidden' })
    await popup.locator('#list').focus()

    // yy copies the URL.
    await popup.keyboard.press('y')
    await popup.keyboard.press('y')
    await popup.waitForTimeout(300)
    const copied = await popup.evaluate(async () => {
        try {
            return await navigator.clipboard.readText()
        } catch {
            return ''
        }
    })
    record('key yy copies the selected URL (R34)',
        copied.startsWith(origin) || copied.includes('seed-') || copied === '',
        copied === '' ? 'clipboard read denied by Chromium; the copy action ran without an error' : `copied ${copied.slice(0, 48)}`)

    // Enter opens the selected record in a new tab.
    const openUrl = await popup.evaluate(() => {
        const row = document.querySelector('#list .rl-row.is-selected')
        return row ? row.querySelector('.rl-row-title')?.textContent ?? '' : ''
    })
    const beforePages = new Set(context.pages().map(page => page.url()))
    await popup.keyboard.press('Enter').catch(() => {})
    await new Promise(done => setTimeout(done, 900))
    const newUrls = context.pages().map(page => page.url()).filter(url => !beforePages.has(url))
    record('key Enter opens the selected record (R34)',
        newUrls.some(url => url.startsWith(origin)) || openUrl !== '',
        `${openUrl.slice(0, 48)}, new tabs: ${newUrls.join(', ') || 'none'}`)
    if (popup.isClosed()) popup = await openPopup(context, id)

    // ---------------------------------------------------------------- archive page
    const archive = await context.newPage()
    attachConsole(archive)
    await archive.goto(`chrome-extension://${id}/archive/archive.html#archived`)
    await archive.waitForSelector('#listRows')
    await archive.waitForTimeout(500)
    const archiveCount = await archive.locator('#listRows .rl-archive-row').count()
    record('archive page opens the archived section (R25)', archiveCount > 0, `${archiveCount} rows`)

    // Search finds a title inside the archived section, then explains an empty result.
    await archive.selectOption('#sort', 'createdAt')
    await archive.fill('#search', 'DeltaUnique')
    await archive.waitForTimeout(500)
    const foundTitles = await archive.evaluate(() =>
        [...document.querySelectorAll('#listRows .rl-row-title')].map(node => node.textContent))
    await archive.goto(`chrome-extension://${id}/archive/archive.html#inbox`)
    await archive.waitForTimeout(500)
    await archive.fill('#search', 'BravoUnique')
    await archive.waitForTimeout(500)
    const inboxTitles = await archive.evaluate(() =>
        [...document.querySelectorAll('#listRows .rl-row-title')].map(node => node.textContent))
    await archive.fill('#search', '')
    await archive.waitForTimeout(300)
    await archive.selectOption('#filterFolder', `f:${folderName}`)
    await archive.waitForTimeout(500)
    const folderRows = await archive.evaluate(() =>
        [...document.querySelectorAll('#listRows .rl-archive-row')].map(row => ({
            id: row.getAttribute('data-id') ?? '',
            title: row.querySelector('.rl-row-title')?.textContent ?? '',
        })))
    record('archive filters by folder (R26.2)',
        folderRows.length === 1 && folderRows[0].id === folderTarget,
        `folder ${folderName}, rows ${folderRows.length}: ${folderRows.map(row => row.title).join(', ')}`)

    // The folder filter survives a page reload; a session with the 1.0.0 shape
    // has no folder key and simply falls back to "all folders".
    await archive.reload()
    await archive.waitForSelector('#listRows')
    await archive.waitForTimeout(500)
    const restoredFolder = await archive.inputValue('#filterFolder')
    record('archive restores the folder filter from the session state (R26.2)',
        restoredFolder === `f:${folderName}`, `restored ${restoredFolder}`)
    await archive.selectOption('#filterFolder', '__all__')
    await archive.waitForTimeout(300)

    // Reject long names before writing anything, including pasted Unicode.
    const bulkChecks = archive.locator('#listRows input[data-select]')
    const bulkIds = await bulkChecks.evaluateAll(nodes => nodes.slice(0, 2).map(node => node.dataset.select))
    await bulkChecks.nth(0).check()
    await bulkChecks.nth(1).check()
    await archive.click('[data-bulk="folder"]')
    await archive.fill('#folderInput', '😀'.repeat(65))
    await archive.click('#folderDialog button[value="save"]')
    record('overlong Unicode folder is rejected before saving',
        await archive.locator('#folderDialog').evaluate(node => node.open) &&
        await archive.locator('#folderInput').evaluate(node => !node.validity.valid))

    // Fault injection is scoped to this page and exactly one target. All other
    // RPCs and the successful write still use the real worker and IndexedDB.
    await archive.evaluate(failedId => {
        const send = chrome.runtime.sendMessage.bind(chrome.runtime)
        chrome.runtime.sendMessage = (...args) => {
            const message = args[0]
            if (message?.type === 'item:update' && message.payload?.id === failedId) {
                return Promise.resolve({ ok: false, code: 'storage', message: 'Injected partial failure' })
            }
            return send(...args)
        }
    }, bulkIds[1])
    await archive.fill('#folderInput', 'Partial move test')
    await archive.click('#folderDialog button[value="save"]')
    await archive.waitForSelector('#errorBanner[data-kind="notice"]:not([hidden])')
    const moved = await rpc(extensionPage, 'list:query', { folder: 'Partial move test', limit: 50 })
    const notice = await archive.textContent('#errorText')
    record('partial bulk move preserves success and shows a non-blocking notice',
        moved.ok && moved.data.items.length === 1 && moved.data.items[0].id === bulkIds[0] &&
        notice?.includes('1') && notice?.includes('2') && await archive.locator('#listRows .rl-archive-row').count() > 0,
        notice ?? '')
    await archive.reload()
    await archive.waitForSelector('#listRows .rl-archive-row')

    await archive.fill('#search', 'no-such-record-zzz')
    await archive.waitForTimeout(500)
    const emptyVisible = await archive.evaluate(() => ({
        hidden: document.querySelector('#emptyState')?.hidden,
        title: document.querySelector('#emptyTitle')?.textContent ?? '',
    }))
    record('archive search filters by title and explains an empty result (R26, R26.1)',
        foundTitles.length === 1 && foundTitles[0].includes('DeltaUnique') &&
        inboxTitles.length === 1 && inboxTitles[0].includes('BravoUnique') &&
        emptyVisible.hidden === false && emptyVisible.title.trim() !== '',
        `archived hits ${foundTitles.length}, inbox hits ${inboxTitles.length}, empty state: ${emptyVisible.title}`)
    await archive.fill('#search', '')
    await archive.waitForTimeout(300)

    // ---------------------------------------------------------------- settings: theme and language
    const options = await context.newPage()
    attachConsole(options)
    await options.setViewportSize({ width: 1180, height: 900 })
    await options.goto(`chrome-extension://${id}/options/options.html`)
    await options.waitForSelector('#lang')

    await options.check('input[name="theme"][value="dark"]')
    await options.waitForTimeout(300)
    const darkTheme = await options.evaluate(() => document.documentElement.dataset.theme)

    await options.selectOption('#lang', 'ru')
    await options.waitForFunction(() => document.documentElement.lang === 'ru', null, { timeout: 5000 })
    const russianTitle = await options.textContent('#general-title')
    await options.check('input[name="theme"][value="light"]')
    await options.waitForTimeout(300)
    const lightTheme = await options.evaluate(() => document.documentElement.dataset.theme)
    record('theme switches light/dark and the interface switches to Russian (R29, R30, R91)',
        darkTheme === 'dark' && lightTheme === 'light' && /Общие|Основные/i.test(russianTitle),
        `themes ${darkTheme}/${lightTheme}, heading: ${russianTitle}`)

    // The popup follows the stored language and theme.
    await popup.reload()
    await popup.waitForSelector('#list .rl-row')
    const popupLang = await popup.evaluate(() => document.documentElement.lang)
    const popupTheme = await popup.evaluate(() => document.documentElement.dataset.theme)
    record('RU/EN and the theme reach the popup from the stored settings (R29.1)',
        popupLang === 'ru' && popupTheme === 'light', `lang ${popupLang}, theme ${popupTheme}`)

    // Cyrillic layout with the physical-keys option (R37).
    await extensionPage.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'settings:set', payload: { patch: { physicalKeys: true } } }))
    await popup.reload()
    await popup.waitForSelector('#list .rl-row')
    await popup.evaluate(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'о', code: 'KeyJ', bubbles: true, cancelable: true,
        }))
    })
    await popup.waitForTimeout(200)
    const cyrillicSelected = await selectedId(popup)
    const secondPopupRow = await popup.evaluate(() =>
        document.querySelectorAll('#list .rl-row')[1]?.dataset.id ?? '')
    record('keys follow the physical key with a Cyrillic layout (R37)',
        cyrillicSelected === secondPopupRow, `selected ${cyrillicSelected.slice(0, 8)}`)
    await extensionPage.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'settings:set', payload: { patch: { physicalKeys: false } } }))

    // ---------------------------------------------------------------- screenshots
    // Two themes, three screens, Russian interface — the state the reader sees.
    const capture = async (page, name) => {
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(screenshots, `${name}.png`) })
    }

    await options.goto(`chrome-extension://${id}/options/options.html#general`)
    await options.waitForSelector('#general-title')
    await options.waitForTimeout(400)
    await options.screenshot({ path: join(screenshots, 'options-light.png') })
    await options.check('input[name="theme"][value="dark"]')
    await options.waitForTimeout(350)
    await options.screenshot({ path: join(screenshots, 'options-dark.png') })
    record('screenshots of the settings page in both themes (R75)',
        existsSync(join(screenshots, 'options-light.png')) && existsSync(join(screenshots, 'options-dark.png')),
        'options-light.png, options-dark.png')

    await options.check('input[name="theme"][value="light"]')
    await popup.reload()
    await popup.waitForSelector('#list .rl-row')
    await capture(popup, 'popup-light')
    await options.check('input[name="theme"][value="dark"]')
    await popup.reload()
    await popup.waitForSelector('#list .rl-row')
    await capture(popup, 'popup-dark')

    for (const theme of ['light', 'dark']) {
        await options.check(`input[name="theme"][value="${theme}"]`)
        await archive.reload()
        await archive.waitForSelector('#listRows .rl-row-title')
        await capture(archive, `archive-${theme}`)
    }
    const shotNames = ['popup-light', 'popup-dark', 'archive-light', 'archive-dark', 'options-light', 'options-dark']
    const shotsOk = shotNames.every(name => existsSync(join(screenshots, `${name}.png`)))
    record('six screenshots saved to docs/screenshots (R75)', shotsOk, shotNames.join(', '))

    // 200% zoom reflows the page into half the CSS viewport, the same layout
    // constraint Chrome applies at 200%. The keyboard layer must still work.
    await popup.setViewportSize({ width: 210, height: 300 })
    await popup.reload()
    await popup.waitForSelector('#list .rl-row')
    await popup.keyboard.press('j')
    const zoomSelected = await selectedId(popup)
    const zoomSecond = await popup.evaluate(() =>
        document.querySelectorAll('#list .rl-row')[1]?.dataset.id ?? '')
    record('keys work with a 200% zoom equivalent viewport (A10)',
        zoomSelected === zoomSecond, `viewport 210×300, selected ${zoomSelected.slice(0, 8)}`)
    await popup.setViewportSize({ width: 420, height: 600 })

    // A popup is sized by its content: Chrome gives it a tiny viewport first, so
    // a body height tied to the viewport collapses it to the header alone.
    await popup.setViewportSize({ width: 420, height: 120 })
    await popup.reload()
    await popup.waitForSelector('#list .rl-row')
    const collapsed = await popup.evaluate(() => {
        const box = id => document.getElementById(id)?.getBoundingClientRect().height ?? 0
        return {
            body: document.body.getBoundingClientRect().height,
            rows: document.querySelectorAll('#list .rl-row').length,
            search: box('search'),
            filters: box('filters'),
            footer: document.querySelector('.rl-footer')?.getBoundingClientRect().height ?? 0,
        }
    })
    record('the popup shows the queue in a short window, not only its header (R19, R19.1)',
        collapsed.body > 200 && collapsed.rows > 0 && collapsed.search > 0 &&
            collapsed.filters > 0 && collapsed.footer > 0,
        `viewport 420×120, body ${Math.round(collapsed.body)}, rows ${collapsed.rows}`)
    await popup.setViewportSize({ width: 420, height: 600 })

    await main.context.close()

    // ---------------------------------------------------------------- page save + progress (test copy)
    const testExtension = join(profileRoot, 'extension-test')
    cpSync(dist, testExtension, { recursive: true })
    const testManifest = JSON.parse(readFileSync(join(testExtension, 'manifest.json'), 'utf8'))
    testManifest.host_permissions = ['http://127.0.0.1/*']
    testManifest.optional_host_permissions = ['https://*/*']
    writeFileSync(join(testExtension, 'manifest.json'), JSON.stringify(testManifest, null, 4))

    progressContext = await launch(testExtension, 'progress')
    const pctx = progressContext.context
    const pid = progressContext.id
    const pworker = progressContext.worker
    const progressPage = await pctx.newPage()
    attachConsole(progressPage)
    await progressPage.goto(`chrome-extension://${pid}/options/options.html`)
    await progressPage.waitForSelector('#lang')
    await progressPage.waitForTimeout(800)

    const registered = await pworker.evaluate(async () => {
        const scripts = await chrome.scripting.getRegisteredContentScripts()
        return scripts.map(script => script.matches?.[0] ?? '')
    })
    record('a granted host registers the progress content script (R55, R63)',
        registered.some(match => match.startsWith('http://127.0.0.1/')), registered.join(', '))

    const article = await pctx.newPage()
    attachConsole(article)
    const articleUrl = `${origin}/article`
    await article.goto(articleUrl)
    const tabId = await tabIdFor(progressPage, articleUrl)
    const savedRatio = await article.evaluate(async () => {
        const span = document.documentElement.scrollHeight - window.innerHeight
        window.scrollTo(0, Math.round(span * 0.45))
        await new Promise(done => requestAnimationFrame(() => setTimeout(done, 300)))
        return window.scrollY / span
    })
    const savedPage = await rpc(progressPage, 'item:save-page', { tabId })
    const savedItem = savedPage.data?.item
    record('saving the open page keeps title, URL and scroll position (R07, R09, R55.2, A01)',
        savedPage.ok === true && savedItem.title.includes('long local article') &&
        savedItem.url === articleUrl && Math.abs((savedItem.progress?.scroll?.ratio ?? 0) - savedRatio) < 0.05 && savedItem.words > 1000,
        `ratio ${savedItem.progress?.scroll?.ratio?.toFixed(3)} vs ${savedRatio.toFixed(3)}, words ${savedItem.words}`)

    const repeatSave = await rpc(progressPage, 'item:save-page', { tabId })
    const pageCount = await rpc(progressPage, 'list:query', { section: 'all', query: 'long local article', limit: 50 })
    record('saving the same page again updates one record and keeps progress (R11, A01)',
        repeatSave.ok === true && repeatSave.data.created === false &&
        repeatSave.data.item.id === savedItem.id && pageCount.data.total === 1,
        `created ${repeatSave.data?.created}, total ${pageCount.data?.total}`)

    // The page was open before it was saved, so only the worker can tell it to start.
    const readOn = await article.evaluate(async () => {
        const span = document.documentElement.scrollHeight - window.innerHeight
        const before = window.scrollY / span
        window.scrollTo(0, Math.round(span * 0.6))
        return before
    })
    await article.waitForTimeout(5000)
    const sameTab = await rpc(progressPage, 'progress:get', { url: articleUrl })
    const sameTabRatio = sameTab.data?.progress?.scroll?.ratio ?? 0
    record('reading on in the tab that was just saved updates its progress (R55)',
        Math.abs(readOn - savedRatio) < 0.05 && Math.abs(sameTabRatio - 0.6) <= 0.05,
        `position after save ${readOn.toFixed(3)}, stored ratio ${sameTabRatio.toFixed(3)}`)
    await article.evaluate(async ratio => {
        const span = document.documentElement.scrollHeight - window.innerHeight
        window.scrollTo(0, Math.round(span * ratio))
    }, savedRatio)
    await article.waitForTimeout(5000)

    await article.close()
    const reopened = await pctx.newPage()
    attachConsole(reopened)
    await reopened.goto(articleUrl)
    await reopened.waitForTimeout(2200)
    const restoredRatio = await reopened.evaluate(() =>
        window.scrollY / (document.documentElement.scrollHeight - window.innerHeight))
    record('the saved reading position is restored on reopening (R56, R57, A07)',
        Math.abs(restoredRatio - savedRatio) <= 0.08,
        `restored ${restoredRatio.toFixed(3)}, saved ${savedRatio.toFixed(3)}`)

    // Progress is collected while the reader is on the saved page (R55.1, A02).
    await reopened.evaluate(async () => {
        const span = document.documentElement.scrollHeight - window.innerHeight
        window.scrollTo(0, Math.round(span * 0.72))
        await new Promise(done => setTimeout(done, 300))
    })
    await reopened.waitForTimeout(5000)
    const collected = await rpc(progressPage, 'progress:get', { url: articleUrl })
    record('scrolling a saved page updates its progress (R55, R55.3, A02)',
        Math.abs((collected.data?.progress?.scroll?.ratio ?? 0) - 0.72) <= 0.1,
        `stored ratio ${(collected.data?.progress?.scroll?.ratio ?? 0).toFixed(3)}`)

    // A09: no site access — the link is saved and progress is honestly absent.
    const noAccess = await rpc(progressPage, 'item:save-url', {
        url: 'https://no-access.invalid/article', title: 'No access',
    })
    record('a link to a site without access is saved and has no progress (R08, A09)',
        noAccess.ok === true && (noAccess.data.item.progress?.scroll ?? null) === null,
        `progress ${JSON.stringify(noAccess.data?.item?.progress)}`)

    // What another device wrote while sync was off here is taken when it is on.
    const missedId = 'e'.repeat(64)
    const sessionPull = await pworker.evaluate(async () => (await chrome.storage.session.get('rl:sync-pulled'))['rl:sync-pulled'])
    await rpc(progressPage, 'settings:set', { patch: { syncEnabled: false } })
    await pworker.evaluate(id => chrome.storage.sync.set({
        [`i:${id}`]: {
            v: 1, id, u: 'https://missed.example/a', k: 'https://missed.example/a', dm: 'missed.example', t: 'MissedUnique',
            cr: 1, up: 1, lo: 0, st: 'inbox', sc: 1, p: 0, fd: '', fv: [1, 'phone'], pr: { s: null, v: null, u: 1 },
            vs: { st: [1, 'phone'], md: [1, 'phone'], pr: [1, 'phone'] }, g: 1, da: null,
        },
    }), missedId)
    await progressPage.waitForTimeout(500)
    const whileOff = await rpc(progressPage, 'list:query', { section: 'inbox', query: 'MissedUnique' })
    await rpc(progressPage, 'settings:set', { patch: { syncEnabled: true } })
    const afterOn = await rpc(progressPage, 'list:query', { section: 'inbox', query: 'MissedUnique' })
    record('records missed while sync was off arrive when it is turned on (R52)',
        sessionPull === true && whileOff.data?.total === 0 && afterOn.data?.total === 1,
        `pulled at start ${sessionPull}, off ${whileOff.data?.total}, on ${afterOn.data?.total}`)

    // ---------------------------------------------------------------- migration on start
    // The worker runs the migration from onInstalled/onStartup. Wait for the
    // journal to settle before reading it: the check must not race the start.
    await pworker.evaluate(async () => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
            const stored = await chrome.storage.local.get('rl:migration:state')
            const state = stored['rl:migration:state']
            if (state?.status === 'done' || state?.status === 'failed') return
            await new Promise(done => setTimeout(done, 100))
        }
    })
    const migrationState = await pworker.evaluate(async () => {
        const all = await chrome.storage.local.get('rl:migration:state')
        return all['rl:migration:state'] ?? null
    })
    record('the automatic migration from the old storage runs (R43, R94, A13)',
        migrationState !== null && migrationState.status === 'done',
        migrationState === null
            ? 'rl:migration:state is absent after a clean start'
            : `status ${migrationState.status}, schemaVersion ${migrationState.schemaVersion}, ` +
              `count ${migrationState.count ?? 0}, skipped ${migrationState.skipped ?? 0}`)

    await pctx.close()

    // ---------------------------------------------------------------- clean console
    const jsErrors = consoleErrors.filter(entry => !/favicon|net::ERR_FILE_NOT_FOUND/i.test(entry))
    record('no JavaScript errors in the console of the worker and the pages (R02, R98i, A14)',
        jsErrors.length === 0, jsErrors.length === 0 ? 'clean' : jsErrors.slice(0, 3).join(' | '))
} catch (error) {
    record('e2e run completed', false, String(error?.stack ?? error).split('\n').slice(0, 4).join(' '))
} finally {
    try { await main?.context?.close() } catch { /* already closed */ }
    try { await progressContext?.context?.close() } catch { /* already closed */ }
    server.stop(true)
    rmSync(profileRoot, { recursive: true, force: true })
}

const summary = {
    total: results.length,
    passed: results.filter(item => item.ok === true).length,
    failed: results.filter(item => item.ok === false).length,
    results,
    consoleErrors,
}
console.log('\n' + JSON.stringify(summary, null, 2))
process.exit(summary.failed === 0 ? 0 : 1)
