import * as sdk from 'matrix-js-sdk'
import { AllDevicesIsolationMode, CryptoEvent, VerificationPhase, VerificationRequestEvent,
  VerifierEvent, type CryptoApi, type VerificationRequest, type Verifier } from 'matrix-js-sdk/lib/crypto-api/index.js'
import { isEncryptedRoomPayload, roomAlgorithm, timelineSend } from '../shared/encrypted-room'
import { interactionContentSchema, interactionEventType, isFreshAttention, reserveInteraction, type InteractionContent } from '../shared/experience'
import {
  groupNameSchema, groupRoomType, incomingAttentionSchema, maxGroupMembers, roomParticipants, userIdSchema, verificationSchema,
  type IncomingAttention, type Conversation, type Message, type MessagingCommand, type MessagingResult, type MessagingView, type RoomView
} from '../shared/messaging'
import { attachmentDetails, downloadAttachment, supportedAttachment, uploadAttachment } from './attachments'

declare module 'matrix-js-sdk/lib/@types/event.js' {
  interface TimelineEvents {
    [interactionEventType]: InteractionContent
  }
}

type Trust = Pick<Conversation, 'trust' | 'devices' | 'deviceSetId'> & { verifiedKeys: Set<string> }
type Verification = { request: VerificationRequest; deviceId: string; verifier?: Verifier; starting: boolean; confirmed: boolean }
type Failure = Extract<MessagingResult, { kind: 'error' }>['reason']
const unknownTrust: Trust = { trust: 'unknown', devices: [], verifiedKeys: new Set() }

function activeMembers(room: sdk.Room): sdk.RoomMember[] {
  return room.getMembers().filter(member => member.membership === sdk.KnownMembership.Join || member.membership === sdk.KnownMembership.Invite)
}

function roomView(room: sdk.Room, userId: string): RoomView | undefined {
  const state = room.currentState
  if (room.isSpaceRoom() || state.getStateEvents(sdk.EventType.RoomEncryption, '')?.getContent().algorithm !== roomAlgorithm) return
  const creation = state.getStateEvents(sdk.EventType.RoomCreate, '')?.getContent()
  const type = creation?.type
  if (type === groupRoomType) {
    if (creation?.['m.federate'] !== false) return
    const name = groupNameSchema.safeParse(state.getStateEvents(sdk.EventType.RoomName, '')?.getContent().name)
    if (!name.success) return
    const base = { kind: 'group' as const, id: room.roomId, name: name.data }
    if (room.getMyMembership() === sdk.KnownMembership.Invite) {
      const inviter = userIdSchema.safeParse(room.getMember(userId)?.events.member?.getSender())
      if (inviter.success && inviter.data !== userId) return { ...base, inviter: inviter.data, members: [], state: 'invited' }
      return
    }
    if (room.getMyMembership() !== sdk.KnownMembership.Join || room.getJoinRule() !== sdk.JoinRule.Invite ||
        room.getHistoryVisibility() !== sdk.HistoryVisibility.Joined) return
    const active = activeMembers(room)
    if (active.length > maxGroupMembers || active.some(member => !userIdSchema.safeParse(member.userId).success)) return
    const members = active.filter(member => member.userId !== userId && member.membership === sdk.KnownMembership.Join)
      .map(member => member.userId).sort()
    return { ...base, members, state: members.length ? 'joined' : 'waiting' }
  }
  if (type !== undefined) return
  if (room.getMyMembership() === sdk.KnownMembership.Invite) {
    const peer = room.getDMInviter()
    if (peer && peer !== userId && userIdSchema.safeParse(peer).success) return { kind: 'direct', id: room.roomId, peer, state: 'invited' }
    return
  }
  if (room.getMyMembership() !== sdk.KnownMembership.Join || room.getJoinRule() !== sdk.JoinRule.Invite ||
      room.getHistoryVisibility() !== sdk.HistoryVisibility.Joined) return
  const active = activeMembers(room)
  const peer = active.find(member => member.userId !== userId)
  if (active.length !== 2 || !peer || !userIdSchema.safeParse(peer.userId).success) return
  return { kind: 'direct', id: room.roomId, peer: peer.userId, state: peer.membership === sdk.KnownMembership.Join ? 'joined' : 'waiting' }
}

function roster(room: sdk.Room): string {
  return JSON.stringify(activeMembers(room).map(member => [member.userId, member.membership]).sort((a, b) => a[0]!.localeCompare(b[0]!)))
}

