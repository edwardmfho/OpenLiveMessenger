import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { LockKeyhole, LogOut, Paperclip, Search, Send, Settings2, ShieldCheck, Sparkles, UsersRound, Zap } from 'lucide-react'
import { attachmentName, maxAttachmentBytes, maxGroupMembers, messagingCommandSchema,
  type Message, type MessagingCommand, type MessagingResult, type MessagingView } from '../shared/messaging'
import type { DesktopSettings, InteractionKind } from '../shared/experience'
import { Settings } from './desktop'
import { AccountSecurity } from './account-security'
import { DeviceVerifications } from './verifications'
import type { Status } from '../shared/protocol'
import type { SocialCommand, SocialResult } from '../shared/social'
import { ContactAvatar, Contacts, useSocialState } from './contacts'

const errors: Record<Extract<MessagingResult, { kind: 'error' }>['reason'], string> = {
  unavailable: 'The operation could not finish. Check your connection and try again.',
  room: 'This chat is no longer eligible for private encrypted messaging.',
  identity: 'The contact’s Matrix identity changed. Verify the new identity before sending.',
  unverified: 'Some devices are unverified. Verify them or confirm you want to send to them.',
  devices: 'Encryption devices are unavailable. Wait for both accounts to sync and try again.',
  event: 'That message is no longer available for this action.',
  request: 'Check the Matrix ID or try the action again.',
  cooldown: 'Wait 30 seconds between nudges and winks.',
  contact: 'Nudges and winks are available between approved contacts.',
  blocked: 'A blocked account is part of this conversation.',
  file: 'Could not transfer the attachment. Use a supported file up to 5 MiB and choose a new filename when saving.'
}

const trustLabels = {
  verified: 'Devices verified',
  unverified: 'Unverified devices can receive this chat’s messages.',
  changed: 'Matrix identity changed. Sending is blocked.',
  unknown: 'Waiting for encryption device information.'
}

type SignedIn = Extract<Status, { kind: 'signed-in' }>

const emoticons = [
  ['Smile', ':-)'], ['Wink', ';-)'], ['Grin', ':-D'], ['Surprised', ':-O'], ['Sad', ':-('], ['Heart', '<3']
] as const

