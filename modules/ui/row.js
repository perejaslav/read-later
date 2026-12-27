// @ts-check

import { itemFolder, minutesLeft, progressPercent } from '../domain/item.js'
import { el } from './dom.js'
import { faviconUrl, letterUrl } from './favicon.js'
import { t } from './i18n.js'

/**
 * One line of the reading list.
 *
 * `rowModel` is the part that can be tested without a document: it turns a
 * record into the words and numbers the row shows. `renderRow` builds the
 * nodes from that model; data only ever reaches `textContent` and attributes.
 *
 * @typedef {import('../domain/item.js').Item} Item
 * @typedef {(key: string, params?: Record<string, unknown>) => string} Translate
 * @typedef {'archive'|'trash'|'copy'|'pin'|'folder'|'rename'} RowAction
 * @typedef {Object} RowModel
 * @property {string} id
 * @property {string} url
 * @property {string} title
 * @property {string} domain
 * @property {string} folder
 * @property {string} savedText
 * @property {string} savedExact
 * @property {string} savedIso
 * @property {string} minutesText
 * @property {string} progressText
 * @property {number|null} progressValue
 * @property {string} progressLabel
 * @property {string} storageText
 * @property {'local'|'pending'|'synced'|'error'} storageState
 * @property {string} faviconUrl
 * @property {boolean} pinned
 */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * Relative age in the words the dictionaries already have.
 * @param {number} timestamp
 * @param {number} [now]
 * @param {Translate} [translate]
 * @returns {string}
 */
export function relativeTime (timestamp, now = Date.now(), translate = t) {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return ''

    const age = Math.max(0, now - timestamp)
    if (age < MINUTE) return translate('time_just_now')
    if (age < HOUR) return translate('time_minutes_ago', { n: Math.floor(age / MINUTE) })
    if (age < DAY) return translate('time_hours_ago', { n: Math.floor(age / HOUR) })
    return translate('time_days_ago', { n: Math.floor(age / DAY) })
}

/**
 * A percentage, or a dash when the record has no progress at all. Zero is a
 * real value and stays `0%`; only `null` becomes `—`.
 * @param {number|null|undefined} percent
 * @returns {string}
 */
export function formatProgress (percent) {
    if (typeof percent !== 'number' || !Number.isFinite(percent)) return '—'
    const clamped = Math.min(100, Math.max(0, percent))
    return `${Math.round(clamped)}%`
}

/**
 * @param {Item} item
 * @returns {'local'|'pending'|'synced'|'error'}
 */
export function storageState (item) {
    if (!item || item.localOnly) return 'local'
    const state = item.syncState
    if (state === 'synced' || state === 'pending' || state === 'error') return state
    return 'local'
}

/**
 * «Локально», «Ожидает синхронизации», «В хранилище Chrome Sync», «Ошибка».
 * @param {Item} item
 * @param {Translate} [translate]
 * @returns {string}
 */
export function storageLabel (item, translate = t) {
    const state = storageState(item)
    if (state === 'synced') return translate('status_synced')
    if (state === 'pending') return translate('status_pending')
    if (state === 'error') return translate('status_error')
    return translate('status_local')
}

/**
 * Exact time for the tooltip of the relative date.
 * @param {number} timestamp
 * @returns {string}
 */
export function exactTime (timestamp) {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return ''
    try {
        return new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    } catch {
        return new Date(timestamp).toISOString()
    }
}

/**
 * Everything the row displays, without touching the DOM.
 * @param {Item} item
 * @param {{now?: number, translate?: Translate}} [options]
 * @returns {RowModel}
 */
