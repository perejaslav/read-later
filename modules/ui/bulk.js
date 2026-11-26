// @ts-check

/**
 * Selection for the archive's bulk actions. Pure: the page keeps one of these
 * objects, every gesture returns a new one, and the payload sent to the worker
 * is only the ids of the records that exist on the visible page.
 *
 * @typedef {{selected: string[], anchor: string|null}} Selection
 * @typedef {'archive'|'restore'|'trash'|'delete'|'export'} BulkAction
 * @typedef {{type: string, status: 'inbox'|'archived'|'trashed'|null}} BulkTarget
 */

/**
 * @returns {Selection}
 */
export function createSelection () {
    return { selected: [], anchor: null }
}

/**
 * @param {Selection} selection
 * @param {string} id
 * @returns {boolean}
 */
export function isSelected (selection, id) {
    return Boolean(selection) && Array.isArray(selection.selected) && selection.selected.includes(id)
}

/**
 * @param {Selection} selection
 * @returns {number}
 */
export function selectionCount (selection) {
    return selection && Array.isArray(selection.selected) ? selection.selected.length : 0
}

/**
 * Select or deselect one record. With `range` the records between the anchor
 * and this one are selected, which is how Shift-click behaves elsewhere.
 * @param {Selection} selection
 * @param {string} id
 * @param {string[]} visibleIds
 * @param {{range?: boolean}} [options]
 * @returns {Selection}
 */
export function toggleSelection (selection, id, visibleIds = [], { range = false } = {}) {
    const current = selection && Array.isArray(selection.selected) ? selection : createSelection()
    const visible = Array.isArray(visibleIds) ? visibleIds.filter(value => typeof value === 'string') : []

    if (!range || !current.anchor) {
        const selected = current.selected.includes(id)
            ? current.selected.filter(value => value !== id)
            : [...current.selected, id]
        return { selected, anchor: selected.includes(id) ? id : null }
    }

    const from = visible.indexOf(current.anchor)
    const to = visible.indexOf(id)
    if (from === -1 || to === -1) {
        return { selected: [...new Set([...current.selected, id])], anchor: id }
    }

    const start = Math.min(from, to)
    const end = Math.max(from, to)
    const rangeIds = visible.slice(start, end + 1)
    const selected = visible.filter(value => current.selected.includes(value) || rangeIds.includes(value))
    return { selected, anchor: current.anchor }
}

/**
 * @param {string[]} visibleIds
 * @returns {Selection}
 */
export function selectAll (visibleIds = []) {
    const selected = Array.isArray(visibleIds) ? visibleIds.filter(id => typeof id === 'string') : []
    return { selected: [...new Set(selected)], anchor: selected[0] ?? null }
}

/**
 * @returns {Selection}
 */
export function clearSelection () {
    return createSelection()
}

/**
 * What each bulk button writes. A status action is one RPC per batch; delete
 * and export are their own commands.
 * @param {BulkAction|string} action
 * @returns {BulkTarget}
 */
export function bulkAction (action) {
    switch (action) {
        case 'archive': return { type: 'item:set-status', status: 'archived' }
        case 'restore': return { type: 'item:set-status', status: 'inbox' }
        case 'trash': return { type: 'item:set-status', status: 'trashed' }
        case 'delete': return { type: 'item:delete-forever', status: null }
        case 'export': return { type: 'export:json', status: null }
        default: return { type: '', status: null }
    }
}
