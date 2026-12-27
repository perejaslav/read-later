// @ts-check

import { folderNameTooLong, itemFolder, normalizeFolder } from '../modules/domain/item.js'
import { applyI18n, currentLang, initI18n, t } from '../modules/ui/i18n.js'
import { initialKeyState, reduceKeys } from '../modules/ui/keys.js'
import { relativeTime, renderRow, setRowSelected } from '../modules/ui/row.js'
import { applyDensity, applyTheme, watchTheme } from '../modules/ui/theme.js'
import { showToast as renderToast } from '../modules/ui/toast.js'

/**
 * The popup page: it only talks to the service worker through the RPC table
 * and never opens the database itself. The list is redrawn after a confirmed
 * write, and an error is shown as text while the rows already loaded stay.
 */

const FILTERS = ['all', 'unread', 'in-progress', 'short', 'video', 'pinned']
const PAGE_SIZE = 100
const VIEW_KEY = 'rl:popup:view'
const SEARCH_DELAY_MS = 90
const SYNC_POLL_MS = 20000
const SAVE_SHORTCUT = 'Alt+Shift+S'

/**
 * @typedef {import('../domain/item.js').Item} Item
 * @typedef {import('../modules/storage/settings.js').Settings} Settings
 * @typedef {{ok: true, data: any}|{ok: false, code: string, message: string}} Reply
 * @typedef {{state: string, pending: number, bytesInUse: number, lastAt: number|null}} SyncInfo
 */

/** @param {string} id */
const byId = id => /** @type {HTMLElement} */ (document.getElementById(id))

const elements = {
    count: byId('queue-count'),
    save: /** @type {HTMLButtonElement} */ (byId('save-page')),
    search: /** @type {HTMLInputElement} */ (byId('search')),
    filters: byId('filters'),
    error: byId('error'),
    errorText: byId('error-text'),
    errorHint: byId('error-hint'),
    errorDismiss: /** @type {HTMLButtonElement} */ (byId('error-dismiss')),
    main: /** @type {HTMLElement} */ (document.querySelector('.rl-main')),
    list: /** @type {HTMLElement} */ (byId('list')),
    empty: byId('empty'),
    emptyTitle: byId('empty-title'),
    emptyHint: byId('empty-hint'),
    reset: /** @type {HTMLButtonElement} */ (byId('reset-filters')),
    more: /** @type {HTMLButtonElement} */ (byId('load-more')),
    toast: byId('toast-region'),
    archive: /** @type {HTMLButtonElement} */ (byId('open-archive')),
    options: /** @type {HTMLButtonElement} */ (byId('open-options')),
    help: /** @type {HTMLButtonElement} */ (byId('open-help')),
    sync: byId('sync-status'),
    syncText: byId('sync-text'),
    folderEditor: /** @type {HTMLDialogElement} */ (byId('folder-editor')),
    titleEditor: /** @type {HTMLDialogElement} */ (byId('title-editor')),
    titleInput: /** @type {HTMLInputElement} */ (byId('title-input')),
    folderFilter: /** @type {HTMLSelectElement} */ (byId('folder-filter')),
    folderDestination: /** @type {HTMLSelectElement} */ (byId('folder-destination')),
    folderTarget: byId('folder-target'),
    folderNew: byId('folder-new'),
    folderForm: /** @type {HTMLFormElement} */ (byId('folder-form')),
    folderCancel: /** @type {HTMLButtonElement} */ (byId('folder-cancel')),
    selectAll: /** @type {HTMLInputElement} */ (byId('select-all')),
    bulkToolbar: byId('bulk-toolbar'),
    selectionCount: byId('selection-count'),
    bulkFolder: /** @type {HTMLButtonElement} */ (byId('bulk-folder')),
    folderInput: /** @type {HTMLInputElement} */ (byId('folder-input')),
    folderSave: /** @type {HTMLButtonElement} */ (byId('folder-save')),
}

/** @type {Settings|null} */
let settings = null

const state = {
    filter: 'all',
    query: '',
    /** @type {string|null} */
    folder: null,
    /** @type {Item[]} */
    items: [],
    total: 0,
    counts: { inbox: 0, archived: 0, trashed: 0 },
    selected: -1,
    /** @type {ReturnType<typeof renderToast>|null} */
    toast: null,
}

