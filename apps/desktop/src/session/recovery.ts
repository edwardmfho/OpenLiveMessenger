import { ClientPrefix, MatrixError, Method, SyncState, type MatrixClient } from 'matrix-js-sdk'
import type { AuthDict, UIAuthCallback } from 'matrix-js-sdk/lib/interactive-auth.js'
import { decodeRecoveryKey } from 'matrix-js-sdk/lib/crypto-api/recovery-key.js'
import type { CryptoApi, CryptoCallbacks, GeneratedSecretStorageKey } from 'matrix-js-sdk/lib/crypto-api/index.js'
import type { KeyBackupInfo } from 'matrix-js-sdk/lib/crypto-api/keybackup.js'
import { SECRET_STORAGE_ALGORITHM_V1_AES } from 'matrix-js-sdk/lib/secret-storage.js'
import { z } from 'zod'
import { opaqueId } from '../shared/messaging'
import type { RecoveryCommand, RecoveryResult } from '../shared/recovery'
import type { Messaging } from './messaging'

type Failure = Extract<RecoveryResult, { kind: 'error' }>['reason']
const error = (reason: Failure): RecoveryResult => ({ kind: 'error', reason })
const passwordFlow = z.object({
  session: z.string().min(1).max(4096),
  flows: z.array(z.object({ stages: z.array(z.string()) }))
})
const crossSigningSecrets = ['m.cross_signing.master', 'm.cross_signing.self_signing', 'm.cross_signing.user_signing'] as const

class AuthenticationFailed extends Error {}

async function authenticate<T>(request: (auth?: AuthDict) => Promise<T>, user: string, password: string): Promise<T> {
  try { return await request() } catch (cause) {
    if (!(cause instanceof MatrixError) || cause.httpStatus !== 401) throw cause
    const challenge = passwordFlow.safeParse(cause.data)
    if (!challenge.success || !challenge.data.flows.some(flow => flow.stages.length === 1 && flow.stages[0] === 'm.login.password')) {
      throw new AuthenticationFailed()
    }
    try {
      return await request({
        type: 'm.login.password', identifier: { type: 'm.id.user', user }, password, session: challenge.data.session
      })
    } catch (failure) {
      if (failure instanceof MatrixError && (failure.httpStatus === 401 || failure.httpStatus === 403)) throw new AuthenticationFailed()
      throw failure
    }
  }
}

export class RecoveryKeys {
  active?: { raw: Uint8Array<ArrayBuffer>; id?: string }
  readonly callbacks: CryptoCallbacks = {
    getSecretStorageKey: async ({ keys }) => {
      const key = this.active
      return key?.id && Object.hasOwn(keys, key.id) ? [key.id, key.raw] : null
    },
    cacheSecretStorageKey: (id, _info, raw) => {
      if (this.active?.raw === raw) this.active.id = id
    }
  }
}

export class Recovery {
  private pending?: { key: GeneratedSecretStorageKey; expires: number; reset: boolean; resetStarted: boolean }
  private expiry?: ReturnType<typeof setTimeout>
  private readonly userId: string
  private readonly deviceId: string

  constructor(private readonly client: MatrixClient, private readonly crypto: CryptoApi, private readonly messaging: Messaging,
    private readonly keys: RecoveryKeys) {
    this.userId = client.getSafeUserId()
    this.deviceId = client.getDeviceId()!
  }

  clear(): void {
    clearTimeout(this.expiry)
    this.pending?.key.privateKey.fill(0)
    this.pending = undefined
  }

  private async backup(): Promise<KeyBackupInfo | undefined> {
    try {
      const backup = await this.client.http.authedRequest<KeyBackupInfo>(Method.Get, '/room_keys/version', undefined, undefined, { prefix: ClientPrefix.V3 })
      if (!opaqueId.safeParse(backup.version).success) throw new Error('Invalid backup version')
      return backup
    } catch (cause) {
      if (cause instanceof MatrixError && cause.errcode === 'M_NOT_FOUND' && cause.httpStatus === 404) return
      throw cause
    }
  }

