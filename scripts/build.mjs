/**
 * Build a clean `dist/` from the source tree.
 *
 * Copies only what Chrome needs, validates the manifest and refuses to ship
 * tests, source maps or development files.
 *
 *   bun run build
 */
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'

const root = resolve(import.meta.dir, '..')
const dist = join(root, 'dist')

const ENTRIES = [
    'manifest.json',
    '_locales',
    'icons',
    'background',
    'content',
    'popup',
    'archive',
    'options',
    'modules',
    'LICENSE',
    'NOTICE.md',
]

const SKIP_DIRECTORIES = new Set(['node_modules', '.git', 'coverage', '__pycache__'])
const SKIP_FILE = /(^|\/)(\.DS_Store|Thumbs\.db)$|\.(test|spec)\.[cm]?js$|\.map$|\.d\.ts$/

/** Text files are written to `dist/` with LF, whatever the checkout used. */
const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.json', '.css', '.html', '.md', '.svg', '.txt'])

/**
 * A CRLF checkout must not change the bytes of `dist/` or of the ZIP built
 * from it, so every text file is normalized to LF after copying.
 * @param {string} path
 */
function normalizeLineEndings (path) {
    if (!TEXT_EXTENSIONS.has(extname(path).toLowerCase()) && basename(path) !== 'LICENSE') return
    const data = readFileSync(path)
    if (!data.includes(13)) return
    writeFileSync(path, data.toString('utf8').replace(/\r\n/g, '\n'))
}

function skipPath (path) {
    return SKIP_FILE.test(path.split(sep).join('/'))
}

function listFiles (directory) {
    const entries = []
    for (const name of readdirSync(directory)) {
        const path = join(directory, name)
        if (SKIP_DIRECTORIES.has(name)) continue
        if (statSync(path).isDirectory()) entries.push(...listFiles(path))
        else if (!skipPath(relative(root, path))) entries.push(path)
    }
    return entries
}

function fail (message) {
    console.error(`build: ${message}`)
    process.exit(1)
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))

if (manifest.manifest_version !== 3) fail('manifest_version must be 3')
if (manifest.version !== pkg.version) fail(`manifest version ${manifest.version} does not match package version ${pkg.version}`)
if (!manifest.key || manifest.key.length < 100) fail('manifest.key is missing — run `bun run key`')
if (!manifest.default_locale) fail('manifest.default_locale is missing')
if (!existsSync(join(root, '_locales', manifest.default_locale, 'messages.json'))) {
    fail(`missing _locales/${manifest.default_locale}/messages.json`)
}

for (const path of [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.options_page,
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
]) {
    if (path && !existsSync(join(root, path))) fail(`manifest references a missing file: ${path}`)
}

const REQUIRED_PERMISSIONS = ['storage', 'contextMenus', 'activeTab', 'scripting', 'favicon', 'alarms']
for (const permission of REQUIRED_PERMISSIONS) {
    if (!manifest.permissions?.includes(permission)) fail(`permission "${permission}" is required`)
}

const FORBIDDEN_PERMISSIONS = ['tabs', 'history', 'cookies', 'downloads', 'webRequest', 'unlimitedStorage']
for (const permission of FORBIDDEN_PERMISSIONS) {
    if (manifest.permissions?.includes(permission)) fail(`permission "${permission}" must not be declared`)
}

rmSync(dist, { recursive: true, force: true })

for (const entry of ENTRIES) {
    const source = join(root, entry)
    if (!existsSync(source)) fail(`missing entry: ${entry}`)
    cpSync(source, join(dist, entry), {
        recursive: true,
        filter: sourcePath => {
            const name = sourcePath.split(sep).at(-1)
            if (SKIP_DIRECTORIES.has(name)) return false
            if (statSync(sourcePath).isDirectory()) return true
            return !skipPath(sourcePath.split(sep).join('/'))
        },
    })
}

for (const file of listFiles(dist)) normalizeLineEndings(file)

const shipped = listFiles(dist)
if (shipped.length === 0) fail('dist is empty')

const size = shipped.reduce((total, file) => total + statSync(file).size, 0)
console.log(`build: ${shipped.length} files, ${(size / 1024).toFixed(1)} KiB in dist/`)
