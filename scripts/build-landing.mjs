// Builds the landing page into a folder ready to upload: the page with the
// popup, shared modules, and icons its demo runs. Unbundled, a first visit
// waits on one round trip per level of @import and import, about a dozen in
// a row, so the styles and the popup's scripts ship bundled.
// Usage: bun scripts/build-landing.mjs <out-dir> [version]
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const [out, version] = process.argv.slice(2)
if (!out) throw new Error('Usage: bun scripts/build-landing.mjs <out-dir> [version]')
if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`)

const skip = /\.test\.mjs$|\.d\.ts$|\.DS_Store$/
for (const entry of ['index.html', 'landing', 'popup', 'modules', 'icons']) {
    cpSync(join(root, entry), join(out, entry), {
        recursive: true,
        filter:    path => !skip.test(path),
    })
}

// Inline @import rules as written. Bun's CSS bundler would also rewrite
// light-dark() colors, and the imported files hold no relative url()s.
const inlineImports = file => readFileSync(file, 'utf8')
    .replace(/^@import "([^"]+)";\n/gm, (_, path) => inlineImports(resolve(dirname(file), path)))
for (const file of ['landing/landing.css', 'popup/popup.css'])
    writeFileSync(join(out, file), inlineImports(join(root, file)))

// Dexie is a UMD script that sets globalThis.Dexie. Bundled as is, it would
// be wrapped as CommonJS and set module.exports instead, so it's loaded as
// an ES module with module, exports, and define hidden.
const dexieAsScript = {
    name: 'dexie-as-script',
    setup (build) {
        build.onLoad({ filter: /dexie\.min\.js$/ }, ({ path }) => ({
            contents: `var exports, module, define;\n${readFileSync(path, 'utf8')}\nexport {}`,
            loader:   'js',
        }))
    },
}
const bundle = await Bun.build({
    entrypoints: [join(root, 'popup/popup.js')],
    outdir:      join(out, 'popup'),
    minify:      true,
    plugins:     [dexieAsScript],
})
if (!bundle.success) throw new AggregateError(bundle.logs, 'Unable to bundle the popup')

// Browsers may keep styles and scripts for hours; a new URL per release
// makes the page load the files built with it.
if (version) {
    const page = join(out, 'index.html')
    writeFileSync(page, readFileSync(page, 'utf8').replace(
        /"(landing\/landing\.(?:css|js)|popup\/popup\.html)"/g, `"$1?v=${version}"`))
}
