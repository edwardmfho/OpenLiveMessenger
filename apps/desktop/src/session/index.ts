import * as sdk from 'matrix-js-sdk'
import { z } from 'zod'
import { logger as sdkLogger } from 'matrix-js-sdk/lib/logger.js'
import { messagingResultSchema } from '../shared/messaging'
import { Messaging } from './messaging'
import { Social } from './social'
import { Recovery, RecoveryKeys } from './recovery'
import { recoveryResultSchema } from '../shared/recovery'
import { timelineSend } from '../shared/encrypted-room'
import { accountSchema, commandEnvelopeSchema, localHomeserver, validateHomeserver, type Connection, type SessionCommand, type SessionReply } from '../shared/protocol'

let client: sdk.MatrixClient | null = null
let messaging: Messaging | undefined
let social: Social | undefined
let recovery: Recovery | undefined
let syncStore: sdk.IndexedDBStore | undefined
let handling = false

const ignoreLog = (): void => undefined
const logger: NonNullable<sdk.ICreateClientOpts['logger']> = {
  trace: ignoreLog, debug: ignoreLog, info: ignoreLog, warn: ignoreLog, error: ignoreLog,
  getChild: () => logger
}
const fetchWithoutRedirects: typeof fetch = (input, init) => fetch(input, { ...init, redirect: 'error' })
Object.assign(sdkLogger, logger, { log: ignoreLog })
const clientOptions = { logger, fetchFn: fetchWithoutRedirects, localTimeoutMs: 12000 }
const deviceName = 'Modern Messenger Desktop'
const registrationChallenge = z.object({
  session: z.string().min(1).max(4096),
  flows: z.array(z.object({ stages: z.array(z.string()) }))
})

async function register(baseUrl: string, username: string, password: string): Promise<sdk.RegisterResponse> {
  const temporary = sdk.createClient({ ...clientOptions, baseUrl })
  const request = { username, password, initial_device_display_name: deviceName }
  try {
    return await temporary.registerRequest(request)
  } catch (error) {
    if (!(error instanceof sdk.MatrixError) || error.httpStatus !== 401) throw error
    const challenge = registrationChallenge.parse(error.data)
    if (!challenge.flows.some(({ stages }) => stages.length === 1 && stages[0] === 'm.login.dummy')) throw error
    return temporary.registerRequest({ ...request, auth: { type: 'm.login.dummy', session: challenge.session } })
  }
}

function reportConnection(state: sdk.SyncState): void {
  const connections: Record<sdk.SyncState, Connection> = {
    [sdk.SyncState.Prepared]: 'syncing',
    [sdk.SyncState.Syncing]: 'online',
    [sdk.SyncState.Catchup]: 'syncing',
    [sdk.SyncState.Reconnecting]: 'reconnecting',
    [sdk.SyncState.Error]: 'offline',
    [sdk.SyncState.Stopped]: 'offline'
  }
  window.sessionBridge.connection(connections[state])
}

async function stop(revoke: boolean): Promise<boolean> {
  const previous = client
  client = null
  messaging = undefined
  recovery?.clear()
  recovery = undefined
  const previousSocial = social
  social = undefined
  const store = syncStore
  syncStore = undefined
  if (!previous) return false
  previous.off(sdk.ClientEvent.Sync, reportConnection)
  previous.stopClient()
  const socialStopped = previousSocial?.stop(revoke)
  await store?.destroy().catch(() => undefined)
  await socialStopped
  if (!revoke) return false
  try {
    await previous.logout()
    return true
  } catch (error) {
    return error instanceof sdk.MatrixError && error.errcode === 'M_UNKNOWN_TOKEN'
  }
}

