import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Ellipsis, MessagesSquare, Search, Star, UserPlus } from 'lucide-react'
import { avatarColours, socialModes, type SocialCommand, type SocialContact, type SocialResult, type SocialState, type SocialView } from '../shared/social'

export const presenceLabel = {
  available: 'Available', busy: 'Busy', away: 'Away', invisible: 'Invisible', offline: 'Offline'
}

const socialErrors: Record<Extract<SocialResult, { kind: 'error' }>['reason'], string> = {
  unavailable: 'Contacts are temporarily unavailable. Try again in a moment.',
  unsupported: 'This homeserver does not provide the Contacts feature.',
  request: 'Check the information and try again.',
  rate: 'Too many friend requests. Try again in a minute.',
  limit: 'This contact action reached a list limit.',
  conflict: 'Your presence changed on another device. Check the current setting and try again.'
}

export function useSocialState(): { state: SocialState; signInNotice: string } {
  const [state, setState] = useState<SocialState>({ kind: 'error', reason: 'unavailable' })
  const [signInNotice, setSignInNotice] = useState('')
  useEffect(() => {
    let mounted = true
    let receivedUpdate = false
    let previous: Map<string, string | null> | undefined
    let noticed: SocialContact[] = []
    let timer: number | undefined
    function update(next: SocialState): void {
      setState(next)
      if (next.kind !== 'view') {
        previous = undefined
        noticed = []
        window.clearTimeout(timer)
        setSignInNotice('')
        return
      }
      const joined = next.view.contacts.filter(contact => contact.onlineId && previous?.has(contact.id) &&
        previous.get(contact.id) !== contact.onlineId)
      previous = new Map(next.view.contacts.map(contact => [contact.id, contact.onlineId]))
      if (joined.length) {
        noticed = joined
        window.clearTimeout(timer)
        timer = window.setTimeout(() => { noticed = []; setSignInNotice('') }, 8000)
      }
      noticed = noticed.filter(contact => previous?.get(contact.id) === contact.onlineId)
      const first = noticed[0]
      setSignInNotice(first ? noticed.length === 1 ? (first.displayName || first.userId) + ' is online.'
        : noticed.length + ' contacts are online.' : '')
    }
    const unsubscribe = window.messenger.onSocialState(next => { receivedUpdate = true; update(next) })
    void window.messenger.social({ action: 'view' }).then(next => {
      if (mounted && !receivedUpdate && next.kind !== 'ok') update(next)
    }).catch(() => undefined)
    return () => { mounted = false; unsubscribe(); window.clearTimeout(timer) }
  }, [])
  return { state, signInNotice }
}

type RunSocial = (command: SocialCommand) => Promise<boolean>

export function ContactAvatar({ name, colour, presence }: {
  name: string; colour: SocialContact['avatar']; presence?: keyof typeof presenceLabel
}): React.JSX.Element {
  const initial = Array.from(name.replace(/^@/, ''))[0]?.toUpperCase() ?? '?'
  return <span className={`avatar contact-avatar avatar-${colour}`} aria-hidden="true">
    <span className="portrait-tile">
      <img src="/assets/portrait.webp" alt="" />
      <span className="portrait-initial">{initial}</span>
    </span>
    {presence && <span className="avatar-presence" data-presence={presence} />}
  </span>
}

function ContactRow({ contact, run, disabled, onChat }: {
  contact: SocialContact
  run: RunSocial
  disabled: boolean
  onChat: (id: string) => void
}): React.JSX.Element {
  const name = contact.displayName || contact.userId
  return <li className="contact-row">
    <div className="contact-identity">
      <ContactAvatar name={name} colour={contact.avatar} presence={contact.presence} />
      <button className="contact-person" type="button" title={contact.userId} aria-label={`Chat with ${name}`}
        aria-describedby={'presence-' + contact.id}
        disabled={disabled} onClick={() => onChat(contact.userId)}>
        <span className="contact-name">{name}</span>
        <small id={'presence-' + contact.id}>{presenceLabel[contact.presence]}{contact.statusText && ' · ' + contact.statusText}</small>
      </button>
      <button className="secondary favourite" type="button" aria-label={`Favourite ${name}`}
        aria-pressed={contact.favourite} disabled={disabled}
        onClick={() => void run({ action: 'favourite', id: contact.id, favourite: !contact.favourite })}>
        <Star size={14} fill={contact.favourite ? 'currentColor' : 'none'} aria-hidden="true" />
      </button>
    </div>
    <details className="contact-details">
      <summary aria-label={`Manage ${name}`} title={`Manage ${name}`}><Ellipsis size={15} aria-hidden="true" /></summary>
      <p className="contact-id">{contact.userId}</p>
      <form className="social-inline" key={contact.group} onSubmit={event => {
        event.preventDefault()
        const group = String(new FormData(event.currentTarget).get('group') ?? '')
        void run({ action: 'group', id: contact.id, group })
      }}>
        <label>Contact group<input name="group" maxLength={40} defaultValue={contact.group} /></label>
        <button className="secondary" disabled={disabled}>Save group</button>
      </form>
      <div className="chat-actions">
        <button className="text-button" disabled={disabled} onClick={() => void run({ action: 'remove', id: contact.id })}>Remove contact</button>
        <button className="text-button" disabled={disabled} onClick={() => void run({ action: 'block', userId: contact.userId })}>Block contact</button>
      </div>
    </details>
  </li>
}

