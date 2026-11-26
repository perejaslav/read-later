import { describe, expect, test } from 'bun:test'
import { SEQUENCE_TIMEOUT_MS, initialKeyState, reduceKeys } from './keys.js'

/**
 * A keyboard event as the reducer sees it: no DOM, only the fields it reads.
 * @param {string} key
 * @param {Record<string, any>} [props]
 */
function keydown (key, props = {}) {
    return {
        key,
        code: '',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        target: { tagName: 'DIV', isContentEditable: false },
        ...props,
    }
}

/**
 * @param {string} key
 * @param {number} now
 * @param {Record<string, any>} [props]
 */
describe('sequences', () => {
    test('gg fires on the second g 699 ms after the first', () => {
        const first = reduceKeys(initialKeyState(), keydown('g'), { now: 1000 })
        expect(first.action).toBeNull()

        const second = reduceKeys(first.state, keydown('g'), { now: 1699 })
        expect(second.action).toBe('first')
        expect(second.state.pending).toBeNull()
    })

    test('gg does not fire 701 ms after the first g', () => {
        const first = reduceKeys(initialKeyState(), keydown('g'), { now: 1000 })
        const late = reduceKeys(first.state, keydown('g'), { now: 1701 })
        expect(late.action).toBeNull()
    })

    test('the 700 ms edge still fires and starts a new sequence', () => {
        const first = reduceKeys(initialKeyState(), keydown('g'), { now: 1000 })
        const edge = reduceKeys(first.state, keydown('g'), { now: 1700 })
        expect(edge.action).toBe('first')
    })

    test('dd and yy fire after their second letter', () => {
        let state = reduceKeys(initialKeyState(), keydown('d'), { now: 10 }).state
        expect(reduceKeys(state, keydown('d'), { now: 20 }).action).toBe('trash')

        state = reduceKeys(initialKeyState(), keydown('y'), { now: 10 }).state
        expect(reduceKeys(state, keydown('y'), { now: 20 }).action).toBe('copy')
    })

    test('the sequence timeout is 700 ms', () => {
        expect(SEQUENCE_TIMEOUT_MS).toBe(700)
    })
})

describe('case matters', () => {
    test('G jumps to the end while g starts a sequence', () => {
        expect(reduceKeys(initialKeyState(), keydown('G'), { now: 0 }).action).toBe('last')
        expect(reduceKeys(initialKeyState(), keydown('g'), { now: 0 }).action).toBeNull()
    })

    test('a archives, A opens the archive', () => {
        expect(reduceKeys(initialKeyState(), keydown('a'), { now: 0 }).action).toBe('archive')
        expect(reduceKeys(initialKeyState(), keydown('A'), { now: 0 }).action).toBe('open-archive')
    })

    test('o opens in the configured mode, O opens in a background tab', () => {
        expect(reduceKeys(initialKeyState(), keydown('o'), { now: 0 }).action).toBe('open')
        expect(reduceKeys(initialKeyState(), keydown('O'), { now: 0 }).action).toBe('open-background')
    })

    test('an upper-case D or Y does nothing', () => {
        expect(reduceKeys(initialKeyState(), keydown('D'), { now: 0 }).action).toBeNull()
        expect(reduceKeys(initialKeyState(), keydown('Y'), { now: 0 }).action).toBeNull()
    })
})

describe('navigation and actions', () => {
    test('j and k move the selection', () => {
        expect(reduceKeys(initialKeyState(), keydown('j'), { now: 0 }).action).toBe('next')
        expect(reduceKeys(initialKeyState(), keydown('k'), { now: 0 }).action).toBe('prev')
        expect(reduceKeys(initialKeyState(), keydown('ArrowDown'), { now: 0 }).action).toBe('next')
        expect(reduceKeys(initialKeyState(), keydown('ArrowUp'), { now: 0 }).action).toBe('prev')
    })

    test('Home and End jump to the edges', () => {
        expect(reduceKeys(initialKeyState(), keydown('Home'), { now: 0 }).action).toBe('first')
        expect(reduceKeys(initialKeyState(), keydown('End'), { now: 0 }).action).toBe('last')
    })

    test('Enter and the modifiers pick the open mode', () => {
        expect(reduceKeys(initialKeyState(), keydown('Enter'), { now: 0 }).action).toBe('open')
        expect(reduceKeys(initialKeyState(), keydown('Enter', { ctrlKey: true }), { now: 0 }).action).toBe('open-background')
        expect(reduceKeys(initialKeyState(), keydown('Enter', { metaKey: true }), { now: 0 }).action).toBe('open-background')
        expect(reduceKeys(initialKeyState(), keydown('Enter', { altKey: true }), { now: 0 }).action).toBe('open-new')
    })

    test('single-key actions are mapped', () => {
        const actions = {
            u: 'undo',
            p: 'pin',
            '/': 'search',
            ',': 'settings',
            '?': 'help',
            Escape: 'escape',
            Delete: 'trash',
        }
        for (const [key, action] of Object.entries(actions)) {
            expect(reduceKeys(initialKeyState(), keydown(key), { now: 0 }).action, key).toBe(action)
        }
        expect(reduceKeys(initialKeyState(), keydown('z', { ctrlKey: true }), { now: 0 }).action).toBe('undo')
    })

    test('an unknown key clears the pending sequence', () => {
        const pending = reduceKeys(initialKeyState(), keydown('g'), { now: 10 }).state
        const other = reduceKeys(pending, keydown('x'), { now: 20 })
        expect(other.action).toBeNull()
        expect(other.state.pending).toBeNull()

        const late = reduceKeys(other.state, keydown('g'), { now: 30 })
        expect(late.action).toBeNull()
    })
})

