/**
 * Generate the four extension icons from code — no external assets, no image
 * libraries. Every run produces byte-identical PNGs.
 *
 *   bun run icons
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const iconsDir = join(root, 'icons')

const SIZES = [16, 32, 48, 128]
const SS = 4 // supersampling factor for anti-aliasing

const BG_TOP = [198, 92, 46]
const BG_BOTTOM = [150, 58, 24]
const PAGE = [255, 249, 240]
const LINE = [216, 199, 180]
const MARK = [125, 50, 19]

/* ------------------------------------------------------------------ shapes */

function roundedRect (x0, y0, x1, y1, radius) {
    return (x, y) => {
        if (x < x0 || x > x1 || y < y0 || y > y1) return false
        const cx = Math.min(Math.max(x, x0 + radius), x1 - radius)
        const cy = Math.min(Math.max(y, y0 + radius), y1 - radius)
        const dx = x - cx
        const dy = y - cy
        return dx * dx + dy * dy <= radius * radius
    }
}

/* ------------------------------------------------------------------ canvas */

function blankCanvas (size) {
    return new Float32Array(size * size * 4)
}

function blend (canvas, size, x, y, color, alpha) {
    const index = (y * size + x) * 4
    const srcA = alpha
    const dstA = canvas[index + 3]
    const outA = srcA + dstA * (1 - srcA)
    if (outA === 0) return
    for (let channel = 0; channel < 3; channel += 1) {
        canvas[index + channel] = (color[channel] * srcA + canvas[index + channel] * dstA * (1 - srcA)) / outA
    }
    canvas[index + 3] = outA
}

function paint (canvas, size, inside, color, { gradient = null } = {}) {
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            if (!inside(x + 0.5, y + 0.5)) continue
            const rgb = gradient ? gradient(y / size) : color
            blend(canvas, size, x, y, rgb, 1)
        }
    }
}

function mix (a, b, t) {
    return [
        Math.round(a[0] + (b[0] - a[0]) * t),
        Math.round(a[1] + (b[1] - a[1]) * t),
        Math.round(a[2] + (b[2] - a[2]) * t),
    ]
}

function drawIcon (pixels) {
    const S = pixels
    const canvas = blankCanvas(S)

    paint(canvas, S, roundedRect(0, 0, S, S, S * 0.2), BG_TOP, {
        gradient: t => mix(BG_TOP, BG_BOTTOM, t),
    })

    const pageX0 = S * 0.25
    const pageX1 = S * 0.75
    const pageY0 = S * 0.15
    const pageY1 = S * 0.85
    paint(canvas, S, roundedRect(pageX0, pageY0, pageX1, pageY1, S * 0.05), PAGE)

    const lineX0 = S * 0.34
    const widths = [0.30, 0.26, 0.17]
    for (let i = 0; i < widths.length; i += 1) {
        const y0 = S * (0.34 + i * 0.13)
        const y1 = y0 + S * 0.05
        paint(canvas, S, roundedRect(lineX0, y0, lineX0 + S * widths[i], y1, S * 0.02), LINE)
    }

    paint(canvas, S, roundedRect(S * 0.57, pageY0, S * 0.71, S * 0.46, S * 0.02), MARK)

    return canvas
}

/* ------------------------------------------------------------------- PNG */

const CRC_TABLE = (() => {
    const table = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
        let c = n
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
        table[n] = c >>> 0
    }
    return table
})()

function crc32 (buffer) {
    let crc = 0xFFFFFFFF
    for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8)
    return (crc ^ 0xFFFFFFFF) >>> 0
}

function chunk (type, data) {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length, 0)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body), 0)
    return Buffer.concat([length, body, crc])
}

function encodePng (size, rgba) {
    const stride = size * 4 + 1
    const raw = Buffer.alloc(stride * size)
    for (let y = 0; y < size; y += 1) {
        raw[y * stride] = 0 // filter: none
        for (let x = 0; x < size; x += 1) {
            const source = (y * size + x) * 4
            const target = y * stride + 1 + x * 4
            raw[target] = rgba[source]
            raw[target + 1] = rgba[source + 1]
            raw[target + 2] = rgba[source + 2]
            raw[target + 3] = rgba[source + 3]
        }
    }

    const header = Buffer.alloc(13)
    header.writeUInt32BE(size, 0)
    header.writeUInt32BE(size, 4)
    header[8] = 8 // bit depth
    header[9] = 6 // colour type: RGBA
    header[10] = 0
    header[11] = 0
    header[12] = 0

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ])
}

function downsample (canvas, sourceSize, size) {
    const out = Buffer.alloc(size * size * 4)
    const factor = sourceSize / size
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            let r = 0
            let g = 0
            let b = 0
            let a = 0
            let count = 0
            for (let sy = y * factor; sy < (y + 1) * factor; sy += 1) {
                for (let sx = x * factor; sx < (x + 1) * factor; sx += 1) {
                    const index = (Math.floor(sy) * sourceSize + Math.floor(sx)) * 4
                    const alpha = canvas[index + 3]
                    r += canvas[index] * alpha
                    g += canvas[index + 1] * alpha
                    b += canvas[index + 2] * alpha
                    a += alpha
                    count += 1
                }
            }
            const target = (y * size + x) * 4
            if (a > 0) {
                out[target] = Math.round(r / a)
                out[target + 1] = Math.round(g / a)
                out[target + 2] = Math.round(b / a)
            }
            out[target + 3] = Math.round(a / count)
        }
    }
    return out
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="Read Later">
    <defs>
        <linearGradient id="rl-bg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#c65c2e"/>
            <stop offset="1" stop-color="#963a18"/>
        </linearGradient>
    </defs>
    <rect width="128" height="128" rx="26" fill="url(#rl-bg)"/>
    <rect x="32" y="19" width="64" height="90" rx="6" fill="#fff9f0"/>
    <rect x="44" y="44" width="38" height="6" rx="3" fill="#d8c7b4"/>
    <rect x="44" y="60" width="33" height="6" rx="3" fill="#d8c7b4"/>
    <rect x="44" y="76" width="22" height="6" rx="3" fill="#d8c7b4"/>
    <rect x="73" y="19" width="18" height="39" rx="3" fill="#7d3213"/>
</svg>
`

mkdirSync(iconsDir, { recursive: true })

for (const size of SIZES) {
    const canvas = drawIcon(size * SS)
    const png = encodePng(size, downsample(canvas, size * SS, size))
    writeFileSync(join(iconsDir, `rl-${size}.png`), png)
    console.log(`icons/rl-${size}.png ${png.length} bytes`)
}

writeFileSync(join(iconsDir, 'read-later.svg'), SVG)
console.log('icons/read-later.svg')