function error(reason: Failure): MessagingResult {
  return { kind: 'error', reason }
}

function messageBody(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 4000) : undefined
}

export class Messaging {
  private readonly userId: string
  private readonly deviceId: string
  private readonly verifications = new Map<string, Verification>()
  private readonly trust = new Map<string, { identity: string; value: Trust; updated: number; refreshing: boolean }>()
  private readonly creating = new Map<string, { id: string; expires: number }>()
  private readonly writing = new Map<string, { roster: string; interactionTime?: number }>()
  private readonly pendingRosters = new Map<string, string>()
  private readonly historySize = new Map<string, number>()

  private readonly recentAttention = new Map<string, number>()
  private liveSince = Number.POSITIVE_INFINITY

  constructor(
    private readonly client: sdk.MatrixClient, private readonly crypto: CryptoApi, private readonly ownKey: string,
    private readonly isContact: (peer: string) => boolean, private readonly isBlocked: (peer: string) => boolean,
    private readonly blockPolicyReady: () => boolean,
    private readonly block: (peer: string) => Promise<boolean>, private readonly publishAttention: (event: IncomingAttention) => void
  ) {
    this.userId = client.getSafeUserId()
    this.deviceId = client.getDeviceId()!
    crypto.setDeviceIsolationMode(new AllDevicesIsolationMode(true))
    client.on(sdk.ClientEvent.Sync, (state, previous) => {
      if (state !== sdk.SyncState.Syncing) this.liveSince = Number.POSITIVE_INFINITY
      else if (previous !== sdk.SyncState.Syncing) this.liveSince = Date.now()
    })
    client.on(sdk.RoomEvent.Timeline, (event, room, toStart, removed, data) => {
      if (!room || toStart || removed || !data.liveEvent || !this.liveAttention(event)) return
      const epoch = this.liveSince
      const receive = (): void => {
        if (!event.getClearContent() || event.isDecryptionFailure()) return
        event.off(sdk.MatrixEventEvent.Decrypted, receive)
        if (epoch === this.liveSince) void this.receiveAttention(event, room).catch(() => undefined)
      }
      event.on(sdk.MatrixEventEvent.Decrypted, receive)
      receive()
    })
    client.on(sdk.RoomEvent.LocalEchoUpdated, event => {
      const txn = event.getTxnId()
      if (txn && !event.status) this.pendingRosters.delete(txn)
    })
    client.on(CryptoEvent.VerificationRequestReceived, request => {
      if (request.roomId || !request.otherDeviceId ||
          (!request.isSelfVerification && !this.canVerifyPeer(request.otherUserId))) return
      this.trackVerification(request, request.otherDeviceId)
    })
  }

  private rooms(): RoomView[] {
    return this.client.getRooms().flatMap(room => {
      const view = roomView(room, this.userId)
      return view ? [view] : []
    })
  }

  private canVerifyPeer(peer: string): boolean {
    return !this.isBlocked(peer) && this.rooms().some(room => room.state === 'joined' && roomParticipants(room).includes(peer))
  }

  private containsBlock(room: sdk.Room): boolean {
    return activeMembers(room).some(member => this.isBlocked(member.userId))
  }

  private get online(): boolean {
    return this.client.getSyncState() === sdk.SyncState.Syncing
  }

  private liveAttention(event: sdk.MatrixEvent): boolean {
    return this.online && event.getTs() >= this.liveSince && isFreshAttention(event.getTs(), Date.now()) &&
      event.getWireType() === sdk.EventType.RoomMessageEncrypted && !event.status &&
      !event.isState() && !event.isRedacted() && !event.getRelation()
  }

  private claimAttention(key: string, now: number): boolean {
    for (const [id, expires] of this.recentAttention) {
      if (expires <= now) this.recentAttention.delete(id)
    }
    if (this.recentAttention.has(key) || this.recentAttention.size >= 512) return false
    this.recentAttention.set(key, now + 25_000)
    return true
  }

