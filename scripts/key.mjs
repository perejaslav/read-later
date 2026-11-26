/**
 * Generate (once) the RSA key pair that gives this fork its own stable
 * extension id, and write the public key into `manifest.json`.
 *
 * The private key never enters the repository and never enters the ZIP: it is
 * kept in `~/.read-later/extension-key.pem` (override the directory with
 * READ_LATER_KEY_DIR). Run the script again to reuse the same key; delete the
 * file to start a new identity.
 *
 *   bun run key
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const manifestPath = join(root, 'manifest.json')

const keyDir = process.env.READ_LATER_KEY_DIR || join(homedir(), '.read-later')
const privateKeyPath = join(keyDir, 'extension-key.pem')

if (!existsSync(privateKeyPath)) {
    mkdirSync(keyDir, { recursive: true })
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    writeFileSync(privateKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
    console.log(`generated a new private key: ${privateKeyPath}`)
} else {
    console.log(`reusing the private key: ${privateKeyPath}`)
}

const privateKey = createPrivateKey(readFileSync(privateKeyPath))
const publicDer = createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
const key = Buffer.from(publicDer).toString('base64')

// Chrome derives the unpacked extension id from the SHA-256 of the public key.
const hex = createHash('sha256').update(publicDer).digest('hex').slice(0, 32)
const extensionId = [...hex].map(char => String.fromCharCode(97 + parseInt(char, 16))).join('')

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
manifest.key = key
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`)

console.log(`extension id: ${extensionId}`)
console.log('manifest.json key updated')
