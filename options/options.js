// @ts-check

/**
 * The settings page. It owns only the markup and the wiring: every stored
 * value comes from `settings:get`, every write goes through `settings:set` to
 * the service worker, and site access is asked for from the page itself
 * because Chrome needs a user gesture for it.
 *
 * Theme, language and density are applied before the write is confirmed; if
 * the write fails the control is put back to the confirmed value and the
 * reason is announced.
 */

import { applyDensity, applyTheme, watchTheme } from '../modules/ui/theme.js'
import { applyI18n, initI18n, t } from '../modules/ui/i18n.js'
import { el } from '../modules/ui/dom.js'
import { DEFAULTS, onSettingsChanged } from '../modules/storage/settings.js'
import { MAX_IMPORT_BYTES } from '../modules/domain/importer.js'
import {
    controlState,
    errorKeyFor,
    formatBytes,
    formatLastSync,
    hostsFromOrigins,
    normalizeHost,
    originPatternsFor,
    syncStatusKey,
    validateSetting,
} from './optionsModel.js'

/** @typedef {ReturnType<typeof controlState>} PageSettings */
/** @typedef {{ok: true, data?: any}|{ok: false, code: string, message?: string}} Reply */

/** Characters per message; the worker refuses a message above 1 MiB. */
const UPLOAD_CHUNK = 300000

/** @type {PageSettings|null} */
let settings = null
/** @type {PageSettings|null} */
let confirmed = null
/** @type {(() => void)|null} */
let stopThemeWatch = null
/** @type {number} */
let saveSequence = 0
/** @type {number} */
let writesInFlight = 0
/** @type {number|undefined} */
let statusTimer

/** @type {string[]} */
let siteHosts = []
/** @type {any} */
let syncData = null
/** @type {{items: any[], total: number}} */
let localOnlyData = { items: [], total: 0 }

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
function byId (id) {
    const node = document.getElementById(id)
    if (!node) throw new Error(`Missing element #${id}`)
    return node
}

const saveStatus = /** @type {HTMLElement} */ (byId('saveStatus'))
const sidebarNav = byId('sidebarNav')
const siteForm = /** @type {HTMLFormElement} */ (byId('siteForm'))
const siteInput = /** @type {HTMLInputElement} */ (byId('siteHost'))
const siteList = byId('siteList')
const sitesStatus = byId('sitesStatus')
const sitesEmpty = byId('sitesEmpty')
const syncBadge = byId('syncBadge')
const storageUsed = byId('storageUsed')
const syncPending = byId('syncPending')
const syncLast = byId('syncLast')
const localOnlyList = byId('localOnlyList')
const localOnlyEmpty = byId('localOnlyEmpty')
const versionText = byId('appVersion')
const licenseText = byId('licenseText')
const dataStatus = byId('dataStatus')
const importFile = /** @type {HTMLInputElement} */ (byId('importFile'))
const importButton = /** @type {HTMLButtonElement} */ (byId('importButton'))
const bookmarksFile = /** @type {HTMLInputElement} */ (byId('bookmarksFile'))
const bookmarksButton = /** @type {HTMLButtonElement} */ (byId('bookmarksButton'))
const exportJsonButton = /** @type {HTMLButtonElement} */ (byId('exportJson'))
const exportHtmlButton = /** @type {HTMLButtonElement} */ (byId('exportHtml'))
const exportCsvButton = /** @type {HTMLButtonElement} */ (byId('exportCsv'))
const exportLocalButton = /** @type {HTMLButtonElement} */ (byId('exportLocal'))
const saveWindowButton = /** @type {HTMLButtonElement} */ (byId('saveWindow'))
const backupDownload = /** @type {HTMLButtonElement} */ (byId('backupDownload'))
const importDialog = /** @type {HTMLDialogElement} */ (byId('importDialog'))
const importReport = byId('importReport')
const importReplaceHint = byId('importReplaceHint')
const importReplaceSync = byId('importReplaceSync')
const importError = byId('importError')
const importApply = /** @type {HTMLButtonElement} */ (byId('importApply'))
const importCancel = /** @type {HTMLButtonElement} */ (byId('importCancel'))
const confirmDialog = /** @type {HTMLDialogElement} */ (byId('confirmDialog'))
const confirmTitle = byId('confirmTitle')
const confirmMessage = byId('confirmMessage')
const confirmOk = /** @type {HTMLButtonElement} */ (byId('confirmOk'))
const confirmCancel = /** @type {HTMLButtonElement} */ (byId('confirmCancel'))

