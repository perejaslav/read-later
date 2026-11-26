// @ts-check

/**
 * Reading and restoring the place a reader stopped at.
 *
 * A snapshot is `ScrollProgress` from `interfaces.md`: the pixel position, the
 * page geometry, the share already read and an anchor at the top edge of the
 * viewport. Restoring walks a ladder — anchor, then a text fragment, then the
 * saved pixel while the geometry still matches, then the ratio — and gives up
 * after three attempts or five seconds. The reader's own wheel, touch or
 * scrolling key stops the correction immediately.
 */

/** Below this many scrollable pixels a page is considered short. */
export const SHORT_PAGE_PX = 16

/** Attempts allowed by the brief. */
export const MAX_ATTEMPTS = 3

/** Total time allowed by the brief. */
export const MAX_RESTORE_MS = 5000

/** Default wait between attempts, giving late images time to settle. */
export const RETRY_DELAY_MS = 900

/** A text fragment is cut to this many characters before it is stored. */
export const TEXT_FRAGMENT_CHARS = 120

/** A selector longer than this is not worth storing. */
export const MAX_SELECTOR_CHARS = 400

const SCROLL_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    ' ',
    'Spacebar',
])

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp (value, min, max) {
    return Math.min(max, Math.max(min, value))
}

/**
 * @param {any} element
 * @returns {string}
 */
function overflowY (element) {
    return String(element?.style?.overflowY ?? element?.style?.overflow ?? '')
}

/**
 * @param {any} element
 * @returns {string}
 */
function tagOf (element) {
    return String(element?.tagName ?? '').toLowerCase()
}

/**
 * Position of the top edge of the visible area, in viewport coordinates.
 * @param {any} container
 * @param {any} win
 * @returns {number}
 */
function viewportTop (container, win) {
    const rect = container?.getBoundingClientRect?.()
    const top = rect && Number.isFinite(rect.top) ? rect.top : 0
    return clamp(top, 0, Number(win?.innerHeight) || 0)
}

/**
 * The element the page actually scrolls. A SPA often puts the article into its
 * own box while the document itself never moves; the largest visible box with
 * `overflow: auto|scroll` wins. When nothing is found the document is used, so
 * the caller still gets a truthful (if less precise) position.
 * @param {any} doc
 * @param {any} win
 * @returns {any}
 */
export function findScrollContainer (doc, win) {
    const root = doc?.scrollingElement || doc?.documentElement || doc?.body
    if (!doc || typeof doc.querySelectorAll !== 'function') return root

    const viewport = Number(win?.innerHeight) || 0
    const width = Number(win?.innerWidth) || 0
    /** @type {{element: any, area: number}|null} */
    let best = null

    for (const element of doc.querySelectorAll('*')) {
        if (!element || element === root) continue
        if (!/auto|scroll|overlay/.test(overflowY(element))) continue
        if (!(Number(element.scrollHeight) > Number(element.clientHeight) + 4)) continue

        const rect = element.getBoundingClientRect?.()
        if (!rect || !(rect.height > 0) || !(rect.width > 0)) continue
        if (viewport > 0 && rect.height < viewport * 0.55) continue
        if (width > 0 && rect.width < width * 0.4) continue
        if (rect.bottom < 0 || rect.top > viewport) continue

        const area = rect.width * rect.height
        if (!best || area > best.area) best = { element, area }
    }

    return best ? best.element : root
}

/**
 * @param {any} element
 * @returns {number}
 */
function nthOfType (element) {
    const parent = element?.parentElement
    if (!parent || !Array.isArray(parent.children)) return 1
    let index = 0
    for (const sibling of parent.children) {
        if (sibling.tagName === element.tagName) index++
        if (sibling === element) return index
    }
    return index
}

/**
 * An id safe to embed into a selector. Exotic ids are skipped: a selector that
 * throws or matches the wrong node would cost the reader their place.
 * @param {string} id
 * @returns {string|null}
 */
function idSelector (id) {
    return /^[\w-]+$/.test(id) ? `#${id}` : null
}

/**
 * A selector that resolves to one element right now. An id is preferred; a
 * short chain of `tag:nth-of-type(n)` is the fallback. A selector that is not
 * unique is not stored at all — a wrong anchor is worse than no anchor.
 * @param {any} element
 * @param {any} doc
 * @returns {string|null}
 */
export function selectorFor (element, doc) {
    if (!element || typeof doc?.querySelectorAll !== 'function') return null

    if (element.id) {
        const selector = idSelector(element.id)
        if (selector) {
            try {
                if (doc.querySelectorAll(selector).length === 1) return selector
            } catch {
                // Not a usable id; fall through to the structural path.
            }
        }
    }

    /** @type {string[]} */
    const parts = []
    let node = element
    while (node && node !== doc.body && node !== doc.documentElement && parts.length < 4) {
        const tag = tagOf(node)
        if (!tag) break
        parts.unshift(`${tag}:nth-of-type(${nthOfType(node)})`)
        node = node.parentElement
    }
    if (parts.length === 0) return null

    const selector = parts.join(' > ')
    if (selector.length > MAX_SELECTOR_CHARS) return null
    try {
        return doc.querySelectorAll(selector).length === 1 ? selector : null
    } catch {
        return null
    }
}