function ContactGroups({ contacts, title, run, disabled, onChat }: {
  contacts: SocialContact[]
  title: string
  run: RunSocial
  disabled: boolean
  onChat: (id: string) => void
}): React.JSX.Element {
  const groups = new Map<string, SocialContact[]>()
  for (const contact of contacts) {
    const group = groups.get(contact.group) ?? []
    group.push(contact)
    groups.set(contact.group, group)
  }
  const sorted = [...groups].sort(([first], [second]) => first.localeCompare(second))
  return <section className="social-card social-list" aria-label={title}>
    <h2>{title} <span className="social-count">{contacts.length}</span></h2>
    {sorted.length === 0 && <p>No {title.toLowerCase()} contacts.</p>}
    {sorted.map(([group, members]) => <div key={group}>
      {group && <h3>{group}</h3>}
      <ul>{members.sort((first, second) => Number(second.favourite) - Number(first.favourite) ||
        (first.displayName || first.userId).localeCompare(second.displayName || second.userId))
        .map(contact => <ContactRow key={contact.id} contact={contact} run={run} disabled={disabled} onChat={onChat} />)}</ul>
    </div>)}
  </section>
}

function ProfileEditor({ profile, run, disabled }: {
  profile: SocialView['profile']
  run: RunSocial
  disabled: boolean
}): React.JSX.Element {
  return <details className="social-card">
    <summary>Edit profile</summary>
    <form key={JSON.stringify([profile.displayName, profile.statusText, profile.avatar])} onSubmit={event => {
      event.preventDefault()
      const fields = new FormData(event.currentTarget)
      const avatar = avatarColours.find(colour => colour === fields.get('avatar'))
      if (avatar) void run({
        action: 'profile', avatar, displayName: String(fields.get('displayName') ?? ''), statusText: String(fields.get('statusText') ?? '')
      })
    }}>
      <label>Display name<input name="displayName" maxLength={60} defaultValue={profile.displayName} /></label>
      <label>Personal status<input name="statusText" maxLength={140} defaultValue={profile.statusText} /></label>
      <label>Avatar colour<select name="avatar" defaultValue={profile.avatar}>
        {avatarColours.map(colour => <option key={colour} value={colour}>{colour[0]!.toUpperCase() + colour.slice(1)}</option>)}
      </select></label>
      <button className="secondary" disabled={disabled}>Save profile</button>
    </form>
  </details>
}