/** @type {{text: string, uploadId: string|null, mode: 'merge'|'replace'}|null} */
let pendingImport = null
/** @type {(() => void)|null} */
let confirmAction = null

/**
 * One request to the worker. A dead worker or a lost port answers as a
 * failure, so the page never waits forever.
 * @param {string} type
 * @param {object} [payload]
 * @returns {Promise<Reply>}
 */
async function rpc (type, payload) {
    try {
        const answer = await chrome.runtime.sendMessage({ type, payload })
        if (answer && typeof answer === 'object') return /** @type {Reply} */ (answer)
    } catch (error) {
        return { ok: false, code: 'internal', message: /** @type {any} */ (error)?.message || '' }
    }
    return { ok: false, code: 'internal', message: '' }
}

/**
 * Show a short explanation in the live region and hide it later.
 * @param {string} text
 */
function showStatus (text) {
    saveStatus.textContent = text
    saveStatus.classList.add('is-visible')
    clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
        saveStatus.textContent = ''
        saveStatus.classList.remove('is-visible')
    }, 8000)
}

/**
 * @param {string} field
 * @param {unknown} value
 */
async function saveSetting (field, value) {
    const checked = validateSetting(field, value)
    if (!checked.ok) {
        showStatus(t('error_generic'))
        renderControls()
        return
    }

    const token = ++saveSequence
    writesInFlight += 1

    const optimistic = controlState({ ...(settings ?? {}), [field]: checked.value })
    await applySettings(optimistic)

    const answer = await rpc('settings:set', { patch: { [field]: checked.value } })
    writesInFlight -= 1

    // A newer change owns the controls now; its answer will settle them.
    if (token !== saveSequence) return

    if (answer.ok && answer.data?.settings) {
        confirmed = controlState(answer.data.settings)
        await applySettings(confirmed)
        return
    }

    showStatus(t(errorKeyFor(answer.ok === false ? answer.code : 'internal')))
    if (confirmed) await applySettings(confirmed)
    else renderControls()
}

/**
 * Apply a settings object to the document and the controls.
 * @param {PageSettings} next
 * @param {{forceLanguage?: boolean}} [options]
 */
async function applySettings (next, { forceLanguage = false } = {}) {
    const previousLang = settings?.lang
    settings = next

    applyTheme(settings.theme)
    if (stopThemeWatch) stopThemeWatch()
    stopThemeWatch = watchTheme(settings.theme)
    applyDensity(settings.density, document.documentElement)
    renderControls()

    if (forceLanguage || previousLang === undefined || previousLang !== settings.lang) {
        await applyLanguage(settings.lang)
    }
}

/**
 * Load the dictionaries for the chosen language and refresh every text that
 * `applyI18n` cannot reach.
 * @param {string} preference
 */
async function applyLanguage (preference) {
    await initI18n({ lang: preference })
    applyI18n(document)
    document.title = t('options_title')
    sidebarNav.setAttribute('aria-label', t('common_settings'))

    renderSites(siteHosts)
    if (syncData) renderSync(syncData)
    renderLocalOnly(localOnlyData)
    await loadAbout()
}

/** Put every stored value into its control. */
function renderControls () {
    if (!settings) return
    const state = settings

    for (const node of document.querySelectorAll('[data-setting]')) {
        const control = /** @type {HTMLInputElement|HTMLSelectElement} */ (node)
        const field = /** @type {keyof PageSettings} */ (control.dataset.setting)
        const value = state[field]

        if (control.tagName === 'INPUT' && control.type === 'checkbox') {
            control.checked = Boolean(value)
        } else if (control.tagName === 'INPUT' && control.type === 'radio') {
            control.checked = control.value === String(value)
        } else {
            const text = String(value)
            // A value from an imported file may not be one of the offered
            // choices; add it rather than show an empty select.
            if (control.tagName === 'SELECT') {
                const select = /** @type {HTMLSelectElement} */ (control)
                if (![...select.options].some(option => option.value === text)) {
                    select.append(el('option', { attrs: { value: text }, text }))
                }
            }
            control.value = text
        }
    }

    for (const node of document.querySelectorAll('[data-depends-on]')) {
        const control = /** @type {HTMLInputElement|HTMLSelectElement} */ (node)
        const dependency = control.dataset.dependsOn || ''
        const source = /** @type {HTMLInputElement|null} */ (
            document.querySelector(`[data-setting="${dependency}"]`)
        )
        control.disabled = !source?.checked
    }
}