const checkedIds = new Set()
/** @type {Array<{name:string,count:number}>} */
let destinationFolders = []
/** @type {Item[]} */
let folderTargets = []
let moving = false
let folderRequest = 0

let keyState = initialKeyState()
let requestSeq = 0
/** @type {ReturnType<typeof setTimeout>|null} */
let refreshTimer = null
/** @type {ReturnType<typeof setTimeout>|null} */
let searchTimer = null
/** @type {ReturnType<typeof setInterval>|null} */
let syncTimer = null

/**
 * @param {string} type
 * @param {Record<string, unknown>} [payload]
 * @returns {Promise<Reply>}
 */
async function send (type, payload = {}) {
    try {
        const reply = await chrome.runtime.sendMessage({ type, payload })
        if (reply && typeof reply === 'object' && typeof reply.ok === 'boolean') return reply
        return { ok: false, code: 'internal', message: t('error_generic') }
    } catch (error) {
        return { ok: false, code: 'internal', message: String(/** @type {any} */ (error)?.message || t('error_generic')) }
    }
}

/**
 * @param {string} message
 * @param {string} [hint]
 */
function showError (message, hint = '') {
    elements.errorText.textContent = message || t('error_generic')
    elements.errorHint.textContent = hint
    elements.errorHint.hidden = hint === ''
    elements.error.hidden = false
}

function clearError () {
    elements.error.hidden = true
    elements.errorText.textContent = ''
    elements.errorHint.textContent = ''
    elements.errorHint.hidden = true
}

/**
 * @param {{message: string, actionLabel?: string, onAction?: () => void|Promise<void>,
 *          tone?: string, durationMs?: number}} options
 */
function showToast ({ message, actionLabel = '', onAction, tone = 'default', durationMs }) {
    if (state.toast) state.toast.hide()
    state.toast = renderToast(elements.toast, {
        message,
        actionLabel,
        onAction,
        tone,
        durationMs,
        onExpire: () => {
            state.toast = null
        },
    })
}

/**
 * @param {string} message
 * @param {() => void|Promise<void>} onUndo
 */
function showUndoToast (message, onUndo) {
    showToast({
        message,
        actionLabel: t('common_undo'),
        onAction: onUndo,
    })
}

/** @returns {Item|null} */
function currentItem () {
    return state.items[state.selected] ?? null
}

/**
 * @param {number} index
 * @param {{scroll?: boolean}} [options]
 */
function select (index, { scroll = true } = {}) {
    if (state.items.length === 0) {
        state.selected = -1
    } else {
        state.selected = Math.max(0, Math.min(index, state.items.length - 1))
    }

    const rows = elements.list.querySelectorAll('.rl-row')
    rows.forEach((row, position) => setRowSelected(/** @type {HTMLElement} */ (row), position === state.selected))

    const current = /** @type {HTMLElement|undefined} */ (rows[state.selected])
    if (current) {
        elements.list.setAttribute('aria-activedescendant', current.id)
        if (scroll) current.scrollIntoView({ block: 'nearest' })
    } else {
        elements.list.removeAttribute('aria-activedescendant')
    }
}

function renderEmpty () {
    const empty = state.items.length === 0
    elements.empty.hidden = !empty
    if (!empty) {
        elements.reset.hidden = true
        return
    }

    const hasQuery = state.query.trim() !== ''
    const hasFilter = state.filter !== 'all' || state.folder !== null
    const queueEmpty = state.counts.inbox === 0 && !hasQuery

    if (hasQuery) {
        elements.emptyTitle.textContent = t('popup_empty_search')
        elements.emptyHint.textContent = t('popup_empty_search_hint')
        elements.reset.hidden = false
    } else if (hasFilter && !queueEmpty) {
        elements.emptyTitle.textContent = t('popup_empty_filter')
        elements.emptyHint.textContent = t('popup_empty_search_hint')
        elements.reset.hidden = false
    } else {
        elements.emptyTitle.textContent = t('popup_empty_title')
        elements.emptyHint.textContent = t('popup_empty_hint', { shortcut: SAVE_SHORTCUT })
        elements.reset.hidden = true
    }
}

