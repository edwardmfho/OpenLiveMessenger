import { randomUUID } from 'node:crypto'
import { open, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, Notification, protocol, session, Tray, type Session } from 'electron'
import {
  connectionSchema, credentialsSchema, localHomeserver, replyEnvelopeSchema, validateHomeserver,
  type Connection, type SessionCommand, type SessionReply, type Status
} from '../shared/protocol'
import { incomingAttentionSchema, messagingCommandSchema, roomIdSchema, roomParticipants, type IncomingAttention, type MessagingCommand, type MessagingResult } from '../shared/messaging'
import { socialCommandSchema, socialResultSchema, type SocialResult, type SocialState } from '../shared/social'
import { recoveryCommandSchema, type RecoveryResult } from '../shared/recovery'
import { defaultPreferences, desktopCommandSchema, isFreshAttention, preferencesSchema, type DesktopSettings, type WindowScope } from '../shared/experience'
import { loadPreferences, savePreferences, setStartup, startupStatus } from './preferences'
import { messengerIcon } from './tray-icon'
import { isSessionRequest, isTrustedSender, rendererAssetPath } from './security'
import { startUpdates } from './updates'
import { clearSession, createStorageKey, loadSession, requireProtectedStorage, saveSession } from './storage'

const rendererDirectory = join(__dirname, '../renderer')
const uiPage = 'messenger://index/index.html'
const accountPage = 'messenger://session/session.html'
const legacyAccountPage = pathToFileURL(join(rendererDirectory, 'session.html')).href
const sandboxed = { sandbox: true, contextIsolation: true, nodeIntegration: false }
const development = !app.isPackaged
const accountErrors: Record<Extract<SessionReply, { type: 'failure' }>['reason'], string> = {
  login: 'Sign-in failed. Check your username, password and server connection.',
  register: 'Account creation failed. Check the local server, username availability, and password.',
  'active-session': 'Sign out before changing accounts.',
  'restricted-registration': 'Account creation is available on the local development homeserver.',
  storage: 'Could not open a protected Matrix session. Check your connection and local storage.'
}

let window: BrowserWindow | null = null
const chats = new Map<string, { window: BrowserWindow; verifications: Set<string> }>()
let tray: Tray | undefined
let preferences = defaultPreferences
let startup: DesktopSettings['startup'] = 'unsupported'
let quitting = false
let lastAlertAt = 0
let notification: Notification | undefined
let notificationTimer: ReturnType<typeof setTimeout> | undefined
let viewPending: Promise<SessionReply> | undefined
let sessionWindow: BrowserWindow | null = null
let sessionPage = accountPage
let homeserverOrigin: string | null = null
let status: Status = { kind: 'connecting' }
let connection: Connection = 'syncing'
let busy = true
let sessionBusy = false
let socialState: SocialState = { kind: 'error', reason: 'unavailable' }
let pending: { id: string; finish: (reply?: SessionReply) => void } | undefined

protocol.registerSchemesAsPrivileged([{ scheme: 'messenger', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true
} }])

function setStatus(next: Status): Status {
  status = next
  if (next.kind !== 'signed-in') {
    dismissNotification()
    for (const chat of chats.values()) chat.window.destroy()
  }
  for (const target of uiWindows()) target.webContents.send('account:status', status)
  return status
}

function trustedSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, owner: BrowserWindow | null, page: string): boolean {
  return Boolean(owner && !owner.isDestroyed() && isTrustedSender(event.sender, event.senderFrame, owner, page))
}

function requireMainWindow(event: Electron.IpcMainInvokeEvent): void {
  if (!trustedSender(event, window, uiPage)) throw new Error('Unauthorised window')
}

function uiWindows(): BrowserWindow[] {
  return [window, ...[...chats.values()].map(chat => chat.window)].filter(
    (target): target is BrowserWindow => Boolean(target && !target.isDestroyed())
  )
}

function uiScope(event: Electron.IpcMainInvokeEvent): WindowScope {
  if (trustedSender(event, window, uiPage)) return { kind: 'contacts' }
  for (const [roomId, chat] of chats) {
    if (trustedSender(event, chat.window, uiPage)) return { kind: 'chat', roomId }
  }
  throw new Error('Unauthorised window')
}

function showWindow(target: BrowserWindow): void {
  if (target.isDestroyed()) return
  if (target.isMinimized()) target.restore()
  target.show()
  target.focus()
}

function quitIfNoUi(): void {
  if (!quitting && !window && chats.size === 0) app.quit()
}

