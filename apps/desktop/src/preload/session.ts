import { contextBridge, ipcRenderer } from 'electron'
import type { Connection, SessionReply } from '../shared/protocol'
import type { IncomingAttention } from '../shared/messaging'
import type { SocialState } from '../shared/social'

contextBridge.exposeInMainWorld('sessionBridge', Object.freeze({
  onCommand: (callback: (raw: unknown) => void): void => {
    ipcRenderer.on('session:command', (_event, raw: unknown) => callback(raw))
  },
  respond: (id: string, reply: SessionReply): void => ipcRenderer.send('session:reply', { id, reply }),
  attention: (event: IncomingAttention): void => ipcRenderer.send('session:attention', event),
  storageFailure: (): void => ipcRenderer.send('session:storage-failure'),
  socialState: (value: SocialState): void => ipcRenderer.send('session:social-state', value),
  connection: (value: Connection): void => ipcRenderer.send('session:connection', value)
}))
