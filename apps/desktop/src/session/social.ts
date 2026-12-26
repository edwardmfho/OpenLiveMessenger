import { socialPath, socialResultSchema, type SocialCommand, type SocialResult, type SocialState } from '../shared/social'

const unavailable = { kind: 'error', reason: 'unavailable' } as const
const maximumResponseBytes = 256 * 1024

export class Social {
  private state: SocialState = unavailable
  private blocked = new Set<string>()
  private knowsBlockPolicy = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private refreshing: Promise<void> | undefined
  private stopped = false
  private readonly abort = new AbortController()

  constructor(
    private readonly homeserver: string,
    private readonly accessToken: string,
    private readonly publish: (state: SocialState) => void
  ) {}

  isContact(userId: string): boolean {
    return this.state.kind === 'view' && this.state.view.contacts.some(contact => contact.userId === userId)
  }

  isBlocked(userId: string): boolean {
    return this.blocked.has(userId)
  }

  blockPolicyReady(): boolean {
    return this.knowsBlockPolicy
  }

  start(): void {
    this.refresh()
  }

  private update(state: SocialState): void {
    if (this.stopped) return
    if (state.kind === 'view') this.blocked = new Set(state.view.blocked)
    if (state.kind === 'view' || state.reason === 'unsupported') this.knowsBlockPolicy = true
    this.state = state
    this.publish(state)
  }

  private refresh(): void {
    this.refreshing = this.send({ action: 'sync' }).then(result => {
      this.update(result.kind === 'ok' ? unavailable : result)
    }).finally(() => {
      this.refreshing = undefined
      if (!this.stopped) {
        this.timer = setTimeout(() => this.refresh(), this.state.kind === 'view' ? 4000 : 8000)
      }
    })
  }

  private async send(input: SocialCommand | { action: 'sync' | 'leave' }, leaving = false): Promise<SocialResult> {
    const timeout = AbortSignal.timeout(leaving ? 1500 : 4000)
    try {
      const response = await fetch(this.homeserver + socialPath, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.accessToken, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        signal: leaving ? timeout : AbortSignal.any([timeout, this.abort.signal])
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        return response.status === 404 ? { kind: 'error', reason: 'unsupported' } : unavailable
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let total = 0
      let content = ''
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.length
          if (total > maximumResponseBytes) {
            await reader.cancel()
            return unavailable
          }
          content += decoder.decode(value, { stream: true })
        }
        return socialResultSchema.parse(JSON.parse(content + decoder.decode()))
      } finally {
        reader.releaseLock()
      }
    } catch {
      return unavailable
    }
  }

  async handle(input: SocialCommand): Promise<SocialResult> {
    if (this.stopped) return unavailable
    if (input.action === 'view') return this.state
    // Order reads and writes so an older snapshot cannot replace a newer privacy setting.
    clearTimeout(this.timer)
    await this.refreshing
    clearTimeout(this.timer)
    if (this.stopped) return unavailable
    const result = await this.send(input)
    if (result.kind === 'view') this.update(result)
    if (result.kind === 'error' && (result.reason === 'unavailable' || result.reason === 'unsupported')) this.update(result)
    if (!this.stopped) this.timer = setTimeout(() => this.refresh(), result.kind === 'error' && result.reason === 'conflict' ? 0 : 4000)
    return result
  }

  async stop(graceful: boolean): Promise<void> {
    this.stopped = true
    clearTimeout(this.timer)
    if (graceful) {
      await this.refreshing
      await this.send({ action: 'leave' }, true)
    }
    this.abort.abort()
  }
}
