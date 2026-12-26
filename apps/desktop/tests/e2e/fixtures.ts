import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { localHomeserver } from '../../src/shared/protocol'

const require = createRequire(import.meta.url)
const binary = require('electron') as string
const appPath = resolve(import.meta.dirname, '../../out/main/index.js')
export const credentialsPath = resolve(import.meta.dirname, '../../../../infrastructure/synapse/data/dev-users.txt')

export async function launch(profile: string, basicStorage = false): Promise<ElectronApplication> {
  const args = [appPath]
  if (basicStorage) args.unshift('--password-store=basic')
  else if (process.env.MESSENGER_E2E_SECRET_SERVICE === '1') args.unshift('--password-store=gnome-libsecret')
  return electron.launch({
    executablePath: binary,
    args,
    chromiumSandbox: true,
    env: { ...process.env, MODERN_MESSENGER_PROFILE_DIR: profile }
  })
}

export async function signIn(app: ElectronApplication, account: { username: string; password: string }, server = localHomeserver): Promise<Page> {
  const page = await app.firstWindow()
  await page.getByLabel('Homeserver').fill(server)
  await page.getByLabel('Username').fill(account.username)
  await page.getByLabel('Password').fill(account.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByText('Connected to Matrix')).toBeVisible({ timeout: 30000 })
  return page
}

export async function openConversation(app: ElectronApplication, button: Locator, peer: string): Promise<Page> {
  await expect(button).toBeEnabled({ timeout: 15000 })
  const [page] = await Promise.all([app.waitForEvent('window'), button.click()])
  await expect(page.getByRole('heading', { name: peer, exact: true })).toBeVisible({ timeout: 15000 })
  return page
}

export async function verifyDevices(sender: Page, recipient: Page): Promise<void> {
  const warning = sender.getByText('Unverified devices can receive this chat’s messages.')
  await warning.click({ timeout: 15000 })
  await sender.getByRole('button', { name: 'Verify device', exact: true }).click()
  await recipient.getByRole('button', { name: 'Accept verification' }).click({ timeout: 15000 })
  const senderCodes = sender.locator('.sas-digits')
  const recipientCodes = recipient.locator('.sas-digits')
  await expect(senderCodes).toBeVisible({ timeout: 15000 })
  await expect(recipientCodes).toHaveText((await senderCodes.textContent())!)
  await sender.getByRole('button', { name: 'They match' }).click()
  await recipient.getByRole('button', { name: 'They match' }).click()
  for (const page of [sender, recipient]) {
    await expect(page.getByText('Devices verified', { exact: true })).toBeVisible({ timeout: 15000 })
  }
}
