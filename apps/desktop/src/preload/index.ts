import { contextBridge, ipcRenderer } from 'electron'
import type { Capabilities, Credentials, Status } from '../shared/protocol'

import type { Attention, DesktopCommand, DesktopSettings, WindowScope } from '../shared/experience'
import type { MessagingCommand, MessagingResult } from '../shared/messaging'
import type { SocialCommand, SocialResult, SocialState } from '../shared/social'
import type { RecoveryCommand, RecoveryResult } from '../shared/recovery'

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, value: T): void => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = Object.freeze({
  scope: (): Promise<WindowScope> => ipcRenderer.invoke('desktop:scope'),
  settings: (): Promise<DesktopSettings> => ipcRenderer.invoke('desktop:settings'),
  desktop: (command: DesktopCommand): Promise<DesktopSettings> => ipcRenderer.invoke('desktop:command', command),
  openChat: (roomId: string): Promise<boolean> => ipcRenderer.invoke('desktop:open-chat', roomId),
  onSettings: (callback: (value: DesktopSettings) => void): (() => void) => subscribe('desktop:settings', callback),
  onAttention: (callback: (value: Attention) => void): (() => void) => subscribe('desktop:attention', callback),
  messaging: (request: MessagingCommand): Promise<MessagingResult> => ipcRenderer.invoke('messaging:command', request),
  recovery: (request: RecoveryCommand): Promise<RecoveryResult> => ipcRenderer.invoke('recovery:command', request),
  social: (request: SocialCommand): Promise<SocialResult> => ipcRenderer.invoke('social:command', request),
  onSocialState: (callback: (value: SocialState) => void): (() => void) => subscribe('social:state', callback),
  status: (): Promise<Status> => ipcRenderer.invoke('account:status'),
  capabilities: (): Promise<Capabilities> => ipcRenderer.invoke('account:capabilities'),
  login: (credentials: Credentials): Promise<Status> => ipcRenderer.invoke('account:login', credentials),
  register: (credentials: Credentials): Promise<Status> => ipcRenderer.invoke('account:register', credentials),
  logout: (): Promise<Status> => ipcRenderer.invoke('account:logout'),
  onStatus: (callback: (value: Status) => void): (() => void) => subscribe('account:status', callback)
})

contextBridge.exposeInMainWorld('messenger', api)
