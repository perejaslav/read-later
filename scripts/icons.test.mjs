import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const SIZES = [16, 32, 48, 128]

function decodePng (path) {
    const buffer = readFileSync(path)
    const signature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    for (let i = 0; i < signature.length; i += 1) {
        if (buffer[i] !== signature[i]) throw new Error(`${path}: not a PNG`)
    }

    let offset = 8
    let width = 0
    let height = 0
    let colorType = 0
    const idat = []

    while (offset < buffer.length) {
        const length = buffer.readUInt32BE(offset)
        const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
        const data = buffer.subarray(offset + 8, offset + 8 + length)
        if (type === 'IHDR') {
            width = data.readUInt32BE(0)
            height = data.readUInt32BE(4)
            colorType = data[9]
        } else if (type === 'IDAT') {
            idat.push(Buffer.from(data))
        } else if (type === 'IEND') {
            break
        }
        offset += 12 + length
    }

    if (colorType !== 6) throw new Error(`${path}: expected RGBA, got colour type ${colorType}`)

    const raw = inflateSync(Buffer.concat(idat))
    const stride = width * 4 + 1
    const rgba = Buffer.alloc(width * height * 4)
    for (let y = 0; y < height; y += 1) {
        const filter = raw[y * stride]
        if (filter !== 0) throw new Error(`${path}: unexpected filter ${filter}`)
        raw.copy(rgba, y * width * 4, y * stride + 1, y * stride + 1 + width * 4)
    }

    return {
        width,
        height,
        alpha: (x, y) => rgba[(y * width + x) * 4 + 3],
        pixel: (x, y) => [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)],
    }
}

describe('generated icons', () => {
    test('all four sizes exist and decode as RGBA', () => {
        for (const size of SIZES) {
            const image = decodePng(join(root, 'icons', `rl-${size}.png`))
            expect(image.width, `rl-${size}.png`).toBe(size)
            expect(image.height, `rl-${size}.png`).toBe(size)
        }
    })

    test('the background and the centre are opaque', () => {
        const image = decodePng(join(root, 'icons', 'rl-128.png'))
        expect(image.alpha(64, 6)).toBeGreaterThanOrEqual(250)
        expect(image.alpha(64, 64)).toBeGreaterThanOrEqual(200)
        expect(image.pixel(64, 64)[3]).toBeGreaterThanOrEqual(200)
    })

    test('the 16 px icon is dense, not a ghost', () => {
        const image = decodePng(join(root, 'icons', 'rl-16.png'))
        let opaque = 0
        for (let y = 0; y < image.height; y += 1) {
            for (let x = 0; x < image.width; x += 1) {
                if (image.alpha(x, y) >= 200) opaque += 1
            }
        }
        expect(opaque / (image.width * image.height)).toBeGreaterThan(0.6)
    })
})
