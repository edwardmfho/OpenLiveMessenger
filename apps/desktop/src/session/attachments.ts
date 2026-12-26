import { Attachment, EncryptedAttachment } from '@matrix-org/matrix-sdk-crypto-wasm'
import type { FileContent } from 'matrix-js-sdk/lib/@types/media.js'
import { MsgType, type MatrixClient } from 'matrix-js-sdk'
import { z } from 'zod'
import { attachmentName, maxAttachmentBytes } from '../shared/messaging'

const mxc = z.string().max(512).regex(/^mxc:\/\/(?:[a-z\d.-]+|\[[\da-f:.]+\])(?::\d{1,5})?\/[a-z\d_-]+$/iu)
const mediaEncryptionInfo = z.object({
  v: z.literal('v2'),
  key: z.object({ alg: z.literal('A256CTR'), kty: z.literal('oct'), k: z.string().regex(/^[a-z\d_-]{43}$/iu),
    ext: z.literal(true), key_ops: z.array(z.enum(['encrypt', 'decrypt'])).length(2) }),
  iv: z.string().regex(/^[a-z\d+/]{22}$/iu),
  hashes: z.object({ sha256: z.string().regex(/^[a-z\d+/]{43}$/iu) })
})
const encryptedFile = mediaEncryptionInfo.extend({ url: mxc })
const fileMessage = z.object({
  msgtype: z.literal(MsgType.File), body: attachmentName, url: z.undefined().optional(),
  file: encryptedFile,
  info: z.object({ size: z.number().int().min(1).max(maxAttachmentBytes), mimetype: z.literal('application/octet-stream').optional() })
})

export function attachmentDetails(content: unknown) {
  const parsed = fileMessage.safeParse(content)
  return parsed.success ? { name: parsed.data.body, size: parsed.data.info.size } : undefined
}

export function supportedAttachment(name: string, bytes: Uint8Array): boolean {
  if (!attachmentName.safeParse(name).success || bytes.length === 0 || bytes.length > maxAttachmentBytes) return false
  const begins = (signature: number[]): boolean => signature.every((value, index) => bytes[index] === value)
  switch (name.split('.').at(-1)?.toLowerCase()) {
    case 'png': return begins([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    case 'jpg':
    case 'jpeg': return begins([0xff, 0xd8, 0xff])
    case 'pdf': return begins([0x25, 0x50, 0x44, 0x46, 0x2d])
    case 'txt': {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)
      } catch { return false }
    }
    default: return false
  }
}

function mediaRequest(client: MatrixClient, path: string, bytes?: ArrayBuffer): Promise<Response> {
  return fetch(client.getHomeserverUrl() + path, {
    method: bytes ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + client.getAccessToken(),
      ...(bytes ? { 'Content-Type': 'application/octet-stream' } : {}) },
    body: bytes, redirect: 'error', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(18000)
  })
}

export async function uploadAttachment(client: MatrixClient, name: string, bytes: Uint8Array): Promise<FileContent> {
  const encrypted = Attachment.encrypt(bytes)
  try {
    const info = mediaEncryptionInfo.parse(JSON.parse(encrypted.mediaEncryptionInfo ?? 'null'))
    const response = await mediaRequest(client, '/_matrix/media/v3/upload', new Uint8Array(encrypted.encryptedData).buffer)
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('Encrypted upload failed')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let json = ''
    let length = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.length
        if (length > 2048) {
          await reader.cancel()
          throw new Error('Invalid encrypted upload response')
        }
        json += decoder.decode(value, { stream: true })
      }
    } finally {
      reader.releaseLock()
    }
    const reply = z.object({ content_uri: mxc }).parse(JSON.parse(json + decoder.decode()))
    return { msgtype: MsgType.File, body: name, file: { ...info, url: reply.content_uri },
      info: { size: bytes.byteLength, mimetype: 'application/octet-stream' } }
  } finally {
    encrypted.free()
  }
}

export async function downloadAttachment(client: MatrixClient, content: unknown): Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> }> {
  const { body: name, info, file: { url, ...encryption } } = fileMessage.parse(content)
  const [server, media] = url.slice(6).split('/')
  const response = await mediaRequest(client, '/_matrix/client/v1/media/download/' +
    encodeURIComponent(server!) + '/' + encodeURIComponent(media!) + '?allow_remote=false&allow_redirect=false')
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Encrypted download failed')
  }
  const ciphertext = new Uint8Array(info.size)
  const reader = response.body.getReader()
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > ciphertext.length) {
        await reader.cancel()
        throw new Error('Attachment exceeds the declared size')
      }
      ciphertext.set(value, offset)
      offset += value.length
    }
  } finally {
    reader.releaseLock()
  }
  if (offset !== ciphertext.length) throw new Error('Attachment size mismatch')
  const encrypted = new EncryptedAttachment(ciphertext, JSON.stringify(encryption))
  try {
    const bytes = new Uint8Array(Attachment.decrypt(encrypted))
    if (!supportedAttachment(name, bytes)) throw new Error('Attachment format is unsupported')
    return { name, bytes }
  } finally {
    encrypted.free()
  }
}