function visibleWindow(kind: 'contacts' | 'chat'): BrowserWindow {
  const target = new BrowserWindow({
    width: kind === 'contacts' ? 364 : 572, height: kind === 'contacts' ? 660 : 540, minWidth: 340, minHeight: 460, show: false,
    title: kind === 'contacts' ? 'Modern Messenger' : 'Conversation — Modern Messenger',
    icon: messengerIcon(),
    webPreferences: {
      ...sandboxed, preload: join(__dirname, '../preload/index.cjs'), autoplayPolicy: 'no-user-gesture-required'
    }
  })
  harden(target)
  return target
}

function showContacts(): BrowserWindow {
  if (!window || window.isDestroyed()) {
    window = visibleWindow('contacts')
    window.on('close', event => {
      if (quitting || !tray || !preferences.keepInTray || status.kind !== 'signed-in') return
      event.preventDefault()
      window?.hide()
    })
    window.on('closed', () => { window = null; quitIfNoUi() })
    const target = window
    void target.loadURL(uiPage).then(() => showWindow(target)).catch(() => { if (!target.isDestroyed()) target.destroy() })
  } else showWindow(window)
  return window
}

function showChat(roomId: string): boolean {
  if (status.kind !== 'signed-in' || busy || quitting) return false
  const existing = chats.get(roomId)
  if (existing) {
    showWindow(existing.window)
    return true
  }
  if (chats.size >= 12) return false
  const target = visibleWindow('chat')
  chats.set(roomId, { window: target, verifications: new Set() })
  target.on('closed', () => {
    chats.delete(roomId)
    quitIfNoUi()
  })
  void target.loadURL(uiPage).then(() => showWindow(target)).catch(() => { if (!target.isDestroyed()) target.destroy() })
  return true
}

function settings(): DesktopSettings {
  return { preferences, trayAvailable: Boolean(tray), startup }
}

function dismissNotification(): void {
  clearTimeout(notificationTimer)
  const previous = notification
  notification = undefined
  previous?.close()
}

function isBlocked(peer: string): boolean {
  return socialState.kind === 'view' && socialState.view.blocked.includes(peer)
}

function isContact(peer: string): boolean {
  return socialState.kind === 'view' && socialState.view.contacts.some(contact => contact.userId === peer)
}

function receiveAttention(event: IncomingAttention): void {
  if (status.kind !== 'signed-in' || connection !== 'online' || quitting || !isFreshAttention(event.time, Date.now()) ||
      isBlocked(event.peer) || (event.kind !== 'message' && (!preferences.interactions || !isContact(event.peer)))) return
  const chat = chats.get(event.roomId)?.window
  const now = Date.now()
  const allowAlert = now - lastAlertAt >= 3000
  const sound = allowAlert && preferences.sounds
  const target = chat ?? window ?? uiWindows()[0]
  if (target && (sound || (chat && event.kind !== 'message'))) {
    target.webContents.send('desktop:attention', { kind: event.kind, visual: Boolean(chat), sound })
  }
  if (allowAlert && (sound || preferences.notifications)) lastAlertAt = now
  if (!allowAlert || chat?.isFocused() || !preferences.notifications || !Notification.isSupported()) return
  dismissNotification()
  const current = new Notification({
    title: 'Modern Messenger',
    body: event.kind === 'message' ? 'New encrypted message' : 'New encrypted chat interaction',
    silent: true, icon: messengerIcon()
  })
  const owner = sessionWindow
  notification = current
  current.on('click', () => {
    if (owner === sessionWindow && !isBlocked(event.peer) &&
        (event.kind === 'message' || (preferences.interactions && isContact(event.peer)))) {
      void openKnownChat(event.roomId)
    }
  })
  current.show()
  notificationTimer = setTimeout(dismissNotification, 15000)
}

async function openKnownChat(roomId: string): Promise<boolean> {
  if (status.kind !== 'signed-in' || busy || sessionBusy) return false
  sessionBusy = true
  try {
    await viewPending
    const reply = await command({ type: 'messaging', input: { action: 'view' } })
    return reply.type === 'messaging' && reply.result.kind === 'view' &&
      reply.result.view.rooms.some(room => room.id === roomId) && showChat(roomId)
  } catch {
    return false
  } finally {
    sessionBusy = false
  }
}

