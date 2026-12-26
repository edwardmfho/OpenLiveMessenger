import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { savedSessionSchema, type SavedSession } from '../shared/protocol'
import { isProtectedStorageBackend } from './security'

function storagePath(): string {
  return join(app.getPath('userData'), 'session.enc')
}

export function requireProtectedStorage(): void {
  const available = safeStorage.isEncryptionAvailable()
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : undefined
  if (!isProtectedStorageBackend(available, process.platform, backend)) {
    throw new Error('An OS-backed credential store is required. Enable a system keyring and restart.')
  }
}

export async function loadSession(): Promise<SavedSession | null> {
  let encrypted: Buffer
  try { encrypted = await readFile(storagePath()) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  requireProtectedStorage()
  return savedSessionSchema.parse(JSON.parse(safeStorage.decryptString(encrypted)))
}

export async function saveSession(value: SavedSession): Promise<void> {
  requireProtectedStorage()
  const temp = `${storagePath()}.tmp`
  await rm(temp, { force: true })
  try {
    await writeFile(temp, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600, flag: 'wx', flush: true })
    await rename(temp, storagePath())
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function clearSession(): Promise<void> {
  await rm(`${storagePath()}.tmp`, { force: true })
  await rm(storagePath(), { force: true })
}

export function createStorageKey(): number[] {
  return Array.from(randomBytes(32))
}
