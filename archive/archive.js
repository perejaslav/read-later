// @ts-check

/**
 * The full archive page: three sections, search, filters, sorting and a render
 * window that keeps at most 200 rows in the DOM for any list length.
 *
 * Search, filtering and sorting happen in the service worker (`list:query`);
 * this page owns only the view state, the window of rows on screen and the
 * writes the user asks for. Records are opened through `item:open`, so the
 * saved reading position is restored and the visit always lands on the real
 * site — the page never stores or shows saved HTML.
 */

import { clear, el, fragment } from '../modules/ui/dom.js'
import { applyI18n, currentLang, initI18n, t } from '../modules/ui/i18n.js'
import { applyDensity, applyTheme, watchTheme } from '../modules/ui/theme.js'
import { faviconUrl, letterUrl } from '../modules/ui/favicon.js'
import { initialKeyState, reduceKeys } from '../modules/ui/keys.js'
import {
    clearSelection,
    createSelection,
    isSelected,
    selectionCount,
    selectAll as selectAllIn,
    toggleSelection,
} from '../modules/ui/bulk.js'
import { folderNameTooLong, itemFolder, minutesLeft, normalizeFolder, progressPercent } from '../modules/domain/item.js'
import {
    PAGE_SIZE,
    archiveRoute,
    archiveStorageBadge,
    checkboxLabel,
    chunkRanges,
    computeWindow,
    createState,
    describeEmpty,
    folderFromSelect,
    folderMoveSummary,
    folderSelectValue,
    isFiltered,
    normalizeSection,
    resetFilters,
    sectionTabs,
    splitMatches,
    toQuery,
    withSort,
} from './archiveView.mjs'

/** Used until the worker answers `settings:get`. */
const FALLBACK_SETTINGS = {
    theme:        'system',
    lang:         'auto',
    density:      'comfortable',
    vimEnabled:   true,
    physicalKeys: false,
    openMode:     'new-active',
}

/** View state lives as long as the tab does. */
const SESSION_KEY = 'rl:archive:view'
const SEARCH_DEBOUNCE_MS = 150
const REFRESH_DEBOUNCE_MS = 200

/** @type {Record<string, string>} */
const SECTION_LABEL_KEYS = {
    inbox:    'archive_tab_inbox',
    archived: 'archive_tab_archived',
    trashed:  'archive_tab_trashed',
}

/** Storage reasons that have a text of their own. */
const REASON_KEYS = {
    'too-large': 'status_local_reason_too_large',
    quota:       'status_local_reason_quota',
    offline:     'error_offline',
    disabled:    'status_disabled',
}

/**
 * @param {any} item
 * @returns {string}
 */
function reasonText (item) {
    const key = REASON_KEYS[item.syncReason]
    return key ? t(key) : ''
}

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
const $ = id => /** @type {HTMLElement} */ (document.getElementById(id))

/** @type {Record<string, any>} */
const nodes = {
    tabs:          $('tabs'),
    search:        $('search'),
    sort:          $('sort'),
    sortDir:       $('sortDir'),
    count:         $('count'),
    clearTrash:    $('clearTrash'),
    filterType:    $('filterType'),
    filterProgress: $('filterProgress'),
    filterSource:  $('filterSource'),
    filterDate:    $('filterDate'),
    filterTime:    $('filterTime'),
    filterFolder:  /** @type {HTMLSelectElement} */ ($('filterFolder')),
    resetFilters:  $('resetFilters'),
    errorBanner:   $('errorBanner'),
    errorText:     $('errorText'),
    retry:         $('retry'),
    listScroll:    $('listScroll'),
    listSpacer:    $('listSpacer'),
    listRows:      $('listRows'),
    emptyState:    $('emptyState'),
    emptyTitle:    $('emptyTitle'),
    emptyMessage:  $('emptyMessage'),
    emptyReset:    $('emptyReset'),
    confirmDialog: $('confirmDialog'),
    confirmTitle:  $('confirmTitle'),
    confirmMessage: $('confirmMessage'),
    bulkBar:       $('bulkBar'),
    bulkCount:     $('bulkCount'),
    bulkSelectAll: $('bulkSelectAll'),
    bulkClear:     $('bulkClear'),
    bulkActions:   $('bulkActions'),
    folderDialog:  /** @type {HTMLDialogElement} */ ($('folderDialog')),
    folderInput:   /** @type {HTMLInputElement} */ ($('folderInput')),
    folderHint:    $('folderHint'),
    folderOptions: /** @type {HTMLDataListElement} */ ($('folderOptions')),
}

/** @type {typeof FALLBACK_SETTINGS} */
let settings = { ...FALLBACK_SETTINGS }

/** @type {import('./archiveView.mjs').ViewState} */
let state = createState()
let counts = { inbox: 0, archived: 0, trashed: 0 }
let total = 0

/** Chunk offset → records of that `list:query` page. */
/** @type {Map<number, any[]>} */
let chunks = new Map()

/** Bumped by every reload; late answers of an older query are dropped. */
let queryToken = 0