/**
 * The smallest element crossing the top edge of the viewport. Smallest means
 * the innermost block there, which is the part a reader is actually looking at
 * rather than a wrapper around the whole article.
 * @param {any} doc
 * @param {any} container
 * @param {any} win
 * @returns {{element: any, rect: any}|null}
 */
function anchorCandidate (doc, container, win) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null
    const line = viewportTop(container, win)
    /** @type {{element: any, rect: any}|null} */
    let best = null

    for (const element of doc.querySelectorAll('*')) {
        if (!element || element === doc.documentElement || element === doc.body) continue
        if (element === container) continue
        if (String(element.textContent ?? '').trim().length < 8) continue

        const rect = element.getBoundingClientRect?.()
        if (!rect || !(rect.height > 0)) continue
        if (!(rect.top <= line + 2 && rect.bottom > line + 2)) continue

        if (!best || rect.height < best.rect.height) best = { element, rect }
    }

    return best
}

/**
 * @param {any} element
 * @returns {string}
 */
function fragmentOf (element) {
    return String(element?.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, TEXT_FRAGMENT_CHARS)
}

/**
 * @typedef {{scrollTop: number, scrollHeight: number, viewportHeight: number, ratio: number,
 *            anchor: {selector: string|null, id: string|null, textPrefix: string, offset: number}|null,
 *            capturedAt: number}} ScrollProgress
 */

/**
 * Read where the page is now. A page shorter than the viewport has no position
 * to remember: `null` keeps a false 100% out of the record.
 * @param {any} doc
 * @param {any} win
 * @returns {ScrollProgress|null}
 */
export function captureScroll (doc, win) {
    const container = findScrollContainer(doc, win)
    if (!container) return null

    const scrollHeight = Math.max(0, Number(container.scrollHeight) || 0)
    const viewportHeight = Math.max(0, Number(container.clientHeight) || Number(win?.innerHeight) || 0)
    const span = scrollHeight - viewportHeight
    if (span <= SHORT_PAGE_PX) return null

    const scrollTop = clamp(Number(container.scrollTop) || 0, 0, span)
    const ratio = clamp(scrollTop / span, 0, 1)

    const found = anchorCandidate(doc, container, win)
    /** @type {ScrollProgress['anchor']} */
    let anchor = null
    if (found) {
        anchor = {
            selector: selectorFor(found.element, doc),
            id: found.element.id || null,
            textPrefix: fragmentOf(found.element),
            offset: Math.round(found.rect.top - viewportTop(container, win)),
        }
    }

    return {
        scrollTop,
        scrollHeight,
        viewportHeight,
        ratio,
        anchor,
        capturedAt: Date.now(),
    }
}

/**
 * @param {any} doc
 * @param {any} anchor
 * @returns {any|null}
 */
function findByAnchor (doc, anchor) {
    if (!anchor) return null
    if (anchor.selector && typeof doc?.querySelector === 'function') {
        try {
            const direct = doc.querySelector(anchor.selector)
            if (direct) return direct
        } catch {
            // A selector Chrome no longer understands falls to the next step.
        }
    }
    if (anchor.id && typeof doc?.querySelector === 'function') {
        const selector = idSelector(anchor.id)
        if (selector) {
            try {
                const byId = doc.querySelector(selector)
                if (byId) return byId
            } catch {
                // Same as above.
            }
        }
    }
    return null
}

/**
 * The deepest element whose text starts with the fragment. Later copies of the
 * same text are ignored: the ladder only needs one plausible place.
 * @param {any} doc
 * @param {string} fragment
 * @returns {any|null}
 */
