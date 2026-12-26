import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { expect, test } from 'vitest'
import { manifestLifetime, verifyUpdateManifest } from '../src/main/update-manifest'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
const now = Date.now()
const manifest = {
  version: '0.2.0',
  platform: 'win32',
  arch: 'x64',
  issuedAt: now,
  expiresAt: now + manifestLifetime,
  size: 18,
  sha512: createHash('sha512').update('test signed update').digest('base64'),
  stagingPercentage: 10
}

function signed(data: typeof manifest) {
  const payload = Buffer.from(JSON.stringify(data))
  return {
    payload: payload.toString('base64'),
    signature: sign(null, payload, privateKey).toString('base64')
  }
}

test('signed release metadata binds version, rollout and checksum to the platform artifact', () => {
  const info = verifyUpdateManifest(JSON.stringify(signed(manifest)), pem, 'win32', 'x64', now)
  expect(info.files).toEqual([{ url: 'Modern-Messenger-0.2.0-x64.exe', size: 18, sha512: manifest.sha512 }])
  expect(info.stagingPercentage).toBe(10)
})

test('update metadata rejects tampering, unexpected fields, another target and expiry', () => {
  const release = signed(manifest)
  const modified = { ...release, payload: signed({ ...manifest, stagingPercentage: 100 }).payload }
  const forged = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const extraField = { ...manifest, url: 'https://example.test/update.exe' }
  const cases = [
    () => verifyUpdateManifest(JSON.stringify(modified), pem, 'win32', 'x64', now),
    () => verifyUpdateManifest(JSON.stringify(release), forged, 'win32', 'x64', now),
    () => verifyUpdateManifest(JSON.stringify(signed(extraField)), pem, 'win32', 'x64', now),
    () => verifyUpdateManifest(JSON.stringify(release), pem, 'darwin', 'arm64', now),
    () => verifyUpdateManifest(JSON.stringify(release), pem, 'win32', 'x64', manifest.expiresAt)
  ]
  for (const verify of cases) expect(verify).toThrow()
})