function renderList () {
    const now = Date.now()
    const fragmentNode = document.createDocumentFragment()

    for (const item of state.items) {
        fragmentNode.appendChild(renderRow(item, {
            now,
            checked: checkedIds.has(item.id),
            onCheck: (target, checked) => {
                if (checked) checkedIds.add(target.id)
                else checkedIds.delete(target.id)
                renderSelection()
            },
            onAction: (action, target) => {
                runRowAction(action, target)
            },
        }))
    }

    elements.list.textContent = ''
    elements.list.appendChild(fragmentNode)

    elements.count.textContent = t('popup_counter', { n: state.counts.inbox })
    elements.more.hidden = state.items.length >= state.total
    renderEmpty()
    select(state.selected, { scroll: false })
    renderSelection()
}

/**
 * Read the queue through the worker and redraw it. A failed read keeps the
 * rows that are already on screen and says why.
 * @param {{append?: boolean}} [options]
 */
async function refresh ({ append = false } = {}) {
    const sequence = ++requestSeq
    const previous = currentItem()
    const previousIndex = state.selected
    const offset = append ? state.items.length : 0

    elements.main.setAttribute('aria-busy', 'true')

    const reply = await send('list:query', {
        section: 'inbox',
        filter: state.filter,
        query: state.query,
        ...(state.folder === null ? {} : { folder: state.folder }),
        sort: 'createdAt',
        dir: 'desc',
        locale: currentLang(),
        offset,
        limit: PAGE_SIZE,
    })

    if (sequence !== requestSeq) return
    elements.main.setAttribute('aria-busy', 'false')

    if (!reply.ok) {
        showError(reply.message)
        return
    }

    clearError()
    const data = reply.data ?? {}
    state.counts = data.counts ?? state.counts
    state.total = Number.isInteger(data.total) ? data.total : state.items.length
    state.items = append ? state.items.concat(data.items ?? []) : (data.items ?? [])
    const visibleIds = new Set(state.items.map(item => item.id))
    for (const id of checkedIds) {
        if (!visibleIds.has(id)) checkedIds.delete(id)
    }

    if (!append) {
        const found = previous ? state.items.findIndex(item => item.id === previous.id) : -1
        if (found >= 0) state.selected = found
        else if (state.items.length === 0) state.selected = -1
        else state.selected = Math.min(Math.max(previousIndex, 0), state.items.length - 1)
    }

    renderList()
}

function refreshSoon () {
    if (moving) return
    if (refreshTimer !== null) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
        refreshTimer = null
        refresh()
    }, 40)
}

/**
 * @param {string} stateName
 * @param {number} pending
 * @param {number|null} lastAt
 */
function renderSync (stateName, pending, lastAt) {
    let key = 'status_local'
    let visual = stateName

    if (stateName === 'disabled') key = 'status_disabled'
    else if (stateName === 'error') key = 'status_error'
    else if (stateName === 'synced') key = 'status_synced'
    else if (stateName === 'pending' || pending > 0) {
        key = 'status_pending'
        visual = 'pending'
    }

    elements.sync.dataset.state = visual || 'local'
    elements.syncText.textContent = t(key)
    elements.sync.title = lastAt
        ? t('sync_last_at', { when: relativeTime(lastAt, Date.now(), t) })
        : t('sync_never')
}

async function refreshSync () {
    const reply = await send('sync:status')
    if (!reply.ok) {
        renderSync('error', 0, null)
        return
    }

    const info = /** @type {SyncInfo} */ (reply.data)
    renderSync(info.state, Number(info.pending) || 0, info.lastAt ?? null)
}

/**
 * @param {Item} item
 * @param {'current'|'new-active'|'background'} mode
 */
async function openItem (item, mode) {
    const reply = await send('item:open', { id: item.id, mode })
    if (!reply.ok) {
        showError(reply.message)
        return
    }
    if (mode !== 'background') window.close()
}

/**
 * A confirmed write is the only reason to redraw: the worker answers first,
 * then the `items:changed` event arrives and refreshes again harmlessly.
 * @param {Item} item
 * @param {'inbox'|'archived'|'trashed'} status
 */