  private async defaultKeyId(): Promise<string | undefined> {
    try {
      const path = '/user/' + encodeURIComponent(this.userId) + '/account_data/m.secret_storage.default_key'
      const pointer = await this.client.http.authedRequest<Record<string, unknown>>(Method.Get, path, undefined, undefined, { prefix: ClientPrefix.V3 })
      if (Object.keys(pointer).length) return opaqueId.parse(pointer.key)
    } catch (cause) {
      if (!(cause instanceof MatrixError) || cause.errcode !== 'M_NOT_FOUND' || cause.httpStatus !== 404) throw cause
    }
  }

  private async view(): Promise<RecoveryResult> {
    const [{ devices }, backup, keyId] = await Promise.all([this.client.getDevices(), this.backup(), this.defaultKeyId()])
    const localKey = backup ? await this.crypto.isKeyBackupTrusted(backup) : undefined
    const state = backup && keyId ? localKey?.matchesDecryptionKey ? 'ready' : 'locked' :
      backup || keyId ? 'incomplete' : 'off'
    return { kind: 'view', backup: state,
      devices: await Promise.all(devices.filter(device => opaqueId.safeParse(device.device_id).success).slice(0, 64).map(async device => {
        const current = this.deviceId === device.device_id
        const status = await this.crypto.getDeviceVerificationStatus(this.userId, device.device_id)
        return { id: device.device_id, name: (device.display_name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 80),
          current, verified: status?.isVerified() === true && !status.blocked }
      })),
      verifications: this.messaging.verificationViews().filter(flow => flow.userId === this.userId)
    }
  }

  private async matchingKey(raw: Uint8Array<ArrayBuffer>, id: string): Promise<boolean> {
    const key = await this.client.secretStorage.getKey(id)
    const info = key?.[1]
    return info?.algorithm === SECRET_STORAGE_ALGORITHM_V1_AES && Boolean(info.mac && info.iv) &&
      await this.client.secretStorage.checkKey(raw, info)
  }

  private async prepare(reset: boolean): Promise<RecoveryResult> {
    if (!reset && (await this.defaultKeyId() || await this.backup())) return error('existing')
    const key = await this.crypto.createRecoveryKeyFromPassphrase()
    if (!key.encodedPrivateKey) {
      key.privateKey.fill(0)
      return error('unavailable')
    }
    this.clear()
    this.pending = { key, reset, resetStarted: false, expires: Date.now() + 5 * 60_000 }
    this.expiry = setTimeout(() => this.clear(), 5 * 60_000)
    return { kind: 'key', key: key.encodedPrivateKey }
  }

  private async confirm(password: string): Promise<RecoveryResult> {
    const pending = this.pending
    if (!pending || pending.expires <= Date.now()) return error('expired')
    const raw = pending.key.privateKey.slice()
    const authorize: UIAuthCallback<void> = request => authenticate(auth => request(auth ?? null), this.userId, password)
    try {
      let keyId = await this.defaultKeyId()
      let backup = await this.backup()
      if (pending.reset && !pending.resetStarted) {
        await this.crypto.resetEncryption(authorize)
        pending.resetStarted = true
        keyId = await this.defaultKeyId()
        backup = await this.backup()
      }
      const matching = keyId && await this.matchingKey(raw, keyId)
      if ((keyId && !matching) || (backup && !matching && !pending.resetStarted)) return error('existing')
      this.keys.active = { raw, id: matching ? keyId : undefined }
      const published = (await this.client.downloadKeysForUsers([this.userId])).master_keys?.[this.userId]
      const local = await this.crypto.getCrossSigningKeyId()
      if (published && (!local || !Object.values(published.keys).includes(local))) return error('existing')
      // resetEncryption already published the identity and cleared the previous secret records.
      // Bootstrap on that path would try to read those cleared records before exporting the new keys.
      if (!pending.resetStarted) await this.crypto.bootstrapCrossSigning({ authUploadDeviceSigningKeys: authorize })
      await this.crypto.bootstrapSecretStorage({ createSecretStorageKey: async () => ({ ...pending.key, privateKey: raw }),
        setupNewKeyBackup: !backup })
      if (!(await this.crypto.isSecretStorageReady()) || !(await this.crypto.getActiveSessionBackupVersion())) return error('unavailable')
      this.clear()
      return { kind: 'ok' }
    } finally {
      this.keys.active = undefined
      raw.fill(0)
    }
  }