/** @param {Event} event */
function onControlChange (event) {
    const target = /** @type {HTMLElement} */ (event.target)
    const field = target?.dataset?.setting
    if (!field) return

    const control = /** @type {HTMLInputElement|HTMLSelectElement} */ (target)
    let value
    if (control.tagName === 'INPUT' && control.type === 'checkbox') value = control.checked
    else if (field === 'trashDays' || field === 'autoArchiveThreshold') value = Number(control.value)
    else value = control.value

    if (field === 'autoBackup' && value === true) {
        void enableBackup()
        return
    }
    void saveSetting(field, value)
}

/** `permissions.request` must be the first await, or the click no longer counts. */
async function enableBackup () {
    let granted = false
    try {
        granted = await chrome.permissions.request({ permissions: ['downloads'] })
    } catch {
        granted = false
    }
    if (granted) await saveSetting('autoBackup', true)
    else {
        showStatus(t('options_sites_permission_denied'))
        renderControls()
    }
}

/**
 * Domains Chrome has actually granted. The worker answers `permissions:status`;
 * if it does not, the page asks Chrome directly — the list must not go blank.
 * @returns {Promise<string[]>}
 */
async function grantedHosts () {
    const answer = await rpc('permissions:status')
    if (answer.ok && Array.isArray(answer.data?.granted)) return hostsFromOrigins(answer.data.granted)

    try {
        if (chrome.permissions?.getAll) {
            const all = await chrome.permissions.getAll()
            return hostsFromOrigins(all?.origins)
        }
    } catch {
        // Without the API the list is simply empty.
    }
    return []
}

async function loadSites () {
    siteHosts = await grantedHosts()
    renderSites(siteHosts)
}

/**
 * @param {string[]} hosts
 */
function renderSites (hosts) {
    siteList.replaceChildren()
    sitesEmpty.hidden = hosts.length > 0

    for (const host of hosts) {
        const remove = el('button', {
            class: 'secondary-button small-button',
            text: t('options_sites_remove'),
            type: 'button',
            attrs: { 'aria-label': `${t('options_sites_remove')}: ${host}` },
            on: { click: () => void removeHost(host) },
        })

        siteList.append(el('li', { class: 'plain-list-item' }, [
            el('span', { class: 'site-host', text: host }),
            remove,
        ]))
    }
}

/**
 * Ask Chrome for the host. This runs straight from the submit gesture; awaiting
 * anything before `permissions.request` would lose the gesture.
 */
async function addHost () {
    const host = normalizeHost(siteInput.value)
    if (!host) {
        showSitesStatus(t('options_sites_invalid'))
        return
    }

    let granted = false
    try {
        if (chrome.permissions?.request) {
            granted = await chrome.permissions.request({ origins: originPatternsFor(host) })
        }
    } catch {
        granted = false
    }

    if (!granted) {
        showSitesStatus(t('options_sites_permission_denied'))
        return
    }

    siteInput.value = ''
    showSitesStatus('')
    await saveSetting('allowedHosts', [...new Set([...(settings?.allowedHosts ?? []), host])])
    await loadSites()
}

/**
 * @param {string} host
 */
async function removeHost (host) {
    try {
        if (chrome.permissions?.remove) {
            await chrome.permissions.remove({ origins: originPatternsFor(host) })
        }
    } catch {
        // A permission that was already gone needs no second removal.
    }

    const left = (settings?.allowedHosts ?? []).filter(allowed => allowed !== host)
    await saveSetting('allowedHosts', left)
    await loadSites()
}

/** @param {string} text */
function showSitesStatus (text) {
    sitesStatus.textContent = text
}

async function loadStorage () {
    const [sync, list] = await Promise.all([
        rpc('sync:status'),
        rpc('list:query', { section: 'all', source: 'local', limit: 100 }),
    ])

    syncData = sync.ok ? (sync.data ?? null) : null
    renderSync(syncData)

    localOnlyData = list.ok && list.data
        ? { items: list.data.items ?? [], total: list.data.total ?? 0 }
        : { items: [], total: 0 }
    renderLocalOnly(localOnlyData)
}

/**
 * @param {any} data
 */
