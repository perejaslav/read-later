// @ts-check

import { progressPercent } from '../domain/item.js'

/**
 * CSV export. A spreadsheet treats a cell that begins with `=`, `+`, `-` or
 * `@` as a formula, so such a value is prefixed with an apostrophe. Quotes,
 * commas and line breaks are quoted the usual CSV way.
 */

/** A value that a spreadsheet would otherwise evaluate, even after spaces or tabs. */
const FORMULA_START = /^[ \t]*[=+\-@]/

/**
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvValue (value) {
    let text = value === null || value === undefined ? '' : String(value)
    if (FORMULA_START.test(text)) text = `'${text}`
    if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`
    }
    return text
}

/**
 * One line for every record. Progress is written as a percentage; the reading
 * position and the video timestamp cannot be stored in a CSV.
 * @param {Array<Partial<import('../domain/item.js').Item>>} items
 * @returns {string}
 */
export function buildCsv (items) {
    const header = ['title', 'url', 'domain', 'status', 'tags', 'pinned', 'createdAt', 'progress']
    const lines = [header.join(',')]

    for (const item of Array.isArray(items) ? items : []) {
        const percent = item && item.progress ? progressPercent(/** @type {any} */ (item)) : null
        lines.push([
            item.title ?? '',
            item.url ?? '',
            item.domain ?? '',
            item.status ?? '',
            Array.isArray(item.tags) ? item.tags.join(', ') : '',
            item.pinned === true ? 'true' : 'false',
            Number.isFinite(item.createdAt) ? new Date(Number(item.createdAt)).toISOString() : '',
            percent === null ? '' : String(percent),
        ].map(escapeCsvValue).join(','))
    }

    return `${lines.join('\r\n')}\r\n`
}

/**
 * @param {Date} [now]
 * @returns {string}
 */
export function csvFilename (now = new Date()) {
    return `read-later-${now.toISOString().slice(0, 10)}.csv`
}
