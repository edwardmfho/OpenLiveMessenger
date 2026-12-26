import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { app } from 'electron'
import { z } from 'zod'
import { defaultPreferences, preferencesSchema, type DesktopSettings, type Preferences } from '../shared/experience'

const storedPreferencesSchema = preferencesSchema.extend({ theme: z.enum(['system', 'light', 'dark']).optional() })
  .transform(({ theme: _legacyTheme, ...preferences }) => preferences)

function preferencesPath(): string {
  return join(app.getPath('userData'), 'desktop-preferences.json')
}

export function loadPreferences(): Preferences {
  try {
    return storedPreferencesSchema.parse(JSON.parse(readFileSync(preferencesPath(), 'utf8')))
  } catch {
    return defaultPreferences
  }
}

function writeAtomic(path: string, value: string): void {
  const temporary = path + '.' + randomUUID()
  try {
    writeFileSync(temporary, value, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function savePreferences(preferences: Preferences): void {
  writeAtomic(preferencesPath(), JSON.stringify(preferences) + '\n')
}

function linuxEntry(): { path: string; contents: string } {
  // AppImage supplies the stable launcher path. Its running executable is on a temporary mount.
  const executable = process.env.APPIMAGE || process.execPath
  if (!isAbsolute(executable) || /[\u0000-\u001f\u007f]/u.test(executable)) throw new Error('Invalid startup executable')
  const config = process.env.XDG_CONFIG_HOME
  const path = join(config && isAbsolute(config) ? config : join(app.getPath('home'), '.config'),
    'autostart', 'org.openlivemessenger.desktop')
  const escaped = executable.replaceAll('%', '%%').replace(/["\x60$\\]/gu, '\\$&').replaceAll('\\', '\\\\')
  return { path, contents: ['[Desktop Entry]', 'Type=Application', 'Name=Modern Messenger', 'Exec="' + escaped + '"', 'Terminal=false', ''].join('\n') }
}

export function startupStatus(): DesktopSettings['startup'] {
  if (!app.isPackaged) return 'unsupported'
  if (process.platform === 'linux') {
    try {
      const { path, contents } = linuxEntry()
      return readFileSync(path, 'utf8') === contents ? 'enabled' : 'disabled'
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'disabled' : 'unsupported'
    }
  }
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const state = app.getLoginItemSettings()
    if (state.status === 'requires-approval') return 'requires-approval'
    return state.openAtLogin ? 'enabled' : 'disabled'
  }
  return 'unsupported'
}

export function setStartup(enabled: boolean): void {
  if (startupStatus() === 'unsupported') throw new Error('Startup is unavailable')
  if (process.platform === 'linux') {
    const { path, contents } = linuxEntry()
    if (enabled) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      writeAtomic(path, contents)
    } else rmSync(path, { force: true })
  } else {
    app.setLoginItemSettings({ openAtLogin: enabled })
  }
  const state = startupStatus()
  if (state !== (enabled ? 'enabled' : 'disabled') && !(enabled && state === 'requires-approval')) {
    throw new Error('The system did not apply the startup setting')
  }
}
