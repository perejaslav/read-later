// @ts-check

/**
 * DOM helpers. Every node is built with `document.createElement` and
 * `textContent`; data never reaches `innerHTML`.
 *
 * @typedef {Object} ElProps
 * @property {string} [class]
 * @property {string} [className]
 * @property {string} [text]
 * @property {string} [id]
 * @property {string} [type]
 * @property {string} [title]
 * @property {string} [href]
 * @property {string} [role]
 * @property {Record<string, string>} [attrs]
 * @property {Record<string, string>} [dataset]
 * @property {Partial<CSSStyleDeclaration>} [style]
 * @property {Record<string, EventListener>} [on]
 * @typedef {Node|string|number|null|undefined} Child
 */

/**
 * @param {Node} parent
 * @param {Child|Child[]} child
 */
function appendChild (parent, child) {
    if (child === null || child === undefined) return
    if (Array.isArray(child)) {
        for (const item of child) appendChild(parent, item)
        return
    }
    parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)))
}

/**
 * @param {string} tag
 * @param {ElProps} [props]
 * @param {Child[]|string|Node} [children]
 * @returns {HTMLElement}
 */
export function el (tag, props = {}, children = []) {
    const node = document.createElement(tag)
    const target = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (node))

    for (const [key, value] of Object.entries(props)) {
        if (value === null || value === undefined) continue

        switch (key) {
            case 'class':
            case 'className':
                node.className = String(value)
                break
            case 'text':
                node.textContent = String(value)
                break
            case 'dataset':
                Object.assign(node.dataset, value)
                break
            case 'attrs':
                for (const [name, attributeValue] of Object.entries(/** @type {Record<string, unknown>} */ (value))) {
                    if (attributeValue !== null && attributeValue !== undefined) {
                        node.setAttribute(name, String(attributeValue))
                    }
                }
                break
            case 'style':
                Object.assign(node.style, value)
                break
            case 'on':
                for (const [event, handler] of Object.entries(/** @type {Record<string, EventListener>} */ (value))) {
                    node.addEventListener(event, handler)
                }
                break
            case 'html':
            case 'innerHTML':
            case 'outerHTML':
                throw new Error('el() does not accept HTML; pass text or child nodes')
            default:
                if (key in node) {
                    // Properties such as id, title, href, type, role.
                    target[key] = value
                } else {
                    node.setAttribute(key, String(value))
                }
        }
    }

    appendChild(node, children)
    return node
}

/**
 * Remove every child without touching innerHTML.
 * @param {Node} node
 */
export function clear (node) {
    node.textContent = ''
}

/**
 * @param {Child[]} children
 * @returns {DocumentFragment}
 */
export function fragment (children) {
    const holder = document.createDocumentFragment()
    appendChild(holder, children)
    return holder
}