describe('keys that are not ours', () => {
    test('browser shortcuts and F5 are left alone', () => {
        for (const key of ['t', 'w', 'l']) {
            expect(reduceKeys(initialKeyState(), keydown(key, { ctrlKey: true }), { now: 0 }).action, key).toBeNull()
        }
        expect(reduceKeys(initialKeyState(), keydown('F5'), { now: 0 }).action).toBeNull()
        expect(reduceKeys(initialKeyState(), keydown('Tab'), { now: 0 }).action).toBeNull()
        expect(reduceKeys(initialKeyState(), keydown('a', { ctrlKey: true }), { now: 0 }).action).toBeNull()
    })
})

describe('typing is never intercepted', () => {
    test('inputs, textareas and contenteditable stay silent', () => {
        const targets = [
            { tagName: 'INPUT', isContentEditable: false },
            { tagName: 'TEXTAREA', isContentEditable: false },
            { tagName: 'DIV', isContentEditable: true },
        ]
        for (const target of targets) {
            for (const key of ['j', 'g', 'a', 'd', 'Escape']) {
                expect(reduceKeys(initialKeyState(), keydown(key, { target }), { now: 0 }).action, key).toBeNull()
            }
        }
    })

    test('an IME composition is silent', () => {
        expect(reduceKeys(initialKeyState(), keydown('j', { isComposing: true }), { now: 0 }).action).toBeNull()
        expect(reduceKeys(initialKeyState(), keydown('Process', { isComposing: true }), { now: 0 }).action).toBeNull()
    })
})

describe('physical keys', () => {
    test('event.code wins over the layout', () => {
        const cyrillic = keydown('о', { code: 'KeyJ' })
        expect(reduceKeys(initialKeyState(), cyrillic, { now: 0, physicalKeys: true }).action).toBe('next')

        const wrongCode = keydown('j', { code: 'KeyK' })
        expect(reduceKeys(initialKeyState(), wrongCode, { now: 0, physicalKeys: true }).action).toBe('prev')
    })

    test('shift still picks the upper-case action on a physical layout', () => {
        const capitalA = keydown('ф', { code: 'KeyA', shiftKey: true })
        expect(reduceKeys(initialKeyState(), capitalA, { now: 0, physicalKeys: true }).action).toBe('open-archive')

        const question = keydown('?', { code: 'Slash', shiftKey: true })
        expect(reduceKeys(initialKeyState(), question, { now: 0, physicalKeys: true }).action).toBe('help')
    })

    test('physical mode keeps the sequences working', () => {
        const first = reduceKeys(initialKeyState(), keydown('п', { code: 'KeyG' }), { now: 0, physicalKeys: true })
        const second = reduceKeys(first.state, keydown('п', { code: 'KeyG' }), { now: 10, physicalKeys: true })
        expect(second.action).toBe('first')
    })
})

describe('vim off', () => {
    test('arrows, Enter and Tab still work, vim letters do not', () => {
        const options = { now: 0, vimEnabled: false }
        expect(reduceKeys(initialKeyState(), keydown('ArrowDown'), options).action).toBe('next')
        expect(reduceKeys(initialKeyState(), keydown('Enter'), options).action).toBe('open')
        expect(reduceKeys(initialKeyState(), keydown('Tab'), options).action).toBeNull()
        for (const key of ['j', 'k', 'g', 'G', 'a', 'o', 'd', 'y', 'p', '/', ',', '?']) {
            expect(reduceKeys(initialKeyState(), keydown(key), options).action, key).toBeNull()
        }
    })

    test('Ctrl+Enter and Ctrl+Z keep their meaning', () => {
        const options = { now: 0, vimEnabled: false }
        expect(reduceKeys(initialKeyState(), keydown('Enter', { ctrlKey: true }), options).action).toBe('open-background')
        expect(reduceKeys(initialKeyState(), keydown('z', { ctrlKey: true }), options).action).toBe('undo')
    })
})
