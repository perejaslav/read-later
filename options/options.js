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

    void saveSetting(field, value)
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
