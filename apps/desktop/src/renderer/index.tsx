import { useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { LockKeyhole } from 'lucide-react'
import { localHomeserver, type Connection } from '../shared/protocol'
import type { InteractionKind, WindowScope } from '../shared/experience'
import { ContactWindow, ConversationWindow } from './conversations'
import { playAlert, useDesktopSettings } from './desktop'
import { useAccount } from './store'
import './style.css'

const connectionLabel: Record<Connection, string> = {
  syncing: 'Syncing with Matrix…',
  online: 'Connected to Matrix',
  reconnecting: 'Reconnecting to Matrix…',
  offline: 'Matrix connection unavailable'
}

function App(): React.JSX.Element {
  const { status, setStatus } = useAccount()
  const settings = useDesktopSettings()
  const [scope, setScope] = useState<WindowScope>()
  const [attention, setAttention] = useState<{ kind: InteractionKind; sequence: number }>()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [homeserver, setHomeserver] = useState('')
  const [localAccounts, setLocalAccounts] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [waiting, setWaiting] = useState(false)

  useEffect(() => {
    let active = true
    let updated = false
    const unsubscribe = window.messenger.onStatus(next => { updated = true; setStatus(next) })
    void window.messenger.status().then(next => {
      if (active && !updated) setStatus(next)
    }, () => {
      if (active && !updated) setStatus({ kind: 'error', message: 'Connection status is unavailable.' })
    })
    void window.messenger.scope().then(value => {
      if (!active) return
      setScope(value)
      if (value.kind === 'contacts') return window.messenger.capabilities().then(({ localAccounts: enabled }) => {
        if (active && enabled) {
          setLocalAccounts(true)
          setHomeserver(current => current || localHomeserver)
        }
      })
    }).catch(() => undefined)
    return () => { active = false; unsubscribe() }
  }, [setStatus])

  useEffect(() => {
    let timeout: number | undefined
    let sequence = 0
    const unsubscribe = window.messenger.onAttention(event => {
      if (event.visual && event.kind !== 'message') {
        setAttention({ kind: event.kind, sequence: ++sequence })
        window.clearTimeout(timeout)
        timeout = window.setTimeout(() => setAttention(undefined), 5000)
      }
      if (event.sound) playAlert(event.kind)
    })
    return () => { unsubscribe(); window.clearTimeout(timeout) }
  }, [])

  useEffect(() => {
    if (!settings.preferences.interactions) setAttention(undefined)
  }, [settings.preferences.interactions])

  async function submitCredentials(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setWaiting(true)
    setPassword('')
    const submit = registering ? window.messenger.register : window.messenger.login
    try { await submit({ username, password, homeserver }) }
    catch { setStatus({ kind: 'error', message: 'Could not start the account operation.' }) }
    finally { setWaiting(false) }
  }

  async function signOut(): Promise<void> {
    setWaiting(true)
    try {
      await window.messenger.logout()
      setRegistering(false)
    } catch {
      setStatus({ kind: 'error', message: 'Could not clear your saved session. Try again.', clearSavedSession: true })
    } finally { setWaiting(false) }
  }

  const signedIn = status.kind === 'signed-in'
  const showRecovery = status.kind === 'error' && status.clearSavedSession
  const connecting = status.kind === 'connecting'
  const connection = signedIn ? connectionLabel[status.connection] : connecting ? 'Connecting…' : 'Not connected'

  return <div className="app-shell">
    <header className="title-bar">
      <img className="brand-mark" src="/assets/messenger-mark.png" alt="" width={28} height={28} />
      <strong>Modern Messenger</strong>
    </header>
    {signedIn && scope?.kind === 'chat' ? <ConversationWindow {...status} roomId={scope.roomId}
      interaction={settings.preferences.interactions ? attention : undefined} /> :
      signedIn && scope?.kind === 'contacts' ? <ContactWindow {...status} signOut={signOut} settings={settings} /> :
      scope?.kind === 'chat' || !scope ? null : <main className="sign-in-window">
      <header className="desktop-scene sign-in-scene">
        <h1>{showRecovery ? 'Saved session' : registering ? 'Create a development account' : 'Sign in'}</h1>
      </header>
      <div className="sign-in-panel">
        {showRecovery ? <>
          <p className="error" role="alert">{status.message}</p>
          <button className="secondary" onClick={() => void signOut()} disabled={waiting}>Clear saved session</button>
        </> : <>
          <form onSubmit={event => void submitCredentials(event)}>
            <label htmlFor="server">Homeserver</label>
            <input id="server" type="url" value={homeserver} onChange={event => setHomeserver(event.target.value)} placeholder="https://matrix.example.org" required spellCheck={false} readOnly={registering} maxLength={300} />
            <label htmlFor="username">Username</label>
            <input id="username" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} required maxLength={128} />
            <label htmlFor="password">Password</label>
            <input id="password" type="password" autoComplete={registering ? 'new-password' : 'current-password'} value={password} onChange={event => setPassword(event.target.value)} required maxLength={1024} />
            <button type="submit" className="primary" disabled={waiting || connecting}><LockKeyhole size={15} />{registering ? 'Create account' : 'Sign in'}</button>
          </form>
          {status.kind === 'error' && <p className="error" role="alert">{status.message}</p>}
          {status.kind === 'signed-out' && status.notice && <p className="notice" role="status">{status.notice}</p>}
          {localAccounts && <button className="secondary account-mode" disabled={waiting || connecting} onClick={() => {
            if (!registering) setHomeserver(localHomeserver)
            setPassword('')
            setRegistering(!registering)
          }}>{registering ? 'Back to sign in' : 'Create a development account'}</button>}
        </>}
      </div>
    </main>}
    <div className="status-strip" role="status" data-connection={signedIn ? status.connection : connecting ? 'syncing' : 'offline'}>
      <span className="status-dot" aria-hidden="true" />{connection}
    </div>
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