function renderSync (data) {
    if (!data) {
        syncBadge.textContent = '—'
        syncBadge.dataset.state = 'error'
        storageUsed.textContent = ''
        syncPending.textContent = ''
        syncLast.textContent = t('error_sync')
        return
    }

    const state = syncStatusKey(data.state)
    syncBadge.textContent = t(state)
    syncBadge.dataset.state = String(data.state ?? 'local')
    storageUsed.textContent = t('options_storage_used', { size: formatBytes(data.bytesInUse) })
    syncPending.textContent = Number(data.pending) > 0 ? `${t('status_pending')}: ${data.pending}` : ''

    const when = formatLastSync(data.lastAt, document.documentElement.lang)
    syncLast.textContent = when ? t('sync_last_at', { when }) : t('sync_never')
}

/**
 * @param {{items: any[], total: number}} data
 */
function renderLocalOnly (data) {
    localOnlyList.replaceChildren()
    localOnlyEmpty.hidden = data.items.length > 0

    for (const item of data.items) {
        localOnlyList.append(el('li', { class: 'plain-list-item' }, [
            el('span', { class: 'record-title', text: item.title || item.url || item.id }),
            el('span', { class: 'record-domain', text: item.domain || '' }),
        ]))
    }
}

function loadAbout () {
    try {
        versionText.textContent = chrome.runtime.getManifest().version
    } catch {
        versionText.textContent = '—'
    }
    return loadLicense()
}

/** The full licence text is not localized; its first line names the licence. */
async function loadLicense () {
    const fallback = t('options_about_license_text')
    try {
        const response = await fetch(chrome.runtime.getURL('LICENSE'))
        if (response.ok) {
            const body = await response.text()
            const line = body.split(/\r?\n/).map(text => text.trim()).find(Boolean)
            if (line) {
                licenseText.textContent = line
                return
            }
        }
    } catch {
        // The licence file is not shipped in every build; the dictionary covers it.
    }
    licenseText.textContent = fallback
}

/**
 * A change made by another page: adopt it unless a write of this page is still
 * in flight, whose answer will settle the controls.
 * @param {any} next
 */
function onExternalChange (next) {
    confirmed = controlState(next)
    if (writesInFlight > 0) return
    void applySettings(confirmed)
}

/** @param {any} message */
function onRuntimeMessage (message) {
    if (message?.type !== 'items:changed') return
    void loadStorage()
}

/**
 * @param {string} text
 */
function setDataStatus (text) {
    dataStatus.textContent = text
}

/**
 * Offer a file to the user without the `downloads` permission.
 * @param {string} text
 * @param {string} filename
 * @param {string} type
 */
function downloadText (text, filename, type) {
    const blob = new Blob([text], { type })
    const url = URL.createObjectURL(blob)
    const link = el('a', { href: url, attrs: { download: filename } })
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 15000)
}

/**
 * @param {unknown} reply
 * @param {string} [fallback]
 */
function reportFailure (reply, fallback = '') {
    const code = reply && typeof reply === 'object' && 'code' in reply ? String(reply.code) : ''
    const message = reply && typeof reply === 'object' && 'message' in reply ? String(reply.message) : ''
    if (code === 'unknown-type' || code === 'forbidden-sender') {
        setDataStatus(t('options_data_unavailable'))
        return
    }
    setDataStatus(message || fallback || t('error_generic'))
}

/**
 * @param {string} text
 * @param {string} filename
 */
function downloadJson (text, filename) {
    downloadText(text, filename, 'application/json')
}

async function exportWith (type, payload = {}, fallback = '') {
    const answer = await rpc(type, payload)
    if (!answer.ok) {
        reportFailure(answer, fallback)
        return
    }
    const data = answer.data ?? {}
    downloadText(
        String(data.json ?? data.text ?? ''),
        String(data.filename ?? 'read-later.txt'),
        type === 'export:json' ? 'application/json'
            : type === 'export:csv' ? 'text/csv'
                : 'text/html'
    )
    setDataStatus('')
}

/**
 * @param {File} file
 * @returns {Promise<string|null>}
 */
async function readPickedFile (file) {
    if (file.size > MAX_IMPORT_BYTES) {
        setDataStatus(t('error_import_too_large'))
        return null
    }
    try {
        return await file.text()
    } catch {
        setDataStatus(t('error_import_invalid'))
        return null
    }
}

/**
 * A file longer than one message is uploaded in pieces; the worker joins them.
 * @param {string} text
 * @returns {Promise<string|null>}
 */
async function uploadImport (text) {
    const uploadId = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^\w-]/g, '')
    const size = UPLOAD_CHUNK
    for (let offset = 0; offset < text.length; offset += size) {
        const chunk = text.slice(offset, offset + size)
        const answer = await rpc('import:upload', { uploadId, chunk })
        if (!answer.ok) {
            reportFailure(answer, t('error_import_invalid'))
            return null
        }
    }
    return uploadId
}