function permittedMessaging(scope: WindowScope, input: MessagingCommand): boolean {
  const creating = input.action === 'create' || input.action === 'create-group'
  if (scope.kind === 'contacts') return creating || input.action === 'search-rooms' || (input.action === 'view' && input.roomId === undefined)
  if (creating || input.action === 'search-rooms') return false
  if (input.action === 'verification') return chats.get(scope.roomId)?.verifications.has(input.id) === true
  return input.roomId === scope.roomId
}

async function readMessaging(scope: WindowScope, input: Extract<MessagingCommand, { action: 'view' }>): Promise<MessagingResult> {
  const unavailable = { kind: 'error', reason: 'unavailable' } as const
  if (viewPending) return unavailable
  try {
    viewPending = command({ type: 'messaging', input })
    const reply = await viewPending
    if (reply.type !== 'messaging') return unavailable
    const result = reply.result
    if (result.kind !== 'view') return result
    if (scope.kind === 'contacts') return { kind: 'view', view: { rooms: result.view.rooms, verifications: [] } }
    const chat = chats.get(scope.roomId)
    if (!chat || status.kind !== 'signed-in') return unavailable
    const selected = result.view.selected?.room.id === scope.roomId ? result.view.selected : undefined
    const peers = selected?.room.state === 'joined' ? roomParticipants(selected.room) : []
    const userId = status.account.userId
    const verifications = peers.length ? result.view.verifications.filter(
      flow => peers.includes(flow.userId) || flow.userId === userId
    ) : []
    chat.verifications = new Set(verifications.map(flow => flow.id))
    return { kind: 'view', view: { rooms: [], selected, verifications } }
  } catch {
    return unavailable
  } finally {
    viewPending = undefined
  }
}

function registerPage(partition: Session, page: 'index' | 'session'): void {
  partition.protocol.handle('messenger', request => {
    const asset = rendererAssetPath(request.url, page)
    if (request.method !== 'GET' || !asset) return new Response(null, { status: 404 })
    return net.fetch(pathToFileURL(join(rendererDirectory, asset)).href)
  })
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  partition.setPermissionCheckHandler(() => false)
}

function harden(target: BrowserWindow): void {
  target.webContents.on('will-frame-navigate', event => event.preventDefault())
  target.webContents.on('will-redirect', event => event.preventDefault())
  target.webContents.on('will-attach-webview', event => event.preventDefault())
  target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
}

function sessionPartition(): Session {
  return session.fromPartition('persist:matrix-session')
}

function closeSessionWindow(): void {
  const owner = sessionWindow
  sessionWindow = null
  homeserverOrigin = null
  socialState = { kind: 'error', reason: 'unavailable' }
  pending?.finish()
  if (owner && !owner.isDestroyed()) owner.destroy()
}

async function openSessionWindow(homeserver: string, legacy = false): Promise<void> {
  sessionPage = legacy ? legacyAccountPage : accountPage
  homeserverOrigin = homeserver
  connection = 'syncing'
  const owner = new BrowserWindow({ show: false, webPreferences: {
    ...sandboxed, preload: join(__dirname, '../preload/session.cjs'),
    session: sessionPartition(), backgroundThrottling: false
  } })
  sessionWindow = owner
  harden(owner)
  owner.on('closed', () => {
    if (sessionWindow !== owner) return
    closeSessionWindow()
    reportSessionStopped()
  })
  owner.webContents.on('render-process-gone', () => {
    if (!owner.isDestroyed()) owner.destroy()
  })
  await owner.loadURL(sessionPage)
}

function reportSessionStopped(): void {
  if (status.kind === 'signed-in') {
    setStatus({ kind: 'error', message: 'The protected Matrix session stopped. Check your keyring and local storage, then restart.', clearSavedSession: true })
  }
}

function command(input: SessionCommand): Promise<SessionReply> {
  const owner = sessionWindow
  if (!owner || owner.isDestroyed() || pending) return Promise.reject(new Error('The session is unavailable'))
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const extended = input.type === 'recovery' || (input.type === 'messaging' && input.input.action === 'attach')
    const timer = setTimeout(() => { closeSessionWindow(); reportSessionStopped() }, extended ? 120000 : 30000)
    pending = { id, finish: reply => {
      clearTimeout(timer)
      pending = undefined
      if (reply) resolve(reply)
      else reject(new Error('The session stopped responding'))
    } }
    try {
      owner.webContents.send('session:command', { id, command: input })
    } catch {
      closeSessionWindow()
    }
  })
}

