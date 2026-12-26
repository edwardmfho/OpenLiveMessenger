import { z } from 'zod'

export const interactionKindSchema = z.enum(['nudge', 'wink'])
export type InteractionKind = z.infer<typeof interactionKindSchema>
export const interactionEventType = 'com.openlivemessenger.interaction'
export const interactionCooldown = 30_000
export const attentionMaxAge = 15_000

export const interactionContentSchema = z.strictObject({
  version: z.literal(1), kind: interactionKindSchema, nonce: z.uuid(), sentAt: z.number().int().positive()
})

export type InteractionContent = z.infer<typeof interactionContentSchema>

export function isFreshAttention(time: number, now: number): boolean {
  return Number.isSafeInteger(time) && time >= now - attentionMaxAge && time <= now + 5000
}

/** A durable profile-wide cooldown shared by both interaction types and all rooms. */
export function reserveInteraction(storage: Pick<Storage, 'getItem' | 'setItem'>, direction: 'send' | 'receive', now: number): boolean {
  const key = 'classic-interaction-' + direction
  try {
    const previous = storage.getItem(key)
    if (previous !== null) {
      const time = Number(previous)
      if (!Number.isSafeInteger(time) || time <= 0 || now - time < interactionCooldown) return false
    }
    storage.setItem(key, String(now))
    return true
  } catch {
    return false
  }
}

export const preferencesSchema = z.strictObject({
  background: z.enum(['plain', 'graph', 'wash', 'harbour']),
  font: z.enum(['system', 'serif', 'mono']),
  notifications: z.boolean(),
  sounds: z.boolean(),
  interactions: z.boolean(),
  reducedMotion: z.boolean(),
  keepInTray: z.boolean()
})
export type Preferences = z.infer<typeof preferencesSchema>

export const defaultPreferences: Preferences = {
  background: 'plain', font: 'system', notifications: false, sounds: false,
  interactions: false, reducedMotion: false, keepInTray: false
}

export type DesktopSettings = {
  preferences: Preferences
  trayAvailable: boolean
  startup: 'enabled' | 'disabled' | 'unsupported' | 'requires-approval'
}

export const desktopCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preferences'), changes: preferencesSchema.partial() }),
  z.strictObject({ action: z.literal('startup'), enabled: z.boolean() }),
  z.strictObject({ action: z.literal(['contacts', 'quit']) })
])
export type DesktopCommand = z.infer<typeof desktopCommandSchema>

export type WindowScope = { kind: 'contacts' } | { kind: 'chat'; roomId: string }
export type Attention = { kind: 'message' | InteractionKind; visual: boolean; sound: boolean }