function useMessaging(roomId?: string, enabled = true) {
  const [view, setView] = useState<MessagingView>({ rooms: [], verifications: [] })
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const reading = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    if (!enabled) return
    let mounted = true
    let timer: number | undefined
    function refresh(): void {
      if (running.current) {
        timer = window.setTimeout(refresh, 750)
        return
      }
      reading.current = window.messenger.messaging({ action: 'view', roomId }).then(result => {
        if (mounted && result.kind === 'view') setView(result.view)
      }).catch(() => undefined).finally(() => {
        if (mounted) timer = window.setTimeout(refresh, 750)
      })
    }
    refresh()
    return () => { mounted = false; window.clearTimeout(timer) }
  }, [enabled, roomId])

  async function perform<T>(action: () => Promise<T>, fallback: T): Promise<T> {
    if (running.current) return fallback
    running.current = true
    setBusy(true)
    setNotice('')
    try {
      await reading.current
      return await action()
    } catch {
      setNotice(errors.unavailable)
      return fallback
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  function run(input: MessagingCommand): Promise<boolean> {
    return perform(async () => {
      const result = await window.messenger.messaging(input)
      if (result.kind === 'error') {
        setNotice(errors[result.reason])
        return false
      }
      return result.kind === 'ok'
    }, false)
  }

  return { view, run, busy, notice, setNotice, perform }
}

export function ContactWindow({ account, connection, signOut, settings }: SignedIn & {
  signOut: () => Promise<void>; settings: DesktopSettings
}): React.JSX.Element {
  const [section, setSection] = useState<'contacts' | 'settings' | 'security'>('contacts')
  const { view, run, busy, notice, setNotice, perform } = useMessaging(undefined, section === 'contacts')
  const [peer, setPeer] = useState('')
  const [showGroup, setShowGroup] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [groupMembers, setGroupMembers] = useState('')
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<Extract<MessagingResult, { kind: 'search-rooms' }>['matches']>()
  const contactsWindow = useRef<HTMLElement>(null)
  const conversationTools = useRef<HTMLElement>(null)
  const { state: socialState, signInNotice } = useSocialState()
  const profile = socialState.kind === 'view' ? socialState.view.profile : undefined

  useLayoutEffect(() => {
    if (contactsWindow.current) contactsWindow.current.scrollTop = 0
  }, [section])

  async function open(roomId: string): Promise<void> {
    await perform(async () => {
      if (!await window.messenger.openChat(roomId)) setNotice('Could not open this conversation. Check the connection or close another chat window.')
    }, undefined)
  }

  function openContact(userId: string): void {
    const room = view.rooms.find(item => item.kind === 'direct' && item.peer === userId)
    if (room) void open(room.id)
    else void run({ action: 'create', peer: userId })
  }

  function runSocial(input: SocialCommand): Promise<SocialResult> {
    return perform(() => window.messenger.social(input), { kind: 'error', reason: 'unavailable' })
  }

  async function searchRooms(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    await perform(async () => {
      const result = await window.messenger.messaging({ action: 'search-rooms', query })
      if (result.kind === 'search-rooms') setMatches(result.matches)
      else if (result.kind === 'error') setNotice(errors[result.reason])
    }, undefined)
  }

  const identity = <>
      <ContactAvatar name={profile?.displayName || account.userId} colour={profile?.avatar ?? 'blue'} presence={profile?.mode} />
      <div className="profile-identity">
        <strong>{profile?.displayName || account.userId}</strong>
        {profile?.statusText && <p>{profile.statusText}</p>}
        <p className="profile-device">Device: {account.deviceId}</p>
      </div>
  </>

  return <><main className="contacts-window" ref={contactsWindow}>
    {section !== 'contacts' && <header className="profile">{identity}</header>}
    {notice && <p className="error" role="alert">{notice}</p>}
    {signInNotice && <p className="sign-in-notice" role="status">{signInNotice}</p>}
    {section === 'settings' ? <Settings settings={settings} /> : section === 'security' ?
      <AccountSecurity online={connection === 'online'} /> : <>
      <Contacts state={socialState} identity={identity} onChat={openContact} onConversations={() => conversationTools.current?.focus()}
        busy={busy} command={runSocial} />
      <section className="conversation-tools" ref={conversationTools} tabIndex={-1} aria-labelledby="conversation-tools-title">
        <h2 id="conversation-tools-title">Conversations</h2>
        <form onSubmit={async event => {
          event.preventDefault()
          if (await run({ action: 'create', peer: peer.trim() })) setPeer('')
        }}>
          <label htmlFor="matrix-peer">New conversation</label>
          <div className="compose-row">
            <input id="matrix-peer" value={peer} onChange={event => setPeer(event.target.value)} placeholder="@user:server"
              maxLength={255} required spellCheck={false} />
            <button className="secondary" disabled={connection !== 'online' || busy}>Send invitation</button>
          </div>
        </form>
        <button className="text-button" aria-expanded={showGroup} onClick={() => setShowGroup(!showGroup)}>New group conversation</button>
        {showGroup && <form onSubmit={async event => {
          event.preventDefault()
          const request = messagingCommandSchema.safeParse({ action: 'create-group', name: groupName,
            members: groupMembers.trim().split(/[\s,]+/u) })
          if (!request.success || request.data.action !== 'create-group' || request.data.members.includes(account.userId)) {
            setNotice(`Enter a group name and 2 to ${maxGroupMembers - 1} distinct Matrix IDs other than your own.`)
            return
          }
          if (await run(request.data)) { setGroupName(''); setGroupMembers(''); setShowGroup(false) }
        }}>
          <label htmlFor="group-name">Group name</label>
          <input id="group-name" value={groupName} onChange={event => setGroupName(event.target.value)} maxLength={60} required />
          <label htmlFor="group-members">Matrix IDs to invite</label>
          <textarea id="group-members" rows={2} placeholder="Separate IDs with spaces or commas" value={groupMembers}
            onChange={event => setGroupMembers(event.target.value)} maxLength={maxGroupMembers * 256} spellCheck={false} required />
          <button className="secondary" disabled={connection !== 'online' || busy}>Create encrypted group</button>
        </form>}
        {view.rooms.length > 0 && <>
          <form className="compose-row" onSubmit={event => void searchRooms(event)}>
            <input type="search" aria-label="Search conversations on this device" placeholder="Search loaded conversations"
              value={query} maxLength={120} onChange={event => { setQuery(event.target.value); setMatches(undefined) }} required />
            <button className="secondary" disabled={busy}><Search size={14} aria-hidden="true" />Search</button>
          </form>
          <nav aria-label="Conversations" className="room-list">
            {matches && <h3>Matching conversations</h3>}
            {matches?.length === 0 && <p role="status">No matches in loaded history.</p>}
            {(matches ?? view.rooms.map(room => ({ room, count: undefined }))).map(({ room, count }) =>
              <button type="button" className="chat-link" key={room.id} disabled={busy} onClick={() => void open(room.id)}>
                <span>{room.kind === 'group' ? room.name : room.peer}</span>
                {count !== undefined && <small>{count} {count === 1 ? 'match' : 'matches'}</small>}
                {count === undefined && room.state !== 'joined' && <small>{room.state === 'invited' ? 'Invitation' : 'Awaiting acceptance'}</small>}
              </button>)}
          </nav>
        </>}
      </section>
    </>}
    <div className="account-footer">
      <div className="chat-actions">
        <button className="secondary" onClick={() => void perform(signOut, undefined)} disabled={busy}><LogOut size={15} />Sign out</button>
        {section === 'settings' && <button className="secondary" onClick={() => void perform(async () => {
          await window.messenger.desktop({ action: 'quit' })
        }, undefined)}>Quit Modern Messenger</button>}
      </div>
      <p>Signing out deletes this profile’s cached history and message keys. Keep a recovery key or another verified device to recover backed-up history.</p>
    </div>
  </main>
    <nav className="contacts-toolbar" aria-label="Account sections">
      <button className="secondary" type="button" aria-pressed={section === 'contacts'} onClick={() => setSection('contacts')}>
        <UsersRound size={14} aria-hidden="true" />Contacts
      </button>
      <button className="secondary" type="button" aria-pressed={section === 'settings'} onClick={() => setSection('settings')}>
        <Settings2 size={14} aria-hidden="true" />Settings
      </button>
      <button className="secondary" type="button" aria-pressed={section === 'security'} onClick={() => setSection('security')}>
        <ShieldCheck size={14} aria-hidden="true" />Security
      </button>
    </nav>
  </>
}

export function ConversationWindow({ account, connection, roomId, interaction }: SignedIn & {
  roomId: string; interaction?: { kind: InteractionKind; sequence: number }
}): React.JSX.Element {
  const { view, run, busy, notice, setNotice, perform } = useMessaging(roomId)
  const [opened, setOpened] = useState(false)
  const [draft, setDraft] = useState('')
  const [target, setTarget] = useState<{ mode: 'reply' | 'edit'; message: Message }>()
  const [consent, setConsent] = useState('')
  const [showEmoticons, setShowEmoticons] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<{ query: string; ids: Set<string> }>()
  const [report, setReport] = useState<Message>()
  const timeline = useRef<HTMLOListElement>(null)
  const timelineAtEnd = useRef(true)
  const composer = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const active = view.selected
  const online = connection === 'online'
  const lastMessage = active?.messages.at(-1)?.id
  const trustKey = active?.deviceSetId ?? ''
  const acknowledged = consent !== '' && consent === trustKey
  const peerId = active?.room.kind === 'direct' ? active.room.peer : undefined
  const remote = active?.room.kind === 'group' ? active.room.name : peerId
  const participantName = peerId ? peerId.slice(1).split(':', 1)[0] : remote
  const showTranscript = active?.room.state === 'joined' || (active?.room.kind === 'group' && active.room.state === 'waiting')

  useEffect(() => {
    if (remote) {
      setOpened(true)
      document.title = remote + ' — Modern Messenger'
    }
  }, [remote])

  useEffect(() => {
    if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight
  }, [lastMessage])

  useEffect(() => {
    const transcript = timeline.current
    if (!transcript) return
    const observer = new ResizeObserver(() => {
      if (timelineAtEnd.current) transcript.scrollTop = transcript.scrollHeight
    })
    observer.observe(transcript)
    return () => observer.disconnect()
  }, [showTranscript])

  function insertEmoticon(symbol: string): void {
    const field = composer.current
    if (!field) return
    const start = field.selectionStart
    const end = field.selectionEnd
    const before = draft.slice(0, start)
    const after = draft.slice(end)
    const inserted = (before && !/\s$/u.test(before) ? ' ' : '') + symbol + (after && !/^\s/u.test(after) ? ' ' : '')
    const next = before + inserted + after
    if (next.length > 4000) return
    setDraft(next)
    setShowEmoticons(false)
    requestAnimationFrame(() => {
      field.focus()
      field.setSelectionRange(start + inserted.length, start + inserted.length)
    })
  }

  async function send(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!active || !draft.trim()) return
    setFeedback('')
    if (await run({
      action: 'send', roomId, peer: peerId, body: draft, acknowledgedDevices: acknowledged ? trustKey : undefined,
      replyTo: target?.mode === 'reply' ? target.message.id : undefined,
      edit: target?.mode === 'edit' ? target.message.id : undefined
    })) {
      setDraft('')
      setTarget(undefined)
      setConsent('')
    }
  }

  async function sendInteraction(kind: InteractionKind): Promise<void> {
    if (!active || !peerId) return
    setFeedback('')
    if (await run({ action: 'interaction', roomId, peer: peerId, kind })) {
      setFeedback(kind === 'nudge' ? 'Nudge sent.' : 'Wink sent.')
    }
  }

  async function attach(file?: File): Promise<void> {
    if (!file) return
    if (!attachmentName.safeParse(file.name).success || !file.size || file.size > maxAttachmentBytes) {
      setNotice(errors.file)
      return
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (await run({ action: 'attach', roomId, name: file.name, bytes, acknowledgedDevices: acknowledged ? trustKey : undefined })) {
        setConsent('')
      }
    } catch { setNotice(errors.file) }
  }

  async function find(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    await perform(async () => {
      const text = query.trim()
      const result = await window.messenger.messaging({ action: 'search', roomId, query: text })
      if (result.kind === 'search') setSearch({ query: text, ids: new Set(result.matches.map(message => message.id)) })
      else if (result.kind === 'error') setNotice(errors[result.reason])
    }, undefined)
  }

  const canSend = Boolean(active && active.room.state === 'joined' && !active.blocked && online && !busy &&
    (active.trust === 'verified' || (active.trust === 'unverified' && acknowledged)))
  const lastReceived = active?.messages.filter(message => message.state === 'sent' && message.sender !== account.userId).at(-1)
  const matches = search && active?.messages.filter(message => search.ids.has(message.id) &&
    (message.body ?? message.attachment?.name)?.toLowerCase().includes(search.query.toLowerCase()))

  return <main className="conversation" aria-label="Conversation">
    <div className="chat-layout" data-portraits={Boolean(active)}>
      <div className="chat-content">
        {active && <header className="conversation-header">
          <h1 aria-label={peerId}>{participantName}</h1>
          <p><LockKeyhole size={13} aria-hidden="true" />
            <span>End-to-end encrypted{peerId && <span className="chat-peer-id"> · {peerId}</span>}</span>
          </p>
        </header>}
        {notice && <p className="error" role="alert">{notice}</p>}
        {feedback && !notice && <p className="interaction-feedback" role="status">{feedback}</p>}
        {interaction && active?.room.state === 'joined' && <div key={interaction.sequence} className="interaction-notice" role="status">
          <span className={'interaction-art ' + interaction.kind} aria-hidden="true" />
          {interaction.kind === 'nudge' ? 'Received a nudge.' : 'Received a wink.'}
        </div>}
        <DeviceVerifications flows={view.verifications} busy={busy} online={online} run={run} />
        {active ? <>
          {active.room.kind === 'group' && <p>{active.room.state === 'invited' ? `Invited by ${active.room.inviter}` :
            active.room.members.length > 0 ? active.room.members.join(', ') : undefined}</p>}
          {active.blocked && <p className="intro">Messages from blocked accounts are hidden. Sending is paused while a blocked account belongs to this conversation.</p>}
          {active.room.state === 'invited' && <div className="chat-actions">
            <button className="secondary" disabled={!online || busy} onClick={() => void run({ action: 'join', roomId: active.room.id })}>Accept invitation</button>
            <button className="secondary" disabled={!online || busy} onClick={() => void run({ action: 'decline', roomId: active.room.id })}>Decline invitation</button>
          </div>}
          {active.room.state === 'waiting' && <p className="intro">{active.room.kind === 'group' ?
            'Waiting for other group members to join.' : 'Waiting for your contact to accept the invitation.'}</p>}
          {active.room.state !== 'invited' && <div className="chat-security">
            {showTranscript && <details className="trust">
              <summary>{trustLabels[active.trust]}</summary>
              <ul>{active.devices.map(device => <li key={JSON.stringify([device.userId, device.id])}>
                <span>{device.userId} · {device.id}</span>
                {device.verified ? <strong>Verified</strong> : <button className="secondary" disabled={!online || busy}
                  onClick={() => void run({ action: 'verify', roomId: active.room.id, userId: device.userId, deviceId: device.id })}>Verify device</button>}
              </li>)}</ul>
            </details>}
            {peerId && !active.blocked && <button className="text-button" disabled={!online || busy} onClick={() => {
              if (window.confirm(`Block ${peerId}? Their messages will be hidden and future invitations blocked.`)) {
                void run({ action: 'block-sender', roomId, userId: peerId })
              }
            }}>Block contact</button>}
            {active.room.kind === 'group' && <button className="text-button" disabled={!online || busy} onClick={() => {
              if (window.confirm('Leave this group? You will need a new invitation to rejoin.')) void run({ action: 'leave', roomId })
            }}>Leave group</button>}
          </div>}
          {showTranscript && <>
            {active.moreHistory && <button className="text-button" disabled={!online || busy} onClick={() => void run({ action: 'history', roomId: active.room.id })}>Load earlier messages</button>}
            <form className="compose-row" onSubmit={event => void find(event)}>
              <input type="search" aria-label="Search loaded messages" placeholder="Search loaded messages"
                value={query} maxLength={120} onChange={event => { setQuery(event.target.value); setSearch(undefined) }} required />
              <button className="secondary" disabled={busy}><Search size={14} aria-hidden="true" />Search</button>
            </form>
            {matches && <div className="chat-actions">
              <p role="status">{matches.length} {matches.length === 1 ? 'match' : 'matches'} in loaded history</p>
              <button className="text-button" onClick={() => { setQuery(''); setSearch(undefined) }}>Clear search</button>
            </div>}
            <ol ref={timeline} className="chat-timeline" aria-label="Messages" role="log" onScroll={event => {
              const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
              timelineAtEnd.current = scrollHeight - scrollTop - clientHeight <= 2
            }}>
              {(matches ?? active.messages).map(message => {
                const own = message.sender === account.userId
                const canReply = message.state === 'sent' && message.body && message.id.startsWith('$')
                const referenced = active.messages.find(item => item.id === message.replyTo)
                return <li key={message.id} className={own ? 'own-message' : undefined}>
                  <div className="message-info message-byline">
                    <strong>{own ? 'You' : message.sender}</strong>
                    <time dateTime={new Date(message.time).toISOString()}>{new Date(message.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                  </div>
                  {message.replyTo && <blockquote>{referenced?.body || 'Earlier message'}</blockquote>}
                  {message.attachment ? <div className="chat-actions">
                    <span>{message.attachment.name} · {Math.ceil(message.attachment.size / 1024)} KB</span>
                    {message.state === 'sent' && <button className="secondary" disabled={busy || !online}
                      onClick={() => void run({ action: 'save-attachment', roomId, eventId: message.id })}>Save attachment</button>}
                  </div> : <p>{message.body || 'Waiting for the encryption key for this message.'}</p>}
                  <div className="message-info">
                    {message.edited && <span>Edited</span>}
                    {message.read && <span>Read</span>}
                    {message.unverified && <span>Unverified sender device</span>}
                    {message.state === 'sending' && <span>Sending…</span>}
                    {message.state === 'failed' && <>
                      <span>Delivery unconfirmed</span>
                      <button className="text-button" disabled={!canSend} onClick={async () => {
                        if (await run({ action: 'retry', roomId: active.room.id, peer: peerId, eventId: message.id, acknowledgedDevices: acknowledged ? trustKey : undefined })) setConsent('')
                      }}>Retry</button>
                    </>}
                    {canReply && <>
                      <button className="text-button" onClick={() => setTarget({ mode: 'reply', message })}>Reply</button>
                      {own && <button className="text-button" onClick={() => {
                        setTarget({ mode: 'edit', message })
                        setDraft(message.body ?? '')
                      }}>Edit</button>}
                    </>}
                    {own && message.state === 'sent' && <button className="text-button" disabled={!online || busy} onClick={() => {
                      if (window.confirm('Delete this message from the room? Others may already have a copy.')) {
                        if (target?.message.id === message.id) { setTarget(undefined); setDraft('') }
                        void run({ action: 'delete-message', roomId, eventId: message.id })
                      }
                    }}>Delete</button>}
                    {!own && message.id.startsWith('$') && <button className="text-button" disabled={!online || busy}
                      onClick={() => setReport(message)}>Report</button>}
                    {!own && active.room.kind === 'group' && <button className="text-button" disabled={!online || busy} onClick={() => {
                      if (window.confirm(`Block ${message.sender}? Sending to this group will pause while they belong to it.`)) {
                        void run({ action: 'block-sender', roomId, userId: message.sender })
                      }
                    }}>Block sender</button>}
                  </div>
                </li>
              })}
            </ol>
            {report && active.messages.some(message => message.id === report.id) && <form key={report.id} onSubmit={async event => {
              event.preventDefault()
              const fields = new FormData(event.currentTarget)
              const reason = fields.get('reason')
              if (typeof reason !== 'string' || !reason.trim()) return
              if (await run({ action: 'report', roomId, eventId: report.id, reason,
                excerpt: fields.get('excerpt') === 'on' ? report.body?.slice(0, 500) : undefined })) {
                setReport(undefined)
                setFeedback('Report sent to the homeserver.')
              }
            }}>
              <h2>Report message</h2>
              <p>The homeserver receives the message ID and the reason you enter.</p>
              <label>Reason<textarea name="reason" maxLength={400} rows={2} required /></label>
              {report.body && <>
                <label className="trust-consent"><input type="checkbox" name="excerpt" />Share this decrypted excerpt with the homeserver</label>
                <blockquote>{report.body.slice(0, 500)}</blockquote>
              </>}
              <div className="chat-actions">
                <button className="secondary" disabled={busy || !online}>Submit report</button>
                <button className="text-button" type="button" onClick={() => setReport(undefined)}>Cancel report</button>
              </div>
            </form>}
            <form className="composer" onSubmit={event => void send(event)}>
              {target && <div className="compose-context">
                <span>{target.mode === 'edit' ? 'Editing' : 'Replying to'} {target.message.body}</span>
                <button className="text-button" type="button" onClick={() => {
                  if (target.mode === 'edit') setDraft('')
                  setTarget(undefined)
                }}>Cancel</button>
              </div>}
              {active.trust === 'unverified' && <label className="trust-consent">
                <input type="checkbox" checked={acknowledged} onChange={event => setConsent(event.target.checked ? trustKey : '')} />
                Send this message to unverified devices
              </label>}
              <div className="chat-actions composer-toolbar" role="group" aria-label="Message tools">
                <button className="emoticon-toggle" type="button" aria-label="Emoticons" title="Emoticons"
                  disabled={busy} aria-expanded={showEmoticons} onClick={() => setShowEmoticons(!showEmoticons)}>
                  <span aria-hidden="true">🙂</span>
                </button>
                <button className="secondary" type="button" disabled={!canSend} onClick={() => fileInput.current?.click()}>
                  <Paperclip size={15} aria-hidden="true" />Attach file
                </button>
                <input type="file" hidden ref={fileInput} aria-label="Choose file" accept=".png,.jpg,.jpeg,.pdf,.txt" onChange={event => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  void attach(file)
                }} />
                {active.contact && <>
                  <button className="secondary" type="button" disabled={busy || !online || active.trust !== 'verified'}
                    onClick={() => void sendInteraction('nudge')}><Zap size={14} aria-hidden="true" />Nudge</button>
                  <button className="secondary" type="button" disabled={busy || !online || active.trust !== 'verified'}
                    onClick={() => void sendInteraction('wink')}><Sparkles size={14} aria-hidden="true" />Wink</button>
                </>}
              </div>
              {showEmoticons && <div className="chat-actions emoticons" role="group" aria-label="Emoticons">
                {emoticons.map(([name, symbol]) => <button key={name} className="secondary" type="button"
                  aria-label={'Insert ' + name.toLowerCase() + ' emoticon'} onClick={() => insertEmoticon(symbol)}>
                  <span className="emoticon-art" data-face={name.toLowerCase()} aria-hidden="true" />{symbol}
                </button>)}
              </div>}
              <div className="compose-row">
                <textarea ref={composer} aria-label="Message" rows={2} maxLength={4000} value={draft} placeholder="Write a message"
                  onChange={event => setDraft(event.target.value)} disabled={busy} />
                <button className="primary" disabled={!canSend || !draft.trim()}><Send size={15} />{target?.mode === 'edit' ? 'Save edit' : 'Send'}</button>
              </div>
              {lastReceived && <button className="text-button receipt-action" type="button" disabled={!online || busy || active.blocked}
                onClick={() => void run({ action: 'read', roomId: active.room.id, peer: peerId, eventId: lastReceived.id })}>
                Send read receipt
              </button>}
            </form>
          </>}
        </> : <div className="chat-empty">
          <LockKeyhole size={28} aria-hidden="true" />
          <h1>{opened ? 'Conversation unavailable' : 'Opening conversation…'}</h1>
          <p>{opened ? 'Messaging requires an eligible private encrypted room.' : 'Waiting for encrypted room state to sync.'}</p>
        </div>}
      </div>
      {active && <aside className="chat-portraits" aria-label="Participants">
        <figure>
          {peerId ? <ContactAvatar name={peerId} colour="teal" /> :
            <span className="avatar room-avatar" aria-hidden="true"><UsersRound size={30} /></span>}
          <figcaption title={remote}>{participantName}</figcaption>
        </figure>
        <figure>
          <ContactAvatar name={account.userId} colour="blue" />
          <figcaption title={account.userId}>You</figcaption>
        </figure>
      </aside>}
    </div>
    <p className="metadata">Your homeserver can see room membership, devices, message timing and size, and any read receipts you send.</p>
  </main>
}