function findByText (doc, fragment) {
    const needle = String(fragment ?? '').trim()
    if (needle.length < 8 || typeof doc?.querySelectorAll !== 'function') return null

    /** @type {{element: any, length: number}|null} */
    let best = null
    for (const element of doc.querySelectorAll('*')) {
        if (!element || element === doc.documentElement || element === doc.body) continue
        const text = String(element.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (!text.includes(needle)) continue
        if (!best || text.length < best.length) best = { element, length: text.length }
    }
    return best ? best.element : null
}

/**
 * @param {any} container
 * @param {number} top
 */
function scrollTo (container, top) {
    try {
        container.scrollTop = top
    } catch {
        // A frozen page still gets the next attempt.
    }
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function wait (ms) {
    return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * @typedef {{restored: boolean, step?: 'anchor'|'text'|'pixel'|'ratio', attempts?: number,
 *            reason?: 'cancelled'|'failed'|'empty'|'aborted'}} RestoreResult
 */

/**
 * Put the reader back. The ladder is rebuilt on every attempt, so an anchor or
 * a text fragment that arrives with late content still gets its chance.
 * @param {any} doc
 * @param {any} win
 * @param {any} saved
 * @param {{signal?: AbortSignal, attempts?: number, deadlineMs?: number, retryDelayMs?: number}} [options]
 * @returns {Promise<RestoreResult>}
 */
export async function restoreScroll (doc, win, saved, options = {}) {
    const { signal } = options
    const attempts = Number.isInteger(options.attempts) ? Number(options.attempts) : MAX_ATTEMPTS
    const deadlineMs = Number.isFinite(options.deadlineMs) ? Number(options.deadlineMs) : MAX_RESTORE_MS
    const retryDelayMs = Number.isFinite(options.retryDelayMs) ? Number(options.retryDelayMs) : RETRY_DELAY_MS

    if (!saved || typeof saved !== 'object') return { restored: false, reason: 'empty' }
    if (signal?.aborted) return { restored: false, reason: 'aborted' }

    let cancelled = false
    /**
     * @param {any} event
     */
    const stop = event => {
        if (event?.type === 'keydown' && !SCROLL_KEYS.has(event.key)) return
        cancelled = true
    }

    const target = win && typeof win.addEventListener === 'function' ? win : doc
    target?.addEventListener?.('wheel', stop, { passive: true })
    target?.addEventListener?.('touchmove', stop, { passive: true })
    target?.addEventListener?.('keydown', stop)

    const removeListeners = () => {
        target?.removeEventListener?.('wheel', stop)
        target?.removeEventListener?.('touchmove', stop)
        target?.removeEventListener?.('keydown', stop)
    }

    const startedAt = Date.now()
    let used = 0

    try {
        // Let the first layout pass settle before measuring anything.
        await wait(0)
        if (cancelled || signal?.aborted) return { restored: false, reason: cancelled ? 'cancelled' : 'aborted' }

        while (used < attempts && Date.now() - startedAt < deadlineMs) {
            used += 1

            const container = findScrollContainer(doc, win)
            const scrollHeight = Math.max(0, Number(container?.scrollHeight) || 0)
            const viewportHeight = Math.max(0, Number(container?.clientHeight) || Number(win?.innerHeight) || 0)
            const span = scrollHeight - viewportHeight
            if (span <= 0) return { restored: false, reason: 'empty' }

            const top = viewportTop(container, win)
            const anchor = saved.anchor ?? null
            /** @type {{step: 'anchor'|'text'|'pixel'|'ratio', value: number}|null} */
            let plan = null

            const anchorElement = findByAnchor(doc, anchor)
            if (anchorElement) {
                const rect = anchorElement.getBoundingClientRect?.()
                if (rect) {
                    const offset = Number(anchor.offset) || 0
                    plan = {
                        step: 'anchor',
                        value: clamp((Number(container.scrollTop) || 0) + rect.top - top - offset, 0, span),
                    }
                }
            }

            if (!plan && anchor?.textPrefix) {
                const textElement = findByText(doc, anchor.textPrefix)
                if (textElement) {
                    const rect = textElement.getBoundingClientRect?.()
                    if (rect) {
                        plan = {
                            step: 'text',
                            value: clamp((Number(container.scrollTop) || 0) + rect.top - top, 0, span),
                        }
                    }
                }
            }

            if (!plan && Number.isFinite(saved.scrollHeight) && Number.isFinite(saved.viewportHeight)) {
                const sameHeight = Math.abs(scrollHeight - Number(saved.scrollHeight)) <= Math.max(64, Number(saved.scrollHeight) * 0.05)
                const sameViewport = Math.abs(viewportHeight - Number(saved.viewportHeight)) <= Math.max(120, Number(saved.viewportHeight) * 0.35)
                if (sameHeight && sameViewport) {
                    plan = { step: 'pixel', value: clamp(Number(saved.scrollTop) || 0, 0, span) }
                }
            }

            if (!plan && Number.isFinite(saved.ratio)) {
                plan = { step: 'ratio', value: clamp(Number(saved.ratio) * span, 0, span) }
            }

            if (!plan) break

            const before = Number(container.scrollHeight) || 0
            scrollTo(container, plan.value)
            await wait(retryDelayMs)
            if (cancelled || signal?.aborted) return { restored: false, reason: cancelled ? 'cancelled' : 'aborted' }

            const landed = Math.abs((Number(container.scrollTop) || 0) - plan.value) <= 2
            const stable = Math.abs((Number(container.scrollHeight) || 0) - before) <= 8
            if (landed && stable) {
                return { restored: true, step: plan.step, attempts: used }
            }
        }

        // Nothing worked: the brief asks for the top of the page, not a guess.
        const fallback = findScrollContainer(doc, win)
        if (fallback) scrollTo(fallback, 0)
        return { restored: false, reason: 'failed', attempts: used }
    } finally {
        removeListeners()
    }
}
