import { describe, expect, test } from 'bun:test'
import {
    bulkAction,
    clearSelection,
    createSelection,
    isSelected,
    selectAll,
    selectionCount,
    toggleSelection,
} from './bulk.js'

const VISIBLE = ['a', 'b', 'c', 'd', 'e']

describe('bulk selection', () => {
    test('toggles one record and remembers the anchor', () => {
        let selection = createSelection()
        selection = toggleSelection(selection, 'b', VISIBLE)
        expect(isSelected(selection, 'b')).toBe(true)
        expect(selectionCount(selection)).toBe(1)

        selection = toggleSelection(selection, 'b', VISIBLE)
        expect(isSelected(selection, 'b')).toBe(false)
    })

    test('shift-click selects the visible range from the anchor', () => {
        let selection = toggleSelection(createSelection(), 'b', VISIBLE)
        selection = toggleSelection(selection, 'd', VISIBLE, { range: true })
        expect(selection.selected).toEqual(['b', 'c', 'd'])
        expect(selectionCount(selection)).toBe(3)
    })

    test('select all and clear cover the whole visible page', () => {
        const all = selectAll(VISIBLE)
        expect(selectionCount(all)).toBe(5)
        expect(selectionCount(clearSelection())).toBe(0)
    })

    test('maps a bulk button to the status write it performs', () => {
        expect(bulkAction('archive')).toEqual({ type: 'item:set-status', status: 'archived' })
        expect(bulkAction('restore')).toEqual({ type: 'item:set-status', status: 'inbox' })
        expect(bulkAction('trash')).toEqual({ type: 'item:set-status', status: 'trashed' })
        expect(bulkAction('delete')).toEqual({ type: 'item:delete-forever', status: null })
        expect(bulkAction('export')).toEqual({ type: 'export:json', status: null })
    })
})
