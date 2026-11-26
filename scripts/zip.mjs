/**
 * Pack `dist/` into a deterministic ZIP.
 *
 * Fixed timestamps (1980-01-01), sorted entries, fixed permissions and raw
 * deflate: two runs over the same sources produce byte-identical archives.
 * `manifest.json` sits at the archive root.
 *
 *   bun run zip
 */
import { createHash } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const root = resolve(import.meta.dir, '..')
const dist = join(root, 'dist')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const zipPath = join(root, `${pkg.name}-${pkg.version}.zip`)

if (!existsSync(join(dist, 'manifest.json'))) {
    console.error('zip: dist/ is missing — run `bun run build` first')
    process.exit(1)
}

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

function listFiles (directory) {
    const files = []
    for (const name of readdirSync(directory).sort()) {
        const path = join(directory, name)
        if (statSync(path).isDirectory()) files.push(...listFiles(path))
        else files.push(path)
    }
    return files
}

const DOS_DATE = 0x0021 // 1980-01-01
const DOS_TIME = 0x0000
const FLAGS = 0x0800 // UTF-8 file names
const METHOD = 8 // deflate
const VERSION_NEEDED = 20
const VERSION_MADE_BY = 0x031E // UNIX, ZIP 3.0
const EXTERNAL_ATTRIBUTES = (0o100644 << 16) >>> 0

const localParts = []
const centralParts = []
let offset = 0

for (const path of listFiles(dist)) {
    const name = relative(dist, path).split(sep).join('/')
    const data = readFileSync(path)
    const compressed = deflateRawSync(data, { level: 9 })
    const crc = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(VERSION_NEEDED, 4)
    local.writeUInt16LE(FLAGS, 6)
    local.writeUInt16LE(METHOD, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)

    const localHeader = Buffer.concat([local, Buffer.from(name, 'utf8'), compressed])
    localParts.push(localHeader)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(VERSION_MADE_BY, 4)
    central.writeUInt16LE(VERSION_NEEDED, 6)
    central.writeUInt16LE(FLAGS, 8)
    central.writeUInt16LE(METHOD, 10)
    central.writeUInt16LE(DOS_TIME, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(EXTERNAL_ATTRIBUTES, 38)
    central.writeUInt32LE(offset, 42)

    centralParts.push(Buffer.concat([central, Buffer.from(name, 'utf8')]))
    offset += localHeader.length
}

const centralDirectory = Buffer.concat(centralParts)
const end = Buffer.alloc(22)
end.writeUInt32LE(0x06054b50, 0)
end.writeUInt16LE(0, 4)
end.writeUInt16LE(0, 6)
end.writeUInt16LE(centralParts.length, 8)
end.writeUInt16LE(centralParts.length, 10)
end.writeUInt32LE(centralDirectory.length, 12)
end.writeUInt32LE(offset, 16)
end.writeUInt16LE(0, 20)

const archive = Buffer.concat([...localParts, centralDirectory, end])
writeFileSync(zipPath, archive)

const sha256 = createHash('sha256').update(archive).digest('hex')
console.log(`${relative(root, zipPath)}  ${archive.length} bytes  ${centralParts.length} files`)
console.log(`SHA-256: ${sha256}`)