  private async restore(backup: KeyBackupInfo): Promise<RecoveryResult> {
    const version = await this.crypto.checkKeyBackupAndEnable()
    if (version?.backupInfo.version !== backup.version || !version.trustInfo.matchesDecryptionKey) return error('key')
    const result = await this.crypto.restoreKeyBackup()
    return { kind: 'restored', imported: result.imported, total: result.total }
  }

  private async recover(key: string): Promise<RecoveryResult> {
    const [id, backup] = await Promise.all([this.defaultKeyId(), this.backup()])
    if (!id) return error('missing')
    let raw: Uint8Array<ArrayBuffer>
    try { raw = decodeRecoveryKey(key) } catch { return error('key') }
    try {
      if (!(await this.matchingKey(raw, id))) return error('key')
      this.keys.active = { raw, id }
      const stored = await Promise.all(crossSigningSecrets.map(secret => this.client.secretStorage.isStored(secret)))
      const published = (await this.client.downloadKeysForUsers([this.userId])).master_keys?.[this.userId]
      const local = await this.crypto.getCrossSigningKeyId()
      const ownsIdentity = local && published && Object.values(published.keys).includes(local)
      const storageIncomplete = stored.some(keys => !keys || !Object.hasOwn(keys, id))
      if (storageIncomplete || !backup) {
        // Only the device holding the existing signing keys can finish interrupted setup.
        if (!ownsIdentity) return error('missing')
        await this.crypto.bootstrapSecretStorage({ setupNewKeyBackup: !backup })
      }
      const version = backup ?? await this.backup()
      if (!version) return error('missing')
      const backupStored = await this.client.secretStorage.isStored('m.megolm_backup.v1')
      if (!backupStored || !Object.hasOwn(backupStored, id)) {
        if (!ownsIdentity || !(await this.crypto.isKeyBackupTrusted(version)).matchesDecryptionKey) return error('missing')
        await this.crypto.bootstrapSecretStorage({})
      }
      await this.crypto.loadSessionBackupPrivateKeyFromSecretStorage()
      await this.crypto.getUserDeviceInfo([this.userId], true)
      await this.crypto.bootstrapCrossSigning({ authUploadDeviceSigningKeys: async () => { throw new Error('Recovery requires the existing identity') } })
      return await this.restore(version)
    } finally {
      this.keys.active = undefined
      raw.fill(0)
    }
  }

  async handle(input: RecoveryCommand): Promise<RecoveryResult> {
    if (input.action === 'cancel') { this.clear(); return { kind: 'ok' } }
    if (this.client.getSyncState() !== SyncState.Syncing) return error('unavailable')
    try {
      if (input.action === 'view') return await this.view()
      if (input.action === 'prepare' || input.action === 'prepare-reset') return await this.prepare(input.action === 'prepare-reset')
      if (input.action === 'confirm') return await this.confirm(input.password)
      if (input.action === 'recover') return await this.recover(input.key)
      if (input.action === 'restore-verified') {
        const backup = await this.backup()
        return backup ? await this.restore(backup) : error('missing')
      }
      if (input.action === 'verification') return (await this.messaging.verification(input, true)).kind === 'ok' ? { kind: 'ok' } : error('device')
      if ('deviceId' in input) {
        const { devices } = await this.client.getDevices()
        if (!devices.some(device => device.device_id === input.deviceId)) return error('device')
        if (input.action === 'rename') await this.client.setDeviceDetails(input.deviceId, { display_name: input.name })
        else {
          if (input.deviceId === this.deviceId) return error('device')
          if (input.action === 'verify') return (await this.messaging.verifyDevice(this.userId, input.deviceId)).kind === 'ok' ? { kind: 'ok' } : error('device')
          await authenticate(auth => this.client.deleteDevice(input.deviceId, auth), this.userId, input.password)
        }
      }
      return { kind: 'ok' }
    } catch (cause) {
      return error(cause instanceof AuthenticationFailed ? 'auth' : 'unavailable')
    }
  }
}
