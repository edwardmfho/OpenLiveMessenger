import { z } from 'zod'

export const socialPath = '/_synapse/client/openlivemessenger/v1/social'
export const socialModes = ['available', 'busy', 'away', 'invisible'] as const
export const avatarColours = ['blue', 'teal', 'violet', 'amber', 'rose'] as const
const mode = z.enum(socialModes)
const avatar = z.enum(avatarColours)
const id = z.string().regex(/^[0-9a-f]{32}$/)
const code = z.string().regex(/^[A-Za-z0-9_-]{24}$/)
const userId = z.string().max(255).regex(/^@[^\s:]+:[^\s]+$/)
const version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1)

function profileText(max: number) {
  return z.string().max(max).refine(value => !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff\u202a-\u202e\u2066-\u2069]/u.test(value))
}

const profile = z.strictObject({ displayName: profileText(60), statusText: profileText(140), avatar })
const person = z.strictObject({ id, userId })
const preferences = z.strictObject({ group: profileText(40), favourite: z.boolean() })
const contact = person.extend({
  ...profile.shape, ...preferences.shape,
  presence: z.enum(['available', 'busy', 'away', 'offline']),
  onlineId: id.nullable()
}).refine(value => (value.onlineId === null) === (value.presence === 'offline') &&
  (value.presence !== 'offline' || value.statusText === ''))

export const socialCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal(['view', 'create-code']) }),
  z.strictObject({ action: z.literal(['request', 'revoke-code']), code }),
  z.strictObject({ action: z.literal(['accept', 'decline', 'remove']), id }),
  z.strictObject({ action: z.literal('profile'), ...profile.shape }),
  z.strictObject({ action: z.literal('presence'), mode, version }),
  z.strictObject({ action: z.literal('favourite'), id, favourite: preferences.shape.favourite }),
  z.strictObject({ action: z.literal('group'), id, group: preferences.shape.group }),
  z.strictObject({ action: z.literal(['block', 'unblock']), userId })
])
export type SocialCommand = z.infer<typeof socialCommandSchema>

export const socialViewSchema = z.strictObject({
  profile: profile.extend({ mode, modeVersion: version }),
  code: code.nullable(),
  contacts: z.array(contact).max(100),
  incoming: z.array(person).max(20),
  blocked: z.array(userId).max(200)
})
export type SocialView = z.infer<typeof socialViewSchema>
export type SocialContact = SocialView['contacts'][number]

export const socialResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('view'), view: socialViewSchema }),
  z.strictObject({ kind: z.literal('ok') }),
  z.strictObject({ kind: z.literal('error'), reason: z.enum(['unavailable', 'unsupported', 'request', 'rate', 'limit', 'conflict']) })
])
export type SocialResult = z.infer<typeof socialResultSchema>
export type SocialState = Extract<SocialResult, { kind: 'view' | 'error' }>
