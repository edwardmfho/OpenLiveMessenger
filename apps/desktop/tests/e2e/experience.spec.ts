import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { z } from 'zod'
import { defaultPreferences, interactionCooldown, interactionEventType } from '../../src/shared/experience'
import { matrix, matrixRequest, testAccount } from '../synapse'
import { launch, openConversation, signIn, verifyDevices } from './fixtures'

const wireResponse = z.object({ chunk: z.array(z.object({ type: z.string(), content: z.record(z.string(), z.unknown()) })) })

test.skip(process.env.RUN_SYNAPSE_E2E !== '1', 'Requires local Synapse and OS-backed secret storage')

test('scopes independent windows and delivers rate-limited encrypted interactions with accessibility controls', async () => {
  test.setTimeout(160000)
  const alice = await testAccount('phase4-alice')
  const bob = await testAccount('phase4-bob')
  const carol = await testAccount('phase4-carol')
  const aliceProfile = await mkdtemp(join(tmpdir(), 'messenger-classic-alice-'))
  const bobProfile = await mkdtemp(join(tmpdir(), 'messenger-classic-bob-'))
  let aliceApp: ElectronApplication | undefined
  let bobApp: ElectronApplication | undefined
  try {
    await writeFile(join(bobProfile, 'desktop-preferences.json'), JSON.stringify({
      ...defaultPreferences, theme: 'dark', background: 'wash', font: 'serif'
    }), { mode: 0o600 })
    aliceApp = await launch(aliceProfile)
    bobApp = await launch(bobProfile)
    let aliceContacts = await signIn(aliceApp, alice)
    const bobContacts = await signIn(bobApp, bob)

    await bobContacts.getByText('Add a contact').click()
    await bobContacts.getByRole('button', { name: 'Create my friend code' }).click()
    const code = bobContacts.getByLabel('Your single-use code')
    await expect(code).toBeVisible()
    await aliceContacts.getByText('Add a contact').click()
    await aliceContacts.getByLabel('Friend code', { exact: true }).fill(await code.inputValue())
    await aliceContacts.getByRole('button', { name: 'Send friend request' }).click()
    await bobContacts.getByRole('region', { name: 'Friend requests' })
      .getByRole('button', { name: 'Accept', exact: true }).click({ timeout: 15000 })

    await bobContacts.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(bobContacts.getByLabel('Launch at login')).toBeDisabled()
    await expect(bobContacts.getByLabel('Receive nudges and winks')).not.toBeChecked()
    await bobContacts.getByLabel('Receive nudges and winks').check()
    await bobContacts.getByLabel('Reduce motion').check()
    await expect(bobContacts.getByLabel('Theme', { exact: true })).toHaveCount(0)
    await expect(bobContacts.getByLabel('Chat background')).toHaveValue('wash')
    await expect(bobContacts.getByLabel('Font', { exact: true })).toHaveValue('serif')
    await bobContacts.getByLabel('Chat background').selectOption('graph')
    await bobContacts.getByLabel('Font', { exact: true }).selectOption('mono')
    await bobContacts.getByRole('button', { name: 'Contacts', exact: true }).click()

    await aliceContacts.getByLabel('New conversation').fill(bob.userId)
    let aliceChat = await openConversation(aliceApp, aliceContacts.getByRole('button', { name: 'Send invitation' }), bob.userId)
    const bobChat = await openConversation(bobApp, bobContacts.getByRole('button', { name: alice.userId + ' Invitation' }), alice.userId)
    await bobChat.getByRole('button', { name: 'Accept invitation' }).click()
    await verifyDevices(aliceChat, bobChat)
    await bobChat.emulateMedia({ colorScheme: 'dark' })
    await expect(bobChat.locator('.conversation-header')).toHaveCSS('background-color', 'rgb(167, 215, 249)')
    await expect(bobChat.locator('html')).toHaveAttribute('data-background', 'graph')
    await expect(bobChat.locator('html')).toHaveAttribute('data-font', 'mono')
    await bobChat.evaluate(() => {
      const resume = AudioContext.prototype.resume
      AudioContext.prototype.resume = function (): Promise<void> {
        const data = document.documentElement.dataset
        data.audioCalls = String(Number(data.audioCalls ?? 0) + 1)
        return resume.call(this)
      }
    })

    await aliceChat.getByLabel('Message', { exact: true }).fill('draft')
    await aliceChat.getByRole('button', { name: 'Emoticons', exact: true }).click()
    await aliceChat.getByRole('button', { name: 'Insert smile emoticon' }).click()
    await expect(aliceChat.getByLabel('Message', { exact: true })).toHaveValue('draft :-)')

    await aliceContacts.getByLabel('New conversation').fill(carol.userId)
    const otherChat = await openConversation(aliceApp, aliceContacts.getByRole('button', { name: 'Send invitation' }), carol.userId)
    const otherScope = await otherChat.evaluate(() => window.messenger.scope())
    const scope = await aliceChat.evaluate(() => window.messenger.scope())
    if (scope.kind !== 'chat' || otherScope.kind !== 'chat') throw new Error('Expected chat scopes')
    expect(await aliceChat.evaluate(roomId => window.messenger.messaging({ action: 'view', roomId }), otherScope.roomId))
      .toEqual({ kind: 'error', reason: 'request' })
    await expect(aliceChat.evaluate(() => window.messenger.social({ action: 'view' }))).rejects.toThrow('Unauthorised window')
    await expect(aliceChat.getByLabel('Message', { exact: true })).toHaveValue('draft :-)')
    await aliceContacts.close()
    await expect(aliceChat.getByText('Connected to Matrix')).toBeVisible()
    await expect(otherChat.getByRole('heading', { name: carol.userId })).toBeVisible()
    await otherChat.close()

    await aliceChat.getByRole('button', { name: 'Nudge', exact: true }).click({ timeout: 15000 })
    await expect(aliceChat.getByText('Nudge sent.', { exact: true })).toBeVisible()
    const startNudge = Date.now()
    await expect(bobChat.getByText('Received a nudge.', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(bobChat.locator('.interaction-art')).toHaveCSS('animation-name', 'none')
    expect(await bobChat.locator('html').getAttribute('data-audio-calls')).toBeNull()

    await aliceChat.getByRole('button', { name: 'Wink', exact: true }).click()
    await expect(aliceChat.getByRole('alert')).toContainText('Wait 30 seconds')
    await aliceApp.close()
    aliceApp = await launch(aliceProfile)
    aliceContacts = await aliceApp.firstWindow()
    await expect(aliceContacts.getByText('Connected to Matrix')).toBeVisible({ timeout: 30000 })
    aliceChat = await openConversation(aliceApp, aliceContacts.getByRole('button', { name: bob.userId, exact: true }), bob.userId)
    await aliceChat.getByRole('button', { name: 'Wink', exact: true }).click({ timeout: 15000 })
    await expect(aliceChat.getByRole('alert')).toContainText('Wait 30 seconds')

    await bobContacts.getByRole('button', { name: 'Settings', exact: true }).click()
    await bobContacts.getByLabel('Receive nudges and winks').uncheck()
    await expect(bobChat.getByText('Received a nudge.')).toHaveCount(0)
    await bobContacts.getByLabel('Play alert sounds').check()
    await bobContacts.getByLabel('Native notifications').check()
    await delay(Math.max(0, startNudge + interactionCooldown + 1200 - Date.now()))
    await aliceChat.getByRole('button', { name: 'Wink', exact: true }).click()
    await expect(aliceChat.getByText('Wink sent.', { exact: true })).toBeVisible()
    const startWink = Date.now()
    await aliceChat.getByLabel('Message', { exact: true }).fill('phase4-sync-marker')
    await aliceChat.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(bobChat.getByText('phase4-sync-marker', { exact: true })).toBeVisible()
    await expect(bobChat.getByText('Received a wink.')).toHaveCount(0)
    expect(await bobChat.locator('html').getAttribute('data-audio-calls')).toBe('1')

    await bobContacts.getByLabel('Receive nudges and winks').check()
    await bobContacts.getByLabel('Reduce motion').uncheck()
    await bobChat.emulateMedia({ reducedMotion: 'reduce' })
    const bobChatWindow = await bobApp.browserWindow(bobChat)
    await bobChatWindow.evaluate((target: Electron.BrowserWindow) => target.hide())
    await delay(Math.max(0, startWink + interactionCooldown + 1200 - Date.now()))
    await aliceChat.getByRole('button', { name: 'Wink', exact: true }).click()
    await expect(aliceChat.getByText('Wink sent.', { exact: true })).toBeVisible()
    await expect(bobChat.getByText('Received a wink.', { exact: true })).toBeAttached({ timeout: 15000 })
    expect(await bobChatWindow.evaluate((target: Electron.BrowserWindow) => target.isVisible())).toBe(false)
    await expect(bobChat.locator('.interaction-art')).toHaveCSS('animation-name', 'none')
    await expect(bobChat.locator('html')).toHaveAttribute('data-audio-calls', '2')

    const wire = await matrix('/rooms/' + encodeURIComponent(scope.roomId) + '/messages?dir=b&limit=100', wireResponse, alice.token)
    const encrypted = wire.chunk.filter(event => event.type === 'm.room.encrypted')
    expect(encrypted).toHaveLength(4)
    expect(encrypted.every(event => typeof event.content.ciphertext === 'string')).toBe(true)
    expect(wire.chunk.some(event => event.type === interactionEventType || event.type === 'm.room.message')).toBe(false)

    await bobApp.close()
    bobApp = await launch(bobProfile)
    const restored = await bobApp.firstWindow()
    await expect(restored.getByText('Connected to Matrix')).toBeVisible({ timeout: 30000 })
    const restoredChat = await openConversation(bobApp, restored.getByRole('button', { name: alice.userId, exact: true }), alice.userId)
    await expect(restoredChat.getByText('phase4-sync-marker', { exact: true })).toBeVisible()
    await expect(restoredChat.getByText('Received a wink.')).toHaveCount(0)
    await expect(restoredChat.locator('html')).toHaveAttribute('data-background', 'graph')
    await expect(restoredChat.locator('html')).toHaveAttribute('data-font', 'mono')
    await restored.getByRole('button', { name: 'Sign out' }).click()
    await expect.poll(() => restoredChat.isClosed()).toBe(true)
  } finally {
    await Promise.allSettled([aliceApp?.close(), bobApp?.close()])
    await Promise.allSettled([alice, bob, carol].map(account => matrixRequest('/logout', account.token, {})))
    await Promise.all([aliceProfile, bobProfile].map(profile => rm(profile, { recursive: true, force: true })))
  }
})