  private async receiveAttention(event: sdk.MatrixEvent, room: sdk.Room): Promise<void> {
    if (!this.blockPolicyReady() || !this.liveAttention(event) || event.isDecryptionFailure()) return
    const summary = roomView(room, this.userId)
    const peer = event.getSender()
    if (!summary || summary.state !== 'joined' || !peer || this.isBlocked(peer) || !roomParticipants(summary).includes(peer)) return
    const content = event.getOriginalContent()
    const id = event.getId()
    const now = Date.now()
    if (!id || !this.claimAttention(id, now)) return
    const when = event.getTs()
    let kind: IncomingAttention['kind']
    if (event.getType() === sdk.EventType.RoomMessage &&
        ((content.msgtype === sdk.MsgType.Text && messageBody(content.body)) || attachmentDetails(content))) {
      kind = 'message'
    } else if (summary.kind === 'direct' && event.getType() === interactionEventType && this.isContact(peer)) {
      const parsed = interactionContentSchema.safeParse(content)
      if (!parsed.success || !isFreshAttention(parsed.data.sentAt, now)) return
      const senderKey = event.getSenderKey()
      if (!senderKey) return
      const devices = (await this.crypto.getUserDeviceInfo([peer], false)).get(peer)
      const device = devices && [...devices.values()].find(it => it.getIdentityKey() === senderKey)
      if (!device) return
      const trust = await this.crypto.getDeviceVerificationStatus(peer, device.deviceId)
      if (!trust?.isVerified() || trust.blocked || !this.isContact(peer) || !this.liveAttention(event)) return
      const current = roomView(room, this.userId)
      if (current?.state !== 'joined' || current.kind !== 'direct' || current.peer !== peer) return
      if (!this.claimAttention(JSON.stringify([peer, parsed.data.nonce]), Date.now()) ||
          !reserveInteraction(localStorage, 'receive', Date.now())) return
      kind = parsed.data.kind
    } else return
    const notice = incomingAttentionSchema.safeParse({ roomId: room.roomId, peer, eventId: id, time: when, kind })
    if (notice.success) this.publishAttention(notice.data)
  }

  /** The SDK's fetch function calls this at the final timeline-send boundary. */
  allowsSend(url: URL, init?: RequestInit): boolean {
    const send = timelineSend(url.pathname)
    if (!send) return true
    const room = this.client.getRoom(send.roomId)
    const view = room && roomView(room, this.userId)
    const write = this.writing.get(send.roomId)
    if (!this.online || !this.blockPolicyReady() || !room || !view || !write || write.roster !== roster(room) ||
        view.state !== 'joined' || this.containsBlock(room) ||
        send.type !== sdk.EventType.RoomMessageEncrypted || init?.method !== 'PUT' || typeof init.body !== 'string') return false
    if (write.interactionTime !== undefined && (view.kind !== 'direct' ||
        !isFreshAttention(write.interactionTime, Date.now()) || !this.isContact(view.peer))) return false
    return isEncryptedRoomPayload(init.body)
  }