async function changeStatus (item, status) {
    const reply = await send('item:set-status', { id: item.id, status })
    if (!reply.ok) {
        showError(reply.message)
        return
    }

    if (status === 'trashed') {
        showUndoToast(t('popup_trashed'), async () => {
            await undoLast()
        })
    } else if (status === 'archived') {
        showUndoToast(t('popup_archived'), async () => {
            const back = await send('item:set-status', { id: item.id, status: 'inbox' })
            if (!back.ok) showError(back.message)
            await refresh()
        })
    }

    await refresh()
}

/** @param {Item} item */
async function togglePin (item) {
    const reply = await send('item:update', { id: item.id, patch: { pinned: !item.pinned } })
    if (!reply.ok) {
        showError(reply.message)
        return
    }
    await refresh()
}

/** @param {Item} item */
function openRename (item) {
    if (elements.titleEditor.open) return
    elements.titleInput.value = item.title
    elements.titleEditor.returnValue = ''
    elements.titleEditor.onclose = async () => {
        const title = elements.titleInput.value.trim()
        if (elements.titleEditor.returnValue !== 'save' || !title || title === item.title) return
        const reply = await send('item:update', { id: item.id, patch: { title } })
        if (!reply.ok) showError(reply.message)
        await refresh()
    }
    elements.titleEditor.showModal()
    elements.titleInput.select()
}

/** @param {string|null} folder */
function folderValue (folder) {
    return folder === null ? '__all__' : folder === '' ? '__none__' : 'f:' + folder
}

/** @param {string} value */
function folderFromValue (value) {
    return value === '__all__' ? null : value === '__none__' ? '' : value.slice(2)
}

/** @param {string} label @param {string} value */
function makeOption (label, value) {
    const option = document.createElement('option')
    option.textContent = label
    option.value = value
    return option
}

function renderSelection () {
    const count = checkedIds.size
    // Unchecking the last record hides the bar; the focus must not go with it.
    if (count === 0 && elements.bulkToolbar.contains(document.activeElement)) elements.list.focus()
    elements.bulkToolbar.hidden = count === 0
    elements.selectionCount.textContent = t('popup_selected_count', { n: count })
    elements.selectAll.checked = count > 0 && count === state.items.length
    elements.selectAll.indeterminate = count > 0 && count < state.items.length
    elements.selectAll.disabled = state.items.length === 0
    elements.bulkFolder.disabled = count === 0
    for (const row of elements.list.querySelectorAll('.rl-row')) {
        const id = /** @type {HTMLElement} */ (row).dataset.id
        const checked = checkedIds.has(id)
        row.classList.toggle('is-checked', checked)
        const box = /** @type {HTMLInputElement} */ (row.querySelector('.rl-row-check'))
        box.checked = checked
    }
}

async function refreshFolders () {
    const sequence = ++folderRequest
    const [inbox, all] = await Promise.all([
        send('folders:list', { section: 'inbox', locale: currentLang() }),
        send('folders:list', { section: 'all', locale: currentLang() }),
    ])
    if (sequence !== folderRequest) return
    if (all.ok) destinationFolders = all.data?.folders ?? []
    if (!inbox.ok) return
    const folders = inbox.data?.folders ?? []
    const options = [
        makeOption(t('archive_filter_folder_all'), '__all__'),
        makeOption(t('archive_filter_folder_none'), '__none__'),
    ]
    for (const folder of folders) {
        options.push(makeOption(t('archive_folder_option', { name: folder.name, count: folder.count }), folderValue(folder.name)))
    }
    // Keep a selected folder visible if its last page has just moved away.
    if (state.folder && !folders.some(folder => folder.name === state.folder)) {
        options.push(makeOption(t('archive_folder_option', { name: state.folder, count: 0 }), folderValue(state.folder)))
    }
    elements.folderFilter.replaceChildren(...options)
    elements.folderFilter.value = folderValue(state.folder)
}

function updateDestination () {
    const isNew = elements.folderDestination.value === '__new__'
    elements.folderNew.hidden = !isNew
    elements.folderInput.required = isNew
    elements.folderInput.setCustomValidity('')
    if (isNew) elements.folderInput.focus()
}