async function restore(): Promise<void> {
  try {
    const saved = await loadSession()
    if (!saved) {
      setStatus({ kind: 'signed-out' })
      return
    }
    const homeserver = validateHomeserver(saved.account.homeserver, development)
    await openSessionWindow(homeserver, saved.storeVersion === undefined)
    const result = await command({ ...saved, type: 'restore', development })
    if (result.type !== 'restored') throw new Error('Session restore failed')
    if (!saved.deviceFingerprint) await saveSession({ ...saved, deviceFingerprint: result.deviceFingerprint })
    if (!sessionWindow) throw new Error('The session stopped')
    setStatus({ kind: 'signed-in', account: { ...saved.account, homeserver }, connection })
  } catch {
    closeSessionWindow()
    setStatus({ kind: 'error', message: 'Could not restore your saved session. Check the connection and system keyring, then restart, or clear the saved session.', clearSavedSession: true })
  } finally {
    busy = false
  }
}

async function authenticate(type: 'login' | 'register', raw: unknown): Promise<Status> {
  if (busy || status.kind === 'signed-in' || (status.kind === 'error' && status.clearSavedSession)) {
    throw new Error('Finish the current account session first')
  }
  const parsed = credentialsSchema.safeParse(raw)
  if (!parsed.success) return setStatus({ kind: 'error', message: 'Check the homeserver, username, and password fields.' })
  let homeserver: string
  try {
    homeserver = validateHomeserver(parsed.data.homeserver, development)
    if (type === 'register' && (!development || homeserver !== localHomeserver)) {
      return setStatus({ kind: 'error', message: 'Account creation is available on the local development homeserver.' })
    }
    requireProtectedStorage()
  } catch (error) {
    return setStatus({ kind: 'error', message: error instanceof Error ? error.message : 'Secure credential storage is unavailable.' })
  }
  busy = true
  setStatus({ kind: 'connecting' })
  let saved = false
  try {
    const storageKey = createStorageKey()
    await openSessionWindow(homeserver)
    const result = await command({ type, credentials: { ...parsed.data, homeserver }, storageKey, development })
    if (result.type !== 'authenticated') {
      closeSessionWindow()
      return setStatus({ kind: 'error', message: result.type === 'failure' ? accountErrors[result.reason] : 'Authentication failed.' })
    }
    if (result.account.homeserver !== homeserver) throw new Error('Unexpected homeserver in account response')
    await saveSession({ account: result.account, accessToken: result.accessToken, storageKey, storeVersion: 1, deviceFingerprint: result.deviceFingerprint })
    saved = true
    if (!sessionWindow) throw new Error('The session stopped')
    return setStatus({ kind: 'signed-in', account: result.account, connection })
  } catch {
    if (sessionWindow && !saved) await command({ type: 'logout' }).catch(() => undefined)
    closeSessionWindow()
    return setStatus({ kind: 'error', message: saved
      ? 'The Matrix session stopped. Restart to restore your saved account.'
      : 'Could not establish and save a protected Matrix session.', clearSavedSession: saved })
  } finally {
    busy = false
  }
}

async function logOut(): Promise<Status> {
  if (busy || sessionBusy) throw new Error('Another operation is in progress')
  if (status.kind !== 'signed-in' && !(status.kind === 'error' && status.clearSavedSession)) return status
  busy = true
  setStatus({ kind: 'connecting' })
  try {
    await viewPending?.catch(() => undefined)
    const result = await command({ type: 'logout' }).catch(() => undefined)
    closeSessionWindow()
    await sessionPartition().clearStorageData({ storages: ['indexdb'] })
    await clearSession()
    return setStatus({ kind: 'signed-out', notice: result?.type === 'logout' && result.revoked
      ? undefined : 'Local account data cleared. The homeserver device could not be confirmed as signed out.' })
  } catch {
    return setStatus({ kind: 'error', message: 'Could not clear your saved session. Try again before signing in.', clearSavedSession: true })
  } finally {
    busy = false
  }
}

