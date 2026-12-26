import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { z } from 'zod'
import { matrix, testAccount } from '../synapse'
import { launch, openConversation, signIn, verifyDevices } from './fixtures'
import { matrixRelay } from './relay'

const roomResponse = z.object({ room_id: z.string() })
const timelineResponse = z.object({
  chunk: z.array(z.object({ type: z.string(), event_id: z.string(), content: z.record(z.string(), z.unknown()) }))
})

test.skip(process.env.RUN_SYNAPSE_E2E !== '1', 'Requires local Synapse and OS-backed secret storage')

test('exchanges verified encrypted messages, retries a lost acknowledgement and restores offline history', async () => {
  test.setTimeout(180000)
  const [alice, bob] = await Promise.all([testAccount('phase2-alice'), testAccount('phase2-bob')])
  const aliceProfile = await mkdtemp(join(tmpdir(), 'messenger-secure-alice-'))
  const bobProfile = await mkdtemp(join(tmpdir(), 'messenger-secure-bob-'))
  const newDeviceProfile = await mkdtemp(join(tmpdir(), 'messenger-secure-new-device-'))
  const relay = await matrixRelay()
  let aliceApp: ElectronApplication | undefined
  let bobApp: ElectronApplication | undefined
  let newDeviceApp: ElectronApplication | undefined
  try {
    aliceApp = await launch(aliceProfile)
    bobApp = await launch(bobProfile)
    let aliceContacts = await signIn(aliceApp, alice, relay.origin)
    let bobContacts = await signIn(bobApp, bob)
    const clearRoom = await matrix('/createRoom', roomResponse, alice.token, {
      is_direct: true, invite: [bob.userId], preset: 'private_chat',
      initial_state: [{ type: 'm.room.history_visibility', content: { history_visibility: 'joined' } }]
    })
    await matrix('/join/' + encodeURIComponent(clearRoom.room_id), roomResponse, bob.token, {})
    await expect.poll(() => relay.syncedRooms.has(clearRoom.room_id)).toBe(true)
    const blocked = await aliceContacts.evaluate(async ({ roomId, peer }) => {
      const result = await window.messenger.messaging({ action: 'send', roomId, peer, body: 'cleartext-block-test' })
      return result.kind === 'error' ? result.reason : result.kind
    }, { roomId: clearRoom.room_id, peer: bob.userId })
    expect(blocked).toBe('request')
    expect(await aliceContacts.evaluate(roomId => window.messenger.openChat(roomId), clearRoom.room_id)).toBe(false)
    const clearTimeline = await matrix('/rooms/' + encodeURIComponent(clearRoom.room_id) + '/messages?dir=b', timelineResponse, alice.token)
    expect(clearTimeline.chunk.filter(event => event.type === 'm.room.message' || event.type === 'm.room.encrypted').length).toBe(0)
    await expect(bobContacts.getByRole('navigation', { name: 'Conversations' }).getByText(alice.userId)).toHaveCount(0)

    await aliceContacts.getByLabel('New conversation').fill(bob.userId)
    let alicePage = await openConversation(aliceApp, aliceContacts.getByRole('button', { name: 'Send invitation' }), bob.userId)
    let bobPage = await openConversation(bobApp, bobContacts.getByRole('button', { name: alice.userId + ' Invitation' }), alice.userId)
    await bobPage.getByRole('button', { name: 'Accept invitation' }).click()
    await expect(alicePage.getByText('Unverified devices can receive this chat’s messages.')).toBeVisible({ timeout: 15000 })
    await alicePage.getByLabel('Message', { exact: true }).fill('phase2-original-message')
    await expect(alicePage.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
    await verifyDevices(alicePage, bobPage)

    relay.loseNextAcknowledgement()
    await alicePage.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => relay.sends.length).toBe(1)
    await expect(alicePage.getByText('Delivery unconfirmed')).toBeVisible({ timeout: 15000 })
    await alicePage.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect.poll(() => relay.sends.length).toBe(2)
    expect(new Set(relay.sends).size).toBe(1)
    expect(new Set(relay.accepted).size).toBe(1)
    relay.releaseSync()
    await expect(bobPage.getByText('phase2-original-message', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(alicePage.getByText('phase2-original-message', { exact: true })).toHaveCount(1)

    await bobPage.getByRole('button', { name: 'Send read receipt', exact: true }).click()
    await expect(alicePage.getByText('Read', { exact: true })).toBeVisible()
    await bobPage.getByRole('button', { name: 'Reply', exact: true }).click()
    await bobPage.getByLabel('Message', { exact: true }).fill('phase2-reply')
    await bobPage.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(alicePage.getByText('phase2-reply', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(alicePage.getByRole('log').locator('blockquote')).toHaveText('phase2-original-message')
    await alicePage.getByRole('button', { name: 'Edit', exact: true }).click()
    await alicePage.getByLabel('Message', { exact: true }).fill('phase2-edited')
    await alicePage.getByRole('button', { name: 'Save edit' }).click()
    await expect(bobPage.getByText('Edited', { exact: true })).toBeVisible({ timeout: 15000 })

    await bobApp.close()
    bobApp = undefined
    await alicePage.getByLabel('Message', { exact: true }).fill('phase2-offline')
    await alicePage.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(alicePage.getByRole('log').getByText('phase2-offline', { exact: true })).toBeVisible()
    await expect.poll(() => relay.accepted.length).toBe(4)
    const roomId = await aliceContacts.evaluate(async peer => {
      const result = await window.messenger.messaging({ action: 'view' })
      return result.kind === 'view' ? result.view.rooms.find(room => room.state === 'joined' && room.kind === 'direct' && room.peer === peer)?.id : undefined
    }, bob.userId)
    if (!roomId) throw new Error('No synced encrypted room')
    const readWireTimeline = () => matrix('/rooms/' + encodeURIComponent(roomId) + '/messages?dir=b&limit=100', timelineResponse, alice.token)
    await expect.poll(async () => (await readWireTimeline()).chunk.filter(event => event.type === 'm.room.encrypted').length).toBe(4)
    const raw = await readWireTimeline()
    expect(raw.chunk.filter(event => event.type === 'm.room.message').length).toBe(0)
    expect(raw.chunk.filter(event => event.type === 'm.room.encrypted').every(event =>
      event.content.algorithm === 'm.megolm.v1.aes-sha2' && typeof event.content.ciphertext === 'string')).toBe(true)
    expect(['phase2-original-message', 'phase2-reply', 'phase2-edited', 'phase2-offline'].some(marker =>
      JSON.stringify(raw).includes(marker))).toBe(false)

    await aliceApp.close()
    aliceApp = await launch(aliceProfile)
    bobApp = await launch(bobProfile)
    aliceContacts = await aliceApp.firstWindow()
    bobContacts = await bobApp.firstWindow()
    await expect(aliceContacts.getByText('Connected to Matrix')).toBeVisible({ timeout: 30000 })
    await expect(bobContacts.getByText('Connected to Matrix')).toBeVisible({ timeout: 30000 })
    alicePage = await openConversation(aliceApp, aliceContacts.getByRole('button', { name: bob.userId }), bob.userId)
    bobPage = await openConversation(bobApp, bobContacts.getByRole('button', { name: alice.userId }), alice.userId)
    for (const page of [alicePage, bobPage]) {
      await expect(page.getByText('phase2-offline', { exact: true })).toBeVisible({ timeout: 15000 })
      await expect(page.getByText('Edited', { exact: true })).toBeVisible()
      await expect(page.getByText('Devices verified', { exact: true })).toBeVisible()
    }
    relay.setOffline(true)
    await bobPage.getByLabel('Message', { exact: true }).fill('phase2-after-restart')
    await bobPage.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(alicePage.getByText(/Reconnecting to Matrix|Matrix connection unavailable/)).toBeVisible({ timeout: 15000 })
    relay.setOffline(false)
    await expect(alicePage.getByText('Connected to Matrix')).toBeVisible({ timeout: 25000 })
    await expect(alicePage.getByText('phase2-after-restart', { exact: true })).toBeVisible({ timeout: 15000 })

    newDeviceApp = await launch(newDeviceProfile)
    const newDevicePage = await signIn(newDeviceApp, bob)
    await expect(alicePage.getByText('Unverified devices can receive this chat’s messages.')).toBeVisible({ timeout: 15000 })
    await alicePage.getByLabel('Message', { exact: true }).fill('phase2-unverified-device')
    await expect(alicePage.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()

    await alicePage.getByLabel('Send this message to unverified devices').check()
    await alicePage.getByRole('button', { name: 'Send', exact: true }).click()
    const newDeviceChat = await openConversation(newDeviceApp, newDevicePage.getByRole('button', { name: alice.userId }), alice.userId)
    await expect(newDeviceChat.getByRole('log').getByText('phase2-unverified-device', { exact: true })).toBeVisible({ timeout: 15000 })

    const extra = await testAccount('extra')
    await matrix('/rooms/' + encodeURIComponent(roomId) + '/invite', z.object({}), alice.token, { user_id: extra.userId })
    for (const page of [alicePage, bobPage]) {
      await expect(page.getByRole('heading', { name: 'Conversation unavailable' })).toBeVisible()
      await expect(page.getByLabel('Message', { exact: true })).toHaveCount(0)
    }

    await bobApp.evaluate(async ({ session }) => {
      await session.fromPartition('persist:matrix-session').clearStorageData({ storages: ['indexdb'] })
    })
    await bobApp.close()
    bobApp = await launch(bobProfile)
    bobPage = await bobApp.firstWindow()
    await expect(bobPage.getByRole('alert')).toContainText('Could not restore your saved session', { timeout: 30000 })
    await expect(bobPage.getByLabel('Message', { exact: true })).toHaveCount(0)
  } finally {
    relay.releaseSync()
    await Promise.allSettled([aliceApp?.close(), bobApp?.close(), newDeviceApp?.close()])
    relay.close()
    await Promise.all([aliceProfile, bobProfile, newDeviceProfile].map(profile => rm(profile, { force: true, recursive: true })))
  }
})