export function Contacts({ state, identity, onChat, onConversations, busy, command }: {
  state: SocialState
  identity: ReactNode
  onChat: (id: string) => void
  onConversations: () => void
  busy: boolean
  command: (input: SocialCommand) => Promise<SocialResult>
}): React.JSX.Element {
  const [code, setCode] = useState('')
  const [filter, setFilter] = useState('')
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>()
  const addContact = useRef<HTMLDetailsElement>(null)
  const query = filter.trim().toLowerCase()
  const contacts = state.kind === 'view' ? state.view.contacts.filter(contact =>
    contact.displayName.toLowerCase().includes(query) || contact.userId.toLowerCase().includes(query)) : []
  const favourites = contacts.filter(contact => contact.favourite)

  async function run(input: SocialCommand): Promise<boolean> {
    setFeedback(undefined)
    try {
      const result = await command(input)
      if (result.kind === 'error') {
        setFeedback({ text: socialErrors[result.reason], error: true })
        return false
      }
      return true
    } catch {
      setFeedback({ text: socialErrors.unavailable, error: true })
      return false
    }
  }

  async function submitCode(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (await run({ action: 'request', code: code.trim() })) {
      setCode('')
      setFeedback({ text: 'Request submitted. Your contacts will update if the recipient accepts.', error: false })
    }
  }

  return <div className="contacts-panel">
    <h1 className="sr-only">Contacts</h1>
    <header className="profile">
      {identity}
      {state.kind === 'view' && <div className="presence-picker">
        <label htmlFor="my-presence" className="sr-only">Your presence</label>
        <span className="status-dot" data-presence={state.view.profile.mode} aria-hidden="true" />
        <select id="my-presence" className="presence-select" value={state.view.profile.mode} disabled={busy}
          aria-describedby={state.view.profile.mode === 'invisible' ? 'invisible-description' : undefined}
          onChange={event => {
            const mode = socialModes.find(value => value === event.target.value)
            if (mode) void run({ action: 'presence', mode, version: state.view.profile.modeVersion })
          }}>
          {socialModes.map(mode => <option key={mode} value={mode}>{presenceLabel[mode]}</option>)}
        </select>
      </div>}
    </header>
    <div className="contacts-actions">
      {state.kind === 'view' && <div className="contact-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label="Find a contact" placeholder="Find a contact" maxLength={255}
          value={filter} onChange={event => setFilter(event.target.value)} />
      </div>}
      <button className="secondary chats-shortcut" type="button" onClick={onConversations}>
        <MessagesSquare size={14} aria-hidden="true" />Chats
      </button>
      {state.kind === 'view' && <button className="secondary" type="button" aria-label="Add contact" title="Add contact" onClick={() => {
        const panel = addContact.current
        if (panel) {
          panel.open = true
          panel.querySelector('summary')?.focus()
        }
      }}><UserPlus size={15} aria-hidden="true" /></button>}
    </div>
    {feedback && <p className={feedback.error ? 'error' : 'notice'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {state.kind === 'error' ? <p className="intro">{socialErrors[state.reason]}</p> : <>
      {state.view.profile.mode === 'invisible' && <p className="presence-note" id="invisible-description">
        Invisible applies to all your devices. Contacts see you as offline. Messages and read receipts can still show activity.
      </p>}
      {query && contacts.length === 0 ? <p className="notice" role="status">No matching contacts.</p> : <div className="buddy-list">
        {favourites.length > 0 && <section className="favourite-chats" aria-label="Favourites">
          <h2><Star size={13} aria-hidden="true" />Favourites <span className="social-count">{favourites.length}</span></h2>
          <ul>
            {favourites.map(contact => <li key={contact.id}>
              <button type="button" disabled={busy} title={contact.userId} onClick={() => onChat(contact.userId)}>
                <span className="status-dot" data-presence={contact.presence} aria-hidden="true" />
                <span>{contact.displayName || contact.userId}</span>
              </button>
            </li>)}
          </ul>
        </section>}
        <ContactGroups title="Online" contacts={contacts.filter(contact => contact.presence !== 'offline')}
          run={run} disabled={busy} onChat={onChat} />
        <ContactGroups title="Offline" contacts={contacts.filter(contact => contact.presence === 'offline')}
          run={run} disabled={busy} onChat={onChat} />
      </div>}
      {state.view.incoming.length > 0 && <section className="social-card social-list" aria-label="Friend requests">
        <h2>Friend requests</h2>
        <ul>{state.view.incoming.map(request => <li className="contact-row" key={request.id}>
          <strong>{request.userId}</strong>
          <div className="chat-actions">
            <button className="secondary" disabled={busy} onClick={() => void run({ action: 'accept', id: request.id })}>Accept</button>
            <button className="secondary" disabled={busy} onClick={() => void run({ action: 'decline', id: request.id })}>Decline</button>
            <button className="text-button" disabled={busy} onClick={() => void run({ action: 'block', userId: request.userId })}>Block</button>
          </div>
        </li>)}</ul>
      </section>}
      <details className="social-card" ref={addContact}>
        <summary><UserPlus size={15} aria-hidden="true" />Add a contact</summary>
        <form className="social-inline" onSubmit={event => void submitCode(event)}>
          <label>Friend code<input aria-label="Friend code" value={code} onChange={event => setCode(event.target.value)}
            spellCheck={false} maxLength={32} minLength={24} required autoComplete="off" /></label>
          <button className="secondary" disabled={busy}>Send friend request</button>
        </form>
        {state.view.code ? <div className="social-inline">
          <label>Your single-use code<input value={state.view.code} readOnly onFocus={event => event.currentTarget.select()} /></label>
          <button className="secondary" disabled={busy} onClick={() => {
            const current = state.view.code
            if (current) void run({ action: 'revoke-code', code: current })
          }}>Revoke code</button>
        </div> : <button className="text-button" disabled={busy} onClick={() => void run({ action: 'create-code' })}>Create my friend code</button>}
      </details>
      <ProfileEditor profile={state.view.profile} run={run} disabled={busy} />
      {state.view.blocked.length > 0 && <details className="social-card social-list">
        <summary>Blocked accounts</summary>
        <ul>{state.view.blocked.map(userId => <li className="contact-row" key={userId}>
          <span>{userId}</span>
          <button className="text-button" disabled={busy} onClick={() => void run({ action: 'unblock', userId })}>Unblock</button>
        </li>)}</ul>
      </details>}
    </>}
  </div>
}