  private async inspectTrust(peers: string[]): Promise<Trust> {
    const userIds = [this.userId, ...peers]
    const [published, known, identities] = await Promise.all([
      this.client.downloadKeysForUsers(userIds),
      this.crypto.getUserDeviceInfo(userIds, true),
      Promise.all(userIds.map(async user => ({
        user, identity: await this.crypto.getUserVerificationStatus(user), crossSigning: await this.crypto.getUserCrossSigningKeys(user)
      })))
    ])
    const devices = userIds.flatMap(userId => Object.entries(published.device_keys[userId] ?? {}).flatMap(([id, device]) => {
      if (userId === this.userId && id === this.deviceId) return []
      return [{ userId, id, device }]
    }))
    if (devices.length > 64 || peers.some(peer => !devices.some(device => device.userId === peer))) return unknownTrust
    const verifiedKeys = new Set<string>()
    let changed = identities.some(({ user, identity, crossSigning }) =>
      identity.needsUserApproval || (identity.wasCrossSigningVerified() && !identity.isCrossSigningVerified()) ||
      (crossSigning?.master_key && Object.entries(crossSigning.master_key.keys)
        .some(([id, key]) => published.master_keys?.[user]?.keys[id] !== key)))
    const checked = await Promise.all(devices.map(async ({ userId, id, device }) => {
      const status = await this.crypto.getDeviceVerificationStatus(userId, id)
      const local = known.get(userId)?.get(id)
      const fingerprint = device.keys['ed25519:' + id]
      const key = device.keys['curve25519:' + id]
      const matches = Boolean(fingerprint && key && local?.getFingerprint() === fingerprint && local.getIdentityKey() === key)
      if (local && status?.isVerified() && !matches) changed = true
      const verified = matches && status?.isVerified() === true && !status.blocked
      if (verified && key) verifiedKeys.add(JSON.stringify([userId, key]))
      return { display: { userId, id, verified }, fingerprint, key }
    }))
    const devicesForView = checked.map(device => device.display)
    const trust = changed ? 'changed' : devicesForView.every(device => device.verified) ? 'verified' : 'unverified'
    const deviceRoster = checked.map(({ display, fingerprint, key }) => JSON.stringify([display.userId, display.id, fingerprint, key])).sort()
    const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([peers, deviceRoster])))
    return { devices: devicesForView, verifiedKeys, trust, deviceSetId: sdk.encodeBase64(new Uint8Array(bytes)) }
  }

  private displayTrust(room: RoomView): Trust {
    const peers = roomParticipants(room)
    const existing = this.trust.get(room.id)
    const identity = JSON.stringify(peers)
    const entry = existing?.identity === identity ? existing : { identity, value: unknownTrust, updated: 0, refreshing: false }
    this.trust.set(room.id, entry)
    if (this.online && !entry.refreshing && Date.now() - entry.updated > 4000) {
      entry.refreshing = true
      void this.inspectTrust(peers).then(value => { entry.value = value }, () => { entry.value = unknownTrust })
        .finally(() => { entry.updated = Date.now(); entry.refreshing = false })
    }
    return entry.value
  }

  private messages(room: sdk.Room, summary: RoomView, trust: Trust, query?: string): Message[] {
    if (!this.blockPolicyReady()) return []
    const events = room.getLiveTimeline().getEvents()
    const edits = new Map<string, sdk.MatrixEvent>()
    // Search stays in memory and uses a bounded portion of the locally loaded timeline.
    const candidates = events.slice(-1000)
    for (const event of candidates) {
      const relation = event.getRelation()
      if (relation?.rel_type !== sdk.RelationType.Replace || !event.isEncrypted() || event.getType() !== sdk.EventType.RoomMessage ||
          event.status || event.isRedacted() || event.isDecryptionFailure() || !relation.event_id) continue
      const original = room.findEventById(relation.event_id)
      if (!original?.isEncrypted() || original.getSender() !== event.getSender()) continue
      const previous = edits.get(relation.event_id)
      if (!previous || previous.getTs() <= event.getTs()) edits.set(relation.event_id, event)
    }
    const readReceipt = summary.kind === 'direct' ? room.getReadReceiptForUserId(summary.peer, true, sdk.ReceiptType.Read) : null
    const readIndex = readReceipt ? candidates.findIndex(event => event.getId() === readReceipt.eventId) : -1
    const size = this.historySize.get(room.roomId) ?? 50
    const currentRoster = roster(room)
    const messages = new Map<string, Message>()
    const verifiedSender = (event: sdk.MatrixEvent): boolean => {
      const key = event.getSenderKey()
      return Boolean(key && ((event.getSender() === this.userId && key === this.ownKey) ||
        trust.verifiedKeys.has(JSON.stringify([event.getSender(), key]))))
    }
    for (let index = candidates.length - 1; index >= 0 && messages.size < size; index--) {
      const event = candidates[index]!
      const id = event.getId()
      const sender = event.getSender()
      const pending = Boolean(event.status && sender === this.userId)
      const txn = event.getTxnId()
      if (pending && txn && this.pendingRosters.has(txn) && this.pendingRosters.get(txn) !== currentRoster) continue
      if (!id || !sender || !userIdSchema.safeParse(sender).success || this.isBlocked(sender) ||
          (summary.kind === 'direct' && sender !== this.userId && sender !== summary.peer) ||
          event.isState() || event.isRedacted() || (!event.isEncrypted() && !pending) || messages.has(id)) continue
      const waitingForKeys = event.getType() === sdk.EventType.RoomMessageEncrypted || event.isDecryptionFailure()
      if (!waitingForKeys && event.getType() !== sdk.EventType.RoomMessage) continue
      const relation = event.getRelation()
      if (relation?.rel_type === sdk.RelationType.Replace && !pending) continue
      const original = event.getOriginalContent()
      const edit = edits.get(id)
      const updated = edit?.getOriginalContent()['m.new_content']
      const content = updated?.msgtype === 'm.text' && messageBody(updated.body) ? updated : original
      const body = !waitingForKeys && content.msgtype === 'm.text' ? messageBody(content.body) : undefined
      const attachment = !waitingForKeys && attachmentDetails(content) || undefined
      if (!body && !attachment && !waitingForKeys) continue
      messages.set(id, {
        id, sender, body, attachment, time: Math.max(0, Math.min(8.64e15, Number.isSafeInteger(event.getTs()) ? event.getTs() : 0)),
        replyTo: event.replyEventId, edited: content !== original,
        state: event.status === sdk.EventStatus.NOT_SENT ? 'failed' :
          pending && event.status !== sdk.EventStatus.SENT ? 'sending' : waitingForKeys ? 'encrypted' : 'sent',
        read: sender === this.userId && !pending && index <= readIndex,
        unverified: !pending && (!verifiedSender(event) || (edit !== undefined && !verifiedSender(edit)))
      })
    }
    const found = [...messages.values()]
    return query ? found.filter(message => message.state === 'sent' &&
      (message.body ?? message.attachment?.name)?.toLowerCase().includes(query)).slice(0, 50) : found.reverse()
  }

  private view(roomId?: string): MessagingView {
    const rooms = this.rooms().slice(0, 200)
    const room = roomId && this.client.getRoom(roomId)
    const summary = room && roomView(room, this.userId)
    const selected = room && summary ? (() => {
      const trust = summary.state === 'joined' ? this.displayTrust(summary) : unknownTrust
      const canRead = summary.state === 'joined' || (summary.kind === 'group' && summary.state === 'waiting')
      const messages = canRead ? this.messages(room, summary, trust) : []
      return { room: summary, messages, contact: summary.kind === 'direct' && this.isContact(summary.peer),
        blocked: this.containsBlock(room), devices: trust.devices, trust: trust.trust, deviceSetId: trust.deviceSetId,
        moreHistory: canRead && (this.historySize.get(room.roomId) ?? 50) < 200 &&
          (messages.length >= (this.historySize.get(room.roomId) ?? 50) ||
            Boolean(room.getLiveTimeline().getPaginationToken(sdk.EventTimeline.BACKWARDS))) }
    })() : undefined
    return { rooms, selected, verifications: this.verificationViews() }
  }

  private trackVerification(request: VerificationRequest, deviceId: string): void {
    const id = request.transactionId
    if (!id || this.verifications.has(id)) return
    for (const [key, value] of this.verifications) if (!value.request.pending) this.verifications.delete(key)
    if (this.verifications.size >= 16) return
    const flow: Verification = { request, deviceId, starting: false, confirmed: false }
    this.verifications.set(id, flow)
    const update = (): void => {
      if (request.phase === VerificationPhase.Ready && request.initiatedByMe && !flow.verifier && !flow.starting) {
        flow.starting = true
        void request.startVerification('m.sas.v1').then(verifier => this.runVerifier(flow, verifier), () => {
          flow.starting = false
        })
      } else if (request.phase === VerificationPhase.Started && request.verifier) {
        this.runVerifier(flow, request.verifier)
      } else if (!request.pending) {
        request.off(VerificationRequestEvent.Change, update)
        this.trust.clear()
      }
    }
    request.on(VerificationRequestEvent.Change, update)
    update()
  }

  private runVerifier(flow: Verification, verifier: Verifier): void {
    if (flow.verifier) return
    flow.verifier = verifier
    verifier.on(VerifierEvent.ShowSas, () => { flow.confirmed = false })
    void verifier.verify().catch(() => undefined)
  }

  verificationViews(): MessagingView['verifications'] {
    return [...this.verifications].map(([id, { request, deviceId, verifier, confirmed }]) => {
      const sas = request.pending && !confirmed ? verifier?.getShowSasCallbacks()?.sas : undefined
      const stage: MessagingView['verifications'][number]['stage'] = request.phase === VerificationPhase.Cancelled ? 'cancelled' :
        request.phase === VerificationPhase.Done ? 'done' :
        request.phase === VerificationPhase.Requested && !request.initiatedByMe ? 'incoming' :
        confirmed ? 'confirmed' : sas ? 'compare' : 'waiting'
      return { id, userId: request.otherUserId, deviceId, stage, emoji: sas?.emoji, decimal: sas?.decimal }
    }).filter(flow => verificationSchema.safeParse(flow).success)
  }

  async verification(input: Extract<MessagingCommand, { action: 'verification' }>, selfOnly = false): Promise<MessagingResult> {
    const flow = this.verifications.get(input.id)
    if (!this.online || !flow?.request.pending ||
        (!flow.request.isSelfVerification && (selfOnly || !this.canVerifyPeer(flow.request.otherUserId)))) return error('request')
    const sas = flow.verifier?.getShowSasCallbacks()
    if (input.response === 'cancel') await flow.request.cancel()
    else if (input.response === 'accept' && !flow.request.initiatedByMe && flow.request.phase === VerificationPhase.Requested) await flow.request.accept()
    else if (input.response === 'mismatch' && sas && !flow.confirmed) sas.mismatch()
    else if (input.response === 'match' && sas && !flow.confirmed) {
      flow.confirmed = true
      try { await sas.confirm() } catch (cause) { flow.confirmed = false; throw cause }
    } else return error('request')
    return { kind: 'ok' }
  }

  async verifyDevice(userId: string, deviceId: string): Promise<MessagingResult> {
    if (!this.online || (userId === this.userId && deviceId === this.deviceId) || this.isBlocked(userId)) return error('devices')
    if (this.verifications.size >= 16 && [...this.verifications.values()].every(flow => flow.request.pending)) return error('request')
    if ([...this.verifications.values()].some(({ request, deviceId: id }) => request.pending &&
        request.otherUserId === userId && id === deviceId)) return error('request')
    const request = await this.crypto.requestDeviceVerification(userId, deviceId)
    this.trackVerification(request, deviceId)
    return { kind: 'ok' }
  }

  private async send(room: sdk.Room, summary: RoomView,
    input: Extract<MessagingCommand, { action: 'send' | 'retry' | 'interaction' | 'attach' }>): Promise<MessagingResult> {
    const currentRoster = roster(room)
    if (this.containsBlock(room)) return error('blocked')
    if (this.writing.has(room.roomId) || !(await this.crypto.isEncryptionEnabledInRoom(room.roomId))) return error('unavailable')
    const peers = roomParticipants(summary)
    const trust = await this.inspectTrust(peers)
    this.trust.set(summary.id, { identity: JSON.stringify(peers), value: trust, updated: Date.now(), refreshing: false })
    if (trust.trust === 'changed') return error('identity')
    if (trust.trust === 'unknown') return error('devices')
    if (trust.trust === 'unverified' && (input.action === 'interaction' || trust.deviceSetId !== input.acknowledgedDevices ||
        !input.acknowledgedDevices)) return error('unverified')
    const canSend = (): boolean =>
      this.online && roomView(room, this.userId)?.state === 'joined' && roster(room) === currentRoster && !this.containsBlock(room)
    if (!canSend()) return error('room')

    let start: () => Promise<sdk.ISendEventResponse>
    let txn: string
    let interactionTime: number | undefined
    if (input.action === 'retry') {
      const event = room.findEventById(input.eventId)
      const previousTxn = event?.getTxnId()
      if (!event || event.getSender() !== this.userId || event.status !== sdk.EventStatus.NOT_SENT ||
          !previousTxn || this.pendingRosters.get(previousTxn) !== currentRoster) return error('event')
      txn = previousTxn
      start = () => this.client.resendEvent(event, room)
    } else if (input.action === 'interaction') {
      if (summary.kind !== 'direct' || !this.isContact(summary.peer)) return error('contact')
      interactionTime = Date.now()
      if (!reserveInteraction(localStorage, 'send', interactionTime)) return error('cooldown')
      txn = this.client.makeTxnId()
      const content: InteractionContent = { version: 1, kind: input.kind, nonce: globalThis.crypto.randomUUID(), sentAt: interactionTime }
      start = () => this.client.sendEvent(room.roomId, interactionEventType, content, txn)
    } else if (input.action === 'attach') {
      if (!supportedAttachment(input.name, input.bytes)) return error('file')
      const content = await uploadAttachment(this.client, input.name, input.bytes).catch(() => undefined)
      if (!content) return error('file')
      const refreshed = await this.inspectTrust(peers)
      if (refreshed.trust === 'changed') return error('identity')
      if (refreshed.trust === 'unknown') return error('devices')
      if (refreshed.deviceSetId !== trust.deviceSetId || refreshed.trust !== trust.trust) return error('unverified')
      if (!canSend()) return error('room')
      txn = this.client.makeTxnId()
      start = () => this.client.sendEvent(room.roomId, sdk.EventType.RoomMessage, content, txn)
    } else {
      const targetId = input.edit ?? input.replyTo
      const target = targetId ? room.findEventById(targetId) : undefined
      if (targetId && (!target?.isEncrypted() || target.status || target.isRedacted() || target.isDecryptionFailure() ||
          target.getType() !== sdk.EventType.RoomMessage || target.getOriginalContent().msgtype !== 'm.text' ||
          this.isBlocked(target.getSender() ?? '') ||
          (summary.kind === 'direct' && ![this.userId, summary.peer].includes(target.getSender() ?? '')) ||
          (input.edit && target.getSender() !== this.userId))) return error('event')
      const text = { msgtype: sdk.MsgType.Text as const, body: input.body }
      const content = input.edit ? {
        ...text, body: '* ' + input.body, 'm.new_content': text,
        'm.relates_to': { rel_type: sdk.RelationType.Replace as const, event_id: input.edit }
      } : input.replyTo ? {
        ...text, 'm.relates_to': { 'm.in_reply_to': { event_id: input.replyTo } }
      } : text
      txn = this.client.makeTxnId()
      start = () => this.client.sendEvent(room.roomId, sdk.EventType.RoomMessage, content, txn)
    }
    this.writing.set(room.roomId, { roster: currentRoster, interactionTime })
    if (input.action !== 'interaction') this.pendingRosters.set(txn, currentRoster)
    try {
      if (input.action === 'interaction') {
        // Confirm delivery without making a failed interaction available for manual replay.
        try {
          await start()
          return { kind: 'ok' }
        } catch {
          const failed = room.getEventForTxnId(txn)
          if (failed?.status === sdk.EventStatus.NOT_SENT) this.client.cancelPendingEvent(failed)
          return error('unavailable')
        } finally {
          this.writing.delete(room.roomId)
        }
      }
      void start().then(() => { this.pendingRosters.delete(txn) }, () => undefined)
        .finally(() => this.writing.delete(room.roomId))
    } catch (cause) {
      this.writing.delete(room.roomId)
      this.pendingRosters.delete(txn)
      throw cause
    }
    return { kind: 'ok' }
  }

  async handle(input: MessagingCommand): Promise<MessagingResult> {
    if (input.action === 'view') return { kind: 'view', view: this.view(input.roomId) }
    if (input.action === 'search' || input.action === 'search-rooms') {
      const query = input.query.toLowerCase()
      const available = (summary: RoomView): boolean => summary.state === 'joined' ||
        (summary.kind === 'group' && summary.state === 'waiting')
      if (input.action === 'search') {
        const room = this.client.getRoom(input.roomId)
        const summary = room && roomView(room, this.userId)
        if (!room || !summary || !available(summary)) return error('room')
        return { kind: 'search', matches: this.messages(room, summary, this.trust.get(room.roomId)?.value ?? unknownTrust, query) }
      }
      const matches: Extract<MessagingResult, { kind: 'search-rooms' }>['matches'] = []
      for (const summary of this.rooms().slice(0, 200)) {
        const room = this.client.getRoom(summary.id)
        if (!room || !available(summary)) continue
        const count = this.messages(room, summary, unknownTrust, query).length
        if (count) matches.push({ room: summary, count })
        if (matches.length === 40) break
      }
      return { kind: 'search-rooms', matches }
    }
    if (!this.online) return error('unavailable')
    if (input.action === 'verification') return this.verification(input)
    if (!this.blockPolicyReady() && input.action !== 'decline' && input.action !== 'leave') return error('unavailable')
    if (input.action === 'create' || input.action === 'create-group') {
      const direct = input.action === 'create'
      const members = direct ? [input.peer] : input.members
      if (members.includes(this.userId)) return error('room')
      if (members.some(peer => this.isBlocked(peer))) return error('blocked')
      const existing = direct && this.rooms().find(room => room.kind === 'direct' && room.peer === input.peer)
      if (existing) return { kind: 'ok', roomId: existing.id }
      const key = direct ? input.peer : JSON.stringify([input.name, [...members].sort()])
      const pending = this.creating.get(key)
      if (pending && Date.now() < pending.expires && !this.client.getRoom(pending.id)) {
        return { kind: 'ok', roomId: pending.id }
      }
      for (const [peer, created] of this.creating) {
        if (created.expires <= Date.now() || this.client.getRoom(created.id)) this.creating.delete(peer)
      }
      const result = await this.client.createRoom({
        name: direct ? undefined : input.name,
        preset: sdk.Preset.PrivateChat, visibility: sdk.Visibility.Private, is_direct: direct, invite: members,
        creation_content: direct ? { 'm.federate': false } : { 'm.federate': false, type: groupRoomType },
        initial_state: [
          { type: sdk.EventType.RoomEncryption, content: { algorithm: roomAlgorithm } },
          { type: sdk.EventType.RoomHistoryVisibility, content: { history_visibility: sdk.HistoryVisibility.Joined } },
          { type: sdk.EventType.RoomGuestAccess, content: { guest_access: sdk.GuestAccess.Forbidden } }
        ]
      })
      this.creating.set(key, { id: result.room_id, expires: Date.now() + 30000 })
      return { kind: 'ok', roomId: result.room_id }
    }
    const room = this.client.getRoom(input.roomId)
    const summary = room && roomView(room, this.userId)
    if (!room || !summary) return error('room')
    if (input.action === 'join' || input.action === 'decline') {
      if (summary.state !== 'invited') return error('room')
      const inviter = summary.kind === 'direct' ? summary.peer : summary.inviter
      if (input.action === 'join' && (!inviter || this.isBlocked(inviter))) return error('blocked')
      if (input.action === 'join') await this.client.joinRoom(room.roomId)
      else await this.client.leave(room.roomId)
      return { kind: 'ok' }
    }
    if (summary.state === 'invited' || ('peer' in input && input.peer !== (summary.kind === 'direct' ? summary.peer : undefined))) return error('room')
    if (input.action === 'leave') {
      await this.client.leave(room.roomId)
      return { kind: 'ok' }
    }
    if (input.action === 'block-sender') {
      const participants = roomParticipants(summary)
      if (!participants.includes(input.userId) && !room.getMember(input.userId)) return error('request')
      return input.userId !== this.userId && await this.block(input.userId) ? { kind: 'ok' } : error('unavailable')
    }
    if (input.action === 'save-attachment' || input.action === 'delete-message' || input.action === 'report') {
      const event = room.findEventById(input.eventId)
      const sender = event?.getSender()
      if (!event?.isEncrypted() || event.status || event.isState() || event.isRedacted() || !sender ||
          this.isBlocked(sender) || (summary.kind === 'direct' && sender !== this.userId && sender !== summary.peer)) return error('event')
      if (input.action === 'delete-message') {
        if (sender !== this.userId || event.getType() !== sdk.EventType.RoomMessage) return error('event')
        await this.client.redactEvent(room.roomId, event.getId()!)
        return { kind: 'ok' }
      }
      if (input.action === 'report') {
        if (sender === this.userId) return error('event')
        if (input.excerpt !== undefined) {
          const displayed = this.messages(room, summary, unknownTrust).find(message => message.id === input.eventId)
          if (displayed?.body?.slice(0, 500) !== input.excerpt) return error('event')
        }
        await this.client.reportEvent(room.roomId, input.eventId, -100, input.reason + (input.excerpt ? '\n\nMessage excerpt:\n' + input.excerpt : ''))
        return { kind: 'ok' }
      }
      if (event.isDecryptionFailure() || event.getType() !== sdk.EventType.RoomMessage) return error('event')
      try {
        const file = await downloadAttachment(this.client, event.getOriginalContent())
        if (this.isBlocked(sender) || event.isRedacted() || !roomView(room, this.userId)) return error('event')
        return { kind: 'file', ...file }
      } catch { return error('file') }
    }
    if (input.action === 'send' || input.action === 'retry' || input.action === 'interaction' || input.action === 'attach') {
      return summary.state === 'joined' ? this.send(room, summary, input) : error('room')
    }
    if (input.action === 'history') {
      this.historySize.set(room.roomId, Math.min(200, (this.historySize.get(room.roomId) ?? 50) + 50))
      await this.client.scrollback(room, 50)
    } else if (input.action === 'read') {
      if (this.containsBlock(room)) return error('blocked')
      const event = room.findEventById(input.eventId)
      if (!event?.isEncrypted() || event.status || event.isDecryptionFailure() || event.isRedacted() ||
          event.getSender() === this.userId || this.isBlocked(event.getSender() ?? '') ||
          (summary.kind === 'direct' && event.getSender() !== summary.peer) || event.getType() !== sdk.EventType.RoomMessage) return error('event')
      await this.client.sendReadReceipt(event, sdk.ReceiptType.Read)
    } else if (input.action === 'verify') {
      if (input.userId !== this.userId && !roomParticipants(summary).includes(input.userId)) return error('devices')
      return this.verifyDevice(input.userId, input.deviceId)
    }
    return { kind: 'ok' }
  }
}