/**
 * @param {{text: string, uploadId: string|null, mode: 'merge'|'replace'}} source
 * @param {'merge'|'replace'} mode
 */
async function previewImport (source, mode) {
    const payload = source.uploadId ? { uploadId: source.uploadId, mode } : { text: source.text, mode }
    const answer = await rpc('import:preview', payload)
    if (!answer.ok) {
        reportFailure(answer, t('error_import_invalid'))
        importError.textContent = dataStatus.textContent || t('error_import_invalid')
        importError.hidden = false
        importReport.textContent = ''
        return false
    }

    const report = answer.data?.report ?? {}
    importError.hidden = true
    importReport.textContent = t('options_data_import_report', {
        accepted: report.accepted ?? 0,
        skipped: report.skipped ?? 0,
        duplicates: report.duplicates ?? 0,
        errors: report.errors ?? 0,
    })
    importReplaceHint.hidden = mode !== 'replace'
    importReplaceSync.hidden = mode !== 'replace'
    setDataStatus('')
    return true
}

/**
 * @returns {'merge'|'replace'}
 */
function chosenMode () {
    const checked = importDialog.querySelector('input[name="importMode"]:checked')
    return checked && /** @type {HTMLInputElement} */ (checked).value === 'replace' ? 'replace' : 'merge'
}

async function openImportPreview () {
    const file = importFile.files && importFile.files[0]
    if (!file) return

    const text = await readPickedFile(file)
    importFile.value = ''
    if (text === null) return

    const uploadId = text.length > UPLOAD_CHUNK ? await uploadImport(text) : null
    if (text.length > UPLOAD_CHUNK && uploadId === null) return

    pendingImport = { text, uploadId, mode: 'merge' }
    importDialog.showModal()
    await previewImport(pendingImport, 'merge')
}

async function applyPendingImport () {
    if (!pendingImport) return

    const mode = chosenMode()
    pendingImport.mode = mode
    importApply.disabled = true

    if (mode === 'replace') {
        // The backup is downloaded before anything is replaced; the dialog says
        // that this also drops the sync copies of the removed records.
        const backup = await rpc('export:json')
        if (backup.ok) {
            downloadJson(String(backup.data?.json ?? ''), String(backup.data?.filename ?? 'read-later-backup.json'))
        } else {
            reportFailure(backup, t('error_import_invalid'))
            importApply.disabled = false
            return
        }
    }

    const answer = await rpc('import:apply', {
        ...(pendingImport.uploadId ? { uploadId: pendingImport.uploadId } : { text: pendingImport.text }),
        mode,
        confirm: mode === 'replace',
    })
    importApply.disabled = false

    if (!answer.ok) {
        reportFailure(answer, t('error_import_invalid'))
        importError.textContent = dataStatus.textContent || t('error_import_invalid')
        importError.hidden = false
        return
    }

    const report = answer.data?.report ?? {}
    pendingImport = null
    importDialog.close()
    setDataStatus(t('options_data_import_report', {
        accepted: report.accepted ?? 0,
        skipped: report.skipped ?? 0,
        duplicates: report.duplicates ?? 0,
        errors: report.errors ?? 0,
    }))
    await loadStorage()
}

async function importBookmarksFile () {
    const file = bookmarksFile.files && bookmarksFile.files[0]
    if (!file) return

    const text = await readPickedFile(file)
    bookmarksFile.value = ''
    if (text === null) return

    const uploadId = text.length > UPLOAD_CHUNK ? await uploadImport(text) : null
    if (text.length > UPLOAD_CHUNK && uploadId === null) return

    const answer = await rpc('bookmarks:import-html', uploadId ? { uploadId } : { text })
    if (!answer.ok) {
        reportFailure(answer, t('error_import_invalid'))
        return
    }

    const report = answer.data?.report ?? {}
    setDataStatus(t('options_data_import_report', {
        accepted: report.accepted ?? 0,
        skipped: report.skipped ?? 0,
        duplicates: report.duplicates ?? 0,
        errors: report.errors ?? 0,
    }))
    await loadStorage()
}

