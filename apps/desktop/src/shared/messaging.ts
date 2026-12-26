import { z } from 'zod'
import { interactionKindSchema } from './experience'

export const opaqueId = z.string().min(1).max(255).regex(/^[^\s\u0000-\u001f\u007f]+$/u)
export const userIdSchema = opaqueId.refine(value => /^@[^:]+:(?:[a-z\d.-]+|\[[\da-f:.]+\])(?::\d+)?$/iu.test(value))
export const roomIdSchema = opaqueId.refine(value => value.startsWith('!'))
const eventId = opaqueId.refine(value => value.startsWith('$'))
const timelineId = opaqueId.refine(value => value.startsWith('$') || value.startsWith('~'))
const body = z.string().trim().min(1).max(4000)
const deviceSetId = z.string().regex(/^[A-Za-z0-9+/]{43}=?$/u)
export const groupRoomType = 'com.openlivemessenger.group'
export const maxGroupMembers = 12
export const groupNameSchema = z.string().trim().min(1).max(60).regex(/^[^\p{Cc}\p{Cf}]+$/u)
export const maxAttachmentBytes = 5 * 1024 * 1024
export const attachmentName = z.string().min(1).max(120)
  .regex(/^[a-z\d][a-z\d _.-]*\.(?:png|jpg|jpeg|pdf|txt)$/iu)
  .refine(name => !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(name))
export const attachmentBytes = z.custom<Uint8Array<ArrayBuffer>>(value =>
  value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= maxAttachmentBytes)
const attachmentSchema = z.strictObject({ name: attachmentName, size: z.number().int().min(1).max(maxAttachmentBytes) })

export const messagingCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('view'), roomId: roomIdSchema.optional() }),
  z.strictObject({ action: z.literal('create'), peer: userIdSchema }),
  z.strictObject({ action: z.literal('create-group'), name: groupNameSchema, members: z.array(userIdSchema).min(2).max(maxGroupMembers - 1)
    .refine(ids => new Set(ids).size === ids.length) }),
  z.strictObject({ action: z.literal(['join', 'decline', 'history', 'leave']), roomId: roomIdSchema }),
  z.strictObject({ action: z.literal('search'), roomId: roomIdSchema, query: z.string().trim().min(1).max(120) }),
  z.strictObject({ action: z.literal('search-rooms'), query: z.string().trim().min(1).max(120) }),
  z.strictObject({ action: z.literal('attach'), roomId: roomIdSchema, name: attachmentName, bytes: attachmentBytes, acknowledgedDevices: deviceSetId.optional() }),
  z.strictObject({ action: z.literal(['save-attachment', 'delete-message']), roomId: roomIdSchema, eventId }),
  z.strictObject({ action: z.literal('report'), roomId: roomIdSchema, eventId, reason: z.string().trim().min(1).max(400),
    excerpt: z.string().min(1).max(500).optional() }),
  z.strictObject({ action: z.literal('block-sender'), roomId: roomIdSchema, userId: userIdSchema }),
  z.strictObject({
    action: z.literal('send'), roomId: roomIdSchema, peer: userIdSchema.optional(), body, acknowledgedDevices: deviceSetId.optional(),
    replyTo: eventId.optional(), edit: eventId.optional()
  }).refine(input => !(input.replyTo && input.edit)),
  z.strictObject({ action: z.literal('retry'), roomId: roomIdSchema, peer: userIdSchema.optional(), eventId: timelineId, acknowledgedDevices: deviceSetId.optional() }),
  z.strictObject({ action: z.literal('interaction'), roomId: roomIdSchema, peer: userIdSchema, kind: interactionKindSchema }),
  z.strictObject({ action: z.literal('read'), roomId: roomIdSchema, peer: userIdSchema.optional(), eventId }),
  z.strictObject({ action: z.literal('verify'), roomId: roomIdSchema, userId: userIdSchema, deviceId: opaqueId }),
  z.strictObject({
    action: z.literal('verification'), id: opaqueId,
    response: z.enum(['accept', 'match', 'mismatch', 'cancel'])
  })
])
export type MessagingCommand = z.infer<typeof messagingCommandSchema>

const roomState = { id: roomIdSchema, state: z.enum(['invited', 'waiting', 'joined']) }
const roomSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('direct'), ...roomState, peer: userIdSchema }),
  z.strictObject({ kind: z.literal('group'), ...roomState, name: groupNameSchema, members: z.array(userIdSchema).max(maxGroupMembers), inviter: userIdSchema.optional() })
])
export type RoomView = z.infer<typeof roomSchema>
export function roomParticipants(room: RoomView): string[] {
  return room.kind === 'direct' ? [room.peer] : room.members
}
const deviceSchema = z.strictObject({
  userId: userIdSchema, id: opaqueId, verified: z.boolean()
})
const messageSchema = z.strictObject({
  id: timelineId, sender: userIdSchema, time: z.number().int().nonnegative(),
  body: body.optional(), attachment: attachmentSchema.optional(), replyTo: eventId.optional(), edited: z.boolean(),
  state: z.enum(['sent', 'sending', 'failed', 'encrypted']), read: z.boolean(), unverified: z.boolean()
})
export const verificationSchema = z.strictObject({
  id: opaqueId, userId: userIdSchema, deviceId: opaqueId,
  stage: z.enum(['incoming', 'waiting', 'compare', 'confirmed', 'done', 'cancelled']),
  emoji: z.array(z.tuple([z.string().max(16), z.string().max(64)])).length(7).optional(),
  decimal: z.tuple([z.number().int(), z.number().int(), z.number().int()]).optional()
})

const viewSchema = z.strictObject({
  rooms: z.array(roomSchema).max(200),
  selected: z.strictObject({
    room: roomSchema,
    messages: z.array(messageSchema).max(200),
    devices: z.array(deviceSchema).max(64),
    trust: z.enum(['verified', 'unverified', 'changed', 'unknown']),
    deviceSetId: deviceSetId.optional(),
    moreHistory: z.boolean(),
    contact: z.boolean(),
    blocked: z.boolean()
  }).optional(),
  verifications: z.array(verificationSchema).max(16)
})
export type MessagingView = z.infer<typeof viewSchema>
export type Conversation = NonNullable<MessagingView['selected']>
export type Message = Conversation['messages'][number]

export const messagingResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('view'), view: viewSchema }),
  z.strictObject({ kind: z.literal('ok'), roomId: roomIdSchema.optional() }),
  z.strictObject({ kind: z.literal('search'), matches: z.array(messageSchema).max(50) }),
  z.strictObject({ kind: z.literal('search-rooms'), matches: z.array(z.strictObject({
    room: roomSchema, count: z.number().int().min(1).max(50)
  })).max(40) }),
  z.strictObject({ kind: z.literal('file'), name: attachmentName, bytes: attachmentBytes }),
  z.strictObject({
    kind: z.literal('error'),
    reason: z.enum(['unavailable', 'room', 'identity', 'unverified', 'devices', 'event', 'request', 'cooldown', 'contact', 'blocked', 'file'])
  })
])
export type MessagingResult = z.infer<typeof messagingResultSchema>

export const incomingAttentionSchema = z.strictObject({
  roomId: roomIdSchema, peer: userIdSchema, eventId, time: z.number().int().positive(),
  kind: z.union([z.literal('message'), interactionKindSchema])
})
export type IncomingAttention = z.infer<typeof incomingAttentionSchema>
