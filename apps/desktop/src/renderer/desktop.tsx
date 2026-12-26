import { useEffect, useState } from 'react'
import { defaultPreferences, type Attention, type DesktopCommand, type DesktopSettings, type Preferences } from '../shared/experience'

const initialSettings: DesktopSettings = { preferences: defaultPreferences, startup: 'unsupported', trayAvailable: false }

export function useDesktopSettings(): DesktopSettings {
  const [settings, setSettings] = useState(initialSettings)
  useEffect(() => {
    let active = true
    let updated = false
    const unsubscribe = window.messenger.onSettings(value => { updated = true; setSettings(value) })
    void window.messenger.settings().then(value => {
      if (active && !updated) setSettings(value)
    }, () => undefined)
    return () => { active = false; unsubscribe() }
  }, [])
  useEffect(() => {
    const { font, background, reducedMotion } = settings.preferences
    const root = document.documentElement
    root.dataset.font = font
    root.dataset.background = background
    root.dataset.motion = reducedMotion ? 'reduced' : 'system'
  }, [settings.preferences])
  return settings
}

type SwitchPreference = 'notifications' | 'sounds' | 'interactions' | 'reducedMotion' | 'keepInTray'
const switches: Array<[SwitchPreference, string]> = [
  ['notifications', 'Native notifications'],
  ['sounds', 'Play alert sounds'],
  ['interactions', 'Receive nudges and winks'],
  ['reducedMotion', 'Reduce motion'],
  ['keepInTray', 'Keep running in the tray when Contacts closes']
]

export function Settings({ settings }: { settings: DesktopSettings }): React.JSX.Element {
  const [pending, setPending] = useState<DesktopCommand>()
  const [error, setError] = useState('')
  const { startup, trayAvailable } = settings
  const preferences = pending?.action === 'preferences' ? { ...settings.preferences, ...pending.changes } : settings.preferences
  const startupChecked = pending?.action === 'startup' ? pending.enabled : startup === 'enabled' || startup === 'requires-approval'
  async function apply(input: DesktopCommand): Promise<void> {
    setError('')
    setPending(input)
    try { await window.messenger.desktop(input) }
    catch { setError('Could not apply the desktop setting.') }
    finally { setPending(undefined) }
  }
  function update(changes: Partial<Preferences>): void {
    void apply({ action: 'preferences', changes })
  }
  return <section className="desktop-settings social-card" aria-label="Desktop settings">
    <h2>Appearance</h2>
    <fieldset disabled={Boolean(pending)}>
      <div className="desktop-choice"><label htmlFor="desktop-background">Chat background</label>
        <select id="desktop-background" value={preferences.background} onChange={event => update({ background: event.target.value as Preferences['background'] })}>
          <option value="plain">Plain</option><option value="graph">Graph paper</option>
          <option value="wash">Colour wash</option><option value="harbour">Blue-hour coast</option>
        </select>
      </div>
      <div className="desktop-choice"><label htmlFor="desktop-font">Font</label>
        <select id="desktop-font" value={preferences.font} onChange={event => update({ font: event.target.value as Preferences['font'] })}>
          <option value="system">System</option><option value="serif">Serif</option><option value="mono">Monospace</option>
        </select>
      </div>
    </fieldset>
    <h2>Alerts and startup</h2>
    <fieldset disabled={Boolean(pending)}>
      {switches.map(([key, label]) => <label key={key} className="desktop-switch">
        <input type="checkbox" checked={preferences[key]} disabled={key === 'keepInTray' && !trayAvailable}
          onChange={event => update({ [key]: event.target.checked })} />{label}
      </label>)}
      <label className="desktop-switch">
        <input type="checkbox" checked={startupChecked} disabled={startup === 'unsupported'}
          onChange={event => void apply({ action: 'startup', enabled: event.target.checked })} />Launch at login
      </label>
      {startup === 'unsupported' && <p>Launch at login is available in installed desktop builds.</p>}
      {startup === 'requires-approval' && <p>Allow Modern Messenger in system login settings to finish enabling startup.</p>}
    </fieldset>
    {error && <p className="error" role="alert">{error}</p>}
  </section>
}

let audio: AudioContext | undefined

const alertSounds = {
  message: { taps: [0], duration: 0.085, attack: 0.006, startHz: 1560, endHz: 760, level: 0.18, resonance: 2.4 },
  nudge: { taps: [0, 0.073], duration: 0.055, attack: 0.004, startHz: 880, endHz: 380, level: 0.22, resonance: 2.1 },
  wink: { taps: [0], duration: 0.19, attack: 0.042, startHz: 900, endHz: 3300, level: 0.16, resonance: 1.7 }
} satisfies Record<Attention['kind'], {
  taps: number[]; duration: number; attack: number; startHz: number; endHz: number; level: number; resonance: number
}>

export function playAlert(kind: Attention['kind']): void {
  audio ??= new AudioContext()
  const context = audio
  const { taps, duration, attack, startHz, endHz, level, resonance } = alertSounds[kind]
  const now = context.currentTime
  const frames = Math.ceil(context.sampleRate * duration)
  const buffer = context.createBuffer(1, frames, context.sampleRate)
  const samples = buffer.getChannelData(0)
  for (let frame = 0; frame < frames; frame++) samples[frame] = Math.random() * 2 - 1
  for (const delay of taps) {
    const start = now + delay
    const source = context.createBufferSource()
    source.buffer = buffer
    const filter = context.createBiquadFilter()
    filter.type = 'bandpass'
    filter.Q.value = resonance
    filter.frequency.setValueAtTime(startHz, start)
    filter.frequency.exponentialRampToValueAtTime(endHz, start + duration)
    const gain = context.createGain()
    gain.gain.setValueAtTime(0, start)
    gain.gain.linearRampToValueAtTime(level, start + attack)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
    source.connect(filter).connect(gain).connect(context.destination)
    source.start(start)
  }
  void context.resume().catch(() => undefined)
}
