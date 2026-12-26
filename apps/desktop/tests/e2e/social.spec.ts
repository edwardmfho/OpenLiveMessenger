import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { matrixRequest, testAccount } from '../synapse'
import { launch, signIn } from './fixtures'

test.skip(process.env.RUN_SYNAPSE_E2E !== '1', 'Requires local Synapse and OS-backed secret storage')

test('adds a contact via friend code and shows visible sign-in and Invisible changes', async () => {
  const alice = await testAccount('phase3-ui-alice')
  const bob = await testAccount('phase3-ui-bob')
  const aliceProfile = await mkdtemp(join(tmpdir(), 'messenger-social-alice-'))
  const bobProfile = await mkdtemp(join(tmpdir(), 'messenger-social-bob-'))
  let aliceApp: ElectronApplication | undefined
  let bobApp: ElectronApplication | undefined
  try {
    aliceApp = await launch(aliceProfile)
    bobApp = await launch(bobProfile)
    const alicePage = await signIn(aliceApp, alice)
    const bobPage = await signIn(bobApp, bob)

    await alicePage.getByRole('button', { name: 'Contacts', exact: true }).click()
    await bobPage.getByRole('button', { name: 'Contacts', exact: true }).click()
    await expect(alicePage.getByLabel('Your presence')).toHaveValue('invisible', { timeout: 15000 })
    await expect(bobPage.getByLabel('Your presence')).toHaveValue('invisible', { timeout: 15000 })

    await alicePage.getByText('Edit profile').click()
    await alicePage.getByLabel('Display name').fill('Alice Social')
    await alicePage.getByLabel('Personal status').fill('At the library')
    await alicePage.getByLabel('Avatar colour').selectOption('teal')
    await alicePage.getByRole('button', { name: 'Save profile' }).click()
    await expect(alicePage.getByText('Alice Social', { exact: true })).toBeVisible()

    await bobPage.getByText('Add a contact').click()
    await bobPage.getByRole('button', { name: 'Create my friend code' }).click()
    const input = bobPage.getByLabel('Your single-use code')
    await expect(input).toBeVisible()
    await alicePage.getByText('Add a contact').click()
    await alicePage.getByLabel('Friend code', { exact: true }).fill(await input.inputValue())
    await alicePage.getByRole('button', { name: 'Send friend request' }).click()
    await expect(alicePage.getByText('Request submitted.', { exact: false })).toBeVisible()
    await bobPage.getByRole('region', { name: 'Friend requests' }).getByRole('button', { name: 'Accept', exact: true }).click({ timeout: 15000 })
    await expect(bobPage.getByRole('region', { name: 'Offline', exact: true }).getByText('Alice Social', { exact: true })).toBeVisible()
    await expect(bobPage.getByText('At the library', { exact: false })).toHaveCount(0)

    await alicePage.getByLabel('Your presence').selectOption('available')
    const online = bobPage.getByRole('region', { name: 'Online', exact: true })
    await expect(online.getByText('Available · At the library')).toBeVisible({ timeout: 15000 })
    await expect(bobPage.getByRole('status').filter({ hasText: 'Alice Social is online.' })).toBeVisible()
    const favourite = online.getByRole('button', { name: 'Favourite Alice Social' })
    await favourite.click()
    await expect(favourite).toHaveAttribute('aria-pressed', 'true')
    await online.locator('summary[aria-label="Manage Alice Social"]').click()
    await online.getByLabel('Contact group').fill('Study friends')
    await online.getByRole('button', { name: 'Save group' }).click()
    await expect(online.getByRole('heading', { name: 'Study friends' })).toBeVisible()

    await alicePage.getByLabel('Your presence').selectOption('invisible')
    await expect(bobPage.getByRole('region', { name: 'Offline', exact: true }).getByText('Alice Social', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(online.getByText('Alice Social')).toHaveCount(0)
    await expect(bobPage.getByRole('status').filter({ hasText: 'Alice Social is online.' })).toHaveCount(0)
    await expect(bobPage.getByText('At the library', { exact: false })).toHaveCount(0)

    await bobApp.close()
    bobApp = await launch(bobProfile)
    const restored = await bobApp.firstWindow()
    await expect(restored.getByText('Connected to Matrix')).toBeVisible({ timeout: 30000 })
    await restored.getByRole('button', { name: 'Contacts', exact: true }).click()
    const offline = restored.getByRole('region', { name: 'Offline', exact: true })
    await expect(offline.getByRole('heading', { name: 'Study friends' })).toBeVisible({ timeout: 15000 })
    await expect(offline.getByRole('button', { name: 'Favourite Alice Social' })).toHaveAttribute('aria-pressed', 'true')
    await offline.locator('summary[aria-label="Manage Alice Social"]').click()
    await offline.getByRole('button', { name: 'Block contact' }).click()
    await expect(offline.getByText('Alice Social', { exact: true })).toHaveCount(0)
    await restored.getByText('Blocked accounts').click()
    await expect(restored.getByText(alice.userId, { exact: true })).toBeVisible()
  } finally {
    await Promise.allSettled([aliceApp?.close(), bobApp?.close()])
    await Promise.allSettled([matrixRequest('/logout', alice.token, {}), matrixRequest('/logout', bob.token, {})])
    await Promise.all([rm(aliceProfile, { recursive: true, force: true }), rm(bobProfile, { recursive: true, force: true })])
  }
})
