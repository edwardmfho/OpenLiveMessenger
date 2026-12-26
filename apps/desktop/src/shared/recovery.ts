import { z } from 'zod'
import { opaqueId, verificationSchema } from './messaging'

const password = z.string().min(1).max(1024)
const recoveryKey = z.string().trim().min(40).max(128).regex(/^[1-9A-HJ-NP-Za-km-z ]+$/u)

export const recoveryCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal(['view', 'prepare', 'prepare-reset', 'cancel', 'restore-verified']) }),
  z.strictObject({ action: z.literal('confirm'), password, savedKey: z.literal(true) }),
  z.strictObject({ action: z.literal('recover'), key: recoveryKey }),
  z.strictObject({ action: z.literal('rename'), deviceId: opaqueId, name: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u) }),
  z.strictObject({ action: z.literal('revoke'), deviceId: opaqueId, password }),
  z.strictObject({ action: z.literal('verify'), deviceId: opaqueId }),
  z.strictObject({ action: z.literal('verification'), id: opaqueId, response: z.enum(['accept', 'match', 'mismatch', 'cancel']) })
])
export type RecoveryCommand = z.infer<typeof recoveryCommandSchema>

export const recoveryResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('view'), devices: z.array(z.strictObject({
    id: opaqueId, name: z.string().max(80), current: z.boolean(), verified: z.boolean()
  })).max(64), backup: z.enum(['off', 'locked', 'ready', 'incomplete']),
  verifications: z.array(verificationSchema).max(16) }),
  z.strictObject({ kind: z.literal('key'), key: recoveryKey }),
  z.strictObject({ kind: z.literal('restored'), imported: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal('ok') }),
  z.strictObject({ kind: z.literal('error'), reason: z.enum(['unavailable', 'existing', 'missing', 'key', 'auth', 'device', 'expired']) })
])
export type RecoveryResult = z.infer<typeof recoveryResultSchema>
