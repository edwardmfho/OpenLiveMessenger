import { z } from 'zod'
import { messagingCommandSchema, messagingResultSchema } from './messaging'
import { socialCommandSchema, socialResultSchema } from './social'
import { recoveryCommandSchema, recoveryResultSchema } from './recovery'

export const localHomeserver = 'http://127.0.0.1:8008'

export const accountSchema = z.strictObject({
  userId: z.string().min(4).max(255),
  deviceId: z.string().min(1).max(255),
  homeserver: z.url().max(300)
})

export const connectionSchema = z.enum(['syncing', 'online', 'reconnecting', 'offline'])
export type Connection = z.infer<typeof connectionSchema>
export const capabilitiesSchema = z.strictObject({ localAccounts: z.boolean() })
export type Capabilities = z.infer<typeof capabilitiesSchema>

export const statusSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('signed-out'), notice: z.string().max(300).optional() }),
  z.object({ kind: z.literal('connecting') }),
  z.object({ kind: z.literal('signed-in'), account: accountSchema, connection: connectionSchema }),
  z.object({ kind: z.literal('error'), message: z.string().max(300), clearSavedSession: z.boolean().optional() })
])
export type Status = z.infer<typeof statusSchema>

export const credentialsSchema = z.object({
  homeserver: z.url().max(300),
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(1024)
}).strict()
export type Credentials = z.infer<typeof credentialsSchema>

const storageKey = z.array(z.number().int().min(0).max(255)).length(32)
const accessToken = z.string().min(1).max(4096)

export const savedSessionSchema = z.strictObject({ account: accountSchema, accessToken, storageKey, storeVersion: z.literal(1).optional(), deviceFingerprint: z.string().min(1).max(128).optional() })
export type SavedSession = z.infer<typeof savedSessionSchema>

const sessionCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal(['login', 'register']), credentials: credentialsSchema, storageKey, development: z.boolean() }),
  savedSessionSchema.extend({ type: z.literal('restore'), development: z.boolean() }),
  z.strictObject({ type: z.literal('logout') }),
  z.strictObject({ type: z.literal('messaging'), input: messagingCommandSchema }),
  z.strictObject({ type: z.literal('recovery'), input: recoveryCommandSchema }),
  z.strictObject({ type: z.literal('social'), input: socialCommandSchema })
])
export type SessionCommand = z.infer<typeof sessionCommandSchema>

const sessionReplySchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('authenticated'), account: accountSchema, accessToken, deviceFingerprint: z.string().min(1).max(128) }),
  z.strictObject({ type: z.literal('restored'), deviceFingerprint: z.string().min(1).max(128) }),
  z.strictObject({ type: z.literal('logout'), revoked: z.boolean() }),
  z.strictObject({ type: z.literal('messaging'), result: messagingResultSchema }),
  z.strictObject({ type: z.literal('recovery'), result: recoveryResultSchema }),
  z.strictObject({ type: z.literal('social'), result: socialResultSchema }),
  z.strictObject({ type: z.literal('failure'), reason: z.enum(['login', 'register', 'active-session', 'restricted-registration', 'storage']) })
])
export type SessionReply = z.infer<typeof sessionReplySchema>

export const commandEnvelopeSchema = z.strictObject({ id: z.uuid(), command: sessionCommandSchema })
export const replyEnvelopeSchema = z.strictObject({ id: z.uuid(), reply: sessionReplySchema })

export function validateHomeserver(value: string, development = false): string {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Enter a homeserver origin without a path or credentials')
  if (url.protocol !== 'https:' && !(development && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('HTTPS is required outside local development')
  }
  return url.origin
}
