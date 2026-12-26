import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'

export const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
export const maxManifestBytes = 8192
export const manifestLifetime = 30 * 24 * 60 * 60 * 1000
const base64 = /^[A-Za-z0-9+/]+={0,2}$/
const envelopeSchema = z.object({
  payload: z.string().max(maxManifestBytes).regex(base64),
  signature: z.string().length(88).regex(base64)
}).strict()

const manifestSchema = z.object({
  version: z.string().regex(versionPattern),
  platform: z.enum(['darwin', 'win32']),
  arch: z.enum(['arm64', 'x64']),
  issuedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  size: z.number().int().positive().max(1024 ** 3),
  sha512: z.string().length(88).regex(/^[A-Za-z0-9+/]{86}==$/),
  stagingPercentage: z.number().int().min(0).max(100)
}).strict()

export const releaseSettingsSchema = z.object({
  feed: z.url({ protocol: /^https$/ }).refine(value => {
    const url = new URL(value)
    return !url.username && !url.password && !url.search && !url.hash && url.pathname.endsWith('/')
  }),
  publicKey: z.string().max(512),
  windowsCertificates: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(4)
}).strict()

export function verifyUpdateManifest(raw: string, publicKey: string, platform: string, arch: string, now: number) {
  if (Buffer.byteLength(raw) > maxManifestBytes) throw new Error('Update metadata exceeds limit')
  const envelope = envelopeSchema.parse(JSON.parse(raw))
  const signature = Buffer.from(envelope.signature, 'base64')
  const payload = Buffer.from(envelope.payload, 'base64')
  const key = createPublicKey(publicKey)
  if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, payload, key, signature)) {
    throw new Error('Update signature is invalid')
  }

  const info = manifestSchema.parse(JSON.parse(payload.toString('utf8')))
  if (info.platform !== platform || info.arch !== arch ||
      info.issuedAt > now + 300_000 || now >= info.expiresAt ||
      info.expiresAt <= info.issuedAt || info.expiresAt - info.issuedAt > manifestLifetime) {
    throw new Error('Update metadata is expired or for a different platform')
  }
  const extension = info.platform === 'darwin' ? 'zip' : 'exe'
  const filename = `Modern-Messenger-${info.version}-${info.arch}.${extension}`
  return {
    version: info.version,
    path: filename,
    sha512: info.sha512,
    files: [{ url: filename, size: info.size, sha512: info.sha512 }],
    releaseDate: new Date(info.issuedAt).toISOString(),
    stagingPercentage: info.stagingPercentage
  }
}