/** @param {Item[]} items */
function openFolder (items) {
    if (!items.length || moving || elements.folderEditor.open) return
    folderTargets = [...items]
    elements.folderTarget.textContent = items.length === 1 ? items[0].title : t('popup_selected_count', { n: items.length })
    const first = itemFolder(items[0])
    const common = items.every(item => itemFolder(item) === first)
    const options = [makeOption(t('archive_filter_folder_none'), '__none__')]
    for (const folder of destinationFolders) options.push(makeOption(folder.name, folderValue(folder.name)))
    if (common && first && !destinationFolders.some(folder => folder.name === first)) options.push(makeOption(first, folderValue(first)))
    options.push(makeOption(t('popup_new_folder'), '__new__'))
    if (!common) options.unshift(makeOption(t('popup_choose_folder'), ''))
    elements.folderDestination.replaceChildren(...options)
    elements.folderDestination.value = common ? folderValue(first) : ''
    elements.folderInput.value = ''
    elements.folderEditor.showModal()
    updateDestination()
    elements.folderDestination.focus()
}

async function saveFolder () {
    if (moving || !folderTargets.length || !elements.folderDestination.value) return
    const isNew = elements.folderDestination.value === '__new__'
    const folder = isNew ? normalizeFolder(elements.folderInput.value) : folderFromValue(elements.folderDestination.value)
    if (folder === null) return
    if (isNew && (folder === '' || folderNameTooLong(elements.folderInput.value))) {
        elements.folderInput.setCustomValidity(t(folder === '' ? 'popup_folder_required' : 'folder_name_too_long'))
        elements.folderInput.reportValidity()
        return
    }
    moving = true
    if (refreshTimer !== null) { clearTimeout(refreshTimer); refreshTimer = null }
    elements.folderSave.disabled = elements.folderCancel.disabled = elements.folderDestination.disabled = elements.folderInput.disabled = true
    const targets = [...folderTargets]
    const failed = []
    for (const item of targets) {
        const reply = await send('item:update', { id: item.id, patch: { folder } })
        if (reply.ok) checkedIds.delete(item.id)
        else failed.push(item.id)
    }
    moving = false
    elements.folderSave.disabled = elements.folderCancel.disabled = elements.folderDestination.disabled = elements.folderInput.disabled = false
    elements.folderEditor.close()
    folderTargets = []
    await refreshFolders()
    await refresh()
    showToast({
        message: failed.length
            ? t('popup_move_partial', { failed: failed.length, total: targets.length })
            : t('popup_move_success', { n: targets.length }),
        tone: failed.length ? 'error' : 'success',
        durationMs: 5000,
    })
}

/** @param {Item} item */
async function copyUrl (item) {
    try {
        await navigator.clipboard.writeText(item.url)
        showToast({ message: t('common_copied'), tone: 'success', durationMs: 3000 })
        return
    } catch {
        // Clipboard permission can be refused; a hidden field still copies.
    }

    const helper = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'))
    helper.value = item.url
    helper.setAttribute('readonly', 'readonly')
    helper.style.position = 'fixed'
    helper.style.opacity = '0'
    document.body.appendChild(helper)
    helper.select()
    try {
        document.execCommand('copy')
        showToast({ message: t('common_copied'), tone: 'success', durationMs: 3000 })
    } catch {
        showError(t('error_generic'))
    } finally {
        helper.remove()
    }
}

async function undoLast () {
    const reply = await send('item:undo')
    if (!reply.ok) {
        showError(reply.message)
        return
    }
    if (reply.data?.undone !== true) {
        showToast({ message: t('popup_undo_stale'), tone: 'error', durationMs: 5000 })
        return
    }
    await refresh()
}

/**
 * @param {'archive'|'trash'|'copy'|'pin'|'folder'|'rename'} action
 * @param {Item} item
 */
function runRowAction (action, item) {
    if (action === 'archive') changeStatus(item, 'archived')
    else if (action === 'trash') changeStatus(item, 'trashed')
    else if (action === 'copy') copyUrl(item)
    else if (action === 'pin') togglePin(item)
    else if (action === 'folder') openFolder([item])
    else if (action === 'rename') openRename(item)
}

