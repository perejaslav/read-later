import { describe, expect, test } from 'bun:test'
import { buildBookmarksHtml, parseBookmarksHtml } from './html.js'

const ITEM = {
    id: 'a'.repeat(64),
    url: 'https://example.com/article?a=1&b=2',
    title: 'A & B <read>',
    tags: ['longread'],
    status: 'inbox',
    createdAt: 1764000000000,
}

describe('buildBookmarksHtml', () => {
    test('writes the Netscape bookmark format and escapes the values', () => {
        const html = buildBookmarksHtml([ITEM])
        expect(html).toContain('<!DOCTYPE NETSCAPE-Bookmark-file-1>')
        expect(html).toContain('<DT><A HREF="https://example.com/article?a=1&amp;b=2"')
        expect(html).toContain('A &amp; B &lt;read&gt;')
        expect(html).not.toContain('<read>')
    })

    test('warns that progress is lost', () => {
        const html = buildBookmarksHtml([ITEM])
        expect(html.toLowerCase()).toContain('progress')
        expect(html.toLowerCase()).toContain('not')
    })
})

describe('parseBookmarksHtml', () => {
    test('reads nested folders and decodes entities', () => {
        const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
    <DT><H3>Reading</H3>
    <DL><p>
        <DT><H3>Tech &amp; Science</H3>
        <DL><p>
            <DT><A HREF="https://example.com/one?a=1&amp;b=2">One &amp; only</A>
            <DT><A HREF="https://example.com/two">Two</A>
        </DL><p>
        <DT><A HREF="https://example.com/three">Three</A>
    </DL><p>
</DL><p>`

        const result = parseBookmarksHtml(html)
        expect(result.ok).toBe(true)
        expect(result.links).toHaveLength(3)
        expect(result.folders).toBe(2)
        expect(result.links[0]).toEqual({
            url: 'https://example.com/one?a=1&b=2',
            title: 'One & only',
            folder: 'Reading / Tech & Science',
        })
        expect(result.links[2].folder).toBe('Reading')
    })

    test('skips internal pages and javascript links', () => {
        const html = `<DL><p>
            <DT><A HREF="chrome://settings">Settings</A>
            <DT><A HREF="javascript:alert(1)">Bad</A>
            <DT><A HREF="https://example.com/ok">Ok</A>
        </DL>`
        const result = parseBookmarksHtml(html)
        expect(result.links.map(link => link.url)).toEqual(['https://example.com/ok'])
        expect(result.skipped).toBe(2)
    })

    test('rejects a file above 25 MiB', () => {
        const result = parseBookmarksHtml('x'.repeat(25 * 1024 * 1024 + 1))
        expect(result.ok).toBe(false)
        expect(result.code).toBe('too-large')
    })
})
