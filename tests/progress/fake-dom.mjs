// @ts-check

/**
 * A tiny DOM stand-in for the progress modules.
 *
 * It understands only the selectors the modules build themselves: a tag, an
 * id, one class, `[attr]`, `[attr="value"]`, `[class*="value"]`,
 * `:nth-of-type(n)` and `>` chains. That is enough to exercise anchors and
 * text search without a browser.
 */

/**
 * @param {string} part
 * @param {any} element
 * @returns {boolean}
 */
function matchesPart (part, element) {
    const pattern = /^(\*|[a-z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([*^$]?=)"([^"]*)")?\]|:nth-of-type\((\d+)\)/gi
    let consumed = 0
    let match
    while ((match = pattern.exec(part)) !== null) {
        if (match.index !== consumed) return false
        consumed = pattern.lastIndex
        if (match[1]) {
            if (match[1] !== '*' && match[1].toLowerCase() !== element.tagName.toLowerCase()) return false
        }
        if (match[2]) {
            if (element.id !== match[2]) return false
        }
        if (match[3]) {
            if (!String(element.className).split(/\s+/).includes(match[3])) return false
        }
        if (match[4]) {
            const name = match[4]
            const value = match[6]
            const actual = name === 'class'
                ? String(element.className)
                : name === 'id'
                    ? element.id
                    : element.getAttribute(name)
            if (actual === null || actual === undefined) return false
            const text = String(actual)
            if (match[5] === '*=' && !text.includes(value)) return false
            if (match[5] === '^=' && !text.startsWith(value)) return false
            if (match[5] === '$=' && !text.endsWith(value)) return false
            if (match[5] === '=' && text !== value) return false
        }
        if (match[7]) {
            if (nthOfType(element) !== Number(match[7])) return false
        }
    }
    return consumed === part.length
}

/**
 * @param {any} element
 * @returns {number}
 */
function nthOfType (element) {
    const parent = element.parentElement
    if (!parent) return 1
    let index = 0
    for (const sibling of parent.children) {
        if (sibling.tagName === element.tagName) index++
        if (sibling === element) return index
    }
    return index
}

/**
 * @param {string} selector
 * @param {any} element
 * @returns {boolean}
 */
function matches (selector, element) {
    for (const alternative of selector.split(',')) {
        const chain = alternative.split('>').map(part => part.trim()).filter(Boolean)
        if (chain.length === 0) continue
        if (!matchesPart(chain[chain.length - 1], element)) continue
        let node = element.parentElement
        let index = chain.length - 2
        let ok = true
        while (index >= 0) {
            while (node && !matchesPart(chain[index], node)) node = node.parentElement
            if (!node) {
                ok = false
                break
            }
            node = node.parentElement
            index--
        }
        if (ok) return true
    }
    return false
}

/**
 * @param {string} tag
 * @param {object} [props]
 * @returns {any}
 */
export function createElement (tag, props = {}) {
    /** @type {any} */
    const element = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        id: props.id ?? '',
        className: props.className ?? props.class ?? '',
        ownText: props.text ?? '',
        children: [],
        parentElement: null,
        style: props.style ?? {},
        attrs: props.attrs ?? {},
        scrollTop: props.scrollTop ?? 0,
        scrollHeight: props.scrollHeight ?? 0,
        clientHeight: props.clientHeight ?? 0,
        clientWidth: props.clientWidth ?? 0,
        rect: props.rect ?? { top: 0, left: 0, width: 800, height: 600 },
        listeners: new Map(),
        get textContent () {
            const own = String(this.ownText ?? '')
            const children = this.children.map(child => child.textContent).filter(Boolean)
            return [own, ...children].filter(Boolean).join(' ').trim()
        },
        set textContent (value) {
            this.ownText = value
            this.children = []
        },
        getBoundingClientRect () {
            const rect = this.rect
            return {
                top: rect.top,
                left: rect.left ?? 0,
                width: rect.width ?? 800,
                height: rect.height ?? 0,
                bottom: rect.top + (rect.height ?? 0),
                right: (rect.left ?? 0) + (rect.width ?? 800),
            }
        },
        getAttribute (name) {
            if (name === 'id') return this.id || null
            if (name === 'class') return this.className || null
            return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null
        },
        append (...children) {
            for (const child of children) {
                child.parentElement = this
                this.children.push(child)
            }
            return children[0]
        },
        addEventListener (type, handler) {
            if (!this.listeners.has(type)) this.listeners.set(type, new Set())
            this.listeners.get(type).add(handler)
        },
        removeEventListener (type, handler) {
            this.listeners.get(type)?.delete(handler)
        },
        dispatch (type, event = {}) {
            const handlers = [...(this.listeners.get(type) ?? [])]
            for (const handler of handlers) handler({ type, target: this, ...event })
            return handlers.length
        },
        querySelectorAll (selector) {
            return descendants(this).filter(candidate => matches(selector, candidate))
        },
        querySelector (selector) {
            return this.querySelectorAll(selector)[0] ?? null
        },
    }
    return element
}

/**
 * @param {any} element
 * @returns {any[]}
 */
function descendants (element) {
    const list = []
    for (const child of element.children) {
        list.push(child, ...descendants(child))
    }
    return list
}

