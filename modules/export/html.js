// @ts-check

import { canonicalizeUrl, isCanonicalUrlError } from '../domain/url.js'

/**
 * Netscape bookmark files: the format Chrome reads and writes. Reading is done
 * with a small tokenizer instead of a DOM parser, so the importer works in the
 * worker and in tests without a document.
 *
 * A bookmarks file has no reading progress, no video position and no folders;
 * the exported file says so, and the settings page repeats it. Import is
 * richer: a Chrome bookmarks file keeps the folder path of every link.
 */

export const MAX_BOOKMARK_BYTES = 25 * 1024 * 1024
export const MAX_BOOKMARK_LINKS = 20000

/** @typedef {{url: string, title: string, folder: string}} BookmarkLink */
/** @typedef {{ok: true, links: BookmarkLink[], folders: number, skipped: number}
 *            | {ok: false, code: string, message: string}} BookmarkParse */

const TOKEN = /<DT>\s*<H3\b[^>]*>([\s\S]*?)<\/H3>|<DT>\s*<A\b([^>]*)>([\s\S]*?)<\/A>|<DL\b[^>]*>|<\/DL>/gi
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i

/**
 * @param {string} text
 * @returns {string}
 */
function decodeEntities (text) {
    return text
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
}

/**
 * @param {string} text
 * @returns {string}
 */
function plainText (text) {
    return decodeEntities(String(text).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
}

/**
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml (text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * @param {string} attrs
 * @returns {string}
 */
function readHref (attrs) {
    const match = HREF.exec(attrs)
    return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? '') : ''
}

/**
 * Read a Chrome bookmarks file, keeping the folder path of every link.
 * @param {string} text
 * @returns {BookmarkParse}
 */
export function parseBookmarksHtml (text) {
    if (typeof text !== 'string') return { ok: false, code: 'invalid', message: 'The file is not text' }
    if (new TextEncoder().encode(text).length > MAX_BOOKMARK_BYTES) {
        return { ok: false, code: 'too-large', message: 'The file is larger than 25 MiB' }
    }

    /** @type {BookmarkLink[]} */
    const links = []
    /** @type {string[]} */
    const folders = []
    let folderCount = 0
    let skipped = 0
    /** @type {string|null} */
    let pendingFolder = null

    TOKEN.lastIndex = 0
    let match
    while ((match = TOKEN.exec(text)) !== null) {
        if (match[1] !== undefined) {
            pendingFolder = plainText(match[1]) || 'Folder'
            continue
        }

        if (match[3] !== undefined) {
            const href = readHref(match[2] ?? '')
            if (href === '') {
                skipped += 1
                continue
            }

            const parsed = canonicalizeUrl(href)
            if (isCanonicalUrlError(parsed)) {
                skipped += 1
                continue
            }

            if (links.length >= MAX_BOOKMARK_LINKS) {
                skipped += 1
                continue
            }

            links.push({
                url: parsed.url,
                title: plainText(match[3] ?? '') || parsed.domain,
                folder: folders.join(' / '),
            })
            continue
        }

        if (/^<DL\b/i.test(match[0])) {
            if (pendingFolder !== null) {
                folders.push(pendingFolder)
                folderCount += 1
                pendingFolder = null
            }
            continue
        }

        if (/^<\/DL/i.test(match[0])) folders.pop()
    }

    return { ok: true, links, folders: folderCount, skipped }
}

/**
 * Write the bookmarks file Chrome imports. Reading position and video time are
 * not part of the format, and the warning at the top says so.
 * @param {Array<Partial<import('../domain/item.js').Item>>} items
 * @param {{generatedAt?: number}} [options]
 * @returns {string}
 */
export function buildBookmarksHtml (items, { generatedAt = Date.now() } = {}) {
    const lines = [
        '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
        '<!-- This is an automatically generated file. -->',
        '<!-- Reading and video progress, folders, status and pinning are not kept in a bookmarks file. -->',
        '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
        '<TITLE>Read Later</TITLE>',
        '<H1>Read Later</H1>',
        '<DL><p>',
    ]

    for (const item of Array.isArray(items) ? items : []) {
        if (!item || typeof item.url !== 'string' || item.url === '') continue
        const added = Number.isFinite(item.createdAt)
            ? ` ADD_DATE="${Math.floor(Number(item.createdAt) / 1000)}"`
            : ''
        const title = item.title || item.url
        lines.push(`    <DT><A HREF="${escapeHtml(item.url)}"${added}>${escapeHtml(title)}</A>`)
    }

    lines.push('</DL><p>')
    lines.push(`<!-- Exported ${new Date(generatedAt).toISOString()} -->`)
    return `${lines.join('\n')}\n`
}

/**
 * @param {Date} [now]
 * @returns {string}
 */
export function htmlFilename (now = new Date()) {
    return `read-later-${now.toISOString().slice(0, 10)}.html`
}
