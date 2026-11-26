// @ts-check

import { el } from './dom.js'

/**
 * The undo banner. It lives in its own region between the list and the footer,
 * so it never covers a row; 8 seconds later it is gone.
 *
 * @typedef {(key: string, params?: Record<string, unknown>) => string} Translate
 */

/** How long «Удалено — Отменить» stays on screen. */
export const TOAST_DURATION_MS = 8000

/**
 * @typedef {Object} ToastOptions
 * @property {string} message
 * @property {string} [actionLabel]
 * @property {() => void|Promise<void>} [onAction]
 * @property {() => void} [onExpire]
 * @property {number} [durationMs]
 * @property {string} [tone]
 * @typedef {{element: HTMLElement, hide: () => void}} Toast
 */

/**
 * Replace the contents of `container` with one banner. A second call removes
 * the previous banner and its timer: only the last action can be undone from
 * the banner, and the keyboard undo stack is not affected.
 * @param {HTMLElement} container
 * @param {ToastOptions} options
 * @returns {Toast}
 */
export function showToast (container, {
    message,
    actionLabel = '',
    onAction,
    onExpire,
    durationMs = TOAST_DURATION_MS,
    tone = 'default',
}) {
    container.textContent = ''

    /** @type {ReturnType<typeof setTimeout>|null} */
    let timer = null
    let closed = false

    const banner = /** @type {HTMLElement} */ (el('div', {
        class: `rl-toast rl-toast--${tone}`,
        role: 'status',
        attrs: { 'aria-live': 'polite' },
    }, []))

    const text = el('span', { class: 'rl-toast-text', text: message }, [])
    banner.appendChild(text)

    /**
     * @param {number} ms
     */
    const arm = ms => {
        if (closed) return
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(hide, ms)
    }

    const hide = () => {
        if (closed) return
        closed = true
        if (timer !== null) clearTimeout(timer)
        timer = null
        banner.remove()
        if (onExpire) onExpire()
    }

    if (actionLabel) {
        const action = /** @type {HTMLButtonElement} */ (el('button', {
            class: 'rl-toast-action',
            type: 'button',
            text: actionLabel,
            attrs: { 'aria-label': actionLabel },
        }, []))
        action.addEventListener('click', async () => {
            hide()
            if (onAction) await onAction()
        })
        banner.appendChild(action)
    }

    // A banner the user is reading should not vanish under the pointer.
    banner.addEventListener('pointerenter', () => {
        if (timer !== null) clearTimeout(timer)
        timer = null
    })
    banner.addEventListener('pointerleave', () => arm(durationMs))
    banner.addEventListener('focusin', () => {
        if (timer !== null) clearTimeout(timer)
        timer = null
    })
    banner.addEventListener('focusout', () => arm(durationMs))

    container.appendChild(banner)
    arm(durationMs)

    return { element: banner, hide }
}
