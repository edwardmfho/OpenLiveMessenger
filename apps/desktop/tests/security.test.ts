import { describe, expect, it } from 'vitest'
import { desktopCommandSchema, interactionContentSchema, interactionCooldown, interactionEventType, isFreshAttention, reserveInteraction } from '../src/shared/experience'
import { isEncryptedRoomPayload, roomAlgorithm } from '../src/shared/encrypted-room'
import { messagingCommandSchema } from '../src/shared/messaging'
import { credentialsSchema, validateHomeserver } from '../src/shared/protocol'
import { socialCommandSchema, socialPath } from '../src/shared/social'
import { isProtectedStorageBackend, isSessionRequest, isTrustedSender, rendererAssetPath } from '../src/main/security'

describe('window and request boundaries', () => {
  it('rejects untrusted frames and other windows', () => {
    const frame = { url: 'file:///app/index.html' }
    const contents = { mainFrame: frame }
    const owner = { webContents: contents }
    expect(isTrustedSender(contents, frame, owner, frame.url)).toBe(true)
    expect(isTrustedSender({}, frame, owner, frame.url)).toBe(false)
    expect(isTrustedSender(contents, { url: frame.url }, owner, frame.url)).toBe(false)
    expect(isTrustedSender(contents, frame, owner, 'file:///app/session.html')).toBe(false)
    expect(isTrustedSender(contents, frame, null, frame.url)).toBe(false)
  })

  it('rejects insecure, non-local, or credential-bearing homeservers', () => {
    expect(validateHomeserver('http://127.0.0.1:8008/', true)).toBe('http://127.0.0.1:8008')
    for (const url of ['http://remote.example', 'https://name:password@remote.example', 'javascript:alert(1)', 'https://remote.example/path', 'https://remote.example?token=x']) {
      expect(() => validateHomeserver(url, true)).toThrow()
    }
    expect(() => validateHomeserver('http://localhost:8008', false)).toThrow()
    expect(validateHomeserver('https://matrix.example')).toBe('https://matrix.example')
  })

  it('refuses extra fields and invalid credentials', () => {
    expect(credentialsSchema.safeParse({ homeserver: 'https://matrix.example', username: 'alice', password: 'secret', token: 'other' }).success).toBe(false)
    expect(credentialsSchema.safeParse({ homeserver: 'https://matrix.example', username: '', password: 'secret' }).success).toBe(false)
  })

  it('accepts bundled pages and assets only from the owning renderer origin', () => {
    expect(rendererAssetPath('messenger://session/session.html', 'session')).toBe('session.html')
    expect(rendererAssetPath('messenger://session/assets/crypto-v1.wasm', 'session')).toBe('assets/crypto-v1.wasm')
    for (const url of ['messenger://index/index.html', 'messenger://session/index.html', 'messenger://session/assets/..%2fkey.txt', 'messenger://session/assets/../../../.env']) {
      expect(rendererAssetPath(url, 'session')).toBeUndefined()
    }
  })

  it('limits the isolated session network to the selected homeserver client API', () => {
    const server = 'http://127.0.0.1:8008'
    expect(isSessionRequest(`${server}/_matrix/client/v3/sync`, server)).toBe(true)
    expect(isSessionRequest(`${server}/_matrix/client/v3/sync`, null)).toBe(false)
    expect(isSessionRequest(`${server}/_synapse/admin/v2/users`, server)).toBe(false)
    expect(isSessionRequest('https://matrix.example/_matrix/client/v3/login', server)).toBe(false)
    expect(isSessionRequest('http://127.0.0.1:8009/_matrix/client/v3/login', server)).toBe(false)
  })

  it('permits only encrypted room timeline sends on the session network', () => {
    const server = 'http://127.0.0.1:8008'
    const send = server + '/_matrix/client/v3/rooms/%21room%3Alocalhost/send/'
    expect(isSessionRequest(send + 'm.room.encrypted/txn', server)).toBe(true)
    expect(isSessionRequest(send + 'm.room.message/txn', server)).toBe(false)
    expect(isSessionRequest(send + interactionEventType + '/txn', server)).toBe(false)
    expect(isSessionRequest(send + 'm.key.verification.request/txn', server)).toBe(false)
    expect(isSessionRequest(send + '%E0/txn', server)).toBe(false)
  })

  it('accepts only validated social commands and the exact homeserver endpoint', () => {
    const server = 'http://127.0.0.1:8008'
    expect(isSessionRequest(server + socialPath, server, 'POST')).toBe(true)
    expect(isSessionRequest(server + socialPath, server, 'OPTIONS')).toBe(true)
    expect(isSessionRequest(server + socialPath, server)).toBe(false)
    expect(isSessionRequest(server + socialPath + '?user=alice', server, 'POST')).toBe(false)
    expect(isSessionRequest(server + socialPath + '/admin', server, 'POST')).toBe(false)
    expect(isSessionRequest('https://example.org' + socialPath, server, 'POST')).toBe(false)
    expect(socialCommandSchema.safeParse({ action: 'presence', mode: 'invisible', version: 3 }).success).toBe(true)
    for (const command of [
      { action: 'sync' }, { action: 'presence', mode: 'available', version: -1 },
      { action: 'request', code: '@bob:localhost' }, { action: 'view', userId: '@bob:localhost' },
      { action: 'profile', displayName: 'a'.repeat(61), statusText: 'hello', avatar: 'blue' }
    ]) expect(socialCommandSchema.safeParse(command).success).toBe(false)
  })

  it('rejects plaintext fields inside an encrypted timeline envelope', () => {
    const content = { algorithm: roomAlgorithm, ciphertext: 'YQ', session_id: 'Yg' }
    expect(isEncryptedRoomPayload(JSON.stringify(content))).toBe(true)
    expect(isEncryptedRoomPayload(JSON.stringify({ ...content, body: 'test' }))).toBe(false)
    expect(isEncryptedRoomPayload(JSON.stringify({ ...content, 'm.relates_to': { body: 'test' } }))).toBe(false)
    expect(isEncryptedRoomPayload(JSON.stringify({ ...content, algorithm: 'other' }))).toBe(false)
  })

  it('validates messaging commands at the renderer boundary', () => {
    const request = { action: 'send', roomId: '!test:localhost', peer: '@bob:localhost', body: 'test' }
    expect(messagingCommandSchema.safeParse(request).success).toBe(true)
    for (const override of [
      { roomId: '#alias:localhost' }, { body: ' '.repeat(40) }, { body: 'x'.repeat(4001) },
      { type: 'm.room.encrypted' }, { edit: '$id', replyTo: '$id' }, { acknowledgedDevices: 'true' }
    ]) {
      expect(messagingCommandSchema.safeParse({ ...request, ...override }).success).toBe(false)
    }
  })

  it('accepts only fixed interaction fields and desktop preferences', () => {
    const event = { version: 1, kind: 'wink', nonce: 'a8cadee9-03f3-43b0-aa5d-60de654440db', sentAt: 80_000 }
    expect(interactionContentSchema.safeParse(event).success).toBe(true)
    for (const extra of [{ version: 2 }, { kind: 'script' }, { source: 'https://example.org' }, { sentAt: -1 }]) {
      expect(interactionContentSchema.safeParse({ ...event, ...extra }).success).toBe(false)
    }
    expect(desktopCommandSchema.safeParse({ action: 'preferences', changes: { reducedMotion: true } }).success).toBe(true)
    expect(desktopCommandSchema.safeParse({ action: 'preferences', changes: { background: 'file:///image.png' } }).success).toBe(false)
    expect(desktopCommandSchema.safeParse({ action: 'startup', enabled: true, executable: '/bin/test' }).success).toBe(false)
  })

  it('enforces a durable interaction cooldown and rejects old or implausibly future events', () => {
    const records = new Map<string, string>()
    const storage = { getItem: (key: string) => records.get(key) ?? null, setItem: (key: string, value: string) => { records.set(key, value) } }
    const now = 80_000
    expect(reserveInteraction(storage, 'send', now)).toBe(true)
    expect(reserveInteraction({ ...storage }, 'send', now + interactionCooldown - 1)).toBe(false)
    expect(reserveInteraction(storage, 'receive', now)).toBe(true)
    expect(reserveInteraction(storage, 'receive', now + 1)).toBe(false)
    expect(reserveInteraction(storage, 'send', now + interactionCooldown)).toBe(true)
    expect(reserveInteraction({ ...storage, setItem: () => { throw new Error('No storage') } }, 'receive', now + interactionCooldown)).toBe(false)
    expect(isFreshAttention(now, now)).toBe(true)
    expect(isFreshAttention(now - 15_001, now)).toBe(false)
    expect(isFreshAttention(now + 5001, now)).toBe(false)
  })

  it('allows persistent credentials only with a supported secure storage backend', () => {
    expect(isProtectedStorageBackend(true, 'linux', 'gnome_libsecret')).toBe(true)
    expect(isProtectedStorageBackend(true, 'linux', 'kwallet6')).toBe(true)
    expect(isProtectedStorageBackend(true, 'linux', 'basic_text')).toBe(false)
    expect(isProtectedStorageBackend(true, 'linux', 'unknown')).toBe(false)
    expect(isProtectedStorageBackend(false, 'darwin')).toBe(false)
  })
})
