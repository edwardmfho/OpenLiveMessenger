import type { Capabilities, Connection, Credentials, SessionReply, Status } from '../shared/protocol'

import type { Attention, DesktopCommand, DesktopSettings, WindowScope } from '../shared/experience'
import type { IncomingAttention, MessagingCommand, MessagingResult } from '../shared/messaging'
import type { SocialCommand, SocialResult, SocialState } from '../shared/social'
import type { RecoveryCommand, RecoveryResult } from '../shared/recovery'

declare global {
  interface Window {
    messenger: {
      scope(): Promise<WindowScope>
      settings(): Promise<DesktopSettings>
      desktop(command: DesktopCommand): Promise<DesktopSettings>
      openChat(roomId: string): Promise<boolean>
      onSettings(callback: (value: DesktopSettings) => void): () => void
      onAttention(callback: (value: Attention) => void): () => void
      messaging(request: MessagingCommand): Promise<MessagingResult>
      recovery(request: RecoveryCommand): Promise<RecoveryResult>
      social(request: SocialCommand): Promise<SocialResult>
      onSocialState(callback: (state: SocialState) => void): () => void
      status(): Promise<Status>
      capabilities(): Promise<Capabilities>
      login(credentials: Credentials): Promise<Status>
      register(credentials: Credentials): Promise<Status>
      logout(): Promise<Status>
      onStatus(callback: (status: Status) => void): () => void
    }
    sessionBridge: {
      onCommand(callback: (raw: unknown) => void): void
      respond(id: string, reply: SessionReply): void
      attention(event: IncomingAttention): void
      storageFailure(): void
      socialState(value: SocialState): void
      connection(value: Connection): void
    }
  }
}