/** @param {string} path */
function openExtensionPage (path) {
    try {
        chrome.tabs.create({ url: chrome.runtime.getURL(path) })
    } catch {
        window.open(chrome.runtime.getURL(path), '_blank')
    }
    window.close()
}

async function saveCurrent () {
    elements.save.disabled = true
    elements.save.setAttribute('aria-busy', 'true')
    clearError()

    const reply = await send('item:save-page', {})

    elements.save.disabled = false
    elements.save.removeAttribute('aria-busy')

    if (!reply.ok) {
        showError(
            reply.message || t('popup_save_failed'),
            reply.code === 'restricted' ? t('error_page_not_savable_hint') : ''
        )
        return
    }

    showToast({ message: t('popup_saved'), tone: 'success', durationMs: 4000 })
    await refresh()
}

/**
 * @param {string} filter
 */
function setFilter (filter) {
    if (!FILTERS.includes(filter)) return
    state.filter = filter
    checkedIds.clear()
    state.selected = 0
    updateFilterButtons()
    persistView()
    refresh()
}

function updateFilterButtons () {
    for (const button of elements.filters.querySelectorAll('[data-filter]')) {
        button.setAttribute('aria-pressed', button.getAttribute('data-filter') === state.filter ? 'true' : 'false')
    }
}

async function restoreView () {
    try {
        const stored = await chrome.storage.session.get(VIEW_KEY)
        const view = stored?.[VIEW_KEY]
        if (view && FILTERS.includes(view.filter)) state.filter = view.filter
        if (typeof view?.folder === 'string') state.folder = view.folder
    } catch {
        // Session storage is optional; a missing filter is not an error.
    }
}

function persistView () {
    try {
        chrome.storage.session.set({ [VIEW_KEY]: { filter: state.filter, folder: state.folder } })
    } catch {
        // Same as above.
    }
}

function resetFilters () {
    state.query = ''
    state.filter = 'all'
    state.folder = null
    checkedIds.clear()
    elements.folderFilter.value = '__all__'
    state.selected = 0
    elements.search.value = ''
    updateFilterButtons()
    persistView()
    refresh()
}

/**
 * @param {string} action
 */
function perform (action) {
    switch (action) {
        case 'next':
            select(state.selected + 1)
            break
        case 'prev':
            select(state.selected - 1)
            break
        case 'first':
            select(0)
            break
        case 'last':
            select(state.items.length - 1)
            break
        case 'open': {
            const item = currentItem()
            if (item) openItem(item, settings?.openMode ?? 'new-active')
            break
        }
        case 'open-new': {
            const item = currentItem()
            if (item) openItem(item, 'new-active')
            break
        }
        case 'open-background': {
            const item = currentItem()
            if (item) openItem(item, 'background')
            break
        }
        case 'archive': {
            const item = currentItem()
            if (item) changeStatus(item, 'archived')
            break
        }
        case 'open-archive':
            openExtensionPage('archive/archive.html')
            break
        case 'trash': {
            const item = currentItem()
            if (item) changeStatus(item, 'trashed')
            break
        }
        case 'undo':
            undoLast()
            break
        case 'copy': {
            const item = currentItem()
            if (item) copyUrl(item)
            break
        }
        case 'pin': {
            const item = currentItem()
            if (item) togglePin(item)
            break
        }
        case 'search':
            elements.search.focus()
            elements.search.select()
            break
        case 'settings':
            openExtensionPage('options/options.html')
            break
        case 'help':
            openExtensionPage('options/options.html#help')
            break
        case 'escape':
            if (!elements.error.hidden) clearError()
            else if (elements.search.value !== '') {
                elements.search.value = ''
                state.query = ''
                refresh()
            } else if (document.activeElement === elements.search) {
                elements.list.focus()
            }
            break
        default:
            break
    }
}

/** @param {KeyboardEvent} event */
function onKeydown (event) {
    if (event.defaultPrevented || elements.folderEditor.open || elements.titleEditor.open) return

    // Buttons and links handle Enter and Space themselves.
    const target = event.target instanceof Element ? event.target : null
    const interactive = target?.closest('button, a, input, select, textarea')
    if (interactive && (event.key === 'Enter' || event.key === ' ')) return

    const result = reduceKeys(keyState, event, {
        vimEnabled: settings ? settings.vimEnabled !== false : true,
        physicalKeys: settings ? settings.physicalKeys === true : false,
    })
    keyState = result.state
    if (!result.action) return

    event.preventDefault()
    perform(result.action)
}