let rowHeight = 64
let rendered = { start: -1, end: -1 }
let activeId = null
/** @type {{selected: string[], anchor: string|null}} */
let selection = createSelection()
/** @type {string[]} */
let folderTargets = []
let keyState = initialKeyState()
let searchTimer = 0
let refreshTimer = 0
let scrollQueued = false

/** @type {null|(() => void|Promise<void>)} */
let confirmAction = null

main()

async function main () {
    await loadSettings()
    await initI18n({ lang: settings.lang })
    applyTheme(settings.theme)
    applyDensity(settings.density)
    watchTheme(settings.theme)
    applyI18n(document)
    rowHeight = readRowHeight()

    state = initialState()
    bindEvents()
    syncControls()
    renderTabs()
    renderCount()
    await reload()
}

async function loadSettings () {
    try {
        const data = await rpc('settings:get')
        settings = { ...FALLBACK_SETTINGS, ...(data?.settings ?? {}) }
    } catch {
        settings = { ...FALLBACK_SETTINGS }
    }
}

/**
 * The hash link wins over the remembered section, so `archive.html#trashed`
 * always opens the trash; a link without a known section changes nothing.
 * @returns {import('./archiveView.mjs').ViewState}
 */
function initialState () {
    const saved = readSession()
    const hash = location.hash.replace(/^#/, '')
    const section = hash ? normalizeSection(location.hash) : null

    const base = createState()
    if (!saved) return { ...base, section: section ?? base.section }

    return {
        ...base,
        section:  section ?? normalizeSection(saved.section),
        search:   typeof saved.search === 'string' ? saved.search : '',
        type:     pick(saved.type, ['all', 'article', 'video'], base.type),
        progress: pick(saved.progress, ['all', 'unread', 'in-progress', 'finished'], base.progress),
        source:   pick(saved.source, ['all', 'local', 'pending', 'synced', 'error'], base.source),
        date:     pick(saved.date, ['all', 'today', 'week', 'month', 'year'], base.date),
        folder:   typeof saved.folder === 'string' ? saved.folder : null,
        sort:     pick(saved.sort, ['createdAt', 'lastOpenedAt', 'title', 'progress'], base.sort),
        dir:      pick(saved.dir, ['asc', 'desc'], base.dir),
    }
}

/**
 * @param {unknown} value
 * @param {string[]} allowed
 * @param {string} fallback
 * @returns {string}
 */
function pick (value, allowed, fallback) {
    return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

function bindEvents () {
    nodes.search.addEventListener('input', onSearchInput)
    nodes.search.addEventListener('keydown', onSearchKey)

    nodes.sort.addEventListener('change', () => {
        const field = nodes.sort.value
        if (field === state.sort) return
        state = withSort(state, field)
        saveSession()
        syncControls()
        reload()
    })

    nodes.sortDir.addEventListener('click', () => {
        state = { ...state, dir: state.dir === 'asc' ? 'desc' : 'asc' }
        saveSession()
        syncControls()
        reload()
    })

    bindFilter(nodes.filterType, 'type')
    bindFilter(nodes.filterProgress, 'progress')
    bindFilter(nodes.filterSource, 'source')
    bindFilter(nodes.filterDate, 'date')
    bindFilter(nodes.filterTime, 'time')
    document.getElementById('renameFolder')?.addEventListener('click', openFolderRename)
    document.getElementById('deleteFolder')?.addEventListener('click', askFolderDelete)
    nodes.filterFolder.addEventListener('change', () => {
        state = { ...state, folder: folderFromSelect(nodes.filterFolder.value) }
        saveSession()
        syncControls()
        reload()
    })

    nodes.resetFilters.addEventListener('click', applyReset)
    nodes.emptyReset.addEventListener('click', applyReset)
    nodes.clearTrash.addEventListener('click', askClearTrash)
    nodes.retry.addEventListener('click', () => reload())

    nodes.listScroll.addEventListener('scroll', scheduleRender)
    nodes.listRows.addEventListener('click', onListClick)
    nodes.listRows.addEventListener('auxclick', onListClick)
    window.addEventListener('resize', scheduleRender)
    window.addEventListener('hashchange', onHashChange)
    document.addEventListener('keydown', onKeyDown)

    nodes.confirmDialog.addEventListener('close', onConfirmClose)

    nodes.bulkSelectAll.addEventListener('click', () => {
        const visible = []
        for (let index = 0; index < total; index += 1) {
            const item = itemAt(index)
            if (item) visible.push(item.id)
        }
        selection = selectAllIn(visible)
        paintSelection()
        rerenderRows()
    })
    nodes.bulkClear.addEventListener('click', () => {
        selection = clearSelection()
        paintSelection()
        rerenderRows()
    })
    nodes.bulkActions.addEventListener('click', event => {
        const button = /** @type {HTMLElement} */ (event.target).closest('button[data-bulk]')
        if (!button) return
        void runBulk(/** @type {HTMLElement} */ (button).dataset.bulk ?? '')
    })

    nodes.folderInput.addEventListener('input', () => nodes.folderInput.setCustomValidity(''))
    nodes.folderDialog.addEventListener('submit', event => {
        if (/** @type {HTMLButtonElement|null} */ (event.submitter)?.value !== 'save') return
        if (!folderNameTooLong(nodes.folderInput.value)) return
        event.preventDefault()
        nodes.folderInput.setCustomValidity(t('folder_name_too_long'))
        nodes.folderInput.reportValidity()
    })
    nodes.folderDialog.addEventListener('close', () => {
        if (nodes.folderDialog.returnValue !== 'save' || folderTargets.length === 0) return
        const folder = normalizeFolder(nodes.folderInput.value)
        const targets = [...folderTargets]
        folderTargets = []
        void saveFolder(targets, folder)
    })

    chrome.runtime.onMessage.addListener(onRuntimeMessage)
}

/**
 * @param {HTMLElement} select
 * @param {string} key
 */
function bindFilter (select, key) {
    select.addEventListener('change', () => {
        state = { ...state, [key]: select.value }
        saveSession()
        syncControls()
        reload()
    })
}

function applyReset () {
    state = resetFilters(state)
    saveSession()
    syncControls()
    reload()
}

function onSearchInput () {
    clearTimeout(searchTimer)
    searchTimer = window.setTimeout(() => {
        state = { ...state, search: nodes.search.value }
        saveSession()
        nodes.resetFilters.hidden = !isFiltered(state)
        reload()
    }, SEARCH_DEBOUNCE_MS)
}

/**
 * @param {KeyboardEvent} event
 */
function onSearchKey (event) {
    if (event.key === 'Escape') {
        event.preventDefault()
        if (nodes.search.value) {
            nodes.search.value = ''
            state = { ...state, search: '' }
            saveSession()
            syncControls()
            reload()
        } else {
            nodes.search.blur()
        }
        return
    }

    if (event.key === 'ArrowDown') {
        event.preventDefault()
        nodes.search.blur()
        moveActiveTo(0)
    }
}

function onHashChange () {
    const section = normalizeSection(location.hash)
    if (section === state.section) return
    state = { ...state, section }
    activeId = null
    saveSession()
    reload()
}

// ---------------------------------------------------------------------------
// Loading and rendering
// ---------------------------------------------------------------------------

/**
 * @param {{keepScroll?: boolean}} [options]
 */
async function reload ({ keepScroll = false } = {}) {
    const run = ++queryToken
    chunks = new Map()
    rendered = { start: -1, end: -1 }

    try {
        const data = await rpc('list:query', {
            ...toQuery(state, { offset: 0, limit: PAGE_SIZE }),
            locale: currentLang(),
        })
        if (run !== queryToken) return

        total = Number(data?.total) || 0
        counts = data?.counts ?? counts
        chunks.set(0, Array.isArray(data?.items) ? data.items : [])
        hideError()

        if (!keepScroll) nodes.listScroll.scrollTop = 0

        syncControls()
        renderTabs()
        renderCount()
        renderEmpty()
        await refreshFolders()
        await render()
    } catch (error) {
        if (run !== queryToken) return
        showError(error)
    }
}

async function render () {
    if (nodes.errorBanner.dataset.kind === 'error') return

    const win = computeWindow({
        total,
        scrollTop:      nodes.listScroll.scrollTop,
        viewportHeight: nodes.listScroll.clientHeight,
        rowHeight,
    })

    nodes.listSpacer.style.height = `${win.totalHeight}px`

    if (win.count === 0) {
        clear(nodes.listRows)
        rendered = { start: 0, end: 0 }
        return
    }

    if (win.start === rendered.start && win.end === rendered.end) {
        paintActive()
        return
    }

    const run = queryToken
    rendered = { start: win.start, end: win.end }

    const ready = await ensureWindow(win.start, win.end, run)
    if (!ready || run !== queryToken) return
    if (rendered.start !== win.start || rendered.end !== win.end) return

    drawRows(win)
}

/**
 * Fetch every page that covers the window; a page is at most `PAGE_SIZE`
 * records, so one answer stays well below the message size limit.
 * @param {number} start
 * @param {number} end
 * @param {number} run
 * @returns {Promise<boolean>}
 */
async function ensureWindow (start, end, run) {
    for (const range of chunkRanges(start, end, PAGE_SIZE)) {
        if (chunks.has(range.offset)) continue
        try {
            const data = await rpc('list:query', { ...toQuery(state, range), locale: currentLang() })
            if (run !== queryToken) return false
            chunks.set(range.offset, Array.isArray(data?.items) ? data.items : [])
        } catch (error) {
            if (run !== queryToken) return false
            showError(error)
            return false
        }
    }
    return true
}

/**
 * Folder names and counts of the current section. The list is derived from
 * records; the option for the active filter is kept even at count 0, so the
 * page never jumps to another filter on its own.
 * @param {Array<{name: string, count: number}>} folders
 */
function renderFolderOptions (folders) {
    const names = Array.isArray(folders) ? folders.map(folder => folder.name) : []
    if (state.folder !== null && state.folder !== '' && !names.includes(state.folder)) {
        folders = [...folders, { name: state.folder, count: 0 }]
    }

    const options = [
        el('option', { value: folderSelectValue(null), text: t('archive_filter_folder_all') }),
        el('option', {
            value: folderSelectValue(''),
            text: t('archive_filter_folder_none'),
        }),
    ]
    for (const folder of folders) {
        options.push(el('option', {
            value: folderSelectValue(folder.name),
            text: t('archive_folder_option', { name: folder.name, count: folder.count }),
        }))
    }
    nodes.filterFolder.replaceChildren(fragment(options))
    nodes.filterFolder.value = folderSelectValue(state.folder)

    const dataOptions = (Array.isArray(folders) ? folders : []).map(folder => el('option', { value: folder.name }))
    nodes.folderOptions.replaceChildren(fragment(dataOptions))
}

async function refreshFolders () {
    try {
        const data = await rpc('folders:list', { section: state.section, locale: currentLang() })
        renderFolderOptions(data?.folders ?? [])
    } catch {
        // The list keeps working; the filter simply shows the options it has.
    }
}

/**
 * @param {number} index
 * @returns {any|null}
 */
function itemAt (index) {
    if (index < 0 || index >= total) return null
    const offset = Math.floor(index / PAGE_SIZE) * PAGE_SIZE
    const chunk = chunks.get(offset)
    if (!chunk) return null
    return chunk[index - offset] ?? null
}

/**
 * @param {string} id
 * @returns {any|null}
 */
function findItem (id) {
    for (const chunk of chunks.values()) {
        const found = chunk.find(item => item.id === id)
        if (found) return found
    }
    return null
}

/**
 * @param {{start: number, end: number, offsetY: number}} win
 */
function drawRows (win) {
    const rows = []
    for (let index = win.start; index < win.end; index += 1) {
        const item = itemAt(index)
        if (item) rows.push(createRow(item))
    }

    nodes.listRows.style.transform = `translateY(${win.offsetY}px)`
    nodes.listRows.replaceChildren(fragment(rows))
    paintActive()
    paintSelection()
}

/**
 * @param {any} item
 * @returns {HTMLElement}
 */
function createRow (item) {
    const title = el('a', {
        class: 'rl-row-title',
        href:  item.url,
        attrs: { 'aria-label': item.title || item.url },
    })
    appendHighlighted(title, item.title || item.url, state.search)

    const urlLabel = el('span', { class: 'rl-row-url', title: item.url })
    appendHighlighted(urlLabel, displayUrl(item.url), state.search)

    const meta = el('div', { class: 'rl-row-meta' }, [urlLabel])

    const folder = itemFolder(item)
    if (folder !== '') {
        const chip = el('span', { class: 'rl-row-folder', title: folder })
        appendHighlighted(chip, folder, state.search)
        meta.append(chip)
    }

    const saved = el('span', {
        class: 'rl-row-date',
        text:  relativeLabel(item.createdAt),
        title: exactTime(item.createdAt),
    })
    meta.append(saved)
    const minutes = minutesLeft(item)
    if (minutes !== null) meta.append(el('span', { class: 'rl-row-date', text: t('row_minutes', { n: minutes }) }))

    const percent = progressPercent(item)
    const progress = el('span', {
        class: `rl-row-progress${item.progress?.video ? ' is-video' : ''}`,
        text:  percent === null ? '—' : `${Math.round(percent)}%`,
        title: percent === null ? t('popup_progress_unavailable') : '',
    })

    const storage = archiveStorageBadge(item, t)
    const badge = el('span', {
        class:   'rl-badge',
        dataset: { state: storage.state },
        text:    storage.text,
        title:   reasonText(item),
    })

    const row = el('div', {
        class:   'rl-archive-row',
        dataset: { id: item.id },
        attrs:   { role: 'listitem' },
        on: {
            click: () => {
                activeId = item.id
                paintActive()
            },
        },
    }, [
        el('input', {
            class: 'rl-select',
            type: 'checkbox',
            attrs: {
                'aria-label': checkboxLabel(item, t),
                'data-select': item.id,
                ...(isSelected(selection, item.id) ? { checked: 'checked' } : {}),
            },
        }),
        el('img', {
            class: 'rl-row-favicon',
            attrs: { alt: '', loading: 'lazy', src: faviconUrl(item.url, 16) },
            on: {
                error: event => {
                    const image = /** @type {HTMLImageElement} */ (event.currentTarget)
                    const fallback = letterUrl(item.url)
                    if (!image.src.startsWith('data:')) image.src = fallback
                },
            },
        }),
        el('div', { class: 'rl-row-main' }, [title, meta]),
        progress,
        badge,
        rowActions(item),
    ])

    return row
}

/**
 * @param {any} item
 * @returns {HTMLElement}
 */
function rowActions (item) {
    const buttons = []

    buttons.push(actionButton(item, 'pin', item.pinned ? t('popup_action_unpin') : t('popup_action_pin')))
    buttons.push(actionButton(item, 'folder', t('archive_folder')))
    buttons.push(actionButton(item, 'rename', t('action_rename')))

    if (item.status === 'inbox') {
        buttons.push(actionButton(item, 'archive', t('popup_action_archive')))
        buttons.push(actionButton(item, 'trash', t('popup_action_trash')))
    } else if (item.status === 'archived') {
        buttons.push(actionButton(item, 'restore', t('popup_action_unarchive')))
        buttons.push(actionButton(item, 'trash', t('popup_action_trash')))
    } else {
        buttons.push(actionButton(item, 'restore', t('popup_action_restore')))
        buttons.push(actionButton(item, 'delete-forever', t('popup_action_delete_forever')))
    }

    return el('div', { class: 'rl-row-actions' }, buttons)
}

/**
 * @param {any} item
 * @param {string} action
 * @param {string} label
 * @returns {HTMLElement}
 */
function actionButton (item, action, label) {
    return el('button', {
        type:    'button',
        class:   'rl-action',
        text:    label,
        dataset: { action, id: item.id },
        attrs:   { 'aria-label': label },
    })
}

/**
 * @param {Element} element
 * @param {string} text
 * @param {string} query
 */
function appendHighlighted (element, text, query) {
    const value = String(text ?? '')
    if (!String(query ?? '').trim()) {
        element.textContent = value
        return
    }

    for (const segment of splitMatches(value, query)) {
        if (segment.match) element.append(el('mark', { text: segment.text }))
        else element.append(segment.text)
    }
}

function paintActive () {
    for (const row of nodes.listRows.children) {
        row.classList.toggle('is-active', row.getAttribute('data-id') === activeId)
    }
}

function scheduleRender () {
    if (scrollQueued) return
    scrollQueued = true
    requestAnimationFrame(() => {
        scrollQueued = false
        render()
    })
}

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------

/**
 * @param {KeyboardEvent} event
 */
function onKeyDown (event) {
    const target = /** @type {HTMLElement|null} */ (event.target)
    if (target?.closest?.('button, a, select, dialog')) return

    const result = reduceKeys(keyState, event, {
        vimEnabled:   settings.vimEnabled !== false,
        physicalKeys: Boolean(settings.physicalKeys),
    })
    keyState = result.state
    if (!result.action) return

    event.preventDefault()
    runAction(result.action)
}

/**
 * @param {string} action
 */
function runAction (action) {
    switch (action) {
        case 'next': return moveActive(1)
        case 'prev': return moveActive(-1)
        case 'first': return moveActiveTo(0)
        case 'last': return moveActiveTo(total - 1)
        case 'open': return openItem(activeId)
        case 'open-new': return openItem(activeId, 'new-active')
        case 'open-background': return openItem(activeId, 'background')
        case 'archive': return setStatus(activeId, 'archived')
        case 'trash': return setStatus(activeId, 'trashed')
        case 'undo': return undoLast()
        case 'copy': return copyActive()
        case 'pin': return togglePin()
        case 'search':
            nodes.search.focus()
            nodes.search.select()
            return
        case 'open-archive':
        case 'help': {
            const target = archiveRoute(action)
            if (target) location.href = target
            return
        }
        case 'settings':
            location.href = '../options/options.html'
            return
        case 'escape':
            return clearSearch()
        default:
    }
}

/**
 * @param {number} delta
 */
async function moveActive (delta) {
    const current = activeId === null ? -1 : indexOfId(activeId)
    if (current === -1) return moveActiveTo(delta > 0 ? 0 : total - 1)
    return moveActiveTo(current + delta)
}

/**
 * @param {number} index
 */
async function moveActiveTo (index) {
    if (total === 0) return
    const target = Math.min(total - 1, Math.max(0, index))
    const run = queryToken

    const offset = Math.floor(target / PAGE_SIZE) * PAGE_SIZE
    if (!chunks.has(offset)) {
        const ready = await ensureWindow(target, target + 1, run)
        if (!ready) return
    }

    const item = itemAt(target)
    if (!item) return

    activeId = item.id
    scrollToIndex(target)
    await render()
    paintActive()
}

/**
 * @param {number} index
 */
function scrollToIndex (index) {
    const box = nodes.listScroll
    const top = index * rowHeight
    const bottom = top + rowHeight

    if (top < box.scrollTop) box.scrollTop = top
    else if (bottom > box.scrollTop + box.clientHeight) {
        box.scrollTop = bottom - box.clientHeight
    }
}

/**
 * @param {string} id
 * @returns {number}
 */
function indexOfId (id) {
    for (const [offset, chunk] of chunks) {
        const index = chunk.findIndex(item => item.id === id)
        if (index !== -1) return offset + index
    }
    return -1
}

function clearSearch () {
    if (nodes.search.value) {
        nodes.search.value = ''
        state = { ...state, search: '' }
        saveSession()
        syncControls()
        reload()
        return
    }
    if (document.activeElement === nodes.search) nodes.search.blur()
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * @param {MouseEvent} event
 */
function onListClick (event) {
    const target = /** @type {HTMLElement|null} */ (event.target)
    if (!target) return

    const box = target.closest('input[data-select]')
    if (box) {
        const id = /** @type {HTMLInputElement} */ (box).dataset.select ?? ''
        const visible = []
        for (let index = 0; index < total; index += 1) {
            const item = itemAt(index)
            if (item) visible.push(item.id)
        }
        selection = toggleSelection(selection, id, visible, { range: event.shiftKey })
        paintSelection()
        rerenderRows()
        return
    }

    const button = target.closest('button[data-action]')
    if (button) {
        event.preventDefault()
        event.stopPropagation()
        perform(/** @type {HTMLElement} */ (button).dataset)
        return
    }

    const row = target.closest('.rl-archive-row')
    if (!row) return

    const link = target.closest('a.rl-row-title')
    if (!link) {
        activeId = /** @type {HTMLElement} */ (row).dataset.id ?? null
        paintActive()
        return
    }

    event.preventDefault()
    const id = /** @type {HTMLElement} */ (row).dataset.id
    const background = event.button === 1 || event.altKey
    const mode = background ? 'background'
        : event.ctrlKey || event.metaKey ? 'new-active' : undefined
    openItem(id, mode)
}

/**
 * @param {DOMStringMap} action
 */
function perform (action) {
    const id = action.id
    if (!id) return

    switch (action.action) {
        case 'archive': return setStatus(id, 'archived')
        case 'restore': return setStatus(id, 'inbox')
        case 'trash': return setStatus(id, 'trashed')
        case 'delete-forever': return askDelete(id)
        case 'pin': return togglePin(id)
        case 'folder': return openFolder([id])
        case 'rename': return openRename(id)
        default:
    }
}

/**
 * @param {string} id
 * @param {string} [mode]
 */
async function openItem (id, mode) {
    if (!id) return
    try {
        await rpc('item:open', { id, mode: mode ?? settings.openMode })
    } catch (error) {
        showError(error)
    }
}

/**
 * @param {string|null} id
 * @param {string} status
 */
async function setStatus (id, status) {
    if (!id) return
    try {
        await rpc('item:set-status', { id, status })
        await reload({ keepScroll: true })
    } catch (error) {
        showError(error)
    }
}

async function undoLast () {
    try {
        await rpc('item:undo')
        await reload({ keepScroll: true })
    } catch (error) {
        showError(error)
    }
}

async function copyActive () {
    const item = activeId ? findItem(activeId) : null
    if (!item) return
    try {
        await navigator.clipboard.writeText(item.url)
    } catch {
        // The clipboard may be unavailable; nothing else is lost.
    }
}

async function togglePin (id = activeId) {
    const item = id ? findItem(id) : null
    if (!item) return
    try {
        await rpc('item:update', { id: item.id, patch: { pinned: !item.pinned } })
        await reload({ keepScroll: true })
    } catch (error) {
        showError(error)
    }
}

/**
 * The one-field dialog. Saving an empty or unchanged value does nothing.
 * @param {{heading: string, value: string, maxLength: number, save: (value: string) => Promise<void>}} options
 */
function askText ({ heading, value, maxLength, save }) {
    const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('titleDialog'))
    const input = /** @type {HTMLInputElement} */ (document.getElementById('titleInput'))
    const title = /** @type {HTMLElement} */ (dialog.querySelector('h2'))
    title.textContent = heading
    input.maxLength = maxLength
    input.value = value
    dialog.returnValue = ''
    dialog.onclose = async () => {
        const next = input.value.trim()
        if (dialog.returnValue !== 'save' || !next || next === value) return
        try {
            await save(next)
        } catch (error) {
            showError(error)
        }
    }
    dialog.showModal()
    input.select()
}

/** @param {string} id */
function openRename (id) {
    const item = findItem(id)
    if (!item) return
    askText({
        heading: t('action_rename'),
        value: item.title,
        maxLength: 500,
        save: async title => {
            await rpc('item:update', { id, patch: { title } })
            await reload({ keepScroll: true })
        },
    })
}

/** @param {string} from @param {string} to */
async function moveFolder (from, to) {
    await rpc('folders:rename', { from, to })
    state = { ...state, folder: to === '' ? null : normalizeFolder(to) }
    saveSession()
    syncControls()
    await reload()
}

function openFolderRename () {
    const from = state.folder
    if (!from) return
    askText({ heading: t('folder_rename'), value: from, maxLength: 64, save: to => moveFolder(from, to) })
}

function askFolderDelete () {
    const from = state.folder
    if (!from) return
    confirmAction = () => moveFolder(from, '').catch(showError)
    openConfirm(`${t('folder_delete')}: ${from}`, t('folder_delete_confirm'))
}

/**
 * Open the folder dialog for one record or a bulk selection. Records that
 * already share a folder get it pre-filled; a mixed selection starts empty.
 * @param {string[]} ids
 */
function openFolder (ids) {
    if (ids.length === 0) return

    const items = ids.map(findItem).filter(Boolean)
    folderTargets = [...new Set(ids)]
    const first = items.length > 0 ? itemFolder(items[0]) : ''
    const common = items.length === folderTargets.length && items.every(item => itemFolder(item) === first)
        ? first
        : ''

    nodes.folderHint.textContent = t('archive_folder_hint')
    nodes.folderInput.value = common
    nodes.folderInput.setCustomValidity('')
    nodes.folderDialog.returnValue = ''
    nodes.folderDialog.showModal()
    nodes.folderInput.focus()
}

/**
 * Move every target to the same folder. A failed record does not roll back the
 * successful ones; the count is reported and the list is reloaded from storage,
 * so what is on screen is always what was actually written.
 * @param {string[]} ids
 * @param {string} folder
 */
async function saveFolder (ids, folder) {
    let failed = 0
    for (const id of ids) {
        try {
            await rpc('item:update', { id, patch: { folder } })
        } catch {
            failed += 1
        }
    }

    await reload({ keepScroll: true })

    const summary = folderMoveSummary(ids.length, failed)
    if (summary) {
        // A delayed `items:changed` reload would hide the notice immediately.
        clearTimeout(refreshTimer)
        refreshTimer = 0
        showNotice(t(summary.key, summary.params))
    }
}

function rerenderRows () {
    rendered = { start: -1, end: -1 }
    void render()
}

function paintSelection () {
    const count = selectionCount(selection)
    nodes.bulkBar.hidden = count === 0
    nodes.bulkCount.textContent = t('archive_selected', { n: count })

    for (const box of nodes.listRows.querySelectorAll('input[data-select]')) {
        const input = /** @type {HTMLInputElement} */ (box)
        input.checked = isSelected(selection, input.dataset.select ?? '')
    }
}

/**
 * @param {string} action
 */
async function runBulk (action) {
    const ids = [...selection.selected]
    if (ids.length === 0) return

    try {
        if (action === 'export') {
            const data = await rpc('export:json', { ids })
            downloadText(String(data?.json ?? ''), String(data?.filename ?? 'read-later.json'), 'application/json')
            return
        }

        if (action === 'delete') {
            askBulkDelete(ids)
            return
        }

        if (action === 'folder') {
            openFolder(ids)
            return
        }

        const status = action === 'archive' ? 'archived' : action === 'restore' ? 'inbox' : 'trashed'
        for (const id of ids) {
            await rpc('item:set-status', { id, status })
        }
        selection = clearSelection()
        await reload({ keepScroll: true })
    } catch (error) {
        showError(error)
    }
}

/**
 * @param {string[]} ids
 */
function askBulkDelete (ids) {
    confirmAction = async () => {
        try {
            await rpc('item:delete-forever', { ids, confirm: true })
            selection = clearSelection()
            await reload()
        } catch (error) {
            showError(error)
        }
    }
    openConfirm(t('confirm_delete_forever_title'), t('archive_delete_forever_confirm'))
}

/**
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
 * Empty the whole trash, not only the records older than `trashDays`.
 */
function askClearTrash () {
    confirmAction = async () => {
        try {
            await rpc('trash:purge', { confirm: true })
            activeId = null
            selection = clearSelection()
            await reload()
        } catch (error) {
            showError(error)
        }
    }

    openConfirm(t('confirm_clear_trash_title'), t('archive_clear_trash_confirm'))
}

/**
 * @param {string} id
 */
function askDelete (id) {
    const item = findItem(id)
    if (!item) return

    confirmAction = async () => {
        try {
            await rpc('item:delete-forever', { ids: [id], confirm: true })
            if (activeId === id) activeId = null
            await reload()
        } catch (error) {
            showError(error)
        }
    }

    openConfirm(t('confirm_delete_forever_title'), t('archive_delete_forever_confirm'))
}

/**
 * @param {string} title
 * @param {string} message
 */
function openConfirm (title, message) {
    nodes.confirmTitle.textContent = title
    nodes.confirmMessage.textContent = message
    nodes.confirmDialog.returnValue = ''
    nodes.confirmDialog.showModal()
}

function onConfirmClose () {
    const action = confirmAction
    confirmAction = null
    if (nodes.confirmDialog.returnValue === 'confirm' && action) action()
}

// ---------------------------------------------------------------------------
// Chrome events
// ---------------------------------------------------------------------------

/**
 * @param {any} message
 */
function onRuntimeMessage (message) {
    if (message?.type !== 'items:changed') return

    clearTimeout(refreshTimer)
    refreshTimer = window.setTimeout(() => {
        refreshTimer = 0
        reload({ keepScroll: true })
    }, REFRESH_DEBOUNCE_MS)
}

// ---------------------------------------------------------------------------
// Chrome RPC
// ---------------------------------------------------------------------------

/**
 * @param {string} type
 * @param {object} [payload]
 * @returns {Promise<any>}
 */
async function rpc (type, payload = {}) {
    const response = await chrome.runtime.sendMessage({ type, payload })
    if (!response) throw new Error(t('error_generic'))
    if (response.ok !== true) {
        const error = new Error(response.message || t('error_generic'))
        Object.assign(error, { code: response.code })
        throw error
    }
    return response.data
}

// ---------------------------------------------------------------------------
// Chrome-free helpers
// ---------------------------------------------------------------------------

function syncControls () {
    nodes.sort.value = state.sort
    nodes.filterType.value = state.type
    nodes.filterProgress.value = state.progress
    nodes.filterSource.value = state.source
    nodes.filterDate.value = state.date
    nodes.filterTime.value = state.time
    nodes.filterFolder.value = folderSelectValue(state.folder)
    for (const id of ['renameFolder', 'deleteFolder']) {
        const button = document.getElementById(id)
        if (button) button.hidden = !state.folder
    }

    if (document.activeElement !== nodes.search) nodes.search.value = state.search

    nodes.sortDir.textContent = state.dir === 'asc' ? '↑' : '↓'
    nodes.sortDir.dataset.dir = state.dir
    nodes.sortDir.setAttribute(
        'aria-label',
        state.dir === 'asc' ? t('archive_sort_dir_asc') : t('archive_sort_dir_desc')
    )

    nodes.resetFilters.hidden = !isFiltered(state)
}

function renderTabs () {
    const tabs = sectionTabs(counts, state.section)

    nodes.tabs.replaceChildren(fragment(tabs.map(tab => el('a', {
        class: 'rl-tab',
        href:  tab.href,
        attrs: tab.active ? { 'aria-current': 'true' } : {},
    }, [
        el('span', { text: t(tab.labelKey) }),
        el('span', { class: 'rl-tab-count', text: formatNumber(tab.count) }),
    ]))))
}

function renderCount () {
    const label = t(SECTION_LABEL_KEYS[state.section] ?? 'archive_tab_inbox')
    nodes.count.textContent = t('archive_total', { n: formatNumber(total) })
    nodes.clearTrash.hidden = state.section !== 'trashed' || total === 0
    document.title = `${label} (${formatNumber(total)}) · Read Later`
}

function renderEmpty () {
    const empty = describeEmpty(state, total)

    nodes.emptyState.hidden = empty === null || nodes.errorBanner.dataset.kind === 'error'
    if (!empty) return

    nodes.emptyTitle.textContent = t(empty.titleKey)
    nodes.emptyMessage.hidden = !empty.messageKey
    nodes.emptyMessage.textContent = empty.messageKey ? t(empty.messageKey) : ''
    nodes.emptyReset.hidden = !empty.canReset
}

/**
 * @param {any} error
 */
function showError (error) {
    nodes.errorBanner.hidden = false
    nodes.errorBanner.dataset.kind = 'error'
    nodes.retry.hidden = false
    nodes.errorText.textContent = error?.message || t('error_storage')
    nodes.emptyState.hidden = true
    clear(nodes.listRows)
    nodes.listSpacer.style.height = '0px'
    rendered = { start: 0, end: 0 }
}

/**
 * A non-blocking message: the list stays usable and scrollable.
 * @param {string} message
 */
function showNotice (message) {
    nodes.errorBanner.hidden = false
    nodes.errorBanner.dataset.kind = 'notice'
    nodes.retry.hidden = true
    nodes.errorText.textContent = message
}

function hideError () {
    nodes.errorBanner.hidden = true
    delete nodes.errorBanner.dataset.kind
    nodes.retry.hidden = false
}

function readSession () {
    try {
        const raw = globalThis.sessionStorage?.getItem(SESSION_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
        return null
    }
}

function saveSession () {
    try {
        globalThis.sessionStorage?.setItem(SESSION_KEY, JSON.stringify(state))
    } catch {
        // Session storage can be full or blocked; the page still works.
    }
}

function readRowHeight () {
    const value = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--rl-row-height')
    )
    return Number.isFinite(value) && value > 0 ? value : 64
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatNumber (value) {
    return new Intl.NumberFormat(currentLang()).format(Number(value) || 0)
}

/**
 * @param {string} raw
 * @returns {string}
 */
function displayUrl (raw) {
    try {
        const url = new URL(raw)
        const path = url.pathname === '/' ? '' : `${url.pathname}${url.search}`
        return `${url.hostname.replace(/^www\./i, '')}${path}`
    } catch {
        return String(raw ?? '')
    }
}

/**
 * @param {number} at
 * @returns {string}
 */
function relativeLabel (at) {
    const diff = Date.now() - (Number(at) || 0)
    if (!Number.isFinite(diff) || diff < 60000) return t('time_just_now')

    const minutes = Math.floor(diff / 60000)
    if (minutes < 60) return t('time_minutes_ago', { n: minutes })

    const hours = Math.floor(minutes / 60)
    if (hours < 24) return t('time_hours_ago', { n: hours })

    return t('time_days_ago', { n: Math.floor(hours / 24) })
}

/**
 * @param {number} at
 * @returns {string}
 */
function exactTime (at) {
    try {
        return new Intl.DateTimeFormat(currentLang(), {
            dateStyle: 'medium',
            timeStyle: 'short',
        }).format(new Date(at))
    } catch {
        return ''
    }
}
