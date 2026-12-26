import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from 'matrix-js-sdk'
import { downloadAttachment, supportedAttachment, uploadAttachment } from '../src/session/attachments'
import { maxAttachmentBytes, messagingCommandSchema } from '../src/shared/messaging'
import { isSessionRequest } from '../src/main/security'

afterEach(() => vi.unstubAllGlobals())

describe('encrypted attachment boundary', () => {
  it('rejects executable, ambiguous and oversized input before sending', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(supportedAttachment('a.png', png)).toBe(true)
    expect(supportedAttachment('a.png', new TextEncoder().encode('<script>alert(1)</script>'))).toBe(false)
    expect(supportedAttachment('a.txt', png)).toBe(false)
    expect(supportedAttachment('a.svg', new TextEncoder().encode('<svg/>'))).toBe(false)
    expect(supportedAttachment('NUL.txt', new TextEncoder().encode('text'))).toBe(false)
    const command = { action: 'attach', roomId: '!room:local', name: 'text.txt', bytes: png }
    expect(messagingCommandSchema.safeParse(command).success).toBe(true)
    for (const input of [
      { ...command, name: '../text.txt' },
      { ...command, bytes: new Uint8Array(maxAttachmentBytes + 1) },
      { ...command, bytes: Array.from(png) },
      { ...command, url: 'https://elsewhere.test/file' }
    ]) expect(messagingCommandSchema.safeParse(input).success).toBe(false)
  })

  it('limits media networking to bounded, same-homeserver upload and authenticated download routes', () => {
    const server = 'https://matrix.test'
    const upload = '/_matrix/media/v3/upload'
    const download = '/_matrix/client/v1/media/download/matrix.test/media?allow_remote=false&allow_redirect=false'
    expect(isSessionRequest(server + upload, server, 'POST')).toBe(true)
    expect(isSessionRequest(server + upload + '?filename=plain.txt', server, 'POST')).toBe(false)
    expect(isSessionRequest(server + download, server, 'GET')).toBe(true)
    expect(isSessionRequest(server + download, server, 'POST')).toBe(false)
    expect(isSessionRequest(server + download.replace('remote=false', 'remote=true'), server)).toBe(false)
    expect(isSessionRequest('https://elsewhere.test' + download, server)).toBe(false)
    expect(isSessionRequest(server + '/_matrix/media/v3/download/matrix.test/media', server)).toBe(false)
  })

  it('round-trips Matrix ciphertext with Rust crypto and rejects corrupted, extended or clear downloads', async () => {
    const client = createClient({ baseUrl: 'https://matrix.test', accessToken: 'test' })
    const plaintext = new TextEncoder().encode('Encrypted attachment test data.')
    let uploaded = new Uint8Array()
    const mock = vi.fn(async (_url: string, request: RequestInit) => {
      if (request.method === 'POST') {
        uploaded = new Uint8Array(request.body as ArrayBuffer).slice()
        return Response.json({ content_uri: 'mxc://matrix.test/sample' })
      }
      return new Response(uploaded)
    })
    vi.stubGlobal('fetch', mock)
    const message = await uploadAttachment(client, 'example.txt', plaintext)
    expect(uploaded).not.toEqual(plaintext)
    expect(uploaded.length).toBe(plaintext.length)
    await expect(downloadAttachment(client, message)).resolves.toEqual({ bytes: plaintext, name: 'example.txt' })
    uploaded[0] = uploaded[0]! ^ 1
    await expect(downloadAttachment(client, message)).rejects.toThrow()
    uploaded = new Uint8Array(uploaded.length + 1)
    await expect(downloadAttachment(client, message)).rejects.toThrow()
    const requests = mock.mock.calls.length
    await expect(downloadAttachment(client, { ...message, url: 'https://elsewhere.test/plain' })).rejects.toThrow()
    expect(mock).toHaveBeenCalledTimes(requests)
  })
})