function registerIpc(): void {
  ipcMain.handle('desktop:scope', event => uiScope(event))
  ipcMain.handle('desktop:settings', event => {
    uiScope(event)
    return settings()
  })
  ipcMain.handle('desktop:open-chat', (event, raw: unknown) => {
    requireMainWindow(event)
    const parsed = roomIdSchema.safeParse(raw)
    return parsed.success && openKnownChat(parsed.data)
  })
  ipcMain.handle('desktop:command', (event, raw: unknown) => {
    const scope = uiScope(event)
    const parsed = desktopCommandSchema.safeParse(raw)
    if (!parsed.success) throw new Error('Invalid desktop command')
    if (parsed.data.action === 'contacts') {
      showContacts()
      return settings()
    }
    if (scope.kind !== 'contacts') throw new Error('Unauthorised window')
    if (parsed.data.action === 'quit') {
      app.quit()
      return settings()
    }
    if (parsed.data.action === 'preferences') {
      const next = preferencesSchema.parse({ ...preferences, ...parsed.data.changes })
      savePreferences(next)
      preferences = next
      if (!preferences.notifications || !preferences.interactions) dismissNotification()
    } else if (parsed.data.action === 'startup') {
      try { setStartup(parsed.data.enabled) } finally { startup = startupStatus() }
    }
    const updated = settings()
    for (const target of uiWindows()) target.webContents.send('desktop:settings', updated)
    return updated
  })
  ipcMain.on('session:attention', (event, raw: unknown) => {
    if (!trustedSender(event, sessionWindow, sessionPage)) return
    const parsed = incomingAttentionSchema.safeParse(raw)
    if (parsed.success) receiveAttention(parsed.data)
  })
  ipcMain.on('session:reply', (event, raw: unknown) => {
    if (!trustedSender(event, sessionWindow, sessionPage)) return
    const parsed = replyEnvelopeSchema.safeParse(raw)
    if (parsed.success && pending?.id === parsed.data.id) pending.finish(parsed.data.reply)
  })
  ipcMain.on('session:storage-failure', event => {
    if (!trustedSender(event, sessionWindow, sessionPage)) return
    closeSessionWindow()
    reportSessionStopped()
  })
  ipcMain.on('session:social-state', (event, raw: unknown) => {
    if (!trustedSender(event, sessionWindow, sessionPage)) return
    const parsed = socialResultSchema.safeParse(raw)
    if (!parsed.success || parsed.data.kind === 'ok') return
    socialState = parsed.data
    if (status.kind === 'signed-in' && window && !window.isDestroyed()) {
      window.webContents.send('social:state', socialState)
    }
  })
  ipcMain.handle('social:command', async (event, raw: unknown): Promise<SocialResult> => {
    requireMainWindow(event)
    const parsed = socialCommandSchema.safeParse(raw)
    if (!parsed.success) return { kind: 'error', reason: 'request' }
    if (status.kind !== 'signed-in' || !sessionWindow || busy) return { kind: 'error', reason: 'unavailable' }
    if (parsed.data.action === 'view') return socialState
    if (sessionBusy) return { kind: 'error', reason: 'unavailable' }
    sessionBusy = true
    try {
      await viewPending?.catch(() => undefined)
      try { requireProtectedStorage() } catch {
        closeSessionWindow()
        reportSessionStopped()
        return { kind: 'error', reason: 'unavailable' }
      }
      const reply = await command({ type: 'social', input: parsed.data })
      return reply.type === 'social' ? reply.result : { kind: 'error', reason: 'unavailable' }
    } catch {
      return { kind: 'error', reason: 'unavailable' }
    } finally {
      sessionBusy = false
    }
  })
  ipcMain.handle('messaging:command', async (event, raw: unknown): Promise<MessagingResult> => {
    const scope = uiScope(event)
    const parsed = messagingCommandSchema.safeParse(raw)
    if (!parsed.success || !permittedMessaging(scope, parsed.data)) return { kind: 'error', reason: 'request' }
    if (busy || sessionBusy || status.kind !== 'signed-in' || !sessionWindow) return { kind: 'error', reason: 'unavailable' }
    const input = parsed.data
    if (input.action === 'view') return readMessaging(scope, input)
    sessionBusy = true
    try {
      await viewPending?.catch(() => undefined)
      try { requireProtectedStorage() } catch {
        closeSessionWindow()
        reportSessionStopped()
        return { kind: 'error', reason: 'unavailable' }
      }
      const creating = input.action === 'create' || input.action === 'create-group'
      if (creating && chats.size >= 12) return { kind: 'error', reason: 'unavailable' }
      const reply = await command({ type: 'messaging', input })
      if (reply.type !== 'messaging') return { kind: 'error', reason: 'unavailable' }
      if (creating && reply.result.kind === 'ok' && reply.result.roomId) showChat(reply.result.roomId)
      if ((input.action === 'decline' || input.action === 'leave') && reply.result.kind === 'ok') chats.get(input.roomId)?.window.close()
      if (reply.result.kind === 'file') {
        if (input.action !== 'save-attachment') return { kind: 'error', reason: 'request' }
        const owner = sessionWindow
        const target = chats.get(input.roomId)?.window
        if (!target || target.isDestroyed()) return { kind: 'error', reason: 'request' }
        const extension = extname(reply.result.name).slice(1).toLowerCase()
        const destination = await dialog.showSaveDialog(target, {
          title: 'Save decrypted attachment', defaultPath: reply.result.name,
          filters: [{ name: extension.toUpperCase(), extensions: [extension] }]
        })
        if (destination.canceled || !destination.filePath) return { kind: 'ok' }
        if (owner !== sessionWindow || target.isDestroyed() || extname(destination.filePath).slice(1).toLowerCase() !== extension) {
          return { kind: 'error', reason: 'file' }
        }
        const output = await open(destination.filePath, 'wx', 0o600).catch(() => undefined)
        if (!output) return { kind: 'error', reason: 'file' }
        try {
          await output.writeFile(reply.result.bytes)
          await output.close()
        } catch {
          await output.close().catch(() => undefined)
          await unlink(destination.filePath).catch(() => undefined)
          return { kind: 'error', reason: 'file' }
        }
        return { kind: 'ok' }
      }
      return reply.result
    } catch {
      return { kind: 'error', reason: 'unavailable' }
    } finally {
      sessionBusy = false
    }
  })
  ipcMain.handle('recovery:command', async (event, raw: unknown): Promise<RecoveryResult> => {
    requireMainWindow(event)
    const input = recoveryCommandSchema.safeParse(raw)
    const unavailable = { kind: 'error', reason: 'unavailable' } as const
    if (!input.success || busy || sessionBusy || status.kind !== 'signed-in' || !sessionWindow) return unavailable
    sessionBusy = true
    try {
      await viewPending?.catch(() => undefined)
      try { requireProtectedStorage() } catch {
        closeSessionWindow()
        reportSessionStopped()
        return unavailable
      }
      const reply = await command({ type: 'recovery', input: input.data })
      return reply.type === 'recovery' ? reply.result : unavailable
    } catch {
      return unavailable
    } finally {
      sessionBusy = false
    }
  })
  ipcMain.on('session:connection', (event, raw: unknown) => {
    if (!trustedSender(event, sessionWindow, sessionPage)) return
    const parsed = connectionSchema.safeParse(raw)
    if (!parsed.success || parsed.data === connection) return
    connection = parsed.data
    if (status.kind === 'signed-in') setStatus({ ...status, connection })
  })
  ipcMain.handle('account:capabilities', event => {
    requireMainWindow(event)
    return { localAccounts: development }
  })
  ipcMain.handle('account:status', event => {
    uiScope(event)
    return status
  })
  ipcMain.handle('account:login', (event, raw: unknown) => {
    requireMainWindow(event)
    return authenticate('login', raw)
  })
  ipcMain.handle('account:register', (event, raw: unknown) => {
    requireMainWindow(event)
    return authenticate('register', raw)
  })
  ipcMain.handle('account:logout', event => {
    requireMainWindow(event)
    return logOut()
  })
}