async function exportLocalOnly () {
    const list = await rpc('list:query', { section: 'all', source: 'local', limit: 5000 })
    if (!list.ok) {
        reportFailure(list)
        return
    }

    const ids = (list.data?.items ?? []).map((item) => item.id).filter(Boolean)
    if (ids.length === 0) {
        setDataStatus(t('options_storage_local_only_empty'))
        return
    }
    await exportWith('export:json', { ids })
}

async function downloadBackup () {
    const answer = await rpc('backup:export', {})
    if (!answer.ok) {
        reportFailure(answer, t('options_data_backup_none'))
        return
    }
    downloadJson(String(answer.data?.json ?? ''), String(answer.data?.filename ?? 'read-later-backup.json'))
    setDataStatus('')
}

/**
 * @param {string} title
 * @param {string} message
 * @param {() => void} action
 */
function askConfirm (title, message, action) {
    confirmTitle.textContent = title
    confirmMessage.textContent = message
    confirmAction = action
    confirmDialog.showModal()
}

async function saveAllTabs () {
    let windowId
    let count = 0
    try {
        const tabs = await chrome.tabs.query({ currentWindow: true })
        count = tabs.length
        windowId = tabs[0]?.windowId
    } catch {
        setDataStatus(t('error_generic'))
        return
    }

    askConfirm(
        t('options_save_all_tabs'),
        `${t('options_save_all_tabs_confirm')} (${count})`,
        () => {
            // The permission request must run straight from this click.
            void requestWindowSave(windowId)
        }
    )
}

/**
 * @param {number|undefined} windowId
 */
async function requestWindowSave (windowId) {
    try {
        if (!chrome.permissions?.request) {
            setDataStatus(t('options_sites_permission_denied'))
            return
        }
        const granted = await chrome.permissions.request({ permissions: ['tabs'] })
        if (!granted) {
            setDataStatus(t('options_sites_permission_denied'))
            return
        }
    } catch {
        setDataStatus(t('options_sites_permission_denied'))
        return
    }

    const answer = await rpc('tabs:save-window', { windowId, confirm: true })
    if (!answer.ok) {
        reportFailure(answer)
        return
    }
    setDataStatus(t('options_save_all_tabs_report', {
        saved: answer.data?.saved ?? 0,
        skipped: answer.data?.skipped ?? 0,
    }))
    await loadStorage()
}

function bindDataTools () {
    importButton.addEventListener('click', () => importFile.click())
    importFile.addEventListener('change', () => void openImportPreview())
    bookmarksButton.addEventListener('click', () => bookmarksFile.click())
    bookmarksFile.addEventListener('change', () => void importBookmarksFile())

    exportJsonButton.addEventListener('click', () => void exportWith('export:json'))
    exportHtmlButton.addEventListener('click', () => void exportWith('export:html'))
    exportCsvButton.addEventListener('click', () => void exportWith('export:csv'))
    exportLocalButton.addEventListener('click', () => void exportLocalOnly())
    backupDownload.addEventListener('click', () => void downloadBackup())
    saveWindowButton.addEventListener('click', () => void saveAllTabs())

    importCancel.addEventListener('click', () => {
        if (pendingImport?.uploadId) void rpc('import:upload', { uploadId: pendingImport.uploadId, discard: true })
        pendingImport = null
        importDialog.close()
    })
    importApply.addEventListener('click', () => void applyPendingImport())
    for (const radio of importDialog.querySelectorAll('input[name="importMode"]')) {
        radio.addEventListener('change', () => {
            if (pendingImport) void previewImport(pendingImport, chosenMode())
        })
    }

    confirmCancel.addEventListener('click', () => {
        confirmAction = null
        confirmDialog.close()
    })
    confirmOk.addEventListener('click', () => {
        const action = confirmAction
        confirmAction = null
        confirmDialog.close()
        if (action) action()
    })
}

function bindEvents () {
    document.addEventListener('change', onControlChange)

    siteForm.addEventListener('submit', event => {
        event.preventDefault()
        void addHost()
    })

    onSettingsChanged(onExternalChange)

    try {
        chrome.runtime.onMessage.addListener(onRuntimeMessage)
    } catch {
        // A page opened outside the extension has no runtime; the rest works.
    }
}

async function init () {
    bindEvents()
    bindDataTools()

    const answer = await rpc('settings:get')
    const initial = answer.ok && answer.data?.settings
        ? controlState(answer.data.settings)
        : controlState(DEFAULTS)

    confirmed = initial
    await applySettings(initial, { forceLanguage: true })
    await Promise.all([loadSites(), loadStorage()])

    if (!answer.ok) showStatus(t('error_storage'))
}

void init()
