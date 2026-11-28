import { describe, expect, test } from 'bun:test'
import { buildCsv, escapeCsvValue } from './csv.js'

describe('escapeCsvValue', () => {
    test('escapes spreadsheet formulas', () => {
        expect(escapeCsvValue('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)")
        expect(escapeCsvValue('+cmd')).toBe("'+cmd")
        expect(escapeCsvValue('-2+3')).toBe("'-2+3")
        expect(escapeCsvValue('@import')).toBe("'@import")
    })

    test('quotes commas, quotes and line breaks', () => {
        expect(escapeCsvValue('a,b')).toBe('"a,b"')
        expect(escapeCsvValue('say "hi"')).toBe('"say ""hi"""')
        expect(escapeCsvValue('line\nbreak')).toBe('"line\nbreak"')
    })

    test('escapes a formula that hides behind spaces or a tab', () => {
        expect(escapeCsvValue(' =1+1')).toBe("' =1+1")
        expect(escapeCsvValue('\t=1+1')).toBe("'\t=1+1")
        const text = buildCsv([{ title: '  =HYPERLINK("http://x")', url: 'https://example.com' }])
        expect(text.split('\r\n')[1].startsWith('"\'  =HYPERLINK')).toBe(true)
    })

    test('leaves an ordinary value alone', () => {
        expect(escapeCsvValue('Read Later')).toBe('Read Later')
        expect(escapeCsvValue(42)).toBe('42')
    })
})

describe('buildCsv', () => {
    test('writes a header and one row per record', () => {
        const text = buildCsv([
            {
                title: 'Example',
                url: 'https://example.com/a',
                domain: 'example.com',
                status: 'inbox',
                folder: 'Work, reading',
                pinned: true,
                createdAt: 1764000000000,
                progress: null,
            },
        ])

        const [header, row] = text.trim().split('\r\n')
        expect(header).toBe('title,url,domain,status,folder,pinned,createdAt,progress')
        expect(row).toContain('"Work, reading"')
        expect(row).toContain('https://example.com/a')
    })

    test('a title that looks like a formula cannot run in a spreadsheet', () => {
        const text = buildCsv([{ title: '=HYPERLINK("http://x")', url: 'https://example.com' }])
        const row = text.trim().split('\r\n')[1]
        expect(row.startsWith('"\'=HYPERLINK(""http://x"")"')).toBe(true)
    })
})