async function initialize(account: z.infer<typeof accountSchema>, accessToken: string, storageKey: number[],
  restoring: boolean, expectedFingerprint?: string): Promise<string> {
  const prefix = `modern-messenger-${encodeURIComponent(account.userId)}-${encodeURIComponent(account.deviceId)}`
  const databaseName = `${prefix}::matrix-sdk-crypto`
  const hasCryptoStore = async (): Promise<boolean> => (await indexedDB.databases()).some(({ name }) => name === databaseName)
  if (restoring && !(await hasCryptoStore())) throw new Error('Saved encryption store is missing')

  const store = new sdk.IndexedDBStore({ indexedDB, dbName: `${prefix}-sync` })
  syncStore = store
  const recoveryKeys = new RecoveryKeys()
  const fetchFn: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    if (timelineSend(url.pathname) && !messaging?.allowsSend(url, init)) {
      return Promise.reject(new Error('The encrypted room send was blocked'))
    }
    return fetchWithoutRedirects(input, init)
  }
  const next = sdk.createClient({
    ...clientOptions, fetchFn, store, baseUrl: account.homeserver, accessToken, userId: account.userId,
    deviceId: account.deviceId, verificationMethods: ['m.sas.v1'], cryptoCallbacks: recoveryKeys.callbacks
  })
  client = next
  let storageFailed = false
  const storageFailure = (): void => {
    if (client !== next || storageFailed) return
    storageFailed = true
    void stop(false)
    window.sessionBridge.storageFailure()
  }
  store.on('degraded', storageFailure)
  store.on('closed', storageFailure)
  try {
    const identity = await next.whoami()
    if (identity.user_id !== account.userId || identity.device_id !== account.deviceId || identity.is_guest) {
      throw new Error('The account or device did not match the authenticated session')
    }
    await store.startup()
    await next.initRustCrypto({ useIndexedDB: true, cryptoDatabasePrefix: prefix, storageKey: new Uint8Array(storageKey) })
    const crypto = next.getCrypto()
    if (!crypto || !(await hasCryptoStore())) throw new Error('Durable encryption store is unavailable')
    const deviceKeys = await crypto.getOwnDeviceKeys()
    const fingerprint = deviceKeys.ed25519
    if (restoring) {
      // Phase 1 profiles have no saved fingerprint. Compare against their already published device keys.
      const published = expectedFingerprint ?? (await next.downloadKeysForUsers([account.userId])).device_keys[account.userId]
        ?.[account.deviceId]?.keys['ed25519:' + account.deviceId]
      if (fingerprint !== published) throw new Error('Saved device keys do not match')
    }
    if (storageFailed) throw new Error('Durable sync failed')
    const socialClient = new Social(account.homeserver, accessToken, state => window.sessionBridge.socialState(state))
    social = socialClient
    messaging = new Messaging(next, crypto, deviceKeys.curve25519,
      peer => socialClient.isContact(peer), peer => socialClient.isBlocked(peer), () => socialClient.blockPolicyReady(),
      async peer => (await socialClient.handle({ action: 'block', userId: peer })).kind === 'view',
      event => window.sessionBridge.attention(event))
    recovery = new Recovery(next, crypto, messaging, recoveryKeys)
    socialClient.start()
    next.on(sdk.ClientEvent.Sync, reportConnection)
    await next.startClient({ initialSyncLimit: 50, disablePresence: true, lazyLoadMembers: false })
    if (storageFailed) throw new Error('Durable sync failed')
    return fingerprint
  } catch (error) {
    await stop(!restoring)
    throw error
  }
}

async function handle(command: SessionCommand): Promise<SessionReply> {
  if (command.type === 'logout') return { type: 'logout', revoked: await stop(true) }
  if (command.type === 'recovery') {
    const parsed = recoveryResultSchema.safeParse(await recovery?.handle(command.input))
    return { type: 'recovery', result: parsed.success ? parsed.data : { kind: 'error', reason: 'unavailable' } }
  }
  if (command.type === 'social') {
    const result = await social?.handle(command.input) ?? { kind: 'error', reason: 'unavailable' } as const
    return { type: 'social', result }
  }
  if (command.type === 'messaging') {
    const result = messaging ? await messaging.handle(command.input).catch(() => ({ kind: 'error', reason: 'unavailable' }) as const)
      : { kind: 'error', reason: 'unavailable' } as const
    const parsed = messagingResultSchema.safeParse(result)
    return { type: 'messaging', result: parsed.success ? parsed.data : { kind: 'error', reason: 'unavailable' } }
  }
  if (client) return { type: 'failure', reason: 'active-session' }
  if (command.type === 'restore') {
    const homeserver = validateHomeserver(command.account.homeserver, command.development)
    const deviceFingerprint = await initialize({ ...command.account, homeserver }, command.accessToken, command.storageKey, true, command.deviceFingerprint)
    return { type: 'restored', deviceFingerprint }
  }
  const { username, password } = command.credentials
  const homeserver = validateHomeserver(command.credentials.homeserver, command.development)
  if (command.type === 'register' && (!command.development || homeserver !== localHomeserver)) {
    return { type: 'failure', reason: 'restricted-registration' }
  }
  let response: sdk.LoginResponse | sdk.RegisterResponse
  try {
    response = command.type === 'register'
      ? await register(homeserver, username, password)
      : await sdk.createClient({ ...clientOptions, baseUrl: homeserver }).login('m.login.password', {
        user: username, password, initial_device_display_name: deviceName
      })
  } catch {
    return { type: 'failure', reason: command.type }
  }
  if (!response.access_token) return { type: 'failure', reason: command.type }
  const account = accountSchema.parse({ userId: response.user_id, deviceId: response.device_id, homeserver })
  const deviceFingerprint = await initialize(account, response.access_token, command.storageKey, false)
  return { type: 'authenticated', account, accessToken: response.access_token, deviceFingerprint }
}

window.sessionBridge.onCommand(raw => {
  const parsed = commandEnvelopeSchema.safeParse(raw)
  if (!parsed.success || handling) return
  const { id, command } = parsed.data
  handling = true
  void handle(command).then(
    reply => window.sessionBridge.respond(id, reply),
    () => window.sessionBridge.respond(id, { type: 'failure', reason: 'storage' })
  ).finally(() => { handling = false })
})
