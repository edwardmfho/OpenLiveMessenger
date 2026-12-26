import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { launch, credentialsPath } from './fixtures'

test.skip(process.env.RUN_SYNAPSE_E2E !== '1', 'Requires local Synapse and OS-backed secret storage')

test('sign-in fields are reachable by keyboard and failure is exposed as an alert', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'messenger-keyboard-'))
  let app: ElectronApplication | undefined
  try {
    app = await launch(profile, process.platform === 'linux')
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await page.getByLabel('Homeserver').focus()
    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Username')).toBeFocused()
    await page.keyboard.type(`keyboard-${randomBytes(8).toString('hex')}`)
    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Password')).toBeFocused()
    await page.keyboard.type(randomBytes(24).toString('base64url'))
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toBeVisible()
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true })
  }
})

test('two independent accounts sign in and restore their saved devices on restart', async () => {
  const credentials = new Map((await readFile(credentialsPath, 'utf8')).trim().split('\n').map(line => {
    const [name, password] = line.split('=', 2)
    return [name, password]
  }))
  const profiles: string[] = []
  const apps = new Set<ElectronApplication>()
  try {
    const devices: string[] = []
    for (const username of ['alice', 'bob']) {
      const password = credentials.get(username)
      if (!password) throw new Error(`Missing development user ${username}`)
      const profile = await mkdtemp(join(tmpdir(), `messenger-${username}-`))
      profiles.push(profile)
      const app = await launch(profile)
      apps.add(app)
      const page = await app.firstWindow()
      await expect(page).toHaveURL('messenger://index/index.html')
      await page.getByLabel('Username').fill(username)
      await page.getByLabel('Password').fill(password)
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.getByText(`@${username}:localhost`)).toBeVisible({ timeout: 30000 })
      await expect(page.getByText('Connected to Matrix')).toBeVisible({ timeout: 15000 })
      const status = await page.evaluate(() => window.messenger.status())
      if (status.kind !== 'signed-in') throw new Error('Expected a signed-in account')
      devices.push(status.account.deviceId)

      expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox'))).toBe(false)
      expect(await page.evaluate(() => [typeof window.sessionBridge, 'require' in window, 'process' in window]))
        .toEqual(['undefined', false, false])
    }
    expect(new Set(devices).size).toBe(2)
    await Promise.all([...apps].map(app => app.close()))
    apps.clear()

    for (const [index, username] of ['alice', 'bob'].entries()) {
      const app = await launch(profiles[index]!)
      apps.add(app)
      const page = await app.firstWindow()
      await expect(page.getByText(`@${username}:localhost`)).toBeVisible({ timeout: 30000 })
      await expect(page.getByText(`Device: ${devices[index]}`)).toBeVisible()
      await expect(page.getByText('Connected to Matrix')).toBeVisible({ timeout: 15000 })
      await page.getByRole('button', { name: 'Sign out' }).click()
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled()
      await expect(page.getByText('Local account data cleared.', { exact: false })).toHaveCount(0)
    }

    await Promise.all([...apps].map(app => app.close()))
    apps.clear()
    const app = await launch(profiles[0]!)
    apps.add(app)
    const page = await app.firstWindow()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled()
  } finally {
    await Promise.allSettled([...apps].map(app => app.close()))
    await Promise.all(profiles.map(profile => rm(profile, { recursive: true, force: true })))
  }
})

test('creates and signs out of a development account on loopback Synapse', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'messenger-registration-'))
  const username = `foundation-${randomBytes(8).toString('hex')}`
  let app: ElectronApplication | undefined
  try {
    app = await launch(profile)
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Create a development account' }).click()
    await page.getByLabel('Username').fill(username)
    await page.getByLabel('Password').fill(randomBytes(24).toString('base64url'))
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(page.getByText(`@${username}:localhost`)).toBeVisible({ timeout: 30000 })
    await expect(page.getByText('Connected to Matrix')).toBeVisible({ timeout: 15000 })
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled()
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true })
  }
})

test('Linux basic-text key storage blocks sign-in', async () => {
  test.skip(process.platform !== 'linux', 'Linux credential backend check')
  const profile = await mkdtemp(join(tmpdir(), 'messenger-basic-storage-'))
  let app: ElectronApplication | undefined
  try {
    app = await launch(profile, true)
    const page = await app.firstWindow()
    await page.getByLabel('Username').fill('alice')
    await page.getByLabel('Password').fill('unused-test-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('An OS-backed credential store is required')
    await expect(page.getByText('Connected to Matrix')).toHaveCount(0)
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  } finally {
    await app?.close()
    await rm(profile, { recursive: true, force: true })
  }
})
