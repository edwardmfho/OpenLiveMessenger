import { createHash, createPrivateKey, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'

const [platform, arch, artifact, output, rollout = '100'] = process.argv.slice(2)
const extension = platform === 'darwin' ? 'zip' : 'exe'
const name = /^Modern-Messenger-((?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2})-(x64|arm64)\.(zip|exe)$/
const match = artifact && name.exec(basename(artifact))
const keyFile = process.env.OLM_UPDATE_SIGNING_KEY_FILE
if (!['darwin', 'win32'].includes(platform) || !match || match[2] !== arch || match[3] !== extension ||
    !output || !/^(100|[1-9]?\d)$/.test(rollout) || !keyFile) {
  throw new Error('Use sign-update.mjs <darwin|win32> <x64|arm64> <release artifact> <new release.json> [percentage] with OLM_UPDATE_SIGNING_KEY_FILE')
}

const key = createPrivateKey(await readFile(keyFile))
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Update signing requires an Ed25519 key')
const { size } = await stat(artifact)
if (size < 1 || size > 1024 ** 3) throw new Error('Unexpected artifact size')
const hash = createHash('sha512')
for await (const chunk of createReadStream(artifact)) hash.update(chunk)
const issuedAt = Date.now()
const payload = Buffer.from(JSON.stringify({
  platform, arch, version: match[1], issuedAt, expiresAt: issuedAt + 30 * 24 * 60 * 60 * 1000,
  size, sha512: hash.digest('base64'), stagingPercentage: Number(rollout)
}))
const signature = sign(null, payload, key)
await writeFile(output, JSON.stringify({ payload: payload.toString('base64'), signature: signature.toString('base64') }) + '\n', { flag: 'wx' })
