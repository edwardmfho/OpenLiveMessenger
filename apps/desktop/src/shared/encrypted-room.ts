import { z } from 'zod'

export const roomAlgorithm = 'm.megolm.v1.aes-sha2'

const base64 = z.string().min(1).regex(/^[A-Za-z0-9+/]+={0,2}$/u)
const eventReference = z.string().min(2).max(255).regex(/^\$[^\s\u0000-\u001f\u007f]+$/u)
const encryptedPayload = z.strictObject({
  algorithm: z.literal(roomAlgorithm),
  ciphertext: base64.max(100_000),
  session_id: base64.max(128),
  sender_key: base64.max(128).optional(),
  device_id: z.string().min(1).max(255).optional(),
  'm.relates_to': z.union([
    z.strictObject({ 'm.in_reply_to': z.strictObject({ event_id: eventReference }) }),
    z.strictObject({ rel_type: z.literal('m.replace'), event_id: eventReference })
  ]).optional()
})

export function isEncryptedRoomPayload(body: string): boolean {
  try {
    return encryptedPayload.safeParse(JSON.parse(body)).success
  } catch {
    return false
  }
}

export function timelineSend(pathname: string): { roomId: string; type: string } | undefined {
  const match = /^\/_matrix\/client\/[^/]+\/rooms\/([^/]+)\/send\/([^/]+)(?:\/|$)/u.exec(pathname)
  if (!match?.[1] || !match[2]) return undefined
  return { roomId: decodeURIComponent(match[1]), type: decodeURIComponent(match[2]) }
}
