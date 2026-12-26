import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { z } from 'zod'
import { localHomeserver } from '../../src/shared/protocol'
import { matrix, matrixRequest, testAccount } from '../synapse'
import { launch, openConversation, signIn } from './fixtures'
import { matrixRelay } from './relay'

test.skip(process.env.RUN_SYNAPSE_E2E !== '1', 'Requires local Synapse and OS-backed secret storage')
test.setTimeout(220000)

async function accept(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Accept invitation', exact: true }).click()
  await expect(page.getByLabel('Messages', { exact: true })).toBeVisible({ timeout: 20000 })
}

async function unverifiedSend(page: Page, text: string): Promise<void> {
  await page.getByLabel('Send this message to unverified devices').check({ timeout: 20000 })
  await page.getByLabel('Message', { exact: true }).fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

async function conversationId(page: Page, name: string): Promise<string> {
  const roomId = await page.evaluate(async label => {
    const result = await window.messenger.messaging({ action: 'view' })
    return result.kind === 'view' ? result.view.rooms.find(room => (room.kind === 'group' ? room.name : room.peer) === label)?.id : undefined
  }, name)
  if (!roomId) throw new Error('Conversation did not sync')
  return roomId
}

test('private group encrypts messages and media and supports local search, reports, deletion and blocking', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'messenger-extended-'))
  const relay = await matrixRelay()
  const apps: ElectronApplication[] = []
  try {
    const alice = await testAccount('group-alice')
    const bob = await testAccount('group-bob')
    const carol = await testAccount('group-carol')
    const openDevice = async (name: string): Promise<ElectronApplication> => {
      const app = await launch(join(directory, name))
      apps.push(app)
      return app
    }
    const [aliceApp, bobApp, carolApp] = await Promise.all([openDevice('alice'), openDevice('bob'), openDevice('carol')])
    const [aliceContacts, bobContacts, carolContacts] = await Promise.all([
      signIn(aliceApp, alice, relay.origin), signIn(bobApp, bob, relay.origin), signIn(carolApp, carol)
    ])
    const name = 'Phase 5 test group'
    await aliceContacts.getByRole('button', { name: 'New group conversation' }).click()
    await aliceContacts.getByLabel('Group name').fill(name)
    await aliceContacts.getByLabel('Matrix IDs to invite').fill(bob.userId + ', ' + carol.userId)
    const aliceChat = await openConversation(aliceApp, aliceContacts.getByRole('button', { name: 'Create encrypted group' }), name)
    const bobChat = await openConversation(bobApp, bobContacts.getByRole('button', { name: name + ' Invitation' }), name)
    await accept(bobChat)
    const first = 'phase-five group history before Carol joined'
    await unverifiedSend(aliceChat, first)
    await expect(bobChat.getByRole('log').getByText(first)).toBeVisible({ timeout: 20000 })

    const bytes = Buffer.from('phase-five encrypted media sample')
    await aliceChat.getByLabel('Send this message to unverified devices').check()
    await aliceChat.getByLabel('Choose file').setInputFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: bytes })
    await expect(bobChat.getByText('sample.txt · 1 KB')).toBeVisible({ timeout: 20000 })
    await expect(bobChat.evaluate(() => window.messenger.recovery({ action: 'view' }))).rejects.toThrow(/Unauthorised window/)
    const upload = relay.uploads[0]!
    expect(upload.path).toBe('/_matrix/media/v3/upload')
    expect(upload.type).toBe('application/octet-stream')
    const media = await fetch(localHomeserver + '/_matrix/client/v1/media/download/' + upload.uri.slice(6),
      { headers: { Authorization: 'Bearer ' + carol.token } })
    expect(media.ok).toBe(true)
    const wireBytes = Buffer.from(await media.arrayBuffer())
    expect(wireBytes.length).toBe(bytes.length)
    expect(wireBytes.equals(bytes)).toBe(false)

    const roomId = await conversationId(aliceContacts, name)
    const fileEvent = relay.accepted.at(-1)!
    const unavailableToInvitee = await matrixRequest('/rooms/' + encodeURIComponent(roomId) + '/event/' + encodeURIComponent(fileEvent), carol.token)
    expect([403, 404]).toContain(unavailableToInvitee.status)
    const destination = join(directory, 'saved.txt')
    await bobApp.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, destination)
    await bobChat.getByRole('button', { name: 'Save attachment' }).click()
    await expect.poll(async () => (await readFile(destination).catch(() => undefined))?.equals(bytes)).toBe(true)

    const carolChat = await openConversation(carolApp, carolContacts.getByRole('button', { name: name + ' Invitation' }), name)
    await accept(carolChat)
    await expect(aliceChat.getByText(carol.userId, { exact: false }).first()).toBeVisible()
    const text = 'phase-five shared group history'
    await unverifiedSend(aliceChat, text)
    await expect(carolChat.getByRole('log').getByText(text)).toBeVisible({ timeout: 20000 })
    await expect(carolChat.getByRole('log').getByText(first)).toHaveCount(0)
    await expect(carolChat.getByText('sample.txt · 1 KB')).toHaveCount(0)

    const search = await bobContacts.evaluate(() => window.messenger.messaging({ action: 'search-rooms', query: 'shared group history' }))
    expect(search.kind === 'search-rooms' && search.matches[0]?.room.id).toBe(roomId)
    expect(JSON.stringify(search).includes(text)).toBe(false)
    const wire = await matrix('/rooms/' + encodeURIComponent(roomId) + '/messages?dir=b&limit=30', z.object({
      chunk: z.array(z.object({ type: z.string(), content: z.record(z.string(), z.unknown()) }))
    }), alice.token)
    expect(wire.chunk.filter(event => event.type === 'm.room.encrypted')).toHaveLength(3)
    expect(wire.chunk.some(event => event.type === 'm.room.message')).toBe(false)
    expect(JSON.stringify(wire).includes(text)).toBe(false)
    expect(JSON.stringify(wire).includes('sample.txt')).toBe(false)

    await bobChat.getByLabel('Search loaded messages').fill('shared group history')
    await bobChat.getByRole('button', { name: 'Search', exact: true }).click()
    await expect(bobChat.getByText('1 match in loaded history')).toBeVisible()
    await expect(bobChat.getByRole('log').getByText(first)).toHaveCount(0)
    await bobChat.getByRole('button', { name: 'Report', exact: true }).click()
    await bobChat.getByLabel('Reason', { exact: true }).fill('Group moderation test')
    await bobChat.getByLabel('Share this decrypted excerpt with the homeserver').check()
    await bobChat.getByRole('button', { name: 'Submit report' }).click()
    await expect(bobChat.getByText('Report sent to the homeserver.')).toBeVisible()
    expect(relay.reports).toEqual([{ reason: 'Group moderation test\n\nMessage excerpt:\n' + text }])

    aliceChat.once('dialog', async dialog => await dialog.accept())
    await aliceChat.getByRole('log').locator('li').filter({ hasText: text }).getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(bobChat.getByText('0 matches in loaded history')).toBeVisible({ timeout: 20000 })
    await bobChat.getByRole('button', { name: 'Clear search' }).click()
    bobChat.once('dialog', async dialog => await dialog.accept())
    await bobChat.getByRole('log').locator('li').filter({ hasText: first }).getByRole('button', { name: 'Block sender' }).click()
    await expect(bobChat.getByText(/Messages from blocked accounts are hidden/)).toBeVisible()
    await expect(bobChat.getByRole('log').getByText(first)).toHaveCount(0)
    await expect(bobChat.getByRole('button', { name: 'Attach file' })).toBeDisabled()
    expect(await bobChat.evaluate(room => window.messenger.messaging({
      action: 'search', roomId: room, query: 'phase-five'
    }), roomId)).toEqual({ kind: 'search', matches: [] })
  } finally {
    await Promise.allSettled(apps.map(app => app.close()))
    relay.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('two fresh devices recover synced history with saved recovery keys and a revoked device loses server access', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'messenger-recovery-'))
  const apps: ElectronApplication[] = []
  async function device(account: Awaited<ReturnType<typeof testAccount>>, profile: string) {
    const app = await launch(join(directory, profile))
    apps.push(app)
    const contacts = await signIn(app, account)
    return { app, contacts }
  }
  async function createBackup(contacts: Page, password: string): Promise<string> {
    await contacts.getByRole('button', { name: 'Security', exact: true }).click()
    await contacts.getByRole('button', { name: 'Set up encrypted backup' }).click({ timeout: 20000 })
    const key = await contacts.getByLabel('New recovery key').inputValue()
    await contacts.getByLabel('I saved this recovery key').check()
    await contacts.getByLabel('Account password').fill(password)
    await contacts.getByRole('button', { name: 'Enable encrypted backup' }).click()
    await expect(contacts.getByText('Encrypted backup is enabled.', { exact: false })).toBeVisible({ timeout: 30000 })
    await contacts.getByRole('button', { name: 'Contacts', exact: true }).click()
    return key
  }
  try {
    const alice = await testAccount('recovery-alice')
    const bob = await testAccount('recovery-bob')
    const [aliceFirst, bobFirst] = await Promise.all([device(alice, 'alice-first'), device(bob, 'bob-first')])
    const [aliceKey, bobKey] = await Promise.all([createBackup(aliceFirst.contacts, alice.password), createBackup(bobFirst.contacts, bob.password)])
    await aliceFirst.contacts.getByLabel('New conversation').fill(bob.userId)
    const aliceChat = await openConversation(aliceFirst.app, aliceFirst.contacts.getByRole('button', { name: 'Send invitation' }), bob.userId)
    const bobChat = await openConversation(bobFirst.app, bobFirst.contacts.getByRole('button', { name: alice.userId + ' Invitation' }), alice.userId)
    await accept(bobChat)
    const text = 'phase-five recovered encrypted history'
    await unverifiedSend(aliceChat, text)
    await expect(bobChat.getByRole('log').getByText(text)).toBeVisible({ timeout: 20000 })
    const backup = z.object({ count: z.number(), version: z.string(), auth_data: z.object({ public_key: z.string() }) })
    await expect.poll(async () => (await matrix('/room_keys/version', backup, alice.token)).count, { timeout: 30000 }).toBeGreaterThan(0)
    await expect.poll(async () => (await matrix('/room_keys/version', backup, bob.token)).count, { timeout: 30000 }).toBeGreaterThan(0)
    await aliceFirst.app.close()
    await bobFirst.app.close()

    const [aliceSecond, bobSecond] = await Promise.all([device(alice, 'alice-second'), device(bob, 'bob-second')])
    const recoveredChats = await Promise.all([
      openConversation(aliceSecond.app, aliceSecond.contacts.getByRole('button', { name: bob.userId, exact: true }), bob.userId),
      openConversation(bobSecond.app, bobSecond.contacts.getByRole('button', { name: alice.userId, exact: true }), alice.userId)
    ])
    await expect(recoveredChats[1]!.getByText('Waiting for the encryption key for this message.')).toBeVisible({ timeout: 15000 })
    for (const [next, key, chat] of [[aliceSecond, aliceKey, recoveredChats[0]!], [bobSecond, bobKey, recoveredChats[1]!]] as const) {
      await next.contacts.getByRole('button', { name: 'Security', exact: true }).click()
      await next.contacts.getByLabel('Recovery key', { exact: true }).fill(key === aliceKey ? bobKey : aliceKey)
      await next.contacts.getByRole('button', { name: 'Restore history', exact: true }).click()
      await expect(next.contacts.getByText(/key could not unlock/)).toBeVisible()
      await expect(chat.getByRole('log').getByText(text)).toHaveCount(0)
      await next.contacts.getByLabel('Recovery key', { exact: true }).fill(key)
      await next.contacts.getByRole('button', { name: 'Restore history', exact: true }).click()
      await expect(next.contacts.getByText(/Imported [1-9]/)).toBeVisible({ timeout: 30000 })
      await expect(chat.getByRole('log').getByText(text)).toBeVisible({ timeout: 20000 })
    }

    const apiDevice = await matrix('/account/whoami', z.object({ device_id: z.string() }), alice.token)
    const row = aliceSecond.contacts.locator('.security-devices li').filter({ hasText: apiDevice.device_id })
    await row.getByRole('button', { name: 'Revoke device' }).click()
    await row.getByLabel('Account password').fill(alice.password)
    await row.getByRole('button', { name: 'Confirm revocation' }).click()
    await expect(row).toHaveCount(0, { timeout: 20000 })
    expect((await matrixRequest('/account/whoami', alice.token)).status).toBe(401)

    const bobBackup = await matrix('/room_keys/version', backup, bob.token)
    await bobSecond.contacts.getByRole('button', { name: 'I lost my recovery key' }).click()
    await expect(bobSecond.contacts.getByText(/older messages can stay unreadable/)).toBeVisible()
    await bobSecond.contacts.getByRole('button', { name: 'Prepare an encryption reset' }).click()
    await bobSecond.contacts.getByLabel('I saved this recovery key').check()
    await bobSecond.contacts.getByLabel('Account password').fill(bob.password)
    await bobSecond.contacts.getByRole('button', { name: 'Reset encryption and start backup' }).click()
    await expect(bobSecond.contacts.getByText('Encrypted backup is enabled.', { exact: false })).toBeVisible({ timeout: 30000 })
    const replacement = await matrix('/room_keys/version', backup, bob.token)
    expect(replacement.version).not.toBe(bobBackup.version)
    expect(replacement.auth_data.public_key === bobBackup.auth_data.public_key).toBe(false)
  } finally {
    await Promise.allSettled(apps.map(app => app.close()))
    await rm(directory, { recursive: true, force: true })
  }
})