function bindEvents () {
    elements.save.addEventListener('click', saveCurrent)
    elements.errorDismiss.addEventListener('click', clearError)
    elements.reset.addEventListener('click', resetFilters)
    elements.more.addEventListener('click', () => refresh({ append: true }))
    elements.archive.addEventListener('click', () => openExtensionPage('archive/archive.html'))
    elements.options.addEventListener('click', () => openExtensionPage('options/options.html'))
    elements.help.addEventListener('click', () => openExtensionPage('options/options.html#help'))
    elements.folderForm.addEventListener('submit', event => {
        event.preventDefault()
        void saveFolder()
    })
    elements.folderCancel.addEventListener('click', () => elements.folderEditor.close())
    elements.folderEditor.addEventListener('cancel', event => { if (moving) event.preventDefault() })
    elements.folderDestination.addEventListener('change', updateDestination)
    elements.folderInput.addEventListener('input', () => elements.folderInput.setCustomValidity(''))
    elements.folderFilter.addEventListener('change', () => {
        state.folder = folderFromValue(elements.folderFilter.value)
        state.selected = 0
        checkedIds.clear()
        persistView()
        void refresh()
    })
    elements.selectAll.addEventListener('change', () => {
        checkedIds.clear()
        if (elements.selectAll.checked) for (const item of state.items) checkedIds.add(item.id)
        renderSelection()
    })
    elements.bulkFolder.addEventListener('click', () => openFolder(state.items.filter(item => checkedIds.has(item.id))))

    for (const button of elements.filters.querySelectorAll('[data-filter]')) {
        button.addEventListener('click', () => setFilter(String(button.getAttribute('data-filter'))))
    }

    elements.list.addEventListener('click', event => {
        const target = /** @type {HTMLElement} */ (event.target)
        if (target.closest('.rl-row-action, .rl-row-check, .rl-row-controls')) return
        const row = target.closest('.rl-row')
        if (!row) return
        const rows = Array.from(elements.list.querySelectorAll('.rl-row'))
        const index = rows.indexOf(/** @type {HTMLElement} */ (row))
        if (index < 0) return
        select(index, { scroll: false })
        const item = state.items[index]
        if (item) openItem(item, settings?.openMode ?? 'new-active')
    })

    elements.search.addEventListener('input', () => {
        if (searchTimer !== null) clearTimeout(searchTimer)
        searchTimer = setTimeout(() => {
            searchTimer = null
            state.query = elements.search.value
            checkedIds.clear()
            state.selected = 0
            refresh()
        }, SEARCH_DELAY_MS)
    })

    elements.search.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        if (elements.search.value !== '') {
            elements.search.value = ''
            state.query = ''
            refresh()
        } else {
            elements.search.blur()
            elements.list.focus()
        }
    })

    document.addEventListener('keydown', onKeydown)

    try {
        chrome.runtime.onMessage.addListener(message => {
            if (!message || message.type !== 'items:changed') return
            if (moving) return
            void refreshFolders()
            refreshSoon()
        })
    } catch {
        // No worker: the page still shows what it has.
    }
}

/**
 * @param {Settings|null} next
 */
function applySettings (next) {
    settings = next
    const theme = next?.theme ?? 'system'
    applyTheme(theme)
    applyDensity(next?.density ?? 'comfortable')
    watchTheme(theme)
}

async function start () {
    bindEvents()

    const reply = await send('settings:get')
    const loaded = reply.ok ? reply.data?.settings ?? null : null
    applySettings(loaded)

    await initI18n({ lang: loaded?.lang ?? 'auto' })
    applyI18n()
    document.title = t('popup_title')

    await restoreView()
    updateFilterButtons()
    await refreshFolders()
    await refresh()
    await refreshSync()

    if (syncTimer !== null) clearInterval(syncTimer)
    syncTimer = setInterval(refreshSync, SYNC_POLL_MS)

    if (state.items.length > 0) elements.list.focus({ preventScroll: true })
    else elements.search.focus({ preventScroll: true })
}

start()