/**
 * @param {object} [options]
 * @returns {any}
 */
export function createWindow (options = {}) {
    const listeners = new Map()
    return {
        innerHeight: options.innerHeight ?? 1000,
        innerWidth: options.innerWidth ?? 800,
        listeners,
        addEventListener (type, handler) {
            if (!listeners.has(type)) listeners.set(type, new Set())
            listeners.get(type).add(handler)
        },
        removeEventListener (type, handler) {
            listeners.get(type)?.delete(handler)
        },
        dispatch (type, event = {}) {
            const handlers = [...(listeners.get(type) ?? [])]
            for (const handler of handlers) handler({ type, target: this, ...event })
            return handlers.length
        },
        setTimeout (handler, delay) {
            return setTimeout(handler, delay)
        },
        clearTimeout (handle) {
            clearTimeout(handle)
        },
        getComputedStyle (element) {
            return { overflowY: element?.style?.overflowY ?? 'visible' }
        },
    }
}

/**
 * @param {object} [options]
 * @returns {any}
 */
export function createDocument (options = {}) {
    const html = createElement('html', {
        scrollHeight: options.scrollHeight ?? 0,
        clientHeight: options.viewportHeight ?? 1000,
        rect: { top: -(options.scrollTop ?? 0), left: 0, width: 800, height: options.viewportHeight ?? 1000 },
    })
    const body = createElement('body')
    html.append(body)

    const doc = {
        documentElement: html,
        body,
        scrollingElement: html,
        listeners: new Map(),
        querySelectorAll (selector) {
            const all = [html, ...descendants(html)]
            return all.filter(element => matches(selector, element))
        },
        querySelector (selector) {
            return this.querySelectorAll(selector)[0] ?? null
        },
        addEventListener (type, handler) {
            if (!doc.listeners.has(type)) doc.listeners.set(type, new Set())
            doc.listeners.get(type).add(handler)
        },
        removeEventListener (type, handler) {
            doc.listeners.get(type)?.delete(handler)
        },
        dispatch (type, event = {}) {
            const handlers = [...(doc.listeners.get(type) ?? [])]
            for (const handler of handlers) handler({ type, target: doc, ...event })
            return handlers.length
        },
    }
    return doc
}

/**
 * A scrollable element placed in a document, with the position set by tests.
 * @param {any} doc
 * @param {object} props
 * @returns {any}
 */
export function addScrollable (doc, props) {
    const element = createElement(props.tag ?? 'div', {
        id: props.id ?? '',
        className: props.className ?? '',
        style: { overflowY: 'auto' },
        scrollHeight: props.scrollHeight ?? 0,
        clientHeight: props.clientHeight ?? 0,
        rect: props.rect ?? { top: 0, left: 0, width: 800, height: 600 },
    })
    doc.body.append(element)
    return element
}

/**
 * A video element as the modules see it.
 * @param {object} [props]
 * @returns {any}
 */
export function createVideo (props = {}) {
    const listeners = new Map()
    /** @type {any} */
    const video = {
        tagName: 'VIDEO',
        className: props.className ?? '',
        id: props.id ?? '',
        parentElement: null,
        children: [],
        rect: props.rect ?? { top: 0, left: 0, width: 640, height: 360 },
        duration: props.duration ?? 60,
        currentTime: props.currentTime ?? 0,
        playbackRate: props.playbackRate ?? 1,
        paused: props.paused ?? true,
        readyState: props.readyState ?? 2,
        volume: props.volume ?? 0.7,
        muted: props.muted ?? false,
        attrs: props.attrs ?? {},
        style: props.style ?? {},
        onSetTime: props.onSetTime ?? null,
        seekable: props.seekable ?? { length: 1, start: () => 0, end: () => props.duration ?? 60 },
        listeners,
        getBoundingClientRect () {
            const rect = this.rect
            return {
                top: rect.top,
                left: rect.left ?? 0,
                width: rect.width ?? 640,
                height: rect.height ?? 360,
                bottom: rect.top + (rect.height ?? 360),
                right: (rect.left ?? 0) + (rect.width ?? 640),
            }
        },
        getAttribute (name) {
            return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null
        },
        addEventListener (type, handler) {
            if (!listeners.has(type)) listeners.set(type, new Set())
            listeners.get(type).add(handler)
        },
        removeEventListener (type, handler) {
            listeners.get(type)?.delete(handler)
        },
        dispatch (type, event = {}) {
            const handlers = [...(listeners.get(type) ?? [])]
            for (const handler of handlers) handler({ type, target: video, ...event })
            return handlers.length
        },
        pausedByExtension: false,
        play () {
            this.pausedByExtension = true
            return Promise.resolve()
        },
        pause () {
            this.pausedByExtension = true
        },
    }

    props.currentTimeValue = props.currentTime ?? 0

    Object.defineProperty(video, 'currentTime', {
        get () {
            return props.currentTimeValue ?? 0
        },
        set (value) {
            if (typeof video.onSetTime === 'function') {
                const accepted = video.onSetTime(value)
                if (accepted !== true) return
            }
            props.currentTimeValue = value
        },
        configurable: true,
    })

    return video
}