export function rowModel (item, { now = Date.now(), translate = t } = {}) {
    const percent = progressPercent(item)
    const value = percent === null ? null : Math.round(percent)
    const createdAt = Number(item.createdAt)

    return {
        id: String(item.id ?? ''),
        url: String(item.url ?? ''),
        title: String(item.title ?? '').trim() || translate('state_untitled'),
        domain: String(item.domain ?? '').trim() || translate('row_domain_unknown'),
        folder: itemFolder(item),
        savedText: relativeTime(createdAt, now, translate),
        savedExact: exactTime(createdAt),
        savedIso: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : '',
        minutesText: minutesLeft(item) === null ? '' : translate('row_minutes', { n: minutesLeft(item) }),
        progressText: formatProgress(percent),
        progressValue: value,
        progressLabel: percent === null
            ? translate('popup_progress_unavailable')
            : formatProgress(percent),
        storageText: storageLabel(item, translate),
        storageState: storageState(item),
        faviconUrl: String(item.url ?? '') === '' ? letterUrl('') : faviconUrl(String(item.url), 32),
        pinned: item.pinned === true,
    }
}

/**
 * A local stroke icon. The paths are part of the source; nothing is fetched.
 * @type {Record<string, string[]>}
 */
const ICONS = {
    folder: ['M2 4h5l1.5 2H14v7H2z', 'M2 6h6.5'],
    archive: [
        'M2.5 3.5h11v2.5h-11z',
        'M3.5 6v6.5h9V6',
        'M6.5 8.5h3',
    ],
    trash: [
        'M3 4.5h10',
        'M6 4.5V3h4v1.5',
        'M4.5 4.5l.6 8.5h5.8l.6-8.5',
        'M6.6 7v4',
        'M9.4 7v4',
    ],
    copy: [
        'M5.5 5.5h7v7h-7z',
        'M3.5 10.5v-7h7',
    ],
    rename: [
        'M3 13l.7-3L11 2.7 13.3 5 6 12.3z',
        'M9.6 4.1l2.3 2.3',
    ],
    pin: [
        'M9.8 2.2l4 4-1.6.7-1 1-1.4 3.6-1.7-1.7-3.1 3.1-.7-.7 3.1-3.1-1.7-1.7 3.6-1.4 1-1z',
    ],
}

/**
 * @param {string} name
 * @returns {SVGElement}
 */
