// @ts-check

/**
 * The single keyboard layer shared by the popup and the archive page.
 *
 * `reduceKeys` is a pure function: it reads the event, remembers at most one
 * pending sequence letter (`g`, `d`, `y`) and returns the action the page
 * should perform. It never touches the DOM and never calls `preventDefault`;
 * the page decides what an action means.
 *
 * Rules from the brief:
 * - `gg` / `dd` / `yy` are unfinished after 700 ms and distinguish case;
 * - nothing is intercepted while the user types: IME, inputs, textareas and
 *   contenteditable are silent;
 * - `Ctrl+T` / `Ctrl+W` / `Ctrl+L` / `F5` and other browser shortcuts pass by;
 * - `Enter`/`o` open in the configured mode, `Ctrl+Enter`/`O` in a background
 *   tab, `Alt+Enter` in the alternative (new active) tab;
 * - with `vimEnabled: false` the Vim letters go quiet, arrows and Enter stay;
 * - with `physicalKeys: true` the letter is taken from `event.code`, so the
 *   layout (Cyrillic, AZERTY) does not matter.
 */

/** How long a lone `g`, `d` or `y` waits for its partner. */
export const SEQUENCE_TIMEOUT_MS = 700

/**
 * @typedef {'next'|'prev'|'first'|'last'|'open'|'open-new'|'open-background'|
 *   'archive'|'open-archive'|'trash'|'undo'|'copy'|'pin'|'search'|'settings'|
 *   'help'|'escape'} KeyAction
 * @typedef {{pending: 'g'|'d'|'y'|null, at: number}} KeyState
 * @typedef {{key?: string, code?: string, ctrlKey?: boolean, metaKey?: boolean,
 *   altKey?: boolean, shiftKey?: boolean, isComposing?: boolean,
 *   target?: {tagName?: string, isContentEditable?: boolean,
 *   closest?: (selector: string) => unknown}|null}} KeyEvent
 * @typedef {{now?: number, vimEnabled?: boolean, physicalKeys?: boolean}} KeyOptions
 * @typedef {{action: KeyAction|null, state: KeyState}} KeyResult
 */

/** @returns {KeyState} */
export function initialKeyState () {
    return { pending: null, at: 0 }
}

/**
 * Physical key names that have the same meaning on every layout.
 * @type {Record<string, string>}
 */
const PHYSICAL_KEYS = {
    KeyJ: 'j',
    KeyK: 'k',
    KeyG: 'g',
    KeyD: 'd',
    KeyY: 'y',
    KeyO: 'o',
    KeyA: 'a',
    KeyP: 'p',
    KeyZ: 'z',
    Slash: '/',
    Comma: ',',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    Enter: 'Enter',
    Escape: 'Escape',
    Tab: 'Tab',
    ArrowDown: 'ArrowDown',
    ArrowUp: 'ArrowUp',
}

/**
 * The key as a Vim layer understands it.
 * @param {KeyEvent} event
 * @param {boolean} physicalKeys
 * @returns {string}
 */
function readKey (event, physicalKeys) {
    if (!physicalKeys) return String(event.key ?? '')

    const base = PHYSICAL_KEYS[String(event.code ?? '')]
    if (!base) return String(event.key ?? '')

    if (event.shiftKey) {
        if (/^[a-z]$/.test(base)) return base.toUpperCase()
        if (base === '/') return '?'
    }

    return base
}

/**
 * True when the user is typing: an input, a textarea, a select, an editable
 * region or any element inside one.
 * @param {KeyEvent['target']} target
 * @returns {boolean}
 */
export function isEditableTarget (target) {
    if (!target) return false

    const tag = String(target.tagName ?? '').toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    if (target.isContentEditable === true) return true

    if (typeof target.closest === 'function') {
        try {
            return Boolean(target.closest('input, textarea, select, [contenteditable]'))
        } catch {
            return false
        }
    }

    return false
}

/**
 * @returns {KeyResult}
 */
function ignored () {
    return { action: null, state: initialKeyState() }
}

/**
 * @param {KeyAction} action
 * @returns {KeyResult}
 */
function fire (action) {
    return { action, state: initialKeyState() }
}

/**
 * Navigation that survives `vimEnabled: false` and never steals browser keys.
 * @type {Record<string, KeyAction>}
 */
const NAVIGATION_KEYS = {
    ArrowDown: 'next',
    ArrowUp: 'prev',
    Home: 'first',
    End: 'last',
    Enter: 'open',
    Delete: 'trash',
    Escape: 'escape',
}

/** @type {Record<string, KeyAction>} */
const ACTION_KEYS = {
    j: 'next',
    ArrowDown: 'next',
    k: 'prev',
    ArrowUp: 'prev',
    G: 'last',
    Home: 'first',
    End: 'last',
    Enter: 'open',
    o: 'open',
    O: 'open-background',
    a: 'archive',
    A: 'open-archive',
    Delete: 'trash',
    u: 'undo',
    p: 'pin',
    '/': 'search',
    ',': 'settings',
    '?': 'help',
    Escape: 'escape',
}

const PENDING_KEYS = /** @type {const} */ (['g', 'd', 'y'])

/**
 * @param {string} key
 * @returns {key is 'g'|'d'|'y'}
 */
function isPendingKey (key) {
    return PENDING_KEYS.includes(/** @type {'g'|'d'|'y'} */ (key))
}

/**
 * Feed one keydown to the layer.
 * @param {KeyState} state
 * @param {KeyEvent} event
 * @param {KeyOptions} [options]
 * @returns {KeyResult}
 */
export function reduceKeys (state, event, options = {}) {
    const { now = Date.now(), vimEnabled = true, physicalKeys = false } = options

    if (event.isComposing === true) return ignored()
    if (isEditableTarget(event.target)) return ignored()

    const key = readKey(event, physicalKeys)
    if (key === '' || key === 'Process' || key === 'Unidentified') return ignored()

    // Alt is a browser modifier except for the one shortcut the brief names:
    // the alternative open mode (a new active tab instead of the configured one).
    if (event.altKey) {
        return key === 'Enter' ? fire('open-new') : ignored()
    }

    // Ctrl/Cmd: only Enter and Z belong to the list. Ctrl+T, Ctrl+W, Ctrl+L and
    // every other browser shortcut fall through untouched.
    if (event.ctrlKey || event.metaKey) {
        if (key === 'Enter') return fire('open-background')
        if (key === 'z' || key === 'Z') return fire('undo')
        return ignored()
    }

    if (!vimEnabled) {
        const navigation = NAVIGATION_KEYS[key]
        return navigation ? fire(navigation) : ignored()
    }

    if (isPendingKey(key)) {
        const waiting = state?.pending === key &&
            Number.isFinite(state?.at) &&
            now - state.at >= 0 &&
            now - state.at <= SEQUENCE_TIMEOUT_MS

        if (waiting) {
            const action = key === 'g' ? 'first' : key === 'd' ? 'trash' : 'copy'
            return fire(action)
        }

        return { action: null, state: { pending: key, at: now } }
    }

    const action = ACTION_KEYS[key]
    return action ? fire(action) : ignored()
}