async function start(): Promise<void> {
  if (process.platform === 'win32') app.setAppUserModelId('org.openlivemessenger.desktop')
  registerIpc()
  registerPage(session.defaultSession, 'index')
  const partition = sessionPartition()
  registerPage(partition, 'session')
  partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, ({ url, method }, callback) => {
    callback({ cancel: !isSessionRequest(url, homeserverOrigin, method) })
  })
  preferences = loadPreferences()
  nativeTheme.themeSource = 'light'
  startup = startupStatus()
  try {
    const size = process.platform === 'darwin' ? 16 : 32
    tray = new Tray(messengerIcon().resize({ width: size, height: size }))
    tray.setToolTip('Modern Messenger')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open contacts', click: () => showContacts() },
      { label: 'Quit Modern Messenger', click: () => app.quit() }
    ]))
    tray.on('click', () => showContacts())
  } catch {
    tray?.destroy()
    tray = undefined
  }
  showContacts()
  void startUpdates().catch(() => undefined)
  await restore()
}

if (development && process.env.MODERN_MESSENGER_PROFILE_DIR) app.setPath('userData', process.env.MODERN_MESSENGER_PROFILE_DIR)

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.whenReady().then(start).catch(() => app.quit())
  app.on('second-instance', () => { if (!quitting && app.isReady()) showContacts() })
  app.on('activate', () => { if (!quitting && app.isReady()) showContacts() })
  app.on('before-quit', () => {
    quitting = true
    dismissNotification()
  })
  app.on('window-all-closed', () => app.quit())
}