function icon (name) {
    const namespace = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(namespace, 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', '16')
    svg.setAttribute('height', '16')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    svg.setAttribute('class', 'rl-icon')

    for (const d of ICONS[name] ?? []) {
        const path = document.createElementNS(namespace, 'path')
        path.setAttribute('d', d)
        path.setAttribute('fill', 'none')
        path.setAttribute('stroke', 'currentColor')
        path.setAttribute('stroke-width', '1.4')
        path.setAttribute('stroke-linecap', 'round')
        path.setAttribute('stroke-linejoin', 'round')
        svg.appendChild(path)
    }

    return svg
}

/**
 * @param {RowAction} name
 * @param {string} label
 * @param {(action: RowAction, event: MouseEvent) => void} [onAction]
 * @returns {HTMLButtonElement}
 */
function actionButton (name, label, onAction) {
    const button = /** @type {HTMLButtonElement} */ (el('button', {
        class: 'rl-row-action',
        type: 'button',
        title: label,
        dataset: { action: name },
        attrs: { 'aria-label': label, tabindex: '-1' },
    }, []))
    button.appendChild(icon(name))
    button.addEventListener('click', event => {
        event.stopPropagation()
        if (onAction) onAction(name, /** @type {MouseEvent} */ (event))
    })
    return button
}

/**
 * Build one row. The action slot is always in the layout, so revealing the
 * buttons on hover or focus moves nothing.
 * @param {Item} item
 * @param {{now?: number, translate?: Translate, onAction?: (action: RowAction, item: Item) => void, checked?: boolean, onCheck?: (item: Item, checked: boolean) => void}} [options]
 * @returns {HTMLElement}
 */
export function renderRow (item, { now = Date.now(), translate = t, onAction, checked = false, onCheck } = {}) {
    const model = rowModel(item, { now, translate })

    const favicon = /** @type {HTMLImageElement} */ (el('img', {
        class: 'rl-row-favicon',
        attrs: {
            src: model.faviconUrl,
            width: '16',
            height: '16',
            alt: '',
            'aria-hidden': 'true',
            loading: 'lazy',
            decoding: 'async',
        },
    }, []))
    favicon.addEventListener('error', () => {
        favicon.src = letterUrl(model.url)
    })

    const title = el('span', {
        class: 'rl-row-title',
        text: model.title,
        title: model.title,
    }, [])

    const meta = el('div', { class: 'rl-row-meta' }, [
        el('span', { class: 'rl-row-domain', text: model.domain, title: model.domain }, []),
        el('time', {
            class: 'rl-row-date',
            text: model.savedText,
            title: model.savedExact,
            attrs: { datetime: model.savedIso },
        }, []),
        ...(model.minutesText ? [el('span', { class: 'rl-row-date', text: model.minutesText }, [])] : []),
        el('span', {
            class: `rl-row-storage rl-row-storage--${model.storageState}`,
            text: model.storageText,
            title: model.storageText,
        }, []),
    ])

    const checkbox = /** @type {HTMLInputElement} */ (el('input', {
        class: 'rl-row-check', type: 'checkbox',
        attrs: { 'aria-label': translate('popup_select_item', { title: model.title }), tabindex: '-1' },
    }, []))
    checkbox.checked = checked
    checkbox.addEventListener('click', event => event.stopPropagation())
    checkbox.addEventListener('change', () => onCheck?.(item, checkbox.checked))

    const body = el('div', { class: 'rl-row-body' }, [
        checkbox,
        favicon,
        el('div', { class: 'rl-row-text' }, [title, meta]),
        el('span', {
            class: `rl-row-progress${model.progressValue === null ? ' rl-row-progress--empty' : ''}`,
            text: model.progressText,
            title: model.progressLabel,
            attrs: { 'aria-label': model.progressLabel },
        }, []),
    ])

    const labels = {
        archive: translate('popup_action_archive'),
        trash: translate('popup_action_trash'),
        copy: translate('popup_action_copy'),
        pin: model.pinned ? translate('popup_action_unpin') : translate('popup_action_pin'),
    }

    const handleAction = onAction
        ? /** @type {(action: RowAction, event: MouseEvent) => void} */ (
            action => onAction(action, item)
        )
        : undefined

    const actions = el('div', {
        class: 'rl-row-actions',
        attrs: { role: 'group', 'aria-label': model.title },
    }, [
        actionButton('pin', labels.pin, handleAction),
        actionButton('copy', labels.copy, handleAction),
        actionButton('rename', translate('action_rename'), handleAction),
        actionButton('archive', labels.archive, handleAction),
        actionButton('trash', labels.trash, handleAction),
    ])

    const folder = actionButton('folder', translate('popup_move_heading'), handleAction)
    folder.title = model.folder ? `${translate('popup_move_heading')}: ${model.folder}` : translate('popup_move_heading')
    folder.setAttribute('aria-label', folder.title)
    // A named folder is a labelled chip; without one the button is just another icon.
    if (model.folder) {
        folder.classList.add('rl-row-folder-button')
        folder.appendChild(el('span', { class: 'rl-row-folder', text: model.folder }, []))
    } else {
        actions.prepend(folder)
    }

    return el('li', {
        class: 'rl-row',
        id: `rl-row-${model.id}`,
        role: 'option',
        title: model.title,
        dataset: { id: model.id, pinned: model.pinned ? 'true' : 'false' },
        attrs: { 'aria-selected': 'false', 'aria-label': `${model.title}. ${model.domain}. ${model.savedText}` },
    }, [body, el('div', { class: 'rl-row-controls' }, model.folder ? [folder, actions] : [actions])])
}

/**
 * Mark a row as the current one. Only the selected row's action buttons join
 * the tab order, so Tab does not walk through four buttons per record.
 * @param {HTMLElement} row
 * @param {boolean} selected
 */
export function setRowSelected (row, selected) {
    row.setAttribute('aria-selected', selected ? 'true' : 'false')
    row.classList.toggle('is-selected', selected)
    for (const button of row.querySelectorAll('.rl-row-action, .rl-row-check')) {
        button.setAttribute('tabindex', selected ? '0' : '-1')
    }
}
