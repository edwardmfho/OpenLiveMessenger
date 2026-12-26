import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { RecoveryCommand, RecoveryResult } from '../shared/recovery'
import { DeviceVerifications } from './verifications'

const messages: Record<Extract<RecoveryResult, { kind: 'error' }>['reason'], string> = {
  unavailable: 'Could not complete the security operation. Check the connection and try again.',
  existing: 'This account already has encryption settings. Use its recovery key or verify with an existing device.',
  missing: 'A usable backup is unavailable. History may be lost if no device still has its keys.',
  key: 'The key could not unlock this backup. Use the recovery key it was created with, or verify with a trusted device.',
  auth: 'The homeserver rejected the password or requires an authentication method this app cannot complete.',
  device: 'That device or verification request is unavailable.',
  expired: 'The setup key expired. Check the backup status before starting a new setup.'
}

const backupLabels = {
  off: 'Encrypted key backup is off.',
  locked: 'An encrypted backup exists. Unlock it to recover history.',
  ready: 'This device has the backup key.',
  incomplete: 'Backup setup is incomplete. You may need a device that has the keys.'
}

type View = Extract<RecoveryResult, { kind: 'view' }>

export function AccountSecurity({ online }: { online: boolean }): React.JSX.Element {
  const [view, setView] = useState<View>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [setup, setSetup] = useState<{ key: string; reset: boolean }>()
  const [revealKey, setRevealKey] = useState(false)
  const [recovering, setRecovering] = useState('')
  const [lostKey, setLostKey] = useState(false)
  const [device, setDevice] = useState<{ id: string; mode: 'rename' | 'revoke'; name: string }>()
  const running = useRef(false)
  const refreshing = useRef<Promise<unknown>>(Promise.resolve())

  useEffect(() => {
    if (!online) return
    let mounted = true
    let timer: number | undefined
    const refresh = (): void => {
      if (running.current) {
        timer = window.setTimeout(refresh, 1000)
        return
      }
      refreshing.current = window.messenger.recovery({ action: 'view' }).then(result => {
        if (mounted && result.kind === 'view') setView(result)
      }).catch(() => undefined).finally(() => {
        if (mounted) timer = window.setTimeout(refresh, 1800)
      })
    }
    refresh()
    return () => { mounted = false; window.clearTimeout(timer) }
  }, [online])

  async function run(input: RecoveryCommand): Promise<boolean> {
    if (running.current || !online) return false
    running.current = true
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      await refreshing.current
      const result = await window.messenger.recovery(input)
      if (result.kind === 'error') {
        setFailure(messages[result.reason])
        return false
      }
      if (result.kind === 'key') {
        setRevealKey(false)
        setSetup({ key: result.key, reset: input.action === 'prepare-reset' })
      }
      if (result.kind === 'restored') {
        setNotice(result.total ? `Imported ${result.imported} of ${result.total} backed-up keys. Open a conversation to check its history.` :
          'The backup contains no message keys yet. History without keys remains unreadable.')
      }
      if (result.kind === 'ok' && input.action === 'confirm') {
        setSetup(undefined)
        setLostKey(false)
        setNotice('Encrypted backup is enabled. Keep the recovery key somewhere safe.')
      }
      if (input.action !== 'verification' && input.action !== 'prepare' && input.action !== 'prepare-reset') {
        const next = await window.messenger.recovery({ action: 'view' })
        if (next.kind === 'view') setView(next)
      }
      return true
    } catch {
      setFailure(messages.unavailable)
      return false
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  function confirmBackup(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const password = fields.get('backup-password')
    if (typeof password !== 'string' || fields.get('saved') !== 'on') return
    form.reset()
    void run({ action: 'confirm', password, savedKey: true })
  }

  return <section aria-label="Account security">
    <h2>Encryption and devices</h2>
    {notice && <p role="status">{notice}</p>}
    {failure && <p className="error" role="alert">{failure}</p>}
    {!online && <p>Connect to Matrix to manage recovery or devices.</p>}
    {online && !view && <p>Loading devices and backup status…</p>}
    {view && <>
      <h3>Message recovery</h3>
      <p>{backupLabels[view.backup]}</p>
      {!setup && view.backup === 'off' && <button className="secondary" disabled={busy || !online}
        onClick={() => void run({ action: 'prepare' })}>Set up encrypted backup</button>}
      {setup ? <form onSubmit={confirmBackup}>
        <p>{setup.reset ? 'Resetting removes the previous backup and changes your Matrix identity. Contacts may need to verify you again.' :
          'Store this recovery key somewhere safe. You will need it on a new device if no verified device can share keys.'}</p>
        <label htmlFor="generated-key">New recovery key</label>
        <input id="generated-key" type={revealKey ? 'text' : 'password'} value={setup.key} readOnly spellCheck={false} autoComplete="off" />
        <button className="text-button" type="button" aria-controls="generated-key" aria-pressed={revealKey}
          onClick={() => setRevealKey(!revealKey)}>{revealKey ? 'Hide recovery key' : 'Show recovery key'}</button>
        <label className="trust-consent"><input name="saved" type="checkbox" required />I saved this recovery key</label>
        <label htmlFor="backup-password">Account password</label>
        <input id="backup-password" name="backup-password" type="password" autoComplete="current-password" maxLength={1024} required />
        <div className="chat-actions">
          <button className="primary" disabled={busy || !online}>{setup.reset ? 'Reset encryption and start backup' : 'Enable encrypted backup'}</button>
          <button className="secondary" type="button" disabled={busy} onClick={() => { setSetup(undefined); void run({ action: 'cancel' }) }}>Cancel</button>
        </div>
      </form> : view.backup !== 'off' && <>
        <form onSubmit={event => {
          event.preventDefault()
          const key = recovering.trim()
          setRecovering('')
          void run({ action: 'recover', key })
        }}>
          <label htmlFor="existing-key">Recovery key</label>
          <div className="compose-row">
            <input id="existing-key" type="password" autoComplete="off" spellCheck={false} minLength={40} maxLength={128}
              value={recovering} onChange={event => setRecovering(event.target.value)} required />
            <button className="secondary" disabled={busy || !online}>Restore history</button>
          </div>
        </form>
        <div className="chat-actions">
          <button className="secondary" disabled={busy || !online || view.backup !== 'ready'}
            onClick={() => void run({ action: 'restore-verified' })}>Restore with this device’s key</button>
          <button className="text-button" aria-expanded={lostKey} onClick={() => setLostKey(!lostKey)}>I lost my recovery key</button>
        </div>
        {lostKey && <>
          <p>Try verification with a device you still control. If no device has the keys, older messages can stay unreadable even after you reset encryption.</p>
          <button className="secondary" disabled={busy || !online} onClick={() => void run({ action: 'prepare-reset' })}>Prepare an encryption reset</button>
        </>}
      </>}
      <h3>Signed-in devices</h3>
      <ul className="security-devices">{view.devices.map(item => <li key={item.id}>
        <strong>{item.name || item.id}</strong>
        <p>{item.name ? item.id + ' · ' : ''}{item.current ? 'This device · ' : ''}{item.verified ? 'Verified' : 'Unverified'}</p>
        <div className="chat-actions">
          <button className="text-button" disabled={busy || !online} onClick={() => setDevice({ id: item.id, mode: 'rename', name: item.name })}>Rename</button>
          {!item.current && <>
            <button className="text-button" disabled={busy || !online} onClick={() => void run({ action: 'verify', deviceId: item.id })}>Verify device</button>
            <button className="text-button" disabled={busy || !online} onClick={() => setDevice({ id: item.id, mode: 'revoke', name: item.name })}>Revoke device</button>
          </>}
        </div>
        {device?.id === item.id && <form key={device.mode} onSubmit={async event => {
          event.preventDefault()
          const form = event.currentTarget
          const fields = new FormData(form)
          const value = fields.get('value')
          form.reset()
          if (typeof value !== 'string') return
          const input: RecoveryCommand = device.mode === 'rename' ? { action: 'rename', deviceId: item.id, name: value } :
            { action: 'revoke', deviceId: item.id, password: value }
          if (await run(input)) setDevice(undefined)
        }}>
          {device.mode === 'rename' ? <label>Device name<input name="value" defaultValue={device.name} maxLength={80} required /></label> : <>
            <p>This signs the device out of the homeserver. It can retain anything already saved to it.</p>
            <label>Account password<input name="value" type="password" autoComplete="current-password" maxLength={1024} required /></label>
          </>}
          <div className="chat-actions">
            <button className="secondary" disabled={busy || !online}>{device.mode === 'rename' ? 'Save name' : 'Confirm revocation'}</button>
            <button className="text-button" type="button" onClick={() => setDevice(undefined)}>Cancel</button>
          </div>
        </form>}
      </li>)}</ul>
      <DeviceVerifications flows={view.verifications} busy={busy} online={online} run={run} />
    </>}
  </section>
}
